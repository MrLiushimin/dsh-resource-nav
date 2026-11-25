// 集合内界面冒烟：点 DSH 侧栏「工作台」→ 在集合里找到「资源导航」→ 打开面板。
//
// 这条路径和 smoke-ui.mjs 走的不是同一个宿主：
//   · smoke-ui.mjs      = 独立插件，路由 /resource-nav
//   · smoke-ui-hub.mjs  = 集合内，路由 /workbench-hub/plugin/<id>/resource-nav
//   两者都必须能跑，因为用户明确要求「先能独立装，最终在集合里用」。
//
// 用法：node scripts/smoke-ui-hub.mjs [--headed] [--keep]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { connect, readSecret, makeCookie } from './live.mjs'

const args = process.argv.slice(2)
const headed = args.includes('--headed')
const keep = args.includes('--keep')

const HUB_LABEL = '工作台'
const ITEM_ID = 'dsh-resource-nav'

// 集合实例的后端前缀。conn.request() 是页面外直连，必须写全；
// 页面里的 fetch 则要用相对前缀（resource-nav/...），因为集合客户端
// 给 window.fetch 打过补丁，会自己补上这一段。
const HUB_API = '/workbench-hub/plugin/dsh-resource-nav/resource-nav'

/**
 * 集合里这条工作台「显示成什么名字」不能靠猜。
 *
 * resolveDisplayName 的回退链：用户改名 → 插件左栏 label → package.json 的
 * displayName → locale 的 meta.title → 市场目录 → 从描述里捞一个。
 * 我们一开始只写了 description，于是它被捞成「资源导航面板」，而脚本按
 * 'dsh-resource-nav' 精确匹配卡片 → 永远点不到。现在按 id 查（id 是稳定的），
 * 名字跟着集合说什么走 —— 用户以后自己改名也不会让冒烟假红。
 */
async function resolveItemLabel(conn) {
  try {
    const r = await conn.request('/workbench-hub/hub')
    const j = JSON.parse(r.body)
    const groups = j.groups || []
    for (const g of groups) {
      for (const it of g.items || []) {
        if (it && (it.id === ITEM_ID || it.packageName === ITEM_ID)) {
          return String(it.name || it.id || ITEM_ID)
        }
      }
    }
  } catch {
    /* 查不到就退回包名，让它红得有理有据 */
  }
  return ITEM_ID
}


let failed = 0
function check(ok, label, detail) {
  if (ok) console.log('  ✔ ' + label)
  else {
    failed++
    console.log('  ✖ ' + label + (detail ? '\n      ' + String(detail).replace(/\n/g, '\n      ') : ''))
  }
  return ok
}

async function loadPlaywright() {
  const p = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'playwright-core', 'index.mjs')
  if (!fs.existsSync(p)) throw new Error('找不到 playwright-core：' + p)
  const mod = await import(pathToFileURL(p).href)
  if (!mod.chromium) throw new Error('playwright-core 没有 chromium 导出')
  return mod
}

const conn = await connect({ verbose: false })
if (!conn || !conn.PORT) {
  console.error('连不上 DSH。')
  process.exit(2)
}
const base = `http://127.0.0.1:${conn.PORT}`
console.log('\n连上 DSH：' + base)

const ITEM_LABEL = await resolveItemLabel(conn)
console.log('集合里这条工作台显示为：「' + ITEM_LABEL + '」')

// 先确认后端这一半：集合里的副本是不是活着
const st = await conn.request(HUB_API + '/state')
if (!check(st.status === 200, '集合内后端 /state 返回 200', String(st.body).slice(0, 200))) {
  console.log('\n后端都没通，先跑 node scripts/hub-add.mjs，再跑 refresh-copy + restart-host。')
  process.exit(1)
}

// 上一次冒烟挂了会留下「集合冒烟条目」。不清掉的话，[6] 的「+1」断言会被历史
// 垃圾数据搅进来（虽然 +1 本身还成立，但条目会越积越多，最终干扰人看界面）。
{
  let state = null
  try { state = JSON.parse(st.body) } catch { state = null }
  const stale = (state && state.items || []).filter((i) => /集合冒烟条目|集合拖拽[甲乙]/.test(i.title || ''))
  for (const it of stale) {
    await conn.request(HUB_API + '/item', 'POST', { id: it.id, delete: true })
  }
  // 分组也要清：上一轮 [10] 挂了会留下「集合冒烟一~四层」，
  // 不清的话下一轮会看到三套同名分组（深度断言就是靠这堆垃圾才「通过」的，
  // 那是假绿）。只删根，cascade 会把子孙一起带走。
  const staleNodes = (state && state.nodes || []).filter(
    (n) => !n.parentId && /集合冒烟[一二三四]层|集合拖拽冒烟分组/.test(n.name || ''),
  )
  for (const n of staleNodes) {
    await conn.request(HUB_API + '/node', 'POST', { id: n.id, delete: true, cascade: true })
  }
  if (stale.length || staleNodes.length) {
    console.log('（先清掉上次遗留：' + stale.length + ' 条资源 / ' + staleNodes.length + ' 组分组）')
  }
}

const { chromium } = await loadPlaywright()
const browser = await chromium.launch({ channel: 'msedge', headless: !headed, args: ['--no-first-run'] })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const cookie = makeCookie(readSecret(), `127.0.0.1:${conn.PORT}`)
await context.addCookies([{ ...cookie, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }])

const page = await context.newPage()
const pageErrors = []
page.on('pageerror', (e) => pageErrors.push(String(e && e.message ? e.message : e)))
page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()) })

/** 侧栏按钮在折叠 rail 里是 0x0，Playwright 点不动 —— 统一用 DOM click */
async function clickByAria(label) {
  return page.evaluate((l) => {
    const b = document.querySelector('button[aria-label="' + l + '"]')
    if (!b) return false
    b.click()
    return true
  }, label)
}

/**
 * 等 shell 的「恢复上次会话」阶段结束 —— 和 smoke-ui.mjs 里同一份判据。
 * 启动期点任何 main 槽位都会被顶回会话视图（内置「插件」面板、集合「工作台」
 * 面板、本插件都一样），所以必须等正文连续 600ms 不变再动手。
 */
/**
 * 确保集合面板是开着的（模块级：多个节都要用，块里声明会 out of scope）。
 *
 * 刷新后 shell 有两种可能 —— 已经恢复成集合面板（那就不能再点「工作台」，
 * 再点等于把它关掉），或退回会话视图（那就必须点）。无条件点会假红过。
 * 返回 'already-open' / 'have-list'（列表在，点卡片开）/ 'none'。
 */
async function ensurePanelOpen() {
  for (let round = 0; round < 8; round += 1) {
    if (await page.locator('.rnv-stat').count()) return 'already-open'
    if (await page.locator('.wh-card').count()) {
      const opened = await page.evaluate((name) => {
        for (const c of document.querySelectorAll('.wh-card')) {
          const t = c.querySelector('.wh-card-t')
          if (t && (t.textContent || '').trim() === name) { c.click(); return true }
        }
        return false
      }, ITEM_LABEL)
      if (opened) {
        await page.waitForSelector('.rnv-stat', { timeout: 20000 }).catch(() => {})
        return 'have-list'
      }
    }
    await clickByAria(HUB_LABEL)
    await page.waitForTimeout(1200)
    await waitForShellQuiet().catch(() => {})
  }
  return 'none'
}

async function waitForShellQuiet() {
  await page.waitForFunction(
    () => {
      if (!window.__quiet) {
        window.__quiet = { len: -1, since: Date.now() }
        new MutationObserver(() => { window.__quiet.len = -1 })
          .observe(document.body, { childList: true, subtree: true, characterData: true })
      }
      const len = document.body.innerText.length
      if (len !== window.__quiet.len) { window.__quiet.len = len; window.__quiet.since = Date.now() }
      return len > 50 && Date.now() - window.__quiet.since > 600
    },
    null,
    { timeout: 30000, polling: 100 },
  ).catch(() => {})
}

/** 从统计条里取条目数 */
function countOf(s) {
  const m = /(\d+)\s*条资源/.exec(s || '')
  return m ? Number(m[1]) : -1
}

try {
  console.log('\n[1] 打开 DSH，进「' + HUB_LABEL + '」')
  await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 30000 })
  await waitForShellQuiet()
  check(await clickByAria(HUB_LABEL), '找到并点了侧栏「' + HUB_LABEL + '」')
  await page.waitForSelector('.wh-card', { timeout: 20000 }).catch(() => {})

  console.log('\n[2] 集合界面起来了')
  const hasHub = await page.evaluate(() => !!document.querySelector('[class*="wbhub"], [class*="wh-"], [data-wbhub]'))
  const bodyLen = await page.evaluate(() => document.body.innerText.length)
  check(bodyLen > 200, '界面有内容（正文 ' + bodyLen + ' 字）')

  console.log('\n[3] 集合里能看到「' + ITEM_LABEL + '」这个工作台')
  const seen = await page.evaluate((l) => document.body.innerText.indexOf(l) >= 0, ITEM_LABEL)
  check(seen, '界面文字里出现「' + ITEM_LABEL + '」')
  if (!seen) {
    console.log('  现有文字（前 600 字）：\n' +
      (await page.evaluate(() => document.body.innerText.slice(0, 600))).replace(/^/gm, '    '))
  }

  console.log('\n[4] 点开它 —— 集合用自己的 loader 把 bundle 挂起来')
  // 集合的条目是 <div class="wh-card" onClick=...>，不是 button，
  // 而且侧栏 rail 里按钮尺寸是 0x0，所以统一用 DOM click。
  // 点击必须落在卡片本身（.wh-card）上——它的 onClick 才是 openItem。
  const opened = await page.evaluate((name) => {
    for (const c of document.querySelectorAll('.wh-card')) {
      const t = c.querySelector('.wh-card-t')
      if (t && (t.textContent || '').trim() === name) { c.click(); return true }
    }
    return false
  }, ITEM_LABEL)
  check(opened, '点到了「' + ITEM_LABEL + '」卡片（按 .wh-card 精确匹配，不是模糊文字）')
  await page.waitForSelector('.rnv-stat', { timeout: 20000 }).catch(() => {})

  console.log('\n[5] 面板在集合里真的渲染出来了')
  const rootCount = await page.locator('.rnv-root').count()
  check(rootCount > 0, '找到 .rnv-root', 'count=' + rootCount)
  const hasSide = await page.locator('.rnv-side').count()
  check(hasSide > 0, '分组树在')
  const statText = await page.locator('.rnv-stat').first().innerText().catch(() => '')
  check(/[0-9]/.test(statText), '统计条有数字：' + statText.replace(/\n/g, ' '))
  // 关键：数据文件必须是集合隔离目录下的那份，不是 ~/.dsh/resource-nav/state.json
  check(/workbench-hub/.test(statText) && /plugin-home/.test(statText),
    '数据落在集合的隔离目录里（不是独立插件那份）', statText)
  check(!/\.dsh\\resource-nav\\state\.json/.test(statText),
    '没有串到独立插件的 state.json')

  console.log('\n[6] 在集合里建一条资源 —— 走的是集合代理前缀')
  const before = await page.locator('.rnv-stat').first().innerText().catch(() => '')
  await page.locator('.rnv-bar button', { hasText: '添加' }).first().click()
  await page.waitForSelector('.rnv-dialog', { timeout: 8000 })
  await page.locator('.rnv-dialog input').first().fill('https://example.com/hub-smoke-' + Date.now())
  await page.locator('.rnv-dialog input').nth(1).fill('集合冒烟条目')
  await page.locator('.rnv-dialog-foot button', { hasText: '保存' }).click()
  await page.waitForFunction(
    (n) => {
      const el = document.querySelector('.rnv-stat')
      if (!el) return false
      const m = /(\d+)\s*条资源/.exec(el.innerText || '')
      return m && Number(m[1]) === n
    },
    countOf(before) + 1,
    { timeout: 15000 },
  ).catch(() => {})
  const after = await page.locator('.rnv-stat').first().innerText().catch(() => '')
  check(after !== before, '条目数变了：' + after.replace(/\n/g, ' '))
  check(countOf(after) === countOf(before) + 1, '条目数正好 +1（' + countOf(before) + ' → ' + countOf(after) + '）')
  const cards = await page.locator('.rnv-card').count()
  check(cards > 0, '看板里出现卡片', 'count=' + cards)
  // 再建一条：拖拽排序至少两条同组数据才验得了（和独立那边同一个理由）。
  await page.locator('.rnv-bar button', { hasText: '添加' }).first().click()
  await page.waitForSelector('.rnv-dialog', { timeout: 8000 })
  await page.locator('.rnv-dialog input').first().fill('https://example.com/hub-smokeB-' + Date.now())
  await page.locator('.rnv-dialog input').nth(1).fill('集合冒烟条目B')
  await page.locator('.rnv-dialog-foot button', { hasText: '保存' }).click()
  await page.waitForFunction(
    (n) => {
      const el = document.querySelector('.rnv-stat')
      if (!el) return false
      const m = /(\d+)\s*条资源/.exec(el.innerText || '')
      return m && Number(m[1]) === n
    },
    countOf(before) + 2,
    { timeout: 15000 },
  ).catch(() => {})
  const afterB = await page.locator('.rnv-stat').first().innerText().catch(() => '')
  check(countOf(afterB) === countOf(before) + 2, '再建一条，条目数 +2（' + countOf(before) + ' → ' + countOf(afterB) + '）')

  console.log('\n[7] 换个程序打开（集合里同样要能拿到候选）')
  // 视图偏好存在 state 里，上次可能停在列表视图；先确保是看板，
  // 否则下面找不到 .rnv-card（独立冒烟那边踩过一次）。
  await page
    .evaluate(() => {
      if (document.querySelectorAll('.rnv-card').length) return 'board'
      const btn = Array.from(document.querySelectorAll('.rnv-bar button')).find((b) => /看板/.test(b.innerText || ''))
      if (btn) { btn.click(); return 'switched' }
      return 'none'
    })
    .then((r) => { if (r === 'switched') console.log('  （上次停在列表视图，已切回看板）') })
  await page.waitForSelector('.rnv-card', { timeout: 8000 }).catch(() => {})
  const menuOpened = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.rnv-card'))
    const card = cards.find((c) => /集合冒烟条目/.test(c.innerText || ''))
    if (!card) return false
    card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 80 }))
    return true
  })
  check(menuOpened, '在卡片上触发了右键菜单')
  await page.waitForSelector('.rnv-menu', { timeout: 8000 }).catch(() => {})
  // 候选是异步拉的（Windows 上要 reg query 注册表，**冷启动**能到几百毫秒）。
  // 加载期间子菜单按钮的文字是「查找可用程序…」而不是「用其它程序打开」，
  // 不等就会随机假红 —— 独立冒烟那边实测 4 次红 2 次，这里也一样。
  await page
    .waitForFunction(
      () => {
        const m = document.querySelector('.rnv-menu')
        if (!m) return false
        return !(m.innerText || '').includes('查找可用程序…')
      },
      null,
      { timeout: 20000, polling: 50 },
    )
    .catch(() => {})
  // 候选现在是**收在子菜单里**的（「▸ 用其它程序打开」），默认不展开 ——
  // 一屏铺 40 个候选会把「编辑」「删除」挤到看不见的地方。
  // 所以这里分两步：先断分区，再点开子菜单断候选。
  const menuText = await page.locator('.rnv-menu').first().innerText().catch(() => '')
  check(/用其它程序打开/.test(menuText), '菜单里有「用其它程序打开」分区')
  check(/↗ 打开/.test(menuText), '菜单里有「↗ 打开」')
  check(/置顶/.test(menuText) || /取消置顶/.test(menuText), '菜单里有「置顶」')
  check(/编辑/.test(menuText), '菜单里有「编辑」')
  check(/删除/.test(menuText), '菜单里有「删除」')
  check((await page.locator('.rnv-menu-cands').count()) === 0, '候选默认是收着的（不铺满屏幕）')

  // 点开子菜单，等候选落定
  await page
    .evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.rnv-menu button')).find((b) => /用其它程序打开/.test(b.innerText || ''))
      if (btn) btn.click()
    })
    .catch(() => {})
  // 等**真的渲染出候选或空态**，而不是等「文字里没有加载中」——
  // 后者在点击后的那一帧就已经成立，会数到还没渲染的空菜单。
  await page
    .waitForFunction(
      () => !!document.querySelector('.rnv-menu-cands button') || !!document.querySelector('.rnv-menu .rnv-menu-empty'),
      null,
      { timeout: 20000, polling: 100 },
    )
    .catch(() => {})
  const candCount = await page.locator('.rnv-menu-cands button').count()
  const noCand = await page.locator('.rnv-menu .rnv-menu-empty').count()
  const afterText = await page.locator('.rnv-menu').first().innerText().catch(() => '')
  console.log('  候选程序个数：' + candCount + '，空态块：' + noCand)
  if (noCand && !candCount) console.log('  空态文案：' + JSON.stringify(afterText.split('\n').filter((l) => /没找到|正在问/.test(l))))
  check(candCount > 0 || noCand > 0, '展开后要么列了程序、要么明说没找到')
  // 刻意不点候选：点了会真拉起一个程序。真正打开动作由 live-check.mjs 的 dryRun 验。
  await page.keyboard.press('Escape').catch(() => {})
  await page.evaluate(() => { const m = document.querySelector('.rnv-menu'); if (m) m.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })

  console.log('\n[8] 真浏览器拖拽排序（集合里也走同一条相对路径接口）')
  const drag = await page.evaluate(async () => {
    if (!document.querySelectorAll('.rnv-card').length) {
      const btn = Array.from(document.querySelectorAll('.rnv-bar button')).find((b) => /看板/.test(b.innerText || ''))
      if (btn) btn.click()
      await new Promise((r) => setTimeout(r, 250))
    }
    const st = await (await fetch('resource-nav/state')).json()
    const mine = (st.items || []).filter((i) => /集合冒烟条目/.test(i.title || ''))
    if (mine.length < 2) return { ok: false, why: '只有 ' + mine.length + ' 条冒烟数据' }
    if ((mine[0].nodeId || null) !== (mine[1].nodeId || null)) return { ok: false, why: '两条不在同一个分组' }
    const before = mine.map((i) => i.id)

    // 按标题**精确相等**找卡片：'集合冒烟条目' 是 '集合冒烟条目B' 的前缀，
    // 用 includes 会命中同一张卡，拖到自己身上不会有任何变化。
    const titleOf = (card) => {
      const t = card.querySelector('.rnv-card-title')
      return ((t ? t.innerText : card.innerText) || '').trim()
    }
    const cards = Array.from(document.querySelectorAll('.rnv-card'))
    const elA = cards.find((c) => titleOf(c) === (mine[0].title || '').trim())
    const elB = cards.find((c) => titleOf(c) === (mine[1].title || '').trim())
    if (!elA || !elB) return { ok: false, why: '看板里没同时找到这两条' }

    const dt = new DataTransfer()
    elA.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }))
    await new Promise((r) => setTimeout(r, 60))

    // 落点要给真实坐标：构造出来的 DragEvent 不带 clientY 时它是 0，
    // 于是永远被判成「落在目标的上边缘」。按「拖到第二张偏下」= 插到它后面。
    const bRect = elB.getBoundingClientRect()
    const at = {
      clientX: Math.round(bRect.left + 20),
      clientY: Math.round(bRect.top + bRect.height * 0.85),
    }
    elB.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, ...at }))
    await new Promise((r) => setTimeout(r, 60))
    const highlighted = !!document.querySelector('.rnv-card[data-dragover="1"], .rnv-row[data-dragover="1"]')
    elB.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, ...at }))
    await new Promise((r) => setTimeout(r, 500))

    const st2 = await (await fetch('resource-nav/state')).json()
    const after = st2.items
      .filter((i) => before.includes(i.id))
      .sort((x, y) => (x.order || 0) - (y.order || 0))
      .map((i) => i.id)
    return { ok: true, before, after, highlighted }
  })
  if (!drag.ok) {
    console.log('  跳过拖拽验证：' + drag.why)
  } else {
    check(drag.highlighted, '拖动时有落点高亮')
    check(
      JSON.stringify(drag.after) === JSON.stringify([drag.before[1], drag.before[0]]),
      '拖拽后顺序真的换了（集合里也一样）',
    )
  }

  console.log('\n[9] 从已安装应用里选（集合里同样能读到本机 App Paths）')
  const picker = await (async () => {
    const addBtn = page.locator('.rnv-bar button', { hasText: '添加' }).first()
    await addBtn.evaluate((b) => b.click())
    await page.waitForSelector('.rnv-dialog', { timeout: 10000 })
    await page.locator('.rnv-dialog button', { hasText: '从已安装应用里选' }).first().evaluate((b) => b.click())
    await page.waitForFunction(() => !!document.querySelectorAll('.rnv-applist .rnv-chip').length, { timeout: 20000, polling: 100 }).catch(() => {})
    const names = await page.locator('.rnv-applist .rnv-chip').allInnerTexts().catch(() => [])
    if (!names.length) {
      await page.locator('.rnv-dialog-foot button', { hasText: '取消' }).first().evaluate((b) => b.click()).catch(() => {})
      return { ok: false, why: '应用清单是空的' }
    }
    const first = page.locator('.rnv-applist .rnv-chip').first()
    const picked = (await first.innerText()).trim()
    await first.evaluate((b) => b.click())
    await new Promise((r) => setTimeout(r, 200))
    const vals = await page.evaluate(() => {
      const d = document.querySelector('.rnv-dialog')
      if (!d) return null
      const input = d.querySelector('input')
      const sel = d.querySelector('select')
      return { target: input ? input.value : '', type: sel ? sel.value : '' }
    })
    await page.locator('.rnv-dialog-foot button', { hasText: '取消' }).first().evaluate((b) => b.click()).catch(() => {})
    await page.waitForSelector('.rnv-dialog', { state: 'detached', timeout: 8000 }).catch(() => {})
    return { ok: true, names, picked, vals }
  })()

  if (!picker.ok) {
    console.log('  跳过应用清单验证：' + picker.why)
  } else {
    check(picker.names.length > 1, '列出了 ' + picker.names.length + ' 个本机已安装应用')
    check(!!picker.vals && /\.exe$/i.test(picker.vals.target), '点一下就把 exe 路径填进目标框（' + picker.picked + '）')
    check(!!picker.vals && picker.vals.type === 'app', '类型顺手切成了「应用」')
  }

    // 注意：这一节里的 fetch 一律用「相对前缀」（resource-nav/node），
  // 不能写完整的 workbench-hub/plugin/<id>/... —— 面板挂载后集合已经给
  // window.fetch 打过补丁，手写完整前缀会被再套一层，变成双重前缀 → 404
  // 「这个工作台没有可用的后端」。[6] 建条目时用的也是相对前缀，所以它一直没事。
  console.log('\n[10] 类型/标签是两行 + 左栏四层嵌套 — 用户新提的两条（集合里再验一遍）')
  // 集合里面板走代理路径 + 隔离数据目录，所以「深层分组能不能渲染」
  // 和「筛选区是不是两行」都要在这里独立验一次 —— 独立插件过不代表集合里过。
  const deepp = await (async () => {
    // 失败时把 status / error 带回来 —— 只返回 createdId 的话，
    // 冒烟只会告诉你「没建成」，不告诉你为什么。
    const mk = async (name, parentId) => {
      const r = await page.evaluate(async (arg) => {
        const res = await fetch('resource-nav/node', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: arg.name, parentId: arg.parentId }),
        })
        const text = await res.text()
        let j = null
        try { j = JSON.parse(text) } catch {}
        return { status: res.status, createdId: j && j.createdId, error: j && j.error, head: text.slice(0, 160) }
      }, { name, parentId })
      if (!r || !r.createdId) {
        console.log('  · 建「' + name + '」失败：status=' + (r && r.status) + ' error=' + (r && r.error) + ' head=' + (r && r.head))
      }
      return r && r.createdId
    }
    const l1 = await mk('集合冒烟一层', null)
    const l2 = await mk('集合冒烟二层', l1)
    const l3 = await mk('集合冒烟三层', l2)
    const l4 = await mk('集合冒烟四层', l3)
    if (!l4) return { ok: false, why: '四层分组没建成' }
    return { ok: true, ids: [l1, l2, l3, l4] }
  })()

  if (!deepp.ok) {
    check(false, '集合里建四层分组失败：' + deepp.why)
  } else {
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForShellQuiet(page)

    // 刷新后 shell 有两种可能：停在集合的卡片列表，或直接把集合面板恢复出来。
    // 前者要点卡片，后者什么都不用做 —— 无条件点「工作台」会把已经开着的面板关掉，
    // 然后就永远等不到 .wh-card（上一版就是这么假红的）。
    const nav = await ensurePanelOpen()
    if (nav === 'none') {
      const txt = await page.evaluate(() => document.body.innerText.slice(0, 300))
      check(false, '刷新后能找到集合面板（列表或面板本身）', txt)
    } else if (nav === 'have-list') {
      await page.evaluate((name) => {
        for (const c of document.querySelectorAll('.wh-card')) {
          const t = c.querySelector('.wh-card-t')
          if (t && (t.textContent || '').trim() === name) { c.click(); return }
        }
      }, ITEM_LABEL)
    }
    await page.evaluate((name) => {
      for (const c of document.querySelectorAll('.wh-card')) {
        const t = c.querySelector('.wh-card-t')
        if (t && (t.textContent || '').trim() === name) { c.click(); return }
      }
    }, ITEM_LABEL)
    await page.waitForSelector('.rnv-stat', { timeout: 25000 })

    const filters = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.rnv-filters .rnv-filter-row'))
      return rows.map((r) => ({
        kind: r.getAttribute('data-filter'),
        head: (r.querySelector('.rnv-filter-h') || {}).textContent || '',
      }))
    })
    check(filters.length === 2 && filters[0].kind === 'type' && filters[1].kind === 'tag', '集合里筛选区也是两行（类型 / 标签）')

    const depths = await page.evaluate(() => {
      const want = ['集合冒烟一层', '集合冒烟二层', '集合冒烟三层', '集合冒烟四层']
      return want.map((w) => {
        const row = Array.from(document.querySelectorAll('.rnv-node')).find((n) => (n.textContent || '').indexOf(w) >= 0)
        if (!row) return null
        const ind = row.querySelector('.rnv-indent')
        return ind ? parseInt(getComputedStyle(ind).width, 10) : 0
      })
    })
    check(
      depths.length === 4 && depths.every((d) => d !== null) && depths[3] > depths[2] && depths[2] > depths[1] && depths[1] > depths[0],
      '集合里四层嵌套也是逐层缩进（' + depths.join(' → ') + 'px）',
    )

    // 删除走直连（conn.request），不走页面里的 fetch：页面里那份被集合
    // 代理改写过，「删掉了没」这种结论不该由它来给。
    const del = await conn.request(HUB_API + '/node', 'POST', { id: deepp.ids[0], delete: true, cascade: true })
    check(del.status === 200, '集合里删掉了那棵四层分组', 'status=' + del.status + ' ' + String(del.body).slice(0, 120))
    const stAfter = await conn.request(HUB_API + '/state')
    let rest = []
    try {
      rest = (JSON.parse(stAfter.body).nodes || []).filter((n) => /集合冒烟[一二三四]层/.test(n.name))
    } catch { rest = [] }
    check(rest.length === 0, '集合里四层嵌套删干净了', rest.map((n) => n.name).join(', '))
  }

  console.log('\n[11] 左栏能搜分组（集合里也验：折叠着也能搜到里层，祖先一起铺出来）')
  // 集合里面板的折叠状态存在隔离数据目录里的 settings.collapsed，
  // 和独立插件那份互不相干；所以这一节在集合里必须单独跑一次。
  const nsearch = await (async () => {
    const mk = async (name, parentId) => {
      const r = await page.evaluate(async (arg) => {
        const res = await fetch('resource-nav/node', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: arg.name, parentId: arg.parentId }),
        })
        const text = await res.text()
        let j = null
        try { j = JSON.parse(text) } catch {}
        return { status: res.status, createdId: j && j.createdId, error: j && j.error, head: text.slice(0, 160) }
      }, { name, parentId })
      if (!r || !r.createdId) {
        console.log('  · 建「' + name + '」失败：status=' + (r && r.status) + ' error=' + (r && r.error) + ' head=' + (r && r.head))
      }
      return r && r.createdId
    }
    const suffix = Date.now().toString(36)
    const want = '集合深层仓库' + suffix
    const outer = await mk('集合搜索外层' + suffix, null)
    const mid = await mk('集合搜索中间层' + suffix, outer)
    const hit = await mk(want, mid)
    await mk('集合搜索无关' + suffix, null)
    if (!hit) return { ok: false, why: '搜索用的三层分组没建成' }
    return { ok: true, want, suffix, outer }
  })()

  if (!nsearch.ok) {
    check(false, '集合里建搜索用的分组失败：' + nsearch.why)
  } else {
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForShellQuiet(page)
    const nav2 = await (async () => {
      for (let i = 0; i < 8; i++) {
        if (await page.locator('.rnv-stat').count()) return 'already-open'
        if (await page.locator('.wh-card').count()) return 'have-list'
        await clickByAria('工作台')
        await page.waitForTimeout(1200)
        if (await page.locator('.rnv-stat').count()) return 'already-open'
        if (await page.locator('.wh-card').count()) return 'have-list'
        await waitForShellQuiet(page)
      }
      return 'none'
    })()
    if (nav2 === 'have-list') {
      await page.evaluate((name) => {
        for (const c of document.querySelectorAll('.wh-card')) {
          const t = c.querySelector('.wh-card-t')
          if (t && (t.textContent || '').trim() === name) { c.click(); return }
        }
      }, ITEM_LABEL)
    }
    await page.waitForSelector('.rnv-stat', { timeout: 25000 })

    const got = await page.evaluate(async (arg) => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      const out = {}
      const rowOf = (name) =>
        Array.from(document.querySelectorAll('.rnv-node')).find((r) => {
          const n = r.querySelector('.rnv-node-name')
          return n && (n.textContent || '').trim() === name
        })

      const outerRow = rowOf('集合搜索外层' + arg.suffix)
      if (outerRow) {
        const caret = outerRow.querySelector('.rnv-caret')
        if (caret) caret.click()
        await wait(300)
      }
      out.hiddenWhenCollapsed = !rowOf(arg.want)

      const input = document.querySelector('.rnv-side-search input')
      if (!input) return { ok: false, why: '集合里没有左栏搜索框' }
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, arg.want)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await wait(400)

      out.foundHit = !!rowOf(arg.want)
      out.ancestorShown = !!rowOf('集合搜索中间层' + arg.suffix)
      out.unrelatedHidden = !rowOf('集合搜索无关' + arg.suffix)
      const hitRow = rowOf(arg.want)
      out.hitMarked = !!hitRow && hitRow.getAttribute('data-hit') === '1'
      const clearBtn = document.querySelector('.rnv-side-search .rnv-clear')
      if (clearBtn) clearBtn.click()
      await wait(300)
      out.restoredAfterClear = !!rowOf('集合搜索无关' + arg.suffix)
      return { ok: true, ...out }
    }, nsearch)

    if (!got.ok) {
      check(false, '集合里左栏搜索没跑起来：' + got.why)
    } else {
      check(got.hiddenWhenCollapsed, '集合里折叠之后里层分组看不见（基线确认）')
      check(got.foundHit, '集合里折叠状态下也能搜到里层分组')
      check(got.ancestorShown, '集合里命中项的祖先链一起铺出来')
      check(got.unrelatedHidden, '集合里没命中的分组被收起来了')
      check(got.hitMarked, '集合里命中行有高亮标记（data-hit=1）')
      check(got.restoredAfterClear, '集合里清除后无关分组回来了')
    }

    // 收尾走直连：结论不该由被代理改写过的页面 fetch 来给
    const st = await conn.request(HUB_API + '/state')
    let roots = []
    try {
      roots = (JSON.parse(st.body).nodes || []).filter((n) => /^集合搜索(外层|无关)/.test(n.name) && !n.parentId)
    } catch { roots = [] }
    for (const n of roots) await conn.request(HUB_API + '/node', 'POST', { id: n.id, delete: true, cascade: true })
    const st2 = await conn.request(HUB_API + '/state')
    let rest = []
    try {
      rest = (JSON.parse(st2.body).nodes || []).filter((n) => n.name.indexOf(nsearch.suffix) >= 0)
    } catch { rest = [] }
    check(rest.length === 0, '集合里搜索冒烟造的分组都删干净了', rest.map((n) => n.name).join(', '))
  }

console.log('\n[12] 弹窗里按 Enter 能保存（集合里同样）')
  // 集合里面板挂在宿主那份 React 上，keydown 会先过 shell 的容器再冒泡到遮罩，
  // 路径和独立插件不完全一样 —— 所以这一节要在集合里独立验一次。
  const enterSave = await page.evaluate(async () => {
    const out = {}
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    const title = '集合回车条目' + Date.now().toString(36)

    const addBtn = Array.from(document.querySelectorAll('.rnv-bar button')).find((b) => /添加/.test(b.textContent || ''))
    if (!addBtn) return { ok: false, why: '找不到「＋ 添加」' }
    addBtn.click()
    await wait(400)
    const mask = document.querySelector('.rnv-mask')
    if (!mask) return { ok: false, why: '弹窗没开' }

    const inputs = Array.from(mask.querySelectorAll('input'))
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(inputs[0], 'https://enter.example.com/' + title)
    inputs[0].dispatchEvent(new Event('input', { bubbles: true }))
    setter.call(inputs[1], title)
    inputs[1].dispatchEvent(new Event('input', { bubbles: true }))
    await wait(200)

    const ta = mask.querySelector('textarea')
    out.taExists = !!ta
    if (ta) {
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await wait(400)
    }
    out.stillOpenAfterTa = !!document.querySelector('.rnv-mask')

    const mask2 = document.querySelector('.rnv-mask')
    if (!mask2) return { ok: false, why: 'textarea 那一按把弹窗关掉了', ...out }
    mask2.querySelector('input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await wait(700)
    out.closedAfterEnter = !document.querySelector('.rnv-mask')

    const r = await fetch('resource-nav/state')
    const st = await r.json()
    out.saved = (st.items || []).some((i) => (i.title || '') === title)
    out.title = title
    return { ok: true, ...out }
  })

  if (!enterSave.ok) {
    check(false, '集合里回车保存没跑起来：' + (enterSave.why || '未知'), JSON.stringify(enterSave))
  } else {
    check(enterSave.taExists, '集合里弹窗也有备注多行框')
    check(enterSave.stillOpenAfterTa, '集合里 textarea 按 Enter 是换行，没提交')
    check(enterSave.closedAfterEnter, '集合里普通输入框按 Enter 直接保存并关掉')
    check(enterSave.saved, '集合里 Enter 存下来的那条真的落盘了')
    await page.evaluate(async (t) => {
      const r = await fetch('resource-nav/state')
      const st = await r.json()
      for (const it of st.items || []) {
        if ((it.title || '') === t) {
          await fetch('resource-nav/item', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: it.id, delete: true }),
          })
        }
      }
    }, enterSave.title)
  }

  console.log('\n[13] 键盘能用（集合里也验：Esc 关菜单 + 上下键走 + 焦点不丢）')
  // 集合用 fakeWindow 加载 bundle，React 是宿主那一份、hook 校验同样严格。
  // 早前键盘 hook 放在 `if (!s) return` 之后，真 React 报 #310 把整个 main 槽位崩掉
  // （面板根本不出现），迷你 React 测不出来 —— 所以这一节必须在真浏览器里跑。
  const kbd = await page.evaluate(async () => {
    const out = {}
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await wait(120)

    const cards = Array.from(document.querySelectorAll('.rnv-card'))
    if (!cards.length) return { ok: false, why: '没有卡片可以右键' }
    cards[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }))
    await wait(250)
    out.menuOpened = !!document.querySelector('.rnv-menu')
    if (!out.menuOpened) return { ok: false, why: '右键没有弹出菜单' }

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await wait(200)
    out.closedByEsc = !document.querySelector('.rnv-menu')

    cards[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }))
    await wait(250)
    const btns = Array.from(document.querySelectorAll('.rnv-menu button'))
    out.btnCount = btns.length
    if (!btns.length) return { ok: false, why: '菜单里没有按钮', menu: out }

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    await wait(60)
    out.firstFocused = document.activeElement === btns[0]
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
    await wait(60)
    out.wrappedToLast = document.activeElement === btns[btns.length - 1]
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await wait(150)
    out.closedAgain = !document.querySelector('.rnv-menu')
    return { ok: true, ...out }
  })

  if (!kbd.ok) {
    check(false, '集合里的键盘验证没跑起来：' + (kbd.why || '未知'), JSON.stringify(kbd))
  } else {
    check(kbd.menuOpened, '集合里右键能弹出菜单')
    check(kbd.closedByEsc, '集合里 Esc 能关掉菜单')
    check(kbd.btnCount > 1, '集合里菜单有多个可选项（' + kbd.btnCount + ' 个）')
    check(kbd.firstFocused, '集合里按↓焦点落在第一项')
    check(kbd.wrappedToLast, '集合里在第一项按↑回到最后一项（轮转不卡死）')
    check(kbd.closedAgain, '集合里 Esc 再次关掉菜单')
  }

  console.log('\n[14] 集合里也能拖回最外层 —— 用户报的那个死路，两个宿主都得通')
  // 和独立宿主同一套断言：拖到目标行的上边缘 = 移到目标那一层。
  // 集合里额外要确认的是「走的还是相对路径接口」——集合客户端会给 fetch 打补丁，
  // 手写完整前缀会变成双重前缀 404（踩过）。
  const hubMade = await page.evaluate(async () => {
    const post = async (p, body) => {
      const r = await fetch('resource-nav/' + p, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      })
      return r.json()
    }
    const top = await post('node', { name: '集合拖回甲' })
    const sub = await post('node', { name: '集合拖回乙', parentId: top.createdId })
    return [top.createdId, sub.createdId]
  })
  check(!!(hubMade && hubMade[0] && hubMade[1]), '集合里建好了 甲 > 乙 两层分组')

  if (hubMade && hubMade[0] && hubMade[1]) {
    await page.reload({ waitUntil: 'load' }).catch(() => {})
    await ensurePanelOpen()
    await page.waitForFunction(
      () => Array.from(document.querySelectorAll('.rnv-node')).some((n) => /集合拖回甲/.test(n.innerText || '')),
      null,
      { timeout: 20000, polling: 100 },
    ).catch(() => {})

    const hubResult = await page.evaluate(async (ids) => {
      const out = { hasA: false, hasB: false, parentAfter: 'MISSING' }
      // 关键：dragstart 会 setState 触发重渲，之前抓到的行引用可能已经不是文档里的那个。
      // 对着脱离文档的节点 dispatchEvent，React 的委托监听器收不到 —— 表现就是「拖了没反应」。
      // 所以每次派发事件前都重新按名字查一遍。
      const rowOf = (name) => Array.from(document.querySelectorAll('.rnv-node'))
        .find((n) => (n.innerText || '').indexOf(name) >= 0)
      const fire = (el, type, extra) => el.dispatchEvent(new DragEvent(type, {
        bubbles: true, cancelable: true, dataTransfer: extra.dt, clientX: extra.clientX, clientY: extra.clientY,
      }))

      const dt = new DataTransfer()
      let rowB = rowOf('集合拖回乙')
      let rowA = rowOf('集合拖回甲')
      out.hasA = !!rowA
      out.hasB = !!rowB
      if (!rowA || !rowB) return out

      fire(rowB, 'dragstart', { dt })
      await new Promise((r) => setTimeout(r, 150))

      rowA = rowOf('集合拖回甲')
      if (!rowA) { out.why = 'dragstart 之后甲行没了'; return out }
      const rect = rowA.getBoundingClientRect()
      out.rect = { top: rect.top, height: rect.height }
      const at = { dt, clientX: rect.left + 20, clientY: rect.top + 2 }
      fire(rowA, 'dragover', at)
      await new Promise((r) => setTimeout(r, 150))

      rowA = rowOf('集合拖回甲')
      if (!rowA) { out.why = 'dragover 之后甲行没了'; return out }
      out.dragoverFlag = rowA.getAttribute('data-dragover')
      out.dropintoFlag = rowA.getAttribute('data-dropinto')
      fire(rowA, 'drop', at)
      // 轮询「变没变」而不是死等一个固定毫秒数：集合代理第一次转发要等 host 起来，
      // 固定 800ms 曾让这一节随机变红（假装没移动，其实只是还没落盘）。
      let bb = null
      for (let i = 0; i < 30; i += 1) {
        await new Promise((r) => setTimeout(r, 200))
        const st = await (await fetch('resource-nav/state')).json()
        bb = (st.nodes || []).find((n) => n.id === ids[1])
        if (bb && (bb.parentId === null || bb.parentId === undefined)) break
      }
      if (bb) out.parentAfter = bb.parentId === null || bb.parentId === undefined ? 'ROOT' : String(bb.parentId)
      return out
    }, [hubMade[0], hubMade[1]])

    check(hubResult.hasA && hubResult.hasB, '集合里两个分组都渲染出来了')
    check(hubResult.parentAfter === 'ROOT', '集合里乙也回到了最外层，实际：' + hubResult.parentAfter, JSON.stringify(hubResult))

    // 按名字把所有「集合拖回」开头的根分组都清掉：上一次挂掉的残留也一起收走，
    // 否则下一轮清理断言会被垃圾数据带成假绿/假红。
    const preHub = JSON.parse((await conn.request(HUB_API + '/state', 'GET')).body)
    for (const n of (preHub.nodes || []).filter((x) => !x.parentId && /^集合拖回/.test(x.name || ''))) {
      await conn.request(HUB_API + '/node', 'POST', { id: n.id, delete: true, cascade: true })
    }
    const leftHub = JSON.parse((await conn.request(HUB_API + '/state', 'GET')).body)
    check(!(leftHub.nodes || []).some((n) => /集合拖回/.test(n.name)), '集合里拖回冒烟的临时分组清干净了')
  }

  console.log('\n[15] 清掉冒烟数据')
  const removed = await page.evaluate(async () => {
    // 集合里接口是相对代理前缀的 —— 面板自己的 API 前缀就是 resource-nav/
    const r = await fetch('resource-nav/state')
    const s = await r.json()
    const mine = (s.items || []).filter((i) => /集合冒烟条目/.test(i.title || ''))
    for (const it of mine) {
      await fetch('resource-nav/item', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: it.id, delete: true }),
      })
    }
    return mine.length
  })
  check(removed > 0, '删掉了 ' + removed + ' 条')

  console.log('\n[16] 没有前端报错')
  // 集合里别的插件会打自己的接口（ds-bot 的 /api/bot 在集合前缀下必然 404），
  // 那些不是本插件的错，按 URL 前缀过滤掉，只留和 resource-nav 相关的。
  // [deepseek-account] account read failed —— DSH 自己的账号插件读余额失败，
  // 与本插件无关，但它的 console.error 会被我们捕获。不滤掉这一节会永远红。
  const real = pageErrors.filter((e) =>
    !/favicon|net::ERR_|Failed to load resource|\[deepseek-account\]/i.test(e) &&
    !/api\/bot/.test(e))
  check(real.length === 0, '没有和本插件相关的前端报错', real.join('\n'))

  if (failed === 0 && !keep) {
    await page.screenshot({ path: path.join(import.meta.dirname, '..', 'dist', 'smoke-hub.png') })
    console.log('\n截图已存到 dist/smoke-hub.png')
  }
} catch (err) {
  failed++
  console.log('\n✖ 冒烟脚本自己挂了：' + (err && err.message ? err.message : err))
  if (err.stack) console.log(String(err.stack).split('\n').slice(0, 10).join('\n'))
} finally {
  if (!keep) await browser.close()
}

console.log(failed === 0 ? '\n✔ 集合内界面全通。' : '\n✖ ' + failed + ' 项不通过。')
process.exit(failed === 0 ? 0 : 1)
