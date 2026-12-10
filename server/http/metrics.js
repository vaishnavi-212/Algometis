// In-process request metrics: per-route counts and latency percentiles from fixed-size ring buffers.

export class Ring {
  constructor(size = 1024) {
    this.buf = new Float64Array(size)
    this.n = 0
  }
  push(v) {
    this.buf[this.n % this.buf.length] = v
    this.n++
  }
  values() {
    return Array.from(this.buf.subarray(0, Math.min(this.n, this.buf.length)))
  }
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] : null)
const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100)

export function createMetrics({ ringSize = 1024, now = () => Date.now() } = {}) {
  const routes = new Map()
  const startedAt = now()
  return {
    record(route, status, ms) {
      let r = routes.get(route)
      if (!r) routes.set(route, (r = { count: 0, statuses: {}, ring: new Ring(ringSize) }))
      r.count++
      r.statuses[status] = (r.statuses[status] || 0) + 1
      r.ring.push(ms)
    },
    snapshot() {
      const out = {}
      for (const [route, r] of routes) {
        const s = r.ring.values().sort((a, b) => a - b)
        out[route] = { count: r.count, statuses: r.statuses, p50: r2(pct(s, 50)), p95: r2(pct(s, 95)), p99: r2(pct(s, 99)), window: s.length }
      }
      return { uptimeSec: Math.round((now() - startedAt) / 1000), routes: out }
    },
  }
}
