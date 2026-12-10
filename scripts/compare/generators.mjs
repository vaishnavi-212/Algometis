#!/usr/bin/env node
// Compare every step generator against a baseline checkout: full steps (line, message, why, vars,
// view) and results must be identical.
//   node scripts/compare/generators.mjs <baselineCheckout> [--runs-per-algo 220] [--seed 7]

import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { validInputs } from './inputs.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const baseDir = path.resolve(process.argv[2] || '')
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? Number(process.argv[i + 1]) : d }
const perAlgo = arg('--runs-per-algo', 220)
const seed = arg('--seed', 7)
if (!process.argv[2]) {
  console.error('usage: node scripts/compare/generators.mjs <baselineCheckout>')
  process.exit(2)
}
const load = async (dir) => ({
  GEN: (await import(pathToFileURL(path.join(dir, 'shared/algorithms/index.js')))).GENERATORS,
  REG: (await import(pathToFileURL(path.join(dir, 'shared/registry.js')))).ALGORITHMS,
  validateFor: (await import(pathToFileURL(path.join(dir, 'shared/evidence.js')))).validateFor,
  util: await import(pathToFileURL(path.join(dir, 'shared/util.js'))),
})
const base = await load(baseDir)
const cur = await load(ROOT)
const canon = (v) => JSON.stringify(cur.util.jsonSafe(v))

let runs = 0
let diffs = 0
const perAlgoCounts = {}
for (const [id, A] of Object.entries(base.REG)) {
  if (!cur.GEN[id]) {
    console.error(`MISSING generator in current tree: ${id}`)
    diffs++
    continue
  }
  const inputs = [A.sample, ...validInputs(id, A, base.validateFor, perAlgo, seed + id.length * 31)]
  perAlgoCounts[id] = inputs.length
  for (const input of inputs) {
    runs++
    let a, b
    try { a = base.GEN[id].run(structuredClone(input)) } catch (e) { a = { error: e.message } }
    try { b = cur.GEN[id].run(structuredClone(input)) } catch (e) { b = { error: e.message } }
    if (canon(a) !== canon(b)) {
      diffs++
      if (diffs <= 5) {
        const i = (a.steps || []).findIndex((s, k) => canon(s) !== canon(b.steps?.[k]))
        console.error(`DIFF ${id} input=${JSON.stringify(input)} firstStep=${i}\n  base: ${canon(a.steps?.[i]).slice(0, 300)}\n  cur:  ${canon(b.steps?.[i]).slice(0, 300)}`)
      }
    }
  }
}
console.log(`Compared ${runs} runs over ${Object.keys(perAlgoCounts).length} algorithms against ${baseDir}: ${diffs} difference(s).`)
console.log(JSON.stringify(perAlgoCounts))
process.exit(diffs ? 1 : 0)
