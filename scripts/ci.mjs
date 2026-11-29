// 在本地按 CI 的顺序真跑一遍（scripts/ci-steps.mjs 的同一份清单）
//
// 为什么要有它：`.github/workflows/verify.yml` 在本机永远不会被执行，
// 而「一份永远不执行的配置」和「没有配置」在可靠性上是一样的 —— 谁也不知道
// 里面那条 `npm run test:ci` 是不是指向一个不存在的脚本，也不知道
// `npm run verify` 在干净的 runner 上会不会直接 exit 1。
//
// 用法：
//   node scripts/ci.mjs                 # 除 npm ci 之外的每一步都跑
//   node scripts/ci.mjs --with-install  # 连 npm ci 也跑
//   node scripts/ci.mjs --list          # 只打印会跑什么
//   node scripts/ci.mjs --only=verify   # 只跑名字里含 verify 的那几步
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { CI_STEPS } from './ci-steps.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const withInstall = argv.includes('--with-install')
const list = argv.includes('--list')
const onlyArg = argv.find((a) => a.startsWith('--only='))
const only = onlyArg ? onlyArg.slice('--only='.length) : ''

/** Windows 上 npm 只有 npm.cmd，`spawnSync('npm', …)` 会 ENOENT。 */
function shellFor(cmd) {
  if (process.platform === 'win32') return ['cmd.exe', ['/d', '/s', '/c', cmd]]
  return ['sh', ['-c', cmd]]
}

const steps = CI_STEPS.filter((s) => s.run)
  .filter((s) => withInstall || s.run !== 'npm ci')
  .filter((s) => !only || s.name.indexOf(only) >= 0)

if (list) {
  for (const s of steps) console.log(s.name + '\n    ' + s.run)
  process.exit(0)
}

let failed = 0
const t0 = Date.now()
for (const s of steps) {
  const started = Date.now()
  process.stdout.write('\n=== ' + s.name + '\n    ' + s.run + '\n')
  const [file, args] = shellFor(s.run)
  const r = spawnSync(file, args, { cwd: ROOT, stdio: 'inherit' })
  const ms = Date.now() - started
  if (r.status === 0) {
    console.log('--- ok (' + Math.round(ms / 100) / 10 + 's)')
  } else {
    failed += 1
    console.log('--- 失败 exit=' + r.status + ' (' + Math.round(ms / 100) / 10 + 's)')
  }
}

const total = Math.round((Date.now() - t0) / 100) / 10
console.log('')
console.log('CI 本地复跑：' + (steps.length - failed) + ' 步成功 / ' + failed + ' 步失败（' + total + 's）')
process.exit(failed ? 1 : 0)
