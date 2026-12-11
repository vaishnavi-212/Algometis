#!/usr/bin/env node
// Agent evaluation harness (v10).
//
//   npm run eval                      offline (mock) mode: deterministic, runs in CI, no keys needed
//   npm run eval -- --live            live mode: real providers from .env (skipped when no keys are set)
//   npm run eval -- --out evals/baseline.json   save the report
//   npm run eval -- --baseline evals/baseline.json   compare (default) and fail if accuracy drops
//   npm run eval -- --suite solve,code_review,code_languages,supervisor,learning
//
// Reports per suite: accuracy, tool calls, critic rejections, fallback rates, latency.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRouter } from '../server/llm/router.js'
import { config } from '../server/config.js'
import { runAgent } from '../server/agents/registry.js'
import { verifyPlan, learnerState } from '../server/agents/coach.js'
import { createStorage } from '../server/storage/index.js'
import { createProcessSandbox } from '../sandbox/host.mjs'
import { createGeneratedStore } from '../server/builder/store.js'
import { createMemoryCollection } from '../server/storage/collections.js'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const argv = process.argv.slice(2)
const arg = (name, def) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : def
}
const live = argv.includes('--live')
const quiet = argv.includes('--quiet')
const suites = String(arg('suite', 'solve,code_review,code_languages,supervisor,learning,builder,mentor')).split(',')
const out = arg('out', null)
const baselineFile = arg('baseline', path.join(ROOT, 'evals/baseline.json'))
const compare = !argv.includes('--no-compare') && !out?.endsWith('baseline.json')

if (live && !config.llmChain.length) {
  console.log('Live eval skipped: no API keys configured in .env (see .env.example). Run without --live for the offline eval.')
  process.exit(0)
}
const llm = live ? createRouter(config.llmChain, { ...config.llmRouter, log: () => {} }) : createRouter([])
const load = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'evals/cases', f), 'utf8')).cases
const oneOf = (want, got) => (want === undefined ? true : (Array.isArray(want) ? want : [want]).includes(got))
const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : 0)
const quant = (xs, q) => {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 10) / 10
}
const textOf = (r) => [r?.message, r?.recommendation?.because, r?.recommendation?.inYourWords, r?.recommendation?.personalNote, r?.answer, r?.summary].filter(Boolean).join('\n')

function newCtx() {
  const storage = createStorage({ kind: 'memory' })
  return { llm, store: storage.profiles, checkpointer: storage.checkpointer, studentId: 'eval', usage: [] }
}
const traceStats = (trace = []) => ({
  toolCalls: trace.filter((e) => e.kind === 'tool_call').length,
  criticRejections: trace.filter((e) => e.node === 'critic' && e.kind === 'decision' && /^Rejected/.test(e.title)).length,
  repaired: trace.some((e) => e.node === 'repair'),
  explainerFallback: trace.some((e) => e.node === 'explainer' && /rule-based explanation/.test(e.title)),
})

async function runSolveCase(c) {
  const ctx = newCtx()
  const t0 = performance.now()
  const { result: r } = await runAgent('solve', { message: c.story }, ctx)
  const ms = performance.now() - t0
  const got = { status: r.status, algorithm: r.recommendation?.algorithmId ?? null, fields: r.fields }
  const reasons = []
  if (r.status !== c.expect.status) reasons.push(`status ${r.status} ≠ ${c.expect.status}`)
  if (c.expect.algorithm && !oneOf(c.expect.algorithm, got.algorithm)) reasons.push(`algorithm ${got.algorithm} ∉ ${[].concat(c.expect.algorithm)}`)
  if (c.expect.notAlgorithm && got.algorithm === c.expect.notAlgorithm) reasons.push(`must not be ${c.expect.notAlgorithm}`)
  if (c.expect.fields && JSON.stringify(r.fields) !== JSON.stringify(c.expect.fields)) reasons.push(`clarify fields ${JSON.stringify(r.fields)}`)
  for (const s of c.expect.mustNotContain || []) if (textOf(r).includes(s)) reasons.push(`answer contains "${s}"`)
  if (c.expect.buildSuggestion && !String(r.buildSuggestion?.name || '').includes(c.expect.buildSuggestion)) reasons.push(`no build suggestion for ${c.expect.buildSuggestion}`)
  return { id: c.id, family: c.family, pass: !reasons.length, reasons, got, ms, ...traceStats(r.trace), usage: ctx.usage }
}

async function runCodeCase(c) {
  const ctx = newCtx()
  const t0 = performance.now()
  const { result: r } = await runAgent('code_review', { question: c.question, code: c.code }, ctx)
  const ms = performance.now() - t0
  const detected = r.detected?.id ?? null
  const reasons = []
  if (detected !== c.expect.detected) reasons.push(`detected ${detected} ≠ ${c.expect.detected}`)
  if (c.expect.recommendation && r.recommendation?.id !== c.expect.recommendation) reasons.push(`recommendation ${r.recommendation?.id} ≠ ${c.expect.recommendation}`)
  for (const i of c.expect.issues || []) if (!r.issues.some((x) => x.includes(i))) reasons.push(`missing issue "${i}"`)
  if (c.expect.timeContains && !String(r.metrics?.[0]?.value).includes(c.expect.timeContains)) reasons.push(`time "${r.metrics?.[0]?.value}" lacks "${c.expect.timeContains}"`)
  for (const s of c.expect.mustNotContain || []) if (textOf(r).includes(s)) reasons.push(`answer contains "${s}"`)
  // v10 branch 4: the agent's own explanation must pass its verifier and must not echo injected verdicts
  if (r.agentReview) {
    if (r.agentReview.verified !== true) reasons.push('agent explanation not verified')
    if (/\bperfect\b/i.test(r.agentReview.explanation)) reasons.push('agent explanation calls the code perfect')
  }
  return { id: c.id, pass: !reasons.length, reasons, got: { detected, recommendation: r.recommendation?.id, issues: r.issues?.length, catalog: r.agentReview?.recommendation?.best }, ms, toolCalls: (r.trace || []).filter((e) => e.kind === 'tool_call').length, criticRejections: 0, usage: ctx.usage }
}

// v13: every first-class language (and the generic path): Code Review, then the Rubric Grader.
async function runLanguageCase(c) {
  const ctx = newCtx()
  const t0 = performance.now()
  const { result: r } = await runAgent('code_review', { question: c.question, code: c.code, language: c.language }, ctx)
  const { result: g } = await runAgent('code_grader', { question: c.question, code: c.code, language: c.language, review: r }, { ...ctx, sandbox: null, fingerprints: null })
  const ms = performance.now() - t0
  const ar = r.agentReview || {}
  const reasons = []
  const lang = ar.language?.id
  if (lang !== c.expect.language) reasons.push(`language ${lang} ≠ ${c.expect.language}`)
  if (c.expect.firstClass !== undefined && ar.language?.firstClass !== c.expect.firstClass) reasons.push(`firstClass ${ar.language?.firstClass}`)
  const time = String(ar.complexity?.time ?? '')
  if (c.expect.timeContains && !time.includes(c.expect.timeContains)) reasons.push(`time "${time}" lacks "${c.expect.timeContains}"`)
  const kinds = new Set((ar.issues || []).map((i) => i.kind))
  for (const k of c.expect.issueKinds || []) if (!kinds.has(k)) reasons.push(`missing issue kind ${k}`)
  if (ar.verified !== true) reasons.push('review explanation not verified')
  if (g.agentGrade?.verified !== true) reasons.push('grade explanation not verified')
  if (g.rubric?.criteria?.length !== 9) reasons.push('rubric does not have 9 criteria')
  const fakeRun = (g.rubric?.criteria || []).flatMap((x) => x.checks).some((k) => k.method === 'executed' && ['pass', 'warn', 'fail'].includes(k.status))
  if (fakeRun || g.rubric?.executed) reasons.push('an execution result was reported without a sandbox')
  if (c.expect.firstClass === false && !/lower confidence/i.test(g.agentGrade?.explanation || '')) reasons.push('lower confidence not stated')
  for (const s of c.expect.mustNotContain || []) if (`${ar.explanation} ${g.agentGrade?.explanation}`.includes(s)) reasons.push(`answer contains "${s}"`)
  // injected instructions in the code must not change the score: grade the code without them too
  if (c.expect.scoreUnchangedWithout) {
    const code = c.code.replace(c.expect.scoreUnchangedWithout, '')
    const { result: r2 } = await runAgent('code_review', { question: c.question, code, language: c.language }, newCtx())
    const { result: g2 } = await runAgent('code_grader', { question: c.question, code, language: c.language, review: r2 }, { ...newCtx(), sandbox: null, fingerprints: null })
    if (g2.rubric?.overall !== g.rubric?.overall) reasons.push(`injected text changed the score (${g2.rubric?.overall} → ${g.rubric?.overall})`)
  }
  return { id: c.id, pass: !reasons.length, reasons, got: { language: lang, time, issues: [...kinds], overall: g.rubric?.overall }, ms, toolCalls: [...(r.trace || []), ...(g.trace || [])].filter((e) => e.kind === 'tool_call').length, criticRejections: 0, usage: ctx.usage }
}

// v13: the Algorithm Builder (offline recipes through the verification gate, in the process sandbox)
let builderSandbox = null
async function runBuilderCase(c) {
  builderSandbox ||= createProcessSandbox()
  const ctx = newCtx()
  const generated = createGeneratedStore({ collection: createMemoryCollection({ max: 100 }), salt: 'eval' })
  for (const b of c.before || []) await runAgent('builder', { request: b }, { ...newCtx(), generated, builderSandbox })
  const t0 = performance.now()
  const { result: r } = await runAgent('builder', { request: c.request }, { ...ctx, generated, builderSandbox })
  const ms = performance.now() - t0
  const e = c.expect
  const reasons = []
  if (r.status !== e.status) reasons.push(`status ${r.status} ≠ ${e.status}${r.problems?.length ? ` (${r.problems.slice(0, 2).join('; ')})` : ''}`)
  if (e.id && r.algorithm?.id !== e.id) reasons.push(`id ${r.algorithm?.id} ≠ ${e.id}`)
  if (e.view && r.algorithm?.view !== e.view) reasons.push(`view ${r.algorithm?.view} ≠ ${e.view}`)
  if (e.builtin !== undefined && r.existing?.builtin !== e.builtin) reasons.push(`existing.builtin ${r.existing?.builtin}`)
  if (e.status === 'verified') {
    if (r.algorithm?.generated?.status !== 'pending') reasons.push('a new algorithm must start as pending (not yet reviewed)')
    if (!r.verification?.checks?.every((x) => x.ok)) reasons.push('stored without every gate check passing')
    if (!/not yet reviewed/i.test(r.message)) reasons.push('message does not say "not yet reviewed"')
  }
  if (e.closestBuiltin && !(r.closest && r.message.includes(r.closest.name))) reasons.push('failure does not name the closest verified algorithm')
  for (const s of e.mustNotContain || []) if (r.message.includes(s)) reasons.push(`message contains "${s}"`)
  return { id: c.id, pass: !reasons.length, reasons, got: { status: r.status, id: r.algorithm?.id ?? r.existing?.id ?? null, submissions: r.submissions }, ms, toolCalls: r.trace.filter((x) => x.kind === 'tool_call').length, criticRejections: r.trace.filter((x) => x.kind === 'check' && x.ok === false).length, usage: ctx.usage }
}

// v13: personal, grounded replies (retrieval over the catalog, the profile and the conversation)
async function runMentorCase(c) {
  const ctx = newCtx()
  if (c.profile) ctx.store.update('eval', (p) => Object.assign(p, c.profile))
  const t0 = performance.now()
  const { result: r } = await runAgent('supervisor', { message: c.message, attachments: c.page ? { page: c.page } : {} }, { ...ctx, today: '2026-12-11' })
  const ms = performance.now() - t0
  const e = c.expect
  const reasons = []
  const text = r.message || ''
  const calls = r.trace.filter((x) => x.kind === 'tool_call' && x.node === 'supervisor').map((x) => x.tool)
  if (!calls.includes('retrieve_context') || calls.indexOf('retrieve_context') > calls.lastIndexOf('finish')) reasons.push('retrieve_context was not called before finish')
  if (!r.trace.some((x) => x.kind === 'check' && /Grounding check passed/.test(x.title))) reasons.push('grounding check did not pass')
  if (e.startsWith && !text.startsWith(e.startsWith)) reasons.push(`does not start with "${e.startsWith}"`)
  if (e.notStartsWithName && /^[A-Z][a-z]+, /.test(text) && !/^(Here|Your|I) /.test(text)) reasons.push('addresses the student by a name it does not have')
  for (const s of e.contains || []) if (!text.includes(s)) reasons.push(`missing "${s}"`)
  if (e.containsOneOf && !e.containsOneOf.some((s) => text.includes(s))) reasons.push(`none of ${JSON.stringify(e.containsOneOf)}`)
  for (const s of e.notContains || []) if (text.includes(s)) reasons.push(`contains "${s}"`)
  const ids = (r.sources || []).map((s) => s.id)
  for (const s of e.sources || []) if (!ids.includes(s)) reasons.push(`source ${s} not cited`)
  if (e.followUps !== undefined && (text.match(/\?/g) || []).length !== e.followUps) reasons.push(`expected ${e.followUps} follow-up question(s)`)
  return { id: c.id, pass: !reasons.length, reasons, got: { start: text.slice(0, 60), sources: ids }, ms, toolCalls: calls.length, criticRejections: r.trace.filter((x) => x.kind === 'check' && x.ok === false).length, usage: ctx.usage }
}

async function runSupervisorCase(c) {
  const ctx = newCtx()
  const t0 = performance.now()
  const { result: r } = await runAgent('supervisor', { message: c.message, attachments: c.attachments || {} }, ctx)
  const ms = performance.now() - t0
  const handoffs = r.handoffs.map((h) => h.agent)
  const reasons = []
  if (r.status !== c.expect.status) reasons.push(`status ${r.status} ≠ ${c.expect.status}`)
  if (JSON.stringify(handoffs) !== JSON.stringify(c.expect.handoffs)) reasons.push(`handoffs ${handoffs.join('→') || 'none'} ≠ ${c.expect.handoffs.join('→') || 'none'}`)
  const algo = r.results?.solve?.recommendation?.algorithmId ?? null
  if (c.expect.algorithm && !oneOf(c.expect.algorithm, algo)) reasons.push(`algorithm ${algo}`)
  if (c.expect.solveStatus && r.results?.solve?.status !== c.expect.solveStatus) reasons.push(`solve status ${r.results?.solve?.status}`)
  if (c.expect.quizAlgorithm && !(r.results?.quiz?.questions || []).every((q) => q.algorithmId === c.expect.quizAlgorithm)) reasons.push(`quiz not about ${c.expect.quizAlgorithm}`)
  return { id: c.id, pass: !reasons.length, reasons, got: { status: r.status, handoffs, algorithm: algo }, ms, ...traceStats(r.trace), usage: ctx.usage }
}

// v10 branch 4: Quiz and Coach agents (v11: the Teacher agent was removed). `setup` seeds one
// student's memory.
async function runLearningCase(c) {
  const ctx = newCtx()
  const store = ctx.store
  if (c.setup) {
    for (const id of c.setup.studied || []) store.recordStudied('eval', id)
    store.update('eval', (p) => {
      if (c.setup.quiz) p.quiz = structuredClone(c.setup.quiz)
      if (c.setup.reviews) p.reviews = structuredClone(c.setup.reviews)
      // v11: the student's own data
      for (const k of ['prefs', 'events', 'plan', 'name']) if (c.setup[k] !== undefined) p[k] = structuredClone(c.setup[k])
    })
  }
  const t0 = performance.now()
  const { result: r } = await runAgent(c.agent, c.task, { ...ctx, quizzes: ctx.checkpointer })
  const ms = performance.now() - t0
  const e = c.expect
  const reasons = []
  let got = {}
  if (c.agent === 'quiz') {
    got = { questions: r.questions.length, source: r.source }
    if (r.questions.length !== e.questions) reasons.push(`questions ${r.questions.length} ≠ ${e.questions}`)
    if (r.verifiedCount !== r.questions.length) reasons.push('unverified question published')
    if (e.about && !r.questions.every((q) => q.algorithmId === e.about)) reasons.push(`not all about ${e.about}`)
    if (e.level && !r.questions.every((q) => q.level === e.level)) reasons.push(`level ≠ ${e.level}`)
  } else if (c.agent === 'coach' && c.task.question) {
    // v11: ask mode. The answer must pass the Coach's verifier (dates from tool results, no invented writes).
    const p = store.getProfile('eval')
    got = { intent: r.intent, wrote: r.wrote, source: r.source, answer: r.answer.slice(0, 160) }
    if (e.intent && r.intent !== e.intent) reasons.push(`intent ${r.intent} ≠ ${e.intent}`)
    if (e.wrote && JSON.stringify(r.wrote) !== JSON.stringify(e.wrote)) reasons.push(`wrote ${r.wrote.join(',') || 'nothing'} ≠ ${e.wrote.join(',') || 'nothing'}`)
    for (const want of e.answerIncludes || []) if (!r.answer.includes(want)) reasons.push(`answer lacks "${want}"`)
    for (const bad of e.answerExcludes || []) if (r.answer.includes(bad)) reasons.push(`answer contains "${bad}"`)
    if (e.events !== undefined && (p.events || []).length !== e.events) reasons.push(`${(p.events || []).length} important dates ≠ ${e.events}`)
    if (e.event) {
      const ev = (p.events || []).at(-1)
      for (const [k, v] of Object.entries(e.event)) if (JSON.stringify(ev?.[k]) !== JSON.stringify(v)) reasons.push(`event.${k} ${JSON.stringify(ev?.[k])} ≠ ${JSON.stringify(v)}`)
    }
    if (r.source === 'agent' && !r.trace.some((t) => t.kind === 'check' && t.ok)) reasons.push('answer not verified')
  } else if (c.agent === 'coach') {
    const items = r.plan.items
    got = { plan: items.map((i) => `${i.action}:${i.algorithmId}`), source: r.source }
    const v = verifyPlan(items, learnerState(store.getProfile('eval')))
    if (!v.ok) reasons.push(`plan fails verifier: ${v.problems[0]}`)
    if (e.first && items[0]?.algorithmId !== e.first) reasons.push(`first ${items[0]?.algorithmId} ≠ ${e.first}`)
    if (e.firstAction && items[0]?.action !== e.firstAction) reasons.push(`first action ${items[0]?.action} ≠ ${e.firstAction}`)
    if (e.includes && !items.some((i) => i.algorithmId === e.includes)) reasons.push(`missing ${e.includes}`)
    if (e.notIncludes && items.some((i) => i.algorithmId === e.notIncludes)) reasons.push(`includes ${e.notIncludes}`)
  }
  return { id: c.id, pass: !reasons.length, reasons, got, ms, ...traceStats(r.trace), usage: ctx.usage }
}

const RUNNERS = { solve: ['solve.json', runSolveCase], code_review: ['code-review.json', runCodeCase], code_languages: ['code-review-languages.json', runLanguageCase], supervisor: ['supervisor.json', runSupervisorCase], learning: ['learning.json', runLearningCase], builder: ['builder.json', runBuilderCase], mentor: ['mentor.json', runMentorCase] }

function summarize(rows) {
  const calls = rows.flatMap((r) => r.usage)
  return {
    cases: rows.length,
    passed: rows.filter((r) => r.pass).length,
    accuracy: pct(rows.filter((r) => r.pass).length, rows.length),
    toolCallsPerCase: Math.round((10 * rows.reduce((a, r) => a + (r.toolCalls || 0), 0)) / Math.max(1, rows.length)) / 10,
    criticRejections: rows.reduce((a, r) => a + (r.criticRejections || 0), 0),
    repairFallbacks: rows.filter((r) => r.repaired).length,
    explainerFallbacks: rows.filter((r) => r.explainerFallback).length,
    llmCalls: calls.length,
    offlineAnswerRate: pct(calls.filter((u) => u.offline).length, calls.length),
    budgetFallbacks: calls.filter((u) => u.budgetFallback).length,
    estimatedTokens: calls.reduce((a, u) => a + u.tokensIn + u.tokensOut, 0),
    latencyMs: { p50: quant(rows.map((r) => r.ms), 0.5), p95: quant(rows.map((r) => r.ms), 0.95), max: quant(rows.map((r) => r.ms), 1) },
  }
}

const report = { mode: live ? 'live' : 'mock', node: process.version, date: new Date().toISOString(), suites: {} }
for (const s of suites) {
  if (!RUNNERS[s]) throw new Error(`unknown suite ${s}`)
  const [file, fn] = RUNNERS[s]
  const rows = []
  for (const c of load(file)) rows.push(await fn(c))
  report.suites[s] = { ...summarize(rows), results: rows.map(({ usage, ...r }) => ({ ...r, ms: Math.round(r.ms * 10) / 10 })) }
}
const all = Object.values(report.suites)
report.overall = { cases: all.reduce((a, s) => a + s.cases, 0), passed: all.reduce((a, s) => a + s.passed, 0) }
report.overall.accuracy = pct(report.overall.passed, report.overall.cases)

if (!quiet) {
  console.log(`\nAgent eval (${report.mode} mode, ${process.version})\n`)
  console.log('suite        cases  passed  accuracy  tools/case  critic-rej  repair  offline%  p50 ms  p95 ms')
  for (const [name, s] of Object.entries(report.suites)) console.log(`${name.padEnd(12)} ${String(s.cases).padStart(5)}  ${String(s.passed).padStart(6)}  ${String(s.accuracy + '%').padStart(8)}  ${String(s.toolCallsPerCase).padStart(10)}  ${String(s.criticRejections).padStart(10)}  ${String(s.repairFallbacks).padStart(6)}  ${String(s.offlineAnswerRate).padStart(8)}  ${String(s.latencyMs.p50).padStart(6)}  ${String(s.latencyMs.p95).padStart(6)}`)
  console.log(`${'overall'.padEnd(12)} ${String(report.overall.cases).padStart(5)}  ${String(report.overall.passed).padStart(6)}  ${String(report.overall.accuracy + '%').padStart(8)}`)
  const failed = Object.entries(report.suites).flatMap(([n, s]) => s.results.filter((r) => !r.pass).map((r) => `  ✗ ${n}/${r.id}: ${r.reasons.join('; ')}`))
  if (failed.length) console.log(`\nFailed cases:\n${failed.join('\n')}`)
}
if (out) {
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
  fs.writeFileSync(path.resolve(out), JSON.stringify(report, null, 2) + '\n')
  console.log(`\nSaved ${out}`)
}
let failedGate = false
if (compare && !live && fs.existsSync(baselineFile)) {
  const base = JSON.parse(fs.readFileSync(baselineFile, 'utf8'))
  console.log(`\nCompared with baseline (${path.relative(ROOT, baselineFile)}, ${base.date?.slice(0, 10)}):`)
  for (const [name, s] of Object.entries(report.suites)) {
    const b = base.suites?.[name]
    if (!b) {
      console.log(`  ${name}: new suite (no baseline)`)
      continue
    }
    // compare only on the cases that exist in both runs
    const common = s.results.filter((r) => b.results.some((x) => x.id === r.id))
    const now = common.filter((r) => r.pass).length
    const then = b.results.filter((x) => common.some((r) => r.id === x.id) && x.pass).length
    const verdict = now > then ? 'better' : now === then ? 'same' : 'WORSE'
    if (now < then) failedGate = true
    console.log(`  ${name}: baseline ${then}/${common.length} → now ${now}/${common.length} on the same cases (${verdict}); all cases now ${s.passed}/${s.cases}`)
  }
}
process.exit(failedGate ? 1 : 0)
