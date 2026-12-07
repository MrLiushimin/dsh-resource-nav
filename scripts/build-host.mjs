/**
 * 把 src/ 下的 host 侧模块打成一个单文件 dist/host.js。
 *
 * 为什么必须这么做（踩过三次，代价都是「改了代码、真机没生效」）：
 *
 *   Node 的 ESM 模块图一旦加载就固定下来。集合的 host-runner 只给**入口
 *   文件**加 `?wbhub=<指纹>` 做 cache-bust，入口静态 import 进来的子模块
 *   没有指纹，于是沿用的还是进程里缓存的旧版本。表现是改完
 *   `src/core/openplan.js` 重新 refresh-copy + restart-host 之后，真机仍然
 *   跑旧代码，严重时会像这次一样——入口引用了子模块里的新导出
 *   `buildRevealPlan`，缓存里的旧模块没有它，直接加载失败：
 *
 *     The requested module './core/openplan.js' does not provide an
 *     export named 'buildRevealPlan'
 *
 *   重启 DSH 进程当然能解决，但那是用户的操作成本，而且独立插件根本不走
 *   集合那套 cache-bust，问题更隐蔽。
 *
 *   打成单文件之后，指纹挂在唯一那个文件上，改任何一行都必然生效。
 *
 * 客户端早就是这个原则（dist/client.src.js 手写、不打包也不拆模块），
 * 这里让 host 侧对齐。
 *
 * 已知约束（脚本会断言）：
 *   · 各模块顶层标识符不能重名 —— 合到一个作用域里会撞。
 *   · 内联顺序必须满足依赖（被依赖的在前）。
 *   · `import.meta.url` 在产物里指向 dist/host.js，`path.dirname` 两层
 *     正好还是插件根目录，所以 src/host.js 里那行算根目录的代码不用改。
 */

import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const SRC = path.join(root, 'src')
const OUT = path.join(root, 'dist', 'host.js')

// 内联顺序 = 依赖顺序。被依赖的必须在前。
const ORDER = [
  'core/tree.js',
  // 字典必须排在 i18n 之前（i18n 从这里取英文表），并且它自己零依赖
  'core/dict.js',
  'core/i18n.js',
  // 默认分组的名字是 { zh, en } 两份，和语言设置相关的都在这里
  'core/presets.js',
  'core/query.js',
  'core/store.js',
  'core/openplan.js',
  'core/ids.js',
  'core/transfer.js',
  'core/bookmarks.js',
  // 浏览器书签的两条路：纯函数在这（解析 Chrome 的 Bookmarks JSON、生成 Netscape
  // HTML），碰 fs 的找 profile 那半在 host/browser-bookmarks.js。它 import
  // bookmarks.js 的 isImportableUrl，所以必须排在 bookmarks.js 后面。
  'core/browsers.js',
  // 必须排在 openers / picker / host.js 之前：它们三个都 import 它
  'host/spawn-env.js',
  'host/openers.js',
  'host/picker.js',
  'host/store-file.js',
  // 图片落盘/读取。host.js 的 asset 路由要用它，属于纯 IO 模块，没有别的依赖
  'host/assets.js',
  // 找浏览器 profile、读它的 Bookmarks。依赖 core/browsers.js 与核心 IO。
  'host/browser-bookmarks.js',
  // 依赖 store-file 的 writeTextAtomic（轮转要整份原子重写），必须排在它后面
  'host/audit-log.js',
  'host/self-guard.js',
  'host.js', // 入口放最后：它用到上面所有符号
]

const problems = []

// ── 1. 读、剥 import/export、收集内置依赖 ───────────────
const ENTRY = 'host.js' // 入口模块：它的具名导出要原样出现在产物上
const exportedNames = [] // 入口的具名导出名单，最后补 `export { … }`
const chunks = []
const builtins = new Map() // 模块名 -> { defs: Set, names: Set }

for (const rel of ORDER) {
  const file = path.join(SRC, rel)
  if (!fs.existsSync(file)) {
    problems.push('缺文件：src/' + rel)
    continue
  }
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  const body = []

  for (const line of lines) {
    // 上一行的 import 已经吃掉，这里逐行处理足够 —— 本项目没有跨行 import
    const nodeImport = /^import\s+(?:(\w+)|\{([^}]*)\})\s+from\s+'(node:[^']+)'$/.exec(line.trim())
    if (nodeImport) {
      const [, def, named, spec] = nodeImport
      // 按「模块 → 符号集合」收集，不能按整条语句去重：
      // host.js 和 host/picker.js 都 `import { execFile } from 'node:child_process'`，
      // 语句完全相同但都拼进去，产物里就有两行同名声明（SyntaxError: Identifier 'execFile' has already been declared）。
      let slot = builtins.get(spec)
      if (!slot) { slot = { defs: new Set(), names: new Set() }; builtins.set(spec, slot) }
      if (def) slot.defs.add(def)
      if (named) for (const n of named.split(',')) { const s = n.trim(); if (s) slot.names.add(s) }
      continue
    }

    // 相对 import 一律剥掉：所有符号已经在上面的 chunk 里
    if (/^import\s/.test(line.trim()) && /from\s+'\.\.?\//.test(line)) continue

    // export 前缀剥掉（`export default` 单独处理）
    if (/^export\s+default\s/.test(line)) {
      body.push(line.replace(/^export\s+default\s/, 'const __default__ = '))
      continue
    }
    // 具名导出：入口的**原样保留**，中间模块的剥掉。
    //
    // 只对入口（src/host.js）保留 —— 产物就是这个入口模块本身，Cordis 从
    // 它身上读 `name`（插件名）、`inject` 之类的具名约定。中间模块的具名
    // 导出是内部符号，保留会把私有名字漏成公开 API，还可能和入口撞名。
    //
    // 为什么不采用「入口也剥掉，末尾统一 export { name, ROUTE, … }」：
    // 那样产物在语义上完全正确（ESM 里两者等价），但官方校验器 2.1.7 是用
    // 字面正则 `/export\s+const\s+name\s*=\s*['"]([^'"]+)['"]/` 去 `pkg.main`
    // 里找的（见 dsh-plugin-standard@2.2.1 的 extractExportName）。用汇总
    // 导出它一条都匹配不上，只给一句
    //   INFO [2.1.7] 未找到 export const name（仅 client 或非标准形态时忽略）
    // 那句「可能只是 client 形态」会把真问题盖住 —— 这个插件确实是 host 插件。
    // 保留内联 `export const name = '…'` 既是最自然的写法，也让校验器看得见。
    //
    // 事故背景（这条曾经真的坏过）：早先的版本剥掉前缀之后**从头到尾没补回来**，
    // dist/host.js 里只剩一条 `export default`，于是 `import { name }` 拿到
    // undefined，而语法检查、真机冒烟、界面验证全都发现不了 —— 产物能跑、
    // 功能正常，只是少了一个名字。现在第 5 节会拿清单去对产物。
    const named = /^export\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/.exec(line.trim())
    if (named && ENTRY === rel) {
      exportedNames.push(named[1])
      body.push(line) // 入口的 export 前缀保留，产物里就是字面量形态
      continue
    }
    body.push(line.replace(/^export\s+(?=(?:async\s+)?(?:const|let|var|function|class)\s)/, ''))
  }

  chunks.push({
    rel,
    code: body.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
  })
}

// ── 2. 顶层标识符撞名检查 ──────────────────────────────
const decl = /^(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm
const owner = new Map()
for (const c of chunks) {
  for (const m of c.code.matchAll(decl)) {
    const n = m[1]
    if (owner.has(n)) problems.push(`顶层重名 ${n}：src/${owner.get(n)} 与 src/${c.rel}`)
    else owner.set(n, c.rel)
  }
}

// ── 3. 拼装 ────────────────────────────────────────────
const nl = '\n'
let parts = []
parts.push('/**')
parts.push(' * dsh-resource-nav —— host 侧单文件产物。')
parts.push(' *')
parts.push(' * 这个文件是构建出来的，**不要手改**：改 src/ 下的模块，然后跑')
parts.push(' * `node scripts/build-host.mjs`。')
parts.push(' *')
parts.push(' * 为什么合成一个文件而不拆模块：见 scripts/build-host.mjs 顶部注释')
parts.push(' *（ESM 子模块缓存会让「改了代码真机不生效」，代价已经付过三次）。')
parts.push(' */')
parts.push('')
// 每个 node: 模块合成一行 import（default 与具名可以并存）
const builtinLines = []
for (const [spec, slot] of builtins) {
  const bits = []
  if (slot.defs.size) bits.push([...slot.defs].join(', '))
  if (slot.names.size) bits.push('{ ' + [...slot.names].sort().join(', ') + ' }')
  builtinLines.push(bits.length
    ? `import ${bits.join(', ')} from '${spec}'`
    : `import '${spec}'`)
}
parts.push(builtinLines.join(nl))
parts.push('')

for (const c of chunks) {
  parts.push('// ─── src/' + c.rel + ' ' + '─'.repeat(Math.max(4, 56 - c.rel.length)))
  parts.push(c.code)
  parts.push('')
}

// 入口的默认导出：内联时被改成了 __default__，这里导出回去
parts.push('export default __default__')
parts.push('')

// 具名导出不用在这里补：入口模块那几行 `export const name = …` 原样保留了
// （见上面第 1 节的说明）。这里曾经写过一段 `export { name, ROUTE, … }`
// 汇总导出 —— 语义等价，但校验器 2.1.7 的字面正则匹配不上；而且和保留前缀
// 的写法并存会撞成 duplicate export。两件事都说明：别为了「好看」去改写
// 用户能直接读懂的形态。

const out = parts.join(nl)

// ── 4. 语法自检 ─────────────────────────────────────────
//
// 不能用 `new Function(...)`：产物里有 `import.meta.url`，而 import.meta
// 只在真正的模块里合法，new Function 造的是脚本作用域，会报
// 「Cannot use 'import.meta' outside a module」——是自检手段不对，不是产物错。
// 改成写个临时 .mjs 让 node 自己 parse 一遍（node --check 对 .mjs 走 ESM）。
const tmpFile = path.join(root, 'dist', '.host-check.mjs')
fs.mkdirSync(path.dirname(tmpFile), { recursive: true })
fs.writeFileSync(tmpFile, out, 'utf8')
try {
  execFileSync(process.execPath, ['--check', tmpFile], { stdio: 'pipe' })
} catch (e) {
  const msg = String((e.stderr && e.stderr.toString()) || e.message || '')
  problems.push('语法检查没过：' + msg.split('\n').slice(0, 6).join(' '))
} finally {
  try { fs.unlinkSync(tmpFile) } catch { /* 删不掉不影响交付 */ }
}

// ── 5. 具名导出自检 ─────────────────────────────────────
//
// 这条断言保证「保留入口 export 前缀」那段逻辑不会悄悄失效 —— 它验的是
// 产物，不是脚本：把 src/host.js 里每一个具名导出都拿去问产物
// 「你有没有导出它」，一个都不能少。
//
// 为什么值得单占一节：这条 bug 的形态是「产物完全能跑、功能也对，只是
// 少了一个名字」，所以语法检查、真机冒烟、界面验证全都发现不了它。
// 只有拿清单去对产物才看得见。
//
// 两种形态都认（内联声明 + 汇总导出）：产物现在用内联声明，但哪天有人
// 改成汇总导出，这条检查不该跟着失灵 —— 判据要验「导出了没有」，不是
// 「用了哪种写法」。
const entrySrc = fs.readFileSync(path.join(SRC, ENTRY), 'utf8')
const wantNames = [...entrySrc.matchAll(/^export\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1])
const haveNames = new Set()
for (const m of out.matchAll(/^export\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm)) haveNames.add(m[1])
for (const block of out.matchAll(/^export\s*\{([^}]*)\}/gm)) {
  for (const s of block[1].split(',')) {
    const n = s.trim().split(/\s+as\s+/).pop()
    if (n) haveNames.add(n)
  }
}
for (const n of wantNames) {
  if (!haveNames.has(n)) problems.push(`产物少了具名导出 ${n}（src/${ENTRY} 有，dist/host.js 没有）`)
}

if (problems.length) {
  console.error('✖ 构建失败：')
  for (const p of problems) console.error('  · ' + p)
  process.exit(1)
}

fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, out, 'utf8')

const kb = (s) => (Buffer.byteLength(s, 'utf8') / 1024).toFixed(1) + ' KB'
const srcTotal = chunks.reduce((n, c) => n + c.code.length, 0)
console.log('✔ dist/host.js  ' + kb(out) + '  （' + chunks.length + ' 个模块，源码合计 ' + (srcTotal / 1024).toFixed(1) + ' KB）')
console.log('  内联顺序：' + ORDER.join(' → '))
console.log('  导出：default + ' + [...haveNames].join(', '))
