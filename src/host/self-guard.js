/**
 * 插件自保护：不让本插件里逃出去的异步错误带走整个 DSH。
 *
 * 为什么需要（2026-11-19 的真实事故）：
 *   集合里的 dsh-context 在 catch 分支里写 `ctx.logger.warn(...)`，而当时
 *   沙箱没提供 logger → 那句自己抛 TypeError → 这个 Promise 没人 catch
 *   → 进程级 unhandledRejection → dsh-app-boot 的 installFailLoud() 里
 *   onRejection → report() → proc.exit(1)。用户的感受是「一进去整个 DSH 就退出」。
 *   崩溃日志原文：
 *     dsh: fatal load failure: TypeError: Cannot read properties of undefined
 *       (reading 'warn')  at .../dsh-context/lib/index.js:32:21495
 *
 *   DSH 内核的逻辑（app.asar 里 installFailLoud）是刻意的：任何未捕获异常都
 *   直接退出，不做「带病运行」。插件既然跑在宿主进程里，就有义务自己兜住
 *   属于自己的那部分错误 —— 否则一个拼错的服务名就能让用户丢掉整个会话。
 *
 * 边界（很重要）：
 *   · 只吞**堆栈指向本插件目录**的错误。别人的错误一律原样抛回去，
 *     不能替 DSH 或别的插件做决定。
 *   · 拿不到堆栈时按「可能是自己的」处理（和 crash-guard 的取舍一致：
 *     宁可多记一条日志，也不要因为判不出来就放它去杀进程）。
 *   · 这不是隔离。内存泄漏、死循环、改全局状态仍然会影响 DSH。
 */

/** 把路径归一成可以互相比较的形状（盘符大小写、分隔符、URL 编码都要抹平） */
function norm(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/^file:\/\/\/?/i, '')
    .replace(/%20/gi, ' ')
    .toLowerCase()
}

/**
 * 这条错误的堆栈里有没有本插件的文件？
 * @param {unknown} err
 * @param {string} pluginDir 本插件根目录（绝对路径）
 */
export function looksLikeMine(err, pluginDir) {
  const stack = err && err.stack ? String(err.stack) : ''
  const hint = norm(pluginDir)
  // 没有堆栈、或者没有自己的路径可比 —— 保守认定为「可能是自己的」。
  // 反过来（当成别人的）会让它冒到进程级，代价是整个 DSH 退出。
  if (!stack || !hint) return true
  return norm(stack).includes(hint)
}

/**
 * 造两个处理器（不挂到进程上）。
 *
 * 单独拆出来是为了可测：`process.emit('uncaughtException', ...)` 会连带
 * 喂给 node:test 自己的进程级监听器，把整个测试进程标记成失败 —— 那种
 * 测试既验不了东西，又会污染别的用例。所以逻辑放在这里，挂载在
 * installSelfGuard 里做。
 *
 * @param {object} opts
 * @param {string} opts.pluginDir 本插件根目录
 * @param {(err: unknown, type: string) => void} [opts.onError] 记账用
 */
export function makeGuard(opts = {}) {
  const { pluginDir, onError } = opts
  if (!pluginDir) throw new Error('installSelfGuard 需要 pluginDir')

  const handler = (type) => (err) => {
    if (!looksLikeMine(err, pluginDir)) throw err
    // 走到这里说明是我们自己的锅。记一笔，把请求/定时器丢掉，但进程继续活。
    try {
      const msg = err && (err.message || String(err))
      console.error('[dsh-resource-nav] 拦住一个本插件逃出来的 ' + type + '（已忽略，DSH 继续运行）：' + msg)
      if (typeof onError === 'function') onError(err, type)
    } catch {
      /* 记账本身炸了也不能再抛 —— 那会把刚才吞掉的错误又还给进程 */
    }
  }

  return { onException: handler('uncaughtException'), onRejection: handler('unhandledRejection') }
}

/**
 * 同一个插件目录只挂一对监听器，多个 apply / 多次 mount 共享，按引用计数摘除。
 *
 * 为什么必须共享（实测踩到的）：
 *   测试里每 mount 一次 Panel 就 apply 一次，各自挂一对监听器 ——
 *   跑到第 6 个用例就冒出
 *     MaxListenersExceededWarning: 11 uncaughtException listeners added to [process]
 *   真实宿主里虽然每次卸载都用 ctx.effect 摘掉，但热重载时「新的 apply 早于
 *   旧的 dispose」是常态（模块图换掉的那一刻两条路径都在跑）。监听器一多，
 *   同一个错误会被记好几次账，摘除也会互相踩。
 *
 * 共享之后：第一个要装上，最后一个摘掉，中间的都是加计数。
 *
 * @type {Map<string, {count: number, onException: Function, onRejection: Function, onError: Set<Function>}>}
 */
const mounted = new Map()

function keyOf(pluginDir) {
  return norm(pluginDir)
}

/**
 * 装上进程级兜底。返回一个卸载函数 —— 必须交给 ctx.effect，
 * 否则插件卸载后监听器留在进程里，会一直吃别人的错误。
 *
 * @param {object} opts
 * @param {string} opts.pluginDir 本插件根目录
 * @param {(err: unknown, type: string) => void} [opts.onError] 记账用
 */
export function installSelfGuard(opts = {}) {
  const { pluginDir, onError } = opts
  if (!pluginDir) throw new Error('installSelfGuard 需要 pluginDir')

  const key = keyOf(pluginDir)
  let entry = mounted.get(key)

  if (!entry) {
    // 记账函数做成扇出：同一个目录可能被多个 apply 同时装着，
    // 每个都想记自己那一笔，但进程上只该有一对监听器。
    const sinks = new Set()
    const guard = makeGuard({
      pluginDir,
      onError: (err, type) => {
        for (const fn of sinks) {
          try {
            fn(err, type)
          } catch {
            /* 一个记账者炸了不该连累别的，见 makeGuard 同样的取舍 */
          }
        }
      },
    })
    entry = { count: 0, guard, sinks }
    process.on('uncaughtException', guard.onException)
    process.on('unhandledRejection', guard.onRejection)
    mounted.set(key, entry)
  }

  entry.count += 1
  if (typeof onError === 'function') entry.sinks.add(onError)

  let removed = false
  return function uninstall() {
    if (removed) return
    removed = true
    if (typeof onError === 'function') entry.sinks.delete(onError)
    entry.count -= 1
    if (entry.count > 0) return
    // 最后一个走了才摘 —— 中间的卸载只减计数，不动进程
    process.removeListener('uncaughtException', entry.guard.onException)
    process.removeListener('unhandledRejection', entry.guard.onRejection)
    mounted.delete(key)
  }
}

/** 仅供测试：当前挂着几对监听器 */
export function mountedGuardCount() {
  return mounted.size
}
