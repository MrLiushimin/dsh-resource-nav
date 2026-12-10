// 离线验收：不开端口、不连 DSH、不启浏览器，1 秒内跑完。
//
// 和 test/ 的分工：
//   test/    —— 测「逻辑对不对」（纯函数、路由契约、组件渲染）
//   verify   —— 测「能不能被 DSH 和集合认出来」，即打包契约本身
//
// 这个脚本存在的理由：workbench-hub 那边要跑 191 套 4827 项、还要起 Electron
// 做 CDP 才算验收。可实际上「插件装不上」这类事故，90% 是 package.json 少了
// 一个 exports、cordis.patch.yml 的 name 和包名不一致、客户端 bundle 里写死了
// 绝对路径——这些都是几十毫秒就能查出来的静态事实。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

let failed = 0
const ok = (msg) => console.log('  ✔ ' + msg)
const bad = (msg) => { failed++; console.log('  ✖ ' + msg) }
const check = (cond, msg) => (cond ? ok(msg) : bad(msg))

const readJson = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/^\uFEFF/, ''))
const readText = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/^\uFEFF/, '')

console.log('\n[1] package.json —— DSH 靠这些字段发现插件')
const pkg = readJson('package.json')
check(/^[a-z][a-z0-9-]*$/.test(pkg.name), '包名是小写短横线形式：' + pkg.name)
check(pkg.type === 'module', "type: module（host 用 ESM 写，CommonJS 加载会炸）")
check(typeof pkg.main === 'string' && fs.existsSync(path.join(ROOT, pkg.main)), 'main 指向的文件存在：' + pkg.main)
check(!!(pkg.exports && pkg.exports['.']), "exports 有 '.'（否则 import 不进 host）")
check(!!(pkg.exports && pkg.exports['./client']), "exports 有 './client'（否则界面加载不到）")
check(pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch === './cordis.patch.yml', 'dsh.bundle.patch 指向 cordis.patch.yml')
check(pkg.dsh && pkg.dsh.client && pkg.dsh.client.platform === 'web', "dsh.client.platform = 'web'")
check(
  Array.isArray(pkg.dsh && pkg.dsh.client && pkg.dsh.client.inject) &&
    pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-slots'),
  'dsh.client.inject 里有 ui-slots',
)
check(pkg.dsh && pkg.dsh.workbench && pkg.dsh.workbench.panelId === 'resource-nav', 'dsh.workbench.panelId = resource-nav（集合直接读这个当面板 key）')
check(!!(pkg.engines && pkg.engines.node), '声明了 engines.node')

// §6.6 / §2.1.10：`private: true` 会直接挡掉 npm publish（插件中心抓不到），
// 而 repository 是插件中心认「这东西从哪来的」的唯一字段。
// 这两条以前只写在开发笔记里 —— 一句没有人执行的承诺。
// 判据放在这里才有人执行：删掉字段，`npm run verify` 立刻红。
check(pkg.private !== true, 'package.json 不是 private（§6.6：private 会挡掉 npm publish）')
check(
  Boolean(pkg.repository && String(pkg.repository.url || '').length > 0),
  '声明了 repository（§2.1.10：插件中心靠它认来源）',
)

// 官方校验器 §6.1 要求有一个语法/类型门禁脚本。同时验「声明了」和「指向的
// 脚本真的存在」—— 只验前者的话，删掉 scripts/typecheck.mjs 之后这一条仍然绿，
// 而 `npx dsh-plugin-standard` 会开始报 WARN。
{
  const tc = pkg.scripts && pkg.scripts.typecheck
  check(!!tc, 'scripts.typecheck 已声明（官方校验器 §6.1）')
  const tcFile = String(tc || '').split(/\s+/).filter((x) => x && x !== 'node')[0]
  check(!tcFile || fs.existsSync(path.join(ROOT, tcFile)), 'typecheck 指向的脚本真实存在')
}

console.log('\n[2] exports 里的每个入口都能解析到真文件')
for (const [key, rel] of Object.entries(pkg.exports || {})) {
  const target = typeof rel === 'string' ? rel : null
  if (!target) { bad(key + ' → 不是字符串，当前版本不支持条件导出'); continue }
  // `./locale/*.json` 是 DSH 规范要求的通配导出（插件中心按 locale 名单去取），
  // 它不是一条真实路径 —— 直接 existsSync 会恒假。按通配语义展开再查。
  if (target.includes('*')) {
    const dir = path.dirname(path.join(ROOT, target))
    const ext = path.extname(target)
    const hits = fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((f) => f.endsWith(ext) && !f.startsWith('_'))
      : []
    check(hits.length > 0, key + ' → ' + target + '（通配，命中 ' + hits.length + ' 个）')
    continue
  }
  const abs = path.join(ROOT, target)
  check(fs.existsSync(abs), key + ' → ' + target)
}

console.log('\n[3] cordis.patch.yml —— id 与 name 必须和 package.json 对得上')
const patch = readText('cordis.patch.yml')
const idM = /-\s*id:\s*([^\s]+)/.exec(patch)
const nameM = /name:\s*['"]?([^'"\s]+)['"]?/.exec(patch)
check(!!idM, 'patch 里有 id')
check(!!nameM && nameM[1] === pkg.name, 'patch 里的 name 与包名一致（' + (nameM && nameM[1]) + '）')

console.log('\n[4] 客户端 bundle —— 三个加载期硬约束')
const clientSrc = readText(pkg.exports['./client'])
const distPath = path.join(ROOT, pkg.exports['./client'])
check(/__ModuleLoader__\s*\.\s*load\s*\(/.test(clientSrc), '调用 window.__ModuleLoader__.load(...)')
check(/name\s*:\s*['"]main['"]/.test(clientSrc), "注册了 main slot")
check(/name\s*:\s*['"]sidebar\.panellist['"]/.test(clientSrc), '注册了 sidebar.panellist（左侧菜单入口就靠它）')
check(/apply\s*[:(]\s*(?:function\s*)?\(?\s*\w+\s*\)?/.test(clientSrc), 'factory 返回对象里有 apply(ctx)')
// bundle 里是 key: PANEL_ID（变量引用），不是字面量；先确认 PANEL_ID 的值，
// 再看 register 用的是它。写成字面量反而容易漏改其中一处。
check(/var\s+PANEL_ID\s*=\s*['"]resource-nav['"]/.test(clientSrc), "PANEL_ID = 'resource-nav'")
check(/\bkey\s*:\s*(?:PANEL_ID|['"]resource-nav['"])/.test(clientSrc), "main 注册带 key（list slot 用 id、main 用 key，混了就隐身）")
check(/\bid\s*:\s*(?:PANEL_ID|['"]resource-nav['"])/.test(clientSrc), 'sidebar.panellist 注册带 id')

// 集合的 detectClientPrefixes 从 bundle 源码里扒前缀；扒不到就整个后端 404。
check(/['"]resource-nav\//.test(clientSrc), "bundle 里有字面量 'resource-nav/'（集合靠它探测后端前缀）")
check(!/fetch\s*\(\s*['"]\//.test(clientSrc), '没有以 / 开头的绝对 fetch 路径')
check(!/fetch\s*\(\s*['"]http/.test(clientSrc), '没有跨站的绝对 URL fetch')

console.log('\n[5] bundle 语法（不用打包器，直接让 JS 引擎检查）')
try {
  new Function(clientSrc) // eslint-disable-line no-new-func
  ok('new Function 解析通过')
} catch (err) {
  bad('语法错误：' + err.message)
}

console.log('\n[6] host 侧只依赖 node 内置模块')
const hostSrc = readText(pkg.main)
const imports = [...hostSrc.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1])
const external = imports.filter((s) => !s.startsWith('.') && !s.startsWith('node:'))
check(external.length === 0, external.length ? '有外部依赖：' + external.join(', ') : '零外部依赖（装进集合不用带 node_modules）')

console.log('\n[7] 没有残留的临时文件')
const junk = []
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue
    const p = path.join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (/\.(bak|tmp|log)$/.test(e.name) || /^_.*\.(mjs|js)$/.test(e.name)) junk.push(path.relative(ROOT, p))
  }
}
walk(ROOT)
check(junk.length === 0, junk.length ? '有残留：' + junk.join(', ') : '干净')

console.log('\n[8] dist 比 src 新（改完忘了 build 是高频事故）')
const srcTime = fs.statSync(path.join(ROOT, 'dist/client.src.js')).mtimeMs
const distTime = fs.statSync(distPath).mtimeMs
check(distTime >= srcTime, 'dist/client.js 不早于 client.src.js')

// host 侧同理，但要多查一项：**所有**被内联的源文件都比产物旧。
// 少了这条，改完 src/core/openplan.js 忘了 build-host，真机跑的还是旧代码
// —— 这个事故已经发生过，而且表现是「接口 404」或「模块缺导出」，
// 很难往「忘了构建」上想。
const hostOut = path.join(ROOT, pkg.main)
let newestSrc = 0
let newestName = ''
const walkSrc = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walkSrc(p)
    else if (e.name.endsWith('.js')) {
      const t = fs.statSync(p).mtimeMs
      if (t > newestSrc) { newestSrc = t; newestName = path.relative(ROOT, p) }
    }
  }
}
walkSrc(path.join(ROOT, 'src'))
const hostTime = fs.statSync(hostOut).mtimeMs
check(hostTime >= newestSrc, 'dist/host.js 不早于任何 src/**/*.js（最新的是 ' + newestName + '）')

// 产物必须真的把核心模块内联进去，而不是留一句 import
const hostText = readText(pkg.main)
const hostRelImports = [...hostText.matchAll(/from\s+['"](\.\.?\/[^'"]+)['"]/g)].map((m) => m[1])
check(
  hostRelImports.length === 0,
  hostRelImports.length
    ? 'dist/host.js 里还有相对 import（' + hostRelImports.join(', ') + '）—— 没内联，集合的 cache-bust 覆盖不到它'
    : 'dist/host.js 是单文件产物，没有相对 import',
)
for (const fn of ['buildOpenPlan', 'buildRevealPlan', 'normalizeState', 'installSelfGuard', 'candidatesFor', 'mergeLearned', 'buildPickerScript']) {
  check(hostText.includes('function ' + fn) || hostText.includes('const ' + fn), '产物里带上了 ' + fn + '()')
}

// 探针垃圾：cache-check.mjs 会临时往 buildRevealPlan 里塞一个 CACHE-PROBE 分支，
// 它必须跑完还原。有一轮没收干净，产物里带着哨兵进了交付 —— 这种残留只有断言才拦得住。
check(!hostText.includes('CACHE-PROBE'), hostText.includes('CACHE-PROBE') ? '产物里还留着 CACHE-PROBE 探针（cache-check.mjs 没还原）' : '产物里没有探针残留')

console.log('\n[9] 产物里的具名导出与 dist 里的图（单测照不到的那一半）')
// 为什么放在这里而不是只放 test/：test/ 里的断言跑 `node scripts/test.mjs`，
// 而「发布前要检查什么」是 verify 的职责。两个入口都要有，因为交付时
// 有人只跑 verify、有人只跑 test。这条曾经真坏过：内联时把
// `export const name = ...` 的前缀剥掉又没补回来，产物只剩 `export default`，
// 而语法检查、真机冒烟、800+ 条单测全部照绿 —— 少一个名字不影响运行。
const entryPath = 'src/host.js' // readText 自己会拼 ROOT，别传绝对路径
const wantExports = [...readText(entryPath).matchAll(/^export\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1])
const haveExports = new Set()
for (const m of hostText.matchAll(/^export\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm)) haveExports.add(m[1])
for (const b of hostText.matchAll(/^export\s*\{([^}]*)\}/gm)) {
  for (const s of b[1].split(',')) {
    const n = s.trim().split(/\s+as\s+/).pop()
    if (n) haveExports.add(n)
  }
}
const missingExports = wantExports.filter((n) => !haveExports.has(n))
check(
  missingExports.length === 0,
  missingExports.length
    ? '产物少了具名导出：' + missingExports.join(', ') + '（Cordis 从 pkg.main 上读 name 这类约定）'
    : '产物导出了 src/host.js 的全部具名导出（' + wantExports.join(', ') + '）',
)

// 校验器 2.1.7 的字面正则只看 `export const name = '…'` 这种形态。
// 汇总导出（export { name }）语义等价但它匹配不到，会给一句误导人的 INFO
// 「未找到 export const name（仅 client 或非标准形态时忽略）」。
check(
  /export\s+const\s+name\s*=\s*['"][^'"]+['"]/.test(hostText),
  /export\s+const\s+name\s*=\s*['"][^'"]+['"]/.test(hostText)
    ? 'name 是字面量形态（校验器 2.1.7 能看见）'
    : 'name 不是字面量形态：汇总导出让校验器 2.1.7 看不见（只报 INFO，容易被当成 client 插件放过去）',
)

// dist 下的图会整包发出去（files 含 dist）。没人引用的图纯属白占体积 ——
// 曾清理过 4 张一次性探测截图，合计 173 KB。
// 只统计**交付物**里的引用：`_` 开头的一次性探针不算（之前踩过，探针脚本里
// 提了一次文件名，就把「孤儿图」验成了「被引用」）。
const pngs = fs.readdirSync(path.join(ROOT, 'dist')).filter((f) => f.endsWith('.png'))
const refTexts = []
const collectRef = (abs) => {
  if (path.basename(abs).startsWith('_')) return
  try { refTexts.push(fs.readFileSync(abs, 'utf8')) } catch { /* 读不到跳过 */ }
}
collectRef(path.join(ROOT, 'README.md'))
// README_EN.md 是主 README（中文）的英文版，也是交付物（`files` 里会带出去）。
// 它引的图同样算「被引用」—— 否则英文版写了一句中文版没提的图名,
// 那张图就会被判成孤儿，明明有人在用。
collectRef(path.join(ROOT, 'README_EN.md'))
collectRef(path.join(ROOT, 'package.json'))
for (const dir of ['docs', 'src', 'scripts', 'test']) {
  const abs = path.join(ROOT, dir)
  if (!fs.existsSync(abs)) continue
  for (const e of fs.readdirSync(abs, { withFileTypes: true, recursive: true })) {
    if (e.isFile() && /\.(md|json|js|mjs|yml|html)$/.test(e.name)) collectRef(path.join(e.parentPath || e.path, e.name))
  }
}
const refHay = refTexts.join('\n')
const orphanPngs = pngs.filter((f) => refHay.indexOf(f) < 0)
check(
  orphanPngs.length === 0,
  orphanPngs.length ? 'dist 里这些图全仓零引用（会白占发布包）：' + orphanPngs.join(', ') : 'dist 下 ' + pngs.length + ' 张图都有引用',
)

console.log('\n[10] 子进程拿到的环境：辅助进程最小，用户程序不裁（STANDARD §3.6.4）')
// 这里分两类，别混：
//
//   minimalChildEnv() —— 我们自己的辅助进程（powershell 对话框、reg、ls）。
//                        它们只做一件固定的事，白名单足够。
//
//   userProgramEnv()  —— 用户点开的东西。2026-12-02 的真实事故：nacos/redis/admin
//                        三个 .bat 全部「点了没反应」，双击却能跑。原因是
//                        `nacos.bat → startup.cmd` 第一行就是
//                        `if not exist "%JAVA_HOME%\bin\java.exe" ... EXIT /B 1`，
//                        而最小白名单里没有 JAVA_HOME → 静默 EXIT /B 1。
//                        结论：用户程序的环境**不能靠穷举白名单**，改成
//                        「全量透传 + 按名字挡凭据」。
const spawnSites = [
  ['src/host/picker.js', 2, 'osascript / powershell.exe 两个对话框'],
  ['src/host/openers.js', 2, 'reg / ls 两个本机查询'],
]
for (const [rel, want, what] of spawnSites) {
  const text = readText(rel)
  const got = (text.match(/env:\s*minimalChildEnv\(\)/g) || []).length
  check(
    got === want,
    got === want
      ? rel + ' 的 ' + what + ' 都带了最小环境（' + got + ' 处）'
      : rel + ' 只对 ' + got + '/' + want + ' 处 ' + what + ' 传了最小环境（§3.6.4）',
  )
}
const hostSourceCode = readText('src/host.js')
// 2026-12-10 起环境不再是 `env: userProgramEnv()` 一项，而是
// `env: { ...userProgramEnv(), ...launchEnv }` —— 路径改走环境变量传给
// `cmd /c start`（见 src/host.js 的 launchEnvFor；维护者 polang233 点名要求）。
// 所以这里要守的是「userProgramEnv() 仍是底座，且**只出现一次**」，
// 而不是它是不是唯一一项 —— 后者会让这条门禁在正确代码上永远红。
check(
  (hostSourceCode.match(/env:\s*\{[^}]*userProgramEnv\(\)/g) || []).length === 1,
  'src/host.js 打开用户程序时用的是 userProgramEnv()（不裁用户环境，否则 .bat 静默退出）',
)
check(
  !/env:\s*minimalChildEnv\(\)[^\n]*windowsHide:\s*true/.test(hostSourceCode) &&
    /windowsHide:\s*false/.test(hostSourceCode),
  'runPlan 用 windowsHide:false（否则 cmd/powershell 这类控制台程序起来了但没窗口）',
)
check(
  !fs.existsSync(path.join(ROOT, 'src')) ||
    fs
      .readdirSync(path.join(ROOT, 'src'), { withFileTypes: true, recursive: true })
      .filter((e) => e.isFile() && e.name.endsWith('.js'))
      .every((e) => !/env:\s*process\.env/.test(fs.readFileSync(path.join(e.parentPath || e.path, e.name), 'utf8'))),
  'src 下没有把整个 process.env 原样交给子进程的地方（凭据仍按名字挡掉）',
)

console.log('')
if (failed) {
  console.log('✖ ' + failed + ' 项不通过\n')
  process.exit(1)
}
console.log('✔ 静态契约全部通过。接下来跑 node scripts/test.mjs（逻辑），再跑 node scripts/live-check.mjs（真机）\n')
