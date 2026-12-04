/**
 * 一次性探针（跑完删）：把 dist/client.js 里**真正那份** composeShot 抠出来，
 * 在真 Edge 里跑一遍，确认 canvas 合成出来的长图不是白板。
 *
 * 为什么不能靠单测：单测的 fakeDocument 没有 getContext，composeShot 会直接
 * resolve(null) 走退路 —— 那条退路被测到了，但「画得出来」这件事没被验过。
 * 而运行中的 DSH 还是旧宿主（不认 clipMode），也没法从插件里触发。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const src = fs.readFileSync(path.join(process.cwd(), 'dist', 'client.js'), 'utf8')

// 按大括号配平把 composeShot 整个函数体抠出来（正则截取会在中间某个 }
// 停下，得到一份语法不完整的碎片）。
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
  throw new Error('括号没配平')
}

const fnSrc = extract('composeShot')
console.log('抠出 composeShot：' + fnSrc.length + ' 字符')

const { chromium } = await import(
  pathToFileURL(path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'playwright-core', 'index.mjs')).href
)
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const page = await browser.newPage()
await page.setContent('<html><body></body></html>')

const result = await page.evaluate(async (code) => {
  /* eslint-disable no-new-func */
  const composeShot = new Function('return (' + code + ')')()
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

  const plain = '第一行正文，稍微长一点，用来验证按真实字宽折行是不是真的生效了，' +
    '中英文混排 mixed English words 也应该正常换行而不是撑破右边。\n\n第二段。\n第三行。'
  const shot = await composeShot(plain, ['aaaa.png'], { 'aaaa.png': inner })
  if (!shot) return { ok: false, why: 'composeShot 返回 null' }

  // 把长图画进一个 img 再看像素：不看一眼就不知道是不是白板
  const img = new Image()
  img.src = shot
  await new Promise((r, j) => { img.onload = r; img.onerror = j })
  const probe = document.createElement('canvas')
  probe.width = img.width
  probe.height = img.height
  const pg = probe.getContext('2d')
  pg.drawImage(img, 0, 0)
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
  }
}, fnSrc)

await browser.close()

const bad = []
if (!result.ok) bad.push('没画出图：' + result.why)
else {
  console.log('  ' + result.w + 'x' + result.h + ' · ' + result.bytes + ' 字节 · 深色像素 ' + result.darkPixels + ' · 图片像素 ' + result.redPixels)
  if (result.w !== 760) bad.push('宽度应该是 760，实际 ' + result.w)
  if (result.h < 200) bad.push('太矮了，正文没画上（' + result.h + 'px）')
  if (result.bytes < 2000) bad.push('文件太小，多半是白板（' + result.bytes + ' 字节）')
  if (result.darkPixels < 300) bad.push('几乎没深色像素 —— 文字没画上（' + result.darkPixels + '）')
  if (result.redPixels < 500) bad.push('红色块太少 —— 图没画上（' + result.redPixels + '）')
}
console.log(bad.length ? '✖ ' + bad.join(' / ') : '✔ composeShot 在真浏览器里画得出图，文字和图都在')
process.exit(bad.length ? 1 : 0)
