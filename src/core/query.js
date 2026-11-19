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
    .sort(compareItems)
}
