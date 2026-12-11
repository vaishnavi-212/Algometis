// Durable storage for the agents: student profiles (long-term memory), graph checkpoints (paused
// conversations survive a restart) and run traces.
//
//   STORAGE=auto   (default) SQLite via node:sqlite when this Node has it, otherwise JSON files
//   STORAGE=sqlite SQLite, falling back to JSON (with a logged warning) if node:sqlite is missing
//   STORAGE=json   the v9 JSON files: data/profiles.json, data/checkpoints/, data/runs/
//   STORAGE=supabase  v11: hosted Postgres (Supabase free tier) over HTTPS, shared by every server
//                  instance; needs SUPABASE_URL and SUPABASE_SERVICE_KEY (server/storage/supabase.js)
//
// Both backends expose the same interface and pass the same contract tests
// (tests/v10-storage.test.mjs).

import path from 'node:path'
import { createProfileStore } from '../memory/store.js'
import { createFileCollection } from './files.js'
import { createCheckpointer, createTraceStore, createMemoryCollection } from './collections.js'
import { openSqlite, loadSqlite } from './sqlite.js'
import { openSupabase } from './supabase.js'

export { loadSqlite }
export const sqliteAvailable = () => !!loadSqlite()?.DatabaseSync

/**
 * @returns {{ kind, profiles, checkpointer, traces, status(), flush(), close() }}
 */
export function createStorage({ kind = 'auto', dataDir, profileLimit, checkpointTtlMs, maxRuns = 500, log = () => {}, now, supabase = null, profileCacheMs } = {}) {
  const want = String(kind || 'auto').toLowerCase()
  // v11: the hosted database. Misconfiguration is an error, never a silent fallback to local files
  // (a fallback would split students' data between two places).
  if (want === 'supabase') return supabaseStorage({ ...supabase, profileLimit, checkpointTtlMs, maxRuns, log, now, profileCacheMs })
  if (want !== 'json' && want !== 'memory') {
    if (sqliteAvailable()) {
      try {
        return sqliteStorage({ dataDir, profileLimit, checkpointTtlMs, maxRuns, log, now })
      } catch (e) {
        log({ level: 'error', msg: 'SQLite storage failed to open; using JSON files', error: e.message })
      }
    } else if (want === 'sqlite') log({ level: 'warn', msg: 'STORAGE=sqlite but node:sqlite is not available in this Node version; using JSON files' })
  }
  if (want === 'memory') return memoryStorage({ profileLimit, checkpointTtlMs, now })
  return jsonStorage({ dataDir, profileLimit, checkpointTtlMs, maxRuns, log, now })
}

function wrap(kind, profiles, checkpointer, traces, extra = {}) {
  // v13: named document collections (code fingerprints, the generated-algorithm catalog…), created
  // once per name on the same backend as the checkpoints.
  const named = new Map()
  const collection = (name, opts = {}) => {
    if (!/^[a-z][a-z0-9_]{0,30}$/.test(name)) throw new Error(`invalid collection name "${name}"`)
    if (!named.has(name)) named.set(name, extra.collection ? extra.collection(name, opts) : createMemoryCollection(opts))
    return named.get(name)
  }
  return {
    kind,
    profiles,
    checkpointer,
    traces,
    collection,
    status: () => ({ kind, ...extra.status?.() }),
    /** Save everything now: profiles (throws if that fails) and batched run traces. */
    async flush() {
      await traces.flush?.()
      await profiles.flush()
    },
    close() {
      profiles.close?.()
      extra.close?.()
    },
  }
}

function sqliteStorage({ dataDir, profileLimit, checkpointTtlMs, maxRuns, log, now }) {
  const sq = openSqlite(dataDir, { log })
  const profiles = createProfileStore(dataDir, { limit: profileLimit, log, backend: sq.profileBackend, ...(now ? { now } : {}) })
  const checkpointer = createCheckpointer(sq.collection('checkpoints', { max: 5000 }), { ttlMs: checkpointTtlMs, ...(now ? { now } : {}) })
  const traces = createTraceStore(sq.collection('runs', { max: maxRuns }), { log, ...(now ? { now } : {}) })
  let closed = false
  return wrap('sqlite', profiles, checkpointer, traces, {
    collection: (name, opts) => sq.collection(name, opts),
    status: () => ({ file: sq.file, migration: sq.migration }),
    close: () => {
      if (!closed) sq.close()
      closed = true
    },
  })
}

function jsonStorage({ dataDir, profileLimit, checkpointTtlMs, maxRuns, log, now }) {
  const profiles = createProfileStore(dataDir, { limit: profileLimit, log, ...(now ? { now } : {}) })
  const checkpointer = createCheckpointer(createFileCollection(path.join(dataDir, 'checkpoints'), { max: 5000 }), { ttlMs: checkpointTtlMs, ...(now ? { now } : {}) })
  // trace files are diagnostic data: atomic (temp + rename) but not fsynced, and written in batches
  const traces = createTraceStore(createFileCollection(path.join(dataDir, 'runs'), { max: maxRuns, sync: false }), { log, ...(now ? { now } : {}) })
  return wrap('json', profiles, checkpointer, traces, { collection: (name, opts) => createFileCollection(path.join(dataDir, name), { max: 2000, sync: false, ...opts }), status: () => ({ dir: dataDir }) })
}

function supabaseStorage({ url, key, fetchImpl, profileLimit, checkpointTtlMs, maxRuns, log, now, profileCacheMs }) {
  const db = openSupabase({ url, key, fetchImpl, log })
  const profiles = createProfileStore('', { limit: profileLimit, log, backend: db.profileBackend, ...(profileCacheMs !== undefined ? { freshMs: profileCacheMs } : {}), ...(now ? { now } : {}) })
  const checkpointer = createCheckpointer(db.collection('checkpoints', { max: 20000 }), { ttlMs: checkpointTtlMs, ...(now ? { now } : {}) })
  const traces = createTraceStore(db.collection('runs', { max: maxRuns }), { log, ...(now ? { now } : {}) })
  const out = wrap('supabase', profiles, checkpointer, traces, { collection: (name, opts) => (name === 'generated_algorithms' ? db.generated() : db.collection(name, opts)), status: () => ({ url: db.url, ...db.stats() }) })
  out.db = db
  out.check = db.check
  return out
}

/** Checkpoints and traces in memory; profiles from a given store (used by tests and createApp({ store })). */
export function memoryStorage({ profiles, profileLimit, checkpointTtlMs, now } = {}) {
  profiles ||= createInMemoryProfiles({ limit: profileLimit })
  return wrap('memory', profiles, createCheckpointer(createMemoryCollection({ max: 5000 }), { ttlMs: checkpointTtlMs, ...(now ? { now } : {}) }), createTraceStore(createMemoryCollection({ max: 500 }), now ? { now } : {}))
}

function createInMemoryProfiles({ limit } = {}) {
  return createProfileStore('', { limit, backend: { kind: 'memory', load: () => [], save: async () => {} } })
}
