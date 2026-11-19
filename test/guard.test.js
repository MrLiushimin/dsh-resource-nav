// 破坏性脚本的安全门 —— 这是唯一一个「写错了会让用户丢数据」的脚本层，
// 所以必须有测试盯着。事故背景：shots.mjs 早期版本无条件清库，真库被清空过一次。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guardDestructive } from '../scripts/lib/destructive-guard.mjs'

/** 造一个假 conn：state 返回给定库，export 返回一段可识别的 JSON。 */
function fakeConn({ nodes = [], items = [] }) {
  const calls = []
  return {
    calls,
    request(p) {
      calls.push(p)
      if (p.endsWith('/state')) return Promise.resolve({ status: 200, body: JSON.stringify({ nodes, items }) })
      if (p.endsWith('/export')) return Promise.resolve({ status: 200, body: JSON.stringify({ nodes, items, marker: 'EXPORTED' }) })
      return Promise.resolve({ status: 404, body: '{}' })
    },
  }
}

test('空库：直接放行，不备份（第一次用不该被挡）', async () => {
  const conn = fakeConn({})
  const r = await guardDestructive({ conn, API: '/resource-nav', tag: 't-empty', argv: [] })
  assert.equal(r.ok, true)
  assert.equal(r.backup, null)
  // 空库不该去调 export —— 没东西可备
  assert.equal(conn.calls.some((p) => p.endsWith('/export')), false)
})

test('非空库：默认拒绝，而且**先备份再拒绝**', async () => {
  const conn = fakeConn({ nodes: [{ id: 'n1' }], items: [{ id: 'i1' }, { id: 'i2' }] })
  const r = await guardDestructive({ conn, API: '/resource-nav', tag: 't-refuse', argv: [] })
  assert.equal(r.ok, false, '库里有东西就必须停下，不能默默清空')
  assert.equal(r.nodes, 1)
  assert.equal(r.items, 2)
  // 备份要在拒绝之前完成：用户按了拒绝也要有一份可以导回来的
  assert.ok(r.backup && fs.existsSync(path.resolve(import.meta.dirname, '..', r.backup)), '拒绝时也必须已经落盘一份备份')
  const saved = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', r.backup), 'utf8'))
  assert.equal(saved.marker, 'EXPORTED')
})

test('非空库 + --allow-clear：放行，但备份仍然要写', async () => {
  const conn = fakeConn({ nodes: [{ id: 'n1' }], items: [{ id: 'i1' }] })
  const r = await guardDestructive({ conn, API: '/resource-nav', tag: 't-allow', argv: ['--allow-clear'] })
  assert.equal(r.ok, true)
  assert.ok(r.backup)
  assert.ok(fs.existsSync(path.resolve(import.meta.dirname, '..', r.backup)))
  fs.rmSync(path.resolve(import.meta.dirname, '..', r.backup), { force: true })
})

test('--keep 之类的参数不会被当成 --allow-clear', async () => {
  const conn = fakeConn({ nodes: [], items: [{ id: 'i1' }] })
  const r = await guardDestructive({ conn, API: '/resource-nav', tag: 't-keep', argv: ['--keep'] })
  assert.equal(r.ok, false, '--keep 不是清库许可')
  fs.rmSync(path.resolve(import.meta.dirname, '..', r.backup), { force: true })
})

test('备份文件名带用途和时刻，能看出是谁清的空', async () => {
  const conn = fakeConn({ items: [{ id: 'i1' }] })
  const r = await guardDestructive({ conn, API: '/resource-nav', tag: 'before-shots', argv: [] })
  assert.match(r.backup, /^backups\/before-shots-\d{4}-\d{2}-\d{2}T[\d-]+Z\.json$/)
  fs.rmSync(path.resolve(import.meta.dirname, '..', r.backup), { force: true })
})
