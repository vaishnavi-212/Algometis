// SQLite storage backend (node:sqlite, built into Node 22.13+). Synchronous, single file,
// WAL mode. Profiles keep the exact JSON shape of the old profiles.json entries.

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { encode, decode } from './codec.js'
import { reviveProfile } from '../memory/store.js'

/** Load node:sqlite if this Node has it; null otherwise. Hides only its "experimental" warning. */
export function loadSqlite() {
  const orig = process.emitWarning
  process.emitWarning = function (warning, ...rest) {
    const msg = typeof warning === 'string' ? warning : warning?.message
    if (/sqlite/i.test(String(msg))) return
    return orig.call(this, warning, ...rest)
  }
  try {
    if (typeof process.getBuiltinModule === 'function') return process.getBuiltinModule('node:sqlite') ?? null
    return createRequire(import.meta.url)('node:sqlite')
  } catch {
    return null
  } finally {
    process.emitWarning = orig
  }
}

export function openSqlite(dataDir, { file = 'algometis.db', log = () => {}, importJson = true } = {}) {
  const mod = loadSqlite()
  if (!mod?.DatabaseSync) throw new Error('node:sqlite is not available in this Node version')
  fs.mkdirSync(dataDir, { recursive: true })
  const dbFile = path.join(dataDir, file)
  const db = new mod.DatabaseSync(dbFile)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 2000;
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS docs (ns TEXT NOT NULL, k TEXT NOT NULL, saved_at INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (ns, k));
    CREATE INDEX IF NOT EXISTS docs_by_age ON docs (ns, saved_at);
  `)
  const getMeta = db.prepare('SELECT v FROM meta WHERE k = ?')
  const setMeta = db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
  const upsertProfile = db.prepare('INSERT INTO profiles (id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
  const tx = (fn) => {
    db.exec('BEGIN')
    try {
      const r = fn()
      db.exec('COMMIT')
      return r
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }

  // One-time import of data/profiles.json. The JSON file is kept untouched as a backup.
  let migration = getMeta.get('profiles_json_import')?.v ? JSON.parse(getMeta.get('profiles_json_import').v) : null
  const jsonFile = path.join(dataDir, 'profiles.json')
  if (importJson && !migration && fs.existsSync(jsonFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(jsonFile, 'utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('top level is not an object')
      let imported = 0
      let skipped = 0
      tx(() => {
        for (const [id, raw] of Object.entries(parsed)) {
          const p = reviveProfile(id, raw)
          if (!p) {
            skipped++
            continue
          }
          upsertProfile.run(id, JSON.stringify(p), Date.now())
          imported++
        }
      })
      migration = { from: 'profiles.json', at: new Date().toISOString(), imported, skipped, backupKept: jsonFile }
      log({ level: 'info', msg: 'imported profiles.json into SQLite (the JSON file is kept as a backup)', imported, skipped })
    } catch (e) {
      migration = { from: 'profiles.json', at: new Date().toISOString(), error: e.message, imported: 0 }
      log({ level: 'error', msg: 'could not import profiles.json into SQLite; the file was left untouched', error: e.message })
    }
    setMeta.run('profiles_json_import', JSON.stringify(migration))
  }

  const profileBackend = {
    kind: 'sqlite',
    *load() {
      for (const row of db.prepare('SELECT id, data FROM profiles').iterate()) {
        let raw = null
        try {
          raw = JSON.parse(row.data)
        } catch {
          /* malformed row: reviveProfile(null) skips it */
        }
        yield [row.id, raw]
      }
    },
    async save(entries) {
      const t = Date.now()
      tx(() => {
        for (const [id, p] of entries) upsertProfile.run(id, JSON.stringify(p), t)
      })
    },
  }

  const collection = (ns, { max = 1000 } = {}) => {
    const get = db.prepare('SELECT data FROM docs WHERE ns = ? AND k = ?')
    const put = db.prepare('INSERT INTO docs (ns, k, saved_at, data) VALUES (?, ?, ?, ?) ON CONFLICT(ns, k) DO UPDATE SET saved_at = excluded.saved_at, data = excluded.data')
    const del = db.prepare('DELETE FROM docs WHERE ns = ? AND k = ?')
    const count = db.prepare('SELECT COUNT(*) AS n FROM docs WHERE ns = ?')
    const pruneOld = db.prepare('DELETE FROM docs WHERE ns = ? AND k IN (SELECT k FROM docs WHERE ns = ? ORDER BY saved_at ASC LIMIT ?)')
    const list = db.prepare('SELECT data FROM docs WHERE ns = ? ORDER BY saved_at DESC LIMIT ?')
    return {
      async get(key) {
        const row = get.get(ns, String(key))
        return row ? decode(row.data) : null
      },
      async put(key, doc) {
        put.run(ns, String(key), Number(doc.savedAt) || Date.now(), encode({ ...doc, key: String(key) }))
        const n = count.get(ns).n
        if (n > max) pruneOld.run(ns, ns, n - max)
      },
      /** Many documents in one transaction (used by the batched trace store). */
      async putMany(entries) {
        tx(() => {
          for (const [key, doc] of entries) put.run(ns, String(key), Number(doc.savedAt) || Date.now(), encode({ ...doc, key: String(key) }))
          const n = count.get(ns).n
          if (n > max) pruneOld.run(ns, ns, n - max)
        })
      },
      async delete(key) {
        del.run(ns, String(key))
      },
      async list(limit = 50) {
        return list.all(ns, limit).map((r) => decode(r.data))
      },
    }
  }

  return { db, file: dbFile, migration, profileBackend, collection, close: () => db.close() }
}
