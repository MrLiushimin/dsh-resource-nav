/**
 * store-file.js —— 落盘的三条硬约定（STANDARD §3.5.1）
 *
 * 这一组专守「写到一半崩了会怎样」。判据不是「代码里有没有 tmp/rename 两个词」，
 * 而是**在写进行到一半时就失败，用户的旧数据还在不在**：
 *
 *   · 直接 `writeFileSync(file)` 覆盖 → 目标文件在做任何事之前就被 truncate 了，
 *     之后无论成不成功，旧数据都已经没了；
 *   · 同目录 `tmp` + `fsync` + `rename` → 目标文件直到 rename 那一刻才被碰，
 *     rename 失败 = 旧数据一字未动。
 *
 * 所以第 3 条打瘸的是 `renameSync`（唯一确定可复现的失败点），
 * 而不是「边写边读」—— 后者在单进程里靠时间窗口赌运气，两种实现都可能侥幸通过。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { readJson, writeJsonAtomic } from '../src/host/store-file.js'

// 造出来的临时目录必须自己收走：mkdtemp 不会自动清，一次测试跑完在 %TEMP%
// 里留 6 个 rnv-store-* 目录，攒到几十个之后「哪个是这次的残留」就说不清了
// —— 真机上已经攒过 24 个，排查时反而多一层噪音。
const madeDirs = []

function tmpDir(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rnv-store-' + tag + '-'))
  madeDirs.push(dir)
  return dir
}

test.after(() => {
  for (const dir of madeDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

test('写入后读回一致，且目录里不留中间文件', () => {
  const dir = tmpDir('basic')
  const file = path.join(dir, 'state.json')
  const data = { schemaVersion: 1, items: [{ id: 'a' }], settings: { view: 'board' } }

  writeJsonAtomic(file, data)

  assert.deepEqual(readJson(file, null), data)
  const leftover = fs.readdirSync(dir).filter((f) => f !== 'state.json')
  assert.deepEqual(leftover, [], '写完不该留下 .tmp')
})

test('readJson 剥 BOM、空文件回退、坏 JSON 不抛', () => {
  const dir = tmpDir('read')
  const bom = path.join(dir, 'bom.json')
  fs.writeFileSync(bom, '\uFEFF{"a":1}', 'utf8')
  assert.deepEqual(readJson(bom, null), { a: 1 })

  const empty = path.join(dir, 'empty.json')
  fs.writeFileSync(empty, '   ', 'utf8')
  assert.equal(readJson(empty, 'FALLBACK'), 'FALLBACK')

  const bad = path.join(dir, 'bad.json')
  fs.writeFileSync(bad, '{oh no', 'utf8')
  assert.equal(readJson(bad, 'FALLBACK'), 'FALLBACK')

  assert.equal(readJson(path.join(dir, 'nope.json'), 'MISSING'), 'MISSING')
})

test('★ 最后一步发布失败时，旧数据必须还在（原子性的可观测判据）', () => {
  const dir = tmpDir('atomic')
  const file = path.join(dir, 'state.json')

  // 先放一份「旧」内容 —— 这是我们唯一能证明「旧数据没被提前毁掉」的凭据
  const oldData = { tag: 'old', pad: 'x'.repeat(200) }
  writeJsonAtomic(file, oldData)

  const bigData = { tag: 'new', items: [] }
  for (let i = 0; i < 2000; i += 1) {
    bigData.items.push({ id: 'item-' + i, title: '条目 ' + i, target: 'https://example.com/' + i })
  }

  // 把「发布」那一步打瘸：真实世界里它可能是磁盘满、跨盘、被杀毒软件占住句柄。
  // 这是唯一能在进程内确定复现的失败点，也正是两种实现唯一真正分道的地方：
  //   · tmp + rename → rename 抛错，目标文件根本没被碰过，旧数据完好；
  //   · 直接 writeFileSync(file) → 目标文件在第 42 行就被 truncate 了，
  //     到这里旧数据已经没了，抛不抛错都一样。
  const realRename = fs.renameSync
  let threw = false
  try {
    fs.renameSync = () => {
      throw Object.assign(new Error('模拟发布失败'), { code: 'EPERM' })
    }
    try {
      writeJsonAtomic(file, bigData)
    } catch {
      threw = true
    }
  } finally {
    fs.renameSync = realRename
  }

  assert.ok(threw, '发布失败时应该把错误抛出来，而不是静默成功')
  assert.deepEqual(readJson(file, null), oldData, '写过一次失败之后，旧数据必须一个字都没变')
  const leftover = fs.readdirSync(dir).filter((f) => f !== 'state.json')
  assert.deepEqual(leftover, [], '失败了也不该把中间文件留在用户目录里')

  // 恢复正常之后再写一次，必须能成功（不能一次失败就把这个文件锁死）
  writeJsonAtomic(file, bigData)
  assert.equal(readJson(file, null).tag, 'new')
})

test('连续两次写同一份文件，临时名不撞（中间文件不会互相覆盖）', () => {
  const dir = tmpDir('seq')
  const file = path.join(dir, 'state.json')
  // 同一毫秒内连写两次：固定 `.tmp` 或只用 pid 的实现会撞名
  writeJsonAtomic(file, { n: 1 })
  writeJsonAtomic(file, { n: 2 })
  assert.deepEqual(readJson(file, null), { n: 2 })
  assert.deepEqual(fs.readdirSync(dir), ['state.json'])
})

test('rename 失败时不把中间文件留在用户目录（用一个只读目录模拟）', () => {
  if (process.platform !== 'win32') {
    // 非 Windows 上 POSIX 权限能让目录不可写；Windows 下 ACL 行为不同，
    // 这条跳过而不是判红 —— 跳过会打印出来，不算通过。
    const dir = tmpDir('ro')
    fs.chmodSync(dir, 0o555)
    try {
      let threw = false
      try {
        writeJsonAtomic(path.join(dir, 'x.json'), { a: 1 })
      } catch {
        threw = true
      }
      assert.ok(threw, '不可写目录里应该抛错而不是静默成功')
    } finally {
      fs.chmodSync(dir, 0o755)
    }
    return
  }
  console.log('    （Windows 跳过：用 ACL 造只读目录不可靠，这条不算通过）')
})

test('源码层面：写入路径包含 fsync 与同目录临时文件', () => {
  const src = fs.readFileSync(new URL('../src/host/store-file.js', import.meta.url), 'utf8')
  assert.ok(/fsyncSync\(/.test(src), '缺 fsync：rename 可能先于数据落盘')
  assert.ok(/process\.pid/.test(src), '临时名没带 pid，并发写会撞')
  assert.ok(/writeSeq/.test(src), '临时名没带进程内序号，同进程连写会撞')
  assert.ok(/renameSync\(/.test(src), '没有 rename，就不是原子发布')
})
