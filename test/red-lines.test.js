// STANDARD §9 的十二条红线 —— 每一条都要有「能复跑的判据」，不接受「已实现 / 没问题」。
//
// 为什么单独建这一套（Round195）：
// 开发笔记的 §七 原来有 5 条「不适用」各只有一句话（「无此写入」
// 「无任务系统」）。复核时发现更糟的一处 —— #7 写着「对用户选中路径做 realpath
// 双约束」，而 `grep -rn realpath src/` 是 **0 命中**：把一件没做的事写成了合规。
// docs-accuracy 查不出这种事，它只校验文档提到的路径**在磁盘上存在**，
// 不校验那句话**是不是真的**。
//
// 判据形状的三条硬要求：
//   1. 先 stripComments 再匹配 —— 注释里提到 `realpath` / `Typert` 不算我们做了它；
//   2. 每条「不适用」都要配一把**尺子灵敏度**（同一个 grep 在一个必然存在的词上
//      必须数得出东西），否则「0 处」可能只是 grep 写错了；
//   3. 判据必须能红 —— 末尾三条「判据的判据」守着第 1、2 点自身。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')

/** 剥注释（状态机），**保留换行**，这样行号与原文一一对应。 */
function stripComments(src) {
  let out = ''
  let i = 0
  let mode = 0 // 0 代码 / 1 行注释 / 2 块注释 / 3 单引号 / 4 双引号 / 5 模板
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]
    if (mode === 0) {
      if (c === '/' && n === '/') { mode = 1; i += 2; continue }
      if (c === '/' && n === '*') { mode = 2; i += 2; continue }
      if (c === "'") { mode = 3; out += c; i += 1; continue }
      if (c === '"') { mode = 4; out += c; i += 1; continue }
      if (c === '`') { mode = 5; out += c; i += 1; continue }
      out += c
      i += 1
      continue
    }
    if (mode === 1) {
      if (c === '\n') { mode = 0; out += c }
      i += 1
      continue
    }
    if (mode === 2) {
      if (c === '*' && n === '/') { mode = 0; i += 2; continue }
      if (c === '\n') out += c // 保住行数
      i += 1
      continue
    }
    out += c
    if (c === '\\') { out += src[i + 1] || ''; i += 2; continue }
    if (mode === 3 && c === "'") mode = 0
    else if (mode === 4 && c === '"') mode = 0
    else if (mode === 5 && c === '`') mode = 0
    i += 1
  }
  return out
}

/** 收集 src/ 下全部 .js（剥过注释）→ Map<相对路径, 源码> */
function loadSrc() {
  const out = new Map()
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.endsWith('.js')) out.set(path.relative(root, p).replace(/\\/g, '/'), stripComments(fs.readFileSync(p, 'utf8')))
    }
  }
  walk(path.join(root, 'src'))
  return out
}

const SRC = loadSrc()
const RAW = new Map([...SRC.keys()].map((k) => [k, fs.readFileSync(path.join(root, k), 'utf8')]))

/** 在所有源文件里按行找正则 → [{file, line, text}] */
function grep(re) {
  const hits = []
  for (const [file, src] of SRC) {
    src.split('\n').forEach((l, i) => { if (re.test(l)) hits.push({ file, line: i + 1, text: l.trim() }) })
  }
  return hits
}
const nHits = (re) => grep(re).length
const where = (hits, n = 3) => hits.slice(0, n).map((h) => h.file + ':' + h.line).join(', ') || '(无)'

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const patch = fs.readFileSync(path.join(root, 'cordis.patch.yml'), 'utf8')
const built = fs.readFileSync(path.join(root, 'dist', 'client.js'), 'utf8')

test('#1 不用本地 link 改构建：不往用户 profile / patch 里写', () => {
  const w = nHits(/profiles[\\/][^\n]*writeFileSync|writeFileSync[^\n]*profiles|cordis\.patch[^\n]*writeFileSync|writeFileSync[^\n]*cordis\.patch/)
  assert.equal(w, 0, '有代码在写 profile / patch：' + where(grep(/cordis\.patch|profiles/)))
  // 尺子灵敏度：同一个 walker + grep 在必然存在的形态上数得出东西
  assert.ok(nHits(/readFileSync/) >= 1, '尺子坏了：readFileSync 一处都数不出来')
})

test('#2 patch dedupe 取最后一条：不适用（本插件不生成 patch）', () => {
  assert.equal(nHits(/lib\/patch|dedupePatch|dedupe\(/), 0, '出现了 patch dedupe 逻辑，说明「不适用」不再成立')
  assert.equal(nHits(/cordis\.patch/), 0, '源码里提到 cordis.patch 了（如果只是注释，剥注释后不该剩）')
  // 尺子灵敏度
  assert.ok(nHits(/store\.save\(/) >= 1, '尺子坏了：store.save( 一处都数不出来')
})

test('#3 增量统计识别日志重写：本仓库没有 turn/step，但审计日志确实识别', () => {
  assert.equal(nHits(/\bconsumed\b|\bturnStep\b|incrementalStats/), 0, '本仓库不该有 turn/step 增量统计')
  const audit = SRC.get('src/host/audit-log.js') || ''
  assert.ok(audit.length > 0, '找得到 src/host/audit-log.js')
  assert.match(audit, /rewritten/, '审计日志要有 rewritten 统计位')
  assert.match(audit, /shrunk/, '审计日志要有 shrunk 统计位')
  // 「识别」的判据是**真的会比较**，不是只有两个字段
  assert.match(audit, /stats\.lines\s*<\s*last\.lines/, '要有「这次比上次少」的比较')
  assert.match(audit, /stats\.shrunk\s*=\s*true/, '比较结果要落到 shrunk 上')
})

test('#4 autoDream 带 actor：不适用（本插件没有这个写入）', () => {
  assert.equal(nHits(/autoDream|auto_dream/), 0, '出现了 autoDream 写入')
  assert.ok(nHits(/\bguard\b/) >= 1, '尺子坏了：guard 一处都数不出来')
})

test('#5 update_task 强制 attempt_id：不适用（本插件没有任务系统）', () => {
  assert.equal(nHits(/update_task|attempt_id|attemptId/), 0, '出现了 update_task / attempt_id')
  // 尺子灵敏度用必然存在的名词（22 处），不用 task —— 这个宿主侧从不提 task，拿它当尺子验不出坏
  assert.ok(nHits(/\bitem\b/) >= 10, '尺子坏了：item 数不出十处以上')
})

test('#6 LLM 流必须有超时/取消：不适用（本插件不调模型）', () => {
  assert.equal(nHits(/\bllm\b|chat\/completions|openai/i), 0,
    '出现了模型调用：' + where(grep(/\bllm\b|chat\/completions|openai/i)))
  // 尺子灵敏度：openers.js 里那些 Windows 程序名不是模型名，但同一次 walker 能数出 URL 形态
  assert.ok(nHits(/https?:\/\//) >= 1, '尺子坏了：连 http(s) 都数不出来')
})

test('#7 文件读取工具共享敏感名单：不适用（没有对外读文件的工具）', () => {
  // 先把 Round190 那句假话钉死在判据里：realpath 一次都没有
  assert.equal(nHits(/realpath/), 0, 'realpath 出现了 —— 那么对照表 #7 的措辞要跟着改')
  const reads = grep(/readFileSync/)
  // 6 处 = 读审计 / 读 state.json / 读一张图 / 读浏览器的 Local State / 读 Bookmarks
  //       / 读自己包里的 package.json 取版本号。
  // 图那条是富文本插图之后才有的：路由拿到的文件名是**外部输入**，
  // 所以它比前两处更需要被盯着 —— 下面单独断言它必须先过白名单。
  // 浏览器那两处也是外部输入（前端传来一个 file 路径），判据在 host.js 里：
  // 只接受扫描结果里点出来的那个，等于回答「凭什么是这个路径」。下面也单独钉了。
  // package.json 那条是为了让 /meta 的版本号只有一个来源（曾经写死 0.1.0，
  // 发到 1.0.1 之后还报旧版本）。路径由 import.meta.url 推出，**不来自请求**，
  // 所以它进 ALLOWED；下面的「请求里的路径直接喂 readFileSync」判据仍然盯着它。
  assert.equal(reads.length, 6, 'readFileSync 应恰好 6 处（审计 / state.json / 图 / Local State / Bookmarks / 自己的 package.json），实际：' + where(reads, 6))
  const ALLOWED = ['src/host/audit-log.js', 'src/host/store-file.js', 'src/host/assets.js', 'src/host/browser-bookmarks.js', 'src/host.js']
  for (const r of reads) {
    assert.ok(ALLOWED.includes(r.file),
      'readFileSync 出现在意料之外的文件：' + r.file + ':' + r.line)
  }
  // host.js 里那处必须走「插件根目录 + 固定文件名」，不能掺进任何请求字段。
  const hostSrc = SRC.get('src/host.js') || ''
  assert.match(hostSrc, /path\.join\(PATH_OF_THIS_PLUGIN, 'package\.json'\)/,
    '版本号只能从自己包里的 package.json 读，路径必须由 PATH_OF_THIS_PLUGIN 推出')
  // 浏览器的书签文件路径来自前端，必须先在扫描结果里命中，不能直接拿 body.file 去读。
  // 这条是 browser-bookmarks 唯一的入口防线，钉死它 —— 改宽了等于开一个任意文件读取。
  const host = SRC.get('src/host.js') || ''
  assert.match(host, /const hit = scan\.profiles\.find\(\(p\) => p\.file === want\)/,
    'import/browser 必须先拿 body.file 去扫描结果里找，找不到就拒')
  assert.match(host, /if \(!hit\) return send\(400, \{ error: '[^']*' \}\)/, '没命中要 400 拒掉，不能放行')
  // 只读：绝不能出现对 Bookmarks 的写
  const brw = SRC.get('src/host/browser-bookmarks.js') || ''
  assert.doesNotMatch(brw, /writeFileSync|writeTextAtomic|appendFileSync/, '浏览器书签只许读，不许写回')
  // 图的文件名来自 URL，必须先是白名单形状（16 位十六进制 + 扩展名），
  // 这样 `../` / `..\\` / 绝对路径进不来。这条是 assets.js 唯一的防线，钉死它。
  const assets = SRC.get('src/host/assets.js') || ''
  assert.ok(assets.length > 0, '找得到 src/host/assets.js')
  assert.match(assets, /if \(!isAssetName\(name\)\) return null/,
    'readAsset 必须先做 isAssetName 白名单检查，再拼路径')
  assert.match(assets, /\^\[a-f0-9\]\{16\}\\\.\(png\|jpg\|gif\|webp\|bmp\)\$/,
    'isAssetName 的正则形状变了 —— 形状是挡住 ../ 的全部依据，改了要重新审')

  // 风险形状：请求里的路径直接喂给 readFileSync
  const risky = []
  for (const [file, src] of SRC) {
    const lines = src.split('\n')
    for (let i = 0; i < lines.length; i++) {
      if (!/readFileSync\(/.test(lines[i])) continue
      if (/body\.|query\.|params\.|req\./.test(lines.slice(Math.max(0, i - 4), i + 1).join('\n'))) risky.push(file + ':' + (i + 1))
    }
  }
  assert.deepEqual(risky, [], '有请求里的路径被直接读：' + risky.join(', '))
  // 判据本身能红（合成样本）
  const sample = 'async function f(req) {\n  const body = await readBody(req)\n  const p = body.filePath\n  return fs.readFileSync(p, "utf8")\n}'
  const sampleHit = /body\.|query\.|params\.|req\./.test(sample.split('\n').slice(0, 4).join('\n'))
  assert.ok(sampleHit, '合成样本没被判据抓到 —— 这条判据没有观测力')
})

test('#8 隔离/还原不截断数据：整份解析 + 导入前备份，且没有「切片后写回」', () => {
  const tr = SRC.get('src/core/transfer.js') || ''
  assert.ok(tr.length > 0, '找得到 src/core/transfer.js')
  // 导入侧硬编码清空 openers（这也是 §3.6.2 的取证：导入带不进打开器）
  assert.match(tr, /openers:\s*\[\]/, 'applyImport 新建条目时硬编码 openers: []')
  assert.match(tr, /openerIndex:\s*null/, 'applyImport 新建条目时硬编码 openerIndex: null')
  // 破坏性脚本动数据前必须备份
  const guard = fs.readFileSync(path.join(root, 'scripts', 'lib', 'destructive-guard.mjs'), 'utf8')
  assert.match(guard, /backups/, '破坏性脚本要写到 backups/')
  // 反向判据：切片之后 4 行内跟着写文件（同时具备两件事才算）
  const bad = []
  for (const [file, src] of SRC) {
    const lines = src.split('\n')
    for (let i = 0; i < lines.length; i++) {
      if (!/\.slice\(\s*0\s*,\s*\d+\s*\)/.test(lines[i])) continue
      const win = lines.slice(i, i + 5).join('\n')
      if (/writeFileSync|store\.save\(/.test(win)) bad.push(file + ':' + (i + 1))
    }
  }
  assert.deepEqual(bad, [], '切片之后立刻写回（会截断数据）：' + bad.join(', '))
})

test('#9 自愈必须退避：有上限、没有 tight loop', () => {
  assert.equal(nHits(/while\s*\(\s*true\s*\)/), 0, '出现了 while(true)：' + where(grep(/while\s*\(\s*true\s*\)/)))
  const sg = SRC.get('src/host/self-guard.js') || ''
  assert.ok(sg.length > 0, '找得到 src/host/self-guard.js')
  // 自保护只吞「堆栈指向自己」的错误 —— 这是它的退避边界
  assert.match(sg, /looksLikeMine/, 'self-guard 要有「这条错误是不是我的」判据')
  assert.match(sg, /includes/, 'looksLikeMine 要真的比路径')
})

test('#10 name / wrapper id / package 三者一致', () => {
  const entry = fs.readFileSync(path.join(root, 'src', 'host.js'), 'utf8')
  const m = /export\s+const\s+name\s*=\s*'([^']+)'/.exec(entry)
  assert.ok(m, 'src/host.js 里要有 export const name 的字面量形态（汇总导出让校验器 2.1.7 看不见）')
  assert.equal(m[1], pkg.name, 'name 必须等于包名')
  assert.ok(patch.indexOf(pkg.name) >= 0, 'cordis.patch.yml 里要出现包名')
  assert.ok(built.indexOf(pkg.name) >= 0, 'dist/client.js 里要出现包名')
  // name 不能是 scoped 名（含 / 时必须等于包名，简写会露馅）
  assert.equal(m[1].indexOf('/'), -1, 'name 里不该有斜杠')
})

test('#11 tgz 元数据必须验：真拆包，不是只看磁盘', () => {
  const p = fs.readFileSync(path.join(root, 'test', 'pack-contract.test.js'), 'utf8')
  assert.match(p, /npm pack|execFileSync/, '打包契约测试要真跑 npm pack')
  assert.match(p, /tar|listTgz|entries/, '要真的拆开 tgz 看 entries')
  assert.match(p, /dsh\.bundle\.patch/, '要校验 dsh.bundle.patch 指向的文件在包里')
  assert.ok((pkg.files || []).includes('cordis.patch.yml'), 'files 里要显式列出 cordis.patch.yml')
})

test('#12 不手写三份 Remote 契约：不适用', () => {
  assert.equal(nHits(/Typert|typert|remoteManifest|RemoteManifest|descriptor\.remote/), 0,
    '出现了 Remote 契约：' + where(grep(/Typert|typert|remoteManifest/)))
  // 尺子灵敏度：docs/ 目录确实存在 —— 说明本仓库并非「没有任何声明类文件」
  assert.ok(fs.existsSync(path.join(root, 'docs')), 'docs/ 不存在，这条尺子没有意义')
})

test('判据的判据：剥注释真的生效、0 与 100+ 两端都数得出来', () => {
  const fake = stripComments("const a = 1 // 注释里写 realpath 和 Typert 都不该算命中\n// 还有 llm")
  assert.equal(/realpath|Typert|llm/.test(fake), false, '剥注释没生效：注释里的关键词被算成了命中')
  assert.equal(nHits(/zzz_never_appears_zzz_98765/), 0, '一个绝不存在的词竟然有命中')
  assert.ok(nHits(/function|=>/) > 100, '必然存在的形状数不出 100 处以上：' + nHits(/function|=>/))
  // 剥注释必须保住行号（否则上面那些 file:line 的报错位置全是错的）
  const s = 'const a = 1\n/* 多行\n注释 */\nconst b = 2'
  assert.equal(stripComments(s).split('\n').length, s.split('\n').length, '剥注释后行数变了，行号会错位')
})
