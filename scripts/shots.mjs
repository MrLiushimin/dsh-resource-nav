// 重新生成 README 用的四张预览图。
//
// 为什么要重拍：旧图是「类型/标签挤在一行」「应用清单 40 项带噪音」那版，
// 用户看到的界面早就不是那样了。文档里的图必须是当前代码拍出来的。
//
// 用法：
//   node scripts/shots.mjs             # 库里是空的就直接灌示例数据拍；库里有东西先备份再停下
//   node scripts/shots.mjs --keep      # 不灌示例数据，直接拍你库里的真实内容
//   node scripts/shots.mjs --allow-clear  # 确认清库（已自动备份到 backups/）
//
// ★ 这里踩过一次大坑：早期版本无条件「清空 + 灌示例」，有人在真实资源库上跑它，
//   一整库的资源就这么没了（HTTP 接口没有任何隔离，DSH_HOME 指向的就是真库）。
//   所以现在动数据之前必须过 guard()：非空库先自动备份，然后默认拒绝执行。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { connect, readSecret, makeCookie } from './live.mjs'
import { guardDestructive } from './lib/destructive-guard.mjs'

const headed = process.argv.includes('--headed')
const KEEP = process.argv.includes('--keep')
const ALLOW_CLEAR = process.argv.includes('--allow-clear')
const OUT = path.join(import.meta.dirname, '..', 'dist')

const conn = await connect({ verbose: false })
const base = `http://127.0.0.1:${conn.PORT}`
const API = '/resource-nav'

const pw = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'playwright-core', 'index.mjs')
const { chromium } = await import(pathToFileURL(pw).href)

// ---------- 动数据之前先问过这一关 ----------
const guard = async () => guardDestructive({ conn, API, tag: 'before-shots' })

// ---------- 先灌一份示例数据 ----------
async function seed() {
  const post = (p, body) => conn.request(API + p, 'POST', body).then((r) => {
    try { return JSON.parse(r.body) } catch { return null }
  })
  // 清空：根分组 cascade + 残留条目
  const st = JSON.parse((await conn.request(API + '/state')).body)
  for (const n of (st.nodes || []).filter((x) => !x.parentId)) {
    await post('/node', { id: n.id, delete: true, cascade: true })
  }
  for (const it of (st.items || [])) await post('/item', { id: it.id, delete: true })

  const node = async (name, icon, parentId = null) => {
    const j = await post('/node', { name, icon, parentId })
    return j && j.createdId
  }
  const item = (body) => post('/item', body)

  const proj = await node('项目', '🚀')
  const ds = await node('DeepSeek 相关', '📦', proj)
  const web = await node('常用网站', '🌐')
  const tool = await node('系统工具', '🛠')

  // 示例条目必须指向**真实存在**的目录，否则卡片上会挂一条红字「找不到」。
  // 这两条原来写死 D:\work\...，在没那个盘的机器上必然红 —— 改成从脚本位置推出来。
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const sibling = path.join(path.dirname(repoRoot), 'workbench-hub')
  await item({ type: 'folder', target: repoRoot, title: '资源导航（本插件）', nodeId: proj, tags: ['插件'], pinned: true })
  await item({ type: 'folder', target: fs.existsSync(sibling) ? sibling : repoRoot, title: 'workbench-hub 集合插件', nodeId: proj, tags: ['插件', '工作区'] })
  await item({ type: 'url', target: 'https://github.com/deepseek-ai', title: 'DeepSeek GitHub', nodeId: ds, tags: ['参考', '开发'], pinned: true })
  await item({ type: 'url', target: 'https://github.com', title: 'GitHub', nodeId: web, tags: ['开发'] })
  await item({ type: 'url', target: 'https://stackoverflow.com', title: 'Stack Overflow', nodeId: web, tags: ['开发', '参考'] })
  await item({ type: 'url', target: 'https://developer.mozilla.org', title: 'MDN 文档', nodeId: web, tags: ['参考'] })
  await item({ type: 'file', target: 'C:\\Windows\\win.ini', title: 'win.ini', nodeId: tool, tags: ['系统', '配置'] })
  await item({ type: 'folder', target: 'C:\\Windows\\System32', title: 'System32', nodeId: tool, tags: ['系统'] })
  await item({ type: 'cmd', target: 'dir', title: '列当前目录（命令示例）', nodeId: tool, tags: ['命令'] })
  await item({ type: 'text', target: '这是一条纯文本片段：点一下会复制到剪贴板。', title: '文本片段示例', nodeId: tool, tags: ['示例'] })
  await item({ type: 'folder', target: path.dirname(repoRoot), title: '工作区根目录', nodeId: null, tags: ['工作区'] })
  await item({ type: 'url', target: 'https://www.deepseek.com', title: 'DeepSeek 官网', nodeId: null, tags: ['参考'] })
  return { proj, ds, web, tool }
}

if (KEEP) {
  console.log('--keep：不灌示例数据，直接拍你库里的真实内容。')
} else {
  const g = await guard()
  if (!g.ok) process.exit(2)
  console.log('灌示例数据…')
  await seed()
}

// ---------- 开浏览器 ----------
const browser = await chromium.launch({ channel: 'msedge', headless: !headed })
const context = await browser.newContext({ viewport: { width: 1280, height: 860 } })
const cookie = makeCookie(readSecret(), `127.0.0.1:${conn.PORT}`)
await context.addCookies([{ ...cookie, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }])
const page = await context.newPage()
await page.goto(base + '/', { waitUntil: 'domcontentloaded' })

/** 等 shell 收敛：正文连续 600ms 不变 */
async function quiet() {
  await page.waitForFunction(
    () => {
      if (!window.__q) {
        window.__q = { len: -1, since: Date.now() }
        new MutationObserver(() => { window.__q.len = -1 })
          .observe(document.body, { childList: true, subtree: true, characterData: true })
      }
      const len = document.body.innerText.length
      if (len !== window.__q.len) { window.__q.len = len; window.__q.since = Date.now() }
      return len > 50 && Date.now() - window.__q.since > 600
    },
    null,
    { timeout: 30000, polling: 100 },
  ).catch(() => {})
}

/** 侧栏 rail 里按钮 0x0，Playwright 点不动 —— 走 DOM click（触发的仍是 React onClick） */
async function clickAria(label) {
  return page.evaluate((l) => {
    const b = document.querySelector('button[aria-label="' + l + '"]')
    if (!b) return false
    b.click()
    return true
  }, label)
}

/** 启动期点 main 槽位会被「恢复会话」顶掉，所以循环重试 */
async function openPanel() {
  await quiet()
  for (let i = 0; i < 8; i++) {
    if (await page.locator('.rnv-stat').count()) return true
    await clickAria('资源导航')
    const ok = await page.waitForSelector('.rnv-stat', { timeout: 4000 }).then(() => true).catch(() => false)
    if (ok) return true
    await page.waitForTimeout(1200)
    await quiet()
  }
  return false
}

console.log('打开面板…')
if (!(await openPanel())) throw new Error('面板没打开')
await page.waitForTimeout(600)

// 截图是给文档用的，外壳自己的浮层不能进画面：
// - `.dmg-launcher` 右下角小游戏悬浮球（z-index 2147482900）
// - 左下角「小游戏新版本可用」提示条（z-index 2147483000，一个没有稳定 class 的匿名 div）
// 这两样都不是本插件的 UI，留着会让读者以为是资源导航的一部分。
// 先按选择器压，再按文案兜底（提示条是内联样式的匿名节点，选择器抓不住）。
async function hideShellNoise() {
  await page.evaluate(() => {
    if (!document.getElementById('rnv-shot-hide')) {
      const s = document.createElement('style')
      s.id = 'rnv-shot-hide'
      s.textContent = '.dmg-launcher{display:none!important}'
      document.head.appendChild(s)
    }
    for (const el of document.querySelectorAll('body > div')) {
      const t = el.textContent || ''
      if (!/小游戏/.test(t) || !/可用/.test(t)) continue
      const r = el.getBoundingClientRect()
      if (r.height > 0 && r.height < 80) el.style.setProperty('display', 'none', 'important')
    }
  })
}

/** 统一出口：先压掉外壳噪声再拍，省得每个调用点各写一遍。 */
async function shoot(name) {
  await hideShellNoise()
  await page.waitForTimeout(150)
  await page.screenshot({ path: path.join(OUT, name) })
}

// 展开所有分组，让缩进层级看得见
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('.rnv-side button')).find((x) => /全部展开/.test(x.textContent || ''))
  if (b) b.click()
})
await page.waitForTimeout(400)

console.log('拍看板…')
await shoot('preview-board.png')

console.log('拍列表…')
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('.rnv-bar button')).find((x) => /列表/.test(x.textContent || ''))
  if (b) b.click()
})
await page.waitForSelector('.rnv-row', { timeout: 8000 })
await page.waitForTimeout(300)
await shoot('preview-list.png')

// 切回看板再拍应用挑选器（挑选器只在「添加」弹窗里）
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('.rnv-bar button')).find((x) => /看板/.test(x.textContent || ''))
  if (b) b.click()
})
await page.waitForSelector('.rnv-card', { timeout: 8000 })

console.log('拍应用挑选器…')
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('.rnv-bar button')).find((x) => /添加/.test(x.textContent || ''))
  if (b) b.click()
})
await page.waitForSelector('.rnv-dialog', { timeout: 8000 })
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('.rnv-dialog button')).find((x) => /已安装的应用|从已安装应用里选/.test(x.textContent || ''))
  if (b) b.click()
})
await page.waitForSelector('.rnv-applist .rnv-chip', { timeout: 15000 })
await page.waitForTimeout(300)
await shoot('preview-app-picker.png')

// 关掉弹窗，别让它留在库里
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('.rnv-dialog-foot button')).find((x) => /取消/.test(x.textContent || ''))
  if (b) b.click()
})

console.log('拍深层嵌套左栏…')
// 再建两层，让「无限层级」在图上真的看得出来（项目 > DeepSeek 相关 > 示例深层 > 更深一层）
const deep1 = await conn.request(API + '/node', 'POST', { name: '示例深层分组', icon: '🧪', parentId: (await (async () => {
  const st = JSON.parse((await conn.request(API + '/state')).body)
  return (st.nodes || []).find((n) => n.name === 'DeepSeek 相关')?.id
})()) }).then((r) => { try { return JSON.parse(r.body).createdId } catch { return null } })
await conn.request(API + '/node', 'POST', { name: '更深一层', icon: '🔬', parentId: deep1 })
await page.reload({ waitUntil: 'domcontentloaded' })
if (!(await openPanel())) throw new Error('刷新后面板没打开')
await page.evaluate(() => {
  const b = Array.from(document.querySelectorAll('.rnv-side button')).find((x) => /全部展开/.test(x.textContent || ''))
  if (b) b.click()
})
await page.waitForTimeout(500)
await shoot('preview-node.png')

// 清掉刚加的两个演示分组，别污染用户的库
await conn.request(API + '/node', 'POST', { id: deep1, delete: true, cascade: true })

console.log('拍右键菜单…')
// 菜单是浮层，位置依赖真实布局（fixed + 量完尺寸再翻转），所以只能在真浏览器里拍。
// 两张：条目菜单（分区 + 候选收成子菜单）和分组菜单（完全另一套动作）。
await page.reload({ waitUntil: 'domcontentloaded' })
if (!(await openPanel())) throw new Error('刷新后面板没打开（菜单那张）')
await page.waitForSelector('.rnv-card', { timeout: 10000 })
await page.evaluate(() => {
  const c = document.querySelector('.rnv-card')
  const r = c.getBoundingClientRect()
  c.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, clientX: Math.round(r.left + 40), clientY: Math.round(r.top + 30),
  }))
})
// 候选要等 reg query 回来，抓早了拍到的是「查找可用程序…」
await page.waitForFunction(
  () => {
    const m = document.querySelector('.rnv-menu')
    return m && !(m.innerText || '').includes('查找可用程序…')
  },
  null, { timeout: 20000, polling: 50 },
).catch(() => {})
await page.waitForTimeout(250)
await shoot('preview-menu-item.png')

// 关掉条目菜单，再右键一个分组行
await page.evaluate(() => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
})
await page.waitForTimeout(200)
await page.evaluate(() => {
  // 「全部资源」「未分组」是内置行，没有右键菜单 —— 必须挑真正的分组。
  const skip = ['全部资源', '未分组']
  const row = Array.from(document.querySelectorAll('.rnv-node')).find((x) => {
    const n = x.querySelector('.rnv-node-name')
    const t = n ? (n.textContent || '').trim() : ''
    return t && skip.indexOf(t) < 0
  })
  if (!row) return
  const r = row.getBoundingClientRect()
  row.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, clientX: Math.round(r.right - 30), clientY: Math.round(r.bottom - 2),
  }))
})
await page.waitForTimeout(300)
await shoot('preview-menu-node.png')
await page.evaluate(() => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
})

console.log('拍左栏搜分组…')
// 这一张要证明「折叠着也能搜到」：先折起「项目」，再搜一个只在里层的名字。
// 临时分组名字带后缀，拍完按 id 删 —— 不能靠名字判归属（用户库里也可能有同名的）。
const suffix = '' // 名字要直接出现在 README 图里，所以不加临时后缀；归属靠下面的 id 判
const mkNode = async (body) => {
  const r = await conn.request(API + '/node', 'POST', body)
  try { return JSON.parse(r.body).createdId } catch { return null }
}
const so = await mkNode({ name: '前端项目' })
const sm = await mkNode({ name: '组件库', parentId: so })
await mkNode({ name: '资源导航面板', parentId: sm })
await page.reload({ waitUntil: 'domcontentloaded' })
if (!(await openPanel())) throw new Error('刷新后面板没打开（搜分组那张）')
await page.waitForSelector('.rnv-side-search input', { timeout: 10000 })
await page.evaluate((sfx) => {
  const row = Array.from(document.querySelectorAll('.rnv-node')).find((r) => {
    const n = r.querySelector('.rnv-node-name')
    return n && (n.textContent || '').trim() === '前端项目'
  })
  if (row) { const c = row.querySelector('.rnv-caret'); if (c) c.click() }
}, suffix)
await page.waitForTimeout(400)
await page.evaluate(() => {
  const input = document.querySelector('.rnv-side-search input')
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  setter.call(input, '资源导航')
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
await page.waitForTimeout(700)
await shoot('preview-side-search.png')
await conn.request(API + '/node', 'POST', { id: so, delete: true, cascade: true })

console.log('完成。')
await browser.close()
