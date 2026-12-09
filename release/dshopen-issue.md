# [plugin-add] dsh-resource-nav — 侧栏资源导航

> 这是提交给 <https://github.com/polang233/dsh-plugin-index/issues/new?template=plugin-add.yml> 的正文。
> 按模板四个字段填，直接复制对应段落。

---

## 插件地址 / Plugin link

```
dsh-resource-nav
```

（npm 包名。仓库：<https://github.com/MrLiushimin/dsh-resource-nav>；
v1.0.0 Release：<https://github.com/MrLiushimin/dsh-resource-nav/releases/tag/v1.0.0>）

## 简短说明 / Summary

在 DSH 侧栏放一个常驻的资源导航面板：把网址、文件、文件夹、应用、文本片段和命令放进可无限嵌套的分组，每条都能指定用哪个程序打开，支持标签、搜索、多选批量处理、挑着导出/导入、以及从浏览器书签导入。

A sidebar resource navigator for DSH: keep URLs, files, folders, apps, text snippets and shell commands in nestable groups, each entry opened with the program you pick. Tags, search, multi-select batch actions, selective export/import, and browser bookmark import.

## 插件实际效果 / Plugin screenshots

（拖入 1–6 张，建议这几张，都在仓库 `dist/` 下，直接拖文件即可）

1. `dist/preview-board.png` — 卡片看板：资源按分组铺开，一眼扫完
2. `dist/preview-menu-item.png` — 右键单条资源：挑打开程序、改标签、复制、查重
3. `dist/preview-list.png` — 列表视图 + 标签筛选
4. `dist/preview-side-search.png` — 侧栏搜索
5. `dist/preview-app-picker.png` — 从已安装应用里挑打开程序

## 补充信息 / Additional details

- Logo：仓库根 `icon.svg`（如需位图我可以补一张 png）
- 测过的 DSH 版本：`0.2.2-rc.5`（desktop profile，Windows 11）。`engines.dsh` 写的是 `>=0.2.1-rc.5 <0.3.0`
- 平台：主要在 Windows 11 上开发与实测（打开程序选择、资源管理器定位走 Windows 这边最完整）。
  macOS / Linux 有对应分支（`open` / `xdg-open`）并有单元测试，但没有在真机上跑过 —— 不声称「支持」
- 许可证：MIT（仓库根 `LICENSE`）
- 零运行时依赖，`package.json` 声明了 `dsh.bundle.patch`（`./cordis.patch.yml`），`dist/` 构建产物进版本库
- 本机接口都过 `connection.requestRejection(req)`（`src/host.js:109`）；不写 CORS 通配；
  读写路径限制在插件自己的数据目录（`$DSH_HOME/resource-nav/`），`asset/<name>` 的正则
  `/^[a-f0-9]{16}\.(png|jpg|gif|webp|bmp)$/` 是挡 `../` 的唯一防线
- 打开资源用 `execFile`（参数数组、不走 shell），不拼字符串
- 装法：`dsh plugin --profile desktop add dsh-resource-nav`

---

### 如果 npm 版本还没好的话（固定 Git 提交）

版本 `1.0.0`，tag `v1.0.0` 指向 `6aa9f2890b832818b835189a7c23133ce78501e3`，
插件在仓库根目录。仓库归档里含 `package.json`、`cordis.patch.yml` 和 `dist/` 构建产物。

（npm 上 `dsh-resource-nav@1.0.0` 已经上线并验过真装，正常走 npm 包名即可，这一段是备用。）
