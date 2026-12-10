// Checkpoints and run traces, on top of any "collection" (get/put/delete/list by key).
// Both storage backends (SQLite and JSON files) provide collections, so this logic is shared.

const END = '__end__'

/**
 * Graph checkpointer with the same interface as MemoryCheckpointer, persisted to storage.
 * Only resumable checkpoints (a paused graph) are written to disk. A finished run's final state
 * (next = END) is kept in a small in-memory map: callers read it at most once and then delete it,
 * so writing it to disk would only cost time on every request.
 */
export function createCheckpointer(collection, { ttlMs = 24 * 60 * 60 * 1000, now = () => Date.now(), maxFinished = 200 } = {}) {
  const finished = new Map()
  return {
    durable: true,
    async get(threadId) {
      const f = finished.get(threadId)
      if (f) return structuredClone(f)
      const doc = await collection.get(`cp:${threadId}`)
      if (!doc) return null
      if (now() - doc.savedAt > ttlMs) {
        await collection.delete(`cp:${threadId}`)
        return null
      }
      return doc.checkpoint
    },
    async put(threadId, checkpoint) {
      if (checkpoint && checkpoint.next === END) {
        finished.delete(threadId)
        finished.set(threadId, structuredClone(checkpoint))
        while (finished.size > maxFinished) finished.delete(finished.keys().next().value)
        await collection.delete(`cp:${threadId}`) // a resumable checkpoint of this thread is now stale
        return
      }
      finished.delete(threadId)
      await collection.put(`cp:${threadId}`, { checkpoint, savedAt: now() })
    },
    async delete(threadId) {
      finished.delete(threadId)
      await collection.delete(`cp:${threadId}`)
    },
  }
}

/**
 * Persisted run traces: one record per agent run (events, handoffs, usage, final status).
 * Writes are batched (write-behind, every `flushMs`): a run never waits for the disk, and a crash
 * loses at most the last `flushMs` of traces. flush() writes everything now (called on shutdown).
 */
export function createTraceStore(collection, { now = () => Date.now(), flushMs = 250, log = () => {} } = {}) {
  const pending = new Map()
  let timer = null
  let flushing = Promise.resolve()
  function flush() {
    clearTimeout(timer)
    timer = null
    if (!pending.size) return flushing
    const batch = [...pending]
    pending.clear()
    flushing = flushing.then(async () => {
      try {
        if (collection.putMany) await collection.putMany(batch)
        else for (const [k, doc] of batch) await collection.put(k, doc)
      } catch (e) {
        log({ level: 'error', msg: 'saving run traces failed', error: e.message, count: batch.length })
      }
    })
    return flushing
  }
  return {
    async put(runId, record) {
      pending.set(`run:${runId}`, { record, savedAt: now() })
      if (!timer) {
        timer = setTimeout(flush, flushMs)
        timer.unref?.()
      }
    },
    async get(runId) {
      const p = pending.get(`run:${runId}`)
      if (p) return structuredClone(p.record)
      await flushing
      return (await collection.get(`run:${runId}`))?.record ?? null
    },
    async list(limit = 50) {
      await flush()
      return (await collection.list(limit)).map((d) => d.record).filter(Boolean)
    },
    flush,
    pending: () => pending.size,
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
