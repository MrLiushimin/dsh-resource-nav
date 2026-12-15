// 插件中心推送（scripts/push-centers.mjs）与发布 workflow 自动化的门禁。
//
// 用户原话（m50126）：
//   「我说推送github打标签之后,默认就需要推送到各个插件中心; 现在都推送吧」
// 所以 publish.yml 在打 tag 发布后必须：
//   1. 建带**完整安装包 tgz** 的 GitHub Release（以前只有说明文件，用户下载不到包）；
//   2. 自动把当前版本推到各插件中心（dsh.so + 两个 GitHub issue 卡片）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  repoSlug,
  buildDshSoPayload,
  updateTjsdyyBody,
  updateOmdshBody,
  omdshTitle,
  changelogHeadingFor,
} from '../scripts/push-centers.mjs'
import { changelogSectionFor, changelogTitleFor } from '../scripts/release-notes.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const yml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'publish.yml'), 'utf8')

const PKG = {
  name: 'dsh-resource-nav',
  version: '1.0.10',
  description: 'Sidebar resource navigator for DeepSeek Harness',
  license: 'MIT',
  repository: { type: 'git', url: 'git+https://github.com/MrLiushimin/dsh-resource-nav.git' },
  engines: { node: '>=20', dsh: '>=0.2.1-rc.5 <0.4.0' },
  dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } },
  keywords: ['dsh', 'dsh-plugin', 'launcher'],
  dshWorkshop: { schema: 'omdsh-workshop-package/v1', type: 'plugin' },
}

test('repoSlug 解析 GitHub URL（含 git+ 前缀和 .git 后缀）', () => {
  assert.deepEqual(repoSlug('git+https://github.com/MrLiushimin/dsh-resource-nav.git'), {
    owner: 'MrLiushimin',
    repo: 'dsh-resource-nav',
  })
  assert.deepEqual(repoSlug('https://github.com/a/b'), { owner: 'a', repo: 'b' })
  assert.equal(repoSlug('git@gitlab.com:a/b.git'), null)
})

test('buildDshSoPayload 生成 dsh.so /api/submit 需要的完整结构', () => {
  const p = buildDshSoPayload({
    pkg: PKG,
    sha: 'e88f04f048fc60730dc9b93d039a4e7c0282809e',
    commitDate: '2026-12-15T07:00:00+08:00',
    now: '2026-12-15T08:00:00Z',
  })
  assert.equal(p.repository, 'https://github.com/MrLiushimin/dsh-resource-nav')
  assert.equal(p.npmPackage, 'dsh-resource-nav')
  assert.equal(p.name, 'dsh-resource-nav')
  assert.equal(p.headCommitSha, 'e88f04f048fc60730dc9b93d039a4e7c0282809e')
  assert.equal(p.entry.id, 'dsh-resource-nav-mrliushimin')
  assert.equal(p.entry.license, 'MIT')
  assert.equal(p.entry.dshManifest, 'bundle')
  assert.equal(p.entry.npm.registryUrl, 'https://www.npmjs.com/package/dsh-resource-nav')
  assert.equal(p.entry.declaredCompatibility, '>=0.2.1-rc.5 <0.4.0')
  assert.deepEqual(p.entry.topics, ['dsh', 'dsh-plugin', 'launcher'])
  assert.equal(p.scan.verdict, 'pass')
  // 版本号不写进 entry：dsh.so 自己按仓库/tag 去拉源码校验
  assert.ok(!('version' in p.entry))
})

test('updateTjsdyyBody 把版本链接换到当前版本，且重复调用幂等', () => {
  const body = [
    '**dsh-resource-nav · 资源导航**',
    '- 版本 [v1.0.8 — 旧的说明](https://github.com/MrLiushimin/dsh-resource-nav/releases/tag/v1.0.8) · [MIT](https://github.com/MrLiushimin/dsh-resource-nav/blob/main/LICENSE)',
  ].join('\n')
  const once = updateTjsdyyBody(body, {
    version: '1.0.10',
    repoUrl: 'https://github.com/MrLiushimin/dsh-resource-nav',
  })
  assert.match(once, /\[v1\.0\.10 — 旧的说明\]\(https:\/\/github\.com\/MrLiushimin\/dsh-resource-nav\/releases\/tag\/v1\.0\.10\)/)
  assert.ok(!/v1\.0\.8/.test(once))
  // 已经是当前版本时不变
  assert.equal(
    updateTjsdyyBody(once, { version: '1.0.10', repoUrl: 'https://github.com/MrLiushimin/dsh-resource-nav' }),
    once,
  )
})

test('updateTjsdyyBody 找不到版本链接时抛错（不静默返回旧正文）', () => {
  assert.throws(
    () => updateTjsdyyBody('没有任何版本链接的正文', { version: '1.0.10', repoUrl: 'https://github.com/a/b' }),
    /找不到版本链接/,
  )
})

test('updateOmdshBody 更新 release.version / ref / changelog / packageManifest', () => {
  const manifest = {
    schema: 'omdsh-workshop-submission/v2',
    operation: 'create-project',
    project: { id: 'dsh-resource-nav' },
    release: {
      version: '1.0.8',
      ref: 'oldsha',
      updatedAt: '2026-12-14T00:00:00Z',
      channel: 'stable',
      capabilities: { restartRequired: true },
    },
  }
  const body = '### Author Studio manifest\n\n```json\n' + JSON.stringify(manifest, null, 2) + '\n```\n\n### Submission boundary\n'
  const next = updateOmdshBody(body, {
    version: '1.0.10',
    sha: 'newsha',
    now: '2026-12-15T08:00:00Z',
    packageManifest: { schema: 'omdsh-workshop-package/v1' },
    changelog: '命令类型修复',
  })
  const m = next.match(/```json\s*\n([\s\S]*?)\n```/)
  const out = JSON.parse(m[1])
  assert.equal(out.release.version, '1.0.10')
  assert.equal(out.release.ref, 'newsha')
  assert.equal(out.release.updatedAt, '2026-12-15T08:00:00Z')
  assert.equal(out.release.changelog, '命令类型修复')
  assert.equal(out.release.channel, 'stable')
  assert.equal(out.release.capabilities.restartRequired, true)
  assert.equal(out.packageManifest.schema, 'omdsh-workshop-package/v1')
  // JSON 块外面的正文原样保留
  assert.match(next, /^### Author Studio manifest/)
  assert.match(next, /### Submission boundary\n$/)
})

test('updateOmdshBody 要求 omdsh-workshop-submission schema，找不到 JSON 块就抛错', () => {
  assert.throws(
    () => updateOmdshBody('没有代码块', { version: '1.0.10', sha: 'x' }),
    /找不到 json manifest/,
  )
  const wrong = '```json\n{"schema":"something-else"}\n```'
  assert.throws(() => updateOmdshBody(wrong, { version: '1.0.10', sha: 'x' }), /不是 omdsh-workshop/)
})

test('omdshTitle 是 [Submission] <name>@<version>', () => {
  assert.equal(omdshTitle('dsh-resource-nav', '1.0.10'), '[Submission] dsh-resource-nav@1.0.10')
})

test('changelogHeadingFor 取 docs/CHANGELOG.md 当前版本标题破折号后的说明', () => {
  const h = changelogHeadingFor('1.0.10')
  assert.ok(h && h.length > 0, '1.0.10 标题说明不应为空')
})

test('release-notes 能取出当前版本的完整段落与标题', () => {
  const text = fs.readFileSync(path.join(ROOT, 'docs', 'CHANGELOG.md'), 'utf8')
  const sec = changelogSectionFor(text, '1.0.10')
  assert.ok(sec, '应能找到 1.0.10 段落')
  assert.match(sec, /^## 1\.0\.10 /)
  assert.ok(sec.includes('requestRejection'), '1.0.10 段落应说明鉴权契约变更')
  const title = changelogTitleFor(text, '1.0.10')
  assert.ok(title && title.length > 0)
  assert.equal(changelogSectionFor(text, '9.9.9'), null)
})

test('publish.yml：打 tag 后建 Release 并上传完整安装包', () => {
  assert.match(yml, /contents:\s*write/, '缺 contents: write，建 Release 会 403')
  const idx = yml.indexOf('- name: 建 GitHub Release 并上传安装包')
  assert.ok(idx > 0, '缺少建 Release 步骤')
  const step = yml.slice(idx, idx + 2500)
  assert.match(step, /if:\s*startsWith\(github\.ref, 'refs\/tags\/'\)/, '手动触发没有 tag，不该建 Release')
  assert.match(step, /npm pack/, '安装包必须来自 npm pack')
  assert.match(step, /gh release create|gh release upload/, '没有调 gh release')
  assert.match(step, /\.assets\[\]\.name|gh release view/, '没有回读资产确认上传成功')
  // 完整 tgz 必须真正作为资产上传
  assert.match(step, /"\$TARBALL"/, 'tgz 没作为资产传给 gh release')
})

test('publish.yml：打 tag 后自动推各插件中心', () => {
  const idx = yml.indexOf('- name: 推送到各插件中心')
  assert.ok(idx > 0, '缺少「推送到各插件中心」步骤')
  const step = yml.slice(idx, idx + 800)
  assert.match(step, /push-centers\.mjs/, '没调 push-centers.mjs')
  assert.match(step, /PLUGIN_CENTERS_TOKEN/, '没有传跨仓库写 token')
  assert.match(step, /if:\s*startsWith\(github\.ref, 'refs\/tags\/'\)/, '手动触发不应推插件中心')
})
