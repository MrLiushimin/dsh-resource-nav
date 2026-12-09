# 发布到三个插件中心：逐步操作

三个「插件中心」不是同一个东西，读的索引格式相同（format 1），但收录方式完全不同。
下面按「你还要做什么」的顺序写。

---

## 0. 现在的状态（已经做完的）

| 项目 | 状态 |
| --- | --- |
| GitHub 仓库 `MrLiushimin/dsh-resource-nav` | 公开，topics 有 `dsh-plugin`，description 已填 |
| `v1.0.0` Release | 已建，附 `dsh-resource-nav-1.0.0.tgz`（784007 字节） |
| 代码推到 GitHub | `main` = `f64bcf7` |
| `npm` 包 | **还没发** —— 本机 `npm login` 未登录 |
| dshopen.org | 未提交 |
| awesome-dsh-plugin | 未提交，且**仓库创建满 1 天**才过 CI |

三个中心都要求「公开 npm 版本 或 固定 Git 提交」，所以最后一步一定是 npm 发布
（或者用固定提交先收录，等 npm 好了再切）。

---

## 1. 发布到 npm（必须先做）

```powershell
cd D:\workspace-exercise\deepseek\resource-nav
npm login --registry=https://registry.npmjs.org
npm publish --registry=https://registry.npmjs.org
node scripts/publish-check.mjs
```

三件事容易踩：

1. **`npm login` 要指定 registry**。你本机 `~/.npmrc` 的默认 registry 是
   `registry.npmmirror.com`（只读镜像，不能发布）。不写 `--registry` 会登错地方。
2. **公开发布不需要 `--access public`**：`package.json` 里已经有 `publishConfig.access: "public"`。
3. **`npm publish` 打印 `+ dsh-resource-nav@1.0.0` 不等于装得上**。新包名第一次发布
   有时只留下一个 `0.0.0-stage` 占位包，或者版本登记了但 tarball 还 404。
   `node scripts/publish-check.mjs` 查的才是产物：`dist-tags.latest` 是不是 1.0.0、
   版本有没有登记、tarball 能不能取到。它退出码 0 才算真发成功。
   如果它说 latest 是 `0.0.0-stage`，把**同一个版本再 `npm publish` 一次**。

镜像同步（国内用户默认走 npmmirror，它会缓存住那个空壳包）：

```powershell
curl.exe -X PUT https://registry.npmmirror.com/dsh-resource-nav/sync
```

### 如果不想在终端登录

去 <https://www.npmjs.com/settings/~/tokens> 建一个 **Granular Access Token**，
勾 `Read and write`、包范围选 `dsh-resource-nav`（或 All packages）。然后：

```powershell
npm publish --registry=https://registry.npmjs.org --//registry.npmjs.org/:_authToken=<token>
```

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

### 想先收录、npm 还没好？

dshopen 接受**固定 Git 提交**：填仓库地址 + 版本号 `1.0.0` + 完整 40 位 SHA
`13aa99c074cdde86161dcc1e5de7c01cb922c37c`（`v1.0.0` 那个 tag 的提交）。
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

- [ ] `npm login --registry=https://registry.npmjs.org`
- [ ] `npm publish --registry=https://registry.npmjs.org`
- [ ] `node scripts/publish-check.mjs` → 退出码 0
- [ ] 镜像同步：`curl.exe -X PUT https://registry.npmmirror.com/dsh-resource-nav/sync`
- [ ] dshopen Issue（用 `release/dshopen-issue.md`）
- [ ] 北京时间 20:09 之后提 awesome PR
- [ ] （可选）icon 转 png 传仓库，补 `icon:` 字段
- [ ] 收录后把徽章加进 `README.md` / `README_EN.md`
