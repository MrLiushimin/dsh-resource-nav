/**
 * 系统文件对话框 —— 「自己挑，而不是只能从枚举清单里点」。
 *
 * 为什么要有这个：候选清单是启发式枚举出来的（注册表 App Paths + 文件关联），
 * 它一定不全 —— 绿色版软件、自己解压到 D 盘的、UWP 应用都可能在清单里找不到。
 * 用户的原话是「需要能自己再打开电脑资源管理目录选择之类」。
 *
 * 实现方式：起一个 `powershell -STA` 子进程弹 WinForms 对话框。
 *   - 必须 -STA：OpenFileDialog / FolderBrowserDialog 是 COM 控件，
 *     在 MTA 线程上会直接抛 ThreadStateException
 *   - 必须 TopMost：宿主是 Electron，我们的子进程没有前台窗口，
 *     不加 TopMost 对话框会藏在主窗口后面，用户以为「点了没反应」
 *   - 必须带超时：用户可能永远不点（切走去开会了）。超时就杀掉子进程，
 *     否则一个挂着的对话框会一直占着一个 Node 子进程句柄
 *   - 取消要能和「失败」区分：取消是 NormalCancel（退出码 0、输出空），
 *     失败是抛异常（退出码非 0、stderr 有内容）。混在一起的话，
 *     用户点了取消会看到一句莫名其妙的「选择失败」
 *
 * 只在 Windows / macOS 上有实现。Linux 上要接 zenity/kdialog —— 没做过就不假装做过，
 * 那个平台返回 failed + 说明，界面会退化成「手动填路径」。
 *
 * 中文乱码（踩过）：Windows PowerShell 往管道里写 stdout 用的是**系统 ANSI 代码页**
 * （简体中文 Windows 上是 GBK/CP936），而 Node 默认按 UTF-8 解 —— 于是
 * `D:\项目\资料` 会变成一堆问号。设 `[Console]::OutputEncoding` 在部分环境下
 * 又会抛（没有真实控制台句柄时），所以这里用最笨但最可靠的办法：
 * **路径本身走 base64（UTF-8 字节）**，纯 ASCII 传输，怎么解码都不会坏。
 * 同时仍然输出一行人可读的 `PICKED:`，方便排错和手工调用。
 */

import { execFile } from 'node:child_process'

// 对话框子进程只需要「能起来、能找到自己的配置」，不需要 DSH 的任何凭据
// （STANDARD §3.6.4）。execFile 不传 env 时会继承整个 process.env。
import { minimalChildEnv } from './spawn-env.js'

/** 对话框最多开着等多久。超时后 kill 掉子进程。 */
const PICK_TIMEOUT_MS = 5 * 60 * 1000

/**
 * 把用户选的路径从 PowerShell 输出里抠出来。
 *
 * 优先认 base64 那一行（`PICKED64:` + UTF-8 字节的 base64），因为那是唯一
 * 不怕代码页的办法；退回到裸 `PICKED:` 是为了兼容手工调用和排错。
 *
 * 为什么加前缀而不是打印裸路径：PowerShell 启动时会往 stdout 打各种东西
 * （profile 输出、模块警告），裸路径混在里面分不清哪一行才是答案。
 */
export function parsePickedPath(stdout) {
  const text = String(stdout || '')
  const lines = text.split(/\r?\n/)
  // 先找 base64 行
  for (const line of lines) {
    const m = line.match(/^\s*PICKED64:([A-Za-z0-9+/=]+)\s*$/)
    if (m) {
      try {
        const p = Buffer.from(m[1], 'base64').toString('utf8').trim()
        if (p) return p
      } catch { /* 坏的就跳过，继续找裸的 */ }
    }
  }
  for (const line of lines) {
    const m = line.match(/^\s*PICKED:(.*)$/)
    if (m) {
      const p = m[1].trim()
      return p || ''
    }
  }
  return ''
}

/**
 * 判断一次子进程结果是「取消」还是「失败」还是「选到了」。
 * 抽成纯函数是为了能单测 —— 这三态在真实对话框里很难自动化复现。
 */
export function classifyPickResult({ code, signal, stdout, stderr }) {
  const picked = parsePickedPath(stdout)
  if (picked) return { status: 'picked', path: picked }
  if (signal) return { status: 'failed', error: '对话框被中断了（' + signal + '）' }
  const err = String(stderr || '').trim()
  if (code === 0) {
    // 退出码 0 且没有 PICKED：用户点了取消 / 关掉了窗口
    return { status: 'cancelled' }
  }
  // 非 0：真的出错了。stderr 取第一行有用信息，太长的堆栈别往界面上糊。
  const first = err.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || ''
  return { status: 'failed', error: first || ('对话框退出码 ' + code) }
}

/**
 * 按选中的路径猜它是什么类型 —— 「选了之后明细就是对应类型」。
 *
 * 为什么要有这个：用户点「挑文件夹」，选中的东西当然就是文件夹；
 * 之前这里只按按钮改类型，点「挑文件」时保留原类型，于是
 * 「在网址类型下挑了个本地文件 → 还是网址 → 打开必然失败」。
 *
 * 纯函数，`isDir` 由调用方传（真去 stat 太慢且要碰文件系统，这里只做判断）。
 * 规则刻意简单，因为猜错比不猜更糟；类型在界面上仍然可以手改。
 */
export function typeFromPicked(pathStr, isDir) {
  const raw = String(pathStr || '').trim()
  if (!raw) return null
  if (/^(https?|file):\/\//i.test(raw)) return 'url'
  // mac 的 .app 是目录，必须先于 isDir 判掉，否则会被当成 folder
  if (/\.app$/i.test(raw)) return 'app'
  if (/\.(exe|cmd|bat|lnk|com|msi|ps1|sh|command|appimage)$/i.test(raw)) return 'app'
  if (isDir) return 'folder'
  return 'file'
}

/**
 * 生成弹对话框的 PowerShell 脚本。
 *
 * 三种模式：
 *   app    —— 选可执行文件（*.exe;*.cmd;*.bat;*.lnk）
 *   file   —— 选任意文件（不过滤）
 *   folder —— 选文件夹（FolderBrowserDialog）
 */
export function buildPickerScript(kind) {
  const safeKind = kind === 'app' || kind === 'folder' ? kind : 'file'
  // 注意：这里全部用单引号包字符串，路径没有拼接用户输入，不存在注入。
  const body = safeKind === 'folder'
    ? `
  $d = New-Object System.Windows.Forms.FolderBrowserDialog
  $d.Description = '选择文件夹'
  $d.ShowNewFolderButton = $true
  $form = New-Object System.Windows.Forms.Form
  $form.TopMost = $true
  $form.WindowState = 'Minimized'
  $form.ShowInTaskbar = $false
  $r = $d.ShowDialog($form)
  if ($r -eq [System.Windows.Forms.DialogResult]::OK -and $d.SelectedPath) {
    $p = $d.SelectedPath
    Write-Output ('PICKED:' + $p)
    Write-Output ('PICKED64:' + [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($p)))
  }
`
    : `
  $d = New-Object System.Windows.Forms.OpenFileDialog
  $d.Title = '${safeKind === 'app' ? '选择一个程序' : '选择一个文件'}'
  $d.CheckFileExists = $true
  $d.CheckPathExists = $true
  $d.Multiselect = $false
  ${safeKind === 'app' ? "$d.Filter = '程序 (*.exe;*.cmd;*.bat;*.lnk)|*.exe;*.cmd;*.bat;*.lnk|所有文件 (*.*)|*.*'" : "$d.Filter = '所有文件 (*.*)|*.*'"}
  $form = New-Object System.Windows.Forms.Form
  $form.TopMost = $true
  $form.WindowState = 'Minimized'
  $form.ShowInTaskbar = $false
  $r = $d.ShowDialog($form)
  if ($r -eq [System.Windows.Forms.DialogResult]::OK -and $d.FileName) {
    $p = $d.FileName
    Write-Output ('PICKED:' + $p)
    Write-Output ('PICKED64:' + [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($p)))
  }
`
  // $ErrorActionPreference = 'Stop'：让异常走非 0 退出码，而不是打印一句红字还返回 0
  return `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms | Out-Null
Add-Type -AssemblyName System.Drawing | Out-Null
try {
${body}
  exit 0
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
`
}

/**
 * mac 上的系统对话框：用 osascript 调原生面板。
 *
 * choose file / choose folder / choose application 三个动词分别对应三种 kind。
 * 用户点「取消」时 osascript 会以非 0 退出并往 stderr 写
 * `execution error: User canceled. (-128)` —— 那不是失败，必须认出来，
 * 否则用户每次取消都看到一句红字。
 */
export function buildMacPickerScript(kind) {
  const safeKind = kind === 'app' || kind === 'folder' ? kind : 'file'
  const verb = safeKind === 'app'
    ? 'choose application'
    : safeKind === 'folder' ? 'choose folder' : 'choose file'
  const prompt = safeKind === 'app'
    ? '选择一个程序'
    : safeKind === 'folder' ? '选择文件夹' : '选择一个文件'
  // POSIX path：osascript 的 choose 返回的是 file 引用，必须转成路径字符串。
  if (safeKind === 'app') {
    // choose application 返回 application 对象，取它的 POSIX path
    return `POSIX path of (${verb} with prompt "${prompt}")`
  }
  return `POSIX path of (${verb} with prompt "${prompt}")`
}

/**
 * 是不是「用户点了取消」。
 * mac 上 osascript 用 -128 表示用户取消；它不是错误。
 */
export function isMacCancel(stderr) {
  const s = String(stderr || '')
  return /-128/.test(s) || /User cancel/i.test(s)
}

/**
 * 真的弹一次对话框。返回 {status:'picked'|'cancelled'|'failed', path?, error?}。
 *
 * 注意：这个函数会阻塞到用户操作或超时，调用方必须自己确保「同一时间只有一个」，
 * 否则会弹出好几个对话框。界面上用 loading 状态挡住重复点击。
 */
export function pickPath({ platform = process.platform, kind = 'file', timeoutMs = PICK_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let done = false
    const finish = (v) => { if (!done) { done = true; resolve(v) } }

    if (platform === 'darwin') {
      let child
      try {
        child = execFile(
          'osascript',
          ['-e', buildMacPickerScript(kind)],
          { timeout: timeoutMs, maxBuffer: 1024 * 1024, encoding: 'utf8', env: minimalChildEnv() },
          (err, stdout, stderr) => {
            const out = String(stdout || '').trim()
            if (out) { finish({ status: 'picked', path: out }); return }
            if (isMacCancel(stderr) || (err && !out)) {
              // 取消 或 没拿到路径：区分一下
              if (isMacCancel(stderr)) { finish({ status: 'cancelled' }); return }
            }
            const first = String(stderr || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || ''
            finish({ status: 'failed', error: first || '对话框没返回路径' })
          },
        )
      } catch (e) {
        finish({ status: 'failed', error: e?.message || '启动对话框失败' })
        return
      }
      child.on('error', (e) => finish({ status: 'failed', error: e?.message || '启动对话框失败' }))
      const timer = setTimeout(() => {
        try { child.kill() } catch { /* 已经退了 */ }
        finish({ status: 'failed', error: '对话框等太久了，已取消。要重试就再点一次。' })
      }, timeoutMs + 1000)
      if (typeof timer.unref === 'function') timer.unref()
      child.on('exit', () => clearTimeout(timer))
      return
    }

    if (platform !== 'win32') {
      resolve({
        status: 'failed',
        error: '这个平台（' + platform + '）还没接系统对话框，先手动把路径填进来',
      })
      return
    }

    let child
    try {
      child = execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', buildPickerScript(kind)],
        { windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024, env: minimalChildEnv() },
        (err, stdout, stderr) => {
          const code = err && typeof err.code === 'number' ? err.code : (err ? 1 : 0)
          const signal = err && err.signal ? err.signal : null
          const r = classifyPickResult({ code, signal, stdout, stderr })
          finish(r)
        },
      )
    } catch (e) {
      finish({ status: 'failed', error: e?.message || '启动对话框失败' })
      return
    }

    child.on('error', (e) => {
      finish({ status: 'failed', error: e?.message || '启动对话框失败' })
    })

    // execFile 的 timeout 会 kill，但 Node 对 detached/无输出进程的 kill 时机不总是可靠，
    // 自己再挂一个兜底，保证「界面永远停在等待中」这种情况不会发生。
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* 已经退了 */ }
      finish({ status: 'failed', error: '对话框等太久了，已取消。要重试就再点一次。' })
    }, timeoutMs + 1000)
    if (typeof timer.unref === 'function') timer.unref()
    child.on('exit', () => clearTimeout(timer))
  })
}
