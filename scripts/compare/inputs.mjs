// Seeded random inputs for every input kind (used by tests and scripts/compare/generators.mjs).
// `validateFor` is passed in so the same generator works against any checkout.

export function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function randomInput(algo, r) {
  const int = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1))
  const pick = (xs) => xs[int(0, xs.length - 1)]
  switch (algo.inputKind) {
    case 'array_search': {
      const n = int(2, 16)
      let values = Array.from({ length: n }, () => int(-20, 99))
      if (algo.rules?.sorted) values = [...new Set(values)].sort((a, b) => a - b)
      if (values.length < 2) values = [1, 2]
      return { values, target: r() < 0.7 ? pick(values) : int(-25, 105) }
    }
    case 'array_sort': {
      const n = int(2, 16)
      const values = Array.from({ length: n }, () => int(-20, 99))
      if (r() < 0.2) values.sort((a, b) => a - b)
      return { values }
    }
    case 'graph': {
      const n = int(2, algo.rules?.maxNodes ? Math.min(algo.rules.maxNodes, 8) : 8)
      const nodes = Array.from({ length: n }, (_, i) => `N${i}`)
      const directed = algo.rules?.directed === true ? true : algo.rules?.directed === false ? false : r() < 0.5
      const edges = []
      const seen = new Set()
      // a spanning chain first so "connected" rules usually pass
      for (let i = 1; i < n; i++) if (r() < 0.9) edges.push({ from: nodes[int(0, i - 1)], to: nodes[i] })
      const extra = int(0, Math.min(12, n * 2))
      for (let k = 0; k < extra; k++) {
        const a = pick(nodes)
        const b = pick(nodes)
        if (a !== b) edges.push({ from: a, to: b })
      }
      const out = []
      for (const e of edges) {
        const key = directed ? `${e.from}>${e.to}` : [e.from, e.to].sort().join('|')
        if (seen.has(key)) continue
        seen.add(key)
        const negOk = directed && !algo.rules?.noNegative && r() < 0.15
        out.push({ ...e, weight: negOk ? int(-5, -1) : int(1, 20) })
      }
      if (algo.rules?.directed === true && !algo.rules?.weighted) out.forEach((e) => delete e.weight)
      const g = { nodes, edges: out.slice(0, 30), directed, source: nodes[0], target: nodes[n - 1] }
      if (algo.rules?.heuristic && r() < 0.85) g.heuristic = consistentHeuristic(g, r())
      return g
    }
    case 'knapsack': {
      const n = int(1, 8)
      return { items: Array.from({ length: n }, (_, i) => ({ name: `I${i}`, weight: int(1, 12), value: int(1, 60) })), capacity: int(1, 30) }
    }
    case 'activities': {
      const n = int(1, 12)
      return {
        activities: Array.from({ length: n }, (_, i) => {
          const start = int(8, 18) + (r() < 0.5 ? 0.5 : 0)
          return { name: `A${i}`, start, end: start + int(1, 3) * 0.5 }
        }),
      }
    }
    case 'strings': {
      const s = () => Array.from({ length: int(1, 10) }, () => pick(['A', 'C', 'G', 'T', 'X'])).join('')
      return { a: s(), b: s() }
    }
    case 'coins': {
      const coins = [...new Set([1, ...Array.from({ length: int(1, 5) }, () => int(2, 12))])].sort((a, b) => a - b).slice(0, 6)
      return { coins: r() < 0.15 ? coins.filter((c) => c !== 1) : coins, amount: int(1, 40) }
    }
    default:
      throw new Error(`no random input for ${algo.inputKind}`)
  }
}

/** A consistent A* estimate: floor(scale × true distance to the target); unreachable nodes get 999. */
export function consistentHeuristic({ nodes, edges, directed, target }, scale = 1) {
  const d = Object.fromEntries(nodes.map((n) => [n, Infinity]))
  d[target] = 0
  const done = new Set()
  for (;;) {
    let u = null
    for (const n of nodes) if (!done.has(n) && d[n] < Infinity && (u == null || d[n] < d[u])) u = n
    if (u == null) break
    done.add(u)
    // walk edges backwards: x -> u costs w, so d[x] <= w + d[u]
    for (const e of edges) {
      const w = e.weight ?? 1
      if (e.to === u && w + d[u] < d[e.from]) d[e.from] = w + d[u]
      if (!directed && e.from === u && w + d[u] < d[e.to]) d[e.to] = w + d[u]
    }
  }
  return Object.fromEntries(nodes.map((n) => [n, d[n] === Infinity ? 999 : Math.floor(scale * d[n])]))
}

/** n valid random inputs for one algorithm (invalid draws are skipped). */
export function validInputs(algoId, algo, validateFor, n, seed) {
  const r = rng(seed)
  const out = []
  for (let tries = 0; out.length < n && tries < n * 40; tries++) {
    const input = randomInput(algo, r)
    if (validateFor(algoId, input).valid) out.push(input)
  }
  return out
}
