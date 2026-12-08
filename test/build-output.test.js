// 构建产物的契约 —— 单测都只 import src/ 下的模块，所以「产物少了一个导出」
// 这种问题在 800+ 条断言里一条都照不到。
//
// 事故背景：`scripts/build-host.mjs` 内联时把 `export const name = ...` 的
// 前缀剥掉，从头到尾没补回来，dist/host.js 里只剩 `export default`。产物能跑、
// 功能正常、界面正常，只是 Cordis 读不到 `name`。官方校验器只给了一句
// `INFO [2.1.7] 未找到 export const name（仅 client 或非标准形态时忽略）`，
// 那句「可能只是 client 形态」把真问题盖住了（这确实是 host 插件）。
//
// 判据选在这里而不是「跑一遍构建看输出」：构建脚本自己也会断言，但那是
// 自证；这条从**产物文件**读，验的是「disk 上真正会被 dsh 加载的那份东西」。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(import.meta.dirname, '..')
const DIST = path.join(root, 'dist', 'host.js')
const ENTRY = path.join(root, 'src', 'host.js')

/** 从源码里抠出 `export const/let/var/function/class <name>` 的名单。 */
function namedExportsOf(src) {
  return [...src.matchAll(/^export\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1])
}

/**
 * 产物导出的具名清单。
 *
 * 两种形态都要认：内联 `export const name = …` 与汇总 `export { name }`。
 * 判据是「导出了没有」，不是「用了哪种写法」—— 否则哪天换个写法，
 * 检查就跟着失灵，而它本来要防的正是「悄悄少了一个名字」。
 */
function exportedNamesOf(out) {
  const names = new Set()
  for (const m of out.matchAll(/^export\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1])
  for (const b of out.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const s of b[1].split(',')) {
      const n = s.trim().split(/\s+as\s+/).pop()
      if (n) names.add(n)
    }
  }
  return names
}

test('dist/host.js 存在（先构建，不然这条没有意义）', () => {
  assert.ok(fs.existsSync(DIST), '缺 dist/host.js：先跑 npm run build')
})

test('src/host.js 的每一个具名导出都出现在产物里', () => {
  const want = namedExportsOf(fs.readFileSync(ENTRY, 'utf8'))
  assert.ok(want.length >= 3, 'src/host.js 至少应该有 name/ROUTE/requestRejection 三个具名导出，实际 ' + want.length)
  const have = exportedNamesOf(fs.readFileSync(DIST, 'utf8'))
  for (const n of want) {
    assert.ok(have.has(n), '产物少了具名导出 ' + n + '（src/host.js 有，dist/host.js 没有）')
  }
})

test('name 在产物里是**字面量**形态（校验器 2.1.7 用字面正则找它）', () => {
  // 官方校验器 dsh-plugin-standard@2.2.1 的 extractExportName 跑的是
  //   /export\s+const\s+name\s*=\s*['"]([^'"]+)['"]/
  // 对 `pkg.main` 扫一遍。`export { name }` 语义上等价但它匹配不到，于是只给
  // INFO「未找到 export const name（仅 client 或非标准形态时忽略）」——
  // 那句措辞会让人以为是 client 插件，而其实只是写法不合它的口味。
  // 这条断言钉住「产物里就是那种写法」，免得哪天重构时又退回汇总导出。
  const out = fs.readFileSync(DIST, 'utf8')
  assert.match(out, /export\s+const\s+name\s*=\s*['"]dsh-resource-nav['"]/,
    '产物里必须是 `export const name = \'dsh-resource-nav\'` 这种字面量形态（汇总导出让校验器 2.1.7 看不见）')
})

test('产物可以真的 import，且 name/ROUTE/requestRejection 都拿得到', async () => {
  const url = pathToFileURL(DIST).href + '?t=' + Date.now()
  const mod = await import(url)
  assert.equal(mod.name, 'dsh-resource-nav', 'Cordis 靠这个登记条目，丢了就得多靠 package.json 兜')
  assert.equal(mod.ROUTE, '/resource-nav')
  assert.equal(typeof mod.requestRejection, 'function')
  assert.ok(mod.default && typeof mod.default === 'object', '默认导出（service 形态）不能丢')
})

test('package.json 的 name 与产物里的 name 一致', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const src = fs.readFileSync(ENTRY, 'utf8')
  const m = /export\s+const\s+name\s*=\s*'([^']+)'/.exec(src)
  assert.ok(m, 'src/host.js 里找不到 export const name')
  assert.equal(m[1], pkg.name, '产物里的 name 必须等于包名，否则插件中心对不上号')
})

test('dist 下的每张图都被某个文件引用（没人引用的图会白占发布包）', () => {
  // 判据来源：`files` 里有 `dist`，所以 dist 下一切都会进 tgz。
  // 事故背景：4 张一次性探测截图（probe-bookmarks / probe-import /
  // shot-backup / shot-backup-hub，合计 173,300 字节）留在 dist 里，
  // 全仓零引用，却跟着发布包一起发出去。
  const pngs = fs.readdirSync(path.join(root, 'dist')).filter((f) => f.endsWith('.png'))
  assert.ok(pngs.length > 0, 'dist 下一张图都没有，这条没有意义')

  // 收集「可能引用图片」的文本：文档、清单、源码、脚本。
  //
  // 跳过 `_` 开头的文件（一次性探针）：它们不是交付物，只是在某次排查里
  // 被随手提过一嘴。这坑真踩过 —— 灵敏度脚本里写了一次文件名，就把自己
  // 要验的那张「孤儿图」变成了「被引用」，判据当场失灵。
  const texts = []
  const collect = (p) => {
    if (path.basename(p).startsWith('_')) return
    try { texts.push(fs.readFileSync(p, 'utf8')) } catch { /* 读不到就跳过 */ }
  }
  collect(path.join(root, 'README.md'))
  // 中文版 README 同样是交付物，它引的图也算被引用（否则多语言 README 各自
  // 提不同的图时会误报孤儿）。
  collect(path.join(root, 'README_ZH.md'))
  collect(path.join(root, 'package.json'))
  for (const dir of ['docs', 'src', 'scripts', 'test']) {
    const abs = path.join(root, dir)
    if (!fs.existsSync(abs)) continue
    for (const e of fs.readdirSync(abs, { withFileTypes: true, recursive: true })) {
      if (e.isFile() && /\.(md|json|js|mjs|yml|html)$/.test(e.name)) collect(path.join(e.parentPath || e.path, e.name))
    }
  }
  const hay = texts.join('\n')

  const orphans = pngs.filter((f) => hay.indexOf(f) < 0)
  assert.deepEqual(orphans, [], '这些图在 dist 里但全仓零引用：' + orphans.join(', ') + '（删掉或补上引用）')
})
