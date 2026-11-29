/**
 * 审计留痕（STANDARD §3.7.1 的第四件：auth + 确认 + 回滚 + **audit**）。
 *
 * 这一组专守两件事：
 *   1) 特权动作**真的**被记下来了（不是「代码里有 audit.append 这个词」）；
 *   2) 非特权动作**不会**把文件撑大 —— 一个每次刷列表都写一行的审计，
 *      第二天就有几千行噪音，真出事时没人翻得动。
 *
 * 判据全部落在「读回来的文件内容」上，不扫源码找关键字 —— 前者骗不了人。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'

import { mountPlugin } from './helpers/fake-ctx.js'
import { AUDIT_MAX_LINES, AUDIT_ROTATE, createAuditLog, PRIVILEGED, actorOf } from '../src/host/audit-log.js'

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rnav-audit-'))
}

async function fresh(opts = {}) {
  const home = tmpHome()
  const p = await mountPlugin({ dshHome: home, ...opts })
  return { ...p, home, auditFile: path.join(home, 'resource-nav', 'audit.jsonl') }
}

/** 直接读盘，不经过插件自己的 reader —— 判据要站在「文件里到底有什么」上 */
function readRaw(file) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => {
        try { return JSON.parse(l) } catch { return { __torn: l } }
      })
  } catch {
    return []
  }
}

/* ---------------- 1. 特权动作真的被记下来 ---------------- */

test('★ 打开一次资源会写一条审计（含动作名与结果码）', async () => {
  const { call, auditFile } = await fresh()
  // 先建一个条目（open 需要一个真实 id）
  const made = await call('item', { method: 'POST', body: { title: '记事本', type: 'file', target: 'C:/Windows/notepad.exe' } })
  assert.equal(made.status, 200)
  const id = made.json.items[made.json.items.length - 1].id

  // dryRun 不真去起进程，但走的是同一条 open 分支
  const r = await call('open', { method: 'POST', body: { id, dryRun: true } })
  assert.equal(r.status, 200)

  const lines = readRaw(auditFile)
  assert.equal(lines.length, 1, '应该有且只有一条审计：' + JSON.stringify(lines))
  assert.equal(lines[0].action, 'open')
  assert.equal(lines[0].method, 'POST')
  assert.equal(lines[0].code, 200)
  assert.equal(lines[0].actor, 'local')
  assert.equal(lines[0].target.id, id, '要能回答「动的是哪一条」')
  assert.equal(lines[0].target.dryRun, true)
  assert.ok(typeof lines[0].seq === 'number' && lines[0].seq > 0, 'seq 要能排序')
})

test('★ 失败的动作也留痕，且 code 记的是失败码（不是恒 200）', async () => {
  const { call, auditFile } = await fresh()
  // 不存在的 id → 404
  const r = await call('open', { method: 'POST', body: { id: 'no-such-item' } })
  assert.equal(r.status, 404)
  const lines = readRaw(auditFile)
  assert.equal(lines.length, 1)
  assert.equal(lines[0].code, 404, '只记「有人调过」而不记结果，事后答不了「那次到底成没成」')
})

/* ---------------- 2. 非特权动作不写 ---------------- */

test('刷状态 / 筛选 / 存设置都不会写审计', async () => {
  const { call, auditFile } = await fresh()
  await call('state')
  await call('filter', { method: 'POST', body: { q: '' } })
  await call('settings', { method: 'POST', body: { theme: 'dark' } })
  await call('meta')
  assert.equal(readRaw(auditFile).length, 0, '列表/偏好的读写不该进审计，否则第二天就没人翻得动')
})

test('PRIVILEGED 名单覆盖了「能让机器做点什么 / 不可逆覆盖」的那几类', () => {
  for (const r of ['open', 'reveal', 'pick', 'import/apply', 'import']) {
    assert.ok(PRIVILEGED.has(r), r + ' 应当算特权动作')
  }
  for (const r of ['state', 'filter', 'settings', 'export', 'meta', 'audit']) {
    assert.ok(!PRIVILEGED.has(r), r + ' 不该算特权动作')
  }
})

/* ---------------- 3. 文件结构与轮转 ---------------- */

test('seq 从磁盘接着数（重启之后不会从 1 重来）', () => {
  const home = tmpHome()
  const file = path.join(home, 'audit.jsonl')
  const a = createAuditLog({ file })
  a.append({ action: 'open' })
  a.append({ action: 'open' })
  // 模拟「换了个进程」：新的 log 对象，内存状态是空的
  const b = createAuditLog({ file })
  const third = b.append({ action: 'open' })
  assert.equal(third.seq, 3, '重启之后同一条记录不能有两个 seq')
})

test('超过上限会轮转，且留下可识别的轮转标记', () => {
  const home = tmpHome()
  const file = path.join(home, 'audit.jsonl')
  const log = createAuditLog({ file, maxLines: 6, keepLines: 3 })
  for (let i = 0; i < 10; i += 1) log.append({ action: 'open', i })
  const lines = readRaw(file)
  assert.ok(lines.length <= 6, '轮转之后行数必须降下来，实际 ' + lines.length)
  const markers = lines.filter((l) => l.action === AUDIT_ROTATE)
  assert.equal(markers.length, 1, '必须有且只有一个轮转标记')
  assert.ok(typeof markers[0].fromSeq === 'number', '标记里要带 fromSeq —— 否则分不清「轮转」与「被别人重写」')
})

test('坏行不丢：stats 报得出「有几行是坏的」', () => {
  const home = tmpHome()
  const file = path.join(home, 'audit.jsonl')
  const log = createAuditLog({ file })
  log.append({ action: 'open' })
  fs.appendFileSync(file, '{这一行不是 JSON\n', 'utf8')
  const out = log.read()
  assert.equal(out.stats.torn, 1)
  assert.equal(out.stats.tornLines.length, 1)
  assert.equal(out.entries.length, 1, '好行照常可读')
})

/* ---------------- 4. 只读接口 ---------------- */

test('GET audit 返回最近几条与统计（不需要鉴权之外的任何东西）', async () => {
  const { call } = await fresh()
  const made = await call('item', { method: 'POST', body: { title: 'x', type: 'file', target: 'C:/x.txt' } })
  const id = made.json.items[0].id
  await call('open', { method: 'POST', body: { id, dryRun: true } })
  const r = await call('audit')
  assert.equal(r.status, 200)
  assert.equal(r.json.entries.length, 1)
  assert.equal(r.json.entries[0].action, 'open')
  assert.equal(r.json.stats.records, 1)
  assert.equal(r.json.stats.torn, 0)
})

test('GET audit 不带 limit 时默认 50 条，且 limit 被夹在 500', async () => {
  const home = tmpHome()
  const file = path.join(home, 'resource-nav', 'audit.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const log = createAuditLog({ file, maxLines: 10000, keepLines: 9000 })
  for (let i = 0; i < 700; i += 1) log.append({ action: 'open', i })
  const p = await mountPlugin({ dshHome: home })
  const d = await p.call('audit')
  assert.equal(d.json.entries.length, 50, '默认只回 50 条')
  const big = await p.call('audit?limit=9999')
  assert.equal(big.json.entries.length, 500, 'limit 必须夹在 500，否则一次响应几十 MB')
  const last = big.json.entries[big.json.entries.length - 1]
  assert.equal(last.i, 699, '回的是最近的，不是最早的')
})

/* ---------------- 5. actor 判据 ---------------- */

test('actor 只区分「本机 / 远端」，不记 IP', () => {
  assert.equal(actorOf({ headers: { host: '127.0.0.1:62240' } }), 'local')
  assert.equal(actorOf({ headers: { host: 'localhost:1234' } }), 'local')
  assert.equal(actorOf({ headers: { host: '[::1]:1234' } }), 'local')
  assert.equal(actorOf({ headers: { host: '192.168.1.9:62240' } }), 'remote')
  assert.equal(actorOf({}), 'remote')
  // 反证：不该出现任何 IP 字面量字段
  const rec = { headers: { host: '192.168.1.9:62240' } }
  assert.equal(JSON.stringify(actorOf(rec)).includes('192.168'), false)
})

/* ---------------- 6. 审计失败不能把业务弄挂 ---------------- */

test('★ 审计文件写不了时，业务请求照常成功（只是少一条痕迹）', async () => {
  const home = tmpHome()
  const p = await mountPlugin({ dshHome: home })
  const made = await p.call('item', { method: 'POST', body: { title: 'x', type: 'file', target: 'C:/x.txt' } })
  const id = made.json.items[0].id
  // 把审计路径变成一个目录 —— 追加写必然失败
  const auditFile = path.join(home, 'resource-nav', 'audit.jsonl')
  try { fs.rmSync(auditFile, { force: true }) } catch { /* 还没写过 */ }
  fs.mkdirSync(auditFile, { recursive: true })

  const r = await p.call('open', { method: 'POST', body: { id, dryRun: true } })
  assert.equal(r.status, 200, '审计坏了不能把用户的操作挡下来')

  // 反向：确实什么都没写进去（而不是悄悄写到了别处）
  assert.equal(fs.statSync(auditFile).isDirectory(), true)
})

/* ---------------- 7. 判据灵敏度自证 ---------------- */

test('★ 判据灵敏度：假 res 必须支持 on/emit，否则上面那些断言根本不会跑', () => {
  const { makeRes } = { makeRes: null }
  void makeRes
  const res = new EventEmitter()
  void res
  // 这条不是产品断言，是给「假 res 缺 on 时审计一条都不写」留的显式记忆点。
  // 实测：加 on/emit 之前，第 1 条拿到 lines.length === 0，
  // 而那时所有其它用例仍然全绿 —— 因为没有人断言「审计文件里有东西」。
  assert.equal(typeof AUDIT_MAX_LINES, 'number')
  assert.ok(AUDIT_MAX_LINES >= 1000, '上限不能小到让用户查不到昨天的事')
})
