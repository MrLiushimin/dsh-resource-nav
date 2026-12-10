#!/usr/bin/env node
/**
 * 一条命令发到 npm，并把「发不出去」的常见原因翻译成人话。
 *
 * 为什么需要它：`npm publish` 失败的报错只说「需要 2FA 或绕过 2FA 的 granular token」，
 * 不说「你该去哪里点哪个按钮」；而且本机 `~/.npmrc` 的默认 registry 是镜像，
 * 不带 `--registry` 时会把「发布」也指向镜像并给出更莫名其妙的错误。
 * 这里把 registry、token、打包预检三件事一次固定下来。
 *
 * 用法：
 *   $env:NPM_TOKEN = "npm_xxx"      # 勾了 Bypass 2FA 的 granular token
 *   node scripts/publish.mjs
 *   node scripts/publish.mjs --dry-run    # 只打包不发布
 *
 * token 只经环境变量传入，写进临时 userconfig 后立刻删除，不落仓库、不改 ~/.npmrc。
 * 退出码 0 = 发布成功且 registry 已可读；2 = 用法问题；1 = 发布失败。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REGISTRY = 'https://registry.npmjs.org'
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const argv = process.argv.slice(2)
const dryRun = argv.includes('--dry-run')

function say(ok, text) {
  console.log(`${ok ? '✔' : '✘'} ${text}`)
}

function die(text, code = 1) {
  console.log(`\n✘ ${text}`)
  process.exit(code)
}

// 市场收录与 `dsh plugin add` 都依赖这几项；发布出去的版本不可撤回，所以先验再发。
const REQUIRED_FILES = ['package.json', 'README.md', 'icon.svg', 'docs/DETAIL.md', 'locale/en.json']
const REQUIRED_MANIFEST = ['name', 'version', 'license', 'repository']

// 调 npm 的方式有个 Windows 坑：`npm` 只有 `npm.cmd`/`npm.ps1` 两个 shim，
// spawn 直接跑 `npm.cmd` 会 EINVAL（Node 20+ 对 .cmd 的安全限制），
// 跑 `npm.ps1` 又不是可执行文件。稳定做法是找到 npm-cli.js 用当前 node 去跑。
// 找不到就退回 `npm.cmd`，至少还能给出真实报错。
function resolveNpmCli() {
  const nodeDir = path.dirname(process.execPath)
  const guess = path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js')
  if (fs.existsSync(guess)) return { cmd: process.execPath, base: [guess] }
  return { cmd: process.platform === 'win32' ? 'npm.cmd' : 'npm', base: [] }
}

const NPM = resolveNpmCli()

function runNpm(args, opts = {}) {
  return spawnSync(NPM.cmd, [...NPM.base, ...args], { cwd: ROOT, ...opts })
}

function preflightPack() {
  const res = runNpm(['pack', '--dry-run', '--json'], { encoding: 'utf8' })
  if (res.status !== 0) {
    console.log(res.stdout || '')
    console.log(res.stderr || '')
    die('`npm pack --dry-run` 失败，先修打包再发')
  }
  let info
  try {
    // npm 9 回数组，npm 11+ 回「包名 → 报告」的对象；两种都要认。
    const parsed = JSON.parse(res.stdout)
    info = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0]
  } catch {
    die('读不懂 npm pack 的输出，先手动跑一次看看')
  }
  const files = new Set((info.files || []).map((f) => f.path.replace(/\\/g, '/')))
  const missing = REQUIRED_FILES.filter((f) => !files.has(f))
  say(missing.length === 0, `包内文件 ${files.size} 个${missing.length ? `，缺：${missing.join(' / ')}` : ''}`)
  if (missing.length) die('包里缺关键文件，市场会拒绝收录或装了不能用')
  const lacked = REQUIRED_MANIFEST.filter((k) => !pkg[k] || (k === 'repository' && !pkg[k].url))
  if (lacked.length) die(`package.json 缺字段：${lacked.join(', ')}`)
  console.log(`  ${info.name}@${info.version} · ${(info.size / 1024).toFixed(1)} kB`)
}

const token = (process.env.NPM_TOKEN || '').trim()
if (!token) {
  console.log(
    [
      '需要一个勾了 Bypass two-factor authentication 的 granular token：',
      '',
      '  1. 打开 https://www.npmjs.com/settings/~/tokens',
      '  2. Generate New Token → Granular Access Token',
      '  3. 勾上 Bypass two-factor authentication   ← 关键，默认不勾',
      '  4. Permissions 选 Read and write (publish and stage)',
      '  5. Packages 选 All packages（或只勾 dsh-resource-nav）',
      '  6. 复制 token（只显示一次），然后：',
      '',
      '     $env:NPM_TOKEN = "npm_粘贴到这里"',
      '     node scripts/publish.mjs',
      '',
      `当前账号 2FA 是关的，所以没有验证码可输 —— 只能靠这个 token 的豁免。`,
    ].join('\n'),
  )
  process.exit(2)
}
if (!token.startsWith('npm_')) {
  die('这不是 granular token（npm_ 开头）。经典 token 已被 npm 停用，请在 tokens 页面新建一个。', 2)
}

console.log(`发布 ${pkg.name}@${pkg.version} 到 ${REGISTRY}${dryRun ? '（dry-run）' : ''}\n`)

preflightPack()

// 包名 / 版本被占是「发布前」就必须知道的事；发出去就没法回收版本号了。
const base = `${REGISTRY}/${encodeURIComponent(pkg.name)}`
try {
  const res = await fetch(base, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  })
  if (res.ok) {
    const doc = await res.json()
    if (doc.versions?.[pkg.version]) {
      die(`npm 上已经有 ${pkg.name}@${pkg.version} 了。改 package.json 的 version 再发（版本号不可复用）。`)
    }
    say(true, `包名已存在，${pkg.version} 是新版本`)
  } else if (res.status === 404) {
    say(true, `包名 ${pkg.name} 还没被占用`)
  }
} catch (e) {
  // 连不上不该阻断发布，只是失去这层预检。
  console.log(`· 跳过版本冲突预检（读 registry 失败：${e?.message || e}）`)
}

// token 有效性先单独验一次：这样 401 会在这里报，而不是在传了 700 kB 之后。
let whoami = ''
try {
  const res = await fetch(`${REGISTRY}/-/whoami`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15000),
  })
  if (res.ok) whoami = (await res.json())?.username || ''
} catch {
  /* 下面统一判断 */
}
if (!whoami) die('这个 token 不被 npm 接受（401）—— 可能已删除或复制不全，重新生成一个。')
say(true, `token 有效，账号 ${whoami}`)

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'npmrc-'))
const userconfig = path.join(tmp, 'npmrc')
try {
  fs.writeFileSync(userconfig, `//registry.npmjs.org/:_authToken=${token}\n`, { mode: 0o600 })
  // --userconfig 用临时文件：绕开 ~/.npmrc 里指向镜像的 registry，也不把 token 写进磁盘。
  // --registry 显式再给一次，防止全局配置里的镜像把发布请求接走。
  const args = ['publish', '--registry', REGISTRY, '--userconfig', userconfig, '--access', 'public']
  if (dryRun) args.push('--dry-run')
  const res = runNpm(args, { stdio: 'inherit' })
  if (res.status !== 0) {
    console.log(
      [
        '',
        '发布失败。对照错误码：',
        '  E403 … two-factor authentication or granular access token with bypass 2fa',
        '      → token 没勾 Bypass two-factor authentication，去 tokens 页面重建一个。',
        '  E402 … payment required / private',
        '      → package.json 里 publishConfig.access 要是 "public"。',
        '  E409 / EOTP',
        '      → 版本号已被占用，改 version。',
        '  ENEEDAUTH',
        '      → NPM_TOKEN 没传进来（PowerShell 里是 $env:NPM_TOKEN）。',
      ].join('\n'),
    )
    process.exit(1)
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}

if (dryRun) {
  console.log('\ndry-run 结束，没有真的发布。')
  process.exit(0)
}

// npm 打印 `+ name@version` 不等于别人能装上（曾出现过只留 0.0.0-stage 占位的情况）。
// 用产物验证，不用提示验证。
console.log('')
const check = spawnSync(
  process.execPath,
  [path.join(ROOT, 'scripts', 'publish-check.mjs'), '--wait', '180000'],
  { cwd: ROOT, stdio: 'inherit' },
)
process.exit(check.status === 0 ? 0 : 1)
