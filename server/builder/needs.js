// Spotting when a student's problem or code needs an algorithm that is not among the 22 built-ins
// (v13). Used by Solve (unmatched stories) and Code Review (unrecognised code) to offer the Builder,
// and by the Builder to find the closest verified algorithm when building fails.

import { ALGORITHMS } from '../../shared/registry.js'
import { RECIPES } from './recipes.js'

// Well-known algorithms outside the catalog, by the words students use for them.
const KNOWN = [
  ...RECIPES.map((r) => ({ re: r.match, name: r.spec.name })),
  { re: /\brabin[- ]?karp|rolling hash\b/i, name: 'Rabin–Karp string search' },
  { re: /\bz[- ]algorithm\b/i, name: 'Z-algorithm' },
  { re: /\bmanacher\b|longest palindrom/i, name: 'Manacher’s longest palindrome' },
  { re: /\bfloyd[- ]?warshall|all[- ]pairs shortest/i, name: 'Floyd–Warshall all-pairs shortest paths' },
  { re: /\bbellman[- ]?ford|negative (edge )?weights?\b/i, name: 'Bellman–Ford shortest paths' },
  { re: /\bkruskal\b|minimum spanning tree with union/i, name: 'Kruskal’s minimum spanning tree' },
  { re: /\b(tarjan|kosaraju)\b|strongly connected/i, name: 'Strongly connected components (Kosaraju)' },
  { re: /\bsegment tree\b|range (sum|minimum) quer/i, name: 'Segment tree' },
  { re: /\bfenwick|binary indexed tree\b/i, name: 'Fenwick tree (binary indexed tree)' },
  { re: /\bsieve\b|primes? (up to|below|less than)\b/i, name: 'Sieve of Eratosthenes' },
  { re: /\bkadane\b|maximum (sum )?subarray\b/i, name: 'Kadane’s maximum subarray' },
  { re: /\bsubset sum\b/i, name: 'Subset sum (DP)' },
  { re: /\blongest increasing subsequence\b|\blis\b/i, name: 'Longest increasing subsequence' },
  { re: /\bsudoku\b/i, name: 'Sudoku solver (backtracking)' },
  { re: /\btravell?ing salesman|\btsp\b/i, name: 'Travelling salesman (Held–Karp DP)' },
  { re: /\bgcd\b|greatest common divisor|euclid/i, name: 'Euclid’s GCD' },
  { re: /\bheap ?sort\b/i, name: 'Heap sort' },
  { re: /\bcounting sort|radix sort\b/i, name: 'Radix sort' },
]

const words = (s) => new Set(String(s || '').toLowerCase().match(/[a-z]{3,}/g) || [])
const builtinNames = Object.entries(ALGORITHMS).map(([id, a]) => ({ id, name: a.name.toLowerCase(), short: a.name.toLowerCase().split(' (')[0] }))

/**
 * Which algorithm outside the catalog a text needs, if any.
 * @returns {{ name: string } | null}
 */
export function identifyNeed(text) {
  const t = String(text || '')
  if (!t.trim()) return null
  const hit = KNOWN.find((k) => k.re.test(t))
  if (!hit) return null
  // a built-in with the same name wins (the catalog already has it)
  const low = hit.name.toLowerCase()
  if (builtinNames.some((b) => low.startsWith(b.short))) return null
  return { name: hit.name }
}

/** A built-in algorithm id named in a request (then nothing needs to be built). */
export function builtinNamed(text) {
  const norm = (x) => x.toLowerCase().replace(/[\s_-]+/g, ' ').trim()
  const t = norm(String(text || ''))
  if (!t) return null
  return builtinNames.find((b) => t === norm(b.short) || t === norm(b.name) || t === norm(b.id))?.id || null
}

/** The verified built-in algorithm closest to a request (word overlap with name and description). */
export function closestBuiltin(text) {
  const w = words(text)
  let best = null
  for (const [id, a] of Object.entries(ALGORITHMS)) {
    const aw = words(`${a.name} ${a.whenToUse} ${a.category}`)
    let score = 0
    for (const x of w) if (aw.has(x)) score++
    if (!best || score > best.score) best = { id, name: a.name, score }
  }
  return best && best.score > 0 ? { id: best.id, name: best.name } : { id: 'bfs', name: ALGORITHMS.bfs.name }
}
