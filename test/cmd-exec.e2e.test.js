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
import { launchFor, spawnOptionsFor } from '../src/host.js'

const isWin = process.platform === 'win32'

/**
 * 跑一个计划，返回 { ok, error, stdout }。
 *
 * 选项走产品代码那条路（spawnOptionsFor），只把 detached/stdio 换掉：
 * runPlan 是 detached + unref 的（为了不让宿主拖着不退），拿不到 stdout、
 * 也等不到退出，没法做判据。env / cwd / windowsVerbatimArguments 原样保留
 * —— 这三个正是要验的东西。
 *
 * ★ 命令类型还要先过 launchFor：它负责把命令落成脚本文件、并把
 * 「要可见窗口」的计划改写成 `cmd /c start …`。跳过它 = 测的还是旧路径。
 * 但 `start` 会让命令跑在**另一个进程**里，我们拿不到它的 stdout 也等不到它退出，
 * 所以 `execPlanInPlace`（用于命令类型）专门把 start 那层撤掉，改成原地跑：
 * 验的是「脚本文件落盘 + 内容/编码对不对 + shell 认不认」，这三件才是新逻辑。
 */
function execPlan(plan, waitMs = 10_000) {
  return new Promise((resolve) => {
    if (!plan.ok) return resolve({ ok: false, error: plan.error, stdout: '' })
    const baseOpts = spawnOptionsFor(plan)
    const opts = {
      ...baseOpts,
      detached: false,
      stdio: 'pipe',
      // ★ POSIX 脚本末尾有「跑完 exec 交互 shell」的收尾（见 wrapScriptText 的
      // keepAlive）。交互 shell 永远不退，不关掉的话这里必判 TIMEOUT。
      // 这个变量就是给探针用的逃生阀。
      env: { ...(baseOpts.env || {}), RNV_NO_KEEPALIVE: '1' },
    }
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

/**
 * 命令类型的「原地执行」：走真实的 launchFor（落脚本文件、拼 shell 参数），
 * 但不用 `cmd /c start`（那会另起进程，测不到退出码）。
 *
 * 判据仍然是「文件写出了预期内容」这种外部可观察的事实 —— 命令真的被 shell
 * 执行了，而不是字符串拼对了。
 */
function execCommandInPlace(plan, waitMs = 15_000) {
  const launch = launchFor(plan, 'win32')
  // launchFor 在 win32 上会把 needsConsole 的计划包成 `cmd /c start "" …`。
  // 探针要把这层壳去掉：真正的 shell + 参数在 launchEnv 里（见 launchEnvFor）。
  const env = launch.launchEnv || {}
  let file = env.RNV_LAUNCH_PROG || launch.file
  let args = Object.keys(env).length
    ? Object.keys(env)
        .filter((k) => /^RNV_LAUNCH_ARG\d+$/.test(k))
        .sort((a, b) => Number(a.slice(-1)) - Number(b.slice(-1)))
        .map((k) => env[k])
    : launch.args

  // ★ 「留住窗口」那几个开关必须换成「跑完就退」：/k 和 -NoExit 起的 shell
  // 永远不会退出，探针就等不到回调、15 秒后必判 TIMEOUT（第一版就栽在这）。
  // 换不影响要验的东西 —— 脚本文件内容、编码、以及 shell 认不认它。
  args = args.flatMap((a) => {
    if (a === '/k') return ['/c']
    if (a === '-NoExit') return []
    if (a === '-Command') return ['-File'] // 探针改成跑脚本文件，和真路径一致
    return [a]
  })

  // 原地跑就不再需要窗口：detached:false + pipe 才拿得到退出码
  //
  // 跑完把这轮落盘的脚本收掉：产品代码的 10 分钟 TTL 是给「shell 异步读脚本」留的，
  // 测试里进程已经退出了，再留着只会在 %TEMP% 里堆一堆 rnv-cmd-*（实测一轮 10 个，
  // 攒几次之后「哪些是真残留」就说不清了）。
  return execPlan({ ok: true, file, args, verbatim: false, needsConsole: false }, waitMs)
    .finally(() => {
      try { if (plan._scriptPath) fs.unlinkSync(plan._scriptPath) } catch {}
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
  // 命令进了脚本文件，所以 verbatim 已无意义；真正要验的是「跑完文件对了」。
  const r = await execCommandInPlace(plan)
  assert.equal(r.ok, true, '命令应当执行成功，实际: ' + String(r.error).split('\n')[0])
  assert.equal(fs.readFileSync(target, 'utf8').trim(), 'hello-world', '引号必须原样到达 cmd，否则重定向会失败')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('★ 不指定 shell（默认 cmd）时同样吃引号', { skip: !isWin }, async () => {
  const dir = tmpDir('q2')
  const target = path.join(dir, 'd e f.txt')
  const plan = buildOpenPlan({ platform: 'win32', type: 'cmd', target: `echo ok2 > "${target}"` })
  // 默认 shell 是 ComSpec（绝对路径，不是字面量 'cmd.exe'）
  assert.match(plan.file, /cmd\.exe$/i)
  const r = await execCommandInPlace(plan)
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
  const r = await execCommandInPlace(plan)
  assert.equal(r.ok, true, String(r.error).split('\n')[0])
  assert.equal(fs.existsSync(target), true, '带空格的路径必须被当成一个整体')
  fs.rmSync(dir, { recursive: true, force: true })
})

// 用户明确要求的「命令类型要支持换行的多行命令」。这条真跑多行脚本，
// 判据是**每一行都生效了** —— 旧实现（命令塞进 argv）只会跑第一行，
// 第二、三行静默消失，文件压根不会出现。
test('★ 多行命令：每一行都真的执行了', { skip: !isWin }, async () => {
  const dir = tmpDir('ml')
  const f1 = path.join(dir, 'l1.txt')
  const f2 = path.join(dir, 'l2.txt')
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'cmd',
    target: `echo first > "${f1}"\r\necho 二 > "${f2}"`,
    opener: { label: '命令提示符', cmd: CMD, args: [] },
  })
  assert.equal(plan.ok, true)
  const r = await execCommandInPlace(plan)
  assert.equal(r.ok, true, String(r.error).split('\n')[0])
  assert.equal(fs.existsSync(f1), true, '第一行没跑')
  assert.equal(fs.existsSync(f2), true, '第二行被丢了 —— 多行必须一次性全跑')
  assert.equal(fs.readFileSync(f1, 'utf8').trim(), 'first')
  assert.equal(fs.readFileSync(f2, 'utf8').trim(), '二', '中文必须原样（chcp 65001 生效）')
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
  const dir = tmpDir('ps')
  const out = path.join(dir, 'ps.txt')
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'cmd',
    // 写文件而不是靠 stdout：ps1 的 stdout 编码随控制台变，读它就是「测试自己坏」。
    // 顺便验中文 —— 脚本里的字面中文要被正确解析，全靠 ps1 带 BOM
    // （无 BOM 时 PS 5.1 按 ANSI 读，那句字面中文当场就是乱码）。
    //
    // ★ 输出编码必须显式指定：PS 5.1 的 Set-Content 默认按 ANSI(GBK) 写盘，
    // 拿 UTF-8 去读就是 '����-ok'。那是**它**的默认行为，不是脚本没解析对 ——
    // 第一版测试就误判成「中文坏了」。用 .NET 的 UTF8Encoding(false) 写无 BOM UTF-8。
    target: `[IO.File]::WriteAllText('${out.replace(/\\/g, '\\\\')}', '中文-ok', [Text.UTF8Encoding]::new($false))`,
    opener: { label: 'Windows PowerShell', cmd: 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', args: [] },
  })
  assert.equal(plan.scriptKind, 'powershell')
  const r = await execCommandInPlace(plan)
  assert.equal(r.ok, true, String(r.error).split('\n')[0])
  assert.equal(fs.readFileSync(out, 'utf8').trim(), '中文-ok', 'PowerShell 语法应当真的被 PowerShell 执行，且中文不坏')
  fs.rmSync(dir, { recursive: true, force: true })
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
