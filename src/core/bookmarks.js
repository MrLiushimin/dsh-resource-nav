/**
 * 浏览器书签（Netscape Bookmark File）解析 —— 纯函数。
 *
 * 为什么不用 DOM 解析：这一层要能在 node 里跑测试、也要能被打进 host 侧单文件
 * 产物（没有 document）。书签文件的格式极其古老且稳定：
 *
 *   <DT><H3>文件夹名</H3>
 *   <DL><p>
 *       <DT><A HREF="https://...">标题</A>
 *       <DT><H3>子文件夹</H3>
 *       <DL><p> ... </DL><p>
 *   </DL><p>
 *
 * 所以用「扫标签 + 维护一个文件夹栈」的写法就够了，比上解析器省事也更抗脏数据
 * （真实文件里有大量没闭合的标签，浏览器自己也容忍）。
 *
 * 关键取舍：
 *   - 只认 http/https/file/ftp 就够了吗？不够 —— 还有人存 `javascript:`、
 *     `chrome://`、`place:` 这类。这些导进来点一下必然失败，所以**只收 http(s)/file**，
 *     其余计数后丢弃，并在结果里说明，而不是默默塞进库里让用户以为导入成功了。
 *   - 文件夹层级原样保留。Chrome 的「书签栏」「其他书签」是两个根目录，
 *     保留它们反而有助于用户认出「这是我浏览器里的结构」。
 */

const ENTITY = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
}

export function decodeEntities(input) {
  return String(input == null ? '' : input).replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (m) => ENTITY[m] || m)
}

/** 只保留真的能打开的协议；其余返回 false（javascript:、chrome://、place: 都不行） */
export function isImportableUrl(url) {
  const v = String(url || '').trim()
  if (!v) return false
  if (!/^[a-z][a-z0-9+.-]*:/i.test(v)) return false
  return /^(https?|file|ftp):/i.test(v)
}

/**
 * @param {string} html 书签文件全文
 * @returns {{
 *   folders: Array<{path: string[], name: string, parentPath: string[]}>,
 *   bookmarks: Array<{title: string, url: string, folderPath: string[], addDate?: string}>,
 *   skipped: number,
 *   total: number,
 * }}
 */
export function parseBookmarksHtml(html) {
  const text = String(html == null ? '' : html)
  const folders = []
  const bookmarks = []
  let skipped = 0
  let total = 0

  // 文件夹栈：每一层是 { name, path }
  const stack = []
  const pathOf = () => stack.map((f) => f.name)

  const recordFolder = (name) => {
    const trimmed = String(name || '').trim() || '未命名文件夹'
    const parentPath = pathOf()
    stack.push({ name: trimmed })
    folders.push({ name: trimmed, path: pathOf(), parentPath })
  }

  // 用一个正则一次扫过所有「开标签」，按出现顺序处理：
  // H3 开始一个新文件夹（但真正生效是在随后的 DL 里），DL 表示进一层，/DL 表示出一层。
  const tagRe = /<(\/?)(h3|dl|a)\b([^>]*)>/gi
  let pendingFolder = null
  let m
  while ((m = tagRe.exec(text)) !== null) {
    const closing = m[1] === '/'
    const tag = m[2].toLowerCase()
    const attrs = m[3] || ''

    if (tag === 'h3') {
      if (closing) continue
      // H3 的内容要到 </H3> 才知道，先记下位置
      const end = text.toLowerCase().indexOf('</h3>', tagRe.lastIndex)
      const inner = end > 0 ? text.slice(tagRe.lastIndex, end) : ''
      pendingFolder = decodeEntities(inner.replace(/<[^>]*>/g, '')).trim() || '未命名文件夹'
      if (end > 0) tagRe.lastIndex = end + 5
      continue
    }

    if (tag === 'dl') {
      if (closing) {
        if (stack.length) stack.pop()
        continue
      }
      // <DL> 紧跟在 <H3> 后面才有意义；否则是个匿名的容器，不建文件夹
      if (pendingFolder) {
        recordFolder(pendingFolder)
        pendingFolder = null
      }
      continue
    }

    if (tag === 'a') {
      if (closing) continue
      const hrefMatch = /href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
      const rawHref = hrefMatch ? (hrefMatch[2] ?? hrefMatch[3] ?? hrefMatch[4] ?? '') : ''
      const end = text.toLowerCase().indexOf('</a>', tagRe.lastIndex)
      const inner = end > 0 ? text.slice(tagRe.lastIndex, end) : ''
      const title = decodeEntities(inner.replace(/<[^>]*>/g, '')).trim()
      if (end > 0) tagRe.lastIndex = end + 3
      const addMatch = /add_date\s*=\s*"(\d+)"/i.exec(attrs)
      total += 1
      const url = decodeEntities(rawHref).trim()
      if (!isImportableUrl(url)) {
        skipped += 1
        continue
      }
      bookmarks.push({
        title: title || url,
        url,
        folderPath: pathOf(),
        addDate: addMatch ? Number(addMatch[1]) : null,
      })
    }
  }

  return { folders, bookmarks, skipped, total }
}

/**
 * 把解析结果转成一份「导入文档」（和导出文件同构），这样导入走同一条路：
 * 预览、逐条决策、同名分组合并，全都免费复用。
 *
 * @param {ReturnType<typeof parseBookmarksHtml>} parsed
 * @param {{ prefix?: string, keepRootFolders?: boolean }} [opt]
 */
export function bookmarksToDoc(parsed, opt = {}) {
  const prefix = String(opt.prefix || '').trim()
  const keepRoot = opt.keepRootFolders !== false
  // 顶层可以套一层「Chrome 书签」这样的容器，方便日后整个删掉
  const root = prefix ? { id: null, name: prefix } : null

  const nodes = []
  const items = []
  const idOfPath = new Map() // '书签栏\u0000常用' → nodeId
  const orderAt = new Map() // 父 key → 下一个 order

  const nextOrder = (parentId) => {
    const k = parentId == null ? 'ROOT' : parentId
    const o = orderAt.get(k) || 0
    orderAt.set(k, o + 1)
    return o
  }

  const makeFolder = (name, parentId) => {
    const id = `bmn_${nodes.length}`
    nodes.push({ id, name, parentId, order: nextOrder(parentId), icon: '', note: '' })
    return id
  }

  let prefixId = null
  if (root) prefixId = makeFolder(root.name, null)

  const rootNodeId = () => prefixId

  /**
   * 按路径段逐层建（或复用）。返回最深那一层分组的 id。
   * 复用是必须的：书签文件里同一层文件夹会在每条书签前重复出现，
   * 不复用就会建出几十个同名「常用」。
   */
  const ensurePath = (segments) => {
    let parentId = rootNodeId()
    let key = ''
    for (const seg of segments) {
      key = key ? `${key}\u0000${seg}` : seg
      const k = `${parentId == null ? 'ROOT' : parentId}\u0000${seg}`
      if (idOfPath.has(k)) {
        parentId = idOfPath.get(k)
        continue
      }
      parentId = makeFolder(seg, parentId)
      idOfPath.set(k, parentId)
      void key
    }
    return parentId
  }

  // 文件夹存在但一条书签都没有时也要建出来（空文件夹也是有意义的组织）
  for (const f of parsed.folders) {
    const path = keepRoot ? f.path : f.path.slice(1)
    if (!path.length) continue
    ensurePath(path)
  }

  for (const b of parsed.bookmarks) {
    const path = keepRoot ? b.folderPath : b.folderPath.slice(1)
    const nodeId = path.length ? ensurePath(path) : rootNodeId()
    items.push({
      id: `bmi_${items.length}`,
      type: 'url',
      title: b.title,
      target: b.url,
      nodeId,
      tags: [],
      note: '',
      icon: '',
      pinned: false,
      openers: [],
      openerIndex: null,
    })
  }

  return {
    kind: 'resource-nav-bookmarks',
    scope: 'partial',
    exportedAt: new Date().toISOString(),
    prefix,
    nodes,
    items,
  }
}

/**
 * 把几份「同构的」书签文档拼成一份。
 *
 * 为什么要它：一次点好几个浏览器 profile 导进来时，每份文档里的 id 都是从
 * `bmn_0` / `bmi_0` 开始编的 —— 直接把 nodes/items 数组接起来，第二份的分组
 * 全成了「父分组不存在」，items 全掉到根上（normalizeState 会默默收拾，不报错，
 * 但层级没了）。所以每份文档的 id 先加自己的前缀再拼。
 *
 * 分组树天生是「父在子前」的平铺数组，不需要拓扑排序；只有 parentId 与
 * items 的 nodeId 需要跟着改号。
 */
export function mergeDocs(docs) {
  const nodes = []
  const items = []
  const listed = Array.isArray(docs) ? docs : []
  for (let d = 0; d < listed.length; d += 1) {
    const doc = listed[d] || {}
    const tag = `d${d}_`
    const map = new Map()
    for (const n of Array.isArray(doc.nodes) ? doc.nodes : []) {
      const id = `${tag}${n.id}`
      map.set(String(n.id), id)
      nodes.push({
        ...n,
        id,
        parentId: n.parentId == null ? null : map.has(String(n.parentId)) ? map.get(String(n.parentId)) : null,
      })
    }
    for (const it of Array.isArray(doc.items) ? doc.items : []) {
      items.push({
        ...it,
        id: `${tag}${it.id}`,
        nodeId: it.nodeId == null ? null : map.has(String(it.nodeId)) ? map.get(String(it.nodeId)) : null,
      })
    }
  }
  const first = listed.find((x) => x && typeof x === 'object') || {}
  return {
    ...first,
    scope: listed.length > 1 ? 'partial' : first.scope || 'partial',
    nodes,
    items,
  }
}
