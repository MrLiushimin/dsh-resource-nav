// 破坏性脚本的安全门：任何「清空资源库」的动作都必须先过这里。
//
// 为什么需要它：scripts/shots.mjs 早期版本无条件「清空 + 灌示例数据」，
// 有人在真实资源库上跑了一次，一整库的资源就没了 —— 而且是走 HTTP 接口删的，
// 和界面点删除走的是同一条路，没有任何隔离保护。
//
// 两道门：
//   1) 必做：动数据前先把当前库导出到 backups/，文件名带时间和用途。
//      哪怕用户马上按了「确认」，也还有一份可以导回来的。
//   2) 默认拒绝：库不是空的就不许清，除非显式传 --allow-clear。
//      空库（第一次用、或测试环境）照常放行，不给人添麻烦。
// 判断依据只看「库里有几条」，不猜路径 —— 独立 DSH 里 DSH_HOME 就是真实
// home，而临时目录里那些空库反而是测试留下的，按路径判断给不出安全感。

import fs from 'node:fs'
import path from 'node:path'

/**
 * @param {{ conn: any, API: string, tag: string, argv?: string[] }} opt
 * @returns {Promise<{ ok: boolean, backup: string|null, nodes: number, items: number }>}
 */
export async function guardDestructive({ conn, API, tag, argv = process.argv }) {
  const st = JSON.parse((await conn.request(API + '/state')).body)
  const nodes = (st.nodes || []).length
  const items = (st.items || []).length
  if (nodes === 0 && items === 0) return { ok: true, backup: null, nodes, items }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const dir = path.join(import.meta.dirname, '..', '..', 'backups')
  fs.mkdirSync(dir, { recursive: true })
  const name = `${tag}-${stamp}.json`
  fs.writeFileSync(path.join(dir, name), (await conn.request(API + '/export')).body, 'utf8')

  if (argv.includes('--allow-clear')) {
    console.log(`⚠ 库里已有 ${nodes} 个分组 / ${items} 条资源，已备份到 backups/${name}，按 --allow-clear 继续。`)
    return { ok: true, backup: `backups/${name}`, nodes, items }
  }
  console.error(`\n✖ 停下：这一步会清空资源库，而库里现在有 ${nodes} 个分组 / ${items} 条资源。`)
  console.error(`  当前内容已经备份到：backups/${name}`)
  console.error('  确定要清空：重跑并加上 --allow-clear')
  console.error('  只是想拍图/看效果、不想动数据：用 --keep（只拍不清）\n')
  return { ok: false, backup: `backups/${name}`, nodes, items }
}
