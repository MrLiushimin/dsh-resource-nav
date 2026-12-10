/**
 * 子进程只该看见它需要的东西（STANDARD §3.6.4）。
 *
 * 规范原文：Forward only the minimal credential env needed for the selected backend.
 *
 * 这个插件会起五种外部程序：用户挑的程序（src/host.js）、
 * powershell.exe / osascript（src/host/picker.js）、reg / ls（src/host/openers.js）。
 * 五种都只是「跑一个本地程序」，一个都不需要 DSH 的模型 API key / 云 token。
 *
 * 但 execFile / execFileSync 不传 env 时会继承**整个** process.env。
 * 为什么这是真问题：进程环境能被 `ps e`、崩溃转储、以及子进程里任何一段代码读出来。
 * 用户的 Chrome / 记事本未必去看，但「用不上」和「看不见」是两件事 ——
 * 这层边界不该由被打开的那个程序来决定。
 *
 * 判据为什么必须站在「子进程真拿到什么」上：源码里有 env: 不等于它被用上
 * （可以写 const opts = { env } 却传 { shell: false }）。
 * 而且没有对照的话，绿色可能只是因为本来就没设那些变量。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { credentialKeysIn, minimalChildEnv, userProgramEnv } from '../src/host/spawn-env.js'

const root = path.resolve(import.meta.dirname, '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

/** 造一个「像真实父进程」的环境：既有该留的，也有绝对不能过去的。 */
const FAKE_PARENT = {
  PATH: '/usr/local/bin:/usr/bin',
  PATHEXT: '.EXE;.CMD',
  SystemRoot: 'C:\\WINDOWS',
  windir: 'C:\\WINDOWS',
  COMSPEC: 'C:\\WINDOWS\\system32\\cmd.exe',
  TEMP: 'C:\\Temp',
  TMP: 'C:\\Temp',
  USERPROFILE: 'C:\\Users\\someone',
  APPDATA: 'C:\\Users\\someone\\AppData\\Roaming',
  LOCALAPPDATA: 'C:\\Users\\someone\\AppData\\Local',
  HOME: '/home/someone',
  LANG: 'zh_CN.UTF-8',
  LC_ALL: 'zh_CN.UTF-8',
  TZ: 'Asia/Shanghai',
  OS: 'Windows_NT',
  USER: 'someone',
  SHELL: '/bin/zsh',
  DISPLAY: ':0',
  SSH_AUTH_SOCK: '/tmp/agent.sock',
  HTTPS_PROXY: 'http://127.0.0.1:7890',
  NO_PROXY: 'localhost,127.0.0.1',
  DEEPSEEK_API_KEY: 'sk-deepseek-should-not-leak',
  OPENAI_API_KEY: 'sk-openai-should-not-leak',
  ANTHROPIC_API_KEY: 'sk-ant-should-not-leak',
  GITHUB_TOKEN: 'ghp-should-not-leak',
  NPM_TOKEN: 'npm-should-not-leak',
  AWS_SECRET_ACCESS_KEY: 'aws-should-not-leak',
  AWS_SESSION_TOKEN: 'aws-session-should-not-leak',
  DB_PASSWORD: 'pw-should-not-leak',
  MY_CREDENTIALS: 'cred-should-not-leak',
  AUTH_HEADER: 'auth-should-not-leak',
  SESSION_COOKIE: 'cookie-should-not-leak',
  SOME_COOKIE_JAR: 'jar-should-not-leak',
  // 名字里带 AUTH、且是真正的凭据面：拿到能以用户身份连所有已知主机。
  // 被打开的程序完全不需要它。
  SSH_AUTH_SOCK: '/tmp/agent.sock',
}

const KEEP_SAMPLES = [
  'PATH', 'PATHEXT', 'SystemRoot', 'windir', 'COMSPEC', 'TEMP', 'TMP',
  'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOME', 'LANG', 'LC_ALL', 'TZ',
  'OS', 'USER', 'SHELL', 'DISPLAY', 'HTTPS_PROXY', 'NO_PROXY',
]

const CRED_SAMPLES = [
  'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GITHUB_TOKEN',
  'NPM_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'DB_PASSWORD',
  'MY_CREDENTIALS', 'AUTH_HEADER', 'SESSION_COOKIE', 'SOME_COOKIE_JAR',
  'SSH_AUTH_SOCK',
]

/* ---------------- 1. 该留的留下 ---------------- */

test('该留的系统/定位类变量原样透传', () => {
  const env = minimalChildEnv(FAKE_PARENT)
  for (const name of KEEP_SAMPLES) {
    assert.equal(env[name], FAKE_PARENT[name], `应该保留 ${name}`)
  }
})

test('代理变量也保留（那是给网络用的，不是凭据本身）', () => {
  const env = minimalChildEnv(FAKE_PARENT)
  assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:7890')
  assert.equal(env.NO_PROXY, 'localhost,127.0.0.1')
})

/* ---------------- 2. 凭据一个都不该过去 ---------------- */

test('凭据类变量一个都不进子进程环境', () => {
  const env = minimalChildEnv(FAKE_PARENT)
  for (const name of CRED_SAMPLES) {
    assert.equal(env[name], undefined, `${name} 不该被转发`)
  }
})

test('产物里没有任何「像凭据」的变量名', () => {
  const env = minimalChildEnv(FAKE_PARENT)
  assert.deepEqual(credentialKeysIn(env), [])
})

test('对照：父环境里确实有凭据（证明上面不是因为父环境本来就没有）', () => {
  // 没有这条，前面两条 GREEN 可能只是「父环境本来就干净」——
  // 那样这个测试永远绿，也永远不会发现白名单被改成了 Object.keys(src)。
  assert.ok(credentialKeysIn(FAKE_PARENT).length >= CRED_SAMPLES.length)
})

test('★ 白名单本身没有凭据名（NEVER 是兜底，这条守的是不变量）', () => {
  // `if (NEVER.test(name)) continue` 在当前白名单下**不可达** —— 里面没有任何
  // 名字会命中凭据正则。它保留着是为了「将来有人往 KEEP 里手滑加一行」。
  //
  // 所以真正该守的是更强的那个不变量：白名单里一个凭据名都没有。
  // 只测 NEVER 那句是测不到的（关掉它，所有测试照绿 —— 不可达的防御等于没有防御）。
  const src = fs.readFileSync(path.join(root, 'src/host/spawn-env.js'), 'utf8')
  const block = /const KEEP = \[([\s\S]*?)\]/.exec(src)
  assert.ok(block, '应该能从源码里抠出 KEEP 数组')
  const names = [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
  assert.ok(names.length >= 20, 'KEEP 应该是一份有内容的名单，实际 ' + names.length + ' 项')
  const bad = names.filter((n) => /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CRED|AUTH|COOKIE|SESSION)/i.test(n))
  assert.deepEqual(bad, [], '白名单里不该出现凭据类名字（会被 NEVER 挡掉，写进去只会让人误以为生效了）')
})

/* ---------------- 3. 退化输入 ---------------- */

test('base 为空/非对象时不抛，退化成当前进程环境', () => {
  for (const bad of [undefined, null, {}, 0, 'x']) {
    assert.doesNotThrow(() => minimalChildEnv(bad))
  }
})

test('空环境里什么也没有（不会凭空造出变量）', () => {
  assert.deepEqual(minimalChildEnv({}), {})
})

test('空串与非字符串值不进去', () => {
  const env = minimalChildEnv({ PATH: '', TEMP: 123, TZ: 'Asia/Shanghai' })
  assert.equal(env.PATH, undefined)
  assert.equal(env.TEMP, undefined)
  assert.equal(env.TZ, 'Asia/Shanghai')
})

test('credentialKeysIn 对非对象返回空数组', () => {
  for (const bad of [undefined, null, 0, 'x']) {
    assert.deepEqual(credentialKeysIn(bad), [])
  }
})

/* ---------------- 4. ★ 真 spawn：子进程实际拿到了什么 ---------------- */

test('真的起一个子进程：凭据没过去，系统变量在', () => {
  const env = minimalChildEnv(Object.assign({}, process.env, {
    DEEPSEEK_API_KEY: 'sk-should-not-leak',
    GITHUB_TOKEN: 'ghp-should-not-leak',
  }))
  const r = spawnSync(
    process.execPath,
    ['-e', 'process.stdout.write(JSON.stringify(Object.keys(process.env)))'],
    { env, encoding: 'utf8', timeout: 20000 },
  )
  assert.equal(r.status, 0, '子进程应该正常退出：' + String(r.stderr || ''))
  const names = JSON.parse(r.stdout)
  assert.ok(names.includes('PATH') || names.includes('Path'), '子进程应该还看得见 PATH')
  assert.ok(!names.includes('DEEPSEEK_API_KEY'))
  assert.ok(!names.includes('GITHUB_TOKEN'))
  assert.deepEqual(credentialKeysIn(Object.fromEntries(names.map((n) => [n, 'x']))), [])
})

test('对照：不传 env 时同一批凭据确实会漏进子进程', () => {
  // 这条是上一条的放大器。没有它，「子进程里没有 KEY」可能是因为
  // spawnSync 本身就不传环境 —— 那样就什么都没验到。
  const r = spawnSync(
    process.execPath,
    ['-e', 'process.stdout.write(JSON.stringify(Object.keys(process.env)))'],
    {
      env: Object.assign({}, process.env, { DEEPSEEK_API_KEY: 'sk-should-not-leak' }),
      encoding: 'utf8',
      timeout: 20000,
    },
  )
  assert.equal(r.status, 0)
  const names = JSON.parse(r.stdout)
  assert.ok(names.includes('DEEPSEEK_API_KEY'), '不裁环境时凭据确实会被子进程看见')
})

test('打开用户程序时用的是 userProgramEnv()，不是最小白名单（src/host.js）', () => {
  // 为什么这条值得单独写死：2026-12-02 的真实事故 —— nacos/redis/admin 三个
  // .bat 点了没反应，双击却能跑。根因是 `nacos.bat → startup.cmd` 第一行
  // `if not exist "%JAVA_HOME%\bin\java.exe" ... EXIT /B 1`，而最小白名单里
  // 没有 JAVA_HOME，`%JAVA_HOME%` 展开成空 → 静默 EXIT /B 1。
  //
  // 用户点开的程序依赖哪些变量，我们**不可能穷举**。所以给用户程序的环境
  // 必须是「全量透传 + 按名字挡凭据」，不是白名单。
  const src = read('src/host.js')
  assert.match(src, /import\s*\{\s*userProgramEnv\s*\}\s*from\s*'\.\/host\/spawn-env\.js'/)
  // 这里原来钉的是 `env: userProgramEnv()`；2026-12-10 起改成
  // `env: { ...userProgramEnv(), ...launchEnv }`（路径经环境变量传给 cmd /c start，
  // 见 src/host.js 的 launchEnvFor）。所以要钉的是「userProgramEnv() 仍是每个
  // 打开动作的环境底座」，而不是它是不是唯一一项。
  assert.match(
    src,
    /env:\s*\{[^}]*userProgramEnv\(\)/,
    '打开用户程序时**必须**以 userProgramEnv() 为环境底座（不是最小白名单）',
  )
  assert.ok(
    !/env:\s*minimalChildEnv\(\)/.test(src),
    'src/host.js 里不该再有 minimalChildEnv() —— 打开用户程序的地方必须用 userProgramEnv()',
  )
})

test('runPlan 不能用 windowsHide:true（否则控制台程序起来了但没窗口）', () => {
  // cmd.exe / powershell.exe 是控制台程序。CREATE_NO_WINDOW 下它们
  // **进程确实存在**、tasklist 看得见、退出码也正常，但用户看不到任何窗口，
  // 表现就是「命令行打不开」。
  const src = read('src/host.js')
  assert.match(src, /windowsHide:\s*false/, 'runPlan 应该是 windowsHide:false')
})

test('userProgramEnv 保留 JAVA_HOME 这类「程序自己的运行前提」', () => {
  // 这条是整个 bug 的回归点：JAVA_HOME 不在最小白名单里，
  // 但它对 .bat 来说是必要条件，不是可选的优化项。
  const env = userProgramEnv(Object.assign({}, FAKE_PARENT, {
    JAVA_HOME: 'D:\\Program Files\\Java\\jdk-11',
    MAVEN_HOME: 'D:\\Program Files\\apache-maven-3.5.4',
    NODE_OPTIONS: '--max-old-space-size=4096',
  }))
  assert.equal(env.JAVA_HOME, 'D:\\Program Files\\Java\\jdk-11')
  assert.equal(env.MAVEN_HOME, 'D:\\Program Files\\apache-maven-3.5.4')
  assert.equal(env.NODE_OPTIONS, '--max-old-space-size=4096')
  // 对照：最小白名单里确实没有它（证明上面不是在验一个恒真的东西）
  assert.equal(minimalChildEnv({ JAVA_HOME: 'x' }).JAVA_HOME, undefined)
})

test('userProgramEnv 仍然挡掉凭据（放宽 ≠ 全给）', () => {
  const env = userProgramEnv(FAKE_PARENT)
  for (const name of CRED_SAMPLES) {
    assert.equal(env[name], undefined, `${name} 不该被转发`)
  }
  assert.deepEqual(credentialKeysIn(env), [])
  // 但普通变量都在
  assert.equal(env.PATH, FAKE_PARENT.PATH)
  assert.equal(env.APPDATA, FAKE_PARENT.APPDATA)
})

test('userProgramEnv 的退化输入与 minimalChildEnv 一致', () => {
  for (const bad of [undefined, null, {}, 0, 'x']) {
    assert.doesNotThrow(() => userProgramEnv(bad))
  }
  assert.deepEqual(userProgramEnv({}), {})
  assert.deepEqual(
    userProgramEnv({ PATH: '', TEMP: 123, TZ: 'Asia/Shanghai' }),
    { TZ: 'Asia/Shanghai' },
  )
})

test('真的起一个子进程：userProgramEnv 下 JAVA_HOME 在、KEY 不在', () => {
  const env = userProgramEnv(Object.assign({}, process.env, {
    JAVA_HOME: 'D:\\jdk-11',
    DEEPSEEK_API_KEY: 'sk-should-not-leak',
    GITHUB_TOKEN: 'ghp-should-not-leak',
  }))
  const r = spawnSync(
    process.execPath,
    ['-e', 'process.stdout.write(JSON.stringify(process.env))'],
    { env, encoding: 'utf8', timeout: 20000 },
  )
  assert.equal(r.status, 0, '子进程应该正常退出：' + String(r.stderr || ''))
  const got = JSON.parse(r.stdout)
  assert.equal(got.JAVA_HOME, 'D:\\jdk-11', 'JAVA_HOME 必须到得了子进程（.bat 靠它找 java）')
  assert.equal(got.DEEPSEEK_API_KEY, undefined)
  assert.equal(got.GITHUB_TOKEN, undefined)
})

/* ---------------- 5. 其余调用点都接线了 ---------------- */

test('两个对话框子进程都带了最小环境（src/host/picker.js）', () => {
  const src = read('src/host/picker.js')
  assert.match(src, /import\s*\{\s*minimalChildEnv\s*\}\s*from\s*'\.\/spawn-env\.js'/)
  const envCount = (src.match(/env:\s*minimalChildEnv\(\)/g) || []).length
  assert.equal(envCount, 2, 'osascript 与 powershell.exe 两个调用都要带 env，实际 ' + envCount + ' 处')
})

test('问注册表与列 .app 都带了最小环境（src/host/openers.js）', () => {
  const src = read('src/host/openers.js')
  assert.match(src, /import\s*\{\s*minimalChildEnv\s*\}\s*from\s*'\.\/spawn-env\.js'/)
  const envCount = (src.match(/env:\s*minimalChildEnv\(\)/g) || []).length
  assert.equal(envCount, 2, 'reg 与 ls 两个调用都要带 env，实际 ' + envCount + ' 处')
})

test('全仓没有把整个 process.env 交给子进程的地方', () => {
  const files = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.endsWith('.js')) files.push(p)
    }
  }
  walk(path.join(root, 'src'))
  const bad = files.filter((f) => /env:\s*process\.env/.test(fs.readFileSync(f, 'utf8')))
  assert.deepEqual(bad.map((f) => path.relative(root, f)), [])
})

test('全仓没有把子进程的 stdio 接成 shell 字符串', () => {
  // shell: true 会把参数拼成一行交给 shell —— 路径里的空格/引号/& 全部变成代码。
  // 这一条与 §3.6.1 同源，放在这里是因为「加了 env 就以为安全了」很常见。
  const srcs = ['src/host.js', 'src/host/picker.js', 'src/host/openers.js'].map(read)
  for (const s of srcs) {
    assert.ok(!/shell:\s*true/.test(s), '不该出现 shell: true')
  }
})
