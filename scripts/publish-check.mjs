#!/usr/bin/env node
/**
 * 发布后自检：确认「真能装上」，而不是只看 `npm publish` 打印了一行 `+ name@version`。
 *
 * 为什么需要它：新包名第一次发布后，registry 上可能只有一个 `0.0.0-stage` 占位，
 * 或者版本登记了但 dist.tarball 还返回 404。这两种情况下 `npm publish` 都打印成功，
 * 而用户 `dsh plugin add` 会失败。判据是产物，不是提示。
 *
 * 用法：
 *   node scripts/publish-check.mjs              # 查 npm 上的 dsh-resource-nav
 *   node scripts/publish-check.mjs --registry https://registry.npmjs.org
 *   node scripts/publish-check.mjs --wait 600000   # 索引没追上时最多等 10 分钟再判
 *
 * 退出码 0 = 可以对外说「装了能用」；非 0 = 还不能。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

const argv = process.argv.slice(2)
const regIndex = argv.indexOf('--registry')
const registry = regIndex >= 0 ? argv[regIndex + 1] : 'https://registry.npmjs.org'
const name = pkg.name
const version = pkg.version

const problems = []
const notes = []

function say(ok, text) {
  console.log(`${ok ? '✔' : '✘'} ${text}`)
}

async function json(url, timeoutMs = 15000) {
  // fetch 在 DNS/连接层失败时是 throw 而不是返回非 ok，所以必须在这里兜住：
  // 一个可选的信息源（尤其是镜像）连不通，不该让整条自检崩掉。
  try {
    const res = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) return { error: `HTTP ${res.status}` }
    return await res.json()
  } catch (e) {
    const cause = e?.cause?.code || e?.cause?.message || e?.name || 'unknown'
    return { error: `${e?.message || 'fetch failed'} (${cause})` }
  }
}

// 刚发完的那几十秒里 registry 索引还没追上：`npm publish` 已经打印了 `+ name@version`，
// 但 GET 到的文档里 latest 仍是上一版、versions 里也还查不到新版。这是正常延迟，不是失败。
// 所以「还没看到这一版」要等它出现，而不是当场判红 —— 判红的后果是 CI 绿不回来，
// 而真正的失败（版本号被占、权限不够）在 publish 那一步就已经报了。
//
// 等待上限实测要放宽到分钟级，不是「几十秒」：2026-12-10 发 1.0.2 时，publish 那一步
// 04:27:29Z 就以退出码 0 结束，registry 却到 04:33:37Z 才登记 —— 中间隔了 6 分钟。
// 当时 --wait 只给了 180000，于是「已经发出去」被报成了红。
// 反过来也别把上限设成无限：等多久都等不到，说明确实没发出去，早一点红比永远挂着好。
const DEFAULT_WAIT_MS = 600000

const WAIT_MS = (() => {
  const i = argv.indexOf('--wait')
  if (i < 0) return 0
  const v = Number(argv[i + 1])
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_WAIT_MS
})()

function versionLanded(doc) {
  if (doc.error) return false
  return doc['dist-tags']?.latest === version && Boolean(doc.versions?.[version])
}

console.log(`检查 ${name}@${version} 于 ${registry}`)

// 本机到 registry 的连接会偶发超时（同一秒内重试就通），一次失败不代表没发布，
// 所以重试三次；但 404 不重试 —— 那是明确的「还没有这个包」。
async function jsonRetry(url, tries = 3) {
  let last
  for (let i = 0; i < tries; i++) {
    last = await json(url)
    if (!last.error || last.error.startsWith('HTTP ')) return last
    await new Promise((r) => setTimeout(r, 800 * (i + 1)))
  }
  return last
}

const pkgUrl = `${registry.replace(/\/$/, '')}/${encodeURIComponent(name)}`
let doc = await jsonRetry(pkgUrl)
if (WAIT_MS > 0 && !versionLanded(doc)) {
  const deadline = Date.now() + WAIT_MS
  let round = 0
  while (Date.now() < deadline && !versionLanded(doc)) {
    round++
    const left = Math.max(0, Math.round((deadline - Date.now()) / 1000))
    console.log(`… 索引还没追上（第 ${round} 次，最多再等 ${left}s）`)
    await new Promise((r) => setTimeout(r, Math.min(15000, Math.max(1000, deadline - Date.now()))))
    doc = await jsonRetry(pkgUrl)
  }
}

if (doc.error === 'HTTP 404') {
  say(false, `registry 上没有 ${name} —— 还没发布过`)
  problems.push('先 npm publish —— 这个包还没发到 npm')
} else if (doc.error) {
  say(false, `读不到包：${doc.error}`)
  problems.push('连不上 registry 或包不可读，先确认网络再重试')
} else {
  const latest = doc['dist-tags']?.latest
  say(latest === version, `dist-tags.latest = ${latest ?? '(无)'}，期望 ${version}`)
  if (latest !== version) {
    problems.push(
      latest === '0.0.0-stage'
        ? '第一次发布只留下了 0.0.0-stage 占位包 —— 把同一版本再 `npm publish` 一次'
        : `latest 不是 ${version}，先 ` + '`npm publish`',
    )
  }
  const entry = doc.versions?.[version]
  if (!entry) {
    say(false, `版本 ${version} 没有登记在 versions 里`)
    problems.push(`registry 上找不到 ${version}`)
  } else {
    say(true, `${version} 已登记，tarball = ${entry.dist?.tarball ?? '(无)'}`)
    if (entry.repository?.url && !/MrLiushimin\/dsh-resource-nav/.test(entry.repository.url)) {
      notes.push(`repository 字段不是本仓库：${entry.repository.url} —— 市场靠它对上号`)
    }
    const tarball = entry.dist?.tarball
    if (tarball) {
      try {
        const head = await fetch(tarball, { method: 'HEAD' })
        say(head.ok, `tarball 可取：HTTP ${head.status}`)
        if (!head.ok) problems.push('tarball 还取不到 —— 等几分钟再试')
      } catch (e) {
        say(false, `tarball 请求失败：${e.message}`)
        problems.push('tarball 请求失败')
      }
    }
  }
}

// 镜像通常会缓存住那个空壳占位包，国内用户默认走它，所以顺手提示一句。
const mirror = await json(`https://registry.npmmirror.com/${encodeURIComponent(name)}`)
if (!mirror.error) {
  const mlatest = mirror['dist-tags']?.latest
  if (mlatest !== version) {
    notes.push(
      `镜像 registry.npmmirror.com 的 latest 还是 ${mlatest ?? '(无)'}；` +
        `让它重新抓一次：curl -X PUT https://registry.npmmirror.com/${name}/sync`,
    )
  } else {
    say(true, `镜像 latest 已跟上（${mlatest}）`)
  }
}

if (notes.length) {
  console.log('\n提示：')
  for (const note of notes) console.log(`  · ${note}`)
}

if (problems.length) {
  console.log('\n还不能对外说「装了能用」：')
  for (const p of problems) console.log(`  · ${p}`)
  process.exit(1)
}
console.log('\n可以对外发布 / 提交收录了。')
