// publish.yml 的门禁：两条触发路径都得真能跑通，且不能悄悄退化成「一定红」或「一定绿」
//
// 为什么单独写（不并进 ci-workflow.test.js）：
//   verify.yml 是 scripts/ci-steps.mjs 的生成物、逐字节被盯着；publish.yml 是手写的、
//   只在打 tag 时跑一次 —— 一年可能只碰几次，每次碰都可能一次错就发错版本号。
//
// 三个真实的坑（都在这台机器上踩过）：
//   1) 手动触发（workflow_dispatch）时 GITHUB_REF_NAME 是分支名（main），拿它去比
//      package.json 的版本必然 test 失败 —— 于是「点一次验配置」这条路是死的。
//   2) 发布后的自检在同秒查 registry，而 npm 索引要几十秒才追上 —— npm publish 明明
//      成功了，这一步却判红。判红的代价是「分不清是真失败还是还没追上」。
//   3) setup-node 没有 package-manager-cache 这个输入，写了只会得到一条告警，
//      而它想表达的「不缓存」不写 cache 就已经成立。
//
// 判据都对着 YAML 正文，而不是「文件存在」。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const PUBLISH = path.join(ROOT, '.github', 'workflows', 'publish.yml')
const yml = fs.readFileSync(PUBLISH, 'utf8')

/** 找出某一步的 run 脚本正文（按 `- name:` 切块），找不到返回 null。 */
function stepScript(name) {
  const idx = yml.indexOf(`- name: ${name}`)
  if (idx < 0) return null
  const rest = yml.slice(idx)
  const next = rest.indexOf('\n      - ', 1)
  return next < 0 ? rest : rest.slice(0, next)
}

test('两条触发路径都在：push tag 与 workflow_dispatch', () => {
  assert.match(yml, /^\s*push:/m, '没有 push 触发，打 tag 不会发')
  assert.match(yml, /^\s*tags:/m, 'push 触发没限定 tags')
  assert.match(yml, /^\s*workflow_dispatch:/m, '没有手动触发，验配置就得先占一个版本号')
})

test('版本校验能处理「没有 tag」的手动触发，而不是直接拿分支名去比', () => {
  const script = stepScript('tag 与 package.json 版本一致')
  assert.ok(script, '找不到版本校验这一步')

  // 必须按 ref 前缀判断：只有 refs/tags/* 才取 tag 名
  assert.match(script, /GITHUB_REF\b/, '没读 GITHUB_REF，无法区分 tag 与分支')
  assert.match(script, /refs\/tags\//, '没判断 refs/tags/ 前缀')
  // 非 tag 时必须回落到 package.json 自己的版本，否则 ${GITHUB_REF_NAME#v} 会是 main
  assert.match(script, /require\('\.\/package\.json'\)\.version/, '没回落到 package.json 的版本')
  // 最后仍然要真比一次 —— 否则「一致」这件事根本没验
  assert.match(script, /test "\$TAG" = "\$PKG"/, '没有真正比较 TAG 与 PKG')

  // 反向：不能出现「只取 GITHUB_REF_NAME」而没有 ref 判断的旧写法
  const bare = /TAG="\$\{GITHUB_REF_NAME#v\}"/.test(script)
  const guarded = /refs\/tags\/\*\)\s*TAG=/.test(script)
  assert.ok(!bare || guarded, '仍然是无条件取 GITHUB_REF_NAME，手动触发必红')
})

test('发布后自检要带 --wait，不能同秒就去查 registry 然后判红', () => {
  const script = stepScript('验证真能装上')
  assert.ok(script, '找不到「验证真能装上」这一步')
  assert.match(script, /publish-check\.mjs/, '这一步没跑 publish-check.mjs')
  assert.match(script, /--wait\s+\d+/, 'publish-check 没带 --wait，索引延迟会被当成失败')

  // 等待上限必须是分钟级：实测 registry 索引可以慢到 6 分钟才登记（2026-12-10 发 1.0.2），
  // 给 180 秒会把「已经发出去」误判成红。这一点用秒数断言，而不是断言某个字面量。
  const wait = Number(script.match(/--wait\s+(\d+)/)[1])
  assert.ok(wait >= 600000, `--wait 只有 ${wait}ms，短于实测的索引延迟（6 分钟）`)

  // 脚本侧必须真的实现了等待：--wait 被解析、并且有轮询循环
  const checker = fs.readFileSync(path.join(ROOT, 'scripts', 'publish-check.mjs'), 'utf8')
  assert.match(checker, /indexOf\('--wait'\)/, 'publish-check.mjs 没解析 --wait')
  assert.match(checker, /while \(/, 'publish-check.mjs 没有轮询循环')
  // 等待必须能退出：要有 deadline，而不是死循环
  assert.match(checker, /Date\.now\(\) \+ WAIT_MS/, '没有 deadline，可能永远等下去')
})

test('不写 setup-node 不认识的输入', () => {
  // 只看「真配置」，不看注释 —— 注释里可以解释为什么不用它，那是给人看的。
  const live = yml
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join('\n')

  assert.ok(!/package-manager-cache/.test(live),
    'setup-node 没有 package-manager-cache 这个输入（会报 Unexpected input）；不写 cache 就等于不缓存')

  // 发布构建不开 npm 缓存：缓存命中会让「装了什么」不可复现
  assert.ok(!/^\s*cache:\s*['"]?npm/m.test(live), '发布构建不该开 npm 缓存（不可复现）')
})

// 第 4 个坑（2026-12-10 现学，并且我自己先判错过一次）：
//   `npm publish` 退出码 0 之后，registry 索引可能还要好几分钟才登记这一版。
//   发 1.0.2 时我把它误判成「Trusted Publisher 只勾了 stage publish，发布被静默降级成暂存」，
//   真正原因是时间：publish 步 04:27:29Z 退出 0，registry 04:33:37Z 才登记，而 --wait 只给了 180 秒。
//   → 所以两件事都要：① --wait 给到分钟级；② 失败注解不能只咬一个原因，要把「latest 现在是谁」
//     印出来，让看的人一眼分得清「没发出去」和「自检自己坏了」。
//   → 另外注解是唯一谁都读得到的通道：job 日志要 admin 权限（403）。
test('发布失败要能自己说清原因，而不是只留一个 exit code 1', () => {
  const script = stepScript('验证真能装上')
  assert.ok(script, '找不到「验证真能装上」这一步')

  // 必须是「判失败 → 打注解 → exit 1」，而不是让 publish-check 自己退出
  assert.match(script, /::error title=/, '失败时没打 ::error 注解，日志 403 的人只能看到 exit code 1')
  assert.match(script, /exit 1/, '判失败之后没有 exit 1，这一步会静默变绿')
  // 注解里必须点名那个具体配置项 —— 否则看的人不知道去哪改
  assert.match(script, /Trusted Publisher|stage publish/, '注解没点出「Trusted Publisher / stage publish」这个具体原因')
  // 但也不能只咬这一个原因：要现场查一次 latest，让人分得清「没发出去」与「自检坏了」
  assert.match(script, /registry\.npmjs\.org/, '注解没有现场查 registry，分不清「没发出去」和「自检自己坏了」')

  // 反向：不能只裸跑 publish-check（那样失败就只剩 exit code）
  const bareOnly = /run:\s*node scripts\/publish-check\.mjs[^\n]*\s*$/m.test(script)
  const guarded = /if ! node scripts\/publish-check\.mjs/.test(script)
  assert.ok(!bareOnly || guarded, '「验证真能装上」仍是裸跑，失败原因会被吞掉')
})

test('OIDC 两个必需项都在', () => {
  // 缺 id-token: write 会 ENEEDAUTH；缺 registry-url 会发到默认以外的源
  assert.match(yml, /id-token:\s*write/, '缺 id-token: write，OIDC 换不到凭据')
  assert.match(yml, /registry-url:\s*'https:\/\/registry\.npmjs\.org'/, '缺 registry-url')
  assert.match(yml, /run:\s*npm publish\b/, '发布命令不是 npm publish')
})
