// 验「通过插件打开的应用不会过一会儿自己关掉」——这是用户真报过的 bug。
//
// 根因：runPlan 早先用 execFile(file, args, { timeout: 15_000 }, cb)。
// Node 的 timeout 到点会 **杀掉这个子进程**，而用户点开的记事本/编辑器恰好就是它。
// 直接双击不会，因为那时父进程是 explorer，不由我们的 timeout 管。
//
// 现在的实现是 detached + stdio:'ignore' + unref，并且不再有 timeout。
// 这个脚本用「活过 22 秒」来证明：15 秒的旧超时早就过了，进程还在。
//
// 用法：node scripts/alive-check.mjs
// 退出码：0 活着（正确）/ 1 被收掉了（回归）/ 2 连不上 DSH 或建不了条目
import { execFileSync } from 'node:child_process'
import { connect } from './live.mjs'

const API = '/resource-nav'
const TARGET = 'C:\\Windows\\System32\\notepad.exe'
const WAIT_MS = 22_000

const conn = await connect({ verbose: false })
if (!conn || !conn.PORT) {
  console.error('连不上 DSH。先确认 DeepSeek Harness 在跑。')
  process.exit(2)
}

const created = []
function killOurs() {
  for (const id of created) {
    try {
      execFileSync('taskkill', ['/PID', String(id), '/T', '/F'], { stdio: 'ignore' })
    } catch {
      /* 已经退了 */
    }
  }
}

function pidsOf(image) {
  try {
    const out = execFileSync('tasklist', ['/FI', `IMAGENAME eq ${image}`, '/FO', 'CSV', '/NH'], {
      encoding: 'latin1',
    })
    return out
      .split(/\r?\n/)
      .map((l) => (l.match(/"[^"]+","(\d+)"/) || [])[1])
      .filter(Boolean)
      .map(Number)
  } catch {
    return []
  }
}

let failed = 0
function check(ok, label, detail) {
  if (ok) console.log('  ✔ ' + label)
  else {
    failed += 1
    console.log('  ✖ ' + label + (detail ? '\n      ' + detail : ''))
  }
  return ok
}

const IMAGE = 'notepad.exe'

try {
  console.log('\n[1] 打开前先数一遍 notepad')
  const before = new Set(pidsOf(IMAGE))
  console.log('    ' + before.size + ' 个在跑')

  console.log('\n[2] 建一条 app 类型条目并打开它')
  const mk = await conn.request(API + '/item', 'POST', {
    type: 'app',
    title: '存活测试-记事本',
    target: TARGET,
  })
  if (mk.status !== 200) {
    console.error('建条目失败：' + mk.status + ' ' + mk.body)
    process.exit(2)
  }
  const item = JSON.parse(mk.body).items.find((i) => i.title === '存活测试-记事本')

  const opened = await conn.request(API + '/open', 'POST', { id: item.id })
  check(opened.status === 200, 'open 返回 200')
  let payload = {}
  try {
    payload = JSON.parse(opened.body)
  } catch {
    /* 下面那条会红 */
  }
  // detached:true 是「不挂在宿主进程组里」的证据，也是不被连带收掉的前提
  check(payload.detached === true, 'open 报告 detached: true')

  await new Promise((r) => setTimeout(r, 1500))
  const fresh = [...pidsOf(IMAGE)].filter((p) => !before.has(p))
  fresh.forEach((p) => created.push(p))
  console.log('\n[3] 打开了 ' + fresh.length + ' 个新进程：' + JSON.stringify(fresh))
  if (!check(fresh.length > 0, '新进程真的起来了（' + IMAGE + '）')) {
    // 进程都没起来，后面的「还活着」就没意义
    process.exitCode = 1
  } else {
    console.log('\n[4] 等 ' + WAIT_MS / 1000 + ' 秒 —— 旧的 timeout 是 15 秒，早就该被杀掉了')
    await new Promise((r) => setTimeout(r, WAIT_MS))

    const still = new Set(pidsOf(IMAGE))
    const alive = fresh.filter((p) => still.has(p))
    console.log('    还活着的：' + JSON.stringify(alive))
    check(alive.length === fresh.length, '应用没有被插件收掉（' + alive.length + '/' + fresh.length + ' 存活）')
  }
} finally {
  try {
    await conn.request(API + '/item', 'POST', { id: null, delete: true })
  } catch {
    /* 下面按标题删 */
  }
  const st = await conn.request(API + '/state', 'GET').catch(() => null)
  if (st && st.status === 200) {
    const mine = (JSON.parse(st.body).items || []).filter((i) => /存活测试-记事本/.test(i.title || ''))
    for (const it of mine) {
      await conn.request(API + '/item', 'POST', { id: it.id, delete: true }).catch(() => {})
    }
  }
  killOurs()
  await new Promise((r) => setTimeout(r, 400))
}

console.log(failed ? '\n✖ 有 ' + failed + ' 项没过' : '\n✔ 应用不会被插件收掉，这条 bug 没有回归')
process.exit(failed ? 1 : 0)
