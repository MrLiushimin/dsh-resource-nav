// 真机窗口冒烟：命令类型点下去，屏幕上到底有没有一个可见窗口。
//
// 为什么单独立一个脚本、而不是并进 smoke-ui：
//   smoke-ui 是在无头环境里读 DOM 的，它**看不见窗口**。而用户报的那个
//   「命令点了没反应」，恰恰是「进程起来了、命令也执行了、但窗口不可见」
//   —— 只有在真的桌面上点一次才照得出来。这条路径前后误红过两次、
//   误绿过一次，判据写在这里，别再凭感觉改（见下）。
//
// 判据两条，缺一不可：
//   A 命令真的执行了：命令里写一个唯一标记文件，跑完就有文件
//   B 窗口真的开了：点之前一条可见窗口快照、点之后一条，**新增的 hwnd**
//     就是这次点开出来的窗口
//
// ★ 为什么是快照差，而不是「按进程找窗口」（三次翻车换来的）：
//   1 控制台窗口属于 conhost.exe / WindowsTerminal.exe，**不属于**我们 spawn 的
//     cmd.exe / bash.exe。按自家 pid 问窗口永远是 0 → 假红。
//   2 `start ""` 故意传**空窗口标题**（那个空串是必需的，否则第一个带引号的
//     参数会被当成窗口标题吞掉）。按「标题非空」筛，正好把要找的窗口筛掉 → 假红。
//   3 按命令行子串找进程时，携带 needle 的探针脚本自己就命中，祖先链一路走到
//     DSH，**宿主主窗口**被当成「这次点击开的」→ 假绿。
//
// 只看 A 会漏掉「点了没反应」；只看 B 会漏掉「窗口开了但命令没跑」。
//
// 只在 Windows 上跑：枚举可见顶层窗口走的是 user32（EnumWindows + IsWindowVisible），
// 而 `cmd /c start ""` 这套「要个可见控制台」的思路本身也是 Windows 的。
// 别的平台直接跳过并说明原因 —— 跳过去不算通过，但也不该伪造一个红。
import { buildOpenPlan } from '../src/core/openplan.js'
import { launchFor, spawnOptionsFor } from '../src/host.js'
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

if (process.platform !== 'win32') {
  console.log('（跳过：这条只能在 Windows 真桌面上判，当前平台 ' + process.platform + '）')
  process.exit(0)
}

const ENUM = path.join('scripts', 'win-probe', 'enumerate.ps1')
const SETTLE_MS = 4000

function listWindows() {
  const out = execFileSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ENUM],
    { encoding: 'utf8', windowsHide: true, maxBuffer: 8 << 20 },
  )
  return out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [hwnd, pid, name, ...rest] = l.split('|')
      return { hwnd, pid: Number(pid), name, title: rest.join('|') }
    })
    .filter((w) => w.hwnd && Number.isFinite(w.pid))
}

const newWindows = (before, after) => {
  const seen = new Set(before.map((w) => w.hwnd))
  return after.filter((w) => !seen.has(w.hwnd))
}

/**
 * 收尾必须按**实际写进命令行的串**杀（脚本路径前缀 rnv-cmd-<pid>-<ts>）。
 * 拿生成脚本时用的 MARKER 去找是找不到的：命令行里根本没有它 → 杀空 →
 * 留下一串 `cmd /k`、`powershell -NoExit`、`bash -l` 孤儿，把后面几轮全污染。
 */
function killByNeedle(needle) {
  const ps =
    '$n=' + JSON.stringify(needle) + ';' +
    // taskkill 报「无法终止…子进程」会把 stderr 漏出来（子进程已先退，属正常收尾噪音），
    // 2>$null 一并吞掉，否则控制台里一堆红字盖住真正的判据
    '$ps=@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($n) });' +
    'foreach ($p in $ps) { try { taskkill /PID $p.ProcessId /T /F 2>$null | Out-Null } catch {} };' +
    '$ps.Count'
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
      encoding: 'utf8', windowsHide: true, maxBuffer: 4 << 20,
    })
    return Number(out.trim()) || 0
  } catch { return 0 }
}

/**
 * 一个候选程序「在不在」：先 existsSync，再用 accessSync(X_OK) 兜一次。
 * WindowsApps 下的 Store 应用是**重解析点别名**（wt.exe 就在这里），
 * existsSync 对它返回 false 而 accessSync 通过 —— 只按 existsSync 筛会把
 * 「Windows Terminal」这条整条筛掉，冒烟悄悄少测一条路。
 */
function present(file) {
  try { if (fs.existsSync(file)) return true } catch {}
  try { fs.accessSync(file, fs.constants.X_OK); return true } catch { return false }
}

const CASES = [
  ['默认（不指定 shell）', null],
  ['命令提示符', { label: '命令提示符', cmd: 'C:\\WINDOWS\\System32\\cmd.exe', args: [] }],
  ['Windows PowerShell', { label: 'Windows PowerShell', cmd: 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', args: [] }],
  ['Git Bash', { label: 'Git Bash', cmd: 'D:\\Program Files\\Git\\bin\\bash.exe', args: [] }],
  ['Windows Terminal', { label: 'Windows Terminal', cmd: path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'wt.exe'), args: [], terminal: true }],
].filter(([, opener]) => !opener || !opener.cmd || present(opener.cmd))

const MARKER = 'rnv-win-' + process.pid + '-' + Date.now().toString(36)
const results = []

for (const [name, opener] of CASES) {
  const outFile = path.join(os.tmpdir(), MARKER + '-' + results.length + '.txt')
  try { fs.unlinkSync(outFile) } catch {}
  const text = 'echo ' + MARKER + '-' + results.length + ' > "' + outFile + '"'

  const plan = buildOpenPlan({ platform: 'win32', type: 'cmd', target: text, opener })

  // 基线必须早于 spawn：晚一步就可能把自家窗口算成「新增」
  const before = listWindows()

  let launch = null
  let opts = null
  let spawnError = null
  try {
    launch = launchFor(plan, 'win32')
    opts = spawnOptionsFor(launch)
    execFile(launch.file, launch.args, opts, (e) => { if (e) spawnError = e.message })
  } catch (e) { spawnError = e.message }

  const scriptPath = plan._scriptPath || ''
  const needle = scriptPath ? path.basename(scriptPath).replace(/\.[^.]+$/, '') : MARKER

  // 给窗口和命令留时间：脚本落盘 + 终端拉起 shell 都要周转
  await new Promise((r) => setTimeout(r, SETTLE_MS))

  const opened = newWindows(before, listWindows())
  const wrote = fs.existsSync(outFile)
  const wroteBody = wrote ? fs.readFileSync(outFile, 'utf8').replace(/\s+/g, ' ').trim() : ''

  results.push({ name, opened, wrote, wroteBody, spawnError, needle })
  console.log(`\n--- ${name}`)
  console.log(`    plan.ok=${plan.ok} shell=${plan.file} kind=${plan.scriptKind} terminal=${plan.terminal ? plan.terminal.cmd : '-'}`)
  if (launch) console.log(`    launch=${launch.file} detached=${opts.detached} hide=${opts.windowsHide} verbatim=${!!opts.verbatim} needsConsole=${!!launch.needsConsole}`)
  if (spawnError) console.log('    spawn error: ' + spawnError)
  console.log(`    A 命令执行=${wrote ? 'YES "' + wroteBody + '"' : 'NO'}`)
  console.log(`    B 新增可见窗口=${opened.length ? opened.map((w) => `${w.name}(${w.pid}) "${w.title}"`).join(' ; ') : '★ 无'}`)

  const killed = killByNeedle(needle)
  if (killed) console.log(`    清理进程 ${killed} 个`)
  await new Promise((r) => setTimeout(r, 800))
  try { fs.unlinkSync(outFile) } catch {}
}

// 落盘的脚本也自己收：产品代码的 10 分钟 TTL 是给异步起来的 shell 留读取时间，
// 这里进程已经杀干净了，再留就只是在 %TEMP% 里攒 rnv-cmd-*（一轮 5 个）。
// 只收**本进程 pid** 的，碰不到用户正在跑的 DSH 留下的那些。
{
  const prefix = `rnv-cmd-${process.pid}-`
  let names = []
  try { names = fs.readdirSync(os.tmpdir()) } catch {}
  for (const n of names) {
    if (n.startsWith(prefix)) { try { fs.unlinkSync(path.join(os.tmpdir(), n)) } catch {} }
  }
}

console.log('\n=== 汇总 ===')
let fail = 0
for (const r of results) {
  const ok = r.wrote && r.opened.length > 0
  if (!ok) fail += 1
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${r.name}  命令=${r.wrote ? 'ok' : 'NO'} 窗口=${r.opened.length ? 'ok' : 'NO'}`)
}
console.log(fail ? `\n★ ${fail} 条不达标` : '\n★ 全部达标')
process.exitCode = fail ? 1 : 0
