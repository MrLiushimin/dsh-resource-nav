/**
 * 浏览器书签的两条路：
 *
 *   A. 直读浏览器自己的 `Bookmarks` 文件（Chrome / Edge / Brave 都是明文 JSON）
 *   B. 导出成 Netscape Bookmark HTML，交给浏览器自己的「导入书签」去读
 *
 * 为什么直读值得单独做一块：走 HTML 那条路，用户得先「回浏览器里找到导出菜单 →
 * 选个位置存文件 → 再切回面板 → 再选一次文件」，一个日常动作被拆成三次跨窗口。
 * 直读把它压成「点一下、选哪个 profile」。实测本机 Chrome Default 就有 404 条网址，
 * 这种体量下「每次同步都去导一遍 HTML」是不会有人做的。
 *
 * 一条硬规矩：**只读，绝不写回 `Bookmarks`**。
 * 那文件里带 `checksum` 字段，浏览器运行时还会整份重写它。替它维护内部格式，
 * 等于往别人的数据库里写私有字段，一次算错就是书签全没。所以「导回浏览器」
 * 永远走 HTML —— 让浏览器自己的导入功能去写它自己的文件。
 *
 * 另一条：**不猜路径**。只在 Windows / macOS / Linux 各自的已知 User Data 位置找，
 * 找不到就老实说「这台机器上没找到」，而不是全盘搜 —— 搜出来的 profile 目录
 * 可能是旧备份、可能是别的软件冒充的，导入进去全是重复。
 */

import { isImportableUrl } from './bookmarks.js'
import { makeT } from './i18n.js'

/**
 * 各家浏览器的 User Data 根目录（相对用户主目录）。
 *
 * 同一家可能装了好几份（Chrome 稳定版 / Beta / Canary 是三个完全独立的 profile 集合），
 * 所以每个浏览器给的是一组目录，逐个找。
 *
 * 只列 Chromium 系的：它们的书签是同一套明文 JSON，一份解析器全吃。
 * Firefox 用的是 `places.sqlite`（要读 SQLite），不吃这套 —— 它仍然走 HTML 导入。
 */
export const BROWSER_SOURCES = [
  {
    id: 'chrome',
    label: 'Google Chrome',
    dirs: {
      win32: [
        'AppData/Local/Google/Chrome/User Data',
        'AppData/Local/Google/Chrome Beta/User Data',
        'AppData/Local/Google/Chrome SxS/User Data',
      ],
      darwin: ['Library/Application Support/Google/Chrome'],
      linux: ['.config/google-chrome', '.config/google-chrome-beta'],
    },
  },
  {
    id: 'edge',
    label: 'Microsoft Edge',
    dirs: {
      win32: ['AppData/Local/Microsoft/Edge/User Data'],
      darwin: ['Library/Application Support/Microsoft Edge'],
      linux: ['.config/microsoft-edge'],
    },
  },
  {
    id: 'brave',
    label: 'Brave',
    dirs: {
      win32: ['AppData/Local/BraveSoftware/Brave-Browser/User Data'],
      darwin: ['Library/Application Support/BraveSoftware/Brave-Browser'],
      linux: ['.config/BraveSoftware/Brave-Browser'],
    },
  },
  {
    id: 'vivaldi',
    label: 'Vivaldi',
    dirs: {
      win32: ['AppData/Local/Vivaldi/User Data'],
      darwin: ['Library/Application Support/Vivaldi'],
      linux: ['.config/vivaldi'],
    },
  },
  {
    id: 'chromium',
    label: 'Chromium',
    dirs: {
      win32: ['AppData/Local/Chromium/User Data'],
      darwin: ['Library/Application Support/Chromium'],
      linux: ['.config/chromium'],
    },
  },
]

/** 这台机器上「理论上该在哪里找」——把相对目录按平台拼成绝对路径 */
export function sourceDirs(source, platform, home) {
  const p = String(platform || '')
  const key = p === 'win32' || p === 'darwin' || p === 'linux' ? p : 'linux'
  const list = (source && source.dirs && source.dirs[key]) || []
  return list.map((rel) => joinPath(home, rel))
}

function joinPath(a, b) {
  const left = String(a == null ? '' : a).replace(/[\\/]+$/, '')
  const right = String(b == null ? '' : b)
  if (!left) return right
  return left + (left.indexOf('\\') >= 0 ? '\\' : '/') + right
}

/** 去掉 BOM 再 JSON.parse —— Chrome 的 Bookmarks 偶尔带 BOM，直接 parse 会炸 */
export function parseBookmarksJsonText(text) {
  const raw = String(text == null ? '' : text).replace(/^\uFEFF/, '')
  if (!raw.trim()) return { ok: false, error: 'empty' }
  try {
    const j = JSON.parse(raw)
    if (!j || typeof j !== 'object' || !j.roots || typeof j.roots !== 'object') {
      return { ok: false, error: 'shape' }
    }
    return { ok: true, json: j }
  } catch (e) {
    return { ok: false, error: 'json' }
  }
}

/**
 * 把 Chrome 系的书签 JSON 转成和 `parseBookmarksHtml` 一模一样的形状。
 *
 * 之所以要同构：`bookmarksToDoc` 已经在用了，两条入口（HTML / 直读）
 * 共用同一套「转成导入文档 → 预览 → 逐条决定冲突」的路，功能不用写两遍。
 *
 * @returns {{ folders: Array<{path: string[], name: string, parentPath: string[]}>,
 *             bookmarks: Array<{title: string, url: string, folderPath: string[], addDate?: string}>,
 *             roots: Array<{key: string, name: string, urls: number, folders: number}>,
 *             skipped: number, total: number }}
 */
export function bookmarksJsonToTree(json) {
  const folders = []
  const bookmarks = []
  const roots = []
  let skipped = 0
  let total = 0

  const src = json && typeof json === 'object' ? json : {}
  const rootMap = src.roots && typeof src.roots === 'object' ? src.roots : {}

  // 先数一遍 root 的规模：一个是给界面显示「书签栏 404 条 / 其他书签 空」，
  // 另一个是决定空 root 要不要建分组 —— 用户看到左栏凭空多出一个空「移动设备书签」
  // 会以为是插件乱建东西。
  const measure = (node) => {
    let urls = 0
    let dirs = 0
    const walk = (n, depth) => {
      if (!n || typeof n !== 'object' || depth > 200) return
      if (n.type === 'url') {
        urls += 1
        return
      }
      if (depth > 0) dirs += 1
      for (const c of Array.isArray(n.children) ? n.children : []) walk(c, depth + 1)
    }
    walk(node, 0)
    return { urls, dirs }
  }

  for (const key of Object.keys(rootMap)) {
    const node = rootMap[key]
    if (!node || typeof node !== 'object') continue
    const size = measure(node)
    const name = String(node.name == null ? '' : node.name).trim() || key
    roots.push({ key, name, urls: size.urls, folders: size.dirs })
    // 空 root 不建（见上），但留在 roots 里让界面能说「这里本来就是空的」
    if (size.urls === 0 && size.dirs === 0) continue

    const walk = (n, path, depth) => {
      if (!n || typeof n !== 'object' || depth > 200) return
      const rawName = String(n.name == null ? '' : n.name)
      if (n.type === 'url') {
        total += 1
        const url = String(n.url == null ? '' : n.url).trim()
        if (!isImportableUrl(url)) {
          skipped += 1
          return
        }
        bookmarks.push({
          title: rawName.trim() || url,
          url,
          folderPath: path.slice(),
          // date_added 在 Chrome 里是「自 1601 年起的微秒数」，字符串形式有 1.3e16，
          // 超过 Number 的安全整数范围（9.0e15），转成数字会静默丢精度。
          // 本插件不消费这个值，原样保留字符串，将来要用也不用重新解析。
          addDate: n.date_added ? String(n.date_added) : null,
        })
        return
      }
      const segs = rawName.trim() ? path.concat(rawName.trim()) : path
      if (rawName.trim()) {
        folders.push({ name: rawName.trim(), path: segs.slice(), parentPath: path.slice() })
      }
      for (const c of Array.isArray(n.children) ? n.children : []) walk(c, segs, depth + 1)
    }

    walk(node, [], 0)
  }

  return { folders, bookmarks, roots, skipped, total }
}

/* ---------------------------------------------------------------- 导出 HTML */

const ESC = [
  [/&/g, '&amp;'],
  [/</g, '&lt;'],
  [/>/g, '&gt;'],
  [/"/g, '&quot;'],
]

/** HTML 转义。`&` 必须第一个换，否则会把后面换出来的 `&amp;` 再换一次 */
export function escHtml(text) {
  let out = String(text == null ? '' : text)
  for (const [re, to] of ESC) out = out.replace(re, to)
  return out
}

const byOrderThen = (a, b) => {
  const ao = Number.isFinite(a.order) ? a.order : 0
  const bo = Number.isFinite(b.order) ? b.order : 0
  if (ao !== bo) return ao - bo
  const ac = String(a.createdAt || '')
  const bc = String(b.createdAt || '')
  if (ac !== bc) return ac < bc ? -1 : 1
  return String(a.id || '') < String(b.id || '') ? -1 : 1
}

/**
 * 导出成 Netscape Bookmark HTML —— 这是浏览器「导入书签」吃的格式，
 * 二十多年没变过，Chrome / Edge / Brave / Firefox 全都认。
 *
 * 是有损的，而且损失要说清：
 *   · 只有 url 条目进得去。file / folder / app / text / cmd 这些类型浏览器装不下。
 *   · 标签、备注、图标、打开程序、使用次数、置顶 —— 全都不进。
 *   · 层级保留。所以「导出去给浏览器用」丢的主要是「你亲手整理的那些附加信息」，
 *     这正是这个插件最值钱的部分，也正因如此它只能当「逃生出口」，不能当备份。
 *
 * @param {{nodes: any[], items: any[]}} state
 * @param {{nodeIds?: string[]|null, rootName?: string}} [opt]
 * @returns {{ html: string, counts: { folders: number, bookmarks: number, skipped: number } }}
 */
export function buildBookmarksHtml(state, opt = {}) {
  const nodes = Array.isArray(state && state.nodes) ? state.nodes : []
  const items = Array.isArray(state && state.items) ? state.items : []
  // 处理语言：这两个字会**写进用户导出的文件**（`<H1>书签</H1>` 与开头注释），
  // 拿中文塞进一个英文用户要交给英文浏览器读的文件里，看着像乱码。
  // 走 opt.lang 而不是去读存档：导出这一路手里只有 state，多传一个可选参数最省事。
  const tr = makeT(opt && opt.lang === 'en' ? 'en' : 'zh')
  const fallbackRoot = tr('书签')
  const rootName = String((opt && opt.rootName) || fallbackRoot).trim() || fallbackRoot

  // 勾了分组就只出那一块，和 buildExportDoc 一个口径：**自动带上整棵子树**。
  // 勾父分组的意思是「这底下全要」；只导它自己那一层，用户会以为子分组丢了。
  const picked = Array.isArray(opt && opt.nodeIds) ? opt.nodeIds.map(String) : null
  let allow = null // null = 不筛选
  if (picked) {
    allow = new Set(picked)
    const kids = new Map()
    for (const n of nodes) {
      const p = n.parentId == null ? 'ROOT' : String(n.parentId)
      if (!kids.has(p)) kids.set(p, [])
      kids.get(p).push(String(n.id))
    }
    const stack = picked.slice()
    let guard = 0
    while (stack.length && guard < 20000) {
      guard += 1
      const id = stack.pop()
      for (const c of kids.get(id) || []) {
        if (allow.has(c)) continue
        allow.add(c)
        stack.push(c)
      }
    }
  }

  // 只导「看得见的 url」：target 为空的条目浏览器会当成坏链接跳过，
  // 与其让它到那边才消失，不如在这里就计数说明。
  let skipped = 0
  const urlItems = []
  for (const it of items) {
    if (!it || it.type !== 'url') {
      skipped += 1
      continue
    }
    if (!isImportableUrl(String(it.target || ''))) {
      skipped += 1
      continue
    }
    // 勾了分组时，不属于那块（含子树）的条目一条都不进
    if (allow && !(it.nodeId != null && allow.has(String(it.nodeId)))) continue
    urlItems.push(it)
  }

  const kidsOf = new Map() // parentKey → node[]
  const itemsOf = new Map() // parentKey → item[]
  for (const n of nodes) {
    if (allow && !allow.has(String(n.id))) continue
    // 父分组没被勾中时自己升到最外层（和导出 JSON 的 parentId 归 ROOT 同一个理由：
    // 留在树中间会挂着一条永远走不到的路）
    const raw = n.parentId == null ? 'ROOT' : String(n.parentId)
    const p = allow && !allow.has(raw) ? 'ROOT' : raw
    if (!kidsOf.has(p)) kidsOf.set(p, [])
    kidsOf.get(p).push(n)
  }
  for (const it of urlItems) {
    const p = it.nodeId == null ? 'ROOT' : String(it.nodeId)
    if (!itemsOf.has(p)) itemsOf.set(p, [])
    itemsOf.get(p).push(it)
  }
  for (const list of kidsOf.values()) list.sort(byOrderThen)
  for (const list of itemsOf.values()) list.sort(byOrderThen)

  const lines = [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<!-- ' + tr('由 dsh-resource-nav 导出。这个格式浏览器认，但不是备份：标签/备注/打开程序都不在里面') + ' -->',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>' + escHtml(rootName) + '</TITLE>',
    '<H1>' + escHtml(rootName) + '</H1>',
    '<DL><p>',
  ]

  let folderCount = 0
  const seen = new Set()
  const emit = (parentKey, indent, depth) => {
    if (depth > 200) return
    // 文件夹和条目在浏览器里是混排的，各自有 order。这里也按 order 混着输出，
    // 否则导出去再导回来会发现组内顺序跟原来不一样。
    const mixed = []
    for (const n of kidsOf.get(parentKey) || []) mixed.push({ kind: 'n', at: n })
    for (const it of itemsOf.get(parentKey) || []) {
      // 目录不在这一层（勾选范围过滤掉了父分组）时，条目挂上来这里也不该漏
      mixed.push({ kind: 'i', at: it })
    }
    mixed.sort((a, b) => byOrderThen(a.at, b.at))

    for (const m of mixed) {
      if (m.kind === 'n') {
        const n = m.at
        if (seen.has(String(n.id))) continue
        seen.add(String(n.id))
        folderCount += 1
        lines.push(indent + '<DT><H3>' + escHtml(n.name) + '</H3>')
        lines.push(indent + '<DL><p>')
        emit(String(n.id), indent + '    ', depth + 1)
        lines.push(indent + '</DL><p>')
      } else {
        const it = m.at
        lines.push(
          indent +
            '<DT><A HREF="' +
            escHtml(it.target) +
            '">' +
            escHtml(String(it.title || '').trim() || String(it.target)) +
            '</A>',
        )
      }
    }
  }

  emit('ROOT', '    ', 0)
  lines.push('</DL><p>', '')

  return {
    html: lines.join('\n'),
    counts: { folders: folderCount, bookmarks: urlItems.length, skipped },
  }
}
