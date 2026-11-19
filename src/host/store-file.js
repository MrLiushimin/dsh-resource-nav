/**
 * 落盘 —— 只做「读一份 / 写一份」，不含业务规则。
 *
 * 三条硬约定（都是从 workbench-hub 的真实事故里学来的）：
 *   1) 目录在 createStore() 时算一次，**不要在每次请求里现读 process.env.DSH_HOME**。
 *      集合插件运行时会临时把 DSH_HOME 指向「这个工作台的数据目录」，
 *      而请求是 apply 之后才来的，那时候 env 早就还原了。
 *   2) 写盘先写 .tmp 再 rename：中途断电/崩溃也不会留下半个 JSON。
 *   3) 读盘要剥 BOM：用 PowerShell 或记事本保存过的 JSON 前面会有 \uFEFF，
 *      JSON.parse 直接抛错，用户只会看到「面板白屏」而不知道原因。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const STATE_FILE = 'state.json'

/** DSH 主目录（与沙箱、集合的隔离逻辑保持同一套推导） */
export function dshHome(env = process.env) {
  return env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

export function readJson(file, fallback = null) {
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    return fallback
  }
  // 剥 BOM
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  if (!text.trim()) return fallback
  try {
    return JSON.parse(text)
  } catch {
    return fallback
  }
}

export function writeJsonAtomic(file, data) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  const text = JSON.stringify(data, null, 2)
  fs.writeFileSync(tmp, text, 'utf8')
  fs.renameSync(tmp, file)
}

/**
 * 一个最小的状态容器。
 * @param {object} opt
 * @param {string} opt.dir       数据目录（由 apply 里算好传进来）
 * @param {Function} opt.normalizeState  从 core/store.js 传进来的纯函数
 * @param {Function} opt.emptyState
 */
/**
 * 缓存指纹 = mtime + 文件字节数。
 *
 * 只用 mtime 是不够的：NTFS 的 mtime 精度有限，两次写盘落在同一毫秒时
 * mtime 完全相同，缓存会误判成「没变」继续返回旧数据 —— 用户手改完存档
 * 看不到变化，是很那种「明明改了却不生效」的诡异 bug。
 * 加上 size 之后，「同一毫秒内被替换成不同内容」就能被识别出来，
 * 代价只是一次 statSync，不用读文件。
 */
export function statKey(st) {
  return st ? st.mtimeMs + ':' + st.size : '0:0'
}

export function createStore({ dir, normalizeState, emptyState }) {
  const file = path.join(dir, STATE_FILE)
  let cache = null
  let cacheKey = '0:0'

  function statOf() {
    try {
      return fs.statSync(file)
    } catch {
      return null
    }
  }

  function load() {
    // 按 mtime+size 判断要不要重读：用户手动改过文件、或另一个实例写过，都能看到
    const st = statOf()
    const key = statKey(st)
    if (cache && key === cacheKey) return cache
    const raw = readJson(file, null)
    const { state, repaired } = raw ? normalizeState(raw) : { state: emptyState(), repaired: [] }
    cache = state
    cacheKey = key
    if (repaired.length) {
      // 修过的东西要留痕，别让用户以为数据被静默改了
      console.info('[resource-nav] 存档已修复：', repaired.join('；'))
    }
    return state
  }

  function save(next) {
    const withStamp = { ...next, updatedAt: new Date().toISOString() }
    writeJsonAtomic(file, withStamp)
    cache = withStamp
    cacheKey = statKey(statOf())
    return withStamp
  }

  return {
    dir,
    file,
    load,
    save,
    /** 纯读，不触发修复日志 */
    peek() {
      return load()
    },
  }
}
