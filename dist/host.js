/**
 * dsh-resource-nav —— host 侧单文件产物。
 *
 * 这个文件是构建出来的，**不要手改**：改 src/ 下的模块，然后跑
 * `node scripts/build-host.mjs`。
 *
 * 为什么合成一个文件而不拆模块：见 scripts/build-host.mjs 顶部注释
 *（ESM 子模块缓存会让「改了代码真机不生效」，代价已经付过三次）。
 */

import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

// ─── src/core/tree.js ────────────────────────────────────────────
/**
 * 分组树 —— 纯函数，不碰 fs、不碰 ctx。
 *
 * 这一层是整个插件里最容易被写错的地方（无限嵌套 + 移动 + 删除），
 * 所以刻意做成「输入 state，返回新 state」的纯函数：
 * 单测里不用起浏览器、不用起 DSH，`node --test` 几百毫秒就能跑完。
 *
 * 约定：
 *   - node.parentId === null 表示挂根
 *   - 同一层用 order 升序，值小的在前；order 相同时按 createdAt 排，
 *     再相同按 id 排 —— 保证排序是**确定**的，不依赖数组插入顺序
 *   - 任何「父亲指到自己/指到后代」的移动都拒绝，否则整棵树会自我循环，
 *     渲染时会无限展开把页面卡死
 */

const ROOT = null

/** 按 order / createdAt / id 稳定排序（三层兜底，任何一层相等都有下一层决胜） */
function compareOrder(a, b) {
  const oa = Number.isFinite(a?.order) ? a.order : 0
  const ob = Number.isFinite(b?.order) ? b.order : 0
  if (oa !== ob) return oa - ob
  const ca = String(a?.createdAt || '')
  const cb = String(b?.createdAt || '')
  if (ca !== cb) return ca < cb ? -1 : 1
  const ia = String(a?.id || '')
  const ib = String(b?.id || '')
  return ia < ib ? -1 : ia > ib ? 1 : 0
}

/** 某一层的直接子节点（已排序） */
function childrenOf(nodes, parentId = ROOT) {
  return nodes.filter((n) => (n.parentId ?? ROOT) === parentId).sort(compareOrder)
}

/** 从根到该节点的名字路径，例如 ['项目', 'ESP-IDF'] */
function pathOf(nodes, id) {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const out = []
  const seen = new Set()
  let cur = byId.get(id)
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id)
    out.unshift(cur.name || cur.id)
    cur = cur.parentId ? byId.get(cur.parentId) : null
  }
  return out
}

/** 该节点的所有后代 id（不含自己） */
function descendantIds(nodes, id) {
  const kids = new Map()
  for (const n of nodes) {
    const p = n.parentId ?? ROOT
    if (!kids.has(p)) kids.set(p, [])
    kids.get(p).push(n.id)
  }
  const out = []
  const stack = [...(kids.get(id) || [])]
  const seen = new Set()
  while (stack.length) {
    const cur = stack.pop()
    if (seen.has(cur)) continue
    seen.add(cur)
    out.push(cur)
    for (const c of kids.get(cur) || []) stack.push(c)
  }
  return out
}

/** 自己 + 所有后代，用于「右键删除分组时一起删」和「筛选含子分组」 */
function selfAndDescendants(nodes, id) {
  return [id, ...descendantIds(nodes, id)]
}

/** 把 id 移到 newParentId 下；非法移动（成环 / 不存在 / 父亲是自己）抛错 */
function moveNode(nodes, id, newParentId) {
  const target = nodes.find((n) => n.id === id)
  if (!target) throw new Error('分组不存在：' + id)
  const parent = newParentId ?? ROOT
  if (parent === id) throw new Error('不能把分组移到自己下面')
  if (parent !== ROOT) {
    if (!nodes.some((n) => n.id === parent)) throw new Error('目标分组不存在：' + parent)
    // 移到自己的后代下面 = 把树剪断再接到自己身上，必然成环
    if (descendantIds(nodes, id).includes(parent)) {
      throw new Error('不能把分组移到自己的子分组下面')
    }
  }
  return nodes.map((n) => (n.id === id ? { ...n, parentId: parent, order: nextOrder(nodes, parent) } : n))
}

/** 该层下一个 order 值（末尾追加） */
function nextOrder(nodes, parentId = ROOT, items = null) {
  const pool = items && items.length ? items : nodes
  const siblings = parentId === ROOT
    ? pool.filter((n) => (n.parentId ?? (n.nodeId ?? ROOT)) === ROOT)
    : pool.filter((n) => (n.parentId ?? n.nodeId) === parentId)
  let max = -1
  for (const s of siblings) {
    const v = Number.isFinite(s?.order) ? s.order : 0
    if (v > max) max = v
  }
  return max + 1
}

/**
 * 修掉坏数据（导入外部备份时一定会遇到）：
 *   - id 重复 → 后来的加后缀，不丢数据
 *   - parentId 指向不存在的节点 / 指到自己 / 父子成环 → 挂回根
 *   - 非对象、缺 id 的垃圾条目 → 丢弃
 *
 * 返回 { nodes, repaired: [...] }，repaired 里是给人看的中文说明，
 * 界面上会提示「导入时修掉了 N 处」，免得用户以为导入静默损坏了数据。
 */
function normalizeNodes(raw) {
  const list = Array.isArray(raw) ? raw : []
  const repaired = []
  const seen = new Set()
  const nodes = []

  for (const [i, n] of list.entries()) {
    if (!n || typeof n !== 'object') {
      repaired.push(`第 ${i + 1} 个分组不是对象，已丢弃`)
      continue
    }
    let id = String(n.id || '').trim()
    if (!id) {
      repaired.push(`第 ${i + 1} 个分组缺 id，已丢弃`)
      continue
    }
    if (seen.has(id)) {
      const alt = `${id}~${i}`
      repaired.push(`分组 id 重复：${id}，改成 ${alt}`)
      id = alt
    }
    seen.add(id)
    nodes.push({
      id,
      name: String(n.name || '未命名分组'),
      parentId: n.parentId == null ? ROOT : String(n.parentId),
      order: Number.isFinite(n.order) ? n.order : i,
      icon: typeof n.icon === 'string' ? n.icon : '',
      note: typeof n.note === 'string' ? n.note : '',
      createdAt: typeof n.createdAt === 'string' ? n.createdAt : '',
    })
  }

  const byId = new Map(nodes.map((n) => [n.id, n]))

  // 父亲不存在 / 指到自己 → 挂根
  for (const n of nodes) {
    if (n.parentId === ROOT) continue
    if (!byId.has(n.parentId)) {
      repaired.push(`分组「${n.name}」的父分组 ${n.parentId} 不存在，已挂到根`)
      n.parentId = ROOT
    } else if (n.parentId === n.id) {
      repaired.push(`分组「${n.name}」的父分组是自己，已挂到根`)
      n.parentId = ROOT
    }
  }

  // 父亲链成环 → 把环上第一个挂根（walk 时限制步数，环里永远走不到根）
  for (const n of nodes) {
    const seen2 = new Set()
    let cur = n
    let steps = 0
    while (cur && cur.parentId !== ROOT && steps <= nodes.length + 1) {
      if (seen2.has(cur.id)) {
        repaired.push(`分组「${n.name}」的父分组链成环，已挂到根`)
        n.parentId = ROOT
        break
      }
      seen2.add(cur.id)
      cur = byId.get(cur.parentId)
      steps++
    }
  }

  return { nodes, repaired }
}

/** 整棵树展开成「深度优先 + 带层级」的扁平列表，界面上左栏直接渲染这个 */
function flattenTree(nodes, { parentId = ROOT, depth = 0, out = [] } = {}) {
  for (const n of childrenOf(nodes, parentId)) {
    out.push({ ...n, depth })
    flattenTree(nodes, { parentId: n.id, depth: depth + 1, out })
  }
  return out
}

// ─── src/core/dict.js ────────────────────────────────────────────
/**
 * 英文字典。**键是中文原文**（理由见 i18n.js 文件头）。
 *
 * 这份文件是纯数据，被两个地方消费：
 *   · host 侧：build-host.mjs 内联进 dist/host.js；
 *   · 客户端：build-client.mjs 把同一份 JSON 注入 dist/client.js 顶部
 *     （客户端 bundle 没有模块系统，不能 import，只能注入）。
 * 所以**只放中英对照，不写任何逻辑**。
 *
 * 写译文的几条纪律：
 *   · 界面里是动词的地方（"删除" 按钮），译文也用动词（Delete），不用名词。
 *   · 带 `{0}` 的按位置对齐，不要改占位符的个数和顺序。
 *   · 中文里的「」引号在英文里用直引号或留空 —— 英文里没有这对括号。
 *   · 前后带空格的碎片（如 " 条资源"）**必须原样保留首尾空格**：
 *     调用点靠 `'共 ' + n + t(' 条资源')` 这样拼，去掉空格会粘在一起。
 */

const DICT_EN = {
  /* ---------------- host · 通用 ---------------- */
  '未授权': 'Not authorized',
  '内部错误': 'Internal error',
  '请求体过大': 'Request body too large',
  '请求体不是合法 JSON': 'Request body is not valid JSON',

  /* ---------------- host · 条目 / 分组 ---------------- */
  '条目不存在': 'Item not found',
  '分组不存在：': 'Group not found: ',
  '没有这个分组': 'No such group',
  '没有这个分组：': 'No such group: ',
  '没有这个条目：': 'No such item: ',
  '没有这个接口：': 'No such endpoint: ',
  '目标分组不存在：': 'Target group not found: ',
  '分组名不能为空': 'Group name cannot be empty',
  '目标不能为空（文本类型除外）': 'Target cannot be empty (except for text)',
  '这一条没有填目标（网址 / 路径）': 'This item has no target (URL / path)',
  '条目「{0}」所属分组不存在，已挂到根': 'Item "{0}" belongs to a missing group; moved to root',
  '条目「{0}」指定的打开方式不存在，已改为系统默认': 'Item "{0}" pointed to a missing opener; reset to system default',
  '条目 id 重复：{0}，改成 {1}': 'Duplicate item id: {0}, renamed to {1}',
  '第 {0} 个条目没有目标且不是文本，已丢弃': 'Item #{0} has no target and is not text; discarded',
  '第 {0} 个分组不是对象，已丢弃': 'Group #{0} is not an object; discarded',
  '第 {0} 个分组缺 id，已丢弃': 'Group #{0} has no id; discarded',
  '分组 id 重复：{0}，改成 {1}': 'Duplicate group id: {0}, renamed to {1}',
  '分组「{0}」的父分组 {1} 不存在，已挂到根': 'Group "{0}" had a missing parent ({1}); moved to root',
  '分组「{0}」的父分组是自己，已挂到根': 'Group "{0}" was its own parent; moved to root',
  '分组「{0}」的父分组链成环，已挂到根': 'Group "{0}" had a cyclic parent chain; moved to root',
  '未命名分组': 'Untitled group',
  // （已删重复的裸键 未命名：引用版已有，值以引用版为准）
  '未命名文件夹': 'Untitled folder',

  /* ---------------- host · 移动 / 排序 ---------------- */
  '这些分组不在目标层：': 'These groups are not in that level: ',
  '这些条目不在目标分组里：': 'These items are not in the target group: ',
  '不能把分组移到自己下面': 'Cannot move a group inside itself',
  '不能把分组移到自己的子分组下面': 'Cannot move a group under its own descendant',
  'ids 不能为空': 'ids cannot be empty',
  'cmd 不能为空': 'cmd cannot be empty',
  'icon 不能为空': 'icon cannot be empty',
  'kind 只能是 opener 或 icon': 'kind must be opener or icon',
  '路径里有不可用的字符': 'The path contains unusable characters',
  '命令里有不可执行的字符': 'The command contains characters that cannot be run',
  '这个分组里还有内容': 'This group still has content',
  '网址没有「所在文件夹」': 'URLs have no "containing folder"',
  '命令没有「所在文件夹」': 'Commands have no "containing folder"',
  '文本片段没有「所在文件夹」': 'Snippets have no "containing folder"',
  '这个应用没有可显示的文件夹': 'This app has no folder to show',
  '不是可打开的网址（只支持 http / https / file）': 'Not an openable URL (only http / https / file)',
  '没有勾选任何条目': 'No items selected',

  /* ---------------- host · 选择器 / 打开 ---------------- */
  '已经有一个选择窗口开着了，先在那边选完': 'A picker window is already open — finish that one first',
  '文本类型的条目不需要打开，点一下就是复制': 'Text items do not open; clicking one copies it',
  '「{0}」已经在库里了': '"{0}" is already in the library',
  '找不到程序 {0}': 'Cannot find program {0}',
  '选择一个程序': 'Choose a program',
  '选择一个文件': 'Choose a file',
  '选择一个文件夹': 'Choose a folder',
  '对话框退出码 ': 'Dialog exit code ',
  '启动对话框失败': 'Failed to start the dialog',
  '对话框被中断了（': 'The dialog was interrupted (',
  '对话框没返回路径': 'The dialog returned no path',
  '对话框等太久了，已取消。要重试就再点一次。': 'The dialog timed out and was cancelled. Click again to retry.',
  '）还没接系统对话框，先手动把路径填进来': ') has no system dialog wired up here — type the path in by hand',
  '这个平台（': 'This platform (',
  '打开失败': 'Failed to open',
  '无法打开': 'Cannot open',
  '直接运行': 'Runs directly',
  '系统关联程序': 'System default program',
  '系统默认浏览器': 'Default browser',
  '程序': 'Program',
  '资源管理器': 'File Explorer',
  '命令提示符': 'Command Prompt',
  '记事本': 'Notepad',
  '画图': 'Paint',
  '截图工具': 'Snipping Tool',
  '印象笔记': 'Evernote',
  '印象笔记剪藏': 'Evernote Web Clipper',
  '网易云音乐': 'NetEase Cloud Music',
  '微信': 'WeChat',
  '钉钉': 'DingTalk',
  'QQ 浏览器': 'QQ Browser',
  '360 压缩': '360 Zip',
  '360 安全浏览器': '360 Safe Browser',
  '360 极速浏览器': '360 Speed Browser',
  // （已删重复的裸键 文件夹：引用版已有，值以引用版为准）
  '图片': 'Image',

  /* ---------------- host · 图片 ---------------- */
  '没有这张图：': 'No such image: ',
  '图片是空的': 'The image is empty',
  '图片太大（{0} KB，上限 {1} KB）': 'Image too large ({0} KB, limit {1} KB)',
  '不支持的图片格式：{0}': 'Unsupported image format: {0}',
  '图片数据不是合法的 base64': 'Image data is not valid base64',
  '不认识的图片数据（要 data:image/...;base64,...）': 'Unrecognized image data (expected data:image/...;base64,...)',
  '存图片失败：{0}': 'Failed to store image: {0}',

  /* ---------------- host · 存档 / 自保护 ---------------- */
  '存档不是对象，已重置为空库': 'The save file is not an object; reset to an empty library',
  '存档版本 {0} 与当前 {1} 不同，已按当前结构读取': 'Save version {0} differs from {1}; read with the current structure',
  '[resource-nav] 存档已修复：': '[resource-nav] save file repaired: ',
  '[resource-nav] 审计日志轮转失败：': '[resource-nav] audit log rotation failed: ',
  '[resource-nav] 审计日志写入失败：': '[resource-nav] audit log write failed: ',
  '[dsh-resource-nav] 拦住一个本插件逃出来的 ': '[dsh-resource-nav] caught a stray failure escaped from this plugin: ',
  'installSelfGuard 需要 pluginDir': 'installSelfGuard needs a pluginDir',
  '（已忽略，DSH 继续运行）：': ' (ignored, DSH keeps running): ',
  '（已拦截）：': ' (intercepted): ',

  /* ---------------- 客户端 · 带前后空格的碎片 ----------------
   * 这些是拼接用的片段（`'共 ' + n + ' 条资源'`），**首尾空格必须原样保留**，
   * 去掉就会粘成「共12条资源」在英文里变成「Total12items」。
   */
  ' · 当前显示 ': ' · showing ',
  ' · 覆盖 ': ' · overwrite ',
  ' · 改名 ': ' · rename ',
  ' · 数据文件 ': ' · data file ',
  ' · 新增 ': ' · added ',
  ' · 已置顶': ' · pinned',
  ' 打开': ' open',
  ' 单独挑资源（': ' pick individual items (',
  ' 个': ' items',
  ' 个标签': ' tags',
  ' 个分组': ' groups',
  ' 个分组 · ': ' groups · ',
  ' 个分组 / ': ' groups / ',
  ' 个分组（直接上级都铺出来了）': ' groups (their parents are expanded too)',
  ' 个目录': ' folders',
  ' 个同名会并进现有的）': ' same-named ones will merge into existing)',
  ' 个已安装应用）': ' installed apps)',
  ' 个子分组': ' subgroups',
  ' 个字符': ' characters',
  ' 看看这 ': ' preview the ',
  ' 条': ' items',
  ' 条，点删除会真的删掉': ', deleting them really removes them',
  ' 条，含子分组共 ': ' here, ',
  ' 条。哪一份该留取决于它挂在哪个目录下 —— ': '. Which one to keep depends on which folder it lives in — ',
  ' 条本来就不在了）': ' were already gone)',
  ' 条不是能打开的网址（javascript: / chrome:// 之类），已跳过':
    ' were not openable URLs (javascript: / chrome:// etc.) and were skipped',
  ' 条打不开的已跳过': ' unopenable ones were skipped',
  ' 条会从资源库里移除。只是删掉这些记录，磁盘上的文件、网页本身都不受影响。':
    ' will be removed from the library. This only deletes the records — the files and pages themselves are untouched.',
  ' 条会新增什么': ' will be added',
  ' 条库里已经有了': ' already exist in the library',
  ' 条库里有没，会直接加进来。': ' are not in the library yet and will be added directly.',
  ' 条手挑的资源': ' hand-picked items',
  ' 条书签，': ' bookmarks, ',
  ' 条书签，但都不是能打开的网址': ' bookmarks, but none of them are openable URLs',
  ' 条书签、': ' bookmarks, ',
  ' 条已选）': ' selected)',
  ' 条重复': ' duplicates',
  ' 条重名': ' with duplicate names',
  ' 条资源': ' items',
  ' 条资源 · ': ' items · ',
  ' 条资源，每一条都是独一份的。': ' items, each one unique.',
  ' 条资源？': ' items?',
  ' 同名分组合并（不勾就是新建一套，可能出现两个一样名字的分组）':
    'Merge same-named groups (unchecked creates a second set — you may end up with two groups with the same name)',
  ' 一起删除。': ' all together.',
  '　在「': ' in "',
  ' 张图 · 点图片看大图': ' images · click one to enlarge',
  ' 组重复，多出来 ': ' duplicate groups, ',
  '；另有 ': '; plus ',
  '…还有 ': '…plus ',
  '（别处）': ' (elsewhere)',
  '（空）': ' (empty)',
  '（另有 ': ' (plus ',
  '（已删除的分组）': ' (deleted group)',
  '（最外层，不放进任何分组）': ' (top level — not inside any group)',
  '（最外层）': ' (top level)',
  '「最近打开」里位置是按次数算的，想调顺序先切回「⇅ 手动顺序」':
    'In "Recently used" the position comes from the open count — switch back to "⇅ Manual order" to reorder',
  '」，在「': '", in "',
  '」打开这类资源？': '" to open this kind of item?',
  '」会从资源库里移除。': '" will be removed from the library.',
  '」里': '"',
  '\n参数：': '\nArguments: ',
  '参数：': 'Arguments: ',

  /* ---------------- 客户端 · 短词 ---------------- */
  // （已删重复的裸键 网址：引用版已有，值以引用版为准）
  // （已删重复的裸键 文件：引用版已有，值以引用版为准）
  // （已删重复的裸键 文件夹：引用版已有，值以引用版为准）
  // （已删重复的裸键 应用：引用版已有，值以引用版为准）
  // （已删重复的裸键 文本：引用版已有，值以引用版为准）
  // （已删重复的裸键 命令：引用版已有，值以引用版为准）
  // （已删重复的裸键 分组：引用版已有，值以引用版为准）
  // （已删重复的裸键 标签：引用版已有，值以引用版为准）
  // （已删重复的裸键 类型：引用版已有，值以引用版为准）
  // （已删重复的裸键 路径：引用版已有，值以引用版为准）
  // （已删重复的裸键 备注：引用版已有，值以引用版为准）
  // （已删重复的裸键 图标：引用版已有，值以引用版为准）
  // （已删重复的裸键 设置：引用版已有，值以引用版为准）
  // （已删重复的裸键 保存：引用版已有，值以引用版为准）
  '保存中…': 'Saving…',
  // （已删重复的裸键 编辑：引用版已有，值以引用版为准）
  '编辑资源': 'Edit item',
  // （已删重复的裸键 新增资源：引用版已有，值以引用版为准）
  '新建分组': 'New group',
  '新建分组（建在当前选中的分组里面）': 'New group (inside the selected group)',
  '重命名分组': 'Rename group',
  '删除分组': 'Delete group',
  '删除分组「': 'Delete group "',
  '取消置顶': 'Unpin',
  // （已删重复的裸键 置顶：引用版已有，值以引用版为准）
  // （已删重复的裸键 取消：引用版已有，值以引用版为准）
  // （已删重复的裸键 关闭：引用版已有，值以引用版为准）
  // （已删重复的裸键 确定：引用版已有，值以引用版为准）
  // （已删重复的裸键 好了：引用版已有，值以引用版为准）
  // （已删重复的裸键 删除：引用版已有，值以引用版为准）
  '删除中…': 'Deleting…',
  '删除这条资源？': 'Delete this item?',
  '删除勾选的 ': 'Delete selected ',
  '删除这 ': 'Delete ',
  // （已删重复的裸键 删：引用版已有，值以引用版为准）
  '多选：勾几条一起删': 'Multi-select: tick several to delete together',
  '改': 'Edit',
  // （已删重复的裸键 改回系统默认程序：引用版已有，值以引用版为准）
  '↺ 改回系统默认程序': '↺ Reset to system default',
  // （已删重复的裸键 清除：引用版已有，值以引用版为准）
  '清除全部筛选': 'Clear all filters',
  // （已删重复的裸键 清掉图标：引用版已有，值以引用版为准）
  // （已删重复的裸键 收起：引用版已有，值以引用版为准）
  '收起': 'Collapse',
  '😀 收起': '😀 Collapse',
  // （已删重复的裸键 更多：引用版已有，值以引用版为准）
  // （已删重复的裸键 跳过：引用版已有，值以引用版为准）
  '跳过 ': 'Skip ',
  // （已删重复的裸键 覆盖：引用版已有，值以引用版为准）
  '覆盖 ': 'Overwrite ',
  '改名新增': 'Rename & add',
  '改名新增 ': 'Rename & add ',
  // （已删重复的裸键 全跳过：引用版已有，值以引用版为准）
  // （已删重复的裸键 全覆盖：引用版已有，值以引用版为准）
  // （已删重复的裸键 全改名：引用版已有，值以引用版为准）
  '全选当前 ': 'Select all ',
  // （已删重复的裸键 全不选：引用版已有，值以引用版为准）
  '全部展开': 'Expand all',
  '全部折叠': 'Collapse all',
  '全部资源': 'All items',
  // （已删重复的裸键 未分组：引用版已有，值以引用版为准）
  // （已删重复的裸键 最外层：引用版已有，值以引用版为准）
  '最近用过': 'Recently used',
  '已保存': 'Saved',
  '已复制': 'Copied',
  '已复制 ✓': 'Copied ✓',
  '已复制命令': 'Command copied',
  '已复制全文': 'Full text copied',
  '已复制图片': 'Image copied',
  '已复制文本': 'Text copied',
  '已复制整段图，钉钉直接贴就好': 'Whole block copied as one image — paste straight into DingTalk',
  '已复制整段图（工具不够，只有第一张）': 'Copied as one image (fallback: only the first one)',
  '已删除': 'Deleted',
  '已删除 ': 'Deleted ',
  '已删除分组': 'Group deleted',
  '已删掉 ': 'Removed ',
  '已移动': 'Moved',
  '已移回最外层': 'Moved back to top level',
  '已移进这个分组': 'Moved into this group',
  '已在文件夹中显示': 'Shown in folder',
  '已导出全量备份': 'Full backup exported',
  '已按手动顺序排': 'Sorted by manual order',
  '已按最近打开排': 'Sorted by recently used',
  '已替换成备份里的内容': 'Replaced with the backup contents',
  '已挑着导出：': 'Exported selection: ',
  '已打开：': 'Opened: ',
  '什么都没变': 'Nothing changed',
  '没有重复。库里 ': 'No duplicates. The library has ',
  '没有名字像这样的分组': 'No group with a name like that',
  '没有匹配的资源。试试清掉筛选条件。': 'No matching items. Try clearing the filters.',
  '还没勾任何一条': 'Nothing ticked yet',
  '还没有标签 —— 编辑资源时可以给它加，像「开发」「参考」「工作区」':
    'No tags yet — add them while editing an item, e.g. "dev", "reference", "workspace"',
  '还没有分组': 'No groups yet',
  '还没有分组。点上面的 ＋ 建一个，比如「项目」「参考网站」「常用工具」。':
    'No groups yet. Click ＋ above to create one, e.g. "Projects", "Reading", "Tools".',
  '库里还没有资源': 'No items in the library yet',
  '库里已经有一条一样的了': 'The library already has an identical one',
  '库里已有的': 'Already in library',
  '库里用过的：': 'Used in this library: ',
  '查看文本': 'View text',
  '查找可用程序…': 'Finding available programs…',
  '查找中…': 'Searching…',
  '查重复': 'Find duplicates',
  '🔍 查重复': '🔍 Find duplicates',
  '查不了重复：': 'Cannot check duplicates: ',
  '正在查…': 'Checking…',
  '正在问系统有哪些程序…': 'Asking the system which programs exist…',
  '读取中…': 'Loading…',
  '读取资源库…': 'Loading library…',
  '选图标': 'Choose icon',
  '选定程序': 'Program',
  '可选打开程序': 'Optional opener',
  '从已安装应用里选': 'Pick from installed apps',
  '用其它程序打开': 'Open with another program',
  // 命令类型自己的说法：那里选的是「谁执行这段命令」，不是「用什么打开它」。
  // 混用一套措辞会让人以为选完会弹出一个编辑器。
  '可选终端': 'Optional shell',
  '用其它终端执行': 'Run with another terminal',
  '用哪个终端执行它': 'Which terminal runs it',
  '没找到能执行命令的终端': 'No terminal found that can run commands',
  '↺ 改回系统默认终端': '↺ Back to the system terminal',
  '这个程序不会执行命令（只有 cmd / PowerShell / bash 这类 shell 可以）':
    'This program cannot run commands (only shells like cmd / PowerShell / bash can)',
  '从书签文件读出 ': 'Read from the bookmarks file: ',
  '读出 ': 'Read ',
  '读出': 'Read',
  '导入到哪个分组（可选）': 'Import into (optional)',
  '导入这份备份': 'Import this backup',
  '导入中…': 'Importing…',
  '导入完成：': 'Import finished: ',
  '开始导入': 'Start import',
  '导出选中': 'Export selected',
  '导出中…': 'Exporting…',
  '导出失败：': 'Export failed: ',
  '挑着导出': 'Export selection',
  '替换全部': 'Replace all',
  '替换失败：': 'Replace failed: ',
  '加载失败：': 'Failed to load: ',
  '删失败：': 'Delete failed: ',
  '排序失败：': 'Sort failed: ',
  '移动失败：': 'Move failed: ',
  '打开失败：': 'Failed to open: ',
  '打开文件夹失败：': 'Failed to open folder: ',
  '解析书签失败：': 'Failed to parse bookmarks: ',
  '读不了这份备份：': 'Cannot read this backup: ',
  '读不了这个文件': 'Cannot read this file',
  '没从这个文件里读出书签': 'No bookmarks found in this file',
  '这个文件不是有效 JSON': 'This file is not valid JSON',
  '这个文件里有 ': 'This file has ',
  '这份备份里没有能导入的分组或资源': 'This backup has no groups or items to import',
  '这份文件里本身就重复了一次': 'This file already contains it twice',
  '没能保存：': 'Could not save: ',
  '请求失败 ': 'Request failed ',
  '没选到': 'Nothing picked',
  '点一下取消指定': 'Click to clear',
  '点一下 / 按 Esc 关掉': 'Click or press Esc to close',
  '点一下关掉': 'Click to close',
  '点一下看大图': 'Click to enlarge',
  '点一下加进这条资源的标签': 'Click to add this tag to the item',
  '点一个就用它（共 ': 'Click one to use it (',
  '复制全文': 'Copy full text',
  '复制失败，请手动选中': 'Copy failed — please select manually',
  '复制图片失败': 'Failed to copy image',
  '复制图片失败，已复制文字': 'Could not copy the image; text copied instead',
  '合成不了长图，已复制文字': 'Could not compose the image; text copied instead',
  '这个环境不支持复制图片': 'This environment cannot copy images',
  '这个环境不支持复制图片，已复制文字': 'This environment cannot copy images; text copied instead',
  '这个环境不支持自动复制，请手动选中': 'This environment cannot copy automatically — please select manually',
  '这个类型没找到可选的程序': 'No programs found for this type',
  '这个分组是空的。': 'This group is empty.',
  '资源库还是空的。': 'The library is still empty.',
  '资源库': 'Library',
  '资源导航': 'Resource Nav',
  '这段正文里有 ': 'This text contains ',
  '这张图读不出来': 'Cannot load this image',
  '这张图读不了': 'Cannot read this image',
  '这张图取不回来': 'Cannot fetch this image',
  '这张图取不回来（HTTP ': 'Cannot fetch this image (HTTP ',
  '这张图没存进去': 'The image was not stored',
  '这张图发不出去，已复制文字': 'The image could not be sent; text copied instead',
  '这条没有图片': 'No image here',
  '这句图的说明（可留空）': 'Image caption (optional)',
  '从正文里去掉这张图': 'Remove this image from the text',
  '粘贴的图': 'Pasted image',
  '插一个表情': 'Insert an emoji',
  '插入 ': 'Insert ',
  '找一个程序': 'Find a program',
  '拼一个程序': 'Find a program',
  '挑选程序': 'Pick a program',
  '目标不能为空': 'Target cannot be empty',
  '分组名': 'Group name',
  '分组 ': 'Group ',
  '先在左边框里打任意字符': 'Type anything in the box on the left',
  '常用（也可以直接在左边框里打任意字符）': 'Common (or just type anything in the box on the left)',
  '用到过的': 'Used before',
  '标签（逗号分隔，也可以点下面已用过的）': 'Tags (comma separated, or click a used one below)',
  '(没有标题)': '(untitled)',
  '(没有路径)': '(no path)',
  '找不到': 'Missing',
  '去看看那条': 'Go to that one',
  '建议留这份': 'Keep this one',
  '还是再存一条': 'Save another one anyway',
  '找到 ': 'Found ',
  '找分组…': 'Find group…',
  '搜索标题 / 路径 / 标签…': 'Search title / path / tags…',
  '一共 ': 'Total ',
  '共 ': 'Total ',
  '勾了 ': 'Ticked ',
  '将导出 ': 'Will export ',
  '将用 ': 'Will use ',
  '用 ': 'Use ',
  '以后用 ': 'Always use ',
  '以后都用「': 'Always use "',
  '以后都用它打开（会先确认）': 'Always open with it (asks first)',
  '把「': 'Set "',
  '」设为默认打开程序？': '" as the default program to open with?',
  '保存后，这条资源每次「打开」都会用它。':
    'After saving, every "open" of this item uses it.',
  '设为默认': 'Set as default',
  '只想用一次就别在这里选 —— 直接右键「用其它程序打开」。':
    'Want it just once? Pick it from the right-click menu instead.',
  '点右上角「＋ 添加」，把常用的网址、项目目录、文档、启动脚本都收进来 ——':
    'Click "＋ Add" in the top right to collect the URLs, project folders, docs and launch scripts you use —',
  '以后在这个面板里一眼看全、点一下就打开。':
    'then this panel shows them all at once and opens any of them in one click.',
  '随便一段要随手复制的话，可以换行、插图、加表情':
    'A snippet you copy often — line breaks, images and emoji all work',
  '拖中间 = 放进去 · 拖边缘 = 换位置': 'Drop in the middle = put inside · drop on an edge = reorder',
  '搜索时层级自动铺开，清掉关键字就恢复原来的折叠':
    'Matching levels expand automatically; clearing the query restores your collapsing',
  '没有匹配的资源。试试清掉筛选条件。2': 'No matching items. Try clearing the filters.',
  '现在按你自己拖的顺序排（点一下换成最近打开的）':
    'Sorted by the order you dragged them (click to sort by recently used)',
  '现在按最近打开排（点一下回到手动拖的顺序）':
    'Sorted by recently used (click to go back to your manual order)',
  '打开系统文件对话框挑一个文件，类型自动变成「文件」':
    'Open the system file dialog to pick a file; the type becomes "File"',
  '打开系统对话框挑一个文件夹，类型自动变成「文件夹」':
    'Open the system dialog to pick a folder; the type becomes "Folder"',
  '挑一个程序来「打开」这条明细（不是把明细本身设成应用）':
    'Pick a program that opens this item (this does not make the item an app)',
  '挑一个程序/exe 当作这条明细（类型自动变成「应用」）':
    'Pick a program / exe as this item (the type becomes "App")',
  '只是删掉这条记录，磁盘上的文件、网页本身都不受影响。':
    'This only deletes the record — the file or page itself is untouched.',
  '删掉之后这些资源不会自动回到「未分组」，会跟着一起消失。':
    'Their items will not move to "Ungrouped" — they disappear with the group.',
  '勾选要带走的分组（连同它底下的子分组），或者单独勾几条资源。':
    'Tick the groups to include (with their subgroups), or tick individual items.',
  '两边没法同时满足，只能选一档。选完点一下卡片就能试。':
    'The two cannot both be satisfied — pick one. Click a card to try it.',
  '当前库里的分组和条目都会被清掉，换成文件里的。这个操作不能撤销。':
    'Every group and item in the library will be replaced by the file contents. This cannot be undone.',
  '这个程序会以你的权限启动，之后这条资源的每次「打开」都会用它。\n':
    'This program runs with your permissions and will be used every time you open this item.\n',
  '\n选错了可以右键「改回系统默认程序」。': '\nPicked the wrong one? Right-click → "Reset to system default".',
  '点一下勾一条 · 按住 Shift 点可连选一段 · Esc 退出':
    'Click to tick one · Shift-click to select a range · Esc to exit',
  '宿主还没认这个设置：你自己完全退出 DSH（关窗口不算）再打开就好了':
    'The host has not picked up this setting yet — fully quit DSH (closing the window is not enough) and reopen it.',
  '宿主还没认这一档：退出 DSH 再打开': 'The host has not picked up this option yet — quit DSH and reopen',
  '钉钉会把富文本里的图剥掉、微信又会因为剪贴板里有图片而把文字全丢掉 —— ':
    'DingTalk strips images out of rich text, and WeChat throws the text away when the clipboard has an image — ',
  '微信 / Word / 飞书 / 浏览器：文字和图一起贴进去。钉钉：只贴文字，图没了。':
    'WeChat / Word / Feishu / browser: text and images paste together. DingTalk: text only, images dropped.',
  '不弹选择框，钉钉 / 微信 / 任何收图的地方一次贴全。代价：文字变成图片，不能编辑和搜索。':
    'No chooser anywhere: DingTalk / WeChat / anything that accepts images gets it all in one paste. Cost: the text becomes an image and cannot be edited or searched.',
  '钉钉会弹「保留文字 / 转为图片」，选后者 = 完整图文。微信只贴那张长图（内容完整，但是图片）。':
    'DingTalk asks "keep text / convert to image"; the latter keeps everything. WeChat pastes only that one image (complete, but an image).',
  '复制带图的文本时，剪贴板里放什么': 'What goes on the clipboard when copying text with images',
  '设置（复制到钉钉 / 微信时放什么）': 'Settings (what goes on the clipboard for DingTalk / WeChat)',

  /* ---------------- 客户端 · 图标 / 按钮 ---------------- */
  '＋ 添加': '＋ Add',
  '＋ 新建子分组': '＋ New subgroup',
  '＋ 在这里添加资源': '＋ Add an item here',
  '⇄ 用备份替换全部': '⇄ Replace everything with a backup',
  '⇅ 备份': '⇅ Backup',
  '⇅ 手动顺序': '⇅ Manual order',
  '▤ 列表': '▤ List',
  '▦ 看板': '▦ Board',
  '☑ 多选': '☑ Multi-select',
  '⚙ 设置': '⚙ Settings',
  '✎ 编辑': '✎ Edit',
  '✎ 重命名 / 改图标': '✎ Rename / change icon',
  '✓ 多选中': '✓ Selecting',
  '✓ 没有重名': '✓ No duplicate names',
  '✕ 删除': '✕ Delete',
  '✕ 删除分组': '✕ Delete group',
  '⧉ 复制路径': '⧉ Copy path',
  '⧉ 复制全文': '⧉ Copy full text',
  '⬆ 导入…（逐条决定冲突）': '⬆ Import… (decide each conflict)',
  '⬇ 导出成 JSON 文件（全量备份）': '⬇ Export to a JSON file (full backup)',
  '🎯 挑着导出…（只导一部分）': '🎯 Export a selection… (part of the library)',
  '👁 查看全文': '👁 View full text',
  '📁 挑文件夹': '📁 Pick folder',
  '📂 挑文件': '📂 Pick file',
  '📂 在文件夹中显示': '📂 Show in folder',
  '📂 只看这一组': '📂 Only this group',
  '📋 复制成整段图（钉钉用）': '📋 Copy as one image (DingTalk)',
  '📷 插图': '📷 Image',
  '🔍 查重复…（同一个东西进了好几份）': '🔍 Find duplicates… (the same thing added twice)',
  '🔖 导入浏览器书签…': '🔖 Import browser bookmarks…',
  '🔧 挑打开程序': '🔧 Choose opener',
  '🕘 最近打开': '🕘 Recently used',
  '🖼 只复制图片': '🖼 Copy the image only',
  '🗑 去掉': '🗑 Remove',
  '🗑 删除勾选的': '🗑 Delete selected',
  '🗑 删除勾选的 ': '🗑 Delete selected ',
  '😀 表情': '😀 Emoji',
  '🚀 挑应用': '🚀 Pick app',
  '↗ 打开': '↗ Open',
  '↗ 用 ': '↗ with ',
  '⊂ 并进「': '⊂ Merge into "',
  '文字 + 富文本': 'Text + rich text',
  '文字 + 整段长图': 'Text + one long image',
  '只给整段长图': 'One long image only',
  '复制：文字 + 富文本': 'Copy: text + rich text',
  '复制：文字 + 整段长图': 'Copy: text + one long image',
  '复制：只给整段长图': 'Copy: one long image only',
  '先勾点东西': 'Tick something first',
  '先勾几条': 'Tick a few first',
  '看看这 ': 'Preview the ',
  '会新建 / 合并这些分组': 'Will create / merge these groups',
  '显示名称（留空就用上面的目标）': 'Display name (leave blank to use the target above)',
  '图可以直接拖进来、或 Ctrl+V 粘贴': 'Drag an image in, or press Ctrl+V to paste',
  '选一张本地图片插进来（插在光标处）': 'Insert an image from disk (at the cursor)',
  '切换视图': 'Switch view',
  '退出多选（Esc 也能退）': 'Exit multi-select (Esc works too)',
  '放进哪个分组（也可以在列表里拖）': 'Which group (you can also drag it in the list)',
  '也可以在列表里拖动卡片换组': 'You can also drag cards in the list to regroup',
  '放到这里 = 移回最外层': 'Drop here = back to the top level',
  '本层 ': 'Here: ',
  '开发, 参考': 'dev, reference',
  '标签（逗号分隔，也可以点下面已用过的）2': 'Tags (comma separated, or click a used one below)',
  '网址': 'URL',
  '文件': 'File',
  '文件夹': 'Folder',
  '应用': 'App',
  '文本': 'Text',
  '命令': 'Command',
  '多行命令会按你选的终端一次性交给它执行（cmd 下逐行执行、失败即停）':
    'Multi-line commands are handed to the chosen terminal as one script (under cmd each line runs in turn, stopping at the first failure)',
  '最外层': 'Top level',
  '跟随 DSH': 'Follow DSH',
  'DSH 是中文就是中文；它切英文，这个面板也跟着切。': 'If DSH is in Chinese, so is this; switch DSH to English and this follows.',
  '中文': '中文',
  '不管 DSH 用哪种语言，这个面板都是中文。': 'This panel stays in Chinese whatever DSH uses.',
  '面板里的按钮、提示、类型名都用英文；你自己起的分组名不会被翻。': 'Buttons, hints and type names switch to English. Group names you wrote yourself are left alone.',
  '设置': 'Settings',
  '语言': 'Language',
  '默认跟随 DSH。它在宿主设置里是哪种语言，这里就是哪种。': 'Follows DSH by default: whatever language DSH is set to is what you get here.',
  '钉钉会把富文本里的图剥掉，微信又会因为剪贴板里有图片而把文字全丢掉 —— ': 'DingTalk strips images out of rich text, and WeChat drops all the text once there is an image in the clipboard — ',
  '好了': 'Done',
  '…还有更多图，点开看': '…more images. Click to open',
  '[图片]': '[image]',
  '[粘贴的图]': '[pasted image]',
  '[粘贴的图]正文': '[pasted image] body',
  '未分组': 'Unsorted',
  '取消': 'Cancel',
  '勾上你想删掉的，再点下面的删除。': 'Tick what you want gone, then hit delete below.',
  ' 份': ' items',
  '关闭': 'Close',
  '未命名': 'Untitled',
  '编辑': 'Edit',
  '这 ': 'This ',
  '全跳过': 'Skip all',
  '全覆盖': 'Overwrite all',
  '全改名': 'Rename all',
  '库里已有「': 'Already have “',
  '跳过': 'Skip',
  '覆盖': 'Overwrite',
  '对话框': 'Dialog',
  '![说明](asset:xxx.png)': '![caption](asset:xxx.png)',
  '![粘贴的图](asset:76cd52f858661da6.png)': '![pasted image](asset:76cd52f858661da6.png)',
  '存图中…': 'Saving image…',
  '图标': 'Icon',
  '清掉图标': 'Clear icon',
  '清除': 'Clear',
  '程序：': 'App: ',
  '就用它': 'Use it',
  '新增资源': 'New resource',
  '类型': 'Type',
  '文本内容': 'Text body',
  '路径': 'Path',
  '备注': 'Note',
  '置顶': 'Pin',
  '等对话框…': 'Waiting for the picker…',
  '保存': 'Save',
  '![粘贴的图](asset:xxxx.png)': '![pasted image](asset:xxxx.png)',
  '新增 ': 'New ',
  '用这份备份替换整个资源库？': 'Replace the whole library with this backup?',
  '改回系统默认程序': 'Back to the system default app',
  '删除': 'Delete',
  '连同 ': 'Along with ',
  '语言：跟随 DSH': 'Language: follow DSH',
  '语言：中文': 'Language: 中文',
  '更多': 'More',
  '分组': 'Groups',
  '⌨ 复制打开命令': '⌨ Copy the open command',
  '确定': 'OK',
  '已勾选 ': 'Selected ',
  '全不选': 'Select none',
  '标签': 'Tags',
  ' · 拖着卡片换位置，拖到别的分组上就移进去': ' · drag a card to reorder, drop it on another group to move it in',
  '删': 'Delete',
  '已经在库里：': 'Already in the library: ',
  '补回了 ': 'Restored ',
  ' 个默认分组': ' default groups',
  ' 个你本来就有）': ' you already had)',
  ' 个）': ' of them)',
  '默认分组都在呢（': 'Your default groups are all there (',
  '还原默认分组（只补缺的，已有的一个都不动）': 'Restore default groups (adds only the missing ones; the ones you have stay as they are)',
  '已更新标签': 'Tags updated',
  '改标签失败：': 'Could not update tags: ',
  '加上这些标签': 'Add these tags',
  '原来有的都留着，这几条一起多带上。': 'Keeps what each one already has; these get added on top.',
  '去掉这些标签': 'Remove these tags',
  '其它标签不动，只把这几个从每条上摘掉。': 'Other tags stay; only these are taken off each item.',
  '统一改成这些': 'Replace with these',
  '这一批的标签全部替换成下面这几个，原来的清掉。': 'Every tag on these items is replaced by the list below; the old ones are cleared.',
  '批量改标签': 'Edit tags in bulk',
  '批量改标签 · ': 'Edit tags · ',
  '怎么改': 'How to change',
  '改成哪些标签（留空 = 全清掉）': 'Tags to set (empty = clear all)',
  '哪几个标签（用逗号或空格分开）': 'Which tags (comma or space separated)',
  '工作, 参考': 'work, reference',
  '这批现在带着：': 'These currently carry: ',
  '这批目前一个标签都没有。': 'None of these has any tag yet.',
  '正在改…': 'Updating…',
  '先填标签': 'Enter tags first',
  '改 ': 'Update ',
  '已移到「': 'Moved to "',
  '批量移动分组': 'Move to a group in bulk',
  '移到哪个分组 · ': 'Move to which group · ',
  '这些资源现在散在 ': 'These items are spread across ',
  ' 个分组里，移完就都在同一个了。': ' groups; after this they will all be in one.',
  '它们现在都在同一个分组里，换个地方放。': 'They are all in the same group now - pick a new place.',
  '正在移…': 'Moving…',
  '移到这 ': 'Move these ',
  '其它位置': 'Elsewhere',
  '🏷 改标签': '🏷 Tags',
  '📁 移到分组': '📁 Move',
  '这一段的资源就放在「': 'These sit in "',
  '」这个分组里': '"',
  '本层': 'direct',
  '这个功能要新版后端 —— 你自己完全退出 DSH（关窗口不算，旧进程还占着端口）再打开就好了': 'This needs a newer backend - fully quit DSH (closing the window does not count; the old process still holds the port), then open it again',

  // —— 浏览器书签直读 / HTML 导出 ——
  '🌐 导出成浏览器书签（HTML）': '🌐 Export as browser bookmarks (HTML)',
  '🔖 从浏览器直接读书签…（不用先导出）': '🔖 Read bookmarks straight from the browser… (no export needed)',
  '📄 导入书签文件（HTML）…': '📄 Import a bookmarks file (HTML)…',
  '从 ': 'From ',
  ' 的「': ' — “',
  '（主文件读不了，用的是它旁边的备份）': ' (main file unreadable, used the backup beside it)',
  '这份书签里有 ': 'This bookmark file has ',
  ' 条，但都不是能打开的网址': ' entries, but none is an openable URL',
  '这个书签文件是空的': 'This bookmark file is empty',
  '从浏览器直接读书签': 'Read bookmarks from the browser',
  '正在找这台机器上的浏览器…': 'Looking for browsers on this machine…',
  '挑一个浏览器用户': 'Pick a browser profile',
  '直接读它自己的书签文件，不用先去浏览器里导出。这个文件我们只读不写。': 'Reads its own bookmark file directly — no export step needed. The file is read-only for us.',
  ' · 有备份': ' · backup available',
  '这台机器上没找到浏览器的书签文件。Chromium 系（Chrome / Edge / Brave）的能直读；Firefox 请用「导入浏览器书签…」走 HTML。': 'No browser bookmark file found on this machine. Chromium-based ones (Chrome / Edge / Brave) can be read directly; for Firefox, use “Import a bookmarks file (HTML)”.',
  '挂到哪个分组下': 'Attach under which group',
  '不选就放最外层。书签里的目录会变成左栏分组，层级保留。': 'Leave it unselected to put them at the top level. Folders in the bookmarks become groups in the sidebar, with their nesting kept.',
  '正在读…': 'Reading…',
  '读进来看看': 'Read it and show me',
  '导出成浏览器书签（HTML）？': 'Export as browser bookmarks (HTML)?',
  '导出的文件可以在 Chrome / Edge / Firefox 里「导入书签」用，层级会被保留。\n\n': 'The exported file can be brought back through “Import bookmarks” in Chrome / Edge / Firefox, and the nesting is kept.\n\n',
  '但只有网址进得去：标签、备注、图标、每条选的打开程序、使用次数、置顶，': 'But only URLs make it in: tags, notes, icons, the opener you chose per entry, open counts and pins',
  '以及文件 / 文件夹 / 应用 / 文本 / 命令这几种条目，浏览器装不下，全都会丢。\n\n': ' and the file / folder / app / text / command entry types have no place in the format — they are all lost.\n\n',
  '所以它是「给浏览器用」的出口，不能当备份 —— 备份请用「导出成 JSON 文件」。': 'So this is an exit ramp for browsers, not a backup — for backups use “Export as a JSON file”.',
  '就这么导': 'Export it',
  '已导出浏览器书签 HTML': 'Exported browser bookmarks HTML',
  ' 套书签': ' profiles',
  ' 套读进来': ' and read them in',
  ' 想合并几套就勾几个，勾中的会一起读进来。': ' Pick as many as you want to merge — everything checked is read in together.',
  ' 读出 ': ' read out ',
  '⇅ 导入/导出': '⇅ Import / Export',
  '⬆ 导入 JSON 备份…（逐条决定冲突）': '⬆ Import a JSON backup… (decide each conflict)',
  '、': ', ',
  '」': '”',
  '导入': 'Import',
  '导出': 'Export',
  '把东西导出去、从外面导进来': 'Get things out, bring things in',
  '把这 ': 'Read these ',
  '挑浏览器用户（可以多选）': 'Pick browser profiles (multi-select)',
  '整理': 'Tidy up',
  '还没勾': 'Nothing checked yet',
  '（': '(',
  '）': ')',
  '「': '“',
  '」？': '”?',

  // —— 宿主侧真缺的几处。都不在前端，是直接发给界面的 error / hint 原文。 ——
  // `dictgap3.mjs` 那种全量扫描能一次找出来；这里只补「真发到界面上的」，
  // 分组名（项目/工具/书签栏…）与程序显示名（微信/钉钉…）**故意不补**：
  // 那是用户数据与系统名字，翻了反而错（「项目」变 Projects、「微信」变 WeChat）。
  '没有要改的内容': 'Nothing to change',
  '标签的三种改法只能选一种': 'Pick only one way to change tags',
  '没说要读哪个书签文件': 'No bookmark file was specified',
  '这个书签文件不在浏览器目录里，先点「从浏览器直接读书签」重新挑一次':
    'That file is not inside a browser profile folder — open “Read from the browser” and pick it again',
  '前缀是 ': 'Prefix is ',
  '选择文件夹': 'Choose a folder',
  '(无)': '(none)',
  '父分组不存在': 'Parent group does not exist',
  '书签': 'Bookmarks',
  '由 dsh-resource-nav 导出。这个格式浏览器认，但不是备份：标签/备注/打开程序都不在里面':
    'Exported by dsh-resource-nav. Browsers can read this format, but it is not a backup: tags, notes and opener choices are not included',

  /* ---------------- 客户端 · 挑着导出 / 导入的批量勾选 ----------------
   * 这几条是「一键全选」那套工具的文案。**必须写在引号段里**：
   * build-client.mjs 只认 `'中文': 'English',` 这种形状，裸标识符键进不了客户端字典，
   * 表现就是英文界面里这一块静静留着中文（本轮就是这么漏的）。
   */
  '全选分组': 'Select all groups',
  '清空分组勾选': 'Clear group selection',
  ' / ': ' / ',
  '搜标题 / 地址 / 标签…': 'Search title / address / tags…',
  '搜标题 / 地址…': 'Search title / address…',
  '全选': 'Select all',
  '（这些）': ' (these)',
  '没搜到「': 'Nothing matches “',
  ' 条库里没有，默认全都会加进来。': ' items are not in the library yet; all will be added by default.',
  '会新增 ': 'Will add ',
  ' 条（可勾掉不要的）': ' items (uncheck the ones you do not want)',
  '全要': 'Take all',
  '全不要': 'Take none',

  /* ---------------- 客户端 · 已安装应用清单（编辑器 + 右键菜单） ----------------
   * 「从已安装应用里挑打开程序」这条路和「候选程序」是两份数据：候选按类型算
   * （有倾向），这份是本机装了什么的全部。文案成对出现，别只加一半 ——
   * 半句英文夹半句中文比全中文更难看。
   */
  // 下排「挑应用」：同一份清单、不同的后果（这条资源本身就是那个程序）。
  '点一个，这条资源就变成它（共 ': 'Click one and this item becomes it (',
  // 编辑器两排工具按钮的小标题。这两句话是分开两排的全部理由 ——
  // 混在一起时用户读成「挑一个程序当资源」。
  '用哪个程序打开它': 'Which program opens it',
  '这条资源本身是什么': 'What this item actually is',
  '指定程序目录打开': 'Choose a program by path',
  '弹出系统对话框自己找一个程序，只作这条资源的打开方式': 'Browse for a program; it only becomes the opener of this item',
  '打开系统文件对话框挑一个文件，这条资源就变成它': 'Browse for a file; this item becomes it',
  '打开系统对话框挑一个文件夹，这条资源就变成它': 'Browse for a folder; this item becomes it',
  '自己找一个程序/exe，这条资源就变成它（类型变成「应用」）': 'Browse for a program/exe; this item becomes it (type becomes “app”)',
  '点一个就用它打开这条（共 ': 'Click one to open this item (',
  ' 个已安装应用，会先问你一句）': ' installed apps — you will be asked first)',
  '用已安装的应用打开': 'Open with an installed app',
  '读取已安装的应用…': 'Reading installed apps…',
  '🔍 从已安装应用里挑': '🔍 Pick from installed apps',
  '正在列本机装了哪些应用…': 'Listing the apps installed on this machine…',
  '没读到已安装的应用（可能是这台机器没登记 App Paths）': 'No installed apps found (this machine may not register App Paths)',
  ' · 你挑过的': ' · picked by you',

    '已安装的程序': 'Installed programs',
  '候选里的程序是扫描「已安装应用」得来的，不会全盘搜。扫描结果会缓存一分钟；': 'Candidates come from scanning installed apps, never a full disk scan. The result is cached for a minute;',
  '刚装了新软件，点一下这里就能让它出现，不用重启。': 'if you just installed something, click here to make it show up — no restart needed.',
  '扫到 ': 'Scanned ',
  ' 个能打开目录的程序': ' programs that can open a folder',
  '重新扫描已安装的程序': 'Rescan installed programs',
}

// ─── src/core/i18n.js ────────────────────────────────────────────
/**
 * 文案国际化 —— 内核。
 *
 * 设计上一个决定贯穿全文件：**中文原文就是键**。
 *
 * 常见做法是给每条文案编个 `t('dialog.delete.title')` 这样的键。这里不这么做：
 *
 *   1. 本项目有 470 多条文案，编 470 个键和翻 470 条一样费劲，还多一层
 *      「键和文案对不上」的可能性。
 *   2. 中文原文当键，**漏翻时自动退化成中文**，界面顶多是中英混排，
 *      绝不会出现 `t.dialog.delete.title` 这种裸露的键名。
 *   3. 改文案时字典跟着失效（键变了），不会出现「界面改了、英文还是老意思」
 *      这种最难发现的不一致。
 *
 * 代价是键很长、且改一个字就丢翻译。对单人维护的项目，这个代价比编译期
 * 强类型的收益大得多。
 *
 * 占位用 `{0}` `{1}`（位置参数），不用命名参数：这些文案里带变量的地方
 * 基本都是「第 N 个」「「X」」这类，位置参数读起来更直接。
 */

/** 支持的语言。加新语言 = 在 dict.js 里加一栏 + 这里加一个 id。 */
const LANGS = ['zh', 'en']

/**
 * 系统语言 → 我们支持的语言。
 *
 * DSH 内置 8 种（zh/en/ja/es/fr/de/ru/pt），我们只翻了中英两种。日语法语
 * 用户进来看到英文（而不是中文），因为英文是这套界面里更通用的那一边。
 */
function toLang(raw) {
  const v = String(raw || '').toLowerCase()
  if (v.indexOf('zh') === 0) return 'zh'
  if (v.indexOf('en') === 0) return 'en'
  return 'en'
}

/**
 * 存档里的 lang 设置 → 具体语言。
 *
 * `'auto'` 表示跟随 DSH。脏值一律回落到 `'auto'` —— 和 clipMode 那条
 * 「缺省值三处必须一致」是同一个纪律：存档里出现过 `'zh-CN'`、`true`、
 * `1` 这类东西时，不能让它们把整个界面切成一份不存在的语言。
 *
 * @param {string} raw     存档里的 settings.lang
 * @param {string} system  DSH 当前的界面语言（locale.getSnapshot().active）
 */
function resolveLang(raw, system) {
  if (raw === 'zh' || raw === 'en') return raw
  return toLang(system)
}

/**
 * 取一条文案。
 *
 * @param {string} lang  'zh' | 'en'
 * @param {string} zh    中文原文（同时是键）
 * @param {Array}  vars  位置参数，替换 {0} {1} …
 */
function t(lang, zh, vars) {
  const src = String(zh == null ? '' : zh)
  const text = lang === 'en' && DICT_EN[src] ? DICT_EN[src] : src
  if (!vars || !vars.length) return text
  return text.replace(/\{(\d+)\}/g, (m, i) => {
    const v = vars[Number(i)]
    return v == null ? m : String(v)
  })
}

/**
 * 造一个绑定了语言的 t。
 *
 * 存在理由：host 侧一个请求里要翻十几条文案，每处都写 `t(lang, '…')`
 * 很容易漏掉 lang 变成固定中文。`const tr = makeT(lang)` 之后一路 `tr('…')`，
 * 就不可能漏。
 */
function makeT(lang) {
  const L = lang === 'en' ? 'en' : 'zh'
  return function tr(zh, vars) {
    return t(L, zh, vars)
  }
}

/**
 * 翻一条「拼出来的」文案。
 *
 * 有些报错是 `'目标分组不存在：' + id` 这样拼的 —— 整句在字典里查不到（id 是变量），
 * 但**前缀**查得到。`t()` 只认整句，这些句子就会原样吐中文，英文界面里正好是最该
 * 看懂的那句成了方块字（真在探针里抓到过）。
 *
 * 规则：先当整句查；查不到就找**最长的、在字典里的前缀**翻掉，剩下的原样接上；
 * 再不行找最长后缀；两个方向各来几轮（`这个平台（linux）还没接…` 就是
 * 「前缀 + 变量 + 后缀」三段，一轮只能翻一头）。
 *
 * 为什么按「最长前缀」而不是「随便一个前缀」：`'没有这张图：'` 与 `'没有这个分组：'`
 * 共享开头两个字，按短前缀切会切在词中间，翻出来是半句英文加半句中文。
 */
function phrase(lang, text) {
  const src = String(text == null ? '' : text)
  if (lang !== 'en' || !src) return src
  if (DICT_EN[src]) return DICT_EN[src]

  const keys = Object.keys(DICT_EN)
  let out = src
  for (let round = 0; round < 4; round += 1) {
    let best = ''
    for (const k of keys) {
      if (!k || k.length <= best.length) continue
      if (out.startsWith(k)) best = k
    }
    let changed = false
    if (best) {
      out = DICT_EN[best] + out.slice(best.length)
      changed = true
    }
    let tail = ''
    for (const k of keys) {
      if (!k || k.length <= tail.length) continue
      if (out.endsWith(k)) tail = k
    }
    if (tail && !(best && tail === best)) {
      out = out.slice(0, out.length - tail.length) + DICT_EN[tail]
      changed = true
    }
    if (!changed) break
  }
  return out
}

/**
 * 从 HTTP 请求里猜语言。
 *
 * 优先级：`?lang=en` > body.lang > `accept-language` 头 > 存档设置 > 默认。
 * body 排在头前面，是因为面板知道自己选了哪一档，比浏览器的 accept-language
 * 更准（用户可能把 DSH 设成英文、插件单独设成中文）。
 *
 * 只认 `zh` / `en` 这两个精确值加 `auto`。别的（比如 `zh-CN`）交给 toLang 归一，
 * 归一不出结果的落 en —— 与 toLang 的兜底保持一致。
 */
function langFromRequest(req, body, fallback) {
  let q = ''
  try {
    q = new URL(req.url, 'http://placeholder').searchParams.get('lang') || ''
  } catch { /* 解析不了就当没给 */ }
  // 只认 zh / en。给个 ?lang=fr 时**当作没提**，而不是归一成 en ——
  // 用户看到的是「界面中文、报错英文」，比全中文更像坏了。
  if (q) {
    const v = String(q).toLowerCase()
    if (v.indexOf('zh') === 0) return 'zh'
    if (v.indexOf('en') === 0) return 'en'
  }

  if (body && typeof body === 'object' && typeof body.lang === 'string') {
    const b = body.lang
    if (b === 'auto') return toLang(fallback)
    return toLang(b)
  }

  const head = String((req.headers && req.headers['accept-language']) || '')
  if (head) {
    // 「zh-CN,zh;q=0.9,en;q=0.8」→ 按 q 值取第一个能识别的
    const parts = head.split(',').map((s) => s.trim().split(';')[0]).filter(Boolean)
    for (const p of parts) {
      const v = String(p).toLowerCase()
      if (v.indexOf('zh') === 0) return 'zh'
      if (v.indexOf('en') === 0) return 'en'
    }
  }

  return toLang(fallback)
}

// ─── src/core/presets.js ─────────────────────────────────────────
/**
 * 开箱自带的第一级分组。
 *
 * 为什么要有：新装一个资源导航，左栏是一片空白 + 「还没有分组」。用户第一眼
 * 看见的是「这东西要我自己搭」，而不是「我往里丢东西就行」—— 大多数人在这一步
 * 就退出了。默认分组的作用是给出一张「这张表该长什么样」的样例。
 *
 * 三条硬规矩（都来自用户原话「可以删除,也可以还原默认分组,但是还原默认分组
 * 不会动已有分组」）：
 *
 *   1. 能删。新建库时塞进去，之后和普通分组完全一样，删了就是删了 ——
 *      不能有「系统分组删不掉」这种特权，那会让人觉得面板不听自己的。
 *   2. 能还原。但还原 **只补缺的**，一个已有字段都不改。
 *   3. 不改已有分组。所以判重不能只看 id：用户自己建的「项目」和预设的
 *      「项目」是两个 id、同一个名字，按 id 判重会并出两个「项目」来。
 *      按「同一父级 + 同名」判重（和导入时那条规则同一个理由）。
 *
 * 名字存成 { zh, en } 而不是直接存字符串：默认分组是唯一一批「由插件起名字」
 * 的分组，用户在英文界面下看到的应该是 Projects 而不是「项目」。用户自己起的
 * 名字当然不翻 —— 那是他的字，不是我们的文案。
 */

/** 预设分组的固定 id 前缀。改这个前缀等于让所有老库的预设分组「变成新的」。 */
const ID_PREFIX = 'nd_preset_'

/**
 * 八个一级分组。
 *
 * 为什么是这八个、为什么这个顺序：这正好是作者自己用了一年之后稳定下来的
 * 顶层结构（项目 / 工具 / 书签栏 / 目录 / 文件 / 文本 / 常用网站 / 备用），
 * 覆盖了资源导航的六种类型 —— 项目=文件夹、工具=应用、书签栏=网址、
 * 目录=文件夹、文件=文档、文本=片段、常用网站=网址、备用=不想归类但又不想删的。
 * 顺序按「一天里点得最多的排在前面」。
 *
 * 「文件」是后来补的：一开始「目录」什么都放（文件夹也放、单个文档也放），
 * 用了两周之后作者自己要一层「这个组里只有单个文档」的区分。补的时候
 * 顺带把 order 从 0..6 重排成 0..7、让它紧跟「目录」—— 追加到最末尾
 * 也能跑，但左栏顺序会变成「目录 / 文本 / … / 文件」，读起来像漏了一个。
 */
const PRESET_GROUPS = [
  { key: 'project', icon: '🚀', order: 0, name: { zh: '项目', en: 'Projects' } },
  { key: 'tool', icon: '🛠', order: 1, name: { zh: '工具', en: 'Tools' } },
  { key: 'bookmark', icon: '🌐', order: 2, name: { zh: '书签栏', en: 'Bookmarks' } },
  { key: 'folder', icon: '📁', order: 3, name: { zh: '目录', en: 'Folders' } },
  // 「文件」和「目录」是一对，挨着放。用户自己补上这个分组、并要求它进默认清单，
  // 说明「目录」只放文件夹、「文件」放单个文档这种分法是有人真在用的。
  { key: 'file', icon: '📖', order: 4, name: { zh: '文件', en: 'Files' } },
  { key: 'text', icon: '📝', order: 5, name: { zh: '文本', en: 'Snippets' } },
  { key: 'site', icon: '⭐', order: 6, name: { zh: '常用网站', en: 'Sites' } },
  { key: 'spare', icon: '📦', order: 7, name: { zh: '备用', en: 'Spare' } },
  // 「命令」是用户点名要的第九个（原话：「默认分组还需要有个"命令"分类」）。
  //
  // 为什么追加在末尾而不是插到「工具」后面：order 是**新库的初始顺序**，
  // 老库的分组顺序早就存在节点自己身上了。插队只影响新建的库，却会让
  // 「我现在的顺序怎么跟你文档里写的不一样」变成一个新的解释成本。
  // 想要它靠前的人，拖一下就行 —— 拖拽本来就支持。
  { key: 'cmd', icon: '⌘', order: 8, name: { zh: '命令', en: 'Commands' } },
]

function presetNodeId(key) {
  return ID_PREFIX + key
}

function isPresetNodeId(id) {
  return String(id || '').indexOf(ID_PREFIX) === 0
}

/** 预设分组名按语言取。lang 只认 'zh' / 'en'，别的当 zh。 */
function presetName(item, lang) {
  const name = item && item.name
  if (!name || typeof name !== 'object') return ''
  return lang === 'en' ? name.en || name.zh : name.zh || name.en
}

/**
 * 生成预设分组的 node 列表（挂根）。
 *
 * `now` 由调用方给：emptyState() 是个纯函数，不自己去摸时钟 ——
 * 同一个输入必须永远得到同一个输出，否则测试没法断言。
 */
function presetNodes(lang, now = '') {
  return PRESET_GROUPS.map((g) => ({
    id: presetNodeId(g.key),
    name: presetName(g, lang),
    parentId: null,
    order: g.order,
    icon: g.icon,
    note: '',
    createdAt: now,
  }))
}

/** 按 id 找回这个预设分组本身（不是节点实例）。找不到返回 null。 */
function presetById(id) {
  const key = String(id || '').slice(ID_PREFIX.length)
  if (String(id || '').indexOf(ID_PREFIX) !== 0) return null
  for (const g of PRESET_GROUPS) if (g.key === key) return g
  return null
}

/**
 * 按名字找回预设分组本身。给「id 不是我们起的、但名字就是我们那个词」的分组用。
 *
 * 为什么要这条：默认分组真正落地时，用户可能已经先手建了同名分组（老版本没带
 * 预设 id，或者他自己照着文档建了一遍），也可能是从别人的库导入的 —— 那些节点
 * 的 id 是 `nd_xxx` 而不是 `nd_preset_xxx`。只按 id 认，这些分组的名字就永远
 * 卡在中文，而界面上其余文案已经切成英文了（用户实测就是这一批：目录 / 文件 /
 * 文本 / 项目 / 工具 / 书签栏 / 常用网站 七个没翻，备用 / 命令 两个翻了）。
 *
 * 判据仍然是「名字恰好等于我们起的中文名或英文名」—— 用户改过名就一个字都不碰。
 */
function presetByName(name) {
  const cur = String(name == null ? '' : name).trim()
  if (!cur) return null
  for (const g of PRESET_GROUPS) {
    if (cur === g.name.zh || cur === g.name.en) return g
  }
  return null
}

/**
 * 已存的分组名跟着界面语言走 —— 只动「还是我们起的那两个名字」的预设分组。
 *
 * 为什么需要它：`presetName` 只在**建库那一刻**把 { zh, en } 解析成字符串存进
 * 节点。之后用户切到英文界面，`node.name` 还是「项目」。名字存在节点上是必须的
 * （用户能改名、能排序、能导出），所以补救只能发生在**读出来的时候**。
 *
 * 为什么不能一律改：用户可能把「项目」改成「我的项目」，也可能改成「Projects」
 * 另一个词。「当前名字 === 该预设的 zh 名 或 en 名」就是「没被改过」的判据；
 * 只要有一个字不同，那就是用户的字，永远不碰。
 *
 * 认「是哪个预设」有两条路，任一命中即可：
 *   · id 是 `nd_preset_<key>` —— 我们自己建的，最硬；
 *   · **最外层（parentId 为空）且名字正好是我们起的中文名或英文名** —— 老库/
 *     导入的库里，这些分组是真的预设语义，只是 id 不是我们发的（见 presetByName）。
 *     只认最外层：用户在自己的某个分组底下再建一个叫「项目」的子组，那是他手写的
 *     层级名，不是我们的文案，翻了会莫名其妙。
 *
 * @returns {{ nodes: Array, changed: number }} changed>0 时调用方才需要写盘。
 */
function localizePresetNames(nodes, lang) {
  const list = Array.isArray(nodes) ? nodes : []
  let changed = 0
  const out = list.map((n) => {
    if (!n || typeof n !== 'object') return n
    const root = n.parentId == null || n.parentId === ''
    const g = presetById(n.id) || (root ? presetByName(n.name) : null)
    if (!g) return n
    const cur = String(n.name == null ? '' : n.name)
    if (cur !== g.name.zh && cur !== g.name.en) return n // 用户改过名，不动
    const want = presetName(g, lang)
    if (!want || want === cur) return n
    changed += 1
    return { ...n, name: want }
  })
  return { nodes: changed ? out : list, changed }
}

/** 同名判定用的键：同一父级 + 去掉首尾空白 + 不分大小写 */
function nameKey(parentId, name) {
  return String(parentId == null ? 'ROOT' : parentId) + '\u0000' + String(name || '').trim().toLowerCase()
}

/**
 * 把缺的预设分组补进去 —— 「还原默认分组」的全部逻辑。
 *
 * 两个判重条件任一命中就跳过：
 *   · 已经有这个 id 的分组（预设分组本身还在，可能被改过名字/图标）
 *   · 根上已经有一个同名分组（用户自己建过一个「项目」）
 *
 * 只补不改：已存在的分组连 icon / order 都不碰。用户把「项目」的图标换成 🍎，
 * 还原一次就变回 🚀，那这个按钮没人敢点第二次。
 *
 * @returns {{ nodes: Array, added: Array<{id,name}>, skipped: number }}
 *          nodes 是**合并后的完整列表**，added 是这次真的补进去的。
 */
function mergePresetGroups(nodes, lang, now = '') {
  const list = Array.isArray(nodes) ? nodes.slice() : []
  const byId = new Set()
  const byName = new Set()
  for (const n of list) {
    if (!n || typeof n !== 'object') continue
    byId.add(String(n.id || ''))
    byName.add(nameKey(n.parentId, n.name))
  }

  const added = []
  let skipped = 0
  for (const node of presetNodes(lang, now)) {
    if (byId.has(node.id) || byName.has(nameKey(node.parentId, node.name))) {
      skipped += 1
      continue
    }
    // 同层的 order 可能已经被占：放到末尾，不要硬塞进 0..6 挤走用户拖好的顺序
    let maxOrder = -1
    for (const n of list) {
      if (!n || typeof n !== 'object') continue
      if (String(n.parentId == null ? 'ROOT' : n.parentId) !== 'ROOT') continue
      const o = Number.isFinite(n.order) ? n.order : 0
      if (o > maxOrder) maxOrder = o
    }
    const placed = { ...node, order: maxOrder + 1 }
    list.push(placed)
    byId.add(placed.id)
    byName.add(nameKey(placed.parentId, placed.name))
    added.push({ id: placed.id, name: placed.name })
  }

  return { nodes: list, added, skipped }
}

// ─── src/core/query.js ───────────────────────────────────────────
/**
 * 条目筛选 / 搜索 —— 纯函数。
 *
 * 搜索走「预先把候选文本拼成小写字符串再 includes」而不是每条都现拼：
 * 一览面板里条目可能是几百条，输入框每敲一个字都重算一次，
 * 现拼字符串在 500 条以上能明显感觉到卡（用户会以为面板卡死了）。
 */

const ITEM_TYPES = ['url', 'file', 'folder', 'app', 'text', 'cmd']

const TYPE_LABEL = {
  url: '网址',
  file: '文件',
  folder: '文件夹',
  app: '应用',
  text: '文本',
  cmd: '命令',
}

/** 一条条目的可搜索文本（小写） */
function searchTextOf(item) {
  return [
    item.title,
    item.target,
    item.note,
    ...(Array.isArray(item.tags) ? item.tags : []),
    TYPE_LABEL[item.type] || item.type,
  ]
    .filter(Boolean)
    .join('\n')
    .toLowerCase()
}

/** 给一批条目建索引，避免筛选时反复拼串 */
function buildIndex(items) {
  const map = new Map()
  for (const it of items) map.set(it.id, searchTextOf(it))
  return map
}

/** 标签全集 + 每个标签的条目数，用于标签筛选栏 */
function tagStats(items) {
  const counts = new Map()
  for (const it of items) {
    for (const t of Array.isArray(it.tags) ? it.tags : []) {
      const k = String(t || '').trim()
      if (!k) continue
      counts.set(k, (counts.get(k) || 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1))
}

/**
 * 查重的比较键。
 *
 * 为什么要把 target 归一化：
 *   · 大小写 —— Windows 路径不区分大小写，`D:\Dev` 和 `d:\dev` 是同一个目录；
 *   · 末尾斜杠 —— 从资源管理器复制来的路径经常带 `\`，用户手打的没有；
 *   · 前后空格 —— 粘贴时最常见。
 * 不做更深的正则（比如展开 `~`、解析相对路径）：那需要碰文件系统，
 * 而这里必须是纯函数 —— 查重算错会把两条不同的资源判成同一条，
 * 比漏判更让人恼火。
 */
function dupKeyOf(type, target) {
  const t = String(target == null ? '' : target).trim()
  // 网址**不**折大小写：`/Doc` 和 `/doc` 是两个页面，折了会把两条不同的
  // 书签判成重复，然后用户就再也存不进第二个了 —— 漏判比误判好。
  const body = type === 'url' ? t : t.toLowerCase()
  // 只削末尾的斜杠，不动中间的：`\\server\share` 这种 UNC 路径不能被削坏
  const trimmed = body.length > 1 ? body.replace(/[\\/]+$/, '') : body
  return String(type || '') + '\u0000' + trimmed
}

/**
 * 找一条「和它算同一个东西」的已存在条目。
 *
 * @param {object[]} items
 * @param {object} probe   {type, target}
 * @param {object} [opt]
 * @param {string} [opt.ignoreId]  编辑场景要排除自己
 * @returns {object|null}
 */
function findDuplicate(items, probe, { ignoreId = null } = {}) {
  const type = probe?.type
  const target = String(probe?.target == null ? '' : probe.target).trim()
  // 空目标（文本类型可以空）不参与查重：库里本来就可能有好几条空文本草稿
  if (!type || !target) return null
  const key = dupKeyOf(type, target)
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || it.id === ignoreId) continue
    if (dupKeyOf(it.type, it.target) === key) return it
  }
  return null
}

/**
 * 把库里「算同一个东西」的条目归组，只返回真有重复的那些组。
 *
 * 为什么要这个：浏览器书签导入会让同一个网址进来好几份（书签系统里
 * 一个网址本来就允许放在多个目录下），而左边栏按目录看过去完全正常 ——
 * 585 条里藏 13 组重复，不专门查是永远看不见的。
 *
 * 刻意不做的事：
 *   · 不去重「同标题不同网址」—— 那是两条不同的资源，同名很常见；
 *   · 不自动删任何东西 —— 哪一份该留取决于它挂在哪个目录下，
 *     那是用户的组织意图，机器猜不出来（`keepId` 只作为「建议」给出）。
 *
 * @param {object[]} items
 * @returns {{key:string,type:string,target:string,items:object[],keepId:string}[]}
 */
function findDuplicateGroups(items) {
  const list = Array.isArray(items) ? items.filter((it) => it && it.id) : []
  const buckets = new Map()
  for (const it of list) {
    // 空目标的（文本草稿）不参与：库里可能本来就有好几条空文本
    const target = String(it.target == null ? '' : it.target).trim()
    if (!it.type || !target) continue
    const key = dupKeyOf(it.type, it.target)
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(it)
  }

  const out = []
  for (const [key, group] of buckets) {
    if (group.length < 2) continue
    // 建议留哪一份：打开次数最多的（那是用户真在用的一条），
    // 次数相同则留最早建的（原来的，后来的多半是重复导入）。
    // 这条排序只影响「建议」，界面上每条仍然要用户自己点。
    const sorted = group.slice().sort((a, b) => {
      const ca = Number.isFinite(a.openCount) ? a.openCount : 0
      const cb = Number.isFinite(b.openCount) ? b.openCount : 0
      if (ca !== cb) return cb - ca
      const ta = String(a.createdAt || '')
      const tb = String(b.createdAt || '')
      if (ta !== tb) return ta < tb ? -1 : 1
      return String(a.id) < String(b.id) ? -1 : 1
    })
    out.push({
      key,
      type: group[0].type,
      target: String(group[0].target == null ? '' : group[0].target),
      // 组内顺序按「建议留下的排最前」，界面上第一份要打上「建议保留」
      items: sorted,
      keepId: sorted[0].id,
    })
  }
  // 组与组之间按「多出来的条数」降序：先把最浪费的摆出来
  out.sort((a, b) => b.items.length - a.items.length || (a.target < b.target ? -1 : 1))
  return out
}

/** 排序：置顶优先 → order → createdAt → id */
function compareItems(a, b) {
  const pa = a?.pinned ? 1 : 0
  const pb = b?.pinned ? 1 : 0
  if (pa !== pb) return pb - pa
  const oa = Number.isFinite(a?.order) ? a.order : 0
  const ob = Number.isFinite(b?.order) ? b.order : 0
  if (oa !== ob) return oa - ob
  const ca = String(a?.createdAt || '')
  const cb = String(b?.createdAt || '')
  if (ca !== cb) return ca < cb ? -1 : 1
  const ia = String(a?.id || '')
  const ib = String(b?.id || '')
  return ia < ib ? -1 : ia > ib ? 1 : 0
}

/**
 * 按「最近打开」排：置顶仍然最前，然后打开次数多的在前，次数相同看最后打开时间。
 *
 * 为什么要拿 openCount 当第二关键字而不是纯按时间：
 * 只按时间的话，今天随手点开的 10 个一次性链接会把常驻的「项目目录」
 * 挤到第二屏去 —— 那正好和这张面板的用途相反。次数相同才看时间。
 * 从没打开过的（openCount 0）统一沉底，按原来的手动顺序排 ——
 * 这样第一次切到「最近」的人不会看到一堆乱序。
 */
function compareRecent(a, b) {
  const pa = a?.pinned ? 1 : 0
  const pb = b?.pinned ? 1 : 0
  if (pa !== pb) return pb - pa
  const ca = Number.isFinite(a?.openCount) ? a.openCount : 0
  const cb = Number.isFinite(b?.openCount) ? b.openCount : 0
  if (ca !== cb) return cb - ca
  const ta = String(a?.lastOpenedAt || '')
  const tb = String(b?.lastOpenedAt || '')
  if (ta !== tb) return ta < tb ? 1 : -1
  return compareItems(a, b)
}

/**
 * 筛选。所有条件之间是「且」。
 *
 * @param {object[]} items
 * @param {object} opt
 * @param {string} [opt.q]              关键字（空 = 不筛）
 * @param {string[]} [opt.tags]         标签（任一命中即算，空 = 不筛）
 * @param {string|null} [opt.nodeId]    分组（'*' 或缺省 = 全部；null = 根下）
 * @param {string[]} [opt.types]        类型白名单
 * @param {object[]} [opt.nodes]        分组表（决定 includeChildren 的范围）
 * @param {boolean} [opt.includeChildren] 含子分组（默认 true）
 * @param {boolean} [opt.onlyPinned]    只看置顶
 * @param {string} [opt.sort]           'order'（默认，手动拖出来的顺序）| 'recent'（最近打开）
 * @param {Map} [opt.index]             buildIndex 的结果（可选，省重复拼串）
 */
function filterItems(items, opt = {}) {
  const {
    q = '',
    tags = [],
    nodeId = undefined,
    types = null,
    nodes = [],
    includeChildren = true,
    onlyPinned = false,
    sort = 'order',
    index = null,
  } = opt

  const needle = String(q || '').trim().toLowerCase()
  const tagList = (Array.isArray(tags) ? tags : [tags]).map((t) => String(t || '').trim()).filter(Boolean)
  const typeSet = Array.isArray(types) && types.length ? new Set(types) : null

  let scope = null
  if (nodeId === '*') scope = null
  else if (nodeId === null) scope = new Set([null])
  else if (typeof nodeId === 'string' && nodeId) {
    scope = new Set(includeChildren ? selfAndDescendants(nodes, nodeId) : [nodeId])
  }

  return items
    .filter((it) => {
      if (onlyPinned && !it.pinned) return false
      if (typeSet && !typeSet.has(it.type)) return false
      if (scope) {
        const owner = it.nodeId ?? null
        if (!scope.has(owner)) return false
      }
      if (tagList.length) {
        const own = (Array.isArray(it.tags) ? it.tags : []).map((t) => String(t || '').trim())
        if (!tagList.some((t) => own.includes(t))) return false
      }
      if (needle) {
        const hay = (index && index.get(it.id)) || searchTextOf(it)
        // 空格分词：全部词都命中才算命中，这样「项目 目录」能筛出同时含两个词的条目
        for (const word of needle.split(/\s+/)) {
          if (word && !hay.includes(word)) return false
        }
      }
      return true
    })
    .sort(sort === 'recent' ? compareRecent : compareItems)
}

// ─── src/core/store.js ───────────────────────────────────────────
/**
 * 状态模型 —— 纯函数。读写磁盘的部分在 host.js。
 *
 * 为什么把 schema 校验放这里：导入别人的备份是这套东西最容易炸的入口，
 * 而炸了以后用户的真实数据就没了。所以校验 + 修复全部是纯函数，
 * 单测里给一堆畸形输入（null、字符串、id 重复、父子成环、tags 是字符串）
 * 都能断言「要么修好、要么明确拒绝，绝不静默丢数据」。
 */

const SCHEMA_VERSION = 1

/**
 * 空库的「最后修改时间」—— 固定成一个不可能有真实含义的时刻。
 *
 * 为什么不写 `new Date().toISOString()`：emptyState 之后到处都在拿它比
 * 「这份东西有没有变过」，而一个每次调用都不同的值会让
 * `assert.deepEqual(emptyState(), emptyState())` 这种最基本的纯函数性质失效 ——
 * 测试里第一件事就是把两份 emptyState 摆平，摆不平的纯函数不算纯函数。
 */
const EPOCH = new Date(0).toISOString()

function emptyState() {
  return {
    schemaVersion: SCHEMA_VERSION,
    // 新建的库自带七个一级分组（见 presets.js）。
    //
    // 为什么不是空的：空库打开是一张白纸 + 一句「还没有分组」，用户第一眼
    // 看到的是「这东西要我自己搭」。默认分组给的是「这张表该长什么样」的样例，
    // 之后和普通分组完全一样 —— 能改名、能删掉。
    //
    // 只在 emptyState 里给，normalizeState 里**不补**：用户要是把这七个删光了，
    // 说明他就想要空的；每次读盘又长回来会让人以为删不掉。
    nodes: presetNodes('zh', EPOCH),
    items: [],
    settings: {
      view: 'board', // board | list
      // 排序：order = 自己拖出来的顺序（默认）；recent = 最近打开过的在上面。
      // 存进存档的理由和 view 一样 —— 用户选了「最近」是想一直这么看，
      // 重开面板又跳回手动顺序会让人以为按钮没生效。
      sort: 'order', // order | recent
      theme: 'auto', // auto | light | dark
      defaultNodeId: ROOT,
      // 左栏最后停在哪个分组。
      //
      // 为什么需要它：面板是嵌在 DSH 主界面里的一个槽位，用户切去别的页面
      // 再切回来，组件是原地重建的（不是浏览器刷新），state 全丢。不存的话
      // 每次回来都跳回「全部资源」—— 层级一深就得重新点一遍。
      // 三种取值：'*' 全部资源 / '__root__' 未分组 / 具体分组 id。
      lastNode: '*',
      // 右侧看板的滚动位置。
      //
      // 为什么连滚到哪儿都要记：这个面板的用途是「一览式资源导航」，
      // 常用分组动辄滚到第二三屏。切去别的页面再回来，组件原地重建、
      // 滚动条归零，得重新往下找 —— 一天要做十几次，比多看两眼烦得多。
      // 只记两个数（左栏树、右侧内容区），不记每条资源的展开状态。
      scroll: { main: 0, tree: 0 },
      // 退出时开着什么：编辑框 / 分组编辑框 / 全文查看器。
      //
      // 形状：{ kind: 'item'|'node'|'view', itemId?, nodeId?, parentId? }
      // 只记 id 不记整份内容 —— 恢复时按 id 去当前库里找，找得到才开。
      // 找得到才开这一条很重要：存档里的条目可能已经被删了，
      // 硬把一份旧的抄回来，用户保存时会得到一个孤魂条目。
      openPanel: null,
      // 曾经有一个 confirmOpen（「每次打开都先问一句」）。
      // 用户用了一句更清楚的规则把它取代了（m28759）：
      // 「不是每次选了程序都要提示设置为默认程序，只有编辑/新增的时候可以选默认程序，
      //   我选择程序只是这一次需要用这个程序打开」。
      // 于是「问不问」不再是一个可配置项，而是由**入口**决定：
      // 编辑器里挑程序 → 问「设为默认？」；右键挑程序 → 只用这一次，不问。
      // 这里不再保留字段：留着就会有人以为它还管用，而界面已经没有开关了。
      // 复制带图正文时，剪贴板里放不放图片字节。
      //
      // 两个取值各有各的代价，而且是互斥的 —— 这不是我们能自己决定的事，
      // 是各家客户端自己的规矩（都实测过）：
      //
      // - 'rich'（默认）：只给 `text/html` + `text/plain`。
      //   微信 / Word / 浏览器 / 飞书都正常，文字和图一起贴进去；
      //   **钉钉会把 html 里的 data: 图剥掉，只留文字。**
      // - 'both'：再塞一格 `image/png`，而且是**把整段文字和所有图合成的一张长图**。
      //   钉钉这时会弹「选择粘贴的形式 / 保留文字 / 转为图片」：
      //   选「转为图片」= 完整内容（含所有图）都进去了，只是变成图片；
      //   微信会只贴那张长图（也是完整的）。
      // - 'shot'：**只**给那张长图，不给文字。
      //   于是没有选择框，钉钉/微信/任何收图的地方都是「一次贴全」——
      //   代价是文字不可编辑、不可搜索。
      //
      // 三个选项没有一个是「所有客户端都完美」：钉钉不认 data: URI、微信在有
      // png + 文字时死认 png。这是客户端自己的规矩，插件这边只能选边站，
      // 所以做成设置项，让用户按自己当天主要在哪儿粘贴来切。
      //
      // 默认给 'both'：它同时满足两头 ——
      //   微信/Word/飞书：拿到的是 html，图文一起、文字还能编辑；
      //   钉钉：自己弹「转为图片 / 转为文字」，选哪个就贴哪个，不丢内容。
      // 代价是钉钉那边多一次点击。曾经默认过 'shot'（谁都不弹框、一次贴全），
      // 但那样微信里也只得到一张长图、文字不能改，用户明确说不要。
      // rich | both | shot
      //
      // 缺省 rich，不是 both：微信一旦在剪贴板里看到 image/png，就只贴那张图、
      // 把文字全丢掉（用户实测原话「复制到微信中只有图片」）。而微信是这类
      // 粘贴最常去的地方，所以默认必须让微信是对的。
      // 钉钉要图文一起时不必改这里 —— 文本条目右键有「🖼 复制成整段图」，
      // 那一下只放 png，钉钉不会弹选择框，直接贴全。
      clipMode: 'rich',
      // 面板语言：'auto' 跟着 DSH 走，'zh' / 'en' 是自己钉死的。
      //
      // 为什么默认是 auto 而不是 zh：这插件装在 DSH 里，用户很可能已经把
      // DSH 自己切成了 English。资源导航是同一块屏幕上的一个面板，
      // 它只有一半是英文、会显得像个没做完的东西。
      lang: 'auto',
      // 哪些分组被折叠了（id -> true）。这是界面偏好，但必须跟着存档走：
      // 一重开面板整棵树全部展开，层级一深就得重新折一遍，很难用。
      collapsed: {},
      // 用户自己挑过的打开程序 / 图标，按类型记着，下次直接进候选。
      //
      // 为什么放在存档里而不是单独的配置文件：它和用户的资源库是同一份
      // 「我的习惯」，备份/导入应该一起走。丢了它会让人觉得「白教了」。
      // 形状：{ openers: { [type]: [{label,cmd,args,count,lastAt}] }, icons: [{icon,count,lastAt}] }
      learned: { openers: {}, icons: [] },
    },
    updatedAt: new Date(0).toISOString(),
  }
}

function str(v, fallback = '') {
  return typeof v === 'string' ? v : fallback
}

/**
 * 文本条目的默认标题：取第一行「有实质内容」的文字，去掉图片标记。
 *
 * 富文本正文长这样：
 *   ![截图](asset:abc123.png)
 *   早上九点前把日志发我
 *
 * 直接拿 target 当标题会得到一整段（还可能以 `![` 开头）。这里跳过纯图片行、
 * 跳过空行，取到第一句有字的；一句话都没有（整段都是图）就退回「图片」。
 * 截到 40 个字符：标题在卡片上只占一行，再长也只是被 ellipsis 吃掉。
 */
function titleFromText(text) {
  const lines = String(text || '').split(/\r?\n/)
  for (const raw of lines) {
    // 整行只是一张图（或一行里除图片没别的）时跳过
    const withoutImg = raw.replace(/!\[[^\]]*\]\(asset:[^)]*\)/gi, '').replace(/asset:[a-f0-9]{16}\.(?:png|jpg|gif|webp|bmp)/gi, '')
    const line = withoutImg.replace(/\s+/g, ' ').trim()
    if (!line) continue
    return line.length > 40 ? line.slice(0, 40) + '…' : line
  }
  return /asset:[a-f0-9]{16}\./i.test(String(text || '')) ? '图片' : ''
}

function tagsOf(v) {
  if (Array.isArray(v)) {
    return [...new Set(v.map((x) => String(x || '').trim()).filter(Boolean))]
  }
  // 从别处导入时常见 "a, b" 这种字符串，别当垃圾丢掉
  if (typeof v === 'string' && v.trim()) {
    return [...new Set(v.split(/[,，;；\s]+/).map((x) => x.trim()).filter(Boolean))]
  }
  return []
}

/** 折叠状态：只认对象里值为 true 且 id 真实存在的项 */
function collapsedOf(v, nodeIds) {
  const out = {}
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out
  for (const [k, val] of Object.entries(v)) {
    if (val && nodeIds.has(k)) out[k] = true
  }
  return out
}

// 左栏「停过的分组」的两个伪值。和客户端 ROOTKEY 必须是同一个字符串 ——
// 两边各写一份字面量是有意的：host 与 client 是两份独立产物（客户端是
// 手写 bundle、不打包），共用一个常量反而要跨文件注入，代价更大。
// 目前只有这两个，改的时候两边一起改。
const LAST_NODE_ALL = '*'
const LAST_NODE_ROOT = '__root__'

/**
 * 上次停住的分组。
 *
 * 不合法（分组被删了 / 存了垃圾）就回落到「全部资源」，而不是留一个
 * 左栏里谁都不高亮的选中态 —— 那看起来像面板坏了。
 */
function lastNodeOf(v, nodeIds) {
  const s = str(v)
  if (s === LAST_NODE_ALL || s === LAST_NODE_ROOT) return s
  if (s && nodeIds.has(s)) return s
  return LAST_NODE_ALL
}

/**
 * 滚动位置。
 *
 * 只收有限的非负数：存档是纯文本文件，用户手改一个 `"abc"` 塞进来，
 * 直接丢给 `scrollTop` 会变成 NaN，然后浏览器忽略赋值 —— 界面上看着
 * 「记忆失效」，其实是被脏数据卡的。
 */
function numOf(v, max) {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n < 0) return 0
  return Math.min(Math.round(n), max)
}

function scrollOf(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { main: 0, tree: 0 }
  return { main: numOf(v.main, 2_000_000), tree: numOf(v.tree, 2_000_000) }
}

/**
 * 退出时开着的面板。
 *
 * 四种 kind：
 *   item  改已有资源   —— 要 itemId，且那条还在
 *   view  看全文       —— 同上
 *   new   新建资源     —— 只记「在哪一组新建」，分组没了就退回根上新建
 *   node  分组编辑框   —— 改已有分组（nodeId）或新建子分组（parentId）
 *
 * 只记 id 不记整份内容：恢复时按 id 去当前库里找，找不到就不恢复。
 * 把一份旧内容抄回来，用户一保存就会得到一个孤魂条目。
 */
const PANEL_KINDS = ['item', 'view', 'new', 'node']

function openPanelOf(v, nodeIds, itemIds) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const kind = str(v.kind)
  if (!PANEL_KINDS.includes(kind)) return null
  if (kind === 'item' || kind === 'view') {
    const itemId = str(v.itemId)
    if (!itemId || !itemIds.has(itemId)) return null
    return { kind, itemId }
  }
  if (kind === 'new') {
    // 新建资源：分组可能已经被删了。这时仍然恢复（在根上新建），
    // 因为用户关心的是「我刚在写一条东西」，不是「在哪个组写」。
    const nodeId = str(v.nodeId)
    return { kind, nodeId: nodeId && nodeIds.has(nodeId) ? nodeId : '' }
  }
  const nodeId = str(v.nodeId)
  if (nodeId) {
    if (!nodeIds.has(nodeId)) return null
    return { kind, nodeId }
  }
  const parentId = str(v.parentId)
  if (parentId && !nodeIds.has(parentId)) return null
  return { kind, parentId: parentId || '' }
}

/**
 * 「学到的」打开程序与图标：只保留形状合法的项，并裁掉长度。
 *
 * 为什么要裁：这是长期累积的列表，一个手滑把 200 个 exe 都试一遍之后，
 * 候选列表会被淹掉。每个类型最多留 40 条、图标最多 60 条，
 * 超出就丢最早的（按 lastAt）。用户真正在用的几个一定在里面。
 */
const LEARNED_OPENERS_MAX = 40
const LEARNED_ICONS_MAX = 60

function learnedOpenersOf(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const out = {}
  for (const [type, arr] of Object.entries(v)) {
    if (!Array.isArray(arr)) continue
    const list = []
    for (const o of arr) {
      if (!o || typeof o !== 'object') continue
      const cmd = str(o.cmd).trim()
      if (!cmd) continue
      list.push({
        label: str(o.label) || cmd.split(/[\\/]/).pop() || cmd,
        cmd,
        args: Array.isArray(o.args) ? o.args.map((a) => String(a)) : [],
        count: Number.isFinite(o.count) && o.count > 0 ? Math.floor(o.count) : 1,
        lastAt: str(o.lastAt),
      })
    }
    // 按次数降序（次数相同看 lastAt），再裁到上限
    list.sort((a, b) => (b.count - a.count) || String(b.lastAt).localeCompare(String(a.lastAt)))
    if (list.length) out[String(type)] = list.slice(0, LEARNED_OPENERS_MAX)
  }
  return out
}

function learnedIconsOf(v) {
  if (!Array.isArray(v)) return []
  const seen = new Set()
  const list = []
  for (const o of v) {
    if (!o || typeof o !== 'object') continue
    const icon = str(o.icon).trim()
    // 图标就是一个字符（emoji 可能占两个 UTF-16 码元），不该是长文本。
    // 超过 8 个字符的当垃圾丢掉 —— 有的是被误贴进来的路径。
    if (!icon || icon.length > 8) continue
    if (seen.has(icon)) {
      const hit = list.find((x) => x.icon === icon)
      if (hit) hit.count += 1
      continue
    }
    seen.add(icon)
    list.push({ icon, count: Number.isFinite(o.count) && o.count > 0 ? Math.floor(o.count) : 1, lastAt: str(o.lastAt) })
  }
  list.sort((a, b) => (b.count - a.count) || String(b.lastAt).localeCompare(String(a.lastAt)))
  return list.slice(0, LEARNED_ICONS_MAX)
}

function learnedOf(v) {
  const src = v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  return {
    openers: learnedOpenersOf(src.openers),
    icons: learnedIconsOf(src.icons),
  }
}

function openersOf(v) {
  if (!Array.isArray(v)) return []
  const out = []
  for (const o of v) {
    if (!o || typeof o !== 'object') continue
    const cmd = str(o.cmd).trim()
    if (!cmd) continue
    out.push({
      label: str(o.label) || cmd.split(/[\\/]/).pop() || cmd,
      cmd,
      args: Array.isArray(o.args) ? o.args.map((a) => String(a)) : [],
      // ★ terminal 必须**存下来**，否则「选了 iTerm」活不过一次重载。
      // 判据不能只靠 cmd 名字：mac 上终端的 cmd 是 `open`（启动 .app 的唯一
      // 正路），`isTerminal('open')` 恒 false，丢掉这个标记就等于把 iTerm /
      // Terminal 重新判成「这个程序不会执行命令」（命令类型打不开的老 bug）。
      ...(o.terminal === true ? { terminal: true } : {}),
    })
  }
  return out
}

/**
 * 规范一条条目；不合法返回 null（调用方决定是丢弃还是报错）。
 *
 * 注意：**不校验路径是否存在** —— 资源导航的常见用法就是把移动硬盘、
 * 还没 clone 的仓库、别的机器上的共享目录先记下来。存在性只在前端显示
 * 一个「找不到」的小标，不阻止保存。
 */
function normalizeItem(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null
  const target = str(raw.target).trim()
  const type = ITEM_TYPES.includes(raw.type) ? raw.type : 'url'
  if (!target && type !== 'text') return null
  return {
    id: str(raw.id).trim() || `it_${index}_${Math.random().toString(36).slice(2, 8)}`,
    type,
    // 文本条目的内容现在可以是一整段富文本（多行 + 图片引用），
    // 直接把 target 当标题会得到「一条占满半张卡片的标题」。
    // 所以文本类型退到「第一行有字的那句」，再截断。
    title: str(raw.title).trim() || (type === 'text' ? titleFromText(target) : '') || target || '未命名',
    target,
    nodeId: raw.nodeId == null ? ROOT : String(raw.nodeId),
    tags: tagsOf(raw.tags),
    note: str(raw.note),
    icon: str(raw.icon),
    openers: openersOf(raw.openers),
    // 用哪个打开：null = 系统默认；数字 = openers 的下标
    openerIndex: Number.isInteger(raw.openerIndex) && raw.openerIndex >= 0 ? raw.openerIndex : null,
    order: Number.isFinite(raw.order) ? raw.order : index,
    pinned: Boolean(raw.pinned),
    createdAt: str(raw.createdAt),
    updatedAt: str(raw.updatedAt),
    openCount: Number.isFinite(raw.openCount) ? raw.openCount : 0,
    lastOpenedAt: str(raw.lastOpenedAt),
  }
}

/**
 * 规范整份状态。**永远返回一份可用的状态**，并把修了什么写进 repaired。
 *
 * 刻意不抛错：读到一份半损坏的 state.json 时，抛错会让整个面板白屏、
 * 用户连导出备份的入口都点不到；修好再说、把说明显示在界面上更安全。
 */
function normalizeState(raw) {
  const repaired = []
  const base = emptyState()
  if (!raw || typeof raw !== 'object') {
    if (raw !== undefined && raw !== null) repaired.push('存档不是对象，已重置为空库')
    return { state: base, repaired }
  }

  if (raw.schemaVersion !== SCHEMA_VERSION) {
    repaired.push(`存档版本 ${raw.schemaVersion ?? '(无)'} 与当前 ${SCHEMA_VERSION} 不同，已按当前结构读取`)
  }

  const { nodes, repaired: nodeFixes } = normalizeNodes(raw.nodes)
  repaired.push(...nodeFixes)
  const nodeIds = new Set(nodes.map((n) => n.id))

  const items = []
  const seenItemIds = new Set()
  const rawItems = Array.isArray(raw.items) ? raw.items : []
  for (const [i, it] of rawItems.entries()) {
    const n = normalizeItem(it, i)
    if (!n) {
      repaired.push(`第 ${i + 1} 个条目没有目标且不是文本，已丢弃`)
      continue
    }
    if (seenItemIds.has(n.id)) {
      const alt = `${n.id}~${i}`
      repaired.push(`条目 id 重复：${n.id}，改成 ${alt}`)
      n.id = alt
    }
    seenItemIds.add(n.id)
    if (n.nodeId !== ROOT && !nodeIds.has(n.nodeId)) {
      repaired.push(`条目「${n.title}」所属分组不存在，已挂到根`)
      n.nodeId = ROOT
    }
    if (n.openerIndex != null && n.openerIndex >= n.openers.length) {
      repaired.push(`条目「${n.title}」指定的打开方式不存在，已改为系统默认`)
      n.openerIndex = null
    }
    items.push(n)
  }

  const s = raw.settings && typeof raw.settings === 'object' ? raw.settings : {}
  const settings = {
    view: s.view === 'list' ? 'list' : 'board',
    sort: s.sort === 'recent' ? 'recent' : 'order',
    theme: ['light', 'dark'].includes(s.theme) ? s.theme : 'auto',
    defaultNodeId: s.defaultNodeId && (s.defaultNodeId === ROOT || nodeIds.has(s.defaultNodeId)) ? s.defaultNodeId : ROOT,
    // 停过的分组被删了就回到「全部资源」，不留一个点不进去的选中态 ——
    // 左栏里没有任何一行是高亮的，用户会以为面板坏了。
    lastNode: lastNodeOf(s.lastNode, nodeIds),
    scroll: scrollOf(s.scroll),
    openPanel: openPanelOf(s.openPanel, nodeIds, seenItemIds),
    // 只认这三个值，别的一律回落到缺省档 rich。写成白名单而不是
    // `s.clipMode || 'rich'`：存档里出现过 'true' / 1 / 'BOTH' 这类脏值时，
    // 后者会把垃圾值原样带下去，于是每条复制都要在「放不放 png」上抛一次异常。
    // 缺省必须和 emptyState 里那一行保持一致，两处写岔了会变成
    // 「新库是 rich、读一次盘就变 both」这种鬼打墙。
    clipMode: ['rich', 'both', 'shot'].includes(s.clipMode) ? s.clipMode : 'rich',
    // 语言：'auto' 跟随 DSH，'zh' / 'en' 是手选的。别的一律回落 auto ——
    // 存过 'zh-CN' / '中文' 这类值（手改存档最常见）时照原样带下去，
    // 客户端就会拿一个认不出来的 lang 去查字典，界面看起来像没翻译完。
    lang: ['auto', 'zh', 'en'].includes(s.lang) ? s.lang : 'auto',
    // 只保留「确实还存在的分组」的折叠状态：分组删了以后残留的 id
    // 会让 collapsed 越积越大，而且下次建同 id 的新分组会莫名是折叠的。
    collapsed: collapsedOf(s.collapsed, nodeIds),
    learned: learnedOf(s.learned),
  }

  return {
    state: {
      schemaVersion: SCHEMA_VERSION,
      nodes,
      items,
      settings,
      updatedAt: str(raw.updatedAt),
    },
    repaired,
  }
}

/** 新增条目：补齐 order / createdAt，nodeId 缺失时挂到给定分组 */
function makeItem(input, { now = new Date().toISOString(), id } = {}) {
  const type = ITEM_TYPES.includes(input.type) ? input.type : 'url'
  const normalized = normalizeItem({
    ...input,
    type,
    id: id || input.id,
    order: Number.isFinite(input.order) ? input.order : undefined,
    createdAt: now,
    updatedAt: now,
  })
  if (!normalized) throw new Error('目标不能为空（文本类型除外）')
  return normalized
}

/** 新增分组 */
function makeNode(input, nodes, { now = new Date().toISOString(), id } = {}) {
  const name = str(input.name).trim()
  if (!name) throw new Error('分组名不能为空')
  const parentId = input.parentId == null ? ROOT : String(input.parentId)
  if (parentId !== ROOT && !nodes.some((n) => n.id === parentId)) {
    throw new Error('父分组不存在')
  }
  return {
    id: id || input.id || `nd_${Math.random().toString(36).slice(2, 10)}`,
    name,
    parentId,
    order: nextOrder(nodes, parentId),
    icon: str(input.icon),
    note: str(input.note),
    createdAt: now,
  }
}

/** 统计信息，界面顶部那行「N 个分组 / M 条资源 / K 个标签」 */
function statsOf(state) {
  const tags = new Set()
  for (const it of state.items) for (const t of it.tags) tags.add(t)
  const byType = {}
  for (const it of state.items) byType[it.type] = (byType[it.type] || 0) + 1
  return {
    nodes: state.nodes.length,
    items: state.items.length,
    tags: tags.size,
    byType,
  }
}

// ─── src/core/openplan.js ────────────────────────────────────────
/**
 * 「用什么打开」的命令拼装 —— 纯函数。
 *
 * 为什么单独一层：这是唯一会真正启动子进程的地方，拼错了就是
 * 拿用户的路径去命令注入。所以这里只**产出计划**（可执行文件 + 参数数组），
 * 不执行；单测把三方平台 × 六种类型 × 默认/指定应用全部枚举断言一遍，
 * 不需要真的打开任何窗口。
 *
 * 安全边界（README 里也写了，别只看代码）：
 *   - 一律 execFile（参数数组），不走 shell，所以路径里的 & | > 不会被解释
 *   - Windows 上「系统默认程序打开」无法避开 cmd /c start（start 是 cmd 内建），
 *     因此对目标做白名单校验：scheme 只接受 http/https/file，禁止控制字符与
 *     cmd 元字符（& | < > ^ " %），并且参数用 execFile 逐项传，不拼字符串
 *   - 目标路径只取自保存的记录 / 用户当次的选择，不接受远端批量传任意路径执行
 */

/**
 * 展开注册表里那种 `%SystemRoot%\...` 形式的程序路径。
 *
 * 为什么拼装计划时**还要再展开一次**（候选那边已经展开过了）：
 * 库里存着用户之前选过的打开程序，那些记录可能是旧版本写进去的、
 * 也可能来自 hand-edit 的 state.json，值是带 %VAR% 的原串。execFile 不展开
 * 环境变量，拿原串 spawn 必 ENOENT —— 表现就是「点了没反应」。
 * 放在这一层是兜底：不管 cmd 从哪来，最后交给 execFile 的必须是真实路径。
 */
function expandProgramPath(cmd) {
  return String(cmd || '')
    .replace(/%SystemRoot%/gi, process.env.SystemRoot || process.env.windir || 'C:\\Windows')
    .replace(/%ProgramFiles\(x86\)%/gi, process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)')
    .replace(/%ProgramFiles%/gi, process.env.ProgramFiles || 'C:\\Program Files')
    .replace(/%windir%/gi, process.env.windir || process.env.SystemRoot || 'C:\\Windows')
}

/** 各种类型在「系统默认」下应该走哪个命令 */
function defaultOpenerFor(platform, type) {  if (platform === 'darwin') {
    // mac 上 .app 是**目录**，`open <路径>` 能开（LaunchServices 认），
    // 但如果目标是要传参数的可执行文件，open 就不合适了。
    // 这里统一用 open：它是 mac 上唯一「按系统关联打开」的入口，
    // app 类型给 open 加 -a 反而要求传应用名而不是路径，更容易出错。
    const base = { file: 'open', args: [] }
    if (type === 'app') base.preferApp = true
    return base
  }
  if (platform === 'win32') {
    if (type === 'url') return { file: 'cmd.exe', args: ['/c', 'start', ''] }
    // rundll32 的 FileProtocolHandler 就是 ShellExecute 的命令行入口：
    // 文件走关联程序、文件夹走资源管理器、网址走默认浏览器，一条命令全覆盖。
    // 比 `cmd /c start` 少一层引号地狱。
    return { file: 'rundll32.exe', args: ['url.dll,FileProtocolHandler'] }
  }
  return { file: 'xdg-open', args: [] }
}

/** URL 白名单校验：只放 http/https/file，别的（javascript:、ms-msdt:、smb:…）一律拒 */
function isSafeUrl(raw) {
  let u
  try {
    u = new URL(String(raw || '').trim())
  } catch {
    return false
  }
  if (!['http:', 'https:', 'file:'].includes(u.protocol)) return false
  // cmd.exe 的元字符 + 控制字符：出现在 URL 里没有正当理由
  if (/[&|<>^"%\u0000-\u001f]/.test(String(raw))) return false
  return true
}

/** 本地路径校验：拒绝控制字符与引号（引号会破坏 cmd 的参数边界） */
function isSafePath(raw) {
  const s = String(raw || '')
  if (!s.trim()) return false
  if (s.includes('\u0000')) return false
  if (/[\u0001-\u001f]/.test(s)) return false
  return true
}

/**
 * 命令文本校验 —— **故意比 isSafePath 宽**：换行是合法的。
 *
 * 真 bug（2026-12-14，用户 m41929 原话「命令类型也要支持换行的多行命令之类哈」）：
 * 原来 cmd 类型直接复用 isSafePath，而它的 `/[\u0001-\u001f]/` 把 `\n`(0x0A) 也挡住了，
 * 于是多行命令一律报「命令里有不可执行的字符」。路径里出现换行确实没有正当理由，
 * 命令里出现换行却是常态。
 *
 * 放行换行是安全的，因为命令文本**不会被拼进任何命令行**：它被写进临时脚本文件，
 * 由 shell 以自己的语法解释（见 host.js 的 cmdScriptLaunch）。
 *
 * 仍然拒的：NUL（截断字符串）以及 `\r` 之外其余控制字符 —— 那些在脚本文件里
 * 也没有任何正当意义，只可能是复制粘贴带进来的脏字符。
 */
function isSafeCommandText(raw) {
  const s = String(raw ?? '')
  if (!s.trim()) return false
  if (s.includes('\u0000')) return false
  // 允许 \t(09) \n(0A) \r(0D)，其余 C0 控制字符与 DEL 一律拒
  if (/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)) return false
  return true
}

/**
 * 认得出来的终端 / shell 程序。
 *
 * 为什么要认它们：文件夹配一个终端当打开程序时，**不能把目录当参数传过去**。
 * `cmd.exe D:\work` 会报「不是内部或外部命令」，`powershell.exe D:\work` 报
 * 「不是可识别的 cmdlet」—— 两者都把目录当成脚本名去执行了。终端要的是
 * 「以这个目录为工作目录启动」，也就是 execFile 的 `cwd`，不是 argv。
 *
 * 判据按 exe 基名，不按完整路径：同一个终端会在很多位置出现（App Paths、
 * WindowsApps、Portable 版）。
 */
const TERMINAL_RE =
  /^(cmd|powershell|pwsh|wt|windowsterminal|bash|sh|zsh|fish|dash|ksh|git-bash|gitbash|conemu64?|conemu|mobaxterm|mintty|alacritty|wezterm-gui|windowsterminal|term|terminal|iterm2?|warp|kitty|hyper|ghostty|tilix|konsole|gnome-terminal|xfce4-terminal|x-terminal-emulator|terminator|st|urxvt)$/i

/** 这个打开程序是不是一个终端 / shell */
function isTerminal(cmd) {
  const base = String(cmd || '')
    .replace(/^"/, '')
    .replace(/^.*[\\/]/, '')
    .replace(/["']/g, '')
    .replace(/\.exe$/i, '')
    .trim()
  if (!base) return false
  return TERMINAL_RE.test(base)
}

/**
 * 「在这个目录开一个终端」的启动参数。
 *
 * 一律配 `cwd` 用，**不传路径参数**（理由见上）。交互参数按各终端的语法：
 *   cmd            /k          执行完不退出
 *   powershell     -NoExit
 *   pwsh           -NoExit
 *   Windows Terminal  -d        它自己认目录参数，且必须显式给
 *   bash / zsh      -i          交互式
 * 认不出来的终端给空数组 —— 给错参数比不给更糟（会直接报错退出）。
 */
function terminalArgs(cmd, dir) {
  const base = String(cmd || '')
    .replace(/^"/, '')
    .replace(/^.*[\\/]/, '')
    .replace(/["']/g, '')
    .replace(/\.exe$/i, '')
    .toLowerCase()
  if (base === 'wt' || base === 'windowsterminal') return dir ? ['-d', dir] : []
  if (base === 'powershell' || base === 'pwsh') return ['-NoExit']
  if (base === 'cmd') return ['/k']
  if (base === 'bash' || base === 'zsh' || base === 'fish' || base === 'sh' || base === 'dash') return ['-i']
  return []
}

/**
 * 命令类型：这个 shell 怎么接一段命令文本。
 *
 * `cmd /c`、`powershell -Command`、`bash -lc` 三种语义不同，混用会静默出错
 * （比如拿 `-c` 喂 powershell，在 Windows 上会被当成 `-Command` 的缩写，
 * 但在某些版本里又会被当成未知参数）。所以显式列出，认不出来的返回 null ——
 * 调用方据此给出「这个程序不吃命令文本」的明确报错，而不是猜。
 *
 * @returns {{args:string[]} | null}  不含命令本身的参数前缀
 */
function shellExecArgs(cmd) {
  const base = shellBaseName(cmd)
  if (!base) return null
  if (base === 'cmd') return { args: ['/c'] }
  if (base === 'powershell' || base === 'pwsh') {
    // -NoProfile 让每次结果一样；不加 -NoExit：命令跑完就该退出
    return { args: ['-NoProfile', '-Command'] }
  }
  if (isPosixShellBase(base)) {
    // -l 让 .bash_profile 里的 PATH 生效（mac 上不加往往找不到 brew 装的命令）
    return { args: base === 'fish' ? ['-c'] : ['-lc'] }
  }
  return null
}

/** 认得的 POSIX shell 家族（含 Git Bash / Cygwin / MSYS2 里的 bash） */
function isPosixShellBase(base) {
  return base === 'bash' || base === 'zsh' || base === 'sh' || base === 'dash' || base === 'fish' || base === 'ksh' || base === 'mintty'
}

/** exe 基名（小写、去引号、去 .exe） */
function shellBaseName(cmd) {
  return String(cmd || '')
    .replace(/^"/, '')
    .replace(/^.*[\\/]/, '')
    .replace(/["']/g, '')
    .replace(/\.exe$/i, '')
    .toLowerCase()
}

/**
 * 这个打开程序属于哪个 shell 家族 —— 决定「多行命令怎么喂」「要不要 verbatim」。
 *
 * 为什么要分类而不是逐个 if：cmd 与 PowerShell/bash 在**两件事**上行为相反，
 * 而这俩恰好是「点了没反应」的两个根因（2026-12-14 真机实测，见下）：
 *
 *   ① 多行：`cmd /c "a\nb"` 只执行 a（b 被整个丢掉，且不报错）；
 *      `powershell -Command` 与 `bash -lc` 都原生认换行。→ 只有 cmd 要归一化。
 *   ② verbatim：cmd 必须开（不开时 Node 把 `"` 转义成 `\"`，cmd 不认，
 *      报「文件名、目录名或卷标语法不正确」）；bash **必须不开** ——
 *      实测开着 verbatim 启动 `D:\Program Files\Git\bin\bash.exe` 时，
 *      file 参数被原样丢给 CreateProcess，bash 把 `Program Files\Git\bin\bash.exe`
 *      当成自己的 $0/脚本名，报 `/usr/bin/bash: Files\Git\bin\bash.exe:
 *      No such file or directory`，命令根本没跑。powershell 两种都行。
 *
 * @returns {'cmd'|'powershell'|'posix'|null}
 */
function shellKind(cmd) {
  const base = shellBaseName(cmd)
  if (!base) return null
  if (base === 'cmd') return 'cmd'
  if (base === 'powershell' || base === 'pwsh') return 'powershell'
  if (isPosixShellBase(base)) return 'posix'
  return null
}

/**
 * 多行命令归一化 —— 按 shell 家族分派。
 *
 * 用户原话（m41929）：「命令类型也要支持换行的多行命令之类哈」。
 *
 * 真机实测矩阵（2026-12-14，本机 cmd / PowerShell 5.1 / Git Bash）：
 *   `cmd /c "echo a\necho b"`   CRLF/LF 都只跑第一行 → **必须归一化**
 *   `cmd /c "echo a && echo b"` 两行都跑 ✓
 *   `powershell -Command "…\n…"` 两行都跑 ✓（原样即可）
 *   `bash -lc "…\n…"`            两行都跑 ✓（原样即可）
 *
 * cmd 用 ` && ` 而不是 ` & `：前者失败即停，错误停在用户能看见的那一行上；
 * 后者失败后继续，往往变成一串连锁报错，反而看不出问题在哪。
 */
function normalizeCommandText(text, kind) {
  const s = String(text ?? '')
  if (kind !== 'cmd') return s
  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lines.length <= 1) return lines.length ? lines[0] : s.trim()
  return lines.join(' && ')
}

/**
 * 这个 shell「执行一段命令、并把窗口留住」的启动参数（窗口留住 = 用户能看见结果）。
 *
 * 为什么不能用 `-c` / `/c` 了事：命令类型里最常见的两条是 `npm run dev`（长时间跑）
 * 和 `ipconfig`（一秒结束）。前者的窗口自己会留着，后者用 `/c` 会在命令结束时
 * 立刻关窗 —— 用户看到的是「闪了一下」，和「打不开」没有任何区别。
 * 所以 cmd 用 `/k`、PowerShell 用 `-NoExit`：命令跑完还停在提示符上。
 *
 * POSIX shell 没有等价的「跑完留窗口」开关（`-i` 不接受命令文本），
 * 所以保持 `-lc` —— 如实不假装：那是 shell 自己的语义，不是我们的遗漏。
 *
 * @returns {{args:string[]} | null}
 */
function shellKeepArgs(cmd) {
  const kind = shellKind(cmd)
  if (kind === 'cmd') return { args: ['/k'] }
  if (kind === 'powershell') return { args: ['-NoProfile', '-NoExit', '-Command'] }
  return shellExecArgs(cmd)
}

/**
 * 平台默认 shell —— 取系统自己声明的那一个，不写死。
 *
 * 为什么不能写死 `/bin/sh`：mac 上默认是 zsh（`$SHELL`），写死 `/bin/sh` 会让
 * 用户 `~/.zshrc` 里的 PATH/alias 全部失效，表现为「命令找不到」。Windows 上
 * 同理：`ComSpec` 是系统告诉我们的「这台机器的 cmd.exe 在哪」。
 */
function defaultShellFor(platform, env = process.env) {
  if (platform === 'win32') {
    const comspec = String(env.ComSpec || env.COMSPEC || '').trim()
    // 必须有绝对路径：裸 `cmd.exe` 在 PATH 被裁过的环境里找不到，
    // 而且测试按「shell 的绝对路径」断言（CI 跑在 Linux 上没有 ComSpec，
    // 曾经因此漏出裸名字、publish 工作流在 test 阶段挂掉）。
    if (comspec && /^[A-Za-z]:[\\/]|^\\\\/.test(comspec)) return comspec
    const root = String(env.SystemRoot || env.windir || 'C:\\Windows').trim()
    return root.replace(/[\\/]+$/, '') + '\\System32\\cmd.exe'
  }
  const sh = String(env.SHELL || '').trim()
  if (sh) return sh
  return platform === 'darwin' ? '/bin/zsh' : '/bin/sh'
}

/**
 * 拼一个打开计划。
 *
 * @param {object} input
 * @param {'win32'|'darwin'|'linux'} input.platform
 * @param {'url'|'file'|'folder'|'app'|'text'|'cmd'} input.type
 * @param {string} input.target         网址 / 路径 / 命令文本
 * @param {object|null} [input.opener]  指定打开方式 {label, cmd, args?}
 * @returns {{ok:true, file:string, args:string[]} | {ok:false, error:string}}
 */
function buildOpenPlan({ platform, type, target, opener = null }) {
  const t = String(target ?? '').trim()
  if (!t) return { ok: false, error: '这一条没有填目标（网址 / 路径）' }

  if (type === 'text') return { ok: false, error: '文本类型的条目不需要打开，点一下就是复制' }
  if (type === 'cmd') return buildCommandPlan({ platform, text: t, opener })

  if (type === 'url') {
    if (!isSafeUrl(t)) return { ok: false, error: '不是可打开的网址（只支持 http / https / file）' }
    if (opener && opener.cmd) {
      return { ok: true, file: expandProgramPath(opener.cmd), args: [...(opener.args || []), t] }
    }
    const d = defaultOpenerFor(platform, 'url')
    return { ok: true, file: d.file, args: [...d.args, t] }
  }

  // file / folder / app —— 都是本地路径
  if (!isSafePath(t)) return { ok: false, error: '路径里有不可用的字符' }

  if (opener && opener.cmd) {
    const cmd = expandProgramPath(opener.cmd)
    // 终端当打开程序：目录走 cwd，不当参数拼。
    //
    // `cmd.exe D:\work` 报「不是内部或外部命令」、`powershell.exe D:\work`
    // 报「不是可识别的 cmdlet」—— 两者都把目录当成脚本文件名。终端要的是
    // 「在这个目录里起来」，那是 execFile 的 cwd，不是 argv。这也是
    // 用户报「用 cmd 打开目录打不开」的根因。
    if (isTerminal(cmd) && type === 'folder') {
      const baseArgs = [...(opener.args || [])]
      const args = baseArgs.length ? baseArgs : terminalArgs(cmd, t)
      // needsConsole: 这一支必须**看得见窗口**，而 detached 的 spawn 拿不到
      // （DETACHED_PROCESS 不分配控制台，Windows 上会得到一个隐藏的）。
      // 由 host.js 的 runPlan 改走 `cmd /c start ""`。见那里的长注释。
      //
      // 只标终端这一支：`file` 类型配终端、以及各类 GUI 程序都不需要窗口，
      // 标上去反而会多闪一个 cmd 黑框。
      return { ok: true, file: cmd, args, cwd: t, needsConsole: true }
    }
    return { ok: true, file: cmd, args: [...(opener.args || []), t] }
  }

  if (type === 'app') {
    // 应用快捷方式：直接跑它自己，不经过「用什么打开」
    //
    // mac：`.app` 是**目录**包，execFile 一个目录必然 EACCES/ENOENT。
    // 正确做法是 `open -a <路径>`（-a 既认名字也认路径）。这是 mac 上
    // 「启动这个 app」唯一可靠的方式，所以这里单独分一支。
    if (platform === 'darwin') {
      return { ok: true, file: 'open', args: ['-a', t] }
    }
    if (platform === 'win32' && !t.toLowerCase().endsWith('.exe')) {
      // 允许非 exe（.lnk / .bat / 应用名），但这几种只能交给系统关联
      const d = defaultOpenerFor(platform, 'app')
      return { ok: true, file: d.file, args: [...d.args, t] }
    }
    if (platform !== 'win32' && platform !== 'darwin') {
      // Linux：.desktop / AppImage 情况太多，交给 xdg-open 更稳
      return { ok: true, file: 'xdg-open', args: [t] }
    }
    return { ok: true, file: t, args: [] }
  }

  const d = defaultOpenerFor(platform, type)
  return { ok: true, file: d.file, args: [...d.args, t] }
}

/**
 * 拼一个「在文件夹中显示」计划：打开资源所在目录，并尽量把它选中。
 *
 * 为什么不做成「打开所在目录」就完事：一个装满文件的目录里，
 * 用户还得自己找刚才点的那一条。Windows 的 explorer 支持 `/select,`
 * 直接选中，macOS 的 `open -R` 也是同一个意思，只有 Linux 没有标准做法，
 * 退化成打开父目录（如实说明，不假装支持）。
 *
 * @param {object} input
 * @param {'win32'|'darwin'|'linux'} input.platform
 * @param {'url'|'file'|'folder'|'app'|'text'|'cmd'} input.type
 * @param {string} input.target
 */
function buildRevealPlan({ platform, type, target }) {
  const t = String(target ?? '').trim()
  if (!t) return { ok: false, error: '这一条没有填目标（网址 / 路径）' }

  if (type === 'url') return { ok: false, error: '网址没有「所在文件夹」' }
  if (type === 'text') return { ok: false, error: '文本片段没有「所在文件夹」' }
  if (type === 'cmd') return { ok: false, error: '命令没有「所在文件夹」' }
  if (type === 'app' && platform === 'win32' && /^[a-z]+:/i.test(t) && !/^file:/i.test(t)) {
    // 形如 shell:AppsFolder\... 或 steam:// 这类应用标识，没有可显示的目录
    return { ok: false, error: '这个应用没有可显示的文件夹' }
  }
  if (!isSafePath(t)) return { ok: false, error: '路径里有不可用的字符' }

  if (platform === 'win32') {
    // explorer 的退出码不可靠（开着窗口时也返回 1），调用方按 detached 处理
    return { ok: true, file: 'explorer.exe', args: ['/select,' + t] }
  }
  if (platform === 'darwin') return { ok: true, file: 'open', args: ['-R', t] }

  const parent = t.replace(/[\\/][^\\/]*$/, '') || '/'
  return { ok: true, file: 'xdg-open', args: [parent] }
}

/**
 * 命令类型的打开计划 —— 本轮重写的核心。
 *
 * ## 一个反直觉的结论：命令文本**不进 argv**，而是写进临时脚本文件
 *
 * 原来这里产出的是 `{file:'cmd.exe', args:['/c', 命令文本]}`。这条路看起来最直，
 * 实际有一串互相纠缠的坑，每一个都表现为「点了没反应」：
 *
 *  1. **引号被吃**。多行命令里只要有引号嵌套（`echo x > "D:\a b\f.txt"`），
 *     参数经过 Node → CreateProcess → cmd 两层转义后已经变形。
 *     探针 `_probe-keep.mjs` 实测：`cmd /c start "" cmd /c bash -c "..."` 两层嵌下来，
 *     文件写出的是**空内容**，命令「成功」了但什么都没做。
 *  2. **换行被丢**。`cmd /c "a\nb"` 只跑 a，b 静默消失（矩阵见 normalizeCommandText）。
 *  3. **中文路径**。这个最隐蔽：`.cmd` 文件是 UTF-8，而中文 Windows 的 cmd
 *     默认按 GBK(936) 读脚本，脚本里字面的中文路径整个坏掉。
 *     探针 `_probe-cmdzh4.mjs` 实测（父控制台先 chcp 936 模拟真机）：
 *     带 `chcp 65001` 的脚本 a.txt="ok"；**不带的那份直接 Command failed**。
 *     → 所以生成的 .cmd 首行必须是 `chcp 65001`，这不是可选项。
 *  4. **跑完就关窗**。`ipconfig` 这类一秒结束的命令用 `/c`，窗口一闪就没了，
 *     和「打不开」没有区别。要用 `/k`（PowerShell 是 `-NoExit`）把提示符留住。
 *  5. **没有可见窗口**。detached 的 spawn 在 Windows 上是 DETACHED_PROCESS，
 *     控制台程序拿到一个**隐藏**控制台：进程活着、命令跑完了，但屏幕上什么都没有。
 *     所以要 needsConsole，让 host.js 走 `cmd /c start` 那一支（见 consoleLaunch）。
 *
 * 把命令写进脚本文件一次解决前三个：文件里爱怎么写怎么写，多行天生成立，
 * 引号不需要经过任何一层转义。剩下两个交给 needsConsole + shellKeepArgs。
 *
 * 探针 `_probe-scriptfile.mjs` 实测三种 shell 的脚本文件路线全部 ok=true，
 * 且多行天然通过：cmd 多行脚本(.cmd, CRLF) / pwsh 多行脚本(.ps1) / bash 多行脚本(.sh)。
 *
 * @param {{platform:string, text:string, opener?:object|null}} input
 * @returns {object} 打开计划
 */
function buildCommandPlan({ platform, text, opener = null }) {
  const t = String(text ?? '')
  if (!isSafeCommandText(t)) return { ok: false, error: '命令里有不可执行的字符' }

  // 指定了 shell 就用它，否则用平台默认。
  //
  // 「为什么要能指定 shell」：用户的机器上可能装了 cmd / PowerShell /
  // Git Bash / MobaXterm，而命令本身是按某个 shell 的语法写的（`set X=1`
  // 只有 cmd 认，`export X=1` 只有 POSIX shell 认）。写死 cmd 会让另一半
  // 命令悄悄跑错。
  let shellFile = ''
  let extraArgs = []
  /** 选中的「终端」（不是 shell 的那种：wt / iTerm / gnome-terminal…） */
  let terminal = null
  if (opener && opener.cmd) {
    const picked = expandProgramPath(opener.cmd)
    // `opener.terminal` 这个显式标记是必需的：mac 上终端条目的 cmd 是 `open`
    // （启动 .app 的唯一正路，见 openers.js 的 macLinuxTerminals），
    // 而 `isTerminal('open')` 恒 false —— 只看名字就会把 iTerm/Terminal
    // 全部判成「不会执行命令」。
    if (shellKind(picked)) {
      shellFile = picked
      extraArgs = [...(opener.args || [])]
    } else if (opener.terminal === true || isTerminal(picked)) {
      // ★ 终端当「用什么跑」：这一支以前是**直接判死**的
      // （报「这个程序不会执行命令（只有 cmd / PowerShell / bash 这类 shell 可以）」），
      // 而用户的候选列表里恰好全是终端 —— wt / iTerm / Terminal / gnome-terminal。
      // 于是「命令类型打不开，不管是指定 powershell 还是 git bash，还是命令行，都不行」
      // 在界面上表现为一整排选项全点不动（用户原话 m41929）。
      //
      // 终端自己不认命令文本，但**它能把一个 shell 拉起来**：`wt cmd.exe /k 脚本`
      // 实测可行（本机 wt 0.2x，探针验过文件被写出）。所以这里记住终端，
      // 由 scriptLaunchFor 组成「终端 → shell → 脚本」三层。
      //
      // shell 用系统默认那个：选终端的人告的是「在哪个窗口里跑」，
      // 不是「用哪种语法」（那件事选的是 shell，不是终端）。
      terminal = {
        label: String(opener.label || ''),
        cmd: picked,
        args: [...(opener.args || [])],
      }
      shellFile = defaultShellFor(platform)
    } else {
      return {
        ok: false,
        error: '这个程序不会执行命令（只有 cmd / PowerShell / bash 这类 shell，或终端可以）',
      }
    }
  } else {
    shellFile = defaultShellFor(platform)
  }

  return {
    ok: true,
    file: shellFile,
    // 终端（可选）：有值时由它负责开窗，再由它拉起 file 跑脚本。
    terminal,
    // 脚本文件的**绝对路径**留给 host.js 填（它负责落盘与清理，见 cmdScriptLaunch）。
    // 这里只声明「这段命令要当一个脚本跑」，以及它的 shell 家族。
    scriptText: t,
    scriptKind: shellKind(shellFile) || (platform === 'win32' ? 'cmd' : 'posix'),
    args: extraArgs,
    // 终端自己就是 GUI，会开自己的窗口；再套 `cmd /c start` 只会多闪一个黑框，
    // 而且 wt 在 `start` 里拿到的参数会被再转义一层（实测会丢 /k）。
    needsConsole: !terminal,
    keepOpen: true,
    // 命令类型**永远不** verbatim：命令文本不进 argv 了，verbatim 只剩害处
    // （实测 bash 开 verbatim 直接起不来，见 shellKind 的注释）。
    verbatim: false,
  }
}

/**
 * 「shell 怎么跑这个脚本文件」—— 命令类型三层结构里的**第二层**。
 *
 * 抽出来的原因：现在有两条路要它 ——
 *   ① 没有终端：直接起 shell（原来就有）
 *   ② 用户选了终端：终端 → **这一层** → 脚本
 * 以前这段参数拼在两个地方各写一遍，改一处漏一处就是「某个终端下多行命令只跑第一行」。
 *
 * @param {'cmd'|'powershell'|'posix'} kind
 * @param {string} shell    shell 可执行文件
 * @param {string[]} pre    opener 自带的参数前缀
 * @param {string} scriptPath
 * @returns {{file:string, args:string[]}}
 */
function shellInvocationFor(kind, shell, pre, scriptPath) {
  const head = [...(pre || [])]
  if (kind === 'cmd') {
    // /k 而不是 /c：命令跑完要停在提示符上（`ipconfig` 用 /c 会一闪就没）
    return { file: shell, args: [...head, '/k', scriptPath] }
  }
  if (kind === 'powershell') {
    return {
      file: shell,
      // -NoExit 与 cmd 的 /k 同一个意思；-ExecutionPolicy Bypass 是必需的 ——
      // 默认策略 Restricted 会直接拒绝运行任何 .ps1
      args: [...head, '-NoProfile', '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
    }
  }
  return { file: shell, args: [...head, '-l', scriptPath] }
}

/**
 * 终端把自己要跑的东西接过去的参数形状 —— 命令类型三层结构里的**第一层**。
 *
 * 各家终端接「一条命令」的开关完全不一样，猜错就是「窗口开了但里面什么都没跑」，
 * 或者「参数被当成路径解析」直接报错退出。所以显式列表，认不出来就返回 null，
 * 由调用方退回「不让选这个终端」，而不是给一个点了报错的选项。
 *
 * 每一条都对着「终端接一个**可执行文件 + 参数数组**」这件事写，不是拼字符串：
 * @returns {string[] | null}  放在 inner.file 之前的参数
 */
function terminalRunArgs(cmd) {
  const base = shellBaseName(cmd)
  if (!base) return null
  // Windows Terminal：`wt <exe> <args...>`，本机实测 `wt cmd.exe /k 脚本` 可行
  if (base === 'wt' || base === 'windowsterminal') return []
  // ConEmu：/cmd 之后是整条命令
  if (base === 'conemu64' || base === 'conemu') return ['/cmd']
  // mintty（Git Bash 的终端前端）：-e 接一条命令
  if (base === 'mintty') return ['-e']
  // GNOME 家族：`--` 之后是命令（ptyxis / kgx / gnome-terminal 都认）
  if (base === 'ptyxis' || base === 'kgx' || base === 'gnome-terminal') return ['--']
  // tilix / terminator：-e
  if (base === 'tilix' || base === 'terminator') return ['-e']
  // xfce4-terminal：-x（旧版叫 -e，-x 在新版仍然认且语义明确）
  if (base === 'xfce4-terminal') return ['-x']
  // konsole / alacritty / kitty / wezterm / xterm 系：-e
  if (
    base === 'konsole' ||
    base === 'alacritty' ||
    base === 'kitty' ||
    base === 'wezterm' ||
    base === 'wezterm-gui' ||
    base === 'xterm' ||
    base === 'urxvt' ||
    base === 'st'
  ) {
    return ['-e']
  }
  return null
}

/**
 * 组装「终端 → shell → 脚本」的最终计划。
 *
 * 平台差异是本质的，不是风格问题：
 *   - **mac**：终端是 .app，起它的唯一正路是 `open -a <App> <文件>`，而 `<文件>`
 *     必须是 `.command` 且带可执行位（materializeCommand 已经这么落盘）。
 *     这时「终端里跑的是哪个 shell」由 .command 的 shebang / 系统默认决定 ——
 *     如实反映，不假装能指定。
 *   - **Windows / Linux**：终端吃「可执行文件 + 参数」，于是 shell 由我们给。
 *
 * @param {{cmd:string, args:string[]}} term
 * @param {{file:string, args:string[]}} inner   shellInvocationFor 的结果
 * @param {string} scriptPath
 * @param {string} platform
 * @returns {{file:string,args:string[],needsConsole?:boolean}}
 */
function terminalLaunchFor(term, inner, scriptPath, platform) {
  if (platform === 'darwin') {
    // term.args 形如 ['-a','iTerm2']（见 openers.js 的 macLinuxTerminals）
    const at = (term.args || []).indexOf('-a')
    const app = at >= 0 ? String(term.args[at + 1] || '') : ''
    if (app) return { file: 'open', args: ['-a', app, scriptPath] }
    // 认不出 app 名（用户手填的怪路径）：退回系统自带终端，至少能跑
    return { file: 'open', args: ['-a', 'Terminal', scriptPath] }
  }
  const runArgs = terminalRunArgs(term.cmd)
  if (runArgs === null) {
    // 走到这里说明这个终端不认「接一条命令」的开关。宁可退回 shell 直跑，
    // 也不要把用户给到一条点了报错的命令上。
    return { ...inner, needsConsole: platform === 'win32' }
  }
  return { file: term.cmd, args: [...(term.args || []), ...runArgs, inner.file, ...inner.args] }
}

/* ---------------- 纯函数：脚本文件 ---------------- */

/** shell 家族 → 生成的临时脚本后缀 */
function scriptExtFor(kind) {
  if (kind === 'cmd') return '.cmd'
  if (kind === 'powershell') return '.ps1'
  return '.sh'
}

/** 认得出来的「双击就该跑起来」的扩展名 —— 只这些才当裸路径处理 */
const EXEC_FILE_EXT = 'bat|cmd|exe|com|ps1|vbs|lnk|msc|jar'

/**
 * 裸路径正则：`X:\...\something.bat` 这种**没加引号**的绝对路径。
 *
 * 为什么必须自己扫一遍而不是靠调用方：见 quoteBarePathLines。
 */
const BARE_PATH_RE = new RegExp(
  String.raw`[A-Za-z]:[\\/][^"<>|^\r\n]*?\.(?:${EXEC_FILE_EXT})(?=[\s"&|<>]|$)`,
  'gi',
)

/**
 * 给 cmd 脚本里**本来没加引号、但含空格**的绝对路径补上引号。
 *
 * ★ 这条是真 bug 的修法（2026-12-14，用户原话 m41929「命令类型的明细,打不开,
 *   不管是指定powershell还是git bash,还是命令行,都不行」）。
 *
 * 根因链：
 *   1. 命令类型的执行方式是「把命令文本原样落成一个 .cmd/.ps1/.sh 脚本，再让
 *      shell 去跑这个脚本」。所以**命令文本里的引号就是全部引号**，我们不再加。
 *   2. 用户那 7 条命令条目的正文恰好是「一个 .bat 的绝对路径」，而它们在
 *      `D:\Program Files\Startup Script\` 底下 —— 路径里带空格。
 *   3. 裸路径粘进 cmd 脚本后，cmd 按空格切词，把 `D:\Program` 当命令名：
 *
 *        cmd.exe : 'D:\Program' is not recognized as an internal or external command
 *
 *      实测（探针 rnv-t1/t2）：同一段脚本裸路径 marker=False，加引号 marker=True。
 *      三条 powershell 家族的 `.bat`（100230/100231/iho-*）全都卡在这一步，
 *      表现正是「点了没反应 / 窗口一闪」。
 *
 * 为什么不「干脆把所有命令都加引号」：那会改掉用户命令的语义
 * （`echo a b` 变成 `"echo a b"` 就整行当命令名去找了）。所以只认
 * **长得像可执行文件的绝对路径**（盘符开头 + 已知可执行后缀），
 * 且**必须含空格**（不含空格的裸路径 cmd 本来就认），已经是引号里的不动，
 * `rem` / `::` 注释行整行跳过。
 *
 * @param {string} text 用户命令原文（可多行）
 * @returns {string} 只做最小改动后的文本
 */
function quoteBarePathLines(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => {
      if (!line || !/[A-Za-z]:[\\/]/.test(line)) return line
      const head = line.trimStart()
      // 注释是给人看的，里面写什么路径都不该被改写
      if (/^@?rem\b/i.test(head) || head.startsWith('::')) return line
      // PowerShell 注释符在 cmd 里不是注释，改成它反而会把注释变成命令，所以不动
      if (/^#/.test(head)) return line
      let out = ''
      let last = 0
      let touched = false
      BARE_PATH_RE.lastIndex = 0
      let m
      while ((m = BARE_PATH_RE.exec(line))) {
        const seg = m[0]
        const start = m.index
        // 没空格：cmd 本来就认，别动（也不制造无谓 diff）
        if (!/\s/.test(seg)) continue
        const before = line.slice(0, start)
        // 已经在引号里（前面引号数为奇数），或者前面紧贴一个引号（"C:\x.bat）
        if ((before.match(/"/g) || []).length % 2 === 1) continue
        if (/"$/.test(before)) continue
        out += line.slice(last, start) + '"' + seg + '"'
        last = start + seg.length
        touched = true
      }
      return touched ? out + line.slice(last) : line
    })
    .join('\n')
}

/**
 * PowerShell 版的「裸路径补引号 + 加 `&`」。
 *
 * 为什么 cmd 那条扫一遍就够、PowerShell 却要单独一支：
 *   · cmd 里 `"D:\Program Files\x.bat"` 直接就是「执行这个文件」，加引号即可；
 *   · PowerShell 里 `"D:\Program Files\x.bat"` 只是一个**字符串表达式**（会把
 *     路径原样打到屏幕上，什么都不跑）。要执行必须写成 `& "D:\..."`。
 *
 * 所以这里替换成 `& "路径"`，而不是只加引号。同样只动「长得像可执行文件的
 * 绝对路径 + 含空格 + 原本没引号」的片段，其余一个字不碰（理由同
 * quoteBarePathLines）。
 *
 * @param {string} text
 * @returns {string}
 */
function fixPowerShellBarePaths(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => {
      if (!line || !/[A-Za-z]:[\\/]/.test(line)) return line
      const head = line.trimStart()
      if (/^#/.test(head) || /^<#/.test(head) || /^@?rem\b/i.test(head) || head.startsWith('::')) return line
      let out = ''
      let last = 0
      let touched = false
      BARE_PATH_RE.lastIndex = 0
      let m
      while ((m = BARE_PATH_RE.exec(line))) {
        const seg = m[0]
        const start = m.index
        if (!/\s/.test(seg)) continue
        const before = line.slice(0, start)
        if ((before.match(/"/g) || []).length % 2 === 1) continue
        if (/"$/.test(before)) continue
        // `&` 已经在了就别再补一个
        const callOp = /(^|[\s;&|(])&\s*$/.test(before)
        out += line.slice(last, start) + (callOp ? '' : '& ') + '"' + seg + '"'
        last = start + seg.length
        touched = true
      }
      return touched ? out + line.slice(last) : line
    })
    .join('\n')
}

/**
 * 给 **POSIX 脚本里的 Windows 绝对路径**加双引号。
 *
 * ★ 第二个真 bug 的修法（2026-12-14，同一条用户反馈里的 Git Bash 那一半：
 *   「不管是指定 powershell 还是 **git bash**，还是命令行，都不行」）。
 *
 * 和 cmd 那条的区别（**不要合并这两个函数**）：
 *   · cmd 只被「含空格」的路径坑到（不含空格时 cmd 本来就认）；
 *   · POSIX shell 被**所有** Windows 路径坑到 —— 反斜杠是它的转义符，
 *     `D:\foo\bar.bat` 里的 `\f`、`\b` 会被吃掉，路径当场变成 `D:foobar.bat`。
 *     所以这里**不看有没有空格**，一律补引号。
 *
 * 真机实测（Git Bash，探针 rnv-gb-quote / rnv-gb-verify）：
 *   - `C:\...\rnv-noSpace\demo.bat`（无空格，裸）      → exit 127，反斜杠全丢
 *   - `'C:\...\demo.bat'`（单引号）                    → exit 127，**单引号救不了**
 *   - `"C:\...\demo.bat"`（双引号）                    → 脚本真跑，marker 写出 ✓
 *   带空格的目录结论相同（`D:\rnv gb posix` 那组），所以引号种类是硬要求：
 *   **必须是双引号**。
 *
 * 只动「长得像可执行文件的 Windows 绝对路径」（盘符 + 已知可执行后缀），
 * 已经在引号里的、注释行整行跳过 —— 理由同 quoteBarePathLines。
 *
 * 在 mac / Linux 上这个函数是空转（那些平台不会有 `C:\` 开头的真实命令），
 * 所以不需要按平台分支。
 *
 * @param {string} text 用户命令原文（可多行）
 * @returns {string}
 */
function quoteWindowsPathsForPosix(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => {
      if (!line || !/[A-Za-z]:[\\/]/.test(line)) return line
      const head = line.trimStart()
      // `#` 注释是给人看的；`<#` 只出现在 PowerShell，出现在 POSIX 脚本里同样按注释跳过
      if (/^#/.test(head) || /^<#/.test(head)) return line
      let out = ''
      let last = 0
      let touched = false
      BARE_PATH_RE.lastIndex = 0
      let m
      while ((m = BARE_PATH_RE.exec(line))) {
        const seg = m[0]
        const start = m.index
        const before = line.slice(0, start)
        // 已在双引号里
        if ((before.match(/"/g) || []).length % 2 === 1) continue
        // 紧贴一个引号（`"D:\x.bat` 的右半边 / `'D:\x.bat`）
        if (/["']$/.test(before)) continue
        out += line.slice(last, start) + '"' + seg + '"'
        last = start + seg.length
        touched = true
      }
      return touched ? out + line.slice(last) : line
    })
    .join('\n')
}

/**
 * 把一段用户命令包装成「可以当脚本文件存盘」的正文 + 编码。
 *
 * 三条硬约束，每条都有探针背书（`_probe-cmdzh4.mjs` / `_probe-scriptfile.mjs`）：
 *
 *  ① **cmd：首行必须 `chcp 65001`**。脚本是 UTF-8，中文 Windows 的 cmd 默认按
 *     GBK(936) 读，不带这一行时**含中文路径的脚本直接失败**（实测 Command failed）；
 *     带上之后同一个脚本 a.txt="ok"。
 *     为什么还要 `@echo off`：不然窗口里先滚出三行回显，用户以为出错了。
 *  ② **cmd：换行必须是 CRLF**。LF-only 的 .cmd 在 cmd 里行为怪（标签跳转直接坏）。
 *  ③ **PowerShell：必须带 BOM**。实测 ps1 无 BOM 时 Windows PowerShell 5.1
 *     按 ANSI 读，中文路径 → 文件 <missing>；带 BOM 就 ok。PowerShell 7 无所谓，
 *     但为兼容 5.1 一律加。
 *
 * POSIX shell 什么都不用加：UTF-8 无 BOM 是它的标准。
 *
 * 第四个参数 keepAlive：POSIX shell 没有 `/k`、`-NoExit` 这种「跑完留窗口」开关
 * （`-i` 不接受命令文本），脚本读到底 shell 就退出，GUI 起的那个窗口随即关掉 ——
 * 用户看到的是「闪一下就没了」，和「打不开」没有区别。修法是在脚本末尾
 * `exec` 一个交互式 shell，让窗口有个活着的进程撑着。
 *
 * 为什么不是「给 shell 加参数」：`bash -l -i 脚本` 里 `-i` 只是标记交互式，
 * 脚本跑完照样退出（真机实测 bashAdded=0，窗口跟着消失）；只有脚本自己
 * exec 到交互 shell，进程才真的留着。
 *
 * @param {string} text 用户写的命令（可多行）
 * @param {'cmd'|'powershell'|'posix'} kind
 * @param {{keepAlive?:boolean}} [opts]
 * @returns {{body:string, bom:boolean, eol:string}}
 */
function wrapScriptText(text, kind, opts = {}) {
  const raw = String(text ?? '')
  if (kind === 'cmd') {
    // 用户可能贴的是 LF（从网页/编辑器复制），也可能是 CRLF。cmd 只认 CRLF，
    // 所以这里统一转一次 —— 混着来时标签/续行会坏，而那种坏法很难看出原因。
    const norm = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    // ★ 每一行都要过一遍「裸路径加引号」，见 quoteBarePathLines 的长注释。
    //   放在这里而不是调用方：所有 cmd 脚本都从这一个出口落盘，漏一处就有一类命令打不开。
    const fixed = quoteBarePathLines(norm).replace(/\n/g, '\r\n')
    return { body: ['@echo off', 'chcp 65001 >nul'].join('\r\n') + '\r\n' + fixed + '\r\n', bom: false, eol: '\r\n' }
  }
  if (kind === 'powershell') {
    const fixed = fixPowerShellBarePaths(raw)
    return { body: fixed + (fixed.endsWith('\n') ? '' : '\n'), bom: true, eol: '\n' }
  }
  // ★ POSIX 分支也要过一遍补引号 —— 漏了它，Git Bash 选项下所有 Windows 路径
  //   （不只是带空格的）都跑不动，见 quoteWindowsPathsForPosix 的真机数据。
  //   所有 POSIX 脚本都从这一个出口落盘，所以放在这里而不是调用方。
  const posixFixed = quoteWindowsPathsForPosix(raw)
  const tail = opts && opts.keepAlive ? posixKeepAliveTail() : ''
  return { body: posixFixed + (posixFixed.endsWith('\n') ? '' : '\n') + tail, bom: false, eol: '\n' }
}

/**
 * POSIX 脚本末尾那段「别关窗」的收尾。
 *
 * `${RNV_LAUNCH_PROG:-${SHELL:-sh}}` 的三层兜底各管一件事：
 *   - Windows 上（Git Bash / Cygwin / MSYS2）走 `cmd /c start "" "<bash>" <脚本>`，
 *     consoleLaunch 会把 shell 自己的路径塞进 RNV_LAUNCH_PROG —— 用它重启最准，
 *     因为 PATH 里未必有 bash（绿色版 Git 就没进 PATH）。
 *   - mac / Linux 的 Terminal 不经过 consoleLaunch，没有那个变量，退到 `$SHELL`
 *     （系统声明的登录 shell）。
 *   - 极端裁切环境连 $SHELL 都没有，最后写 `sh`（POSIX 保证存在）。
 *
 * `exec` 而不是直接调用：替换掉当前进程，窗口里只剩一个交互 shell，
 * 不留上一层的残留。
 *
 * `RNV_NO_KEEPALIVE` 逃生阀：e2e 测试要的是「命令跑完就退、拿得到退出码」，
 * 交互 shell 一挂就永远等不到回调。设了这个变量就跳过收尾那一步。
 */
function posixKeepAliveTail() {
  return [
    '',
    '# rnv:keep-alive —— 命令跑完停在这个窗口里。GUI 起的 shell 没有父控制台，',
    '# 脚本读完就退出、窗口随即关掉，用户只看到一闪（和「打不开」没区别）。',
    'if [ -z "$RNV_NO_KEEPALIVE" ]; then exec "${RNV_LAUNCH_PROG:-${SHELL:-sh}}" -i; fi',
    '',
  ].join('\n')
}
function planToCommand(plan) {
  if (!plan || !plan.ok) return ''
  const q = (s) => (/[\s"]/.test(s) ? '"' + String(s).replace(/"/g, '\\"') + '"' : String(s))
  // 命令类型：真正的执行是「写脚本文件再交给 shell」（见 buildCommandPlan），
  // 但界面上「复制命令」要的是**贴到终端里能跑**的那一行，所以这里按 shell 的
  // 执行前缀拼回去，而不是暴露临时脚本路径（那个文件跑完就删了）。
  if (plan.scriptText) {
    const kind = plan.scriptKind
    const exec = kind === 'cmd' ? ['/c'] : shellExecArgs(plan.file)?.args || []
    // 多行在 cmd 里无法直接贴（`cmd /c "a\nb"` 只跑第一行），按同一个归一化规则收成一行
    const text = kind === 'cmd' ? normalizeCommandText(plan.scriptText, 'cmd') : plan.scriptText
    return [plan.file, ...(plan.args || []), ...exec].map(q).join(' ') + ' ' + q(text)
  }
  const head = [plan.file, ...plan.args].map(q).join(' ')
  // cwd 不是命令行的一部分，但「复制命令」是给人拿去粘到终端里的 ——
  // 少了它，粘出来的命令会在**当前**目录跑，和这里点的不是一回事。
  if (plan.cwd) {
    const cd = /^win/i.test(plan.file) || /^[A-Za-z]:[\\/]/.test(plan.cwd) ? 'cd /d ' : 'cd '
    return cd + q(plan.cwd) + ' && ' + head
  }
  return head
}

// ─── src/core/ids.js ─────────────────────────────────────────────
/**
 * 唯一 id。
 *
 * 为什么要自己发 id：条目要在两台机器之间导出/导入，导入时不能靠
 * 「现有最大 id + 1」那种自增 —— 两份库合并会撞号。时间戳 + 随机 + 进程内
 * 计数器三段拼起来，同一毫秒内也不会撞。
 */
let counter = 0

function newId(prefix = 'i', random = Math.random, now = Date.now) {
  counter = (counter + 1) % 0xffff
  const rand = Math.floor(random() * 0x1000000).toString(36).padStart(5, '0')
  const time = now().toString(36)
  return `${prefix}_${time}${rand}${counter.toString(36)}`
}

// ─── src/core/transfer.js ────────────────────────────────────────
/**
 * 导入 / 导出 —— 纯函数，不碰 fs、不碰 ctx。
 *
 * 三件事要在这一层说清楚：
 *
 * 1) **导出可以只导一部分**。选中一个分组就带上它的整棵子树；
 *    选中散落在各处的条目，它们的父分组没被选中时变成「游离条目」，
 *    导入时统一挂到你选的那个分组下。这样「从大库里挑几条搬到另一个库」
 *    才是有意义的操作。
 *
 * 2) **导入不许粗暴覆盖**。同一条资源（同类型 + 同目标，复用查重的归一化）
 *    已经存在时，由导入者逐条决定：跳过 / 覆盖 / 改名新增。
 *    默认一律「跳过」—— 猜错方向会毁数据，而少导一条只是麻烦。
 *
 * 3) **分组按「同名合并」处理**（可选，默认开）。导入两次同一份备份
 *    不该得到两套一模一样的分组，那是资源管理器里「复制文件夹」的行为。
 *    条目则相反：同名条目在库里是允许的（不同分组里各放一份很正常）。
 */

const EXPORT_KIND = 'resource-nav-export'
const BOOKMARK_KIND = 'resource-nav-bookmarks'

const arr = (v) => (Array.isArray(v) ? v : [])
const s = (v) => (v == null ? '' : String(v))

/** 决策：跳过 / 覆盖 / 改名新增 */
const DECISIONS = ['skip', 'overwrite', 'rename']

/**
 * 改名新增时用的标题：`项目笔记` → `项目笔记 (2)` → `项目笔记 (3)`
 *
 * 和 Windows 资源管理器一致：第一次撞名给 (2)，不是 (1) ——
 * 看到 `(1)` 的人会以为还有一份原始的没显示出来。
 */
function uniqueTitle(taken, want) {
  const used = new Set(arr(taken).map((t) => s(t).trim()))
  const base = s(want).trim() || '未命名'
  if (!used.has(base)) return base
  for (let i = 2; i < 1000; i += 1) {
    const cand = `${base} (${i})`
    if (!used.has(cand)) return cand
  }
  return `${base} (${Date.now()})`
}

/**
 * 从整份 state 里抽出要导出的部分。
 *
 * @param {any} state
 * @param {{ nodeIds?: string[]|null, itemIds?: string[]|null }} [opt]
 *   nodeIds / itemIds 都是 null 表示「全都要」（全量备份走这条）。
 * @returns {{ doc: any, counts: { nodes: number, items: number, loose: number } }}
 */
function buildExportDoc(state, opt = {}) {
  const nodes = arr(state && state.nodes)
  const items = arr(state && state.items)
  const full = opt.nodeIds == null && opt.itemIds == null

  const selNodes = opt.nodeIds == null ? null : new Set(arr(opt.nodeIds).map(String))
  const selItems = opt.itemIds == null ? null : new Set(arr(opt.itemIds).map(String))

  // 选中分组 = 选中它的整棵子树。用户点一个父分组的意思显然是「这底下全要」，
  // 否则得一个个把子分组也勾上，那这功能就没人用了。
  const picked = new Set()
  if (full) {
    for (const n of nodes) picked.add(n.id)
  } else if (selNodes) {
    const kids = new Map()
    for (const n of nodes) {
      const p = n.parentId == null ? ROOT : n.parentId
      if (!kids.has(p)) kids.set(p, [])
      kids.get(p).push(n)
    }
    const known = new Set(nodes.map((n) => n.id))
    const walk = (id, guard) => {
      if (!known.has(id) || picked.has(id) || guard > 5000) return
      picked.add(id)
      for (const k of kids.get(id) || []) walk(k.id, guard + 1)
    }
    for (const id of selNodes) walk(id, 0)
  }

  const outNodes = nodes
    .filter((n) => picked.has(n.id))
    .map((n) => {
      const p = n.parentId == null ? ROOT : n.parentId
      return {
        ...n,
        // 父亲没被选中 → 这条就是本次导出森林的根，导入时挂到目标分组下
        parentId: picked.has(p) ? p : ROOT,
      }
    })

  const outItems = []
  let loose = 0
  for (const it of items) {
    const owner = it.nodeId == null ? ROOT : it.nodeId
    const byNode = picked.has(owner)
    const bySelf = selItems ? selItems.has(it.id) : false
    if (!full && !byNode && !bySelf) continue
    // 分组没选中 → 这条在文档里没有归属，导入时直接挂目标分组
    const nodeId = byNode ? owner : ROOT
    if (nodeId === ROOT && owner !== ROOT) loose += 1
    outItems.push({ ...it, nodeId })
  }

  const doc = {
    kind: EXPORT_KIND,
    schemaVersion: state && state.schemaVersion,
    app: 'dsh-resource-nav',
    exportedAt: new Date().toISOString(),
    // all = 全量备份；partial = 挑着导的
    scope: full ? 'all' : 'partial',
    nodes: outNodes,
    items: outItems,
  }
  return { doc, counts: { nodes: outNodes.length, items: outItems.length, loose } }
}

/** 把一份「导入文档」规范化成认得的形状（导出文件、书签转换结果都走这里） */
function normalizeDoc(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const nodes = arr(src.nodes).filter((n) => n && typeof n === 'object' && s(n.name).trim())
  const items = arr(src.items).filter((it) => it && typeof it === 'object' && s(it.target).trim())
  return {
    kind: s(src.kind) || EXPORT_KIND,
    scope: s(src.scope) || 'partial',
    exportedAt: s(src.exportedAt),
    nodes: nodes.map((n) => ({
      id: s(n.id),
      name: s(n.name).trim(),
      parentId: n.parentId == null || n.parentId === '' ? ROOT : s(n.parentId),
      order: Number.isFinite(n.order) ? n.order : 0,
      icon: s(n.icon),
      note: s(n.note),
    })),
    items: items.map((it) => ({
      id: s(it.id),
      type: s(it.type) || 'url',
      title: s(it.title).trim(),
      target: s(it.target).trim(),
      nodeId: it.nodeId == null || it.nodeId === '' ? ROOT : s(it.nodeId),
      tags: arr(it.tags).map((t) => s(t).trim()).filter(Boolean),
      note: s(it.note),
      icon: s(it.icon),
      pinned: Boolean(it.pinned),
      openers: arr(it.openers),
      openerIndex: Number.isInteger(it.openerIndex) ? it.openerIndex : null,
    })),
  }
}

/**
 * 算出「导入会发生什么」，但一个字都不写。
 *
 * 预览和真正执行走的是同一个函数 —— 预览里看到的和最后落盘的必须是一回事，
 * 不然这个预览就是在骗人。
 */
function planImport(target, rawDoc, opt = {}) {
  const doc = normalizeDoc(rawDoc)
  const tNodes = arr(target && target.nodes)
  const tItems = arr(target && target.items)
  const parentId = opt.parentId == null || opt.parentId === '' ? ROOT : s(opt.parentId)
  const mergeNodes = opt.mergeNodes !== false

  const tNodeIds = new Set(tNodes.map((n) => n.id))
  const docNodeIds = new Set(doc.nodes.map((n) => n.id))

  // 分组：先按文档顺序建出「父子解析表」，再把每条挂到真正的落脚点上
  const byDocId = new Map()
  for (const n of doc.nodes) if (n.id) byDocId.set(n.id, n)

  // 同名合并用：某个父分组下已有的 name → id
  const nameIndex = new Map()
  const nameKey = (pid, name) => `${pid == null ? 'ROOT' : pid}\u0000${s(name).trim().toLowerCase()}`
  for (const n of tNodes) nameIndex.set(nameKey(n.parentId == null ? ROOT : n.parentId, n.name), n.id)

  // 文档里可能引用了不存在的父分组（手改过的文件），那就当森林根处理
  const parentOf = (n) => {
    const p = n.parentId == null ? ROOT : n.parentId
    return docNodeIds.has(p) ? p : ROOT
  }

  // 拓扑序：父先于子。文档若是坏的成了环，环上的节点降级成森林根，不卡死。
  const ordered = []
  const state = new Map()
  const visit = (n, depth) => {
    const mark = state.get(n.id) || 0
    if (mark === 2 || depth > 200) return
    if (mark === 1) return // 环：跳过这条边
    state.set(n.id, 1)
    const p = parentOf(n)
    if (p !== ROOT) {
      const pn = byDocId.get(p)
      if (pn) visit(pn, depth + 1)
    }
    state.set(n.id, 2)
    ordered.push(n)
  }
  for (const n of doc.nodes) visit(n, 0)

  const planNodes = []
  const resolved = new Map() // docNodeId → 目标库里的真实 id
  for (const n of ordered) {
    const p = parentOf(n)
    const attachTo = p === ROOT ? parentId : (resolved.get(p) ?? parentId)
    let mergedId = null
    if (mergeNodes) {
      const hit = nameIndex.get(nameKey(attachTo, n.name))
      if (hit) mergedId = hit
    }
    const resolvedId = mergedId || newId('nd')
    resolved.set(n.id, resolvedId)
    if (mergedId) {
      planNodes.push({ docId: n.id, name: n.name, resolvedId, attachTo, merged: true })
    } else {
      planNodes.push({ docId: n.id, name: n.name, resolvedId, attachTo, merged: false, icon: n.icon, note: n.note })
      // 新建的也要进索引，否则同一个文档里两个同名分组会各自新建一份
      nameIndex.set(nameKey(attachTo, n.name), resolvedId)
    }
  }

  // 条目：按「同类型 + 同目标」查重（和入库查重同一套归一化，不然两边判断会打架）
  const planItems = []
  const plannedKeys = new Map() // dupKey → 计划里已经放进去的那条
  for (const it of doc.items) {
    const owner = it.nodeId == null ? ROOT : it.nodeId
    const attachTo = docNodeIds.has(owner) ? (resolved.get(owner) ?? parentId) : parentId
    const key = dupKeyOf(it.type, it.target)
    const hit = tItems.find((x) => dupKeyOf(x.type, x.target) === key) || null
    const plannedHit = plannedKeys.get(key) || null
    const conflict = hit
      ? { kind: 'dup', withId: hit.id, withTitle: hit.title, withNodeId: hit.nodeId == null ? ROOT : hit.nodeId, withType: hit.type }
      : plannedHit
        ? { kind: 'dup-inside', withId: plannedHit.docId, withTitle: plannedHit.title, withNodeId: attachTo, withType: it.type }
        : null
    if (!conflict) plannedKeys.set(key, it)
    planItems.push({
      docId: it.id,
      title: it.title || it.target,
      type: it.type,
      target: it.target,
      attachTo,
      tags: it.tags,
      conflict,
    })
  }

  const conflicts = planItems.filter((x) => x.conflict).length
  return {
    kind: doc.kind,
    scope: doc.scope,
    exportedAt: doc.exportedAt,
    parentId,
    mergeNodes,
    nodes: planNodes,
    items: planItems,
    counts: {
      nodes: planNodes.length,
      mergedNodes: planNodes.filter((n) => n.merged).length,
      items: planItems.length,
      conflicts,
    },
  }
}

/**
 * 真正执行。返回新的整份 state 与「做了什么」的清单。
 *
 * 决策按 docId 索引（不是按计划里的临时 id）—— 预览发一次、执行再算一次，
 * 两次随机出来的 id 必然不同，只有文档里的 id 是两端都认得的。
 */
function applyImport(target, rawDoc, opt = {}) {
  const plan = planImport(target, rawDoc, opt)
  const decisions = opt.decisions && typeof opt.decisions === 'object' ? opt.decisions : {}
  const now = new Date().toISOString()

  const nodes = [...arr(target && target.nodes)]
  const items = [...arr(target && target.items)]

  const nodesById = new Map(nodes.map((n) => [n.id, n]))
  const nextNodeOrder = (parentId) => {
    let max = -1
    for (const n of nodes) {
      if ((n.parentId == null ? ROOT : n.parentId) === parentId && Number.isFinite(n.order) && n.order > max) max = n.order
    }
    return max + 1
  }
  const nextItemOrder = (nodeId) => {
    let max = -1
    for (const it of items) {
      if ((it.nodeId == null ? ROOT : it.nodeId) === nodeId && Number.isFinite(it.order) && it.order > max) max = it.order
    }
    return max + 1
  }

  const applied = { nodes: 0, mergedNodes: 0, items: 0, skipped: 0, overwritten: 0, renamed: 0 }

  for (const n of plan.nodes) {
    if (n.merged) {
      // 同名合并：一个字段都不改。用户只是想「文件都在」，
      // 顺手覆盖掉目标库里那个分组的图标/备注不是他要的。
      applied.mergedNodes += 1
      continue
    }
    nodes.push({
      id: n.resolvedId,
      name: n.name,
      parentId: n.attachTo,
      order: nextNodeOrder(n.attachTo),
      icon: s(n.icon),
      note: s(n.note),
      createdAt: now,
      updatedAt: now,
    })
    applied.nodes += 1
  }

  for (const it of plan.items) {
    let decision = decisions[it.docId]
    if (it.conflict && DECISIONS.indexOf(decision) < 0) decision = 'skip'
    // 没撞车的条目默认全收，但用户可以主动跳过其中几条 —— 导入前挑一下是正常的，
    // 一份浏览器书签几百条，谁都不想把整个收藏夹一次性灌进左栏。
    if (!it.conflict) decision = decision === 'skip' ? 'skip' : 'add'

    if (decision === 'skip') {
      applied.skipped += 1
      continue
    }

    if (decision === 'overwrite') {
      const idx = items.findIndex((x) => x.id === it.conflict.withId)
      if (idx < 0) {
        // 预览之后那条被别人删了 —— 退回新增，别让用户白导一次
        decision = 'rename'
      } else {
        items[idx] = {
          ...items[idx],
          type: it.type,
          title: it.title,
          target: it.target,
          tags: it.tags,
          note: s(it.note),
          updatedAt: now,
        }
        applied.overwritten += 1
        continue
      }
    }

    // rename / add：都是一条新记录，区别只在标题要不要避重
    const sameGroup = items.filter((x) => (x.nodeId == null ? ROOT : x.nodeId) === it.attachTo).map((x) => x.title)
    const title = decision === 'rename' ? uniqueTitle(sameGroup, it.title) : (it.title || it.target)
    items.push({
      id: newId('it'),
      type: it.type,
      title,
      target: it.target,
      nodeId: it.attachTo,
      order: nextItemOrder(it.attachTo),
      tags: it.tags,
      note: s(it.note),
      icon: '',
      pinned: false,
      openers: [],
      openerIndex: null,
      createdAt: now,
      updatedAt: now,
      openCount: 0,
      lastOpenedAt: '',
    })
    if (decision === 'rename') applied.renamed += 1
    else applied.items += 1
  }

  void nodesById
  return {
    state: {
      ...(target && typeof target === 'object' ? target : {}),
      nodes,
      items,
      updatedAt: now,
    },
    plan,
    applied,
  }
}

// ─── src/core/bookmarks.js ───────────────────────────────────────
/**
 * 浏览器书签（Netscape Bookmark File）解析 —— 纯函数。
 *
 * 为什么不用 DOM 解析：这一层要能在 node 里跑测试、也要能被打进 host 侧单文件
 * 产物（没有 document）。书签文件的格式极其古老且稳定：
 *
 *   <DT><H3>文件夹名</H3>
 *   <DL><p>
 *       <DT><A HREF="https://...">标题</A>
 *       <DT><H3>子文件夹</H3>
 *       <DL><p> ... </DL><p>
 *   </DL><p>
 *
 * 所以用「扫标签 + 维护一个文件夹栈」的写法就够了，比上解析器省事也更抗脏数据
 * （真实文件里有大量没闭合的标签，浏览器自己也容忍）。
 *
 * 关键取舍：
 *   - 只认 http/https/file/ftp 就够了吗？不够 —— 还有人存 `javascript:`、
 *     `chrome://`、`place:` 这类。这些导进来点一下必然失败，所以**只收 http(s)/file**，
 *     其余计数后丢弃，并在结果里说明，而不是默默塞进库里让用户以为导入成功了。
 *   - 文件夹层级原样保留。Chrome 的「书签栏」「其他书签」是两个根目录，
 *     保留它们反而有助于用户认出「这是我浏览器里的结构」。
 */

const ENTITY = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
}

function decodeEntities(input) {
  return String(input == null ? '' : input).replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (m) => ENTITY[m] || m)
}

/** 只保留真的能打开的协议；其余返回 false（javascript:、chrome://、place: 都不行） */
function isImportableUrl(url) {
  const v = String(url || '').trim()
  if (!v) return false
  if (!/^[a-z][a-z0-9+.-]*:/i.test(v)) return false
  return /^(https?|file|ftp):/i.test(v)
}

/**
 * @param {string} html 书签文件全文
 * @returns {{
 *   folders: Array<{path: string[], name: string, parentPath: string[]}>,
 *   bookmarks: Array<{title: string, url: string, folderPath: string[], addDate?: string}>,
 *   skipped: number,
 *   total: number,
 * }}
 */
function parseBookmarksHtml(html) {
  const text = String(html == null ? '' : html)
  const folders = []
  const bookmarks = []
  let skipped = 0
  let total = 0

  // 文件夹栈：每一层是 { name, path }
  const stack = []
  const pathOf = () => stack.map((f) => f.name)

  const recordFolder = (name) => {
    const trimmed = String(name || '').trim() || '未命名文件夹'
    const parentPath = pathOf()
    stack.push({ name: trimmed })
    folders.push({ name: trimmed, path: pathOf(), parentPath })
  }

  // 用一个正则一次扫过所有「开标签」，按出现顺序处理：
  // H3 开始一个新文件夹（但真正生效是在随后的 DL 里），DL 表示进一层，/DL 表示出一层。
  const tagRe = /<(\/?)(h3|dl|a)\b([^>]*)>/gi
  let pendingFolder = null
  let m
  while ((m = tagRe.exec(text)) !== null) {
    const closing = m[1] === '/'
    const tag = m[2].toLowerCase()
    const attrs = m[3] || ''

    if (tag === 'h3') {
      if (closing) continue
      // H3 的内容要到 </H3> 才知道，先记下位置
      const end = text.toLowerCase().indexOf('</h3>', tagRe.lastIndex)
      const inner = end > 0 ? text.slice(tagRe.lastIndex, end) : ''
      pendingFolder = decodeEntities(inner.replace(/<[^>]*>/g, '')).trim() || '未命名文件夹'
      if (end > 0) tagRe.lastIndex = end + 5
      continue
    }

    if (tag === 'dl') {
      if (closing) {
        if (stack.length) stack.pop()
        continue
      }
      // <DL> 紧跟在 <H3> 后面才有意义；否则是个匿名的容器，不建文件夹
      if (pendingFolder) {
        recordFolder(pendingFolder)
        pendingFolder = null
      }
      continue
    }

    if (tag === 'a') {
      if (closing) continue
      const hrefMatch = /href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
      const rawHref = hrefMatch ? (hrefMatch[2] ?? hrefMatch[3] ?? hrefMatch[4] ?? '') : ''
      const end = text.toLowerCase().indexOf('</a>', tagRe.lastIndex)
      const inner = end > 0 ? text.slice(tagRe.lastIndex, end) : ''
      const title = decodeEntities(inner.replace(/<[^>]*>/g, '')).trim()
      if (end > 0) tagRe.lastIndex = end + 3
      const addMatch = /add_date\s*=\s*"(\d+)"/i.exec(attrs)
      total += 1
      const url = decodeEntities(rawHref).trim()
      if (!isImportableUrl(url)) {
        skipped += 1
        continue
      }
      bookmarks.push({
        title: title || url,
        url,
        folderPath: pathOf(),
        addDate: addMatch ? Number(addMatch[1]) : null,
      })
    }
  }

  return { folders, bookmarks, skipped, total }
}

/**
 * 把解析结果转成一份「导入文档」（和导出文件同构），这样导入走同一条路：
 * 预览、逐条决策、同名分组合并，全都免费复用。
 *
 * @param {ReturnType<typeof parseBookmarksHtml>} parsed
 * @param {{ prefix?: string, keepRootFolders?: boolean }} [opt]
 */
function bookmarksToDoc(parsed, opt = {}) {
  const prefix = String(opt.prefix || '').trim()
  const keepRoot = opt.keepRootFolders !== false
  // 顶层可以套一层「Chrome 书签」这样的容器，方便日后整个删掉
  const root = prefix ? { id: null, name: prefix } : null

  const nodes = []
  const items = []
  const idOfPath = new Map() // '书签栏\u0000常用' → nodeId
  const orderAt = new Map() // 父 key → 下一个 order

  const nextOrder = (parentId) => {
    const k = parentId == null ? 'ROOT' : parentId
    const o = orderAt.get(k) || 0
    orderAt.set(k, o + 1)
    return o
  }

  const makeFolder = (name, parentId) => {
    const id = `bmn_${nodes.length}`
    nodes.push({ id, name, parentId, order: nextOrder(parentId), icon: '', note: '' })
    return id
  }

  let prefixId = null
  if (root) prefixId = makeFolder(root.name, null)

  const rootNodeId = () => prefixId

  /**
   * 按路径段逐层建（或复用）。返回最深那一层分组的 id。
   * 复用是必须的：书签文件里同一层文件夹会在每条书签前重复出现，
   * 不复用就会建出几十个同名「常用」。
   */
  const ensurePath = (segments) => {
    let parentId = rootNodeId()
    let key = ''
    for (const seg of segments) {
      key = key ? `${key}\u0000${seg}` : seg
      const k = `${parentId == null ? 'ROOT' : parentId}\u0000${seg}`
      if (idOfPath.has(k)) {
        parentId = idOfPath.get(k)
        continue
      }
      parentId = makeFolder(seg, parentId)
      idOfPath.set(k, parentId)
      void key
    }
    return parentId
  }

  // 文件夹存在但一条书签都没有时也要建出来（空文件夹也是有意义的组织）
  for (const f of parsed.folders) {
    const path = keepRoot ? f.path : f.path.slice(1)
    if (!path.length) continue
    ensurePath(path)
  }

  for (const b of parsed.bookmarks) {
    const path = keepRoot ? b.folderPath : b.folderPath.slice(1)
    const nodeId = path.length ? ensurePath(path) : rootNodeId()
    items.push({
      id: `bmi_${items.length}`,
      type: 'url',
      title: b.title,
      target: b.url,
      nodeId,
      tags: [],
      note: '',
      icon: '',
      pinned: false,
      openers: [],
      openerIndex: null,
    })
  }

  return {
    kind: 'resource-nav-bookmarks',
    scope: 'partial',
    exportedAt: new Date().toISOString(),
    prefix,
    nodes,
    items,
  }
}

/**
 * 把几份「同构的」书签文档拼成一份。
 *
 * 为什么要它：一次点好几个浏览器 profile 导进来时，每份文档里的 id 都是从
 * `bmn_0` / `bmi_0` 开始编的 —— 直接把 nodes/items 数组接起来，第二份的分组
 * 全成了「父分组不存在」，items 全掉到根上（normalizeState 会默默收拾，不报错，
 * 但层级没了）。所以每份文档的 id 先加自己的前缀再拼。
 *
 * 分组树天生是「父在子前」的平铺数组，不需要拓扑排序；只有 parentId 与
 * items 的 nodeId 需要跟着改号。
 */
function mergeDocs(docs) {
  const nodes = []
  const items = []
  const listed = Array.isArray(docs) ? docs : []
  for (let d = 0; d < listed.length; d += 1) {
    const doc = listed[d] || {}
    const tag = `d${d}_`
    const map = new Map()
    for (const n of Array.isArray(doc.nodes) ? doc.nodes : []) {
      const id = `${tag}${n.id}`
      map.set(String(n.id), id)
      nodes.push({
        ...n,
        id,
        parentId: n.parentId == null ? null : map.has(String(n.parentId)) ? map.get(String(n.parentId)) : null,
      })
    }
    for (const it of Array.isArray(doc.items) ? doc.items : []) {
      items.push({
        ...it,
        id: `${tag}${it.id}`,
        nodeId: it.nodeId == null ? null : map.has(String(it.nodeId)) ? map.get(String(it.nodeId)) : null,
      })
    }
  }
  const first = listed.find((x) => x && typeof x === 'object') || {}
  return {
    ...first,
    scope: listed.length > 1 ? 'partial' : first.scope || 'partial',
    nodes,
    items,
  }
}

// ─── src/core/browsers.js ────────────────────────────────────────
/**
 * 浏览器书签的两条路：
 *
 *   A. 直读浏览器自己的 `Bookmarks` 文件（Chrome / Edge / Brave 都是明文 JSON）
 *   B. 导出成 Netscape Bookmark HTML，交给浏览器自己的「导入书签」去读
 *
 * 为什么直读值得单独做一块：走 HTML 那条路，用户得先「回浏览器里找到导出菜单 →
 * 选个位置存文件 → 再切回面板 → 再选一次文件」，一个日常动作被拆成三次跨窗口。
 * 直读把它压成「点一下、选哪个 profile」。实测本机 Chrome Default 就有 404 条网址，
 * 这种体量下「每次同步都去导一遍 HTML」是不会有人做的。
 *
 * 一条硬规矩：**只读，绝不写回 `Bookmarks`**。
 * 那文件里带 `checksum` 字段，浏览器运行时还会整份重写它。替它维护内部格式，
 * 等于往别人的数据库里写私有字段，一次算错就是书签全没。所以「导回浏览器」
 * 永远走 HTML —— 让浏览器自己的导入功能去写它自己的文件。
 *
 * 另一条：**不猜路径**。只在 Windows / macOS / Linux 各自的已知 User Data 位置找，
 * 找不到就老实说「这台机器上没找到」，而不是全盘搜 —— 搜出来的 profile 目录
 * 可能是旧备份、可能是别的软件冒充的，导入进去全是重复。
 */

/**
 * 各家浏览器的 User Data 根目录（相对用户主目录）。
 *
 * 同一家可能装了好几份（Chrome 稳定版 / Beta / Canary 是三个完全独立的 profile 集合），
 * 所以每个浏览器给的是一组目录，逐个找。
 *
 * 只列 Chromium 系的：它们的书签是同一套明文 JSON，一份解析器全吃。
 * Firefox 用的是 `places.sqlite`（要读 SQLite），不吃这套 —— 它仍然走 HTML 导入。
 */
const BROWSER_SOURCES = [
  {
    id: 'chrome',
    label: 'Google Chrome',
    dirs: {
      win32: [
        'AppData/Local/Google/Chrome/User Data',
        'AppData/Local/Google/Chrome Beta/User Data',
        'AppData/Local/Google/Chrome SxS/User Data',
      ],
      darwin: ['Library/Application Support/Google/Chrome'],
      linux: ['.config/google-chrome', '.config/google-chrome-beta'],
    },
  },
  {
    id: 'edge',
    label: 'Microsoft Edge',
    dirs: {
      win32: ['AppData/Local/Microsoft/Edge/User Data'],
      darwin: ['Library/Application Support/Microsoft Edge'],
      linux: ['.config/microsoft-edge'],
    },
  },
  {
    id: 'brave',
    label: 'Brave',
    dirs: {
      win32: ['AppData/Local/BraveSoftware/Brave-Browser/User Data'],
      darwin: ['Library/Application Support/BraveSoftware/Brave-Browser'],
      linux: ['.config/BraveSoftware/Brave-Browser'],
    },
  },
  {
    id: 'vivaldi',
    label: 'Vivaldi',
    dirs: {
      win32: ['AppData/Local/Vivaldi/User Data'],
      darwin: ['Library/Application Support/Vivaldi'],
      linux: ['.config/vivaldi'],
    },
  },
  {
    id: 'chromium',
    label: 'Chromium',
    dirs: {
      win32: ['AppData/Local/Chromium/User Data'],
      darwin: ['Library/Application Support/Chromium'],
      linux: ['.config/chromium'],
    },
  },
]

/** 这台机器上「理论上该在哪里找」——把相对目录按平台拼成绝对路径 */
function sourceDirs(source, platform, home) {
  const p = String(platform || '')
  const key = p === 'win32' || p === 'darwin' || p === 'linux' ? p : 'linux'
  const list = (source && source.dirs && source.dirs[key]) || []
  return list.map((rel) => joinPath(home, rel))
}

function joinPath(a, b) {
  const left = String(a == null ? '' : a).replace(/[\\/]+$/, '')
  const right = String(b == null ? '' : b)
  if (!left) return right
  return left + (left.indexOf('\\') >= 0 ? '\\' : '/') + right
}

/** 去掉 BOM 再 JSON.parse —— Chrome 的 Bookmarks 偶尔带 BOM，直接 parse 会炸 */
function parseBookmarksJsonText(text) {
  const raw = String(text == null ? '' : text).replace(/^\uFEFF/, '')
  if (!raw.trim()) return { ok: false, error: 'empty' }
  try {
    const j = JSON.parse(raw)
    if (!j || typeof j !== 'object' || !j.roots || typeof j.roots !== 'object') {
      return { ok: false, error: 'shape' }
    }
    return { ok: true, json: j }
  } catch (e) {
    return { ok: false, error: 'json' }
  }
}

/**
 * 把 Chrome 系的书签 JSON 转成和 `parseBookmarksHtml` 一模一样的形状。
 *
 * 之所以要同构：`bookmarksToDoc` 已经在用了，两条入口（HTML / 直读）
 * 共用同一套「转成导入文档 → 预览 → 逐条决定冲突」的路，功能不用写两遍。
 *
 * @returns {{ folders: Array<{path: string[], name: string, parentPath: string[]}>,
 *             bookmarks: Array<{title: string, url: string, folderPath: string[], addDate?: string}>,
 *             roots: Array<{key: string, name: string, urls: number, folders: number}>,
 *             skipped: number, total: number }}
 */
function bookmarksJsonToTree(json) {
  const folders = []
  const bookmarks = []
  const roots = []
  let skipped = 0
  let total = 0

  const src = json && typeof json === 'object' ? json : {}
  const rootMap = src.roots && typeof src.roots === 'object' ? src.roots : {}

  // 先数一遍 root 的规模：一个是给界面显示「书签栏 404 条 / 其他书签 空」，
  // 另一个是决定空 root 要不要建分组 —— 用户看到左栏凭空多出一个空「移动设备书签」
  // 会以为是插件乱建东西。
  const measure = (node) => {
    let urls = 0
    let dirs = 0
    const walk = (n, depth) => {
      if (!n || typeof n !== 'object' || depth > 200) return
      if (n.type === 'url') {
        urls += 1
        return
      }
      if (depth > 0) dirs += 1
      for (const c of Array.isArray(n.children) ? n.children : []) walk(c, depth + 1)
    }
    walk(node, 0)
    return { urls, dirs }
  }

  for (const key of Object.keys(rootMap)) {
    const node = rootMap[key]
    if (!node || typeof node !== 'object') continue
    const size = measure(node)
    const name = String(node.name == null ? '' : node.name).trim() || key
    roots.push({ key, name, urls: size.urls, folders: size.dirs })
    // 空 root 不建（见上），但留在 roots 里让界面能说「这里本来就是空的」
    if (size.urls === 0 && size.dirs === 0) continue

    const walk = (n, path, depth) => {
      if (!n || typeof n !== 'object' || depth > 200) return
      const rawName = String(n.name == null ? '' : n.name)
      if (n.type === 'url') {
        total += 1
        const url = String(n.url == null ? '' : n.url).trim()
        if (!isImportableUrl(url)) {
          skipped += 1
          return
        }
        bookmarks.push({
          title: rawName.trim() || url,
          url,
          folderPath: path.slice(),
          // date_added 在 Chrome 里是「自 1601 年起的微秒数」，字符串形式有 1.3e16，
          // 超过 Number 的安全整数范围（9.0e15），转成数字会静默丢精度。
          // 本插件不消费这个值，原样保留字符串，将来要用也不用重新解析。
          addDate: n.date_added ? String(n.date_added) : null,
        })
        return
      }
      const segs = rawName.trim() ? path.concat(rawName.trim()) : path
      if (rawName.trim()) {
        folders.push({ name: rawName.trim(), path: segs.slice(), parentPath: path.slice() })
      }
      for (const c of Array.isArray(n.children) ? n.children : []) walk(c, segs, depth + 1)
    }

    walk(node, [], 0)
  }

  return { folders, bookmarks, roots, skipped, total }
}

/* ---------------------------------------------------------------- 导出 HTML */

const ESC = [
  [/&/g, '&amp;'],
  [/</g, '&lt;'],
  [/>/g, '&gt;'],
  [/"/g, '&quot;'],
]

/** HTML 转义。`&` 必须第一个换，否则会把后面换出来的 `&amp;` 再换一次 */
function escHtml(text) {
  let out = String(text == null ? '' : text)
  for (const [re, to] of ESC) out = out.replace(re, to)
  return out
}

const byOrderThen = (a, b) => {
  const ao = Number.isFinite(a.order) ? a.order : 0
  const bo = Number.isFinite(b.order) ? b.order : 0
  if (ao !== bo) return ao - bo
  const ac = String(a.createdAt || '')
  const bc = String(b.createdAt || '')
  if (ac !== bc) return ac < bc ? -1 : 1
  return String(a.id || '') < String(b.id || '') ? -1 : 1
}

/**
 * 导出成 Netscape Bookmark HTML —— 这是浏览器「导入书签」吃的格式，
 * 二十多年没变过，Chrome / Edge / Brave / Firefox 全都认。
 *
 * 是有损的，而且损失要说清：
 *   · 只有 url 条目进得去。file / folder / app / text / cmd 这些类型浏览器装不下。
 *   · 标签、备注、图标、打开程序、使用次数、置顶 —— 全都不进。
 *   · 层级保留。所以「导出去给浏览器用」丢的主要是「你亲手整理的那些附加信息」，
 *     这正是这个插件最值钱的部分，也正因如此它只能当「逃生出口」，不能当备份。
 *
 * @param {{nodes: any[], items: any[]}} state
 * @param {{nodeIds?: string[]|null, rootName?: string}} [opt]
 * @returns {{ html: string, counts: { folders: number, bookmarks: number, skipped: number } }}
 */
function buildBookmarksHtml(state, opt = {}) {
  const nodes = Array.isArray(state && state.nodes) ? state.nodes : []
  const items = Array.isArray(state && state.items) ? state.items : []
  // 处理语言：这两个字会**写进用户导出的文件**（`<H1>书签</H1>` 与开头注释），
  // 拿中文塞进一个英文用户要交给英文浏览器读的文件里，看着像乱码。
  // 走 opt.lang 而不是去读存档：导出这一路手里只有 state，多传一个可选参数最省事。
  const tr = makeT(opt && opt.lang === 'en' ? 'en' : 'zh')
  const fallbackRoot = tr('书签')
  const rootName = String((opt && opt.rootName) || fallbackRoot).trim() || fallbackRoot

  // 勾了分组就只出那一块，和 buildExportDoc 一个口径：**自动带上整棵子树**。
  // 勾父分组的意思是「这底下全要」；只导它自己那一层，用户会以为子分组丢了。
  const picked = Array.isArray(opt && opt.nodeIds) ? opt.nodeIds.map(String) : null
  let allow = null // null = 不筛选
  if (picked) {
    allow = new Set(picked)
    const kids = new Map()
    for (const n of nodes) {
      const p = n.parentId == null ? 'ROOT' : String(n.parentId)
      if (!kids.has(p)) kids.set(p, [])
      kids.get(p).push(String(n.id))
    }
    const stack = picked.slice()
    let guard = 0
    while (stack.length && guard < 20000) {
      guard += 1
      const id = stack.pop()
      for (const c of kids.get(id) || []) {
        if (allow.has(c)) continue
        allow.add(c)
        stack.push(c)
      }
    }
  }

  // 只导「看得见的 url」：target 为空的条目浏览器会当成坏链接跳过，
  // 与其让它到那边才消失，不如在这里就计数说明。
  let skipped = 0
  const urlItems = []
  for (const it of items) {
    if (!it || it.type !== 'url') {
      skipped += 1
      continue
    }
    if (!isImportableUrl(String(it.target || ''))) {
      skipped += 1
      continue
    }
    // 勾了分组时，不属于那块（含子树）的条目一条都不进
    if (allow && !(it.nodeId != null && allow.has(String(it.nodeId)))) continue
    urlItems.push(it)
  }

  const kidsOf = new Map() // parentKey → node[]
  const itemsOf = new Map() // parentKey → item[]
  for (const n of nodes) {
    if (allow && !allow.has(String(n.id))) continue
    // 父分组没被勾中时自己升到最外层（和导出 JSON 的 parentId 归 ROOT 同一个理由：
    // 留在树中间会挂着一条永远走不到的路）
    const raw = n.parentId == null ? 'ROOT' : String(n.parentId)
    const p = allow && !allow.has(raw) ? 'ROOT' : raw
    if (!kidsOf.has(p)) kidsOf.set(p, [])
    kidsOf.get(p).push(n)
  }
  for (const it of urlItems) {
    const p = it.nodeId == null ? 'ROOT' : String(it.nodeId)
    if (!itemsOf.has(p)) itemsOf.set(p, [])
    itemsOf.get(p).push(it)
  }
  for (const list of kidsOf.values()) list.sort(byOrderThen)
  for (const list of itemsOf.values()) list.sort(byOrderThen)

  const lines = [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<!-- ' + tr('由 dsh-resource-nav 导出。这个格式浏览器认，但不是备份：标签/备注/打开程序都不在里面') + ' -->',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>' + escHtml(rootName) + '</TITLE>',
    '<H1>' + escHtml(rootName) + '</H1>',
    '<DL><p>',
  ]

  let folderCount = 0
  const seen = new Set()
  const emit = (parentKey, indent, depth) => {
    if (depth > 200) return
    // 文件夹和条目在浏览器里是混排的，各自有 order。这里也按 order 混着输出，
    // 否则导出去再导回来会发现组内顺序跟原来不一样。
    const mixed = []
    for (const n of kidsOf.get(parentKey) || []) mixed.push({ kind: 'n', at: n })
    for (const it of itemsOf.get(parentKey) || []) {
      // 目录不在这一层（勾选范围过滤掉了父分组）时，条目挂上来这里也不该漏
      mixed.push({ kind: 'i', at: it })
    }
    mixed.sort((a, b) => byOrderThen(a.at, b.at))

    for (const m of mixed) {
      if (m.kind === 'n') {
        const n = m.at
        if (seen.has(String(n.id))) continue
        seen.add(String(n.id))
        folderCount += 1
        lines.push(indent + '<DT><H3>' + escHtml(n.name) + '</H3>')
        lines.push(indent + '<DL><p>')
        emit(String(n.id), indent + '    ', depth + 1)
        lines.push(indent + '</DL><p>')
      } else {
        const it = m.at
        lines.push(
          indent +
            '<DT><A HREF="' +
            escHtml(it.target) +
            '">' +
            escHtml(String(it.title || '').trim() || String(it.target)) +
            '</A>',
        )
      }
    }
  }

  emit('ROOT', '    ', 0)
  lines.push('</DL><p>', '')

  return {
    html: lines.join('\n'),
    counts: { folders: folderCount, bookmarks: urlItems.length, skipped },
  }
}

// ─── src/host/spawn-env.js ───────────────────────────────────────
/**
 * 子进程只该看见它需要的东西（STANDARD §3.6.4）。
 *
 * 规范原文：Forward only the minimal credential env needed for the selected
 * backend.
 *
 * 这个插件会起五种外部程序：
 *   - 资源管理器的「打开」：用户自己挑的程序（`src/host.js` 的 runPlan）
 *   - 选文件/选目录对话框：`powershell.exe` / `osascript`（`src/host/picker.js`）
 *   - 读注册表：`reg`（`src/host/openers.js`）
 *   - 列 .app：`ls`（同文件，mac）
 *
 * 五种都只是「跑一个本地程序」，一个都不需要 DSH 的模型 API key / 云厂商
 * token / 代理口令。但 `execFile` / `execFileSync` 不传 `env` 时会继承
 * **整个** `process.env`。
 *
 * 为什么这是真问题：进程环境能被 `ps e`、崩溃转储、以及子进程里任何一段
 * 代码读出来。用户的 Chrome / 记事本未必去看，但「用不上」和「看不见」
 * 是两件事 —— 这层边界不该由被打开的那个程序来决定。
 *
 * 为什么用白名单不用黑名单：黑名单永远列不全（各家命名习惯不同，新增一个
 * 就漏一个）。白名单漏了某个变量，症状是「程序打不开 / 对话框不弹」——
 * 看得见、好补；黑名单漏了，症状是「悄悄多给了一份凭据」——看不见。
 */

/**
 * 原样透传的系统/定位类变量。
 *
 * 比「只跑 git」那种场景要宽一些：这里会打开用户的任意程序，
 * 少了 `APPDATA` / `LOCALAPPDATA` / `USERPROFILE` 这类变量，有些程序会
 * 找不到自己的配置目录、表现成「闪一下就退」—— 那种 bug 极难归因到
 * 「我们把环境裁得太狠了」。
 */
const KEEP = [
  // 跨平台通用
  'PATH', 'PATHEXT', 'HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ',
  // Windows 必需：没有 SystemRoot 时很多子进程起不来
  'SystemRoot', 'SystemDrive', 'windir', 'COMSPEC', 'TEMP', 'TMP',
  'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH',
  'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'COMMONPROGRAMFILES',
  'PUBLIC', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS',
  // unix / mac 常见（osascript 要用 USER 找对当前登录会话）
  'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
  'DISPLAY',
  // 注意 `SSH_AUTH_SOCK` 故意不在白名单里：它本身就是一个凭据面
  // （拿着它能以用户身份连所有已知主机），而被打开的程序不需要它。
  // 它同时也说明 `NEVER` 是有效兜底 —— 名字里带 AUTH 的即使写进白名单也过不去。
  // 代理：用户配在环境里就是给网络用的，不是凭据本身
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
]

/** 即使名字在白名单里也要挡掉的（白名单写错一条不至于泄凭据）。 */
const NEVER = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CRED|AUTH|COOKIE|SESSION)/i

/**
 * 第二类必须挡掉的变量：它们不改「凭据」，改的是**可执行文件怎么理解自己**。
 *
 * 真实事故（2026-12-09，用户报「目录选定 VS Code 打开，好像打不开」）：
 * 点下去报 `Cannot find module 'D:\workspace-exercise\deepseek'` ——
 * VS Code 把目录当成 JS 入口文件去 `require` 了。
 *
 * 根因：DSH 自己是 Electron 宿主，`process.env` 里带着 `ELECTRON_RUN_AS_NODE=1`
 * （它靠这个用自带的 Node 跑脚本）。这个变量会被**每一个** Electron 程序读取：
 * 谁看见它，谁就把自己降级成纯 Node 运行时 —— 于是 VS Code / Slack / Discord /
 * Notion / Teams 这些 Electron 应用全部「打开就报错」或「打开个空白窗口」。
 *
 * 它不是凭据，`NEVER` 挡不住（名字里没有 KEY/TOKEN 之类），所以单独一条。
 * 用前缀而不是枚举：Electron 自己新增变量时不必跟着改。
 */
const HOST_ONLY = /^ELECTRON_/i

/**
 * 给「用户自己的程序」用的环境变量。
 *
 * 和 `minimalChildEnv()` 是**两件不同的事**，不要合并：
 *
 *   minimalChildEnv()  —— 给我们自己的辅助进程（powershell 对话框、reg、ls）。
 *                         它们只做一件固定的事，白名单足够，给得越少越好。
 *
 *   userProgramEnv()   —— 给用户点开的东西。用户点开的可能是 `nacos.bat`，
 *                         而这个 bat 第一行就是
 *                         `if not exist "%JAVA_HOME%\bin\java.exe" ... EXIT /B 1`。
 *                         它的运行前提**就是这台机器的环境**，不是我们能穷举的。
 *
 * 真实案例（2026-12-02）：nacos / redis / admin 三个 .bat 全都点不动，
 * 双击却能跑。查下来是白名单里没有 `JAVA_HOME` —— 子进程里 `%JAVA_HOME%`
 * 展开成空，`startup.cmd` 第一行检查直接 `EXIT /B 1`，**静默退出**，
 * 界面上表现成「点了没反应」。
 *
 * 那安全边界怎么办：§3.6.4 要挡的是**凭据**（模型 key / 云 token / 代理口令），
 * 不是「所有变量」。所以这里改成「全量透传、按名字挡凭据」：
 * 白名单漏一个就坏一次功能（而且是静默坏），黑名单漏一个才泄一次凭据 ——
 * 而凭据类的名字是可枚举的：`NEVER` 那几类就覆盖了绝大多数。
 *
 * 为什么不能干脆把父进程的 process.env 原样丢过去：那连 DSH 自己的 API key
 * 一起给出去。用户点开的是「他们的程序」，不该顺带看见「我们的凭据」。
 *
 * @param {Record<string, string|undefined>} [base] 默认 process.env
 * @returns {Record<string, string>}
 */
function userProgramEnv(base) {
  const src = base && typeof base === 'object' ? base : process.env
  const out = {}
  for (const name of Object.keys(src)) {
    if (NEVER.test(name)) continue
    if (isHostOnlyEnv(name)) continue
    const v = src[name]
    if (typeof v === 'string' && v !== '') out[name] = v
  }
  return out
}

/**
 * 构造给本地子进程用的环境变量对象。
 *
 * @param {Record<string, string|undefined>} [base] 默认 process.env
 * @returns {Record<string, string>}
 */
function minimalChildEnv(base) {
  const src = base && typeof base === 'object' ? base : process.env
  const out = {}
  for (const name of KEEP) {
    if (NEVER.test(name)) continue
    if (isHostOnlyEnv(name)) continue
    const v = src[name]
    if (typeof v === 'string' && v !== '') out[name] = v
  }
  return out
}

/**
 * 找出一个环境对象里「像凭据」的变量名。只用于测试与诊断输出，
 * 不要用它做放行判断（那是白名单的活）。
 *
 * @param {Record<string, string|undefined>} env
 * @returns {string[]}
 */
function credentialKeysIn(env) {
  const src = env && typeof env === 'object' ? env : {}
  return Object.keys(src).filter((k) => NEVER.test(k)).sort()
}

/**
 * 这个变量名是不是「只属于宿主、不该传给孩子」的（比如 `ELECTRON_*`）。
 *
 * 单独导出来是给测试用的：`runPlan` 那条 `if (plan.verbatim)` 与
 * `HOST_ONLY` 这两行**很难通过行为测到**（一条要真起子进程、一条要
 * 父进程里刚好有 ELECTRON_RUN_AS_NODE），变异检查实测这两处都会存活。
 * 把判断抽成纯函数，测试就能直接钉住它，而不用去伪造整个宿主环境。
 *
 * @param {string} name
 * @returns {boolean}
 */
function isHostOnlyEnv(name) {
  return HOST_ONLY.test(String(name || ''))
}

// ─── src/host/openers.js ─────────────────────────────────────────
/**
 * 「还能用哪些程序打开」——候选列表。
 *
 * 分两半，故意的：
 *   1) 纯解析函数（parseRegQuery / pickExeFromCommand / rankCandidates）——
 *      单测直接喂字符串，不 spawn 任何进程，毫秒级
 *   2) 真正去问系统的部分（queryRegistry / listKnownApps）——带着缓存和超时，
 *      失败就返回空数组，绝不让「找不到候选程序」把整个面板拖挂
 *
 * Windows 上的信息来源：
 *   HKCR\.pdf  →  (默认) = ProgID  →  HKCR\<ProgID>\shell\open\command
 *   加 HKLM/HKCU 下 App Paths 里登记过的 exe（浏览器、编辑器这些主力都在里面）
 */

// 问注册表 / 列 .app 目录只是读本机信息，不需要 DSH 的任何凭据
// （STANDARD §3.6.4）。execFileSync 不传 env 时会继承整个 process.env。

// 「这个程序能不能接一段命令文本」必须和「怎么拼参数」是同一份判断，
// 否则会出现「列表里能选、选了跑不起来」。shellExecArgs 是那份判断，
// 所以候选过滤直接用它的返回值（见 shellCandidates）。
/* ---------------- 纯解析 ---------------- */

/**
 * 解析 `reg query` 的输出。
 * 形如：
 *   HKEY_CLASSES_ROOT\.pdf
 *       (Default)    REG_SZ    KWPS.PDF.9
 * 返回 [{key, values: [{name, type, value}]}]
 */
function parseRegQuery(text) {
  const out = []
  let cur = null
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue
    if (/^HKEY_/i.test(line.trim())) {
      cur = { key: line.trim(), values: [] }
      out.push(cur)
      continue
    }
    if (!cur) continue
    const m = line.trim().match(/^(.*?)\s{2,}(REG_[A-Z_]+)\s{2,}([\s\S]*)$/)
    if (!m) continue
    cur.values.push({ name: m[1].trim(), type: m[2], value: m[3] })
  }
  return out
}

/**
 * 从 reg query 的结果里取默认值。
 *
 * 坑（本机实测踩到过）：默认值的名字是**本地化**的。中文 Windows 输出的是
 * `(默认)`，而 `reg.exe` 用系统 ANSI 代码页（GBK）写 stdout，Node 按 utf8 解出来
 * 就是 `(Ĭ��)` —— 认字面量 `(Default)` 会一个都匹配不到，表现为「候选程序列表
 * 永远是空的」，而且不报任何错。
 *
 * 所以判据只能看结构：名字被一对圆括号包起来就是默认值。括号是 ASCII，
 * 乱码只发生在括号里面那几个汉字上，不影响判断；真正的值（ProgID、exe 路径）
 * 都是 ASCII，不受编码影响。
 */
function defaultValueOf(parsed) {
  for (const block of parsed || []) {
    for (const v of block.values || []) {
      const name = String(v.name || '').trim()
      if (name === '' || (name.startsWith('(') && name.endsWith(')'))) return v.value
    }
  }
  return ''
}

/**
 * 从打开命令里拆出 exe 与参数。
 * `"C:\Program Files\WPS\office6\wps.exe" /wps "%1"` → cmd=…\wps.exe, args=[]
 * 参数里的 %1 / %L / %* 是占位符，拆掉——目标路径由我们自己的 execFile 追加。
 */
function pickExeFromCommand(raw) {
  const s = String(raw || '').trim()
  if (!s) return null
  let cmd = ''
  let rest = ''
  if (s.startsWith('"')) {
    const end = s.indexOf('"', 1)
    if (end === -1) return null
    cmd = s.slice(1, end)
    rest = s.slice(end + 1)
  } else {
    // 没引号：第一个空格之前算 exe（路径不可能是相对的，丢掉也不影响）
    const sp = s.indexOf(' ')
    if (sp === -1) {
      cmd = s
      rest = ''
    } else {
      cmd = s.slice(0, sp)
      rest = s.slice(sp + 1)
    }
  }
  cmd = cmd.trim()
  if (!cmd) return null
  const args = rest
    .split(/\s+/)
    .map((a) => a.trim())
    .filter(Boolean)
    .filter((a) => !/^%[*1Ll]$/.test(a) && !/^"%[*1Ll]"$/.test(a))
  return { cmd, args }
}

/**
 * 常见程序的显示名。
 *
 * 为什么要这张表：注册表里的标签要么是 ProgID（`KWPS.PDF.9`、`exefile` 这种
 * 给人看的价值是零），要么是 exe 名（`360se6`、`msedge`）。界面上要的是
 *「用 Chrome 打开」而不是「用 chrome.exe 打开」。
 */
const PRETTY = {
  chrome: 'Chrome',
  msedge: 'Edge',
  firefox: 'Firefox',
  brave: 'Brave',
  opera: 'Opera',
  vivaldi: 'Vivaldi',
  '360se6': '360 安全浏览器',
  '360se': '360 安全浏览器',
  '360chrome': '360 极速浏览器',
  qqbrowser: 'QQ 浏览器',
  code: 'VS Code',
  devenv: 'Visual Studio',
  idea64: 'IDEA',
  pycharm64: 'PyCharm',
  webstorm64: 'WebStorm',
  sublime_text: 'Sublime Text',
  notepad: '记事本',
  notepadpp: 'Notepad++',
  wps: 'WPS',
  winword: 'Word',
  excel: 'Excel',
  powerpnt: 'PowerPoint',
  acrobat: 'Acrobat',
  acrord32: 'Acrobat Reader',
  explorer: '资源管理器',
  wt: 'Windows Terminal',
  windowsterminal: 'Windows Terminal',
  pwsh: 'PowerShell 7',
  powershell: 'Windows PowerShell',
  cmd: '命令提示符',
  mspaint: '画图',
  snippingtool: '截图工具',
  cloudmusic: '网易云音乐',
  '360zip': '360 压缩',
  vlc: 'VLC',
  xshell: 'Xshell',
  xftp: 'Xftp',
  evernote: '印象笔记',
  evernoteclipper: '印象笔记剪藏',
  'idle3.13': 'Python IDLE',
  wmplayer: 'Windows Media Player',
  gitbash: 'Git Bash',
  qq: 'QQ',
  wechat: '微信',
  weixin: '微信',
  dingtalk: '钉钉',
  dingtalklauncher: '钉钉',
  telegram: 'Telegram',
  discord: 'Discord',
  obs64: 'OBS Studio',
}

// App Paths 里混着一堆「注册了但不是给人用的」东西：shell 扩展、许可管理、
// 系统组件、安装器残留。把它们的 key 直接列进应用清单，用户只会困惑
// 「licensemanagershellext 是什么？我为什么要收藏它？」。
// 判据只能按名字，因为这些 exe 的路径分布没有规律。
// 有些噪音名带点号后缀（`ShellMCPServers.Packaging`、`IDLE3.13`），
// 所以末尾要允许 `(\.段)*`，只用 `$` 锚点会漏掉它们。
//
// store / winget / wsl / xboxpcapp* / windowspackagemanagerserver 这一批是
// Windows 自带的服务端组件（包管理器后端、Xbox 服务），点开既不弹界面也没有反馈，
// 出现在「我的应用」里只会让人点一次然后困惑。
const APP_NOISE =
  /^(licensemanagershellext|shellmcpservers?|wab|wabmig|usmsso|enscript|xactivator|xagent|qclaw|tabtip|gethelp|iediagcmd|iediag|iexplore|ima\.cop|idle\d|smartscreen|mshta|rundll32|cmd|conhost|wt|dllhost|store|winget|wsl|xboxpcapp\w*|windowspackagemanagerserver|pip\d*|pythonw\d*|mar\d*)(\.[a-z0-9.]+)?$/i

/** 这个名字像不像一个「用户会想收藏」的应用 */
function isLikelyApp(nameOrCmd) {
  const base = String(nameOrCmd || '')
    .replace(/^"/, '')
    .replace(/^.*[\\/]/, '')
    .replace(/["']/g, '')
    .replace(/\.exe$/i, '')
  if (!base) return false
  if (APP_NOISE.test(base)) return false
  // 纯十六进制/纯数字的是 COM 组件名，不是应用
  if (/^[0-9a-f]{8,}$/i.test(base)) return false
  return true
}

/** 从 exe 路径推一个能给人看的名字 */
/**
 * 取文件名（纯字符串，不分平台）。
 *
 * 为什么不能用 `path.basename`：它按**宿主**平台的规则切。
 *   - 在 Windows 上 `path.basename('C:\\zzz.exe')` → `zzz.exe` ✅
 *   - 在 Linux/macOS 上同一个调用 → `C:\\zzz.exe`（反斜杠不是分隔符）
 * 而「学过的程序」里存的 cmd 可能是任意形式的路径，测试也会喂 Windows 形式。
 * 一旦标签取自 `path.basename`，同一份数据在不同宿主上会显示不同的名字 ——
 * 表现为 CI（ubuntu）上 `C:\zzz.exe` 原样当成了名字。
 * 所以这里两种斜杠都当分隔符，和 prettyLabel 里的 `[\\/]` 保持同一套规则。
 */
function baseNameLoose(p) {
  const s = String(p == null ? '' : p)
    .replace(/^"+/, '')
    .replace(/["']/g, '')
  const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'))
  return i >= 0 ? s.slice(i + 1) : s
}

function prettyLabel(cmd, fallback) {
  const base = String(cmd || '')
    .replace(/^"/, '')
    .replace(/^.*[\\/]/, '')
    .replace(/["']/g, '')
    .replace(/\.exe$/i, '')
    .toLowerCase()
  if (PRETTY[base]) return PRETTY[base]
  if (base) return base.charAt(0).toUpperCase() + base.slice(1)
  return fallback || '程序'
}

/** 只留「像个可执行文件」的项，并按类型排个序 */
function rankCandidates(list, type, limit = 40) {
  const seen = new Set()
  const out = []
  for (const c of list || []) {
    if (!c || !c.cmd) continue
    // 去重键要**展开环境变量、去掉引号、统一大小写**再比：
    // 注册表里同一个 PowerShell 会有两种写法，一种是
    // `C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe`，
    // 另一种是 `%SystemRoot%\system32\...\PowerShell.exe`。按字面量比会让它
    // 在清单里出现两遍（用户看到两条同名项，不知道有什么区别）。
    //
    // 真 bug（2026-12-14，改 mac 终端候选时炸出来的）：键里**必须带上 args**。
    // mac 上启动 .app 的正路是 `open -a <App名>`，九种终端的 cmd 全是 `open` ——
    // 只按 cmd 去重会把「终端 / iTerm / iTerm2 / Warp / …」全合并成一条，
    // 用户看到候选列表里只剩一个「终端（系统自带）」。带上 args 后它们各自成立。
    // 反过来说，同一个程序的不同参数写法本来就该算两条（`wt -d` 与 `wt` 不同）。
    const key = normalizeCmdKey(c.cmd) + '\u0000' + normalizeArgsKey(c.args)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push({
      label: c.label || prettyLabel(c.cmd),
      // 展开 %SystemRoot% 这类变量再交出去 —— execFile 不认 %VAR%，
      // 原样返回等于给用户一个点了没反应的选项（见 expandEnvPath 的注释）。
      cmd: expandEnvPath(c.cmd),
      args: Array.isArray(c.args) ? c.args : [],
      source: c.source || 'auto',
    })
  }
  // 应用类型：exe 自己排最前；文档类型：让关联程序排前
  if (type === 'app') {
    out.sort((a, b) => (/\.exe$/i.test(b.cmd) ? 1 : 0) - (/\.exe$/i.test(a.cmd) ? 1 : 0))
  }
  return out.slice(0, limit)
}

/**
 * 把注册表里那种 `%SystemRoot%\system32\...\PowerShell.exe` 展开成真实路径。
 *
 * 为什么必须有这一步（真 bug，2026-12-09 用户报「用 powershell 打开目录好像不行」）：
 * App Paths 里 PowerShell 的登记值是 `%SystemRoot%\system32\WindowsPowerShell\v1.0\PowerShell.exe`。
 * 以前只在 normalizeCmdKey 里展开成「去重用的键」，而**写进候选的 cmd 字段仍然是带 % 的原串**。
 * execFile 不会展开 %VAR%，于是 spawn 直接 ENOENT —— 界面上那个选项点下去毫无反应。
 * 实测：`execFile('%SystemRoot%\\...\\PowerShell.exe')` → `ERR ENOENT`。
 *
 * 只展开系统自带的那几个：它们是唯一在注册表里以 %VAR% 形式出现的，
 * 而任意展开（用户环境里的随便什么变量）会让结果依赖运行时状态。
 */
function expandEnvPath(cmd) {
  return String(cmd || '')
    .replace(/%SystemRoot%/gi, process.env.SystemRoot || process.env.windir || 'C:\\Windows')
    .replace(/%ProgramFiles\(x86\)%/gi, process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)')
    .replace(/%ProgramFiles%/gi, process.env.ProgramFiles || 'C:\\Program Files')
    .replace(/%windir%/gi, process.env.windir || process.env.SystemRoot || 'C:\\Windows')
}

/** 把 exe 路径归一成可比较的键（展开 %VAR%、去引号、统一分隔符与大小写） */
function normalizeCmdKey(cmd) {
  const s = String(cmd || '').trim().replace(/^"(.*)"$/, '$1')
  return expandEnvPath(s).replace(/\//g, '\\').toLowerCase()
}

/** 把 args 归一成可比较的键：只用于去重，不参与执行 */
function normalizeArgsKey(args) {
  if (!Array.isArray(args) || !args.length) return ''
  return args.map((a) => String(a ?? '')).join('\u0001')
}

/** 从 App Paths 的 reg 输出里抽出 [{name, cmd}] */
function parseAppPaths(text) {
  const blocks = parseRegQuery(text)
  const out = []
  for (const b of blocks) {
    const m = b.key.match(/\\([^\\]+)$/)
    if (!m) continue
    const name = m[1]
    if (!/\.exe$/i.test(name)) continue
    const def = defaultValueOf([b])
    if (!def) continue
    // 有的程序（Visual Studio 就是）把路径连引号一起写进注册表，
    // 直接拿去 execFile 会因为路径里多了 `"` 而打不开。
    const cmd = def.trim().replace(/^"(.*)"$/, '$1')
    out.push({ name, cmd })
  }
  return out
}

/* ---------------- 会 spawn 的部分 ---------------- */

const CACHE_TTL_MS = 60_000
const cache = new Map()

/**
 * 手动作废缓存。用户原话（m27882）「不是每次打开路径都扫描,是安装这个插件或者
 * 打开dsh,或者什么时候需要扫描一下」—— 「什么时候需要」就是这个入口。
 * 加新软件之后不必重启 DSH，点一下「重新扫描」即可。
 */
function clearCandidateCache() {
  cache.clear()
}

function cached(key, fn, ttl = CACHE_TTL_MS) {
  const hit = cache.get(key)
  const now = Date.now()
  if (hit && now - hit.at < ttl) return hit.value
  let value
  try {
    value = fn()
  } catch {
    value = []
  }
  cache.set(key, { at: now, value })
  return value
}

function reg(args) {
  try {
    return execFileSync('reg', args, {
      encoding: 'utf8',
      timeout: 2500,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      // 读注册表只要「能跑起来」，不需要 DSH 的任何凭据（STANDARD §3.6.4）。
      env: minimalChildEnv(),
    })
  } catch {
    return ''
  }
}

/**
 * 把 parseAppPaths 的输出整理成「用户会想收藏的应用清单」：去重、丢掉系统组件、
 * 补上可读名。抽成纯函数是为了能测——直接测 listKnownApps 就要读注册表，
 * 换台机器就红。
 */
function shapeKnownApps(parsed) {
  const seen = new Set()
  const out = []
  for (const a of parsed || []) {
    if (!a || !a.cmd) continue
    const k = a.cmd.toLowerCase()
    if (seen.has(k)) continue
    // 系统组件/卸载残留不该出现在「我的应用」里
    if (!isLikelyApp(a.cmd)) continue
    seen.add(k)
    out.push({ label: prettyLabel(a.cmd), cmd: a.cmd, args: [], source: 'app-paths' })
  }
  return out
}

/** App Paths 里登记过的所有 exe（含 32 位视图与用户级） */
function listKnownApps(platform) {
  if (platform !== 'win32') return []
  return cached('apppaths', () => shapeKnownApps(parseAppPathsAll(reg)))
}

/** 真的去读三处注册表；单独拆出来方便替换 */
function parseAppPathsAll(regFn) {
  const roots = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths',
  ]
  const out = []
  for (const r of roots) {
    const txt = regFn(['query', r, '/s'])
    if (txt) out.push(...parseAppPaths(txt))
  }
  return out
}

/** 某后缀的关联程序（ProgID + OpenWithList 两路） */
function associationsForExt(platform, ext) {
  if (platform !== 'win32') return []
  const e = String(ext || '').toLowerCase()
  if (!e || !e.startsWith('.')) return []
  return cached('ext' + e, () => {
    const out = []
    const progId = defaultValueOf(parseRegQuery(reg(['query', `HKCR\\${e}`, '/ve'])))
    if (progId) {
      const cmdLine = defaultValueOf(
        parseRegQuery(reg(['query', `HKCR\\${progId}\\shell\\open\\command`, '/ve'])),
      )
      const p = pickExeFromCommand(cmdLine)
      // 标签用 exe 推出来的可读名，不用 ProgID —— 「KWPS.PDF.9」没人看得懂
      if (p) out.push({ label: prettyLabel(p.cmd), cmd: p.cmd, args: p.args, source: 'association' })
    }
    // OpenWithList：右键「打开方式」里出现过的那些
    const listTxt = reg(['query', `HKCR\\${e}\\OpenWithList`, '/s'])
    for (const block of parseRegQuery(listTxt)) {
      for (const v of block.values) {
        if (!/\.exe$/i.test(v.value)) continue
        out.push({
          label: prettyLabel(v.value),
          cmd: v.value,
          args: [],
          source: 'open-with',
        })
      }
    }
    return out
  })
}

/** macOS：/Applications 下的 .app 名（用 open -a 启动） */
function listMacApps() {
  // 非 mac 直接返回空，不要 spawn `ls`。
  // 真问题（2026-12-09 实测）：Windows 上跑 `ls /Applications` 会落到
  // C:\Windows\system32\bash.exe（WSL），在 stderr 吐
  // 「ls: cannot access '/Applications': No such file or directory」。
  // 结果是对的（空数组），但每次枚举候选都白起一个进程、白写两行噪声。
  // 判据放函数里而不是各调用点，是因为调用点有 4 处，漏一处就又漏一次。
  if (process.platform !== 'darwin') return []
  return cached(
    'macapps',
    () => {
      const out = []
      for (const dir of ['/Applications', path.join(process.env.HOME || '', 'Applications')]) {
        let names = []
        try {
          names = execFileSync('ls', ['-1', dir], { encoding: 'utf8', timeout: 2500, env: minimalChildEnv() }).split(/\r?\n/)
        } catch {
          continue
        }
        for (const n of names) {
          if (!n.endsWith('.app')) continue
          out.push({ label: n.replace(/\.app$/, ''), cmd: 'open', args: ['-a', n.replace(/\.app$/, '')], source: 'applications' })
        }
      }
      return out
    },
    5 * 60_000,
  )
}

/**
 * 把「用户自己挑过的东西」并进候选列表。
 *
 * 动机：候选是启发式枚举出来的，一定不全 —— 绿色版软件、自己解压到 D 盘的、
 * 刚装完还没进注册表的 App Paths 的，都会漏。用户自己用对话框挑过一次之后，
 * 那个选择就该变成下次的可选项，不然每次都要重新挑一遍。
 *
 * 排序规则：挑过的排前面，按次数降序。挑得最多的通常在最近最常用。
 * 去重按 cmd 小写 —— 同一个 exe 经不同途径（枚举 / 手挑）进来只留一条，
 * 但保留 learned:true 标记，界面上可以标「你挑过的」。
 */
function mergeLearned(found, learned, type) {
  const list = Array.isArray(found) ? found.slice() : []
  const mem = learned && typeof learned === 'object' ? learned : null
  if (!mem) return list

  // learned 的形状：{ [类型]: [{label, cmd, args, count, lastAt}] }
  // 按类型取，外加 '*'（不限类型的手挑记录）
  const bucketOf = (k) => (Array.isArray(mem[k]) ? mem[k] : [])
  const mine = bucketOf(type).concat(bucketOf('*'))
  if (!mine.length) return list

  const seen = new Set(list.map((c) => String(c.cmd || '').toLowerCase()).filter(Boolean))
  const extra = []
  // 「选过就排前面」不能只对**新出现的**程序生效。
  // 用户原话（m27882）：「选了应用后,后面再选应用,之前选过的应用默认应该要在选项中哈」。
  // 老实现只在程序**不在**枚举结果里时把它插到最前（extra），已经在清单里的
  // 只打了 `learned` 标记、位置不动 —— 于是 PowerShell、cmd 这种本来就扫得到的，
  // 学十次也还是排在「命令提示符」后面。真机实测：挑 PowerShell 打开目录、
  // learn 成功、再问候选，第一条仍是「命令提示符」。
  const learnedOrder = []
  for (const m of mine) {
    const cmd = String(m && m.cmd ? m.cmd : '').trim()
    if (!cmd) continue
    const k = cmd.toLowerCase()
    if (!seen.has(k)) continue
    // 已经在枚举结果里 —— 打标记，并记进「该往前挪」的名单
    for (const c of list) {
      if (String(c.cmd || '').toLowerCase() === k) {
        c.learned = true
        c.count = Number(m.count) || 1
      }
    }
    if (!learnedOrder.some((x) => x.toLowerCase() === k)) learnedOrder.push(k)
  }

  for (const m of mine) {
    const cmd = String(m && m.cmd ? m.cmd : '').trim()
    if (!cmd) continue
    const k = cmd.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    extra.push({
      // 不能用 path.basename：它按宿主平台切，CI（ubuntu）上会把
      // `C:\zzz.exe` 原样当成名字。见 baseNameLoose 的注释。
      label: m.label || baseNameLoose(cmd).replace(/\.exe$/i, ''),
      cmd,
      args: Array.isArray(m.args) ? m.args : [],
      source: 'learned',
      learned: true,
      count: Number(m.count) || 1,
    })
  }
  extra.sort((a, b) => (b.count || 0) - (a.count || 0))
  // 把「学过的、本来就在清单里」的那些按学过的顺序提到最前，其余保持原序。
  // 用稳定排序实现：先按 rank 排，rank 相同的靠原下标决胜。
  const rankOf = (c) => {
    const idx = learnedOrder.indexOf(String(c.cmd || '').toLowerCase())
    return idx < 0 ? learnedOrder.length : idx
  }
  const listed = list
    .map((c, i) => ({ c, i, r: rankOf(c) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.c)
  return extra.concat(listed)
}

/**
 * 给一条资源算「候选打开方式」。
 * 返回的第一项永远是「系统默认」，由前端单独渲染，所以这里不含默认项。
 */
function candidatesFor({ platform, type, target, learned }) {
  if (type === 'text' || type === 'cmd') return []
  const found = []

  if (type === 'url') {
    // 网址的候选就是「换哪个浏览器」：App Paths 里认得的浏览器优先
    const browsers = /chrome|msedge|firefox|brave|opera|vivaldi|safari|360se|qqbrowser|arc/i
    for (const a of listKnownApps(platform)) {
      if (browsers.test(a.cmd) || browsers.test(a.label)) found.push({ ...a, source: 'browser' })
    }
    return mergeLearned(rankCandidates(found, type), learned, type)
  }

  if (type === 'app') {
    // 应用类型不走文件关联：target 本身就是个 exe，问「用什么打开 exe」
    // 只会得到 exefile 这个 ProgID，对用户毫无意义。
    for (const a of listKnownApps(platform)) found.push(a)
    return mergeLearned(rankCandidates(found, type), learned, type)
  }

  const ext = type === 'folder' ? '' : path.extname(String(target || ''))
  if (ext) found.push(...associationsForExt(platform, ext))

  // 文件夹 / 无后缀：给出终端和编辑器这类高频目标
  if (type === 'folder' || !ext) {
    // 注意把 IEDIAG / IEXPLORE / iexplore 这些系统残留挡掉：
    // 它们确实在 App Paths 里，但没人会把「用 IE 诊断工具打开文件夹」当候选。
    for (const a of listKnownApps(platform)) {
      if (/iediag|iexplore/i.test(a.cmd)) continue
      if (/code|devenv|idea|pycharm|webstorm|sublime|notepad\+\+|explorer|wt|windowsterminal|pwsh|powershell/i.test(a.cmd)) {
        found.push({ ...a, source: 'editor' })
      }
    }
    if (platform === 'win32') {
      found.push({ label: '资源管理器', cmd: 'explorer.exe', args: [], source: 'builtin' })
    }
  }

  for (const a of listMacApps()) found.push(a)
  return mergeLearned(rankCandidates(found, type), learned, type)
}

/**
 * 本机装了哪些应用 —— 不限资源类型。
 *
 * 和 candidatesFor 的区别：那个回答「这条资源按类型该用哪些程序打开」，
 * 网址只给浏览器、文件夹只给编辑器，是有倾向的。这一个回答的是「这台机器上
 * 有哪些 exe」，因为它服务的是另一种意图：「我知道要用哪个程序打开，让我自己挑」。
 *
 * 为什么单独留一条口子（用户原话：「目前只有应用类型的明细,才可以从已安装应用
 * 里选;我要所有可以选应用的地方,都要可以从已安装应用里选」）：之前的
 * 「从已安装应用里选」走的是 candidatesFor({type:'app'})，而它的副作用是
 * 调用点把这条明细的 type 改成了 'app' —— 想给一个 .md 文件指定用 Typora 打开，
 * 结果文件变成了「应用」。这两个意图必须分开。
 *
 * learned 里用户手挑过的照样并进来并排在最前（和 candidatesFor 同一套理由：
 * 枚举一定不全，挑过一次的必须留在可选项里）。
 */
function installedApps({ platform, learned } = {}) {
  const found = []
  for (const a of listKnownApps(platform)) found.push(a)
  for (const a of listMacApps()) found.push(a)
  // 手挑过的记录是按资源类型分桶的（file / folder / app …）。这里没有「这条资源
  // 是什么类型」可言，所以把**所有桶**并进来——用户在给 .md 指定过 Typora 之后，
  // 下一次给 .txt 也能直接选到它。不能图省事传 type='*'：mergeLearned 里
  // `bucketOf(type).concat(bucketOf('*'))` 会让 '*' 桶出现两遍、候选里重复两条。
  //
  // 但合并之后必须挂在**一个叫 'apps' 的桶**上交回去：mergeLearned 是按
  // `mem[type]` 取桶的，直接把 { file:[…], folder:[…] } 原样传进去，它找
  // `mem['apps']` 什么也找不到 → 整段手挑记录静默丢掉（这条是补测试时抓到的：
  // 用户挑过的 Typora 在「从已安装应用里挑」里根本不出现）。
  let all = null
  if (learned && typeof learned === 'object') {
    const flat = []
    for (const k of Object.keys(learned)) {
      if (!Array.isArray(learned[k])) continue
      for (const m of learned[k]) flat.push(m)
    }
    if (flat.length) all = { apps: flat }
  }
  return mergeLearned(rankCandidates(found, 'apps', 120), all, 'apps')
}

function clearOpenerCache() {
  cache.clear()
}

/* ---------------- 命令类型：用什么执行 ---------------- */

/**
 * 「这段命令交给谁跑」的候选。
 *
 * 为什么需要它（用户原话：「命令类型,我不知道怎么使用,目前有用么,我本地有 cmd,
 * powershell, mobaxterm,是不是还可以支持其他之类的,比如说还可能 mac 使用,
 * 可以指定执行命令的工具之类的」）：
 *
 * 命令的语法是**绑定 shell 的** —— `set X=1` / `%VAR%` 只有 cmd 认，
 * `$env:X=1` / `Export-Module` 只有 PowerShell 认，`export X=1` 只有 POSIX shell 认。
 * 以前 buildOpenPlan 对 cmd 写死 `cmd.exe /c`，所以写 PowerShell 语法的人只会
 * 得到一堆「不是内部或外部命令」。这不是「多个选项更好」，是「只有一个选项时
 * 有一半命令根本跑不起来」。
 *
 * 候选来源分三层：
 *   1) 内置：cmd / powershell 在任何 Windows 上都在固定位置，不必等 App Paths
 *   2) App Paths 里认得出来的其他 shell（pwsh 7、Git Bash、ConEmu…）
 *   3) 用户手挑过的（learned），排最前
 *
 * 过滤条件不是「名字像不像 shell」，而是 `shellExecArgs()` 认不认识它 —— 那个
 * 函数同时决定了「怎么把命令文本喂给它」，两者必须是同一份判断，否则会出现
 * 「列表里有 MobaXterm，选了却跑不起来」。MobaXterm 是终端但**不是** shell
 * （它接不了 `-Command "…"` 这种），所以会被自动排除，这是对的。
 */
/**
 * 这条路径「存在」吗 —— 连 WindowsApps 的 reparse point 也算存在。
 *
 * 为什么不能用 `fs.existsSync`：它走 stat（跟随符号链接），而
 * `%LOCALAPPDATA%\Microsoft\WindowsApps\wt.exe` 是个 **0 字节的应用执行别名**，
 * 目标在别处且通常不可直接 stat。实测（2026-12-09）：
 *   existsSync(wt.exe) = false，但 lstatSync 拿到的是一个 symlink，PowerShell 的
 *   Test-Path 也返回 True，而且 execFile 真能把它调起来。
 * 只信 existsSync 会让 Windows Terminal 永远不出现 —— 而它正是用户点名要的。
 *
 * 反过来也要小心：lstat 成功不代表一定能执行。所以这里只做「有没有这个入口」
 * 的判断，真调不起来由 runPlan 的 error 事件兜底。
 */
function existsLoose(p) {
  if (!p) return false
  try {
    if (fs.statSync(p)) return true
  } catch {
    /* 跟随失败，可能是个指向不可 stat 目标的别名 —— 再看它自己 */
  }
  try {
    return Boolean(fs.lstatSync(p))
  } catch {
    return false
  }
}

/**
 * Windows 上「能开一个带路径的终端」的程序—— 只查已知安装位置，不搜盘。
 *
 * 为什么需要这张手写清单，而不是只靠 App Paths：
 *   - **Git Bash 不写 App Paths**（它是 MSYS2 的 git-bash.exe，注册表里只在
 *     uninstall 项出现），所以 `listKnownApps` 永远枚举不到它。
 *   - **Windows Terminal** 只在 WindowsApps 别名目录里，那是个 0 字节的
 *     reparse point，同样不进 App Paths。
 *   - **PowerShell 7** 装在 Program Files\PowerShell\7，只在用户主动勾选
 *     「加入 PATH」时才有 App Paths 记录。
 * 这三类恰好是用户点名要的（「cmd窗口/powershell或者git-bash等」）。
 *
 * 为什么是「已知位置」而不是搜盘：搜盘动辄几十秒且会撞权限错误，
 * 而这几类程序的位置是可枚举的。查不到就跳过 —— 清单宁可少一条，
 * 也不要给用户一个点了报错的选项。
 *
 * 为什么不缓存：`fs.existsSync` 对十几条固定路径是微秒级，而缓存会让
 * 「刚装完 Git」要等 TTL 过期才出现。真正的开销在注册表那几路（那个有缓存）。
 *
 * `platform` 参数：默认取宿主平台。显式传 'win32' 时，**不校验路径是否存在** ——
 * 因为在一台 Linux 机器上永远没有 `D:\Program Files\Git\bin\bash.exe`，而在那里
 * 做「装了哪些 Windows 终端」的推导本来就是个假设检验（测试就是这么用的）。
 * 真机上不传这个参数，行为和以前完全一样（照旧只列真实存在的）。
 *
 * @param {{ platform?: string, mustExist?: boolean }} [opts]
 *   platform   —— 按哪个平台的语义推导这张表（默认真宿主）
 *   mustExist  —— 要不要做存在性校验。默认「真宿主是 Windows 才做」：
 *                 非 Windows 上一个盘符路径必然不存在，做校验等于把整张表滤空。
 *                 测试想验「推导逻辑」时显式传 false，就与宿主彻底无关了。
 */
/**
 * macOS / Linux 的终端应用表。
 *
 * 用户原话（m41929）：「然后 mac 和 win 也要看默认使用什么命令行工具打开之类的;
 * 看系统默认,或者系统没有默认的,你也要设置个电脑有的工具啥的;mac 的比如说
 * iterm 或者什么其他的;反正优先电脑自带的;也需要可以选择其他程序」
 *
 * 和 Windows 表的关键差别：**mac 上启动 .app 的正路只有 `open -a`**。直接 exec
 * `/Applications/iTerm.app/Contents/MacOS/iTerm` 也能起，但那拿不到 LaunchServices
 * 的进程身份 —— 窗口归谁、Dock 图标、激活顺序都不对，iTerm 还会因此报
 * 「另一个 iTerm 已在运行但没响应」。所以每条的 `cmd` 都是 `open`，`args` 带
 * `-a <App名>`，并且**必须显式标 `terminal:true`**（`isTerminal('open')` 恒 false，
 * 不标就会被当成「用系统默认程序打开目录」）。
 *
 * 为什么以前整张表是空的（原文是 `if (host !== 'win32') return []`）：
 * 那张表里全是 `C:\...\bash.exe`，在 mac 上做存在性校验必然全落空，所以当时
 * 直接按平台短路了。代价是 mac 用户一个候选都拿不到，只剩 `listMacApps()`
 * 扫 /Applications —— 那个会把「Finder」「备忘录」也一起端上来。
 *
 * 存在性校验：mac 查 `/Applications/<X>.app` 目录，Linux 查 PATH 里的可执行文件。
 * 只在「推导的就是真宿主平台」时才查（与 Windows 表 `mustExist` 同一语义），
 * 跨平台推导时放行 —— 否则在 Windows 上推导 darwin 表永远是空的。
 */
function macLinuxTerminals(host) {
  const checkExists = process.platform === host
  const exists = (p) => {
    if (!checkExists) return true
    try {
      return Boolean(fs.statSync(p))
    } catch {
      return false
    }
  }
  /** PATH 里有没有这个命令（Linux 的终端大多是这种） */
  const inPath = (name) => {
    if (!checkExists) return true
    // 用 ':' 切是 Linux 的正确语义，但要顺手剔掉 `D:\...` 这种 Windows 段：
    // 在非 Linux 宿主上做推导时（测试会伪装 process.platform），PATH 里可能
    // 混着盘符路径，`: ` 一切就成残渣，永远找不到东西。
    const dirs = String(process.env.PATH || '')
      .split(':')
      .filter((d) => d && !/^[A-Za-z]:[\\/]/.test(d))
    if (!dirs.length) return false
    for (const d of dirs) {
      try {
        fs.accessSync(path.posix.join(d, name), fs.constants.X_OK)
        return true
      } catch {
        /* 继续找下一个 PATH 目录 */
      }
    }
    return false
  }

  if (host === 'darwin') {
    // 顺序即优先级：系统自带的排最前（用户要求「优先电脑自带的」），
    // 常见第三方按使用率排，最后是长尾。iTerm 与 iTerm2 是两个名字：
    // 早期 cask 装出来叫 iTerm.app，现在叫 iTerm2.app，两个都留着。
    const apps = ['Terminal', 'iTerm', 'iTerm2', 'Warp', 'Alacritty', 'kitty', 'WezTerm', 'Hyper', 'Ghostty']
    const home = process.env.HOME || ''
    const out = []
    for (const name of apps) {
      const roots =
        name === 'Terminal'
          ? [
              '/System/Applications/Utilities/Terminal.app', // Catalina 起的位置
              '/Applications/Utilities/Terminal.app', // Catalina 之前
              '/Applications/Terminal.app',
            ]
          : [`/Applications/${name}.app`, home ? path.posix.join(home, 'Applications', `${name}.app`) : '']
      const hit = roots.find((p) => p && exists(p))
      if (!hit) continue
      out.push({
        label: name === 'Terminal' ? '终端（系统自带）' : name,
        // 用 App 名而不是路径：用户把 App 挪到别处也照样起得来
        cmd: 'open',
        args: ['-a', name],
        source: 'builtin',
        terminal: true,
      })
    }
    // 兜底：Terminal 是系统自带的，理论上不可能一个都没命中。真命中不了
    // （被裁掉 / 权限异常）也至少给一条 —— 「一个候选都没有」比「候选可能
    // 不精确」糟得多。
    if (!out.length) {
      out.push({ label: '终端（系统自带）', cmd: 'open', args: ['-a', 'Terminal'], source: 'builtin', terminal: true })
    }
    return out
  }

  // Linux：桌面环境各家不一样，先认用户自己的 $TERMINAL，再按常见度列。
  const prefer = String(process.env.TERMINAL || '').trim()
  const order = [
    'ptyxis', // GNOME 45+ 的新终端（Ubuntu 24.10 起默认）
    'kgx', // GNOME Console
    'gnome-terminal',
    'konsole',
    'xfce4-terminal',
    'tilix',
    'terminator',
    'alacritty',
    'kitty',
    'wezterm',
    'xterm',
  ]
  const names = (prefer ? [prefer] : []).concat(order)
  /** @param {boolean} verify 要不要真的查 PATH */
  const build = (verify) => {
    const out = []
    const seen = new Set()
    for (const raw of names) {
      const name = String(raw || '').trim()
      if (!name) continue
      // $TERMINAL 里可能写的是绝对路径，那就直接查那个；否则按命令名查 PATH
      const isAbs = name.includes('/')
      const base = isAbs ? path.posix.basename(name) : name
      if (!base || seen.has(base)) continue
      seen.add(base)
      if (verify && !(isAbs ? exists(name) : inPath(base))) continue
      out.push({
        label: base === 'ptyxis' ? 'Ptyxis（GNOME 终端）' : base === 'kgx' ? 'GNOME 控制台' : base,
        cmd: name,
        args: [],
        source: 'builtin',
        terminal: true,
      })
    }
    return out
  }
  const verified = build(true)
  if (verified.length) return verified
  // PATH 一条都查不到（PATH 被裁过、或者按别的平台推导时 PATH 是对方格式）：
  // 退回**未校验**的常见清单。
  //
  // 理由和 Windows 表相反的那一面：Windows 上「查不到」通常意味着真没装，
  // 给了也白给；而 Linux 上 PATH 查不到往往只是我们没找对地方（图形会话的
  // PATH 与登录 shell 不同），此时把表清空等于让用户一个候选都没有 ——
  // 「列了个可能不存在的」至少还能点一下试试。
  return build(false)
}

function wellKnownTerminals({ platform, mustExist } = {}) {
  const host = platform || process.platform
  if (host !== 'win32') return macLinuxTerminals(host)
  // 只有「在真的 Windows 上跑」才做存在性校验；跨平台推导时一律放行
  const checkExists = typeof mustExist === 'boolean' ? mustExist : process.platform === 'win32'
  const env = process.env
  const local = env.LOCALAPPDATA || ''
  const roaming = env.APPDATA || ''
  const pf = env.ProgramFiles || 'C:\\Program Files'
  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'

  /** @type {Array<[string, string]>} 显示名 / 绝对路径 */
  // Git Bash 用的是 `bin\bash.exe`，**不是 `git-bash.exe`**。
  //
  // 实测（2026-12-09，本机装在 D:\Program Files\Git）：`git-bash.exe` 是个 GUI
  // wrapper，它起来后立刻 detach 把控制权还给父进程，cwd 行为不可控 —— 想验证
  // 「它到底进的哪个目录」都做不到（不认 -c，只会开个窗口）。`bin\bash.exe` 则
  // 确认继承 cwd：`bash.exe -c pwd` 在 D 盘某个目录下运行，回的是
  // `/d/workspace-exercise/deepseek`。既然用户选终端就是要真的进那个目录，
  // 就该用能被验证的那个。
  const table = [
    ['Git Bash', `${pf}\\Git\\bin\\bash.exe`],
    ['Git Bash', `${pf86}\\Git\\bin\\bash.exe`],
    ['Git Bash', `${local}\\Programs\\Git\\bin\\bash.exe`],
    ['Git Bash', `${local}\\Git\\bin\\bash.exe`],
    // mintty 是 Git Bash 的终端前端，单独选它没有意义（它要 -e 才有内容），
    // 所以不出现在「打开目录」的候选里。
    ['PowerShell 7', `${pf}\\PowerShell\\7\\pwsh.exe`],
    ['PowerShell 7', `${pf86}\\PowerShell\\7\\pwsh.exe`],
    ['PowerShell 7', `${local}\\Microsoft\\PowerShell\\7\\pwsh.exe`],
    ['Windows Terminal', `${local}\\Microsoft\\WindowsApps\\wt.exe`],
    ['Windows Terminal', `${roaming}\\Microsoft\\WindowsApps\\wt.exe`],
    ['Cygwin', `C:\\cygwin64\\bin\\bash.exe`],
    ['Cygwin', `C:\\cygwin\\bin\\bash.exe`],
    ['MSYS2', `C:\\msys64\\usr\\bin\\bash.exe`],
  ]

  // 从 PATH 里反推：这几个程序装在哪个盘只有 PATH 知道。
  //
  // 真 bug（2026-12-09 实测，用户 m27882 报的「git-bash 没出现」）：上面那张表
  // 把 Git 写死在 %ProgramFiles%\Git —— 而 %ProgramFiles% 是 C:\Program Files，
  // 这台机器的 Git 装在 D:\Program Files\Git。表里五条全落空，于是「装了 Git
  // Bash 但候选里没有」。PowerShell 7 同理（%ProgramFiles%\PowerShell\7）。
  //
  // 反推的依据是：装这些工具时它一定会把自己的 bin/cmd 目录写进 PATH，
  // 而那个目录的父级就是安装根。这样不管装在 C、D 还是某个用户目录下都成立。
  const fromPath = []
  // PATH 一定是 Windows 形式（这张表只在 win32 下有意义），所以分隔符固定用 `;`。
  // 不能用 path.delimiter：在 Linux 宿主上它是 `:`，`D:\Program Files\Git\cmd;C:\…`
  // 会在 `D` 后面被切开，反推出来的安装根全成残渣。
  const pathDirs = String(env.PATH || env.Path || '')
    .split(';')
    .map((x) => x.trim())
    .filter(Boolean)
  for (const dir of pathDirs) {
    const low = dir.toLowerCase()
    // <root>\Git\cmd 或 <root>\Git\bin → <root>\Git\git-bash.exe
    const gitM = /^(.*)[\\/]git[\\/](cmd|bin|usr[\\/]bin)\\?$/i.exec(dir)
    if (gitM) {
      const root = gitM[1]
      fromPath.push(['Git Bash', root + '\\Git\\bin\\bash.exe'])
    }
    // <root>\PowerShell\7 → <root>\PowerShell\7\pwsh.exe
    const pwshM = /^(.*)[\\/]powershell[\\/]7\\?$/i.exec(dir)
    if (pwshM) fromPath.push(['PowerShell 7', pwshM[1] + '\\PowerShell\\7\\pwsh.exe'])
    if (/msys64[\\/]usr[\\/]bin\\?$/i.test(dir)) {
      fromPath.push(['MSYS2', dir.replace(/[\\/]usr[\\/]bin\\?$/i, '') + '\\usr\\bin\\bash.exe'])
    }
    if (low.endsWith('\\cygwin64\\bin') || low.endsWith('\\cygwin\\bin')) {
      fromPath.push(['Cygwin', dir + '\\bash.exe'])
    }
  }

  const out = []
  const seen = new Set()
  for (const [label, cmd] of table.concat(fromPath)) {
    // 路径里可能有空段（LOCALAPPDATA 未设时拼出 '\Microsoft\...'），先挡掉
    if (!cmd || cmd.startsWith('\\') || cmd.startsWith('/')) continue
    if (seen.has(cmd.toLowerCase())) continue
    let ok = false
    if (!checkExists) ok = true
    else {
      try { ok = existsLoose(cmd) } catch { ok = false }
    }
    if (!ok) continue
    // 只留「真的能当 shell 用」的：wt.exe 之类由 shellExecArgs 那边另行判断，
    // 这里只保证路径存在。终端 vs shell 的区分留给调用方（见 shellCandidates 注释）。
    seen.add(cmd.toLowerCase())
    out.push({ label, cmd, args: [], source: 'well-known' })
  }
  return out
}

/**
 * 「能打开这个目录的程序」—— 用户要的是这一类，不是「能接命令文本的 shell」。
 *
 * 用户原话（m27882）：「如果是目录/项目,cmd窗口/powershell或者git-bash等,
 * 或者mac的话,就是mac的命令行工具之类的,默认能打开路径的程序都需要先扫描出来,
 * 也不是全局扫,就已安装的应用,如果能用打开目录的形式的话就应该在选项中」
 *
 * 为什么不能复用 shellCandidates：那个的过滤条件是 `shellExecArgs()` —— 决定的是
 * 「能不能把一段命令文本喂进去」。Git Bash、Windows Terminal、wt 这些都**不能**
 * 接 `-Command "…"` 那种调用（wt 只认 `-d`），所以它们被正确地从命令候选里排除了。
 * 但用它们「在这个目录里开一个终端」是完全成立的，而 `terminalArgs()` 知道每种的
 * 正确参数。于是判据变成「`terminalArgs()` 认不认识它」—— 和「怎么拼参数」同一份
 * 判断，这才不会出现「列表里有、选了跑不起来」。
 *
 * 除终端之外，还有两类程序也能吃目录：
 *   - 编辑器 / IDE（VS Code、IntelliJ、Sublime）—— 传目录路径就能打开成工程
 *   - 文件管理器（资源管理器）
 * 这两类走普通「路径当参数」的方式，由 buildOpenPlan 的默认分支处理。
 */
/**
 * 「能接受一个目录路径」的编辑器 / IDE / 文件管理器（只看文件名，不看全路径）。
 *
 * 匹配 basename 而不是 cmd 全串是硬要求：`C:\Program Files (x86)\`
 * 里的 "Files" 会命中 `/files/i`，把整个 App Paths 清单灌进来。
 */
const EDITOR_RE = /^(code|code-cmd|code-insiders|devenv|idea64?|pycharm64?|webstorm64?|goland64?|clion64?|rider64?|datagrip64?|sublime_text|notepad\+\+|atom|brackets|explorer|totalcmd64?|doublecmd|fman|files|everything)$/i

function dirOpeners({ platform, learned } = {}) {
  const p = platform || process.platform
  const found = []

  // 1) 终端：判据是 terminalArgs 认不认识（不是 shellExecArgs）
  const termPool = []
  if (p === 'win32') {
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
    termPool.push({ label: '命令提示符', cmd: root + '\\System32\\cmd.exe', args: [], source: 'builtin' })
    termPool.push({
      label: 'Windows PowerShell',
      cmd: root + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      args: [],
      source: 'builtin',
    })
    termPool.push(...wellKnownTerminals({ platform: p }))
  } else if (p === 'darwin') {
    // macOS 的终端要用 `open -a <AppName>` 启动，cmd 是 open 本身 ——
    // isTerminal('open') 必然 false，所以每一条都显式标了 terminal。
    //
    // 这里以前是写死 Terminal + iTerm 两条，**不做存在性校验**：没装 iTerm 的
    // 机器上会列出一条点了报错的选项，装了 iTerm2 的机器上又认不出来
    // （老 cask 叫 iTerm.app，新的是 iTerm2.app）。现在统一走
    // wellKnownTerminals，它按 /Applications 里真实存在的 .app 出表。
    termPool.push(...wellKnownTerminals({ platform: p }))
  } else {
    // Linux 同理：各发行版终端名字不同，统一由 wellKnownTerminals 按 PATH 出表，
    // 而不是在这里写死四个名字（写死的那几个在 Fedora/Arch 上可能一个都没有）。
    termPool.push(...wellKnownTerminals({ platform: p }))
  }
  for (const a of listKnownApps(p)) termPool.push(a)
  for (const a of listMacApps()) termPool.push(a)

  for (const a of termPool) {
    // 判据是「这个 cmd 是不是终端」：显式标了 terminal 的（open/x-terminal-emulator）
    // 直接信它，其余靠 isTerminal 认。两个都不认就跳过 —— 列表里多一条点不动的
    // 选项，比少一条更糟。
    if (!a.terminal && !isTerminal(a.cmd)) continue
    found.push({ ...a, source: a.source === 'builtin' ? 'terminal' : a.source })
  }

  // 2) 编辑器 / IDE / 文件管理器：这些是「路径当参数」那一类
  if (p === 'win32') {
    for (const a of listKnownApps(p)) {
      // 只拿**文件名**去匹配，不拿全路径。
      // 真 bug（2026-12-09 实测）：拿全路径匹配时 `/files/i` 命中了
      // `C:\Program Files (x86)\...` 里的 "Files" —— 于是 App Paths 里
      // 27 个程序（360浏览器、网易云音乐、VLC…）全被当成「能开目录」灌进候选。
      // 表现为列表又长又假。改成 basename 后只剩真正相关的几个。
      // 用 baseNameLoose 而不是 path.basename：后者按宿主平台切，跨平台会错。
      const base = baseNameLoose(a.cmd).replace(/\.exe$/i, '')
      if (EDITOR_RE.test(base)) found.push({ ...a, source: a.source || 'editor' })
    }
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
    found.push({ label: '资源管理器', cmd: root + '\\explorer.exe', args: [], source: 'builtin' })
  } else if (p !== 'darwin') {
    for (const a of listKnownApps(p)) found.push(a)
  }

  let all = null
  if (learned && typeof learned === 'object') {
    const flat = []
    for (const k of Object.keys(learned)) {
      if (!Array.isArray(learned[k])) continue
      for (const m of learned[k]) flat.push(m)
    }
    if (flat.length) all = { folder: flat }
  }
  return mergeLearned(rankCandidates(found, 'folder', 60), all, 'folder')
}

function shellCandidates({ platform, learned } = {}) {
  const p = platform || process.platform
  const found = []
  // 终端（不是 shell 的那种）单独收集：它们的判据是 terminalArgs，不是 shellExecArgs。
  // 为什么要收进来（用户原话 m41929：「也需要可以选择其他程序」）：
  // 命令候选以前只列「能直接吃 -Command 的 shell」，于是想「在 Windows Terminal /
  // iTerm 里跑这条命令」的人在清单里根本找不到它 —— 而他明明在目录候选里见过这些
  // 终端，看起来就像「选项时有时无」。现在终端也进来并标 terminal:true，
  // 由 buildCommandPlan 组「终端 → shell → 脚本」三层（见 shellInvocationFor）。
  const terms = []

  if (p === 'win32') {
    // 用环境变量拼，不写死盘符：Windows 装在 D:\Windows 的机器不少
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
    // 默认解释器优先取 %ComSpec%（系统自己声明的那个），它可能指向别处；
    // 取不到才退回 System32\cmd.exe。列表里排第一 = 默认那个。
    const comspec = String(process.env.ComSpec || '').trim()
    const cmdExe = comspec && /cmd\.exe$/i.test(comspec) ? comspec : root + '\\System32\\cmd.exe'
    found.push({ label: '命令提示符', cmd: cmdExe, args: [], source: 'builtin' })
    if (cmdExe.toLowerCase() !== (root + '\\System32\\cmd.exe').toLowerCase()) {
      // %ComSpec% 指向别处时，标准位置那条也留着（两条都能用，去重交给 normalize）
      found.push({ label: '命令提示符', cmd: root + '\\System32\\cmd.exe', args: [], source: 'builtin' })
    }
    found.push({
      label: 'Windows PowerShell',
      cmd: root + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      args: [],
      source: 'builtin',
    })
  } else {
    // 默认 shell 必须问系统，不能写死 /bin/sh。
    //
    // 用户原话（m41929）：「看系统默认,或者系统没有默认的,你也要设置个电脑有的
    // 工具啥的」。`$SHELL` 就是系统给当前用户设定的登录 shell —— mac 上默认是
    // /bin/zsh、老机器可能是 /bin/bash、有人手动改成 /usr/local/bin/fish 或
    // /opt/homebrew/bin/bash。写死一个列表不只是「顺序不对」，而是可能整条
    // 路径都不存在（Arch 上没 /bin/zsh，NixOS 上连 /bin/bash 都没有）。
    //
    // 校验：只在推导真宿主平台时查 fs.existsSync（与 wellKnownTerminals 同一语义），
    // 跨平台推导（比如在 Windows 上验 darwin 行为）时放行。
    const real = process.platform === p
    const alive = (s) => (!real ? true : fs.existsSync(s))
    const seen = new Set()
    const push = (shell) => {
      const s = String(shell || '').trim()
      if (!s || seen.has(s)) return
      seen.add(s)
      if (!alive(s)) return
      found.push({ label: prettyLabel(s), cmd: s, args: [], source: 'builtin' })
    }
    // 1) 系统声明的默认 shell，排第一
    push(process.env.SHELL)
    // 2) 各平台常见位置。mac 上排 zsh 前（Catalina 起默认），Linux 上 bash 前。
    const common =
      p === 'darwin'
        ? ['/bin/zsh', '/bin/bash', '/opt/homebrew/bin/bash', '/usr/local/bin/bash', '/opt/homebrew/bin/fish', '/usr/local/bin/fish', '/bin/sh']
        : ['/bin/bash', '/usr/bin/bash', '/bin/zsh', '/usr/bin/zsh', '/usr/bin/fish', '/bin/fish', '/bin/sh']
    for (const s of common) push(s)
    // 3) 一个都没有（极端裁切环境）：至少给 /bin/sh 兜底，免得候选列表空着
    if (!found.length) {
      found.push({ label: prettyLabel('/bin/sh'), cmd: '/bin/sh', args: [], source: 'builtin' })
    }
  }

  // App Paths / 已安装应用里其他 shell（pwsh 7、Git Bash 之类）
  for (const a of listKnownApps(p)) found.push(a)
  for (const a of listMacApps()) found.push(a)

  const shells = found.filter((a) => shellExecArgs(a.cmd))

  // 终端排后面：它们是「换一个窗口跑」，不是「换一种语法跑」。
  // shell 排前面是因为多数人只想换语法（cmd ↔ PowerShell ↔ bash），
  // 默认项（列表第一个）必须仍然是系统那个 shell。
  for (const t of wellKnownTerminals({ platform: p })) terms.push(t)

  let all = null
  if (learned && typeof learned === 'object') {
    const flat = []
    for (const k of Object.keys(learned)) {
      if (!Array.isArray(learned[k])) continue
      for (const m of learned[k]) flat.push(m)
    }
    if (flat.length) all = { cmd: flat }
  }
  // mergeLearned 会把用户挑过的排前面（那是「我知道我要用哪个」的强信号），
  // 所以终端的排后只在「没挑过」时成立 —— 这正是想要的。
  const merged = mergeLearned(rankCandidates(shells, 'cmd', 30), all, 'cmd')
  const extra = terms
    .filter((t) => t && t.cmd)
    .map((t) => ({
      label: t.label,
      cmd: t.cmd,
      args: (t.args || []).slice(),
      source: 'terminal',
      terminal: true,
    }))
  // 去重：同一个 cmd 已经在 shell 清单里出现过（cmd.exe 就是典型 —— 它既是
  // shell 又能当终端），那就不要再列一条。判据是 cmd 全串，不是 label。
  const seen = new Set(merged.map((m) => String(m.cmd || '').toLowerCase()))
  for (const t of extra) {
    if (seen.has(String(t.cmd).toLowerCase())) continue
    seen.add(String(t.cmd).toLowerCase())
    merged.push(t)
  }
  return merged
}

// ─── src/host/picker.js ──────────────────────────────────────────
/**
 * 系统文件对话框 —— 「自己挑，而不是只能从枚举清单里点」。
 *
 * 为什么要有这个：候选清单是启发式枚举出来的（注册表 App Paths + 文件关联），
 * 它一定不全 —— 绿色版软件、自己解压到 D 盘的、UWP 应用都可能在清单里找不到。
 * 用户的原话是「需要能自己再打开电脑资源管理目录选择之类」。
 *
 * 实现方式：起一个 `powershell -STA` 子进程弹 WinForms 对话框。
 *   - 必须 -STA：OpenFileDialog / FolderBrowserDialog 是 COM 控件，
 *     在 MTA 线程上会直接抛 ThreadStateException
 *   - 必须 TopMost：宿主是 Electron，我们的子进程没有前台窗口，
 *     不加 TopMost 对话框会藏在主窗口后面，用户以为「点了没反应」
 *   - 必须带超时：用户可能永远不点（切走去开会了）。超时就杀掉子进程，
 *     否则一个挂着的对话框会一直占着一个 Node 子进程句柄
 *   - 取消要能和「失败」区分：取消是 NormalCancel（退出码 0、输出空），
 *     失败是抛异常（退出码非 0、stderr 有内容）。混在一起的话，
 *     用户点了取消会看到一句莫名其妙的「选择失败」
 *
 * 只在 Windows / macOS 上有实现。Linux 上要接 zenity/kdialog —— 没做过就不假装做过，
 * 那个平台返回 failed + 说明，界面会退化成「手动填路径」。
 *
 * 中文乱码（踩过）：Windows PowerShell 往管道里写 stdout 用的是**系统 ANSI 代码页**
 * （简体中文 Windows 上是 GBK/CP936），而 Node 默认按 UTF-8 解 —— 于是
 * `D:\项目\资料` 会变成一堆问号。设 `[Console]::OutputEncoding` 在部分环境下
 * 又会抛（没有真实控制台句柄时），所以这里用最笨但最可靠的办法：
 * **路径本身走 base64（UTF-8 字节）**，纯 ASCII 传输，怎么解码都不会坏。
 * 同时仍然输出一行人可读的 `PICKED:`，方便排错和手工调用。
 */

// 对话框子进程只需要「能起来、能找到自己的配置」，不需要 DSH 的任何凭据
// （STANDARD §3.6.4）。execFile 不传 env 时会继承整个 process.env。

/** 对话框最多开着等多久。超时后 kill 掉子进程。 */
const PICK_TIMEOUT_MS = 5 * 60 * 1000

/**
 * 把用户选的路径从 PowerShell 输出里抠出来。
 *
 * 优先认 base64 那一行（`PICKED64:` + UTF-8 字节的 base64），因为那是唯一
 * 不怕代码页的办法；退回到裸 `PICKED:` 是为了兼容手工调用和排错。
 *
 * 为什么加前缀而不是打印裸路径：PowerShell 启动时会往 stdout 打各种东西
 * （profile 输出、模块警告），裸路径混在里面分不清哪一行才是答案。
 */
function parsePickedPath(stdout) {
  const text = String(stdout || '')
  const lines = text.split(/\r?\n/)
  // 先找 base64 行
  for (const line of lines) {
    const m = line.match(/^\s*PICKED64:([A-Za-z0-9+/=]+)\s*$/)
    if (m) {
      try {
        const p = Buffer.from(m[1], 'base64').toString('utf8').trim()
        if (p) return p
      } catch { /* 坏的就跳过，继续找裸的 */ }
    }
  }
  for (const line of lines) {
    const m = line.match(/^\s*PICKED:(.*)$/)
    if (m) {
      const p = m[1].trim()
      return p || ''
    }
  }
  return ''
}

/**
 * 判断一次子进程结果是「取消」还是「失败」还是「选到了」。
 * 抽成纯函数是为了能单测 —— 这三态在真实对话框里很难自动化复现。
 */
function classifyPickResult({ code, signal, stdout, stderr }) {
  const picked = parsePickedPath(stdout)
  if (picked) return { status: 'picked', path: picked }
  if (signal) return { status: 'failed', error: '对话框被中断了（' + signal + '）' }
  const err = String(stderr || '').trim()
  if (code === 0) {
    // 退出码 0 且没有 PICKED：用户点了取消 / 关掉了窗口
    return { status: 'cancelled' }
  }
  // 非 0：真的出错了。stderr 取第一行有用信息，太长的堆栈别往界面上糊。
  const first = err.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || ''
  return { status: 'failed', error: first || ('对话框退出码 ' + code) }
}

/**
 * 按选中的路径猜它是什么类型 —— 「选了之后明细就是对应类型」。
 *
 * 为什么要有这个：用户点「挑文件夹」，选中的东西当然就是文件夹；
 * 之前这里只按按钮改类型，点「挑文件」时保留原类型，于是
 * 「在网址类型下挑了个本地文件 → 还是网址 → 打开必然失败」。
 *
 * 纯函数，`isDir` 由调用方传（真去 stat 太慢且要碰文件系统，这里只做判断）。
 * 规则刻意简单，因为猜错比不猜更糟；类型在界面上仍然可以手改。
 */
function typeFromPicked(pathStr, isDir) {
  const raw = String(pathStr || '').trim()
  if (!raw) return null
  if (/^(https?|file):\/\//i.test(raw)) return 'url'
  // mac 的 .app 是目录，必须先于 isDir 判掉，否则会被当成 folder
  if (/\.app$/i.test(raw)) return 'app'
  if (/\.(exe|cmd|bat|lnk|com|msi|ps1|sh|command|appimage)$/i.test(raw)) return 'app'
  if (isDir) return 'folder'
  return 'file'
}

/**
 * 生成弹对话框的 PowerShell 脚本。
 *
 * 三种模式：
 *   app    —— 选可执行文件（*.exe;*.cmd;*.bat;*.lnk）
 *   file   —— 选任意文件（不过滤）
 *   folder —— 选文件夹（FolderBrowserDialog）
 */
function buildPickerScript(kind) {
  const safeKind = kind === 'app' || kind === 'folder' ? kind : 'file'
  // 注意：这里全部用单引号包字符串，路径没有拼接用户输入，不存在注入。
  const body = safeKind === 'folder'
    ? `
  $d = New-Object System.Windows.Forms.FolderBrowserDialog
  $d.Description = '选择文件夹'
  $d.ShowNewFolderButton = $true
  $form = New-Object System.Windows.Forms.Form
  $form.TopMost = $true
  $form.WindowState = 'Minimized'
  $form.ShowInTaskbar = $false
  $r = $d.ShowDialog($form)
  if ($r -eq [System.Windows.Forms.DialogResult]::OK -and $d.SelectedPath) {
    $p = $d.SelectedPath
    Write-Output ('PICKED:' + $p)
    Write-Output ('PICKED64:' + [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($p)))
  }
`
    : `
  $d = New-Object System.Windows.Forms.OpenFileDialog
  $d.Title = '${safeKind === 'app' ? '选择一个程序' : '选择一个文件'}'
  $d.CheckFileExists = $true
  $d.CheckPathExists = $true
  $d.Multiselect = $false
  ${safeKind === 'app' ? "$d.Filter = '程序 (*.exe;*.cmd;*.bat;*.lnk)|*.exe;*.cmd;*.bat;*.lnk|所有文件 (*.*)|*.*'" : "$d.Filter = '所有文件 (*.*)|*.*'"}
  $form = New-Object System.Windows.Forms.Form
  $form.TopMost = $true
  $form.WindowState = 'Minimized'
  $form.ShowInTaskbar = $false
  $r = $d.ShowDialog($form)
  if ($r -eq [System.Windows.Forms.DialogResult]::OK -and $d.FileName) {
    $p = $d.FileName
    Write-Output ('PICKED:' + $p)
    Write-Output ('PICKED64:' + [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($p)))
  }
`
  // $ErrorActionPreference = 'Stop'：让异常走非 0 退出码，而不是打印一句红字还返回 0
  return `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms | Out-Null
Add-Type -AssemblyName System.Drawing | Out-Null
try {
${body}
  exit 0
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
`
}

/**
 * mac 上的系统对话框：用 osascript 调原生面板。
 *
 * choose file / choose folder / choose application 三个动词分别对应三种 kind。
 * 用户点「取消」时 osascript 会以非 0 退出并往 stderr 写
 * `execution error: User canceled. (-128)` —— 那不是失败，必须认出来，
 * 否则用户每次取消都看到一句红字。
 */
function buildMacPickerScript(kind) {
  const safeKind = kind === 'app' || kind === 'folder' ? kind : 'file'
  const verb = safeKind === 'app'
    ? 'choose application'
    : safeKind === 'folder' ? 'choose folder' : 'choose file'
  const prompt = safeKind === 'app'
    ? '选择一个程序'
    : safeKind === 'folder' ? '选择文件夹' : '选择一个文件'
  // POSIX path：osascript 的 choose 返回的是 file 引用，必须转成路径字符串。
  if (safeKind === 'app') {
    // choose application 返回 application 对象，取它的 POSIX path
    return `POSIX path of (${verb} with prompt "${prompt}")`
  }
  return `POSIX path of (${verb} with prompt "${prompt}")`
}

/**
 * 是不是「用户点了取消」。
 * mac 上 osascript 用 -128 表示用户取消；它不是错误。
 */
function isMacCancel(stderr) {
  const s = String(stderr || '')
  return /-128/.test(s) || /User cancel/i.test(s)
}

/**
 * 真的弹一次对话框。返回 {status:'picked'|'cancelled'|'failed', path?, error?}。
 *
 * 注意：这个函数会阻塞到用户操作或超时，调用方必须自己确保「同一时间只有一个」，
 * 否则会弹出好几个对话框。界面上用 loading 状态挡住重复点击。
 */
function pickPath({ platform = process.platform, kind = 'file', timeoutMs = PICK_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let done = false
    const finish = (v) => { if (!done) { done = true; resolve(v) } }

    if (platform === 'darwin') {
      let child
      try {
        child = execFile(
          'osascript',
          ['-e', buildMacPickerScript(kind)],
          { timeout: timeoutMs, maxBuffer: 1024 * 1024, encoding: 'utf8', env: minimalChildEnv() },
          (err, stdout, stderr) => {
            const out = String(stdout || '').trim()
            if (out) { finish({ status: 'picked', path: out }); return }
            if (isMacCancel(stderr) || (err && !out)) {
              // 取消 或 没拿到路径：区分一下
              if (isMacCancel(stderr)) { finish({ status: 'cancelled' }); return }
            }
            const first = String(stderr || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || ''
            finish({ status: 'failed', error: first || '对话框没返回路径' })
          },
        )
      } catch (e) {
        finish({ status: 'failed', error: e?.message || '启动对话框失败' })
        return
      }
      child.on('error', (e) => finish({ status: 'failed', error: e?.message || '启动对话框失败' }))
      const timer = setTimeout(() => {
        try { child.kill() } catch { /* 已经退了 */ }
        finish({ status: 'failed', error: '对话框等太久了，已取消。要重试就再点一次。' })
      }, timeoutMs + 1000)
      if (typeof timer.unref === 'function') timer.unref()
      child.on('exit', () => clearTimeout(timer))
      return
    }

    if (platform !== 'win32') {
      resolve({
        status: 'failed',
        error: '这个平台（' + platform + '）还没接系统对话框，先手动把路径填进来',
      })
      return
    }

    let child
    try {
      child = execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', buildPickerScript(kind)],
        { windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024, env: minimalChildEnv() },
        (err, stdout, stderr) => {
          const code = err && typeof err.code === 'number' ? err.code : (err ? 1 : 0)
          const signal = err && err.signal ? err.signal : null
          const r = classifyPickResult({ code, signal, stdout, stderr })
          finish(r)
        },
      )
    } catch (e) {
      finish({ status: 'failed', error: e?.message || '启动对话框失败' })
      return
    }

    child.on('error', (e) => {
      finish({ status: 'failed', error: e?.message || '启动对话框失败' })
    })

    // execFile 的 timeout 会 kill，但 Node 对 detached/无输出进程的 kill 时机不总是可靠，
    // 自己再挂一个兜底，保证「界面永远停在等待中」这种情况不会发生。
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* 已经退了 */ }
      finish({ status: 'failed', error: '对话框等太久了，已取消。要重试就再点一次。' })
    }, timeoutMs + 1000)
    if (typeof timer.unref === 'function') timer.unref()
    child.on('exit', () => clearTimeout(timer))
  })
}

// ─── src/host/store-file.js ──────────────────────────────────────
/**
 * 落盘 —— 只做「读一份 / 写一份」，不含业务规则。
 *
 * 三条硬约定（都是从 workbench-hub 的真实事故里学来的）：
 *   1) 目录在 createStore() 时算一次，**不要在每次请求里现读 process.env.DSH_HOME**。
 *      集合插件运行时会临时把 DSH_HOME 指向「这个工作台的数据目录」，
 *      而请求是 apply 之后才来的，那时候 env 早就还原了。
 *   2) 写盘先写 .tmp 再 rename：中途断电/崩溃也不会留下半个 JSON。
 *   3) 读盘要剥 BOM：用 PowerShell 或记事本保存过的 JSON 前面会有 \uFEFF，
 *      JSON.parse 直接抛错，用户只会看到「面板白屏」而不知道原因。
 */

const STATE_FILE = 'state.json'

/** 进程内写序号：保证同一进程里两次写同一份文件的临时名不同 */
let writeSeq = 0

/** DSH 主目录（与沙箱、集合的隔离逻辑保持同一套推导） */
function dshHome(env = process.env) {
  return env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

function readJson(file, fallback = null) {
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    return fallback
  }
  // 剥 BOM
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  if (!text.trim()) return fallback
  try {
    return JSON.parse(text)
  } catch {
    return fallback
  }
}

function writeJsonAtomic(file, data) {
  writeTextAtomic(file, JSON.stringify(data, null, 2))
}

/**
 * 原子写一段文本（同目录临时文件 → fsync → rename）。
 *
 * 为什么不把这段逻辑直接摊在 writeJsonAtomic 里：审计日志轮转要「整份重写
 * JSONL」，它是文本不是对象，用 JSON.stringify 会把它写成一整个 JSON 值。
 * 两条路共用同一套原子语义，比各写一份更安全 —— 因为它们失守的方式一模一样
 * （断电后留下合法的空文件），分两份实现迟早会漂。
 */
function writeTextAtomic(file, text) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  // 临时名带 pid + 进程内递增序号：
  //   · 只用固定 `.tmp` 时，两个并发写会互相覆盖对方的中间文件；
  //   · 只用 pid 时，同一进程里两次写同一份文件也会撞（保存按钮连点）。
  // 名字必须与目标**同目录**（跨盘的 rename 会退化成复制+删源，原子性没了）。
  writeSeq += 1
  const tmp = `${file}.${process.pid}.${writeSeq}.tmp`
  let fd = null
  try {
    fd = fs.openSync(tmp, 'w')
    fs.writeFileSync(fd, text, 'utf8')
    // fsync 是这一条与「写完就 rename」的唯一差别：
    // 不 fsync 时数据可能还躺在页缓存里，rename 先落了盘 ——
    // 断电后用户看到的是一个「合法的、空的/截断的」JSON，
    // 而不是「文件不存在」，比丢失更难查（STANDARD §3.5.1）。
    fs.fsyncSync(fd)
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd) } catch { /* 关不掉也只能继续，别让清理掩盖真错 */ }
    }
  }
  try {
    fs.renameSync(tmp, file)
  } catch (err) {
    // 改名失败别把中间文件留在用户目录里
    try { fs.rmSync(tmp, { force: true }) } catch { /* 清不掉就算了 */ }
    throw err
  }
}

/**
 * 一个最小的状态容器。
 * @param {object} opt
 * @param {string} opt.dir       数据目录（由 apply 里算好传进来）
 * @param {Function} opt.normalizeState  从 core/store.js 传进来的纯函数
 * @param {Function} opt.emptyState
 */
/**
 * 缓存指纹 = mtime + 文件字节数。
 *
 * 只用 mtime 是不够的：NTFS 的 mtime 精度有限，两次写盘落在同一毫秒时
 * mtime 完全相同，缓存会误判成「没变」继续返回旧数据 —— 用户手改完存档
 * 看不到变化，是很那种「明明改了却不生效」的诡异 bug。
 * 加上 size 之后，「同一毫秒内被替换成不同内容」就能被识别出来，
 * 代价只是一次 statSync，不用读文件。
 */
function statKey(st) {
  return st ? st.mtimeMs + ':' + st.size : '0:0'
}

function createStore({ dir, normalizeState, emptyState }) {
  const file = path.join(dir, STATE_FILE)
  let cache = null
  let cacheKey = '0:0'

  function statOf() {
    try {
      return fs.statSync(file)
    } catch {
      return null
    }
  }

  function load() {
    // 按 mtime+size 判断要不要重读：用户手动改过文件、或另一个实例写过，都能看到
    const st = statOf()
    const key = statKey(st)
    if (cache && key === cacheKey) return cache
    const raw = readJson(file, null)
    const { state, repaired } = raw ? normalizeState(raw) : { state: emptyState(), repaired: [] }
    cache = state
    cacheKey = key
    if (repaired.length) {
      // 修过的东西要留痕，别让用户以为数据被静默改了
      console.info('[resource-nav] 存档已修复：', repaired.join('；'))
    }
    return state
  }

  function save(next) {
    const withStamp = { ...next, updatedAt: new Date().toISOString() }
    writeJsonAtomic(file, withStamp)
    cache = withStamp
    cacheKey = statKey(statOf())
    return withStamp
  }

  return {
    dir,
    file,
    load,
    save,
    /** 纯读，不触发修复日志 */
    peek() {
      return load()
    },
  }
}

// ─── src/host/assets.js ──────────────────────────────────────────
/**
 * 富文本里的图片存在哪、叫什么、怎么读回来。
 *
 * 为什么图片不塞进 state.json：
 *   资源库每次保存都整份重写 JSON，而 `GET state` 每次面板刷新都整份读一遍。
 *   把一张 200KB 的截图 base64 进去 = 每次刷新多搬 270KB，几十张图之后
 *   面板会明显卡；而且 `writeTextAtomic` 每次都写全量，图越多写盘越慢。
 *
 * 为什么文件名是内容哈希而不是随机串：
 *   同一张图被拖进两个条目时只落一份盘；用户撤销重贴也不会攒一堆重复副本。
 *   代价是「删条目不会顺带删图」—— 见下面 sweep 的注释。
 *
 * 为什么只认这几种扩展名：
 *   这些是本机所有浏览器都能直接显示的位图。刻意**不收 svg** ——
 *   svg 是能带 script 的 XML，而它是从面板同源提供的，等于给自己开了
 *   一个 XSS 口子；nosniff 也挡不住 SVG 里内联的脚本。
 */

const ASSET_DIR_NAME = 'assets'

/** 16 进制 16 位 + 白名单扩展名。路由拿它当白名单校验，同时挡住 ../ 穿越 */
const NAME_RE = /^[a-f0-9]{16}\.(png|jpg|gif|webp|bmp)$/

const EXT_OF_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/x-ms-bmp': 'bmp',
}

const MIME_OF_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
}

/** 单张图上限。和 readBody 的默认上限分开：这里是图片，可以放宽一点 */
const ASSET_MAX_BYTES = 8 * 1024 * 1024

function assetDirOf(dataDir) {
  return path.join(dataDir, ASSET_DIR_NAME)
}

function isAssetName(name) {
  return typeof name === 'string' && NAME_RE.test(name)
}

function contentTypeOf(name) {
  const ext = String(name || '').split('.').pop().toLowerCase()
  return MIME_OF_EXT[ext] || 'application/octet-stream'
}

/**
 * 解析 `data:image/png;base64,xxxx`。
 * 顺便把浏览器可能给的 `;charset=...` 之类的参数吃掉。
 */
function parseDataUrl(dataUrl) {
  const s = String(dataUrl || '')
  const m = /^data:([a-z0-9.+/-]+)(?:;[^,]*)?;base64,(.*)$/i.exec(s)
  if (!m) return null
  const mime = m[1].toLowerCase()
  const ext = EXT_OF_MIME[mime]
  if (!ext) return { error: `不支持的图片格式：${mime}` }
  let buf
  try {
    buf = Buffer.from(m[2], 'base64')
  } catch {
    return { error: '图片数据不是合法的 base64' }
  }
  if (!buf.length) return { error: '图片是空的' }
  if (buf.length > ASSET_MAX_BYTES) {
    return { error: `图片太大（${Math.round(buf.length / 1024)} KB，上限 ${Math.round(ASSET_MAX_BYTES / 1024)} KB）` }
  }
  return { buf, ext, mime }
}

/**
 * 落一张图。同样的内容只写一次（先看目标文件在不在）。
 * 返回 `{ name }` 或 `{ error }` —— 不抛错，调用方统一按 error 回 400。
 */
function saveAsset(dataDir, dataUrl) {
  const parsed = parseDataUrl(dataUrl)
  if (!parsed) return { error: '不认识的图片数据（要 data:image/...;base64,...）' }
  if (parsed.error) return { error: parsed.error }

  const hash = crypto.createHash('sha256').update(parsed.buf).digest('hex').slice(0, 16)
  const name = `${hash}.${parsed.ext}`
  const dir = assetDirOf(dataDir)
  const file = path.join(dir, name)
  try {
    fs.mkdirSync(dir, { recursive: true })
    if (!fs.existsSync(file)) {
      // 先写临时名再 rename：并发两张一样的图时，后到的 rename 覆盖前一份，
      // 内容相同所以无害；但绝不能出现「写了一半的文件被当成完整图片读走」。
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
      fs.writeFileSync(tmp, parsed.buf)
      fs.renameSync(tmp, file)
    }
  } catch (e) {
    return { error: `存图片失败：${e.message}` }
  }
  return { name, bytes: parsed.buf.length, mime: parsed.mime }
}

/** 读一张图；不存在返回 null（路由据此回 404，而不是 500） */
function readAsset(dataDir, name) {
  if (!isAssetName(name)) return null
  const file = path.join(assetDirOf(dataDir), name)
  try {
    const st = fs.statSync(file)
    if (!st.isFile()) return null
    return { buf: fs.readFileSync(file), size: st.size, mtimeMs: st.mtimeMs }
  } catch {
    return null
  }
}

/**
 * 从一段富文本里挑出它引用了哪些图。
 *
 * 认两种写法，都是为了「手写/粘贴也能用」：
 *   ![说明](asset:abc123.png)      —— 渲染器产出的规范写法
 *   asset:abc123.png               —— 直接贴名字（少数情况，渲染时也认）
 * 注意别把 `asset:` 前面紧跟 `]` 的情况算两遍：用 set 天然去重。
 */
function usedAssets(text) {
  const out = new Set()
  const s = String(text || '')
  const re = /asset:([a-f0-9]{16}\.(?:png|jpg|gif|webp|bmp))/gi
  let m
  while ((m = re.exec(s))) out.add(m[1])
  return out
}

/**
 * 把库里所有条目引用到的图名收成一个集合。导出要按它打包。
 */
function referencedAssets(items) {
  const out = new Set()
  for (const it of Array.isArray(items) ? items : []) {
    for (const name of usedAssets(it && it.target)) out.add(name)
  }
  return out
}

/**
 * 清掉没有任何条目引用的图。**只在显式调用时跑**，不在每次保存时跑 ——
 * 用户可能刚删掉一个条目、下一秒又「撤销」把它加回来（导入备份），
 * 那时候自动清理已经把图删了，回来的是个破图。
 */
function sweepAssets(dataDir, items) {
  const keep = referencedAssets(items)
  const dir = assetDirOf(dataDir)
  let entries = []
  try {
    entries = fs.readdirSync(dir)
  } catch {
    return { removed: 0, kept: keep.size, bytes: 0 }
  }
  let removed = 0
  let bytes = 0
  for (const name of entries) {
    if (keep.has(name)) continue
    if (!isAssetName(name)) continue
    const file = path.join(dir, name)
    try {
      bytes += fs.statSync(file).size
      fs.unlinkSync(file)
      removed += 1
    } catch { /* 删不掉就留着，不影响别的 */ }
  }
  return { removed, kept: keep.size, bytes }
}

/** 目录里现有多少张图、占多大。面板上那句「共 N 张图」用它 */
function assetStats(dataDir) {
  const dir = assetDirOf(dataDir)
  let names = []
  try {
    names = fs.readdirSync(dir).filter(isAssetName)
  } catch {
    return { count: 0, bytes: 0 }
  }
  let bytes = 0
  for (const name of names) {
    try { bytes += fs.statSync(path.join(dir, name)).size } catch { /* 忽略 */ }
  }
  return { count: names.length, bytes }
}

// ─── src/host/browser-bookmarks.js ───────────────────────────────
/**
 * 浏览器书签的磁盘那一半：找 profile、读书签、以及「这个文件是不是浏览器的书签文件」。
 *
 * 和 `core/browsers.js` 的分工：那边是纯函数（解析 JSON、生成 HTML，能在 node 里
 * 直接测），这边所有碰 `fs` 的事都收在这里，方便单独看「它到底会碰哪些路径」。
 *
 * 三条硬约束，写在最前面免得后面忘：
 *
 *   1. **只读**。`Bookmarks` 里有 `checksum`，浏览器运行时还会整份重写；
 *      替它维护内部格式，一次算错就是用户书签全没。导回浏览器只走 HTML。
 *   2. **只认已知位置**。不递归搜盘 —— 搜出来的 profile 目录可能是旧备份、
 *      可能是别的软件冒充的，导进去全是重复，而且搜盘本身会卡住面板。
 *   3. **读失败要能说人话**。浏览器正在跑时文件可能是共享读（能读），也可能
 *      真的被锁住（EBUSY/EPERM）。这时候要告诉用户「先关掉浏览器再试」，
 *      而不是甩一个 `EBUSY`。
 */

const BOOKMARKS_FILE = 'Bookmarks'
const MAX_BYTES = 64 * 1024 * 1024 // 573 条网址的文件才 256 KB；64 MB 已经远超正常，防呆

const exists = (p) => {
  try {
    return fs.existsSync(p)
  } catch {
    return false
  }
}

const statOf = (p) => {
  try {
    return fs.statSync(p)
  } catch {
    return null
  }
}

const readDir = (p) => {
  try {
    return fs.readdirSync(p)
  } catch {
    return []
  }
}

/**
 * 从 `Local State` 里取 profile 的显示名。
 *
 * 为什么要这个：`Profile 1` / `Profile 2` 这种编号，用户根本不知道哪个是自己常用的
 * 那个。`Local State` 的 `profile.info_cache[<dir>].name` 就是浏览器界面上显示的名字
 * （本机实测是「用户1 / 用户2 / 用户3」）。取不到就回落到目录名，不能因此报错。
 */
function readProfileNames(userDataDir) {
  const file = path.join(userDataDir, 'Local State')
  const out = {}
  if (!exists(file)) return out
  const st = statOf(file)
  if (!st || st.size > MAX_BYTES) return out
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    const cache = j && j.profile && j.profile.info_cache
    if (!cache || typeof cache !== 'object') return out
    for (const key of Object.keys(cache)) {
      const name = cache[key] && typeof cache[key].name === 'string' ? cache[key].name.trim() : ''
      if (name) out[key] = name
    }
  } catch {
    /* Local State 坏了不该影响找 profile —— 名字只是锦上添花 */
  }
  return out
}

/**
 * 扫一遍这台机器上所有能找到的 Chromium 系 profile。
 *
 * @param {{ platform: string, home: string, sources?: any[] }} opt
 */
function scanBrowserProfiles(opt) {
  const platform = String(opt.platform || process.platform)
  // home 能显式传进来：测试里挂一个假的 DSH_HOME 更安全，
  // 也更方便验「我们造的那几个 profile 到底找没找到」。
  const home = String(opt.home || os.homedir() || '')
  const sources = Array.isArray(opt.sources) && opt.sources.length ? opt.sources : BROWSER_SOURCES

  const sourceRows = []
  const profiles = []

  for (const src of sources) {
    const dirs = sourceDirs(src, platform, home)
    let found = false
    for (const dir of dirs) {
      if (!exists(dir)) continue
      found = true
      const names = readProfileNames(dir)
      for (const sub of readDir(dir)) {
        const file = path.join(dir, sub, BOOKMARKS_FILE)
        if (!exists(file)) continue
        const st = statOf(file)
        if (!st) continue
        profiles.push({
          browser: src.id,
          browserLabel: src.label,
          // 目录名是稳定的（浏览器自己认这个），显示名只用于给人看
          profile: sub,
          profileName: names[sub] || '',
          file,
          exists: true,
          bytes: st.size,
          mtimeMs: st.mtimeMs,
          // 同目录的 `.bak` 是浏览器自己留的上一版。主文件读不出来时的唯一退路。
          hasBackup: exists(file + '.bak'),
        })
      }
    }
    sourceRows.push({ id: src.id, label: src.label, dirs, found })
  }

  // 条目多的排前面 —— 用户点这个入口，几乎总是想导最常用的那个 profile
  profiles.sort((a, b) => b.bytes - a.bytes || (a.profile < b.profile ? -1 : 1))
  return { sources: sourceRows, profiles }
}

/**
 * 读一个 profile 的书签。返回解析结果 + 是否退到了 `.bak`。
 *
 * 主文件读不出来 / 解析不了时才试 `.bak`：那是浏览器自己留的上一版，
 * 可能是几分钟前的状态，但总比什么都没有强 —— 而且会明确告诉用户用的是哪份。
 */
function readProfileBookmarks(file) {
  const target = String(file || '')
  if (!target) return { ok: false, error: '没有指定要读哪个文件' }

  const attempts = [
    { p: target, from: 'main' },
    { p: target + '.bak', from: 'backup' },
  ]
  let lastError = null
  let locked = false

  for (const a of attempts) {
    const st = statOf(a.p)
    if (!st) continue
    if (st.size > MAX_BYTES) {
      lastError = '这个书签文件大得不像话（' + Math.round(st.size / 1024 / 1024) + ' MB），没敢读'
      continue
    }
    let text = ''
    try {
      text = fs.readFileSync(a.p, 'utf8')
    } catch (e) {
      const code = e && e.code ? String(e.code) : ''
      if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
        locked = true
        lastError = '浏览器正锁着这个文件，先把浏览器完全关掉再试一次'
      } else {
        lastError = '读不了这个文件：' + (e && e.message ? e.message : code)
      }
      continue
    }
    const parsed = parseBookmarksJsonText(text)
    if (!parsed.ok) {
      // 主文件不像是书签 JSON（可能正在被写到一半）→ 交给下一轮的 .bak
      lastError = parsed.error === 'empty' ? '这个书签文件是空的' : '这个文件不像是浏览器的书签文件'
      continue
    }
    const tree = bookmarksJsonToTree(parsed.json)
    return { ok: true, from: a.from, tree, bytes: st.size }
  }

  if (locked && !lastError) lastError = '浏览器正锁着这个文件，先把浏览器完全关掉再试一次'
  return { ok: false, error: lastError || '这个位置没有书签文件（可能浏览器还没建过书签）' }
}

// ─── src/host/audit-log.js ───────────────────────────────────────
/**
 * 特权操作的留痕（append-only JSONL）。STANDARD §3.7.1 要求对「任意代码执行 /
 * shell / HTTP 写 / patch·profile·package.json 重写 / 改官方文件」这五类做四件套：
 * **auth + 显式确认 + 回滚 + 审计**。本插件三件齐（`requestRejection` 鉴权、
 * `confirmBox` 确认、导入前写 `backups/`），**审计一直缺**：打开器被改过、
 * 某个条目被「打开」过几十次、导入覆盖了多少条 —— 全靠 console 那几行，
 * 进程一重启就没了。用户来问「昨天那个打开方式是谁加的」时手上什么都没有。
 *
 * 为什么是 JSONL 而不是又一个 state 字段：这个文件的第一用途是「人去看」和
 * 「事后 grep」，追加写比 schema 迁移便宜；而且它不能和 state.json 共用一个
 * 文件 —— 那个文件的每次保存都会整份重写，混进来会把审计冲掉。
 *
 * 为什么拆成几个小工厂：`code-quality` 盯「超过 150 行的函数」，一个函数
 * 写完 160 行直接判红。拆的是「写 / 轮转 / 读」三件本来就能分开说清的事。
 */

/** 默认保留行数。超出后只保留最近一半 + 一条轮转标记。 */
const AUDIT_MAX_LINES = 2000
/** 轮转时保留的行数（最近的那一段）。 */
const AUDIT_KEEP_LINES = 1000
/** 轮转标记的 action 名。读的时候据此判断「文件被重写过」。 */
const AUDIT_ROTATE = '__rotate__'

/**
 * 哪些动作算「特权操作」。
 *
 * 判据不是「它会不会写盘」，而是「它能不能让用户的机器做点什么，或者
 * 不可逆地盖掉用户已有的东西」：
 *   · open / reveal —— 拉起用户配置里的任意程序或资源管理器，是代码执行面；
 *   · pick          —— 弹系统文件对话框，会短暂阻塞宿主；
 *   · import/apply / import —— 唯一「外部数据直接进来」的入口，会覆盖条目。
 * `settings` / `filter` / `export` 不进来：它们只动本插件自己的偏好或读。
 */
const PRIVILEGED = new Set(['open', 'reveal', 'pick', 'import/apply', 'import'])

/** 读整个文件并按行切开。文件不存在时返回空数组（第一次写之前是正常的）。 */
function readLines(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.length > 0)
  } catch {
    return []
  }
}

/** 解析一行；坏行返回 null（调用方负责把它记进 `tornLines`）。 */
function parseLine(line) {
  try {
    const v = JSON.parse(line)
    return v && typeof v === 'object' ? v : null
  } catch {
    return null
  }
}

/**
 * 轮转：只留最近 keepLines 行，并在开头写一条轮转标记。
 *
 * 标记里带 `fromSeq` —— 读的时候「首条 seq 跳变且没有轮转标记」就能判定成
 * 「这个文件被别人重写过」，而不是我们自己轮转的（§3.5.3 要求增量统计能
 * 发现日志被重写/截短；只看行数变少不够，轮转也会让行数变少）。
 */
function rotateFile(file, keepLines, seq) {
  const lines = readLines(file)
  if (lines.length <= keepLines) return { rotated: false }
  const kept = lines.slice(lines.length - keepLines)
  const firstKept = parseLine(kept[0])
  const marker = JSON.stringify({
    seq,
    at: new Date().toISOString(),
    action: AUDIT_ROTATE,
    fromSeq: firstKept && typeof firstKept.seq === 'number' ? firstKept.seq : null,
    kept: keepLines,
  })
  try {
    // 轮转是「整份重写」，必须走原子写（同目录临时文件 → fsync → rename）。
    // 不自己拼 tmp + rename：那只是「目录项换了个指针」，内容没落盘，断电后
    // 审计文件会变成半截 —— 而它恰好是唯一能说清发生什么的东西。
    writeTextAtomic(file, marker + '\n' + kept.join('\n') + '\n')
  } catch (err) {
    console.warn('[resource-nav] 审计日志轮转失败：' + (err && err.message ? err.message : String(err)))
    return { rotated: false }
  }
  return { rotated: true }
}

/**
 * 读最近的记录。
 *
 * `stats.torn` 是解析失败的坏行条数（进程被杀在写一半时会出现），
 * `tornLines` 保留它们的前 120 字符 —— **坏行不丢**，否则「审计文件坏了」
 * 这件事会被读路径静默抹平。
 */
function readFrom(file, state, limit) {
  const lines = readLines(file)
  const entries = []
  const tornLines = []
  for (const line of lines) {
    const rec = parseLine(line)
    if (rec) entries.push(rec)
    else tornLines.push(line.slice(0, 120))
  }
  const rotations = entries.filter((e) => e.action === AUDIT_ROTATE).length
  const stats = {
    file,
    lines: lines.length,
    records: entries.length,
    firstSeq: entries.length ? entries[0].seq : 0,
    lastSeq: entries.length ? entries[entries.length - 1].seq : 0,
    rotations,
    torn: tornLines.length,
    tornLines,
    rewritten: false,
    shrunk: false,
  }
  const last = state.lastStats
  if (last) {
    const jumped = stats.firstSeq > last.firstSeq
    if (jumped && rotations === last.rotations) stats.rewritten = true
    if (stats.lines < last.lines && rotations === last.rotations && !jumped) stats.shrunk = true
  }
  state.lastStats = { lines: stats.lines, firstSeq: stats.firstSeq, rotations }

  const n = Number(limit) > 0 ? Number(limit) : 100
  return { entries: entries.slice(Math.max(0, entries.length - n)), stats }
}

/** seq 从磁盘上接着数，不重置 —— 否则重启之后同一条记录会有两个 seq。 */
function currentSeq(state, file) {
  if (state.seq !== null) return state.seq
  let max = 0
  for (const line of readLines(file)) {
    const rec = parseLine(line)
    if (rec && typeof rec.seq === 'number' && rec.seq > max) max = rec.seq
  }
  state.seq = max
  return max
}

/**
 * 追加一条。
 *
 * `entry.action` 必填（没有它这条记录事后无法归类），其余字段随意。
 * 返回写入的那条（含分配好的 seq 与 at），失败返回 null。
 */
function appendTo(file, state, maxLines, keepLines, entry) {
  const src = entry && typeof entry === 'object' ? entry : { action: String(entry || '') }
  const before = readLines(file).length
  state.seq = currentSeq(state, file) + 1
  const rec = Object.assign({}, src, {
    seq: state.seq,
    at: new Date().toISOString(),
    action: String(src.action || 'unknown'),
  })

  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    // 追加一行。单进程、单行、小于 PIPE_BUF 的 append 在 Windows 与 POSIX 上
    // 都是原子的；这里不引 writeTextAtomic（那是「整份重写」才需要的）。
    fs.appendFileSync(file, JSON.stringify(rec) + '\n', 'utf8')
  } catch (err) {
    // 审计失败不能把业务操作弄挂 —— 但要有痕迹，否则「审计悄悄坏了」比没有更糟。
    console.warn('[resource-nav] 审计日志写入失败：' + (err && err.message ? err.message : String(err)))
    return null
  }

  if (before + 1 > maxLines) rotateFile(file, keepLines, state.seq)
  return rec
}

/**
 * 创建一个审计日志对象。
 *
 * @param {{file:string, maxLines?:number, keepLines?:number}} opts
 */
function createAuditLog(opts = {}) {
  const file = String(opts.file || '')
  const maxLines = Number(opts.maxLines) > 0 ? Number(opts.maxLines) : AUDIT_MAX_LINES
  const keepLines = Number(opts.keepLines) > 0 ? Number(opts.keepLines) : AUDIT_KEEP_LINES
  // 内存里只记「上次读到什么样 + 分配过最大 seq」，两个都是进程内的临时态。
  const state = { seq: null, lastStats: null }

  return {
    file,
    append: (entry) => appendTo(file, state, maxLines, keepLines, entry),
    read: (limit = 100) => readFrom(file, state, limit),
    /** 只给测试用：把内存里的状态清掉，模拟「换了个进程」。 */
    _reset() {
      state.seq = null
      state.lastStats = null
    },
    stats() {
      return readFrom(file, state, 0).stats
    },
  }
}

/**
 * 只保留「能事后回答是谁干了什么」的那几个标量。
 *
 * 有意**不记录内容**：请求体里可能是用户的整份资源库（导入），把它写进
 * 审计文件等于把数据抄一遍，而且文件会瞬间涨到几十 MB。这里只留计数。
 */
function summarizeTarget(body) {
  if (!body || typeof body !== 'object') return null
  const out = {}
  if (typeof body.id === 'string') out.id = body.id.slice(0, 80)
  if (typeof body.kind === 'string') out.kind = body.kind.slice(0, 24)
  if (typeof body.type === 'string') out.type = body.type.slice(0, 24)
  if (typeof body.mode === 'string') out.mode = body.mode.slice(0, 16)
  if (Number.isInteger(body.openerIndex)) out.openerIndex = body.openerIndex
  if (body.dryRun === true) out.dryRun = true
  const doc = body.doc || body.state
  if (doc && typeof doc === 'object') {
    if (Array.isArray(doc.items)) out.items = doc.items.length
    if (Array.isArray(doc.nodes)) out.nodes = doc.nodes.length
  }
  if (Array.isArray(body.nodeIds)) out.nodeIds = body.nodeIds.length
  if (Array.isArray(body.itemIds)) out.itemIds = body.itemIds.length
  return Object.keys(out).length ? out : null
}

/**
 * 「是谁」。
 *
 * 这个插件的鉴权只有一道 cookie（`connection.requestRejection`），拿不到
 * 用户名；所以「是谁」只能落到「从哪来的」：loopback 还是局域网。
 * 刻意**不记 IP**：本机跑的场景里它恒为 127.0.0.1，写进去只是噪音，
 * 而一旦被反代，IP 也可能是代理的 —— 记一个不说明任何事的字段，
 * 会让人误以为审计回答了「谁」这个问题。
 */
function actorOf(req) {
  let host = ''
  try {
    host = String((req && req.headers && req.headers.host) || '')
  } catch { host = '' }
  const authority = host.replace(/:\d+$/, '')
  const loopback =
    authority === '127.0.0.1' || authority === 'localhost' || authority === '[::1]' || authority === '::1'
  return loopback ? 'local' : 'remote'
}

// ─── src/host/self-guard.js ──────────────────────────────────────
/**
 * 插件自保护：不让本插件里逃出去的异步错误带走整个 DSH。
 *
 * 为什么需要（2026-11-19 的真实事故）：
 *   集合里的 dsh-context 在 catch 分支里写 `ctx.logger.warn(...)`，而当时
 *   沙箱没提供 logger → 那句自己抛 TypeError → 这个 Promise 没人 catch
 *   → 进程级 unhandledRejection → dsh-app-boot 的 installFailLoud() 里
 *   onRejection → report() → proc.exit(1)。用户的感受是「一进去整个 DSH 就退出」。
 *   崩溃日志原文：
 *     dsh: fatal load failure: TypeError: Cannot read properties of undefined
 *       (reading 'warn')  at .../dsh-context/lib/index.js:32:21495
 *
 *   DSH 内核的逻辑（app.asar 里 installFailLoud）是刻意的：任何未捕获异常都
 *   直接退出，不做「带病运行」。插件既然跑在宿主进程里，就有义务自己兜住
 *   属于自己的那部分错误 —— 否则一个拼错的服务名就能让用户丢掉整个会话。
 *
 * 边界（很重要）：
 *   · 只吞**堆栈指向本插件目录**的错误。别人的错误一律原样抛回去，
 *     不能替 DSH 或别的插件做决定。
 *   · 拿不到堆栈时按「可能是自己的」处理（和 crash-guard 的取舍一致：
 *     宁可多记一条日志，也不要因为判不出来就放它去杀进程）。
 *   · 这不是隔离。内存泄漏、死循环、改全局状态仍然会影响 DSH。
 */

/** 把路径归一成可以互相比较的形状（盘符大小写、分隔符、URL 编码都要抹平） */
function norm(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/^file:\/\/\/?/i, '')
    .replace(/%20/gi, ' ')
    .toLowerCase()
}

/**
 * 这条错误的堆栈里有没有本插件的文件？
 * @param {unknown} err
 * @param {string} pluginDir 本插件根目录（绝对路径）
 */
function looksLikeMine(err, pluginDir) {
  const stack = err && err.stack ? String(err.stack) : ''
  const hint = norm(pluginDir)
  // 没有堆栈、或者没有自己的路径可比 —— 保守认定为「可能是自己的」。
  // 反过来（当成别人的）会让它冒到进程级，代价是整个 DSH 退出。
  if (!stack || !hint) return true
  return norm(stack).includes(hint)
}

/**
 * 造两个处理器（不挂到进程上）。
 *
 * 单独拆出来是为了可测：`process.emit('uncaughtException', ...)` 会连带
 * 喂给 node:test 自己的进程级监听器，把整个测试进程标记成失败 —— 那种
 * 测试既验不了东西，又会污染别的用例。所以逻辑放在这里，挂载在
 * installSelfGuard 里做。
 *
 * @param {object} opts
 * @param {string} opts.pluginDir 本插件根目录
 * @param {(err: unknown, type: string) => void} [opts.onError] 记账用
 */
function makeGuard(opts = {}) {
  const { pluginDir, onError } = opts
  if (!pluginDir) throw new Error('installSelfGuard 需要 pluginDir')

  const handler = (type) => (err) => {
    if (!looksLikeMine(err, pluginDir)) throw err
    // 走到这里说明是我们自己的锅。记一笔，把请求/定时器丢掉，但进程继续活。
    try {
      const msg = err && (err.message || String(err))
      console.error('[dsh-resource-nav] 拦住一个本插件逃出来的 ' + type + '（已忽略，DSH 继续运行）：' + msg)
      if (typeof onError === 'function') onError(err, type)
    } catch {
      /* 记账本身炸了也不能再抛 —— 那会把刚才吞掉的错误又还给进程 */
    }
  }

  return { onException: handler('uncaughtException'), onRejection: handler('unhandledRejection') }
}

/**
 * 同一个插件目录只挂一对监听器，多个 apply / 多次 mount 共享，按引用计数摘除。
 *
 * 为什么必须共享（实测踩到的）：
 *   测试里每 mount 一次 Panel 就 apply 一次，各自挂一对监听器 ——
 *   跑到第 6 个用例就冒出
 *     MaxListenersExceededWarning: 11 uncaughtException listeners added to [process]
 *   真实宿主里虽然每次卸载都用 ctx.effect 摘掉，但热重载时「新的 apply 早于
 *   旧的 dispose」是常态（模块图换掉的那一刻两条路径都在跑）。监听器一多，
 *   同一个错误会被记好几次账，摘除也会互相踩。
 *
 * 共享之后：第一个要装上，最后一个摘掉，中间的都是加计数。
 *
 * @type {Map<string, {count: number, onException: Function, onRejection: Function, onError: Set<Function>}>}
 */
const mounted = new Map()

function keyOf(pluginDir) {
  return norm(pluginDir)
}

/**
 * 装上进程级兜底。返回一个卸载函数 —— 必须交给 ctx.effect，
 * 否则插件卸载后监听器留在进程里，会一直吃别人的错误。
 *
 * @param {object} opts
 * @param {string} opts.pluginDir 本插件根目录
 * @param {(err: unknown, type: string) => void} [opts.onError] 记账用
 */
function installSelfGuard(opts = {}) {
  const { pluginDir, onError } = opts
  if (!pluginDir) throw new Error('installSelfGuard 需要 pluginDir')

  const key = keyOf(pluginDir)
  let entry = mounted.get(key)

  if (!entry) {
    // 记账函数做成扇出：同一个目录可能被多个 apply 同时装着，
    // 每个都想记自己那一笔，但进程上只该有一对监听器。
    const sinks = new Set()
    const guard = makeGuard({
      pluginDir,
      onError: (err, type) => {
        for (const fn of sinks) {
          try {
            fn(err, type)
          } catch {
            /* 一个记账者炸了不该连累别的，见 makeGuard 同样的取舍 */
          }
        }
      },
    })
    entry = { count: 0, guard, sinks }
    process.on('uncaughtException', guard.onException)
    process.on('unhandledRejection', guard.onRejection)
    mounted.set(key, entry)
  }

  entry.count += 1
  if (typeof onError === 'function') entry.sinks.add(onError)

  let removed = false
  return function uninstall() {
    if (removed) return
    removed = true
    if (typeof onError === 'function') entry.sinks.delete(onError)
    entry.count -= 1
    if (entry.count > 0) return
    // 最后一个走了才摘 —— 中间的卸载只减计数，不动进程
    process.removeListener('uncaughtException', entry.guard.onException)
    process.removeListener('unhandledRejection', entry.guard.onRejection)
    mounted.delete(key)
  }
}

/** 仅供测试：当前挂着几对监听器 */
function mountedGuardCount() {
  return mounted.size
}

// ─── src/host.js ─────────────────────────────────────────────────
/**
 * dsh-resource-nav —— 后端入口。
 *
 * 路由前缀 /resource-nav。前端用相对路径 `resource-nav/state` 调回来
 * （集合的代理就是靠前端 bundle 里第一段字面量去做前缀探测的，
 *  写成 `/state` 会在集合里 404）。
 *
 * 这里只做三件事：读改写存档、算候选打开方式、执行打开。
 * 业务规则全在 src/core/ 的纯函数里，这样 `node --test` 几十毫秒就能验完。
 */

export const name = 'dsh-resource-nav'
export const ROUTE = '/resource-nav'

/**
 * 本插件的根目录。自保护要拿它去比对崩溃堆栈里是不是自己的文件，
 * 所以必须在模块加载期就算准 —— 到 apply 里再算也可以，但 import.meta.url
 * 是常量，没有理由拖到后面。
 */
const PATH_OF_THIS_PLUGIN = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

/**
 * 插件自身的版本号，从 package.json 读。
 *
 * 为什么不在代码里写死：这里曾经写死 `0.1.0`，而 package.json 已经走到
 * 1.0.1 —— 于是 `/meta` 报的版本和实际装的版本对不上，排查「装的是哪一版」
 * 时会被它直接带沟里（升级完还以为没生效）。版本号只有一个来源。
 *
 * 读不到就退回 'unknown'：打包漏了文件、磁盘权限之类都不该让 /meta 整个挂掉，
 * 那会让最简单的健康检查变成 500。
 */
let pluginVersion
function versionOfThisPlugin() {
  if (pluginVersion !== undefined) return pluginVersion
  try {
    const v = JSON.parse(fs.readFileSync(path.join(PATH_OF_THIS_PLUGIN, 'package.json'), 'utf8')).version
    pluginVersion = typeof v === 'string' && v.trim() ? v.trim() : 'unknown'
  } catch {
    pluginVersion = 'unknown'
  }
  return pluginVersion
}

/* ---------------- HTTP 小工具 ---------------- */

function sendJson(res, code, body) {
  const text = JSON.stringify(body)
  res.statusCode = code
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(text)
}

function readBody(req, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limit) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw.trim()) return resolve({})
      try {
        const parsed = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw)
        // 审计要在「路由不知道 body 长什么样」的地方也能写，所以在这里留一份。
        // 用 WeakMap 而不是改函数签名：handler 里有十几处 `readBody(req)`，
        // 挨个加参数既吵又容易漏，漏一个就少一条审计。
        try { BODY_SEEN.set(req, parsed) } catch { /* req 不是对象也就算了 */ }
        resolve(parsed)
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

/** readBody 看过的请求体（只为了审计留痕，不参与业务） */
const BODY_SEEN = new WeakMap()

/**
 * 把 `req.url` 归一化成「去掉前缀之后的路由名」。
 *
 * 两种宿主给进来的 req.url 形状不一样：
 *   · 独立装在 DSH：/resource-nav/state   （带完整前缀）
 *   · 集合里跑：   /resource-nav/state  也一样 —— 集合会把 req.url 改写成
 *     「插件注册的路由前缀 + 剩余路径」再调 handler（见 workbench-hub 的
 *     src/hub/service.js handleByOwnHost）。
 * 所以统一在两边都剥一次自己的前缀，剩下的当路由名。少剥这一层，集合里
 * 所有接口都会 404（错误信息是「没有这个接口：resource-nav/state」）。
 */
function routeNameOf(url) {
  return url.pathname
    .replace(/^\/+/, '')
    .replace(new RegExp('^' + ROUTE.replace(/^\/+/, '') + '/?'), '')
    .replace(/\/+$/, '')
}

/** 鉴权：独立装在 DSH 时 connection 会验 cookie；在集合里集合已经验过了 */
export function requestRejection(ctx, req) {
  const connection = ctx.get('connection')
  if (typeof connection?.requestRejection !== 'function') return 403
  return connection.requestRejection({ headers: req.headers })
}

/**
 * 新宿主（DSH >= 0.3）的鉴权约定与旧版不同：
 *   · `connection.requestRejection` 已经移除（官方 upgrade-guide 明说改走 WebServer 路由的
 *     `auth` 声明）；路由默认 `required`，应用前由宿主自己验 cookie / Host-Origin；
 *     有 `auth` 函数时宿主问它每个请求要 `anonymous` 还是 `required`；
 *   · 放行后 handler 的第三个参数 `peer` 就是已认证身份（匿名路由可能没有）。
 *
 * 旧宿主（0.2.x 及更早）的 register 不认识 `auth` 字段，多传会被忽略，
 * 所以这里只在「没有 requestRejection 的新宿主」上切换到新契约。
 */
function hasLegacyAuth(ctx) {
  try {
    return typeof ctx.get('connection')?.requestRejection === 'function'
  } catch {
    return false
  }
}

/* ---------------- 打开 ---------------- */

/**
 * 执行一个打开计划。
 * 刻意用 execFile（参数数组、不过 shell）：路径里的空格、& 、中文都不用转义，
 * 也不会因为拼接字符串被注入。
 *
 * 这里踩过一个很贵的坑：原来写的是
 *   execFile(plan.file, plan.args, { windowsHide: false, timeout: 15_000 }, cb)
 * 结果「用插件打开的应用，过一会儿自己关了」。
 * 原因是 timeout 到点后 Node 会 **杀掉这个子进程**；而用户点开的
 * 记事本 / Chrome / 某个 exe 恰好就是这个子进程（没 detach 的时候它是直系子节点）。
 * 应用本身没问题，是我们的超时把它收了。
 *
 * 所以真正的打开一律 detached + stdio:'ignore' + unref()：
 *   - detached：脱离父进程的进程组，父进程退出/被杀都不连累它
 *   - stdio:'ignore'：不占管道。留着管道的话，子进程写满缓冲区会被阻塞，
 *     而且父进程一退出管道就断，应用可能跟着收到 EPIPE
 *   - unref()：不让 Electron 的宿主进程为了等它而拖着不退
 * 唯一保留 timeout 的是「探测性」调用（dryRun 不执行；这里没有别的探测）。
 */
/**
 * 给「打开用户程序」这一步算出 execFile 的选项。
 *
 * 单独抽出来是为了**能被测试钉住**：这段全是「一个布尔写错的差别」，
 * 而它只有在真跑子进程时才看得出来 —— 变异检查实测过，
 * `if (plan.verbatim)` 改成 `if (false)` 时整套测试仍然全绿。
 * 抽成纯函数之后，测试可以直接断言四个字段，不用起任何进程。
 *
 * @param {object} plan buildOpenPlan 的产物
 * @returns {object} 交给 execFile 的 options
 */
export function spawnOptionsFor(plan) {
  // windowsHide 必须是 false —— 这里打开的是**用户自己的程序**，其中
  // cmd.exe / powershell.exe 是控制台程序。windowsHide:true 会给子进程
  // 加 CREATE_NO_WINDOW：进程**确实起来了**，但没有窗口、没有控制台，
  // 用户看到的是「点了没反应」。而 tasklist 里能看到它、exit 也正常，
  // 所以这 bug 从进程层面完全看不出来。
  //
  // env 用 userProgramEnv() 而不是 minimalChildEnv()：用户点开的可能是
  // `nacos.bat`，它第一行就查 `%JAVA_HOME%\bin\java.exe`，还依赖
  // 一大堆 java / maven / git 的变量。给最小白名单 = 静默坏掉。
  // 真 bug（2026-12-09 实测，用户原话「目录/项目使用 git-bash 和 powershell 还是打不开」）：
  //
  // `detached: true` 在 Windows 上等价于 DETACHED_PROCESS —— 子进程**不继承**父进程
  // 的控制台，也**不会被分配新的**。控制台程序（cmd / powershell / bash / pwsh）
  // 于是拿到一个**隐藏**控制台：进程活着、cwd 也对、能执行，但用户屏幕上什么都不出现。
  // 实测：同一份 powershell，detached 时 GetConsoleWindow 得到一个 handle 但
  // IsWindowVisible=false；换成 `cmd /c start ""` 才拿到可见窗口。
  //
  // 所以这里**不能再用 detached 拉控制台程序**。修法见 terminalLaunch()：
  // 用 `cmd /c start "" /D "<dir>" <prog> <args>` 把窗口要回来。
  //
  // 非控制台程序（记事本、VSCode、浏览器…）不需要这个 —— 它们自己有 GUI，
  // detached 只影响控制台分配，对它们是有利的（不拖住宿主）。
  // needsConsole 的那一支（已被 consoleLaunch 改写成 `cmd /c start "" …`）
  // **不能再带 detached**。
  //
  // 这是「用 git-bash / powershell 打开目录还是打不开」的第二个根因：
  // consoleLaunch 把计划换成了 `cmd /c start`，但这里仍然无条件 detached:true —
  // 于是连那层 cmd.exe 自己都是 DETACHED_PROCESS（不分配控制台），
  // `start` 只能在那个隐藏的控制台里造窗口，用户屏幕上依然什么都不出现。
  //
  // 反过来才对：宿主（Electron）本来没有控制台，不带 DETACHED_PROCESS 时
  // Windows 会给 cmd.exe **新分配一个**可见控制台，`start` 再由它派生目标窗口。
  // 带 stdio:'ignore' 已经足够让我们不持有管道、不必等它退出。
  const needsWindow = Boolean(plan && plan.needsConsole)
  const opts = {
    windowsHide: false,
    detached: !needsWindow,
    stdio: 'ignore',
    // launchEnv 要和用户程序环境合并，不能二选一：前者只装「这次 start 要展开的
    // 那几个路径」，后者是「用户程序能跑起来所需的整台机器环境」。丢掉任何一边
    // 都会静默坏 —— 丢 launchEnv 是路径展开成空，丢 userProgramEnv 是 nacos.bat
    // 找不到 %JAVA_HOME% 直接 EXIT /B 1。
    env: { ...userProgramEnv(), ...((plan && plan.launchEnv) || {}) },
  }
  // 命令类型要 verbatim：命令文本里的引号必须原样到达 shell。
  // 不加的话 Node 会把 `"` 转义成 `\"`，cmd.exe 不认，报
  // 「文件名、目录名或卷标语法不正确」（见 openplan.js cmd 分支的实测记录）。
  // 只认 plan 自己标的这个标志 —— 路径类型的参数**需要**那层自动引号。
  if (plan && plan.verbatim) opts.windowsVerbatimArguments = true
  // 「在这个目录开终端」：cwd 才是正确表达。路径本身不进 argv（见
  // openplan.js 里 isTerminal / terminalArgs 的注释）。
  if (plan && plan.cwd) opts.cwd = plan.cwd
  return opts
}

/**
 * 给 `cmd /c start` 拼参数用：带空格的参数必须自己加引号（verbatim 模式下没人替你加）。
 *
 * ★ 这里**只处理空白与引号**，不负责挡 cmd 元字符 —— 因为挡不住。
 * 元字符（`& | ^ % ( ) !`）在 cmd 的解析顺序里比引号更早生效，加引号也不安全
 * （实测：`cd /D "D:\a|b"` 仍然报「文件名、目录名或卷标语法不正确」；
 * `"D:\lit%USERNAME%dir"` 在引号内**照样**被展开成用户名）。
 * 所以真正的防线不是转义，而是**用户路径根本不进命令串** —— 见 launchEnvFor()。
 */
function quoteForCmd(s) {
  const v = String(s ?? '')
  return /[\s"]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v
}

/**
 * 计划里的用户路径 → 一组只给这次 spawn 用的环境变量，命令串里只留 `%名字%`。
 *
 * 为什么非这样不可（2026-12-10 维护者 polang233 在插件索引复核时点名要求，
 * 原话「新版请将目录作为独立参数传给终端，避免把文件夹路径拼进 shell 命令」）：
 *
 * 原来 consoleLaunch 把目录与程序路径**直接拼进** `start "" /D <目录> <程序>`。
 * 只要路径里有一个 cmd 元字符，那条命令就散了。实测（本机逐条跑过）：
 *
 *   D:\a & b\demo   → `&` 把命令切成两半，报「'h' 不是内部或外部命令」，
 *                     窗口开在别处 —— 用户看到的是「点了没反应」
 *   D:\x^y\demo     → `^` 是转义符，把后面的字符吃掉，目录不存在
 *   D:\100%cert     → 单个 `%` 侥幸活着；但成对的 `%USERNAME%` 会被展开成用户名
 *   D:\a|b          → 即使加引号也报「语法不正确」（管道符在引号外仍被解析）
 *
 * 而这些路径**是合法的**：Windows 只禁 `\ / : * ? " < > |`，`& ^ % ( ) !`
 * 全都能出现在真实的目录名里（`D:\AT&T`、`C:\100%完工` 都很常见）。
 *
 * 为什么用环境变量而不是别的路：
 *   - 实测 `cd /D "%RNV_CWD%"` / `start "" /D "%RNV_CWD%"` 八种元字符路径全部正确
 *     —— cmd 展开 `%VAR%` 得到的是**参数值**，不会再拿它去解析元字符，
 *     也不会二次展开里面的 `%`（`%RNV_CWD%` 展开出 `lit%USERNAME%dir` 时，
 *     那个 `%USERNAME%` 保持字面量）。
 *   - `windowsVerbatimArguments` 保住的是「整串原样到达 cmd」，
 *     环境变量保住的是「值不被当命令解析」，两层互补，缺一层就漏。
 *
 * 为什么不干脆不用 `start`（那就不需要拼串了）：`start` 是 Windows 上让
 * 控制台程序拿到**可见窗口**的唯一可靠办法（见 consoleLaunch 的注释），
 * 而它偏偏是 cmd 内建命令，只能走命令串。
 *
 * @param {{file?:string, args?:string[], cwd?:string|null}} plan
 * @returns {{args:string[], env:Record<string,string>}} 命令串片段 + 要注入的环境
 */
export function launchEnvFor(plan) {
  const env = {}
  const args = []
  if (plan && plan.cwd) {
    env.RNV_LAUNCH_DIR = String(plan.cwd)
    args.push('/D', '"%RNV_LAUNCH_DIR%"')
  }
  if (plan && plan.file) {
    env.RNV_LAUNCH_PROG = String(plan.file)
    args.push('"%RNV_LAUNCH_PROG%"')
  }
  for (const [i, a] of (plan && plan.args ? plan.args : []).entries()) {
    const name = 'RNV_LAUNCH_ARG' + i
    env[name] = String(a)
    args.push('"%' + name + '%"')
  }
  return { args, env }
}

/**
 * 把一个「必须看得见窗口」的计划，改写成 `cmd /c start "" /D <目录> <程序> <参数>`。
 *
 * 为什么非这样不可（2026-12-09 真机实测，用户原话「目录/项目使用 git-bash 和
 * powershell 还是打不开」）：
 *   - `detached: true` 在 Windows 上 = DETACHED_PROCESS：**既不继承父控制台，
 *     也不分配新的**。控制台程序于是拿到一个隐藏控制台 —— 进程活着、cwd 正确、
 *     命令也执行了，但屏幕上什么都不出现。用户看到的就是「点了没反应」。
 *     实测同一份 powershell：detached 时 GetConsoleWindow 有句柄但
 *     IsWindowVisible = false；走 `cmd /c start` 才变成可见。
 *   - 光把 detached 去掉**没用**：实测 detached:false 仍是隐藏窗口（宿主本身
 *     没有控制台可继承）。
 *   - `start` 必须带一个空标题 `""`，否则第一个带引号的参数会被当成窗口标题
 *     吞掉，程序根本不启动。
 *   - 目录必须用 `/D` 显式给。靠 execFile 的 cwd 不行的实测结果：`start` 用的是
 *     cmd.exe **自己**的目录，`/c` 作用域里的一切不影响它 —— 探针里 cwd 传了，
 *     子进程报回来的还是别的目录。
 *
 * @param {{file:string, args:string[], cwd?:string}} plan
 * @returns {{file:string, args:string[], verbatim:true, cwd:null}}
 */
export function consoleLaunch(plan) {
  // ★ 目录与程序路径**不进命令串**，全部经环境变量传（见 launchEnvFor 的注释）。
  // 拼进命令串时，路径里一个 `&` 就能把窗口开到别处、一个 `%USERNAME%`
  // 就能把目录变成用户名 —— 而这在界面上只表现为「点了没反应」。
  const built = launchEnvFor(plan)
  const parts = ['start', '""', ...built.args]
  // 整串一个参数 + windowsVerbatimArguments：引号必须原样到达 cmd，
  // 否则 Node 会把它们转义成 \" 然后 cmd 不认（和 cmd 类型那个坑同源）。
  //
  // needsConsole 要**继续往下传**：spawnOptionsFor 靠它决定别再带
  // DETACHED_PROCESS（见那里的注释）。原样保留的还有 cwd 的语义 ——
  // 目录已经进了 /D，但 cwd 设成 null 是为了不让 execFile 再 chdir 一次
  // 影响 cmd 自己（`start` 只用 /D）。
  //
  // launchEnv 同样是「继续往下传」的字段：spawnOptionsFor 会把它并进
  // userProgramEnv()。漏传的话命令串里的 %RNV_LAUNCH_*% 展开成空，
  // start 会把空参数当目录 —— 表现又是一次「点了没反应」。
  return {
    file: process.env.ComSpec || 'cmd.exe',
    args: ['/c', parts.join(' ')],
    verbatim: true,
    cwd: null,
    needsConsole: true,
    launchEnv: built.env,
  }
}

/**
 * 决定「真正交给 execFile 的是什么」：原计划，还是换成 `cmd /c start` 那一路。
 *
 * 为什么单独抽出来（变异检查实测）：`runPlan` 里那一行 `plan.needsConsole && …`
 * 改成 `const launch = plan`（拼好了却不用）时，整套测试**仍然全绿** ——
 * 因为没有人测「runPlan 到底走没走那条路」，只有真机点一下才知道。
 * 抽成纯函数之后，测试可以直接断言「要窗口的换成 start、不要窗口的保持原样」。
 *
 * @param {{file:string,args:string[],cwd?:string,needsConsole?:boolean}} plan
 * @param {string} [platform]  默认取 process.platform，测试时显式传
 * @returns {object} 交给 execFile 的计划
 */
export function launchFor(plan, platform = process.platform) {
  // 命令类型：先落脚本文件，再按 shell 家族拼执行参数（见 materializeCommand）
  if (plan && plan.scriptText && plan.ok) {
    const scripted = materializeCommand(plan, platform)
    // ★ 光在 scripted 上标 needsConsole **不够** —— 那只是个字段，没人读它。
    // 要真的拿到可见窗口，必须在这里就换成 consoleLaunch（`cmd /c start ""`）。
    // 这一步漏掉的后果正是用户报的「命令点了没反应」：进程起来了、命令也执行了，
    // 但窗口是隐藏的。变异检查踩过同类坑（见 launchFor 旧注释）。
    if (scripted.needsConsole && platform === 'win32') return consoleLaunch(scripted)
    return { ...scripted, verbatim: false }
  }
  if (plan && plan.needsConsole && platform === 'win32') return consoleLaunch(plan)
  return plan
}

/**
 * 命令类型：把命令写成临时脚本文件，再让 shell 去跑那个文件。
 *
 * 为什么不是把命令文本当参数传（原来就是这么干的，而且坏了）：
 * 见 core/openplan.js 里 buildCommandPlan 的长注释 —— 引号被两层转义吃掉、
 * cmd 只执行第一行、中文路径被 GBK 解读、跑完立刻关窗、以及最要命的
 * 「进程起来了但窗口不可见」。写进文件一次绕开前三个，后两个靠
 * needsConsole + 各 shell 的「留住窗口」参数。
 *
 * 每条分支都有探针背书（scripts/_probe-keep.mjs / _probe-scriptfile.mjs /
 * _probe-cmdzh4.mjs，跑完就删，结论抄在下面）：
 *   - 直接 `cmd /c 脚本.cmd`           → 命令真的执行了（文件写出 ok）
 *   - `cmd /k 脚本.cmd`  + start       → 窗口留着，命令也跑了
 *   - `powershell -NoExit -File 脚本`  → 同上
 *   - 两层 cmd 嵌套拼命令串            → 引号被吃，写出空内容（这就是被废弃的那条路）
 *
 * @param {object} plan buildCommandPlan 的产物（含 scriptText / scriptKind）
 * @param {string} scriptPath 已经落盘的脚本绝对路径
 * @param {string} [platform]
 * @returns {object} 交给 execFile 的计划
 */
export function scriptLaunchFor(plan, scriptPath, platform = process.platform) {
  const kind = plan.scriptKind
  const shell = plan.file
  const pre = plan.args || []

  // ★ 用户选了「用什么跑」= 一个终端（wt / iTerm / gnome-terminal…）：
  // 组「终端 → shell → 脚本」三层，别再写死成系统默认终端。
  // 用户原话（m41929）：「mac 和 win 也要看默认使用什么命令行工具打开之类的;
  // 看系统默认,或者系统没有默认的,你也要设置个电脑有的工具啥的;mac 的比如说
  // iterm 或者什么其他的;反正优先电脑自带的;也需要可以选择其他程序」
  // 以前这里 darwin 写死 Terminal、linux 写死 x-terminal-emulator，
  // 选了 iTerm 也还是弹 Terminal —— 等于选区没用。
  if (plan.terminal && plan.terminal.cmd) {
    return terminalLaunchFor(plan.terminal, shellInvocationFor(kind, shell, pre, scriptPath), scriptPath, platform)
  }

  if (platform === 'darwin') {
    // mac 上从 GUI 里 spawn 一个 shell 是**没有窗口**的（宿主没有 tty），
    // 所以必须借 Terminal.app 来开：`open -a Terminal <文件>` 会让 Terminal
    // 在新窗口里执行这个文件（这就是 .command 后缀的用途）。
    // 用 open 而不是 osascript：后者要把整条命令塞进 AppleScript 字符串，
    // 引号转义比这里复杂一个量级，而收益为零。
    //
    // 这一支只在**用户没指定终端**时走到 —— 默认就是系统自带的 Terminal
    // （用户要求「优先电脑自带的」）。iTerm / Warp 等要在候选里选一次，
    // 选完会走上面 terminalLaunchFor 那一支。
    return { file: 'open', args: ['-a', defaultTerminalApp(platform), scriptPath] }
  }

  if (platform !== 'win32') {
    // Linux：同样先问系统。`$TERMINAL` 是 XDG 里约定的用户选择，
    // 猜不到才退回 x-terminal-emulator（Debian 系）→ gnome-terminal。
    const t = defaultTerminalApp(platform)
    const runArgs = terminalRunArgs(t) || ['-e']
    return { file: t, args: [...runArgs, '/bin/sh', scriptPath] }
  }

  // Windows：needsConsole 让它走 consoleLaunch（`cmd /c start ""`）拿到可见窗口。
  // 具体参数由 shellInvocationFor 给（与「终端那一层」共用同一份，防止两处漂移）
  return { ...shellInvocationFor(kind, shell, pre, scriptPath), needsConsole: true }
}

/**
 * `TERM_PROGRAM` 的值 → 真实 App 名字的候选。
 *
 * mac 上各家终端写进来的值跟 `/Applications` 里的名字经常不一样，
 * 直接拿去 `open -a` 会开不起来（用户看到的就是「点了没反应」）。
 * 每个值给的是一串候选（同一个终端不同版本报法不同），按顺序取第一个真装着的。
 */
const TERM_PROGRAM_APPS = {
  'iterm.app': ['iTerm', 'iTerm2'],
  iterm: ['iTerm', 'iTerm2'],
  iterm2: ['iTerm2', 'iTerm'],
  apple_terminal: ['Terminal'],
  terminal: ['Terminal'],
  warpterminal: ['Warp'],
  warp: ['Warp'],
  alacritty: ['Alacritty'],
  kitty: ['kitty'],
  wezterm: ['WezTerm'],
  hyper: ['Hyper'],
  ghostty: ['Ghostty'],
}

/** `/Applications/<App>.app` 是否存在（算默认实现，测试里可替换）。 */
function defaultAppExists(app) {
  try {
    if (app === 'Terminal') {
      // 系统自带的 Terminal 在 Catalina 起搬到了 /System/Applications/Utilities，
      // 和 openers.js 里 macLinuxTerminals 的 roots 保持同一份位置表 ——
      // 两处各写一遍就会一边找得到一边找不到（表现：默认终端莫名其妙变 Terminal）。
      return (
        fs.existsSync('/System/Applications/Utilities/Terminal.app') ||
        fs.existsSync('/Applications/Utilities/Terminal.app') ||
        fs.existsSync('/Applications/Terminal.app')
      )
    }
    return fs.existsSync(`/Applications/${app}.app`) || fs.existsSync(`${os.homedir()}/Applications/${app}.app`)
  } catch {
    return false
  }
}

/**
 * 平台默认终端 —— 取系统自己声明的那一个，猜不到才用兜底。
 *
 * 为什么不能写死：mac 上写死 Terminal 就等于「选了 iTerm 也没用」；
 * Linux 上写死 `x-terminal-emulator` 在 Fedora / Arch 上根本不存在（那是
 * Debian 的 alternatives 名字），表现是「点了没反应」。
 *
 * @param {string} platform
 * @param {NodeJS.ProcessEnv} [env]
 */
export function defaultTerminalApp(platform, env = process.env, exists = null) {
  if (platform === 'darwin') {
    // Apple 官方就把 TERM_PROGRAM 当「当前终端是谁」的公开约定。
    // 取不到时 Terminal 一定在（系统自带），符合「优先电脑自带的」。
    const t = String(env.TERM_PROGRAM || '').trim().toLowerCase()
    // ★ 不能把 TERM_PROGRAM 的值直接当 App 名交给 `open -a`：
    //    · iTerm2 报的是 `iTerm.app`（带后缀），`open -a iTerm.app` 打不开；
    //    · Terminal.app 报的是 `Apple_Terminal`；
    //    · Warp 报的是 `WarpTerminal`。
    // 三个都不是 /Applications 里的真实名字 —— 这正是「选了 iTerm 还是弹
    // Terminal」在 mac 上的第二种成因（第一种是写死 'Terminal'）。
    const apps = TERM_PROGRAM_APPS[t]
    if (!apps) return 'Terminal'
    // `open -a` 对不存在的 App 会直接报错、什么都不发生（用户看到「点了没反应」），
    // 所以认出来了也要先确认它真的装着，装不上就安全地退回系统 Terminal。
    const has = exists || defaultAppExists
    for (const app of apps) {
      if (has(app)) return app
    }
    return 'Terminal'
  }
  if (platform === 'win32') return String(env.ComSpec || 'cmd.exe')
  const t = String(env.TERMINAL || '').trim()
  return t || 'x-terminal-emulator'
}

/**
 * 把「命令类型的计划」落成一个真实脚本文件，返回可直接执行的新计划。
 *
 * 生命周期：文件写到系统临时目录，跑完 **10 分钟**后才删 —— 不能立刻删，
 * shell 是异步起来的，删早了它读不到脚本（表现又是「点了没反应」）。
 * 10 分钟足够任何交互式命令起来，也不至于堆满临时目录。
 *
 * 编码与换行由 wrapScriptText 决定（cmd 要 CRLF + chcp、ps1 要 BOM），
 * POSIX 还要 chmod 755 —— mac 的 Terminal 对 .command 文件要求可执行位。
 */
function materializeCommand(plan, platform) {
  // 幂等：dryRun 会先调一次 launchFor 给探针看，真正执行时再调一次。
  // 不缓存的话每次生成一个新文件（同一段命令落两三个脚本），跑完各自 10 分钟才清。
  if (plan._scriptPath && fs.existsSync(plan._scriptPath)) {
    return scriptLaunchFor(plan, plan._scriptPath, platform)
  }
  const kind = plan.scriptKind
  // mac 用 .command：Terminal.app 只对 .command 双击即执行
  const ext = platform === 'darwin' ? '.command' : scriptExtFor(kind)
  const file = path.join(os.tmpdir(), `rnv-cmd-${process.pid}-${Date.now().toString(36)}${ext}`)
  // keepAlive 只对 POSIX 家族有意义（cmd 有 /k、PowerShell 有 -NoExit）。
  // 为什么必须传：Windows 上的 Git Bash 脚本读完就退出，窗口跟着关掉 ——
  // 用户看到「闪一下」，和「打不开」没有区别（真机实测见 wrapScriptText 注释）。
  const { body, bom } = wrapScriptText(plan.scriptText, kind, { keepAlive: plan.keepOpen !== false })
  fs.writeFileSync(file, (bom ? '\ufeff' : '') + body, 'utf8')
  if (kind !== 'cmd') {
    try { fs.chmodSync(file, 0o755) } catch { /* Windows 上无所谓，失败不影响 */ }
  }
  setTimeout(() => { try { fs.unlinkSync(file) } catch { /* 已经被清了 */ } }, 10 * 60_000).unref?.()
  plan._scriptPath = file
  return scriptLaunchFor(plan, file, platform)
}

/**
 * 把「真正要交给 execFile 的东西」摘成可公开的形状，给 dryRun 用。
 *
 * 为什么需要（2026-12-10 实测）：`command` 走的是 planToCommand()，那是
 * **给人复制到终端里**的可读形式 —— 它按原始 plan 拼，看不到 launchFor()
 * 之后的换路（`cmd /c start` + 环境变量）。拿它当探针判据会得出
 * 「修复没生效」的假结论（本机实际就是这么误红过一次）。
 *
 * ★ 只摘 RNV_LAUNCH_* 这几个自己造的变量，**绝不**把整个 env 发出去 ——
 * 那里有用户的 JAVA_HOME、代理口令等等，dryRun 是给探针看的，不是给导出用的。
 *
 * @param {object} launch launchFor() 的结果
 * @returns {{file:string,args:string[],verbatim:boolean,needsConsole:boolean,cwd:string|null,launchEnv:Record<string,string>}}
 */
export function publicExec(launch) {
  const l = launch && typeof launch === 'object' ? launch : {}
  const launchEnv = {}
  for (const [k, v] of Object.entries((l && l.launchEnv) || {})) {
    if (/^RNV_LAUNCH_/.test(k)) launchEnv[k] = String(v)
  }
  return {
    file: String(l.file || ''),
    args: Array.isArray(l.args) ? l.args.map(String) : [],
    verbatim: Boolean(l.verbatim),
    needsConsole: Boolean(l.needsConsole),
    cwd: l.cwd === null ? null : (l.cwd ? String(l.cwd) : null),
    launchEnv,
  }
}

function runPlan(plan) {
  return new Promise((resolve) => {
    if (!plan || !plan.ok) return resolve({ ok: false, error: plan?.error || '无法打开' })
    // 要窗口的那一支换条路走（见 consoleLaunch 的注释）
    const launch = launchFor(plan)
    const opts = spawnOptionsFor(launch)
    try {
      const child = execFile(launch.file, launch.args, opts, (err) => {
        // detached 之后这个回调一般不会来；来了也只是「启动失败」，不是「应用退出了」
        if (err && err.code === 'ENOENT') resolve({ ok: false, error: `找不到程序 ${launch.file}` })
      })
      child.on('error', (err) => {
        resolve({ ok: false, error: err?.code === 'ENOENT' ? `找不到程序 ${plan.file}` : (err?.message || '打开失败') })
      })
      // 立刻当成成功：我们要的是「拉起来了」，不是「等它退出」。
      // unref 让宿主不必等这个子进程。
      child.unref()
      setTimeout(() => resolve({ ok: true, detached: true }), 300)
    } catch (e) {
      resolve({ ok: false, error: e?.message || '打开失败' })
    }
  })
}

/* ---------------- 主逻辑 ---------------- */

const __default__ = {
  inject: ['webServer', 'connection'],

  apply(ctx) {
    // 数据目录只算一次（apply 期间 DSH_HOME 才是对的，见 store-file.js 顶部注释）
    const dir = path.join(dshHome(), 'resource-nav')
    const store = createStore({ dir, normalizeState, emptyState })
    // 审计文件与 state.json 同目录，但**不是同一份文件** —— state 每次保存
    // 都整份重写，混进去会把审计冲掉（见 audit-log.js 顶部）。
    const audit = createAuditLog({ file: path.join(dir, 'audit.jsonl') })
    const platform = process.platform
    // 系统对话框的同步锁：一个面板连点两次会弹两个窗口，第二个藏在第一个后面。
    let picking = false

    /**
     * 启动时预热一次「已安装的程序」扫描。
     *
     * 用户原话（m27882）：「不是每次打开路径都扫描,是安装这个插件或者打开
     * dsh,或者什么时候需要扫描一下」。三处缺一不可：
     *   - 装插件 / 打开 DSH → 这里（apply 被调用的那一刻）
     *   - 刚装完新软件 → 设置页的「重新扫描」
     *   - 平时 → 候选缓存一分钟
     *
     * 为什么用 setTimeout(0) 而不是直接调：apply 期间 DSH 正在装插件、注册
     * 路由，这时候去跑三个 `reg query`（每个上限 2.5 秒）会把启动拖慢 ——
     * 而启动慢是用户能直接感觉到的。推迟一拍，让它落在 idle 里。
     *
     * 为什么吞掉一切异常：预热失败只意味着「第一次点候选会现场再扫」，
     * 那本来就是缓存未命中的正常路径。为它抛错等于把可选优化变成启动故障。
     */
    const warmTimer = setTimeout(() => {
      try {
        dirOpeners({ platform })
      } catch {
        /* 预热失败无所谓，候选缺失时会现场再算 */
      }
    }, 0)
    // 插件卸载/热重载时别留一个已经排队的钩子
    ctx.effect(() => () => clearTimeout(warmTimer), 'dsh-resource-nav: warm opener scan')

    /**
     * `lang` 只在**读出来的时候**用于预设分组的名字（见 presets.localizePresetNames）。
     * 不复写存档：用户的档里存的还是他当初看到的那份名字，界面语言是请求属性，
     * 不是数据属性 —— 两个人用同一个库、一个中文界面一个英文界面，也不该互相覆盖。
     */
    const state = (lang = 'zh') => {
      const s = store.load()
      const loc = localizePresetNames(s.nodes, lang)
      const nodes = loc.nodes
      return {
        ...s,
        nodes,
        stats: statsOf({ ...s, nodes }),
        tags: tagStats(s.items),
        flatNodes: flattenTree(nodes),
        platform,
        schemaVersion: SCHEMA_VERSION,
      }
    }

    /**
     * dsh 生态的安装验证流水线会加载插件并执行**白名单内的受限冒烟动作** ——
     * 官方口径是 `ping` / `health` / `metadata` / `fixture` 四个词
     * （dsh.so 的 L5「安装已验证」就是这么判的：沙盒里 `dsh web` 真启动、
     * 探针打这几个名字、要求 HTTP 可访问 + 插件清单 active）。
     *
     * 原来这四个名字我们一个都没有，探针打过来全是 `没有这个接口：ping`，
     * 于是 L5 一律 failed —— 插件本身是好的，是我们没接这个话。
     *
     * 之所以敢让它们在**鉴权之前**应答：回的是一张**常量身份卡**，
     * 一条用户数据都不含 —— 不读存档、不列目录、不碰任何文件。
     * `fixture` 也不写任何东西（名字听着像「造测试数据」，但沙盒要的只是
     * 「这个插件认这个词」；真去写等于把一次验证变成用户库里的脏数据）。
     * 真正读数据的路由（`state`、`item`、`open`、`asset`……）一个字节都没放宽。
     */
    const SMOKE = Object.freeze({
      ping: () => ({ pong: true, name, version: versionOfThisPlugin() }),
      health: () => ({ ok: true }),
      metadata: () => ({
        name,
        version: versionOfThisPlugin(),
        route: ROUTE,
        types: ITEM_TYPES,
        platform,
        schemaVersion: SCHEMA_VERSION,
      }),
      fixture: () => ({ fixture: true, empty: true }),
    })

    const handler = async (req, res, peer) => {
      const url = new URL(req.url, 'http://placeholder')
      const route = routeNameOf(url)
      const q = url.searchParams
      const method = (req.method || 'GET').toUpperCase()

      // 冒烟动作先于鉴权，原因见上面 SMOKE 的注释。
      //
      // 这里刻意放宽两处，都是为了「我们控制不了探针怎么发请求」：
      //   - **HEAD 也算**。探针先 HEAD 探活、再 GET 取 body 是常见写法，
      //     而 HEAD 被 401 挡回去的话，站点会记成「无响应」，和真失败一样。
      //   - **名字不分大小写**。`Ping` / `PING` 都认（正规化成小写再查表）。
      // 放宽的只有这四个常量名，别的路由一个字节没动。
      //
      // 必须 `Object.hasOwn` 而不是直接取下标：`SMOKE['constructor']` 会沿原型链
      // 拿到 `Object` 的构造函数（真值！），那会把一个攻击者可控的名字变成 200。
      const smokeKey = route.toLowerCase()
      const smoke = Object.hasOwn(SMOKE, smokeKey) ? SMOKE[smokeKey] : null
      if ((method === 'GET' || method === 'HEAD') && smoke) {
        return sendJson(res, 200, smoke())
      }

      // 旧宿主：照旧走 connection.requestRejection；
      // 新宿主：宿主已按 `auth` 契约先鉴权并把 peer 作为第三参传进来，
      // 这里再兜一层 —— 没有 peer 一律拒绝（即使宿主将来不再鉴权也不放行）。
      const rejection = legacyAuth
        ? requestRejection(ctx, req)
        : peer ? undefined : 403
      if (rejection) {
        // 这一条在 LANG 算出来之前就要回，所以自己算一遍。
        //
        // 未授权只会出现在「没带凭证直接打接口」的场合，正常界面碰不到；
        // 但既然是要给人看的字，就跟着语言走 —— 一半英文一半中文，
        // 用户会以为那是另一个插件串过来的。
        let saved = 'zh'
        try {
          const peeked = store.peek()
          saved = (peeked && peeked.settings && peeked.settings.lang) || 'zh'
        } catch { /* 没存档就当中文 */ }
        if (saved !== 'en') saved = 'zh'
        let rejectLang = 'zh'
        try { rejectLang = toLang(langFromRequest(req, null, saved)) } catch { rejectLang = 'zh' }
        return sendJson(res, rejection, { error: makeT(rejectLang)('未授权') })
      }

      const isPrivileged = PRIVILEGED.has(route) && method === 'POST'

      // ---- 这一条请求用哪国话答 ----
      //
      // 优先级在 i18n.js 的 langFromRequest 里：?lang= > body.lang > accept-language
      // > 存档设置 > 中文。客户端每个请求都会带 ?lang=，所以正常路径下这里
      // 只是把它读出来；手工 curl 时靠 accept-language 也能拿到对应语言。
      //
      // 注意不能只读 body.lang —— GET 没有 body，而「找不到这个分组」这类
      // 提示恰恰大量出现在 GET 上。
      // 没有任何声音时（?lang= 没带、body 没给、accept-language 也没有 —— 比如
      // node 测试里直接调 handler）跟存档里的设置走，而不是写死中文。
      //
      // 走过的弯路：这里曾经无条件 'zh'。结果是「用户把界面设成英文、也没重启」
      // 的时候，界面上的字英文、请求回来的报错中文 —— 报错是原样显示给用户的，
      // 一半一半比全中文更像坏了。
      let savedLang = 'zh'
      try {
        const saved = store.peek()
        savedLang = (saved && saved.settings && saved.settings.lang) || 'zh'
      } catch { /* 读不出来就当中文，绝不因为翻译挂掉请求 */ }
      // 'auto' 在这里不能直接过 toLang —— 它会被归成 en（toLang: 不是中文就是英文），
      // 于是一个从没动过语言设置的人，回包里的报错是英文的。
      //
      // 也没法在这里知道 DSH 是哪种语言（那是客户端 locale 服务的事），
      // 所以 auto 就当中文：客户端已经把它的选择放进 ?lang= 了，
      // 走到「auto 且没有 ?lang=」的只有 curl 和测试。
      if (savedLang !== 'en') savedLang = 'zh'
      let LANG = 'zh'
      try {
        LANG = toLang(langFromRequest(req, BODY_SEEN.get(req), savedLang))
      } catch { LANG = 'zh' }
      const tr = makeT(LANG)

      // 所有回包都从这儿走：`error` 字段顺手翻一下。
      //
      // 为什么在边界统一翻，而不是把每条都改成 tr('…')：
      //   · 字典的键就是中文原文，翻一条 = 包一层，改错的风险为 0；
      //   · 漏包的那些只会显出中文，不会显出 '#error.xxx' 这种键名；
      //   · 光 host.js 就有 40 多条要包，手改四十处必有漏，边界一处不漏。
      //
      // 只翻 `error` 与 `hint` 这两格是有意的：别处（分组名、条目标题）是用户数据，
      // 拿去查字典可能把「文件」这种真名字翻成 File —— 那是改用户的数据。
      //
      // `hint` 也得翻：它是「前缀是 /resource-nav」这种给人看的补充说明，
      // 404 的英文界面里夹一句中文，看着像这个插件自己坏了。
      //
      // 走 `phrase()` 而不是 `tr()`：`'目标分组不存在：' + id` 这种拼出来的句子
      // 整句在字典里查不到（id 是变量），`tr()` 会原样退回中文 —— 英文界面下
      // 十一个探针里就这一条漏网。`phrase()` 会把查得到的前缀/后缀翻掉、变量原样留着。
      const send = (code, body) => {
        let out = body
        if (out && typeof out === 'object' && !Array.isArray(out)) {
          const patch = {}
          if (typeof out.error === 'string') patch.error = phrase(LANG, out.error)
          if (typeof out.hint === 'string') patch.hint = phrase(LANG, out.hint)
          if (Object.keys(patch).length) out = { ...out, ...patch }
        }
        return sendJson(res, code, out)
      }

      // 特权动作留痕（STANDARD §3.7.1 的「audit」那一件）。
      //
      // 挂在 res 的 finish 事件上，而不是逐个分支 `audit.append(...)`：
      // 分支有 20 个，一个个加迟早漏；而漏掉的那个恰好就是没人审计的那个。
      // 监听器在响应已发出后触发，此时 statusCode 已定，能连「成功/失败」
      // 一起记下来 —— 只记「有人调过」而不记结果，事后仍然答不了
      // 「那次导入到底成没成」。
      if (isPrivileged) {
        try {
          res.on('finish', () => {
            try {
              audit.append({
                action: route,
                via: 'http',
                method,
                code: res.statusCode,
                actor: actorOf(req),
                target: summarizeTarget(BODY_SEEN.get(req)),
              })
            } catch { /* 审计失败不能把业务弄挂，append 内部已经 warn 过 */ }
          })
        } catch { /* 拿不到 res.on 就放弃留痕，不影响请求本身 */ }
      }

      try {
        if (method === 'GET' && (route === '' || route === 'state')) {
          return send(200, state(LANG))
        }

        if (method === 'POST' && route === 'asset') {
          // 富文本插图：前端把图片读成 data:URL 丢上来，这里落盘，只回文件名。
          //
          // 为什么走「data:URL 上传」而不是让前端把本地路径交给后端自己读：
          //   从浏览器里拖进来的文件（截图工具、聊天窗、别的网页）根本没有本地路径，
          //   Chromium 只给你一个 File 对象。能让它工作的唯一通用做法就是读字节。
          //
          // 为什么单独放宽上限：图片 base64 之后要涨 1/3，默认 4MB 的 body 上限
          // 拍一张 4K 截图就顶到了。这里按 ASSET_MAX_BYTES(8MB) 原图算，留足余量。
          const body = await readBody(req, 12 * 1024 * 1024)
          const r = saveAsset(dir, body.dataUrl || body.data || '')
          if (r.error) return send(400, { error: r.error })
          return send(200, r)
        }

        if (method === 'GET' && route.startsWith('asset/')) {
          // 把图原样吐回去。前端直接用 `<img src="resource-nav/asset/xxx.png">`，
          // 集合里的资源改写器会把相对地址补成完整的代理地址（见 workbench-hub
          // 的 installResourceRewriter）—— 所以这里**只能是 GET + 相对前缀**，
          // 换成 fetch + blobURL 在集合里会拿不到图。
          const name = route.slice('asset/'.length)
          const hit = readAsset(dir, name)
          if (!hit) return send(404, { error: '没有这张图：' + name })
          res.statusCode = 200
          res.setHeader('content-type', contentTypeOf(name))
          // 名字就是内容哈希，内容变了名字就变了 —— 可以放心长缓存。
          res.setHeader('cache-control', 'public, max-age=31536000, immutable')
          // 双保险：就算有人想办法塞进一个 .png 结尾的 HTML，也别让浏览器猜类型
          res.setHeader('x-content-type-options', 'nosniff')
          return res.end(hit.buf)
        }

        if (method === 'GET' && route === 'asset') {
          const cur = store.load()
          return send(200, { dir: assetDirOf(dir), ...assetStats(dir), items: cur.items.length })
        }

        if (method === 'POST' && route === 'asset/sweep') {
          // 手动清「没人引用的图」。**不做成自动清理**：删条目可能只是误操作，
          // 下一秒从备份导回来图就没了。清之前先备份一份库，和别的会动数据的
          // 动作一个规矩。
          const cur = store.load()
          const r = sweepAssets(dir, cur.items)
          return send(200, { ...state(LANG), swept: r })
        }

        if (method === 'GET' && route === 'export') {          const s = store.load()
          res.statusCode = 200
          res.setHeader('content-type', 'application/json; charset=utf-8')
          res.setHeader('content-disposition', `attachment; filename="resource-nav-${Date.now()}.json"`)
          return res.end(JSON.stringify(s, null, 2))
        }

        if (method === 'POST' && route === 'pick') {
          // 弹系统文件对话框，让用户自己挑（而不是只能从枚举清单里点）。
          //
          // 为什么是 POST 而不是 GET：它会阻塞到一个真人点完为止，
          // 放在 GET 里会被浏览器/代理当幂等请求缓存或预取，那会弹出莫名其妙的窗口。
          //
          // 同步锁：一个面板同时点两次会弹两个对话框（第二个藏在第一个后面），
          // 用户会以为卡死了。这里用模块级标志挡住重复请求，直接回 409。
          if (picking) return send(409, { error: '已经有一个选择窗口开着了，先在那边选完' })
          const body = await readBody(req)
          const kind = body.kind === 'app' || body.kind === 'folder' ? body.kind : 'file'
          picking = true
          try {
            const r = await pickPath({ platform, kind })
            // 选完立刻把类型判出来：「选了之后明细就是对应类型」。
            // 判断要不要 stat 必须在这里做 —— 只有 host 能碰文件系统，
            // 界面里拿到 path 之后没法知道它是不是目录。
            if (r && r.status === 'picked' && r.path) {
              let isDir = false
              try { isDir = fs.statSync(r.path).isDirectory() } catch { isDir = false }
              r.type = typeFromPicked(r.path, isDir)
            }
            return send(200, r)
          } finally {
            picking = false
          }
        }

        if (method === 'GET' && route === 'opener-candidates') {
          const type = q.get('type') || 'file'
          const target = q.get('target') || ''
          // 把用户自己挑过的程序并进来（挑过的排前面），
          // 枚举清单一定不全——绿色版软件、刚装还没进 App Paths 的都会漏。
          const learned = store.load().settings?.learned?.openers || {}
          // apps=1：要的是「这台机器上装了哪些应用」，不是「这个类型该用谁打开」。
          // 两者不能混（用户原话：「我要所有可以选应用的地方,都要可以从已安装应用里选」）——
          // 按类型算出来的候选天然有倾向（网址只给浏览器、文件夹只给编辑器），
          // 而「我知道要用哪个，让我自己挑」正好需要反过来：全部列出来。
          const wantApps = q.get('apps') === '1' || q.get('apps') === 'true'
          // shells=1：命令类型专用的「用什么执行」清单。
          // 命令的语法绑定 shell（`set X=1` 只有 cmd 认），所以 cmd 类型的候选
          // 不能为空 —— 以前 candidatesFor 对 cmd 直接返回 []，导致这一格
          // 在界面上根本没有入口（见 openers.js 的 shellCandidates 注释）。
          const wantShells = q.get('shells') === '1' || q.get('shells') === 'true'
          // dirs=1：「能打开这个目录的程序」—— 终端（cmd/PowerShell/Git Bash/
          // Windows Terminal/mac 的 Terminal、iTerm）+ 编辑器/IDE + 资源管理器。
          // 与 shells=1 的区别是判据不同：shells 要「能喂命令文本」，dirs 要
          // 「能在这个目录里起来」。Git Bash 和 wt 只满足后者（wt 只认 -d）。
          const wantDirs = q.get('dirs') === '1' || q.get('dirs') === 'true'
          let list
          if (wantDirs) list = dirOpeners({ platform, learned })
          else if (wantShells) list = shellCandidates({ platform, learned })
          else if (wantApps) list = installedApps({ platform, learned })
          else list = candidatesFor({ platform, type, target, learned })
          return send(200, {
            platform,
            scope: wantDirs ? 'dirs' : wantShells ? 'shells' : wantApps ? 'apps' : 'type',
            learnedIcons: (store.load().settings?.learned?.icons || []).map((x) => x.icon),
            defaults: {
              url: '系统默认浏览器',
              file: '系统关联程序',
              folder: '资源管理器',
              app: '直接运行',
            },
            candidates: list,
          })
        }

        if (method === 'GET' && route === 'probe') {
          // 目标现在还在不在（移动硬盘拔了、目录改名了都靠这个显示「找不到」）
          const target = q.get('target') || ''
          const type = q.get('type') || 'file'
          if (!target || type === 'url' || type === 'text' || type === 'cmd') {
            return send(200, { exists: null })
          }
          let exists = false
          try {
            exists = fs.existsSync(target)
          } catch {
            exists = false
          }
          return send(200, { exists })
        }

        if (method === 'POST' && route === 'probe') {
          // 批量探活：一次请求问完整屏条目，避免几十个并发小请求
          const body = await readBody(req)
          const cur = store.load()
          const byId = new Map(cur.items.map((it) => [it.id, it]))
          const exists = {}
          for (const id of (Array.isArray(body.ids) ? body.ids : []).slice(0, 500)) {
            const it = byId.get(id)
            if (!it) continue
            if (it.type === 'url' || it.type === 'text' || it.type === 'cmd') {
              exists[id] = null
              continue
            }
            try {
              exists[id] = fs.existsSync(it.target)
            } catch {
              exists[id] = false
            }
          }
          return send(200, { exists })
        }

        if (method === 'POST' && route === 'item') {
          const body = await readBody(req)
          const cur = store.load()
          const list = cur.items.slice()

          if (body.delete) {
            const next = { ...cur, items: list.filter((it) => it.id !== body.id) }
            // 删掉的正好是「退出时还开着的那个」就把这条记忆清掉 ——
            // 否则下次进来会拿一个不存在的 id 去恢复，界面上什么都不会弹，
            // 而存档里明明写着「开着」。和 lastNode 是同一个道理。
            if (next.settings && next.settings.openPanel && next.settings.openPanel.itemId === body.id) {
              next.settings = { ...next.settings, openPanel: null }
            }
            store.save(next)
            return send(200, state(LANG))
          }

          if (body.id) {
            const i = list.findIndex((it) => it.id === body.id)
            if (i === -1) return send(404, { error: '条目不存在' })
            // 编辑也要查重：把 B 的目标改成和 A 一样，同样会长出两条一样的。
            // 排除自己 —— 只改个标题不该被自己拦下来。
            //
            // 注意查重用的是「合并之后的样子」而不是 body：编辑请求是增量
            // （只传改动的字段），body 里可能只有 title，没有 type/target。
            // 直接拿 body 查，类型是空的 → findDuplicate 一律返回 null →
            // 这里的拦阻形同虚设。
            if (!body.force) {
              const dup = findDuplicate(list, { ...list[i], ...body }, { ignoreId: body.id })
              if (dup) {
                return send(409, {
                  error: `「${dup.title}」已经在库里了`,
                  duplicate: { id: dup.id, title: dup.title, target: dup.target, type: dup.type, nodeId: dup.nodeId ?? ROOT },
                })
              }
            }
            const merged = makeItem(
              { ...list[i], ...body, id: list[i].id, createdAt: list[i].createdAt },
              { now: new Date().toISOString() },
            )
            list[i] = merged
            store.save({ ...cur, items: list })
            return send(200, state(LANG))
          }

          /**
           * 查重：同一个「类型 + 目标」不该能存两遍。
           *
           * 为什么必须在后端拦，而不是只在界面上提示：
           * 界面上提示是「体验」，后端拦是「数据正确」。用户从快照/备份导入、
           * 或者手写 json 进来的时候根本没有界面参与，不拦的话库里就会长出
           * 两条一模一样的条目 —— 那之后再想「点一下就打开」就变成两个按钮，
           * 整理目录的意义直接没了。
           *
           * 用 409 而不是 400：这不是「请求不对」，是「和现有数据冲突」，
           * 前端要拿这个码去弹「已经在库里了，要去看看吗」。
           */
          if (!body.force) {
            const dup = findDuplicate(list, body)
            if (dup) {
              return send(409, {
                error: `「${dup.title}」已经在库里了`,
                duplicate: { id: dup.id, title: dup.title, target: dup.target, type: dup.type, nodeId: dup.nodeId ?? ROOT },
              })
            }
          }

          const created = makeItem(
            { ...body, nodeId: body.nodeId ?? ROOT, order: nextOrder(cur.nodes, body.nodeId ?? ROOT, cur.items) },
            { now: new Date().toISOString() },
          )
          list.push(created)
          store.save({ ...cur, items: list })
          return send(200, { ...state(LANG), createdId: created.id })
        }

        /**
         * 批量删除条目。
         *
         * 为什么不复用 `POST item` 一条一条删：那个分支每删一条就 `store.save`
         * 一次，删 50 条要写 50 次盘 —— 中途任何一次失败都会留下「删了一半」的
         * 状态，而这比「一条都没删」难收拾得多（用户不知道该重来还是接着删）。
         * 这里先算出保留集再一次落盘，要么全成，要么一条不动。
         *
         * 不存在的 id 不当错误：界面上勾中的条目可能刚被另一个窗口删掉了，
         * 这种「你要删的东西本来就没了」应该算达成目标，而不是让整批失败。
         * 但要把它们回给前端，别让用户以为删掉了 N 条其实只删掉 N-1 条。
         */
        if (method === 'POST' && route === 'item/batch') {
          const body = await readBody(req)
          const cur = store.load()
          const ids = Array.isArray(body.ids) ? body.ids.map(String).filter(Boolean) : []
          if (!ids.length) return send(400, { error: '没有勾选任何条目' })

          const want = new Set(ids)
          const had = new Set(cur.items.map((it) => it.id))
          const keep = cur.items.filter((it) => !want.has(it.id))
          const removed = cur.items.length - keep.length

          if (removed > 0) {
            const settings = cur.settings && cur.settings.openPanel && want.has(cur.settings.openPanel.itemId)
              ? { ...cur.settings, openPanel: null }
              : cur.settings
            store.save({ ...cur, settings, items: keep })
          }
          return send(200, {
            ...state(LANG),
            deleted: removed,
            missing: ids.filter((id) => !had.has(id)),
          })
        }

        /**
         * 批量改标签 / 批量移动分组。
         *
         * 为什么动作要合在这一个接口里、而不是「调 N 次 POST item」：
         *   1) 每调一次就 store.save 一次，改 50 条要写 50 遍盘；中途失败会留下
         *      「标签只改了一半」的状态，用户不知道是该重来还是接着改。
         *   2) `POST item` 带 title/type/target 之外的字段会走 makeItem 的合并逻辑，
         *      而那里会重新跑查重 —— 批量打标签时把 50 条加同一个标签，不该因为
         *      「其中两条互相重复」而整批失败。这里只动 tags / nodeId 两栏，不碰查重。
         *
         * 三个标签参数是**互斥的三种意图**，同时给两个就是调用方写错了：
         *   tagsAdd    并进去（已经有了就不重复加）
         *   tagsRemove 从中摘掉
         *   setTags    整组替换 —— 这是「把这一批的标签统一成 #工作」的唯一写法
         *
         * nodeId 用「字段是否存在」判断，而不是看真假值：nodeId: null 是合法指令
         * （= 移回未分组），和「没传这个字段」必须分得开。
         */
        if (method === 'POST' && route === 'item/bulk') {
          const body = await readBody(req)
          const cur = store.load()
          const ids = Array.isArray(body.ids) ? body.ids.map(String).filter(Boolean) : []
          if (!ids.length) return send(400, { error: '没有勾选任何条目' })

          const wantMove = Object.prototype.hasOwnProperty.call(body, 'nodeId')
          const wantAdd = Array.isArray(body.tagsAdd) && body.tagsAdd.length > 0
          const wantRemove = Array.isArray(body.tagsRemove) && body.tagsRemove.length > 0
          const wantSet = Object.prototype.hasOwnProperty.call(body, 'setTags')
          const kinds = [wantMove, wantAdd, wantRemove, wantSet].filter(Boolean).length
          if (kinds === 0) return send(400, { error: '没有要改的内容' })
          if (kinds > 1) return send(400, { error: '标签的三种改法只能选一种' })

          const target = body.nodeId == null ? ROOT : String(body.nodeId)
          if (wantMove && target !== ROOT && !cur.nodes.some((n) => n.id === target)) {
            return send(404, { error: '目标分组不存在：' + target })
          }

          // 标签空间在这里收敛一次：' 工作 ' 和 '工作' 是同一个标签，
          // 否则批量加一次就会出现两个长得一模一样、筛选时却各算各的标签。
          const cleanTags = (v) => [...new Set((Array.isArray(v) ? v : []).map((x) => String(x || '').trim()).filter(Boolean))]

          const want = new Set(ids)
          const had = new Set(cur.items.map((it) => it.id))
          const hitIds = cur.items.filter((it) => want.has(it.id)).map((it) => it.id)

          // 移到某层要接在该层末尾。从「本来就在这一层、又不是这次要移的」条目里
          // 取 max+1 起算，逐个递增 —— 不能每一条都调 nextOrder，那样会把刚分到的
          // order 也算进 max，同一次批量移动的结果就成了 1,2,3 还是 1,2,3 全看顺序。
          //
          // 也不能直接 `nextOrder(nodes, target, 剩下那些 items)`：它内部遇到空数组
          // 会退回用 nodes 当池子，而分组自己也有 order —— 往一个空分组里批量移，
          // 起点就会被那个分组的 order 带着走。
          let cursor = 0
          if (wantMove) {
            let max = -1
            for (const it of cur.items) {
              if (want.has(it.id)) continue
              if ((it.nodeId == null ? ROOT : String(it.nodeId)) !== target) continue
              if (Number.isFinite(it.order) && it.order > max) max = it.order
            }
            cursor = max + 1
          }
          const now = new Date().toISOString()

          const items = cur.items.map((it) => {
            if (!want.has(it.id)) return it
            const next = { ...it, updatedAt: now }
            if (wantMove) {
              const from = it.nodeId == null ? ROOT : String(it.nodeId)
              // 本来就在同一层：不重设 order，否则「批量选着自己这一组点确定」
              // 会把整组的顺序重排成勾选顺序 —— 用户只是改标签也会看到卡片乱跳。
              if (from !== target) {
                next.nodeId = target
                next.order = cursor
                cursor += 1
              }
            } else {
              const own = Array.isArray(it.tags) ? it.tags : []
              if (wantSet) next.tags = cleanTags(body.setTags)
              else if (wantAdd) next.tags = [...new Set([...own, ...cleanTags(body.tagsAdd)])]
              else next.tags = own.filter((t) => !cleanTags(body.tagsRemove).includes(t))
            }
            return next
          })

          if (hitIds.length === 0) {
            return send(200, { ...state(LANG), touched: 0, missing: ids })
          }
          store.save({ ...cur, items })
          return send(200, {
            ...state(LANG),
            touched: hitIds.length,
            // 不存在的 id 不当错误（可能刚在别的窗口被删了），但要如实回给前端。
            missing: ids.filter((id) => !had.has(id)),
          })
        }

        if (method === 'POST' && route === 'node') {
          const body = await readBody(req)
          const cur = store.load()
          if (body.delete) {
            // 删分组：默认把子分组和条目一起删，但要显式确认
            const ids = new Set(selfAndDescendants(cur.nodes, body.id))
            if (!body.cascade) {
              const hasChild =
                cur.nodes.some((n) => ids.has(n.parentId) && n.parentId !== body.id) ||
                cur.items.some((it) => ids.has(it.nodeId))
              if (hasChild) {
                return send(409, { error: '这个分组里还有内容', needCascade: true })
              }
            }
            // cascade 时必须删掉整棵子树：只删顶层会把子分组变成孤儿，
            // 界面上表现为「删了还在」「刷新后冒出来」
            const keepNodes = body.cascade ? cur.nodes.filter((n) => !ids.has(n.id)) : cur.nodes.filter((n) => n.id !== body.id)
            // 顺手把指向这些分组的引用清掉：settings.lastNode 还停在刚被删掉的
            // 那一组时，左栏会没有任何一行高亮（看起来像面板坏了），而
            // normalizeState 只在**读盘**时兜底 —— 这里是先存再回缓存，
            // 不主动清的话要等下一次冷启动才会自愈。
            const settings = { ...cur.settings }
            if (settings.lastNode && ids.has(settings.lastNode)) settings.lastNode = LAST_NODE_ALL
            if (settings.openPanel && typeof settings.openPanel === 'object') {
              const op = settings.openPanel
              const hit = (op.nodeId && ids.has(op.nodeId)) || (op.parentId && ids.has(op.parentId))
              if (hit) settings.openPanel = null
            }
            if (settings.collapsed && typeof settings.collapsed === 'object') {
              const kept = {}
              for (const k of Object.keys(settings.collapsed)) if (!ids.has(k)) kept[k] = settings.collapsed[k]
              settings.collapsed = kept
            }
            store.save({
              ...cur,
              settings,
              nodes: keepNodes,
              items: body.cascade ? cur.items.filter((it) => !ids.has(it.nodeId)) : cur.items,
            })
            return send(200, state(LANG))
          }

          if (body.id && !body.name) {
            return send(400, { error: '分组名不能为空' })
          }

          if (body.id) {
            const nodes = cur.nodes.map((n) => {
              if (n.id !== body.id) return n
              const next = { ...n }
              if (typeof body.name === 'string' && body.name.trim()) next.name = body.name.trim()
              if (typeof body.icon === 'string') next.icon = body.icon
              if (typeof body.note === 'string') next.note = body.note
              return next
            })
            store.save({ ...cur, nodes })
            return send(200, state(LANG))
          }

          const node = makeNode(body, cur.nodes, { now: new Date().toISOString() })
          store.save({ ...cur, nodes: [...cur.nodes, node] })
          return send(200, { ...state(LANG), createdId: node.id })
        }

        if (method === 'POST' && route === 'node/move') {
          // 移动分组。可选 index = 插到新层的第几位（0 起，跳过自己）。
          //
          // 为什么要 index：光有 parentId 只能落到末尾。跨层拖动的落点经常是
          // 「拖到某个分组的上边缘」——意思是「移到那一层，就排它前面」。
          // 没有 index 的话，一级目录被拖进二级之后就只能一路掉到最外层末尾，
          // 没法回到原来那个位置，用户会觉得「拖不回去了」。
          const body = await readBody(req)
          const cur = store.load()
          const parentId = body.parentId === undefined || body.parentId === null ? ROOT : String(body.parentId)
          if (!cur.nodes.some((n) => n.id === body.id)) {
            return send(404, { error: '没有这个分组：' + body.id })
          }
          const nodes = moveNode(cur.nodes, body.id, parentId)
          const index = Number.isFinite(body.index) ? Math.max(0, Math.floor(body.index)) : null
          if (index == null) {
            store.save({ ...cur, nodes })
            return send(200, state(LANG))
          }
          // 先把移动后的兄弟按现有 order 排好（moveNode 会把它挂到新层末尾），
          // 再把它抽出来插到 index 处，最后把整层 order 收敛成 0..n-1。
          const self = nodes.find((n) => n.id === body.id)
          const sibs = nodes
            .filter((n) => (n.parentId ?? ROOT) === parentId && n.id !== body.id)
            .sort(compareOrder)
          const at = Math.min(index, sibs.length)
          const ordered = sibs.slice(0, at).concat([self], sibs.slice(at))
          const rank = new Map(ordered.map((n, i) => [n.id, i]))
          const next = nodes.map((n) => (rank.has(n.id) ? { ...n, order: rank.get(n.id) } : n))
          store.save({ ...cur, nodes: next })
          return send(200, state(LANG))
        }

        if (method === 'POST' && route === 'item/move') {
          // 条目拖到别的分组，或同组内调整 order。
          // index 的语义同 node/move：跨组拖动落到「某个条目的上/下边缘」时，
          // 意思是「移进那个分组，并排在那一条前面/后面」，光给 nodeId 只能落到末尾。
          const body = await readBody(req)
          const cur = store.load()
          const target = cur.items.find((it) => it.id === body.id)
          if (!target) return send(404, { error: '没有这个条目：' + body.id })

          const nodeId = body.nodeId === undefined
            ? (target.nodeId ?? ROOT)
            : body.nodeId === null ? ROOT : String(body.nodeId)
          const index = Number.isFinite(body.index) ? Math.max(0, Math.floor(body.index)) : null
          if (index == null) {
            const order = Number.isFinite(body.order) ? body.order : nextOrder(cur.nodes, nodeId, cur.items)
            const items = cur.items.map((it) => (
              it.id === body.id ? { ...it, nodeId, order, updatedAt: new Date().toISOString() } : it
            ))
            store.save({ ...cur, items })
            return send(200, state(LANG))
          }

          // 和 node/move 一样：先抽出自己，再插到 index 处，最后把该层 order 收敛成 0..n-1。
          //
          // 这里必须用 compareOrder 而不是 compareItems：index 是「屏幕上第几个」，
          // 而屏幕上（手动顺序模式）是纯 order 排的。compareItems 会把置顶提到最前，
          // 于是「拖到眼前第二张上」会算成另一个位置 —— 用户看到的就是「顺序随机跳」。
          const sibs = cur.items
            .filter((it) => (it.nodeId ?? ROOT) === nodeId && it.id !== body.id)
            .sort(compareOrder)
          const at = Math.min(index, sibs.length)
          const moved = { ...target, nodeId, updatedAt: new Date().toISOString() }
          const ordered = sibs.slice(0, at).concat([moved], sibs.slice(at))
          const rank = new Map(ordered.map((it, i) => [it.id, i]))
          const now = new Date().toISOString()
          const items = cur.items.map((it) => {
            if (it.id === body.id) return { ...moved, order: rank.get(it.id) ?? 0 }
            if (!rank.has(it.id)) return it
            return { ...it, order: rank.get(it.id), updatedAt: now }
          })
          store.save({ ...cur, items })
          return send(200, state(LANG))
        }

        if (method === 'POST' && route === 'item/reorder') {
          // 拖拽排序：前端算出目标分组里条目的完整顺序，一次提交。
          //
          // 为什么不复用 item/move 一条一条改：那样拖着放一次要发 N 个请求，
          // 中间任何一条失败都会留下「顺序改了一半」的状态，而且 order 会越写越大
          // （每层都从 max+1 往上加，几千次之后就不再是「密集整数」了）。
          // 这里一次性把该层重排成 0..n-1，顺手把 order 收敛回来。
          const body = await readBody(req)
          const cur = store.load()
          const nodeId = body.nodeId == null ? ROOT : String(body.nodeId)
          const ids = Array.isArray(body.ids) ? body.ids.map(String) : []
          if (!ids.length) return send(400, { error: 'ids 不能为空' })

          const inGroup = new Set(cur.items.filter((it) => (it.nodeId ?? ROOT) === nodeId).map((it) => it.id))
          const unknown = ids.filter((id) => !inGroup.has(id))
          if (unknown.length) {
            return send(400, { error: '这些条目不在目标分组里：' + unknown.join(', ') })
          }

          // 整层收敛：ids 可能只列了一部分（比如前端只提交了筛选后可见的那些，
          // 或者是旧版本客户端）。只给列出来的写 order 会留下两种坏情况：
          //   ① 没列出的仍是旧 order，和新的 0..n-1 撞号 → 同号时靠 createdAt/id
          //      兜底，屏幕上看着像「随机跳」；
          //   ② order 出现空档，下次 nextOrder 又往上加，越拖越乱。
          // 所以这里把「没列出的」按现有顺序补在后面，整层统一重写成 0..n-1。
          const listed = new Set(ids)
          const rest = cur.items
            .filter((it) => (it.nodeId ?? ROOT) === nodeId && !listed.has(it.id))
            .sort(compareItems)
            .map((it) => it.id)
          const full = ids.concat(rest)
          const rank = new Map(full.map((id, i) => [id, i]))
          const now = new Date().toISOString()
          const items = cur.items.map((it) => {
            if (!rank.has(it.id)) return it
            return { ...it, order: rank.get(it.id), updatedAt: now }
          })
          store.save({ ...cur, items })
          return send(200, state(LANG))
        }

        if (method === 'POST' && route === 'node/reorder') {
          // 分组拖拽排序，同 item/reorder 的理由：一次提交整层顺序，
          // 并把 order 收敛成 0..n-1，不让它无限增长。
          const body = await readBody(req)
          const cur = store.load()
          const parentId = body.parentId == null ? ROOT : String(body.parentId)
          const ids = Array.isArray(body.ids) ? body.ids.map(String) : []
          if (!ids.length) return send(400, { error: 'ids 不能为空' })

          const inGroup = new Set(cur.nodes.filter((n) => (n.parentId ?? ROOT) === parentId).map((n) => n.id))
          const unknown = ids.filter((id) => !inGroup.has(id))
          if (unknown.length) {
            return send(400, { error: '这些分组不在目标层：' + unknown.join(', ') })
          }

          // 同 item/reorder：整层收敛，没列出的按现有顺序补在后面，
          // 避免「只改了子集 → 撞号 / 留空档」导致的随机感。
          const listed = new Set(ids)
          const rest = cur.nodes
            .filter((n) => (n.parentId ?? ROOT) === parentId && !listed.has(n.id))
            .sort(compareOrder)
            .map((n) => n.id)
          const full = ids.concat(rest)
          const rank = new Map(full.map((id, i) => [id, i]))
          const nodes = cur.nodes.map((n) => (rank.has(n.id) ? { ...n, order: rank.get(n.id) } : n))
          store.save({ ...cur, nodes })
          return send(200, state(LANG))
        }

        if (method === 'POST' && route === 'learn') {
          // 记住「用户自己挑的东西」，下次直接进候选。
          //
          // 只增不减、按次数累加：用户第一次用对话框挑了个绿色版 exe，
          // 第二次打开同一类型的东西时它就该出现在候选里，而不是再挑一遍。
          // 上限和排序在 core/store.js 的 learnedOf 里统一处理（读盘时会裁剪）。
          const body = await readBody(req)
          const cur = store.load()
          const settings = { ...cur.settings }
          const learned = {
            openers: { ...((settings.learned && settings.learned.openers) || {}) },
            icons: Array.isArray(settings.learned && settings.learned.icons) ? [...settings.learned.icons] : [],
          }
          const now = new Date().toISOString()

          if (body.kind === 'opener') {
            const cmd = String(body.cmd || '').trim()
            if (!cmd) return send(400, { error: 'cmd 不能为空' })
            const type = String(body.type || 'file')
            const key = cmd.toLowerCase()
            const bucket = Array.isArray(learned.openers[type]) ? [...learned.openers[type]] : []
            const hit = bucket.find((o) => String(o.cmd || '').toLowerCase() === key)
            if (hit) {
              hit.count = (Number(hit.count) || 1) + 1
              hit.lastAt = now
              if (body.label) hit.label = String(body.label)
            } else {
              bucket.push({
                label: String(body.label || '').trim() || baseNameLoose(cmd).replace(/\.exe$/i, ''),
                cmd,
                args: Array.isArray(body.args) ? body.args.map(String) : [],
                count: 1,
                lastAt: now,
              })
            }
            learned.openers[type] = bucket
          } else if (body.kind === 'icon') {
            const icon = String(body.icon || '').trim()
            if (!icon) return send(400, { error: 'icon 不能为空' })
            const hit = learned.icons.find((o) => o.icon === icon)
            if (hit) {
              hit.count = (Number(hit.count) || 1) + 1
              hit.lastAt = now
            } else {
              learned.icons.push({ icon, count: 1, lastAt: now })
            }
          } else {
            return send(400, { error: 'kind 只能是 opener 或 icon' })
          }

          settings.learned = learned
          store.save({ ...cur, settings })
          return send(200, state(LANG))
        }

        if (method === 'POST' && route === 'settings') {
          const body = await readBody(req)
          const cur = store.load()
          const settings = { ...cur.settings }
          for (const k of ['view', 'sort', 'theme', 'defaultNodeId', 'lastNode', 'scroll', 'openPanel', 'collapsed', 'learned', 'clipMode', 'lang']) {
            if (body[k] === undefined) continue
            if (k === 'lang') {
              // 'auto' 是「跟着 DSH 走」，不是缺一个值。这里不能把 auto 当垃圾
              // 夹成 'zh'，否则用户选了「跟随」重启一次就变成钉死中文了。
              settings.lang = ['auto', 'zh', 'en'].includes(body.lang) ? body.lang : 'auto'
            } else if (k === 'clipMode') {
              // 和 sort 一个道理：枚举就地夹住。这个值决定每条复制时剪贴板里放什么，
              // 写进去一个 'BOTH' 或者 1，客户端就会在每次复制时走到「认不出」那一支。
              settings.clipMode = ['rich', 'both', 'shot'].includes(body.clipMode) ? body.clipMode : 'rich'
            } else if (k === 'collapsed') {
              // 折叠状态是 id → true 的映射。不在这里校验 id 是否存在：
              // normalizeState 读盘时会过滤掉已删分组的残留（只保留真实存在的），
              // 写的时候放开一点，前端就不必每次先查一遍。
              settings.collapsed = body.collapsed && typeof body.collapsed === 'object' ? { ...body.collapsed } : {}
            } else if (k === 'scroll') {
              // 滚动位置：连着发（滚动事件很密），这里只做形状收敛，
              // 不做防抖 —— 用户最后一次滚完必须落盘，防抖会把它丢掉。
              const v = body.scroll && typeof body.scroll === 'object' ? body.scroll : {}
              settings.scroll = { main: Number(v.main) || 0, tree: Number(v.tree) || 0 }
            } else if (k === 'openPanel') {
              // 退出时开着什么。null 表示什么都没开 —— 必须允许显式清空，
              // 否则关掉编辑框这件事永远写不进存档，下次进来又弹出来。
              settings.openPanel = body.openPanel && typeof body.openPanel === 'object' ? { ...body.openPanel } : null
            } else if (k === 'learned') {
              // 同理：形状校验交给 normalizeState。这里放开的好处是
              // 「清掉某一条学习记录」不需要一个专门的删接口 —— 直接 POST 整份就行。
              settings.learned = body.learned && typeof body.learned === 'object' ? body.learned : { openers: {}, icons: [] }
            } else if (k === 'sort') {
              // 枚举值就地夹住，别指望 normalizeState —— 它只在读盘时跑，
              // 而这里是先存再回读缓存，界面会立刻拿到 'whatever' 这种值，
              // 然后排序按钮上显示一堆问号。
              settings.sort = body.sort === 'recent' ? 'recent' : 'order'
            } else settings[k] = body[k]
          }
          store.save({ ...cur, settings })
          return send(200, state(LANG))
        }

        if (method === 'POST' && route === 'rescan') {
          // 「重新扫描已安装的程序」—— 让缓存立刻失效，然后把扫到的条数报回去。
          //
          // 为什么要报条数：用户刚装完一个软件，点「重新扫描」，如果界面只说
          // 「已重新扫描」，他没法判断是扫到了、还是这个软件压根没注册 App Paths。
          // 报个数才有反馈。条数按「能打开目录的程序」算，因为那是最容易缺的一类
          // （Git Bash 不写 App Paths、wt 只在 WindowsApps 的别名目录里）。
          clearCandidateCache()
          const list = dirOpeners({ platform: process.platform, learned: {} })
          return send(200, { ok: true, count: list.length, candidates: list })
        }

        if (method === 'POST' && route === 'preset/restore') {
          // 把「默认分组」补回来 —— 只补缺的那几个，已经有的一个字段都不改。
          //
          // 为什么必须幂等：用户点一次「还原默认分组」看到多了三个，再点一次
          // 还是这三个，才敢信这个按钮。要是每点一次都重建，他改过的图标、
          // 拖好的顺序、改过的名字全被冲掉，这个按钮就成了删不掉的灾难。
          // 判重的细节（同 id / 同父同名）在 presets.js 里，是纯函数。
          const body = await readBody(req)
          const cur = store.load()
          const lang = body && (body.lang === 'en' || body.lang === 'zh') ? body.lang : 'zh'
          const merged = mergePresetGroups(cur.nodes, lang, new Date().toISOString())
          if (!merged.added.length) {
            return send(200, { ...state(LANG), added: [], skipped: merged.skipped })
          }
          store.save({ ...cur, nodes: merged.nodes })
          return send(200, { ...state(LANG), added: merged.added, skipped: merged.skipped })
        }

        if (method === 'POST' && route === 'export/select') {
          // 只导一部分：前端传来勾中的分组 id / 条目 id。
          // 分组会自动带上整棵子树，散落的条目在文档里变成「游离条目」，
          // 导入时统一挂到用户选的那个分组下。
          const body = await readBody(req)
          const cur = store.load()
          const { doc, counts } = buildExportDoc(cur, {
            nodeIds: Array.isArray(body.nodeIds) ? body.nodeIds.map(String) : null,
            itemIds: Array.isArray(body.itemIds) ? body.itemIds.map(String) : null,
          })
          void counts
          return send(200, doc)
        }

        if (method === 'POST' && route === 'import/preview') {
          // 只算不写。前端拿到这份计划后让用户逐条选「跳过/覆盖/改名」。
          // 预览与执行共用 planImport —— 看到的和最后落盘的必须是同一套结果。
          const body = await readBody(req)
          const cur = store.load()
          const plan = planImport(cur, body.doc || body.state || body, {
            parentId: body.parentId,
            mergeNodes: body.mergeNodes !== false,
          })
          return send(200, plan)
        }

        if (method === 'POST' && route === 'import/apply') {
          const body = await readBody(req)
          const cur = store.load()
          const out = applyImport(cur, body.doc || body.state || body, {
            parentId: body.parentId,
            mergeNodes: body.mergeNodes !== false,
            decisions: body.decisions,
          })
          // 落盘前过一遍 normalizeState：导入是唯一「外部数据直接进来」的入口，
          // 手改过的 json、坏的 id、越界的 openerIndex 都会在这里被理顺。
          const { state: safe, repaired } = normalizeState(out.state)
          store.save(safe)
          return send(200, { ...state(LANG), repaired, applied: out.applied, counts: out.plan.counts })
        }

        if (method === 'GET' && route === 'bookmarks/browsers') {
          // 列出这台机器上能找到的浏览器 profile，让用户直接挑「Chrome 用户3」这种，
          // 不必先去浏览器里导出 HTML 再回来选文件。
          //
          // 只读、只认已知位置（见 host/browser-bookmarks.js 头注释）：不递归搜盘 ——
          // 搜出来的目录可能是旧备份或别的软件冒充的，导进去全是重复，而且搜盘会卡住面板。
          //
          // ?home= 是给测试用的：挂一个假 DSH_HOME 之后不该去扫真实的 C:\Users\xx。
          const homeOverride = url.searchParams.get('home')
          const home = homeOverride ? String(homeOverride) : os.homedir()
          const out = scanBrowserProfiles({ platform: process.platform, home })
          return send(200, out)
        }

        if (method === 'POST' && route === 'import/browser') {
          // 直读某个 profile 的 Bookmarks。和 import/bookmarks 走同一条后路：
          // 解析 → 同构 tree → bookmarksToDoc → planImport（只算不写）。
          //
          // file 只允许在扫描结果里点出来 —— 这里再挡一次任意路径：前端传上来的
          // file 必须落在某个已知 profile 目录下，否则等于给了一个任意文件读取口。
          //
          // 可以一次给多个（files）：每个浏览器的账号是一套独立书签，想把几套
          // 合起来的人不少。多份文档合并走 mergeDocs，各份 id 加前缀 ——
          // 直接数组拼接会让第二份的分组全成「父分组不存在」。
          const body = await readBody(req)
          const homeOverride = url.searchParams.get('home') || body.home
          const home = homeOverride ? String(homeOverride) : os.homedir()
          const scan = scanBrowserProfiles({ platform: process.platform, home })
          const wants = (Array.isArray(body.files) && body.files.length ? body.files : [body.file])
            .map((f) => String(f || ''))
            .filter(Boolean)
          if (!wants.length) return send(400, { error: '没说要读哪个书签文件' })

          const pickedProfiles = []
          for (const want of wants) {
            const hit = scan.profiles.find((p) => p.file === want)
            if (!hit) return send(400, { error: '这个书签文件不在浏览器目录里，先点「从浏览器直接读书签」重新挑一次' })
            pickedProfiles.push(hit)
          }

          const docs = []
          const reads = []
          let folders = 0
          let bookmarks = 0
          let skipped = 0
          let total = 0
          for (const hit of pickedProfiles) {
            const read = readProfileBookmarks(hit.file)
            if (!read.ok) return send(400, { error: read.error })
            const parsed = read.tree
            docs.push(
              bookmarksToDoc(parsed, {
                prefix: body.prefix,
                keepRootFolders: body.keepRootFolders !== false,
              }),
            )
            reads.push({
              browser: hit.browser,
              browserLabel: hit.browserLabel,
              profile: hit.profile,
              profileName: hit.profileName,
              from: read.from,
            })
            folders += parsed.folders.length
            bookmarks += parsed.bookmarks.length
            skipped += parsed.skipped
            total += parsed.total
          }

          const doc = mergeDocs(docs)
          const cur = store.load()
          const plan = planImport(cur, doc, { parentId: body.parentId, mergeNodes: body.mergeNodes !== false })
          return send(200, {
            parsed: { folders, bookmarks, skipped, total },
            // 单个时 source 与原来一模一样；多个时多给一份 sources 清单，
            // 界面按条数决定是只说「3 个用户」还是逐个列。
            source: reads[0],
            sources: reads,
            doc: body.withDoc ? doc : undefined,
            plan,
          })
        }

        if (method === 'POST' && route === 'export/html') {
          // 导回浏览器用的 Netscape 书签 HTML。这是**逃生出口**，不是往返格式：
          // 标签、备注、图标、每条选的打开程序、使用次数、置顶、以及 text/folder/app/cmd
          // 四种类型全都带不走（浏览器只认「名字 + 网址 + 层级」）。
          // 界面里必须把这句话说出来，否则用户会以为导出去再导回来就无损。
          const body = await readBody(req)
          const cur = store.load()
          const out = buildBookmarksHtml(cur, {
            nodeIds: Array.isArray(body.nodeIds) ? body.nodeIds.map(String) : null,
            rootName: body.rootName,
            // 导出文件是给人看、给浏览器读的，跟着请求语言走。
            lang: LANG,
          })
          // 一律文件下载：内容可能上百 KB，塞进 JSON 里让前端再转一次没意义
          res.statusCode = 200
          res.setHeader('content-type', 'text/html; charset=utf-8')
          res.setHeader('content-disposition', 'attachment; filename="resource-nav-bookmarks-' + Date.now() + '.html"')
          res.setHeader('cache-control', 'no-store')
          return res.end(out.html)
        }

        if (method === 'POST' && route === 'import/bookmarks') {
          // 浏览器书签：前端把文件全文丢过来（或只丢解析结果），这里解析 + 转成导入文档。
          // 走「解析 → 预览 → apply」三步，和 json 导入完全同一条路 ——
          // 用户对书签同样要能逐条决定冲突怎么办。
          const body = await readBody(req)
          const parsed = parseBookmarksHtml(String(body.html || ''))
          const doc = bookmarksToDoc(parsed, {
            prefix: body.prefix,
            keepRootFolders: body.keepRootFolders !== false,
          })
          const cur = store.load()
          const plan = planImport(cur, doc, { parentId: body.parentId, mergeNodes: body.mergeNodes !== false })
          return send(200, {
            parsed: { folders: parsed.folders.length, bookmarks: parsed.bookmarks.length, skipped: parsed.skipped, total: parsed.total },
            doc: body.withDoc ? doc : undefined,
            plan,
          })
        }

        if (method === 'POST' && route === 'import') {
          // 老接口，保留兼容：整份合并 / 整份替换。
          // 新的界面不再走这条 —— 它不给用户逐条决定的机会。
          const body = await readBody(req)
          const raw = body.state || body
          const { state: next, repaired } = normalizeState(raw)
          const merged = body.mode === 'replace' ? next : mergeState(store.load(), next)
          store.save(merged)
          return send(200, { ...state(LANG), repaired })
        }

        if (method === 'POST' && route === 'open') {
          const body = await readBody(req)
          const cur = store.load()
          // 目标只取自保存的记录，绝不接受请求里传来的任意路径
          const item = cur.items.find((it) => it.id === body.id)
          if (!item) return send(404, { error: '条目不存在' })

          const opener =
            Number.isInteger(body.openerIndex) && body.openerIndex >= 0
              ? item.openers[body.openerIndex] || null
              : Number.isInteger(item.openerIndex) && item.openerIndex >= 0
                ? item.openers[item.openerIndex] || null
                : null

          const plan = buildOpenPlan({ platform, type: item.type, target: item.target, opener })
          if (!plan.ok) return send(400, { error: plan.error, plan })

          if (body.dryRun) {
            // `command` 是给人复制到终端里用的**可读**形式（见 planToCommand），
            // 它和真正交给 execFile 的东西不是一回事 —— 真正执行的是
            // launchFor(plan) 之后的结果（目录+终端会被换成 `cmd /c start`，
            // 路径改经环境变量传）。所以这里额外给 `exec`，让探针能验真身，
            // 而不是验那行给人看的字符串。
            return send(200, {
              ok: true,
              dryRun: true,
              command: planToCommand(plan),
              exec: publicExec(launchFor(plan)),
              plan,
            })
          }

          const result = await runPlan(plan)
          if (result.ok) {
            const items = cur.items.map((it) =>
              it.id === item.id
                ? { ...it, openCount: (it.openCount || 0) + 1, lastOpenedAt: new Date().toISOString() }
                : it,
            )
            store.save({ ...cur, items })
          }
          return send(result.ok ? 200 : 500, { ...result, command: planToCommand(plan) })
        }

        // 「在文件夹中显示」：把资源所在位置在资源管理器里选中/打开。
        // 和 open 一样，目标只取自库里存的记录，不接受请求传路径。
        if (method === 'POST' && route === 'reveal') {
          const body = await readBody(req)
          const cur = store.load()
          const item = cur.items.find((it) => it.id === body.id)
          if (!item) return send(404, { error: '条目不存在' })

          const plan = buildRevealPlan({ platform, type: item.type, target: item.target })
          if (!plan.ok) return send(400, { error: plan.error, plan })

          if (body.dryRun) return send(200, { ok: true, dryRun: true, command: planToCommand(plan), plan })
          const result = await runPlan(plan)
          return send(result.ok ? 200 : 500, { ...result, command: planToCommand(plan) })
        }

        if (method === 'POST' && route === 'filter') {
          const body = await readBody(req)
          const s = store.load()
          const items = filterItems(s.items, {
            q: body.q,
            tags: body.tags,
            nodeId: body.nodeId,
            types: body.types,
            nodes: s.nodes,
            includeChildren: body.includeChildren !== false,
            onlyPinned: Boolean(body.onlyPinned),
            index: buildIndex(s.items),
          })
          return send(200, { items })
        }

        if (method === 'GET' && route === 'meta') {
          return send(200, {
            name,
            version: versionOfThisPlugin(),
            platform,
            types: ITEM_TYPES,
            dataDir: dir,
            dataFile: path.join(dir, 'state.json'),
            home: dshHome(),
            node: process.version,
            arch: os.arch(),
          })
        }

        if (method === 'GET' && route === 'duplicates') {
          // 只读：只算「算同一个东西」的组，一条都不删。
          // 哪一份该留取决于它挂在哪个目录下 —— 那是用户的组织意图，
          // 后端只把候选和「建议保留」摆出来，删哪些由人在界面上点。
          const cur = store.load()
          const groups = findDuplicateGroups(cur.items)
          return send(200, {
            groups,
            stats: {
              groups: groups.length,
              extra: groups.reduce((n, g) => n + g.items.length - 1, 0),
              items: cur.items.length,
            },
          })
        }

        if (method === 'GET' && route === 'audit') {
          // 只读，且只回最近的若干条。审计文件本身不暴露给前端下载 ——
          // 它记的是「谁在什么时候拉起过什么程序」，属于本机痕迹，
          // 界面上只用来回答「刚才那次导入成没成」。
          const limit = Number(q.get('limit'))
          const out = audit.read(Number.isFinite(limit) && limit > 0 ? Math.min(limit, 500) : 50)
          return send(200, { entries: out.entries, stats: out.stats })
        }

        // 这两句是「前缀 + 动态值」，不能指望字典里有整句 —— 字典里只登记
        // 两个前缀（`没有这个接口：` / `前缀是 `），这里显式拼。
        return send(404, { error: tr('没有这个接口：') + route, hint: tr('前缀是 ') + ROUTE })
      } catch (e) {
        // 上面那个 `send` 在 try 里，这里在 try 外面，拿不到它 —— 但 500
        // 同样该是当前语言。所以独立算一次，且**吞掉一切异常**：
        // 这句话出现的地方，本来就已经有一个错误在飞了。
        //
        // `e?.message` 为什么要过一遍 phrase：throw 出来的既有原生错误
        // （`ENOENT: no such file...`，英文），也有我们自己抛的中文
        // （`目标不能为空（文本类型除外）`、`分组名不能为空`），还有拼出来的
        // （`目标分组不存在：nd_x`）。英文界面下原样吐中文 = 界面上突然掉一句
        // 方块字，而它又是最该看懂的那句。翻不出来也不影响：字典查不到就原样返回。
        let head = 'Internal error'
        let phrased = null
        try {
          // 和上面主路径同一条规矩：存档里的 `auto` 不能直接当 fallback 用。
          // `toLang('auto')` 会被归成 en（不是中文就算英文），于是测试里
          // 一个从没设过语言的库，报错全成了英文 —— 这条以前只影响 head，
          // 现在 e.message 也要翻，就把这个坑放大成「中文库里出英文报错」。
          let savedLang = 'zh'
          try { savedLang = (store.peek().settings.lang === 'en') ? 'en' : 'zh' } catch { savedLang = 'zh' }
          const lang = toLang(langFromRequest(req, null, savedLang))
          const tr2 = makeT(lang)
          head = tr2('内部错误')
          if (e && typeof e.message === 'string' && e.message) phrased = phrase(lang, e.message)
        } catch { head = 'Internal error' }
        return sendJson(res, 500, { error: phrased || e?.message || head })
      }
    }

    // 新宿主：给宿主一个 auth 选择器，让四个冒烟常量名走 anonymous（探针拿不到登录 cookie），
    // 其余全部 required；旧宿主不认识这个字段，不传。
    const legacyAuth = hasLegacyAuth(ctx)
    const smokeAuth = (request) => {
      try {
        const method = String(request?.method || 'GET').toUpperCase()
        if (method === 'GET' || method === 'HEAD') {
          const routeName = routeNameOf(request.url)
          if (Object.hasOwn(SMOKE, routeName.toLowerCase())) return 'anonymous'
        }
      } catch { /* 认不出来就按需鉴权处理 */ }
      return 'required'
    }
    const registeredRoute = { kind: 'prefix', path: ROUTE, handler }
    if (!legacyAuth) registeredRoute.auth = smokeAuth
    // ctx.effect 会在插件卸载/热重载时自动摘掉路由
    ctx.effect(() => ctx.webServer.register(registeredRoute), 'dsh-resource-nav: ' + ROUTE)

    /**
     * 自己兜住自己的异步错误。
     *
     * DSH 内核（app.asar 的 installFailLoud）对 unhandledRejection /
     * uncaughtException 的处理是 proc.exit(1) —— 这是刻意的，不做带病运行。
     * 但插件跑在宿主进程里，一个逃出去的错误就等于用户丢掉整个会话。
     * 2026-11-19 那条三连崩就是集合里的 dsh-context 因为沙箱缺 logger 而
     * 在 catch 里把自己抛死，连累了整个 DSH。
     *
     * 只吞堆栈指向本插件目录的错误，别人的照样抛回去。
     */
    ctx.effect(
      () =>
        installSelfGuard({
          pluginDir: path.join(PATH_OF_THIS_PLUGIN, ''),
          onError: (err, type) => {
            console.warn('[dsh-resource-nav] ' + type + '（已拦截）：' + (err && (err.message || String(err))))
          },
        }),
      'dsh-resource-nav: self guard',
    )
  },
}

/** 导入时的合并：同 id 的以新的为准，新的补进来 */
function mergeState(cur, incoming) {
  const nodes = new Map()
  for (const n of cur.nodes) nodes.set(n.id, n)
  for (const n of incoming.nodes) nodes.set(n.id, n)
  const items = new Map()
  for (const i of cur.items) items.set(i.id, i)
  for (const i of incoming.items) items.set(i.id, i)
  return {
    ...cur,
    nodes: [...nodes.values()],
    items: [...items.values()],
    settings: { ...cur.settings, ...incoming.settings },
  }
}

export default __default__
