// Algorithm Builder agent (v13). When a student needs an algorithm that is not among the 22 verified
// built-ins, it writes one as a structured spec, runs it through the verification gate, and stores
// it as "AI-generated · not yet reviewed" (visible only to that student until an admin approves it).
//
//   check_catalog     is it already a built-in, or already generated (dedupe by canonical name)?
//   get_step_format   the shared step format, the chosen view's contract and the restricted-code rules
//   submit_spec       run the verification gate (server/builder/verify.js); at most 3 submissions
//                     (the first and two revisions); on success the spec is stored as pending
//   report_result     finish: what happened, checked in code against what the tools returned
//
// Generated code is untrusted: it is parsed by the restricted-code allowlist and runs only in the
// process sandbox (sandbox/host.mjs). On failure the student gets the closest verified algorithm.

import { runToolLoop } from '../agent/toolLoop.js'
import { T } from '../agent/trace.js'
import { emitTrace } from '../agent/events.js'
import { BUILDER_TOOLS } from './allowlists.js'
import { delimit, DATA_RULE } from './safety.js'
import { verifySpec } from '../builder/verify.js'
import { VIEWS, GROWTH, GENERATED_CATEGORIES, canonicalName } from '../builder/spec.js'
import { findRecipe } from '../builder/recipes.js'
import { closestBuiltin, builtinNamed } from '../builder/needs.js'
import { GLOBALS } from '../../sandbox/restricted.mjs'
import { ALGORITHMS } from '../../shared/registry.js'
import { generatedEntry, refreshCatalog } from '../algorithms/catalog.js'

export const MAX_SUBMISSIONS = 3

export const BUILDER_SYSTEM = `You are the Algorithm Builder agent of AlgoMetis. A student needs an algorithm that is not among the 22 verified built-ins. You write it as a structured spec, and a verification gate runs it in a sandbox before anyone sees it.

Work in a loop with tools:
1. check_catalog(name): if it is already a built-in or already generated, stop and report that.
2. get_step_format(view): read the step format, the view contract and the restricted-code rules.
3. submit_spec(spec): the gate checks the spec (allowlist, schema, step format, determinism, an independent oracle on random and edge inputs, and complexity growth). If it fails, read the problems, fix exactly those, and submit again. You have ${MAX_SUBMISSIONS} submissions in total.
4. report_result(status, message): "verified" only if submit_spec accepted the spec; "exists" if check_catalog found it; otherwise "failed" (the student then gets the closest verified algorithm).

Spec rules: id (lowercase_with_underscores), name, aliases, category (${GENERATED_CATEGORIES.join(', ')}), description, whenToUse, pitfalls, complexity {time, space} in O(...) form, growth (${Object.keys(GROWTH).join(', ')}), view (${VIEWS.join(', ')}), inputSchema (JSON schema; include maximum sizes), example, edgeCases, code.javascript (the code panel, with //@marker comments at the end of lines), source.
source is restricted JavaScript with exactly three top-level functions: run(input, step), oracle(input), gen(n, rand). run records steps with step(lineMarker, message, why, vars, () => view) and returns { answer, compare, summary }. oracle is a separate brute-force method returning what compare must equal; it must not call run. gen returns a valid random input of size n using rand().
${DATA_RULE}`

const obj = (properties = {}, required = []) => ({ type: 'object', required, properties })
export const BUILDER_TOOL_DEFS = [
  { name: 'check_catalog', description: 'Is this algorithm already a verified built-in, or already generated? Also returns the closest verified algorithm.', parameters: obj({ name: { type: 'string', maxLength: 120 } }, ['name']) },
  { name: 'get_step_format', description: 'The shared step format, the contract of one visualizer view, and the restricted-code rules.', parameters: obj({ view: { type: 'string', enum: VIEWS } }, ['view']) },
  { name: 'submit_spec', description: `Run the verification gate on a spec. At most ${MAX_SUBMISSIONS} submissions.`, parameters: obj({ spec: { type: 'object' } }, ['spec']) },
  { name: 'report_result', description: 'Finish: report what happened.', parameters: obj({ status: { type: 'string', enum: ['verified', 'exists', 'failed'] }, message: { type: 'string', maxLength: 1200 } }, ['status', 'message']) },
]

const VIEW_CONTRACT = {
  array: '{ kind: "array", values: number[], labels?: string[], highlight?: { index: "compare"|"swap"|"found"|"sorted" }, pointers?: { name: index }, range?: [lo, hi], sorted?: number[] }',
  graph: '{ kind: "graph", nodes: string[], edges: [{ from, to, weight? }], edgeState?: { edgeIndex: "considered"|"tree"|"path"|"rejected" }, nodeState?: { node: "frontier"|"current"|"settled"|"path" }, badges?: { node: text }, directed?: boolean }',
  table: '{ kind: "table", caption, rowHeaders: string[], colHeaders: string[], cells: string[][] (rows × columns), highlight?: { "row,col": "current"|"source"|"path"|"updated" }, focusRow?, focusCol? }',
  items: '{ kind: "items", items: [{ name, sub?, state?: "current"|"taken", fill: 0..1 }], meter?: { label, used, total } }',
  timeline: '{ kind: "timeline", activities: [{ name, start, end, state? }], lastEnd? }',
}

/** The report_result verifier: the status must be what the tools established. */
export function verifyReport({ status, message }, facts) {
  const problems = []
  if (status === 'verified' && !facts.stored) problems.push('Only report "verified" after submit_spec accepted a spec.')
  if (status === 'exists' && !facts.existing) problems.push('Only report "exists" when check_catalog found the algorithm.')
  if (status === 'failed' && (facts.stored || facts.existing)) problems.push(`The algorithm was ${facts.stored ? 'verified and stored' : 'found in the catalog'}; report that instead of "failed".`)
  if (status === 'failed' && facts.closest && !String(message).toLowerCase().includes(facts.closest.name.toLowerCase().split(' (')[0])) problems.push(`Name the closest verified algorithm (${facts.closest.name}) for the student.`)
  if (/\b(approved|reviewed by|checked by (a|an|the) (human|teacher|admin))\b/i.test(message) && !/not (yet )?(been )?(reviewed|approved)/i.test(message)) problems.push('A new algorithm is not reviewed yet: say it is "not yet reviewed".')
  return { ok: problems.length === 0, problems }
}

/** The report written from what the tools established (offline path, and fallback for a rejected report). */
export function composeReport(facts, error = null) {
  if (facts.stored) return `${facts.stored.name} passed every verification check. It is AI-generated and not yet reviewed: you can use it now, and everyone else will see it after an admin approves it.`
  if (facts.existing) return `${facts.existing.name} is already in the catalog${facts.existing.builtin ? ' as a verified built-in' : facts.existing.visible ? '' : ' and is waiting for an admin review'}.`
  const why = facts.submissions ? ` (${facts.submissions} attempt${facts.submissions === 1 ? '' : 's'} failed the checks)` : error ? ' (no AI model is available and there is no offline recipe for it)' : ' (there is no offline recipe for it, and no AI model wrote one)'
  return `I could not build a verified version${why}. The closest verified algorithm is ${facts.closest.name}.`
}

/**
 * @param {object} task  { request, name? }   the student's words (story, code, or an algorithm name)
 * @param {object} ctx   { llm, generated, sandbox, studentId, budget }
 */
export async function runBuilderAgent({ request, name }, { llm, generated, sandbox, studentId = 'anonymous', budget, maxTurns = 10 } = {}) {
  const want = String(name || request || '').slice(0, 2000)
  const recipe = findRecipe(`${name || ''} ${request || ''}`)
  const facts = { stored: null, existing: null, closest: closestBuiltin(want), submissions: 0, lastProblems: [] }
  const checks = []
  let report = null
  let verifyFailed = null
  const done = new Set()

  const handlers = {
    check_catalog: async ({ name: n }) => {
      done.add('check_catalog')
      const builtin = builtinNamed(n)
      if (builtin) return (facts.existing = { builtin: true, id: builtin, name: ALGORITHMS[builtin].name, url: `#/visualize/${builtin}` })
      const rec = generated ? await generated.findByName(n) : null
      if (rec) {
        const visible = !!(await generated.getVisible(rec.id, studentId))
        facts.existing = { builtin: false, id: rec.id, name: rec.spec.name, status: rec.status, visible, url: visible ? `#/visualize/${rec.id}` : null }
        return { found: true, ...facts.existing, note: visible ? 'Already generated.' : 'Another student already triggered this algorithm; it is waiting for an admin review.' }
      }
      return { found: false, canonical: canonicalName(n), closestVerified: facts.closest }
    },
    get_step_format: async ({ view }) => (done.add('get_step_format'), {
      step: 'step(lineMarker, message, why, vars, () => view): lineMarker is one of the //@markers in code.javascript; vars is a small object of plain values; pass the view as a function so it is only built when steps are recorded.',
      view: VIEW_CONTRACT[view],
      restrictedCode: `Only function declarations at the top level. Allowed: let/const, if/else, for, for...of, while, break/continue, return, arrow functions, array/object literals, template strings, new Array/Map/Set. Not allowed: import/require, this, class, async, generators, try/throw, regexes, labels, getters, typeof/in/instanceof/delete, computed object keys. Allowed globals: ${Object.entries(GLOBALS).map(([g, m]) => (m.size ? `${g}.{${[...m].join(',')}}` : g)).join('; ')}. Names starting with "__" and properties like constructor, __proto__, prototype, call, apply, bind are refused.`,
      limits: 'run() may record at most 5000 steps for the example; every call has a 2 s limit and a 64 MB heap.',
    }),
    submit_spec: async ({ spec }) => {
      if (facts.stored) return { error: 'A spec was already accepted; call report_result.' }
      if (facts.submissions >= MAX_SUBMISSIONS) return { error: `No submissions left (${MAX_SUBMISSIONS} used). Call report_result with status "failed".` }
      facts.submissions++
      const v = await verifySpec(spec, { sandbox })
      const e = T.check('builder', v.ok ? `Verification gate passed (submission ${facts.submissions})` : `Verification gate failed (submission ${facts.submissions})`, v.checks.map((c) => `${c.ok ? '✓' : '✗'} ${c.name}: ${c.detail}`).join('\n'), v.ok)
      emitTrace(e)
      checks.push(e)
      if (!v.ok) {
        facts.lastProblems = v.problems
        verifyFailed = v
        return { accepted: false, submissionsLeft: MAX_SUBMISSIONS - facts.submissions, problems: v.problems, counterexample: v.counterexample || null }
      }
      if (!generated) return { error: 'No storage for generated algorithms in this deployment.' }
      const { record, duplicate } = await generated.addVerified({ spec, verification: { checks: v.checks, measurements: v.measurements }, sample: v.sample, studentId, request })
      if (duplicate) {
        const visible = !!(await generated.getVisible(record.id, studentId))
        facts.existing = { name: record.spec.name, visible, url: visible ? `#/visualize/${record.id}` : null }
        return { accepted: false, found: true, ...facts.existing }
      }
      facts.stored = { id: record.id, name: record.spec.name, status: record.status, duplicate, url: `#/visualize/${record.id}` }
      if (record.status === 'approved') await refreshCatalog()
      return { accepted: true, ...facts.stored, checks: v.checks.map((c) => `${c.name}: ${c.detail}`) }
    },
    report_result: async ({ status, message }) => {
      const r = verifyReport({ status, message }, facts)
      const e = T.check('builder', r.ok ? 'Verifier: report matches the tool results' : 'Verifier: report rejected', r.ok ? `Status "${status}".` : r.problems.join(' '), r.ok)
      emitTrace(e)
      checks.push(e)
      if (!r.ok) return { error: `Verifier rejected the report: ${r.problems.join(' ')}` }
      report = { status, message }
      return { ok: true }
    },
  }

  const userMsg = `A student needs this algorithm.\n${delimit('student_request', want)}${name ? `\nName: ${String(name).slice(0, 120)}` : ''}`
  let loop = { trace: [], turns: 0 }
  let error = null
  try {
    if (!llm) throw new Error('no LLM configured')
    loop = await runToolLoop({
      llm,
      system: BUILDER_SYSTEM,
      messages: [{ role: 'user', content: userMsg }],
      tools: BUILDER_TOOL_DEFS,
      handlers,
      maxTurns,
      node: 'builder',
      stopTool: 'report_result',
      allow: BUILDER_TOOLS,
      purpose: 'builder',
      hint: () => ({ name: name || recipe?.name || want.slice(0, 80), recipe, done: [...done], facts: { ...facts }, composed: composeReport(facts), maxSubmissions: MAX_SUBMISSIONS }),
    })
  } catch (e) {
    error = e.message
    loop.trace.push(T.error('builder', 'LLM unavailable', e.message))
  }
  const trace = loop.trace
  for (const c of checks) {
    const i = trace.findIndex((x) => x.kind === 'tool_result' && (x.tool === 'submit_spec' || x.tool === 'report_result') && !x.checked)
    if (i >= 0) {
      trace[i].checked = true
      trace.splice(i + 1, 0, c)
    } else trace.push(c)
  }
  // the status is what the tools established, whatever the model said
  const status = facts.stored ? 'verified' : facts.existing ? 'exists' : 'failed'
  let message = report?.status === status ? report.message : null
  if (!message) {
    message = composeReport(facts, error)
    const e = T.decision('builder', 'Report composed from the tool results', report ? 'The model’s report did not match the outcome.' : error || 'The agent did not call report_result.')
    emitTrace(e)
    trace.push(e)
  }
  const toolSteps = trace.filter((x) => x.kind === 'tool_call' && BUILDER_TOOLS.includes(x.tool)).map((x) => x.tool)
  const rec = facts.stored && generated ? await generated.get(facts.stored.id) : null
  return {
    status,
    message,
    algorithm: rec ? generatedEntry(rec) : null,
    existing: facts.existing,
    closest: status === 'failed' ? { ...facts.closest, url: `#/visualize/${facts.closest.id}` } : null,
    submissions: facts.submissions,
    problems: status === 'failed' ? facts.lastProblems : [],
    verification: rec?.verification || (verifyFailed ? { checks: verifyFailed.checks } : null),
    toolSteps,
    turns: loop.turns,
    budget: budget?.snapshot?.() ?? null,
    trace,
  }
}
