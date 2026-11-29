/**
 * 特权操作的留痕（append-only JSONL）。STANDARD §3.7.1 要求对「任意代码执行 /
 * shell / HTTP 写 / patch·profile·package.json 重写 / 改官方文件」这五类做四件套：
 * **auth + 显式确认 + 回滚 + 审计**。本插件三件齐（`requestRejection` 鉴权、
 * `confirmBox` 确认、导入前写 `backups/`），**审计一直缺**：打开器被改过、
 * 某个条目被「打开」过几十次、导入覆盖了多少条 —— 全靠 console 那几行，
 * 进程一重启就没了。用户来问「昨天那个打开方式是谁加的」时手上什么都没有。
 *
 * 为什么是 JSONL 而不是又一个 state 字段：这个文件的第一用途是「人去看」和
 * 「事后 grep」，追加写比 schema 迁移便宜；而且它不能和 state.json 共用一个
 * 文件 —— 那个文件的每次保存都会整份重写，混进来会把审计冲掉。
 *
 * 为什么拆成几个小工厂：`code-quality` 盯「超过 150 行的函数」，一个函数
 * 写完 160 行直接判红。拆的是「写 / 轮转 / 读」三件本来就能分开说清的事。
 */

import fs from 'node:fs'
import path from 'node:path'

import { writeTextAtomic } from './store-file.js'

/** 默认保留行数。超出后只保留最近一半 + 一条轮转标记。 */
export const AUDIT_MAX_LINES = 2000
/** 轮转时保留的行数（最近的那一段）。 */
export const AUDIT_KEEP_LINES = 1000
/** 轮转标记的 action 名。读的时候据此判断「文件被重写过」。 */
export const AUDIT_ROTATE = '__rotate__'

/**
 * 哪些动作算「特权操作」。
 *
 * 判据不是「它会不会写盘」，而是「它能不能让用户的机器做点什么，或者
 * 不可逆地盖掉用户已有的东西」：
 *   · open / reveal —— 拉起用户配置里的任意程序或资源管理器，是代码执行面；
 *   · pick          —— 弹系统文件对话框，会短暂阻塞宿主；
 *   · import/apply / import —— 唯一「外部数据直接进来」的入口，会覆盖条目。
 * `settings` / `filter` / `export` 不进来：它们只动本插件自己的偏好或读。
 */
export const PRIVILEGED = new Set(['open', 'reveal', 'pick', 'import/apply', 'import'])

/** 读整个文件并按行切开。文件不存在时返回空数组（第一次写之前是正常的）。 */
function readLines(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.length > 0)
  } catch {
    return []
  }
}

/** 解析一行；坏行返回 null（调用方负责把它记进 `tornLines`）。 */
function parseLine(line) {
  try {
    const v = JSON.parse(line)
    return v && typeof v === 'object' ? v : null
  } catch {
    return null
  }
}

/**
 * 轮转：只留最近 keepLines 行，并在开头写一条轮转标记。
 *
 * 标记里带 `fromSeq` —— 读的时候「首条 seq 跳变且没有轮转标记」就能判定成
 * 「这个文件被别人重写过」，而不是我们自己轮转的（§3.5.3 要求增量统计能
 * 发现日志被重写/截短；只看行数变少不够，轮转也会让行数变少）。
 */
function rotateFile(file, keepLines, seq) {
  const lines = readLines(file)
  if (lines.length <= keepLines) return { rotated: false }
  const kept = lines.slice(lines.length - keepLines)
  const firstKept = parseLine(kept[0])
  const marker = JSON.stringify({
    seq,
    at: new Date().toISOString(),
    action: AUDIT_ROTATE,
    fromSeq: firstKept && typeof firstKept.seq === 'number' ? firstKept.seq : null,
    kept: keepLines,
  })
  try {
    // 轮转是「整份重写」，必须走原子写（同目录临时文件 → fsync → rename）。
    // 不自己拼 tmp + rename：那只是「目录项换了个指针」，内容没落盘，断电后
    // 审计文件会变成半截 —— 而它恰好是唯一能说清发生什么的东西。
    writeTextAtomic(file, marker + '\n' + kept.join('\n') + '\n')
  } catch (err) {
    console.warn('[resource-nav] 审计日志轮转失败：' + (err && err.message ? err.message : String(err)))
    return { rotated: false }
  }
  return { rotated: true }
}

/**
 * 读最近的记录。
 *
 * `stats.torn` 是解析失败的坏行条数（进程被杀在写一半时会出现），
 * `tornLines` 保留它们的前 120 字符 —— **坏行不丢**，否则「审计文件坏了」
 * 这件事会被读路径静默抹平。
 */
function readFrom(file, state, limit) {
  const lines = readLines(file)
  const entries = []
  const tornLines = []
  for (const line of lines) {
    const rec = parseLine(line)
    if (rec) entries.push(rec)
    else tornLines.push(line.slice(0, 120))
  }
  const rotations = entries.filter((e) => e.action === AUDIT_ROTATE).length
  const stats = {
    file,
    lines: lines.length,
    records: entries.length,
    firstSeq: entries.length ? entries[0].seq : 0,
    lastSeq: entries.length ? entries[entries.length - 1].seq : 0,
    rotations,
    torn: tornLines.length,
    tornLines,
    rewritten: false,
    shrunk: false,
  }
  const last = state.lastStats
  if (last) {
    const jumped = stats.firstSeq > last.firstSeq
    if (jumped && rotations === last.rotations) stats.rewritten = true
    if (stats.lines < last.lines && rotations === last.rotations && !jumped) stats.shrunk = true
  }
  state.lastStats = { lines: stats.lines, firstSeq: stats.firstSeq, rotations }

  const n = Number(limit) > 0 ? Number(limit) : 100
  return { entries: entries.slice(Math.max(0, entries.length - n)), stats }
}

/** seq 从磁盘上接着数，不重置 —— 否则重启之后同一条记录会有两个 seq。 */
function currentSeq(state, file) {
  if (state.seq !== null) return state.seq
  let max = 0
  for (const line of readLines(file)) {
    const rec = parseLine(line)
    if (rec && typeof rec.seq === 'number' && rec.seq > max) max = rec.seq
  }
  state.seq = max
  return max
}

/**
 * 追加一条。
 *
 * `entry.action` 必填（没有它这条记录事后无法归类），其余字段随意。
 * 返回写入的那条（含分配好的 seq 与 at），失败返回 null。
 */
function appendTo(file, state, maxLines, keepLines, entry) {
  const src = entry && typeof entry === 'object' ? entry : { action: String(entry || '') }
  const before = readLines(file).length
  state.seq = currentSeq(state, file) + 1
  const rec = Object.assign({}, src, {
    seq: state.seq,
    at: new Date().toISOString(),
    action: String(src.action || 'unknown'),
  })

  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    // 追加一行。单进程、单行、小于 PIPE_BUF 的 append 在 Windows 与 POSIX 上
    // 都是原子的；这里不引 writeTextAtomic（那是「整份重写」才需要的）。
    fs.appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8')
  } catch (err) {
    // 审计失败不能把业务操作弄挂 —— 但要有痕迹，否则「审计悄悄坏了」比没有更糟。
    console.warn('[resource-nav] 审计日志写入失败：' + (err && err.message ? err.message : String(err)))
    return null
  }

  if (before + 1 > maxLines) rotateFile(file, keepLines, state.seq)
  return rec
}

/**
 * 创建一个审计日志对象。
 *
 * @param {{file:string, maxLines?:number, keepLines?:number}} opts
 */
export function createAuditLog(opts = {}) {
  const file = String(opts.file || '')
  const maxLines = Number(opts.maxLines) > 0 ? Number(opts.maxLines) : AUDIT_MAX_LINES
  const keepLines = Number(opts.keepLines) > 0 ? Number(opts.keepLines) : AUDIT_KEEP_LINES
  // 内存里只记「上次读到什么样 + 分配过最大 seq」，两个都是进程内的临时态。
  const state = { seq: null, lastStats: null }

  return {
    file,
    append: (entry) => appendTo(file, state, maxLines, keepLines, entry),
    read: (limit = 100) => readFrom(file, state, limit),
    /** 只给测试用：把内存里的状态清掉，模拟「换了个进程」。 */
    _reset() {
      state.seq = null
      state.lastStats = null
    },
    stats() {
      return readFrom(file, state, 0).stats
    },
  }
}

/**
 * 只保留「能事后回答是谁干了什么」的那几个标量。
 *
 * 有意**不记录内容**：请求体里可能是用户的整份资源库（导入），把它写进
 * 审计文件等于把数据抄一遍，而且文件会瞬间涨到几十 MB。这里只留计数。
 */
export function summarizeTarget(body) {
  if (!body || typeof body !== 'object') return null
  const out = {}
  if (typeof body.id === 'string') out.id = body.id.slice(0, 80)
  if (typeof body.kind === 'string') out.kind = body.kind.slice(0, 24)
  if (typeof body.type === 'string') out.type = body.type.slice(0, 24)
  if (typeof body.mode === 'string') out.mode = body.mode.slice(0, 16)
  if (Number.isInteger(body.openerIndex)) out.openerIndex = body.openerIndex
  if (body.dryRun === true) out.dryRun = true
  const doc = body.doc || body.state
  if (doc && typeof doc === 'object') {
    if (Array.isArray(doc.items)) out.items = doc.items.length
    if (Array.isArray(doc.nodes)) out.nodes = doc.nodes.length
  }
  if (Array.isArray(body.nodeIds)) out.nodeIds = body.nodeIds.length
  if (Array.isArray(body.itemIds)) out.itemIds = body.itemIds.length
  return Object.keys(out).length ? out : null
}

/**
 * 「是谁」。
 *
 * 这个插件的鉴权只有一道 cookie（`connection.requestRejection`），拿不到
 * 用户名；所以「是谁」只能落到「从哪来的」：loopback 还是局域网。
 * 刻意**不记 IP**：本机跑的场景里它恒为 127.0.0.1，写进去只是噪音，
 * 而一旦被反代，IP 也可能是代理的 —— 记一个不说明任何事的字段，
 * 会让人误以为审计回答了「谁」这个问题。
 */
export function actorOf(req) {
  let host = ''
  try {
    host = String((req && req.headers && req.headers.host) || '')
  } catch { host = '' }
  const authority = host.replace(/:\d+$/, '')
  const loopback =
    authority === '127.0.0.1' || authority === 'localhost' || authority === '[::1]' || authority === '::1'
  return loopback ? 'local' : 'remote'
}
