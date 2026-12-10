// Long-term memory: one JSON file of student profiles. Simple, portable, and easy to inspect.
// Swap this module for MongoDB/SQLite later; the agent only uses getProfile/record*.
//
// v9 hardening (the file format is unchanged, old files load as-is):
//   - profiles live in a Map, never in a plain object keyed by user input (no prototype pollution);
//     ids must match ^[A-Za-z0-9_-]{1,64}$ and "__proto__", "constructor", "prototype" are refused;
//   - a corrupt file is renamed to profiles.corrupt-<timestamp>.json and never overwritten;
//     malformed entries are skipped;
//   - writes are async and atomic (temp file + fsync + rename), single-flight, debounced 100 ms
//     with a 1 s max wait; a failed write is retried after 1 s and reported by status();
//   - reading a profile never creates one; PROFILE_LIMIT caps how many are stored.
//
// v10: an optional `backend` ({ load(), save(changedEntries) }) replaces the JSON file, so the same
// store logic (debounce, max wait, retry, limits, status) runs on top of SQLite (server/storage/).
//
// v11: a `lazy` backend (the hosted database, server/storage/supabase.js) loads nothing at start.
// ensure(id) fetches one student before a request uses them, so several server instances can share one
// database: a profile is re-read when its cached copy is older than `freshMs`, unless this process has
// unsaved changes for it (local changes win until they are written). At most `cacheMax` clean profiles
// stay in memory; the profile limit does not apply (the database holds them).

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'

export const ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const RESERVED = new Set(['__proto__', 'constructor', 'prototype'])

export function isValidId(id) {
  return typeof id === 'string' && ID_RE.test(id) && !RESERVED.has(id)
}

export class ProfileIdError extends Error {
  constructor(id) {
    super('invalid student id')
    this.status = 400
    this.expose = true
    this.id = id
  }
}
export class ProfileLimitError extends Error {
  constructor() {
    super('Profile limit reached on this server.')
    this.status = 503
    this.expose = true
  }
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Normalise one stored entry; returns null if it is not usable. */
export function reviveProfile(id, raw) {
  if (!isValidId(id) || !isObj(raw)) return null
  const studied = {}
  if (isObj(raw.studied)) for (const [k, v] of Object.entries(raw.studied)) if (!RESERVED.has(k) && isObj(v) && Number.isFinite(v.count)) studied[k] = { count: v.count, last: typeof v.last === 'string' ? v.last : null }
  const tutorQuestions = {}
  if (isObj(raw.tutorQuestions)) for (const [k, v] of Object.entries(raw.tutorQuestions)) if (!RESERVED.has(k) && Number.isFinite(v)) tutorQuestions[k] = v
  const recommended = Array.isArray(raw.recommended) ? raw.recommended.filter((r) => isObj(r) && typeof r.algoId === 'string').slice(0, 30) : []
  // keep any extra fields written by newer versions (forward compatible)
  return { ...raw, id, name: typeof raw.name === 'string' ? raw.name : null, createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(), studied, recommended, tutorQuestions }
}

const blank = (id) => ({ id, name: null, createdAt: new Date().toISOString(), studied: {}, recommended: [], tutorQuestions: {} })

export function createProfileStore(dataDir, { debounceMs = 100, maxWaitMs = 1000, retryMs = 1000, limit = Number(process.env.PROFILE_LIMIT) || 100000, now = () => Date.now(), log = () => {}, backend = null, freshMs = 2000, cacheMax = 5000 } = {}) {
  const file = path.join(dataDir, 'profiles.json')
  const tmp = `${file}.tmp`
  const db = new Map()
  const dirty = new Set() // ids changed since the last save (used by a backend that saves rows)
  const lazy = !!backend?.lazy
  const fetchedAt = new Map() // v11 lazy backend: id → when it was last read from the database
  const saving = new Set() // ids in the write that is in flight
  const status = { ok: true, lastError: null, lastSavedAt: null, lastFailedAt: null, quarantined: null, skipped: 0, writes: 0, failures: 0 }

  // ---------------------------------------------------------------- load
  if (backend) {
    for (const [id, raw] of backend.load()) {
      const p = reviveProfile(id, raw)
      if (p) db.set(id, p)
      else status.skipped++
    }
    if (status.skipped) log({ level: 'warn', msg: 'skipped malformed profile entries', count: status.skipped })
  } else {
    try {
      fs.mkdirSync(dataDir, { recursive: true })
    } catch (e) {
      status.ok = false
      status.lastError = `cannot create data dir: ${e.message}`
    }
  }
  if (!backend && fs.existsSync(file)) {
    let parsed
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!isObj(parsed)) throw new Error('top level is not an object')
    } catch (e) {
      const dest = path.join(dataDir, `profiles.corrupt-${new Date(now()).toISOString().replace(/[:.]/g, '-')}.json`)
      try {
        fs.renameSync(file, dest)
        status.quarantined = dest
        log({ level: 'error', msg: 'profiles.json is corrupt; quarantined', file: dest, error: e.message })
      } catch (re) {
        // Could not move it away: refuse to ever overwrite it.
        status.ok = false
        status.lastError = `corrupt profiles.json could not be quarantined: ${re.message}`
      }
      parsed = null
    }
    if (parsed)
      for (const [id, raw] of Object.entries(parsed)) {
        const p = reviveProfile(id, raw)
        if (p) db.set(id, p)
        else status.skipped++
      }
    if (status.skipped) log({ level: 'warn', msg: 'skipped malformed profile entries', count: status.skipped })
  }
  const readOnly = !status.ok // a corrupt file we could not move: never write over it

  // ---------------------------------------------------------------- writes
  let timer = null
  let dirtySince = 0 // time of the first unsaved change (0 = clean)
  let writing = null // promise of the in-flight write
  let retryTimer = null

  const serialize = () => JSON.stringify(Object.fromEntries(db), null, 2)

  async function writeOnce() {
    if (backend) {
      const ids = [...dirty]
      dirty.clear()
      dirtySince = 0
      for (const id of ids) saving.add(id)
      try {
        await backend.save(ids.map((id) => [id, db.get(id)]).filter(([, p]) => p))
        for (const id of ids) fetchedAt.set(id, now())
      } catch (e) {
        for (const id of ids) dirty.add(id)
        throw e
      } finally {
        for (const id of ids) saving.delete(id)
      }
      if (lazy) evict()
      return
    }
    const data = serialize()
    dirtySince = 0
    dirty.clear()
    const fh = await fsp.open(tmp, 'w')
    try {
      await fh.writeFile(data)
      await fh.sync()
    } finally {
      await fh.close()
    }
    await fsp.rename(tmp, file)
  }

  function startWrite() {
    if (writing || readOnly) return writing
    clearTimeout(timer)
    timer = null
    writing = (async () => {
      try {
        await writeOnce()
        status.ok = true
        status.lastError = null
        status.lastSavedAt = new Date(now()).toISOString()
        status.writes++
      } catch (e) {
        status.ok = false
        status.lastError = e.message
        status.lastFailedAt = new Date(now()).toISOString()
        status.failures++
        if (!dirtySince) dirtySince = now()
        log({ level: 'error', msg: 'profile save failed; retrying', error: e.message, retryMs })
        clearTimeout(retryTimer)
        retryTimer = setTimeout(() => startWrite(), retryMs)
        retryTimer.unref?.()
      } finally {
        writing = null
      }
      if (dirtySince && status.ok) schedule()
    })()
    return writing
  }

  function schedule() {
    if (readOnly) return
    const t = now()
    if (!dirtySince) dirtySince = t
    if (writing) return // the write's finally re-schedules
    clearTimeout(timer)
    const wait = Math.max(0, Math.min(debounceMs, maxWaitMs - (t - dirtySince)))
    timer = setTimeout(startWrite, wait)
    timer.unref?.()
  }

  // ---------------------------------------------------------------- API
  const key = (studentId) => {
    const id = studentId === undefined || studentId === null || studentId === '' ? 'anonymous' : studentId
    if (!isValidId(id)) throw new ProfileIdError(id)
    return id
  }
  const getOrCreate = (studentId) => {
    const id = key(studentId)
    let p = db.get(id)
    if (!p) {
      if (!lazy && db.size >= limit) throw new ProfileLimitError()
      p = blank(id)
      db.set(id, p)
    }
    dirty.add(id)
    return p
  }
  const view = (p) => {
    const struggles = Object.entries(p.tutorQuestions)
      .filter(([, n]) => n >= 3)
      .map(([algo]) => algo)
    return { ...structuredClone(p), struggles }
  }

  /** Lazy backend: drop the oldest clean profiles beyond cacheMax (they are in the database). */
  function evict() {
    if (db.size <= cacheMax) return
    for (const id of db.keys()) {
      if (db.size <= cacheMax) break
      if (dirty.has(id) || saving.has(id)) continue
      db.delete(id)
      fetchedAt.delete(id)
    }
  }

  return {
    /**
     * v11: make sure this process has the student's current profile before a request uses it.
     * A no-op for the JSON and SQLite backends (everything is in memory). For the hosted database it
     * reads the row when the cached copy is older than freshMs, unless there are unsaved local changes.
     * Throws (503) when the database cannot be reached: answering from a blank profile could later
     * overwrite the student's real data.
     */
    async ensure(studentId) {
      if (!lazy) return
      const id = key(studentId)
      if (dirty.has(id) || saving.has(id)) return
      const at = fetchedAt.get(id)
      if (at !== undefined && now() - at < freshMs) return
      const raw = await backend.fetch(id)
      if (dirty.has(id) || saving.has(id)) return // changed while we were reading: local changes win
      const p = raw ? reviveProfile(id, raw) : null
      db.delete(id) // re-insert: the Map's order is the cache's recency order
      if (p) db.set(id, p)
      fetchedAt.set(id, now())
      evict()
    },
    /** Never creates a profile: unknown ids get a blank (unsaved) one. */
    getProfile(studentId) {
      const id = key(studentId)
      return view(db.get(id) || blank(id))
    },
    has(studentId) {
      return isValidId(studentId) && db.has(studentId)
    },
    canCreate(studentId) {
      return db.has(key(studentId)) || db.size < limit
    },
    setName(studentId, name) {
      getOrCreate(studentId).name = String(name || '').slice(0, 40) || null
      schedule()
    },
    recordStudied(studentId, algoId) {
      const p = getOrCreate(studentId)
      if (RESERVED.has(algoId)) return
      const s = Object.hasOwn(p.studied, algoId) ? p.studied[algoId] : (p.studied[algoId] = { count: 0, last: null })
      s.count++
      s.last = new Date(now()).toISOString()
      schedule()
    },
    recordRecommendation(studentId, algoId, problem) {
      const p = getOrCreate(studentId)
      p.recommended.unshift({ algoId, problem: String(problem).slice(0, 200), at: new Date(now()).toISOString() })
      p.recommended = p.recommended.slice(0, 30)
      schedule()
    },
    recordTutorQuestion(studentId, algoId) {
      const p = getOrCreate(studentId)
      if (RESERVED.has(algoId)) return
      p.tutorQuestions[algoId] = (Object.hasOwn(p.tutorQuestions, algoId) ? p.tutorQuestions[algoId] : 0) + 1
      schedule()
    },
    /** v10: change a profile with a function (creates it if needed); used for plans, quiz history, flags. */
    update(studentId, fn) {
      const p = getOrCreate(studentId)
      fn(p)
      schedule()
      return view(p)
    },
    /** Write everything now (awaits any in-flight write first). Resolves when the data is on disk. */
    async flush() {
      clearTimeout(timer)
      timer = null
      if (writing) await writing
      if (dirtySince && !readOnly) await startWrite()
      if (!status.ok) throw new Error(status.lastError || 'save failed')
    },
    status() {
      return { ...status, profiles: db.size, pending: !!dirtySince, limit: lazy ? null : limit, readOnly, backend: backend ? backend.kind || 'custom' : 'json', ...(lazy ? { cached: db.size, cacheMax } : {}) }
    },
    size: () => db.size,
    close() {
      clearTimeout(timer)
      clearTimeout(retryTimer)
    },
  }
}
