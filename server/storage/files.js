// Small file helpers for the JSON storage backend: atomic writes and one-file-per-key collections.

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { encode, decode } from './codec.js'

/** Write a file atomically: temp file + fsync + rename (readers never see half a file). */
export async function writeFileAtomic(file, data, { sync = true } = {}) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  const fh = await fsp.open(tmp, 'w')
  try {
    await fh.writeFile(data)
    if (sync) await fh.sync()
  } finally {
    await fh.close()
  }
  try {
    await fsp.rename(tmp, file)
  } catch (e) {
    await fsp.rm(tmp, { force: true })
    throw e
  }
}

/**
 * A directory of JSON documents, one per key. Keys are hashed into file names, so any key is
 * safe (no path traversal, and ":" works on Windows). Oldest documents beyond `max` are pruned.
 */
export function createFileCollection(dir, { max = 1000, pruneEvery = 50, sync = true } = {}) {
  fs.mkdirSync(dir, { recursive: true })
  const nameOf = (key) => `${crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 40)}.json`
  const fileOf = (key) => path.join(dir, nameOf(key))
  // Which documents exist (this process is the only writer): lookups of absent keys, the common
  // case for checkpoints, cost no file-system call.
  const present = new Set(fs.readdirSync(dir).filter((n) => n.endsWith('.json')))
  let puts = 0
  async function prune() {
    const names = (await fsp.readdir(dir)).filter((n) => n.endsWith('.json'))
    if (names.length <= max) return
    const stats = await Promise.all(names.map(async (n) => ({ n, t: (await fsp.stat(path.join(dir, n)).catch(() => ({ mtimeMs: 0 }))).mtimeMs })))
    stats.sort((a, b) => a.t - b.t)
    await Promise.all(stats.slice(0, names.length - max).map((s) => (present.delete(s.n), fsp.rm(path.join(dir, s.n), { force: true }))))
  }
  return {
    async get(key) {
      if (!present.has(nameOf(key))) return null
      try {
        const doc = decode(await fsp.readFile(fileOf(key), 'utf8'))
        return doc && doc.key === String(key) ? doc : null
      } catch {
        return null // missing or unreadable: treated as absent (never crashes a request)
      }
    },
    async put(key, doc) {
      await writeFileAtomic(fileOf(key), encode({ ...doc, key: String(key) }), { sync })
      present.add(nameOf(key))
      if (++puts % pruneEvery === 0) await prune()
    },
    async delete(key) {
      if (!present.delete(nameOf(key))) return
      await fsp.rm(fileOf(key), { force: true })
    },
    async list(limit = 50) {
      const names = (await fsp.readdir(dir)).filter((n) => n.endsWith('.json'))
      const docs = await Promise.all(names.map(async (n) => decode(await fsp.readFile(path.join(dir, n), 'utf8').catch(() => 'null'))))
      return docs.filter(Boolean).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0)).slice(0, limit)
    },
    prune,
  }
}
