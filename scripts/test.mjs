/**
 * 快测运行器 —— 单进程跑完全部单测。
 *
 * 为什么不用 `node --test test/`：内置 runner 会为每个测试文件 spawn 一个子进程
 * 并把 stdio 接成管道，在 DSH 的沙箱/受限环境里会直接 EPERM（实测过），
 * 而且每多一个文件就多一次进程启动 —— 文件一多，反馈就慢到没人愿意跑。
 *
 * 这里改成：在**同一个进程**里依次 import 每个 *.test.js，
 * node:test 会自己收集并在退出时汇总报告。整套 800+ 断言在 0.5s 内跑完，
 * 这才是「改一行立刻知道有没有炸」的节奏。
 *
 * 用法：
 *   node scripts/test.mjs            跑全部
 *   node scripts/test.mjs tree       只跑文件名含 tree 的
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const testDir = path.join(root, 'test')

const filter = process.argv[2] || ''
const files = fs
  .readdirSync(testDir)
  .filter((f) => f.endsWith('.test.js'))
  .filter((f) => !filter || f.includes(filter))
  .sort()

if (!files.length) {
  console.error(`没有匹配的测试文件（filter=${filter || '(无)'}）`)
  process.exit(1)
}

for (const f of files) {
  await import(pathToFileURL(path.join(testDir, f)).href)
}
