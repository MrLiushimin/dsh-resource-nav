// 验证单文件产物是否根治了 ESM 子模块缓存问题。
//
// 场景：只改 src/core/openplan.js（子模块），不重启 DSH，只做
// refresh-copy + restart-host —— 修前这里跑的还是旧代码。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { connect } from './live.mjs'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const f = path.join(root, 'src', 'core', 'openplan.js')
const original = fs.readFileSync(f, 'utf8')

const MARK = '/* 缓存验证标记 */'
if (!original.includes('export function buildRevealPlan')) {
  console.error('openplan.js 结构变了，先看一眼')
  process.exit(1)
}

// 在 buildRevealPlan 里塞个哨兵返回值 —— 只要真机返回它，就证明新代码生效
const patched = original.replace(
  'export function buildRevealPlan({ platform, type, target }) {',
  'export function buildRevealPlan({ platform, type, target }) {\n  if (target === "CACHE-PROBE") return { ok: true, file: "cache-probe-ran", args: [] }',
)

fs.writeFileSync(f, patched, 'utf8')
console.log('· 已给 src/core/openplan.js 打上哨兵（buildRevealPlan 遇到 CACHE-PROBE 就返回 cache-probe-ran）')

try {
  // 1. 重建 host 单文件产物
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-host.mjs')], { cwd: root, stdio: 'inherit' })

  // 2. 同步进集合（不重启 DSH）
  const conn = await connect({ verbose: false })
  console.log('· PORT', conn.PORT)
  const a = await conn.request('/workbench-hub/hub/refresh-copy', 'POST', { id: 'dsh-resource-nav' })
  console.log('  refresh-copy →', a.status, JSON.parse(a.body).ok)
  const b = await conn.request('/workbench-hub/hub/restart-host', 'POST', { id: 'dsh-resource-nav' })
  console.log('  restart-host →', b.status, JSON.parse(b.body).ok)

  // 3. 建一条 target 是哨兵的 folder 条目，dryRun 打开它
  const mk = await conn.request('/workbench-hub/plugin/dsh-resource-nav/resource-nav/item', 'POST', {
    type: 'folder',
    target: 'CACHE-PROBE',
    title: '缓存探针',
  })
  if (mk.status !== 200) throw new Error('建条目失败：' + mk.body.slice(0, 200))
  const id = JSON.parse(mk.body).createdId

  const open = await conn.request('/workbench-hub/plugin/dsh-resource-nav/resource-nav/reveal', 'POST', {
    id,
    dryRun: true,
  })
  const body = JSON.parse(open.body)
  console.log('  reveal dryRun →', open.status, JSON.stringify(body.plan || body))

  // 4. 清理
  await conn.request('/workbench-hub/plugin/dsh-resource-nav/resource-nav/item', 'POST', { id, delete: true })

  const hit = body && body.plan && body.plan.file === 'cache-probe-ran'
  console.log('\n' + (hit ? '✔ 子模块改动生效了（没重启 DSH）' : '✖ 仍是旧代码：' + JSON.stringify(body).slice(0, 300)))
  process.exit(hit ? 0 : 1)
} finally {
  fs.writeFileSync(f, original, 'utf8')
  console.log('· 源文件已还原')
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-host.mjs')], { cwd: root, stdio: 'ignore' })
  console.log('· 产物已按还原后的源码重建')
}
