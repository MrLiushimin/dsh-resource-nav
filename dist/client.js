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

    
    function lastNodeToSel(v) {
      if (v === ROOTKEY) return null
      if (typeof v === 'string' && v && v !== '*') return v
      return '*'
    }

    
    function selToLastNode(sel) {
      if (sel === null) return ROOTKEY
      return sel === '*' ? '*' : String(sel)
    }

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

      if (init.cache === undefined) init.cache = 'no-store'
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

    function rawFetch(path) {
      return fetch(API + path, { cache: 'no-store' })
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

      '.rnv-rt{font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-secondary,#555)}',
      '.rnv-rt-line{min-height:1.5em}',
      '.rnv-rt-compact{max-height:76px;overflow:hidden;font-size:11px;line-height:1.45;color:var(--dsw-alias-label-tertiary,#888)}',
      '.rnv-rt-img{display:block;max-width:100%;max-height:160px;border-radius:6px;margin:3px 0;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.08));object-fit:contain;background:rgba(0,0,0,.02)}',
      '.rnv-rt-img[data-broken="1"]{min-width:54px;min-height:34px;border-style:dashed}',
      '.rnv-rt-more{font-size:10px;opacity:.55;padding:1px 0}',

      '.rnv-viewer-img{display:block;max-width:100%;max-height:66vh;margin:0 auto;border-radius:8px;cursor:zoom-out}',

      '.rnv-zimg{display:block}',
      '.rnv-zimg>img[data-zoomable="1"]{cursor:zoom-in}',

      '.rnv-zoom{position:fixed;inset:0;z-index:200;background:rgba(0,0,0,.86);display:flex;align-items:center;justify-content:center;flex-direction:column;gap:10px;padding:18px;cursor:zoom-out}',
      '.rnv-zoom-pic{max-width:96vw;max-height:88vh;object-fit:contain;border-radius:6px;background:#fff;box-shadow:0 18px 60px rgba(0,0,0,.5)}',
      '.rnv-zoom-tip{color:rgba(255,255,255,.7);font-size:12px}',
      '.rnv-viewer-body{max-height:70vh;overflow:auto}',

      '.rnv-rich{display:flex;flex-direction:column;gap:6px}',
      '.rnv-rich-tools{display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
      '.rnv-rich-hint{font-size:11px;color:var(--dsw-alias-label-tertiary,#999)}',
      '.rnv-rich-ta{width:100%;min-height:128px;max-height:44vh;resize:vertical;padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));background:var(--dsw-alias-bg-base,#fff);color:inherit;font:inherit;line-height:1.55;box-sizing:border-box}',
      '.rnv-rich-ta:focus{outline:none;border-color:var(--dsw-alias-accent,#3b82f6)}',

      '.rnv-rich-ta[data-drag="1"]{border-color:var(--dsw-alias-accent,#3b82f6);background:rgba(59,130,246,.05)}',

      '.rnv-rblocks{display:block;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:8px;padding:8px 10px;background:var(--dsw-alias-bg-base,#fff);max-height:44vh;overflow:auto;line-height:1.55}',
      '.rnv-rblocks:focus-within{border-color:var(--dsw-alias-accent,#3b82f6)}',

      '.rnv-rblocks[data-drag="1"]{border-color:var(--dsw-alias-accent,#3b82f6);background:rgba(59,130,246,.05)}',
      '.rnv-rblk-ta{display:block;width:100%;border:none;background:transparent;padding:0;margin:0;resize:none;overflow:hidden;font:inherit;line-height:1.55;color:inherit;min-height:0}',
      '.rnv-rblk-ta:focus{outline:none}',
      '.rnv-rblk-img{position:relative;margin:6px 0;padding:0}',
      '.rnv-rblk-pic{display:block;max-width:100%;max-height:220px;border-radius:6px;object-fit:contain}',
      '.rnv-rblk-pic[data-broken="1"]{min-width:80px;min-height:48px;border:1px dashed var(--dsw-alias-border-l2,rgba(0,0,0,.2))}',

      '.rnv-rblk-bar{display:flex;align-items:center;gap:6px;margin-top:4px;opacity:0;transition:opacity .12s}',
      '.rnv-rblk-img:hover .rnv-rblk-bar,.rnv-rblk-img:focus-within .rnv-rblk-bar{opacity:1}',
      '.rnv-rblk-cap{flex:1;min-width:0;font-size:11px;padding:2px 6px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));background:var(--dsw-alias-bg-base,#fff);color:inherit}',
      '.rnv-rblk-cap:focus{outline:none;border-color:var(--dsw-alias-accent,#3b82f6)}',
      '.rnv-rich-err{font-size:11px;color:#e5484d}',
      '.rnv-emopanel{display:flex;flex-wrap:wrap;gap:3px;padding:6px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));max-height:132px;overflow:auto}',

      '.rnv-row-text{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-wrap;line-height:1.4;max-height:2.8em}',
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

      '.rnv-grouptree{max-height:190px;overflow:auto;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:6px;padding:4px 6px;display:flex;flex-direction:column;gap:1px}',
      '.rnv-gtrow{display:flex;align-items:center;gap:6px;padding:2px 3px;border-radius:4px;font-size:12px;cursor:pointer}',
      '.rnv-gtrow:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05))}',
      '.rnv-gtrow[data-on="1"]{background:var(--dsw-alias-interactive-bg-active,rgba(107,92,255,.12))}',
      '.rnv-gtbox{width:13px;height:13px;flex:0 0 auto;margin:0;cursor:pointer}',
      '.rnv-gtname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rnv-gtcount{font-size:10px;opacity:.5;flex:0 0 auto}',
      '.rnv-gtrootrow{border-bottom:1px dashed var(--dsw-alias-border-l2,rgba(0,0,0,.12));padding-bottom:4px;margin-bottom:2px;font-weight:600}',
      '.rnv-gtempty{font-size:11px;opacity:.55;padding:6px 4px}',

      '.rnv-imp-sum{font-size:12px;line-height:1.7;opacity:.85}',
      '.rnv-imp-sum b{font-weight:600}',
      '.rnv-imp-opts{display:flex;flex-wrap:wrap;gap:10px;align-items:center;font-size:12px}',
      '.rnv-imp-check{display:inline-flex;align-items:center;gap:5px;cursor:pointer}',
      '.rnv-imp-chead{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;font-weight:600;opacity:.8}',
      '.rnv-imp-bulk{display:flex;gap:5px;flex-wrap:wrap}',
      '.rnv-imp-conflicts{max-height:210px;overflow:auto;display:flex;flex-direction:column;gap:5px;padding-right:2px}',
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
      '.rnv-impshow{font-size:12px;line-height:1.6;max-height:150px;overflow:auto;padding:6px 8px;border-radius:6px;background:var(--dsw-alias-bg-l1,rgba(0,0,0,.035));word-break:break-all}',
      '.rnv-impok{display:inline-flex;align-items:center;gap:4px}',

      '.rnv-expsect{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;font-weight:600;opacity:.8;margin-top:2px}',
      '.rnv-explist{max-height:150px;overflow:auto;display:flex;flex-direction:column;gap:2px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.12));border-radius:6px;padding:4px 6px}',
      '.rnv-exprow{display:flex;align-items:center;gap:6px;padding:2px 3px;border-radius:4px;font-size:12px}',
      '.rnv-exprow:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05))}',
      '.rnv-exprow-t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rnv-exprow-g{font-size:10px;opacity:.5;flex:0 0 auto}',
      '.rnv-expfoot{display:flex;align-items:center;justify-content:space-between;gap:10px}',
      '.rnv-expcount{font-size:11px;opacity:.75}',
      '.rnv-hintline{font-size:11px;opacity:.65;line-height:1.6;margin:2px 0}',

      '.rnv-dup-sum{font-size:12px;line-height:1.6;margin:2px 0 6px}',
      '.rnv-dup-list{max-height:320px;overflow:auto;display:flex;flex-direction:column;gap:10px}',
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

      '.rnv-dupkeep{flex:0 0 auto;font-size:10px;padding:0 5px;border-radius:4px;background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));opacity:.7}',
      '.rnv-imp-nodes{max-height:110px;overflow:auto;display:flex;flex-direction:column;gap:1px;padding:4px 6px;border:1px dashed var(--dsw-alias-border-l2,rgba(0,0,0,.14));border-radius:6px}',
      '.rnv-openwith{display:inline-block;margin-top:3px;font-size:10px;padding:0 5px;border-radius:4px;background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));opacity:.85;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.rnv-toast{position:absolute;left:50%;bottom:14px;transform:translateX(-50%);background:rgba(0,0,0,.82);color:#fff;padding:6px 13px;border-radius:999px;font-size:12px;z-index:80;max-width:88%}',
      '.rnv-badge{font-size:10px;padding:0 4px;border-radius:4px;background:rgba(229,72,77,.14);color:#e5484d}',
      '.rnv-stat{padding:3px 10px;font-size:11px;color:var(--dsw-alias-label-tertiary,#999);border-bottom:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.06))}',

      '[data-drag="1"]{opacity:.4}',
      '.rnv-card[data-dragover="1"],.rnv-row[data-dragover="1"]{box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary,#6b5cff)}',
      '.rnv-node[data-dragover="1"]{box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary,#6b5cff)}',

      '.rnv-selbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:4px 10px;font-size:11px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.06));background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.03))}',
      '.rnv-selcount{font-weight:600;flex:0 0 auto}',
      '.rnv-selhint{opacity:.55;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',

      '.rnv-selbar .rnv-btn[data-danger="1"]{background:transparent;border-color:rgba(229,72,77,.45);color:#e5484d}',
      '.rnv-selbar .rnv-btn[data-danger="1"]:hover:not(:disabled){background:rgba(229,72,77,.08)}',
      '.rnv-selbar .rnv-btn[data-danger="1"]:disabled{opacity:.45}',
      '.rnv-card[data-selmode="1"],.rnv-row[data-selmode="1"]{cursor:default}',

      '.rnv-card[data-selmode="1"]::before,.rnv-row[data-selmode="1"]::before{content:"☐";position:absolute;left:5px;top:6px;font-size:12px;line-height:1;opacity:.45}',
      '.rnv-row[data-selmode="1"]::before{top:50%;left:8px;transform:translateY(-50%)}',

      '.rnv-row[data-selmode="1"]{position:relative}',
      '.rnv-card[data-sel="1"]::before,.rnv-row[data-sel="1"]::before{content:"☑";opacity:1;color:var(--dsw-alias-brand-primary,#6b5cff)}',
      '.rnv-card[data-sel="1"]{border-color:var(--dsw-alias-brand-primary,#6b5cff);background:color-mix(in srgb,var(--dsw-alias-brand-primary,#6b5cff) 7%,transparent)}',
      '.rnv-row[data-sel="1"]{background:color-mix(in srgb,var(--dsw-alias-brand-primary,#6b5cff) 10%,transparent)}',
      '.rnv-card[data-selmode="1"],.rnv-row[data-selmode="1"]{padding-left:22px}',

      '.rnv-set-h{font-size:12px;font-weight:600;margin:2px 0 2px}',
      '.rnv-set-note{font-size:11px;line-height:1.7;opacity:.62;margin-bottom:8px}',
      '.rnv-set-list{display:flex;flex-direction:column;gap:6px;max-height:46vh;overflow:auto}',
      '.rnv-set-row{padding:8px 10px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:8px;cursor:pointer}',
      '.rnv-set-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.03))}',
      '.rnv-set-row[data-on="1"]{border-color:var(--dsw-alias-brand-primary,#6b5cff);background:color-mix(in srgb,var(--dsw-alias-brand-primary,#6b5cff) 7%,transparent)}',
      '.rnv-set-row:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#6b5cff);outline-offset:1px}',
      '.rnv-set-t{font-size:12px;font-weight:600}',
      '.rnv-set-d{font-size:11px;line-height:1.65;opacity:.68;margin-top:3px}',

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
              h('button', { onClick: function () { setOpen(false); props.onExport() } }, '⬇ 导出成 JSON 文件（全量备份）'),
              h('button', { onClick: function () { setOpen(false); props.onExportPick() } }, '🎯 挑着导出…（只导一部分）'),
              h('hr'),
              h('button', { onClick: function () { setOpen(false); props.onImport() } }, '⬆ 导入…（逐条决定冲突）'),
              h('button', { onClick: function () { setOpen(false); props.onBookmarks() } }, '🔖 导入浏览器书签…'),
              h('hr'),
              h('button', { onClick: function () { setOpen(false); props.onDuplicates() } }, '🔍 查重复…（同一个东西进了好几份）'),
              h('hr'),
              h('button', { 'data-danger': '1', onClick: function () { setOpen(false); props.onReplace() } }, '⇄ 用备份替换全部'),
            )
          : null,
        open ? h('div', { style: { position: 'fixed', inset: 0, zIndex: 54 }, onMouseDown: function () { setOpen(false) } }) : null,
      )
    }

    

    var CLIP_MODE_ITEMS = [
      {
        v: 'rich',
        label: '文字 + 富文本',
        hint: '微信 / Word / 飞书 / 浏览器：文字和图一起贴进去。钉钉：只贴文字，图没了。',
      },
      {
        v: 'both',
        label: '文字 + 整段长图',
        hint: '钉钉会弹「保留文字 / 转为图片」，选后者 = 完整图文。微信只贴那张长图（内容完整，但是图片）。',
      },
      {
        v: 'shot',
        label: '只给整段长图',
        hint: '不弹选择框，钉钉 / 微信 / 任何收图的地方一次贴全。代价：文字变成图片，不能编辑和搜索。',
      },
    ]

    function SettingsDialog(props) {
      var st = props.state
      var cur = (st && st.settings && st.settings.clipMode) || 'rich'
      var pickSt = useState(cur)
      var pick = pickSt[0]
      var setPick = pickSt[1]
      var busySt = useState(false)
      var busy = busySt[0]
      var setBusy = busySt[1]

      var savedSt = useState('') // '' | 'saved' | 'stale'
      var saved = savedSt[0]
      var setSaved = savedSt[1]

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

            setPick(was)
            setSaved('stale')
          }
        })
      }

      return h(
        Dialog,
        { label: '设置', onCancel: props.onCancel, onSubmit: null },
        h('h3', { className: 'rnv-dialog-title' }, '⚙ 设置'),
        h('div', { className: 'rnv-set-h' }, '复制带图的文本时，剪贴板里放什么'),
        h('div', { className: 'rnv-set-note' },
          '钉钉会把富文本里的图剥掉、微信又会因为剪贴板里有图片而把文字全丢掉 —— ' +
          '两边没法同时满足，只能选一档。选完点一下卡片就能试。'),
        h('div', { className: 'rnv-set-list' },
          CLIP_MODE_ITEMS.map(function (it) {
            return h('div', {
              key: it.v,
              className: 'rnv-set-row',
              'data-on': pick === it.v ? '1' : '0',
              role: 'radio',
              'aria-checked': pick === it.v ? 'true' : 'false',
              tabIndex: 0,
              onClick: function () { choose(it.v) },
              onKeyDown: function (e) {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(it.v) }
              },
            },
              h('div', { className: 'rnv-set-t' }, (pick === it.v ? '● ' : '○ ') + it.label),
              h('div', { className: 'rnv-set-d' }, it.hint),
            )
          }),
        ),
        h('div', { className: 'rnv-dialog-foot' },
          h('span', { className: 'rnv-expcount rnv-set-save', 'data-stale': saved === 'stale' ? '1' : '0' },
            busy ? '保存中…'
              : saved === 'saved' ? '已保存'
                : saved === 'stale' ? '宿主还没认这一档：退出 DSH 再打开'
                  : ''),
          h('button', { className: 'rnv-btn', 'data-primary': '1', onClick: props.onCancel }, '好了'),
        ),
      )
    }

    

    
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
        reader.onerror = function () { if (onError) onError(new Error('读不了这个文件')) }
        reader.readAsText(file)
      }
      input.click()
    }

    
    function downloadText(filename, text) {      var blob = new Blob([text], { type: 'application/json' })
      var url = URL.createObjectURL(blob)
      var a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)

      setTimeout(function () { URL.revokeObjectURL(url) }, 2000)
    }

    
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
        reader.onerror = function () { if (onError) onError(new Error('这张图读不了')) }
        reader.readAsDataURL(file)
      }
      input.click()
    }

    

    var ASSET_RE = /!\[([^\]\n]*)\]\(asset:([a-f0-9]{16}\.(?:png|jpg|gif|webp|bmp))\)/gi
    var ASSET_BARE_RE = /(^|[\s(])asset:([a-f0-9]{16}\.(?:png|jpg|gif|webp|bmp))/gi

    function assetUrl(name) {

      return API + 'asset/' + name
    }

    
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

          out.push(h('div', { key: 'rm' + out.length, className: 'rnv-rt-more' }, '…还有更多图，点开看'))
          continue
        }
        usedImages += 1

        out.push(h(ZoomableImage, {
          key: 'ri' + out.length,
          className: 'rnv-rt-img',
          src: assetUrl(p.name),
          alt: p.alt || '',
          title: compact ? (p.alt || p.name) : '点一下看大图',
          zoom: !compact,
        }))
      }
      flushText()
      if (!out.length) return h('div', { className: 'rnv-rt-line' }, '（空）')
      return h('div', { className: compact ? 'rnv-rt rnv-rt-compact' : 'rnv-rt' }, out)
    }

    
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
        title: props.title || (zoomable ? '点一下看大图' : alt || ''),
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
            title: '点一下 / 按 Esc 关掉',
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
          h('span', { className: 'rnv-zoom-tip' }, '点一下关掉'))
          : null,
      )
    }

    
    function richHasImage(text) {
      return namesInRich(text).length > 0
    }

    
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

    
    function stripRich(text) {
      var parts = richParts(text)
      var out = ''
      for (var i = 0; i < parts.length; i += 1) {
        if (parts[i].kind === 'text') { out += parts[i].text; continue }
        out += parts[i].alt ? '[' + parts[i].alt + ']' : '[图片]'
      }
      return out.replace(/\n{3,}/g, '\n\n').trim()
    }

    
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

          html.push('<div><img src="' + d + '" alt="' + escapeHtml(p.alt || '') + '"></div>')
        }
      }
      flush()

      return '<div>' + html.join('') + '</div>'
    }

    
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

        var SCALE = typeof ctx.setTransform === 'function' ? 2 : 1

        ctx.font = FONT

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

              var cur = ''
              for (var ci = 0; ci < para.length; ci += 1) {
                var t = cur + para[ci]
                if (ctx.measureText(t).width > MAXW && cur) { lines.push(cur); cur = para[ci] } else { cur = t }
              }
              lines.push(cur)
              hasContent = true
            }

            if (hasContent) items.push({ kind: 'lines', lines: lines })
            continue
          }

          if (!map[p.name]) continue
          if (!seen[p.name]) { seen[p.name] = 1; names.push(p.name) }
          items.push({ kind: 'img', name: p.name })
        }
        if (!items.length) { resolve(null); return }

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
            try { ctx.drawImage(blk.img, PAD, y, blk.w, blk.h) } catch (e) {  }
            y += blk.h
          }

          try {

            resolve(cv.toDataURL('image/png'))
          } catch (e) { resolve(null) }
        }
      })
    }

    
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

    
    function canWritePng() {
      if (typeof ClipboardItem === 'undefined' || typeof ClipboardItem.supports !== 'function') return true
      try { return !!ClipboardItem.supports('image/png') } catch (e) { return false }
    }

    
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
              h('span', { className: 'rnv-gtname' }, '（最外层，不放进任何分组）'),
            )
          : null,
        rows.length ? rows : h('div', { className: 'rnv-gtempty' }, '还没有分组'),
        ungroupedCount
          ? h(
              'div',
              { className: 'rnv-gtrow rnv-gtrootrow', 'data-on': checked === 'ROOT' ? '1' : '0', onClick: function () { if (mode !== 'single') props.onPick && props.onPick('ROOT') } },
              h('span', { className: 'rnv-gtbox', 'data-on': checked === 'ROOT' ? '1' : '0' }, checked === 'ROOT' ? '✓' : ''),
              h('span', { className: 'rnv-gtname' }, '未分组'),
              h('span', { className: 'rnv-gtcount' }, String(ungroupedCount)),
            )
          : null,
      )
    }

    

    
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

      var nodeKeys = Object.keys(checked).filter(function (k) { return checked[k] })
      var itemKeys = Object.keys(pickedItems).filter(function (k) { return pickedItems[k] })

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
            props.onDone('已挑着导出：' + (doc.nodes || []).length + ' 个分组 / ' + (doc.items || []).length + ' 条资源')
          })
          .catch(function (e) { props.onDone('导出失败：' + e.message) })
          .then(function () { setBusy(false) })
      }

      var nothing = !nodeKeys.length && !itemKeys.length

      return h(
        Dialog,
        { onCancel: props.onCancel, onSubmit: function () { if (!nothing && !busy) doExport() } },
        h('h3', null, '挑着导出'),
        h('p', { className: 'rnv-hintline' }, '勾选要带走的分组（连同它底下的子分组），或者单独勾几条资源。'),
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
            (showItems ? '▾' : '▸') + ' 单独挑资源（' + itemKeys.length + ' 条已选）',
          ),
          showItems
            ? h(
                'div',
                { className: 'rnv-explist' },
                items.length
                  ? items.map(function (it) {
                      var on = !!pickedItems[it.id]
                      return h(
                        'div',
                        {
                          key: 'exp' + it.id,
                          className: 'rnv-exprow',
                          'data-on': on ? '1' : '0',
                          onClick: function (id) {
                            return function () {
                              var next = {}
                              for (var k in pickedItems) if (pickedItems[k]) next[k] = true
                              if (next[id]) delete next[id]
                              else next[id] = true
                              setPickedItems(next)
                            }
                          }(it.id),
                        },
                        h('span', { className: 'rnv-gtbox', 'data-on': on ? '1' : '0' }, on ? '✓' : ''),
                        h('span', { className: 'rnv-exprow-t' }, it.title || it.target),
                        h('span', { className: 'rnv-exprow-g' }, glyphOf(it.type)),
                      )
                    })
                  : h('div', { className: 'rnv-gtempty' }, '库里还没有资源'),
              )
            : null,
        ),
        h(
          'div',
          { className: 'rnv-expfoot' },
          h('span', { className: 'rnv-expcount' }, '将导出 ' + nodeKeys.length + ' 个分组 / ' + (itemKeys.length) + ' 条手挑的资源'),
        ),
        h(
          'div',
          { className: 'rnv-dialog-foot' },
          h('button', { className: 'rnv-btn', onClick: props.onCancel }, '取消'),
          h('button', { className: 'rnv-btn', 'data-primary': '1', disabled: nothing || busy, onClick: doExport },
            busy ? '导出中…' : (nothing ? '先勾点东西' : '导出选中')),
        ),
      )
    }

    

    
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
        return parts.length ? parts.join(' / ') : '最外层'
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
          .catch(function (e) { setErr('查不了重复：' + e.message); setLoading(false) })
      }

      useEffect(function () { load() }, [])

      var pickedIds = Object.keys(picked).filter(function (k) { return picked[k] })

      function toggle(id) {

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

            load()
          })
          .catch(function (e) { setBusy(false); setErr('删失败：' + e.message) })
      }

      var body
      if (loading) {
        body = h('p', { className: 'rnv-hintline' }, '正在查…')
      } else if (err) {
        body = h('p', { className: 'rnv-hintline' }, err)
      } else if (!groups.length) {
        body = h('p', { className: 'rnv-hintline' },
          '没有重复。库里 ' + ((stats && stats.items) || 0) + ' 条资源，每一条都是独一份的。')
      } else {
        body = [
          h('p', { className: 'rnv-dup-sum' },
            '找到 ' + ((stats && stats.groups) || groups.length) + ' 组重复，多出来 ' +
            ((stats && stats.extra) || 0) + ' 条。哪一份该留取决于它挂在哪个目录下 —— ' +
            '勾上你想删掉的，再点下面的删除。'),
          h('div', { className: 'rnv-dup-list' },
            groups.map(function (g) {
              return h(
                'div',
                { key: 'dg' + g.key, className: 'rnv-dupgroup' },
                h('div', { className: 'rnv-dupgroup-h' },
                  h('span', { className: 'rnv-duptype' }, glyphOf(g.type)),
                  h('span', { className: 'rnv-duptarget', title: g.target }, g.target),
                  h('span', { className: 'rnv-dupcnt' }, g.items.length + ' 份'),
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
                    keep ? h('span', { className: 'rnv-dupkeep' }, '建议留这份') : null,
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
          label: '查重复',
          onCancel: props.onCancel,
          onSubmit: pickedIds.length ? doDelete : null,
        },
        h('h3', { className: 'rnv-dialog-title' }, '🔍 查重复'),
        body,
        h('div', { className: 'rnv-dialog-foot' },
          h('span', { className: 'rnv-expcount' },
            pickedIds.length ? '勾了 ' + pickedIds.length + ' 条，点删除会真的删掉' : '还没勾任何一条'),
          h('button', { className: 'rnv-btn', onClick: props.onCancel }, '关闭'),
          h('button', {
            className: 'rnv-btn',
            'data-danger': '1',
            disabled: !pickedIds.length || busy,
            onClick: doDelete,
          }, busy ? '删除中…' : (pickedIds.length ? '删除勾选的 ' + pickedIds.length + ' 条' : '先勾几条')),
        ),
      )
    }

    

    
    function RichTextViewer(props) {
      var item = props.item
      var names = namesInRich(item.target)
      var copySt = useState('复制全文')
      var copyLabel = copySt[0]
      var setCopyLabel = copySt[1]

      function doCopy() {

        props.onCopy(item)
        setCopyLabel('已复制 ✓')
        setTimeout(function () { setCopyLabel('复制全文') }, 1400)
      }

      return h(
        Dialog,
        { label: '查看文本', onCancel: props.onCancel, onSubmit: doCopy },
        h('h3', { className: 'rnv-dialog-title' }, item.icon ? item.icon + ' ' : '✎ ', item.title || '未命名'),
        h('div', { className: 'rnv-viewer-body' },
          h(RichText, { text: item.target }),
        ),
        names.length
          ? h('div', { className: 'rnv-viewer-hint' }, '这段正文里有 ' + names.length + ' 张图 · 点图片看大图')
          : null,
        h('div', { className: 'rnv-dialog-foot' },
          h('span', { className: 'rnv-expcount' }, item.target.length + ' 个字符'),
          h('button', { className: 'rnv-btn', onClick: props.onCancel }, '关闭'),
          h('button', { className: 'rnv-btn', onClick: function () { props.onEdit(item) } }, '编辑'),
          h('button', { className: 'rnv-btn', 'data-primary': '1', onClick: doCopy }, copyLabel),
        ),
      )
    }

    

    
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

      var nodeName = {}
      for (var i2 = 0; i2 < (state.nodes || []).length; i2 += 1) nodeName[String(state.nodes[i2].id)] = state.nodes[i2].name

      function apply() {
        setBusy(true)
        props.onApply({ decisions: decisions, parentId: parent === 'ROOT' ? null : parent, mergeNodes: mergeNodes })
          .catch(function () { setBusy(false) })
      }

      return h(
        Dialog,
        { onCancel: props.onCancel, onSubmit: function () { if (!busy) apply() } },
        h('h3', null, '导入这份备份'),
        h(
          'div',
          { className: 'rnv-imp-sum' },
          h('span', null, '📁 ' + plan.counts.nodes + ' 个分组' + (plan.counts.mergedNodes ? '（' + plan.counts.mergedNodes + ' 个同名会并进现有的）' : '')),
          h('span', null, '📦 ' + plan.counts.items + ' 条资源'),
          h('span', { 'data-warn': conflicts.length ? '1' : '0' }, conflicts.length ? '⚠ ' + conflicts.length + ' 条重名' : '✓ 没有重名'),
        ),

        props.bookmarkSummary
          ? h(
              'p',
              { className: 'rnv-hintline' },
              '从书签文件读出 ' + props.bookmarkSummary.bookmarks + ' 条书签、' + props.bookmarkSummary.folders + ' 个目录' +
                (props.bookmarkSummary.skipped
                  ? '；另有 ' + props.bookmarkSummary.skipped + ' 条不是能打开的网址（javascript: / chrome:// 之类），已跳过'
                  : ''),
            )
          : null,

        (plan.nodes || []).length
          ? h(
              'div',
              { className: 'rnv-imp-nodes' },
              h('div', { className: 'rnv-imp-chead' }, h('span', null, '会新建 / 合并这些分组')),
              (plan.nodes || []).slice(0, 60).map(function (n) {
                return h('div', { key: 'nd' + n.docId, className: 'rnv-impok' },
                  (n.merged ? '⊂ 并进「' : '＋ ') + n.name + (n.merged ? '」' : ''),
                )
              }),
              (plan.nodes || []).length > 60
                ? h('div', { className: 'rnv-hintline' }, '…还有 ' + ((plan.nodes || []).length - 60) + ' 个')
                : null,
            )
          : null,
        h(
          'div',
          { className: 'rnv-imp-opts' },
          h(Field, { label: '导入到哪个分组（可选）' },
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
            ' 同名分组合并（不勾就是新建一套，可能出现两个一样名字的分组）',
          ),
        ),
        conflicts.length
          ? h(
              'div',
              { className: 'rnv-imp-conflicts' },
              h(
                'div',
                { className: 'rnv-imp-chead' },
                h('span', null, '这 ' + conflicts.length + ' 条库里已经有了'),
                h('span', { className: 'rnv-imp-bulk' },
                  h('button', { className: 'rnv-clear', onClick: function () { decideAll('skip') } }, '全跳过'),
                  h('button', { className: 'rnv-clear', onClick: function () { decideAll('overwrite') } }, '全覆盖'),
                  h('button', { className: 'rnv-clear', onClick: function () { decideAll('rename') } }, '全改名'),
                ),
              ),
              conflicts.map(function (c) {
                var how = decisions[c.docId] || 'skip'
                var where = c.conflict.withNodeId == null ? '最外层' : (nodeName[String(c.conflict.withNodeId)] || '（别处）')
                return h(
                  'div',
                  { key: 'cf' + c.docId, className: 'rnv-impc', 'data-how': how },
                  h('div', { className: 'rnv-impc-t' }, c.title),
                  h('div', { className: 'rnv-impc-w' },
                    c.conflict.kind === 'dup-inside'
                      ? '这份文件里本身就重复了一次'
                      : '库里已有「' + c.conflict.withTitle + '」，在「' + where + '」里',
                  ),
                  h(
                    'div',
                    { className: 'rnv-impc-act' },
                    h('button', { className: 'rnv-cbtn', 'data-on': how === 'skip' ? '1' : '0', onClick: function (id) { return function () { decide(id, 'skip') } }(c.docId) }, '跳过'),
                    h('button', { className: 'rnv-cbtn', 'data-on': how === 'overwrite' ? '1' : '0', onClick: function (id) { return function () { decide(id, 'overwrite') } }(c.docId) }, '覆盖'),
                    h('button', { className: 'rnv-cbtn', 'data-on': how === 'rename' ? '1' : '0', onClick: function (id) { return function () { decide(id, 'rename') } }(c.docId) }, '改名新增'),
                  ),
                )
              }),
            )
          : null,
        !conflicts.length && clean.length
          ? h('p', { className: 'rnv-hintline' }, '这 ' + clean.length + ' 条库里有没，会直接加进来。')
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
              (showOk ? '▾' : '▸') + ' 看看这 ' + clean.length + ' 条会新增什么')
          : null,
        h(
          'div',
          { className: 'rnv-imp-foot' },
          h('span', { className: 'rnv-expcount' },
            '跳过 ' + countOf('skip') + ' · 覆盖 ' + countOf('overwrite') + ' · 改名 ' + countOf('rename') +
            ' · 新增 ' + clean.length),
        ),
        h(
          'div',
          { className: 'rnv-dialog-foot' },
          h('button', { className: 'rnv-btn', onClick: props.onCancel }, '取消'),
          h('button', { className: 'rnv-btn', 'data-primary': '1', disabled: busy, onClick: apply }, busy ? '导入中…' : '开始导入'),
        ),
      )
    }

    function Dialog(props) {

      var boxRef = useRef(null)
      var prevRef = useRef(null)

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
            className: 'rnv-dialog',
            ref: boxRef,
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': props.label || '对话框',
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

    

    var EMOJI_PRESETS = [
      '😀', '😄', '😁', '🙂', '😉', '😍', '🤔', '😅',
      '😂', '👍', '👎', '👌', '🙏', '💪', '👏', '🔥',
      '✅', '❌', '⚠️', '❓', '❗', '💡', '📌', '🔖',
      '⭐', '❤️', '🎯', '🚀', '⚡', '🎉', '🕐', '📅',
    ]

    
    function RichEditor(props) {
      var taRefs = useRef({})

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

      
      function taAt(i) {
        return taRefs.current ? taRefs.current['t' + i] : null
      }

      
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
          } catch (e) {  }
        }, 0)
      }

      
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

      
      function addImage(dataUrl, label) {
        setErr('')
        setBusy(true)
        req('asset', { method: 'POST', body: { dataUrl: dataUrl } })
          .then(function (r) {
            setBusy(false)
            if (!r || !r.name) { setErr((r && r.error) || '这张图没存进去'); return }
            var alt = String(label || '').replace(/\.[^.]+$/, '').replace(/[\[\]\n]/g, ' ').trim()
            var bs = richBlocks(props.value)
            var f = focusRef.current || {}
            var at = typeof f.block === 'number' && bs[f.block] && bs[f.block].kind === 'text' ? f.block : -1
            var img = { kind: 'img', name: r.name, alt: alt, raw: '![' + alt + '](asset:' + r.name + ')' }
            if (at < 0) {

              var tail = bs[bs.length - 1]
              if (tail && tail.kind === 'text' && String(tail.text || '')) {
                bs.push({ kind: 'text', text: '' })
              }
              bs.splice(bs.length - 1, 0, img)
            } else {
              var text = String(bs[at].text || '')
              var caret = typeof f.caret === 'number' ? Math.min(Math.max(0, f.caret), text.length) : text.length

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
              reader.onload = function () { addImage(String(reader.result || ''), '粘贴的图') }
              reader.onerror = function () { setErr('这张图读不了') }
              reader.readAsDataURL(file)
            }
          }
        }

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

              addImage(String(fm.result || ''), f.name)
            }
          }(reader)
          reader.onerror = function () { setErr('这张图读不了') }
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
              title: '点一下看大图',
            }),
            h('div', { className: 'rnv-rblk-bar' },
              h('input', {
                className: 'rnv-rblk-cap',
                value: b.alt || '',
                placeholder: '这句图的说明（可留空）',
                onChange: function (e) { editAlt(i, e.target.value) },
                onKeyDown: function (e) { e.stopPropagation() },
              }),
              h('button', {
                className: 'rnv-btn', type: 'button',
                title: '从正文里去掉这张图',
                onClick: function () { removeImage(i) },
              }, '🗑 去掉'),
            ),
          )
        }
        var lines = String(b.text || '').split('\n').length
        return h('textarea', {
          key: 'b' + i,
          ref: function (el) {
            if (taRefs.current) taRefs.current['t' + i] = el
            if (!el) return

            try {
              el.style.height = 'auto'
              var need = el.scrollHeight
              if (need > 0) el.style.height = need + 'px'
            } catch (e) {  }
          },
          className: 'rnv-rich-ta rnv-rblk-ta',

          'data-drag': dragging ? '1' : '0',
          value: b.text || '',
          placeholder: i === 0 ? '随便一段要随手复制的话，可以换行、插图、加表情' : '',
          onChange: function (e) {
            var bs = blocks.slice()
            bs[i] = { kind: 'text', text: e.target.value }
            focusRef.current = { block: i, caret: e.target.selectionStart }
            setBlocks(bs)
          },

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
            title: '选一张本地图片插进来（插在光标处）',
            onClick: function () {
              pickImage(function (dataUrl, file) { addImage(dataUrl, file && file.name) }, function (e2) { setErr(e2.message) })
            },
          }, busy ? '存图中…' : '📷 插图'),
          h('button', {
            className: 'rnv-btn', type: 'button',
            title: '插一个表情',
            onClick: function () { setEmoOpen(!emoOpen) },
          }, emoOpen ? '😀 收起' : '😀 表情'),
          h('span', { className: 'rnv-rich-hint' }, '图可以直接拖进来、或 Ctrl+V 粘贴'),
        ),
        emoOpen
          ? h('div', { className: 'rnv-emopanel' }, EMOJI_PRESETS.map(function (em) {
              return h('button', {
                key: em, className: 'rnv-iconbtn', type: 'button',
                onClick: function () { insertEmoji(em) },
                title: '插入 ' + em,
              }, em)
            }))
          : null,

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

      function confirmOpener(cand, next) {
        if (typeof props.onAskOpener !== 'function') { if (next) next(); return }
        props.onAskOpener({
          title: '以后都用「' + cand.label + '」打开这类资源？',
          text: '这个程序会以你的权限启动，之后这条资源的每次「打开」都会用它。\n' +
            '程序：' + String(cand.cmd || '(没有路径)') +
            ((cand.args || []).length ? '\n参数：' + (cand.args || []).join(' ') : '') +
            '\n选错了可以右键「改回系统默认程序」。',
          okText: '就用它',
          danger: true,
          onOk: function () { if (next) next() },
        })
      }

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
        rawFetch('opener-candidates?type=app&target=')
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
        if (form.type === 'text' || form.type === 'cmd') { setCands({ loading: false, list: [] }); return }
        setCands({ loading: true, list: [] })
        rawFetch('opener-candidates?type=' + encodeURIComponent(form.type) + '&target=' + encodeURIComponent(form.target || ''))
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
          form.type === 'text'
            ? h(RichEditor, {
                value: form.target,
                onChange: function (v) { upd('target', v) },
                state: props.state,
              })
            : h('input', {
                value: form.target,
                autoFocus: true,
                placeholder: form.type === 'url' ? 'https://…' : 'D:\\…',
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
                  {
                    key: c.cmd + i,
                    className: 'rnv-chip',
                    'data-on': on ? '1' : '0',
                    title: on ? '点一下取消指定' : '以后都用它打开（会先确认）',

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
      var selNodeLocal = nodeSt[0]
      var setSelNodeLocal = nodeSt[1]

      var nodeTouched = useRef(false)
      var savedNode = lastNodeToSel(s && s.settings ? s.settings.lastNode : null)

      if (savedNode && savedNode !== '*' && s && Array.isArray(s.nodes)) {
        var stillThere = false
        for (var gi = 0; gi < s.nodes.length; gi += 1) if (s.nodes[gi].id === savedNode) stillThere = true
        if (!stillThere) savedNode = '*'
      }
      var selNode = nodeTouched.current ? selNodeLocal : savedNode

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

      function clickItem(item, shiftKey) {

        if (Date.now() < suppressClickUntil.current) return

        if (selMode) {
          toggleSel(item.id, !!shiftKey)
          return
        }

        if (item.type === 'text') {

          copyRich(item, '已复制文本')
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
        rawFetch('opener-candidates?type=' + encodeURIComponent(item.type) + '&target=' + encodeURIComponent(item.target))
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

      
      function assetAsDataUrl(name) {
        return rawFetch('asset/' + name)
          .then(function (r) {
            if (!r.ok) throw new Error('这张图取不回来（HTTP ' + r.status + '）')
            return r.blob()
          })
          .then(function (blob) {
            return new Promise(function (resolve, reject) {
              var reader = new FileReader()
              reader.onload = function () { resolve(String(reader.result || '')) }
              reader.onerror = function () { reject(new Error('这张图读不出来')) }
              reader.readAsDataURL(blob)
            })
          })
      }

      
      function writeRich(html, plain, withPng, pngBlob, onOk, onFail) {
        var map = {}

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

      
      function copyRich(item, okMsg) {
        var text = String(item.target || '')
        var names = namesInRich(text)
        if (!names.length) { copyText(text, okMsg); return }

        function fallback(msg) {
          copyText(stripRich(text), msg || '这个环境不支持复制图片，已复制文字')
        }

        if (typeof ClipboardItem !== 'function' || !navigator || !navigator.clipboard || !navigator.clipboard.write) {
          fallback('这个环境不支持复制图片，已复制文字')
          return
        }

        var plain = plainTextOf(text)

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

            return composeShot(text, map).then(function (shotUrl) {
              var shotBlob = shotUrl ? dataUrlToBlob(shotUrl) : null

              if (mode === 'shot') {

                if (!shotBlob) {
                  return firstImageBlob(names, map).then(function (pngBlob) {
                    if (!pngBlob) { fallback('这张图发不出去，已复制文字'); return null }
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

      
      function copyImageOnly(item) {
        var names = namesInRich(String(item.target || ''))
        if (!names.length) { flash('这条没有图片'); return }
        if (typeof ClipboardItem !== 'function' || !navigator || !navigator.clipboard || !navigator.clipboard.write) {
          flash('这个环境不支持复制图片')
          return
        }
        assetAsDataUrl(names[0])
          .then(function (url) {
            if (!url) { flash('这张图取不回来'); return }

            return firstImageBlob(names, (function () { var m = {}; m[names[0]] = url; return m })())
              .then(function (pngBlob) {
                writeRich(
                  '<div><img src="' + url + '" alt=""></div>',
                  '', true, pngBlob,
                  function () { flash('已复制图片') },
                  function () { flash('复制图片失败') })
              })
          })
          .then(null, function () { flash('复制图片失败') })
      }

      
      function copyAsShot(item) {
        var text = String(item.target || '')
        var names = namesInRich(text)
        if (typeof ClipboardItem !== 'function' || !navigator || !navigator.clipboard || !navigator.clipboard.write) {
          flash('这个环境不支持复制图片')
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

            if (!names.length) { copyText(text, '已复制文本'); return null }
            return composeShot(text, map).then(function (shotUrl) {
              var shotBlob = shotUrl ? dataUrlToBlob(shotUrl) : null
              if (!shotBlob) {

                return firstImageBlob(names, map).then(function (pngBlob) {
                  if (!pngBlob) { copyText(plain, '合成不了长图，已复制文字'); return null }
                  writeRich('', '', true, pngBlob,
                    function () { flash('已复制整段图（工具不够，只有第一张）') },
                    function () { copyText(plain, '复制图片失败，已复制文字') })
                })
              }
              writeRich('', '', true, shotBlob,
                function () { flash('已复制整段图，钉钉直接贴就好') },
                function () { copyText(plain, '复制图片失败，已复制文字') })
              return null
            })
          })
          .then(null, function () { copyText(plainTextOf(text), '复制图片失败，已复制文字') })
      }

      function exportAll() {

        rawFetch('export')
          .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text() })
          .then(function (text) {
            downloadText('resource-nav-' + Date.now() + '.json', text)
            flash('已导出全量备份')
          })
          .catch(function (e) { flash('导出失败：' + e.message) })
      }

      function openExportPick() {
        setExportPick(true)
      }

      function openImport() {
        pickFile(
          'application/json,.json',
          function (text) {
            var parsed = null
            try {
              parsed = JSON.parse(text)
            } catch (e) {
              flash('这个文件不是有效 JSON')
              return
            }
            req('import/preview', { method: 'POST', body: { doc: parsed } })
              .then(function (plan) {
                if (!plan.counts.items && !plan.counts.nodes) {
                  flash('这份备份里没有能导入的分组或资源')
                  return
                }
                setImportFlow({ doc: parsed, plan: plan })
              })
              .catch(function (e) { flash('读不了这份备份：' + e.message) })
          },
          function (e) { flash(e.message) },
        )
      }

      function openBookmarks() {
        pickFile(
          'text/html,.html,.htm',
          function (text) {
            req('import/bookmarks', { method: 'POST', body: { html: text, withDoc: true } })
              .then(function (r) {
                if (!r.plan.counts.items) {
                  flash(r.parsed.skipped
                    ? '这个文件里有 ' + r.parsed.skipped + ' 条书签，但都不是能打开的网址'
                    : '没从这个文件里读出书签')
                  return
                }
                setImportFlow({
                  doc: r.doc,
                  plan: r.plan,
                  bookmarkSummary: r.parsed,
                })
                if (r.parsed.skipped) {
                  flash('读出 ' + r.parsed.bookmarks + ' 条书签，' + r.parsed.skipped + ' 条打不开的已跳过')
                }
              })
              .catch(function (e) { flash('解析书签失败：' + e.message) })
          },
          function (e) { flash(e.message) },
        )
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
          if (a.items) bits.push('新增 ' + a.items)
          if (a.renamed) bits.push('改名新增 ' + a.renamed)
          if (a.overwritten) bits.push('覆盖 ' + a.overwritten)
          if (a.skipped) bits.push('跳过 ' + a.skipped)
          if (a.nodes) bits.push('分组 ' + a.nodes)
          flash('导入完成：' + (bits.join(' · ') || '什么都没变'))
        })
      }

      function replaceAll() {
        pickFile(
          'application/json,.json',
          function (text) {
            var parsed = null
            try {
              parsed = JSON.parse(text)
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
          },
          function (e) { flash(e.message) },
        )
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
        askConfirm({
          title: '以后都用「' + cand.label + '」打开这类资源？',
          text: '这个程序会以你的权限启动，之后这条资源的每次「打开」都会用它。\n' +
            '程序：' + String(cand.cmd || '(没有路径)') +
            ((cand.args || []).length ? '\n参数：' + (cand.args || []).join(' ') : '') +
            '\n选错了可以右键「改回系统默认程序」。',
          okText: '就用它',
          danger: true,
          onOk: function () {
            req('item', { method: 'POST', body: { id: item.id, openers: list, openerIndex: index || 0 } })
              .then(function (next) {
                applyState(next)
                setMenu(null)
                flash('以后用 ' + cand.label + ' 打开')
                openItem({ id: item.id, title: item.title, target: item.target }, index || 0)
              })
              .catch(function (e) { flash(e.message) })
          },
        })
      }

      function useSystemDefault(item) {
        req('item', { method: 'POST', body: { id: item.id, openers: [], openerIndex: 0 } })
          .then(function (next) { applyState(next); setMenu(null); flash('改回系统默认程序') })
          .catch(function (e) { flash(e.message) })
      }

      var confirmSt = useState(null) // {title, text, danger, okText, onOk}
      var confirmBox = confirmSt[0]
      var setConfirmBox = confirmSt[1]

      var expPickSt = useState(false)
      var exportPick = expPickSt[0]
      var setExportPick = expPickSt[1]
      var impFlowSt = useState(null) // {doc, plan, bookmarkSummary?}
      var importFlow = impFlowSt[0]
      var setImportFlow = impFlowSt[1]

      var dupOpenSt = useState(false)
      var dupOpen = dupOpenSt[0]
      var setDupOpen = dupOpenSt[1]

      var viewerSt = useState(null)
      var viewer = viewerSt[0]
      var setViewer = viewerSt[1]

      var settingsOpenSt = useState(false)
      var settingsOpen = settingsOpenSt[0]
      var setSettingsOpen = settingsOpenSt[1]

      var scrollRef = useRef({ main: null, tree: null })
      var scrollTimer = useRef(0)
      var pendingScroll = useRef({ main: 0, tree: 0 })
      var scrollRestored = useRef(false)
      var panelRestored = useRef(false)
      var panelSaved = useRef('')

      var panelRestorePending = useRef(false)

      function saveScrollSoon() {
        if (scrollTimer.current) clearTimeout(scrollTimer.current)
        scrollTimer.current = setTimeout(function () {
          var main = pendingScroll.current.main
          var tree = pendingScroll.current.tree
          req('settings', { method: 'POST', body: { scroll: { main: main, tree: tree } } }).catch(function () {})
        }, 250)
      }

      function noteScroll() {
        var m = scrollRef.current.main
        var t = scrollRef.current.tree
        if (m && typeof m.scrollTop === 'number') pendingScroll.current.main = m.scrollTop
        if (t && typeof t.scrollTop === 'number') pendingScroll.current.tree = t.scrollTop
        saveScrollSoon()
      }

      useEffect(function () {
        if (!s || scrollRestored.current) return
        scrollRestored.current = true
        var want = (s.settings && s.settings.scroll) || {}
        var mainEl = scrollRef.current.main
        var treeEl = scrollRef.current.tree
        if (mainEl && want.main) mainEl.scrollTop = want.main
        if (treeEl && want.tree) treeEl.scrollTop = want.tree
      }, [s])

      useEffect(function () {
        if (!s || panelRestored.current) return
        panelRestored.current = true
        var op = s.settings && s.settings.openPanel
        if (!op) return
        if (op.kind === 'item' || op.kind === 'view') {
          var it = null
          for (var i = 0; i < s.items.length; i += 1) if (s.items[i].id === op.itemId) it = s.items[i]
          if (!it) return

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

          panelRestorePending.current = false
          return
        }

        if (panelRestorePending.current) return
        panelSaved.current = want
        req('settings', { method: 'POST', body: { openPanel: op } }).catch(function () {})
      }, [viewer, editor, nodeEd])

      var selModeSt = useState(false)
      var selMode = selModeSt[0]
      var setSelMode = selModeSt[1]
      var selIdsSt = useState({})
      var selIds = selIdsSt[0]
      var setSelIds = selIdsSt[1]

      var selAnchorSt = useState(null)
      var selAnchor = selAnchorSt[0]
      var setSelAnchor = selAnchorSt[1]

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
          title: '删除勾选的 ' + ids.length + ' 条资源？',
          text: '一共 ' + ids.length + ' 条会从资源库里移除。只是删掉这些记录，磁盘上的文件、网页本身都不受影响。',
          okText: '删除这 ' + ids.length + ' 条',
          onOk: function () {
            req('item/batch', { method: 'POST', body: { ids: ids } })
              .then(function (next) {
                applyState(next)
                var n = Number.isFinite(next && next.deleted) ? next.deleted : ids.length
                var miss = (next && next.missing && next.missing.length) || 0
                exitSelMode()

                flash('已删除 ' + n + ' 条' + (miss ? '（另有 ' + miss + ' 条本来就不在了）' : ''))
              })
              .catch(function (e) { flash(e.message) })
          },
        })
      }

      function setSort(v) {
        req('settings', { method: 'POST', body: { sort: v } })
          .then(function (j) { applyState(j); flash(v === 'recent' ? '已按最近打开排' : '已按手动顺序排') })
          .catch(function () {})
      }

      function setClipMode(v, done) {
        req('settings', { method: 'POST', body: { clipMode: v } })
          .then(function (j) {
            applyState(j)

            var got = j && j.settings ? j.settings.clipMode : undefined
            var ok = got === v
            if (ok) {
              flash(v === 'rich' ? '复制：文字 + 富文本'
                : v === 'both' ? '复制：文字 + 整段长图'
                  : '复制：只给整段长图')
            } else {
              flash('宿主还没认这个设置：你自己完全退出 DSH（关窗口不算）再打开就好了')
            }
            if (done) done(ok)
          })
          .catch(function (e) {
            flash('没能保存：' + e.message)
            if (done) done(false)
          })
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

            var zone = kind === 'item' ? 'into' : zoneOf(e)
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

            var zone = zoneOf(e)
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

            if (exportPick) { setExportPick(false); e.stopPropagation?.(); return }
            if (importFlow) { setImportFlow(null); e.stopPropagation?.(); return }
            if (menu) { setMenu(null); e.stopPropagation?.(); return }
            if (nodeEd) { setNodeEd(null); return }
            if (editor) { setEditor(null); return }

            if (selMode) { exitSelMode(); e.stopPropagation?.(); return }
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
      }, [menu, editor, nodeEd, confirmBox, exportPick, importFlow])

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
        if (item.type === 'text') {

          kidsOut.push(menuBtn('👁 查看全文', function () { setViewer(item); setMenu(null) }))
          kidsOut.push(menuBtn('⧉ 复制全文', function () { copyRich(item, '已复制全文'); setMenu(null) }))

          if (richHasImage(String(item.target || ''))) {
            kidsOut.push(menuBtn('🖼 只复制图片', function () { copyImageOnly(item); setMenu(null) }))

            kidsOut.push(menuBtn('📋 复制成整段图（钉钉用）', function () { copyAsShot(item); setMenu(null) }))
          }
        } else {
          kidsOut.push(menuBtn('↗ 打开', function () { openItem(item, item.openerIndex); setMenu(null) }))
        }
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
        if (item.type !== 'text') {

          kidsOut.push(menuBtn('⧉ 复制路径', function () { copyText(item.target, '已复制'); setMenu(null) }))
        }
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
            { className: 'rnv-tree', ref: function (el) { scrollRef.current.tree = el }, onScroll: function () { noteScroll() } },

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
            h(DataMenu, {
              onExport: exportAll,
              onExportPick: openExportPick,
              onImport: openImport,
              onBookmarks: openBookmarks,
              onDuplicates: function () { setDupOpen(true) },
              onReplace: replaceAll,
            }),
            h('button', { className: 'rnv-btn', 'data-primary': '1', onClick: function () { setEditor({ nodeId: selNode === '*' || selNode === null ? null : selNode }) } }, '＋ 添加'),

            h('button', {
              className: 'rnv-btn',
              title: '设置（复制到钉钉 / 微信时放什么）',
              'aria-label': '设置',
              onClick: function () { setSettingsOpen(true) },
            }, '⚙'),

            h('button', {
              className: 'rnv-btn',
              'data-on': selMode ? '1' : '0',
              title: selMode ? '退出多选（Esc 也能退）' : '多选：勾几条一起删',
              onClick: function () { if (selMode) exitSelMode(); else setSelMode(true) },
            }, selMode ? '✓ 多选中' : '☑ 多选'),
          ),

          selMode
            ? h(
                'div',
                { className: 'rnv-selbar' },
                h('span', { className: 'rnv-selcount' }, '已勾选 ' + selIdList().length + ' 条'),
                h('button', { className: 'rnv-btn', onClick: toggleSelAll }, '全选当前 ' + visible.length + ' 条'),
                h('button', { className: 'rnv-btn', onClick: function () { setSelIds({}); setSelAnchor(null) } }, '全不选'),
                h('button', {
                  className: 'rnv-btn', 'data-danger': '1', 'data-primary': selIdList().length ? '1' : '0',
                  disabled: !selIdList().length,
                  onClick: removeSelected,
                }, selIdList().length ? '🗑 删除勾选的 ' + selIdList().length + ' 条' : '🗑 删除勾选的'),
                h('span', { className: 'rnv-selhint' }, '点一下勾一条 · 按住 Shift 点可连选一段 · Esc 退出'),
              )
            : null,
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
            {
              className: 'rnv-body',
              ref: function (el) { scrollRef.current.main = el },
              onScroll: function () { noteScroll() },
            },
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
                        missing ? h('span', { className: 'rnv-badge' }, '找不到') : null,
                      ),

                      item.type === 'text'
                        ? h(RichText, { text: item.target, compact: true })
                        : h('div', { className: 'rnv-card-target' }, item.target),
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
                        'data-sel': selMode && selIds[item.id] ? '1' : '0',
                        'data-selmode': selMode ? '1' : '0',
                        title: item.target,
                        onClick: function (it) { return function (e) { clickItem(it, e && e.shiftKey) } }(item),
                        onContextMenu: function (it) { return function (e) { e.preventDefault(); e.stopPropagation(); openItemMenu(it, e.clientX, e.clientY) } }(item),
                      }, canDragItems ? dragProps('item', item.id, groupKeyOfIt(item), sibIdsOf(groupKeyOfIt(item))) : {}),
                      h('span', null, (item.icon || glyphOf(item.type))),
                      h('span', { style: { fontWeight: 600, maxWidth: '34%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.title),

                      item.type === 'text'
                        ? h('span', { className: 'rnv-row-target rnv-row-text' }, String(item.target || '').replace(/\s+/g, ' ').slice(0, 120))
                        : h('span', { className: 'rnv-row-target' }, item.target),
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

              key: editor.item ? 'item:' + editor.item.id : 'new:' + (editor.nodeId == null ? '' : String(editor.nodeId)),
              item: editor.item,
              nodeId: editor.nodeId,
              state: s,
              onCancel: function () { setEditor(null) },
              onSaved: function (next) { applyState(next); setEditor(null); flash('已保存') },

              onAskOpener: askConfirm,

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
              onCancel: function () { setImportFlow(null) },
              onApply: applyImportFlow,
            })
          : null,
        dupOpen
          ? h(DuplicatesDialog, {
              state: s,
              onCancel: function () { setDupOpen(false) },
              onApplied: function (next) { applyState(next); flash('已删掉 ' + (next.deleted || 0) + ' 条重复') },
            })
          : null,
        viewer
          ? h(RichTextViewer, {
              item: viewer,
              onCancel: function () { setViewer(null) },
              onCopy: function (it) { copyRich(it, '已复制全文') },
              onEdit: function (it) { setViewer(null); setEditor({ item: it, nodeId: it.nodeId }) },
            })
          : null,
        settingsOpen
          ? h(SettingsDialog, {
              state: s,
              onCancel: function () { setSettingsOpen(false) },
              onSave: setClipMode,
            })
          : null,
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
