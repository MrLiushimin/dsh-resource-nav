// 连跑多次冒烟，抓住随机失败 —— 这一步是为了证明「上次那 2 项不通过」不是常态。
//
// 项目纪律：随机失败的测试要么修掉要么删掉，不能重跑到绿就算过。
// 所以先把它复现出来，看清是哪一项、为什么。
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const script = process.argv[2] || 'smoke-ui.mjs'
const times = Number(process.argv[3] || 4)

let fails = 0
for (let i = 1; i <= times; i += 1) {
  let out = ''
  try {
    out = execFileSync(process.execPath, [path.join(root, 'scripts', script)], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 180000,
    })
  } catch (e) {
    out = String((e.stdout || '') + (e.stderr || ''))
  }
  // ✖ 行是带缩进的（check 里 console.log('  ✖ ' + ...)），
  // 之前用 trim().startsWith('✖') 过滤，结果失败时打印出空的「FAIL → 」，
  // 等于把最有用的信息丢掉了。这里改成只要这行里出现 ✖ 就收。
  const bad = out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('✖') || l.startsWith('✖'))
  const ok = /全通/.test(out)
  if (!ok) fails += 1
  console.log('run ' + i + ' : ' + (ok ? 'PASS' : 'FAIL → ' + (bad.join(' | ') || '(没抓到 ✖ 行)')))
}
console.log('\n' + (fails === 0 ? '✔ ' + times + ' 次全通，没有随机失败' : '✖ ' + fails + '/' + times + ' 次失败'))
process.exit(fails === 0 ? 0 : 1)
