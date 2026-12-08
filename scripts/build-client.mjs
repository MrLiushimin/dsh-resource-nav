/**
 * 构建：dist/client.src.js → dist/client.js
 *
 * 做四件事，都很便宜（~30ms）：
 *   1) 注入英文字典（src/core/dict.js 的 DICT_EN）——这个 bundle 没有模块系统
 *   2) 语法检查（new Function 能编译 = DSH 的加载器能编译）
 *   3) 契约检查（必须出现 __ModuleLoader__.load / slots.register / 相对 API 前缀）
 *   4) 剥掉注释写出去（体积小一点，也避免注释里的括号干扰前缀探测）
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

const srcText = fs.readFileSync(srcFile, 'utf8')
const problems = []

/**
 * 从 src/core/dict.js 里抠出 DICT_EN 那一层字面量。
 *
 * 为什么手写解析而不是 import：dict.js 里是给宿主用的 ESM 常量，
 * 客户端拿不到模块系统；而重新编译一份字典就是「两份真相」，
 * 一定会有人只改一份。所以这里只认一种形状：'中文' : 'English',
 */
function readDictEn() {
  const dict = fs.readFileSync(path.join(root, 'src', 'core', 'dict.js'), 'utf8')
  const open = dict.indexOf('export const DICT_EN = {')
  if (open < 0) throw new Error('src/core/dict.js 里找不到 export const DICT_EN')
  const close = dict.indexOf('\n}', open)
  if (close < 0) throw new Error('src/core/dict.js 的 DICT_EN 没有收尾')
  const body = dict.slice(open, close)
  const re = /\n\s*'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'\s*,/g
  const obj = {}
  let m
  while ((m = re.exec(body))) obj[m[1].replace(/\\'/g, "'")] = m[2].replace(/\\'/g, "'")
  const n = Object.keys(obj).length
  if (n < 50) throw new Error(`DICT_EN 只解析出 ${n} 条，格式可能变了（要求一行 '原文': 'English',）`)
  return obj
}

let dictEn = {}
try {
  dictEn = readDictEn()
} catch (e) {
  problems.push(e.message)
}

const dictJson = JSON.stringify(dictEn).replace(/</g, '\\u003c')

if (srcText.indexOf('__DICT_EN__') === -1) {
  problems.push('client.src.js 里没有 __DICT_EN__ 占位，字典注不进去')
}
// 用函数替换：字典里可能出现 $& 这类 replace 的魔法字符
const source = srcText.replace('__DICT_EN__', () => dictJson)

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

// 4) 界面文案漏翻：源码里 T('…') 用到的每个字面量都得在字典里。
//
// 为什么要在构建时拦：漏一条的表现**不是报错**，而是英文界面里那一块静静留着中文
// （本轮就漏了「全选分组」「全要」「全不要」这一整组）。字典里查不到会原样回中文，
// 所以线上看是「翻译没做完」，本地跑测试全绿 —— 只有逐屏幕点一遍才能发现。
// 这条断言把「点一遍」变成「构建一次」。拼接用的碎片（`T('把这 ' + n)`）也要求登记，
// 因为它们同样是屏幕上看得见的字。
const tKeys = new Set()
for (const m of srcText.matchAll(/\bT\('((?:[^'\\]|\\.)*)'/g)) tKeys.add(m[1].replace(/\\'/g, "'"))
const missingKeys = [...tKeys].filter((k) => !Object.prototype.hasOwnProperty.call(dictEn, k))
if (missingKeys.length) {
  problems.push(
    `界面文案有 ${missingKeys.length} 条在字典里查不到（英文界面会留着中文）：\n` +
      missingKeys.map((k) => `       ${JSON.stringify(k)}`).join('\n'),
  )
}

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
const n = Object.keys(dictEn).length
console.log(`✔ dist/client.js  ${kb} KB  （源 ${(Buffer.byteLength(srcText) / 1024).toFixed(1)} KB，英文词条 ${n} 条）`)
