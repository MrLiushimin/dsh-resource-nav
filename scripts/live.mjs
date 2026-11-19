// 共享：找到运行中的 DSH 的 Web GUI 端口 + 生成签名 cookie
//
// 为什么需要：
//   DSH 进程会同时监听多个端口（61669/61670/61671 等），
//   只有一个是 Web GUI（集合挂在那上面）。
//
//   无 cookie 请求时，三个都返回 401，分不出来。
//   带 cookie 请求时，只有真的那个返回 200。
//
// 用法：
//   const { PORT, AUTHORITY, request, skip } = await connect()
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import http from 'node:http'

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function decodeB64url(v) {
  if (!/^[A-Za-z0-9_-]*$/.test(v) || v.length % 4 === 1) return undefined
  const pad = '='.repeat((4 - v.length % 4) % 4)
  return Buffer.from(v.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64')
}

/** 读 DSH 的 cookie 签名 secret（32 字节 Buffer） */
export function readSecret() {
  const f = path.join(os.homedir(), '.dsh', '.credentials.yaml')
  if (!fs.existsSync(f)) return null

  const yaml = fs.readFileSync(f, 'utf8')
  let text = null

  for (const l of yaml.split('\n')) {
    const m = /^\s+secret:\s*(\S+)/.exec(l)
    if (m) text = m[1].replace(/^["']|["']$/g, '')
  }

  if (!text) return null

  const buf = decodeB64url(text)
  return buf && buf.byteLength === 32 ? buf : null
}

/** 用 secret 和 authority 生成 cookie */
export function makeCookie(secretBuf, authority) {
  const now = Date.now()
  const body = b64url(JSON.stringify({
    version: 1,
    authority,
    issuedAt: now,
    expiresAt: now + 86400000,
  }))
  const sig = b64url(crypto.createHmac('sha256', secretBuf).update(body).digest())

  return {
    name: 'dsh-auth-' + b64url(crypto.createHash('sha256').update(authority).digest()),
    value: `v1.${body}.${sig}`,
  }
}

/** 带 cookie 试某个端口的 /workbench-hub/health */
export function probeWithCookie(port, secretBuf, timeout = 400) {
  // 端口非法（NaN / 0 / 越界）时 http.request 会**同步**抛 ERR_SOCKET_BAD_PORT。
  // 它在 Promise executor 里抛会把 promise 变成 rejection，调用方 await 之后
  // 整个测试进程直接崩掉 —— 全量回归里实测偶发过一次，导致整套 restart-host 失败。
  // 端口本来就是猜出来的，猜错应该安静返回失败，不该炸。
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return Promise.resolve({ status: 0, body: '' })
  }

  return new Promise((resolve) => {
    const authority = `127.0.0.1:${port}`
    const c = makeCookie(secretBuf, authority)

    let r
    try {
      r = http.request({
        host: '127.0.0.1',
        port,
        path: '/workbench-hub/health',
        method: 'GET',
        timeout,
        headers: { Cookie: `${c.name}=${c.value}`, Origin: `http://${authority}`, Host: authority },
      }, (res) => {
        let d = ''
        res.on('data', (x) => { d += x })
        res.on('end', () => resolve({ status: res.statusCode, body: d }))
      })
    } catch {
      resolve({ status: 0, body: '' })
      return
    }

    r.on('error', () => resolve({ status: 0, body: '' }))
    r.on('timeout', () => { r.destroy(); resolve({ status: 0, body: '' }) })
    r.end()
  })
}

/**
 * 找到运行中的 DSH 并返回连接信息。
 *
 * @returns {Promise<{PORT:number, AUTHORITY:string, secretBuf:Buffer, request:Function} | null>}
 *          null 表示找不到（调用方应该跳过）
 */
export async function connect({ verbose = true } = {}) {
  const log = verbose ? (m) => console.log('· ' + m) : () => {}

  const secretBuf = readSecret()
  if (!secretBuf) {
    log('没有 .credentials.yaml 或 secret 不可用')
    return null
  }

  let PORT = Number(process.env.DSH_WEB_PORT || 0)

  // 环境变量给了就直接用
  if (PORT) {
    const r = await probeWithCookie(PORT, secretBuf, 2000)
    if (r.status !== 200) {
      log('DSH_WEB_PORT=' + PORT + ' 但 /health 返回 ' + r.status)
      // 继续尝试自动发现
      PORT = 0
    }
  }

  // 自动发现：带 cookie 扫常用区间
  if (!PORT) {
    // 先从日志里找
    const logFile = path.join(os.homedir(), '.dsh', 'dsh-web.log')

    if (fs.existsSync(logFile)) {
      const text = fs.readFileSync(logFile, 'utf8')
      const urls = [...text.matchAll(/http:\/\/127\.0\.0\.1:(\d+)/g)].map((m) => Number(m[1]))

      for (const p of urls.reverse()) {
        const r = await probeWithCookie(p, secretBuf, 800)
        if (r.status === 200) { PORT = p; break }
      }
    }
  }

  if (!PORT) {
    log('扫描端口...')

    // DSH 的端口不固定在某个区间，实测见过 58302 / 61669 / 65138。
    // 直接问系统「谁是 DeepSeek Harness 进程在监听」，比盲扫快得多。
    try {
      const { execFileSync } = await import('node:child_process')

      const out = execFileSync('powershell', [
        '-NoProfile', '-Command',
        '$pids = Get-Process -Name "DeepSeek Harness" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id; ' +
        'if ($pids) { Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ' +
        'Where-Object { $pids -contains $_.OwningProcess } | ' +
        'Select-Object -ExpandProperty LocalPort | Sort-Object -Unique }',
      ], { encoding: 'utf8', timeout: 15000 }) || ''

      const ports = out.split('\n').map((s) => Number(s.trim())).filter((n) => n > 1024 && n < 65536)

      for (const p of ports) {
        const r = await probeWithCookie(p, secretBuf, 2000)
        if (r.status === 200) { PORT = p; break }
      }
    } catch { /* 进程查询失败，退回盲扫 */ }
  }

  if (!PORT) {
    log('扫描 58000-66000...')

    for (let p = 66000; p >= 58000; p--) {
      const r = await probeWithCookie(p, secretBuf, 200)
      if (r.status === 200) { PORT = p; break }
    }
  }

  if (!PORT) {
    log('找不到运行中的 DSH')
    return null
  }

  const AUTHORITY = `127.0.0.1:${PORT}`

  /**
   * 发请求；碰到 401 自动换新 cookie 重试。见 requestWithAuthRetry 的说明。
   *
   * 默认就带重试是有意的：集合所有路由的鉴权都在 handler 最前面
   * （src/host.js 的 `const rejection = reject(req); if (rejection) return json(...)`），
   * 401 意味着 handler 一行都没执行、没有任何副作用，因此重发是安全的。
   * 想拿「原始一次」的结果用 requestOnce。
   */
  function request(p, method = 'GET', payload = null, timeoutMs = 150000) {
    return requestWithAuthRetry(p, method, payload, timeoutMs)
  }

  /**
   * 发一次请求；碰到 401 自动换新 cookie 重试一次。
   *
   * 为什么可以重试：集合的鉴权在 src/host.js 的 webServer.register 回调最前面做
   * （`const rejection = reject(req); if (rejection) return json(...)`），
   * 代理路径也在 createProxy 里转发**之前**做。所以 401 意味着 handler 一行都没跑、
   * 磁盘和内存都没有任何副作用，重发不会重复写入。
   *
   * 为什么需要重试：401 来自 DSH 的 connection 服务 admit()，
   * 其中 `if (this.disposed) return { rejection: 401 }` —— 插件热重载时旧的
   * 连接实例会被 dispose，而它注册的路由还在接请求，窗口内所有请求都是 401。
   * 全量回归和「改代码 + 跑测试」同时进行时最容易撞上，表现为
   * 「单跑 8 次全绿、全量偶发几套红」。不重试的话这种假失败会让人去修没坏的东西。
   */
  async function requestWithAuthRetry(p, method, payload, timeoutMs) {
    const first = await requestOnce(p, method, payload, timeoutMs)
    if (first.status !== 401) return first

    // 等一小会儿让可能的「热重载窗口 / 连接重建」过去
    await new Promise((r) => setTimeout(r, 300))

    // 重读 secret：如果 DSH 在这期间重建了自己的凭据文件，
    // 那 401 就不是窗口问题而是我们拿旧 secret 在签名。
    // 不重读的话，这种情况会一直 401，重试永远无效。
    const fresh = readSecret()
    const buf = fresh || secretBuf
    let second = await requestOnce(p, method, payload, timeoutMs, buf)

    if (second.status === 401) {
      // 再等一次，最后试一遍（连续两次都 401 基本就不是偶发了）
      await new Promise((r) => setTimeout(r, 600))
      second = await requestOnce(p, method, payload, timeoutMs, buf)
    }

    if (second.status !== 401) second.retriedAfter401 = true
    return second
  }

  function requestOnce(p, method = 'GET', payload = null, timeoutMs = 150000, secretOverride) {
    return new Promise((resolve) => {
      const data = payload ? JSON.stringify(payload) : ''
      const c = makeCookie(secretOverride || secretBuf, AUTHORITY)

      const r = http.request({
        host: '127.0.0.1',
        port: PORT,
        path: p,
        method,
        headers: {
          Cookie: `${c.name}=${c.value}`,
          Origin: `http://${AUTHORITY}`,
          Host: AUTHORITY,
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(data)),
        },
        timeout: timeoutMs,
      }, (res) => {
        let d = ''
        res.on('data', (x) => { d += x })
        res.on('end', () => resolve({ path: p, status: res.statusCode, body: d }))
      })
      r.on('error', (e) => resolve({ path: p, status: 0, body: e.message }))
      r.on('timeout', () => { r.destroy(); resolve({ path: p, status: 0, body: 'TIMEOUT' }) })
      if (data) r.write(data)
      r.end()
    })
  }

  return { PORT, AUTHORITY, secretBuf, request, requestWithAuthRetry, requestOnce }
}
