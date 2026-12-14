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
export const PRESET_GROUPS = [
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

export function presetNodeId(key) {
  return ID_PREFIX + key
}

export function isPresetNodeId(id) {
  return String(id || '').indexOf(ID_PREFIX) === 0
}

/** 预设分组名按语言取。lang 只认 'zh' / 'en'，别的当 zh。 */
export function presetName(item, lang) {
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
export function presetNodes(lang, now = '') {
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
export function localizePresetNames(nodes, lang) {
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
export function mergePresetGroups(nodes, lang, now = '') {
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
