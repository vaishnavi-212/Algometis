// Optional embeddings for retrieval (v13). Off unless EMBEDDINGS_PROVIDER is set. Free options:
//   gemini   Google AI Studio's embedding model (free tier; reuses GEMINI_API_KEY unless EMBEDDINGS_API_KEY is set)
//   mistral  mistral-embed (free "Experiment" plan; reuses MISTRAL_API_KEY unless EMBEDDINGS_API_KEY is set)
// Vectors are cached by content hash in a storage collection (on Supabase: the docs table, as JSON).
// The corpus is small (tens of documents per request), so similarity is computed here; pgvector
// is not needed. Any failure (quota, timeout, network) makes the retriever fall back to BM25.

import crypto from 'node:crypto'

const DEFAULT_MODEL = { gemini: 'gemini-embedding-001', mistral: 'mistral-embed' }

export function createEmbedder({ provider, apiKey, model, dims = 256, timeoutMs = 2500, fetchImpl = globalThis.fetch, cache = null, maxNewPerCall = 32 } = {}) {
  provider = String(provider || '').toLowerCase()
  if (!provider || provider === 'off' || !DEFAULT_MODEL[provider]) return null
  if (!apiKey) return null
  model ||= DEFAULT_MODEL[provider]
  const stats = { calls: 0, failures: 0, cached: 0, lastError: null }
  const keyOf = (text) => crypto.createHash('sha256').update(`${provider}:${model}:${dims}:${text}`).digest('hex').slice(0, 40)

  async function remote(texts) {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    try {
      stats.calls++
      if (provider === 'gemini') {
        const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:batchEmbedContents`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({ requests: texts.map((text) => ({ model: `models/${model}`, content: { parts: [{ text }] }, outputDimensionality: dims })) }),
          signal: ac.signal,
        })
        if (!res.ok) throw new Error(`embeddings HTTP ${res.status}`)
        const j = await res.json()
        return j.embeddings.map((e) => e.values)
      }
      const res = await fetchImpl('https://api.mistral.ai/v1/embeddings', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model, input: texts }),
        signal: ac.signal,
      })
      if (!res.ok) throw new Error(`embeddings HTTP ${res.status}`)
      const j = await res.json()
      return j.data.map((d) => d.embedding)
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    provider,
    model,
    stats: () => ({ ...stats }),
    /** Vectors for texts (null where one could not be computed). Throws only if nothing is available. */
    async embed(texts) {
      const out = new Array(texts.length).fill(null)
      const missing = []
      for (let i = 0; i < texts.length; i++) {
        const hit = cache ? await cache.get(keyOf(texts[i])).catch(() => null) : null
        if (hit?.v) {
          out[i] = hit.v
          stats.cached++
        } else missing.push(i)
      }
      const todo = missing.slice(0, maxNewPerCall)
      if (todo.length) {
        try {
          const vecs = await remote(todo.map((i) => texts[i].slice(0, 2000)))
          todo.forEach((i, j) => {
            const v = vecs[j]?.map((x) => Math.round(x * 1e4) / 1e4)
            if (!v) return
            out[i] = v
            cache?.put(keyOf(texts[i]), { v, savedAt: Date.now() }).catch(() => {})
          })
        } catch (e) {
          stats.failures++
          stats.lastError = e.name === 'AbortError' ? 'timeout' : e.message
          if (out.every((v) => v === null)) throw new Error(stats.lastError)
        }
      }
      return out
    },
  }
}

export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0
}
