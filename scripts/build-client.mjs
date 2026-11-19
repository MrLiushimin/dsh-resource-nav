/**
 * 构建：dist/client.src.js → dist/client.js
 *
 * 做三件事，都很便宜（~30ms）：
 *   1) 语法检查（new Function 能编译 = DSH 的加载器能编译）
 *   2) 契约检查（必须出现 __ModuleLoader__.load / slots.register / 相对 API 前缀）
 *   3) 剥掉注释写出去（体积小一点，也避免注释里的括号干扰前缀探测）
 *
 * 刻意不做：不做打包、不做压缩、不引入 esbuild/rollup。
 * 这个插件的客户端就一个文件，打包器带来的唯一收益是「多一个必须维护的构建链」。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const srcFile = path.join(root, 'dist', 'client.src.js')
const outFile = path.join(root, 'dist', 'client.js')

const source = fs.readFileSync(srcFile, 'utf8')

const problems = []

// 1) 语法
try {
  // 和 DSH 加载器用的是同一种方式；编译得过就说明没有语法错误
  new Function(source)
} catch (e) {
  problems.push(`语法错误：${e.message}`)
}

// 2) 契约
const contract = [
  ['__ModuleLoader__.load', '必须通过 window.__ModuleLoader__.load 注册 bundle'],
  ["slots.register({ name: 'main'", '必须注册 main slot'],
  ["name: 'sidebar.panellist'", '必须注册侧栏入口'],
  ["var API = 'resource-nav/'", '相对前缀必须是 resource-nav/（集合靠这个探测）'],
]
for (const [needle, why] of contract) {
  if (!source.includes(needle)) problems.push(`缺少 ${needle} —— ${why}`)
}

// 3) 反例：绝对路径请求会在集合里 404
const absFetch = source.match(/fetch\(\s*['"]\/(?!\/)/g)
if (absFetch) problems.push(`发现 ${absFetch.length} 处 fetch('/...') 绝对路径，集合里会 404`)

if (problems.length) {
  console.error('构建失败：')
  for (const p of problems) console.error('  ✖ ' + p)
  process.exit(1)
}

// 只去掉块注释和行首注释，不动字符串里的 //（这个文件里没有 URL 字面量，安全）
const stripped = source
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map((line) => (line.trim().startsWith('//') ? '' : line))
  .join('\n')
  .replace(/\n{3,}/g, '\n\n')
  .trim()

fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, stripped + '\n', 'utf8')

const kb = (Buffer.byteLength(stripped) / 1024).toFixed(1)
console.log(`✔ dist/client.js  ${kb} KB  （源 ${(Buffer.byteLength(source) / 1024).toFixed(1)} KB）`)
