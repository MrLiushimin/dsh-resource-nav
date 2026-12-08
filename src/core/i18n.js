/**
 * 文案国际化 —— 内核。
 *
 * 设计上一个决定贯穿全文件：**中文原文就是键**。
 *
 * 常见做法是给每条文案编个 `t('dialog.delete.title')` 这样的键。这里不这么做：
 *
 *   1. 本项目有 470 多条文案，编 470 个键和翻 470 条一样费劲，还多一层
 *      「键和文案对不上」的可能性。
 *   2. 中文原文当键，**漏翻时自动退化成中文**，界面顶多是中英混排，
 *      绝不会出现 `t.dialog.delete.title` 这种裸露的键名。
 *   3. 改文案时字典跟着失效（键变了），不会出现「界面改了、英文还是老意思」
 *      这种最难发现的不一致。
 *
 * 代价是键很长、且改一个字就丢翻译。对单人维护的项目，这个代价比编译期
 * 强类型的收益大得多。
 *
 * 占位用 `{0}` `{1}`（位置参数），不用命名参数：这些文案里带变量的地方
 * 基本都是「第 N 个」「「X」」这类，位置参数读起来更直接。
 */

import { DICT_EN } from './dict.js'

/** 支持的语言。加新语言 = 在 dict.js 里加一栏 + 这里加一个 id。 */
export const LANGS = ['zh', 'en']

/**
 * 系统语言 → 我们支持的语言。
 *
 * DSH 内置 8 种（zh/en/ja/es/fr/de/ru/pt），我们只翻了中英两种。日语法语
 * 用户进来看到英文（而不是中文），因为英文是这套界面里更通用的那一边。
 */
export function toLang(raw) {
  const v = String(raw || '').toLowerCase()
  if (v.indexOf('zh') === 0) return 'zh'
  if (v.indexOf('en') === 0) return 'en'
  return 'en'
}

/**
 * 存档里的 lang 设置 → 具体语言。
 *
 * `'auto'` 表示跟随 DSH。脏值一律回落到 `'auto'` —— 和 clipMode 那条
 * 「缺省值三处必须一致」是同一个纪律：存档里出现过 `'zh-CN'`、`true`、
 * `1` 这类东西时，不能让它们把整个界面切成一份不存在的语言。
 *
 * @param {string} raw     存档里的 settings.lang
 * @param {string} system  DSH 当前的界面语言（locale.getSnapshot().active）
 */
export function resolveLang(raw, system) {
  if (raw === 'zh' || raw === 'en') return raw
  return toLang(system)
}

/**
 * 取一条文案。
 *
 * @param {string} lang  'zh' | 'en'
 * @param {string} zh    中文原文（同时是键）
 * @param {Array}  vars  位置参数，替换 {0} {1} …
 */
export function t(lang, zh, vars) {
  const src = String(zh == null ? '' : zh)
  const text = lang === 'en' && DICT_EN[src] ? DICT_EN[src] : src
  if (!vars || !vars.length) return text
  return text.replace(/\{(\d+)\}/g, (m, i) => {
    const v = vars[Number(i)]
    return v == null ? m : String(v)
  })
}

/**
 * 造一个绑定了语言的 t。
 *
 * 存在理由：host 侧一个请求里要翻十几条文案，每处都写 `t(lang, '…')`
 * 很容易漏掉 lang 变成固定中文。`const tr = makeT(lang)` 之后一路 `tr('…')`，
 * 就不可能漏。
 */
export function makeT(lang) {
  const L = lang === 'en' ? 'en' : 'zh'
  return function tr(zh, vars) {
    return t(L, zh, vars)
  }
}

/**
 * 翻一条「拼出来的」文案。
 *
 * 有些报错是 `'目标分组不存在：' + id` 这样拼的 —— 整句在字典里查不到（id 是变量），
 * 但**前缀**查得到。`t()` 只认整句，这些句子就会原样吐中文，英文界面里正好是最该
 * 看懂的那句成了方块字（真在探针里抓到过）。
 *
 * 规则：先当整句查；查不到就找**最长的、在字典里的前缀**翻掉，剩下的原样接上；
 * 再不行找最长后缀；两个方向各来几轮（`这个平台（linux）还没接…` 就是
 * 「前缀 + 变量 + 后缀」三段，一轮只能翻一头）。
 *
 * 为什么按「最长前缀」而不是「随便一个前缀」：`'没有这张图：'` 与 `'没有这个分组：'`
 * 共享开头两个字，按短前缀切会切在词中间，翻出来是半句英文加半句中文。
 */
export function phrase(lang, text) {
  const src = String(text == null ? '' : text)
  if (lang !== 'en' || !src) return src
  if (DICT_EN[src]) return DICT_EN[src]

  const keys = Object.keys(DICT_EN)
  let out = src
  for (let round = 0; round < 4; round += 1) {
    let best = ''
    for (const k of keys) {
      if (!k || k.length <= best.length) continue
      if (out.startsWith(k)) best = k
    }
    let changed = false
    if (best) {
      out = DICT_EN[best] + out.slice(best.length)
      changed = true
    }
    let tail = ''
    for (const k of keys) {
      if (!k || k.length <= tail.length) continue
      if (out.endsWith(k)) tail = k
    }
    if (tail && !(best && tail === best)) {
      out = out.slice(0, out.length - tail.length) + DICT_EN[tail]
      changed = true
    }
    if (!changed) break
  }
  return out
}

/**
 * 从 HTTP 请求里猜语言。
 *
 * 优先级：`?lang=en` > body.lang > `accept-language` 头 > 存档设置 > 默认。
 * body 排在头前面，是因为面板知道自己选了哪一档，比浏览器的 accept-language
 * 更准（用户可能把 DSH 设成英文、插件单独设成中文）。
 *
 * 只认 `zh` / `en` 这两个精确值加 `auto`。别的（比如 `zh-CN`）交给 toLang 归一，
 * 归一不出结果的落 en —— 与 toLang 的兜底保持一致。
 */
export function langFromRequest(req, body, fallback) {
  let q = ''
  try {
    q = new URL(req.url, 'http://placeholder').searchParams.get('lang') || ''
  } catch { /* 解析不了就当没给 */ }
  // 只认 zh / en。给个 ?lang=fr 时**当作没提**，而不是归一成 en ——
  // 用户看到的是「界面中文、报错英文」，比全中文更像坏了。
  if (q) {
    const v = String(q).toLowerCase()
    if (v.indexOf('zh') === 0) return 'zh'
    if (v.indexOf('en') === 0) return 'en'
  }

  if (body && typeof body === 'object' && typeof body.lang === 'string') {
    const b = body.lang
    if (b === 'auto') return toLang(fallback)
    return toLang(b)
  }

  const head = String((req.headers && req.headers['accept-language']) || '')
  if (head) {
    // 「zh-CN,zh;q=0.9,en;q=0.8」→ 按 q 值取第一个能识别的
    const parts = head.split(',').map((s) => s.trim().split(';')[0]).filter(Boolean)
    for (const p of parts) {
      const v = String(p).toLowerCase()
      if (v.indexOf('zh') === 0) return 'zh'
      if (v.indexOf('en') === 0) return 'en'
    }
  }

  return toLang(fallback)
}
