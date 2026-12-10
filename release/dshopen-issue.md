# [plugin-add] dsh-resource-nav — 侧栏资源导航

> 这是提交给 <https://github.com/polang233/dsh-plugin-index/issues/new?template=plugin-add.yml> 的正文。
> 已投递：**Issue #1050**，open，等人工复核。
> 本文件是**投出去的那份文本的存档**，改它不等于改 issue —— 要改 issue 用
> `gh issue edit 1050 --repo polang233/dsh-plugin-index --body-file <文件>`。

---

## 插件地址 / Plugin link

```
dsh-resource-nav
```

npm 包名。仓库：https://github.com/MrLiushimin/dsh-resource-nav

## 简短说明 / Summary

在 DSH 侧栏放一个常驻的资源导航面板：把网址、文件、文件夹、应用、文本片段和命令放进可无限嵌套的分组，每条都能指定用哪个程序打开，支持标签、搜索、多选批量处理、挑着导出/导入、以及从浏览器书签导入。

A sidebar resource navigator for DSH: keep URLs, files, folders, apps, text snippets and shell commands in nestable groups, each entry opened with the program you pick. Tags, search, multi-select batch actions, selective export/import, and browser bookmark import.

## 插件实际效果 / Plugin screenshots

1. 卡片看板：资源按分组铺开，一眼扫完
   https://raw.githubusercontent.com/MrLiushimin/dsh-resource-nav/main/dist/preview-board.png
2. 列表视图 + 标签筛选
   https://raw.githubusercontent.com/MrLiushimin/dsh-resource-nav/main/dist/preview-list.png
3. 右键单条资源：挑打开程序、改标签、复制、查重
   https://raw.githubusercontent.com/MrLiushimin/dsh-resource-nav/main/dist/preview-menu-item.png
4. 从已安装应用里挑打开程序
   https://raw.githubusercontent.com/MrLiushimin/dsh-resource-nav/main/dist/preview-app-picker.png
5. 侧栏搜索
   https://raw.githubusercontent.com/MrLiushimin/dsh-resource-nav/main/dist/preview-side-search.png

## 补充信息 / Additional details

- Logo：仓库根 `icon.svg`；位图版在 `assets/icon-180.png`
- 测过的 DSH 版本：`0.2.2-rc.5`（desktop profile，Windows 11）。`engines.dsh` 写的是 `>=0.2.1-rc.5 <0.3.0`
- 平台：主要在 Windows 11 上开发与实测（打开程序选择、资源管理器定位在 Windows 这边最完整）。macOS / Linux 有对应分支（`open` / `xdg-open`）并有单元测试，但没有在真机上跑过，所以不声称「支持」
- 许可证：MIT（仓库根 `LICENSE`）
- 零运行时依赖，`package.json` 声明了 `dsh.bundle.patch`（`./cordis.patch.yml`），`dist/` 构建产物进版本库
- 本机接口都过 `connection.requestRejection(req)`；不写 CORS 通配；读写路径限制在插件自己的数据目录（`$DSH_HOME/resource-nav/`）；`asset/<name>` 的正则 `/^[a-f0-9]{16}\.(png|jpg|gif|webp|bmp)$/` 是挡 `../` 的唯一防线
- 打开资源走 `execFile`（参数数组、命令串不拼用户给的路径）。终端要可见控制台时换 `cmd /c start` 那一路，目录与程序路径**经环境变量**（`RNV_LAUNCH_DIR` / `RNV_LAUNCH_PROG` / `RNV_LAUNCH_ARG*`）传进去，命令串里只留 `%名字%` —— 路径里有 `&`、`%`、`!`、括号、中文都不会被当成 shell 语法。`POST /open` 的 `dryRun` 返回 `exec`（真正交给进程启动器的东西）和 `command`（给你复制到终端的可读形式）两个字段
- 装法：`dsh plugin --profile desktop add dsh-resource-nav`
- 仓库含 615 条离线测试；GitHub Actions 每次 push 跑一遍（测试 + 静态契约 + 打包干跑 + 依赖审计）

## 版本 / Version

`1.0.3`（npm `latest`，Release 资产 `dsh-resource-nav-1.0.3.tgz`）。
1.0.3 只修一处：目录 / 项目用「终端」或 PowerShell 打开时，路径不再拼进 shell 命令。
