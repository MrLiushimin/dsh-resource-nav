/**
 * 子进程只该看见它需要的东西（STANDARD §3.6.4）。
 *
 * 规范原文：Forward only the minimal credential env needed for the selected
 * backend.
 *
 * 这个插件会起五种外部程序：
 *   - 资源管理器的「打开」：用户自己挑的程序（`src/host.js` 的 runPlan）
 *   - 选文件/选目录对话框：`powershell.exe` / `osascript`（`src/host/picker.js`）
 *   - 读注册表：`reg`（`src/host/openers.js`）
 *   - 列 .app：`ls`（同文件，mac）
 *
 * 五种都只是「跑一个本地程序」，一个都不需要 DSH 的模型 API key / 云厂商
 * token / 代理口令。但 `execFile` / `execFileSync` 不传 `env` 时会继承
 * **整个** `process.env`。
 *
 * 为什么这是真问题：进程环境能被 `ps e`、崩溃转储、以及子进程里任何一段
 * 代码读出来。用户的 Chrome / 记事本未必去看，但「用不上」和「看不见」
 * 是两件事 —— 这层边界不该由被打开的那个程序来决定。
 *
 * 为什么用白名单不用黑名单：黑名单永远列不全（各家命名习惯不同，新增一个
 * 就漏一个）。白名单漏了某个变量，症状是「程序打不开 / 对话框不弹」——
 * 看得见、好补；黑名单漏了，症状是「悄悄多给了一份凭据」——看不见。
 */

/**
 * 原样透传的系统/定位类变量。
 *
 * 比「只跑 git」那种场景要宽一些：这里会打开用户的任意程序，
 * 少了 `APPDATA` / `LOCALAPPDATA` / `USERPROFILE` 这类变量，有些程序会
 * 找不到自己的配置目录、表现成「闪一下就退」—— 那种 bug 极难归因到
 * 「我们把环境裁得太狠了」。
 */
const KEEP = [
  // 跨平台通用
  'PATH', 'PATHEXT', 'HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ',
  // Windows 必需：没有 SystemRoot 时很多子进程起不来
  'SystemRoot', 'SystemDrive', 'windir', 'COMSPEC', 'TEMP', 'TMP',
  'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH',
  'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'COMMONPROGRAMFILES',
  'PUBLIC', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS',
  // unix / mac 常见（osascript 要用 USER 找对当前登录会话）
  'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
  'DISPLAY',
  // 注意 `SSH_AUTH_SOCK` 故意不在白名单里：它本身就是一个凭据面
  // （拿着它能以用户身份连所有已知主机），而被打开的程序不需要它。
  // 它同时也说明 `NEVER` 是有效兜底 —— 名字里带 AUTH 的即使写进白名单也过不去。
  // 代理：用户配在环境里就是给网络用的，不是凭据本身
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
]

/** 即使名字在白名单里也要挡掉的（白名单写错一条不至于泄凭据）。 */
const NEVER = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CRED|AUTH|COOKIE|SESSION)/i

/**
 * 第二类必须挡掉的变量：它们不改「凭据」，改的是**可执行文件怎么理解自己**。
 *
 * 真实事故（2026-12-09，用户报「目录选定 VS Code 打开，好像打不开」）：
 * 点下去报 `Cannot find module 'D:\workspace-exercise\deepseek'` ——
 * VS Code 把目录当成 JS 入口文件去 `require` 了。
 *
 * 根因：DSH 自己是 Electron 宿主，`process.env` 里带着 `ELECTRON_RUN_AS_NODE=1`
 * （它靠这个用自带的 Node 跑脚本）。这个变量会被**每一个** Electron 程序读取：
 * 谁看见它，谁就把自己降级成纯 Node 运行时 —— 于是 VS Code / Slack / Discord /
 * Notion / Teams 这些 Electron 应用全部「打开就报错」或「打开个空白窗口」。
 *
 * 它不是凭据，`NEVER` 挡不住（名字里没有 KEY/TOKEN 之类），所以单独一条。
 * 用前缀而不是枚举：Electron 自己新增变量时不必跟着改。
 */
const HOST_ONLY = /^ELECTRON_/i

/**
 * 给「用户自己的程序」用的环境变量。
 *
 * 和 `minimalChildEnv()` 是**两件不同的事**，不要合并：
 *
 *   minimalChildEnv()  —— 给我们自己的辅助进程（powershell 对话框、reg、ls）。
 *                         它们只做一件固定的事，白名单足够，给得越少越好。
 *
 *   userProgramEnv()   —— 给用户点开的东西。用户点开的可能是 `nacos.bat`，
 *                         而这个 bat 第一行就是
 *                         `if not exist "%JAVA_HOME%\bin\java.exe" ... EXIT /B 1`。
 *                         它的运行前提**就是这台机器的环境**，不是我们能穷举的。
 *
 * 真实案例（2026-12-02）：nacos / redis / admin 三个 .bat 全都点不动，
 * 双击却能跑。查下来是白名单里没有 `JAVA_HOME` —— 子进程里 `%JAVA_HOME%`
 * 展开成空，`startup.cmd` 第一行检查直接 `EXIT /B 1`，**静默退出**，
 * 界面上表现成「点了没反应」。
 *
 * 那安全边界怎么办：§3.6.4 要挡的是**凭据**（模型 key / 云 token / 代理口令），
 * 不是「所有变量」。所以这里改成「全量透传、按名字挡凭据」：
 * 白名单漏一个就坏一次功能（而且是静默坏），黑名单漏一个才泄一次凭据 ——
 * 而凭据类的名字是可枚举的：`NEVER` 那几类就覆盖了绝大多数。
 *
 * 为什么不能干脆把父进程的 process.env 原样丢过去：那连 DSH 自己的 API key
 * 一起给出去。用户点开的是「他们的程序」，不该顺带看见「我们的凭据」。
 *
 * @param {Record<string, string|undefined>} [base] 默认 process.env
 * @returns {Record<string, string>}
 */
export function userProgramEnv(base) {
  const src = base && typeof base === 'object' ? base : process.env
  const out = {}
  for (const name of Object.keys(src)) {
    if (NEVER.test(name)) continue
    if (isHostOnlyEnv(name)) continue
    const v = src[name]
    if (typeof v === 'string' && v !== '') out[name] = v
  }
  return out
}

/**
 * 构造给本地子进程用的环境变量对象。
 *
 * @param {Record<string, string|undefined>} [base] 默认 process.env
 * @returns {Record<string, string>}
 */
export function minimalChildEnv(base) {
  const src = base && typeof base === 'object' ? base : process.env
  const out = {}
  for (const name of KEEP) {
    if (NEVER.test(name)) continue
    if (isHostOnlyEnv(name)) continue
    const v = src[name]
    if (typeof v === 'string' && v !== '') out[name] = v
  }
  return out
}

/**
 * 找出一个环境对象里「像凭据」的变量名。只用于测试与诊断输出，
 * 不要用它做放行判断（那是白名单的活）。
 *
 * @param {Record<string, string|undefined>} env
 * @returns {string[]}
 */
export function credentialKeysIn(env) {
  const src = env && typeof env === 'object' ? env : {}
  return Object.keys(src).filter((k) => NEVER.test(k)).sort()
}

/**
 * 这个变量名是不是「只属于宿主、不该传给孩子」的（比如 `ELECTRON_*`）。
 *
 * 单独导出来是给测试用的：`runPlan` 那条 `if (plan.verbatim)` 与
 * `HOST_ONLY` 这两行**很难通过行为测到**（一条要真起子进程、一条要
 * 父进程里刚好有 ELECTRON_RUN_AS_NODE），变异检查实测这两处都会存活。
 * 把判断抽成纯函数，测试就能直接钉住它，而不用去伪造整个宿主环境。
 *
 * @param {string} name
 * @returns {boolean}
 */
export function isHostOnlyEnv(name) {
  return HOST_ONLY.test(String(name || ''))
}
