/**
 * 「还能用哪些程序打开」——候选列表。
 *
 * 分两半，故意的：
 *   1) 纯解析函数（parseRegQuery / pickExeFromCommand / rankCandidates）——
 *      单测直接喂字符串，不 spawn 任何进程，毫秒级
 *   2) 真正去问系统的部分（queryRegistry / listKnownApps）——带着缓存和超时，
 *      失败就返回空数组，绝不让「找不到候选程序」把整个面板拖挂
 *
 * Windows 上的信息来源：
 *   HKCR\.pdf  →  (默认) = ProgID  →  HKCR\<ProgID>\shell\open\command
 *   加 HKLM/HKCU 下 App Paths 里登记过的 exe（浏览器、编辑器这些主力都在里面）
 */

import { execFileSync } from 'node:child_process'
import path from 'node:path'

// 问注册表 / 列 .app 目录只是读本机信息，不需要 DSH 的任何凭据
// （STANDARD §3.6.4）。execFileSync 不传 env 时会继承整个 process.env。
import { minimalChildEnv } from './spawn-env.js'

// 「这个程序能不能接一段命令文本」必须和「怎么拼参数」是同一份判断，
// 否则会出现「列表里能选、选了跑不起来」。shellExecArgs 是那份判断，
// 所以候选过滤直接用它的返回值（见 shellCandidates）。
import { shellExecArgs } from '../core/openplan.js'

/* ---------------- 纯解析 ---------------- */

/**
 * 解析 `reg query` 的输出。
 * 形如：
 *   HKEY_CLASSES_ROOT\.pdf
 *       (Default)    REG_SZ    KWPS.PDF.9
 * 返回 [{key, values: [{name, type, value}]}]
 */
export function parseRegQuery(text) {
  const out = []
  let cur = null
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue
    if (/^HKEY_/i.test(line.trim())) {
      cur = { key: line.trim(), values: [] }
      out.push(cur)
      continue
    }
    if (!cur) continue
    const m = line.trim().match(/^(.*?)\s{2,}(REG_[A-Z_]+)\s{2,}([\s\S]*)$/)
    if (!m) continue
    cur.values.push({ name: m[1].trim(), type: m[2], value: m[3] })
  }
  return out
}

/**
 * 从 reg query 的结果里取默认值。
 *
 * 坑（本机实测踩到过）：默认值的名字是**本地化**的。中文 Windows 输出的是
 * `(默认)`，而 `reg.exe` 用系统 ANSI 代码页（GBK）写 stdout，Node 按 utf8 解出来
 * 就是 `(Ĭ��)` —— 认字面量 `(Default)` 会一个都匹配不到，表现为「候选程序列表
 * 永远是空的」，而且不报任何错。
 *
 * 所以判据只能看结构：名字被一对圆括号包起来就是默认值。括号是 ASCII，
 * 乱码只发生在括号里面那几个汉字上，不影响判断；真正的值（ProgID、exe 路径）
 * 都是 ASCII，不受编码影响。
 */
export function defaultValueOf(parsed) {
  for (const block of parsed || []) {
    for (const v of block.values || []) {
      const name = String(v.name || '').trim()
      if (name === '' || (name.startsWith('(') && name.endsWith(')'))) return v.value
    }
  }
  return ''
}

/**
 * 从打开命令里拆出 exe 与参数。
 * `"C:\Program Files\WPS\office6\wps.exe" /wps "%1"` → cmd=…\wps.exe, args=[]
 * 参数里的 %1 / %L / %* 是占位符，拆掉——目标路径由我们自己的 execFile 追加。
 */
export function pickExeFromCommand(raw) {
  const s = String(raw || '').trim()
  if (!s) return null
  let cmd = ''
  let rest = ''
  if (s.startsWith('"')) {
    const end = s.indexOf('"', 1)
    if (end === -1) return null
    cmd = s.slice(1, end)
    rest = s.slice(end + 1)
  } else {
    // 没引号：第一个空格之前算 exe（路径不可能是相对的，丢掉也不影响）
    const sp = s.indexOf(' ')
    if (sp === -1) {
      cmd = s
      rest = ''
    } else {
      cmd = s.slice(0, sp)
      rest = s.slice(sp + 1)
    }
  }
  cmd = cmd.trim()
  if (!cmd) return null
  const args = rest
    .split(/\s+/)
    .map((a) => a.trim())
    .filter(Boolean)
    .filter((a) => !/^%[*1Ll]$/.test(a) && !/^"%[*1Ll]"$/.test(a))
  return { cmd, args }
}

/**
 * 常见程序的显示名。
 *
 * 为什么要这张表：注册表里的标签要么是 ProgID（`KWPS.PDF.9`、`exefile` 这种
 * 给人看的价值是零），要么是 exe 名（`360se6`、`msedge`）。界面上要的是
 *「用 Chrome 打开」而不是「用 chrome.exe 打开」。
 */
const PRETTY = {
  chrome: 'Chrome',
  msedge: 'Edge',
  firefox: 'Firefox',
  brave: 'Brave',
  opera: 'Opera',
  vivaldi: 'Vivaldi',
  '360se6': '360 安全浏览器',
  '360se': '360 安全浏览器',
  '360chrome': '360 极速浏览器',
  qqbrowser: 'QQ 浏览器',
  code: 'VS Code',
  devenv: 'Visual Studio',
  idea64: 'IDEA',
  pycharm64: 'PyCharm',
  webstorm64: 'WebStorm',
  sublime_text: 'Sublime Text',
  notepad: '记事本',
  notepadpp: 'Notepad++',
  wps: 'WPS',
  winword: 'Word',
  excel: 'Excel',
  powerpnt: 'PowerPoint',
  acrobat: 'Acrobat',
  acrord32: 'Acrobat Reader',
  explorer: '资源管理器',
  wt: 'Windows Terminal',
  windowsterminal: 'Windows Terminal',
  pwsh: 'PowerShell 7',
  powershell: 'Windows PowerShell',
  cmd: '命令提示符',
  mspaint: '画图',
  snippingtool: '截图工具',
  cloudmusic: '网易云音乐',
  '360zip': '360 压缩',
  vlc: 'VLC',
  xshell: 'Xshell',
  xftp: 'Xftp',
  evernote: '印象笔记',
  evernoteclipper: '印象笔记剪藏',
  'idle3.13': 'Python IDLE',
  wmplayer: 'Windows Media Player',
  gitbash: 'Git Bash',
  qq: 'QQ',
  wechat: '微信',
  weixin: '微信',
  dingtalk: '钉钉',
  dingtalklauncher: '钉钉',
  telegram: 'Telegram',
  discord: 'Discord',
  obs64: 'OBS Studio',
}

// App Paths 里混着一堆「注册了但不是给人用的」东西：shell 扩展、许可管理、
// 系统组件、安装器残留。把它们的 key 直接列进应用清单，用户只会困惑
// 「licensemanagershellext 是什么？我为什么要收藏它？」。
// 判据只能按名字，因为这些 exe 的路径分布没有规律。
// 有些噪音名带点号后缀（`ShellMCPServers.Packaging`、`IDLE3.13`），
// 所以末尾要允许 `(\.段)*`，只用 `$` 锚点会漏掉它们。
//
// store / winget / wsl / xboxpcapp* / windowspackagemanagerserver 这一批是
// Windows 自带的服务端组件（包管理器后端、Xbox 服务），点开既不弹界面也没有反馈，
// 出现在「我的应用」里只会让人点一次然后困惑。
const APP_NOISE =
  /^(licensemanagershellext|shellmcpservers?|wab|wabmig|usmsso|enscript|xactivator|xagent|qclaw|tabtip|gethelp|iediagcmd|iediag|iexplore|ima\.cop|idle\d|smartscreen|mshta|rundll32|cmd|conhost|wt|dllhost|store|winget|wsl|xboxpcapp\w*|windowspackagemanagerserver|pip\d*|pythonw\d*|mar\d*)(\.[a-z0-9.]+)?$/i

/** 这个名字像不像一个「用户会想收藏」的应用 */
export function isLikelyApp(nameOrCmd) {
  const base = String(nameOrCmd || '')
    .replace(/^"/, '')
    .replace(/^.*[\\/]/, '')
    .replace(/["']/g, '')
    .replace(/\.exe$/i, '')
  if (!base) return false
  if (APP_NOISE.test(base)) return false
  // 纯十六进制/纯数字的是 COM 组件名，不是应用
  if (/^[0-9a-f]{8,}$/i.test(base)) return false
  return true
}

/** 从 exe 路径推一个能给人看的名字 */
export function prettyLabel(cmd, fallback) {
  const base = String(cmd || '')
    .replace(/^"/, '')
    .replace(/^.*[\\/]/, '')
    .replace(/["']/g, '')
    .replace(/\.exe$/i, '')
    .toLowerCase()
  if (PRETTY[base]) return PRETTY[base]
  if (base) return base.charAt(0).toUpperCase() + base.slice(1)
  return fallback || '程序'
}

/** 只留「像个可执行文件」的项，并按类型排个序 */
export function rankCandidates(list, type, limit = 40) {
  const seen = new Set()
  const out = []
  for (const c of list || []) {
    if (!c || !c.cmd) continue
    // 去重键要**展开环境变量、去掉引号、统一大小写**再比：
    // 注册表里同一个 PowerShell 会有两种写法，一种是
    // `C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe`，
    // 另一种是 `%SystemRoot%\system32\...\PowerShell.exe`。按字面量比会让它
    // 在清单里出现两遍（用户看到两条同名项，不知道有什么区别）。
    const key = normalizeCmdKey(c.cmd)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push({
      label: c.label || prettyLabel(c.cmd),
      cmd: c.cmd,
      args: Array.isArray(c.args) ? c.args : [],
      source: c.source || 'auto',
    })
  }
  // 应用类型：exe 自己排最前；文档类型：让关联程序排前
  if (type === 'app') {
    out.sort((a, b) => (/\.exe$/i.test(b.cmd) ? 1 : 0) - (/\.exe$/i.test(a.cmd) ? 1 : 0))
  }
  return out.slice(0, limit)
}

/** 把 exe 路径归一成可比较的键（展开 %VAR%、去引号、统一分隔符与大小写） */
export function normalizeCmdKey(cmd) {
  let s = String(cmd || '').trim().replace(/^"(.*)"$/, '$1')
  // 只展开系统自带的那几个：它们是唯一在注册表里以 %VAR% 形式出现的，
  // 而任意展开（用户环境里的随便什么变量）会让去重依赖运行时状态。
  s = s.replace(/%SystemRoot%/gi, process.env.SystemRoot || process.env.windir || 'C:\\Windows')
  s = s.replace(/%ProgramFiles%/gi, process.env.ProgramFiles || 'C:\\Program Files')
  s = s.replace(/%ProgramFiles\(x86\)%/gi, process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)')
  return s.replace(/\//g, '\\').toLowerCase()
}

/** 从 App Paths 的 reg 输出里抽出 [{name, cmd}] */
export function parseAppPaths(text) {
  const blocks = parseRegQuery(text)
  const out = []
  for (const b of blocks) {
    const m = b.key.match(/\\([^\\]+)$/)
    if (!m) continue
    const name = m[1]
    if (!/\.exe$/i.test(name)) continue
    const def = defaultValueOf([b])
    if (!def) continue
    // 有的程序（Visual Studio 就是）把路径连引号一起写进注册表，
    // 直接拿去 execFile 会因为路径里多了 `"` 而打不开。
    const cmd = def.trim().replace(/^"(.*)"$/, '$1')
    out.push({ name, cmd })
  }
  return out
}

/* ---------------- 会 spawn 的部分 ---------------- */

const CACHE_TTL_MS = 60_000
const cache = new Map()

function cached(key, fn, ttl = CACHE_TTL_MS) {
  const hit = cache.get(key)
  const now = Date.now()
  if (hit && now - hit.at < ttl) return hit.value
  let value
  try {
    value = fn()
  } catch {
    value = []
  }
  cache.set(key, { at: now, value })
  return value
}

function reg(args) {
  try {
    return execFileSync('reg', args, {
      encoding: 'utf8',
      timeout: 2500,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      // 读注册表只要「能跑起来」，不需要 DSH 的任何凭据（STANDARD §3.6.4）。
      env: minimalChildEnv(),
    })
  } catch {
    return ''
  }
}

/**
 * 把 parseAppPaths 的输出整理成「用户会想收藏的应用清单」：去重、丢掉系统组件、
 * 补上可读名。抽成纯函数是为了能测——直接测 listKnownApps 就要读注册表，
 * 换台机器就红。
 */
export function shapeKnownApps(parsed) {
  const seen = new Set()
  const out = []
  for (const a of parsed || []) {
    if (!a || !a.cmd) continue
    const k = a.cmd.toLowerCase()
    if (seen.has(k)) continue
    // 系统组件/卸载残留不该出现在「我的应用」里
    if (!isLikelyApp(a.cmd)) continue
    seen.add(k)
    out.push({ label: prettyLabel(a.cmd), cmd: a.cmd, args: [], source: 'app-paths' })
  }
  return out
}

/** App Paths 里登记过的所有 exe（含 32 位视图与用户级） */
export function listKnownApps(platform) {
  if (platform !== 'win32') return []
  return cached('apppaths', () => shapeKnownApps(parseAppPathsAll(reg)))
}

/** 真的去读三处注册表；单独拆出来方便替换 */
function parseAppPathsAll(regFn) {
  const roots = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths',
  ]
  const out = []
  for (const r of roots) {
    const txt = regFn(['query', r, '/s'])
    if (txt) out.push(...parseAppPaths(txt))
  }
  return out
}

/** 某后缀的关联程序（ProgID + OpenWithList 两路） */
export function associationsForExt(platform, ext) {
  if (platform !== 'win32') return []
  const e = String(ext || '').toLowerCase()
  if (!e || !e.startsWith('.')) return []
  return cached('ext' + e, () => {
    const out = []
    const progId = defaultValueOf(parseRegQuery(reg(['query', `HKCR\\${e}`, '/ve'])))
    if (progId) {
      const cmdLine = defaultValueOf(
        parseRegQuery(reg(['query', `HKCR\\${progId}\\shell\\open\\command`, '/ve'])),
      )
      const p = pickExeFromCommand(cmdLine)
      // 标签用 exe 推出来的可读名，不用 ProgID —— 「KWPS.PDF.9」没人看得懂
      if (p) out.push({ label: prettyLabel(p.cmd), cmd: p.cmd, args: p.args, source: 'association' })
    }
    // OpenWithList：右键「打开方式」里出现过的那些
    const listTxt = reg(['query', `HKCR\\${e}\\OpenWithList`, '/s'])
    for (const block of parseRegQuery(listTxt)) {
      for (const v of block.values) {
        if (!/\.exe$/i.test(v.value)) continue
        out.push({
          label: prettyLabel(v.value),
          cmd: v.value,
          args: [],
          source: 'open-with',
        })
      }
    }
    return out
  })
}

/** macOS：/Applications 下的 .app 名（用 open -a 启动） */
export function listMacApps() {
  return cached(
    'macapps',
    () => {
      const out = []
      for (const dir of ['/Applications', path.join(process.env.HOME || '', 'Applications')]) {
        let names = []
        try {
          names = execFileSync('ls', ['-1', dir], { encoding: 'utf8', timeout: 2500, env: minimalChildEnv() }).split(/\r?\n/)
        } catch {
          continue
        }
        for (const n of names) {
          if (!n.endsWith('.app')) continue
          out.push({ label: n.replace(/\.app$/, ''), cmd: 'open', args: ['-a', n.replace(/\.app$/, '')], source: 'applications' })
        }
      }
      return out
    },
    5 * 60_000,
  )
}

/**
 * 把「用户自己挑过的东西」并进候选列表。
 *
 * 动机：候选是启发式枚举出来的，一定不全 —— 绿色版软件、自己解压到 D 盘的、
 * 刚装完还没进注册表的 App Paths 的，都会漏。用户自己用对话框挑过一次之后，
 * 那个选择就该变成下次的可选项，不然每次都要重新挑一遍。
 *
 * 排序规则：挑过的排前面，按次数降序。挑得最多的通常在最近最常用。
 * 去重按 cmd 小写 —— 同一个 exe 经不同途径（枚举 / 手挑）进来只留一条，
 * 但保留 learned:true 标记，界面上可以标「你挑过的」。
 */
export function mergeLearned(found, learned, type) {
  const list = Array.isArray(found) ? found.slice() : []
  const mem = learned && typeof learned === 'object' ? learned : null
  if (!mem) return list

  // learned 的形状：{ [类型]: [{label, cmd, args, count, lastAt}] }
  // 按类型取，外加 '*'（不限类型的手挑记录）
  const bucketOf = (k) => (Array.isArray(mem[k]) ? mem[k] : [])
  const mine = bucketOf(type).concat(bucketOf('*'))
  if (!mine.length) return list

  const seen = new Set(list.map((c) => String(c.cmd || '').toLowerCase()).filter(Boolean))
  const extra = []
  for (const m of mine) {
    const cmd = String(m && m.cmd ? m.cmd : '').trim()
    if (!cmd) continue
    const k = cmd.toLowerCase()
    if (seen.has(k)) {
      // 已经在枚举结果里了 —— 只打标记，不重复插一条
      for (const c of list) {
        if (String(c.cmd || '').toLowerCase() === k) c.learned = true
      }
      continue
    }
    seen.add(k)
    extra.push({
      label: m.label || path.basename(cmd).replace(/\.exe$/i, ''),
      cmd,
      args: Array.isArray(m.args) ? m.args : [],
      source: 'learned',
      learned: true,
      count: Number(m.count) || 1,
    })
  }
  extra.sort((a, b) => (b.count || 0) - (a.count || 0))
  return extra.concat(list)
}

/**
 * 给一条资源算「候选打开方式」。
 * 返回的第一项永远是「系统默认」，由前端单独渲染，所以这里不含默认项。
 */
export function candidatesFor({ platform, type, target, learned }) {
  if (type === 'text' || type === 'cmd') return []
  const found = []

  if (type === 'url') {
    // 网址的候选就是「换哪个浏览器」：App Paths 里认得的浏览器优先
    const browsers = /chrome|msedge|firefox|brave|opera|vivaldi|safari|360se|qqbrowser|arc/i
    for (const a of listKnownApps(platform)) {
      if (browsers.test(a.cmd) || browsers.test(a.label)) found.push({ ...a, source: 'browser' })
    }
    return mergeLearned(rankCandidates(found, type), learned, type)
  }

  if (type === 'app') {
    // 应用类型不走文件关联：target 本身就是个 exe，问「用什么打开 exe」
    // 只会得到 exefile 这个 ProgID，对用户毫无意义。
    for (const a of listKnownApps(platform)) found.push(a)
    return mergeLearned(rankCandidates(found, type), learned, type)
  }

  const ext = type === 'folder' ? '' : path.extname(String(target || ''))
  if (ext) found.push(...associationsForExt(platform, ext))

  // 文件夹 / 无后缀：给出终端和编辑器这类高频目标
  if (type === 'folder' || !ext) {
    // 注意把 IEDIAG / IEXPLORE / iexplore 这些系统残留挡掉：
    // 它们确实在 App Paths 里，但没人会把「用 IE 诊断工具打开文件夹」当候选。
    for (const a of listKnownApps(platform)) {
      if (/iediag|iexplore/i.test(a.cmd)) continue
      if (/code|devenv|idea|pycharm|webstorm|sublime|notepad\+\+|explorer|wt|windowsterminal|pwsh|powershell/i.test(a.cmd)) {
        found.push({ ...a, source: 'editor' })
      }
    }
    if (platform === 'win32') {
      found.push({ label: '资源管理器', cmd: 'explorer.exe', args: [], source: 'builtin' })
    }
  }

  for (const a of listMacApps()) found.push(a)
  return mergeLearned(rankCandidates(found, type), learned, type)
}

/**
 * 本机装了哪些应用 —— 不限资源类型。
 *
 * 和 candidatesFor 的区别：那个回答「这条资源按类型该用哪些程序打开」，
 * 网址只给浏览器、文件夹只给编辑器，是有倾向的。这一个回答的是「这台机器上
 * 有哪些 exe」，因为它服务的是另一种意图：「我知道要用哪个程序打开，让我自己挑」。
 *
 * 为什么单独留一条口子（用户原话：「目前只有应用类型的明细,才可以从已安装应用
 * 里选;我要所有可以选应用的地方,都要可以从已安装应用里选」）：之前的
 * 「从已安装应用里选」走的是 candidatesFor({type:'app'})，而它的副作用是
 * 调用点把这条明细的 type 改成了 'app' —— 想给一个 .md 文件指定用 Typora 打开，
 * 结果文件变成了「应用」。这两个意图必须分开。
 *
 * learned 里用户手挑过的照样并进来并排在最前（和 candidatesFor 同一套理由：
 * 枚举一定不全，挑过一次的必须留在可选项里）。
 */
export function installedApps({ platform, learned } = {}) {
  const found = []
  for (const a of listKnownApps(platform)) found.push(a)
  for (const a of listMacApps()) found.push(a)
  // 手挑过的记录是按资源类型分桶的（file / folder / app …）。这里没有「这条资源
  // 是什么类型」可言，所以把**所有桶**并进来——用户在给 .md 指定过 Typora 之后，
  // 下一次给 .txt 也能直接选到它。不能图省事传 type='*'：mergeLearned 里
  // `bucketOf(type).concat(bucketOf('*'))` 会让 '*' 桶出现两遍、候选里重复两条。
  //
  // 但合并之后必须挂在**一个叫 'apps' 的桶**上交回去：mergeLearned 是按
  // `mem[type]` 取桶的，直接把 { file:[…], folder:[…] } 原样传进去，它找
  // `mem['apps']` 什么也找不到 → 整段手挑记录静默丢掉（这条是补测试时抓到的：
  // 用户挑过的 Typora 在「从已安装应用里挑」里根本不出现）。
  let all = null
  if (learned && typeof learned === 'object') {
    const flat = []
    for (const k of Object.keys(learned)) {
      if (!Array.isArray(learned[k])) continue
      for (const m of learned[k]) flat.push(m)
    }
    if (flat.length) all = { apps: flat }
  }
  return mergeLearned(rankCandidates(found, 'apps', 120), all, 'apps')
}

export function clearOpenerCache() {
  cache.clear()
}

/* ---------------- 命令类型：用什么执行 ---------------- */

/**
 * 「这段命令交给谁跑」的候选。
 *
 * 为什么需要它（用户原话：「命令类型,我不知道怎么使用,目前有用么,我本地有 cmd,
 * powershell, mobaxterm,是不是还可以支持其他之类的,比如说还可能 mac 使用,
 * 可以指定执行命令的工具之类的」）：
 *
 * 命令的语法是**绑定 shell 的** —— `set X=1` / `%VAR%` 只有 cmd 认，
 * `$env:X=1` / `Export-Module` 只有 PowerShell 认，`export X=1` 只有 POSIX shell 认。
 * 以前 buildOpenPlan 对 cmd 写死 `cmd.exe /c`，所以写 PowerShell 语法的人只会
 * 得到一堆「不是内部或外部命令」。这不是「多个选项更好」，是「只有一个选项时
 * 有一半命令根本跑不起来」。
 *
 * 候选来源分三层：
 *   1) 内置：cmd / powershell 在任何 Windows 上都在固定位置，不必等 App Paths
 *   2) App Paths 里认得出来的其他 shell（pwsh 7、Git Bash、ConEmu…）
 *   3) 用户手挑过的（learned），排最前
 *
 * 过滤条件不是「名字像不像 shell」，而是 `shellExecArgs()` 认不认识它 —— 那个
 * 函数同时决定了「怎么把命令文本喂给它」，两者必须是同一份判断，否则会出现
 * 「列表里有 MobaXterm，选了却跑不起来」。MobaXterm 是终端但**不是** shell
 * （它接不了 `-Command "…"` 这种），所以会被自动排除，这是对的。
 */
export function shellCandidates({ platform, learned } = {}) {
  const p = platform || process.platform
  const found = []

  if (p === 'win32') {
    // 用环境变量拼，不写死盘符：Windows 装在 D:\Windows 的机器不少
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
    found.push({ label: '命令提示符', cmd: root + '\\System32\\cmd.exe', args: [], source: 'builtin' })
    found.push({
      label: 'Windows PowerShell',
      cmd: root + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      args: [],
      source: 'builtin',
    })
  } else {
    for (const sh of ['/bin/zsh', '/bin/bash', '/bin/sh']) {
      found.push({ label: prettyLabel(sh), cmd: sh, args: [], source: 'builtin' })
    }
  }

  // App Paths / 已安装应用里其他 shell（pwsh 7、Git Bash 之类）
  for (const a of listKnownApps(p)) found.push(a)
  for (const a of listMacApps()) found.push(a)

  const shells = found.filter((a) => shellExecArgs(a.cmd))
  let all = null
  if (learned && typeof learned === 'object') {
    const flat = []
    for (const k of Object.keys(learned)) {
      if (!Array.isArray(learned[k])) continue
      for (const m of learned[k]) flat.push(m)
    }
    if (flat.length) all = { cmd: flat }
  }
  return mergeLearned(rankCandidates(shells, 'cmd', 30), all, 'cmd')
}
