// Retrieval for the Mentor and the Coach (v13): BM25 by default (offline), blended with embeddings
// when they are configured and answer in time. Returns the items with ids, so answers can cite them.

import { createBm25 } from './bm25.js'
import { cosine } from './embeddings.js'

/**
 * @param {object} o
 * @param {object|null} o.embedder  from createEmbedder(), or null for lexical only
 */
export function createRetriever({ embedder = null } = {}) {
  return {
    method: embedder ? `bm25 + ${embedder.provider} embeddings` : 'bm25',
    /**
     * @returns {Promise<{ items: Array<{ id, kind, title, text, score, studentText? }>, method: string, note?: string }>}
     */
    async retrieve(query, docs, { k = 6, alwaysInclude = [] } = {}) {
      const bm = createBm25(docs).search(query, Math.max(k * 2, 12))
      let ranked = bm.map((r) => ({ doc: r.doc, score: r.score }))
      let method = 'bm25'
      let note
      if (embedder && docs.length) {
        try {
          const vecs = await embedder.embed([query, ...docs.map((d) => `${d.title}. ${d.text}`)])
          const q = vecs[0]
          if (q) {
            const max = Math.max(1e-9, ...bm.map((r) => r.score))
            const lex = new Map(bm.map((r) => [r.doc.id, r.score / max]))
            ranked = docs.map((d, i) => ({ doc: d, score: 0.5 * (lex.get(d.id) || 0) + 0.5 * Math.max(0, cosine(q, vecs[i + 1])) })).sort((a, b) => b.score - a.score)
            method = `bm25 + ${embedder.provider} embeddings`
          }
        } catch (e) {
          note = `Embeddings unavailable (${e.message}); used BM25 only.`
        }
      }
      const picked = []
      const seen = new Set()
      const take = (doc, score) => {
        if (!doc || seen.has(doc.id)) return
        seen.add(doc.id)
        picked.push({ id: doc.id, kind: doc.kind, title: doc.title, text: doc.text, score: Math.round(score * 1000) / 1000, ...(doc.studentText ? { studentText: true } : {}), ...(doc.algorithmId ? { algorithmId: doc.algorithmId } : {}) })
      }
      for (const id of alwaysInclude) take(docs.find((d) => d.id === id), 0)
      for (const r of ranked) {
        if (picked.length >= k + alwaysInclude.length) break
        if (r.score > 0) take(r.doc, r.score)
      }
      return { items: picked, method, ...(note ? { note } : {}) }
    },
  }
}
