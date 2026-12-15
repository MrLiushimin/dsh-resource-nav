/**
 * dsh-resource-nav —— 后端入口。
 *
 * 路由前缀 /resource-nav。前端用相对路径 `resource-nav/state` 调回来
 * （集合的代理就是靠前端 bundle 里第一段字面量去做前缀探测的，
 *  写成 `/state` 会在集合里 404）。
 *
 * 这里只做三件事：读改写存档、算候选打开方式、执行打开。
 * 业务规则全在 src/core/ 的纯函数里，这样 `node --test` 几十毫秒就能验完。
 */

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildCommandPlan, buildOpenPlan, buildRevealPlan, planToCommand, scriptExtFor, shellInvocationFor, terminalLaunchFor, terminalRunArgs, wrapScriptText } from './core/openplan.js'
import { bookmarksToDoc, mergeDocs, parseBookmarksHtml } from './core/bookmarks.js'
import { buildBookmarksHtml } from './core/browsers.js'
import { readProfileBookmarks, scanBrowserProfiles } from './host/browser-bookmarks.js'
import { buildIndex, compareItems, filterItems, findDuplicate, findDuplicateGroups, tagStats, ITEM_TYPES } from './core/query.js'
import { applyImport, buildExportDoc, planImport } from './core/transfer.js'
import { emptyState, LAST_NODE_ALL, makeItem, makeNode, normalizeState, statsOf, SCHEMA_VERSION } from './core/store.js'
import { compareOrder, flattenTree, moveNode, nextOrder, ROOT, selfAndDescendants } from './core/tree.js'
import { localizePresetNames, mergePresetGroups } from './core/presets.js'
import { langFromRequest, makeT, phrase, toLang } from './core/i18n.js'
import { baseNameLoose, candidatesFor, clearCandidateCache, dirOpeners, installedApps, shellCandidates } from './host/openers.js'
import { assetDirOf, assetStats, contentTypeOf, readAsset, saveAsset, sweepAssets } from './host/assets.js'
import { createAuditLog, PRIVILEGED, summarizeTarget } from './host/audit-log.js'
import { pickPath, typeFromPicked } from './host/picker.js'
import { installSelfGuard } from './host/self-guard.js'
import { userProgramEnv } from './host/spawn-env.js'
import { createStore, dshHome } from './host/store-file.js'

export const name = 'dsh-resource-nav'
export const ROUTE = '/resource-nav'

/**
 * 本插件的根目录。自保护要拿它去比对崩溃堆栈里是不是自己的文件，
 * 所以必须在模块加载期就算准 —— 到 apply 里再算也可以，但 import.meta.url
 * 是常量，没有理由拖到后面。
 */
const PATH_OF_THIS_PLUGIN = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

/**
 * 插件自身的版本号，从 package.json 读。
 *
 * 为什么不在代码里写死：这里曾经写死 `0.1.0`，而 package.json 已经走到
 * 1.0.1 —— 于是 `/meta` 报的版本和实际装的版本对不上，排查「装的是哪一版」
 * 时会被它直接带沟里（升级完还以为没生效）。版本号只有一个来源。
 *
 * 读不到就退回 'unknown'：打包漏了文件、磁盘权限之类都不该让 /meta 整个挂掉，
 * 那会让最简单的健康检查变成 500。
 */
let pluginVersion
function versionOfThisPlugin() {
  if (pluginVersion !== undefined) return pluginVersion
  try {
    const v = JSON.parse(fs.readFileSync(path.join(PATH_OF_THIS_PLUGIN, 'package.json'), 'utf8')).version
    pluginVersion = typeof v === 'string' && v.trim() ? v.trim() : 'unknown'
  } catch {
    pluginVersion = 'unknown'
  }
  return pluginVersion
}

/* ---------------- HTTP 小工具 ---------------- */

function sendJson(res, code, body) {
  const text = JSON.stringify(body)
  res.statusCode = code
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(text)
}

function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limit) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw.trim()) return resolve({})
      try {
        const parsed = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw)
        // 审计要在「路由不知道 body 长什么样」的地方也能写，所以在这里留一份。
        // 用 WeakMap 而不是改函数签名：handler 里有十几处 `readBody(req)`，
        // 挨个加参数既吵又容易漏，漏一个就少一条审计。
        try { BODY_SEEN.set(req, parsed) } catch { /* req 不是对象也就算了 */ }
        resolve(parsed)
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

/** readBody 看过的请求体（只为了审计留痕，不参与业务） */
const BODY_SEEN = new WeakMap()

/**
 * 把 `req.url` 归一化成「去掉前缀之后的路由名」。
 *
 * 两种宿主给进来的 req.url 形状不一样：
 *   · 独立装在 DSH：/resource-nav/state   （带完整前缀）
 *   · 集合里跑：   /resource-nav/state  也一样 —— 集合会把 req.url 改写成
 *     「插件注册的路由前缀 + 剩余路径」再调 handler（见 workbench-hub 的
 *     src/hub/service.js handleByOwnHost）。
 * 所以统一在两边都剥一次自己的前缀，剩下的当路由名。少剥这一层，集合里
 * 所有接口都会 404（错误信息是「没有这个接口：resource-nav/state」）。
 */
function routeNameOf(url) {
  return url.pathname
    .replace(/^\/+/, '')
    .replace(new RegExp('^' + ROUTE.replace(/^\/+/, '') + '/?'), '')
    .replace(/\/+$/, '')
}

/** 鉴权：独立装在 DSH 时 connection 会验 cookie；在集合里集合已经验过了 */
export function requestRejection(ctx, req) {
  const connection = ctx.get('connection')
  if (typeof connection?.requestRejection !== 'function') return 403
  return connection.requestRejection({ headers: req.headers })
}

/**
 * 新宿主（DSH >= 0.3）的鉴权约定与旧版不同：
 *   · `connection.requestRejection` 已经移除（官方 upgrade-guide 明说改走 WebServer 路由的
 *     `auth` 声明）；路由默认 `required`，应用前由宿主自己验 cookie / Host-Origin；
 *     有 `auth` 函数时宿主问它每个请求要 `anonymous` 还是 `required`；
 *   · 放行后 handler 的第三个参数 `peer` 就是已认证身份（匿名路由可能没有）。
 *
 * 旧宿主（0.2.x 及更早）的 register 不认识 `auth` 字段，多传会被忽略，
 * 所以这里只在「没有 requestRejection 的新宿主」上切换到新契约。
 */
function hasLegacyAuth(ctx) {
  try {
    return typeof ctx.get('connection')?.requestRejection === 'function'
  } catch {
    return false
  }
}

/* ---------------- 打开 ---------------- */

/**
 * 执行一个打开计划。
 * 刻意用 execFile（参数数组、不过 shell）：路径里的空格、& 、中文都不用转义，
 * 也不会因为拼接字符串被注入。
 *
 * 这里踩过一个很贵的坑：原来写的是
 *   execFile(plan.file, plan.args, { windowsHide: false, timeout: 15_000 }, cb)
 * 结果「用插件打开的应用，过一会儿自己关了」。
 * 原因是 timeout 到点后 Node 会 **杀掉这个子进程**；而用户点开的
 * 记事本 / Chrome / 某个 exe 恰好就是这个子进程（没 detach 的时候它是直系子节点）。
 * 应用本身没问题，是我们的超时把它收了。
 *
 * 所以真正的打开一律 detached + stdio:'ignore' + unref()：
 *   - detached：脱离父进程的进程组，父进程退出/被杀都不连累它
 *   - stdio:'ignore'：不占管道。留着管道的话，子进程写满缓冲区会被阻塞，
 *     而且父进程一退出管道就断，应用可能跟着收到 EPIPE
 *   - unref()：不让 Electron 的宿主进程为了等它而拖着不退
 * 唯一保留 timeout 的是「探测性」调用（dryRun 不执行；这里没有别的探测）。
 */
/**
 * 给「打开用户程序」这一步算出 execFile 的选项。
 *
 * 单独抽出来是为了**能被测试钉住**：这段全是「一个布尔写错的差别」，
 * 而它只有在真跑子进程时才看得出来 —— 变异检查实测过，
 * `if (plan.verbatim)` 改成 `if (false)` 时整套测试仍然全绿。
 * 抽成纯函数之后，测试可以直接断言四个字段，不用起任何进程。
 *
 * @param {object} plan buildOpenPlan 的产物
 * @returns {object} 交给 execFile 的 options
 */
export function spawnOptionsFor(plan) {
  // windowsHide 必须是 false —— 这里打开的是**用户自己的程序**，其中
  // cmd.exe / powershell.exe 是控制台程序。windowsHide:true 会给子进程
  // 加 CREATE_NO_WINDOW：进程**确实起来了**，但没有窗口、没有控制台，
  // 用户看到的是「点了没反应」。而 tasklist 里能看到它、exit 也正常，
  // 所以这 bug 从进程层面完全看不出来。
  //
  // env 用 userProgramEnv() 而不是 minimalChildEnv()：用户点开的可能是
  // `nacos.bat`，它第一行就查 `%JAVA_HOME%\bin\java.exe`，还依赖
  // 一大堆 java / maven / git 的变量。给最小白名单 = 静默坏掉。
  // 真 bug（2026-12-09 实测，用户原话「目录/项目使用 git-bash 和 powershell 还是打不开」）：
  //
  // `detached: true` 在 Windows 上等价于 DETACHED_PROCESS —— 子进程**不继承**父进程
  // 的控制台，也**不会被分配新的**。控制台程序（cmd / powershell / bash / pwsh）
  // 于是拿到一个**隐藏**控制台：进程活着、cwd 也对、能执行，但用户屏幕上什么都不出现。
  // 实测：同一份 powershell，detached 时 GetConsoleWindow 得到一个 handle 但
  // IsWindowVisible=false；换成 `cmd /c start ""` 才拿到可见窗口。
  //
  // 所以这里**不能再用 detached 拉控制台程序**。修法见 terminalLaunch()：
  // 用 `cmd /c start "" /D "<dir>" <prog> <args>` 把窗口要回来。
  //
  // 非控制台程序（记事本、VSCode、浏览器…）不需要这个 —— 它们自己有 GUI，
  // detached 只影响控制台分配，对它们是有利的（不拖住宿主）。
  // needsConsole 的那一支（已被 consoleLaunch 改写成 `cmd /c start "" …`）
  // **不能再带 detached**。
  //
  // 这是「用 git-bash / powershell 打开目录还是打不开」的第二个根因：
  // consoleLaunch 把计划换成了 `cmd /c start`，但这里仍然无条件 detached:true —
  // 于是连那层 cmd.exe 自己都是 DETACHED_PROCESS（不分配控制台），
  // `start` 只能在那个隐藏的控制台里造窗口，用户屏幕上依然什么都不出现。
  //
  // 反过来才对：宿主（Electron）本来没有控制台，不带 DETACHED_PROCESS 时
  // Windows 会给 cmd.exe **新分配一个**可见控制台，`start` 再由它派生目标窗口。
  // 带 stdio:'ignore' 已经足够让我们不持有管道、不必等它退出。
  const needsWindow = Boolean(plan && plan.needsConsole)
  const opts = {
    windowsHide: false,
    detached: !needsWindow,
    stdio: 'ignore',
    // launchEnv 要和用户程序环境合并，不能二选一：前者只装「这次 start 要展开的
    // 那几个路径」，后者是「用户程序能跑起来所需的整台机器环境」。丢掉任何一边
    // 都会静默坏 —— 丢 launchEnv 是路径展开成空，丢 userProgramEnv 是 nacos.bat
    // 找不到 %JAVA_HOME% 直接 EXIT /B 1。
    env: { ...userProgramEnv(), ...((plan && plan.launchEnv) || {}) },
  }
  // 命令类型要 verbatim：命令文本里的引号必须原样到达 shell。
  // 不加的话 Node 会把 `"` 转义成 `\"`，cmd.exe 不认，报
  // 「文件名、目录名或卷标语法不正确」（见 openplan.js cmd 分支的实测记录）。
  // 只认 plan 自己标的这个标志 —— 路径类型的参数**需要**那层自动引号。
  if (plan && plan.verbatim) opts.windowsVerbatimArguments = true
  // 「在这个目录开终端」：cwd 才是正确表达。路径本身不进 argv（见
  // openplan.js 里 isTerminal / terminalArgs 的注释）。
  if (plan && plan.cwd) opts.cwd = plan.cwd
  return opts
}

/**
 * 给 `cmd /c start` 拼参数用：带空格的参数必须自己加引号（verbatim 模式下没人替你加）。
 *
 * ★ 这里**只处理空白与引号**，不负责挡 cmd 元字符 —— 因为挡不住。
 * 元字符（`& | ^ % ( ) !`）在 cmd 的解析顺序里比引号更早生效，加引号也不安全
 * （实测：`cd /D "D:\a|b"` 仍然报「文件名、目录名或卷标语法不正确」；
 * `"D:\lit%USERNAME%dir"` 在引号内**照样**被展开成用户名）。
 * 所以真正的防线不是转义，而是**用户路径根本不进命令串** —— 见 launchEnvFor()。
 */
function quoteForCmd(s) {
  const v = String(s ?? '')
  return /[\s"]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v
}

/**
 * 计划里的用户路径 → 一组只给这次 spawn 用的环境变量，命令串里只留 `%名字%`。
 *
 * 为什么非这样不可（2026-12-10 维护者 polang233 在插件索引复核时点名要求，
 * 原话「新版请将目录作为独立参数传给终端，避免把文件夹路径拼进 shell 命令」）：
 *
 * 原来 consoleLaunch 把目录与程序路径**直接拼进** `start "" /D <目录> <程序>`。
 * 只要路径里有一个 cmd 元字符，那条命令就散了。实测（本机逐条跑过）：
 *
 *   D:\a & b\demo   → `&` 把命令切成两半，报「'h' 不是内部或外部命令」，
 *                     窗口开在别处 —— 用户看到的是「点了没反应」
 *   D:\x^y\demo     → `^` 是转义符，把后面的字符吃掉，目录不存在
 *   D:\100%cert     → 单个 `%` 侥幸活着；但成对的 `%USERNAME%` 会被展开成用户名
 *   D:\a|b          → 即使加引号也报「语法不正确」（管道符在引号外仍被解析）
 *
 * 而这些路径**是合法的**：Windows 只禁 `\ / : * ? " < > |`，`& ^ % ( ) !`
 * 全都能出现在真实的目录名里（`D:\AT&T`、`C:\100%完工` 都很常见）。
 *
 * 为什么用环境变量而不是别的路：
 *   - 实测 `cd /D "%RNV_CWD%"` / `start "" /D "%RNV_CWD%"` 八种元字符路径全部正确
 *     —— cmd 展开 `%VAR%` 得到的是**参数值**，不会再拿它去解析元字符，
 *     也不会二次展开里面的 `%`（`%RNV_CWD%` 展开出 `lit%USERNAME%dir` 时，
 *     那个 `%USERNAME%` 保持字面量）。
 *   - `windowsVerbatimArguments` 保住的是「整串原样到达 cmd」，
 *     环境变量保住的是「值不被当命令解析」，两层互补，缺一层就漏。
 *
 * 为什么不干脆不用 `start`（那就不需要拼串了）：`start` 是 Windows 上让
 * 控制台程序拿到**可见窗口**的唯一可靠办法（见 consoleLaunch 的注释），
 * 而它偏偏是 cmd 内建命令，只能走命令串。
 *
 * @param {{file?:string, args?:string[], cwd?:string|null}} plan
 * @returns {{args:string[], env:Record<string,string>}} 命令串片段 + 要注入的环境
 */
export function launchEnvFor(plan) {
  const env = {}
  const args = []
  if (plan && plan.cwd) {
    env.RNV_LAUNCH_DIR = String(plan.cwd)
    args.push('/D', '"%RNV_LAUNCH_DIR%"')
  }
  if (plan && plan.file) {
    env.RNV_LAUNCH_PROG = String(plan.file)
    args.push('"%RNV_LAUNCH_PROG%"')
  }
  for (const [i, a] of (plan && plan.args ? plan.args : []).entries()) {
    const name = 'RNV_LAUNCH_ARG' + i
    env[name] = String(a)
    args.push('"%' + name + '%"')
  }
  return { args, env }
}

/**
 * 把一个「必须看得见窗口」的计划，改写成 `cmd /c start "" /D <目录> <程序> <参数>`。
 *
 * 为什么非这样不可（2026-12-09 真机实测，用户原话「目录/项目使用 git-bash 和
 * powershell 还是打不开」）：
 *   - `detached: true` 在 Windows 上 = DETACHED_PROCESS：**既不继承父控制台，
 *     也不分配新的**。控制台程序于是拿到一个隐藏控制台 —— 进程活着、cwd 正确、
 *     命令也执行了，但屏幕上什么都不出现。用户看到的就是「点了没反应」。
 *     实测同一份 powershell：detached 时 GetConsoleWindow 有句柄但
 *     IsWindowVisible = false；走 `cmd /c start` 才变成可见。
 *   - 光把 detached 去掉**没用**：实测 detached:false 仍是隐藏窗口（宿主本身
 *     没有控制台可继承）。
 *   - `start` 必须带一个空标题 `""`，否则第一个带引号的参数会被当成窗口标题
 *     吞掉，程序根本不启动。
 *   - 目录必须用 `/D` 显式给。靠 execFile 的 cwd 不行的实测结果：`start` 用的是
 *     cmd.exe **自己**的目录，`/c` 作用域里的一切不影响它 —— 探针里 cwd 传了，
 *     子进程报回来的还是别的目录。
 *
 * @param {{file:string, args:string[], cwd?:string}} plan
 * @returns {{file:string, args:string[], verbatim:true, cwd:null}}
 */
export function consoleLaunch(plan) {
  // ★ 目录与程序路径**不进命令串**，全部经环境变量传（见 launchEnvFor 的注释）。
  // 拼进命令串时，路径里一个 `&` 就能把窗口开到别处、一个 `%USERNAME%`
  // 就能把目录变成用户名 —— 而这在界面上只表现为「点了没反应」。
  const built = launchEnvFor(plan)
  const parts = ['start', '""', ...built.args]
  // 整串一个参数 + windowsVerbatimArguments：引号必须原样到达 cmd，
  // 否则 Node 会把它们转义成 \" 然后 cmd 不认（和 cmd 类型那个坑同源）。
  //
  // needsConsole 要**继续往下传**：spawnOptionsFor 靠它决定别再带
  // DETACHED_PROCESS（见那里的注释）。原样保留的还有 cwd 的语义 ——
  // 目录已经进了 /D，但 cwd 设成 null 是为了不让 execFile 再 chdir 一次
  // 影响 cmd 自己（`start` 只用 /D）。
  //
  // launchEnv 同样是「继续往下传」的字段：spawnOptionsFor 会把它并进
  // userProgramEnv()。漏传的话命令串里的 %RNV_LAUNCH_*% 展开成空，
  // start 会把空参数当目录 —— 表现又是一次「点了没反应」。
  return {
    file: process.env.ComSpec || 'cmd.exe',
    args: ['/c', parts.join(' ')],
    verbatim: true,
    cwd: null,
    needsConsole: true,
    launchEnv: built.env,
  }
}

/**
 * 决定「真正交给 execFile 的是什么」：原计划，还是换成 `cmd /c start` 那一路。
 *
 * 为什么单独抽出来（变异检查实测）：`runPlan` 里那一行 `plan.needsConsole && …`
 * 改成 `const launch = plan`（拼好了却不用）时，整套测试**仍然全绿** ——
 * 因为没有人测「runPlan 到底走没走那条路」，只有真机点一下才知道。
 * 抽成纯函数之后，测试可以直接断言「要窗口的换成 start、不要窗口的保持原样」。
 *
 * @param {{file:string,args:string[],cwd?:string,needsConsole?:boolean}} plan
 * @param {string} [platform]  默认取 process.platform，测试时显式传
 * @returns {object} 交给 execFile 的计划
 */
export function launchFor(plan, platform = process.platform) {
  // 命令类型：先落脚本文件，再按 shell 家族拼执行参数（见 materializeCommand）
  if (plan && plan.scriptText && plan.ok) {
    const scripted = materializeCommand(plan, platform)
    // ★ 光在 scripted 上标 needsConsole **不够** —— 那只是个字段，没人读它。
    // 要真的拿到可见窗口，必须在这里就换成 consoleLaunch（`cmd /c start ""`）。
    // 这一步漏掉的后果正是用户报的「命令点了没反应」：进程起来了、命令也执行了，
    // 但窗口是隐藏的。变异检查踩过同类坑（见 launchFor 旧注释）。
    if (scripted.needsConsole && platform === 'win32') return consoleLaunch(scripted)
    return { ...scripted, verbatim: false }
  }
  if (plan && plan.needsConsole && platform === 'win32') return consoleLaunch(plan)
  return plan
}

/**
 * 命令类型：把命令写成临时脚本文件，再让 shell 去跑那个文件。
 *
 * 为什么不是把命令文本当参数传（原来就是这么干的，而且坏了）：
 * 见 core/openplan.js 里 buildCommandPlan 的长注释 —— 引号被两层转义吃掉、
 * cmd 只执行第一行、中文路径被 GBK 解读、跑完立刻关窗、以及最要命的
 * 「进程起来了但窗口不可见」。写进文件一次绕开前三个，后两个靠
 * needsConsole + 各 shell 的「留住窗口」参数。
 *
 * 每条分支都有探针背书（scripts/_probe-keep.mjs / _probe-scriptfile.mjs /
 * _probe-cmdzh4.mjs，跑完就删，结论抄在下面）：
 *   - 直接 `cmd /c 脚本.cmd`           → 命令真的执行了（文件写出 ok）
 *   - `cmd /k 脚本.cmd`  + start       → 窗口留着，命令也跑了
 *   - `powershell -NoExit -File 脚本`  → 同上
 *   - 两层 cmd 嵌套拼命令串            → 引号被吃，写出空内容（这就是被废弃的那条路）
 *
 * @param {object} plan buildCommandPlan 的产物（含 scriptText / scriptKind）
 * @param {string} scriptPath 已经落盘的脚本绝对路径
 * @param {string} [platform]
 * @returns {object} 交给 execFile 的计划
 */
export function scriptLaunchFor(plan, scriptPath, platform = process.platform) {
  const kind = plan.scriptKind
  const shell = plan.file
  const pre = plan.args || []

  // ★ 用户选了「用什么跑」= 一个终端（wt / iTerm / gnome-terminal…）：
  // 组「终端 → shell → 脚本」三层，别再写死成系统默认终端。
  // 用户原话（m41929）：「mac 和 win 也要看默认使用什么命令行工具打开之类的;
  // 看系统默认,或者系统没有默认的,你也要设置个电脑有的工具啥的;mac 的比如说
  // iterm 或者什么其他的;反正优先电脑自带的;也需要可以选择其他程序」
  // 以前这里 darwin 写死 Terminal、linux 写死 x-terminal-emulator，
  // 选了 iTerm 也还是弹 Terminal —— 等于选区没用。
  if (plan.terminal && plan.terminal.cmd) {
    return terminalLaunchFor(plan.terminal, shellInvocationFor(kind, shell, pre, scriptPath), scriptPath, platform)
  }

  if (platform === 'darwin') {
    // mac 上从 GUI 里 spawn 一个 shell 是**没有窗口**的（宿主没有 tty），
    // 所以必须借 Terminal.app 来开：`open -a Terminal <文件>` 会让 Terminal
    // 在新窗口里执行这个文件（这就是 .command 后缀的用途）。
    // 用 open 而不是 osascript：后者要把整条命令塞进 AppleScript 字符串，
    // 引号转义比这里复杂一个量级，而收益为零。
    //
    // 这一支只在**用户没指定终端**时走到 —— 默认就是系统自带的 Terminal
    // （用户要求「优先电脑自带的」）。iTerm / Warp 等要在候选里选一次，
    // 选完会走上面 terminalLaunchFor 那一支。
    return { file: 'open', args: ['-a', defaultTerminalApp(platform), scriptPath] }
  }

  if (platform !== 'win32') {
    // Linux：同样先问系统。`$TERMINAL` 是 XDG 里约定的用户选择，
    // 猜不到才退回 x-terminal-emulator（Debian 系）→ gnome-terminal。
    const t = defaultTerminalApp(platform)
    const runArgs = terminalRunArgs(t) || ['-e']
    return { file: t, args: [...runArgs, '/bin/sh', scriptPath] }
  }

  // Windows：needsConsole 让它走 consoleLaunch（`cmd /c start ""`）拿到可见窗口。
  // 具体参数由 shellInvocationFor 给（与「终端那一层」共用同一份，防止两处漂移）
  return { ...shellInvocationFor(kind, shell, pre, scriptPath), needsConsole: true }
}

/**
 * `TERM_PROGRAM` 的值 → 真实 App 名字的候选。
 *
 * mac 上各家终端写进来的值跟 `/Applications` 里的名字经常不一样，
 * 直接拿去 `open -a` 会开不起来（用户看到的就是「点了没反应」）。
 * 每个值给的是一串候选（同一个终端不同版本报法不同），按顺序取第一个真装着的。
 */
const TERM_PROGRAM_APPS = {
  'iterm.app': ['iTerm', 'iTerm2'],
  iterm: ['iTerm', 'iTerm2'],
  iterm2: ['iTerm2', 'iTerm'],
  apple_terminal: ['Terminal'],
  terminal: ['Terminal'],
  warpterminal: ['Warp'],
  warp: ['Warp'],
  alacritty: ['Alacritty'],
  kitty: ['kitty'],
  wezterm: ['WezTerm'],
  hyper: ['Hyper'],
  ghostty: ['Ghostty'],
}

/** `/Applications/<App>.app` 是否存在（算默认实现，测试里可替换）。 */
function defaultAppExists(app) {
  try {
    if (app === 'Terminal') {
      // 系统自带的 Terminal 在 Catalina 起搬到了 /System/Applications/Utilities，
      // 和 openers.js 里 macLinuxTerminals 的 roots 保持同一份位置表 ——
      // 两处各写一遍就会一边找得到一边找不到（表现：默认终端莫名其妙变 Terminal）。
      return (
        fs.existsSync('/System/Applications/Utilities/Terminal.app') ||
        fs.existsSync('/Applications/Utilities/Terminal.app') ||
        fs.existsSync('/Applications/Terminal.app')
      )
    }
    return fs.existsSync(`/Applications/${app}.app`) || fs.existsSync(`${os.homedir()}/Applications/${app}.app`)
  } catch {
    return false
  }
}

/**
 * 平台默认终端 —— 取系统自己声明的那一个，猜不到才用兜底。
 *
 * 为什么不能写死：mac 上写死 Terminal 就等于「选了 iTerm 也没用」；
 * Linux 上写死 `x-terminal-emulator` 在 Fedora / Arch 上根本不存在（那是
 * Debian 的 alternatives 名字），表现是「点了没反应」。
 *
 * @param {string} platform
 * @param {NodeJS.ProcessEnv} [env]
 */
export function defaultTerminalApp(platform, env = process.env, exists = null) {
  if (platform === 'darwin') {
    // Apple 官方就把 TERM_PROGRAM 当「当前终端是谁」的公开约定。
    // 取不到时 Terminal 一定在（系统自带），符合「优先电脑自带的」。
    const t = String(env.TERM_PROGRAM || '').trim().toLowerCase()
    // ★ 不能把 TERM_PROGRAM 的值直接当 App 名交给 `open -a`：
    //    · iTerm2 报的是 `iTerm.app`（带后缀），`open -a iTerm.app` 打不开；
    //    · Terminal.app 报的是 `Apple_Terminal`；
    //    · Warp 报的是 `WarpTerminal`。
    // 三个都不是 /Applications 里的真实名字 —— 这正是「选了 iTerm 还是弹
    // Terminal」在 mac 上的第二种成因（第一种是写死 'Terminal'）。
    const apps = TERM_PROGRAM_APPS[t]
    if (!apps) return 'Terminal'
    // `open -a` 对不存在的 App 会直接报错、什么都不发生（用户看到「点了没反应」），
    // 所以认出来了也要先确认它真的装着，装不上就安全地退回系统 Terminal。
    const has = exists || defaultAppExists
    for (const app of apps) {
      if (has(app)) return app
    }
    return 'Terminal'
  }
  if (platform === 'win32') return String(env.ComSpec || 'cmd.exe')
  const t = String(env.TERMINAL || '').trim()
  return t || 'x-terminal-emulator'
}

/**
 * 把「命令类型的计划」落成一个真实脚本文件，返回可直接执行的新计划。
 *
 * 生命周期：文件写到系统临时目录，跑完 **10 分钟**后才删 —— 不能立刻删，
 * shell 是异步起来的，删早了它读不到脚本（表现又是「点了没反应」）。
 * 10 分钟足够任何交互式命令起来，也不至于堆满临时目录。
 *
 * 编码与换行由 wrapScriptText 决定（cmd 要 CRLF + chcp、ps1 要 BOM），
 * POSIX 还要 chmod 755 —— mac 的 Terminal 对 .command 文件要求可执行位。
 */
function materializeCommand(plan, platform) {
  // 幂等：dryRun 会先调一次 launchFor 给探针看，真正执行时再调一次。
  // 不缓存的话每次生成一个新文件（同一段命令落两三个脚本），跑完各自 10 分钟才清。
  if (plan._scriptPath && fs.existsSync(plan._scriptPath)) {
    return scriptLaunchFor(plan, plan._scriptPath, platform)
  }
  const kind = plan.scriptKind
  // mac 用 .command：Terminal.app 只对 .command 双击即执行
  const ext = platform === 'darwin' ? '.command' : scriptExtFor(kind)
  const file = path.join(os.tmpdir(), `rnv-cmd-${process.pid}-${Date.now().toString(36)}${ext}`)
  // keepAlive 只对 POSIX 家族有意义（cmd 有 /k、PowerShell 有 -NoExit）。
  // 为什么必须传：Windows 上的 Git Bash 脚本读完就退出，窗口跟着关掉 ——
  // 用户看到「闪一下」，和「打不开」没有区别（真机实测见 wrapScriptText 注释）。
  const { body, bom } = wrapScriptText(plan.scriptText, kind, { keepAlive: plan.keepOpen !== false })
  fs.writeFileSync(file, (bom ? '\ufeff' : '') + body, 'utf8')
  if (kind !== 'cmd') {
    try { fs.chmodSync(file, 0o755) } catch { /* Windows 上无所谓，失败不影响 */ }
  }
  setTimeout(() => { try { fs.unlinkSync(file) } catch { /* 已经被清了 */ } }, 10 * 60_000).unref?.()
  plan._scriptPath = file
  return scriptLaunchFor(plan, file, platform)
}

/**
 * 把「真正要交给 execFile 的东西」摘成可公开的形状，给 dryRun 用。
 *
 * 为什么需要（2026-12-10 实测）：`command` 走的是 planToCommand()，那是
 * **给人复制到终端里**的可读形式 —— 它按原始 plan 拼，看不到 launchFor()
 * 之后的换路（`cmd /c start` + 环境变量）。拿它当探针判据会得出
 * 「修复没生效」的假结论（本机实际就是这么误红过一次）。
 *
 * ★ 只摘 RNV_LAUNCH_* 这几个自己造的变量，**绝不**把整个 env 发出去 ——
 * 那里有用户的 JAVA_HOME、代理口令等等，dryRun 是给探针看的，不是给导出用的。
 *
 * @param {object} launch launchFor() 的结果
 * @returns {{file:string,args:string[],verbatim:boolean,needsConsole:boolean,cwd:string|null,launchEnv:Record<string,string>}}
 */
export function publicExec(launch) {
  const l = launch && typeof launch === 'object' ? launch : {}
  const launchEnv = {}
  for (const [k, v] of Object.entries((l && l.launchEnv) || {})) {
    if (/^RNV_LAUNCH_/.test(k)) launchEnv[k] = String(v)
  }
  return {
    file: String(l.file || ''),
    args: Array.isArray(l.args) ? l.args.map(String) : [],
    verbatim: Boolean(l.verbatim),
    needsConsole: Boolean(l.needsConsole),
    cwd: l.cwd === null ? null : (l.cwd ? String(l.cwd) : null),
    launchEnv,
  }
}

function runPlan(plan) {
  return new Promise((resolve) => {
    if (!plan || !plan.ok) return resolve({ ok: false, error: plan?.error || '无法打开' })
    // 要窗口的那一支换条路走（见 consoleLaunch 的注释）
    const launch = launchFor(plan)
    const opts = spawnOptionsFor(launch)
    try {
      const child = execFile(launch.file, launch.args, opts, (err) => {
        // detached 之后这个回调一般不会来；来了也只是「启动失败」，不是「应用退出了」
        if (err && err.code === 'ENOENT') resolve({ ok: false, error: `找不到程序 ${launch.file}` })
      })
      child.on('error', (err) => {
        resolve({ ok: false, error: err?.code === 'ENOENT' ? `找不到程序 ${plan.file}` : (err?.message || '打开失败') })
      })
      // 立刻当成成功：我们要的是「拉起来了」，不是「等它退出」。
      // unref 让宿主不必等这个子进程。
      child.unref()
      setTimeout(() => resolve({ ok: true, detached: true }), 300)
    } catch (e) {
      resolve({ ok: false, error: e?.message || '打开失败' })
    }
  })
}

/* ---------------- 主逻辑 ---------------- */

export default {
  inject: ['webServer', 'connection'],

  apply(ctx) {
    // 数据目录只算一次（apply 期间 DSH_HOME 才是对的，见 store-file.js 顶部注释）
    const dir = path.join(dshHome(), 'resource-nav')
    const store = createStore({ dir, normalizeState, emptyState })
    // 审计文件与 state.json 同目录，但**不是同一份文件** —— state 每次保存
    // 都整份重写，混进去会把审计冲掉（见 audit-log.js 顶部）。
    const audit = createAuditLog({ file: path.join(dir, 'audit.jsonl') })
    const platform = process.platform
    // 系统对话框的同步锁：一个面板连点两次会弹两个窗口，第二个藏在第一个后面。
    let picking = false

    /**
     * 启动时预热一次「已安装的程序」扫描。
     *
     * 用户原话（m27882）：「不是每次打开路径都扫描,是安装这个插件或者打开
     * dsh,或者什么时候需要扫描一下」。三处缺一不可：
     *   - 装插件 / 打开 DSH → 这里（apply 被调用的那一刻）
     *   - 刚装完新软件 → 设置页的「重新扫描」
     *   - 平时 → 候选缓存一分钟
     *
     * 为什么用 setTimeout(0) 而不是直接调：apply 期间 DSH 正在装插件、注册
     * 路由，这时候去跑三个 `reg query`（每个上限 2.5 秒）会把启动拖慢 ——
     * 而启动慢是用户能直接感觉到的。推迟一拍，让它落在 idle 里。
     *
     * 为什么吞掉一切异常：预热失败只意味着「第一次点候选会现场再扫」，
     * 那本来就是缓存未命中的正常路径。为它抛错等于把可选优化变成启动故障。
     */
    const warmTimer = setTimeout(() => {
      try {
        dirOpeners({ platform })
      } catch {
        /* 预热失败无所谓，候选缺失时会现场再算 */
      }
    }, 0)
    // 插件卸载/热重载时别留一个已经排队的钩子
    ctx.effect(() => () => clearTimeout(warmTimer), 'dsh-resource-nav: warm opener scan')

    /**
     * `lang` 只在**读出来的时候**用于预设分组的名字（见 presets.localizePresetNames）。
     * 不复写存档：用户的档里存的还是他当初看到的那份名字，界面语言是请求属性，
     * 不是数据属性 —— 两个人用同一个库、一个中文界面一个英文界面，也不该互相覆盖。
     */
    const state = (lang = 'zh') => {
      const s = store.load()
      const loc = localizePresetNames(s.nodes, lang)
      const nodes = loc.nodes
      return {
        ...s,
        nodes,
        stats: statsOf({ ...s, nodes }),
        tags: tagStats(s.items),
        flatNodes: flattenTree(nodes),
        platform,
        schemaVersion: SCHEMA_VERSION,
      }
    }

    /**
     * dsh 生态的安装验证流水线会加载插件并执行**白名单内的受限冒烟动作** ——
     * 官方口径是 `ping` / `health` / `metadata` / `fixture` 四个词
     * （dsh.so 的 L5「安装已验证」就是这么判的：沙盒里 `dsh web` 真启动、
     * 探针打这几个名字、要求 HTTP 可访问 + 插件清单 active）。
     *
     * 原来这四个名字我们一个都没有，探针打过来全是 `没有这个接口：ping`，
     * 于是 L5 一律 failed —— 插件本身是好的，是我们没接这个话。
     *
     * 之所以敢让它们在**鉴权之前**应答：回的是一张**常量身份卡**，
     * 一条用户数据都不含 —— 不读存档、不列目录、不碰任何文件。
     * `fixture` 也不写任何东西（名字听着像「造测试数据」，但沙盒要的只是
     * 「这个插件认这个词」；真去写等于把一次验证变成用户库里的脏数据）。
     * 真正读数据的路由（`state`、`item`、`open`、`asset`……）一个字节都没放宽。
     */
    const SMOKE = Object.freeze({
      ping: () => ({ pong: true, name, version: versionOfThisPlugin() }),
      health: () => ({ ok: true }),
      metadata: () => ({
        name,
        version: versionOfThisPlugin(),
        route: ROUTE,
        types: ITEM_TYPES,
        platform,
        schemaVersion: SCHEMA_VERSION,
      }),
      fixture: () => ({ fixture: true, empty: true }),
    })

    const handler = async (req, res, peer) => {
      const url = new URL(req.url, 'http://placeholder')
      const route = routeNameOf(url)
      const q = url.searchParams
      const method = (req.method || 'GET').toUpperCase()

      // 冒烟动作先于鉴权，原因见上面 SMOKE 的注释。
      //
      // 这里刻意放宽两处，都是为了「我们控制不了探针怎么发请求」：
      //   - **HEAD 也算**。探针先 HEAD 探活、再 GET 取 body 是常见写法，
      //     而 HEAD 被 401 挡回去的话，站点会记成「无响应」，和真失败一样。
      //   - **名字不分大小写**。`Ping` / `PING` 都认（正规化成小写再查表）。
      // 放宽的只有这四个常量名，别的路由一个字节没动。
      //
      // 必须 `Object.hasOwn` 而不是直接取下标：`SMOKE['constructor']` 会沿原型链
      // 拿到 `Object` 的构造函数（真值！），那会把一个攻击者可控的名字变成 200。
      const smokeKey = route.toLowerCase()
      const smoke = Object.hasOwn(SMOKE, smokeKey) ? SMOKE[smokeKey] : null
      if ((method === 'GET' || method === 'HEAD') && smoke) {
        return sendJson(res, 200, smoke())
      }

      // 旧宿主：照旧走 connection.requestRejection；
      // 新宿主：宿主已按 `auth` 契约先鉴权并把 peer 作为第三参传进来，
      // 这里再兜一层 —— 没有 peer 一律拒绝（即使宿主将来不再鉴权也不放行）。
      const rejection = legacyAuth
        ? requestRejection(ctx, req)
        : peer ? undefined : 403
      if (rejection) {
        // 这一条在 LANG 算出来之前就要回，所以自己算一遍。
        //
        // 未授权只会出现在「没带凭证直接打接口」的场合，正常界面碰不到；
        // 但既然是要给人看的字，就跟着语言走 —— 一半英文一半中文，
        // 用户会以为那是另一个插件串过来的。
        let saved = 'zh'
        try {
          const peeked = store.peek()
          saved = (peeked && peeked.settings && peeked.settings.lang) || 'zh'
        } catch { /* 没存档就当中文 */ }
        if (saved !== 'en') saved = 'zh'
        let rejectLang = 'zh'
        try { rejectLang = toLang(langFromRequest(req, null, saved)) } catch { rejectLang = 'zh' }
        return sendJson(res, rejection, { error: makeT(rejectLang)('未授权') })
      }

      const isPrivileged = PRIVILEGED.has(route) && method === 'POST'

      // ---- 这一条请求用哪国话答 ----
      //
      // 优先级在 i18n.js 的 langFromRequest 里：?lang= > body.lang > accept-language
      // > 存档设置 > 中文。客户端每个请求都会带 ?lang=，所以正常路径下这里
      // 只是把它读出来；手工 curl 时靠 accept-language 也能拿到对应语言。
      //
      // 注意不能只读 body.lang —— GET 没有 body，而「找不到这个分组」这类
      // 提示恰恰大量出现在 GET 上。
      // 没有任何声音时（?lang= 没带、body 没给、accept-language 也没有 —— 比如
      // node 测试里直接调 handler）跟存档里的设置走，而不是写死中文。
      //
      // 走过的弯路：这里曾经无条件 'zh'。结果是「用户把界面设成英文、也没重启」
      // 的时候，界面上的字英文、请求回来的报错中文 —— 报错是原样显示给用户的，
      // 一半一半比全中文更像坏了。
      let savedLang = 'zh'
      try {
        const saved = store.peek()
        savedLang = (saved && saved.settings && saved.settings.lang) || 'zh'
      } catch { /* 读不出来就当中文，绝不因为翻译挂掉请求 */ }
      // 'auto' 在这里不能直接过 toLang —— 它会被归成 en（toLang: 不是中文就是英文），
      // 于是一个从没动过语言设置的人，回包里的报错是英文的。
      //
      // 也没法在这里知道 DSH 是哪种语言（那是客户端 locale 服务的事），
      // 所以 auto 就当中文：客户端已经把它的选择放进 ?lang= 了，
      // 走到「auto 且没有 ?lang=」的只有 curl 和测试。
      if (savedLang !== 'en') savedLang = 'zh'
      let LANG = 'zh'
      try {
        LANG = toLang(langFromRequest(req, BODY_SEEN.get(req), savedLang))
      } catch { LANG = 'zh' }
      const tr = makeT(LANG)

      // 所有回包都从这儿走：`error` 字段顺手翻一下。
      //
      // 为什么在边界统一翻，而不是把每条都改成 tr('…')：
      //   · 字典的键就是中文原文，翻一条 = 包一层，改错的风险为 0；
      //   · 漏包的那些只会显出中文，不会显出 '#error.xxx' 这种键名；
      //   · 光 host.js 就有 40 多条要包，手改四十处必有漏，边界一处不漏。
      //
      // 只翻 `error` 与 `hint` 这两格是有意的：别处（分组名、条目标题）是用户数据，
      // 拿去查字典可能把「文件」这种真名字翻成 File —— 那是改用户的数据。
      //
      // `hint` 也得翻：它是「前缀是 /resource-nav」这种给人看的补充说明，
      // 404 的英文界面里夹一句中文，看着像这个插件自己坏了。
      //
      // 走 `phrase()` 而不是 `tr()`：`'目标分组不存在：' + id` 这种拼出来的句子
      // 整句在字典里查不到（id 是变量），`tr()` 会原样退回中文 —— 英文界面下
      // 十一个探针里就这一条漏网。`phrase()` 会把查得到的前缀/后缀翻掉、变量原样留着。
      const send = (code, body) => {
        let out = body
        if (out && typeof out === 'object' && !Array.isArray(out)) {
          const patch = {}
          if (typeof out.error === 'string') patch.error = phrase(LANG, out.error)
          if (typeof out.hint === 'string') patch.hint = phrase(LANG, out.hint)
          if (Object.keys(patch).length) out = { ...out, ...patch }
        }
        return sendJson(res, code, out)
      }

      // 特权动作留痕（STANDARD §3.7.1 的「audit」那一件）。
      //
      // 挂在 res 的 finish 事件上，而不是逐个分支 `audit.append(...)`：
      // 分支有 20 个，一个个加迟早漏；而漏掉的那个恰好就是没人审计的那个。
      // 监听器在响应已发出后触发，此时 statusCode 已定，能连「成功/失败」
      // 一起记下来 —— 只记「有人调过」而不记结果，事后仍然答不了
      // 「那次导入到底成没成」。
      if (isPrivileged) {
        try {
          res.on('finish', () => {
            try {
              audit.append({
                action: route,
                via: 'http',
                method,
                code: res.statusCode,
                actor: actorOf(req),
                target: summarizeTarget(BODY_SEEN.get(req)),
              })
            } catch { /* 审计失败不能把业务弄挂，append 内部已经 warn 过 */ }
          })
        } catch { /* 拿不到 res.on 就放弃留痕，不影响请求本身 */ }
      }

      try {
        if (method === 'GET' && (route === '' || route === 'state')) {
          return send(200, state(LANG))
        }

        if (method === 'POST' && route === 'asset') {
          // 富文本插图：前端把图片读成 data:URL 丢上来，这里落盘，只回文件名。
          //
          // 为什么走「data:URL 上传」而不是让前端把本地路径交给后端自己读：
          //   从浏览器里拖进来的文件（截图工具、聊天窗、别的网页）根本没有本地路径，
          //   Chromium 只给你一个 File 对象。能让它工作的唯一通用做法就是读字节。
          //
          // 为什么单独放宽上限：图片 base64 之后要涨 1/3，默认 4MB 的 body 上限
          // 拍一张 4K 截图就顶到了。这里按 ASSET_MAX_BYTES(8MB) 原图算，留足余量。
          const body = await readBody(req, 12 * 1024 * 1024)
          const r = saveAsset(dir, body.dataUrl || body.data || '')
          if (r.error) return send(400, { error: r.error })
          return send(200, r)
        }

        if (method === 'GET' && route.startsWith('asset/')) {
          // 把图原样吐回去。前端直接用 `<img src="resource-nav/asset/xxx.png">`，
          // 集合里的资源改写器会把相对地址补成完整的代理地址（见 workbench-hub
          // 的 installResourceRewriter）—— 所以这里**只能是 GET + 相对前缀**，
          // 换成 fetch + blobURL 在集合里会拿不到图。
          const name = route.slice('asset/'.length)
          const hit = readAsset(dir, name)
          if (!hit) return send(404, { error: '没有这张图：' + name })
          res.statusCode = 200
          res.setHeader('content-type', contentTypeOf(name))
          // 名字就是内容哈希，内容变了名字就变了 —— 可以放心长缓存。
          res.setHeader('cache-control', 'public, max-age=31536000, immutable')
          // 双保险：就算有人想办法塞进一个 .png 结尾的 HTML，也别让浏览器猜类型
          res.setHeader('x-content-type-options', 'nosniff')
          return res.end(hit.buf)
        }

        if (method === 'GET' && route === 'asset') {
          const cur = store.load()
          return send(200, { dir: assetDirOf(dir), ...assetStats(dir), items: cur.items.length })
        }

        if (method === 'POST' && route === 'asset/sweep') {
          // 手动清「没人引用的图」。**不做成自动清理**：删条目可能只是误操作，
          // 下一秒从备份导回来图就没了。清之前先备份一份库，和别的会动数据的
          // 动作一个规矩。
          const cur = store.load()
          const r = sweepAssets(dir, cur.items)
          return send(200, { ...state(LANG), swept: r })
        }

        if (method === 'GET' && route === 'export') {          const s = store.load()
          res.statusCode = 200
          res.setHeader('content-type', 'application/json; charset=utf-8')
          res.setHeader('content-disposition', `attachment; filename="resource-nav-${Date.now()}.json"`)
          return res.end(JSON.stringify(s, null, 2))
        }

        if (method === 'POST' && route === 'pick') {
          // 弹系统文件对话框，让用户自己挑（而不是只能从枚举清单里点）。
          //
          // 为什么是 POST 而不是 GET：它会阻塞到一个真人点完为止，
          // 放在 GET 里会被浏览器/代理当幂等请求缓存或预取，那会弹出莫名其妙的窗口。
          //
          // 同步锁：一个面板同时点两次会弹两个对话框（第二个藏在第一个后面），
          // 用户会以为卡死了。这里用模块级标志挡住重复请求，直接回 409。
          if (picking) return send(409, { error: '已经有一个选择窗口开着了，先在那边选完' })
          const body = await readBody(req)
          const kind = body.kind === 'app' || body.kind === 'folder' ? body.kind : 'file'
          picking = true
          try {
            const r = await pickPath({ platform, kind })
            // 选完立刻把类型判出来：「选了之后明细就是对应类型」。
            // 判断要不要 stat 必须在这里做 —— 只有 host 能碰文件系统，
            // 界面里拿到 path 之后没法知道它是不是目录。
            if (r && r.status === 'picked' && r.path) {
              let isDir = false
              try { isDir = fs.statSync(r.path).isDirectory() } catch { isDir = false }
              r.type = typeFromPicked(r.path, isDir)
            }
            return send(200, r)
          } finally {
            picking = false
          }
        }

        if (method === 'GET' && route === 'opener-candidates') {
          const type = q.get('type') || 'file'
          const target = q.get('target') || ''
          // 把用户自己挑过的程序并进来（挑过的排前面），
          // 枚举清单一定不全——绿色版软件、刚装还没进 App Paths 的都会漏。
          const learned = store.load().settings?.learned?.openers || {}
          // apps=1：要的是「这台机器上装了哪些应用」，不是「这个类型该用谁打开」。
          // 两者不能混（用户原话：「我要所有可以选应用的地方,都要可以从已安装应用里选」）——
          // 按类型算出来的候选天然有倾向（网址只给浏览器、文件夹只给编辑器），
          // 而「我知道要用哪个，让我自己挑」正好需要反过来：全部列出来。
          const wantApps = q.get('apps') === '1' || q.get('apps') === 'true'
          // shells=1：命令类型专用的「用什么执行」清单。
          // 命令的语法绑定 shell（`set X=1` 只有 cmd 认），所以 cmd 类型的候选
          // 不能为空 —— 以前 candidatesFor 对 cmd 直接返回 []，导致这一格
          // 在界面上根本没有入口（见 openers.js 的 shellCandidates 注释）。
          const wantShells = q.get('shells') === '1' || q.get('shells') === 'true'
          // dirs=1：「能打开这个目录的程序」—— 终端（cmd/PowerShell/Git Bash/
          // Windows Terminal/mac 的 Terminal、iTerm）+ 编辑器/IDE + 资源管理器。
          // 与 shells=1 的区别是判据不同：shells 要「能喂命令文本」，dirs 要
          // 「能在这个目录里起来」。Git Bash 和 wt 只满足后者（wt 只认 -d）。
          const wantDirs = q.get('dirs') === '1' || q.get('dirs') === 'true'
          let list
          if (wantDirs) list = dirOpeners({ platform, learned })
          else if (wantShells) list = shellCandidates({ platform, learned })
          else if (wantApps) list = installedApps({ platform, learned })
          else list = candidatesFor({ platform, type, target, learned })
          return send(200, {
            platform,
            scope: wantDirs ? 'dirs' : wantShells ? 'shells' : wantApps ? 'apps' : 'type',
            learnedIcons: (store.load().settings?.learned?.icons || []).map((x) => x.icon),
            defaults: {
              url: '系统默认浏览器',
              file: '系统关联程序',
              folder: '资源管理器',
              app: '直接运行',
            },
            candidates: list,
          })
        }

        if (method === 'GET' && route === 'probe') {
          // 目标现在还在不在（移动硬盘拔了、目录改名了都靠这个显示「找不到」）
          const target = q.get('target') || ''
          const type = q.get('type') || 'file'
          if (!target || type === 'url' || type === 'text' || type === 'cmd') {
            return send(200, { exists: null })
          }
          let exists = false
          try {
            exists = fs.existsSync(target)
          } catch {
            exists = false
          }
          return send(200, { exists })
        }

        if (method === 'POST' && route === 'probe') {
          // 批量探活：一次请求问完整屏条目，避免几十个并发小请求
          const body = await readBody(req)
          const cur = store.load()
          const byId = new Map(cur.items.map((it) => [it.id, it]))
          const exists = {}
          for (const id of (Array.isArray(body.ids) ? body.ids : []).slice(0, 500)) {
            const it = byId.get(id)
            if (!it) continue
            if (it.type === 'url' || it.type === 'text' || it.type === 'cmd') {
              exists[id] = null
              continue
            }
            try {
              exists[id] = fs.existsSync(it.target)
            } catch {
              exists[id] = false
            }
          }
          return send(200, { exists })
        }

        if (method === 'POST' && route === 'item') {
          const body = await readBody(req)
          const cur = store.load()
          const list = cur.items.slice()

          if (body.delete) {
            const next = { ...cur, items: list.filter((it) => it.id !== body.id) }
            // 删掉的正好是「退出时还开着的那个」就把这条记忆清掉 ——
            // 否则下次进来会拿一个不存在的 id 去恢复，界面上什么都不会弹，
            // 而存档里明明写着「开着」。和 lastNode 是同一个道理。
            if (next.settings && next.settings.openPanel && next.settings.openPanel.itemId === body.id) {
              next.settings = { ...next.settings, openPanel: null }
            }
            store.save(next)
            return send(200, state(LANG))
          }

          if (body.id) {
            const i = list.findIndex((it) => it.id === body.id)
            if (i === -1) return send(404, { error: '条目不存在' })
            // 编辑也要查重：把 B 的目标改成和 A 一样，同样会长出两条一样的。
            // 排除自己 —— 只改个标题不该被自己拦下来。
            //
            // 注意查重用的是「合并之后的样子」而不是 body：编辑请求是增量
            // （只传改动的字段），body 里可能只有 title，没有 type/target。
            // 直接拿 body 查，类型是空的 → findDuplicate 一律返回 null →
            // 这里的拦阻形同虚设。
            if (!body.force) {
              const dup = findDuplicate(list, { ...list[i], ...body }, { ignoreId: body.id })
              if (dup) {
                return send(409, {
                  error: `「${dup.title}」已经在库里了`,
                  duplicate: { id: dup.id, title: dup.title, target: dup.target, type: dup.type, nodeId: dup.nodeId ?? ROOT },
                })
              }
            }
            const merged = makeItem(
              { ...list[i], ...body, id: list[i].id, createdAt: list[i].createdAt },
              { now: new Date().toISOString() },
            )
            list[i] = merged
            store.save({ ...cur, items: list })
            return send(200, state(LANG))
          }

          /**
           * 查重：同一个「类型 + 目标」不该能存两遍。
           *
           * 为什么必须在后端拦，而不是只在界面上提示：
           * 界面上提示是「体验」，后端拦是「数据正确」。用户从快照/备份导入、
           * 或者手写 json 进来的时候根本没有界面参与，不拦的话库里就会长出
           * 两条一模一样的条目 —— 那之后再想「点一下就打开」就变成两个按钮，
           * 整理目录的意义直接没了。
           *
           * 用 409 而不是 400：这不是「请求不对」，是「和现有数据冲突」，
           * 前端要拿这个码去弹「已经在库里了，要去看看吗」。
           */
          if (!body.force) {
            const dup = findDuplicate(list, body)
            if (dup) {
              return send(409, {
                error: `「${dup.title}」已经在库里了`,
                duplicate: { id: dup.id, title: dup.title, target: dup.target, type: dup.type, nodeId: dup.nodeId ?? ROOT },
              })
            }
          }

          const created = makeItem(
            { ...body, nodeId: body.nodeId ?? ROOT, order: nextOrder(cur.nodes, body.nodeId ?? ROOT, cur.items) },
            { now: new Date().toISOString() },
          )
          list.push(created)
          store.save({ ...cur, items: list })
          return send(200, { ...state(LANG), createdId: created.id })
        }

        /**
         * 批量删除条目。
         *
         * 为什么不复用 `POST item` 一条一条删：那个分支每删一条就 `store.save`
         * 一次，删 50 条要写 50 次盘 —— 中途任何一次失败都会留下「删了一半」的
         * 状态，而这比「一条都没删」难收拾得多（用户不知道该重来还是接着删）。
         * 这里先算出保留集再一次落盘，要么全成，要么一条不动。
         *
         * 不存在的 id 不当错误：界面上勾中的条目可能刚被另一个窗口删掉了，
         * 这种「你要删的东西本来就没了」应该算达成目标，而不是让整批失败。
         * 但要把它们回给前端，别让用户以为删掉了 N 条其实只删掉 N-1 条。
         */
        if (method === 'POST' && route === 'item/batch') {
          const body = await readBody(req)
          const cur = store.load()
          const ids = Array.isArray(body.ids) ? body.ids.map(String).filter(Boolean) : []
          if (!ids.length) return send(400, { error: '没有勾选任何条目' })

          const want = new Set(ids)
          const had = new Set(cur.items.map((it) => it.id))
          const keep = cur.items.filter((it) => !want.has(it.id))
          const removed = cur.items.length - keep.length

          if (removed > 0) {
            const settings = cur.settings && cur.settings.openPanel && want.has(cur.settings.openPanel.itemId)
              ? { ...cur.settings, openPanel: null }
              : cur.settings
            store.save({ ...cur, settings, items: keep })
          }
          return send(200, {
            ...state(LANG),
            deleted: removed,
            missing: ids.filter((id) => !had.has(id)),
          })
        }

        /**
         * 批量改标签 / 批量移动分组。
         *
         * 为什么动作要合在这一个接口里、而不是「调 N 次 POST item」：
         *   1) 每调一次就 store.save 一次，改 50 条要写 50 遍盘；中途失败会留下
         *      「标签只改了一半」的状态，用户不知道是该重来还是接着改。
         *   2) `POST item` 带 title/type/target 之外的字段会走 makeItem 的合并逻辑，
         *      而那里会重新跑查重 —— 批量打标签时把 50 条加同一个标签，不该因为
         *      「其中两条互相重复」而整批失败。这里只动 tags / nodeId 两栏，不碰查重。
         *
         * 三个标签参数是**互斥的三种意图**，同时给两个就是调用方写错了：
         *   tagsAdd    并进去（已经有了就不重复加）
         *   tagsRemove 从中摘掉
         *   setTags    整组替换 —— 这是「把这一批的标签统一成 #工作」的唯一写法
         *
         * nodeId 用「字段是否存在」判断，而不是看真假值：nodeId: null 是合法指令
         * （= 移回未分组），和「没传这个字段」必须分得开。
         */
        if (method === 'POST' && route === 'item/bulk') {
          const body = await readBody(req)
          const cur = store.load()
          const ids = Array.isArray(body.ids) ? body.ids.map(String).filter(Boolean) : []
          if (!ids.length) return send(400, { error: '没有勾选任何条目' })

          const wantMove = Object.prototype.hasOwnProperty.call(body, 'nodeId')
          const wantAdd = Array.isArray(body.tagsAdd) && body.tagsAdd.length > 0
          const wantRemove = Array.isArray(body.tagsRemove) && body.tagsRemove.length > 0
          const wantSet = Object.prototype.hasOwnProperty.call(body, 'setTags')
          const kinds = [wantMove, wantAdd, wantRemove, wantSet].filter(Boolean).length
          if (kinds === 0) return send(400, { error: '没有要改的内容' })
          if (kinds > 1) return send(400, { error: '标签的三种改法只能选一种' })

          const target = body.nodeId == null ? ROOT : String(body.nodeId)
          if (wantMove && target !== ROOT && !cur.nodes.some((n) => n.id === target)) {
            return send(404, { error: '目标分组不存在：' + target })
          }

          // 标签空间在这里收敛一次：' 工作 ' 和 '工作' 是同一个标签，
          // 否则批量加一次就会出现两个长得一模一样、筛选时却各算各的标签。
          const cleanTags = (v) => [...new Set((Array.isArray(v) ? v : []).map((x) => String(x || '').trim()).filter(Boolean))]

          const want = new Set(ids)
          const had = new Set(cur.items.map((it) => it.id))
          const hitIds = cur.items.filter((it) => want.has(it.id)).map((it) => it.id)

          // 移到某层要接在该层末尾。从「本来就在这一层、又不是这次要移的」条目里
          // 取 max+1 起算，逐个递增 —— 不能每一条都调 nextOrder，那样会把刚分到的
          // order 也算进 max，同一次批量移动的结果就成了 1,2,3 还是 1,2,3 全看顺序。
          //
          // 也不能直接 `nextOrder(nodes, target, 剩下那些 items)`：它内部遇到空数组
          // 会退回用 nodes 当池子，而分组自己也有 order —— 往一个空分组里批量移，
          // 起点就会被那个分组的 order 带着走。
          let cursor = 0
          if (wantMove) {
            let max = -1
            for (const it of cur.items) {
              if (want.has(it.id)) continue
              if ((it.nodeId == null ? ROOT : String(it.nodeId)) !== target) continue
              if (Number.isFinite(it.order) && it.order > max) max = it.order
            }
            cursor = max + 1
          }
          const now = new Date().toISOString()

          const items = cur.items.map((it) => {
            if (!want.has(it.id)) return it
            const next = { ...it, updatedAt: now }
            if (wantMove) {
              const from = it.nodeId == null ? ROOT : String(it.nodeId)
              // 本来就在同一层：不重设 order，否则「批量选着自己这一组点确定」
              // 会把整组的顺序重排成勾选顺序 —— 用户只是改标签也会看到卡片乱跳。
              if (from !== target) {
                next.nodeId = target
                next.order = cursor
                cursor += 1
              }
            } else {
              const own = Array.isArray(it.tags) ? it.tags : []
              if (wantSet) next.tags = cleanTags(body.setTags)
              else if (wantAdd) next.tags = [...new Set([...own, ...cleanTags(body.tagsAdd)])]
              else next.tags = own.filter((t) => !cleanTags(body.tagsRemove).includes(t))
            }
            return next
          })

          if (hitIds.length === 0) {
            return send(200, { ...state(LANG), touched: 0, missing: ids })
          }
          store.save({ ...cur, items })
          return send(200, {
            ...state(LANG),
            touched: hitIds.length,
            // 不存在的 id 不当错误（可能刚在别的窗口被删了），但要如实回给前端。
            missing: ids.filter((id) => !had.has(id)),
          })
        }

        if (method === 'POST' && route === 'node') {
          const body = await readBody(req)
          const cur = store.load()
          if (body.delete) {
            // 删分组：默认把子分组和条目一起删，但要显式确认
            const ids = new Set(selfAndDescendants(cur.nodes, body.id))
            if (!body.cascade) {
              const hasChild =
                cur.nodes.some((n) => ids.has(n.parentId) && n.parentId !== body.id) ||
                cur.items.some((it) => ids.has(it.nodeId))
              if (hasChild) {
                return send(409, { error: '这个分组里还有内容', needCascade: true })
              }
            }
            // cascade 时必须删掉整棵子树：只删顶层会把子分组变成孤儿，
            // 界面上表现为「删了还在」「刷新后冒出来」
            const keepNodes = body.cascade ? cur.nodes.filter((n) => !ids.has(n.id)) : cur.nodes.filter((n) => n.id !== body.id)
            // 顺手把指向这些分组的引用清掉：settings.lastNode 还停在刚被删掉的
            // 那一组时，左栏会没有任何一行高亮（看起来像面板坏了），而
            // normalizeState 只在**读盘**时兜底 —— 这里是先存再回缓存，
            // 不主动清的话要等下一次冷启动才会自愈。
            const settings = { ...cur.settings }
            if (settings.lastNode && ids.has(settings.lastNode)) settings.lastNode = LAST_NODE_ALL
            if (settings.openPanel && typeof settings.openPanel === 'object') {
              const op = settings.openPanel
              const hit = (op.nodeId && ids.has(op.nodeId)) || (op.parentId && ids.has(op.parentId))
              if (hit) settings.openPanel = null
            }
            if (settings.collapsed && typeof settings.collapsed === 'object') {
              const kept = {}
              for (const k of Object.keys(settings.collapsed)) if (!ids.has(k)) kept[k] = settings.collapsed[k]
              settings.collapsed = kept
            }
            store.save({
              ...cur,
              settings,
              nodes: keepNodes,
              items: body.cascade ? cur.items.filter((it) => !ids.has(it.nodeId)) : cur.items,
            })
            return send(200, state(LANG))
          }

          if (body.id && !body.name) {
            return send(400, { error: '分组名不能为空' })
          }

          if (body.id) {
            const nodes = cur.nodes.map((n) => {
              if (n.id !== body.id) return n
              const next = { ...n }
              if (typeof body.name === 'string' && body.name.trim()) next.name = body.name.trim()
              if (typeof body.icon === 'string') next.icon = body.icon
              if (typeof body.note === 'string') next.note = body.note
              return next
            })
            store.save({ ...cur, nodes })
            return send(200, state(LANG))
          }

          const node = makeNode(body, cur.nodes, { now: new Date().toISOString() })
          store.save({ ...cur, nodes: [...cur.nodes, node] })
          return send(200, { ...state(LANG), createdId: node.id })
        }

        if (method === 'POST' && route === 'node/move') {
          // 移动分组。可选 index = 插到新层的第几位（0 起，跳过自己）。
          //
          // 为什么要 index：光有 parentId 只能落到末尾。跨层拖动的落点经常是
          // 「拖到某个分组的上边缘」——意思是「移到那一层，就排它前面」。
          // 没有 index 的话，一级目录被拖进二级之后就只能一路掉到最外层末尾，
          // 没法回到原来那个位置，用户会觉得「拖不回去了」。
          const body = await readBody(req)
          const cur = store.load()
          const parentId = body.parentId === undefined || body.parentId === null ? ROOT : String(body.parentId)
          if (!cur.nodes.some((n) => n.id === body.id)) {
            return send(404, { error: '没有这个分组：' + body.id })
          }
          const nodes = moveNode(cur.nodes, body.id, parentId)
          const index = Number.isFinite(body.index) ? Math.max(0, Math.floor(body.index)) : null
          if (index == null) {
            store.save({ ...cur, nodes })
            return send(200, state(LANG))
          }
          // 先把移动后的兄弟按现有 order 排好（moveNode 会把它挂到新层末尾），
          // 再把它抽出来插到 index 处，最后把整层 order 收敛成 0..n-1。
          const self = nodes.find((n) => n.id === body.id)
          const sibs = nodes
            .filter((n) => (n.parentId ?? ROOT) === parentId && n.id !== body.id)
            .sort(compareOrder)
          const at = Math.min(index, sibs.length)
          const ordered = sibs.slice(0, at).concat([self], sibs.slice(at))
          const rank = new Map(ordered.map((n, i) => [n.id, i]))
          const next = nodes.map((n) => (rank.has(n.id) ? { ...n, order: rank.get(n.id) } : n))
          store.save({ ...cur, nodes: next })
          return send(200, state(LANG))
        }

        if (method === 'POST' && route === 'item/move') {
          // 条目拖到别的分组，或同组内调整 order。
          // index 的语义同 node/move：跨组拖动落到「某个条目的上/下边缘」时，
          // 意思是「移进那个分组，并排在那一条前面/后面」，光给 nodeId 只能落到末尾。
          const body = await readBody(req)
          const cur = store.load()
          const target = cur.items.find((it) => it.id === body.id)
          if (!target) return send(404, { error: '没有这个条目：' + body.id })

          const nodeId = body.nodeId === undefined
            ? (target.nodeId ?? ROOT)
            : body.nodeId === null ? ROOT : String(body.nodeId)
          const index = Number.isFinite(body.index) ? Math.max(0, Math.floor(body.index)) : null
          if (index == null) {
            const order = Number.isFinite(body.order) ? body.order : nextOrder(cur.nodes, nodeId, cur.items)
            const items = cur.items.map((it) => (
              it.id === body.id ? { ...it, nodeId, order, updatedAt: new Date().toISOString() } : it
            ))
            store.save({ ...cur, items })
            return send(200, state(LANG))
          }

          // 和 node/move 一样：先抽出自己，再插到 index 处，最后把该层 order 收敛成 0..n-1。
          //
          // 这里必须用 compareOrder 而不是 compareItems：index 是「屏幕上第几个」，
          // 而屏幕上（手动顺序模式）是纯 order 排的。compareItems 会把置顶提到最前，
          // 于是「拖到眼前第二张上」会算成另一个位置 —— 用户看到的就是「顺序随机跳」。
          const sibs = cur.items
            .filter((it) => (it.nodeId ?? ROOT) === nodeId && it.id !== body.id)
            .sort(compareOrder)
          const at = Math.min(index, sibs.length)
          const moved = { ...target, nodeId, updatedAt: new Date().toISOString() }
          const ordered = sibs.slice(0, at).concat([moved], sibs.slice(at))
          const rank = new Map(ordered.map((it, i) => [it.id, i]))
          const now = new Date().toISOString()
          const items = cur.items.map((it) => {
            if (it.id === body.id) return { ...moved, order: rank.get(it.id) ?? 0 }
            if (!rank.has(it.id)) return it
            return { ...it, order: rank.get(it.id), updatedAt: now }
          })
          store.save({ ...cur, items })
          return send(200, state(LANG))
        }

        if (method === 'POST' && route === 'item/reorder') {
          // 拖拽排序：前端算出目标分组里条目的完整顺序，一次提交。
          //
          // 为什么不复用 item/move 一条一条改：那样拖着放一次要发 N 个请求，
          // 中间任何一条失败都会留下「顺序改了一半」的状态，而且 order 会越写越大
          // （每层都从 max+1 往上加，几千次之后就不再是「密集整数」了）。
          // 这里一次性把该层重排成 0..n-1，顺手把 order 收敛回来。
          const body = await readBody(req)
          const cur = store.load()
          const nodeId = body.nodeId == null ? ROOT : String(body.nodeId)
          const ids = Array.isArray(body.ids) ? body.ids.map(String) : []
          if (!ids.length) return send(400, { error: 'ids 不能为空' })

          const inGroup = new Set(cur.items.filter((it) => (it.nodeId ?? ROOT) === nodeId).map((it) => it.id))
          const unknown = ids.filter((id) => !inGroup.has(id))
          if (unknown.length) {
            return send(400, { error: '这些条目不在目标分组里：' + unknown.join(', ') })
          }

          // 整层收敛：ids 可能只列了一部分（比如前端只提交了筛选后可见的那些，
          // 或者是旧版本客户端）。只给列出来的写 order 会留下两种坏情况：
          //   ① 没列出的仍是旧 order，和新的 0..n-1 撞号 → 同号时靠 createdAt/id
          //      兜底，屏幕上看着像「随机跳」；
          //   ② order 出现空档，下次 nextOrder 又往上加，越拖越乱。
          // 所以这里把「没列出的」按现有顺序补在后面，整层统一重写成 0..n-1。
          const listed = new Set(ids)
          const rest = cur.items
            .filter((it) => (it.nodeId ?? ROOT) === nodeId && !listed.has(it.id))
            .sort(compareItems)
            .map((it) => it.id)
          const full = ids.concat(rest)
          const rank = new Map(full.map((id, i) => [id, i]))
          const now = new Date().toISOString()
          const items = cur.items.map((it) => {
            if (!rank.has(it.id)) return it
            return { ...it, order: rank.get(it.id), updatedAt: now }
          })
          store.save({ ...cur, items })
          return send(200, state(LANG))
        }

        if (method === 'POST' && route === 'node/reorder') {
          // 分组拖拽排序，同 item/reorder 的理由：一次提交整层顺序，
          // 并把 order 收敛成 0..n-1，不让它无限增长。
          const body = await readBody(req)
          const cur = store.load()
          const parentId = body.parentId == null ? ROOT : String(body.parentId)
          const ids = Array.isArray(body.ids) ? body.ids.map(String) : []
          if (!ids.length) return send(400, { error: 'ids 不能为空' })

          const inGroup = new Set(cur.nodes.filter((n) => (n.parentId ?? ROOT) === parentId).map((n) => n.id))
          const unknown = ids.filter((id) => !inGroup.has(id))
          if (unknown.length) {
            return send(400, { error: '这些分组不在目标层：' + unknown.join(', ') })
          }

          // 同 item/reorder：整层收敛，没列出的按现有顺序补在后面，
          // 避免「只改了子集 → 撞号 / 留空档」导致的随机感。
          const listed = new Set(ids)
          const rest = cur.nodes
            .filter((n) => (n.parentId ?? ROOT) === parentId && !listed.has(n.id))
            .sort(compareOrder)
            .map((n) => n.id)
          const full = ids.concat(rest)
          const rank = new Map(full.map((id, i) => [id, i]))
          const nodes = cur.nodes.map((n) => (rank.has(n.id) ? { ...n, order: rank.get(n.id) } : n))
          store.save({ ...cur, nodes })
          return send(200, state(LANG))
        }

        if (method === 'POST' && route === 'learn') {
          // 记住「用户自己挑的东西」，下次直接进候选。
          //
          // 只增不减、按次数累加：用户第一次用对话框挑了个绿色版 exe，
          // 第二次打开同一类型的东西时它就该出现在候选里，而不是再挑一遍。
          // 上限和排序在 core/store.js 的 learnedOf 里统一处理（读盘时会裁剪）。
          const body = await readBody(req)
          const cur = store.load()
          const settings = { ...cur.settings }
          const learned = {
            openers: { ...((settings.learned && settings.learned.openers) || {}) },
            icons: Array.isArray(settings.learned && settings.learned.icons) ? [...settings.learned.icons] : [],
          }
          const now = new Date().toISOString()

          if (body.kind === 'opener') {
            const cmd = String(body.cmd || '').trim()
            if (!cmd) return send(400, { error: 'cmd 不能为空' })
            const type = String(body.type || 'file')
            const key = cmd.toLowerCase()
            const bucket = Array.isArray(learned.openers[type]) ? [...learned.openers[type]] : []
            const hit = bucket.find((o) => String(o.cmd || '').toLowerCase() === key)
            if (hit) {
              hit.count = (Number(hit.count) || 1) + 1
              hit.lastAt = now
              if (body.label) hit.label = String(body.label)
            } else {
              bucket.push({
                label: String(body.label || '').trim() || baseNameLoose(cmd).replace(/\.exe$/i, ''),
                cmd,
                args: Array.isArray(body.args) ? body.args.map(String) : [],
                count: 1,
                lastAt: now,
              })
            }
            learned.openers[type] = bucket
          } else if (body.kind === 'icon') {
            const icon = String(body.icon || '').trim()
            if (!icon) return send(400, { error: 'icon 不能为空' })
            const hit = learned.icons.find((o) => o.icon === icon)
            if (hit) {
              hit.count = (Number(hit.count) || 1) + 1
              hit.lastAt = now
            } else {
              learned.icons.push({ icon, count: 1, lastAt: now })
            }
          } else {
            return send(400, { error: 'kind 只能是 opener 或 icon' })
          }

          settings.learned = learned
          store.save({ ...cur, settings })
          return send(200, state(LANG))
        }

        if (method === 'POST' && route === 'settings') {
          const body = await readBody(req)
          const cur = store.load()
          const settings = { ...cur.settings }
          for (const k of ['view', 'sort', 'theme', 'defaultNodeId', 'lastNode', 'scroll', 'openPanel', 'collapsed', 'learned', 'clipMode', 'lang']) {
            if (body[k] === undefined) continue
            if (k === 'lang') {
              // 'auto' 是「跟着 DSH 走」，不是缺一个值。这里不能把 auto 当垃圾
              // 夹成 'zh'，否则用户选了「跟随」重启一次就变成钉死中文了。
              settings.lang = ['auto', 'zh', 'en'].includes(body.lang) ? body.lang : 'auto'
            } else if (k === 'clipMode') {
              // 和 sort 一个道理：枚举就地夹住。这个值决定每条复制时剪贴板里放什么，
              // 写进去一个 'BOTH' 或者 1，客户端就会在每次复制时走到「认不出」那一支。
              settings.clipMode = ['rich', 'both', 'shot'].includes(body.clipMode) ? body.clipMode : 'rich'
            } else if (k === 'collapsed') {
              // 折叠状态是 id → true 的映射。不在这里校验 id 是否存在：
              // normalizeState 读盘时会过滤掉已删分组的残留（只保留真实存在的），
              // 写的时候放开一点，前端就不必每次先查一遍。
              settings.collapsed = body.collapsed && typeof body.collapsed === 'object' ? { ...body.collapsed } : {}
            } else if (k === 'scroll') {
              // 滚动位置：连着发（滚动事件很密），这里只做形状收敛，
              // 不做防抖 —— 用户最后一次滚完必须落盘，防抖会把它丢掉。
              const v = body.scroll && typeof body.scroll === 'object' ? body.scroll : {}
              settings.scroll = { main: Number(v.main) || 0, tree: Number(v.tree) || 0 }
            } else if (k === 'openPanel') {
              // 退出时开着什么。null 表示什么都没开 —— 必须允许显式清空，
              // 否则关掉编辑框这件事永远写不进存档，下次进来又弹出来。
              settings.openPanel = body.openPanel && typeof body.openPanel === 'object' ? { ...body.openPanel } : null
            } else if (k === 'learned') {
              // 同理：形状校验交给 normalizeState。这里放开的好处是
              // 「清掉某一条学习记录」不需要一个专门的删接口 —— 直接 POST 整份就行。
              settings.learned = body.learned && typeof body.learned === 'object' ? body.learned : { openers: {}, icons: [] }
            } else if (k === 'sort') {
              // 枚举值就地夹住，别指望 normalizeState —— 它只在读盘时跑，
              // 而这里是先存再回读缓存，界面会立刻拿到 'whatever' 这种值，
              // 然后排序按钮上显示一堆问号。
              settings.sort = body.sort === 'recent' ? 'recent' : 'order'
            } else settings[k] = body[k]
          }
          store.save({ ...cur, settings })
          return send(200, state(LANG))
        }

        if (method === 'POST' && route === 'rescan') {
          // 「重新扫描已安装的程序」—— 让缓存立刻失效，然后把扫到的条数报回去。
          //
          // 为什么要报条数：用户刚装完一个软件，点「重新扫描」，如果界面只说
          // 「已重新扫描」，他没法判断是扫到了、还是这个软件压根没注册 App Paths。
          // 报个数才有反馈。条数按「能打开目录的程序」算，因为那是最容易缺的一类
          // （Git Bash 不写 App Paths、wt 只在 WindowsApps 的别名目录里）。
          clearCandidateCache()
          const list = dirOpeners({ platform: process.platform, learned: {} })
          return send(200, { ok: true, count: list.length, candidates: list })
        }

        if (method === 'POST' && route === 'preset/restore') {
          // 把「默认分组」补回来 —— 只补缺的那几个，已经有的一个字段都不改。
          //
          // 为什么必须幂等：用户点一次「还原默认分组」看到多了三个，再点一次
          // 还是这三个，才敢信这个按钮。要是每点一次都重建，他改过的图标、
          // 拖好的顺序、改过的名字全被冲掉，这个按钮就成了删不掉的灾难。
          // 判重的细节（同 id / 同父同名）在 presets.js 里，是纯函数。
          const body = await readBody(req)
          const cur = store.load()
          const lang = body && (body.lang === 'en' || body.lang === 'zh') ? body.lang : 'zh'
          const merged = mergePresetGroups(cur.nodes, lang, new Date().toISOString())
          if (!merged.added.length) {
            return send(200, { ...state(LANG), added: [], skipped: merged.skipped })
          }
          store.save({ ...cur, nodes: merged.nodes })
          return send(200, { ...state(LANG), added: merged.added, skipped: merged.skipped })
        }

        if (method === 'POST' && route === 'export/select') {
          // 只导一部分：前端传来勾中的分组 id / 条目 id。
          // 分组会自动带上整棵子树，散落的条目在文档里变成「游离条目」，
          // 导入时统一挂到用户选的那个分组下。
          const body = await readBody(req)
          const cur = store.load()
          const { doc, counts } = buildExportDoc(cur, {
            nodeIds: Array.isArray(body.nodeIds) ? body.nodeIds.map(String) : null,
            itemIds: Array.isArray(body.itemIds) ? body.itemIds.map(String) : null,
          })
          void counts
          return send(200, doc)
        }

        if (method === 'POST' && route === 'import/preview') {
          // 只算不写。前端拿到这份计划后让用户逐条选「跳过/覆盖/改名」。
          // 预览与执行共用 planImport —— 看到的和最后落盘的必须是同一套结果。
          const body = await readBody(req)
          const cur = store.load()
          const plan = planImport(cur, body.doc || body.state || body, {
            parentId: body.parentId,
            mergeNodes: body.mergeNodes !== false,
          })
          return send(200, plan)
        }

        if (method === 'POST' && route === 'import/apply') {
          const body = await readBody(req)
          const cur = store.load()
          const out = applyImport(cur, body.doc || body.state || body, {
            parentId: body.parentId,
            mergeNodes: body.mergeNodes !== false,
            decisions: body.decisions,
          })
          // 落盘前过一遍 normalizeState：导入是唯一「外部数据直接进来」的入口，
          // 手改过的 json、坏的 id、越界的 openerIndex 都会在这里被理顺。
          const { state: safe, repaired } = normalizeState(out.state)
          store.save(safe)
          return send(200, { ...state(LANG), repaired, applied: out.applied, counts: out.plan.counts })
        }

        if (method === 'GET' && route === 'bookmarks/browsers') {
          // 列出这台机器上能找到的浏览器 profile，让用户直接挑「Chrome 用户3」这种，
          // 不必先去浏览器里导出 HTML 再回来选文件。
          //
          // 只读、只认已知位置（见 host/browser-bookmarks.js 头注释）：不递归搜盘 ——
          // 搜出来的目录可能是旧备份或别的软件冒充的，导进去全是重复，而且搜盘会卡住面板。
          //
          // ?home= 是给测试用的：挂一个假 DSH_HOME 之后不该去扫真实的 C:\Users\xx。
          const homeOverride = url.searchParams.get('home')
          const home = homeOverride ? String(homeOverride) : os.homedir()
          const out = scanBrowserProfiles({ platform: process.platform, home })
          return send(200, out)
        }

        if (method === 'POST' && route === 'import/browser') {
          // 直读某个 profile 的 Bookmarks。和 import/bookmarks 走同一条后路：
          // 解析 → 同构 tree → bookmarksToDoc → planImport（只算不写）。
          //
          // file 只允许在扫描结果里点出来 —— 这里再挡一次任意路径：前端传上来的
          // file 必须落在某个已知 profile 目录下，否则等于给了一个任意文件读取口。
          //
          // 可以一次给多个（files）：每个浏览器的账号是一套独立书签，想把几套
          // 合起来的人不少。多份文档合并走 mergeDocs，各份 id 加前缀 ——
          // 直接数组拼接会让第二份的分组全成「父分组不存在」。
          const body = await readBody(req)
          const homeOverride = url.searchParams.get('home') || body.home
          const home = homeOverride ? String(homeOverride) : os.homedir()
          const scan = scanBrowserProfiles({ platform: process.platform, home })
          const wants = (Array.isArray(body.files) && body.files.length ? body.files : [body.file])
            .map((f) => String(f || ''))
            .filter(Boolean)
          if (!wants.length) return send(400, { error: '没说要读哪个书签文件' })

          const pickedProfiles = []
          for (const want of wants) {
            const hit = scan.profiles.find((p) => p.file === want)
            if (!hit) return send(400, { error: '这个书签文件不在浏览器目录里，先点「从浏览器直接读书签」重新挑一次' })
            pickedProfiles.push(hit)
          }

          const docs = []
          const reads = []
          let folders = 0
          let bookmarks = 0
          let skipped = 0
          let total = 0
          for (const hit of pickedProfiles) {
            const read = readProfileBookmarks(hit.file)
            if (!read.ok) return send(400, { error: read.error })
            const parsed = read.tree
            docs.push(
              bookmarksToDoc(parsed, {
                prefix: body.prefix,
                keepRootFolders: body.keepRootFolders !== false,
              }),
            )
            reads.push({
              browser: hit.browser,
              browserLabel: hit.browserLabel,
              profile: hit.profile,
              profileName: hit.profileName,
              from: read.from,
            })
            folders += parsed.folders.length
            bookmarks += parsed.bookmarks.length
            skipped += parsed.skipped
            total += parsed.total
          }

          const doc = mergeDocs(docs)
          const cur = store.load()
          const plan = planImport(cur, doc, { parentId: body.parentId, mergeNodes: body.mergeNodes !== false })
          return send(200, {
            parsed: { folders, bookmarks, skipped, total },
            // 单个时 source 与原来一模一样；多个时多给一份 sources 清单，
            // 界面按条数决定是只说「3 个用户」还是逐个列。
            source: reads[0],
            sources: reads,
            doc: body.withDoc ? doc : undefined,
            plan,
          })
        }

        if (method === 'POST' && route === 'export/html') {
          // 导回浏览器用的 Netscape 书签 HTML。这是**逃生出口**，不是往返格式：
          // 标签、备注、图标、每条选的打开程序、使用次数、置顶、以及 text/folder/app/cmd
          // 四种类型全都带不走（浏览器只认「名字 + 网址 + 层级」）。
          // 界面里必须把这句话说出来，否则用户会以为导出去再导回来就无损。
          const body = await readBody(req)
          const cur = store.load()
          const out = buildBookmarksHtml(cur, {
            nodeIds: Array.isArray(body.nodeIds) ? body.nodeIds.map(String) : null,
            rootName: body.rootName,
            // 导出文件是给人看、给浏览器读的，跟着请求语言走。
            lang: LANG,
          })
          // 一律文件下载：内容可能上百 KB，塞进 JSON 里让前端再转一次没意义
          res.statusCode = 200
          res.setHeader('content-type', 'text/html; charset=utf-8')
          res.setHeader('content-disposition', 'attachment; filename="resource-nav-bookmarks-' + Date.now() + '.html"')
          res.setHeader('cache-control', 'no-store')
          return res.end(out.html)
        }

        if (method === 'POST' && route === 'import/bookmarks') {
          // 浏览器书签：前端把文件全文丢过来（或只丢解析结果），这里解析 + 转成导入文档。
          // 走「解析 → 预览 → apply」三步，和 json 导入完全同一条路 ——
          // 用户对书签同样要能逐条决定冲突怎么办。
          const body = await readBody(req)
          const parsed = parseBookmarksHtml(String(body.html || ''))
          const doc = bookmarksToDoc(parsed, {
            prefix: body.prefix,
            keepRootFolders: body.keepRootFolders !== false,
          })
          const cur = store.load()
          const plan = planImport(cur, doc, { parentId: body.parentId, mergeNodes: body.mergeNodes !== false })
          return send(200, {
            parsed: { folders: parsed.folders.length, bookmarks: parsed.bookmarks.length, skipped: parsed.skipped, total: parsed.total },
            doc: body.withDoc ? doc : undefined,
            plan,
          })
        }

        if (method === 'POST' && route === 'import') {
          // 老接口，保留兼容：整份合并 / 整份替换。
          // 新的界面不再走这条 —— 它不给用户逐条决定的机会。
          const body = await readBody(req)
          const raw = body.state || body
          const { state: next, repaired } = normalizeState(raw)
          const merged = body.mode === 'replace' ? next : mergeState(store.load(), next)
          store.save(merged)
          return send(200, { ...state(LANG), repaired })
        }

        if (method === 'POST' && route === 'open') {
          const body = await readBody(req)
          const cur = store.load()
          // 目标只取自保存的记录，绝不接受请求里传来的任意路径
          const item = cur.items.find((it) => it.id === body.id)
          if (!item) return send(404, { error: '条目不存在' })

          const opener =
            Number.isInteger(body.openerIndex) && body.openerIndex >= 0
              ? item.openers[body.openerIndex] || null
              : Number.isInteger(item.openerIndex) && item.openerIndex >= 0
                ? item.openers[item.openerIndex] || null
                : null

          const plan = buildOpenPlan({ platform, type: item.type, target: item.target, opener })
          if (!plan.ok) return send(400, { error: plan.error, plan })

          if (body.dryRun) {
            // `command` 是给人复制到终端里用的**可读**形式（见 planToCommand），
            // 它和真正交给 execFile 的东西不是一回事 —— 真正执行的是
            // launchFor(plan) 之后的结果（目录+终端会被换成 `cmd /c start`，
            // 路径改经环境变量传）。所以这里额外给 `exec`，让探针能验真身，
            // 而不是验那行给人看的字符串。
            return send(200, {
              ok: true,
              dryRun: true,
              command: planToCommand(plan),
              exec: publicExec(launchFor(plan)),
              plan,
            })
          }

          const result = await runPlan(plan)
          if (result.ok) {
            const items = cur.items.map((it) =>
              it.id === item.id
                ? { ...it, openCount: (it.openCount || 0) + 1, lastOpenedAt: new Date().toISOString() }
                : it,
            )
            store.save({ ...cur, items })
          }
          return send(result.ok ? 200 : 500, { ...result, command: planToCommand(plan) })
        }

        // 「在文件夹中显示」：把资源所在位置在资源管理器里选中/打开。
        // 和 open 一样，目标只取自库里存的记录，不接受请求传路径。
        if (method === 'POST' && route === 'reveal') {
          const body = await readBody(req)
          const cur = store.load()
          const item = cur.items.find((it) => it.id === body.id)
          if (!item) return send(404, { error: '条目不存在' })

          const plan = buildRevealPlan({ platform, type: item.type, target: item.target })
          if (!plan.ok) return send(400, { error: plan.error, plan })

          if (body.dryRun) return send(200, { ok: true, dryRun: true, command: planToCommand(plan), plan })
          const result = await runPlan(plan)
          return send(result.ok ? 200 : 500, { ...result, command: planToCommand(plan) })
        }

        if (method === 'POST' && route === 'filter') {
          const body = await readBody(req)
          const s = store.load()
          const items = filterItems(s.items, {
            q: body.q,
            tags: body.tags,
            nodeId: body.nodeId,
            types: body.types,
            nodes: s.nodes,
            includeChildren: body.includeChildren !== false,
            onlyPinned: Boolean(body.onlyPinned),
            index: buildIndex(s.items),
          })
          return send(200, { items })
        }

        if (method === 'GET' && route === 'meta') {
          return send(200, {
            name,
            version: versionOfThisPlugin(),
            platform,
            types: ITEM_TYPES,
            dataDir: dir,
            dataFile: path.join(dir, 'state.json'),
            home: dshHome(),
            node: process.version,
            arch: os.arch(),
          })
        }

        if (method === 'GET' && route === 'duplicates') {
          // 只读：只算「算同一个东西」的组，一条都不删。
          // 哪一份该留取决于它挂在哪个目录下 —— 那是用户的组织意图，
          // 后端只把候选和「建议保留」摆出来，删哪些由人在界面上点。
          const cur = store.load()
          const groups = findDuplicateGroups(cur.items)
          return send(200, {
            groups,
            stats: {
              groups: groups.length,
              extra: groups.reduce((n, g) => n + g.items.length - 1, 0),
              items: cur.items.length,
            },
          })
        }

        if (method === 'GET' && route === 'audit') {
          // 只读，且只回最近的若干条。审计文件本身不暴露给前端下载 ——
          // 它记的是「谁在什么时候拉起过什么程序」，属于本机痕迹，
          // 界面上只用来回答「刚才那次导入成没成」。
          const limit = Number(q.get('limit'))
          const out = audit.read(Number.isFinite(limit) && limit > 0 ? Math.min(limit, 500) : 50)
          return send(200, { entries: out.entries, stats: out.stats })
        }

        // 这两句是「前缀 + 动态值」，不能指望字典里有整句 —— 字典里只登记
        // 两个前缀（`没有这个接口：` / `前缀是 `），这里显式拼。
        return send(404, { error: tr('没有这个接口：') + route, hint: tr('前缀是 ') + ROUTE })
      } catch (e) {
        // 上面那个 `send` 在 try 里，这里在 try 外面，拿不到它 —— 但 500
        // 同样该是当前语言。所以独立算一次，且**吞掉一切异常**：
        // 这句话出现的地方，本来就已经有一个错误在飞了。
        //
        // `e?.message` 为什么要过一遍 phrase：throw 出来的既有原生错误
        // （`ENOENT: no such file...`，英文），也有我们自己抛的中文
        // （`目标不能为空（文本类型除外）`、`分组名不能为空`），还有拼出来的
        // （`目标分组不存在：nd_x`）。英文界面下原样吐中文 = 界面上突然掉一句
        // 方块字，而它又是最该看懂的那句。翻不出来也不影响：字典查不到就原样返回。
        let head = 'Internal error'
        let phrased = null
        try {
          // 和上面主路径同一条规矩：存档里的 `auto` 不能直接当 fallback 用。
          // `toLang('auto')` 会被归成 en（不是中文就算英文），于是测试里
          // 一个从没设过语言的库，报错全成了英文 —— 这条以前只影响 head，
          // 现在 e.message 也要翻，就把这个坑放大成「中文库里出英文报错」。
          let savedLang = 'zh'
          try { savedLang = (store.peek().settings.lang === 'en') ? 'en' : 'zh' } catch { savedLang = 'zh' }
          const lang = toLang(langFromRequest(req, null, savedLang))
          const tr2 = makeT(lang)
          head = tr2('内部错误')
          if (e && typeof e.message === 'string' && e.message) phrased = phrase(lang, e.message)
        } catch { head = 'Internal error' }
        return sendJson(res, 500, { error: phrased || e?.message || head })
      }
    }

    // 新宿主：给宿主一个 auth 选择器，让四个冒烟常量名走 anonymous（探针拿不到登录 cookie），
    // 其余全部 required；旧宿主不认识这个字段，不传。
    const legacyAuth = hasLegacyAuth(ctx)
    const smokeAuth = (request) => {
      try {
        const method = String(request?.method || 'GET').toUpperCase()
        if (method === 'GET' || method === 'HEAD') {
          const routeName = routeNameOf(request.url)
          if (Object.hasOwn(SMOKE, routeName.toLowerCase())) return 'anonymous'
        }
      } catch { /* 认不出来就按需鉴权处理 */ }
      return 'required'
    }
    const registeredRoute = { kind: 'prefix', path: ROUTE, handler }
    if (!legacyAuth) registeredRoute.auth = smokeAuth
    // ctx.effect 会在插件卸载/热重载时自动摘掉路由
    ctx.effect(() => ctx.webServer.register(registeredRoute), 'dsh-resource-nav: ' + ROUTE)

    /**
     * 自己兜住自己的异步错误。
     *
     * DSH 内核（app.asar 的 installFailLoud）对 unhandledRejection /
     * uncaughtException 的处理是 proc.exit(1) —— 这是刻意的，不做带病运行。
     * 但插件跑在宿主进程里，一个逃出去的错误就等于用户丢掉整个会话。
     * 2026-11-19 那条三连崩就是集合里的 dsh-context 因为沙箱缺 logger 而
     * 在 catch 里把自己抛死，连累了整个 DSH。
     *
     * 只吞堆栈指向本插件目录的错误，别人的照样抛回去。
     */
    ctx.effect(
      () =>
        installSelfGuard({
          pluginDir: path.join(PATH_OF_THIS_PLUGIN, ''),
          onError: (err, type) => {
            console.warn('[dsh-resource-nav] ' + type + '（已拦截）：' + (err && (err.message || String(err))))
          },
        }),
      'dsh-resource-nav: self guard',
    )
  },
}

/** 导入时的合并：同 id 的以新的为准，新的补进来 */
function mergeState(cur, incoming) {
  const nodes = new Map()
  for (const n of cur.nodes) nodes.set(n.id, n)
  for (const n of incoming.nodes) nodes.set(n.id, n)
  const items = new Map()
  for (const i of cur.items) items.set(i.id, i)
  for (const i of incoming.items) items.set(i.id, i)
  return {
    ...cur,
    nodes: [...nodes.values()],
    items: [...items.values()],
    settings: { ...cur.settings, ...incoming.settings },
  }
}
