/**
 * 自学习：用户自己挑过的打开程序与图标，下次要排在候选最前面。
 *
 * 这一层最容易出的错是「学了个假的」——记进去了但读的时候没用上，
 * 或者重复插一条一样的。所以两头都要测：mergeLearned（读侧）和
 * store 的规范化（写侧）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { mergeLearned } from '../src/host/openers.js'
import { normalizeState, emptyState } from '../src/core/store.js'

test('mergeLearned：没有学习记录时原样返回（不能把枚举结果弄丢）', () => {
  const found = [{ label: 'Chrome', cmd: 'C:\\chrome.exe' }]
  assert.deepEqual(mergeLearned(found, null, 'url'), found)
  assert.deepEqual(mergeLearned(found, { openers: {} }, 'url'), found)
})

test('mergeLearned：手挑过的排在第一位，并带 source=learned', () => {
  const found = [{ label: 'Chrome', cmd: 'C:\\chrome.exe' }]
  const learned = { openers: { url: [{ label: '我的浏览器', cmd: 'D:\\nav.exe', count: 3 }] } }
  const out = mergeLearned(found, learned.openers, 'url')
  assert.equal(out[0].cmd, 'D:\\nav.exe')
  assert.equal(out[0].source, 'learned')
  assert.equal(out[0].count, 3)
  assert.equal(out[1].cmd, 'C:\\chrome.exe', '枚举出来的那条还在，只是往后排')
})

test('mergeLearned：已经在枚举结果里 → 只打 learned 标记，不重复插', () => {
  const found = [{ label: 'Chrome', cmd: 'C:\\chrome.exe' }]
  const learned = { openers: { url: [{ label: 'Chrome', cmd: 'c:\\CHROME.exe', count: 2 }] } }
  const out = mergeLearned(found, learned.openers, 'url')
  assert.equal(out.length, 1, '同一条命令不能出现两次')
  assert.equal(out[0].learned, true)
})

test("mergeLearned：'*' 桶里的记录对所有类型都生效", () => {
  const learned = { openers: { '*': [{ label: '通用', cmd: 'D:\\any.exe', count: 1 }] } }
  assert.equal(mergeLearned([], learned.openers, 'url')[0].cmd, 'D:\\any.exe')
  assert.equal(mergeLearned([], learned.openers, 'file')[0].cmd, 'D:\\any.exe')
})

test('mergeLearned：按次数降序（用得多的排前面）', () => {
  const learned = {
    openers: {
      url: [
        { label: 'A', cmd: 'C:\\a.exe', count: 1 },
        { label: 'B', cmd: 'C:\\b.exe', count: 9 },
        { label: 'C', cmd: 'C:\\c.exe', count: 5 },
      ],
    },
  }
  const out = mergeLearned([], learned.openers, 'url')
  assert.deepEqual(out.map((x) => x.label), ['B', 'C', 'A'])
})

test('mergeLearned：cmd 为空的记录直接跳过，不能变成一条空候选', () => {
  const learned = { openers: { url: [{ label: '坏的' }, { cmd: '   ' }] } }
  assert.deepEqual(mergeLearned([], learned.openers, 'url'), [])
})

test('normalizeState：learned 形状不对时给出安全默认值，不抛错', () => {
  const cases = [undefined, null, 'string', 42, [], { openers: 'nope', icons: 'nope' }]
  for (const learned of cases) {
    const { state } = normalizeState({ schemaVersion: 1, nodes: [], items: [], settings: { learned } })
    assert.deepEqual(state.settings.learned, { openers: {}, icons: [] }, '输入 ' + JSON.stringify(learned))
  }
})

test('normalizeState：learned.openers 按类型分桶，空 cmd 被丢弃', () => {
  const { state } = normalizeState({
    schemaVersion: 1,
    nodes: [],
    items: [],
    settings: {
      learned: {
        openers: {
          url: [{ label: 'A', cmd: 'C:\\a.exe', count: 2 }],
          file: [{ label: '坏' }, { cmd: '  ' }],
        },
      },
    },
  })
  assert.equal(state.settings.learned.openers.url.length, 1)
  assert.equal(state.settings.learned.openers.url[0].cmd, 'C:\\a.exe')
  assert.equal(state.settings.learned.openers.file, undefined, '全是坏记录的那个类型整桶不要')
})

test('normalizeState：learned 超过上限就按次数裁掉（防手滑灌爆）', () => {
  const many = []
  for (let i = 0; i < 60; i += 1) many.push({ label: 'app' + i, cmd: 'C:\\app' + i + '.exe', count: i })
  const { state } = normalizeState({ schemaVersion: 1, nodes: [], items: [], settings: { learned: { openers: { url: many } } } })
  const list = state.settings.learned.openers.url
  assert.equal(list.length, 40, '每个类型最多 40 条')
  assert.equal(list[0].count, 59, '留下的应该是用得最多的那些')
})

test('normalizeState：图标超过 8 个字符当垃圾丢掉（防止误贴路径）', () => {
  const { state } = normalizeState({
    schemaVersion: 1,
    nodes: [],
    items: [],
    settings: {
      learned: {
        icons: [
          { icon: '🚀' },
          { icon: 'C:\\some\\long\\path.exe' },
          { icon: '' },
          { icon: 'A' },
        ],
      },
    },
  })
  assert.deepEqual(state.settings.learned.icons.map((x) => x.icon), ['🚀', 'A'])
})

test('emptyState：新库里 learned 是空骨架，不是 undefined', () => {
  const s = emptyState()
  assert.deepEqual(s.settings.learned, { openers: {}, icons: [] })
})

test('normalizeState：图标也裁到上限（60 条），用得多的留下', () => {
  // 上限存在的理由和打开程序一样：长期累积的列表会把手滑试过的垃圾都攒下来。
  // 之前只测了 openers 的上限，图标那条变异跑出来「仍然全绿」—— 说明这里有洞。
  const many = []
  for (let i = 0; i < 80; i += 1) many.push({ icon: 'i' + i, count: i })
  const { state } = normalizeState({ schemaVersion: 1, nodes: [], items: [], settings: { learned: { icons: many } } })
  const list = state.settings.learned.icons
  assert.equal(list.length, 60, '图标最多 60 条')
  assert.equal(list[0].count, 79, '留下的是用得最多的')
})
