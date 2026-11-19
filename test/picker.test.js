/**
 * 系统文件对话框的纯函数部分。
 *
 * 真实弹窗没法在 CI 里跑（要真人点），所以这里只测「怎么解释 PowerShell 的输出」——
 * 而三态（选到 / 取消 / 失败）搞混正是最容易犯、也最让用户难受的错：
 * 用户点了取消却看到一句「选择失败」，会以为插件坏了。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { buildPickerScript, classifyPickResult, parsePickedPath } from '../src/host/picker.js'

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
})
