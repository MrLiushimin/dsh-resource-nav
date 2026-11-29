// 官方合规校验器这条门禁本身对不对（STANDARD §8.1）。
//
// 背景：`scripts/verify-plugin.mjs` 是官方包 `dsh-plugin-standard` 原样拷进来的
// 校验器，它对 `./locale/*.json` 这种通配导出**固定报一条 FAIL**（它的 exists()
// 直接 fs.access 一个路径，不展开 glob）。
//
// 证据不是「我们觉得」：拿同一个校验器跑 `dsh-context` 会报同一条 ——
// 同一个规范、同一个校验器、官方包也过不了，那就是校验器的局限。
//
// 但「摘掉一条 FAIL」是这整件事里最危险的一步：前缀写宽一点，整条门禁就
// 变成永远绿，而「永远绿」和「没有门禁」等价。所以这套测试的重心不是
// 「能摘掉」，而是**只摘这一条、且它会自己失效**：
//
//   · 同一条误报，locale 里没有 json → 必须重新判红
//   · 同一条消息里混进别的坏路径 → 必须判红（不做子串豁免）
//   · 任何别的 FAIL → 必须判红
//   · 已知误报清单只准有一条 → 加第二条就红
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { splitFindings, KNOWN_NOISE } from '../scripts/verify-standard.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const SCRIPTS = path.join(ROOT, 'scripts')

/** 造一个只有 locale 目录（内容可控）的临时目录，用来判「豁免是否仍然成立」。 */
function tmpWithLocale(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-verifystd-'))
  fs.mkdirSync(path.join(dir, 'locale'), { recursive: true })
  for (const f of files) fs.writeFileSync(path.join(dir, 'locale', f), '{}', 'utf8')
  return dir
}

const LOCALE_FAIL = {
  level: 'FAIL',
  clause: '2.1.2',
  message: 'exports 指向不存在的文件: ./locale/*.json -> ./locale/*.json',
}

test('locale 里有 json 时，那一条已知误报被摘掉并带理由', () => {
  const dir = tmpWithLocale(['zh.json', 'en.json'])
  try {
    const r = splitFindings([LOCALE_FAIL], dir)
    assert.equal(r.fails.length, 0)
    assert.equal(r.excluded.length, 1)
    // 摘掉的东西必须能被日志说出来，否则读者只看到「全绿」。
    assert.ok(String(r.excluded[0].why).includes('glob'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('★ 豁免会自己失效：locale 里没有 json 时同一条 FAIL 重新判红', () => {
  // 这是整套测试里最重要的一条。如果豁免是「按字符串永久放过」，
  // 那么真的把 locale 目录清空（通配确实指向不存在的文件）也照样绿。
  const dir = tmpWithLocale([])
  try {
    const r = splitFindings([LOCALE_FAIL], dir)
    assert.equal(r.fails.length, 1)
    assert.equal(r.excluded.length, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('别的 FAIL 一条都不许放过', () => {
  const dir = tmpWithLocale(['zh.json'])
  try {
    const others = [
      { level: 'FAIL', clause: '2.1.2', message: 'exports 指向不存在的文件: ./icon -> ./icon' },
      { level: 'FAIL', clause: '2.1.2', message: 'main 指向不存在的文件: dist/host.js' },
      { level: 'FAIL', clause: '2.1.3', message: '声明了 dsh.client 但 exports 缺少 "./client"' },
      { level: 'FAIL', clause: '2.1.7', message: 'client wrapper id 与包名不一致' },
      { level: 'FAIL', clause: '6.1', message: 'scripts 覆盖 typecheck/build/test/verify/pack' },
    ]
    for (const f of others) {
      assert.equal(splitFindings([f], dir).fails.length, 1, f.clause + ' ' + f.message)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('★ 同一条消息里混进别的坏路径 → 整条判红（不做子串豁免）', () => {
  // 校验器会把多条坏路径用 '; ' 拼进同一条消息。
  // 只判「以误报开头」的话，`./locale/*.json ...; ./icon -> ./icon` 会整条被放过，
  // 而它里面明明有一个真的坏路径。
  const dir = tmpWithLocale(['zh.json'])
  try {
    const mixed = {
      level: 'FAIL',
      clause: '2.1.2',
      message: 'exports 指向不存在的文件: ./locale/*.json -> ./locale/*.json; ./icon -> ./icon',
    }
    assert.equal(splitFindings([mixed], dir).fails.length, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('WARN / INFO 不参与判红，但要单列出来', () => {
  const dir = tmpWithLocale(['zh.json'])
  try {
    const r = splitFindings(
      [
        { level: 'WARN', clause: '2.1.7', message: '源码导出 name 与 patch insert id 不一致' },
        { level: 'INFO', clause: '2.1.7', message: '源码导出 name 为短名' },
        { level: 'PASS', clause: '2.1.1', message: 'type: module' },
      ],
      dir,
    )
    assert.equal(r.fails.length, 0)
    assert.equal(r.warns.length, 1)
    assert.equal(r.infos.length, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('★ 已知误报清单只准有一条，且每条都说得出「什么时候不再成立」', () => {
  assert.equal(KNOWN_NOISE.length, 1, '加第二条豁免就要先想清楚它凭什么成立')
  assert.equal(KNOWN_NOISE[0].clause, '2.1.2')
  assert.ok(KNOWN_NOISE[0].prefix.includes('./locale/*.json'))
  for (const n of KNOWN_NOISE) {
    assert.equal(typeof n.stillValid, 'function', '缺 stillValid 的豁免等于永久放过')
    assert.ok(typeof n.why === 'string' && n.why.length > 20, '缺理由（不是占位字符串）')
  }
})

test('退化输入不抛', () => {
  const dir = tmpWithLocale(['zh.json'])
  try {
    assert.equal(splitFindings(undefined, dir).fails.length, 0)
    assert.equal(splitFindings(null, dir).fails.length, 0)
    assert.equal(splitFindings([], dir).fails.length, 0)
    // 缺 message 的 FAIL 仍然算红 —— 否则「校验器改了输出格式」会静默变成绿。
    assert.equal(splitFindings([{ level: 'FAIL' }], dir).fails.length, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('真跑：本仓库 exit 0，并且把「摘掉了什么」打印出来', () => {
  let out = ''
  let code = 0
  try {
    out = execFileSync(process.execPath, [path.join(SCRIPTS, 'verify-standard.mjs')], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 180000,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (err) {
    code = (err && err.status) || 1
    out = (err && err.stdout) || ''
  }
  assert.equal(code, 0, out.slice(-300))
  assert.ok(out.includes('STANDARD VERIFY OK'))
  assert.ok(out.includes('失败 0'))
  assert.ok(out.includes('已摘掉已知误报'), '摘掉的那条必须写进日志')
})

test('--selfcheck 报告豁免仍然有效', () => {
  const out = execFileSync(process.execPath, [path.join(SCRIPTS, 'verify-standard.mjs'), '--selfcheck'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  assert.ok(out.includes('仍然有效'))
})

test('接线：package.json 的 verify 真跑这条门禁，且没有顶掉原来的静态契约检查', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const cmd = (pkg.scripts && pkg.scripts.verify) || ''
  assert.ok(cmd.includes('verify-standard.mjs'), cmd)
  // 反向：verify.mjs（本仓库自己的 236 项静态契约）不能被顶掉。
  assert.ok(cmd.includes('verify.mjs'), 'scripts.verify 还要跑本仓库的 verify.mjs')
  assert.equal(pkg.scripts['verify:standard'], 'node scripts/verify-standard.mjs')
})
