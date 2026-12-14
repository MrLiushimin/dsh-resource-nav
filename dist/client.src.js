/* dsh-resource-nav —— 前端 bundle（手写，不打包）
 *
 * 三条硬约束（错了就是白屏或不可见）：
 *   1) 必须走 window.__ModuleLoader__.load({ id, factory })
 *   2) factory 返回的对象必须有 apply(ctx)
 *   3) apply 里必须 ctx.slots.register({ name:'main', key:'resource-nav' }, Panel)
 *   4) 组件函数只能有 1 个参数（props）——多参数会被判定为「依赖框架注入」而拒绝渲染
 *
 * 另外两件容易踩的事：
 *   - 请求一律用相对路径 'resource-nav/xxx'。集合的代理靠 bundle 里第一段字面量
 *     做前缀探测，写成 '/state' 在集合里必然 404。
 *   - 不 import 任何 dsh client 包，只用 require('react')，这样在集合的沙箱里也能跑。
 */
window.__ModuleLoader__.load({
  id: 'dsh-resource-nav',
  factory: function (require) {
    var React = require('react')
    var h = React.createElement
    var useState = React.useState
    var useEffect = React.useEffect
    var useMemo = React.useMemo
    var useRef = React.useRef
    var useCallback = React.useCallback

    var PANEL_ID = 'resource-nav'
    // 这个字面量同时被集合的 detectClientPrefixes 用来识别后端前缀，别改格式
    var API = 'resource-nav/'

    /* ---------------- 语言 ---------------- */

    /**
     * 英文字典由 scripts/build-client.mjs 从 src/core/dict.js 读出来注入到这里。
     * 为什么是「中文原句当键」而不是 key:value：这个面板的文案天天改，
     * 拿原文当键的话，改一句的代价只是「这条暂时还是中文」，读得懂；
     * 漏翻也只会露出中文，不会露出 rnv.card.empty 这种给人看的键名。
     */
    /* ---------------- i18n ---------------- */
    //
    // 客户端这一层要自己带一份「换谁显示什么」：DSH 的 locale 服务只告诉
    // 你当前是哪种语言，不会替你翻字。而客户端产物没有模块系统（是
    // new Function 装出来的裸脚本），所以字典由构建脚本注入成字面量。
    //
    // 字典是「中文原文 → English」。key 用原文而不是 t.card.empty 这种
    // 名字的三个好处：漏翻时显示的是中文而不是键名；改一句中文不改键；
    // 组件里 T('取消') 一眼看得出显示什么。
    var DICT_EN = __DICT_EN__

    /* ---------------- 模块内部状态 ---------------- */

    // 插件 ctx。apply(ctx) 是唯一拿得到它的地方，Panel 只能间接读。
    var PLUGIN_CTX = null
    // 这一帧用哪种语言。T() 读它。
    var CUR_LANG = 'zh'
    // 用户选的（'auto' | 'zh' | 'en'），每次渲染由 Panel 从存档里刷进来。
    var LANG_PREF = 'auto'
    // 已经生效的那一种，用来判断要不要通知别人重画。
    var LANG_NOW = 'zh'
    // 谁在等语言变化（Panel 挂载时登记，卸载时撤掉）。
    var LANG_WATCHERS = []

    /** 一次翻译。不是英文、或字典里没有，原样返回中文。 */
    function T(zh) {
      return CUR_LANG === 'en' && DICT_EN[zh] ? DICT_EN[zh] : zh
    }

    /** 'zh-TW' / 'en-US' / 空 → 'zh' | 'en'。只看前缀，够用且不会误判。 */
    function toLang(raw) {
      return String(raw || '').toLowerCase().indexOf('zh') === 0 ? 'zh' : 'en'
    }

    /** 宿主（DSH 自己）现在什么语言。拿不到就空串，交给下面继续猜。 */
    function systemLang() {
      try {
        var loc = PLUGIN_CTX && PLUGIN_CTX.locale
        var active = loc && loc.getSnapshot ? loc.getSnapshot().active : ''
        if (active) return String(active)
      } catch (e) {
        // 宿主没装 locale 服务。不影响面板，往下猜。
      }
      return ''
    }

    /** 按 DSH 的语言猜（旧宿主没有 locale 服务时）。只会回 'zh' | 'en'。 */
    function navigatorLang() {
      var nav = typeof navigator === 'undefined' ? null : navigator
      var list = nav && nav.languages && nav.languages.length ? nav.languages : nav && nav.language ? [nav.language] : []
      for (var i = 0; i < list.length; i += 1) {
        var v = String(list[i] || '')
        if (/^zh/i.test(v)) return 'zh'
        if (/^en/i.test(v)) return 'en'
      }
      return ''
    }

    /**
     * 存档里的 lang（'auto' | 'zh' | 'en'）→ 这一帧真的用哪种。
     *
     * auto 走 DSH 当前语言；旧宿主没有 locale 服务时按浏览器猜；
     * 都猜不出来当中文 —— 这个面板第一批文案全是中文，猜成英文会半页没翻。
     */
    function resolveLang(raw, system) {
      if (raw === 'zh' || raw === 'en') return raw
      if (system) return toLang(system)
      return navigatorLang() || 'zh'
    }

    /**
     * TYPES / CLIP_MODE_ITEMS 是模块级常量，加载时算一次就把中文冻住了。
     * 所以先把原文记下来，每次切语言再改写 ——
     * 数组本身还是那一份，labelOf 之类旧代码一行都不用动。
     */
    function rememberZh(list) {
      for (var i = 0; i < list.length; i += 1) {
        var o = list[i]
        if (o.label && o.zhLabel === undefined) o.zhLabel = o.label
        if (o.hint && o.zhHint === undefined) o.zhHint = o.hint
      }
    }

    function applyLang(lang) {
      CUR_LANG = lang === 'en' ? 'en' : 'zh'
      // 这三份都是「加载时算一次」的模块级常量。漏一份的表现不是报错，
      // 而是那一块在英文界面里静静留着中文 —— 设置页的语言三档就漏过一次，
      // 用户看到的就是「设置那边英文语言下还是中文」。
      // 所以清单只写一处，下面统一按它重写。
      var FEEDS = [TYPES, CLIP_MODE_ITEMS, LANG_ITEMS]
      for (var f = 0; f < FEEDS.length; f += 1) rememberZh(FEEDS[f])
      for (var i = 0; i < TYPES.length; i += 1) {
        if (TYPES[i].zhLabel !== undefined) TYPES[i].label = T(TYPES[i].zhLabel)
      }
      for (var j = 0; j < CLIP_MODE_ITEMS.length; j += 1) {
        if (CLIP_MODE_ITEMS[j].zhLabel !== undefined) CLIP_MODE_ITEMS[j].label = T(CLIP_MODE_ITEMS[j].zhLabel)
        if (CLIP_MODE_ITEMS[j].zhHint !== undefined) CLIP_MODE_ITEMS[j].hint = T(CLIP_MODE_ITEMS[j].zhHint)
      }
      for (var k = 0; k < LANG_ITEMS.length; k += 1) {
        if (LANG_ITEMS[k].zhLabel !== undefined) LANG_ITEMS[k].label = T(LANG_ITEMS[k].zhLabel)
        if (LANG_ITEMS[k].zhHint !== undefined) LANG_ITEMS[k].hint = T(LANG_ITEMS[k].zhHint)
      }
    }

    /**
     * 把「用户选的」和「宿主现在的」合起来算一遍，变了就叫醒订阅方。
     *
     * 为什么用一份模块级的表、而不挂在 React state 上：DSH 换语言发生在
     * 插件外面（宿主设置），apply() 里能订阅到，但那里拿不到 Panel 的 setState。
     */
    function syncLang(pref) {
      LANG_PREF = pref === 'zh' || pref === 'en' ? pref : 'auto'
      var next = resolveLang(LANG_PREF, systemLang())
      if (next === LANG_NOW) {
        applyLang(next)
        return next
      }
      LANG_NOW = next
      applyLang(next)
      var list = LANG_WATCHERS.slice()
      for (var i = 0; i < list.length; i += 1) {
        try { list[i](next) } catch (e) { /* 一个订阅方炸了不该拖累别的 */ }
      }
      return next
    }

    /**
     * 「语言可能变了」—— 只通知，不算、不写。
     *
     * 谁订阅：Panel（换语言要重画）。DSH 那边切语言时 apply() 里调它。
     */
    function notifyLang() {
      var list = LANG_WATCHERS.slice()
      for (var i = 0; i < list.length; i += 1) {
        try { list[i]() } catch (e) { /* 一个订阅方炸了不该拖累别的 */ }
      }
    }

    function watchLang(fn) {
      LANG_WATCHERS.push(fn)
      return function () {
        var k = LANG_WATCHERS.indexOf(fn)
        if (k >= 0) LANG_WATCHERS.splice(k, 1)
      }
    }
    var TYPES = [
      { v: 'url', label: T('网址'), glyph: '🌐' },
      { v: 'file', label: T('文件'), glyph: '📄' },
      { v: 'folder', label: T('文件夹'), glyph: '📁' },
      { v: 'app', label: T('应用'), glyph: '🚀' },
      { v: 'text', label: T('文本'), glyph: '✎' },
      { v: 'cmd', label: T('命令'), glyph: '⌘' },
    ]
    var TYPE_MAP = {}
    TYPES.forEach(function (t) { TYPE_MAP[t.v] = t })

    // 「没归到任何分组」的条目在存档里是 nodeId: null。
    // 筛选时不能拿 null 当对象键（会被转成字符串 'null'，还容易和数组下标混），
    // 统一用这个字符串占位。
    var ROOTKEY = '__root__'

    /**
     * 存档里的 lastNode → 左栏的 selNode 三态。
     *
     * 存档里存的是字符串（JSON 里键不能是 null），界面上要还原成
     * null 表示「未分组」，否则 nodeId === null 的那些条目筛不出来。
     */
    function lastNodeToSel(v) {
      if (v === ROOTKEY) return null
      if (typeof v === 'string' && v && v !== '*') return v
      return '*'
    }

    /** selNode 三态 → 要写进存档的字符串 */
    function selToLastNode(sel) {
      if (sel === null) return ROOTKEY
      return sel === '*' ? '*' : String(sel)
    }

    function glyphOf(t) { return (TYPE_MAP[t] || {}).glyph || '•' }
    function labelOf(t) { return (TYPE_MAP[t] || {}).label || t }

    // 分组名，给「这条已经在哪里」这种提示用。
    // 编辑器只拿得到 props.state，所以从那份 state 里现查 —— 不额外存一份
    // 名字快照，省得分组改名之后提示还显示旧名。
    function nodeNameOf(state, nodeId) {
      if (nodeId === null || nodeId === undefined || nodeId === 'ROOT') return T('最外层')
      var nodes = (state && state.nodes) || []
      for (var i = 0; i < nodes.length; i += 1) {
        if (nodes[i].id === nodeId) return nodes[i].name
      }
      // 目标是「已经删掉的分组」：分组删掉时条目会被挪走，正常走不到这里，
      // 但手改过的 json 可能留下悬空 nodeId，如实说一句比显示空白好。
      return T('（已删除的分组）')
    }

    /* ---------------- HTTP ---------------- */

    /**
     * 给请求带上「请用哪种语言回答我」。
     *
     * 为什么要带：host 侧的报错（「分组不存在：xxx」「找不到程序 …」）
     * 是拼好之后发的，它没法回头改。而界面上的错误提示是原样显示的，
     * 于是英文界面里会冒出一句中文 —— 用户会以为那是别的地方坏了。
     * 带上之后 host 按这个翻，客户端一个字都不用动。
     *
     * 为什么不只用 accept-language：浏览器那个头是系统语言，跟用户在
     * 插件里手选的「中文」没有关系。用户选中文、系统英文时，错误提示
     * 应该跟界面一致（中文），而不是跟系统一致。
     */
    function withLang(url) {
      // 中文是宿主的缺省，不必带（带了 URL 会变，用户复制出来的接口链接也更长）。
      if (LANG_NOW === 'zh') return url
      var sep = url.indexOf('?') >= 0 ? '&' : '?'
      return url + sep + 'lang=' + LANG_NOW
    }

    function req(path, opt) {
      opt = opt || {}
      var init = { method: opt.method || 'GET', headers: { 'content-type': 'application/json' } }
      if (opt.body !== undefined) init.body = JSON.stringify(opt.body)
      // 资源库接口全是「当前状态」（树、设置、探活、候选清单）。
      // 没有 Cache-Control 也没有 ETag 时浏览器对 GET 有启发式缓存自由裁量权，
      // 表现是「改了设置再点一次没反应、刷新页面才生效」。服务端那边也带
      // no-store，但客户端显式声明才能挡住中间层与 BFCache 的差异。
      if (init.cache === undefined) init.cache = 'no-store'
      return fetch(withLang(API + path), init).then(function (r) {
        return r.text().then(function (text) {
          var json = null
          try { json = text ? JSON.parse(text) : null } catch (e) { json = null }
          if (!r.ok) {
            // 「没有这个接口」= 跑在 DSH 里的 host 还是旧版本，不是这次请求写错了。
            // 路由表在 DSH 启动时就固定了，客户端能热装载、host 不能 —— 这件事
            // 反复把用户和都坑了一遍（看到的是「改标签失败：没有这个接口：item/bulk」，
            // 像是按钮坏了）。所以在这一层就把话说清楚，别让人去翻代码。
            var stale = json && json.hint && r.status === 404
            var msg = stale
              ? T('这个功能要新版后端 —— 你自己完全退出 DSH（关窗口不算，旧进程还占着端口）再打开就好了')
              : ((json && json.error) || (T('请求失败 ') + r.status))
            var err = new Error(msg)
            err.status = r.status
            err.data = json
            err.staleHost = Boolean(stale)
            throw err
          }
          return json
        })
      })
    }

    // 不走 req() 的裸请求也必须带 no-store。
    // 这几处拿的是「候选清单 / 全量导出」，同样是当前状态；漏掉它们时
    // 浏览器会对 GET 走启发式缓存，表现为「刚装的程序在候选里看不到」。
    function rawFetch(path) {
      return fetch(withLang(API + path), { cache: 'no-store' })
    }

    /**
     * 带请求体的 rawFetch（拿原始 response，不解析 JSON）。
     *
     * 为什么不能复用 `req()`：它一律 `r.json()`。导出的 HTML 是整段文本，
     * 塞进 JSON 里让后端再转义一次纯属多此一举 —— 直接拿 text 就落盘。
     */
    function rawPost(path, body) {
      return fetch(withLang(API + path), {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify(body || {}),
      })
    }

    /* ---------------- 样式 ---------------- */

    var CSS = [
      '.rnv-root{display:flex;height:100%;min-height:0;font-size:13px;color:var(--dsw-alias-label-primary,#1a1a1a);background:var(--dsw-alias-bg-base,#fff)}',
      '.rnv-side{width:206px;flex:0 0 206px;border-right:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.08));display:flex;flex-direction:column;min-height:0}',
      '.rnv-side-head{padding:8px 10px 6px;font-weight:600;font-size:12px;color:var(--dsw-alias-label-secondary,#666);display:flex;align-items:center;justify-content:space-between}',
      '.rnv-tree{overflow:auto;padding:2px 4px 10px;flex:1;min-height:0}',
      '.rnv-node{display:flex;align-items:center;gap:4px;padding:3px 6px;border-radius:6px;cursor:pointer;user-select:none;white-space:nowrap}',
      '.rnv-node:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.04))}',
      '.rnv-node[data-active="1"]{background:var(--dsw-alias-interactive-bg-active,rgba(107,92,255,.12));color:var(--dsw-alias-brand-primary,#6b5cff);font-weight:600}',
      '.rnv-caret{width:12px;flex:0 0 12px;text-align:center;opacity:.55;font-size:10px;border-radius:3px}',
      '.rnv-caret[data-hit="1"]:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.08));opacity:1}',
      '.rnv-hint{font-size:10px;opacity:.55;padding:0 10px 4px;line-height:1.5}',
      '.rnv-side-search{display:flex;align-items:center;gap:4px;padding:0 8px 6px}',
      '.rnv-side-search .rnv-input{font-size:11px;padding:3px 7px;flex:1;min-width:0}',
      '.rnv-node[data-hit="1"] .rnv-node-name{color:var(--dsw-alias-brand-primary,#6b5cff);font-weight:600}',
      '.rnv-indent{flex:0 0 auto;align-self:stretch;background-image:repeating-linear-gradient(to right,transparent 0,transparent 13px,var(--dsw-alias-border-l2,rgba(0,0,0,.07)) 13px,var(--dsw-alias-border-l2,rgba(0,0,0,.07)) 14px)}',
      '.rnv-node[data-dropinto="1"]{background:var(--dsw-alias-interactive-bg-active,rgba(107,92,255,.16));box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary,#6b5cff)}',
      // 树底的「移回最外层」落点。平时只占一条窄缝（不碍事），
      // 有分组被拖动时才显形 —— 它只在拖动那一刻有用。
      '.rnv-rootdrop{height:8px;margin:2px 6px 6px;border-radius:4px;transition:height .12s,background .12s;}',
      '.rnv-rootdrop[data-on="1"]{height:30px;line-height:30px;text-align:center;font-size:11px;background:var(--dsw-alias-interactive-bg-active,rgba(107,92,255,.16));box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary,#6b5cff);color:var(--dsw-alias-brand-primary,#6b5cff)}',
      '.rnv-node-name{overflow:hidden;text-overflow:ellipsis;flex:1}',
      '.rnv-node-del{opacity:0;font-size:11px;padding:0 3px;border:0;background:none;cursor:pointer;color:inherit}',
      '.rnv-node:hover .rnv-node-del{opacity:.5}',
      '.rnv-node-del:hover{opacity:1;color:#e5484d}',
      '.rnv-main{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0}',
      '.rnv-bar{display:flex;align-items:center;gap:6px;padding:7px 10px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.08));flex-wrap:wrap}',
      '.rnv-input{flex:1;min-width:100px;padding:5px 9px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:7px;background:transparent;color:inherit;font-size:13px;outline:none}',
      '.rnv-input:focus{border-color:var(--dsw-alias-brand-primary,#6b5cff)}',
      '.rnv-btn{padding:5px 10px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:7px;background:transparent;color:inherit;cursor:pointer;font-size:12px;white-space:nowrap}',
      '.rnv-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.04))}',
      '.rnv-btn[data-primary="1"]{background:var(--dsw-alias-brand-primary,#6b5cff);border-color:transparent;color:#fff}',
      '.rnv-chip{padding:2px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));cursor:pointer;font-size:11px;background:transparent;color:inherit}',
      // 两排工具按钮：上排「用哪个程序打开它」、下排「这条资源本身是什么」。
      // 分排 + 各带一行小标题，是因为之前混成一排时「挑打开程序」落在下排，
      // 读起来就是「挑一个程序当资源」，而它实际只改打开方式。
      '.rnv-row-tools{display:flex;align-items:center;gap:4px;flex-wrap:wrap;padding:6px 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1))}',
      '.rnv-row-tools-h{flex:0 0 100%;font-size:10px;font-weight:600;opacity:.6;letter-spacing:.4px;margin-bottom:2px}',
      '.rnv-applist{display:flex;flex-wrap:wrap;gap:4px;max-height:170px;overflow:auto;padding:6px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:6px}',
      '.rnv-applist-h{width:100%;font-size:10px;opacity:.6;margin-bottom:2px}',
      '.rnv-chip[data-on="1"]{background:var(--dsw-alias-brand-primary,#6b5cff);border-color:transparent;color:#fff}',
      '.rnv-tags{display:flex;gap:4px;flex-wrap:wrap;padding:5px 10px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.08))}',
      '.rnv-filters{padding:5px 10px 6px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.08));display:flex;flex-direction:column;gap:4px}',
      '.rnv-filter-row{display:flex;align-items:center;gap:4px;flex-wrap:wrap}',
      '.rnv-filter-h{font-size:10px;color:var(--dsw-alias-label-tertiary,#999);width:26px;flex:0 0 26px;letter-spacing:.5px}',
      '.rnv-chip[data-kind="tag"]{border-style:dashed}',
      '.rnv-clear{border:0;background:none;color:var(--dsw-alias-brand-primary,#6b5cff);cursor:pointer;font-size:11px;padding:0 2px}',
      '.rnv-body{flex:1;overflow:auto;padding:10px;min-height:0}',
      '.rnv-board{display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:8px}',
      '.rnv-card{border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:9px;padding:8px 9px;cursor:pointer;position:relative;display:flex;flex-direction:column;gap:3px;min-height:62px;background:var(--dsw-alias-bg-base,#fff)}',
      '.rnv-card:hover{border-color:var(--dsw-alias-brand-primary,#6b5cff)}',
      '.rnv-card[data-pinned="1"]{box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary,#6b5cff)}',
      '.rnv-card[data-missing="1"]{opacity:.55}',
      '.rnv-card-top{display:flex;align-items:center;gap:5px}',
      '.rnv-card-title{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}',
      '.rnv-card-target{font-size:11px;color:var(--dsw-alias-label-tertiary,#999);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      // 富文本正文：换行保留、图片单独成块。
      // .rnv-card-target 那条 nowrap 是「只显示一行」的元凶，文本类型不再用它。
      '.rnv-rt{font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-secondary,#555)}',
      '.rnv-rt-line{min-height:1.5em}',
      '.rnv-rt-compact{max-height:76px;overflow:hidden;font-size:11px;line-height:1.45;color:var(--dsw-alias-label-tertiary,#888)}',
      '.rnv-rt-img{display:block;max-width:100%;max-height:160px;border-radius:6px;margin:3px 0;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.08));object-fit:contain;background:rgba(0,0,0,.02)}',
      '.rnv-rt-img[data-broken="1"]{min-width:54px;min-height:34px;border-style:dashed}',
      '.rnv-rt-more{font-size:10px;opacity:.55;padding:1px 0}',
      // 大图查看器
      '.rnv-viewer-img{display:block;max-width:100%;max-height:66vh;margin:0 auto;border-radius:8px;cursor:zoom-out}',
      // 图能点开看大图：光标给出手感，别让人觉得点不动
      '.rnv-zimg{display:block}',
      '.rnv-zimg>img[data-zoomable="1"]{cursor:zoom-in}',
      // 放大层：fixed 才盖得住面板、菜单（菜单 z-index 60）、提示条（80）
      '.rnv-zoom{position:fixed;inset:0;z-index:200;background:rgba(0,0,0,.86);display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;padding:18px;cursor:zoom-out}',
      '.rnv-zoom-pic{max-width:96vw;max-height:88vh;object-fit:contain;border-radius:6px;background:#fff;box-shadow:0 18px 60px rgba(0,0,0,.5)}',
      '.rnv-zoom-tip{color:rgba(255,255,255,.7);font-size:12px}',
      '.rnv-viewer-body{max-height:70vh;overflow:auto}',
      // 富文本编辑区
      '.rnv-rich{display:flex;flex-direction:column;gap:6px}',
      '.rnv-rich-tools{display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
      '.rnv-rich-hint{font-size:11px;color:var(--dsw-alias-label-tertiary,#999)}',
      '.rnv-rich-ta{width:100%;min-height:128px;max-height:44vh;resize:vertical;padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));background:var(--dsw-alias-bg-base,#fff);color:inherit;font:inherit;line-height:1.55;box-sizing:border-box}',
      '.rnv-rich-ta:focus{outline:none;border-color:var(--dsw-alias-accent,#3b82f6)}',
      // 拖图进来时给个明确的落点提示：不提示的话用户不知道「拖到这儿算数」
      '.rnv-rich-ta[data-drag="1"]{border-color:var(--dsw-alias-accent,#3b82f6);background:rgba(59,130,246,.05)}',
      // 富文本框：**一个框**里既有字也有图，就像微信/钉钉那个输入框。
      //
      // 做法上仍然是分块的（文字块是 textarea、图片块是 img），但视觉上只认
      // 外层这一个边框 —— 每个块自己都不画边框、不留间距，字和图在同一条
      // 文档流里往下排。之前每块各带边框，粘一张图就像「下面又加了一格」。
      '.rnv-rblocks{display:block;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:8px;padding:8px 10px;background:var(--dsw-alias-bg-base,#fff);max-height:44vh;overflow:auto;line-height:1.55}',
      '.rnv-rblocks:focus-within{border-color:var(--dsw-alias-accent,#3b82f6)}',
      // 拖图进来给整框一个落点提示（落点就是这一框，不是某个 textarea）
      '.rnv-rblocks[data-drag="1"]{border-color:var(--dsw-alias-accent,#3b82f6);background:rgba(59,130,246,.05)}',
      '.rnv-rblk-ta{display:block;width:100%;border:none;background:transparent;padding:0;margin:0;resize:none;overflow:hidden;font:inherit;line-height:1.55;color:inherit;min-height:0}',
      '.rnv-rblk-ta:focus{outline:none}',
      '.rnv-rblk-img{position:relative;margin:6px 0;padding:0}',
      '.rnv-rblk-pic{display:block;max-width:100%;max-height:220px;border-radius:6px;object-fit:contain}',
      '.rnv-rblk-pic[data-broken="1"]{min-width:80px;min-height:48px;border:1px dashed var(--dsw-alias-border-l2,rgba(0,0,0,.2))}',
      // 说明 + 去掉：平时藏起来（一张图配一条说明栏，正文框就又被撑成一格一格了），
      // 鼠标移上去或键盘走进去才出现。
      '.rnv-rblk-bar{display:flex;align-items:center;gap:6px;margin-top:4px;opacity:0;transition:opacity .12s}',
      '.rnv-rblk-img:hover .rnv-rblk-bar,.rnv-rblk-img:focus-within .rnv-rblk-bar{opacity:1}',
      '.rnv-rblk-cap{flex:1;min-width:0;font-size:11px;padding:2px 6px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));background:var(--dsw-alias-bg-base,#fff);color:inherit}',
      '.rnv-rblk-cap:focus{outline:none;border-color:var(--dsw-alias-accent,#3b82f6)}',
      '.rnv-rich-err{font-size:11px;color:#e5484d}',
      '.rnv-emopanel{display:flex;flex-wrap:wrap;gap:3px;padding:6px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));max-height:132px;overflow:auto}',
      // 列表行里的文本正文：两行、超了省略。
      '.rnv-row-text{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-wrap;line-height:1.4;max-height:2.8em}',
      '.rnv-tagpick{display:flex;flex-wrap:wrap;gap:3px;align-items:center;margin-top:4px}',
      '.rnv-tagpick-h{font-size:10px;opacity:.55}',
      '.rnv-card-tags{display:flex;gap:3px;flex-wrap:wrap;margin-top:auto}',
      '.rnv-card-tag{font-size:10px;padding:0 5px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));color:var(--dsw-alias-label-secondary,#666)}',
      '.rnv-list{display:flex;flex-direction:column;gap:2px}',
      // ---- 右栏按子分组分段 ----
      // 选中一个父分组时，明细按「它到底在哪个分组」切段，段首一行小标题。
      // 段与段之间留一条细线：不画边框，否则每段都像个框，比原来的平铺更乱。
      '.rnv-flow{display:flex;flex-direction:column;gap:2px}',
      '.rnv-flowsec{display:flex;flex-direction:column;gap:8px;padding:2px 0 6px}',
      '.rnv-flowsec+.rnv-flowsec{padding-top:8px;border-top:1px dashed var(--dsw-alias-border-l2,rgba(0,0,0,.06))}',
      // 段首标题：图标位对齐卡片左边，字号比卡片标题小一档 ——
      // 它是「路牌」不是内容，做成和卡片标题一样大就会被当成一条资源。
      '.rnv-flowhead{display:flex;align-items:center;gap:6px;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary,#666);padding:2px 8px 2px 8px;opacity:.85}',
      // 「本层」那一段用主色：它是你点进来的那个文件夹自己的东西，
      // 和子分组里的不是一回事，得看得出来。
      '.rnv-flowhead[data-own="1"]{color:var(--dsw-alias-brand-primary,#6b5cff);opacity:1}',
      '.rnv-flowhead-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rnv-flowhead-tag{font-size:10px;font-weight:400;padding:0 4px;border-radius:3px;border:1px solid currentColor;opacity:.8;flex:0 0 auto}',
      '.rnv-flowhead-count{font-weight:400;opacity:.55;flex:0 0 auto}',
      '.rnv-row{display:flex;align-items:center;gap:8px;padding:5px 7px;border-radius:6px;cursor:pointer}',
      '.rnv-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.04))}',
      '.rnv-row-title{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rnv-row-target{flex:1;color:var(--dsw-alias-label-tertiary,#999);font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rnv-empty{padding:26px 10px;text-align:center;color:var(--dsw-alias-label-tertiary,#999);line-height:1.9}',
      '.rnv-mask{position:absolute;inset:0;background:rgba(0,0,0,.28);display:flex;align-items:center;justify-content:center;z-index:50}',
      // 默认是窄的（设置、确认这类，一行一个选项刚好）；导入导出这些要摊开
      // 分组树 + 冲突卡 + 待建分组清单，430px 一屏只能看见三四行 —— 那就是
      // 用户说的「展示框非常短，根本看不到内容」。所以给一个 wide 变体。
      '.rnv-dialog{background:var(--dsw-alias-bg-base,#fff);border-radius:11px;padding:13px;width:min(430px,92%);max-height:88%;overflow:auto;box-shadow:0 12px 38px rgba(0,0,0,.24);display:flex;flex-direction:column;gap:8px}',
      '.rnv-dialog-wide{width:min(720px,94%)}',
      // 直接子项一律不压缩。.rnv-dialog 是 flex 列 + max-height:88%，flex 子项默认
      // flex-shrink:1 —— 内容一多，带 max-height+overflow:auto 的那几个清单会被压成
      // 几像素高的细条，**它自己的滚动条也就跟着没了**（用户看到的「有内容、没滚动条、
      // 看不到」）。我们自己那几条说明文字（.rnv-hintline 之类）没有 overflow，
      // 被压扁就是直接截断。改成谁都不许缩：对话框自己滚（它本来就有 overflow:auto），
      // 里面的清单照样保有自己的 max-height 和自己的滚动条。
      '.rnv-dialog>*{flex:0 0 auto}',
      '.rnv-dialog h4{margin:0 0 2px;font-size:13px}',
      '.rnv-field{display:flex;flex-direction:column;gap:3px}',
      '.rnv-field label{font-size:11px;color:var(--dsw-alias-label-secondary,#666)}',
      '.rnv-field input,.rnv-field textarea,.rnv-field select{padding:5px 8px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:6px;background:transparent;color:inherit;font-size:13px;font-family:inherit;outline:none}',
      '.rnv-field textarea{min-height:52px;resize:vertical}',
      '.rnv-dialog-foot{display:flex;justify-content:flex-end;gap:6px;margin-top:2px}',
      '.rnv-menu{position:fixed;z-index:60;background:var(--dsw-alias-bg-base,#fff);border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:8px;box-shadow:0 8px 22px rgba(0,0,0,.16);padding:4px;min-width:172px;max-height:290px;overflow:auto}',
      // 分组标题 + 长条目的菜单要更宽：条目标题带省略号看不全的话，
      // 用户点之前根本不知道这行是不是他要的那个。
      '.rnv-menu-wide{min-width:246px;max-width:min(340px,86vw)}',
      '.rnv-menu button{display:block;width:100%;text-align:left;padding:5px 8px;border:0;background:none;color:inherit;cursor:pointer;border-radius:5px;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rnv-menu button:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05))}',
      '.rnv-menu button[data-danger="1"]{color:#e5484d}',
      '.rnv-menu hr{border:0;border-top:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.08));margin:3px 0}',
      '.rnv-menu-h{font-size:10px;padding:2px 8px;opacity:.6;font-weight:600;letter-spacing:.5px}',
      '.rnv-menu-on{color:var(--dsw-alias-brand-primary,#6b5cff);font-weight:600}',
      '.rnv-menu-empty{font-size:11px;padding:4px 8px;opacity:.55}',
      '.rnv-menu-cands{max-height:240px;overflow:auto}',
      '.rnv-menu .rnv-sub{padding-left:16px;font-size:11px}',
      '.rnv-node-count{font-size:10px;opacity:.45;flex:0 0 auto;padding-left:2px}',
      // 图标选择器
      '.rnv-iconpick{display:flex;flex-direction:column;gap:4px}',
      '.rnv-icon-input{width:52px;text-align:center;font-size:14px;padding:3px 4px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.14));border-radius:5px;background:var(--dsw-alias-bg-base,#fff);color:inherit}',
      '.rnv-iconpanel{border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:6px;padding:6px;display:flex;flex-direction:column;gap:4px;max-height:150px;overflow:auto}',
      '.rnv-iconpanel-h{font-size:10px;opacity:.55}',
      '.rnv-iconrow{display:flex;flex-wrap:wrap;gap:2px}',
      '.rnv-iconbtn{width:24px;height:24px;line-height:1;font-size:14px;padding:0;border:1px solid transparent;border-radius:4px;background:none;cursor:pointer;color:inherit}',
      '.rnv-iconbtn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06))}',
      '.rnv-iconbtn[data-on="1"]{border-color:var(--dsw-alias-brand-primary,#6b5cff);background:var(--dsw-alias-interactive-bg-active,rgba(107,92,255,.12))}',
      '.rnv-node-more{opacity:0;border:0;background:none;color:inherit;cursor:pointer;font-size:12px;padding:0 3px;line-height:1}',
      '.rnv-node:hover .rnv-node-more{opacity:.5}',
      '.rnv-node-more:hover{opacity:1}',
      '.rnv-confirm{background:var(--dsw-alias-bg-base,#fff);border-radius:11px;padding:15px;width:min(360px,90%);box-shadow:0 12px 38px rgba(0,0,0,.24);display:flex;flex-direction:column;gap:9px}',
      '.rnv-confirm h4{margin:0;font-size:13px}',
      '.rnv-confirm p{margin:0;font-size:12px;line-height:1.7;color:var(--dsw-alias-label-secondary,#666)}',
      '.rnv-confirm-foot{display:flex;justify-content:flex-end;gap:6px;margin-top:2px}',
      '.rnv-btn[data-danger="1"]{background:#e5484d;border-color:transparent;color:#fff}',
      // 撞车提示：一块浅黄底的小卡片，比一行红字更显眼但不至于像报错
      '.rnv-dup{display:flex;flex-direction:column;gap:5px;padding:7px 9px;border:1px solid rgba(214,158,46,.45);border-radius:7px;background:rgba(214,158,46,.1)}',
      '.rnv-dup-h{font-size:11px;font-weight:600}',
      '.rnv-dup-body{font-size:11px;line-height:1.5;word-break:break-all;opacity:.85}',
      '.rnv-dup-actions{display:flex;gap:6px;flex-wrap:wrap}',
      // 只读的「放进哪个分组」：一眼看到，但不给点（换组走拖拽）
      '.rnv-groupnow{display:flex;align-items:center;gap:8px;padding:5px 9px;border:1px dashed var(--dsw-alias-border-l2,rgba(0,0,0,.16));border-radius:6px;font-size:12px}',
      '.rnv-groupsel{flex:1;min-width:0;padding:3px 4px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.14));border-radius:5px;background:var(--dsw-alias-bg-base,#fff);color:inherit;font-size:12px}',
      '.rnv-groupnow-hint{font-size:10px;opacity:.55;white-space:nowrap}',
      // 命令类型的多行输入框：等宽字体（缩进/对齐有意义），竖向可拉，
      // 不给富文本那套 —— 命令是纯文本，`\n` 必须原样留住。
      '.rnv-cmdtext{width:100%;box-sizing:border-box;resize:vertical;min-height:76px;padding:6px 8px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.16));border-radius:6px;background:var(--dsw-alias-bg-base,#fff);color:inherit;font-size:12px;line-height:1.55;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Courier New",monospace;white-space:pre;overflow-wrap:normal;overflow-x:auto}',
      '.rnv-cmdhint{font-size:10px;opacity:.6;margin-top:-4px}',
      // ---- 数据搬迁：挑着导出 / 逐条决策导入 ----
      // 分组树（导出多选、导入单选都用它）
      '.rnv-grouptree{max-height:290px;overflow:auto;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:6px;padding:4px 6px;display:flex;flex-direction:column;gap:1px}',
      '.rnv-gtrow{display:flex;align-items:center;gap:6px;padding:2px 3px;border-radius:4px;font-size:12px;cursor:pointer}',
      '.rnv-gtrow:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05))}',
      '.rnv-gtrow[data-on="1"]{background:var(--dsw-alias-interactive-bg-active,rgba(107,92,255,.12))}',
      '.rnv-gtbox{width:13px;height:13px;flex:0 0 auto;margin:0;cursor:pointer}',
      '.rnv-gtname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rnv-gtcount{font-size:10px;opacity:.5;flex:0 0 auto}',
      '.rnv-gtrootrow{border-bottom:1px dashed var(--dsw-alias-border-l2,rgba(0,0,0,.12));padding-bottom:4px;margin-bottom:2px;font-weight:600}',
      '.rnv-gtempty{font-size:11px;opacity:.55;padding:6px 4px}',
      // 导入向导
      '.rnv-imp-sum{font-size:12px;line-height:1.7;opacity:.85}',
      '.rnv-imp-sum b{font-weight:600}',
      '.rnv-imp-opts{display:flex;flex-wrap:wrap;gap:10px;align-items:center;font-size:12px}',
      '.rnv-imp-check{display:inline-flex;align-items:center;gap:5px;cursor:pointer}',
      '.rnv-imp-chead{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;font-weight:600;opacity:.8}',
      '.rnv-imp-bulk{display:flex;gap:5px;flex-wrap:wrap}',
      '.rnv-imp-conflicts{max-height:340px;overflow:auto;display:flex;flex-direction:column;gap:5px;padding-right:2px}',
      '.rnv-impc{display:flex;flex-direction:column;gap:4px;padding:6px 8px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:6px}',
      '.rnv-impc[data-how="overwrite"]{border-color:rgba(229,72,77,.5);background:rgba(229,72,77,.06)}',
      '.rnv-impc[data-how="rename"]{border-color:rgba(46,160,67,.5);background:rgba(46,160,67,.06)}',
      '.rnv-impc-t{font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rnv-impc-w{font-size:11px;opacity:.7;line-height:1.5;word-break:break-all}',
      '.rnv-impc-act{display:flex;gap:4px;flex-wrap:wrap}',
      '.rnv-cbtn{padding:2px 7px;font-size:11px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.16));border-radius:4px;background:none;color:inherit;cursor:pointer}',
      '.rnv-cbtn:hover{border-color:var(--dsw-alias-brand-primary,#6b5cff)}',
      '.rnv-cbtn[data-on="1"]{border-color:var(--dsw-alias-brand-primary,#6b5cff);background:var(--dsw-alias-interactive-bg-active,rgba(107,92,255,.12));font-weight:600}',
      '.rnv-imp-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:11px;opacity:.75}',
      '.rnv-impshow{font-size:12px;line-height:1.6;max-height:240px;overflow:auto;padding:6px 8px;border-radius:6px;background:var(--dsw-alias-bg-l1,rgba(0,0,0,.035));word-break:break-all}',
      '.rnv-impok{display:inline-flex;align-items:center;gap:4px}',
      // 「会新增这些」那一段：不是纯清单，而是可以勾掉不要的，所以要有自己的滚动区。
      '.rnv-imp-clean{margin-top:4px}',
      '.rnv-imp-clearlist{max-height:220px;overflow:auto;display:flex;flex-direction:column;gap:2px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:6px;padding:4px 6px}',
      '.rnv-impc-clean[data-on="0"]{opacity:.45}',
      '.rnv-impc-clean[data-on="0"] .rnv-exprow-t{text-decoration:line-through}',
      // 导出对话框
      '.rnv-expsect{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;font-weight:600;opacity:.8;margin-top:2px}',
      '.rnv-explist{max-height:240px;overflow:auto;display:flex;flex-direction:column;gap:2px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:6px;padding:4px 6px}',
      '.rnv-exprow{display:flex;align-items:center;gap:6px;padding:2px 3px;border-radius:4px;font-size:12px}',
      // 列表顶部那条工具：搜索框 + 全选/全不选。sticky 是因为列表本身要滚，
      // 滚到中间时「全选」还在手边才有用。
      '.rnv-explist-tools{position:sticky;top:0;z-index:1;display:flex;align-items:center;gap:4px;padding:2px 0 4px;background:var(--dsw-alias-bg-1,#fff)}',
      '.rnv-expsearch{flex:1;min-width:0;font-size:12px;padding:3px 6px}',
      '.rnv-exprow:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05))}',
      '.rnv-exprow-t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rnv-exprow-g{font-size:10px;opacity:.5;flex:0 0 auto}',
      '.rnv-expfoot{display:flex;align-items:center;justify-content:space-between;gap:10px}',
      '.rnv-expcount{font-size:11px;opacity:.75}',
      '.rnv-hintline{font-size:11px;opacity:.65;line-height:1.6;margin:2px 0}',
      // 查重复对话框
      '.rnv-dup-sum{font-size:12px;line-height:1.6;margin:2px 0 6px}',
      '.rnv-dup-list{max-height:420px;overflow:auto;display:flex;flex-direction:column;gap:10px}',
      '.rnv-dupgroup{border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:8px;padding:6px 8px;display:flex;flex-direction:column;gap:3px}',
      '.rnv-dupgroup-h{display:flex;align-items:center;gap:6px;font-size:11px;opacity:.8;padding-bottom:3px;border-bottom:1px dashed var(--dsw-alias-border-l2,rgba(0,0,0,.1))}',
      '.rnv-duptype{flex:0 0 auto}',
      '.rnv-duptarget{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,Consolas,monospace}',
      '.rnv-dupcnt{flex:0 0 auto;padding:0 5px;border-radius:999px;background:rgba(229,72,77,.12);color:#e5484d;font-size:10px}',
      '.rnv-dupitem{display:flex;align-items:center;gap:6px;padding:3px 4px;border-radius:5px;font-size:12px;cursor:pointer}',
      '.rnv-dupitem:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05))}',
      '.rnv-dupitem[data-on="1"]{background:rgba(229,72,77,.1)}',
      '.rnv-dupitem-t{flex:0 0 auto;max-width:40%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rnv-dupitem-w{flex:1;min-width:0;font-size:11px;opacity:.6;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      // 「建议留这份」只是个提示，不替用户勾选 —— 用中性色，不用红也不强调成主色
      '.rnv-dupkeep{flex:0 0 auto;font-size:10px;padding:0 5px;border-radius:4px;background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));opacity:.7}',
      '.rnv-imp-nodes{max-height:170px;overflow:auto;display:flex;flex-direction:column;gap:1px;padding:4px 6px;border:1px dashed var(--dsw-alias-border-l2,rgba(0,0,0,.14));border-radius:6px}',
      '.rnv-openwith{display:inline-block;margin-top:3px;font-size:10px;padding:0 5px;border-radius:4px;background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));opacity:.85;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rnv-toast{position:absolute;left:50%;bottom:14px;transform:translateX(-50%);background:rgba(0,0,0,.82);color:#fff;padding:6px 13px;border-radius:999px;font-size:12px;z-index:80;max-width:88%}',
      '.rnv-badge{font-size:10px;padding:0 4px;border-radius:4px;background:rgba(229,72,77,.14);color:#e5484d}',
      '.rnv-stat{padding:3px 10px;font-size:11px;color:var(--dsw-alias-label-tertiary,#999);border-bottom:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.06))}',
      // 拖拽反馈：拖动中的元素半透明，落点上画一条插入线。
      // 只用一条竖线而不是给整张卡片加边框——一排卡片时边框会互相挤，看不出「插到哪」。
      '[data-drag="1"]{opacity:.4}',
      '.rnv-card[data-dragover="1"],.rnv-row[data-dragover="1"]{box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary,#6b5cff)}',
      '.rnv-node[data-dragover="1"]{box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary,#6b5cff)}',
      // ---- 多选 ----
      // 多选模式下每张卡片/每行左边让出一个勾选框的位置，光标也从 pointer
      // 变成 default：左键在这一模式下不再是「打开」，手型光标会让用户误以为还是。
      '.rnv-selbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:4px 10px;font-size:11px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.06));background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.03))}',
      '.rnv-selcount{font-weight:600;flex:0 0 auto}',
      '.rnv-selhint{opacity:.55;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      // 批量工具条里的删除按钮：白底 + 红字 + 红边，**不能**沿用菜单里那条实心红。
      // 菜单里（:192）`.rnv-btn[data-danger="1"]` 是 background:#e5484d + color:#fff，
      // 直接在工具条里复用会变成"只剩颜色重置"——背景还是红的、字也变红了，
      // 结果是红底红字，整块按钮上的文字彻底看不见。真机截图才发现的。
      // 用后代选择器限定在 .rnv-selbar 里，菜单那条原样不动。
      '.rnv-selbar .rnv-btn[data-danger="1"]{background:transparent;border-color:rgba(229,72,77,.45);color:#e5484d}',
      '.rnv-selbar .rnv-btn[data-danger="1"]:hover:not(:disabled){background:rgba(229,72,77,.08)}',
      '.rnv-selbar .rnv-btn[data-danger="1"]:disabled{opacity:.45}',
      '.rnv-card[data-selmode="1"],.rnv-row[data-selmode="1"]{cursor:default}',
      // 勾选框用 ::before 画，不新增 DOM 节点 —— 卡片里已经很挤了。
      '.rnv-card[data-selmode="1"]::before,.rnv-row[data-selmode="1"]::before{content:"☐";position:absolute;left:5px;top:6px;font-size:12px;line-height:1;opacity:.45}',
      '.rnv-row[data-selmode="1"]::before{top:50%;left:8px;transform:translateY(-50%)}',
      // .rnv-row 本身没有 position，::before 的 absolute 会跑到整个面板上去
      '.rnv-row[data-selmode="1"]{position:relative}',
      '.rnv-card[data-sel="1"]::before,.rnv-row[data-sel="1"]::before{content:"☑";opacity:1;color:var(--dsw-alias-brand-primary,#6b5cff)}',
      '.rnv-card[data-sel="1"]{border-color:var(--dsw-alias-brand-primary,#6b5cff);background:color-mix(in srgb,var(--dsw-alias-brand-primary,#6b5cff) 7%,transparent)}',
      '.rnv-row[data-sel="1"]{background:color-mix(in srgb,var(--dsw-alias-brand-primary,#6b5cff) 10%,transparent)}',
      '.rnv-card[data-selmode="1"],.rnv-row[data-selmode="1"]{padding-left:22px}',
      // 设置对话框里那三条：整行可点，选中那条描边高亮。
      // 不用 <input type=radio> —— 原生单选圆点只有 13px，而这里每条都带一行
      // 说明文字，用户真正想点的是那整块，不是那个小圆点。
      '.rnv-set-h{font-size:12px;font-weight:600;margin:2px 0 2px}',
      '.rnv-set-note{font-size:11px;line-height:1.7;opacity:.62;margin-bottom:8px}',
      '.rnv-set-list{display:flex;flex-direction:column;gap:6px;max-height:46vh;overflow:auto}',
      '.rnv-set-row{padding:8px 10px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:8px;cursor:pointer}',
      '.rnv-set-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.03))}',
      '.rnv-set-row[data-on="1"]{border-color:var(--dsw-alias-brand-primary,#6b5cff);background:color-mix(in srgb,var(--dsw-alias-brand-primary,#6b5cff) 7%,transparent)}',
      '.rnv-set-row:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#6b5cff);outline-offset:1px}',
      '.rnv-set-t{font-size:12px;font-weight:600}',
      '.rnv-set-d{font-size:11px;line-height:1.65;opacity:.68;margin-top:3px}',
      // 宿主不认这一档时要把话说重一点，否则红字和灰字一样容易滑过去
      '.rnv-set-save[data-stale="1"]{color:var(--dsw-alias-state-error-primary,#d4380d);font-weight:600}',
    ].join('\n')

    function useStyles() {
      useEffect(function () {
        var id = 'rnv-style'
        if (document.getElementById(id)) return
        var el = document.createElement('style')
        el.id = id
        el.textContent = CSS
        document.head.appendChild(el)
      }, [])
    }

    /* ---------------- 小部件 ---------------- */

    function Toast(props) {
      if (!props.text) return null
      return h('div', { className: 'rnv-toast' }, props.text)
    }

    // 「导入/导出」下拉。全都跟「我的数据在谁手上」有关，收在一个按钮里，
    // 免得顶栏被四五个按钮挤满。
    //
    // 「导出成 JSON」和「挑着导出」是两件事，必须分开摆：
    //   前者是应急备份（整份、无选项、点了就下载），后者是「从大库里挑几条搬到另一个库」。
    //   混成一个带选项的对话框，应急的时候反而要多点几下。
    //
    // 按钮叫「导入/导出」而不是「备份」：备份只是其中一半，另一半（书签、挑着导、
    // 用备份替换）在这个名字下都不用猜。分三组摆，箭头方向统一成「进 / 出」。
    function DataMenu(props) {
      var openSt = useState(false)
      var open = openSt[0]
      var setOpen = openSt[1]
      return h(
        'div',
        { style: { position: 'relative' } },
        h('button', { className: 'rnv-btn', title: T('把东西导出去、从外面导进来'), onClick: function () { setOpen(!open) } }, T('⇅ 导入/导出')),
        open
          ? h(
              'div',
              {
                className: 'rnv-menu rnv-menu-wide',
                style: { left: 'auto', right: 0, top: 'calc(100% + 4px)', position: 'absolute' },
                onMouseDown: function (e) { e.stopPropagation() },
              },
              h('div', { className: 'rnv-menu-h' }, T('导出')),
              h('button', { onClick: function () { setOpen(false); props.onExport() } }, T('⬇ 导出成 JSON 文件（全量备份）')),
              h('button', { onClick: function () { setOpen(false); props.onExportPick() } }, T('🎯 挑着导出…（只导一部分）')),
              h('button', { onClick: function () { setOpen(false); props.onExportHtml() } }, T('🌐 导出成浏览器书签（HTML）')),
              h('hr'),
              h('div', { className: 'rnv-menu-h' }, T('导入')),
              h('button', { onClick: function () { setOpen(false); props.onBookmarksRead() } }, T('🔖 从浏览器直接读书签…（不用先导出）')),
              h('button', { onClick: function () { setOpen(false); props.onBookmarks() } }, T('📄 导入书签文件（HTML）…')),
              h('button', { onClick: function () { setOpen(false); props.onImport() } }, T('⬆ 导入 JSON 备份…（逐条决定冲突）')),
              h('hr'),
              h('div', { className: 'rnv-menu-h' }, T('整理')),
              h('button', { onClick: function () { setOpen(false); props.onDuplicates() } }, T('🔍 查重复…（同一个东西进了好几份）')),
              h('hr'),
              h('button', { 'data-danger': '1', onClick: function () { setOpen(false); props.onReplace() } }, T('⇄ 用备份替换全部')),
            )
          : null,
        open ? h('div', { style: { position: 'fixed', inset: 0, zIndex: 54 }, onMouseDown: function () { setOpen(false) } }) : null,
      )
    }

    /* ---------------- 设置 ---------------- */

    // 「复制到别的软件」只有三档可调，而且三档没有一个是完美的 ——
    // 这是几家客户端自己的规矩打架，不是我们偷懒。所以必须把每档的
    // 真实表现写出来，让用户按自己当天主要在哪儿粘贴来选，
    // 而不是塞一个「复制模式：标准 / 兼容」这种谁看都猜不出区别的下拉。
    var CLIP_MODE_ITEMS = [
      {
        v: 'rich',
        label: T('文字 + 富文本'),
        hint: T('微信 / Word / 飞书 / 浏览器：文字和图一起贴进去。钉钉：只贴文字，图没了。'),
      },
      {
        v: 'both',
        label: T('文字 + 整段长图'),
        hint: T('钉钉会弹「保留文字 / 转为图片」，选后者 = 完整图文。微信只贴那张长图（内容完整，但是图片）。'),
      },
      {
        v: 'shot',
        label: T('只给整段长图'),
        hint: T('不弹选择框，钉钉 / 微信 / 任何收图的地方一次贴全。代价：文字变成图片，不能编辑和搜索。'),
      },
    ]

    // 语言三档。和剪贴板一样「点了立刻存」，不收表单。
    var LANG_ITEMS = [
      { v: 'auto', label: T('跟随 DSH'), hint: T('DSH 是中文就是中文；它切英文，这个面板也跟着切。') },
      { v: 'zh', label: T('中文'), hint: T('不管 DSH 用哪种语言，这个面板都是中文。') },
      { v: 'en', label: 'English', hint: T('面板里的按钮、提示、类型名都用英文；你自己起的分组名不会被翻。') },
    ]

    /**
     * 设置：剪贴板三档 + 语言三档。
     *
     * 两条都是「点了立刻存」，不是表单提交 —— 关掉对话框的时候，
     * 已经生效的东西不该还有一次确认的机会。
     */
    function SettingsDialog(props) {
      var st = props.state
      var cur = (st && st.settings && st.settings.clipMode) || 'rich'
      var pickSt = useState(cur)
      var pick = pickSt[0]
      var setPick = pickSt[1]
      var langCur = (st && st.settings && st.settings.lang) || 'auto'
      var langSt = useState(langCur)
      var lang = langSt[0]
      var setLangPick = langSt[1]
      var busySt = useState(false)
      var busy = busySt[0]
      var setBusy = busySt[1]
      // 刚打开时什么都没动过，脚底下写「已保存」是在说谎 —— 用户会以为上次
      // 那个勾就是刚存下的。所以只有真点过一档、宿主也确认收下了才说。
      var savedSt = useState('') // '' | 'saved' | 'stale'
      var saved = savedSt[0]
      var setSaved = savedSt[1]
      var scanSt = useState('')
      var scanMsg = scanSt[0]
      var setScanMsg = scanSt[1]

      // 点了就存，不做「保存」按钮：多一步确认反而要猜「我到底存了没有」。
      // 存完留着对话框，方便连着试另一档。
      function choose(v) {
        if (busy || v === pick) return
        var was = pick
        setPick(v)
        setBusy(true)
        setSaved('')
        props.onSave(v, function (ok) {
          setBusy(false)
          if (ok) {
            setSaved('saved')
          } else {
            // 宿主没认：把勾退回原位。否则界面上显示一个没生效的档，
            // 关掉再打开又是旧值 —— 看着像插件在抽风。
            setPick(was)
            setSaved('stale')
          }
        })
      }

      function chooseLang(v) {
        if (busy || v === lang) return
        var was = lang
        setLangPick(v)
        setBusy(true)
        setSaved('')
        props.onSaveLang(v, function (ok) {
          setBusy(false)
          if (ok) {
            setSaved('saved')
          } else {
            setLangPick(was)
            setSaved('stale')
          }
        })
      }

      function rows(list, onPick, model, kind) {
        return list.map(function (it) {
          var on = model === it.v
          return h('div', {
            key: it.v,
            'data-kind': kind,
            className: 'rnv-set-row',
            'data-on': on ? '1' : '0',
            role: 'radio',
            'aria-checked': on ? 'true' : 'false',
            tabIndex: 0,
            onClick: function () { onPick(it.v) },
            onKeyDown: function (e) {
              if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(it.v) }
            },
          },
            h('div', { className: 'rnv-set-t' }, (on ? '● ' : '○ ') + it.label),
            h('div', { className: 'rnv-set-d' }, it.hint),
          )
        })
      }

      return h(
        Dialog,
        { label: T('设置'), onCancel: props.onCancel, onSubmit: null },
        h('h3', { className: 'rnv-dialog-title' }, T('⚙ 设置')),

        h('div', { className: 'rnv-set-h' }, T('语言')),
        h('div', { className: 'rnv-set-note' },
          T('默认跟随 DSH。它在宿主设置里是哪种语言，这里就是哪种。')),
        h('div', { className: 'rnv-set-list', 'data-kind': 'lang' }, rows(LANG_ITEMS, chooseLang, lang, 'lang')),

        h('div', { className: 'rnv-set-gap' }),
        h('div', { className: 'rnv-set-h' }, T('复制带图的文本时，剪贴板里放什么')),
        h('div', { className: 'rnv-set-note' },
          T('钉钉会把富文本里的图剥掉，微信又会因为剪贴板里有图片而把文字全丢掉 —— ') +
          T('两边没法同时满足，只能选一档。选完点一下卡片就能试。')),
        h('div', { className: 'rnv-set-list', 'data-kind': 'clip' }, rows(CLIP_MODE_ITEMS, choose, pick, 'clip')),

        // 重新扫描：用户原话（m27882）「不是每次打开路径都扫描,是安装这个插件
        // 或者打开dsh,或者什么时候需要扫描一下」。前两者已经自动做（第一次
        // 枚举候选时扫一次，之后 60 秒内复用），「什么时候需要」就是这个按钮 ——
        // 刚装完 VS Code / Git Bash，不用重启 DSH。
        h('div', { className: 'rnv-set-gap' }),
        h('div', { className: 'rnv-set-h' }, T('已安装的程序')),
        h('div', { className: 'rnv-set-note' },
          T('候选里的程序是扫描「已安装应用」得来的，不会全盘搜。扫描结果会缓存一分钟；') +
          T('刚装了新软件，点一下这里就能让它出现，不用重启。')),
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          h('button', {
            className: 'rnv-btn',
            'data-testid': 'rescan-apps',
            onClick: function () {
              if (busy) return
              setBusy(true)
              setSaved('')
              req('rescan', { method: 'POST' })
                .then(function (j) {
                  setBusy(false)
                  setSaved('saved')
                  // 把扫到的条数说出来 —— 只说「已重新扫描」的话，用户没法判断
                  // 到底扫到了东西没有（比如新装的软件没注册 App Paths）。
                  var n = (j && j.count) || 0
                  setScanMsg(T('扫到 ') + n + T(' 个能打开目录的程序'))
                })
                .catch(function (e) {
                  setBusy(false)
                  setSaved('stale')
                  setScanMsg(e.message)
                })
            },
          }, T('重新扫描已安装的程序')),
          scanMsg ? h('span', { className: 'rnv-set-d' }, scanMsg) : null,
        ),

        h('div', { className: 'rnv-dialog-foot' },
          h('span', { className: 'rnv-expcount rnv-set-save', 'data-stale': saved === 'stale' ? '1' : '0' },
            busy ? T('保存中…')
              : saved === 'saved' ? T('已保存')
                : saved === 'stale' ? T('宿主还没认这一档：退出 DSH 再打开')
                  : ''),
          h('button', { className: 'rnv-btn', 'data-primary': '1', onClick: props.onCancel }, T('好了')),
        ),
      )
    }


    /* ---------------- 文件选择 / 下载 ---------------- */

    /**
     * 弹一个文件选择框，读出文本交给回调。
     *
     * 为什么不用 <input> 直接读：这里要能读 .html（书签）和 .json（备份），
     * 而且读失败要能给出人话（「这个文件不是有效 JSON」而不是一个 SyntaxError）。
     */
    function pickFile(accept, onText, onError) {
      var input = document.createElement('input')
      input.type = 'file'
      input.accept = accept
      input.onchange = function () {
        var file = input.files && input.files[0]
        if (!file) return
        var reader = new FileReader()
        reader.onload = function () {
          try {
            onText(String(reader.result || ''), file)
          } catch (e) {
            if (onError) onError(e)
          }
        }
        reader.onerror = function () { if (onError) onError(new Error(T('读不了这个文件'))) }
        reader.readAsText(file)
      }
      input.click()
    }

    /** 把一段文本落成本地文件。走 Blob + <a download>，不请求后端。 */
    function downloadText(filename, text) {      var blob = new Blob([text], { type: 'application/json' })
      var url = URL.createObjectURL(blob)
      var a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      // 立刻 revoke 偶尔会让下载拿不到内容，稍等一下再放
      setTimeout(function () { URL.revokeObjectURL(url) }, 2000)
    }

    /**
     * 选一个本地图片，读成 data:URL 交给调用方。
     *
     * 为什么必须走 data:URL 而不是把路径丢给后端读：
     * 从浏览器里拖进来的图（截图工具、聊天窗、别的网页）在磁盘上**没有路径**，
     * Chromium 只给一个 File 对象。要让「拖一张截图进文本」这件事成立，
     * 唯一通用的办法就是读字节。
     */
    function pickImage(onDataUrl, onError) {
      var input = document.createElement('input')
      input.type = 'file'
      input.accept = 'image/png,image/jpeg,image/gif,image/webp,image/bmp'
      input.onchange = function () {
        var file = input.files && input.files[0]
        if (!file) return
        var reader = new FileReader()
        reader.onload = function () {
          try {
            onDataUrl(String(reader.result || ''), file)
          } catch (e) {
            if (onError) onError(e)
          }
        }
        reader.onerror = function () { if (onError) onError(new Error(T('这张图读不了'))) }
        reader.readAsDataURL(file)
      }
      input.click()
    }

    /* ---------------- 富文本 ---------------- */

    // 图片在正文里的写法：`![说明](asset:abc123.png)`
    //
    // 为什么用自定义的 `asset:` 而不是普通相对路径：
    //   · 一眼能从正文里分出「哪些是本插件存的图、哪些是用户手写的 http 链接」，
    //     渲染时前者走 `resource-nav/asset/`，后者原样当外链；
    //   · 复制正文到别处时，`asset:` 不会变成一个看起来能打开、其实 404 的相对地址。
    var ASSET_RE = /!\[([^\]\n]*)\]\(asset:([a-f0-9]{16}\.(?:png|jpg|gif|webp|bmp))\)/gi
    var ASSET_BARE_RE = /(^|[\s(])asset:([a-f0-9]{16}\.(?:png|jpg|gif|webp|bmp))/gi

    function assetUrl(name) {
      // 相对前缀：集合里的资源改写器会把 `resource-nav/...` 补成完整的代理地址。
      // 写成 `/resource-nav/...` 在集合里会指向宿主的根，拿不到图。
      return API + 'asset/' + name
    }

    /**
     * 把一段正文切成「文字 / 图片」两类片段。
     *
     * 刻意**不写 Markdown 渲染器**：要支持的只是「多行文字 + 插图」，
     * 真上 Markdown 就得引一个包、还得防 XSS；而这插件的正文本来就是
     * 用户自己的随手记，渲染 **粗体/列表** 带来的价值远小于风险。
     * 换行保留，图片单独成块 —— 这就是用户说的「不要一行」。
     */
    function richParts(text) {
      var s = String(text || '')
      var out = []
      var last = 0
      var m
      ASSET_RE.lastIndex = 0
      while ((m = ASSET_RE.exec(s))) {
        if (m.index > last) out.push({ kind: 'text', text: s.slice(last, m.index) })
        out.push({ kind: 'img', alt: m[1], name: m[2] })
        last = m.index + m[0].length
      }
      if (last < s.length) out.push({ kind: 'text', text: s.slice(last) })
      // 手写的裸 `asset:xxx.png`（没包成图片语法）也认，否则用户看到一串乱码
      var out2 = []
      for (var i = 0; i < out.length; i += 1) {
        var seg = out[i]
        if (seg.kind !== 'text') { out2.push(seg); continue }
        var rest = seg.text
        var l2 = 0
        var m2
        ASSET_BARE_RE.lastIndex = 0
        while ((m2 = ASSET_BARE_RE.exec(rest))) {
          var at = m2.index + m2[1].length
          if (at > l2) out2.push({ kind: 'text', text: rest.slice(l2, at) })
          out2.push({ kind: 'img', alt: '', name: m2[2] })
          l2 = at + m2[0].length - m2[1].length
        }
        if (l2 < rest.length) out2.push({ kind: 'text', text: rest.slice(l2) })
      }
      return out2
    }

    /** 正文里引用了哪些图（导出时要跟着打包、清理时要跳过） */
    function namesInRich(text) {
      var out = []
      var seen = {}
      var parts = richParts(text)
      for (var i = 0; i < parts.length; i += 1) {
        var p = parts[i]
        if (p.kind === 'img' && !seen[p.name]) { seen[p.name] = 1; out.push(p.name) }
      }
      return out
    }

    /**
     * 富文本渲染。
     *
     * @param {object} o
     *   text     正文
     *   compact  紧凑模式（卡片预览）：只留前几张图 + 前几行，高度收着
     *   images   追加上限（compact 默认 1，完整模式不限）
     */
    function RichText(props) {
      var parts = richParts(props.text)
      var compact = Boolean(props.compact)
      var maxImages = compact ? 1 : 200
      var maxLines = compact ? 3 : 2000
      var usedImages = 0
      var linesLeft = maxLines
      var out = []
      var buf = ''

      function flushText() {
        if (!buf) return
        // 逐行产出，卡片上限定行数；完整模式不限
        var lines = buf.split('\n')
        for (var i = 0; i < lines.length && linesLeft > 0; i += 1) {
          out.push(h('div', { key: 'rl' + out.length, className: 'rnv-rt-line' }, lines[i] || '\u00a0'))
          linesLeft -= 1
        }
        buf = ''
      }

      for (var i = 0; i < parts.length; i += 1) {
        var p = parts[i]
        if (p.kind === 'text') { buf += p.text; continue }
        flushText()
        if (usedImages >= maxImages) {
          // 卡片上只放第一张：多张缩略图会把一张卡片撑到占满整块看板
          out.push(h('div', { key: 'rm' + out.length, className: 'rnv-rt-more' }, T('…还有更多图，点开看')))
          continue
        }
        usedImages += 1
        // 卡片（compact）上点一下是「复制这一条」，图不能再抢点击；
        // 查看器和编辑器里点图是「看大图」，所以那里包一层 ZoomableImage。
        out.push(h(ZoomableImage, {
          key: 'ri' + out.length,
          className: 'rnv-rt-img',
          src: assetUrl(p.name),
          alt: p.alt || '',
          title: compact ? (p.alt || p.name) : T('点一下看大图'),
          zoom: !compact,
        }))
      }
      flushText()
      if (!out.length) return h('div', { className: 'rnv-rt-line' }, T('（空）'))
      return h('div', { className: compact ? 'rnv-rt rnv-rt-compact' : 'rnv-rt' }, out)
    }

    /**
     * 一张能点开看大图的图。
     *
     * 为什么自己管状态、不把「放大的是哪张」提到上面去：
     * RichText 同时用在卡片、查看器、编辑器三处，每处都要把 zoom 状态穿一层
     * 的话，卡片那条路会被迫多一个没用的 hook。开合关在自己身上，谁用谁点。
     *
     * 卡片（props.zoom === false）里**不**可点：那里的点击是「复制这一条」，
     * 图抢了点击就等于把复制弄坏了。
     *
     * 放大层用 position:fixed —— 编辑区的图只有 220px 高、查看器 66vh，
     * 靠改父容器尺寸来放大要连带处理滚动位置，得不偿失。
     */
    function ZoomableImage(props) {
      var zoomable = props.zoom !== false
      var st = useState(false)
      var open = st[0]
      var setOpen = st[1]
      var src = props.src
      var alt = props.alt || ''
      var pic = h('img', {
        className: props.className || 'rnv-rt-img',
        src: src,
        alt: alt,
        title: props.title || (zoomable ? T('点一下看大图') : alt || ''),
        'data-zoomable': zoomable ? '1' : '0',
        onClick: zoomable
          ? function (e) {
            if (e && e.stopPropagation) e.stopPropagation()
            setOpen(true)
          }
          : undefined,
        onError: function (e) {
          if (e && e.target && e.target.setAttribute) e.target.setAttribute('data-broken', '1')
        },
      })

      if (!zoomable) return pic

      return h('span', { className: 'rnv-zimg' },
        pic,
        open
          ? h('div', {
            className: 'rnv-zoom',
            role: 'button',
            tabIndex: '0',
            title: T('点一下 / 按 Esc 关掉'),
            onClick: function (e) {
              if (e && e.stopPropagation) e.stopPropagation()
              setOpen(false)
            },
            onKeyDown: function (e) {
              if (e && (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ')) {
                if (e.preventDefault) e.preventDefault()
                setOpen(false)
              }
            },
          },
          h('img', { className: 'rnv-zoom-pic', src: src, alt: alt }),
          h('span', { className: 'rnv-zoom-tip' }, T('点一下关掉')))
          : null,
      )
    }

    /** 一段正文有没有图 */
    function richHasImage(text) {
      return namesInRich(text).length > 0
    }

    /**
     * 编辑用的分块：文字一段、图片一块，**保留原始片段**（raw）。
     *
     * 和 richParts 的区别：richParts 是给渲染用的，它只在乎「显示成什么」；
     * 这里要能原样拼回去，所以每块都带着自己在原文里的那截字符串。
     * 末尾永远补一个 text 块（可能是空串）—— 图后面得有个地方能继续打字，
     * 否则用户插完图就没处落光标了。
     */
    var ASSET_RAW_RE = /!\[([^\]\n]*)\]\(asset:([a-f0-9]{16}\.(?:png|jpg|gif|webp|bmp))\)/gi
    function richBlocks(text) {
      var s = String(text || '')
      var out = []
      var last = 0
      var m
      ASSET_RAW_RE.lastIndex = 0
      while ((m = ASSET_RAW_RE.exec(s))) {
        if (m.index > last) out.push({ kind: 'text', text: s.slice(last, m.index) })
        out.push({ kind: 'img', name: m[2], alt: m[1], raw: m[0] })
        last = m.index + m[0].length
      }
      out.push({ kind: 'text', text: s.slice(last) })
      return out
    }

    function joinBlocks(bs) {
      var out = ''
      for (var i = 0; i < bs.length; i += 1) out += bs[i].kind === 'img' ? bs[i].raw : bs[i].text
      return out
    }

    /** 去掉图片语法，只留文字 —— 给 text/plain 与「只能复制文字」的退路用 */
    function stripRich(text) {
      var parts = richParts(text)
      var out = ''
      for (var i = 0; i < parts.length; i += 1) {
        if (parts[i].kind === 'text') { out += parts[i].text; continue }
        out += parts[i].alt ? '[' + parts[i].alt + ']' : T('[图片]')
      }
      return out.replace(/\n{3,}/g, '\n\n').trim()
    }

    /**
     * 纯文字版（给剪贴板的 `text/plain` 那一格）。
     *
     * 和 stripRich 的区别：stripRich 会留下 T('[粘贴的图]') 这种占位符 ——
     * 那是「环境根本不支持复制图片」时的兜底，得让用户知道这里有张图。
     * 但一份带真图片的剪贴板里，plain 只是给「读不了 html/png 的接收方」用的，
     * 这时留占位符反而糟：钉钉就把那行 T('[粘贴的图]正文') 原样贴出来（实测）。
     * 所以这里把图片整个去掉，只留干净的正文。
     */
    function plainTextOf(text) {
      var parts = richParts(text)
      var out = ''
      for (var i = 0; i < parts.length; i += 1) {
        if (parts[i].kind === 'text') out += parts[i].text
      }
      return out.replace(/\n{3,}/g, '\n\n').trim()
    }

    function escapeHtml(s) {
      return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
    }

    /**
     * 拼成一段 HTML（图内联成 data URL）。
     *
     * 为什么不直接把 `resource-nav/asset/xxx.png` 写进 html：这个地址只对
     * 本插件的宿主有意义，粘到别处（聊天窗、Word、备忘录）就是一张破图。
     * 内联之后对方拿到的是真实字节，粘到哪儿都能看。
     */
    function richHtml(text, dataUrls) {
      var parts = richParts(text)
      var html = []
      var buf = ''
      function flush() {
        if (!buf) return
        html.push('<div>' + escapeHtml(buf).replace(/\n/g, '<br>') + '</div>')
        buf = ''
      }
      for (var i = 0; i < parts.length; i += 1) {
        var p = parts[i]
        if (p.kind === 'text') { buf += p.text; continue }
        flush()
        var d = dataUrls && dataUrls[p.name]
        if (d) {
          // 图自己包一层 div，不要直接当根节点的第一个孩子。
          // 有的客户端按「第一个块元素」判类型，碰到裸 <img> 就把整段当不支持。
          html.push('<div><img src="' + d + '" alt="' + escapeHtml(p.alt || '') + '"></div>')
        }
      }
      flush()
      // **整段包在一个根 div 里**。之前是几个平级的 <div>/<img> 拼起来，
      // 微信读得懂，钉钉的粘贴处理会挑第一个节点判成「这段没法当富文本」，
      // 然后退回 text/plain —— 用户看到的就是 `[粘贴的图]...` 那行占位符。
      return '<div>' + html.join('') + '</div>'
    }

    /**
     * 同一份内容再给一份 PNG 字节（只给第一张图）。
     *
     * 为什么还要这一份：实测各 IM 对 `text/html` 里的 `data:` 图处理不一样 ——
     * 微信认，钉钉会把 `data:` 地址剥掉、只留 `<img>` 的 alt，于是贴出来是
     * T('[粘贴的图]正文') 这一行字。钉钉这类客户端在剪贴板里**有真图片**时
     * 才会把图贴进去，所以把第一张图的字节也放一份 `image/png`。
     *
     * 只放第一张：`image/png` 是单值槽位，多张只能覆盖成最后一张，
     * 那还不如稳定给第一张（用户复制多图正文，本来就是想要那段文字+头图）。
     */
    function firstImageBlob(names, map) {
      for (var i = 0; i < names.length; i += 1) {
        if (!map[names[i]]) continue
        var job = rawFetch('asset/' + names[i])
          .then(function (r) { return r.ok ? r.blob() : null })
          .catch(function () { return null })
        return job
      }
      return Promise.resolve(null)
    }

    /**
     * 把「正文 + 所有图」画成一张长图。
     *
     * 为什么要这一张：钉钉会把 `text/html` 里的 `data:` 图整个剥掉（实测），
     * 所以「给 html 就一次贴全」在钉钉里做不到；而只要剪贴板里同时有 png 和文字，
     * 钉钉就会弹「保留文字 / 转为图片」、微信会死认 png 把文字丢掉。
     *
     * 长图是唯一能让「所有客户端都一次贴全」的形态 —— 因为里面根本没有
     * 「文字」这一格可以争，谁收到都是同一张图。代价是文字变成像素，不可编辑。
     *
     * 画不出图的环境（没有 canvas/document，比如 node 里的渲染用例）resolve(null)，
     * 调用方退回纯文字那条路 —— 宁可少图，也不能因为画不出来就不给复制。
     */
    function composeShot(text, map) {
      return new Promise(function (resolve) {
        var doc = typeof document !== 'undefined' ? document : null
        if (!doc || typeof doc.createElement !== 'function' || typeof Image !== 'function') {
          resolve(null)
          return
        }
        var cv
        try {
          cv = doc.createElement('canvas')
        } catch (e) { resolve(null); return }
        if (!cv || typeof cv.getContext !== 'function') { resolve(null); return }
        var ctx = cv.getContext('2d')
        if (!ctx || typeof ctx.measureText !== 'function') { resolve(null); return }

        var W = 760
        var PAD = 24
        var FS = 16
        var LH = 28
        var GAP = 14
        var MAXW = W - PAD * 2
        var IMG_MAXH = 3200
        var FONT = FS + 'px "Microsoft YaHei", "PingFang SC", system-ui, sans-serif'

        // 高分屏放大：画布按 2 倍物理像素画，再整体缩回去看。
        // 旧版只有 760 物理像素宽，一张 1920 的截图被压到 712 之后就没救了，
        // 贴到钉钉里再被缩一次，糊得看不清。setTransform 不可用时（测试替身）
        // 老实退回 1 倍 —— 宁可钝一点，也不能算错坐标。
        var SCALE = typeof ctx.setTransform === 'function' ? 2 : 1

        ctx.font = FONT

        // **按正文里的出现顺序切块**。旧版先铺完所有文字再贴图，等于把图全挪到
        // 末尾 —— 用户把截图放在两段话中间，长图里却在最后，这就是他说的
        // 「顺序和我设置的不一样，文字都跑到前面去了」。
        var parts = richParts(text)
        var items = []
        var names = []
        var seen = {}
        for (var i = 0; i < parts.length; i += 1) {
          var p = parts[i]
          if (p.kind === 'text') {
            var paras = String(p.text).split('\n')
            var lines = []
            var hasContent = false
            for (var q = 0; q < paras.length; q += 1) {
              var para = paras[q]
              if (!para) { lines.push(''); continue }
              // 按真实字宽折行（不是按字数估）：中英文混排的宽度差一倍，估出来的
              // 行会一半撑破右边、一半留一大块空白。
              var cur = ''
              for (var ci = 0; ci < para.length; ci += 1) {
                var t = cur + para[ci]
                if (ctx.measureText(t).width > MAXW && cur) { lines.push(cur); cur = para[ci] } else { cur = t }
              }
              lines.push(cur)
              hasContent = true
            }
            // 只由空行组成的片段（图与图之间那种）不单独占一块，省得白撑高
            if (hasContent) items.push({ kind: 'lines', lines: lines })
            continue
          }
          // 图取不回来就别画空框 —— 但顺序位置还留着，不然前后文会挤在一起
          if (!map[p.name]) continue
          if (!seen[p.name]) { seen[p.name] = 1; names.push(p.name) }
          items.push({ kind: 'img', name: p.name })
        }
        if (!items.length) { resolve(null); return }

        // 图一张都不能少 —— 「一次贴全」的意思就是全在里面。
        var loaded = {}
        var idx = 0
        function next() {
          if (idx >= names.length) { draw(); return }
          var name = names[idx]
          idx += 1
          var img = new Image()
          img.onload = function () { loaded[name] = img; next() }
          img.onerror = function () { next() }
          img.src = map[name]
        }
        next()

        function draw() {
          // 先量总量再定高：canvas 一旦 resize，2d 上下文的状态（字体、变换）
          // 会被重置，所以后面必须重新设置 font 和 transform，否则文字会画成
          // 默认的 10px sans、而且整体只画在左上四分之一。
          var plan = []
          var total = PAD
          for (var k = 0; k < items.length; k += 1) {
            var it = items[k]
            if (it.kind === 'lines') {
              plan.push(it)
              total += it.lines.length * LH
              continue
            }
            var im = loaded[it.name]
            if (!im || !im.width) continue
            var w = Math.min(MAXW, im.width)
            var h = Math.round(im.height * (w / im.width))
            if (h > IMG_MAXH) { w = Math.round(w * (IMG_MAXH / h)); h = IMG_MAXH }
            plan.push({ kind: 'img', img: im, w: w, h: h })
            total += h + GAP
          }
          total += PAD
          if (!plan.length) { resolve(null); return }

          var cssH = Math.max(120, total)
          cv.width = Math.round(W * SCALE)
          cv.height = Math.round(cssH * SCALE)
          ctx.fillStyle = '#ffffff'
          ctx.fillRect(0, 0, cv.width, cv.height)
          if (SCALE !== 1) ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0)
          ctx.font = FONT
          ctx.fillStyle = '#111111'
          ctx.textBaseline = 'top'

          var y = PAD
          for (var pi = 0; pi < plan.length; pi += 1) {
            var blk = plan[pi]
            if (blk.kind === 'lines') {
              for (var li = 0; li < blk.lines.length; li += 1) {
                ctx.fillText(blk.lines[li], PAD, y)
                y += LH
              }
              continue
            }
            y += GAP
            try { ctx.drawImage(blk.img, PAD, y, blk.w, blk.h) } catch (e) { /* 画不了就跳过这张 */ }
            y += blk.h
          }

          try {
            // 用 toDataURL 而不是 toBlob：toBlob 是异步回调，而 shot 模式下
            // html 里也要内联这张图（html 里只有图、没有文字，钉钉才没得选）。
            // 一次同步拿到 data URL，Blob 由它再转，两处用同一份字节。
            resolve(cv.toDataURL('image/png'))
          } catch (e) { resolve(null) }
        }
      })
    }

    /** data:image/png;base64,xxx → Blob。composeShot 的产物要同时当 html 内联图和 image/png 那一格。 */
    function dataUrlToBlob(dataUrl) {
      try {
        var parts = String(dataUrl).split(',')
        var mime = (parts[0].match(/data:([^;]+)/) || [])[1] || 'image/png'
        var bin = atob(parts[1] || '')
        var arr = new Uint8Array(bin.length)
        for (var i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i)
        return new Blob([arr], { type: mime })
      } catch (e) { return null }
    }

    /** 这个浏览器认不认 `image/png` 这一格（认才放，免得整次 write 被拒） */
    function canWritePng() {
      if (typeof ClipboardItem === 'undefined' || typeof ClipboardItem.supports !== 'function') return true
      try { return !!ClipboardItem.supports('image/png') } catch (e) { return false }
    }

    /**
     * 分组树 + 复选框。导出挑分组、导入选父分组都用它。
     *
     * 为什么要自己画而不是 <select multiple>：
     * 层级是这插件的核心（无限嵌套），下拉里只能靠缩进暗示父子关系，
     * 而这里要「勾一个父分组 = 连子树一起要」，得看得见勾选状态沿树传下去。
     */
    function GroupTreePicker(props) {
      var nodes = props.nodes || []
      var checked = props.checked || {}
      var expanded = props.expanded || {}
      var mode = props.mode || 'multi'

      var kids = {}
      for (var i = 0; i < nodes.length; i += 1) {
        var p = nodes[i].parentId == null ? 'ROOT' : String(nodes[i].parentId)
        if (!kids[p]) kids[p] = []
        kids[p].push(nodes[i])
      }
      for (var g in kids) kids[g].sort(function (a, b) { return (a.order || 0) - (b.order || 0) })

      // 一个分组底下（含所有后代）有多少条资源 —— 勾之前先让人知道会带走多少
      var counts = {}
      var collect = function (id) {
        if (counts[id] != null) return counts[id]
        var direct = (props.items || []).filter(function (it) { return it.nodeId === id }).length
        var sub = 0
        ;(kids[id] || []).forEach(function (k) { sub += collect(k.id) })
        counts[id] = direct + sub
        return counts[id]
      }
      for (var n0 = 0; n0 < nodes.length; n0 += 1) collect(nodes[n0].id)

      var rows = []
      var guard = 0
      var walk = function (parentKey, depth) {
        var list = kids[parentKey] || []
        for (var j = 0; j < list.length; j += 1) {
          if (guard > 2000) return
          guard += 1
          var n = list[j]
          var key = String(n.id)
          var hasKids = (kids[key] || []).length > 0
          var isChecked = mode === 'single' ? checked === key : !!checked[key]
          rows.push(
            h(
              'div',
              {
                key: 'gt' + key,
                className: 'rnv-gtrow',
                'data-on': isChecked ? '1' : '0',
                'data-depth': depth,
                onClick: function (k, checkedNow) {
                  return function (e) {
                    e.stopPropagation()
                    if (mode === 'single') props.onPick(k)
                    else props.onToggle(k, !checkedNow)
                  }
                }(key, isChecked),
              },
              h('span', { className: 'rnv-indent', style: { width: depth * 14 } }),
              hasKids && mode !== 'single'
                ? h('span', {
                    className: 'rnv-caret',
                    'data-open': expanded[key] ? '1' : '0',
                    onClick: function (k) { return function (e) { e.stopPropagation(); props.onExpand(k) } }(key),
                  }, expanded[key] ? '▾' : '▸')
                : h('span', { style: { width: 12, display: 'inline-block' } }),
              h('span', { className: 'rnv-gtbox', 'data-on': isChecked ? '1' : '0' }, isChecked ? '✓' : ''),
              h('span', { className: 'rnv-gtname' }, (n.icon ? n.icon + ' ' : '') + n.name),
              h('span', { className: 'rnv-gtcount' }, String(counts[n.id] || 0)),
            ),
          )
          if (hasKids && (mode === 'single' || expanded[key])) walk(key, depth + 1)
        }
      }
      walk('ROOT', 0)

      var ungroupedCount = (props.items || []).filter(function (it) { return it.nodeId == null }).length
      return h(
        'div',
        { className: 'rnv-grouptree' },
        mode === 'single'
          ? h(
              'div',
              {
                className: 'rnv-gtrow rnv-gtrootrow',
                'data-on': checked === 'ROOT' ? '1' : '0',
                onClick: function () { props.onPick('ROOT') },
              },
              h('span', { className: 'rnv-gtbox', 'data-on': checked === 'ROOT' ? '1' : '0' }, checked === 'ROOT' ? '✓' : ''),
              h('span', { className: 'rnv-gtname' }, T('（最外层，不放进任何分组）')),
            )
          : null,
        rows.length ? rows : h('div', { className: 'rnv-gtempty' }, T('还没有分组')),
        ungroupedCount
          ? h(
              'div',
              { className: 'rnv-gtrow rnv-gtrootrow', 'data-on': checked === 'ROOT' ? '1' : '0', onClick: function () { if (mode !== 'single') props.onPick && props.onPick('ROOT') } },
              h('span', { className: 'rnv-gtbox', 'data-on': checked === 'ROOT' ? '1' : '0' }, checked === 'ROOT' ? '✓' : ''),
              h('span', { className: 'rnv-gtname' }, T('未分组')),
              h('span', { className: 'rnv-gtcount' }, String(ungroupedCount)),
            )
          : null,
      )
    }

    /* ---------------- 批量处理（标签 / 分组） ---------------- */

    /**
     * 给一堆条目改标签。
     *
     * 为什么做成「动作 + 内容」而不是「直接给一个输入框」：
     * 「给这批加 #工作」和「把这批的标签统一成 #工作」是两件完全不同的事，
     * 一个输入框没法表达。所以先选动作（加 / 去掉 / 改成），再填标签。
     * 默认「加」——打标签是最常见的，而且它不会删掉任何东西，误点风险最小。
     *
     * 标签候选直接拿库里已经用过的（和单条编辑里的 .rnv-tagpick 一个路子）：
     * 手打容易打出「工作」和「工作 」两个，筛的时候还各算各的。
     */
    function BulkTagDialog(props) {
      var items = props.items || []
      var used = ((props.state && props.state.tags) || []).map(function (t) { return t.tag })

      // 这几条现在的标签合集 —— 让用户看得见「我这批本来都带什么」，
      // 否则改完才发现把想要的标签一起清掉了。
      var common = (function () {
        var cnt = {}
        items.forEach(function (it) {
          ;(it.tags || []).forEach(function (t) { cnt[t] = (cnt[t] || 0) + 1 })
        })
        return Object.keys(cnt).map(function (k) { return { tag: k, n: cnt[k] } })
          .sort(function (a, b) { return b.n - a.n })
      })()

      var modeSt = useState('add') // add | remove | set
      var mode = modeSt[0]
      var setMode = modeSt[1]
      var textSt = useState('')
      var text = textSt[0]
      var setText = textSt[1]
      var busySt = useState(false)
      var busy = busySt[0]
      var setBusy = busySt[1]

      function parse(v) {
        return String(v || '').split(/[,，\s]+/).map(function (x) { return x.trim() }).filter(Boolean)
      }
      var tags = parse(text)
      var nothing = mode !== 'set' && !tags.length

      function addChip(t) {
        if (tags.indexOf(t) >= 0) return
        setText((text ? text.replace(/[,，\s]+$/, '') + ', ' : '') + t)
      }

      function doIt() {
        if (nothing) return
        setBusy(true)
        var body = { ids: items.map(function (it) { return it.id }) }
        if (mode === 'add') body.tagsAdd = tags
        else if (mode === 'remove') body.tagsRemove = tags
        else body.setTags = tags
        req('item/bulk', { method: 'POST', body: body })
          .then(function (next) { props.onDone(next, T('已更新标签')) })
          .catch(function (e) { props.onDone(null, T('改标签失败：') + e.message) })
          .then(function () { setBusy(false) })
      }

      var MODES = [
        { v: 'add', label: T('加上这些标签'), hint: T('原来有的都留着，这几条一起多带上。') },
        { v: 'remove', label: T('去掉这些标签'), hint: T('其它标签不动，只把这几个从每条上摘掉。') },
        { v: 'set', label: T('统一改成这些'), hint: T('这一批的标签全部替换成下面这几个，原来的清掉。') },
      ]

      return h(
        Dialog,
        { label: T('批量改标签'), onCancel: props.onCancel, onSubmit: busy ? null : doIt },
        h('h3', { className: 'rnv-dialog-title' }, T('批量改标签 · ') + items.length + T(' 条')),
        h(Field, { label: T('怎么改') },
          h('div', { className: 'rnv-set-list', 'data-kind': 'bulkmode' }, MODES.map(function (m) {
            return h('button', {
              key: m.v,
              className: 'rnv-set-row',
              'data-kind': 'bulkmode',
              'data-on': mode === m.v ? '1' : '0',
              onClick: function () { setMode(m.v) },
            },
              h('div', { className: 'rnv-set-t' }, (mode === m.v ? '● ' : '○ ') + m.label),
              h('div', { className: 'rnv-set-d' }, m.hint),
            )
          })),
        ),
          // 「统一改成空」是合法操作（= 把这批的标签全清掉），所以 set 模式
          // 不禁用空输入，只在加/去两种动作下要求填点东西。
          h(Field, { label: mode === 'set' ? T('改成哪些标签（留空 = 全清掉）') : T('哪几个标签（用逗号或空格分开）') },
            h('input', {
              className: 'rnv-input',
              style: { width: '100%' },
              value: text,
              placeholder: T('工作, 参考'),
              'data-testid': 'bulk-tags-input',
              onChange: function (e) { setText(e.target.value) },
            }),
          ),
          used.length
            ? h('div', { className: 'rnv-tagpick' }, used.slice(0, 16).map(function (t) {
                var on = tags.indexOf(t) >= 0
                return h('button', {
                  key: 'pick' + t,
                  className: 'rnv-chip',
                  'data-kind': 'tag',
                  'data-on': on ? '1' : '0',
                  onClick: function () { addChip(t) },
                }, '#' + t)
              }))
            : null,
          common.length
            ? h('div', { className: 'rnv-hintline' }, T('这批现在带着：') + common.slice(0, 10).map(function (c) {
                return '#' + c.tag + (c.n < items.length ? '(' + c.n + '/' + items.length + ')' : '')
              }).join('  '))
            : h('div', { className: 'rnv-hintline' }, T('这批目前一个标签都没有。')),
        h('div', { className: 'rnv-dialog-foot' },
          h('button', { className: 'rnv-btn', onClick: props.onCancel, disabled: busy }, T('取消')),
          h('button', {
            className: 'rnv-btn', 'data-primary': '1', disabled: busy || nothing,
            'data-testid': 'bulk-tags-ok',
            onClick: doIt,
          }, busy ? T('正在改…') : (nothing ? T('先填标签') : T('改 ') + items.length + T(' 条'))),
        ),
      )
    }

    /**
     * 把一堆条目挪到某个分组。
     *
     * 用 GroupTreePicker 的单选模式：那个组件已经把「无限层级 + 缩进」画好了，
     * 再自己写一遍树必然和左栏长得不一样 —— 同一个库出现两棵树是最容易迷路的事。
     *
     * 「不放进任何分组」（ROOT）必须是显式可选项：批量取消分组的真实需求
     * （导入了一批，想先堆在未分组里再逐条归位）不该逼用户去手动建个「杂物」组。
     */
    function BulkMoveDialog(props) {
      var state = props.state || {}
      var items = props.items || []
      var curSt = useState(props.currentNodeId == null ? 'ROOT' : String(props.currentNodeId))
      var cur = curSt[0]
      var setCur = curSt[1]
      var expSt = useState({})
      var expanded = expSt[0]
      var setExpanded = expSt[1]
      var busySt = useState(false)
      var busy = busySt[0]
      var setBusy = busySt[1]

      // 每条现在分别在哪几个分组 —— 勾之前得知道「这是把东西挪走」还是「原地不动」
      var spread = (function () {
        var seen = {}
        items.forEach(function (it) { seen[it.nodeId == null ? 'ROOT' : String(it.nodeId)] = 1 })
        return Object.keys(seen)
      })()

      function doIt() {
        setBusy(true)
        req('item/bulk', {
          method: 'POST',
          body: { ids: items.map(function (it) { return it.id }), nodeId: cur === 'ROOT' ? null : cur },
        })
          .then(function (next) { props.onDone(next, T('已移到「') + ((next && next.nodes || []).filter(function (n) { return n.id === cur })[0] || {}).name + '」') })
          .catch(function (e) { props.onDone(null, T('移动失败：') + e.message) })
          .then(function () { setBusy(false) })
      }

      return h(
        Dialog,
        { label: T('批量移动分组'), onCancel: props.onCancel, onSubmit: busy ? null : doIt },
        h('h3', { className: 'rnv-dialog-title' }, T('移到哪个分组 · ') + items.length + T(' 条')),
        h('div', { className: 'rnv-hintline' },
          spread.length > 1
            ? T('这些资源现在散在 ') + spread.length + T(' 个分组里，移完就都在同一个了。')
            : T('它们现在都在同一个分组里，换个地方放。')),
        h(GroupTreePicker, {
            nodes: state.nodes || [],
            items: state.items || [],
            mode: 'single',
            checked: cur,
            expanded: expanded,
            onPick: function (k) { setCur(k) },
            onExpand: function (k) {
              var next = Object.assign({}, expanded)
              if (next[k]) delete next[k]
              else next[k] = true
              setExpanded(next)
            },
          }),
        h('div', { className: 'rnv-dialog-foot' },
          h('button', { className: 'rnv-btn', onClick: props.onCancel, disabled: busy }, T('取消')),
          h('button', {
            className: 'rnv-btn', 'data-primary': '1', disabled: busy,
            'data-testid': 'bulk-move-ok',
            onClick: doIt,
          }, busy ? T('正在移…') : T('移到这 ') + items.length + T(' 条')),
        ),
      )
    }

    /* ---------------- 挑着导出 ---------------- */

    /**
     * 「只导一部分」的选择器。
     *
     * 三个要点：
     *   1) 勾父分组 = 连子树一起（后端也这么算，这里只是把结果画出来）
     *   2) 条目可以单独勾 —— 从大库里挑几条搬到另一个库是真实需求
     *   3) 「选了 N 个分组 / M 条资源」必须一直可见：用户点完一通得知道自己选了啥
     */
    function ExportDialog(props) {
      var state = props.state || {}
      var nodes = state.nodes || []
      var items = state.items || []
      var checkedSt = useState({})
      var checked = checkedSt[0]
      var setChecked = checkedSt[1]
      var itemSt = useState({})
      var pickedItems = itemSt[0]
      var setPickedItems = itemSt[1]
      var expandSt = useState({})
      var expanded = expandSt[0]
      var setExpanded = expandSt[1]
      var listSt = useState(false)
      var showItems = listSt[0]
      var setShowItems = listSt[1]
      var busySt = useState(false)
      var busy = busySt[0]
      var setBusy = busySt[1]
      // 「单独挑资源」列表的搜索框。导出时经常是「我记得有那几条带 x 的」，
      // 让人在上百条里滚着找等于没做这个功能。
      var querySt = useState('')
      var query = querySt[0]
      var setQuery = querySt[1]

      var nodeKeys = Object.keys(checked).filter(function (k) { return checked[k] })
      var itemKeys = Object.keys(pickedItems).filter(function (k) { return pickedItems[k] })

      // 列表里看得见的那些（受搜索框影响）—— 全选只作用于看得见的，
      // 否则「先搜一下再全选」会把没搜到的也勾上，用户根本没法确认。
      var q = String(query || '').trim().toLowerCase()
      var shownItems = q
        ? items.filter(function (it) {
            var hay = ((it.title || '') + ' ' + (it.target || '') + ' ' + ((it.tags || []).join(' '))).toLowerCase()
            return hay.indexOf(q) >= 0
          })
        : items

      // 勾上「这些 id」（并集），或者把「这些 id」从勾选里去掉
      function markItems(ids, on) {
        var next = {}
        for (var k in pickedItems) if (pickedItems[k]) next[k] = true
        for (var i = 0; i < ids.length; i += 1) {
          if (on) next[ids[i]] = true
          else delete next[ids[i]]
        }
        setPickedItems(next)
      }

      // 勾一个分组时，把它的所有后代一起勾上/去掉。
      // 只勾自己会让「导出这个分组」变成「导出这个空壳」—— 必然踩坑。
      function descendants(id) {
        var out = [id]
        var changed = true
        while (changed) {
          changed = false
          for (var i = 0; i < nodes.length; i += 1) {
            var n = nodes[i]
            if (n.parentId && out.indexOf(String(n.parentId)) >= 0 && out.indexOf(String(n.id)) < 0) {
              out.push(String(n.id))
              changed = true
            }
          }
        }
        return out
      }

      function toggleNode(id, on) {
        var affect = descendants(id)
        var next = {}
        for (var k in checked) if (checked[k]) next[k] = true
        for (var i = 0; i < affect.length; i += 1) {
          if (on) next[affect[i]] = true
          else delete next[affect[i]]
        }
        setChecked(next)
      }

      function doExport() {
        setBusy(true)
        req('export/select', {
          method: 'POST',
          body: { nodeIds: nodeKeys, itemIds: itemKeys },
        })
          .then(function (doc) {
            downloadText('resource-nav-' + Date.now() + '.json', JSON.stringify(doc, null, 2))
            props.onDone(T('已挑着导出：') + (doc.nodes || []).length + T(' 个分组 / ') + (doc.items || []).length + T(' 条资源'))
          })
          .catch(function (e) { props.onDone(T('导出失败：') + e.message) })
          .then(function () { setBusy(false) })
      }

      var nothing = !nodeKeys.length && !itemKeys.length

      return h(
        Dialog,
        { onCancel: props.onCancel, wide: true, onSubmit: function () { if (!nothing && !busy) doExport() } },
        h('h3', null, T('挑着导出')),
        h('p', { className: 'rnv-hintline' }, T('勾选要带走的分组（连同它底下的子分组），或者单独勾几条资源。')),
        // 分组多的时候一个一个勾太慢，给两个一键的。全选只勾分组（条目另有自己的列表），
        // 否则「全选分组」会连条目一起偷偷塞进来 —— 用户以为只导了分组。
        h(
          'div',
          { className: 'rnv-explist-tools' },
          h('button', {
            className: 'rnv-btn',
            'data-testid': 'exp-all-nodes',
            onClick: function () {
              var all = {}
              for (var i = 0; i < nodes.length; i += 1) all[String(nodes[i].id)] = true
              setChecked(all)
            },
          }, T('全选分组')),
          h('button', {
            className: 'rnv-btn',
            'data-testid': 'exp-none-nodes',
            onClick: function () { setChecked({}) },
          }, T('清空分组勾选')),
          h('span', { className: 'rnv-exprow-g' }, nodeKeys.length + T(' / ') + nodes.length),
        ),
        h(GroupTreePicker, {
          nodes: nodes,
          items: items,
          checked: checked,
          expanded: expanded,
          mode: 'multi',
          onToggle: toggleNode,
          onExpand: function (id) {
            var next = {}
            for (var k in expanded) if (expanded[k]) next[k] = true
            if (next[id]) delete next[id]
            else next[id] = true
            setExpanded(next)
          },
          onPick: function (k) { toggleNode(k, !checked[k]) },
        }),
        h(
          'div',
          { className: 'rnv-expsect' },
          h(
            'button',
            { className: 'rnv-btn', onClick: function () { setShowItems(!showItems) } },
            (showItems ? '▾' : '▸') + T(' 单独挑资源（') + itemKeys.length + T(' 条已选）'),
          ),
          showItems
            ? h(
                'div',
                { className: 'rnv-explist' },
                items.length
                  ? h(
                      'div',
                      { className: 'rnv-explist-tools' },
                      h('input', {
                        className: 'rnv-input rnv-expsearch',
                        'data-testid': 'exp-search',
                        placeholder: T('搜标题 / 地址 / 标签…'),
                        value: query,
                        onChange: function (e) { setQuery(e.target.value) },
                      }),
                      h('button', {
                        className: 'rnv-btn',
                        'data-testid': 'exp-all',
                        onClick: function () { markItems(shownItems.map(function (it) { return it.id }), true) },
                      }, T('全选') + (q ? T('（这些）') : '')),
                      h('button', {
                        className: 'rnv-btn',
                        'data-testid': 'exp-none',
                        onClick: function () { markItems(shownItems.map(function (it) { return it.id }), false) },
                      }, T('全不选')),
                    )
                  : null,
                items.length
                  ? (shownItems.length
                      ? shownItems.map(function (it) {
                          var on = !!pickedItems[it.id]
                          return h(
                            'div',
                            {
                              key: 'exp' + it.id,
                              className: 'rnv-exprow',
                              'data-on': on ? '1' : '0',
                              onClick: function (id) { return function () { markItems([id], !pickedItems[id]) } }(it.id),
                            },
                            h('span', { className: 'rnv-gtbox', 'data-on': on ? '1' : '0' }, on ? '✓' : ''),
                            h('span', { className: 'rnv-exprow-t' }, it.title || it.target),
                            h('span', { className: 'rnv-exprow-g' }, glyphOf(it.type)),
                          )
                        })
                      : h('div', { className: 'rnv-gtempty' }, T('没搜到「') + query + T('」')))
                  : h('div', { className: 'rnv-gtempty' }, T('库里还没有资源')),
              )
            : null,
        ),
        h(
          'div',
          { className: 'rnv-expfoot' },
          h('span', { className: 'rnv-expcount' }, T('将导出 ') + nodeKeys.length + T(' 个分组 / ') + (itemKeys.length) + T(' 条手挑的资源')),
        ),
        h(
          'div',
          { className: 'rnv-dialog-foot' },
          h('button', { className: 'rnv-btn', onClick: props.onCancel }, T('取消')),
          h('button', { className: 'rnv-btn', 'data-primary': '1', disabled: nothing || busy, onClick: doExport },
            busy ? T('导出中…') : (nothing ? T('先勾点东西') : T('导出选中'))),
        ),
      )
    }

    /* ---------------- 查重复 ---------------- */

    /**
     * 查重复：同一个东西进了好几份，让用户自己决定留哪一份。
     *
     * 为什么需要这个功能：浏览器书签导入会让同一个网址进来好几份（书签系统里
     * 一个网址本来就允许放在多个目录下），左边栏按目录看过去完全正常 ——
     * 585 条里藏 13 组重复，不专门查是永远看不见的。
     *
     * 三个刻意做法：
     *   1) **默认不勾任何一条**。哪一份该留取决于它挂在哪个目录下，那是用户的
     *      组织意图，机器猜不出来。后端给的 keepId 只用来标「建议保留」，
     *      绝不预先替人勾上 —— 一进来就有默认勾选、又是个删除框，太容易误删。
     *   2) 每一条都要把「它挂在哪个分组」写出来。删重复时的判断依据是位置不是标题：
     *      同一个网址在「公司/文档」和「交接/esb」下，该留哪个全看你还用哪个。
     *   3) 一次请求删完（走 item/batch），删完不退对话框，让用户接着看下一组。
     */
    function DuplicatesDialog(props) {
      var state = props.state || {}
      var nodes = state.nodes || []
      var loadSt = useState(true)
      var loading = loadSt[0]
      var setLoading = loadSt[1]
      var groupsSt = useState([])
      var groups = groupsSt[0]
      var setGroups = groupsSt[1]
      var statsSt = useState(null)
      var stats = statsSt[0]
      var setStats = statsSt[1]
      var pickSt = useState({})
      var picked = pickSt[0]
      var setPicked = pickSt[1]
      var busySt = useState(false)
      var busy = busySt[0]
      var setBusy = busySt[1]
      var errSt = useState('')
      var err = errSt[0]
      var setErr = errSt[1]

      var nodeName = {}
      for (var i = 0; i < nodes.length; i += 1) nodeName[nodes[i].id] = nodes[i].name

      // 分组路径，用来回答「这一份挂在哪」。从下往上拼，遇到不存在的父就停 ——
      // 悬空 parentId 在脏数据里是可能的，不能因此死循环。
      function nodePath(id) {
        var parts = []
        var cur = id
        var guard = 0
        while (cur && guard < 60) {
          var nm = nodeName[cur]
          if (!nm) break
          parts.unshift(nm)
          var found = null
          for (var k = 0; k < nodes.length; k += 1) {
            if (nodes[k].id === cur) { found = nodes[k]; break }
          }
          cur = found ? found.parentId : null
          guard += 1
        }
        return parts.length ? parts.join(' / ') : T('最外层')
      }

      function load() {
        setLoading(true)
        setErr('')
        req('duplicates')
          .then(function (j) {
            setGroups((j && j.groups) || [])
            setStats((j && j.stats) || null)
            setPicked({})
            setLoading(false)
          })
          .catch(function (e) { setErr(T('查不了重复：') + e.message); setLoading(false) })
      }

      useEffect(function () { load() }, [])

      var pickedIds = Object.keys(picked).filter(function (k) { return picked[k] })

      function toggle(id) {
        // 函数式更新：同一帧连点多条时，闭包里的 picked 还是旧的那一份，
        // 只有增量写法才勾得上（真机冒烟在批量删除那边踩过一次）。
        setPicked(function (prev) {
          var o = Object.assign({}, prev)
          if (o[id]) delete o[id]
          else o[id] = true
          return o
        })
      }

      function doDelete() {
        if (!pickedIds.length || busy) return
        setBusy(true)
        req('item/batch', { method: 'POST', body: { ids: pickedIds } })
          .then(function (next) {
            setBusy(false)
            props.onApplied(next)
            // 删完重新查一遍：可能这一组里还剩 2 条重复，要接着看
            load()
          })
          .catch(function (e) { setBusy(false); setErr(T('删失败：') + e.message) })
      }

      var body
      if (loading) {
        body = h('p', { className: 'rnv-hintline' }, T('正在查…'))
      } else if (err) {
        body = h('p', { className: 'rnv-hintline' }, err)
      } else if (!groups.length) {
        body = h('p', { className: 'rnv-hintline' },
          T('没有重复。库里 ') + ((stats && stats.items) || 0) + T(' 条资源，每一条都是独一份的。'))
      } else {
        body = [
          h('p', { className: 'rnv-dup-sum' },
            T('找到 ') + ((stats && stats.groups) || groups.length) + T(' 组重复，多出来 ') +
            ((stats && stats.extra) || 0) + T(' 条。哪一份该留取决于它挂在哪个目录下 —— ') +
            T('勾上你想删掉的，再点下面的删除。')),
          h('div', { className: 'rnv-dup-list' },
            groups.map(function (g) {
              return h(
                'div',
                { key: 'dg' + g.key, className: 'rnv-dupgroup' },
                h('div', { className: 'rnv-dupgroup-h' },
                  h('span', { className: 'rnv-duptype' }, glyphOf(g.type)),
                  h('span', { className: 'rnv-duptarget', title: g.target }, g.target),
                  h('span', { className: 'rnv-dupcnt' }, g.items.length + T(' 份')),
                ),
                g.items.map(function (it) {
                  var on = Boolean(picked[it.id])
                  var keep = it.id === g.keepId
                  return h(
                    'label',
                    {
                      key: 'di' + it.id,
                      className: 'rnv-dupitem',
                      'data-on': on ? '1' : '0',
                      'data-keep': keep ? '1' : '0',
                    },
                    h('input', {
                      type: 'checkbox',
                      checked: on,
                      onChange: function (id) { return function () { toggle(id) } }(it.id),
                    }),
                    h('span', { className: 'rnv-dupitem-t' }, it.title || it.target),
                    h('span', { className: 'rnv-dupitem-w' }, nodePath(it.nodeId)),
                    keep ? h('span', { className: 'rnv-dupkeep' }, T('建议留这份')) : null,
                  )
                }),
              )
            }),
          ),
        ]
      }

      return h(
        Dialog,
        {
          label: T('查重复'),
          onCancel: props.onCancel,
          onSubmit: pickedIds.length ? doDelete : null,
        },
        h('h3', { className: 'rnv-dialog-title' }, T('🔍 查重复')),
        body,
        h('div', { className: 'rnv-dialog-foot' },
          h('span', { className: 'rnv-expcount' },
            pickedIds.length ? T('勾了 ') + pickedIds.length + T(' 条，点删除会真的删掉') : T('还没勾任何一条')),
          h('button', { className: 'rnv-btn', onClick: props.onCancel }, T('关闭')),
          h('button', {
            className: 'rnv-btn',
            'data-danger': '1',
            disabled: !pickedIds.length || busy,
            onClick: doDelete,
          }, busy ? T('删除中…') : (pickedIds.length ? T('删除勾选的 ') + pickedIds.length + T(' 条') : T('先勾几条'))),
        ),
      )
    }

    /* ---------------- 富文本查看器 ---------------- */

    /**
     * 点开一条文本资源看全文。
     *
     * 为什么不做成「点一下直接复制」了：
     * 文本条目现在能放整段话和截图，复制之前得先让人看清自己复制的是什么。
     * 尤其带图的那几条，卡片上只露出一行 + 一张缩略图，不点开根本没法确认。
     * 复制这一步没丢，挪到这里的一个按钮上 —— 一次点击换来的确定性值。
     */
    function RichTextViewer(props) {
      var item = props.item
      var names = namesInRich(item.target)
      var copySt = useState(T('复制全文'))
      var copyLabel = copySt[0]
      var setCopyLabel = copySt[1]

      function doCopy() {
        // 复制住在 Panel() 里（它要调 flash、还要接住被拒的 Promise），
        // 而这里是面板外的顶层组件，够不到那个闭包 —— 由外面一路传进来。
        // 走的是 copyRich：带图的正文复制出去是真图片，不是那行 asset: 语法。
        props.onCopy(item)
        setCopyLabel(T('已复制 ✓'))
        setTimeout(function () { setCopyLabel(T('复制全文')) }, 1400)
      }

      return h(
        Dialog,
        { label: T('查看文本'), onCancel: props.onCancel, onSubmit: doCopy },
        h('h3', { className: 'rnv-dialog-title' }, item.icon ? item.icon + ' ' : '✎ ', item.title || T('未命名')),
        h('div', { className: 'rnv-viewer-body' },
          h(RichText, { text: item.target }),
        ),
        names.length
          ? h('div', { className: 'rnv-viewer-hint' }, T('这段正文里有 ') + names.length + T(' 张图 · 点图片看大图'))
          : null,
        h('div', { className: 'rnv-dialog-foot' },
          h('span', { className: 'rnv-expcount' }, item.target.length + T(' 个字符')),
          h('button', { className: 'rnv-btn', onClick: props.onCancel }, T('关闭')),
          h('button', { className: 'rnv-btn', onClick: function () { props.onEdit(item) } }, T('编辑')),
          h('button', { className: 'rnv-btn', 'data-primary': '1', onClick: doCopy }, copyLabel),
        ),
      )
    }

    /* ---------------- 导入向导 ---------------- */

    /**
     * 导入预览 + 逐条决策。
     *
     * 为什么必须分两步（预览 → 应用）：
     * 用户的原话是「不能粗暴的覆盖导入」。要让人放心点下去，
     * 就得在动手之前把「哪几条撞了、撞的是谁、我打算怎么处理」全摊开。
     *
     * 默认决策一律「跳过」：猜错方向会毁数据，而少导一条只是麻烦。
     */
    function ImportWizard(props) {
      var plan = props.plan
      var state = props.state || {}
      var decSt = useState({})
      var decisions = decSt[0]
      var setDecisions = decSt[1]
      var parentSt = useState('ROOT')
      var parent = parentSt[0]
      var setParent = parentSt[1]
      var mergeSt = useState(true)
      var mergeNodes = mergeSt[0]
      var setMergeNodes = mergeSt[1]
      var expandSt = useState({})
      var expanded = expandSt[0]
      var setExpanded = expandSt[1]
      var busySt = useState(false)
      var busy = busySt[0]
      var setBusy = busySt[1]
      var showOkSt = useState(false)
      var showOk = showOkSt[0]
      var setShowOk = showOkSt[1]
      // 不撞车的那批：勾掉（=跳过）的那几条，以及列表里搜什么。
      // 用 skipMap 而不是把 'skip' 塞进 decisions：conflicts 的默认值是 'skip'，
      // 两处的「没写」含义相反（冲突默认跳、新增默认收），混一个 map 迟早出错。
      var skipSt = useState({})
      var skipMap = skipSt[0]
      var setSkipMap = skipSt[1]
      var cleanQSt = useState('')
      var cleanQuery = cleanQSt[0]
      var setCleanQuery = cleanQSt[1]

      var conflicts = (plan.items || []).filter(function (x) { return x.conflict })
      var clean = (plan.items || []).filter(function (x) { return !x.conflict })

      function decide(id, how) {
        var next = {}
        for (var k in decisions) next[k] = decisions[k]
        next[id] = how
        setDecisions(next)
      }

      function decideAll(how) {
        var next = {}
        for (var k in decisions) next[k] = decisions[k]
        for (var i = 0; i < conflicts.length; i += 1) next[conflicts[i].docId] = how
        setDecisions(next)
      }

      function countOf(how) {
        return conflicts.filter(function (x) { return (decisions[x.docId] || 'skip') === how }).length
      }

      var skipCount = Object.keys(skipMap).filter(function (k) { return skipMap[k] }).length
      var cq = String(cleanQuery || '').trim().toLowerCase()
      var shownClean = cq
        ? clean.filter(function (c) {
            return ((c.title || '') + ' ' + (c.target || '')).toLowerCase().indexOf(cq) >= 0
          })
        : clean

      // 把「这些新增条目」标成跳过 / 收回。和 markItems（导出那边）一个意思。
      function skipClean(ids, on) {
        var next = {}
        for (var k in skipMap) if (skipMap[k]) next[k] = true
        for (var i = 0; i < ids.length; i += 1) {
          if (on) next[ids[i]] = true
          else delete next[ids[i]]
        }
        setSkipMap(next)
      }

      // 分组名查表，用来把 conflict.withNodeId 说成人话（「在『常用网站』里」）
      var nodeName = {}
      for (var i2 = 0; i2 < (state.nodes || []).length; i2 += 1) nodeName[String(state.nodes[i2].id)] = state.nodes[i2].name

      function apply() {
        setBusy(true)
        // 把「勾掉的新增条目」并进 decisions 一起发。后端对没有冲突的条目
        // 也认 'skip'（见 src/core/transfer.js 的 applyImport），所以不用改接口。
        var all = {}
        for (var k in decisions) all[k] = decisions[k]
        for (var sk in skipMap) if (skipMap[sk]) all[sk] = 'skip'
        props.onApply({ decisions: all, parentId: parent === 'ROOT' ? null : parent, mergeNodes: mergeNodes })
          .catch(function () { setBusy(false) })
      }

      return h(
        Dialog,
        { onCancel: props.onCancel, wide: true, onSubmit: function () { if (!busy) apply() } },
        h('h3', null, T('导入这份备份')),
        h(
          'div',
          { className: 'rnv-imp-sum' },
          h('span', null, '📁 ' + plan.counts.nodes + T(' 个分组') + (plan.counts.mergedNodes ? T('（') + plan.counts.mergedNodes + T(' 个同名会并进现有的）') : '')),
          h('span', null, '📦 ' + plan.counts.items + T(' 条资源')),
          h('span', { 'data-warn': conflicts.length ? '1' : '0' }, conflicts.length ? '⚠ ' + conflicts.length + T(' 条重名') : T('✓ 没有重名')),
        ),
        // 从书签导入时，得让人看到「这个 html 里到底读出了什么」。
        // 只在 flash 里晃一下不够 —— 那个几秒就没了，用户回头想核对就没得看。
        props.bookmarkSummary
          ? h(
              'p',
              { className: 'rnv-hintline' },
              (function () {
                var srcs = props.sources && props.sources.length ? props.sources : (props.source ? [props.source] : [])
                if (srcs.length > 1) {
                  // 一次读了好几套书签：逐个列出「哪个浏览器哪个账号」，
                  // 只说「读出 N 条」用户没法确认自己想要的那套进来了没有。
                  var labels = srcs.map(function (s) {
                    return (s.browserLabel || s.browser || '') +
                      (s.profileName ? T(' 的「') + s.profileName + T('」') : '')
                  })
                  return T('从 ') + labels.join(T('、')) + T(' 读出 ') +
                    props.bookmarkSummary.bookmarks + T(' 条书签、') + props.bookmarkSummary.folders + T(' 个目录')
                }
                return (props.source
                  ? T('从 ') + (props.source.browserLabel || props.source.browser) +
                    (props.source.profileName ? T(' 的「') + props.source.profileName + T('」') : '') +
                    (props.source.from === 'backup' ? T('（主文件读不了，用的是它旁边的备份）') : '') +
                    T('读出 ')
                  : T('从书签文件读出 ')) +
                  props.bookmarkSummary.bookmarks + T(' 条书签、') + props.bookmarkSummary.folders + T(' 个目录')
              })() +
                (props.bookmarkSummary.skipped
                  ? T('；另有 ') + props.bookmarkSummary.skipped + T(' 条不是能打开的网址（javascript: / chrome:// 之类），已跳过')
                  : ''),
            )
          : null,
        // 分组名要列出来：从浏览器书签导入时，这些名字就是左栏要新长出来的目录。
        // 只报个数字的话，用户点完「开始导入」才知道会多出哪些分组。
        (plan.nodes || []).length
          ? h(
              'div',
              { className: 'rnv-imp-nodes' },
              h('div', { className: 'rnv-imp-chead' }, h('span', null, T('会新建 / 合并这些分组'))),
              (plan.nodes || []).slice(0, 60).map(function (n) {
                return h('div', { key: 'nd' + n.docId, className: 'rnv-impok' },
                  (n.merged ? T('⊂ 并进「') : '＋ ') + n.name + (n.merged ? T('」') : ''),
                )
              }),
              (plan.nodes || []).length > 60
                ? h('div', { className: 'rnv-hintline' }, T('…还有 ') + ((plan.nodes || []).length - 60) + T(' 个'))
                : null,
            )
          : null,
        h(
          'div',
          { className: 'rnv-imp-opts' },
          h(Field, { label: T('导入到哪个分组（可选）') },
            h(
              GroupTreePicker,
              {
                nodes: state.nodes || [],
                items: state.items || [],
                checked: parent,
                expanded: expanded,
                mode: 'single',
                onPick: setParent,
                onExpand: function (id) {
                  var next = {}
                  for (var k in expanded) if (expanded[k]) next[k] = true
                  if (next[id]) delete next[id]
                  else next[id] = true
                  setExpanded(next)
                },
                onToggle: function () {},
              },
            ),
          ),
          h('label', { className: 'rnv-imp-check' },
            h('input', {
              type: 'checkbox',
              checked: mergeNodes,
              onChange: function (e) { setMergeNodes(Boolean(e.target.checked)) },
            }),
            T(' 同名分组合并（不勾就是新建一套，可能出现两个一样名字的分组）'),
          ),
        ),
        conflicts.length
          ? h(
              'div',
              { className: 'rnv-imp-conflicts' },
              h(
                'div',
                { className: 'rnv-imp-chead' },
                h('span', null, T('这 ') + conflicts.length + T(' 条库里已经有了')),
                h('span', { className: 'rnv-imp-bulk' },
                  h('button', { className: 'rnv-clear', onClick: function () { decideAll('skip') } }, T('全跳过')),
                  h('button', { className: 'rnv-clear', onClick: function () { decideAll('overwrite') } }, T('全覆盖')),
                  h('button', { className: 'rnv-clear', onClick: function () { decideAll('rename') } }, T('全改名')),
                ),
              ),
              conflicts.map(function (c) {
                var how = decisions[c.docId] || 'skip'
                var where = c.conflict.withNodeId == null ? T('最外层') : (nodeName[String(c.conflict.withNodeId)] || T('（别处）'))
                return h(
                  'div',
                  { key: 'cf' + c.docId, className: 'rnv-impc', 'data-how': how },
                  h('div', { className: 'rnv-impc-t' }, c.title),
                  h('div', { className: 'rnv-impc-w' },
                    c.conflict.kind === 'dup-inside'
                      ? T('这份文件里本身就重复了一次')
                      : T('库里已有「') + c.conflict.withTitle + T('」，在「') + where + T('」里'),
                  ),
                  h(
                    'div',
                    { className: 'rnv-impc-act' },
                    h('button', { className: 'rnv-cbtn', 'data-on': how === 'skip' ? '1' : '0', onClick: function (id) { return function () { decide(id, 'skip') } }(c.docId) }, T('跳过')),
                    h('button', { className: 'rnv-cbtn', 'data-on': how === 'overwrite' ? '1' : '0', onClick: function (id) { return function () { decide(id, 'overwrite') } }(c.docId) }, T('覆盖')),
                    h('button', { className: 'rnv-cbtn', 'data-on': how === 'rename' ? '1' : '0', onClick: function (id) { return function () { decide(id, 'rename') } }(c.docId) }, T('改名新增')),
                  ),
                )
              }),
            )
          : null,
        !conflicts.length && clean.length
          ? h('p', { className: 'rnv-hintline' }, T('这 ') + clean.length + T(' 条库里没有，默认全都会加进来。'))
          : null,
        // 不撞车的那些默认全收，但一定要能勾掉其中几条：
        // 一次浏览器书签就是几百条，全量灌进左栏没人受得了，而「先导进来再一条条删」
        // 比「导入前挑一下」麻烦十倍。
        clean.length
          ? h(
              'div',
              { className: 'rnv-imp-clean' },
              h(
                'div',
                { className: 'rnv-imp-chead' },
                h('span', null, T('会新增 ') + (clean.length - skipCount) + T(' 条（可勾掉不要的）')),
                h('span', { className: 'rnv-imp-bulk' },
                  h('button', { className: 'rnv-clear', 'data-testid': 'imp-all', onClick: function () { skipClean(shownClean.map(function (x) { return x.docId }), false) } }, T('全要')),
                  h('button', { className: 'rnv-clear', 'data-testid': 'imp-none', onClick: function () { skipClean(shownClean.map(function (x) { return x.docId }), true) } }, T('全不要')),
                ),
              ),
              clean.length > 12
                ? h('input', {
                    className: 'rnv-input',
                    'data-testid': 'imp-clean-search',
                    placeholder: T('搜标题 / 地址…'),
                    value: cleanQuery,
                    onChange: function (e) { setCleanQuery(e.target.value) },
                  })
                : null,
              h(
                'div',
                { className: 'rnv-imp-clearlist' },
                shownClean.length
                  ? shownClean.slice(0, 300).map(function (c) {
                      var off = !!skipMap[c.docId]
                      return h(
                        'div',
                        {
                          key: 'cl' + c.docId,
                          className: 'rnv-exprow rnv-impc-clean',
                          'data-on': off ? '0' : '1',
                          onClick: function (id) { return function () { skipClean([id], !skipMap[id]) } }(c.docId),
                        },
                        h('span', { className: 'rnv-gtbox', 'data-on': off ? '0' : '1' }, off ? '' : '✓'),
                        h('span', { className: 'rnv-exprow-t' }, c.title),
                        h('span', { className: 'rnv-exprow-g' }, glyphOf(c.type)),
                      )
                    })
                  : h('div', { className: 'rnv-gtempty' }, T('没搜到「') + cleanQuery + T('」')),
              ),
            )
          : null,
        showOk
          ? h('div', { className: 'rnv-impshow' },
              clean.slice(0, 200).map(function (c) {
                return h('div', { key: 'ok' + c.docId, className: 'rnv-impok' }, '＋ ' + c.title)
              }),
            )
          : null,
        clean.length
          ? h('button', { className: 'rnv-clear', onClick: function () { setShowOk(!showOk) } },
              (showOk ? '▾' : '▸') + T(' 看看这 ') + clean.length + T(' 条会新增什么'))
          : null,
        h(
          'div',
          { className: 'rnv-imp-foot' },
          h('span', { className: 'rnv-expcount' },
            T('跳过 ') + countOf('skip') + T(' · 覆盖 ') + countOf('overwrite') + T(' · 改名 ') + countOf('rename') +
            T(' · 新增 ') + clean.length),
        ),
        h(
          'div',
          { className: 'rnv-dialog-foot' },
          h('button', { className: 'rnv-btn', onClick: props.onCancel }, T('取消')),
          h('button', { className: 'rnv-btn', 'data-primary': '1', disabled: busy, onClick: apply }, busy ? T('导入中…') : T('开始导入')),
        ),
      )
    }

    /* ---------------- 浏览器书签：挑 profile 直读 ---------------- */

    /**
     * 挑一个浏览器 profile，直接从它的 `Bookmarks` 文件读。
     *
     * 为什么值得单独做一个对话框：走「浏览器里导出 HTML → 切回面板 → 选文件」
     * 那条路，一个日常动作被拆成三次跨窗口。实测本机 Chrome Default 就有 404 条网址，
     * 这种体量下没人会每次同步都去导一遍 HTML。
     *
     * 面板里只做「挑哪个」和「挂在哪儿」两件事；读到的东西照样进导入向导 ——
     * 冲突同样逐条决定，不能因为来源是浏览器就绕过那一步。
     */
    function BrowserBookmarksDialog(props) {
      var scanSt = useState(null)
      var scan = scanSt[0]
      var setScan = scanSt[1]
      // 多选：每个浏览器账号是**一套独立书签**，很多人 Chrome 一个账号、
      // Edge 一个账号，两边都想要。原来只能一次一个，导完再点一次，
      // 而第二次导的分组会和第一次撞名 —— 所以这里必须能一次挑好几套。
      var pickSt = useState({})
      var pickedMap = pickSt[0]
      var setPickedMap = pickSt[1]
      var parentSt = useState('ROOT')
      var parent = parentSt[0]
      var setParent = parentSt[1]
      var busySt = useState(false)
      var busy = busySt[0]
      var setBusy = busySt[1]
      var errSt = useState('')
      var err = errSt[0]
      var setErr = errSt[1]

      function togglePick(file, on) {
        var next = {}
        for (var k in pickedMap) if (pickedMap[k]) next[k] = true
        if (on) next[file] = true
        else delete next[file]
        setPickedMap(next)
      }

      var picked = Object.keys(pickedMap).filter(function (k) { return pickedMap[k] })

      useEffect(function () {
        req('bookmarks/browsers')
          .then(function (r) {
            setScan(r)
            // 默认勾第一个 —— 列表按文件大小降序，第一份几乎总是最常用的那个。
            // 只勾一个：一进来就全勾上，点「读进来」会一口气塞进几百条重复。
            if (r && r.profiles && r.profiles.length) {
              var one = {}
              one[r.profiles[0].file] = true
              setPickedMap(one)
            }
          })
          .catch(function (e) { setErr(e.message) })
        return undefined
      }, [])

      function go() {
        if (!picked.length) return
        setBusy(true)
        setErr('')
        req('import/browser', {
          method: 'POST',
          body: { files: picked, withDoc: true, parentId: parent === 'ROOT' ? null : parent },
        })
          .then(function (r) {
            setBusy(false)
            if (!r.plan.counts.items) {
              setErr(r.parsed.skipped
                ? T('这份书签里有 ') + r.parsed.skipped + T(' 条，但都不是能打开的网址')
                : T('这个书签文件是空的'))
              return
            }
            props.onLoaded({
              doc: r.doc,
              plan: r.plan,
              bookmarkSummary: r.parsed,
              source: r.source,
              sources: r.sources,
            })
          })
          .catch(function (e) { setBusy(false); setErr(e.message) })
      }

      var profiles = (scan && scan.profiles) || []
      return h(
        Dialog,
        { title: T('从浏览器直接读书签'), label: T('从浏览器直接读书签'), wide: true, onSubmit: busy ? undefined : go, onCancel: props.onCancel },
        !scan
          ? h('div', { className: 'rnv-imp-sum' }, err || T('正在找这台机器上的浏览器…'))
          : profiles.length
            ? h(
                'div',
                null,
                h('div', { className: 'rnv-set-h' }, T('挑浏览器用户（可以多选）')),
                h('div', { className: 'rnv-set-note' },
                  T('直接读它自己的书签文件，不用先去浏览器里导出。这个文件我们只读不写。') +
                  (profiles.length > 1 ? T(' 想合并几套就勾几个，勾中的会一起读进来。') : '')),
                h(
                  'div',
                  { className: 'rnv-set-list', 'data-kind': 'profile' },
                  profiles.map(function (p) {
                    var on = !!pickedMap[p.file]
                    var who = p.profileName && p.profileName !== p.profile
                      ? p.profileName + T('（') + p.profile + T('）')
                      : p.profile
                    var size = p.bytes > 1024 ? Math.round(p.bytes / 1024) + ' KB' : p.bytes + ' B'
                    return h(
                      'button',
                      {
                        key: 'bp' + p.file,
                        className: 'rnv-set-row',
                        'data-kind': 'profile',
                        'data-on': on ? '1' : '0',
                        title: p.file,
                        onClick: function () { togglePick(p.file, !on) },
                      },
                      h('span', { className: 'rnv-set-tick' }, on ? '☑' : '☐'),
                      h('span', { className: 'rnv-set-name' }, p.profileName || p.profile),
                      h('span', { className: 'rnv-set-hint' },
                        p.browserLabel + ' · ' + who + ' · ' + size + (p.hasBackup ? T(' · 有备份') : '')),
                    )
                  }),
                ),
              )
            : h('div', { className: 'rnv-imp-sum' },
                err || T('这台机器上没找到浏览器的书签文件。Chromium 系（Chrome / Edge / Brave）的能直读；Firefox 请用「导入浏览器书签…」走 HTML。')),

        profiles.length
          ? h('div', { className: 'rnv-imp-opts' },
              h('div', { className: 'rnv-set-h' }, T('挂到哪个分组下')),
              h('div', { className: 'rnv-set-note' },
                T('不选就放最外层。书签里的目录会变成左栏分组，层级保留。')),
              h(GroupTreePicker, {
                nodes: (props.state && props.state.nodes) || [],
                items: (props.state && props.state.items) || [],
                mode: 'single',
                checked: parent,
                onPick: function (v) { setParent(v) },
              }),
            )
          : null,

        err && profiles.length ? h('div', { className: 'rnv-hintline' }, err) : null,
        h(
          'div',
          { className: 'rnv-dialog-foot' },
          h('span', { className: 'rnv-expcount', 'data-testid': 'bk-picked' },
            picked.length ? (picked.length > 1 ? T('已勾选 ') + picked.length + T(' 套书签') : '') : T('还没勾')),
          h('button', { className: 'rnv-btn', onClick: props.onCancel }, T('取消')),
          h('button', {
            className: 'rnv-btn',
            'data-primary': '1',
            disabled: busy || !picked.length,
            onClick: go,
          }, busy ? T('正在读…') : (picked.length > 1 ? T('把这 ') + picked.length + T(' 套读进来') : T('读进来看看'))),
        ),
      )
    }

    function Dialog(props) {
      // 这里是**真模态**：整块遮罩盖住面板，背后点不动。所以声明
      // role=dialog + aria-modal 是诚实的（workbench-hub 那个卸载确认区
      // 是行内展开、背后仍可用，那边就不该写 aria-modal）。
      var boxRef = useRef(null)
      var prevRef = useRef(null)

      // 焦点进出：打开时把焦点搬进对话框（键盘用户不用先 Tab 一圈），
      // 关掉时还给打开它的那个元素。只还 `isConnected` 的 —— 对话框常常
      // 是由一次会重绘的操作打开的，原按钮可能已经不在了。
      useEffect(function () {
        prevRef.current = document.activeElement
        var box = boxRef.current
        var first = box && box.querySelector('input, textarea, select, button, [tabindex]')
        if (first && typeof first.focus === 'function') first.focus()
        return function () {
          var back = prevRef.current
          prevRef.current = null
          if (back && back.isConnected && typeof back.focus === 'function') back.focus()
        }
      }, [])

      return h(
        'div',
        {
          className: 'rnv-mask',
          onMouseDown: function (e) {
            if (e.target === e.currentTarget && props.onCancel) props.onCancel()
          },
          // Enter 提交、Esc 取消。多行输入框里的 Enter 是换行，不能抢 ——
          // 备注是 textarea，抢了就没法写第二行。
          onKeyDown: function (e) {
            if (e.key === 'Escape' && props.onCancel) {
              e.preventDefault()
              props.onCancel()
              return
            }
            if (e.key !== 'Enter') return
            var tag = e.target && e.target.tagName
            if (tag === 'TEXTAREA') return
            if (e.shiftKey) return
            if (typeof props.onSubmit === 'function') {
              e.preventDefault()
              props.onSubmit()
            }
          },
        },
        h(
          'div',
          {
            className: 'rnv-dialog' + (props.wide ? ' rnv-dialog-wide' : ''),
            ref: boxRef,
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': props.label || T('对话框'),
          },
          props.children,
        ),
      )
    }

    function Field(props) {
      return h(
        'div',
        { className: 'rnv-field' },
        props.label ? h('label', null, props.label) : null,
        props.children,
      )
    }

    /* ---------------- 富文本编辑器 ---------------- */

    // 一组常用表情。和图标选择器同一个立场：不引词库，emoji 开箱就彩色，
    // 真找不到的还能直接从系统输入法（Win+句号）敲进输入框。
    var EMOJI_PRESETS = [
      '😀', '😄', '😁', '🙂', '😉', '😍', '🤔', '😅',
      '😂', '👍', '👎', '👌', '🙏', '💪', '👏', '🔥',
      '✅', '❌', '⚠️', '❓', '❗', '💡', '📌', '🔖',
      '⭐', '❤️', '🎯', '🚀', '⚡', '🎉', '🕐', '📅',
    ]

    /**
     * 文本条目的正文编辑器。
     *
     * 三条插入路径都收在这一个组件里（贴图 / 拖图 / 点按钮选图），
     * 因为它们最后都要走同一件事：把图存到后端、在正文里插一句
     * T('![说明](asset:xxx.png)')。分散写三遍必然会走歪 —— 比如只有粘贴
     * 那条支持多图、只有拖拽那条会问说明。
     *
     * **为什么是「分块」而不是一个大 textarea**：
     * 上一版把正文当纯文本编辑，图片在框里显示成
     * T('![粘贴的图](asset:76cd52f858661da6.png)') 那一行 —— 用户的原话是
     * 「图片需要展示在文本框，而不是展示这种」。所以正文按块切开：
     * 文字块是真的 textarea，图片块直接渲染成 <img>（带一句说明和删除按钮）。
     * 存进存档的仍然是那段 Markdown 语法，只是编辑时人看到的是图。
     *
     * 为什么不做成 contenteditable 富文本：真富文本要管光标、选区、
     * 撤销栈、粘贴净化，是个几千行的活；分块编辑拿到的是一样的观感，
     * 却还白拿每个 textarea 自己的撤销（Ctrl+Z）和输入法。
     */
    function RichEditor(props) {
      var taRefs = useRef({})
      // 光标记在哪个文字块的哪个位置。插图要按光标插（见 addImage），
      // 而重渲之后 textarea 会被替换，selectionStart 拿不到上一次的值。
      var focusRef = useRef(null)
      var busySt = useState(false)
      var busy = busySt[0]
      var setBusy = busySt[1]
      var errSt = useState('')
      var err = errSt[0]
      var setErr = errSt[1]
      var emoSt = useState(false)
      var emoOpen = emoSt[0]
      var setEmoOpen = emoSt[1]
      var dragSt2 = useState(false)
      var dragging = dragSt2[0]
      var setDragging = dragSt2[1]
      var blocks = richBlocks(props.value)

      function setBlocks(bs) {
        // 相邻的文字块合成一块：拆图之后容易留下两个空文字块，
        // 界面上就是两个紧挨着的输入框，看着像出了 bug。
        var merged = []
        for (var k = 0; k < bs.length; k += 1) {
          var b = bs[k]
          if (b.kind === 'text' && merged.length && merged[merged.length - 1].kind === 'text') {
            merged[merged.length - 1] = { kind: 'text', text: merged[merged.length - 1].text + b.text }
          } else {
            merged.push(b)
          }
        }
        props.onChange(joinBlocks(merged))
      }

      /** 某一文字块的输入框（拿光标位置用） */
      function taAt(i) {
        return taRefs.current ? taRefs.current['t' + i] : null
      }

      /** 在指定文字块的当前光标处插一段文本 */
      function insertInto(i, snippet) {
        var el = taAt(i)
        var text = blocks[i] && blocks[i].kind === 'text' ? blocks[i].text : ''
        var at = el && typeof el.selectionStart === 'number' ? el.selectionStart : text.length
        var end = el && typeof el.selectionEnd === 'number' ? el.selectionEnd : at
        var next = text.slice(0, at) + snippet + text.slice(end)
        var bs = blocks.slice()
        bs[i] = { kind: 'text', text: next }
        setBlocks(bs)
        setTimeout(function () {
          var again = taAt(i)
          if (!again) return
          try {
            var pos = at + snippet.length
            again.selectionStart = pos
            again.selectionEnd = pos
            again.focus()
          } catch (e) { /* 元素已经不在了，无所谓 */ }
        }, 0)
      }

      /** 表情：插在最后一块文字里（用户通常是在末尾写话） */
      function insertEmoji(em) {
        var lastText = -1
        for (var i = 0; i < blocks.length; i += 1) if (blocks[i].kind === 'text') lastText = i
        if (lastText < 0) {
          var bs = blocks.concat([{ kind: 'text', text: em }])
          setBlocks(bs)
          return
        }
        insertInto(lastText, em)
      }

      /**
       * 把一张图存进去，插在「光标所在的文字块」中间。
       *
       * 为什么要按光标拆：只有一个框的时候，图应该出现在你正在打字的那个位置，
       * 而不是永远跑到正文最后一行去 —— 后者在长文里等于「插完还得自己搬」。
       * 拿不到光标（没点过任何一个文字块）就追加到末尾。
       */
      function addImage(dataUrl, label) {
        setErr('')
        setBusy(true)
        req('asset', { method: 'POST', body: { dataUrl: dataUrl } })
          .then(function (r) {
            setBusy(false)
            if (!r || !r.name) { setErr((r && r.error) || T('这张图没存进去')); return }
            var alt = String(label || '').replace(/\.[^.]+$/, '').replace(/[\[\]\n]/g, ' ').trim()
            var bs = richBlocks(props.value)
            var f = focusRef.current || {}
            var at = typeof f.block === 'number' && bs[f.block] && bs[f.block].kind === 'text' ? f.block : -1
            var img = { kind: 'img', name: r.name, alt: alt, raw: '![' + alt + '](asset:' + r.name + ')' }
            if (at < 0) {
              // 没在打字：接在正文最后，图自成一块。
              // richBlocks 末尾永远是文字块；它还有内容就先补一个空块垫在
              // 后面再插图（否则图会插到那段文字前面去），已经是空的就直接插。
              var tail = bs[bs.length - 1]
              if (tail && tail.kind === 'text' && String(tail.text || '')) {
                bs.push({ kind: 'text', text: '' })
              }
              bs.splice(bs.length - 1, 0, img)
            } else {
              var text = String(bs[at].text || '')
              var caret = typeof f.caret === 'number' ? Math.min(Math.max(0, f.caret), text.length) : text.length
              // 图要自成一块，所以把光标那一段切成「前」「后」两段，图夹在中间；
              // 切出来的两段如果都没有内容，就不留空块（否则框里出现一个空的
              // 可点区域，光标会莫名其妙跳到那里）。
              var before = text.slice(0, caret)
              var after = text.slice(caret)
              var repl = []
              if (before) repl.push({ kind: 'text', text: before })
              repl.push(img)
              if (after) repl.push({ kind: 'text', text: after })
              bs.splice.apply(bs, [at, 1].concat(repl))
            }
            focusRef.current = null
            setBlocks(bs)
          })
          .catch(function (e) { setBusy(false); setErr(e.message) })
      }

      function removeImage(i) {
        var bs = blocks.slice()
        bs.splice(i, 1)
        setBlocks(bs)
      }

      function editAlt(i, v) {
        var b = blocks[i]
        if (!b || b.kind !== 'img') return
        var alt = String(v || '').replace(/[\[\]\n]/g, ' ')
        var bs = blocks.slice()
        bs[i] = { kind: 'img', name: b.name, alt: alt, raw: '![' + alt + '](asset:' + b.name + ')' }
        setBlocks(bs)
      }

      function onPaste(e) {
        var items = (e.clipboardData && e.clipboardData.items) || []
        var handled = false
        for (var i = 0; i < items.length; i += 1) {
          if (items[i].type && items[i].type.indexOf('image/') === 0) {
            var file = items[i].getAsFile()
            if (file) {
              handled = true
              var reader = new FileReader()
              reader.onload = function () { addImage(String(reader.result || ''), T('粘贴的图')) }
              reader.onerror = function () { setErr(T('这张图读不了')) }
              reader.readAsDataURL(file)
            }
          }
        }
        // 只有真的带图才吃掉默认粘贴；否则纯文字粘贴照常走浏览器自己的路径
        if (handled) e.preventDefault()
      }

      function onDrop(e) {
        var files = (e.dataTransfer && e.dataTransfer.files) || []
        if (!files.length) return
        e.preventDefault()
        setDragging(false)
        for (var i = 0; i < files.length; i += 1) {
          var f = files[i]
          if (!f.type || f.type.indexOf('image/') !== 0) continue
          var reader = new FileReader()
          reader.onload = function (fm) {
            return function () {
              // 用闭包把文件名带进来：onload 是异步的，直接用循环变量会全拿到最后一个
              addImage(String(fm.result || ''), f.name)
            }
          }(reader)
          reader.onerror = function () { setErr(T('这张图读不了')) }
          reader.readAsDataURL(f)
        }
      }

      var body = blocks.map(function (b, i) {
        if (b.kind === 'img') {
          return h('div', { key: 'b' + i, className: 'rnv-rblk rnv-rblk-img' },
            h(ZoomableImage, {
              className: 'rnv-rblk-pic',
              src: assetUrl(b.name),
              alt: b.alt || '',
              title: T('点一下看大图'),
            }),
            h('div', { className: 'rnv-rblk-bar' },
              h('input', {
                className: 'rnv-rblk-cap',
                value: b.alt || '',
                placeholder: T('这句图的说明（可留空）'),
                onChange: function (e) { editAlt(i, e.target.value) },
                onKeyDown: function (e) { e.stopPropagation() },
              }),
              h('button', {
                className: 'rnv-btn', type: 'button',
                title: T('从正文里去掉这张图'),
                onClick: function () { removeImage(i) },
              }, T('🗑 去掉')),
            ),
          )
        }
        var lines = String(b.text || '').split('\n').length
        return h('textarea', {
          key: 'b' + i,
          ref: function (el) {
            if (taRefs.current) taRefs.current['t' + i] = el
            if (!el) return
            // 高度跟着内容走：一个框里的两段文字之间不该出现滚动条。
            // 布局读不到（测试环境）就跳过，交给 CSS 兜底。
            try {
              el.style.height = 'auto'
              var need = el.scrollHeight
              if (need > 0) el.style.height = need + 'px'
            } catch (e) { /* 拿不到布局，无所谓 */ }
          },
          className: 'rnv-rich-ta rnv-rblk-ta',
          // 不写 rows：高度由上面的 ref 量出来，固定 rows 会让空行白白占地
          'data-drag': dragging ? '1' : '0',
          value: b.text || '',
          placeholder: i === 0 ? T('随便一段要随手复制的话，可以换行、插图、加表情') : '',
          onChange: function (e) {
            var bs = blocks.slice()
            bs[i] = { kind: 'text', text: e.target.value }
            focusRef.current = { block: i, caret: e.target.selectionStart }
            setBlocks(bs)
          },
          // 记住光标：插图要插在这里，而不是永远插到正文末尾
          onSelect: function (e) {
            if (e && e.target) focusRef.current = { block: i, caret: e.target.selectionStart }
          },
          onKeyUp: function (e) {
            if (e && e.target) focusRef.current = { block: i, caret: e.target.selectionStart }
          },
          onFocus: function (e) {
            if (e && e.target) focusRef.current = { block: i, caret: e.target.selectionStart }
          },
          onKeyDown: function (e) { e.stopPropagation() },
          onPaste: onPaste,
        })
      })

      return h(
        'div',
        { className: 'rnv-rich' },
        h('div', { className: 'rnv-rich-tools' },
          h('button', {
            className: 'rnv-btn', type: 'button', disabled: busy,
            title: T('选一张本地图片插进来（插在光标处）'),
            onClick: function () {
              pickImage(function (dataUrl, file) { addImage(dataUrl, file && file.name) }, function (e2) { setErr(e2.message) })
            },
          }, busy ? T('存图中…') : T('📷 插图')),
          h('button', {
            className: 'rnv-btn', type: 'button',
            title: T('插一个表情'),
            onClick: function () { setEmoOpen(!emoOpen) },
          }, emoOpen ? T('😀 收起') : T('😀 表情')),
          h('span', { className: 'rnv-rich-hint' }, T('图可以直接拖进来、或 Ctrl+V 粘贴')),
        ),
        emoOpen
          ? h('div', { className: 'rnv-emopanel' }, EMOJI_PRESETS.map(function (em) {
              return h('button', {
                key: em, className: 'rnv-iconbtn', type: 'button',
                onClick: function () { insertEmoji(em) },
                title: T('插入 ') + em,
              }, em)
            }))
          : null,
        // 整框一个边框：字和图在同一条流里，看起来就是「一个输入框」。
        // 拖图落在框里任意位置都算数（不只是落在某段文字上）。
        h('div', {
          className: 'rnv-rblocks',
          'data-drag': dragging ? '1' : '0',
          onDragOver: function (e) { e.preventDefault(); e.stopPropagation(); setDragging(true) },
          onDragLeave: function () { setDragging(false) },
          onDrop: onDrop,
        }, body),
        err ? h('div', { className: 'rnv-rich-err' }, err) : null,
      )
    }

    /* ---------------- 图标选择器 ---------------- */

    // 一组常用图标。不是穷举 —— 用户还能自己填（「也要可以我自己填」），
    // 填过的会通过 /learn 记进 settings.learned.icons，下次排在最前面。
    var ICON_PRESETS = [
      '📁', '📂', '🗂️', '📄', '📝', '📌', '🔖', '📚', '📖',
      '🌐', '🔗', '🔍', '💡', '🚀', '⚙️', '🛠️', '🔧', '🧰',
      '⌨️', '🖥️', '💻', '📱', '🎨', '🎬', '🎵', '🖼️', '📊',
      '📈', '🧪', '🧩', '🏠', '⭐', '✅', '❤️', '🔥', '⚡',
      '🗃️', '💾', '☁️', '🔒', '🧭', '🎯', '🍀', '🐳', '🐍',
    ]

    /**
     * 图标选择器：一排可点的 emoji + 一个自由输入框 + 最近用过的。
     *
     * 为什么不用图标库（FontAwesome / lucide 之类）：
     *   1) bundle 零依赖，引图标库要几十 KB 字体或几百个 svg
     *   2) 用户要的是「看得懂」，emoji 在 Windows/mac 上开箱就彩色
     *   3) 用户明确说了「也要可以我自己填」—— 输入框才是兜底
     */
    function IconPicker(props) {
      var st = useState(false)
      var open = st[0]
      var setOpen = st[1]
      var recent = props.recent || []

      function choose(ic) {
        props.onPick(ic)
        // 不自动收起：用户经常想连续挑几个对比一下。
        // 收起靠再点一次「收起」，或者点面板外面（父组件负责）。
      }

      return h(
        'div',
        { className: 'rnv-iconpick' },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
          // 输入框本身就是「自己填」的入口：直接敲 emoji 或任意文字都行。
          h('input', {
            className: 'rnv-icon-input',
            value: props.value || '',
            placeholder: T('图标'),
            maxLength: 8,
            onChange: function (e) { props.onPick(e.target.value) },
          }),
          h('button', { className: 'rnv-btn', onClick: function () { setOpen(!open) } }, open ? T('收起') : T('选图标')),
          props.value ? h('button', { className: 'rnv-btn', onClick: function () { props.onPick('') }, title: T('清掉图标') }, T('清除')) : null,
        ),
        open
          ? h(
              'div',
              { className: 'rnv-iconpanel' },
              recent.length
                ? h('div', null,
                    h('div', { className: 'rnv-iconpanel-h' }, T('最近用过')),
                    h('div', { className: 'rnv-iconrow' }, recent.map(function (ic) {
                      return h('button', {
                        key: 'r' + ic,
                        className: 'rnv-iconbtn',
                        'data-on': props.value === ic ? '1' : '0',
                        onClick: function () { choose(ic) },
                      }, ic)
                    })))
                : null,
              h('div', { className: 'rnv-iconpanel-h' }, T('常用（也可以直接在左边框里打任意字符）')),
              h('div', { className: 'rnv-iconrow' }, ICON_PRESETS.map(function (ic) {
                return h('button', {
                  key: ic,
                  className: 'rnv-iconbtn',
                  'data-on': props.value === ic ? '1' : '0',
                  onClick: function () { choose(ic) },
                }, ic)
              })),
            )
          : null,
      )
    }

    /* ---------------- 条目编辑器 ---------------- */

    function ItemEditor(props) {
      var isNew = !props.item
      var init = props.item || { type: 'url', title: '', target: '', tags: [], note: '' }
      var st = useState({
        type: init.type,
        title: init.title,
        target: init.target,
        note: init.note || '',
        tags: (init.tags || []).join(', '),
        pinned: Boolean(init.pinned),
      })
      var form = st[0]
      var setForm = st[1]
      var cands = useState({ loading: false, list: [] })
      var candList = cands[0]
      var setCands = cands[1]
      var picked = useState(null)
      var opener = picked[0]
      var setOpener = picked[1]
      var err = useState('')
      var setErr = err[1]
      var apps = useState({ loading: false, list: [] })
      var appList = apps[0]
      var setApps = apps[1]
      // 409 撞车时的那份信息：{id, title, where, error}
      //
      // 单独立一个 state 而不是复用 err：撞车要带「去看看」这种操作按钮，
      // 普通错误只有一行红字，两者在界面上分量不一样。
      var dupSt = useState(null)
      var dup = dupSt[0]
      var setDup = dupSt[1]
      var iconUse = useState(init.icon || '')
      var icon = iconUse[0]
      var setIcon = iconUse[1]
      // 编辑器里也有「选一个程序来打开」这条路（候选 chip / 🔧 挑打开程序）。
      // 它和右键菜单里那条是**同一个后果**：落库之后每次「打开」都用这个 exe
      // 以用户权限启动。所以两边都得先确认，不能只堵一边 ——
      // 只堵右键菜单等于「换个入口就绕过了」。
      //
      // 确认框不在这里自己画，而是通过 props.onAskOpener 交回 Panel 去弹：
      // Panel 的 confirmBox 渲染在**编辑器之后**，遮罩天然压在对话框上面；
      // 在这里再套一层 .rnv-mask 会落在 .rnv-dialog 的滚动容器里，
      // 位置和层叠都要另写一套。
      // 确认框：**只有编辑/新增对话框里才走这条**。
      //
      // 用户原话（m28759）：「不是每次选了程序都要提示设置为默认程序,只有
      // 编辑/新增的时候可以选默认程序,我选择程序只是这一次需要用这个程序打开」。
      // 所以这里问的必须是「设为默认」，而不是「就用它」—— 在编辑器里点选
      // 就等于在改这条资源的打开方式，这个后果会被保存，该问清楚。
      // 右键菜单那一路不经过这里，见 openOnce()：只影响这一次。
      function confirmOpener(cand, next) {
        if (typeof props.onAskOpener !== 'function') { if (next) next(); return }
        // 文案里刻意不把 `\n` 放进 T(...) 的键里：字典键要跟界面上逐个字符对齐，
        // 转义符混在键里最容易在翻译时错位。换行单独拼，键就是干净的一句话。
        props.onAskOpener({
          title: T('把「') + cand.label + T('」设为默认打开程序？'),
          text: T('保存后，这条资源每次「打开」都会用它。') + '\n' +
            T('程序：') + String(cand.cmd || T('(没有路径)')) +
            ((cand.args || []).length ? '\n' + T('参数：') + (cand.args || []).join(' ') : '') +
            '\n' + T('只想用一次就别在这里选 —— 直接右键「用其它程序打开」。'),
          okText: T('设为默认'),
          danger: true,
          onOk: function () { if (next) next() },
        })
      }
      // 归到哪个分组。新建时用调用点给的 nodeId（在哪一组点「＋ 添加」就进哪一组），
      // 编辑时用条目自己的 nodeId。
      //
      // 为什么这次做成可选：上一版是只读显示，理由是「归组靠左树拖拽更直观」。
      // 但用户拿到的实际反馈是「我只想改一下归组还得先把卡片拖过去」——
      // 尤其条目多的时候，找那张卡本身就要翻半天。所以两条路都留着：
      // 这里能直接选，列表里也照样能拖。默认值不变，不会「默默换组」。
      var groupUse = useState(isNew ? (props.nodeId == null ? 'ROOT' : String(props.nodeId)) : (init.nodeId == null ? 'ROOT' : String(init.nodeId)))
      var groupKey = groupUse[0]
      var setGroupKey = groupUse[1]
      var recentIcons = (props.state && props.state.settings && props.state.settings.learned && props.state.settings.learned.icons) || []

      // 分组下拉的选项：把树按「父 / 子」铺平，用缩进表示层级。
      // 不用 optgroup（嵌套层级用不了），也不做一个树形弹窗（这里只是选一个值）。
      function groupOptions() {
        var nodes = (props.state && props.state.nodes) || []
        var rows = [{ key: 'ROOT', label: T('（最外层）'), depth: 0 }]
        var kids = {}
        for (var i = 0; i < nodes.length; i += 1) {
          var p = nodes[i].parentId == null ? 'ROOT' : String(nodes[i].parentId)
          if (!kids[p]) kids[p] = []
          kids[p].push(nodes[i])
        }
        for (var g in kids) kids[g].sort(function (a, b) { return (a.order || 0) - (b.order || 0) })
        var guard = 0
        ;(function walk(parentKey, depth) {
          var list = kids[parentKey] || []
          for (var j = 0; j < list.length; j += 1) {
            if (guard > 500) return
            guard += 1
            var n = list[j]
            rows.push({ key: String(n.id), label: (n.icon ? n.icon + ' ' : '') + n.name, depth: depth + 1 })
            walk(String(n.id), depth + 1)
          }
        })('ROOT', 0)
        return rows
      }

      // 「应用」类型不该让人手抄 exe 路径。本机已经枚举好了（App Paths），
      // 这里直接给一份可点的清单。
      //
      // 但清单的**用途要分清**（用户原话：「目前只有应用类型的明细,才可以从
      // 已安装应用里选;我要所有可以选应用的地方,都要可以从已安装应用里选,
      // 或者挑打开程序」）：同一个清单，点下去的后果有两种 ——
      //   · 这条明细本身就是应用     → 挑的是「它是什么」，会改 target 和 type
      //   · 这条明细是文件/文件夹/网址 → 挑的是「用谁来打开」，只改打开程序
      // 所以请求里带 apps=1（问「本机装了哪些应用」），而不是按类型要候选 ——
      // 按类型算出来的候选天然有倾向（网址只给浏览器、文件夹只给编辑器），
      // 而「我知道要用哪个，让我自己挑」正好需要全部列出来。
      // mode 决定「挑中的程序」是拿去干什么的：
      //   opener -> 只当打开方式（上排「用已安装的应用打开」）
      //   target -> 这条资源本身就是那个程序（下排「挑应用」）
      // 两张清单长得一模一样，所以必须在状态里记住是从哪一行打开的，
      // 否则同一个点选动作会按「上排挑的」去解释「下排挑的」。
      function loadApps(mode) {
        var m = mode === 'target' ? 'target' : 'opener'
        setApps({ loading: true, list: [], mode: m })
        rawFetch('opener-candidates?apps=1')
          .then(function (r) { return r.json() })
          .then(function (j) { setApps({ loading: false, list: (j && j.candidates) || [], mode: m }) })
          .catch(function () { setApps({ loading: false, list: [], mode: m }) })
      }

      function pickApp(c) {
        // 下排「挑应用」：挑中的程序**就是这条资源本身** —— 类型变应用、路径变它。
        // 判据是「从哪个入口拿的清单」（appList.mode），不是 form.type：
        // 同一个清单，上排是从文件资源点「用已安装的应用打开」-> 选打开方式；
        // 下排是从「挑应用」点进来 -> 换掉这条资源本身。
        if (appList.mode === 'target') {
          setForm(Object.assign({}, form, {
            type: 'app',
            target: c.cmd,
            title: String(form.title || '').trim() ? form.title : c.label,
            // 资源本身就是程序了，再挂一个「用别的程序打开它」没有意义
            opener: null,
          }))
          setApps({ loading: false, list: [], mode: 'opener' })
          return
        }
        // 其它类型：挑的是「用它打开这条明细」。**绝不能顺手把 type 改成 app** ——
        // 那正是之前的 bug：想给一个 .md 指定 Typora，结果文件变成了「应用」。
        confirmOpener(c, function () {
          setOpener(c)
          setCands({ loading: false, list: [c].concat(candList.list.filter(function (x) { return x.cmd !== c.cmd })) })
          req('learn', { method: 'POST', body: { kind: 'opener', type: form.type, cmd: c.cmd, label: c.label } }).catch(function () {})
        })
        setApps({ loading: false, list: [], mode: 'opener' })
      }

      // 弹系统文件对话框自己挑。枚举清单一定不全（绿色版、刚装还没进
      // App Paths 的都会漏），所以必须留一条「我自己找」的路。
      var browsing = useState(false)
      var browseBusy = browsing[0]
      var setBrowseBusy = browsing[1]
      function browse(kind) {
        if (browseBusy) return
        setBrowseBusy(true)
        req('pick', { method: 'POST', body: { kind: kind } })
          .then(function (r) {
            setBrowseBusy(false)
            if (!r) return
            if (r.status === 'cancelled') return
            if (r.status !== 'picked' || !r.path) { setErr(r.error || T('没选到')); return }
            setErr('')
            // 类型由 host 判（它 stat 过真实路径），这里直接用。
            // 之前是「点挑文件就保留原类型」，于是「网址类型下挑本地文件 → 还是网址」，
            // 保存后打开必然失败 —— 这就是用户说的「功能有点定义不明确」。
            var picked = r.type || (kind === 'folder' ? 'folder' : kind === 'app' ? 'app' : 'file')
            setForm(Object.assign({}, form, {
              target: r.path,
              type: picked,
              // 标题还空着就顺手填上文件名，省得每次手打
              title: String(form.title || '').trim() ? form.title : (r.path.split(/[\\/]/).pop() || r.path),
            }))
            // 挑文件的路径本身不是「打开程序」，别记进 opener 桶 ——
            // 那会让下次的「用 XX 打开」候选里冒出一堆文档。
          })
          .catch(function (e) { setBrowseBusy(false); setErr(e.message) })
      }

      // 「用哪个程序打开」也能自己挑：挑完当本条资源的打开方式用，并记住。
      // 注意和上面 browse('app') 的区别：那个是「这条明细本身是个应用」，
      // 这个是「这条明细用某个应用打开」。混成一个按钮就是用户说的「定义不明确」。
      function browseOpener() {
        if (browseBusy) return
        setBrowseBusy(true)
        req('pick', { method: 'POST', body: { kind: 'app' } })
          .then(function (r) {
            setBrowseBusy(false)
            if (!r || r.status === 'cancelled') return
            if (r.status !== 'picked' || !r.path) { setErr(r.error || T('没选到')); return }
            var label = r.path.split(/[\\/]/).pop().replace(/\.exe$/i, '')
            var cand = { label: label, cmd: r.path, args: [] }
            // 挑完先问一句再算数：这一下点下去之后，每次「打开」都会用它。
            // 「先选上、保存时再问」也不行 —— 界面上此刻已经写着
            // 「将用 X 打开」，那时候再问等于问得太晚。
            confirmOpener(cand, function () {
              setOpener(cand)
              setCands({ loading: false, list: [cand].concat(candList.list.filter(function (x) { return x.cmd !== r.path })) })
              req('learn', { method: 'POST', body: { kind: 'opener', type: form.type, cmd: r.path, label: label } }).catch(function () {})
            })
          })
          .catch(function (e) { setBrowseBusy(false); setErr(e.message) })
      }

      function upd(k, v) {
        setForm(Object.assign({}, form, (function () { var o = {}; o[k] = v; return o })()))
      }

      function loadCands() {
        // 命令类型：候选是「用什么执行这段命令」，不是「用什么打开这个文件」。
        // 以前这里对 cmd 直接清空，于是这一格在界面上等于没有 —— 而命令的语法
        // 是绑定 shell 的（`set X=1` 只有 cmd 认，`$env:X=1` 只有 PowerShell 认），
        // 不给选就意味着写别的语法只会得到「不是内部或外部命令」。
        if (form.type === 'cmd') {
          setCands({ loading: true, list: [] })
          rawFetch('opener-candidates?shells=1')
            .then(function (r) { return r.json() })
            .then(function (j) { setCands({ loading: false, list: (j && j.candidates) || [] }) })
            .catch(function () { setCands({ loading: false, list: [] }) })
          return
        }
        if (form.type === 'text') { setCands({ loading: false, list: [] }); return }
        // 目录类型：候选是「能在这个目录里打开什么」—— 终端（cmd / PowerShell /
        // Git Bash / Windows Terminal / mac 的 Terminal）+ 编辑器/IDE + 资源管理器。
        //
        // 为什么不能沿用 type=folder 那条：那条回答的是「这个目录该用谁打开」，
        // 后端给的是编辑器和资源管理器，**没有终端**。用户原话（m27882）
        // 「如果是目录/项目,cmd窗口/powershell或者git-bash等…默认能打开路径的
        // 程序都需要先扫描出来」—— 终端才是他要在目录上用的东西。
        if (form.type === 'folder') {
          setCands({ loading: true, list: [] })
          rawFetch('opener-candidates?dirs=1')
            .then(function (r) { return r.json() })
            .then(function (j) { setCands({ loading: false, list: (j && j.candidates) || [] }) })
            .catch(function () { setCands({ loading: false, list: [] }) })
          return
        }
        setCands({ loading: true, list: [] })
        rawFetch('opener-candidates?type=' + encodeURIComponent(form.type) + '&target=' + encodeURIComponent(form.target || ''))
          .then(function (r) { return r.json() })
          .then(function (j) { setCands({ loading: false, list: (j && j.candidates) || [] }) })
          .catch(function () { setCands({ loading: false, list: [] }) })
      }

      // force=true 是「我知道，还是再存一条」—— 撞车面板上那个按钮走这里。
      function save(force) {
        if (!form.target.trim() && form.type !== 'text') { setErr(T('目标不能为空')); return }
        var body = {
          type: form.type,
          title: form.title.trim() || form.target.trim(),
          target: form.target,
          note: form.note,
          tags: form.tags,
          pinned: form.pinned,
          icon: icon,
          // 用选择器里的值，不用 props.nodeId —— 用户可能在弹窗里换了组。
          // 'ROOT' 要还原成 null（后端约定：null = 最外层）。
          nodeId: groupKey === 'ROOT' ? null : groupKey,
        }
        if (force) body.force = true
        if (opener) {
          body.openers = [opener]
          body.openerIndex = 0
        }
        var p = props.item ? req('item', { method: 'POST', body: Object.assign({ id: props.item.id }, body) }) : req('item', { method: 'POST', body: body })
        p.then(function (next) {
          if (icon) req('learn', { method: 'POST', body: { kind: 'icon', icon: icon } }).catch(function () {})
          props.onSaved(next)
        }).catch(function (e) {
          // 409 = 库里已经有一条「类型 + 目标」相同的。
          //
          // 这里刻意**不**自动合并、也不自动覆盖：用户可能是想给同一个目录
          // 建第二个入口（比如在两处各放一份），也可能只是手滑。猜错任何一种
          // 都会让数据变得不是他想要的，所以把选择交回去 —— 但要给足信息：
          // 已经在哪个分组、标题叫什么。
          if (e && e.status === 409) {
            var dup = (e.data && e.data.duplicate) || null
            var where = dup ? nodeNameOf(props.state, dup.nodeId) : ''
            setDup({ id: dup && dup.id, title: (dup && dup.title) || '', where: where, error: e.message })
            return
          }
          setErr(e.message)
        })
      }

      return h(
        Dialog,
        { onCancel: props.onCancel, onSubmit: save },
        h('h4', null, isNew ? T('新增资源') : T('编辑资源')),
        h(
          Field,
          { label: T('类型') },
          h(
            'select',
            { value: form.type, onChange: function (e) { upd('type', e.target.value) } },
            TYPES.map(function (t) { return h('option', { key: t.v, value: t.v }, t.glyph + ' ' + t.label) }),
          ),
        ),
        h(
          Field,
          { label: form.type === 'url' ? T('网址') : form.type === 'text' ? T('文本内容') : form.type === 'cmd' ? T('命令') : T('路径') },
          form.type === 'text'
            ? h(RichEditor, {
                value: form.target,
                onChange: function (v) { upd('target', v) },
                state: props.state,
              })
            // 命令类型必须能换行：一段命令经常是两三行（`cd /d D:\x` 然后
            // `npm run dev`）。用户原话（m41929）：「命令类型也要支持换行的
            // 多行命令之类哈」。原来这里是单行 input，换行根本敲不进去 ——
            // 回车被当成「确认」，命令只能写一行。
            //
            // 用 textarea 而不是复用 RichEditor：命令是纯文本，不需要插图/表情，
            // 多那套会把 `\n` 和富文本块纠缠在一起。
            : form.type === 'cmd'
              ? h('textarea', {
                  className: 'rnv-cmdtext',
                  value: form.target,
                  rows: 4,
                  spellCheck: false,
                  autoFocus: true,
                  // 命令区分大小写、不要自动大写/纠错，手机上尤其明显
                  autoCapitalize: 'off',
                  autoCorrect: 'off',
                  placeholder: 'cd /d D:\\…\nnpm run dev',
                  onChange: function (e) { upd('target', e.target.value) },
                })
              : h('input', {
                  value: form.target,
                  autoFocus: true,
                  placeholder: form.type === 'url' ? 'https://…' : 'D:\\…',
                  onChange: function (e) { upd('target', e.target.value) },
                }),
        ),
        form.type === 'cmd'
          ? h('div', { className: 'rnv-cmdhint' },
              T('多行命令会按你选的终端一次性交给它执行（cmd 下逐行执行、失败即停）'))
          : null,
        h(Field, { label: T('显示名称（留空就用上面的目标）') }, h('input', { value: form.title, onChange: function (e) { upd('title', e.target.value) } })),
        // 分组只读显示，不给选。
        //
        // 归组：可以直接选，也可以保存后在列表里拖着卡片换组 —— 两条路都留着。
        // 上一版这里只是只读显示（理由：拖拽更直观），但用户的实际反馈是
        // 「只想改个归组还得先把卡片拖过去」，条目一多就找不到那张卡了。
        h(Field, { label: T('放进哪个分组（也可以在列表里拖）') },
          h('div', { className: 'rnv-groupnow' },
            h('select', {
              className: 'rnv-groupsel',
              value: groupKey,
              onChange: function (e) { setGroupKey(e.target.value) },
            }, groupOptions().map(function (o) {
              // 用全角空格缩进：select 的 option 里没法用 CSS padding 表达层级
              return h('option', { key: o.key, value: o.key }, (o.depth ? '　'.repeat(o.depth) : '') + o.label)
            })),
            groupKey === 'ROOT' ? null : h('span', { className: 'rnv-groupnow-hint' }, T('也可以在列表里拖动卡片换组')),
          ),
        ),
        h(Field, { label: T('图标') }, h(IconPicker, {
          value: icon,
          recent: recentIcons.map(function (x) { return x.icon }),
          onPick: function (v) { setIcon(v) },
        })),
        // 标签：能直接打（逗号分隔），也能从「库里已经用过的」里点一下加进来。
        // 和图标/打开程序同一套思路 —— 用户自己的东西应该能点，不该背拼写。
        h(Field, { label: T('标签（逗号分隔，也可以点下面已用过的）') },
          h('input', { value: form.tags, placeholder: T('开发, 参考'), onChange: function (e) { upd('tags', e.target.value) } }),
          (function () {
            var used = ((props.state && props.state.tags) || []).map(function (t) { return t.tag })
            var mine = String(form.tags || '').split(',').map(function (x) { return x.trim() }).filter(Boolean)
            var rest = used.filter(function (t) { return mine.indexOf(t) < 0 })
            if (!rest.length) return null
            return h('div', { className: 'rnv-tagpick' },
              h('span', { className: 'rnv-tagpick-h' }, T('库里用过的：')),
              rest.slice(0, 20).map(function (t) {
                return h('button', {
                  key: t, className: 'rnv-chip', 'data-kind': 'tag',
                  title: T('点一下加进这条资源的标签'),
                  onClick: function () { upd('tags', mine.concat([t]).join(', ')) },
                }, '#' + t)
              }),
            )
          })(),
        ),
        h(Field, { label: T('备注') }, h('textarea', { value: form.note, onChange: function (e) { upd('note', e.target.value) } })),
        h('label', { style: { fontSize: 11, display: 'flex', alignItems: 'center', gap: 4 } },
          h('input', { type: 'checkbox', checked: form.pinned, onChange: function (e) { upd('pinned', e.target.checked) } }),
          T('置顶')),
        // 两排按钮语义完全不同，**必须分排**（用户原话：「下面一排挑选的话,应该是
        // 指我选择一个具体的文件/文件夹/应用/打开程序作为这条资源」）：
        //   上排 3 个 = 用哪个程序打开它 —— 类型和路径都不动
        //   下排 4 个 = 这条资源本身是什么 —— 类型和路径一起换
        // 混在一排时「挑打开程序」落在下排，读起来就是「挑一个程序当资源」，
        // 而它实际只改打开方式，这正是那次「逻辑有点混乱」的根因。
        h(
          'div',
          { className: 'rnv-row-tools', 'data-testid': 'row-opener' },
          // 命令类型的这一排说的是「谁执行这段命令」，不是「用什么打开它」——
          // 文案必须跟着变，否则用户会以为选了之后会弹出一个编辑器。
          h('span', { className: 'rnv-row-tools-h' }, form.type === 'cmd' ? T('用哪个终端执行它') : T('用哪个程序打开它')),
          h('button', { className: 'rnv-btn', onClick: loadCands, 'data-testid': 'btn-cands' },
            candList.loading ? T('查找中…') : form.type === 'cmd' ? T('可选终端') : T('可选打开程序')),
          // 「从已安装应用里选」对任何类型都要在（用户原话：「我要所有可以选应用
          // 的地方,都要可以从已安装应用里选」）。这一排只选「用谁打开」。
          //
          // 命令类型除外：那里要的是会执行命令的终端，应用清单里绝大多数程序
          // 拿到一段命令文本只会忽略或报错（服务端 shellCandidates 就是按
          // 「能不能接命令」筛的，这里保持同一份判断）。
          form.type === 'cmd'
            ? null
            : h(
                'button',
                { className: 'rnv-btn', onClick: function () { loadApps('opener') }, 'data-testid': 'btn-apps' },
                appList.loading && appList.mode === 'opener' ? T('读取中…') : T('用已安装的应用打开'),
              ),
          // 「自己找」：枚举清单一定不全。挑完会顺手记进 learned，
          // 下次同一类型的候选里就能直接点到。
          browseBusy
            ? h('span', { style: { fontSize: 11, opacity: 0.6 } }, T('等对话框…'))
            : h(
                'button',
                { className: 'rnv-btn', onClick: browseOpener, 'data-testid': 'btn-browse-opener', title: T('弹出系统对话框自己找一个程序，只作这条资源的打开方式') },
                T('指定程序目录打开'),
              ),
        ),
        h(
          'div',
          { className: 'rnv-row-tools', 'data-testid': 'row-target' },
          h('span', { className: 'rnv-row-tools-h' }, T('这条资源本身是什么')),
          h('button', { className: 'rnv-btn', onClick: function () { browse('file') }, 'data-testid': 'btn-target-file', title: T('打开系统文件对话框挑一个文件，这条资源就变成它') }, T('📂 挑文件')),
          h('button', { className: 'rnv-btn', onClick: function () { browse('folder') }, 'data-testid': 'btn-target-folder', title: T('打开系统对话框挑一个文件夹，这条资源就变成它') }, T('📁 挑文件夹')),
          // 下排「挑应用」走已安装应用清单（用户原话：「挑应用需要调整一下,选择
          // 之后动作和用已安装应用打开的动作一样,是选已经安装的应用」），
          // 但挑中的那个**就是这条资源本身** —— 与上排那个按钮同一份清单、两种后果。
          h(
            'button',
            { className: 'rnv-btn', onClick: function () { loadApps('target') }, 'data-testid': 'btn-app-target' },
            appList.loading && appList.mode === 'target' ? T('读取中…') : T('🚀 挑应用'),
          ),
          h('button', { className: 'rnv-btn', onClick: function () { browse('app') }, 'data-testid': 'btn-app-path', title: T('自己找一个程序/exe，这条资源就变成它（类型变成「应用」）') }, T('🔧 挑打开程序')),
        ),
        candList.list.length
          ? h(
              'div',
              { style: { display: 'flex', gap: 4, flexWrap: 'wrap', maxHeight: 92, overflow: 'auto' } },
              candList.list.map(function (c, i) {
                var on = opener && opener.cmd === c.cmd
                return h(
                  'button',
                  {
                    key: c.cmd + i,
                    className: 'rnv-chip',
                    'data-on': on ? '1' : '0',
                    title: on ? T('点一下取消指定') : T('以后都用它打开（会先确认）'),
                    // 取消指定不需要确认（把权限收回来）；指定才需要。
                    onClick: function () {
                      if (on) { setOpener(null); return }
                      confirmOpener(c, function () { setOpener(c) })
                    },
                  },
                  c.label,
                )
              }),
            )
          : null,
        appList.list.length
          ? h(
              'div',
              { className: 'rnv-applist', 'data-testid': 'applist', 'data-mode': appList.mode || 'opener' },
              // 两种用途的说明必须分开写：同一个清单点下去，上排是「用它打开这条」，
              // 下排是「这条资源就是它」。只说「点一个就用它」的话，用户给 .md
              // 挑 Typora 时会以为文件内容被换掉了。
              h(
                'div',
                { className: 'rnv-applist-h' },
                appList.mode === 'target'
                  ? T('点一个，这条资源就变成它（共 ') + appList.list.length + T(' 个已安装应用）')
                  : T('点一个就用它打开这条（共 ') + appList.list.length + T(' 个已安装应用，会先问你一句）'),
              ),
              appList.list.map(function (c, i) {
                return h('button', { key: c.cmd + i, className: 'rnv-chip', onClick: function () { pickApp(c) }, title: c.cmd }, c.label)
              }),
            )
          : null,
        opener ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary,#999)' } }, T('将用 ') + opener.label + T(' 打开')) : null,
        // 撞车提示：库里已经有一条「同类型 + 同目标」的。
        // 给两个出口而不是替用户决定，理由见 save() 里的注释。
        dup
          ? h(
              'div',
              { className: 'rnv-dup' },
              h('div', { className: 'rnv-dup-h' }, T('库里已经有一条一样的了')),
              h('div', { className: 'rnv-dup-body' }, (dup.title || T('(没有标题)')) + (dup.where ? T('　在「') + dup.where + T('」') : '')),
              h(
                'div',
                { className: 'rnv-dup-actions' },
                dup.id
                  ? h('button', { className: 'rnv-btn', onClick: function () { props.onShowDup(dup.id) } }, T('去看看那条'))
                  : null,
                h('button', { className: 'rnv-btn', onClick: function () { save(true) } }, T('还是再存一条')),
              ),
            )
          : null,
        err[0] ? h('div', { style: { color: '#e5484d', fontSize: 11 } }, err[0]) : null,
        h(
          'div',
          { className: 'rnv-dialog-foot' },
          h('button', { className: 'rnv-btn', onClick: props.onCancel }, T('取消')),
          // 注意不能直接写 onClick: save —— 事件对象会当成 force 传进去，
          // 那第一次保存就永远跳过了查重。
          h('button', { className: 'rnv-btn', 'data-primary': '1', onClick: function () { save(false) } }, T('保存')),
        ),
      )
    }

    /* ---------------- 分组编辑器 ---------------- */

    function NodeEditor(props) {
      var st = useState({ name: props.node ? props.node.name : '', icon: props.node ? props.node.icon || '' : '', note: props.node ? props.node.note || '' : '' })
      var form = st[0]
      var setForm = st[1]
      var err = useState('')
      var setErr = err[1]
      var recentIcons = (props.state && props.state.settings && props.state.settings.learned && props.state.settings.learned.icons) || []
      function save() {
        if (!form.name.trim()) { setErr(T('分组名不能为空')); return }
        var body = { name: form.name, icon: form.icon, note: form.note }
        if (props.node) body.id = props.node.id
        else body.parentId = props.parentId
        req('node', { method: 'POST', body: body })
          .then(function (next) {
            // 用了图标就记一笔，下次排前面
            if (form.icon) req('learn', { method: 'POST', body: { kind: 'icon', icon: form.icon } }).catch(function () {})
            props.onSaved(next)
          })
          .catch(function (e) { setErr(e.message) })
      }
      return h(
        Dialog,
        { onCancel: props.onCancel, onSubmit: save },
        h('h4', null, props.node ? T('重命名分组') : T('新建分组')),
        h(Field, { label: T('分组名') }, h('input', { autoFocus: true, value: form.name, onChange: function (e) { setForm(Object.assign({}, form, { name: e.target.value })) } })),
        h(Field, { label: T('图标') }, h(IconPicker, {
          value: form.icon,
          recent: recentIcons.map(function (x) { return x.icon }),
          onPick: function (v) { setForm(Object.assign({}, form, { icon: v })) },
        })),
        err[0] ? h('div', { style: { color: '#e5484d', fontSize: 11 } }, err[0]) : null,
        h(
          'div',
          { className: 'rnv-dialog-foot' },
          h('button', { className: 'rnv-btn', onClick: props.onCancel }, T('取消')),
          h('button', { className: 'rnv-btn', 'data-primary': '1', onClick: save }, T('保存')),
        ),
      )
    }

    /* ---------------- 主面板 ---------------- */

    function Panel() {
      useStyles()

      // 语言在第一帧就要算对：这一帧所有 T() 都包好了。
      // 放到最后算的后果是「卡片标题英文、按钮中文」，一个人都看不下去。
      var langTickRes = useState(0)
      var langTick = langTickRes[0]
      var setLangTick = langTickRes[1]

      var st = useState(null) // 服务端 state
      var setState = st[1]
      var s = st[0]

      // 存档是语言的唯一来源。s 还没回来时沿用上一次的偏好 ——
      // 否则「先按中文画一帧、数据到了再切英文」，眼睛会看到闪一下。
      if (s && s.settings && typeof s.settings.lang === 'string') LANG_PREF = s.settings.lang

      // 这一帧用哪种语言。纯计算：只改模块级的 CUR_LANG，
      // 不通知别人（通知会引起重画循环，那条路走 watchLang）。
      var wantLang = resolveLang(LANG_PREF, systemLang())
      if (wantLang !== LANG_NOW) {
        LANG_NOW = wantLang
        applyLang(wantLang)
      }
      var err0 = useState('')
      var setErr = err0[1]
      var toastSt = useState('')
      var toast = toastSt[0]
      var setToast = toastSt[1]
      var qSt = useState('')
      var q = qSt[0]
      var setQ = qSt[1]
      var nodeSt = useState('*') // '*' 全部
      var selNodeLocal = nodeSt[0]
      var setSelNodeLocal = nodeSt[1]
      // 左栏停在哪一组，跟着存档走。
      //
      // 面板是嵌在 DSH 主界面里的一个槽位：用户切去别的页面再切回来，
      // 组件是原地重建的（不是浏览器刷新），所有 useState 都回到初始值。
      // 不存的话每次回来都跳回「全部资源」，层级一深就得重新点一遍。
      //
      // nodeTouched：用户自己点过左栏没有。点过之后以本地为准（点了立刻要
      // 有反馈，不能等请求回来）；没点过就读存档 —— 于是「重建」和「用户操作」
      // 这两条来源不会打架。
      var nodeTouched = useRef(false)
      var savedNode = lastNodeToSel(s && s.settings ? s.settings.lastNode : null)
      // 存档里记的分组可能已经不在了（别处删的、从备份替换过整库）。存档读盘时
      // host 会兜底改回 '*'，但那要等下一次冷启动；内存里这份可能还是旧 id，
      // 照用就会出现「左栏一行都不高亮、内容却是空的」—— 看起来像面板坏了。
      if (savedNode && savedNode !== '*' && s && Array.isArray(s.nodes)) {
        var stillThere = false
        for (var gi = 0; gi < s.nodes.length; gi += 1) if (s.nodes[gi].id === savedNode) stillThere = true
        if (!stillThere) savedNode = '*'
      }
      var selNode = nodeTouched.current ? selNodeLocal : savedNode
      // 点左栏 = 立刻切换 + 记进存档（不防抖：点分组不像连点折叠那样成串，
      // 而且要多记一次「上次停在哪」，防抖反而会把最后一次丢掉）。
      function setSelNode(sel) {
        nodeTouched.current = true
        setSelNodeLocal(sel)
        req('settings', { method: 'POST', body: { lastNode: selToLastNode(sel) } }).catch(function () {})
      }
      var tagSt = useState([])
      var selTags = tagSt[0]
      var setSelTags = tagSt[1]
      var typeSt = useState([])
      var selTypes = typeSt[0]
      var setSelTypes = typeSt[1]
      var editorSt = useState(null) // {item?, nodeId}
      var editor = editorSt[0]
      var setEditor = editorSt[1]
      var nodeEdSt = useState(null)
      var nodeEd = nodeEdSt[0]
      var setNodeEd = nodeEdSt[1]
      var menuSt = useState(null) // {item, x, y, cands, loading}
      var menu = menuSt[0]
      var setMenu = menuSt[1]
      var probeSt = useState({})
      var probes = probeSt[0]
      var setProbes = probeSt[1]
      // 左栏分组搜索。层级深了之后「滚半天找不到那个分组」比「列表太长」更烦，
      // 所以分组本身也要能直接搜 —— 不受层级折叠影响，命中就自动铺出祖先链。
      var nodeQSt = useState('')
      var nodeQ = nodeQSt[0]
      var setNodeQ = nodeQSt[1]
      var collapsedSt = useState(null) // null = 还没动过，用存档里的
      var collapsedLocal = collapsedSt[0]
      var setCollapsedLocal = collapsedSt[1]
      var collapseTimer = useRef(0)
      // 折叠状态跟着存档走：重开面板整棵树全展开的话，层级一深就得重新折一遍。
      // 本地先改（点了立刻有反馈），250ms 防抖后写盘，避免连点一串全展开/全折叠时
      // 发几十个请求。
      var collapsed = collapsedLocal || ((s && s.settings && s.settings.collapsed) || {})
      function setCollapsed(next) {
        setCollapsedLocal(next)
        var keep = {}
        Object.keys(next || {}).forEach(function (k) { if (next[k]) keep[k] = true })
        if (collapseTimer.current) clearTimeout(collapseTimer.current)
        collapseTimer.current = setTimeout(function () {
          req('settings', { method: 'POST', body: { collapsed: keep } })
            .then(function (j) { if (j && j.items) setState(j) })
            .catch(function () {})
        }, 250)
      }
      // meta 只拿一次：里面有真实的平台和 state.json 路径。
      // 之前这里写的是字面量 '%DSH_HOME%\resource-nav\state.json'，
      // 界面上原样显示出来，用户看着像没渲染完 —— 现在改成后端报的真实路径。
      var metaSt = useState(null)
      var meta = metaSt[0]
      var setMeta = metaSt[1]

      var applyState = useCallback(function (next) {
        if (next && next.items) setState(next)
      }, [])

      var reload = useCallback(function () {
        req('state').then(applyState).catch(function (e) { setErr(e.message) })
      }, [applyState])

      useEffect(function () { reload() }, [reload])

      useEffect(function () {
        req('meta').then(function (j) { if (j) setMeta(j) }).catch(function () {})
      }, [])

      // 探活：条目换了一批再问，避免每次渲染都打请求
      var itemIds = s ? s.items.map(function (x) { return x.id }).join(',') : ''
      useEffect(function () {
        if (!s || !s.items.length) return
        var ids = s.items.filter(function (x) { return x.type !== 'url' && x.type !== 'text' && x.type !== 'cmd' }).map(function (x) { return x.id })
        if (!ids.length) return
        req('probe', { method: 'POST', body: { ids: ids } })
          .then(function (j) { setProbes((j && j.exists) || {}) })
          .catch(function () {})
      }, [itemIds])

      function flash(msg) {
        setToast(msg)
        setTimeout(function () { setToast('') }, 1800)
      }

      // 排序偏好跟着存档走（和 view 一样）：用户选了「最近」就是想一直这么看，
      // 重开面板又跳回手动顺序会让人以为按钮没生效。
      var sortMode = (s && s.settings && s.settings.sort) || 'order'

      var visible = useMemo(function () {
        if (!s) return []
        var needle = q.trim().toLowerCase()
        var scope = null
        if (selNode === '*') scope = null
        // 「未分组」= nodeId 为 null 的那批。
        //
        // 这里曾经写成 scope = [null]，而下面按 scope[owner] 查表 ——
        // 数组的 [null] 是 arr['null']，永远 undefined，于是点进「未分组」
        // 一条也看不见，可左栏明明显示着条数。用对象、键固定成 ROOTKEY。
        else if (selNode === null) { scope = {}; scope[ROOTKEY] = 1 }
        else {
          // 含子分组：把后代 id 也放进来
          var set = { }
          set[selNode] = 1
          var changed = true
          while (changed) {
            changed = false
            for (var i = 0; i < s.nodes.length; i++) {
              var n = s.nodes[i]
              if (n.parentId && set[n.parentId] && !set[n.id]) { set[n.id] = 1; changed = true }
            }
          }
          scope = set
        }
        return s.items
          .filter(function (it) {
            if (selTypes.length && selTypes.indexOf(it.type) < 0) return false
            if (scope && !scope[it.nodeId == null ? ROOTKEY : it.nodeId]) return false
            if (selTags.length) {
              var own = it.tags || []
              var hit = false
              for (var t = 0; t < selTags.length; t++) if (own.indexOf(selTags[t]) >= 0) { hit = true; break }
              if (!hit) return false
            }
            if (needle) {
              var hay = [it.title, it.target, it.note, (it.tags || []).join(' '), labelOf(it.type)].join('\n').toLowerCase()
              var words = needle.split(/\s+/)
              for (var w = 0; w < words.length; w++) if (words[w] && hay.indexOf(words[w]) < 0) return false
            }
            return true
          })
          .sort(function (a, b) {
            if (sortMode === 'recent') {
              // 「最近打开」：置顶最前，然后打开次数多的在前，次数相同看最后打开时间。
              //
              // 为什么不纯按 lastOpenedAt：今天随手点开的 10 个一次性链接会把
              // 常驻的「项目目录」挤到第二屏去 —— 那正好和这张面板的用途相反。
              // 次数相同才看时间；从没打开过的（0 次）自然沉底，
              // 而且仍然按手动顺序排，第一次切过来不会看到一堆乱序。
              var pa = a.pinned ? 1 : 0, pb = b.pinned ? 1 : 0
              if (pa !== pb) return pb - pa
              var ca = typeof a.openCount === 'number' ? a.openCount : 0
              var cb = typeof b.openCount === 'number' ? b.openCount : 0
              if (ca !== cb) return cb - ca
              var ta = String(a.lastOpenedAt || ''), tb = String(b.lastOpenedAt || '')
              if (ta !== tb) return ta < tb ? 1 : -1
            }
            // 「手动顺序」就是纯 order，**不把置顶提到前面**。
            //
            // 之前这里无条件是 pinned 优先，于是置顶的那几条永远浮在最前：
            // 用户把它们往下拖，屏幕纹丝不动 —— 反馈是「顺序随机、拖了没用」。
            // 置顶现在的含义只保留在「最近打开」视图和「只看置顶」筛选里，
            // 手动视图则完全按你拖出来的位置摆，所见即所得。
            // 这条必须和下面 sibsByGroup 的排序一致，否则「拖到眼前第二张」
            // 会被算成另一个下标，落盘后又跳回去 —— 那才是真正的随机感。
            return (a.order || 0) - (b.order || 0)
          })
      }, [s, q, selNode, selTags, selTypes, sortMode])

      // 每条资源属于哪个分组，统一成一个字符串 key（根层 == 'ROOT'）。
      // 存档里 null / undefined / 'ROOT' 三种写法都见过，直接比较会漏判。
      function groupKeyOfIt(it) {
        var k = it && it.nodeId
        return k === null || k === undefined || k === '' ? 'ROOT' : String(k)
      }

      function nodeIdOfKey(k) { return k === 'ROOT' ? null : k }

      // 每个分组的**完整**顺序，不受搜索 / 标签 / 类型筛选影响。
      //
      // 为什么不能用 visible：用户搜了两个字节再拖一下，reorder 会拿「筛过的
      // 子集」去重写这一层的 order —— 没显示出来的那些全被挤到后面，搜一次就把
      // 整理好的目录搅乱了。排序必须基于整层。
      var sibsByGroup = useMemo(function () {
        var out = {}
        var all = (s && s.items) || []
        for (var i = 0; i < all.length; i += 1) {
          var k = groupKeyOfIt(all[i])
          if (!out[k]) out[k] = []
          out[k].push(all[i])
        }
        for (var g in out) {
          // 只按 order 排（不把置顶提到前面）：后端 reorder 是按「数组下标」
          // 重写 order 的，拿一个置顶重排过的数组去提交，落盘顺序会和眼前不一致。
          out[g].sort(function (a, b) { return (a.order || 0) - (b.order || 0) })
        }
        return out
      }, [s])

      function sibIdsOf(key) {
        return (sibsByGroup[key] || []).map(function (x) { return x.id })
      }

      // 允许拖的条数下限：一条也要能拖 —— 一条也能被拖到别的分组里去。
      //
      // 「最近打开」视图下仍然允许拖，但只能拖进别的分组：那里的上下位置是
      // 打开次数算出来的，不是用户摆的，允许同组换位会让屏幕和落盘立刻打架。
      // 同组换位在 dropItemOn 里被拦下并给出提示。
      var canDragItems = visible.length > 0

      function openItem(item, openerIndex) {
        req('open', { method: 'POST', body: { id: item.id, openerIndex: openerIndex } })
          .then(function (r) {
            flash(T('已打开：') + (item.title || item.target))
            reload()
          })
          .catch(function (e) { flash(T('打开失败：') + e.message) })
      }

      function clickItem(item, shiftKey) {
        // 拖完松手浏览器会补一个 click，别把它当成「打开」
        if (Date.now() < suppressClickUntil.current) return

        // 多选模式：左键不再打开，改成勾／取消勾。
        // 这一步必须在 type === 'text' 之前 —— 文本条目左键是「复制」，
        // 多选模式下要是还复制一遍，用户点十下会往剪贴板塞十次。
        if (selMode) {
          toggleSel(item.id, !!shiftKey)
          return
        }

        if (item.type === 'text') {
          // 文本条目左键 = 直接复制（回到原来那种）。
          //
          // 中间有一版改成了「点开查看器」，用户原话：「点一下弹出选择框，
          // 然后需要选择复制，太麻烦了；之前点击一下就复制了」。
          // 复制是高频动作，多一次点击就是多一次摩擦；看全文是低频的，
          // 走右键菜单的「👁 查看全文」，不占左键。
          //
          // 复制带图的正文时会走富文本（图是真的图片，不是那行 asset: 语法），
          // 见 copyRich。
          copyRich(item, T('已复制文本'))
          return
        }
        // 左键 = 用当前选定的程序打开（没选过就是系统默认）。
        // 「换一个程序」走右键菜单，不要拦在这里——那样每次点卡片都多一步。
        openItem(item, item.openerIndex)
      }

      // 右键菜单分两种：条目的（menu.kind === 'item'）和分组的（'node'）。
      // 之前分组行压根没挂 onContextMenu，右键时弹的是上一张卡片留下的
      // 菜单状态 —— 用户看到「用默认程序打开」出现在分组上，像是功能错了。
      // 现在两种都走 openMenu，并且每次打开都重置 cands，不给残留留机会。
      function openMenu(spec) {
        setMenu({ x: spec.x, y: spec.y, kind: spec.kind, item: spec.item || null, node: spec.node || null, loading: false, cands: [], showCands: false })
      }

      // 条目菜单要异步问「这个类型能用哪些程序打开」。卡片和列表行共用这一处：
      // 之前列表行是内联写的、漏了 fetch，菜单永远停在「查找可用程序…」。
      //
      // 同理，「从已安装应用里挑」也要异步问，而且和上面那份候选**分开取**：
      // 一份是按类型算的（有倾向），一份是本机装了什么的全部（没倾向）。
      function toggleInstalledApps(item) {
        var mm = menu
        var already = Boolean(mm && mm.showApps)
        if (already) {
          setMenu(function (mm) { return mm ? Object.assign({}, mm, { showApps: false }) : mm })
          return
        }
        setMenu(function (mm) {
          return mm && mm.kind === 'item' && mm.item && mm.item.id === item.id
            ? Object.assign({}, mm, { showApps: true, appsLoading: true, apps: mm.apps || [] })
            : mm
        })
        rawFetch('opener-candidates?apps=1')
          .then(function (r) { return r.json() })
          .then(function (j) {
            setMenu(function (mm) {
              return mm && mm.kind === 'item' && mm.item && mm.item.id === item.id
                ? Object.assign({}, mm, { showApps: true, appsLoading: false, apps: (j && j.candidates) || [] })
                : mm
            })
          })
          .catch(function () {
            setMenu(function (mm) {
              return mm && mm.kind === 'item' && mm.item && mm.item.id === item.id
                ? Object.assign({}, mm, { showApps: true, appsLoading: false, apps: [] })
                : mm
            })
          })
      }

      // 命令类型也要问一次候选，但问的是「用什么执行这段命令」。
      //
      // 以前 cmd 直接走 openMenu（没有候选），于是「换个 shell 跑」这件事在
      // 界面上根本不存在。而命令语法是绑定 shell 的：`set X=1` 只有 cmd 认、
      // `$env:X=1` 只有 PowerShell 认 —— 不给选，就等于一半命令跑不起来，
      // 而且报的还是「不是内部或外部命令」这种看不出根因的错。
      function openItemMenu(item, x, y) {
        if (item.type === 'text') {
          openMenu({ x: x, y: y, kind: 'item', item: item })
          return
        }
        if (item.type === 'cmd') {
          setMenu({ x: x, y: y, kind: 'item', item: item, loading: true, cands: [], showCands: false })
          rawFetch('opener-candidates?shells=1')
            .then(function (r) { return r.json() })
            .then(function (j) {
              setMenu(function (m) {
                return m && m.kind === 'item' && m.item && m.item.id === item.id
                  ? Object.assign({}, m, { loading: false, cands: (j && j.candidates) || [] })
                  : m
              })
            })
            .catch(function () {
              setMenu(function (m) {
                return m && m.kind === 'item' && m.item && m.item.id === item.id
                  ? Object.assign({}, m, { loading: false, cands: [] })
                  : m
              })
            })
          return
        }
        setMenu({ x: x, y: y, kind: 'item', item: item, loading: true, cands: item.openers || [], showCands: false })
        // 目录条目也要有终端可选 —— 见 loadCands 里同一处说明。
        var candUrl = item.type === 'folder'
          ? 'opener-candidates?dirs=1'
          : 'opener-candidates?type=' + encodeURIComponent(item.type) + '&target=' + encodeURIComponent(item.target)
        rawFetch(candUrl)
          .then(function (r) { return r.json() })
          .then(function (j) {
            setMenu(function (m) {
              return m && m.kind === 'item' && m.item && m.item.id === item.id
                ? Object.assign({}, m, { loading: false, cands: (j && j.candidates) || [] })
                : m
            })
          })
          .catch(function () {
            setMenu(function (m) {
              return m && m.kind === 'item' && m.item && m.item.id === item.id
                ? Object.assign({}, m, { loading: false, cands: [] })
                : m
            })
          })
      }

      function showMenu(item, x, y) { openItemMenu(item, x, y) }

      function openNodeMenu(node, x, y) {
        openMenu({ x: x, y: y, kind: 'node', node: node })
      }

      function copyText(text, okMsg) {
        // 三件事都要防：
        //   1. navigator.clipboard 整个不存在（非安全上下文 / 老内核）
        //   2. writeText 同步抛（有些实现会在参数非法时抛）
        //   3. writeText 返回的 Promise 被拒（权限策略）
        // 第 3 条最容易漏：Promise 没人接就是 unhandledRejection，
        // 而 DSH 宿主对任何未捕获 rejection 是直接退出的。
        var p = null
        try {
          p = navigator && navigator.clipboard && navigator.clipboard.writeText(text)
        } catch (e) {
          flash(T('复制失败，请手动选中'))
          return
        }
        if (!p || typeof p.then !== 'function') {
          flash(T('这个环境不支持自动复制，请手动选中'))
          return
        }
        p.then(function () { flash(okMsg) }, function () { flash(T('复制失败，请手动选中')) })
      }

      /** 把一张图取回来，塞成 data URL（复制富文本时要内联） */
      function assetAsDataUrl(name) {
        return rawFetch('asset/' + name)
          .then(function (r) {
            if (!r.ok) throw new Error(T('这张图取不回来（HTTP ') + r.status + '）')
            return r.blob()
          })
          .then(function (blob) {
            return new Promise(function (resolve, reject) {
              var reader = new FileReader()
              reader.onload = function () { resolve(String(reader.result || '')) }
              reader.onerror = function () { reject(new Error(T('这张图读不出来'))) }
              reader.readAsDataURL(blob)
            })
          })
      }

      /**
       * 把 HTML + 纯文字写进剪贴板。
       *
       * `withPng` 是这整件事的开关，也是踩了几轮才想明白的地方：
       *
       * - **剪贴板里同时有 `image/png` 和文字时，各家客户端会自己挑一个。**
       *   钉钉弹「选择粘贴的形式 / 保留文字 / 转为图片」；微信更狠，直接只贴图片、
       *   文字全丢。两边都不是「一次贴全」。
       * - 但反过来说，**不给 png 时钉钉也拿不到图** —— 它会剥掉 html 里的 data: 图，
       *   只留文字。所以没有一种塞法能让所有客户端都「图文一起贴」，
       *   这是客户端规矩打架，不是实现问题。选择权交给用户：设置里的 clipMode。
       *
       * 别放 `text/rtf`：Chromium 直接拒（`Type text/rtf not supported on write`），
       * 而且**整次 write 会一起被拒**，连 html 都写不进去。
       */
      function writeRich(html, plain, withPng, pngBlob, onOk, onFail) {
        var map = {}
        // 空的那格就别放进去：shot 模式刻意不给文字（给了就又成「二选一」了），
        // Chromium 对空 Blob 的容忍度各版本不一，塞个空串进去纯属自找麻烦。
        if (html) map['text/html'] = new Blob([html], { type: 'text/html' })
        if (plain) map['text/plain'] = new Blob([plain], { type: 'text/plain' })
        if (withPng && pngBlob && canWritePng()) map['image/png'] = pngBlob
        var job
        try {
          job = navigator.clipboard.write([new ClipboardItem(map)])
        } catch (e) {
          onFail()
          return
        }
        if (!job || typeof job.then !== 'function') { onFail(); return }
        job.then(onOk, onFail)
      }

      /**
       * 复制文本条目：正文纯文字照旧 writeText，**带图就走 text/html**。
       *
       * 为什么不能一律 writeText：那样粘出去是一行
       * T('![粘贴的图](asset:xxxx.png)')，用户要的是图本身。
       * ClipboardItem 在部分环境不存在（非安全上下文 / 老内核）或被策略拒绝，
       * 那就退回到「只复制文字、图片写成占位」—— 宁可少图，也不能弹个失败。
       *
       * 「有文字时放不放 image/png」交给设置里的 clipMode，因为这是几家客户端的
       * 规矩打架，不是我们能替用户决定的：
       *   rich（默认）html + plain → 微信/Word/飞书图文一起贴；
       *                      钉钉只出文字（图被它剥掉），要图就走右键的「复制成整段图」。
       *   both 再加一格长图 → 钉钉弹「转为图片 / 转为文字」，选哪个都不丢内容；
       *                      但**微信会只贴那张图**（它一看到 image/png 就死认），
       *                      所以不能当默认。
       *   shot 只给长图 → 没有选择框，任何客户端都是「一次贴全」，
       *                      代价是文字不可编辑，微信里也只得到一张图。
       */
      function copyRich(item, okMsg) {
        var text = String(item.target || '')
        var names = namesInRich(text)
        if (!names.length) { copyText(text, okMsg); return }

        function fallback(msg) {
          copyText(stripRich(text), msg || T('这个环境不支持复制图片，已复制文字'))
        }

        if (typeof ClipboardItem !== 'function' || !navigator || !navigator.clipboard || !navigator.clipboard.write) {
          fallback(T('这个环境不支持复制图片，已复制文字'))
          return
        }

        var plain = plainTextOf(text)
        // 纯图条目（正文去掉图就是空的）无论如何都要给 png —— 那种情况下
        // 没有「选文字还是选图」这回事，谁也不该拦着它。
        // 缺省也是 'rich'：和宿主 normalizeState 保持一致，别出现「存档没这个
        // 字段（老版本写的）时客户端按 one 走、宿主读盘按另一个走」这种岔路。
        var mode = (s && s.settings && s.settings.clipMode) || 'rich'
        if (mode !== 'both' && mode !== 'shot' && mode !== 'rich') mode = 'rich'
        if (!plain) mode = 'both'
        var pending = []
        for (var i = 0; i < names.length; i += 1) {
          pending.push(assetAsDataUrl(names[i]).catch(function () { return '' }))
        }
        Promise.all(pending)
          .then(function (urls) {
            var map = {}
            for (var j = 0; j < names.length; j += 1) if (urls[j]) map[names[j]] = urls[j]
            var html = richHtml(text, map)

            if (mode === 'rich') {
              writeRich(html, plain, false, null,
                function () { flash(okMsg) },
                function () { fallback() })
              return null
            }

            // both / shot：要一份真图片字节。优先用「整段文+所有图」合成的长图，
            // 合成失败（没有 canvas）再退回第一张原图，好歹让图能出去。
            return composeShot(text, map).then(function (shotUrl) {
              var shotBlob = shotUrl ? dataUrlToBlob(shotUrl) : null

              if (mode === 'shot') {
                // 只给那一格 image/png：没有文字格可以让客户端「挑」，
                // 所以不会弹选择框，钉钉 / 微信 / 任何收图的地方都是同一张图。
                // 合成不出来（没有 canvas）就退回第一张原图 —— 至少不是纯文字。
                if (!shotBlob) {
                  return firstImageBlob(names, map).then(function (pngBlob) {
                    if (!pngBlob) { fallback(T('这张图发不出去，已复制文字')); return null }
                    writeRich('', '', true, pngBlob,
                      function () { flash(okMsg) },
                      function () { fallback() })
                  })
                }
                writeRich('', '', true, shotBlob,
                  function () { flash(okMsg) },
                  function () { fallback() })
                return null
              }

              // both：html 里照旧内联原图（谁认 html 谁就能拿到可编辑的图文），
              // 再补一格整段长图 —— 钉钉这时会弹选择框，选「转为图片」是完整内容。
              if (shotBlob) {
                writeRich(html, plain, true, shotBlob,
                  function () { flash(okMsg) },
                  function () { fallback() })
                return null
              }
              return firstImageBlob(names, map).then(function (pngBlob) {
                writeRich(html, plain, !!pngBlob, pngBlob,
                  function () { flash(okMsg) },
                  function () { fallback() })
              })
            })
          })
          .then(null, function () { fallback() })
      }

      /**
       * 只把第一张图当图片复制出去。
       *
       * 这是给「就要图、不要文字」留的出口：混合内容默认已经不放 image/png 了
       * （放了各家客户端就会让你选，见 writeRich），但总有人临时只想拿那张图。
       * 单列一项，而不是让默认行为再分叉。
       */
      function copyImageOnly(item) {
        var names = namesInRich(String(item.target || ''))
        if (!names.length) { flash(T('这条没有图片')); return }
        if (typeof ClipboardItem !== 'function' || !navigator || !navigator.clipboard || !navigator.clipboard.write) {
          flash(T('这个环境不支持复制图片'))
          return
        }
        assetAsDataUrl(names[0])
          .then(function (url) {
            if (!url) { flash(T('这张图取不回来')); return }
            // 只放一张图，html 与 png 两格都是它 —— 纯图没有「选文字还是选图」这回事
            return firstImageBlob(names, (function () { var m = {}; m[names[0]] = url; return m })())
              .then(function (pngBlob) {
                writeRich(
                  '<div><img src="' + url + '" alt=""></div>',
                  '', true, pngBlob,
                  function () { flash(T('已复制图片')) },
                  function () { flash(T('复制图片失败')) })
              })
          })
          .then(null, function () { flash(T('复制图片失败')) })
      }

      /**
       * 把整条（文字 + 所有图）压成一张长图放进剪贴板，**只放那一格 image/png**。
       *
       * 为什么需要它：默认档 rich 只给 html，钉钉会把 html 里的 data: 图剥掉，
       * 于是钉钉里粘贴只剩文字。要在钉钉里图文一起，剪贴板里就必须有 image/png；
       * 但只要同时给了 text/plain / text/html，钉钉就会弹「转为图片 / 转为文字」
       * 让用户挑 —— 这跟用户那句「点了就复制，别让我选」是冲突的。
       * 所以这一项干脆只放 png：钉钉不弹框、直接贴全；代价是文字成了图片。
       *
       * 和 shot 档的区别只是一个作用域：那是全局默认，这是单次的右键动作。
       */
      function copyAsShot(item) {
        var text = String(item.target || '')
        var names = namesInRich(text)
        if (typeof ClipboardItem !== 'function' || !navigator || !navigator.clipboard || !navigator.clipboard.write) {
          flash(T('这个环境不支持复制图片'))
          return
        }
        var plain = plainTextOf(text)
        var pending = []
        for (var i = 0; i < names.length; i += 1) {
          pending.push(assetAsDataUrl(names[i]).catch(function () { return '' }))
        }
        Promise.all(pending)
          .then(function (urls) {
            var map = {}
            for (var j = 0; j < names.length; j += 1) if (urls[j]) map[names[j]] = urls[j]
            // 没有图就没什么好合成的（纯文字条目压根不该走到这里，菜单里不显示）
            if (!names.length) { copyText(text, T('已复制文本')); return null }
            return composeShot(text, map).then(function (shotUrl) {
              var shotBlob = shotUrl ? dataUrlToBlob(shotUrl) : null
              if (!shotBlob) {
                // 合成不出来（没有 canvas）：退回第一张原图，至少图能出去
                return firstImageBlob(names, map).then(function (pngBlob) {
                  if (!pngBlob) { copyText(plain, T('合成不了长图，已复制文字')); return null }
                  writeRich('', '', true, pngBlob,
                    function () { flash(T('已复制整段图（工具不够，只有第一张）')) },
                    function () { copyText(plain, T('复制图片失败，已复制文字')) })
                })
              }
              writeRich('', '', true, shotBlob,
                function () { flash(T('已复制整段图，钉钉直接贴就好')) },
                function () { copyText(plain, T('复制图片失败，已复制文字')) })
              return null
            })
          })
          .then(null, function () { copyText(plainTextOf(text), T('复制图片失败，已复制文字')) })
      }

      // 备份 / 恢复。后端早就有 GET export 和 POST import，但界面上一直没有入口 ——
      // 数据文件在 <DSH_HOME>/resource-nav/state.json 里，光显示路径不能算「能备份」：
      // 用户不太可能自己去那个目录翻一个 json 拷走。
      function exportAll() {
        // 用 fetch 拿原文再落成文件，而不是直接开一个 <a download> 指到接口：
        // 集合里接口前缀经过代理，直接导航过去会丢掉鉴权头。
        rawFetch('export')
          .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text() })
          .then(function (text) {
            downloadText('resource-nav-' + Date.now() + '.json', text)
            flash(T('已导出全量备份'))
          })
          .catch(function (e) { flash(T('导出失败：') + e.message) })
      }

      // 挑着导出：弹一个带分组树的对话框。
      function openExportPick() {
        setExportPick(true)
      }

      // 导入：选文件 → 预览 → 逐条决策 → 应用。
      //
      // 为什么不在 pickFile 里直接 POST import/apply：
      // 用户明确说了「不能粗暴的覆盖导入」。要么让人逐条选，
      // 要么就等着挨骂 —— 后者代价大得多。
      function openImport() {
        pickFile(
          'application/json,.json',
          function (text) {
            var parsed = null
            try {
              parsed = JSON.parse(text)
            } catch (e) {
              flash(T('这个文件不是有效 JSON'))
              return
            }
            req('import/preview', { method: 'POST', body: { doc: parsed } })
              .then(function (plan) {
                if (!plan.counts.items && !plan.counts.nodes) {
                  flash(T('这份备份里没有能导入的分组或资源'))
                  return
                }
                setImportFlow({ doc: parsed, plan: plan })
              })
              .catch(function (e) { flash(T('读不了这份备份：') + e.message) })
          },
          function (e) { flash(e.message) },
        )
      }

      // 从浏览器直接读书签：弹一个对话框列 profile（不用先去浏览器里导出 HTML）。
      // 读完照样进导入向导 —— 冲突要逐条决定这件事不因为来源是浏览器就免了。
      function openBookmarksRead() {
        setBookmarksRead(true)
      }

      // 导入书签文件（HTML）：Firefox 只有这条路，老 Chrome 导出的 HTML 也走这里。
      function openBookmarks() {
        pickFile(
          'text/html,.html,.htm',
          function (text) {
            req('import/bookmarks', { method: 'POST', body: { html: text, withDoc: true } })
              .then(function (r) {
                if (!r.plan.counts.items) {
                  flash(r.parsed.skipped
                    ? T('这个文件里有 ') + r.parsed.skipped + T(' 条书签，但都不是能打开的网址')
                    : T('没从这个文件里读出书签'))
                  return
                }
                setImportFlow({
                  doc: r.doc,
                  plan: r.plan,
                  bookmarkSummary: r.parsed,
                })
                if (r.parsed.skipped) {
                  flash(T('读出 ') + r.parsed.bookmarks + T(' 条书签，') + r.parsed.skipped + T(' 条打不开的已跳过'))
                }
              })
              .catch(function (e) { flash(T('解析书签失败：') + e.message) })
          },
          function (e) { flash(e.message) },
        )
      }

      // 从浏览器直接读进来的结果，交给同一个导入向导。
      // source 只用于在向导顶部说清「这些是从 Chrome 的『用户1』读出来的」——
      // 不然用户看到一堆条目，分不清是刚读的还是上一轮遗留的。
      function onBookmarksLoaded(payload) {
        setBookmarksRead(false)
        setImportFlow({
          doc: payload.doc,
          plan: payload.plan,
          bookmarkSummary: payload.bookmarkSummary,
          source: payload.source,
          sources: payload.sources,
        })
      }

      /**
       * 导出成浏览器书签（HTML）。
       *
       * 这是**逃生出口**，不是往返格式，所以要先说清损失再让人点：
       * 浏览器只认「名字 + 网址 + 层级」，标签、备注、图标、每条选的打开程序、
       * 使用次数、置顶，以及 text/folder/app/cmd 四种类型全都带不走。
       * 不说清楚的话，用户会以为导出去再导回来就无损。
       */
      function exportHtml() {
        askConfirm({
          title: T('导出成浏览器书签（HTML）？'),
          text:
            T('导出的文件可以在 Chrome / Edge / Firefox 里「导入书签」用，层级会被保留。\n\n') +
            T('但只有网址进得去：标签、备注、图标、每条选的打开程序、使用次数、置顶，') +
            T('以及文件 / 文件夹 / 应用 / 文本 / 命令这几种条目，浏览器装不下，全都会丢。\n\n') +
            T('所以它是「给浏览器用」的出口，不能当备份 —— 备份请用「导出成 JSON 文件」。'),
          okText: T('就这么导'),
          onOk: function () {
            rawPost('export/html', {})
              .then(function (r) {
                if (!r.ok) throw new Error('HTTP ' + r.status)
                return r.text()
              })
              .then(function (text) {
                downloadText('resource-nav-bookmarks-' + Date.now() + '.html', text)
                flash(T('已导出浏览器书签 HTML'))
              })
              .catch(function (e) { flash(T('导出失败：') + e.message) })
          },
        })
      }

      function applyImportFlow(payload) {
        return req('import/apply', {
          method: 'POST',
          body: {
            doc: importFlow.doc,
            parentId: payload.parentId,
            mergeNodes: payload.mergeNodes,
            decisions: payload.decisions,
          },
        }).then(function (j) {
          applyState(j)
          setImportFlow(null)
          var a = j.applied || {}
          var bits = []
          if (a.items) bits.push(T('新增 ') + a.items)
          if (a.renamed) bits.push(T('改名新增 ') + a.renamed)
          if (a.overwritten) bits.push(T('覆盖 ') + a.overwritten)
          if (a.skipped) bits.push(T('跳过 ') + a.skipped)
          if (a.nodes) bits.push(T('分组 ') + a.nodes)
          flash(T('导入完成：') + (bits.join(' · ') || T('什么都没变')))
        })
      }

      function replaceAll() {
        pickFile(
          'application/json,.json',
          function (text) {
            var parsed = null
            try {
              parsed = JSON.parse(text)
            } catch (e) { flash(T('这个文件不是有效 JSON')); return }
            askConfirm({
              title: T('用这份备份替换整个资源库？'),
              text: T('当前库里的分组和条目都会被清掉，换成文件里的。这个操作不能撤销。'),
              okText: T('替换全部'),
              danger: true,
              onOk: function () {
                req('import', { method: 'POST', body: { state: parsed, mode: 'replace' } })
                  .then(function (j) { applyState(j); flash(T('已替换成备份里的内容')) })
                  .catch(function (e) { flash(T('替换失败：') + e.message) })
              },
            })
          },
          function (e) { flash(e.message) },
        )
      }

      function revealItem(item) {
        req('reveal', { method: 'POST', body: { id: item.id } })
          .then(function () { flash(T('已在文件夹中显示')); setMenu(null) })
          .catch(function (e) { flash(T('打开文件夹失败：') + e.message) })
      }

      // 恢复成默认程序打开 —— 用户原话（m28759 末句）「恢复默认打开程序这个还是要啊」。
      //
      // 为什么这个动作不需要确认：它只是把「以后用哪个」退回系统决定，
      // 收回的是一份权限，不是授予。授予才需要问，收回不需要 —— 多问一次
      // 反而让人以为有风险，于是不敢点，最后卡在一个选错的程序上。
      function useSystemDefault(item) {
        req('item', { method: 'POST', body: { id: item.id, openers: [], openerIndex: 0 } })
          .then(function (next) { applyState(next); setMenu(null); flash(T('改回系统默认程序')) })
          .catch(function (e) { flash(e.message) })
      }

      // 「就用这一次」：用某个程序打开，**不改默认**。
      //
      // 用户原话（m28759）：「不是每次选了程序都要提示设置为默认程序,只有
      // 编辑/新增的时候可以选默认程序,我选择程序只是这一次需要用这个程序打开」。
      //
      // 所以从右键菜单里选一个程序时：
      //   1. **不弹**「以后都用它」那个确认框 —— 问的问题和用户当下想做的不一回事；
      //   2. **不改 openerIndex**（默认打开方式保持原样，下次左键还是原来那个）；
      //   3. 只把这次要用的程序追加进 openers 池子，然后用它的下标打开。
      //
      // 为什么还要写进 openers 池子：host 的 `POST open` 只认库里存的 opener
      // （安全设计，绝不接受请求里传来的任意路径），所以「用一个不在池子里的
      // 程序打开」在协议上做不到。追加到池子末尾不影响默认值 —— 默认由
      // openerIndex 决定，这里原样带回去。
      //
      // learn 仍然要记：另一个需求（m27882）「选了应用后,后面再选应用,之前选过
      // 的应用默认应该要在选项中」。那只影响**候选排序**，与这条资源的默认打开方式无关。
      function openOnce(item, cand) {
        setMenu(null)
        req('learn', {
          method: 'POST',
          body: { kind: 'opener', type: item.type || 'file', cmd: cand.cmd, label: cand.label },
        }).catch(function () {})
        var pool = (item.openers || []).map(function (o) {
          // terminal 要原样带下去，不能在这一层丢掉：mac 上终端的 cmd 是
          // `open`，服务端只能靠这个标记认出「这是终端，不是普通程序」
          // （见 store.js 的 openersOf 注释）。
          return o.terminal === true
            ? { label: o.label, cmd: o.cmd, args: o.args || [], terminal: true }
            : { label: o.label, cmd: o.cmd, args: o.args || [] }
        })
        var at = -1
        for (var i = 0; i < pool.length; i += 1) {
          if (String(pool[i].cmd || '').toLowerCase() === String(cand.cmd || '').toLowerCase()) { at = i; break }
        }
        if (at >= 0) {
          // 池子里已经有了：直接用它，不落盘
          openItem(item, at)
          return
        }
        pool.push(
          cand.terminal === true
            ? { label: cand.label, cmd: cand.cmd, args: cand.args || [], terminal: true }
            : { label: cand.label, cmd: cand.cmd, args: cand.args || [] },
        )
        at = pool.length - 1
        // openerIndex 原样带回去（没设过就还是没设过）—— 这一步只加选项、不换默认
        req('item', {
          method: 'POST',
          body: {
            id: item.id,
            openers: pool,
            openerIndex: Number.isInteger(item.openerIndex) && item.openerIndex >= 0 ? item.openerIndex : null,
          },
        })
          .then(function (next) {
            applyState(next)
            openItem({ id: item.id, title: item.title, target: item.target }, at)
          })
          .catch(function (e) { flash(e.message) })
      }

      // 应用内确认框。原生 confirm() 在 DSH 的 Electron 壳里会阻塞整个渲染进程，
      // 而且样式和面板完全不是一回事；更要紧的是删除分组这类操作必须先把
      // 「会影响多少东西」说清楚，原生 confirm 里塞一段带换行的长文案很难读。
      var confirmSt = useState(null) // {title, text, danger, okText, onOk}
      var confirmBox = confirmSt[0]
      var setConfirmBox = confirmSt[1]

      // 两个数据搬迁对话框的状态。
      // 注意：这两个 hook 必须在这个函数里、且在 `if (!s) return` 早退之前 ——
      // 早退之后再挂 hook 会让 hook 数量在数据到达那一帧变化，真 React 会抛 #310，
      // 整个 main 槽位直接崩掉（本项目踩过一次，见 README「渲染崩掉的三个坑」）。
      var expPickSt = useState(false)
      var exportPick = expPickSt[0]
      var setExportPick = expPickSt[1]
      var impFlowSt = useState(null) // {doc, plan, bookmarkSummary?, source?}
      var importFlow = impFlowSt[0]
      var setImportFlow = impFlowSt[1]
      // 「从浏览器直接读书签」对话框。和上面两个一样必须在早退之前。
      var bkReadSt = useState(false)
      var bookmarksRead = bkReadSt[0]
      var setBookmarksRead = bkReadSt[1]
      // 查重复对话框。放在这里（早退之前）是因为它自己也用 hook ——
      // 放到 `if (!s) return` 之后会让数据到达那帧 hook 数量 +1，React #310。
      var dupOpenSt = useState(false)
      var dupOpen = dupOpenSt[0]
      var setDupOpen = dupOpenSt[1]
      // 文本全文查看器。同样必须在早退之前。
      var viewerSt = useState(null)
      var viewer = viewerSt[0]
      var setViewer = viewerSt[1]
      // 设置对话框。同样必须在早退之前（它自己也有 useState）。
      var settingsOpenSt = useState(false)
      var settingsOpen = settingsOpenSt[0]
      var setSettingsOpen = settingsOpenSt[1]

      // ---- 退出时是什么状态，再进来就是什么状态 ----
      // 面板是 DSH 主界面的一个槽位：切去别的页面再回来 = 组件原地重建，
      // useState 全丢。所以「滚到哪儿」「开着什么框」都得进存档。
      //
      // 只记 id 不记内容 —— 存档里的条目可能已经被删了，恢复时按 id 去
      // 当前库里找，找不到就不恢复。把一份旧内容抄回来，用户一保存
      // 就会得到一个孤魂条目。
      var scrollRef = useRef({ main: null, tree: null })
      var scrollTimer = useRef(0)
      var pendingScroll = useRef({ main: 0, tree: 0 })
      var scrollRestored = useRef(false)
      var panelRestored = useRef(false)
      var panelSaved = useRef('')
      // 恢复之后 state 要等下一次渲染才落地。这中间保存 effect 会拿着
      // 「还是 null」的 editor/viewer 算出 op = null，把刚恢复的值抹掉。
      // 所以恢复过东西就挂个待办，等那个值真的出现在 state 里再放行。
      var panelRestorePending = useRef(false)

      // 两个滚动容器（左栏树、右侧内容区）滚完 250ms 落盘。
      // 不防抖的话滚一次发几十个请求；防抖太狠又会把最后一次丢掉。
      function saveScrollSoon() {
        if (scrollTimer.current) clearTimeout(scrollTimer.current)
        scrollTimer.current = setTimeout(function () {
          var main = pendingScroll.current.main
          var tree = pendingScroll.current.tree
          req('settings', { method: 'POST', body: { scroll: { main: main, tree: tree } } }).catch(function () {})
        }, 250)
      }

      // 滚的时候只记在内存里，落盘交给上面那个防抖。
      //
      // 为什么不在 scroll 回调里立刻读 el.scrollTop 再存：DOM 元素要等
      // 250ms 之后还活着才能读，而面板重渲会换掉 ref 指向的那个节点。
      // 把值抄进一个普通对象（不是 DOM 引用），重渲了就还是那份值。
      //
      // 两个容器一起抄：只抄被滚的那一个，另一个会一直停在 0 ——
      // 于是「只滚了左栏」会把右侧记成滚到顶。
      function noteScroll() {
        var m = scrollRef.current.main
        var t = scrollRef.current.tree
        if (m && typeof m.scrollTop === 'number') pendingScroll.current.main = m.scrollTop
        if (t && typeof t.scrollTop === 'number') pendingScroll.current.tree = t.scrollTop
        saveScrollSoon()
      }

      // 恢复滚动：等 s 到了、DOM 也画出来了再设，否则 scrollTop 赋给
      // 一个还没有内容高度的容器等于没设。只做一次。
      useEffect(function () {
        if (!s || scrollRestored.current) return
        scrollRestored.current = true
        var want = (s.settings && s.settings.scroll) || {}
        var mainEl = scrollRef.current.main
        var treeEl = scrollRef.current.tree
        if (mainEl && want.main) mainEl.scrollTop = want.main
        if (treeEl && want.tree) treeEl.scrollTop = want.tree
      }, [s])

      // 恢复「退出时开着的框」。
      useEffect(function () {
        if (!s || panelRestored.current) return
        panelRestored.current = true
        var op = s.settings && s.settings.openPanel
        if (!op) return
        if (op.kind === 'item' || op.kind === 'view') {
          var it = null
          for (var i = 0; i < s.items.length; i += 1) if (s.items[i].id === op.itemId) it = s.items[i]
          if (!it) return
          // 记下「已经恢复成这个了」，否则下面那个保存 effect 会拿本轮仍是
          // null 的 editor/viewer 算出 op = null，把刚恢复的值立刻抹掉。
          panelSaved.current = op.kind + ':' + op.itemId
          if (op.kind === 'view') { panelRestorePending.current = true; setViewer(it) }
          else { panelRestorePending.current = true; setEditor({ item: it, nodeId: it.nodeId }) }
          return
        }
        if (op.kind === 'new') {
          panelSaved.current = 'new:' + (op.nodeId || '')
          panelRestorePending.current = true
          setEditor({ nodeId: op.nodeId || null })
          return
        }
        if (op.nodeId) {
          var nd = null
          for (var j = 0; j < s.nodes.length; j += 1) if (s.nodes[j].id === op.nodeId) nd = s.nodes[j]
          if (nd) {
            panelSaved.current = 'node:' + op.nodeId
            panelRestorePending.current = true
            setNodeEd({ node: nd })
          }
          return
        }
        panelSaved.current = 'node:' + (op.parentId || '')
        panelRestorePending.current = true
        setNodeEd({ parentId: op.parentId || null })
      }, [s])

      // 开着的框写进存档。
      //
      // 用 effect 盯着这三个 state，而不是在十几个 setEditor/setNodeEd/
      // setViewer 调用点上各写一遍 —— 那些调用点只会越加越多，
      // 漏一个就是「这个框记不住」。比较 want 字符串是为了避免每次渲染
      // 都发请求（effect 的 deps 没变就不会跑，但保险起见）。
      useEffect(function () {
        if (!panelRestored.current) return
        var op = null
        var want = ''
        if (viewer) {
          op = { kind: 'view', itemId: viewer.id }
          want = 'view:' + viewer.id
        } else if (editor && editor.item) {
          op = { kind: 'item', itemId: editor.item.id }
          want = 'item:' + editor.item.id
        } else if (editor) {
          op = { kind: 'new', nodeId: editor.nodeId || '' }
          want = 'new:' + (editor.nodeId || '')
        } else if (nodeEd && nodeEd.node) {
          op = { kind: 'node', nodeId: nodeEd.node.id }
          want = 'node:' + nodeEd.node.id
        } else if (nodeEd) {
          op = { kind: 'node', parentId: nodeEd.parentId || '' }
          want = 'node:' + (nodeEd.parentId || '')
        }
        if (want === panelSaved.current) {
          // 恢复的那一份已经落到 state 上了，从此照常记。
          panelRestorePending.current = false
          return
        }
        // 还没轮到恢复值出现的那一帧：什么都不写，否则会把刚恢复的值抹掉。
        if (panelRestorePending.current) return
        panelSaved.current = want
        req('settings', { method: 'POST', body: { openPanel: op } }).catch(function () {})
      }, [viewer, editor, nodeEd])

      // ---- 多选 / 批量删除 ----
      // 为什么要有「模式」而不是直接 Ctrl+点：这个面板左键就是「打开」，
      // 让左键在「打开」和「勾选」之间自动切换，用户永远不知道自己那一下
      // 会打开程序还是打个勾。所以显式进一个模式，模式里才变成勾选。
      //
      // selIds 用对象而不是数组：判断「这条勾了没有」是每次渲染 × 每条资源
      // 都要做的事，数组就是 O(n²)。
      var selModeSt = useState(false)
      var selMode = selModeSt[0]
      var setSelMode = selModeSt[1]
      var selIdsSt = useState({})
      var selIds = selIdsSt[0]
      var setSelIds = selIdsSt[1]
      // shift 连选的锚点（上一次单独点的那条）。没有它，连选只能一个一个点。
      var selAnchorSt = useState(null)
      var selAnchor = selAnchorSt[0]
      var setSelAnchor = selAnchorSt[1]

      // 批量操作的弹窗：{ kind: 'tag' | 'move', ids: [...] }。
      //
      // 存 ids 而不是整条条目 —— 对话框开着的时候用户可能双击打开了别的、
      // 或者数据从别处刷新了一版，按 id 现查能拿到最新那份；
      // 存整条的话改完标签再点「再改一次」用的还是旧快照。
      var bulkSt = useState(null)
      var bulk = bulkSt[0]
      var setBulk = bulkSt[1]

      // 按 id 现查这批条目（找不到的丢掉：对话框开着期间可能被别处删了）
      function bulkItems(target) {
        if (!target) return []
        var byId = {}
        ;(s && s.items || []).forEach(function (it) { byId[it.id] = it })
        return target.ids.map(function (id) { return byId[id] }).filter(Boolean)
      }

      function askConfirm(spec) {
        setConfirmBox({
          title: spec.title,
          text: spec.text,
          danger: spec.danger !== false,
          okText: spec.okText || T('删除'),
          onOk: spec.onOk,
        })
      }

      function countInNode(nodeId) {
        // 这个分组连同所有后代里有多少条资源、多少个家分组
        var ids = {}
        ids[nodeId] = 1
        var changed = true
        while (changed) {
          changed = false
          ;(s.nodes || []).forEach(function (n) {
            if (n.parentId && ids[n.parentId] && !ids[n.id]) { ids[n.id] = 1; changed = true }
          })
        }
        var sub = Object.keys(ids).length - 1
        var cnt = (s.items || []).filter(function (it) { return it.nodeId && ids[it.nodeId] }).length
        return { sub: sub, items: cnt }
      }

      function removeItem(item) {
        askConfirm({
          title: T('删除这条资源？'),
          text: T('「') + (item.title || item.target) + T('」会从资源库里移除。') +
            T('只是删掉这条记录，磁盘上的文件、网页本身都不受影响。'),
          onOk: function () {
            req('item', { method: 'POST', body: { id: item.id, delete: true } })
              .then(function (next) { applyState(next); flash(T('已删除')) })
              .catch(function (e) { flash(e.message) })
          },
        })
      }

      function removeNode(node) {
        var c = countInNode(node.id)
        var detail = c.items || c.sub
          ? T('连同 ') + (c.sub ? c.sub + T(' 个子分组') : '') + (c.sub && c.items ? '、' : '') + (c.items ? c.items + T(' 条资源') : '') + T(' 一起删除。')
          : T('这个分组是空的。')
        askConfirm({
          title: T('删除分组「') + node.name + T('」？'),
          text: detail + T('删掉之后这些资源不会自动回到「未分组」，会跟着一起消失。'),
          onOk: function () {
            req('node', { method: 'POST', body: { id: node.id, delete: true, cascade: true } })
              .then(function (next) { applyState(next); flash(T('已删除分组')) })
              .catch(function (e) { flash(e.message) })
          },
        })
      }

      function setView(v) {
        req('settings', { method: 'POST', body: { view: v } }).then(applyState).catch(function () {})
      }

      // ---- 多选 ----
      // 勾／取消勾一条。shiftKey 时把「锚点到这一条之间」整段一起勾上 ——
      // 和资源管理器一样，这是批量删除最常用的动作（连着一排全不要了）。
      //
      // 范围是按**当前可见列表**算的，不是按整个库：用户看到的顺序才是他
      // 心里的「从上到下」，跨筛选范围连选会勾到屏幕外看不见的东西。
      //
      // 一律用函数式更新（setSelIds(prev => ...)）而不是读渲染闭包里的 selIds。
      // 这是真机冒烟抓出来的 bug：同一帧里连点三下（脚本一次 evaluate 里点三个
      // 卡片，人也可能点得飞快），三次回调拿到的都是同一份旧 selIds = {}，
      // 于是每次都从空开始，最后只剩最后点的那一条被勾上。
      // React 会把同一 tick 的 setState 合批，但合的是「基于 prev 的更新」；
      // 传对象就等于用旧快照覆盖，前面的全丢。
      function toggleSel(id, shift) {
        var anchor = selAnchor
        if (shift && anchor) {
          var ids = visible.map(function (x) { return x.id })
          var a = ids.indexOf(anchor)
          var b = ids.indexOf(id)
          if (a >= 0 && b >= 0) {
            var lo = Math.min(a, b)
            var hi = Math.max(a, b)
            setSelIds(function (prev) {
              var next = Object.assign({}, prev)
              // shift 连选是「整段跟着锚点走」：锚点是勾上的就把这段全勾上，
              // 锚点是被取消的就这段全取消。方向反了会出很怪的事 ——
              // 点中第一条再 shift 点第四条，结果四条全被取消勾选。
              var want = !!prev[anchor]
              for (var i = lo; i <= hi; i++) {
                if (want) next[ids[i]] = true
                else delete next[ids[i]]
              }
              return next
            })
            return
          }
        }
        setSelIds(function (prev) {
          var next = Object.assign({}, prev)
          if (next[id]) delete next[id]
          else next[id] = true
          return next
        })
        setSelAnchor(id)
      }

      function selIdList() {
        return Object.keys(selIds).filter(function (k) { return selIds[k] })
      }

      function exitSelMode() {
        setSelMode(false)
        setSelIds({})
        setSelAnchor(null)
      }

      // 全选 / 全不选：只作用于**当前可见**的那批。用户筛完「网站」再点全选，
      // 意思是「这些网站全都要」，不该把库里另外 500 条也勾进来。
      function toggleSelAll() {
        var ids = visible.map(function (x) { return x.id })
        var allOn = ids.length > 0 && ids.every(function (id) { return selIds[id] })
        if (allOn) {
          setSelIds({})
          setSelAnchor(null)
          return
        }
        var next = {}
        ids.forEach(function (id) { next[id] = true })
        setSelIds(next)
        setSelAnchor(ids.length ? ids[0] : null)
      }

      function removeSelected() {
        var ids = selIdList()
        if (!ids.length) return
        askConfirm({
          title: T('删除勾选的 ') + ids.length + T(' 条资源？'),
          text: T('一共 ') + ids.length + T(' 条会从资源库里移除。只是删掉这些记录，磁盘上的文件、网页本身都不受影响。'),
          okText: T('删除这 ') + ids.length + T(' 条'),
          onOk: function () {
            req('item/batch', { method: 'POST', body: { ids: ids } })
              .then(function (next) {
                applyState(next)
                var n = Number.isFinite(next && next.deleted) ? next.deleted : ids.length
                var miss = (next && next.missing && next.missing.length) || 0
                exitSelMode()
                // 「没删到的那几条」必须说出来：不说的话用户会以为删干净了，
                // 下次刷新又看见它们，只会怀疑这个插件在骗他。
                flash(T('已删除 ') + n + T(' 条') + (miss ? T('（另有 ') + miss + T(' 条本来就不在了）') : ''))
              })
              .catch(function (e) { flash(e.message) })
          },
        })
      }

      // 排序偏好：和 setView 一样走 settings 接口，落进存档。
      function setSort(v) {
        req('settings', { method: 'POST', body: { sort: v } })
          .then(function (j) { applyState(j); flash(v === 'recent' ? T('已按最近打开排') : T('已按手动顺序排')) })
          .catch(function () {})
      }

      // 复制模式：三档没有一档完美（各家客户端规矩打架），所以落进存档、
      // 由用户按自己当天主要在哪儿粘贴来选。
      function setClipMode(v, done) {
        req('settings', { method: 'POST', body: { clipMode: v } })
          .then(function (j) {
            applyState(j)
            // 宿主会把自己的答案原样回给我们。要是它压根不认这个键（跑的还是
            // 旧 host.js），回包里就没有这一格 —— 那这一档等于没存上。必须说出来，
            // 否则用户以为切好了，去钉钉一贴还是老样子。
            var got = j && j.settings ? j.settings.clipMode : undefined
            var ok = got === v
            if (ok) {
              flash(v === 'rich' ? T('复制：文字 + 富文本')
                : v === 'both' ? T('复制：文字 + 整段长图')
                  : T('复制：只给整段长图'))
            } else {
              flash(T('宿主还没认这个设置：你自己完全退出 DSH（关窗口不算）再打开就好了'))
            }
            if (done) done(ok)
          })
          .catch(function (e) {
            flash(T('没能保存：') + e.message)
            if (done) done(false)
          })
      }

      // 语言：auto / zh / en。auto 那档的含义是「DSH 说了算」——
      // 不是看起来最稳的默认值，是唯一能让「宿主切了我也跟着切」成立的档。
      function setLangMode(v, done) {
        req('settings', { method: 'POST', body: { lang: v } })
          .then(function (j) {
            applyState(j)
            // 宿主会把自己的答案原样回给我们。跑的还是旧 host.js 的话
            // 回包里没有这一格 —— 那这一档等于没存上，必须说出来，
            // 否则用户以为切好了，重启一看还是老的。
            var got = j && j.settings ? j.settings.lang : undefined
            var ok = got === v
            if (ok) {
              syncLang(v)
              setLangTick(langTick + 1)
              flash(v === 'auto' ? T('语言：跟随 DSH') : v === 'zh' ? T('语言：中文') : 'Language: English')
            } else {
              flash(T('宿主还没认这个设置：你自己完全退出 DSH（关窗口不算）再打开就好了'))
            }
            if (done) done(ok)
          })
          .catch(function (e) {
            flash(T('没能保存：') + e.message)
            if (done) done(false)
          })
      }

      // 默认分组：新裤自带七个（见 src/core/presets.js），删了就删了，不会自己长回来。
      // 想找回来点这个「↺」。它只补缺的那几个：
      //   已经存在的（哪怕改过名字/图标/拖过位置）一个字段都不碰；
      //   用户自己建了同名分组的，也当已经有了跳过。
      // 这两条不是客气话 —— 不幂等的话，用户点一次看到多出七个、再点一次又变七个，
      // 就再也不敢点它了。
      function restorePresets() {
        req('preset/restore', { method: 'POST', body: { lang: LANG_NOW } })
          .then(function (j) {
            applyState(j)
            var added = Array.isArray(j && j.added) ? j.added : []
            var skipped = Number(j && j.skipped) || 0
            if (added.length) {
              flash(T('补回了 ') + added.length + T(' 个默认分组') + (skipped ? T('（另有 ') + skipped + T(' 个你本来就有）') : ''))
            } else if (skipped) {
              flash(T('默认分组都在呢（') + skipped + T(' 个）'))
            } else {
              flash(T('补回了 ') + 0 + T(' 个默认分组'))
            }
          })
          .catch(function (e) { flash(e.message) })
      }

      // 存档里的语言偏好，或者 DSH 那边换了语言 —— 两条来源都会到这里。
      // 只看「算出来的结论变了没有」，不算的话每次 setState 都会重画。
      useEffect(function () {
        return watchLang(function () {
          setLangTick(function (n) { return n + 1 })
        })
      }, [])

      // ---- 拖拽排序 ----
      // 用 HTML5 原生 drag 事件，不引第三方库（这个 bundle 刻意零依赖）。
      // 拖拽期间只记「谁被拖动、放到谁身上了」；真正落盘放在 drop 上，
      // 一次提交整层新顺序（后端 route 是 item/reorder / node/reorder）。
      var dragSt = useState(null) // {kind:'item'|'node', id, overId}
      var drag = dragSt[0]
      var setDrag = dragSt[1]
      // 抑制紧跟其后的 click：拖完松手浏览器还会补一个 click，
      // 不挡住的话「拖一下排序」会顺手把那条资源打开（很烦人）。
      var suppressClickUntil = useRef(0)

      function reorderItems(nodeId, ids) {
        req('item/reorder', { method: 'POST', body: { nodeId: nodeId, ids: ids } })
          .then(applyState)
          .catch(function (e) { flash(T('排序失败：') + e.message) })
      }

      function reorderNodes(parentId, ids) {
        req('node/reorder', { method: 'POST', body: { parentId: parentId, ids: ids } })
          .then(applyState)
          .catch(function (e) { flash(T('排序失败：') + e.message) })
      }

      // 把 id 挪到 targetId 那一格，返回新数组（不原地改）。
      //
      // 方向决定插在目标前还是后：往下拖就插到目标后面，往上拖就插到目标前面。
      // 一开始这里一律「插到目标前面」，结果**把第一张拖到第二张上什么都不发生**
      // （插回原位），用户以为拖拽坏了 —— 相邻换位是最常用的动作，必须成立。
      // 用方向而不是鼠标落在卡片上半/下半来判断，是因为一排卡片横竖都可能，
      // 半区判断在网格里会闹脾气；方向式至少每次拖都有确定结果。
      function moveBefore(list, id, targetId) {
        var out = list.slice()
        var from = out.indexOf(id)
        var to = out.indexOf(targetId)
        if (from < 0 || to < 0 || from === to) return list
        out.splice(from, 1)
        // 移除自己之后，目标的下标会变化，重新找一次
        var at = out.indexOf(targetId)
        if (at < 0) return list
        out.splice(from < to ? at + 1 : at, 0, id)
        return out
      }

      // 移进去之后要保证目标分组是展开的，否则用户看不到刚移进去的东西，以为没成功
      function expand(parentId) {
        setCollapsed(Object.assign({}, collapsed, (function () {
          var o = {}
          o[parentId] = false
          return o
        })()))
      }

      function moveNodeInto(id, parentId) {
        req('node/move', { method: 'POST', body: { id: id, parentId: parentId } })
          .then(function (next) { applyState(next); expand(parentId); flash(T('已移进这个分组')) })
          .catch(function (e) { flash(T('移动失败：') + e.message) })
      }

      // 把分组移到 parentId 那一层的第 index 位。
      //
      // 这是「拖回一级」的关键：没有它，分组被拖进二级之后就只能落到某一层的
      // 末尾，回不到原来那个位置 —— 用户的原话是「我一个一级目录，拖到二级之后，
      // 就拖不回一级目录了」。后端 node/move 现在接受 index，一次请求就落好位。
      function moveNodeTo(id, parentId, index) {
        req('node/move', { method: 'POST', body: { id: id, parentId: parentId, index: index } })
          .then(function (next) { applyState(next); if (parentId) expand(parentId); flash(T('已移动')) })
          .catch(function (e) { flash(T('移动失败：') + e.message) })
      }

      function moveItemInto(id, nodeId) {
        req('item/move', { method: 'POST', body: { id: id, nodeId: nodeId } })
          .then(function (next) { applyState(next); expand(nodeId); flash(T('已移进这个分组')) })
          .catch(function (e) { flash(T('移动失败：') + e.message) })
      }

      // 同理：条目跨组落到某条的上/下边缘 = 移进那个分组并排在那条旁边。
      function moveItemTo(id, nodeId, index) {
        req('item/move', { method: 'POST', body: { id: id, nodeId: nodeId, index: index } })
          .then(function (next) { applyState(next); if (nodeId) expand(nodeId); flash(T('已移动')) })
          .catch(function (e) { flash(T('移动失败：') + e.message) })
      }

      // 落点在行的哪一段：上下各 25% 是「排到前/后」，中间 50% 是「放进去」。
      // 拿不到布局信息时返回 'into' —— 对整理目录来说，「移进去」比「换个位置」更有用。
      function zoneOf(e) {
        var el = e && e.currentTarget
        var r = el && typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null
        if (!r || !r.height) return 'into'
        var y = (e.clientY || 0) - r.top
        if (y < r.height * 0.25) return 'before'
        if (y > r.height * 0.75) return 'after'
        return 'into'
      }

      // 分组行同时接受两种拖动：别的分组（放进它 / 排到它旁边）、条目（移进它）。
      function nodeDropProps(n, groupKey, sibs) {
        return Object.assign(dragProps('node', n.id, groupKey, sibs), {
          onDragOver: function (e) {
            if (!drag || drag.id === n.id) return
            // 必须 preventDefault，否则浏览器判定「这里不接受放置」
            e.preventDefault()
            try { e.dataTransfer.dropEffect = 'move' } catch (x) {}
            // 条目拖到分组上只有一个含义：放进去
            var zone = drag.kind === 'item' ? 'into' : zoneOf(e)
            if (drag.overId !== n.id || drag.zone !== zone) {
              setDrag({ kind: drag.kind, id: drag.id, overId: n.id, groupKey: drag.groupKey, zone: zone })
            }
          },
          onDrop: function (e) {
            e.preventDefault()
            e.stopPropagation()
            var moving = drag && drag.id
            if (!moving || moving === n.id) { setDrag(null); return }
            suppressClickUntil.current = Date.now() + 400
            var kind = drag.kind
            // 落点**用 drop 事件自己算**，不读 dragover 时写进 state 的 drag.zone。
            //
            // 为什么：dragover 里 setDrag({zone}) 要等一次重渲才生效，而 React 不保证
            // 在 drop 之前渲染完。读旧闭包会拿到 undefined，一路退化到 'into'（放进去）——
            // 表现就是「明明拖到上边缘想换位置，结果变成塞进这个分组」。
            // 集合宿主里重渲更慢，这个时序问题尤其明显（同一个动作时对时错）。
            // drop 事件的 clientY 和 currentTarget 都在手上，现算既准确又不依赖渲染时序。
            var zone = kind === 'item' ? 'into' : zoneOf(e)
            setDrag(null)
            if (kind === 'item') { moveItemInto(moving, n.id); return }
            if (zone === 'into') { moveNodeInto(moving, n.id); return }

            // 落在上下边缘 = 「移到这一行所在的那一层，插在这个位置」。
            //
            // 早期这里无条件走 reorderNodes(groupKey, ...)，只对同层有效：跨层时
            // 源分组根本不在 groupKey 那一层里，moveBefore 拿到的是「不包含自己」的
            // 数组、原样返回，后端再回一句「这些分组不在目标层」。用户的体感就是
            // 「一级目录拖进二级之后拖不回一级了」——只剩「拖成子级」和「同层换位」两条路。
            //
            // 现在分两种情况：
            //   同层 → 还是整层重排（一次请求，order 收敛成 0..n-1）
            //   跨层 → moveNodeTo(源, 目标层, 目标行的下标)，后端一次落好位
            var sourceGroup = drag.groupKey === undefined ? undefined : drag.groupKey
            if (sourceGroup === groupKey) {
              reorderNodes(groupKey, moveBefore(sibs, moving, n.id))
              return
            }
            var at = sibs.indexOf(n.id)
            if (at < 0) at = sibs.length
            moveNodeTo(moving, groupKey, zone === 'after' ? at + 1 : at)
          },
        })
      }

      /**
       * 条目拖放的统一落点处理。
       *
       * 三种情况必须分开，早期一锅端成「整层 reorder」踩过坑：
       *   同组 → 一次 item/reorder 把整层重写成 0..n-1；
       *   跨组 → item/move 带 index（源组和目标组的 order 一起收敛）；
       *   没落在任何一条上（拖到空白）→ 挪到那个分组末尾。
       *
       * before / after 决定插在目标前还是后 —— 用「源在目标前面还是后面」判断，
       * 不用鼠标落在卡片上下半区：网格布局里半区判断会闹脾气。
       */
      function dropItemOn(movingId, targetId, zone) {
        var moving = null
        var target = null
        var all = (s && s.items) || []
        for (var i = 0; i < all.length; i += 1) {
          if (all[i].id === movingId) moving = all[i]
          if (all[i].id === targetId) target = all[i]
        }
        if (!moving || !target || movingId === targetId) return
        var sourceKey = groupKeyOfIt(moving)
        var targetKey = groupKeyOfIt(target)

        if (sourceKey !== targetKey) {
          // 跨组：移进目标那条所在的分组，并插到它旁边。
          // 目标组内的下标要从「不含自己」的整层里算 —— 源不在这一层，
          // 所以直接用整层下标即可，不用像同组那样补偿。
          var list = sibsByGroup[targetKey] || []
          var at = -1
          for (var j = 0; j < list.length; j += 1) if (list[j].id === targetId) at = j
          if (at < 0) at = list.length
          moveItemTo(movingId, nodeIdOfKey(targetKey), zone === 'after' ? at + 1 : at)
          return
        }

        var ids = sibIdsOf(sourceKey)
        var from = ids.indexOf(movingId)
        var to = ids.indexOf(targetId)
        if (from < 0 || to < 0 || from === to) return

        // 「最近打开」视图里同组换位没有意义：上下位置是打开次数算出来的，
        // 不是用户摆的。硬按位置重排会让屏幕和落盘立刻打架（拖完又跳回去）。
        // 跨组移动仍然照做（上面已返回），这里只是拒绝同组换位并说明原因。
        if (sortMode === 'recent') {
          flash(T('「最近打开」里位置是按次数算的，想调顺序先切回「⇅ 手动顺序」'))
          return
        }

        ids.splice(from, 1)
        // 抽出自己之后目标的下标会往前挪一格（如果自己原来在它前面）
        var at = from < to ? to - 1 : to
        // 落中间（'into'）对卡片没有「放进去」的含义，退化成按拖动方向判断：
        // 往下拖插到目标之后、往上拖插到目标之前 —— 这样相邻两张互拖必然换位。
        var insertAfter = zone === 'after' || (zone !== 'before' && from < to)
        ids.splice(at + (insertAfter ? 1 : 0), 0, movingId)
        reorderItems(nodeIdOfKey(sourceKey), ids)
      }

      function dragProps(kind, id, groupKey, siblings) {
        return {
          draggable: 'true',
          onDragStart: function (e) {
            setDrag({ kind: kind, id: id, overId: null, groupKey: groupKey })
            try {
              e.dataTransfer.effectAllowed = 'move'
              // 某些浏览器不 setData 就不触发 drop，塞个占位
              e.dataTransfer.setData('text/plain', id)
            } catch (x) {}
          },
          onDragOver: function (e) {
            if (!drag || drag.kind !== kind || drag.id === id) return
            // 必须 preventDefault，否则浏览器判定「这里不接受放置」
            e.preventDefault()
            try { e.dataTransfer.dropEffect = 'move' } catch (x) {}
            // groupKey 必须一起带上：后面要靠「源层 !== 目标层」来判断这是移动还是排序。
            // 早期这里重建状态时漏了它，跨层拖入就永远退化成同层排序。
            var zone = kind === 'item' ? zoneOf(e) : null
            if (drag.overId !== id || drag.zone !== zone) {
              setDrag({ kind: kind, id: drag.id, overId: id, groupKey: drag.groupKey, zone: zone })
            }
          },
          onDragEnd: function () { setDrag(null) },
          onDrop: function (e) {
            e.preventDefault()
            e.stopPropagation()
            var moving = drag && drag.kind === kind ? drag.id : null
            // 和 nodeDropProps 同理：落点现算，不读 dragover 写进 state 的那个 zone。
            var zone = zoneOf(e)
            setDrag(null)
            if (!moving || moving === id) return
            suppressClickUntil.current = Date.now() + 400
            if (kind === 'item') { dropItemOn(moving, id, zone); return }
            // 分组走的是「同层重排」那条老路，跨层交给 nodeDropProps（它知道 targetKey）
            var next = moveBefore(siblings, moving, id)
            reorderNodes(groupKey, next)
          },
        }
      }

      // 菜单定位：先按点击处（视口坐标）放，渲染后量真实尺寸再翻转/夹取。
      // 估算不行 —— 候选程序列表长短差很多，估小了菜单会溢出面板底部。
      // 这两个 hook 必须在这里注册：下面有 `if (!s) return …` 的早退，
      // 放在早退之后会让「加载完成那一帧」的 hook 数量变化，React 直接报错。
      var menuRef = useRef(null)
      var menuPosSt = useState(null)
      var menuPos = menuPosSt[0]
      var setMenuPos = menuPosSt[1]

      useEffect(function () {
        if (!menu) { if (menuPos) setMenuPos(null); return }
        var el = menuRef.current
        var vw = window.innerWidth || 900
        var vh = window.innerHeight || 600
        var w = (el && el.offsetWidth) || 190
        var hh = (el && el.offsetHeight) || 240
        var x = menu.x || 40
        var y = menu.y || 60
        // 右/下放不下就翻到另一侧，再不行就夹在视口里
        if (x + w > vw - 8) x = Math.max(8, x - w)
        if (y + hh > vh - 8) y = Math.max(8, y - hh)
        // 只在真的变了才 setState：菜单展开子菜单会让尺寸变化、再次进入这里，
        // 无条件 setState 会变成无限重渲染。
        if (menuPos && menuPos.left === x && menuPos.top === y) return
        setMenuPos({ left: x, top: y })
      }, [menu, menuPos])

      // ── 键盘：右键菜单和确认框不能只认鼠标 ──────────────────
      //
      // 挂在 document 上而不是挂在菜单元素上：菜单是 position:fixed 浮层，
      // 焦点经常还留在刚才右键的那张卡片上，挂元素自己收不到按键。
      //
      // 这个 hook 必须注册在下面 `if (!s) return …` 早退**之前**。
      // 第一次写成放在 JSX 前面（早退之后），真机上 s 从 null 变成有值那一帧
      // hook 数量突然多 1 个，React 直接抛 #310「Rendered more hooks than during
      // the previous render」，整个 main 槽位崩掉、面板根本不出现。
      // 迷你 React 不校验 hook 数量，所以 152 个用例全绿也没抓到 —— 这条是
      // 真机冒烟抓出来的。
      useEffect(function () {
        function onKey(e) {
          var key = e && e.key
          if (!key) return

          // Esc：按「谁在最上层」的顺序关。
          // 确认框带遮罩、压在菜单之上，所以它最先；菜单是浮层，比编辑器浅。
          // 顺序错了会出现「按 Esc 关掉了下面的编辑器、确认框还在」这种怪事。
          if (key === 'Escape') {
            if (confirmBox) { setConfirmBox(null); e.stopPropagation?.(); return }
            // 两个数据搬迁对话框压在最上层（遮罩盖住菜单和编辑器），
            // 所以它们比 menu 更该先关 —— 否则按 Esc 关掉了后面的菜单，
            // 前面这个还在，看起来像「Esc 没反应」。
            if (exportPick) { setExportPick(false); e.stopPropagation?.(); return }
            if (importFlow) { setImportFlow(null); e.stopPropagation?.(); return }
            if (menu) { setMenu(null); e.stopPropagation?.(); return }
            if (nodeEd) { setNodeEd(null); return }
            if (editor) { setEditor(null); return }
            // 多选模式放最后：它是最外层的一种「模式」，不是浮层。
            // 要是排在菜单前面，用户右键叫出菜单后按 Esc 会退掉多选、
            // 菜单还挂在屏幕上（因为菜单是 fixed 定位，看着像没反应）。
            if (selMode) { exitSelMode(); e.stopPropagation?.(); return }
            return
          }

          // 菜单开着时：上下键在菜单项之间移动，回车执行当前项。
          if (menu && (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter')) {
            var btns = Array.prototype.slice.call(document.querySelectorAll('.rnv-menu button'))
            if (!btns.length) return
            e.preventDefault?.()
            if (key === 'Enter') {
              var cur = btns.find(function (b) { return b === document.activeElement })
              ;(cur || btns[0]).click()
              return
            }
            var at = btns.findIndex(function (b) { return b === document.activeElement })
            var next = key === 'ArrowDown' ? (at < 0 ? 0 : (at + 1) % btns.length) : (at <= 0 ? btns.length - 1 : at - 1)
            if (typeof btns[next].focus === 'function') btns[next].focus()
            return
          }
        }
        document.addEventListener('keydown', onKey)
        return function () { document.removeEventListener('keydown', onKey) }
      }, [menu, editor, nodeEd, confirmBox, exportPick, importFlow])

      if (err0[0]) {
        return h('div', { className: 'rnv-root' }, h('div', { className: 'rnv-empty' }, T('加载失败：') + err0[0]))
      }
      if (!s) return h('div', { className: 'rnv-root' }, h('div', { className: 'rnv-empty' }, T('读取资源库…')))

      // 树：按 parentId 建索引后递归展开
      var kids = {}
      s.nodes.forEach(function (n) {
        var k = n.parentId || 'root'
        if (!kids[k]) kids[k] = []
        kids[k].push(n)
      })
      Object.keys(kids).forEach(function (k) {
        kids[k].sort(function (a, b) { return (a.order || 0) - (b.order || 0) })
      })

      // 同一个父节点下的分组才能互相拖（跨层级拖动是「移动分组」，走 node/move）
      // 含后代的资源总数。左栏原来只显示「直属于这一组」的条数，
      // 于是「常用网站」有 3 条、它的子分组里还有 5 条，光看左栏会以为只有 3 条 ——
      // 整理目录时最想知道的恰恰是「这个分组一共兜了多少东西」。
      // 一次遍历算完整棵树（自底向上累加），不是每行都重新递归。
      var totalByNode = (function () {
        var direct = {}
        ;(s.items || []).forEach(function (x) {
          var k = x.nodeId == null ? '__root' : x.nodeId
          direct[k] = (direct[k] || 0) + 1
        })
        var kids = {}
        ;(s.nodes || []).forEach(function (n) {
          var p = n.parentId == null ? '__root' : n.parentId
          if (!kids[p]) kids[p] = []
          kids[p].push(n.id)
        })
        var memo = {}
        function sum(id, guard) {
          if (memo[id] != null) return memo[id]
          if (guard > 64) return 0
          var n = direct[id] || 0
          ;(kids[id] || []).forEach(function (cid) { n += sum(cid, guard + 1) })
          memo[id] = n
          return n
        }
        return {
          direct: function (id) { return direct[id] || 0 },
          total: function (id) { return sum(id, 0) },
        }
      })()

      // ---- 右侧明细按子分组分段 ----
      //
      // 选中一个父分组时，原来是把父级直属的和所有子级的铺平成一锅 ——
      // 一条「工作台集合」到底放在父级还是某个子级里，光看卡面分不出来。
      // 这里按「它到底在哪个分组里」切成一段一段，段首写分组名，
      // 就像资源管理器双击一个文件夹：里面既有文件，也有子文件夹的内容。
      //
      // 为什么不是「只显示父级直属的」：左栏明明写着 3/8，右侧却只有 3 条，
      // 用户第一反应是「东西丢了」，还得逐个点进子级才找得回。
      var itemFlow = (function () {
        if (!s) return []
        var flat = function () { return visible.map(function (it) { return { kind: 'item', item: it } }) }
        if (selNode === '*' || selNode === null || selNode === undefined) return flat()
        var byId = {}
        s.nodes.forEach(function (n) { byId[n.id] = n })
        if (!byId[selNode]) return flat()

        // 选中这棵子树（含自己）。和 visible 里那段是一套规则，故意各算一次：
        // 那个是 useMemo（依赖数组固定），这个是每帧现算（要用到后面才建好的 kids）。
        var sub = {}
        sub[selNode] = 1
        var grew = true
        var guard = 0
        while (grew && guard < 64) {
          grew = false
          guard += 1
          s.nodes.forEach(function (n) {
            if (n.parentId && sub[n.parentId] && !sub[n.id]) { sub[n.id] = 1; grew = true }
          })
        }

        // 完整路径（从最外层到这个分组），用来在深层段的标题上交代「它在哪」
        function relPath(id) {
          var names = []
          var cur = byId[id]
          var g = 0
          while (cur && g < 64) { names.unshift(cur.name || ''); cur = cur.parentId ? byId[cur.parentId] : null; g += 1 }
          return names
        }

        var bucket = {}
        visible.forEach(function (it) {
          var k = it.nodeId == null ? '' : String(it.nodeId)
          if (!bucket[k]) bucket[k] = []
          bucket[k].push(it)
        })

        var out = []
        var own = bucket[selNode] || []
        if (own.length) {
          out.push({
            kind: 'head', id: selNode, depth: 0, name: byId[selNode].name || '',
            path: relPath(selNode).join(' › '), count: own.length, own: true,
          })
          own.forEach(function (it) { out.push({ kind: 'item', item: it }) })
        }
        ;(function walk(pid, depth) {
          ;(kids[pid] || []).forEach(function (n) {
            if (!sub[n.id]) return
            var list = bucket[n.id] || []
            if (list.length) {
              out.push({
                kind: 'head', id: n.id, depth: depth, name: n.name || '',
                path: relPath(n.id).join(' › '), count: list.length, own: false,
              })
              list.forEach(function (it) { out.push({ kind: 'item', item: it }) })
            }
            walk(n.id, depth + 1)
          })
        })(selNode, 1)

        // 落在这棵子树之外的（改名/竞态/手改存档都可能出现），别让它凭空消失
        var stray = visible.filter(function (it) { return !sub[it.nodeId == null ? '' : String(it.nodeId)] })
        if (stray.length) {
          out.push({ kind: 'head', id: '', depth: 1, name: T('其它位置'), path: '', count: stray.length, own: false })
          stray.forEach(function (it) { out.push({ kind: 'item', item: it }) })
        }
        return out.length ? out : flat()
      })()

      function nodeSiblings(parentKey) {
        return (kids[parentKey] || []).map(function (n) { return n.id })
      }

      // ---- 分组搜索 ----
      // 命中规则：分组名或备注包含关键字（不分大小写）。
      // 命中的分组要把祖先链一起铺出来，否则它藏在折叠的分组里、搜到了也看不见。
      var nodeQNorm = String(nodeQ || '').trim().toLowerCase()
      var nodeHit = null
      var nodeForceOpen = null
      if (nodeQNorm) {
        nodeHit = {}
        nodeForceOpen = {}
        var byId = {}
        s.nodes.forEach(function (n) { byId[n.id] = n })
        s.nodes.forEach(function (n) {
          if (nodeQNorm && (String(n.name || '').toLowerCase().indexOf(nodeQNorm) >= 0 || String(n.note || '').toLowerCase().indexOf(nodeQNorm) >= 0)) {
            nodeHit[n.id] = true
            var cur = n.parentId
            var guard = 0
            while (cur && byId[cur] && guard < 64) { nodeForceOpen[cur] = true; cur = byId[cur].parentId; guard++ }
          }
        })
      }

      function treeRows(parentKey, depth) {
        var rows = []
        var list = kids[parentKey] || []
        var sibs = nodeSiblings(parentKey)
        var groupKey = parentKey === 'root' ? null : parentKey
        for (var i = 0; i < list.length; i++) {
          var n = list[i]
          // 搜索态下只画「命中的」和「命中项的祖先」，其余收起 ——
          // 否则几百个分组里搜出 1 个，还得自己一层层找它在哪。
          if (nodeQNorm && !(nodeHit[n.id] || nodeForceOpen[n.id])) continue
          var hasKids = Boolean(kids[n.id] && kids[n.id].length)
          var isCollapsed = nodeQNorm ? !(nodeForceOpen[n.id] || nodeHit[n.id]) : collapsed[n.id]
          var ownCount = (s.items || []).filter(function (x) { return x.nodeId === n.id }).length
          rows.push(
            h(
              'div',
              Object.assign({
                key: n.id, className: 'rnv-node', 'data-active': selNode === n.id ? '1' : '0', style: { paddingLeft: 4 },
                // 搜索时把命中的那一行标出来（祖先行不算命中，它只是被铺出来带路的）
                'data-hit': nodeQNorm && nodeHit[n.id] ? '1' : '0',
                onClick: function (node) { return function () { setSelNode(node.id) } }(n),
                onDoubleClick: function (node) { return function () { setNodeEd({ node: node }) } }(n),
                onContextMenu: function (node) {
                  return function (e) {
                    e.preventDefault()
                    e.stopPropagation()
                    // 右键顺带选中它：菜单里的「新建子分组」「删除」都针对这个分组，
                    // 选中态和菜单对象不一致会让人误删别的分组。
                    setSelNode(node.id)
                    openNodeMenu(node, e.clientX, e.clientY)
                  }
                }(n),
                'data-drag': drag && drag.id === n.id ? '1' : '0',
                'data-dragover': drag && drag.overId === n.id && (drag.zone === 'before' || drag.zone === 'after') ? '1' : '0',
                'data-dropinto': drag && drag.overId === n.id && (drag.kind === 'item' || drag.zone === 'into') ? '1' : '0',
              }, nodeDropProps(n, groupKey, sibs)),
              // 深度靠一条带竖线的缩进块表达（宽 depth*14），每层 14px，
              // 层级再深也只是继续右移，没有上限。
              depth ? h('span', { className: 'rnv-indent', style: { width: depth * 14 } }) : null,
              h('span', {
                className: 'rnv-caret',
                'data-hit': hasKids ? '1' : '0',
                // 搜索状态下展开/折叠由关键字接管（命中就自动铺祖先链），
                // 这里再挂 onClick 只会让用户点了没反应，像坏了。索性不给点，
                // 并把光标改成 default —— 点不动要看得出来。
                'data-static': nodeQNorm ? '1' : '0',
                title: nodeQNorm ? T('搜索时层级自动铺开，清掉关键字就恢复原来的折叠') : undefined,
                style: !hasKids ? { opacity: 0 } : nodeQNorm ? { cursor: 'default', opacity: 0.35 } : undefined,
                onClick: nodeQNorm
                  ? undefined
                  : function (node) { return function (e) { e.stopPropagation(); setCollapsed(Object.assign({}, collapsed, (function () { var o = {}; o[node.id] = !collapsed[node.id]; return o })())) } }(n),
              }, hasKids ? (isCollapsed ? '▸' : '▾') : '·'),
              h('span', { className: 'rnv-node-name' }, (n.icon ? n.icon + ' ' : '') + n.name),
              // 条目数常显：整理目录时最常问的就是「这组里到底有没有东西」，
              // 悬停才显示等于没显示。
              (function () {
                var tot = totalByNode.total(n.id)
                if (!tot) return null
                // 有后代资源时写成「3/8」：3 是本层直属，8 是这个分组一共兜住的。
                // 只写一个数字会让「子分组里的资源」在左栏彻底不可见。
                var label = tot > ownCount ? ownCount + '/' + tot : String(tot)
                return h('span', {
                  className: 'rnv-node-count',
                  title: tot > ownCount ? T('本层 ') + ownCount + T(' 条，含子分组共 ') + tot + T(' 条') : T('共 ') + tot + T(' 条'),
                }, label)
              })(),
              h('button', {
                className: 'rnv-node-more',
                title: T('更多'),
                onClick: function (node) {
                  return function (e) {
                    e.stopPropagation()
                    var r = e.currentTarget.getBoundingClientRect()
                    openNodeMenu(node, r.left, r.bottom + 2)
                  }
                }(n),
              }, '⋯'),
              h('button', { className: 'rnv-node-del', title: T('删除分组'), onClick: function (node) { return function (e) { e.stopPropagation(); removeNode(node) } }(n) }, '×'),
            ),
          )
          if (hasKids && !isCollapsed) rows = rows.concat(treeRows(n.id, depth + 1))
        }
        return rows
      }

      // 只要有一个分组是展开的，就说明现在点「⊟」是折叠；全折叠时才显示「⊞」。
      var allCollapsed = s.nodes.length > 0 && s.nodes.every(function (n) { return collapsed[n.id] })
      function toggleAll() {
        if (allCollapsed) { setCollapsed({}); return }
        var o = {}
        s.nodes.forEach(function (n) { o[n.id] = true })
        setCollapsed(o)
      }

      var totalNodeCount = s.nodes.length
      var view = (s.settings && s.settings.view) || 'board'

      // ---- 右键菜单渲染 ----
      // 菜单定位的 hook 注册在上面（跟其他 hook 在一起），这里只负责画。
      function menuBtn(label, onClick, opts) {
        opts = opts || {}
        return h('button', {
          key: opts.key || label,
          className: opts.current ? 'rnv-menu-on' : (opts.sub ? 'rnv-sub' : ''),
          'data-danger': opts.danger ? '1' : '0',
          onClick: function (e) { e.stopPropagation(); onClick() },
        }, label)
      }

      function renderMenu() {
        var m = menu
        var pos = menuPos || { left: m.x || 40, top: m.y || 60 }
        var style = { left: pos.left, top: pos.top }
        var box = function () { return Array.prototype.slice.call(arguments) }
        var kidsOut = []

        if (m.kind === 'node') {
          var node = m.node
          kidsOut.push(h('div', { className: 'rnv-menu-h' }, T('分组')))
          kidsOut.push(menuBtn(T('＋ 新建子分组'), function () { setNodeEd({ parentId: node.id }); setMenu(null) }))
          kidsOut.push(menuBtn(T('＋ 在这里添加资源'), function () { setEditor({ nodeId: node.id }); setMenu(null) }))
          kidsOut.push(h('hr'))
          kidsOut.push(menuBtn(T('✎ 重命名 / 改图标'), function () { setNodeEd({ node: node }); setMenu(null) }))
          kidsOut.push(menuBtn(T('📂 只看这一组'), function () { setSelNode(node.id); setMenu(null) }))
          kidsOut.push(h('hr'))
          kidsOut.push(menuBtn(T('✕ 删除分组'), function () { removeNode(node); setMenu(null) }, { danger: true }))
          return h('div', { ref: menuRef, className: 'rnv-menu', style: style, onMouseDown: function (e) { e.stopPropagation() } }, box.apply(null, kidsOut))
        }

        var item = m.item
        // 命令类型也有候选了（用什么 shell 执行），所以不再算「没有候选」。
        var noCands = item.type === 'text'
        // 命令条目的候选是「谁执行它」，文案不能说成「用什么打开」——
        // 同一个按钮在两种类型下是两个意思，混用会让人以为点下去会启动一个 GUI。
        var isCmd = item.type === 'cmd'
        kidsOut.push(h('div', { className: 'rnv-menu-h' }, labelOf(item.type) + (item.pinned ? T(' · 已置顶') : '')))
        if (item.type === 'text') {
          // 文本条目没有「打开」这回事，第一项给「查看全文」。
          // 复制仍然单列——查看器里也有复制按钮，但菜单里少一项的话，
          // 只想复制的人会以为这功能没了。
          kidsOut.push(menuBtn(T('👁 查看全文'), function () { setViewer(item); setMenu(null) }))
          kidsOut.push(menuBtn(T('⧉ 复制全文'), function () { copyRich(item, T('已复制全文')); setMenu(null) }))
          // 混合内容默认不再往剪贴板里塞 image/png（塞了钉钉会让人选、微信会只贴图），
          // 所以「就要这张图」和「整段当图贴」各给一个出口，别让它只能靠编辑框里手动另存。
          if (richHasImage(String(item.target || ''))) {
            kidsOut.push(menuBtn(T('🖼 只复制图片'), function () { copyImageOnly(item); setMenu(null) }))
            // 默认档 rich 只给 html，钉钉会剥掉图、只剩文字。这一项把整条压成一张
            // 长图、剪贴板里**只放 png**：钉钉不弹选择框，直接贴全。
            kidsOut.push(menuBtn(T('📋 复制成整段图（钉钉用）'), function () { copyAsShot(item); setMenu(null) }))
          }
        } else {
          kidsOut.push(menuBtn(T('↗ 打开'), function () { openItem(item, item.openerIndex); setMenu(null) }))
        }
        if (!noCands) {
          if (item.openers && item.openers.length) {
            kidsOut.push(menuBtn(T('↗ 用 ') + ((item.openers[item.openerIndex || 0] || {}).label || T('选定程序')) + T(' 打开'), function () { openItem(item, item.openerIndex); setMenu(null) }))
          }
          // 「恢复默认」提到外层：原来它埋在「用其它程序打开」子菜单的**展开之后**，
          // 要先展开候选才看得见 —— 而想恢复默认的人恰恰是「这个程序不对，
          // 我想回到系统默认」，让他先去翻那份程序清单是没有道理的。
          // 用户原话（m28759 末句）：「恢复默认打开程序这个还是要啊」。
          // 只在真的设过打开方式时出现：没设过的时候它是空的，摆在那里只是个死按钮。
          if (item.openers && item.openers.length) {
            kidsOut.push(menuBtn(isCmd ? T('↺ 改回系统默认终端') : T('↺ 改回系统默认程序'), function () { useSystemDefault(item) }))
          }
          // 候选程序收进子菜单：之前 40 个候选直接铺在菜单里，菜单比屏幕还长，
          // 「编辑」「删除」得滚半天才找得到。
          kidsOut.push(menuBtn((m.showCands ? '▾ ' : '▸ ') + (m.loading
            ? T('查找可用程序…')
            : isCmd ? T('用其它终端执行') : T('用其它程序打开')), function () {
            setMenu(function (mm) { return mm ? Object.assign({}, mm, { showCands: !mm.showCands }) : mm })
          }))
          if (m.showCands) {
            if (m.loading) {
              kidsOut.push(h('div', { className: 'rnv-menu-empty' }, T('正在问系统有哪些程序…')))
            } else if (!(m.cands || []).length) {
              kidsOut.push(h('div', { className: 'rnv-menu-empty' }, isCmd ? T('没找到能执行命令的终端') : T('这个类型没找到可选的程序')))
            } else {
              var candBox = (m.cands || []).map(function (c, i) {
                var current = (item.openers || [])[0] && ((item.openers[0] || {}).cmd === c.cmd)
                return menuBtn((current ? '✓ ' : '') + c.label, function () { openOnce(item, c) }, { key: 'c' + i, current: current, sub: true })
              })
              kidsOut.push(h('div', { className: 'rnv-menu-cands', 'data-testid': 'menu-shells' }, candBox))
            }
          }
          // 「从已安装应用里挑」—— 主动挑，不是等人从候选里认。
          //
          // 为什么单列一项而不是并进上面的子菜单（用户原话：「我要所有可以选应用
          // 的地方,都要可以从已安装应用里选,或者挑打开程序」）：上面那份是按类型算的
          // 候选（网址只给浏览器、文件夹只给编辑器），有倾向；而「我知道要用哪个」
          // 需要的正是反过来 —— 本机装了什么都列出来。两者的取数不同，混一起会互相削弱。
          //
          // 命令类型不给这一项：那里要的是「谁会执行这段命令」，而应用清单里绝大多数
          // 程序拿到一段命令文本只会忽略它或者报错。列出来等于给用户一条走不通的路。
          if (!isCmd) {
            kidsOut.push(menuBtn((m.showApps ? '▾ ' : '▸ ') + (m.appsLoading ? T('读取已安装的应用…') : T('🔍 从已安装应用里挑')), function () {
              toggleInstalledApps(item)
            }))
            if (m.showApps) {
              if (m.appsLoading) {
                kidsOut.push(h('div', { className: 'rnv-menu-empty' }, T('正在列本机装了哪些应用…')))
              } else if (!(m.apps || []).length) {
                kidsOut.push(h('div', { className: 'rnv-menu-empty' }, T('没读到已安装的应用（可能是这台机器没登记 App Paths）')))
              } else {
                var appBox = (m.apps || []).map(function (c, i) {
                  var current = (item.openers || [])[0] && ((item.openers[0] || {}).cmd === c.cmd)
                  return menuBtn(
                    (current ? '✓ ' : '') + c.label + (c.learned ? T(' · 你挑过的') : ''),
                    function () { openOnce(item, c) },
                    { key: 'a' + i, current: current, sub: true },
                  )
                })
                kidsOut.push(h('div', { className: 'rnv-menu-cands', 'data-testid': 'menu-apps' }, appBox))
              }
            }
          }
        }
        kidsOut.push(h('hr'))
        kidsOut.push(menuBtn('📌 ' + (item.pinned ? T('取消置顶') : T('置顶')), function () {
          req('item', { method: 'POST', body: { id: item.id, pinned: !item.pinned } }).then(applyState).catch(function () {})
          setMenu(null)
        }))
        kidsOut.push(menuBtn(T('✎ 编辑'), function () { setEditor({ item: item, nodeId: item.nodeId }); setMenu(null) }))
        if (item.type !== 'text') {
          // 文本条目的 target 就是正文本身，「复制路径」对它是句废话（上面已有复制全文）
          kidsOut.push(menuBtn(T('⧉ 复制路径'), function () { copyText(item.target, T('已复制')); setMenu(null) }))
        }
        if (!noCands) {
          kidsOut.push(menuBtn(T('⌨ 复制打开命令'), function () {
            req('open', { method: 'POST', body: { id: item.id, openerIndex: item.openerIndex, dryRun: true } })
              .then(function (j) { copyText((j && j.command) || '', T('已复制命令')); setMenu(null) })
              .catch(function (e) { flash(e.message) })
          }))
          kidsOut.push(menuBtn(T('📂 在文件夹中显示'), function () { revealItem(item) }))
        }
        kidsOut.push(h('hr'))
        kidsOut.push(menuBtn(T('✕ 删除'), function () { removeItem(item); setMenu(null) }, { danger: true }))
        return h('div', { ref: menuRef, className: 'rnv-menu', style: style, onMouseDown: function (e) { e.stopPropagation() } }, box.apply(null, kidsOut))
      }

      function renderConfirm() {
        if (!confirmBox) return null
        return h('div', { className: 'rnv-mask', onMouseDown: function (e) { if (e.target === e.currentTarget) setConfirmBox(null) } },
          h('div', { className: 'rnv-confirm' },
            h('h4', null, confirmBox.title),
            h('p', null, confirmBox.text),
            h('div', { className: 'rnv-confirm-foot' },
              h('button', { className: 'rnv-btn', onClick: function () { setConfirmBox(null) } }, T('取消')),
              h('button', {
                className: 'rnv-btn',
                'data-danger': confirmBox.danger ? '1' : '0',
                // 危险操作默认焦点落在「取消」上，不是落在「删除」上 ——
                // 一路回车就把东西删了，那是键盘交互最不该出的事。
                autoFocus: false,
                onClick: function () {
                  var fn = confirmBox.onOk
                  setConfirmBox(null)
                  if (typeof fn === 'function') fn()
                },
              }, confirmBox.okText || T('确定')),
            ),
          ),
        )
      }

      // ── 键盘 hook 已上移到早退之前（见上面那段注释：放在这里会抛 React #310）
      return h(
        'div',
        { className: 'rnv-root', style: { position: 'relative' } },
        // 左栏
        h(
          'div',
          { className: 'rnv-side' },
          h('div', { className: 'rnv-side-head' },
            h('span', null, T('资源库')),
            h('span', { style: { display: 'flex', gap: 4 } },
              h('button', { className: 'rnv-btn', style: { padding: '1px 6px' }, title: allCollapsed ? T('全部展开') : T('全部折叠'), onClick: function () { toggleAll() } }, allCollapsed ? '⊞' : '⊟'),
              h('button', { className: 'rnv-btn', style: { padding: '1px 6px' }, title: T('新建分组（建在当前选中的分组里面）'), onClick: function () { setNodeEd({ parentId: selNode === '*' || selNode === null ? null : selNode }) } }, '＋'),
              // 「还原默认分组」和「新建分组」摆在一起，因为它们干的是同一件事：
              // 往左栏里加分组。放进设置页的话，用户会以为那是另一套东西。
              h('button', { className: 'rnv-btn', style: { padding: '1px 6px' }, title: T('还原默认分组（只补缺的，已有的一个都不动）'), 'data-testid': 'restore-presets', onClick: function () { restorePresets() } }, '↺'),
            ),
          ),
          // 分组搜索：层级一深，找那个分组比翻列表还慢。这里只过滤左栏，
          // 不动右栏的资源筛选 —— 两件事分开，互不干扰。
          totalNodeCount
            ? h(
                'div',
                { className: 'rnv-side-search' },
                h('input', {
                  className: 'rnv-input',
                  placeholder: T('找分组…'),
                  value: nodeQ,
                  onChange: function (e) { setNodeQ(e.target.value) },
                }),
                nodeQ ? h('button', { className: 'rnv-clear', onClick: function () { setNodeQ('') } }, T('清除')) : null,
              )
            : null,
          h(
            'div',
            { className: 'rnv-tree', ref: function (el) { scrollRef.current.tree = el }, onScroll: function () { noteScroll() } },
            // 「全部资源」只是个筛选视图，不是真正的去处，不给它挂 drop；
            // 「未分组」是真正的去处（nodeId = null），条目拖上去就是「取消分组」。
            h('div', { className: 'rnv-node', 'data-active': selNode === '*' ? '1' : '0', onClick: function () { setSelNode('*') } },
              h('span', { className: 'rnv-caret' }, ''),
              h('span', { className: 'rnv-node-name' }, T('全部资源')),
              h('span', { style: { fontSize: 10, opacity: 0.5 } }, String(s.items.length)),
            ),
            h('div', Object.assign({
              className: 'rnv-node', 'data-active': selNode === null ? '1' : '0', onClick: function () { setSelNode(null) },
              'data-dropinto': drag && drag.kind === 'item' && drag.overId === '__root' ? '1' : '0',
    }, {
      onDragOver: function (e) {
        if (!drag || drag.kind !== 'item') return
        e.preventDefault()
        try { e.dataTransfer.dropEffect = 'move' } catch (x) {}
        if (drag.overId !== '__root') setDrag({ kind: 'item', id: drag.id, overId: '__root', groupKey: drag.groupKey })
      },
      onDragEnd: function () { setDrag(null) },
      onDrop: function (e) {
        e.preventDefault()
        e.stopPropagation()
        var moving = drag && drag.kind === 'item' ? drag.id : null
        setDrag(null)
        if (!moving) return
        suppressClickUntil.current = Date.now() + 400
        // 拖到「未分组」= 取消归属。后端 item/move 收到 nodeId:null 会写成 ROOT。
        moveItemInto(moving, null)
      },
    }),
              h('span', { className: 'rnv-caret' }, ''),
              h('span', { className: 'rnv-node-name' }, T('未分组')),
              h('span', { style: { fontSize: 10, opacity: 0.5 } }, String(s.items.filter(function (x) { return !x.nodeId }).length)),
            ),
            treeRows('root', 0),
            // 最外层落点。
            //
            // 这是「拖回一级」的第二条路：把二级目录拖到树底这片空白上，
            // 就是「移回最外层」。单靠「拖到某个一级目录的边缘」也行，但那要求
            // 屏幕上必须有一个一级目录可见 —— 全折叠的时候就没有了。
            h('div', {
              className: 'rnv-rootdrop',
              'data-on': drag && drag.kind === 'node' && drag.overId === '__rootdrop' ? '1' : '0',
              onDragOver: function (e) {
                if (!drag || drag.kind !== 'node') return
                e.preventDefault()
                try { e.dataTransfer.dropEffect = 'move' } catch (x) {}
                if (drag.overId !== '__rootdrop') setDrag({ kind: 'node', id: drag.id, overId: '__rootdrop', groupKey: drag.groupKey })
              },
              onDragEnd: function () { setDrag(null) },
              onDrop: function (e) {
                e.preventDefault()
                e.stopPropagation()
                var moving = drag && drag.kind === 'node' ? drag.id : null
                setDrag(null)
                if (!moving) return
                suppressClickUntil.current = Date.now() + 400
                // 1e9 = 「放到最外层末尾」。后端会夹到该层实际长度，不用先数。
                moveNodeTo(moving, null, 1e9)
                flash(T('已移回最外层'))
              },
            }, drag && drag.kind === 'node' ? T('放到这里 = 移回最外层') : ''),
            nodeQNorm ? h('div', { className: 'rnv-hint' }, (function () {
              var hitCount = Object.keys(nodeHit || {}).length
              return hitCount ? (T('找到 ') + hitCount + T(' 个分组（直接上级都铺出来了）')) : T('没有名字像这样的分组')
            })()) : null,
            totalNodeCount ? h('div', { className: 'rnv-hint' }, T('拖中间 = 放进去 · 拖边缘 = 换位置')) : null,
            !totalNodeCount ? h('div', { style: { padding: '8px 8px', fontSize: 11, opacity: 0.6, lineHeight: 1.7 } }, T('还没有分组。点上面的 ＋ 建一个，比如「项目」「参考网站」「常用工具」。')) : null,
          ),
        ),
        // 右栏
        h(
          'div',
          { className: 'rnv-main' },
          h(
            'div',
            { className: 'rnv-bar' },
            h('input', { className: 'rnv-input', placeholder: T('搜索标题 / 路径 / 标签…'), value: q, onChange: function (e) { setQ(e.target.value) } }),
            h('button', { className: 'rnv-btn', title: T('切换视图'), onClick: function () { setView(view === 'board' ? 'list' : 'board') } }, view === 'board' ? T('▤ 列表') : T('▦ 看板')),
            // 排序切换：「手动顺序」是拖出来的顺序，「最近打开」按打开次数 + 时间。
            // 两态按钮而不是下拉 —— 只有两种排序，下拉要多点一下，不值。
            h('button', {
              className: 'rnv-btn',
              'data-primary': sortMode === 'recent' ? '1' : '0',
              title: sortMode === 'recent'
                ? T('现在按最近打开排（点一下回到手动拖的顺序）')
                : T('现在按你自己拖的顺序排（点一下换成最近打开的）'),
              onClick: function () { setSort(sortMode === 'recent' ? 'order' : 'recent') },
            }, sortMode === 'recent' ? T('🕘 最近打开') : T('⇅ 手动顺序')),
            h(DataMenu, {
              onExport: exportAll,
              onExportPick: openExportPick,
              onExportHtml: exportHtml,
              onImport: openImport,
              onBookmarks: openBookmarks,
              onBookmarksRead: openBookmarksRead,
              onDuplicates: function () { setDupOpen(true) },
              onReplace: replaceAll,
            }),
            h('button', { className: 'rnv-btn', 'data-primary': '1', onClick: function () { setEditor({ nodeId: selNode === '*' || selNode === null ? null : selNode }) } }, T('＋ 添加')),
            // 设置入口。齿轮放在「多选」之前、视图/排序/备份之后：
            // 它是最低频的那个，但也不能收进「备份」下拉 —— 那里全是
            // 「我的数据在谁手上」的动作，混一个剪贴板设置进去语义就散了。
            h('button', {
              className: 'rnv-btn',
              title: T('设置（复制到钉钉 / 微信时放什么）'),
              'aria-label': T('设置'),
              onClick: function () { setSettingsOpen(true) },
            }, '⚙'),
            // 多选入口。放在最后（挨着「＋ 添加」）而不是最前：它是低频动作，
            // 天天用的搜索框和视图切换应该先看到。
            h('button', {
              className: 'rnv-btn',
              'data-on': selMode ? '1' : '0',
              title: selMode ? T('退出多选（Esc 也能退）') : T('多选：勾几条一起删'),
              onClick: function () { if (selMode) exitSelMode(); else setSelMode(true) },
            }, selMode ? T('✓ 多选中') : T('☑ 多选')),
          ),
          // 多选工具栏：只在多选模式下出现，替掉统计行那一窄条的位置。
          // 不放进 .rnv-bar 是因为那一行已经有 6 个控件，再加「全选 / 删掉 N 条」
          // 会挤成两行、把搜索框压变形。
          selMode
            ? h(
                'div',
                { className: 'rnv-selbar' },
                h('span', { className: 'rnv-selcount' }, T('已勾选 ') + selIdList().length + T(' 条')),
                h('button', { className: 'rnv-btn', onClick: toggleSelAll }, T('全选当前 ') + visible.length + T(' 条')),
                h('button', { className: 'rnv-btn', onClick: function () { setSelIds({}); setSelAnchor(null) } }, T('全不选')),
                // 批量改标签 / 批量移动。和「删除」并排放在同一根工具条上：
                // 用户勾完一批想干的事本来就是「一起改点什么」，不该再分两个入口。
                h('button', {
                  className: 'rnv-btn',
                  'data-testid': 'bulk-tags',
                  disabled: !selIdList().length,
                  onClick: function () { setBulk({ kind: 'tag', ids: selIdList() }) },
                }, T('🏷 改标签')),
                h('button', {
                  className: 'rnv-btn',
                  'data-testid': 'bulk-move',
                  disabled: !selIdList().length,
                  onClick: function () { setBulk({ kind: 'move', ids: selIdList() }) },
                }, T('📁 移到分组')),
                h('button', {
                  className: 'rnv-btn', 'data-danger': '1', 'data-primary': selIdList().length ? '1' : '0',
                  disabled: !selIdList().length,
                  onClick: removeSelected,
                }, selIdList().length ? T('🗑 删除勾选的 ') + selIdList().length + T(' 条') : T('🗑 删除勾选的')),
                h('span', { className: 'rnv-selhint' }, T('点一下勾一条 · 按住 Shift 点可连选一段 · Esc 退出')),
              )
            : null,
          h(
            'div',
            { className: 'rnv-filters' },
            // 类型是「这条资源是什么」，标签是「这条资源属于哪类事」，两者可以叠加，
            // 但必须一眼看出是两种筛选 —— 所以各占一行，行首有字，标签用虚线框。
            h(
              'div',
              { className: 'rnv-filter-row', 'data-filter': 'type' },
              h('span', { className: 'rnv-filter-h' }, T('类型')),
              TYPES.map(function (t) {
                var on = selTypes.indexOf(t.v) >= 0
                return h('button', {
                  key: t.v, className: 'rnv-chip', 'data-kind': 'type', 'data-on': on ? '1' : '0',
                  onClick: function () {
                    setSelTypes(on ? selTypes.filter(function (x) { return x !== t.v }) : selTypes.concat([t.v]))
                  },
                }, t.glyph + ' ' + t.label)
              }),
              selTypes.length ? h('button', { className: 'rnv-clear', onClick: function () { setSelTypes([]) } }, T('清除')) : null,
            ),
            h(
              'div',
              { className: 'rnv-filter-row', 'data-filter': 'tag' },
              h('span', { className: 'rnv-filter-h' }, T('标签')),
              (s.tags || []).length
                ? (s.tags || []).slice(0, 16).map(function (t) {
                    var on = selTags.indexOf(t.tag) >= 0
                    return h('button', {
                      key: 'tag' + t.tag, className: 'rnv-chip', 'data-kind': 'tag', 'data-on': on ? '1' : '0',
                      onClick: function () { setSelTags(on ? selTags.filter(function (x) { return x !== t.tag }) : selTags.concat([t.tag])) },
                    }, '#' + t.tag + ' ' + t.count)
                  })
                : h('span', { style: { fontSize: 11, opacity: 0.5 } }, T('还没有标签 —— 编辑资源时可以给它加，像「开发」「参考」「工作区」')),
              selTags.length ? h('button', { className: 'rnv-clear', onClick: function () { setSelTags([]) } }, T('清除')) : null,
            ),
            selTags.length || selTypes.length || q
              ? h('div', { style: { display: 'flex' } }, h('button', { className: 'rnv-clear', onClick: function () { setSelTags([]); setSelTypes([]); setQ('') } }, T('清除全部筛选')))
              : null,
          ),
          h('div', { className: 'rnv-stat' },
            s.stats.nodes + T(' 个分组 · ') + s.stats.items + T(' 条资源 · ') + s.stats.tags + T(' 个标签') +
            (visible.length !== s.stats.items ? T(' · 当前显示 ') + visible.length + T(' 条') : '') +
            (visible.length > 1 ? T(' · 拖着卡片换位置，拖到别的分组上就移进去') : '') +
            T(' · 数据文件 ') + ((meta && meta.dataFile) || 'state.json')),
          h(
            'div',
            {
              className: 'rnv-body',
              ref: function (el) { scrollRef.current.main = el },
              onScroll: function () { noteScroll() },
            },
            !visible.length
              ? h(
                  'div',
                  { className: 'rnv-empty' },
                  s.items.length ? T('没有匹配的资源。试试清掉筛选条件。') : h('div', null,
                    h('div', null, T('资源库还是空的。')),
                    h('div', { style: { marginTop: 8 } }, T('点右上角「＋ 添加」，把常用的网址、项目目录、文档、启动脚本都收进来 ——')),
                    h('div', null, T('以后在这个面板里一眼看全、点一下就打开。')),
                  ),
                )
              : (function () {
                  // 把 itemFlow 切成「段」：每段 = 一个分组标题 + 它自己的那些条目。
                  // 平铺视图（全部资源 / 未分组 / 搜索命中分散在各组）进来时整份只有
                  // 一段、且没有标题，渲染出来和以前一模一样 —— 别为了这个功能
                  // 让最常见的那种视图也长出分组标题。
                  var segs = []
                  var cur = null
                  itemFlow.forEach(function (node) {
                    if (node.kind === 'head') { cur = { head: node, items: [] }; segs.push(cur) }
                    else {
                      if (!cur) { cur = { head: null, items: [] }; segs.push(cur) }
                      cur.items.push(node.item)
                    }
                  })
                  var grouped = segs.some(function (sd) { return Boolean(sd.head) })

                  function cardOf(item) {
                    var missing = probes[item.id] === false
                    var dragable = canDragItems ? dragProps('item', item.id, groupKeyOfIt(item), sibIdsOf(groupKeyOfIt(item))) : {}
                    return h(
                      'div',
                      Object.assign({
                        key: item.id, className: 'rnv-card',
                        'data-pinned': item.pinned ? '1' : '0',
                        'data-missing': missing ? '1' : '0',
                        'data-sel': selMode && selIds[item.id] ? '1' : '0',
                        'data-selmode': selMode ? '1' : '0',
                        'data-drag': drag && drag.id === item.id ? '1' : '0',
                        'data-dragover': drag && drag.overId === item.id ? '1' : '0',
                        title: item.target + (item.note ? '\n' + item.note : ''),
                        onClick: function (it) { return function (e) { if (e.button === 0) clickItem(it, e.shiftKey) } }(item),
                        onContextMenu: function (it) { return function (e) { e.preventDefault(); e.stopPropagation(); openItemMenu(it, e.clientX, e.clientY) } }(item),
                      }, dragable),
                      h('div', { className: 'rnv-card-top' },
                        h('span', null, (item.icon || glyphOf(item.type))),
                        h('span', { className: 'rnv-card-title' }, item.title),
                        item.pinned ? h('span', { style: { fontSize: 10, opacity: 0.6 } }, '📌') : null,
                        missing ? h('span', { className: 'rnv-badge' }, T('找不到')) : null,
                      ),
                      // 文本条目显示正文本身（多行 + 缩略图），不是那一行灰字。
                      // 其余类型照旧显示 target —— 对它们来说 target 就是「它在哪」。
                      item.type === 'text'
                        ? h(RichText, { text: item.target, compact: true })
                        : h('div', { className: 'rnv-card-target' }, item.target),
                      item.openers && item.openers.length
                        ? h('div', { className: 'rnv-openwith' }, T('用 ') + ((item.openers[item.openerIndex || 0] || item.openers[0] || {}).label || '?') + T(' 打开'))
                        : null,
                      item.tags && item.tags.length
                        ? h('div', { className: 'rnv-card-tags' }, item.tags.slice(0, 4).map(function (t) { return h('span', { key: t, className: 'rnv-card-tag' }, '#' + t) }))
                        : null,
                    )
                  }

                  function rowOfItem(item) {
                    var missing = probes[item.id] === false
                    return h(
                      'div',
                      Object.assign({
                        key: item.id, className: 'rnv-row',
                        'data-drag': drag && drag.id === item.id ? '1' : '0',
                        'data-dragover': drag && drag.overId === item.id ? '1' : '0',
                        'data-sel': selMode && selIds[item.id] ? '1' : '0',
                        'data-selmode': selMode ? '1' : '0',
                        title: item.target,
                        onClick: function (it) { return function (e) { clickItem(it, e && e.shiftKey) } }(item),
                        onContextMenu: function (it) { return function (e) { e.preventDefault(); e.stopPropagation(); openItemMenu(it, e.clientX, e.clientY) } }(item),
                      }, canDragItems ? dragProps('item', item.id, groupKeyOfIt(item), sibIdsOf(groupKeyOfIt(item))) : {}),
                      h('span', null, (item.icon || glyphOf(item.type))),
                      h('span', { style: { fontWeight: 600, maxWidth: '34%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.title),
                      // 列表里也是：文本条目的「目标」是正文，只留一行就回到老问题了。
                      // 这里给两行、末尾省略 —— 列表行高固定，给太多行会把行高撑开。
                      item.type === 'text'
                        ? h('span', { className: 'rnv-row-target rnv-row-text' }, String(item.target || '').replace(/\s+/g, ' ').slice(0, 120))
                        : h('span', { className: 'rnv-row-target' }, item.target),
                      item.openers && item.openers.length
                        ? h('span', { className: 'rnv-openwith' }, T('用 ') + ((item.openers[item.openerIndex || 0] || item.openers[0] || {}).label || '?') + T(' 打开'))
                        : null,
                      missing ? h('span', { className: 'rnv-badge' }, T('找不到')) : null,
                      item.pinned ? h('span', { style: { fontSize: 10, opacity: 0.6 } }, '📌') : null,
                      h('button', { className: 'rnv-btn', style: { padding: '1px 6px' }, onClick: function (it) { return function (e) { e.stopPropagation(); setEditor({ item: it, nodeId: it.nodeId }) } }(item) }, T('改')),
                      h('button', { className: 'rnv-btn', style: { padding: '1px 6px' }, onClick: function (it) { return function (e) { e.stopPropagation(); removeItem(it) } }(item) }, T('删')),
                    )
                  }

                  function headOf(head) {
                    return h('div', {
                      key: 'head:' + head.id,
                      className: 'rnv-flowhead',
                      'data-own': head.own ? '1' : '0',
                      'data-depth': String(head.depth || 0),
                      style: { paddingLeft: 8 + (head.depth || 0) * 12 },
                      title: T('这一段的资源就放在「') + head.name + T('」这个分组里'),
                    },
                      h('span', { className: 'rnv-flowhead-name' }, head.name),
                      head.own ? h('span', { className: 'rnv-flowhead-tag' }, T('本层')) : null,
                      h('span', { className: 'rnv-flowhead-count' }, String(head.count)),
                    )
                  }

                  var renderSeg = function (sd) {
                    if (!sd.items.length) return null
                    return h('div', { key: 'seg:' + (sd.head ? sd.head.id : 'flat'), className: 'rnv-flowsec' },
                      sd.head ? headOf(sd.head) : null,
                      view === 'board'
                        ? h('div', { className: 'rnv-board' }, sd.items.map(cardOf))
                        : h('div', { className: 'rnv-list' }, sd.items.map(rowOfItem)),
                    )
                  }

                  if (!grouped) {
                    return view === 'board'
                      ? h('div', { className: 'rnv-board' }, segs[0].items.map(cardOf))
                      : h('div', { className: 'rnv-list' }, segs[0].items.map(rowOfItem))
                  }
                  return h('div', { className: 'rnv-flow' }, segs.map(renderSeg))
                })(),
          ),
        ),
        // 覆盖层 + 右键菜单
        //
        // 定位踩过一个坑：之前用 `position:absolute` + clientX/clientY。
        // clientX/Y 是**视口**坐标，而 absolute 是相对 rnv-root 定位的，
        // 实测菜单整体右移了 279px（正好等于 rnv-root 的 left 偏移），
        // 点卡片右下角菜单会跑到面板外面去。
        // 现在统一 `position:fixed`（见 CSS）+ 视口坐标，并做翻转/夹取。
        menu ? h('div', { style: { position: 'fixed', inset: 0, zIndex: 55 }, onMouseDown: function () { setMenu(null) }, onContextMenu: function (e) { e.preventDefault(); setMenu(null) } }) : null,
        menu ? renderMenu() : null,
        editor
          ? h(ItemEditor, {
              // key 不能省：同一个位置、同一个类型，React 会直接复用上一次的
              // 组件实例，于是 useState 的初始值只在**第一次**挂载时算一次 ——
              // 从「编辑 A」切到「编辑 B」、或从恢复出来的编辑框切到「＋ 添加」
              // 点出来的新编辑框，分组下拉会停在 A 的分组 / 停成「最外层」。
              // 冒烟里抓到过：props.nodeId 已经是对的分组 id，groupKey 还是 ROOT。
              key: editor.item ? 'item:' + editor.item.id : 'new:' + (editor.nodeId == null ? '' : String(editor.nodeId)),
              item: editor.item,
              nodeId: editor.nodeId,
              state: s,
              onCancel: function () { setEditor(null) },
              onSaved: function (next) { applyState(next); setEditor(null); flash(T('已保存')) },
              // 编辑器里的「选打开程序」把确认交回来弹：Panel 的 confirmBox
              // 渲染在编辑器之后，遮罩天然压在对话框上面（编辑器自己再套一层
              // .rnv-mask 会落进 .rnv-dialog 的滚动容器，位置和层叠都得另写）。
              onAskOpener: askConfirm,
              // 「去看看那条」：关掉编辑器，把视图跳到那条所在的分组并清掉筛选，
              // 否则它可能正被搜索词/标签筛掉，跳过去还是看不见。
              onShowDup: function (id) {
                var target = (s.items || []).filter(function (it) { return it.id === id })[0]
                setEditor(null)
                setQ('')
                setSelTags([])
                setSelTypes([])
                if (target) {
                  setSelNode(target.nodeId === null || target.nodeId === undefined ? null : target.nodeId)
                  flash(T('已经在库里：') + (target.title || target.target))
                }
              },
            })
          : null,
        nodeEd
          ? h(NodeEditor, {
              node: nodeEd.node,
              parentId: nodeEd.parentId,
              state: s,
              onCancel: function () { setNodeEd(null) },
              onSaved: function (next) { applyState(next); setNodeEd(null); flash(T('已保存')) },
            })
          : null,
        h(Toast, { text: toast }),
        renderConfirm(),
        // 两个数据搬迁对话框。放在最后一层，遮罩才能压住菜单和编辑器。
        exportPick
          ? h(ExportDialog, {
              state: s,
              onCancel: function () { setExportPick(false) },
              onDone: function (msg) { setExportPick(false); flash(msg) },
            })
          : null,
        importFlow
          ? h(ImportWizard, {
              state: s,
              plan: importFlow.plan,
              bookmarkSummary: importFlow.bookmarkSummary,
              source: importFlow.source,
              sources: importFlow.sources,
              onCancel: function () { setImportFlow(null) },
              onApply: applyImportFlow,
            })
          : null,
        bookmarksRead
          ? h(BrowserBookmarksDialog, {
              state: s,
              onCancel: function () { setBookmarksRead(false) },
              onLoaded: onBookmarksLoaded,
            })
          : null,
        dupOpen
          ? h(DuplicatesDialog, {
              state: s,
              onCancel: function () { setDupOpen(false) },
              onApplied: function (next) { applyState(next); flash(T('已删掉 ') + (next.deleted || 0) + T(' 条重复')) },
            })
          : null,
        viewer
          ? h(RichTextViewer, {
              item: viewer,
              onCancel: function () { setViewer(null) },
              onCopy: function (it) { copyRich(it, T('已复制全文')) },
              onEdit: function (it) { setViewer(null); setEditor({ item: it, nodeId: it.nodeId }) },
            })
          : null,
        settingsOpen
          ? h(SettingsDialog, {
              state: s,
              onCancel: function () { setSettingsOpen(false) },
              onSave: setClipMode,
              onSaveLang: setLangMode,
            })
          : null,
        // 批量标签 / 批量移动。挂在这一层（和多选工具条不同层）：
        // 工具条只改勾选状态，真正落盘的动作要有遮罩、要能 Esc 退，
        // 和其它对话框一样；别在工具条上直接弹个行内输入框。
        bulk
          ? (bulk.kind === 'tag'
              ? h(BulkTagDialog, {
                  items: bulkItems(bulk),
                  state: s,
                  onCancel: function () { setBulk(null) },
                  onDone: function (next, msg) {
                    setBulk(null)
                    if (next) applyState(next)
                    flash(msg)
                  },
                })
              : h(BulkMoveDialog, {
                  items: bulkItems(bulk),
                  state: s,
                  currentNodeId: (bulkItems(bulk)[0] || {}).nodeId,
                  onCancel: function () { setBulk(null) },
                  onDone: function (next, msg) {
                    setBulk(null)
                    if (next) applyState(next)
                    flash(msg)
                  },
                }))
          : null,
      )
    }

    /* ---------------- 侧栏图标 ---------------- */

    function SidebarIcon() {
      return h('span', { style: { fontSize: 15, lineHeight: 1, display: 'inline-block' }, title: T('资源导航') }, '🧭')
    }

    return {
      inject: ['slots', 'locale'],
      apply: function (ctx) {
        // Panel 是闭包里写的，拿不到 ctx。语言要跟着 DSH 走，就得留一份 ctx。
        PLUGIN_CTX = ctx
        // 侧栏那个入口名（注册时给的 label 函数）也要跟着语言走，
        // 所以第一帧之前就先算一次，不能等 Panel 渲染。
        applyLang(resolveLang(LANG_PREF, systemLang()))
        // 用户在宿主设置里换语言时，这里能收到通知；面板据此重算、重画。
        // 拿不到 locale 服务（旧宿主）就跳过，Panel 里还有 navigator 兜底。
        try {
          ctx.effect(function () {
            var off = ctx.locale.subscribe(function () { notifyLang() })
            return function () { if (typeof off === 'function') off() }
          }, 'dsh-resource-nav: follow DSH language')
        } catch (e) {
          PLUGIN_CTX = ctx
        }
        // main 是 keyed slot：注册用 key；sidebar.panellist 是 list slot：注册用 id。
        // 两者混用会导致「注册成功但看不见」。
        ctx.slots.inject('main', function () {
          return ctx.slots.register({ name: 'main', key: PANEL_ID }, Panel)
        })
        ctx.effect(function () {
          var dispose = null
          function mount() {
            if (dispose) dispose()
            dispose = ctx.slots.inject('sidebar.panellist', function () {
              return ctx.slots.register(
                { name: 'sidebar.panellist', id: PANEL_ID, order: 46, label: function () { return T('资源导航') } },
                SidebarIcon,
              )
            })
          }
          mount()
          return function () { if (dispose) dispose() }
        }, 'dsh-resource-nav: sidebar entry')
      },
    }
  },
})
