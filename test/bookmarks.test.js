/**
 * 浏览器书签解析。
 *
 * 样本用的是真实 Chrome 导出的形状（带 <DT><H3> / <DL><p> 嵌套，
 * 且故意留几个没闭合的标签 —— 真实文件就是这样，浏览器自己也容忍）。
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { bookmarksToDoc, decodeEntities, isImportableUrl, mergeDocs, parseBookmarksHtml } from '../src/core/bookmarks.js'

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

/**
 * 一次点好几个浏览器 profile 时，要把几份文档拼成一份。
 *
 * 这里守的是那个「看着能用、其实层级全丢」的坑：每份文档的 id 都从 `bmn_0`
 * 起编，直接数组拼接之后第二份的分组全都挂在别人的 id 上 —— `normalizeState()`
 * 会把它们默默提到根上，不报错，用户只看到「子目录没了」。
 */
describe('多份书签文档拼成一份', () => {
  /** 造一份极简文档：一个父分组、一个子分组、两条书签。 */
  const docOf = (tag) => ({
    scope: 'all',
    nodes: [
      { id: 'bmn_0', name: tag + '书签栏', parentId: null, order: 0 },
      { id: 'bmn_1', name: tag + '开发', parentId: 'bmn_0', order: 0 },
    ],
    items: [
      { id: 'bmi_0', type: 'url', title: tag + '甲', target: 'https://a.example/' + tag, nodeId: 'bmn_1', order: 0 },
      { id: 'bmi_1', type: 'url', title: tag + '乙', target: 'https://b.example/' + tag, nodeId: null, order: 0 },
    ],
  })

  it('两份都拼进来，条数不丢', () => {
    const merged = mergeDocs([docOf('A'), docOf('B')])
    assert.equal(merged.nodes.length, 4)
    assert.equal(merged.items.length, 4)
  })

  it('第二份的 id 被重新编号，不会和第一份撞', () => {
    const merged = mergeDocs([docOf('A'), docOf('B')])
    assert.equal(new Set(merged.nodes.map((n) => n.id)).size, 4, '分组 id 必须唯一')
    assert.equal(new Set(merged.items.map((i) => i.id)).size, 4, '条目 id 必须唯一')
  })

  it('父子关系和条目归属都跟着改号（这是最容易漏的一步）', () => {
    const merged = mergeDocs([docOf('A'), docOf('B')])
    const devB = merged.nodes.find((n) => n.name === 'B开发')
    const rootB = merged.nodes.find((n) => n.name === 'B书签栏')
    assert.ok(devB && rootB)
    assert.equal(devB.parentId, rootB.id, '第二份的子分组要挂在第二份的父分组下')
    const inDevB = merged.items.find((i) => i.title === 'B甲')
    assert.equal(inDevB.nodeId, devB.id, '第二份的书签要挂在第二份的分组下')
    // 第一份没被连累
    const inDevA = merged.items.find((i) => i.title === 'A甲')
    assert.equal(inDevA.nodeId, merged.nodes.find((n) => n.name === 'A开发').id)
  })

  it('parentId 指向本份文档里不存在的分组时归到根上，而不是留着悬空', () => {
    const broken = { nodes: [{ id: 'x1', name: '孤儿', parentId: '不存在', order: 0 }], items: [] }
    const merged = mergeDocs([broken])
    assert.equal(merged.nodes[0].parentId, null)
  })

  it('只有一份时 scope 不动；多份时标成 partial', () => {
    assert.equal(mergeDocs([docOf('A')]).scope, 'all')
    assert.equal(mergeDocs([docOf('A'), docOf('B')]).scope, 'partial')
  })

  it('空数组 / 乱传都不炸', () => {
    assert.doesNotThrow(() => mergeDocs([]))
    assert.doesNotThrow(() => mergeDocs(null))
    const empty = mergeDocs([])
    assert.equal(empty.nodes.length, 0)
    assert.equal(empty.items.length, 0)
  })
})
