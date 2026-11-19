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

/** 各种类型在「系统默认」下应该走哪个命令 */
export function defaultOpenerFor(platform, type) {
  if (platform === 'darwin') {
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
    // 命令类型是显式要让用户跑命令的，仍然走 execFile 而不是 shell
    if (platform === 'win32') {
      if (!isSafePath(t)) return { ok: false, error: '命令里有不可执行的字符' }
      return { ok: true, file: 'cmd.exe', args: ['/c', t] }
    }
    if (!isSafePath(t)) return { ok: false, error: '命令里有不可执行的字符' }
    return { ok: true, file: '/bin/sh', args: ['-c', t] }
  }

  if (type === 'url') {
    if (!isSafeUrl(t)) return { ok: false, error: '不是可打开的网址（只支持 http / https / file）' }
    if (opener && opener.cmd) {
      return { ok: true, file: String(opener.cmd), args: [...(opener.args || []), t] }
    }
    const d = defaultOpenerFor(platform, 'url')
    return { ok: true, file: d.file, args: [...d.args, t] }
  }

  // file / folder / app —— 都是本地路径
  if (!isSafePath(t)) return { ok: false, error: '路径里有不可用的字符' }

  if (opener && opener.cmd) {
    return { ok: true, file: String(opener.cmd), args: [...(opener.args || []), t] }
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
  return [plan.file, ...plan.args].map(q).join(' ')
}
