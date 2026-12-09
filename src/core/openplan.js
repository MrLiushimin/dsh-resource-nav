/**
 * 「用什么打开」的命令拼装 —— 纯函数。
 *
 * 为什么单独一层：这是唯一会真正启动子进程的地方，拼错了就是
 * 拿用户的路径去命令注入。所以这里只**产出计划**（可执行文件 + 参数数组），
 * 不执行；单测把三方平台 × 六种类型 × 默认/指定应用全部枚举断言一遍，
 * 不需要真的打开任何窗口。
 *
 * 安全边界（README 里也写了，别只看代码）：
 *   - 一律 execFile（参数数组），不走 shell，所以路径里的 & | > 不会被解释
 *   - Windows 上「系统默认程序打开」无法避开 cmd /c start（start 是 cmd 内建），
 *     因此对目标做白名单校验：scheme 只接受 http/https/file，禁止控制字符与
 *     cmd 元字符（& | < > ^ " %），并且参数用 execFile 逐项传，不拼字符串
 *   - 目标路径只取自保存的记录 / 用户当次的选择，不接受远端批量传任意路径执行
 */

/**
 * 展开注册表里那种 `%SystemRoot%\...` 形式的程序路径。
 *
 * 为什么拼装计划时**还要再展开一次**（候选那边已经展开过了）：
 * 库里存着用户之前选过的打开程序，那些记录可能是旧版本写进去的、
 * 也可能来自 hand-edit 的 state.json，值是带 %VAR% 的原串。execFile 不展开
 * 环境变量，拿原串 spawn 必 ENOENT —— 表现就是「点了没反应」。
 * 放在这一层是兜底：不管 cmd 从哪来，最后交给 execFile 的必须是真实路径。
 */
export function expandProgramPath(cmd) {
  return String(cmd || '')
    .replace(/%SystemRoot%/gi, process.env.SystemRoot || process.env.windir || 'C:\\Windows')
    .replace(/%ProgramFiles\(x86\)%/gi, process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)')
    .replace(/%ProgramFiles%/gi, process.env.ProgramFiles || 'C:\\Program Files')
    .replace(/%windir%/gi, process.env.windir || process.env.SystemRoot || 'C:\\Windows')
}

/** 各种类型在「系统默认」下应该走哪个命令 */
export function defaultOpenerFor(platform, type) {  if (platform === 'darwin') {
    // mac 上 .app 是**目录**，`open <路径>` 能开（LaunchServices 认），
    // 但如果目标是要传参数的可执行文件，open 就不合适了。
    // 这里统一用 open：它是 mac 上唯一「按系统关联打开」的入口，
    // app 类型给 open 加 -a 反而要求传应用名而不是路径，更容易出错。
    const base = { file: 'open', args: [] }
    if (type === 'app') base.preferApp = true
    return base
  }
  if (platform === 'win32') {
    if (type === 'url') return { file: 'cmd.exe', args: ['/c', 'start', ''] }
    // rundll32 的 FileProtocolHandler 就是 ShellExecute 的命令行入口：
    // 文件走关联程序、文件夹走资源管理器、网址走默认浏览器，一条命令全覆盖。
    // 比 `cmd /c start` 少一层引号地狱。
    return { file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler'] }
  }
  return { file: 'xdg-open', args: [] }
}

/** URL 白名单校验：只放 http/https/file，别的（javascript:、ms-msdt:、smb:…）一律拒 */
export function isSafeUrl(raw) {
  let u
  try {
    u = new URL(String(raw || '').trim())
  } catch {
    return false
  }
  if (!['http:', 'https:', 'file:'].includes(u.protocol)) return false
  // cmd.exe 的元字符 + 控制字符：出现在 URL 里没有正当理由
  if (/[&|<>^"%\u0000-\u001f]/.test(String(raw))) return false
  return true
}

/** 本地路径校验：拒绝控制字符与引号（引号会破坏 cmd 的参数边界） */
export function isSafePath(raw) {
  const s = String(raw || '')
  if (!s.trim()) return false
  if (s.includes('\u0000')) return false
  if (/[\u0001-\u001f]/.test(s)) return false
  return true
}

/**
 * 认得出来的终端 / shell 程序。
 *
 * 为什么要认它们：文件夹配一个终端当打开程序时，**不能把目录当参数传过去**。
 * `cmd.exe D:\work` 会报「不是内部或外部命令」，`powershell.exe D:\work` 报
 * 「不是可识别的 cmdlet」—— 两者都把目录当成脚本名去执行了。终端要的是
 * 「以这个目录为工作目录启动」，也就是 execFile 的 `cwd`，不是 argv。
 *
 * 判据按 exe 基名，不按完整路径：同一个终端会在很多位置出现（App Paths、
 * WindowsApps、Portable 版）。
 */
const TERMINAL_RE =
  /^(cmd|powershell|pwsh|wt|windowsterminal|bash|sh|zsh|fish|dash|ksh|git-bash|gitbash|conemu64?|conemu|mobaxterm|mintty|alacritty|wezterm-gui|windowsterminal|term|iterm2?|warp)$/i

/** 这个打开程序是不是一个终端 / shell */
export function isTerminal(cmd) {
  const base = String(cmd || '')
    .replace(/^"/, '')
    .replace(/^.*[\\/]/, '')
    .replace(/["']/g, '')
    .replace(/\.exe$/i, '')
    .trim()
  if (!base) return false
  return TERMINAL_RE.test(base)
}

/**
 * 「在这个目录开一个终端」的启动参数。
 *
 * 一律配 `cwd` 用，**不传路径参数**（理由见上）。交互参数按各终端的语法：
 *   cmd            /k          执行完不退出
 *   powershell     -NoExit
 *   pwsh           -NoExit
 *   Windows Terminal  -d        它自己认目录参数，且必须显式给
 *   bash / zsh      -i          交互式
 * 认不出来的终端给空数组 —— 给错参数比不给更糟（会直接报错退出）。
 */
export function terminalArgs(cmd, dir) {
  const base = String(cmd || '')
    .replace(/^"/, '')
    .replace(/^.*[\\/]/, '')
    .replace(/["']/g, '')
    .replace(/\.exe$/i, '')
    .toLowerCase()
  if (base === 'wt' || base === 'windowsterminal') return dir ? ['-d', dir] : []
  if (base === 'powershell' || base === 'pwsh') return ['-NoExit']
  if (base === 'cmd') return ['/k']
  if (base === 'bash' || base === 'zsh' || base === 'fish' || base === 'sh' || base === 'dash') return ['-i']
  return []
}

/**
 * 命令类型：这个 shell 怎么接一段命令文本。
 *
 * `cmd /c`、`powershell -Command`、`bash -lc` 三种语义不同，混用会静默出错
 * （比如拿 `-c` 喂 powershell，在 Windows 上会被当成 `-Command` 的缩写，
 * 但在某些版本里又会被当成未知参数）。所以显式列出，认不出来的返回 null ——
 * 调用方据此给出「这个程序不吃命令文本」的明确报错，而不是猜。
 *
 * @returns {{args:string[]} | null}  不含命令本身的参数前缀
 */
export function shellExecArgs(cmd) {
  const base = String(cmd || '')
    .replace(/^"/, '')
    .replace(/^.*[\\/]/, '')
    .replace(/["']/g, '')
    .replace(/\.exe$/i, '')
    .toLowerCase()
  if (!base) return null
  if (base === 'cmd') return { args: ['/c'] }
  if (base === 'powershell' || base === 'pwsh') {
    // -NoProfile 让每次结果一样；不加 -NoExit：命令跑完就该退出
    return { args: ['-NoProfile', '-Command'] }
  }
  if (base === 'bash' || base === 'zsh' || base === 'sh' || base === 'dash' || base === 'fish') {
    // -l 让 .bash_profile 里的 PATH 生效（mac 上不加往往找不到 brew 装的命令）
    return { args: base === 'fish' ? ['-c'] : ['-lc'] }
  }
  return null
}

/**
 * 拼一个打开计划。
 *
 * @param {object} input
 * @param {'win32'|'darwin'|'linux'} input.platform
 * @param {'url'|'file'|'folder'|'app'|'text'|'cmd'} input.type
 * @param {string} input.target         网址 / 路径 / 命令文本
 * @param {object|null} [input.opener]  指定打开方式 {label, cmd, args?}
 * @returns {{ok:true, file:string, args:string[]} | {ok:false, error:string}}
 */
export function buildOpenPlan({ platform, type, target, opener = null }) {
  const t = String(target ?? '').trim()
  if (!t) return { ok: false, error: '这一条没有填目标（网址 / 路径）' }

  if (type === 'text') return { ok: false, error: '文本类型的条目不需要打开，点一下就是复制' }
  if (type === 'cmd') {
    if (!isSafePath(t)) return { ok: false, error: '命令里有不可执行的字符' }
    // 指定了 shell 就用它，否则用平台默认。
    //
    // 「为什么要能指定 shell」：用户的机器上可能装了 cmd / PowerShell /
    // Git Bash / MobaXterm，而命令本身是按某个 shell 的语法写的（`set X=1`
    // 只有 cmd 认，`export X=1` 只有 POSIX shell 认）。写死 cmd 会让另一半
    // 命令悄悄跑错。
    if (opener && opener.cmd) {
      const sh = shellExecArgs(opener.cmd)
      if (!sh) {
        return {
          ok: false,
          error: '这个程序不会执行命令（只有 cmd / PowerShell / bash 这类 shell 可以）',
        }
      }
      // verbatim: true —— 命令文本必须**原样**交给 shell。
      //
      // 真 bug（2026-12-09 实测）：Node 在 Windows 上会给每个参数加一层
      // 命令行转义，双引号被写成 `\"`。PowerShell 认这种写法，但 cmd.exe 不认
      // —— 于是 `git commit -m "msg"`、`echo x > "D:\a b\f.txt"` 这类命令
      // 一律报「文件名、目录名或卷标语法不正确」，而用户看不出哪里错了。
      // 实测矩阵：同样的命令，加 windowsVerbatimArguments 后 cmd 正常、不加必坏。
      //
      // 为什么只给 cmd 类型开、别的地方不开：verbatim 同时关掉了 Node 的
      // 「参数里有空格就加引号」。文件/目录/网址那几类的参数就是路径本身，
      // 正好**需要**那层引号（`D:\Program Files\x`）；命令类型只有一个参数
      // 是整段命令文本，加引号反而把它变成一个畸形参数。
      return { ok: true, file: expandProgramPath(opener.cmd), args: [...(opener.args || []), ...sh.args, t], verbatim: true }
    }
    // 默认 shell 也一样要 verbatim：`cmd.exe /c "git commit -m \"x\""` 是同一个坑。
    if (platform === 'win32') return { ok: true, file: 'cmd.exe', args: ['/c', t], verbatim: true }
    return { ok: true, file: '/bin/sh', args: ['-c', t] }
  }

  if (type === 'url') {
    if (!isSafeUrl(t)) return { ok: false, error: '不是可打开的网址（只支持 http / https / file）' }
    if (opener && opener.cmd) {
      return { ok: true, file: expandProgramPath(opener.cmd), args: [...(opener.args || []), t] }
    }
    const d = defaultOpenerFor(platform, 'url')
    return { ok: true, file: d.file, args: [...d.args, t] }
  }

  // file / folder / app —— 都是本地路径
  if (!isSafePath(t)) return { ok: false, error: '路径里有不可用的字符' }

  if (opener && opener.cmd) {
    const cmd = expandProgramPath(opener.cmd)
    // 终端当打开程序：目录走 cwd，不当参数拼。
    //
    // `cmd.exe D:\work` 报「不是内部或外部命令」、`powershell.exe D:\work`
    // 报「不是可识别的 cmdlet」—— 两者都把目录当成脚本文件名。终端要的是
    // 「在这个目录里起来」，那是 execFile 的 cwd，不是 argv。这也是
    // 用户报「用 cmd 打开目录打不开」的根因。
    if (isTerminal(cmd) && type === 'folder') {
      const baseArgs = [...(opener.args || [])]
      const args = baseArgs.length ? baseArgs : terminalArgs(cmd, t)
      // needsConsole: 这一支必须**看得见窗口**，而 detached 的 spawn 拿不到
      // （DETACHED_PROCESS 不分配控制台，Windows 上会得到一个隐藏的）。
      // 由 host.js 的 runPlan 改走 `cmd /c start ""`。见那里的长注释。
      //
      // 只标终端这一支：`file` 类型配终端、以及各类 GUI 程序都不需要窗口，
      // 标上去反而会多闪一个 cmd 黑框。
      return { ok: true, file: cmd, args, cwd: t, needsConsole: true }
    }
    return { ok: true, file: cmd, args: [...(opener.args || []), t] }
  }

  if (type === 'app') {
    // 应用快捷方式：直接跑它自己，不经过「用什么打开」
    //
    // mac：`.app` 是**目录**包，execFile 一个目录必然 EACCES/ENOENT。
    // 正确做法是 `open -a <路径>`（-a 既认名字也认路径）。这是 mac 上
    // 「启动这个 app」唯一可靠的方式，所以这里单独分一支。
    if (platform === 'darwin') {
      return { ok: true, file: 'open', args: ['-a', t] }
    }
    if (platform === 'win32' && !t.toLowerCase().endsWith('.exe')) {
      // 允许非 exe（.lnk / .bat / 应用名），但这几种只能交给系统关联
      const d = defaultOpenerFor(platform, 'app')
      return { ok: true, file: d.file, args: [...d.args, t] }
    }
    if (platform !== 'win32' && platform !== 'darwin') {
      // Linux：.desktop / AppImage 情况太多，交给 xdg-open 更稳
      return { ok: true, file: 'xdg-open', args: [t] }
    }
    return { ok: true, file: t, args: [] }
  }

  const d = defaultOpenerFor(platform, type)
  return { ok: true, file: d.file, args: [...d.args, t] }
}

/**
 * 拼一个「在文件夹中显示」计划：打开资源所在目录，并尽量把它选中。
 *
 * 为什么不做成「打开所在目录」就完事：一个装满文件的目录里，
 * 用户还得自己找刚才点的那一条。Windows 的 explorer 支持 `/select,`
 * 直接选中，macOS 的 `open -R` 也是同一个意思，只有 Linux 没有标准做法，
 * 退化成打开父目录（如实说明，不假装支持）。
 *
 * @param {object} input
 * @param {'win32'|'darwin'|'linux'} input.platform
 * @param {'url'|'file'|'folder'|'app'|'text'|'cmd'} input.type
 * @param {string} input.target
 */
export function buildRevealPlan({ platform, type, target }) {
  const t = String(target ?? '').trim()
  if (!t) return { ok: false, error: '这一条没有填目标（网址 / 路径）' }

  if (type === 'url') return { ok: false, error: '网址没有「所在文件夹」' }
  if (type === 'text') return { ok: false, error: '文本片段没有「所在文件夹」' }
  if (type === 'cmd') return { ok: false, error: '命令没有「所在文件夹」' }
  if (type === 'app' && platform === 'win32' && /^[a-z]+:/i.test(t) && !/^file:/i.test(t)) {
    // 形如 shell:AppsFolder\... 或 steam:// 这类应用标识，没有可显示的目录
    return { ok: false, error: '这个应用没有可显示的文件夹' }
  }
  if (!isSafePath(t)) return { ok: false, error: '路径里有不可用的字符' }

  if (platform === 'win32') {
    // explorer 的退出码不可靠（开着窗口时也返回 1），调用方按 detached 处理
    return { ok: true, file: 'explorer.exe', args: ['/select,' + t] }
  }
  if (platform === 'darwin') return { ok: true, file: 'open', args: ['-R', t] }

  const parent = t.replace(/[\\/][^\\/]*$/, '') || '/'
  return { ok: true, file: 'xdg-open', args: [parent] }
}

/** 计划转成给人看的命令行（界面上「复制命令」用，不执行） */
export function planToCommand(plan) {
  if (!plan || !plan.ok) return ''
  const q = (s) => (/[\s"]/.test(s) ? '"' + String(s).replace(/"/g, '\\"') + '"' : String(s))
  const head = [plan.file, ...plan.args].map(q).join(' ')
  // cwd 不是命令行的一部分，但「复制命令」是给人拿去粘到终端里的 ——
  // 少了它，粘出来的命令会在**当前**目录跑，和这里点的不是一回事。
  if (plan.cwd) {
    const cd = /^win/i.test(plan.file) || /^[A-Za-z]:[\\/]/.test(plan.cwd) ? 'cd /d ' : 'cd '
    return cd + q(plan.cwd) + ' && ' + head
  }
  return head
}
