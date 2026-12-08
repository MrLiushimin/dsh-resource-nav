import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { buildBookmarksHtml } from '../src/core/browsers.js'
import { DICT_EN } from '../src/core/dict.js'
import { t, makeT, phrase, resolveLang, toLang } from '../src/core/i18n.js'

const root = path.resolve(import.meta.dirname, '..')

/** 字典里「客户端拿得到」的那一半：只有 `'中文': 'English',` 这种带引号的形状。 */
function quotedEntries() {
  const src = fs.readFileSync(path.join(root, 'src', 'core', 'dict.js'), 'utf8')
  const open = src.indexOf('export const DICT_EN = {')
  const close = src.indexOf('\n}', open)
  const body = src.slice(open, close)
  const out = []
  for (const m of body.matchAll(/\n\s*'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'\s*,/g)) {
    out.push([m[1].replace(/\\'/g, "'"), m[2].replace(/\\'/g, "'")])
  }
  return out
}

test('字典：没有重复键（同一条文案写两遍，改一处漏一处）', () => {
  const rows = quotedEntries()
  const seen = new Map()
  const dups = []
  for (const [k, v] of rows) {
    if (seen.has(k) && seen.get(k) !== v) dups.push(k + '：' + seen.get(k) + ' / ' + v)
    if (seen.has(k) && seen.get(k) === v) dups.push(k + '（完全重复）')
    seen.set(k, v)
  }
  assert.deepEqual(dups, [])
})

test('字典：不许有裸标识符键 —— 客户端只认带引号的，裸键会静默丢掉', () => {
  // `未授权: 'Not authorized',` 在 host 侧能查到，但 build-client.mjs 的解析器
  // 只认 `'中文': 'English',`。于是同一条文案在界面上永远中文，而 host 的报错是英文。
  // 这种错不会报，只会「看起来漏翻了」—— 所以钉死。
  const src = fs.readFileSync(path.join(root, 'src', 'core', 'dict.js'), 'utf8')
  const open = src.indexOf('export const DICT_EN = {')
  const body = src.slice(open, src.indexOf('\n}', open))
  const bare = body
    .split('\n')
    .map((line, i) => [i, line])
    .filter(([, line]) => /^\s*[A-Za-z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*\s*:\s*'/.test(line))
    .map(([i, line]) => i + ': ' + line.trim())
  assert.deepEqual(bare, [])
})

test('字典：客户端里每个 T(\'…\') 都翻得出来（漏一条就是界面上留着中文）', () => {
  const src = fs.readFileSync(path.join(root, 'dist', 'client.src.js'), 'utf8')
  const keys = new Set()
  for (const m of src.matchAll(/\bT\('((?:[^'\\]|\\.)*)'/g)) keys.add(m[1].replace(/\\'/g, "'"))
  assert.ok(keys.size > 300, '取不到 T() 的键，说明这个扫描没扫到东西（先确认写法没变）')

  const quoted = new Set(quotedEntries().map(([k]) => k))
  const missing = [...keys].filter((k) => !quoted.has(k))
  assert.deepEqual(missing, [], '这些文案不在字典里，英文界面会原样显示中文')
})

test('字典：产物里真的注入了（不是只有源码里有）', () => {
  const bundle = fs.readFileSync(path.join(root, 'dist', 'client.js'), 'utf8')
  assert.ok(!bundle.includes('__DICT_EN__'), '占位符没被替换 —— 客户端字典是空的')
  // 抽两条最容易漏的当探针：批量勾选那一组与默认分组那一条。
  for (const probe of ['Select all groups', 'Take none']) {
    assert.ok(bundle.includes(probe), '产物里找不到 ' + probe)
  }
})

test('buildBookmarksHtml：lang=en 时导出的文件里没有中文（那个文件是交给浏览器的）', () => {
  const state = {
    nodes: [{ id: 'n1', name: '开发', parentId: null, order: 0 }],
    items: [{ id: 'i1', type: 'url', title: 'GitHub', target: 'https://github.com', nodeId: 'n1', order: 0 }],
  }
  const zh = buildBookmarksHtml(state, {}).html
  assert.match(zh, /<H1>书签<\/H1>/)

  const en = buildBookmarksHtml(state, { lang: 'en' }).html
  assert.match(en, /<H1>Bookmarks<\/H1>/, '缺省根名字跟着语言走')
  assert.match(en, /Exported by dsh-resource-nav/)
  // 分组名是用户数据，**不许翻**：翻了就是把「开发」改成 Development。
  assert.match(en, /<DT><H3>开发<\/H3>/, '分组名是用户数据，不能被翻译')
  // 除了那条 H1 和开头注释，整份文件不该再有汉字。
  const withoutUserData = en.replace(/开发/g, '')
  assert.doesNotMatch(withoutUserData, /[\u4e00-\u9fa5]/, '英文导出里还留着中文')
})

test('语言解析：auto / zh / en 三档，脏值回落 auto', () => {
  assert.equal(resolveLang('auto', 'en'), 'en', 'auto 跟着系统')
  assert.equal(resolveLang('auto', 'zh'), 'zh')
  assert.equal(resolveLang('zh', 'en'), 'zh', '手选中文之后不再跟系统')
  assert.equal(resolveLang('en', 'zh'), 'en')
  assert.equal(resolveLang('fr', 'zh'), 'zh', '认不出的一律回落 auto 的行为')
  assert.equal(resolveLang(null, 'en'), 'en')
  assert.equal(toLang('zh-CN'), 'zh')
  assert.equal(toLang('en-US'), 'en')
})

test('t()：占位符按位置替换，翻不出来退回中文原文', () => {
  assert.equal(t('zh', '目标不能为空（文本类型除外）'), '目标不能为空（文本类型除外）')
  assert.match(t('en', '目标不能为空（文本类型除外）'), /Target cannot be empty/)
  assert.equal(t('en', '这条根本没收录'), '这条根本没收录', '字典没有就回中文，别露出键名')
  const tr = makeT('en')
  assert.match(tr('图片太大（{0} KB，上限 {1} KB）', [900, 500]), /900 KB.*500 KB/)
  assert.equal(Object.prototype.hasOwnProperty.call(DICT_EN, '图片太大（{0} KB，上限 {1} KB）'), true)
})

test('phrase()：拼出来的句子也能翻 —— 变量留着，前缀后缀翻掉', () => {
  // 这些是真在探针里抓到过的形状：`'目标分组不存在：' + id` 这种整句永远查不到，
  // `t()` 会原样退回中文，于是英文界面里最该看懂的那句成了方块字。
  assert.equal(phrase('en', '目标分组不存在：nd_nope'), 'Target group not found: nd_nope')
  assert.equal(phrase('en', '没有这个接口：item/bulk'), 'No such endpoint: item/bulk')
  assert.equal(phrase('en', '前缀是 /resource-nav'), 'Prefix is /resource-nav')
  // 前缀 + 变量 + 后缀，一轮只能翻一头，所以要能翻两轮。
  const both = phrase('en', '这个平台（linux）还没接系统对话框，先手动把路径填进来')
  assert.doesNotMatch(both, /[\u4e00-\u9fa5]/, '两头的词都得翻到：' + both)

  // 不翻的两种情况：中文原样、英文原样（原生错误的 message 本来就是英文）。
  assert.equal(phrase('zh', '目标分组不存在：x'), '目标分组不存在：x')
  assert.equal(phrase('en', 'ENOENT: no such file or directory'), 'ENOENT: no such file or directory')
  assert.equal(phrase('en', ''), '')
})
