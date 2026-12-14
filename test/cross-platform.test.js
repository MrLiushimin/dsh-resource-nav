// 跨平台红线：宿主不是 Windows 时，这套「打开目录」的推断不能跟着塌。
//
// 事故背景（2026-12-09，GitHub Actions verify #17，ubuntu-latest）：
// 本机 Windows 全绿，CI 两条红。两条都不是测试写错了，是真 bug：
//
//   1) `mergeLearned` 用 `path.basename(cmd)` 补标签。path 是**按宿主**实现的，
//      posix 版不认反斜杠 → `C:\zzz.exe` 原样变成名字 `C:\zzz`。
//   2) `wellKnownTerminals()` 对每条推出来的路径做存在性校验。到了 Linux 上，
//      `D:\Program Files\Git\bin\bash.exe` 当然不存在 → 整张表被滤成 0 条，
//      用户看到的「Git Bash / PowerShell」一个都没有。
//   再附带一条同源的：`env.PATH.split(path.delimiter)` 在 Linux 上按 `:` 切，
//   会把 `D:\Program Files\Git\cmd` 从盘符后面砍成两截残渣。
//
// 为什么这里要写「源码判据」而不只是行为判据：
// `node:path` 的行为在 Node 二进制里固定，`Object.defineProperty(process,'platform')`
// 改不动它（实测：伪装成 linux 后 `path.basename('C:\\zzz.exe')` 仍返回 `zzz.exe`）。
// 也就是说「把 baseNameLoose 退回 path.basename」这个变异，在 Windows 宿主上
// 用行为断言**永远抓不到** —— 它只在 Linux 上才改变行为。同样的道理适用于
// `path.delimiter`（Windows 上它就是 `;`，与修法等价）。
// 所以这两条只能钉源码：代码里不许再出现 `path.basename(` / `path.delimiter`。
// 行为判据留给能伪装的那一条（存在性校验）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')

/** 剥掉 // 与 /* *\/ 注释，只留下真会执行的代码。 */
function codeOnly(file) {
  return fs
    .readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n')
}

/** 临时把 process.platform 伪装成别的平台，跑完一定还原。 */
function withPlatform(fake, fn) {
  const real = process.platform
  Object.defineProperty(process, 'platform', { value: fake, configurable: true })
  try {
    return fn()
  } finally {
    Object.defineProperty(process, 'platform', { value: real, configurable: true })
  }
}

const { baseNameLoose, mergeLearned, wellKnownTerminals, dirOpeners } = await import('../src/host/openers.js')
const { isTerminal } = await import('../src/core/openplan.js')

/* ---------------- 一、源码红线 ---------------- */

test('★ 源码里不许再用宿主相关的 path.basename / path.delimiter', () => {
  // 允许出现在注释里（用来解释「为什么不能用」），不许出现在代码里。
  for (const rel of ['src/host/openers.js', 'src/host.js']) {
    const code = codeOnly(path.join(root, rel))
    assert.ok(
      code.indexOf('path.basename(') < 0,
      rel + '：代码里出现了 path.basename( —— 它按宿主平台切，CI（ubuntu）上会把 ' +
        '`C:\\zzz.exe` 原样当成名字。用 baseNameLoose()。',
    )
    assert.ok(
      code.indexOf('path.delimiter') < 0,
      rel + '：代码里出现了 path.delimiter —— Linux 宿主上它是 `:`，会把 ' +
        '`D:\\Program Files\\Git\\cmd;C:\\…` 从盘符后面砍成两截。要切 Windows 的 PATH 就用 \';\'。',
    )
  }
})

/* ---------------- 二、行为：伪装成非 Windows 宿主 ---------------- */

test('★ baseNameLoose：Windows 形式路径在任何宿主上都切得出文件名', () => {
  // 这一组在 Windows 上不会红（path.basename 本来就对），作用是当文档 + 守住
  // 「不许改成用 split(/[\\/]/).pop() 之外的写法」。真正拦住 path.basename 的是上面那条。
  for (const host of ['win32', 'darwin', 'linux']) {
    withPlatform(host, () => {
      assert.equal(baseNameLoose('C:\\zzz.exe'), 'zzz.exe', host + ' 宿主')
      assert.equal(baseNameLoose('D:\\Program Files\\Git\\bin\\bash.exe'), 'bash.exe', host + ' 宿主')
      assert.equal(baseNameLoose('/usr/bin/bash'), 'bash', host + ' 宿主')
      assert.equal(baseNameLoose('C:/Windows/System32/cmd.exe'), 'cmd.exe', host + ' 宿主')
      assert.equal(baseNameLoose('open'), 'open', host + ' 宿主')
      assert.equal(baseNameLoose(''), '', host + ' 宿主')
      assert.equal(baseNameLoose(null), '', host + ' 宿主')
    })
  }
})

test('★ mergeLearned：补标签在任何宿主上都不带路径', () => {
  for (const host of ['win32', 'darwin', 'linux']) {
    withPlatform(host, () => {
      const out = mergeLearned([], { folder: [{ cmd: 'C:\\zzz.exe', count: 9 }] }, 'folder')
      assert.equal(out.length, 1, host + ' 宿主')
      assert.equal(out[0].label, 'zzz', host + ' 宿主：label 只该是文件名')
      assert.equal(out[0].cmd, 'C:\\zzz.exe', host + ' 宿主：cmd 仍保留完整路径')
    })
  }
})

test('★ wellKnownTerminals：宿主不是 Windows 时仍能凭 platform 参数给出 Windows 终端', () => {
  // 判据：`mustExist` 必须看**真宿主**，不能无条件做存在性校验。
  // 如果在 Linux 上做校验，这些 Windows 路径一个都不存在 → 表被滤空（CI 的真失败）。
  const saved = { PATH: process.env.PATH, ProgramFiles: process.env.ProgramFiles,
    'ProgramFiles(x86)': process.env['ProgramFiles(x86)'], LOCALAPPDATA: process.env.LOCALAPPDATA }
  try {
    // 关键：路径必须是**本机确实不存在**的。
    // 用 `D:\Program Files\Git\...` 这种真实路径会让这条测试失效 ——
    // 变异「无条件做存在性校验」时，真实存在的文件照样通过校验，测试就抓不到。
    process.env.PATH = 'X:\\rnv-no-such\\Git\\cmd'
    process.env.ProgramFiles = 'X:\\rnv-no-such\\ProgramFiles'
    process.env['ProgramFiles(x86)'] = 'X:\\rnv-no-such\\ProgramFiles (x86)'
    process.env.LOCALAPPDATA = 'X:\\rnv-no-such\\AppData\\Local'
    for (const host of ['darwin', 'linux']) {
      withPlatform(host, () => {
        const out = wellKnownTerminals({ platform: 'win32' })
        const gb = out.filter((x) => x.label === 'Git Bash')
        assert.ok(
          gb.length >= 1,
          host + ' 宿主上 wellKnownTerminals({platform:"win32"}) 推出了 0 条 Git Bash —— ' +
            '说明存在性校验按真宿主走了，Linux 上会把整张表滤空。实际：' +
            JSON.stringify(out.map((x) => x.cmd)),
        )
        for (const g of gb) {
          assert.match(g.cmd, /[\\/]Git[\\/]bin[\\/]bash\.exe$/i, host + '：必须指向 bin\\bash.exe')
          assert.ok(!/^[\\/]/.test(g.cmd), host + '：不许出现拼接残渣 ' + g.cmd)
        }
      })
    }
  } finally {
    process.env.PATH = saved.PATH
    if (saved.ProgramFiles === undefined) delete process.env.ProgramFiles
    else process.env.ProgramFiles = saved.ProgramFiles
    if (saved['ProgramFiles(x86)'] === undefined) delete process.env['ProgramFiles(x86)']
    else process.env['ProgramFiles(x86)'] = saved['ProgramFiles(x86)']
    if (saved.LOCALAPPDATA === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = saved.LOCALAPPDATA
  }
})

test('★ wellKnownTerminals：PATH 的多段必须整段解析，不能被冒号切成残渣', () => {
  const savedPath = process.env.PATH
  const savedPf = process.env.ProgramFiles
  const savedPf86 = process.env['ProgramFiles(x86)']
  try {
    delete process.env.ProgramFiles
    delete process.env['ProgramFiles(x86)']
    process.env.PATH = 'D:\\Program Files\\Git\\cmd;C:\\tools\\Git\\bin'
    withPlatform('darwin', () => {
      const out = wellKnownTerminals({ platform: 'win32' })
      const gb = out.filter((x) => x.label === 'Git Bash')
      assert.ok(gb.length >= 1, '两段 PATH 都该推出 Git Bash：' + JSON.stringify(out.map((x) => x.cmd)))
      for (const g of gb) {
        assert.match(g.cmd, /^[A-Za-z]:\\/, '推导结果必须是完整盘符路径：' + g.cmd)
        assert.match(g.cmd, /[\\/]Git[\\/]bin[\\/]bash\.exe$/i, '必须指向 bin\\bash.exe：' + g.cmd)
      }
    })
  } finally {
    process.env.PATH = savedPath
    if (savedPf === undefined) delete process.env.ProgramFiles; else process.env.ProgramFiles = savedPf
    if (savedPf86 === undefined) delete process.env['ProgramFiles(x86)']; else process.env['ProgramFiles(x86)'] = savedPf86
  }
})

test('★ 非 Windows 平台出的是本平台终端，不许编造 Windows 路径', () => {
  // 这条以前断言 deepEqual []（「推不出来就给空」）。用户 m41929 报的正是反面：
  // mac 上一个候选都没有。现在按平台分家 —— darwin 出 `open -a <App>`、
  // linux 出 PATH 里的终端命令，两种宿主下推导都不许混入 Windows 路径。
  for (const host of ['win32', 'darwin', 'linux']) {
    withPlatform(host, () => {
      for (const platform of ['linux', 'darwin']) {
        const out = wellKnownTerminals({ platform })
        assert.ok(out.length > 0, host + ' 宿主 / platform:' + platform + ' 不该是空表')
        for (const c of out) {
          assert.ok(!/\.exe$/i.test(c.cmd), host + ' 宿主 / platform:' + platform + ' 混进了 exe：' + c.cmd)
          assert.ok(!/^[A-Za-z]:\\/.test(c.cmd), host + ' 宿主 / platform:' + platform + ' 混进了盘符：' + c.cmd)
          assert.ok(c.terminal === true || isTerminal(c.cmd), host + ' 宿主：候选不是终端 ' + JSON.stringify(c))
        }
      }
    })
  }
})

test('★ dirOpeners：宿主不是 Windows 时照样给得出 cmd / powershell', () => {
  const saved = { PATH: process.env.PATH, LOCALAPPDATA: process.env.LOCALAPPDATA }
  try {
    process.env.PATH = 'D:\\Program Files\\Git\\cmd'
    process.env.LOCALAPPDATA = 'C:\\Users\\x\\AppData\\Local'
    for (const host of ['darwin', 'linux']) {
      withPlatform(host, () => {
        const list = dirOpeners({ platform: 'win32' })
        assert.ok(list.some((c) => /cmd\.exe$/i.test(c.cmd)), host + ' 宿主：应带出 cmd.exe')
        assert.ok(
          list.some((c) => /powershell\.exe$/i.test(c.cmd)) || list.some((c) => /pwsh\.exe$/i.test(c.cmd)),
          host + ' 宿主：应带出 powershell/pwsh',
        )
      })
    }
  } finally {
    process.env.PATH = saved.PATH
    if (saved.LOCALAPPDATA === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = saved.LOCALAPPDATA
  }
})
