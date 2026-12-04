/**
 * dsh-resource-nav —— host 侧单文件产物。
 *
 * 这个文件是构建出来的，**不要手改**：改 src/ 下的模块，然后跑
 * `node scripts/build-host.mjs`。
 *
 * 为什么合成一个文件而不拆模块：见 scripts/build-host.mjs 顶部注释
 *（ESM 子模块缓存会让「改了代码真机不生效」，代价已经付过三次）。
 */

import { execFile, execFileSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

// ─── src/core/tree.js ────────────────────────────────────────────
/**
 * 分组树 —— 纯函数，不碰 fs、不碰 ctx。
 *
 * 这一层是整个插件里最容易被写错的地方（无限嵌套 + 移动 + 删除），
 * 所以刻意做成「输入 state，返回新 state」的纯函数：
 * 单测里不用起浏览器、不用起 DSH，`node --test` 几百毫秒就能跑完。
 *
 * 约定：
 *   - node.parentId === null 表示挂根
 *   - 同一层用 order 升序，值小的在前；order 相同时按 createdAt 排，
 *     再相同按 id 排 —— 保证排序是**确定**的，不依赖数组插入顺序
 *   - 任何「父亲指到自己/指到后代」的移动都拒绝，否则整棵树会自我循环，
 *     渲染时会无限展开把页面卡死
 */

const ROOT = null

/** 按 order / createdAt / id 稳定排序（三层兜底，任何一层相等都有下一层决胜） */
function compareOrder(a, b) {
  const oa = Number.isFinite(a?.order) ? a.order : 0
  const ob = Number.isFinite(b?.order) ? b.order : 0
  if (oa !== ob) return oa - ob
  const ca = String(a?.createdAt || '')
  const cb = String(b?.createdAt || '')
  if (ca !== cb) return ca < cb ? -1 : 1
  const ia = String(a?.id || '')
  const ib = String(b?.id || '')
  return ia < ib ? -1 : ia > ib ? 1 : 0
}

/** 某一层的直接子节点（已排序） */
function childrenOf(nodes, parentId = ROOT) {
  return nodes.filter((n) => (n.parentId ?? ROOT) === parentId).sort(compareOrder)
}

/** 从根到该节点的名字路径，例如 ['项目', 'ESP-IDF'] */
function pathOf(nodes, id) {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const out = []
  const seen = new Set()
  let cur = byId.get(id)
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id)
    out.unshift(cur.name || cur.id)
    cur = cur.parentId ? byId.get(cur.parentId) : null
  }
  return out
}

/** 该节点的所有后代 id（不含自己） */
function descendantIds(nodes, id) {
  const kids = new Map()
  for (const n of nodes) {
    const p = n.parentId ?? ROOT
    if (!kids.has(p)) kids.set(p, [])
    kids.get(p).push(n.id)
  }
  const out = []
  const stack = [...(kids.get(id) || [])]
  const seen = new Set()
  while (stack.length) {
    const cur = stack.pop()
    if (seen.has(cur)) continue
    seen.add(cur)
    out.push(cur)
    for (const c of kids.get(cur) || []) stack.push(c)
  }
  return out
}

/** 自己 + 所有后代，用于「右键删除分组时一起删」和「筛选含子分组」 */
function selfAndDescendants(nodes, id) {
  return [id, ...descendantIds(nodes, id)]
}

/** 把 id 移到 newParentId 下；非法移动（成环 / 不存在 / 父亲是自己）抛错 */
function moveNode(nodes, id, newParentId) {
  const target = nodes.find((n) => n.id === id)
  if (!target) throw new Error('分组不存在：' + id)
  const parent = newParentId ?? ROOT
  if (parent === id) throw new Error('不能把分组移到自己下面')
  if (parent !== ROOT) {
    if (!nodes.some((n) => n.id === parent)) throw new Error('目标分组不存在：' + parent)
    // 移到自己的后代下面 = 把树剪断再接到自己身上，必然成环
    if (descendantIds(nodes, id).includes(parent)) {
      throw new Error('不能把分组移到自己的子分组下面')
    }
  }
  return nodes.map((n) => (n.id === id ? { ...n, parentId: parent, order: nextOrder(nodes, parent) } : n))
}

/** 该层下一个 order 值（末尾追加） */
function nextOrder(nodes, parentId = ROOT, items = null) {
  const pool = items && items.length ? items : nodes
  const siblings = parentId === ROOT
    ? pool.filter((n) => (n.parentId ?? (n.nodeId ?? ROOT)) === ROOT)
    : pool.filter((n) => (n.parentId ?? n.nodeId) === parentId)
  let max = -1
  for (const s of siblings) {
    const v = Number.isFinite(s?.order) ? s.order : 0
    if (v > max) max = v
  }
  return max + 1
}

/**
 * 修掉坏数据（导入外部备份时一定会遇到）：
 *   - id 重复 → 后来的加后缀，不丢数据
 *   - parentId 指向不存在的节点 / 指到自己 / 父子成环 → 挂回根
 *   - 非对象、缺 id 的垃圾条目 → 丢弃
 *
 * 返回 { nodes, repaired: [...] }，repaired 里是给人看的中文说明，
 * 界面上会提示「导入时修掉了 N 处」，免得用户以为导入静默损坏了数据。
 */
function normalizeNodes(raw) {
  const list = Array.isArray(raw) ? raw : []
  const repaired = []
  const seen = new Set()
  const nodes = []

  for (const [i, n] of list.entries()) {
    if (!n || typeof n !== 'object') {
      repaired.push(`第 ${i + 1} 个分组不是对象，已丢弃`)
      continue
    }
    let id = String(n.id || '').trim()
    if (!id) {
      repaired.push(`第 ${i + 1} 个分组缺 id，已丢弃`)
      continue
    }
    if (seen.has(id)) {
      const alt = `${id}~${i}`
      repaired.push(`分组 id 重复：${id}，改成 ${alt}`)
      id = alt
    }
    seen.add(id)
    nodes.push({
      id,
      name: String(n.name || '未命名分组'),
      parentId: n.parentId == null ? ROOT : String(n.parentId),
      order: Number.isFinite(n.order) ? n.order : i,
      icon: typeof n.icon === 'string' ? n.icon : '',
      note: typeof n.note === 'string' ? n.note : '',
      createdAt: typeof n.createdAt === 'string' ? n.createdAt : '',
    })
  }

  const byId = new Map(nodes.map((n) => [n.id, n]))

  // 父亲不存在 / 指到自己 → 挂根
  for (const n of nodes) {
    if (n.parentId === ROOT) continue
    if (!byId.has(n.parentId)) {
      repaired.push(`分组「${n.name}」的父分组 ${n.parentId} 不存在，已挂到根`)
      n.parentId = ROOT
    } else if (n.parentId === n.id) {
      repaired.push(`分组「${n.name}」的父分组是自己，已挂到根`)
      n.parentId = ROOT
    }
  }

  // 父亲链成环 → 把环上第一个挂根（walk 时限制步数，环里永远走不到根）
  for (const n of nodes) {
    const seen2 = new Set()
    let cur = n
    let steps = 0
    while (cur && cur.parentId !== ROOT && steps <= nodes.length + 1) {
      if (seen2.has(cur.id)) {
        repaired.push(`分组「${n.name}」的父分组链成环，已挂到根`)
        n.parentId = ROOT
        break
      }
      seen2.add(cur.id)
      cur = byId.get(cur.parentId)
      steps++
    }
  }

  return { nodes, repaired }
}

/** 整棵树展开成「深度优先 + 带层级」的扁平列表，界面上左栏直接渲染这个 */
function flattenTree(nodes, { parentId = ROOT, depth = 0, out = [] } = {}) {
  for (const n of childrenOf(nodes, parentId)) {
    out.push({ ...n, depth })
    flattenTree(nodes, { parentId: n.id, depth: depth + 1, out })
  }
  return out
}

// ─── src/core/query.js ───────────────────────────────────────────
/**
 * 条目筛选 / 搜索 —— 纯函数。
 *
 * 搜索走「预先把候选文本拼成小写字符串再 includes」而不是每条都现拼：
 * 一览面板里条目可能是几百条，输入框每敲一个字都重算一次，
 * 现拼字符串在 500 条以上能明显感觉到卡（用户会以为面板卡死了）。
 */

const ITEM_TYPES = ['url', 'file', 'folder', 'app', 'text', 'cmd']

const TYPE_LABEL = {
  url: '网址',
  file: '文件',
  folder: '文件夹',
  app: '应用',
  text: '文本',
  cmd: '命令',
}

/** 一条条目的可搜索文本（小写） */
function searchTextOf(item) {
  return [
    item.title,
    item.target,
    item.note,
    ...(Array.isArray(item.tags) ? item.tags : []),
    TYPE_LABEL[item.type] || item.type,
  ]
    .filter(Boolean)
    .join('\n')
    .toLowerCase()
}

/** 给一批条目建索引，避免筛选时反复拼串 */
function buildIndex(items) {
  const map = new Map()
  for (const it of items) map.set(it.id, searchTextOf(it))
  return map
}

/** 标签全集 + 每个标签的条目数，用于标签筛选栏 */
function tagStats(items) {
  const counts = new Map()
  for (const it of items) {
    for (const t of Array.isArray(it.tags) ? it.tags : []) {
      const k = String(t || '').trim()
      if (!k) continue
      counts.set(k, (counts.get(k) || 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1))
}

/**
 * 查重的比较键。
 *
 * 为什么要把 target 归一化：
 *   · 大小写 —— Windows 路径不区分大小写，`D:\Dev` 和 `d:\dev` 是同一个目录；
 *   · 末尾斜杠 —— 从资源管理器复制来的路径经常带 `\`，用户手打的没有；
 *   · 前后空格 —— 粘贴时最常见。
 * 不做更深的正则（比如展开 `~`、解析相对路径）：那需要碰文件系统，
 * 而这里必须是纯函数 —— 查重算错会把两条不同的资源判成同一条，
 * 比漏判更让人恼火。
 */
function dupKeyOf(type, target) {
  const t = String(target == null ? '' : target).trim()
  // 网址**不**折大小写：`/Doc` 和 `/doc` 是两个页面，折了会把两条不同的
  // 书签判成重复，然后用户就再也存不进第二个了 —— 漏判比误判好。
  const body = type === 'url' ? t : t.toLowerCase()
  // 只削末尾的斜杠，不动中间的：`\\server\share` 这种 UNC 路径不能被削坏
  const trimmed = body.length > 1 ? body.replace(/[\\/]+$/, '') : body
  return String(type || '') + '\u0000' + trimmed
}

/**
 * 找一条「和它算同一个东西」的已存在条目。
 *
 * @param {object[]} items
 * @param {object} probe   {type, target}
 * @param {object} [opt]
 * @param {string} [opt.ignoreId]  编辑场景要排除自己
 * @returns {object|null}
 */
function findDuplicate(items, probe, { ignoreId = null } = {}) {
  const type = probe?.type
  const target = String(probe?.target == null ? '' : probe.target).trim()
  // 空目标（文本类型可以空）不参与查重：库里本来就可能有好几条空文本草稿
  if (!type || !target) return null
  const key = dupKeyOf(type, target)
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || it.id === ignoreId) continue
    if (dupKeyOf(it.type, it.target) === key) return it
  }
  return null
}

/**
 * 把库里「算同一个东西」的条目归组，只返回真有重复的那些组。
 *
 * 为什么要这个：浏览器书签导入会让同一个网址进来好几份（书签系统里
 * 一个网址本来就允许放在多个目录下），而左边栏按目录看过去完全正常 ——
 * 585 条里藏 13 组重复，不专门查是永远看不见的。
 *
 * 刻意不做的事：
 *   · 不去重「同标题不同网址」—— 那是两条不同的资源，同名很常见；
 *   · 不自动删任何东西 —— 哪一份该留取决于它挂在哪个目录下，
 *     那是用户的组织意图，机器猜不出来（`keepId` 只作为「建议」给出）。
 *
 * @param {object[]} items
 * @returns {{key:string,type:string,target:string,items:object[],keepId:string}[]}
 */
function findDuplicateGroups(items) {
  const list = Array.isArray(items) ? items.filter((it) => it && it.id) : []
  const buckets = new Map()
  for (const it of list) {
    // 空目标的（文本草稿）不参与：库里可能本来就有好几条空文本
    const target = String(it.target == null ? '' : it.target).trim()
    if (!it.type || !target) continue
    const key = dupKeyOf(it.type, it.target)
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(it)
  }

  const out = []
  for (const [key, group] of buckets) {
    if (group.length < 2) continue
    // 建议留哪一份：打开次数最多的（那是用户真在用的一条），
    // 次数相同则留最早建的（原来的，后来的多半是重复导入）。
    // 这条排序只影响「建议」，界面上每条仍然要用户自己点。
    const sorted = group.slice().sort((a, b) => {
      const ca = Number.isFinite(a.openCount) ? a.openCount : 0
      const cb = Number.isFinite(b.openCount) ? b.openCount : 0
      if (ca !== cb) return cb - ca
      const ta = String(a.createdAt || '')
      const tb = String(b.createdAt || '')
      if (ta !== tb) return ta < tb ? -1 : 1
      return String(a.id) < String(b.id) ? -1 : 1
    })
    out.push({
      key,
      type: group[0].type,
      target: String(group[0].target == null ? '' : group[0].target),
      // 组内顺序按「建议留下的排最前」，界面上第一份要打上「建议保留」
      items: sorted,
      keepId: sorted[0].id,
    })
  }
  // 组与组之间按「多出来的条数」降序：先把最浪费的摆出来
  out.sort((a, b) => b.items.length - a.items.length || (a.target < b.target ? -1 : 1))
  return out
}

/** 排序：置顶优先 → order → createdAt → id */
function compareItems(a, b) {
  const pa = a?.pinned ? 1 : 0
  const pb = b?.pinned ? 1 : 0
  if (pa !== pb) return pb - pa
  const oa = Number.isFinite(a?.order) ? a.order : 0
  const ob = Number.isFinite(b?.order) ? b.order : 0
  if (oa !== ob) return oa - ob
  const ca = String(a?.createdAt || '')
  const cb = String(b?.createdAt || '')
  if (ca !== cb) return ca < cb ? -1 : 1
  const ia = String(a?.id || '')
  const ib = String(b?.id || '')
  return ia < ib ? -1 : ia > ib ? 1 : 0
}

/**
 * 按「最近打开」排：置顶仍然最前，然后打开次数多的在前，次数相同看最后打开时间。
 *
 * 为什么要拿 openCount 当第二关键字而不是纯按时间：
 * 只按时间的话，今天随手点开的 10 个一次性链接会把常驻的「项目目录」
 * 挤到第二屏去 —— 那正好和这张面板的用途相反。次数相同才看时间。
 * 从没打开过的（openCount 0）统一沉底，按原来的手动顺序排 ——
 * 这样第一次切到「最近」的人不会看到一堆乱序。
 */
function compareRecent(a, b) {
  const pa = a?.pinned ? 1 : 0
  const pb = b?.pinned ? 1 : 0
  if (pa !== pb) return pb - pa
  const ca = Number.isFinite(a?.openCount) ? a.openCount : 0
  const cb = Number.isFinite(b?.openCount) ? b.openCount : 0
  if (ca !== cb) return cb - ca
  const ta = String(a?.lastOpenedAt || '')
  const tb = String(b?.lastOpenedAt || '')
  if (ta !== tb) return ta < tb ? 1 : -1
  return compareItems(a, b)
}

/**
 * 筛选。所有条件之间是「且」。
 *
 * @param {object[]} items
 * @param {object} opt
 * @param {string} [opt.q]              关键字（空 = 不筛）
 * @param {string[]} [opt.tags]         标签（任一命中即算，空 = 不筛）
 * @param {string|null} [opt.nodeId]    分组（'*' 或缺省 = 全部；null = 根下）
 * @param {string[]} [opt.types]        类型白名单
 * @param {object[]} [opt.nodes]        分组表（决定 includeChildren 的范围）
 * @param {boolean} [opt.includeChildren] 含子分组（默认 true）
 * @param {boolean} [opt.onlyPinned]    只看置顶
 * @param {string} [opt.sort]           'order'（默认，手动拖出来的顺序）| 'recent'（最近打开）
 * @param {Map} [opt.index]             buildIndex 的结果（可选，省重复拼串）
 */
function filterItems(items, opt = {}) {
  const {
    q = '',
    tags = [],
    nodeId = undefined,
    types = null,
    nodes = [],
    includeChildren = true,
    onlyPinned = false,
    sort = 'order',
    index = null,
  } = opt

  const needle = String(q || '').trim().toLowerCase()
  const tagList = (Array.isArray(tags) ? tags : [tags]).map((t) => String(t || '').trim()).filter(Boolean)
  const typeSet = Array.isArray(types) && types.length ? new Set(types) : null

  let scope = null
  if (nodeId === '*') scope = null
  else if (nodeId === null) scope = new Set([null])
  else if (typeof nodeId === 'string' && nodeId) {
    scope = new Set(includeChildren ? selfAndDescendants(nodes, nodeId) : [nodeId])
  }

  return items
    .filter((it) => {
      if (onlyPinned && !it.pinned) return false
      if (typeSet && !typeSet.has(it.type)) return false
      if (scope) {
        const owner = it.nodeId ?? null
        if (!scope.has(owner)) return false
      }
      if (tagList.length) {
        const own = (Array.isArray(it.tags) ? it.tags : []).map((t) => String(t || '').trim())
        if (!tagList.some((t) => own.includes(t))) return false
      }
      if (needle) {
        const hay = (index && index.get(it.id)) || searchTextOf(it)
        // 空格分词：全部词都命中才算命中，这样「项目 目录」能筛出同时含两个词的条目
        for (const word of needle.split(/\s+/)) {
          if (word && !hay.includes(word)) return false
        }
      }
      return true
    })
    .sort(sort === 'recent' ? compareRecent : compareItems)
}

// ─── src/core/store.js ───────────────────────────────────────────
/**
 * 状态模型 —— 纯函数。读写磁盘的部分在 host.js。
 *
 * 为什么把 schema 校验放这里：导入别人的备份是这套东西最容易炸的入口，
 * 而炸了以后用户的真实数据就没了。所以校验 + 修复全部是纯函数，
 * 单测里给一堆畸形输入（null、字符串、id 重复、父子成环、tags 是字符串）
 * 都能断言「要么修好、要么明确拒绝，绝不静默丢数据」。
 */

const SCHEMA_VERSION = 1

function emptyState() {
  return {
    schemaVersion: SCHEMA_VERSION,
    nodes: [],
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
      confirmOpen: false,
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
function titleFromText(text) {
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
const LAST_NODE_ALL = '*'
const LAST_NODE_ROOT = '__root__'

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
function normalizeItem(raw, index = 0) {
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
function normalizeState(raw) {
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
    confirmOpen: Boolean(s.confirmOpen),
    // 只认这三个值，别的一律回落到缺省档 rich。写成白名单而不是
    // `s.clipMode || 'rich'`：存档里出现过 'true' / 1 / 'BOTH' 这类脏值时，
    // 后者会把垃圾值原样带下去，于是每条复制都要在「放不放 png」上抛一次异常。
    // 缺省必须和 emptyState 里那一行保持一致，两处写岔了会变成
    // 「新库是 rich、读一次盘就变 both」这种鬼打墙。
    clipMode: ['rich', 'both', 'shot'].includes(s.clipMode) ? s.clipMode : 'rich',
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
function makeItem(input, { now = new Date().toISOString(), id } = {}) {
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
function makeNode(input, nodes, { now = new Date().toISOString(), id } = {}) {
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
function statsOf(state) {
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

// ─── src/core/openplan.js ────────────────────────────────────────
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
function defaultOpenerFor(platform, type) {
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
function isSafeUrl(raw) {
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
function isSafePath(raw) {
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
function buildOpenPlan({ platform, type, target, opener = null }) {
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
function buildRevealPlan({ platform, type, target }) {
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
function planToCommand(plan) {
  if (!plan || !plan.ok) return ''
  const q = (s) => (/[\s"]/.test(s) ? '"' + String(s).replace(/"/g, '\\"') + '"' : String(s))
  return [plan.file, ...plan.args].map(q).join(' ')
}

// ─── src/core/ids.js ─────────────────────────────────────────────
/**
 * 唯一 id。
 *
 * 为什么要自己发 id：条目要在两台机器之间导出/导入，导入时不能靠
 * 「现有最大 id + 1」那种自增 —— 两份库合并会撞号。时间戳 + 随机 + 进程内
 * 计数器三段拼起来，同一毫秒内也不会撞。
 */
let counter = 0

function newId(prefix = 'i', random = Math.random, now = Date.now) {
  counter = (counter + 1) % 0xffff
  const rand = Math.floor(random() * 0x1000000).toString(36).padStart(5, '0')
  const time = now().toString(36)
  return `${prefix}_${time}${rand}${counter.toString(36)}`
}

// ─── src/core/transfer.js ────────────────────────────────────────
/**
 * 导入 / 导出 —— 纯函数，不碰 fs、不碰 ctx。
 *
 * 三件事要在这一层说清楚：
 *
 * 1) **导出可以只导一部分**。选中一个分组就带上它的整棵子树；
 *    选中散落在各处的条目，它们的父分组没被选中时变成「游离条目」，
 *    导入时统一挂到你选的那个分组下。这样「从大库里挑几条搬到另一个库」
 *    才是有意义的操作。
 *
 * 2) **导入不许粗暴覆盖**。同一条资源（同类型 + 同目标，复用查重的归一化）
 *    已经存在时，由导入者逐条决定：跳过 / 覆盖 / 改名新增。
 *    默认一律「跳过」—— 猜错方向会毁数据，而少导一条只是麻烦。
 *
 * 3) **分组按「同名合并」处理**（可选，默认开）。导入两次同一份备份
 *    不该得到两套一模一样的分组，那是资源管理器里「复制文件夹」的行为。
 *    条目则相反：同名条目在库里是允许的（不同分组里各放一份很正常）。
 */

const EXPORT_KIND = 'resource-nav-export'
const BOOKMARK_KIND = 'resource-nav-bookmarks'

const arr = (v) => (Array.isArray(v) ? v : [])
const s = (v) => (v == null ? '' : String(v))

/** 决策：跳过 / 覆盖 / 改名新增 */
const DECISIONS = ['skip', 'overwrite', 'rename']

/**
 * 改名新增时用的标题：`项目笔记` → `项目笔记 (2)` → `项目笔记 (3)`
 *
 * 和 Windows 资源管理器一致：第一次撞名给 (2)，不是 (1) ——
 * 看到 `(1)` 的人会以为还有一份原始的没显示出来。
 */
function uniqueTitle(taken, want) {
  const used = new Set(arr(taken).map((t) => s(t).trim()))
  const base = s(want).trim() || '未命名'
  if (!used.has(base)) return base
  for (let i = 2; i < 1000; i += 1) {
    const cand = `${base} (${i})`
    if (!used.has(cand)) return cand
  }
  return `${base} (${Date.now()})`
}

/**
 * 从整份 state 里抽出要导出的部分。
 *
 * @param {any} state
 * @param {{ nodeIds?: string[]|null, itemIds?: string[]|null }} [opt]
 *   nodeIds / itemIds 都是 null 表示「全都要」（全量备份走这条）。
 * @returns {{ doc: any, counts: { nodes: number, items: number, loose: number } }}
 */
function buildExportDoc(state, opt = {}) {
  const nodes = arr(state && state.nodes)
  const items = arr(state && state.items)
  const full = opt.nodeIds == null && opt.itemIds == null

  const selNodes = opt.nodeIds == null ? null : new Set(arr(opt.nodeIds).map(String))
  const selItems = opt.itemIds == null ? null : new Set(arr(opt.itemIds).map(String))

  // 选中分组 = 选中它的整棵子树。用户点一个父分组的意思显然是「这底下全要」，
  // 否则得一个个把子分组也勾上，那这功能就没人用了。
  const picked = new Set()
  if (full) {
    for (const n of nodes) picked.add(n.id)
  } else if (selNodes) {
    const kids = new Map()
    for (const n of nodes) {
      const p = n.parentId == null ? ROOT : n.parentId
      if (!kids.has(p)) kids.set(p, [])
      kids.get(p).push(n)
    }
    const known = new Set(nodes.map((n) => n.id))
    const walk = (id, guard) => {
      if (!known.has(id) || picked.has(id) || guard > 5000) return
      picked.add(id)
      for (const k of kids.get(id) || []) walk(k.id, guard + 1)
    }
    for (const id of selNodes) walk(id, 0)
  }

  const outNodes = nodes
    .filter((n) => picked.has(n.id))
    .map((n) => {
      const p = n.parentId == null ? ROOT : n.parentId
      return {
        ...n,
        // 父亲没被选中 → 这条就是本次导出森林的根，导入时挂到目标分组下
        parentId: picked.has(p) ? p : ROOT,
      }
    })

  const outItems = []
  let loose = 0
  for (const it of items) {
    const owner = it.nodeId == null ? ROOT : it.nodeId
    const byNode = picked.has(owner)
    const bySelf = selItems ? selItems.has(it.id) : false
    if (!full && !byNode && !bySelf) continue
    // 分组没选中 → 这条在文档里没有归属，导入时直接挂目标分组
    const nodeId = byNode ? owner : ROOT
    if (nodeId === ROOT && owner !== ROOT) loose += 1
    outItems.push({ ...it, nodeId })
  }

  const doc = {
    kind: EXPORT_KIND,
    schemaVersion: state && state.schemaVersion,
    app: 'dsh-resource-nav',
    exportedAt: new Date().toISOString(),
    // all = 全量备份；partial = 挑着导的
    scope: full ? 'all' : 'partial',
    nodes: outNodes,
    items: outItems,
  }
  return { doc, counts: { nodes: outNodes.length, items: outItems.length, loose } }
}

/** 把一份「导入文档」规范化成认得的形状（导出文件、书签转换结果都走这里） */
function normalizeDoc(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const nodes = arr(src.nodes).filter((n) => n && typeof n === 'object' && s(n.name).trim())
  const items = arr(src.items).filter((it) => it && typeof it === 'object' && s(it.target).trim())
  return {
    kind: s(src.kind) || EXPORT_KIND,
    scope: s(src.scope) || 'partial',
    exportedAt: s(src.exportedAt),
    nodes: nodes.map((n) => ({
      id: s(n.id),
      name: s(n.name).trim(),
      parentId: n.parentId == null || n.parentId === '' ? ROOT : s(n.parentId),
      order: Number.isFinite(n.order) ? n.order : 0,
      icon: s(n.icon),
      note: s(n.note),
    })),
    items: items.map((it) => ({
      id: s(it.id),
      type: s(it.type) || 'url',
      title: s(it.title).trim(),
      target: s(it.target).trim(),
      nodeId: it.nodeId == null || it.nodeId === '' ? ROOT : s(it.nodeId),
      tags: arr(it.tags).map((t) => s(t).trim()).filter(Boolean),
      note: s(it.note),
      icon: s(it.icon),
      pinned: Boolean(it.pinned),
      openers: arr(it.openers),
      openerIndex: Number.isInteger(it.openerIndex) ? it.openerIndex : null,
    })),
  }
}

/**
 * 算出「导入会发生什么」，但一个字都不写。
 *
 * 预览和真正执行走的是同一个函数 —— 预览里看到的和最后落盘的必须是一回事，
 * 不然这个预览就是在骗人。
 */
function planImport(target, rawDoc, opt = {}) {
  const doc = normalizeDoc(rawDoc)
  const tNodes = arr(target && target.nodes)
  const tItems = arr(target && target.items)
  const parentId = opt.parentId == null || opt.parentId === '' ? ROOT : s(opt.parentId)
  const mergeNodes = opt.mergeNodes !== false

  const tNodeIds = new Set(tNodes.map((n) => n.id))
  const docNodeIds = new Set(doc.nodes.map((n) => n.id))

  // 分组：先按文档顺序建出「父子解析表」，再把每条挂到真正的落脚点上
  const byDocId = new Map()
  for (const n of doc.nodes) if (n.id) byDocId.set(n.id, n)

  // 同名合并用：某个父分组下已有的 name → id
  const nameIndex = new Map()
  const nameKey = (pid, name) => `${pid == null ? 'ROOT' : pid}\u0000${s(name).trim().toLowerCase()}`
  for (const n of tNodes) nameIndex.set(nameKey(n.parentId == null ? ROOT : n.parentId, n.name), n.id)

  // 文档里可能引用了不存在的父分组（手改过的文件），那就当森林根处理
  const parentOf = (n) => {
    const p = n.parentId == null ? ROOT : n.parentId
    return docNodeIds.has(p) ? p : ROOT
  }

  // 拓扑序：父先于子。文档若是坏的成了环，环上的节点降级成森林根，不卡死。
  const ordered = []
  const state = new Map()
  const visit = (n, depth) => {
    const mark = state.get(n.id) || 0
    if (mark === 2 || depth > 200) return
    if (mark === 1) return // 环：跳过这条边
    state.set(n.id, 1)
    const p = parentOf(n)
    if (p !== ROOT) {
      const pn = byDocId.get(p)
      if (pn) visit(pn, depth + 1)
    }
    state.set(n.id, 2)
    ordered.push(n)
  }
  for (const n of doc.nodes) visit(n, 0)

  const planNodes = []
  const resolved = new Map() // docNodeId → 目标库里的真实 id
  for (const n of ordered) {
    const p = parentOf(n)
    const attachTo = p === ROOT ? parentId : (resolved.get(p) ?? parentId)
    let mergedId = null
    if (mergeNodes) {
      const hit = nameIndex.get(nameKey(attachTo, n.name))
      if (hit) mergedId = hit
    }
    const resolvedId = mergedId || newId('nd')
    resolved.set(n.id, resolvedId)
    if (mergedId) {
      planNodes.push({ docId: n.id, name: n.name, resolvedId, attachTo, merged: true })
    } else {
      planNodes.push({ docId: n.id, name: n.name, resolvedId, attachTo, merged: false, icon: n.icon, note: n.note })
      // 新建的也要进索引，否则同一个文档里两个同名分组会各自新建一份
      nameIndex.set(nameKey(attachTo, n.name), resolvedId)
    }
  }

  // 条目：按「同类型 + 同目标」查重（和入库查重同一套归一化，不然两边判断会打架）
  const planItems = []
  const plannedKeys = new Map() // dupKey → 计划里已经放进去的那条
  for (const it of doc.items) {
    const owner = it.nodeId == null ? ROOT : it.nodeId
    const attachTo = docNodeIds.has(owner) ? (resolved.get(owner) ?? parentId) : parentId
    const key = dupKeyOf(it.type, it.target)
    const hit = tItems.find((x) => dupKeyOf(x.type, x.target) === key) || null
    const plannedHit = plannedKeys.get(key) || null
    const conflict = hit
      ? { kind: 'dup', withId: hit.id, withTitle: hit.title, withNodeId: hit.nodeId == null ? ROOT : hit.nodeId, withType: hit.type }
      : plannedHit
        ? { kind: 'dup-inside', withId: plannedHit.docId, withTitle: plannedHit.title, withNodeId: attachTo, withType: it.type }
        : null
    if (!conflict) plannedKeys.set(key, it)
    planItems.push({
      docId: it.id,
      title: it.title || it.target,
      type: it.type,
      target: it.target,
      attachTo,
      tags: it.tags,
      conflict,
    })
  }

  const conflicts = planItems.filter((x) => x.conflict).length
  return {
    kind: doc.kind,
    scope: doc.scope,
    exportedAt: doc.exportedAt,
    parentId,
    mergeNodes,
    nodes: planNodes,
    items: planItems,
    counts: {
      nodes: planNodes.length,
      mergedNodes: planNodes.filter((n) => n.merged).length,
      items: planItems.length,
      conflicts,
    },
  }
}

/**
 * 真正执行。返回新的整份 state 与「做了什么」的清单。
 *
 * 决策按 docId 索引（不是按计划里的临时 id）—— 预览发一次、执行再算一次，
 * 两次随机出来的 id 必然不同，只有文档里的 id 是两端都认得的。
 */
function applyImport(target, rawDoc, opt = {}) {
  const plan = planImport(target, rawDoc, opt)
  const decisions = opt.decisions && typeof opt.decisions === 'object' ? opt.decisions : {}
  const now = new Date().toISOString()

  const nodes = [...arr(target && target.nodes)]
  const items = [...arr(target && target.items)]

  const nodesById = new Map(nodes.map((n) => [n.id, n]))
  const nextNodeOrder = (parentId) => {
    let max = -1
    for (const n of nodes) {
      if ((n.parentId == null ? ROOT : n.parentId) === parentId && Number.isFinite(n.order) && n.order > max) max = n.order
    }
    return max + 1
  }
  const nextItemOrder = (nodeId) => {
    let max = -1
    for (const it of items) {
      if ((it.nodeId == null ? ROOT : it.nodeId) === nodeId && Number.isFinite(it.order) && it.order > max) max = it.order
    }
    return max + 1
  }

  const applied = { nodes: 0, mergedNodes: 0, items: 0, skipped: 0, overwritten: 0, renamed: 0 }

  for (const n of plan.nodes) {
    if (n.merged) {
      // 同名合并：一个字段都不改。用户只是想「文件都在」，
      // 顺手覆盖掉目标库里那个分组的图标/备注不是他要的。
      applied.mergedNodes += 1
      continue
    }
    nodes.push({
      id: n.resolvedId,
      name: n.name,
      parentId: n.attachTo,
      order: nextNodeOrder(n.attachTo),
      icon: s(n.icon),
      note: s(n.note),
      createdAt: now,
      updatedAt: now,
    })
    applied.nodes += 1
  }

  for (const it of plan.items) {
    let decision = decisions[it.docId]
    if (it.conflict && DECISIONS.indexOf(decision) < 0) decision = 'skip'
    if (!it.conflict) decision = 'add'

    if (decision === 'skip') {
      applied.skipped += 1
      continue
    }

    if (decision === 'overwrite') {
      const idx = items.findIndex((x) => x.id === it.conflict.withId)
      if (idx < 0) {
        // 预览之后那条被别人删了 —— 退回新增，别让用户白导一次
        decision = 'rename'
      } else {
        items[idx] = {
          ...items[idx],
          type: it.type,
          title: it.title,
          target: it.target,
          tags: it.tags,
          note: s(it.note),
          updatedAt: now,
        }
        applied.overwritten += 1
        continue
      }
    }

    // rename / add：都是一条新记录，区别只在标题要不要避重
    const sameGroup = items.filter((x) => (x.nodeId == null ? ROOT : x.nodeId) === it.attachTo).map((x) => x.title)
    const title = decision === 'rename' ? uniqueTitle(sameGroup, it.title) : (it.title || it.target)
    items.push({
      id: newId('it'),
      type: it.type,
      title,
      target: it.target,
      nodeId: it.attachTo,
      order: nextItemOrder(it.attachTo),
      tags: it.tags,
      note: s(it.note),
      icon: '',
      pinned: false,
      openers: [],
      openerIndex: null,
      createdAt: now,
      updatedAt: now,
      openCount: 0,
      lastOpenedAt: '',
    })
    if (decision === 'rename') applied.renamed += 1
    else applied.items += 1
  }

  void nodesById
  return {
    state: {
      ...(target && typeof target === 'object' ? target : {}),
      nodes,
      items,
      updatedAt: now,
    },
    plan,
    applied,
  }
}

// ─── src/core/bookmarks.js ───────────────────────────────────────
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

function decodeEntities(input) {
  return String(input == null ? '' : input).replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (m) => ENTITY[m] || m)
}

/** 只保留真的能打开的协议；其余返回 false（javascript:、chrome://、place: 都不行） */
function isImportableUrl(url) {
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
function parseBookmarksHtml(html) {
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
function bookmarksToDoc(parsed, opt = {}) {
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

// ─── src/host/spawn-env.js ───────────────────────────────────────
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
function userProgramEnv(base) {
  const src = base && typeof base === 'object' ? base : process.env
  const out = {}
  for (const name of Object.keys(src)) {
    if (NEVER.test(name)) continue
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
function minimalChildEnv(base) {
  const src = base && typeof base === 'object' ? base : process.env
  const out = {}
  for (const name of KEEP) {
    if (NEVER.test(name)) continue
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
function credentialKeysIn(env) {
  const src = env && typeof env === 'object' ? env : {}
  return Object.keys(src).filter((k) => NEVER.test(k)).sort()
}

// ─── src/host/openers.js ─────────────────────────────────────────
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

// 问注册表 / 列 .app 目录只是读本机信息，不需要 DSH 的任何凭据
// （STANDARD §3.6.4）。execFileSync 不传 env 时会继承整个 process.env。

/* ---------------- 纯解析 ---------------- */

/**
 * 解析 `reg query` 的输出。
 * 形如：
 *   HKEY_CLASSES_ROOT\.pdf
 *       (Default)    REG_SZ    KWPS.PDF.9
 * 返回 [{key, values: [{name, type, value}]}]
 */
function parseRegQuery(text) {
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
function defaultValueOf(parsed) {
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
function pickExeFromCommand(raw) {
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
function isLikelyApp(nameOrCmd) {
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
function prettyLabel(cmd, fallback) {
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
function rankCandidates(list, type) {
  const seen = new Set()
  const out = []
  for (const c of list || []) {
    if (!c || !c.cmd) continue
    const key = c.cmd.toLowerCase()
    if (seen.has(key)) continue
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
  return out.slice(0, 40)
}

/** 从 App Paths 的 reg 输出里抽出 [{name, cmd}] */
function parseAppPaths(text) {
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
function shapeKnownApps(parsed) {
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
function listKnownApps(platform) {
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
function associationsForExt(platform, ext) {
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
function listMacApps() {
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
function mergeLearned(found, learned, type) {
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
function candidatesFor({ platform, type, target, learned }) {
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

function clearOpenerCache() {
  cache.clear()
}

// ─── src/host/picker.js ──────────────────────────────────────────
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

// 对话框子进程只需要「能起来、能找到自己的配置」，不需要 DSH 的任何凭据
// （STANDARD §3.6.4）。execFile 不传 env 时会继承整个 process.env。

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
function parsePickedPath(stdout) {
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
function classifyPickResult({ code, signal, stdout, stderr }) {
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
function typeFromPicked(pathStr, isDir) {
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
function buildPickerScript(kind) {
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
function buildMacPickerScript(kind) {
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
function isMacCancel(stderr) {
  const s = String(stderr || '')
  return /-128/.test(s) || /User cancel/i.test(s)
}

/**
 * 真的弹一次对话框。返回 {status:'picked'|'cancelled'|'failed', path?, error?}。
 *
 * 注意：这个函数会阻塞到用户操作或超时，调用方必须自己确保「同一时间只有一个」，
 * 否则会弹出好几个对话框。界面上用 loading 状态挡住重复点击。
 */
function pickPath({ platform = process.platform, kind = 'file', timeoutMs = PICK_TIMEOUT_MS } = {}) {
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

// ─── src/host/store-file.js ──────────────────────────────────────
/**
 * 落盘 —— 只做「读一份 / 写一份」，不含业务规则。
 *
 * 三条硬约定（都是从 workbench-hub 的真实事故里学来的）：
 *   1) 目录在 createStore() 时算一次，**不要在每次请求里现读 process.env.DSH_HOME**。
 *      集合插件运行时会临时把 DSH_HOME 指向「这个工作台的数据目录」，
 *      而请求是 apply 之后才来的，那时候 env 早就还原了。
 *   2) 写盘先写 .tmp 再 rename：中途断电/崩溃也不会留下半个 JSON。
 *   3) 读盘要剥 BOM：用 PowerShell 或记事本保存过的 JSON 前面会有 \uFEFF，
 *      JSON.parse 直接抛错，用户只会看到「面板白屏」而不知道原因。
 */

const STATE_FILE = 'state.json'

/** 进程内写序号：保证同一进程里两次写同一份文件的临时名不同 */
let writeSeq = 0

/** DSH 主目录（与沙箱、集合的隔离逻辑保持同一套推导） */
function dshHome(env = process.env) {
  return env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

function readJson(file, fallback = null) {
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    return fallback
  }
  // 剥 BOM
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  if (!text.trim()) return fallback
  try {
    return JSON.parse(text)
  } catch {
    return fallback
  }
}

function writeJsonAtomic(file, data) {
  writeTextAtomic(file, JSON.stringify(data, null, 2))
}

/**
 * 原子写一段文本（同目录临时文件 → fsync → rename）。
 *
 * 为什么不把这段逻辑直接摊在 writeJsonAtomic 里：审计日志轮转要「整份重写
 * JSONL」，它是文本不是对象，用 JSON.stringify 会把它写成一整个 JSON 值。
 * 两条路共用同一套原子语义，比各写一份更安全 —— 因为它们失守的方式一模一样
 * （断电后留下合法的空文件），分两份实现迟早会漂。
 */
function writeTextAtomic(file, text) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  // 临时名带 pid + 进程内递增序号：
  //   · 只用固定 `.tmp` 时，两个并发写会互相覆盖对方的中间文件；
  //   · 只用 pid 时，同一进程里两次写同一份文件也会撞（保存按钮连点）。
  // 名字必须与目标**同目录**（跨盘的 rename 会退化成复制+删源，原子性没了）。
  writeSeq += 1
  const tmp = `${file}.${process.pid}.${writeSeq}.tmp`
  let fd = null
  try {
    fd = fs.openSync(tmp, 'w')
    fs.writeFileSync(fd, text, 'utf8')
    // fsync 是这一条与「写完就 rename」的唯一差别：
    // 不 fsync 时数据可能还躺在页缓存里，rename 先落了盘 ——
    // 断电后用户看到的是一个「合法的、空的/截断的」JSON，
    // 而不是「文件不存在」，比丢失更难查（STANDARD §3.5.1）。
    fs.fsyncSync(fd)
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd) } catch { /* 关不掉也只能继续，别让清理掩盖真错 */ }
    }
  }
  try {
    fs.renameSync(tmp, file)
  } catch (err) {
    // 改名失败别把中间文件留在用户目录里
    try { fs.rmSync(tmp, { force: true }) } catch { /* 清不掉就算了 */ }
    throw err
  }
}

/**
 * 一个最小的状态容器。
 * @param {object} opt
 * @param {string} opt.dir       数据目录（由 apply 里算好传进来）
 * @param {Function} opt.normalizeState  从 core/store.js 传进来的纯函数
 * @param {Function} opt.emptyState
 */
/**
 * 缓存指纹 = mtime + 文件字节数。
 *
 * 只用 mtime 是不够的：NTFS 的 mtime 精度有限，两次写盘落在同一毫秒时
 * mtime 完全相同，缓存会误判成「没变」继续返回旧数据 —— 用户手改完存档
 * 看不到变化，是很那种「明明改了却不生效」的诡异 bug。
 * 加上 size 之后，「同一毫秒内被替换成不同内容」就能被识别出来，
 * 代价只是一次 statSync，不用读文件。
 */
function statKey(st) {
  return st ? st.mtimeMs + ':' + st.size : '0:0'
}

function createStore({ dir, normalizeState, emptyState }) {
  const file = path.join(dir, STATE_FILE)
  let cache = null
  let cacheKey = '0:0'

  function statOf() {
    try {
      return fs.statSync(file)
    } catch {
      return null
    }
  }

  function load() {
    // 按 mtime+size 判断要不要重读：用户手动改过文件、或另一个实例写过，都能看到
    const st = statOf()
    const key = statKey(st)
    if (cache && key === cacheKey) return cache
    const raw = readJson(file, null)
    const { state, repaired } = raw ? normalizeState(raw) : { state: emptyState(), repaired: [] }
    cache = state
    cacheKey = key
    if (repaired.length) {
      // 修过的东西要留痕，别让用户以为数据被静默改了
      console.info('[resource-nav] 存档已修复：', repaired.join('；'))
    }
    return state
  }

  function save(next) {
    const withStamp = { ...next, updatedAt: new Date().toISOString() }
    writeJsonAtomic(file, withStamp)
    cache = withStamp
    cacheKey = statKey(statOf())
    return withStamp
  }

  return {
    dir,
    file,
    load,
    save,
    /** 纯读，不触发修复日志 */
    peek() {
      return load()
    },
  }
}

// ─── src/host/assets.js ──────────────────────────────────────────
/**
 * 富文本里的图片存在哪、叫什么、怎么读回来。
 *
 * 为什么图片不塞进 state.json：
 *   资源库每次保存都整份重写 JSON，而 `GET state` 每次面板刷新都整份读一遍。
 *   把一张 200KB 的截图 base64 进去 = 每次刷新多搬 270KB，几十张图之后
 *   面板会明显卡；而且 `writeTextAtomic` 每次都写全量，图越多写盘越慢。
 *
 * 为什么文件名是内容哈希而不是随机串：
 *   同一张图被拖进两个条目时只落一份盘；用户撤销重贴也不会攒一堆重复副本。
 *   代价是「删条目不会顺带删图」—— 见下面 sweep 的注释。
 *
 * 为什么只认这几种扩展名：
 *   这些是本机所有浏览器都能直接显示的位图。刻意**不收 svg** ——
 *   svg 是能带 script 的 XML，而它是从面板同源提供的，等于给自己开了
 *   一个 XSS 口子；nosniff 也挡不住 SVG 里内联的脚本。
 */

const ASSET_DIR_NAME = 'assets'

/** 16 进制 16 位 + 白名单扩展名。路由拿它当白名单校验，同时挡住 ../ 穿越 */
const NAME_RE = /^[a-f0-9]{16}\.(png|jpg|gif|webp|bmp)$/

const EXT_OF_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/x-ms-bmp': 'bmp',
}

const MIME_OF_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
}

/** 单张图上限。和 readBody 的默认上限分开：这里是图片，可以放宽一点 */
const ASSET_MAX_BYTES = 8 * 1024 * 1024

function assetDirOf(dataDir) {
  return path.join(dataDir, ASSET_DIR_NAME)
}

function isAssetName(name) {
  return typeof name === 'string' && NAME_RE.test(name)
}

function contentTypeOf(name) {
  const ext = String(name || '').split('.').pop().toLowerCase()
  return MIME_OF_EXT[ext] || 'application/octet-stream'
}

/**
 * 解析 `data:image/png;base64,xxxx`。
 * 顺便把浏览器可能给的 `;charset=...` 之类的参数吃掉。
 */
function parseDataUrl(dataUrl) {
  const s = String(dataUrl || '')
  const m = /^data:([a-z0-9.+/-]+)(?:;[^,]*)?;base64,(.*)$/i.exec(s)
  if (!m) return null
  const mime = m[1].toLowerCase()
  const ext = EXT_OF_MIME[mime]
  if (!ext) return { error: `不支持的图片格式：${mime}` }
  let buf
  try {
    buf = Buffer.from(m[2], 'base64')
  } catch {
    return { error: '图片数据不是合法的 base64' }
  }
  if (!buf.length) return { error: '图片是空的' }
  if (buf.length > ASSET_MAX_BYTES) {
    return { error: `图片太大（${Math.round(buf.length / 1024)} KB，上限 ${Math.round(ASSET_MAX_BYTES / 1024)} KB）` }
  }
  return { buf, ext, mime }
}

/**
 * 落一张图。同样的内容只写一次（先看目标文件在不在）。
 * 返回 `{ name }` 或 `{ error }` —— 不抛错，调用方统一按 error 回 400。
 */
function saveAsset(dataDir, dataUrl) {
  const parsed = parseDataUrl(dataUrl)
  if (!parsed) return { error: '不认识的图片数据（要 data:image/...;base64,...）' }
  if (parsed.error) return { error: parsed.error }

  const hash = crypto.createHash('sha256').update(parsed.buf).digest('hex').slice(0, 16)
  const name = `${hash}.${parsed.ext}`
  const dir = assetDirOf(dataDir)
  const file = path.join(dir, name)
  try {
    fs.mkdirSync(dir, { recursive: true })
    if (!fs.existsSync(file)) {
      // 先写临时名再 rename：并发两张一样的图时，后到的 rename 覆盖前一份，
      // 内容相同所以无害；但绝不能出现「写了一半的文件被当成完整图片读走」。
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
      fs.writeFileSync(tmp, parsed.buf)
      fs.renameSync(tmp, file)
    }
  } catch (e) {
    return { error: `存图片失败：${e.message}` }
  }
  return { name, bytes: parsed.buf.length, mime: parsed.mime }
}

/** 读一张图；不存在返回 null（路由据此回 404，而不是 500） */
function readAsset(dataDir, name) {
  if (!isAssetName(name)) return null
  const file = path.join(assetDirOf(dataDir), name)
  try {
    const st = fs.statSync(file)
    if (!st.isFile()) return null
    return { buf: fs.readFileSync(file), size: st.size, mtimeMs: st.mtimeMs }
  } catch {
    return null
  }
}

/**
 * 从一段富文本里挑出它引用了哪些图。
 *
 * 认两种写法，都是为了「手写/粘贴也能用」：
 *   ![说明](asset:abc123.png)      —— 渲染器产出的规范写法
 *   asset:abc123.png               —— 直接贴名字（少数情况，渲染时也认）
 * 注意别把 `asset:` 前面紧跟 `]` 的情况算两遍：用 set 天然去重。
 */
function usedAssets(text) {
  const out = new Set()
  const s = String(text || '')
  const re = /asset:([a-f0-9]{16}\.(?:png|jpg|gif|webp|bmp))/gi
  let m
  while ((m = re.exec(s))) out.add(m[1])
  return out
}

/**
 * 把库里所有条目引用到的图名收成一个集合。导出要按它打包。
 */
function referencedAssets(items) {
  const out = new Set()
  for (const it of Array.isArray(items) ? items : []) {
    for (const name of usedAssets(it && it.target)) out.add(name)
  }
  return out
}

/**
 * 清掉没有任何条目引用的图。**只在显式调用时跑**，不在每次保存时跑 ——
 * 用户可能刚删掉一个条目、下一秒又「撤销」把它加回来（导入备份），
 * 那时候自动清理已经把图删了，回来的是个破图。
 */
function sweepAssets(dataDir, items) {
  const keep = referencedAssets(items)
  const dir = assetDirOf(dataDir)
  let entries = []
  try {
    entries = fs.readdirSync(dir)
  } catch {
    return { removed: 0, kept: keep.size, bytes: 0 }
  }
  let removed = 0
  let bytes = 0
  for (const name of entries) {
    if (keep.has(name)) continue
    if (!isAssetName(name)) continue
    const file = path.join(dir, name)
    try {
      bytes += fs.statSync(file).size
      fs.unlinkSync(file)
      removed += 1
    } catch { /* 删不掉就留着，不影响别的 */ }
  }
  return { removed, kept: keep.size, bytes }
}

/** 目录里现有多少张图、占多大。面板上那句「共 N 张图」用它 */
function assetStats(dataDir) {
  const dir = assetDirOf(dataDir)
  let names = []
  try {
    names = fs.readdirSync(dir).filter(isAssetName)
  } catch {
    return { count: 0, bytes: 0 }
  }
  let bytes = 0
  for (const name of names) {
    try { bytes += fs.statSync(path.join(dir, name)).size } catch { /* 忽略 */ }
  }
  return { count: names.length, bytes }
}

// ─── src/host/audit-log.js ───────────────────────────────────────
/**
 * 特权操作的留痕（append-only JSONL）。STANDARD §3.7.1 要求对「任意代码执行 /
 * shell / HTTP 写 / patch·profile·package.json 重写 / 改官方文件」这五类做四件套：
 * **auth + 显式确认 + 回滚 + 审计**。本插件三件齐（`requestRejection` 鉴权、
 * `confirmBox` 确认、导入前写 `backups/`），**审计一直缺**：打开器被改过、
 * 某个条目被「打开」过几十次、导入覆盖了多少条 —— 全靠 console 那几行，
 * 进程一重启就没了。用户来问「昨天那个打开方式是谁加的」时手上什么都没有。
 *
 * 为什么是 JSONL 而不是又一个 state 字段：这个文件的第一用途是「人去看」和
 * 「事后 grep」，追加写比 schema 迁移便宜；而且它不能和 state.json 共用一个
 * 文件 —— 那个文件的每次保存都会整份重写，混进来会把审计冲掉。
 *
 * 为什么拆成几个小工厂：`code-quality` 盯「超过 150 行的函数」，一个函数
 * 写完 160 行直接判红。拆的是「写 / 轮转 / 读」三件本来就能分开说清的事。
 */

/** 默认保留行数。超出后只保留最近一半 + 一条轮转标记。 */
const AUDIT_MAX_LINES = 2000
/** 轮转时保留的行数（最近的那一段）。 */
const AUDIT_KEEP_LINES = 1000
/** 轮转标记的 action 名。读的时候据此判断「文件被重写过」。 */
const AUDIT_ROTATE = '__rotate__'

/**
 * 哪些动作算「特权操作」。
 *
 * 判据不是「它会不会写盘」，而是「它能不能让用户的机器做点什么，或者
 * 不可逆地盖掉用户已有的东西」：
 *   · open / reveal —— 拉起用户配置里的任意程序或资源管理器，是代码执行面；
 *   · pick          —— 弹系统文件对话框，会短暂阻塞宿主；
 *   · import/apply / import —— 唯一「外部数据直接进来」的入口，会覆盖条目。
 * `settings` / `filter` / `export` 不进来：它们只动本插件自己的偏好或读。
 */
const PRIVILEGED = new Set(['open', 'reveal', 'pick', 'import/apply', 'import'])

/** 读整个文件并按行切开。文件不存在时返回空数组（第一次写之前是正常的）。 */
function readLines(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.length > 0)
  } catch {
    return []
  }
}

/** 解析一行；坏行返回 null（调用方负责把它记进 `tornLines`）。 */
function parseLine(line) {
  try {
    const v = JSON.parse(line)
    return v && typeof v === 'object' ? v : null
  } catch {
    return null
  }
}

/**
 * 轮转：只留最近 keepLines 行，并在开头写一条轮转标记。
 *
 * 标记里带 `fromSeq` —— 读的时候「首条 seq 跳变且没有轮转标记」就能判定成
 * 「这个文件被别人重写过」，而不是我们自己轮转的（§3.5.3 要求增量统计能
 * 发现日志被重写/截短；只看行数变少不够，轮转也会让行数变少）。
 */
function rotateFile(file, keepLines, seq) {
  const lines = readLines(file)
  if (lines.length <= keepLines) return { rotated: false }
  const kept = lines.slice(lines.length - keepLines)
  const firstKept = parseLine(kept[0])
  const marker = JSON.stringify({
    seq,
    at: new Date().toISOString(),
    action: AUDIT_ROTATE,
    fromSeq: firstKept && typeof firstKept.seq === 'number' ? firstKept.seq : null,
    kept: keepLines,
  })
  try {
    // 轮转是「整份重写」，必须走原子写（同目录临时文件 → fsync → rename）。
    // 不自己拼 tmp + rename：那只是「目录项换了个指针」，内容没落盘，断电后
    // 审计文件会变成半截 —— 而它恰好是唯一能说清发生什么的东西。
    writeTextAtomic(file, marker + '\n' + kept.join('\n') + '\n')
  } catch (err) {
    console.warn('[resource-nav] 审计日志轮转失败：' + (err && err.message ? err.message : String(err)))
    return { rotated: false }
  }
  return { rotated: true }
}

/**
 * 读最近的记录。
 *
 * `stats.torn` 是解析失败的坏行条数（进程被杀在写一半时会出现），
 * `tornLines` 保留它们的前 120 字符 —— **坏行不丢**，否则「审计文件坏了」
 * 这件事会被读路径静默抹平。
 */
function readFrom(file, state, limit) {
  const lines = readLines(file)
  const entries = []
  const tornLines = []
  for (const line of lines) {
    const rec = parseLine(line)
    if (rec) entries.push(rec)
    else tornLines.push(line.slice(0, 120))
  }
  const rotations = entries.filter((e) => e.action === AUDIT_ROTATE).length
  const stats = {
    file,
    lines: lines.length,
    records: entries.length,
    firstSeq: entries.length ? entries[0].seq : 0,
    lastSeq: entries.length ? entries[entries.length - 1].seq : 0,
    rotations,
    torn: tornLines.length,
    tornLines,
    rewritten: false,
    shrunk: false,
  }
  const last = state.lastStats
  if (last) {
    const jumped = stats.firstSeq > last.firstSeq
    if (jumped && rotations === last.rotations) stats.rewritten = true
    if (stats.lines < last.lines && rotations === last.rotations && !jumped) stats.shrunk = true
  }
  state.lastStats = { lines: stats.lines, firstSeq: stats.firstSeq, rotations }

  const n = Number(limit) > 0 ? Number(limit) : 100
  return { entries: entries.slice(Math.max(0, entries.length - n)), stats }
}

/** seq 从磁盘上接着数，不重置 —— 否则重启之后同一条记录会有两个 seq。 */
function currentSeq(state, file) {
  if (state.seq !== null) return state.seq
  let max = 0
  for (const line of readLines(file)) {
    const rec = parseLine(line)
    if (rec && typeof rec.seq === 'number' && rec.seq > max) max = rec.seq
  }
  state.seq = max
  return max
}

/**
 * 追加一条。
 *
 * `entry.action` 必填（没有它这条记录事后无法归类），其余字段随意。
 * 返回写入的那条（含分配好的 seq 与 at），失败返回 null。
 */
function appendTo(file, state, maxLines, keepLines, entry) {
  const src = entry && typeof entry === 'object' ? entry : { action: String(entry || '') }
  const before = readLines(file).length
  state.seq = currentSeq(state, file) + 1
  const rec = Object.assign({}, src, {
    seq: state.seq,
    at: new Date().toISOString(),
    action: String(src.action || 'unknown'),
  })

  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    // 追加一行。单进程、单行、小于 PIPE_BUF 的 append 在 Windows 与 POSIX 上
    // 都是原子的；这里不引 writeTextAtomic（那是「整份重写」才需要的）。
    fs.appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8')
  } catch (err) {
    // 审计失败不能把业务操作弄挂 —— 但要有痕迹，否则「审计悄悄坏了」比没有更糟。
    console.warn('[resource-nav] 审计日志写入失败：' + (err && err.message ? err.message : String(err)))
    return null
  }

  if (before + 1 > maxLines) rotateFile(file, keepLines, state.seq)
  return rec
}

/**
 * 创建一个审计日志对象。
 *
 * @param {{file:string, maxLines?:number, keepLines?:number}} opts
 */
function createAuditLog(opts = {}) {
  const file = String(opts.file || '')
  const maxLines = Number(opts.maxLines) > 0 ? Number(opts.maxLines) : AUDIT_MAX_LINES
  const keepLines = Number(opts.keepLines) > 0 ? Number(opts.keepLines) : AUDIT_KEEP_LINES
  // 内存里只记「上次读到什么样 + 分配过最大 seq」，两个都是进程内的临时态。
  const state = { seq: null, lastStats: null }

  return {
    file,
    append: (entry) => appendTo(file, state, maxLines, keepLines, entry),
    read: (limit = 100) => readFrom(file, state, limit),
    /** 只给测试用：把内存里的状态清掉，模拟「换了个进程」。 */
    _reset() {
      state.seq = null
      state.lastStats = null
    },
    stats() {
      return readFrom(file, state, 0).stats
    },
  }
}

/**
 * 只保留「能事后回答是谁干了什么」的那几个标量。
 *
 * 有意**不记录内容**：请求体里可能是用户的整份资源库（导入），把它写进
 * 审计文件等于把数据抄一遍，而且文件会瞬间涨到几十 MB。这里只留计数。
 */
function summarizeTarget(body) {
  if (!body || typeof body !== 'object') return null
  const out = {}
  if (typeof body.id === 'string') out.id = body.id.slice(0, 80)
  if (typeof body.kind === 'string') out.kind = body.kind.slice(0, 24)
  if (typeof body.type === 'string') out.type = body.type.slice(0, 24)
  if (typeof body.mode === 'string') out.mode = body.mode.slice(0, 16)
  if (Number.isInteger(body.openerIndex)) out.openerIndex = body.openerIndex
  if (body.dryRun === true) out.dryRun = true
  const doc = body.doc || body.state
  if (doc && typeof doc === 'object') {
    if (Array.isArray(doc.items)) out.items = doc.items.length
    if (Array.isArray(doc.nodes)) out.nodes = doc.nodes.length
  }
  if (Array.isArray(body.nodeIds)) out.nodeIds = body.nodeIds.length
  if (Array.isArray(body.itemIds)) out.itemIds = body.itemIds.length
  return Object.keys(out).length ? out : null
}

/**
 * 「是谁」。
 *
 * 这个插件的鉴权只有一道 cookie（`connection.requestRejection`），拿不到
 * 用户名；所以「是谁」只能落到「从哪来的」：loopback 还是局域网。
 * 刻意**不记 IP**：本机跑的场景里它恒为 127.0.0.1，写进去只是噪音，
 * 而一旦被反代，IP 也可能是代理的 —— 记一个不说明任何事的字段，
 * 会让人误以为审计回答了「谁」这个问题。
 */
function actorOf(req) {
  let host = ''
  try {
    host = String((req && req.headers && req.headers.host) || '')
  } catch { host = '' }
  const authority = host.replace(/:\d+$/, '')
  const loopback =
    authority === '127.0.0.1' || authority === 'localhost' || authority === '[::1]' || authority === '::1'
  return loopback ? 'local' : 'remote'
}

// ─── src/host/self-guard.js ──────────────────────────────────────
/**
 * 插件自保护：不让本插件里逃出去的异步错误带走整个 DSH。
 *
 * 为什么需要（2026-11-19 的真实事故）：
 *   集合里的 dsh-context 在 catch 分支里写 `ctx.logger.warn(...)`，而当时
 *   沙箱没提供 logger → 那句自己抛 TypeError → 这个 Promise 没人 catch
 *   → 进程级 unhandledRejection → dsh-app-boot 的 installFailLoud() 里
 *   onRejection → report() → proc.exit(1)。用户的感受是「一进去整个 DSH 就退出」。
 *   崩溃日志原文：
 *     dsh: fatal load failure: TypeError: Cannot read properties of undefined
 *       (reading 'warn')  at .../dsh-context/lib/index.js:32:21495
 *
 *   DSH 内核的逻辑（app.asar 里 installFailLoud）是刻意的：任何未捕获异常都
 *   直接退出，不做「带病运行」。插件既然跑在宿主进程里，就有义务自己兜住
 *   属于自己的那部分错误 —— 否则一个拼错的服务名就能让用户丢掉整个会话。
 *
 * 边界（很重要）：
 *   · 只吞**堆栈指向本插件目录**的错误。别人的错误一律原样抛回去，
 *     不能替 DSH 或别的插件做决定。
 *   · 拿不到堆栈时按「可能是自己的」处理（和 crash-guard 的取舍一致：
 *     宁可多记一条日志，也不要因为判不出来就放它去杀进程）。
 *   · 这不是隔离。内存泄漏、死循环、改全局状态仍然会影响 DSH。
 */

/** 把路径归一成可以互相比较的形状（盘符大小写、分隔符、URL 编码都要抹平） */
function norm(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/^file:\/\/\/?/i, '')
    .replace(/%20/gi, ' ')
    .toLowerCase()
}

/**
 * 这条错误的堆栈里有没有本插件的文件？
 * @param {unknown} err
 * @param {string} pluginDir 本插件根目录（绝对路径）
 */
function looksLikeMine(err, pluginDir) {
  const stack = err && err.stack ? String(err.stack) : ''
  const hint = norm(pluginDir)
  // 没有堆栈、或者没有自己的路径可比 —— 保守认定为「可能是自己的」。
  // 反过来（当成别人的）会让它冒到进程级，代价是整个 DSH 退出。
  if (!stack || !hint) return true
  return norm(stack).includes(hint)
}

/**
 * 造两个处理器（不挂到进程上）。
 *
 * 单独拆出来是为了可测：`process.emit('uncaughtException', ...)` 会连带
 * 喂给 node:test 自己的进程级监听器，把整个测试进程标记成失败 —— 那种
 * 测试既验不了东西，又会污染别的用例。所以逻辑放在这里，挂载在
 * installSelfGuard 里做。
 *
 * @param {object} opts
 * @param {string} opts.pluginDir 本插件根目录
 * @param {(err: unknown, type: string) => void} [opts.onError] 记账用
 */
function makeGuard(opts = {}) {
  const { pluginDir, onError } = opts
  if (!pluginDir) throw new Error('installSelfGuard 需要 pluginDir')

  const handler = (type) => (err) => {
    if (!looksLikeMine(err, pluginDir)) throw err
    // 走到这里说明是我们自己的锅。记一笔，把请求/定时器丢掉，但进程继续活。
    try {
      const msg = err && (err.message || String(err))
      console.error('[dsh-resource-nav] 拦住一个本插件逃出来的 ' + type + '（已忽略，DSH 继续运行）：' + msg)
      if (typeof onError === 'function') onError(err, type)
    } catch {
      /* 记账本身炸了也不能再抛 —— 那会把刚才吞掉的错误又还给进程 */
    }
  }

  return { onException: handler('uncaughtException'), onRejection: handler('unhandledRejection') }
}

/**
 * 同一个插件目录只挂一对监听器，多个 apply / 多次 mount 共享，按引用计数摘除。
 *
 * 为什么必须共享（实测踩到的）：
 *   测试里每 mount 一次 Panel 就 apply 一次，各自挂一对监听器 ——
 *   跑到第 6 个用例就冒出
 *     MaxListenersExceededWarning: 11 uncaughtException listeners added to [process]
 *   真实宿主里虽然每次卸载都用 ctx.effect 摘掉，但热重载时「新的 apply 早于
 *   旧的 dispose」是常态（模块图换掉的那一刻两条路径都在跑）。监听器一多，
 *   同一个错误会被记好几次账，摘除也会互相踩。
 *
 * 共享之后：第一个要装上，最后一个摘掉，中间的都是加计数。
 *
 * @type {Map<string, {count: number, onException: Function, onRejection: Function, onError: Set<Function>}>}
 */
const mounted = new Map()

function keyOf(pluginDir) {
  return norm(pluginDir)
}

/**
 * 装上进程级兜底。返回一个卸载函数 —— 必须交给 ctx.effect，
 * 否则插件卸载后监听器留在进程里，会一直吃别人的错误。
 *
 * @param {object} opts
 * @param {string} opts.pluginDir 本插件根目录
 * @param {(err: unknown, type: string) => void} [opts.onError] 记账用
 */
function installSelfGuard(opts = {}) {
  const { pluginDir, onError } = opts
  if (!pluginDir) throw new Error('installSelfGuard 需要 pluginDir')

  const key = keyOf(pluginDir)
  let entry = mounted.get(key)

  if (!entry) {
    // 记账函数做成扇出：同一个目录可能被多个 apply 同时装着，
    // 每个都想记自己那一笔，但进程上只该有一对监听器。
    const sinks = new Set()
    const guard = makeGuard({
      pluginDir,
      onError: (err, type) => {
        for (const fn of sinks) {
          try {
            fn(err, type)
          } catch {
            /* 一个记账者炸了不该连累别的，见 makeGuard 同样的取舍 */
          }
        }
      },
    })
    entry = { count: 0, guard, sinks }
    process.on('uncaughtException', guard.onException)
    process.on('unhandledRejection', guard.onRejection)
    mounted.set(key, entry)
  }

  entry.count += 1
  if (typeof onError === 'function') entry.sinks.add(onError)

  let removed = false
  return function uninstall() {
    if (removed) return
    removed = true
    if (typeof onError === 'function') entry.sinks.delete(onError)
    entry.count -= 1
    if (entry.count > 0) return
    // 最后一个走了才摘 —— 中间的卸载只减计数，不动进程
    process.removeListener('uncaughtException', entry.guard.onException)
    process.removeListener('unhandledRejection', entry.guard.onRejection)
    mounted.delete(key)
  }
}

/** 仅供测试：当前挂着几对监听器 */
function mountedGuardCount() {
  return mounted.size
}

// ─── src/host.js ─────────────────────────────────────────────────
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

export const name = 'dsh-resource-nav'
export const ROUTE = '/resource-nav'

/**
 * 本插件的根目录。自保护要拿它去比对崩溃堆栈里是不是自己的文件，
 * 所以必须在模块加载期就算准 —— 到 apply 里再算也可以，但 import.meta.url
 * 是常量，没有理由拖到后面。
 */
const PATH_OF_THIS_PLUGIN = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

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
function runPlan(plan) {
  return new Promise((resolve) => {
    if (!plan || !plan.ok) return resolve({ ok: false, error: plan?.error || '无法打开' })
    // windowsHide 必须是 false —— 这里打开的是**用户自己的程序**，其中
    // cmd.exe / powershell.exe 是控制台程序。windowsHide:true 会给子进程
    // 加 CREATE_NO_WINDOW：进程**确实起来了**，但没有窗口、没有控制台，
    // 用户看到的是「点了没反应」。而 tasklist 里能看到它、exit 也正常，
    // 所以这 bug 从进程层面完全看不出来。
    //
    // env 用 userProgramEnv() 而不是 minimalChildEnv()：用户点开的可能是
    // `nacos.bat`，它第一行就查 `%JAVA_HOME%\bin\java.exe`，还依赖
    // 一大堆 java / maven / git 的变量。给最小白名单 = 静默坏掉。
    const opts = { windowsHide: false, detached: true, stdio: 'ignore', env: userProgramEnv() }
    try {
      const child = execFile(plan.file, plan.args, opts, (err) => {
        // detached 之后这个回调一般不会来；来了也只是「启动失败」，不是「应用退出了」
        if (err && err.code === 'ENOENT') resolve({ ok: false, error: `找不到程序 ${plan.file}` })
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

const __default__ = {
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

    const state = () => {
      const s = store.load()
      return {
        ...s,
        stats: statsOf(s),
        tags: tagStats(s.items),
        flatNodes: flattenTree(s.nodes),
        platform,
        schemaVersion: SCHEMA_VERSION,
      }
    }

    const handler = async (req, res) => {
      const rejection = requestRejection(ctx, req)
      if (rejection) return sendJson(res, rejection, { error: '未授权' })

      const url = new URL(req.url, 'http://placeholder')
      const route = routeNameOf(url)
      const q = url.searchParams
      const method = (req.method || 'GET').toUpperCase()
      const isPrivileged = PRIVILEGED.has(route) && method === 'POST'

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
          return sendJson(res, 200, state())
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
          if (r.error) return sendJson(res, 400, { error: r.error })
          return sendJson(res, 200, r)
        }

        if (method === 'GET' && route.startsWith('asset/')) {
          // 把图原样吐回去。前端直接用 `<img src="resource-nav/asset/xxx.png">`，
          // 集合里的资源改写器会把相对地址补成完整的代理地址（见 workbench-hub
          // 的 installResourceRewriter）—— 所以这里**只能是 GET + 相对前缀**，
          // 换成 fetch + blobURL 在集合里会拿不到图。
          const name = route.slice('asset/'.length)
          const hit = readAsset(dir, name)
          if (!hit) return sendJson(res, 404, { error: '没有这张图：' + name })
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
          return sendJson(res, 200, { dir: assetDirOf(dir), ...assetStats(dir), items: cur.items.length })
        }

        if (method === 'POST' && route === 'asset/sweep') {
          // 手动清「没人引用的图」。**不做成自动清理**：删条目可能只是误操作，
          // 下一秒从备份导回来图就没了。清之前先备份一份库，和别的会动数据的
          // 动作一个规矩。
          const cur = store.load()
          const r = sweepAssets(dir, cur.items)
          return sendJson(res, 200, { ...state(), swept: r })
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
          if (picking) return sendJson(res, 409, { error: '已经有一个选择窗口开着了，先在那边选完' })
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
            return sendJson(res, 200, r)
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
          const list = candidatesFor({ platform, type, target, learned })
          return sendJson(res, 200, {
            platform,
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
            return sendJson(res, 200, { exists: null })
          }
          let exists = false
          try {
            exists = fs.existsSync(target)
          } catch {
            exists = false
          }
          return sendJson(res, 200, { exists })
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
          return sendJson(res, 200, { exists })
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
            return sendJson(res, 200, state())
          }

          if (body.id) {
            const i = list.findIndex((it) => it.id === body.id)
            if (i === -1) return sendJson(res, 404, { error: '条目不存在' })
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
                return sendJson(res, 409, {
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
            return sendJson(res, 200, state())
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
              return sendJson(res, 409, {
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
          return sendJson(res, 200, { ...state(), createdId: created.id })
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
          if (!ids.length) return sendJson(res, 400, { error: '没有勾选任何条目' })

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
          return sendJson(res, 200, {
            ...state(),
            deleted: removed,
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
                return sendJson(res, 409, { error: '这个分组里还有内容', needCascade: true })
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
            return sendJson(res, 200, state())
          }

          if (body.id && !body.name) {
            return sendJson(res, 400, { error: '分组名不能为空' })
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
            return sendJson(res, 200, state())
          }

          const node = makeNode(body, cur.nodes, { now: new Date().toISOString() })
          store.save({ ...cur, nodes: [...cur.nodes, node] })
          return sendJson(res, 200, { ...state(), createdId: node.id })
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
            return sendJson(res, 404, { error: '没有这个分组：' + body.id })
          }
          const nodes = moveNode(cur.nodes, body.id, parentId)
          const index = Number.isFinite(body.index) ? Math.max(0, Math.floor(body.index)) : null
          if (index == null) {
            store.save({ ...cur, nodes })
            return sendJson(res, 200, state())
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
          return sendJson(res, 200, state())
        }

        if (method === 'POST' && route === 'item/move') {
          // 条目拖到别的分组，或同组内调整 order。
          // index 的语义同 node/move：跨组拖动落到「某个条目的上/下边缘」时，
          // 意思是「移进那个分组，并排在那一条前面/后面」，光给 nodeId 只能落到末尾。
          const body = await readBody(req)
          const cur = store.load()
          const target = cur.items.find((it) => it.id === body.id)
          if (!target) return sendJson(res, 404, { error: '没有这个条目：' + body.id })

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
            return sendJson(res, 200, state())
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
          return sendJson(res, 200, state())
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
          if (!ids.length) return sendJson(res, 400, { error: 'ids 不能为空' })

          const inGroup = new Set(cur.items.filter((it) => (it.nodeId ?? ROOT) === nodeId).map((it) => it.id))
          const unknown = ids.filter((id) => !inGroup.has(id))
          if (unknown.length) {
            return sendJson(res, 400, { error: '这些条目不在目标分组里：' + unknown.join(', ') })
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
          return sendJson(res, 200, state())
        }

        if (method === 'POST' && route === 'node/reorder') {
          // 分组拖拽排序，同 item/reorder 的理由：一次提交整层顺序，
          // 并把 order 收敛成 0..n-1，不让它无限增长。
          const body = await readBody(req)
          const cur = store.load()
          const parentId = body.parentId == null ? ROOT : String(body.parentId)
          const ids = Array.isArray(body.ids) ? body.ids.map(String) : []
          if (!ids.length) return sendJson(res, 400, { error: 'ids 不能为空' })

          const inGroup = new Set(cur.nodes.filter((n) => (n.parentId ?? ROOT) === parentId).map((n) => n.id))
          const unknown = ids.filter((id) => !inGroup.has(id))
          if (unknown.length) {
            return sendJson(res, 400, { error: '这些分组不在目标层：' + unknown.join(', ') })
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
          return sendJson(res, 200, state())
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
            if (!cmd) return sendJson(res, 400, { error: 'cmd 不能为空' })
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
                label: String(body.label || '').trim() || path.basename(cmd).replace(/\.exe$/i, ''),
                cmd,
                args: Array.isArray(body.args) ? body.args.map(String) : [],
                count: 1,
                lastAt: now,
              })
            }
            learned.openers[type] = bucket
          } else if (body.kind === 'icon') {
            const icon = String(body.icon || '').trim()
            if (!icon) return sendJson(res, 400, { error: 'icon 不能为空' })
            const hit = learned.icons.find((o) => o.icon === icon)
            if (hit) {
              hit.count = (Number(hit.count) || 1) + 1
              hit.lastAt = now
            } else {
              learned.icons.push({ icon, count: 1, lastAt: now })
            }
          } else {
            return sendJson(res, 400, { error: 'kind 只能是 opener 或 icon' })
          }

          settings.learned = learned
          store.save({ ...cur, settings })
          return sendJson(res, 200, state())
        }

        if (method === 'POST' && route === 'settings') {
          const body = await readBody(req)
          const cur = store.load()
          const settings = { ...cur.settings }
          for (const k of ['view', 'sort', 'theme', 'defaultNodeId', 'lastNode', 'scroll', 'openPanel', 'confirmOpen', 'collapsed', 'learned', 'clipMode']) {
            if (body[k] === undefined) continue
            if (k === 'clipMode') {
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
          return sendJson(res, 200, state())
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
          return sendJson(res, 200, doc)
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
          return sendJson(res, 200, plan)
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
          return sendJson(res, 200, { ...state(), repaired, applied: out.applied, counts: out.plan.counts })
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
          return sendJson(res, 200, {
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
          return sendJson(res, 200, { ...state(), repaired })
        }

        if (method === 'POST' && route === 'open') {
          const body = await readBody(req)
          const cur = store.load()
          // 目标只取自保存的记录，绝不接受请求里传来的任意路径
          const item = cur.items.find((it) => it.id === body.id)
          if (!item) return sendJson(res, 404, { error: '条目不存在' })

          const opener =
            Number.isInteger(body.openerIndex) && body.openerIndex >= 0
              ? item.openers[body.openerIndex] || null
              : Number.isInteger(item.openerIndex) && item.openerIndex >= 0
                ? item.openers[item.openerIndex] || null
                : null

          const plan = buildOpenPlan({ platform, type: item.type, target: item.target, opener })
          if (!plan.ok) return sendJson(res, 400, { error: plan.error, plan })

          if (body.dryRun) {
            return sendJson(res, 200, { ok: true, dryRun: true, command: planToCommand(plan), plan })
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
          return sendJson(res, result.ok ? 200 : 500, { ...result, command: planToCommand(plan) })
        }

        // 「在文件夹中显示」：把资源所在位置在资源管理器里选中/打开。
        // 和 open 一样，目标只取自库里存的记录，不接受请求传路径。
        if (method === 'POST' && route === 'reveal') {
          const body = await readBody(req)
          const cur = store.load()
          const item = cur.items.find((it) => it.id === body.id)
          if (!item) return sendJson(res, 404, { error: '条目不存在' })

          const plan = buildRevealPlan({ platform, type: item.type, target: item.target })
          if (!plan.ok) return sendJson(res, 400, { error: plan.error, plan })

          if (body.dryRun) return sendJson(res, 200, { ok: true, dryRun: true, command: planToCommand(plan), plan })
          const result = await runPlan(plan)
          return sendJson(res, result.ok ? 200 : 500, { ...result, command: planToCommand(plan) })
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
          return sendJson(res, 200, { items })
        }

        if (method === 'GET' && route === 'meta') {
          return sendJson(res, 200, {
            name,
            version: '0.1.0',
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
          return sendJson(res, 200, {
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
          return sendJson(res, 200, { entries: out.entries, stats: out.stats })
        }

        return sendJson(res, 404, { error: '没有这个接口：' + route, hint: '前缀是 ' + ROUTE })
      } catch (e) {
        return sendJson(res, 500, { error: e?.message || '内部错误' })
      }
    }

    // ctx.effect 会在插件卸载/热重载时自动摘掉路由
    ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: ROUTE, handler }), 'dsh-resource-nav: ' + ROUTE)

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

export default __default__
