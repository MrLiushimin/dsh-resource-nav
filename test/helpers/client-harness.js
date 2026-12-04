/**
 * 客户端 harness —— 把 dist/client.js 真正跑起来，但不开浏览器。
 *
 * 做法和 DSH 的加载器一致：`new Function('window','self','globalThis','console', source)`，
 * 然后捕获 `window.__ModuleLoader__.load({ id, factory })`，
 * 用假 require 喂一个迷你 React 进去，再 apply 一个假 ctx 收集 slot 注册。
 *
 * 关键细节：bundle 里 `fetch(...)`、`document`、`navigator`、`confirm` 都是**裸调用**
 * （浏览器里 window.xxx 就是全局 xxx）。所以这些替身必须挂到进程全局上，
 * 只在 fakeWindow 上挂是没用的 —— 这一点踩过一次，先写在这里。
 *
 * 这样能在**几十毫秒**内验到：
 *   - bundle 语法/加载没问题
 *   - main + sidebar 两个 slot 的注册参数对不对（key/id 混用会看不见）
 *   - 面板首次渲染不抛错
 *   - 点「＋ 添加」→ 填表 → 保存 这样的交互真的能走通
 *
 * 唯一验不到的：真实 CSS 布局和视觉。那个最后用真机点一次。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import * as MR from './mini-react.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientFile = path.join(here, '..', '..', 'dist', 'client.js')

/** 极简 fetch 替身：把请求转给一个 handler */
export function makeFetch(handler) {
  const calls = []
  async function fetchStub(url, init) {
    const method = (init && init.method) || 'GET'
    const body = init && init.body ? JSON.parse(init.body) : null
    calls.push({ url, method, body })
    const r = await handler({ url, method, body })
    const text = JSON.stringify(r.body === undefined ? null : r.body)
    return {
      ok: r.status === undefined ? true : r.status < 400,
      status: r.status || 200,
      text: async () => text,
      json: async () => JSON.parse(text),
      // 复制富文本时要把图片取回来再内联成 data URL（copyRich → assetAsDataUrl
      // 走的是 `r.blob()`）。不补这个方法，那条路径会静默 catch 成空字符串，
      // 测试里看着「复制成功了」，实际一张图都没带上。
      blob: async () => {
        if (r.blob) return r.blob
        const b = r.blobBytes || new Uint8Array([137, 80, 78, 71])
        return new Blob([b], { type: (r.headers && r.headers['content-type']) || 'image/png' })
      },
    }
  }
  fetchStub.calls = calls
  return fetchStub
}

/**
 * 临时把一组全局变量换掉，返回还原函数。
 *
 * 必须走 Object.defineProperty：Node 24 的 globalThis.navigator 是**只有 getter** 的访问器，
 * 直接赋值会抛 `Cannot set property navigator of #<Object> which has only a getter`。
 */
function installGlobals(map) {
  const saved = []
  for (const [k, v] of Object.entries(map)) {
    const desc = Object.getOwnPropertyDescriptor(globalThis, k)
    saved.push([k, desc])
    try {
      Object.defineProperty(globalThis, k, { value: v, writable: true, configurable: true, enumerable: true })
    } catch {
      // 实在改不了就跳过：调用方会在 bundle 里用到时报错，到时候能看出是哪个全局
    }
  }
  return () => {
    for (const [k, desc] of saved.reverse()) {
      try {
        if (desc) Object.defineProperty(globalThis, k, desc)
        else delete globalThis[k]
      } catch {
        /* 还原失败的极少数情况下忽略，进程马上结束 */
      }
    }
  }
}

/**
 * FileReader 替身。
 *
 * Node 里 `typeof FileReader === 'undefined'`，而「复制带图的正文」这条路要
 * 把 `<img src="resource-nav/asset/x.png">` 内联成 data URL（粘到微信/飞书里
 * 才显示得出图）。少了这个替身，`new FileReader()` 抛错被 `catch` 吞掉，
 * 图片全被静默丢掉 —— 测试仍然「通过」，粘出去却是一张破图。
 *
 * 只实现 bundle 用到的 readAsDataURL，行为对齐浏览器：异步回调 onload。
 */
class FakeFileReader {
  constructor() {
    this.result = null
    this.onload = null
    this.onerror = null
  }

  async readAsDataURL(blob) {
    try {
      const buf = Buffer.from(await blob.arrayBuffer())
      const type = (blob && blob.type) || 'application/octet-stream'
      this.result = 'data:' + type + ';base64,' + buf.toString('base64')
      fileReads.push(this.result)
      setImmediate(() => { if (this.onload) this.onload() })
    } catch (e) {
      setImmediate(() => { if (this.onerror) this.onerror(e) })
    }
  }
}

/** 每次 readAsDataURL 产出的 data URL，测试里可以断言「图真的被读进来了」 */
const fileReads = []

/**
 * canvas 替身。
 *
 * clipMode=both/shot 这两档靠 `composeShot` 把「正文 + 所有图」画成一张长图。
 * 少了这个替身，`createElement('canvas')` 没有 getContext，composeShot 只能
 * resolve(null) 走退路 —— 那条退路会被测到，但**正路（真的画出一张图）永远没验过**，
 * 于是「shot 档不给 html/plain」这种断言在测试里根本跑不到，变异也抓不住。
 *
 * 这里不真画像素（node 没有 canvas），只保证：
 *   - getContext 返回的对象有 composeShot 用到的全部成员；
 *   - toDataURL 返回一段**合法的、能 atob 回真字节**的 PNG data URL，
 *     长度随画布高度变（所以「图里是否含正文」还能从字节数上验）。
 * 真正的「画出来是不是白板」由 scripts/shot-check.mjs 在真 Edge 里验。
 */
export const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function makeFakeCanvas() {
  const canvas = {
    tagName: 'CANVAS',
    style: {},
    children: [],
    width: 300,
    height: 150,
    // 画了什么、按什么顺序画的 —— 用例靠它验「图没有全被挪到文字后面」。
    // 光看产物字节验不出顺序：先铺字再贴图、和图文交替，字节数可能一样。
    ops: [],
  }
  const ctx = {
    font: '10px sans-serif',
    fillStyle: '#000',
    textBaseline: 'alphabetic',
    // 按真实字宽折行靠它：中文算 1 个字宽、ASCII 算半个，跟真浏览器量级接近。
    measureText(s) {
      let w = 0
      for (const ch of String(s)) w += ch.charCodeAt(0) > 0x2e80 ? 15 : 7.5
      return { width: w }
    },
    fillRect() {},
    fillText(text, x, y) { canvas.ops.push({ what: 'text', text: String(text), y }) },
    drawImage(im, x, y, w, h) { canvas.ops.push({ what: 'img', y, w, h }) },
    // 有它 composeShot 才会走 2 倍物理像素那条路（高分屏放大）。
    // 假的这里不真变换，但**这条分支要被走到** —— 否则「画布尺寸翻倍、
    // 坐标没跟着翻倍」这类错在测试里永远看不见。
    setTransform() {},
  }
  canvas.getContext = () => ctx
  canvas.toDataURL = () => {
    // 高度越大 base64 越长 —— 用作「长图里含正文」的代理指标。
    // 必须是真的合法 base64（Buffer 生成）：随手拼 'A' 会让 atob 抛
    // InvalidCharacterError，dataUrlToBlob 返回 null，整条 shot 分支就
    // 悄悄退化成「只给第一张原图」—— 测试照样绿，正路却没被验过。
    const filler = Buffer.from('fake-png-' + canvas.height + '-' + '#'.repeat(canvas.height)).toString('base64')
    return 'data:image/png;base64,' + filler
  }
  return canvas
}

/**
 * 图片替身：`new Image()` 之后读 `.onload` —— composeShot 靠它判断图齐了没。
 * 下一轮微任务触发 onload，和真浏览器一样是异步的。
 */
class FakeImage {
  constructor() {
    this.width = 200
    this.height = 120
    this.onload = null
    this.onerror = null
    this._src = ''
  }

  get src() { return this._src }

  set src(v) {
    this._src = v
    setImmediate(() => { if (this.onload) this.onload() })
  }
}

/**
 * 加载 bundle 并 apply。
 * @param {object} opt
 * @param {Function} opt.fetch  假 fetch
 */
export function loadClient(opt = {}) {
  const source = fs.readFileSync(clientFile, 'utf8')
  const captured = { loads: [], registers: [], injections: [], effects: [] }
  let factoryResult = null

  // 键盘监听必须能挂上：面板用 document.addEventListener('keydown', ...) 支持
  // Esc 关菜单 / 上下键选菜单项。harness 里没有真 document，之前少这一条会让
  // 每个用例都在 apply 阶段炸掉（'document.addEventListener is not a function'）。
  const docListeners = new Map()
  // 键盘处理里要 `document.querySelectorAll('.rnv-menu button')` 才能做上下键导航。
  // harness 里没有真 DOM，所以允许测试显式喂一组「像 button 的对象」进这个表。
  const queryResults = new Map()
  // document.body 要给导出用（<a> 必须挂在文档里才点得动）
  const fakeBody = {
    children: [],
    appendChild(c) { this.children.push(c); return c },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); return c },
  }
  const fakeDocument = {
    head: { appendChild() {} },
    getElementById: () => null,
    // 备份/恢复用到 createElement('a')（导出下载）和 createElement('input')（选文件）。
    // 前者要能点、后者要记下 onchange 让测试自己喂 files —— 所以不能是空壳。
    createElement: (tag) => {
      const name = String(tag || '').toLowerCase()
      // canvas 要能真「画」：composeShot（clipMode=both/shot）靠它合成整段长图。
      if (name === 'canvas') return makeFakeCanvas()
      const el = { tagName: name.toUpperCase(), style: {}, children: [] }
      el.click = () => { el.__clicked = (el.__clicked || 0) + 1 }
      el.appendChild = (c) => { el.children.push(c); return c }
      el.removeChild = (c) => { el.children = el.children.filter((x) => x !== c); return c }
      el.setAttribute = (k, v) => { el[k] = v }
      return el
    },
    get body() { return fakeBody },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set())
      docListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      if (docListeners.has(type)) docListeners.get(type).delete(fn)
    },
    querySelector: (sel) => (queryResults.get(sel) || [])[0] || null,
    querySelectorAll: (sel) => queryResults.get(sel) || [],
    activeElement: null,
    /** 测试里主动触发一次文档级事件 */
    __fire(type, event) {
      for (const fn of Array.from(docListeners.get(type) || [])) fn(event)
    },
    __listenerCount(type) {
      return (docListeners.get(type) || new Set()).size
    },
    /** 指定某个选择器「查得到什么」。传 null 清空。 */
    __setQuery(sel, nodes) {
      if (nodes === null) queryResults.delete(sel)
      else queryResults.set(sel, nodes)
    },
    /** 清掉所有选择器替身（每个用例结尾调用，免得住上一用例的节点串味） */
    __resetQuery() {
      queryResults.clear()
      fakeDocument.activeElement = null
    },
  }

  const fakeWindow = {
    __ModuleLoader__: {
      load(desc) {
        captured.loads.push(desc)
        factoryResult = desc.factory(FakeRequire)
      },
    },
    innerWidth: 900,
    innerHeight: 640,
    location: { href: 'http://127.0.0.1:62240/' },
  }

  const FakeRequire = (name) => {
    if (name === 'react' || name === 'react/jsx-runtime') return MR
    if (name === 'react-dom') return { render() {}, createRoot: () => ({ render() {}, unmount() {} }) }
    if (name === 'react-dom/client') return { createRoot: () => ({ render() {}, unmount() {} }) }
    throw new Error('bundle 引入了不允许的模块：' + name)
  }

  // 导出备份会调 URL.createObjectURL —— Node 里有 URL，但没有这两个方法。
  // 必须**继承**真的 URL 再补静态方法：写成 Object.assign({}, URL) 会得到普通对象，
  // bundle 里 `new URL(...)` 就炸（'URL is not a constructor'）。
  const RealURL = globalThis.URL
  class FakeURL extends RealURL {
    static createObjectURL() { return 'blob:fake' }
    static revokeObjectURL() {}
  }

  // 这些必须挂全局：bundle 里是裸调用
  const restore = installGlobals({
    fetch: opt.fetch || makeFetch(async () => ({ body: {} })),
    document: fakeDocument,
    navigator: { userAgent: 'resource-nav-test', clipboard: { writeText: async () => {} } },
    confirm: () => true,
    matchMedia: () => ({ matches: false, addListener() {}, removeListener() {} }),
    URL: FakeURL,
    FileReader: FakeFileReader,
    Image: FakeImage,
  })

  // window 内部的 fetch/document 也指过去，避免 bundle 用 window.fetch 时又断了
  fakeWindow.fetch = globalThis.fetch
  fakeWindow.document = fakeDocument
  fakeWindow.navigator = globalThis.navigator
  fakeWindow.confirm = globalThis.confirm
  fakeWindow.matchMedia = globalThis.matchMedia
  fakeWindow.URL = globalThis.URL

  const runner = new Function('window', 'self', 'globalThis', 'console', source)
  const fakeConsole = { log() {}, info() {}, warn() {}, error() {} }
  runner(fakeWindow, fakeWindow, fakeWindow, fakeConsole)
  if (!factoryResult) {
    restore()
    throw new Error('bundle 没有调用 __ModuleLoader__.load')
  }
  if (typeof factoryResult.apply !== 'function') {
    restore()
    throw new Error('factory 返回的对象没有 apply')
  }

  /**
   * 宿主的 locale 服务（真 DSH 里由 @deepseek-ai/dsh-client-locale 提供）。
   *
   * 面板的「跟随 DSH」那一档就是读它 —— 少了这个替身，那条路只会退化到
   * navigator 兜底，于是「DSH 切成英文、面板跟着变英文」这件事根本没法测。
   *
   * opt.locale 可以摆 active，或者传 onSubscribe 让测试自己模拟宿主切语言。
   */
  const langListeners = new Set()
  const localeState = {
    active: (opt.locale && opt.locale.active) || 'zh',
    locales: (opt.locale && opt.locale.locales) || [{ id: 'zh' }, { id: 'en' }],
    revision: 1,
  }
  const fakeLocale = {
    getSnapshot: () => ({ ...localeState }),
    subscribe(fn) {
      langListeners.add(fn)
      return () => langListeners.delete(fn)
    },
    /** 测试用：模拟宿主换语言（真宿主会 notify 所有订阅者） */
    __switch(lang) {
      localeState.active = lang
      localeState.revision += 1
      for (const fn of Array.from(langListeners)) fn({ ...localeState })
    },
    register() { return () => {} },
    bind: () => (s) => s,
    resolveText: (s) => s,
  }

  const fakeCtx = {
    locale: fakeLocale,
    slots: {
      inject(name, fn) {
        captured.injections.push(name)
        const d = fn()
        return typeof d === 'function' ? d : () => {}
      },
      register(spec, component) {
        captured.registers.push({ spec, component })
        return () => {}
      },
      entriesOfSlot: () => [],
      available: () => true,
    },
    effect(fn) {
      captured.effects.push(fn)
      const d = fn()
      return typeof d === 'function' ? d : () => {}
    },
    get: () => undefined,
    on() {},
  }

  factoryResult.apply(fakeCtx)

  return { captured, factoryResult, fakeWindow, fakeDocument, source, restore, locale: fakeLocale }
}

/** 从注册表里取 main 组件 */
export function pickMain(captured, panelId = 'resource-nav') {
  const mains = captured.registers.filter((r) => r.spec.name === 'main')
  const hit = mains.find((r) => r.spec.key === panelId) || mains[0]
  return hit && hit.component
}

/** 从注册表里取侧栏注册项 */
export function pickSidebar(captured, panelId = 'resource-nav') {
  return captured.registers.find((r) => r.spec.name === 'sidebar.panellist' && r.spec.id === panelId)
}

export { MR }
