import fs from 'node:fs'
import path from 'node:path'

const SRC = 'C:/Users/liush/.dsh/resource-nav/state.json'
const j = JSON.parse(fs.readFileSync(SRC, 'utf8'))
const nodes = j.nodes || []
const items = j.items || []
const byId = new Map(nodes.map((n) => [n.id, n]))
const kids = new Map()
for (const n of nodes) {
  const k = n.parentId || null
  if (!kids.has(k)) kids.set(k, [])
  kids.get(k).push(n)
}
for (const arr of kids.values()) arr.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
const byNode = new Map()
for (const it of items) {
  const k = it.nodeId || null
  if (!byNode.has(k)) byNode.set(k, [])
  byNode.get(k).push(it)
}
for (const arr of byNode.values()) arr.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))

const TYPE_ORDER = ['folder', 'file', 'text', 'url', 'app', 'cmd']
const TLABEL = { folder: 'folder', file: 'file', text: 'text', url: 'url', app: 'app', cmd: 'cmd' }

function total(id) {
  let s = (byNode.get(id) || []).length
  for (const c of kids.get(id) || []) s += total(c.id)
  return s
}

const out = []
const stamp = new Date().toLocaleString('sv-SE').replace('T', ' ').slice(0, 16)
out.push('# 资源导航 · 我收的东西（完整快照）')
out.push('')
out.push(`> ${stamp} 导出，源 ${SRC}。分组 ${nodes.length} 个、条目 ${items.length} 条。`)
out.push('> ★ = 已置顶。这个文件是给你翻看的，插件里改动不会同步回这里。重跑 `node scripts/snapshot-library.mjs` 可刷新。')
out.push('')

function line(it) {
  const star = it.pinned ? '★ ' : ''
  const tags = (it.tags || []).length ? '  ' + it.tags.map((t) => '#' + t).join(' ') : ''
  const body = String(it.target || '').replace(/\r?\n/g, ' ⏎ ')
  return `· [${TLABEL[it.type] || it.type}] ${star}**${it.title}** — ${body}${tags}`
}

function walk(id, depth) {
  for (const it of byNode.get(id) || []) out.push('  '.repeat(depth) + line(it))
  for (const n of kids.get(id) || []) {
    const c = total(n.id)
    out.push('')
    out.push(`${'  '.repeat(depth)}▸ ${n.icon ? n.icon + ' ' : ''}**${n.name}**（${c} 条）`)
    walk(n.id, depth + 1)
  }
}

// 第一级按类型分区：目录/文件/文本/项目/工具/书签栏/常用网站/备用
const top = kids.get(null) || []
for (const n of top) {
  out.push(`## ${n.icon ? n.icon + ' ' : ''}${n.name}`)
  out.push('')
  walk(n.id, 0)
  out.push('')
}
if ((byNode.get(null) || []).length) {
  out.push('## （未分组）')
  out.push('')
  for (const it of byNode.get(null)) out.push(line(it))
  out.push('')
}

const dst = path.join('D:/workspace-exercise/deepseek/resource-nav-plan', 'my-library.md')
fs.writeFileSync(dst, out.join('\n'), 'utf8')
console.log(`✔ 已刷新 ${dst}`)
console.log(`  分组 ${nodes.length} / 条目 ${items.length}，输出 ${out.length} 行`)
