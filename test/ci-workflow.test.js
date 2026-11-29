// CI 工作流的门禁：磁盘上的 YAML 必须与步骤清单逐字节一致 + 规范五件事一件不少
//
// 为什么这么写（STANDARD §6.2）：
//   规范要求 CI 跑 typecheck + test + build + `npm pack --dry-run` + `npm audit`，
//   且 `engines.node` 与 CI 的 Node 版本一致。
//
//   问题是「CI 在远端跑」这件事在本机无法验证，所以最容易发生的坏法是：
//   1) 有人把 workflow 里某一步删了（本地永远绿色）
//   2) Node 版本改成 26，而 engines.node 还是 >=20（本地永远绿色）
//   3) 有人手改 YAML 加了一步，但没有同步到「本地复跑」的清单（两边从此不一样）
//
//   三条的共同点是「没有任何东西会红」。所以这里的判据不是「文件存在」，
//   而是三件事：
//   - 磁盘 YAML == renderWorkflow(CI_STEPS) 逐字节（漂移就红）
//   - 渲染结果里五件规范要求的事各自有对应命令（删一步就红）
//   - CI_NODE_VERSION 被 engines.node 覆盖（版本对不上就红）
//
// 另有一条「本地复跑器」的判据：`scripts/ci.mjs --list` 打出来的命令，
// 必须与 workflow 的 run 行一一对应 —— 否则「本地按 CI 跑通了」是假的。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  CI_STEPS,
  CI_NODE_VERSION,
  renderWorkflow,
  readWorkflowFile,
  workflowPath,
  rangeAllowsMajor,
} from '../scripts/ci-steps.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const SCRIPTS = path.join(ROOT, 'scripts')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const have = readWorkflowFile(ROOT)
const want = renderWorkflow()

test('磁盘上的 workflow 与步骤清单逐字节一致', () => {
  assert.ok(have !== null, 'workflow 文件不存在：' + workflowPath())
  assert.equal(have, want, '内容不同（跑 npm run ci:sync）')
  assert.ok(want.includes('这个文件是生成的'), '文件头必须写明「不要手改」')
  assert.ok(want.includes('真相在 scripts/ci-steps.mjs'), '文件头必须指向真相所在')
})

test('规范 §6.2 的五件事，渲染结果里各自有命令', () => {
  // 判据是命令文本而不只是 name：name 是给人看的，删掉一步时更容易
  // 顺手改个名字蒙过去。
  const runs = CI_STEPS.filter((s) => s.run).map((s) => s.run).join('\n')
  assert.match(runs, /npm run typecheck/, '缺 typecheck')
  assert.match(runs, /npm run build/, '缺 build')
  assert.match(runs, /npm run test/, '缺 test')
  assert.match(runs, /npm pack --dry-run/, '缺 npm pack --dry-run')
  assert.match(runs, /npm audit/, '缺 npm audit')

  // 反向：这五条必须都在 workflow 的 YAML 正文里，而不只是 JS 数组里
  for (const [label, re] of [
    ['typecheck', /npm run typecheck/],
    ['build', /npm run build/],
    ['test', /npm run test/],
    ['pack', /npm pack --dry-run/],
    ['audit', /npm audit/],
  ]) {
    assert.match(want, re, 'workflow 正文里没有 ' + label + ' 这一步')
  }

  assert.match(runs, /npm ci/, '装依赖必须走 npm ci（不是 npm install）')
})

test('Node 版本：CI 钉死的大版本必须被 engines.node 覆盖', () => {
  const range = pkg.engines && pkg.engines.node
  assert.equal(typeof range, 'string', '没有声明 engines.node')
  assert.ok(rangeAllowsMajor(range, CI_NODE_VERSION),
    'engines.node（' + range + '）不覆盖 CI 的 Node ' + CI_NODE_VERSION)
  assert.match(want, /node-version/, 'workflow 里没有 node-version')
  assert.ok(want.includes(CI_NODE_VERSION), 'workflow 里的 Node 版本不是 ' + CI_NODE_VERSION)

  // 判据灵敏度：不允许「恒真」
  assert.equal(rangeAllowsMajor('^20.0.0', '24'), false, '^20 不该覆盖 24')
  assert.equal(rangeAllowsMajor('>=20', '24'), true, '>=20 应覆盖 24')
  assert.equal(rangeAllowsMajor('^22.19.0 || >=24.0.0', '24'), true, '双段范围应能读懂')
  assert.equal(rangeAllowsMajor('', '24'), false, '空范围应为否')
})

test('本地复跑器的命令与 workflow 一一对应', () => {
  const out = execFileSync(process.execPath, [path.join(SCRIPTS, 'ci.mjs'), '--list'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  const listed = out.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('==='))
  const cmds = listed.filter((s) => s.startsWith('npm ') || s.startsWith('node '))
  assert.ok(cmds.length > 0, '本地复跑器没列出任何命令')

  // `npm ci` 默认不跑（联网 + 几十秒），所以比对时把它**显式排除**，
  // 而不是「少一条就算了」—— 显式排除的那一条如果哪天也没了，下面那条
  // 「本地清单只少了 npm ci 那一步」会红。
  const wfRuns = CI_STEPS.filter((s) => s.run).map((s) => s.run)
  const expectLocal = wfRuns.filter((c) => c !== 'npm ci')
  const missing = expectLocal.filter((c) => !cmds.includes(c))
  assert.deepEqual(missing, [], 'workflow 里有、本地复跑器里没有：' + missing.join(' / '))

  assert.equal(cmds.length, wfRuns.length - 1, '本地清单只该少 npm ci 那一步')
  assert.ok(!out.includes('npm ci'), '默认不该跑 npm ci（要用 --with-install）')
})

test('脚本接线', () => {
  assert.equal(pkg.scripts['test:ci'], 'node scripts/test.mjs', 'test:ci 必须指向 test.mjs')
  assert.equal(pkg.scripts['ci:sync'], 'node scripts/ci-sync.mjs')
  assert.equal(pkg.scripts['ci:check'], 'node scripts/ci-sync.mjs --check')
  assert.equal(pkg.scripts.ci, 'node scripts/ci.mjs')

  // --check 真实跑一次：CI 里就靠它守漂移
  let code = 0
  try {
    execFileSync(process.execPath, [path.join(SCRIPTS, 'ci-sync.mjs'), '--check'], {
      cwd: ROOT,
      stdio: 'pipe',
    })
  } catch (e) {
    code = e.status === undefined ? 1 : e.status
  }
  assert.equal(code, 0, 'node scripts/ci-sync.mjs --check 退出码不是 0')
})

test('文件本身没被忽略、lockfile 可用于 npm ci', () => {
  const gi = (() => {
    try {
      return fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8')
    } catch {
      return ''
    }
  })()
  assert.ok(!/^\.github\/?$/m.test(gi), '.gitignore 忽略了 .github/')
  assert.ok(!/package-lock\.json/.test(gi), '.gitignore 忽略了 package-lock.json（npm ci 靠它）')
  const lockPath = path.join(ROOT, 'package-lock.json')
  assert.ok(fs.existsSync(lockPath), 'package-lock.json 不存在')
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
  assert.ok(lock.lockfileVersion >= 2, 'lockfileVersion 不可被 npm ci 使用：' + lock.lockfileVersion)
})
