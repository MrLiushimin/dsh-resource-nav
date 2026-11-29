// CI 的步骤清单 —— 唯一真相，workflow 文件由它生成（不是手写）
//
// 为什么要有这个文件（STANDARD §6.2）：
//   规范要求 CI 跑 typecheck + test + build + `npm pack --dry-run` + `npm audit`，
//   并且 `engines.node` 与 CI 的 Node 版本一致。
//
//   麻烦在于：本机跑不了 GitHub Actions，所以「workflow 里写了什么」这件事
//   没有任何东西在看。手写一份 YAML 很容易在半年后变成：规范要求的某一步
//   被悄悄删掉、Node 版本改成 26 而 engines 还是 >=20 —— 而 CI 在远端
//   照旧是绿的（或者根本没在跑），本地一句断言都不会红。
//
//   所以这里把「跑什么」抽成数据，`scripts/ci-sync.mjs` 用它渲染
//   `.github/workflows/verify.yml`，`test/ci-workflow.test.js` 断言
//   磁盘上的 YAML 与渲染结果逐字节相同（漂移门禁）+ 规范五件事一件不少
//   + Node 版本满足 engines.node。改 CI 就得改这里，改这里就会被测试看见。
//
// 另一个作用：`scripts/ci.mjs` 按同一份清单**在本地真跑一遍**。
// 一份永远不会被执行的 CI 配置，和没有 CI 是等价的 —— 至少要有一次
// 「按 CI 的顺序在本地跑通」的证据。
import fs from 'node:fs'
import path from 'node:path'

/** workflow 里钉死的 Node 大版本。改它要同时过 engines.node 那条断言。 */
export const CI_NODE_VERSION = '24'

/**
 * 步骤清单。
 *
 * `run` 是 shell 命令（在仓库根执行）；`name` 是人看的一行说明；
 * `uses` 用来表达官方 action（checkout / setup-node）。
 */
export const CI_STEPS = [
  {
    name: '拉代码',
    uses: 'actions/checkout@v4',
  },
  {
    name: '装 Node ' + CI_NODE_VERSION,
    uses: 'actions/setup-node@v4',
    with: { 'node-version': CI_NODE_VERSION, cache: 'npm' },
  },
  {
    name: '按 lockfile 装依赖（零依赖也要跑，锁的是 npm 自己的行为）',
    run: 'npm ci',
  },
  {
    name: '语法门禁（node --check 全量遍历 src/ 与 dist/）',
    run: 'npm run typecheck',
  },
  {
    // client 与 host 两个产物都要构建：pack 的判据要读 dist/，
    // 而 build-output.test.js 断言 host 产物保留了字面量形式的具名导出。
    name: '构建产物（client + host）',
    run: 'npm run build',
  },
  {
    // 本仓库的测试是单进程跑完 300+ 断言（约 3 秒），不需要像
    // workbench-hub 那样再分一档「跳过要真 DSH 的套」——
    // 那一档在那边必要，是因为它有一百多套要 spawn 无头 Edge / 连真 DSH。
    name: '跑测试（单进程，不需真实 DSH）',
    run: 'npm run test:ci',
  },
  {
    name: '静态契约 + 官方规范校验（verify 里两件都跑，谁也别顶掉谁）',
    run: 'npm run verify',
  },
  {
    name: '打包干跑（§6.4：只含必要文件）',
    run: 'npm pack --dry-run',
  },
  {
    name: '依赖漏洞审计（§6.2）',
    run: 'npm audit --audit-level=high',
  },
]

const WF_PATH = path.join('.github', 'workflows', 'verify.yml')

/** workflow 文件在仓库里的相对路径（posix 写法，用于断言与打印）。 */
export function workflowPath() {
  return WF_PATH.split(path.sep).join('/')
}

/**
 * 把步骤清单渲染成 GitHub Actions 的 YAML。
 *
 * 纯字符串拼接而不是引 yaml 库：两个仓库的 dependencies 都是空的，
 * 为了生成 30 行文件加一个构建期依赖不划算；而且「生成的东西要能被
 * 逐字节比对」这条判据本身就要求渲染是确定的。
 */
export function renderWorkflow(steps = CI_STEPS) {
  const lines = [
    '# 这个文件是生成的，不要手改。',
    '# 真相在 scripts/ci-steps.mjs，渲染入口 scripts/ci-sync.mjs。',
    '# 手改会在 test/ci-workflow.test.js 里立刻判红（逐字节比对）。',
    'name: verify',
    '',
    'on:',
    '  push:',
    '  pull_request:',
    '',
    'jobs:',
    '  verify:',
    '    runs-on: ubuntu-latest',
    '    steps:',
  ]
  for (const s of steps) {
    lines.push('      - name: ' + quote(s.name))
    if (s.uses) {
      lines.push('        uses: ' + s.uses)
      if (s.with) {
        lines.push('        with:')
        for (const k of Object.keys(s.with)) {
          lines.push('          ' + k + ': ' + quote(String(s.with[k])))
        }
      }
    }
    if (s.run) {
      lines.push('        run: ' + quote(s.run))
    }
  }
  return lines.join('\n') + '\n'
}

/** YAML 标量：含冒号/井号/首尾空格时用单引号包起来。 */
function quote(value) {
  const v = String(value)
  if (/^[A-Za-z0-9_.@/=+-]+$/.test(v)) return v
  return "'" + v.replace(/'/g, "''") + "'"
}

/**
 * 读磁盘上的 workflow 文本。不存在时返回 null（而不是抛）——
 * 「文件没生成」和「文件内容不对」是两种要分开报告的事。
 */
export function readWorkflowFile(root) {
  const p = path.join(root, WF_PATH)
  try {
    return fs.readFileSync(p, 'utf8')
  } catch {
    return null
  }
}

/**
 * `engines.node` 的范围是否覆盖 CI 钉死的大版本。
 *
 * 不引 semver：本项目用的范围形式只有两种（`>=20` 与
 * `^22.19.0 || >=24.0.0`），支持这两种就够，而且**判据要能读懂**
 * 比「支持全部语法」重要。
 *
 * @param {string} range engines.node 原文
 * @param {string} major   CI 的大版本，如 '24'
 * @returns {boolean}
 */
export function rangeAllowsMajor(range, major) {
  const want = Number(major)
  if (!Number.isFinite(want)) return false
  const alts = String(range || '').split('||').map((s) => s.trim()).filter(Boolean)
  if (!alts.length) return false
  for (const alt of alts) {
    const m = /^(>=|\^|~)?\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(alt)
    if (!m) continue
    const op = m[1] || ''
    const lo = Number(m[2])
    if (op === '>=') {
      if (want >= lo) return true
      continue
    }
    // `^X.Y.Z` / `~X.Y.Z` / 裸 `X.Y.Z`：都只覆盖主版本 X（本项目的声明就是这种）
    if (want === lo) return true
  }
  return false
}
