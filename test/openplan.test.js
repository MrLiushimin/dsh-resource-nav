/**
 * openplan.js —— 打开命令拼装
 *
 * 这是全插件唯一会 spawn 子进程的地方，所以用「表驱动 + 穷举」的方式锁死：
 * 三方平台 × 六种类型 × 有无指定程序，全部断言到具体 argv。
 * 另外单独锁住拒绝路径（javascript: 协议、带 & 的 URL），这是命令注入的入口。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildOpenPlan,
  defaultOpenerFor,
  defaultShellFor,
  expandProgramPath,
  fixPowerShellBarePaths,
  isSafeCommandText,
  isSafePath,
  isSafeUrl,
  isTerminal,
  planToCommand,
  quoteBarePathLines,
  quoteWindowsPathsForPosix,
  shellExecArgs,
  terminalArgs,
  wrapScriptText,
} from '../src/core/openplan.js'

test('defaultOpenerFor：三平台各自走自己的命令', () => {
  assert.deepEqual(defaultOpenerFor('darwin', 'file'), { file: 'open', args: [] })
  assert.deepEqual(defaultOpenerFor('linux', 'file'), { file: 'xdg-open', args: [] })
  // Windows：网址必须走 cmd start（否则浏览器不认），其他走 ShellExecute 入口
  assert.deepEqual(defaultOpenerFor('win32', 'url'), { file: 'cmd.exe', args: ['/c', 'start', ''] })
  assert.deepEqual(defaultOpenerFor('win32', 'folder'), {
    file: 'rundll32.exe',
    args: ['url.dll,FileProtocolHandler'],
  })
})

test('网址：三平台都产出 argv，且网址是独立的一个参数（不是拼进字符串）', () => {
  const url = 'https://example.com/a b?x=1'
  for (const platform of ['win32', 'darwin', 'linux']) {
    const plan = buildOpenPlan({ platform, type: 'url', target: url })
    assert.equal(plan.ok, true, platform)
    assert.ok(plan.args.includes(url), `${platform} 目标必须是独立参数`)
  }
  // Windows 上 start 之后会带一个空标题参数，这是 cmd start 的语法要求
  const win = buildOpenPlan({ platform: 'win32', type: 'url', target: 'https://a.com' })
  assert.deepEqual(win.args, ['/c', 'start', '', 'https://a.com'])
})

test('isSafeUrl 只放 http/https/file，挡掉脚本协议与命令元字符', () => {
  assert.equal(isSafeUrl('https://example.com'), true)
  assert.equal(isSafeUrl('http://127.0.0.1:62240/x'), true)
  assert.equal(isSafeUrl('file:///D:/x.txt'), true)
  assert.equal(isSafeUrl('javascript:alert(1)'), false)
  assert.equal(isSafeUrl('ms-msdt:/id'), false)
  assert.equal(isSafeUrl('smb://host/share'), false)
  assert.equal(isSafeUrl('https://a.com/&calc'), false, '& 是 cmd 元字符')
  assert.equal(isSafeUrl('https://a.com/|calc'), false)
  assert.equal(isSafeUrl('https://a.com/%PATH%'), false, '% 是 cmd 变量展开')
  assert.equal(isSafeUrl(''), false)
  assert.equal(isSafeUrl('不是网址'), false)
})

test('isSafePath 挡掉控制字符与空值', () => {
  assert.equal(isSafePath('D:\\workspace\\a b\\中文.txt'), true)
  assert.equal(isSafePath(''), false)
  assert.equal(isSafePath('   '), false)
  assert.equal(isSafePath('a\u0000b'), false)
  assert.equal(isSafePath('a\u0007b'), false)
})

test('本地路径按类型走对的命令', () => {
  const folder = buildOpenPlan({ platform: 'win32', type: 'folder', target: 'D:\\workspace' })
  assert.equal(folder.ok, true)
  assert.deepEqual(folder.args, ['url.dll,FileProtocolHandler', 'D:\\workspace'])

  const file = buildOpenPlan({ platform: 'darwin', type: 'file', target: '/tmp/a.pdf' })
  assert.deepEqual(file, { ok: true, file: 'open', args: ['/tmp/a.pdf'] })

  const exe = buildOpenPlan({ platform: 'win32', type: 'app', target: 'C:\\App\\code.exe' })
  assert.deepEqual(exe, { ok: true, file: 'C:\\App\\code.exe', args: [] }, 'exe 直接跑')

  const lnk = buildOpenPlan({ platform: 'win32', type: 'app', target: 'C:\\App\\快捷方式.lnk' })
  assert.equal(lnk.file, 'rundll32.exe', '非 exe 交给系统关联')
})

test('指定打开程序时优先用指定的，目标追加在参数后面', () => {
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'file',
    target: 'D:\\a.pdf',
    opener: { label: 'WPS', cmd: 'C:\\WPS\\wps.exe', args: ['/wps'] },
  })
  assert.deepEqual(plan, { ok: true, file: 'C:\\WPS\\wps.exe', args: ['/wps', 'D:\\a.pdf'] })
})

test('文本类型不打开（点一下是复制），命令类型显式允许执行', () => {
  assert.equal(buildOpenPlan({ platform: 'win32', type: 'text', target: '随便一段话' }).ok, false)
  const cmd = buildOpenPlan({ platform: 'win32', type: 'cmd', target: 'npm run dev' })
  // 命令类型现在产出的是「要落脚本文件 + 需要可见窗口」的计划，
  // 不再是 `cmd /c <命令>` 那种把文本塞进 argv 的形态（见 buildCommandPlan）。
  assert.equal(cmd.ok, true)
  assert.equal(cmd.scriptText, 'npm run dev')
  assert.equal(cmd.needsConsole, true)
  assert.deepEqual(cmd.args, [], '命令文本不进 argv')
})

test('空目标给出人能看懂的报错', () => {
  const plan = buildOpenPlan({ platform: 'win32', type: 'file', target: '   ' })
  assert.equal(plan.ok, false)
  assert.match(plan.error, /没有填目标/)
})

test('planToCommand 只在需要时加引号（给界面上「复制命令」）', () => {
  assert.equal(planToCommand({ ok: true, file: 'open', args: ['/tmp/a.pdf'] }), 'open /tmp/a.pdf')
  assert.equal(
    planToCommand({ ok: true, file: 'C:\\Program Files\\a.exe', args: ['D:\\x y.txt'] }),
    '"C:\\Program Files\\a.exe" "D:\\x y.txt"',
  )
  assert.equal(planToCommand({ ok: false, error: 'x' }), '')
})

/* ---------- 终端当打开程序：目录必须走 cwd，不能进 argv ---------- */

test('isTerminal 认得常见的终端与 shell', () => {
  for (const c of [
    'cmd.exe',
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    'pwsh.exe',
    'wt.exe',
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'MobaXterm.exe',
  ]) {
    assert.equal(isTerminal(c), true, c)
  }
  for (const c of ['Code.exe', 'notepad.exe', 'chrome.exe', 'explorer.exe', '']) {
    assert.equal(isTerminal(c), false, c)
  }
})

test('目录 + 终端：走 cwd，argv 里不出现路径', () => {
  // 这是用户报的「用 cmd 打开目录打不开」的回归锁。
  // cmd.exe D:\work 会报「不是内部或外部命令」—— 它把目录当脚本名。
  const dir = 'D:\\workspace\\deepseek'
  const cases = [
    ['cmd.exe', ['/k']],
    ['powershell.exe', ['-NoExit']],
    ['pwsh.exe', ['-NoExit']],
    // Windows Terminal 是唯一例外：它自己认 `-d <目录>`，而且**必须**给
    // （它的 cwd 继承行为不可靠）。给了 -d 之后 cwd 仍然一起设，不冲突。
    ['wt.exe', ['-d', dir]],
  ]
  for (const [cmd, wantArgs] of cases) {
    const plan = buildOpenPlan({
      platform: 'win32',
      type: 'folder',
      target: dir,
      opener: { label: 'x', cmd, args: [] },
    })
    assert.equal(plan.ok, true, cmd)
    assert.equal(plan.cwd, dir, `${cmd} 必须用 cwd`)
    assert.deepEqual(plan.args, wantArgs, `${cmd} 的参数`)
    // 除 wt 之外，目录一律不能出现在参数里 —— cmd/powershell 会把目录当脚本名。
    if (cmd !== 'wt.exe') {
      assert.equal(plan.args.includes(dir), false, `${cmd} 不能把目录拼进参数`)
    }
  }
})

test('目录 + 非终端：路径仍作为参数（旧行为不变）', () => {
  const dir = 'D:\\workspace\\deepseek'
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'folder',
    target: dir,
    opener: { label: 'VS Code', cmd: 'D:\\Program Files\\Microsoft VS Code\\Code.exe', args: [] },
  })
  assert.deepEqual(plan.args, [dir], '编辑器要的是「打开这个路径」')
  assert.equal(plan.cwd, undefined, '非终端不该设 cwd')
})

test('文件 + 终端：文件类型不设 cwd（终端打开文件没有意义，保持原样）', () => {
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'file',
    target: 'D:\\a.txt',
    opener: { label: '终端', cmd: 'cmd.exe', args: [] },
  })
  assert.equal(plan.cwd, undefined)
  assert.deepEqual(plan.args, ['D:\\a.txt'])
})

test('terminalArgs：认不出来的终端给空参数（给错参数比不给更糟）', () => {
  assert.deepEqual(terminalArgs('cmd.exe', 'D:\\x'), ['/k'])
  assert.deepEqual(terminalArgs('powershell.exe', 'D:\\x'), ['-NoExit'])
  assert.deepEqual(terminalArgs('wt.exe', 'D:\\x'), ['-d', 'D:\\x'])
  assert.deepEqual(terminalArgs('bash.exe', 'D:\\x'), ['-i'])
  assert.deepEqual(terminalArgs('some-unknown-term.exe', 'D:\\x'), [])
})

/* ---------- 命令类型：可以指定用哪个 shell 执行 ---------- */

test('shellExecArgs：三种 shell 各自的前缀', () => {
  assert.deepEqual(shellExecArgs('cmd.exe'), { args: ['/c'] })
  assert.deepEqual(shellExecArgs('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'), {
    args: ['-NoProfile', '-Command'],
  })
  assert.deepEqual(shellExecArgs('pwsh.exe'), { args: ['-NoProfile', '-Command'] })
  assert.deepEqual(shellExecArgs('C:\\Program Files\\Git\\bin\\bash.exe'), { args: ['-lc'] })
  assert.deepEqual(shellExecArgs('fish'), { args: ['-c'] })
  assert.equal(shellExecArgs('Code.exe'), null, '编辑器不会执行命令')
})

/* ---------- 命令类型：走「落脚本文件」，不是把命令塞进 argv ----------
 *
 * 旧实现把命令文本当最后一个参数递给 shell（`cmd /c "<命令>"`），三个真 bug：
 *   ① 两层转义后引号变形（`git commit -m "msg"` 必坏）；
 *   ② 换行被丢（`cmd /c "a\nb"` 只跑 a，b 静默消失）→ 多行命令根本不可能；
 *   ③ 中文路径在 .cmd 里按 GBK 读坏掉。
 * 现在改成写一个临时脚本再让 shell 执行它，所以下面这些用例断言的是：
 *   命令文本**不在** argv 里、而是落在 scriptText 上，并带上要窗口/留窗的标志。
 */

test('命令类型：不指定 shell 时按本机默认 shell（不是写死 cmd.exe）', () => {
  const win = buildOpenPlan({ platform: 'win32', type: 'cmd', target: 'npm run dev' })
  // 默认 shell 取 ComSpec（每台机器可能不同），所以断言「是 cmd 家族的某个绝对路径」，
  // 而不是写死 'cmd.exe' —— 写死会在换了 shell 的机器上假红。
  assert.equal(win.ok, true)
  assert.match(win.file, /cmd\.exe$/i)
  assert.equal(win.scriptText, 'npm run dev', '命令文本落在 scriptText，不进 argv')
  assert.equal(win.scriptKind, 'cmd')
  assert.deepEqual(win.args, [], '命令文本绝不能出现在 args 里')
  assert.equal(win.needsConsole, true, '不然命令跑在隐藏窗口里，等于点了没反应')
  assert.equal(win.keepOpen, true, '跑完要留住提示符，否则一秒结束的命令一闪就没')

  const mac = buildOpenPlan({ platform: 'darwin', type: 'cmd', target: 'npm run dev' })
  assert.match(mac.file, /\/(zsh|bash|sh)$/, 'mac 取 $SHELL，回落 zsh')
  assert.equal(mac.scriptKind, 'posix')
  assert.equal(mac.scriptText, 'npm run dev')
})

test('★ 默认 shell 永远返回绝对路径，不吐裸 cmd.exe', () => {
  // CI 跑在 Linux 上，没有 ComSpec：以前这里会漏出裸 'cmd.exe'，
  // 本地（Windows）看不出来，publish 工作流在 test 阶段挂掉（m50016）。
  const bare = defaultShellFor('win32', {})
  assert.match(bare, /^[A-Za-z]:[\\/].*cmd\.exe$/i, '没有 ComSpec 时必须回落 System32 绝对路径：' + bare)
  const sys = defaultShellFor('win32', { SystemRoot: 'D:\\Windows' })
  assert.match(sys, /^D:\\Windows\\System32\\cmd\.exe$/i, '要跟 SystemRoot 走：' + sys)
  // ComSpec 是绝对路径时照用
  assert.equal(
    defaultShellFor('win32', { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }),
    'C:\\Windows\\System32\\cmd.exe',
  )
  // ComSpec 只有裸名字时不可信，退回绝对路径
  assert.match(defaultShellFor('win32', { ComSpec: 'cmd.exe' }), /^[A-Za-z]:[\\/].*cmd\.exe$/i)
})

test('命令类型：指定 PowerShell 就按 PowerShell 落盘（ps1 + BOM）', () => {
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'cmd',
    target: 'Get-ChildItem',
    opener: { label: 'Windows PowerShell', cmd: 'powershell.exe', args: [] },
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.file, 'powershell.exe')
  assert.equal(plan.scriptKind, 'powershell')
  assert.equal(plan.scriptText, 'Get-ChildItem')
  assert.deepEqual(plan.args, [])
  // ps1 无 BOM 时 Windows PowerShell 5.1 按 ANSI 读，中文路径直接坏（实测）
  assert.equal(wrapScriptText('Get-ChildItem', 'powershell').bom, true)
})

// 这条原来是「双引号必须靠 verbatim 原样到达 cmd」的回归锁。改成脚本文件之后
// 引号**不再经过任何转义层**，所以判据也跟着变：命令文本原样存在 scriptText 里，
// 且计划明确**不开** verbatim（开了反而只剩害处，见 buildCommandPlan 注释）。
test('★ 命令里的双引号原样存进脚本，且不再需要 verbatim', () => {
  const target = 'git commit -m "fix: 一个带空格的说明"'
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'cmd',
    target,
    opener: { label: '命令提示符', cmd: 'C:\\WINDOWS\\System32\\cmd.exe', args: [] },
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.scriptText, target, '命令文本必须一字不改')
  assert.equal(plan.verbatim, false, '命令进了脚本文件，verbatim 已是负担')
})

// 多行：用户明确要求「命令类型也要支持换行的多行命令」。
// 换行在 argv 路线里必丢（实测 `cmd /c "a\nb"` 只跑 a），所以这条钉住
// 「换行原样留在 scriptText」，且 cmd 落盘时统一成 CRLF。
test('★ 多行命令：换行原样保留，cmd 落盘统一 CRLF 并加 chcp', () => {
  const multi = 'cd /d "D:\\a b"\r\necho 一\r\necho 二'
  const plan = buildOpenPlan({ platform: 'win32', type: 'cmd', target: multi })
  assert.equal(plan.ok, true)
  assert.equal(plan.scriptText, multi, '多行必须原样，不能被压成一行')

  const { body, bom } = wrapScriptText(plan.scriptText, 'cmd')
  assert.equal(bom, false)
  assert.match(body, /chcp 65001/, '中文 Windows 的 cmd 默认 GBK，不带这行中文路径必坏')
  assert.match(body, /^@echo off\r\n/, '不然窗口先滚三行回显')
  assert.ok(body.includes('echo 一\r\necho 二'), '行尾必须是 CRLF')
  assert.equal(/[^\r]\n/.test(body), false, '不能有裸 LF')
})

test('命令类型：多行里带 cmd 元字符与中文也照收（脚本文件不过转义层）', () => {
  const text = 'set "X=1"\r\nif "%X%"=="1" (echo 三)'
  const plan = buildOpenPlan({ platform: 'win32', type: 'cmd', target: text })
  assert.equal(plan.ok, true)
  assert.equal(plan.scriptText, text)
})

test('命令文本里的不可执行控制字符仍要挡（但 \\t \\n \\r 放行）', () => {
  assert.equal(isSafeCommandText('echo a\n echo b'), true, '换行必须放行')
  assert.equal(isSafeCommandText('echo a\techo b'), true, '制表符必须放行')
  assert.equal(isSafeCommandText('echo a\u0000b'), false, 'NUL 挡掉')
  assert.equal(isSafeCommandText('echo a\u0007b'), false, 'BEL 挡掉')
})

/**
 * ★ 裸路径补引号 —— 用户「命令类型打不开」的真根因。
 *
 * 用户原话（m41929）：「命令类型的明细,打不开,不管是指定powershell还是
 * git bash,还是命令行,都不行」。实况：他 7 条命令条目的正文就是一个 .bat 的
 * 绝对路径，而这些 .bat 在 `D:\Program Files\Startup Script\` 底下 —— 路径带空格。
 *
 * 命令类型是「文本原样落成脚本文件再交给 shell」，所以文本里没引号，脚本里就没
 * 引号。cmd 按空格切词，把 `D:\Program` 当命令名，实测报
 * `'D:\Program' is not recognized as an internal or external command`，
 * 标记文件一个都没写出来。加引号后同一个脚本 marker=True。
 *
 * 这几条同时钉住「只在该动的地方动」：已经有引号的、注释、不含空格的、
 * 压根不是路径的（多行脚本）一律原样，否则会把用户命令的语义改坏。
 */
test('★ cmd 裸路径补引号：带空格的 .bat 绝对路径（用户真 bug）', () => {
  const raw = 'D:\\Program Files\\Startup Script\\nacos.bat'
  assert.equal(quoteBarePathLines(raw), '"' + raw + '"')
  // 落进脚本正文时同样成立
  const { body } = wrapScriptText(raw, 'cmd')
  assert.ok(body.includes('"' + raw + '"'), '裸路径进 cmd 脚本必须带引号，否则在空格处被切断')
})

test('裸路径补引号：不该动的一个字都不动', () => {
  // 已经加引号
  assert.equal(quoteBarePathLines('"D:\\Program Files\\a.bat"'), '"D:\\Program Files\\a.bat"')
  // 不含空格：cmd 本来就认，别制造 diff
  assert.equal(quoteBarePathLines('D:\\no-space\\a.bat'), 'D:\\no-space\\a.bat')
  // 注释行
  assert.equal(quoteBarePathLines('rem D:\\Program Files\\a.bat'), 'rem D:\\Program Files\\a.bat')
  assert.equal(quoteBarePathLines(':: D:\\Program Files\\a.bat'), ':: D:\\Program Files\\a.bat')
  // 不是可执行后缀的路径（普通数据文件，cmd 不会试图执行它）
  assert.equal(quoteBarePathLines('type D:\\Program Files\\a.txt'), 'type D:\\Program Files\\a.txt')
  // 多行脚本原样
  const multi = 'cd "D:\\Program Files"\nls'
  assert.equal(quoteBarePathLines(multi), multi)
})

/**
 * PowerShell 的修法不一样，单列一条：`"C:\x.bat"` 在 PowerShell 里只是一个
 * 字符串表达式（把路径打到屏幕上），要执行必须 `& "C:\x.bat"`。
 * 补齐 `&` 之后，「带空格路径的 .bat」在 ps1 脚本里才真的会跑。
 */
test('★ PowerShell 裸路径：补引号还要补调用符 &，否则只是打印一个字符串', () => {
  const raw = 'D:\\Program Files\\Startup Script\\nacos.bat'
  assert.equal(fixPowerShellBarePaths(raw), '& "' + raw + '"')
  const { body, bom } = wrapScriptText(raw, 'powershell')
  assert.equal(bom, true)
  assert.ok(body.includes('& "' + raw + '"'))
})

test('PowerShell 裸路径：已有 & 的不重复加，注释不动', () => {
  const quoted = '& "D:\\Program Files\\a.bat"'
  assert.equal(fixPowerShellBarePaths(quoted), quoted)
  assert.equal(fixPowerShellBarePaths('# D:\\Program Files\\a.bat'), '# D:\\Program Files\\a.bat')
  assert.equal(fixPowerShellBarePaths('"D:\\Program Files\\a.bat"'), '"D:\\Program Files\\a.bat"')
  // start 后面那个空标题引号不能被当成「已加引号」的证据
  const started = 'start "" "D:\\Program Files\\a.exe"'
  assert.equal(fixPowerShellBarePaths(started), started)
})

/**
 * POSIX 家族（Git Bash / zsh / bash）的补引号 —— 和 cmd 那条**不是**同一件事。
 *
 * 用户原话（m41929）把 git bash 和 powershell 并列说「都不行」。cmd 只被「含空格」
 * 的路径坑到，POSIX shell 被**所有** Windows 路径坑到：反斜杠是它的转义符，
 * `D:\foo\bar.bat` 里的 `\f`/`\b` 会被吃掉。真机实测（Git Bash，探针 rnv-gb-quote）：
 *   - `C:\...\rnv-noSpace\demo.bat`（无空格，裸） → exit 127，反斜杠全丢
 *   - `'C:\...\demo.bat'`（单引号）              → exit 127，**单引号救不了**
 *   - `"C:\...\demo.bat"`（双引号）              → 脚本真跑，marker 写出 ✓
 * 所以这里必须是双引号，而且不看有没有空格。
 */
test('★ POSIX 裸路径补双引号：Git Bash 下无空格的 Windows 路径也要补', () => {
  const noSpace = 'C:\\Users\\me\\rnv-noSpace\\demo.bat'
  assert.equal(quoteWindowsPathsForPosix(noSpace), '"' + noSpace + '"')
  const withSpace = 'D:\\Program Files\\Startup Script\\nacos.bat'
  assert.equal(quoteWindowsPathsForPosix(withSpace), '"' + withSpace + '"')
  // 落进 POSIX 脚本正文时同样成立（Git Bash 选项走的是这一支）
  const { body, bom } = wrapScriptText(noSpace, 'posix')
  assert.equal(bom, false)
  assert.ok(body.includes('"' + noSpace + '"'), 'Git Bash 分支的裸路径必须带双引号，否则反斜杠被当转义符')
})

test('POSIX 补引号：该不动的一个字都不动', () => {
  // 已在双引号里 —— 不能变成 ""C:\..."" 
  assert.equal(quoteWindowsPathsForPosix('"D:\\Program Files\\a.bat"'), '"D:\\Program Files\\a.bat"')
  // 单引号里也不重复补（用户自己包了一层，尊重原文）
  assert.equal(quoteWindowsPathsForPosix("'D:\\Program Files\\a.bat'"), "'D:\\Program Files\\a.bat'")
  // 注释行
  assert.equal(quoteWindowsPathsForPosix('# D:\\Program Files\\a.bat'), '# D:\\Program Files\\a.bat')
  // 非可执行后缀
  assert.equal(quoteWindowsPathsForPosix('cat D:\\Program Files\\a.txt'), 'cat D:\\Program Files\\a.txt')
  // 不含 Windows 路径的纯 POSIX 命令原样
  const pure = 'npm run dev\nls -la'
  assert.equal(quoteWindowsPathsForPosix(pure), pure)
  // 已带引号的 cd 后面那段不被二次改写
  const cd = 'cd "D:\\Program Files\\x" && ls'
  assert.equal(quoteWindowsPathsForPosix(cd), cd)
})

/**
 * POSIX 的「跑完别关窗」。
 *
 * 用户原话（m41929）：「命令类型的明细,打不开,不管是指定powershell还是
 * git bash,还是命令行,都不行」。cmd 有 `/k`、PowerShell 有 `-NoExit`，
 * POSIX 家族两个都没有 —— 脚本读到底 shell 就退出，GUI 起的窗口跟着关，
 * 用户看到的就是一闪。真机实测（_probe-bash-stay.mjs）：`bash -l 脚本`
 * 和 `bash -l -i 脚本` 都是 bashAdded=0，脚本跑完进程就没了。
 */
test('★ POSIX 脚本末尾要 exec 交互 shell，否则窗口一闪就没', () => {
  const plan = buildOpenPlan({ platform: 'darwin', type: 'cmd', target: 'npm run dev' })
  assert.equal(plan.ok, true)
  const { body } = wrapScriptText(plan.scriptText, 'posix', { keepAlive: true })
  assert.match(body, /^npm run dev\n/, '用户的命令必须原样在最前面')
  assert.match(body, /exec "\$\{RNV_LAUNCH_PROG:-\$\{SHELL:-sh\}\}" -i/, '缺了这句，窗口跑完就关')
  // 三层兜底各管一个平台：Windows 上的 Git Bash 只有 RNV_LAUNCH_PROG（PATH 里未必有 bash），
  // mac/Linux 的 Terminal 只有 $SHELL，极端裁切环境连 $SHELL 都没有才落到 sh。
  assert.match(body, /RNV_LAUNCH_PROG/, 'Windows 上的 Git Bash 靠它重启自己')
  assert.match(body, /SHELL/, 'mac/Linux 靠系统声明的登录 shell')
  assert.match(body, /RNV_NO_KEEPALIVE/, '探针要能关掉它，否则永远等不到退出')
})

test('POSIX 落盘不带 keepAlive 时不该出现 exec 收尾（cmd / PowerShell 有自己的开关）', () => {
  for (const kind of ['cmd', 'powershell']) {
    const { body } = wrapScriptText('echo hi', kind, { keepAlive: true })
    assert.doesNotMatch(body, /rnv:keep-alive/, kind + ' 不该有 POSIX 收尾')
  }
  const off = wrapScriptText('echo hi', 'posix', { keepAlive: false })
  assert.doesNotMatch(off.body, /rnv:keep-alive/, '显式关掉时不能偷偷加')
})

test('★ 路径类型不开 verbatim（那样 Node 就不再给带空格的路径加引号）', () => {
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'folder',
    target: 'D:\\Program Files\\some dir',
    opener: { label: 'VS Code', cmd: 'D:\\Program Files\\Microsoft VS Code\\Code.exe', args: [] },
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.verbatim, undefined, '路径参数需要那层自动引号')
})

test('命令类型：指定一个不会执行命令的程序时明确报错，不猜', () => {
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'cmd',
    target: 'npm run dev',
    opener: { label: 'VS Code', cmd: 'Code.exe', args: [] },
  })
  assert.equal(plan.ok, false)
  assert.match(plan.error, /不会执行命令/)
})

test('planToCommand 带上 cwd，粘到终端里才是同一个目录', () => {
  const plan = {
    ok: true,
    file: 'cmd.exe',
    args: ['/k'],
    cwd: 'D:\\workspace\\deepseek',
  }
  assert.equal(planToCommand(plan), 'cd /d D:\\workspace\\deepseek && cmd.exe /k')
  // 带空格的目录必须加引号，否则粘进去就被切成两个参数
  assert.equal(
    planToCommand({ ok: true, file: 'cmd.exe', args: ['/k'], cwd: 'D:\\my work' }),
    'cd /d "D:\\my work" && cmd.exe /k',
  )
})

/* ---------------- %VAR% 兜底展开 ----------------
 *
 * 真 bug（2026-12-09，用户报「用 powershell 打开目录好像不行」）：
 * 库里存的打开程序可能是 App Paths 原样登记值 %SystemRoot%\...\PowerShell.exe。
 * execFile 不认 %VAR%，直接 ENOENT。openers.js 在产出候选时已经展开，
 * 但**旧记录**（装这个版本之前存的）还在库里，所以 buildOpenPlan 这层必须再兜一次。
 *
 * 为什么要单独测 buildOpenPlan 而不是只测 expandProgramPath：
 * 变异检查发现 M5（把 buildOpenPlan 里那三处展开改回裸 opener.cmd）**没有测试变红** ——
 * 说明之前只测了函数本身，没测「函数被接上了」。
 */
test('★ buildOpenPlan：opener.cmd 里的 %VAR% 会被展开（否则 execFile 直接 ENOENT）', () => {
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'folder',
    target: 'D:\\work',
    opener: { label: 'PowerShell', cmd: '%SystemRoot%\\system32\\WindowsPowerShell\\v1.0\\PowerShell.exe', args: [] },
  })
  assert.equal(plan.ok, true, JSON.stringify(plan))
  assert.ok(!/%[A-Za-z_]+%/.test(plan.file), 'file 里不能留 %VAR%：' + plan.file)
})

test('★ buildOpenPlan：url 与 file 类型同样要展开（三处都要，漏一处就有一个类型坏）', () => {
  const urlPlan = buildOpenPlan({
    platform: 'win32',
    type: 'url',
    target: 'https://example.com',
    opener: { label: 'X', cmd: '%ProgramFiles%\\X\\x.exe', args: [] },
  })
  assert.equal(urlPlan.ok, true)
  assert.ok(!/%[A-Za-z_]+%/.test(urlPlan.file), 'url 分支没展开：' + urlPlan.file)

  const filePlan = buildOpenPlan({
    platform: 'win32',
    type: 'file',
    target: 'D:\\work\\a.txt',
    opener: { label: 'X', cmd: '%ProgramFiles%\\X\\x.exe', args: [] },
  })
  assert.equal(filePlan.ok, true)
  assert.ok(!/%[A-Za-z_]+%/.test(filePlan.file), 'file 分支没展开：' + filePlan.file)
})

test('expandProgramPath：没有 % 的原样返回，空值不抛', () => {
  assert.equal(expandProgramPath('C:\\Windows\\System32\\cmd.exe'), 'C:\\Windows\\System32\\cmd.exe')
  assert.equal(expandProgramPath(''), '')
  assert.equal(expandProgramPath(null), '')
})

/* ---------------- 目录 + 终端：端到端拼出来的命令 ----------------
 *
 * 2026-12-09 真机跑过一遍（fake-ctx 调 dist/host.js 的 open?dryRun=1），
 * 这台机器上六个候选拼出来的分别是：
 *   cmd          cd /d D:\x && C:\WINDOWS\System32\cmd.exe /k
 *   PowerShell   cd /d D:\x && C:\WINDOWS\...\powershell.exe -NoExit
 *   wt           cd /d D:\x && ...\wt.exe -d D:\x
 *   devenv       "C:\...\devenv.exe" D:\x
 *   Code         "D:\...\Code.exe" D:\x
 *   explorer     C:\WINDOWS\explorer.exe D:\x
 *
 * 下面这几条把「目录不能被当命令文本喂给 shell」钉住 —— 一开始的错误实现是
 * 把它们都拼成 rundll32 url.dll,FileProtocolHandler D:\x，界面看着正常，
 * 点下去只是「用默认程序打开这个目录」，用户选终端等于没选。
 */
test('★ 目录 + 终端：走 cwd 而不是把目录拼进参数，且绝不退化成 rundll32', () => {
  const target = 'D:\\work\\proj'
  for (const cmd of [
    'C:\\WINDOWS\\System32\\cmd.exe',
    'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  ]) {
    const p = buildOpenPlan({ platform: 'win32', type: 'folder', target, opener: { cmd, args: [] } })
    assert.equal(p.ok, true, cmd + ' 应该能拼出计划')
    assert.ok(!/rundll32/i.test(p.file), cmd + ' 不该退化成 rundll32：' + p.file)
    assert.equal(p.cwd, target, cmd + ' 应该用 cwd 进目录')
    assert.ok(!(p.args || []).includes(target), cmd + ' 不该把目录又塞进 args')
  }
  // wt 单独测：它只认 -d，目录必须在 args 里（下面那条用例）
  const wtPlan = buildOpenPlan({
    platform: 'win32', type: 'folder', target,
    opener: { cmd: 'C:\\Users\\x\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe', args: [] },
  })
  assert.ok(!/rundll32/i.test(wtPlan.file), 'wt 也不该退化成 rundll32：' + wtPlan.file)
})

test('★ 目录 + wt：wt 只认 -d，所以它确实要把目录放进 args', () => {
  const target = 'D:\\work\\proj'
  const p = buildOpenPlan({ platform: 'win32', type: 'folder', target, opener: { cmd: 'C:\\x\\wt.exe', args: [] } })
  assert.equal(p.ok, true)
  assert.deepEqual(p.args.slice(0, 2), ['-d', target], 'wt 的目录必须走 -d：' + JSON.stringify(p.args))
})

test('★ 目录 + 编辑器：路径当参数，且不要 cwd（编辑器不靠 cwd 认项目）', () => {
  const target = 'D:\\work\\proj'
  const p = buildOpenPlan({ platform: 'win32', type: 'folder', target, opener: { cmd: 'D:\\Program Files\\Microsoft VS Code\\Code.exe', args: [] } })
  assert.equal(p.ok, true)
  assert.ok((p.args || []).includes(target) || (p.args || []).some((a) => String(a).includes('proj')), '目录应该作为参数传进去：' + JSON.stringify(p.args))
  assert.ok(!/rundll32/i.test(p.file), '不该退化成 rundll32')
})

/* ---------------- 命令类型 × 终端（2026-12-14，用户 m41929） ----------------
 *
 * 背景：用户原话「命令类型的明细,打不开,不管是指定 powershell 还是 git bash,
 * 还是命令行,都不行」+「也需要可以选择其他程序」。
 *
 * 真机查下来，cmd / powershell / git-bash 三条**都是通的**（探针三条全写出文件）；
 * 坏的是「用一个终端来跑」这一支 —— buildCommandPlan 里
 * `if (!shellKind(opener.cmd)) return { ok:false, error:'这个程序不会执行命令' }`
 * 把 wt / iTerm / Terminal / gnome-terminal 全部判死。而界面上给用户看的
 * 「命令用什么跑」候选，在 Windows 上就混着 wt。
 *
 * 下面钉住新契约：终端不是「不会执行命令」，而是「换个窗口，由它拉起 shell」。
 */

test('★ 命令 + 终端（wt）：不再判死，而是组成「终端 → shell → 脚本」三层', () => {
  const p = buildOpenPlan({
    platform: 'win32',
    type: 'cmd',
    target: 'echo hi > out.txt',
    opener: { cmd: 'C:\\Users\\x\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe', args: [], terminal: true },
  })
  assert.equal(p.ok, true, '选了 wt 不该报「这个程序不会执行命令」：' + p.error)
  assert.ok(p.terminal, '终端要单独记下来，由 scriptLaunchFor 组三层：' + JSON.stringify(Object.keys(p)))
  assert.ok(/wt\.exe$/i.test(p.terminal.cmd), '记的必须是用户选的那个终端：' + p.terminal.cmd)
  // shell 仍然是系统默认那个（选终端 = 选「在哪个窗口跑」，不是选语法）
  assert.ok(/cmd\.exe$/i.test(p.file), '终端那一支的 shell 取系统默认：' + p.file)
  // 终端自己开窗，不能再套 `cmd /c start` —— 那会多闪一个黑框，
  // 而且 wt 在 start 里拿到的参数会被再转义一层（实测丢 /k）
  assert.equal(p.needsConsole, false, '终端自己就是 GUI，不该再要控制台窗口')
  assert.equal(p.scriptKind, 'cmd')
  assert.equal(p.scriptText, 'echo hi > out.txt')
})

test('★ 命令 + 终端（mac 的 iTerm）：靠 terminal 标记认，不靠 isTerminal', () => {
  // mac 上终端的 cmd 是 `open`（启动 .app 的唯一正路），isTerminal('open') 恒 false。
  // 所以这里必须走 opener.terminal 这个显式标记 —— 只看名字会把 iTerm 判死。
  const p = buildOpenPlan({
    platform: 'darwin',
    type: 'cmd',
    target: 'ls -la',
    opener: { cmd: 'open', args: ['-a', 'iTerm2'], label: 'iTerm2', terminal: true },
  })
  assert.equal(p.ok, true, 'mac 上选 iTerm 不该报「这个程序不会执行命令」：' + p.error)
  assert.equal(p.terminal && p.terminal.cmd, 'open')
  assert.deepEqual(p.terminal.args, ['-a', 'iTerm2'], 'App 名要原样留着，terminalLaunchFor 靠它拼 open -a')
  // mac 的默认 shell 由 $SHELL 决定，不该是写死的 /bin/sh
  assert.ok(p.file && p.file !== 'cmd.exe', 'mac 上必须给出一个 POSIX shell：' + p.file)
})

test('★ 命令 + 真的不认命令的程序：仍然要明确报错，不许静默成功', () => {
  // 反面：这条守的是「别把报错放宽成什么都放行」。记事本接不了一段命令文本。
  const p = buildOpenPlan({
    platform: 'win32',
    type: 'cmd',
    target: 'echo hi',
    opener: { cmd: 'C:\\Windows\\notepad.exe', args: [] },
  })
  assert.equal(p.ok, false, '记事本不该被当成能执行命令的程序')
  assert.ok(/不会执行命令/.test(p.error), '报错要说清楚原因：' + p.error)
})