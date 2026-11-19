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
  'core/query.js',
  'core/store.js',
  'core/openplan.js',
  'core/ids.js',
  'core/transfer.js',
  'core/bookmarks.js',
  'host/openers.js',
  'host/picker.js',
  'host/store-file.js',
  'host/self-guard.js',
  'host.js', // 入口放最后：它用到上面所有符号
]

const problems = []

// ── 1. 读、剥 import/export、收集内置依赖 ───────────────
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
