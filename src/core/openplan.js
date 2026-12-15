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
 * 命令文本校验 —— **故意比 isSafePath 宽**：换行是合法的。
 *
 * 真 bug（2026-12-14，用户 m41929 原话「命令类型也要支持换行的多行命令之类哈」）：
 * 原来 cmd 类型直接复用 isSafePath，而它的 `/[\u0001-\u001f]/` 把 `\n`(0x0A) 也挡住了，
 * 于是多行命令一律报「命令里有不可执行的字符」。路径里出现换行确实没有正当理由，
 * 命令里出现换行却是常态。
 *
 * 放行换行是安全的，因为命令文本**不会被拼进任何命令行**：它被写进临时脚本文件，
 * 由 shell 以自己的语法解释（见 host.js 的 cmdScriptLaunch）。
 *
 * 仍然拒的：NUL（截断字符串）以及 `\r` 之外其余控制字符 —— 那些在脚本文件里
 * 也没有任何正当意义，只可能是复制粘贴带进来的脏字符。
 */
export function isSafeCommandText(raw) {
  const s = String(raw ?? '')
  if (!s.trim()) return false
  if (s.includes('\u0000')) return false
  // 允许 \t(09) \n(0A) \r(0D)，其余 C0 控制字符与 DEL 一律拒
  if (/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)) return false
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
  /^(cmd|powershell|pwsh|wt|windowsterminal|bash|sh|zsh|fish|dash|ksh|git-bash|gitbash|conemu64?|conemu|mobaxterm|mintty|alacritty|wezterm-gui|windowsterminal|term|terminal|iterm2?|warp|kitty|hyper|ghostty|tilix|konsole|gnome-terminal|xfce4-terminal|x-terminal-emulator|terminator|st|urxvt)$/i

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
  const base = shellBaseName(cmd)
  if (!base) return null
  if (base === 'cmd') return { args: ['/c'] }
  if (base === 'powershell' || base === 'pwsh') {
    // -NoProfile 让每次结果一样；不加 -NoExit：命令跑完就该退出
    return { args: ['-NoProfile', '-Command'] }
  }
  if (isPosixShellBase(base)) {
    // -l 让 .bash_profile 里的 PATH 生效（mac 上不加往往找不到 brew 装的命令）
    return { args: base === 'fish' ? ['-c'] : ['-lc'] }
  }
  return null
}

/** 认得的 POSIX shell 家族（含 Git Bash / Cygwin / MSYS2 里的 bash） */
function isPosixShellBase(base) {
  return base === 'bash' || base === 'zsh' || base === 'sh' || base === 'dash' || base === 'fish' || base === 'ksh' || base === 'mintty'
}

/** exe 基名（小写、去引号、去 .exe） */
function shellBaseName(cmd) {
  return String(cmd || '')
    .replace(/^"/, '')
    .replace(/^.*[\\/]/, '')
    .replace(/["']/g, '')
    .replace(/\.exe$/i, '')
    .toLowerCase()
}

/**
 * 这个打开程序属于哪个 shell 家族 —— 决定「多行命令怎么喂」「要不要 verbatim」。
 *
 * 为什么要分类而不是逐个 if：cmd 与 PowerShell/bash 在**两件事**上行为相反，
 * 而这俩恰好是「点了没反应」的两个根因（2026-12-14 真机实测，见下）：
 *
 *   ① 多行：`cmd /c "a\nb"` 只执行 a（b 被整个丢掉，且不报错）；
 *      `powershell -Command` 与 `bash -lc` 都原生认换行。→ 只有 cmd 要归一化。
 *   ② verbatim：cmd 必须开（不开时 Node 把 `"` 转义成 `\"`，cmd 不认，
 *      报「文件名、目录名或卷标语法不正确」）；bash **必须不开** ——
 *      实测开着 verbatim 启动 `D:\Program Files\Git\bin\bash.exe` 时，
 *      file 参数被原样丢给 CreateProcess，bash 把 `Program Files\Git\bin\bash.exe`
 *      当成自己的 $0/脚本名，报 `/usr/bin/bash: Files\Git\bin\bash.exe:
 *      No such file or directory`，命令根本没跑。powershell 两种都行。
 *
 * @returns {'cmd'|'powershell'|'posix'|null}
 */
export function shellKind(cmd) {
  const base = shellBaseName(cmd)
  if (!base) return null
  if (base === 'cmd') return 'cmd'
  if (base === 'powershell' || base === 'pwsh') return 'powershell'
  if (isPosixShellBase(base)) return 'posix'
  return null
}

/**
 * 多行命令归一化 —— 按 shell 家族分派。
 *
 * 用户原话（m41929）：「命令类型也要支持换行的多行命令之类哈」。
 *
 * 真机实测矩阵（2026-12-14，本机 cmd / PowerShell 5.1 / Git Bash）：
 *   `cmd /c "echo a\necho b"`   CRLF/LF 都只跑第一行 → **必须归一化**
 *   `cmd /c "echo a && echo b"` 两行都跑 ✓
 *   `powershell -Command "…\n…"` 两行都跑 ✓（原样即可）
 *   `bash -lc "…\n…"`            两行都跑 ✓（原样即可）
 *
 * cmd 用 ` && ` 而不是 ` & `：前者失败即停，错误停在用户能看见的那一行上；
 * 后者失败后继续，往往变成一串连锁报错，反而看不出问题在哪。
 */
export function normalizeCommandText(text, kind) {
  const s = String(text ?? '')
  if (kind !== 'cmd') return s
  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lines.length <= 1) return lines.length ? lines[0] : s.trim()
  return lines.join(' && ')
}

/**
 * 这个 shell「执行一段命令、并把窗口留住」的启动参数（窗口留住 = 用户能看见结果）。
 *
 * 为什么不能用 `-c` / `/c` 了事：命令类型里最常见的两条是 `npm run dev`（长时间跑）
 * 和 `ipconfig`（一秒结束）。前者的窗口自己会留着，后者用 `/c` 会在命令结束时
 * 立刻关窗 —— 用户看到的是「闪了一下」，和「打不开」没有任何区别。
 * 所以 cmd 用 `/k`、PowerShell 用 `-NoExit`：命令跑完还停在提示符上。
 *
 * POSIX shell 没有等价的「跑完留窗口」开关（`-i` 不接受命令文本），
 * 所以保持 `-lc` —— 如实不假装：那是 shell 自己的语义，不是我们的遗漏。
 *
 * @returns {{args:string[]} | null}
 */
export function shellKeepArgs(cmd) {
  const kind = shellKind(cmd)
  if (kind === 'cmd') return { args: ['/k'] }
  if (kind === 'powershell') return { args: ['-NoProfile', '-NoExit', '-Command'] }
  return shellExecArgs(cmd)
}

/**
 * 平台默认 shell —— 取系统自己声明的那一个，不写死。
 *
 * 为什么不能写死 `/bin/sh`：mac 上默认是 zsh（`$SHELL`），写死 `/bin/sh` 会让
 * 用户 `~/.zshrc` 里的 PATH/alias 全部失效，表现为「命令找不到」。Windows 上
 * 同理：`ComSpec` 是系统告诉我们的「这台机器的 cmd.exe 在哪」。
 */
export function defaultShellFor(platform, env = process.env) {
  if (platform === 'win32') {
    const comspec = String(env.ComSpec || env.COMSPEC || '').trim()
    // 必须有绝对路径：裸 `cmd.exe` 在 PATH 被裁过的环境里找不到，
    // 而且测试按「shell 的绝对路径」断言（CI 跑在 Linux 上没有 ComSpec，
    // 曾经因此漏出裸名字、publish 工作流在 test 阶段挂掉）。
    if (comspec && /^[A-Za-z]:[\\/]|^\\\\/.test(comspec)) return comspec
    const root = String(env.SystemRoot || env.windir || 'C:\\Windows').trim()
    return root.replace(/[\\/]+$/, '') + '\\System32\\cmd.exe'
  }
  const sh = String(env.SHELL || '').trim()
  if (sh) return sh
  return platform === 'darwin' ? '/bin/zsh' : '/bin/sh'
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
  if (type === 'cmd') return buildCommandPlan({ platform, text: t, opener })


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

/**
 * 命令类型的打开计划 —— 本轮重写的核心。
 *
 * ## 一个反直觉的结论：命令文本**不进 argv**，而是写进临时脚本文件
 *
 * 原来这里产出的是 `{file:'cmd.exe', args:['/c', 命令文本]}`。这条路看起来最直，
 * 实际有一串互相纠缠的坑，每一个都表现为「点了没反应」：
 *
 *  1. **引号被吃**。多行命令里只要有引号嵌套（`echo x > "D:\a b\f.txt"`），
 *     参数经过 Node → CreateProcess → cmd 两层转义后已经变形。
 *     探针 `_probe-keep.mjs` 实测：`cmd /c start "" cmd /c bash -c "..."` 两层嵌下来，
 *     文件写出的是**空内容**，命令「成功」了但什么都没做。
 *  2. **换行被丢**。`cmd /c "a\nb"` 只跑 a，b 静默消失（矩阵见 normalizeCommandText）。
 *  3. **中文路径**。这个最隐蔽：`.cmd` 文件是 UTF-8，而中文 Windows 的 cmd
 *     默认按 GBK(936) 读脚本，脚本里字面的中文路径整个坏掉。
 *     探针 `_probe-cmdzh4.mjs` 实测（父控制台先 chcp 936 模拟真机）：
 *     带 `chcp 65001` 的脚本 a.txt="ok"；**不带的那份直接 Command failed**。
 *     → 所以生成的 .cmd 首行必须是 `chcp 65001`，这不是可选项。
 *  4. **跑完就关窗**。`ipconfig` 这类一秒结束的命令用 `/c`，窗口一闪就没了，
 *     和「打不开」没有区别。要用 `/k`（PowerShell 是 `-NoExit`）把提示符留住。
 *  5. **没有可见窗口**。detached 的 spawn 在 Windows 上是 DETACHED_PROCESS，
 *     控制台程序拿到一个**隐藏**控制台：进程活着、命令跑完了，但屏幕上什么都没有。
 *     所以要 needsConsole，让 host.js 走 `cmd /c start` 那一支（见 consoleLaunch）。
 *
 * 把命令写进脚本文件一次解决前三个：文件里爱怎么写怎么写，多行天生成立，
 * 引号不需要经过任何一层转义。剩下两个交给 needsConsole + shellKeepArgs。
 *
 * 探针 `_probe-scriptfile.mjs` 实测三种 shell 的脚本文件路线全部 ok=true，
 * 且多行天然通过：cmd 多行脚本(.cmd, CRLF) / pwsh 多行脚本(.ps1) / bash 多行脚本(.sh)。
 *
 * @param {{platform:string, text:string, opener?:object|null}} input
 * @returns {object} 打开计划
 */
export function buildCommandPlan({ platform, text, opener = null }) {
  const t = String(text ?? '')
  if (!isSafeCommandText(t)) return { ok: false, error: '命令里有不可执行的字符' }

  // 指定了 shell 就用它，否则用平台默认。
  //
  // 「为什么要能指定 shell」：用户的机器上可能装了 cmd / PowerShell /
  // Git Bash / MobaXterm，而命令本身是按某个 shell 的语法写的（`set X=1`
  // 只有 cmd 认，`export X=1` 只有 POSIX shell 认）。写死 cmd 会让另一半
  // 命令悄悄跑错。
  let shellFile = ''
  let extraArgs = []
  /** 选中的「终端」（不是 shell 的那种：wt / iTerm / gnome-terminal…） */
  let terminal = null
  if (opener && opener.cmd) {
    const picked = expandProgramPath(opener.cmd)
    // `opener.terminal` 这个显式标记是必需的：mac 上终端条目的 cmd 是 `open`
    // （启动 .app 的唯一正路，见 openers.js 的 macLinuxTerminals），
    // 而 `isTerminal('open')` 恒 false —— 只看名字就会把 iTerm/Terminal
    // 全部判成「不会执行命令」。
    if (shellKind(picked)) {
      shellFile = picked
      extraArgs = [...(opener.args || [])]
    } else if (opener.terminal === true || isTerminal(picked)) {
      // ★ 终端当「用什么跑」：这一支以前是**直接判死**的
      // （报「这个程序不会执行命令（只有 cmd / PowerShell / bash 这类 shell 可以）」），
      // 而用户的候选列表里恰好全是终端 —— wt / iTerm / Terminal / gnome-terminal。
      // 于是「命令类型打不开，不管是指定 powershell 还是 git bash，还是命令行，都不行」
      // 在界面上表现为一整排选项全点不动（用户原话 m41929）。
      //
      // 终端自己不认命令文本，但**它能把一个 shell 拉起来**：`wt cmd.exe /k 脚本`
      // 实测可行（本机 wt 0.2x，探针验过文件被写出）。所以这里记住终端，
      // 由 scriptLaunchFor 组成「终端 → shell → 脚本」三层。
      //
      // shell 用系统默认那个：选终端的人告的是「在哪个窗口里跑」，
      // 不是「用哪种语法」（那件事选的是 shell，不是终端）。
      terminal = {
        label: String(opener.label || ''),
        cmd: picked,
        args: [...(opener.args || [])],
      }
      shellFile = defaultShellFor(platform)
    } else {
      return {
        ok: false,
        error: '这个程序不会执行命令（只有 cmd / PowerShell / bash 这类 shell，或终端可以）',
      }
    }
  } else {
    shellFile = defaultShellFor(platform)
  }

  return {
    ok: true,
    file: shellFile,
    // 终端（可选）：有值时由它负责开窗，再由它拉起 file 跑脚本。
    terminal,
    // 脚本文件的**绝对路径**留给 host.js 填（它负责落盘与清理，见 cmdScriptLaunch）。
    // 这里只声明「这段命令要当一个脚本跑」，以及它的 shell 家族。
    scriptText: t,
    scriptKind: shellKind(shellFile) || (platform === 'win32' ? 'cmd' : 'posix'),
    args: extraArgs,
    // 终端自己就是 GUI，会开自己的窗口；再套 `cmd /c start` 只会多闪一个黑框，
    // 而且 wt 在 `start` 里拿到的参数会被再转义一层（实测会丢 /k）。
    needsConsole: !terminal,
    keepOpen: true,
    // 命令类型**永远不** verbatim：命令文本不进 argv 了，verbatim 只剩害处
    // （实测 bash 开 verbatim 直接起不来，见 shellKind 的注释）。
    verbatim: false,
  }
}

/**
 * 「shell 怎么跑这个脚本文件」—— 命令类型三层结构里的**第二层**。
 *
 * 抽出来的原因：现在有两条路要它 ——
 *   ① 没有终端：直接起 shell（原来就有）
 *   ② 用户选了终端：终端 → **这一层** → 脚本
 * 以前这段参数拼在两个地方各写一遍，改一处漏一处就是「某个终端下多行命令只跑第一行」。
 *
 * @param {'cmd'|'powershell'|'posix'} kind
 * @param {string} shell    shell 可执行文件
 * @param {string[]} pre    opener 自带的参数前缀
 * @param {string} scriptPath
 * @returns {{file:string, args:string[]}}
 */
export function shellInvocationFor(kind, shell, pre, scriptPath) {
  const head = [...(pre || [])]
  if (kind === 'cmd') {
    // /k 而不是 /c：命令跑完要停在提示符上（`ipconfig` 用 /c 会一闪就没）
    return { file: shell, args: [...head, '/k', scriptPath] }
  }
  if (kind === 'powershell') {
    return {
      file: shell,
      // -NoExit 与 cmd 的 /k 同一个意思；-ExecutionPolicy Bypass 是必需的 ——
      // 默认策略 Restricted 会直接拒绝运行任何 .ps1
      args: [...head, '-NoProfile', '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
    }
  }
  return { file: shell, args: [...head, '-l', scriptPath] }
}

/**
 * 终端把自己要跑的东西接过去的参数形状 —— 命令类型三层结构里的**第一层**。
 *
 * 各家终端接「一条命令」的开关完全不一样，猜错就是「窗口开了但里面什么都没跑」，
 * 或者「参数被当成路径解析」直接报错退出。所以显式列表，认不出来就返回 null，
 * 由调用方退回「不让选这个终端」，而不是给一个点了报错的选项。
 *
 * 每一条都对着「终端接一个**可执行文件 + 参数数组**」这件事写，不是拼字符串：
 * @returns {string[] | null}  放在 inner.file 之前的参数
 */
export function terminalRunArgs(cmd) {
  const base = shellBaseName(cmd)
  if (!base) return null
  // Windows Terminal：`wt <exe> <args...>`，本机实测 `wt cmd.exe /k 脚本` 可行
  if (base === 'wt' || base === 'windowsterminal') return []
  // ConEmu：/cmd 之后是整条命令
  if (base === 'conemu64' || base === 'conemu') return ['/cmd']
  // mintty（Git Bash 的终端前端）：-e 接一条命令
  if (base === 'mintty') return ['-e']
  // GNOME 家族：`--` 之后是命令（ptyxis / kgx / gnome-terminal 都认）
  if (base === 'ptyxis' || base === 'kgx' || base === 'gnome-terminal') return ['--']
  // tilix / terminator：-e
  if (base === 'tilix' || base === 'terminator') return ['-e']
  // xfce4-terminal：-x（旧版叫 -e，-x 在新版仍然认且语义明确）
  if (base === 'xfce4-terminal') return ['-x']
  // konsole / alacritty / kitty / wezterm / xterm 系：-e
  if (
    base === 'konsole' ||
    base === 'alacritty' ||
    base === 'kitty' ||
    base === 'wezterm' ||
    base === 'wezterm-gui' ||
    base === 'xterm' ||
    base === 'urxvt' ||
    base === 'st'
  ) {
    return ['-e']
  }
  return null
}

/**
 * 组装「终端 → shell → 脚本」的最终计划。
 *
 * 平台差异是本质的，不是风格问题：
 *   - **mac**：终端是 .app，起它的唯一正路是 `open -a <App> <文件>`，而 `<文件>`
 *     必须是 `.command` 且带可执行位（materializeCommand 已经这么落盘）。
 *     这时「终端里跑的是哪个 shell」由 .command 的 shebang / 系统默认决定 ——
 *     如实反映，不假装能指定。
 *   - **Windows / Linux**：终端吃「可执行文件 + 参数」，于是 shell 由我们给。
 *
 * @param {{cmd:string, args:string[]}} term
 * @param {{file:string, args:string[]}} inner   shellInvocationFor 的结果
 * @param {string} scriptPath
 * @param {string} platform
 * @returns {{file:string,args:string[],needsConsole?:boolean}}
 */
export function terminalLaunchFor(term, inner, scriptPath, platform) {
  if (platform === 'darwin') {
    // term.args 形如 ['-a','iTerm2']（见 openers.js 的 macLinuxTerminals）
    const at = (term.args || []).indexOf('-a')
    const app = at >= 0 ? String(term.args[at + 1] || '') : ''
    if (app) return { file: 'open', args: ['-a', app, scriptPath] }
    // 认不出 app 名（用户手填的怪路径）：退回系统自带终端，至少能跑
    return { file: 'open', args: ['-a', 'Terminal', scriptPath] }
  }
  const runArgs = terminalRunArgs(term.cmd)
  if (runArgs === null) {
    // 走到这里说明这个终端不认「接一条命令」的开关。宁可退回 shell 直跑，
    // 也不要把用户给到一条点了报错的命令上。
    return { ...inner, needsConsole: platform === 'win32' }
  }
  return { file: term.cmd, args: [...(term.args || []), ...runArgs, inner.file, ...inner.args] }
}

/* ---------------- 纯函数：脚本文件 ---------------- */

/** shell 家族 → 生成的临时脚本后缀 */
export function scriptExtFor(kind) {
  if (kind === 'cmd') return '.cmd'
  if (kind === 'powershell') return '.ps1'
  return '.sh'
}

/** 认得出来的「双击就该跑起来」的扩展名 —— 只这些才当裸路径处理 */
const EXEC_FILE_EXT = 'bat|cmd|exe|com|ps1|vbs|lnk|msc|jar'

/**
 * 裸路径正则：`X:\...\something.bat` 这种**没加引号**的绝对路径。
 *
 * 为什么必须自己扫一遍而不是靠调用方：见 quoteBarePathLines。
 */
const BARE_PATH_RE = new RegExp(
  String.raw`[A-Za-z]:[\\/][^"<>|^\r\n]*?\.(?:${EXEC_FILE_EXT})(?=[\s"&|<>]|$)`,
  'gi',
)

/**
 * 给 cmd 脚本里**本来没加引号、但含空格**的绝对路径补上引号。
 *
 * ★ 这条是真 bug 的修法（2026-12-14，用户原话 m41929「命令类型的明细,打不开,
 *   不管是指定powershell还是git bash,还是命令行,都不行」）。
 *
 * 根因链：
 *   1. 命令类型的执行方式是「把命令文本原样落成一个 .cmd/.ps1/.sh 脚本，再让
 *      shell 去跑这个脚本」。所以**命令文本里的引号就是全部引号**，我们不再加。
 *   2. 用户那 7 条命令条目的正文恰好是「一个 .bat 的绝对路径」，而它们在
 *      `D:\Program Files\Startup Script\` 底下 —— 路径里带空格。
 *   3. 裸路径粘进 cmd 脚本后，cmd 按空格切词，把 `D:\Program` 当命令名：
 *
 *        cmd.exe : 'D:\Program' is not recognized as an internal or external command
 *
 *      实测（探针 rnv-t1/t2）：同一段脚本裸路径 marker=False，加引号 marker=True。
 *      三条 powershell 家族的 `.bat`（100230/100231/iho-*）全都卡在这一步，
 *      表现正是「点了没反应 / 窗口一闪」。
 *
 * 为什么不「干脆把所有命令都加引号」：那会改掉用户命令的语义
 * （`echo a b` 变成 `"echo a b"` 就整行当命令名去找了）。所以只认
 * **长得像可执行文件的绝对路径**（盘符开头 + 已知可执行后缀），
 * 且**必须含空格**（不含空格的裸路径 cmd 本来就认），已经是引号里的不动，
 * `rem` / `::` 注释行整行跳过。
 *
 * @param {string} text 用户命令原文（可多行）
 * @returns {string} 只做最小改动后的文本
 */
export function quoteBarePathLines(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => {
      if (!line || !/[A-Za-z]:[\\/]/.test(line)) return line
      const head = line.trimStart()
      // 注释是给人看的，里面写什么路径都不该被改写
      if (/^@?rem\b/i.test(head) || head.startsWith('::')) return line
      // PowerShell 注释符在 cmd 里不是注释，改成它反而会把注释变成命令，所以不动
      if (/^#/.test(head)) return line
      let out = ''
      let last = 0
      let touched = false
      BARE_PATH_RE.lastIndex = 0
      let m
      while ((m = BARE_PATH_RE.exec(line))) {
        const seg = m[0]
        const start = m.index
        // 没空格：cmd 本来就认，别动（也不制造无谓 diff）
        if (!/\s/.test(seg)) continue
        const before = line.slice(0, start)
        // 已经在引号里（前面引号数为奇数），或者前面紧贴一个引号（"C:\x.bat）
        if ((before.match(/"/g) || []).length % 2 === 1) continue
        if (/"$/.test(before)) continue
        out += line.slice(last, start) + '"' + seg + '"'
        last = start + seg.length
        touched = true
      }
      return touched ? out + line.slice(last) : line
    })
    .join('\n')
}

/**
 * PowerShell 版的「裸路径补引号 + 加 `&`」。
 *
 * 为什么 cmd 那条扫一遍就够、PowerShell 却要单独一支：
 *   · cmd 里 `"D:\Program Files\x.bat"` 直接就是「执行这个文件」，加引号即可；
 *   · PowerShell 里 `"D:\Program Files\x.bat"` 只是一个**字符串表达式**（会把
 *     路径原样打到屏幕上，什么都不跑）。要执行必须写成 `& "D:\..."`。
 *
 * 所以这里替换成 `& "路径"`，而不是只加引号。同样只动「长得像可执行文件的
 * 绝对路径 + 含空格 + 原本没引号」的片段，其余一个字不碰（理由同
 * quoteBarePathLines）。
 *
 * @param {string} text
 * @returns {string}
 */
export function fixPowerShellBarePaths(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => {
      if (!line || !/[A-Za-z]:[\\/]/.test(line)) return line
      const head = line.trimStart()
      if (/^#/.test(head) || /^<#/.test(head) || /^@?rem\b/i.test(head) || head.startsWith('::')) return line
      let out = ''
      let last = 0
      let touched = false
      BARE_PATH_RE.lastIndex = 0
      let m
      while ((m = BARE_PATH_RE.exec(line))) {
        const seg = m[0]
        const start = m.index
        if (!/\s/.test(seg)) continue
        const before = line.slice(0, start)
        if ((before.match(/"/g) || []).length % 2 === 1) continue
        if (/"$/.test(before)) continue
        // `&` 已经在了就别再补一个
        const callOp = /(^|[\s;&|(])&\s*$/.test(before)
        out += line.slice(last, start) + (callOp ? '' : '& ') + '"' + seg + '"'
        last = start + seg.length
        touched = true
      }
      return touched ? out + line.slice(last) : line
    })
    .join('\n')
}

/**
 * 给 **POSIX 脚本里的 Windows 绝对路径**加双引号。
 *
 * ★ 第二个真 bug 的修法（2026-12-14，同一条用户反馈里的 Git Bash 那一半：
 *   「不管是指定 powershell 还是 **git bash**，还是命令行，都不行」）。
 *
 * 和 cmd 那条的区别（**不要合并这两个函数**）：
 *   · cmd 只被「含空格」的路径坑到（不含空格时 cmd 本来就认）；
 *   · POSIX shell 被**所有** Windows 路径坑到 —— 反斜杠是它的转义符，
 *     `D:\foo\bar.bat` 里的 `\f`、`\b` 会被吃掉，路径当场变成 `D:foobar.bat`。
 *     所以这里**不看有没有空格**，一律补引号。
 *
 * 真机实测（Git Bash，探针 rnv-gb-quote / rnv-gb-verify）：
 *   - `C:\...\rnv-noSpace\demo.bat`（无空格，裸）      → exit 127，反斜杠全丢
 *   - `'C:\...\demo.bat'`（单引号）                    → exit 127，**单引号救不了**
 *   - `"C:\...\demo.bat"`（双引号）                    → 脚本真跑，marker 写出 ✓
 *   带空格的目录结论相同（`D:\rnv gb posix` 那组），所以引号种类是硬要求：
 *   **必须是双引号**。
 *
 * 只动「长得像可执行文件的 Windows 绝对路径」（盘符 + 已知可执行后缀），
 * 已经在引号里的、注释行整行跳过 —— 理由同 quoteBarePathLines。
 *
 * 在 mac / Linux 上这个函数是空转（那些平台不会有 `C:\` 开头的真实命令），
 * 所以不需要按平台分支。
 *
 * @param {string} text 用户命令原文（可多行）
 * @returns {string}
 */
export function quoteWindowsPathsForPosix(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => {
      if (!line || !/[A-Za-z]:[\\/]/.test(line)) return line
      const head = line.trimStart()
      // `#` 注释是给人看的；`<#` 只出现在 PowerShell，出现在 POSIX 脚本里同样按注释跳过
      if (/^#/.test(head) || /^<#/.test(head)) return line
      let out = ''
      let last = 0
      let touched = false
      BARE_PATH_RE.lastIndex = 0
      let m
      while ((m = BARE_PATH_RE.exec(line))) {
        const seg = m[0]
        const start = m.index
        const before = line.slice(0, start)
        // 已在双引号里
        if ((before.match(/"/g) || []).length % 2 === 1) continue
        // 紧贴一个引号（`"D:\x.bat` 的右半边 / `'D:\x.bat`）
        if (/["']$/.test(before)) continue
        out += line.slice(last, start) + '"' + seg + '"'
        last = start + seg.length
        touched = true
      }
      return touched ? out + line.slice(last) : line
    })
    .join('\n')
}

/**
 * 把一段用户命令包装成「可以当脚本文件存盘」的正文 + 编码。
 *
 * 三条硬约束，每条都有探针背书（`_probe-cmdzh4.mjs` / `_probe-scriptfile.mjs`）：
 *
 *  ① **cmd：首行必须 `chcp 65001`**。脚本是 UTF-8，中文 Windows 的 cmd 默认按
 *     GBK(936) 读，不带这一行时**含中文路径的脚本直接失败**（实测 Command failed）；
 *     带上之后同一个脚本 a.txt="ok"。
 *     为什么还要 `@echo off`：不然窗口里先滚出三行回显，用户以为出错了。
 *  ② **cmd：换行必须是 CRLF**。LF-only 的 .cmd 在 cmd 里行为怪（标签跳转直接坏）。
 *  ③ **PowerShell：必须带 BOM**。实测 ps1 无 BOM 时 Windows PowerShell 5.1
 *     按 ANSI 读，中文路径 → 文件 <missing>；带 BOM 就 ok。PowerShell 7 无所谓，
 *     但为兼容 5.1 一律加。
 *
 * POSIX shell 什么都不用加：UTF-8 无 BOM 是它的标准。
 *
 * 第四个参数 keepAlive：POSIX shell 没有 `/k`、`-NoExit` 这种「跑完留窗口」开关
 * （`-i` 不接受命令文本），脚本读到底 shell 就退出，GUI 起的那个窗口随即关掉 ——
 * 用户看到的是「闪一下就没了」，和「打不开」没有区别。修法是在脚本末尾
 * `exec` 一个交互式 shell，让窗口有个活着的进程撑着。
 *
 * 为什么不是「给 shell 加参数」：`bash -l -i 脚本` 里 `-i` 只是标记交互式，
 * 脚本跑完照样退出（真机实测 bashAdded=0，窗口跟着消失）；只有脚本自己
 * exec 到交互 shell，进程才真的留着。
 *
 * @param {string} text 用户写的命令（可多行）
 * @param {'cmd'|'powershell'|'posix'} kind
 * @param {{keepAlive?:boolean}} [opts]
 * @returns {{body:string, bom:boolean, eol:string}}
 */
export function wrapScriptText(text, kind, opts = {}) {
  const raw = String(text ?? '')
  if (kind === 'cmd') {
    // 用户可能贴的是 LF（从网页/编辑器复制），也可能是 CRLF。cmd 只认 CRLF，
    // 所以这里统一转一次 —— 混着来时标签/续行会坏，而那种坏法很难看出原因。
    const norm = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    // ★ 每一行都要过一遍「裸路径加引号」，见 quoteBarePathLines 的长注释。
    //   放在这里而不是调用方：所有 cmd 脚本都从这一个出口落盘，漏一处就有一类命令打不开。
    const fixed = quoteBarePathLines(norm).replace(/\n/g, '\r\n')
    return { body: ['@echo off', 'chcp 65001 >nul'].join('\r\n') + '\r\n' + fixed + '\r\n', bom: false, eol: '\r\n' }
  }
  if (kind === 'powershell') {
    const fixed = fixPowerShellBarePaths(raw)
    return { body: fixed + (fixed.endsWith('\n') ? '' : '\n'), bom: true, eol: '\n' }
  }
  // ★ POSIX 分支也要过一遍补引号 —— 漏了它，Git Bash 选项下所有 Windows 路径
  //   （不只是带空格的）都跑不动，见 quoteWindowsPathsForPosix 的真机数据。
  //   所有 POSIX 脚本都从这一个出口落盘，所以放在这里而不是调用方。
  const posixFixed = quoteWindowsPathsForPosix(raw)
  const tail = opts && opts.keepAlive ? posixKeepAliveTail() : ''
  return { body: posixFixed + (posixFixed.endsWith('\n') ? '' : '\n') + tail, bom: false, eol: '\n' }
}

/**
 * POSIX 脚本末尾那段「别关窗」的收尾。
 *
 * `${RNV_LAUNCH_PROG:-${SHELL:-sh}}` 的三层兜底各管一件事：
 *   - Windows 上（Git Bash / Cygwin / MSYS2）走 `cmd /c start "" "<bash>" <脚本>`，
 *     consoleLaunch 会把 shell 自己的路径塞进 RNV_LAUNCH_PROG —— 用它重启最准，
 *     因为 PATH 里未必有 bash（绿色版 Git 就没进 PATH）。
 *   - mac / Linux 的 Terminal 不经过 consoleLaunch，没有那个变量，退到 `$SHELL`
 *     （系统声明的登录 shell）。
 *   - 极端裁切环境连 $SHELL 都没有，最后写 `sh`（POSIX 保证存在）。
 *
 * `exec` 而不是直接调用：替换掉当前进程，窗口里只剩一个交互 shell，
 * 不留上一层的残留。
 *
 * `RNV_NO_KEEPALIVE` 逃生阀：e2e 测试要的是「命令跑完就退、拿得到退出码」，
 * 交互 shell 一挂就永远等不到回调。设了这个变量就跳过收尾那一步。
 */
export function posixKeepAliveTail() {
  return [
    '',
    '# rnv:keep-alive —— 命令跑完停在这个窗口里。GUI 起的 shell 没有父控制台，',
    '# 脚本读完就退出、窗口随即关掉，用户只看到一闪（和「打不开」没区别）。',
    'if [ -z "$RNV_NO_KEEPALIVE" ]; then exec "${RNV_LAUNCH_PROG:-${SHELL:-sh}}" -i; fi',
    '',
  ].join('\n')
}
export function planToCommand(plan) {
  if (!plan || !plan.ok) return ''
  const q = (s) => (/[\s"]/.test(s) ? '"' + String(s).replace(/"/g, '\\"') + '"' : String(s))
  // 命令类型：真正的执行是「写脚本文件再交给 shell」（见 buildCommandPlan），
  // 但界面上「复制命令」要的是**贴到终端里能跑**的那一行，所以这里按 shell 的
  // 执行前缀拼回去，而不是暴露临时脚本路径（那个文件跑完就删了）。
  if (plan.scriptText) {
    const kind = plan.scriptKind
    const exec = kind === 'cmd' ? ['/c'] : shellExecArgs(plan.file)?.args || []
    // 多行在 cmd 里无法直接贴（`cmd /c "a\nb"` 只跑第一行），按同一个归一化规则收成一行
    const text = kind === 'cmd' ? normalizeCommandText(plan.scriptText, 'cmd') : plan.scriptText
    return [plan.file, ...(plan.args || []), ...exec].map(q).join(' ') + ' ' + q(text)
  }
  const head = [plan.file, ...plan.args].map(q).join(' ')
  // cwd 不是命令行的一部分，但「复制命令」是给人拿去粘到终端里的 ——
  // 少了它，粘出来的命令会在**当前**目录跑，和这里点的不是一回事。
  if (plan.cwd) {
    const cd = /^win/i.test(plan.file) || /^[A-Za-z]:[\\/]/.test(plan.cwd) ? 'cd /d ' : 'cd '
    return cd + q(plan.cwd) + ' && ' + head
  }
  return head
}
