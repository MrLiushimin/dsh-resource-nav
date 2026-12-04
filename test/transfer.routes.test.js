/**
 * 导入/导出路由：可选导出、预览、逐条决策、浏览器书签。
 *
 * 这层的价值在于「接口形状」和「不会悄悄改数据」：
 *   - preview 绝不落盘
 *   - apply 必须显式给决策，默认全跳过
 *   - 导入进来的东西要能被 normalizeState 收拾干净
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { mountPlugin } from './helpers/fake-ctx.js'

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rnav-'))
}

const PRESET_IDS = ['project', 'tool', 'bookmark', 'folder', 'text', 'site', 'spare'].map((k) => 'nd_preset_' + k)

async function fresh(opts = {}) {
  const home = tmpHome()
  const p = await mountPlugin({ dshHome: home, ...opts })
  // 这个文件里所有用例都在数「我导出去/导进来几个分组」，那七个默认分组
  // 只会让数字对不上（3 变成 10），验的东西一点没变。所以这里默认清掉，
  // 想验默认分组本身去 host.routes.test.js —— 那边才有「新库长什么样」。
  //
  // 不用 opts.empty 让调用方自己写：25 个用例都固定同一套新库，写 25 遍
  // 只是噪音；调用方真要留着（目前没有）传 keepPresets:true。
  if (!opts.keepPresets) {
    for (const id of PRESET_IDS) await p.call('node', { method: 'POST', body: { id, delete: true } })
  }
  return { ...p, home, stateFile: path.join(home, 'resource-nav', 'state.json') }
}

/** 造一份有层级 + 有内容的库，返回 id 表方便断言 */
async function seed({ call }) {
  const dev = (await call('node', { method: 'POST', body: { name: '开发' } })).json.createdId
  const esp = (await call('node', { method: 'POST', body: { name: 'ESP-IDF', parentId: dev } })).json.createdId
  const web = (await call('node', { method: 'POST', body: { name: '常用网站' } })).json.createdId
  const gh = (await call('item', { method: 'POST', body: { type: 'url', title: 'GitHub', target: 'https://github.com', nodeId: dev } })).json.createdId
  const docs = (await call('item', { method: 'POST', body: { type: 'url', title: 'ESP 文档', target: 'https://docs.espressif.com', nodeId: esp } })).json.createdId
  const mdn = (await call('item', { method: 'POST', body: { type: 'url', title: 'MDN', target: 'https://developer.mozilla.org', nodeId: web } })).json.createdId
  return { dev, esp, web, gh, docs, mdn }
}

test('POST export/select：只勾一个分组，带上子树，别处的不带', async () => {
  const ctx = await fresh()
  const ids = await seed(ctx)
  const r = await ctx.call('export/select', { method: 'POST', body: { nodeIds: [ids.dev], itemIds: [] } })
  assert.equal(r.status, 200)
  assert.equal(r.json.kind, 'resource-nav-export')
  assert.equal(r.json.scope, 'partial')
  assert.deepEqual(r.json.nodes.map((n) => n.name).sort(), ['ESP-IDF', '开发'])
  assert.deepEqual(r.json.items.map((i) => i.title).sort(), ['ESP 文档', 'GitHub'])
})

test('POST export/select：什么都不传 = 全量', async () => {
  const ctx = await fresh()
  await seed(ctx)
  const r = await ctx.call('export/select', { method: 'POST', body: {} })
  assert.equal(r.json.scope, 'all')
  assert.equal(r.json.nodes.length, 3)
  assert.equal(r.json.items.length, 3)
})

test('GET export 仍然可用（全量备份那条老路不能被破坏）', async () => {
  const ctx = await fresh()
  await seed(ctx)
  const r = await ctx.call('export')
  assert.equal(r.status, 200)
  assert.equal(r.json.nodes.length, 3)
})

test('POST import/preview：只算不写，存档文件一个字节都不变', async () => {
  const ctx = await fresh()
  await seed(ctx)
  const before = fs.readFileSync(ctx.stateFile, 'utf8')
  const doc = (await ctx.call('export')).json
  const r = await ctx.call('import/preview', { method: 'POST', body: { doc } })
  assert.equal(r.status, 200)
  assert.equal(r.json.counts.conflicts, 3)
  assert.equal(r.json.counts.mergedNodes, 3)
  assert.equal(fs.readFileSync(ctx.stateFile, 'utf8'), before, '预览不许落盘')
})

test('POST import/apply：默认全跳过，库里条数不变', async () => {
  const ctx = await fresh()
  await seed(ctx)
  const doc = (await ctx.call('export')).json
  const before = (await ctx.call('state')).json.items.length
  const r = await ctx.call('import/apply', { method: 'POST', body: { doc } })
  assert.equal(r.status, 200)
  assert.equal(r.json.applied.skipped, 3)
  assert.equal(r.json.items.length, before)
})

test('POST import/apply：逐条决策 skip / overwrite / rename 都生效', async () => {
  const ctx = await fresh()
  const ids = await seed(ctx)
  const doc = (await ctx.call('export')).json
  const plan = (await ctx.call('import/preview', { method: 'POST', body: { doc } })).json
  const gh = plan.items.find((x) => x.title === 'GitHub')
  const mdn = plan.items.find((x) => x.title === 'MDN')

  // 改一下文档里的标题，好确认 overwrite 真的把内容换掉了
  doc.items.find((i) => i.title === 'GitHub').title = 'GitHub 新'
  const r = await ctx.call('import/apply', {
    method: 'POST',
    body: { doc, decisions: { [gh.docId]: 'overwrite', [mdn.docId]: 'rename' } },
  })
  assert.equal(r.status, 200)
  assert.equal(r.json.applied.overwritten, 1)
  assert.equal(r.json.applied.renamed, 1)
  assert.equal(r.json.applied.skipped, 1)
  const got = r.json.items.find((i) => i.id === ids.gh)
  assert.equal(got.title, 'GitHub 新')
  assert.ok(r.json.items.some((i) => i.title === 'MDN (2)'))
  assert.ok(r.json.items.some((i) => i.title === 'MDN'), '原那条要留着')
})

test('POST import/apply：同名合并只认同一个父分组下的同名，不跨层瞎合并', async () => {
  const ctx = await fresh()
  await seed(ctx)
  const doc = (await ctx.call('export')).json
  const inbox = (await ctx.call('node', { method: 'POST', body: { name: '收件箱' } })).json.createdId
  const r = await ctx.call('import/apply', {
    method: 'POST',
    body: { doc, parentId: inbox, decisions: Object.fromEntries(doc.items.map((i) => [i.id, 'rename'])) },
  })
  assert.equal(r.status, 200)
  // 根下已有「开发」，但这次要导到「收件箱」下：名字一样也不是同一个位置，
  // 合并会让用户以为东西丢了（明明导进去了，却在收件箱里找不到分组）
  const devs = r.json.nodes.filter((n) => n.name === '开发')
  assert.equal(devs.length, 2)
  assert.ok(devs.some((n) => n.parentId === null), '原来那个还在根下')
  assert.ok(devs.some((n) => n.parentId === inbox), '新导入的那个在收件箱下')
})

test('POST import/apply：同名合并不动原有分组的图标和备注', async () => {
  const ctx = await fresh()
  const g = (await ctx.call('node', { method: 'POST', body: { name: '开发', icon: '🛠', note: '我的老备注' } })).json.createdId
  await ctx.call('item', { method: 'POST', body: { type: 'url', title: 'A', target: 'https://a.example', nodeId: g } })
  const doc = (await ctx.call('export')).json
  doc.nodes[0].icon = '💥'
  doc.nodes[0].note = '备份里的备注'
  const r = await ctx.call('import/apply', { method: 'POST', body: { doc } })
  assert.equal(r.status, 200)
  const after = r.json.nodes.find((n) => n.id === g)
  assert.equal(after.icon, '🛠', '用户只是想把条目导回来，不是想被备份覆盖外观')
  assert.equal(after.note, '我的老备注')
})

test('POST import/apply：空库 + 目标分组，文档顶层分组真的挂进去', async () => {
  const ctx = await fresh()
  // 空库
  const doc = {
    nodes: [{ id: 'a', name: '甲', parentId: null, order: 0 }],
    items: [{ id: 'x', type: 'url', title: '甲里的', target: 'https://a.example', nodeId: 'a' }],
  }
  const inbox = (await ctx.call('node', { method: 'POST', body: { name: '收件箱' } })).json.createdId
  const r = await ctx.call('import/apply', { method: 'POST', body: { doc, parentId: inbox } })
  assert.equal(r.status, 200)
  const jia = r.json.nodes.find((n) => n.name === '甲')
  assert.equal(jia.parentId, inbox)
  assert.equal(r.json.items.find((i) => i.title === '甲里的').nodeId, jia.id)
})

test('POST import/apply：宽进严出 —— 脏数据进来，落盘后没有悬空引用', async () => {
  const ctx = await fresh()
  const doc = {
    nodes: [{ id: 'a', name: '甲', parentId: '不存在', order: 0 }],
    items: [
      { id: 'x', type: 'url', title: '无主条目', target: 'https://a.example', nodeId: '也没了' },
      { id: 'y', type: 'url', title: '有主', target: 'https://b.example', nodeId: 'a', openerIndex: 99 },
    ],
  }
  const r = await ctx.call('import/apply', { method: 'POST', body: { doc } })
  assert.equal(r.status, 200)
  // applyImport 在动手之前就把悬空的父子关系改成了「挂根」，
  // 所以轮不到 normalizeState 去修 —— 但结果必须干净。
  for (const it of r.json.items) {
    assert.ok(it.nodeId === null || r.json.nodes.some((n) => n.id === it.nodeId), '不许留悬空的 nodeId')
  }
  for (const n of r.json.nodes) {
    assert.ok(n.parentId === null || r.json.nodes.some((p) => p.id === n.parentId), '不许留悬空的 parentId')
  }
  assert.ok(Array.isArray(r.json.repaired), '无论如何都要有 repaired 字段（可能为空数组）')
})

test('POST import/apply：openerIndex 越界会被收拾掉，不留一个点了必然失败的打开方式', async () => {
  const ctx = await fresh()
  // 绕开 applyImport 的清洗，直接写一份越界的存档，验 normalizeState 在落盘前那一关真的在跑
  const good = (await ctx.call('export')).json
  const doc = {
    ...good,
    items: [{ id: 'z', type: 'url', title: '越界', target: 'https://z.example', nodeId: null, openers: [], openerIndex: 5 }],
  }
  const r = await ctx.call('import/apply', { method: 'POST', body: { doc } })
  assert.equal(r.status, 200)
  assert.equal(r.json.items[0].openerIndex, null)
})

test('POST import/bookmarks：解析 + 预览一步到位，不落盘', async () => {
  const ctx = await fresh()
  const before = fs.existsSync(ctx.stateFile) ? fs.readFileSync(ctx.stateFile, 'utf8') : ''
  const html = `<DL><p>
    <DT><H3>书签栏</H3>
    <DL><p>
      <DT><A HREF="https://github.com">GitHub</A>
      <DT><H3>开发</H3>
      <DL><p>
        <DT><A HREF="https://developer.mozilla.org">MDN</A>
      </DL><p>
    </DL><p>
  </DL><p>`
  const r = await ctx.call('import/bookmarks', { method: 'POST', body: { html } })
  assert.equal(r.status, 200)
  assert.equal(r.json.parsed.bookmarks, 2)
  assert.equal(r.json.plan.counts.nodes, 2, '书签栏 + 开发')
  assert.equal(r.json.plan.counts.items, 2)
  const after = fs.existsSync(ctx.stateFile) ? fs.readFileSync(ctx.stateFile, 'utf8') : ''
  assert.equal(after, before, '解析只算不写')
})

test('POST import/bookmarks：能指定父分组', async () => {
  const ctx = await fresh()
  const box = (await ctx.call('node', { method: 'POST', body: { name: '收件箱' } })).json.createdId
  const html = '<DL><p><DT><H3>书签栏</H3><DL><p><DT><A HREF="https://a.example">A</A></DL><p></DL><p>'
  const r = await ctx.call('import/bookmarks', { method: 'POST', body: { html, parentId: box, withDoc: true } })
  assert.equal(r.status, 200)
  const bar = r.json.plan.nodes.find((n) => n.name === '书签栏')
  assert.equal(bar.attachTo, box)
  assert.ok(r.json.doc, '要了 withDoc 才回文档（默认不占带宽）')
})

test('POST import/bookmarks：prefix 套一层容器', async () => {
  const ctx = await fresh()
  const html = '<DL><p><DT><H3>书签栏</H3><DL><p><DT><A HREF="https://a.example">A</A></DL><p></DL><p>'
  const r = await ctx.call('import/bookmarks', { method: 'POST', body: { html, prefix: 'Chrome 书签', withDoc: true } })
  const tops = r.json.doc.nodes.filter((n) => n.parentId === null)
  assert.equal(tops.length, 1)
  assert.equal(tops[0].name, 'Chrome 书签')
})

test('POST import/bookmarks：空 html 不炸，返回 0 条', async () => {
  const ctx = await fresh()
  const r = await ctx.call('import/bookmarks', { method: 'POST', body: { html: '' } })
  assert.equal(r.status, 200)
  assert.equal(r.json.parsed.bookmarks, 0)
  assert.equal(r.json.plan.counts.items, 0)
})

test('POST import（老接口）仍然兼容 merge / replace', async () => {
  const ctx = await fresh()
  await seed(ctx)
  const doc = (await ctx.call('export')).json
  const merge = await ctx.call('import', { method: 'POST', body: { state: doc, mode: 'merge' } })
  assert.equal(merge.status, 200)
  const replace = await ctx.call('import', { method: 'POST', body: { state: doc, mode: 'replace' } })
  assert.equal(replace.status, 200)
  assert.equal(replace.json.items.length, 3)
})
