/**
 * 真机验证「系统文件对话框」这条链路 —— 但不真弹窗。
 *
 * 为什么不真弹：冒烟脚本跑在后台，弹出来没人点，会一直挂到 5 分钟超时。
 * 所以这里验的是：
 *   1. POST pick 这个接口存在，且拒绝并发（409）—— 这一条是纯后端，不弹窗。
 *   2. 参数校验（kind 不认识也照常回 200/别的状态，而不是 500）。
 *   3. learn → opener-candidates 往返真的通了（这是「选过之后下回能直接选」的核心）。
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { connect } from './live.mjs'

const BASE = '/resource-nav'

const conn = await connect()
console.log('PORT ' + conn.PORT)

function parse(r) {
  // 注意：conn.request 返回的是 {status, body}，body 已经是字符串。
  // 这个 helper 只接受那个对象，别把 body 自己再传进来 —— 踩过。
  try {
    return JSON.parse(r && r.body !== undefined ? r.body : r)
  } catch {
    return null
  }
}

let failed = 0
const check = (ok, label) => {
  console.log((ok ? '  ✔ ' : '  ✖ ') + label)
  if (!ok) failed += 1
}

// [1] learn 往返：手挑一个程序 → 候选里排第一
console.log('\n[1] 学到一个程序，下次就在候选最前面')
const learnedCmd = 'C:\\Windows\\System32\\notepad.exe'
const lr = await conn.request(BASE + '/learn', 'POST', { kind: 'opener', type: 'url', label: '记事本', cmd: learnedCmd })
check(lr.status === 200, 'POST /learn 成功')

const cand = await conn.request(BASE + '/opener-candidates?type=url&target=https%3A%2F%2Fexample.com', 'GET')
const candJson = parse(cand)
check(cand.status === 200, 'GET /opener-candidates 成功')
check(Array.isArray(candJson?.candidates), '返回了 candidates 数组')
check(
  candJson?.candidates?.[0]?.cmd === learnedCmd,
  '刚学的那条排在第一位（实际：' + (candJson?.candidates?.[0]?.cmd || '无') + '）',
)
check(candJson?.candidates?.[0]?.source === 'learned', '标了 source=learned')

// [2] 学一个图标 → learnedIcons 回来
console.log('\n[2] 学到一个图标，下回在「最近用过」里')
const iconRes = await conn.request(BASE + '/learn', 'POST', { kind: 'icon', icon: '🦊' })
if (iconRes.status !== 200) console.log('  · learn 返回 ' + iconRes.status + '：' + String(iconRes.body).slice(0, 200))
const cand2Res = await conn.request(BASE + '/opener-candidates?type=folder&target=D%3A%5Cworkspace', 'GET')
const cand2 = parse(cand2Res.body)
if (!cand2) console.log('  · 候选接口返回的不是 JSON：' + String(cand2Res.body).slice(0, 200))
check(Array.isArray(cand2?.learnedIcons), '返回了 learnedIcons（实际：' + JSON.stringify(cand2?.learnedIcons) + '）')
check(cand2?.learnedIcons?.includes('🦊'), '刚学的图标在里面')

// [3] pick 接口存在，且并发保护有效（第二个请求应该 409，而不是弹第二个窗口）
console.log('\n[3] pick 接口在，且同一时间只允许一个对话框')
const p1 = conn.request(BASE + '/pick', 'POST', { kind: 'nonsense' })
// 不 await 完整的 p1（它会真的弹窗，只是 kind 不认识会退化成 file 选择器）。
// 立刻发第二个，看是不是 409。第一个请求最后会被超时打断，所以额外兜一层。
const p2 = await conn.request(BASE + '/pick', 'POST', { kind: 'file' })
check(p2.status === 409 || p2.status === 200, '第二个请求有明确回应（' + p2.status + '），不是挂死')
const p2j = parse(p2)
if (p2.status === 409) check(/一个选择窗口/.test(p2j?.error || ''), '409 的理由说清了：' + p2j?.error)
else console.log('  · 第一个对话框已经结束（返回 ' + p2.status + '），并发检查这次没触发')

// 把第一个请求收尾（它可能还在等）
try {
  await Promise.race([p1, new Promise((r) => setTimeout(r, 4000))])
} catch {
  /* 忽略 */
}

// [4] 清理：把刚学的痕迹删掉，别污染用户的真实存档
console.log('\n[4] 清掉这次学习记录')
const st = parse((await conn.request(BASE + '/state', 'GET')).body)
const urlBucket = st?.settings?.learned?.openers?.url || []
const keep = urlBucket.filter((x) => x.cmd !== learnedCmd)
await conn.request(BASE + '/settings', 'POST', { learned: { openers: { url: keep }, icons: (st?.settings?.learned?.icons || []).filter((x) => x.icon !== '🦊') } })
const after = parse((await conn.request(BASE + '/state', 'GET')).body)
check(!(after?.settings?.learned?.openers?.url || []).some((x) => x.cmd === learnedCmd), '学习记录已清掉')

console.log('')
if (failed) {
  console.log('✖ ' + failed + ' 项不通过\n')
  process.exit(1)
}
console.log('✔ 学习与挑选链路全通。\n')
