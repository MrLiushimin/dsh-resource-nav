/**
 * 条目筛选 / 搜索 —— 纯函数。
 *
 * 搜索走「预先把候选文本拼成小写字符串再 includes」而不是每条都现拼：
 * 一览面板里条目可能是几百条，输入框每敲一个字都重算一次，
 * 现拼字符串在 500 条以上能明显感觉到卡（用户会以为面板卡死了）。
 */

import { selfAndDescendants } from './tree.js'

export const ITEM_TYPES = ['url', 'file', 'folder', 'app', 'text', 'cmd']

export const TYPE_LABEL = {
  url: '网址',
  file: '文件',
  folder: '文件夹',
  app: '应用',
  text: '文本',
  cmd: '命令',
}

/** 一条条目的可搜索文本（小写） */
export function searchTextOf(item) {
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
export function buildIndex(items) {
  const map = new Map()
  for (const it of items) map.set(it.id, searchTextOf(it))
  return map
}

/** 标签全集 + 每个标签的条目数，用于标签筛选栏 */
export function tagStats(items) {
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
export function dupKeyOf(type, target) {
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
export function findDuplicate(items, probe, { ignoreId = null } = {}) {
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
export function findDuplicateGroups(items) {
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
export function compareItems(a, b) {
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
export function compareRecent(a, b) {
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
export function filterItems(items, opt = {}) {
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
