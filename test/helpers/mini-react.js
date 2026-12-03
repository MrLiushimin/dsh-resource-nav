/**
 * 迷你 React —— 只为「不开浏览器也能验前端」而存在。
 *
 * 本机（以及 DSH profile 里）都没有装 react / react-dom / jsdom，
 * 而客户端 bundle 的真实效果恰恰是最容易写错的地方：未定义变量、
 * hooks 顺序错乱、条件调用 hook、点击后没反应……这些静态检查一个都抓不到。
 *
 * 实现要点（够用即可，不追求性能）：
 *   - createElement / useState / useEffect / useMemo / useCallback / useRef
 *   - 组件实例按「渲染路径」缓存，这样子组件（对话框、编辑器）里的
 *     useState 在父组件重渲时不会丢（否则输入框一打字就清空）
 *   - 渲染是同步重入的：setState 立刻重渲，测试里可以「点一下马上断言」
 *
 *   - key：同一个位置换了 key 就是要换一个实例（真 React 靠它决定
 *     「复用」还是「重建」）。少了这条，组件里 useState 的初始值只在
 *     第一次挂载时算一次，从「编辑 A」切到「编辑 B」看着像功能坏了，
 *     而所有用例照样全绿 —— 冒烟里真抓到过（分组下拉停在上一组）。
 *
 * 明确不支持：key 的「同层重排复用」（只按 key 判等，不做列表 diff
 * 的最小移动）、并发模式、context、React.memo 浅比较。
 */

const Fragment = Symbol('Fragment')

let currentInst = null

/* ---------------- hooks ---------------- */

// 真 React 有一条硬规则：同一次渲染里 hook 的**数量和顺序**必须和上一次完全一致，
// 否则抛 #310。迷你 React 原先只是按序号取/建，多调一个就默默多建一个 ——
// 于是「hook 放在 if (!s) return 之后」这类 bug 在 156 个用例里全绿，到真机才炸
// （整个 main 槽位崩掉、面板根本不出现）。
//
// 这里补上同一条校验：渲染时记下这次用了几个 hook，渲染结束比对上一次，
// 不一致就抛，错误信息直接说明是「加载完成那一帧 hook 数量变了」。
function assertHookCount(inst, count) {
  if (inst.__hookCount === undefined) {
    inst.__hookCount = count
    return
  }
  if (inst.__hookCount !== count) {
    throw new Error(
      'hook 数量变了：上次 ' +
        inst.__hookCount +
        ' 个，这次 ' +
        count +
        ' 个（React 会报 #310）。' +
        '最常见的原因是某个 hook 写在了提前 return 之后 —— ' +
        '数据从 null 变成有值那一帧会多走到一个 hook。' +
        '组件：' +
        ((inst.type && inst.type.name) || '匿名'),
    )
  }
}

function nextHook(initFactory) {
  if (!currentInst) throw new Error('hook 只能在组件渲染期间调用')
  const i = currentInst.index++
  if (currentInst.hooks.length <= i) {
    const h = { value: initFactory(), deps: undefined, set: null, pending: false, effect: null }
    // 记住归属，effect 的清理函数要按实例回查
    h.__inst = currentInst
    h.__idx = i
    currentInst.hooks.push(h)
  }
  return currentInst.hooks[i]
}

export function useState(initial) {
  const h = nextHook(() => (typeof initial === 'function' ? initial() : initial))
  if (!h.set) {
    h.set = (v) => {
      const next = typeof v === 'function' ? v(h.value) : v
      if (Object.is(next, h.value)) return
      h.value = next
      scheduleRender()
    }
  }
  return [h.value, h.set]
}

export function useRef(initial) {
  const h = nextHook(() => ({ ref: { current: initial } }))
  return h.value.ref
}

function depsEqual(a, b) {
  if (a === undefined || b === undefined) return false
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

export function useMemo(fn, deps) {
  const h = nextHook(() => ({ memo: undefined, mdeps: undefined }))
  if (!h.value.memo || !depsEqual(h.value.mdeps, deps)) {
    h.value.memo = fn()
    h.value.mdeps = deps
  }
  return h.value.memo
}

export function useCallback(fn, deps) {
  return useMemo(() => fn, deps)
}

export function useEffect(fn, deps) {
  const h = nextHook(() => ({ effect: null, edeps: undefined, pending: false }))
  if (!depsEqual(h.value.edeps, deps) || !h.value.effect) {
    h.value.effect = fn
    h.value.edeps = deps
    h.value.pending = true
    pendingEffects.push(h)
  }
}

/* ---------------- element ---------------- */

export function createElement(type, props, ...children) {
  const flat = []
  const push = (c) => {
    if (c === null || c === undefined || c === false || c === true) return
    if (Array.isArray(c)) return c.forEach(push)
    flat.push(c)
  }
  children.forEach(push)
  return { type, props: props || {}, children: flat, key: (props && props.key) || null }
}

/* ---------------- 渲染引擎 ---------------- */

let root = null // { element, cache, dirty, tree }
let rendering = false
const pendingEffects = []
const effectCleanups = new Map() // inst -> { [hookIndex]: cleanup }

function scheduleRender() {
  if (!root) return
  root.dirty = true
  if (rendering) return
  flush()
}

function flush() {
  if (!root) return
  let guard = 0
  rendering = true
  try {
    while (root.dirty && guard++ < 200) {
      root.dirty = false
      const seen = new Set()
      const hostSeen = new Set()
      root.tree = renderNode(root.element, 'r', { seen, hostSeen })
      // 清掉这一轮没出现的实例（组件被卸载）
      for (const path of [...root.cache.keys()]) {
        if (!seen.has(path)) {
          const inst = root.cache.get(path)
          // bucket 是 { hookIndex: cleanup } 的普通对象，必须取 values 才能迭代
          for (const c of Object.values(effectCleanups.get(inst) || {})) if (typeof c === 'function') c()
          effectCleanups.delete(inst)
          root.cache.delete(path)
        }
      }
      for (const path of [...root.hosts.keys()]) if (!hostSeen.has(path)) root.hosts.delete(path)
      runPendingEffects()
    }
    if (guard >= 200) throw new Error('渲染不收敛：疑似在渲染中无条件 setState')
  } finally {
    rendering = false
  }
}

function runPendingEffects() {
  // 依赖变化的 effect 在这一轮渲染后统一跑（和 React 一样，渲染期间不跑副作用）
  let guard = 0
  while (pendingEffects.length && guard++ < 50) {
    const list = pendingEffects.splice(0, pendingEffects.length)
    for (const h of list) {
      if (!h.value.pending) continue
      h.value.pending = false
      const inst = h.__inst
      const idx = h.__idx
      const bucket = effectCleanups.get(inst) || {}
      if (typeof bucket[idx] === 'function') bucket[idx]()
      const ret = h.value.effect()
      bucket[idx] = typeof ret === 'function' ? ret : null
      effectCleanups.set(inst, bucket)
    }
  }
}

function renderNode(node, path, ctx) {
  if (node === null || node === undefined || node === false || node === true) return null
  if (typeof node === 'string' || typeof node === 'number') return { type: 'text', text: String(node), children: [] }
  if (Array.isArray(node)) {
    return { type: 'array', props: {}, children: node.map((c, i) => renderNode(c, path + '.' + i, ctx)).filter(Boolean) }
  }
  if (typeof node.type === 'function' || node.type === Fragment) {
    // 位置 + key 一起决定「这是不是同一个组件实例」。
    // 同一个位置换了 key => 旧实例连同它那一串 useState 一起丢掉，重建。
    const slot = node.key === null || node.key === undefined ? path : path + '\u0000' + String(node.key)
    ctx.seen.add(slot)
    let inst = root.cache.get(slot)
    if (!inst || inst.type !== node.type) {
      inst = { type: node.type, props: {}, children: [], hooks: [], index: 0, path: slot }
      root.cache.set(slot, inst)
    }
    // 和真 React 一样：children 既作为 props.children 传给组件，
    // 也保留在 node.children 上供 Fragment 使用。
    // 少了这一步，所有 <Dialog>…</Dialog> 这类「包壳组件」都会渲染成空盒子。
    inst.props = node.props ? Object.assign({}, node.props, { children: node.children || [] }) : { children: node.children || [] }
    inst.children = node.children || []
    const prevInst = currentInst
    const prevIndex = inst.index
    currentInst = inst
    inst.index = 0
    let out
    let used = 0
    try {
      out = node.type === Fragment ? { type: 'array', props: {}, children: inst.children } : node.type(inst.props, inst.children)
      used = inst.index
    } finally {
      currentInst = prevInst
      inst.index = prevIndex
    }
    // 渲染结束后校验 hook 数量（真 React 的 #310 规则），
    // 只在组件函数本体上做，Fragment 不涉及 hook。
    if (node.type !== Fragment) assertHookCount(inst, used)
    const rendered = renderNode(out, path + '#out', ctx)
    if (!rendered) return null
    rendered.__inst = inst
    return rendered
  }
  // 宿主元素
  const children = []
  for (let i = 0; i < (node.children || []).length; i++) {
    const c = renderNode(node.children[i], path + '.' + i, ctx)
    if (c) children.push(c)
  }
  // 宿主元素按 path 复用同一个对象。
  //
  // 真 React 里两次渲染之间 DOM 节点是同一个 —— 挂在节点上的运行时状态
  // （scrollTop / selectionStart / 焦点）会自然留着。要是这里每帧都造新对象，
  // 「记住滚到哪儿」这类功能在测试里就永远验不到：恢复时明明设了，
  // 下一帧读到的却是个 scrollTop 为 undefined 的新壳。
  const elSlot = node.props && node.props.key !== null && node.props.key !== undefined ? path + '\u0000' + String(node.props.key) : path
  let el = root.hosts.get(elSlot)
  if (!el || el.type !== node.type) {
    el = { type: node.type, props: {}, children: [] }
    root.hosts.set(elSlot, el)
  }
  ctx.hostSeen.add(elSlot)
  el.props = node.props || {}
  el.children = children
  // ref 回调：真 React 会在挂载/更新时把 DOM 元素传进去。
  // 这里传的是「渲染树节点」而不是真 DOM —— 面板里用 ref 的地方
  // （滚动容器）只读写 scrollTop / scrollHeight，测试里这些是明确的假值，
  // 但至少能验到「恢复时到底有没有往下设」。
  const ref = node.props && node.props.ref
  if (typeof ref === 'function') {
    try {
      ref(el)
    } catch {
      /* ref 回调炸掉不该影响渲染 */
    }
  }
  return el
}

// 把 inst 绑到 hook 上，供 effect 清理用（已在 nextHook 里做，这里保留说明）

/**
 * 挂载
 * @param {object} element createElement 的结果
 */
export function mount(element) {
  root = { element, cache: new Map(), hosts: new Map(), dirty: true, tree: null }
  flush()
  return {
    get tree() {
      return root && root.tree
    },
    rerender() {
      if (!root) return
      root.dirty = true
      flush()
    },
    unmount() {
      if (!root) return
      for (const inst of root.cache.values()) {
        for (const c of Object.values(effectCleanups.get(inst) || {})) if (typeof c === 'function') c()
      }
      effectCleanups.clear()
      root = null
    },
  }
}

/* ---------------- 查询 / 交互 ---------------- */

export function flatten(tree) {
  const out = []
  const walk = (n) => {
    if (!n) return
    if (n.type === 'array') {
      for (const c of n.children || []) walk(c)
      return
    }
    out.push(n)
    for (const c of n.children || []) walk(c)
  }
  walk(tree)
  return out
}

export function textOf(tree) {
  return flatten(tree)
    .filter((n) => n.type === 'text')
    .map((n) => n.text)
    .join('')
}

export function findAll(tree, pred) {
  return flatten(tree).filter((n) => n.type !== 'text' && pred(n))
}

export function byClass(tree, cls) {
  return findAll(tree, (n) => {
    const c = n.props && n.props.className
    return typeof c === 'string' && c.split(/\s+/).indexOf(cls) >= 0
  })
}

export function byTag(tree, tag) {
  return findAll(tree, (n) => n.type === tag)
}

export function byText(tree, label) {
  return findAll(tree, (n) => {
    const kids = n.children || []
    return kids.length === 1 && kids[0].type === 'text' && kids[0].text === label
  })
}

/** 触发事件（React 风格 props 名：click → onClick，dragstart → onDragStart） */
export function fire(el, eventName, payload) {
  const want = 'on' + eventName[0].toUpperCase() + eventName.slice(1)
  const props = (el && el.props) || {}
  // 先精确匹配；不行再按小写比对 —— 多词事件（dragstart → onDragStart）
  // 没法靠首字母大写拼出来，只能宽松找一次。
  let fn = props[want]
  if (typeof fn !== 'function') {
    const lower = want.toLowerCase()
    for (const k of Object.keys(props)) {
      if (k.toLowerCase() === lower && typeof props[k] === 'function') { fn = props[k]; break }
    }
  }
  if (typeof fn !== 'function') throw new Error(`元素上没挂 ${want}（type=${el && el.type}）`)
  const target = {
    value: el.props && el.props.value !== undefined ? el.props.value : '',
    checked: false,
    clientX: 0,
    clientY: 0,
  }
  const evt = Object.assign({ button: 0, preventDefault() {}, stopPropagation() {} }, payload || {}, {
    target,
    currentTarget: target,
  })
  if (payload && payload.checked !== undefined) target.checked = payload.checked
  // tagName：Enter 提交要按「是不是 textarea」分流（多行框里 Enter 是换行）。
  // payload.target 会被下面这层覆盖掉，所以 tagName 得单独传。
  if (payload && payload.tagName !== undefined) target.tagName = payload.tagName
  if (payload && payload.value !== undefined) target.value = payload.value
  if (payload && payload.clientX !== undefined) target.clientX = evt.clientX = payload.clientX
  if (payload && payload.clientY !== undefined) target.clientY = evt.clientY = payload.clientY
  // 落点判断（分组行的「上下边缘=排序 / 中间=放进去」）需要行的高度和位置。
  // 测试里用 payload.rect 显式给一份，不给就当作「拿不到布局」。
  if (payload && payload.rect) target.getBoundingClientRect = () => payload.rect
  return fn(evt)
}

export function typeInto(el, value) {
  const fn = el && el.props && el.props.onChange
  if (typeof fn !== 'function') throw new Error('元素上没有 onChange')
  return fn({ target: { value }, preventDefault() {}, stopPropagation() {} })
}

export { Fragment }
