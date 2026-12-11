// Child-process entry for running AI-generated algorithm code (v13, Algorithm Builder).
//
// Started by sandbox/host.mjs with Node's permission model (no file-system access beyond reading this
// file, no child processes, no workers, no native addons, no WASI), an empty environment, a small heap
// and a hard timeout. Inside, the code runs in a fresh vm context per call with code generation from
// strings disabled, so Function/eval cannot be reached even through prototype tricks.
//
// Nothing from this module's realm is handed to the generated code: the arguments arrive as a JSON
// string and are parsed by the context's own JSON, the step recorder is defined inside the context,
// and results leave as a JSON string. (An object or function from this realm would expose this
// realm's Function constructor, which can generate code.)
//
// Protocol: one JSON request on stdin { source, calls: [{ fn, args, steps? }], timeoutMs, maxSteps },
// where args is [input] for run/oracle and [n, seed] for gen,
// one JSON reply on stdout { ok, results: [{ ok, value?, steps?, stepCount?, error?, ms }] }.

import vm from 'node:vm'
import { performance } from 'node:perf_hooks'

const chunks = []
process.stdin.on('data', (c) => chunks.push(c))
process.stdin.on('end', () => {
  let reply
  try {
    reply = run(JSON.parse(Buffer.concat(chunks).toString('utf8')))
  } catch (e) {
    reply = { ok: false, error: `runner: ${e.message}` }
  }
  process.stdout.write(JSON.stringify(reply))
})

// Runs inside the context. Infinity/NaN are tagged so they survive JSON.
const HARNESS = `
(function (fnName, argsJson, wantSteps, maxSteps) {
  const tag = (k, v) => (v === Infinity ? '∞' : v === -Infinity ? '-∞' : (typeof v === 'number' && v !== v) ? null : v);
  const args = JSON.parse(argsJson);
  const steps = [];
  let count = 0;
  const step = (line, message, why, vars, view) => {
    count++;
    if (count > maxSteps) throw new Error('more than ' + maxSteps + ' steps');
    // view may be a function (built only when steps are recorded, so timing runs measure the algorithm)
    if (wantSteps) steps.push(JSON.stringify({ line: line, message: message, why: why === undefined ? '' : why, vars: vars === undefined ? {} : vars, view: view === undefined ? {} : typeof view === 'function' ? view() : view }, tag));
  };
  const fns = { run: typeof run === 'function' ? run : null, oracle: typeof oracle === 'function' ? oracle : null, gen: typeof gen === 'function' ? gen : null };
  const f = fns[fnName];
  if (!f) throw new Error('missing function ' + fnName);
  // gen(n, rand): rand is a seeded PRNG (mulberry32) built here, so generated inputs are reproducible
  let seed = (args[1] >>> 0) || 1;
  const rand = () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const value = fnName === 'run' ? f(args[0], step) : fnName === 'gen' ? f(args[0], rand) : f(args[0]);
  return JSON.stringify({ value: value === undefined ? null : value, steps: wantSteps ? '[' + steps.join(',') + ']' : null, count: count }, tag);
})`

function run({ source, calls = [], timeoutMs = 2000, maxSteps = 5000 }) {
  const results = []
  for (const call of calls) {
    if (!['run', 'oracle', 'gen'].includes(call.fn)) {
      results.push({ ok: false, error: `unknown function ${call.fn}` })
      continue
    }
    // a fresh realm per call: nothing leaks between runs (determinism is checked by repeating a call)
    const ctx = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' })
    try {
      vm.runInContext(source, ctx, { timeout: timeoutMs, filename: 'generated.js' })
      const harness = vm.runInContext(HARNESS, ctx, { filename: 'harness.js' })
      const t0 = performance.now()
      // only primitives cross into the context
      const out = vm.runInContext('__h(__n, __a, __w, __m)', Object.assign(ctx, { __h: harness, __n: String(call.fn), __a: JSON.stringify(call.args || []), __w: !!call.steps, __m: Number(maxSteps) }), { timeout: timeoutMs })
      const ms = performance.now() - t0
      if (typeof out !== 'string') throw new Error('bad harness output')
      const parsed = JSON.parse(out)
      results.push({ ok: true, value: parsed.value, ...(call.steps ? { steps: JSON.parse(parsed.steps) } : {}), stepCount: parsed.count, ms })
    } catch (e) {
      const msg = String((e && e.message) || e).slice(0, 300)
      results.push({ ok: false, error: msg, timeout: /timed out/i.test(msg) })
    }
  }
  return { ok: true, results }
}
