/**
 * 在不碰 DSH 的前提下，证明自保护真的能把本插件的异步异常拦住。
 *
 * 为什么不用「往真 DSH 里注入一条会抛异常的路由」那种办法：
 * 插件是 ESM 模块图，改码必须重启整个 DSH 才生效 —— 而这个 agent 自己
 * 就跑在那个 DSH 里。上一次这么干，restart-dsh.cmd 把宿主连我这个会话
 * 一起杀了，用户看到的就是「DSH 又崩了」。验证手段本身不能造成故障。
 *
 * 改成：起一个**子进程**，在里面真装一遍自保护，再真的抛一个
 * setTimeout 里的异常（正是 crash-guard.js 说的「异步抛错 →
 * uncaughtException」那种失败面）。子进程活着 = 拦住了；以 1 退出 = 没拦住。
 */

import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')

// Windows 上 import 一个绝对路径必须走 file:// URL，否则报
// ERR_UNSUPPORTED_ESM_URL_SCHEME（Received protocol 'd:'）
const guardUrl = pathToFileURL(path.join(root, 'src', 'host', 'self-guard.js')).href

const child = `
import { installSelfGuard } from ${JSON.stringify(guardUrl)}

const pluginDir = ${JSON.stringify(root)}
const uninstall = installSelfGuard({ pluginDir, onError: (e, t) => console.log('[child] 记了一笔: ' + t) })

// 这就是能把整个 DSH 带走的那种错误：定时器里同步 throw
setTimeout(() => {
  throw new Error('探针：本插件的异步异常')
}, 0)

// 再补一个没人 catch 的 Promise rejection —— dsh-context 当初就是这么死的
Promise.reject(new Error('探针：本插件的未处理 rejection'))

setTimeout(() => {
  console.log('[child] 我还活着')
  uninstall()
  console.log('[child] OK')
}, 300)
`

console.log('[1] 子进程里装自保护，然后真抛一个异步异常')
// 必须 spawnSync 而不是 execFileSync：成功后 execFileSync 只回 stdout，
// 而自保护的记账走 console.error（stderr）—— 用它数不到「拦住了几个」。
const r = spawnSync(process.execPath, ['--input-type=module', '-e', child], {
  cwd: root,
  encoding: 'utf8',
  timeout: 15_000,
})
const code = r.status ?? 1
const out = String(r.stdout || '')
const err = String(r.stderr || '')

console.log(out.trim())
if (err.trim()) console.log('--- stderr ---\n' + err.trim())
console.log('[2] 子进程退出码 =', code)

const alive = out.includes('[child] OK')
const logged = (err.match(/拦住一个本插件逃出来的/g) || []).length

if (code !== 0) {
  console.error('\n✖ 子进程死了（退出码 ' + code + '）—— 自保护没拦住，这就会杀掉整个 DSH')
  process.exit(1)
}
if (!alive) {
  console.error('\n✖ 子进程没跑到最后一行')
  process.exit(1)
}
if (logged < 2) {
  console.error('\n✖ 只拦住了 ' + logged + ' 个，应该 uncaughtException 和 unhandledRejection 各一个')
  process.exit(1)
}
console.log('\n✔ 自保护有效：两种异步异常都被拦住，进程继续活着（各记了一笔）')
