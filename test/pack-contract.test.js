// 打包契约（STANDARD §9 红线 #11）：真 `npm pack`，然后看 tgz 里到底有什么。
//
// 为什么不能只查磁盘：磁盘上 `cordis.patch.yml` 在、`package.json` 里也写了
// `"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }` —— 但这两件事同时成立，
// 仍然可能产出一个装不上的包：`files` 白名单漏了那一行、`.npmignore` 把它排掉、
// `dist/` 没构建。红线 #11 的原话就是「Packed tgz metadata MUST be verified」。
//
// 也不查 `npm pack --dry-run` 的文字清单：那是 npm 渲染给人看的，格式随版本变，
// 而且它不会告诉你「tgz 里 package.json 的 dsh 字段是什么」。
//
// 两段判据（缺一不可）：
//   1. tgz 里真有 `package/cordis.patch.yml`，且它 insert 的 name 等于包名；
//   2. tgz 里 `package/package.json` 的 `dsh.bundle.patch` 指向的文件**也在 tgz 里**
//      —— 只查第一段的话，「声明指向 A、实际打进去 B」照样过。
//
// 在临时目录里 `npm pack <仓库目录>`，让 tgz 落在 cwd（Windows 上只能经 cmd /c
// 调 npm.cmd，而 cmd 会把 `--pack-destination "<带空格路径>"` 的引号原样交给 npm，
// 实测 npm 会去 open `"...\Temp\x"\pkg.tgz` 直接 ENOENT）。
import { execFileSync } from 'node:child_process'
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(here, '..')

function runPack(dest) {
  const cmd = 'npm pack ' + ROOT
  const argv = process.platform === 'win32' ? ['cmd.exe', ['/c', cmd]] : ['sh', ['-c', cmd]]
  return execFileSync(argv[0], argv[1], { cwd: dest, encoding: 'utf8', timeout: 240000 })
}

function listTgz(tgz) {
  const out = execFileSync('tar', ['-tzf', tgz], { encoding: 'utf8', timeout: 120000 })
  return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
}

function readTgz(tgz, entry) {
  return execFileSync('tar', ['-xzOf', tgz, entry], { encoding: 'utf8', timeout: 120000 })
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rnv-packspec-'))
let tgz = null
let entries = []
let inner = null

test('打出一个非空的 tgz', () => {
  runPack(tmp)
  const found = fs.readdirSync(tmp).filter((f) => f.endsWith('.tgz'))
  assert.strictEqual(found.length, 1, '应该只打出一个 tgz：' + JSON.stringify(found))
  tgz = path.join(tmp, found[0])
  assert.ok(fs.statSync(tgz).size > 10000, 'tgz 不是空壳（> 10 KB）')
  entries = listTgz(tgz)
  assert.ok(entries.length > 20, 'tgz 里文件数合理（> 20），实际 ' + entries.length)
  inner = JSON.parse(readTgz(tgz, 'package/package.json'))
})

test('红线 #11：dsh.bundle.patch 声明的文件真在包里', () => {
  const patchRel = inner.dsh && inner.dsh.bundle && inner.dsh.bundle.patch
  assert.strictEqual(typeof patchRel, 'string', '包内 package.json 应声明 dsh.bundle.patch')
  assert.ok(patchRel.length > 0)

  const want = 'package/' + patchRel.replace(/^\.\//, '')
  assert.ok(
    entries.includes(want),
    '声明路径指向的文件确实在 tgz 里（' + want + '）；yml 类条目有：' +
      entries.filter((e) => e.endsWith('.yml')).join(', '),
  )

  const yml = readTgz(tgz, want)
  // 判据只用「name 里出现了包名」——不写 YAML 解析器：这里要防的是
  // 「补丁文件被打进去了但内容是别的东西」，不是格式微调。
  assert.ok(yml.includes(inner.name), '补丁里 insert 的 name 应等于包名 ' + inner.name)
  assert.match(yml, /insert\s*:/, '补丁里应有 insert 段')
})

test('装机必需的东西都在 tgz 里', () => {
  const mainRel = String(inner.main || 'index.js').replace(/^\.\//, '')
  assert.ok(entries.includes('package/' + mainRel), 'main 指向的文件应在包里：' + mainRel)

  const missing = []
  for (const [key, val] of Object.entries(inner.exports || {})) {
    const rel = typeof val === 'string' ? val : (val && (val.import || val.default || val.require))
    if (!rel || rel.includes('*')) continue // 通配导出见下一个测试
    const entry = 'package/' + String(rel).replace(/^\.\//, '')
    if (!entries.includes(entry)) missing.push(key + ' -> ' + rel)
  }
  assert.deepStrictEqual(missing, [], 'exports 里所有非通配项都应在包里')

  const clientRel = String((inner.exports && inner.exports['./client']) || 'dist/client.js').replace(/^\.\//, '')
  assert.ok(
    entries.includes('package/' + clientRel),
    '客户端 bundle 应在包里：没有它，DSH 里插件列表能看见但面板打不开',
  )
  assert.ok(
    entries.some((e) => /^package\/locale\/[^/]+\.json$/.test(e)),
    'locale 至少应有一个 json（插件中心按它取名字）',
  )
  assert.ok(
    entries.some((e) => /^package\/icon\.(svg|png)$/.test(e)),
    '应有图标（插件中心按它显示）',
  )
})

test('通配导出对应的目录真在包里且非空', () => {
  const globs = Object.entries(inner.exports || {}).filter(([, val]) => {
    const rel = typeof val === 'string' ? val : (val && (val.import || val.default || val.require))
    return rel && String(rel).includes('*')
  })
  assert.ok(globs.length > 0, '本仓库应有通配导出（./locale/*.json）')
  for (const [key, val] of globs) {
    const rel = typeof val === 'string' ? val : (val.import || val.default || val.require)
    const dir = 'package/' + String(rel).replace(/^\.\//, '').replace(/\/\*.*$/, '') + '/'
    const inside = entries.filter((e) => e.startsWith(dir) && !e.endsWith('/'))
    assert.ok(inside.length > 0, '通配导出 ' + key + ' 对应目录应非空：' + dir)
  }
})

test('不该进包的东西一个都没进', () => {
  // 每一条都有具体代价，不是洁癖：
  //   node_modules / .venv —— 体积爆炸且平台绑定
  //   scripts / test      —— 用户装插件不需要，且脚本里可能有本机路径
  //   .testcache / .git   —— 缓存与历史
  const banned = [
    ['package/node_modules/', 'node_modules'],
    ['package/.venv/', '.venv'],
    ['package/scripts/', 'scripts'],
    ['package/test/', 'test'],
    ['package/dist-web/', 'dist-web'],
    ['package/.testcache/', '.testcache'],
    ['package/.git/', '.git'],
  ]
  for (const [prefix, label] of banned) {
    const hit = entries.filter((e) => e.startsWith(prefix))
    assert.deepStrictEqual(hit, [], '包里不该有 ' + label)
  }
  const tmpFiles = entries.filter((e) => e.includes('.tmp-'))
  assert.deepStrictEqual(tmpFiles, [], '包里不该有临时写盘文件（.tmp-*）')
})

test('产物与仓库里的那一份一致（不是旧构建）', () => {
  // 防「忘了 rebuild 就打包」：仓库里 dist/client.js 是新的、包里还是上次的。
  for (const rel of ['dist/client.js', 'dist/host.js']) {
    if (!fs.existsSync(path.join(ROOT, rel))) continue
    const onDisk = fs.readFileSync(path.join(ROOT, rel))
    const inPack = execFileSync('tar', ['-xzOf', tgz, 'package/' + rel], {
      timeout: 120000,
      maxBuffer: 64 * 1024 * 1024,
    })
    assert.ok(
      onDisk.length === inPack.length && onDisk.equals(inPack),
      '包里的 ' + rel + ' 应与仓库里的逐字节相同（' + onDisk.length + ' vs ' + inPack.length + '）',
    )
  }
})

test('清场', () => {
  fs.rmSync(tmp, { recursive: true, force: true })
  assert.ok(!fs.existsSync(tmp))
})
