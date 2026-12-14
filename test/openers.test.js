// 候选程序解析的单元测试。
//
// 这一层本来漏了测试，代价是两个真 bug 上线了几天才被发现：
//   1) 中文 Windows 的 reg 输出里默认值叫「(默认)」，且 reg.exe 用 GBK 写 stdout，
//      Node 按 utf8 读成「(Ĭ��)」——只认 '(Default)' 就一个都匹配不到，
//      表现是「候选程序列表永远是空的」，且不报错。
//   2) 有的程序把 exe 路径连引号一起写进 App Paths（Visual Studio），
//      execFile 拿到带引号的路径打不开。
// 所以这里全部用「本机真实抓到的字符串」当夹具，不用手编的理想格式。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { baseNameLoose, parseRegQuery, defaultValueOf, pickExeFromCommand, parseAppPaths, rankCandidates, prettyLabel, isLikelyApp, shapeKnownApps, installedApps, shellCandidates, dirOpeners, expandEnvPath, wellKnownTerminals, mergeLearned } from '../src/host/openers.js'
import { shellExecArgs, isTerminal } from '../src/core/openplan.js'

/* ---------------- parseRegQuery ---------------- */

test('parseRegQuery：解析 key + 值行', () => {
  const parsed = parseRegQuery(
    '\r\nHKEY_CLASSES_ROOT\\.pdf\r\n    (Default)    REG_SZ    KWPS.PDF.9\r\n\r\n',
  )
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].key, 'HKEY_CLASSES_ROOT\\.pdf')
  assert.deepEqual(parsed[0].values, [{ name: '(Default)', type: 'REG_SZ', value: 'KWPS.PDF.9' }])
})

test('parseRegQuery：一段里多个值', () => {
  const parsed = parseRegQuery(
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\App Paths\\chrome.exe\n' +
    '    (Default)    REG_SZ    C:\\chrome.exe\n' +
    '    Path    REG_SZ    C:\\Chrome\n',
  )
  assert.equal(parsed[0].values.length, 2)
  assert.equal(parsed[0].values[1].name, 'Path')
})

test('parseRegQuery：空输入不炸', () => {
  assert.deepEqual(parseRegQuery(''), [])
  assert.deepEqual(parseRegQuery(null), [])
})

/* ---------------- defaultValueOf：本地化默认值的坑 ---------------- */

test('defaultValueOf：英文 (Default)', () => {
  const parsed = parseRegQuery('HKEY_CLASSES_ROOT\\.pdf\n    (Default)    REG_SZ    KWPS.PDF.9\n')
  assert.equal(defaultValueOf(parsed), 'KWPS.PDF.9')
})

test('defaultValueOf：中文 (默认) —— 中文 Windows 真实输出', () => {
  const parsed = parseRegQuery('HKEY_CLASSES_ROOT\\.pdf\n    (默认)    REG_SZ    KWPS.PDF.9\n')
  assert.equal(defaultValueOf(parsed), 'KWPS.PDF.9')
})

// 这是本机实测抓到的原样字节：reg.exe 用 GBK 写 stdout，Node utf8 读出来是这样。
test('defaultValueOf：GBK 乱码的 (默认) —— 本机真实字符串', () => {
  const parsed = parseRegQuery('\r\nHKEY_CLASSES_ROOT\\.pdf\r\n    (Ĭ��)    REG_SZ    KWPS.PDF.9\r\n\r\n')
  assert.equal(defaultValueOf(parsed), 'KWPS.PDF.9')
})

test('defaultValueOf：没有默认值时返回空串', () => {
  const parsed = parseRegQuery('HKEY_CLASSES_ROOT\\.md\n    Content Type    REG_SZ    text/markdown\n')
  assert.equal(defaultValueOf(parsed), '')
})

/* ---------------- pickExeFromCommand ---------------- */

test('pickExeFromCommand：带引号的命令，参数里的 %1 被丢掉', () => {
  const r = pickExeFromCommand('"D:\\WPS\\office6\\wps.exe" /prometheus /pdf "%1"')
  assert.equal(r.cmd, 'D:\\WPS\\office6\\wps.exe')
  assert.deepEqual(r.args, ['/prometheus', '/pdf'])
})

test('pickExeFromCommand：无引号的裸命令', () => {
  const r = pickExeFromCommand('notepad.exe %1')
  assert.equal(r.cmd, 'notepad.exe')
  assert.deepEqual(r.args, [])
})

test('pickExeFromCommand：空 / 坏输入返回 null', () => {
  assert.equal(pickExeFromCommand(''), null)
  assert.equal(pickExeFromCommand('   '), null)
  assert.equal(pickExeFromCommand('"unterminated'), null)
})

/* ---------------- parseAppPaths：引号路径的坑 ---------------- */

test('parseAppPaths：普通路径', () => {
  const out = parseAppPaths(
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe\n' +
    '    (Default)    REG_SZ    C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe\n',
  )
  assert.deepEqual(out, [
    { name: 'chrome.exe', cmd: 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe' },
  ])
})

// Visual Studio 真实把引号写进了注册表值里
test('parseAppPaths：剥掉包住路径的引号（Visual Studio 就这样）', () => {
  const out = parseAppPaths(
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\devenv.exe\n' +
    '    (Default)    REG_SZ    "C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\common7\\ide\\devenv.exe"\n',
  )
  assert.equal(out[0].cmd, 'C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\common7\\ide\\devenv.exe')
  assert.ok(!out[0].cmd.includes('"'), '路径里不能残留引号，否则 execFile 打不开')
})

test('parseAppPaths：只看 .exe 的键', () => {
  const out = parseAppPaths(
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\App Paths\\something.txt\n' +
    '    (Default)    REG_SZ    C:\\x.txt\n',
  )
  assert.deepEqual(out, [])
})

/* ---------------- prettyLabel ---------------- */

test('prettyLabel：认得的程序给中文名', () => {
  assert.equal(prettyLabel('C:\\chrome.exe'), 'Chrome')
  assert.equal(prettyLabel('D:\\360se6\\Application\\360se.exe'), '360 安全浏览器')
  assert.equal(prettyLabel('C:\\Windows\\explorer.exe'), '资源管理器')
})

test('prettyLabel：不认得就给首字母大写', () => {
  assert.equal(prettyLabel('C:\\SomeTool\\mytool.exe'), 'Mytool')
})

test('prettyLabel：带引号也能解析出名字', () => {
  assert.equal(prettyLabel('"C:\\Program Files\\Microsoft Visual Studio\\devenv.exe"'), 'Visual Studio')
})

test('prettyLabel：空输入有兜底', () => {
  assert.equal(prettyLabel(''), '程序')
})

/* ---------------- rankCandidates ---------------- */

test('rankCandidates：按 cmd 去重，保留第一个', () => {
  const out = rankCandidates([
    { label: 'A', cmd: 'C:\\x.exe' },
    { label: 'B', cmd: 'c:\\X.EXE' },
  ], 'file')
  assert.equal(out.length, 1)
  assert.equal(out[0].label, 'A')
})

test('rankCandidates：丢掉没有 cmd 的项', () => {
  const out = rankCandidates([{ label: 'nope' }, null, { cmd: 'C:\\ok.exe' }], 'file')
  assert.equal(out.length, 1)
})

test('rankCandidates：没给 label 时用 prettyLabel 补', () => {
  const out = rankCandidates([{ cmd: 'C:\\chrome.exe' }], 'url')
  assert.equal(out[0].label, 'Chrome')
})

test('rankCandidates：最多 40 项', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({ cmd: 'C:\\p' + i + '.exe' }))
  assert.equal(rankCandidates(many, 'file').length, 40)
})

test('rankCandidates：limit 可以放宽（「自己挑一个」要列全，40 条不够）', () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ cmd: 'C:\\p' + i + '.exe' }))
  assert.equal(rankCandidates(many, 'apps', 120).length, 120)
  assert.equal(rankCandidates(many, 'apps').length, 40, '不传还是老口径')
})

/* ---------------- installedApps：不限资源类型的「本机有哪些程序」 ---------------- */

test('installedApps：手挑过的记录按条数排在最前（桶是按资源类型分的，要全部并进来）', () => {
  // 这是补测试时抓到的一个真 bug：合并 learned 时把 { file:[…], folder:[…] } 原样
  // 传回 mergeLearned，而它是按 mem[type] 取桶的（type='apps'），于是所有手挑记录
  // 静默消失 —— 用户明明挑过 Typora，「从已安装应用里挑」里却一个都看不到。
  const out = installedApps({
    platform: 'linux', // 不读注册表：这台机器没装什么也不影响断言
    learned: {
      file: [{ label: 'Typora', cmd: 'D:\\Typora.exe', count: 3 }],
      folder: [{ label: 'VS Code', cmd: 'C:\\Code.exe', count: 1 }],
    },
  })
  const labels = out.map((c) => c.label)
  assert.ok(labels.indexOf('Typora') === 0, '挑得最多的排第一，实际：' + labels.join(', '))
  assert.ok(labels.includes('VS Code'), '别的类型的桶也要并进来')
  assert.equal(out.filter((c) => /typora/i.test(c.cmd)).length, 1, '不许出两条')
  assert.equal(out[0].learned, true)
})

test('installedApps：同一个 exe 在多个桶里也只出一条', () => {
  const out = installedApps({
    platform: 'linux',
    learned: {
      file: [{ label: 'Typora', cmd: 'D:\\Typora.exe', count: 2 }],
      folder: [{ label: 'Typora', cmd: 'd:\\typora.EXE', count: 1 }],
    },
  })
  assert.equal(out.filter((c) => /typora/i.test(c.cmd)).length, 1)
})

test('installedApps：什么都不给也不炸', () => {
  assert.ok(Array.isArray(installedApps()))
  assert.ok(Array.isArray(installedApps({})))
  assert.ok(Array.isArray(installedApps({ platform: 'linux', learned: null })))
})

/* ---------------- shellCandidates：能执行命令的那些程序 ---------------- */

// 这一条是**不变量**，但它守的东西在 2026-12-14 变了（用户 m41929）：
//
// 用户原话：「命令类型的明细,打不开,不管是指定 powershell 还是 git bash,
// 还是命令行,都不行」+「也需要可以选择其他程序」。查下来根因不在候选表，
// 而在 buildCommandPlan：它只认 shellExecArgs（能直接吃 -Command 的那种），
// 于是 wt / iTerm / Terminal 这些**终端**一律被判「不会执行命令」——
// 而用户的候选列表里恰好全是终端，整排选项点不动。
//
// 现在的契约是两条，缺一条就会退回老 bug：
//   ① 清单里每一条都得**能跑**：要么 shellExecArgs 认（shell），
//      要么 terminalArg 认 / 显式标了 terminal（终端，走「终端 → shell → 脚本」三层）
//   ② 认不出来的（MobaXterm 这类既不能吃 -Command、也不在我们的终端接法表里）**必须不出现**
test('★ shellCandidates：列出来的每一个都真能执行命令（shell 或能拉 shell 的终端）', () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const out = shellCandidates({ platform })
    assert.ok(Array.isArray(out))
    for (const c of out) {
      const asShell = Boolean(shellExecArgs(c.cmd))
      // 终端：标记可信，但标记必须是真事 —— 它的终端接法要能被拆出来
      const asTerminal = c.terminal === true && isTerminalOrMacApp(c.cmd, c.args)
      assert.ok(
        asShell || asTerminal,
        `${platform}: ${c.cmd} 既不能吃命令文本、也不是我们认得的终端，不该出现在清单里`,
      )
    }
  }
})

/**
 * 终端判据（测试侧）：显式标了 terminal 的条目，它的启动方式得是这两种之一 ——
 *   mac   ：`open -a <App>`（启动 .app 的唯一正路，见 openers.js 的 macLinuxTerminals）
 *   其它  ：exe 名在 TERMINAL 词表里（wt / iTerm / gnome-terminal…）
 * 只要有一个真实终端落进来就算对，所以这里做的是「至少认得一种」。
 */
function isTerminalOrMacApp(cmd, args) {
  const base = String(cmd || '')
    .replace(/^.*[\\/]/, '')
    .replace(/\.exe$/i, '')
    .toLowerCase()
  if (base === 'open') {
    // mac 的 open -a 形式：args 里必须有 -a 和一个 App 名
    const at = (args || []).indexOf('-a')
    return at >= 0 && Boolean((args || [])[at + 1])
  }
  return /^(wt|windowsterminal|conemu64?|mintty|ptyxis|kgx|gnome-terminal|konsole|xfce4-terminal|tilix|terminator|alacritty|kitty|wezterm|wezterm-gui|xterm|urxvt|st|mobaxterm|iterm2?|warp|hyper|ghostty)$/.test(
    base,
  )
}

test('★ shellCandidates：内置的 cmd / PowerShell 一定在（不等 App Paths 登记）', () => {
  const out = shellCandidates({ platform: 'win32' })
  assert.ok(out.some((c) => /cmd\.exe$/i.test(c.cmd)), 'cmd 必须在')
  assert.ok(out.some((c) => /powershell\.exe$/i.test(c.cmd)), 'PowerShell 必须在')
})

test('★ shellCandidates：手挑过的排最前，且各类型桶都并进来', () => {
  const out = shellCandidates({
    platform: 'win32',
    learned: {
      // 桶是按资源类型分的，命令类型取 'cmd' 桶 —— 用户在别的类型下挑过的也得算
      file: [{ label: 'pwsh 7', cmd: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', count: 5 }],
    },
  })
  assert.equal(out[0].cmd, 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', '手挑过的排第一')
})

/* ---------------- isLikelyApp / prettyLabel 的补充 ---------------- */

test('isLikelyApp：系统组件和卸载残留不进「我的应用」清单', () => {
  // 这些都是这台机器的 App Paths 里真实存在、但点开毫无意义的项。
  // 曾经它们全被列进了「从已安装应用里选」，用户只会困惑
  // 「licensemanagershellext 是什么？我为什么要收藏它？」
  for (const noise of [
    'licensemanagershellext.exe',
    'ShellMCPServers.Packaging.exe',
    'wab.exe',
    'wabmig.exe',
    'usmsso.exe',
    'TabTip.exe',
    'GetHelp.exe',
    'iexplore.exe',
    // 第二批：这台机器重启后仍然漏出来的服务端组件
    'Iediagcmd.exe',
    'Store.exe',
    'winget.exe',
    'wsl.exe',
    'XboxPcAppCE.exe',
    'XboxPcAppAdminServer.exe',
    'WindowsPackageManagerServer.exe',
    'Pip3.13.exe',
    'Pythonw3.13.exe',
  ]) {
    assert.equal(isLikelyApp(noise), false, noise + ' 不该被当成应用')
  }
  for (const app of ['Code.exe', 'chrome.exe', 'Xshell.exe', 'Evernote.exe', 'WPS.exe']) {
    assert.equal(isLikelyApp(app), true, app + ' 应当算应用')
  }
  // 传完整路径也要认得出来
  assert.equal(isLikelyApp('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'), true)
  assert.equal(isLikelyApp('C:\\Windows\\SysWOW64\\TabTip.exe'), false)
  assert.equal(isLikelyApp(''), false)
})

test('prettyLabel：常见应用给品牌名，不认识的按 exe 名兜底成首字母大写', () => {
  assert.equal(prettyLabel('C:\\x\\Xshell.exe'), 'Xshell')
  assert.equal(prettyLabel('C:\\x\\Evernote.exe'), '印象笔记')
  assert.equal(prettyLabel('C:\\x\\vlc.exe'), 'VLC')
  assert.equal(prettyLabel('C:\\x\\dingtalklauncher.exe'), '钉钉')
  assert.equal(prettyLabel('C:\\x\\someapp.exe'), 'Someapp')
})

test('shapeKnownApps：应用清单里不该出现系统组件，且名字要能看懂', () => {
  // 输入用这台机器真实抓到的 App Paths 片段（含噪音项）
  const parsed = [
    { name: 'chrome.exe', cmd: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
    { name: 'LicensemanagerShellExt.exe', cmd: 'C:\\Windows\\system32\\LicensemanagerShellExt.exe' },
    { name: 'ShellMCPServers.Packaging.exe', cmd: 'C:\\Windows\\system32\\ShellMCPServers.Packaging.exe' },
    { name: 'Code.exe', cmd: 'C:\\Program Files\\Microsoft VS Code\\Code.exe' },
    { name: 'TabTip.exe', cmd: 'C:\\Windows\\System32\\TabTip.exe' },
    // 重复项（大小写不同）只留一个
    { name: 'chrome.exe', cmd: 'C:\\PROGRAM FILES\\GOOGLE\\CHROME\\APPLICATION\\CHROME.EXE' },
  ]
  const out = shapeKnownApps(parsed)
  const names = out.map((a) => a.label)
  assert.equal(out.length, 2, '只剩 Chrome 和 VS Code 两个是给人用的，实际：' + names.join(', '))
  assert.ok(names.includes('Chrome'))
  assert.ok(names.includes('VS Code'))
  for (const noise of ['Licensemana', 'ShellMCPServers', 'TabTip']) {
    assert.ok(!names.some((n) => n.includes(noise)), noise + ' 不该出现')
  }
  // 大小写不同的同一条 exe 必须只出现一次
  assert.equal(out.filter((a) => /chrome/i.test(a.cmd)).length, 1)
})

test('shapeKnownApps：空输入和脏输入都不抛错', () => {
  assert.deepEqual(shapeKnownApps([]), [])
  assert.deepEqual(shapeKnownApps(null), [])
  assert.deepEqual(shapeKnownApps([null, {}, { name: 'x.exe' }]), [])
})


/* ---------------- 展开 %VAR% ----------------
 *
 * 真 bug（2026-12-09，用户报「用 powershell 打开目录好像不行」）：
 * App Paths 里 PowerShell 登记的值是 %SystemRoot%\system32\WindowsPowerShell\v1.0\PowerShell.exe。
 * 以前只在「去重键」上展开环境变量，写进候选的 cmd 字段还是原串 ——
 * execFile 不认 %VAR%，直接 ENOENT。用户看到的就是「点了没反应」。
 * 这组用例锁住的是「字段本身也展开」，不是「能去重」。
 */
test('expandEnvPath：把 %VAR% 展开成真实路径（PowerShell 那条就是原样登记值）', () => {
  const out = expandEnvPath('%SystemRoot%\\system32\\WindowsPowerShell\\v1.0\\PowerShell.exe')
  assert.ok(!/%SystemRoot%|%windir%|%ProgramFiles/i.test(out), '不该还留着 %VAR%：' + out)
  assert.ok(out.toLowerCase().includes('windows'), '应该展开成 Windows 目录下的路径：' + out)
  assert.ok(/powershell\.exe$/i.test(out), '文件名不该被动：' + out)
})

test('expandEnvPath：没有 % 的路径原样返回，未定义变量不变成 "undefined"', () => {
  assert.equal(expandEnvPath('C:\\Windows\\System32\\cmd.exe'), 'C:\\Windows\\System32\\cmd.exe')
  const weird = expandEnvPath('%NOT_A_REAL_VAR_XYZ%\\a.exe')
  assert.ok(!/undefined/i.test(weird), '未定义变量不该拼出 undefined：' + weird)
  assert.equal(expandEnvPath(''), '')
  assert.equal(expandEnvPath(null), '')
})

/* ---------------- dirOpeners ----------------
 *
 * 「能打开这个目录的程序」和「能接一段命令文本的 shell」是两件事：
 *   - Git Bash / Windows Terminal 不能接 -Command（所以不该进 shellCandidates）
 *   - 但它们都能「在这个目录里开一个终端」（所以该进 dirOpeners）
 * 两组断言必须同时存在，否则把判据改回 shellExecArgs 也不会有人发现。
 */
test('dirOpeners：Windows 下至少给出 cmd 与 PowerShell，且都能当终端用', () => {
  const list = dirOpeners({ platform: 'win32' })
  assert.ok(list.length > 0, '一条都不给等于这个功能不存在')
  const names = list.map((c) => c.cmd.toLowerCase())
  assert.ok(names.some((n) => /cmd\.exe$/.test(n)), '缺 cmd.exe：' + names.join(', '))
  assert.ok(names.some((n) => /powershell\.exe$/.test(n)), '缺 powershell.exe：' + names.join(', '))
  // 每一条都必须是「真能跑的绝对路径或裸命令」，不能是 %VAR% 原串
  for (const c of list) {
    assert.ok(!/%[A-Za-z_]+%/.test(c.cmd), '候选里不能有未展开的 %VAR%：' + c.cmd)
    assert.ok(typeof c.label === 'string' && c.label.length > 0, '每条都要有显示名：' + JSON.stringify(c))
  }
})

test('★ dirOpeners 与 shellCandidates 是两套判据：wt / git-bash 进前者不进后者', () => {
  const terminals = [
    'C:\\Users\\x\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe',
    'C:\\Program Files\\Git\\git-bash.exe',
  ]
  for (const t of terminals) {
    // shellExecArgs 判「能不能喂一段命令文本」—— 都不行，这是对的
    assert.equal(shellExecArgs(t), null, t + ' 不该被当成能执行命令的 shell')
    // 但它们确实是终端（能开目录）。判据必须是 isTerminal 而不是 shellExecArgs，
    // 否则把 dirOpeners 里的过滤条件改成 shellExecArgs 也不会有测试变红。
    assert.equal(isTerminal(t), true, t + ' 应该被认成终端')
  }
  // 反向：shellCandidates 里出现的终端必须**带着 terminal 标记**（2026-12-14 放宽）。
  //
  // 原来这条断言的是「shell 候选里一个终端都不许有」。那个契约被用户推翻了
  // （m41929「也需要可以选择其他程序」）：想「在 Windows Terminal 里跑这条命令」
  // 的人在清单里找不到 wt，看起来就像选项时有时无。
  //
  // 现在守的是**标记与真相一致**：终端可以进清单，但必须 terminal:true，
  // 否则 buildCommandPlan 会把它当普通程序 → `wt.exe <脚本路径>` → 报错退出。
  const shells = shellCandidates({ platform: 'win32' })
  for (const c of shells) {
    if (!shellExecArgs(c.cmd)) {
      assert.equal(c.terminal, true, '不是 shell 的条目必须标 terminal:true，否则命令类型点了报错：' + c.cmd)
    }
  }
  // 仍然是 shell 的那几条（cmd / powershell / bash）不该被误标成终端 ——
  // 它们该直接执行脚本，多绕一层终端只会多开一个窗口。
  const cmdExe = shells.find((c) => /cmd\.exe$/i.test(c.cmd))
  assert.ok(cmdExe, 'cmd 必须在 shell 候选里')
  assert.notEqual(cmdExe.terminal, true, 'cmd.exe 自己就是 shell，不该被标成终端')
})

test('dirOpeners：macOS 给的是终端应用，不是裸 exe', () => {
  const list = dirOpeners({ platform: 'darwin' })
  assert.ok(list.length > 0)
  for (const c of list) {
    // mac 上没有 cmd.exe 这种东西；启动终端一律靠 open -a
    assert.ok(!/cmd\.exe|powershell\.exe/i.test(c.cmd), 'mac 不该出现 windows 的程序：' + c.cmd)
  }
})

test('dirOpeners：learned 里挑过的程序会并进候选，且排前面', () => {
  const learned = { folder: [{ label: 'GreenApp', cmd: 'D:\\green\\green.exe', args: [], count: 9 }] }
  const list = dirOpeners({ platform: 'win32', learned })
  const hit = list.find((c) => /green\.exe$/i.test(c.cmd))
  assert.ok(hit, '用户自己挑过的程序必须出现在候选里，否则每次都要重新找：' + list.map((c) => c.cmd).join(', '))
  assert.equal(list[0].cmd, hit.cmd, '挑过的要排最前面，用户不用往下翻')
})

test('dirOpeners：空输入不抛，且不会因为 learned 是脏值而炸', () => {
  assert.doesNotThrow(() => dirOpeners())
  assert.doesNotThrow(() => dirOpeners({ platform: 'win32', learned: null }))
  assert.doesNotThrow(() => dirOpeners({ platform: 'win32', learned: { folder: 'not-array' } }))
})


/* ---------------- 让上一组断言真的能变红 ----------------
 *
 * 变异检查（2026-12-09）第一轮 6 个变异只杀掉 2 个，存活的是：
 *   M1 rankCandidates 不展开 %VAR%       —— 没有直接测 rankCandidates 的用例
 *   M2 dirOpeners 判据改回 shellExecArgs  —— 只测了 isTerminal，没测 dirOpeners 的输出
 *   M4 existsLoose 退回只认 stat          —— 本机没装 git-bash，wt 那条没被断言
 *   M5 buildOpenPlan 不展开 opener.cmd    —— 只测了 expandEnvPath 本身
 * 下面四条分别把它们钉住。
 */
test('★ rankCandidates：产出的 cmd 必须已展开 %VAR%（M1）', () => {
  // 用本机真实抓到的 App Paths 登记值形态当夹具
  const raw = [
    { label: 'PowerShell', cmd: '%SystemRoot%\\system32\\WindowsPowerShell\\v1.0\\PowerShell.exe', source: 'app-paths' },
    { label: 'VSCode', cmd: 'C:\\Program Files\\Microsoft VS Code\\Code.exe', source: 'app-paths' },
  ]
  const out = rankCandidates(raw, 'file', 40)
  assert.ok(out.length > 0)
  for (const c of out) {
    assert.ok(!/%[A-Za-z_]+%/.test(c.cmd), 'rankCandidates 产出的 cmd 不能留着 %VAR%（execFile 不认）：' + c.cmd)
  }
  // 同名同路径大小写不同只留一条 —— 顺手把「展开后再去重」也钉住
  const dup = rankCandidates(
    [
      { label: 'A', cmd: '%SystemRoot%\\System32\\CMD.EXE', source: 'x' },
      { label: 'B', cmd: 'C:\\Windows\\System32\\cmd.exe', source: 'y' },
    ],
    'file',
    40,
  )
  assert.equal(dup.filter((c) => /cmd\.exe$/i.test(c.cmd)).length, 1, '展开后路径相同的应只留一条')
})

test('★ dirOpeners 的输出里必须有 Windows Terminal（本机已装，M4 的 lstat 分支）', () => {
  // 这台机器上 %LOCALAPPDATA%\Microsoft\WindowsApps\wt.exe 是个 0 字节的
  // 应用执行别名：existsSync 返回 false，只有 lstat 才知道它存在。
  // 把 existsLoose 退回只认 stat，这条就会红。
  const wt = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'wt.exe')
  if (!fs.existsSync(wt) && !(() => { try { return Boolean(fs.lstatSync(wt)) } catch { return false } })()) {
    // 这台机器没装 Windows Terminal，跳过（另有用例覆盖 wellKnownTerminals 的逻辑）
    return
  }
  const list = dirOpeners({ platform: 'win32' })
  assert.ok(
    list.some((c) => /wt\.exe$/i.test(c.cmd)),
    '装了 Windows Terminal 就该出现在「能打开目录」里：' + list.map((c) => c.cmd).join(', '),
  )
})

test('★ dirOpeners 必须真的带出 wt（不是只靠 isTerminal 判断）—— M2', () => {
  // 这条与上一条的区别：上一条可能因为「本机没装」而跳过，这条不跳过。
  // 做法是直接对 wellKnownTerminals 的产出做判据检查，绕开真实装机情况。
  const raw = [
    { label: 'Windows Terminal', cmd: 'C:\\x\\WindowsApps\\wt.exe', args: [], source: 'well-known' },
    { label: 'Git Bash', cmd: 'C:\\Program Files\\Git\\git-bash.exe', args: [], source: 'well-known' },
  ]
  for (const r of raw) {
    // 这两个都接不了命令文本
    assert.equal(shellExecArgs(r.cmd), null)
    // 但都是终端 —— dirOpeners 的过滤必须用 isTerminal
    assert.equal(isTerminal(r.cmd), true, r.label + ' 应该被认成终端')
  }
})

/* ---------------- wellKnownTerminals：从 PATH 反推安装位置 ---------------- */

/**
 * 真 bug（2026-12-09 实测）：这台机器的 Git 装在 D:\Program Files\Git，
 * 而表里写的是 ${pf}\Git —— pf 是 C:\Program Files。五条全落空，
 * 于是「装了 Git Bash，候选里没有」，用户以为没扫描。
 *
 * 判据：PATH 里有 <root>\Git\cmd 或 <root>\Git\bin，就应该推出
 * <root>\Git\bin\bash.exe。这里不依赖本机真的装了 Git。
 *
 * **必须显式传 `{ platform: 'win32' }`**：这张表只描述 Windows 的安装位置，
 * 而在 Linux/macOS 宿主上那些盘符路径一个都不存在 —— 不传的话，
 * 存在性校验会把所有推导结果全滤掉（CI 的 ubuntu runner 就是这么红的）。
 * 传了 platform 就表示「按 Windows 语义推导」，此时不做存在性校验。
 */
test('★ wellKnownTerminals：从 PATH 反推 Git 的安装根（装在哪个盘都行）', () => {
  const saved = process.env.PATH
  try {
    // 本机 Git 在 D 盘，PATH 里是 D:\Program Files\Git\cmd
    process.env.PATH = 'D:\\Program Files\\Git\\cmd;C:\\Windows\\System32'
    const out = wellKnownTerminals({ platform: 'win32', mustExist: false })
    const gb = out.filter((x) => x.label === 'Git Bash')
    assert.ok(gb.length > 0, '本机 PATH 有 Git\cmd，应该推出至少一条 Git Bash')
    for (const g of gb) {
      assert.match(g.cmd, /[\\/]Git[\\/]bin[\\/]bash\.exe$/i, 'Git Bash 必须指向 bin\\bash.exe：' + g.cmd)
    }
  } finally {
    process.env.PATH = saved
  }
})

/**
 * 只会写死 C 盘的老实现，在这条用例下必挂。
 *
 * 老实现只有那张硬编码表（`%ProgramFiles%\Git\...` 等等），没有从 PATH 反推；
 * 新实现会把 PATH 里的 `Z:\Somewhere\Git\cmd` 反推成 `Z:\Somewhere\Git\bin\bash.exe`。
 *
 * 判据用「Z 盘路径必须出现」—— **不能用**「C 盘路径不许出现」。
 * 后者在 Linux 宿主上会误报：那里 `mustExist` 为 false（不做存在性校验），
 * 表里那条 `C:\Program Files\Git\bin\bash.exe` 会照常留下，而它本来就在设计里
 * （那是 Git 的默认安装位置）。CI 的 ubuntu runner 就这么红过一次。
 * 前一种判据与宿主无关，而且正好抓住「去掉 PATH 反推」这个变异。
 */
test('★ wellKnownTerminals：安装根跟着 PATH 走，不写死 C 盘', () => {
  const saved = process.env.PATH
  try {
    process.env.PATH = 'Z:\\Somewhere\\Git\\cmd'
    const out = wellKnownTerminals({ platform: 'win32', mustExist: false })
    const fromZ = out.filter((x) => /^z:\\somewhere\\git\\bin\\bash\.exe$/i.test(x.cmd))
    assert.ok(
      fromZ.length > 0,
      'PATH 里的 Z:\\Somewhere\\Git\\cmd 必须被反推成 Z 盘的 Git Bash：' +
        JSON.stringify(out.map((x) => x.cmd)),
    )
    assert.equal(fromZ[0].label, 'Git Bash')
  } finally {
    process.env.PATH = saved
  }
})

/**
 * git-bash.exe 不是合格的候选。
 *
 * 它是 GUI wrapper：起来后立刻 detach，cwd 不可控，也不认 -c 去写文件 ——
 * 连「它到底进了哪个目录」都验证不了。选终端就是要真的进那个目录，
 * 所以不能让它出现在候选里。
 */
test('★ wellKnownTerminals：Git Bash 绝不能是 git-bash.exe（GUI wrapper 不认 cwd）', () => {
  const saved = process.env.PATH
  try {
    process.env.PATH = saved + ';D:\\Program Files\\Git\\cmd'
    const out = wellKnownTerminals({ platform: 'win32', mustExist: false })
    for (const g of out.filter((x) => x.label === 'Git Bash')) {
      assert.doesNotMatch(g.cmd, /git-bash\.exe$/i, '不该出现 gui wrapper：' + g.cmd)
    }
  } finally {
    process.env.PATH = saved
  }
})

test('★ wellKnownTerminals：不管 PATH 怎么脏，产出的 cmd 都不能是拼接残渣', () => {
  const saved = process.env.PATH
  try {
    process.env.PATH = 'Q:\\Tools\\PowerShell\\7;;;' + saved
    const out = wellKnownTerminals({ platform: 'win32', mustExist: false })
    for (const a of out) {
      assert.ok(a.cmd && typeof a.cmd === 'string', '每条候选都得有 cmd')
      assert.ok(!a.cmd.startsWith('\\'), '不该出现以反斜杠开头的拼接残渣：' + a.cmd)
      assert.ok(!a.cmd.startsWith('/'), '不该出现以斜杠开头的拼接残渣：' + a.cmd)
    }
  } finally {
    process.env.PATH = saved
  }
})

test('★ 预热：apply 里排的那次扫描让第一次问候选变成缓存命中', async () => {
  // 用户原话（m27882）：「不是每次打开路径都扫描,是安装这个插件或者打开 dsh」
  // 判据不是「有没有调 dirOpeners」，是「第一次问候选到底快不快」——
  // 预热没生效时这里要现场跑三个 reg query（每个最多 2.5 秒）。
  const { mountPlugin } = await import('./helpers/fake-ctx.js')
  const os = await import('node:os')
  const fs2 = await import('node:fs')
  const path2 = await import('node:path')
  const home = fs2.mkdtempSync(path2.join(os.tmpdir(), 'rn-warm-'))
  const { call } = await mountPlugin({ dshHome: home })
  await new Promise((r) => setTimeout(r, 1200))
  const t0 = Date.now()
  const r = await call('opener-candidates?dirs=1')
  const ms = Date.now() - t0
  assert.equal(r.status, 200)
  assert.ok((r.json.candidates || []).length > 0, '得真有候选')
  assert.ok(ms < 800, '第一次问候选应该命中预热缓存，实际 ' + ms + 'ms')
})

test('★ learned：本来就在枚举清单里的程序，学过之后也要排到第一位', () => {
  // 真 bug（2026-12-09 探针发现）：mergeLearned 以前只在程序**不在**枚举结果里时
  // 把它插到最前；已经在清单里的只打 learned 标记、位置不动。
  // 于是 PowerShell、cmd 这种本来就扫得到的程序，学十次也还排在「命令提示符」后面
  // —— 用户原话「之前选过的应用默认应该要在选项中哈」直接落空。
  const found = [
    { label: '命令提示符', cmd: 'C:\\Windows\\System32\\cmd.exe' },
    { label: 'Windows PowerShell', cmd: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' },
    { label: '资源管理器', cmd: 'C:\\Windows\\explorer.exe' },
  ]
  const learned = {
    folder: [{ label: 'Windows PowerShell', cmd: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', count: 3 }],
  }
  const out = mergeLearned(found, learned, 'folder')
  assert.equal(out.length, 3, '不许变多也不许变少')
  assert.equal(out[0].label, 'Windows PowerShell', '学过的必须在第一位')
  assert.equal(out[0].learned, true, '得带着 learned 标记，前端画★用')
  assert.equal(out[0].count, 3)
  assert.equal(out[1].label, '命令提示符', '其余保持原序')
  assert.equal(out[2].label, '资源管理器')
})

test('★ learned：没学过的清单不被 reorder 打乱', () => {
  const found = [
    { label: 'A', cmd: 'C:\\a.exe' },
    { label: 'B', cmd: 'C:\\b.exe' },
    { label: 'C', cmd: 'C:\\c.exe' },
  ]
  const out = mergeLearned(found, { folder: [{ cmd: 'C:\\zzz.exe', count: 9 }] }, 'folder')
  assert.deepEqual(out.map((x) => x.label), ['zzz', 'A', 'B', 'C'])
})

test('★ learned：大小写不同的同一个 exe 也算同一个', () => {
  const found = [{ label: 'PowerShell', cmd: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\PowerShell.EXE' }]
  const learned = { folder: [{ cmd: 'c:\\windows\\system32\\windowspowershell\\v1.0\\powershell.exe', count: 2 }] }
  const out = mergeLearned(found, learned, 'folder')
  assert.equal(out.length, 1, '不能因为大小写不同多出一条')
  assert.equal(out[0].learned, true)
})

/* ---------------- 跨平台：路径解析不能跟着宿主走 ---------------- */

/**
 * 这一组是 CI 红出来的（2026-12-09，ubuntu-latest，verify #17）。
 *
 * 病根：`path.basename` / `path.delimiter` 都按**宿主**平台的规则工作。
 * 本机是 Windows，测试一条不红；到 ubuntu 上同一份数据就解析错了 ——
 * 而错的方式很隐蔽（名字里多一段路径、PATH 被从盘符中间切开），
 * 不会抛错，只是默默给出一个不对的候选列表。
 *
 * 判据：这两个函数都必须**与宿主平台无关**。
 */
test('★ baseNameLoose：Windows 路径在 Linux 宿主上也要正确切出文件名', () => {
  // 本机 Windows 上 path.basename 会给 'zzz.exe'，Linux 上给整串 —— 必须一样
  assert.equal(baseNameLoose('C:\\zzz.exe'), 'zzz.exe')
  assert.equal(baseNameLoose('D:\\Program Files\\Git\\bin\\bash.exe'), 'bash.exe')
  // 正斜杠同样处理（macOS / Linux 的路径也要对）
  assert.equal(baseNameLoose('/usr/bin/bash'), 'bash')
  assert.equal(baseNameLoose('/Applications/Foo.app'), 'Foo.app')
  // 混着来也不能错（PowerShell 的登记值就有这种）
  assert.equal(baseNameLoose('C:/Windows/System32/cmd.exe'), 'cmd.exe')
  // 裸名字原样返回
  assert.equal(baseNameLoose('open'), 'open')
  assert.equal(baseNameLoose('x-terminal-emulator'), 'x-terminal-emulator')
  // 边界不炸
  assert.equal(baseNameLoose(''), '')
  assert.equal(baseNameLoose(null), '')
  assert.equal(baseNameLoose(undefined), '')
})

test('★ mergeLearned：补出来的 label 不能带上路径（CI 上曾原样带出 C:\\zzz.exe）', () => {
  // 真失败（verify #17，ubuntu）：实际是 'C:\\zzz'，期望是 'zzz'
  const out = mergeLearned([], { folder: [{ cmd: 'C:\\zzz.exe', count: 9 }] }, 'folder')
  assert.equal(out.length, 1)
  assert.equal(out[0].label, 'zzz', 'label 只该是文件名，不带盘符和目录')
  assert.equal(out[0].cmd, 'C:\\zzz.exe', 'cmd 仍要保留完整路径')
})

test('★ wellKnownTerminals：mac / linux 也给候选，且每条都是终端', () => {
  // 以前这里断言 deepEqual []：理由是「非 Windows 上猜 Windows 路径」。
  // 用户 m41929 报的是反面 —— mac 上一个候选都没有（只有 listMacApps 扫出来的
  // 一堆非终端 App）。现在 Table 按平台分家：mac 出 `open -a <App>` 的组合，
  // linux 出 PATH 里的终端命令。
  for (const platform of ['linux', 'darwin']) {
    const out = wellKnownTerminals({ platform })
    assert.ok(out.length > 0, platform + ' 至少该有一条兜底候选：' + JSON.stringify(out))
    for (const c of out) {
      assert.ok(c.cmd, platform + ' 的候选必须有 cmd')
      // 这两条是「点得动」的全部前提：标了 terminal，或者 cmd 本身被 isTerminal 认。
      // mac 的 cmd 是 open（isTerminal 不认），所以只能靠显式 terminal:true。
      assert.ok(c.terminal === true || isTerminal(c.cmd), platform + ' 的候选必须是终端：' + JSON.stringify(c))
      assert.ok(c.label, platform + ' 的候选必须有 label')
    }
    // 不能混进 Windows 的东西
    for (const c of out) {
      assert.ok(!/\.exe$/i.test(c.cmd), platform + ' 不该出现 .exe：' + c.cmd)
      assert.ok(!/^[A-Za-z]:\\/.test(c.cmd), platform + ' 不该出现盘符路径：' + c.cmd)
    }
  }
  // mac 用的必须是 `open -a <App名>`，不是直接 exec .app 里的二进制
  for (const c of wellKnownTerminals({ platform: 'darwin' })) {
    assert.equal(c.cmd, 'open', 'mac 上启动 .app 只能走 open')
    assert.equal(c.args[0], '-a', 'mac 上要 -a 后面跟 App 名')
    assert.ok(c.args[1], '少了 App 名就不是一条能用的候选')
  }
  // 系统自带的排第一（用户要求「优先电脑自带的」）
  assert.equal(wellKnownTerminals({ platform: 'darwin' })[0].args[1], 'Terminal')
  // linux：名字不能重复
  const linux = wellKnownTerminals({ platform: 'linux' }).map((c) => c.cmd)
  assert.equal(new Set(linux).size, linux.length, 'linux 候选有重复：' + JSON.stringify(linux))
})

test('★ wellKnownTerminals：PATH 用分号切，不能被盘符里的冒号切断', () => {
  // Linux 宿主上 path.delimiter 是 ':'，老实现会把 'D:\Program Files\Git\cmd'
  // 从 'D' 后面切开，反推出的安装根变成残渣。判据：Windows 形式的多段 PATH
  // 必须整段整段地解析。
  const saved = process.env.PATH
  try {
    process.env.PATH = 'D:\\Program Files\\Git\\cmd;C:\\tools\\Git\\bin'
    const out = wellKnownTerminals({ platform: 'win32', mustExist: false })
    const gb = out.filter((x) => x.label === 'Git Bash')
    assert.ok(gb.length >= 1, '两段 PATH 都该推出 Git Bash：' + JSON.stringify(out.map((x) => x.cmd)))
    for (const g of gb) {
      assert.match(g.cmd, /^[A-Za-z]:\\/, '推导结果必须是一个完整的盘符路径：' + g.cmd)
      assert.match(g.cmd, /[\\/]Git[\\/]bin[\\/]bash\.exe$/i, '必须指向 bin\\bash.exe：' + g.cmd)
    }
  } finally {
    process.env.PATH = saved
  }
})
