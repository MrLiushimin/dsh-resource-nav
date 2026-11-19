/**
 * 浏览器书签解析。
 *
 * 样本用的是真实 Chrome 导出的形状（带 <DT><H3> / <DL><p> 嵌套，
 * 且故意留几个没闭合的标签 —— 真实文件就是这样，浏览器自己也容忍）。
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { bookmarksToDoc, decodeEntities, isImportableUrl, parseBookmarksHtml } from '../src/core/bookmarks.js'

const SAMPLE = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1700000000" LAST_MODIFIED="1700000000">书签栏</H3>
    <DL><p>
        <DT><A HREF="https://github.com" ADD_DATE="1700000001">GitHub</A>
        <DT><A HREF="https://news.ycombinator.com">Hacker News</A>
        <DT><H3>开发</H3>
        <DL><p>
            <DT><A HREF="https://developer.mozilla.org">MDN &amp; docs</A>
            <DT><A HREF="https://stackoverflow.com">Stack Overflow</A>
            <DT><H3>前端</H3>
            <DL><p>
                <DT><A HREF="https://vuejs.org">Vue</A>
            </DL><p>
        </DL><p>
    </DL><p>
    <DT><H3>其他书签</H3>
    <DL><p>
        <DT><A HREF="javascript:void(0)">这个打不开</A>
        <DT><A HREF="chrome://settings">浏览器设置</A>
        <DT><A HREF="file:///D:/notes.md">本地笔记</A>
    </DL><p>
</DL><p>
`

describe('书签文件解析', () => {
  const parsed = parseBookmarksHtml(SAMPLE)

  it('数得清：一共几条、跳过几条', () => {
    assert.equal(parsed.total, 8)
    assert.equal(parsed.skipped, 2, 'javascript: 和 chrome:// 打不开，不该进库')
    assert.equal(parsed.bookmarks.length, 6)
  })

  it('只收真能打开的协议（http/https/file/ftp）', () => {
    assert.ok(parsed.bookmarks.every((b) => /^(https?|file|ftp):/i.test(b.url)))
    assert.ok(!parsed.bookmarks.some((b) => b.title === '这个打不开'))
    assert.ok(parsed.bookmarks.some((b) => b.title === '本地笔记'), 'file:// 是允许的')
  })

  it('保留目录层级：Vue 在 书签栏 > 开发 > 前端 里', () => {
    const vue = parsed.bookmarks.find((b) => b.title === 'Vue')
    assert.deepEqual(vue.folderPath, ['书签栏', '开发', '前端'])
  })

  it('顶层书签直接挂在「书签栏」下', () => {
    const gh = parsed.bookmarks.find((b) => b.title === 'GitHub')
    assert.deepEqual(gh.folderPath, ['书签栏'])
  })

  it('HTML 实体要还原（&amp; → &）', () => {
    const mdn = parsed.bookmarks.find((b) => b.url === 'https://developer.mozilla.org')
    assert.equal(mdn.title, 'MDN & docs')
  })

  it('文件夹清单包含中间层，不只是叶子', () => {
    const names = parsed.folders.map((f) => f.name)
    assert.ok(names.includes('书签栏'))
    assert.ok(names.includes('开发'))
    assert.ok(names.includes('前端'))
    assert.ok(names.includes('其他书签'))
  })

  it('没闭合的标签不会把后面的内容吞掉', () => {
    const sloppy = `<DL><p>
      <DT><H3>残缺</H3>
      <DL><p>
        <DT><A HREF="https://a.example">A</A>
        <DT><A HREF="https://b.example">B</A>
    </DL><p>`
    const r = parseBookmarksHtml(sloppy)
    assert.equal(r.bookmarks.length, 2)
    assert.deepEqual(r.bookmarks[0].folderPath, ['残缺'])
  })

  it('空输入 / null 不炸', () => {
    for (const bad of ['', null, undefined, '不是书签文件']) {
      const r = parseBookmarksHtml(bad)
      assert.deepEqual(r.bookmarks, [])
      assert.equal(r.total, 0)
    }
  })

  it('没有标题的书签用 url 顶替（不能是空白卡片）', () => {
    const r = parseBookmarksHtml('<DL><p><DT><A HREF="https://x.example"></A></DL><p>')
    assert.equal(r.bookmarks[0].title, 'https://x.example')
  })
})

describe('isImportableUrl', () => {
  it('认 http/https/file/ftp', () => {
    for (const u of ['http://a', 'https://a', 'file:///D:/x', 'FTP://a']) {
      assert.equal(isImportableUrl(u), true, u)
    }
  })
  it('拒绝 javascript: / chrome:// / place: / 空 / 裸路径', () => {
    for (const u of ['javascript:void(0)', 'chrome://settings', 'place:type=6', '', '   ', 'D:\\x.txt', 'www.a.com']) {
      assert.equal(isImportableUrl(u), false, u)
    }
  })
})

describe('decodeEntities', () => {
  it('常见实体还原', () => {
    assert.equal(decodeEntities('a &amp; b &lt;c&gt; &quot;d&quot; &#39;e&#39;'), 'a & b <c> "d" \'e\'')
  })
  it('不认识的实体原样留着', () => {
    assert.equal(decodeEntities('&unknown;'), '&unknown;')
  })
})

describe('书签 → 导入文档', () => {
  const parsed = parseBookmarksHtml(SAMPLE)

  it('文档结构和导出文件同构（走同一条导入路）', () => {
    const doc = bookmarksToDoc(parsed)
    assert.equal(doc.kind, 'resource-nav-bookmarks')
    assert.ok(Array.isArray(doc.nodes))
    assert.ok(Array.isArray(doc.items))
    for (const it of doc.items) {
      assert.equal(it.type, 'url')
      assert.ok(it.target)
    }
  })

  it('文件夹变成分组，父子关系对得上', () => {
    const doc = bookmarksToDoc(parsed)
    const byName = new Map()
    for (const n of doc.nodes) if (!byName.has(n.name)) byName.set(n.name, n)
    const dev = byName.get('开发')
    const fe = byName.get('前端')
    assert.equal(fe.parentId, dev.id)
    assert.equal(byName.get('书签栏').parentId, null)
  })

  it('同名文件夹只建一次（书签文件里会重复出现）', () => {
    const doc = bookmarksToDoc(parsed)
    const names = doc.nodes.map((n) => n.name)
    assert.equal(names.filter((x) => x === '开发').length, 1)
  })

  it('书签挂到对应分组下', () => {
    const doc = bookmarksToDoc(parsed)
    const vue = doc.items.find((i) => i.title === 'Vue')
    const fe = doc.nodes.find((n) => n.name === '前端')
    assert.equal(vue.nodeId, fe.id)
  })

  it('prefix 会多套一层容器，方便日后整个删掉', () => {
    const doc = bookmarksToDoc(parsed, { prefix: 'Chrome 书签' })
    const top = doc.nodes.filter((n) => n.parentId === null)
    assert.equal(top.length, 1)
    assert.equal(top[0].name, 'Chrome 书签')
    const bar = doc.nodes.find((n) => n.name === '书签栏')
    assert.equal(bar.parentId, top[0].id)
  })

  it('不保留根文件夹时，少一层嵌套', () => {
    const doc = bookmarksToDoc(parsed, { keepRootFolders: false })
    const top = doc.nodes.filter((n) => n.parentId === null).map((n) => n.name)
    assert.ok(!top.includes('书签栏'))
    assert.ok(top.includes('开发'))
  })

  it('分组 order 在同层内是递增的，不会全是 0', () => {
    const doc = bookmarksToDoc(parsed)
    const byParent = new Map()
    for (const n of doc.nodes) {
      const k = n.parentId == null ? 'ROOT' : n.parentId
      if (!byParent.has(k)) byParent.set(k, [])
      byParent.get(k).push(n.order)
    }
    for (const orders of byParent.values()) {
      assert.equal(new Set(orders).size, orders.length, '同层 order 不能重复（重复了排序就靠 id 兜底，看着乱）')
    }
  })

  it('空文件夹也会建出来（空分组也是组织方式）', () => {
    const r = parseBookmarksHtml('<DL><p><DT><H3>空文件夹</H3><DL><p></DL><p></DL><p>')
    const doc = bookmarksToDoc(r)
    assert.ok(doc.nodes.some((n) => n.name === '空文件夹'))
    assert.equal(doc.items.length, 0)
  })
})
