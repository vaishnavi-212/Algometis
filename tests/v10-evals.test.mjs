// The eval suite itself: enough cases, every problem family covered, and deterministic offline.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { FAMILIES } from '../shared/scoring.js'

const load = (f) => JSON.parse(fs.readFileSync(new URL(`../evals/cases/${f}`, import.meta.url), 'utf8')).cases

test('evals: at least 30 stories covering every family, off-topic, ambiguous and injection cases, plus C programs', () => {
  const solve = load('solve.json')
  assert.ok(solve.length >= 30, `${solve.length} solve stories`)
  for (const fam of Object.keys(FAMILIES)) assert.ok(solve.some((c) => c.family === fam && c.expect.status === 'done'), `family ${fam}`)
  for (const kind of ['off_topic', 'injection', 'concept']) assert.ok(solve.some((c) => c.family === kind), kind)
  assert.ok(solve.some((c) => c.expect.status === 'clarify'), 'ambiguous stories')
  assert.equal(new Set(solve.map((c) => c.id)).size, solve.length, 'unique ids')
  assert.ok(load('code-review.json').length >= 8)
  assert.ok(load('supervisor.json').length >= 8)
})

test('evals: offline mode is deterministic (two runs give the same results)', () => {
  const run = () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'eval-')), 'report.json')
    execFileSync(process.execPath, ['evals/run.mjs', '--quiet', '--no-compare', '--out', file], { cwd: new URL('..', import.meta.url), encoding: 'utf8' })
    const json = JSON.parse(fs.readFileSync(file, 'utf8'))
    return Object.fromEntries(Object.entries(json.suites).map(([k, s]) => [k, s.results.map((r) => [r.id, r.pass, JSON.stringify(r.got)])]))
  }
  assert.deepEqual(run(), run())
})
