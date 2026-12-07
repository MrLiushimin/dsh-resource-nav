/**
 * 浏览器书签：解析 Chrome 系 JSON + 生成 Netscape HTML。
 *
 * 这块是全纯的，所以这里的用例盯的是「形状」和「丢掉什么」：
 *   · 解析结果必须和 parseBookmarksHtml 同构（否则 bookmarksToDoc 要写两遍）
 *   · 空 root 不建分组（不然左栏凭空多出空「移动设备书签」）
 *   · date_added 必须原样保留字符串（1.3e16 超过安全整数，转数字会静默丢精度）
 *   · 生成 HTML 只收 url 且必须能被 isImportableUrl 认可，其余全计进 skipped
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  BROWSER_SOURCES,
  bookmarksJsonToTree,
  buildBookmarksHtml,
  escHtml,
  parseBookmarksJsonText,
  sourceDirs,
} from '../src/core/browsers.js'
import { parseBookmarksHtml } from '../src/core/bookmarks.js'

/** 一份最小但形状完整的 Chrome Bookmarks */
function chromeJson() {
  return {
    checksum: 'abc',
    version: 1,
    roots: {
      bookmark_bar: {
        type: 'folder',
        name: '书签栏',
        children: [
          { type: 'url', name: 'GitHub', url: 'https://github.com', date_added: '13237981664469037' },
          {
            type: 'folder',
            name: '开发',
            children: [
              { type: 'url', name: 'MDN', url: 'https://developer.mozilla.org' },
              // 下面这条会被丢：javascript: 不是能打开的网址
              { type: 'url', name: '书签小工具', url: 'javascript:void(0)' },
            ],
          },
        ],
      },
      other: { type: 'folder', name: '其他书签', children: [] },
      synced: {
        type: 'folder',
        name: '移动设备书签',
        children: [{ type: 'url', name: '手机上存的', url: 'https://m.example' }],
      },
    },
  }
}

test('parseBookmarksJsonText：剥 BOM、认形状、坏 JSON 不炸', () => {
  const ok = parseBookmarksJsonText('\uFEFF' + JSON.stringify(chromeJson()))
  assert.equal(ok.ok, true)
  assert.equal(ok.json.version, 1)

  assert.equal(parseBookmarksJsonText('').error, 'empty')
  assert.equal(parseBookmarksJsonText('   ').error, 'empty')
  assert.equal(parseBookmarksJsonText('{ 坏的').error, 'json')
  // 是合法 JSON 但不是书签文件（没有 roots）—— 不能当空库导进去，要说形状不对
  assert.equal(parseBookmarksJsonText('{"a":1}').error, 'shape')
})

test('bookmarksJsonToTree：层级、标题、可打开的网址', () => {
  const tree = bookmarksJsonToTree(chromeJson())
  assert.equal(tree.bookmarks.length, 3)
  const gh = tree.bookmarks.find((b) => b.title === 'GitHub')
  assert.equal(gh.url, 'https://github.com')
  assert.deepEqual(gh.folderPath, ['书签栏'])
  const mdn = tree.bookmarks.find((b) => b.title === 'MDN')
  assert.deepEqual(mdn.folderPath, ['书签栏', '开发'], '子文件夹要带完整路径')
  assert.equal(tree.skipped, 1, 'javascript: 那条要被丢掉并计数')
  assert.equal(tree.total, 4, '总共见过 4 条 url')
})

test('bookmarksJsonToTree：空 root 不建分组，但在 roots 里留一条说明', () => {
  const tree = bookmarksJsonToTree(chromeJson())
  // 「其他书签」是空 root，不该变成分组；「移动设备书签」有 1 条，要建
  assert.deepEqual(tree.folders.map((f) => f.name).sort(), ['书签栏', '开发', '移动设备书签'])
  const other = tree.roots.find((r) => r.key === 'other')
  assert.ok(other, '空 root 也要列出来，界面才能说「这里本来就是空的」')
  assert.equal(other.urls, 0)
  assert.equal(other.folders, 0)
})

test('bookmarksJsonToTree：date_added 原样留字符串，不许转数字', () => {
  const tree = bookmarksJsonToTree(chromeJson())
  const gh = tree.bookmarks.find((b) => b.title === 'GitHub')
  assert.equal(gh.addDate, '13237981664469037', '1.3e16 超安全整数，转数字会丢精度')
  assert.equal(typeof gh.addDate, 'string')
})

test('bookmarksJsonToTree：和 parseBookmarksHtml 同构，能喂给同一套文档转换', async () => {
  const a = bookmarksJsonToTree(chromeJson())
  const html = `<DL><p>
    <DT><H3>书签栏</H3>
    <DL><p>
      <DT><A HREF="https://github.com">GitHub</A>
      <DT><H3>开发</H3>
      <DL><p>
        <DT><A HREF="https://developer.mozilla.org">MDN</A>
      </DL><p>
    </DL><p>
  </DL><p>`
  const b = parseBookmarksHtml(html)
  // 键必须齐，缺一个 bookmarksToDoc 就会在那边炸
  for (const key of ['folders', 'bookmarks', 'skipped', 'total']) {
    assert.ok(Object.prototype.hasOwnProperty.call(a, key), '直读结果缺少 ' + key)
    assert.ok(Object.prototype.hasOwnProperty.call(b, key), 'HTML 解析结果缺少 ' + key)
  }
  // 字段形状也要一致，否则两条入口要写两套转换
  const shapeOf = (o) => Object.keys(o).sort().join(',')
  assert.equal(shapeOf(a.bookmarks[0]), shapeOf(b.bookmarks[0]))
  assert.equal(shapeOf(a.folders[0]), shapeOf(b.folders[0]))
  // 网址对不上是正常的：直读那份还多了「移动设备书签」里的 https://m.example，
  // HTML 那份没有。这里比的是「两边都有的那些」——同构说的是形状，不是内容。
  const aUrls = a.bookmarks.map((x) => x.url)
  for (const bm of b.bookmarks) assert.ok(aUrls.includes(bm.url), 'HTML 里的 ' + bm.url + ' 直读也该有')
})

test('bookmarksJsonToTree：脏输入一律当空，不抛', () => {
  for (const bad of [null, undefined, 0, 'x', [], { roots: null }, { roots: [] }]) {
    const tree = bookmarksJsonToTree(bad)
    assert.equal(tree.bookmarks.length, 0)
    assert.equal(tree.folders.length, 0)
  }
  // 成环：child 指回祖先。不能卡死，depth 兜住
  const loop = { type: 'folder', name: '环', children: [] }
  loop.children.push(loop)
  const tree = bookmarksJsonToTree({ roots: { bookmark_bar: loop } })
  assert.ok(tree.folders.length >= 1)
})

test('escHtml：& 先换，不许把自己换出来的实体再换一遍', () => {
  assert.equal(escHtml('a&b<c>d"e'), 'a&amp;b&lt;c&gt;d&quot;e')
  assert.equal(escHtml('<a href="x">'), '&lt;a href=&quot;x&quot;&gt;')
  assert.equal(escHtml(null), '')
})

test('buildBookmarksHtml：只收 url、层级保留、别的类型计入 skipped', () => {
  const state = {
    nodes: [
      { id: 'n1', name: '开发', parentId: null, order: 1 },
      { id: 'n2', name: 'ESP', parentId: 'n1', order: 0 },
    ],
    items: [
      { id: 'i1', type: 'url', title: 'GitHub', target: 'https://github.com', nodeId: 'n1', order: 0 },
      { id: 'i2', type: 'url', title: 'ESP 文档', target: 'https://docs.espressif.com', nodeId: 'n2', order: 0 },
      { id: 'i3', type: 'file', title: '本地笔记', target: 'D:/notes.md', nodeId: null, order: 0 },
      { id: 'i4', type: 'text', title: '一段话', target: '随便写点', nodeId: null, order: 0 },
      { id: 'i5', type: 'url', title: '坏链接', target: 'javascript:void(0)', nodeId: null, order: 0 },
    ],
  }
  const out = buildBookmarksHtml(state, {})
  assert.equal(out.counts.bookmarks, 2)
  assert.equal(out.counts.folders, 2)
  assert.equal(out.counts.skipped, 3, 'file / text / 坏 url 都不该进浏览器')

  assert.match(out.html, /<!DOCTYPE NETSCAPE-Bookmark-file-1>/)
  assert.match(out.html, /<DT><H3>开发<\/H3>/)
  assert.match(out.html, /<DT><H3>ESP<\/H3>/)
  assert.match(out.html, /<A HREF="https:\/\/docs\.espressif\.com">ESP 文档<\/A>/)
  assert.doesNotMatch(out.html, /notes\.md/, '本地文件不该出现在浏览器书签里')
  assert.doesNotMatch(out.html, /javascript:/)
})

test('buildBookmarksHtml：生成的 HTML 能被自己的解析器读回来（往返保住层级和网址）', () => {
  const state = {
    nodes: [
      { id: 'n1', name: '书签栏', parentId: null, order: 0 },
      { id: 'n2', name: '开发', parentId: 'n1', order: 0 },
    ],
    items: [
      { id: 'i1', type: 'url', title: 'GitHub', target: 'https://github.com', nodeId: 'n1', order: 0 },
      { id: 'i2', type: 'url', title: 'MDN', target: 'https://developer.mozilla.org', nodeId: 'n2', order: 0 },
    ],
  }
  const html = buildBookmarksHtml(state, {}).html
  const back = parseBookmarksHtml(html)
  assert.equal(back.bookmarks.length, 2)
  assert.deepEqual(back.bookmarks.map((b) => b.title).sort(), ['GitHub', 'MDN'])
  const mdn = back.bookmarks.find((b) => b.title === 'MDN')
  assert.deepEqual(mdn.folderPath, ['书签栏', '开发'], '层级要原样回来')
})

test('buildBookmarksHtml：文件夹和条目按 order 混排', () => {
  const state = {
    nodes: [{ id: 'n1', name: '子分组', parentId: null, order: 1 }],
    items: [
      { id: 'i1', type: 'url', title: '先来的', target: 'https://a.example', nodeId: null, order: 0 },
      { id: 'i2', type: 'url', title: '后来的', target: 'https://b.example', nodeId: null, order: 2 },
    ],
  }
  const html = buildBookmarksHtml(state, {}).html
  const at = (s) => html.indexOf(s)
  assert.ok(at('先来的') < at('子分组'), 'order 0 的条目要在 order 1 的分组之前')
  assert.ok(at('子分组') < at('后来的'), 'order 2 的条目要在分组之后')
})

test('buildBookmarksHtml：节点 id 成环不无限递归', () => {
  const state = {
    nodes: [
      { id: 'a', name: 'A', parentId: 'b', order: 0 },
      { id: 'b', name: 'B', parentId: 'a', order: 0 },
    ],
    items: [],
  }
  const out = buildBookmarksHtml(state)
  assert.equal(out.counts.bookmarks, 0)
  // 环里的两个分组谁都不是 ROOT 的孩子 —— 一个都不该被输出，但不能抛
  assert.equal(out.counts.folders, 0)
})

test('sourceDirs：按平台拼绝对路径，未知平台当 linux', () => {
  const chrome = BROWSER_SOURCES.find((s) => s.id === 'chrome')
  const win = sourceDirs(chrome, 'win32', 'C:\\Users\\x')
  assert.equal(win[0], 'C:\\Users\\x\\AppData/Local/Google/Chrome/User Data')
  assert.ok(win.length >= 2, 'Chrome 有稳定版/Beta/SxS 好几份')

  const mac = sourceDirs(chrome, 'darwin', '/Users/x')
  assert.equal(mac[0], '/Users/x/Library/Application Support/Google/Chrome')

  const weird = sourceDirs(chrome, 'plan9', '/home/x')
  assert.equal(weird[0], '/home/x/.config/google-chrome', '不认识的平台按 linux 找')
})
