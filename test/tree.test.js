/**
 * tree.js —— 分组树
 *
 * 这些用例的重点不是「函数能跑」，而是几个**真会毁数据**的边界：
 * 父子成环（渲染时无限展开、页面卡死）、id 重复（合并备份后互相覆盖）、
 * 父分组被删（条目变成孤儿）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  ROOT,
  childrenOf,
  compareOrder,
  descendantIds,
  flattenTree,
  moveNode,
  nextOrder,
  normalizeNodes,
  pathOf,
  selfAndDescendants,
} from '../src/core/tree.js'

const n = (id, name, parentId = ROOT, order = 0) => ({ id, name, parentId, order, createdAt: '2026-01-01' })

test('childrenOf 只取直接子节点，并按 order 升序', () => {
  const nodes = [n('a', 'A', ROOT, 2), n('b', 'B', ROOT, 1), n('c', 'C', 'b', 0)]
  assert.deepEqual(childrenOf(nodes, ROOT).map((x) => x.id), ['b', 'a'])
  assert.deepEqual(childrenOf(nodes, 'b').map((x) => x.id), ['c'])
})

test('compareOrder 在 order 相同时逐级兜底，排序结果稳定', () => {
  const a = { id: 'x1', order: 0, createdAt: '2026-01-01T00:00:00Z' }
  const b = { id: 'x2', order: 0, createdAt: '2026-01-02T00:00:00Z' }
  assert.ok(compareOrder(a, b) < 0, '同一 order 时早创建的在前')
  assert.ok(compareOrder(b, a) > 0)
  const c = { id: 'a1', order: 0, createdAt: '2026-01-01T00:00:00Z' }
  assert.ok(compareOrder(a, c) > 0, 'order 与时间都一样时按 id')
})

test('pathOf 给出从根到节点的名字路径', () => {
  const nodes = [n('p', '项目'), n('e', 'ESP-IDF', 'p'), n('x', '深层', 'e')]
  assert.deepEqual(pathOf(nodes, 'x'), ['项目', 'ESP-IDF', '深层'])
  assert.deepEqual(pathOf(nodes, 'p'), ['项目'])
  assert.deepEqual(pathOf(nodes, '不存在'), [])
})

test('descendantIds 取全部后代，且不会被环卡死', () => {
  const nodes = [n('a', 'A'), n('b', 'B', 'a'), n('c', 'C', 'b'), n('z', 'Z')]
  assert.deepEqual(descendantIds(nodes, 'a').sort(), ['b', 'c'])
  // 故意造一个环：a→b→a，正常数据不该有，但脏数据必须不死循环
  const cyc = [n('a', 'A', 'b'), n('b', 'B', 'a')]
  const got = descendantIds(cyc, 'a')
  assert.ok(got.includes('b'))
  assert.ok(got.length <= 2, '环里不能无限追加')
})

test('selfAndDescendants 含自己，用于删除分组和「含子分组」筛选', () => {
  const nodes = [n('a', 'A'), n('b', 'B', 'a')]
  assert.deepEqual(selfAndDescendants(nodes, 'a').sort(), ['a', 'b'])
})

test('moveNode 拒绝把分组移到自己或自己的后代下面（否则成环）', () => {
  const nodes = [n('a', 'A'), n('b', 'B', 'a'), n('c', 'C')]
  assert.throws(() => moveNode(nodes, 'a', 'a'), /不能把分组移到自己下面/)
  assert.throws(() => moveNode(nodes, 'a', 'b'), /子分组/)
  assert.throws(() => moveNode(nodes, 'a', '不存在'), /目标分组不存在/)
})

test('moveNode 合法移动后 parentId 与 order 都更新', () => {
  const nodes = [n('a', 'A'), n('b', 'B'), n('c', 'C', 'a', 0)]
  const next = moveNode(nodes, 'b', 'a')
  const b = next.find((x) => x.id === 'b')
  assert.equal(b.parentId, 'a')
  assert.equal(b.order, 1, '追加到该层末尾')
  assert.equal(next.find((x) => x.id === 'c').parentId, 'a', '别的节点不受影响')
})

test('moveNode 到根用 null', () => {
  const nodes = [n('a', 'A'), n('b', 'B', 'a')]
  const next = moveNode(nodes, 'b', null)
  assert.equal(next.find((x) => x.id === 'b').parentId, ROOT)
})

test('nextOrder 只看同一层，条目和分组可以共用一套 order', () => {
  const nodes = [n('a', 'A', ROOT, 0), n('b', 'B', ROOT, 5), n('c', 'C', 'a', 9)]
  assert.equal(nextOrder(nodes, ROOT), 6)
  assert.equal(nextOrder(nodes, 'a'), 10)
  const items = [{ nodeId: ROOT, order: 7 }, { nodeId: 'a', order: 1 }]
  assert.equal(nextOrder(nodes, ROOT, items), 8)
})

test('normalizeNodes 修掉重复 id，不丢数据', () => {
  const raw = [n('dup', '一'), n('dup', '二')]
  const { nodes, repaired } = normalizeNodes(raw)
  assert.equal(nodes.length, 2, '两条都要留下')
  assert.notEqual(nodes[0].id, nodes[1].id)
  assert.match(repaired.join(), /重复/)
})

test('normalizeNodes 把孤儿/自指/成环的父分组挂回根', () => {
  const raw = [n('a', 'A', '幽灵'), n('b', 'B', 'b'), { id: 'c', name: 'C', parentId: 'd' }, { id: 'd', name: 'D', parentId: 'c' }]
  const { nodes, repaired } = normalizeNodes(raw)
  assert.equal(nodes.find((x) => x.id === 'a').parentId, ROOT)
  assert.equal(nodes.find((x) => x.id === 'b').parentId, ROOT)
  assert.ok(
    nodes.find((x) => x.id === 'c').parentId === ROOT || nodes.find((x) => x.id === 'd').parentId === ROOT,
    '环上至少有一个被挂回根，树才能收敛',
  )
  assert.ok(repaired.length >= 2)
})

test('normalizeNodes 丢弃垃圾但不炸', () => {
  const { nodes, repaired } = normalizeNodes([null, 'x', { name: '没 id' }, { id: 'ok', name: '好' }])
  assert.equal(nodes.length, 1)
  assert.equal(nodes[0].id, 'ok')
  assert.equal(repaired.length, 3)
  assert.deepEqual(normalizeNodes(undefined).nodes, [])
  assert.deepEqual(normalizeNodes('垃圾').nodes, [])
})

test('flattenTree 深度优先且带 depth，左栏直接渲染', () => {
  const nodes = [n('a', 'A', ROOT, 1), n('b', 'B', ROOT, 0), n('c', 'C', 'a', 0), n('d', 'D', 'c', 0)]
  const flat = flattenTree(nodes)
  assert.deepEqual(flat.map((x) => x.id), ['b', 'a', 'c', 'd'])
  assert.deepEqual(flat.map((x) => x.depth), [0, 0, 1, 2])
})
