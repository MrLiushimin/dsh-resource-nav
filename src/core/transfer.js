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

import { newId } from './ids.js'
import { dupKeyOf } from './query.js'
import { ROOT } from './tree.js'

export const EXPORT_KIND = 'resource-nav-export'
export const BOOKMARK_KIND = 'resource-nav-bookmarks'

const arr = (v) => (Array.isArray(v) ? v : [])
const s = (v) => (v == null ? '' : String(v))

/** 决策：跳过 / 覆盖 / 改名新增 */
export const DECISIONS = ['skip', 'overwrite', 'rename']

/**
 * 改名新增时用的标题：`项目笔记` → `项目笔记 (2)` → `项目笔记 (3)`
 *
 * 和 Windows 资源管理器一致：第一次撞名给 (2)，不是 (1) ——
 * 看到 `(1)` 的人会以为还有一份原始的没显示出来。
 */
export function uniqueTitle(taken, want) {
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
export function buildExportDoc(state, opt = {}) {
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
export function normalizeDoc(raw) {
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
export function planImport(target, rawDoc, opt = {}) {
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
export function applyImport(target, rawDoc, opt = {}) {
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
    // 没撞车的条目默认全收，但用户可以主动跳过其中几条 —— 导入前挑一下是正常的，
    // 一份浏览器书签几百条，谁都不想把整个收藏夹一次性灌进左栏。
    if (!it.conflict) decision = decision === 'skip' ? 'skip' : 'add'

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
