// 灌一份能直接用的示例资源库，让人第一次打开就知道这东西怎么用。
//
// 设计原则：
//   · 全部用「任何 Windows 机器上大概都存在」的目标（系统目录、常用网址），
//     不留指向我本机私有路径的垃圾。
//   · 用 --clear 先清空再灌，方便反复跑；不加 --clear 就是叠加。
//   · 走 HTTP 接口而不是直接写 state.json —— 和界面用的是同一条路径，
//     顺带把后端也验了一遍。
//
// 用法：
//   node scripts/demo-seed.mjs                  # 独立插件（/resource-nav）
//   node scripts/demo-seed.mjs --via hub --id dsh-resource-nav   # 集合里那份
//   node scripts/demo-seed.mjs --clear          # 先清空（会先备份，非空库还要求 --allow-clear）
import { connect } from './live.mjs'
import { guardDestructive } from './lib/destructive-guard.mjs'

const args = process.argv.slice(2)
const viaHub = args.includes('--via') && args.includes('hub')
const idIdx = args.indexOf('--id')
const instanceId = idIdx >= 0 ? args[idIdx + 1] : 'dsh-resource-nav'
const clear = args.includes('--clear')

const PREFIX = viaHub ? `/workbench-hub/plugin/${instanceId}/resource-nav` : '/resource-nav'

const conn = await connect({ verbose: false })
if (!conn || !conn.PORT) {
  console.log('连不上 DSH。先确认 dsh web 在跑。')
  process.exit(2)
}

async function api(p, method = 'GET', body = null) {
  const r = await conn.request(PREFIX + p, method, body)
  let j = null
  try {
    j = JSON.parse(r.body)
  } catch {
    j = r.body
  }
  if (r.status >= 400) throw new Error(p + ' → ' + r.status + ' ' + JSON.stringify(j).slice(0, 200))
  return j
}

async function makeNode(name, parentId = null, icon = '📁') {
  const s = await api('/node', 'POST', { name, parentId, icon })
  return (s.nodes || []).find((n) => n.name === name && (n.parentId || null) === (parentId || null)).id
}

async function makeItem(item, parentId) {
  await api('/item', 'POST', Object.assign({ nodeId: parentId }, item))
}

console.log('\n连上 DSH（' + (viaHub ? '集合内：' + PREFIX : '独立插件：' + PREFIX) + '）')

if (clear) {
  // 清库前先过安全门：非空库自动备份，并默认拒绝（要 --allow-clear）
  const g = await guardDestructive({ conn, API: PREFIX, tag: 'before-demo-seed' })
  if (!g.ok) process.exit(2)
  const s = await api('/state')
  const roots = (s.nodes || []).filter((n) => !n.parentId)
  for (const n of roots) await api('/node', 'POST', { id: n.id, delete: true, cascade: true })
  for (const it of s.items || []) await api('/item', 'POST', { id: it.id, delete: true })
  console.log('已清空原有 ' + (s.nodes || []).length + ' 个分组 / ' + (s.items || []).length + ' 条资源')
}

// ---- 一个像样的开发资源库：三层，跨了网址/文件夹/文件三种类型 ----
const projects = await makeNode('项目', null, '🚀')
const deepseek = await makeNode('DeepSeek 相关', projects, '📦')

await makeItem({ type: 'folder', target: 'D:\\workspace-exercise\\deepseek', title: '工作区根目录', tags: ['工作区'], note: '所有本地项目的父目录' }, projects)
await makeItem({ type: 'folder', target: 'D:\\workspace-exercise\\deepseek\\workbench-hub', title: 'workbench-hub 集合插件', tags: ['插件', '工作区'] }, projects)
await makeItem({ type: 'folder', target: 'D:\\workspace-exercise\\deepseek\\resource-nav', title: '资源导航（本插件）', tags: ['插件'], pinned: true }, deepseek)
await makeItem({ type: 'url', target: 'https://github.com/deepseek-ai', title: 'DeepSeek GitHub', tags: ['参考', '开发'] }, deepseek)

const sites = await makeNode('常用网站', null, '🌐')
await makeItem({ type: 'url', target: 'https://github.com', title: 'GitHub', tags: ['开发'], pinned: true }, sites)
await makeItem({ type: 'url', target: 'https://stackoverflow.com', title: 'Stack Overflow', tags: ['开发', '参考'] }, sites)
await makeItem({ type: 'url', target: 'https://developer.mozilla.org', title: 'MDN 文档', tags: ['参考'] }, sites)

const tools = await makeNode('系统工具', null, '🛠')
await makeItem({ type: 'folder', target: 'C:\\Windows\\System32', title: 'System32', tags: ['系统'] }, tools)
await makeItem({ type: 'file', target: 'C:\\Windows\\win.ini', title: 'win.ini', tags: ['系统', '配置'] }, tools)
await makeItem({ type: 'cmd', target: process.platform === 'win32' ? 'dir' : 'ls -la', title: '列当前目录（命令示例）', tags: ['命令'] }, tools)
await makeItem({ type: 'text', target: '这是一条纯文本片段：点一下会复制到剪贴板。', title: '文本片段示例', tags: ['示例'] }, tools)

const st = await api('/state')
console.log(
  '\n灌好了：' + (st.nodes || []).length + ' 个分组 · ' + (st.items || []).length + ' 条资源 · ' +
  new Set((st.items || []).flatMap((i) => i.tags || [])).size + ' 个标签',
)
console.log('去界面上看看：侧栏「资源导航」')
