# 发布状态与剩余动作

这份文件回答一件事：**现在到哪一步了，还剩什么要做。**

> 上一版（讲 token 缺 2FA 豁免、怎么发 1.0.0）已经整份过期，删掉了。
> 那些步骤只对「第一次把包发到 npm」有意义，而那件事早就做完了 —— 现在是 OIDC 自动发布。

---

## 0. 现状（2026-12-12）

| 项目 | 状态 |
| --- | --- |
| npm 包 `dsh-resource-nav` | **已发布 `1.0.4`**（`latest`），带完整 `dshWorkshop` 清单 |
| GitHub Release | `v1.0.0` / `v1.0.1` / `v1.0.2` / `v1.0.3` / `v1.0.4` 五条都在，各附一个 `.tgz` |
| GitHub 仓库 | <https://github.com/MrLiushimin/dsh-resource-nav>，公开，topics 含 `dsh-plugin` |
| awesome-dsh-plugin | **PR #21974** 已提，open；`Submission gate` 已 **success**（2026-12-10），等合并 |
| dsh-plugin-index（dshopen） | **Issue #1050** 已提，open，等人工复核 |
| OMDSH Hub | **Issue #190** 已提，open，等人工复核 |
| dsh.so | 归档里有记录，但 `installTest.state = stale`：实测的是 **v1.0.0 @ dsh 0.2.3-alpha.4**，结论 `L5 failed`。**1.0.4 起补了白名单冒烟动作（见下）**，等它按新版重测 |
| plugin.dshx.dev | **整站数据停在 2026-11-18**，比本仓库的 `created_at`（2026-12-08）还早，所以搜不到。按 GitHub topic 自动采集，等下一轮 |
| dshplugin.store | 首页写 `synced 2026-12-05` / 35426 仓库，同样早于建仓。它按 **GitHub `dsh-plugin` topic** 同步，等下一轮 |

### 1.0.4 为什么值得发：L5 的接口名

dsh.so 的「L5 安装已验证」口径原文是：沙盒里真启动 dsh，
「执行**白名单内的受限冒烟动作（`ping` / `health` / `metadata` / `fixture`）**、
web 启动就绪、HTTP 可访问、插件清单 active」。

这四个名字我们原来**一个都没接** —— 探针打过来全是 `404 没有这个接口：ping`。
插件本身是好的，是没接这个话。1.0.4 接了，并且：

- 四条都在**鉴权之前**应答（沙盒探针是裸 HTTP，没有会话 cookie）；
- 回的只有常量身份卡：不读存档、不列目录、不写文件；
- `fixture` **不造测试数据**（否则一次验证会往用户库里塞脏数据）；
- 其余路由鉴权一个字节没放宽。

对应测试在 `test/host.routes.test.js` 的 `##smoke-actions` 一节。


发布方式已改成 GitHub Actions + npm Trusted Publishing（OIDC），**不需要任何长期 token**。

---

## 1. 发一个新版本

```bash
# 1) 改 package.json 的 version（package-lock.json 里两处 version 也要跟着改）
npm run typecheck && npm run build && npm run test:ci && npm run verify

# 2) 提交并打 tag
git add -A && git commit -m "chore(release): x.y.z"
git push github main
git tag vX.Y.Z && git push github vX.Y.Z
```

剩下由 `.github/workflows/publish.yml` 完成，并自动生成 provenance 签名。

**注意 `git push` 的远程名**：`origin` 是私有 Gitea，`github` 才是 GitHub。
写成 `git push origin <tag>` 会把 tag 推到 Gitea 上去。

**注意 GitHub 走哪条通道**（2026-12-10 实测）：HTTPS 已经完全不通 ——
`https://github.com:443` 直接连不上（`Failed to connect ... after 21035 ms`），
而 `https://api.github.com` 却是 200，所以「curl 能通」不代表 git 能推。
`github` remote 已经改成 **SSH over 443**：

```
ssh://git@ssh.github.com:443/MrLiushimin/dsh-resource-nav.git
```

这条通道实测可用（`ssh -T -p 443 git@ssh.github.com` → `Hi MrLiushimin!`）。
用法不变，还是 `git push github main` / `git push github vX.Y.Z`。
API 侧（建 issue、读 check-runs、改 fork 文件）用 `gh api`；
**不要用 `git credential fill`** —— 它在本机会挂住几分钟不返回，把所有调用它的
脚本一起卡死。

### 两个已经踩过的坑

1. **`npm publish` 退出码 0 之后，registry 还要好几分钟才登记这一版。**
   发 1.0.2 时实测：publish 步 `04:27:29Z` 退出 0，registry `04:33:37Z` 才登记，隔了 6 分钟。
   CI 里的自检 `scripts/publish-check.mjs --wait 600000` 已把上限放到 10 分钟。
   **别把「自检报红」直接当成没发出去** —— 先看 registry 上的登记时间戳。

2. **tag 必须打在「带完整 package.json」的那个 commit 上。**
   1.0.1 就是这么错的：`dshWorkshop` 清单是 `b5b45ff` 加的，晚于 `v1.0.1` 那个 tag，
   而 npm 的 tarball 由 CI 按 tag 构建 —— 于是仓库里有、发出去的包里没有。
   改完 `package.json` 一定要**先 commit 再打 tag**。

---

## 2. 三个插件中心，各自的状态

三个中心的收录方式完全不同，别混着看。

### awesome-dsh-plugin（PR #21974）

- 提交方式：改 `data/plugins/<owner>__<repo>.yml` 提 PR（`release/` 里留了一份底稿）
- **当前只差一条**：`repository is 0.8 days old (needs 1)`
- 它由 `regate.yml`（`cron '19 */6 * * *'`）自动重跑，`aged` 规则要求**距上次 gate 判定满 24 小时**
- ⚠️ **不要重提、不要 push、不要关了重开** —— 那只会把时钟重置，重新开始等一天

### dshopen.org（Issue #1050）

- 提交方式：开 issue，正文按模板填清单
- 现状：open、无 label、0 评论，**纯人工复核**，只能等

### OMDSH Hub（Issue #190）

- 提交方式：开 issue，正文放 `omdsh-workshop-submission/v2` JSON
- 现状：open、无 label、0 评论，**纯人工复核**，只能等
- 清单契约（`scripts/workshop-manifest-lib.mjs`）有三条硬规则，写错了投稿会被拒：
  1. `adapter` 必须是 `third-party`（写 `harness-cordis` 会被拒）
  2. 非静态协议必须声明 `capability{id,kind,invocation,expected}`
  3. `install.mode === 'guided'` 时必须 `failurePolicy: 'manual'`

---

## 3. 那些不用投的地方

下面这些**全是镜像或自动抓取**，投了也没用（也不用管）：

| 站点 | 怎么来的 |
| --- | --- |
| `awesome-dsh-plugin.com` / `dshmarket.com` / jsDelivr 上的 `dsh-plugin-catalog` | 同一份 7986 条索引的三个镜像 |
| `dsh-plugin.com` | 靠 GitHub `dsh-plugin` topic 自动扫 |
| `cj.codexve.cn` | 靠 npm 包的 `dsh.bundle.patch` 字段自动扫 |

也就是说：**只要 GitHub 仓库有 topic、npm 包有 `dsh.bundle.patch`，这几家会自己收录**，
不需要打招呼。`deepseekagent.io` 已不可访问，不用管。

---

## 4. 本机环境提醒

- GitHub API 只有 `curl.exe --noproxy "*" --ssl-no-revoke` 能通；走 `127.0.0.1:7890` 代理会连接重置
- 普通站点和 npm registry 相反：**要带** `--proxy http://127.0.0.1:7890`
- 本机 `npm whoami` 常年 `ENEEDAUTH`，这是**预期的**（凭据只在 CI 里），不代表发布坏了
- 本机 `~/.npmrc` 的 registry 指向 npmmirror，**不要在本机直接 `npm publish`**
