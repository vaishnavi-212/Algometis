// The verification gate for generated algorithms (v13). Nothing is shown to a student before every
// check here passes:
//   1. shape        the spec has every field, a known view, a category, O(...) complexity
//   2. allowlist    the source parses in the restricted subset (sandbox/restricted.mjs) and declares
//                   run(input, step), oracle(input), gen(n, rand); the oracle does not call run
//   3. schema       the example and edge cases are valid against the input schema
//   4. steps        running the example gives steps in the shared format: a known code-panel line
//                   marker, a message, and a view that satisfies the chosen view's contract
//   5. determinism  the example gives the same steps and result twice (in separate processes)
//   6. oracle       run's `compare` equals the oracle's answer on edge inputs and seeded random inputs
//   7. complexity   step counts on growing inputs (n, 2n, 4n, 8n) fit the claimed growth class;
//                   wall time is measured and reported alongside
// All code runs in the process sandbox (sandbox/host.mjs), never in this process.

import { validateProgram } from '../../sandbox/restricted.mjs'
import { checkSpecShape, checkSchema, checkView, GROWTH } from './spec.js'

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const clip = (v, n = 160) => {
  const s = JSON.stringify(v)
  return s === undefined ? 'undefined' : s.length > n ? `${s.slice(0, n)}…` : s
}

/** The body of a top-level function, by text (used to check that the oracle is independent of run). */
function functionText(src, name) {
  const at = src.search(new RegExp(`\\bfunction\\s+${name}\\s*\\(`))
  if (at < 0) return ''
  const rest = src.slice(at + 1)
  const nextFn = rest.search(/\n\s*function\s+[A-Za-z_]\w*\s*\(/)
  return nextFn < 0 ? src.slice(at) : src.slice(at, at + 1 + nextFn)
}

/** Least-squares slope of log(y) against log(x). */
function slope(xs, ys) {
  const pts = xs.map((x, i) => [Math.log(x), Math.log(Math.max(1, ys[i]))])
  const mx = pts.reduce((a, p) => a + p[0], 0) / pts.length
  const my = pts.reduce((a, p) => a + p[1], 0) / pts.length
  const num = pts.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0)
  const den = pts.reduce((a, p) => a + (p[0] - mx) ** 2, 0)
  return den ? num / den : 0
}

/**
 * @param {object} spec
 * @param {object} o
 * @param {object} o.sandbox  createProcessSandbox()
 * @returns {Promise<{ ok, checks: [{ id, name, ok, detail }], problems: string[], measurements, sample }>}
 */
export async function verifySpec(spec, { sandbox, seed = 7, randomCases = 10 } = {}) {
  const checks = []
  const add = (id, name, ok, detail) => checks.push({ id, name, ok, detail })
  const done = (extra = {}) => ({ ok: checks.every((c) => c.ok), checks, problems: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), ...extra })

  // 1. shape
  const shape = checkSpecShape(spec)
  add('shape', 'Spec fields', !shape.errors.length, shape.errors.length ? shape.errors.join('; ') : 'All fields present.')
  if (shape.errors.length) return done()

  // 2. parser-based allowlist
  const v = validateProgram(spec.source, { required: ['run', 'oracle', 'gen'], arity: { run: 2, oracle: 1, gen: 2 } })
  const oracleCallsRun = /\brun\s*\(/.test(functionText(spec.source, 'oracle'))
  add('allowlist', 'Restricted-code allowlist', v.ok && !oracleCallsRun, v.ok ? (oracleCallsRun ? 'oracle() calls run(); it must be written independently.' : 'The source parses in the restricted subset; every name is declared or allowlisted.') : v.errors.join('; '))
  if (!v.ok || oracleCallsRun) return done()

  // 3. schema
  const edge = Array.isArray(spec.edgeCases) ? spec.edgeCases.slice(0, 8) : []
  const schemaErrs = [...checkSchema(spec.inputSchema, spec.example, 'example'), ...edge.flatMap((e, i) => checkSchema(spec.inputSchema, e, `edgeCases[${i}]`))]
  add('schema', 'Example and edge cases match the input schema', !schemaErrs.length, schemaErrs.length ? schemaErrs.slice(0, 5).join('; ') : `Example and ${edge.length} edge case(s) are valid.`)
  if (schemaErrs.length) return done()

  if (!sandbox?.available) {
    add('sandbox', 'Sandbox available', false, 'The process sandbox is not available on this Node version, so the code cannot be verified (nothing is shown unverified).')
    return done()
  }

  // generated inputs: sizes 0..3 (edges) and seeded random sizes
  const genSizes = [0, 1, 2, 3, ...Array.from({ length: randomCases }, (_, i) => 3 + i)]
  const base = Math.max(2, Math.min(64, Number(spec.growthBase) || (spec.growth === '2^n' ? 4 : 16)))
  const growthSizes = spec.growth === '2^n' ? [base, base + 1, base + 2, base + 3] : [base, base * 2, base * 4, base * 8]
  const genCalls = [...genSizes.map((n, i) => ({ fn: 'gen', args: [n, seed + i] })), ...growthSizes.map((n, i) => ({ fn: 'gen', args: [n, seed + 100 + i] }))]
  const g = await sandbox.exec(spec.source, genCalls, { timeoutMs: 1500 })
  if (!g.ok || g.results.some((r) => !r.ok)) {
    add('gen', 'Input generator', false, g.ok ? `gen() failed: ${g.results.find((r) => !r.ok).error}` : g.error)
    return done()
  }
  const generated = g.results.slice(0, genSizes.length).map((r) => r.value)
  const growthInputs = g.results.slice(genSizes.length).map((r) => r.value)
  const genErrs = [...generated, ...growthInputs].flatMap((inp, i) => checkSchema(spec.inputSchema, inp, `gen #${i}`))
  add('gen', 'Input generator', !genErrs.length, genErrs.length ? `gen() made inputs that break the schema: ${genErrs.slice(0, 3).join('; ')}` : `${generated.length + growthInputs.length} inputs generated, all valid.`)
  if (genErrs.length) return done()

  // 4 + 5. steps on the example, twice (separate processes), plus the oracle on the example
  const [a, b] = await Promise.all([sandbox.exec(spec.source, [{ fn: 'run', args: [spec.example], steps: true }, { fn: 'oracle', args: [spec.example] }]), sandbox.exec(spec.source, [{ fn: 'run', args: [spec.example], steps: true }])])
  const ra = a.ok && a.results[0]
  if (!ra?.ok) {
    add('steps', 'Step format', false, `run(example) failed: ${a.ok ? ra?.error : a.error}`)
    return done()
  }
  const lines = shape.code.javascript.lines
  const stepErrs = []
  if (!ra.steps.length) stepErrs.push('run(example) recorded no steps')
  ra.steps.forEach((s, i) => {
    if (stepErrs.length > 6) return
    if (!Object.hasOwn(lines, s.line)) stepErrs.push(`step ${i}: line "${s.line}" is not a //@marker in code.javascript`)
    if (typeof s.message !== 'string' || !s.message.trim()) stepErrs.push(`step ${i}: message is empty`)
    for (const e of checkView(spec.view, s.view)) stepErrs.push(`step ${i}: ${e}`)
  })
  const val = ra.value || {}
  if (val.compare === undefined || typeof val.summary !== 'string') stepErrs.push('run() must return { answer, compare, summary }')
  add('steps', `Steps match the shared format and the ${spec.view} view`, !stepErrs.length, stepErrs.length ? stepErrs.slice(0, 6).join('; ') : `${ra.steps.length} steps; every line marker, message and view is valid.`)
  const rb = b.ok && b.results[0]
  const deterministic = !!rb?.ok && same(ra.steps, rb.steps) && same(ra.value, rb.value)
  add('determinism', 'Same output on repeated runs', deterministic, deterministic ? 'Two runs in separate processes gave identical steps and results.' : 'Two runs of the example gave different steps or results.')
  if (stepErrs.length || !deterministic) return done()

  // 6. oracle on the example, edge cases and generated inputs
  const inputs = [{ label: 'example', input: spec.example }, ...edge.map((input, i) => ({ label: `edge case ${i + 1}`, input })), ...generated.map((input, i) => ({ label: `generated (n = ${genSizes[i]}, seed ${seed + i})`, input }))]
  const o = await sandbox.exec(spec.source, inputs.flatMap(({ input }) => [{ fn: 'run', args: [input] }, { fn: 'oracle', args: [input] }]), { timeoutMs: 1500, maxSteps: 100000 })
  let mismatch = null
  let compared = 0
  if (!o.ok) mismatch = { label: 'all', detail: o.error }
  else
    for (let i = 0; i < inputs.length && !mismatch; i++) {
      const r = o.results[2 * i]
      const q = o.results[2 * i + 1]
      if (!r.ok) mismatch = { label: inputs[i].label, detail: `run() failed: ${r.error}`, input: inputs[i].input }
      else if (!q.ok) mismatch = { label: inputs[i].label, detail: `oracle() failed: ${q.error}`, input: inputs[i].input }
      else if (!same(r.value?.compare, q.value)) mismatch = { label: inputs[i].label, detail: `run gives ${clip(r.value?.compare)}, the oracle gives ${clip(q.value)}`, input: inputs[i].input }
      else compared++
    }
  add('oracle', 'Matches the independent oracle', !mismatch, mismatch ? `${mismatch.label}: ${mismatch.detail}${mismatch.input !== undefined ? ` (input ${clip(mismatch.input, 200)})` : ''}` : `Agrees with oracle() on ${compared} inputs (example, ${edge.length} edge case(s), ${generated.length} generated).`)
  if (mismatch) return done({ counterexample: mismatch })

  // 7. complexity: step counts (deterministic) and wall time on growing inputs
  const t = await sandbox.exec(spec.source, growthInputs.map((input) => ({ fn: 'run', args: [input] })), { timeoutMs: 3000, maxSteps: 400000 })
  if (!t.ok || t.results.some((r) => !r.ok)) {
    add('complexity', `Growth fits ${spec.complexity.time}`, false, `the timing runs failed: ${t.ok ? t.results.find((r) => !r.ok).error : t.error}`)
    return done()
  }
  const stepsAt = t.results.map((r) => r.stepCount)
  const msAt = t.results.map((r) => Math.round(r.ms * 100) / 100)
  const claimed = GROWTH[spec.growth]
  let fits
  let detail
  if (spec.growth === '2^n') {
    const ratio = stepsAt[3] / Math.max(1, stepsAt[0])
    fits = ratio >= 2.5
    detail = `steps grow ×${ratio.toFixed(1)} from n = ${growthSizes[0]} to ${growthSizes[3]} (exponential growth expects at least ×2.5)`
  } else {
    const k = slope(growthSizes, stepsAt)
    const lo = claimed === 0 ? -0.3 : Math.max(0, claimed - 1.2)
    fits = k <= claimed + 0.6 && k >= lo
    detail = `measured growth ≈ n^${k.toFixed(2)} (steps ${stepsAt.join(' → ')} for n = ${growthSizes.join(', ')}); claimed ${spec.growth} (accepted n^${lo.toFixed(1)} … n^${(claimed + 0.6).toFixed(1)})`
  }
  // Small runs include VM startup. Reject sustained excess time at both larger sizes,
  // allowing for scheduling noise and the timer floor on shared hosts.
  if (spec.growth !== '2^n') {
    const baseMs = Math.max(2, msAt[0], msAt[1])
    const excessive = msAt.slice(2).every((ms, i) => ms > baseMs * 4 * (growthSizes[i + 2] / growthSizes[1]) ** (claimed + 0.6))
    if (excessive) {
      fits = false
      detail += ', elapsed time grew faster than the claimed bound'
    }
  }
  add('complexity', `Growth fits ${spec.complexity.time}`, fits, `${detail}; wall time ${msAt.join(' → ')} ms.`)
  return done({ measurements: { sizes: growthSizes, steps: stepsAt, ms: msAt }, sample: { steps: ra.steps, result: ra.value } })
}
