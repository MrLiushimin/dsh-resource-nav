/**
 * 浏览器书签的磁盘那一半：找 profile、读书签、以及「这个文件是不是浏览器的书签文件」。
 *
 * 和 `core/browsers.js` 的分工：那边是纯函数（解析 JSON、生成 HTML，能在 node 里
 * 直接测），这边所有碰 `fs` 的事都收在这里，方便单独看「它到底会碰哪些路径」。
 *
 * 三条硬约束，写在最前面免得后面忘：
 *
 *   1. **只读**。`Bookmarks` 里有 `checksum`，浏览器运行时还会整份重写；
 *      替它维护内部格式，一次算错就是用户书签全没。导回浏览器只走 HTML。
 *   2. **只认已知位置**。不递归搜盘 —— 搜出来的 profile 目录可能是旧备份、
 *      可能是别的软件冒充的，导进去全是重复，而且搜盘本身会卡住面板。
 *   3. **读失败要能说人话**。浏览器正在跑时文件可能是共享读（能读），也可能
 *      真的被锁住（EBUSY/EPERM）。这时候要告诉用户「先关掉浏览器再试」，
 *      而不是甩一个 `EBUSY`。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { BROWSER_SOURCES, bookmarksJsonToTree, parseBookmarksJsonText, sourceDirs } from '../core/browsers.js'

const BOOKMARKS_FILE = 'Bookmarks'
const MAX_BYTES = 64 * 1024 * 1024 // 573 条网址的文件才 256 KB；64 MB 已经远超正常，防呆

const exists = (p) => {
  try {
    return fs.existsSync(p)
  } catch {
    return false
  }
}

const statOf = (p) => {
  try {
    return fs.statSync(p)
  } catch {
    return null
  }
}

const readDir = (p) => {
  try {
    return fs.readdirSync(p)
  } catch {
    return []
  }
}

/**
 * 从 `Local State` 里取 profile 的显示名。
 *
 * 为什么要这个：`Profile 1` / `Profile 2` 这种编号，用户根本不知道哪个是自己常用的
 * 那个。`Local State` 的 `profile.info_cache[<dir>].name` 就是浏览器界面上显示的名字
 * （本机实测是「用户1 / 用户2 / 用户3」）。取不到就回落到目录名，不能因此报错。
 */
export function readProfileNames(userDataDir) {
  const file = path.join(userDataDir, 'Local State')
  const out = {}
  if (!exists(file)) return out
  const st = statOf(file)
  if (!st || st.size > MAX_BYTES) return out
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    const cache = j && j.profile && j.profile.info_cache
    if (!cache || typeof cache !== 'object') return out
    for (const key of Object.keys(cache)) {
      const name = cache[key] && typeof cache[key].name === 'string' ? cache[key].name.trim() : ''
      if (name) out[key] = name
    }
  } catch {
    /* Local State 坏了不该影响找 profile —— 名字只是锦上添花 */
  }
  return out
}

/**
 * 扫一遍这台机器上所有能找到的 Chromium 系 profile。
 *
 * @param {{ platform: string, home: string, sources?: any[] }} opt
 */
export function scanBrowserProfiles(opt) {
  const platform = String(opt.platform || process.platform)
  // home 能显式传进来：测试里挂一个假的 DSH_HOME 更安全，
  // 也更方便验「我们造的那几个 profile 到底找没找到」。
  const home = String(opt.home || os.homedir() || '')
  const sources = Array.isArray(opt.sources) && opt.sources.length ? opt.sources : BROWSER_SOURCES

  const sourceRows = []
  const profiles = []

  for (const src of sources) {
    const dirs = sourceDirs(src, platform, home)
    let found = false
    for (const dir of dirs) {
      if (!exists(dir)) continue
      found = true
      const names = readProfileNames(dir)
      for (const sub of readDir(dir)) {
        const file = path.join(dir, sub, BOOKMARKS_FILE)
        if (!exists(file)) continue
        const st = statOf(file)
        if (!st) continue
        profiles.push({
          browser: src.id,
          browserLabel: src.label,
          // 目录名是稳定的（浏览器自己认这个），显示名只用于给人看
          profile: sub,
          profileName: names[sub] || '',
          file,
          exists: true,
          bytes: st.size,
          mtimeMs: st.mtimeMs,
          // 同目录的 `.bak` 是浏览器自己留的上一版。主文件读不出来时的唯一退路。
          hasBackup: exists(file + '.bak'),
        })
      }
    }
    sourceRows.push({ id: src.id, label: src.label, dirs, found })
  }

  // 条目多的排前面 —— 用户点这个入口，几乎总是想导最常用的那个 profile
  profiles.sort((a, b) => b.bytes - a.bytes || (a.profile < b.profile ? -1 : 1))
  return { sources: sourceRows, profiles }
}

/**
 * 读一个 profile 的书签。返回解析结果 + 是否退到了 `.bak`。
 *
 * 主文件读不出来 / 解析不了时才试 `.bak`：那是浏览器自己留的上一版，
 * 可能是几分钟前的状态，但总比什么都没有强 —— 而且会明确告诉用户用的是哪份。
 */
export function readProfileBookmarks(file) {
  const target = String(file || '')
  if (!target) return { ok: false, error: '没有指定要读哪个文件' }

  const attempts = [
    { p: target, from: 'main' },
    { p: target + '.bak', from: 'backup' },
  ]
  let lastError = null
  let locked = false

  for (const a of attempts) {
    const st = statOf(a.p)
    if (!st) continue
    if (st.size > MAX_BYTES) {
      lastError = '这个书签文件大得不像话（' + Math.round(st.size / 1024 / 1024) + ' MB），没敢读'
      continue
    }
    let text = ''
    try {
      text = fs.readFileSync(a.p, 'utf8')
    } catch (e) {
      const code = e && e.code ? String(e.code) : ''
      if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
        locked = true
        lastError = '浏览器正锁着这个文件，先把浏览器完全关掉再试一次'
      } else {
        lastError = '读不了这个文件：' + (e && e.message ? e.message : code)
      }
      continue
    }
    const parsed = parseBookmarksJsonText(text)
    if (!parsed.ok) {
      // 主文件不像是书签 JSON（可能正在被写到一半）→ 交给下一轮的 .bak
      lastError = parsed.error === 'empty' ? '这个书签文件是空的' : '这个文件不像是浏览器的书签文件'
      continue
    }
    const tree = bookmarksJsonToTree(parsed.json)
    return { ok: true, from: a.from, tree, bytes: st.size }
  }

  if (locked && !lastError) lastError = '浏览器正锁着这个文件，先把浏览器完全关掉再试一次'
  return { ok: false, error: lastError || '这个位置没有书签文件（可能浏览器还没建过书签）' }
}
