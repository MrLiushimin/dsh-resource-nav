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

export const ROOT = null

/** 按 order / createdAt / id 稳定排序（三层兜底，任何一层相等都有下一层决胜） */
export function compareOrder(a, b) {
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
export function childrenOf(nodes, parentId = ROOT) {
  return nodes.filter((n) => (n.parentId ?? ROOT) === parentId).sort(compareOrder)
}

/** 从根到该节点的名字路径，例如 ['项目', 'ESP-IDF'] */
export function pathOf(nodes, id) {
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
export function descendantIds(nodes, id) {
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
export function selfAndDescendants(nodes, id) {
  return [id, ...descendantIds(nodes, id)]
}

/** 把 id 移到 newParentId 下；非法移动（成环 / 不存在 / 父亲是自己）抛错 */
export function moveNode(nodes, id, newParentId) {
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
export function nextOrder(nodes, parentId = ROOT, items = null) {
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
export function normalizeNodes(raw) {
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
export function flattenTree(nodes, { parentId = ROOT, depth = 0, out = [] } = {}) {
  for (const n of childrenOf(nodes, parentId)) {
    out.push({ ...n, depth })
    flattenTree(nodes, { parentId: n.id, depth: depth + 1, out })
  }
  return out
}
