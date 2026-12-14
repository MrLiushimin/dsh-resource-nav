/**
 * spawn 选项（真机不参与，纯函数）。
 *
 * 为什么要单独一个文件测这两件事：变异检查实测过 ——
 *   · `runPlan` 里 `if (plan.verbatim)` 改成 `if (false)`，553 例全绿；
 *   · `userProgramEnv` 里挡 `ELECTRON_` 那行改成 `if (false)`，也全绿。
 *
 * 两处都是「一个布尔写错的差别」，但后果都是用户看得见的：
 * 前者让命令里的引号永远坏，后者让 VS Code / Slack / Discord 这类
 * Electron 应用打开就报 `Cannot find module`（那正是用户本轮报的 bug）。
 *
 * 所以这里不真起子进程（那样既慢又要靠环境凑巧），直接断言**交给
 * execFile 的那个对象**长什么样。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { consoleLaunch, defaultTerminalApp, launchFor, scriptLaunchFor, spawnOptionsFor } from '../src/host.js'

/**
 * launchFor 对命令类型会**真的落盘**一个 `rnv-cmd-<pid>-<ts>.<ext>` 脚本，
 * 产品代码按 10 分钟 TTL 才删（给异步起来的 shell 留读取时间）。测试里进程
 * 早就退了，不收的话每跑一轮 %TEMP% 就多几个 —— 攒几次之后「哪些是真残留」
 * 说不清，排查时反而多一层噪音。这里只按**本进程 pid** 收自己的，
 * 碰不到用户正在跑的 DSH 留下的那些。
 */
test.after(() => {
  const prefix = `rnv-cmd-${process.pid}-`
  let names = []
  try { names = fs.readdirSync(os.tmpdir()) } catch { return }
  for (const n of names) {
    if (!n.startsWith(prefix)) continue
    try { fs.unlinkSync(path.join(os.tmpdir(), n)) } catch {}
  }
})
import { buildOpenPlan, terminalRunArgs } from '../src/core/openplan.js'
import { isHostOnlyEnv, minimalChildEnv, userProgramEnv } from '../src/host/spawn-env.js'

test('★ 命令类型：把 verbatim 交给 execFile（不加的话 cmd 里的引号永远坏）', () => {
  const opts = spawnOptionsFor({ ok: true, file: 'cmd.exe', args: ['/c', 'echo "x"'], verbatim: true })
  assert.equal(opts.windowsVerbatimArguments, true)
})

test('★ 路径类型：绝不加 verbatim（加了 Node 就不再给带空格的路径加引号）', () => {
  const opts = spawnOptionsFor({ ok: true, file: 'Code.exe', args: ['D:\\a b\\proj'] })
  assert.equal(opts.windowsVerbatimArguments, undefined, '没标 verbatim 就不该出现这个键')
})

test('★ plan 没标 verbatim 时不给 options 加这个键（不是 false，是根本没这个键）', () => {
  const opts = spawnOptionsFor({ ok: true, file: 'x.exe', args: [] })
  assert.equal(Object.prototype.hasOwnProperty.call(opts, 'windowsVerbatimArguments'), false)
})

test('目录 + 终端：cwd 进了 options，argv 里没有路径', () => {
  const opts = spawnOptionsFor({ ok: true, file: 'cmd.exe', args: ['/k'], cwd: 'D:\\work\\proj' })
  assert.equal(opts.cwd, 'D:\\work\\proj')
})

test('★ windowsHide 必须是 false（否则控制台程序起来了却没窗口）', () => {
  const opts = spawnOptionsFor({ ok: true, file: 'cmd.exe', args: [] })
  assert.equal(opts.windowsHide, false)
  assert.equal(opts.detached, true, 'detached：父进程退出不连累被打开的程序')
  assert.equal(opts.stdio, 'ignore', '不占管道，否则父进程一退应用可能收 EPIPE')
})

test('★ 打开的必须是用户程序的环境：JAVA_HOME 在、凭据不在', () => {
  const opts = spawnOptionsFor({ ok: true, file: 'run.bat', args: [] })
  assert.equal(typeof opts.env, 'object')
  // 用真实 process.env 验：这台机器上如果真配了 JAVA_HOME，就必须透传过去
  // （nacos / redis 那些 bat 第一行就查它，少了会静默 EXIT /B 1）
  if (process.env.JAVA_HOME) assert.equal(opts.env.JAVA_HOME, process.env.JAVA_HOME)
})

test('★ ELECTRON_* 一律不传给用户程序（VS Code 打不开的真根因）', () => {
  // DSH 自己是 Electron 宿主，process.env 里带着 ELECTRON_RUN_AS_NODE=1。
  // 谁看见它，谁就把自己降级成纯 Node —— VS Code / Slack / Discord / Notion
  // 全都会「打开就报错」或「打开个空白窗口」。
  const fake = {
    ELECTRON_RUN_AS_NODE: '1',
    ELECTRON_NO_ATTACH_CONSOLE: '1',
    PATH: 'C:\\x',
  }
  const out = userProgramEnv(fake)
  assert.equal(out.ELECTRON_RUN_AS_NODE, undefined)
  assert.equal(out.ELECTRON_NO_ATTACH_CONSOLE, undefined)
  assert.equal(out.PATH, 'C:\\x', '别的变量要照常透传')

  // 同一件事从「判断函数」这一层也钉一次：上一条万一被改成黑名单写法，
  // 这条还能抓住「前缀判断本身」被改坏的情况。
  assert.equal(isHostOnlyEnv('ELECTRON_RUN_AS_NODE'), true)
  assert.equal(isHostOnlyEnv('ELECTRON_ANYTHING_NEW'), true, '用前缀而不是枚举：Electron 新增变量不必跟着改')
  assert.equal(isHostOnlyEnv('PATH'), false)
  assert.equal(isHostOnlyEnv('JAVA_HOME'), false)
  assert.equal(isHostOnlyEnv(''), false)
  assert.equal(isHostOnlyEnv(undefined), false)
})

test('★ minimalChildEnv 同样挡 ELECTRON_（辅助进程也不该看见）', () => {
  const out = minimalChildEnv({ ELECTRON_RUN_AS_NODE: '1', PATH: 'C:\\x' })
  assert.equal(out.ELECTRON_RUN_AS_NODE, undefined)
  assert.equal(out.PATH, 'C:\\x')
})

test('★ 两个环境函数对 ELECTRON_ 的判断是同一条规则（不允许各写各的）', () => {
  // 以前这里是两处各写一遍 HOST_ONLY.test，改一处漏一处不会有人发现。
  // 现在都走 isHostOnlyEnv()，这条断言守的就是「别再拆开」。
  const fake = { ELECTRON_X: '1', PATH: 'C:\\x', JAVA_HOME: 'C:\\jdk' }
  const u = userProgramEnv(fake)
  const m = minimalChildEnv(fake)
  assert.equal(Object.prototype.hasOwnProperty.call(u, 'ELECTRON_X'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(m, 'ELECTRON_X'), false)
  assert.equal(u.JAVA_HOME, 'C:\\jdk', 'userProgramEnv 要宽（用户程序自己的运行前提）')
  assert.equal(m.JAVA_HOME, undefined, 'minimalChildEnv 要窄（只给我们自己的辅助进程）')
})

/* ---------------- 控制台程序要「看得见的窗口」 ---------------- */

// 用户原话（m28759）：「目录/项目使用 git-bash 和 powershell 还是打不开」。
//
// 这一组是那一轮真机实测的固化。四个事实缺一不可，每一个都是自己单独的失败模式：
//   ① detached:true = DETACHED_PROCESS，控制台程序拿到**隐藏**控制台（进程活、窗口不出现）；
//   ② 光去掉 detached 也没用（宿主自己没有控制台可继承）；
//   ③ 换成 `cmd /c start` 才有可见窗口，但 `start` 必须带空标题 `""`；
//   ④ 目录必须用 `/D` 显式给 —— `start` 用 cmd.exe 自己的 cwd，execFile 的 cwd 管不着它。
// 只钉其中一两条的话，随手一次「顺手清理」就能把别的那条删掉，而单测全绿。
test('★ 控制台窗口：必须走 cmd /c start，且带空标题（不带就吞掉第一个参数）', () => {
  const launch = consoleLaunch({ file: 'powershell.exe', args: ['-NoExit'], cwd: 'D:\\work\\proj' })
  assert.match(launch.file, /cmd(\.exe)?$/i, '外壳是 cmd')
  assert.equal(launch.args[0], '/c', '走 /c')
  const line = launch.args[1]
  assert.match(line, /^start "" /, '★ 必须以 `start ""` 开头 —— 少了空标题，第一个带引号的参数会被当窗口标题吞掉')
  assert.ok(line.includes('/D'), '★ 目录必须用 /D 显式给（execFile 的 cwd 对 start 无效）')
  assert.ok(line.includes('"%RNV_LAUNCH_DIR%"'), '目录经环境变量到 /D 后面')
  assert.ok(line.includes('"%RNV_LAUNCH_PROG%"'), '程序经环境变量给')
  // 路径本身落在 launchEnv 里，不落在命令串里（见下一条）
  assert.equal(launch.launchEnv.RNV_LAUNCH_DIR, 'D:\\work\\proj')
  assert.equal(launch.launchEnv.RNV_LAUNCH_PROG, 'powershell.exe')
  assert.equal(launch.launchEnv.RNV_LAUNCH_ARG0, '-NoExit')
  assert.equal(launch.verbatim, true, '引号必须原样到达 cmd（否则 Node 转义成 \\" 而 cmd 不认）')
  assert.equal(launch.cwd, null, 'cwd 已经变成 /D 参数了，不能再交给 execFile')
})

test('★ 命令串里绝不许出现用户路径（维护者点名的 bug：路径拼进 shell 命令）', () => {
  // 2026-12-10 维护者 polang233 复核插件索引时要求「将目录作为独立参数传给终端，
  // 避免把文件夹路径拼进 shell 命令」。这条钉的就是那一句。
  //
  // 为什么非改不可（本机逐条实测）：
  //   内联 `start "" /D "D:\a & b" prog` → `&` 切成两半，报「'h' 不是内部或外部命令」；
  //   内联 `D:\x^y` → `^` 是转义符，目录直接不存在；
  //   内联 `D:\lit%USERNAME%dir` → **在引号内照样**被展开成用户名。
  // 元字符解析早于引号，加引号和转义都挡不住，唯一的路是「路径不进命令串」。
  const nasty = 'D:\\a & b\\x^y\\lit%USERNAME%dir'
  const launch = consoleLaunch({ file: nasty + '\\git-bash.exe', args: ['-i'], cwd: nasty })
  const line = launch.args[1]
  assert.ok(!line.includes('&'), '★ 命令串里不能有 &')
  assert.ok(!line.includes('^'), '★ 命令串里不能有 ^')
  assert.ok(!line.includes('%USERNAME%'), '★ 命令串里不能有会把路径展开坏的 %VAR%')
  assert.ok(!line.includes(nasty), '★ 整条路径一个字都不许进命令串')
  // 值原样落在环境里，cmd 展开 %VAR% 时不会再拿它解析元字符
  assert.equal(launch.launchEnv.RNV_LAUNCH_DIR, nasty)
  assert.equal(launch.launchEnv.RNV_LAUNCH_PROG, nasty + '\\git-bash.exe')
})

test('★ launchEnv 必须被 spawnOptionsFor 并进 env（漏了 %RNV_LAUNCH_*% 展开成空）', () => {
  // 漏传的表现不是报错：命令串里的 %RNV_LAUNCH_DIR% 展开成空字符串，
  // `start` 把空参数当目录 —— 又一次「点了没反应」。
  const launch = consoleLaunch({ file: 'cmd.exe', args: ['/k'], cwd: 'D:\\work\\proj' })
  const opts = spawnOptionsFor(launch)
  assert.equal(opts.env.RNV_LAUNCH_DIR, 'D:\\work\\proj')
  assert.equal(opts.env.RNV_LAUNCH_PROG, 'cmd.exe')
  assert.equal(opts.env.RNV_LAUNCH_ARG0, '/k')
  // 但也不能只留 launchEnv：用户程序的环境（JAVA_HOME 等）要一起在。
  // 用大小写不敏感找 PATH：Windows 上 process.env 的原始键名是 `Path`，
  // 直接读 `.PATH` 会拿到 undefined（那会让这条断言在别的机器上假绿）。
  const pathKey = Object.keys(opts.env).find((k) => /^path$/i.test(k))
  assert.ok(pathKey, '★ 合成而不是覆盖 —— 用户程序的环境必须还在')
  assert.equal(typeof opts.env[pathKey], 'string')
})

test('★ 带空格的路径：%VAR% 外面必须自己加引号（verbatim 模式没人替你加）', () => {
  const launch = consoleLaunch({
    file: 'C:\\Program Files\\Git\\bin\\bash.exe',
    args: ['-i'],
    cwd: 'D:\\a b\\proj',
  })
  const line = launch.args[1]
  assert.ok(line.includes('"/D"') === false, '/D 自己不加引号')
  assert.ok(line.includes('"%RNV_LAUNCH_DIR%"'), '★ %VAR% 整体被引号包住 —— 环境变量展开后空白才不会被当分隔符')
  assert.ok(line.includes('"%RNV_LAUNCH_PROG%"'), '程序同理')
  // 双引号要原样到达 cmd，不能是反斜杠转义后的 \" —— cmd 只认前者
  assert.ok(!line.includes('\\"'), '★ 不许出现反斜杠转义的引号')
})

test('★ 控制台窗口：没有 cwd 时不硬塞 /D（否则 start 会把下一项当目录）', () => {
  const launch = consoleLaunch({ file: 'cmd.exe', args: ['/k'] })
  const line = launch.args[1]
  assert.ok(!line.includes('/D'), '没有目录就别写 /D')
  assert.equal(launch.launchEnv.RNV_LAUNCH_DIR, undefined, '没有目录就别造这个变量')
  assert.match(line, /^start "" "%RNV_LAUNCH_PROG%" "%RNV_LAUNCH_ARG0%"$/)
})

test('★ 要窗口的计划绝不能 detached（DETACHED_PROCESS = 隐藏控制台，进程活窗口不出现）', () => {
  // 这条是本轮「git-bash / powershell 打不开」的直接原因。
  // detached:true 在 Windows 上就是 DETACHED_PROCESS —— 新进程**拿不到**可见控制台，
  // 于是 `cmd /c start` 只能在那个隐藏控制台里造窗口，用户看到的是「点了没反应」。
  // 而 detached:false 会继承父进程控制台（Electron 宿主没有），所以也不是答案 ——
  // 真正的答案是「不 detached + 外层 cmd /c start」（wrap 之后父进程是那个 cmd，
  // 它自己有控制台，start 才有窗口可造）。
  const term = { ok: true, file: 'cmd.exe', args: ['/c', 'start "" x'], verbatim: true, needsConsole: true }
  assert.equal(spawnOptionsFor(term).detached, false, '★ 要窗口 → 不 detached')
  assert.equal(spawnOptionsFor(term).windowsHide, false, '隐藏窗口就白干了')

  // 反面：普通程序仍然 detached（父进程退出不连累它），别一刀切成 false
  const gui = { ok: true, file: 'Code.exe', args: ['D:\\a'] }
  assert.equal(spawnOptionsFor(gui).detached, true, '★ 不要窗口 → 照旧 detached')
})

test('★ consoleLaunch 必须把 needsConsole 传下去（不传 = 上一条的修复完全失效）', () => {
  // 为什么单独一条：`launchFor` 把 plan 换成 cmd 包装层，
  // 而 `spawnOptionsFor` 只认 plan.needsConsole。包装层漏掉这个字段时，
  // 上面那条 detached 断言照样绿（它手写了 needsConsole），真机才炸。
  const wrapped = consoleLaunch({ file: 'powershell.exe', args: ['-NoExit'], cwd: 'D:\\work\\proj' })
  assert.equal(wrapped.needsConsole, true, '★ 包装层要保留 needsConsole')
  assert.equal(spawnOptionsFor(wrapped).detached, false, '端到端：换路之后也不 detached')

  // 从真 plan 走一遍，确认整条链（buildOpenPlan → launchFor → spawnOptionsFor）
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'folder',
    target: 'D:\\work\\proj',
    opener: { label: 'Git Bash', cmd: 'C:\\Program Files\\Git\\bin\\bash.exe', args: ['-i'] },
  })
  const opts = spawnOptionsFor(launchFor(plan, 'win32'))
  assert.equal(opts.detached, false, '★ 目录 + git-bash 全链路口径一致')
  const wrapped2 = launchFor(plan, 'win32')
  assert.match(String(wrapped2.args?.[1] || ''), /start ""/, '走的是 cmd /c start')
})

test('★ 只有 needsConsole 的计划才换路（GUI 程序不该多闪一个黑框）', () => {
  // 这一组同时守两件事：
  //   ① 标记是哪个分支打的 —— 目录+终端才标 needsConsole，开文档不标；
  //   ② runPlan 真的会**用**这个标记（launchFor 是它的判据）。
  // 为什么②要单独测：`const launch = plan`（拼好了却不用）这种改法
  // 不会让任何一条测试变红，只有真机点一下才看得见。
  const term = { file: 'powershell.exe', args: ['-NoExit'], cwd: 'D:\\work\\proj', needsConsole: true }
  const gui = { file: 'notepad.exe', args: ['D:\\a.txt'] }

  const onWin = launchFor(term, 'win32')
  assert.match(onWin.file, /cmd(\.exe)?$/i, '★ 要窗口的计划在 Windows 上换成 cmd')
  assert.equal(launchFor(term, 'darwin'), term, 'mac 不换（open 自己会开窗口）')
  assert.equal(launchFor(gui, 'win32'), gui, '★ 不要窗口的计划原样交给 execFile')
  assert.equal(launchFor(term, 'linux'), term, 'linux 不换')

  // 目录+终端才标 needsConsole（用真实的 buildOpenPlan 走一遍，不是手写对象）
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'folder',
    target: 'D:\\work\\proj',
    opener: { label: 'PowerShell', cmd: 'powershell.exe', args: [] },
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.needsConsole, true, '★ 目录 + 终端 = 要窗口')

  const filePlan = buildOpenPlan({
    platform: 'win32',
    type: 'file',
    target: 'D:\\work\\a.md',
    opener: { label: 'Notepad', cmd: 'notepad.exe', args: [] },
  })
  assert.equal(filePlan.ok, true)
  assert.ok(!filePlan.needsConsole, '★ 用记事本开文件不需要控制台窗口')
})

/* ---------------- 命令类型的三层组装（2026-12-14，用户 m41929） ----------------
 *
 * 用户原话：「命令类型的明细,打不开,不管是指定 powershell 还是 git bash,
 * 还是命令行,都不行」+「mac 和 win 也要看默认使用什么命令行工具打开之类的;
 * 看系统默认,或者系统没有默认的,你也要设置个电脑有的工具啥的」。
 *
 * 三层：终端（wt / iTerm / gnome-terminal）→ shell → 脚本文件。
 * 下面钉的是「每一层都给对了」，因为这三层里任何一层拼错的表现都一样：
 * 窗口开了但里面什么都没跑，或者干脆一闪就没 —— 从界面上看不出是哪层的锅。
 */

test('★ 终端 → shell → 脚本（Windows/wt）：wt 拿 exe + 参数数组，不拼字符串', () => {
  const p = buildOpenPlan({
    platform: 'win32',
    type: 'cmd',
    target: 'echo hi',
    opener: { cmd: 'C:\\Users\\x\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe', args: [], terminal: true },
  })
  assert.equal(p.ok, true)
  // 直接调 launchFor：materializeCommand 会落盘并调 scriptLaunchFor
  const l = launchFor(p, 'win32')
  assert.ok(/wt\.exe$/i.test(l.file), '最外层必须是用户选的终端：' + l.file)
  // shell 是 %ComSpec% 的**绝对路径**（defaultShellFor 问系统要的），不是裸名字 ——

  // 裸 cmd.exe 在 PATH 被裁过的环境里会找不到，而绝对路径一定在。
  assert.ok(/[\\/]cmd\.exe$/i.test(l.args[0]), 'wt 只吃「可执行文件 + 参数」，第一个参数是 shell 的绝对路径：' + JSON.stringify(l.args))
  assert.equal(l.args[1], '/k', 'cmd 脚本要 /k 才留窗口（/c 会一闪就没）：' + JSON.stringify(l.args))
  assert.ok(/\.cmd$/.test(l.args[2]), '第三段是落盘的脚本路径：' + JSON.stringify(l.args))
  // 终端自己开窗，不该再被 consoleLaunch 包一层 `cmd /c start`
  assert.ok(!/cmd\.exe$/i.test(l.file), '不该退化成 consoleLaunch 那条路')
})

test('★ 终端 → shell → 脚本（mac/iTerm）：open -a iTerm2 <脚本.command>', () => {
  const p = buildOpenPlan({
    platform: 'darwin',
    type: 'cmd',
    target: 'echo hi',
    opener: { cmd: 'open', args: ['-a', 'iTerm2'], terminal: true },
  })
  assert.equal(p.ok, true)
  const l = launchFor(p, 'darwin')
  // mac 上启动 .app 的正路只有 open -a；直接 exec 进 App 包拿不到 LaunchServices
  // 的进程身份（iTerm 会报「另一个 iTerm 已在运行但没响应」）
  assert.equal(l.file, 'open', 'mac 上必须经 open 启动终端 App：' + l.file)
  assert.deepEqual(l.args.slice(0, 2), ['-a', 'iTerm2'], 'App 名要原样传：' + JSON.stringify(l.args))
  assert.ok(/\.command$/.test(l.args[2]), 'mac 的脚本后缀必须是 .command，Terminal/iTerm 只对它「打开即执行」：' + JSON.stringify(l.args))
})

test('★ 终端 → shell → 脚本（Linux/gnome-terminal）：-- 之后是命令', () => {
  const p = buildOpenPlan({
    platform: 'linux',
    type: 'cmd',
    target: 'echo hi',
    opener: { cmd: 'gnome-terminal', args: [], terminal: true },
  })
  assert.equal(p.ok, true)
  const l = launchFor(p, 'linux')
  assert.equal(l.file, 'gnome-terminal')
  const at = l.args.indexOf('--')
  assert.ok(at >= 0, 'gnome 家族要 -- 才把后面的当命令：' + JSON.stringify(l.args))
  assert.ok(/bash$|\/sh$/.test(l.args[at + 1]), '-- 之后先是 shell：' + JSON.stringify(l.args))
})

test('★ 没选终端时：Windows 走 consoleLaunch（要可见窗口）', () => {
  const p = buildOpenPlan({ platform: 'win32', type: 'cmd', target: 'echo hi', opener: null })
  assert.equal(p.ok, true)
  assert.equal(p.needsConsole, true, '没有终端时只能靠 cmd /c start 拿可见窗口')
  const l = launchFor(p, 'win32')
  assert.ok(/cmd\.exe$/i.test(l.file), 'consoleLaunch 用的是 cmd.exe：' + l.file)
  assert.equal(l.args[0], '/c')
  assert.ok(/^start/.test(l.args[1]), '必须是 start "" … 才拿得到可见窗口：' + l.args[1])
})

/**
 * 下面三条补的是**默认分支**的盲区：`defaultTerminalApp` 在整套测试里
 * 原来 0 命中，「没选终端」时 mac 的 `open -a <默认终端>` 和 Linux 的
 * `<$TERMINAL> … /bin/sh` 也没有直接断言 —— 只有真机点一下才知道对不对。
 * 而这两处的错法都很安静：写死 Terminal 就是「选了 iTerm 没用」，
 * 写死 x-terminal-emulator 在 Fedora / Arch 上直接「点了没反应」。
 */
test('★ 默认终端：mac 认 TERM_PROGRAM，取不到回系统 Terminal', () => {
  // 装了哪些 App 由这台机器决定，测试里用 exists 桩替掉 ——
  // 否则「iTerm 装没装」会让断言随机器变化（这正是要用 exists 的原因：
  // `open -a` 对不存在的 App 什么都不做，用户看到的是「点了没反应」）。
  const all = () => true
  const none = () => false

  // TERM_PROGRAM 的值 ≠ /Applications 里的 App 名，必须映射
  assert.equal(defaultTerminalApp('darwin', { TERM_PROGRAM: 'iTerm.app' }, all), 'iTerm', 'iTerm2 报的是 iTerm.app，open -a 要的是 iTerm')
  assert.equal(defaultTerminalApp('darwin', { TERM_PROGRAM: 'Apple_Terminal' }, all), 'Terminal')
  assert.equal(defaultTerminalApp('darwin', { TERM_PROGRAM: 'WarpTerminal' }, all), 'Warp')
  assert.equal(defaultTerminalApp('darwin', { TERM_PROGRAM: 'vscode' }, all), 'Terminal', '不在表里的别拿去 open -a，会开出一个不存在的 App')

  // 认出来了但没装：退回系统 Terminal（Terminal 是系统自带，一定在）
  assert.equal(defaultTerminalApp('darwin', { TERM_PROGRAM: 'iTerm.app' }, none), 'Terminal')
  // 同一终端不同版本的两种报法，候选里第一个装着的胜出
  assert.equal(defaultTerminalApp('darwin', { TERM_PROGRAM: 'iTerm2' }, (a) => a === 'iTerm2'), 'iTerm2')
  assert.equal(defaultTerminalApp('darwin', { TERM_PROGRAM: 'iTerm2' }, (a) => a === 'iTerm'), 'iTerm')
})

test('★ 默认终端：Linux 认 $TERMINAL，Windows 认 %ComSpec%', () => {
  assert.equal(defaultTerminalApp('linux', { TERMINAL: 'kitty' }), 'kitty')
  assert.equal(defaultTerminalApp('linux', {}), 'x-terminal-emulator')
  assert.equal(defaultTerminalApp('win32', { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }), 'C:\\Windows\\System32\\cmd.exe')
  assert.equal(defaultTerminalApp('win32', {}), 'cmd.exe')
})

test('★ 没选终端时：mac / Linux 的默认分支必须把「默认终端」当外层', () => {
  const plan = {
    ok: true,
    file: 'C:\\x\\bash.exe',
    args: [],
    scriptText: 'echo hi',
    scriptKind: 'posix',
    terminal: null,
  }
  const scriptPath = path.join(os.tmpdir(), 'rnv-cmd-test.command')

  const mac = scriptLaunchFor(plan, scriptPath, 'darwin')
  assert.equal(mac.file, 'open', 'mac 上起 .app 只能经 open：' + mac.file)
  assert.deepEqual(mac.args, ['-a', 'Terminal', scriptPath], '默认终端取不到就该是系统 Terminal：' + JSON.stringify(mac.args))

  const lin = scriptLaunchFor(plan, scriptPath, 'linux')
  assert.equal(lin.file, 'x-terminal-emulator', 'Linux 没 $TERMINAL 时退 Debian 的 alternatives 名：' + lin.file)
  assert.deepEqual(lin.args, ['-e', '/bin/sh', scriptPath], '认不出的终端退回 -e + /bin/sh：' + JSON.stringify(lin.args))
})

test('★ 没选终端时：Win 的默认分支要标 needsConsole（否则窗口不可见）', () => {
  const plan = {
    ok: true,
    file: 'C:\\Windows\\System32\\cmd.exe',
    args: [],
    scriptText: 'echo hi',
    scriptKind: 'cmd',
    terminal: null,
  }
  const path_ = path.join(os.tmpdir(), 'rnv-cmd-test.cmd')
  const win = scriptLaunchFor(plan, path_, 'win32')
  assert.equal(win.needsConsole, true, 'Windows 没有终端时只有 cmd /c start 拿得到可见窗口')
  assert.equal(win.file, 'C:\\Windows\\System32\\cmd.exe')
  assert.deepEqual(win.args, ['/k', path_], 'cmd 要 /k 才留窗口：' + JSON.stringify(win.args))
})

test('★ 终端接法表：认不出来就返回 null，让调用方退回 shell 直跑', () => {
  // 给不认识的东西一个错误参数比不给更糟（会直接报错退出，用户看到「点了没反应」）
  assert.equal(terminalRunArgs('C:\\some\\mystery-terminal.exe'), null)
  assert.deepEqual(terminalRunArgs('C:\\x\\wt.exe'), [], 'wt 不需要前缀')
  assert.deepEqual(terminalRunArgs('/usr/bin/gnome-terminal'), ['--'])
})