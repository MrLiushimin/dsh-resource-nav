/**
 * 导入/导出路由：可选导出、预览、逐条决策、浏览器书签。
 *
 * 这层的价值在于「接口形状」和「不会悄悄改数据」：
 *   - preview 绝不落盘
 *   - apply 必须显式给决策，默认全跳过
 *   - 导入进来的东西要能被 normalizeState 收拾干净
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { mountPlugin } from './helpers/fake-ctx.js'
import { PRESET_GROUPS } from '../src/core/presets.js'
import { BROWSER_SOURCES, sourceDirs } from '../src/core/browsers.js'

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rnav-'))
}

// 取真表，不手抄。手抄的代价是实测过的：加「命令」分组时这份清单没跟上，
// 清预设的循环就漏掉一个，于是「导出 3 个分组」变成 4 个，一堆用例莫名其妙地红。
const PRESET_IDS = PRESET_GROUPS.map((g) => 'nd_preset_' + g.key)

async function fresh(opts = {}) {
  const home = tmpHome()
  const p = await mountPlugin({ dshHome: home, ...opts })
  // 这个文件里所有用例都在数「我导出去/导进来几个分组」，那七个默认分组
  // 只会让数字对不上（3 变成 10），验的东西一点没变。所以这里默认清掉，
  // 想验默认分组本身去 host.routes.test.js —— 那边才有「新库长什么样」。
  //
  // 不用 opts.empty 让调用方自己写：25 个用例都固定同一套新库，写 25 遍
  // 只是噪音；调用方真要留着（目前没有）传 keepPresets:true。
  if (!opts.keepPresets) {
    for (const id of PRESET_IDS) await p.call('node', { method: 'POST', body: { id, delete: true } })
  }
  return { ...p, home, stateFile: path.join(home, 'resource-nav', 'state.json') }
}

/** 造一份有层级 + 有内容的库，返回 id 表方便断言 */
async function seed({ call }) {
  const dev = (await call('node', { method: 'POST', body: { name: '开发' } })).json.createdId
  const esp = (await call('node', { method: 'POST', body: { name: 'ESP-IDF', parentId: dev } })).json.createdId
  const web = (await call('node', { method: 'POST', body: { name: '常用网站' } })).json.createdId
  const gh = (await call('item', { method: 'POST', body: { type: 'url', title: 'GitHub', target: 'https://github.com', nodeId: dev } })).json.createdId
  const docs = (await call('item', { method: 'POST', body: { type: 'url', title: 'ESP 文档', target: 'https://docs.espressif.com', nodeId: esp } })).json.createdId
  const mdn = (await call('item', { method: 'POST', body: { type: 'url', title: 'MDN', target: 'https://developer.mozilla.org', nodeId: web } })).json.createdId
  return { dev, esp, web, gh, docs, mdn }
}

test('POST export/select：只勾一个分组，带上子树，别处的不带', async () => {
  const ctx = await fresh()
  const ids = await seed(ctx)
  const r = await ctx.call('export/select', { method: 'POST', body: { nodeIds: [ids.dev], itemIds: [] } })
  assert.equal(r.status, 200)
  assert.equal(r.json.kind, 'resource-nav-export')
  assert.equal(r.json.scope, 'partial')
  assert.deepEqual(r.json.nodes.map((n) => n.name).sort(), ['ESP-IDF', '开发'])
  assert.deepEqual(r.json.items.map((i) => i.title).sort(), ['ESP 文档', 'GitHub'])
})

test('POST export/select：什么都不传 = 全量', async () => {
  const ctx = await fresh()
  await seed(ctx)
  const r = await ctx.call('export/select', { method: 'POST', body: {} })
  assert.equal(r.json.scope, 'all')
  assert.equal(r.json.nodes.length, 3)
  assert.equal(r.json.items.length, 3)
})

test('GET export 仍然可用（全量备份那条老路不能被破坏）', async () => {
  const ctx = await fresh()
  await seed(ctx)
  const r = await ctx.call('export')
  assert.equal(r.status, 200)
  assert.equal(r.json.nodes.length, 3)
})

test('POST import/preview：只算不写，存档文件一个字节都不变', async () => {
  const ctx = await fresh()
  await seed(ctx)
  const before = fs.readFileSync(ctx.stateFile, 'utf8')
  const doc = (await ctx.call('export')).json
  const r = await ctx.call('import/preview', { method: 'POST', body: { doc } })
  assert.equal(r.status, 200)
  assert.equal(r.json.counts.conflicts, 3)
  assert.equal(r.json.counts.mergedNodes, 3)
  assert.equal(fs.readFileSync(ctx.stateFile, 'utf8'), before, '预览不许落盘')
})

test('POST import/apply：默认全跳过，库里条数不变', async () => {
  const ctx = await fresh()
  await seed(ctx)
  const doc = (await ctx.call('export')).json
  const before = (await ctx.call('state')).json.items.length
  const r = await ctx.call('import/apply', { method: 'POST', body: { doc } })
  assert.equal(r.status, 200)
  assert.equal(r.json.applied.skipped, 3)
  assert.equal(r.json.items.length, before)
})

test('POST import/apply：逐条决策 skip / overwrite / rename 都生效', async () => {
  const ctx = await fresh()
  const ids = await seed(ctx)
  const doc = (await ctx.call('export')).json
  const plan = (await ctx.call('import/preview', { method: 'POST', body: { doc } })).json
  const gh = plan.items.find((x) => x.title === 'GitHub')
  const mdn = plan.items.find((x) => x.title === 'MDN')

  // 改一下文档里的标题，好确认 overwrite 真的把内容换掉了
  doc.items.find((i) => i.title === 'GitHub').title = 'GitHub 新'
  const r = await ctx.call('import/apply', {
    method: 'POST',
    body: { doc, decisions: { [gh.docId]: 'overwrite', [mdn.docId]: 'rename' } },
  })
  assert.equal(r.status, 200)
  assert.equal(r.json.applied.overwritten, 1)
  assert.equal(r.json.applied.renamed, 1)
  assert.equal(r.json.applied.skipped, 1)
  const got = r.json.items.find((i) => i.id === ids.gh)
  assert.equal(got.title, 'GitHub 新')
  assert.ok(r.json.items.some((i) => i.title === 'MDN (2)'))
  assert.ok(r.json.items.some((i) => i.title === 'MDN'), '原那条要留着')
})

test('POST import/apply：同名合并只认同一个父分组下的同名，不跨层瞎合并', async () => {
  const ctx = await fresh()
  await seed(ctx)
  const doc = (await ctx.call('export')).json
  const inbox = (await ctx.call('node', { method: 'POST', body: { name: '收件箱' } })).json.createdId
  const r = await ctx.call('import/apply', {
    method: 'POST',
    body: { doc, parentId: inbox, decisions: Object.fromEntries(doc.items.map((i) => [i.id, 'rename'])) },
  })
  assert.equal(r.status, 200)
  // 根下已有「开发」，但这次要导到「收件箱」下：名字一样也不是同一个位置，
  // 合并会让用户以为东西丢了（明明导进去了，却在收件箱里找不到分组）
  const devs = r.json.nodes.filter((n) => n.name === '开发')
  assert.equal(devs.length, 2)
  assert.ok(devs.some((n) => n.parentId === null), '原来那个还在根下')
  assert.ok(devs.some((n) => n.parentId === inbox), '新导入的那个在收件箱下')
})

test('POST import/apply：同名合并不动原有分组的图标和备注', async () => {
  const ctx = await fresh()
  const g = (await ctx.call('node', { method: 'POST', body: { name: '开发', icon: '🛠', note: '我的老备注' } })).json.createdId
  await ctx.call('item', { method: 'POST', body: { type: 'url', title: 'A', target: 'https://a.example', nodeId: g } })
  const doc = (await ctx.call('export')).json
  doc.nodes[0].icon = '💥'
  doc.nodes[0].note = '备份里的备注'
  const r = await ctx.call('import/apply', { method: 'POST', body: { doc } })
  assert.equal(r.status, 200)
  const after = r.json.nodes.find((n) => n.id === g)
  assert.equal(after.icon, '🛠', '用户只是想把条目导回来，不是想被备份覆盖外观')
  assert.equal(after.note, '我的老备注')
})

test('POST import/apply：空库 + 目标分组，文档顶层分组真的挂进去', async () => {
  const ctx = await fresh()
  // 空库
  const doc = {
    nodes: [{ id: 'a', name: '甲', parentId: null, order: 0 }],
    items: [{ id: 'x', type: 'url', title: '甲里的', target: 'https://a.example', nodeId: 'a' }],
  }
  const inbox = (await ctx.call('node', { method: 'POST', body: { name: '收件箱' } })).json.createdId
  const r = await ctx.call('import/apply', { method: 'POST', body: { doc, parentId: inbox } })
  assert.equal(r.status, 200)
  const jia = r.json.nodes.find((n) => n.name === '甲')
  assert.equal(jia.parentId, inbox)
  assert.equal(r.json.items.find((i) => i.title === '甲里的').nodeId, jia.id)
})

test('POST import/apply：宽进严出 —— 脏数据进来，落盘后没有悬空引用', async () => {
  const ctx = await fresh()
  const doc = {
    nodes: [{ id: 'a', name: '甲', parentId: '不存在', order: 0 }],
    items: [
      { id: 'x', type: 'url', title: '无主条目', target: 'https://a.example', nodeId: '也没了' },
      { id: 'y', type: 'url', title: '有主', target: 'https://b.example', nodeId: 'a', openerIndex: 99 },
    ],
  }
  const r = await ctx.call('import/apply', { method: 'POST', body: { doc } })
  assert.equal(r.status, 200)
  // applyImport 在动手之前就把悬空的父子关系改成了「挂根」，
  // 所以轮不到 normalizeState 去修 —— 但结果必须干净。
  for (const it of r.json.items) {
    assert.ok(it.nodeId === null || r.json.nodes.some((n) => n.id === it.nodeId), '不许留悬空的 nodeId')
  }
  for (const n of r.json.nodes) {
    assert.ok(n.parentId === null || r.json.nodes.some((p) => p.id === n.parentId), '不许留悬空的 parentId')
  }
  assert.ok(Array.isArray(r.json.repaired), '无论如何都要有 repaired 字段（可能为空数组）')
})

test('POST import/apply：openerIndex 越界会被收拾掉，不留一个点了必然失败的打开方式', async () => {
  const ctx = await fresh()
  // 绕开 applyImport 的清洗，直接写一份越界的存档，验 normalizeState 在落盘前那一关真的在跑
  const good = (await ctx.call('export')).json
  const doc = {
    ...good,
    items: [{ id: 'z', type: 'url', title: '越界', target: 'https://z.example', nodeId: null, openers: [], openerIndex: 5 }],
  }
  const r = await ctx.call('import/apply', { method: 'POST', body: { doc } })
  assert.equal(r.status, 200)
  assert.equal(r.json.items[0].openerIndex, null)
})

test('POST import/bookmarks：解析 + 预览一步到位，不落盘', async () => {
  const ctx = await fresh()
  const before = fs.existsSync(ctx.stateFile) ? fs.readFileSync(ctx.stateFile, 'utf8') : ''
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
  const r = await ctx.call('import/bookmarks', { method: 'POST', body: { html } })
  assert.equal(r.status, 200)
  assert.equal(r.json.parsed.bookmarks, 2)
  assert.equal(r.json.plan.counts.nodes, 2, '书签栏 + 开发')
  assert.equal(r.json.plan.counts.items, 2)
  const after = fs.existsSync(ctx.stateFile) ? fs.readFileSync(ctx.stateFile, 'utf8') : ''
  assert.equal(after, before, '解析只算不写')
})

test('POST import/bookmarks：能指定父分组', async () => {
  const ctx = await fresh()
  const box = (await ctx.call('node', { method: 'POST', body: { name: '收件箱' } })).json.createdId
  const html = '<DL><p><DT><H3>书签栏</H3><DL><p><DT><A HREF="https://a.example">A</A></DL><p></DL><p>'
  const r = await ctx.call('import/bookmarks', { method: 'POST', body: { html, parentId: box, withDoc: true } })
  assert.equal(r.status, 200)
  const bar = r.json.plan.nodes.find((n) => n.name === '书签栏')
  assert.equal(bar.attachTo, box)
  assert.ok(r.json.doc, '要了 withDoc 才回文档（默认不占带宽）')
})

test('POST import/bookmarks：prefix 套一层容器', async () => {
  const ctx = await fresh()
  const html = '<DL><p><DT><H3>书签栏</H3><DL><p><DT><A HREF="https://a.example">A</A></DL><p></DL><p>'
  const r = await ctx.call('import/bookmarks', { method: 'POST', body: { html, prefix: 'Chrome 书签', withDoc: true } })
  const tops = r.json.doc.nodes.filter((n) => n.parentId === null)
  assert.equal(tops.length, 1)
  assert.equal(tops[0].name, 'Chrome 书签')
})

test('POST import/bookmarks：空 html 不炸，返回 0 条', async () => {
  const ctx = await fresh()
  const r = await ctx.call('import/bookmarks', { method: 'POST', body: { html: '' } })
  assert.equal(r.status, 200)
  assert.equal(r.json.parsed.bookmarks, 0)
  assert.equal(r.json.plan.counts.items, 0)
})

test('POST import（老接口）仍然兼容 merge / replace', async () => {
  const ctx = await fresh()
  await seed(ctx)
  const doc = (await ctx.call('export')).json
  const merge = await ctx.call('import', { method: 'POST', body: { state: doc, mode: 'merge' } })
  assert.equal(merge.status, 200)
  const replace = await ctx.call('import', { method: 'POST', body: { state: doc, mode: 'replace' } })
  assert.equal(replace.status, 200)
  assert.equal(replace.json.items.length, 3)
})

/* ----------------------- 浏览器书签：直读 + 导出 HTML ---------------------- */

/**
 * 造一个假的「Chrome User Data」目录，里面两个 profile 各有一份 Bookmarks。
 *
 * home 用临时目录（`ctx.home`）而不是真实用户主目录：挂真机器会把本机的
 * 4 个 Chrome profile 全带进来，断言就没法稳定。路由上的 `?home=` 就是为这个开的。
 */
/**
 * 造假目录要按**当前平台**的布局，不能写死 Windows 那套 `AppData/Local/...`。
 *
 * 路由里 `scanBrowserProfiles` 拿的是 `process.platform`，在 CI（ubuntu）上
 * 找的是 `.config/google-chrome`。写死 Windows 路径的后果是：本机绿、CI 红，
 * 而且红得很难看 —— 4 条用例同时挂，报「要能找到 Default」，看着像功能坏了。
 *
 * 路径直接从 `sourceDirs` 推，不再抄一份布局表：抄一份就等于多一处会漂移的
 * 硬编码，下次改了 BROWSER_SOURCES 这里不会跟着变。
 */
const CHROME = BROWSER_SOURCES.find((s) => s.id === 'chrome')

function fakeChrome(home) {
  const userData = sourceDirs(CHROME, process.platform, home)[0]
  const mk = (profile, roots) => {
    const dir = path.join(userData, profile)
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'Bookmarks')
    fs.writeFileSync(file, JSON.stringify({ checksum: 'c', version: 1, roots }), 'utf8')
    return file
  }
  const main = mk('Default', {
    bookmark_bar: {
      type: 'folder',
      name: '书签栏',
      children: [
        { type: 'url', name: 'GitHub', url: 'https://github.com', date_added: '13237981664469037' },
        {
          type: 'folder',
          name: '开发',
          children: [{ type: 'url', name: 'MDN', url: 'https://developer.mozilla.org' }],
        },
      ],
    },
    other: { type: 'folder', name: '其他书签', children: [] },
  })
  const second = mk('Profile 1', {
    bookmark_bar: { type: 'folder', name: '书签栏', children: [{ type: 'url', name: 'A', url: 'https://a.example' }] },
  })
  fs.writeFileSync(
    path.join(userData, 'Local State'),
    JSON.stringify({ profile: { info_cache: { Default: { name: '用户1' }, 'Profile 1': { name: '用户2' } } } }),
    'utf8',
  )
  return { userData, main, second }
}

const homeQ = (home) => '?home=' + encodeURIComponent(home)

test('GET bookmarks/browsers：列出本机 profile，带显示名与大小', async () => {
  const ctx = await fresh()
  const { userData } = fakeChrome(ctx.home)
  const r = await ctx.call('bookmarks/browsers' + homeQ(ctx.home))
  assert.equal(r.status, 200)
  const byProfile = {}
  for (const p of r.json.profiles) byProfile[p.profile] = p
  assert.ok(byProfile.Default, '要能找到 Default')
  assert.equal(byProfile.Default.profileName, '用户1', '显示名来自 Local State，不是干巴巴的目录名')
  assert.equal(byProfile.Default.browser, 'chrome')
  assert.ok(byProfile['Profile 1'])
  assert.equal(byProfile['Profile 1'].profileName, '用户2')
  assert.ok(byProfile.Default.bytes > 0)
  const chrome = r.json.sources.find((s) => s.id === 'chrome')
  assert.equal(chrome.found, true)
  // sourceDirs 是拿 home 拼相对路径，分隔符会混着用（`home\` + `AppData/Local/...`），
  // Windows 的 fs 认这种路径，但比较必须先把分隔符统一了。
  const norm = (p) => String(p).replace(/\\/g, '/')
  assert.ok(chrome.dirs.map(norm).includes(norm(userData)), '报出来的目录要就是那个 User Data')
})

test('GET bookmarks/browsers：空目录也要老实说「没有」，不能编出 profile', async () => {
  const ctx = await fresh()
  const r = await ctx.call('bookmarks/browsers' + homeQ(path.join(ctx.home, 'nowhere')))
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.profiles, [])
  assert.equal(r.json.sources.every((s) => s.found === false), true)
})

test('POST import/browser：直读 profile，预览不落盘，形状和 import/bookmarks 一致', async () => {
  const ctx = await fresh()
  const { main } = fakeChrome(ctx.home)
  const before = fs.existsSync(ctx.stateFile) ? fs.readFileSync(ctx.stateFile, 'utf8') : ''
  const r = await ctx.call('import/browser', { method: 'POST', body: { file: main, home: ctx.home } })
  assert.equal(r.status, 200)
  assert.equal(r.json.parsed.bookmarks, 2)
  assert.equal(r.json.source.browser, 'chrome')
  assert.equal(r.json.source.profileName, '用户1')
  assert.equal(r.json.source.from, 'main')
  assert.equal(r.json.plan.counts.items, 2, '和 HTML 那条路走同一个 planImport')
  const after = fs.existsSync(ctx.stateFile) ? fs.readFileSync(ctx.stateFile, 'utf8') : ''
  assert.equal(after, before, '预览阶段一个字节都不许写')
})

test('POST import/browser：只接受扫描结果里的路径 —— 别的路径一律 400', async () => {
  const ctx = await fresh()
  fakeChrome(ctx.home)
  const outside = path.join(ctx.home, 'secret.txt')
  fs.writeFileSync(outside, JSON.stringify({ roots: { bookmark_bar: { type: 'folder', name: 'x', children: [] } } }))
  const r = await ctx.call('import/browser', { method: 'POST', body: { file: outside, home: ctx.home } })
  assert.equal(r.status, 400, '任意路径不能读 —— 否则等于开一个文件读取口')
  assert.match(String(r.json.error), /不在浏览器目录里/)
})

test('POST import/browser：能指定父分组、能套 prefix 容器', async () => {
  const ctx = await fresh()
  const { main } = fakeChrome(ctx.home)
  const box = (await ctx.call('node', { method: 'POST', body: { name: '收件箱' } })).json.createdId
  const r = await ctx.call('import/browser', {
    method: 'POST',
    body: { file: main, home: ctx.home, parentId: box, prefix: 'Chrome 书签', withDoc: true },
  })
  assert.equal(r.status, 200)
  const tops = r.json.doc.nodes.filter((n) => n.parentId === null)
  assert.equal(tops.length, 1, 'prefix 应该只有一个最外层')
  assert.equal(tops[0].name, 'Chrome 书签')
  assert.equal(r.json.plan.nodes.find((n) => n.name === 'Chrome 书签').attachTo, box, '容器要挂到用户选的分组下')
})

test('POST import/browser：主文件坏了自动退 .bak，并说明用的是备份', async () => {
  const ctx = await fresh()
  const { main } = fakeChrome(ctx.home)
  fs.copyFileSync(main, main + '.bak')
  fs.writeFileSync(main, '{ 写坏了的半截', 'utf8')
  const r = await ctx.call('import/browser', { method: 'POST', body: { file: main, home: ctx.home } })
  assert.equal(r.status, 200)
  assert.equal(r.json.source.from, 'backup', '要说清读的是 .bak，别让用户以为看到的是最新的')
  assert.equal(r.json.parsed.bookmarks, 2)
})

test('POST export/html：给浏览器吃的 HTML，只收 url，损失如实计数', async () => {
  const ctx = await fresh()
  const ids = await seed(ctx)
  await ctx.call('item', { method: 'POST', body: { type: 'file', title: '本地笔记', target: 'D:/notes.md', nodeId: ids.dev } })
  const r = await ctx.call('export/html', { method: 'POST', body: {} })
  assert.equal(r.status, 200)
  assert.match(String(r.headers['content-type']), /text\/html/)
  assert.match(String(r.headers['content-disposition']), /attachment; filename="resource-nav-bookmarks-\d+\.html"/)
  assert.match(r.text, /<!DOCTYPE NETSCAPE-Bookmark-file-1>/)
  assert.match(r.text, /https:\/\/github\.com/)
  assert.doesNotMatch(r.text, /notes\.md/, '本地文件不该出现在浏览器书签里')
})

test('POST export/html：勾了分组就只出那一块（连子树）', async () => {
  const ctx = await fresh()
  const ids = await seed(ctx)
  // esp 是 dev 的子分组，只勾 esp：dev 下的 GitHub 不该出现，esp 下的 ESP 文档要出现
  const r = await ctx.call('export/html', { method: 'POST', body: { nodeIds: [ids.esp] } })
  assert.equal(r.status, 200)
  assert.match(r.text, /docs\.espressif\.com/)
  assert.doesNotMatch(r.text, /github\.com/, '没勾的那条不该出现')
})

test('POST export/html：勾父分组要带上整棵子树，不是只走一层', async () => {
  const ctx = await fresh()
  const dev = (await ctx.call('node', { method: 'POST', body: { name: '深' } })).json.createdId
  const mid = (await ctx.call('node', { method: 'POST', body: { name: '中', parentId: dev } })).json.createdId
  const deep = (await ctx.call('node', { method: 'POST', body: { name: '底', parentId: mid } })).json.createdId
  await ctx.call('item', { method: 'POST', body: { type: 'url', title: '深处的', target: 'https://deep.example', nodeId: deep } })
  const r = await ctx.call('export/html', { method: 'POST', body: { nodeIds: [dev] } })
  assert.equal(r.status, 200)
  assert.match(r.text, /https:\/\/deep\.example/, '三层深的孙子也要带出来')
})

test('POST export/html：勾了分组时，未分组的那几条不该跟着漏出去', async () => {
  // 这一条守的是「点了挑着导出，结果把没勾的也导了」。
  // 未分组的条目（nodeId 为 null）最容易漏：它不在任何分组里，
  // 按「分组树过滤」的思路会以为它自然会被排除，实际上它在树顶，
  // 一漏就直接出现在导出的最外层。
  const ctx = await fresh()
  const ids = await seed(ctx)
  await ctx.call('item', { method: 'POST', body: { type: 'url', title: '散在外面的', target: 'https://loose.example' } })
  const r = await ctx.call('export/html', { method: 'POST', body: { nodeIds: [ids.dev] } })
  assert.equal(r.status, 200)
  assert.doesNotMatch(r.text, /loose\.example/, '没勾分组的散条目不该出现')
  // 尺子灵敏度：勾了就得真的出得来东西，否则上面那句「没有」可能只是整份是空的
  assert.match(r.text, /github\.com|espressif/, '勾中的分组还是要出内容')
})
