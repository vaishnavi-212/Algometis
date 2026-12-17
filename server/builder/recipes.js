// Offline Algorithm Builder recipes (v13): hand-written specs the Builder submits when no LLM is
// configured (and the shape a live LLM is asked to follow). They are treated exactly like model
// output: parsed by the restricted-code allowlist, run only in the process sandbox, and shown only
// after the verification gate passes. Each oracle is a separate brute-force method, not a copy of run.

export const RECIPES = [
  {
    match: /\b(kmp|knuth|morris|pratt|substring search|pattern match(ing)?|string (search|match(ing)?)|find (a |the )?(word|pattern) in (a |the )?text)\b/i,
    spec: {
      id: 'kmp_search',
      name: 'Knuth–Morris–Pratt string search',
      aliases: ['KMP', 'Knuth Morris Pratt', 'KMP pattern matching'],
      category: 'strings',
      description: 'Finds every place a pattern occurs in a text. A failure table built from the pattern says how far to fall back after a mismatch, so no text character is read twice.',
      whenToUse: 'Searching a long text (logs, DNA, documents) for a word or pattern, especially when the pattern repeats itself.',
      pitfalls: 'The failure table is easy to get off by one; for a single search in short text a simple scan is as fast.',
      complexity: { time: 'O(n + m)', space: 'O(m)' },
      growth: 'n',
      growthBase: 32,
      view: 'table',
      inputSchema: { type: 'object', required: ['text', 'pattern'], additionalProperties: false, properties: { text: { type: 'string', maxLength: 400 }, pattern: { type: 'string', minLength: 1, maxLength: 40 } } },
      example: { text: 'ABABDABACDABABCABAB', pattern: 'ABABCABAB' },
      edgeCases: [{ text: '', pattern: 'A' }, { text: 'AAAA', pattern: 'AA' }, { text: 'AB', pattern: 'ABC' }, { text: 'ABC', pattern: 'ABC' }],
      code: {
        javascript: `
function kmpSearch(text, pattern) {
  const lps = buildFailureTable(pattern);               //@lps
  const found = [];
  let j = 0;                                            // characters of pattern matched so far
  for (let t = 0; t < text.length; t++) {               //@mismatch
    while (j > 0 && text[t] !== pattern[j]) j = lps[j - 1]; //@fallback
    if (text[t] === pattern[j]) j++;                    //@match
    if (j === pattern.length) {
      found.push(t - pattern.length + 1);               //@found
      j = lps[j - 1];
    }
  }
  return found;                                         //@done
}`,
        python: `
def kmp_search(text, pattern):
    lps = build_failure_table(pattern)                  #@lps
    found, j = [], 0
    for t in range(len(text)):                          #@mismatch
        while j > 0 and text[t] != pattern[j]:
            j = lps[j - 1]                              #@fallback
        if text[t] == pattern[j]:
            j += 1                                      #@match
        if j == len(pattern):
            found.append(t - len(pattern) + 1)          #@found
            j = lps[j - 1]
    return found                                        #@done`,
      },
      source: `
function board(text, p, shift, at, found, caption) {
  const cols = []
  const row2 = []
  for (let c = 0; c < text.length; c++) {
    cols.push(String(c))
    const k = c - shift
    row2.push(k >= 0 && k < p.length ? p[k] : '')
  }
  const highlight = {}
  for (const s of found) for (let k = 0; k < p.length; k++) highlight['0,' + (s + k)] = 'path'
  if (at >= 0 && at < text.length) {
    highlight['0,' + at] = 'current'
    highlight['1,' + at] = 'current'
  }
  return { kind: 'table', caption: caption, rowHeaders: ['text', 'pattern'], colHeaders: cols, cells: [text.split(''), row2], highlight: highlight }
}

function failureTable(p) {
  const lps = new Array(p.length).fill(0)
  let len = 0
  let i = 1
  while (i < p.length) {
    if (p[i] === p[len]) {
      len++
      lps[i] = len
      i++
    } else if (len > 0) {
      len = lps[len - 1]
    } else {
      lps[i] = 0
      i++
    }
  }
  return lps
}

function run(input, step) {
  const text = input.text
  const p = input.pattern
  const lps = failureTable(p)
  const found = []
  step('lps', 'Failure table for "' + p + '": [' + lps.join(', ') + '].', 'lps[k] is the length of the longest proper prefix of pattern[0..k] that is also its suffix. After a mismatch the search falls back to it instead of starting again.', { lps: lps.join(' ') }, () => board(text, p, 0, -1, found, 'Pattern aligned at shift 0'))
  let j = 0
  for (let t = 0; t < text.length; t++) {
    while (j > 0 && text[t] !== p[j]) {
      const from = j
      j = lps[j - 1]
      step('fallback', 'Mismatch at text[' + t + ']: fall back from j = ' + from + ' to j = ' + j + '.', 'The first ' + j + ' characters still match, so the text pointer never moves back.', { t: t, j: j }, () => board(text, p, t - j, t, found, 'Shift ' + (t - j)))
    }
    if (text[t] === p[j]) {
      j++
      step('match', 'text[' + t + '] = "' + text[t] + '" matches pattern[' + (j - 1) + ']: ' + j + ' matched.', 'Extend the current partial match by one character.', { t: t, j: j }, () => board(text, p, t - j + 1, t, found, 'Shift ' + (t - j + 1)))
    } else {
      step('mismatch', 'text[' + t + '] = "' + text[t] + '" does not match pattern[0]: move on.', 'Nothing matched, so the next shift starts at the next text character.', { t: t, j: j }, () => board(text, p, t + 1, t, found, 'Shift ' + (t + 1)))
    }
    if (j === p.length) {
      found.push(t - p.length + 1)
      step('found', 'Match at index ' + (t - p.length + 1) + '.', 'All ' + p.length + ' pattern characters matched. Fall back to lps[j - 1] to find overlapping matches.', { at: t - p.length + 1 }, () => board(text, p, t - p.length + 1, -1, found, 'Match found'))
      j = lps[j - 1]
    }
  }
  step('done', found.length ? 'Found the pattern at ' + found.join(', ') + '.' : 'The pattern does not occur in the text.', 'Each text character was read once: O(n + m).', { matches: found.length }, () => board(text, p, -p.length, -1, found, 'All matches'))
  return { answer: found, compare: found, summary: found.length ? 'Pattern found at ' + found.join(', ') + '.' : 'No match.' }
}

function oracle(input) {
  const out = []
  const t = input.text
  const p = input.pattern
  for (let s = 0; s + p.length <= t.length; s++) {
    let ok = true
    for (let k = 0; k < p.length; k++) {
      if (t[s + k] !== p[k]) {
        ok = false
        break
      }
    }
    if (ok) out.push(s)
  }
  return out
}

function gen(n, rand) {
  const pick = () => (rand() < 0.5 ? 'A' : 'B')
  let text = ''
  for (let i = 0; i < n; i++) text += pick()
  let pattern = ''
  const m = 1 + Math.floor(rand() * 3)
  for (let i = 0; i < m; i++) pattern += pick()
  return { text: text, pattern: pattern }
}`,
    },
  },
  {
    match: /\b(union[- ]?find|disjoint[- ]set|dsu|connected components?|are .* connected|same (group|network|component))\b/i,
    spec: {
      id: 'union_find',
      name: 'Union–Find (disjoint sets)',
      aliases: ['Disjoint set union', 'DSU', 'Union Find'],
      category: 'structures',
      description: 'Keeps items in groups that can be merged. Each group is a tree; find() follows parent links to the root and compresses the path, union() hangs the smaller tree under the larger.',
      whenToUse: 'Answering "are these two connected?" while links are being added: networks, friend groups, Kruskal\'s algorithm.',
      pitfalls: 'Without union by rank and path compression the trees can degrade into long chains.',
      complexity: { time: 'O((n + q)·α(n))', space: 'O(n)' },
      growth: 'n',
      growthBase: 8,
      view: 'graph',
      inputSchema: {
        type: 'object',
        required: ['n', 'unions', 'queries'],
        additionalProperties: false,
        properties: {
          n: { type: 'integer', minimum: 1, maximum: 64 },
          unions: { type: 'array', maxItems: 64, items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'integer', minimum: 0, maximum: 63 } } },
          queries: { type: 'array', maxItems: 64, items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'integer', minimum: 0, maximum: 63 } } },
        },
      },
      example: { n: 7, unions: [[0, 1], [2, 3], [1, 3], [4, 5]], queries: [[0, 2], [0, 4], [5, 4], [6, 6]] },
      edgeCases: [{ n: 1, unions: [], queries: [[0, 0]] }, { n: 3, unions: [[0, 0], [1, 2], [2, 1]], queries: [[1, 2], [0, 2]] }, { n: 2, unions: [[0, 5]], queries: [[0, 1], [0, 5]] }],
      code: {
        javascript: `
function find(parent, x) {
  let root = x;
  while (parent[root] !== root) root = parent[root];   //@find
  while (parent[x] !== root) { const next = parent[x]; parent[x] = root; x = next; } // path compression
  return root;
}
function union(parent, rank, a, b) {
  let ra = find(parent, a), rb = find(parent, b);
  if (ra === rb) return false;                         //@same
  if (rank[ra] < rank[rb]) [ra, rb] = [rb, ra];
  parent[rb] = ra;                                     //@union
  if (rank[ra] === rank[rb]) rank[ra]++;
  return true;
}
// queries: find(parent, a) === find(parent, b)        //@query
// (pairs that name an item ≥ n are skipped)           //@skip
// count the roots                                     //@done`,
      },
      source: `
function picture(n, parent, current, roots) {
  const nodes = []
  const edges = []
  const nodeState = {}
  for (let i = 0; i < n; i++) {
    nodes.push(String(i))
    if (parent[i] !== i) edges.push({ from: String(i), to: String(parent[i]) })
    if (parent[i] === i && roots) nodeState[String(i)] = 'settled'
  }
  for (const c of current) if (c >= 0 && c < n) nodeState[String(c)] = 'current'
  return { kind: 'graph', nodes: nodes, edges: edges, nodeState: nodeState, directed: true }
}

function findRoot(parent, x) {
  let root = x
  while (parent[root] !== root) root = parent[root]
  while (parent[x] !== root) {
    const next = parent[x]
    parent[x] = root
    x = next
  }
  return root
}

function run(input, step) {
  const n = input.n
  const parent = []
  const rank = []
  for (let i = 0; i < n; i++) {
    parent.push(i)
    rank.push(0)
  }
  step('done', n + ' items, each in its own group.', 'Every item starts as the root of a one-node tree.', { groups: n }, () => picture(n, parent, [], true))
  for (const pair of input.unions) {
    const a = pair[0]
    const b = pair[1]
    if (a >= n || b >= n) {
      step('skip', 'Skip union(' + a + ', ' + b + '): there are only ' + n + ' items.', 'Items are numbered 0 to n - 1.', { a: a, b: b }, () => picture(n, parent, [], false))
      continue
    }
    let ra = findRoot(parent, a)
    let rb = findRoot(parent, b)
    step('find', 'find(' + a + ') = ' + ra + ', find(' + b + ') = ' + rb + '.', 'Follow parent links to the root, pointing every visited item straight at it (path compression).', { a: a, b: b, rootA: ra, rootB: rb }, () => picture(n, parent, [a, b], false))
    if (ra === rb) {
      step('same', a + ' and ' + b + ' are already in the same group.', 'Same root: nothing to merge.', { root: ra }, () => picture(n, parent, [ra], false))
      continue
    }
    if (rank[ra] < rank[rb]) {
      const tmp = ra
      ra = rb
      rb = tmp
    }
    parent[rb] = ra
    if (rank[ra] === rank[rb]) rank[ra]++
    step('union', 'Merge: root ' + rb + ' now points to root ' + ra + '.', 'Union by rank hangs the shorter tree under the taller one, so trees stay shallow.', { root: ra, child: rb }, () => picture(n, parent, [ra, rb], false))
  }
  const connected = []
  for (const pair of input.queries) {
    const a = pair[0]
    const b = pair[1]
    if (a >= n || b >= n) {
      step('skip', 'Skip query (' + a + ', ' + b + '): there are only ' + n + ' items.', 'Items are numbered 0 to n - 1.', { a: a, b: b }, () => picture(n, parent, [], false))
      continue
    }
    const same = findRoot(parent, a) === findRoot(parent, b)
    connected.push(same)
    step('query', 'Are ' + a + ' and ' + b + ' connected? ' + (same ? 'Yes' : 'No') + '.', 'Two items are connected exactly when they have the same root.', { a: a, b: b, connected: same }, () => picture(n, parent, [a, b], false))
  }
  let groups = 0
  for (let i = 0; i < n; i++) if (findRoot(parent, i) === i) groups++
  step('done', groups + ' group(s) remain.', 'Each remaining root is one group.', { groups: groups }, () => picture(n, parent, [], true))
  const answer = { connected: connected, components: groups }
  return { answer: answer, compare: answer, summary: groups + ' group(s); queries: ' + connected.map((c) => (c ? 'yes' : 'no')).join(', ') + '.' }
}

function oracle(input) {
  const n = input.n
  const adj = []
  for (let i = 0; i < n; i++) adj.push([])
  for (const pair of input.unions) {
    if (pair[0] < n && pair[1] < n) {
      adj[pair[0]].push(pair[1])
      adj[pair[1]].push(pair[0])
    }
  }
  const label = new Array(n).fill(-1)
  let groups = 0
  for (let s = 0; s < n; s++) {
    if (label[s] !== -1) continue
    const stack = [s]
    label[s] = groups
    while (stack.length) {
      const u = stack.pop()
      for (const v of adj[u]) {
        if (label[v] === -1) {
          label[v] = groups
          stack.push(v)
        }
      }
    }
    groups++
  }
  const connected = []
  for (const pair of input.queries) if (pair[0] < n && pair[1] < n) connected.push(label[pair[0]] === label[pair[1]])
  return { connected: connected, components: groups }
}

function gen(n, rand) {
  const size = Math.max(1, Math.min(64, n))
  const pick = () => Math.floor(rand() * size)
  const unions = []
  const queries = []
  for (let i = 0; i < Math.floor(size / 2); i++) unions.push([pick(), pick()])
  for (let i = 0; i < Math.floor(size / 2); i++) queries.push([pick(), pick()])
  return { n: size, unions: unions, queries: queries }
}`,
    },
  },
  {
    match: /\b(n[- ]?queens?|eight queens|8 queens|queens? (puzzle|problem))\b/i,
    spec: {
      id: 'n_queens',
      name: 'N-Queens (backtracking)',
      aliases: ['Eight queens', 'N Queens', 'Queens puzzle'],
      category: 'backtracking',
      description: 'Places n queens on an n×n board so that no two attack each other, one row at a time. When a row has no safe square, it undoes the last choice and tries the next square (backtracking).',
      whenToUse: 'Constraint puzzles (scheduling, Sudoku, timetables) where choices are made one by one and abandoned as soon as they break a rule.',
      pitfalls: 'The search tree grows exponentially; only pruning keeps it practical, and n above about 12 gets slow.',
      complexity: { time: 'O(n!)', space: 'O(n)' },
      growth: '2^n',
      growthBase: 4,
      view: 'table',
      inputSchema: { type: 'object', required: ['n'], additionalProperties: false, properties: { n: { type: 'integer', minimum: 1, maximum: 8 } } },
      example: { n: 5 },
      edgeCases: [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }],
      code: {
        javascript: `
function solveNQueens(n) {
  const cols = [];                                     // cols[row] = column of the queen in that row
  let count = 0;
  function place(row) {
    if (row === n) { count++; return; }                //@solution
    for (let c = 0; c < n; c++) {
      if (!safe(cols, row, c)) continue;               //@attacked
      cols[row] = c;                                   //@place
      place(row + 1);
      cols.pop();                                      //@backtrack
    }
  }
  place(0);
  return count;                                        //@done
}`,
        python: `
def solve_n_queens(n):
    cols, count = [], 0
    def place(row):
        nonlocal count
        if row == n:
            count += 1; return                          #@solution
        for c in range(n):
            if not safe(cols, row, c): continue          #@attacked
            cols.append(c)                               #@place
            place(row + 1)
            cols.pop()                                   #@backtrack
    place(0)
    return count                                         #@done`,
      },
      source: `
function boardView(n, cols, row, col, caption) {
  const rows = []
  const headers = []
  const cells = []
  const highlight = {}
  for (let r = 0; r < n; r++) {
    rows.push('row ' + (r + 1))
    headers.push(String(r + 1))
    const line = []
    for (let c = 0; c < n; c++) line.push(r < cols.length && cols[r] === c ? '♛' : '')
    cells.push(line)
    if (r < cols.length) highlight[r + ',' + cols[r]] = 'path'
  }
  if (row >= 0 && row < n && col >= 0) highlight[row + ',' + col] = 'current'
  return { kind: 'table', caption: caption, rowHeaders: rows, colHeaders: headers, cells: cells, highlight: highlight }
}

function safeSquare(cols, row, c) {
  for (let r = 0; r < row; r++) {
    if (cols[r] === c || Math.abs(cols[r] - c) === row - r) return false
  }
  return true
}

function run(input, step) {
  const n = input.n
  const cols = []
  let count = 0
  let first = null
  const place = (row) => {
    if (row === n) {
      count++
      if (!first) first = cols.slice()
      step('solution', 'Solution ' + count + ': queens in columns ' + cols.map((c) => c + 1).join(', ') + '.', 'Every row has a queen and none attack each other.', { solutions: count }, () => boardView(n, cols, -1, -1, 'Solution ' + count))
      return
    }
    for (let c = 0; c < n; c++) {
      if (!safeSquare(cols, row, c)) continue
      cols.push(c)
      step('place', 'Row ' + (row + 1) + ': place a queen in column ' + (c + 1) + '.', 'No queen above attacks this square (same column or diagonal).', { row: row + 1, col: c + 1 }, () => boardView(n, cols, row, c, 'Trying row ' + (row + 1)))
      place(row + 1)
      cols.pop()
      step('backtrack', 'Back in row ' + (row + 1) + ': remove the queen from column ' + (c + 1) + ' and try the next column.', 'Undo the last choice so other placements can be explored.', { row: row + 1 }, () => boardView(n, cols, row, -1, 'Backtracking'))
    }
  }
  place(0)
  step('done', count + ' solution(s) for n = ' + n + '.', 'Every branch of the search tree was explored or pruned.', { solutions: count }, () => boardView(n, first || [], -1, -1, first ? 'First solution' : 'No solution'))
  return { answer: { count: count, first: first }, compare: count, summary: count + ' way(s) to place ' + n + ' queens' + (first ? '; first: columns ' + first.map((c) => c + 1).join(', ') : '') + '.' }
}

function oracle(input) {
  const n = input.n
  const perm = []
  const used = new Array(n).fill(false)
  let count = 0
  const valid = () => {
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) if (Math.abs(perm[a] - perm[b]) === b - a) return false
    return true
  }
  const build = () => {
    if (perm.length === n) {
      if (valid()) count++
      return
    }
    for (let c = 0; c < n; c++) {
      if (used[c]) continue
      used[c] = true
      perm.push(c)
      build()
      perm.pop()
      used[c] = false
    }
  }
  build()
  return count
}

function gen(n, rand) {
  return { n: Math.max(1, Math.min(8, n)) }
}`,
    },
  },
  {
    match: /\b(ford[- ]?fulkerson|edmonds[- ]?karp|max(imum)?[- ]?flow|min(imum)?[- ]?cut|flow network|pipe capacit(y|ies))\b/i,
    spec: {
      id: 'max_flow',
      name: 'Maximum flow (Ford–Fulkerson, Edmonds–Karp)',
      aliases: ['Ford Fulkerson', 'Edmonds Karp', 'Max flow', 'Min cut'],
      category: 'flows',
      description: 'Pushes as much flow as possible from a source to a sink through pipes with capacities. It repeatedly finds a shortest path with spare capacity (breadth-first search) and sends the bottleneck amount along it.',
      whenToUse: 'Most traffic, water, data or goods that can move through a network; matching problems; the smallest set of links whose removal disconnects two points (min cut).',
      pitfalls: 'Depth-first path choice (plain Ford–Fulkerson) can be very slow; using BFS (Edmonds–Karp) bounds the work by O(V·E²).',
      complexity: { time: 'O(V·E²)', space: 'O(V + E)' },
      growth: 'n^3',
      growthBase: 4,
      view: 'graph',
      inputSchema: {
        type: 'object',
        required: ['nodes', 'edges', 'source', 'sink'],
        additionalProperties: false,
        properties: {
          nodes: { type: 'array', minItems: 2, maxItems: 32, items: { type: 'string', minLength: 1, maxLength: 12 } },
          edges: { type: 'array', maxItems: 80, items: { type: 'object', required: ['from', 'to', 'capacity'], additionalProperties: false, properties: { from: { type: 'string' }, to: { type: 'string' }, capacity: { type: 'integer', minimum: 1, maximum: 99 } } } },
          source: { type: 'string' },
          sink: { type: 'string' },
        },
      },
      example: { nodes: ['S', 'A', 'B', 'C', 'D', 'T'], edges: [{ from: 'S', to: 'A', capacity: 10 }, { from: 'S', to: 'C', capacity: 10 }, { from: 'A', to: 'B', capacity: 4 }, { from: 'A', to: 'C', capacity: 2 }, { from: 'A', to: 'D', capacity: 8 }, { from: 'C', to: 'D', capacity: 9 }, { from: 'D', to: 'B', capacity: 6 }, { from: 'B', to: 'T', capacity: 10 }, { from: 'D', to: 'T', capacity: 10 }], source: 'S', sink: 'T' },
      edgeCases: [{ nodes: ['S', 'T'], edges: [], source: 'S', sink: 'T' }, { nodes: ['S', 'T'], edges: [{ from: 'S', to: 'T', capacity: 5 }, { from: 'S', to: 'T', capacity: 3 }], source: 'S', sink: 'T' }, { nodes: ['S', 'A', 'T'], edges: [{ from: 'T', to: 'A', capacity: 4 }, { from: 'A', to: 'S', capacity: 4 }], source: 'S', sink: 'T' }],
      code: {
        javascript: `
function maxFlow(n, cap, s, t) {               // cap[u][v] = remaining capacity
  let flow = 0;
  while (true) {
    const prev = bfs(cap, s, t);                // shortest path with spare capacity //@bfs
    if (prev[t] === -1) break;                   //@done
    let push = Infinity;
    for (let v = t; v !== s; v = prev[v]) push = Math.min(push, cap[prev[v]][v]); //@path
    for (let v = t; v !== s; v = prev[v]) {
      cap[prev[v]][v] -= push;                   // use capacity forward
      cap[v][prev[v]] += push;                   // allow undoing it later //@augment
    }
    flow += push;
  }
  return flow;
}`,
      },
      source: `
function network(input, flowOn, state, current, caption) {
  const edges = input.edges.map((e, i) => ({ from: e.from, to: e.to, weight: flowOn[i] + '/' + e.capacity }))
  const nodeState = {}
  nodeState[input.source] = 'settled'
  nodeState[input.sink] = 'settled'
  for (const c of current) nodeState[c] = 'current'
  const edgeState = {}
  for (let i = 0; i < input.edges.length; i++) if (state[i]) edgeState[i] = state[i]
  return { kind: 'graph', nodes: input.nodes.slice(), edges: edges, edgeState: edgeState, nodeState: nodeState, directed: true, caption: caption }
}

function run(input, step) {
  const names = input.nodes
  const index = new Map()
  names.forEach((name, i) => index.set(name, i))
  const n = names.length
  const cap = []
  for (let i = 0; i < n; i++) cap.push(new Array(n).fill(0))
  const usable = input.edges.map((e) => index.has(e.from) && index.has(e.to) && e.from !== e.to)
  input.edges.forEach((e, i) => {
    if (usable[i]) cap[index.get(e.from)][index.get(e.to)] += e.capacity
  })
  const original = cap.map((row) => row.slice())
  const flowOn = input.edges.map(() => 0)
  const s = index.has(input.source) ? index.get(input.source) : -1
  const t = index.has(input.sink) ? index.get(input.sink) : -1
  let flow = 0
  step('bfs', 'Start with no flow. Source ' + input.source + ', sink ' + input.sink + '.', 'Each edge label shows flow / capacity.', { flow: 0 }, () => network(input, flowOn, {}, [], 'No flow yet'))
  if (s < 0 || t < 0 || s === t) {
    step('done', 'The source or sink is missing (or they are the same), so the maximum flow is 0.', 'Nothing can be sent.', { flow: 0 }, () => network(input, flowOn, {}, [], 'Maximum flow 0'))
    return { answer: { flow: 0 }, compare: 0, summary: 'Maximum flow: 0.' }
  }
  let rounds = 0
  while (true) {
    rounds++
    const prev = new Array(n).fill(-1)
    prev[s] = s
    const queue = [s]
    for (let h = 0; h < queue.length && prev[t] === -1; h++) {
      const u = queue[h]
      for (let v = 0; v < n; v++) {
        step('bfs', 'Search: can flow go from ' + names[u] + ' to ' + names[v] + '?', 'Breadth-first search finds the shortest path that still has spare capacity.', { from: names[u], to: names[v], spare: cap[u][v] }, () => network(input, flowOn, {}, [names[u]], 'Searching for a path (round ' + rounds + ')'))
        if (prev[v] === -1 && cap[u][v] > 0) {
          prev[v] = u
          queue.push(v)
        }
      }
    }
    if (prev[t] === -1) break
    let push = Infinity
    const path = [t]
    for (let v = t; v !== s; v = prev[v]) {
      push = Math.min(push, cap[prev[v]][v])
      path.push(prev[v])
    }
    path.reverse()
    const onPath = {}
    for (let k = 0; k + 1 < path.length; k++) {
      const u = path[k]
      const v = path[k + 1]
      cap[u][v] -= push
      cap[v][u] += push
      input.edges.forEach((e, i) => {
        if (usable[i] && index.get(e.from) === u && index.get(e.to) === v) onPath[i] = 'path'
      })
    }
    flow += push
    // show flow per input edge: what the residual network has used of each pair, shared in input order
    const used = cap.map((row, u) => row.map((c, v) => Math.max(0, original[u][v] - c)))
    input.edges.forEach((e, i) => {
      if (!usable[i]) return
      const u = index.get(e.from)
      const v = index.get(e.to)
      const take = Math.min(e.capacity, used[u][v])
      flowOn[i] = take
      used[u][v] -= take
    })
    step('path', 'Path ' + path.map((v) => names[v]).join(' → ') + ' can carry ' + push + ' more.', 'The bottleneck (smallest spare capacity on the path) limits what the path can carry.', { push: push }, () => network(input, flowOn, onPath, path.map((v) => names[v]), 'Augmenting path'))
    step('augment', 'Send ' + push + ' along it: total flow ' + flow + '.', 'Reverse capacity is added so later paths may undo part of this choice.', { flow: flow }, () => network(input, flowOn, onPath, [], 'Flow ' + flow))
  }
  step('done', 'No path with spare capacity is left: the maximum flow is ' + flow + '.', 'By the max-flow min-cut theorem the flow now equals the capacity of the smallest cut.', { flow: flow }, () => network(input, flowOn, {}, [], 'Maximum flow ' + flow))
  return { answer: { flow: flow }, compare: flow, summary: 'Maximum flow: ' + flow + '.' }
}

function oracle(input) {
  // brute force minimum cut: try every set of nodes that holds the source but not the sink
  const names = input.nodes
  const n = names.length
  const s = names.indexOf(input.source)
  const t = names.indexOf(input.sink)
  if (s < 0 || t < 0 || s === t) return 0
  let best = Infinity
  for (let mask = 0; mask < Math.pow(2, n); mask++) {
    if (Math.floor(mask / Math.pow(2, s)) % 2 !== 1) continue
    if (Math.floor(mask / Math.pow(2, t)) % 2 !== 0) continue
    let cut = 0
    for (const e of input.edges) {
      const u = names.indexOf(e.from)
      const v = names.indexOf(e.to)
      if (u < 0 || v < 0 || u === v) continue
      if (Math.floor(mask / Math.pow(2, u)) % 2 === 1 && Math.floor(mask / Math.pow(2, v)) % 2 === 0) cut += e.capacity
    }
    if (cut < best) best = cut
  }
  return best
}

function gen(n, rand) {
  const size = Math.max(2, Math.min(32, n))
  const nodes = []
  for (let i = 0; i < size; i++) nodes.push('v' + i)
  const edges = []
  // a backbone path keeps the sink reachable, then random extra pipes
  for (let i = 0; i + 1 < size; i++) edges.push({ from: nodes[i], to: nodes[i + 1], capacity: 1 + Math.floor(rand() * 9) })
  for (let i = 0; i < Math.min(80 - edges.length, size * 2); i++) {
    const a = Math.floor(rand() * size)
    const b = Math.floor(rand() * size)
    if (a !== b) edges.push({ from: nodes[a], to: nodes[b], capacity: 1 + Math.floor(rand() * 9) })
  }
  return { nodes: nodes, edges: edges, source: nodes[0], sink: nodes[size - 1] }
}`,
    },
  },
  {
    match: /\b(trie|prefix tree|autocomplete|auto-complete|words? (that )?start(s|ing)? with|prefix search)\b/i,
    spec: {
      id: 'trie_prefix',
      name: 'Trie (prefix tree)',
      aliases: ['Prefix tree', 'Trie', 'Autocomplete tree'],
      category: 'structures',
      description: 'Stores words character by character in a tree where every path from the root spells a prefix. Finding all words with a prefix walks down the prefix once and lists the words below it.',
      whenToUse: 'Autocomplete, spell checking and dictionary lookups where many words share prefixes.',
      pitfalls: 'Uses more memory than a sorted list for short dictionaries; one node per distinct prefix.',
      complexity: { time: 'O(L)', space: 'O(L)' },
      growth: 'n',
      growthBase: 16,
      view: 'graph',
      inputSchema: { type: 'object', required: ['words', 'prefix'], additionalProperties: false, properties: { words: { type: 'array', maxItems: 140, items: { type: 'string', maxLength: 12 } }, prefix: { type: 'string', maxLength: 12 } } },
      example: { words: ['car', 'cart', 'care', 'cat', 'dog', 'do'], prefix: 'car' },
      edgeCases: [{ words: [], prefix: 'a' }, { words: ['a', 'a', ''], prefix: '' }, { words: ['abc'], prefix: 'abcd' }],
      code: {
        javascript: `
function buildTrie(words) {
  const root = { children: new Map(), end: false };
  for (const w of words) {
    let node = root;
    for (const ch of w) {
      if (!node.children.has(ch)) node.children.set(ch, { children: new Map(), end: false }); //@create
      node = node.children.get(ch);              //@walk
    }
    node.end = true;                             //@end
  }
  return root;
}
function startsWith(root, prefix) {
  let node = root;
  for (const ch of prefix) { node = node.children.get(ch); if (!node) return []; } //@descend
  return collect(node, prefix);                  // every word below this node //@collect
}                                                //@done`,
      },
      source: `
function drawTrie(nodes, edges, active, matched, caption) {
  const names = nodes.map((p) => (p === '' ? '•' : p))
  const nodeState = {}
  for (const m of matched) nodeState[m === '' ? '•' : m] = 'settled'
  if (active !== null) nodeState[active === '' ? '•' : active] = 'current'
  return { kind: 'graph', nodes: names, edges: edges.map((e) => ({ from: e.from === '' ? '•' : e.from, to: e.to, weight: e.ch })), nodeState: nodeState, directed: true, caption: caption }
}

function run(input, step) {
  const kids = new Map()
  const ends = new Set()
  const order = ['']
  const edges = []
  kids.set('', new Map())
  step('done', 'Start with an empty root (•).', 'Every path from the root spells a prefix.', { nodes: 1 }, () => drawTrie(order, edges, '', [], 'Empty trie'))
  for (const w of input.words) {
    let at = ''
    for (const ch of w.split('')) {
      const next = at + ch
      if (!kids.get(at).has(ch)) {
        kids.get(at).set(ch, next)
        kids.set(next, new Map())
        order.push(next)
        edges.push({ from: at, to: next, ch: ch })
        step('create', 'New node "' + next + '" for "' + ch + '" while inserting "' + w + '".', 'No word so far starts with "' + next + '", so a node is added.', { word: w, node: next }, () => drawTrie(order, edges, next, [], 'Inserting "' + w + '"'))
      } else {
        step('walk', 'Reuse node "' + next + '" while inserting "' + w + '".', 'An earlier word already shares this prefix.', { word: w, node: next }, () => drawTrie(order, edges, next, [], 'Inserting "' + w + '"'))
      }
      at = next
    }
    ends.add(at)
    step('end', 'Mark "' + w + '" as a complete word.', 'The node remembers that a word ends here.', { word: w }, () => drawTrie(order, edges, at, [], 'Inserted "' + w + '"'))
  }
  let at = ''
  let ok = true
  for (const ch of input.prefix.split('')) {
    if (!kids.get(at).has(ch)) {
      ok = false
      step('descend', 'No child "' + ch + '" under "' + (at || '•') + '": no word starts with "' + input.prefix + '".', 'The walk stops as soon as a character is missing.', { prefix: input.prefix }, () => drawTrie(order, edges, at, [], 'Prefix not found'))
      break
    }
    at = kids.get(at).get(ch)
    step('descend', 'Follow "' + ch + '" to "' + at + '".', 'Walking down the prefix takes one step per character.', { node: at }, () => drawTrie(order, edges, at, [], 'Searching "' + input.prefix + '"'))
  }
  const matches = []
  if (ok) {
    const stack = [at]
    const seen = []
    while (stack.length) {
      const node = stack.pop()
      seen.push(node)
      if (ends.has(node)) matches.push(node)
      for (const child of kids.get(node).values()) stack.push(child)
    }
    matches.sort()
    step('collect', matches.length ? 'Words starting with "' + input.prefix + '": ' + matches.join(', ') + '.' : 'No complete word below "' + input.prefix + '".', 'Every word in the subtree below the prefix node starts with the prefix.', { matches: matches.length }, () => drawTrie(order, edges, null, seen, 'Subtree of "' + input.prefix + '"'))
  }
  step('done', order.length + ' node(s) in the trie; ' + matches.length + ' match(es).', 'Building costs one step per character of all words; a prefix query costs its length plus the size of the answer.', { nodes: order.length }, () => drawTrie(order, edges, null, matches, 'Done'))
  const answer = { matches: matches, nodes: order.length }
  return { answer: answer, compare: answer, summary: matches.length + ' word(s) start with "' + input.prefix + '"' + (matches.length ? ': ' + matches.join(', ') : '') + '.' }
}

function oracle(input) {
  const prefixes = new Set([''])
  const words = new Set()
  for (const w of input.words) {
    for (let k = 1; k <= w.length; k++) prefixes.add(w.slice(0, k))
    if (w.slice(0, input.prefix.length) === input.prefix) words.add(w)
  }
  const matches = Array.from(words).sort()
  return { matches: matches, nodes: prefixes.size }
}

function gen(n, rand) {
  const letters = 'abc'
  const words = []
  for (let i = 0; i < Math.min(140, n); i++) {
    let w = ''
    const len = 1 + Math.floor(rand() * 4)
    for (let k = 0; k < len; k++) w += letters[Math.floor(rand() * 3)]
    words.push(w)
  }
  return { words: words, prefix: letters[Math.floor(rand() * 3)] }
}`,
    },
  },
  {
    match: /\bround[ -]?robin\b/i,
    spec: {
      id: 'round_robin',
      name: 'Round Robin',
      aliases: ['Round Robin scheduling', 'Round-Robin CPU scheduling'],
      category: 'scheduling',
      description: 'Share one CPU among processes arriving at time zero. Each takes up to one quantum before returning to the back of the ready queue.',
      whenToUse: 'Compare completion times when several ready processes share a CPU.',
      pitfalls: 'All processes arrive together. Context switches take no time. Here s counts dispatched slices and n counts processes.',
      complexity: { time: 'O(n + s)', space: 'O(n)' },
      growth: 'n',
      growthBase: 2,
      view: 'timeline',
      inputSchema: { type: 'object', required: ['bursts', 'quantum'], additionalProperties: false, properties: {
        bursts: { type: 'array', minItems: 1, maxItems: 16, items: { type: 'integer', minimum: 1, maximum: 6 } },
        quantum: { type: 'integer', minimum: 1, maximum: 20 },
      } },
      example: { bursts: [4, 2], quantum: 2 },
      edgeCases: [{ bursts: [1], quantum: 5 }, { bursts: [3, 3], quantum: 1 }, { bursts: [5, 2, 1], quantum: 2 }],
      code: { javascript: `function roundRobin(bursts, quantum) {
  const left = bursts.slice(), finish = [];
  const queue = bursts.map((_, i) => i);
  let time = 0, head = 0, size = queue.length;
  while (size) {
    const i = queue[head];
    head = (head + 1) % queue.length;
    size--;
    const slice = Math.min(quantum, left[i]); //@dispatch
    time += slice;
    left[i] -= slice;
    if (left[i]) queue[(head + size++) % queue.length] = i;
    else finish[i] = time;
  }
  return finish; //@done
}` },
      source: `
function run(input, step) {
  const left = input.bursts.slice()
  const queue = []
  const finish = []
  const activities = []
  for (let i = 0; i < left.length; i++) queue.push(i)
  let size = queue.length
  let head = 0
  let time = 0
  while (size > 0) {
    const i = queue[head]
    head = (head + 1) % queue.length
    size--
    const start = time
    const slice = Math.min(input.quantum, left[i])
    time += slice
    left[i] -= slice
    if (left[i] > 0) {
      queue[(head + size) % queue.length] = i
      size++
    } else finish[i] = time
    const name = 'ABCDEFGHIJKLMNOP'[i]
    activities.push({name: name + ' #' + (activities.length + 1), start: start, end: time, state: 'chosen'})
    step('dispatch', name + ' runs from ' + start + ' to ' + time + '. ' + (left[i] ? left[i] + ' left.' : 'Finished.'),
      left[i] ? 'The quantum expired. Move this process behind the other ready processes.' : 'No work remains for this process. Remove it from the queue.',
      {time: time, quantum: input.quantum, remaining: left.join(', ')}, () => ({kind: 'timeline', cpu: true, activities: activities.slice(), lastEnd: time}))
  }
  const summary = 'Completion times in process order: ' + finish.join(', ') + '.'
  step('done', summary, 'The ready queue is empty.', {time: time}, () => ({kind: 'timeline', cpu: true, activities: activities, lastEnd: time}))
  return {answer: finish, compare: finish, summary: summary}
}

function oracle(input) {
  const finish = []
  for (let i = 0; i < input.bursts.length; i++) {
    const rounds = Math.ceil(input.bursts[i] / input.quantum)
    let total = 0
    for (let j = 0; j < input.bursts.length; j++) {
      total += Math.min(input.bursts[j], (j <= i ? rounds : rounds - 1) * input.quantum)
    }
    finish.push(total)
  }
  return finish
}

function gen(n, rand) {
  const bursts = []
  for (let i = 0; i < Math.max(1, Math.min(n, 16)); i++) bursts.push(1 + Math.floor(rand() * 6))
  return {bursts: bursts, quantum: 1 + Math.floor(rand() * 4)}
}`,
    },
  },
  {
    match: /(?<!multiple )(?<!multivariate )(?<!non-)\blinear regression\b/i,
    spec: {
      id: 'linear_regression',
      name: 'Linear regression',
      aliases: ['Simple linear regression'],
      category: 'math',
      description: 'Fit a straight line to (x, y) points by minimizing the sum of squared vertical errors.',
      whenToUse: 'Estimate a numeric outcome from one predictor when the trend is roughly straight.',
      pitfalls: 'Identical x values cannot determine a unique slope. Predictions outside the observed range can be misleading.',
      complexity: { time: 'O(n)', space: 'O(1)' },
      growth: 'n', growthBase: 4, view: 'table',
      inputSchema: { type: 'object', required: ['points'], additionalProperties: false, properties: {
        points: { type: 'array', minItems: 2, maxItems: 32, items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'integer', minimum: -1000, maximum: 1000 } } },
      } },
      example: { points: [[1,3],[2,5],[3,7]] },
      edgeCases: [{points:[[1,2],[1,4]]}, {points:[[-1,3],[2,-3]]}, {points:[[0,4],[1,4],[3,4]]}],
      code: { javascript: `function fit(points) {
  let sx = 0, sy = 0, xx = 0, xy = 0;
  for (const [x,y] of points) {
    sx += x; sy += y; xx += x*x; xy += x*y; //@add
  }
  const n = points.length;
  const d = n*xx - sx*sx;
  if (!d) return null; //@constant
  const slope = (n*xy - sx*sy) / d; //@slope
  return [slope, (sy - slope*sx)/n]; //@line
}` },
      source: `
function run(input, step) {
  const n = input.points.length
  let sx = 0, sy = 0, xx = 0, xy = 0
  let count = 0
  let fit = null
  const table = () => ({kind:'table', plot:{points:input.points,count:count,fit:fit}, rowHeaders:['Totals'], colHeaders:['Σx','Σy','Σx²','Σxy'], cells:[[sx,sy,xx,xy]], highlight:{}})
  for (const point of input.points) {
    const x = point[0], y = point[1]
    sx += x
    sy += y
    xx += x*x
    xy += x*y
    count++
    step('add', 'Add point (' + x + ', ' + y + ').', 'Accumulate the four sums needed to fit the line.', {x:x,y:y}, table)
  }
  const d = n*xx - sx*sx
  if (d === 0) {
    step('constant', 'No unique slope.', 'All x values are equal.', {d:d}, table)
    return {answer:'No unique slope', compare:'constant', summary:'No unique slope'}
  }
  const m = (n*xy - sx*sy)/d
  step('slope', 'Slope = ' + m, 'Divide the joint variation of x and y by the variation of x.', {slope:m}, table)
  const b = (xx*sy-sx*xy)/d
  fit = [m,b]
  const line = 'y = ' + m + 'x' + (b < 0 ? ' - ' : ' + ') + Math.abs(b)
  step('line', line, 'Choose the intercept so the line passes through the mean point.', {slope:m,intercept:b}, table)
  return {answer:[m,b], compare:fit, summary:line}
}

function oracle(input) {
  let top = 0, bottom = 0, intercept = 0
  const p = input.points
  for (let i = 0; i < p.length; i++) {
    for (let j = 0; j < i; j++) {
      const dx = p[i][0]-p[j][0]
      top += dx*(p[i][1]-p[j][1])
      bottom += dx*dx
      intercept += dx*(p[i][0]*p[j][1]-p[j][0]*p[i][1])
    }
  }
  return bottom ? [top/bottom,intercept/bottom] : 'constant'
}

function gen(n,rand) {
  const points = []
  for (let i = 0; i < Math.max(2,n); i++) points.push([Math.floor(rand()*21)-10, Math.floor(rand()*21)-10])
  return {points:points}
}`,
    },
  },
  {
    match: /\b(?:binary )?logistic regression\b/i,
    spec: {
      id: 'logistic_regression', name: 'Logistic regression', aliases: ['Binary logistic regression'],
      category: 'math', view: 'table', growth: 'n', growthBase: 4,
      description: 'Fit a binary classifier to one feature using gradient descent. The sigmoid curve converts each score to a probability.',
      whenToUse: 'Estimate the probability of one of two outcomes from a numeric feature.',
      pitfalls: 'This demo uses 12 full-batch updates on small scaled inputs. It illustrates training and does not guarantee convergence or calibration.',
      complexity: { time: 'O(n)', space: 'O(1)' },
      inputSchema: { type: 'object', required: ['points'], additionalProperties: false, properties: {
        points: { type: 'array', minItems: 1, maxItems: 32, items: { type: 'object', required: ['x','y'], additionalProperties: false, properties: {
          x: { type: 'number', minimum: -4, maximum: 4 }, y: { type: 'integer', minimum: 0, maximum: 1 },
        } } },
      } },
      example: { points: [{x:-2,y:0},{x:-1,y:0},{x:1,y:1},{x:2,y:1}] },
      edgeCases: [{points:[{x:0,y:1}]},{points:[{x:1,y:0},{x:1,y:1}]},{points:[{x:-4,y:1},{x:4,y:0}]}],
      code: { javascript: `function train(points) {
  let weight = 0, bias = 0;
  for (let epoch = 0; epoch < 12; epoch++) {
    let dw = 0, db = 0;
    for (const {x, y} of points) {
      const p = 1 / (1 + Math.exp(-(weight*x + bias))); //@predict
      dw += (p - y)*x;
      db += p - y;
    }
    weight -= 0.25 * dw / points.length; //@update
    bias -= 0.25 * db / points.length;
  }
  return [weight, bias]; //@done
}` },
      source: `
function run(input, step) {
  const n = input.points.length
  let w = 0, b = 0
  const round = z => Math.round(z*10000)/10000
  const table = () => ({
    kind:'table', plot:{points:input.points.map(p => [p.x,p.y]),count:n,sigmoid:[w,b]},
    rowHeaders:['Model'], colHeaders:['Weight','Bias','P(1) at x=1'],
    cells:[[round(w),round(b),round(1/(1+Math.exp(-w-b)))]],highlight:{}
  })
  for (let epoch = 1; epoch <= 12; epoch++) {
    let dw = 0, db = 0
    for (const point of input.points) {
      const p = 1/(1+Math.exp(-(w*point.x+b)))
      const error = p-point.y
      dw += error*point.x
      db += error
      if (epoch === 1) step('predict','At x = ' + point.x + ', probability = ' + p + ', label = ' + point.y + '.', 'Zero weight and bias give an initial probability of 0.5. Accumulate the prediction error.', {error:error}, table)
    }
    w -= 0.25*dw/n
    b -= 0.25*db/n
    step('update','Training pass ' + epoch + ' of 12. Weight = ' + round(w) + ', bias = ' + round(b) + '.', 'Move against the average gradient of binary cross-entropy. The curve shows the new probability of class 1.', {epoch:epoch,weight:w,bias:b}, table)
  }
  const summary = 'At x = 1 the fitted probability of class 1 is ' + round(1/(1+Math.exp(-w-b))) + '.'
  step('done',summary,'A 0.5 threshold predicts class 1 at or above the midpoint.',{weight:w,bias:b},table)
  return {answer:[w,b],compare:[round(w),round(b)],summary:summary}
}

function loss(points,w,b) {
  let sum = 0
  for (const p of points) {
    const z = w*p.x+b
    sum += Math.log(1+Math.exp(z))-p.y*z
  }
  return sum/points.length
}

function oracle(input) {
  const h = 0.00001
  const a = input.points
  let w = 0, b = 0
  for (let i = 0; i < 12; i++) {
    const dw = (loss(a,w+h,b)-loss(a,w-h,b))/(2*h)
    const db = (loss(a,w,b+h)-loss(a,w,b-h))/(2*h)
    w -= dw/4
    b -= db/4
  }
  return [Math.round(w*10000)/10000,Math.round(b*10000)/10000]
}

function gen(n,rand) {
  const points = []
  for (let i = 0; i < Math.max(1,n); i++) points.push({x:Math.floor(rand()*9)-4,y:Math.floor(rand()*2)})
  return {points:points}
}`,
    },
  },
]

/** The offline recipe for a request, if one matches. */
export function findRecipe(text) {
  const t = String(text || '')
  return RECIPES.find((r) => r.match.test(t))?.spec || null
}
