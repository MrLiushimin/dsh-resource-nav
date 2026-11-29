// 官方合规校验器（STANDARD §8.1）的本地包装。
//
// 为什么需要这一层：`scripts/verify-plugin.mjs` 是官方包 `dsh-plugin-standard`
// 原样拷进来的校验器，它有一条**已证伪的固定 FAIL**：
//
//   FAIL [2.1.2] exports 指向不存在的文件: ./locale/*.json -> ./locale/*.json
//
// 它的 `exists()` 直接 `fs.access` 一个路径，**不展开 glob**，而 `./locale/*.json`
// 是 DSH 规范要求的通配导出（插件中心按 locale 名单去取名字与图标），它本来就
// 不是一条真实路径。证据不是「我们这么认为」，而是**拿同一个校验器跑官方包**：
//
//   dsh-context         → 1 FAIL / 3 WARN / 1 INFO，FAIL 就是这条
//   dsh-better-sidebar  → 1 FAIL / 2 WARN / 0 INFO，FAIL 就是这条（外加它的 ./src/*）
//
// 所以直接把校验器当门禁，`npm run verify` 会永久红。而一条永久红的门禁与
// 不存在等价 —— 跑两次之后所有人都会忽略它，真出问题时也看不出区别。
//
// 这一层的职责因此只有两条：
//   1. 跑官方校验器，把**唯一那条已知误报**摘掉，并**在输出里说清摘了什么、为什么**；
//   2. 其余任何 FAIL 一律照原样判红（不做任何通配、白名单之外的东西）。
//
// 关键约束：豁免必须**自己会失效**。如果校验器哪天修好了 glob 展开，
// 我们这条豁免就再也不匹配任何东西 → `exclusions` 为空 → 脚本仍然正确；
// 而如果 `locale/` 目录里一个 json 都没有（通配确实指向不存在的文件），
// 豁免立刻作废、照原样判红。这两条都由 `--selfcheck` 与
// `scripts/verify-standard-test.mjs` 守着。
//
// 用法：
//   node scripts/verify-standard.mjs            # 当前仓库
//   node scripts/verify-standard.mjs <目录>      # 指定目录
//   node scripts/verify-standard.mjs --selfcheck # 只跑豁免自检，不跑校验器

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

/**
 * 已知误报清单。**只允许一条**，而且每条都必须能回答两个问题：
 * 「凭什么说它是误报」（官方包也报）与「它什么时候不再成立」（locale 里没文件）。
 */
export const KNOWN_NOISE = [
  {
    clause: '2.1.2',
    /** 校验器原文，做前缀比较（它会把多条坏路径用 `; ` 拼在一起）。 */
    prefix: 'exports 指向不存在的文件: ./locale/*.json -> ./locale/*.json',
    why:
      '校验器不展开 glob（exists() 直连 fs.access），而 ./locale/*.json 是规范要求的通配导出。' +
      '拿同一个校验器跑 dsh-context / dsh-better-sidebar 也报同一条。',
    /** 豁免的有效条件：这个通配**确实**能匹配到真实文件，否则豁免就是掩护真错。 */
    stillValid(dir) {
      try {
        const files = fs.readdirSync(path.join(dir, 'locale'))
        return files.some((f) => f.endsWith('.json'))
      } catch {
        return false
      }
    },
  },
]

/**
 * 这条 FAIL 是不是**纯粹**那一条已知误报。
 *
 * 校验器会把多条坏路径用 `; ` 拼进同一条消息里：
 *   `exports 指向不存在的文件: ./locale/*.json -> ./locale/*.json; ./icon -> ./icon`
 * 如果只判 `indexOf(prefix) === 0`，上面这条会整条被放过 ——
 * 而它里面明明有一个**真的**坏路径（`./icon`）。所以必须逐段确认：
 * 拆开之后每一段都是那条误报，才允许摘。
 */
function isPureNoise(message, noise) {
  if (typeof message !== 'string') return false
  const segments = message.split('; ')
  if (!segments.length) return false
  return segments.every((s) => s === noise.prefix)
}

/**
 * 把校验器的 findings 分成「要判红的」「已知误报」「其余提示」。
 *
 * 纯函数（不读盘、不打印）：这样测试可以直接喂构造数据，
 * 不用为了验一个分类规则去造一个坏包。
 *
 * @param {Array<{level:string, clause:string, message:string}>} results
 * @param {string} dir 被检查的目录（用来判豁免是否仍然有效）
 * @returns {{fails:string[], warns:string[], infos:string[], excluded:Array<{line:string, why:string}>}}
 */
export function splitFindings(results, dir) {
  const fails = []
  const warns = []
  const infos = []
  const excluded = []
  const list = Array.isArray(results) ? results : []

  for (const r of list) {
    const level = r && r.level
    const clause = r && r.clause
    const message = r && typeof r.message === 'string' ? r.message : ''
    const line = '[' + clause + '] ' + message
    const hit = KNOWN_NOISE.find((n) => n.clause === clause && isPureNoise(message, n))

    if (level === 'FAIL') {
      // 命中已知误报，还要再确认豁免仍然成立（locale 里真有 json）。
      if (hit && hit.stillValid(dir)) {
        excluded.push({ line, why: hit.why })
        continue
      }
      fails.push(line)
    } else if (level === 'WARN') {
      warns.push(line)
    } else if (level === 'INFO') {
      infos.push(line)
    }
  }
  return { fails, warns, infos, excluded }
}

/** 跑官方校验器，返回它的 findings。校验器自己 exit 1 不算错（那正是 FAIL）。 */
function runChecker(dir) {
  const checker = path.join(HERE, 'verify-plugin.mjs')
  let out = ''
  try {
    out = execFileSync(process.execPath, [checker, dir, '--json'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 120000,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (err) {
    // exit 1 = 有 FAIL，正常路径；stdout 仍然是合法 JSON。
    // 只有拿不到 JSON 才是真异常（校验器崩了 / 目录不对）。
    out = (err && err.stdout) || ''
    if (out.indexOf('{') < 0) {
      const msg = (err && (err.stderr || err.message)) || '校验器没有输出'
      throw new Error('官方校验器没有返回 JSON：' + String(msg).slice(0, 400))
    }
  }
  const at = out.indexOf('{')
  return JSON.parse(out.slice(at))
}

function main() {
  const argv = process.argv.slice(2)
  const selfcheck = argv.includes('--selfcheck')
  const dirArg = argv.find((a) => !a.startsWith('--'))
  const dir = dirArg ? path.resolve(dirArg) : ROOT

  if (selfcheck) {
    const parts = KNOWN_NOISE.map((n) => n.clause + ' → ' + (n.stillValid(dir) ? '仍然有效' : '**已失效**'))
    console.log('豁免自检：' + parts.join('；'))
    const okAll = KNOWN_NOISE.every((n) => n.stillValid(dir))
    if (!okAll) {
      console.log('通过 0，失败 1')
      console.log('已知误报的豁免条件不再成立 —— 请先确认 locale 里是否真的没有 json')
      process.exit(1)
    }
    console.log('通过 ' + KNOWN_NOISE.length + '，失败 0')
    return
  }

  let report
  try {
    report = runChecker(dir)
  } catch (err) {
    console.log('✗ ' + (err && err.message ? err.message : String(err)))
    console.log('\n通过 0，失败 1')
    process.exit(1)
  }

  const { fails, warns, infos, excluded } = splitFindings(report.results, dir)

  for (const f of fails) console.log('✗ ' + f)
  for (const w of warns) console.log('· ' + w)
  for (const i of infos) console.log('· ' + i)

  // 摘掉的东西必须打印出来。否则下一次有人看日志只会看到「全绿」，
  // 不知道有一条被我们主动忽略 —— 那正是「永久红的门禁」的反面版本。
  for (const e of excluded) {
    console.log('· 已摘掉已知误报 ' + e.line + '（' + e.why + '）')
  }

  console.log('\n官方校验器：' + report.package + '@' + report.version + '  ' + dir)
  console.log('通过 ' + (report.results.length - fails.length - excluded.length - warns.length - infos.length) +
    '，失败 ' + fails.length)
  if (fails.length > 0) process.exit(1)
  console.log('STANDARD VERIFY OK（摘掉已知误报 ' + excluded.length + ' 条' +
    (warns.length ? '，另有 ' + warns.length + ' 条 WARN 供参考' : '') + '）')
}

// 只在被直接执行时跑 main；被 import 时只导出纯函数（测试用）。
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main()
}
