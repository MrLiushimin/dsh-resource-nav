# dsh-resource-nav · 资源导航

给 DeepSeek Harness 用的**一览式资源看板**：把网址、文件、文件夹、应用、文本片段、命令
收进一棵无限层级的分组树里，打标签、搜索、点一下就打开。每个条目还能单独指定
「用哪个程序打开」，而不是死守系统默认。

定位上更接近 Beekmark / 浏览器书签的**固定导航页**，不是 Raycast 那种「唤起→搜索→执行」。

---

## 它是什么 / 不是什么

| 是 | 不是 |
| --- | --- |
| DSH 左侧栏常驻入口，在会话旁边就能点开项目目录、参考网址、启动脚本 | 全局键盘启动器（那用 Raycast / Powertoys Run） |
| 混合收纳：网址 / 文件 / 文件夹 / 应用 / 文本 / 命令 | 只收网址的书签插件，或只收文件的书签插件 |
| 无限层级分组 + 标签 + 置顶 + 拖拽排序 | 文件管理器（删文件、重命名请用资源管理器） |
| 每条资源可选「用别的程序打开」 | 文件内容索引 / 全文搜索（这里只搜标题、路径、备注、标签） |
| 单文件 JSON，可以整体导出、导入、放 git | 云同步服务 |

---

## 快速开始

```powershell
# 1) 装成 DSH 插件（本目录就是插件包，link 安装，改代码即生效）
dsh plugin --profile desktop add link:D:\workspace-exercise\deepseek\resource-nav

# 2) 左侧栏出现「资源导航」
#    pnpm 安装时会把它同时写进 profile 的 dsh.profile.bundles，DSH 的热装载会
#    直接接上这个新增插入点——实测不需要重启进程，装完就有。

# 3) 想同时放进工作台集合
#    集合界面 → 添加工作台 → 填目录：D:\workspace-exercise\deepseek\resource-nav
#    或者 POST /workbench-hub/hub/add-plugin  {"entryPath":"D:\\...\\resource-nav"}
```

两种宿主都支持，互不影响：

- **独立 DSH 插件**：后端前缀 `/resource-nav`，左侧栏一个入口，数据存
  `%DSH_HOME%\resource-nav\state.json`。
- **工作台集合内**：集合把插件复制/链接进 `~/.dsh/workbench-hub/plugins/`，
  路由走 `/workbench-hub/plugin/<id>/resource-nav`，数据被隔离到
  `~/.dsh/workbench-hub/data/<id>/plugin-home/resource-nav/state.json`。
  也就是说**集合里那份和外面的那份是两套数据**，这正是集合的设计前提。

---

## 功能

### 六种资源类型

| 类型 | 目标填什么 | 点一下做什么 |
| --- | --- | --- |
| 🌐 网址 | `https://…` | 用默认浏览器 / 你指定的浏览器打开 |
| 📄 文件 | 绝对路径 | 用系统关联程序 / 你指定的程序打开 |
| 📁 文件夹 | 绝对路径 | 资源管理器打开 |
| 🚀 应用 | exe 或应用名 | 直接运行 |
| ✎ 文本 | 任意文本，可带图 | 复制到剪贴板（带图时文字和图一起进剪贴板，见下节） |
| ⌘ 命令 | 一段命令行 | 交给 shell 执行 |

后两种是刻意加的：Beekmark 也有，而且「常用的一段 SQL」「启动开发服务器的命令」
实际上比文件更常用。

「应用」这一类不用手抄 exe 路径：编辑器里有「从已安装应用里选」，点开就是本机
`App Paths` 里枚举到的程序清单（这台机器 40 个），点哪个就把路径填进目标框、
类型顺手切成「应用」、显示名也顺手填上。

### 文本条目能放图和多行，不用引任何包

原来「文本」就是一行字：卡片上被 `text-overflow: ellipsis` 压成一行，粘张截图进去
就看到 `![粘贴的图](asset:76cd52f858661da6.png)` 这么一串字面量。现在：

- **编辑器里图片显示成图**。正文在编辑器里是「分块」的：文字块是 `<textarea>`，图片块
  是一个 `<img>` + 一行说明输入框。中间那片 `![..](asset:..)` 语法**只存在于存档里**，
  用户在界面上永远看不到它。
- **点一下 = 复制，文字和图一起走**。纯文字走 `navigator.clipboard.writeText`（和原来一样，
  一下就是一下，不弹框）；正文里有图时走 `ClipboardItem`，给 `text/html`（图内联成 data URL）
  和 `text/plain`（干净正文）两格。图内联成 data URL，因为 `resource-nav/asset/xxx.png`
  这个地址只在本宿主里有效，原样带出去是破图。
  环境不支持（没有 `ClipboardItem`）就退回只复制文字，并明说「已复制文字」。
  看全文在右键菜单里（`👁 查看全文`），左键不再弹它。
- **贴图 / 拖图 / 选图**三条路都有：`Ctrl+V`（只吃 `image/*`，纯文字粘贴照旧）、
  直接拖进编辑区、工具栏「📷 插图」。
- **表情**是一张 48 个的常用表（工具栏「😀 表情」），点一下插到光标处。表情就是
  Unicode 字符，不需要图片。

#### 剪贴板里到底放哪几格 —— 三档，你自己选

这件事踩过三轮，每一轮的结论都被下一轮推翻过一次，所以先把**为什么没有银弹**写清楚。

**一、`text/rtf` 绝对不能放。** 一开始想给钉钉、QQ 这些 IM 多塞一份 RTF（它们粘贴时偏好这个）。
但 Chromium **直接拒收**：`NotAllowedError: Failed to execute 'write' on 'Clipboard':
Type text/rtf not supported on write.`（`application/rtf` 一样）。而 `ClipboardItem.supports()`
对 `text/rtf` 返回 `false`、对 `image/png` 和 `text/html` 返回 `true`。
更要命的是**整次 `write` 会被一起拒掉**——塞了 RTF 之后连 `text/html` 都写不进去，
代码走进兜底分支，结果比不塞还糟（全退化成纯文本）。

**二、各家客户端对「同时有图有文字」的处置互相打架。**

| 剪贴板里有什么 | 微信 / Word / 飞书 | 钉钉 |
| --- | --- | --- |
| 只有 `text/html` + `text/plain` | 文字和图一起贴 ✔ | **图被剥掉**（它不认 html 里的 `data:` URI），只剩文字 |
| 再加上 `image/png` | **只贴图片，文字全丢** | 弹「粘贴为图片 / 粘贴为文字」让你选 |

两条路都有人不满意：用户原话是「我内容里面有图片也有文字，应该是一并复制才对，
复制到钉钉中需要我选择，然后复制到微信中只有图片」，后来又变成「现在钉钉里面粘贴，
就只有文字，没有图片了；微信里面是正常的」。

**唯一能让任何客户端一次贴全的形态，是一张长图**——里面没有「文字格」可争，就没得选。
代价是文字变成像素，不可再编辑。

所以现在是 `settings.clipMode` 三档，默认 `rich`，设置里（顶栏 `⚙`）随时切：

| 档 | 剪贴板里放 | 微信 | 钉钉 | 适合 |
| --- | --- | --- | --- | --- |
| `rich`（默认） | `text/html` + `text/plain` | 图文一起 ✔、文字还能改 | 只有文字（图被剥掉） | 主要在微信/文档/浏览器里用；钉钉走右键「复制成整段图」 |
| `both` | `text/html` + `text/plain` + 一格整段长图 `image/png` | **只贴长图**（内容完整，但文字不可编辑） | 弹选择框，选「转为图片」= 完整，「保留文字」= 文字 | 天天在钉钉里贴、能接受微信只剩图 |
| `shot` | **只**给长图 `image/png` | 长图（内容完整，但文字不可编辑） | 长图 ✔，**不弹选择框** | 到处贴、不在乎文字能不能再编辑 |

**为什么默认是 `rich` 而不是 `both`**：`both` 解决了钉钉（它自己能弹选择框），
但**微信只要看到剪贴板里有 `image/png` 就只贴那张图、把文字全丢掉**——而微信是这类
粘贴最常去的地方。用户两句话是互相拉扯的（「微信里面是正常的」vs「钉钉里面只有文字」），
实测下来两者不能同时成立，只能按「默认场景」选：默认让微信是对的。

**钉钉怎么办**：右键菜单里有一项 `📋 复制成整段图（钉钉用）`（条目真的带图时才出现）。
它把整条压成一张长图、**只放 `image/png` 这一格**——没有文字格可争，钉钉就不弹选择框，
直接贴全。这是刻意做成「一次性的右键动作」而不是第四档：它只对某一条生效，不该改全局默认。
和 `shot` 档的区别只是作用域（那是全局默认，这是单次动作）。

曾经默认过 `shot`（当时把「所有地方都能同时粘贴」理解成「谁都不许弹框」），
后来默认过 `both`（钉钉能选、微信退化成长图），最后回到 `rich`。
每换一次默认，`test/host.routes.test.js` 与 `test/client.render.test.js` 里所有
「默认档」断言都要跟着挪，包括那条「脏值回落成哪一档」——**三处缺省值必须一起改**
（`emptyState` / `normalizeState` / host 的 `settings` 白名单），只改一处就会变成
「新库是 A、读一次盘变 B」。

改完之后用变异检查打了一遍：把五处缺省值分别改坏（`emptyState`→`both`、
`normalizeState`→`shot`、`copyRich` 的 `|| 'rich'`→`|| 'both'`、
`SettingsDialog` 的 `|| 'rich'`→`|| 'both'`、以及「复制成整段图」偷偷带上文字格），
看测试会不会红。**5/5 全抓。**
其中 `copyRich` / `SettingsDialog` 那两处一开始是漏网的（当时 5 个变异只抓到 3 个）：
那时**所有客户端用例都先 `POST settings {clipMode:...}` 再断言**，没有一条用例
检查过「回包里根本没有这个字段时客户端走哪一档」。补了一条 `boot({ hideClipMode: true })`
（把回包里的 `clipMode` 剥掉，模拟还没退 DSH 的旧宿主）之后才抓得住。
这条值得记：**缺省值要靠「读不到」的场景来测，靠「读到了某个值」永远测不到。**

`shot`/`both` 里那张长图是 `composeShot(text, map)` 用 canvas 现画的，三个细节
都是「看着能跑、实际很糙」修出来的（见下面「长图的三个坑」）。

#### 长图的三个坑

**一、图必须跟着正文走。** 旧签名是 `composeShot(plain, names)`——一个纯文字串、
一个图名数组。两个列表在调用它的那一刻就已经把顺序丢了，画的时候只能
「先铺完所有文字，再贴所有图」，于是不管你在正文里把截图放在第几段下面，
粘出来都是「一大坨字，底下跟几张图」。现在收原文，函数内用 `richParts(text)`
自己切**有序片段**，文字块和图片按原顺序交替画。
验它的是假 canvas 的 `ops`（记录 `fillText` / `drawImage` 的先后），不是产物字节——
先铺字再贴图、和图文交替，字节数很可能一样，光看大小验不出顺序。

**二、2 倍物理像素。** 画布按 760 宽建、坐标也按 760 画，等于在高分屏上把一张
760 像素的图拉成 1520 显示，字边缘全是糊的。现在 `cv.width = 760 * SCALE`、
坐标靠 `ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0)` 一次搞定。
有个坑：**`cv.width/height` 一赋值就会重置 2d 上下文**，字体和基线全丢光，
所以 resize 之后必须重设 `ctx.font` 与 `ctx.textBaseline`。

**三、长截图不能被二次缩小。** 曾经硬顶 `IMG_MAXH = 1100`：一张 1000×4000 的
长截图先按宽度压到 712（0.71×），再因为高度超 1100 又被压到 196 宽（再 0.27×），
两次叠起来只剩 5%，糊到看不清。现在只按宽度缩一次（`min(712, 原宽)`），
高度上限提到 3200，只用来防「一张图撑出几十屏」那种极端。

#### 点图看大图

卡片上的图和编辑器里的图都走同一个 `ZoomableImage`，但 `zoom` 开关相反：

- **编辑器里能点开**（`zoom` 默认开）——你在编辑长文档，需要放大确认某张截图的细节；
- **卡片上不能点**（`RichText` 传 `compact: true` → `zoom: false`）——卡片上点一下是
  「复制这一条」，让图把这个点击抢走，用户会以为整张卡片坏了。

打开后是一层 `position:fixed; z-index:200` 的全屏黑底（菜单是 60、提示条 80、
对话框遮罩 50，所以必须到 200），点任意位置或按 Esc 关掉。

画不出来时（老浏览器 / canvas 被策略禁用 / 超大图让 `toDataURL` 抛 SecurityError）
**退回第一张原图**，而不是把「复制」变成失败——宁可少几张图，也不能点了没反应。
这条退路在 `test/client.render.test.js` 里靠「只替换 canvas 的 `toDataURL` 让它抛」来测，
因为整块都没有 canvas 时 `composeShot` 压根不跑，测不到退路。

不管哪一档，纯图条目（正文去掉图是空的）一律按 `both` 处理：纯图没有「选文字还是选图」
这回事，直接给 `image/png`。另外右键菜单里还有两项只在条目真的带图时出现：
`🖼 只复制图片`（就要那一张原图）和 `📋 复制成整段图（钉钉用）`（整条压成一张长图，
只放 png，钉钉不弹框）。

**这条设置走的是 host 的 `settings` 白名单，所以它有「改了但没生效」这个失败模式**：
跑着的 DSH 还是旧 `dist/host.js` 时，`POST settings {clipMode}` 会回 200 但字段被丢掉。
这种假成功最坑——用户以为切好了，回钉钉一贴还是老样子，然后怀疑插件坏了。
所以客户端拿到回包要跟自己请求的对一遍，对不上就：脚底红字写「宿主还没认这一档：退出 DSH 再打开」、
**把勾退回原位**、并弹一条说明。三件事缺一不可——只弹 flash 会飘走，只写脚底容易被当灰字滑过去，
而不退回勾，用户关掉对话框再打开又看到旧值，像插件在抽风。
`test/client.render.test.js` 里那条「宿主不认这一档时要说出来，并把勾退回原位」就是拿一份
剥掉 `clipMode` 的假回包喂进来的。

同理，设置对话框**刚打开时脚底是空的**，不写「已保存」：什么都没点就说已保存，
用户会以为上次那个勾是刚存下的。

顺带三条：

| 现象 | 原因 |
| --- | --- |
| 空的那一格会让粘贴出空白 | `writeRich` 里**html/plain 为空就不放进 map**，而不是放一个空 Blob |
| `text/plain` 里能看到 `[粘贴的图]` | 纯文字版用 `plainTextOf()`（把图整个去掉）；`stripRich()` 留占位符是给卡片摘要用的 |
| `image/png` 那一格报 `DataError: Failed to read or decode` | 图本身是坏的。手搓的 99 字节小 PNG（IDAT 只有 42 字节）Chromium 解不开，整格拒收。用真图、或用 canvas 现画一张就正常——`scripts/smoke-clip.mjs` 里踩过第二次，所以那段是 `canvas.toDataURL()` 现造的 |

`canWritePng()` 用 `ClipboardItem.supports('image/png')` 探一下，不支持的浏览器就不放——
否则又是「一格连坐整次 write」。

**验证分两层**，因为这两件事单测都测不了：`scripts/shot-check.mjs` 在真 Edge 里跑
从 `dist/client.js` 抠出来的那份 `composeShot`，断言画出来的是 760 宽、有字有图的长图；
`scripts/smoke-clip.mjs` 走真剪贴板 `write` → `read` 读回，三档各验一次放进去了哪几格。

不引第三方包是**刻意的**：客户端 bundle 是 `new Function(source)` 加载的裸脚本，没有模块
系统，宿主只注入一个迷你 `react`（不是 React DOM），`react-markdown` / Quill / Draft.js
这类东西根本没有落脚的地方。硬要引，就得连打包器和一整套 DOM 依赖一起搬进来，为了
「多行文字 + 插图」这个需求不值。所以：

| 想要的能力 | 怎么做的 | 为什么不用现成的 |
| --- | --- | --- |
| 多行 + 换行保留 | `white-space: pre-wrap` + `word-break: break-word` | 一行 CSS 就够 |
| 插图 | 图存成文件，正文存 `![说明](asset:<hash>.png)` | 图片塞进 state.json 会让每次写盘都重写几十 MB |
| 富文本复制 | `ClipboardItem` 带 `text/html` + `text/plain`（纯图时再加 `image/png`） | 浏览器原生能力，不用库。放不放 png 见上一节 |
| 编辑 | `<textarea>` + 分块 | `contenteditable` 要自己管光标/选区/撤销栈/粘贴净化，几千行下去还不如 textarea 稳 |

后端那一层是 `src/host/assets.js`：`POST asset`（接 data URL，12MB 上限，图本身 8MB
上限）、`GET asset/<name>`（`max-age=31536000, immutable`）、`GET asset`（统计）、
`POST asset/sweep`（清理没人引用的图，**只在你显式点的时候跑**——用户删掉条目后
下一秒可能又从备份导回来，自动清就会把图提前删了）。

几个刻意的边界：

- **文件名 = sha256 前 16 位 + 扩展名**。同一张图拖进两个条目只落一份盘。
- **不收 svg**。svg 是能带 `<script>` 的 XML，同源提供就等于开了个 XSS 口子，
  `X-Content-Type-Options: nosniff` 也挡不住内联脚本。
- `isAssetName()` 的正则 `^[a-f0-9]{16}\.(png|jpg|gif|webp|bmp)$` 是**唯一**挡住
  `../` 的防线，所以 `test/red-lines.test.js` 把它钉死了（正则形状 + 调用顺序都有断言）。

### 退出时是什么状态，再进来就是什么状态

切到 DSH 别的界面再切回来，面板是**原地重建**的——`useState` 全丢。原来每次都回落到
「全部资源」、滚动条归零、开着的编辑框也没了。现在三样都跟着存档走：

| 记什么 | 存档字段 | 什么时候写 |
|---|---|---|
| 左栏停在哪个分组 | `settings.lastNode` | 点左栏（不防抖，点一下记一下） |
| 左栏树 / 右侧内容区滚到哪 | `settings.scroll.{tree,main}` | 滚完 250ms（滚动事件太密，不防抖会发几十个请求） |
| 开着哪个框 | `settings.openPanel` | 那个框一开一关就写 |

`lastNode` 三种取值：`'*'` 全部资源 / `'__root__'` 未分组 / 分组 id。

`openPanel` 只记 **id 不记内容**，形状 `{kind, itemId?, nodeId?, parentId?}`：

| kind | 含义 | 恢复条件 |
|---|---|---|
| `item` | 改一条已有资源 | 那条还在 |
| `view` | 看一条文本的全文 | 那条还在 |
| `new` | 新建资源 | 分组没了就退到根上新建（用户关心的是「我在写一条东西」，不是「在哪个组写」） |
| `node` | 分组编辑框 | `nodeId` 要还在；`parentId` 为空是合法状态（建在根上） |

为什么不记整份内容：存档里的条目可能已经被删了。把一份旧内容抄回来，用户一保存
就会得到一个孤魂条目。现在按 id 去当前库里找，找不到就**不恢复**——"宁可不弹，也不弹一个假的"。

两个坑：

- **删分组时要顺手清引用**。`store.save()` 是「先写盘再直接回填内存缓存」，
  中途**不经过** `normalizeState`。所以删掉那个正被选中的分组之后，存档里的
  `lastNode` 还是一个已经不存在的 id，要等下一次冷启动读盘才会自愈——而在这中间
  面板会出现「一行都不高亮」的状态，看起来就是坏了。现在 `POST node` 的删除分支
  会主动把 `lastNode` 打回 `'*'`，`collapsed` 里被删分组的键也一起清掉。
- **客户端还要再兜一次底**。存档可能是别的窗口改的（内存这份还是旧 id），所以
  `savedNode` 到手后会遍历 `nodes` 核一遍，不存在就回落「全部资源」。
- **滚到哪儿不能直接读 DOM**。`scroll` 回调里那个 `el.scrollTop` 读的是当时的 DOM 节点，
  而防抖 250ms 之后面板可能已经重渲过、ref 指向换了新节点。所以滚的时候立刻把数值抄进
  一个普通对象（`pendingScroll`），落盘时读那份快照，不读 DOM。

### 新用户打开就有七个分组，删了也能补回来

空库对老手没什么，对第一次打开的人是**一片空白加一个「＋ 新建分组」**——他不知道要建什么，
也不知道该建几个。所以新库自带七个一级分组（`src/core/presets.js`）：

| id | 中文 | English | 图标 |
|---|---|---|---|
| `nd_preset_project` | 项目 | Projects | 🚀 |
| `nd_preset_tool` | 工具 | Tools | 🛠 |
| `nd_preset_bookmark` | 书签栏 | Bookmarks | 🌐 |
| `nd_preset_folder` | 目录 | Folders | 📁 |
| `nd_preset_text` | 文本 | Snippets | 📝 |
| `nd_preset_site` | 常用网站 | Sites | ⭐ |
| `nd_preset_spare` | 备用 | Spare | 📦 |

四条刻意做法：

- **能删**。它们没有「系统分组」的特权，删掉就是删掉——建一个删不掉的分类，等于在用户家里
  装一把他打不开的柜子。
- **删光了不会自己长回来**。只有 `emptyState()`（真的没有存档文件时）会给这七个；
  `normalizeState` 里**不补**。在 normalize 里补的话，用户清空分组之后每读一次盘就长回来一次。
- **「还原默认分组」只补缺的，已有的一个字段都不改**。左栏头部的 `↺` 走 `POST preset/restore`：
  按 id 判重、也按「同一个父分组下的同名」判重（你自己建的「项目」和预设的「项目」是两回事，
  补一个进去只会让人不知道该点哪个）。已经存在的那一个**名字、图标、顺序、备注全都不动**——
  把「项目」的图标换成 🍎，点一次还原就变回 🚀，这个按钮就没人敢点第二次。
  新分组接到根层现有最大 `order` 后面，不会插到 0..6 把用户拖好的顺序挤走。
- **幂等**。连点两次不该长出第二批：一次补完之后 `added` 为空，后端连盘都不写。

### 界面语言：默认跟着 DSH，也能自己定

设置页（右上 `⚙`）第一段就是语言，三档：**跟随 DSH / 中文 / English**，
存档字段 `settings.lang`（`'auto' | 'zh' | 'en'`，缺省 `'auto'`）。

| 档 | 什么时候用什么话 |
|---|---|
| 跟随 DSH | 读 `ctx.locale.getSnapshot().active`；DSH 换成日文时若没有日文词条，按 `toLang` 归到英文（英文是国际化的公共兜底） |
| 中文 / English | 存档写了就听存档的，宿主换语言也不动它 |

怎么拿到 DSH 当前语言：**注入 `locale` 服务**（`inject: ['slots', 'locale']`），
在 `apply(ctx)` 里 `ctx.locale.subscribe(...)` —— 宿主切语言会 bump `revision` 并通知订阅者，
订阅回调里 `setLangTick(n + 1)` 触发重画。自己解析 `navigator.language` 是错的：那是操作系统的语言，
跟用户在 DSH 里选的不是一回事。

四个实现上的决定：

- **字典的 key 就是中文原文**（`src/core/dict.js` 的 `DICT_EN`，462 条）。漏翻时显示的是中文，
  不是 `t.card.empty` 这种键名；改一句中文不用改键；组件里 `T('取消')` 一眼看得出要显示什么。
- **字典是构建时注入客户端的**。客户端产物是 `new Function(source)` 装出来的裸脚本，**没有模块系统**，
  `import` 不进来。所以 `scripts/build-client.mjs` 读出 `DICT_EN`、序列化后替换源码里的
  `__DICT_EN__` 占位符，构建日志里会打「英文词条 462 条」。
- **宿主也翻**，而且同样拿中文原文当 key：`?lang=` > `body.lang` > `accept-language` >
  存档 `settings.lang` > 中文。所有回包在 `send()` 这一个边界上把 `error` 字段过一遍字典——
  host 侧一百来条文案手改必有漏，边界一处不漏。**只翻 `error`**：分组名、条目标题是用户数据，
  拿去查字典会把真名叫「文件」的分组翻成 File，那是改用户的东西。
- 客户端每个请求都带 `?lang=`（`withLang()`）。中文时不带——中文是宿主缺省，带上只是把 URL 弄长；
  而英文界面里冒出一句中文报错，用户会以为是别的插件串过来的。

一个踩过的坑：`'auto'` 不能直接过 `toLang` —— 它会被归成 `en`（`toLang` 的规则是「不是中文就是英文」），
于是一个从没动过语言设置的人，回包里的报错全成了英文。现在 `savedLang !== 'en'` 时一律当中文；
客户端那边早就把自己的选择放进 `?lang=` 了，走到「auto 且没有 ?lang=」的只有 curl 和测试。

### 对话框可以换一个，但下拉不能停在上一份

`ItemEditor` 的分组下拉曾经有一个只在真机上出现的怪状态：`props.nodeId` 明明白白是
「冒烟归属组」，下拉却停在「（最外层）」。传参没错、快照也证明 `selNode` 是对的——
错在 **React 复用实例**：同一个位置、同一个组件类型，换的只是 `editor` 这个 state
的对象，React 认为「还是那个组件」，于是 `useState` 的初始值一个都不会重算。

修法是给挂载点加 `key`：

```js
h(ItemEditor, {
  key: editor.item ? 'item:' + editor.item.id : 'new:' + (editor.nodeId == null ? '' : String(editor.nodeId)),
  ...
})
```

换来换去的对象**至少有两处**会撞上：编辑 A 改成编辑 B（两条都带 id，位置半点没挪）、
以及「从恢复出来的编辑框直接点 ＋ 添加」（前一个带 id、后一个是新建）。

这条也暴露了测试设施的一个洞：`test/helpers/mini-react.js` 原来只按渲染路径缓存实例，
**key 改了也不重建**——所以这个 bug 在 431 个用例里一个都抓不到。现在它跟着 key 走，
并且明确写清了「支持 key 换实例，不支持列表 diff 最小移动」。

复现这类 bug 有一条铁律：**中途不能先关掉对话框再打开**。关了就是卸载，重新打开本来
就会重建实例，bug 也就不存在了——第一版用例正是这么写的，跑变异时全绿，白验一次。

### 分组、标签、搜索


- **分组像资源管理器一样无限层级**。左栏每一层多 14px 缩进，并画一条竖线（用
  `repeating-linear-gradient` 铺在缩进块上，所以层数没有上限，也不需要真嵌套 DOM）；
  每层都能折叠，头部有「⊞ 全部展开 / ⊟ 全部折叠」一次收放整棵树。
  `childrenOf` / `descendantIds` 都是纯函数，成环会被检测并拒绝。
- **类型筛选和标签筛选是两行**，行首分别写「类型」「标签」，标签 chip 用虚线边框区分。
  之前两排样式一样挤在一行里，用起来分不清哪排在筛什么——这是用户直接提出来的问题。
- **左栏能单独搜分组**（顶栏那个搜索框只筛资源）。层级一深，问题就从「列表太长」
  变成「滚半天找不到那个分组」。左栏搜索框的命中项会自动把**祖先链铺出来**——即使
  那条链本来是折叠的——命中行染成主题色加粗，祖先行只是带路、不算命中；树底下写着
  「找到 N 个分组」。清掉关键字后折叠状态原样恢复。
- 标签是自由的字符串，条目上写逗号分隔即可，顶部标签条按使用频率排序。
- 搜索把标题、路径、备注、标签拼起来做**全词命中**（空格分词，全部命中才算命中），
  500 条以上也不会卡——索引是提前建好的 Map。
- **「手动顺序」就是纯手动顺序**：只有 `order`，置顶不插队。置顶的「浮上来」只在
  「🕘 最近打开」视图和「只看置顶」筛选里生效。这一条改过——原来置顶项在手动顺序里
  也永远浮在最前，于是用户把它往下拖，屏幕毫无反应，看起来就是「拖了没用／顺序是乱的」。
- 拖拽：看板卡片、列表行、左栏分组都能拖，**落点位置决定做什么**（和浏览器书签
  管理器同一套手感）。拖到某一行的**上下边缘**=同层换位置；拖到分组**中间**=放进去
  （分组拖分组 = 变成子分组，条目拖分组 = 移进那个分组）。测试里给每行喂一份
  `getBoundingClientRect`，所以这条判断在无头环境下也能验。
- **屏幕顺序必须等于算下标用的顺序**，否则拖完会「跳」。曾经有两条路径用了不同的
  比较器：屏幕按「置顶优先」排，算落点却按纯 `order` 排——置顶项在屏幕上第 1 张、
  在数组里却在末尾，用户拖到眼前第二张，提交的下标对应的是另一条，落盘后就跳回去。
  现在两边都是纯 `order`，同一个比较器。
- **重排某层时整层收敛，不留空档**：只给这一层的一部分 id 排过序的话，没列出来的
  保留旧 `order`，就会和新的 `0..n-1` 撞号——同号之后靠创建时间/id 兜底，肉眼看着
  就是「随机」。现在后端把没列出的按现有顺序追加到后面，一起重写成 `0..n-1`。
  （删过条目之后 `order` 会留空档，下一次排序就把它填平。）
- 排序只在**同一层**做：排序请求只重排某一层的顺序，混着别组的 id 会被后端拒掉
  （跨组是「移动」，有专门的 `node/move` `item/move`，不该由排序偷偷替用户干）。
  落盘时把该层 order **一次性收敛成 `0..n-1`**，不是每次 max+1，
  所以拖几千次也不会把数字拖成天量。
- 方向决定插前还是插后：往下拖插到目标之后，往上拖插到之前。这样相邻两张互换
  一定成立——第一版写成「一律插到目标前面」，于是把第一张拖到第二张上等于原位
  放置，用户会以为拖拽坏了（这是我自己踩的坑，有回归测试固定住）。
- **明细在任何视图里都能拖**，包括混了好几个分组的「全部资源」。同层换位置走
  `item/reorder`，拖到**别组的条目**上就走 `item/move` 移进那一组。排序用的
  永远是**整层的 id 列表**（`sibsByGroup`），不是屏幕上筛过的那一份——否则
  带着搜索词拖一下，没显示出来的条目全被挤到后面，搜一次就把整理好的顺序搅乱。
  一条的时候也允许拖（一条也能被拖进别的分组）。
- **新增/编辑明细时能直接选分组**：编辑器里有一个分组下拉，按层级用全角空格缩进，
  默认选着「你点进来的那一组」，也能当场改成任何一组或「最外层」。归组的主流路径
  仍然是左栏拖拽（更直观、还能一次挪一批），但必须有个能选的地方——完全不给会更糟：
  在「开发」分组里点「＋ 添加」，新条目默默进了这一组，用户看不出来，回头在「全部
  资源」里又找得到，就会以为是分组随机分的。
  （这个设计来回改过：先是没有，后来做成只读提示，最后还是改回可下拉。只读能解释
  「会进哪」，但想换组就得先存再拖，多一步。）

### 查重：同一个东西不让你默默存两份

`POST item` 新增时会比 `(类型, 目标)` 的**归一化键**，撞了就回 **409**，前端弹
「「XXX」已经在库里了，在「开发」分组」，给两个出口：**去看看那条** / **还是再存一条**。

- 归一化只做三件事：路径折小写、削末尾斜杠、削首尾空格。不做 `~` 展开、不解析
  相对路径——那要碰文件系统，而这里必须是纯函数；**算错会把两条不同资源判成一条，
  比漏判更让人恼火**。
- **网址不折大小写**：GitHub 上的 `/Doc` 和 `/doc` 是两个页面，折了用户就再也存不进第二个。
- UNC 路径 `\\server\share` 不能被削坏，所以只有一个字符时不削（保住根 `/`）。
- **必须在后端拦**，界面提示只是体验：从备份导入、手写 json 都没有界面参与。
- 用 409 而不是 400，是因为这是「和现有数据冲突」，前端要靠这个码弹确认。
- 「还是再存一条」带 `force: true` 硬塞——同一个目录在两处各放一份是合理需求，
  但得是用户说的，不能替用户猜。

### 最近打开：常用的一直在上头

后端一直在记 `openCount` / `lastOpenedAt`（每开一次就 +1），以前前端一次都没用过。
现在顶栏有个「⇅ 手动顺序 / 🕘 最近打开」的开关，选择跟着存档走。

顺序是：**置顶 → 打开次数降序 → 最后打开时间降序 → 回落手动 order**。

为什么不干脆按最后打开时间排：今天随手点开的十个一次性链接会把常驻的「项目目录」
挤到第二屏，正好和这张面板的用途相反——它是导航页，不是历史记录。

### 图标：能选、也能自己填，填过的下次直接排前面

每条资源、每个分组都可以有自己的图标。默认按类型给一个字形（🌐 网址 / 📄 文件 / 📁 文件夹 /
🚀 应用 / ✍ 文本 / ⌨ 命令），想换就换：

- **点「选图标」**：48 个预设，分文件 / 网页 / 工具 / 媒体 / 系统几类，每行 12 个。
- **直接在左边框里打任意字符**：emoji、单个汉字、符号都行（限 8 个字符——超过 8 个字符的
  多半是误贴的路径，`normalizeState` 会丢掉）。
- **填过的进「最近用过」**：和打开程序同一套自学习（`settings.learned.icons`），下次一点就有。
- 面板选了之后**不自动收起**——用户经常想连续挑几个对比一下。

图标是纯文本字段（不是图片文件），所以：备份跟着 JSON 走、跨机器复制不会丢、也不用担心
某天图片目录被清掉。代价是只能用字符形图标，不支持 png/svg。

### 标签：也能点已经用过的

标签本身是手打（逗号分隔），但编辑框下面会列出**库里已经用过的标签**，点一下加进去：

- 不用背拼写、不用记大小写。
- 已经在选中的标签不会重复出现在候选里。
- 和图标、打开程序是同一套思路：**用户自己的东西应该能点，而不是只能手打**。

### 每个条目单独选打开程序

这是和普通书签插件的主要差别。打开一条资源时，面板会给候选列表：

- Windows：读注册表 `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths`（App Paths）
  拿到机器上装的应用，再按扩展名查 `HKCR\.<ext>` → ProgID → `shell\open\command` 拿到关联程序。
- macOS：扫 `/Applications`（缓存 5 分钟）。
- Linux：只给 `xdg-open`，其余靠手填。

选过的程序会记在条目上（`openers[]` + `openerIndex`），下次直接用它。
界面上还有「设为默认」把当前选择固定下来。

#### 挑文件 / 挑文件夹 / 挑应用 / 挑打开程序：四个按钮，各管一件事

这组按钮被重做过一次，因为第一版含义重叠：用户点了「挑程序」，结果明细的类型没变，
还是从前的「网址」配一个本地路径，打开必然失败——**「功能有点定义不明确」就是这么来的**。

现在每个按钮只干一件事：

| 按钮 | 干了什么 |
| --- | --- |
| 📂 挑文件 | 弹出系统文件对话框，选完**把明细设成「文件」，目标填那个路径** |
| 📁 挑文件夹 | 同上，类型设成「文件夹」 |
| 🚀 挑应用 | 同上，类型设成「应用」（选 `.exe` / `.app` 之类） |
| 🔧 挑打开程序 | **不改这条明细**，只是记住「以后用它打开」——这一条才进候选 |

所以「选了之后明细就是对应类型」是硬保证：类型由**实际选中的东西**决定（
`typeFromPicked`：`http(s)://` → 网址、`.app` → 应用（**先于「是不是目录」判断**，
因为 mac 的 `.app` 其实是目录）、`.exe/.cmd/.bat/.lnk/.msi/.ps1/.sh` → 应用、
是目录 → 文件夹、其余 → 文件），不是由你之前选的那个类型决定。

**中文路径不乱码**：PowerShell 往管道里写的是系统 ANSI 代码页（简体中文 Windows 上是
GBK），Node 按 utf8 解就一定是乱码；而 `[Console]::OutputEncoding` 在没有真实控制台句柄时
会直接抛。所以脚本改成同时输出一行 `PICKED64:<base64>`（UTF-8 编码后转 base64），
Node 侧优先解这行，解不出来再退回裸 `PICKED:`（那行只用于排错）。

**mac 也接了**：`osascript` 的 `choose file` / `choose folder` / `choose application`，
统一走 `POSIX path of` 拿绝对路径。osascript 取消时退出码非 0、stderr 带 `-128`／
`User cancel`，这种情况算「取消」不算失败（和 Windows 同一条规矩）。
另外 mac 上打开 `.app` 用 `open -a <路径>`——`.app` 是目录，直接 `execFile` 一个目录
必然 EACCES。

#### 枚举不到、或者想要别的程序？自己挑

候选列表是启发式的，总有漏的（绿色版软件、刚装的、注册表里没登记的）。所以编辑条目时
有三个按钮直接开系统对话框：

- **📂 挑文件** / **📁 挑文件夹**：Windows 上用 `System.Windows.Forms` 的
  OpenFileDialog / FolderBrowserDialog，挑完把路径填进「目标」并顺手把类型切对。
- **🔧 挑程序**：挑一个 exe，直接作为「用 XX 打开」记到这条资源上。

三条硬约束都写在生成 PowerShell 的脚本里，不是可选装饰：

- `-STA`：COM 控件在 MTA 线程会抛 `ThreadStateException`。
- `$form.TopMost = $true` + `ShowInTaskbar = $false`：宿主是 Electron，子进程没有前台窗口，
  不加 TopMost 对话框会藏在主窗口后面（用户以为点了没反应）。
- `PICKED:` 前缀：PowerShell 启动会往 stdout 打 profile 输出和模块警告，裸路径混在里面
  分不清哪一行是答案。

取消不等于失败：退出码 0 但没有 `PICKED:` 就是用户点了取消，界面静默返回。
把取消当失败，用户会看到莫名其妙的红字。

非 Windows 平台如实说明「这个平台还没接系统对话框，先手动把路径填进来」，不假装支持。

#### 挑过一次的，下次直接排在候选第一位

`POST learn` 把「你自己挑的」记进 `settings.learned`（跟资源库同一份存档，备份/导出一起走）：

- `learned.openers[type][]`：按类型分桶，同一命令再学一次只是 `count + 1`。
- `learned.icons[]`：最近用过的图标。
- 上限 40 / 60 条，超出按 `lastAt` 丢最早的——手滑把两百个 exe 都试一遍之后候选会被淹掉。
- 顶部还有个 `'*'` 桶，对所有类型生效。

界面上的表现：候选列表里手挑过的排最前面并带 `source: 'learned'`；图标面板顶部多了
「最近用过」一行。

#### 通过插件打开的应用，不会过一会儿自己关掉

这条曾经是真 bug。原来 `runPlan` 是：

```js
execFile(plan.file, plan.args, { timeout: 15_000 }, cb)   // ← 这行会杀进程
```

`timeout` 到点 Node 会 `kill` 这个子进程，而用户点开的记事本/Chrome 恰好就是它——
表现就是「通过插件打开了应用，过一会它自己关掉了；直接双击打开就不会」（双击时父进程是 explorer）。

现在：

```js
{ windowsHide: false, detached: true, stdio: 'ignore', env: userProgramEnv() }  +  child.unref()
```

- `detached`：脱离父进程组，父进程退出/被杀都不连累它。
- `stdio: 'ignore'`：不占管道（留管道的话子进程写满缓冲区会被阻塞，父进程退出还可能 EPIPE）。
- `unref()`：不让 Electron 宿主为等它而拖着不退。
- **不再有 timeout**：对「拉起来」这件事，超时毫无意义。

300ms 后 resolve `{ok: true, detached: true}`，只代表「进程起来了」，不代表它退出了。

##### `windowsHide` 必须关：起来了 ≠ 看得见

`windowsHide: true` 会给子进程加 `CREATE_NO_WINDOW`。`cmd.exe` / `powershell.exe` 是控制台程序，
加上这个标志后**进程确实起来了**、`tasklist` 看得见、退出码也正常，但用户看不到任何窗口——
表现就是「命令行打不开」。

实测对照（同一个 `cmd.exe`，只差这一个参数）：

| | `MainWindowHandle` |
|---|---|
| `windowsHide: true` | `0`（没有窗口） |
| `windowsHide: false` | `273224`（有窗口） |

这个 bug 从进程层面完全看不出来，只有查 `MainWindowHandle` 才现形。

##### 用户程序的环境不能被裁

`spawn-env.js` 里现在是**两个**函数，不要混：

| 函数 | 给谁 | 策略 |
|---|---|---|
| `minimalChildEnv()` | 我们自己的辅助进程（powershell 对话框、`reg`、`ls`） | 白名单，越少越好 |
| `userProgramEnv()` | 用户点开的东西 | 全量透传，按名字挡凭据 |

为什么用户程序不能裁：2026-12-02 的真实事故——「启动服务」里 nacos / redis / admin 三个 `.bat`
全部「点了没反应」，双击却能跑。根因是 `nacos.bat → startup.cmd` 第一行：

```bat
if not exist "%JAVA_HOME%\bin\java.exe" echo Please set the JAVA_HOME variable ... & EXIT /B 1
```

最小白名单里没有 `JAVA_HOME`，子进程里 `%JAVA_HOME%` 展开成空 → 条件成立 → **`EXIT /B 1` 静默退出**。
界面上没有任何错误，就是「点了没反应」。

用户点开的程序依赖哪些变量，我们**不可能穷举**（`JAVA_HOME`、`MAVEN_HOME`、`NODE_OPTIONS`……
换台机器就不一样）。所以策略反过来：全量透传，只按 `NEVER` 正则挡掉凭据类名字
（`KEY|TOKEN|SECRET|PASSWORD|PASSWD|CRED|AUTH|COOKIE|SESSION`）。

两种漏法的代价不对等：白名单漏一个 → 静默坏一次功能（难查）；黑名单漏一个 → 泄一次凭据。
而凭据类名字是可枚举的，功能依赖的变量不是——所以这里选黑名单。

验证：

```bash
node scripts/dev.mjs
```

`[10]` 组会同时守两条：`src/host.js` 用的是 `userProgramEnv()` 而不是 `minimalChildEnv()`，
且 `runPlan` 里是 `windowsHide: false`。`test/spawn-env.test.js` 另有真 spawn 的用例，
断言 `JAVA_HOME` 到得了子进程、`DEEPSEEK_API_KEY` 到不了。

这条 bug 有专门的回归脚本，因为它最容易被「顺手加个超时」改回去：

```bash
node scripts/alive-check.mjs
```

它会真的打开记事本，等 22 秒（旧的 `timeout` 是 15 秒，早就该杀了），
再用 `tasklist` 确认那个 PID 还活着。挂了说明又有人给它加回去了。

### 备份与导出：全量的、挑着的，两种都要

顶栏「⇅ 备份」下拉里有五件事：

| 选 | 做什么 | 什么时候用 |
| --- | --- | --- |
| ⬇ 导出成 JSON 文件（全量备份） | 把整份资源库（含分组树、条目、标签、学过的程序和图标）落成一个文件 | 换机器、上云盘、动手大改之前留个底 |
| 🎯 挑着导出…（只导一部分） | 打开一个分组树，勾哪些带走哪些 | 只把「项目」那一摊拷给同事，别把私人书签也带上 |
| ⬆ 导入…（逐条决定冲突） | 读一份备份，**先预览再决定**每一条撞车怎么处理 | 两台机器各有一半、合起来用 |
| 🔖 导入浏览器书签… | 解析 Chrome/Edge 导出的 `bookmarks.html`，书签里的目录变成左栏分组 | 从浏览器搬家 |
| ⇄ 用备份替换全部 | 丢掉当前库里所有东西，换成文件里的 | 换机迁移、从坏状态里回滚（会再确认一次，且按钮是红的） |

**「导出成 JSON」和「挑着导出」为什么是两个入口**：全量备份是应急动作，点了就该立刻下载，
不该再弹一个对话框让人勾东西；挑着导出是日常搬家，本来就该慢慢选。混成一个带选项的对话框，
应急时反而要多点两下。

**勾一个分组 = 勾它整棵子树**。点「项目」的意思显然是「这底下全要」，否则得一个个把子分组
也勾上，这功能就没人用了。反过来，如果某个子分组的父分组没被勾中，导出时它会自己升成森林根
（`parentId` 归 null），条目的 `nodeId` 也一起归 null —— 不这么做，导进来的那半边会挂在一堆
不存在的分组上。

### 导入：不许粗暴覆盖，每一条都让你自己决定

用户原话是「不能粗暴的覆盖导入」。所以导入分两步：**预览 → 应用**，而且预览和真正执行走的是
同一个 `planImport()/`applyImport()` 一套逻辑（预览里看到的就是最后落盘的）。

预览里会看到：

- 这份文件里有几个分组、几条资源、有几条和库里撞了
- **会新建 / 合并哪些分组**（从书签导入时，这些名字就是左栏要新长出来的目录）
- 每一条冲突单独一张卡，写着「库里已有『XXX』，在『常用网站』里」，配三个按钮：

| 决策 | 做什么 |
| --- | --- |
| 跳过 | 库里那条不动，这条不导（**默认**） |
| 覆盖 | 用文件里的内容盖掉库里那条，但**保留它的 id、所在分组、打开次数、最后打开时间** |
| 改名新增 | 当新的一条加进来，标题按资源管理器的规矩避重：`GitHub` → `GitHub (2)` → `GitHub (3)` |

默认一律「跳过」：猜错方向会毁数据，少导一条只是麻烦。列表头上还有「全跳过 / 全覆盖 / 全改名」
三个批量按钮 —— 二十条冲突一个个点太累，但批量也得是你先说要批。

几个刻意的做法：

- **决策按文档里的 `id` 索引**。预览发一次、执行再算一次，两次生成的临时 id 必然不同，
  按它索引就等于所有决策都丢了。
- **覆盖时保留打开次数和最后打开时间**。那是本地历史，不是备份该管的事 ——
  拿别的机器上的备份盖过来，不该让「我最常用的东西」变成从没用过。
- **覆盖目标已经被删了就退回「改名新增」**，而不是报个错让你白导一次。
- **同名分组合并只在同一个父分组下生效**。`开发/工具` 和 `常用网站/工具` 是两个地方；
  只按名字合并会把第二个「工具」并进第一个，条目就跑到别人家去了。
- **合并已有分组时一个字段都不改**。库里那个分组的图标、备注是你自己调过的，
  备份里的旧值不该反过来盖掉它。
- **导入结果会报修了几处**：备份可能来自旧版本，`normalizeState()` 修完会把「已修复 N 处」
  连同前三条说明一起显示，而不是默默改完让你以为一切正常。
- **新条目的 order 从目标层末尾接排**，不从头插 —— 导进来的东西排在后面，你原有的顺序不乱。

### 浏览器书签导入：目录直接变成左栏分组

拿 Chrome 的「书签 → 导出书签」或 Edge 的「收藏夹 → 导出」得到一个 `bookmarks.html`，
选它就行。解析是手写的标签扫描（`<H3>` 开文件夹、`<DL>` 进下一层、`<A>` 是书签），
**不用 DOM**：这条逻辑要能在 node 里跑测试，而 host 侧的单文件产物里根本没有 `document`。

- **只收能打开的协议**：`http` / `https` / `file` / `ftp`。`javascript:`、`chrome://`、
  `place:` 这类会被计数丢弃并在界面上说明 —— 塞进库里点一下必然失败，比不收更让人困惑。
- **书签里的文件夹就是左栏分组**，层级原样保留（这是用户明确要求的那条）。
- **空文件夹也建**。空分组也是一种组织方式，你以为它会消失、结果没消失，比多一个空目录更奇怪。
- 导入同样走那套「预览 + 逐条决策」：书签里某条网址库里已经有了，一样会让你选跳过/覆盖/改名。

顺带记一个被真机抓出来的时序 bug：拖拽时**落点必须在 `drop` 事件里现算**，
不能读 `dragover` 阶段写进 state 的那个 `zone`。`dragover` 里 `setState` 要等一次重渲才生效，
而 React 不保证在 `drop` 之前渲染完 —— 读旧闭包拿到 `undefined`，就一路退化到「放进去」。
用户看到的是「我明明拖到上边缘想换位置，结果塞进了这个分组」，而且**时对时错**
（宿主越快越不容易复现，集合里比独立插件更容易撞上）。
现在 `drop` 用事件自带的 `clientY` + `currentTarget` 现算，不依赖渲染时序；
有一条测试专门「只发 drop 不发 dragover」来守住它。

这四步光靠单元测试证不了：`pickFile()` 造的那个 `<input type="file">`
**从头到尾没被 append 到文档里**。如果浏览器不肯为游离的 input 弹选择框，
整个导入功能就是死的 —— 而所有测试（包括断言「我们调用了 input.click()」的那种）
照样会绿。所以有一条专门开真 Edge 的脚本把这条链路走一遍：

```bash
node scripts/smoke-import.mjs
```

它还会验一件容易漏的事：**导入完成后能清干净**。第一版的清理按「标题里带标记」
匹配节点，结果书签文件的顶层容器（叫「书签栏」）不带你设的标记，
静悄悄挂在你选的父分组下变成了永久垃圾。现在改成「导入前后各拍一次快照，删差集」，
跟名字无关。这个 bug 是真的留在过你库里一次，所以写成了回归项。

### 数据安全上的几个刻意设计

- **目标只从库里取**。`POST open` 只接受条目 id，绝不接受请求里传来的路径。
  这样即使面板被 XSS，能打开的也只是你已经收进库里的东西。
- **不过 shell**。所有打开都用 `execFile(file, args[])`，参数是数组。
  路径里有空格、`&`、中文、括号都不用转义，也没有引号注入的余地。
- **路径类型只做格式校验**，不校验文件是否存在——常见用法是先记下还没 clone 的仓库、
  现在没插的移动硬盘。找不到时界面上会显示一个小标，而不是把条目删掉。
- **写盘是原子的**：先写 `.tmp` 再 rename，中途断电不会留半个 JSON。
- **任何脏数据都不该让面板打不开**：`normalizeState()` 永不抛错，遇到
  版本不符 / 条目缺目标 / id 重复 / 父分组不存在 / openerIndex 越界，都会就地修好
  并返回一句中文说明，界面上以「已修复 N 处」提示。

### 后端接口（前缀 `/resource-nav`，集合里是 `/workbench-hub/plugin/<id>/resource-nav`）

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `state` / `` | 整份资源库（含 stats / tags） |
| GET | `meta` | 平台、数据文件真实路径（界面统计条用它） |
| GET | `export` | 导出 JSON（带 `content-disposition`） |
| GET | `opener-candidates?type=&target=` | 这个条目能用哪些程序打开 |
| POST | `item` | 增 / 改 / 删（`{...}` / `{id,...}` / `{id,delete:true}`） |
| POST | `node` | 分组增 / 改 / 删（删除要 `cascade`，否则 409 让你确认） |
| POST | `node/move` | 换父分组（成环会被拒），可带 `index` 指定插到另一位 |
| POST | `item/move` | 条目换分组，可带 `index`；`nodeId: null` = 取消分组 |
| POST | `item/reorder` | **拖拽排序**：一次提交该层完整顺序，order 收敛成 0..n-1 |
| POST | `item/batch` | **批量删除**：`{ids}` 一次删完只写一次盘，回 `deleted` 和 `missing` |
| GET | `duplicates` | **查重复**：按类型+目标分组，回 `{groups, stats}`，只读不删 |
| POST | `node/reorder` | 同上，分组层 |
| POST | `settings` | 视图 / 排序 / 折叠状态 / `lastNode`（上次停在哪个分组） |
| POST | `asset` | **传图**：`{dataUrl}` → `{name,bytes,mime}`（12MB 请求上限，图本身 8MB） |
| GET | `asset/<name>` | **取图**：`immutable` 强缓存，只认 `^[a-f0-9]{16}\.(png\|jpg\|gif\|webp\|bmp)$` |
| GET | `asset` | 图片目录占了多少、哪几张没人引用 |
| POST | `asset/sweep` | 清掉没人引用的图（**只在你显式点的时候跑**） |
| GET | `export` | 导出整库 JSON（带 `content-disposition`） |
| POST | `export/select` | **挑着导出**：`{nodeIds, itemIds}`，勾分组自动带整棵子树 |
| POST | `import/preview` | **只算不写**：返回冲突清单和分组计划，供界面逐条决策 |
| POST | `import/apply` | 按 `decisions` 落库（`skip` / `overwrite` / `rename`，默认 skip） |
| POST | `import/bookmarks` | 解析 `bookmarks.html`，返回解析结果 + 计划（`withDoc` 时带上同构文档） |
| POST | `import` | 老接口，保留兼容（`mode:'replace'` 覆盖，默认按 id 合并） |
| POST | `open` | 打开一条（`{id, openerIndex?, dryRun?}`，目标只从库里取） |
| POST | `filter` | 按关键词 / 标签 / 分组 / 类型筛（GET 会 404，只收 POST） |
| POST | `probe` | 批量探活路径是否存在（最多 500 条） |
| POST | `reveal` | 在系统文件管理器里定位一条（`{id, dryRun?}`，同样只从库里取） |
| POST | `pick` | 开系统对话框挑文件/文件夹/程序（阻塞到真人点完，并发请求回 409） |
| POST | `learn` | 记下你手挑的程序/图标（`{kind: opener 或 icon, ...}`） |

`item/reorder` 和 `node/reorder` 为什么不复用 `item/move` 一条条改：拖着放一次
要发 N 个请求，中间任何一条失败都会留下「顺序改了一半」的状态；而且 order 每次
max+1 会无限增长。一次提交整层顺序，既是一次原子写盘，又能把 order 收敛回来。

**跨层移动为什么不能也走 reorder**：`reorder` 的前提是「这些 id 都属于同一层」。
把一级目录拖进一个二级目录之后，源分组已经不在目标那一层里了——这时再发 reorder，
后端只会回「这些分组不在目标层」。所以拖到目标行的**上下边缘**时：

- 同层 → `node/reorder`（一次原子重排）
- 跨层 → `node/move {id, parentId, index}`（后端一次落好位，order 一起收敛）

这条修的是用户报的「一级目录拖进二级之后就拖不回一级了」。
除「拖到某个一级目录的上下边缘」，左栏树底下还有一片 `拖到这片 = 移回最外层` 的落点——
全折叠的时候屏幕上没有一级目录可见，只靠边缘拖是回不去的。

---

## 开发

这个插件的开发循环刻意做得比 workbench-hub 那套快得多。原因写在
`scripts/dev.mjs` 顶部：那边 191 套 / 4827 项跑 200 秒，还要起 Electron 做 CDP，
而绝大多数改动的错误层次是「逻辑算错了」和「契约写错了」，这两层根本用不到浏览器。

```powershell
node scripts/dev.mjs          # 全绿 10 秒左右：静态契约 + 457 个用例
node scripts/dev.mjs --watch  # 改文件自动重跑
node scripts/dev.mjs --live   # 加上打真 DSH 的 HTTP 探测（要求插件已装并启用）
node scripts/build-client.mjs # dist/client.src.js → dist/client.js（含语法与契约检查）
node scripts/build-host.mjs   # src/**/*.js → dist/host.js（单文件后端产物）
node scripts/cache-check.mjs  # 验「只改子模块、不重启 DSH 也能生效」（集合侧）
node scripts/guard-check.mjs  # 子进程里真抛两种异步异常，验自保护拦得住
node scripts/alive-check.mjs  # 真打开记事本等 22 秒，验「应用不会被插件收掉」（约 25 秒）
node scripts/repeat-smoke.mjs smoke-ui.mjs 5   # 连跑冒烟抓随机失败
node scripts/pick-check.mjs    # 真机验「手挑的程序/图标能直接复用」+ 对话框并发保护
node scripts/verify.mjs       # 只跑静态契约（8 组，约 60ms）
node scripts/test.mjs         # 只跑逻辑测试
node scripts/live-check.mjs   # 只跑真机 HTTP 探测（独立插件，前缀 /resource-nav）
node scripts/smoke-ui.mjs     # 真浏览器点一次独立插件（28 节，约 90 秒）
node scripts/smoke-ui-hub.mjs # 真浏览器点一次集合内的面板（16 节，约 40 秒）
node scripts/smoke-import.mjs # 真浏览器验导入：文件选择框、逐条决策、书签目录变分组（约 30 秒）
node scripts/smoke-clip.mjs   # 真浏览器验剪贴板：三档各读回一次，看放进去了哪几格（约 30 秒）
node scripts/shot-check.mjs   # 真浏览器验 composeShot：从 dist/client.js 抠出那份函数真画一张长图（约 15 秒）
node scripts/demo-seed.mjs    # 灌一份示例资源库（--clear 先清空；非空库会先备份并要求 --allow-clear）
node scripts/shots.mjs        # 重生成预览图（--keep 拍真实内容不动数据；灌示例前同样要过安全门）
```

### 会动数据的脚本都有安全门

`demo-seed.mjs --clear` 和 `shots.mjs`（默认模式）都要先删掉现有内容再灌示例数据。
这两个脚本以前**没有任何防护**，我在自己的真实资源库上跑了一次 `shots.mjs`，
整库 4 个分组 / 15 条资源当场被清空 —— 而且是走 HTTP 接口删的，
和你在界面上点删除走的是同一条路，没有任何隔离。

现在它们都必须过 `scripts/lib/destructive-guard.mjs`：

| 库的状态 | 行为 |
| --- | --- |
| 空的 | 直接放行，不备份也不啰嗦（第一次用不该被挡） |
| 有内容 | **先自动导出到 `backups/<用途>-<时刻>.json`，然后停下并 exit 2** |
| 有内容 + `--allow-clear` | 备份之后放行 |

`shots.mjs` 还有第三个模式 `--keep`：不灌示例数据，直接拿你库里的真实内容拍图。
平时重拍预览图该用这个 —— 它一个字都不会改你的数据。

**这些脚本以后长什么样都行，这条规矩不能破**：任何「先清空再写入」的脚本，
第一步必须是把当前内容导出成文件落盘，第二步才是问要不要继续。
顺序不能反 —— 问的时候用户可能已经忘了自己库里有什么，
而「他点错了」不构成丢数据的理由。

测试盯着这一层：`test/guard.test.js` 五例，其中一例专门断言
「拒绝的时候备份也已经写好了」。

改完 `src/host.js` 想在**集合里**看到效果，还得多两步（集合会缓存副本和模块）：

```powershell
node -e "import('./scripts/live.mjs').then(async m=>{const c=await m.connect({});
  await c.request('/workbench-hub/hub/refresh-copy','POST',{id:'dsh-resource-nav'});
  await c.request('/workbench-hub/hub/restart-host','POST',{id:'dsh-resource-nav'});})"
```

> **改的是 `src/host/` 下的子模块（比如 `openers.js`）时，上面两步不够。**
> 集合的 `host-runner.js` 只给**入口文件**加 `?wbhub=<指纹>` 做 cache-bust，
> 静态 `import` 进来的子模块没有；Node 的 ESM 模块图一旦加载就固定，
> `restart-host` 只是重建了 ctx，没清模块图 —— 于是你改了代码、重启了工作台，
> 跑的**还是旧逻辑**，而且不报任何错。这时候只能重启整个 DSH：**你自己完全退出
> DSH（关窗口不算，旧进程还占着端口），再重新打开。**
>
> 这一步没有脚本、没有接口、没有按钮，是刻意的：agent 自己就跑在这个 DSH 里，
> 让它去杀宿主，等于把它正干活的这个会话一起杀掉。仓库里也不许留有能干这事的
> 东西（`restart-dsh.cmd` / `restart-and-check.cmd` 早就删干净了，
> 有几套测试专门断言它们不存在）。

### 这条流水线有多快（这就是「快速开发验证」的答案）

| 步骤 | 命令 | 实测耗时 | 什么时候跑 |
| --- | --- | --- | --- |
| 静态契约 | `verify.mjs` | ~60ms | 每次保存（`--watch` 里自动） |
| 逻辑测试 | `test.mjs` | ~2.2s | 每次保存 |
| 构建（界面） | `build-client.mjs` | ~40ms | 改了 `client.src.js` |
| 构建（后端） | `build-host.mjs` | ~120ms | 改了 `src/**/*.js` |
| 真机后端 | `live-check.mjs` | ~1.5s | 改了 host 路由 |
| 真浏览器 | `smoke-ui*.mjs` | 8s / 12s | 改了界面才跑 |

日常循环 `node scripts/dev.mjs --watch` 是 **1~3 秒**级的反馈。作为对照，
workbench-hub 那套全量是 191 套 / 4827 项 / 200 秒，而且并发化之前是 171 秒。

差距不在「谁的测试更严谨」，在**分层**：

- 能用纯函数测的，就不要起进程（打开命令构造、树操作、筛选全是纯函数）。
- 能进程内调 handler 的，就不要监听端口（假 req/res 足够，一套路由契约 80ms）。
- 界面的**逻辑**用迷你 React 在 Node 里测（300ms）；界面**真的能挂载**这件事
  只由两个 Playwright 脚本证明，各点一次，不重复覆盖。
- 只有「必须真浏览器才知道」的东西才留给 Playwright —— 比如「侧栏折叠态按钮不可见」
  这种坑，纯 DOM 断言发现不了。

**为什么不学 workbench-hub 那 13 个 CDP 脚本：** 那套是为了在没有 playwright 的
环境里手搓 CDP 协议（`PUT /json/new`、`__reactProps` 强点、等 `innerHTML` 三帧稳定）。
本机 profile 里就有 `playwright-core`，用它写一个 200 行的脚本顶十几个 CDP 脚本，
而且真跑浏览器。前提是 `import` 得走绝对路径：

```js
const { chromium } = await import(pathToFileURL(path.join(
  os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'playwright-core', 'index.mjs')).href)
await chromium.launch({ channel: 'msedge', headless: true })
```

直接 `import 'playwright-core'` 会 `ERR_MODULE_NOT_FOUND`，因为它不在本项目的
`node_modules` 里。

### 为什么不用 `node --test`

`node --test` 会为每个测试文件 spawn 一个带管道的子进程，在受限沙箱里直接
`spawn EPERM`。`scripts/test.mjs` 改成在一个进程里依次 `await import()`
每个 `*.test.js`，全量 160 例只要 2.3 秒——顺带还省掉了进程启动开销。

### 测试分四层

| 层 | 文件 | 测什么 | 耗时 |
| --- | --- | --- | --- |
| 纯函数 | `test/tree|query|openplan|store.test.js` | 树操作、筛选、打开命令构造、脏数据修复 | ~60ms |
| 平台解析 | `test/openers.test.js` | 注册表输出解析（中文 Windows 的 `(默认)`、GBK 乱码、带引号路径） | ~10ms |
| 路由契约 | `test/host.routes.test.js` | 直接调 handler，不监听端口：增删改、级联删除、导入合并、打开拒绝注入、缓存失效、拖拽排序 | ~90ms |
| 组件渲染 | `test/client.render.test.js` | 加载**真的** `dist/client.js`，用自写的迷你 React 渲染，点按钮、填表单、拖放、断言落盘 | ~320ms |

`test/openers.test.js` 的夹具全部是**本机真实抓到的字符串**，不是手编的理想格式。
它存在的原因很直接：注册表解析这一层原本一行测试都没有，于是两个 bug 一起漏了过去——
中文 Windows 把默认值名字本地化成 `(默认)`（经 GBK 乱码成 `(Ĭ��)`），`reg.exe` 输出的
又是系统 ANSI 代码页，只看 `name === '(Default)'` 就一个值都匹配不到，而且**不抛任何错**，
界面表现是「候选程序列表永远是空的」。

`test/helpers/mini-react.js` 是本机没有 react/react-dom/jsdom 时的替代品：
它实现了 `createElement` / `useState` / `useEffect` / `useMemo` / `useCallback` /
`useRef` / `Fragment`，按渲染路径缓存组件实例，并且**像真 React 一样把
`props.children` 传给组件**（少了这一步，所有 `<Dialog>…</Dialog>` 都会渲染成空盒子）。

它还实现了真 React 的另一条硬规则：**同一次渲染里 hook 的数量和顺序必须和上次一致**，
不一致就抛错（React 报的是 #310）。这条是踩过一次之后补的——

> 键盘支持的 `useEffect` 一开始写在 `if (!s) return …` 早退之后。数据从 `null` 变成有值
> 那一帧 hook 数量突然多 1 个，真 React 直接抛 #310，**整个 main 槽位崩掉、面板根本不出现**，
> 而当时 310 个用例全绿（现在是 457）。原因是迷你 React 只按序号取/建 hook，多调一个就默默多建一个，
> 从来不校验。真机冒烟才抓到（`console.error` 里那句 `Minified React error #310`）。
> 现在 mini-react 会抛「hook 数量变了：上次 N 个，这次 M 个」，并且
> `test/client.render.test.js` 里有一条专门**逆向验证这个校验器本身**的用例：
> 造一个故意犯错的组件，断言 mini-react 必须报错。

### 界面验证：为什么是两个脚本而不是十几个 CDP 脚本

workbench-hub 那边有 13 个 `cdp-*.mjs`，要手搓 CDP 协议（`PUT /json/new`、
用 `__reactProps` 强点、等 `body.innerHTML` 连续三帧不变…）。这里的做法是
用 profile 里已有的 `playwright-core` 驱动本机 Edge，两个文件覆盖两种宿主：

| 脚本 | 宿主 | 验的东西 |
| --- | --- | --- |
| `smoke-ui.mjs` | 独立插件 | boot 里有本插件 → 点侧栏入口 → 面板挂载 → 建条目 → 刷新后还在 → 右键换程序 → 拖拽换位 → 从应用清单挑应用 → 四层嵌套 + 左栏条数含子分组 → 回车提交弹窗 → 左栏搜分组（折叠着也能搜到）→ 键盘（Esc 关菜单 / 上下键走）→ **图标能选能填** → **挑文件的按钮在** → **一级目录拖进二级后能拖回一级** → **备份下拉五项齐、导出的 json 能解析** → **挑着导出时勾父分组带子树、空选不给导** → **查重拦住第二次存** → **最近打开排序真的变了** → **编辑器里能选分组且默认落在当前组** → **「未分组」点进去看得见明细** → **多选三次真点、批量删一次请求删干净** → **查重复：真列出、真勾、真删** → 清掉（**28 节**） |
| `smoke-ui.mjs` / `smoke-ui-hub.mjs` 的拖拽节 | 两个宿主 | 拖拽落点必须在 `drop` 里现算 —— 独立插件连跑 4 次、集合连跑 3 次都稳定（修之前集合里同一项时对时错） |
| `smoke-import.mjs` | 独立插件 | 点「导入…」真的弹出文件选择框 → 向导出现 → 撞车默认跳过 → 改名新增两条都进 → 清完你原有的没少；书签入口 → 常驻摘要 → 目录层级变分组 → 可选父分组 → `javascript:` 被跳过 |
| `smoke-ui-hub.mjs` | 工作台集合 | 后端前缀 200 → 进「工作台」→ 点卡片 → 面板挂载 → **数据落在集合隔离目录** → 建条目 → 换程序 → 拖拽 → 挑应用 → 四层嵌套（集合隔离路径再验一遍）→ 左栏搜分组 → 回车提交弹窗 → 键盘 → **集合里也能拖回最外层** → 清掉（**16 节**） |

另外两个脚本不打界面，但会真的碰系统：

| 脚本 | 验的东西 |
| --- | --- |
| `pick-check.mjs` | 手挑过的程序/图标进了 `settings.learned`，下次 `opener-candidates` 里排第一；并发请求选择框时第二个回 409 |
| `alive-check.mjs` | 真开一个记事本，等 22 秒（旧的 `timeout` 是 15 秒），确认它没被插件收掉 |

`smoke-ui-hub.mjs` 里有一条断言值得单独说：
它断言统计条里的数据文件路径必须包含 `workbench-hub` 和 `plugin-home`，
且**不能**是 `~/.dsh/resource-nav/state.json`——那说明插件在集合里串到了独立插件的数据。
这条是「集合里的插件和外面的不一样」这类事故的直接探针。

两个实测坑（用真浏览器才发现的，写进脚本注释免得下次又踩）：

- DSH 侧栏默认收成 20px 宽的 icon rail，里面所有面板按钮 `getBoundingClientRect()`
  都是 `0x0`，Playwright 判定 `not visible`，`locator.click()` 会重试到超时。
  入口按钮只能用 DOM 的 `.click()` 触发——走的还是 React 自己的 `onClick`，
  只是跳过 Playwright 的可见性前置检查。
- 集合里的条目是 `<div class="wh-card" onClick>` 不是 `<button>`，
  而且要按 `.wh-card-t` 的文本精确匹配，否则会点到导航栏里同名的列表项。
- **卡片名不是包名**。集合的 `resolveDisplayName` 有一条回退链：用户改过的名字 →
  插件自己注册左栏时写的 label → `package.json` 的 `displayName` → `locale/zh.json`
  的 `meta.title` → 市场目录里的中文名 → 从描述里捞一个。
  一开始只写了 `description`，于是它被捞成「资源导航**面板**」，而脚本按
  `dsh-resource-nav` 精确匹配卡片 → 永远点不到。现在名字写在 `locale/zh.json`
  的 `meta.title` 里（DSH 插件中心也认这一份，见 `docs/DETAIL.md`），脚本也改成
  先查 `/workbench-hub/hub` 用 **id** 找到这条、再拿它的 `name` 去点
  （用户以后自己改名也不会让冒烟假红）。
- **页面内外的 URL 前缀规则相反**。面板一挂载，集合客户端就给 `window.fetch` 打了补丁，
  会把 `resource-nav/state` 这类相对路径补成 `/workbench-hub/plugin/<id>/...`。
  所以在 `page.evaluate` 里必须用**相对前缀**；而页面外 `conn.request()` 直连 DSH，
  必须用**完整前缀**。两边写反的表现是 404 `{"error":"这个工作台没有可用的后端"}`
  （双重前缀）或误操作到独立插件那份数据（清理永远清不掉、复核永远看到旧数据）。

#### 一个花了很久才定位的假 bug：面板 600ms 后自己消失

如果你自己写界面测试，点完入口面板正常渲染、约 600ms 后 DOM 整棵被换回会话视图，
`error` / `unhandledrejection` / `console.error` **全都是空的**——别怀疑插件写错了。

定位过程与结论：

- 对照组排除了「本插件特有」：内置的「插件」面板、集合的「工作台」面板
  在同一个时间窗里点击，表现完全一样（挂载几百毫秒后被顶掉）。
- 只要点得够晚（>3s）就 100% 稳定。
- 所以这是 **shell 启动期恢复会话** 的行为，它会把已经选中的 `main` 槽位重置回
  `conversation`，跟插件本身无关。

两个脚本里的 `waitForShellQuiet()` 就是干这个的：等 `body.innerText` 连续 600ms
长度不变（实测收敛点 4.0~4.7s），代表恢复阶段的批量渲染已经收敛。
用「正文静止」而不是固定 `sleep(5000)`，是为了机器一忙也不假红。

#### 正文安静了还不算完：shell 自己的两个全屏浮层

等完「正文静止」之后还有两样东西会挡住点击，而且**症状一模一样**：Playwright 报
`locator.click: Timeout 15000ms exceeded`，日志里写「`<div role="status" class="bt-opening">`
intercepts pointer events」。注意它挡的是**整个页面**，包括插件面板里的按钮。

| 浮层 | 出现时机（实测） | 长什么样 |
| --- | --- | --- |
| `.bt-priv-layer` 里的 `.bt-priv-dialog` | 两台机器第一次打开 DSH 时 | 「帮助改进 DS Bot」遥测同意框，带一层全屏 `.bt-scrim`（`z-index:65`） |
| `.bt-opening` | 页面活了 ≈3s 出现、≈5s 消失 | `position:fixed; z-index:30`，占满视口，文字「Chief正在打开…」 |

两个关键事实：

- **DOM 的 `.click()` 不受影响**。它们挡的是命中测试，`element.click()` 绕过命中测试
  照样触发 React 的 onClick。所以脚本里到处用 `page.evaluate` 点的地方从来没事，
  只有少数几处图省事用 `locator.click()` 的会挂——一度以为是新加的多选按钮把它们
  顶坏了，查了半天发现跟插件毫无关系。
- **`.bt-opening` 出现在 `waitForShellQuiet()` 判「静止」之后**。所以光等正文安静
  不够，还得等它退场。

`smoke-ui.mjs` 现在有两道闸：`dismissShellFirstRunDialog()`（点「全部关闭」再点
「继续」，检测不到就 no-op）和 `waitForNoOverlay()`（用 `performance.now() < 6000`
先垫掉前 6 秒，再等 `.bt-opening` / `.bt-scrim` 都消失）。都挂在
`clickSidebarEntry()` 里，而不是写在每个调用点——脚本里开面板有十几处，漏一处就假红。

> 顺带说一个只在真机才现形、单测抓不到的东西：`.bt-opening` 只出现 2 秒左右，
> 但在那 2 秒里用户点什么都没反应。这类「窗口期」问题只能靠真浏览器验证。

### 自保护：不让一个插件拖垮整个 DSH

DSH 内核的 `installFailLoud()` 对**任何**未捕获的 rejection / exception 都直接
`proc.exit(1)` —— 这是刻意的（不做带病运行）。所以插件在宿主进程里必须自己
兜住属于自己的错误，否则一次 `undefined.warn` 就能让整个应用消失。

`src/host/self-guard.js` 就是这么一层：装上 `uncaughtException` 和
`unhandledRejection` 两个监听，**只吞堆栈指向本插件目录的**，别人的原样抛回。
两个细节值得知道：

- 监听器按插件目录**引用计数共享**一对。不共享的话，热重载时「新 apply 早于
  旧 dispose」会让监听器越堆越多，跑到第 11 个就 `MaxListenersExceededWarning`。
- 判不出来（异常没有 stack）时**保守认为是自己的**并记日志。宁可多记一行，
  也不放一个可能属于自己的错误去杀进程。

`scripts/guard-check.mjs` 在**子进程**里真装自保护、真抛两种异步异常，断言进程
还活着。为什么必须开子进程：往真 DSH 里注入探针再重启验证行不通 —— agent 自己
就跑在 DSH 里，一重启就把自己这个会话一起杀了，用户看到的是
「DSH 又崩了」。**验证手段本身不能造成故障**，这是踩过一次才学会的。

### 一个差点被缓存吃掉的 bug（顺手记下，因为很难查）

`store-file.js` 的 `load()` 原本只比 `mtimeMs` 决定要不要重读文件。NTFS 的 mtime
精度有限，两次写盘落在同一毫秒时 mtime 完全相同 —— 缓存会误判成「文件没变」，
继续返回内存里的旧数据。表现是：**你手改了 `state.json`，界面上一点反应都没有。**

它是被一条随机失败的测试暴露出来的（`存档被手改坏 → 仍然能读出来`，跑十次红一次）。
修法是把指纹从 `mtimeMs` 换成 `mtimeMs + ':' + size`，多一次 `statSync`、不用读文件。
`test/host.routes.test.js` 里留了一条专门的回归用例：先写一份，再换成另一份并把
`utimesSync` 把 mtime 改回原值，然后断言读到的是新内容 —— 回退成只看 mtime 立即变红。

顺带一提：**随机失败的测试要么修掉、要么删掉，不能重跑到绿就算过。**
这条一跑就绿的用例，掩盖的是一个用户真会遇到的数据不同步问题。

### 构建

不打包。`dist/client.js` 是从 `dist/client.src.js` 剥注释生成的，理由和
`@liustack/modlens` 一样：这个 bundle 只有 react 一个外部依赖，由宿主提供，
引入 esbuild/rollup 只会多一层「构建产物和源不一致」的事故面。
`build-client.mjs` 用 `new Function(source)` 让 JS 引擎自己做语法检查，
再断言几条加载期契约（`__ModuleLoader__.load`、main / sidebar.panellist 两个 slot、
`var API = 'resource-nav/'` 这个字面量），最后拒绝以 `/` 开头的 `fetch` 路径。

**后端也是单文件产物：`dist/host.js`。** `build-host.mjs` 把 9 个模块按依赖顺序
内联进一个文件，剥掉所有相对 `import`，并在合并后的作用域里查顶层重名
（真撞了会 `SyntaxError: Identifier 'x' has already been declared`）。
它用 `node --check` 而不是 `new Function` 做语法自检 —— 产物里有 `import.meta.url`，
而 `import.meta` 只在真模块里合法，`new Function` 会报
`Cannot use 'import.meta' outside a module`（是自检手段不对，不是产物错）。

> **为什么后端也必须单文件**：工作台集合的 `host-runner.js` 只给**入口文件**加
> `?wbhub=<指纹>` 做 cache-bust，入口静态 `import` 的子模块**没有指纹**。
> Node 的 ESM 模块图一旦加载就固定，`refresh-copy` + `restart-host` 只重建 ctx、
> 不清模块图。于是「改了 `core/openplan.js`、部署副本里明明有新函数、进程里却是
> 旧版本」——表现是 `加载 host 模块失败：The requested module './core/openplan.js'
> does not provide an export named 'buildRevealPlan'`，以及随后的接口 404。
> 这个坑踩了三次，单文件之后指纹挂在唯一那个文件上，`scripts/cache-check.mjs`
> 就是专门用来盯着它不再复发的。

> `var API = 'resource-nav/'` 这一行不要改。工作台集合的 `detectClientPrefixes()`
> 就是靠 bundle 源码里的这个字面量来推断「这个插件的后端前缀是什么」，
> 扒不到就整个后端 404。

---

## 目录结构

```
resource-nav/
├── package.json            # DSH 靠 dsh.bundle.patch / dsh.client / dsh.workbench 发现插件
├── cordis.patch.yml        # 插件插入点，name 必须等于包名
├── icon.svg                # 插件中心列表用的图标（原创，明暗主题都可读）
├── LICENSE                 # MIT
├── locale/                 # 插件中心读 meta.title / meta.description / meta.detail
│   ├── zh.json
│   └── en.json
├── docs/
│   ├── DETAIL.md           # 插件详情页正文（做什么 / 怎么用 / 已知限制）
│   └── preview.svg         # 详情页唯一一张 feature image，640×300
├── src/
│   ├── host.js             # 只做路由 + 执行打开；业务规则都在 core/
│   ├── core/
│   │   ├── ids.js          # 带随机前缀 id（自增 id 在两份库合并时会撞号）
│   │   ├── tree.js         # 分组树：子节点/路径/后代/移动/成环检测/扁平化
│   │   ├── query.js        # 搜索索引、标签统计、筛选、排序
│   │   ├── openplan.js     # 纯函数：算出「要执行什么程序 + 什么参数」，不做 IO
│   │   ├── transfer.js     # 挑着导出 / 导入预览 / 逐条决策落库（全靠纯函数，可单测）
│   │   ├── bookmarks.js    # 解析 bookmarks.html，文件夹转分组（手写扫描，不依赖 DOM）
│   │   └── store.js        # schema 版本、脏数据修复、条目/分组的构造与校验
│   └── host/
│       ├── openers.js      # 注册表 / /Applications 里扒候选程序（解析部分是纯函数）
│       ├── assets.js       # 图片存取：data URL 落盘、按 hash 命名、只收光栅图
│       ├── picker.js       # 系统文件对话框：PowerShell / osascript 两套脚本 + 结果解析
│       ├── store-file.js   # 单文件 JSON，原子写，按 mtime 缓存
│       └── self-guard.js   # 拦住本插件逃出来的异步异常，别让它拖垮 DSH（见下）
├── dist/
│   ├── host.js             # 生成的单文件后端产物（package.json 的 main 指这份）
│   ├── client.src.js       # 手写客户端，唯一来源
│   └── client.js           # 生成的，不要手改
├── test/                   # 四层测试 + 三个 helper
└── scripts/                # dev / verify / test / build-client / build-host / cache-check
                            # / guard-check / live-check / smoke-ui / smoke-ui-hub / smoke-import
                            # / repeat-smoke / pick-check / alive-check / demo-seed / shots
```

`locale/`、`docs/`、`icon.svg`、`LICENSE` 这四样不是「可选的文档」，是 DSH 插件中心
的硬要求：没有 locale 就没有标题和描述（列表里显示包名 + 空描述），没有 icon 就是
通用图标，声明了 `meta.detail` 就必须在 `docs/DETAIL.md` 里恰好放一张 feature image。
`node scripts/verify.mjs` 会逐条检查，`package.json` 的 `files` 也要带上它们 ——
`link:` 安装时 `files` 不过滤，但打包发布时少一项就少一份。

---

## 边界与已知限制（如实说明）

1. **打开外部程序这一层不受 DSH 沙箱保护。** 集合的沙箱里 `ctx.get('shell')` 会抛
   `SHELL_UNAVAILABLE`，所以本插件直接 `import('node:child_process')` —— 沙箱只拦
   服务调用和 fs 路径穿越，不拦模块导入。这属于既定边界：能装插件的用户本来就能跑
   任意代码，但**要在装之前知道这一点**。
2. **候选程序列表是启发式的。** App Paths 注册表覆盖不到便携版程序（很多绿色软件
   不写注册表），所以界面上永远留了手填 exe 路径的入口。
3. **没有全文索引。** 大目录里找文件名请用系统搜索；这个面板的目的是「把你已经知道
   要用的东西放在手边」。
4. **没有云同步。** 导出 JSON 丢进你的同步盘或 git 即可；不做账号体系。
5. **Agent 工具还没做。** 给 Agent 开放 `list_resources` / `open_resource` 是 V0.2 的
   核心增值点，但当前 DSH 版本没有已验证的插件侧 tool 注册 API（`cordis_inspect`
   的 host Tool provider 只列出内置工具），所以这一版先把面板和人用好。
6. **应用类型不校验是不是真的可执行。** 填错会在打开时报错，不会在保存时拦住你。
7. **Windows 是主战场，mac/Linux 是「能跑但没在真机上验过」。** 系统对话框两套都写了
   （PowerShell / osascript），打开方式也按平台分了支（win32 走 `rundll32`+`cmd /c start`、
   darwin 走 `open` / `open -a`、其余 `xdg-open`），但我手上只有 Windows 一台机器，
   mac 那条路径是照着 API 写的、有单元测试但**没有真机点过**。Linux 的对话框还没接
   （会如实回「这个平台还没接系统对话框，先手动把路径填进来」，不假装支持）。
   候选程序枚举在 mac 上走 `/Applications` 与 `~/Applications` 扫 `.app`，Windows 走注册表
   App Paths + 扩展名关联；Linux 目前只有 `xdg-open` 和手填。

---

## 路线图

- **V0.2**：Agent 工具（`list_resources` / `open_resource` / `search_resource_by_tag`）。
  卡在 API 上，不是卡在实现上：当前 DSH 没有已验证的插件侧 tool 注册入口
  （`cordis_inspect_query` 的 host `Tool` provider 只列出内置工具，profile 里
  所有第三方插件的 `src/host.js` 也都没有 `registerTool` 的用法）。等这个 API 露出来
  再接，接法已经想好：三个纯函数直接复用 `src/core/query.js` 和 `openplan.js`。
- **V0.2**：条目右键菜单贡献（`contextMenu.content` 这个 keyed slot 的已占 key 只有
  `session` / `tab`，`resource-nav` 可用），让会话里的文件路径一键收进资源库。
- **V0.3**：图标自动抓取（favicon / exe 图标）、导入浏览器书签 HTML、
  导入 Beekmark 备份、相对路径支持（整个项目目录搬迁后不用改条目）。
- **V0.4**：多标签页拖拽排序、批量导入文件夹、Windows 开始菜单枚举。

---

## 右键菜单（这次打磨的重点）

![条目右键菜单](dist/preview-menu-item.png)

![分组右键菜单](dist/preview-menu-node.png)

左图是条目菜单：第一行告诉你这是什么类型、有没有置顶；「打开」在最上面（最常用
的东西不该要滚屏才找得到）；候选程序收进「▸ 用其它程序打开」子菜单——之前 40 个
候选直接铺开，菜单比屏幕还长；「复制路径」「复制打开命令」「在文件夹中显示」是
整理目录时真正会用到的动作；删除单独隔开并且是红的。

右图是分组菜单：新建子分组 / 在这里添加资源 / 重命名改图标 / 只看这一组 / 删除分组。
删分组会先说清「连同 N 个子分组、M 条资源一起删除」，不会再弹浏览器的 confirm。

两张图都是真机 Edge 拍的，不是设计稿。

### 键盘也能用

菜单和确认框不能只认鼠标，否则用惯了键盘的人会被困在浮层里。现在：

- `Esc` 关掉最上层的浮层。顺序是**确认框 → 菜单 → 分组编辑 → 条目编辑**，
  因为确认框带遮罩压在菜单之上。顺序反了会出现「按 Esc 关掉了下面的编辑器、
  确认框还在」这种怪事（这个顺序 bug 真的存在过，有回归测试钉住）。
- 菜单打开时 `↑` `↓` 在菜单项之间移动（首尾会绕回），`Enter` 执行当前聚焦项，
  没有聚焦时走第一项。
- 菜单没开时按 `↑` `↓` `Enter` 什么都不做——不能偷偷把资源打开。

---

## 批量删除（多选模式）

单条删除走右键菜单就够；一次清理二三十条时，一条一条点右键是没法用的。顶栏
「☑ 多选」进去，左键的语义从**打开**变成**勾选**：

| 动作 | 效果 |
| --- | --- |
| 点一下卡片 / 列表行 | 勾上或取消这一条 |
| 按住 `Shift` 再点 | 从上次点的那条到这条，**整段**一起勾（方向跟着锚点走） |
| 「全选当前 N 条」 | 只勾**当前看得见**的这批 |
| `Esc` | 退出多选，勾选清空 |
| 「🗑 删除勾选的 N 条」 | 先弹确认框，说清一共几条，再一次性提交 |

三个刻意的地方：

- **多选里点条目绝不打开东西**。这条是这功能最不能错的地方——用户勾选时手一抖
  就把十个网页全弹出来，那是事故。`clickItem` 在判断类型（文本条目会写剪贴板）
  **之前**就分流走了，所以勾选文本条目也不会偷偷往剪贴板塞十次。
- **Shift 连选的范围按「当前可见列表」算**，不是按整个库。用户看到的顺序才是他
  心里的上下；跨筛选去连选会勾到屏幕外看不见的东西。同理「全选」也只作用于可见
  的那批：筛完「网站」点全选，意思是这些网站全都要，不该把另外五百条也勾进来。
- **一次请求删完，只写一次盘**。后端是新加的 `POST item/batch`，不是循环调单条删除。
  后者每删一条 `store.save` 一次，删 50 条写 50 次盘，中途失败会留下「删了一半」
  ——那比「一条没删」难收拾得多。不存在的 id 不算错（可能被另一个窗口删了），
  但会在返回里单列 `missing`，界面照实说「另有 N 条本来就不在了」：不说的话用户
  会以为删干净了，下次刷新又看见它们，只会怀疑这个插件在骗他。

真机冒烟里这一节是**真点三次卡片、真点删除、真点确认**跑完的。写的时候踩到一个
只在真浏览器里才现形的 bug：同一帧里连点三下，三次回调拿到的都是同一份旧
`selIds = {}`，于是每次都从空开始、只剩最后点的那条被勾上。单测的迷你 React 是
同步重入的，看不出这个问题。修法是把 `setSelIds` 全部改成函数式
（`setSelIds(prev => …)`）——React 把同一 tick 的 setState 合批时，合的是「基于
prev 的更新」，传对象就等于用旧快照覆盖前面的。

---

## 查重复：同一个东西悄悄进了好几份

浏览器书签天生允许把一个网址放在多个目录下，导进来就是多条同目标的记录。左栏按
目录看完全正常——585 条里藏了 13 组重复，**不专门查是永远看不见的**。

「⇅ 备份 → 🔍 查重复…」列出来：

| 这里 | 是什么 |
| --- | --- |
| 分组标题 | 类型图标 + 目标路径 + `N 份` |
| 每一条 | 勾选框、标题、**它挂在哪个分组**（`书签栏 / 公司 / esb`） |
| 「建议留这份」 | 打开次数最多的那条（都没有就挑建得最早的）。只是提示 |
| 底部按钮 | 「删除勾选的 N 条」；一条没勾时是灰的，写「先勾几条」 |

四个刻意的地方：

- **默认一条都不勾**。这是个删除框——一进来就有默认勾选、用户顺手点确定，删掉的
  就是他自己没打算删的那份，而且这份重复本来就长得一模一样，删错了当场看不出来。
- **「建议留这份」只标不勾**。哪一份该留取决于它挂在哪个目录下，那是用户的组织
  意图，程序猜不出来。所以最多递个话，手还是得用户自己动。
- **每一条都写出它所在的分组**。不写的话屏幕上只有两个一模一样的标题，用户根本
  没法判断该删哪个——这个框就白给了。
- **删完自动重查**。删掉一组里的一条，那一组就不再重复了，但如果原来是三份，还
  剩两份，得继续留在列表里。

查重只比**同类型 + 同目标**（`dupKeyOf`，网址不折大小写、路径折小写、只削末尾
斜杠）。同标题不同网址不算重复——那是两条不同资源，不是重复。

`GET duplicates` 是纯只读的，返回 `{groups, stats}`，一条都不会删。

---

### 左栏的条数算的是「这一组一共兜了多少」

分组行右边的数字有两个形态：

- `8` —— 这一组没有子分组，就是 8 条。
- `3/8` —— 本层直属 3 条，**含子分组一共 8 条**。悬停会写清这两个数字。

只显示直属条数时，"常用网站" 有 3 条、它的子分组里还有 5 条，光看左栏会以为只有 3 条 ——
整理目录时最想知道的恰恰是"这个分组一共兜了多少东西"。

```js
// 一次遍历算完整棵树（自底向上累加），不是每行都重新递归
var totalByNode = (function () { ... memo[id] = n ... })()
```

### 左栏拖回最外层：三条路，不用绕

用户报过的死路：**一级目录拖进二级之后，就拖不回一级了**——只剩「拖成三级子目录」和
「跟同层换位置」两条。根因是落点判断只分了「放进去 / 换位置」，而「换位置」在后端是
按整层重排走的，源分组根本不在目标那一层里。

现在拖到目标行的不同位置，含义不同（和浏览器书签管理器一致）：

| 拖到 | 效果 |
| --- | --- |
| 行的**中间** | 放进去，变成它的子分组 |
| 行的**上边缘** | 排到它前面（同一层） |
| 行的**下边缘** | 排到它后面（同一层） |
| 树底的**「拖到这片」** | 移回最外层，放在最后 |

树底那条是必需的：全折叠的时候屏幕上根本没有一级目录可见，只靠「拖到某个一级目录边缘」
是回不去的。

顺带两条：把条目拖到分组行上 = 移进这个分组（不是把条目当分组去移动）；「未分组」那一行
也接受条目拖放，等于取消分组。

### 左栏也能搜分组

顶栏搜索框筛的是**资源**，左栏那个筛的是**分组**——两件事，层级一深就都需要。

命中项会把祖先链一起铺出来，即使那条链本来是折叠的；命中行加粗染成主题色，
祖先行只是带路、不染色（不然满屏都是"命中"，等于没说清到底命中在哪）。
树底下写「找到 N 个分组（直接上级都铺出来了）」。清掉关键字后折叠状态原样恢复。

```
外层            ▸ （折叠着，看不到里面）
  中间层
    要找的仓库  ← 搜"仓库"时，这一行和上面两行一起被铺出来
完全无关        ← 被收起来
```

弹窗里 **Enter 直接保存**（备注是多行框，那里的 Enter 留给换行；Shift+Enter 也不提交）。
Esc 按层级从外到内关：确认框 → 右键菜单 → 分组编辑 → 条目编辑。

搜索状态下的折叠箭头会变成**静态、不可点**的样子（变淡、光标 default、带 title 说明）：
此时展开与否由关键字接管，箭头还挂着点击只会让人点了没反应，像坏了一样。

![左栏搜索分组](dist/preview-side-search.png)

## 这份交付里有什么

```
resource-nav/           插件本体（也是一个可 link 安装的 DSH 包）
  README.md             你正在看的这份
  dist/preview-board.png      看板视图（类型/标签两行筛选 + 卡片一览）
  dist/preview-list.png       列表视图
  dist/preview-node.png       四层嵌套的左栏（缩进 0 / 14 / 28 / 42px）
  dist/preview-app-picker.png 编辑器里的「从已安装应用里选」（25 个去噪后的应用）
  dist/preview-side-search.png 左栏搜分组（折叠着也能搜到里层，祖先一起铺出来）
  dist/smoke.png              独立插件冒烟截图（脚本自动产出）
  dist/smoke-hub.png          集合内冒烟截图（脚本自动产出）
```

两条安装路径（互相独立、数据隔离）：

1. **独立 DSH 插件** —— `dsh plugin --profile desktop add link:<本目录>`，
   左侧栏出现「资源导航」，数据在 `%DSH_HOME%\resource-nav\state.json`。
2. **工作台集合** —— 集合界面「添加工作台」填本目录，或
   `POST /workbench-hub/hub/add-plugin {"entryPath":"<本目录>"}`；
   数据隔离到 `~/.dsh/workbench-hub/data/dsh-resource-nav/plugin-home/resource-nav/state.json`。

想先看点内容再动手：`node scripts/demo-seed.mjs --clear` 会灌一份示例资源库
（4 个分组 / 11 条资源 / 8 个标签，覆盖全部六种类型），走的是和界面完全相同的
HTTP 接口，顺带把后端也验了一遍。
