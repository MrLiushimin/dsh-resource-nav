# 更新日志

版本号是 `MAJOR.MINOR.PATCH`。这里只写**用户能感知到的变化**，不写内部重构。

## 1.0.10 — 2026-12-15

修的是 **DSH 0.3 的一次宿主接口变更**：`connection.requestRejection` 被移除，插件路由的鉴权改由
WebServer 自己按 `auth` 契约做（路由默认 `required`，放行后把已认证的 `peer` 作为 handler
第三参传进来）。原来插件一装到 0.3 上，路由注册时找不到 `connection`、每个请求都回 403，
面板里什么都读不出来 —— 用户看到的就是「更新 DSH 之后我的插件报错/打不开」。

### 新旧宿主都按对方认识的方式说话

- **旧宿主（0.2.x 及更早）**：`connection.requestRejection` 还在，照旧走它；注册参数不带 `auth`。
- **新宿主（0.3+）**：注册时带一个 `auth` 选择器 —— 四个冒烟常量（`ping` / `health` /
  `metadata` / `fixture` 的 GET/HEAD）走 `anonymous`，其余全部 `required`；handler 里没有
  `peer` 一律 403（宿主就算将来不再鉴权也不放行）。
- 运行时能力探测决定走哪条：`typeof ctx.get('connection')?.requestRejection === 'function'`。
  不写死版本号比较 —— 版本号只表达兼容范围，行为看宿主实际给了什么。
- `engines.dsh` 仍是 `>=0.2.1-rc.5 <0.4.0`，兼容列表补上 `0.3.0-rc.2`（当前实装跑过的版本）。

## 1.0.9 — 2026-12-15

1.0.8 发出去之后又修了几处**只有真机上点一次才看得见**的问题。这一版没有新类型、
没有新配置项，全是「点了还是不太对」的收尾。

### Git Bash：窗口不再一闪就没

1.0.8 让命令真的开出窗口了，但**指定 Git Bash** 时窗口起来、脚本读完就退，
窗口跟着关掉 —— 看起来还是「点了没反应」。POSIX shell 没有 cmd 的 `/k`、
PowerShell 的 `-NoExit` 那种「跑完留窗口」开关（`-i` 不接受命令文本），
所以现在在脚本末尾 `exec` 一个交互式 shell，让窗口有个活着的进程撑着：

```sh
# rnv:keep-alive —— 命令跑完停在这个窗口里。
if [ -z "$RNV_NO_KEEPALIVE" ]; then exec "${RNV_LAUNCH_PROG:-${SHELL:-sh}}" -i; fi
```

`RNV_NO_KEEPALIVE=1` 是逃生阀：e2e 测试要的是「命令跑完就退、拿得到退出码」，
设了就跳过收尾（否则测试永远等不到回调）。

### 选了哪个终端，就用哪个终端开

以前选了 iTerm 也还是弹系统 Terminal、选了 GNOME Terminal 也还是
`x-terminal-emulator` —— 选择区白选。现在「终端」是**一层**，组成
「终端 → shell → 脚本」三层交给它：`wt` / `cmd` / PowerShell / Git Bash / iTerm2 /
Warp / kitty / konsole / gnome-terminal / xfce4-terminal 各按自己的参数接。

### 默认终端和默认 shell 跟随系统

- **默认 shell**：Windows 取 `%ComSpec%`（拿不到才退回 `System32\cmd.exe`，且永远返回绝对路径 —— 裸 `cmd.exe` 在 PATH 被裁过的环境里找不到），
  macOS / Linux 取 `$SHELL`。不再写死 `/bin/sh`。
- **默认终端**：macOS 认 `TERM_PROGRAM`（iTerm2 / Warp / Alacritty / kitty / WezTerm /
  Hyper / Ghostty），取不到才回系统 Terminal；Linux 认 `$TERMINAL`，
  取不到才依次退 `x-terminal-emulator` / `gnome-terminal`。

  macOS 这条要认**两件事**才算真的生效，缺一件都白搭：`TERM_PROGRAM` 的值
  （iTerm2 写 `iTerm.app`、Terminal 写 `Apple_Terminal`、Warp 写 `WarpTerminal`）
  跟 `/Applications` 里的 App 名不是一回事，得先映射成真名；映射出来的 App
  还得确认真的装着 —— `open -a` 对不存在的 App 直接报错、什么都不发生，
  用户看到的就是「点了没反应」。两件都过了才用它，否则退系统 Terminal。

### 命令正文里的 Windows 路径自动补引号

`cd 'D:\Program Files'` 这类带空格的路径，以前要么按空格被 cmd 切词、
要么在 Git Bash 里反斜杠被当成转义符（`\P`、`\x` 全被吃掉）。现在按 shell 家族
分别补引号：cmd 补一对，PowerShell 走 `& "…"`，POSIX 家族补双引号并保住反斜杠。

### 验收方式：`npm run smoke:window`

真桌面上点一遍（默认 / 命令提示符 / Windows PowerShell / Git Bash / Windows Terminal），
判据是两条，缺一不可：**A 命令真的执行了**（唯一标记文件写出来了）、
**B 屏幕上真的多了一个可见窗口**（点击前后各枚举一次顶层可见窗口，取新增的 `hwnd`）。

为什么不是「按进程找窗口」：控制台窗口属于 `conhost.exe` / `WindowsTerminal.exe`，
不属于我们 spawn 的 `cmd.exe`；`start ""` 故意传空标题；按命令行子串找还会命中
探针自己的命令行、把 DSH 宿主窗口算成「这次开的」—— 三条都误判过，判据写在
`scripts/smoke-window.mjs` 顶部，别再凭感觉改。

## 1.0.8 — 2026-12-14

这一版主要是把「命令」这个类型从**看着能点、点了没反应**修成真能跑，顺带把 Mac /
Linux 上的终端找全、让默认分组名跟着界面语言走。

### 命令类型：点了真的有窗口，多行也能写

之前三条路（默认命令行 / 指定 PowerShell / 指定 Git Bash）**都是点完什么都不发生**。
命令其实执行了 —— 只是被当成后台进程起了，没给它窗口，所以你看不见。现在：

| 场景 | 之前 | 现在（1.0.8） |
| --- | --- | --- |
| 默认命令行 | 没有窗口，像没反应 | 弹一个 cmd 窗口，`/k` 留在提示符上等你看输出 |
| 指定 PowerShell | 同上 | 弹 PowerShell 窗口，`-NoExit` 留在提示符上 |
| 指定 Git Bash | 同上 | 弹 Git Bash 窗口 —— **但脚本读完就退，窗口跟着关**（见下） |

> Git Bash 那条这一版**没修完**：POSIX shell 没有 `/k`、`-NoExit` 这种开关，
> 窗口会一闪就没，看起来和「打不开」一样。收尾要在脚本末尾 `exec` 一个交互式
> shell，那条改动在这一版之后。**用 Git Bash 请等「未发布」那一节的内容。**

编辑器里的命令框也从**单行**变成**多行**：一段命令经常是 `cd /d D:\xxx` 换行再
`npm run dev`，原来回车被当成「确认」，只能写一行。现在可以写多行，按你选的终端
一次性交给它执行。

另外顺手修了一个只在**路径带特殊字符**时才犯的毛病：文件夹或程序路径里有 `&`、`^`、
`%`、`|` 这类 cmd 元字符（比如 `D:\a & b\`）时，命令串会被 cmd 拆散，报「'h' 不是
内部或外部命令」。现在路径改走环境变量传，不再参与命令解析。

### Mac / Linux：终于有终端候选了

以前「用其它程序打开」在 Mac 上一片空白 —— 终端候选表整张是给 Windows 写的，
非 Windows 直接返回空数组。现在：

- **macOS**：Terminal 排第一（系统自带，一定有），然后 iTerm / iTerm2 / Warp /
  Alacritty / kitty / WezTerm / Hyper / Ghostty，**只列真的装了的**。
- **Linux**：认 `$TERMINAL`，再依次找 ptyxis / kgx / gnome-terminal / konsole /
  xfce4-terminal / tilix / terminator / alacritty / kitty / wezterm / xterm。
- **默认 shell 跟随系统**：Windows 取 `%ComSpec%`（拿不到才退回 `System32\cmd.exe`），
  mac / Linux 取 `$SHELL`。不再写死 `/bin/sh` —— 你日常用什么，命令就在什么里面跑。

> 候选表是这一版补的，但**「命令」类型开窗那一支还是写死的**：mac 一律
> `open -a Terminal`、Linux 一律 `x-terminal-emulator` —— 在候选里选了 iTerm 或
> GNOME Terminal，命令还是弹系统默认那个（选目录「在终端里打开」不受影响，
> 那条走的是候选）。跟随 `$TERMINAL` / `TERM_PROGRAM` 的那层同样在
> 「未发布」那一节。

### 默认分组名跟着界面语言切换

以前预设分组名是**建库那一刻**定死的：中文界面建的库，切到英文界面还是「项目 / 工具 /
书签栏」。现在读出来的时候按当前语言解析，英文界面就是 Projects / Tools / Bookmarks /
Folders / Files / Snippets / Sites / Spare / **Commands**。

两个边界守住了：

- **存档里不改**。界面语言是请求属性、不是数据属性 —— 两个人共用一个库、一个中文界面
  一个英文界面，不会互相覆盖对方看到的字。
- **你改过名的绝不碰**。把「项目」改成「我的项目」，切英文也还是「我的项目」。

### 新增「命令」默认分组

新库自带的分组从 8 个变 9 个，多一个「命令」（英文界面是 Commands）。
老库不会自己多出来 —— 要的话在设置里点「恢复默认分组」。

## 1.0.7 — 2026-12-12

修 README 里一处**渲染坏了**的地方：1.0.0 到 1.0.6 的所有版本，两份 README 的
「开发时用 link 安装」小节都多出半段代码块 —— 第一个围栏在注释后关上了，
紧接着又是两行注释 + 同一条 `dsh plugin add link:` 命令 + 一个孤立的收尾围栏。

你看到的后果是：那两行注释被当成标题渲染，紧跟其后的「两种宿主都支持」列表
被吸进代码块里变成一份灰色代码；而 GitHub / npm 页面上本来应该只有一段可复制的命令。

现在两份 README 各删掉重复的 7 行（共 14 行删除），围栏重新配平。**功能一行没动**，
纯文档。

## 1.0.6 — 2026-12-12

把兼容范围扩到 DSH 0.3.0，并且是真装上跑过一遍才写的。

以前 `engines.dsh` 写的是 `>=0.2.1-rc.5 <0.3.0` —— 意思是「0.3 没测过，别装」。
这次在 0.3.0-alpha.1 上做了一次沙盒实装，**三条链路全通**：

| 链路 | 实测 |
| --- | --- |
| 服务端路由 | `GET /resource-nav/ping` → `200 {"pong":true,...}` |
| 客户端产物 | 265 KB 的 `client.js` 正常下发，开头是 `window.__ModuleLoader__.load({ id: 'dsh-resource-nav' …` |
| 面板注册 | 首页的 `__DSH_BOOT__` 里有 `{"id":"dsh-resource-nav","url":"plugins/??dsh-resource-nav/client.js&rev=…"}` |

所以 `engines.dsh` 改成 `>=0.2.1-rc.5 <0.4.0`。**没有改任何代码**——0.3.0 上它本来就能跑，
拦住你的只是这行自缚的版本上限。等你哪天真升到 0.3，不会再看到「版本不满足」的白眼。

一处需要你知道的行为差异：0.3.0 的 Web 服务给插件路由加了一道**强制鉴权栅栏**，
没带会话 cookie 的裸请求一律 `401 unauthorized`。本插件的面板在浏览器里本来就带着 cookie，
不受影响；受影响的只有「拿 curl 裸打接口」这种调试手段 —— 那是宿主收紧了，不是插件变了。

## 1.0.5 — 2026-12-12

补上 1.0.4 漏掉的三种探测姿态。

1.0.4 接上了安装验证要的四个冒烟动作，但只在「GET、全小写、带尾部无斜杠」这一种
形态下成立。真机边缘测试（把 handler 挂到真的 HTTP 服务器上，逐个形态打）发现：

| 探针这样发 | 1.0.4 的表现 | 后果 |
| --- | --- | --- |
| `HEAD /resource-nav/ping` | **401 未授权** | 站点记成「无响应」，与真失败无法区分 |
| `GET /resource-nav/Ping` | **401 未授权** | 同上 |
| `GET /resource-nav/PING?x=1` | **401 未授权** | 同上 |

现在这三种都应答 200，回的是同一张常量身份卡。1.0.4 里已经能过的形态
（带查询串、带/不带尾斜杠）依然照常。

顺带收紧一处：冒烟名字改成先正规化再 `Object.hasOwn` 查表。直接取下标会让
`SMOKE['constructor']` 沿原型链拿到 `Object` 的构造函数（**真值**），
等于把一个攻击者可控的名字变成 200；新加的测试逐个断言
`constructor` / `toString` / `__proto__` / `hasOwnProperty` 仍然被 401 挡住。

安全边界没有任何变化：仍然不读存档、不列目录、不写文件，`fixture` 仍然不造数据，
其余每条路由的鉴权一个字节没放宽。

## 1.0.4 — 2026-12-12

接上了生态安装验证要的四个只读端点。

生态里的安装验证（dsh.so 的「L5 安装已验证」）会在沙盒里真启动一次 DSH，
然后拿 `ping` / `health` / `metadata` / `fixture` 这四个名字探一探插件认不认。
本插件原来一个都没接，所以探针打过来全是 `404 没有这个接口：ping` ——
插件本身是好的，只是没接这个话。

现在这四个都有：

| 端点 | 回什么 |
| --- | --- |
| `GET /resource-nav/ping` | `{"pong":true,"name":…,"version":…}` |
| `GET /resource-nav/health` | `{"ok":true}` |
| `GET /resource-nav/metadata` | 名字 / 版本 / 路由前缀 / 支持的类型 / 平台 / 数据格式版本 |
| `GET /resource-nav/fixture` | `{"fixture":true,"empty":true}` |

四条都**在鉴权之前**应答 —— 沙盒里的探针是裸 HTTP，拿不到会话 cookie。
代价被刻意钉死在「一张常量身份卡」：

- 不读你的资源库，回包里没有一条你的数据（测试里放了一条 `SECRET-NAME`，
  逐个端点断言它不出现）；
- 不列目录、不写任何文件（打完四个动作，`state.json` 的 mtime 不变）；
- `fixture` **不造测试数据** —— 那等于把一次验证变成你库里的脏数据；
- 其余每条路由的鉴权一个字节都没放宽，测试专门断言「冒烟过 ≠ `state` 放行」。

如果你的库本来就好用，这版**不改变任何已有行为**，只是让外部验证能过。

## 1.0.3 — 2026-12-10

修的是「有些目录用终端打开会报错、或者打开的目录不对」。

根因：目录和程序路径原先被**拼进一条 shell 命令**（`start "" /D <目录> <程序>`），
而 Windows 的合法目录名里本来就能出现 cmd 的元字符 —— 它只禁止
`\ / : * ? " < > |`，`& ^ % ( ) !` 全都是允许的。实测：

| 你的目录是 | 现象 |
| --- | --- |
| `D:\a & b\demo` | `'h' 不是内部或外部命令` |
| `D:\x^y\demo` | 报目录不存在（`^` 被当转义符吃掉） |
| `D:\lit%USERNAME%dir` | **已经加了引号**，`%USERNAME%` 照样展开成用户名 |

**加引号没用，转义也没用** —— cmd 的元字符解析发生在引号之前。所以这版的做法是
让路径根本不进命令串：目录、程序、每个参数都走环境变量（`RNV_LAUNCH_DIR` 等），
命令串里只剩 `"%RNV_LAUNCH_DIR%"` 这种引用。cmd 展开环境变量拿到的是参数值本身，
不再当元字符解析。

带给你的实际变化：

- `&`、`^`、`%`、`(`、`)` 出现在目录名里**不再出事**；
- 一个目录里要打开的程序名带空格、带元字符，也不出事；
- 只有一个例外且无法绕过：**`%` 仍然要展开**。如果你真想打开一个名字里就带
  `%USERNAME%` 字面量的目录，Windows 没有干净办法区分「字面量」和「变量」——
  但这类目录本来也极少见，而且现在至少**不会打开错的地方**（以前会静默打开
  别的目录）。

维护者 polang233 在插件索引复核时点名要求的就是这一条（原话：新版请将目录
作为独立参数传给终端，避免把文件夹路径拼进 shell 命令）。

## 1.0.2 — 2026-12-10

这一版**没有改任何功能**，只修一个发版失误：`1.0.1` 打进 npm 的那个包里**没有 `dshWorkshop` 清单**。

原因是清单（`b5b45ff`）加进来的时间晚于 `v1.0.1` 那个 tag，而 npm 的 tarball 是 CI 按 tag 构建的 —— 于是仓库里有、发布出去的东西里没有。

后果不是「少了个字段」这么轻：从 OMDSH Hub 装插件时读的就是这份清单，npm 上没有它，意味着**任何人 `npm install dsh-resource-nav` 拿到的包都不带安装声明**，只能靠手工配置，和投稿 issue 里写的 `release.ref` 对不上。

`1.0.2` 的 `package.json` 带上完整清单，`npm publish` 产物已实测包含 `dshWorkshop`。功能层面与 `1.0.1` 完全一致，从 `1.0.1` 升级没有行为变化。

## 1.0.1 — 2026-12-09

修的是「点了没反应」这一类问题。全部来自真机实测，不是推测。

### 用终端打开目录，现在窗口真的会出现

`cmd` / PowerShell / Git Bash 打开一个目录，以前进程确实起来了、目录也对、命令也执行了，**但屏幕上什么都不出现**。

两层原因，少改一层都还是隐藏的：

1. 这类计划会改写成 `cmd /c start "" /D "<dir>" <prog>`，但外层 `cmd.exe` 自己仍然带着 `detached: true` —— 在 Windows 上这等价于 `DETACHED_PROCESS`，子进程既不继承父控制台、也不会被分配新的，于是拿到一个**隐藏**控制台。`start` 只能在隐藏控制台里造窗口。
2. 换路之后没有把 `needsConsole` 标记传下去，`spawnOptionsFor` 看不见它，等于第 1 点无从判断。

现在 `spawnOptionsFor` 按 `plan.needsConsole` 决定 `detached`。GUI 程序（记事本、VS Code、浏览器）照旧 `detached`，宿主退出不连累它们。

> 空标题 `""` 与显式 `/D` 都是必须的：少空标题，第一个带引号的参数会被 `start` 当成窗口标题吞掉；少 `/D`，`start` 用的是 `cmd.exe` 自己的 cwd。

### 已安装的程序扫描：Git 装在 D 盘也能扫到

`wellKnownTerminals()` 原来把 Git 写死在 `%ProgramFiles%\Git`，而这台机器的 Git 在 `D:\Program Files\Git`，表里五条全落空 —— 看起来像「根本没扫描」。

改成从 `PATH` 反推：装这些工具时它必然把自己的 `bin` / `cmd` 目录写进 `PATH`，那个目录的父级就是安装根。装在 C 盘、D 盘还是用户目录都成立。PowerShell 7 / MSYS2 / Cygwin 同样处理。

Git Bash 也改用 `bin\bash.exe` 而不是 `git-bash.exe`：后者是 GUI wrapper，起来后立刻 detach 把控制权还给父进程，cwd 不可控，连 `-c` 都不认 —— 想验证「它进的哪个目录」都做不到。

### 目录可以选终端打开，扫描结果与挑过的程序都留在候选里

- 目录类型的「用其它程序打开」候选，换成**能在这个目录里起来的程序**（终端、编辑器）；命令类型的候选则按「能不能吃命令字符串」筛（`cmd` / `powershell` / `wt` 能，MobaXterm 这种终端模拟器不能，所以不出现）。
- 启动时预热一次已安装程序扫描（`apply` 里 `setTimeout 0`），不占启动时间；此后不再每次打开都扫。
- 扫过的程序与手动挑过的程序都留在候选里。**修了一个排序 bug**：学过的程序原来只对「新出现的候选」生效，已经在候选里的不会往前排。

### PowerShell 打开目录点了没反应

App Paths 里 PowerShell 登记的值是 `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` —— 带 `%VAR%`。以前只在「去重键」上展开环境变量，写进候选的 `cmd` 字段还是原串，`execFile` 不认 `%VAR%`，直接 `ENOENT`。

现在两层都展开：产出候选时一次，`buildOpenPlan` 读到旧记录时再兜一次 —— 库里装这个版本之前存进去的那条还是原串，只改产出层治不了它。

### VS Code 打不开目录 / Electron 应用点了没反应

根因不在 VS Code，而在环境：DSH 自己是 Electron 宿主，`process.env` 里带着 `ELECTRON_RUN_AS_NODE=1`，子进程看见它就把自己降级成纯 Node —— 表现是「点了没反应」或 `Cannot find module`。

现在所有 `ELECTRON_*` 变量一律不传给用户程序（一处 `isHostOnlyEnv` 判断，`userProgramEnv` / `minimalChildEnv` 共用）。目录交给 VS Code 走 `--folder-uri`，不是靠 cwd。

真机对照实验坐实了根因：带 `ELECTRON_RUN_AS_NODE=1` 起 `Code.exe` → 进程数 18→18（没起来），stderr 报 `bad option: --new-window`；去掉这个变量起同一个 exe → 18→21，stderr 空。

### 命令类型里带双引号的参数不再报错

Node 的 `execFile` 在 Windows 上会给每个参数再加一层命令行转义，双引号变 `\"`。PowerShell 认，`cmd.exe` 不认，于是 `git commit -m "msg"` 一律报「文件名、目录名或卷标语法不正确」。命令类型改为 `windowsVerbatimArguments`。

### 右键挑程序 = 只用这一次；「恢复默认打开程序」提到了菜单外层

- 右键选程序**只影响这一次**，不弹确认、不改 `openerIndex`、不把资源变成「应用」。只有编辑/新增对话框里挑程序才问「设为默认？」。
- 「恢复默认打开程序」原来埋在「用其它程序打开」子菜单展开之后 —— 而想恢复的人恰恰是嫌当前程序不对。现在提到菜单外层，只要有备选就显示。

### 设置

删掉死字段 `confirmOpen`。界面早已没有这个开关，但字段还留在 `emptyState` / `normalizeState` / host 白名单三处，留着容易让人以为它还管用。现在「问不问」由**入口**决定，不再有开关。

### 「装的是哪一版」不再报错版本号

`/meta` 的 `version` 一直写死在代码里，停在 `0.1.0` 没动过，而 `package.json` 已经走到 1.0.1。功能不受影响，但排查时会误导：升级完想确认装没装上，一问得到 `0.1.0`，很容易以为升级根本没生效，然后去反复重启、清缓存。

现在版本号只有一个来源 —— 读自己包里的 `package.json`。读不到就报 `unknown`，不让最简单的健康检查变成 500。

---

## 1.0.0 — 2026-12-09

首个正式版本。

- 六种资源类型：网址、文件、文件夹、应用、文本片段、命令
- 无限层级分组、标签、搜索、拖拽排序与换组
- 每条资源可单独指定打开程序，从本机已安装的应用里挑
- 富文本备注（图片存本地 `assets/`，不外链）
- 导入导出：全量备份 / 挑着一部分导出 / 逐条预览后决定跳过·覆盖·改名新增
- 浏览器书签直读（Chrome / Edge / Brave 的 profile），也能导出成书签 HTML
- 界面语言跟随 DSH，或固定中文 / English
- 新库自带八个普通分组，可删；「还原默认分组」只补缺的，不动你已经改过的分组
