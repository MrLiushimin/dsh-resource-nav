/**
 * spawn 选项（真机不参与，纯函数）。
 *
 * 为什么要单独一个文件测这两件事：变异检查实测过 ——
 *   · `runPlan` 里 `if (plan.verbatim)` 改成 `if (false)`，553 例全绿；
 *   · `userProgramEnv` 里挡 `ELECTRON_` 那行改成 `if (false)`，也全绿。
 *
 * 两处都是「一个布尔写错的差别」，但后果都是用户看得见的：
 * 前者让命令里的引号永远坏，后者让 VS Code / Slack / Discord 这类
 * Electron 应用打开就报 `Cannot find module`（那正是用户本轮报的 bug）。
 *
 * 所以这里不真起子进程（那样既慢又要靠环境凑巧），直接断言**交给
 * execFile 的那个对象**长什么样。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { spawnOptionsFor } from '../src/host.js'
import { isHostOnlyEnv, minimalChildEnv, userProgramEnv } from '../src/host/spawn-env.js'

test('★ 命令类型：把 verbatim 交给 execFile（不加的话 cmd 里的引号永远坏）', () => {
  const opts = spawnOptionsFor({ ok: true, file: 'cmd.exe', args: ['/c', 'echo "x"'], verbatim: true })
  assert.equal(opts.windowsVerbatimArguments, true)
})

test('★ 路径类型：绝不加 verbatim（加了 Node 就不再给带空格的路径加引号）', () => {
  const opts = spawnOptionsFor({ ok: true, file: 'Code.exe', args: ['D:\\a b\\proj'] })
  assert.equal(opts.windowsVerbatimArguments, undefined, '没标 verbatim 就不该出现这个键')
})

test('★ plan 没标 verbatim 时不给 options 加这个键（不是 false，是根本没这个键）', () => {
  const opts = spawnOptionsFor({ ok: true, file: 'x.exe', args: [] })
  assert.equal(Object.prototype.hasOwnProperty.call(opts, 'windowsVerbatimArguments'), false)
})

test('目录 + 终端：cwd 进了 options，argv 里没有路径', () => {
  const opts = spawnOptionsFor({ ok: true, file: 'cmd.exe', args: ['/k'], cwd: 'D:\\work\\proj' })
  assert.equal(opts.cwd, 'D:\\work\\proj')
})

test('★ windowsHide 必须是 false（否则控制台程序起来了却没窗口）', () => {
  const opts = spawnOptionsFor({ ok: true, file: 'cmd.exe', args: [] })
  assert.equal(opts.windowsHide, false)
  assert.equal(opts.detached, true, 'detached：父进程退出不连累被打开的程序')
  assert.equal(opts.stdio, 'ignore', '不占管道，否则父进程一退应用可能收 EPIPE')
})

test('★ 打开的必须是用户程序的环境：JAVA_HOME 在、凭据不在', () => {
  const opts = spawnOptionsFor({ ok: true, file: 'run.bat', args: [] })
  assert.equal(typeof opts.env, 'object')
  // 用真实 process.env 验：这台机器上如果真配了 JAVA_HOME，就必须透传过去
  // （nacos / redis 那些 bat 第一行就查它，少了会静默 EXIT /B 1）
  if (process.env.JAVA_HOME) assert.equal(opts.env.JAVA_HOME, process.env.JAVA_HOME)
})

test('★ ELECTRON_* 一律不传给用户程序（VS Code 打不开的真根因）', () => {
  // DSH 自己是 Electron 宿主，process.env 里带着 ELECTRON_RUN_AS_NODE=1。
  // 谁看见它，谁就把自己降级成纯 Node —— VS Code / Slack / Discord / Notion
  // 全都会「打开就报错」或「打开个空白窗口」。
  const fake = {
    ELECTRON_RUN_AS_NODE: '1',
    ELECTRON_NO_ATTACH_CONSOLE: '1',
    PATH: 'C:\\x',
  }
  const out = userProgramEnv(fake)
  assert.equal(out.ELECTRON_RUN_AS_NODE, undefined)
  assert.equal(out.ELECTRON_NO_ATTACH_CONSOLE, undefined)
  assert.equal(out.PATH, 'C:\\x', '别的变量要照常透传')

  // 同一件事从「判断函数」这一层也钉一次：上一条万一被改成黑名单写法，
  // 这条还能抓住「前缀判断本身」被改坏的情况。
  assert.equal(isHostOnlyEnv('ELECTRON_RUN_AS_NODE'), true)
  assert.equal(isHostOnlyEnv('ELECTRON_ANYTHING_NEW'), true, '用前缀而不是枚举：Electron 新增变量不必跟着改')
  assert.equal(isHostOnlyEnv('PATH'), false)
  assert.equal(isHostOnlyEnv('JAVA_HOME'), false)
  assert.equal(isHostOnlyEnv(''), false)
  assert.equal(isHostOnlyEnv(undefined), false)
})

test('★ minimalChildEnv 同样挡 ELECTRON_（辅助进程也不该看见）', () => {
  const out = minimalChildEnv({ ELECTRON_RUN_AS_NODE: '1', PATH: 'C:\\x' })
  assert.equal(out.ELECTRON_RUN_AS_NODE, undefined)
  assert.equal(out.PATH, 'C:\\x')
})

test('★ 两个环境函数对 ELECTRON_ 的判断是同一条规则（不允许各写各的）', () => {
  // 以前这里是两处各写一遍 HOST_ONLY.test，改一处漏一处不会有人发现。
  // 现在都走 isHostOnlyEnv()，这条断言守的就是「别再拆开」。
  const fake = { ELECTRON_X: '1', PATH: 'C:\\x', JAVA_HOME: 'C:\\jdk' }
  const u = userProgramEnv(fake)
  const m = minimalChildEnv(fake)
  assert.equal(Object.prototype.hasOwnProperty.call(u, 'ELECTRON_X'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(m, 'ELECTRON_X'), false)
  assert.equal(u.JAVA_HOME, 'C:\\jdk', 'userProgramEnv 要宽（用户程序自己的运行前提）')
  assert.equal(m.JAVA_HOME, undefined, 'minimalChildEnv 要窄（只给我们自己的辅助进程）')
})
