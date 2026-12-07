/**
 * 导入链路的真机验证 —— 为什么非要开真浏览器。
 *
 * 单元测试只能证明「我们调用了 input.click()」，证明不了浏览器真的弹了选择框：
 * pickFile() 造的 input **从来没被 append 到文档里**。如果浏览器不弹，
 * 整个导入功能就是死的，而所有测试仍会全绿。
 *
 * 这里验四件事（都在真 Edge 里跑，走真实 DSH 实例）：
 *   1. 点「⬆ 导入…」真的弹出文件选择框
 *   2. 选完文件后向导出现，撞车条默认「跳过」，并列出会新建哪些分组
 *   3. 点「改名新增」再导入，两条都进来了（不是覆盖）
 *   4. 书签入口：目录层级原样变成分组、可选父分组、javascript: 被跳过
 *
 * 全程只造带「导入验」前缀的数据，结尾清干净。不改你库里已有的任何条目。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { connect, makeCookie, readSecret } from './live.mjs'

const TAG = '导入验'
const { PORT } = await connect()

const { chromium } = await import(
  pathToFileURL(
    path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'playwright-core', 'index.mjs'),
  ).href
)

let failures = 0
function check(ok, label, extra) {
  if (ok) {
    console.log('  ✔ ' + label + (extra ? '（' + extra + '）' : ''))
  } else {
    failures += 1
    console.log('  ✖ ' + label + (extra ? '：' + extra : ''))
  }
}

const browser = await chromium.launch({ channel: 'msedge', headless: true })
const ctx = await browser.newContext({ acceptDownloads: true })
await ctx.addCookies([
  {
    ...makeCookie(readSecret(), '127.0.0.1:' + PORT),
    domain: '127.0.0.1',
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
  },
])
const page = await ctx.newPage()
const pageErrors = []
page.on('pageerror', (e) => pageErrors.push(String(e.message).slice(0, 200)))

const tmpFiles = []
function tmp(name, content) {
  const p = path.join(os.tmpdir(), name)
  fs.writeFileSync(p, content, 'utf8')
  tmpFiles.push(p)
  return p
}

async function openPanel() {
  await page.goto('http://127.0.0.1:' + PORT + '/', { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(4500)
  await page.evaluate(() => {
    const b = document.querySelector('button[aria-label="资源导航"]')
    if (b) b.click()
  })
  await page.waitForSelector('.rnv-stat', { timeout: 20000 })
}

async function openBackupMenu() {
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('.rnv-bar button')).find((x) =>
      (x.textContent || '').includes('备份'),
    )
    if (b) b.click()
  })
  await page.waitForTimeout(300)
}

async function pickViaMenu(labelIncludes, file) {
  const chooserP = page.waitForEvent('filechooser', { timeout: 8000 })
  await page.evaluate((needle) => {
    const b = Array.from(document.querySelectorAll('.rnv-menu button')).find((x) =>
      (x.textContent || '').includes(needle),
    )
    if (b) b.click()
  }, labelIncludes)
  const chooser = await chooserP
  await chooser.setFiles(file)
  return chooser
}

async function state() {
  return page.evaluate(async () => {
    const r = await fetch('resource-nav/state')
    return r.json()
  })
}

/**
 * 按快照清理：把导入期间「新出现」的节点和条目全删掉。
 *
 * 为什么不用名字前缀匹配 —— 试过了，漏。书签文件的顶层文件夹叫「书签栏」，
 * 里面才是我们的 TAG 目录；只删含 TAG 的会留下「书签栏」挂在你选的父分组下，
 * 静悄悄变成一条永远清不掉的垃圾（上一轮真的漏过一次）。
 * 快照法不依赖命名，导入前后各拍一次，差集就是要删的。
 */
async function snapshot() {
  return page.evaluate(async () => {
    const r = await fetch('resource-nav/state')
    const j = await r.json()
    return { nodes: j.nodes.map((n) => n.id), items: j.items.map((it) => it.id) }
  })
}

async function cleanup(snap) {
  await page.evaluate(async (keep) => {
    const r = await fetch('resource-nav/state')
    const j = await r.json()
    const keepN = new Set(keep.nodes)
    const keepI = new Set(keep.items)

    for (const it of j.items.filter((x) => !keepI.has(x.id))) {
      await fetch('resource-nav/item', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: it.id, delete: true }),
      })
    }

    const byId = {}
    for (const n of j.nodes) byId[n.id] = n
    const depthOf = (n) => {
      let k = 0
      let cur = n
      while (cur && cur.parentId && k < 50) {
        cur = byId[cur.parentId]
        k += 1
      }
      return k
    }
    const mine = j.nodes.filter((x) => !keepN.has(x.id))
    mine.sort((a, b) => depthOf(b) - depthOf(a)) // 深的先删，浅的不会带着子树一起走
    for (const n of mine) {
      await fetch('resource-nav/node', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: n.id, delete: true, cascade: true }),
      })
    }
  }, snap)
}

try {
  console.log('\n[1] 导入备份：文件选择框、预览、逐条决策')
  await openPanel()
  const base = await state()
  const snap0 = await snapshot() // 导入前的样子，结尾按差集清
  const existing = base.items.find((it) => it.type === 'url')
  if (!existing) throw new Error('库里一条网址都没有，没法验撞车')

  const docPath = tmp(
    'rnav-import-check.json',
    JSON.stringify({
      kind: 'resource-nav-export',
      scope: 'partial',
      nodes: [{ id: 'dn1', name: TAG + '分组', parentId: null, order: 0 }],
      items: [
        {
          id: 'di_dup',
          type: 'url',
          title: TAG + '撞车条',
          target: existing.target,
          nodeId: 'dn1',
          tags: [TAG],
        },
        {
          id: 'di_new',
          type: 'url',
          title: TAG + '全新条',
          target: 'https://' + TAG + '-' + Date.now() + '.example.com',
          nodeId: 'dn1',
        },
      ],
    }),
  )

  await openBackupMenu()
  let popped = false
  try {
    await pickViaMenu('导入…', docPath)
    popped = true
  } catch (e) {
    check(false, '点「⬆ 导入…」要真的弹出文件选择框', String(e.message).slice(0, 100))
  }
  check(popped, '点「⬆ 导入…」真的弹出了文件选择框（input 没 append 也能弹）')

  if (popped) {
    await page.waitForTimeout(2000)
    const wiz = await page.evaluate(() => {
      const d = document.querySelector('.rnv-dialog')
      const cards = Array.from(document.querySelectorAll('.rnv-impc'))
      return {
        has: !!d && /导入这份备份/.test(d.textContent || ''),
        conflicts: cards.length,
        firstHow: cards[0] ? cards[0].getAttribute('data-how') : null,
        nodeNames: Array.from(document.querySelectorAll('.rnv-imp-nodes .rnv-impok')).map((n) =>
          (n.textContent || '').trim(),
        ),
        hasPicker: !!document.querySelector('.rnv-grouptree'),
        text: d ? d.textContent || '' : '',
      }
    })
    check(wiz.has, '选完文件后弹出了导入向导')
    check(wiz.conflicts === 1, '撞车的只有 1 条', '实际 ' + wiz.conflicts)
    check(wiz.firstHow === 'skip', '撞车条默认是「跳过」，不替用户做主', 'data-how=' + wiz.firstHow)
    check(
      wiz.nodeNames.some((n) => n.indexOf(TAG + '分组') >= 0),
      '预览里列出了会新建的分组',
      JSON.stringify(wiz.nodeNames),
    )
    check(wiz.hasPicker, '有「导入到哪个分组（可选）」的分组树')

    const before = (await state()).items.length

    // 改成「改名新增」再导入
    await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('.rnv-impc-act button')).find((x) =>
        (x.textContent || '').includes('改名新增'),
      )
      if (b) b.click()
    })
    await page.waitForTimeout(300)
    await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('.rnv-dialog-foot button')).find((x) =>
        (x.textContent || '').includes('开始导入'),
      )
      if (b) b.click()
    })
    await page.waitForTimeout(2500)

    const after = await state()
    check(
      after.items.length === before + 2,
      '改名新增让两条都进来了（库里 ' + before + ' → ' + after.items.length + '）',
    )
    check(
      after.items.filter((x) => (x.title || '').indexOf(TAG) >= 0).length >= 2,
      '两条都带着标记，能认出来',
    )
    check(
      after.nodes.some((n) => n.name === TAG + '分组'),
      '新分组建出来了',
    )

    await cleanup(snap0)
    const cleaned = await state()
    check(
      cleaned.items.filter((x) => (x.title || '').indexOf(TAG) >= 0).length === 0,
      '验完清干净了',
    )
    check(
      cleaned.items.length === base.items.length,
      '你原有的一条没少（' + base.items.length + ' → ' + cleaned.items.length + '）',
    )
  }

  console.log('\n[2] 浏览器书签：目录变分组、层级保留、可选父分组、脏协议被跳过')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(4500)
  await page.evaluate(() => {
    const b = document.querySelector('button[aria-label="资源导航"]')
    if (b) b.click()
  })
  await page.waitForSelector('.rnv-stat', { timeout: 20000 })

  const bkPath = tmp(
    'rnav-bookmarks-check.html',
    [
      '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
      '<DL><p>',
      '    <DT><H3>书签栏</H3>',
      '    <DL><p>',
      '        <DT><H3>' + TAG + '前端</H3>',
      '        <DL><p>',
      '            <DT><A HREF="https://' + TAG + '-a.example.com">' + TAG + 'A</A>',
      '            <DT><H3>' + TAG + '子目录</H3>',
      '            <DL><p>',
      '                <DT><A HREF="https://' + TAG + '-b.example.com">' + TAG + 'B</A>',
      '            </DL><p>',
      '        </DL><p>',
      '        <DT><A HREF="javascript:alert(1)">' + TAG + '打不开的</A>',
      '    </DL><p>',
      '</DL><p>',
    ].join('\n'),
  )

  await openBackupMenu()
  let bkPopped = false
  try {
    // 必须写全「导入书签文件」：菜单里现在还有「🌐 导出成浏览器书签」，
    // 只匹配「浏览器书签」会先命中那一条，点下去弹的是确认框不是文件选择框。
    await pickViaMenu('导入书签文件', bkPath)
    bkPopped = true
  } catch (e) {
    check(false, '书签入口要弹出文件选择框', String(e.message).slice(0, 100))
  }
  check(bkPopped, '点「📄 导入书签文件（HTML）…」弹出了文件选择框')

  if (bkPopped) {
    await page.waitForTimeout(2000)
    const bm = await page.evaluate(() => {
      const d = document.querySelector('.rnv-dialog')
      const t = d ? d.textContent || '' : ''
      return {
        has: /导入这份备份/.test(t),
        summary: /从书签文件读出 \d+ 条书签/.test(t),
        skipped: /条不是能打开的网址/.test(t),
        nodes: Array.from(document.querySelectorAll('.rnv-imp-nodes .rnv-impok')).map((n) =>
          (n.textContent || '').trim(),
        ),
        hasPicker: !!document.querySelector('.rnv-grouptree'),
      }
    })
    check(bm.has, '书签导入也走同一个预览向导')
    check(bm.summary, '向导里常驻显示「从书签文件读出 N 条书签」')
    check(bm.skipped, '被跳过的脏协议有交代，不是默默吞掉')
    check(
      bm.nodes.some((n) => n.indexOf(TAG + '前端') >= 0) && bm.nodes.some((n) => n.indexOf(TAG + '子目录') >= 0),
      '书签里的两层目录都进了待建分组',
      JSON.stringify(bm.nodes),
    )
    check(bm.hasPicker, '有「导入到哪个分组（可选）」—— 可以不选，也可以挂到某个分组下')

    // 挑一个已有分组当父分组
    const picked = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.rnv-gtrow'))
      const t = rows.find((r) => {
        const s = r.textContent || ''
        return s.indexOf('项目') >= 0 && s.indexOf('（最外层') < 0
      })
      if (!t) return null
      t.click()
      return (t.textContent || '').trim()
    })
    check(!!picked, '能选中一个已有分组当父分组', picked)

    await page.waitForTimeout(300)
    await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('.rnv-dialog-foot button')).find((x) =>
        (x.textContent || '').includes('开始导入'),
      )
      if (b) b.click()
    })
    await page.waitForTimeout(2500)

    const st = await state()
    const byId = {}
    for (const n of st.nodes) byId[n.id] = n
    // TAG 目录本身 + 它在书签文件里的同类目录，都算「书签目录变成了分组」。
    // 不数「书签栏」那层：它是书签文件自带的顶层容器，
    // 我们按用户选的父分组挂上去，它的 parentId 指向的是用户的真实分组。
    const mine = st.nodes.filter((n) => (n.name || '').indexOf(TAG) >= 0 && n.name.indexOf('前端') >= 0)
    const underMine = st.nodes.filter((n) => n.parentId && byId[n.parentId] && (byId[n.parentId].name || '').indexOf(TAG) >= 0)
    check(
      mine.length >= 1 && underMine.length >= 1,
      '书签目录真的变成了分组（TAG 目录 ' + mine.length + ' 个，挂在其下的 ' + underMine.length + ' 个）',
    )
    check(
      st.nodes.some((n) => n.name === '书签栏' && byId[n.parentId] && (byId[n.parentId].name || '').indexOf('项目') >= 0),
      '顶层「书签栏」挂在了我选的父分组底下（没有另起炉灶）',
    )
    check(
      st.nodes.some((n) => n.name === TAG + '子目录' && byId[n.parentId] && byId[n.parentId].name === TAG + '前端'),
      '深层目录保留了层级（子目录挂在父目录下）',
    )
    check(
      st.items.filter((x) => (x.title || '').indexOf(TAG + 'A') >= 0 || (x.title || '').indexOf(TAG + 'B') >= 0).length === 2,
      '两条能打开的书签都进来了',
    )
    check(
      st.items.filter((x) => (x.title || '').indexOf(TAG + '打不开的') >= 0).length === 0,
      'javascript: 那条没进来',
    )

    await cleanup(snap0)
    const cleaned = await state()
    check(
      cleaned.items.filter((x) => (x.title || '').indexOf(TAG) >= 0).length === 0,
      '书签验完也清干净了',
    )
  }

  console.log('\n[3] 没有前端报错')
  check(pageErrors.length === 0, '没有 pageerror', pageErrors.slice(0, 2).join(' | '))
} finally {
  await page.screenshot({ path: 'dist/smoke-import.png' }).catch(() => {})
  await browser.close()
  for (const p of tmpFiles) {
    try {
      fs.unlinkSync(p)
    } catch {}
  }
}

console.log('')
if (failures) {
  console.error('✖ 导入链路有 ' + failures + ' 项没过。')
  process.exit(1)
}
console.log('✔ 导入链路全通（截图 dist/smoke-import.png）。')
