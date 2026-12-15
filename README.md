# dsh-resource-nav · 资源导航

[![npm](https://img.shields.io/npm/v/dsh-resource-nav)](https://www.npmjs.com/package/dsh-resource-nav)
[![downloads](https://img.shields.io/npm/dm/dsh-resource-nav)](https://www.npmjs.com/package/dsh-resource-nav)
[![license](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

🌏 **中文** · [English](./README_EN.md)

给 DeepSeek Harness 用的侧栏入口：把**网址、文件、文件夹、应用、文本片段、命令**收进一棵
可无限嵌套的分组树里，打标签、搜索、拖着排序，点一下就打开。每个条目还能单独指定
「用哪个程序打开」，不必死守系统默认。

定位上更接近 Beekmark / 浏览器书签那种**固定导航看板**，不是 Raycast 的「唤起→搜索→执行」。
你看着它，一览无余，点一下就开。

![看板视图：左栏分组树，右侧资源卡片](dist/preview-board.png)

---

## 它是什么 / 不是什么

| 是 | 不是 |
| --- | --- |
| DSH 左侧栏常驻入口 —— 在会话旁边就能点开项目目录、参考网址、启动脚本 | 全局键盘启动器（那用 Raycast / PowerToys Run） |
| 混合收纳：网址 / 文件 / 文件夹 / 应用 / 文本 / 命令，一棵树里 | 只收网址的书签插件，或只收文件的书签插件 |
| 无限层级 + 标签 + 拖拽排序 + 置顶 | 文件管理器（删文件、重命名仍旧是资源管理器的活） |
| 每条资源可选「用别的程序打开」 | 内容索引 / 全文搜索（这里只搜标题、路径、备注、标签） |
| 单文件 JSON，可以整体导出、导入、放 git | 云同步服务 |

> 本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。

---

## 安装

### 第一步：装进 DSH

插件在 npm 上叫 `dsh-resource-nav`，两种装法选一个：

```powershell
# A. 从 npm 装（推荐，免构建授权，升级就是换版本号）
dsh plugin --profile desktop add dsh-resource-nav
# 或者装到 web profile（dsh web 用这个）
dsh plugin --profile web add dsh-resource-nav

# B. 从仓库源码装（想跟着改代码就用这个）
git clone https://github.com/MrLiushimin/dsh-resource-nav.git
cd dsh-resource-nav
dsh plugin --profile desktop add .
```

装完左侧栏出现「资源导航」一个入口。**host 侧新增的路由要重启才生效** ——
完全退出 DSH（关窗口不算，旧进程还占着端口），再重新打开。

**适配哪些 DSH**：`>=0.2.1-rc.5 <0.4.0`。0.2.1 / 0.2.2 是长期在用的版本；
0.3.0-alpha.1 与 0.3.0-rc.2 上实装跑过 —— 面板、服务端路由、客户端产物三条链路都通
（`docs/CHANGELOG.md` 里记了实测结果）。

### 第二步（可选）：把社区市场加成索引源

DSH 自带「发现」页可以添加 format-1 索引源，加上社区市场后就能在里面搜到、一键装：

- 开放插件市场 `https://dshopen.org/index.json`
- Awesome DSH Plugin 目录 `https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json`

路径：**插件 → 实验性插件 → 打开「自定义插件市场」→ 发现 → 添加索引源 → 粘贴地址**。

### 开发时用 link 安装（改代码即生效）

```powershell
# 本目录就是插件包，link 安装，改代码即生效
dsh plugin --profile desktop add link:D:\work\dsh-resource-nav

# pnpm 安装时会把它同时写进 profile 的 dsh.profile.bundles，DSH 热装载新的插入点 ——
# 实测不需要重启进程，装完就有。但 host 路由的变更仍然要重启。
```

两种宿主都支持，互不影响：

- **独立 DSH 插件**：后端前缀 `/resource-nav`，数据存 `%DSH_HOME%\resource-nav\state.json`。
- **工作台集合内**：集合把插件复制/链接进 `~/.dsh/workbench-hub/plugins/`，路由走
  `/workbench-hub/plugin/<id>/resource-nav`，数据被隔离到
  `~/.dsh/workbench-hub/data/<id>/plugin-home/resource-nav/state.json`。
  集合里那份和外面的那份是**两套数据**，这正是集合的设计前提。

放进集合：*添加工作台 → 填目录*，或
`POST /workbench-hub/hub/add-plugin {"entryPath":"D:\\work\\dsh-resource-nav"}`。

---

## 有什么

### 六种资源类型

| 类型 | 目标填什么 | 点一下做什么 |
| --- | --- | --- |
| 🌐 网址 | `https://…` | 用默认浏览器 / 你指定的浏览器打开 |
| 📄 文件 | 完整路径 | 用系统默认程序，或你指定的程序打开 |
| 📁 文件夹 | 完整路径 | 在资源管理器 / Finder / **你选的终端**里打开 |
| 🚀 应用 | exe / `.lnk` / bundle | 启动它，可以带参数 |
| ✎ 文本 | 任意文本，可以含图和换行 | 复制到剪贴板 |
| ⌘ 命令 | 一条或多行命令 | 在终端里执行，跑完窗口留着 |

任何条目都能覆盖自己的打开程序。可以从**真正装在这台机器上的应用**里挑，也可以自己手填命令；
挑过的下次会排到候选前面。

### 打开方式：默认程序之外，还能指定、能在终端里开

右键任意条目 →「用其它程序打开」，或者编辑时点「从已安装应用里选」。三类场景都覆盖：

- **项目 / 目录用 VS Code 打开**：选定 `Code.exe` 那一刻，它记住的是「这个条目用 VS Code 开」，
  **不会把条目类型改成「应用」**（早期版本会，于是你的文件夹悄悄变成了应用快捷方式）。
  目录交给 VS Code 时走的是它的 `--folder-uri`，不是当前目录参数 —— 后者在目录上会被忽略。
- **目录直接在终端里开**：候选列表里会有「命令提示符」「PowerShell」「Git Bash」「Windows Terminal」
  （装了才有）；macOS 上是「终端（系统自带）」「iTerm2」「Warp」…，Linux 认 `$TERMINAL` 再列
  GNOME Terminal / Konsole / kitty 等。开出来的是一个**看得见的终端窗口**，当前目录就是你点的那一条。
- **命令类型指定用哪个 shell**：默认跟随系统 —— Windows 取 `ComSpec`（就是 `cmd.exe`），
  macOS / Linux 取 `$SHELL`（`zsh` / `bash`），取不到才退回 `cmd.exe` / `/bin/sh`。
  也可以改选 PowerShell、Git Bash、iTerm2 之类。你在编辑框里写什么就原样交给它，
  `&&`、管道、`>` 重定向都按那个 shell 的语法来。

**多行命令**：命令类型是**多行文本框**，你写几行就存几行 —— 它会先落成一个临时脚本
（`.cmd` / `.ps1` / `.sh`）再交给 shell，所以多行天生成立，引号也不用你在任何一层做转义。
跨行 `&&`、多语句、`for` 循环都能写；`rem` / `#` 注释也照那个 shell 的规则生效。

**跑完窗口留着**，不会一闪就没 —— 这是命令类型最容易踩的坑（`ipconfig` 用 `cmd /c`
一秒结束，窗口跟着消失，看起来和「打不开」完全一样）：

| 平台 | 开窗方式 | 「留住」靠什么 |
| --- | --- | --- |
| Windows | `cmd /c start "" /D "<目录>" <shell> …` | `cmd /k`、PowerShell `-NoExit` |
| Windows（选了终端，如 wt） | 终端自己开窗，再由它拉起 shell | 同上 |
| macOS | `open -a <终端> <临时 .command>` | 脚本末尾 `exec` 一个交互式 shell |
| Linux | 终端 `-e` / `-x` / `--` 拉 shell | 同上 |

> 想让它**跑完就关**：Windows 在最后一行写 `exit`；macOS / Linux 不要写 `exit`
> （那只会结束脚本本身，收尾那段交互 shell 照旧会把你留在窗口里），
> 直接在右上角关窗就行。e2e 测试要拿退出码时用的是 `RNV_NO_KEEPALIVE=1`，
> 那时才跳过 macOS / Linux 的「别关窗」收尾。

**「用这一次」和「设为默认」是两回事**（这一版按用户反馈改的）：

- 右键菜单里挑一个程序 = **就用这一次**。不弹确认框、不改这条资源的默认打开方式，
  下次左键还是原来那个程序。挑过的程序会记住，下次排到候选前面。
- 只有**编辑 / 新增对话框**里挑程序才问「设为默认打开程序？」，因为那里改的会被保存。
- 设错了想回头：右键 →「↺ 改回系统默认程序」（在菜单外层，不用展开子菜单）。

> **这一版修掉的一个真 bug（控制台窗口不出现）**：`detached: true` 在 Windows 上等价于
> `DETACHED_PROCESS` —— 子进程既不继承父控制台，也不会被分配新的。于是 cmd / PowerShell /
> Git Bash 拿到一个**隐藏**控制台：进程活着、目录也对、命令也跑了，但屏幕上什么都不出现，
> 用户看到的就是「点了没反应」。实测同一份 PowerShell：`detached` 时
> `GetConsoleWindow()` 有句柄但 `IsWindowVisible = false`。
>
> 修法是**两层一起改**，少一层都不行：
>
> 1. 这类「要窗口」的计划改走 `cmd /c start "" /D "<目录>" <程序> <参数>`。空标题 `""`
>    和显式 `/D` 都是必须的：少了空标题，第一个带引号的参数会被当成窗口标题吞掉；
>    少了 `/D`，`start` 用的是 cmd.exe 自己的目录而不是你要打开的那个。
> 2. 那层 `cmd.exe` 自己**不能再带 `detached`**（见下面的 `consoleLaunch` 回传
>    `needsConsole`）。否则它也是 `DETACHED_PROCESS`，`start` 只能在隐藏控制台里造窗口
>    —— 光改第 1 点仍然什么都看不见。反过来，不 detached 时 Windows 会给 `cmd.exe`
>    新分配一个可见控制台，`start` 再由它派生目标窗口。
>
> 真机验收口径也踩过坑：只能数**可见的 `ConsoleWindowClass` 窗口**。`MainWindowHandle`
> 数不到控制台窗口（那窗口属于 conhost，不属于控制台进程）；Windows Terminal 会把新起的
> 终端收成**新标签页**，顶层窗口数不变；而且在有控制台的父进程里手工 A/B `detached`
> 一定「都能弹窗」，看不出差别 —— 必须在和自己一样**没有控制台**的宿主里验。

怎么判断「这台机器上到底哪些能当 shell」：候选分两类，判据不一样。

1. **shell**（吃一行命令字符串的）：`cmd.exe`、`powershell.exe`、`pwsh`、`bash`、`zsh`、
   `fish`、`sh` 这些。它们直接收 `-c` / `-Command` / `/c`，命令文本就是它的参数。
2. **终端**（能开个窗口、并把上面那个 shell 拉起来的）：Windows Terminal、ConEmu、
   mintty / Git Bash、GNOME Terminal、Konsole、iTerm2、Warp…… 它们自己不吃命令文本，
   但认「接一个可执行文件 + 参数」（`-e` / `-x` / `--` / `/cmd`，各家不一样）。
   所以命令类型里选终端走的是三层：**终端 → shell → 临时脚本**，shell 用系统默认那个。

认不出来的程序（**MobaXterm** 就是典型：它只认自己的 `-newtab` 之类，给它一条命令
它不会执行，也不在「终端接命令」的开关表里）不会进命令类型的候选，但会出现在
「用其它程序打开」的候选里 —— 那才是它该用的地方。

> 「选终端等于换了语法」是误解：选终端决定的是**在哪个窗口里跑**，语法由 shell 决定
> （选 shell 才是换语法）。选了终端时 shell 取系统默认那个。

### 候选是扫出来的，不是全盘搜的

「已安装的程序」只查这几处，**不扫盘**：注册表的 App Paths、常见安装目录、`WindowsApps` 里的
应用执行别名、`/Applications`（macOS）。扫一次约一秒，结果缓存一分钟 —— 所以绝大多数时候
点开候选就是立刻出列表，不会卡。

两个时机会自动重扫：装好这个插件第一次要候选时、以及 DSH 每次启动后第一次要候选时。
后一次是排在启动之后的预热（`apply` 里用一个 `setTimeout(0)` 排的，**不占启动时间**）——
所以「刚打开 DSH，第一次点目录」也是立刻出列表。
**刚装完新软件**（比如 Git Bash、Windows Terminal）不想重启 DSH 的话，设置页有一栏
「已安装的程序」，点「重新扫描已安装的程序」，它会告诉你这一扫认出了几个能打开目录的程序。

> 这一栏是 `POST rescan`，会清掉候选缓存并立刻重算。报出来的条数不是「装了多少软件」，
> 而是「有几个能用来打开目录」—— 因为那是最容易漏的一类：`wt.exe` 在 `WindowsApps` 里是个
> 0 字节的别名，只有 `lstat` 看得见，`exists` 会说不存在。

> **这一版修掉的一个真 bug**：App Paths 里 PowerShell 登记的是
> `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`，带 `%VAR%`。
> `execFile` 不认 `%VAR%`，直接 `ENOENT` —— 表现就是「选 PowerShell 打开目录，点了一下没反应」。
> 现在产出候选时展开一次，`buildOpenPlan` 拿到旧记录时再兜一次，两层都过了。

> **已知限制**：Linux 没有「已安装应用」扫描，终端候选靠 `$TERMINAL` + 一份常见终端清单
> 推导，桌面环境太冷门时会一个都认不出来（那时命令会退回「不进终端、直接起 shell」）。
> macOS 的终端候选按 `/System/Applications/Utilities` 与 `/Applications` 里的
> `.app` 存在性来判，手工装到别处的（比如自定义前缀的 Homebrew 装的 kitty）认不出来，
> 这时可以用「用其它程序打开」自己填。

### 九个默认分组 —— 能删，也能补回来，但绝不动你自己的东西

全新的库打开就有 **项目 / 工具 / 书签栏 / 目录 / 文件 / 文本 / 常用网站 / 备用 / 命令**，
新用户不至于对着空树发愣、不知道「分组」是干什么的。三条规矩让它安全而不烦人：

- 它们是**普通分组**，没有系统标记、没有特权。想删就删。
- 删掉之后不会在下次读盘时长回来。只有空库，以及你显式点「还原默认分组」才有。
- **名字跟着界面语言走**：中文界面叫「目录」，切到英文就显示 `Folders`。判断依据是
  「最外层 + 名字恰好是某个预设的中/英文名」——所以老库里那些手动建的同名分组、
  以及从别处导入的库，也会跟着翻。你自己改过名的分组不会被翻译（那已经不算预设了）。
- 「还原」**只补缺的那几个**，已经存在的一个字段都不改（按 id **或**「同父同名」判重）。
  你改过的名字、换过的图标，还原不会悄悄改回去 —— 这才是它敢被点第二次的原因。

### 分组、标签、搜索、视图

无限嵌套；拖拽可以在组内排序，也可以拖进别的组；有置顶；每个分组的折叠状态会被记住；
搜索框看标题、路径、备注、标签。选中父分组时，右侧**按子分组分段**显示整个子树 ——
拍平成一列会让人分不清哪条属于哪个子组。

![列表视图](dist/preview-list.png)

![左栏四层嵌套](dist/preview-node.png)

![左栏搜分组](dist/preview-side-search.png)

批量操作（改标签、移动、删除）走多选，不另开一套弹窗。查重会拦住同一个目标被悄悄存两份。
排序可以按手动顺序（你拖出来的），也可以按最近打开。

### 富文本，零依赖

文本条目能放图、能多行。这里没有任何 markdown 库，也没有富文本编辑器包：
客户端 bundle 是一个 `new Function(source)` 加载的裸脚本、没有模块系统，
第三方编辑器从一开始就不可能。于是图存在后端、按内容哈希命名，
正文里写 `![alt](asset:<16 位 hex>.png)`；编辑器**故意**保留 `<textarea>`，
白拿系统级撤销重做和输入法行为。

右键给你「复制成整段图」（给会剥掉 HTML 的软件用）、「复制富文本」（给能识图的软件用）、
「看全文」；而普通左键始终是「点一下就复制」。

### 导入导出：绝不粗暴覆盖

- **全量备份** —— 整个库一个 JSON。
- **挑着导出** —— 勾分组（连同整棵子树）和/或单条资源。没勾的子分组不会被丢掉，
  会被提到最外层，并且**计数告诉你发生了这件事**。
- **导入** —— 先出一份「只算不写」的预览，然后逐条决定：**跳过 / 覆盖 / 改名新增**
  （`X (2)`，和资源管理器复制文件一个逻辑）。「同名分组合并」是勾选项，且只在同一个父下生效。
- **浏览器书签** —— 直接读 Chrome / Edge / Brave 的 `Bookmarks` 文件（多 profile、
  可一次选多份），也可以粘一份书签 HTML。里面的目录结构就是分组树；父分组选或不选都行。
- **导出成书签 HTML** —— 真正的 `Bookmarks` 兼容文件，文件夹与条目按树里的顺序混排，
  往返一趟不会打乱任何顺序。

### 界面语言

三档：**跟随 DSH**（默认 —— DSH 是中文就是中文，它切英文面板也跟着切）、**中文**、**English**。
界面上每个字符串、每条报错、每句提示都走字典。你自己起的分组名永远不会被翻译。

### 数据安全上的刻意设计

- 一个 JSON 文件，只走一条序列化的写入路径；读盘时逐字段修复而不是抛错。
- 浏览器的 `Bookmarks` 文件**只读，永不写回** —— 浏览器自己带着 checksum、运行时整份重写，
  往那儿写一次就可能把书签全弄没。
- 书签导入接口只接受它自己扫描返回过的路径；这条断言就是它不当「任意文件读取器」的唯一防线。
- 图片按内容寻址，名字过严格正则；**刻意不收 SVG**（它是能带脚本的 XML）。
- 会清空资源库的脚本必须先导出到 `backups/` 再停下，还得显式加 flag 才继续。

### 安装验证用的四个只读端点

生态里的安装验证（dsh.so 的「L5 安装已验证」）会在沙盒里真启动一次 DSH，
然后拿 `ping` / `health` / `metadata` / `fixture` 这四个名字探一探插件认不认。
本插件按这个口径接了：

```
GET  /resource-nav/ping      → {"pong":true,"name":"dsh-resource-nav","version":"…"}
GET  /resource-nav/health    → {"ok":true}
GET  /resource-nav/metadata  → {"name":…,"version":…,"route":…,"types":[…],"platform":…,"schemaVersion":…}
GET  /resource-nav/fixture   → {"fixture":true,"empty":true}
```

因为探针怎么发请求由站点说了算、我们改不了它，这四条额外容忍几种无害姿态：
`HEAD` 也算（「先 HEAD 探活、再 GET 取 body」很常见，而 HEAD 被 401 挡回去
在站点那边会记成「无响应」，与真失败没法区分）、名字不分大小写（`Ping` / `PING`
都认）、带查询串、带或不带尾部斜杠，都应答。

这四条**在鉴权之前**应答，因为沙盒里的探针是裸 HTTP、拿不到会话 cookie。
代价被刻意钉死在「一张常量身份卡」：不读存档、不列目录、不写任何文件 ——
`fixture` 也不会去造测试数据（那等于把一次验证变成用户库里的脏数据）。
其余每一条路由的鉴权一个字节都没放宽；测试里专门断言了
「冒烟过 ≠ `state` 放行」，以及 `constructor` / `__proto__` 这类原型链名字
不会被冒烟放行（直接取下标会让 `SMOKE['constructor']` 拿到 `Object` 的构造函数）。

---

## 截图

![条目右键菜单](dist/preview-menu-item.png)

![分组右键菜单](dist/preview-menu-node.png)

![编辑器里从已安装应用里挑](dist/preview-app-picker.png)

`dist/smoke.png` 与 `dist/smoke-hub.png` 由 `scripts/smoke-ui.mjs` 与
`scripts/smoke-ui-hub.mjs` 自动产出。

---

## 数据与隐私

一切都在本机。插件不加任何网络请求、没有埋点、不发模型请求。它只读：自己的 `state.json`、
旁边的 assets 目录，以及 —— **只在你明确点「导入浏览器书签」时** —— 浏览器 profile 里的
`Bookmarks` 文件。关掉插件这些文件一个字节都不动，只是侧栏入口消失。

---

## 边界与已知限制（如实说明）

- 只索引标题、路径、备注、标签，不读文件内容，所以没有全文搜索。
- 不碰文件本身：不删、不改名、不移动，只做「打开」。
- 应用条目依赖平台。Windows 上 `.lnk` / `.exe`；macOS 的应用扫描是另一条代码路径、
  练得少；Linux 根本没有「已安装应用」扫描。
- 层级不设上限，但几千个节点之后渲染会变慢。
- 打开动作由宿主机带着你的用户环境执行 —— 放进来的一切都能一键启动。
  这是功能，同时也是风险。
- **打开 Electron 应用（VS Code、Slack、Discord、Notion 等）曾经是坏的**：
  DSH 自己是 Electron 宿主，环境里有 `ELECTRON_RUN_AS_NODE=1`，子进程看见它就把自己降级成
  纯 Node，表现是「点了没反应」或「报 Cannot find module」。现在所有 `ELECTRON_*` 变量都
  不传给用户程序了。如果你在旧版本上遇到过，升级即可。

---

## 开发

这条流水线刻意比 workbench-hub 那套快得多（那边 191 套 / 4827 项 / 200 秒，
还要起 Electron 做 CDP）。这里绝大多数改动的错误层次是「逻辑算错了」和「契约写错了」，
这两层根本用不到浏览器：

```powershell
node scripts/dev.mjs          # 全绿约 13 秒：静态契约 + 665 个用例
node scripts/dev.mjs --watch  # 改文件自动重跑
node scripts/dev.mjs --live   # 加上打真 DSH 的 HTTP 探测
node scripts/build-client.mjs # dist/client.src.js -> dist/client.js（含语法与契约检查）
node scripts/build-host.mjs   # src/**/*.js -> dist/host.js（单文件后端产物）
node scripts/verify.mjs       # 只跑静态契约（约 60ms）
node scripts/test.mjs         # 只跑逻辑测试
node scripts/smoke-ui.mjs     # 真浏览器点一次独立插件
node scripts/smoke-window.mjs # 真桌面点一次命令类型，数屏幕上到底有没有窗口
node scripts/shots.mjs --keep # 拿你库里的真实内容重拍预览图，一个字都不改
```

`smoke:window`（`scripts/smoke-window.mjs`）是唯一一条**必须在真桌面上跑**的验证：它按
「点之前一次可见窗口快照、点之后一次」的前后差判「窗口真的开了」，再用一个标记文件判
「命令真的跑了」。别的脚本都读不到「窗口可不可见」这件事 —— 这一条前后误红两次、误绿一次，
判据为什么是现在这样，写在脚本开头，改之前先读。只在 Windows 上跑，非 Windows 直接跳过。

四层，从便宜到贵：纯函数（不起进程）、进程内直调路由 handler（假 `req`/`res`，不监听端口）、
用迷你 React 在 Node 里测界面**逻辑**、以及只有两个 Playwright 脚本证明面板真能挂载 ——
别的都不允许为了浏览器付费。

这页是主 README（中文）；英文版见 [`README_EN.md`](./README_EN.md)。
每个版本改了什么、为什么改，见 [`docs/CHANGELOG.md`](./docs/CHANGELOG.md)。
长篇工程笔记（测试分层、为什么不用 `node --test`、会动数据脚本的安全门、
一个查了很久的缓存 bug）放在发布包外面，不随 npm 包发出去。

---

## 许可

MIT © 2026 MrLiushimin，见 [LICENSE](./LICENSE)。
