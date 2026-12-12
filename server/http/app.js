// The HTTP application: one pipeline and one error boundary per request.
//   request id → Host check → security headers → (static | API: rate limit → JSON body → route) → log + metrics

import http from 'node:http'
import crypto from 'node:crypto'
import { HttpError, toErrorResponse } from './errors.js'
import { readJsonBody, RawJson } from './body.js'

export { RawJson }
import { hostAllowed, originAllowed, BASE_HEADERS } from './security.js'
import { createRateLimiter, routeClass, clientKey } from './rateLimit.js'
import { createMetrics } from './metrics.js'
import { createLogger } from './log.js'
import { createStatic } from './static.js'
import { buildRoutes, compileRoutes } from './routes.js'

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; frame-ancestors 'none'", ...BASE_HEADERS }

export function sendJson(res, status, body, extra = {}) {
  if (res.headersSent) return res.destroy() // a partial response cannot be completed: never leave the client waiting
  const data = body instanceof RawJson ? body.text : JSON.stringify(body)
  res.writeHead(status, { ...JSON_HEADERS, 'content-length': Buffer.byteLength(data), ...extra })
  res.end(data)
}

export function createHttpApp({ llm, store, storage, idSecret, solveGraph, checkpointer, staticDir, cfg, logger = createLogger({ level: cfg.logLevel }), now = () => Date.now(), rateLimiter, extraRoutes = {} }) {
  const metrics = createMetrics()
  const limiter = rateLimiter || createRateLimiter(cfg.rateLimit.classes, { now })
  const statics = createStatic({ dir: staticDir })
  const state = { shuttingDown: false }
  const readiness = () => {
    const st = store.status ? store.status() : { ok: true }
    if (state.shuttingDown) return { ready: false, reason: 'shutting down', store: st }
    if (!st.ok) return { ready: false, reason: `last save failed: ${st.lastError}`, store: st }
    return { ready: true, store: st }
  }
  const table = { ...buildRoutes({ llm, store, storage, solveGraph, checkpointer, cfg, metrics, readiness, idSecret, limiter }), ...extraRoutes }
  const match = compileRoutes(table)
  let server

  async function handle(req, res) {
    const requestId = crypto.randomUUID()
    const t0 = process.hrtime.bigint()
    let routeKey = 'static'
    res.setHeader('x-request-id', requestId)
    if (state.shuttingDown) res.setHeader('connection', 'close')
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - t0) / 1e6
      metrics.record(routeKey, res.statusCode, ms)
      logger.info({ msg: 'request', requestId, method: req.method, url: String(req.url).slice(0, 300), route: routeKey, status: res.statusCode, ms: Math.round(ms * 100) / 100 })
    })
    try {
      const bound = server?.address?.()
      if (!hostAllowed(req.headers.host, { allowedHosts: cfg.allowedHosts, boundAddress: bound && typeof bound === 'object' ? bound.address : cfg.host })) {
        routeKey = 'host-rejected'
        throw new HttpError(403, 'Host not allowed')
      }
      let url
      try {
        url = new URL(req.url, 'http://localhost')
      } catch {
        throw new HttpError(400, 'Malformed URL')
      }
      const { pathname } = url
      // CORS: the frontend may be served from another domain (Vercel) than this API (Render)
      if (pathname.startsWith('/api/') && req.headers.origin) {
        if (originAllowed(req.headers.origin, cfg.allowedOrigins)) {
          res.setHeader('access-control-allow-origin', req.headers.origin)
          res.setHeader('access-control-expose-headers', 'x-student-id, x-request-id, retry-after')
          res.setHeader('vary', 'Origin')
        }
        if (req.method === 'OPTIONS') {
          routeKey = 'cors-preflight'
          if (!res.getHeader('access-control-allow-origin')) throw new HttpError(403, 'Origin not allowed')
          res.writeHead(204, { 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type, accept, authorization', 'access-control-max-age': '600', ...BASE_HEADERS })
          return res.end()
        }
      }
      if (!pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method not allowed')
        return statics.serve(req, res, pathname)
      }
      const m = match(req.method, pathname)
      if (!m || m.allow) {
        routeKey = 'not-found'
        throw new HttpError(404, 'not found')
      }
      routeKey = m.key
      const cls = routeClass(req.method, pathname)
      if (cls) {
        const r = limiter.take(cls, clientKey(req, cfg.trustProxy))
        if (!r.ok) return sendJson(res, 429, { error: 'Too many requests. Please wait a few minutes.', requestId }, { 'retry-after': String(r.retryAfterSec) })
      }
      const body = req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' ? await readJsonBody(req, { limit: cfg.bodyLimit }) : {}
      const result = await m.handler({ req, res, body, params: m.params, requestId, url })
      if (result === undefined && res.headersSent) return // handler streamed its own response
      if (Array.isArray(result)) return sendJson(res, result[0], result[1]?.error !== undefined && result[0] >= 400 ? { ...result[1], requestId } : result[1])
      return sendJson(res, 200, result)
    } catch (err) {
      const [status, body] = toErrorResponse(err, requestId)
      if (status >= 500) logger.error({ msg: 'unhandled error', requestId, method: req.method, url: String(req.url).slice(0, 300), error: err?.message, stack: err?.stack })
      if (status === 413 || status === 415) res.setHeader('connection', 'close')
      return sendJson(res, status, body)
    }
  }

  server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      // last-resort boundary: never let a request crash the process
      logger.error({ msg: 'request pipeline failure', error: e?.message, stack: e?.stack })
      try {
        sendJson(res, 500, { error: 'Internal server error' })
      } catch {
        res.destroy()
      }
    })
  })
  server.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nconnection: close\r\ncontent-length: 0\r\n\r\n')
  })
  server.app = { metrics, limiter, state, store, storage, logger, readiness }
  return server
}
