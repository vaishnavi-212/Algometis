// Executed grading through the optional external sandbox (server/review/sandbox.js).
// Without a sandbox this returns { ran: false, reason } and nothing is executed anywhere.

import { generateTests, familyFor, IO_FORMATS, preview } from './testgen.js'

const C_LIKE = new Set(['c', 'cpp'])

/**
 * @param {object} o
 * @param {object|null} o.sandbox      createSandbox(...) or null
 * @param {string} o.language          first-class language id
 * @param {string} o.source            the submission (a whole program reading stdin)
 * @param {string|null} o.algorithmId  the detected/recommended catalog algorithm (chooses the tests)
 * @param {string|null} o.category     the assignment category (fallback for choosing the tests)
 * @param {boolean} o.sorted           search tests use sorted input (binary search assignments)
 */
export async function runTests({ sandbox, language, source, algorithmId = null, category = null, sorted = true, deadlineMs = 60000 }) {
  const family = familyFor(algorithmId, category)
  if (!sandbox) return { ran: false, reason: 'No sandbox is configured (SANDBOX_PROVIDER / SANDBOX_URL), so the code was not run. Criteria that need execution show "not run".', family, ioFormat: family ? IO_FORMATS[family] : null }
  if (!family) return { ran: false, reason: 'No test generator matches this assignment (supported: sorting, searching, topological order, coin change, edit distance, LCS, 0/1 knapsack).', family: null, ioFormat: null }
  const tests = generateTests(family, { sorted })
  const t0 = Date.now()
  const cases = []
  let reason = null
  const expired = () => Date.now() - t0 >= deadlineMs
  let firstOut = null
  for (const tc of tests) {
    if (expired() || reason) {
      reason ||= 'Review time budget exhausted.'
      cases.push({ tier: tc.tier, name: tc.name, status: 'skipped', pass: null, detail: reason })
      continue
    }
    const r = await sandbox.execute({ language, source, stdin: tc.stdin, timeLimitMs: tc.tier === 'large' ? 5000 : 2000 })
    if (r.status === 'compile_error') {
      return { ran: false, family, ioFormat: IO_FORMATS[family], reason: 'Compilation failed.', compileError: (r.stderr || 'Compilation failed').slice(0, 2000), cases: [], tiers: {}, counterexample: null }
    }
    if (r.status === 'error') {
      reason = 'Sandbox unavailable. Unfinished tests were excluded.'
      cases.push({ tier: tc.tier, name: tc.name, status: 'error', pass: null })
      continue
    }
    if (tc === tests[0]) firstOut = r.stdout
    const pass = r.status === 'ok' && tc.check(r.stdout)
    cases.push({ tier: tc.tier, name: tc.name, size: tc.size, status: r.status, pass, timeMs: r.timeMs, memoryKb: r.memoryKb, input: preview(tc.stdin), expected: String(tc.expected).slice(0, 200), got: preview(r.stdout, 200), stderr: r.stderr ? r.stderr.slice(0, 300) : undefined })
  }
  if (!cases.some(c => c.pass !== null)) return { ran: false, family, ioFormat: IO_FORMATS[family], reason, cases, tiers: {}, counterexample: null }
  const tiers = {}
  for (const c of cases.filter((x) => x.pass !== null)) {
    const t = (tiers[c.tier] ||= { cases: 0, passed: 0, maxMs: null, maxKb: null })
    t.cases++
    if (c.pass) t.passed++
    if (Number.isFinite(c.timeMs)) t.maxMs = Math.max(t.maxMs ?? 0, c.timeMs)
    if (Number.isFinite(c.memoryKb)) t.maxKb = Math.max(t.maxKb ?? 0, c.memoryKb)
  }
  // the smallest failing case is the counterexample (tests are ordered small → large)
  const fail = cases.filter((c) => c.pass === false).sort((a, b) => (a.size ?? 0) - (b.size ?? 0))[0] || null
  const counterexample = fail ? { tier: fail.tier, name: fail.name, input: fail.input, expected: fail.expected, got: fail.got, status: fail.status, stderr: fail.stderr } : null

  // determinism: the first small case again must give the same output
  let determinism = { status: 'not_run' }
  const first = tests[0]
  if (!reason && !expired() && first && cases[0]?.status === 'ok') {
    const again = await sandbox.execute({ language, source, stdin: first.stdin, timeLimitMs: 2000 })
    if (again.status === 'ok') determinism = again.stdout === firstOut ? { status: 'pass', detail: 'The same input gave the same output twice.' } : { status: 'fail', detail: 'The same input gave different output on a second run.' }
  }
  // optimisation levels and sanitizers: C/C++ on Judge0 only (Piston has no compiler flags)
  let optimisation = { status: 'not_run', reason: C_LIKE.has(language) ? 'The sandbox provider does not accept compiler flags (Piston); use Judge0 for -O0/-O2 and sanitizer runs.' : 'Only meaningful for C and C++.' }
  let warnings = null
  let sanitizers = { ...optimisation }
  if (C_LIKE.has(language) && sandbox.supportsFlags) {
    const unavailable = { status: 'not_run', reason: 'Flagged runs did not complete successfully.' }
    const flagged = (t, flags) => reason || expired() ? { status: 'skipped' } : sandbox.execute({ language, source, stdin: t.stdin, flags })
    const small = tests.filter((t) => t.tier === 'small').slice(0, 4)
    const lint = await flagged(small[0], '-Wall -Wextra -Wpedantic')
    if (lint.status === 'ok' && typeof lint.compilerOutput === 'string') {
      warnings = lint.compilerOutput.split('\n').filter(line => /warning:/i.test(line))
    }
    const outs = { O0: [], O2: [] }
    for (const lvl of ['O0', 'O2']) for (const t of small) outs[lvl].push(await flagged(t, `-${lvl}`))
    const same = outs.O0.every((r, i) => r.status === outs.O2[i].status && r.stdout === outs.O2[i].stdout)
    optimisation = [...outs.O0, ...outs.O2].some(r => r.status !== 'ok') ? unavailable : { status: same ? 'pass' : 'fail', detail: same ? 'Same output at -O0 and -O2 on the small tier.' : 'Output differs between -O0 and -O2: usually undefined behaviour.' }
    const san = []
    let complete = true
    for (const t of small) {
      const r = await flagged(t, '-fsanitize=address,undefined -fno-omit-frame-pointer -g')
      if (r.status !== 'ok') complete = false
      if (['error', 'compile_error', 'skipped'].includes(r.status)) continue
      if (/AddressSanitizer|runtime error:|LeakSanitizer/.test(r.stderr)) san.push({ test: t.name, report: r.stderr.split('\n').find((l) => /Sanitizer|runtime error:/.test(l))?.slice(0, 200) })
    }
    sanitizers = !complete && !san.length ? unavailable : { status: san.length ? 'fail' : 'pass', findings: san }
  }
  return { ran: true, reason, family, ioFormat: IO_FORMATS[family], provider: sandbox.provider, cases, tiers, counterexample, determinism, optimisation, sanitizers, warnings, ms: Date.now() - t0 }
}
