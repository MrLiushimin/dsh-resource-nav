/**
 * openplan.js —— 打开命令拼装
 *
 * 这是全插件唯一会 spawn 子进程的地方，所以用「表驱动 + 穷举」的方式锁死：
 * 三方平台 × 六种类型 × 有无指定程序，全部断言到具体 argv。
 * 另外单独锁住拒绝路径（javascript: 协议、带 & 的 URL），这是命令注入的入口。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildOpenPlan,
  defaultOpenerFor,
  isSafePath,
  isSafeUrl,
  planToCommand,
} from '../src/core/openplan.js'

test('defaultOpenerFor：三平台各自走自己的命令', () => {
  assert.deepEqual(defaultOpenerFor('darwin', 'file'), { file: 'open', args: [] })
  assert.deepEqual(defaultOpenerFor('linux', 'file'), { file: 'xdg-open', args: [] })
  // Windows：网址必须走 cmd start（否则浏览器不认），其他走 ShellExecute 入口
  assert.deepEqual(defaultOpenerFor('win32', 'url'), { file: 'cmd.exe', args: ['/c', 'start', ''] })
  assert.deepEqual(defaultOpenerFor('win32', 'folder'), {
    file: 'rundll32.exe',
    args: ['url.dll,FileProtocolHandler'],
  })
})

test('网址：三平台都产出 argv，且网址是独立的一个参数（不是拼进字符串）', () => {
  const url = 'https://example.com/a b?x=1'
  for (const platform of ['win32', 'darwin', 'linux']) {
    const plan = buildOpenPlan({ platform, type: 'url', target: url })
    assert.equal(plan.ok, true, platform)
    assert.ok(plan.args.includes(url), `${platform} 目标必须是独立参数`)
  }
  // Windows 上 start 之后会带一个空标题参数，这是 cmd start 的语法要求
  const win = buildOpenPlan({ platform: 'win32', type: 'url', target: 'https://a.com' })
  assert.deepEqual(win.args, ['/c', 'start', '', 'https://a.com'])
})

test('isSafeUrl 只放 http/https/file，挡掉脚本协议与命令元字符', () => {
  assert.equal(isSafeUrl('https://example.com'), true)
  assert.equal(isSafeUrl('http://127.0.0.1:62240/x'), true)
  assert.equal(isSafeUrl('file:///D:/x.txt'), true)
  assert.equal(isSafeUrl('javascript:alert(1)'), false)
  assert.equal(isSafeUrl('ms-msdt:/id'), false)
  assert.equal(isSafeUrl('smb://host/share'), false)
  assert.equal(isSafeUrl('https://a.com/&calc'), false, '& 是 cmd 元字符')
  assert.equal(isSafeUrl('https://a.com/|calc'), false)
  assert.equal(isSafeUrl('https://a.com/%PATH%'), false, '% 是 cmd 变量展开')
  assert.equal(isSafeUrl(''), false)
  assert.equal(isSafeUrl('不是网址'), false)
})

test('isSafePath 挡掉控制字符与空值', () => {
  assert.equal(isSafePath('D:\\workspace\\a b\\中文.txt'), true)
  assert.equal(isSafePath(''), false)
  assert.equal(isSafePath('   '), false)
  assert.equal(isSafePath('a\u0000b'), false)
  assert.equal(isSafePath('a\u0007b'), false)
})

test('本地路径按类型走对的命令', () => {
  const folder = buildOpenPlan({ platform: 'win32', type: 'folder', target: 'D:\\workspace' })
  assert.equal(folder.ok, true)
  assert.deepEqual(folder.args, ['url.dll,FileProtocolHandler', 'D:\\workspace'])

  const file = buildOpenPlan({ platform: 'darwin', type: 'file', target: '/tmp/a.pdf' })
  assert.deepEqual(file, { ok: true, file: 'open', args: ['/tmp/a.pdf'] })

  const exe = buildOpenPlan({ platform: 'win32', type: 'app', target: 'C:\\App\\code.exe' })
  assert.deepEqual(exe, { ok: true, file: 'C:\\App\\code.exe', args: [] }, 'exe 直接跑')

  const lnk = buildOpenPlan({ platform: 'win32', type: 'app', target: 'C:\\App\\快捷方式.lnk' })
  assert.equal(lnk.file, 'rundll32.exe', '非 exe 交给系统关联')
})

test('指定打开程序时优先用指定的，目标追加在参数后面', () => {
  const plan = buildOpenPlan({
    platform: 'win32',
    type: 'file',
    target: 'D:\\a.pdf',
    opener: { label: 'WPS', cmd: 'C:\\WPS\\wps.exe', args: ['/wps'] },
  })
  assert.deepEqual(plan, { ok: true, file: 'C:\\WPS\\wps.exe', args: ['/wps', 'D:\\a.pdf'] })
})

test('文本类型不打开（点一下是复制），命令类型显式允许执行', () => {
  assert.equal(buildOpenPlan({ platform: 'win32', type: 'text', target: '随便一段话' }).ok, false)
  const cmd = buildOpenPlan({ platform: 'win32', type: 'cmd', target: 'npm run dev' })
  assert.deepEqual(cmd, { ok: true, file: 'cmd.exe', args: ['/c', 'npm run dev'] })
  const sh = buildOpenPlan({ platform: 'linux', type: 'cmd', target: 'npm run dev' })
  assert.deepEqual(sh, { ok: true, file: '/bin/sh', args: ['-c', 'npm run dev'] })
})

test('空目标给出人能看懂的报错', () => {
  const plan = buildOpenPlan({ platform: 'win32', type: 'file', target: '   ' })
  assert.equal(plan.ok, false)
  assert.match(plan.error, /没有填目标/)
})

test('planToCommand 只在需要时加引号（给界面上「复制命令」）', () => {
  assert.equal(planToCommand({ ok: true, file: 'open', args: ['/tmp/a.pdf'] }), 'open /tmp/a.pdf')
  assert.equal(
    planToCommand({ ok: true, file: 'C:\\Program Files\\a.exe', args: ['D:\\x y.txt'] }),
    '"C:\\Program Files\\a.exe" "D:\\x y.txt"',
  )
  assert.equal(planToCommand({ ok: false, error: 'x' }), '')
})
