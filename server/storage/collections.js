// Checkpoints and run traces, on top of any "collection" (get/put/delete/list by key).
// Both storage backends (SQLite and JSON files) provide collections, so this logic is shared.

/** Graph checkpointer with the same interface as MemoryCheckpointer, persisted to storage. */
export function createCheckpointer(collection, { ttlMs = 24 * 60 * 60 * 1000, now = () => Date.now() } = {}) {
  return {
    durable: true,
    async get(threadId) {
      const doc = await collection.get(`cp:${threadId}`)
      if (!doc) return null
      if (now() - doc.savedAt > ttlMs) {
        await collection.delete(`cp:${threadId}`)
        return null
      }
      return doc.checkpoint
    },
    async put(threadId, checkpoint) {
      await collection.put(`cp:${threadId}`, { checkpoint, savedAt: now() })
    },
    async delete(threadId) {
      await collection.delete(`cp:${threadId}`)
    },
  }
}

/** Persisted run traces: one record per agent run (events, handoffs, usage, final status). */
export function createTraceStore(collection, { now = () => Date.now() } = {}) {
  return {
    async put(runId, record) {
      await collection.put(`run:${runId}`, { record, savedAt: now() })
    },
    async get(runId) {
      return (await collection.get(`run:${runId}`))?.record ?? null
    },
    async list(limit = 50) {
      return (await collection.list(limit)).map((d) => d.record).filter(Boolean)
    },
  }
}

/** In-memory collection (tests, and apps created with an explicit profile store). */
export function createMemoryCollection({ max = 1000 } = {}) {
  const map = new Map()
  return {
    async get(key) {
      const v = map.get(String(key))
      return v ? structuredClone(v) : null
    },
    async put(key, doc) {
      map.delete(String(key))
      map.set(String(key), structuredClone({ ...doc, key: String(key) }))
      while (map.size > max) map.delete(map.keys().next().value)
    },
    async delete(key) {
      map.delete(String(key))
    },
    async list(limit = 50) {
      return [...map.values()].sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0)).slice(0, limit).map((d) => structuredClone(d))
    },
  }
}
