/**
 * host.js 路由的进程内集成测试。
 *
 * 不打端口、不连 DSH、不要 cookie —— handler 就是一个 async 函数，
 * 直接给它一个假 req/res 就行。整套接口契约 100ms 内跑完。
 *
 * 每个用例用独立的临时 DSH_HOME，这样并发/顺序都不会互相污染数据。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { mountPlugin } from './helpers/fake-ctx.js'
import { PRESET_GROUPS } from '../src/core/presets.js'

function tmpHome() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rnav-'))
  return d
}

/**
 * 新库自带的默认分组 —— 直接取真表，别再手抄一份。
 *
 * 手抄的代价是实测过的：新增「命令」分组后这份清单没跟上，`empty:true` 的
 * 用例就没把它删掉，于是十几条「空库」断言全红，而红的原因跟它们想验的
 * 东西毫无关系。分组数目也一律用 PRESET_COUNT 算，不写死 8。
 */
const PRESET_IDS = PRESET_GROUPS.map((g) => 'nd_preset_' + g.key)
const PRESET_COUNT = PRESET_GROUPS.length

async function fresh(opts = {}) {
  const home = tmpHome()
  const p = await mountPlugin({ dshHome: home, ...opts })
  // 要不要清空那八个默认分组，取决于这条用例在验什么：
  //
  //   · 验「我自己建的分组/条目的形状」—— 必须 empty:true。不清的话
  //     底下永远多着八个，`nodes.length === 1` 这种断言会莫名其妙红，
  //     而红的原因和它想验的东西一点关系都没有。
  //   · 验「新库长什么样」「删掉会不会自己长回来」—— 不能 empty，
  //     那八个正是被测对象。
  if (opts.empty) {
    for (const id of PRESET_IDS) await p.call('node', { method: 'POST', body: { id, delete: true } })
  }
  return { ...p, home, stateFile: path.join(home, 'resource-nav', 'state.json') }
}

/* ##preset-restore-tests */

test('item 删除是幂等的：删一个早就没了的 id 不该报错', async () => {
  const { call } = await fresh()
  const r = await call('item', { method: 'POST', body: { delete: 'it_long_gone' } })
  assert.equal(r.status, 200)
  assert.equal(r.json.error, undefined)
})

test('preset/restore：删光了能补回来，补的是缺的几个，不是整片重来', async () => {
  const { call } = await fresh()
  // 先删三个、再改一个的图标 —— 还原之后：删的回来、改的不许被覆盖。
  for (const k of ['project', 'tool', 'bookmark']) {
    const r = await call('node', { method: 'POST', body: { id: 'nd_preset_' + k, delete: true } })
    assert.equal(r.status, 200)
  }
  const ok = await call('node', { method: 'POST', body: { id: 'nd_preset_folder', name: '目录·我改的', icon: '📚' } })
  assert.equal(ok.status, 200)

  const r = await call('preset/restore', { method: 'POST', body: {} })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(r.json.added.map((x) => x.id).sort(), ['nd_preset_bookmark', 'nd_preset_project', 'nd_preset_tool'])
  assert.equal(r.json.skipped, PRESET_COUNT - 3, '剩下的都还在：folder(改过名的) + file + text + site + spare + cmd')

  const folder = r.json.nodes.find((n) => n.id === 'nd_preset_folder')
  assert.equal(folder.name, '目录·我改的', '已有分组的一个字段都不能动 —— 名字被还原冲掉，这按钮就没人敢点了')
  assert.equal(folder.icon, '📚')

  // 再来一次：一个都不补，但也不报错
  const again = await call('preset/restore', { method: 'POST', body: {} })
  assert.equal(again.status, 200)
  assert.deepEqual(again.json.added, [], '连点两次不该长出第二批')
  assert.equal(again.json.skipped, PRESET_COUNT)
})

test('preset/restore：我自己就有个叫「项目」的分组，就不再给我补一个同名的', async () => {
  const { call } = await fresh()
  await call('node', { method: 'POST', body: { id: 'nd_preset_project', delete: true } })
  const mine = await call('node', { method: 'POST', body: { name: '项目', icon: '🗂' } })
  assert.equal(mine.status, 200)

  const r = await call('preset/restore', { method: 'POST', body: {} })
  assert.equal(r.status, 200)
  assert.equal(
    r.json.nodes.filter((n) => n.name === '项目').length,
    1,
    '按名字判重：两个都叫「项目」会让人不知道该点哪个',
  )
  assert.ok(!r.json.added.some((x) => x.id === 'nd_preset_project'))
})

test('preset/restore：我自己就有个叫「文件」的分组，就不再给我补一个同名的', async () => {
  // 「文件」是后来补进默认清单的（用户自己先建了一个叫「文件」的分组，然后要求
  // 它也成为默认分组之一）。所以这条要专门验一次：还原之后左栏里只能有一个
  // 「文件」—— 一个是他自己的（图标/顺序/里面的东西都在），一个是预设的，
  // 两个并存会让人不知道该点哪个。
  const { call } = await fresh()
  await call('node', { method: 'POST', body: { id: 'nd_preset_file', delete: true } })
  const mine = await call('node', { method: 'POST', body: { name: '文件', icon: '📖' } })
  assert.equal(mine.status, 200)

  const r = await call('preset/restore', { method: 'POST', body: {} })
  assert.equal(r.status, 200)
  assert.equal(r.json.nodes.filter((n) => n.name === '文件').length, 1)
  assert.ok(!r.json.added.some((x) => x.id === 'nd_preset_file'))
  // 我那个分组一个字段都没被改
  const kept = r.json.nodes.find((n) => n.name === '文件')
  assert.equal(kept.icon, '📖')
})

test('语言：默认分组名跟着界面语言走（state?lang=en 就是英文那套）', async () => {
  const { call } = await fresh()
  const zh = await call('state')
  assert.ok(
    zh.json.nodes.some((n) => n.id === 'nd_preset_project' && n.name === '项目'),
    '中文界面下「项目」还是中文',
  )

  const en = await call('state?lang=en')
  const byId = (id, r) => r.json.nodes.filter((n) => n.id === id)[0]
  assert.equal(byId('nd_preset_project', en).name, 'Projects', '英文界面下要翻成 Projects')
  assert.equal(byId('nd_preset_tool', en).name, 'Tools')
  assert.equal(byId('nd_preset_cmd', en).name, 'Commands', '「命令」这个新分组也要翻')

  // 界面语言是请求属性，不是数据属性 —— 切一次英文不该把库里的中文名改掉
  const back = await call('state')
  assert.equal(byId('nd_preset_project', back).name, '项目', '切回中文要还是「项目」')
})

test('语言：用户改过名的分组，切语言时绝不跟着翻', async () => {
  const { call } = await fresh()
  const mine = await call('node', { method: 'POST', body: { id: 'nd_preset_project', name: '我的项目' } })
  assert.equal(mine.status, 200, JSON.stringify(mine.json))

  const en = await call('state?lang=en')
  const node = en.json.nodes.filter((n) => n.id === 'nd_preset_project')[0]
  assert.equal(node.name, '我的项目', '用户自己起的名字永远不动')
})

test('语言：id 不是预设、但名字就是默认分组名的根分组，照样跟着翻', async () => {
  // 真机上的形态（用户 2026-12-14 报的）：他库里的「目录 / 文件 / 文本 / 项目 /
  // 工具 / 书签栏 / 常用网站」七个分组的 id 是 `nd_pj5v09ty` 这种自己生成的，
  // 不是 `nd_preset_xxx` —— 早期版本建的分组、或者从别人的库导进来的。
  // 只按 id 认预设，这七个在英文界面下就永远卡在中文，而「备用 / 命令」两个
  // （id 恰好是预设 id）翻了，界面上就是一半中文一半英文。
  const { call } = await fresh()
  // 先删掉预设的「目录」，再手建一个同名的根分组（模拟老库）
  await call('node', { method: 'POST', body: { id: 'nd_preset_folder', delete: true } })
  const mine = await call('node', { method: 'POST', body: { name: '目录', icon: '📁' } })
  assert.equal(mine.status, 200, JSON.stringify(mine.json))
  const owner = mine.json.nodes.filter((n) => n.name === '目录')[0]
  assert.ok(!/^nd_preset_/.test(owner.id), '前提：这个分组的 id 不是预设 id')

  const en = await call('state?lang=en')
  const got = en.json.nodes.filter((n) => n.id === owner.id)[0]
  assert.equal(got.name, 'Folders', '同名的根分组在英文界面下也要翻')

  // 反过来：切回中文要能翻回去，不能变成「翻过一次就锁死」
  const zh = await call('state')
  assert.equal(zh.json.nodes.filter((n) => n.id === owner.id)[0].name, '目录')
})

test('语言：分组底下的同名子分组不翻（那是用户自己的层级名，不是我们的文案）', async () => {
  const { call } = await fresh()
  const parent = await call('node', { method: 'POST', body: { name: '我的东西' } })
  const pid = parent.json.createdId
  const child = await call('node', { method: 'POST', body: { name: '项目', parentId: pid } })
  assert.equal(child.status, 200, JSON.stringify(child.json))

  const en = await call('state?lang=en')
  const got = en.json.nodes.filter((n) => n.parentId === pid)[0]
  assert.equal(got.name, '项目', '非最外层的同名分组是用户手写的，不许翻')
})

test('新库自带的分组里也有「文件」——它和「目录」是一对', async () => {
  const { call } = await fresh()
  const r = await call('state')
  const names = r.json.nodes.filter((n) => n.parentId == null).map((n) => n.name)
  assert.ok(names.includes('文件'), '八个默认分组里要有「文件」，实际：' + names.join(', '))
  assert.ok(names.includes('目录'))
  assert.equal(names.length, PRESET_COUNT)
})

test('语言：带 ?lang=en，报错就是英文；不带就是中文', async () => {
  const { call } = await fresh()
  // 404 是业务结果（这条 id 真不存在），不是错误 —— 这里验的是 error 那句话。
  const zh = await call('item', { method: 'POST', body: { id: 'it_not_a_thing' } })
  assert.equal(zh.status, 404, JSON.stringify(zh.json))
  assert.match(String(zh.json.error || ''), /条目不存在/, '缺省必须是中文：老用户的界面一直是中文')

  const en = await call('item?lang=en', { method: 'POST', body: { id: 'it_not_a_thing' } })
  assert.match(String(en.json.error || ''), /Item not found/)

  // 认不出的一律回中文，不要出现 「It...」
  const bad = await call('item?lang=fr', { method: 'POST', body: { id: 'it_not_a_thing' } })
  assert.match(String(bad.json.error || ''), /条目不存在/)
})

test('语言：accept-language 也能翻（手工 curl 会用到）', async () => {
  const { call } = await fresh()
  const r = await call('item', { method: 'POST', headers: { 'accept-language': 'en-US,en;q=0.9' }, body: { id: 'it_nope' } })
  assert.match(String(r.json.error || ''), /Item not found/, 'curl 不带 ?lang= 时靠这个头')
})

test('语言：把设置存成英文之后，不带语言的请求也跟着英文', async () => {
  const { call } = await fresh()
  const saved = await call('settings', { method: 'POST', body: { lang: 'en' } })
  assert.equal(saved.json.settings.lang, 'en')

  const r = await call('item', { method: 'POST', body: { id: 'it_nope' } })
  assert.match(String(r.json.error || ''), /Item not found/, '用户选了英文，报错不该还是中文')
})

test('语言：存档里是 auto（默认），没有 ?lang= 时仍然是中文', async () => {
  const { call } = await fresh()
  const st = await call('state')
  assert.equal(st.json.settings.lang, 'auto')
  const r = await call('item', { method: 'POST', body: { id: 'it_nope' } })
  assert.match(String(r.json.error || ''), /条目不存在/, 'auto 不能归成 en —— toLang 会把非中文都算英文')
})

test('语言：404 的 hint 也跟着语言走（英文界面里夹一句中文像插件坏了）', async () => {
  const { call } = await fresh()
  const zh = await call('nope/route')
  assert.equal(zh.status, 404)
  assert.match(String(zh.json.error || ''), /没有这个接口/)
  assert.match(String(zh.json.hint || ''), /前缀是/)

  const en = await call('nope/route?lang=en')
  assert.equal(en.status, 404)
  assert.match(String(en.json.error || ''), /No such endpoint/)
  assert.match(String(en.json.hint || ''), /^Prefix is /)
  assert.doesNotMatch(String(en.json.hint || ''), /[\u4e00-\u9fa5]/)
})

test('语言：500 里的 e.message 也翻（throw 出来的既有原生错误也有我们自己的中文）', async () => {
  const { call } = await fresh({ empty: true })
  // 中文库：抛出来的中文原样返回（用户一直在用的就是这套）
  const zh = await call('node', { method: 'POST', body: { name: 'A' } })
  const aid = zh.json.createdId
  const bid = (await call('node', { method: 'POST', body: { name: 'B', parentId: aid } })).json.createdId
  const cycle = await call('node/move', { method: 'POST', body: { id: aid, parentId: bid } })
  assert.equal(cycle.status, 500)
  assert.match(String(cycle.json.error || ''), /子分组/, '缺省中文库该是中文')

  // 英文库：同一句话换成英文 —— 不给它翻，英文界面上会突然掉一句方块字，
  // 而那恰恰是最需要看懂的一句。
  const { call: call2 } = await fresh({ empty: true })
  await call2('settings', { method: 'POST', body: { lang: 'en' } })
  const a2 = (await call2('node', { method: 'POST', body: { name: 'A' } })).json.createdId
  const b2 = (await call2('node', { method: 'POST', body: { name: 'B', parentId: a2 } })).json.createdId
  const en = await call2('node/move', { method: 'POST', body: { id: a2, parentId: b2 } })
  assert.equal(en.status, 500)
  assert.match(String(en.json.error || ''), /descendant/, '英文库该是英文')
  assert.doesNotMatch(String(en.json.error || ''), /[\u4e00-\u9fa5]/)
})

test('GET state 空库返回完整形状（含 stats/tags/flatNodes/platform）', async () => {
  const { call } = await fresh()
  const r = await call('state')
  assert.equal(r.status, 200)
  assert.equal(r.json.schemaVersion, 1)
  assert.deepEqual(r.json.items, [])
  assert.equal(r.json.nodes.length, PRESET_COUNT, '新库自带 PRESET_COUNT 个默认分组')
  assert.equal(r.json.stats.nodes, PRESET_COUNT)
  assert.equal(r.json.stats.items, 0)
  assert.equal(r.json.flatNodes.length, PRESET_COUNT)
  assert.deepEqual(r.json.stats.byType, {})
  assert.deepEqual(r.json.tags, [])
  assert.ok(['win32', 'darwin', 'linux'].includes(r.json.platform))
})

test('新库的默认分组：能改名、能删、删光了也不会自己长回来', async () => {
  const { call } = await fresh()
  const first = (await call('state')).json.nodes
  assert.equal(first.length, PRESET_COUNT)

  // 手动删掉一个（不带 cascade 也不会报错：它底下本来就没有东西）
  const del = await call('node', { method: 'POST', body: { id: 'nd_preset_text', delete: true } })
  assert.equal(del.status, 200)
  assert.equal(del.json.nodes.length, PRESET_COUNT - 1)
  assert.ok(!del.json.nodes.some((n) => n.id === 'nd_preset_text'))

  // 关键：读回来还是少一个。normalizeState 里不能有「缺了就补」的逻辑 ——
  // 那样这个分组永远删不掉，用户会以为按钮坏了。
  const again = await call('state')
  assert.equal(again.json.nodes.length, PRESET_COUNT - 1)
})

test('路径空串与 state 等价（集合代理可能不带尾段）', async () => {
  const { call } = await fresh()
  const a = await call('')
  const b = await call('state')
  assert.equal(a.status, 200)
  assert.deepEqual(a.json.items, b.json.items)
})

test('鉴权：connection 返回 401 时必须挡住，不能返回数据', async () => {
  const { call } = await fresh({ connection: { requestRejection: () => 401 } })
  const r = await call('state')
  assert.equal(r.status, 401)
  assert.equal(r.json.items, undefined, '未授权时绝不能泄露数据')
})

test('鉴权：connection 不存在（缺服务）时给 403 而不是放行', async () => {
  const { call } = await fresh({ connection: null })
  const r = await call('state')
  assert.equal(r.status, 403)
})

/* ##modern-auth
 *
 * DSH 0.3 起 `connection.requestRejection` 被移除，改为 WebServer 路由自带的
 * `auth` 契约：注册时声明 `auth`（固定值或 `(request) => policy` 选择器），
 * 默认 `required`。放行后 handler 第三个参数是已认证的 `peer`。
 * 旧宿主（0.2.x）不认识 `auth` 字段，所以只在识别到新宿主时才挂上。
 */

test('新宿主：路由带 auth 选择器，冒烟四个词 GET/HEAD 走 anonymous，其余 required', async () => {
  const { route } = await fresh({ connection: {} })
  assert.equal(typeof route.auth, 'function', '新宿主必须挂上 auth 选择器')
  const req = (method, pathname) => ({
    headers: {},
    method,
    url: new URL('http://127.0.0.1:62240' + pathname),
    transport: 'http',
  })
  for (const p of ['ping', 'health', 'metadata', 'fixture']) {
    assert.equal(route.auth(req('GET', '/resource-nav/' + p)), 'anonymous', p + ' GET 应匿名')
    assert.equal(route.auth(req('HEAD', '/resource-nav/' + p)), 'anonymous', p + ' HEAD 应匿名')
    assert.equal(route.auth(req('GET', '/resource-nav/' + p.toUpperCase())), 'anonymous', p + ' 大写应匿名')
    assert.equal(route.auth(req('POST', '/resource-nav/' + p)), 'required', p + ' POST 仍需鉴权')
  }
  for (const p of ['state', 'item', 'open', 'node']) {
    assert.equal(route.auth(req('GET', '/resource-nav/' + p)), 'required', p + ' 必须 required')
  }
  assert.equal(route.auth(req('GET', '/resource-nav/constructor')), 'required', '原型链名字不能匿名')
})

test('旧宿主：不带 auth 字段，仍走 connection.requestRejection', async () => {
  const { route } = await fresh({ connection: { requestRejection: () => 401 } })
  assert.equal(route.auth, undefined, '旧宿主不能传它不认识的 auth 字段')
})

test('新宿主：带 peer 放行 state，没有 peer 一律 403（不泄露数据）', async () => {
  const peer = { id: 'test-peer' }
  const { call } = await fresh({ connection: {}, peer })
  const ok = await call('state')
  assert.equal(ok.status, 200)
  assert.ok(ok.json.nodes.length > 0)

  const { call: noPeer } = await fresh({ connection: {} })
  const denied = await noPeer('state')
  assert.equal(denied.status, 403)
  assert.equal(denied.json.items, undefined, '没有 peer 时绝不能泄露数据')
})

test('新宿主：冒烟动作匿名可用，不依赖 peer', async () => {
  const { call } = await fresh({ connection: {} })
  for (const p of ['ping', 'health', 'metadata', 'fixture']) {
    const r = await call(p)
    assert.equal(r.status, 200, p + ' 匿名应 200')
  }
})

/* ##smoke-actions
 *
 * dsh 生态的安装验证（dsh.so 的 L5「安装已验证」）会加载插件并执行
 * **白名单内的受限冒烟动作**：`ping` / `health` / `metadata` / `fixture`。
 * 名字是那边的口径，我们原来一个都没有，于是探针打过来全是 404
 * 「没有这个接口：ping」，L5 一律 failed —— 插件是好的，是没接这个话。
 *
 * 这四条必须在**没有会话凭证**的情况下也应答：沙盒里的探针是裸 HTTP，
 * 拿不到 cookie。但代价只能是「回一张常量身份卡」：
 * 一条用户数据都不许读出去。
 */

test('冒烟动作 ping：没有凭证也应答 pong，且不读存档', async () => {
  const { call } = await fresh({ connection: { requestRejection: () => 401 } })
  const r = await call('ping')
  assert.equal(r.status, 200)
  assert.equal(r.json.pong, true)
  assert.equal(r.json.name, 'dsh-resource-nav')
})

test('冒烟动作 health / metadata / fixture：都应答 200', async () => {
  const { call } = await fresh({ connection: { requestRejection: () => 401 } })
  for (const route of ['health', 'metadata', 'fixture']) {
    const r = await call(route)
    assert.equal(r.status, 200, route + ' 应该 200')
  }
})

test('★ 冒烟动作只回身份卡：一条用户数据都不许带出去', async () => {
  // 库里放一条只有本机知道的条目，再以「未授权」的 ctx 打这四个动作。
  const { call } = await fresh({ empty: true })
  await call('item', { method: 'POST', body: { type: 'url', target: 'https://secret.invalid', name: 'SECRET-NAME' } })

  const { call: unauth } = await fresh({ empty: true, connection: { requestRejection: () => 401 } })
  for (const route of ['ping', 'health', 'metadata', 'fixture']) {
    const r = await unauth(route)
    const body = JSON.stringify(r.json)
    assert.equal(r.json.items, undefined, route + ' 不许回条目列表')
    assert.equal(body.includes('SECRET-NAME'), false, route + ' 不许回条目名')
    assert.equal(body.includes('secret.invalid'), false, route + ' 不许回条目地址')
  }
})

test('冒烟动作不写库：打完四个动作，存档文件的 mtime 不变', async () => {
  const { call, stateFile } = await fresh({ empty: true })
  const before = fs.existsSync(stateFile) ? fs.statSync(stateFile).mtimeMs : null
  for (const route of ['ping', 'health', 'metadata', 'fixture']) await call(route)
  const after = fs.existsSync(stateFile) ? fs.statSync(stateFile).mtimeMs : null
  assert.equal(after, before, '冒烟动作必须是只读的，不能落盘')
})

test('冒烟动作不会把真正要鉴权的路由带开', async () => {
  // 同一个 ctx（401）下：冒烟过，state 必须还是被挡住。
  const { call } = await fresh({ connection: { requestRejection: () => 401 } })
  assert.equal((await call('ping')).status, 200)
  assert.equal((await call('state')).status, 401)
  assert.equal((await call('open', { method: 'POST', body: { id: 'x' } })).status, 401)
})

test('冒烟动作放宽到 HEAD 与大小写：都是无害的只读探测', async () => {
  // 探针怎么发请求由站点说了算，我们改不了它，只能保证每种合理形态都应答。
  // 这一条是 1.0.4 发出去之后才补的：真机边缘测试发现 HEAD /ping 被 401 挡回去了，
  // 而「先 HEAD 探活、再 GET 取 body」是很常见的写法 —— 被挡的话站点记成「无响应」，
  // 和真失败长得一模一样。
  const { call } = await fresh({ connection: { requestRejection: () => 401 } })
  for (const p of ['ping', 'health', 'metadata', 'fixture']) {
    assert.equal((await call(p, { method: 'HEAD' })).status, 200, `HEAD ${p} 应 200`)
    assert.equal((await call(p.toUpperCase())).status, 200, `大写 ${p} 应 200`)
  }
  // 回的内容和 GET 完全一样（同一张常量身份卡），HEAD 不多泄露任何东西。
  // 「HEAD 的 body 该是空的」这一层由 Node 的 http 服务器负责（它对 HEAD 请求
  // 设 `_hasBody = false`，写进去的字节直接丢弃）—— 这里不重复断言，
  // 因为我们的假 res 不模拟那一条，断言它只会验到假 res 自己。
  assert.deepEqual(
    JSON.parse((await call('ping', { method: 'HEAD' })).text),
    JSON.parse((await call('ping')).text),
  )
})

test('冒烟名字走 hasOwn，不能沿原型链拿到 Object.constructor', async () => {
  // `SMOKE['constructor']` 直接取下标会拿到 Object 的构造函数（真值！），
  // 那等于把一个攻击者可控的名字变成 200 —— 必须 hasOwn 挡掉。
  const { call } = await fresh({ connection: { requestRejection: () => 401 } })
  for (const bad of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.equal((await call(bad)).status, 401, `${bad} 不许被冒烟放行`)
  }
})

test('SMOKE 白名单就是这四个词，不多不少', async () => {
  // 多一个词 = 多一条绕过鉴权的路。名字写死在这里，改动必须是有意的。
  const src = fs.readFileSync(new URL('../src/host.js', import.meta.url), 'utf8')
  const m = src.match(/const SMOKE = Object\.freeze\(\{([\s\S]*?)\n {4}\}\)/)
  assert.ok(m, '找不到 SMOKE 定义')
  const keys = [...m[1].matchAll(/^ {6}(\w+):/gm)].map((x) => x[1]).sort()
  assert.deepEqual(keys, ['fixture', 'health', 'metadata', 'ping'])
})

test('新建分组 → 新建条目 → 存档落盘', async () => {
  const { call, stateFile } = await fresh({ empty: true })
  const g = await call('node', { method: 'POST', body: { name: '项目' } })
  assert.equal(g.status, 200)
  const nodeId = g.json.createdId
  assert.ok(nodeId)
  assert.equal(g.json.nodes.length, 1)
  assert.equal(g.json.flatNodes[0].depth, 0)

  const it = await call('item', { method: 'POST', body: { type: 'folder', target: 'D:\\workspace', nodeId, tags: ['开发'] } })
  assert.equal(it.status, 200)
  assert.equal(it.json.items.length, 1)
  assert.equal(it.json.items[0].nodeId, nodeId)
  assert.deepEqual(it.json.tags, [{ tag: '开发', count: 1 }])
  assert.equal(it.json.stats.byType.folder, 1)

  assert.ok(fs.existsSync(stateFile), 'state.json 必须真的写出来')
  const onDisk = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  assert.equal(onDisk.items.length, 1)
  assert.ok(onDisk.updatedAt, 'updatedAt 要盖上时间戳')
})

test('嵌套分组：三级 + flatNodes 深度正确', async () => {
  const { call } = await fresh({ empty: true })
  let parentId = null
  const expectedDepth = [0, 1, 2]
  for (const [i, name] of ['一', '二', '三'].entries()) {
    const r = await call('node', { method: 'POST', body: { name, parentId } })
    parentId = r.json.createdId
    assert.equal(r.json.flatNodes[i].depth, expectedDepth[i], `第 ${i} 层深度`)
  }
  const s = await call('state')
  assert.equal(s.json.nodes.length, 3)
  assert.deepEqual(s.json.flatNodes.map((n) => n.name), ['一', '二', '三'])
})

test('移动分组：非法移动被拒（不会把树弄成环）', async () => {
  const { call } = await fresh()
  const a = (await call('node', { method: 'POST', body: { name: 'A' } })).json.createdId
  const b = (await call('node', { method: 'POST', body: { name: 'B', parentId: a } })).json.createdId

  const bad = await call('node/move', { method: 'POST', body: { id: a, parentId: b } })
  assert.equal(bad.status, 500)
  assert.match(bad.json.error, /子分组/)

  const ok = await call('node/move', { method: 'POST', body: { id: b, parentId: null } })
  assert.equal(ok.status, 200)
  assert.equal(ok.json.nodes.find((n) => n.id === b).parentId, null)
})

test('删分组：有内容时先要 cascade，确认后才连子分组一起删', async () => {
  const { call } = await fresh({ empty: true })
  const g = (await call('node', { method: 'POST', body: { name: '要删的' } })).json.createdId
  const child = (await call('node', { method: 'POST', body: { name: '子', parentId: g } })).json.createdId
  await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', nodeId: child } })

  const refused = await call('node', { method: 'POST', body: { id: g, delete: true } })
  assert.equal(refused.status, 409)
  assert.equal(refused.json.needCascade, true)
  assert.equal((await call('state')).json.nodes.length, 2, '拒绝时不能动数据')

  const done = await call('node', { method: 'POST', body: { id: g, delete: true, cascade: true } })
  assert.equal(done.status, 200)
  assert.equal(done.json.nodes.length, 0)
  assert.equal(done.json.items.length, 0, '条目也一起删')
})

test('删空分组不需要 cascade', async () => {
  const { call } = await fresh({ empty: true })
  const g = (await call('node', { method: 'POST', body: { name: '空' } })).json.createdId
  const r = await call('node', { method: 'POST', body: { id: g, delete: true } })
  assert.equal(r.status, 200)
  assert.equal(r.json.nodes.length, 0)
})

test('改条目：只传部分字段，未传的保留', async () => {
  const { call } = await fresh()
  const created = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', title: 'A', tags: ['x'] } }))
    .json.createdId
  const r = await call('item', { method: 'POST', body: { id: created, title: '改名了' } })
  assert.equal(r.status, 200)
  const it = r.json.items[0]
  assert.equal(it.title, '改名了')
  assert.equal(it.target, 'https://a.com', '目标不能被空值覆盖掉')
  assert.deepEqual(it.tags, ['x'], '标签保留')
})

test('改不存在的条目 → 404', async () => {
  const { call } = await fresh()
  const r = await call('item', { method: 'POST', body: { id: '幽灵', title: 'x' } })
  assert.equal(r.status, 404)
})

test('删条目', async () => {
  const { call } = await fresh()
  const id = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com' } })).json.createdId
  const r = await call('item', { method: 'POST', body: { id, delete: true } })
  assert.equal(r.status, 200)
  assert.equal(r.json.items.length, 0)
})

// ---- 批量删除 ----
// 为什么单独一个路由而不是循环调 `item delete`：那个分支每删一条就
// store.save 一次，删 50 条写 50 次盘，中途失败会留「删了一半」的状态。
// 这几条用例就是在守「一次落盘」和「勾了不存在的 id 不让整批失败」。
test('批量删条目：勾几条删几条，剩下的原样留着', async () => {
  const { call } = await fresh()
  const a = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com' } })).json.createdId
  const b = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://b.com' } })).json.createdId
  const c = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://c.com' } })).json.createdId

  const r = await call('item/batch', { method: 'POST', body: { ids: [a, c] } })
  assert.equal(r.status, 200)
  assert.equal(r.json.deleted, 2)
  assert.deepEqual(r.json.items.map((x) => x.id), [b], '只有没勾的那条剩下')
  assert.deepEqual(r.json.missing, [], '都在，不该报 missing')
})

test('批量删条目：一次落盘（不是删一条写一次）', async () => {
  const { call, stateFile } = await fresh()
  const ids = []
  for (const h of ['a', 'b', 'c']) {
    ids.push((await call('item', { method: 'POST', body: { type: 'url', target: `https://${h}.com` } })).json.createdId)
  }
  const before = fs.statSync(stateFile).mtimeMs
  // 把 mtime 往前拨一点，好让「写了一次」和「没写」区分开
  const then = new Date(before - 5000)
  fs.utimesSync(stateFile, then, then)

  await call('item/batch', { method: 'POST', body: { ids } })
  const after = fs.statSync(stateFile).mtimeMs
  assert.ok(after > then.getTime(), '必须是真写过盘')
  const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  assert.equal(saved.items.length, 0, '三条一起没了，存档是最终态')
})

test('批量删条目：勾了已经不存在的 id 不让整批失败，但要如实回报', async () => {
  const { call } = await fresh()
  const a = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com' } })).json.createdId
  const b = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://b.com' } })).json.createdId

  // 模拟「另一个窗口刚删掉了 b」
  await call('item', { method: 'POST', body: { id: b, delete: true } })

  const r = await call('item/batch', { method: 'POST', body: { ids: [a, b] } })
  assert.equal(r.status, 200, '不能因为一条幽灵 id 就整批 404')
  assert.equal(r.json.deleted, 1)
  assert.deepEqual(r.json.missing, [b], '幽灵 id 必须回出来，否则用户以为删了 2 条')
  assert.equal(r.json.items.length, 0)
})

test('批量删条目：空 ids 直接 400，别把整库清空', async () => {
  const { call } = await fresh()
  await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com' } })
  for (const body of [{ ids: [] }, {}, { ids: 'x' }]) {
    const r = await call('item/batch', { method: 'POST', body })
    assert.equal(r.status, 400, `${JSON.stringify(body)} 应该被拒`)
  }
  const s = await call('state')
  assert.equal(s.json.items.length, 1, '一条都没少')
})

test('条目在分组间移动，order 自动排到目标层末尾', async () => {
  const { call } = await fresh()
  const g = (await call('node', { method: 'POST', body: { name: 'G' } })).json.createdId
  const id = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com' } })).json.createdId
  await call('item', { method: 'POST', body: { type: 'url', target: 'https://b.com', nodeId: g } })

  const r = await call('item/move', { method: 'POST', body: { id, nodeId: g } })
  assert.equal(r.status, 200)
  const moved = r.json.items.find((x) => x.id === id)
  assert.equal(moved.nodeId, g)
  assert.equal(moved.order, 1, '目标层已有一条 order 0')
})

test('filter 接口与纯函数结果一致', async () => {
  const { call } = await fresh()
  await call('item', { method: 'POST', body: { type: 'url', target: 'https://github.com', title: 'GitHub', tags: ['开发'] } })
  await call('item', { method: 'POST', body: { type: 'file', target: 'D:\\a.pdf', title: '合同', tags: ['文档'] } })

  const q = await call('filter', { method: 'POST', body: { q: 'github' } })
  assert.deepEqual(q.json.items.map((x) => x.title), ['GitHub'])

  const t = await call('filter', { method: 'POST', body: { tags: ['文档'] } })
  assert.deepEqual(t.json.items.map((x) => x.title), ['合同'])

  const ty = await call('filter', { method: 'POST', body: { types: ['file'] } })
  assert.deepEqual(ty.json.items.map((x) => x.title), ['合同'])
})

test('settings 只接受已知键，非法值不改', async () => {
  const { call } = await fresh()
  const r = await call('settings', { method: 'POST', body: { view: 'list', theme: 'dark' } })
  assert.equal(r.json.settings.view, 'list')
  assert.equal(r.json.settings.theme, 'dark')

  const bad = await call('settings', { method: 'POST', body: { 乱写: 1 } })
  assert.equal(bad.json.settings.view, 'list', '未知键被忽略')
})

/**
 * clipMode 决定「复制一条带图的文本时，剪贴板里放哪几格」，写错一格用户
 * 就被迫在钉钉里二选一，或者在微信里只剩图。所以它必须和 sort 一样是枚举：
 * 前端发什么脏值都不能原样落盘，只能在三个合法值之间。
 */
test('settings 的 clipMode 是枚举：认三档，别的（含大小写变形 / 数字）一律回落 rich', async () => {
  const { call } = await fresh()
  assert.equal((await call('state')).json.settings.clipMode, 'rich', '默认必须是 rich（微信要富文本）')

  for (const v of ['shot', 'rich', 'both']) {
    const r = await call('settings', { method: 'POST', body: { clipMode: v } })
    assert.equal(r.status, 200)
    assert.equal((await call('state')).json.settings.clipMode, v)
  }

  for (const v of ['BOTH', 'Shot', 'all', '', 1, true, null, ['both'], { v: 'both' }]) {
    await call('settings', { method: 'POST', body: { clipMode: v } })
    assert.equal(
      (await call('state')).json.settings.clipMode,
      'rich',
      '脏值 ' + JSON.stringify(v) + ' 得回落成 rich，不能原样写进存档',
    )
  }
})

test('open 接口：只认库里的 id，拒绝请求里传来的任意路径', async () => {
  const { call } = await fresh()
  const r = await call('open', { method: 'POST', body: { id: '不存在', target: 'C:\\Windows\\System32\\calc.exe' } })
  assert.equal(r.status, 404)
  assert.match(r.json.error, /条目不存在/)
})

test('open dryRun 只返回命令，不真的启动进程', async () => {
  const { call } = await fresh()
  const id = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://example.com' } })).json.createdId
  const r = await call('open', { method: 'POST', body: { id, dryRun: true } })
  assert.equal(r.status, 200)
  assert.equal(r.json.dryRun, true)
  assert.match(r.json.command, /example\.com/)
  assert.ok(r.json.plan.file)
})

test('open dryRun：非法网址被拒，且给出人能懂的错', async () => {
  const { call } = await fresh()
  const id = (await call('item', { method: 'POST', body: { type: 'url', target: 'javascript:alert(1)' } })).json.createdId
  const r = await call('open', { method: 'POST', body: { id, dryRun: true } })
  assert.equal(r.status, 400)
  assert.match(r.json.error, /不是可打开的网址/)
})

test('open dryRun 用条目自带的 openers 下标', async () => {
  const { call } = await fresh()
  const body = {
    type: 'file',
    target: 'D:\\a.pdf',
    openers: [{ label: 'WPS', cmd: 'C:\\WPS\\wps.exe', args: ['/wps'] }],
    openerIndex: 0,
  }
  const id = (await call('item', { method: 'POST', body })).json.createdId
  const r = await call('open', { method: 'POST', body: { id, dryRun: true } })
  assert.equal(r.status, 200)
  assert.match(r.json.plan.file, /wps\.exe$/i)
  assert.deepEqual(r.json.plan.args, ['/wps', 'D:\\a.pdf'])
})

test('open 请求里传的 openerIndex 优先于条目默认值', async () => {
  const { call } = await fresh()
  const body = {
    type: 'file',
    target: 'D:\\a.pdf',
    openers: [
      { label: 'A', cmd: 'C:\\a.exe', args: [] },
      { label: 'B', cmd: 'C:\\b.exe', args: [] },
    ],
    openerIndex: 0,
  }
  const id = (await call('item', { method: 'POST', body })).json.createdId
  const r = await call('open', { method: 'POST', body: { id, dryRun: true, openerIndex: 1 } })
  assert.match(r.json.plan.file, /b\.exe$/i)
})

/**
 * ★ 用户真 bug 的路由级复现：命令类型的正文是一个带空格的 `.bat` 绝对路径。
 *
 * 用户原话（m41929）：「命令类型的明细,打不开,不管是指定powershell还是
 * git bash,还是命令行,都不行」。他 7 条命令条目的正文恰好就是
 * `D:\Program Files\Startup Script\*.bat` —— 路径带空格，而命令类型的
 * 执行方式是「把正文原样落成临时脚本再交给 shell」，正文里没有引号，
 * 脚本里就没有引号，cmd 在空格处把路径切断，报 `'D:\Program' 不是内部或外部命令`。
 *
 * 这条用例锁的是**落盘那一层真的加上了引号**（不是只测纯函数）：
 * dryRun 会先把脚本写出来，直接从 plan 里读回来断言。
 */
test('★ 命令条目正文是带空格的 .bat 路径：落盘脚本里必须带引号', async () => {
  const { call } = await fresh()
  const target = 'D:\\Program Files\\Startup Script\\nacos.bat'
  const id = (await call('item', { method: 'POST', body: { type: 'cmd', target } })).json.createdId
  const r = await call('open', { method: 'POST', body: { id, dryRun: true } })
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true, '命令类型必须能规划出来：' + JSON.stringify(r.json.error || ''))
  // cmd 家族落的是 .cmd，dryRun 之后脚本仍在（10 分钟后才清）
  const f = r.json.plan && r.json.plan._scriptPath
  assert.ok(f && fs.existsSync(f), '脚本应当已落盘：' + f)
  const body = fs.readFileSync(f, 'utf8')
  assert.ok(body.includes('"' + target + '"'), '裸路径必须在落盘时补上引号，否则 cmd 在空格处切断')
})

test('probe 批量探活：url 返回 null，本地路径返回布尔', async () => {
  const { call, home } = await fresh()
  const u = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com' } })).json.createdId
  const f = (await call('item', { method: 'POST', body: { type: 'folder', target: home } })).json.createdId
  const g = (await call('item', { method: 'POST', body: { type: 'folder', target: path.join(home, '不存在的目录') } }))
    .json.createdId

  const r = await call('probe', { method: 'POST', body: { ids: [u, f, g] } })
  assert.equal(r.json.exists[u], null)
  assert.equal(r.json.exists[f], true)
  assert.equal(r.json.exists[g], false)
})

test('opener-candidates 返回候选列表与平台默认说明', async () => {
  const { call } = await fresh()
  const r = await call('opener-candidates?type=folder&target=D%3A%5Cworkspace')
  assert.equal(r.status, 200)
  assert.ok(r.json.defaults.folder)
  assert.ok(Array.isArray(r.json.candidates))
})

test('opener-candidates?apps=1：问的是「本机装了哪些应用」，跟资源是什么类型无关', async () => {
  const { call } = await fresh()
  const r = await call('opener-candidates?apps=1')
  assert.equal(r.status, 200)
  assert.equal(r.json.scope, 'apps', '要能分辨这是「全部应用」还是「按类型算的候选」')
  assert.ok(Array.isArray(r.json.candidates))
  // 按类型那条老路还在，且没有被 apps=1 影响
  const t = await call('opener-candidates?type=folder&target=D%3A%5Cworkspace')
  assert.equal(t.json.scope, 'type')
  assert.ok(t.json.defaults.folder)
})

test('import replace 模式覆盖，并回报修了什么', async () => {
  const { call } = await fresh()
  await call('item', { method: 'POST', body: { type: 'url', target: 'https://旧.com' } })
  const r = await call('import', {
    method: 'POST',
    body: {
      mode: 'replace',
      state: {
        schemaVersion: 1,
        nodes: [],
        items: [
          { id: 'a', type: 'url', target: 'https://新.com' },
          { id: 'a', type: 'url', target: 'https://重复.com' },
        ],
      },
    },
  })
  assert.equal(r.status, 200)
  assert.equal(r.json.items.length, 2, '旧数据被替换，新数据两条都在')
  assert.ok(r.json.repaired.length >= 1, '要如实回报修复项')
})

test('import 默认是合并，不丢已有数据', async () => {
  const { call } = await fresh()
  await call('item', { method: 'POST', body: { type: 'url', target: 'https://旧.com' } })
  const r = await call('import', { method: 'POST', body: { state: { schemaVersion: 1, nodes: [], items: [{ id: 'n', type: 'url', target: 'https://新.com' }] } } })
  assert.equal(r.json.items.length, 2)
})

test('export 返回可直接保存的完整存档', async () => {
  const { call } = await fresh()
  await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com' } })
  const r = await call('export')
  assert.equal(r.status, 200)
  assert.match(String(r.headers['content-disposition']), /resource-nav-.*\.json/)
  assert.equal(r.json.items.length, 1)
  assert.equal(r.json.schemaVersion, 1)
})

test('meta 暴露数据目录/平台/类型，便于排查', async () => {
  const { call, home } = await fresh()
  const r = await call('meta')
  assert.equal(r.json.name, 'dsh-resource-nav')
  assert.equal(r.json.dataDir, path.join(home, 'resource-nav'))
  assert.deepEqual(r.json.types, ['url', 'file', 'folder', 'app', 'text', 'cmd'])
})

test('meta 的 version 来自 package.json，不是写死的字面量', async () => {
  // 这条用例存在的原因：version 曾经写死成 '0.1.0'，而 package.json 已经到
  // 1.0.1。结果是升级之后 `/meta` 还报旧版本，排查「装没装上」时被直接误导。
  // 断言「等于 package.json 里的值」而不是等于某个具体版本号 —— 具体版本号
  // 每次发版都变，写死等于把这条用例变成发版时的额外手工步骤。
  const { call } = await fresh()
  const r = await call('meta')
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(r.json.version, pkg.version)
  assert.notEqual(r.json.version, '0.1.0')
})

test('未知路由给 404 并提示前缀', async () => {
  const { call } = await fresh()
  const r = await call('nope')
  assert.equal(r.status, 404)
  assert.match(r.json.hint, /\/resource-nav/)
})

test('坏 JSON 请求体 → 500 带说明，不崩进程', async () => {
  const { call } = await fresh()
  const r = await call('item', { method: 'POST', body: '{不是 json' })
  assert.equal(r.status, 500)
  assert.match(r.json.error, /JSON/)
})

test('存档被手改坏 → 仍然能读出来（修复后可用）', async () => {
  const { call, stateFile } = await fresh()
  await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com' } })
  // 造一份带 BOM、id 重复、条目挂到不存在分组的存档
  const broken =
    '\uFEFF' +
    JSON.stringify({
      schemaVersion: 1,
      nodes: [],
      items: [
        { id: 'dup', type: 'url', target: 'https://a.com', nodeId: '幽灵' },
        { id: 'dup', type: 'url', target: 'https://b.com' },
        { type: 'url', target: '' },
      ],
    })
  fs.writeFileSync(stateFile, broken, 'utf8')
  const r = await call('state')
  assert.equal(r.status, 200)
  assert.equal(r.json.items.length, 2, '空目标被丢，两条有目标的都留下')
  assert.ok(r.json.items.every((x) => x.nodeId === null))
})

test('同一毫秒内被外部改写 → 缓存必须失效（mtime 精度陷阱）', async () => {
  const { call, stateFile } = await fresh()
  await call('item', { method: 'POST', body: { type: 'url', target: 'https://old.com' } })
  // 把文件换成另一份内容，并把 mtime 强行改回读缓存时的值，制造「mtime 相同、
  // 内容不同」的最坏情况。缓存只比 mtime 就会继续吐旧数据 —— 那时用户手改
  // 存档后看到的还是老内容，是那种「明明改了却不生效」的诡异 bug。
  const st = fs.statSync(stateFile)
  const swapped = { schemaVersion: 1, nodes: [], items: [{ id: 'x', type: 'url', target: 'https://new.com' }] }
  fs.writeFileSync(stateFile, JSON.stringify(swapped), 'utf8')
  fs.utimesSync(stateFile, st.atime, st.mtime)
  const r = await call('state')
  assert.equal(r.status, 200)
  assert.equal(r.json.items.length, 1)
  assert.equal(r.json.items[0].target, 'https://new.com', '文件被换过，就不能再返回缓存里的旧条目')
})

test('拖拽排序：一次提交整层顺序，order 收敛成 0..n-1', async () => {
  const { call } = await fresh()
  const a = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', title: 'A' } })).json.createdId
  const b = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://b.com', title: 'B' } })).json.createdId
  const c = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://c.com', title: 'C' } })).json.createdId

  // 拖成 C, A, B
  const r = await call('item/reorder', { method: 'POST', body: { nodeId: null, ids: [c, a, b] } })
  assert.equal(r.status, 200)
  const byId = new Map(r.json.items.map((x) => [x.id, x]))
  assert.equal(byId.get(c).order, 0)
  assert.equal(byId.get(a).order, 1)
  assert.equal(byId.get(b).order, 2)
  // 顺序必须是密集整数：不然 order 会随拖拽次数无限增长
  assert.deepEqual(r.json.items.map((x) => x.order).sort((x, y) => x - y), [0, 1, 2])
})

test('拖拽排序：不在该分组里的 id 要拒绝（不能悄悄改到别处）', async () => {
  const { call } = await fresh()
  const n1 = (await call('node', { method: 'POST', body: { name: '组一' } })).json.createdId
  const a = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', nodeId: n1 } })).json.createdId
  const b = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://b.com' } })).json.createdId

  const r = await call('item/reorder', { method: 'POST', body: { nodeId: n1, ids: [a, b] } })
  assert.equal(r.status, 400)
  assert.ok(r.json.error.includes(b), '错误里要指出是哪个 id 不在这个分组')
})

test('拖拽排序：空 ids 直接拒绝，别把整层顺序清空', async () => {
  const { call, home } = await fresh()
  await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com' } })
  const r = await call('item/reorder', { method: 'POST', body: { nodeId: null, ids: [] } })
  assert.equal(r.status, 400)
  // 文件不能被这次请求动过
  const raw = JSON.parse(fs.readFileSync(path.join(home, 'resource-nav', 'state.json'), 'utf8'))
  assert.equal(raw.items.length, 1)
})

test('拖拽排序：只提交一部分 id 时，整层也要收敛成 0..n-1（不留空档、不撞号）', async () => {
  // 这条是「顺序随机跳」的根因回归。
  //
  // 旧实现只给 ids 里列出的条目重写 order，没列出的保持原 order。
  // 于是「屏幕上看得到的 3 条」和「没在 ids 里的 2 条」会撞号，
  // 同号时排序回落到 createdAt / id —— 用户看到的就是顺序随机。
  const { call } = await fresh()
  const a = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', title: 'a' } })).json.createdId
  const b = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://b.com', title: 'b' } })).json.createdId
  const c = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://c.com', title: 'c' } })).json.createdId
  const d = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://d.com', title: 'd' } })).json.createdId

  // 只提交 c、a 两条（模拟「筛选后只看到一部分」的旧客户端行为）
  const r = await call('item/reorder', { method: 'POST', body: { nodeId: null, ids: [c, a] } })
  assert.equal(r.status, 200)
  const byId = new Map(r.json.items.map((x) => [x.id, x]))

  // c 第一、a 第二；没提交的 b、d 按原顺序补在后面
  assert.equal(byId.get(c).order, 0)
  assert.equal(byId.get(a).order, 1)
  assert.equal(byId.get(b).order, 2)
  assert.equal(byId.get(d).order, 3)

  // 关键：order 必须是连续的 0..3，不能留空档也不能撞号
  const orders = [a, b, c, d].map((id) => byId.get(id).order).sort((x, y) => x - y)
  assert.deepEqual(orders, [0, 1, 2, 3], '整层 order 必须收敛成连续整数')
})

test('拖拽排序：详情里删过条目之后留下空档，下一次排序把它补平', async () => {
  // 删除不重排 order，所以库里会有 0,2,5 这种空档。再拖一次必须补成 0,1,2，
  // 否则 nextOrder 一路 max+1 往上加，几千次之后 order 就不再是密集整数。
  const { call } = await fresh()
  const a = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com' } })).json.createdId
  const b = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://b.com' } })).json.createdId
  // 手动把 order 弄成有空档的样子（模拟历史数据）
  const st = (await call('state')).json
  const items = st.items.map((it, i) => ({ ...it, order: i * 3 + (it.id === a ? 5 : 0) }))
  await call('item', { method: 'POST', body: { id: a, order: 7 } })
  await call('item', { method: 'POST', body: { id: b, order: 9 } })

  const r = await call('item/reorder', { method: 'POST', body: { nodeId: null, ids: [b, a] } })
  assert.equal(r.status, 200)
  const byId = new Map(r.json.items.map((x) => [x.id, x]))
  assert.equal(byId.get(b).order, 0)
  assert.equal(byId.get(a).order, 1)
})

test('跨组移动条目：插入位置按纯 order 算，不被置顶带偏', async () => {
  // node/move 与 item/move 的 index 语义是「屏幕上第几个」。界面上手动顺序
  // 是纯 order 排的，所以这里也必须按纯 order 找位置。
  //
  // 旧实现用 compareItems（置顶优先）算 sibs，于是置顶那条会被当成「第 0 个」，
  // index=1 实际插到了别人后面 —— 用户拖到眼前第二张上，顺序却随机跳。
  const { call } = await fresh()
  const n1 = (await call('node', { method: 'POST', body: { name: '目标组' } })).json.createdId
  // 目标组里放三条：a、b（b 置顶但 order 更大）、c
  const a = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', title: 'a', nodeId: n1 } })).json.createdId
  const b = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://b.com', title: 'b', nodeId: n1 } })).json.createdId
  const c = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://c.com', title: 'c', nodeId: n1 } })).json.createdId
  const moving = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://m.com', title: 'm' } })).json.createdId

  // b 置顶。屏幕上（手动顺序）仍然是 a、b、c —— 纯 order。
  await call('item', { method: 'POST', body: { id: b, pinned: true } })

  // 插到第 1 位。纯 order 视角：sibs = [a, b, c]，at=1 → 结果 [a, moving, b, c]。
  // 若用 compareItems，sibs = [b(置顶), a, c]，at=1 → 结果 [b, moving, a, c] —— 明显不同。
  const r = await call('item/move', { method: 'POST', body: { id: moving, nodeId: n1, index: 1 } })
  assert.equal(r.status, 200)
  const inGroup = r.json.items.filter((it) => it.nodeId === n1).sort((x, y) => x.order - y.order)
  assert.deepEqual(inGroup.map((it) => it.id), [a, moving, b, c], '要按纯 order 算位置，不看置顶')
})

test('分组拖拽排序：只提交一部分 id 时，整层也要收敛（不留空档）', async () => {
  const { call } = await fresh({ empty: true })
  const n1 = (await call('node', { method: 'POST', body: { name: '甲' } })).json.createdId
  const n2 = (await call('node', { method: 'POST', body: { name: '乙' } })).json.createdId
  const n3 = (await call('node', { method: 'POST', body: { name: '丙' } })).json.createdId

  // 只提交 n3、n1 两条，n2 不提交
  const r = await call('node/reorder', { method: 'POST', body: { parentId: null, ids: [n3, n1] } })
  assert.equal(r.status, 200)
  const byId = new Map(r.json.nodes.map((x) => [x.id, x]))
  assert.equal(byId.get(n3).order, 0)
  assert.equal(byId.get(n1).order, 1)
  assert.equal(byId.get(n2).order, 2, '没提交的分组补在后面，不能留着旧 order 撞号')
})

test('分组拖拽排序：同层重排，跨层 id 被拒', async () => {  const { call } = await fresh()
  const n1 = (await call('node', { method: 'POST', body: { name: '甲' } })).json.createdId
  const n2 = (await call('node', { method: 'POST', body: { name: '乙' } })).json.createdId
  const kid = (await call('node', { method: 'POST', body: { name: '乙的子', parentId: n2 } })).json.createdId

  const ok = await call('node/reorder', { method: 'POST', body: { parentId: null, ids: [n2, n1] } })
  assert.equal(ok.status, 200)
  const byId = new Map(ok.json.nodes.map((x) => [x.id, x]))
  assert.equal(byId.get(n2).order, 0)
  assert.equal(byId.get(n1).order, 1)

  // 把子分组混进根层排序里，必须拒
  const bad = await call('node/reorder', { method: 'POST', body: { parentId: null, ids: [n1, kid] } })
  assert.equal(bad.status, 400)
  assert.ok(bad.json.error.includes(kid))
})

test('跨层移动分组：给 index 就插到那一位，不是掉到末尾', async () => {
  // 用户的原始抱怨：「一个一级目录，拖到二级之后，就拖不回一级目录了」。
  // 根因是移动只带 parentId，落点只能是新层末尾；想回到原来的位置就得能指定下标。
  const { call } = await fresh({ empty: true })
  const a = (await call('node', { method: 'POST', body: { name: '甲' } })).json.createdId
  const b = (await call('node', { method: 'POST', body: { name: '乙' } })).json.createdId
  const c = (await call('node', { method: 'POST', body: { name: '丙' } })).json.createdId

  // 丙 是根层第三个。先把它塞进 甲 里面
  const into = await call('node/move', { method: 'POST', body: { id: c, parentId: a } })
  assert.equal(into.status, 200)
  assert.equal(into.json.nodes.find((n) => n.id === c).parentId, a)

  // 再拖回根层，插在第 1 位（甲乙之间）
  const back = await call('node/move', { method: 'POST', body: { id: c, parentId: null, index: 1 } })
  assert.equal(back.status, 200)
  const rootOrder = back.json.nodes
    .filter((n) => (n.parentId ?? null) === null)
    .sort((x, y) => x.order - y.order)
    .map((n) => n.name)
  assert.deepEqual(rootOrder, ['甲', '丙', '乙'], '丙 要回到甲乙之间，不能掉到末尾')
  // order 收敛成 0..n-1，不能无限增长
  assert.deepEqual(
    back.json.nodes.filter((n) => (n.parentId ?? null) === null).map((n) => n.order).sort((x, y) => x - y),
    [0, 1, 2],
  )
})

test('跨层移动分组：目标下平移到了末尾（index 超长也不报错）', async () => {
  const { call } = await fresh()
  const a = (await call('node', { method: 'POST', body: { name: '甲' } })).json.createdId
  const b = (await call('node', { method: 'POST', body: { name: '乙' } })).json.createdId
  await call('node/move', { method: 'POST', body: { id: a, parentId: b } })
  const back = await call('node/move', { method: 'POST', body: { id: a, parentId: null, index: 999 } })
  assert.equal(back.status, 200)
  assert.equal(back.json.nodes.find((n) => n.id === a).parentId, null)
})

test('跨层移动分组：不存在的 id → 404，不静默成功', async () => {
  const { call } = await fresh()
  const r = await call('node/move', { method: 'POST', body: { id: 'nope', parentId: null } })
  assert.equal(r.status, 404)
  assert.ok(r.json.error.includes('nope'))
})

test('跨层移动条目：给 index 就插到那一位，order 一起收敛', async () => {
  const { call } = await fresh()
  const g = (await call('node', { method: 'POST', body: { name: '组' } })).json.createdId
  const one = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://1.com', title: '一' } })).json.createdId
  const two = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://2.com', title: '二' } })).json.createdId
  const three = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://3.com', title: '三' } })).json.createdId

  // 把「一」拖进分组，插在最前面
  const r = await call('item/move', { method: 'POST', body: { id: one, nodeId: g, index: 0 } })
  assert.equal(r.status, 200)
  const moved = r.json.items.find((it) => it.id === one)
  assert.equal(moved.nodeId, g)
  assert.equal(moved.order, 0, '插到第 0 位就该是 order 0（不是 max+1）')
  // 其余两条还在根层
  assert.equal(r.json.items.find((it) => it.id === two).nodeId, null)
  assert.equal(r.json.items.find((it) => it.id === three).nodeId, null)
})

test('跨层移动条目：nodeId 传 null = 取消分组', async () => {
  const { call } = await fresh()
  const g = (await call('node', { method: 'POST', body: { name: '组' } })).json.createdId
  const it = (await call('item', { method: 'POST', body: { type: 'url', target: 'https://x.com', nodeId: g } })).json.createdId
  const r = await call('item/move', { method: 'POST', body: { id: it, nodeId: null } })
  assert.equal(r.status, 200)
  assert.equal(r.json.items.find((x) => x.id === it).nodeId, null)
})


test('写盘是原子的（不留 .tmp 残留）', async () => {
  const { call, home } = await fresh()
  await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com' } })
  const files = fs.readdirSync(path.join(home, 'resource-nav'))
  assert.deepEqual(files.filter((f) => f.endsWith('.tmp')), [])
  assert.ok(files.includes('state.json'))
})

test('请求期间不改 process.env.DSH_HOME（防串台）', async () => {
  const { call, home } = await fresh()
  const before = process.env.DSH_HOME
  await call('state')
  await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com' } })
  assert.equal(process.env.DSH_HOME, before, 'handler 里绝不能碰 env')
  assert.ok(fs.existsSync(path.join(home, 'resource-nav', 'state.json')))
})

test('learn：手挑的程序记进存档，下次 opener-candidates 里排在第一位', async () => {
  const { call } = await fresh()
  await call('learn', { method: 'POST', body: { kind: 'opener', type: 'url', label: '我的浏览器', cmd: 'D:\\nav.exe' } })
  const st = await call('state')
  const list = st.json.settings.learned.openers.url
  assert.equal(list.length, 1)
  assert.equal(list[0].cmd, 'D:\\nav.exe')
  assert.equal(list[0].count, 1)

  const c = await call('opener-candidates?type=url&target=https%3A%2F%2Fa.com')
  assert.equal(c.status, 200)
  assert.equal(c.json.candidates[0].cmd, 'D:\\nav.exe', '学过的要排最前面')
  assert.equal(c.json.candidates[0].source, 'learned')
})

test('learn：同一条命令再学一次只是 count+1，不会出现两条', async () => {
  const { call } = await fresh()
  const body = { kind: 'opener', type: 'url', label: 'A', cmd: 'D:\\p.exe' }
  await call('learn', { method: 'POST', body })
  await call('learn', { method: 'POST', body })
  await call('learn', { method: 'POST', body: { kind: 'opener', type: 'url', label: 'A', cmd: 'd:\\P.EXE' } })
  const list = (await call('state')).json.settings.learned.openers.url
  assert.equal(list.length, 1, '大小写不同也算同一条')
  assert.equal(list[0].count, 3)
})

test('learn：cmd 为空直接 400，别把空候选记进去', async () => {
  const { call } = await fresh()
  const r = await call('learn', { method: 'POST', body: { kind: 'opener', type: 'url', cmd: '   ' } })
  assert.equal(r.status, 400)
})

test('learn：图标记进去，opener-candidates 会带 learnedIcons 回来', async () => {
  const { call } = await fresh()
  await call('learn', { method: 'POST', body: { kind: 'icon', icon: '🚀' } })
  await call('learn', { method: 'POST', body: { kind: 'icon', icon: '🚀' } })
  await call('learn', { method: 'POST', body: { kind: 'icon', icon: '📁' } })
  const list = (await call('state')).json.settings.learned.icons
  assert.deepEqual(list.map((x) => x.icon), ['🚀', '📁'], '用得多的排前面')

  const c = await call('opener-candidates?type=folder&target=D%3A%5Cworkspace')
  assert.deepEqual(c.json.learnedIcons, ['🚀', '📁'])
})

test('settings 能写 learned（清掉一条学习记录不需要专门的删接口）', async () => {
  const { call } = await fresh()
  await call('learn', { method: 'POST', body: { kind: 'opener', type: 'url', label: 'A', cmd: 'D:\\a.exe' } })
  await call('learn', { method: 'POST', body: { kind: 'icon', icon: '🚀' } })
  assert.equal((await call('state')).json.settings.learned.openers.url.length, 1)

  // 直接 POST 一份空的进去 —— 这一条曾经静默失败：settings 的白名单里没有 learned，
  // 于是「清掉」看起来执行了、其实什么都没写。
  const r = await call('settings', { method: 'POST', body: { learned: { openers: {}, icons: [] } } })
  assert.equal(r.status, 200)
  const st = (await call('state')).json
  assert.deepEqual(st.settings.learned, { openers: {}, icons: [] })
})

test('settings 写 learned 时形状不对也不炸（交给 normalizeState 兜）', async () => {
  const { call } = await fresh()
  const r = await call('settings', { method: 'POST', body: { learned: 'nonsense' } })
  assert.equal(r.status, 200)
  assert.deepEqual((await call('state')).json.settings.learned, { openers: {}, icons: [] })
})

/* -------- 查重（409） -------- */

test('新增条目：同类型同目标再来一条 → 409，并说清已经在哪', async () => {
  const { call } = await fresh()
  const g = await call('node', { method: 'POST', body: { name: '项目' } })
  const nodeId = g.json.nodes[0].id
  const a = await call('item', { method: 'POST', body: { type: 'folder', target: 'D:\\work\\proj', title: '工程', nodeId } })
  assert.equal(a.status, 200)
  const b = await call('item', { method: 'POST', body: { type: 'folder', target: 'd:\\WORK\\proj\\' } })
  assert.equal(b.status, 409, '大小写和末尾斜杠不同也算同一条')
  assert.ok(/已经/.test(b.json.error), b.json.error)
  assert.equal(b.json.duplicate.id, a.json.createdId)
  assert.equal(b.json.duplicate.title, '工程')
  assert.equal(b.json.duplicate.nodeId, nodeId, '要能告诉用户它在哪个分组')
  // 库里仍然只有一条 —— 被拦住了而不是进去了
  assert.equal((await call('state')).json.items.length, 1)
})

test('新增条目：force 能硬塞进去（用户就是想放两份）', async () => {
  const { call } = await fresh()
  await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com' } })
  const r = await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', force: true } })
  assert.equal(r.status, 200)
  assert.equal((await call('state')).json.items.length, 2)
})

test('新增条目：类型不同不算重复（同一个路径既可以是文件也可以是文件夹入口）', async () => {
  const { call } = await fresh()
  await call('item', { method: 'POST', body: { type: 'folder', target: 'D:\\work' } })
  const r = await call('item', { method: 'POST', body: { type: 'file', target: 'D:\\work' } })
  assert.equal(r.status, 200)
})

test('改条目：改成和另一条一样 → 409；改自己不算撞自己', async () => {
  const { call } = await fresh()
  const a = await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', title: 'A' } })
  const b = await call('item', { method: 'POST', body: { type: 'url', target: 'https://b.com', title: 'B' } })
  const idA = a.json.createdId
  const idB = b.json.createdId
  // 只改标题（target 没动）：不能因为「自己和自己重复」被拦
  const ok = await call('item', { method: 'POST', body: { id: idA, title: 'A2' } })
  assert.equal(ok.status, 200)
  // 把 B 改成和 A 同一个地址：拦
  const bad = await call('item', { method: 'POST', body: { id: idB, target: 'https://a.com' } })
  assert.equal(bad.status, 409)
  assert.equal(bad.json.duplicate.id, idA)
  // force 也能改过去
  const forced = await call('item', { method: 'POST', body: { id: idB, target: 'https://a.com', force: true } })
  assert.equal(forced.status, 200)
})

test('网址查重不折大小写，路径查重折（两条不同页面要能各存一份）', async () => {
  const { call } = await fresh()
  const a = await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com/Doc' } })
  assert.equal(a.status, 200)
  const b = await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com/doc' } })
  assert.equal(b.status, 200, 'GitHub 的 /Doc 和 /doc 是两个页面')
})

/* -------- 排序偏好 -------- */

test('settings 能存排序偏好，非法值回落到手动顺序', async () => {
  const { call } = await fresh()
  assert.equal((await call('state')).json.settings.sort, 'order')
  const r = await call('settings', { method: 'POST', body: { sort: 'recent' } })
  assert.equal(r.status, 200)
  assert.equal((await call('state')).json.settings.sort, 'recent')
  // 存档里被手写了个不认识的值：读出来要回落成 order，不能让界面拿到 undefined
  const bad = await call('settings', { method: 'POST', body: { sort: 'whatever' } })
  assert.equal(bad.status, 200)
  assert.equal((await call('state')).json.settings.sort, 'order')
})

/* -------- 查重（只读，一条都不删） -------- */

test('GET duplicates：空库回空组，形状固定', async () => {
  const { call } = await fresh()
  const r = await call('duplicates')
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.groups, [])
  assert.deepEqual(r.json.stats, { groups: 0, extra: 0, items: 0 })
})

test('GET duplicates：找出算同一个东西的组，且一条都不删', async () => {
  const { call } = await fresh()
  // 网址末尾斜杠不同 → 算重复
  await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', title: 'A1' } })
  // 用 force：平时后端会拦重复，但历史导入（浏览器书签）就是会进来好几份，
  // 查重接口要能兜住这种既成事实
  await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com/', title: 'A2', force: true } })
  // 只出现一次的 → 不在结果里
  await call('item', { method: 'POST', body: { type: 'url', target: 'https://b.com', title: 'B' } })
  // 同一路径但类型不同 → 不算重复（文件入口和文件夹入口是两回事）
  await call('item', { method: 'POST', body: { type: 'folder', target: 'D:\\work' } })
  await call('item', { method: 'POST', body: { type: 'file', target: 'D:\\work' } })

  const r = await call('duplicates')
  assert.equal(r.status, 200)
  assert.equal(r.json.groups.length, 1, '只有 a.com 那一组')
  const g = r.json.groups[0]
  assert.equal(g.type, 'url')
  assert.equal(g.items.length, 2)
  assert.ok(g.keepId, '要给出建议保留哪一份')
  assert.ok(g.items.some((x) => x.id === g.keepId), '建议保留的必须在组里')
  assert.equal(r.json.stats.groups, 1)
  assert.equal(r.json.stats.extra, 1, '多出来 1 条')
  assert.equal(r.json.stats.items, 5, '总数照实报，不受查重影响')

  // 关键：查重是只读的，查完库里还是 5 条
  assert.equal((await call('state')).json.items.length, 5)
})

test('GET duplicates：建议留下打开次数多的那条（那是用户真在用的）', async () => {
  const { call } = await fresh()
  const a = await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', title: '没人点' } })
  const b = await call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', title: '常用', force: true } })
  // 把 b 的打开次数改高（直接走编辑接口没有这个字段，所以整份存档替换一遍）
  const cur = (await call('state')).json
  const items = cur.items.map((it) => (it.id === b.json.createdId ? { ...it, openCount: 7 } : it))
  const rep = await call('import', { method: 'POST', body: { mode: 'replace', state: { ...cur, items } } })
  assert.equal(rep.status, 200)
  assert.equal((await call('state')).json.items.length, 2, '替换成功，两条都在')

  const r = await call('duplicates')
  const g = r.json.groups[0]
  assert.equal(g.keepId, b.json.createdId, '建议保留打开次数多的那条')
  assert.equal(g.items[0].id, b.json.createdId, '建议保留的要排在组内第一位')
  assert.notEqual(g.keepId, a.json.createdId)
})
