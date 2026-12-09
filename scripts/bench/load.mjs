// Minimal HTTP load generator (no dependencies).
// runLoad({ url, method, headers, body, concurrency, durationMs }) → { requests, rps, p50, p95, p99, errors, statuses }

import http from 'node:http'

export function percentile(sorted, p) {
  if (!sorted.length) return null
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[i]
}

export async function runLoad({ url, method = 'GET', headers = {}, body, concurrency = 20, durationMs = 5000, warmupMs = 500 }) {
  const u = new URL(url)
  const agent = new http.Agent({ keepAlive: true, maxSockets: concurrency })
  const payload = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
  const hdrs = { ...headers, ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}) }
  const one = () =>
    new Promise((resolve) => {
      const t0 = process.hrtime.bigint()
      const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: hdrs, agent }, (res) => {
        res.on('data', () => {})
        res.on('end', () => resolve({ status: res.statusCode, ms: Number(process.hrtime.bigint() - t0) / 1e6 }))
      })
      req.on('error', () => resolve({ status: 0, ms: Number(process.hrtime.bigint() - t0) / 1e6 }))
      if (payload) req.write(payload)
      req.end()
    })
  // warm-up (not measured)
  const warmEnd = Date.now() + warmupMs
  await Promise.all(Array.from({ length: concurrency }, async () => { while (Date.now() < warmEnd) await one() }))
  const lat = []
  const statuses = {}
  const start = Date.now()
  const end = start + durationMs
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (Date.now() < end) {
        const r = await one()
        lat.push(r.ms)
        statuses[r.status] = (statuses[r.status] || 0) + 1
      }
    })
  )
  const elapsed = (Date.now() - start) / 1000
  agent.destroy()
  lat.sort((a, b) => a - b)
  const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100)
  return { requests: lat.length, rps: Math.round(lat.length / elapsed), p50: r2(percentile(lat, 50)), p95: r2(percentile(lat, 95)), p99: r2(percentile(lat, 99)), statuses }
}
