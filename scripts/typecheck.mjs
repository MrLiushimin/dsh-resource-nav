// 语法自检：把源码与构建产物过一遍 `node --check`。
//
// 为什么需要这个脚本（而不是在 package.json 里挂一个空的 typecheck）：
//
//   `npx dsh-plugin-standard` 的 §6.1 要求 package.json 里有一个类型/语法门禁
//   脚本。本项目是纯 JS、没有 tsconfig，写 `"typecheck": "tsc --noEmit"` 只会在
//   第一次运行时报「找不到 tsc」—— 一个必然失败的门禁比没有门禁更糟，因为
//   人会开始忽略它报的所有东西。
//
//   而「改完没跑 --check 就提交」在本项目真实发生过：`edit` 工具把两行合并成
//   一行、或 PowerShell 的 -replace 把中文注释写成 GBK，都会留下
//   `SyntaxError`。这个脚本是那种错误最便宜的拦截点。
//
// 用法：node scripts/typecheck.mjs

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = new Set(['node_modules', '.git', 'backups'])

function walk(dir, out) {
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    if (skip.has(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(m?js)$/.test(e.name)) out.push(p)
  }
  return out
}

const files = []
for (const r of ['src', 'dist']) walk(path.join(root, r), files)

let pass = 0
let fail = 0
for (const f of files) {
  const rel = path.relative(root, f)
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' })
    pass++
  } catch (e) {
    fail++
    const msg = String((e.stderr && e.stderr.toString()) || e.message).split('\n').slice(0, 4).join('\n')
    console.log('✗ ' + rel + '\n' + msg)
  }
}

console.log('\n通过 ' + pass + '，失败 ' + fail)
console.log('检查了 ' + files.length + ' 个文件（src/ + dist/）')
process.exit(fail === 0 ? 0 : 1)
