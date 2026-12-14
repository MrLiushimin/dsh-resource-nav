/**
 * POST item/bulk —— 批量改标签 / 批量移动分组。
 *
 * 为什么要单独一套用例：这个接口是唯一一个「一次请求改多条」的写接口，
 * 它错一次就是几十条数据一起错（而且用户点完就关掉对话框了，看不见中间态）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { mountPlugin } from './helpers/fake-ctx.js'
import { PRESET_GROUPS } from '../src/core/presets.js'

// 取真表，不手抄 —— 这份清单以前漏了「文件」，加「命令」时又漏了它，
// 每次都表现为「用例莫名其妙多出一个分组」。
const PRESET_IDS = PRESET_GROUPS.map((g) => 'nd_preset_' + g.key)

async function fresh() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rnav-bulk-'))
  const p = await mountPlugin({ dshHome: home })
  for (const id of PRESET_IDS) await p.call('node', { method: 'POST', body: { id, delete: true } })
  return { ...p, home, stateFile: path.join(home, 'resource-nav', 'state.json') }
}

/** 建一个分组，返回它的 id */
async function mkNode(call, name, parentId = null) {
  const r = await call('node', { method: 'POST', body: { name, parentId } })
  assert.equal(r.status, 200, r.body)
  return r.json.createdId
}

/** 建一条资源，返回它的 id */
async function mkItem(call, title, nodeId = null, tags = []) {
  const r = await call('item', {
    method: 'POST',
    body: { type: 'url', title, target: 'https://example.com/' + encodeURIComponent(title), nodeId, tags },
  })
  assert.equal(r.status, 200, r.body)
  return r.json.createdId
}

function itemOf(snapshot, id) {
  return (snapshot.items || []).find((it) => it.id === id)
}

test('批量加标签：每条都多带上，原来的都留着', async () => {
  const { call } = await fresh()
  const a = await mkItem(call, '甲', null, ['旧'])
  const b = await mkItem(call, '乙')

  const r = await call('item/bulk', { method: 'POST', body: { ids: [a, b], tagsAdd: ['工作', '参考'] } })
  assert.equal(r.status, 200, r.body)
  assert.equal(r.json.touched, 2)

  assert.deepEqual(itemOf(r.json, a).tags, ['旧', '工作', '参考'])
  assert.deepEqual(itemOf(r.json, b).tags, ['工作', '参考'])
})

test('批量加标签：去掉首尾空格后同一个标签不会变成两条', async () => {
  const { call } = await fresh()
  const a = await mkItem(call, '甲', null, ['工作'])
  const r = await call('item/bulk', { method: 'POST', body: { ids: [a], tagsAdd: [' 工作 ', '工作'] } })
  assert.equal(r.status, 200, r.body)
  assert.deepEqual(itemOf(r.json, a).tags, ['工作'])
})

test('批量去标签：只摘掉点名的那几个，别的原样', async () => {
  const { call } = await fresh()
  const a = await mkItem(call, '甲', null, ['a', 'b', 'c'])
  const r = await call('item/bulk', { method: 'POST', body: { ids: [a], tagsRemove: ['b', 'zzz'] } })
  assert.equal(r.status, 200, r.body)
  assert.deepEqual(itemOf(r.json, a).tags, ['a', 'c'])
})

test('批量统一标签：整批替换，给空数组就是把标签全清掉', async () => {
  const { call } = await fresh()
  const a = await mkItem(call, '甲', null, ['旧1', '旧2'])
  const b = await mkItem(call, '乙', null, ['旧3'])

  const r1 = await call('item/bulk', { method: 'POST', body: { ids: [a, b], setTags: ['新'] } })
  assert.deepEqual(itemOf(r1.json, a).tags, ['新'])
  assert.deepEqual(itemOf(r1.json, b).tags, ['新'])

  const r2 = await call('item/bulk', { method: 'POST', body: { ids: [a, b], setTags: [] } })
  assert.equal(r2.status, 200, r2.body)
  assert.deepEqual(itemOf(r2.json, a).tags, [])
})

test('一次只能改一种：既有 nodeId 又有 tagsAdd → 400，且一条都没动', async () => {
  const { call } = await fresh()
  const n = await mkNode(call, '目标')
  const a = await mkItem(call, '甲', null, ['旧'])

  const r = await call('item/bulk', { method: 'POST', body: { ids: [a], nodeId: n, tagsAdd: ['新'] } })
  assert.equal(r.status, 400)
  assert.match(r.json.error, /只能选一种/)

  const s = await call('state')
  assert.deepEqual(itemOf(s.json, a).tags, ['旧'])
  assert.equal(itemOf(s.json, a).nodeId, null)
})

test('什么都没说要改 → 400，不是悄悄成功', async () => {
  const { call } = await fresh()
  const a = await mkItem(call, '甲')
  const r = await call('item/bulk', { method: 'POST', body: { ids: [a] } })
  assert.equal(r.status, 400)
  assert.match(r.json.error, /没有要改的内容/)
})

test('没勾任何条目 → 400', async () => {
  const { call } = await fresh()
  const r = await call('item/bulk', { method: 'POST', body: { ids: [] } })
  assert.equal(r.status, 400)
  assert.match(r.json.error, /没有勾选/)
})

test('批量移动：挪到目标分组末尾，顺序接着原来的往下排', async () => {
  const { call } = await fresh()
  const n = await mkNode(call, '目标')
  const keep = await mkItem(call, '原来就在的甲', n)
  const keep2 = await mkItem(call, '原来就在的乙', n)
  const a = await mkItem(call, '搬来的甲')
  const b = await mkItem(call, '搬来的乙')

  const r = await call('item/bulk', { method: 'POST', body: { ids: [a, b], nodeId: n } })
  assert.equal(r.status, 200, r.body)
  assert.equal(r.json.touched, 2)

  const oa = itemOf(r.json, a).order
  const ob = itemOf(r.json, b).order
  assert.ok(oa > itemOf(r.json, keep2).order, '要接在原有条目后面')
  assert.ok(ob > oa, '两条之间保持勾选顺序')
  assert.equal(itemOf(r.json, keep).order, 0, '原来那些一条都不许动')
})

test('批量移动：本来就在同一层的条目不动 order（只是改标签不该让卡片乱跳）', async () => {
  const { call } = await fresh()
  const n = await mkNode(call, '目标')
  // 三条、只勾首尾 —— 中间那条没被勾，所以「重设 order」会被它的位置暴露出来：
  // 正确做法是勾中的首尾原样不动（0 和 2），错的会让它们挪到 2 和 3。
  const a = await mkItem(call, '甲', n)
  const b = await mkItem(call, '乙', n)
  const c = await mkItem(call, '丙', n)
  const before = (await call('state')).json

  const r = await call('item/bulk', { method: 'POST', body: { ids: [a, c], nodeId: n } })
  assert.equal(r.status, 200, r.body)
  assert.equal(itemOf(r.json, a).order, itemOf(before, a).order, '甲原地不动')
  assert.equal(itemOf(r.json, c).order, itemOf(before, c).order, '丙原地不动')
  assert.equal(itemOf(r.json, b).order, itemOf(before, b).order, '没勾的那条更不该动')
})

test('批量移动：nodeId=null 是移回未分组，不是「没传」', async () => {
  const { call } = await fresh()
  const n = await mkNode(call, '目标')
  const a = await mkItem(call, '甲', n)
  const r = await call('item/bulk', { method: 'POST', body: { ids: [a], nodeId: null } })
  assert.equal(r.status, 200, r.body)
  assert.equal(itemOf(r.json, a).nodeId, null)
})

test('批量移动：目标分组不存在 → 404，别静默挪到根上', async () => {
  const { call } = await fresh()
  const a = await mkItem(call, '甲')
  const r = await call('item/bulk', { method: 'POST', body: { ids: [a], nodeId: 'nd_nope' } })
  assert.equal(r.status, 404)
  assert.match(r.json.error, /目标分组不存在/)
})

test('批量移动：拼出来的报错在英文界面里也不许露中文（id 是变量，整句查不到字典）', async () => {
  const { call } = await fresh()
  const a = await mkItem(call, '甲')
  const en = await call('item/bulk?lang=en', { method: 'POST', body: { ids: [a], nodeId: 'nd_nope' } })
  assert.equal(en.status, 404)
  // `'目标分组不存在：' + id` —— 整句不在字典里，只有前缀查得到。
  // 不走 phrase() 的话这里会是中文，而英文界面上最该看懂的就是这一句。
  assert.match(String(en.json.error || ''), /^Target group not found: nd_nope$/)
  assert.doesNotMatch(String(en.json.error || ''), /[\u4e00-\u9fa5]/)
})

test('一半 id 已经不存在：不报错，但如实回 missing', async () => {
  const { call } = await fresh()
  const a = await mkItem(call, '甲')
  const r = await call('item/bulk', { method: 'POST', body: { ids: [a, 'it_gone'], tagsAdd: ['新'] } })
  assert.equal(r.status, 200, r.body)
  assert.equal(r.json.touched, 1)
  assert.deepEqual(r.json.missing, ['it_gone'])
})

test('全都已经不存在：200 + touched 0，不写盘也不炸', async () => {
  const { call, stateFile } = await fresh()
  await mkItem(call, '甲')
  const before = fs.statSync(stateFile).mtimeMs
  const r = await call('item/bulk', { method: 'POST', body: { ids: ['it_gone'], tagsAdd: ['新'] } })
  assert.equal(r.status, 200, r.body)
  assert.equal(r.json.touched, 0)
  assert.equal(fs.statSync(stateFile).mtimeMs, before, '无事可做就不该落盘')
})

test('批量打标签不会因为其中两条内容重复而整批失败', async () => {
  const { call } = await fresh()
  // 同一个 target 建两条 —— 单独建会撞 409，这里有两条本来就在库里
  const a = await mkItem(call, '甲')
  const b = (await call('item', {
    method: 'POST',
    body: { type: 'url', title: '甲', target: 'https://example.com/' + encodeURIComponent('甲'), force: true },
  })).json.createdId

  const r = await call('item/bulk', { method: 'POST', body: { ids: [a, b], tagsAdd: ['同'] } })
  assert.equal(r.status, 200, r.body)
  assert.deepEqual(itemOf(r.json, a).tags, ['同'])
  assert.deepEqual(itemOf(r.json, b).tags, ['同'])
})
