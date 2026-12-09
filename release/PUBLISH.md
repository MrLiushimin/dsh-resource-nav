# 发布到三个插件中心：逐步操作

三个「插件中心」不是同一个东西，读的索引格式相同（format 1），但收录方式完全不同。
下面按「你还要做什么」的顺序写。

---

## 0. 现在的状态（已经做完的）

| 项目 | 状态 |
| --- | --- |
| GitHub 仓库 `MrLiushimin/dsh-resource-nav` | 公开，topics 有 `dsh-plugin`，description 已填 |
| `v1.0.0` Release | 已建，附 `dsh-resource-nav-1.0.0.tgz`（784007 字节） |
| 代码推到 GitHub | `main` = `6c3e183` |
| `npm` 包 | **已发布** `1.0.0`，`publish-check` 全绿，干净 profile 真装验过 |
| dshopen.org | **已提交** Issue #1050（2026-12-09 12:44），等审核 |
| awesome-dsh-plugin | **PR #21974 已提交**（2026-12-09 13:51）<https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/21974>；仓库年龄门槛由 `regate.yml`（每 6 小时）自动重跑，无需重推 |

三个中心都要求「公开 npm 版本 或 固定 Git 提交」，npm 已经好了，走包名即可。

---

## 1. 发布到 npm（必须先做）

### 现在的卡点：不是没登录，是 token 缺 2FA 豁免

`npm publish` 报：

```
403 Forbidden - PUT https://registry.npmjs.org/dsh-resource-nav -
Two-factor authentication or granular access token with bypass 2fa enabled is required
```

npm 现在的规则是**二选一**：发布时提供 2FA 验证码，**或者**用一个勾了
`Bypass two-factor authentication` 的 granular token。你的账号 `simonniu`
`two-factor auth: disabled`，所以**没有验证码可输** —— 只能走后一条。

现有那个 token（`npm_BZB…`，40 位）能读（`GET /-/whoami` 回 `simonniu`），
但创建时没勾那个复选框，所以只能读不能发。

### 修法：重建一个 token，勾上那个框

1. 打开 <https://www.npmjs.com/settings/~/tokens>
2. **Generate New Token** → **Granular Access Token**
3. 勾上 **Bypass two-factor authentication** ← 就是这一步，默认不勾
4. **Permissions** 选 `Read and write (publish and stage)`
5. **Packages** 选 `All packages`，或只勾 `dsh-resource-nav`
6. 复制 token（只显示一次），然后：

```powershell
cd D:\workspace-exercise\deepseek\resource-nav
$env:NPM_TOKEN = "npm_粘贴到这里"
node scripts/publish.mjs
```

`scripts/publish.mjs` 会一次做完：打包预检（46 个文件、市场要的那几个一个不能少）→
包名/版本是否已被占用 → token 是否真的有效 → 发布 → 跑 `publish-check.mjs` 验产物。
token 只走环境变量，写进临时 userconfig 后立刻删掉，**不落仓库、不覆盖 `~/.npmrc`**。

想先看会发什么：`node scripts/publish.mjs --dry-run`（已验证能跑通，退出码 0）。

镜像同步（国内用户默认走 npmmirror，它会缓存住空壳包）：

```powershell
curl.exe -X PUT https://registry.npmmirror.com/dsh-resource-nav/sync
```

### 更省事的长期方案：Trusted Publishing（连 token 都不用）

npm 支持从 GitHub Actions 用 OIDC 直接发布，短时凭据、不用管 token 过期，
而且会自动带 provenance 签名（包页面上会出现「来源：本仓库的某次构建」）。

一次性配置，之后每次发版只是打个 tag：

1. 先去 npm 建**一个**占位版本让包存在（任意方式发一次 0.0.1 或用上面的 token 发 1.0.0）
2. 包设置页 → **Trusted Publisher** → **GitHub Actions**，填
   Organization or user = `MrLiushimin`、Repository = `dsh-resource-nav`、
   Workflow filename = `publish.yml`、Allowed actions 勾上 `npm publish`
3. 仓库里放 `.github/workflows/publish.yml`（本仓库已备好，见该文件顶部注释）
4. **2 天内必须成功发一次**，否则这条配置会过期作废
5. `package.json` 的 `repository.url` 必须与仓库完全一致 —— 已经是了

> 注意：`verify.yml` 是 `scripts/ci-steps.mjs` 生成的、`test/ci-workflow.test.js`
> 逐字节盯着它，**不要往里加发布步骤**；发布单独一个文件。改它是手改生成的，
> 会被 `npm run ci:check` 判红。

### 两条都容易踩的坑

1. **本机 `~/.npmrc` 的默认 registry 是 `registry.npmmirror.com`**（只读镜像）。
   任何 `npm publish` 都要么带 `--registry=https://registry.npmjs.org`，要么用
   `scripts/publish.mjs`（它已经带上，还会给一个临时 userconfig 挡住镜像）。
2. **`npm publish` 打印 `+ dsh-resource-nav@1.0.0` 不等于装得上**。新包名第一次发布
   有时只留下 `0.0.0-stage` 占位包，或版本登记了但 tarball 还 404。
   `publish-check.mjs` 查的才是产物（`dist-tags.latest`、版本登记、tarball 可 HEAD），
   退出码 0 才算真发成功。若说 latest 是 `0.0.0-stage`，把**同一版本再发一次**。

### 推 GitHub 连不上时

本机的系统代理在 `127.0.0.1:7890`，但 `git` 没配它，直连 github.com:443 会
`Failed to connect` / `Connection was reset`。**不要改全局 git 配置**（会影响别的仓库），
用一次性的：

```powershell
cd D:\workspace-exercise\deepseek\resource-nav
git -c http.proxy=http://127.0.0.1:7890 -c https.proxy=http://127.0.0.1:7890 push github main
```

或者用它：`.\release\push-github.ps1`（自动检测端口，连不通就直连）。

`origin`（私有 Gitea `47.106.136.163`）不需要代理，直接用 `git push origin main`。

---

## 2. dshopen.org（开放插件市场，1630 个插件）

- 网站：<https://dshopen.org/zh/>
- **收录方式：开一个 Issue**（不是 PR）
  <https://github.com/polang233/dsh-plugin-index/issues/new?template=plugin-add.yml>
- 标题必须以 `[plugin-add] ` 开头。
- 必填两项：`plugin`（npm 包名或仓库地址）、`description`（一句话）。
- 可选：1–6 张真实使用截图（每张一句说明）、Logo、测过的 DSH 版本。
- 收录条件：公开 npm 版本 **或** 固定 40 位 Git 提交；`package.json` 有
  `dsh.bundle.patch` 且补丁在发布包里（✅ 有）；公开仓库 + LICENSE（✅ MIT）。
- **收录后默认跟 npm 的 `latest`**，所以先把 npm 发好，再提交，最省事。
- 审查会看：本机路由有没有 `connection.requestRejection` 认证（✅ `src/host.js:109` 就是它）、
  CORS 有没有过宽、路径有没有穿越、凭据会不会外发、有没有绕过审批、许可证/repository 字段、
  发布包里有没有构建产物（✅ `dist/` 进版本库了）。
- 收录后可以放徽章（把包名换掉即可）：

```md
[![开放插件市场](https://img.shields.io/endpoint?url=https%3A%2F%2Fdshopen.org%2Fbadge%2Fdsh-resource-nav.json)](https://dshopen.org/zh/plugins/dsh-resource-nav/)
```

Issue 正文用 `release/dshopen-issue.md`（已写好，直接复制）。

> **已提交：Issue #1050**（2026-12-09 12:44，以 `MrLiushimin` 名义）
> <https://github.com/polang233/dsh-plugin-index/issues/1050>
> 4 个字段全填，5 张截图用 `raw.githubusercontent.com` 公开直链（已逐个 HEAD 验 200 `image/png`）。
> 等维护者审核，收录后就能放上面那个徽章。

### 想先收录、npm 还没好？

dshopen 接受**固定 Git 提交**：填仓库地址 + 版本号 `1.0.0` + 完整 40 位 SHA
`6aa9f2880b832818b835189a7c23133ce78501e3`（`v1.0.0` 那个 tag 实际指向的提交）。
在 Issue 的「补充信息」里写明即可。**GitHub Release 附件不能当安装来源。**

---

## 3. awesome-dsh-plugin（15082 条插件目录）

- 网站：<https://awesome-dsh-plugin.com>
- **收录方式：提 PR**，只加一个文件 `data/plugins/MrLiushimin__dsh-resource-nav.yml`
- 内容已经写好：`release/awesome-dsh-plugin__MrLiushimin__dsh-resource-nav.yml`

```yaml
url: https://github.com/MrLiushimin/dsh-resource-nav
name: MrLiushimin/dsh-resource-nav
category: ui
description:
  en: Sidebar navigator that keeps URLs, files, folders, apps, text snippets and shell commands in nestable groups, opening each entry with the program you pick.
  zh: 侧栏资源导航：把网址、文件、文件夹、应用、文本片段和命令放进可无限嵌套的分组，每条都能指定用哪个程序打开。
```

CI 会自动卡这些（都是硬性红叉）：

- 文件名必须等于 url 推出的 slug → `MrLiushimin__dsh-resource-nav.yml` ✅
- `url` 必须是 `https://github.com/owner/repo` 形状 ✅
- `category` 必须是 23 个之一：`agi ui usage theme model identity session memory tools wsl browser vision voice docs skill workflow git notify dev security remote market fun` → 选 `ui`（侧栏面板，界面类）
- `description.en` 非空、单行、以句号结尾 ✅
- **仓库创建满 1 天** → 仓库建于 `2026-12-08 12:09 UTC`，
  **北京时间 2026-12-09 20:09 之后**才过。现在还不够（差约 11 小时）。
- 仓库要有 `dsh.bundle`（✅ 有 `dsh.bundle.patch`）
- 仓库要有 `dsh-plugin` topic（✅ 已加）
- 一个 PR 最多 3 条

可选加分项：

- `icon:` 必须是 **GitHub 托管的位图**（png/jpg/jpeg/webp），**SVG 会被拒**。
  你的 `icon.svg` 不能用，需要转一张 png 传到仓库里，再填 raw 链接。
- `tarball:` 可以用刚上传的 Release 附件：
  `https://github.com/MrLiushimin/dsh-resource-nav/releases/download/v1.0.0/dsh-resource-nav-1.0.0.tgz`
  （这条只影响「能不能直接从 Release 装」，不是必需）

本地自查（跑的就是 CI 那套校验）：

```powershell
git clone https://github.com/awesome-dsh-plugin/awesome-dsh-plugin
cd awesome-dsh-plugin
# 把 yml 放进 data/plugins/，注意去掉前缀
Copy-Item ..\resource-nav\release\awesome-dsh-plugin__MrLiushimin__dsh-resource-nav.yml data\plugins\MrLiushimin__dsh-resource-nav.yml
npm ci
node scripts/generate-readme.mjs
```

非零退出就是有条目写错了，会打印原因。

---

## 4. DSH 官方「发现」页

官方**没有内置任何索引源**，所以「发到官方插件中心」= 让用户能搜到你的插件，两条路：

1. **用户自己粘索引源**：`插件 → 实验性插件 → 打开自定义插件市场`，
   然后 `发现 → 添加索引源` 粘贴 `https://dshopen.org/index.json`。
2. **装 `dsh-open-market`**：`dsh plugin --profile desktop add dsh-open-market`，
   插件页会多一个「开放市场」标签。

你要做的不是「提交给官方」，而是**在 README 里写清楚上面这两步**（已写）。
被 dshopen 收录之后，所有加了那个索引源的 DSH 用户都能在「发现」里搜到你。

---

## 5. 顺序建议

```
npm publish  →  publish-check 绿  →  dshopen Issue（当天就能收）
                                  →  awesome PR（20:09 之后）
```

如果用固定提交先提 dshopen，记得等 npm 发好之后回去补一句「已发布 npm 1.0.0」，
因为索引默认跟 `latest`，早收录的条目会先指向那个 commit。

---

## 6. 检查清单

- [x] `npm publish`（1.0.0 已上线，`npm publish` 走的是 Trusted Publishing OIDC，仓库不需要配 secret）
- [x] `node scripts/publish-check.mjs` → 退出码 0（`dist-tags.latest = 1.0.0`、tarball HTTP 200）
- [x] 镜像同步：`PUT https://registry.npmmirror.com/dsh-resource-nav/sync` → `{"ok":true}`，镜像 `latest` 已跟到 1.0.0
- [x] 干净 profile 真装一遍：`dsh plugin --profile rn-clean-install add dsh-resource-nav` → `+ dsh-resource-nav 1.0.0`，exit 0（验完已删该 profile）
- [x] icon 是 png：`assets/icon-180.png`（2556 B，`image/png`，GitHub raw 200）
- [x] dshopen Issue（用 `release/dshopen-issue.md`）→ **Issue #1050** <https://github.com/polang233/dsh-plugin-index/issues/1050>，2026-12-09 12:44 提交，等审核
- [x] awesome PR → **#21974** <https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/21974>，只加 `data/plugins/MrLiushimin__dsh-resource-nav.yml` 一个文件（不碰 README，`sync-readme.yml` 会重生成）；年龄门槛靠 `regate.yml` 每 6 小时自动重跑，**不需要重推**
- [ ] 收录后把徽章加进 `README.md` / `README_EN.md`

### awesome-dsh-plugin 的 7 条硬门槛逐条核验（2026-12-09 测）

| 门槛 | 状态 |
| --- | --- |
| `dsh.bundle` 在 `package.json`（只写 `dsh.client` 会挂） | ✔ `{"patch":"./cordis.patch.yml"}` |
| 真实可用代码，非占位/纯 README | ✔ `dist/` 533 例测试全绿 |
| `url` 是 `https://github.com/owner/repo` | ✔ |
| `description.en` 存在、非空、单行、句号结尾 | ✔ 一行 157 字符，以 `.` 结尾 |
| `icon` 是 GitHub 托管的**位图**（不收 svg） | ✔ `assets/icon-180.png` |
| `tarball` 是 `.tgz` | ✔ Release 附件 200 |
| **仓库创建满 1 天** | ⏳ 建于 `2026-12-08T12:09:02Z`，北京时间 **2026-12-09 20:09** 到点 |
| 发布包的 `repository` 指回本仓库 | ✔ `git+https://github.com/MrLiushimin/dsh-resource-nav.git` |

`filename` 要与 `url` 推出的 slug 一致 → `MrLiushimin__dsh-resource-nav.yml` ✔

CI 那条 `verify.yml` 已于 `01b120f` 转绿（此前 10 连红是测试写死了 Windows 的
Chrome 目录、而 Actions 跑 ubuntu）。
