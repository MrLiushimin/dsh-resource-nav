/**
 * query.js —— 筛选 / 搜索 / 标签
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { buildIndex, compareItems, filterItems, ITEM_TYPES, searchTextOf, tagStats, TYPE_LABEL } from '../src/core/query.js'

const it = (id, over = {}) => ({
  id,
  type: 'url',
  title: id,
  target: 'https://' + id + '.com',
  nodeId: null,
  tags: [],
  order: 0,
  createdAt: '2026-01-01',
  pinned: false,
  ...over,
})

test('六种类型都有中文标签', () => {
  assert.deepEqual(ITEM_TYPES, ['url', 'file', 'folder', 'app', 'text', 'cmd'])
  for (const t of ITEM_TYPES) assert.ok(TYPE_LABEL[t], t)
})

test('searchTextOf 覆盖标题/目标/备注/标签/类型中文名，且是小写', () => {
  const s = searchTextOf(
    it('a', { title: 'GitHub', target: 'https://github.com/khazix', note: '常用仓库', tags: ['开发'], type: 'url' }),
  )
  assert.ok(s.includes('github'))
  assert.ok(s.includes('github.com'))
  assert.ok(s.includes('常用仓库'))
  assert.ok(s.includes('开发'))
  assert.ok(s.includes('网址'), '类型的中文名也能搜到')
  assert.equal(s, s.toLowerCase())
})

test('关键字按空格分词，必须全部命中', () => {
  const items = [
    it('a', { title: '项目目录', target: 'D:\\项目\\esp-idf' }),
    it('b', { title: '项目文档', target: 'D:\\docs' }),
  ]
  const r1 = filterItems(items, { q: '项目' })
  assert.equal(r1.length, 2)
  const r2 = filterItems(items, { q: '项目 idf' })
  assert.deepEqual(r2.map((x) => x.id), ['a'], '两个词都要命中')
  const r3 = filterItems(items, { q: '项目 不存在的词' })
  assert.equal(r3.length, 0)
})

test('buildIndex 与不传 index 的结果一致', () => {
  const items = [it('a', { title: 'Alpha' }), it('b', { title: 'Beta' })]
  const index = buildIndex(items)
  assert.equal(index.get('a'), searchTextOf(items[0]))
  const withIndex = filterItems(items, { q: 'alp', index }).map((x) => x.id)
  const without = filterItems(items, { q: 'alp' }).map((x) => x.id)
  assert.deepEqual(withIndex, without)
})

test('标签筛选取「任一命中」', () => {
  const items = [
    it('a', { tags: ['开发', '前端'] }),
    it('b', { tags: ['设计'] }),
    it('c', { tags: [] }),
  ]
  assert.deepEqual(filterItems(items, { tags: ['开发'] }).map((x) => x.id), ['a'])
  assert.deepEqual(filterItems(items, { tags: ['开发', '设计'] }).map((x) => x.id).sort(), ['a', 'b'])
  assert.equal(filterItems(items, { tags: [] }).length, 3, '空标签 = 不筛')
})

test('类型筛选与置顶筛选', () => {
  const items = [it('a', { type: 'url' }), it('b', { type: 'file' }), it('c', { type: 'file', pinned: true })]
  assert.deepEqual(filterItems(items, { types: ['file'] }).map((x) => x.id).sort(), ['b', 'c'])
  assert.deepEqual(filterItems(items, { onlyPinned: true }).map((x) => x.id), ['c'])
  assert.equal(filterItems(items, { types: [] }).length, 3, '空类型 = 不筛')
})

test('分组筛选：含子分组 / 不含子分组 / 全部 / 根下', () => {
  const nodes = [
    { id: 'p', name: '项目', parentId: null, order: 0 },
    { id: 'e', name: 'ESP', parentId: 'p', order: 0 },
  ]
  const items = [
    it('root', { nodeId: null }),
    it('inP', { nodeId: 'p' }),
    it('inE', { nodeId: 'e' }),
  ]
  assert.deepEqual(filterItems(items, { nodeId: 'p', nodes }).map((x) => x.id).sort(), ['inE', 'inP'])
  assert.deepEqual(
    filterItems(items, { nodeId: 'p', nodes, includeChildren: false }).map((x) => x.id),
    ['inP'],
  )
  assert.equal(filterItems(items, { nodeId: '*', nodes }).length, 3, '* = 全部')
  assert.deepEqual(filterItems(items, { nodeId: null, nodes }).map((x) => x.id), ['root'])
})

test('compareItems：置顶 → order → 创建时间 → id', () => {
  const a = { id: 'a', order: 1, createdAt: '2026-01-02', pinned: true }
  const b = { id: 'b', order: 1, createdAt: '2026-01-01', pinned: false }
  assert.ok(compareItems(a, b) < 0, '置顶的永远在前')
  const c = { id: 'c', order: 0, createdAt: '2026-01-05', pinned: false }
  assert.ok(compareItems(c, b) < 0, 'order 小的在前，哪怕更晚创建')
  const d = { id: 'd', order: 1, createdAt: '2026-01-01', pinned: false }
  assert.ok(compareItems(b, d) < 0, 'order 时间都同时按 id')
})

test('筛选结果始终有序（不是数组原顺序）', () => {
  const items = [it('z', { order: 5 }), it('a', { order: 1 }), it('m', { order: 3 })]
  assert.deepEqual(filterItems(items, {}).map((x) => x.id), ['a', 'm', 'z'])
})

test('tagStats 按出现次数降序，空标签忽略', () => {
  const items = [it('a', { tags: ['x', 'y'] }), it('b', { tags: ['x'] }), it('c', { tags: ['', '  '] })]
  assert.deepEqual(tagStats(items), [
    { tag: 'x', count: 2 },
    { tag: 'y', count: 1 },
  ])
})

test('空库/缺字段不会炸', () => {
  assert.deepEqual(filterItems([], { q: 'x' }), [])
  assert.deepEqual(tagStats([]), [])
  // 缺 title/target 的脏条目：搜不到是正常的（normalizeState 会补标题），但不能抛错
  assert.doesNotThrow(() => filterItems([{ id: 'a', type: 'url' }], { q: 'a' }))
  assert.doesNotThrow(() => filterItems([{ id: 'a' }], { tags: ['x'], types: ['url'], nodes: [] }))
})
