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

    var API = 'resource-nav/'

    var TYPES = [
      { v: 'url', label: '网址', glyph: '🌐' },
      { v: 'file', label: '文件', glyph: '📄' },
      { v: 'folder', label: '文件夹', glyph: '📁' },
      { v: 'app', label: '应用', glyph: '🚀' },
      { v: 'text', label: '文本', glyph: '✎' },
      { v: 'cmd', label: '命令', glyph: '⌘' },
    ]
    var TYPE_MAP = {}
    TYPES.forEach(function (t) { TYPE_MAP[t.v] = t })

    var ROOTKEY = '__root__'

    function glyphOf(t) { return (TYPE_MAP[t] || {}).glyph || '•' }
    function labelOf(t) { return (TYPE_MAP[t] || {}).label || t }

    function nodeNameOf(state, nodeId) {
      if (nodeId === null || nodeId === undefined || nodeId === 'ROOT') return '最外层'
      var nodes = (state && state.nodes) || []
      for (var i = 0; i < nodes.length; i += 1) {
        if (nodes[i].id === nodeId) return nodes[i].name
      }

      return '（已删除的分组）'
    }

    

    function req(path, opt) {
      opt = opt || {}
      var init = { method: opt.method || 'GET', headers: { 'content-type': 'application/json' } }
      if (opt.body !== undefined) init.body = JSON.stringify(opt.body)
      return fetch(API + path, init).then(function (r) {
        return r.text().then(function (text) {
          var json = null
          try { json = text ? JSON.parse(text) : null } catch (e) { json = null }
          if (!r.ok) {
            var err = new Error((json && json.error) || ('请求失败 ' + r.status))
            err.status = r.status
            err.data = json
            throw err
          }
          return json
        })
      })
    }

    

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
      '.rnv-applist{display:flex;flex-wrap:wrap;gap:4px;max-height:110px;overflow:auto;padding:6px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:6px}',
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
      '.rnv-tagpick{display:flex;flex-wrap:wrap;gap:3px;align-items:center;margin-top:4px}',
      '.rnv-tagpick-h{font-size:10px;opacity:.55}',
      '.rnv-card-tags{display:flex;gap:3px;flex-wrap:wrap;margin-top:auto}',
      '.rnv-card-tag{font-size:10px;padding:0 5px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));color:var(--dsw-alias-label-secondary,#666)}',
      '.rnv-list{display:flex;flex-direction:column;gap:2px}',
      '.rnv-row{display:flex;align-items:center;gap:8px;padding:5px 7px;border-radius:6px;cursor:pointer}',
      '.rnv-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.04))}',
      '.rnv-row-title{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rnv-row-target{flex:1;color:var(--dsw-alias-label-tertiary,#999);font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rnv-empty{padding:26px 10px;text-align:center;color:var(--dsw-alias-label-tertiary,#999);line-height:1.9}',
      '.rnv-mask{position:absolute;inset:0;background:rgba(0,0,0,.28);display:flex;align-items:center;justify-content:center;z-index:50}',
      '.rnv-dialog{background:var(--dsw-alias-bg-base,#fff);border-radius:11px;padding:13px;width:min(430px,92%);max-height:88%;overflow:auto;box-shadow:0 12px 38px rgba(0,0,0,.24);display:flex;flex-direction:column;gap:8px}',
      '.rnv-dialog h4{margin:0 0 2px;font-size:13px}',
      '.rnv-field{display:flex;flex-direction:column;gap:3px}',
      '.rnv-field label{font-size:11px;color:var(--dsw-alias-label-secondary,#666)}',
      '.rnv-field input,.rnv-field textarea,.rnv-field select{padding:5px 8px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:6px;background:transparent;color:inherit;font-size:13px;font-family:inherit;outline:none}',
      '.rnv-field textarea{min-height:52px;resize:vertical}',
      '.rnv-dialog-foot{display:flex;justify-content:flex-end;gap:6px;margin-top:2px}',
      '.rnv-menu{position:fixed;z-index:60;background:var(--dsw-alias-bg-base,#fff);border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:8px;box-shadow:0 8px 22px rgba(0,0,0,.16);padding:4px;min-width:172px;max-height:290px;overflow:auto}',
      '.rnv-menu button{display:block;width:100%;text-align:left;padding:5px 8px;border:0;background:none;color:inherit;cursor:pointer;border-radius:5px;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rnv-menu button:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05))}',
      '.rnv-menu button[data-danger="1"]{color:#e5484d}',
      '.rnv-menu hr{border:0;border-top:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.08));margin:3px 0}',
      '.rnv-menu-h{font-size:10px;padding:2px 8px;opacity:.6;font-weight:600;letter-spacing:.5px}',
      '.rnv-menu-on{color:var(--dsw-alias-brand-primary,#6b5cff);font-weight:600}',
      '.rnv-menu-empty{font-size:11px;padding:4px 8px;opacity:.55}',
      '.rnv-menu-cands{max-height:168px;overflow:auto}',
      '.rnv-menu .rnv-sub{padding-left:16px;font-size:11px}',
      '.rnv-node-count{font-size:10px;opacity:.45;flex:0 0 auto;padding-left:2px}',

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

      '.rnv-dup{display:flex;flex-direction:column;gap:5px;padding:7px 9px;border:1px solid rgba(214,158,46,.45);border-radius:7px;background:rgba(214,158,46,.1)}',
      '.rnv-dup-h{font-size:11px;font-weight:600}',
      '.rnv-dup-body{font-size:11px;line-height:1.5;word-break:break-all;opacity:.85}',
      '.rnv-dup-actions{display:flex;gap:6px;flex-wrap:wrap}',

      '.rnv-groupnow{display:flex;align-items:center;gap:8px;padding:5px 9px;border:1px dashed var(--dsw-alias-border-l2,rgba(0,0,0,.16));border-radius:6px;font-size:12px}',
      '.rnv-groupsel{flex:1;min-width:0;padding:3px 4px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.14));border-radius:5px;background:var(--dsw-alias-bg-base,#fff);color:inherit;font-size:12px}',
      '.rnv-groupnow-hint{font-size:10px;opacity:.55;white-space:nowrap}',
      '.rnv-openwith{display:inline-block;margin-top:3px;font-size:10px;padding:0 5px;border-radius:4px;background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));opacity:.85;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rnv-toast{position:absolute;left:50%;bottom:14px;transform:translateX(-50%);background:rgba(0,0,0,.82);color:#fff;padding:6px 13px;border-radius:999px;font-size:12px;z-index:80;max-width:88%}',
      '.rnv-badge{font-size:10px;padding:0 4px;border-radius:4px;background:rgba(229,72,77,.14);color:#e5484d}',
      '.rnv-stat{padding:3px 10px;font-size:11px;color:var(--dsw-alias-label-tertiary,#999);border-bottom:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.06))}',

      '[data-drag="1"]{opacity:.4}',
      '.rnv-card[data-dragover="1"],.rnv-row[data-dragover="1"]{box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary,#6b5cff)}',
      '.rnv-node[data-dragover="1"]{box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary,#6b5cff)}',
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

    

    function Toast(props) {
      if (!props.text) return null
      return h('div', { className: 'rnv-toast' }, props.text)
    }

    function DataMenu(props) {
      var openSt = useState(false)
      var open = openSt[0]
      var setOpen = openSt[1]
      return h(
        'div',
        { style: { position: 'relative' } },
        h('button', { className: 'rnv-btn', onClick: function () { setOpen(!open) } }, '⇅ 备份'),
        open
          ? h(
              'div',
              {
                className: 'rnv-menu',
                style: { left: 'auto', right: 0, top: 'calc(100% + 4px)', position: 'absolute' },
                onMouseDown: function (e) { e.stopPropagation() },
              },
              h('button', { onClick: function () { setOpen(false); props.onExport() } }, '⬇ 导出成 JSON 文件'),
              h('button', { onClick: function () { setOpen(false); props.onImport() } }, '⬆ 导入并合并'),
              h('hr'),
              h('button', { 'data-danger': '1', onClick: function () { setOpen(false); props.onReplace() } }, '⇄ 用备份替换全部'),
            )
          : null,
        open ? h('div', { style: { position: 'fixed', inset: 0, zIndex: 54 }, onMouseDown: function () { setOpen(false) } }) : null,
      )
    }

    function Dialog(props) {
      return h(
        'div',
        {
          className: 'rnv-mask',
          onMouseDown: function (e) {
            if (e.target === e.currentTarget && props.onCancel) props.onCancel()
          },

          onKeyDown: function (e) {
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
        h('div', { className: 'rnv-dialog' }, props.children),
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

    

    var ICON_PRESETS = [
      '📁', '📂', '🗂️', '📄', '📝', '📌', '🔖', '📚', '📖',
      '🌐', '🔗', '🔍', '💡', '🚀', '⚙️', '🛠️', '🔧', '🧰',
      '⌨️', '🖥️', '💻', '📱', '🎨', '🎬', '🎵', '🖼️', '📊',
      '📈', '🧪', '🧩', '🏠', '⭐', '✅', '❤️', '🔥', '⚡',
      '🗃️', '💾', '☁️', '🔒', '🧭', '🎯', '🍀', '🐳', '🐍',
    ]

    
    function IconPicker(props) {
      var st = useState(false)
      var open = st[0]
      var setOpen = st[1]
      var recent = props.recent || []

      function choose(ic) {
        props.onPick(ic)

      }

      return h(
        'div',
        { className: 'rnv-iconpick' },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },

          h('input', {
            className: 'rnv-icon-input',
            value: props.value || '',
            placeholder: '图标',
            maxLength: 8,
            onChange: function (e) { props.onPick(e.target.value) },
          }),
          h('button', { className: 'rnv-btn', onClick: function () { setOpen(!open) } }, open ? '收起' : '选图标'),
          props.value ? h('button', { className: 'rnv-btn', onClick: function () { props.onPick('') }, title: '清掉图标' }, '清除') : null,
        ),
        open
          ? h(
              'div',
              { className: 'rnv-iconpanel' },
              recent.length
                ? h('div', null,
                    h('div', { className: 'rnv-iconpanel-h' }, '最近用过'),
                    h('div', { className: 'rnv-iconrow' }, recent.map(function (ic) {
                      return h('button', {
                        key: 'r' + ic,
                        className: 'rnv-iconbtn',
                        'data-on': props.value === ic ? '1' : '0',
                        onClick: function () { choose(ic) },
                      }, ic)
                    })))
                : null,
              h('div', { className: 'rnv-iconpanel-h' }, '常用（也可以直接在左边框里打任意字符）'),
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

      var dupSt = useState(null)
      var dup = dupSt[0]
      var setDup = dupSt[1]
      var iconUse = useState(init.icon || '')
      var icon = iconUse[0]
      var setIcon = iconUse[1]

      var groupUse = useState(isNew ? (props.nodeId == null ? 'ROOT' : String(props.nodeId)) : (init.nodeId == null ? 'ROOT' : String(init.nodeId)))
      var groupKey = groupUse[0]
      var setGroupKey = groupUse[1]
      var recentIcons = (props.state && props.state.settings && props.state.settings.learned && props.state.settings.learned.icons) || []

      function groupOptions() {
        var nodes = (props.state && props.state.nodes) || []
        var rows = [{ key: 'ROOT', label: '（最外层）', depth: 0 }]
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

      function loadApps() {
        setApps({ loading: true, list: [] })
        fetch(API + 'opener-candidates?type=app&target=')
          .then(function (r) { return r.json() })
          .then(function (j) { setApps({ loading: false, list: (j && j.candidates) || [] }) })
          .catch(function () { setApps({ loading: false, list: [] }) })
      }

      function pickApp(c) {
        setForm(Object.assign({}, form, { type: 'app', target: c.cmd, title: form.title || c.label }))
        setApps({ loading: false, list: [] })
      }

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
            if (r.status !== 'picked' || !r.path) { setErr(r.error || '没选到'); return }
            setErr('')

            var picked = r.type || (kind === 'folder' ? 'folder' : kind === 'app' ? 'app' : 'file')
            setForm(Object.assign({}, form, {
              target: r.path,
              type: picked,

              title: String(form.title || '').trim() ? form.title : (r.path.split(/[\\/]/).pop() || r.path),
            }))

          })
          .catch(function (e) { setBrowseBusy(false); setErr(e.message) })
      }

      function browseOpener() {
        if (browseBusy) return
        setBrowseBusy(true)
        req('pick', { method: 'POST', body: { kind: 'app' } })
          .then(function (r) {
            setBrowseBusy(false)
            if (!r || r.status === 'cancelled') return
            if (r.status !== 'picked' || !r.path) { setErr(r.error || '没选到'); return }
            var label = r.path.split(/[\\/]/).pop().replace(/\.exe$/i, '')
            var cand = { label: label, cmd: r.path, args: [] }
            setOpener(cand)
            setCands({ loading: false, list: [cand].concat(candList.list.filter(function (x) { return x.cmd !== r.path })) })
            req('learn', { method: 'POST', body: { kind: 'opener', type: form.type, cmd: r.path, label: label } }).catch(function () {})
          })
          .catch(function (e) { setBrowseBusy(false); setErr(e.message) })
      }

      function upd(k, v) {
        setForm(Object.assign({}, form, (function () { var o = {}; o[k] = v; return o })()))
      }

      function loadCands() {
        if (form.type === 'text' || form.type === 'cmd') { setCands({ loading: false, list: [] }); return }
        setCands({ loading: true, list: [] })
        fetch(API + 'opener-candidates?type=' + encodeURIComponent(form.type) + '&target=' + encodeURIComponent(form.target || ''))
          .then(function (r) { return r.json() })
          .then(function (j) { setCands({ loading: false, list: (j && j.candidates) || [] }) })
          .catch(function () { setCands({ loading: false, list: [] }) })
      }

      function save(force) {
        if (!form.target.trim() && form.type !== 'text') { setErr('目标不能为空'); return }
        var body = {
          type: form.type,
          title: form.title.trim() || form.target.trim(),
          target: form.target,
          note: form.note,
          tags: form.tags,
          pinned: form.pinned,
          icon: icon,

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
        h('h4', null, isNew ? '新增资源' : '编辑资源'),
        h(
          Field,
          { label: '类型' },
          h(
            'select',
            { value: form.type, onChange: function (e) { upd('type', e.target.value) } },
            TYPES.map(function (t) { return h('option', { key: t.v, value: t.v }, t.glyph + ' ' + t.label) }),
          ),
        ),
        h(
          Field,
          { label: form.type === 'url' ? '网址' : form.type === 'text' ? '文本内容' : form.type === 'cmd' ? '命令' : '路径' },
          h('input', {
            value: form.target,
            autoFocus: true,
            placeholder: form.type === 'url' ? 'https://…' : form.type === 'text' ? '随便一段要随手复制的话' : 'D:\\…',
            onChange: function (e) { upd('target', e.target.value) },
          }),
        ),
        h(Field, { label: '显示名称（留空就用上面的目标）' }, h('input', { value: form.title, onChange: function (e) { upd('title', e.target.value) } })),

        h(Field, { label: '放进哪个分组（也可以在列表里拖）' },
          h('div', { className: 'rnv-groupnow' },
            h('select', {
              className: 'rnv-groupsel',
              value: groupKey,
              onChange: function (e) { setGroupKey(e.target.value) },
            }, groupOptions().map(function (o) {

              return h('option', { key: o.key, value: o.key }, (o.depth ? '　'.repeat(o.depth) : '') + o.label)
            })),
            groupKey === 'ROOT' ? null : h('span', { className: 'rnv-groupnow-hint' }, '也可以在列表里拖动卡片换组'),
          ),
        ),
        h(Field, { label: '图标' }, h(IconPicker, {
          value: icon,
          recent: recentIcons.map(function (x) { return x.icon }),
          onPick: function (v) { setIcon(v) },
        })),
        appList.list.length
          ? h(
              'div',
              { className: 'rnv-applist' },
              h('div', { className: 'rnv-applist-h' }, '点一个就用它（共 ' + appList.list.length + ' 个已安装应用）'),
              appList.list.map(function (c, i) {
                return h('button', { key: c.cmd + i, className: 'rnv-chip', onClick: function () { pickApp(c) }, title: c.cmd }, c.label)
              }),
            )
          : null,

        h(Field, { label: '标签（逗号分隔，也可以点下面已用过的）' },
          h('input', { value: form.tags, placeholder: '开发, 参考', onChange: function (e) { upd('tags', e.target.value) } }),
          (function () {
            var used = ((props.state && props.state.tags) || []).map(function (t) { return t.tag })
            var mine = String(form.tags || '').split(',').map(function (x) { return x.trim() }).filter(Boolean)
            var rest = used.filter(function (t) { return mine.indexOf(t) < 0 })
            if (!rest.length) return null
            return h('div', { className: 'rnv-tagpick' },
              h('span', { className: 'rnv-tagpick-h' }, '库里用过的：'),
              rest.slice(0, 20).map(function (t) {
                return h('button', {
                  key: t, className: 'rnv-chip', 'data-kind': 'tag',
                  title: '点一下加进这条资源的标签',
                  onClick: function () { upd('tags', mine.concat([t]).join(', ')) },
                }, '#' + t)
              }),
            )
          })(),
        ),
        h(Field, { label: '备注' }, h('textarea', { value: form.note, onChange: function (e) { upd('note', e.target.value) } })),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('label', { style: { fontSize: 11, display: 'flex', alignItems: 'center', gap: 4 } },
            h('input', { type: 'checkbox', checked: form.pinned, onChange: function (e) { upd('pinned', e.target.checked) } }),
            '置顶'),
          h('button', { className: 'rnv-btn', onClick: loadCands }, candList.loading ? '查找中…' : '可选打开程序'),
          h('button', { className: 'rnv-btn', onClick: loadApps }, appList.loading ? '读取中…' : '从已安装应用里选'),

          browseBusy
            ? h('span', { style: { fontSize: 11, opacity: 0.6 } }, '等对话框…')
            : h(
                'span',
                { style: { display: 'inline-flex', gap: 4 } },
                h('button', { className: 'rnv-btn', onClick: function () { browse('file') }, title: '打开系统文件对话框挑一个文件，类型自动变成「文件」' }, '📂 挑文件'),
                h('button', { className: 'rnv-btn', onClick: function () { browse('folder') }, title: '打开系统对话框挑一个文件夹，类型自动变成「文件夹」' }, '📁 挑文件夹'),
                h('button', { className: 'rnv-btn', onClick: function () { browse('app') }, title: '挑一个程序/exe 当作这条明细（类型自动变成「应用」）' }, '🚀 挑应用'),
                h('button', { className: 'rnv-btn', onClick: browseOpener, title: '挑一个程序来「打开」这条明细（不是把明细本身设成应用）' }, '🔧 挑打开程序'),
              ),
        ),
        candList.list.length
          ? h(
              'div',
              { style: { display: 'flex', gap: 4, flexWrap: 'wrap', maxHeight: 92, overflow: 'auto' } },
              candList.list.map(function (c, i) {
                var on = opener && opener.cmd === c.cmd
                return h(
                  'button',
                  { key: c.cmd + i, className: 'rnv-chip', 'data-on': on ? '1' : '0', onClick: function () { setOpener(on ? null : c) } },
                  c.label,
                )
              }),
            )
          : null,
        opener ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary,#999)' } }, '将用 ' + opener.label + ' 打开') : null,

        dup
          ? h(
              'div',
              { className: 'rnv-dup' },
              h('div', { className: 'rnv-dup-h' }, '库里已经有一条一样的了'),
              h('div', { className: 'rnv-dup-body' }, (dup.title || '(没有标题)') + (dup.where ? '　在「' + dup.where + '」' : '')),
              h(
                'div',
                { className: 'rnv-dup-actions' },
                dup.id
                  ? h('button', { className: 'rnv-btn', onClick: function () { props.onShowDup(dup.id) } }, '去看看那条')
                  : null,
                h('button', { className: 'rnv-btn', onClick: function () { save(true) } }, '还是再存一条'),
              ),
            )
          : null,
        err[0] ? h('div', { style: { color: '#e5484d', fontSize: 11 } }, err[0]) : null,
        h(
          'div',
          { className: 'rnv-dialog-foot' },
          h('button', { className: 'rnv-btn', onClick: props.onCancel }, '取消'),

          h('button', { className: 'rnv-btn', 'data-primary': '1', onClick: function () { save(false) } }, '保存'),
        ),
      )
    }

    

    function NodeEditor(props) {
      var st = useState({ name: props.node ? props.node.name : '', icon: props.node ? props.node.icon || '' : '', note: props.node ? props.node.note || '' : '' })
      var form = st[0]
      var setForm = st[1]
      var err = useState('')
      var setErr = err[1]
      var recentIcons = (props.state && props.state.settings && props.state.settings.learned && props.state.settings.learned.icons) || []
      function save() {
        if (!form.name.trim()) { setErr('分组名不能为空'); return }
        var body = { name: form.name, icon: form.icon, note: form.note }
        if (props.node) body.id = props.node.id
        else body.parentId = props.parentId
        req('node', { method: 'POST', body: body })
          .then(function (next) {

            if (form.icon) req('learn', { method: 'POST', body: { kind: 'icon', icon: form.icon } }).catch(function () {})
            props.onSaved(next)
          })
          .catch(function (e) { setErr(e.message) })
      }
      return h(
        Dialog,
        { onCancel: props.onCancel, onSubmit: save },
        h('h4', null, props.node ? '重命名分组' : '新建分组'),
        h(Field, { label: '分组名' }, h('input', { autoFocus: true, value: form.name, onChange: function (e) { setForm(Object.assign({}, form, { name: e.target.value })) } })),
        h(Field, { label: '图标' }, h(IconPicker, {
          value: form.icon,
          recent: recentIcons.map(function (x) { return x.icon }),
          onPick: function (v) { setForm(Object.assign({}, form, { icon: v })) },
        })),
        err[0] ? h('div', { style: { color: '#e5484d', fontSize: 11 } }, err[0]) : null,
        h(
          'div',
          { className: 'rnv-dialog-foot' },
          h('button', { className: 'rnv-btn', onClick: props.onCancel }, '取消'),
          h('button', { className: 'rnv-btn', 'data-primary': '1', onClick: save }, '保存'),
        ),
      )
    }

    

    function Panel() {
      useStyles()
      var st = useState(null) // 服务端 state
      var setState = st[1]
      var s = st[0]
      var err0 = useState('')
      var setErr = err0[1]
      var toastSt = useState('')
      var toast = toastSt[0]
      var setToast = toastSt[1]
      var qSt = useState('')
      var q = qSt[0]
      var setQ = qSt[1]
      var nodeSt = useState('*') // '*' 全部
      var selNode = nodeSt[0]
      var setSelNode = nodeSt[1]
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

      var nodeQSt = useState('')
      var nodeQ = nodeQSt[0]
      var setNodeQ = nodeQSt[1]
      var collapsedSt = useState(null) // null = 还没动过，用存档里的
      var collapsedLocal = collapsedSt[0]
      var setCollapsedLocal = collapsedSt[1]
      var collapseTimer = useRef(0)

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

      var sortMode = (s && s.settings && s.settings.sort) || 'order'

      var visible = useMemo(function () {
        if (!s) return []
        var needle = q.trim().toLowerCase()
        var scope = null
        if (selNode === '*') scope = null

        else if (selNode === null) { scope = {}; scope[ROOTKEY] = 1 }
        else {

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

              var pa = a.pinned ? 1 : 0, pb = b.pinned ? 1 : 0
              if (pa !== pb) return pb - pa
              var ca = typeof a.openCount === 'number' ? a.openCount : 0
              var cb = typeof b.openCount === 'number' ? b.openCount : 0
              if (ca !== cb) return cb - ca
              var ta = String(a.lastOpenedAt || ''), tb = String(b.lastOpenedAt || '')
              if (ta !== tb) return ta < tb ? 1 : -1
            }

            return (a.order || 0) - (b.order || 0)
          })
      }, [s, q, selNode, selTags, selTypes, sortMode])

      function groupKeyOfIt(it) {
        var k = it && it.nodeId
        return k === null || k === undefined || k === '' ? 'ROOT' : String(k)
      }

      function nodeIdOfKey(k) { return k === 'ROOT' ? null : k }

      var sibsByGroup = useMemo(function () {
        var out = {}
        var all = (s && s.items) || []
        for (var i = 0; i < all.length; i += 1) {
          var k = groupKeyOfIt(all[i])
          if (!out[k]) out[k] = []
          out[k].push(all[i])
        }
        for (var g in out) {

          out[g].sort(function (a, b) { return (a.order || 0) - (b.order || 0) })
        }
        return out
      }, [s])

      function sibIdsOf(key) {
        return (sibsByGroup[key] || []).map(function (x) { return x.id })
      }

      var canDragItems = visible.length > 0

      function openItem(item, openerIndex) {
        req('open', { method: 'POST', body: { id: item.id, openerIndex: openerIndex } })
          .then(function (r) {
            flash('已打开：' + (item.title || item.target))
            reload()
          })
          .catch(function (e) { flash('打开失败：' + e.message) })
      }

      function clickItem(item) {

        if (Date.now() < suppressClickUntil.current) return
        if (item.type === 'text') {

          copyText(item.target, '已复制文本')
          return
        }

        openItem(item, item.openerIndex)
      }

      function openMenu(spec) {
        setMenu({ x: spec.x, y: spec.y, kind: spec.kind, item: spec.item || null, node: spec.node || null, loading: false, cands: [], showCands: false })
      }

      function openItemMenu(item, x, y) {
        if (item.type === 'cmd' || item.type === 'text') {
          openMenu({ x: x, y: y, kind: 'item', item: item })
          return
        }
        setMenu({ x: x, y: y, kind: 'item', item: item, loading: true, cands: item.openers || [], showCands: false })
        fetch(API + 'opener-candidates?type=' + encodeURIComponent(item.type) + '&target=' + encodeURIComponent(item.target))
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

        var p = null
        try {
          p = navigator && navigator.clipboard && navigator.clipboard.writeText(text)
        } catch (e) {
          flash('复制失败，请手动选中')
          return
        }
        if (!p || typeof p.then !== 'function') {
          flash('这个环境不支持自动复制，请手动选中')
          return
        }
        p.then(function () { flash(okMsg) }, function () { flash('复制失败，请手动选中') })
      }

      function exportAll() {

        fetch(API + 'export')
          .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text() })
          .then(function (text) {
            var blob = new Blob([text], { type: 'application/json' })
            var url = URL.createObjectURL(blob)
            var a = document.createElement('a')
            a.href = url
            a.download = 'resource-nav-' + Date.now() + '.json'
            document.body.appendChild(a)
            a.click()
            document.body.removeChild(a)

            setTimeout(function () { URL.revokeObjectURL(url) }, 2000)
            flash('已导出备份文件')
          })
          .catch(function (e) { flash('导出失败：' + e.message) })
      }

      function importAll() {
        var input = document.createElement('input')
        input.type = 'file'
        input.accept = 'application/json,.json'
        input.onchange = function () {
          var file = input.files && input.files[0]
          if (!file) return
          var reader = new FileReader()
          reader.onload = function () {
            var parsed = null
            try {
              parsed = JSON.parse(String(reader.result || ''))
            } catch (e) {
              flash('这个文件不是有效 JSON')
              return
            }
            askConfirm({
              title: '导入这份备份？',
              text: '默认是合并：同 id 的条目/分组用文件里的覆盖，其它保留。要整份替换请用「替换全部」。',
              okText: '合并进来',
              danger: false,
              onOk: function () {
                req('import', { method: 'POST', body: { state: parsed, mode: 'merge' } })
                  .then(function (j) {
                    applyState(j)
                    var rep = (j && j.repaired) || []
                    flash(rep.length ? '已合并，修掉了 ' + rep.length + ' 处问题：' + rep.slice(0, 3).join('；') : '已合并导入')
                  })
                  .catch(function (e) { flash('导入失败：' + e.message) })
              },
            })
          }
          reader.onerror = function () { flash('读不了这个文件') }
          reader.readAsText(file)
        }
        input.click()
      }

      function replaceAll() {
        var input = document.createElement('input')
        input.type = 'file'
        input.accept = 'application/json,.json'
        input.onchange = function () {
          var file = input.files && input.files[0]
          if (!file) return
          var reader = new FileReader()
          reader.onload = function () {
            var parsed = null
            try {
              parsed = JSON.parse(String(reader.result || ''))
            } catch (e) { flash('这个文件不是有效 JSON'); return }
            askConfirm({
              title: '用这份备份替换整个资源库？',
              text: '当前库里的分组和条目都会被清掉，换成文件里的。这个操作不能撤销。',
              okText: '替换全部',
              danger: true,
              onOk: function () {
                req('import', { method: 'POST', body: { state: parsed, mode: 'replace' } })
                  .then(function (j) { applyState(j); flash('已替换成备份里的内容') })
                  .catch(function (e) { flash('替换失败：' + e.message) })
              },
            })
          }
          reader.onerror = function () { flash('读不了这个文件') }
          reader.readAsText(file)
        }
        input.click()
      }

      function revealItem(item) {
        req('reveal', { method: 'POST', body: { id: item.id } })
          .then(function () { flash('已在文件夹中显示'); setMenu(null) })
          .catch(function (e) { flash('打开文件夹失败：' + e.message) })
      }

      function saveAsOpener(item, cand, index, cands) {
        var list = (cands && cands.length ? cands : [cand]).map(function (c) {
          return { label: c.label, cmd: c.cmd, args: c.args || [] }
        })
        req('item', { method: 'POST', body: { id: item.id, openers: list, openerIndex: index || 0 } })
          .then(function (next) {
            applyState(next)
            setMenu(null)
            flash('以后用 ' + cand.label + ' 打开')
            openItem({ id: item.id, title: item.title, target: item.target }, index || 0)
          })
          .catch(function (e) { flash(e.message) })
      }

      function useSystemDefault(item) {
        req('item', { method: 'POST', body: { id: item.id, openers: [], openerIndex: 0 } })
          .then(function (next) { applyState(next); setMenu(null); flash('改回系统默认程序') })
          .catch(function (e) { flash(e.message) })
      }

      var confirmSt = useState(null) // {title, text, danger, okText, onOk}
      var confirmBox = confirmSt[0]
      var setConfirmBox = confirmSt[1]

      function askConfirm(spec) {
        setConfirmBox({
          title: spec.title,
          text: spec.text,
          danger: spec.danger !== false,
          okText: spec.okText || '删除',
          onOk: spec.onOk,
        })
      }

      function countInNode(nodeId) {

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
          title: '删除这条资源？',
          text: '「' + (item.title || item.target) + '」会从资源库里移除。' +
            '只是删掉这条记录，磁盘上的文件、网页本身都不受影响。',
          onOk: function () {
            req('item', { method: 'POST', body: { id: item.id, delete: true } })
              .then(function (next) { applyState(next); flash('已删除') })
              .catch(function (e) { flash(e.message) })
          },
        })
      }

      function removeNode(node) {
        var c = countInNode(node.id)
        var detail = c.items || c.sub
          ? '连同 ' + (c.sub ? c.sub + ' 个子分组' : '') + (c.sub && c.items ? '、' : '') + (c.items ? c.items + ' 条资源' : '') + ' 一起删除。'
          : '这个分组是空的。'
        askConfirm({
          title: '删除分组「' + node.name + '」？',
          text: detail + '删掉之后这些资源不会自动回到「未分组」，会跟着一起消失。',
          onOk: function () {
            req('node', { method: 'POST', body: { id: node.id, delete: true, cascade: true } })
              .then(function (next) { applyState(next); flash('已删除分组') })
              .catch(function (e) { flash(e.message) })
          },
        })
      }

      function setView(v) {
        req('settings', { method: 'POST', body: { view: v } }).then(applyState).catch(function () {})
      }

      function setSort(v) {
        req('settings', { method: 'POST', body: { sort: v } })
          .then(function (j) { applyState(j); flash(v === 'recent' ? '已按最近打开排' : '已按手动顺序排') })
          .catch(function () {})
      }

      var dragSt = useState(null) // {kind:'item'|'node', id, overId}
      var drag = dragSt[0]
      var setDrag = dragSt[1]

      var suppressClickUntil = useRef(0)

      function reorderItems(nodeId, ids) {
        req('item/reorder', { method: 'POST', body: { nodeId: nodeId, ids: ids } })
          .then(applyState)
          .catch(function (e) { flash('排序失败：' + e.message) })
      }

      function reorderNodes(parentId, ids) {
        req('node/reorder', { method: 'POST', body: { parentId: parentId, ids: ids } })
          .then(applyState)
          .catch(function (e) { flash('排序失败：' + e.message) })
      }

      function moveBefore(list, id, targetId) {
        var out = list.slice()
        var from = out.indexOf(id)
        var to = out.indexOf(targetId)
        if (from < 0 || to < 0 || from === to) return list
        out.splice(from, 1)

        var at = out.indexOf(targetId)
        if (at < 0) return list
        out.splice(from < to ? at + 1 : at, 0, id)
        return out
      }

      function expand(parentId) {
        setCollapsed(Object.assign({}, collapsed, (function () {
          var o = {}
          o[parentId] = false
          return o
        })()))
      }

      function moveNodeInto(id, parentId) {
        req('node/move', { method: 'POST', body: { id: id, parentId: parentId } })
          .then(function (next) { applyState(next); expand(parentId); flash('已移进这个分组') })
          .catch(function (e) { flash('移动失败：' + e.message) })
      }

      function moveNodeTo(id, parentId, index) {
        req('node/move', { method: 'POST', body: { id: id, parentId: parentId, index: index } })
          .then(function (next) { applyState(next); if (parentId) expand(parentId); flash('已移动') })
          .catch(function (e) { flash('移动失败：' + e.message) })
      }

      function moveItemInto(id, nodeId) {
        req('item/move', { method: 'POST', body: { id: id, nodeId: nodeId } })
          .then(function (next) { applyState(next); expand(nodeId); flash('已移进这个分组') })
          .catch(function (e) { flash('移动失败：' + e.message) })
      }

      function moveItemTo(id, nodeId, index) {
        req('item/move', { method: 'POST', body: { id: id, nodeId: nodeId, index: index } })
          .then(function (next) { applyState(next); if (nodeId) expand(nodeId); flash('已移动') })
          .catch(function (e) { flash('移动失败：' + e.message) })
      }

      function zoneOf(e) {
        var el = e && e.currentTarget
        var r = el && typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null
        if (!r || !r.height) return 'into'
        var y = (e.clientY || 0) - r.top
        if (y < r.height * 0.25) return 'before'
        if (y > r.height * 0.75) return 'after'
        return 'into'
      }

      function nodeDropProps(n, groupKey, sibs) {
        return Object.assign(dragProps('node', n.id, groupKey, sibs), {
          onDragOver: function (e) {
            if (!drag || drag.id === n.id) return

            e.preventDefault()
            try { e.dataTransfer.dropEffect = 'move' } catch (x) {}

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
            var zone = kind === 'item' ? 'into' : (drag.zone || 'into')
            setDrag(null)
            if (kind === 'item') { moveItemInto(moving, n.id); return }
            if (zone === 'into') { moveNodeInto(moving, n.id); return }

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

        if (sortMode === 'recent') {
          flash('「最近打开」里位置是按次数算的，想调顺序先切回「⇅ 手动顺序」')
          return
        }

        ids.splice(from, 1)

        var at = from < to ? to - 1 : to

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

              e.dataTransfer.setData('text/plain', id)
            } catch (x) {}
          },
          onDragOver: function (e) {
            if (!drag || drag.kind !== kind || drag.id === id) return

            e.preventDefault()
            try { e.dataTransfer.dropEffect = 'move' } catch (x) {}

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
            var zone = (drag && drag.zone) || 'before'
            setDrag(null)
            if (!moving || moving === id) return
            suppressClickUntil.current = Date.now() + 400
            if (kind === 'item') { dropItemOn(moving, id, zone); return }

            var next = moveBefore(siblings, moving, id)
            reorderNodes(groupKey, next)
          },
        }
      }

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

        if (x + w > vw - 8) x = Math.max(8, x - w)
        if (y + hh > vh - 8) y = Math.max(8, y - hh)

        if (menuPos && menuPos.left === x && menuPos.top === y) return
        setMenuPos({ left: x, top: y })
      }, [menu, menuPos])

      useEffect(function () {
        function onKey(e) {
          var key = e && e.key
          if (!key) return

          if (key === 'Escape') {
            if (confirmBox) { setConfirmBox(null); e.stopPropagation?.(); return }
            if (menu) { setMenu(null); e.stopPropagation?.(); return }
            if (nodeEd) { setNodeEd(null); return }
            if (editor) { setEditor(null); return }
            return
          }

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
      }, [menu, editor, nodeEd, confirmBox])

      if (err0[0]) {
        return h('div', { className: 'rnv-root' }, h('div', { className: 'rnv-empty' }, '加载失败：' + err0[0]))
      }
      if (!s) return h('div', { className: 'rnv-root' }, h('div', { className: 'rnv-empty' }, '读取资源库…'))

      var kids = {}
      s.nodes.forEach(function (n) {
        var k = n.parentId || 'root'
        if (!kids[k]) kids[k] = []
        kids[k].push(n)
      })
      Object.keys(kids).forEach(function (k) {
        kids[k].sort(function (a, b) { return (a.order || 0) - (b.order || 0) })
      })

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

      function nodeSiblings(parentKey) {
        return (kids[parentKey] || []).map(function (n) { return n.id })
      }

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

          if (nodeQNorm && !(nodeHit[n.id] || nodeForceOpen[n.id])) continue
          var hasKids = Boolean(kids[n.id] && kids[n.id].length)
          var isCollapsed = nodeQNorm ? !(nodeForceOpen[n.id] || nodeHit[n.id]) : collapsed[n.id]
          var ownCount = (s.items || []).filter(function (x) { return x.nodeId === n.id }).length
          rows.push(
            h(
              'div',
              Object.assign({
                key: n.id, className: 'rnv-node', 'data-active': selNode === n.id ? '1' : '0', style: { paddingLeft: 4 },

                'data-hit': nodeQNorm && nodeHit[n.id] ? '1' : '0',
                onClick: function (node) { return function () { setSelNode(node.id) } }(n),
                onDoubleClick: function (node) { return function () { setNodeEd({ node: node }) } }(n),
                onContextMenu: function (node) {
                  return function (e) {
                    e.preventDefault()
                    e.stopPropagation()

                    setSelNode(node.id)
                    openNodeMenu(node, e.clientX, e.clientY)
                  }
                }(n),
                'data-drag': drag && drag.id === n.id ? '1' : '0',
                'data-dragover': drag && drag.overId === n.id && (drag.zone === 'before' || drag.zone === 'after') ? '1' : '0',
                'data-dropinto': drag && drag.overId === n.id && (drag.kind === 'item' || drag.zone === 'into') ? '1' : '0',
              }, nodeDropProps(n, groupKey, sibs)),

              depth ? h('span', { className: 'rnv-indent', style: { width: depth * 14 } }) : null,
              h('span', {
                className: 'rnv-caret',
                'data-hit': hasKids ? '1' : '0',

                'data-static': nodeQNorm ? '1' : '0',
                title: nodeQNorm ? '搜索时层级自动铺开，清掉关键字就恢复原来的折叠' : undefined,
                style: !hasKids ? { opacity: 0 } : nodeQNorm ? { cursor: 'default', opacity: 0.35 } : undefined,
                onClick: nodeQNorm
                  ? undefined
                  : function (node) { return function (e) { e.stopPropagation(); setCollapsed(Object.assign({}, collapsed, (function () { var o = {}; o[node.id] = !collapsed[node.id]; return o })())) } }(n),
              }, hasKids ? (isCollapsed ? '▸' : '▾') : '·'),
              h('span', { className: 'rnv-node-name' }, (n.icon ? n.icon + ' ' : '') + n.name),

              (function () {
                var tot = totalByNode.total(n.id)
                if (!tot) return null

                var label = tot > ownCount ? ownCount + '/' + tot : String(tot)
                return h('span', {
                  className: 'rnv-node-count',
                  title: tot > ownCount ? '本层 ' + ownCount + ' 条，含子分组共 ' + tot + ' 条' : '共 ' + tot + ' 条',
                }, label)
              })(),
              h('button', {
                className: 'rnv-node-more',
                title: '更多',
                onClick: function (node) {
                  return function (e) {
                    e.stopPropagation()
                    var r = e.currentTarget.getBoundingClientRect()
                    openNodeMenu(node, r.left, r.bottom + 2)
                  }
                }(n),
              }, '⋯'),
              h('button', { className: 'rnv-node-del', title: '删除分组', onClick: function (node) { return function (e) { e.stopPropagation(); removeNode(node) } }(n) }, '×'),
            ),
          )
          if (hasKids && !isCollapsed) rows = rows.concat(treeRows(n.id, depth + 1))
        }
        return rows
      }

      var allCollapsed = s.nodes.length > 0 && s.nodes.every(function (n) { return collapsed[n.id] })
      function toggleAll() {
        if (allCollapsed) { setCollapsed({}); return }
        var o = {}
        s.nodes.forEach(function (n) { o[n.id] = true })
        setCollapsed(o)
      }

      var totalNodeCount = s.nodes.length
      var view = (s.settings && s.settings.view) || 'board'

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
          kidsOut.push(h('div', { className: 'rnv-menu-h' }, '分组'))
          kidsOut.push(menuBtn('＋ 新建子分组', function () { setNodeEd({ parentId: node.id }); setMenu(null) }))
          kidsOut.push(menuBtn('＋ 在这里添加资源', function () { setEditor({ nodeId: node.id }); setMenu(null) }))
          kidsOut.push(h('hr'))
          kidsOut.push(menuBtn('✎ 重命名 / 改图标', function () { setNodeEd({ node: node }); setMenu(null) }))
          kidsOut.push(menuBtn('📂 只看这一组', function () { setSelNode(node.id); setMenu(null) }))
          kidsOut.push(h('hr'))
          kidsOut.push(menuBtn('✕ 删除分组', function () { removeNode(node); setMenu(null) }, { danger: true }))
          return h('div', { ref: menuRef, className: 'rnv-menu', style: style, onMouseDown: function (e) { e.stopPropagation() } }, box.apply(null, kidsOut))
        }

        var item = m.item
        var noCands = item.type === 'cmd' || item.type === 'text'
        kidsOut.push(h('div', { className: 'rnv-menu-h' }, labelOf(item.type) + (item.pinned ? ' · 已置顶' : '')))
        kidsOut.push(menuBtn('↗ 打开', function () { openItem(item, item.openerIndex); setMenu(null) }))
        if (!noCands) {
          if (item.openers && item.openers.length) {
            kidsOut.push(menuBtn('↗ 用 ' + ((item.openers[item.openerIndex || 0] || {}).label || '选定程序') + ' 打开', function () { openItem(item, item.openerIndex); setMenu(null) }))
          }

          kidsOut.push(menuBtn((m.showCands ? '▾ ' : '▸ ') + (m.loading ? '查找可用程序…' : '用其它程序打开'), function () {
            setMenu(function (mm) { return mm ? Object.assign({}, mm, { showCands: !mm.showCands }) : mm })
          }))
          if (m.showCands) {
            if (m.loading) {
              kidsOut.push(h('div', { className: 'rnv-menu-empty' }, '正在问系统有哪些程序…'))
            } else if (!(m.cands || []).length) {
              kidsOut.push(h('div', { className: 'rnv-menu-empty' }, '这个类型没找到可选的程序'))
            } else {
              var candBox = (m.cands || []).map(function (c, i) {
                var current = (item.openers || [])[0] && ((item.openers[0] || {}).cmd === c.cmd)
                return menuBtn((current ? '✓ ' : '') + c.label, function () { saveAsOpener(item, c, i, m.cands) }, { key: 'c' + i, current: current, sub: true })
              })
              kidsOut.push(h('div', { className: 'rnv-menu-cands' }, candBox))
            }
            if (item.openers && item.openers.length) {
              kidsOut.push(menuBtn('↺ 改回系统默认程序', function () { useSystemDefault(item) }, { sub: true }))
            }
          }
        }
        kidsOut.push(h('hr'))
        kidsOut.push(menuBtn('📌 ' + (item.pinned ? '取消置顶' : '置顶'), function () {
          req('item', { method: 'POST', body: { id: item.id, pinned: !item.pinned } }).then(applyState).catch(function () {})
          setMenu(null)
        }))
        kidsOut.push(menuBtn('✎ 编辑', function () { setEditor({ item: item, nodeId: item.nodeId }); setMenu(null) }))
        kidsOut.push(menuBtn('⧉ 复制路径', function () { copyText(item.target, '已复制'); setMenu(null) }))
        if (!noCands) {
          kidsOut.push(menuBtn('⌨ 复制打开命令', function () {
            req('open', { method: 'POST', body: { id: item.id, openerIndex: item.openerIndex, dryRun: true } })
              .then(function (j) { copyText((j && j.command) || '', '已复制命令'); setMenu(null) })
              .catch(function (e) { flash(e.message) })
          }))
          kidsOut.push(menuBtn('📂 在文件夹中显示', function () { revealItem(item) }))
        }
        kidsOut.push(h('hr'))
        kidsOut.push(menuBtn('✕ 删除', function () { removeItem(item); setMenu(null) }, { danger: true }))
        return h('div', { ref: menuRef, className: 'rnv-menu', style: style, onMouseDown: function (e) { e.stopPropagation() } }, box.apply(null, kidsOut))
      }

      function renderConfirm() {
        if (!confirmBox) return null
        return h('div', { className: 'rnv-mask', onMouseDown: function (e) { if (e.target === e.currentTarget) setConfirmBox(null) } },
          h('div', { className: 'rnv-confirm' },
            h('h4', null, confirmBox.title),
            h('p', null, confirmBox.text),
            h('div', { className: 'rnv-confirm-foot' },
              h('button', { className: 'rnv-btn', onClick: function () { setConfirmBox(null) } }, '取消'),
              h('button', {
                className: 'rnv-btn',
                'data-danger': confirmBox.danger ? '1' : '0',

                autoFocus: false,
                onClick: function () {
                  var fn = confirmBox.onOk
                  setConfirmBox(null)
                  if (typeof fn === 'function') fn()
                },
              }, confirmBox.okText || '确定'),
            ),
          ),
        )
      }

      return h(
        'div',
        { className: 'rnv-root', style: { position: 'relative' } },

        h(
          'div',
          { className: 'rnv-side' },
          h('div', { className: 'rnv-side-head' },
            h('span', null, '资源库'),
            h('span', { style: { display: 'flex', gap: 4 } },
              h('button', { className: 'rnv-btn', style: { padding: '1px 6px' }, title: allCollapsed ? '全部展开' : '全部折叠', onClick: function () { toggleAll() } }, allCollapsed ? '⊞' : '⊟'),
              h('button', { className: 'rnv-btn', style: { padding: '1px 6px' }, title: '新建分组（建在当前选中的分组里面）', onClick: function () { setNodeEd({ parentId: selNode === '*' || selNode === null ? null : selNode }) } }, '＋'),
            ),
          ),

          totalNodeCount
            ? h(
                'div',
                { className: 'rnv-side-search' },
                h('input', {
                  className: 'rnv-input',
                  placeholder: '找分组…',
                  value: nodeQ,
                  onChange: function (e) { setNodeQ(e.target.value) },
                }),
                nodeQ ? h('button', { className: 'rnv-clear', onClick: function () { setNodeQ('') } }, '清除') : null,
              )
            : null,
          h(
            'div',
            { className: 'rnv-tree' },

            h('div', { className: 'rnv-node', 'data-active': selNode === '*' ? '1' : '0', onClick: function () { setSelNode('*') } },
              h('span', { className: 'rnv-caret' }, ''),
              h('span', { className: 'rnv-node-name' }, '全部资源'),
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

        moveItemInto(moving, null)
      },
    }),
              h('span', { className: 'rnv-caret' }, ''),
              h('span', { className: 'rnv-node-name' }, '未分组'),
              h('span', { style: { fontSize: 10, opacity: 0.5 } }, String(s.items.filter(function (x) { return !x.nodeId }).length)),
            ),
            treeRows('root', 0),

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

                moveNodeTo(moving, null, 1e9)
                flash('已移回最外层')
              },
            }, drag && drag.kind === 'node' ? '放到这里 = 移回最外层' : ''),
            nodeQNorm ? h('div', { className: 'rnv-hint' }, (function () {
              var hitCount = Object.keys(nodeHit || {}).length
              return hitCount ? ('找到 ' + hitCount + ' 个分组（直接上级都铺出来了）') : '没有名字像这样的分组'
            })()) : null,
            totalNodeCount ? h('div', { className: 'rnv-hint' }, '拖中间 = 放进去 · 拖边缘 = 换位置') : null,
            !totalNodeCount ? h('div', { style: { padding: '8px 8px', fontSize: 11, opacity: 0.6, lineHeight: 1.7 } }, '还没有分组。点上面的 ＋ 建一个，比如「项目」「参考网站」「常用工具」。') : null,
          ),
        ),

        h(
          'div',
          { className: 'rnv-main' },
          h(
            'div',
            { className: 'rnv-bar' },
            h('input', { className: 'rnv-input', placeholder: '搜索标题 / 路径 / 标签…', value: q, onChange: function (e) { setQ(e.target.value) } }),
            h('button', { className: 'rnv-btn', title: '切换视图', onClick: function () { setView(view === 'board' ? 'list' : 'board') } }, view === 'board' ? '▤ 列表' : '▦ 看板'),

            h('button', {
              className: 'rnv-btn',
              'data-primary': sortMode === 'recent' ? '1' : '0',
              title: sortMode === 'recent'
                ? '现在按最近打开排（点一下回到手动拖的顺序）'
                : '现在按你自己拖的顺序排（点一下换成最近打开的）',
              onClick: function () { setSort(sortMode === 'recent' ? 'order' : 'recent') },
            }, sortMode === 'recent' ? '🕘 最近打开' : '⇅ 手动顺序'),
            h(DataMenu, { onExport: exportAll, onImport: importAll, onReplace: replaceAll }),
            h('button', { className: 'rnv-btn', 'data-primary': '1', onClick: function () { setEditor({ nodeId: selNode === '*' || selNode === null ? null : selNode }) } }, '＋ 添加'),
          ),
          h(
            'div',
            { className: 'rnv-filters' },

            h(
              'div',
              { className: 'rnv-filter-row', 'data-filter': 'type' },
              h('span', { className: 'rnv-filter-h' }, '类型'),
              TYPES.map(function (t) {
                var on = selTypes.indexOf(t.v) >= 0
                return h('button', {
                  key: t.v, className: 'rnv-chip', 'data-kind': 'type', 'data-on': on ? '1' : '0',
                  onClick: function () {
                    setSelTypes(on ? selTypes.filter(function (x) { return x !== t.v }) : selTypes.concat([t.v]))
                  },
                }, t.glyph + ' ' + t.label)
              }),
              selTypes.length ? h('button', { className: 'rnv-clear', onClick: function () { setSelTypes([]) } }, '清除') : null,
            ),
            h(
              'div',
              { className: 'rnv-filter-row', 'data-filter': 'tag' },
              h('span', { className: 'rnv-filter-h' }, '标签'),
              (s.tags || []).length
                ? (s.tags || []).slice(0, 16).map(function (t) {
                    var on = selTags.indexOf(t.tag) >= 0
                    return h('button', {
                      key: 'tag' + t.tag, className: 'rnv-chip', 'data-kind': 'tag', 'data-on': on ? '1' : '0',
                      onClick: function () { setSelTags(on ? selTags.filter(function (x) { return x !== t.tag }) : selTags.concat([t.tag])) },
                    }, '#' + t.tag + ' ' + t.count)
                  })
                : h('span', { style: { fontSize: 11, opacity: 0.5 } }, '还没有标签 —— 编辑资源时可以给它加，像「开发」「参考」「工作区」'),
              selTags.length ? h('button', { className: 'rnv-clear', onClick: function () { setSelTags([]) } }, '清除') : null,
            ),
            selTags.length || selTypes.length || q
              ? h('div', { style: { display: 'flex' } }, h('button', { className: 'rnv-clear', onClick: function () { setSelTags([]); setSelTypes([]); setQ('') } }, '清除全部筛选'))
              : null,
          ),
          h('div', { className: 'rnv-stat' },
            s.stats.nodes + ' 个分组 · ' + s.stats.items + ' 条资源 · ' + s.stats.tags + ' 个标签' +
            (visible.length !== s.stats.items ? ' · 当前显示 ' + visible.length + ' 条' : '') +
            (visible.length > 1 ? ' · 拖着卡片换位置，拖到别的分组上就移进去' : '') +
            ' · 数据文件 ' + ((meta && meta.dataFile) || 'state.json')),
          h(
            'div',
            { className: 'rnv-body' },
            !visible.length
              ? h(
                  'div',
                  { className: 'rnv-empty' },
                  s.items.length ? '没有匹配的资源。试试清掉筛选条件。' : h('div', null,
                    h('div', null, '资源库还是空的。'),
                    h('div', { style: { marginTop: 8 } }, '点右上角「＋ 添加」，把常用的网址、项目目录、文档、启动脚本都收进来 ——'),
                    h('div', null, '以后在这个面板里一眼看全、点一下就打开。'),
                  ),
                )
              : view === 'board'
                ? h('div', { className: 'rnv-board' }, visible.map(function (item) {
                    var missing = probes[item.id] === false
                    var dragable = canDragItems ? dragProps('item', item.id, groupKeyOfIt(item), sibIdsOf(groupKeyOfIt(item))) : {}
                    return h(
                      'div',
                      Object.assign({
                        key: item.id, className: 'rnv-card',
                        'data-pinned': item.pinned ? '1' : '0',
                        'data-missing': missing ? '1' : '0',
                        'data-drag': drag && drag.id === item.id ? '1' : '0',
                        'data-dragover': drag && drag.overId === item.id ? '1' : '0',
                        title: item.target + (item.note ? '\n' + item.note : ''),
                        onClick: function (it) { return function (e) { if (e.button === 0) clickItem(it) } }(item),
                        onContextMenu: function (it) { return function (e) { e.preventDefault(); e.stopPropagation(); openItemMenu(it, e.clientX, e.clientY) } }(item),
                      }, dragable),
                      h('div', { className: 'rnv-card-top' },
                        h('span', null, (item.icon || glyphOf(item.type))),
                        h('span', { className: 'rnv-card-title' }, item.title),
                        item.pinned ? h('span', { style: { fontSize: 10, opacity: 0.6 } }, '📌') : null,
                        missing ? h('span', { className: 'rnv-badge' }, '找不到') : null,
                      ),
                      h('div', { className: 'rnv-card-target' }, item.target),
                      item.openers && item.openers.length
                        ? h('div', { className: 'rnv-openwith' }, '用 ' + ((item.openers[item.openerIndex || 0] || item.openers[0] || {}).label || '?') + ' 打开')
                        : null,
                      item.tags && item.tags.length
                        ? h('div', { className: 'rnv-card-tags' }, item.tags.slice(0, 4).map(function (t) { return h('span', { key: t, className: 'rnv-card-tag' }, '#' + t) }))
                        : null,
                    )
                  }))
                : h('div', { className: 'rnv-list' }, visible.map(function (item) {
                    var missing = probes[item.id] === false
                    return h(
                      'div',
                      Object.assign({
                        key: item.id, className: 'rnv-row',
                        'data-drag': drag && drag.id === item.id ? '1' : '0',
                        'data-dragover': drag && drag.overId === item.id ? '1' : '0',
                        title: item.target,
                        onClick: function (it) { return function () { clickItem(it) } }(item),
                        onContextMenu: function (it) { return function (e) { e.preventDefault(); e.stopPropagation(); openItemMenu(it, e.clientX, e.clientY) } }(item),
                      }, canDragItems ? dragProps('item', item.id, groupKeyOfIt(item), sibIdsOf(groupKeyOfIt(item))) : {}),
                      h('span', null, (item.icon || glyphOf(item.type))),
                      h('span', { style: { fontWeight: 600, maxWidth: '34%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.title),
                      h('span', { className: 'rnv-row-target' }, item.target),
                      item.openers && item.openers.length
                        ? h('span', { className: 'rnv-openwith' }, '用 ' + ((item.openers[item.openerIndex || 0] || item.openers[0] || {}).label || '?') + ' 打开')
                        : null,
                      missing ? h('span', { className: 'rnv-badge' }, '找不到') : null,
                      item.pinned ? h('span', { style: { fontSize: 10, opacity: 0.6 } }, '📌') : null,
                      h('button', { className: 'rnv-btn', style: { padding: '1px 6px' }, onClick: function (it) { return function (e) { e.stopPropagation(); setEditor({ item: it, nodeId: it.nodeId }) } }(item) }, '改'),
                      h('button', { className: 'rnv-btn', style: { padding: '1px 6px' }, onClick: function (it) { return function (e) { e.stopPropagation(); removeItem(it) } }(item) }, '删'),
                    )
                  })),
          ),
        ),

        menu ? h('div', { style: { position: 'fixed', inset: 0, zIndex: 55 }, onMouseDown: function () { setMenu(null) }, onContextMenu: function (e) { e.preventDefault(); setMenu(null) } }) : null,
        menu ? renderMenu() : null,
        editor
          ? h(ItemEditor, {
              item: editor.item,
              nodeId: editor.nodeId,
              state: s,
              onCancel: function () { setEditor(null) },
              onSaved: function (next) { applyState(next); setEditor(null); flash('已保存') },

              onShowDup: function (id) {
                var target = (s.items || []).filter(function (it) { return it.id === id })[0]
                setEditor(null)
                setQ('')
                setSelTags([])
                setSelTypes([])
                if (target) {
                  setSelNode(target.nodeId === null || target.nodeId === undefined ? null : target.nodeId)
                  flash('已经在库里：' + (target.title || target.target))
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
              onSaved: function (next) { applyState(next); setNodeEd(null); flash('已保存') },
            })
          : null,
        h(Toast, { text: toast }),
        renderConfirm(),
      )
    }

    

    function SidebarIcon() {
      return h('span', { style: { fontSize: 15, lineHeight: 1, display: 'inline-block' }, title: '资源导航' }, '🧭')
    }

    return {
      inject: ['slots'],
      apply: function (ctx) {

        ctx.slots.inject('main', function () {
          return ctx.slots.register({ name: 'main', key: PANEL_ID }, Panel)
        })
        ctx.effect(function () {
          var dispose = null
          function mount() {
            if (dispose) dispose()
            dispose = ctx.slots.inject('sidebar.panellist', function () {
              return ctx.slots.register(
                { name: 'sidebar.panellist', id: PANEL_ID, order: 46, label: function () { return '资源导航' } },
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
