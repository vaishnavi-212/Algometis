// One registry interface for every algorithm the agents and the visualizer use (v13).
//
// Built-ins: the 22 verified algorithms (shared/registry.js + shared/algorithms), unchanged; agents
// still cannot invent those. Generated: specs from the Algorithm Builder that passed the verification
// gate (server/builder/verify.js) and are visible to the asking student: approved ones for everyone,
// pending ones only for the student who triggered them. Generated code runs only in the process
// sandbox (sandbox/host.mjs), never in this process.
//
// Tutor, Quiz, Coach, Solve and the HTTP routes call these functions instead of reading
// ALGORITHMS/GENERATORS directly, so generated algorithms need no special cases elsewhere.

import { ALGORITHMS } from '../../shared/registry.js'
import { GENERATORS } from '../../shared/algorithms/index.js'
import { LEARNING } from '../../shared/learning.js'
import { runAlgorithm as runBuiltin, summarizeRun as summarizeBuiltin } from '../../shared/evidence.js'
import { jsonSafe } from '../../shared/util.js'
import { parseSource } from '../../shared/util.js'
import { validateProgram } from '../../sandbox/restricted.mjs'
import { checkSchema } from '../builder/spec.js'
import { identifyNeed } from '../builder/needs.js'

let generatedStore = null
let sandbox = null
let runTimeoutMs = 2000
const approved = new Map() // id -> public entry (kept in memory for synchronous lookups)

const badge = (status) => ({ badge: 'AI-generated', status, reviewed: status === 'approved', label: status === 'approved' ? 'AI-generated · verified · reviewed' : 'AI-generated · verified · not yet reviewed' })

/** Public description of a generated record, shaped like a built-in catalog entry. */
export function generatedEntry(rec) {
  const s = rec.spec
  return {
    id: rec.id,
    name: s.name,
    category: s.category,
    complexity: s.complexity,
    whenToUse: s.whenToUse,
    pitfalls: s.pitfalls || '',
    description: s.description,
    sample: s.example,
    inputSchema: s.inputSchema,
    view: s.view,
    aliases: s.aliases || [],
    generated: { ...badge(rec.status), verifiedAt: rec.createdAt, checks: (rec.verification?.checks || []).map((c) => ({ name: c.name, ok: c.ok, detail: c.detail })) },
  }
}

const builtinEntry = (id) => {
  const a = ALGORITHMS[id]
  return { id, name: a.name, category: a.category, complexity: a.complexity, whenToUse: a.whenToUse, pitfalls: a.pitfalls, sample: a.sample, inputKind: a.inputKind, generated: null }
}

export function configureCatalog({ generated = null, sandbox: sb = null, timeoutMs = 2000 } = {}) {
  generatedStore = generated
  sandbox = sb
  runTimeoutMs = timeoutMs
  approved.clear()
}

/** Reload the approved generated algorithms into memory (at start-up and after a review). */
export async function refreshCatalog() {
  approved.clear()
  if (!generatedStore) return 0
  for (const rec of await generatedStore.approved()) approved.set(rec.id, generatedEntry(rec))
  return approved.size
}

export const isBuiltin = (id) => Object.hasOwn(ALGORITHMS, id)
export const hasAlgorithm = (id) => isBuiltin(id) || approved.has(id)
/** Built-in ids, then approved generated ids. */
export const algorithmIds = () => [...Object.keys(ALGORITHMS), ...approved.keys()]

/** Synchronous lookup (built-ins and approved generated algorithms). */
export function getAlgorithm(id) {
  if (isBuiltin(id)) return builtinEntry(id)
  return approved.get(id) || null
}

/** Lookup that also sees the student's own pending algorithms. */
export async function getAlgorithmFor(id, studentId) {
  const sync = getAlgorithm(id)
  if (sync) return sync
  const rec = generatedStore ? await generatedStore.getVisible(id, studentId) : null
  return rec ? generatedEntry(rec) : null
}

/** Every algorithm a student may see: the 22 built-ins plus visible generated ones. */
export async function listAlgorithms(studentId) {
  const gen = generatedStore ? await generatedStore.visible(studentId) : []
  return [...Object.keys(ALGORITHMS).map(builtinEntry), ...gen.map(generatedEntry)]
}

/** Learning metadata (difficulty, prerequisites) with defaults for generated algorithms. */
export const learningFor = (id) => LEARNING[id] || (hasAlgorithm(id) ? { difficulty: 'Advanced', prerequisites: [], generated: true } : null)

/** The code panel: { javascript: { code, lines }, python? }. */
export async function codeFor(id, studentId) {
  if (isBuiltin(id)) return GENERATORS[id].code
  const rec = generatedStore ? await generatedStore.getVisible(id, studentId) : null
  if (!rec) return null
  const out = { javascript: parseSource(rec.spec.code.javascript, '//') }
  if (rec.spec.code.python) out.python = parseSource(rec.spec.code.python, '#')
  return out
}

/**
 * Run an algorithm. Built-ins run here (trusted generators); generated ones run in the sandbox.
 * @returns { ok, steps, result, errors }
 */
export async function runAlgorithm(id, input, { studentId, count = false } = {}) {
  if (isBuiltin(id)) return runBuiltin(id, input, { count })
  const rec = generatedStore ? await generatedStore.getVisible(id, studentId) : null
  if (!rec) return { ok: false, algoId: id, errors: [`Unknown algorithm ${id}`] }
  if (input === undefined || input === null) input = rec.spec.example
  const errs = checkSchema(rec.spec.inputSchema, input)
  if (errs.length) return { ok: false, algoId: id, errors: errs }
  // the stored sample answers the example instantly; anything else runs in the sandbox
  if (rec.sample && JSON.stringify(input) === JSON.stringify(rec.spec.example)) return { ok: true, algoId: id, steps: rec.sample.steps, result: rec.sample.result, generated: true }
  if (!sandbox) return { ok: false, errors: ['The sandbox for generated algorithms is not available.'] }
  const validation = validateProgram(rec.spec.source, { required: ['run', 'oracle', 'gen'], arity: { run: 2, oracle: 1, gen: 2 } })
  if (!validation.ok) return { ok: false, errors: ['Stored generator failed source validation.'] }
  const r = await sandbox.exec(rec.spec.source, [{ fn: 'run', args: [input], steps: true }], { timeoutMs: runTimeoutMs })
  const x = r.ok && r.results[0]
  if (!x?.ok) return { ok: false, algoId: id, errors: [`The generated algorithm failed on this input: ${r.ok ? x?.error : r.error}`] }
  return { ok: true, algoId: id, steps: x.steps, result: x.value, generated: true }
}

/** A short summary of a run (the shape the agents' run tools return), for built-in and generated runs. */
export function summarizeRun(run, name) {
  if (!run.generated) return summarizeBuiltin(run)
  if (!run.ok) return { algorithmId: run.algoId, ok: false, errors: run.errors }
  return jsonSafe({ algorithmId: run.algoId, name, ok: true, generated: true, animationSteps: run.steps.length, summary: run.result?.summary, answer: run.result?.answer })
}

/**
 * When a problem or a piece of code needs an algorithm outside the 22 built-ins: the generated one
 * the student can already open, or an offer to build it (Solve and Code Review add this to replies).
 */
export async function buildSuggestion(text, studentId, target = null) {
  const need = target || identifyNeed(text)
  if (!need) return null
  const rec = generatedStore ? await generatedStore.findByName(need.name) : null
  const visible = rec && (await generatedStore.getVisible(rec.id, studentId))
  if (visible) return { name: need.name, algorithm: { id: rec.id, name: rec.spec.name, url: `#/visualize/${rec.id}`, label: generatedEntry(rec).generated.label } }
  return { name: need.name, algorithm: null, canBuild: !!(generatedStore && sandbox?.available), pending: !!rec }
}
