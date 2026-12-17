// v13: the restricted-code allowlist, the process sandbox and the verification gate for generated
// algorithms (Algorithm Builder).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { validateProgram, parse } from '../sandbox/restricted.mjs'
import { createProcessSandbox, childArgs, permissionFlag } from '../sandbox/host.mjs'
import { RECIPES, findRecipe } from '../server/builder/recipes.js'
import { verifySpec } from '../server/builder/verify.js'
import { checkSchema, checkView, canonicalName } from '../server/builder/spec.js'

const sandbox = createProcessSandbox({ concurrency: 2 })
const recipe = (id) => structuredClone(RECIPES.find((r) => r.spec.id === id).spec)

test('the allowlist rejects imports, globals, dynamic code, prototype tricks, timers and network', () => {
  const bad = {
    import: 'import fs from "fs"',
    require: 'function run(){ return require("fs") }',
    this: 'function run(){ return this }',
    globalThis: 'function run(){ return globalThis }',
    ctor: 'function run(i){ return i.constructor }',
    proto: 'function run(i){ return i["__proto__"] }',
    protoKey: 'function run(){ return { __proto__: null } }',
    eval: 'function run(){ return eval("1") }',
    Function: 'function run(){ return new Function("x") }',
    computedGlobal: 'function run(){ return Math["max"] }',
    timer: 'function run(){ return setTimeout }',
    fetch: 'function run(){ return fetch("x") }',
    process: 'function run(){ return process }',
    regex: 'function run(){ return /a+/ }',
    call: 'function run(f){ return f.call }',
    undeclared: 'function run(){ x = 1 }',
    asyncFn: 'async function run(){ }',
    generator: 'function* run(){ }',
    classDecl: 'class A {}',
    getter: 'function run(){ return { get x() { return 1 } } }',
    label: 'function run(){ outer: for (;;) {} }',
    tryCatch: 'function run(){ try { } catch (e) { } }',
    reserved: 'function run(){ const __h = 1 }',
    topLevelCode: 'const x = 1',
    newDate: 'function run(){ return new Date() }',
    dollar: 'function run(){ const $ = 1 }',
  }
  for (const [name, src] of Object.entries(bad)) assert.equal(validateProgram(src).ok, false, name)
})

test('the allowlist accepts the offline recipes and normal algorithm code', () => {
  for (const r of RECIPES) assert.deepEqual(validateProgram(r.spec.source, { required: ['run', 'oracle', 'gen'], arity: { run: 2, oracle: 1, gen: 2 } }).errors, [], r.spec.id)
  assert.ok(parse('function f(a) { const [x, y] = a; for (const [k, v] of Object.entries({ x })) { } return `${x}-${y}` }'))
})

test('the child process is started with the permission model and no code generation', () => {
  const perm = permissionFlag()
  assert.ok(perm, 'Node 20+ has a permission flag')
  const args = childArgs(perm)
  assert.equal(args[0], perm)
  assert.ok(args.includes('--disallow-code-generation-from-strings'))
  assert.ok(args.some((a) => a.startsWith('--allow-fs-read=') && a.endsWith('runner.mjs')))
  assert.ok(!args.some((a) => /--allow-(fs-write|child-process|worker|addons|wasi)/.test(a)))
  // the same flags really deny file reads and child processes
  const probe = path.join(path.dirname(args.at(-1)), 'runner.mjs')
  const r = spawnSync(process.execPath, [perm, `--allow-fs-read=${probe}`, '-e', "try{require('fs').readFileSync('/etc/hostname')}catch(e){console.log(e.code)};try{require('child_process').execSync('true')}catch(e){console.log(e.code)}"], { encoding: 'utf8', env: {} })
  assert.match(r.stdout, /ERR_ACCESS_DENIED[\s\S]*ERR_ACCESS_DENIED/)
})

test('runtime defence: escapes that pass the parser are still blocked; loops, memory and steps are capped', async () => {
  const run = async (src) => (await sandbox.exec(src, [{ fn: 'run', args: [{}] }])).results?.[0] || (await sandbox.exec(src, [{ fn: 'run', args: [{}] }]))
  const escape = await run("function run(input, step) { return step['constr' + 'uctor']('return process')() }")
  assert.equal(escape.ok, false)
  assert.match(escape.error, /Code generation from strings disallowed/)
  const viaInput = await run("function run(input, step) { const k = 'constr' + 'uctor'; return input[k][k]('return 1')() }")
  assert.match(viaInput.error, /Code generation/)
  const loop = await run('function run(input, step) { while (true) {} }')
  assert.equal(loop.timeout, true)
  const mem = await sandbox.exec('function run(input, step) { const a = []; while (true) a.push(new Array(1e6).fill(1)) }', [{ fn: 'run', args: [{}] }])
  assert.equal(mem.ok, false)
  const steps = await run("function run(input, step) { for (let i = 0; i < 1e9; i++) step('x', 'm') }")
  assert.match(steps.error, /more than 5000 steps/)
  const small = createProcessSandbox({ maxOutputBytes: 2000 })
  const big = await small.exec("function run(input, step) { const a = []; for (let i = 0; i < 5000; i++) a.push('xxxxxxxxxx'); return { compare: a } }", [{ fn: 'run', args: [{}] }])
  assert.match(big.error, /output larger/)
})

test('every offline recipe passes the verification gate', async () => {
  for (const r of RECIPES) {
    const v = await verifySpec(r.spec, { sandbox })
    assert.equal(v.ok, true, `${r.spec.id}: ${v.problems.join(' | ')}`)
    assert.deepEqual(v.checks.map((c) => c.id), ['shape', 'allowlist', 'schema', 'gen', 'steps', 'determinism', 'oracle', 'complexity'])
    assert.ok(v.sample.steps.length > 0 && v.measurements.steps.length === 4)
  }
})

test('the gate rejects a wrong answer (with a counterexample), a bad view, a missing marker, a bad example and a false complexity claim', async () => {
  const wrong = recipe('kmp_search')
  wrong.source = wrong.source.replace('found.push(t - p.length + 1)', 'if (t > 3) found.push(t - p.length + 1)')
  const w = await verifySpec(wrong, { sandbox })
  assert.equal(w.ok, false)
  assert.match(w.problems.join(' '), /oracle/)
  assert.ok(w.counterexample)

  const view = recipe('kmp_search')
  view.view = 'array'
  assert.match((await verifySpec(view, { sandbox })).problems.join(' '), /view\.kind/)

  const marker = recipe('kmp_search')
  marker.code.javascript = marker.code.javascript.replace('//@fallback', '')
  assert.match((await verifySpec(marker, { sandbox })).problems.join(' '), /"fallback" is not a \/\/@marker/)

  const example = recipe('union_find')
  example.example = { n: 'seven', unions: [], queries: [] }
  assert.match((await verifySpec(example, { sandbox })).problems.join(' '), /example\.n must be an integer/)

  const claim = recipe('union_find')
  claim.complexity.time = 'O(log n)'
  claim.growth = 'log n'
  const c = await verifySpec(claim, { sandbox })
  assert.equal(c.ok, false)
  assert.match(c.problems.join(' '), /measured growth/)

  const copied = recipe('n_queens')
  copied.source = copied.source.replace(/function oracle\(input\) \{[\s\S]*?\n\}\n/, 'function oracle(input) {\n  return run(input, () => 0).compare\n}\n')
  assert.match((await verifySpec(copied, { sandbox })).problems.join(' '), /independently/)

  const builtin = recipe('trie_prefix')
  builtin.id = 'merge_sort'
  assert.match((await verifySpec(builtin, { sandbox })).problems.join(' '), /verified built-in/)
})

test('schema, view contracts, canonical names and recipe matching', () => {
  assert.deepEqual(checkSchema({ type: 'object', required: ['a'], additionalProperties: false, properties: { a: { type: 'integer', minimum: 0 } } }, { a: 2 }), [])
  assert.equal(checkSchema({ type: 'object', required: ['a'], additionalProperties: false, properties: { a: { type: 'integer' } } }, { a: 1, b: 2 }).length, 1)
  assert.deepEqual(checkView('graph', { kind: 'graph', nodes: ['a'], edges: [{ from: 'a', to: 'b' }] }), ['graph view: edge {"from":"a","to":"b"} uses an unknown node'])
  assert.equal(canonicalName('Knuth–Morris–Pratt (KMP) algorithm'), canonicalName('knuth morris pratt'))
  assert.equal(findRecipe('I need KMP for searching logs')?.id, 'kmp_search')
  assert.equal(findRecipe('maximum flow through pipes')?.id, 'max_flow')
  assert.equal(findRecipe('sort my numbers'), null)
})

test('only sandbox/host.mjs may start processes', () => {
  const root = path.resolve(import.meta.dirname, '..')
  const hits = []
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.(m?js|jsx)$/.test(e.name) && /child_process/.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative(root, p).split(path.sep).join('/'))
    }
  }
  for (const d of ['server', 'shared', 'src', 'sandbox']) walk(path.join(root, d))
  assert.deepEqual(hits, ['sandbox/host.mjs'])
})

test('sustained excessive timing growth rejects plausible step counts', async () => {
  const measured = { available: sandbox.available, async exec(source, calls, opts) {
    const output = await sandbox.exec(source, calls, opts)
    if (calls.length === 4 && calls.every(c => c.fn === 'run')) {
      output.results.forEach((r, i) => { r.ms = [1, 1, 800, 1500][i] })
    }
    return output
  } }
  const result = await verifySpec(recipe('union_find'), { sandbox: measured })
  assert.match(result.problems.join(' '), /elapsed time grew faster/)
})
