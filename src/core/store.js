/**
 * 状态模型 —— 纯函数。读写磁盘的部分在 host.js。
 *
 * 为什么把 schema 校验放这里：导入别人的备份是这套东西最容易炸的入口，
 * 而炸了以后用户的真实数据就没了。所以校验 + 修复全部是纯函数，
 * 单测里给一堆畸形输入（null、字符串、id 重复、父子成环、tags 是字符串）
 * 都能断言「要么修好、要么明确拒绝，绝不静默丢数据」。
 */

import { normalizeNodes, nextOrder, ROOT } from './tree.js'
import { ITEM_TYPES } from './query.js'
import { presetNodes } from './presets.js'

export const SCHEMA_VERSION = 1

/**
 * 空库的「最后修改时间」—— 固定成一个不可能有真实含义的时刻。
 *
 * 为什么不写 `new Date().toISOString()`：emptyState 之后到处都在拿它比
 * 「这份东西有没有变过」，而一个每次调用都不同的值会让
 * `assert.deepEqual(emptyState(), emptyState())` 这种最基本的纯函数性质失效 ——
 * 测试里第一件事就是把两份 emptyState 摆平，摆不平的纯函数不算纯函数。
 */
export const EPOCH = new Date(0).toISOString()

export function emptyState() {
  return {
    schemaVersion: SCHEMA_VERSION,
    // 新建的库自带七个一级分组（见 presets.js）。
    //
    // 为什么不是空的：空库打开是一张白纸 + 一句「还没有分组」，用户第一眼
    // 看到的是「这东西要我自己搭」。默认分组给的是「这张表该长什么样」的样例，
    // 之后和普通分组完全一样 —— 能改名、能删掉。
    //
    // 只在 emptyState 里给，normalizeState 里**不补**：用户要是把这七个删光了，
    // 说明他就想要空的；每次读盘又长回来会让人以为删不掉。
    nodes: presetNodes('zh', EPOCH),
    items: [],
    settings: {
      view: 'board', // board | list
      // 排序：order = 自己拖出来的顺序（默认）；recent = 最近打开过的在上面。
      // 存进存档的理由和 view 一样 —— 用户选了「最近」是想一直这么看，
      // 重开面板又跳回手动顺序会让人以为按钮没生效。
      sort: 'order', // order | recent
      theme: 'auto', // auto | light | dark
      defaultNodeId: ROOT,
      // 左栏最后停在哪个分组。
      //
      // 为什么需要它：面板是嵌在 DSH 主界面里的一个槽位，用户切去别的页面
      // 再切回来，组件是原地重建的（不是浏览器刷新），state 全丢。不存的话
      // 每次回来都跳回「全部资源」—— 层级一深就得重新点一遍。
      // 三种取值：'*' 全部资源 / '__root__' 未分组 / 具体分组 id。
      lastNode: '*',
      // 右侧看板的滚动位置。
      //
      // 为什么连滚到哪儿都要记：这个面板的用途是「一览式资源导航」，
      // 常用分组动辄滚到第二三屏。切去别的页面再回来，组件原地重建、
      // 滚动条归零，得重新往下找 —— 一天要做十几次，比多看两眼烦得多。
      // 只记两个数（左栏树、右侧内容区），不记每条资源的展开状态。
      scroll: { main: 0, tree: 0 },
      // 退出时开着什么：编辑框 / 分组编辑框 / 全文查看器。
      //
      // 形状：{ kind: 'item'|'node'|'view', itemId?, nodeId?, parentId? }
      // 只记 id 不记整份内容 —— 恢复时按 id 去当前库里找，找得到才开。
      // 找得到才开这一条很重要：存档里的条目可能已经被删了，
      // 硬把一份旧的抄回来，用户保存时会得到一个孤魂条目。
      openPanel: null,
      // 曾经有一个 confirmOpen（「每次打开都先问一句」）。
      // 用户用了一句更清楚的规则把它取代了（m28759）：
      // 「不是每次选了程序都要提示设置为默认程序，只有编辑/新增的时候可以选默认程序，
      //   我选择程序只是这一次需要用这个程序打开」。
      // 于是「问不问」不再是一个可配置项，而是由**入口**决定：
      // 编辑器里挑程序 → 问「设为默认？」；右键挑程序 → 只用这一次，不问。
      // 这里不再保留字段：留着就会有人以为它还管用，而界面已经没有开关了。
      // 复制带图正文时，剪贴板里放不放图片字节。
      //
      // 两个取值各有各的代价，而且是互斥的 —— 这不是我们能自己决定的事，
      // 是各家客户端自己的规矩（都实测过）：
      //
      // - 'rich'（默认）：只给 `text/html` + `text/plain`。
      //   微信 / Word / 浏览器 / 飞书都正常，文字和图一起贴进去；
      //   **钉钉会把 html 里的 data: 图剥掉，只留文字。**
      // - 'both'：再塞一格 `image/png`，而且是**把整段文字和所有图合成的一张长图**。
      //   钉钉这时会弹「选择粘贴的形式 / 保留文字 / 转为图片」：
      //   选「转为图片」= 完整内容（含所有图）都进去了，只是变成图片；
      //   微信会只贴那张长图（也是完整的）。
      // - 'shot'：**只**给那张长图，不给文字。
      //   于是没有选择框，钉钉/微信/任何收图的地方都是「一次贴全」——
      //   代价是文字不可编辑、不可搜索。
      //
      // 三个选项没有一个是「所有客户端都完美」：钉钉不认 data: URI、微信在有
      // png + 文字时死认 png。这是客户端自己的规矩，插件这边只能选边站，
      // 所以做成设置项，让用户按自己当天主要在哪儿粘贴来切。
      //
      // 默认给 'both'：它同时满足两头 ——
      //   微信/Word/飞书：拿到的是 html，图文一起、文字还能编辑；
      //   钉钉：自己弹「转为图片 / 转为文字」，选哪个就贴哪个，不丢内容。
      // 代价是钉钉那边多一次点击。曾经默认过 'shot'（谁都不弹框、一次贴全），
      // 但那样微信里也只得到一张长图、文字不能改，用户明确说不要。
      // rich | both | shot
      //
      // 缺省 rich，不是 both：微信一旦在剪贴板里看到 image/png，就只贴那张图、
      // 把文字全丢掉（用户实测原话「复制到微信中只有图片」）。而微信是这类
      // 粘贴最常去的地方，所以默认必须让微信是对的。
      // 钉钉要图文一起时不必改这里 —— 文本条目右键有「🖼 复制成整段图」，
      // 那一下只放 png，钉钉不会弹选择框，直接贴全。
      clipMode: 'rich',
      // 面板语言：'auto' 跟着 DSH 走，'zh' / 'en' 是自己钉死的。
      //
      // 为什么默认是 auto 而不是 zh：这插件装在 DSH 里，用户很可能已经把
      // DSH 自己切成了 English。资源导航是同一块屏幕上的一个面板，
      // 它只有一半是英文、会显得像个没做完的东西。
      lang: 'auto',
      // 哪些分组被折叠了（id -> true）。这是界面偏好，但必须跟着存档走：
      // 一重开面板整棵树全部展开，层级一深就得重新折一遍，很难用。
      collapsed: {},
      // 用户自己挑过的打开程序 / 图标，按类型记着，下次直接进候选。
      //
      // 为什么放在存档里而不是单独的配置文件：它和用户的资源库是同一份
      // 「我的习惯」，备份/导入应该一起走。丢了它会让人觉得「白教了」。
      // 形状：{ openers: { [type]: [{label,cmd,args,count,lastAt}] }, icons: [{icon,count,lastAt}] }
      learned: { openers: {}, icons: [] },
    },
    updatedAt: new Date(0).toISOString(),
  }
}

function str(v, fallback = '') {
  return typeof v === 'string' ? v : fallback
}

/**
 * 文本条目的默认标题：取第一行「有实质内容」的文字，去掉图片标记。
 *
 * 富文本正文长这样：
 *   ![截图](asset:abc123.png)
 *   早上九点前把日志发我
 *
 * 直接拿 target 当标题会得到一整段（还可能以 `![` 开头）。这里跳过纯图片行、
 * 跳过空行，取到第一句有字的；一句话都没有（整段都是图）就退回「图片」。
 * 截到 40 个字符：标题在卡片上只占一行，再长也只是被 ellipsis 吃掉。
 */
export function titleFromText(text) {
  const lines = String(text || '').split(/\r?\n/)
  for (const raw of lines) {
    // 整行只是一张图（或一行里除图片没别的）时跳过
    const withoutImg = raw.replace(/!\[[^\]]*\]\(asset:[^)]*\)/gi, '').replace(/asset:[a-f0-9]{16}\.(?:png|jpg|gif|webp|bmp)/gi, '')
    const line = withoutImg.replace(/\s+/g, ' ').trim()
    if (!line) continue
    return line.length > 40 ? line.slice(0, 40) + '…' : line
  }
  return /asset:[a-f0-9]{16}\./i.test(String(text || '')) ? '图片' : ''
}

function tagsOf(v) {
  if (Array.isArray(v)) {
    return [...new Set(v.map((x) => String(x || '').trim()).filter(Boolean))]
  }
  // 从别处导入时常见 "a, b" 这种字符串，别当垃圾丢掉
  if (typeof v === 'string' && v.trim()) {
    return [...new Set(v.split(/[,，;；\s]+/).map((x) => x.trim()).filter(Boolean))]
  }
  return []
}

/** 折叠状态：只认对象里值为 true 且 id 真实存在的项 */
function collapsedOf(v, nodeIds) {
  const out = {}
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out
  for (const [k, val] of Object.entries(v)) {
    if (val && nodeIds.has(k)) out[k] = true
  }
  return out
}

// 左栏「停过的分组」的两个伪值。和客户端 ROOTKEY 必须是同一个字符串 ——
// 两边各写一份字面量是有意的：host 与 client 是两份独立产物（客户端是
// 手写 bundle、不打包），共用一个常量反而要跨文件注入，代价更大。
// 目前只有这两个，改的时候两边一起改。
export const LAST_NODE_ALL = '*'
export const LAST_NODE_ROOT = '__root__'

/**
 * 上次停住的分组。
 *
 * 不合法（分组被删了 / 存了垃圾）就回落到「全部资源」，而不是留一个
 * 左栏里谁都不高亮的选中态 —— 那看起来像面板坏了。
 */
function lastNodeOf(v, nodeIds) {
  const s = str(v)
  if (s === LAST_NODE_ALL || s === LAST_NODE_ROOT) return s
  if (s && nodeIds.has(s)) return s
  return LAST_NODE_ALL
}

/**
 * 滚动位置。
 *
 * 只收有限的非负数：存档是纯文本文件，用户手改一个 `"abc"` 塞进来，
 * 直接丢给 `scrollTop` 会变成 NaN，然后浏览器忽略赋值 —— 界面上看着
 * 「记忆失效」，其实是被脏数据卡的。
 */
function numOf(v, max) {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n < 0) return 0
  return Math.min(Math.round(n), max)
}

function scrollOf(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { main: 0, tree: 0 }
  return { main: numOf(v.main, 2_000_000), tree: numOf(v.tree, 2_000_000) }
}

/**
 * 退出时开着的面板。
 *
 * 四种 kind：
 *   item  改已有资源   —— 要 itemId，且那条还在
 *   view  看全文       —— 同上
 *   new   新建资源     —— 只记「在哪一组新建」，分组没了就退回根上新建
 *   node  分组编辑框   —— 改已有分组（nodeId）或新建子分组（parentId）
 *
 * 只记 id 不记整份内容：恢复时按 id 去当前库里找，找不到就不恢复。
 * 把一份旧内容抄回来，用户一保存就会得到一个孤魂条目。
 */
const PANEL_KINDS = ['item', 'view', 'new', 'node']

function openPanelOf(v, nodeIds, itemIds) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const kind = str(v.kind)
  if (!PANEL_KINDS.includes(kind)) return null
  if (kind === 'item' || kind === 'view') {
    const itemId = str(v.itemId)
    if (!itemId || !itemIds.has(itemId)) return null
    return { kind, itemId }
  }
  if (kind === 'new') {
    // 新建资源：分组可能已经被删了。这时仍然恢复（在根上新建），
    // 因为用户关心的是「我刚在写一条东西」，不是「在哪个组写」。
    const nodeId = str(v.nodeId)
    return { kind, nodeId: nodeId && nodeIds.has(nodeId) ? nodeId : '' }
  }
  const nodeId = str(v.nodeId)
  if (nodeId) {
    if (!nodeIds.has(nodeId)) return null
    return { kind, nodeId }
  }
  const parentId = str(v.parentId)
  if (parentId && !nodeIds.has(parentId)) return null
  return { kind, parentId: parentId || '' }
}

/**
 * 「学到的」打开程序与图标：只保留形状合法的项，并裁掉长度。
 *
 * 为什么要裁：这是长期累积的列表，一个手滑把 200 个 exe 都试一遍之后，
 * 候选列表会被淹掉。每个类型最多留 40 条、图标最多 60 条，
 * 超出就丢最早的（按 lastAt）。用户真正在用的几个一定在里面。
 */
const LEARNED_OPENERS_MAX = 40
const LEARNED_ICONS_MAX = 60

function learnedOpenersOf(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const out = {}
  for (const [type, arr] of Object.entries(v)) {
    if (!Array.isArray(arr)) continue
    const list = []
    for (const o of arr) {
      if (!o || typeof o !== 'object') continue
      const cmd = str(o.cmd).trim()
      if (!cmd) continue
      list.push({
        label: str(o.label) || cmd.split(/[\\/]/).pop() || cmd,
        cmd,
        args: Array.isArray(o.args) ? o.args.map((a) => String(a)) : [],
        count: Number.isFinite(o.count) && o.count > 0 ? Math.floor(o.count) : 1,
        lastAt: str(o.lastAt),
      })
    }
    // 按次数降序（次数相同看 lastAt），再裁到上限
    list.sort((a, b) => (b.count - a.count) || String(b.lastAt).localeCompare(String(a.lastAt)))
    if (list.length) out[String(type)] = list.slice(0, LEARNED_OPENERS_MAX)
  }
  return out
}

function learnedIconsOf(v) {
  if (!Array.isArray(v)) return []
  const seen = new Set()
  const list = []
  for (const o of v) {
    if (!o || typeof o !== 'object') continue
    const icon = str(o.icon).trim()
    // 图标就是一个字符（emoji 可能占两个 UTF-16 码元），不该是长文本。
    // 超过 8 个字符的当垃圾丢掉 —— 有的是被误贴进来的路径。
    if (!icon || icon.length > 8) continue
    if (seen.has(icon)) {
      const hit = list.find((x) => x.icon === icon)
      if (hit) hit.count += 1
      continue
    }
    seen.add(icon)
    list.push({ icon, count: Number.isFinite(o.count) && o.count > 0 ? Math.floor(o.count) : 1, lastAt: str(o.lastAt) })
  }
  list.sort((a, b) => (b.count - a.count) || String(b.lastAt).localeCompare(String(a.lastAt)))
  return list.slice(0, LEARNED_ICONS_MAX)
}

function learnedOf(v) {
  const src = v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  return {
    openers: learnedOpenersOf(src.openers),
    icons: learnedIconsOf(src.icons),
  }
}

function openersOf(v) {
  if (!Array.isArray(v)) return []
  const out = []
  for (const o of v) {
    if (!o || typeof o !== 'object') continue
    const cmd = str(o.cmd).trim()
    if (!cmd) continue
    out.push({
      label: str(o.label) || cmd.split(/[\\/]/).pop() || cmd,
      cmd,
      args: Array.isArray(o.args) ? o.args.map((a) => String(a)) : [],
      // ★ terminal 必须**存下来**，否则「选了 iTerm」活不过一次重载。
      // 判据不能只靠 cmd 名字：mac 上终端的 cmd 是 `open`（启动 .app 的唯一
      // 正路），`isTerminal('open')` 恒 false，丢掉这个标记就等于把 iTerm /
      // Terminal 重新判成「这个程序不会执行命令」（命令类型打不开的老 bug）。
      ...(o.terminal === true ? { terminal: true } : {}),
    })
  }
  return out
}

/**
 * 规范一条条目；不合法返回 null（调用方决定是丢弃还是报错）。
 *
 * 注意：**不校验路径是否存在** —— 资源导航的常见用法就是把移动硬盘、
 * 还没 clone 的仓库、别的机器上的共享目录先记下来。存在性只在前端显示
 * 一个「找不到」的小标，不阻止保存。
 */
export function normalizeItem(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null
  const target = str(raw.target).trim()
  const type = ITEM_TYPES.includes(raw.type) ? raw.type : 'url'
  if (!target && type !== 'text') return null
  return {
    id: str(raw.id).trim() || `it_${index}_${Math.random().toString(36).slice(2, 8)}`,
    type,
    // 文本条目的内容现在可以是一整段富文本（多行 + 图片引用），
    // 直接把 target 当标题会得到「一条占满半张卡片的标题」。
    // 所以文本类型退到「第一行有字的那句」，再截断。
    title: str(raw.title).trim() || (type === 'text' ? titleFromText(target) : '') || target || '未命名',
    target,
    nodeId: raw.nodeId == null ? ROOT : String(raw.nodeId),
    tags: tagsOf(raw.tags),
    note: str(raw.note),
    icon: str(raw.icon),
    openers: openersOf(raw.openers),
    // 用哪个打开：null = 系统默认；数字 = openers 的下标
    openerIndex: Number.isInteger(raw.openerIndex) && raw.openerIndex >= 0 ? raw.openerIndex : null,
    order: Number.isFinite(raw.order) ? raw.order : index,
    pinned: Boolean(raw.pinned),
    createdAt: str(raw.createdAt),
    updatedAt: str(raw.updatedAt),
    openCount: Number.isFinite(raw.openCount) ? raw.openCount : 0,
    lastOpenedAt: str(raw.lastOpenedAt),
  }
}

/**
 * 规范整份状态。**永远返回一份可用的状态**，并把修了什么写进 repaired。
 *
 * 刻意不抛错：读到一份半损坏的 state.json 时，抛错会让整个面板白屏、
 * 用户连导出备份的入口都点不到；修好再说、把说明显示在界面上更安全。
 */
export function normalizeState(raw) {
  const repaired = []
  const base = emptyState()
  if (!raw || typeof raw !== 'object') {
    if (raw !== undefined && raw !== null) repaired.push('存档不是对象，已重置为空库')
    return { state: base, repaired }
  }

  if (raw.schemaVersion !== SCHEMA_VERSION) {
    repaired.push(`存档版本 ${raw.schemaVersion ?? '(无)'} 与当前 ${SCHEMA_VERSION} 不同，已按当前结构读取`)
  }

  const { nodes, repaired: nodeFixes } = normalizeNodes(raw.nodes)
  repaired.push(...nodeFixes)
  const nodeIds = new Set(nodes.map((n) => n.id))

  const items = []
  const seenItemIds = new Set()
  const rawItems = Array.isArray(raw.items) ? raw.items : []
  for (const [i, it] of rawItems.entries()) {
    const n = normalizeItem(it, i)
    if (!n) {
      repaired.push(`第 ${i + 1} 个条目没有目标且不是文本，已丢弃`)
      continue
    }
    if (seenItemIds.has(n.id)) {
      const alt = `${n.id}~${i}`
      repaired.push(`条目 id 重复：${n.id}，改成 ${alt}`)
      n.id = alt
    }
    seenItemIds.add(n.id)
    if (n.nodeId !== ROOT && !nodeIds.has(n.nodeId)) {
      repaired.push(`条目「${n.title}」所属分组不存在，已挂到根`)
      n.nodeId = ROOT
    }
    if (n.openerIndex != null && n.openerIndex >= n.openers.length) {
      repaired.push(`条目「${n.title}」指定的打开方式不存在，已改为系统默认`)
      n.openerIndex = null
    }
    items.push(n)
  }

  const s = raw.settings && typeof raw.settings === 'object' ? raw.settings : {}
  const settings = {
    view: s.view === 'list' ? 'list' : 'board',
    sort: s.sort === 'recent' ? 'recent' : 'order',
    theme: ['light', 'dark'].includes(s.theme) ? s.theme : 'auto',
    defaultNodeId: s.defaultNodeId && (s.defaultNodeId === ROOT || nodeIds.has(s.defaultNodeId)) ? s.defaultNodeId : ROOT,
    // 停过的分组被删了就回到「全部资源」，不留一个点不进去的选中态 ——
    // 左栏里没有任何一行是高亮的，用户会以为面板坏了。
    lastNode: lastNodeOf(s.lastNode, nodeIds),
    scroll: scrollOf(s.scroll),
    openPanel: openPanelOf(s.openPanel, nodeIds, seenItemIds),
    // 只认这三个值，别的一律回落到缺省档 rich。写成白名单而不是
    // `s.clipMode || 'rich'`：存档里出现过 'true' / 1 / 'BOTH' 这类脏值时，
    // 后者会把垃圾值原样带下去，于是每条复制都要在「放不放 png」上抛一次异常。
    // 缺省必须和 emptyState 里那一行保持一致，两处写岔了会变成
    // 「新库是 rich、读一次盘就变 both」这种鬼打墙。
    clipMode: ['rich', 'both', 'shot'].includes(s.clipMode) ? s.clipMode : 'rich',
    // 语言：'auto' 跟随 DSH，'zh' / 'en' 是手选的。别的一律回落 auto ——
    // 存过 'zh-CN' / '中文' 这类值（手改存档最常见）时照原样带下去，
    // 客户端就会拿一个认不出来的 lang 去查字典，界面看起来像没翻译完。
    lang: ['auto', 'zh', 'en'].includes(s.lang) ? s.lang : 'auto',
    // 只保留「确实还存在的分组」的折叠状态：分组删了以后残留的 id
    // 会让 collapsed 越积越大，而且下次建同 id 的新分组会莫名是折叠的。
    collapsed: collapsedOf(s.collapsed, nodeIds),
    learned: learnedOf(s.learned),
  }

  return {
    state: {
      schemaVersion: SCHEMA_VERSION,
      nodes,
      items,
      settings,
      updatedAt: str(raw.updatedAt),
    },
    repaired,
  }
}

/** 新增条目：补齐 order / createdAt，nodeId 缺失时挂到给定分组 */
export function makeItem(input, { now = new Date().toISOString(), id } = {}) {
  const type = ITEM_TYPES.includes(input.type) ? input.type : 'url'
  const normalized = normalizeItem({
    ...input,
    type,
    id: id || input.id,
    order: Number.isFinite(input.order) ? input.order : undefined,
    createdAt: now,
    updatedAt: now,
  })
  if (!normalized) throw new Error('目标不能为空（文本类型除外）')
  return normalized
}

/** 新增分组 */
export function makeNode(input, nodes, { now = new Date().toISOString(), id } = {}) {
  const name = str(input.name).trim()
  if (!name) throw new Error('分组名不能为空')
  const parentId = input.parentId == null ? ROOT : String(input.parentId)
  if (parentId !== ROOT && !nodes.some((n) => n.id === parentId)) {
    throw new Error('父分组不存在')
  }
  return {
    id: id || input.id || `nd_${Math.random().toString(36).slice(2, 10)}`,
    name,
    parentId,
    order: nextOrder(nodes, parentId),
    icon: str(input.icon),
    note: str(input.note),
    createdAt: now,
  }
}

/** 统计信息，界面顶部那行「N 个分组 / M 条资源 / K 个标签」 */
export function statsOf(state) {
  const tags = new Set()
  for (const it of state.items) for (const t of it.tags) tags.add(t)
  const byType = {}
  for (const it of state.items) byType[it.type] = (byType[it.type] || 0) + 1
  return {
    nodes: state.nodes.length,
    items: state.items.length,
    tags: tags.size,
    byType,
  }
}
