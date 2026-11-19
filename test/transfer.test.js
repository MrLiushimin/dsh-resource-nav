/**
 * 导入 / 导出：可选导出、冲突预览、逐条决策。
 *
 * 这里断言的是「用户能感知的结果」，不是实现细节：
 *   - 勾一个分组就该带走整棵子树
 *   - 冲突要能数出来，决策要能生效
 *   - 改名要像资源管理器：撞一次变成「X (2)」
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  applyImport,
  buildExportDoc,
  normalizeDoc,
  planImport,
  uniqueTitle,
} from '../src/core/transfer.js'

const node = (id, name, parentId = null, order = 0) => ({ id, name, parentId, order, icon: '', note: '' })
const item = (id, title, target, nodeId = null, type = 'url', extra = {}) => ({
  id, title, target, nodeId, type, tags: [], note: '', icon: '', pinned: false, openers: [], openerIndex: null, ...extra,
})

const baseState = () => ({
  schemaVersion: 3,
  nodes: [
    node('n_dev', '开发', null, 0),
    node('n_esp', 'ESP-IDF', 'n_dev', 0),
    node('n_web', '常用网站', null, 1),
  ],
  items: [
    item('i1', 'GitHub', 'https://github.com', 'n_dev'),
    item('i2', 'ESP 文档', 'https://docs.espressif.com', 'n_esp'),
    item('i3', 'MDN', 'https://developer.mozilla.org', 'n_web'),
    item('i4', '散落的', 'D:\\loose.txt', null, 'file'),
  ],
  settings: { view: 'board', sort: 'order' },
})

describe('导出', () => {
  it('全量：不传 id 就是全都导，scope 标 all', () => {
    const { doc, counts } = buildExportDoc(baseState())
    assert.equal(doc.scope, 'all')
    assert.equal(doc.kind, 'resource-nav-export')
    assert.equal(counts.nodes, 3)
    assert.equal(counts.items, 4)
    assert.equal(counts.loose, 0)
  })

  it('只勾一个分组：连它的子分组一起走，别处的条目不带', () => {
    const { doc, counts } = buildExportDoc(baseState(), { nodeIds: ['n_dev'], itemIds: [] })
    assert.equal(doc.scope, 'partial')
    assert.deepEqual(doc.nodes.map((n) => n.name).sort(), ['ESP-IDF', '开发'])
    // 开发下 1 条 + ESP 下 1 条
    assert.equal(counts.items, 2)
    assert.deepEqual(doc.items.map((i) => i.title).sort(), ['ESP 文档', 'GitHub'])
  })

  it('勾最外层分组：三层深的孙子也要一起走（不是只走一层）', () => {
    // 只走一层的话，勾「甲」会得到甲+乙，把丙漏在库里 —— 导出的包看着完整，
    // 导到另一台机器上就少一层目录，条目还悬空。
    const st = {
      schemaVersion: 3,
      nodes: [
        node('a', '甲', null, 0),
        node('b', '乙', 'a', 0),
        node('c', '丙', 'b', 0),
        node('d', '丁', 'c', 0),
        node('other', '别的', null, 1),
      ],
      items: [item('x1', '最深处的', 'D:\\deep.txt', 'd', 'file')],
      settings: { view: 'board', sort: 'order' },
    }
    const { doc, counts } = buildExportDoc(st, { nodeIds: ['a'], itemIds: [] })
    assert.deepEqual(doc.nodes.map((n) => n.name).sort(), ['丙', '丁', '乙', '甲'].sort(), '四层要整棵带走')
    assert.equal(counts.items, 1, '最深处那条也要跟着走')
    assert.equal(doc.items[0].title, '最深处的')
  })

  it('选中的分组，其父分组没选中时，它自己升成森林根（parentId 归 null）', () => {
    const { doc } = buildExportDoc(baseState(), { nodeIds: ['n_esp'], itemIds: [] })
    assert.equal(doc.nodes.length, 1)
    assert.equal(doc.nodes[0].parentId, null, '父分组没被选，子分组要能独立成根，否则导入后悬空')
  })

  it('只勾条目：父分组没选中的条目变成游离条目（nodeId 归 null）并计数', () => {
    const { doc, counts } = buildExportDoc(baseState(), { nodeIds: [], itemIds: ['i1', 'i4'] })
    assert.equal(counts.items, 2)
    // i1 原本在「开发」下，父分组没被选 → 变成游离；
    // i4 本来就在最外层，位置没变，不算游离（loose 记的是「被提上来的」，不是「在根上的」）
    assert.equal(counts.loose, 1)
    assert.ok(doc.items.every((i) => i.nodeId === null))
  })

  it('分组被选中时它底下的条目 nodeId 保持不变', () => {
    const { doc } = buildExportDoc(baseState(), { nodeIds: ['n_web'], itemIds: [] })
    assert.equal(doc.items.length, 1)
    assert.equal(doc.items[0].nodeId, 'n_web')
  })

  it('同时勾分组和条目，重复的不会出现两次', () => {
    const { doc } = buildExportDoc(baseState(), { nodeIds: ['n_web'], itemIds: ['i3', 'i1'] })
    assert.equal(doc.items.length, 2)
    assert.equal(new Set(doc.items.map((i) => i.id)).size, 2)
  })
})

describe('导入预览', () => {
  const docOf = (state, opt) => buildExportDoc(state, opt).doc

  it('空库导入：一条冲突都没有，全部会新增', () => {
    const plan = planImport({ nodes: [], items: [] }, docOf(baseState()))
    assert.equal(plan.counts.conflicts, 0)
    assert.equal(plan.counts.nodes, 3)
    assert.equal(plan.counts.items, 4)
    assert.equal(plan.counts.mergedNodes, 0)
  })

  it('同一个库导自己：分组按同名合并，条目全部算冲突', () => {
    const st = baseState()
    const plan = planImport(st, docOf(st))
    assert.equal(plan.counts.mergedNodes, 3, '同名分组合并，不该建出第二套')
    assert.equal(plan.counts.nodes, 3)
    assert.equal(plan.counts.conflicts, 4, '四条资源都在库里了')
  })

  it('冲突里带上「库里那条」的标题和分组，界面才能告诉用户撞的是谁', () => {
    const st = baseState()
    const plan = planImport(st, docOf(st))
    const gh = plan.items.find((x) => x.title === 'GitHub')
    assert.equal(gh.conflict.kind, 'dup')
    assert.equal(gh.conflict.withId, 'i1')
    assert.equal(gh.conflict.withNodeId, 'n_dev')
  })

  it('同一份文档内部重复（导两次同一个文件）也标出来', () => {
    const doc = docOf(baseState())
    doc.items.push({ ...doc.items[0], id: 'dup-1' })
    const plan = planImport({ nodes: [], items: [] }, doc)
    const second = plan.items.find((x) => x.docId === 'dup-1')
    assert.equal(second.conflict.kind, 'dup-inside')
  })

  it('选目标分组：文档顶层的东西挂到那个分组下', () => {
    const doc = docOf(baseState())
    const target = { nodes: [node('t1', '收件箱', null, 0)], items: [] }
    const plan = planImport(target, doc, { parentId: 't1' })
    const dev = plan.nodes.find((n) => n.name === '开发')
    assert.equal(dev.attachTo, 't1')
    const esp = plan.nodes.find((n) => n.name === 'ESP-IDF')
    assert.equal(esp.attachTo, dev.resolvedId, '子分组要挂在「开发」下面，不是也挂到收件箱')
  })

  it('不选目标分组：挂到最外层', () => {
    const plan = planImport({ nodes: [], items: [] }, docOf(baseState()))
    const dev = plan.nodes.find((n) => n.name === '开发')
    assert.equal(dev.attachTo, null)
  })

  it('同名分组合并只认同一个父分组下的：跨层同名是新分组，不是合并', () => {
    // 「开发/工具」和「常用网站/工具」是两个不同的地方。
    // 如果只按名字合并，第二个「工具」会被并进第一个，条目就跑到别人家去了。
    const target = {
      nodes: [node('n_dev', '开发', null, 0), node('t_tool', '工具', 'n_dev', 0)],
      items: [],
    }
    const doc = {
      kind: 'resource-nav-export',
      scope: 'partial',
      nodes: [
        { id: 'dn_web', name: '常用网站', parentId: null, order: 0 },
        { id: 'dn_tool', name: '工具', parentId: 'dn_web', order: 0 },
      ],
      items: [{ id: 'di', type: 'url', title: '某个工具站', target: 'https://tool.example', nodeId: 'dn_tool' }],
    }
    const plan = planImport(target, doc)
    assert.equal(plan.counts.mergedNodes, 0, '「常用网站/工具」和「开发/工具」不是一个，不能算合并')
    const tool = plan.nodes.find((n) => n.name === '工具')
    assert.equal(tool.merged, false)
    assert.notEqual(tool.resolvedId, 't_tool', '不能并进「开发」底下那个工具')
  })

  it('关掉同名合并：同一个库导自己会建出第二套分组', () => {
    const st = baseState()
    const plan = planImport(st, docOf(st), { mergeNodes: false })
    assert.equal(plan.counts.mergedNodes, 0)
    assert.equal(plan.counts.nodes, 3)
  })

  it('坏文档不崩：父分组指向不存在的 id，降级成森林根', () => {
    const doc = { nodes: [{ id: 'x', name: '孤儿', parentId: 'nope' }], items: [] }
    const plan = planImport({ nodes: [], items: [] }, doc)
    assert.equal(plan.counts.nodes, 1)
    assert.equal(plan.nodes[0].attachTo, null)
  })

  it('成环的文档不卡死：两条互相指认，最多降级不会无限递归', () => {
    const doc = {
      nodes: [
        { id: 'a', name: 'A', parentId: 'b' },
        { id: 'b', name: 'B', parentId: 'a' },
      ],
      items: [],
    }
    const plan = planImport({ nodes: [], items: [] }, doc)
    assert.equal(plan.counts.nodes, 2)
  })
})

describe('导入执行', () => {
  const docOf = (state, opt) => buildExportDoc(state, opt).doc

  it('默认全跳过：什么都不选就等于什么都没导（宁可少导，不可乱盖）', () => {
    const st = baseState()
    const out = applyImport(st, docOf(st), {})
    assert.equal(out.applied.skipped, 4)
    assert.equal(out.applied.items, 0)
    assert.equal(out.state.items.length, st.items.length)
  })

  it('跳过 / 覆盖 / 改名 三种决策各自生效', () => {
    const st = baseState()
    const doc = docOf(st)
    const plan = planImport(st, doc)
    const gh = plan.items.find((x) => x.title === 'GitHub')
    const mdn = plan.items.find((x) => x.title === 'MDN')
    const out = applyImport(st, doc, {
      decisions: { [gh.docId]: 'overwrite', [mdn.docId]: 'rename' },
    })
    assert.equal(out.applied.overwritten, 1)
    assert.equal(out.applied.renamed, 1)
    assert.equal(out.applied.skipped, 2)
    // 覆盖不新增条数
    assert.equal(out.state.items.length, st.items.length + 1)
    const renamed = out.state.items.filter((x) => x.title === 'MDN (2)')
    assert.equal(renamed.length, 1, '改名要像资源管理器：第一次撞名给 (2)')
  })

  it('改名保留原条目，只多出一条带序号的新条目', () => {
    const st = baseState()
    const doc = docOf(st)
    const plan = planImport(st, doc)
    const mdn = plan.items.find((x) => x.title === 'MDN')
    const out = applyImport(st, doc, { decisions: { [mdn.docId]: 'rename' } })
    assert.equal(out.state.items.filter((x) => x.target === 'https://developer.mozilla.org').length, 2)
  })

  it('没有冲突的条目不需要决策，直接进来', () => {
    const target = { nodes: [], items: [] }
    const out = applyImport(target, docOf(baseState()), {})
    assert.equal(out.applied.items, 4)
    assert.equal(out.state.items.length, 4)
  })

  it('分组落进目标分组，条目跟着自己的分组走', () => {
    const target = { nodes: [node('t1', '收件箱', null, 0)], items: [] }
    const out = applyImport(target, docOf(baseState()), { parentId: 't1' })
    const dev = out.state.nodes.find((n) => n.name === '开发')
    assert.equal(dev.parentId, 't1')
    const esp = out.state.nodes.find((n) => n.name === 'ESP-IDF')
    assert.equal(esp.parentId, dev.id)
  })

  it('导入的条目 order 从目标分组末尾接着排，不会插到原有内容前面', () => {
    const target = {
      nodes: [],
      items: [
        item('old1', '旧的', 'D:\\a.txt', null, 'file', { order: 0 }),
        item('old2', '也旧的', 'D:\\b.txt', null, 'file', { order: 1 }),
      ],
    }
    const out = applyImport(target, docOf(baseState()), {})
    // 只有落在同一层（这里是最外层）的才谈得上先后。
    // 分到别的分组里的条目从那个分组自己的 0 开始，不受这里影响。
    const mine = out.state.items.filter((x) => x.nodeId === null && x.id !== 'old1' && x.id !== 'old2')
    assert.ok(mine.length > 0)
    assert.ok(mine.every((x) => x.order >= 2), '新进来的必须排在原有内容之后')
  })

  it('覆盖只改内容，不动 id / nodeId / 打开次数这些身份信息', () => {
    const st = baseState()
    st.items[0] = { ...st.items[0], openCount: 7, lastOpenedAt: 'x', tags: ['mine'] }
    const doc = docOf(st)
    doc.items[0] = { ...doc.items[0], title: 'GitHub 新标题', tags: ['imported'] }
    const plan = planImport(st, doc)
    const t = plan.items.find((x) => x.conflict && x.conflict.withId === 'i1')
    const out = applyImport(st, doc, { decisions: { [t.docId]: 'overwrite' } })
    const after = out.state.items.find((x) => x.id === 'i1')
    assert.equal(after.title, 'GitHub 新标题')
    assert.equal(after.openCount, 7, '打开次数是这台机器的本地历史，不该被备份盖掉')
    assert.deepEqual(after.tags, ['imported'])
  })

  it('覆盖时那条已被删掉：退回新增，不让用户白导一次', () => {
    const st = baseState()
    const doc = docOf(st)
    const plan = planImport(st, doc)
    const t = plan.items.find((x) => x.conflict && x.conflict.withId === 'i1')
    // 模拟「预览之后那条被人删了」：目标库里已经找不到它
    const shrunk = { ...st, items: st.items.filter((x) => x.id !== 'i1') }
    const out = applyImport(shrunk, doc, { decisions: { [t.docId]: 'overwrite' } })
    assert.equal(out.state.items.filter((x) => x.target === 'https://github.com').length, 1)
  })

  it('applyImport 返回的 state 能被 normalizeState 接受（形状必须和主流程一致）', () => {
    const out = applyImport({ nodes: [], items: [] }, docOf(baseState()), {})
    assert.ok(Array.isArray(out.state.nodes))
    assert.ok(Array.isArray(out.state.items))
    for (const n of out.state.nodes) {
      assert.ok(n.id && n.name, '分组必须有 id 和 name')
      assert.ok('parentId' in n)
    }
    for (const it of out.state.items) {
      assert.ok(it.id && it.type && it.target)
      assert.ok('nodeId' in it)
    }
  })
})

describe('改名规则', () => {
  it('不撞名就原样返回', () => {
    assert.equal(uniqueTitle(['另外的'], '项目笔记'), '项目笔记')
  })
  it('撞一次给 (2)，不是 (1)', () => {
    assert.equal(uniqueTitle(['项目笔记'], '项目笔记'), '项目笔记 (2)')
  })
  it('连撞多次继续往上加', () => {
    assert.equal(uniqueTitle(['项目笔记', '项目笔记 (2)'], '项目笔记'), '项目笔记 (3)')
  })
  it('空标题也有个像样的兜底', () => {
    assert.equal(uniqueTitle([], '   '), '未命名')
  })
})

describe('normalizeDoc 的容错', () => {
  it('null / 字符串 / 数字都不炸，返回空文档', () => {
    for (const bad of [null, undefined, 'nope', 42, []]) {
      const doc = normalizeDoc(bad)
      assert.deepEqual(doc.nodes, [])
      assert.deepEqual(doc.items, [])
    }
  })
  it('没有 target 的条目丢掉（导进来也点不开）', () => {
    const doc = normalizeDoc({ items: [{ id: 'a', title: '空的' }, { id: 'b', title: '有', target: 'D:\\x' }] })
    assert.equal(doc.items.length, 1)
    assert.equal(doc.items[0].id, 'b')
  })
  it('没有 name 的分组丢掉', () => {
    const doc = normalizeDoc({ nodes: [{ id: 'a' }, { id: 'b', name: '好的' }] })
    assert.equal(doc.nodes.length, 1)
  })
})
