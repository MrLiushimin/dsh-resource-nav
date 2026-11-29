// 把 scripts/ci-steps.mjs 的步骤清单渲染成 .github/workflows/verify.yml
//
// 用法：
//   node scripts/ci-sync.mjs           # 写文件（内容没变就不动磁盘）
//   node scripts/ci-sync.mjs --check   # 只比对，不一致就 exit 1（CI / 门禁里用）
//   node scripts/ci-sync.mjs --print   # 打到 stdout，不写
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderWorkflow, workflowPath, readWorkflowFile } from './ci-steps.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const check = argv.includes('--check')
const print = argv.includes('--print')

const rel = workflowPath()
const want = renderWorkflow()

if (print) {
  process.stdout.write(want)
  process.exit(0)
}

const have = readWorkflowFile(ROOT)

if (check) {
  if (have === want) {
    console.log('CI 工作流与步骤清单一致：' + rel)
    process.exit(0)
  }
  console.error('CI 工作流与步骤清单不一致：' + rel)
  console.error(have === null ? '  （文件不存在）' : '  （内容不同，跑 node scripts/ci-sync.mjs 重写）')
  process.exit(1)
}

if (have === want) {
  console.log('没有变化：' + rel)
  process.exit(0)
}

const abs = path.join(ROOT, rel)
fs.mkdirSync(path.dirname(abs), { recursive: true })
fs.writeFileSync(abs, want)
console.log((have === null ? '已生成：' : '已更新：') + rel + '（' + want.split('\n').length + ' 行）')
