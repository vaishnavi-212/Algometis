// Test inputs for executed grading, generated from the catalog's own step generators.
//
// The submission is a whole program that reads stdin and writes stdout in the documented
// "AlgoMetis I/O format" (IO_FORMATS below). Expected answers come from the reference generators
// in shared/algorithms (run in counting mode); multi-solution problems use a checker that accepts
// any valid answer (any index of the target, any valid topological order).
//
// Tiers: small (boundary and edge cases first), medium (random), large (adversarial).

import { GENERATORS } from '../../shared/algorithms/index.js'
import { counting } from '../../shared/util.js'

/** A tiny seeded PRNG (mulberry32) so every review generates the same tests. */
export function rng(seed = 1) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const ints = (r, n, lo, hi) => Array.from({ length: n }, () => lo + Math.floor(r() * (hi - lo + 1)))
const ref = (id, input) => counting(() => GENERATORS[id].run(structuredClone(input))).result

// The step generators record every animation step, which is too slow for 10⁵ items. Large tiers use
// these plain reference functions instead; tests/v13-review.test.mjs checks that they agree with the
// generators on every small and medium input.
export const FAST = {
  sort: (values) => [...values].sort((a, b) => a - b),
  coins: (coins, amount) => {
    const dp = new Array(amount + 1).fill(Infinity)
    dp[0] = 0
    for (let x = 1; x <= amount; x++) for (const c of coins) if (c <= x && dp[x - c] + 1 < dp[x]) dp[x] = dp[x - c] + 1
    return dp[amount] === Infinity ? -1 : dp[amount]
  },
  edit: (a, b) => {
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
    for (let i = 1; i <= a.length; i++) {
      const cur = [i]
      for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = cur
    }
    return prev[b.length]
  },
  lcs: (a, b) => {
    let prev = new Array(b.length + 1).fill(0)
    for (let i = 1; i <= a.length; i++) {
      const cur = [0]
      for (let j = 1; j <= b.length; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1])
      prev = cur
    }
    return prev[b.length]
  },
  knapsack: (items, capacity) => {
    const dp = new Array(capacity + 1).fill(0)
    for (const [w, v] of items) for (let c = capacity; c >= w; c--) dp[c] = Math.max(dp[c], dp[c - w] + v)
    return dp[capacity]
  },
  topo: (n, edges) => {
    const indeg = new Array(n).fill(0)
    const adj = Array.from({ length: n }, () => [])
    for (const [u, v] of edges) adj[u].push(v), indeg[v]++
    const q = []
    for (let i = 0; i < n; i++) if (!indeg[i]) q.push(i)
    for (let h = 0; h < q.length; h++) for (const v of adj[q[h]]) if (!--indeg[v]) q.push(v)
    return q
  },
}
// medium and small inputs stay below these sizes so the generators can be the reference
const viaGenerator = (tier) => tier !== 'large'
const tokens = (s) => String(s ?? '').trim().split(/\s+/).filter(Boolean)

export const IO_FORMATS = {
  sort: { label: 'Sort integers', stdin: 'n, then n integers', stdout: 'the n integers in ascending order, space-separated' },
  search: { label: 'Search', stdin: 'n, then n integers, then the target', stdout: 'an index (0-based) where the target is, or -1' },
  topo: { label: 'Topological order', stdin: '"n m", then m lines "u v" (task u before task v), tasks numbered 0..n-1', stdout: 'a valid order of the n tasks, space-separated' },
  coins: { label: 'Fewest coins', stdin: '"k amount", then k coin values', stdout: 'the fewest coins that make the amount, or -1' },
  edit: { label: 'Edit distance', stdin: 'two lines: word a, word b', stdout: 'the edit distance' },
  lcs: { label: 'Longest common subsequence', stdin: 'two lines: string a, string b', stdout: 'the length of the LCS' },
  knapsack: { label: '0/1 knapsack', stdin: '"n W", then n lines "weight value"', stdout: 'the best total value' },
}

/** Which I/O family a catalog algorithm (or assignment category) belongs to. */
export function familyFor(algorithmId, category = null) {
  if (/_sort$/.test(algorithmId || '') && algorithmId !== 'topological_sort') return 'sort'
  if (/_search$/.test(algorithmId || '')) return 'search'
  const map = { topological_sort: 'topo', coin_change: 'coins', greedy_coin_change: 'coins', edit_distance: 'edit', lcs: 'lcs', knapsack_01: 'knapsack' }
  if (map[algorithmId]) return map[algorithmId]
  return { Sorting: 'sort', Searching: 'search' }[category] || null
}

const mk = (tier, name, stdin, expected, check, size) => ({ tier, name, stdin, expected, check, size })

function sortCases(r) {
  const c = (tier, name, values) => {
    const out = viaGenerator(tier) ? ref('merge_sort', { values }).answer : FAST.sort(values)
    return mk(tier, name, `${values.length}\n${values.join(' ')}\n`, out.join(' '), (got) => tokens(got).join(' ') === out.join(' '), values.length)
  }
  return [
    c('small', 'empty list (n = 0)', []),
    c('small', 'one item', [7]),
    c('small', 'duplicates', [3, 1, 3, 2, 1, 3]),
    c('small', 'negative numbers', [-5, 3, -1, 0, -5, 2]),
    c('small', 'already sorted', [1, 2, 3, 4, 5, 6]),
    c('small', 'reverse sorted', [9, 7, 5, 3, 1]),
    c('small', 'random', ints(r, 12, -50, 50)),
    c('medium', 'random, n = 300', ints(r, 300, -1e6, 1e6)),
    c('medium', 'many duplicates, n = 300', ints(r, 300, 0, 5)),
    c('large', 'reverse sorted, n = 100000 (adversarial)', Array.from({ length: 100000 }, (_, i) => 100000 - i)),
    c('large', 'random, n = 100000', ints(r, 100000, -1e9, 1e9)),
  ]
}

function searchCases(r, { sorted = true } = {}) {
  const c = (tier, name, values, target) => {
    const vs = sorted ? [...values].sort((a, b) => a - b) : values
    // the generator (linear search) confirms membership on small and medium inputs
    const anyIdx = viaGenerator(tier) ? ref('linear_search', { values: vs, target }).answer : vs.indexOf(target)
    const expected = anyIdx < 0 ? '-1' : `an index of ${target} (e.g. ${anyIdx})`
    const check = (got) => {
      const t = tokens(got)
      if (t.length !== 1 || !/^-?\d+$/.test(t[0])) return false
      const i = Number(t[0])
      return anyIdx < 0 ? i === -1 : vs[i] === target // any position of the target is accepted
    }
    return mk(tier, name, `${vs.length}\n${vs.join(' ')}\n${target}\n`, expected, check, vs.length)
  }
  const big = ints(r, 100000, -1e9, 1e9)
  return [
    c('small', 'empty list', [], 5),
    c('small', 'one item, present', [5], 5),
    c('small', 'one item, absent', [5], 4),
    c('small', 'first item', [1, 3, 5, 7, 9], 1),
    c('small', 'last item', [1, 3, 5, 7, 9], 9),
    c('small', 'duplicates of the target', [2, 4, 4, 4, 8], 4),
    c('small', 'absent, between items', [1, 3, 5, 7, 9], 6),
    c('medium', 'present, n = 300', ints(r, 300, 0, 1000), 500),
    c('large', 'absent, larger than every item, n = 100000 (adversarial)', big, 2e9),
    c('large', 'present, n = 100000', big, big[777]),
  ]
}

function topoCases(r) {
  const c = (tier, name, n, edges) => {
    const nodes = Array.from({ length: n }, (_, i) => String(i))
    const order = (viaGenerator(tier) ? ref('topological_sort', { nodes, edges: edges.map(([u, v]) => ({ from: String(u), to: String(v) })), directed: true }).answer || [] : FAST.topo(n, edges)).join(' ')
    const check = (got) => {
      const t = tokens(got).map(Number)
      if (t.length !== n || new Set(t).size !== n || t.some((x) => !Number.isInteger(x) || x < 0 || x >= n)) return false
      const pos = new Map(t.map((x, i) => [x, i]))
      return edges.every(([u, v]) => pos.get(u) < pos.get(v)) // any valid order is accepted
    }
    return mk(tier, name, `${n} ${edges.length}\n${edges.map((e) => e.join(' ')).join('\n')}\n`, `any valid order (e.g. ${order.slice(0, 60)})`, check, n + edges.length)
  }
  const dag = (n, m) => {
    const perm = Array.from({ length: n }, (_, i) => i).sort(() => r() - 0.5)
    const out = new Set()
    while (out.size < m) {
      const a = Math.floor(r() * n)
      const b = Math.floor(r() * n)
      if (a !== b) out.add(perm[Math.min(a, b)] + ',' + perm[Math.max(a, b)])
    }
    return [...out].map((s) => s.split(',').map(Number))
  }
  return [
    c('small', 'one task', 1, []),
    c('small', 'no dependencies', 4, []),
    c('small', 'a chain', 5, [[0, 1], [1, 2], [2, 3], [3, 4]]),
    c('small', 'two independent parts (disconnected)', 6, [[0, 1], [2, 3], [4, 5]]),
    c('medium', 'random DAG, 300 tasks', 300, dag(300, 900)),
    c('large', 'random DAG, 20000 tasks', 20000, dag(20000, 60000)),
  ]
}

const coinAnswer = (res) => (Number.isFinite(res.answer?.count) ? res.answer.count : -1)

function coinCases(r) {
  const c = (tier, name, coins, amount) => {
    const want = viaGenerator(tier) ? coinAnswer(ref('coin_change', { coins, amount })) : FAST.coins(coins, amount)
    return mk(tier, name, `${coins.length} ${amount}\n${coins.join(' ')}\n`, String(want), (got) => tokens(got).join(' ') === String(want), amount)
  }
  return [
    c('small', 'amount 0', [1, 2, 5], 0),
    c('small', 'greedy fails ({1, 3, 4}, 6)', [1, 3, 4], 6),
    c('small', 'impossible', [5, 10], 3),
    c('small', 'one coin', [7], 21),
    c('medium', 'amount 500', [1, 7, 23, 51], 500),
    c('large', 'amount 100000', [3, 7, 11, 29, 97], 100000),
  ]
}

function stringPairCases(r, id) {
  const letters = 'ACGT'
  const word = (n) => Array.from({ length: n }, () => letters[Math.floor(r() * 4)]).join('')
  const c = (tier, name, a, b) => {
    const want = viaGenerator(tier) ? (id === 'edit_distance' ? ref(id, { a, b }).answer.distance : ref(id, { a, b }).answer.length) : id === 'edit_distance' ? FAST.edit(a, b) : FAST.lcs(a, b)
    return mk(tier, name, `${a}\n${b}\n`, String(want), (got) => tokens(got).join(' ') === String(want), a.length + b.length)
  }
  return [
    c('small', 'both empty', '', ''),
    c('small', 'one empty', 'ABC', ''),
    c('small', 'equal', 'ALGO', 'ALGO'),
    c('small', 'classic', id === 'edit_distance' ? 'KITTEN' : 'AGGTAB', id === 'edit_distance' ? 'SITTING' : 'GXTXAYB'),
    c('medium', 'random, length 50', word(50), word(50)),
    c('large', 'random, length 1500', word(1500), word(1500)),
  ]
}

function knapsackCases(r) {
  const c = (tier, name, items, capacity) => {
    const want = viaGenerator(tier) ? ref('knapsack_01', { items: items.map(([w, v], i) => ({ name: `i${i}`, weight: w, value: v })), capacity }).answer.best : FAST.knapsack(items, capacity)
    return mk(tier, name, `${items.length} ${capacity}\n${items.map((x) => x.join(' ')).join('\n')}\n`, String(want), (got) => tokens(got).join(' ') === String(want), items.length * capacity)
  }
  const rand = (n) => Array.from({ length: n }, () => [1 + Math.floor(r() * 50), 1 + Math.floor(r() * 100)])
  return [
    c('small', 'no items', [], 10),
    c('small', 'capacity 0', [[1, 5]], 0),
    c('small', 'one item too heavy', [[11, 5]], 10),
    c('small', 'classic', [[5, 10], [4, 40], [6, 30], [3, 50]], 10),
    c('medium', '20 items, capacity 100', rand(20), 100),
    c('large', '200 items, capacity 10000', rand(200), 10000),
  ]
}

/** Generate the test cases for an I/O family. Same seed → same tests. */
export function generateTests(family, { seed = 13, sorted = true } = {}) {
  const r = rng(seed)
  switch (family) {
    case 'sort':
      return sortCases(r)
    case 'search':
      return searchCases(r, { sorted })
    case 'topo':
      return topoCases(r)
    case 'coins':
      return coinCases(r)
    case 'edit':
      return stringPairCases(r, 'edit_distance')
    case 'lcs':
      return stringPairCases(r, 'lcs')
    case 'knapsack':
      return knapsackCases(r)
    default:
      return []
  }
}

/** A short preview of a test input for evidence and counterexamples. */
export const preview = (stdin, max = 160) => {
  const s = String(stdin)
  return s.length > max ? `${s.slice(0, max)}… (${s.length} characters)` : s
}
