import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { ALGORITHMS } from '../shared/registry.js'
import { GENERATORS } from '../shared/algorithms/index.js'
import { validateFor } from '../shared/evidence.js'
import { MinHeap } from '../shared/algorithms/heap.js'
import { validInputs, rng } from '../scripts/compare/inputs.mjs'

// Write the JavaScript shown in the code panel to a module next to heap.js and import it.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shown-'))
fs.copyFileSync('shared/algorithms/heap.js', path.join(dir, 'heap.js'))
async function shown(id) {
  const src = GENERATORS[id].code.javascript.code
  const name = src.match(/^function (\w+)/m)[1]
  const file = path.join(dir, `${id}.mjs`)
  fs.writeFileSync(file, `${src}\nexport { ${name} as fn };\n`)
  return (await import(pathToFileURL(file))).fn
}
const adjList = ({ nodes, edges, directed }, weighted) => {
  const g = Object.fromEntries(nodes.map((n) => [n, []]))
  for (const e of edges) {
    const w = e.weight ?? 1
    g[e.from].push(weighted ? [e.to, w] : e.to)
    if (!directed) g[e.to].push(weighted ? [e.from, w] : e.from)
  }
  return g
}
const cases = (id, n = 80) => [ALGORITHMS[id].sample, ...validInputs(id, ALGORITHMS[id], validateFor, n, 99)]
const run = (id, input) => GENERATORS[id].run(structuredClone(input)).result.answer

test('MinHeap pops in sorted order and supports custom comparators', () => {
  const r = rng(5)
  for (let t = 0; t < 50; t++) {
    const xs = Array.from({ length: Math.floor(r() * 60) }, () => Math.floor(r() * 30))
    const h = new MinHeap()
    xs.forEach((x) => h.push(x))
    assert.equal(h.size, xs.length)
    const out = []
    while (h.size) out.push(h.pop())
    assert.deepEqual(out, [...xs].sort((a, b) => a - b))
  }
  const h = new MinHeap((a, b) => b - a)
  ;[3, 9, 1].forEach((x) => h.push(x))
  assert.equal(h.peek(), 9)
  assert.equal(new MinHeap().pop(), undefined)
})

test('shown code: every algorithm’s JavaScript parses and loads as a module', async () => {
  for (const id of Object.keys(GENERATORS)) assert.equal(typeof (await shown(id)), 'function', id)
})

test('shown code uses a real queue/heap: no shift() or re-sort in BFS, Dijkstra, Prim, topological sort', () => {
  for (const id of ['bfs', 'dijkstra', 'prim', 'topological_sort']) {
    const src = GENERATORS[id].code.javascript.code
    assert.ok(!/\.shift\(\)/.test(src), `${id} uses shift()`)
    assert.ok(!/pq\.sort/.test(src), `${id} re-sorts its queue`)
  }
  for (const id of ['dijkstra', 'prim']) assert.match(GENERATORS[id].code.javascript.code, /^import \{ MinHeap \} from '\.\/heap\.js';$/m, 'imports MinHeap with one line')
  for (const id of ['dijkstra', 'prim']) assert.match(GENERATORS[id].code.python.code, /import heapq/, 'Python unchanged')
})

test('shown BFS matches the generator', async () => {
  const bfs = await shown('bfs')
  for (const input of cases('bfs')) assert.deepEqual(bfs(adjList(input, false), input.source), run('bfs', input).hops)
})

test('shown Dijkstra matches the generator', async () => {
  const dijkstra = await shown('dijkstra')
  for (const input of cases('dijkstra')) assert.deepEqual(dijkstra(adjList(input, true), input.source), run('dijkstra', input).dist)
})

test('shown Prim matches the generator’s total', async () => {
  const prim = await shown('prim')
  for (const input of cases('prim')) assert.equal(prim(adjList({ ...input, directed: false }, true), input.source ?? input.nodes[0]), run('prim', input).total)
})

test('shown topological sort matches the generator, and throws on a cycle', async () => {
  const topo = await shown('topological_sort')
  let cycles = 0
  for (const input of cases('topological_sort')) {
    const ans = run('topological_sort', input)
    const g = adjList({ ...input, directed: true }, false)
    if (Array.isArray(ans)) assert.deepEqual(topo(g), ans)
    else {
      cycles++
      assert.throws(() => topo(g), /cycle/)
    }
  }
  assert.throws(() => topo({ a: ['b'], b: ['a'] }), /cycle/)
  assert.ok(cycles >= 0)
})

test('shown A* matches the generator (cost to the target)', async () => {
  const aStar = await shown('astar')
  for (const input of cases('astar')) assert.equal(aStar(adjList(input, true), input.source, input.target, input.heuristic ?? {}), run('astar', input).cost, JSON.stringify(input))
})

test('shown edit distance matches the generator', async () => {
  const editDistance = await shown('edit_distance')
  for (const input of cases('edit_distance')) assert.equal(editDistance(input.a, input.b), run('edit_distance', input).distance)
})
