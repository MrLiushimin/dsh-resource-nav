// 对话框里的「有内容、没滚动条、看不到」—— 这条钉住修法本身。
//
// 事故背景（真机上量出来的）：用户截图里，导入向导顶部那行「从 Chrome 的「用户3」…
// 读出 1135 条书签、119 个目录…」只露了半行，而底下几条清单（待建分组、冲突卡）
// 虽然里面有几百行，却既看不全也滚不动。
//
// 根因是 CSS 的 flex 挤压，不是内容没渲染：
//   `.rnv-dialog{…max-height:88%;overflow:auto;…display:flex;flex-direction:column}`
// flex 列的子项默认 `flex-shrink:1`。总内容超出 88% 以后，浏览器开始压缩子项，
// 而带 `max-height + overflow:auto` 的那几个清单被压到几十像素 —— **它自己的
// 滚动条也就跟着消失了**（滚动条属于那个盒子，盒子被压扁，滚动条就没地方露头）。
// 没 `overflow` 的说明文字（.rnv-hintline）更直接：压扁 = 截断，连滚动条都没有。
//
// 所以判据只能是「那几条不许被压缩」。这条测试很窄，但窄得有理由：
// 布局在单测里量不出来（mini-react 没有真布局），一旦有人为了省事把这行删掉，
// 800 多条断言里没有一条会红，只有真人打开对话框才看得见。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const SRC = path.join(root, 'dist', 'client.src.js')
const DIST = path.join(root, 'dist', 'client.js')

/** 把 `CSS = [ … ].join('\n')` 这一段的字面量拼起来，好按规则查。 */
function cssTextOf(file) {
  const text = fs.readFileSync(file, 'utf8')
  const start = text.indexOf('var CSS = [')
  assert.ok(start > 0, file + ' 里找不到 `var CSS = [`')
  const end = text.indexOf('].join(')
  assert.ok(end > start, file + ' 里找不到 `].join(`')
  const body = text.slice(start, end)
  const parts = []
  for (const m of body.matchAll(/'((?:[^'\\]|\\.)*)'/g)) parts.push(m[1].replace(/\\'/g, "'"))
  return parts.join('\n')
}

test('对话框直接子项不许被压缩（否则清单的滚动条会跟着盒子一起被压没）', () => {
  for (const file of [SRC, DIST]) {
    const css = cssTextOf(file)
    assert.ok(
      css.indexOf('.rnv-dialog>*{flex:0 0 auto}') >= 0,
      path.basename(file) + '：缺 `.rnv-dialog>*{flex:0 0 auto}`。' +
        '这条是「有内容、没滚动条、看不到」的唯一修法 —— 对话框是 flex 列 + max-height:88%，' +
        '子项默认 flex-shrink:1，会把带 overflow 的清单压成细条、把说明文字直接截断。',
    )
    // 反向也钉一下：对话框本身得是那个 flex 列 + 限高 + 自己可滚的形态。
    // 如果哪天改成 block 布局，上面那条的「不许压缩」就变成废话，得重新想。
    const dlg = /\.rnv-dialog\{([^}]*)\}/.exec(css)
    assert.ok(dlg, path.basename(file) + '：找不到 `.rnv-dialog{…}` 规则')
    for (const want of ['display:flex', 'flex-direction:column', 'max-height:', 'overflow:auto']) {
      assert.ok(dlg[1].indexOf(want) >= 0, '`.rnv-dialog` 少了 ' + want + '（改布局的话，对话框注释里那条理由要一起重写）')
    }
  }
})

test('那几条清单仍然保有自己的限高与滚动，不是靠「删掉 max-height」蒙混过去', () => {
  // 把 max-height 删掉，内容确实「看得到」了，代价是对话框被撑成几屏高、
  // 分组树把下面的按钮顶出屏幕。修法必须是「不压缩 + 各自滚」，不是「干脆不限高」。
  const css = cssTextOf(DIST)
  for (const cls of ['rnv-grouptree', 'rnv-explist', 'rnv-imp-conflicts', 'rnv-imp-nodes', 'rnv-imp-clearlist', 'rnv-set-list']) {
    const rule = new RegExp('\\.' + cls + '\\{([^}]*)\\}').exec(css)
    assert.ok(rule, '找不到 .' + cls + ' 的规则')
    assert.ok(rule[1].indexOf('max-height:') >= 0, '.' + cls + ' 少了 max-height：它会把对话框撑破')
    assert.ok(rule[1].indexOf('overflow:auto') >= 0, '.' + cls + ' 少了 overflow:auto：内容超了就没地方滚')
  }
})
