/**
 * 前端 bundle 的真实渲染测试 —— 不开浏览器。
 *
 * 组合方式：假 fetch 直接把请求转给**真的 host handler**（进程内），
 * 所以这里跑的是完整链路：
 *   点「＋ 添加」→ 填表 → 保存 → 前端 POST → host 落盘 → 返回新 state → 前端重渲
 *
 * 这一层能抓到的典型 bug：
 *   - 组件里用了未定义变量（渲染直接抛）
 *   - slot 注册用错字段（main 要 key，list 要 id）→ 面板不可见
 *   - 请求路径不是相对路径 → 集合里 404
 *   - 条件调用 hook → 渲染时 hook 数量变化
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { mountPlugin } from './helpers/fake-ctx.js'
import { loadClient, makeFetch, MR, pickMain, pickSidebar } from './helpers/client-harness.js'
import { PRESET_GROUPS } from '../src/core/presets.js'

/**
 * 起一套完整环境：真 host + 真 client，假 fetch 把两边接起来
 *
 * hideClipMode：把回包里的 settings.clipMode 剥掉，模拟**还没认这个字段的旧宿主**
 * （用户改完 host 但还没完全退出 DSH 时就是这个状态）。客户端在这种情况下的
 * 缺省档必须和 emptyState 一致 —— 否则「宿主不认字段」会让复制行为悄悄退化成另一档。
 *
 * empty：把新库自带的默认分组删掉。理由和 host.routes.test.js 里的 fresh()
 * 一样 —— 用例想验的是「我摆出来的这几种东西长什么样」，那些原样躺在
 * 底下就只是噪音（`nodes[0]` 是项目不是开发、`includes('常用')` 同时命中
 * 「常用网站」）。要验默认分组本身就别传它。
 */
async function boot(opt) {
  const hideClipMode = !!(opt && opt.hideClipMode)
  const empty = !!(opt && opt.empty)
  // 宿主语言。不传就是中文。验「跟随 DSH」那一档时摆成 en。
  const lang = (opt && opt.lang) || 'zh'
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rnav-ui-'))
  const host = await mountPlugin({ dshHome: home })
  if (empty) {
    // 取真表，别手抄：这份清单漏过一次分组，之后加「命令」分组又漏了，
    // 表现为「清空了却还剩一个分组」，跟这条用例想验的东西毫无关系。
    for (const g of PRESET_GROUPS) {
      await host.call('node', { method: 'POST', body: { id: 'nd_preset_' + g.key, delete: true } })
    }
  }

  // 客户端请求的是 'resource-nav/xxx'，host handler 收到的是去掉前缀后的 'xxx'
  const staleRoutes = (opt && opt.staleRoutes) || null
  // 直接把某几条路由的响应钉死。用于「真跑 host 会去扫本机浏览器目录」这类
  // 有副作用 / 慢的接口 —— 用例要验的是面板怎么显示，不是那台机器上装了什么。
  const canned = (opt && opt.canned) || null
  const fetchStub = makeFetch(async ({ url, method, body }) => {
    const sub = String(url).replace(/^resource-nav\/?/, '')
    if (canned && Object.prototype.hasOwnProperty.call(canned, sub)) return canned[sub]
    // 模拟「跑在 DSH 里的 host 还是旧版、没有这条路由」：真实的 404 长这样。
    if (staleRoutes && staleRoutes.indexOf(sub) >= 0) {
      return { status: 404, body: { error: '没有这个接口：' + sub, hint: '前缀是 /resource-nav' } }
    }
    const r = await host.call(sub, { method, body })
    if (hideClipMode && r.json && r.json.settings) {
      const json = { ...r.json, settings: { ...r.json.settings } }
      delete json.settings.clipMode
      return { status: r.status, body: json }
    }
    return { status: r.status, body: r.json }
  })

  const client = loadClient({ fetch: fetchStub, locale: { active: lang, locales: [{ id: 'zh' }, { id: 'en' }] } })
  const Panel = pickMain(client.captured, 'resource-nav')
  // fakeDocument 要一起带出去：键盘测试得靠它触发 document 级 keydown，
  // 以及喂 `.rnv-menu button` 的假节点给上下键导航用。
  client.fakeDocument.__resetQuery()
  return { home, host, client, fetchStub, Panel, doc: client.fakeDocument }
}

function render(Panel) {
  const view = MR.mount(MR.createElement(Panel, null))
  return view
}

// 首帧的 state 请求是异步的（fetch 返回 Promise），等它落定
async function settle() {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r))
}

test('bundle 能被 DSH 的加载方式加载，且注册了两个 slot', async () => {
  const { client } = await boot()
  assert.equal(client.captured.loads.length, 1)
  assert.equal(client.captured.loads[0].id, 'dsh-resource-nav')

  const mains = client.captured.registers.filter((r) => r.spec.name === 'main')
  assert.equal(mains.length, 1)
  assert.equal(mains[0].spec.key, 'resource-nav', 'main slot 必须用 key')

  const sides = client.captured.registers.filter((r) => r.spec.name === 'sidebar.panellist')
  assert.equal(sides.length, 1)
  assert.equal(sides[0].spec.id, 'resource-nav', 'list slot 必须用 id')
  assert.ok(Number.isFinite(sides[0].spec.order))
  assert.equal(typeof sides[0].spec.label, 'function', 'label 用 thunk，多语言切换才会跟着变')
  assert.equal(sides[0].spec.label(), '资源导航')
})

test('bundle 里所有请求都是相对路径（集合代理依赖这个）', async () => {
  const { client } = await boot()
  const abs = client.source.match(/fetch\(\s*['"]\/(?!\/)/g)
  assert.equal(abs, null, '不能有 fetch(\'/…\') 这种绝对路径')
  assert.ok(client.source.includes("'resource-nav/'"), '必须保留前缀字面量供集合探测')
})

test('面板首次渲染就拿到服务端 state，并渲染出统计行', async () => {
  const { Panel, fetchStub } = await boot({ empty: true })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  assert.ok(fetchStub.calls.some((c) => c.url === 'resource-nav/state'), '首帧要拉 state')
  const text = MR.textOf(view.tree)
  assert.match(text, /0 个分组/)
  assert.match(text, /资源库还是空的/)
  view.unmount()
})

test('空库时左栏有「全部资源」「未分组」两个伪节点', async () => {
  const { Panel } = await boot()
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  const text = MR.textOf(view.tree)
  assert.ok(text.includes('全部资源'))
  assert.ok(text.includes('未分组'))
  view.unmount()
})

test('点「未分组」要真的看得见那些没归组的条目（左栏有计数就得能点进去）', async () => {
  // 用户报的原话：「未分组里面有条数，但是好像点到未分组看不到明细」。
  //
  // 真 bug：筛选时写了 scope = [null]，而下面按 scope[owner] 查表 ——
  // 数组的 [null] 是 arr['null']，永远 undefined，所以每条都被判成「不在范围内」。
  // 左栏数字是对的（另算的一条路），点进去却空白。
  const { Panel, host } = await boot()
  const g = await host.call('node', { method: 'POST', body: { name: '某个组' } })
  const nodeId = g.json.nodes[0].id
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://loose.com', title: '没归组的' } })
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://in.com', title: '组里的', nodeId } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const cardTitles = () =>
    MR.findAll(view.tree, (n) => {
      const c = n.props && n.props.className
      return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-card') >= 0
    }).map((n) => MR.textOf(n))

  assert.equal(cardTitles().length, 2, '「全部资源」下两条都看得见')

  // 点左栏「未分组」
  const looseRow = MR.findAll(view.tree, (n) => {
    const c = n.props && n.props.className
    return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-node') >= 0 && MR.textOf(n).includes('未分组')
  })[0]
  assert.ok(looseRow, '左栏要有「未分组」这一行')
  MR.fire(looseRow, 'click')
  await settle()
  view.rerender()
  await settle()

  const after = cardTitles()
  assert.equal(after.length, 1, '未分组里应该只有那条没归组的')
  assert.ok(after[0].includes('没归组的'), '而且要是对的那条，不是空列表')
  view.unmount()
})

test('点「＋ 添加」弹出编辑器，且表单字段齐全', async () => {
  const { Panel } = await boot()
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const addBtn = MR.byText(view.tree, '＋ 添加')[0]
  assert.ok(addBtn, '要有添加按钮')
  MR.fire(addBtn, 'click')
  await settle()
  view.rerender()
  await settle()

  const dialog = MR.byClass(view.tree, 'rnv-dialog')[0]
  assert.ok(dialog, '点了要弹对话框')
  const text = MR.textOf(dialog)
  assert.match(text, /新增资源/)
  assert.ok(MR.byTag(dialog, 'select').length >= 1, '有类型下拉')
  assert.ok(MR.byTag(dialog, 'input').length >= 1, '有输入框')
  view.unmount()
})

test('命令类型的输入框是多行 textarea，换行原样留住', async () => {
  const { Panel } = await boot()
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  MR.fire(MR.byText(view.tree, '＋ 添加')[0], 'click')
  await settle()
  view.rerender()
  await settle()

  let dialog = MR.byClass(view.tree, 'rnv-dialog')[0]
  assert.ok(dialog, '要先有对话框')
  // 类型下拉切到「命令」
  const typeSel = MR.byTag(dialog, 'select')[0]
  assert.ok(typeSel, '有类型下拉')
  MR.fire(typeSel, 'change', { value: 'cmd' })
  await settle()
  view.rerender()
  await settle()

  dialog = MR.byClass(view.tree, 'rnv-dialog')[0]
  assert.ok(dialog, '对话框还在')
  // 命令输入框必须是 textarea：单行 input 里敲不进换行，多行命令就没法写。
  // 用户原话（m41929）：「命令类型也要支持换行的多行命令之类哈」。
  const tas = MR.byTag(dialog, 'textarea').filter((n) => n.props && n.props.className === 'rnv-cmdtext')
  assert.equal(tas.length, 1, '命令类型要给一个 .rnv-cmdtext 多行输入框')
  assert.equal(tas[0].props.rows, 4, '默认给 4 行高度')
  // 输入多行内容，值要原样带 \n（不能被拆成富文本块或被吃掉）
  MR.fire(tas[0], 'change', { value: 'cd /d D:\\demo\nnpm run dev' })
  await settle()
  view.rerender()
  await settle()

  const again = MR.byClass(MR.byClass(view.tree, 'rnv-dialog')[0], 'rnv-cmdtext')[0]
  assert.ok(again, '输入框还在')
  assert.equal(again.props.value, 'cd /d D:\\demo\nnpm run dev', '两行命令要原样留住')

  view.unmount()
})

test('下排「挑应用」：点一下这条资源就变成那个应用，不用手抄 exe 路径', async () => {
  const { Panel, host } = await boot()
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  // 打桩：真去问本机注册表的话，换台机器测试就红了
  const realCall = host.call.bind(host)
  host.call = async (route, req) => {
    if (String(route).startsWith('opener-candidates')) {
      return { status: 200, json: { candidates: [{ label: 'VS Code', cmd: 'C:\\Program Files\\Code\\Code.exe' }] } }
    }
    return realCall(route, req)
  }

  MR.fire(MR.byText(view.tree, '＋ 添加')[0], 'click')
  await settle()
  view.rerender()
  await settle()

  // 不用先切类型：下排这个按钮的含义就是「这条资源本身是那个程序」，
  // 原先是什么类型都会被换成「应用」。
  const pickBtn = MR.findAll(view.tree, (n) => n.props && n.props['data-testid'] === 'btn-app-target')[0]
  assert.ok(pickBtn, '下排要有一个「挑应用」的入口')
  MR.fire(pickBtn, 'click')
  await settle()
  view.rerender()
  await settle()

  const dialog = MR.byClass(view.tree, 'rnv-dialog')[0]
  assert.ok(dialog, '对话框还在')
  const chips = MR.byClass(dialog, 'rnv-chip')
  assert.ok(chips.length >= 1, '要列出可选的应用')
  const vscode = chips.filter((c) => /VS Code/.test(MR.textOf(c)))[0]
  assert.ok(vscode, '列表里要有 VS Code 这一项')
  MR.fire(vscode, 'click')
  await settle()
  view.rerender()
  await settle()

  const dialog2 = MR.byClass(view.tree, 'rnv-dialog')[0]
  const target = MR.byTag(dialog2, 'input')[0]
  assert.match(String(target.props.value), /Code\.exe$/, '点一下就把 exe 路径填进目标框')
  const select = MR.byTag(dialog2, 'select')[0]
  assert.equal(select.props.value, 'app', '类型要顺手切成「应用」')

  view.unmount()
})

test('文件类型下「用已安装的应用打开」：只改打开程序，绝不把这条明细变成「应用」', async () => {
  // 用户原话：「目前只有应用类型的明细,才可以从已安装应用里选;我要所有可以选应用
  // 的地方,都要可以从已安装应用里选,或者挑打开程序」。
  //
  // 之前的 bug：这条路只服务应用类型，调用点顺手把 type 改成了 'app' ——
  // 想给一个 .md 指定 Typora，结果文件变成了「应用」，点开就执行那个 exe。
  const { Panel, host } = await boot()
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const realCall = host.call.bind(host)
  host.call = async (route, req) => {
    if (String(route).startsWith('opener-candidates')) {
      return { status: 200, json: { scope: 'apps', candidates: [{ label: 'Typora', cmd: 'D:\\Typora\\Typora.exe' }] } }
    }
    return realCall(route, req)
  }

  MR.fire(MR.byText(view.tree, '＋ 添加')[0], 'click')
  await settle()
  view.rerender()
  await settle()

  // 类型切到「文件」
  MR.fire(MR.byTag(view.tree, 'select')[0], 'change', { value: 'file' })
  await settle()
  view.rerender()
  await settle()

  const pickBtn = MR.findAll(view.tree, (n) => n.props && n.props['data-testid'] === 'btn-apps')[0]
  assert.ok(pickBtn, '文件类型的编辑器里也要有这条路')
  assert.match(MR.textOf(pickBtn), /用已安装的应用打开/, '文案要说清是「用它打开」，不是「它是什么」')
  MR.fire(pickBtn, 'click')
  await settle()
  view.rerender()
  await settle()

  const chip = MR.byClass(MR.byClass(view.tree, 'rnv-dialog')[0], 'rnv-chip').filter((c) => /Typora/.test(MR.textOf(c)))[0]
  assert.ok(chip, '要列出可选的应用')
  MR.fire(chip, 'click')
  await settle()
  view.rerender()
  await settle()

  // 这里会弹一个「以后都用 Typora 打开这类资源？」的确认框 —— 挑打开程序是
  // 落库级别的决定，不能点一下就算数（和右键菜单那条同一个后果）。
  const ok = MR.byText(view.tree, '设为默认')[0]
  assert.ok(ok, '挑完要问一句，不能点一下就记死')
  MR.fire(ok, 'click')
  await settle()
  view.rerender()
  await settle()

  const dialog = MR.byClass(view.tree, 'rnv-dialog')[0]
  const select = MR.byTag(dialog, 'select')[0]
  assert.equal(select.props.value, 'file', '类型必须还是文件 —— 挑了打开程序不等于把它变成应用')
  const targets = MR.byTag(dialog, 'input').map((n) => String(n.props.value))
  assert.ok(
    targets.every((v) => !/Typora\.exe$/.test(v)),
    'exe 路径不许填进「目标」框，那是这条资源自己的地址：' + targets.join(' | '),
  )
  assert.match(MR.textOf(dialog), /Typora/, '打开方式那一行要显示出来')

  view.unmount()
})

test('上排「指定程序目录打开」：只当打开方式，绝不改类型和目标', async () => {
  // 这个按钮和右键菜单那条是同一个后果（落库后每次打开都用它），
  // 但它在**上排** —— 上排三个按钮的语言全是「用谁打开这条」。
  // 之前它停在下排，和「挑文件/挑文件夹/挑应用」混在一起，读起来像
  // 「挑一个程序当这条资源」；用户原话：「上面下面都要,上面的用来打开这个
  // 资源的应用…下面是表示挑选了哪个程序,那这个程序就表示这个资源」。
  //
  // 钉住两点：①挑来的 exe 落到「打开方式」，②类型和目标一字不动。
  const { Panel, host } = await boot()
  const realCall = host.call.bind(host)
  host.call = async (route, req) => {
    if (route === 'pick') {
      return { status: 200, json: { status: 'picked', path: 'C:\\Tools\\mdsedge.exe', type: 'app' } }
    }
    return realCall(route, req)
  }

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  MR.fire(MR.byText(view.tree, '＋ 添加')[0], 'click')
  await settle()
  view.rerender()
  await settle()

  // 默认是「网址」类型，目标空着 —— 拿它当「绝不该被改成应用」的基准
  const before = MR.byClass(view.tree, 'rnv-dialog')[0]
  assert.equal(MR.byTag(before, 'select')[0].props.value, 'url', '一开始是网址')

  const btn = MR.findAll(view.tree, (n) => n.props && n.props['data-testid'] === 'btn-browse-opener')[0]
  assert.ok(btn, '上排有「指定程序目录打开」')
  assert.match(MR.textOf(btn), /指定程序目录打开/, '上排第 3 个的文案是「指定程序目录打开」')
  MR.fire(btn, 'click')
  await settle()
  await settle()
  view.rerender()
  await settle()

  // 这条路会先问一句（落库级别的决定），不会点一下就算数
  const ok = MR.byText(view.tree, '设为默认')[0]
  assert.ok(ok, '挑完要问一句')
  MR.fire(ok, 'click')
  await settle()
  view.rerender()
  await settle()

  const after = MR.byClass(view.tree, 'rnv-dialog')[0]
  assert.equal(MR.byTag(after, 'select')[0].props.value, 'url', '类型必须还是网址 —— 指定打开程序不等于把它变成应用')
  const targets = MR.byTag(after, 'input').map((n) => String(n.props.value))
  assert.ok(targets.every((v) => !/mdsedge\.exe$/.test(v)), 'exe 路径不许填进「目标」框：' + targets.join(' | '))
  assert.match(MR.textOf(after), /mdsedge/, '「将用 X 打开」那一行要显示出来')

  host.call = realCall
  view.unmount()
})

test('已安装应用清单的两排用法：上排说「用它打开」，下排说「这条资源变成它」', async () => {
  // 同一份清单，点下去的后果有两种。表头那句话是唯一的分辨线索 ——
  // 它要是不跟着入口走（永远是「用它打开这条」），下排挑应用的人
  // 会以为只是换了个打开方式，于是点完发现整条资源被换掉。
  const { Panel, host } = await boot()
  const realCall = host.call.bind(host)
  host.call = async (route, req) => {
    if (String(route).startsWith('opener-candidates')) {
      return { status: 200, json: { scope: 'apps', candidates: [{ label: 'Typora', cmd: 'D:\\Typora\\Typora.exe' }] } }
    }
    return realCall(route, req)
  }

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  MR.fire(MR.byText(view.tree, '＋ 添加')[0], 'click')
  await settle()
  view.rerender()
  await settle()

  // 上排入口
  MR.fire(MR.findAll(view.tree, (n) => n.props && n.props['data-testid'] === 'btn-apps')[0], 'click')
  await settle()
  view.rerender()
  await settle()
  let list = MR.findAll(view.tree, (n) => n.props && n.props['data-testid'] === 'applist')[0]
  assert.ok(list, '上排唤出了清单')
  assert.equal(list.props['data-mode'], 'opener', '上排的清单标成 opener')
  assert.match(MR.textOf(list), /用它打开这条/, '上排的表头说「用它打开」')

  // 下排入口
  MR.fire(MR.findAll(view.tree, (n) => n.props && n.props['data-testid'] === 'btn-app-target')[0], 'click')
  await settle()
  view.rerender()
  await settle()
  list = MR.findAll(view.tree, (n) => n.props && n.props['data-testid'] === 'applist')[0]
  assert.ok(list, '下排也唤出了清单')
  assert.equal(list.props['data-mode'], 'target', '下排的清单标成 target')
  assert.match(MR.textOf(list), /变成它/, '下排的表头说「这条资源变成它」')

  // 下排点一个：类型变应用、目标变 exe，且不弹确认（这里不是「用谁打开」）
  const chip = MR.findAll(list, (n) => n.type === 'button' && /Typora/.test(MR.textOf(n)))[0]
  MR.fire(chip, 'click')
  await settle()
  view.rerender()
  await settle()
  const dialog = MR.byClass(view.tree, 'rnv-dialog')[0]
  assert.equal(MR.byTag(dialog, 'select')[0].props.value, 'app', '下排挑应用：类型变「应用」')
  assert.ok(
    MR.byTag(dialog, 'input').some((n) => /Typora\.exe$/.test(String(n.props.value))),
    '下排挑应用：目标就是那个 exe',
  )

  host.call = realCall
  view.unmount()
})

test('完整交互：填表 → 保存 → 列表里出现该条目 → host 真的落盘', async () => {
  const { Panel, host, home } = await boot()
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  MR.fire(MR.byText(view.tree, '＋ 添加')[0], 'click')
  await settle()
  view.rerender()
  await settle()

  let dialog = MR.byClass(view.tree, 'rnv-dialog')[0]
  const inputs = MR.byTag(dialog, 'input')
  // 第一个 input 是「目标」（autoFocus）
  MR.typeInto(inputs[0], 'https://example.com/参考')
  await settle()
  view.rerender()
  await settle()

  dialog = MR.byClass(view.tree, 'rnv-dialog')[0]
  MR.fire(MR.byText(dialog, '保存')[0], 'click')
  await settle()
  view.rerender()
  await settle()

  // 对话框关掉，卡片出现
  assert.equal(MR.byClass(view.tree, 'rnv-dialog').length, 0, '保存后对话框要关掉')
  const cards = MR.byClass(view.tree, 'rnv-card')
  assert.equal(cards.length, 1, '看板里应有一条')
  assert.ok(MR.textOf(cards[0]).includes('https://example.com/参考'))

  // 磁盘上也真的有
  const onDisk = JSON.parse(fs.readFileSync(path.join(home, 'resource-nav', 'state.json'), 'utf8'))
  assert.equal(onDisk.items.length, 1)
  assert.equal(onDisk.items[0].target, 'https://example.com/参考')
  void host
  view.unmount()
})

test('新建分组后左栏出现该分组，点击切换筛选', async () => {
  const { Panel, host, home } = await boot()
  await host.call('node', { method: 'POST', body: { name: '项目' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const text = MR.textOf(view.tree)
  assert.ok(text.includes('项目'), '分组名要出现在左栏')
  assert.ok(fs.existsSync(path.join(home, 'resource-nav', 'state.json')))
  view.unmount()
})

test('搜索框输入后列表实时收敛', async () => {
  const { Panel, host } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://github.com', title: 'GitHub' } })
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://example.com', title: '示例' } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  assert.equal(MR.byClass(view.tree, 'rnv-card').length, 2)

  const search = MR.findAll(view.tree, (n) => n.type === 'input' && /搜索/.test(String(n.props.placeholder || '')))[0]
  assert.ok(search, '要有搜索框')
  MR.typeInto(search, 'github')
  await settle()
  view.rerender()
  await settle()

  const cards = MR.byClass(view.tree, 'rnv-card')
  assert.equal(cards.length, 1)
  assert.ok(MR.textOf(cards[0]).includes('GitHub'))
  view.unmount()
})

test('切换视图按钮在 看板/列表 之间来回切', async () => {
  const { Panel, host } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', title: 'A' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  assert.equal(MR.byClass(view.tree, 'rnv-board').length, 1)
  const toggle = MR.findAll(view.tree, (n) => n.type === 'button' && /列表|看板/.test(MR.textOf(n)))[0]
  assert.ok(toggle)
  MR.fire(toggle, 'click')
  await settle()
  view.rerender()
  await settle()

  assert.equal(MR.byClass(view.tree, 'rnv-list').length, 1, '切到列表视图')
  assert.equal(MR.byClass(view.tree, 'rnv-board').length, 0)
  view.unmount()
})

test('右键菜单分区：打开 / 用其它程序打开（子菜单）/ 置顶 / 编辑 / 复制 / 删除', async () => {
  const { Panel, host } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'file', target: 'D:\\a.pdf', title: '合同' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const card = MR.byClass(view.tree, 'rnv-card')[0]
  MR.fire(card, 'contextMenu', { clientX: 100, clientY: 120, preventDefault() {} })
  await settle()
  view.rerender()
  await settle()

  const menu = MR.byClass(view.tree, 'rnv-menu')[0]
  assert.ok(menu, '右键要弹菜单')
  const mt = MR.textOf(menu)
  assert.match(mt, /打开/)
  assert.match(mt, /用其它程序打开/)
  assert.match(mt, /编辑/)
  assert.match(mt, /删除/)
  // 候选列表不能一股脑铺在菜单里：默认收着，展开才出现
  const candBox = MR.byClass(menu, 'rnv-menu-cands')[0]
  assert.equal(candBox, undefined, '候选列表默认应收在子菜单里，不展开')
  // 菜单位置用的是视口坐标（fixed 定位在 CSS 里）；只要给了数字就对，
  // 这里只钉住「必须有 left/top」，防止哪天又退回不定位的相对流里。
  assert.equal(typeof menu.props.style.left, 'number', '菜单必须按点击位置定位')
  assert.equal(typeof menu.props.style.top, 'number')
  view.unmount()
})

test('置顶：菜单里点一下，卡片带上标记，但手动顺序里不改变位置', async () => {
  const { Panel, host } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://first.com', title: '第一' } })
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://second.com', title: '第二' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  // 第二张卡（order 更大）右键 → 置顶
  const cards = MR.byClass(view.tree, 'rnv-card')
  MR.fire(cards[1], 'contextMenu', { clientX: 50, clientY: 50, preventDefault() {} })
  await settle()
  view.rerender()
  await settle()

  const pinBtn = MR.byText(MR.byClass(view.tree, 'rnv-menu')[0], '📌 置顶')[0]
  assert.ok(pinBtn)
  MR.fire(pinBtn, 'click')
  await settle()
  view.rerender()
  await settle()
  await settle()
  view.rerender()
  await settle()

  const after = MR.byClass(view.tree, 'rnv-card')
  // 位置不变：手动顺序就是用户拖出来的顺序，置顶不该偷偷把卡片搬到最前。
  // 早期这里是无条件 pinned 优先，于是置顶那几条永远浮在最前 ——
  // 用户把它们往下拖，屏幕纹丝不动，反馈就是「顺序随机、拖了没用」。
  assert.equal(after[0].props['data-pinned'], '0', '置顶的没有跑到最前')
  assert.ok(MR.textOf(after[0]).includes('第一'), '第一张仍然是第一张')
  assert.equal(after[1].props['data-pinned'], '1', '置顶标记打在它自己身上')
  assert.ok(MR.textOf(after[1]).includes('第二'))
  view.unmount()
})

test('条目指向不存在的路径时显示「找不到」小标', async () => {
  const { Panel, host, home } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'folder', target: path.join(home, '根本没有这个目录') } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  view.rerender()
  await settle()

  const badges = MR.byClass(view.tree, 'rnv-badge')
  assert.equal(badges.length, 1)
  assert.equal(MR.textOf(badges[0]), '找不到')
  view.unmount()
})

test('指定了备用打开程序 → 卡片和列表行都标出「用 XX 打开」', async () => {
  const { Panel, host } = await boot()
  // 先建条目，再用接口把 openers 设上去。界面里这是右键菜单做的，这里直接
  // 调接口 —— 避免测试依赖本机注册表里真的装着某个程序（换台机器就红）。
  const made = await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', title: 'A' } })
  const id = made.json.createdId
  const openers = [{ label: 'Chrome', cmd: 'C:\\chrome.exe' }]
  await host.call('item', { method: 'POST', body: { id, openers, openerIndex: 0 } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  view.rerender()
  await settle()

  const marks = MR.byClass(view.tree, 'rnv-openwith')
  assert.equal(marks.length, 1, '看板卡片上要标出打开方式')
  assert.match(MR.textOf(marks[0]), /用 Chrome 打开/)

  // 切到列表视图，同一标记也要在 —— 看板和列表是两段独立的渲染代码，
  // 很容易只改一处（第一版就漏了列表视图）。
  const toggle = MR.findAll(view.tree, (n) => n.type === 'button' && /列表|看板/.test(MR.textOf(n)))[0]
  assert.ok(toggle, '找得到视图切换按钮')
  MR.fire(toggle, 'click')
  await settle()
  view.rerender()
  await settle()

  assert.equal(MR.byClass(view.tree, 'rnv-list').length, 1)
  const rowMarks = MR.byClass(view.tree, 'rnv-openwith')
  assert.equal(rowMarks.length, 1, '列表行上也要标出打开方式')
  assert.match(MR.textOf(rowMarks[0]), /用 Chrome 打开/)
  view.unmount()
})

test('拖拽卡片：松手后顺序变了，而且不会顺带把那条资源打开', async () => {
  const { Panel, host, fetchStub } = await boot()
  const a = (await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', title: 'AAA' } })).json.createdId
  const b = (await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://b.com', title: 'BBB' } })).json.createdId

  const view = render(Panel)
  await settle(); view.rerender(); await settle()

  const cards = () => MR.byClass(view.tree, 'rnv-card')
  assert.equal(cards().length, 2, '两张卡片')
  assert.match(MR.textOf(cards()[0]), /AAA/, '初始顺序 A 在前')

  // HTML5 拖放：dragstart 在源元素，dragover + drop 在目标元素。
  // 相邻换位的语义：往前拖（第一张拖到第二张上）会插到目标之后 → 顺序真的变了。
  // 这条最早写成「一律插到目标前面」，于是相邻拖拽是空操作，用户以为功能坏了。
  const dataTransfer = { effectAllowed: '', dropEffect: '', setData() {}, getData() {} }
  MR.fire(cards()[0], 'dragstart', { dataTransfer })
  await settle()
  MR.fire(cards()[1], 'dragover', { dataTransfer })
  await settle()
  MR.fire(cards()[1], 'drop', { dataTransfer })
  await settle()
  view.rerender()
  await settle()

  // 落盘后的新顺序：A 被拖到 B 之后，所以 B 前 A 后
  const state = await host.call('state')
  const order = state.json.items.slice().sort((x, y) => x.order - y.order).map((x) => x.id)
  assert.deepEqual(order, [b, a], '把第一张拖到第二张上，应当交换位置（往前拖 = 插到目标之后）')

  // 关键回归点：拖完松手浏览器会补一个 click，不能因此打开资源
  MR.fire(cards()[0], 'click')
  await settle()
  const opened = fetchStub.calls.filter((c) => /resource-nav\/open/.test(c.url || ''))
  assert.equal(opened.length, 0, '拖拽后的那次 click 不能触发 open 请求')
  view.unmount()
})

test('文本类型点一下就是复制：不发起 open 请求，也不弹查看器', async () => {
  const { Panel, host, fetchStub, doc } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'text', target: '一段常用文本', title: '话术' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const writes = []
  const realCreate = doc.createElement
  const before = fetchStub.calls.filter((c) => c.url === 'resource-nav/open').length
  globalThis.navigator.clipboard = { writeText: (t) => { writes.push(t); return Promise.resolve() } }
  try {
    MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'click')
    await settle()
    view.rerender()
    await settle()

    const after = fetchStub.calls.filter((c) => c.url === 'resource-nav/open').length
    assert.equal(after, before, '文本类型不该调用 open')
    // 回到原来那种：点一下就复制。中间有一版改成弹查看器让人再点一次复制，
    // 用户的原话是「太麻烦了」。
    assert.deepEqual(writes, ['一段常用文本'], '点一下就该把正文塞进剪贴板')
    assert.equal(MR.byClass(view.tree, 'rnv-dialog').length, 0, '不该弹查看器')

    // 看全文走右键菜单，不占左键
    MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'contextmenu', { clientX: 40, clientY: 40 })
    await settle()
    view.rerender()
    await settle()
    const look = MR.byText(view.tree, '👁 查看全文').filter((n) => n.type === 'button')[0]
    assert.ok(look, '右键菜单里要有「查看全文」')
    MR.fire(look, 'click')
    await settle()
    view.rerender()
    await settle()
    const dlg = MR.byClass(view.tree, 'rnv-dialog')[0]
    assert.ok(dlg, '点了查看全文才弹查看器')
    assert.match(MR.textOf(dlg), /一段常用文本/)
  } finally {
    globalThis.navigator.clipboard = { writeText: async () => {} }
    doc.createElement = realCreate
    view.unmount()
  }
})

test('复制文本：clipboard 不存在或被拒时只提示，不抛出未处理的 rejection', async () => {
  // 这条是为 DSH 宿主守的：installFailLoud() 对任何未捕获的 rejection 直接 exit(1)。
  // navigator.clipboard.writeText 是 Promise，裸调 + try/catch 接不到异步拒绝。
  const { Panel, host, fetchStub } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'text', target: '一段常用文本', title: '话术' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const opened = () => fetchStub.calls.filter((c) => c.url === 'resource-nav/open').length
  const before = opened()

  // ① writeText 返回一个被拒的 Promise —— 没人接就是 unhandledRejection
  const rejections = []
  const onRej = (e) => rejections.push(e)
  process.on('unhandledRejection', onRej)
  try {
    globalThis.navigator.clipboard = { writeText: () => Promise.reject(new Error('权限被策略挡住')) }
    // 点一下就复制（纯文字不带图，走 writeText 那条）
    MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 60))
    assert.deepEqual(rejections, [], '被拒的 writeText 必须被接住，不能漏成 unhandledRejection')
    const toast = MR.byClass(view.tree, 'rnv-toast')[0]
    assert.ok(toast, '要给出提示')
    assert.match(MR.textOf(toast), /复制失败/)

    // ② navigator.clipboard 整个不存在（非安全上下文）也不能炸
    globalThis.navigator.clipboard = undefined
    MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'click')
    await settle()
    assert.deepEqual(rejections, [], '没有 clipboard 也不能漏成未处理的 rejection')
    assert.match(MR.textOf(MR.byClass(view.tree, 'rnv-toast')[0]), /不支持自动复制|复制失败/)

    // ③ 整个过程都不该去 open
    assert.equal(opened(), before, '文本类型不该调用 open')
  } finally {
    process.removeListener('unhandledRejection', onRej)
    globalThis.navigator.clipboard = { writeText: async () => {} }
    view.unmount()
  }
})

test('正文里的图片：卡片上画成图，不是那行 ![..](asset:..) 字面量', async () => {
  const { Panel, host } = await boot()
  await host.call('item', {
    method: 'POST',
    body: { type: 'text', title: '带图的话术', target: '第一行\n![截图](asset:0123456789abcdef.png)\n第三行' },
  })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  // 图渲染成 <img src="resource-nav/asset/...">（相对前缀，集合里的改写器才认）
  const imgs = MR.byTag(view.tree, 'img')
  assert.equal(imgs.length, 1, '正文里那张图要真的画出来')
  assert.equal(imgs[0].props.src, 'resource-nav/asset/0123456789abcdef.png')
  // 但不能把原始语法也一起显示出来 —— 那正是用户抱怨的那一行
  const text = MR.textOf(view.tree)
  assert.equal(text.includes('](asset:'), false, '不能把 ![..](asset:..) 原样显示给用户')
  view.unmount()
})

test('复制带图的文本：给的是 text/html（真图），不是那行 asset: 语法', async () => {
  const { Panel, host } = await boot()
  // 这条守的是 rich 档的产物（html + plain，不带 png）。默认档已经是 both 了，
  // 所以要先把档位显式切到 rich，否则默认档会往里塞一格子长图，断言就没意义。
  await host.call('settings', { method: 'POST', body: { clipMode: 'rich' } })
  // 图得先真上传到库的 assets 目录，否则 GET asset/xxx 是 404，
  // copyRich 里那条 .catch(() => '') 会把图静默吞掉 —— 而测试照样「通过」。
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const up = await host.call('asset', { method: 'POST', body: { dataUrl: 'data:image/png;base64,' + png } })
  assert.equal(up.status, 200, '先把图存进库')
  const assetName = up.json.name
  assert.match(assetName, /^[a-f0-9]{16}\.png$/)
  await host.call('item', {
    method: 'POST',
    body: { type: 'text', title: '带图的话术', target: '第一行\n![截图](asset:' + assetName + ')' },
  })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const written = []
  class FakeClipboardItem {
    constructor(map) { this.map = map }
  }
  const hadItem = Object.prototype.hasOwnProperty.call(globalThis, 'ClipboardItem')
  const realItem = globalThis.ClipboardItem
  globalThis.ClipboardItem = FakeClipboardItem
  globalThis.navigator.clipboard = {
    writeText: async () => { throw new Error('带图时不该走 writeText') },
    write: async (arr) => { written.push(arr[0]) },
  }
  try {
    MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 60))
    assert.equal(written.length, 1, '带图要写一次富文本剪贴板')
    const map = written[0].map
    assert.ok(map['text/html'], '要带 text/html')
    assert.ok(map['text/plain'], '也要带 text/plain 兜底')
    const html = String(await map['text/html'].text())
    assert.match(html, /<img /, 'html 里要是真图片标签')
    // 图必须内联成 data URL：资源地址只在本宿主里有意义，粘到微信/飞书是破图
    assert.match(html, /src="data:image\/png;base64,/, '图片要内联成 data URL')
    assert.equal(html.includes('](asset:'), false, 'html 里不能有 asset: 语法')
    assert.equal(html.includes('asset:' + assetName), false, '不能把内部文件名漏给外面')
    const plain = String(await map['text/plain'].text())
    assert.match(plain, /第一行/, 'text/plain 兜底里也要有正文（不能给个空串）')
    assert.equal(plain.includes('](asset:'), false, '纯文字版也不能有语法残留')
    // 不带占位符：图已经有真字节在 image/png 那一格，plain 再留「[粘贴的图]」
    // 就会有人在纯文本路径上看到它（钉钉实测原样贴出来）。
    assert.equal(plain.includes('[粘贴的图]'), false, '纯文字版不能留图片占位符')
    assert.equal(plain.includes('[图片]'), false, '纯文字版不能留「[图片]」占位')
    // 上面两行只钉了两种固定文案，alt 是用户自己写的（这里就叫「截图」），
    // 所以还得按 alt 本身再钉一次 —— 否则把 plain 换回 stripRich 一样绿（实测漏过一次）。
    assert.equal(plain.includes('截图'), false, '纯文字版不能留 alt 括号（图已经是真字节了）')
    assert.equal(/\[[^\]]+\]/.test(plain), false, '纯文字版里不该出现任何方括号占位')
    // 整段包一个根 div：几个平级的 <div>/<img> 拼起来时，钉钉会挑第一个节点
    // 判成「这段没法当富文本」然后退回 text/plain（实测贴出来是 [粘贴的图] 那行）。
    assert.equal(html.charAt(0) === '<' && html.slice(0, 5), '<div>', 'html 要有一个唯一的根 div')
    assert.equal(html.lastIndexOf('</div>'), html.length - 6, '根 div 要包住全部内容')
    assert.match(html, /<div><img /, '图自己也要包一层 div，不能裸着当第一个孩子')

    // RTF 必须**不在**里面：实测 Chromium 直接拒（`Type text/rtf not supported
    // on write`），整次 write 会抛 NotAllowedError → 走 fallback，连 html 都写不进去。
    // 那是只有真机才看得见的坑，单测里钉死它别再回来。
    assert.equal(map['text/rtf'], undefined, '不能放 text/rtf（Chromium 会整次拒绝）')
    // **有正文时不能放 image/png** —— 这是这一轮的核心修正。
    // 剪贴板里同时有图片和文字，钉钉会弹「粘贴为图片 / 粘贴为文字」让人选，
    // 微信更直接：只贴图片、文字全丢（用户实测原话：「复制到微信中只有图片」）。
    // 所以混合内容只给 html + plain，一次粘贴文字和图一起走。
    assert.equal(map['image/png'], undefined, '有正文时不能放 image/png（否则各家客户端会让人选，微信只贴图）')
  } finally {
    if (hadItem) globalThis.ClipboardItem = realItem
    else delete globalThis.ClipboardItem
    globalThis.navigator.clipboard = { writeText: async () => {} }
    view.unmount()
  }
})

test('纯图的条目：剪贴板里放 image/png（这时没有「选文字还是选图」这回事）', async () => {
  const { Panel, host } = await boot()
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const up = await host.call('asset', { method: 'POST', body: { dataUrl: 'data:image/png;base64,' + png } })
  assert.equal(up.status, 200)
  // 正文只有一张图，一个字都没有
  await host.call('item', {
    method: 'POST',
    body: { type: 'text', title: '只有图', target: '![截图](asset:' + up.json.name + ')' },
  })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const written = []
  class FakeClipboardItem { constructor(map) { this.map = map } }
  const hadItem = Object.prototype.hasOwnProperty.call(globalThis, 'ClipboardItem')
  const realItem = globalThis.ClipboardItem
  globalThis.ClipboardItem = FakeClipboardItem
  globalThis.navigator.clipboard = {
    writeText: async () => { throw new Error('带图时不该走 writeText') },
    write: async (arr) => { written.push(arr[0]) },
  }
  try {
    MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 60))
    assert.equal(written.length, 1)
    const map = written[0].map
    // 纯图：真字节要给，html 也要给（微信认 html）
    assert.ok(map['image/png'], '纯图条目要把图片字节放进去')
    assert.match(String(map['image/png'].type), /image\/png/)
    assert.ok(map['text/html'], '纯图也要给 html')
    assert.match(String(await map['text/html'].text()), /<img /)
    // plain 是空的 —— 这正是「纯图」的判据，也是 copyRich 决定放不放 png 的依据。
    // 空的那格现在直接不放：塞一个空 Blob 进去，只接受纯文本的输入框会得到
    // 一段空白，看着像「复制成功但什么都没贴上」。
    assert.equal(map['text/plain'], undefined, '纯图条目不该塞一格空的 text/plain')
  } finally {
    if (hadItem) globalThis.ClipboardItem = realItem
    else delete globalThis.ClipboardItem
    globalThis.navigator.clipboard = { writeText: async () => {} }
    view.unmount()
  }
})

test('右键「只复制图片」：混合内容也能单独把图拿出去', async () => {
  const { Panel, host } = await boot()
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const up = await host.call('asset', { method: 'POST', body: { dataUrl: 'data:image/png;base64,' + png } })
  assert.equal(up.status, 200)
  await host.call('item', {
    method: 'POST',
    body: { type: 'text', title: '图文混排', target: '第一行\n![截图](asset:' + up.json.name + ')' },
  })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const written = []
  class FakeClipboardItem { constructor(map) { this.map = map } }
  const hadItem = Object.prototype.hasOwnProperty.call(globalThis, 'ClipboardItem')
  const realItem = globalThis.ClipboardItem
  globalThis.ClipboardItem = FakeClipboardItem
  globalThis.navigator.clipboard = {
    writeText: async () => { throw new Error('不该走 writeText') },
    write: async (arr) => { written.push(arr[0]) },
  }
  try {
    MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'contextmenu')
    await settle()
    const btn = MR.byText(view.tree, '🖼 只复制图片')[0]
    assert.ok(btn, '文本条目带图时，菜单里要有「只复制图片」')
    MR.fire(btn, 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(written.length, 1, '要真的写一次剪贴板')
    const map = written[0].map
    assert.ok(map['image/png'], '只复制图片时当然要有 png')
    assert.equal(map['text/plain'], undefined, '只复制图片时不留正文（空的那格干脆不放）')
  } finally {
    if (hadItem) globalThis.ClipboardItem = realItem
    else delete globalThis.ClipboardItem
    globalThis.navigator.clipboard = { writeText: async () => {} }
    view.unmount()
  }
})

test('右键「复制成整段图（钉钉用）」：只塞一格 png，钉钉才不会弹二选一', async () => {
  const { Panel, host } = await boot()
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const up = await host.call('asset', { method: 'POST', body: { dataUrl: 'data:image/png;base64,' + png } })
  assert.equal(up.status, 200)
  await host.call('item', {
    method: 'POST',
    body: { type: 'text', title: '钉钉用', target: '第一行正文\n第二行正文\n![截图](asset:' + up.json.name + ')' },
  })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const written = []
  class FakeClipboardItem { constructor(map) { this.map = map } }
  const hadItem = Object.prototype.hasOwnProperty.call(globalThis, 'ClipboardItem')
  const realItem = globalThis.ClipboardItem
  globalThis.ClipboardItem = FakeClipboardItem
  globalThis.navigator.clipboard = {
    writeText: async () => { throw new Error('不该走 writeText') },
    write: async (arr) => { written.push(arr[0]) },
  }
  try {
    MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'contextmenu')
    await settle()
    const btn = MR.byText(view.tree, '📋 复制成整段图（钉钉用）')[0]
    assert.ok(btn, '带图的文本条目菜单里要有「复制成整段图（钉钉用）」')
    MR.fire(btn, 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 120))
    assert.equal(written.length, 1, '要真的写一次剪贴板')
    const map = written[0].map
    assert.ok(map['image/png'], '必须给 png —— 钉钉只认这一格里的图')
    // 只要还有文字格，钉钉就弹「转为图片 / 转为文字」，用户还得选一次。
    // 这一项存在的前提就是「别让他选」。
    assert.equal(map['text/plain'], undefined, '不给文字格，钉钉才不会弹选择框')
    assert.equal(map['text/html'], undefined, '不给 html，免得又变成二选一')
  } finally {
    if (hadItem) globalThis.ClipboardItem = realItem
    else delete globalThis.ClipboardItem
    globalThis.navigator.clipboard = { writeText: async () => {} }
    view.unmount()
  }
})

test('没有 ClipboardItem 时退回只复制文字，不弹失败', async () => {
  const { Panel, host } = await boot()
  await host.call('item', {
    method: 'POST',
    body: { type: 'text', title: '带图的话术', target: '第一行\n![截图](asset:0123456789abcdef.png)' },
  })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const writes = []
  const hadItem = Object.prototype.hasOwnProperty.call(globalThis, 'ClipboardItem')
  const realItem = globalThis.ClipboardItem
  if (hadItem) delete globalThis.ClipboardItem
  globalThis.navigator.clipboard = { writeText: (t) => { writes.push(t); return Promise.resolve() } }
  try {
    MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 60))
    assert.equal(writes.length, 1, '退路也要真的复制点东西到剪贴板')
    assert.match(writes[0], /第一行/)
    assert.equal(writes[0].includes('](asset:'), false, '退路里也不能留 asset: 语法')
  } finally {
    if (hadItem) globalThis.ClipboardItem = realItem
    globalThis.navigator.clipboard = { writeText: async () => {} }
    view.unmount()
  }
})

test('clipMode=both：除了 html 还塞一格整段长图，钉钉才弹得出「转为图片」', async () => {
  const { Panel, host } = await boot()
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const up = await host.call('asset', { method: 'POST', body: { dataUrl: 'data:image/png;base64,' + png } })
  assert.equal(up.status, 200)
  await host.call('item', {
    method: 'POST',
    body: { type: 'text', title: '图文混排', target: '第一行\n![截图](asset:' + up.json.name + ')' },
  })
  const set = await host.call('settings', { method: 'POST', body: { clipMode: 'both' } })
  assert.equal(set.status, 200)
  assert.equal(set.json.settings.clipMode, 'both')

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const written = []
  class FakeClipboardItem { constructor(map) { this.map = map } }
  const hadItem = Object.prototype.hasOwnProperty.call(globalThis, 'ClipboardItem')
  const realItem = globalThis.ClipboardItem
  globalThis.ClipboardItem = FakeClipboardItem
  globalThis.navigator.clipboard = {
    writeText: async () => { throw new Error('不该走 writeText') },
    write: async (arr) => { written.push(arr[0]) },
  }
  try {
    MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(written.length, 1)
    const map = written[0].map
    assert.ok(map['image/png'], 'both 档必须给真图片字节（否则钉钉没有「转为图片」可选）')
    assert.ok(map['text/html'], 'both 档不能丢掉 html')
    assert.match(String(await map['text/html'].text()), /<img /)
    // 测试环境没有 canvas（fakeDocument 的 createElement 不给 getContext），
    // composeShot 会 resolve(null)，这里走的是「退回第一张原图」那条路。
    // 这条断言钉的就是那个退路 —— 画不出长图也得让图能出去。
    assert.equal(String(map['text/plain'].text()).trim().length > 0, true, 'both 档仍要保住正文')
  } finally {
    if (hadItem) globalThis.ClipboardItem = realItem
    else delete globalThis.ClipboardItem
    globalThis.navigator.clipboard = { writeText: async () => {} }
    view.unmount()
  }
})

test('clipMode=shot：只给图片一格，没有文字格可争，所以不会弹选择框', async () => {
  const { Panel, host } = await boot()
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const up = await host.call('asset', { method: 'POST', body: { dataUrl: 'data:image/png;base64,' + png } })
  assert.equal(up.status, 200)
  await host.call('item', {
    method: 'POST',
    body: { type: 'text', title: '图文混排', target: '第一行\n![截图](asset:' + up.json.name + ')' },
  })
  await host.call('settings', { method: 'POST', body: { clipMode: 'shot' } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const written = []
  class FakeClipboardItem { constructor(map) { this.map = map } }
  const hadItem = Object.prototype.hasOwnProperty.call(globalThis, 'ClipboardItem')
  const realItem = globalThis.ClipboardItem
  globalThis.ClipboardItem = FakeClipboardItem
  globalThis.navigator.clipboard = {
    writeText: async () => { throw new Error('不该走 writeText') },
    write: async (arr) => { written.push(arr[0]) },
  }
  try {
    MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(written.length, 1)
    const map = written[0].map
    assert.ok(map['image/png'], 'shot 档要给图片')
    // 这就是「没有选择框」的机制：剪贴板里根本没有文字这一格。
    assert.equal(map['text/html'], undefined, 'shot 档不给 html（给了就又变成二选一）')
    assert.equal(map['text/plain'], undefined, 'shot 档不给文字')
  } finally {
    if (hadItem) globalThis.ClipboardItem = realItem
    else delete globalThis.ClipboardItem
    globalThis.navigator.clipboard = { writeText: async () => {} }
    view.unmount()
  }
})

/**
 * shot 档的退路：合成长图画不出来时（老浏览器 / canvas 被禁用 / 超大图让
 * toDataURL 抛 SecurityError），不能就这么把「复制」变成失败 —— 退回把
 * 第一张原图放进去，至少图能出去。
 *
 * 这条测的不是「画得出来」，而正是「画不出来时退到哪儿」。画得出来那件事
 * 只能靠 scripts/shot-check.mjs 在真浏览器里验。
 */
test('clipMode=shot：合成画不出来时退回第一张原图，而不是弹失败', async () => {
  const { Panel, host, doc } = await boot()
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const up = await host.call('asset', { method: 'POST', body: { dataUrl: 'data:image/png;base64,' + png } })
  assert.equal(up.status, 200)
  await host.call('item', {
    method: 'POST',
    body: { type: 'text', title: '图文混排', target: '第一行\n![截图](asset:' + up.json.name + ')' },
  })
  await host.call('settings', { method: 'POST', body: { clipMode: 'shot' } })

  // 让 canvas 合成失败：getContext 还在（否则 composeShot 直接 resolve(null)
  // 走的是同一条退路，测不出「合成到一半失败」），只让 toDataURL 抛。
  const realCreate = doc.createElement
  doc.createElement = (tag) => {
    const el = realCreate(tag)
    if (String(tag).toLowerCase() === 'canvas') el.toDataURL = () => { throw new Error('SecurityError') }
    return el
  }

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const written = []
  const flashed = []
  class FakeClipboardItem { constructor(map) { this.map = map } }
  const realItem = globalThis.ClipboardItem
  globalThis.ClipboardItem = FakeClipboardItem
  globalThis.navigator.clipboard = {
    writeText: async (t) => { flashed.push('text:' + t) },
    write: async (arr) => { written.push(arr[0]) },
  }
  try {
    MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 120))
    assert.equal(written.length, 1, '还是得往剪贴板里写一次')
    const map = written[0].map
    assert.ok(map['image/png'], '合成失败要退回第一张原图，不能一格 png 都没有')
    assert.equal(map['text/html'], undefined, 'shot 档就是不给 html，退了也一样')
    assert.equal(map['text/plain'], undefined, 'shot 档就是不给文字')
  } finally {
    doc.createElement = realCreate
    globalThis.ClipboardItem = realItem
    globalThis.navigator.clipboard = { writeText: async () => {} }
    view.unmount()
  }
})

test('设置对话框：三档都在，点一档就存进存档', async () => {
  const { Panel, host } = await boot()
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const gear = MR.byClass(view.tree, 'rnv-btn').filter((b) => MR.textOf(b).trim() === '⚙')
  assert.equal(gear.length, 1, '顶栏要有一个齿轮')
  MR.fire(gear[0], 'click')
  await settle()

  // 设置页现在有两组单选：语言 3 行 + 剪贴板 3 行，只数总数会数成 6。
  const rows = MR.byClass(view.tree, 'rnv-set-row').filter((r) => r.props['data-kind'] === 'clip')
  assert.equal(rows.length, 3, '三档都得摆出来，不能只给一个下拉让人猜')
  // 默认是 rich（第一档）：微信是这类粘贴最常去的地方，而它只要看到 image/png
  // 就只贴那张图、把文字全丢掉。钉钉要图文一起走右键的「复制成整段图」。
  assert.equal(rows[0].props['data-on'], '1', '默认选中「文字 + 富文本」那一档')
  assert.equal(rows[1].props['data-on'], '0', '默认不是「文字 + 长图」那一档（微信会只剩图）')
  assert.equal(rows[2].props['data-on'], '0', '默认也不是「只有图片」那一档')
  // 每一档都得说清在钉钉/微信里分别是什么表现 —— 只说「兼容模式」等于没说
  assert.match(MR.textOf(rows[0]), /钉钉/)
  assert.match(MR.textOf(rows[0]), /微信/)

  MR.fire(rows[2], 'click')
  await settle()
  const after = await host.call('state')
  assert.equal(after.json.settings.clipMode, 'shot', '点了就要真的存进去')

  // 打开就写着「已保存」是在说谎 —— 用户会以为上次那个勾是刚存下的。
  // 只有真点过一档之后才允许出现这三个字。
  assert.equal(savedText(view.tree), '已保存', '存完要说已保存，不然不知道点没点上')
  view.unmount()
})

test('设置对话框：刚打开还没动过，不许写着「已保存」', async () => {
  const { Panel } = await boot()
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const gear = MR.byClass(view.tree, 'rnv-btn').filter((b) => MR.textOf(b).trim() === '⚙')
  MR.fire(gear[0], 'click')
  await settle()

  assert.equal(
    MR.byClass(view.tree, 'rnv-set-row').filter((r) => r.props['data-kind'] === 'clip').length,
    3,
  )
  assert.equal(savedText(view.tree), '', '什么都没点就说「已保存」，等于骗人')
  view.unmount()
})

/** 对话框脚底那行状态文字（保存中… / 已保存 / 空） */
function savedText(tree) {
  const dlg = MR.byClass(tree, 'rnv-dialog')[0] || tree
  const spans = MR.byClass(dlg, 'rnv-expcount')
  return spans.length ? MR.textOf(spans[0]).trim() : ''
}

/**
 * 宿主回包里**根本没有 clipMode** 时（改完 host 还没退出 DSH、或者装的是旧版），
 * 客户端必须自己按缺省档 rich 走 —— 不能悄悄岔到别的档上去。
 *
 * 这条是补的：原来的客户端用例全都先 POST 一次 clipMode 再断言，
 * 于是把 copyRich / SettingsDialog 里的 `|| 'both'` 改成 `|| 'rich'`（或反过来），
 * 整套测试照样全绿（变异检查抓出来的，见那次 3/5）。
 */
test('宿主回包里没有 clipMode：客户端自己按 rich 走，不悄悄岔到别的档', async () => {
  const { Panel, host } = await boot({ hideClipMode: true })
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const up = await host.call('asset', { method: 'POST', body: { dataUrl: 'data:image/png;base64,' + png } })
  assert.equal(up.status, 200)
  await host.call('item', {
    method: 'POST',
    body: { type: 'text', title: '图文混排', target: '第一行\n![截图](asset:' + up.json.name + ')' },
  })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  // ① 设置对话框：默认必须落在 rich（第一档）
  const gear = MR.byClass(view.tree, 'rnv-btn').filter((b) => MR.textOf(b).trim() === '⚙')
  assert.equal(gear.length, 1)
  MR.fire(gear[0], 'click')
  await settle()
  const rows = MR.byClass(view.tree, 'rnv-set-row').filter((r) => r.props['data-kind'] === 'clip')
  assert.equal(rows.length, 3)
  assert.equal(rows[0].props['data-on'], '1', '读不到 clipMode 时按 rich 走')
  assert.equal(rows[1].props['data-on'], '0', '不能自己岔到「文字 + 长图」那一档')
  assert.equal(rows[2].props['data-on'], '0')
  // 关掉对话框（Esc 走的是 document 级监听，直接点遮罩更省事）
  const mask = MR.byClass(view.tree, 'rnv-mask')[0]
  if (mask) MR.fire(mask, 'mousedown')
  await settle()

  // ② 真的点一下卡片：剪贴板里必须是 rich 档的形状 —— html + plain，**没有** png
  const written = []
  class FakeClipboardItem { constructor(map) { this.map = map } }
  const hadItem = Object.prototype.hasOwnProperty.call(globalThis, 'ClipboardItem')
  const realItem = globalThis.ClipboardItem
  globalThis.ClipboardItem = FakeClipboardItem
  const realClip = globalThis.navigator.clipboard
  globalThis.navigator.clipboard = {
    writeText: async () => { throw new Error('不该走 writeText') },
    write: async (arr) => { written.push(arr[0]) },
  }
  try {
    MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(written.length, 1)
    const map = written[0].map
    assert.ok(map['text/html'], '读不到 clipMode 时也要给 html，否则微信里没图')
    assert.equal(String(await map['text/plain'].text()).trim().length > 0, true)
    assert.ok(!map['image/png'], 'rich 档不能塞 png —— 微信一看到它就只贴那张图')
  } finally {
    if (hadItem) globalThis.ClipboardItem = realItem
    else delete globalThis.ClipboardItem
    if (realClip === undefined) delete globalThis.navigator.clipboard
    else globalThis.navigator.clipboard = realClip
    view.unmount()
  }
})

/**
 * 宿主跑的是旧 host.js（不认 clipMode）时，POST 会回 200 但字段被丢。
 * 这种「假成功」最坑：用户以为切好了，回钉钉一贴还是老样子，然后怀疑插件坏了。
 * 所以客户端必须拿回包跟请求对一遍，对不上就明说、并把勾退回原位。
 */
test('设置对话框：宿主不认这一档时要说出来，并把勾退回原位', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rnav-ui-'))
  const host = await mountPlugin({ dshHome: home })
  // 模拟旧宿主：settings 一律回一份不含 clipMode 的固定回包
  const fetchStub = makeFetch(async ({ url, method, body }) => {
    const sub = String(url).replace(/^resource-nav\/?/, '')
    if (sub === 'settings' && method === 'POST') {
      const r = await host.call('state')
      const s = { ...r.json.settings }
      delete s.clipMode
      return { status: 200, body: { ...r.json, settings: s } }
    }
    const r = await host.call(sub, { method, body })
    return { status: r.status, body: r.json }
  })
  const client = loadClient({ fetch: fetchStub })
  const Panel = pickMain(client.captured, 'resource-nav')

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const gear = MR.byClass(view.tree, 'rnv-btn').filter((b) => MR.textOf(b).trim() === '⚙')
  MR.fire(gear[0], 'click')
  await settle()
  // 设置页现在有两组单选：语言 3 行 + 剪贴板 3 行。
  // 只按行号取必然取错（多出来的 3 行在前面），所以用行上的 data-kind 分清。
  const setRows = (kind) => MR.byClass(view.tree, 'rnv-set-row').filter((r) => r.props['data-kind'] === kind)
  assert.deepEqual(setRows('lang').map((r) => r.props['data-on']), ['1', '0', '0'], '语言默认是「跟随 DSH」')
  const before = setRows('clip').map((r) => r.props['data-on'])
  assert.deepEqual(before, ['1', '0', '0'], '一开始默认 rich')

  MR.fire(setRows('clip')[2], 'click')
  await settle()

  assert.match(savedText(view.tree), /退出 DSH/, '得说清是宿主没认，不是「保存成功」')
  const after = MR.byClass(view.tree, 'rnv-set-row')
  assert.deepEqual(after.filter((r) => r.props['data-kind'] === 'clip').map((r) => r.props['data-on']), ['1', '0', '0'], '没生效就别把勾留在一个假装选中的档上')
  view.unmount()
})

test('编辑器里图片显示成图，不是那行字：分块渲染', async () => {
  const { Panel, host } = await boot()
  await host.call('item', {
    method: 'POST',
    body: { type: 'text', title: '带图的话术', target: '开头\n![截图](asset:0123456789abcdef.png)' },
  })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  // 右键 → 编辑，打开编辑器
  MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'contextmenu', { clientX: 40, clientY: 40 })
  await settle()
  view.rerender()
  await settle()
  MR.fire(MR.byText(view.tree, '✎ 编辑').filter((n) => n.type === 'button')[0], 'click')
  await settle()
  view.rerender()
  await settle()

  const editor = MR.byClass(view.tree, 'rnv-rich')[0]
  assert.ok(editor, '要打开富文本编辑器')
  const pics = MR.byClass(editor, 'rnv-rblk-pic')
  assert.equal(pics.length, 1, '图片在编辑器里也要画成图')
  assert.equal(MR.textOf(editor).includes('](asset:'), false, '编辑器里也不该露出语法')
  // 文字仍然可编辑（一个 textarea 块）
  const tas = MR.byTag(editor, 'textarea')
  assert.equal(tas.length >= 1, true, '文字块要能编辑')
  assert.match(tas[0].props.value, /开头/)
  // 顺序也要对：文字块在图前面（图是追加到末尾的，不能反过来插到最前）
  const box = MR.byClass(editor, 'rnv-rblocks')[0]
  assert.ok(box, '块容器要在')
  const kids = box.children
  assert.equal(kids[0].type, 'textarea', '第一块是文字')
  const imgAt = kids.findIndex((k) => k.props && String(k.props.className || '').indexOf('rnv-rblk-img') >= 0)
  assert.ok(imgAt > 0, '图要排在文字后面，不能插到最前')
  view.unmount()
})

test('编辑器里点「📷 插图」：图片走 asset 接口存进去，再作为图块追加到末尾', async () => {
  const { Panel, host, fetchStub, doc } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'text', title: '待插图', target: '开头一句' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  // 右键 → 编辑
  MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'contextmenu', { clientX: 40, clientY: 40 })
  await settle()
  view.rerender()
  await settle()
  MR.fire(MR.byText(view.tree, '✎ 编辑').filter((n) => n.type === 'button')[0], 'click')
  await settle()
  view.rerender()
  await settle()

  // 喂一张图给「📷 插图」造出来的 <input type=file>
  const inputs = []
  const realCreate = doc.createElement
  doc.createElement = (tag) => {
    const el = realCreate(tag)
    if (String(tag).toLowerCase() === 'input') inputs.push(el)
    return el
  }
  const writes = []
  globalThis.navigator.clipboard = { writeText: (t) => { writes.push(t); return Promise.resolve() } }
  try {
    MR.fire(MR.byText(view.tree, '📷 插图').filter((n) => n.type === 'button')[0], 'click')
    await settle()
    assert.equal(inputs.length, 1, '要造一个文件选择框')
    const input = inputs[0]
    input.files = [{ type: 'image/png', name: '屏幕截图.png', size: 4, arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer }]
    input.onchange()
    await settle()
    await new Promise((r) => setTimeout(r, 80))

    const up = fetchStub.calls.filter((c) => c.url === 'resource-nav/asset' && c.method === 'POST')
    assert.equal(up.length, 1, '要走一次 asset 上传')
    assert.match(String(up[0].body.dataUrl), /^data:image\/png;base64,/, '交上去的要是 data URL')

    view.rerender()
    await settle()
    const editor = MR.byClass(view.tree, 'rnv-rich')[0]
    assert.equal(MR.byClass(editor, 'rnv-rblk-pic').length, 1, '存完要画成图')
    // 追加到末尾：第一块还是文字，图在后面
    const box = MR.byClass(editor, 'rnv-rblocks')[0]
    assert.equal(box.children[0].type, 'textarea', '第一块仍是文字')
    assert.ok(
      box.children.findIndex((k) => k.props && String(k.props.className || '').indexOf('rnv-rblk-img') >= 0) > 0,
      '图夹在末尾，不能被插到最前面',
    )
    // 说明文字默认取文件名（去掉扩展名）
    const cap = MR.byClass(editor, 'rnv-rblk-cap')[0]
    assert.ok(cap, '图块要有个说明输入框')
    assert.equal(cap.props.value, '屏幕截图', '默认说明用文件名去掉扩展名，空着不如有个大致印象')
  } finally {
    globalThis.navigator.clipboard = { writeText: async () => {} }
    doc.createElement = realCreate
    view.unmount()
  }
})

/**
 * 长图的绘制顺序。
 *
 * 旧实现收的是 `plain`（纯文字）和 `names`（图名）两个互不相干的列表，
 * 画的时候先铺完所有文字再贴所有图 —— 于是无论正文怎么排，粘出来都是
 * 「一大坨字，底下跟几张图」。顺序信息在调用方就被拆散了。
 *
 * 这里靠假 canvas 的 `ops` 记录 fillText / drawImage 的先后，验的是顺序本身，
 * 不是「画出来好不好看」（那个由 scripts/shot-check.mjs 在真 Edge 里验）。
 */
test('长图里文字和图按正文顺序排，不是把字全堆到最上面', async () => {
  const { Panel, host, doc } = await boot()
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const up = await host.call('asset', { method: 'POST', body: { dataUrl: 'data:image/png;base64,' + png } })
  assert.equal(up.status, 200)
  await host.call('item', {
    method: 'POST',
    body: {
      type: 'text',
      title: '图文混排',
      target: '第一段在最上面\n![中间那张](asset:' + up.json.name + ')\n图之后还有一段，它必须排在图下面',
    },
  })
  await host.call('settings', { method: 'POST', body: { clipMode: 'shot' } })

  const canvases = []
  const realCreate = doc.createElement
  doc.createElement = (tag) => {
    const el = realCreate(tag)
    if (String(tag).toLowerCase() === 'canvas') canvases.push(el)
    return el
  }

  const written = []
  class FakeClipboardItem { constructor(map) { this.map = map } }
  const hadItem = Object.prototype.hasOwnProperty.call(globalThis, 'ClipboardItem')
  const realItem = globalThis.ClipboardItem
  globalThis.ClipboardItem = FakeClipboardItem
  globalThis.navigator.clipboard = {
    writeText: async () => { throw new Error('shot 档不该走 writeText') },
    write: async (arr) => { written.push(arr[0]) },
  }

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  try {
    MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 120))

    assert.equal(written.length, 1, '得往剪贴板里写一次')
    assert.equal(canvases.length, 1, '要真的去合成一张长图')
    const ops = canvases[0].ops
    assert.ok(ops.length >= 3, '两段文字加一张图，至少三次绘制')

    const imgAt = ops.findIndex((o) => o.what === 'img')
    assert.ok(imgAt > 0, '图前面得有文字（第一段）')
    assert.ok(imgAt < ops.length - 1, '图后面也得有文字 —— 全堆在最上面就是这里红')

    const before = ops.slice(0, imgAt).filter((o) => o.what === 'text').map((o) => o.text).join('')
    const after = ops.slice(imgAt + 1).filter((o) => o.what === 'text').map((o) => o.text).join('')
    assert.match(before, /第一段/, '第一段要在图前面')
    assert.match(after, /图之后/, '第二段要在图后面')
    assert.equal(before.includes('图之后'), false, '第二段不能被挪到图前面去')
  } finally {
    doc.createElement = realCreate
    if (hadItem) globalThis.ClipboardItem = realItem
    else delete globalThis.ClipboardItem
    globalThis.navigator.clipboard = { writeText: async () => {} }
    view.unmount()
  }
})

/**
 * 长图的清晰度。
 *
 * 这两个数是「糊」的全部来由，而且都很难靠肉眼复现、极容易被后来的改动
 * 悄悄改回去：
 *   1. SCALE —— 画布按 760 宽建、坐标按 760 画，等于在高分屏上把一张
 *      760 像素的图拉成 1520 显示，字边缘全是糊的。必须建 2 倍物理像素。
 *   2. IMG_MAXH —— 曾经硬顶 1100。一张 1000x4000 的长截图先被压到 712 宽、
 *      再因为高度超 1100 又缩一次到 196 宽，二次缩小之后彻底看不清。
 *      现在只按宽度缩一次，高度上限只防「一张图撑出几十屏」。
 */
test('长图按 2 倍物理像素画，长截图不会被二次缩小', async () => {
  const { Panel, host, doc } = await boot()
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const up = await host.call('asset', { method: 'POST', body: { dataUrl: 'data:image/png;base64,' + png } })
  assert.equal(up.status, 200)
  await host.call('item', {
    method: 'POST',
    body: { type: 'text', title: '长截图', target: '一张很长的截图\n![长图](asset:' + up.json.name + ')' },
  })
  await host.call('settings', { method: 'POST', body: { clipMode: 'shot' } })

  const canvases = []
  const realCreate = doc.createElement
  doc.createElement = (tag) => {
    const el = realCreate(tag)
    if (String(tag).toLowerCase() === 'canvas') canvases.push(el)
    return el
  }

  // 一张 1000x4000 的长截图：宽了要缩到 712，但高度不该再压一次
  const realImage = globalThis.Image
  class TallImage {
    constructor() { this.width = 1000; this.height = 4000; this.onload = null; this.onerror = null; this._src = '' }
    get src() { return this._src }
    set src(v) { this._src = v; setImmediate(() => { if (this.onload) this.onload() }) }
  }
  globalThis.Image = TallImage

  const written = []
  class FakeClipboardItem { constructor(map) { this.map = map } }
  const hadItem = Object.prototype.hasOwnProperty.call(globalThis, 'ClipboardItem')
  const realItem = globalThis.ClipboardItem
  globalThis.ClipboardItem = FakeClipboardItem
  globalThis.navigator.clipboard = {
    writeText: async () => {},
    write: async (arr) => { written.push(arr[0]) },
  }

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  try {
    MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 120))

    assert.equal(canvases.length, 1, '要真的去合成一张长图')
    const cv = canvases[0]
    assert.equal(cv.width, 1520, '宽度要是 760 的 2 倍物理像素（否则高分屏上是糊的）')

    const draw = cv.ops.filter((o) => o.what === 'img')[0]
    assert.ok(draw, '图要被画上去')
    assert.equal(draw.w, 712, '宽度缩到版心宽 712 —— 长截图不该因为「太高」被再缩一次')
    assert.ok(draw.h > 1100, '高度上限只防超长图，4000 高的截图不该被压到 1100（' + draw.h + '）')
  } finally {
    globalThis.Image = realImage
    doc.createElement = realCreate
    if (hadItem) globalThis.ClipboardItem = realItem
    else delete globalThis.ClipboardItem
    globalThis.navigator.clipboard = { writeText: async () => {} }
    view.unmount()
  }
})

/**
 * 点图看大图。
 *
 * 编辑器里的图以前只是一个 <img>，点了没反应；卡片上的图又不能点开 ——
 * 卡片上点一下是「复制这一条」，让图把这个点击抢走，用户会以为卡片坏了。
 * 所以两处必须走同一条开关：`zoom`。
 */
test('编辑器里点图片能放大看，卡片上的图不抢点击', async () => {
  const { Panel, host } = await boot()
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const up = await host.call('asset', { method: 'POST', body: { dataUrl: 'data:image/png;base64,' + png } })
  assert.equal(up.status, 200)
  await host.call('item', {
    method: 'POST',
    body: { type: 'text', title: '带图的条目', target: '开头一句\n![截图](asset:' + up.json.name + ')' },
  })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  try {
    // 卡片上的图：不许抢点击（那里点一下是复制这一条）
    const cardPic = MR.byClass(view.tree, 'rnv-rt-img')[0]
    assert.ok(cardPic, '卡片上要画成图')
    assert.equal(String(cardPic.props['data-zoomable']), '0', '卡片上的图不能点开')

    // 进编辑器
    MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'contextmenu', { clientX: 40, clientY: 40 })
    await settle()
    view.rerender()
    await settle()
    MR.fire(MR.byText(view.tree, '✎ 编辑').filter((n) => n.type === 'button')[0], 'click')
    await settle()
    view.rerender()
    await settle()

    const editor = MR.byClass(view.tree, 'rnv-rich')[0]
    assert.ok(editor, '要打开富文本编辑器')
    const pic = MR.byClass(editor, 'rnv-rblk-pic')[0]
    assert.ok(pic, '编辑器里要画成图')
    assert.equal(String(pic.props['data-zoomable']), '1', '编辑器里的图得能点开')

    MR.fire(pic, 'click')
    await settle()
    view.rerender()
    await settle()

    const zoom = MR.byClass(view.tree, 'rnv-zoom')
    assert.equal(zoom.length, 1, '点图要出大图层')
    const big = MR.byClass(view.tree, 'rnv-zoom-pic')[0]
    assert.ok(big, '大图层里要有那张图')
    assert.equal(big.props.src, pic.props.src, '放大的得是同一张图')

    // 点一下任意位置关掉
    MR.fire(zoom[0], 'click')
    await settle()
    view.rerender()
    await settle()
    assert.equal(MR.byClass(view.tree, 'rnv-zoom').length, 0, '再点一下要关掉')
  } finally {
    view.unmount()
  }
})

/* ---------------- 语言：跟随 DSH / 手选中文 ---------------- */

/**
 * 「跟随 DSH」那一档的全链验法：宿主语言摆成 en、插件设置留在 auto，
 * 界面的按钮和左栏都该是英文，而且每个请求都要带上 lang=en。
 *
 * 请求那半条容易漏 —— 界面翻了、host 的报错还是中文，用户看到的是
 * 「英文的界面里突然冒出一句中文」，会怀疑是别的插件干的。
 */
test('语言：跟随 DSH 切成英文，界面和请求一起翻', async () => {
  const { Panel, fetchStub } = await boot({ lang: 'en' })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const names = MR.byClass(view.tree, 'rnv-node-name').map((n) => MR.textOf(n).trim())
  assert.ok(names.indexOf('All items') !== -1, '跟随 DSH 时左栏该是英文，实际：' + JSON.stringify(names.slice(0, 5)))
  assert.equal(names.indexOf('全部资源'), -1, '还留着中文那行，说明 applyLang 没在渲染前跑')

  const withLang = fetchStub.calls.filter((c) => /[?&]lang=/.test(String(c.url)))
  assert.equal(withLang.length, fetchStub.calls.length, '每个请求都得带 lang，漏一个就有一条提示语言不对')
  assert.match(String(withLang[0].url), /lang=en/)
  view.unmount()
})

test('语言：手选中文之后不再跟 DSH 走', async () => {
  const { Panel, host } = await boot({ lang: 'en' })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  assert.ok(
    MR.byClass(view.tree, 'rnv-node-name').map((n) => MR.textOf(n).trim()).indexOf('All items') !== -1,
    'auto 档先得跟成英文',
  )

  const gear = MR.byClass(view.tree, 'rnv-btn').filter((b) => MR.textOf(b).trim() === '⚙')
  MR.fire(gear[0], 'click')
  await settle()

  const langRows = MR.byClass(view.tree, 'rnv-set-row').filter((r) => r.props['data-kind'] === 'lang')
  assert.equal(langRows.length, 3, '跟随 DSH / 中文 / English 三档')
  assert.equal(langRows[0].props['data-on'], '1', '缺省就是跟随')

  MR.fire(langRows[1], 'click')
  await settle()

  const st = await host.call('state')
  assert.equal(st.json.settings.lang, 'zh', '点了中文要真存进去')

  // 关掉设置再读左栏：这会儿它必须回到中文，不能还留在英文
  const mask = MR.byClass(view.tree, 'rnv-mask')[0]
  if (mask) MR.fire(mask, 'mousedown')
  await settle()
  view.rerender()
  await settle()
  const names = MR.byClass(view.tree, 'rnv-node-name').map((n) => MR.textOf(n).trim())
  assert.ok(names.indexOf('全部资源') !== -1, '选了中文界面就得回来，实际：' + JSON.stringify(names.slice(0, 5)))
  view.unmount()
})

test('备份：导出会真的去取 export，并把内容交给下载', async () => {
  const { Panel, host, fetchStub, doc } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', title: 'A' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  // 记下导出时挂到 body 上的 <a>
  const anchors = []
  const realCreate = doc.createElement
  doc.createElement = (tag) => {
    const el = realCreate(tag)
    if (String(tag).toLowerCase() === 'a') anchors.push(el)
    return el
  }
  try {
    MR.fire(MR.byText(view.tree, '⇅ 导入/导出')[0], 'click')
    await settle()
    view.rerender()
    await settle()
    MR.fire(MR.byText(view.tree, '⬇ 导出成 JSON 文件（全量备份）')[0], 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 30))

    const exports = fetchStub.calls.filter((c) => c.url === 'resource-nav/export')
    assert.equal(exports.length, 1, '导出必须真的请求 export 接口')
    assert.equal(anchors.length >= 1, true, '要生成一个 <a download>')
    const a = anchors[anchors.length - 1]
    assert.equal(a.__clicked, 1, '要真的点一下才会开始下载')
    assert.match(String(a.download || ''), /^resource-nav-\d+\.json$/)
  } finally {
    doc.createElement = realCreate
    view.unmount()
  }
})

test('备份：导入先预览，冲突逐条选，默认跳过、选了改名才加一条', async () => {
  const { Panel, host, fetchStub, doc } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://mine.com', title: '我的' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  const before = (await host.call('state')).json.items.length

  // 这份备份里有一条和库里 target 完全一样 —— 必须被判成冲突，
  // 而不是默默又加一条一模一样的。
  const backup = {
    schemaVersion: 1,
    nodes: [],
    items: [
      { id: 'd1', type: 'url', target: 'https://mine.com', title: '我的（备份里的）' },
      { id: 'd2', type: 'url', target: 'https://frombackup.com', title: '备份里的新的' },
    ],
  }
  const realFileReader = globalThis.FileReader
  globalThis.FileReader = class {
    readAsText() { this.result = JSON.stringify(backup); this.onload && this.onload() }
  }
  const inputs = []
  const realCreate = doc.createElement
  doc.createElement = (tag) => {
    const el = realCreate(tag)
    if (String(tag).toLowerCase() === 'input') inputs.push(el)
    return el
  }
  try {
    MR.fire(MR.byText(view.tree, '⇅ 导入/导出')[0], 'click')
    await settle()
    view.rerender()
    await settle()
    MR.fire(MR.byText(view.tree, '⬆ 导入 JSON 备份…（逐条决定冲突）')[0], 'click')
    await settle()

    // 模拟用户选中一个 json 文件
    const input = inputs[inputs.length - 1]
    assert.ok(input, '导入要创建一个 file input')
    input.files = [{ name: 'backup.json', size: 100 }]
    input.onchange()
    await settle()
    await new Promise((r) => setTimeout(r, 30))

    // 只预览，不能已经改了库
    assert.equal((await host.call('state')).json.items.length, before, '预览阶段一条都不能落库')
    const previews = fetchStub.calls.filter((c) => c.url === 'resource-nav/import/preview')
    assert.equal(previews.length, 1, '要先问后端算一遍计划')

    view.rerender()
    await settle()
    const cards = MR.byClass(view.tree, 'rnv-impc')
    assert.equal(cards.length, 1, '撞车的那一条要单独列出来让人决定')
    assert.equal(cards[0].props['data-how'], 'skip', '默认必须是跳过，不能替用户做主')
    assert.match(MR.textOf(cards[0]), /库里已经有了|库里已有/)
    // 只有一条「会新增」的时候不该摆搜索框：摆着也没东西可搜，只是噪音
    assert.equal(byTestId(view.tree, 'imp-clean-search'), undefined, '条数少的时候不要搜索框')

    // 什么都不改直接导入：库里只多那条不撞的
    MR.fire(MR.byText(view.tree, '开始导入')[0], 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 30))
    const applies = fetchStub.calls.filter((c) => c.url === 'resource-nav/import/apply')
    assert.equal(applies.length, 1, '要点一下才真的导入')
    assert.equal(applies[0].body.decisions.d1, undefined, '没动过的决策不要硬塞进去')
    assert.equal((await host.call('state')).json.items.length, before + 1, '撞的那条被跳过，只多了新的那条')
  } finally {
    globalThis.FileReader = realFileReader
    doc.createElement = realCreate
    view.unmount()
  }
})

test('备份：导入时把冲突改成「改名新增」，就真的多出一条而不是覆盖', async () => {
  const { Panel, host, fetchStub, doc } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://mine.com', title: '我的' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  const before = (await host.call('state')).json.items.length

  const backup = {
    schemaVersion: 1,
    nodes: [],
    items: [{ id: 'd1', type: 'url', target: 'https://mine.com', title: '我的' }],
  }
  const realFileReader = globalThis.FileReader
  globalThis.FileReader = class {
    readAsText() { this.result = JSON.stringify(backup); this.onload && this.onload() }
  }
  const inputs = []
  const realCreate = doc.createElement
  doc.createElement = (tag) => {
    const el = realCreate(tag)
    if (String(tag).toLowerCase() === 'input') inputs.push(el)
    return el
  }
  try {
    MR.fire(MR.byText(view.tree, '⇅ 导入/导出')[0], 'click')
    await settle()
    view.rerender()
    await settle()
    MR.fire(MR.byText(view.tree, '⬆ 导入 JSON 备份…（逐条决定冲突）')[0], 'click')
    await settle()
    const input = inputs[inputs.length - 1]
    input.files = [{ name: 'backup.json', size: 100 }]
    input.onchange()
    await settle()
    await new Promise((r) => setTimeout(r, 30))
    view.rerender()
    await settle()

    MR.fire(MR.byText(view.tree, '改名新增')[0], 'click')
    await settle()
    view.rerender()
    await settle()
    const cards = MR.byClass(view.tree, 'rnv-impc')
    assert.equal(cards[0].props['data-how'], 'rename', '点过之后要变成「改名新增」')

    MR.fire(MR.byText(view.tree, '开始导入')[0], 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 30))
    const applies = fetchStub.calls.filter((c) => c.url === 'resource-nav/import/apply')
    assert.equal(applies[0].body.decisions.d1, 'rename')
    assert.equal((await host.call('state')).json.items.length, before + 1, '改名新增应该让库里多一条')
  } finally {
    globalThis.FileReader = realFileReader
    doc.createElement = realCreate
    view.unmount()
  }
})

test('挑着导出：勾一个父分组会连带整棵子树，导出的分组树没被拍扁', async () => {
  const { Panel, host, fetchStub, doc } = await boot()
  // 甲 > 乙 > 丙 三层，再把一条资源放进最里层
  const top = (await host.call('node', { method: 'POST', body: { name: '甲' } })).json.createdId
  const mid = (await host.call('node', { method: 'POST', body: { name: '乙', parentId: top } })).json.createdId
  const deep = (await host.call('node', { method: 'POST', body: { name: '丙', parentId: mid } })).json.createdId
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://deep.com', title: '深的', nodeId: deep } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const anchors = []
  const realCreate = doc.createElement
  doc.createElement = (tag) => {
    const el = realCreate(tag)
    if (String(tag).toLowerCase() === 'a') anchors.push(el)
    return el
  }
  try {
    MR.fire(MR.byText(view.tree, '⇅ 导入/导出')[0], 'click')
    await settle()
    view.rerender()
    await settle()
    MR.fire(MR.byText(view.tree, '🎯 挑着导出…（只导一部分）')[0], 'click')
    await settle()
    view.rerender()
    await settle()

    // 没勾任何东西时不给导
    assert.equal(MR.byText(view.tree, '先勾点东西').length, 1, '空选时要拦住，不能导出一个空文件')

    // 勾最外层「甲」—— 它底下的乙、丙都得跟着走
    const rows = MR.byClass(view.tree, 'rnv-gtrow')
    // 行的文字是「▸甲0」这种：前面有展开箭头、后面有计数，所以用 contains 不用 startsWith
    const jia = rows.find((r) => MR.textOf(r).indexOf('甲') >= 0)
    assert.ok(jia, '分组树里要能看到「甲」，实际行：' + rows.map((r) => JSON.stringify(MR.textOf(r))).join(' / '))
    MR.fire(jia, 'click')
    await settle()
    view.rerender()
    await settle()

    MR.fire(MR.byText(view.tree, '导出选中')[0], 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 30))

    const calls = fetchStub.calls.filter((c) => c.url === 'resource-nav/export/select')
    assert.equal(calls.length, 1, '挑着导出要真的请求 export/select')
    const sent = calls[0].body.nodeIds
    assert.equal(sent.length, 3, '勾父分组要带整棵子树（3 个分组），实际 ' + sent.length)
    assert.equal(anchors.length >= 1, true, '要生成一个 <a download>')
    assert.equal(anchors[anchors.length - 1].__clicked, 1, '要真的点一下才会开始下载')
  } finally {
    doc.createElement = realCreate
    view.unmount()
  }
})

test('挑着导出：能搜、能一键全选分组、全选只作用于搜到的那些条目', async () => {
  // empty：新库自带七个默认分组，留着它「全选分组」会数成 9 个，断言就没法写死。
  const { Panel, host, fetchStub, doc } = await boot({ empty: true })
  const top = (await host.call('node', { method: 'POST', body: { name: '甲' } })).json.createdId
  await host.call('node', { method: 'POST', body: { name: '乙', parentId: top } })
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://apple.com', title: '苹果' } })
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://banana.com', title: '香蕉' } })
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://cherry.com', title: '樱桃' } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const anchors = []
  const realCreate = doc.createElement
  doc.createElement = (tag) => {
    const el = realCreate(tag)
    if (String(tag).toLowerCase() === 'a') anchors.push(el)
    return el
  }
  try {
    MR.fire(MR.byText(view.tree, '⇅ 导入/导出')[0], 'click')
    await settle()
    view.rerender()
    await settle()
    MR.fire(MR.byText(view.tree, '🎯 挑着导出…（只导一部分）')[0], 'click')
    await settle()
    view.rerender()
    await settle()

    // ① 一键全选分组：不该把条目也偷偷带上
    MR.fire(byTestId(view.tree, 'exp-all-nodes'), 'click')
    await settle()
    view.rerender()
    await settle()
    assert.equal(MR.textOf(view.tree).indexOf('先勾点东西'), -1, '点完全选分组，导出按钮就该可用')

    // ② 打开条目列表，搜「香」→ 只剩一条
    const toggle = MR.findAll(view.tree, (n) => n.type === 'button' && MR.textOf(n).indexOf('单独挑资源') >= 0)[0]
    assert.ok(toggle, '要有「单独挑资源」的折叠按钮')
    MR.fire(toggle, 'click')
    await settle()
    view.rerender()
    await settle()
    const search = byTestId(view.tree, 'exp-search')
    assert.ok(search, '条目列表要带搜索框（上百条时滚着找等于没做）')
    MR.typeInto(search, '香')
    await settle()
    view.rerender()
    await settle()
    let rows = MR.byClass(view.tree, 'rnv-exprow')
    assert.equal(rows.length, 1, '搜「香」只该剩香蕉那一条，实际 ' + rows.length)
    assert.match(MR.textOf(rows[0]), /香蕉/)

    // ③ 全选只作用于搜到的：勾上后再清搜索，苹果和樱桃仍是不勾的
    MR.fire(byTestId(view.tree, 'exp-all'), 'click')
    await settle()
    view.rerender()
    await settle()
    MR.typeInto(byTestId(view.tree, 'exp-search'), '')
    await settle()
    view.rerender()
    await settle()
    rows = MR.byClass(view.tree, 'rnv-exprow')
    const on = rows.filter((r) => r.props['data-on'] === '1')
    assert.equal(on.length, 1, '全选只该勾上「搜到的」那一条，实际勾了 ' + on.length)
    assert.match(MR.textOf(on[0]), /香蕉/, '勾住的必须是香蕉')

    // ④ 真的导出：条目那边只带香蕉，分组带两个
    MR.fire(MR.byText(view.tree, '导出选中')[0], 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 30))
    const calls = fetchStub.calls.filter((c) => c.url === 'resource-nav/export/select')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].body.nodeIds.length, 2, '全选分组要带 2 个')
    assert.equal(calls[0].body.itemIds.length, 1, '手挑的资源只有香蕉那一条')
    assert.equal(anchors.length >= 1, true)
  } finally {
    doc.createElement = realCreate
    view.unmount()
  }
})

test('导入：不撞车的那批也能勾掉几条，跳过的就真的不进库', async () => {
  const { Panel, host, fetchStub, doc } = await boot({ empty: true })
  // 库里先有一条，制造一个冲突，剩下的都算「新增」
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://mine.com', title: '我的' } })
  const doc2 = {
    kind: 'resource-nav-export',
    scope: 'all',
    nodes: [],
    items: [
      { id: 'd1', type: 'url', target: 'https://mine.com', title: '我的（备份里的）' },
      { id: 'd2', type: 'url', target: 'https://keep.com', title: '要留的' },
      { id: 'd3', type: 'url', target: 'https://drop.com', title: '不要的' },
      // 凑够十几条：清单超过一屏才出现搜索框，条数太少时搜索框只是噪音
      ...[4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((n) => ({
        id: 'd' + n, type: 'url', target: 'https://f' + n + '.com', title: '填充' + n,
      })),
    ],
  }
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const inputs = []
  const realCreate = doc.createElement
  doc.createElement = (tag) => {
    const el = realCreate(tag)
    if (String(tag).toLowerCase() === 'input') inputs.push(el)
    return el
  }
  const realFileReader = globalThis.FileReader
  globalThis.FileReader = class {
    readAsText() {
      this.result = JSON.stringify(doc2)
      setImmediate(() => this.onload && this.onload())
    }
  }
  try {
    MR.fire(MR.byText(view.tree, '⇅ 导入/导出')[0], 'click')
    await settle()
    view.rerender()
    await settle()
    MR.fire(MR.byText(view.tree, '⬆ 导入 JSON 备份…（逐条决定冲突）')[0], 'click')
    await settle()
    const input = inputs[inputs.length - 1]
    input.files = [{ name: 'b.json', size: 10 }]
    input.onchange()
    await settle()
    await new Promise((r) => setTimeout(r, 30))
    view.rerender()
    await settle()

    // 两条新增：要留的 + 不要的（冲突那条单独列，不在这个清单里）
    const rows = MR.byClass(view.tree, 'rnv-impc-clean')
    assert.equal(rows.length >= 2, true, '不撞车的那些都要列出来等着被勾选，实际 ' + rows.length)
    assert.equal(rows.every((r) => r.props['data-on'] === '1'), true, '默认全要')

    // 搜「不要」只留一条，再点「全不要」把它勾掉
    const search = byTestId(view.tree, 'imp-clean-search')
    assert.ok(search, '十几条的时候要出现搜索框')
    MR.fire(search, 'change', { value: '不要' })
    await settle()
    view.rerender()
    await settle()
    assert.equal(MR.byClass(view.tree, 'rnv-impc-clean').length, 1, '搜完只剩一条')
    MR.fire(byTestId(view.tree, 'imp-none'), 'click')
    await settle()
    view.rerender()
    await settle()

    MR.fire(MR.byText(view.tree, '开始导入')[0], 'click')
    await settle()
    await new Promise((r) => setTimeout(r, 30))

    const applies = fetchStub.calls.filter((c) => c.url === 'resource-nav/import/apply')
    assert.equal(applies.length, 1)
    assert.equal(applies[0].body.decisions.d3, 'skip', '勾掉的那条要以 skip 发出去')
    assert.equal(applies[0].body.decisions.d2, undefined, '还留着的不要硬塞决策')

    const after = (await host.call('state')).json
    const titles = after.items.map((it) => it.title)
    assert.equal(titles.indexOf('不要的'), -1, '勾掉的那条不该进库')
    assert.ok(titles.indexOf('要留的') >= 0, '没勾掉的照旧进来')
  } finally {
    globalThis.FileReader = realFileReader
    doc.createElement = realCreate
    view.unmount()
  }
})

test('导入浏览器书签：书签里的文件夹变成分组，冲突同样进逐条决策', async () => {
  const { Panel, host, fetchStub, doc } = await boot()
  // 库里先放一条，和书签里某条同 target —— 这样能一并验证「书签也走同一套冲突决策」
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://mdn.dev', title: '早就在库里的' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const html = [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<DL><p>',
    '  <DT><H3>前端</H3>',
    '  <DL><p>',
    '    <DT><A HREF="https://mdn.dev">MDN</A>',
    '    <DT><A HREF="https://caniuse.com">caniuse</A>',
    '  </DL><p>',
    '  <DT><A HREF="javascript:void(0)">打不开的</A>',
    '</DL><p>',
  ].join('\n')

  const realFileReader = globalThis.FileReader
  globalThis.FileReader = class {
    readAsText() { this.result = html; this.onload && this.onload() }
  }
  const inputs = []
  const realCreate = doc.createElement
  doc.createElement = (tag) => {
    const el = realCreate(tag)
    if (String(tag).toLowerCase() === 'input') inputs.push(el)
    return el
  }
  try {
    MR.fire(MR.byText(view.tree, '⇅ 导入/导出')[0], 'click')
    await settle()
    view.rerender()
    await settle()
    MR.fire(MR.byText(view.tree, '📄 导入书签文件（HTML）…')[0], 'click')
    await settle()

    const input = inputs[inputs.length - 1]
    assert.ok(input, '书签导入要创建一个 file input')
    assert.match(String(input.accept || ''), /html/, '书签要按 html 挑文件')
    input.files = [{ name: 'bookmarks.html', size: 900 }]
    input.onchange()
    await settle()
    await new Promise((r) => setTimeout(r, 30))

    const calls = fetchStub.calls.filter((c) => c.url === 'resource-nav/import/bookmarks')
    assert.equal(calls.length, 1, '要真的把 html 发给 import/bookmarks')
    assert.match(String(calls[0].body.html || ''), /NETSCAPE-Bookmark-file/, '发的是原文，不是解析后的')
    assert.equal((await host.call('state')).json.items.length, 1, '预览阶段一条都不能落库')

    // 解析出的文档要真的带着「前端」这个文件夹，而且冲突的 MDN 要进决策列表
    const plan = calls[0].__plan
    void plan
    view.rerender()
    await settle()
    const cards = MR.byClass(view.tree, 'rnv-impc')
    assert.equal(cards.length, 1, 'MDN 早就在库里，要列出来让人决定')
    assert.match(MR.textOf(view.tree), /前端/, '书签里的文件夹要作为分组出现在预览里')
    assert.match(MR.textOf(view.tree), /会新建 \/ 合并这些分组/, '得先让人看见会多出哪些目录')
    assert.match(MR.textOf(view.tree), /＋ 前端/, '「前端」这个目录名要点出来')
    assert.match(MR.textOf(view.tree), /从书签文件读出 2 条书签、1 个目录/, '得说清这个 html 里到底读出了什么')
    assert.match(MR.textOf(view.tree), /1 条不是能打开的网址/, '被丢掉的那条要交代，不能默默吞掉')
    assert.match(MR.textOf(view.tree), /跳过 1/, '默认是跳过那一条')
  } finally {
    globalThis.FileReader = realFileReader
    doc.createElement = realCreate
    view.unmount()
  }
})

test('从浏览器直接读书签：列得出 profile，选一个就能读进导入向导', async () => {
  // 有副作用的接口（真跑会去扫本机 chrome/edge 目录、读真人的书签文件）。
  // 用例要验的是面板怎么显示、点完会不会真的进向导，所以这里把它钉死成两份假 profile。
  // 「扫目录本身对不对」由 transfer.routes.test.js 拿假 home 验，那边才是它的正主。
  const fakeProfiles = {
    sources: [{ id: 'chrome', label: 'Chrome', found: true }],
    profiles: [
      {
        browser: 'chrome', browserLabel: 'Chrome', profile: 'Default', profileName: '用户1',
        file: 'C:/fake/Chrome/User Data/Default/Bookmarks', exists: true, bytes: 188323, hasBackup: true,
      },
      {
        browser: 'chrome', browserLabel: 'Chrome', profile: 'Profile 2', profileName: '用户3',
        file: 'C:/fake/Chrome/User Data/Profile 2/Bookmarks', exists: true, bytes: 256035, hasBackup: false,
      },
    ],
  }
  const fakeLoaded = {
    parsed: { folders: 42, bookmarks: 404, skipped: 3, total: 407 },
    source: { browser: 'chrome', browserLabel: 'Chrome', profile: 'Default', profileName: '用户1', from: 'main' },
    plan: {
      nodes: [{ docId: 'n1', name: '前端', resolvedId: null, attachTo: 'ROOT', merged: false }],
      items: [{ docId: 'i1', title: 'MDN', type: 'url', target: 'https://mdn.dev', attachTo: 'n1', tags: [], conflict: null }],
      counts: { nodes: 1, mergedNodes: 0, items: 1, conflicts: 0 },
    },
    doc: { kind: 'resource-nav-export', scope: 'all', nodes: [], items: [] },
  }
  const { Panel, fetchStub } = await boot({
    canned: { 'bookmarks/browsers': { status: 200, body: fakeProfiles }, 'import/browser': { status: 200, body: fakeLoaded } },
  })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  MR.fire(MR.byText(view.tree, '⇅ 导入/导出')[0], 'click')
  await settle()
  view.rerender()
  await settle()
  const entry = MR.byText(view.tree, '🔖 从浏览器直接读书签…（不用先导出）')[0]
  assert.ok(entry, '菜单里要有「从浏览器直接读书签」这一项')
  MR.fire(entry, 'click')
  await settle()
  view.rerender()
  await settle()

  assert.ok(fetchStub.calls.some((c) => c.url === 'resource-nav/bookmarks/browsers'), '打开对话框就该去问有哪些 profile')
  const rows = MR.byClass(view.tree, 'rnv-set-row').filter((n) => n.props['data-kind'] === 'profile')
  assert.equal(rows.length, 2, '两份 profile 都要列出来')
  assert.match(MR.textOf(view.tree), /用户1/, '要显示浏览器里那个 profile 的名字，不是只有目录名')
  assert.match(MR.textOf(view.tree), /Chrome/, '要能看出是哪家的')
  assert.equal(rows[0].props['data-on'], '1', '第一份默认选中（按文件大小降序，最常用的在前）')

  // 再点一份：现在是两份都勾着，按钮要跟着说「把这 2 套读进来」
  MR.fire(rows[1], 'click')
  await settle()
  view.rerender()
  await settle()
  const pickedHint = MR.byClass(view.tree, 'rnv-expcount').filter((n) => n.props['data-testid'] === 'bk-picked')[0]
  assert.ok(pickedHint, '要有一行说清现在勾了几套')
  assert.match(MR.textOf(pickedHint), /2/, '勾了两份就要说 2')
  const goBtn = MR.byText(view.tree, '把这 2 套读进来')[0]
  assert.ok(goBtn, '多选之后按钮要说「把这 2 套读进来」，不能还说「读进来看看」')
  MR.fire(goBtn, 'click')
  await settle()
  view.rerender()
  await settle()
  const sent = fetchStub.calls.filter((c) => c.url === 'resource-nav/import/browser')
  assert.equal(sent.length, 1, '要真的发起直读请求')
  assert.equal((sent[0].body.files || []).length, 2, '勾了两份就要发两份，别偷偷只读一份')
  assert.ok(
    (sent[0].body.files || []).some((f) => /Profile 2/.test(f)),
    '发出去的清单里要有我勾的那一份',
  )

  // 读完要进同一个导入向导，并且说清「这些是从哪读出来的」
  view.rerender()
  await settle()
  assert.match(MR.textOf(view.tree), /从书签文件读出 404 条书签、42 个目录|从 Chrom/, '读到的量要说出来')
  assert.match(MR.textOf(view.tree), /404/, '书签条数要对得上')
  assert.match(MR.textOf(view.tree), /用户1/, '要交代是从哪个 profile 读的')
  view.unmount()
})

test('从浏览器直接读书签：一台机器上找不到任何书签文件时，老实说明并指出 Firefox 走 HTML', async () => {
  const { Panel } = await boot({
    canned: { 'bookmarks/browsers': { status: 200, body: { sources: [], profiles: [] } } },
  })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  MR.fire(MR.byText(view.tree, '⇅ 导入/导出')[0], 'click')
  await settle()
  view.rerender()
  await settle()
  MR.fire(MR.byText(view.tree, '🔖 从浏览器直接读书签…（不用先导出）')[0], 'click')
  await settle()
  view.rerender()
  await settle()
  assert.match(MR.textOf(view.tree), /没找到浏览器的书签文件/, '要说清楚什么都没找到')
  assert.match(MR.textOf(view.tree), /Firefox/, 'Firefox 不吃这套，得让人知道改走 HTML')
  view.unmount()
})

test('标签筛选条：有条目的标签才出现，点一下筛住', async () => {
  const { Panel, host } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', title: 'A', tags: ['开发'] } })
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://b.com', title: 'B', tags: ['文档'] } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const chips = MR.findAll(view.tree, (n) => /^#开发 \d+$/.test(MR.textOf(n)))
  assert.equal(chips.length, 1, '标签 chip 要带计数')
  MR.fire(chips[0], 'click')
  await settle()
  view.rerender()
  await settle()

  const cards = MR.byClass(view.tree, 'rnv-card')
  assert.equal(cards.length, 1)
  assert.ok(MR.textOf(cards[0]).includes('A'))
  view.unmount()
})

test('类型筛选：点「📄 文件」只剩文件条目', async () => {
  const { Panel, host } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', title: '网址条目' } })
  await host.call('item', { method: 'POST', body: { type: 'file', target: 'D:\\x.pdf', title: '文件条目' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const chip = MR.findAll(view.tree, (n) => MR.textOf(n) === '📄 文件')[0]
  assert.ok(chip)
  MR.fire(chip, 'click')
  await settle()
  view.rerender()
  await settle()

  const cards = MR.byClass(view.tree, 'rnv-card')
  assert.equal(cards.length, 1)
  assert.ok(MR.textOf(cards[0]).includes('文件条目'))
  view.unmount()
})

test('类型筛选和标签筛选是两行、各带行首说明（不能糊在一起）', async () => {
  const { Panel, host } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', title: 'A', tags: ['开发'] } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const rows = MR.findAll(view.tree, (n) => n.props && n.props['data-filter'])
  assert.equal(rows.length, 2, '筛选区应当是两行')
  assert.deepEqual(rows.map((r) => r.props['data-filter']), ['type', 'tag'])

  // 每行行首有文字，用户才知道这一排筛的是什么
  assert.equal(MR.textOf(rows[0]).indexOf('类型'), 0)
  assert.equal(MR.textOf(rows[1]).indexOf('标签'), 0)

  // chip 上带 data-kind，样式据此把标签画成虚线框 —— 两排长得一样就白分了
  const typeChips = MR.findAll(rows[0], (n) => n.props && n.props['data-kind'] === 'type')
  const tagChips = MR.findAll(rows[1], (n) => n.props && n.props['data-kind'] === 'tag')
  assert.ok(typeChips.length >= 6, '六种类型都该在')
  assert.equal(tagChips.length, 1)
  view.unmount()
})

test('左栏是无限层级：四层嵌套按深度递增缩进，且每层都能折叠', async () => {
  const { Panel, host } = await boot()
  // 逐层建：L1 > L2 > L3 > L4
  let parent = null
  const ids = []
  for (const name of ['L1', 'L2', 'L3', 'L4']) {
    const r = await host.call('node', { method: 'POST', body: { name, parentId: parent } })
    const id = r.json.createdId
    ids.push(id)
    parent = id
  }
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const rowOf = (name) =>
    MR.findAll(view.tree, (n) => {
      const c = n.props && n.props.className
      return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-node') >= 0 && MR.textOf(n).includes(name)
    })[0]

  const rows = ['L1', 'L2', 'L3', 'L4'].map(rowOf)
  rows.forEach((r, i) => assert.ok(r, '第 ' + (i + 1) + ' 层要渲染出来'))

  // 缩进用一条 rnv-indent 表达，宽度随深度线性增长 —— 没有层数上限
  const widths = rows.map((r) => {
    const ind = MR.byClass(r, 'rnv-indent')[0]
    return ind ? Number(ind.props.style.width) : 0
  })
  assert.deepEqual(widths, [0, 14, 28, 42], '每深一层多缩进 14px')

  // 折叠 L2 → L3、L4 都不见了，L1、L2 还在
  const caretL2 = MR.byClass(rows[1], 'rnv-caret')[0]
  MR.fire(caretL2, 'click')
  await settle()
  view.rerender()
  await settle()
  assert.ok(rowOf('L1'))
  assert.ok(rowOf('L2'))
  assert.equal(rowOf('L3'), undefined, '折叠后子层要收起来')
  assert.equal(rowOf('L4'), undefined)
  view.unmount()
})

test('左栏「⊟ 全部折叠 / ⊞ 全部展开」一次收起再放开整棵树', async () => {
  const { Panel, host } = await boot()
  const a = await host.call('node', { method: 'POST', body: { name: '甲' } })
  await host.call('node', { method: 'POST', body: { name: '甲一', parentId: a.json.createdId } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const has = (name) =>
    MR.findAll(view.tree, (n) => {
      const c = n.props && n.props.className
      return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-node') >= 0 && MR.textOf(n).includes(name)
    }).length > 0

  assert.ok(has('甲一'), '默认是展开的')
  const collapseBtn = MR.findAll(view.tree, (n) => MR.textOf(n) === '⊟')[0]
  assert.ok(collapseBtn, '有子分组时应当显示「全部折叠」')
  MR.fire(collapseBtn, 'click')
  await settle()
  view.rerender()
  await settle()
  assert.ok(!has('甲一'), '全部折叠后子层都不见了')

  const expandBtn = MR.findAll(view.tree, (n) => MR.textOf(n) === '⊞')[0]
  assert.ok(expandBtn, '折叠后按钮要变成「全部展开」')
  MR.fire(expandBtn, 'click')
  await settle()
  view.rerender()
  await settle()
  assert.ok(has('甲一'), '全部展开后子层回来')
  view.unmount()
})

test('左栏搜索分组：命中项连同祖先链一起铺出来，其余收起', async () => {
  const { Panel, host } = await boot()
  // 三层：外层 > 中间层 > 目标是它（故意藏在两层折叠下面）
  const l1 = await host.call('node', { method: 'POST', body: { name: '外层' } })
  const l2 = await host.call('node', { method: 'POST', body: { name: '中间层', parentId: l1.json.createdId } })
  await host.call('node', { method: 'POST', body: { name: '要找的仓库', parentId: l2.json.createdId } })
  await host.call('node', { method: 'POST', body: { name: '完全无关' } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const rowOf = (name) =>
    MR.findAll(view.tree, (n) => {
      const c = n.props && n.props.className
      return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-node') >= 0 && MR.textOf(n).includes(name)
    })[0]

  // 先折叠外层，制造「搜到了也看不见」的场景
  MR.fire(MR.byClass(rowOf('外层'), 'rnv-caret')[0], 'click')
  await settle()
  view.rerender()
  await settle()
  assert.equal(rowOf('要找的仓库'), undefined, '折叠后它是看不见的')

  // 在左栏搜索框里输入
  const sideSearch = MR.byClass(view.tree, 'rnv-side-search')[0]
  assert.ok(sideSearch, '有分组时才显示左栏搜索框')
  const input = MR.byTag(sideSearch, 'input')[0]
  MR.typeInto(input, '仓库')
  await settle()
  view.rerender()
  await settle()

  assert.ok(rowOf('要找的仓库'), '命中的分组必须出现（折叠状态不该拦住搜索）')
  assert.ok(rowOf('外层'), '祖先要一起铺出来，否则不知道它在哪')
  assert.ok(rowOf('中间层'), '祖先要一起铺出来')
  assert.equal(rowOf('完全无关'), undefined, '没命中的要收起')
  assert.equal(rowOf('要找的仓库').props['data-hit'], '1', '命中的行要标出来')
  assert.equal(rowOf('外层').props['data-hit'], '0', '祖先只是带路，不算命中')

  // 搜索状态下的折叠箭头必须是「不可点」的：展开与否由关键字接管，
  // 挂着 onClick 只会让用户点了没反应（像坏了）。
  const searchCaret = MR.byClass(rowOf('外层'), 'rnv-caret')[0]
  assert.equal(searchCaret.props['data-static'], '1', '搜索时箭头标成静态')
  assert.equal(searchCaret.props.onClick, undefined, '搜索时箭头不该还挂点击')
  assert.ok(searchCaret.props.title, '要说清为什么点不动')

  // 清除后恢复正常
  const clearBtn = MR.byClass(view.tree, 'rnv-clear')[0]
  assert.ok(clearBtn, '有输入时给个清除按钮')
  MR.fire(clearBtn, 'click')
  await settle()
  view.rerender()
  await settle()
  assert.ok(rowOf('完全无关'), '清掉搜索后其余分组回来')

  // 清掉之后箭头又能点了 —— 不能把它永久锁死
  const caretBack = MR.byClass(rowOf('外层'), 'rnv-caret')[0]
  assert.equal(caretBack.props['data-static'], '0', '清掉搜索后箭头恢复可点')
  assert.equal(typeof caretBack.props.onClick, 'function', '清掉搜索后箭头重新挂上点击')
  view.unmount()
})

test('左栏分组上的条数要算上子分组，不然整理目录时看不全', async () => {
  const { Panel, host } = await boot()
  const outer = await host.call('node', { method: 'POST', body: { name: '外层' } })
  const outerId = outer.json.createdId
  const inner = await host.call('node', { method: 'POST', body: { name: '内层', parentId: outerId } })
  const innerId = inner.json.createdId
  // 外层直属 1 条，内层 2 条 → 外层应显示 1/3
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://a.example.com', title: 'A', nodeId: outerId } })
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://b.example.com', title: 'B', nodeId: innerId } })
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://c.example.com', title: 'C', nodeId: innerId } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const rowOf = (name) =>
    MR.findAll(view.tree, (n) => {
      const c = n.props && n.props.className
      return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-node') >= 0 && MR.textOf(n).includes(name)
    })[0]

  const countOf = (name) => {
    const row = rowOf(name)
    assert.ok(row, '有「' + name + '」这一行')
    const badge = MR.byClass(row, 'rnv-node-count')[0]
    return badge ? MR.textOf(badge) : ''
  }

  assert.equal(countOf('内层'), '2', '内层没有子分组，就显示它自己的 2 条')
  assert.equal(countOf('外层'), '1/3', '外层直属 1 条、含内层共 3 条，两个数字都要给')
  const outerBadge = MR.byClass(rowOf('外层'), 'rnv-node-count')[0]
  assert.ok(/本层 1 条.*共 3 条/.test(outerBadge.props.title || ''), '悬停要说清这两个数字是什么')
  view.unmount()
})

test('弹窗里按 Enter 直接保存；但备注是多行框，Enter 要留给换行', async () => {
  const { Panel, host, fetchStub, doc } = await boot()
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  // 打开「添加」弹窗
  const addBtn = MR.byText(view.tree, '＋ 添加')[0]
  assert.ok(addBtn, '有「＋ 添加」按钮')
  MR.fire(addBtn, 'click')
  await settle()
  view.rerender()
  await settle()

  const mask = MR.byClass(view.tree, 'rnv-mask')[0]
  assert.ok(mask, '弹窗开了')
  const inputs = MR.byTag(mask, 'input')
  assert.ok(inputs.length >= 1, '弹窗里有输入框')
  MR.typeInto(inputs[0], 'https://enter.example.com')
  await settle()
  view.rerender()
  await settle()

  // 在备注（textarea）里按 Enter —— 不能触发保存
  const mask2 = MR.byClass(view.tree, 'rnv-mask')[0]
  const ta = MR.byTag(mask2, 'textarea')[0]
  const beforeSave = fetchStub.calls.filter((c) => /resource-nav\/item/.test(c.url) && c.body && c.body.target === 'https://enter.example.com').length
  assert.equal(beforeSave, 0, '还没保存')
  MR.fire(mask2, 'keydown', { key: 'Enter', tagName: 'TEXTAREA', preventDefault() {} })
  await settle()
  view.rerender()
  await settle()
  const afterTa = fetchStub.calls.filter((c) => /resource-nav\/item/.test(c.url) && c.body && c.body.target === 'https://enter.example.com').length
  assert.equal(afterTa, 0, 'textarea 里按 Enter 是换行，不能顺手把弹窗提交了')

  // 在普通输入框里按 Enter —— 应当保存
  const mask3 = MR.byClass(view.tree, 'rnv-mask')[0]
  assert.ok(mask3, '弹窗还开着')
  MR.fire(mask3, 'keydown', { key: 'Enter', tagName: 'INPUT', preventDefault() {} })
  await settle()
  view.rerender()
  await settle()
  const saved = fetchStub.calls.filter((c) => /resource-nav\/item/.test(c.url) && c.body && c.body.target === 'https://enter.example.com')
  assert.equal(saved.length, 1, 'Enter 应当把这条存下去')
  const st = await host.call('state')
  assert.equal(st.json.items.length, 1, '后端真的落了一条')
  assert.equal(MR.byClass(view.tree, 'rnv-mask').length, 0, '存完弹窗自己关掉')
  view.unmount()
})

test('把分组拖到别的分组上 = 移进去变成子分组（资源管理器手感）', async () => {
  const { Panel, host, fetchStub } = await boot()
  const a = await host.call('node', { method: 'POST', body: { name: '目标分组' } })
  const b = await host.call('node', { method: 'POST', body: { name: '被拖的分组' } })
  const targetId = a.json.createdId
  const draggedId = b.json.createdId

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const rowOf = (name) =>
    MR.findAll(view.tree, (n) => {
      const c = n.props && n.props.className
      return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-node') >= 0 && MR.textOf(n).includes(name)
    })[0]

  const src = rowOf('被拖的分组')
  const dt = { effectAllowed: '', dropEffect: '', setData() {}, getData: () => draggedId }
  MR.fire(src, 'dragstart', { dataTransfer: dt })
  await settle()
  view.rerender()
  await settle()

  // dragstart 会 setState 重渲一次，之前的 DOM 引用全部作废；
  // 真实浏览器里事件是在活节点上派发的，所以这里也要重新取。
  const dst = rowOf('目标分组')
  MR.fire(dst, 'dragover', { dataTransfer: dt })
  await settle()
  view.rerender()
  await settle()

  // 落在行中间时给出「会移进去」的视觉（data-dropinto），而不是「会排序」的那条插线
  const dst2 = rowOf('目标分组')
  assert.equal(dst2.props['data-dropinto'], '1', '落在中间要标记成「移进去」')

  MR.fire(dst2, 'drop', { dataTransfer: dt })
  await settle()

  // 走的是 node/move（移动），不是 node/reorder（排序）
  const moved = fetchStub.calls.filter((c) => c.url === 'resource-nav/node/move')
  const reordered = fetchStub.calls.filter((c) => c.url === 'resource-nav/node/reorder')
  assert.equal(moved.length, 1, '落在中间应当调用 node/move')
  assert.equal(reordered.length, 0, '落在中间不该被当成同层排序')

  const body = moved[0].body
  assert.equal(body.id, draggedId)
  assert.equal(body.parentId, targetId)

  view.unmount()
})

test('分组拖到另一行的上下边缘 = 同层换位置（和落中间放进去是两回事）', async () => {
  const { Panel, host, fetchStub } = await boot()
  await host.call('node', { method: 'POST', body: { name: '甲组' } })
  await host.call('node', { method: 'POST', body: { name: '乙组' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const rowOf = (name) =>
    MR.findAll(view.tree, (n) => {
      const c = n.props && n.props.className
      return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-node') >= 0 && MR.textOf(n).includes(name)
    })[0]

  const dt = { effectAllowed: '', dropEffect: '', setData() {}, getData: () => '' }
  MR.fire(rowOf('甲组'), 'dragstart', { dataTransfer: dt })
  await settle()
  view.rerender()
  await settle()

  // clientY 落在行的最上沿（top=100, height=24 → y=2 < 25%）→ 应当「排到它前面」
  const target = rowOf('乙组')
  MR.fire(target, 'dragover', { dataTransfer: dt, clientY: 102, rect: { top: 100, height: 24 } })
  await settle()
  view.rerender()
  await settle()

  const after = rowOf('乙组')
  assert.equal(after.props['data-dragover'], '1', '落在上边缘要给排序的插入线')
  assert.notEqual(after.props['data-dropinto'], '1', '落在上边缘不该显示成「放进去」')

  MR.fire(after, 'drop', { dataTransfer: dt, clientY: 102, rect: { top: 100, height: 24 } })
  await settle()

  const reordered = fetchStub.calls.filter((c) => c.url === 'resource-nav/node/reorder')
  const moved = fetchStub.calls.filter((c) => c.url === 'resource-nav/node/move')
  assert.equal(reordered.length, 1, '落在边缘要走同层排序')
  assert.equal(moved.length, 0, '落在边缘不该走移动')
  view.unmount()
})

test('不先 dragover 直接 drop 到上边缘，也要按边缘算（不能退化成「放进去」）', async () => {
  // 真机上的时序：dragover 里 setDrag({zone}) 要等一次重渲才生效，
  // 而 React 不保证在 drop 之前渲染完（集合宿主里更慢）。若 drop 时读
  // 「dragover 写进 state 的 zone」，就会拿到 undefined，一路退化到 'into'。
  // 用户看到的是「拖到上边缘想换位置，结果塞进了这个分组」，且时对时错。
  // 所以 drop 必须用事件自己现算落点 —— 这条测试不给 dragover 也能判对。
  const { Panel, host, fetchStub } = await boot()
  await host.call('node', { method: 'POST', body: { name: '甲组' } })
  await host.call('node', { method: 'POST', body: { name: '乙组' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const rowOf = (name) =>
    MR.findAll(view.tree, (n) => {
      const c = n.props && n.props.className
      return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-node') >= 0 && MR.textOf(n).includes(name)
    })[0]

  const dt = { effectAllowed: '', dropEffect: '', setData() {}, getData: () => '' }
  MR.fire(rowOf('甲组'), 'dragstart', { dataTransfer: dt })
  await settle()

  // 只发 drop，不发 dragover
  MR.fire(rowOf('乙组'), 'drop', {
    dataTransfer: dt,
    clientY: 102,
    rect: { top: 100, height: 24 },
  })
  await settle()

  const reordered = fetchStub.calls.filter((c) => c.url === 'resource-nav/node/reorder')
  const moved = fetchStub.calls.filter((c) => c.url === 'resource-nav/node/move')
  assert.equal(reordered.length, 1, '上边缘 = 同层排序，不该因为没 dragover 就变成移动/塞进去')
  assert.equal(moved.length, 0, '没 dragover 也不能退化到 node/move')
  view.unmount()
})

test('条目拖到分组上 = 移进那个分组（而不是把条目当成分组去移动）', async () => {
  const { Panel, host, fetchStub } = await boot()
  const g = await host.call('node', { method: 'POST', body: { name: '收纳组' } })
  const nodeId = g.json.createdId
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://x.com', title: '待搬家' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const card = MR.findAll(view.tree, (n) => {
    const c = n.props && n.props.className
    return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-card') >= 0 && MR.textOf(n).includes('待搬家')
  })[0]
  const groupRow = MR.findAll(view.tree, (n) => {
    const c = n.props && n.props.className
    return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-node') >= 0 && MR.textOf(n).includes('收纳组')
  })[0]
  assert.ok(card && groupRow)

  const dt = { effectAllowed: '', dropEffect: '', setData() {}, getData: () => '' }
  MR.fire(card, 'dragstart', { dataTransfer: dt })
  await settle()
  view.rerender()
  await settle()

  const row2 = MR.findAll(view.tree, (n) => {
    const c = n.props && n.props.className
    return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-node') >= 0 && MR.textOf(n).includes('收纳组')
  })[0]
  MR.fire(row2, 'dragover', { dataTransfer: dt })
  await settle()
  view.rerender()
  await settle()
  MR.fire(
    MR.findAll(view.tree, (n) => {
      const c = n.props && n.props.className
      return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-node') >= 0 && MR.textOf(n).includes('收纳组')
    })[0],
    'drop',
    { dataTransfer: dt },
  )
  await settle()

  const itemMoved = fetchStub.calls.filter((c) => c.url === 'resource-nav/item/move')
  const nodeMoved = fetchStub.calls.filter((c) => c.url === 'resource-nav/node/move')
  assert.equal(itemMoved.length, 1, '条目拖进分组要走 item/move')
  assert.equal(nodeMoved.length, 0, '不能把条目的 id 当成分组 id 去 node/move')
  assert.equal(itemMoved[0].body.nodeId, nodeId)
  view.unmount()
})

/**
 * 左栏分组右键：以前分组行压根没挂 onContextMenu，右键时弹出来的是
 * 上一张卡片留下的菜单状态（「用默认程序打开」出现在分组上）。
 * 这条用例把「右键分组 ⇒ 拿到分组自己的菜单」钉住。
 */
test('右键分组弹出的是分组菜单，不是上一张卡片的残留菜单', async () => {
  const { Panel, host } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', title: '卡片甲' } })
  const created = await host.call('node', { method: 'POST', body: { name: '项目' } })
  const nodeId = created.json.nodes.find((n) => n.name === '项目').id
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  // 先右键一张卡片，让「条目菜单」留在状态里
  MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'contextMenu', { clientX: 60, clientY: 70, preventDefault() {} })
  await settle()
  view.rerender()
  await settle()
  assert.match(MR.textOf(MR.byClass(view.tree, 'rnv-menu')[0]), /用其它程序打开/, '先弹的是条目菜单')

  // 再右键分组行
  const nodeRow = MR.byClass(view.tree, 'rnv-node').find((r) => MR.textOf(r).includes('项目'))
  assert.ok(nodeRow, '找得到分组行')
  MR.fire(nodeRow, 'contextMenu', { clientX: 40, clientY: 200, preventDefault() {}, stopPropagation() {} })
  await settle()
  view.rerender()
  await settle()

  const mt = MR.textOf(MR.byClass(view.tree, 'rnv-menu')[0])
  assert.match(mt, /新建子分组/, '分组菜单里要有「新建子分组」')
  assert.match(mt, /删除分组/)
  assert.doesNotMatch(mt, /用其它程序打开/, '不能还是上一张卡片的菜单')
  // 右键顺带选中该分组：选中态和菜单对象不一致会误删别的分组
  const active = MR.byClass(view.tree, 'rnv-node').find((r) => r.props['data-active'] === '1' && MR.textOf(r).includes('项目'))
  assert.ok(active, '右键分组要顺带选中它')
  assert.equal(nodeId, created.json.nodes.find((n) => n.name === '项目').id)
  view.unmount()
})

/**
 * 列表视图的右键曾经漏了 fetch 候选程序，菜单永远停在「查找可用程序…」。
 * 卡片和列表行现在共用 openItemMenu，这条用例保证两边都真的去问了一次。
 */
test('列表视图右键也会去取候选程序（不能永远卡在「查找可用程序…」）', async () => {
  const { Panel, host, fetchStub } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'file', target: 'D:\\x.pdf', title: '文档' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  // 切到列表视图
  MR.fire(MR.byText(view.tree, '▤ 列表')[0], 'click')
  await settle()
  view.rerender()
  await settle()
  const row = MR.byClass(view.tree, 'rnv-row')[0]
  assert.ok(row, '列表视图里有行')

  const before = fetchStub.calls.filter((c) => /opener-candidates/.test(c.url)).length
  MR.fire(row, 'contextMenu', { clientX: 60, clientY: 70, preventDefault() {}, stopPropagation() {} })
  await settle()
  view.rerender()
  await settle()
  const after = fetchStub.calls.filter((c) => /opener-candidates/.test(c.url)).length
  assert.equal(after, before + 1, '列表右鍵必须真的去问候选程序')

  const menu = MR.byClass(view.tree, 'rnv-menu')[0]
  assert.ok(menu)
  assert.doesNotMatch(MR.textOf(menu), /查找可用程序…/, '问完了就该显示「用其它程序打开」，不能停在加载态')
  view.unmount()
})

/**
 * 删除确认：以前用原生 confirm()。它有两个问题 ——
 * 在 Electron 壳里阻塞渲染进程；而且「删分组会连带掉多少东西」这种话
 * 塞进原生 confirm 的一行文案里根本读不清。
 */
test('删分组走应用内确认框，并说清会连掉多少东西', async () => {
  const { Panel, host, fetchStub } = await boot()
  const n = await host.call('node', { method: 'POST', body: { name: '待删组' } })
  const nodeId = n.json.nodes.find((x) => x.name === '待删组').id
  const sub = await host.call('node', { method: 'POST', body: { name: '子组', parentId: nodeId } })
  assert.ok(sub.json.nodes.find((x) => x.name === '子组'))
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://x.com', nodeId } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const row = MR.byClass(view.tree, 'rnv-node').find((r) => MR.textOf(r).includes('待删组'))
  MR.fire(row, 'contextMenu', { clientX: 40, clientY: 200, preventDefault() {}, stopPropagation() {} })
  await settle()
  view.rerender()
  await settle()

  const delBtn = MR.byText(MR.byClass(view.tree, 'rnv-menu')[0], '✕ 删除分组')[0]
  assert.ok(delBtn)
  const before = fetchStub.calls.filter((c) => c.url === 'resource-nav/node' && c.body && c.body.delete).length
  MR.fire(delBtn, 'click')
  await settle()
  view.rerender()
  await settle()

  assert.equal(
    fetchStub.calls.filter((c) => c.url === 'resource-nav/node' && c.body && c.body.delete).length,
    before,
    '点菜单里的删除只是弹确认框，不能立刻删',
  )
  const box = MR.byClass(view.tree, 'rnv-confirm')[0]
  assert.ok(box, '要弹出应用内确认框')
  const text = MR.textOf(box)
  assert.match(text, /1 个子分组/)
  assert.match(text, /1 条资源/)
  assert.match(text, /不会自动回到「未分组」/)
  view.unmount()
})

/**
 * 折叠状态必须跟着存档走。以前它是纯内存 state（useState({})），
 * 重开面板整棵树全部展开 —— 层级一深就得重新折一遍，很难用。
 */
test('折叠状态写进存档，重开面板还是折着的', async () => {
  const { Panel, host, fetchStub } = await boot()
  const p = await host.call('node', { method: 'POST', body: { name: '父组' } })
  const pid = p.json.nodes.find((x) => x.name === '父组').id
  await host.call('node', { method: 'POST', body: { name: '孩子组', parentId: pid } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const row = MR.byClass(view.tree, 'rnv-node').find((r) => MR.textOf(r).includes('父组'))
  const caret = MR.byClass(row, 'rnv-caret')[0]
  MR.fire(caret, 'click', { stopPropagation() {} })
  await settle()
  view.rerender()
  await settle()

  assert.equal(
    MR.byClass(view.tree, 'rnv-node').filter((r) => MR.textOf(r).includes('孩子组')).length,
    0,
    '折叠后子分组消失',
  )

  // 防抖 250ms 后才写盘
  await new Promise((r) => setTimeout(r, 400))
  const st = await host.call('state')
  assert.deepEqual(st.json.settings.collapsed, { [pid]: true }, '折叠状态要落到 settings.collapsed')
  assert.ok(
    fetchStub.calls.some((c) => c.url === 'resource-nav/settings' && c.body && c.body.collapsed),
    '确实走了 settings 接口',
  )
  view.unmount()

  // 重新挂一个 Panel（等价于重开面板）：父组应该还是折着的
  const view2 = render(Panel)
  await settle()
  view2.rerender()
  await settle()
  assert.equal(
    MR.byClass(view2.tree, 'rnv-node').filter((r) => MR.textOf(r).includes('孩子组')).length,
    0,
    '重开面板时父组仍然是折叠的',
  )
  view2.unmount()
})

/**
 * 左栏停在哪一组，必须跟着存档走。
 *
 * 面板是嵌在 DSH 主界面里的槽位：用户切去别的页面再切回来，组件是原地
 * 重建的（不是浏览器刷新），所有 useState 回到初始值。不放存档的话每次
 * 回来都跳回「全部资源」，层级一深就得重新点一遍。
 */
test('左栏选过的分组写进存档，重开面板仍停在那一组', async () => {
  const { Panel, host, fetchStub } = await boot({ empty: true })
  const p = await host.call('node', { method: 'POST', body: { name: '常用' } })
  const pid = p.json.nodes.find((x) => x.name === '常用').id
  await host.call('item', { method: 'POST', body: { type: 'text', title: '在常用里的', target: '嗯', nodeId: pid } })
  await host.call('item', { method: 'POST', body: { type: 'text', title: '没归组的', target: '唔' } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const row = MR.byClass(view.tree, 'rnv-node').find((r) => MR.textOf(r).includes('常用'))
  MR.fire(row, 'click', { stopPropagation() {} })
  await settle()
  view.rerender()
  await settle()

  // 切过去之后，只看得见那一组的东西
  assert.equal(MR.textOf(view.tree).includes('在常用里的'), true, '点了就切过去')
  const st = await host.call('state')
  assert.equal(st.json.settings.lastNode, pid, '停在哪一组要落到 settings.lastNode')
  assert.ok(
    fetchStub.calls.some((c) => c.url === 'resource-nav/settings' && c.body && c.body.lastNode === pid),
    '确实走了 settings 接口',
  )
  view.unmount()

  // 重新挂一个 Panel（等价于切走再切回来）：仍停在「常用」，不是「全部资源」
  const view2 = render(Panel)
  await settle()
  view2.rerender()
  await settle()
  const rows = MR.byClass(view2.tree, 'rnv-node')
  const active = rows.filter((r) => r.props && r.props['data-active'] === '1')
  assert.equal(active.length, 1, '左栏必须有一行是高亮的（否则看起来像面板坏了）')
  assert.match(MR.textOf(active[0]), /常用/, '高亮的是上次那一组')
  view2.unmount()
})

test('存档里记的分组被删了：回到「全部资源」，不留一个谁都不高亮的选中态', async () => {
  const { Panel, host } = await boot()
  const p = await host.call('node', { method: 'POST', body: { name: '临时组' } })
  const pid = p.json.nodes.find((x) => x.name === '临时组').id
  await host.call('item', { method: 'POST', body: { type: 'text', title: '临时组里的', target: '嗯', nodeId: pid } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  const row = MR.byClass(view.tree, 'rnv-node').find((r) => MR.textOf(r).includes('临时组'))
  MR.fire(row, 'click', { stopPropagation() {} })
  await settle()
  assert.equal((await host.call('state')).json.settings.lastNode, pid)
  view.unmount()

  // 这一组被删掉了（用户在别处删的，或者从备份替换了整库）
  await host.call('node', { method: 'POST', body: { id: pid, delete: true, cascade: true } })
  // 存档里那笔也得跟着清掉，不能留一个指向已删分组的 id。
  // （客户端有兜底，光看界面看不出这条，所以直接查接口。）
  assert.equal((await host.call('state')).json.settings.lastNode, '*', '删分组时要把 lastNode 清回去')

  const view2 = render(Panel)
  await settle()
  view2.rerender()
  await settle()
  const rows = MR.byClass(view2.tree, 'rnv-node')
  const active = rows.filter((r) => r.props && r.props['data-active'] === '1')
  assert.equal(active.length, 1, '仍然要有一行高亮')
  assert.match(MR.textOf(active[0]), /全部资源/, '回落到「全部资源」')
  view2.unmount()
})

test('滚动位置写进存档，重开面板还在原处', async () => {
  const { Panel, host, fetchStub } = await boot()
  await host.call('node', { method: 'POST', body: { name: '一组' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  // 假容器：ref 回调拿到的是渲染树节点，scrollTop 由测试自己给。
  // 真实浏览器里这是真 DOM 上的属性，这里只验「读的是不是那个容器的值」。
  const body = MR.byClass(view.tree, 'rnv-body')[0]
  body.scrollTop = 480
  MR.fire(body, 'scroll', { currentTarget: body })
  // 左栏和右侧是两个独立容器，各自记各自的：只滚了右侧不能把左栏写成 0。
  const treeEl = MR.byClass(view.tree, 'rnv-tree')[0]
  treeEl.scrollTop = 120
  MR.fire(treeEl, 'scroll', { currentTarget: treeEl })
  await new Promise((r) => setTimeout(r, 320))

  const st = await host.call('state')
  assert.equal(st.json.settings.scroll.main, 480, '右侧滚动位置要落到 settings.scroll.main')
  assert.equal(st.json.settings.scroll.tree, 120, '左栏滚动位置也要落盘（两个容器各自记）')
  assert.ok(
    fetchStub.calls.some((c) => c.url === 'resource-nav/settings' && c.body && c.body.scroll),
    '确实走了 settings 接口',
  )
  view.unmount()

  // 重开：新容器初始是 0，恢复后应该被设回原处
  const view2 = render(Panel)
  await settle()
  view2.rerender()
  await settle()
  const body2 = MR.byClass(view2.tree, 'rnv-body')[0]
  assert.equal(body2.scrollTop, 480, '重开面板要滚回上次的位置')
  assert.equal(MR.byClass(view2.tree, 'rnv-tree')[0].scrollTop, 120, '左栏也要滚回原处')
  view2.unmount()
})

test('退出时开着的编辑框，重开面板还在（按 id 找回同一条）', async () => {
  const { Panel, host } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'url', title: '某页面', target: 'https://example.com/a' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  // 右键 → 编辑。右键盘点比「找行内那个改按钮」稳：卡片视图里没有它。
  MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'contextmenu', { clientX: 40, clientY: 40 })
  await settle()
  view.rerender()
  await settle()
  MR.fire(MR.byText(view.tree, '✎ 编辑').filter((n) => n.type === 'button')[0], 'click')
  await settle()
  view.rerender()
  await settle()
  assert.equal(MR.byClass(view.tree, 'rnv-dialog').length, 1, '编辑框开着')

  const st = await host.call('state')
  assert.equal(st.json.settings.openPanel && st.json.settings.openPanel.kind, 'item')
  view.unmount()

  const view2 = render(Panel)
  await settle()
  view2.rerender()
  await settle()
  assert.equal(MR.byClass(view2.tree, 'rnv-dialog').length, 1, '重开面板时编辑框应该还在')
  assert.match(MR.textOf(view2.tree), /某页面/, '打开的是同一条')
  view2.unmount()
})

test('关掉编辑框后存档要清空，否则下次进来又弹出来', async () => {
  const { Panel, host } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'url', title: '某页面', target: 'https://example.com/b' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  MR.fire(MR.byClass(view.tree, 'rnv-card')[0], 'contextmenu', { clientX: 40, clientY: 40 })
  await settle()
  view.rerender()
  await settle()
  MR.fire(MR.byText(view.tree, '✎ 编辑').filter((n) => n.type === 'button')[0], 'click')
  await settle()
  assert.ok((await host.call('state')).json.settings.openPanel, '先确认已经记上了')

  view.rerender()
  await settle()
  MR.fire(MR.byTag(view.tree, 'button').find((b) => MR.textOf(b) === '取消'), 'click')
  await settle()
  view.rerender()
  await settle()
  assert.equal((await host.call('state')).json.settings.openPanel, null, '关掉要清空')
  view.unmount()
})

test('存档里记的那条被删了：不硬弹一个空编辑框', async () => {
  const { Panel, host } = await boot()
  // 库里还得**有别的东西**，否则「不过滤 id 就随便抓一条」这个 bug 抓不出来：
  // 库里空着的时候 s.items[0] 本来就是 undefined，退化成一样的结果。
  await host.call('item', { method: 'POST', body: { type: 'url', title: '不相干的邻居', target: 'https://example.com/neighbor' } })
  const made = await host.call('item', { method: 'POST', body: { type: 'url', title: '会消失的', target: 'https://example.com/c' } })
  const iid = made.json.createdId
  await host.call('settings', { method: 'POST', body: { openPanel: { kind: 'item', itemId: iid } } })
  // 删掉它。host 侧也会顺手清 openPanel，这里再显式写一次，
  // 验的是**客户端**的兜底（别的窗口删的 / 从备份替换过整库）。
  await host.call('item', { method: 'POST', body: { id: iid, delete: true } })
  await host.call('settings', { method: 'POST', body: { openPanel: { kind: 'item', itemId: iid } } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  assert.equal(MR.byClass(view.tree, 'rnv-dialog').length, 0, '找不到那条就别弹，别的条目更不该顶上来')
  view.unmount()
})

test('编辑框实例被复用时不继承上一份的初始值：换个分组再点「＋ 添加」，下拉要跟着换', async () => {
  // 真机冒烟里抓到的：props.nodeId 已经是「冒烟归属组」的 id，分组下拉却
  // 停在「（最外层）」。根因不是传参错 —— 那个位置、那个组件类型都没变，
  // React 直接复用上一次的组件实例，而 useState 的初始值只在第一次挂载时
  // 算一次。修法是给挂载点加 key（换了对象就换实例）。
  //
  // 复现的关键是「实例真的被复用」：编辑器没关、位置没变，只是 editor 这个
  // state 换了对象。中途先点「取消」再打开是不算的 —— 那样组件已经卸载，
  // 本来就会重建，bug 也就不存在（第一版用例就是这么写的，变异验证没红）。
  const { Panel, host } = await boot()
  await host.call('node', { method: 'POST', body: { name: '乙组' } })
  const st = await host.call('state')
  const bId = st.json.nodes.find((n) => n.name === '乙组').id

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const groupSelOf = () => {
    const dlg = MR.byClass(view.tree, 'rnv-dialog')[0]
    if (!dlg) return null
    const selects = MR.findAll(dlg, (n) => n.type === 'select')
    return selects[1] ? selects[1].props.value : null
  }

  // 第一次：没选任何分组（selNode === '*'），点「＋ 添加」→ 默认「最外层」
  MR.fire(MR.byText(view.tree, '＋ 添加')[0], 'click', {})
  await settle()
  view.rerender()
  await settle()
  assert.equal(groupSelOf(), 'ROOT', '第一次打开：最外层')

  // 编辑器还开着，去左栏点「乙组」，再点一次「＋ 添加」。
  // 位置和组件类型都没变，只有 editor 这个 state 换了 —— 正是会复用实例的情形。
  const row = MR.findAll(view.tree, (n) => {
    const c = n.props && n.props.className
    return typeof c === 'string' && c.split(/\\s+/).indexOf('rnv-node') >= 0 && MR.textOf(n).includes('乙组')
  })[0]
  assert.ok(row, '左栏有乙组')
  MR.fire(row, 'click', {})
  await settle()
  view.rerender()
  await settle()

  MR.fire(MR.byText(view.tree, '＋ 添加')[0], 'click', {})
  await settle()
  view.rerender()
  await settle()

  assert.equal(groupSelOf(), bId, '换了分组再点添加，下拉必须跟着换 —— 不能继承上一个实例的初始值')
  view.unmount()
})

test('渲染过程中没有任何 console.error', async () => {
  const { Panel } = await boot()
  const errs = []
  const orig = console.error
  console.error = (...a) => errs.push(a.join(' '))
  try {
    const view = render(Panel)
    await settle()
    view.rerender()
    await settle()
    MR.fire(MR.byText(view.tree, '＋ 添加')[0], 'click')
    await settle()
    view.rerender()
    await settle()
    view.unmount()
  } finally {
    console.error = orig
  }
  assert.deepEqual(errs, [])
})

test('侧栏图标组件可渲染，且只返回一个节点', async () => {
  const { client } = await boot()
  const side = pickSidebar(client.captured, 'resource-nav')
  assert.ok(side)
  const v = MR.mount(MR.createElement(side.component, null))
  assert.ok(v.tree)
  assert.equal(MR.textOf(v.tree), '🧭')
  v.unmount()
})

/**
 * 这条测的是「测试工具本身」：mini-react 必须像真 React 一样，
 * 在 hook 数量变化时抛错（React #310）。
 *
 * 起因（真实事故）：键盘支持的 useEffect 一开始写在 `if (!s) return …` 早退之后。
 * 数据从 null 变成有值那一帧 hook 数量突然多 1 个，真 React 直接抛 #310，
 * 整个 main 槽位崩掉、面板根本不出现 —— 而当时 152 个用例全绿，因为
 * mini-react 只是按序号默默多建一个 hook。真机冒烟才发现。
 *
 * 所以这里反过来验：造一个故意犯这个错的组件，mini-react 必须报错，
 * 且错误信息要能让人看懂是「hook 数量变了」。
 */
test('mini-react 会像真 React 一样拦住「hook 数量变化」（#310 的等价校验）', async () => {
  let flag = false
  function Bad(props) {
    const [n, setN] = MR.useState(0)
    if (flag) {
      // 错在：这一帧多了一个 hook
      MR.useEffect(() => {}, [])
    }
    return MR.createElement('div', null, String(n))
  }

  const v = MR.mount(MR.createElement(Bad, null))
  assert.ok(v.tree)

  flag = true
  assert.throws(
    () => v.rerender(),
    /hook 数量变了.*上次 1 个.*这次 2 个.*#310/s,
    'hook 数量变化必须抛错，而不是默默多建一个',
  )
  v.unmount()
})

/* ───────────── 键盘：右键菜单和确认框不能只认鼠标 ───────────── */

/** 造一个假的菜单按钮节点，喂给 `document.querySelectorAll('.rnv-menu button')` */
function fakeBtn(label) {
  return {
    label,
    focused: false,
    clicked: 0,
    focus() {
      this.focused = true
      // 真浏览器里 focus 会改 document.activeElement；这里照做，
      // 否则上下键代码永远读到 null，测不出「在同一组按钮里轮转」。
      this.ownerDoc.activeElement = this
    },
    click() {
      this.clicked += 1
    },
    ownerDoc: null,
  }
}

async function openItemMenu(view, doc, title) {
  const card = MR.byClass(view.tree, 'rnv-card').find((c) => MR.textOf(c).includes(title))
  assert.ok(card, '要先能看见这张卡片：' + title)
  MR.fire(card, 'contextMenu', { clientX: 60, clientY: 80, preventDefault() {} })
  await settle()
  view.rerender()
  await settle()
  return MR.byClass(view.tree, 'rnv-menu')[0]
}

test('Esc 关掉右键菜单（键盘用户不能被困在浮层里）', async () => {
  const { Panel, host, doc } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://kbd.test', title: '键盘用例' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  assert.ok(await openItemMenu(view, doc, '键盘用例'))
  assert.equal(doc.__listenerCount('keydown'), 1, '面板要挂一个 document 级 keydown 监听')

  doc.__fire('keydown', { key: 'Escape' })
  await settle()
  view.rerender()
  await settle()

  assert.equal(MR.byClass(view.tree, 'rnv-menu').length, 0, 'Esc 之后菜单必须消失')
  view.unmount()
  assert.equal(doc.__listenerCount('keydown'), 0, '面板卸载要把监听一起摘掉，不能越积越多')
})

test('Esc 关确认框：遮罩压在最上层，所以它比菜单先关', async () => {
  const { Panel, host, doc } = await boot()
  const n = await host.call('node', { method: 'POST', body: { name: '要删的组' } })
  const nid = n.json.nodes.find((x) => x.name === '要删的组').id
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://x.com', nodeId: nid } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const row = MR.byClass(view.tree, 'rnv-node').find((r) => MR.textOf(r).includes('要删的组'))
  MR.fire(row, 'contextMenu', { clientX: 40, clientY: 200, preventDefault() {}, stopPropagation() {} })
  await settle()
  view.rerender()
  await settle()

  MR.fire(MR.byText(MR.byClass(view.tree, 'rnv-menu')[0], '✕ 删除分组')[0], 'click')
  await settle()
  view.rerender()
  await settle()
  assert.ok(MR.byClass(view.tree, 'rnv-confirm')[0], '先要有确认框')

  doc.__fire('keydown', { key: 'Escape' })
  await settle()
  view.rerender()
  await settle()

  assert.equal(MR.byClass(view.tree, 'rnv-confirm').length, 0, 'Esc 要能关掉确认框')
  // 菜单在点「删除分组」时就关了（这是设计），所以此时不该冒出菜单来
  assert.equal(MR.byClass(view.tree, 'rnv-menu').length, 0, 'Esc 关确认框时不能顺手把菜单又弹出来')
  view.unmount()
})

test('上下键在菜单项之间移动，回车执行当前项；没有焦点时回车走第一项', async () => {
  const { Panel, host, doc } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://kbd2.test', title: '键盘轮转' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  await openItemMenu(view, doc, '键盘轮转')

  const a = fakeBtn('打开')
  const b = fakeBtn('置顶')
  const c = fakeBtn('删除')
  for (const x of [a, b, c]) x.ownerDoc = doc
  doc.__setQuery('.rnv-menu button', [a, b, c])

  // 没有任何焦点时按↓ → 落到第一项
  doc.__fire('keydown', { key: 'ArrowDown', preventDefault() {} })
  assert.equal(a.focused, true, '第一次按↓应该落在第一项')
  assert.equal(doc.activeElement, a)

  doc.__fire('keydown', { key: 'ArrowDown', preventDefault() {} })
  assert.equal(b.focused, true, '再按↓到第二项')
  doc.__fire('keydown', { key: 'ArrowDown', preventDefault() {} })
  assert.equal(c.focused, true, '到第三项')
  doc.__fire('keydown', { key: 'ArrowDown', preventDefault() {} })
  assert.equal(a.focused, true, '最后一项再按↓要回到第一项（不能卡在末尾）')

  doc.__fire('keydown', { key: 'ArrowUp', preventDefault() {} })
  assert.equal(c.focused, true, '在第二项按↑应该回到第三项')

  doc.__fire('keydown', { key: 'Enter', preventDefault() {} })
  assert.equal(c.clicked, 1, '回车要执行当前有焦点的那一项')
  assert.equal(a.clicked, 0, '不能误执行第一项')

  // 焦点丢了（比如点了别处）→ 回车走第一项，而不是什么都不做
  doc.activeElement = null
  doc.__fire('keydown', { key: 'Enter', preventDefault() {} })
  assert.equal(a.clicked, 1, '没有焦点时回车兜底执行第一项')

  view.unmount()
  doc.__resetQuery()
})

test('菜单没开时按上下键/回车什么都不做（不能偷偷打开资源）', async () => {
  const { Panel, host, doc, fetchStub } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://idle.test', title: '没开菜单' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const opened = []
  const btn = fakeBtn('随便')
  btn.click = () => opened.push('clicked')
  btn.ownerDoc = doc
  doc.__setQuery('.rnv-menu button', [btn])

  const opensBefore = fetchStub.calls.filter((c) => c.url === 'resource-nav/open').length
  doc.__fire('keydown', { key: 'ArrowDown', preventDefault() {} })
  doc.__fire('keydown', { key: 'Enter', preventDefault() {} })
  await settle()

  assert.deepEqual(opened, [], '菜单没开时回车不能点到任何东西')
  assert.equal(btn.focused, false, '菜单没开时上下键不该动焦点')
  assert.equal(MR.byClass(view.tree, 'rnv-menu').length, 0, '也不能凭空弹出个菜单')
  assert.equal(
    fetchStub.calls.filter((c) => c.url === 'resource-nav/open').length,
    opensBefore,
    '乱按键盘不能顺手把资源打开',
  )
  view.unmount()
  doc.__resetQuery()
})

test('条目上的自定义图标会出现在卡片和列表行（填过就要看得见）', async () => {
  const { Panel, host } = await boot()
  const made = await host.call('item', {
    method: 'POST',
    body: { type: 'url', target: 'https://a.com', title: '带图标的', icon: '🚀' },
  })
  assert.equal(made.status, 200)

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  view.rerender()
  await settle()

  const card = MR.byClass(view.tree, 'rnv-card')[0]
  assert.ok(card, '卡片渲染出来了')
  assert.ok(MR.textOf(card).includes('🚀'), '卡片上用的是自己填的图标，不是类型默认字形')

  const toggle = MR.findAll(view.tree, (n) => n.type === 'button' && /列表|看板/.test(MR.textOf(n)))[0]
  MR.fire(toggle, 'click')
  await settle()
  view.rerender()
  await settle()

  const row = MR.byClass(view.tree, 'rnv-list')[0]
  assert.ok(MR.textOf(row).includes('🚀'), '列表行上也要有')
  view.unmount()
})

test('图标选择器：输入框能自己填，面板里能点常用（两条路都要通）', async () => {
  const { Panel } = await boot()
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  // 打开「添加」弹窗
  const addBtn = MR.findAll(view.tree, (n) => n.type === 'button' && /添加/.test(MR.textOf(n)))[0]
  MR.fire(addBtn, 'click')
  await settle()
  view.rerender()
  await settle()

  const mask = MR.byClass(view.tree, 'rnv-mask')[0]
  assert.ok(mask, '弹窗出来了')

  // 路一：直接在图标输入框里打一个字
  const iconInput = MR.byClass(mask, 'rnv-icon-input')[0]
  assert.ok(iconInput, '有图标输入框')
  MR.typeInto(iconInput, '🦊')
  await settle()
  view.rerender()
  await settle()

  assert.equal(MR.byClass(view.tree, 'rnv-mask')[0] && MR.byClass(view.tree, 'rnv-icon-input')[0].props.value, '🦊')

  // 路二：展开面板点一个预设
  const openBtn = MR.findAll(mask, (n) => n.type === 'button' && /选图标/.test(MR.textOf(n)))[0]
  assert.ok(openBtn, '有「选图标」按钮')
  MR.fire(openBtn, 'click')
  await settle()
  view.rerender()
  await settle()

  const panel = MR.byClass(view.tree, 'rnv-iconpanel')[0]
  assert.ok(panel, '展开出图标面板')
  const btns = MR.byClass(panel, 'rnv-iconbtn')
  assert.ok(btns.length > 10, '面板里有一批可点的图标')
  MR.fire(btns[0], 'click')
  await settle()
  view.rerender()
  await settle()

  assert.equal(MR.byClass(view.tree, 'rnv-icon-input')[0].props.value, MR.textOf(btns[0]), '点预设就填进输入框')
  view.unmount()
})

test('挑文件按钮在（但测试里不真弹对话框 —— 那要真人点）', async () => {
  const { Panel } = await boot()
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const addBtn = MR.findAll(view.tree, (n) => n.type === 'button' && /添加/.test(MR.textOf(n)))[0]
  MR.fire(addBtn, 'click')
  await settle()
  view.rerender()
  await settle()

  const mask = MR.byClass(view.tree, 'rnv-mask')[0]
  const labels = MR.findAll(mask, (n) => n.type === 'button').map((b) => MR.textOf(b))
  assert.ok(labels.some((t) => /挑文件/.test(t)), '有「挑文件」')
  assert.ok(labels.some((t) => /挑文件夹/.test(t)), '有「挑文件夹」')
  // 「这条资源是个应用」和「这条资源用某个应用打开」是两件事，必须分排 ——
  // 用户原话「下面一排挑选的话,应该是指我选择一个具体的文件/文件夹/应用/
  // 打开程序作为这条资源」，根因就是原来这两个混在一排。
  assert.ok(labels.some((t) => /挑应用/.test(t)), '有「挑应用」（这条资源本身是应用）')
  assert.ok(labels.some((t) => /挑打开程序/.test(t)), '有「挑打开程序」（这条资源本身是那个 exe）')

  // 上排 = 用哪个程序打开它（3 个），下排 = 这条资源是什么（4 个）。
  const rowOpener = MR.findAll(mask, (n) => n.props && n.props['data-testid'] === 'row-opener')[0]
  const rowTarget = MR.findAll(mask, (n) => n.props && n.props['data-testid'] === 'row-target')[0]
  assert.ok(rowOpener, '有两排按钮的上排')
  assert.ok(rowTarget, '有两排按钮的下排')
  const openerBtns = MR.findAll(rowOpener, (n) => n.type === 'button').map((b) => MR.textOf(b))
  const targetBtns = MR.findAll(rowTarget, (n) => n.type === 'button').map((b) => MR.textOf(b))
  assert.equal(openerBtns.length, 3, '上排 3 个：可选打开程序 / 用已安装的应用打开 / 指定程序目录打开：' + openerBtns.join(' | '))
  assert.ok(openerBtns.some((t) => /可选打开程序/.test(t)), '上排有「可选打开程序」')
  assert.ok(openerBtns.some((t) => /用已安装的应用打开/.test(t)), '上排有「用已安装的应用打开」')
  assert.ok(openerBtns.some((t) => /指定程序目录打开/.test(t)), '上排第 3 个是「指定程序目录打开」')
  assert.equal(targetBtns.length, 4, '下排 4 个：挑文件 / 挑文件夹 / 挑应用 / 挑打开程序：' + targetBtns.join(' | '))
  // 「挑打开程序」是下排的，绝不能又跑回上排 —— 那一混就是这次修的根因。
  assert.ok(!openerBtns.some((t) => /挑打开程序/.test(t)), '「挑打开程序」不许出现在上排')
  view.unmount()
})

test('挑到文件后类型自动跟着变（不再「选了还是上次那个类型」）', async () => {
  // 用户原话：「功能有点定义不明确，应该是选了之后明细就是对应类型吧」。
  //
  // 旧实现只按按钮改类型：点「挑文件」时保留原类型，于是在「网址」类型下
  // 挑了个本地 pdf，保存后类型还是 url，打开必然失败。
  // 现在类型由 host 判（它 stat 过真实路径）并在响应里带回来，界面直接用。
  const { Panel, host } = await boot()
  // 打桩 pick 路由：模拟用户在「选文件」对话框里挑了一个本地 pdf
  const realCall = host.call.bind(host)
  host.call = async (route, req) => {
    if (route === 'pick') {
      return { status: 200, json: { status: 'picked', path: 'D:\\文档\\说明书.pdf', type: 'file' } }
    }
    return realCall(route, req)
  }

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  MR.fire(MR.byText(view.tree, '＋ 添加')[0], 'click')
  await settle()
  view.rerender()
  await settle()

  // 默认类型是「网址」，此时去挑文件
  const dialog = MR.byClass(view.tree, 'rnv-dialog')[0]
  const typeSel = MR.byTag(dialog, 'select')[0]
  assert.equal(typeSel.props.value, 'url', '一开始是网址')

  MR.fire(MR.byText(view.tree, '📂 挑文件')[0], 'click')
  await settle()
  await settle()
  view.rerender()
  await settle()

  const after = MR.byClass(view.tree, 'rnv-dialog')[0]
  const sel2 = MR.byTag(after, 'select')[0]
  assert.equal(sel2.props.value, 'file', '挑完文件，类型要变成「文件」')

  // 目标路径也跟着填好，标题顺手填上文件名
  const inputs = MR.byTag(after, 'input')
  const targetInput = inputs.find((i) => i.props.value === 'D:\\文档\\说明书.pdf')
  assert.ok(targetInput, '目标要填成挑到的路径')
  assert.ok(MR.textOf(after).includes('说明书.pdf') || inputs.some((i) => String(i.props.value).includes('说明书.pdf')),
    '标题顺手填上文件名')
  view.unmount()
})

test('挑到文件夹后类型变成「文件夹」，挑到 exe 变成「应用」', async () => {
  const { Panel, host } = await boot()
  const cases = [
    { kind: 'folder', path: 'D:\\workspace', type: 'folder', btn: '📁 挑文件夹', expect: 'folder' },
    // 「挑应用」已经改成从已安装应用清单点选，不再弹文件对话框；
    // 「自己找 exe」这条路留给了下排的「挑打开程序」。
    { kind: 'app', path: 'C:\\Windows\\System32\\notepad.exe', type: 'app', btn: '🔧 挑打开程序', expect: 'app' },
  ]
  for (const c of cases) {
    let want = c
    const realCall = host.call.bind(host)
    host.call = async (route, req) => {
      if (route === 'pick') return { status: 200, json: { status: 'picked', path: want.path, type: want.type } }
      return realCall(route, req)
    }
    const view = render(Panel)
    await settle()
    view.rerender()
    await settle()
    MR.fire(MR.byText(view.tree, '＋ 添加')[0], 'click')
    await settle()
    view.rerender()
    await settle()
    MR.fire(MR.byText(view.tree, c.btn)[0], 'click')
    await settle()
    await settle()
    view.rerender()
    await settle()
    const dialog = MR.byClass(view.tree, 'rnv-dialog')[0]
    assert.equal(MR.byTag(dialog, 'select')[0].props.value, c.expect, c.btn + ' 之后类型要是 ' + c.expect)
    view.unmount()
    host.call = realCall
  }
})

test('标签也能点已用过的：不用背拼写，和图标/打开程序是同一套思路', async () => {
  const { Panel, host } = await boot()
  // 先造两条带标签的，让库里「已用过」有东西
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://a.com', title: '甲', tags: ['开发', '参考'] } })
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://b.com', title: '乙', tags: ['工作区'] } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  // 打开「添加」对话框
  const addBtn = MR.byText(view.tree, '＋ 添加')[0]
  assert.ok(addBtn, '找不到「＋ 添加」按钮')
  MR.fire(addBtn, 'click', {})
  await settle()
  view.rerender()
  await settle()

  const chips = MR.byClass(view.tree, 'rnv-tagpick')[0]
  assert.ok(chips, '编辑对话框里该有「库里用过的」标签区')
  const labels = MR.textOf(chips)
  assert.ok(/开发/.test(labels) && /参考/.test(labels) && /工作区/.test(labels), '三个已用过的标签都要列出来，实际：' + labels)

  // 点「开发」一下，标签框里就该多一个
  const devChip = MR.byText(chips, '#开发')[0]
  assert.ok(devChip, '找不到「#开发」这个可点的标签')
  MR.fire(devChip, 'click', {})
  await settle()
  view.rerender()
  await settle()

  // 点过的从候选里消失（已经在用的不用再列一遍）
  const chips2 = MR.byClass(view.tree, 'rnv-tagpick')[0]
  const labels2 = chips2 ? MR.textOf(chips2) : ''
  assert.ok(!/#开发/.test(labels2), '已经加进来的标签不该还挂在候选里，实际：' + labels2)

  view.unmount()
})

/* -------- 排序：手动顺序 / 最近打开 -------- */

test('排序按钮：切到「最近打开」后打开次数多的排前面，切回来又按手动顺序', async () => {
  const { Panel, host } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'text', target: '常驻目录', title: '常驻' } })
  const b = await host.call('item', { method: 'POST', body: { type: 'text', target: '临时链接', title: '临时' } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  const before = MR.byClass(view.tree, 'rnv-card').map((c) => MR.textOf(c))
  assert.ok(before[0].includes('常驻'), '默认按手动顺序：先加的在前面，实际：' + before.join(' | '))

  // 让「临时」被打开过 3 次（直接改存档，绕开真去启动进程）
  const st = await host.call('state')
  const temp = st.json.items.find((x) => x.target === '临时链接')
  await host.call('item', {
    method: 'POST',
    body: { id: temp.id, openCount: 3, lastOpenedAt: new Date().toISOString() },
  })
  void b

  const sortBtn = MR.byText(view.tree, '⇅ 手动顺序')[0]
  assert.ok(sortBtn, '顶栏要有排序按钮')
  MR.fire(sortBtn, 'click', {})
  await settle()
  view.rerender()
  await settle()
  await settle()
  view.rerender()
  await settle()

  const after = MR.byClass(view.tree, 'rnv-card').map((c) => MR.textOf(c))
  assert.ok(after[0].includes('临时'), '打开过 3 次的那条要排到最前，实际：' + after.join(' | '))
  assert.ok(MR.byText(view.tree, '🕘 最近打开').length > 0, '按钮文字要跟着变')

  MR.fire(MR.byText(view.tree, '🕘 最近打开')[0], 'click', {})
  await settle()
  view.rerender()
  await settle()
  await settle()
  view.rerender()
  await settle()
  const back = MR.byClass(view.tree, 'rnv-card').map((c) => MR.textOf(c))
  assert.ok(back[0].includes('常驻'), '切回来又该按手动顺序，实际：' + back.join(' | '))
  view.unmount()
})

test('排序偏好写进存档：重开面板还是「最近打开」', async () => {
  const { Panel, host } = await boot()
  await host.call('settings', { method: 'POST', body: { sort: 'recent' } })
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  assert.ok(MR.byText(view.tree, '🕘 最近打开').length > 0, '读档时排序按钮就该是「最近打开」态')
  view.unmount()
})

/* -------- 查重 -------- */

/** 打开「＋ 添加」并填好类型和目标 */
async function openAddDialog(view, target, type) {
  MR.fire(MR.byText(view.tree, '＋ 添加')[0], 'click', {})
  await settle()
  view.rerender()
  await settle()
  if (type) {
    // 默认类型是「网址」，测文件夹/文件撞车得先把下拉切过去
    const sel = MR.byTag(MR.byClass(view.tree, 'rnv-dialog')[0], 'select')[0]
    MR.fire(sel, 'change', { value: type })
    await settle()
    view.rerender()
    await settle()
  }
  const dialog = MR.byClass(view.tree, 'rnv-dialog')[0]
  const inputs = MR.byTag(dialog, 'input')
  MR.typeInto(inputs[0], target)
  await settle()
  view.rerender()
  await settle()
}

async function clickSave(view) {
  const d = MR.byClass(view.tree, 'rnv-dialog')[0]
  MR.fire(MR.byText(d, '保存')[0], 'click', {})
  await settle()
  view.rerender()
  await settle()
  await settle()
  view.rerender()
  await settle()
}

test('撞车：同一个文件夹再存一次 → 弹出提示，库里仍是 1 条', async () => {
  const { Panel, host } = await boot()
  const g = await host.call('node', { method: 'POST', body: { name: '项目' } })
  const nodeId = g.json.nodes[0].id
  await host.call('item', { method: 'POST', body: { type: 'folder', target: 'D:\\work\\proj', title: '工程目录', nodeId } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  await openAddDialog(view, 'D:\\work\\proj', 'folder')
  await clickSave(view)

  const dup = MR.byClass(view.tree, 'rnv-dup')[0]
  assert.ok(dup, '要出现撞车提示，而不是默默存下去或者只报一行红字')
  const text = MR.textOf(dup)
  assert.ok(/已经有一条/.test(text), '文案要说明是重复，实际：' + text)
  assert.ok(text.includes('工程目录'), '要告诉用户撞的是哪条，实际：' + text)
  assert.ok(text.includes('项目'), '要告诉用户它已经在哪个分组，实际：' + text)

  assert.ok(MR.byClass(view.tree, 'rnv-dialog').length > 0, '撞车时对话框要留着，别替用户决定')
  assert.equal((await host.call('state')).json.items.length, 1, '被拦住了，库里不能多一条')
  view.unmount()
})

test('撞车提示里点「还是再存一条」：这次真的存进去，变成两条', async () => {
  const { Panel, host } = await boot()
  await host.call('item', { method: 'POST', body: { type: 'folder', target: 'D:\\work\\proj', title: '工程目录' } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  await openAddDialog(view, 'D:\\work\\proj', 'folder')
  await clickSave(view)

  const again = MR.byText(MR.byClass(view.tree, 'rnv-dup')[0], '还是再存一条')[0]
  assert.ok(again, '撞车面板上要有「还是再存一条」这个出口')
  MR.fire(again, 'click', {})
  await settle()
  view.rerender()
  await settle()
  await settle()
  view.rerender()
  await settle()

  assert.equal((await host.call('state')).json.items.length, 2, '用户明确要存第二份，就该存进去')
  assert.equal(MR.byClass(view.tree, 'rnv-dialog').length, 0, '存成功后对话框关掉')
  view.unmount()
})

test('撞车提示里点「去看看那条」：关掉编辑器并跳到它所在的分组', async () => {
  const { Panel, host } = await boot()
  const g = await host.call('node', { method: 'POST', body: { name: '协议' } })
  const nodeId = g.json.nodes[0].id
  await host.call('item', { method: 'POST', body: { type: 'file', target: 'D:\\a.pdf', title: '合同', nodeId } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  await openAddDialog(view, 'D:\\a.pdf', 'file')
  await clickSave(view)

  const go = MR.byText(MR.byClass(view.tree, 'rnv-dup')[0], '去看看那条')[0]
  assert.ok(go, '撞车面板上要有「去看看那条」')
  MR.fire(go, 'click', {})
  await settle()
  view.rerender()
  await settle()
  await settle()
  view.rerender()
  await settle()

  assert.equal(MR.byClass(view.tree, 'rnv-dialog').length, 0, '点「去看看」要关掉编辑器')
  const cards = MR.byClass(view.tree, 'rnv-card')
  assert.equal(cards.length, 1, '跳过去之后只看得到那一条（分组筛选生效了）')
  assert.ok(MR.textOf(cards[0]).includes('合同'))
  view.unmount()
})

/**
 * 「全部资源」视图里混了好几组，以前直接禁用拖拽（连 draggable 都不挂），
 * 用户看到状态行那句「拖拽排序不可用」就以为明细分根本不能排序。
 * 现在任何视图都能拖：同层换位置走 reorder，落到别的组的条目上就移过去。
 */
test('混了多个分组的「全部资源」里，明细也能拖，而且落到别组的条目上就移过去', async () => {
  const { Panel, host, fetchStub } = await boot()
  const g = await host.call('node', { method: 'POST', body: { name: '乙组' } })
  const nodeId = g.json.nodes[0].id
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://top.com', title: '散落的' } })
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://in.com', title: '组内的', nodeId } })

  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  const cardOf = (title) =>
    MR.findAll(view.tree, (n) => {
      const c = n.props && n.props.className
      return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-card') >= 0 && MR.textOf(n).includes(title)
    })[0]

  assert.equal(cardOf('散落的').props.draggable, 'true', '混多组的视图里也要能拖')
  assert.equal(cardOf('组内的').props.draggable, 'true')

  const dt = { effectAllowed: '', dropEffect: '', setData() {}, getData: () => '' }
  MR.fire(cardOf('散落的'), 'dragstart', { dataTransfer: dt })
  await settle()
  view.rerender()
  await settle()
  MR.fire(cardOf('组内的'), 'dragover', { dataTransfer: dt })
  await settle()
  MR.fire(cardOf('组内的'), 'drop', { dataTransfer: dt })
  await settle()

  const moved = fetchStub.calls.filter((c) => c.url === 'resource-nav/item/move')
  const reordered = fetchStub.calls.filter((c) => c.url === 'resource-nav/item/reorder')
  assert.equal(moved.length, 1, '跨组拖动要走 item/move')
  assert.equal(reordered.length, 0, '跨组拖动不能当成同层排序')
  assert.equal(moved[0].body.nodeId, nodeId, '移到了目标条目所在的分组')
  view.unmount()
})

/**
 * 用户原话：「新增编辑明细的时候不能选分组」。
 * 表单里确实不给选（只有一句只读的「放进哪个分组」），
 * 但得把「会进哪一组」显式写出来，否则在某个分组里点「＋ 添加」
 * 新条目会默默归到那一组，用户看不出来还以为分组是随机的。
 */
test('新增明细：分组可以直接选，默认落在当前点进来的那一组', async () => {
  const { Panel, host } = await boot({ empty: true })
  const g = await host.call('node', { method: 'POST', body: { name: '开发' } })
  const nodeId = g.json.nodes[0].id
  const g2 = await host.call('node', { method: 'POST', body: { name: '资料' } })
  const nodeId2 = g2.json.nodes[1].id
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()

  // 点左栏「开发」分组，再点「＋ 添加」：默认进这一组
  const row = MR.findAll(view.tree, (n) => {
    const c = n.props && n.props.className
    return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-node') >= 0 && MR.textOf(n).includes('开发')
  })[0]
  MR.fire(row, 'click', {})
  await settle()
  view.rerender()
  await settle()

  const addBtn = MR.byText(view.tree, '＋ 添加')[0]
  MR.fire(addBtn, 'click', {})
  await settle()
  view.rerender()
  await settle()

  const dialog = MR.byClass(view.tree, 'rnv-dialog')[0]
  assert.ok(dialog, '要弹出编辑器')

  // 分组选择器：默认值是「在哪一组添加就进哪一组」
  const selects = MR.findAll(dialog, (n) => n.type === 'select')
  assert.equal(selects.length, 2, '表单里有两个下拉：类型 + 分组')
  const groupSel = selects[1]
  assert.equal(groupSel.props.value, nodeId, '默认应该是点进来的那个分组')
  // 选项里要有「最外层」和两个真实分组
  const opts = MR.findAll(groupSel, (n) => n.type === 'option')
  assert.equal(opts.length, 3, '「最外层」+ 开发 + 资料')
  assert.equal(opts[0].props.value, 'ROOT', '第一个选项是最外层')

  // 选另一个分组，保存后条目应该真的落在那儿
  MR.fire(groupSel, 'change', { value: nodeId2 })
  await settle()
  view.rerender()
  await settle()

  const targetInput = MR.findAll(dialog, (n) => n.type === 'input')[0]
  MR.typeInto(targetInput, 'https://moved.com')
  await settle()
  MR.fire(MR.byText(view.tree, '保存')[0], 'click')
  await settle()
  await settle()

  const state = (await host.call('state')).json
  const created = state.items.find((it) => it.target === 'https://moved.com')
  assert.ok(created, '条目要存下来')
  assert.equal(created.nodeId, nodeId2, '要进用户选的那个分组，不是点进来时的那个')
  view.unmount()
})


// ================= 多选 / 批量删除 =================
// 这几条守的是「多选模式里左键不能还去打开程序」和「连选按看得见的顺序算」。
// 都是真机上看过一遍才写得出来的：单看代码会以为 data-sel 加上就完事了。

/** 造一个有多条资源的库，返回 Panel 与 view（已渲染完） */
async function bootWithItems(n) {
  const { Panel, host, fetchStub, doc } = await boot()
  for (let i = 0; i < n; i++) {
    await host.call('item', { method: 'POST', body: { type: 'url', target: `https://s${i}.com`, title: `第${i}条` } })
  }
  const view = render(Panel)
  await settle()
  view.rerender()
  await settle()
  return { Panel, host, fetchStub, doc, view }
}

function cardOf(view, title) {
  return MR.findAll(view.tree, (x) => {
    const c = x.props && x.props.className
    return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-card') >= 0 && MR.textOf(x).includes(title)
  })[0]
}

function rowOf(view, title) {
  return MR.findAll(view.tree, (x) => {
    const c = x.props && x.props.className
    return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-row') >= 0 && MR.textOf(x).includes(title)
  })[0]
}

async function enterSel(view) {
  MR.fire(MR.byText(view.tree, '☑ 多选')[0], 'click')
  await settle()
  view.rerender()
  await settle()
}

test('多选模式：点卡片只勾选，绝不打开程序', async () => {
  const { host, fetchStub, view } = await bootWithItems(2)
  const before = (await host.call('state')).json.items.length
  await enterSel(view)

  const card = cardOf(view, '第0条')
  assert.equal(card.props['data-selmode'], '1', '卡片要知道现在在多选模式')
  MR.fire(card, 'click')
  await settle()
  view.rerender()
  await settle()

  assert.equal(cardOf(view, '第0条').props['data-sel'], '1', '勾上了')
  assert.ok(MR.textOf(view.tree).includes('已勾选 1 条'), '工具条要报数')
  // 最关键的一条：不许碰 open 接口
  assert.equal(
    fetchStub.calls.filter((c) => c.url === 'resource-nav/open').length,
    0,
    '多选模式里左键不许打开程序',
  )
  assert.equal((await host.call('state')).json.items.length, before, '也不能顺手删了')
  view.unmount()
})

test('多选模式：再点一下取消勾，数字跟着掉', async () => {
  const { view } = await bootWithItems(1)
  await enterSel(view)
  MR.fire(cardOf(view, '第0条'), 'click')
  await settle(); view.rerender(); await settle()
  assert.ok(MR.textOf(view.tree).includes('已勾选 1 条'))

  MR.fire(cardOf(view, '第0条'), 'click')
  await settle(); view.rerender(); await settle()
  assert.ok(MR.textOf(view.tree).includes('已勾选 0 条'), '再点一下要取消')
  view.unmount()
})

test('Shift 连选：把从锚点到这一条之间整段勾上', async () => {
  const { view } = await bootWithItems(5)
  await enterSel(view)

  MR.fire(cardOf(view, '第0条'), 'click')
  await settle(); view.rerender(); await settle()
  assert.ok(MR.textOf(view.tree).includes('已勾选 1 条'))

  MR.fire(cardOf(view, '第3条'), 'click', { shiftKey: true })
  await settle(); view.rerender(); await settle()
  assert.ok(MR.textOf(view.tree).includes('已勾选 4 条'), '锚点到落点之间整段都要勾上')
  assert.equal(cardOf(view, '第1条').props['data-sel'], '1', '中间那条也得勾')
  assert.equal(cardOf(view, '第2条').props['data-sel'], '1')
  assert.equal(cardOf(view, '第4条').props['data-sel'], '0', '范围外的不许勾')
  view.unmount()
})

test('全选只作用于当前看得见的那些，不把库里的别的也勾上', async () => {
  // 数据要在渲染之前就备好：左栏树是从 state 接口拉的，
  // 渲染完再建分组，界面上根本不会有那一行（测试会拿到 undefined 的节点）。
  const { Panel, host } = await boot()
  for (const h of ['a', 'b', 'c', 'd']) {
    await host.call('item', { method: 'POST', body: { type: 'url', target: `https://${h}.com`, title: `第${h}条` } })
  }
  const g = (await host.call('node', { method: 'POST', body: { name: '只有一条' } })).json.createdId
  const all = (await host.call('state')).json.items
  await host.call('item/move', { method: 'POST', body: { id: all[2].id, nodeId: g } })

  const view = render(Panel)
  await settle(); view.rerender(); await settle()
  await enterSel(view)

  const nodeRow = MR.findAll(view.tree, (x) => {
    const c = x.props && x.props.className
    return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-node') >= 0 && MR.textOf(x).includes('只有一条')
  })[0]
  assert.ok(nodeRow, '左栏要有那个分组')
  MR.fire(nodeRow, 'click')
  await settle(); view.rerender(); await settle()

  MR.fire(MR.byText(view.tree, '全选当前 1 条')[0], 'click')
  await settle(); view.rerender(); await settle()
  assert.ok(MR.textOf(view.tree).includes('已勾选 1 条'), '只勾看得见的那 1 条，不是库里 4 条')
  view.unmount()
})

/** 按 data-testid 找（mini-react 没有现成的） */
function byTestId(tree, id) {
  return MR.findAll(tree, (x) => x.props && x.props['data-testid'] === id)[0]
}

test('批量改标签：工具条入口 → 三个动作 → 一次请求改完整批', async () => {
  const { host, fetchStub, view } = await bootWithItems(3)
  await enterSel(view)
  MR.fire(cardOf(view, '第0条'), 'click')
  await settle(); view.rerender(); await settle()
  MR.fire(cardOf(view, '第2条'), 'click')
  await settle(); view.rerender(); await settle()

  const entry = MR.byText(view.tree, '🏷 改标签')[0]
  assert.ok(entry, '多选工具条上要有批量改标签的入口')
  assert.equal(entry.props.disabled, false, '勾了东西就该能点')
  MR.fire(entry, 'click')
  await settle(); view.rerender(); await settle()

  const dlg = MR.byClass(view.tree, 'rnv-dialog')[0]
  assert.ok(dlg, '要弹对话框')
  assert.ok(MR.textOf(dlg).includes('批量改标签'), '标题要说清这是什么')

  // 默认是「加」—— 打标签最常见，而且它不会删掉任何东西
  const modes = MR.byClass(view.tree, 'rnv-set-row').filter((r) => r.props['data-kind'] === 'bulkmode')
  assert.equal(modes.length, 3, '加 / 去 / 统一改成 三档都在')
  assert.equal(modes[0].props['data-on'], '1', '默认选「加上这些标签」')

  MR.typeInto(byTestId(view.tree, 'bulk-tags-input'), '工作')
  await settle(); view.rerender(); await settle()

  MR.fire(byTestId(view.tree, 'bulk-tags-ok'), 'click')
  await settle(); await settle()

  const calls = fetchStub.calls.filter((c) => c.url === 'resource-nav/item/bulk')
  assert.equal(calls.length, 1, '一次请求改完整批，不是循环改')
  assert.deepEqual(calls[0].body.ids.length, 2)
  assert.deepEqual(calls[0].body.tagsAdd, ['工作'], '默认档走 tagsAdd')

  const after = (await host.call('state')).json
  assert.deepEqual(after.items.filter((it) => (it.tags || []).includes('工作')).length, 2)
  view.rerender(); await settle()
  assert.ok(!MR.byClass(view.tree, 'rnv-dialog').length, '改完要关掉对话框')
  view.unmount()
})

test('批量改标签：切到「统一改成」之后发的是 setTags，而且空输入也算数（= 全清掉）', async () => {
  const { host, fetchStub, view } = await bootWithItems(2)
  await enterSel(view)
  MR.fire(cardOf(view, '第0条'), 'click')
  await settle(); view.rerender(); await settle()

  MR.fire(MR.byText(view.tree, '🏷 改标签')[0], 'click')
  await settle(); view.rerender(); await settle()

  const modes = MR.byClass(view.tree, 'rnv-set-row').filter((r) => r.props['data-kind'] === 'bulkmode')
  MR.fire(modes[2], 'click')
  await settle(); view.rerender(); await settle()

  // 「统一改成空」是合法操作，所以按钮不许禁
  const ok = byTestId(view.tree, 'bulk-tags-ok')
  assert.equal(ok.props.disabled, false, '统一改成空 = 清空标签，这是合法操作')
  MR.fire(ok, 'click')
  await settle(); await settle()

  const calls = fetchStub.calls.filter((c) => c.url === 'resource-nav/item/bulk')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body.setTags, [], '空输入就是 setTags: []')
  assert.equal(calls[0].body.tagsAdd, undefined)
  const after = (await host.call('state')).json
  assert.deepEqual(after.items[0].tags, [])
  view.unmount()
})

test('旧宿主没有这条路由：说清楚「要退出 DSH 再打开」，别让人以为按钮坏了', async () => {
  // 路由表在 DSH 启动时固定，客户端能热装载、host 不能 ——
  // 所以「改标签失败：没有这个接口：item/bulk」会反复出现。
  // 这句提示是给人看的，必须直接说怎么办。
  const { Panel, host, fetchStub } = await boot({ staleRoutes: ['item/bulk'] })
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://stale.com', title: '旧宿主' } })
  const view = render(Panel)
  await settle(); view.rerender(); await settle()

  await enterSel(view)
  MR.fire(cardOf(view, '旧宿主'), 'click')
  await settle(); view.rerender(); await settle()
  MR.fire(MR.byText(view.tree, '🏷 改标签')[0], 'click')
  await settle(); view.rerender(); await settle()
  MR.typeInto(byTestId(view.tree, 'bulk-tags-input'), '工作')
  await settle(); view.rerender(); await settle()
  MR.fire(byTestId(view.tree, 'bulk-tags-ok'), 'click')
  await settle(); await settle()

  const toast = MR.byClass(view.tree, 'rnv-toast')[0]
  assert.ok(toast, '要有提示')
  const text = MR.textOf(toast)
  assert.ok(/退出 DSH/.test(text), '要告诉用户怎么解决：退出 DSH 再打开。实际：' + text)
  assert.ok(!/没有这个接口/.test(text), '不要把后端那句中英混杂的错误原文顶到脸上。实际：' + text)

  // 数据确实没动 —— 失败就是失败，不能假装成功
  const after = (await host.call('state')).json
  assert.deepEqual(after.items[0].tags, [], '没连上的时候一个字节都不该改')
  view.unmount()
})

test('批量移动：单选的树能选到任意层级，移完一次请求搞定', async () => {
  // 分组要在 mount 之前建：客户端那份 state 是首帧拉的，
  // 之后直接调 host 建组它不知道，对话框里的树会是空的。
  const { Panel, host, fetchStub } = await boot()
  const pid = (await host.call('node', { method: 'POST', body: { name: '收件箱' } })).json.createdId
  const kid = (await host.call('node', { method: 'POST', body: { name: '子层', parentId: pid } })).json.createdId
  for (let i = 0; i < 2; i++) {
    await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://m' + i + '.com', title: '第' + i + '条' } })
  }
  const view = render(Panel)
  await settle(); view.rerender(); await settle()

  await enterSel(view)
  MR.fire(cardOf(view, '第0条'), 'click')
  await settle(); view.rerender(); await settle()
  MR.fire(cardOf(view, '第1条'), 'click')
  await settle(); view.rerender(); await settle()

  MR.fire(MR.byText(view.tree, '📁 移到分组')[0], 'click')
  await settle(); view.rerender(); await settle()
  assert.ok(MR.byClass(view.tree, 'rnv-dialog-title').some((x) => MR.textOf(x).includes('移到哪个分组')), '对话框标题要说清是移动')

  // 选到子分组（不是只到父分组就完事）
  const target = MR.findAll(view.tree, (x) => x.props && String(x.props['data-depth']) === '1' && MR.textOf(x).includes('子层'))[0]
  assert.ok(target, '单选树要能点到第二层')
  MR.fire(target, 'click')
  await settle(); view.rerender(); await settle()

  MR.fire(byTestId(view.tree, 'bulk-move-ok'), 'click')
  await settle(); await settle()

  const calls = fetchStub.calls.filter((c) => c.url === 'resource-nav/item/bulk')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.ids.length, 2)
  assert.equal(calls[0].body.nodeId, kid, '要落到我选的那一层，不是父层')
  const after = (await host.call('state')).json
  assert.equal(after.items.filter((it) => it.nodeId === kid).length, 2)
  view.unmount()
})

test('批量按钮：一条都没勾时是禁用的', async () => {
  const { view } = await bootWithItems(1)
  await enterSel(view)
  for (const label of ['🏷 改标签', '📁 移到分组']) {
    const b = MR.byText(view.tree, label)[0]
    assert.ok(b, label + ' 要在工具条上')
    assert.equal(b.props.disabled, true, label + ' 没勾选时要禁用')
  }
  view.unmount()
})

test('右栏按子分组分段：段首写分组名，本层那段标「本层」', async () => {
  const { Panel, host } = await boot()
  const pid = (await host.call('node', { method: 'POST', body: { name: '父组' } })).json.createdId
  const kid = (await host.call('node', { method: 'POST', body: { name: '子组', parentId: pid } })).json.createdId
  // 第三层是故意的：只递归一层的写法在两层树上完全看不出区别
  const grand = (await host.call('node', { method: 'POST', body: { name: '孙组', parentId: kid } })).json.createdId
  await host.call('item', { method: 'POST', body: { type: 'text', title: '父级里的', target: '父级正文', nodeId: pid } })
  await host.call('item', { method: 'POST', body: { type: 'text', title: '子级里的', target: '子级正文', nodeId: kid } })
  await host.call('item', { method: 'POST', body: { type: 'text', title: '孙级里的', target: '孙级正文', nodeId: grand } })

  // 建完再 mount：左栏那棵树用的是 useMemo，rerender 看不到刚建的组
  const view = render(Panel)
  await settle(); view.rerender(); await settle()

  // 点左栏那一行。注意不能点 .rnv-node-name —— 那只是个 span，
  // 选中态挂在祖先 .rnv-node 的 onClick 上（真机上点名字能选中是因为冒泡）。
  const node = MR.findAll(view.tree, (x) => {
    const c = x.props && x.props.className
    return typeof c === 'string' && c.split(/\s+/).indexOf('rnv-node') >= 0 && MR.textOf(x).includes('父组')
  })[0]
  assert.ok(node, '左栏要有这个分组')
  MR.fire(node, 'click')
  await settle(); view.rerender(); await settle()

  const heads = MR.byClass(view.tree, 'rnv-flowhead')
  assert.equal(heads.length, 3, '父级 + 子级 + 孙级，三层都要各占一段')
  const texts = heads.map((x) => MR.textOf(x).replace(/\s+/g, ''))
  assert.ok(texts[0].includes('父组') && texts[0].includes('本层'), '父级那段要标「本层」：' + texts[0])
  assert.ok(texts[1].includes('子组') && !texts[1].includes('本层'), '子级那段不标本层：' + texts[1])
  assert.ok(texts[2].includes('孙组'), '孙级也要有自己的段')
  assert.equal(heads[0].props['data-own'], '1')
  assert.equal(heads[1].props['data-own'], '0')
  // 层级要用缩进写出来，而不是全压在同一层
  assert.deepEqual(heads.map((x) => String(x.props['data-depth'])), ['0', '1', '2'])

  // 每段自己的卡片跟着自己的段走 —— 不能把几段混在同一个 board 里
  const secs = MR.byClass(view.tree, 'rnv-flowsec')
  assert.equal(secs.length, 3)
  assert.ok(MR.textOf(secs[0]).includes('父级里的') && !MR.textOf(secs[0]).includes('子级里的'))
  assert.ok(MR.textOf(secs[1]).includes('子级里的') && !MR.textOf(secs[1]).includes('父级里的'))
  assert.ok(MR.textOf(secs[2]).includes('孙级里的'), '第三层的资源不能凭空消失')
  view.unmount()
})

test('平铺视图不长分组标题：全部资源 / 搜索命中都不分段', async () => {
  const { view } = await bootWithItems(2)
  // 首帧就是「全部资源」
  assert.equal(MR.byClass(view.tree, 'rnv-flowhead').length, 0, '全部资源不该出现段标题')
  // 也不能套上分段那层 .rnv-flow 壳：套了之后间距层级都变了，
  // 而且以后一旦手滑给「本层」加上标题，最常见那个视图就先变样了。
  assert.equal(MR.byClass(view.tree, 'rnv-flow').length, 0, '平铺视图不该套分段的壳')
  assert.ok(MR.byClass(view.tree, 'rnv-board').length > 0, '还是原来的网格')

  MR.typeInto(MR.byClass(view.tree, 'rnv-input')[0], '第0')
  await settle(); view.rerender(); await settle()
  assert.equal(MR.byClass(view.tree, 'rnv-flowhead').length, 0, '搜索结果也不该出现段标题')
  assert.equal(MR.byClass(view.tree, 'rnv-flow').length, 0, '搜索结果也不是分段视图')
  view.unmount()
})

test('批量删除：确认后一次请求删干净，并退出多选', async () => {
  const { host, fetchStub, view } = await bootWithItems(3)
  await enterSel(view)
  MR.fire(cardOf(view, '第0条'), 'click')
  await settle(); view.rerender(); await settle()
  MR.fire(cardOf(view, '第2条'), 'click')
  await settle(); view.rerender(); await settle()

  MR.fire(MR.byText(view.tree, '🗑 删除勾选的 2 条')[0], 'click')
  await settle(); view.rerender(); await settle()

  const ok = MR.byText(view.tree, '删除这 2 条')[0]
  assert.ok(ok, '要有确认按钮，而且要说清删几条')
  MR.fire(ok, 'click')
  await settle(); await settle()

  const batchCalls = fetchStub.calls.filter((c) => c.url === 'resource-nav/item/batch')
  assert.equal(batchCalls.length, 1, '一次批量请求，不是循环删')
  assert.equal(batchCalls[0].body.ids.length, 2)
  assert.equal((await host.call('state')).json.items.length, 1, '只剩没勾的那条')

  view.rerender()
  await settle()
  assert.ok(!MR.textOf(view.tree).includes('已勾选'), '删完要退出多选，别留着空工具条')
  view.unmount()
})

test('批量删除：一条都没勾时按钮是禁用的（不能空点一场）', async () => {
  const { view } = await bootWithItems(1)
  await enterSel(view)
  const btn = MR.byText(view.tree, '🗑 删除勾选的')[0]
  assert.ok(btn, '没勾的时候按钮文字不该带数字')
  assert.equal(btn.props.disabled, true, '要禁用')
  view.unmount()
})

// 这条守的是一类「代码全绿、界面瞎了」的 bug：批量删除按钮带着 data-danger，
// 而菜单里同一个属性是**实心红底白字**（.rnv-btn[data-danger="1"]{background:#e5484d;color:#fff}）。
// 工具条里只重置了 color、没重置 background，于是红底红字 —— 文字彻底看不见，
// 但 DOM 里按钮还在、还能点、单测全绿、冒烟里连点都点得到（.click() 不看颜色）。
// 只有真机截图才看得出来。现在用后代选择器把它限定在 .rnv-selbar 里，两条都保留。
test('批量删除按钮的样式不能跟菜单那条实心红打架（红底红字=文字看不见）', async () => {
  const css = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'client.js'), 'utf8')

  // 菜单里那条实心红还在（右键菜单要的）
  assert.match(css, /\.rnv-btn\[data-danger="1"\]\{background:#e5484d/, '菜单里的实心红删除项不能被顺手删掉')

  // 工具条里那条必须自己把背景还原掉，不能只改 color
  const m = css.match(/\.rnv-selbar \.rnv-btn\[data-danger="1"\]\{([^}]*)\}/)
  assert.ok(m, '工具条里的删除按钮要有自己的一条样式')
  assert.match(m[1], /background:transparent/, '背景必须显式还原，否则继承菜单那条的红底')
  assert.match(m[1], /color:#e5484d/, '字是红的')
  assert.doesNotMatch(m[1], /background:#e5484d/, '不能也是实心红底')
})

test('Esc 退出多选；确认框开着时 Esc 先关确认框', async () => {
  const { view, doc } = await bootWithItems(2)
  await enterSel(view)
  assert.ok(MR.textOf(view.tree).includes('全不选'))

  MR.fire(cardOf(view, '第0条'), 'click')
  await settle(); view.rerender(); await settle()
  MR.fire(MR.byText(view.tree, '🗑 删除勾选的 1 条')[0], 'click')
  await settle(); view.rerender(); await settle()
  assert.ok(MR.textOf(view.tree).includes('删除勾选的 1 条资源'), '确认框开着')

  // 第一次 Esc：只关确认框，多选模式还在
  doc.__fire('keydown', { key: 'Escape' })
  await settle(); view.rerender(); await settle()
  assert.ok(MR.textOf(view.tree).includes('全不选'), '多选模式不该被一起退掉')

  // 第二次 Esc：退出多选
  doc.__fire('keydown', { key: 'Escape' })
  await settle(); view.rerender(); await settle()
  assert.ok(!MR.textOf(view.tree).includes('全不选'), '这回该退出了')
  assert.ok(MR.textOf(view.tree).includes('☑ 多选'), '按钮文字回到入口态')
  view.unmount()
})

test('列表视图里同样能勾选', async () => {
  const { view } = await bootWithItems(2)
  MR.fire(MR.byText(view.tree, '▤ 列表')[0], 'click')
  await settle(); view.rerender(); await settle()

  await enterSel(view)

  const row = rowOf(view, '第0条')
  assert.ok(row, '列表行要在')
  assert.equal(row.props['data-selmode'], '1', '列表行也要进多选外观')
  MR.fire(row, 'click')
  await settle(); view.rerender(); await settle()
  assert.ok(MR.textOf(view.tree).includes('已勾选 1 条'), '列表行也能勾上')
  view.unmount()
})

/* -------- 查重复 -------- */

// 造一组真重复：后端平时会拦（409），所以第二条要 force —— 但历史书签导入
// 就是会进来好几份，查重接口要能兜住这种既成事实。
async function bootWithDup() {
  const { Panel, host, fetchStub, doc } = await boot()
  const g = (await host.call('node', { method: 'POST', body: { name: '甲组' } })).json.createdId
  const h2 = (await host.call('node', { method: 'POST', body: { name: '乙组' } })).json.createdId
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://dup.com', title: '重复的', nodeId: g } })
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://dup.com/', title: '重复的', nodeId: h2, force: true } })
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://only.com', title: '独一份' } })
  const view = render(Panel)
  await settle(); view.rerender(); await settle()
  return { Panel, host, fetchStub, doc, view, g, h2 }
}

async function openDup(view) {
  MR.fire(MR.byText(view.tree, '⇅ 导入/导出')[0], 'click')
  await settle(); view.rerender(); await settle()
  const btn = MR.byText(view.tree, '🔍 查重复…（同一个东西进了好几份）')[0]
  assert.ok(btn, '备份菜单里要有查重复入口')
  MR.fire(btn, 'click')
  await settle(); view.rerender(); await settle()
}

test('查重复：列出重复组，把每一条挂在哪个分组写清楚，默认一条都不勾', async () => {
  const { view } = await bootWithDup()
  await openDup(view)

  const groups = MR.byClass(view.tree, 'rnv-dupgroup')
  assert.equal(groups.length, 1, '只有 dup.com 那一组，独一份的不算')
  const text = MR.textOf(groups[0])
  assert.ok(text.includes('https://dup.com'), '要把重复的目标写出来：' + text)
  assert.ok(text.includes('2 份'), '要说清是几份')

  // 每一条都要标出它挂在哪个分组 —— 删重复时的判断依据是位置不是标题
  const items = MR.byClass(groups[0], 'rnv-dupitem')
  assert.equal(items.length, 2)
  const joined = items.map((x) => MR.textOf(x)).join(' | ')
  assert.ok(/甲组/.test(joined), '第一份要标出在「甲组」里：' + joined)
  assert.ok(/乙组/.test(joined), '第二份要标出在「乙组」里：' + joined)

  // 关键：默认不勾任何一条。一进来就有默认勾选、又是个删除框，太容易误删
  assert.equal(items.filter((x) => x.props['data-on'] === '1').length, 0, '默认一条都不勾')
  assert.equal(MR.byText(view.tree, '先勾几条').length, 1, '没勾时按钮要拦住')
  view.unmount()
})

test('查重复：标出「建议留这份」但绝不替用户勾上', async () => {
  const { view } = await bootWithDup()
  await openDup(view)
  const keep = MR.byClass(view.tree, 'rnv-dupkeep')
  assert.equal(keep.length, 1, '组里要给出一条建议')
  // 建议归建议：那一行也必须是没勾上的
  const keepRow = MR.findAll(view.tree, (x) => x.props && x.props['data-keep'] === '1')[0]
  assert.ok(keepRow, '建议保留的那一份要能认出来')
  assert.equal(keepRow.props['data-on'], '0', '建议保留 ≠ 已经勾上')
  view.unmount()
})

test('查重复：勾一条删一条，删的是勾的那条、留的是另一条', async () => {
  const { view, fetchStub, host } = await bootWithDup()
  await openDup(view)

  const items = MR.byClass(view.tree, 'rnv-dupitem')
  // 勾第二条（不是建议保留的那条）。真正的可点元素是里面那个 checkbox ——
  // label 上没有 onClick（点 label 靠浏览器原生把点击转给 input）
  const target = items.find((x) => x.props['data-keep'] !== '1')
  const box = MR.findAll(target.tree || target, (x) => x.props && x.props.type === 'checkbox')[0]
  assert.ok(box, '每一条里要有个真的 checkbox')
  MR.fire(box, 'change', { target: { checked: true } })
  await settle(); view.rerender(); await settle()
  assert.ok(MR.textOf(view.tree).includes('勾了 1 条'), '勾上之后要显示勾了几条')

  MR.fire(MR.byText(view.tree, '删除勾选的 1 条')[0], 'click')
  await settle(); view.rerender(); await settle()

  const calls = fetchStub.calls.filter((c) => c.url === 'resource-nav/item/batch')
  assert.equal(calls.length, 1, '要走批量删（一次请求一次落盘）')

  // 库里应该只剩一份 dup.com + 独一份的 only.com
  const st = (await host.call('state')).json
  assert.equal(st.items.length, 2)
  assert.equal(st.items.filter((x) => /dup\.com/.test(x.target)).length, 1, '重复的只剩一份')
})

test('查重复：删完自动重查，剩下的还有重复就继续列出来', async () => {
  const { Panel, host } = await boot()
  // 三条同一个目标：删一条之后还剩两条，对话框不能就这么变成空白
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://x.com', title: 'X1' } })
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://x.com', title: 'X2', force: true } })
  await host.call('item', { method: 'POST', body: { type: 'url', target: 'https://x.com', title: 'X3', force: true } })
  const v2 = render(Panel)
  await settle(); v2.rerender(); await settle()
  await openDup(v2)

  const items = MR.byClass(v2.tree, 'rnv-dupitem')
  assert.equal(items.length, 3)
  const victim = items.find((x) => x.props['data-keep'] !== '1')
  const vbox = MR.findAll(victim.tree || victim, (x) => x.props && x.props.type === 'checkbox')[0]
  assert.ok(vbox, '每一条里要有个真的 checkbox')
  MR.fire(vbox, 'change', { target: { checked: true } })
  await settle(); v2.rerender(); await settle()
  MR.fire(MR.byText(v2.tree, '删除勾选的 1 条')[0], 'click')
  await settle(); v2.rerender(); await settle()

  const after = MR.byClass(v2.tree, 'rnv-dupitem')
  assert.equal(after.length, 2, '删完要重新查一遍：还剩两条重复的要继续显示')
  v2.unmount()
})

test('查重复：没有重复时明确说「没有重复」，不是一片空白', async () => {
  const { view } = await bootWithItems(2)
  await openDup(view)
  const text = MR.textOf(view.tree)
  assert.ok(text.includes('没有重复'), '空状态要说话：' + text.slice(0, 200))
  assert.ok(text.includes('2 条资源'), '要顺带报一下库里一共多少条')
  view.unmount()
})
