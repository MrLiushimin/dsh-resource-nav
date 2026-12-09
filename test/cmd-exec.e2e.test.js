/**
 * 命令类型真执行（端到端）。
 *
 * 为什么光测「计划拼得对不对」不够：本轮就是这样一个真 bug ——
 * agent 拼出来的 argv 完全正确（`['/c', 'git commit -m "msg"']`），
 * 但 Node 在 Windows 上会给每个参数再加一层命令行转义，双引号变成 `\"`，
 * cmd.exe 不认，于是执行报「文件名、目录名或卷标语法不正确」。
 * 计划层断言全绿，用户点下去还是坏。
 *
 * 所以这个文件只做一件事：**真的把命令跑起来，看结果**。
 * 判据一律落在「文件写出了预期内容」这种外部可观察的事实上，不看 stdout
 * （cmd.exe 的 stdout 是 GBK，用 UTF-8 读中文必然乱码 —— 那是测试自己坏）。
 *
 * ⚠️ spawn 选项**必须 import 真货** `spawnOptionsFor`，不能在这里抄一份：
 * 第一版就是抄的，结果变异检查发现 `runPlan` 那行改坏了也没人发现
 * （测试跑的自己那份副本，跟产品代码已经脱钩了）。
 *
 * 只在 Windows 上跑：cmd / PowerShell 的引号规则是 Windows 特有的，
 * 非 Windows 上 `windowsVerbatimArguments` 根本不存在。
 *
 * ⚠️ 这里一律用 `cmd /c` 而**不能用 `/k`**：`/k` 起完 shell 不退出，
 * 管道把手柄留给子进程，node 进程就永远不结束（实测跑满 180 秒被当成挂起）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildOpenPlan } from '../src/core/openplan.js'
import { spawnOptionsFor } from '../src/host.js'

const isWin = process.platform === 'win32'

/**
 * 跑一个计划，返回 { ok, error, stdout }。
 *
 * 选项走产品代码那条路（spawnOptionsFor），只把 detached/stdio 换掉：
 * runPlan 是 detached + unref 的（为了不让宿主拖着不退），拿不到 stdout、
 * 也等不到退出，没法做判据。env / cwd / windowsVerbatimArguments 原样保留
 * —— 这三个正是要验的东西。
 */
function execPlan(plan, waitMs = 10_000) {
  return new Promise((resolve) => {
    if (!plan.ok) return resolve({ ok: false, error: plan.error, stdout: '' })
    const opts = { ...spawnOptionsFor(plan), detached: false, stdio: 'pipe' }
    let stdout = ''
    let child = null
    let settled = false
    let timer = null
    const fin = (v) => {
      if (settled) return
      settled = true
      // 超时/出错都要把子进程收掉，否则它握着管道、node 进程退不出去
      try { child?.kill() } catch {}
      // 定时器也要清：不清的话整套测试跑完，进程还要干等 10 秒才退
      // （单个用例只要 40ms，总时长却报 10.2s —— 就是这些残留定时器）
      if (timer) clearTimeout(timer)
      resolve(v)
    }
    try {
      child = execFile(plan.file, plan.args, opts, (err) => fin({ ok: !err, error: err?.message, stdout }))
      child.stdout?.on('data', (d) => { stdout += d })
      child.stderr?.on('data', (d) => { stdout += d })
      timer = setTimeout(() => fin({ ok: false, error: 'TIMEOUT', stdout }), waitMs)
    } catch (e) {
      fin({ ok: false, error: e.message, stdout: '' })
    }
  })
}

function tmpDir(tag) {
  // 目录名里带空格：这正是「不加 verbatim / 加错引号」会暴露出来的场景
  const d = path.join(os.tmpdir(), 'rn-' + tag + '-' + Date.now() + '-' + Math.random().toString(16).slice(2, 8))
  fs.mkdirSync(d, { recursive: true })
  return d
}

const CMD = 'C:\\WINDOWS\\System32\\cmd.exe'

test('★ 命令里的双引号能原样到达 cmd（带空格路径重定向）', { skip: !isWin }, async () => {
  const dir = tmpDir('q1')
  const target = path.join(dir, 'a b c.txt')
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'cmd',
    target: `echo hello-world > "${target}"`,
    opener: { label: '命令提示符', cmd: CMD, args: [] },
  })
  assert.equal(plan.verbatim, true)
  const r = await execPlan(plan)
  assert.equal(r.ok, true, '命令应当执行成功，实际: ' + String(r.error).split('\n')[0])
  assert.equal(fs.readFileSync(target, 'utf8').trim(), 'hello-world', '引号必须原样到达 cmd，否则重定向会失败')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('★ 不指定 shell（默认 cmd）时同样吃引号', { skip: !isWin }, async () => {
  const dir = tmpDir('q2')
  const target = path.join(dir, 'd e f.txt')
  const plan = buildOpenPlan({ platform: 'win32', type: 'cmd', target: `echo ok2 > "${target}"` })
  assert.equal(plan.file, 'cmd.exe')
  assert.equal(plan.verbatim, true)
  const r = await execPlan(plan)
  assert.equal(r.ok, true, String(r.error).split('\n')[0])
  assert.equal(fs.readFileSync(target, 'utf8').trim(), 'ok2')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('★ 引号里的空格不被拆成多个参数', { skip: !isWin }, async () => {
  const dir = tmpDir('q3')
  const target = path.join(dir, 'one two three.txt')
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'cmd',
    target: `echo split-guard > "${target}"`,
    opener: { label: '命令提示符', cmd: CMD, args: [] },
  })
  const r = await execPlan(plan)
  assert.equal(r.ok, true, String(r.error).split('\n')[0])
  assert.equal(fs.existsSync(target), true, '带空格的路径必须被当成一个整体')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('★ 路径型参数仍然自动加引号（不能被 verbatim 连累）', { skip: !isWin }, async () => {
  // 这是上一条的反面：verbatim 会让 Node 不再给带空格的参数加引号，
  // 所以路径类型绝不能开。判据用「真的用 cmd /c type 打开带空格文件」——
  // 如果引号丢了，cmd 会把路径按空格拆开，type 就找不到文件。
  const dir = tmpDir('q4')
  const target = path.join(dir, 'p q.txt')
  fs.writeFileSync(target, 'path-guard', 'utf8')
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'file',
    target,
    opener: { label: '命令提示符', cmd: CMD, args: ['/c', 'type'] },
  })
  assert.equal(plan.verbatim, undefined)
  const r = await execPlan(plan)
  assert.equal(r.ok, true, String(r.error).split('\n')[0])
  assert.match(r.stdout, /path-guard/, '带空格路径必须原样传成一个参数')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('★ 目录 + 终端：进程的 cwd 真的落在那个目录（不是靠 argv）', { skip: !isWin }, async () => {
  const dir = tmpDir('q5')
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'folder',
    target: dir,
    opener: { label: '命令提示符', cmd: CMD, args: [] },
  })
  assert.equal(plan.cwd, dir, '目录必须走 cwd')
  assert.deepEqual(plan.args, ['/k'])
  // /k 不退出，所以探针换成 /c：同样带 cwd，但跑完就结束。
  // cwd 是不是真的生效与 /k 或 /c 无关 —— 我们验的是 execFile 的 cwd 选项。
  // 注意路径是纯 ASCII，所以 stdout 的代码页不影响比对。
  const probe = { ...plan, args: ['/c', 'cd'] }
  const r = await execPlan(probe)
  assert.equal(r.ok, true, String(r.error).split('\n')[0])
  assert.equal(r.stdout.trim(), dir)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('★ PowerShell 真跑一条：能拿到结果（证明 shell 选择不只是拼对了字符串）', { skip: !isWin }, async () => {
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'cmd',
    target: "Write-Output ('ps-ok:' + (1 + 1))",
    opener: { label: 'Windows PowerShell', cmd: 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', args: [] },
  })
  const r = await execPlan(plan)
  assert.equal(r.ok, true, String(r.error).split('\n')[0])
  assert.match(r.stdout, /ps-ok:2/, 'PowerShell 语法应当真的被 PowerShell 执行')
})

// ───────────────────────────────────────────────────────────────────────────
// ELECTRON_RUN_AS_NODE 的真机验证（本轮「VS Code 打不开」的根因）
//
// 为什么这条必须真起一个进程：spawn-options.test.js 已经断言了
// `spawnOptionsFor(plan).env` 里没有 ELECTRON_RUN_AS_NODE，但那只是
// **我们递给 execFile 的那个对象**。真正决定子进程看见什么的是 Node 怎么把
// 这个对象变成 CreateProcess 的环境块 —— 中间还可能被别的东西补回去。
//
// 这条用 node 自己冒充那个「Electron 应用」：一个只会打印自己 env 的脚本。
// DSH 宿主进程自己就带着 ELECTRON_RUN_AS_NODE=1（实测确认），所以这里
// 不需要伪造 —— 本进程的 process.env 就是真实的出错现场。
// 第一行 assert 是前提检查：跑在别的宿主里（比如 CI 的普通 node）时，
// 这个前提不成立，该用例会红并提示原因，而不是悄悄测了个空。
// ───────────────────────────────────────────────────────────────────────────
test('★ 真起进程：子进程看不到 ELECTRON_RUN_AS_NODE（VS Code 打不开的根因）', { skip: !isWin }, async () => {
  assert.equal(
    process.env.ELECTRON_RUN_AS_NODE,
    '1',
    '前提：本进程（DSH 宿主）应当带着 ELECTRON_RUN_AS_NODE=1，否则这条测不到东西',
  )

  const dir = tmpDir('env')
  const script = path.join(dir, 'show-env.js')
  fs.writeFileSync(script, 'process.stdout.write(String(process.env.ELECTRON_RUN_AS_NODE))', 'utf8')

  // 走真实路径拿 options：buildOpenPlan → spawnOptionsFor，只把「跑什么」
  // 换成 node 跑那个脚本 —— env 才是要验的东西，原样保留。
  const plan = buildOpenPlan({ platform: 'win32', type: 'app', target: script })
  const asProbe = { ...plan, file: process.execPath, args: [script] }
  const r = await execPlan(asProbe)

  assert.equal(r.ok, true, String(r.error).split('\n')[0])
  assert.equal(
    r.stdout.trim(),
    'undefined',
    '子进程必须看不到 ELECTRON_RUN_AS_NODE，实际看到: ' + r.stdout.trim(),
  )
  fs.rmSync(dir, { recursive: true, force: true })
})

// 反面：同样的脚本，如果**不**走 spawnOptionsFor（即继承本进程 env），
// 子进程就会看见那个变量。这条证明上面那条不是「本来就是空的」——
// 没有它，上面的断言可能因为环境凑巧干净而永远为真。
test('★ 反面对照：继承 env 时子进程**能**看见（证明上一条不是空转）', { skip: !isWin }, async () => {
  const dir = tmpDir('env2')
  const script = path.join(dir, 'show-env.js')
  fs.writeFileSync(script, 'process.stdout.write(String(process.env.ELECTRON_RUN_AS_NODE))', 'utf8')

  const r = await new Promise((resolve) => {
    let out = ''
    const child = execFile(process.execPath, [script], { stdio: 'pipe' }, (err) => resolve({ ok: !err, out }))
    child.stdout.on('data', (d) => { out += d })
  })
  assert.equal(r.ok, true)
  assert.equal(r.out.trim(), '1', '继承 env 时必须看得到 1 —— 否则说明本进程环境里本来就没有，上一条是空转')
  fs.rmSync(dir, { recursive: true, force: true })
})
