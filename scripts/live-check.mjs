// 真机验收：直接打运行中的 DSH，确认「装上之后后端真的通」。
//
// 跑法：
//   node scripts/live-check.mjs                 插件以独立 DSH 插件装着
//   node scripts/live-check.mjs --via hub       插件在 workbench-hub 集合里
//   node scripts/live-check.mjs --via hub --id dsh-resource-nav
//
// 这里只走 HTTP，不起浏览器。理由：CDP 那一层验的是 React 能不能挂载，
// 而挂载失败的绝大多数原因（bundle 语法、slot 名写错、fetch 绝对路径）
// 已经被 verify.mjs 和 test/client.render.test.js 挡住了。剩下的
// 「真浏览器里白不白屏」确实只能真点，所以留一个可选的 --cdp 开关，
// 按需跑，不进日常循环。
import { connect } from './live.mjs'

const argv = process.argv.slice(2)
const viaHub = argv.includes('--via')
const idIdx = argv.indexOf('--id')
const instanceId = idIdx >= 0 ? argv[idIdx + 1] : 'dsh-resource-nav'

const BASE = viaHub ? '/workbench-hub/plugin/' + encodeURIComponent(instanceId) + '/resource-nav' : '/resource-nav'

let failed = 0
const ok = (m) => console.log('  ✔ ' + m)
const bad = (m) => { failed++; console.log('  ✖ ' + m) }
const check = (c, m) => (c ? ok(m) : bad(m))

const conn = await connect({ verbose: true })
if (!conn) {
  console.log('\n⚠ 没找到运行中的 DSH。先启动 DSH，或确认插件已安装并启用。')
  process.exit(2)
}
console.log('\n连上 DSH：http://' + conn.AUTHORITY + '  后端前缀 ' + BASE + '\n')

const get = async (p) => {
  const r = await conn.request(BASE + p)
  let json = null
  try { json = JSON.parse(r.body) } catch { /* 不是 JSON */ }
  return { status: r.status, json, text: r.body }
}

const post = async (p, body) => {
  const r = await conn.request(BASE + p, 'POST', body)
  let json = null
  try { json = JSON.parse(r.body) } catch { /* 不是 JSON */ }
  return { status: r.status, json, text: r.body }
}

console.log('[1] GET state —— 后端活着，且返回的是资源库结构')
const st = await get('/state')
check(st.status === 200, 'HTTP 200（拿到 ' + st.status + '）')
if (st.status !== 200) {
  console.log('\n  原始响应：' + st.text.slice(0, 400))
  if (st.status === 404) {
    console.log('\n  404 的两种常见原因：')
    console.log('    · 插件没装/没启用 —— 检查 profile 的 package.json 里有没有这个包')
    console.log('    · 走集合时 instanceId 不对 —— 用 --id 传 collection.json 里的那个 id')
  }
  process.exit(1)
}
check(st.json && Array.isArray(st.json.nodes) && Array.isArray(st.json.items), 'nodes / items 都是数组')
check(st.json && typeof st.json.schemaVersion === 'number', '带 schemaVersion：' + (st.json && st.json.schemaVersion))

console.log('\n[2] GET meta —— 能报出平台和默认打开方式')
const meta = await get('/meta')
check(meta.status === 200, 'HTTP 200')
check(!!(meta.json && meta.json.platform), 'platform = ' + (meta.json && meta.json.platform))
check(!!(meta.json && meta.json.dataFile), '知道自己的数据文件在哪：' + (meta.json && meta.json.dataFile))

console.log('\n[3] 写一条真数据 → 读回来 → 删掉（不留痕迹）')
const before = (st.json && st.json.items ? st.json.items.length : 0)
// 新建的响应是整份 state + createdId（不是 {item}）
const created = await post('/item', {
  type: 'text',
  title: 'live-check 探针',
  target: '这条是 scripts/live-check.mjs 建的，跑完会删掉',
  tags: ['probe'],
})
check(created.status === 200 && created.json && created.json.createdId, 'POST /item 成功')
const newId = created.json && created.json.createdId
if (newId) {
  const after = await get('/state')
  const found = ((after.json && after.json.items) || []).filter((i) => i.id === newId)
  check(found.length === 1, '读回来能找到（items ' + before + ' → ' + ((after.json.items || []).length) + '）')
  check(found[0] && found[0].title === 'live-check 探针', '字段原样返回')

  const del = await post('/item', { id: newId, delete: true })
  check(del.status === 200, 'DELETE 成功')
  const final = await get('/state')
  check(!((final.json && final.json.items) || []).some((i) => i.id === newId), '删干净了')
}

console.log('\n[4] dryRun 打开 —— 验证「打开」这条链路能算出命令，但不真启动程序')
const probe = await post('/item', { type: 'url', title: 'probe-url', target: 'https://example.com/' })
const pid = probe.json && probe.json.createdId
if (pid) {
  const dry = await post('/open', { id: pid, dryRun: true })
  check(dry.status === 200, 'dryRun 返回 200')
  check(!!(dry.json && dry.json.plan && dry.json.plan.file), '算出了要执行的程序：' + (dry.json && dry.json.plan && dry.json.plan.file))
  check(Array.isArray(dry.json && dry.json.plan && dry.json.plan.args), '参数是数组（不过 shell，避免引号注入）')
  check(!!(dry.json && typeof dry.json.command === 'string'), '给了可读命令：' + (dry.json && dry.json.command))
  await post('/item', { id: pid, delete: true })
} else {
  bad('没能建出 URL 探针条目')
}

console.log('\n[5] 拒绝路径注入 —— open 只认库里的 id，不接受请求传路径')
const inj = await post('/open', { target: 'C:\\Windows\\System32\\calc.exe' })
check(inj.status >= 400, '没有 id 的 open 被拒（' + inj.status + '）')

console.log('')
if (failed) {
  console.log('✖ ' + failed + ' 项不通过\n')
  process.exit(1)
}
console.log('✔ 真机后端全通。界面是否挂载，用 scripts/smoke-ui.mjs（集合内：scripts/smoke-ui-hub.mjs）单独验。\n')
