/**
 * store.js —— 状态模型与修复
 *
 * 这组用例守的是「用户数据不能静默丢」这条线：导入畸形备份、
 * 手改 state.json 改坏了、版本升级，都必须要么修好、要么明确报错。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  emptyState,
  makeItem,
  makeNode,
  normalizeItem,
  normalizeState,
  SCHEMA_VERSION,
  statsOf,
} from '../src/core/store.js'

test('emptyState 是稳定结构，schemaVersion 对得上', () => {
  const s = emptyState()
  assert.equal(s.schemaVersion, SCHEMA_VERSION)
  // 新库自带九个一级分组 —— 第一眼看到的不是一张白纸。
  //
  // 这里断言的是「它们的 id 就是那八个预设」，不是断言节点全等于某个大对象：
  // 后者每次给预设加个字段（比如 note）都要来改一遍测试，等于把实现复述一遍。
  //
  // 「文件」是后补的（作者用了两周之后发现自己想要「目录放文件夹、文件放单个文档」
  // 这层区分）。加它的时候 order 从 0..6 变成 0..7 —— 这条断言一起红，逼人确认
  // 顺序真的是想要的那个，而不是顺手 append 到末尾。
  //
  // 「命令」同理（用户原话：「默认分组还需要有个"命令"分类」），这次是 append 到
  // 末尾、order 8 —— 老库的分组顺序存在节点自己身上，插队只影响新库，不值当。
  assert.deepEqual(
    s.nodes.map((n) => n.id),
    ['project', 'tool', 'bookmark', 'folder', 'file', 'text', 'site', 'spare', 'cmd'].map((k) => 'nd_preset_' + k),
  )
  assert.deepEqual(s.nodes.map((n) => n.name), ['项目', '工具', '书签栏', '目录', '文件', '文本', '常用网站', '备用', '命令'])
  assert.deepEqual(s.nodes.map((n) => n.order), [0, 1, 2, 3, 4, 5, 6, 7, 8])
  assert.ok(s.nodes.every((n) => n.parentId === null), '预设分组都是一级的')
  assert.deepEqual(s.items, [])
  assert.equal(s.settings.view, 'board')
  assert.equal(s.settings.theme, 'auto')
  assert.equal(s.settings.lang, 'auto', '语言默认跟随 DSH')
})

test('emptyState 不摸时钟：两份摆出来必须一模一样', () => {
  assert.deepEqual(emptyState(), emptyState())
})

test('normalizeState 对垃圾输入永远返回可用状态，不抛错', () => {
  for (const bad of [undefined, null, 0, 'x', [], { items: 'no' }]) {
    const { state } = normalizeState(bad)
    assert.equal(state.schemaVersion, SCHEMA_VERSION)
    assert.ok(Array.isArray(state.items))
    assert.ok(Array.isArray(state.nodes))
  }
})

/**
 * clipMode 的缺省值一共写在三处：emptyState、normalizeState、host 的 settings 白名单。
 * 三处写岔了就会出现「新库是 A 档、读一次盘变 B 档」「POST 一个脏值落盘的又是第三档」，
 * 而每一处单看都自洽 —— 所以在这里把「缺省必须是 rich」和「脏值只能回落 rich」
 * 一起钉住，改档位时这条会立刻红，逼人三处一起改。
 */
test('clipMode 的缺省是 rich：新库、读脏值、被手改坏都回同一档', () => {
  assert.equal(emptyState().settings.clipMode, 'rich', '新库缺省')

  for (const bad of [undefined, null, '', 0, 1, true, 'BOTH', 'Both', 'all', ['both'], { v: 'both' }]) {
    const { state } = normalizeState({ schemaVersion: SCHEMA_VERSION, settings: { clipMode: bad } })
    assert.equal(state.settings.clipMode, 'rich', '脏值 ' + JSON.stringify(bad) + ' 要回落成 rich')
  }

  for (const ok of ['rich', 'both', 'shot']) {
    const { state } = normalizeState({ schemaVersion: SCHEMA_VERSION, settings: { clipMode: ok } })
    assert.equal(state.settings.clipMode, ok, '合法档位 ' + ok + ' 不能被改掉')
  }
})

test('normalizeState 修掉「条目没有目标」和「所属分组不存在」', () => {
  const raw = {
    schemaVersion: SCHEMA_VERSION,
    nodes: [],
    items: [
      { id: 'a', type: 'url', title: '空目标', target: '' },
      { id: 'b', type: 'url', title: '有目标', target: 'https://a.com', nodeId: '幽灵分组' },
    ],
  }
  const { state, repaired } = normalizeState(raw)
  assert.deepEqual(state.items.map((x) => x.id), ['b'], '空目标的被丢，但不能把有目标的也丢')
  assert.equal(state.items[0].nodeId, null, '孤儿条目挂回根')
  assert.match(repaired.join(), /分组不存在/)
})

test('文本类型允许空目标', () => {
  const { state } = normalizeState({
    schemaVersion: SCHEMA_VERSION,
    nodes: [],
    items: [{ id: 't', type: 'text', title: '一段话', target: '' }],
  })
  assert.equal(state.items.length, 1)
})

test('id 重复时改名而不是覆盖（合并备份最容易踩的坑）', () => {
  const raw = {
    schemaVersion: SCHEMA_VERSION,
    nodes: [],
    items: [
      { id: 'dup', type: 'url', target: 'https://a.com' },
      { id: 'dup', type: 'url', target: 'https://b.com' },
    ],
  }
  const { state, repaired } = normalizeState(raw)
  assert.equal(state.items.length, 2, '两条都得在')
  assert.notEqual(state.items[0].id, state.items[1].id)
  assert.match(repaired.join(), /id 重复/)
})

test('tags 支持数组 / 逗号分隔字符串，去重去空', () => {
  assert.deepEqual(normalizeItem({ type: 'url', target: 'https://a', tags: ['x', 'x', ''] }).tags, ['x'])
  assert.deepEqual(normalizeItem({ type: 'url', target: 'https://a', tags: 'a, b，c' }).tags, ['a', 'b', 'c'])
  assert.deepEqual(normalizeItem({ type: 'url', target: 'https://a', tags: null }).tags, [])
})

test('openers 只留带 cmd 的，openerIndex 越界改回系统默认', () => {
  const raw = {
    schemaVersion: SCHEMA_VERSION,
    nodes: [],
    items: [
      {
        id: 'a',
        type: 'file',
        target: 'D:\\a.pdf',
        openers: [{ label: 'WPS', cmd: 'C:\\wps.exe' }, { label: '坏', cmd: '' }, 'xxx'],
        openerIndex: 5,
      },
    ],
  }
  const { state, repaired } = normalizeState(raw)
  assert.equal(state.items[0].openers.length, 1, '没 cmd 的被丢')
  assert.equal(state.items[0].openerIndex, null, '越界改回默认')
  assert.match(repaired.join(), /打开方式不存在/)
})

test('未知类型降级成 url，未知设置回落到默认', () => {
  const { state } = normalizeState({
    schemaVersion: SCHEMA_VERSION,
    nodes: [{ id: 'a', name: 'A' }],
    items: [{ id: 'x', type: '奇形怪状', target: 'D:\\a' }],
    settings: { view: '奇形怪状', theme: '霓虹', defaultNodeId: '不存在' },
  })
  assert.equal(state.items[0].type, 'url')
  assert.equal(state.settings.view, 'board')
  assert.equal(state.settings.theme, 'auto')
  assert.equal(state.settings.defaultNodeId, null)
})

test('makeItem 补 createdAt/updatedAt，空目标抛错', () => {
  const now = '2026-02-02T00:00:00.000Z'
  const x = makeItem({ type: 'file', target: 'D:\\a.txt', title: '票据' }, { now })
  assert.equal(x.createdAt, now)
  assert.equal(x.updatedAt, now)
  assert.equal(x.title, '票据')
  assert.throws(() => makeItem({ type: 'file', target: '  ' }, { now }), /目标不能为空/)
})

test('makeItem 没给标题时用目标当标题', () => {
  const x = makeItem({ type: 'url', target: 'https://example.com' })
  assert.equal(x.title, 'https://example.com')
})

test('makeNode 校验分组名与父分组，order 自动排到该层末尾', () => {
  const nodes = [
    { id: 'p', name: 'P', parentId: null, order: 3 },
    { id: 'c1', name: '已有子分组', parentId: 'p', order: 7 },
  ]
  const n = makeNode({ name: '子', parentId: 'p' }, nodes)
  assert.equal(n.parentId, 'p')
  assert.equal(n.order, 8, '排在该层已有兄弟之后')
  // 该层还没有孩子时从 0 开始
  assert.equal(makeNode({ name: '空层' }, nodes).order, 4, '根层接着 3 往下')
  assert.throws(() => makeNode({ name: ' ' }, nodes), /分组名不能为空/)
  assert.throws(() => makeNode({ name: 'x', parentId: '幽灵' }, nodes), /父分组不存在/)
})

test('statsOf 汇总分组/条目/标签/类型分布', () => {
  const s = {
    nodes: [{ id: 'a' }, { id: 'b' }],
    items: [
      { type: 'url', tags: ['x', 'y'] },
      { type: 'url', tags: ['x'] },
      { type: 'file', tags: [] },
    ],
  }
  const st = statsOf(s)
  assert.equal(st.nodes, 2)
  assert.equal(st.items, 3)
  assert.equal(st.tags, 2)
  assert.deepEqual(st.byType, { url: 2, file: 1 })
})
