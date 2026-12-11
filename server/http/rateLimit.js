// Token-bucket rate limiting per client and route class.
// Each class has a capacity (burst) that refills continuously over windowMs.
// Idle buckets (full again) are swept so the map cannot grow without bound.

import { isLoopback } from './security.js'

export function routeClass(method, pathname) {
  // v13: the Algorithm Builder and runs of generated code have their own stricter buckets
  if (method === 'POST' && pathname === '/api/agent/build-algorithm') return 'builder'
  if (method === 'POST' && /^\/api\/algorithms\/[^/]+\/run$/.test(pathname)) return 'execute'
  if (method === 'POST' && pathname.startsWith('/api/agent/')) return 'agent'
  if (method === 'POST' && pathname === '/api/rescore') return 'rescore'
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') return 'write'
  return null // reads are unlimited
}

/** Client key: the socket address, or the left-most X-Forwarded-For address when TRUST_PROXY is on. */
export function clientKey(req, trustProxy = false) {
  if (trustProxy) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
    if (xff) return xff
  }
  return req.socket?.remoteAddress || 'unknown'
}

export function createRateLimiter(classes, { now = () => Date.now(), sweepEveryMs = 60000 } = {}) {
  const buckets = new Map() // `${cls}|${client}` -> { tokens, at }
  let lastSweep = now()
  const sweep = (t) => {
    for (const [k, b] of buckets) {
      const c = classes[k.slice(0, k.indexOf('|'))]
      if (!c || b.tokens + ((t - b.at) * c.capacity) / c.windowMs >= c.capacity) buckets.delete(k)
    }
    lastSweep = t
  }
  return {
    /** Returns { ok, retryAfterSec, remaining }. */
    take(cls, client) {
      const c = classes[cls]
      if (!c) return { ok: true }
      const t = now()
      if (t - lastSweep >= sweepEveryMs) sweep(t)
      const rate = c.capacity / c.windowMs // tokens per ms
      const k = `${cls}|${client}`
      let b = buckets.get(k)
      if (!b) buckets.set(k, (b = { tokens: c.capacity, at: t }))
      b.tokens = Math.min(c.capacity, b.tokens + (t - b.at) * rate)
      b.at = t
      if (b.tokens >= 1) {
        b.tokens -= 1
        return { ok: true, remaining: Math.floor(b.tokens) }
      }
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((1 - b.tokens) / rate / 1000)), remaining: 0 }
    },
    size: () => buckets.size,
    sweep: () => sweep(now()),
  }
}

export { isLoopback }
