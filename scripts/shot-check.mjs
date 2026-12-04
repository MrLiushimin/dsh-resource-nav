/**
 * 把 dist/client.js 里**真正那份** composeShot 抠出来，在真 Edge 里跑一遍：
 * 确认 canvas 合成出来的长图不是白板、顺序和正文一致、而且够清楚。
 *
 * 为什么不能靠单测：单测的 fakeDocument 没有真像素，composeShot 画出来的东西
 * 永远看不见 —— 顺序错了、糊成一团都测不出来。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const src = fs.readFileSync(path.join(process.cwd(), 'dist', 'client.js'), 'utf8')

// 按大括号配平把函数体整个抠出来（正则截取会在中间某个 } 停下，
// 得到一份语法不完整的碎片）。
function extract(name) {
  const at = src.indexOf('function ' + name + '(')
  if (at < 0) throw new Error('产物里找不到 ' + name)
  let i = src.indexOf('{', at)
  let depth = 0
  for (; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1
    else if (src[i] === '}') {
      depth -= 1
      if (depth === 0) return src.slice(at, i + 1)
    }
  }
  throw new Error('括号没配平 ' + name)
}

function grabLine(re) {
  const m = src.match(re)
  if (!m) throw new Error('产物里找不到 ' + re)
  return m[0].trim()
}

const fnSrc = extract('composeShot')
// composeShot 现在按 richParts 的**出现顺序**切块（图不再被挪到末尾），
// 所以它是个闭包：两条正则 + richParts + composeShot 得一起带上，
// 只抠 composeShot 会 ReferenceError: richParts is not defined。
const reSrc = [
  grabLine(/^ {4}var ASSET_RE = .*$/m),
  grabLine(/^ {4}var ASSET_BARE_RE = .*$/m),
].join('\n')
const partsSrc = extract('richParts')
const bundle = reSrc + '\n' + partsSrc + '\n' + fnSrc
console.log('抠出 composeShot ' + fnSrc.length + ' 字符 + richParts ' + partsSrc.length + ' 字符')

const { chromium } = await import(
  pathToFileURL(path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'playwright-core', 'index.mjs')).href
)
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage()
await page.setContent('<html><body></body></html>')

const result = await page.evaluate(async (code) => {
  /* eslint-disable no-new-func */
  // code 是「两条正则 + richParts + composeShot」拼成的一小段源码，
  // 用 new Function 包一层（而不是当表达式求值）—— 里面有多条语句。
  const composeShot = new Function(code + '\nreturn composeShot')()

  // 造一张 200x120 的图当素材（真 PNG，canvas 自己画的）
  const cv = document.createElement('canvas')
  cv.width = 200
  cv.height = 120
  const g = cv.getContext('2d')
  g.fillStyle = '#e11d48'
  g.fillRect(0, 0, 200, 120)
  g.fillStyle = '#fff'
  g.font = '20px sans-serif'
  g.fillText('IMG', 70, 70)
  const inner = cv.toDataURL('image/png')

  // 图和文字**交替**出现在正文里 —— 长图必须按这个顺序排。
  // 旧版先铺完所有文字再贴图，用户把截图放在两段话中间，长图里却跑到了最底下。
  const text = '开头这段在最上面。\n![中间那张](asset:0123456789abcdef.png)\n图之后还有一段话，它必须排在图的下方。'
  const shot = await composeShot(text, { '0123456789abcdef.png': inner })
  if (!shot) return { ok: false, why: 'composeShot 返回 null' }

  const img = new Image()
  img.src = shot
  await new Promise((r, j) => { img.onload = r; img.onerror = j })
  const probe = document.createElement('canvas')
  probe.width = img.width
  probe.height = img.height
  const pg = probe.getContext('2d')
  pg.drawImage(img, 0, 0)

  const rowDark = (y0, y1) => {
    let n = 0
    for (let y = y0; y < y1; y += 2) {
      const row = pg.getImageData(0, y, img.width, 1).data
      for (let i = 0; i < row.length; i += 4) {
        if (row[i] < 200 && row[i + 1] < 200 && row[i + 2] < 200) n += 1
      }
    }
    return n
  }
  const rowRed = (y0, y1) => {
    let n = 0
    for (let y = y0; y < y1; y += 2) {
      const row = pg.getImageData(0, y, img.width, 1).data
      for (let i = 0; i < row.length; i += 4) {
        if (row[i] > 150 && row[i + 1] < 100 && row[i + 2] < 120) n += 1
      }
    }
    return n
  }

  // 找到红色块（图）的上下边界
  let redTop = -1
  let redBottom = -1
  for (let y = 0; y + 2 < img.height; y += 2) {
    if (rowRed(y, y + 2) > 20) {
      if (redTop < 0) redTop = y
      redBottom = y
    }
  }

  const data = pg.getImageData(0, 0, img.width, img.height).data
  let dark = 0
  let reddish = 0
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]
    const gg = data[i + 1]
    const b = data[i + 2]
    if (r < 200 && gg < 200 && b < 200) dark += 1
    if (r > 150 && gg < 100 && b < 120) reddish += 1
  }
  return {
    ok: true,
    w: img.width,
    h: img.height,
    bytes: Math.round((shot.length - 'data:image/png;base64,'.length) * 0.75),
    darkPixels: dark,
    redPixels: reddish,
    redTop,
    redBottom,
    darkAbove: redTop > 0 ? rowDark(0, redTop) : 0,
    darkBelow: redBottom > 0 ? rowDark(redBottom + 2, img.height) : 0,
  }
}, bundle)

await browser.close()

const bad = []
if (!result.ok) bad.push('没画出图：' + result.why)
else {
  console.log('  ' + result.w + 'x' + result.h + ' · ' + result.bytes + ' 字节 · 深色像素 ' + result.darkPixels + ' · 图片像素 ' + result.redPixels)
  console.log('  红色块 y=' + result.redTop + '..' + result.redBottom + ' · 上方文字 ' + result.darkAbove + ' · 下方文字 ' + result.darkBelow)
  // 2 倍物理像素：760 * 2
  if (result.w !== 1520) bad.push('宽度应该是 1520（760 的 2 倍物理像素），实际 ' + result.w)
  if (result.h < 200) bad.push('太矮了，正文没画上（' + result.h + 'px）')
  if (result.bytes < 2000) bad.push('文件太小，多半是白板（' + result.bytes + ' 字节）')
  if (result.darkPixels < 300) bad.push('几乎没深色像素 —— 文字没画上（' + result.darkPixels + '）')
  if (result.redPixels < 500) bad.push('红色块太少 —— 图没画上（' + result.redPixels + '）')
  if (result.redTop <= 0) bad.push('没找到红色块的位置')
  else {
    if (result.darkAbove < 40) bad.push('图的上方没有文字 —— 开头那段没画上')
    if (result.darkBelow < 40) bad.push('图的下方没有文字 —— 图后面那段被挪到前面去了（就是原来那个 bug）')
  }
}
console.log(bad.length ? '✖ ' + bad.join(' / ') : '✔ 长图画得出来、文字和图按正文顺序排、2 倍物理像素')
process.exit(bad.length ? 1 : 0)
