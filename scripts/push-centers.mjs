#!/usr/bin/env node
/**
 * 打 tag 发布后，把当前版本推送到各插件中心（publish.yml 的「推送到各插件中心」调用）。
 *
 * 三家需要动作：
 *   - dsh.so：POST https://www.dsh.so/api/submit（公开接口，服务端会重新拉源码校验，不需要 token）
 *   - tjsdyy/dshplugin #69：正文里的版本号 / Release 链接更新到当前版本（走 gh CLI）
 *   - omdsh-dev/dsh-hub-workshop #190：正文里的 omdsh-workshop-submission/v2 JSON manifest 更新到当前版本（走 gh CLI）
 *
 * 其余中心的收录方式见 release/PUBLISH.md：
 *   - dshopen.org #1050 已关闭、awesome-dsh-plugin PR #21974 已合并，不用再投；
 *   - plugin.dshx.dev / dshplugin.store / dsh-plugin.com / cj.codexve.cn 按 npm 或 GitHub topic 自动抓取。
 *
 * GitHub 侧需要跨仓库 issue 写权限：CI 里是 PLUGIN_CENTERS_TOKEN secret（带 repo 权限的 PAT）。
 * 没配这个 secret 时 GitHub 两家打 ::warning:: 跳过，dsh.so 照常提交，不让整条发布红。
 *
 * 用法：
 *   node scripts/push-centers.mjs            # 真跑（CI）
 *   node scripts/push-centers.mjs --dry-run  # 只打印不发送
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** 合法 id 用的 slug。 */
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

/** 从 repository 字段里取 owner/repo。 */
export function repoSlug(url) {
  const m = String(url || '').match(/github\.com[/:]([^/\s]+)\/([^/\s#]+?)(?:\.git)?\/?$/i)
  return m ? { owner: m[1], repo: m[2].replace(/\.git$/i, '') } : null
}

/** 与 dsh.so 页面一致的分类推导（来自其前端 plugin-submit 脚本）。 */
function categoryFor(text) {
  const t = String(text).toLowerCase()
  if (/\bskill\b|技能/.test(t)) return 'skill'
  if (/(storage|memory|database|sql|kv|redis|postgres|mysql|mongodb|sqlite|备份|存储|记忆)/.test(t)) return 'storage'
  if (/(awesome|resource|list|template|collection|指南|模板|合集|registry|marketplace)/.test(t)) return 'resource'
  return 'tool'
}

/** 拼 dsh.so /api/submit 的请求体。纯函数，方便测试。 */
export function buildDshSoPayload({ pkg, sha, commitDate, now = new Date().toISOString() }) {
  const slugged = repoSlug(pkg.repository?.url || pkg.repository)
  if (!slugged) throw new Error('package.json 的 repository 不是 GitHub 仓库：' + JSON.stringify(pkg.repository))
  const { owner, repo } = slugged
  const repoUrl = `https://github.com/${owner}/${repo}`
  const name = pkg.name
  const description = String(pkg.description || '').slice(0, 300)
  const topics = Array.isArray(pkg.keywords) ? pkg.keywords.filter((k) => typeof k === 'string') : []
  const category = categoryFor(name + ' ' + description + ' ' + topics.join(' '))
  const dshManifest = pkg.dsh?.bundle ? 'bundle' : pkg.dsh?.client ? 'client' : null
  const lastCommitAt = commitDate ? new Date(commitDate).toISOString().replace(/\.\d+Z$/, 'Z') : now
  const entry = {
    id: `${slug(name)}-${slug(owner)}`,
    name,
    description,
    repository: repoUrl,
    author: { name: owner, github: owner, avatar: `https://github.com/${owner}.png` },
    license: pkg.license || 'MIT',
    category,
    status: 'unverified',
    declaredCompatibility: pkg.engines?.dsh || 'not stated',
    verifiedVersions: [],
    lastVerifiedAt: null,
    installCommand: null,
    npm: { packageName: name, registryUrl: `https://www.npmjs.com/package/${name}` },
    documentationUrl: repoUrl,
    stars: 0,
    forks: 0,
    lastCommitAt,
    indexedAt: now,
    updatedAt: now,
    source: 'manual-submission',
    dshManifest,
    topics,
  }
  return {
    entry,
    repository: repoUrl,
    npmPackage: name,
    name,
    formatPass: true,
    formatInconclusive: false,
    generatedAt: now,
    headCommitSha: sha,
    scan: { verdict: 'pass', filesScanned: 0, counts: { critical: 0, warning: 0, info: 0 }, findings: [] },
  }
}

/** 把 tjsdyy #69 正文里的版本链接更新到当前版本。 */
export function updateTjsdyyBody(body, { version, repoUrl }) {
  const tagUrl = `${repoUrl}/releases/tag/v${version}`
  const src = String(body)
  const withLink = src.replace(
    /\[v\d+\.\d+\.\d+([^\]]*)\]\(https:\/\/github\.com\/[^)\s]+\/releases\/tag\/v[^)\s]+\)/g,
    `[v${version}$1](${tagUrl})`,
  )
  const linkRe = new RegExp(`\\[v${version.replace(/\./g, '\\.')}[^\\]]*\\]\\(${tagUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`)
  if (!linkRe.test(withLink)) {
    throw new Error(`tjsdyy #69 正文里找不到版本链接（期望形如 [vX.Y.Z](.../releases/tag/vX.Y.Z)）`)
  }
  return withLink
}

/** 把 omdsh #190 正文里的 JSON manifest 更新到当前版本。 */
export function updateOmdshBody(body, { version, sha, now = new Date().toISOString(), packageManifest, changelog }) {
  const src = String(body)
  const m = src.match(/```json\s*\n([\s\S]*?)\n```/)
  if (!m) throw new Error('omdsh issue 正文里找不到 json manifest 代码块')
  let manifest
  try {
    manifest = JSON.parse(m[1])
  } catch (e) {
    throw new Error('omdsh issue 正文里的 JSON 解析失败：' + e.message)
  }
  if (!manifest || !String(manifest.schema || '').startsWith('omdsh-workshop-submission/')) {
    throw new Error('omdsh issue 正文里的 JSON 不是 omdsh-workshop-submission manifest')
  }
  manifest.release = { ...(manifest.release || {}), version, ref: sha, updatedAt: now }
  if (changelog) manifest.release.changelog = changelog
  if (packageManifest) manifest.packageManifest = packageManifest
  const block = '```json\n' + JSON.stringify(manifest, null, 2) + '\n```'
  return src.replace(m[0], block)
}

export function omdshTitle(name, version) {
  return `[Submission] ${name}@${version}`
}

/** 从 docs/CHANGELOG.md 里取当前版本标题的简短说明（破折号之后那半句）。 */
export function changelogHeadingFor(version) {
  const p = path.join(ROOT, 'docs', 'CHANGELOG.md')
  if (!fs.existsSync(p)) return ''
  const text = fs.readFileSync(p, 'utf8')
  const lines = text.split(/\r?\n/)
  const head = lines.find((l) => l.trim().startsWith(`## ${version}`))
  if (!head) return ''
  const m = head.match(/—\s*(.+)$/)
  return m ? m[1].trim() : ''
}

function gh(args, token) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    env: { ...process.env, GH_TOKEN: token },
    maxBuffer: 16 * 1024 * 1024,
  })
}

function editIssueBody(repo, number, body, token, title) {
  const tmp = path.join(os.tmpdir(), `rnv-center-${number}-${process.pid}.md`)
  fs.writeFileSync(tmp, body, 'utf8')
  try {
    const args = ['issue', 'edit', String(number), '--repo', repo, '--body-file', tmp]
    if (title) args.push('--title', title)
    gh(args, token)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

async function main() {
  const dryRun = process.argv.includes('--dry-run')
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const version = pkg.version
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
  const commitDate = execFileSync('git', ['show', '-s', '--format=%cI', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
  const slugged = repoSlug(pkg.repository?.url || pkg.repository)
  const repoUrl = `https://github.com/${slugged.owner}/${slugged.repo}`
  const now = new Date().toISOString()

  const payload = buildDshSoPayload({ pkg, sha, commitDate, now })
  const changelog = changelogHeadingFor(version)

  if (dryRun) {
    console.log('--- dsh.so payload ---')
    console.log(JSON.stringify(payload, null, 2))
    const token = process.env.PLUGIN_CENTERS_TOKEN
    if (!token) {
      console.log('（未设置 PLUGIN_CENTERS_TOKEN，以下 issue 内容基于已有正文做本地推演）')
    } else {
      const tjsdyy = JSON.parse(gh(['issue', 'view', '69', '--repo', 'tjsdyy/dshplugin', '--json', 'body'], token)).body
      console.log('--- tjsdyy #69 ---')
      console.log(updateTjsdyyBody(tjsdyy, { version, repoUrl }))
      const omdsh = JSON.parse(
        gh(['issue', 'view', '190', '--repo', 'omdsh-dev/dsh-hub-workshop', '--json', 'body,title'], token),
      )
      console.log('--- omdsh #190 title ---')
      console.log(omdshTitle(pkg.name, version))
      console.log('--- omdsh #190 body ---')
      console.log(
        updateOmdshBody(omdsh.body, { version, sha, now, packageManifest: pkg.dshWorkshop, changelog }),
      )
    }
    return
  }

  const failures = []
  console.log(`推 ${pkg.name}@${version} (${sha.slice(0, 12)}) 到各插件中心`)

  // 1) dsh.so：公开接口，无需 token
  try {
    const res = await fetch('https://www.dsh.so/api/submit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`)
    const data = JSON.parse(text)
    if (!data.ok) throw new Error(text.slice(0, 300))
    console.log(`✔ dsh.so 已提交：${data.url || data.id || 'ok'}`)
  } catch (e) {
    failures.push(`dsh.so: ${e.message}`)
  }

  // 2) 两个 GitHub issue 卡片：需要跨仓库写权限的 token
  const token = process.env.PLUGIN_CENTERS_TOKEN
  if (!token) {
    console.log('::warning title=插件中心::未配置 PLUGIN_CENTERS_TOKEN，跳过 tjsdyy/dshplugin#69 与 omdsh-dev/dsh-hub-workshop#190 的自动更新（dsh.so 已提交）')
  } else {
    try {
      const cur = JSON.parse(gh(['issue', 'view', '69', '--repo', 'tjsdyy/dshplugin', '--json', 'body'], token)).body
      const next = updateTjsdyyBody(cur, { version, repoUrl })
      if (next === cur) {
        console.log('✔ tjsdyy/dshplugin#69 已是当前版本')
      } else {
        editIssueBody('tjsdyy/dshplugin', 69, next, token)
        console.log('✔ tjsdyy/dshplugin#69 已更新到当前版本')
      }
    } catch (e) {
      failures.push(`tjsdyy/dshplugin#69: ${e.message}`)
    }

    try {
      const view = JSON.parse(
        gh(['issue', 'view', '190', '--repo', 'omdsh-dev/dsh-hub-workshop', '--json', 'body,title'], token),
      )
      const nextBody = updateOmdshBody(view.body, {
        version,
        sha,
        now,
        packageManifest: pkg.dshWorkshop,
        changelog,
      })
      const nextTitle = omdshTitle(pkg.name, version)
      if (nextBody === view.body && nextTitle === view.title) {
        console.log('✔ omdsh-dev/dsh-hub-workshop#190 已是当前版本')
      } else {
        editIssueBody(
          'omdsh-dev/dsh-hub-workshop',
          190,
          nextBody,
          token,
          nextTitle === view.title ? undefined : nextTitle,
        )
        console.log('✔ omdsh-dev/dsh-hub-workshop#190 已更新到当前版本')
      }
    } catch (e) {
      failures.push(`omdsh-dev/dsh-hub-workshop#190: ${e.message}`)
    }
  }

  if (failures.length) {
    for (const f of failures) console.error('✘ ' + f)
    process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
