// v11: hosted Postgres storage on Supabase's free tier, through its REST API (PostgREST).
// Node's built-in fetch is enough, so this adds no dependency.
//
// Why: the JSON and SQLite backends keep data on one machine, so only one server process can use it.
// With a shared database, several server instances (or a restarted container on a free host) see the
// same students, plans, calendars, paused conversations and quiz answer keys.
//
// Tables (create them once with supabase/schema.sql):
//   profiles (id text primary key, data jsonb, updated_at timestamptz)   one row per student
//   docs     (ns text, k text, saved_at bigint, data jsonb, primary key (ns, k))
//            ns = 'checkpoints' (paused conversations, quiz keys) | 'runs' (agent run traces)
//
// Profiles are loaded lazily, one student at a time (profileBackend.lazy): the store calls fetch(id)
// before a request for that student, and saves only the rows that changed. Row level security is on
// and has no policies, so only the server's secret key (sb_secret_…, or the legacy service_role key) can
// read or write; never send that key to a browser.

import { encode, decode } from './codec.js'

const enc = (doc) => JSON.parse(encode(doc)) // jsonb cannot hold Infinity/NaN: keep the codec's tags
const dec = (data) => (data === null || data === undefined ? null : decode(JSON.stringify(data)))
const q = (v) => encodeURIComponent(String(v))
/** PostgREST "in" filter: in.("a","b"), each value quoted, escaped and URL-encoded. */
const inList = (keys) => `in.(${keys.map((k) => `"${encodeURIComponent(String(k).replace(/["\\]/g, (c) => `\\${c}`))}"`).join(',')})`

export class StorageUnavailable extends Error {
  constructor(message) {
    super(message)
    this.status = 503
    this.expose = true
  }
}

/**
 * @param {object} o
 * @param {string} o.url       https://<project>.supabase.co
 * @param {string} o.key       a secret key (sb_secret_…) or the legacy service_role key; server side only
 * @param {Function} [o.fetchImpl]  for tests
 */
export function openSupabase({ url, key, fetchImpl = globalThis.fetch, timeoutMs = 8000, retries = 1, log = () => {} } = {}) {
  if (!url || !/^https?:\/\//.test(url)) throw new Error('SUPABASE_URL must be the project URL, e.g. https://abcd.supabase.co')
  if (!key) throw new Error('SUPABASE_SECRET_KEY (or the legacy SUPABASE_SERVICE_KEY) is required for STORAGE=supabase')
  const base = `${url.replace(/\/+$/, '')}/rest/v1`
  // New Supabase secret keys (sb_secret_…) are not JWTs and go on the apikey header only; the legacy
  // service_role key (a JWT) is also sent as the Bearer token, as Supabase expects for it.
  const legacyJwt = !String(key).startsWith('sb_')
  const headers = { apikey: key, ...(legacyJwt ? { authorization: `Bearer ${key}` } : {}), 'content-type': 'application/json', accept: 'application/json' }
  const stats = { requests: 0, failures: 0, lastError: null }

  async function call(method, path, { body, prefer } = {}) {
    let lastErr
    for (let attempt = 0; attempt <= retries; attempt++) {
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(), timeoutMs)
      try {
        stats.requests++
        const res = await fetchImpl(`${base}/${path}`, { method, headers: { ...headers, ...(prefer ? { prefer } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: ctl.signal })
        const text = await res.text()
        if (res.ok) return text ? JSON.parse(text) : null
        const msg = (() => {
          try {
            const j = JSON.parse(text)
            return j.message || j.hint || text
          } catch {
            return text
          }
        })()
        lastErr = new StorageUnavailable(`database ${method} ${path.split('?')[0]} failed (${res.status}): ${String(msg).slice(0, 200)}`)
        if (res.status < 500 && res.status !== 429) break // a client error will not fix itself
      } catch (e) {
        lastErr = new StorageUnavailable(`database ${method} ${path.split('?')[0]} failed: ${e.name === 'AbortError' ? `timed out after ${timeoutMs} ms` : e.message}`)
      } finally {
        clearTimeout(timer)
      }
      if (attempt < retries) await new Promise((r) => setTimeout(r, 150 * (attempt + 1)))
    }
    stats.failures++
    stats.lastError = lastErr.message
    log({ level: 'error', msg: 'database request failed', error: lastErr.message })
    throw lastErr
  }

  const profileBackend = {
    kind: 'supabase',
    lazy: true,
    load: () => [], // nothing is loaded at start; profiles are fetched per student
    async fetch(id) {
      const rows = await call('GET', `profiles?id=eq.${q(id)}&select=data`)
      return rows?.[0]?.data ?? null
    },
    async save(entries) {
      if (!entries.length) return
      const at = new Date().toISOString()
      for (let i = 0; i < entries.length; i += 500) {
        const rows = entries.slice(i, i + 500).map(([id, p]) => ({ id, data: p, updated_at: at }))
        await call('POST', 'profiles?on_conflict=id', { body: rows, prefer: 'resolution=merge-duplicates,return=minimal' })
      }
    },
  }

  const collection = (ns, { max = 1000, pruneEvery = 50 } = {}) => {
    let puts = 0
    async function prune() {
      const old = await call('GET', `docs?ns=eq.${q(ns)}&select=k&order=saved_at.desc&offset=${max}&limit=1000`)
      if (old?.length) await call('DELETE', `docs?ns=eq.${q(ns)}&k=${inList(old.map((r) => r.k))}`)
    }
    const maybePrune = async (n) => {
      puts += n
      if (puts >= pruneEvery) {
        puts = 0
        await prune().catch(() => {}) // pruning is housekeeping: never fail a write for it
      }
    }
    const row = (k, doc) => ({ ns, k: String(k), saved_at: Number(doc.savedAt) || Date.now(), data: enc({ ...doc, key: String(k) }) })
    return {
      async get(k) {
        const rows = await call('GET', `docs?ns=eq.${q(ns)}&k=eq.${q(k)}&select=data`)
        return dec(rows?.[0]?.data)
      },
      async put(k, doc) {
        await call('POST', 'docs?on_conflict=ns,k', { body: row(k, doc), prefer: 'resolution=merge-duplicates,return=minimal' })
        await maybePrune(1)
      },
      async putMany(entries) {
        if (!entries.length) return
        await call('POST', 'docs?on_conflict=ns,k', { body: entries.map(([k, doc]) => row(k, doc)), prefer: 'resolution=merge-duplicates,return=minimal' })
        await maybePrune(entries.length)
      },
      async delete(k) {
        await call('DELETE', `docs?ns=eq.${q(ns)}&k=eq.${q(k)}`)
      },
      async list(limit = 50) {
        const rows = await call('GET', `docs?ns=eq.${q(ns)}&select=data&order=saved_at.desc&limit=${Math.max(1, Math.min(1000, limit))}`)
        return (rows || []).map((r) => dec(r.data))
      },
      prune,
    }
  }

  /**
   * v13: the generated-algorithm catalog has its own table (supabase/schema.sql), so admins can read
   * and moderate it in the Supabase dashboard. Same interface as a collection.
   */
  const generated = () => {
    const row = (id, doc) => ({ id: String(id), canonical: String(doc.canonical || ''), status: String(doc.status || 'pending'), created_by: doc.createdBy ? String(doc.createdBy) : null, saved_at: Number(doc.savedAt) || Date.now(), data: enc({ ...doc, key: String(id) }) })
    return {
      async get(id) {
        const rows = await call('GET', `generated_algorithms?id=eq.${q(id)}&select=data`)
        return dec(rows?.[0]?.data)
      },
      async put(id, doc) {
        await call('POST', 'generated_algorithms?on_conflict=id', { body: row(id, doc), prefer: 'resolution=merge-duplicates,return=minimal' })
      },
      async delete(id) {
        await call('DELETE', `generated_algorithms?id=eq.${q(id)}`)
      },
      async list(limit = 200) {
        const rows = await call('GET', `generated_algorithms?select=data&order=saved_at.desc&limit=${Math.max(1, Math.min(1000, limit))}`)
        return (rows || []).map((r) => dec(r.data))
      },
    }
  }

  /** Check that the tables exist and the key works (called at start-up). */
  async function check() {
    await call('GET', 'profiles?select=id&limit=1')
    await call('GET', 'docs?select=k&limit=1')
    return true
  }

  return { profileBackend, collection, generated, check, stats: () => ({ ...stats }), url: url.replace(/\/+$/, '') }
}
