// The generated-algorithm catalog (v13): verified specs produced by the Algorithm Builder.
// Stored apart from the 22 verified built-ins (shared/registry.js), in the generated_algorithms table
// on Supabase or a named collection on the local backends.
//
// Visibility (human in the loop):
//   pending   visible only to the student whose request created it, badged "not yet reviewed"
//   approved  visible to everyone after an admin approves it (ADMIN_TOKEN)
//   rejected  hidden; kept so the same request is not rebuilt in a loop
// Duplicates are removed by canonical name (and aliases).

import crypto from 'node:crypto'
import { canonicalName } from './spec.js'

const studentHash = (studentId, salt = '') => (studentId && studentId !== 'anonymous' ? crypto.createHash('sha256').update(`gen:${salt}:${studentId}`).digest('hex').slice(0, 24) : null)

export function createGeneratedStore({ collection, salt = '', now = () => Date.now() } = {}) {
  let cache = null // id -> record (all statuses), loaded once and kept in step with writes
  const load = async () => {
    if (cache) return cache
    const list = collection ? await collection.list(500) : []
    cache ??= new Map(list.filter((r) => r && r.id).map((r) => [r.id, r]))
    return cache
  }
  const save = async (rec) => {
    rec.savedAt = now()
    if (collection) await collection.put(rec.id, rec)
    ;(await load()).set(rec.id, rec)
    return rec
  }
  // Serialize the duplicate check and write, including across asynchronous storage calls.
  let writes = Promise.resolve()
  const enqueue = (operation) => {
    const result = writes.then(operation)
    writes = result.catch(() => {})
    return result
  }
  const names = (rec) => [rec.canonical, ...(rec.aliasCanonicals || [])]
  const visibleTo = (rec, who) => rec.status === 'approved' || (rec.status === 'pending' && who && rec.createdBy === who)

  return {
    studentKey: (studentId) => studentHash(studentId, salt),
    async reload() {
      cache = null
      return load()
    },
    /** A non-rejected record with this name or alias (dedupe), regardless of who made it. */
    async findByName(name) {
      const c = canonicalName(name)
      if (!c) return null
      for (const rec of (await load()).values()) if (rec.status !== 'rejected' && names(rec).includes(c)) return rec
      return null
    },
    async get(id) {
      return (await load()).get(id) || null
    },
    /** Records a student may see: every approved one, plus their own pending ones. */
    async visible(studentId) {
      const who = studentHash(studentId, salt)
      return [...(await load()).values()].filter((r) => visibleTo(r, who))
    },
    async getVisible(id, studentId) {
      const rec = (await load()).get(id)
      return rec && visibleTo(rec, studentHash(studentId, salt)) ? rec : null
    },
    async approved() {
      return [...(await load()).values()].filter((r) => r.status === 'approved')
    },
    async all() {
      return [...(await load()).values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    },
    /** Store a spec that passed the verification gate, as pending. */
    addVerified({ spec, verification, sample, studentId, request }) {
      return enqueue(async () => {
        for (const name of [spec.name, ...(spec.aliases || [])]) {
          const dup = await this.findByName(name)
          if (dup) return { record: dup, duplicate: true }
        }
        let id = spec.id
        if ((await load()).has(id)) id = `${spec.id}_${crypto.randomBytes(2).toString('hex')}`
        const rec = {
          id,
          canonical: canonicalName(spec.name),
          aliasCanonicals: (spec.aliases || []).map(canonicalName).filter(Boolean).slice(0, 8),
          status: 'pending',
          spec: { ...spec, id },
          verification,
          sample,
          createdBy: studentHash(studentId, salt),
          request: String(request || '').slice(0, 300),
          createdAt: now(),
        }
        return { record: await save(rec), duplicate: false }
      })
    },
    async setStatus(id, status, note = '') {
      return enqueue(async () => {
        const rec = (await load()).get(id)
        if (!rec) return null
        return save({ ...rec, status, reviewNote: String(note || '').slice(0, 300), reviewedAt: now() })
      })
    },
  }
}
