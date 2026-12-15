/**
 * 进程内假 ctx —— 让 host.js 的路由能在**没有任何 HTTP 服务器**的情况下被完整调用。
 *
 * 这是本插件「快」的关键第二层：
 *   - 不起 DSH、不起 Express、不开端口、不碰 cookie
 *   - 直接构造一个 req/res，把 handler 当普通函数 await
 *   - 一次跑完 30 个接口用例约 100ms
 *
 * 只有最后交付前才用真机（HTTPS + 真实 cookie + 浏览器点一次）复核，
 * 日常改代码完全不碰那一层。
 */

import { EventEmitter } from 'node:events'

/** 构造一个最小 http.IncomingMessage 替身 */
export function makeReq({ method = 'GET', url = '/', body = null, headers = {} } = {}) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:62240', origin: 'http://127.0.0.1:62240', ...headers }
  if (body !== null && body !== undefined) {
    const text = typeof body === 'string' ? body : JSON.stringify(body)
    // 下一个 tick 再发数据：真实请求也是「先拿到 req 对象，再开始流式读」
    process.nextTick(() => {
      req.emit('data', Buffer.from(text, 'utf8'))
      req.emit('end')
    })
  } else {
    process.nextTick(() => req.emit('end'))
  }
  return req
}

/** 构造一个最小 http.ServerResponse 替身，结束后把状态和 JSON 暴露出来 */
export function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: '',
    finished: false,
    // `on` / `emit` 是审计需要的：handler 挂的是 `res.on('finish', …)`，
    // 真正的 http.ServerResponse 是 EventEmitter。少了这两个方法，审计
    // 在测试里**一条都不会写**，而那些用例看起来仍然全绿。
    on(event, fn) {
      const key = String(event)
      this._listeners[key] = this._listeners[key] || []
      this._listeners[key].push(fn)
      return this
    },
    emit(event) {
      const key = String(event)
      for (const fn of this._listeners[key] || []) {
        try { fn() } catch { /* 监听器自己的错不该改变响应结果 */ }
      }
      return true
    },
    _listeners: {},
    setHeader(k, v) {
      this.headers[String(k).toLowerCase()] = v
    },
    getHeader(k) {
      return this.headers[String(k).toLowerCase()]
    },
    end(chunk) {
      if (chunk !== undefined) this.body += chunk
      this.finished = true
      // 顺序与真 Node 一致：先 finish 再 resolve（审计在 finish 里写）
      this.emit('finish')
      this.resolve?.()
    },
  }
  res.done = new Promise((r) => {
    res.resolve = r
  })
  return res
}

/**
 * 起一个假 ctx 并 apply 插件。
 *
 * @param {object} opt
 * @param {string} opt.dshHome  临时 DSH_HOME（每个用例用独立目录，避免互相污染）
 * @param {object} [opt.connection] 覆盖 connection（默认放行）
 * @param {object} [opt.peer] 新宿主鉴权通过后 handler 第三参（未传 = 没有 peer）
 * @param {object} [opt.DSH]  env 覆盖
 */
export async function mountPlugin(opt = {}) {
  const { dshHome: home, connection, peer } = opt
  const prev = process.env.DSH_HOME
  if (home) process.env.DSH_HOME = home

  const routes = []
  const disposers = []
  const warnings = []

  const ctx = {
    get(name) {
      if (name === 'connection') {
        return connection === undefined ? { requestRejection: () => undefined } : connection
      }
      return undefined
    },
    has(name) {
      return name === 'connection' || name === 'webServer'
    },
    effect(fn, label) {
      try {
        const d = fn()
        if (typeof d === 'function') disposers.push(d)
      } catch (e) {
        warnings.push(`${label}: ${e?.message}`)
      }
    },
    webServer: {
      register(route) {
        routes.push(route)
        return () => {}
      },
      port: 62240,
      host: '127.0.0.1',
    },
  }

  // 加载**构建产物**而不是 src/ —— 和 DSH 真正加载的是同一份文件。
  //
  // 这一条是踩出来的：之前变异检查改的是 src，测试却全绿，因为测试加载的
  // 是 dist/client.js。同一类错不能在 host 侧再犯一次。测试跑之前 dev.mjs
  // 会先 build-host，所以这里永远是刚构建的那份。
  const mod = await import('../../dist/host.js')
  const plugin = mod.default
  plugin.apply(ctx)

  if (home) {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
  }

  const route = routes.find((r) => r.path === '/resource-nav')
  if (!route) throw new Error('插件没有注册 /resource-nav 路由：' + JSON.stringify(routes.map((r) => r.path)))

  /**
   * 调一个子路由。path 是**去掉前缀之后**的路径，和 DSH 实际传进来的形态一致。
   */
  async function call(path, { method = 'GET', body = null, headers = {}, peer: callPeer } = {}) {
    const req = makeReq({ method, url: path, body, headers })
    const res = makeRes()
    // 旧宿主 handler 只有 (req, res)；新宿主会传第三参 peer。多传 undefined 对旧宿主无影响。
    await route.handler(req, res, callPeer === undefined ? peer : callPeer)
    await res.done
    let json = null
    try {
      json = res.body ? JSON.parse(res.body) : null
    } catch {
      json = null
    }
    return { status: res.statusCode, json, text: res.body, headers: res.headers }
  }

  return { call, routes, route, ctx, warnings, disposers, mod }
}
