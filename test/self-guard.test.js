/**
 * 自保护的测试。
 *
 * 这一层最容易写成「永远为真」的假测试 —— 比如只断言「装完不报错」。
 * 所以重点在三件事上：
 *   1. 自己的错误真的被拦住了（进程没死）
 *   2. 别人的错误真的被放出去了（不能替别的插件/DSH 做决定）
 *   3. 卸载之后不再拦（否则插件热重载几次就堆了一串监听器）
 *
 * 注意：**不要**用 `process.emit('uncaughtException', ...)` 来测。node:test
 * 自己就挂着进程级监听器，emit 一次会把整个测试进程判失败，既验不了东西
 * 又污染别的用例。所以逻辑都走 makeGuard() 拿到的处理器直连测试。
 */

import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import { installSelfGuard, looksLikeMine, makeGuard, mountedGuardCount } from '../src/host/self-guard.js'

const PLUGIN_DIR = path.join('C:', 'proj', 'resource-nav')

/**
 * 每次要一份互不干扰的插件目录。
 *
 * 整套测试跑在同一个进程里（见 scripts/test.mjs 的说明），前面的
 * host.routes 用例会真的 apply 一遍插件、装过一次保护；共用同一个
 * 目录会让「装两次只挂一对」这种计数断言受别的文件影响。
 */
let dirSeq = 0
function freshDir(tag = 'case') {
  dirSeq += 1
  return path.join('C:', 'proj', `${tag}-${dirSeq}`)
}

/**
 * 跑一段会触发 console.error 的代码，但别让它污染测试输出。
 * 自保护本来就要往 stderr 记一笔，测试里那几行「拦住一个…」是**预期输出**，
 * 混在报告里会让人以为有东西坏了。
 */
function quietly(fn) {
  const orig = console.error
  const lines = []
  console.error = (...args) => lines.push(args.join(' '))
  try {
    const out = fn()
    return { out, lines }
  } finally {
    console.error = orig
  }
}

/** 造一条「堆栈里带这个插件目录」的错误 */
function mineError(msg = '自己炸了', dir = PLUGIN_DIR) {
  const e = new Error(msg)
  const slash = dir.replace(/\\/g, '/')
  e.stack = 'Error: ' + msg + '\n    at fn (file:///' + slash + '/src/host.js:12:5)'
  return e
}

/** 造一条「堆栈指向别人」的错误 */
function theirError(msg = '别人炸了') {
  const e = new Error(msg)
  e.stack = 'Error: ' + msg + '\n    at fn (file:///C:/proj/other-plugin/lib/index.js:9:1)'
  return e
}

test('堆栈指向本插件 → 认定是自己的', () => {
  assert.equal(looksLikeMine(mineError(), PLUGIN_DIR), true)
})

test('堆栈指向别的插件 → 认定不是自己的', () => {
  assert.equal(looksLikeMine(theirError(), PLUGIN_DIR), false)
})

test('路径分隔符/大小写/URL 编码不同也算同一个目录', () => {
  const e = new Error('x')
  e.stack = 'Error: x\n    at fn (file:///c:/PROJ/Resource-Nav/src/host.js:1:1)'
  assert.equal(looksLikeMine(e, 'C:\\proj\\resource-nav'), true)

  const spaced = new Error('y')
  spaced.stack = 'Error: y\n    at fn (file:///C:/proj/resource%20nav/src/host.js:1:1)'
  assert.equal(looksLikeMine(spaced, 'C:\\proj\\resource nav'), true)
})

test('拿不到堆栈 → 保守当成自己的（宁可多记日志，也别放它去杀进程）', () => {
  const bare = { message: '没有 stack 的东西' }
  assert.equal(looksLikeMine(bare, PLUGIN_DIR), true)
  // 没给插件目录时同样保守
  assert.equal(looksLikeMine(theirError(), ''), true)
})

test('installSelfGuard 需要 pluginDir（静默装一个什么都不拦的保护等于没装）', () => {
  assert.throws(() => installSelfGuard({}), /pluginDir/)
  assert.throws(() => makeGuard({}), /pluginDir/)
})

test('自己的 unhandledRejection 被拦住，进程继续，并且记了账', () => {
  const seen = []
  const { onRejection } = makeGuard({ pluginDir: PLUGIN_DIR, onError: (e, t) => seen.push([e.message, t]) })
  const { lines } = quietly(() => assert.doesNotThrow(() => onRejection(mineError('r1'), Promise.resolve())))
  assert.deepEqual(seen, [['r1', 'unhandledRejection']])
  assert.equal(lines.length, 1, '拦下来要记一笔，否则以后没人知道曾经出过事')
  assert.match(lines[0], /unhandledRejection/)
})

test('自己的 uncaughtException 被拦住，记账类型对得上', () => {
  const seen = []
  const { onException } = makeGuard({ pluginDir: PLUGIN_DIR, onError: (_e, t) => seen.push(t) })
  quietly(() => assert.doesNotThrow(() => onException(mineError('e1'))))
  assert.deepEqual(seen, ['uncaughtException'])
})

test('别人的错误必须原样抛回去（不能替 DSH 或别的插件做决定）', () => {
  const seen = []
  const { onException, onRejection } = makeGuard({ pluginDir: PLUGIN_DIR, onError: () => seen.push('不该被调用') })
  assert.throws(() => onException(theirError()), /别人炸了/)
  assert.throws(() => onRejection(theirError()), /别人炸了/)
  assert.deepEqual(seen, [], '别人的错误不该记到我们账上')
})

test('记账函数自己抛错也不会把刚才吞掉的错误还给进程', () => {
  const { onException } = makeGuard({
    pluginDir: PLUGIN_DIR,
    onError: () => {
      throw new Error('记账炸了')
    },
  })
  quietly(() => assert.doesNotThrow(() => onException(mineError())))
})

test('装上之后真的挂到了进程上，卸载之后还原（热重载不能堆监听器）', () => {
  const dir = freshDir('mount')
  const ex = process.listenerCount('uncaughtException')
  const rej = process.listenerCount('unhandledRejection')
  const uninstall = installSelfGuard({ pluginDir: dir, onError: () => {} })
  assert.equal(process.listenerCount('uncaughtException'), ex + 1)
  assert.equal(process.listenerCount('unhandledRejection'), rej + 1)
  uninstall()
  assert.equal(process.listenerCount('uncaughtException'), ex)
  assert.equal(process.listenerCount('unhandledRejection'), rej)
})

test('卸载是幂等的：重复调用不抛错，也不会多摘一次', () => {
  const dir = freshDir('idem')
  const ex = process.listenerCount('uncaughtException')
  const uninstall = installSelfGuard({ pluginDir: dir, onError: () => {} })
  uninstall()
  assert.doesNotThrow(() => uninstall())
  assert.equal(process.listenerCount('uncaughtException'), ex)
})

test('挂上去的处理器就是 makeGuard 造的那一份（不是另写一份）', () => {
  const dir = freshDir('mounted')
  const seen = []
  const uninstall = installSelfGuard({ pluginDir: dir, onError: (_e, t) => seen.push(t) })
  try {
    const listeners = process.listeners('uncaughtException')
    const mounted = listeners[listeners.length - 1]
    quietly(() => assert.doesNotThrow(() => mounted(mineError('自己炸了', dir))))
    assert.deepEqual(seen, ['uncaughtException'])
  } finally {
    uninstall()
  }
})

test('同一个插件装两次只挂一对监听器（热重载不能堆监听器）', () => {
  const dir = freshDir('dup')
  const ex = process.listenerCount('uncaughtException')
  const a = installSelfGuard({ pluginDir: dir, onError: () => {} })
  const b = installSelfGuard({ pluginDir: dir, onError: () => {} })
  assert.equal(process.listenerCount('uncaughtException'), ex + 1, '两个 apply 共享一对，不是各挂一对')
  a()
  assert.equal(process.listenerCount('uncaughtException'), ex + 1, '先卸一个：还有一个用着，不能摘')
  b()
  assert.equal(process.listenerCount('uncaughtException'), ex)
})

test('共享期间每个装着的人都能收到账（扇出，不是谁最后装谁独占）', () => {
  const dir = freshDir('fanout')
  const a = []
  const b = []
  const ua = installSelfGuard({ pluginDir: dir, onError: (_e, t) => a.push(t) })
  const ub = installSelfGuard({ pluginDir: dir, onError: (_e, t) => b.push(t) })
  try {
    const listeners = process.listeners('uncaughtException')
    quietly(() => listeners[listeners.length - 1](mineError('自己炸了', dir)))
    assert.deepEqual(a, ['uncaughtException'])
    assert.deepEqual(b, ['uncaughtException'])
  } finally {
    ua()
    ub()
  }
})

test('卸载者只摘自己那一份账，不影响别人继续收', () => {
  const dir = freshDir('unsub')
  const a = []
  const b = []
  const ua = installSelfGuard({ pluginDir: dir, onError: (_e, t) => a.push(t) })
  const ub = installSelfGuard({ pluginDir: dir, onError: (_e, t) => b.push(t) })
  try {
    ua()
    const listeners = process.listeners('uncaughtException')
    quietly(() => listeners[listeners.length - 1](mineError('自己炸了', dir)))
    assert.deepEqual(a, [], '已经卸掉的人不该再收到账')
    assert.deepEqual(b, ['uncaughtException'])
  } finally {
    ub()
  }
})

test('不同插件目录各挂各的，互不影响', () => {
  const d1 = freshDir('one')
  const d2 = freshDir('two')
  const ex = process.listenerCount('uncaughtException')
  const u1 = installSelfGuard({ pluginDir: d1, onError: () => {} })
  const u2 = installSelfGuard({ pluginDir: d2, onError: () => {} })
  assert.equal(process.listenerCount('uncaughtException'), ex + 2, '两个不同插件各挂一对')
  u1()
  assert.equal(process.listenerCount('uncaughtException'), ex + 1)
  u2()
  assert.equal(process.listenerCount('uncaughtException'), ex)
})
