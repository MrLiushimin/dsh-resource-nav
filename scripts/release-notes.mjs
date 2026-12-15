#!/usr/bin/env node
/**
 * 从 docs/CHANGELOG.md 里取出当前版本的段落，作为 GitHub Release 的说明。
 *
 * 用法：
 *   node scripts/release-notes.mjs 1.0.9   # 打印到 stdout
 *
 * 找不到该版本时退出 1 —— Release 说明用一个错的版本比没有更糟。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CHANGELOG = path.join(ROOT, 'docs', 'CHANGELOG.md')

/**
 * 取出 `## <version> ...` 到下一个 `## ` 之前的内容（含标题行）。
 * 纯函数，便于测试。
 */
export function changelogSectionFor(text, version) {
  const lines = String(text).split(/\r?\n/)
  const headRe = new RegExp(`^##\\s+${version.replace(/\./g, '\\.')}(?:\\s|$)`)
  const start = lines.findIndex((l) => headRe.test(l.trim()))
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i].trim())) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join('\n').trim() + '\n'
}

/** 取 `## <version> — <标题>` 破折号后的那半句。 */
export function changelogTitleFor(text, version) {
  const sec = changelogSectionFor(text, version)
  if (!sec) return null
  const m = sec.match(/^##\s+\S+\s*[—–-]\s*(.+)$/m)
  return m ? m[1].trim() : null
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flags = process.argv.slice(2)
  const wantTitle = flags.includes('--title')
  const version = flags.find((a) => !a.startsWith('--'))
  if (!version) {
    console.error('用法: node scripts/release-notes.mjs <version> [--title]')
    process.exit(2)
  }
  const text = fs.readFileSync(CHANGELOG, 'utf8')
  if (wantTitle) {
    const title = changelogTitleFor(text, version)
    if (!title) {
      console.error(`docs/CHANGELOG.md 里找不到版本 ${version} 的标题`)
      process.exit(1)
    }
    process.stdout.write(title + '\n')
    process.exit(0)
  }
  const sec = changelogSectionFor(text, version)
  if (!sec) {
    console.error(`docs/CHANGELOG.md 里找不到版本 ${version}`)
    process.exit(1)
  }
  process.stdout.write(sec)
}
