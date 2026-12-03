import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

/**
 * 富文本里的图片存在哪、叫什么、怎么读回来。
 *
 * 为什么图片不塞进 state.json：
 *   资源库每次保存都整份重写 JSON，而 `GET state` 每次面板刷新都整份读一遍。
 *   把一张 200KB 的截图 base64 进去 = 每次刷新多搬 270KB，几十张图之后
 *   面板会明显卡；而且 `writeTextAtomic` 每次都写全量，图越多写盘越慢。
 *
 * 为什么文件名是内容哈希而不是随机串：
 *   同一张图被拖进两个条目时只落一份盘；用户撤销重贴也不会攒一堆重复副本。
 *   代价是「删条目不会顺带删图」—— 见下面 sweep 的注释。
 *
 * 为什么只认这几种扩展名：
 *   这些是本机所有浏览器都能直接显示的位图。刻意**不收 svg** ——
 *   svg 是能带 script 的 XML，而它是从面板同源提供的，等于给自己开了
 *   一个 XSS 口子；nosniff 也挡不住 SVG 里内联的脚本。
 */

export const ASSET_DIR_NAME = 'assets'

/** 16 进制 16 位 + 白名单扩展名。路由拿它当白名单校验，同时挡住 ../ 穿越 */
const NAME_RE = /^[a-f0-9]{16}\.(png|jpg|gif|webp|bmp)$/

const EXT_OF_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/x-ms-bmp': 'bmp',
}

const MIME_OF_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
}

/** 单张图上限。和 readBody 的默认上限分开：这里是图片，可以放宽一点 */
export const ASSET_MAX_BYTES = 8 * 1024 * 1024

export function assetDirOf(dataDir) {
  return path.join(dataDir, ASSET_DIR_NAME)
}

export function isAssetName(name) {
  return typeof name === 'string' && NAME_RE.test(name)
}

export function contentTypeOf(name) {
  const ext = String(name || '').split('.').pop().toLowerCase()
  return MIME_OF_EXT[ext] || 'application/octet-stream'
}

/**
 * 解析 `data:image/png;base64,xxxx`。
 * 顺便把浏览器可能给的 `;charset=...` 之类的参数吃掉。
 */
export function parseDataUrl(dataUrl) {
  const s = String(dataUrl || '')
  const m = /^data:([a-z0-9.+/-]+)(?:;[^,]*)?;base64,(.*)$/i.exec(s)
  if (!m) return null
  const mime = m[1].toLowerCase()
  const ext = EXT_OF_MIME[mime]
  if (!ext) return { error: `不支持的图片格式：${mime}` }
  let buf
  try {
    buf = Buffer.from(m[2], 'base64')
  } catch {
    return { error: '图片数据不是合法的 base64' }
  }
  if (!buf.length) return { error: '图片是空的' }
  if (buf.length > ASSET_MAX_BYTES) {
    return { error: `图片太大（${Math.round(buf.length / 1024)} KB，上限 ${Math.round(ASSET_MAX_BYTES / 1024)} KB）` }
  }
  return { buf, ext, mime }
}

/**
 * 落一张图。同样的内容只写一次（先看目标文件在不在）。
 * 返回 `{ name }` 或 `{ error }` —— 不抛错，调用方统一按 error 回 400。
 */
export function saveAsset(dataDir, dataUrl) {
  const parsed = parseDataUrl(dataUrl)
  if (!parsed) return { error: '不认识的图片数据（要 data:image/...;base64,...）' }
  if (parsed.error) return { error: parsed.error }

  const hash = crypto.createHash('sha256').update(parsed.buf).digest('hex').slice(0, 16)
  const name = `${hash}.${parsed.ext}`
  const dir = assetDirOf(dataDir)
  const file = path.join(dir, name)
  try {
    fs.mkdirSync(dir, { recursive: true })
    if (!fs.existsSync(file)) {
      // 先写临时名再 rename：并发两张一样的图时，后到的 rename 覆盖前一份，
      // 内容相同所以无害；但绝不能出现「写了一半的文件被当成完整图片读走」。
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
      fs.writeFileSync(tmp, parsed.buf)
      fs.renameSync(tmp, file)
    }
  } catch (e) {
    return { error: `存图片失败：${e.message}` }
  }
  return { name, bytes: parsed.buf.length, mime: parsed.mime }
}

/** 读一张图；不存在返回 null（路由据此回 404，而不是 500） */
export function readAsset(dataDir, name) {
  if (!isAssetName(name)) return null
  const file = path.join(assetDirOf(dataDir), name)
  try {
    const st = fs.statSync(file)
    if (!st.isFile()) return null
    return { buf: fs.readFileSync(file), size: st.size, mtimeMs: st.mtimeMs }
  } catch {
    return null
  }
}

/**
 * 从一段富文本里挑出它引用了哪些图。
 *
 * 认两种写法，都是为了「手写/粘贴也能用」：
 *   ![说明](asset:abc123.png)      —— 渲染器产出的规范写法
 *   asset:abc123.png               —— 直接贴名字（少数情况，渲染时也认）
 * 注意别把 `asset:` 前面紧跟 `]` 的情况算两遍：用 set 天然去重。
 */
export function usedAssets(text) {
  const out = new Set()
  const s = String(text || '')
  const re = /asset:([a-f0-9]{16}\.(?:png|jpg|gif|webp|bmp))/gi
  let m
  while ((m = re.exec(s))) out.add(m[1])
  return out
}

/**
 * 把库里所有条目引用到的图名收成一个集合。导出要按它打包。
 */
export function referencedAssets(items) {
  const out = new Set()
  for (const it of Array.isArray(items) ? items : []) {
    for (const name of usedAssets(it && it.target)) out.add(name)
  }
  return out
}

/**
 * 清掉没有任何条目引用的图。**只在显式调用时跑**，不在每次保存时跑 ——
 * 用户可能刚删掉一个条目、下一秒又「撤销」把它加回来（导入备份），
 * 那时候自动清理已经把图删了，回来的是个破图。
 */
export function sweepAssets(dataDir, items) {
  const keep = referencedAssets(items)
  const dir = assetDirOf(dataDir)
  let entries = []
  try {
    entries = fs.readdirSync(dir)
  } catch {
    return { removed: 0, kept: keep.size, bytes: 0 }
  }
  let removed = 0
  let bytes = 0
  for (const name of entries) {
    if (keep.has(name)) continue
    if (!isAssetName(name)) continue
    const file = path.join(dir, name)
    try {
      bytes += fs.statSync(file).size
      fs.unlinkSync(file)
      removed += 1
    } catch { /* 删不掉就留着，不影响别的 */ }
  }
  return { removed, kept: keep.size, bytes }
}

/** 目录里现有多少张图、占多大。面板上那句「共 N 张图」用它 */
export function assetStats(dataDir) {
  const dir = assetDirOf(dataDir)
  let names = []
  try {
    names = fs.readdirSync(dir).filter(isAssetName)
  } catch {
    return { count: 0, bytes: 0 }
  }
  let bytes = 0
  for (const name of names) {
    try { bytes += fs.statSync(path.join(dir, name)).size } catch { /* 忽略 */ }
  }
  return { count: names.length, bytes }
}
