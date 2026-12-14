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
import fs from 'node:fs'
import path from 'node:path'

// 问注册表 / 列 .app 目录只是读本机信息，不需要 DSH 的任何凭据
// （STANDARD §3.6.4）。execFileSync 不传 env 时会继承整个 process.env。
import { minimalChildEnv } from './spawn-env.js'

// 「这个程序能不能接一段命令文本」必须和「怎么拼参数」是同一份判断，
// 否则会出现「列表里能选、选了跑不起来」。shellExecArgs 是那份判断，
// 所以候选过滤直接用它的返回值（见 shellCandidates）。
import { shellExecArgs, isTerminal } from '../core/openplan.js'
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
/**
 * 取文件名（纯字符串，不分平台）。
 *
 * 为什么不能用 `path.basename`：它按**宿主**平台的规则切。
 *   - 在 Windows 上 `path.basename('C:\\zzz.exe')` → `zzz.exe` ✅
 *   - 在 Linux/macOS 上同一个调用 → `C:\\zzz.exe`（反斜杠不是分隔符）
 * 而「学过的程序」里存的 cmd 可能是任意形式的路径，测试也会喂 Windows 形式。
 * 一旦标签取自 `path.basename`，同一份数据在不同宿主上会显示不同的名字 ——
 * 表现为 CI（ubuntu）上 `C:\zzz.exe` 原样当成了名字。
 * 所以这里两种斜杠都当分隔符，和 prettyLabel 里的 `[\\/]` 保持同一套规则。
 */
export function baseNameLoose(p) {
  const s = String(p == null ? '' : p)
    .replace(/^"+/, '')
    .replace(/["']/g, '')
  const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'))
  return i >= 0 ? s.slice(i + 1) : s
}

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
    //
    // 真 bug（2026-12-14，改 mac 终端候选时炸出来的）：键里**必须带上 args**。
    // mac 上启动 .app 的正路是 `open -a <App名>`，九种终端的 cmd 全是 `open` ——
    // 只按 cmd 去重会把「终端 / iTerm / iTerm2 / Warp / …」全合并成一条，
    // 用户看到候选列表里只剩一个「终端（系统自带）」。带上 args 后它们各自成立。
    // 反过来说，同一个程序的不同参数写法本来就该算两条（`wt -d` 与 `wt` 不同）。
    const key = normalizeCmdKey(c.cmd) + '\u0000' + normalizeArgsKey(c.args)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push({
      label: c.label || prettyLabel(c.cmd),
      // 展开 %SystemRoot% 这类变量再交出去 —— execFile 不认 %VAR%，
      // 原样返回等于给用户一个点了没反应的选项（见 expandEnvPath 的注释）。
      cmd: expandEnvPath(c.cmd),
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

/**
 * 把注册表里那种 `%SystemRoot%\system32\...\PowerShell.exe` 展开成真实路径。
 *
 * 为什么必须有这一步（真 bug，2026-12-09 用户报「用 powershell 打开目录好像不行」）：
 * App Paths 里 PowerShell 的登记值是 `%SystemRoot%\system32\WindowsPowerShell\v1.0\PowerShell.exe`。
 * 以前只在 normalizeCmdKey 里展开成「去重用的键」，而**写进候选的 cmd 字段仍然是带 % 的原串**。
 * execFile 不会展开 %VAR%，于是 spawn 直接 ENOENT —— 界面上那个选项点下去毫无反应。
 * 实测：`execFile('%SystemRoot%\\...\\PowerShell.exe')` → `ERR ENOENT`。
 *
 * 只展开系统自带的那几个：它们是唯一在注册表里以 %VAR% 形式出现的，
 * 而任意展开（用户环境里的随便什么变量）会让结果依赖运行时状态。
 */
export function expandEnvPath(cmd) {
  return String(cmd || '')
    .replace(/%SystemRoot%/gi, process.env.SystemRoot || process.env.windir || 'C:\\Windows')
    .replace(/%ProgramFiles\(x86\)%/gi, process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)')
    .replace(/%ProgramFiles%/gi, process.env.ProgramFiles || 'C:\\Program Files')
    .replace(/%windir%/gi, process.env.windir || process.env.SystemRoot || 'C:\\Windows')
}

/** 把 exe 路径归一成可比较的键（展开 %VAR%、去引号、统一分隔符与大小写） */
export function normalizeCmdKey(cmd) {
  const s = String(cmd || '').trim().replace(/^"(.*)"$/, '$1')
  return expandEnvPath(s).replace(/\//g, '\\').toLowerCase()
}

/** 把 args 归一成可比较的键：只用于去重，不参与执行 */
function normalizeArgsKey(args) {
  if (!Array.isArray(args) || !args.length) return ''
  return args.map((a) => String(a ?? '')).join('\u0001')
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

/**
 * 手动作废缓存。用户原话（m27882）「不是每次打开路径都扫描,是安装这个插件或者
 * 打开dsh,或者什么时候需要扫描一下」—— 「什么时候需要」就是这个入口。
 * 加新软件之后不必重启 DSH，点一下「重新扫描」即可。
 */
export function clearCandidateCache() {
  cache.clear()
}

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
  // 非 mac 直接返回空，不要 spawn `ls`。
  // 真问题（2026-12-09 实测）：Windows 上跑 `ls /Applications` 会落到
  // C:\Windows\system32\bash.exe（WSL），在 stderr 吐
  // 「ls: cannot access '/Applications': No such file or directory」。
  // 结果是对的（空数组），但每次枚举候选都白起一个进程、白写两行噪声。
  // 判据放函数里而不是各调用点，是因为调用点有 4 处，漏一处就又漏一次。
  if (process.platform !== 'darwin') return []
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
  // 「选过就排前面」不能只对**新出现的**程序生效。
  // 用户原话（m27882）：「选了应用后,后面再选应用,之前选过的应用默认应该要在选项中哈」。
  // 老实现只在程序**不在**枚举结果里时把它插到最前（extra），已经在清单里的
  // 只打了 `learned` 标记、位置不动 —— 于是 PowerShell、cmd 这种本来就扫得到的，
  // 学十次也还是排在「命令提示符」后面。真机实测：挑 PowerShell 打开目录、
  // learn 成功、再问候选，第一条仍是「命令提示符」。
  const learnedOrder = []
  for (const m of mine) {
    const cmd = String(m && m.cmd ? m.cmd : '').trim()
    if (!cmd) continue
    const k = cmd.toLowerCase()
    if (!seen.has(k)) continue
    // 已经在枚举结果里 —— 打标记，并记进「该往前挪」的名单
    for (const c of list) {
      if (String(c.cmd || '').toLowerCase() === k) {
        c.learned = true
        c.count = Number(m.count) || 1
      }
    }
    if (!learnedOrder.some((x) => x.toLowerCase() === k)) learnedOrder.push(k)
  }

  for (const m of mine) {
    const cmd = String(m && m.cmd ? m.cmd : '').trim()
    if (!cmd) continue
    const k = cmd.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    extra.push({
      // 不能用 path.basename：它按宿主平台切，CI（ubuntu）上会把
      // `C:\zzz.exe` 原样当成名字。见 baseNameLoose 的注释。
      label: m.label || baseNameLoose(cmd).replace(/\.exe$/i, ''),
      cmd,
      args: Array.isArray(m.args) ? m.args : [],
      source: 'learned',
      learned: true,
      count: Number(m.count) || 1,
    })
  }
  extra.sort((a, b) => (b.count || 0) - (a.count || 0))
  // 把「学过的、本来就在清单里」的那些按学过的顺序提到最前，其余保持原序。
  // 用稳定排序实现：先按 rank 排，rank 相同的靠原下标决胜。
  const rankOf = (c) => {
    const idx = learnedOrder.indexOf(String(c.cmd || '').toLowerCase())
    return idx < 0 ? learnedOrder.length : idx
  }
  const listed = list
    .map((c, i) => ({ c, i, r: rankOf(c) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.c)
  return extra.concat(listed)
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
/**
 * 这条路径「存在」吗 —— 连 WindowsApps 的 reparse point 也算存在。
 *
 * 为什么不能用 `fs.existsSync`：它走 stat（跟随符号链接），而
 * `%LOCALAPPDATA%\Microsoft\WindowsApps\wt.exe` 是个 **0 字节的应用执行别名**，
 * 目标在别处且通常不可直接 stat。实测（2026-12-09）：
 *   existsSync(wt.exe) = false，但 lstatSync 拿到的是一个 symlink，PowerShell 的
 *   Test-Path 也返回 True，而且 execFile 真能把它调起来。
 * 只信 existsSync 会让 Windows Terminal 永远不出现 —— 而它正是用户点名要的。
 *
 * 反过来也要小心：lstat 成功不代表一定能执行。所以这里只做「有没有这个入口」
 * 的判断，真调不起来由 runPlan 的 error 事件兜底。
 */
function existsLoose(p) {
  if (!p) return false
  try {
    if (fs.statSync(p)) return true
  } catch {
    /* 跟随失败，可能是个指向不可 stat 目标的别名 —— 再看它自己 */
  }
  try {
    return Boolean(fs.lstatSync(p))
  } catch {
    return false
  }
}

/**
 * Windows 上「能开一个带路径的终端」的程序—— 只查已知安装位置，不搜盘。
 *
 * 为什么需要这张手写清单，而不是只靠 App Paths：
 *   - **Git Bash 不写 App Paths**（它是 MSYS2 的 git-bash.exe，注册表里只在
 *     uninstall 项出现），所以 `listKnownApps` 永远枚举不到它。
 *   - **Windows Terminal** 只在 WindowsApps 别名目录里，那是个 0 字节的
 *     reparse point，同样不进 App Paths。
 *   - **PowerShell 7** 装在 Program Files\PowerShell\7，只在用户主动勾选
 *     「加入 PATH」时才有 App Paths 记录。
 * 这三类恰好是用户点名要的（「cmd窗口/powershell或者git-bash等」）。
 *
 * 为什么是「已知位置」而不是搜盘：搜盘动辄几十秒且会撞权限错误，
 * 而这几类程序的位置是可枚举的。查不到就跳过 —— 清单宁可少一条，
 * 也不要给用户一个点了报错的选项。
 *
 * 为什么不缓存：`fs.existsSync` 对十几条固定路径是微秒级，而缓存会让
 * 「刚装完 Git」要等 TTL 过期才出现。真正的开销在注册表那几路（那个有缓存）。
 *
 * `platform` 参数：默认取宿主平台。显式传 'win32' 时，**不校验路径是否存在** ——
 * 因为在一台 Linux 机器上永远没有 `D:\Program Files\Git\bin\bash.exe`，而在那里
 * 做「装了哪些 Windows 终端」的推导本来就是个假设检验（测试就是这么用的）。
 * 真机上不传这个参数，行为和以前完全一样（照旧只列真实存在的）。
 *
 * @param {{ platform?: string, mustExist?: boolean }} [opts]
 *   platform   —— 按哪个平台的语义推导这张表（默认真宿主）
 *   mustExist  —— 要不要做存在性校验。默认「真宿主是 Windows 才做」：
 *                 非 Windows 上一个盘符路径必然不存在，做校验等于把整张表滤空。
 *                 测试想验「推导逻辑」时显式传 false，就与宿主彻底无关了。
 */
/**
 * macOS / Linux 的终端应用表。
 *
 * 用户原话（m41929）：「然后 mac 和 win 也要看默认使用什么命令行工具打开之类的;
 * 看系统默认,或者系统没有默认的,你也要设置个电脑有的工具啥的;mac 的比如说
 * iterm 或者什么其他的;反正优先电脑自带的;也需要可以选择其他程序」
 *
 * 和 Windows 表的关键差别：**mac 上启动 .app 的正路只有 `open -a`**。直接 exec
 * `/Applications/iTerm.app/Contents/MacOS/iTerm` 也能起，但那拿不到 LaunchServices
 * 的进程身份 —— 窗口归谁、Dock 图标、激活顺序都不对，iTerm 还会因此报
 * 「另一个 iTerm 已在运行但没响应」。所以每条的 `cmd` 都是 `open`，`args` 带
 * `-a <App名>`，并且**必须显式标 `terminal:true`**（`isTerminal('open')` 恒 false，
 * 不标就会被当成「用系统默认程序打开目录」）。
 *
 * 为什么以前整张表是空的（原文是 `if (host !== 'win32') return []`）：
 * 那张表里全是 `C:\...\bash.exe`，在 mac 上做存在性校验必然全落空，所以当时
 * 直接按平台短路了。代价是 mac 用户一个候选都拿不到，只剩 `listMacApps()`
 * 扫 /Applications —— 那个会把「Finder」「备忘录」也一起端上来。
 *
 * 存在性校验：mac 查 `/Applications/<X>.app` 目录，Linux 查 PATH 里的可执行文件。
 * 只在「推导的就是真宿主平台」时才查（与 Windows 表 `mustExist` 同一语义），
 * 跨平台推导时放行 —— 否则在 Windows 上推导 darwin 表永远是空的。
 */
function macLinuxTerminals(host) {
  const checkExists = process.platform === host
  const exists = (p) => {
    if (!checkExists) return true
    try {
      return Boolean(fs.statSync(p))
    } catch {
      return false
    }
  }
  /** PATH 里有没有这个命令（Linux 的终端大多是这种） */
  const inPath = (name) => {
    if (!checkExists) return true
    // 用 ':' 切是 Linux 的正确语义，但要顺手剔掉 `D:\...` 这种 Windows 段：
    // 在非 Linux 宿主上做推导时（测试会伪装 process.platform），PATH 里可能
    // 混着盘符路径，`: ` 一切就成残渣，永远找不到东西。
    const dirs = String(process.env.PATH || '')
      .split(':')
      .filter((d) => d && !/^[A-Za-z]:[\\/]/.test(d))
    if (!dirs.length) return false
    for (const d of dirs) {
      try {
        fs.accessSync(path.posix.join(d, name), fs.constants.X_OK)
        return true
      } catch {
        /* 继续找下一个 PATH 目录 */
      }
    }
    return false
  }

  if (host === 'darwin') {
    // 顺序即优先级：系统自带的排最前（用户要求「优先电脑自带的」），
    // 常见第三方按使用率排，最后是长尾。iTerm 与 iTerm2 是两个名字：
    // 早期 cask 装出来叫 iTerm.app，现在叫 iTerm2.app，两个都留着。
    const apps = ['Terminal', 'iTerm', 'iTerm2', 'Warp', 'Alacritty', 'kitty', 'WezTerm', 'Hyper', 'Ghostty']
    const home = process.env.HOME || ''
    const out = []
    for (const name of apps) {
      const roots =
        name === 'Terminal'
          ? [
              '/System/Applications/Utilities/Terminal.app', // Catalina 起的位置
              '/Applications/Utilities/Terminal.app', // Catalina 之前
              '/Applications/Terminal.app',
            ]
          : [`/Applications/${name}.app`, home ? path.posix.join(home, 'Applications', `${name}.app`) : '']
      const hit = roots.find((p) => p && exists(p))
      if (!hit) continue
      out.push({
        label: name === 'Terminal' ? '终端（系统自带）' : name,
        // 用 App 名而不是路径：用户把 App 挪到别处也照样起得来
        cmd: 'open',
        args: ['-a', name],
        source: 'builtin',
        terminal: true,
      })
    }
    // 兜底：Terminal 是系统自带的，理论上不可能一个都没命中。真命中不了
    // （被裁掉 / 权限异常）也至少给一条 —— 「一个候选都没有」比「候选可能
    // 不精确」糟得多。
    if (!out.length) {
      out.push({ label: '终端（系统自带）', cmd: 'open', args: ['-a', 'Terminal'], source: 'builtin', terminal: true })
    }
    return out
  }

  // Linux：桌面环境各家不一样，先认用户自己的 $TERMINAL，再按常见度列。
  const prefer = String(process.env.TERMINAL || '').trim()
  const order = [
    'ptyxis', // GNOME 45+ 的新终端（Ubuntu 24.10 起默认）
    'kgx', // GNOME Console
    'gnome-terminal',
    'konsole',
    'xfce4-terminal',
    'tilix',
    'terminator',
    'alacritty',
    'kitty',
    'wezterm',
    'xterm',
  ]
  const names = (prefer ? [prefer] : []).concat(order)
  /** @param {boolean} verify 要不要真的查 PATH */
  const build = (verify) => {
    const out = []
    const seen = new Set()
    for (const raw of names) {
      const name = String(raw || '').trim()
      if (!name) continue
      // $TERMINAL 里可能写的是绝对路径，那就直接查那个；否则按命令名查 PATH
      const isAbs = name.includes('/')
      const base = isAbs ? path.posix.basename(name) : name
      if (!base || seen.has(base)) continue
      seen.add(base)
      if (verify && !(isAbs ? exists(name) : inPath(base))) continue
      out.push({
        label: base === 'ptyxis' ? 'Ptyxis（GNOME 终端）' : base === 'kgx' ? 'GNOME 控制台' : base,
        cmd: name,
        args: [],
        source: 'builtin',
        terminal: true,
      })
    }
    return out
  }
  const verified = build(true)
  if (verified.length) return verified
  // PATH 一条都查不到（PATH 被裁过、或者按别的平台推导时 PATH 是对方格式）：
  // 退回**未校验**的常见清单。
  //
  // 理由和 Windows 表相反的那一面：Windows 上「查不到」通常意味着真没装，
  // 给了也白给；而 Linux 上 PATH 查不到往往只是我们没找对地方（图形会话的
  // PATH 与登录 shell 不同），此时把表清空等于让用户一个候选都没有 ——
  // 「列了个可能不存在的」至少还能点一下试试。
  return build(false)
}

export function wellKnownTerminals({ platform, mustExist } = {}) {
  const host = platform || process.platform
  if (host !== 'win32') return macLinuxTerminals(host)
  // 只有「在真的 Windows 上跑」才做存在性校验；跨平台推导时一律放行
  const checkExists = typeof mustExist === 'boolean' ? mustExist : process.platform === 'win32'
  const env = process.env
  const local = env.LOCALAPPDATA || ''
  const roaming = env.APPDATA || ''
  const pf = env.ProgramFiles || 'C:\\Program Files'
  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'

  /** @type {Array<[string, string]>} 显示名 / 绝对路径 */
  // Git Bash 用的是 `bin\bash.exe`，**不是 `git-bash.exe`**。
  //
  // 实测（2026-12-09，本机装在 D:\Program Files\Git）：`git-bash.exe` 是个 GUI
  // wrapper，它起来后立刻 detach 把控制权还给父进程，cwd 行为不可控 —— 想验证
  // 「它到底进的哪个目录」都做不到（不认 -c，只会开个窗口）。`bin\bash.exe` 则
  // 确认继承 cwd：`bash.exe -c pwd` 在 D 盘某个目录下运行，回的是
  // `/d/workspace-exercise/deepseek`。既然用户选终端就是要真的进那个目录，
  // 就该用能被验证的那个。
  const table = [
    ['Git Bash', `${pf}\\Git\\bin\\bash.exe`],
    ['Git Bash', `${pf86}\\Git\\bin\\bash.exe`],
    ['Git Bash', `${local}\\Programs\\Git\\bin\\bash.exe`],
    ['Git Bash', `${local}\\Git\\bin\\bash.exe`],
    // mintty 是 Git Bash 的终端前端，单独选它没有意义（它要 -e 才有内容），
    // 所以不出现在「打开目录」的候选里。
    ['PowerShell 7', `${pf}\\PowerShell\\7\\pwsh.exe`],
    ['PowerShell 7', `${pf86}\\PowerShell\\7\\pwsh.exe`],
    ['PowerShell 7', `${local}\\Microsoft\\PowerShell\\7\\pwsh.exe`],
    ['Windows Terminal', `${local}\\Microsoft\\WindowsApps\\wt.exe`],
    ['Windows Terminal', `${roaming}\\Microsoft\\WindowsApps\\wt.exe`],
    ['Cygwin', `C:\\cygwin64\\bin\\bash.exe`],
    ['Cygwin', `C:\\cygwin\\bin\\bash.exe`],
    ['MSYS2', `C:\\msys64\\usr\\bin\\bash.exe`],
  ]

  // 从 PATH 里反推：这几个程序装在哪个盘只有 PATH 知道。
  //
  // 真 bug（2026-12-09 实测，用户 m27882 报的「git-bash 没出现」）：上面那张表
  // 把 Git 写死在 %ProgramFiles%\Git —— 而 %ProgramFiles% 是 C:\Program Files，
  // 这台机器的 Git 装在 D:\Program Files\Git。表里五条全落空，于是「装了 Git
  // Bash 但候选里没有」。PowerShell 7 同理（%ProgramFiles%\PowerShell\7）。
  //
  // 反推的依据是：装这些工具时它一定会把自己的 bin/cmd 目录写进 PATH，
  // 而那个目录的父级就是安装根。这样不管装在 C、D 还是某个用户目录下都成立。
  const fromPath = []
  // PATH 一定是 Windows 形式（这张表只在 win32 下有意义），所以分隔符固定用 `;`。
  // 不能用 path.delimiter：在 Linux 宿主上它是 `:`，`D:\Program Files\Git\cmd;C:\…`
  // 会在 `D` 后面被切开，反推出来的安装根全成残渣。
  const pathDirs = String(env.PATH || env.Path || '')
    .split(';')
    .map((x) => x.trim())
    .filter(Boolean)
  for (const dir of pathDirs) {
    const low = dir.toLowerCase()
    // <root>\Git\cmd 或 <root>\Git\bin → <root>\Git\git-bash.exe
    const gitM = /^(.*)[\\/]git[\\/](cmd|bin|usr[\\/]bin)\\?$/i.exec(dir)
    if (gitM) {
      const root = gitM[1]
      fromPath.push(['Git Bash', root + '\\Git\\bin\\bash.exe'])
    }
    // <root>\PowerShell\7 → <root>\PowerShell\7\pwsh.exe
    const pwshM = /^(.*)[\\/]powershell[\\/]7\\?$/i.exec(dir)
    if (pwshM) fromPath.push(['PowerShell 7', pwshM[1] + '\\PowerShell\\7\\pwsh.exe'])
    if (/msys64[\\/]usr[\\/]bin\\?$/i.test(dir)) {
      fromPath.push(['MSYS2', dir.replace(/[\\/]usr[\\/]bin\\?$/i, '') + '\\usr\\bin\\bash.exe'])
    }
    if (low.endsWith('\\cygwin64\\bin') || low.endsWith('\\cygwin\\bin')) {
      fromPath.push(['Cygwin', dir + '\\bash.exe'])
    }
  }

  const out = []
  const seen = new Set()
  for (const [label, cmd] of table.concat(fromPath)) {
    // 路径里可能有空段（LOCALAPPDATA 未设时拼出 '\Microsoft\...'），先挡掉
    if (!cmd || cmd.startsWith('\\') || cmd.startsWith('/')) continue
    if (seen.has(cmd.toLowerCase())) continue
    let ok = false
    if (!checkExists) ok = true
    else {
      try { ok = existsLoose(cmd) } catch { ok = false }
    }
    if (!ok) continue
    // 只留「真的能当 shell 用」的：wt.exe 之类由 shellExecArgs 那边另行判断，
    // 这里只保证路径存在。终端 vs shell 的区分留给调用方（见 shellCandidates 注释）。
    seen.add(cmd.toLowerCase())
    out.push({ label, cmd, args: [], source: 'well-known' })
  }
  return out
}

/**
 * 「能打开这个目录的程序」—— 用户要的是这一类，不是「能接命令文本的 shell」。
 *
 * 用户原话（m27882）：「如果是目录/项目,cmd窗口/powershell或者git-bash等,
 * 或者mac的话,就是mac的命令行工具之类的,默认能打开路径的程序都需要先扫描出来,
 * 也不是全局扫,就已安装的应用,如果能用打开目录的形式的话就应该在选项中」
 *
 * 为什么不能复用 shellCandidates：那个的过滤条件是 `shellExecArgs()` —— 决定的是
 * 「能不能把一段命令文本喂进去」。Git Bash、Windows Terminal、wt 这些都**不能**
 * 接 `-Command "…"` 那种调用（wt 只认 `-d`），所以它们被正确地从命令候选里排除了。
 * 但用它们「在这个目录里开一个终端」是完全成立的，而 `terminalArgs()` 知道每种的
 * 正确参数。于是判据变成「`terminalArgs()` 认不认识它」—— 和「怎么拼参数」同一份
 * 判断，这才不会出现「列表里有、选了跑不起来」。
 *
 * 除终端之外，还有两类程序也能吃目录：
 *   - 编辑器 / IDE（VS Code、IntelliJ、Sublime）—— 传目录路径就能打开成工程
 *   - 文件管理器（资源管理器）
 * 这两类走普通「路径当参数」的方式，由 buildOpenPlan 的默认分支处理。
 */
/**
 * 「能接受一个目录路径」的编辑器 / IDE / 文件管理器（只看文件名，不看全路径）。
 *
 * 匹配 basename 而不是 cmd 全串是硬要求：`C:\Program Files (x86)\`
 * 里的 "Files" 会命中 `/files/i`，把整个 App Paths 清单灌进来。
 */
const EDITOR_RE = /^(code|code-cmd|code-insiders|devenv|idea64?|pycharm64?|webstorm64?|goland64?|clion64?|rider64?|datagrip64?|sublime_text|notepad\+\+|atom|brackets|explorer|totalcmd64?|doublecmd|fman|files|everything)$/i

export function dirOpeners({ platform, learned } = {}) {
  const p = platform || process.platform
  const found = []

  // 1) 终端：判据是 terminalArgs 认不认识（不是 shellExecArgs）
  const termPool = []
  if (p === 'win32') {
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
    termPool.push({ label: '命令提示符', cmd: root + '\\System32\\cmd.exe', args: [], source: 'builtin' })
    termPool.push({
      label: 'Windows PowerShell',
      cmd: root + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      args: [],
      source: 'builtin',
    })
    termPool.push(...wellKnownTerminals({ platform: p }))
  } else if (p === 'darwin') {
    // macOS 的终端要用 `open -a <AppName>` 启动，cmd 是 open 本身 ——
    // isTerminal('open') 必然 false，所以每一条都显式标了 terminal。
    //
    // 这里以前是写死 Terminal + iTerm 两条，**不做存在性校验**：没装 iTerm 的
    // 机器上会列出一条点了报错的选项，装了 iTerm2 的机器上又认不出来
    // （老 cask 叫 iTerm.app，新的是 iTerm2.app）。现在统一走
    // wellKnownTerminals，它按 /Applications 里真实存在的 .app 出表。
    termPool.push(...wellKnownTerminals({ platform: p }))
  } else {
    // Linux 同理：各发行版终端名字不同，统一由 wellKnownTerminals 按 PATH 出表，
    // 而不是在这里写死四个名字（写死的那几个在 Fedora/Arch 上可能一个都没有）。
    termPool.push(...wellKnownTerminals({ platform: p }))
  }
  for (const a of listKnownApps(p)) termPool.push(a)
  for (const a of listMacApps()) termPool.push(a)

  for (const a of termPool) {
    // 判据是「这个 cmd 是不是终端」：显式标了 terminal 的（open/x-terminal-emulator）
    // 直接信它，其余靠 isTerminal 认。两个都不认就跳过 —— 列表里多一条点不动的
    // 选项，比少一条更糟。
    if (!a.terminal && !isTerminal(a.cmd)) continue
    found.push({ ...a, source: a.source === 'builtin' ? 'terminal' : a.source })
  }

  // 2) 编辑器 / IDE / 文件管理器：这些是「路径当参数」那一类
  if (p === 'win32') {
    for (const a of listKnownApps(p)) {
      // 只拿**文件名**去匹配，不拿全路径。
      // 真 bug（2026-12-09 实测）：拿全路径匹配时 `/files/i` 命中了
      // `C:\Program Files (x86)\...` 里的 "Files" —— 于是 App Paths 里
      // 27 个程序（360浏览器、网易云音乐、VLC…）全被当成「能开目录」灌进候选。
      // 表现为列表又长又假。改成 basename 后只剩真正相关的几个。
      // 用 baseNameLoose 而不是 path.basename：后者按宿主平台切，跨平台会错。
      const base = baseNameLoose(a.cmd).replace(/\.exe$/i, '')
      if (EDITOR_RE.test(base)) found.push({ ...a, source: a.source || 'editor' })
    }
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
    found.push({ label: '资源管理器', cmd: root + '\\explorer.exe', args: [], source: 'builtin' })
  } else if (p !== 'darwin') {
    for (const a of listKnownApps(p)) found.push(a)
  }

  let all = null
  if (learned && typeof learned === 'object') {
    const flat = []
    for (const k of Object.keys(learned)) {
      if (!Array.isArray(learned[k])) continue
      for (const m of learned[k]) flat.push(m)
    }
    if (flat.length) all = { folder: flat }
  }
  return mergeLearned(rankCandidates(found, 'folder', 60), all, 'folder')
}

export function shellCandidates({ platform, learned } = {}) {
  const p = platform || process.platform
  const found = []
  // 终端（不是 shell 的那种）单独收集：它们的判据是 terminalArgs，不是 shellExecArgs。
  // 为什么要收进来（用户原话 m41929：「也需要可以选择其他程序」）：
  // 命令候选以前只列「能直接吃 -Command 的 shell」，于是想「在 Windows Terminal /
  // iTerm 里跑这条命令」的人在清单里根本找不到它 —— 而他明明在目录候选里见过这些
  // 终端，看起来就像「选项时有时无」。现在终端也进来并标 terminal:true，
  // 由 buildCommandPlan 组「终端 → shell → 脚本」三层（见 shellInvocationFor）。
  const terms = []

  if (p === 'win32') {
    // 用环境变量拼，不写死盘符：Windows 装在 D:\Windows 的机器不少
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
    // 默认解释器优先取 %ComSpec%（系统自己声明的那个），它可能指向别处；
    // 取不到才退回 System32\cmd.exe。列表里排第一 = 默认那个。
    const comspec = String(process.env.ComSpec || '').trim()
    const cmdExe = comspec && /cmd\.exe$/i.test(comspec) ? comspec : root + '\\System32\\cmd.exe'
    found.push({ label: '命令提示符', cmd: cmdExe, args: [], source: 'builtin' })
    if (cmdExe.toLowerCase() !== (root + '\\System32\\cmd.exe').toLowerCase()) {
      // %ComSpec% 指向别处时，标准位置那条也留着（两条都能用，去重交给 normalize）
      found.push({ label: '命令提示符', cmd: root + '\\System32\\cmd.exe', args: [], source: 'builtin' })
    }
    found.push({
      label: 'Windows PowerShell',
      cmd: root + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      args: [],
      source: 'builtin',
    })
  } else {
    // 默认 shell 必须问系统，不能写死 /bin/sh。
    //
    // 用户原话（m41929）：「看系统默认,或者系统没有默认的,你也要设置个电脑有的
    // 工具啥的」。`$SHELL` 就是系统给当前用户设定的登录 shell —— mac 上默认是
    // /bin/zsh、老机器可能是 /bin/bash、有人手动改成 /usr/local/bin/fish 或
    // /opt/homebrew/bin/bash。写死一个列表不只是「顺序不对」，而是可能整条
    // 路径都不存在（Arch 上没 /bin/zsh，NixOS 上连 /bin/bash 都没有）。
    //
    // 校验：只在推导真宿主平台时查 fs.existsSync（与 wellKnownTerminals 同一语义），
    // 跨平台推导（比如在 Windows 上验 darwin 行为）时放行。
    const real = process.platform === p
    const alive = (s) => (!real ? true : fs.existsSync(s))
    const seen = new Set()
    const push = (shell) => {
      const s = String(shell || '').trim()
      if (!s || seen.has(s)) return
      seen.add(s)
      if (!alive(s)) return
      found.push({ label: prettyLabel(s), cmd: s, args: [], source: 'builtin' })
    }
    // 1) 系统声明的默认 shell，排第一
    push(process.env.SHELL)
    // 2) 各平台常见位置。mac 上排 zsh 前（Catalina 起默认），Linux 上 bash 前。
    const common =
      p === 'darwin'
        ? ['/bin/zsh', '/bin/bash', '/opt/homebrew/bin/bash', '/usr/local/bin/bash', '/opt/homebrew/bin/fish', '/usr/local/bin/fish', '/bin/sh']
        : ['/bin/bash', '/usr/bin/bash', '/bin/zsh', '/usr/bin/zsh', '/usr/bin/fish', '/bin/fish', '/bin/sh']
    for (const s of common) push(s)
    // 3) 一个都没有（极端裁切环境）：至少给 /bin/sh 兜底，免得候选列表空着
    if (!found.length) {
      found.push({ label: prettyLabel('/bin/sh'), cmd: '/bin/sh', args: [], source: 'builtin' })
    }
  }

  // App Paths / 已安装应用里其他 shell（pwsh 7、Git Bash 之类）
  for (const a of listKnownApps(p)) found.push(a)
  for (const a of listMacApps()) found.push(a)

  const shells = found.filter((a) => shellExecArgs(a.cmd))

  // 终端排后面：它们是「换一个窗口跑」，不是「换一种语法跑」。
  // shell 排前面是因为多数人只想换语法（cmd ↔ PowerShell ↔ bash），
  // 默认项（列表第一个）必须仍然是系统那个 shell。
  for (const t of wellKnownTerminals({ platform: p })) terms.push(t)

  let all = null
  if (learned && typeof learned === 'object') {
    const flat = []
    for (const k of Object.keys(learned)) {
      if (!Array.isArray(learned[k])) continue
      for (const m of learned[k]) flat.push(m)
    }
    if (flat.length) all = { cmd: flat }
  }
  // mergeLearned 会把用户挑过的排前面（那是「我知道我要用哪个」的强信号），
  // 所以终端的排后只在「没挑过」时成立 —— 这正是想要的。
  const merged = mergeLearned(rankCandidates(shells, 'cmd', 30), all, 'cmd')
  const extra = terms
    .filter((t) => t && t.cmd)
    .map((t) => ({
      label: t.label,
      cmd: t.cmd,
      args: (t.args || []).slice(),
      source: 'terminal',
      terminal: true,
    }))
  // 去重：同一个 cmd 已经在 shell 清单里出现过（cmd.exe 就是典型 —— 它既是
  // shell 又能当终端），那就不要再列一条。判据是 cmd 全串，不是 label。
  const seen = new Set(merged.map((m) => String(m.cmd || '').toLowerCase()))
  for (const t of extra) {
    if (seen.has(String(t.cmd).toLowerCase())) continue
    seen.add(String(t.cmd).toLowerCase())
    merged.push(t)
  }
  return merged
}
