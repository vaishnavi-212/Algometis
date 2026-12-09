import test from 'node:test'
import assert from 'node:assert/strict'
import { ALGORITHMS } from '../shared/registry.js'
import { GENERATORS } from '../shared/algorithms/index.js'
import { validateFor, runAlgorithm, buildEvidence } from '../shared/evidence.js'
import { counting, deepEqual } from '../shared/util.js'
import { scoreFamily, FAMILIES } from '../shared/scoring.js'
import { validInputs } from '../scripts/compare/inputs.mjs'

const full = (id, input) => GENERATORS[id].run(structuredClone(input))
const counted = (id, input) => counting(() => GENERATORS[id].run(structuredClone(input)))

test('M1: counting mode gives identical step counts, step lines, results and stats for every algorithm', () => {
  let runs = 0
  for (const [id, A] of Object.entries(ALGORITHMS)) {
    const inputs = [A.sample, ...validInputs(id, A, validateFor, 60, 1234 + id.length)]
    assert.ok(inputs.length > 10, `${id}: enough valid random inputs`)
    for (const input of inputs) {
      const a = full(id, input)
      const b = counted(id, input)
      assert.equal(b.steps.length, a.steps.length, `${id} step count`)
      assert.deepEqual(b.steps.map((s) => s.line), a.steps.map((s) => s.line), `${id} step lines`)
      assert.ok(deepEqual(b.result, a.result), `${id} result/stats on ${JSON.stringify(input)}`)
      assert.deepEqual(Object.keys(b.steps[0]), ['line'], 'counting steps carry only { line }')
      runs++
    }
  }
  assert.ok(runs > 1000, `${runs} runs`)
})

test('M1: evidence and compare numbers are unchanged by counting mode', () => {
  for (const fam of Object.keys(FAMILIES)) {
    const best = scoreFamily(fam, {}, {}).best
    const input = ALGORITHMS[best].sample
    const s = scoreFamily(fam, {}, validateFor(best, input).facts)
    const ev = buildEvidence(s, input, s.best)
    for (const row of ev.rows.filter((r) => r.ok)) assert.equal(row.animationSteps, full(row.algorithmId, input).steps.length, `${fam}/${row.algorithmId}`)
  }
  const r = runAlgorithm('bubble_sort', ALGORITHMS.bubble_sort.sample, { count: true })
  assert.equal(r.steps.length, full('bubble_sort', ALGORITHMS.bubble_sort.sample).steps.length)
  assert.ok(runAlgorithm('bubble_sort', ALGORITHMS.bubble_sort.sample).steps[0].vars, 'default mode keeps full frames for the visualizer and tutor')
})
