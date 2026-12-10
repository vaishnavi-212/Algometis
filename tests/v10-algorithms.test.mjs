import test from 'node:test'
import assert from 'node:assert/strict'
import { ALGORITHMS } from '../shared/registry.js'
import { GENERATORS } from '../shared/algorithms/index.js'
import { validateFor } from '../shared/evidence.js'
import { scoreFamily } from '../shared/scoring.js'
import { validInputs, consistentHeuristic, rng } from '../scripts/compare/inputs.mjs'
import { counting } from '../shared/util.js'

const run = (id, input) => GENERATORS[id].run(structuredClone(input)).result

// Brute force: Bellman-Ford style relaxation, V-1 rounds, no tricks.
function bruteShortest({ nodes, edges, directed, source }) {
  const d = Object.fromEntries(nodes.map((n) => [n, Infinity]))
  d[source] = 0
  for (let k = 0; k < nodes.length; k++)
    for (const e of edges) {
      const w = e.weight ?? 1
      if (d[e.from] + w < d[e.to]) d[e.to] = d[e.from] + w
      if (!directed && d[e.to] + w < d[e.from]) d[e.from] = d[e.to] + w
    }
  return d
}
// Brute force: plain recursion over the three edits.
function bruteEdit(a, b) {
  if (!a.length) return b.length
  if (!b.length) return a.length
  if (a[0] === b[0]) return bruteEdit(a.slice(1), b.slice(1))
  return 1 + Math.min(bruteEdit(a.slice(1), b.slice(1)), bruteEdit(a.slice(1), b), bruteEdit(a, b.slice(1)))
}

test('A*: cost equals brute-force shortest distance on 300 random graphs with consistent estimates', () => {
  const inputs = validInputs('astar', ALGORITHMS.astar, validateFor, 300, 7)
  assert.ok(inputs.length >= 250, `enough valid inputs (${inputs.length})`)
  let withH = 0
  for (const input of inputs) {
    if (input.heuristic) withH++
    const r = run('astar', input)
    assert.equal(r.answer.cost, bruteShortest(input)[input.target], JSON.stringify(input))
    if (r.answer.path) {
      assert.equal(r.answer.path[0], input.source)
      assert.equal(r.answer.path.at(-1), input.target)
    }
  }
  assert.ok(withH > 150, 'most inputs carry a heuristic')
})

test('A* never expands more nodes than Dijkstra settles, and fewer on the sample', () => {
  for (const input of validInputs('astar', ALGORITHMS.astar, validateFor, 200, 11)) {
    const a = run('astar', input).stats.expanded
    const settledByDijkstra = GENERATORS.dijkstra.run(structuredClone(input)).steps.filter((s) => s.line === 'settle').length
    assert.ok(a <= settledByDijkstra, JSON.stringify(input))
  }
  const sample = ALGORITHMS.astar.sample
  const r = run('astar', sample)
  assert.equal(r.answer.cost, 13)
  assert.deepEqual(r.answer.path, ['Kitchen', 'Park', 'Market', 'School', 'Mall', 'Station'])
  assert.ok(r.stats.expanded < sample.nodes.length, `expanded ${r.stats.expanded}`)
})

test('A* validation: needs a target, refuses an inconsistent estimate or a non-zero estimate at the target, warns without one', () => {
  const s = ALGORITHMS.astar.sample
  assert.equal(validateFor('astar', s).valid, true)
  assert.match(validateFor('astar', { ...s, target: undefined }).errors.join(), /target/)
  assert.match(validateFor('astar', { ...s, heuristic: { ...s.heuristic, Kitchen: 40 } }).errors.join(), /not consistent/)
  assert.match(validateFor('astar', { ...s, heuristic: { ...s.heuristic, Station: 1 } }).errors.join(), /must be 0/)
  assert.match(validateFor('astar', { ...s, heuristic: { Nowhere: 1 } }).errors.join(), /not in nodes/)
  assert.match(validateFor('astar', { ...s, heuristic: { Kitchen: -1 } }).errors.join(), /≥ 0/)
  const noH = validateFor('astar', { ...s, heuristic: undefined })
  assert.equal(noH.valid, true)
  assert.match(noH.warnings.join(), /like Dijkstra/)
  // Other graph algorithms ignore the field.
  assert.equal(validateFor('dijkstra', s).valid, true)
})

test('consistentHeuristic produces estimates the validator accepts', () => {
  const r = rng(3)
  for (const input of validInputs('dijkstra', ALGORITHMS.dijkstra, validateFor, 100, 5)) {
    const heuristic = consistentHeuristic(input, r())
    assert.equal(validateFor('astar', { ...input, heuristic }).valid, true, JSON.stringify({ input, heuristic }))
  }
})

test('edit distance equals brute-force recursion on 400 random string pairs and the edit script has that length', () => {
  const inputs = validInputs('edit_distance', ALGORITHMS.edit_distance, validateFor, 400, 13)
  for (const input of inputs) {
    const r = run('edit_distance', input)
    assert.equal(r.answer.distance, bruteEdit(input.a, input.b), JSON.stringify(input))
    assert.equal(r.answer.operations.length, r.answer.distance)
  }
  assert.equal(run('edit_distance', { a: 'KITTEN', b: 'SITTING' }).answer.distance, 3)
  assert.equal(run('edit_distance', { a: 'SAME', b: 'SAME' }).answer.distance, 0)
})

test('edit script counts add up: |a| − deletes + inserts = |b|', () => {
  for (const input of validInputs('edit_distance', ALGORITHMS.edit_distance, validateFor, 200, 17)) {
    const ops = run('edit_distance', input).answer.operations
    const dels = ops.filter((o) => o.startsWith('delete')).length
    const ins = ops.filter((o) => o.startsWith('insert')).length
    assert.equal(input.a.length - dels + ins, input.b.length, JSON.stringify(input))
  }
})

test('counting mode gives the same step counts and results for the new algorithms', () => {
  for (const id of ['astar', 'edit_distance']) {
    for (const input of [ALGORITHMS[id].sample, ...validInputs(id, ALGORITHMS[id], validateFor, 60, 23)]) {
      const full = GENERATORS[id].run(structuredClone(input))
      const counted = counting(() => GENERATORS[id].run(structuredClone(input)))
      assert.equal(counted.steps.length, full.steps.length)
      assert.deepEqual(counted.result, full.result)
    }
  }
})

test('scoring: A* only wins with a destination estimate; edit distance only when edits are asked for', () => {
  const best = (fam, c, f) => scoreFamily(fam, c, f).best
  assert.equal(best('shortest_path', {}, {}), 'dijkstra')
  assert.equal(best('shortest_path', { heuristic: true }, {}), 'astar')
  assert.equal(best('shortest_path', { heuristic: true, negativeWeights: true }, {}), 'bellman_ford')
  assert.ok(scoreFamily('shortest_path', { heuristic: true, allPairs: true }, {}).candidates.find((x) => x.id === 'astar').rejected, 'A* cannot answer all-pairs questions')
  assert.equal(best('sequence_similarity', {}, {}), 'lcs')
  assert.equal(best('sequence_similarity', { needEdits: true }, {}), 'edit_distance')
  // The fact derived from the data overrides the guess.
  const facts = validateFor('astar', ALGORITHMS.astar.sample).facts
  assert.equal(facts.heuristic, true)
  assert.equal(best('shortest_path', { heuristic: false }, facts), 'astar')
})
