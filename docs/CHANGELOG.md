# 更新日志

版本号是 `MAJOR.MINOR.PATCH`。这里只写**用户能感知到的变化**，不写内部重构。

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
