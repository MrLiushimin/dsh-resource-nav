/**
 * 真机验一件事：图文混合的条目，剪贴板里**不该有 image/png**。
 *
 * 为什么非要真浏览器：剪贴板是浏览器的实现，`ClipboardItem` 里放了哪些格子只有
 * 真写一次、再 `navigator.clipboard.read()` 读回来才作数。单测里那个 FakeClipboardItem
 * 只是把我们自己传进去的 map 存下来，它证明不了「放了三格给出去会怎样」。
 *
 * 验两组：
 *   1. 有正文 + 有图 → 只有 text/html、text/plain（不放 png，否则钉钉让人选、微信只贴图）
 *   2. 只有图       → 有 image/png（纯图没有「选文字还是选图」这回事）
 *
 * 全程只造带「剪贴验」前缀的数据，结尾清干净。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { connect, makeCookie, readSecret } from './live.mjs'

const TAG = '剪贴验'
const { PORT } = await connect()

const { chromium } = await import(
  pathToFileURL(
    path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'playwright-core', 'index.mjs'),
  ).href
)

let failures = 0
function check(ok, label, extra) {
  if (ok) console.log('  ✔ ' + label + (extra ? '（' + extra + '）' : ''))
  else {
    failures += 1
    console.log('  ✖ ' + label + (extra ? '：' + extra : ''))
  }
}

const browser = await chromium.launch({ channel: 'msedge', headless: true })
const ctx = await browser.newContext()
await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], {
  origin: 'http://127.0.0.1:' + PORT,
})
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

// 图必须是一张 Chromium 真解得开的 PNG。
// 手搓的几十字节小图（只塞了最小 IDAT）会被剪贴板拒收：
// `DataError: Failed to read or decode ClipboardItemData for type image/png`
// —— README 里记过这条，第一版探针又踩了一次。所以让浏览器自己用 canvas 画一张。
async function makePngDataUrl() {
  return page.evaluate(() => {
    const cv = document.createElement('canvas')
    cv.width = 64
    cv.height = 40
    const g = cv.getContext('2d')
    g.fillStyle = '#2563eb'
    g.fillRect(0, 0, 64, 40)
    g.fillStyle = '#fff'
    g.font = '16px sans-serif'
    g.fillText('图', 18, 26)
    return cv.toDataURL('image/png')
  })
}

async function openPanel() {
  await page.goto('http://127.0.0.1:' + PORT + '/', { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(4500)
  await page.evaluate(() => {
    const b = document.querySelector('button[aria-label="资源导航"]')
    if (b) b.click()
  })
  await page.waitForSelector('.rnv-stat', { timeout: 20000 })
  await page.waitForTimeout(1200)
  // 面板会记着上次停在哪个分组，新造的条目在「未分组」里 —— 先点回「全部资源」，
  // 否则卡片根本不在页面上，点不到，剪贴板永远是空的（第一版就是这么假红的）。
  await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.rnv-node'))
    const all = rows.find((r) => (r.innerText || '').replace(/\s/g, '').startsWith('全部资源'))
    if (all) {
      const name = all.querySelector('.rnv-node-name')
      ;(name || all).click()
    }
  })
  await page.waitForTimeout(700)
}

async function api(p, method, body) {
  return page.evaluate(
    async ({ p, method, body }) => {
      const r = await fetch('resource-nav/' + p, {
        method: method || 'GET',
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
      })
      return { status: r.status, body: await r.text() }
    },
    { p, method, body },
  )
}

async function cleanup() {
  const st = JSON.parse((await api('state')).body)
  const ids = st.items.filter((it) => String(it.title || '').startsWith(TAG)).map((it) => it.id)
  if (ids.length) await api('item/batch', 'POST', { ids })
  const st2 = JSON.parse((await api('state')).body)
  const nodes = st2.nodes.filter((n) => String(n.name || '').startsWith(TAG)).map((n) => n.id)
  for (const id of nodes) await api('node', 'POST', { id, delete: true, cascade: true })
  return ids.length + nodes.length
}

try {
  await openPanel()
  await cleanup()

  // ── 一、图文混合
  const PNG = await makePngDataUrl()
  const up = JSON.parse((await api('asset', 'POST', { dataUrl: PNG })).body)
  check(/^[a-f0-9]{16}\.png$/.test(String(up.name || '')), '先往库里存一张真 PNG', String(up.name || up.error))

  const mixed = TAG + '图文混排'
  await api('item', 'POST', {
    type: 'text',
    title: mixed,
    target: '第一行正文\n第二行正文\n![截图](asset:' + up.name + ')',
  })
  await page.waitForTimeout(400)
  await openPanel()

  await page.evaluate((title) => {
    const cards = Array.from(document.querySelectorAll('.rnv-card'))
    const hit = cards.find((c) => (c.innerText || '').includes(title))
    if (hit) hit.click()
  }, mixed)
  await page.waitForTimeout(900)

  const types = await page.evaluate(async () => {
    const items = await navigator.clipboard.read()
    const out = []
    for (const it of items) for (const t of it.types) out.push(t)
    return out
  })
  check(types.includes('text/html'), '混合内容带 text/html', types.join(','))
  check(types.includes('text/plain'), '混合内容带 text/plain')
  check(!types.includes('image/png'), '混合内容不放 image/png（放了就会让人选 / 微信只贴图）')

  const plain = await page.evaluate(async () => {
    const items = await navigator.clipboard.read()
    for (const it of items) {
      if (it.types.includes('text/plain')) return it.getType('text/plain').then((b) => b.text())
    }
    return ''
  })
  check(/第一行正文/.test(plain) && /第二行正文/.test(plain), 'text/plain 里正文完整（含换行）')
  check(!/\]\(asset:/.test(plain), 'text/plain 里没有 asset: 语法残留')

  const html = await page.evaluate(async () => {
    const items = await navigator.clipboard.read()
    for (const it of items) {
      if (it.types.includes('text/html')) return it.getType('text/html').then((b) => b.text())
    }
    return ''
  })
  check(/<img /.test(html), 'text/html 里图片是真 <img> 标签')
  check(/src="data:image\/png;base64,/.test(html), '图片内联成 data URL（带出去才不会破图）')
  check(!/\]\(asset:/.test(html), 'text/html 里也没有 asset: 语法')

  // ── 二、纯图
  const onlyImg = TAG + '纯图'
  await api('item', 'POST', {
    type: 'text',
    title: onlyImg,
    target: '![只有图](asset:' + up.name + ')',
  })
  await page.waitForTimeout(400)
  await openPanel()

  await page.evaluate((title) => {
    const cards = Array.from(document.querySelectorAll('.rnv-card'))
    const hit = cards.find((c) => (c.innerText || '').includes(title))
    if (hit) hit.click()
  }, onlyImg)
  await page.waitForTimeout(900)

  const got2 = await page.evaluate(async () => {
    const items = await navigator.clipboard.read()
    const out = { types: [], plain: '', html: '' }
    for (const it of items) {
      for (const t of it.types) out.types.push(t)
      if (it.types.includes('text/plain')) out.plain = await it.getType('text/plain').then((b) => b.text())
      if (it.types.includes('text/html')) out.html = await it.getType('text/html').then((b) => b.text())
    }
    return out
  })
  // 纯图的 text/plain 必须是空的 —— 这同时也是「上一次的混合内容还留在剪贴板里」的判据：
  // 如果这里能读到上一次的正文，说明这张卡片根本没被点到（第一版就是这么假红的）。
  check(got2.plain.trim() === '', '纯图条目把剪贴板换成了空的纯文字（不是上一次的残留）', JSON.stringify(got2.plain.slice(0, 40)))
  check(got2.types.includes('image/png'), '纯图条目剪贴板里有 image/png', got2.types.join(','))

  check(pageErrors.length === 0, '全程没有 pageerror', pageErrors.join(' | '))
} finally {
  const n = await cleanup().catch(() => 0)
  console.log('  清理：删了 ' + n + ' 项')
  await browser.close()
  for (const f of fs.existsSync(os.tmpdir()) ? fs.readdirSync(os.tmpdir()) : []) {
    if (f.startsWith('剪贴验')) fs.rmSync(path.join(os.tmpdir(), f), { force: true })
  }
}

console.log(failures ? '✖ 有 ' + failures + ' 项没过' : '✔ 全部通过')
process.exit(failures ? 1 : 0)
