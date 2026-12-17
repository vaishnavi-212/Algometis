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
  // Only suggest a related technique. A shared filler word is not a match.
  if (/\b(sudoku|backtracking)\b/i.test(text)) return { id: 'dfs', name: ALGORITHMS.dfs.name }
  if (/\b(segment tree|interval search)\b/i.test(text)) return { id: 'binary_search', name: ALGORITHMS.binary_search.name }
  const w = words(text)
  for (const word of 'the and for with this that from algorithm how want learn teach about show example build using please visualize'.split(' ')) w.delete(word)
  let best = null
  for (const [id, a] of Object.entries(ALGORITHMS)) {
    const aw = words(`${a.name} ${a.whenToUse} ${a.category}`)
    let score = 0
    for (const x of w) if (aw.has(x)) score++
    if (!best || score > best.score) best = { id, name: a.name, score }
  }
  return best && best.score > 0 ? { id: best.id, name: best.name } : null
}

// Keep the intent across a clarification even if the next message is just a name.
export function visualizationTarget(message, answering = false) {
  const text = message.trim().replace(/[?.!]+$/, '')
  const visual = /\b(?:vi[sz]uali[sz](?:e|er|ation)|animate|animation)\b/i
  const known = identifyNeed(text)
  if (known?.name === 'Round Robin') {
    const bursts = text.match(/\bbursts?(?: times?)?\s*[:=]?\s*\[?\s*(\d+(?:\s*,\s*\d+)*)/i)
    const quantum = text.match(/\bquantum\s*(?:of|is|:|=)?\s*(\d+)/i)
    if (bursts || quantum) known.input = { bursts: bursts ? bursts[1].split(',').map(Number) : [4, 2], quantum: quantum ? Number(quantum[1]) : 2 }
  }
  if (!answering && !visual.test(text)) {
    if (/\b(?:learn|teach|understand|explain|study)\b/i.test(text)) return null
    return known && (known.input || findStandalone(text, known.name) || /^(?:show me |build |generate |create |i want )(?:an? )?/i.test(text)) ? known : null
  }
  const candidate = text.replace(/\s+(?:vi[sz]uali[sz](?:er|ation)|animation)(?:\s+please)?$/i, '').replace(/^.*?\b(?:vi[sz]uali[sz](?:e|er|ation)|animate|animation)\s+(?:for |of |on |the )?/i, '')
    .replace(visual, '').replace(/^(?:please |show me |give me |can i get |an? |the )+/i, '')
    .replace(/\s+(?:please|as an? example|with .*)$/i, '').trim()
  const builtin = builtinNamed(candidate)
  if (builtin) return { builtin }
  if (known) return known
  if (!candidate || /^(?:a|an|the|can i get|show me|please)$/i.test(candidate) || /^(?:as )?(?:an? )?(?:example|algo(?:rithm)?|sorting|something|one)$/i.test(candidate)) return {}
  return /^[a-z][a-z0-9 '+*-]{0,69}$/i.test(candidate) && candidate.split(/ +/).length <= 6 ? { name: candidate } : null
}

function findStandalone(text, name) {
  return name.toLowerCase() === text.toLowerCase() || RECIPES.some(r =>
    r.spec.name === name && (r.spec.aliases.some(a => a.toLowerCase() === text.toLowerCase()) || text.match(r.match)?.[0] === text))
}
