// A small stand-in for Supabase's REST API (PostgREST), for tests. It implements only what
// server/storage/supabase.js uses: tables `profiles` and `docs`; filters eq. and in.(…); select;
// order=col.asc|desc; limit; offset; upsert with on_conflict + Prefer: resolution=merge-duplicates;
// DELETE with filters. It checks the apikey header, can be switched "down" (503), and counts requests.
import http from 'node:http'

const PK = { profiles: ['id'], docs: ['ns', 'k'], generated_algorithms: ['id'] }

export async function startFakePostgrest({ key = 'service-key-for-tests' } = {}) {
  const tables = { profiles: new Map(), docs: new Map(), generated_algorithms: new Map() }
  const state = { down: false, requests: [], delayMs: 0 }
  const pk = (table, row) => PK[table].map((c) => String(row[c])).join('\u0000')

  function parseFilters(params) {
    const filters = []
    for (const [col, raw] of params) {
      if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(col)) continue
      if (raw.startsWith('eq.')) filters.push((r) => String(r[col]) === raw.slice(3))
      else if (raw.startsWith('in.(') && raw.endsWith(')')) {
        const vals = [...raw.slice(4, -1).matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/g)].map((m) => (m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2]))
        filters.push((r) => vals.includes(String(r[col])))
      } else throw Object.assign(new Error(`unsupported filter ${col}=${raw}`), { status: 400 })
    }
    return (r) => filters.every((f) => f(r))
  }

  const server = http.createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(body === undefined ? '' : JSON.stringify(body))
    }
    state.requests.push(`${req.method} ${req.url}`)
    if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs))
    if (state.down) return send(503, { message: 'service unavailable' })
    // like Supabase: the key goes on apikey; a new-format secret key (sb_…) must not be sent as a Bearer
    // token unless it equals apikey, and a legacy JWT key is also sent as the Bearer token
    const auth = req.headers.authorization
    if (req.headers.apikey !== key) return send(401, { message: 'Invalid API key' })
    if (key.startsWith('sb_') ? auth !== undefined && auth !== `Bearer ${key}` : auth !== `Bearer ${key}`) return send(401, { message: 'Invalid authorization header' })
    state.lastAuth = auth ?? null
    const url = new URL(req.url, 'http://x')
    const m = /^\/rest\/v1\/(\w+)$/.exec(url.pathname)
    if (!m || !tables[m[1]]) return send(404, { message: `relation "public.${m?.[1]}" does not exist`, code: '42P01' })
    const table = m[1]
    const rows = tables[table]
    try {
      if (req.method === 'GET') {
        const keep = parseFilters(url.searchParams)
        let out = [...rows.values()].filter(keep)
        const order = url.searchParams.get('order')
        if (order) {
          const [col, dir] = order.split('.')
          out.sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (dir === 'desc' ? -1 : 1))
        }
        const offset = Number(url.searchParams.get('offset') || 0)
        const limit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : Infinity
        out = out.slice(offset, offset + limit)
        const sel = url.searchParams.get('select')
        if (sel && sel !== '*') out = out.map((r) => Object.fromEntries(sel.split(',').map((c) => [c, r[c]])))
        return send(200, structuredClone(out))
      }
      if (req.method === 'POST') {
        let body = ''
        for await (const c of req) body += c
        const list = [].concat(JSON.parse(body))
        if (!/resolution=merge-duplicates/.test(req.headers.prefer || '')) for (const r of list) if (rows.has(pk(table, r))) return send(409, { message: 'duplicate key' })
        for (const r of list) {
          for (const c of PK[table]) if (r[c] === undefined || r[c] === null) return send(400, { message: `null value in column "${c}"` })
          rows.set(pk(table, r), structuredClone(r))
        }
        return send(201)
      }
      if (req.method === 'DELETE') {
        const keep = parseFilters(url.searchParams)
        for (const [k, r] of rows) if (keep(r)) rows.delete(k)
        return send(204)
      }
      return send(405, { message: 'method not allowed' })
    } catch (e) {
      return send(e.status || 500, { message: e.message })
    }
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${server.address().port}`, key, tables, state, close: () => new Promise((r) => server.close(r)) }
}
