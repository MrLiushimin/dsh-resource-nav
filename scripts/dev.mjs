// 日常开发循环：一条命令，1~2 秒出结果。
//
//   node scripts/dev.mjs            构建（有需要时）+ 静态契约 + 全量逻辑测试
//   node scripts/dev.mjs --live     上面全部 + 真机探测（要求 DSH 正在运行且已装插件）
//   node scripts/dev.mjs --watch    改文件就重跑（只跑受影响的，见下）
//
// 为什么不做成 workbench-hub 那样：
//   那边的验收链是「191 套 / 4827 项 / 200 秒，再加 CDP 起 Electron」。
//   绝大多数改动（改一个排序函数、改一句文案、改一个路由字段）根本用不到
//   浏览器——真出问题的层次是「逻辑算错了」和「契约写错了」，这两层都能在
//   一个 node 进程里、不开端口、不开浏览器地验证完。
//
//   真机 CDP 只留一个入口（--live 只做 HTTP，真点界面留给 CDP 脚本），
//   用来抓「装上了但界面白屏」这种纯前端事故。
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const wantLive = argv.includes('--live')
const wantWatch = argv.includes('--watch')

let failedStage = ''

function run(label, file) {
  const t0 = Date.now()
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', file)], {
      cwd: ROOT,
      stdio: 'inherit',
      // 沙箱里不通过 shell 跑，避免 pwsh 把 stdout 编码搅乱
      shell: false,
    })
    return { label, ok: true, ms: Date.now() - t0 }
  } catch {
    failedStage = failedStage || label
    return { label, ok: false, ms: Date.now() - t0 }
  }
}

/**
 * dist 落后于 src 时先构建，否则跑的是旧代码。
 *
 * 两份产物都要看：
 *   · dist/client.js    ← dist/client.src.js（界面）
 *   · dist/host.js      ← src/**\/*.js        （后端，单文件产物）
 *
 * host 侧这份尤其重要：测试加载的就是 dist/host.js（和 DSH 真正加载同一份），
 * 忘了构建会让「改了代码测试还全绿」——那是最坏的一种绿。
 */
function buildIfStale() {
  const pairs = [
    { src: path.join(ROOT, 'dist/client.src.js'), dist: path.join(ROOT, 'dist/client.js'), script: 'build-client.mjs', name: 'client' },
    { src: path.join(ROOT, 'src'), dist: path.join(ROOT, 'dist/host.js'), script: 'build-host.mjs', name: 'host' },
  ]
  for (const p of pairs) {
    let newest = 0
    const scan = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name)
        if (e.isDirectory()) scan(full)
        else if (e.name.endsWith('.js')) newest = Math.max(newest, fs.statSync(full).mtimeMs)
      }
    }
    if (fs.statSync(p.src).isDirectory()) scan(p.src)
    else newest = fs.statSync(p.src).mtimeMs

    if (!fs.existsSync(p.dist) || fs.statSync(p.dist).mtimeMs < newest) {
      console.log('· dist/' + p.name + ' 落后于源码，先构建')
      run('build', p.script)
    }
  }
}

function once() {
  const t0 = Date.now()
  buildIfStale()
  const results = [run('verify', 'verify.mjs'), run('test', 'test.mjs')]
  if (wantLive) results.push(run('live', 'live-check.mjs'))

  console.log('\n─────────── 汇总 ───────────')
  for (const r of results) {
    console.log((r.ok ? '✔ ' : '✖ ') + r.label.padEnd(7) + String(r.ms).padStart(6) + ' ms')
  }
  console.log('总耗时 ' + ((Date.now() - t0) / 1000).toFixed(2) + ' s')
  if (failedStage) {
    console.log('\n先修 ' + failedStage + '。' + (failedStage === 'verify' ? '静态契约不过，装了也是白装。' : ''))
    return false
  }
  console.log('✔ 全绿')
  return true
}

if (!wantWatch) {
  process.exit(once() ? 0 : 1)
}

// --watch：只盯真正影响结果的目录。node 的 fs.watch 在 Windows 上够用。
const { watch } = await import('node:fs')
let timer = null
let running = false
let dirty = false

function schedule() {
  if (running) { dirty = true; return }
  if (timer) clearTimeout(timer)
  // 攒 120ms：编辑器保存一次常触发多个事件
  timer = setTimeout(() => {
    running = true
    console.clear()
    console.log('· 检测到改动，重跑…\n')
    once()
    running = false
    if (dirty) { dirty = false; schedule() }
  }, 120)
}

for (const dir of ['src', 'test', 'scripts', path.join('dist', 'client.src.js')]) {
  const abs = path.join(ROOT, dir)
  if (!fs.existsSync(abs)) continue
  try {
    watch(abs, { recursive: fs.statSync(abs).isDirectory() }, schedule)
  } catch {
    /* 某些目录不支持 recursive，忽略 */
  }
}

console.clear()
once()
console.log('\n监听中…（Ctrl+C 退出）')
