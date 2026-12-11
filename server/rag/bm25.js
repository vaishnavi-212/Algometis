// A small BM25 retriever (v13), with no dependency. It works offline and is the default; optional
// embeddings (server/rag/embeddings.js) are blended in when configured.

const STOP = new Set(
  'a an the and or but if then else of to in on at for from by with without about into over under is are was were be been being am do does did have has had i me my you your we our it its this that these those what which who whom how why when where can could should would will shall may might must not no yes so than too very just also as up out off again more most some any each every all both few such only own same other there here their them they he she his her him us please tell show give want need know like get make use using used one two'.split(
    ' '
  )
)

// A few everyday synonyms students use, mapped to one term (applied to documents and queries alike)
const SYN = { fastest: 'shortest', quickest: 'shortest', cheapest: 'shortest', minimum: 'min', minimal: 'min', smallest: 'min', road: 'route', path: 'route', way: 'route', trip: 'route', travel: 'route', journey: 'route', navigation: 'route', routing: 'route', metro: 'route', stop: 'hop', city: 'place', town: 'place', location: 'place', node: 'place', vertex: 'place', vertice: 'place', course: 'task', job: 'task', prerequisite: 'depend', dependency: 'depend', order: 'sequence', ordering: 'sequence' }

/** Lower-case word tokens with light stemming; keeps short algorithm words (bfs, dfs, dp, lcs). */
export function tokens(text) {
  const out = []
  for (let w of String(text || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9]+/g) || []) {
    if (STOP.has(w) || (w.length < 2 && !/\d/.test(w))) continue
    if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3)
    else if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`
    else if (w.length > 4 && w.endsWith('es') && /(sh|ch|x|ss)es$/.test(w)) w = w.slice(0, -2)
    else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1)
    else if (w.length > 5 && w.endsWith('ed')) w = w.slice(0, -2)
    out.push(SYN[w] || w)
  }
  return out
}

/**
 * Build an index over docs [{ id, text, ... }].
 * @returns {{ search(query, k?): Array<{ doc, score }>, size: number }}
 */
export function createBm25(docs, { k1 = 1.2, b = 0.75 } = {}) {
  const rows = docs.map((doc) => {
    const tf = new Map()
    const toks = tokens(`${doc.title || ''} ${doc.text || ''}`)
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1)
    return { doc, tf, len: toks.length }
  })
  const N = rows.length
  const avg = rows.reduce((s, r) => s + r.len, 0) / Math.max(1, N)
  const df = new Map()
  for (const r of rows) for (const t of r.tf.keys()) df.set(t, (df.get(t) || 0) + 1)
  const idf = (t) => Math.log(1 + (N - (df.get(t) || 0) + 0.5) / ((df.get(t) || 0) + 0.5))
  return {
    size: N,
    search(query, k = 6) {
      const q = [...new Set(tokens(query))]
      if (!q.length) return []
      const scored = []
      for (const r of rows) {
        let s = 0
        for (const t of q) {
          const f = r.tf.get(t)
          if (!f) continue
          s += idf(t) * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * r.len) / (avg || 1))))
        }
        if (s > 0) scored.push({ doc: r.doc, score: s * (r.doc.boost || 1) })
      }
      return scored.sort((x, y) => y.score - x.score || String(x.doc.id).localeCompare(String(y.doc.id))).slice(0, k)
    },
  }
}
