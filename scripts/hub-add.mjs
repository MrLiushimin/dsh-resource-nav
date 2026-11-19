// 把本插件加进 workbench-hub 集合，或从集合里移除。
//
//   node scripts/hub-add.mjs              加进集合（默认走 add-plugin + entryPath）
//   node scripts/hub-add.mjs --list       看集合里现在有什么
//   node scripts/hub-add.mjs --remove     从集合移除（不动磁盘上的源码目录）
//
// 为什么要走 HTTP 而不是直接改 collection.json：
//   ~/.dsh 不在本会话的沙箱可写范围内，而集合自己跑在 DSH 进程里，它写盘不受限。
//   走它的 API 也顺带验证了「这个插件真的能被集合认出来」这件事——
//   加不进去往往就是 package.json 的 exports 或 client 入口有问题。
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connect } from './live.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)

const conn = await connect({ verbose: true })
if (!conn) {
  console.log('⚠ 没找到运行中的 DSH，集合加不进去。')
  process.exit(2)
}
console.log('连上 DSH：http://' + conn.AUTHORITY + '\n')

const call = async (p, method = 'GET', body = null) => {
  const r = await conn.request('/workbench-hub' + p, method, body)
  let json = null
  try { json = JSON.parse(r.body) } catch { /* 非 JSON */ }
  return { status: r.status, json, text: r.body }
}

/**
 * 集合的 /hub 是按 group 分组的：{groups:[{key,label,items:[]}]}。
 * 老版本曾经直接返回 {items:[]}，两种都认。
 */
function itemsOf(j) {
  if (!j) return []
  if (Array.isArray(j.items)) return j.items
  const out = []
  for (const g of j.groups || []) for (const it of g.items || []) out.push(it)
  return out
}

async function listItems() {
  const r = await call('/hub')
  if (r.status !== 200) {
    console.log('读集合失败：' + r.status + ' ' + r.text.slice(0, 300))
    return null
  }
  return itemsOf(r.json)
}

if (argv.includes('--list')) {
  const items = await listItems()
  if (!items) process.exit(1)
  console.log('集合里有 ' + items.length + ' 个工作台：')
  for (const it of items) {
    console.log('  · ' + it.id + '  kind=' + it.kind + '  enabled=' + (it.enabled !== false) + '  ' + (it.name || ''))
    if (it.entryPath) console.log('      entryPath ' + it.entryPath)
  }
  process.exit(0)
}

if (argv.includes('--remove')) {
  const items = (await listItems()) || []
  const mine = items.find((it) => it.entryPath && path.resolve(it.entryPath) === ROOT)
  if (!mine) {
    console.log('集合里没有 ' + ROOT + '，不用移除。')
    process.exit(0)
  }
  const r = await call('/hub/remove', 'POST', { id: mine.id })
  console.log(r.status === 200 ? '✔ 已从集合移除 ' + mine.id : '✖ 移除失败：' + r.text.slice(0, 300))
  process.exit(r.status === 200 ? 0 : 1)
}

// 先看看是不是已经加过了：重复加会变成两份数据
const before = await listItems()
const existing = (before || []).find((it) => it.entryPath && path.resolve(it.entryPath) === ROOT)

if (existing) {
  console.log('集合里已经有了：' + existing.id + '（' + existing.entryPath + '）')
  console.log('刷新副本用：POST /workbench-hub/hub/refresh-copy {"id":"' + existing.id + '"}')
  process.exit(0)
}

console.log('把 ' + ROOT + ' 加进集合…')
const added = await call('/hub/add-plugin', 'POST', { entryPath: ROOT })
if (added.status !== 200) {
  console.log('✖ 加入失败 ' + added.status)
  console.log(added.text.slice(0, 1200))
  process.exit(1)
}
const item = (added.json && (added.json.item || added.json)) || {}
console.log('✔ 已加入')
console.log('  instanceId  ' + (item.id || '?'))
console.log('  entryPath   ' + (item.entryPath || '?'))
console.log('  dataDir     ' + (item.dataDir || '?'))
console.log('  面板 key    ' + (item.panelKey || '?'))
console.log('\n集合内的后端地址：/workbench-hub/plugin/' + encodeURIComponent(item.id || '<id>') + '/resource-nav')
console.log('验证：node scripts/live-check.mjs --via hub --id ' + (item.id || '<id>'))
