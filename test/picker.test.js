/**
 * 系统文件对话框的纯函数部分。
 *
 * 真实弹窗没法在 CI 里跑（要真人点），所以这里只测「怎么解释 PowerShell 的输出」——
 * 而三态（选到 / 取消 / 失败）搞混正是最容易犯、也最让用户难受的错：
 * 用户点了取消却看到一句「选择失败」，会以为插件坏了。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildMacPickerScript,
  buildPickerScript,
  classifyPickResult,
  isMacCancel,
  parsePickedPath,
  typeFromPicked,
} from '../src/host/picker.js'

test('parsePickedPath 只认 PICKED: 前缀那一行', () => {
  // PowerShell 启动时会往 stdout 打东西（profile 输出、模块警告），
  // 裸路径混在里面分不清哪一行才是答案 —— 这就是加前缀的理由。
  const out = [
    'WARNING: something about a module',
    'PICKED:C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'trailing noise',
  ].join('\n')
  assert.equal(parsePickedPath(out), 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
})

test('parsePickedPath 容忍前导空格与 CRLF', () => {
  assert.equal(parsePickedPath('  PICKED: D:\\work 2\\a.txt\r\n'), 'D:\\work 2\\a.txt')
})

test('parsePickedPath 没有 PICKED 行时返回空串', () => {
  assert.equal(parsePickedPath(''), '')
  assert.equal(parsePickedPath('PICKED:\n'), '')
  assert.equal(parsePickedPath(null), '')
})

test('classifyPickResult：选到了', () => {
  const r = classifyPickResult({ code: 0, signal: null, stdout: 'PICKED:C:\\a\\b.txt', stderr: '' })
  assert.deepEqual(r, { status: 'picked', path: 'C:\\a\\b.txt' })
})

test('classifyPickResult：退出码 0 但没 PICKED = 用户取消（不是失败）', () => {
  // 这条是最要紧的：把取消当失败，用户会看到莫名其妙的红字。
  const r = classifyPickResult({ code: 0, signal: null, stdout: '', stderr: '' })
  assert.equal(r.status, 'cancelled')
})

test('classifyPickResult：非 0 退出码 + stderr = 失败，用 stderr 第一行', () => {
  const r = classifyPickResult({
    code: 1,
    signal: null,
    stdout: '',
    stderr: 'Exception calling "ShowDialog"\n   at line:12 char:1\n  more stack',
  })
  assert.equal(r.status, 'failed')
  assert.equal(r.error, 'Exception calling "ShowDialog"')
})

test('classifyPickResult：非 0 但 stderr 空 → 用退出码兜底', () => {
  const r = classifyPickResult({ code: 2, signal: null, stdout: '', stderr: '   ' })
  assert.equal(r.status, 'failed')
  assert.equal(r.error, '对话框退出码 2')
})

test('classifyPickResult：被信号杀掉 → 说是被中断，而不是「退出码 null」', () => {
  const r = classifyPickResult({ code: null, signal: 'SIGTERM', stdout: '', stderr: '' })
  assert.equal(r.status, 'failed')
  assert.match(r.error, /中断/)
})

test('buildPickerScript：三种模式各自的对话框类型对得上', () => {
  const app = buildPickerScript('app')
  assert.match(app, /OpenFileDialog/)
  assert.match(app, /\.exe;\*\.cmd;\*\.bat;\*\.lnk/, '选程序时应该只让挑可执行/快捷方式')

  const folder = buildPickerScript('folder')
  assert.match(folder, /FolderBrowserDialog/)
  assert.doesNotMatch(folder, /OpenFileDialog/)

  const file = buildPickerScript('file')
  assert.match(file, /OpenFileDialog/)
  assert.doesNotMatch(file, /\.exe;\*\.cmd/, '选普通文件不该带程序过滤')
})

test('buildPickerScript：未知 kind 退化到文件，不炸', () => {
  const s = buildPickerScript('nonsense')
  assert.match(s, /OpenFileDialog/)
})

test('buildPickerScript：必须 -STA / TopMost / 异常走非 0 退出码', () => {
  const s = buildPickerScript('app')
  // 这三个是踩出来的：STA 缺了 COM 控件直接抛 ThreadStateException；
  // TopMost 缺了对话框藏在 Electron 主窗口后面（用户以为点了没反应）；
  // ErrorActionPreference 缺了会「打红字但返回 0」，被当成用户取消。
  assert.match(s, /TopMost = \$true/)
  assert.match(s, /catch \{/)
  assert.match(s, /exit 1/)
  assert.match(s, /PICKED:/)
  // 中文路径靠 base64 那一行兜底（PowerShell 往管道写 GBK，Node 按 utf8 解会乱码）
  assert.match(s, /PICKED64:/)
  assert.match(s, /ToBase64String/)
})

test('typeFromPicked：选什么就是什么类型，不留「还是上次那个类型」', () => {
  // 用户说的「选了之后明细就是对应类型」。
  //
  // 之前「挑文件」会保留 _form.type，于是在「网址」类型下挑了个本地文件，
  // 保存后类型还是 url，打开必然失败 —— 这就是「功能定义不明确」。
  const P = (p, isDir) => typeFromPicked(p, isDir)

  // Windows / mac 上语义是「应用」的
  assert.equal(P('C:\\Windows\\System32\\notepad.exe', false), 'app')
  assert.equal(P('D:\\tools\\build.cmd', false), 'app')
  assert.equal(P('D:\\dev\\run.bat', false), 'app')
  assert.equal(P('C:\\Users\\me\\Desktop\\快捷方式.lnk', false), 'app')
  assert.equal(P('/Applications/Visual Studio Code.app', true), 'app', 'mac 的 .app 是目录，但语义是应用')
  assert.equal(P('/usr/local/bin/tool.sh', false), 'app')
  assert.equal(P('/home/me/app.AppImage', false), 'app')

  // 文件夹靠 isDir（host 侧 stat 过真实路径）
  assert.equal(P('D:\\workspace', true), 'folder')
  assert.equal(P('/Users/me/projects', true), 'folder')
  // 带点的目录名也必须判成文件夹，不能靠后缀猜
  assert.equal(P('D:\\a.b\\c.d', true), 'folder')

  // 普通文件
  assert.equal(P('D:\\docs\\笔记.md', false), 'file')
  assert.equal(P('/tmp/report.pdf', false), 'file')

  // 网址
  assert.equal(P('https://example.com', false), 'url')
  assert.equal(P('file:///D:/x.html', false), 'url')

  // 空值
  assert.equal(P('', false), null)
  assert.equal(P(null, true), null)
  assert.equal(P('   ', false), null)
})

test('中文路径走 base64 往返一个字节都不差', () => {
  // PowerShell 在中文 Windows 上往管道写的是 GBK，Node 按 utf8 解就是乱码。
  // 现在的办法是路径本身走 base64（UTF-8 字节），纯 ASCII 传输。
  const p = 'D:\\项目资料\\中文目录\\说明书.pdf'
  const b64 = Buffer.from(p, 'utf8').toString('base64')
  assert.equal(Buffer.from(b64, 'base64').toString('utf8'), p)

  assert.equal(parsePickedPath('PICKED64:' + b64), p)
  assert.equal(parsePickedPath('  PICKED64:' + b64 + '  \r\n'), p)
  // base64 行优先于裸 PICKED（裸的那行可能已经是乱码）
  assert.equal(parsePickedPath('PICKED:D:\\乱码\nPICKED64:' + b64), p)
  // 坏掉的 base64 不能把整行吞掉，要退回裸 PICKED
  assert.equal(parsePickedPath('PICKED64:!!!!\nPICKED:D:\\ok'), 'D:\\ok')
})

test('mac 上「用户取消」不是失败', () => {
  // osascript 取消时退出码非 0 且 stderr 带 -128。
  // 不认出来，用户每次点取消都会看到一句红字。
  assert.equal(isMacCancel('execution error: User canceled. (-128)'), true)
  assert.equal(isMacCancel('0:27: execution error: User canceled. (-128)'), true)
  assert.equal(isMacCancel('something else broke'), false)
  assert.equal(isMacCancel(''), false)
})

test('mac 的对话框脚本：三种 kind 用对的动词', () => {
  assert.ok(buildMacPickerScript('app').includes('choose application'))
  assert.ok(buildMacPickerScript('folder').includes('choose folder'))
  assert.ok(buildMacPickerScript('file').includes('choose file'))
  // 认不出来的 kind 退化成选文件，不能崩
  assert.ok(buildMacPickerScript('weird').includes('choose file'))
  // 必须取 POSIX path，否则拿到的是 AppleScript 的 file 引用
  assert.ok(buildMacPickerScript('file').includes('POSIX path of'))
})
