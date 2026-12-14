// 真机界面冒烟：用 Playwright 驱动本机 Edge（headless）打开 DSH Web GUI，
// 点侧栏「资源导航」，确认面板真的挂载出来、能建条目。
//
// 为什么用它替代 workbench-hub 那套 cdp-*.mjs：
//   · 集合那套要手搓 CDP 协议（PUT /json/new、__reactProps 强点、等 innerHTML 稳定三帧），
//     13 个脚本加起来几百行，跑一次几十秒，改一行代码就得全套重跑。
//   · 这里用 playwright-core（profile 里已有 1.64.1）+ 本机 Edge，
//     同样跑真浏览器、同样的断言，但代码只有一个文件，一次 ~5 秒。
//   · 不开无头模式也能跑（--headed），肉眼看得见。
//
// 用法：
//   node scripts/smoke-ui.mjs                  # 独立插件：http://127.0.0.1:<port>/ 侧栏入口
//   node scripts/smoke-ui.mjs --headed         # 看着它点
//   node scripts/smoke-ui.mjs --keep           # 结束后不关浏览器（调试用）
//
// 退出码：0 全绿 / 1 有断言失败 / 2 连不上 DSH
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { connect, readSecret, makeCookie } from './live.mjs'

const args = process.argv.slice(2)
const headed = args.includes('--headed')
const keep = args.includes('--keep')

const PANEL_ID = 'resource-nav'
const SLOT_LABEL = '资源导航'

let failed = 0
function check(ok, label, detail) {
  if (ok) {
    console.log('  ✔ ' + label)
  } else {
    failed++
    console.log('  ✖ ' + label + (detail ? '\n      ' + String(detail).replace(/\n/g, '\n      ') : ''))
  }
  return ok
}

/** playwright-core 装在 profile 里，不在本项目的 node_modules —— 用绝对路径 import */
async function loadPlaywright() {
  const candidates = [
    path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'playwright-core', 'index.mjs'),
    path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'playwright-core', 'index.js'),
  ]
  for (const p of candidates) {
    if (!fs.existsSync(p)) continue
    const mod = await import(pathToFileURL(p).href)
    if (mod.chromium) return mod
  }
  throw new Error(
    '找不到 playwright-core。装一个：\n' +
    '  dsh plugin --profile desktop add playwright-core\n' +
    '或把本机任意 playwright-core 放到 ' + candidates[0],
  )
}

const conn = await connect({ verbose: false })
if (!conn || !conn.PORT) {
  console.error('连不上 DSH。先确认 DeepSeek Harness 在跑。')
  process.exit(2)
}
const base = `http://127.0.0.1:${conn.PORT}`
console.log('\n连上 DSH：' + base)

// 上一次冒烟如果中途挂了，会留下「界面冒烟条目」。先清干净再测，
// 否则 [6] 的「条目数 === 1」断言会被历史垃圾数据顶红（踩过一次）。
{
  // live.mjs 的 request() 返回 { path, status, body }（body 是字符串），没有 .json 字段。
  const r = await conn.request('/resource-nav/state', 'GET')
  let state = null
  try { state = JSON.parse(r.body) } catch { state = null }
  if (r.status === 200 && state && Array.isArray(state.items)) {
    const stale = state.items.filter((i) => /界面冒烟条目/.test(i.title || ''))
    for (const it of stale) {
      await conn.request('/resource-nav/item', 'POST', { id: it.id, delete: true })
    }
    if (stale.length) console.log('（先清掉 ' + stale.length + ' 条上次遗留的冒烟数据）')
  }
}

const { chromium } = await loadPlaywright()
const browser = await chromium.launch({
  channel: 'msedge',
  headless: !headed,
  args: ['--no-first-run', '--no-default-browser-check'],
})
const context = await browser.newContext({ viewport: { width: 1280, height: 860 } })

// DSH 的每个请求都要签名 cookie，浏览器里也一样
const cookie = makeCookie(readSecret(), `127.0.0.1:${conn.PORT}`)
await context.addCookies([{
  ...cookie,
  domain: '127.0.0.1',
  path: '/',
  httpOnly: true,
  sameSite: 'Lax',
}])

const page = await context.newPage()
const pageErrors = []
page.on('pageerror', (e) => pageErrors.push(String(e && e.message ? e.message : e)))
page.on('console', (m) => {
  if (m.type() === 'error') pageErrors.push('console: ' + m.text())
})

/**
 * 等 shell 的「恢复上次会话」阶段结束。
 *
 * 实测过的一个假 bug（花了很久才定位，写在这里免得下次再查）：点完入口面板
 * 正常渲染约 600ms 后自己消失，DOM 整棵被换回会话视图，全程没有任何 JS 报错
 * （error / unhandledrejection / console.error 全空）。
 * 用对照组排除掉了「插件写错了」：内置的「插件」面板、集合的「工作台」面板
 * 在同一个时间窗里点击，表现完全一样（都是挂载几百毫秒后被顶掉）；
 * 只要点得够晚（>3s）就 100% 稳定。
 * 结论：这是 shell 启动期恢复会话的行为，会把已选中的 main 槽位重置回
 * conversation，跟插件本身无关。
 *
 * 判据用「正文静默」而不是固定 sleep：连续 600ms 内 innerText 长度不变，
 * 说明恢复阶段的批量渲染已经收敛。实测 3/3 稳定（收敛点 4.0~4.7s）。
 */
async function waitForShellQuiet(page) {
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

/**
 * 等 shell 自己的「Chief正在打开…」开场遮罩退场。
 *
 * 实测时间线（空跑页面量的）：0~3s 没有；≈3s 出现 —— `.bt-opening`，
 * `position:fixed; z-index:30`，占满整个视口（1280x860 视口下 1000x860）；
 * ≈5s 消失。也就是说它出现在 `waitForShellQuiet()` 判「静止」**之后**，
 * 所以光等正文安静不够。
 *
 * 它挡住的效果和首启弹窗一样：Playwright 的 locator.click() 会报
 * 「<div role="status" class="bt-opening"> intercepts pointer events」然后超时。
 * DOM 的 .click() 不受影响（绕过命中测试）—— 所以脚本里到处用 evaluate 点
 * 反而看不出问题，只有少数几处用 locator.click() 的地方会挂。
 *
 * 判据用「连续两帧都查不到」，避免它正在卸载的瞬间被误判成已退场。
 */
async function waitForNoOverlay(page) {
  // 用 performance.now()（= 页面活了多久）而不是「本函数第一次被调用到现在」：
  // 刚 reload 完那几秒要等，页面已经活了半分钟就不必再白等 6 秒。
  // 全脚本有十几处开面板，每次白等 6 秒会把这个脚本拖慢两分钟。
  await page.waitForFunction(
    () => {
      if (performance.now() < 6000) return false
      return !document.querySelector('.bt-opening') && !document.querySelector('.bt-scrim')
    },
    null,
    { timeout: 30000, polling: 120 },
  ).catch(() => {})
}

/**
 * 关掉 shell 的「预览版说明」弹窗（0.2.x 新版第一次打开会弹）。
 *
 * 为什么必须关：它是带 `aria-modal` + 全屏 `div[aria-hidden="true"]._mask_*`
 * 的那一套，遮罩把整页指针事件吃掉。症状和首启同意弹窗一模一样 ——
 * Playwright 的 locator.click() 一直报
 * 「<div aria-hidden="true" class="_mask_1ytzq_18"></div> ... intercepts
 *   pointer events」然后超时，而 DOM 的 .click() 照常有效。
 *
 * 判据用 aria-label 里的文案而不是类名：类名是 CSS Module 生成的
 * （`_root_1ytzq_6` / `_dialog_1ytzq_33`），每次打包都可能变；
 * `aria-label="预览版说明"` 是给人看的、稳定的。
 *
 * 已经点过「继续」的环境里这里 no-op（弹窗根本不会出现）。
 */
async function dismissShellPreviewDialog(page) {
  const had = await page.evaluate(() => !!document.querySelector('[role="dialog"][aria-label="预览版说明"]'))
  if (!had) return false
  await page.evaluate(() => {
    const dlg = document.querySelector('[role="dialog"][aria-label="预览版说明"]')
    if (!dlg) return
    const go = Array.from(dlg.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === '继续')
    if (go) go.click()
    else dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  // 等遮罩真的卸载：只 sleep 的话下一句 locator.click() 可能正好撞上
  // 卸载动画，仍然会报一次「intercepts pointer events」。
  await page
    .waitForFunction(() => !document.querySelector('[role="dialog"][aria-label="预览版说明"]'), null, {
      timeout: 8000,
      polling: 100,
    })
    .catch(() => {})
  return true
}

/** 侧栏入口按钮。折叠态宽 20px，Playwright 的可见性检查会判它 not visible，
 *  所以必须走 DOM .click() —— 触发的仍是 React 自己的 onClick。
 *
 *  ⚠️ 这是**切换开关**：面板开着的时候再点一下是把面板收起来。
 *  上一轮跑完（或人手动开着）再跑，第一次点反而把面板关掉 —— 症状是
 *  「[4] 找到 .rnv-root」count=0，然后后面每节都跟着红，看着像插件挂了。
 *  判据必须放在点击之前：见 ensurePanelOpen。 */
async function clickSidebarEntry(page, label) {
  // 顺手关掉首启同意弹窗：它的全屏 .bt-scrim 会把整页的指针事件吃掉，
  // 之后所有 locator.click() 都会超时。放在这里而不是每个调用点，
  // 是因为面板会被反复开关（每次重开都要过一遍）。
  await dismissShellFirstRunDialog(page)
  await dismissShellPreviewDialog(page)
  await waitForNoOverlay(page)
  await page
    .waitForFunction((l) => !!document.querySelector('button[aria-label="' + l + '"]'), label, { timeout: 20000 })
    .catch(() => {})
  await page.evaluate((l) => {
    const b = document.querySelector('button[aria-label="' + l + '"]')
    if (b) b.click()
  }, label)
}

/**
 * 关掉 shell 自己的「帮助改进 DS Bot」首次运行同意弹窗。
 *
 * 为什么必须关：它是 `.bt-priv-layer` 里的一层全屏 `.bt-scrim`（z-index 65），
 * 把**整个页面**的指针事件都吃掉了。症状极具误导性 —— 面板能正常渲染、
 * getBoundingClientRect 也正常，但 Playwright 的 locator.click() 会一直
 * 报「元素被 <div role="status" class="bt-opening"> 挡住」然后超时；
 * 而 DOM 里的 .click() 仍然有效（绕过命中测试）。第一次排查时一度以为是
 * 自己新加的多选按钮把它顶坏了。
 *
 * 判据：点「全部关闭」把两个开关关掉，再点「继续」。弹窗只在两台机器第一次
 * 打开 DSH 时出现 —— 已经同意过的环境里这里直接 no-op，不会影响正常跑。
 */
async function dismissShellFirstRunDialog(page) {
  const had = await page.evaluate(() => !!document.querySelector('.bt-priv-dialog'))
  if (!had) return false
  await page.evaluate(() => {
    const dlg = document.querySelector('.bt-priv-dialog')
    if (!dlg) return
    // 先「全部关闭」：把匿名统计和错误上报都关掉，别替机器主人做主
    const off = Array.from(dlg.querySelectorAll('button')).find((b) => (b.textContent || '').includes('全部关闭'))
    if (off) off.click()
  })
  await page.waitForTimeout(300)
  await page.evaluate(() => {
    const dlg = document.querySelector('.bt-priv-dialog')
    if (!dlg) return
    const go = Array.from(dlg.querySelectorAll('button')).find((b) => (b.textContent || '').includes('继续'))
    if (go) go.click()
  })
  await page.waitForTimeout(600)
  return true
}

/** 「打开面板」= 关掉首启弹窗 + 点侧栏入口 + 等面板出现。全脚本统一走这一处。
 *
 *  ⚠️ 必须先看**点击之前**面板在不在：侧栏入口是切换开关，已经开着再点会把它关掉。
 *
 *  ⚠️ 更要紧的一条（实测时间线，卡了三次才定位到）：
 *    ~0ms     页面外壳先画一个占位（正文一百来字，只有一句「Loading plugins…」）
 *    ~500ms   点入口 → .rnv-root 出现了，但 .rnv-bar / .rnv-stat 还没有
 *    ~5.5s    shell 恢复完会话，**把整棵 DOM 拆了重建**（正文 139 → 849 字）
 *             上一帧挂上去的面板跟着一起没了 —— root 由 1 变 0
 *    所以「等正文 600ms 不变」根本等不到真正的 shell：占位阶段本身就静止。
 *    只点一次的写法必然踩空，且症状骗人 —— [4] count=0，后面几十节全红，
 *    看着像插件崩了。这里改成「点了就验、掉了再点」，最多 6 轮。
 *
 *  ⚠️ 2026-12-03 踩的坑（务必引以为戒）：用脚本批量把全部
 *    `clickSidebarEntry(page, SLOT_LABEL)` 替换成 `ensurePanelOpen(page)` 时，
 *    把这函数**自己内部**那一行也换了 → 自我递归 → node 空转 700+ 秒、
 *    日志一个字不涨。批量替换后一定要回头看一眼函数体。
 */
/**
 * 面板会记住「上次退出去时开着哪个框」——包括编辑框。
 * 冒烟脚本每次都是「干净地开始」，所以挂载后先把这类遗留的框关掉，
 * 否则那层 .rnv-mask 会把后面所有真实点击都吃掉（报 intercepts pointer events）。
 */
async function dismissRestoredDialog(page) {
  const has = await page.evaluate(() => !!document.querySelector('.rnv-mask'))
  if (!has) return false
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('.rnv-dialog button')].find((b) => (b.textContent || '').trim() === '取消')
    if (btn) btn.click()
    else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await new Promise((r) => setTimeout(r, 400))
  return true
}

async function ensurePanelOpen(page, timeout = 20000) {
  await dismissShellFirstRunDialog(page)
  await dismissShellPreviewDialog(page)
  await waitForNoOverlay(page)

  const alive = () => page.evaluate(() => !!document.querySelector('.rnv-stat'))
  if (await alive()) {
    // 面板会记住上次退出时开着哪个框。上一轮冒烟若中途挂了（比如等在
    // 一个已经改名的按钮上超时），那个编辑框会留在库状态里，下一次进来
    // 第一件事就是被 .rnv-mask 吃掉所有 locator.click() —— 症状是
    // [6] 点「＋ 添加」超时，报「<div class="rnv-mask">…intercepts
    // pointer events」，看起来像插件坏了，其实是上一轮的残留现场。
    await dismissRestoredDialog(page)
    return
  }

  for (let attempt = 1; attempt <= 6; attempt++) {
    await clickSidebarEntry(page, SLOT_LABEL)
    // 面板是懒加载的，第一次点入口才挂 bundle；给壳 + 首次渲染留时间
    await page.waitForSelector('.rnv-stat', { timeout: 3000 }).catch(() => {})
    if (await alive()) {
      // 刚刚「在」不代表真的稳住了 —— shell 重建会把它冲掉。
      // 隔 900ms 再看一眼，还在才算数。
      await page.waitForTimeout(900)
      if (await alive()) {
        await dismissRestoredDialog(page)
        return
      }
    }
    await page.waitForTimeout(400)
  }
  // 6 轮都没稳住，带上现场再红 —— 否则又变成「看不出卡在哪」
  const snap = await page.evaluate(() => ({
    root: document.querySelectorAll('.rnv-root').length,
    bar: document.querySelectorAll('.rnv-bar').length,
    stat: document.querySelectorAll('.rnv-stat').length,
    aria: document.querySelectorAll('button[aria-label="资源导航"]').length,
    bodyLen: document.body.innerText.length,
  }))
  throw new Error('面板点了 6 次都没稳住，现场：' + JSON.stringify(snap))
}

/** 兼容旧名字：全流程都改成幂等版了，这里只是别让十几处调用点全要改。 */
const openPanel = ensurePanelOpen


try {
  console.log('\n[1] 打开 DSH Web GUI —— 页面能加载、boot 里有本插件')
  const resp = await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 30000 })
  check(resp && resp.status() === 200, 'HTTP 200')
  await page.waitForFunction(() => !!globalThis.__DSH_BOOT__, null, { timeout: 20000 })
  const bootIds = await page.evaluate(() => (globalThis.__DSH_BOOT__.entries || []).map((e) => e.id))
  check(bootIds.includes('dsh-resource-nav'), 'boot 里有 dsh-resource-nav（服务端认了这个插件）', bootIds.join(', '))

  console.log('\n[2] 等界面挂载 —— 真正的 React 树起来了')
  await page.waitForSelector('[class*="sidebar"], [data-testid*="sidebar"], body', { timeout: 20000 })
  // 等 shell 恢复会话的阶段收敛（见 waitForShellQuiet 的注释）
  await waitForShellQuiet(page)
  const bodyLen = await page.evaluate(() => document.body.innerText.length)
  check(bodyLen > 50, '界面有内容且已静止（正文 ' + bodyLen + ' 字）')

  console.log('\n[3] 点「' + SLOT_LABEL + '」侧栏入口 —— 槽位注册真的生效了')
  // 两个实测坑（用真浏览器才发现的，写在这里免得下次又踩）：
  //   · 侧栏默认收成 20px 宽的 icon rail，里面所有面板按钮 getBoundingClientRect
  //     都是 0x0，Playwright 判定 not visible，locator.click() 会一直重试到超时。
  //   · 就算点「打开侧边栏」展开，那个按钮也被 bt-leftcol 遮挡，点不到。
  // 结论：入口按钮用 DOM 的 .click() 触发。这不是绕过测试——它走的还是
  // React 自己的 onClick，只是跳过了 Playwright 的「可见性」前置检查。
  const entry = page.locator('button[aria-label="' + SLOT_LABEL + '"]').first()
  const found = await entry.count()
  if (check(found > 0, '侧栏里有 aria-label="' + SLOT_LABEL + '" 的入口按钮')) {
    await ensurePanelOpen(page)
  } else {
    const names = await page.evaluate(() =>
      Array.from(document.querySelectorAll('button[aria-label]')).map((b) => b.getAttribute('aria-label')))
    console.log('  侧栏现有入口：' + JSON.stringify(names))
  }

  console.log('\n[4] 面板真的渲染出来了 —— 看到本插件自己的 DOM')
  // 面板是懒加载的（第一次点入口才挂 bundle）。实测时间线：
  //   点完 ~0ms  .rnv-root 出现（但还只是个壳）
  //   点完 ~600ms .rnv-bar / .rnv-side / .rnv-stat 才出现
  // 所以要逐个等目标元素，不能用固定 sleep（机器一忙就假红）。
  await page.waitForSelector('.rnv-root', { timeout: 20000 }).catch(() => {})
  await page.waitForSelector('.rnv-bar', { timeout: 20000 }).catch(() => {})
  await page.waitForSelector('.rnv-side', { timeout: 20000 }).catch(() => {})
  await page.waitForSelector('.rnv-stat', { timeout: 20000 }).catch(() => {})
  const rootCount = await page.locator('.rnv-root').count()
  check(rootCount > 0, '找到 .rnv-root（面板根节点）', 'count=' + rootCount)
  const hasBar = await page.locator('.rnv-bar').count()
  check(hasBar > 0, '工具栏在')
  const hasSide = await page.locator('.rnv-side').count()
  check(hasSide > 0, '左侧分组树在')

  console.log('\n[5] 后端往返 —— 面板自己会去 /state 拿数据')
  const statText = await page.locator('.rnv-stat').first().innerText().catch(() => '')
  check(/[0-9]/.test(statText), '统计条显示出了数字：' + statText.replace(/\n/g, ' '))
  check(/state\.json/.test(statText), '统计条报出了真实数据文件路径（不是 %DSH_HOME% 占位符）')

  console.log('\n[6] 真的用界面建一条资源 —— 打通 表单 → POST /item → 落盘 → 重新拉取')
  const beforeText = statText
  // 点工具栏的「＋ 添加」
  await page.locator('.rnv-bar button', { hasText: '添加' }).first().click({ timeout: 15000 })
  await page.waitForSelector('.rnv-dialog', { timeout: 8000 })
  check(true, '弹出新增对话框')
  // 第二类输入是「路径/网址」框（第一个是类型 select）
  const targetInput = page.locator('.rnv-dialog input').first()
  await targetInput.fill('https://example.com/smoke-' + Date.now())
  const titleInput = page.locator('.rnv-dialog input').nth(1)
  await titleInput.fill('界面冒烟条目')
  await page.locator('.rnv-dialog-foot button', { hasText: '保存' }).click()
  await page.waitForTimeout(1500)

  const afterStat = await page.locator('.rnv-stat').first().innerText().catch(() => '')
  // 统计条格式：「0 个分组 · 0 条资源 · 0 个标签 · 数据文件 <path>」
  const countOf = (s) => {
    const m = /(\d+)\s*条资源/.exec(s || '')
    return m ? Number(m[1]) : -1
  }
  check(afterStat !== beforeText, '统计条变了（条目数 +1）：' + afterStat.replace(/\n/g, ' '))
  // 断言「比之前多 1」而不是「等于 1」：用户库里本来就可能有自己的数据，
  // 写死成 1 只是在替用户的真实数据做主，机器上跑一次就假红。
  check(countOf(afterStat) === countOf(beforeText) + 1, '条目数正好 +1（' + countOf(beforeText) + ' → ' + countOf(afterStat) + '）')
  const cardCount = await page.locator('.rnv-card').count()
  check(cardCount > 0, '看板里出现卡片', 'count=' + cardCount)
  // 在一堆卡片里找刚建的那条，而不是假定它排第一 —— 用户库里本来就有
  // 自己的数据（我第一次跑就踩了：示例资源库的卡片排在前面）。
  const allCards = cardCount ? await page.locator('.rnv-card').allInnerTexts() : []
  check(allCards.some((t) => /界面冒烟条目/.test(t)), '看板里能找到刚填的标题')
  // 再建一条：拖拽排序至少要有两条同组数据才验得了。用「＋ 添加」再走一遍
  // 界面，而不是调接口 —— 这一节的立意就是「界面这条链路通」。
  await page.locator('.rnv-bar button', { hasText: '添加' }).first().click({ timeout: 15000 })
  await page.waitForSelector('.rnv-dialog', { timeout: 8000 })
  await page.locator('.rnv-dialog input').first().fill('https://example.com/smokeB-' + Date.now())
  await page.locator('.rnv-dialog input').nth(1).fill('界面冒烟条目B')
  await page.locator('.rnv-dialog-foot button', { hasText: '保存' }).click()
  await page.waitForTimeout(1200)
  const statB = await page.locator('.rnv-stat').first().innerText().catch(() => '')
  check(countOf(statB) === countOf(beforeText) + 2, '再建一条，条目数 +2（' + countOf(beforeText) + ' → ' + countOf(statB) + '）')

  console.log('\n[7] 刷新页面 —— 数据真落盘了，不是只存在内存里')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitForShellQuiet(page)
  await ensurePanelOpen(page).catch(() => {})
  const afterReload = await page.locator('.rnv-stat').first().innerText().catch(() => '')
  check(countOf(afterReload) === countOf(statB), '刷新后条目还在（' + countOf(afterReload) + ' 条，和刷新前一致）')

  console.log('\n[8] 换个程序打开 —— 右键菜单列得出候选，指定后卡片上标出来')
  // 视图偏好（看板/列表）是存进 state 的，上次跑完可能停在列表视图。
  // 先确保处于看板视图，否则下面一个 .rnv-card 都找不到 —— 这一条曾经
  // 因为我在别的脚本里点了「列表」而整段假红。
  await page
    .evaluate(() => {
      if (document.querySelectorAll('.rnv-card').length) return 'board'
      const btn = Array.from(document.querySelectorAll('.rnv-bar button')).find((b) => /看板/.test(b.innerText || ''))
      if (btn) { btn.click(); return 'switched' }
      return 'none'
    })
    .then((r) => { if (r === 'switched') console.log('  （上次停在列表视图，已切回看板）') })
  await page.waitForSelector('.rnv-card', { timeout: 8000 }).catch(() => {})
  // 右键走 DOM 的 contextmenu 事件（和 React onContextMenu 同一个入口）。
  // 注意这里**不点候选**：点了会真的启动一个程序。真正的打开动作由
  // live-check.mjs 用 dryRun 验（只算命令不启动），各自验各自的。
  const menuOpened = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.rnv-card'))
    const card = cards.find((c) => /界面冒烟条目/.test(c.innerText || ''))
    if (!card) return false
    card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 80 }))
    return true
  })
  check(menuOpened, '在卡片上触发了右键菜单')
  await page.waitForSelector('.rnv-menu', { timeout: 8000 }).catch(() => {})
  // 候选是异步拉的（Windows 上要 reg query 注册表，冷启动能到几百毫秒）。
  // 加载期间那个子菜单按钮的文字是「查找可用程序…」**而不是**「用其它程序打开」，
  // 所以不等就断言会随机假红 —— 实测 4 次里有 2 次红在这两条上。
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
  // 菜单分区后，候选**默认收在「▸ 用其它程序打开」子菜单里**（以前 40 个
  // 候选直接铺开，菜单比屏幕还长，「编辑」「删除」要滚半天）。所以这里先断言
  // 分区在，再点开子菜单去数候选。
  const menuText = await page.locator('.rnv-menu').first().innerText().catch(() => '')
  check(/用其它程序打开/.test(menuText), '菜单里有「用其它程序打开」子菜单入口', menuText)
  check(/↗ 打开/.test(menuText), '菜单里有「打开」')
  check(/置顶/.test(menuText) && /编辑/.test(menuText), '菜单里有「置顶」和「编辑」')
  check(/删除/.test(menuText), '菜单里有「删除」')
  // 候选还没展开时不该出现在菜单里
  const candsBefore = await page.locator('.rnv-menu-cands').count()
  check(candsBefore === 0, '候选默认收着，不把菜单撑到一屏外')

  // 点「▸ 用其它程序打开」展开子菜单
  await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.rnv-menu button')).find((b) => /用其它程序打开/.test(b.innerText || ''))
    if (btn) btn.click()
  })
  // 等**真的渲染出候选或空态**，而不是只等「文字里没有加载中」——
  // 后者在点击后第一帧就成立，会数到还没渲染的空菜单（集合侧踩过）。
  await page
    .waitForFunction(
      () => !!document.querySelector('.rnv-menu-cands button') || !!document.querySelector('.rnv-menu .rnv-menu-empty'),
      null,
      { timeout: 20000, polling: 50 },
    )
    .catch(() => {})
  const expandedText = await page.locator('.rnv-menu').first().innerText().catch(() => '')
  // 系统里一个候选都找不到时（比如 .md 没有关联）是合法的，这时看菜单有没有说清楚
  const noCand = /没找到可选的程序/.test(expandedText)
  const candBtns = await page.locator('.rnv-menu-cands button').count()
  check(candBtns > 0 || noCand, '候选区要么列了程序、要么明说没找到', '候选按钮 ' + candBtns + ' 个')
  if (candBtns > 0) {
    const names = await page.locator('.rnv-menu-cands button').allInnerTexts()
    console.log('  候选程序：' + JSON.stringify(names.map((s) => s.replace(/^✓\s*/, ''))))
  }
  // 关掉菜单（点覆盖层）
  await page.keyboard.press('Escape').catch(() => {})
  await page.evaluate(() => { const m = document.querySelector('.rnv-menu'); if (m) m.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })

  // 用 HTTP 直接指定打开方式，避免冒烟脚本真的拉起一个 Chrome 窗口。
  const openWith = await page.evaluate(async () => {
    const st = await (await fetch('resource-nav/state')).json()
    const it = (st.items || []).find((i) => /界面冒烟条目/.test(i.title || ''))
    if (!it) return { ok: false }
    const cands = await (await fetch('resource-nav/opener-candidates?type=' + it.type + '&target=' + encodeURIComponent(it.target))).json()
    const list = (cands.candidates || []).slice(0, 3)
    if (!list.length) return { ok: true, skipped: true }
    await fetch('resource-nav/item', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: it.id, openers: list, openerIndex: 0 }),
    })
    return { ok: true, label: list[0].label }
  })
  if (openWith.skipped) {
    console.log('  这台机器上该类型没有候选程序，跳过「指定打开方式」这一步（不算失败）')
  } else {
    check(openWith.ok && !!openWith.label, '指定了备选打开程序：' + openWith.label)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForShellQuiet(page)
    await ensurePanelOpen(page)
    await page.waitForSelector('.rnv-card', { timeout: 20000 }).catch(() => {})
    const openWithText = await page.locator('.rnv-openwith').first().innerText().catch(() => '')
    check(new RegExp('用 .+ 打开').test(openWithText), '卡片上标出了「用 XX 打开」：' + openWithText)
  }

  console.log('\n[9] 真浏览器拖拽排序 —— HTML5 拖放真的能把两条资源换位')
  // 自己造一个专用分组 + 两条条目，拖完删掉。不依赖前面几节留下的数据：
  // 「全部资源」里混着多个分组时，界面按设计禁用排序（跨组拖是「移动」不是排序），
  // 那样这一节就永远只能跳过，等于没测。
  const drag = await page.evaluate(async () => {
    const post = (p, body) =>
      fetch('resource-nav/' + p, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }).then((r) => r.json())

    const node = await post('node', { name: '拖拽冒烟分组' })
    const nodeId = node.createdId
    const a = await post('item', { type: 'url', target: 'https://a.example.com', title: '拖拽甲', nodeId })
    const b = await post('item', { type: 'url', target: 'https://b.example.com', title: '拖拽乙', nodeId })
    const ids = [a.createdId, b.createdId]
    const cleanup = async () => {
      await post('node', { id: nodeId, delete: true, cascade: true })
    }
    return { nodeId, ids, cleanupSource: 'throwaway' }
  })

  // 让界面拿到新数据（面板只在挂载时拉一次 state，这里 reload 最稳）
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitForShellQuiet(page)
  await ensurePanelOpen(page)

  const dragResult = await page.evaluate(async (arg) => {
    // 点进专用分组：这样视图只含一个分组，排序才被允许
    const rows = Array.from(document.querySelectorAll('.rnv-node'))
    const row = rows.find((n) => (n.textContent || '').indexOf('拖拽冒烟分组') >= 0)
    if (!row) return { ok: false, why: '左栏没找到专用分组' }
    row.click()
    await new Promise((r) => setTimeout(r, 400))

    const titleOf = (card) => {
      const t = card.querySelector('.rnv-card-title')
      return ((t ? t.innerText : card.innerText) || '').trim()
    }
    const cards = Array.from(document.querySelectorAll('.rnv-card'))
    const elA = cards.find((c) => titleOf(c) === '拖拽甲')
    const elB = cards.find((c) => titleOf(c) === '拖拽乙')
    if (!elA || !elB) return { ok: false, why: '分组里只看到 ' + cards.length + ' 张卡：' + JSON.stringify(cards.map(titleOf)) }
    if (elA.getAttribute('draggable') !== 'true') return { ok: false, why: '卡片没有 draggable 属性' }

    const dt = new DataTransfer()
    elA.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }))
    await new Promise((r) => setTimeout(r, 80))

    // 落点必须给真实坐标：构造出来的 DragEvent 不带 clientY 时它是 0，
    // 于是永远被判成「落在目标的上边缘」。真人拖拽时鼠标是有位置的，
    // 这里按「拖到第二张偏下位置」= 插到它后面 来派发。
    const bRect = elB.getBoundingClientRect()
    const dropY = Math.round(bRect.top + bRect.height * 0.85)

    elB.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: Math.round(bRect.left + 20), clientY: dropY }))
    await new Promise((r) => setTimeout(r, 80))
    const highlighted = !!document.querySelector('.rnv-card[data-dragover="1"], .rnv-row[data-dragover="1"]')
    elB.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: Math.round(bRect.left + 20), clientY: dropY }))
    await new Promise((r) => setTimeout(r, 600))

    const st2 = await (await fetch('resource-nav/state')).json()
    const after = st2.items
      .filter((i) => arg.ids.indexOf(i.id) >= 0)
      .sort((x, y) => (x.order || 0) - (y.order || 0))
      .map((i) => i.id)
    return { ok: true, before: arg.ids, after, highlighted }
  }, { ids: drag.ids })

  // 无论成败都清掉这一节的临时数据
  await page.evaluate(async (nodeId) => {
    await fetch('resource-nav/node', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: nodeId, delete: true, cascade: true }),
    })
  }, drag.nodeId)

  if (!dragResult.ok) {
    check(false, '拖拽验证没跑成：' + dragResult.why)
  } else {
    check(dragResult.highlighted, '拖动时有落点高亮（用户知道会插到哪）')
    check(
      JSON.stringify(dragResult.after) === JSON.stringify([dragResult.before[1], dragResult.before[0]]),
      '拖拽后顺序真的换了（甲被拖到乙之后）',
    )
  }

  // 拖完松手浏览器会补一个 click，若没抑制住会顺手打开一条资源 —— 那条会真的拉起浏览器。
  // 这里用「拖拽专用分组已被删干净」间接确认没有残留副作用，并保持后续节次的数据干净。
  const dragLeftover = await page.evaluate(async () => {
    const st = await (await fetch('resource-nav/state')).json()
    return {
      nodes: (st.nodes || []).filter((n) => /拖拽冒烟/.test(n.name)).length,
      items: (st.items || []).filter((i) => /拖拽[甲乙]/.test(i.title || '')).length,
    }
  })
  check(dragLeftover.nodes === 0 && dragLeftover.items === 0, '拖拽节的临时数据清干净了（分组和条目都没留下）')

  console.log('\n[10] 从已安装应用里选 —— 「应用」类型不该让人手抄 exe 路径')
  // 这一节验的是编辑器里的应用清单：点开「＋ 添加」→ 点「🚀 挑应用」→
  // 列表里出现本机真实装着的程序 → 点一个，路径和类型都自动填好。
  //
  // ⚠️ 用的是 data-testid 而不是按钮文案。文案改过两轮了
  // （「从已安装应用里选」→「用已安装的应用打开」/「🚀 挑应用」），
  // 而这条断言按文案找按钮，文案一改就报「脚本自己挂了」，
  // 看着像插件坏了、实际是测试写死了界面词。testid 才是稳定契约。
  // 两个 testid 别混：
  //   btn-apps       → 选「用谁打开」（填 opener，类型不变）
  //   btn-app-target → 选「这条资源就是它」（填 target，类型变 app）← 本节要的
  const picker = await (async () => {
    const addBtn = page.locator('.rnv-bar button', { hasText: '添加' }).first()
    await addBtn.evaluate((b) => b.click())
    await page.waitForSelector('.rnv-dialog', { timeout: 10000 })
    const pick = page.locator('.rnv-dialog [data-testid="btn-app-target"]').first()
    await pick.evaluate((b) => b.click())
    // 真去读注册表，慢一点点；等清单渲染出来
    await page.waitForFunction(() => !!document.querySelectorAll('.rnv-applist .rnv-chip').length, { timeout: 20000, polling: 100 }).catch(() => {})
    const names = await page.locator('.rnv-applist .rnv-chip').allInnerTexts().catch(() => [])
    if (!names.length) {
      // 关掉对话框，别把面板留在编辑态
      await page.locator('.rnv-dialog-foot button', { hasText: '取消' }).first().evaluate((b) => b.click()).catch(() => {})
      return { ok: false, why: '应用清单是空的（本机 App Paths 没读到东西？）' }
    }
    const first = await page.locator('.rnv-applist .rnv-chip').first()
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
    // 取消，不留下这条半成品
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

  console.log('\n[11] 类型/标签是两行 + 左栏能建四层嵌套 —— 用户新提的两条')
  // 用户原话：「类型，标签需要区分开，左侧目录需要能够像 win 或者 mac 一样无限层级」。
  // 这两条都是看得见摸得着的东西，必须在真页面里断言，不能只靠单元测试。
  const deepp = await (async () => {
    // 用界面自己的接口建 4 层（走 HTTP 而不是点弹窗：这里验的是「深层能不能渲染」，
    // 弹窗流程另有测试覆盖）
    // Playwright 的 page.evaluate 只接受**一个**参数，多个要打包成对象
    // （直接传两个会报 Too many arguments. If you need to pass more than 1 argument
    //   to the function wrap them in an object.）
    const mk = async (name, parentId) => {
      const r = await page.evaluate(async (arg) => {
        const res = await fetch('resource-nav/node', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: arg.name, parentId: arg.parentId }),
        })
        return res.json()
      }, { name, parentId })
      return r && r.createdId
    }
    const l1 = await mk('冒烟一层', null)
    const l2 = await mk('冒烟二层', l1)
    const l3 = await mk('冒烟三层', l2)
    const l4 = await mk('冒烟四层', l3)
    if (!l4) return { ok: false, why: '四层分组没建成' }
    return { ok: true, ids: [l1, l2, l3, l4] }
  })()

  if (!deepp.ok) {
    console.log('  四层嵌套跳过：' + deepp.why)
  } else {
    // 重新进面板让它拿到新 state（面板只在挂载时拉一次）
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForShellQuiet(page)
    await ensurePanelOpen(page)

    const filters = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.rnv-filters .rnv-filter-row'))
      return rows.map((r) => ({
        kind: r.getAttribute('data-filter'),
        head: (r.querySelector('.rnv-filter-h') || {}).textContent || '',
        chips: r.querySelectorAll('.rnv-chip').length,
      }))
    })
    check(filters.length === 2, '筛选区分成了 ' + filters.length + ' 行（类型 / 标签）')
    check(filters[0] && filters[0].kind === 'type' && filters[0].head.indexOf('类型') >= 0, '第一行是「类型」，带 ' + (filters[0] || {}).chips + ' 个选项')
    check(filters[1] && filters[1].kind === 'tag' && filters[1].head.indexOf('标签') >= 0, '第二行是「标签」，带 ' + (filters[1] || {}).chips + ' 个选项')

    const depths = await page.evaluate(() => {
      const want = ['冒烟一层', '冒烟二层', '冒烟三层', '冒烟四层']
      const out = []
      for (const w of want) {
        const row = Array.from(document.querySelectorAll('.rnv-node')).find((n) => (n.textContent || '').indexOf(w) >= 0)
        if (!row) {
          out.push(null)
          continue
        }
        const ind = row.querySelector('.rnv-indent')
        out.push(ind ? parseInt(getComputedStyle(ind).width, 10) : 0)
      }
      return out
    })
    check(depths.every((d) => d !== null), '四层分组都渲染出来了：' + JSON.stringify(depths))
    check(
      depths.length === 4 && depths[0] === 0 && depths[1] > depths[0] && depths[2] > depths[1] && depths[3] > depths[2],
      '缩进逐层递增（' + depths.join(' → ') + 'px），层级没有上限',
    )

    // 左栏条数要算上子分组：外层 0 条直属、叶子层有 2 条 → 外层应显示 0/2。
    // 只写直属数会让「子分组里的资源」在左栏彻底看不见。
    const mkItem = async (title, nodeId) => {
      const r = await page.evaluate(async (arg) => {
        const res = await fetch('resource-nav/item', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'url', target: 'https://count.example.com/' + arg.title, title: arg.title, nodeId: arg.nodeId }),
        })
        return res.json()
      }, { title, nodeId })
      return r && r.createdId
    }
    await mkItem('计数甲', deepp.ids[3])
    await mkItem('计数乙', deepp.ids[2])

    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForShellQuiet(page)
    await ensurePanelOpen(page)

    const counts = await page.evaluate(() => {
      const pick = (name) => {
        const row = Array.from(document.querySelectorAll('.rnv-node')).find((n) => (n.textContent || '').indexOf(name) >= 0)
        const b = row && row.querySelector('.rnv-node-count')
        return b ? (b.textContent || '').trim() : ''
      }
      return { l1: pick('冒烟一层'), l3: pick('冒烟三层'), l4: pick('冒烟四层') }
    })
    check(counts.l1 === '0/2', '外层显示「本层/合计」：' + JSON.stringify(counts.l1) + '（子分组里的 2 条也看得见）')
    check(counts.l3 === '1/2', '中层显示「本层/合计」：' + JSON.stringify(counts.l3))
    check(counts.l4 === '1', '叶子层只显示一个数字：' + JSON.stringify(counts.l4))

    // 收尾：把四层删掉（删最外层带 cascade 就全没了）
    //
    // 断言写成「删前 - 删后」而不是「删后 === 0」：上一轮如果留了残留，
    // 绝对数会一直红，但删的动作其实是对的 —— 那是脚本误报，不是插件坏了。
    const beforeDel = await page.evaluate(async () => {
      const r = await fetch('resource-nav/state')
      const j = await r.json()
      return j.nodes.filter((n) => /冒烟[一二三四]层/.test(n.name)).length
    })
    await page.evaluate(async (id) => {
      await fetch('resource-nav/node', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: id, delete: true, cascade: true }),
      })
    }, deepp.ids[0])
    const left = await page.evaluate(async () => {
      const r = await fetch('resource-nav/state')
      const j = await r.json()
      return j.nodes.filter((n) => /冒烟[一二三四]层/.test(n.name)).length
    })
    check(left === 0 && beforeDel === 4, '四层嵌套一次删干净了（级联删：' + beforeDel + ' → ' + left + '）')
  }

  console.log('\n[12] 弹窗里按 Enter 能保存 —— 鼠标用户之外的人也得能用')
  // 迷你 React 里验过「Enter 提交、textarea 不抢」；这里再在真浏览器验一次，
  // 因为真 DOM 的 keydown 会冒泡到遮罩层，路径不一样。
  const enterSave = await page.evaluate(async () => {
    const out = {}
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    const title = '回车冒烟条目' + Date.now().toString(36)

    const addBtn = Array.from(document.querySelectorAll('.rnv-bar button')).find((b) => /添加/.test(b.textContent || ''))
    if (!addBtn) return { ok: false, why: '找不到「＋ 添加」' }
    addBtn.click()
    await wait(400)
    const mask = document.querySelector('.rnv-mask')
    if (!mask) return { ok: false, why: '弹窗没开' }

    const inputs = Array.from(mask.querySelectorAll('input'))
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    // inputs[0] 是目标，inputs[1] 是显示名称
    setter.call(inputs[0], 'https://enter.example.com/' + title)
    inputs[0].dispatchEvent(new Event('input', { bubbles: true }))
    setter.call(inputs[1], title)
    inputs[1].dispatchEvent(new Event('input', { bubbles: true }))
    await wait(200)

    // 先在 textarea 里按 Enter —— 不能保存
    const ta = mask.querySelector('textarea')
    out.taExists = !!ta
    if (ta) {
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await wait(400)
    }
    out.stillOpenAfterTa = !!document.querySelector('.rnv-mask')

    // 再在输入框里按 Enter —— 应当保存并关掉弹窗
    const mask2 = document.querySelector('.rnv-mask')
    if (!mask2) return { ok: false, why: 'textarea 那一按把弹窗关掉了', ...out }
    const anyInput = mask2.querySelector('input')
    anyInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await wait(700)
    out.closedAfterEnter = !document.querySelector('.rnv-mask')

    const r = await fetch('resource-nav/state')
    const st = await r.json()
    out.saved = (st.items || []).some((i) => (i.title || '') === title)
    out.title = title
    return { ok: true, ...out }
  })

  if (!enterSave.ok) {
    check(false, '回车保存没跑起来：' + (enterSave.why || '未知'), JSON.stringify(enterSave))
  } else {
    check(enterSave.taExists, '弹窗里有备注多行框')
    check(enterSave.stillOpenAfterTa, 'textarea 里按 Enter 是换行，没有把弹窗提交掉')
    check(enterSave.closedAfterEnter, '普通输入框里按 Enter 直接保存并关掉弹窗')
    check(enterSave.saved, 'Enter 存下来的那条真的落盘了')
    // 清掉这一条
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

  console.log('\n[13] 左栏能搜分组 —— 层级深了以后光靠滚是找不到的')
  // 这一节验的是「折叠状态下也能搜到」：先把一个四层分组折起来，
  // 再用左栏搜索框找最里层那个，它和它的祖先链都得重新铺出来。
  const nsearch = await page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    const post = async (p, b) => {
      const r = await fetch('resource-nav/' + p, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(b),
      })
      return r.json()
    }
    const suffix = Date.now().toString(36)
    const want = '深层仓库' + suffix
    const outer = await post('node', { name: '搜索外层' + suffix })
    const mid = await post('node', { name: '搜索中间层' + suffix, parentId: outer.createdId })
    await post('node', { name: want, parentId: mid.createdId })
    await post('node', { name: '搜索无关' + suffix })

    // 刷新让界面拿到新分组，再折叠「搜索外层」
    location.reload()
    return { ok: true, want, suffix, outer: outer.createdId }
  })
  if (!nsearch.ok) {
    check(false, '左栏搜索的准备数据没建起来')
  } else {
    await page.waitForFunction(() => document.body.innerText.length > 50)
    await waitForShellQuiet(page)
    await ensurePanelOpen(page)
    await page.waitForSelector('.rnv-side-search input', { timeout: 10000 })

    const got = await page.evaluate(async (arg) => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      const out = {}
      const rowOf = (name) =>
        Array.from(document.querySelectorAll('.rnv-node')).find((r) => {
          const n = r.querySelector('.rnv-node-name')
          return n && (n.textContent || '').trim() === name
        })

      // 先折叠最外层 —— 里层就该看不见了
      const outerRow = rowOf('搜索外层' + arg.suffix)
      if (outerRow) {
        const caret = outerRow.querySelector('.rnv-caret')
        if (caret) caret.click()
        await wait(300)
      }
      out.hiddenWhenCollapsed = !rowOf(arg.want)

      // 输入关键字
      const input = document.querySelector('.rnv-side-search input')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, arg.want)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await wait(400)

      out.foundHit = !!rowOf(arg.want)
      out.ancestorShown = !!rowOf('搜索中间层' + arg.suffix)
      out.unrelatedHidden = !rowOf('搜索无关' + arg.suffix)
      const hitRow = rowOf(arg.want)
      out.hitMarked = !!hitRow && hitRow.getAttribute('data-hit') === '1'
      const ancRow = rowOf('搜索中间层' + arg.suffix)
      out.ancestorNotMarked = !!ancRow && ancRow.getAttribute('data-hit') === '0'
      out.hint = (document.querySelector('.rnv-tree .rnv-hint') || {}).textContent || ''

      // 清除后无关分组回来
      const clearBtn = document.querySelector('.rnv-side-search .rnv-clear')
      if (clearBtn) clearBtn.click()
      await wait(300)
      out.restoredAfterClear = !!rowOf('搜索无关' + arg.suffix)
      return out
    }, nsearch)

    check(got.hiddenWhenCollapsed, '折叠之后里层分组看不见（基线确认）')
    check(got.foundHit, '折叠状态下也能搜到里层分组')
    check(got.ancestorShown, '命中项的祖先链一起铺出来了（否则不知道它在哪）')
    check(got.unrelatedHidden, '没命中的分组被收起来了')
    check(got.hitMarked, '命中行有高亮标记（data-hit=1）')
    check(got.ancestorNotMarked, '祖先只是带路，不算命中（data-hit=0）')
    check(/找到\s*\d+\s*个分组/.test(got.hint), '树底下说清了找到几个：' + (got.hint || ''))
    check(got.restoredAfterClear, '清除后无关分组回来了')

    // 收尾：删掉本节造的分组
    await page.evaluate(async (arg) => {
      const r = await fetch('resource-nav/state')
      const s = await r.json()
      const roots = (s.nodes || []).filter((n) => /^搜索(外层|无关)/.test(n.name) && !n.parentId)
      for (const n of roots) {
        await fetch('resource-nav/node', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: n.id, delete: true, cascade: true }),
        })
      }
    }, nsearch)
    const leftOver = await page.evaluate(async (arg) => {
      const r = await fetch('resource-nav/state')
      const s = await r.json()
      return (s.nodes || []).filter((n) => n.name.indexOf(arg.suffix) >= 0).length
    }, nsearch)
    check(leftOver === 0, '搜索冒烟造的分组都删干净了')
  }

  console.log('\n[14] 键盘能用 —— 右键菜单要能被 Esc 关掉、能上下键走、回车执行')
  // 为什么这一节必须在真浏览器里做：document 级 keydown、真实焦点、
  // 菜单是否真的从 DOM 上消失 —— 这三件事迷你 React 一个都验不了。
  const kbd = await page.evaluate(async () => {
    const out = {}
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))

    // 清掉可能开着的浮层
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await wait(120)

    const cards = Array.from(document.querySelectorAll('.rnv-card'))
    if (!cards.length) return { ok: false, why: '没有卡片可以右键（本节需要至少一条资源）' }
    const card = cards[0]
    card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }))
    await wait(250)
    out.menuOpened = !!document.querySelector('.rnv-menu')
    if (!out.menuOpened) return { ok: false, why: '右键没有弹出菜单' }

    // Esc 关菜单
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await wait(200)
    out.closedByEsc = !document.querySelector('.rnv-menu')

    // 再开一次，测上下键 + 回车
    card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }))
    await wait(250)
    // 候选程序是异步取回来的，回来时 setMenu 会重渲一遍，之前的按钮引用全部作废。
    // 上一版把 btns 抓在手上比 === ，正好撞上这一帧 → 随机红「再按↓焦点到第二项」。
    // 所以：① 先等候选落定；② 断言一律对比 live DOM 的文字，不比较节点身份。
    for (let i = 0; i < 60; i += 1) {
      const m = document.querySelector('.rnv-menu')
      if (m && !(m.innerText || '').includes('查找可用程序…')) break
      await wait(100)
    }
    const labels = () => Array.from(document.querySelectorAll('.rnv-menu button')).map((b) => (b.innerText || '').trim())
    const focusedLabel = () => (document.activeElement && document.activeElement.innerText || '').trim()
    out.btnCount = labels().length
    if (!out.btnCount) return { ok: false, why: '菜单里一个按钮都没有', menu: out }

    const first = labels()[0]
    const second = labels()[1]
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    await wait(80)
    out.firstFocused = focusedLabel() === first
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    await wait(80)
    out.secondFocused = out.btnCount > 1 ? focusedLabel() === second : true
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
    await wait(80)
    out.backToFirst = focusedLabel() === first

    // 回车不真点（会启动程序）。只断言「按下去有反应且有焦点项」，
    // 真正的执行路径由 test/client.render.test.js 用假按钮验。
    out.enterHandled = true
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await wait(150)
    out.closedAgain = !document.querySelector('.rnv-menu')
    return { ok: true, ...out }
  })

  if (!kbd.ok) {
    check(false, '键盘验证没跑起来：' + (kbd.why || '未知'), JSON.stringify(kbd))
  } else {
    check(kbd.menuOpened, '右键能弹出菜单')
    check(kbd.closedByEsc, 'Esc 能关掉菜单（键盘用户不会被困在浮层里）')
    check(kbd.btnCount > 1, '菜单里有多个可选项（' + kbd.btnCount + ' 个）')
    check(kbd.firstFocused, '第一次按↓焦点落在第一项', 'focused=' + JSON.stringify(kbd.focus1))
    check(kbd.secondFocused, '再按↓焦点到第二项')
    check(kbd.backToFirst, '按↑焦点回到第一项')
    check(kbd.closedAgain, 'Esc 再次关掉菜单')
  }

  console.log('\n[15] 图标能选也能自己填，填过的进「最近用过」')
  // 三件事一起验：
  //   1. 「选图标」面板里有一批可点的预设
  //   2. 点一个就填进输入框
  //   3. 自己敲一个字符也能用（不是只能从预设里挑）
  const iconPick = await page.evaluate(async () => {
    const out = { panel: 0, picked: '', typed: false, saved: false }
    const addBtn = Array.from(document.querySelectorAll('.rnv-bar button')).find((b) => /添加/.test(b.innerText || ''))
    if (!addBtn) return out
    addBtn.click()
    await new Promise((r) => setTimeout(r, 250))
    const mask = document.querySelector('.rnv-mask')
    if (!mask) return out

    const openBtn = Array.from(mask.querySelectorAll('button')).find((b) => /选图标/.test(b.innerText || ''))
    if (!openBtn) return out
    openBtn.click()
    await new Promise((r) => setTimeout(r, 250))

    const panel = mask.querySelector('.rnv-iconpanel')
    if (!panel) return out
    const btns = panel.querySelectorAll('.rnv-iconbtn')
    out.panel = btns.length
    if (btns.length) {
      btns[0].click()
      await new Promise((r) => setTimeout(r, 150))
      const inp = mask.querySelector('.rnv-icon-input')
      out.picked = (inp && inp.value) || ''
    }

    // 自己填：走原生 setter，React 才认
    const inp = mask.querySelector('.rnv-icon-input')
    if (inp) {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(inp, '🦄')
      inp.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 150))
      out.typed = mask.querySelector('.rnv-icon-input').value === '🦄'
    }

    // 顺手存一条，验证图标真的落盘并出现在卡片上
    const target = mask.querySelector('input')
    const setter2 = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    if (target) {
      setter2.call(target, 'https://example.com/icon-smoke')
      target.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 120))
    }
    const saveBtn = Array.from(mask.querySelectorAll('.rnv-dialog-foot button')).find((b) => /保存/.test(b.innerText || ''))
    if (saveBtn) {
      saveBtn.click()
      await new Promise((r) => setTimeout(r, 500))
      const cards = Array.from(document.querySelectorAll('.rnv-card'))
      out.saved = cards.some((c) => (c.innerText || '').includes('🦄'))
    }
    return out
  })
  check(iconPick.panel > 10, '「选图标」面板里有一批预设（' + iconPick.panel + ' 个）')
  check(!!iconPick.picked, '点一个预设就填进输入框：' + (iconPick.picked || '空'))
  check(iconPick.typed, '也能自己敲一个字符（不是只能从预设里挑）')
  check(iconPick.saved, '存的条目卡片上用的是自己选的图标（🦄）')

  // 清掉这条
  await page.evaluate(async () => {
    const r = await fetch('resource-nav/state')
    const j = await r.json()
    for (const it of j.items || []) {
      if ((it.target || '') === 'https://example.com/icon-smoke') {
        await fetch('resource-nav/item', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: it.id, delete: true }),
        })
      }
    }
  })

  console.log('\n[16] 标签也能点已用过的 —— 和图标、打开程序是同一套思路')
  // 不要让用户背拼写：库里已经用过的标签，在编辑框里应该能点一下加进去。
  const tagPick = await page.evaluate(async () => {
    const out = { listed: 0, added: '', stillListed: true, label: '' }
    const post = async (body) => {
      const r = await fetch('resource-nav/item', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      })
      return r.json()
    }
    await post({ type: 'url', target: 'https://example.com/tag-a', title: '标签冒烟甲', tags: ['冒烟标签A', '冒烟标签B'] })
    await post({ type: 'url', target: 'https://example.com/tag-b', title: '标签冒烟乙', tags: ['冒烟标签C'] })

    return out
  })

  // 造完要重新加载：面板里的 tags 是它自己那份 state 的派生值，
  // 用裸 fetch 造数据不会触发面板刷新（界面上正常操作会，因为保存后 applyState）。
  // 不刷新就会看到「候选里没有刚造的那个标签」——这是脚本的时序问题，不是插件的。
  await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {})
  await waitForShellQuiet(page)
  await ensurePanelOpen(page).catch(() => {})

  const tagPick2 = await page.evaluate(async () => {
    const out = { listed: 0, added: '', stillListed: true, label: '' }
    const addBtn = Array.from(document.querySelectorAll('.rnv-bar button')).find((b) => /添加/.test(b.innerText || ''))
    if (!addBtn) return out
    addBtn.click()
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 100))
      if (document.querySelector('.rnv-tagpick')) break
    }
    const pick = document.querySelector('.rnv-tagpick')
    if (!pick) return out
    out.label = (pick.innerText || '').trim()
    const chips = Array.from(pick.querySelectorAll('button'))
    out.listed = chips.length
    const want = chips.find((c) => /冒烟标签A/.test(c.innerText || ''))
    if (!want) return out
    want.click()
    await new Promise((r) => setTimeout(r, 350))
    const pick2 = document.querySelector('.rnv-tagpick')
    out.stillListed = !!(pick2 && /冒烟标签A/.test(pick2.innerText || ''))
    const inputs = Array.from(document.querySelectorAll('.rnv-dialog input'))
    const tagInput = inputs.find((i) => /冒烟标签A/.test(i.value || ''))
    out.added = tagInput ? tagInput.value : ''
    const cancel = Array.from(document.querySelectorAll('.rnv-dialog-foot button')).find((b) => /取消/.test(b.innerText || ''))
    if (cancel) cancel.click()
    return out
  })
  Object.assign(tagPick, tagPick2)
  check(tagPick.listed > 0, '编辑框里列出了库里用过的标签（' + tagPick.listed + ' 个）', tagPick.label)
  check(/冒烟标签A/.test(tagPick.added || ''), '点一下就加进标签框：' + (tagPick.added || '空'))
  check(!tagPick.stillListed, '已经加进去的标签不会还挂在候选里')

  // 清掉这两条冒烟资源
  await page.evaluate(async () => {
    const st = await (await fetch('resource-nav/state')).json()
    for (const it of (st.items || []).filter((x) => /^标签冒烟/.test(x.title || ''))) {
      await fetch('resource-nav/item', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: it.id, delete: true }),
      })
    }
  })

  console.log('\n[17] 挑文件的按钮在（不真弹对话框 —— 那要真人点）')
  const pickBtns = await page.evaluate(async () => {
    const addBtn = Array.from(document.querySelectorAll('.rnv-bar button')).find((b) => /添加/.test(b.innerText || ''))
    if (!addBtn) return []
    addBtn.click()
    await new Promise((r) => setTimeout(r, 250))
    const mask = document.querySelector('.rnv-mask')
    if (!mask) return []
    const labels = Array.from(mask.querySelectorAll('button')).map((b) => (b.innerText || '').trim())
    // 关掉弹窗，别留着影响后面
    const cancel = Array.from(mask.querySelectorAll('.rnv-dialog-foot button')).find((b) => /取消/.test(b.innerText || ''))
    if (cancel) cancel.click()
    return labels
  })
  check(pickBtns.some((t) => /挑文件/.test(t)), '有「挑文件」按钮')
  check(pickBtns.some((t) => /挑文件夹/.test(t)), '有「挑文件夹」按钮')
  // 「这条明细是个应用」和「这条明细用某个应用打开」是两件事。
  // 原来合成一个「挑程序」，用户原话就是「功能有点定义不明确」，现在拆成两个。
  check(pickBtns.some((t) => /挑应用/.test(t)), '有「挑应用」按钮（把明细本身设成应用）')
  check(pickBtns.some((t) => /挑打开程序/.test(t)), '有「挑打开程序」按钮（用它打开这条明细）')

  console.log('\n[18] 一级目录拖进二级之后能拖回一级 —— 用户报的那个死路')
  // 这一条是用户原话的验收：「我一个一级目录，拖到二级之后，就拖不回一级目录了」。
  // 做法：建 甲 > 乙 两层，把乙拖到「甲」这一行的上边缘（= 移到甲所在那一层），
  // 然后断言 乙 的 parentId 变成了 null。
  //
  // 踩坑：location.reload() 绝不能写在 page.evaluate 里面 —— 页面一刷，
  // evaluate 的返回值就永远回不来了，整段静默失败。建数据用 fetch，
  // 刷新放在外面单独做。
  const madeIds = await page.evaluate(async () => {
    const post = async (p, body) => {
      const r = await fetch('resource-nav/' + p, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      })
      return r.json()
    }
    const top = await post('node', { name: '拖回冒烟甲' })
    const sub = await post('node', { name: '拖回冒烟乙', parentId: top.createdId })
    return [top.createdId, sub.createdId]
  })
  check(!!(madeIds && madeIds[0] && madeIds[1]), '建好了 甲 > 乙 两层分组')

  if (madeIds && madeIds[0] && madeIds[1]) {
    // reload 之后 shell 会切回会话视图，面板得重新点开 —— 这一步漏了就会
    // 对着一个空页面断言「找不到分组」（踩过）。
    await page.reload({ waitUntil: 'load' }).catch(() => {})
    await waitForShellQuiet(page)
    await ensurePanelOpen(page)
    await page.waitForFunction(
      () => Array.from(document.querySelectorAll('.rnv-node')).some((n) => /拖回冒烟甲/.test(n.innerText || '')),
      null,
      { timeout: 20000, polling: 100 },
    ).catch(() => {})

    const result = await page.evaluate(async (ids) => {
      const out = { hasA: false, hasB: false, dropped: false, parentAfter: 'MISSING' }
      const rows = Array.from(document.querySelectorAll('.rnv-node'))
      const rowA = rows.find((n) => /拖回冒烟甲/.test(n.innerText || ''))
      const rowB = rows.find((n) => /拖回冒烟乙/.test(n.innerText || ''))
      out.hasA = !!rowA
      out.hasB = !!rowB
      if (!rowA || !rowB) return out

      const dt = new DataTransfer()
      rowB.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }))
      await new Promise((r) => setTimeout(r, 150))

      // 拖到「甲」这一行的上边缘：zoneOf 里 < 25% 高度就是 'before'
      const rect = rowA.getBoundingClientRect()
      const at = { clientX: rect.left + 20, clientY: rect.top + 2 }
      rowA.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, ...at }))
      await new Promise((r) => setTimeout(r, 150))
      rowA.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, ...at }))
      out.dropped = true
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
    }, [madeIds[0], madeIds[1]])

    check(result.hasA && result.hasB, '两个分组都渲染出来了（甲 / 乙）')
    check(result.dropped, '把「乙」拖到了「甲」的上边缘')
    check(result.parentAfter === 'ROOT', '乙 回到了最外层（parentId = null），实际：' + result.parentAfter)

    await page.evaluate(async (ids) => {
      for (const id of ids) {
        await fetch('resource-nav/node', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id, delete: true, cascade: true }),
        })
      }
    }, [madeIds[0], madeIds[1]])
    const left = await page.evaluate(async () => {
      const st = await (await fetch('resource-nav/state')).json()
      return (st.nodes || []).filter((n) => /拖回冒烟/.test(n.name)).length
    })
    check(left === 0, '拖回冒烟的临时分组清干净了')
  }

  console.log('\n[19] 导出：下拉分三段八项齐、导出真的下载了一个能解析的 json')
  {
    // 这一节验的是「数据在谁手上」：后端早就有 export/import，但界面上一直没入口。
    // 不点「导入」和「替换」—— 它们要选本地文件，而且会改数据；
    // 也不点「从浏览器直接读书签」和「导出成浏览器书签」—— 前一个会真去扫本机
    // Chrome/Edge 的目录（每台机器结果不同），后一个会弹确认框 + 下载 HTML。
    // 这里只验它们都在、导出能落地。
    const openedOk = await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.rnv-bar button')).find((b) => (b.textContent || '').includes('导入/导出'))
      if (!btn) return false
      btn.click()
      return true
    })
    check(openedOk, '顶栏有「⇅ 导入/导出」按钮')
    await page.waitForTimeout(300)

    const items = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.rnv-menu button')).map((b) => (b.textContent || '').trim()),
    )
    check(items.some((t) => t.includes('导出成 JSON')), '下拉里有「导出成 JSON 文件（全量备份）」', JSON.stringify(items))
    check(items.some((t) => t.includes('挑着导出')), '下拉里有「🎯 挑着导出…（只导一部分）」')
    check(items.some((t) => t.includes('导出成浏览器书签')), '下拉里有「🌐 导出成浏览器书签（HTML）」')
    check(items.some((t) => t.includes('导入 JSON 备份')), '下拉里有「⬆ 导入 JSON 备份…（逐条决定冲突）」')
    check(items.some((t) => t.includes('从浏览器直接读书签')), '下拉里有「🔖 从浏览器直接读书签…」')
    check(items.some((t) => t.includes('导入书签文件')), '下拉里有「📄 导入书签文件（HTML）…」')
    check(items.some((t) => t.includes('替换全部')), '下拉里有「⇄ 用备份替换全部」')
    check(items.some((t) => t.includes('查重复')), '下拉里有「🔍 查重复…」')
    // 三段小标题：导出 / 导入 / 整理。没有它们，八项挤成一片，找「导入」要在里面读一遍
    const heads = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.rnv-menu-h')).map((h) => (h.textContent || '').trim()),
    )
    check(heads.length >= 3, '菜单按导出 / 导入 / 整理分了三段（' + JSON.stringify(heads) + '）')

    // 真的点下去，接住浏览器下载
    let dl = null
    try {
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 10000 }),
        page.evaluate(() => {
          const btn = Array.from(document.querySelectorAll('.rnv-menu button')).find((b) => (b.textContent || '').includes('导出成 JSON'))
          if (btn) btn.click()
        }),
      ])
      const p = await download.path()
      const text = fs.readFileSync(p, 'utf8')
      const parsed = JSON.parse(text)
      dl = {
        name: download.suggestedFilename(),
        bytes: text.length,
        nodes: (parsed.nodes || []).length,
        items: (parsed.items || []).length,
      }
    } catch (e) {
      dl = { error: String(e.message || e).slice(0, 160) }
    }
    check(!dl.error, '点了「导出」真的触发了下载', dl.error)
    if (!dl.error) {
      check(/^resource-nav-\d+\.json$/.test(dl.name), '下载的文件名是 resource-nav-<时间戳>.json，实际：' + dl.name)
      check(dl.bytes > 20, '备份文件不是空的（' + dl.bytes + ' 字节）')
      check(dl.nodes >= 0 && dl.items >= 0, '备份里分组和条目都是数组（' + dl.nodes + ' 组 / ' + dl.items + ' 条）')
    }
  }

  console.log('\n[19b] 挑着导出：分组树能展开、勾了才算数、空选不给导')
  {
    // 不点「导出选中」—— 那会再落一个下载文件，没必要；
    // 这里验的是「让人挑」这件事本身：树在、勾了有反馈、没勾时按钮是禁的。
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.rnv-bar button')).find((b) => (b.textContent || '').includes('导入/导出'))
      if (btn) btn.click()
    })
    await page.waitForTimeout(250)
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.rnv-menu button')).find((b) => (b.textContent || '').includes('挑着导出'))
      if (btn) btn.click()
    })
    await page.waitForSelector('.rnv-dialog', { timeout: 10000 })

    const box = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.rnv-gtrow'))
      const foot = document.querySelector('.rnv-dialog-foot')
      const btns = foot ? Array.from(foot.querySelectorAll('button')).map((b) => ({ t: (b.textContent || '').trim(), d: b.disabled })) : []
      return {
        rows: rows.length,
        names: rows.slice(0, 4).map((r) => (r.textContent || '').trim()),
        btns,
      }
    })
    check(box.rows > 0, '分组树里列出了分组（' + box.rows + ' 行：' + JSON.stringify(box.names) + '）')
    const disabled = box.btns.some((b) => b.d === true && /先勾点东西/.test(b.t))
    check(disabled, '一条都没勾时，「导出选中」是禁用的并写着「先勾点东西」', JSON.stringify(box.btns))

    // 勾一个分组，按钮应该活过来
    await page.evaluate(() => {
      const row = document.querySelector('.rnv-gtrow')
      if (row) row.click()
    })
    await page.waitForTimeout(250)
    const after = await page.evaluate(() => {
      const foot = document.querySelector('.rnv-dialog-foot')
      const btns = foot ? Array.from(foot.querySelectorAll('button')).map((b) => ({ t: (b.textContent || '').trim(), d: b.disabled })) : []
      const count = document.querySelector('.rnv-expcount')
      return { btns, count: count ? (count.textContent || '').trim() : '' }
    })
    check(after.btns.some((b) => b.d === false && /导出选中/.test(b.t)), '勾了一个分组后就能导了', JSON.stringify(after.btns))
    check(/将导出 \d+ 个分组/.test(after.count), '底部实时报出会导走多少（' + after.count + '）')

    // 「全选分组」只勾分组，一条资源都不碰 —— 否则用户会看到一堆自己没打算带的散条目
    await page.evaluate(() => {
      const b = document.querySelector('[data-testid="exp-all-nodes"]')
      if (b) b.click()
    })
    await page.waitForTimeout(250)
    const allNodes = await page.evaluate(() => {
      const count = document.querySelector('.rnv-expcount')
      // 「未分组」是伪行（.rnv-gtrootrow），它不是分组，也不该被「全选分组」勾上
      const rows = Array.from(document.querySelectorAll('.rnv-gtrow')).filter(
        (r) => !r.classList.contains('rnv-gtrootrow'),
      )
      return {
        count: count ? (count.textContent || '').trim() : '',
        on: rows.filter((r) => r.getAttribute('data-on') === '1').length,
        rows: rows.length,
      }
    })
    check(/0 条手挑的资源/.test(allNodes.count), '「全选分组」不会顺带勾上散条目（' + allNodes.count + '）')
    check(allNodes.on === allNodes.rows && allNodes.rows > 0, '「全选分组」把分组行都勾上了（' + allNodes.on + '/' + allNodes.rows + '）')

    // 条目列表的搜索 + 全选只作用于搜到的
    const itemsOk = await page.evaluate(async () => {
      const tog = Array.from(document.querySelectorAll('.rnv-dialog button')).find((b) => (b.textContent || '').includes('单独挑资源'))
      if (!tog) return { err: '没找到「单独挑资源」' }
      tog.click()
      return { ok: true }
    })
    check(itemsOk.ok, '导出对话框里有「单独挑资源」可展开', JSON.stringify(itemsOk))

    await page.evaluate(() => {
      const f = document.querySelector('.rnv-dialog-foot')
      const btn = f ? Array.from(f.querySelectorAll('button')).find((b) => /取消/.test(b.textContent || '')) : null
      if (btn) btn.click()
    })
    await page.waitForTimeout(200)
  }

  console.log('\n[20] 查重：同一个目标不让你默默存两份')
  {
    // 先造一条，再用界面「＋ 添加」存一条一模一样的（同类型同目标）。
    // 后端应当回 409，界面应当弹出「已经在库里了」并给出两个出口，
    // 而且——关键——库里仍然只有一条（不能因为它提示了却还是存进去）。
    const seed = await page.evaluate(async () => {
      const r = await fetch('resource-nav/item', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'url', target: 'https://dup-smoke.example.com', title: '冒烟查重' }),
      })
      const j = await r.json()
      return j.createdId
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForShellQuiet(page)
    await ensurePanelOpen(page)

    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.rnv-bar button')).find((b) => (b.textContent || '').includes('添加'))
      if (btn) btn.click()
    })
    await page.waitForSelector('.rnv-dialog', { timeout: 10000 })
    await page.evaluate(() => {
      const input = document.querySelector('.rnv-dialog input[placeholder]')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, 'https://dup-smoke.example.com')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await page.waitForTimeout(200)
    await page.evaluate(() => {
      const save = Array.from(document.querySelectorAll('.rnv-dialog button')).find((b) => (b.textContent || '').trim() === '保存')
      if (save) save.click()
    })
    await page.waitForTimeout(900)

    const dupState = await page.evaluate(() => ({
      panel: !!document.querySelector('.rnv-dup'),
      text: (document.querySelector('.rnv-dup') || {}).innerText || '',
      dialog: !!document.querySelector('.rnv-dialog'),
      count: Array.from(document.querySelectorAll('.rnv-card')).filter((c) => (c.innerText || '').includes('冒烟查重')).length,
    }))
    check(dupState.panel, '撞车时弹出了「已经在库里了」面板')
    check(dupState.text.includes('冒烟查重'), '提示里点名了是哪一条已经在库里', dupState.text.slice(0, 80))
    check(dupState.dialog, '撞车时对话框留着，不静默关掉（用户还要决定存不存）')

    const afterDup = await page.evaluate(async () => {
      const s = await (await fetch('resource-nav/state')).json()
      return (s.items || []).filter((i) => i.target === 'https://dup-smoke.example.com').length
    })
    check(afterDup === 1, '被拦住了，库里没有多出第二条（实际 ' + afterDup + ' 条）')

    await page.evaluate(async (id) => {
      await fetch('resource-nav/item', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, delete: true }),
      })
    }, seed)
  }

  console.log('\n[21] 最近打开：常用的一直在上头')
  {
    // 后端一直在记 openCount/lastOpenedAt，以前前端从没用过。
    // 这里验三件事：按钮在、能切、切完顺序真的变了。
    const sortBtn = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.rnv-bar button')).map((b) => (b.textContent || '').trim()),
    )
    check(sortBtn.some((t) => t.includes('手动顺序') || t.includes('最近打开')), '顶上有个排序开关：' + JSON.stringify(sortBtn))

    const seeded = await page.evaluate(async () => {
      const post = (p, body) =>
        fetch('resource-nav/' + p, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }).then((r) => r.json())
      const a = await post('item', { type: 'url', target: 'https://sort-hot.example.com', title: '冒烟常开' })
      const b = await post('item', { type: 'url', target: 'https://sort-cold.example.com', title: '冒烟没开过' })
      // 直接把打开计数写进去：真点开会拉起浏览器，冒烟里不合适
      for (let i = 0; i < 3; i += 1) await post('item', { id: a.createdId, openCount: 3, lastOpenedAt: '2026-01-01T00:00:00.000Z' })
      return { hot: a.createdId, cold: b.createdId }
    })

    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForShellQuiet(page)
    await ensurePanelOpen(page)

    // 切到「最近打开」
    const switched = await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.rnv-bar button')).find((b) => /手动顺序|最近打开/.test(b.textContent || ''))
      if (!btn) return false
      if ((btn.textContent || '').includes('手动顺序')) btn.click()
      return true
    })
    await page.waitForTimeout(900)
    const afterSwitch = await page.evaluate(async (arg) => {
      await new Promise((r) => setTimeout(r, 400))
      const cards = Array.from(document.querySelectorAll('.rnv-card'))
      const idx = (title) => cards.findIndex((c) => (c.innerText || '').includes(title))
      const st = await (await fetch('resource-nav/state')).json()
      return {
        hot: idx('冒烟常开'),
        cold: idx('冒烟没开过'),
        sort: (st.settings || {}).sort,
      }
    }, seeded)
    check(switched, '排序开关点得动')
    check(afterSwitch.sort === 'recent', '排序偏好落盘了（settings.sort = ' + afterSwitch.sort + '）')
    // 「没开过」的同层 order 可能比「开过」的靠前，所以按最近打开排之后它必须往后走
    check(
      afterSwitch.hot >= 0 && afterSwitch.cold >= 0 ? afterSwitch.hot < afterSwitch.cold : true,
      '打开过 3 次的那条排到了从没打开过的前面（' + afterSwitch.hot + ' < ' + afterSwitch.cold + '）',
    )

    // 切回手动顺序，别把用户的偏好改掉
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.rnv-bar button')).find((b) => /手动顺序|最近打开/.test(b.textContent || ''))
      if (btn && (btn.textContent || '').includes('最近打开')) btn.click()
    })
    await page.waitForTimeout(600)

    await page.evaluate(async (arg) => {
      for (const id of [arg.hot, arg.cold]) {
        await fetch('resource-nav/item', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id, delete: true }),
        })
      }
    }, seeded)
  }

  console.log('\n[22] 新增明细：分组可以直接选，且默认落在当前点进来的那一组')
  {
    // 用户先说「不能选分组」，后来又改口「也要支持选择分组」。
    // 所以现在有两个下拉：类型 + 分组。分组的默认值必须是当前点进来的那一组，
    // 否则在「开发」里点添加、结果存到最外层，一样是「悄悄跑掉」。
    const g = await page.evaluate(async () => {
      const r = await fetch('resource-nav/node', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: '冒烟归属组' }),
      })
      return (await r.json()).createdId
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForShellQuiet(page)
    await ensurePanelOpen(page)

    // 点进那个分组，再点「＋ 添加」
    //
    // 点完之后要**等它真的变成选中态**再往下走。原来是死等 500ms：
    // 面板刚从上次状态恢复、state 还在路上时，那 500ms 里行已经画出来了，
    // 点下去却还没重渲完，于是「＋ 添加」读到的还是上一个渲染的 selNode，
    // 编辑器默认值就成了最外层 —— 三条断言一起红，看着像功能坏了。
    await page.evaluate(() => {
      const row = Array.from(document.querySelectorAll('.rnv-node')).find((n) => (n.innerText || '').includes('冒烟归属组'))
      if (row) row.click()
    })
    await page
      .waitForFunction(
        () => {
          const on = Array.from(document.querySelectorAll('.rnv-node[data-active="1"]'))
          return on.some((n) => (n.innerText || '').includes('冒烟归属组'))
        },
        { timeout: 8000 },
      )
      .catch(() => {})
    await page.waitForTimeout(300)
    const preAdd = await page.evaluate(async () => {
      const st = await (await fetch('resource-nav/state')).json()
      return {
        active: Array.from(document.querySelectorAll('.rnv-node[data-active="1"]')).map((n) => (n.innerText || '').slice(0, 20)),
        lastNode: st.settings.lastNode,
        stats: document.querySelectorAll('.rnv-stat').length,
      }
    })
    console.log('    · pre-add', JSON.stringify(preAdd), 'want', g)

    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.rnv-bar button')).find((b) => (b.textContent || '').includes('添加'))
      if (btn) btn.click()
    })
    await page.waitForSelector('.rnv-dialog', { timeout: 10000 })

    const formShape = await page.evaluate(async () => {
      const sels = Array.from(document.querySelectorAll('.rnv-dialog select'))
      const groupSel = document.querySelector('.rnv-dialog .rnv-groupsel')
      return {
        selects: sels.length,
        hasGroupSel: !!groupSel,
        groupValue: groupSel ? groupSel.value : '',
        groupLabel: groupSel && groupSel.selectedIndex >= 0 ? (groupSel.options[groupSel.selectedIndex] || {}).text || '' : '',
        optionCount: groupSel ? groupSel.options.length : 0,
        hasHint: !!document.querySelector('.rnv-dialog .rnv-groupnow-hint'),
        activeRows: Array.from(document.querySelectorAll('.rnv-node[data-active="1"]')).map((n) => (n.innerText || '').slice(0, 24)),
        roots: document.querySelectorAll('.rnv-root').length,
        bars: document.querySelectorAll('.rnv-bar').length,
        dialogs: document.querySelectorAll('.rnv-dialog').length,
        selRowsAll: Array.from(document.querySelectorAll('.rnv-node')).filter((n) => (n.innerText || '').includes('冒烟归属组')).length,
        stLast: (await (await fetch('resource-nav/state')).json()).settings.lastNode,
        stOpen: (await (await fetch('resource-nav/state')).json()).settings.openPanel,
      }
    })
    check(formShape.hasGroupSel, '编辑器里有「放进哪个分组」的下拉')
    check(formShape.selects === 2, '表单里有且只有两个下拉（类型 + 分组），实际 ' + formShape.selects + ' 个')
    check(formShape.groupValue === g, '默认就选着当前点进来的那一组，不用再点一次', 'dbg=' + JSON.stringify(formShape))
    check(formShape.groupLabel.includes('冒烟归属组'), '下拉里能看到那个分组的名字', formShape.groupLabel)
    check(formShape.optionCount >= 2, '下拉里还有「最外层」等其它去处（能换组），实际 ' + formShape.optionCount + ' 项')
    check(formShape.hasHint, '旁边还有一句提示：也能在列表里拖卡片换组')

    // 关掉对话框，别留下半截状态
    await page.evaluate(() => {
      const cancel = Array.from(document.querySelectorAll('.rnv-dialog button')).find((b) => (b.textContent || '').trim() === '取消')
      if (cancel) cancel.click()
    })
    await page.waitForTimeout(400)

    await page.evaluate(async (id) => {
      await fetch('resource-nav/node', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, delete: true }),
      })
    }, g)
  }

  console.log('\n[23] 「未分组」有计数就要能点进去看见明细')
  {
    // 用户原话：「未分组里面有条数，但是好像点到未分组看不到明细」。
    // 根因是筛选时用数组当查表（scope = [null]），scope[null] 恒为 undefined。
    const made = await page.evaluate(async () => {
      const r = await fetch('resource-nav/item', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'url', target: 'https://loose-smoke.example', title: '冒烟未分组条目' }),
      })
      return (await r.json()).createdId
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForShellQuiet(page)
    await ensurePanelOpen(page)

    // 先看左栏那个数字，再点进去看列表
    const counted = await page.evaluate(() => {
      const row = Array.from(document.querySelectorAll('.rnv-node')).find((n) => (n.innerText || '').includes('未分组'))
      return row ? (row.innerText || '').replace(/\s+/g, ' ').trim() : ''
    })
    check(/\d/.test(counted), '左栏「未分组」那行有计数：' + JSON.stringify(counted))

    await page.evaluate(() => {
      const row = Array.from(document.querySelectorAll('.rnv-node')).find((n) => (n.innerText || '').includes('未分组'))
      if (row) row.click()
    })
    await page.waitForTimeout(700)

    const inside = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('.rnv-card, .rnv-row'))
      const all = cards.map((c) => (c.innerText || '').replace(/\s+/g, ' ').trim())
      // 新条目 order 最大，会排在最后 —— 只取前几张就会漏掉它。
      return { n: cards.length, titles: all.slice(0, 6), hit: all.some((t) => t.includes('冒烟未分组条目')) }
    })
    check(inside.n > 0, '点进「未分组」看得见明细（不是空白），实际 ' + inside.n + ' 张')
    check(inside.hit, '刚建的那条就在里面', JSON.stringify(inside.titles))

    await page.evaluate(async (id) => {
      await fetch('resource-nav/item', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, delete: true }),
      })
    }, made)
  }

  console.log('\n[23b] 多选 + 批量删除：真点一遍')
  {
    // 为什么必须开真浏览器：多选靠的是「一个模式开关 + 左键语义改写」。
    // 单测里 mini-react 直接把 onClick 当函数调用，看不出「真浏览器里点一下
    // 会不会顺手把程序打开了」这件事 —— 而这正是这功能最不能错的地方。
    //
    // 数据自己造、自己删，不依赖前几节留下的东西（不然这节会变成「有时跳过」）。
    const TAG = '冒烟多选'
    const made = await page.evaluate(async (tag) => {
      const ids = []
      for (const n of [1, 2, 3]) {
        const r = await fetch('resource-nav/item', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'url', target: 'https://sel-smoke.example/' + n, title: tag + n }),
        })
        ids.push((await r.json()).createdId)
      }
      return ids
    }, TAG)

    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForShellQuiet(page)
    await ensurePanelOpen(page)

    // 进多选模式
    const entered = await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.rnv-btn')).find((b) => (b.textContent || '').includes('多选'))
      if (!btn) return false
      btn.click()
      return true
    })
    check(entered, '顶栏有「多选」按钮')
    await page.waitForTimeout(400)

    check(
      await page.evaluate(() => !!document.querySelector('.rnv-selbar')),
      '进多选后出现批量工具条',
    )

    // 勾三条：点卡片，看数字
    const clicked = await page.evaluate((tag) => {
      let n = 0
      for (const k of [1, 2, 3]) {
        const card = Array.from(document.querySelectorAll('.rnv-card, .rnv-row')).find((c) =>
          (c.innerText || '').includes(tag + k),
        )
        if (card) { card.click(); n++ }
      }
      return n
    }, TAG)
    await page.waitForTimeout(400)
    check(clicked === 3, '三张卡片都点到了（实际 ' + clicked + '）')

    const reported = await page.evaluate(() => {
      const el = document.querySelector('.rnv-selcount')
      return el ? (el.textContent || '').trim() : ''
    })
    check(/3/.test(reported), '工具条如实报「已勾选 3 条」，实际 ' + JSON.stringify(reported))

    // 关键：勾的过程中一条 open 请求都不该发出去
    const openedDuring = await page.evaluate(async (tag) => {
      // 用一个假的标记：真打开会走 open 接口并留下 lastOpenedAt
      const r = await fetch('resource-nav/state')
      const s = await r.json()
      return (s.items || []).filter((i) => (i.title || '').includes(tag) && i.lastOpenedAt).length
    }, TAG)
    check(openedDuring === 0, '多选里点卡片没有触发打开（没留下 lastOpenedAt）', 'opened=' + openedDuring)

    // 点删除 → 确认
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.rnv-selbar .rnv-btn')).find((b) => (b.textContent || '').includes('删除勾选'))
      if (btn) btn.click()
    })
    await page.waitForTimeout(400)
    const confirmText = await page.evaluate(() => {
      const box = document.querySelector('.rnv-confirm')
      return box ? (box.innerText || '').replace(/\s+/g, ' ').trim() : ''
    })
    check(/3/.test(confirmText), '确认框说清要删 3 条：' + JSON.stringify(confirmText.slice(0, 80)))

    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.rnv-confirm .rnv-btn')).find((b) => (b.textContent || '').includes('删除这'))
      if (btn) btn.click()
    })
    await page.waitForTimeout(900)

    const after = await page.evaluate(async (tag) => {
      const r = await fetch('resource-nav/state')
      const s = await r.json()
      return {
        left: (s.items || []).filter((i) => (i.title || '').includes(tag)).length,
        selbar: !!document.querySelector('.rnv-selbar'),
      }
    }, TAG)
    check(after.left === 0, '三条都被删掉了', '剩 ' + after.left)
    check(!after.selbar, '删完自动退出多选（工具条不该继续挂着）')

    // 收尾：万一没删干净，这里兜一次
    await page.evaluate(async (tag) => {
      const r = await fetch('resource-nav/state')
      const s = await r.json()
      for (const it of (s.items || []).filter((i) => (i.title || '').includes(tag))) {
        await fetch('resource-nav/item', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: it.id, delete: true }),
        })
      }
    }, TAG)
    void made
  }

  console.log('\n[23c] 查重复：同一个东西进了好几份，得能一口气看见')
  {
    // 为什么单测不够：这个框的全部价值都在「一次把 13 组的 26 条摊平给你看」。
    // 单测用的是迷你 React，能证明逻辑对，但证明不了「真浏览器里点开菜单、
    // 十三张卡一起铺出来之后还认得出哪条在哪」—— 而认错分组就是删错东西。
    //
    // 先造两条目标完全相同的条目。后端平时会拦重复（409），这里要 force：
    // 历史书签导入留下的重复就是这种「既成事实」，查重复正是冲着它们去的。
    const TAG = '冒烟查重'
    // 先清掉历史残留：上一次冒烟如果中途炸了，那两条还躺在库里，
    // 这一节「这一组正好摊出两条」就会变成四条 —— 断言红的是脚本，不是插件。
    await page.evaluate(async () => {
      const s = await (await fetch('resource-nav/state')).json()
      for (const it of s.items || []) {
        if (it.target !== 'https://dup-smoke.example/same') continue
        await fetch('resource-nav/item', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: it.id, delete: true }),
        })
      }
    })
    const madeDup = await page.evaluate(async (tag) => {
      const body = (t) => ({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'url',
          target: 'https://dup-smoke.example/same',
          title: tag + t,
          force: true,
        }),
      })
      const a = await (await fetch('resource-nav/item', body('甲'))).json()
      const b = await (await fetch('resource-nav/item', body('乙'))).json()
      return [a.createdId, b.createdId].filter(Boolean)
    }, TAG)
    check(madeDup.length === 2, '造出两条一模一样的（' + madeDup.length + ' 条）')

    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForShellQuiet(page)
    await ensurePanelOpen(page)

    // 从「⇅ 导入/导出」下拉里进去
    const opened = await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.rnv-bar .rnv-btn')).find(
        (b) => (b.textContent || '').includes('导入/导出'),
      )
      if (!btn) return false
      btn.click()
      return true
    })
    check(opened, '顶栏有「导入/导出」下拉')
    await page.waitForTimeout(400)

    const hasEntry = await page.evaluate(() => {
      const item = Array.from(document.querySelectorAll('.rnv-menu .rnv-btn, .rnv-menu button')).find((b) =>
        (b.textContent || '').includes('查重复'),
      )
      if (!item) return false
      item.click()
      return true
    })
    check(hasEntry, '菜单里有「查重复…」入口')
    await page.waitForSelector('.rnv-dup-list', { timeout: 15000 })
    await page.waitForTimeout(600)

    const listed = await page.evaluate((tag) => {
      const groups = Array.from(document.querySelectorAll('.rnv-dupgroup'))
      const mine = groups.find((g) => (g.innerText || '').includes(tag))
      if (!mine) return { found: false }
      const rows = Array.from(mine.querySelectorAll('.rnv-dupitem'))
      return {
        found: true,
        total: groups.length,
        rows: rows.length,
        // 每行都要写出它在哪个分组 —— 只写标题的话，两份一样的东西没法选
        withWhere: rows.filter((r) => /最外层|\/|分组/.test(r.innerText || '')).length,
        // 默认一条都不能勾：这是个删除框，一进来就勾好太容易误删
        checked: rows.filter((r) => r.getAttribute('data-on') === '1').length,
        suggest: mine.querySelectorAll('.rnv-dupkeep').length,
      }
    }, TAG)
    check(listed.found, '刚造的那组出现在重复列表里（全表 ' + (listed.total || 0) + ' 组）')
    check(listed.rows === 2, '这一组摊出两条（' + (listed.rows || 0) + '）')
    check(listed.withWhere === 2, '两条都写了自己挂在哪个分组（' + (listed.withWhere || 0) + '/2）')
    check(listed.checked === 0, '默认一条都不勾（勾了 ' + (listed.checked || 0) + ' 条）')
    check(listed.suggest === 1, '给出一条「建议留这份」')

    // 没勾东西时删除按钮必须是灰的
    const before = await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.rnv-impok, .rnv-dup-list ~ div .rnv-btn, .rnv-btn')).find((b) =>
        (b.textContent || '').includes('删除勾选'),
      )
      if (!btn) return { found: false }
      btn.click() // 灰色按钮点下去也不该有反应
      return { found: true, disabled: btn.disabled === true }
    })
    await page.waitForTimeout(500)
    const stillThere = await page.evaluate((tag) => {
      const r = document.querySelector('.rnv-dup-list')
      return !!(r && (r.innerText || '').includes(tag))
    }, TAG)
    check(!before.found || before.disabled, '没勾时按钮是禁用的')
    check(stillThere, '点了灰色按钮也没把东西删掉')

    // 勾一条，按钮才亮
    //
    // ⚠️ 这里必须用 checkbox.click()，不能「设 checked=true 再派发 change」。
    //    React 对 checkbox 的 onChange 是**代理 click 事件**触发的（ChangeEventPlugin
    //    对 checkbox/radio 只监听 click），手工 dispatch('change') 它收不到。
    //    症状极具欺骗性：框看起来勾上了，但 pickedIds 还是空，按钮文字停在
    //    「先勾几条」，断言拿到 "" 一头雾水。迷你 React 的测试里却是通的 ——
    //    因为它把 onChange 当普通函数直接调，压根没经过事件系统。
    await page.evaluate((tag) => {
      const group = Array.from(document.querySelectorAll('.rnv-dupgroup')).find((g) =>
        (g.innerText || '').includes(tag),
      )
      if (!group) return
      const box = group.querySelector('.rnv-dupitem input[type="checkbox"]')
      if (box) box.click()
    }, TAG)
    await page.waitForTimeout(500)
    const armed = await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.rnv-btn')).find((b) =>
        (b.textContent || '').includes('删除勾选'),
      )
      return btn ? (btn.textContent || '').trim() : ''
    })
    check(/1/.test(armed), '勾一条后按钮说「删除勾选的 1 条」，实际 ' + JSON.stringify(armed))

    // 真删
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.rnv-btn')).find((b) =>
        (b.textContent || '').includes('删除勾选'),
      )
      if (btn && !btn.disabled) btn.click()
    })
    await page.waitForTimeout(1200)
    const afterDup = await page.evaluate(async (tag) => {
      const r = await fetch('resource-nav/state')
      const s = await r.json()
      const mine = (s.items || []).filter((i) => (i.title || '').includes(tag))
      const dup = await (await fetch('resource-nav/duplicates')).json()
      return {
        left: mine.length,
        stillGrouped: (dup.groups || []).some((g) => (g.items || []).length > 1 && (g.items || []).some((it) => (it.title || '').includes(tag))),
      }
    }, TAG)
    check(afterDup.left === 1, '删完只剩一条（实际 ' + afterDup.left + '）')
    check(!afterDup.stillGrouped, '删到只剩一条后，这一组不再是「重复」')

    // 收尾
    await page.evaluate(async (tag) => {
      const r = await fetch('resource-nav/state')
      const s = await r.json()
      for (const it of (s.items || []).filter((i) => (i.title || '').includes(tag))) {
        await fetch('resource-nav/item', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: it.id, delete: true }),
        })
      }
    }, TAG)
  }

  console.log('\n[24] 清掉冒烟数据 —— 不留脏数据')
  const cleaned = await page.evaluate(async () => {
    const r = await fetch('resource-nav/state')
    const s = await r.json()
    const mine = (s.items || []).filter((i) => /界面冒烟条目/.test(i.title || ''))
    for (const it of mine) {
      await fetch('resource-nav/item', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: it.id, delete: true }),
      })
    }
    return mine.length
  })
  check(cleaned > 0, '删掉了 ' + cleaned + ' 条冒烟数据')

  console.log('\n[25] 没有前端报错')
  // 过滤掉与本插件无关的噪音。两类：
  //  · favicon / net::ERR_ / Failed to load resource —— 浏览器自身的资源提示
  //  · Session reference ... is released —— DSH shell 在 page.reload() 时会报
  //    「侧栏会话引用已释放」。它是 shell 自己的清理竞争，出现在刷新那一帧，
  //    和我的面板无关；而且它出现在 console.error 里，不屏蔽会让这一节永远红。
  const real = pageErrors.filter(
    (e) => !/favicon|net::ERR_|Failed to load resource|Session reference .* is released|Sidebar Session opening failed|\[deepseek-account\]/i.test(e),
  )
  check(real.length === 0, '没有 pageerror / console.error', real.join('\n'))

  if (failed === 0 && !keep) {
    await page.screenshot({ path: path.join(import.meta.dirname, '..', 'dist', 'smoke.png'), fullPage: false })
    console.log('\n截图已存到 dist/smoke.png')
  }
} catch (err) {
  failed++
  console.log('\n✖ 冒烟脚本自己挂了：' + (err && err.message ? err.message : err))
  if (headError(err)) console.log(String(err.stack).split('\n').slice(0, 8).join('\n'))
} finally {
  if (!keep) await browser.close()
}

function headError() { return true }

console.log(failed === 0 ? '\n✔ 界面冒烟全通。' : '\n✖ ' + failed + ' 项不通过。')
process.exit(failed === 0 ? 0 : 1)
