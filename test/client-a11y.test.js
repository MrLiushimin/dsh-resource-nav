// 客户端 §4.2 的几条硬约定（STANDARD §4.2.4 / §4.2.5）。
//
// 判据全部站在**真源码**上（dist/client.src.js）和**真产物**上
// （dist/client.js），不另行抄一份实现 —— 抄一份的测试会跟着抄错。
//
// 用 node:test 而不是自己 process.exit：
// scripts/test.mjs 是**单进程依次 import 每个 *.test.js**，任何一个文件
// 自己 exit 都会把后面的整套掐掉（本轮踩过一次：只跑了 28 行就"全绿"）。
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(here, '..')

const SRC = fs.readFileSync(path.join(ROOT, 'dist', 'client.src.js'), 'utf8')
const BUILT = fs.readFileSync(path.join(ROOT, 'dist', 'client.js'), 'utf8')

// 剥注释必须走状态机，不能正则在整段源码上抠 —— 这个仓库里注释写过
// 一模一样的代码片段，用正则会「把注释里的正确实现当成真实现」。
function stripComments(src) {
  let out = ''
  let i = 0
  let mode = 0 // 0 code / 1 line / 2 block / 3 sq / 4 dq / 5 tpl
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]
    if (mode === 0) {
      if (c === '/' && n === '/') { mode = 1; i += 2; continue }
      if (c === '/' && n === '*') { mode = 2; i += 2; continue }
      if (c === "'") { mode = 3; out += c; i += 1; continue }
      if (c === '"') { mode = 4; out += c; i += 1; continue }
      if (c === '`') { mode = 5; out += c; i += 1; continue }
      out += c
      i += 1
      continue
    }
    if (mode === 1) {
      if (c === '\n') { mode = 0; out += c }
      i += 1
      continue
    }
    if (mode === 2) {
      if (c === '*' && n === '/') { mode = 0; i += 2; continue }
      i += 1
      continue
    }
    out += c
    if (c === '\\') { out += src[i + 1] || ''; i += 2; continue }
    if (mode === 3 && c === "'") mode = 0
    else if (mode === 4 && c === '"') mode = 0
    else if (mode === 5 && c === '`') mode = 0
    i += 1
  }
  return out
}

// 按花括号配平取一个函数的完整函数体。
// 不能只找第一个 `}` —— 参数表里可能有对象解构（workbench-hub 的
// detail-config-test 上踩过一次，函数体被切成 213 字节）。
function fnBody(src, decl) {
  const at = src.indexOf(decl)
  if (at < 0) return ''
  let i = at
  let paren = 0
  let seenParen = false
  for (; i < src.length; i += 1) {
    const c = src[i]
    if (c === '(') { paren += 1; seenParen = true } else if (c === ')') {
      paren -= 1
      if (seenParen && paren === 0) { i += 1; break }
    }
  }
  let depth = 0
  let seen = false
  for (; i < src.length; i += 1) {
    const c = src[i]
    if (c === '{') { depth += 1; seen = true } else if (c === '}') {
      depth -= 1
      if (seen && depth === 0) return src.slice(at, i + 1)
    }
  }
  return ''
}

const BARE = stripComments(SRC)

test('§4.2.4 请求都带 no-store', () => {
  // 必须**函数级**判定。只看「全文里有没有 cache:'no-store'」的话，
  // rawFetch 那一行会让 req() 漏掉的破坏照样通过（实测踩过一次）。
  const reqBody = fnBody(BARE, 'function req(path, opt)')
  assert.ok(reqBody.length > 0, '找得到 req() 的函数体')
  assert.match(reqBody, /cache[\s\S]{0,40}?'no-store'/, 'req() 自己的函数体里带 no-store')

  const rawBody = fnBody(BARE, 'function rawFetch(path)')
  assert.ok(rawBody.length > 0, '找得到 rawFetch() 的函数体')
  assert.match(rawBody, /cache[\s\S]{0,40}?'no-store'/, 'rawFetch() 也带 no-store')

  // 第三处是后来加的 rawPost()：拿原始 response 但不解析 JSON（导出 HTML 用）。
  // 它跟 rawFetch 一样绕过了 req()，所以必须单独钉住 —— 否则「又多了一条没带
  // no-store、也没带语言的请求」这种破坏，全量断言反而会回来。
  const postBody = fnBody(BARE, 'function rawPost(path, body)')
  assert.ok(postBody.length > 0, '找得到 rawPost() 的函数体')
  assert.match(postBody, /cache[\s\S]{0,40}?'no-store'/, 'rawPost() 也带 no-store')
  assert.match(postBody, /withLang\(API/, 'rawPost() 也要带语言')

  // 反向：剥掉注释后，只剩这三处 fetch(API。第四处就是没人管的那条路
  // （既没带 no-store，也没带语言）。
  const bare = (BARE.match(/fetch\((?:withLang\()?API/g) || []).length
  assert.equal(bare, 3, '剥注释后只剩下 req() / rawFetch() / rawPost() 三处裸 fetch')

  // 产物里也要有 —— 只有源码改了、没重建，线上还是老行为。
  assert.ok(BUILT.includes('no-store'), 'dist/client.js 里也带着 no-store')
})

test('§4.2.5 对话框是真模态，声明要对得上', () => {
  assert.match(BARE, /role:\s*'dialog'/, '对话框声明 role=dialog')
  assert.match(BARE, /aria-modal/, '对话框声明 aria-modal')
  assert.match(BARE, /aria-label/, '对话框有 aria-label')

  // 焦点进出：打开搬进去、关闭还回来。
  assert.match(BARE, /prevRef\.current = document\.activeElement/, '打开时记下原来的焦点')
  assert.match(BARE, /back\.isConnected/, '关掉时只还给还挂着的元素')
  assert.match(BARE, /querySelector\('input, textarea, select, button, \[tabindex\]'\)/, '打开时把焦点搬进对话框')

  const escCount = (BARE.match(/Escape/g) || []).length
  assert.ok(escCount >= 2, 'Esc 有两条路（Dialog 自己 + 主界面总闸），实际 ' + escCount)
})

test('Esc 的关闭顺序与层级一致', () => {
  // 两个数据搬迁对话框压在菜单之上，所以必须先关它们。
  // 顺序反了会出现「按 Esc 关掉了下面的菜单、对话框还在」。
  const iConfirm = BARE.indexOf('if (confirmBox) { setConfirmBox(null)')
  const iExport = BARE.indexOf('if (exportPick) { setExportPick(false)')
  const iImport = BARE.indexOf('if (importFlow) { setImportFlow(null)')
  const iMenu = BARE.indexOf('if (menu) { setMenu(null)')
  assert.ok(iConfirm > 0 && iExport > iConfirm, '确认框最先关，然后是导出对话框')
  assert.ok(iImport > iExport, '导入向导紧接其后')
  assert.ok(iMenu > iImport, '菜单排在两个对话框之后')

  // hook 依赖必须跟着加，否则 exportPick 变了 effect 不重挂，
  // 新加的 Esc 分支永远读到旧闭包里的 null。
  assert.match(
    BARE,
    /\[menu, editor, nodeEd, confirmBox, exportPick, importFlow\]/,
    'effect 依赖里含 exportPick / importFlow（否则读到旧闭包）',
  )
})

// §3.6.2 的边界：**只有编辑/新增对话框里选打开程序才要确认**。
//
// 用户原话（m28759）：「不是每次选了程序都要提示设置为默认程序,只有编辑/
// 新增的时候可以选默认程序,我选择程序只是这一次需要用这个程序打开」。
//
// 所以这条判据是两条分支，缺一不可：
//   · 编辑器里点选（pickApp / browseOpener / 候选 chip）→ 必须过 confirmOpener；
//   · 右键菜单里点选（openOnce）→ **不许**弹确认，也**不许**改 openerIndex。
// 只钉前面一半的话，用户抱怨的那个「每次都问」会随着重构再回来；
// 只钉后面一半的话，编辑器里就变成「不明不白地改掉默认程序」—— 两种都算错。
test('§3.6.2 编辑器里选打开程序要确认，右键菜单里只影响这一次', () => {
  // ① 右键菜单那条路：不弹确认、不动 openerIndex。
  const onceBody = fnBody(BARE, 'function openOnce(item, cand)')
  assert.ok(onceBody.length > 0, '找得到 openOnce() 的函数体')
  assert.doesNotMatch(onceBody, /askConfirm\(/, '★ 右键选程序不许弹「设为默认」确认框')
  assert.doesNotMatch(onceBody, /confirmOpener\(/, '★ 右键选程序不走编辑器的确认路径')
  // openerIndex 只能「原样带回去」，不能写成一个小常量。
  assert.match(
    onceBody,
    /openerIndex: Number\.isInteger\(item\.openerIndex\)/,
    '★ openOnce 把 openerIndex 原样带回（写成 0 就等于偷偷换了默认程序）',
  )
  assert.match(onceBody, /openItem\(/, '选完还是要打开它')

  // 旧的「落库成默认」那条路必须彻底不存在 —— 留着就是「换个人点又来一遍」。
  assert.ok(!BARE.includes('function saveAsOpener('), '★ saveAsOpener 已移除（右键不再落库）')

  // ② 编辑器那条路：确认仍然在，且文案改成「设为默认」而不是「以后都用」。
  const confirmBody = fnBody(BARE, 'function confirmOpener(cand, next)')
  assert.ok(confirmBody.length > 0, '找得到 confirmOpener() 的函数体')
  assert.match(confirmBody, /props\.onAskOpener/, '编辑器那条路把确认交给 Panel 弹')
  assert.match(confirmBody, /设为默认/, '文案说的是「设为默认」，不是「就用它」')
  assert.match(confirmBody, /if \(next\) next\(\)/, '确认后才执行下一步')

  const browseBody = fnBody(BARE, 'function browseOpener()')
  assert.ok(browseBody.length > 0, '找得到 browseOpener() 的函数体')
  const iCall = browseBody.indexOf('confirmOpener(')
  const iSet = browseBody.indexOf('setOpener(cand)')
  assert.ok(iCall > 0 && iSet > iCall, 'setOpener 在 confirmOpener 的回调里，不是先设上再问')

  // 反向：编辑器里不许有「直接 setOpener 就完事」的另一条路。
  // （chip 上「取消指定」是 setOpener(null)，把权限收回来不需要确认，所以排除。）
  const reSet = /setOpener\((?!null)/g
  let hit = null
  let count = 0
  while ((hit = reSet.exec(BARE))) {
    count += 1
    const back = BARE.slice(Math.max(0, hit.index - 400), hit.index)
    assert.ok(
      back.includes('confirmOpener('),
      '★ 第 ' + count + ' 处 setOpener 必须在 confirmOpener 的回调里（不是先设上再问）',
    )
  }
  assert.ok(count >= 2, '两条入口都要覆盖（编辑器挑程序 / 编辑器候选），实际 ' + count + ' 处')

  // ③ 「恢复默认打开程序」必须还在（用户明说过「这个还是要啊」）。
  assert.ok(BARE.includes('function useSystemDefault(item)'), '★ 恢复默认程序的能力不能被顺手删掉')
  assert.match(
    fnBody(BARE, 'function useSystemDefault(item)'),
    /openers: \[\], openerIndex: 0/,
    '★ 恢复默认 = 清空 openers 并把索引归零',
  )
})

test('判据灵敏度自证', () => {
  // 拿一段「看起来有、其实不对」的源码喂给同样的判据，必须不命中。
  const fake = 'function req(p){ return fetch(API + p) }'
  assert.doesNotMatch(fake, /cache[\s\S]{0,40}?'no-store'/, '★ 不带 no-store 的写法判不出来')

  const fakeCache = "function req(p){ return fetch(API + p, { cache: 'no-store' }) }"
  assert.match(fakeCache, /cache[\s\S]{0,40}?'no-store'/, '★ 带 no-store 的写法判得出来')

  // 注释里的 aria-modal 不该被当成实现。
  const withComment = stripComments("// 我们故意不写 aria-modal\nfunction Dialog(){ return h('div') }")
  assert.doesNotMatch(withComment, /aria-modal/, '★ 注释里的 aria-modal 会被剥掉')

  const withString = stripComments("var s = 'aria-modal'")
  assert.match(withString, /aria-modal/, '★ 但字符串里的 aria-modal 会保留（它是代码不是注释）')

  // §3.6.2 的判据也得证明会红：给一段「先设上再问」的实现，判据必须抓到。
  const before = 'function browseOpener(){ setOpener(cand); confirmOpener(cand, function(){}) }'
  const hitBefore = before.indexOf('setOpener(cand)')
  const backBefore = before.slice(Math.max(0, hitBefore - 400), hitBefore)
  assert.ok(!backBefore.includes('confirmOpener('), '★ 先 setOpener 再问的写法抓得住')

  const inside = 'function browseOpener(){ confirmOpener(cand, function(){ setOpener(cand) }) }'
  const hitInside = inside.indexOf('setOpener(cand)')
  const backInside = inside.slice(Math.max(0, hitInside - 400), hitInside)
  assert.ok(backInside.includes('confirmOpener('), '★ 写在回调里的写法判得对')
})
