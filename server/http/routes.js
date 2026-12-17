// API route table. Keys are literal "METHOD /path" strings (":id" marks a path parameter).
// Every v8 endpoint is kept with the same behaviour, error messages and response shapes.

import crypto from 'node:crypto'
import { ALGORITHMS, CATEGORIES, publicCatalog } from '../../shared/registry.js'
import { FAMILIES, scoreFamily } from '../../shared/scoring.js'
import { INPUT_KINDS, deriveFacts } from '../../shared/schemas.js'
import { buildEvidence, validateFor } from '../../shared/evidence.js'
import { jsonSafe } from '../../shared/util.js'
import { runTutor } from '../agent/tutor.js'
import { runSolve, runAgent, listAgents } from '../agents/registry.js'
import { withEvents } from '../agent/events.js'
import { summarizeUsage, Budget, meteredLLM } from '../agents/budget.js'
import { AGENTS } from '../agents/registry.js'
import { PROVIDERS } from '../config.js'
import { HttpError } from './errors.js'
import { RawJson } from './body.js'
import { isLoopback, BASE_HEADERS } from './security.js'
import * as V from './validate.js'
import { createIdSigner, createStudentResolver } from '../security/ids.js'
import { isValidId } from '../memory/store.js'
import { createAdminGuard } from '../security/admin.js'
import { answerQuiz } from '../agents/quiz.js'
import { createCheckpointer, createMemoryCollection } from '../storage/collections.js'
import { dueReviews } from '../agents/spaced.js'
import { calendarView, progressSummary, normalizePrefs, normalizeEvent, toIcs, addDays } from '../../shared/calendar.js'
import { addEvent, removeEvent, markReviewDone } from '../agents/coach.js'
import { createSandbox } from '../review/sandbox.js'
import { clientKey } from './rateLimit.js'
import { createProcessSandbox } from '../../sandbox/host.mjs'
import { createGeneratedStore } from '../builder/store.js'
import { configureCatalog, refreshCatalog, listAlgorithms, getAlgorithmFor, codeFor, runAlgorithm as runCatalogAlgorithm, isBuiltin, hasAlgorithm, buildSuggestion } from '../algorithms/catalog.js'
import { findRecipe } from '../builder/recipes.js'
import { createMock } from '../llm/mock.js'
import { identifyNeed } from '../builder/needs.js'
import { createEmbedder } from '../rag/embeddings.js'
import { createRetriever } from '../rag/retriever.js'

/** Serialises work per key (one conversation thread at a time). */
export function createKeyedLock() {
  const tails = new Map()
  return {
    async run(key, fn) {
      const prev = tails.get(key) || Promise.resolve()
      let release
      const mine = new Promise((r) => (release = r))
      const tail = prev.then(() => mine)
      tails.set(key, tail)
      await prev
      try {
        return await fn()
      } finally {
        release()
        if (tails.get(key) === tail) tails.delete(key)
      }
    },
    size: () => tails.size,
  }
}

/** Give the LLM client a request deadline: every chat() call carries it to the router. */
export function withDeadline(llm, deadline) {
  return new Proxy(llm, { get: (t, k) => (k === 'chat' ? (args) => t.chat({ ...args, deadline }) : t[k]) })
}

/** True only if the socket is local AND no forwarded address is non-local. */
export function isLocalRequest(req) {
  if (!isLoopback(req.socket?.remoteAddress)) return false
  const xff = req.headers['x-forwarded-for']
  if (xff !== undefined) {
    const parts = String(xff).split(',').map((s) => s.trim()).filter(Boolean)
    if (!parts.length || parts.some((p) => !isLoopback(p))) return false
  }
  if (req.headers['forwarded'] !== undefined) return false
  return true
}

const SIGNED = /^([A-Za-z0-9_-]{1,47})-[0-9a-f]{16}$/
/** The profile key a raw id refers to (the base of a signed id). The signature is checked later. */
const baseOf = (id) => (typeof id === 'string' ? SIGNED.exec(id)?.[1] || id : null)

/**
 * v11: with the hosted database, profiles are loaded per student. Before a handler runs, load the
 * profile(s) the request names (path id on /api/profile and /api/coach routes, body.studentId).
 */
export function withProfiles(table, store) {
  if (!store.ensure) return table
  const out = {}
  for (const [key, handler] of Object.entries(table)) {
    const usesPath = /\/api\/(profile|coach)\//.test(key) && key.includes(':id')
    out[key] = async (ctx) => {
      const ids = new Set()
      if (usesPath) ids.add(baseOf(ctx.params?.id))
      if (ctx.body && typeof ctx.body === 'object') ids.add(baseOf(ctx.body.studentId))
      for (const id of ids) if (id && isValidId(id)) await store.ensure(id)
      return handler(ctx)
    }
  }
  return out
}

export function buildRoutes(args) {
  return withProfiles(buildRouteTable(args), args.store)
}

function buildRouteTable({ llm, store, storage, solveGraph, checkpointer, cfg, metrics, readiness, idSecret, limiter = null }) {
  const threads = createKeyedLock()
  // v10: signed student ids (transparent upgrade) and the admin guard
  const signer = createIdSigner(cfg.idSecret || idSecret || crypto.randomBytes(32).toString('hex'))
  const resolveStudent = createStudentResolver({ signer, store })
  const admin = createAdminGuard({ token: cfg.adminToken, isLocalRequest })
  const pricing = { prices: cfg.llmPrices || {}, paid: new Set(Object.entries(PROVIDERS).filter(([, p]) => p.paid).map(([k]) => k)) }
  const runBudget = () => new Budget({ maxTokens: cfg.runTokenBudget ?? Infinity, timeMs: cfg.agentDeadlineMs })
  /** An LLM metered for one agent inside one run (usage + per-agent and per-run budgets). */
  const metered = (agentId, usage, parent) => meteredLLM(withDeadline(llm, deadline()), { agent: agentId, budget: new Budget(AGENTS[agentId]?.budgets || {}, { parent }), usage })
  /** Provider-chain details (key hints, raw errors) are admin-only when ADMIN_TOKEN is set. */
  const llmStatus = (req) => {
    const st = llm.status ? llm.status() : null
    if (!st || !admin.configured || admin.isAdmin(req)) return st
    return { ...st, chain: st.chain.map((c) => ({ ...c, key: null, lastError: null })) }
  }
  const traces = storage?.traces
  // v13: the optional self-hosted sandbox (null = static grading only) and the fingerprint store
  let sandbox = null
  let sandboxError = null
  try {
    sandbox = createSandbox({ ...(cfg.sandbox || {}) })
  } catch (e) {
    sandboxError = e.message
  }
  const fingerprints = storage?.collection ? storage.collection('fingerprints', { max: 5000 }) : null
  const executionGate = (req) => {
    if (!sandbox) return { allowed: true }
    const r = limiter ? limiter.take('execute', clientKey(req, cfg.trustProxy)) : { ok: true }
    return r.ok ? { allowed: true } : { allowed: false, reason: `Execution rate limit reached (sandbox runs are limited per client); try again in ${r.retryAfterSec} s. Static checks are shown.` }
  }
  // v13: the generated-algorithm catalog and the process sandbox that runs generated code
  const builderCfg = { enabled: true, timeoutMs: 2000, heapMb: 64, ...(cfg.builder || {}) }
  const generated = storage?.collection ? createGeneratedStore({ collection: storage.collection('generated_algorithms', { max: 500 }), salt: cfg.idSecret || idSecret || '' }) : null
  const builderSandbox = builderCfg.enabled ? createProcessSandbox({ heapMb: builderCfg.heapMb }) : null
  const builderReady = !!(generated && builderSandbox?.available)
  const builderOff = !builderCfg.enabled ? 'The Algorithm Builder is turned off on this server (ALGORITHM_BUILDER=off).' : !builderSandbox?.available ? 'The Algorithm Builder needs Node’s permission model (Node 20 or newer) to isolate generated code; it is off on this server.' : !generated ? 'No storage for generated algorithms.' : null
  configureCatalog({ generated, sandbox: builderSandbox, timeoutMs: builderCfg.timeoutMs })
  const catalogLoaded = refreshCatalog().catch(() => 0)
  // v13: the Mentor/Coach retriever (BM25; blended with embeddings when EMBEDDINGS_PROVIDER is set)
  const embedder = createEmbedder({ ...(cfg.embeddings || {}), cache: storage?.collection ? storage.collection('embeddings', { max: 5000 }) : null })
  const retriever = createRetriever({ embedder })
  /** Persist a run record (best-effort: a storage error never fails the request). No copy is made:
   *  the record is encoded (Infinity-safe, server/storage/codec.js) when the batch is written. */
  const saveRun = (runId, record) => traces?.put(runId, { runId, ...record }).catch(() => {})
  const catalogBody = () => ({
    categories: CATEGORIES,
    algorithms: publicCatalog(),
    families: Object.fromEntries(Object.entries(FAMILIES).map(([k, f]) => [k, { label: f.label, candidates: f.candidates, fields: f.fields }])),
    inputKinds: Object.fromEntries(Object.entries(INPUT_KINDS).map(([k, v]) => [k, { label: v.label, limits: v.limits }])),
  })
  const deadline = () => Date.now() + cfg.agentDeadlineMs
  const catalogJson = new RawJson(JSON.stringify(catalogBody())) // the catalog never changes at run time: serialise once

  /** One Supervisor run with metering and a persisted run trace; `send` (optional) streams events. */
  async function runSupervised(v, threadId, send) {
    const runId = crypto.randomUUID()
    const t0 = Date.now()
    const events = []
    const usage = []
    const emit = (ev) => {
      events.push(ev)
      send?.(ev)
    }
    emit({ type: 'start', runId, threadId, at: t0 })
    const ctx = { llm: withDeadline(llm, deadline()), store, solveGraph, checkpointer, studentId: v.studentId, usage, runBudget: runBudget(), today: v.today, retriever } // v.studentId is already resolved
    const { result, budget } = await withEvents(emit, () => runAgent('supervisor', { message: v.message, threadId, attachments: v.attachments }, ctx))
    const usageSummary = summarizeUsage(usage, pricing)
    const response = jsonSafe({ ...result, runId, usage: usageSummary, budget, runBudget: ctx.runBudget.snapshot() })
    emit({ type: 'done', runId, response, at: Date.now() })
    saveRun(runId, { kind: 'supervisor', threadId, startedAt: t0, ms: Date.now() - t0, status: result.status, handoffs: result.handoffs, usage, usageSummary, events: events.filter((e) => e.type !== 'done') })
    return { runId, response }
  }

  // quiz answer keys (durable when storage is; memory otherwise)
  const docs = checkpointer || createCheckpointer(createMemoryCollection({ max: 2000 }))
  /** Run one registry agent with metering, a run budget and a persisted run trace. */
  async function agentRun(agentId, task, studentId, summary = () => ({})) {
    const t0 = Date.now()
    const usage = []
    const runId = crypto.randomUUID()
    const { result } = await runAgent(agentId, task, { llm: withDeadline(llm, deadline()), baseLlm: llm, store, studentId, usage, runBudget: runBudget(), checkpointer, quizzes: docs })
    const usageSummary = summarizeUsage(usage, pricing)
    saveRun(runId, { kind: agentId, startedAt: t0, ms: Date.now() - t0, status: result.status, ...summary(result), trace: result.trace, usage, usageSummary })
    return { ...result, runId, usage: usageSummary }
  }

  return {
    'GET /api/health': async ({ req }) => ({ ok: true, provider: llm.provider, label: llm.label, model: llm.model, offlineDemo: !!llm.isMock, llm: llmStatus(req), retrieval: retriever.method }),

    'GET /api/health/ready': async () => {
      const r = readiness()
      return r.ready ? { ready: true, store: r.store } : [503, { ready: false, reason: r.reason, store: r.store }]
    },

    'GET /api/metrics': async ({ req }) => {
      if (admin.configured) admin.require(req, 'metrics')
      else if (!isLocalRequest(req)) throw new HttpError(403, 'metrics are only available to local clients')
      return { ...metrics.snapshot(), store: store.status ? store.status() : null, llm: llm.status ? llm.status().stats : null }
    },

    'GET /api/catalog': async () => catalogJson,

    'POST /api/agent/solve': async ({ body, res }) => {
      const v = V.validateSolve(body)
      const { message } = v
      const studentId = resolveStudent(v.studentId, res)
      const threadId = v.threadId || crypto.randomUUID() // server-generated, unguessable
      return threads.run(threadId, async () => {
        const t0 = Date.now()
        const usage = []
        const llmD = metered('solve', usage, runBudget()) // v10: usage + budgets per run
        let r
        try {
          // v10: the same Solve agent the Supervisor uses (server/agents/registry.js → runSolve)
          r = await runSolve({ message, threadId, studentId }, { llm: llmD, store, solveGraph })
        } catch (e) {
          if (e && e.status === 400) throw new HttpError(400, e.message)
          return [502, { error: `Agent failed: ${e.message}`, hint: llm.isMock ? undefined : 'Check the API keys in .env (run: npm run check-llm)' }]
        }
        const runId = crypto.randomUUID()
        const usageSummary = summarizeUsage(usage, pricing)
        saveRun(runId, { kind: 'solve', threadId, startedAt: t0, ms: Date.now() - t0, status: r.status, algorithmId: r.recommendation?.algorithmId ?? null, path: r.path, trace: r.trace, usage, usageSummary })
        if (r.status === 'clarify') return { status: 'clarify', threadId, questions: r.questions, message: r.message, trace: r.trace, path: r.path, runId, usage: usageSummary }
        return { ...r, runId, usage: usageSummary }
      })
    },

    // Deterministic re-scoring for the "What I understood" editor and what-if toggles. No AI.
    'POST /api/rescore': async ({ body }) => {
      const { problemType: family, constraints, input, whatIf } = V.validateRescore(body)
      const kind = ALGORITHMS[FAMILIES[family].candidates[0]].inputKind
      const facts = input && !whatIf ? deriveFacts(kind, input) : input ? Object.fromEntries(Object.entries(deriveFacts(kind, input)).filter(([k]) => ['size', 'edges', 'capacity', 'm', 'n', 'coins'].includes(k))) : {}
      const scoring = scoreFamily(family, constraints, facts)
      let evidence = null
      if (input && scoring.best) {
        const runnable = validateFor(scoring.best, input).valid
        evidence = runnable ? buildEvidence(scoring, input, scoring.best) : null
      }
      return jsonSafe({ scoring, evidence, chosen: scoring.best, evidenceNote: evidence ? null : 'The new best algorithm cannot run on the current data (e.g. it needs different data); edit the data to see measurements.' })
    },

    'POST /api/agent/analyze-code': async ({ req, body, res }) => {
      const { question, code, studentId: rawId, language } = V.validateAnalyzeCode(body)
      const studentId = resolveStudent(rawId, res)
      try {
        // v10: the Code Review agent (tool loop + verifier). Its response is analyzeCSubmission's report
        // (same fields) plus agentReview, trace, runId and usage.
        const t0 = Date.now()
        const usage = []
        const runId = crypto.randomUUID()
        const rb = runBudget()
        const { result } = await runAgent('code_review', { question, code, language }, { llm: withDeadline(llm, deadline()), baseLlm: llm, store, studentId, usage, runBudget: rb })
        // v13: the Rubric Grader scores the same submission (fields added; the v8/v10 fields are unchanged)
        const gate = executionGate(req)
        const { result: grade } = await runAgent('code_grader', { question, code, language, review: result }, { llm: withDeadline(llm, deadline()), baseLlm: llm, usage, runBudget: rb, studentId, sandbox, fingerprints, salt: cfg.idSecret || idSecret || '', executionAllowed: gate.allowed, executionDeniedReason: gate.reason })
        const usageSummary = summarizeUsage(usage, pricing)
        const trace = [...result.trace, ...grade.trace]
        saveRun(runId, { kind: 'code_review', startedAt: t0, ms: Date.now() - t0, status: result.status, language: result.agentReview?.language?.id ?? null, detected: result.agentReview?.detected?.id ?? null, recommended: result.agentReview?.recommendation?.best ?? null, overall: grade.rubric?.overall ?? null, executed: !!grade.execution?.ran, toolSteps: [...(result.agentReview?.toolSteps || []), ...(grade.agentGrade?.toolSteps || [])], trace, usage, usageSummary })
        // v13: code that needs an algorithm outside the catalog gets the generated one or an offer to build it
        const detectedKnown = !!result.agentReview?.detected?.id && isBuiltin(result.agentReview.detected.id)
        const buildHint = detectedKnown ? null : await buildSuggestion(`${question}\n${code.slice(0, 4000)}`, studentId).catch(() => null)
        return { ...result, rubric: grade.rubric, execution: grade.execution, similarity: grade.similarity, agentGrade: grade.agentGrade, sandbox: { configured: !!sandbox, provider: sandbox?.provider || null, error: sandboxError }, ...(buildHint ? { buildSuggestion: buildHint } : {}), trace, runId, usage: usageSummary }
      } catch (e) {
        // analyzeCSubmission throws plain Errors only for invalid submissions (v8 behaviour: 400 + message)
        if (e instanceof Error && /required|too large/i.test(e.message)) return [400, { error: e.message }]
        throw e
      }
    },

    'POST /api/agent/tutor': async ({ body, res }) => {
      const b = V.validateTutor(body)
      const t0 = Date.now()
      const usage = []
      const r = await runTutor({ llm: metered('tutor', usage, runBudget()), store, studentId: resolveStudent(b.studentId, res), algoId: b.algoId, input: b.input, stepIndex: b.stepIndex, question: b.question, history: b.history })
      if (r.error) return [400, r]
      // v10: tutor runs are metered and persisted like the other agents (fields added, none removed)
      const runId = crypto.randomUUID()
      const usageSummary = summarizeUsage(usage, pricing)
      saveRun(runId, { kind: 'tutor', startedAt: t0, ms: Date.now() - t0, status: 'answer', algorithmId: b.algoId, trace: r.trace, usage, usageSummary })
      return { ...r, runId, usage: usageSummary }
    },

    // v10: persisted run traces (events, handoffs, usage, cost). Admin only.
    'GET /api/runs': async ({ req, url }) => {
      admin.require(req, 'run traces')
      const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 50))
      const runs = traces ? await traces.list(limit) : []
      return { runs: runs.map((r) => ({ runId: r.runId, kind: r.kind, status: r.status, startedAt: r.startedAt, ms: r.ms, handoffs: (r.handoffs || []).map((h) => h.agent), usage: r.usageSummary?.total ?? null })) }
    },
    'GET /api/runs/:id': async ({ req, params }) => {
      admin.require(req, 'run traces')
      if (!/^[A-Za-z0-9-]{1,80}$/.test(params.id)) throw new HttpError(400, 'invalid run id')
      const run = traces ? await traces.get(params.id) : null
      if (!run) throw new HttpError(404, 'run not found')
      return jsonSafe(run)
    },

    // ---------- v10 branch 4: Coach and Quiz agents ----------
    'POST /api/agent/coach': async ({ body, res }) => {
      const v = V.validateCoach(body)
      const studentId = resolveStudent(v.studentId, res)
      // v11: { question } asks the Coach about the student's own calendar; otherwise it builds the plan
      if (v.question) return agentRun('coach', { question: v.question, today: v.today }, studentId, (r) => ({ intent: r.intent, wrote: r.wrote, source: r.source }))
      return agentRun('coach', { goal: v.goal, today: v.today }, studentId, (r) => ({ items: r.plan?.items?.length, revision: r.plan?.revision }))
    },
    'GET /api/coach/plan/:id': async ({ params, res }) => {
      const id = resolveStudent(V.validateProfileId(params.id), res)
      const p = store.getProfile(id)
      return { plan: p.plan || null, reviews: p.reviews || {}, due: dueReviews(p) }
    },
    'POST /api/agent/quiz': async ({ body, res }) => {
      const v = V.validateQuiz(body)
      if (v.algorithmId && !hasAlgorithm(v.algorithmId)) throw new HttpError(400, 'unknown algorithmId')
      const studentId = resolveStudent(v.studentId, res)
      return agentRun('quiz', { algorithmId: v.algorithmId, count: v.count }, studentId, (r) => ({ questions: r.questions?.length, source: r.source }))
    },
    'POST /api/quiz/answer': async ({ body, res }) => {
      const v = V.validateQuizAnswer(body)
      const studentId = resolveStudent(v.studentId, res)
      return answerQuiz(v, { store, studentId, quizzes: docs })
    },

    // v10: the agent registry (roles, tools, budgets, memory, verifier, offline path) for the UI and docs
    'GET /api/agents': async () => ({ agents: listAgents() }),

    // ---------- v13: the Algorithm Builder and the generated catalog ----------
    'POST /api/agent/build-algorithm': async ({ body, res }) => {
      const v = V.validateBuild(body)
      const studentId = resolveStudent(v.studentId, res)
      if (!builderReady) return [503, { error: builderOff, status: 'unavailable' }]
      await catalogLoaded
      const t0 = Date.now()
      const usage = []
      const runId = crypto.randomUUID()
      // Prefer a reproducible recipe when available, even with provider keys configured.
      const writer = findRecipe(v.name || v.request) ? createMock() : llm
      const { result } = await runAgent('builder', { request: v.request, name: v.name }, { llm: withDeadline(writer, deadline()), baseLlm: writer, studentId, usage, runBudget: runBudget(), generated, builderSandbox })
      const usageSummary = summarizeUsage(usage, pricing)
      saveRun(runId, { kind: 'builder', startedAt: t0, ms: Date.now() - t0, status: result.status, algorithmId: result.algorithm?.id ?? result.existing?.id ?? null, submissions: result.submissions, toolSteps: result.toolSteps, trace: result.trace, usage, usageSummary })
      return jsonSafe({ ...result, runId, usage: usageSummary })
    },
    /** Every algorithm this student may see: the 22 built-ins plus approved (and their own pending) generated ones. */
    'GET /api/algorithms': async ({ url, res }) => {
      await catalogLoaded
      const raw = url.searchParams.get('studentId')
      const studentId = raw ? resolveStudent(V.validateProfileId(raw), res) : 'anonymous'
      const all = await listAlgorithms(studentId)
      return { builder: { available: builderReady, reason: builderOff }, algorithms: all.filter((a) => a.generated) }
    },
    /** One generated algorithm with its code panel and the verified sample run (steps for the visualizer). */
    'GET /api/algorithms/:id': async ({ params, url, res }) => {
      await catalogLoaded
      const id = V.validateAlgorithmId(params.id)
      if (isBuiltin(id)) return [400, { error: 'Built-in algorithms are served by /api/catalog and run in the browser.' }]
      const raw = url.searchParams.get('studentId')
      const studentId = raw ? resolveStudent(V.validateProfileId(raw), res) : 'anonymous'
      const entry = await getAlgorithmFor(id, studentId)
      if (!entry) throw new HttpError(404, 'algorithm not found')
      const code = await codeFor(id, studentId)
      const run = await runCatalogAlgorithm(id, entry.sample, { studentId })
      return jsonSafe({ algorithm: entry, code, run })
    },
    /** Run a generated algorithm on the student's own input (in the process sandbox; 'execute' rate class). */
    'POST /api/algorithms/:id/run': async ({ params, body, res }) => {
      await catalogLoaded
      const id = V.validateAlgorithmId(params.id)
      const v = V.validateAlgorithmRun(body)
      const studentId = resolveStudent(v.studentId, res)
      if (isBuiltin(id)) return [400, { error: 'Built-in algorithms run in the browser.' }]
      const entry = await getAlgorithmFor(id, studentId)
      if (!entry) throw new HttpError(404, 'algorithm not found')
      const run = await runCatalogAlgorithm(id, v.input, { studentId })
      if (!run.ok) return [400, { error: run.errors.join(' '), errors: run.errors }]
      return jsonSafe({ algorithm: entry, run })
    },
    /** Does this text need an algorithm outside the catalog? (the UI offers the Builder) */
    'POST /api/algorithms/need': async ({ body }) => {
      V.requireObject(body)
      const text = typeof body.text === 'string' ? body.text.slice(0, 4000) : ''
      return { need: identifyNeed(text), builder: { available: builderReady, reason: builderOff } }
    },
    // admin review (human in the loop): pending algorithms become visible to everyone only once approved
    'GET /api/admin/generated': async ({ req }) => {
      if (!admin.configured) throw new HttpError(403, 'Set ADMIN_TOKEN to enable algorithm review.')
      admin.require(req, 'the generated-algorithm review')
      const all = generated ? await generated.all() : []
      return jsonSafe({ algorithms: all.map((r) => ({ id: r.id, name: r.spec.name, category: r.spec.category, status: r.status, createdAt: r.createdAt, reviewedAt: r.reviewedAt || null, reviewNote: r.reviewNote || '', request: r.request, complexity: r.spec.complexity, view: r.spec.view, description: r.spec.description, checks: (r.verification?.checks || []).map((c) => ({ name: c.name, ok: c.ok, detail: c.detail })), source: r.spec.source })) })
    },
    'POST /api/admin/generated/:id/approve': async ({ req, params, body }) => {
      if (!admin.configured) throw new HttpError(403, 'Set ADMIN_TOKEN to enable algorithm review.')
      admin.require(req, 'the generated-algorithm review')
      const id = V.validateAlgorithmId(params.id)
      const { note } = V.validateReview(body)
      const rec = generated ? await generated.setStatus(id, 'approved', note) : null
      if (!rec) throw new HttpError(404, 'algorithm not found')
      await refreshCatalog()
      return { id, status: rec.status }
    },
    'POST /api/admin/generated/:id/reject': async ({ req, params, body }) => {
      if (!admin.configured) throw new HttpError(403, 'Set ADMIN_TOKEN to enable algorithm review.')
      admin.require(req, 'the generated-algorithm review')
      const id = V.validateAlgorithmId(params.id)
      const { note } = V.validateReview(body)
      const rec = generated ? await generated.setStatus(id, 'rejected', note) : null
      if (!rec) throw new HttpError(404, 'algorithm not found')
      await refreshCatalog()
      return { id, status: rec.status }
    },

    // v10: the Supervisor agent as one JSON response (same run as the stream below)
    'POST /api/agent/supervisor': async ({ body, res }) => {
      const v = V.validateSupervisor(body)
      v.studentId = resolveStudent(v.studentId, res)
      const threadId = v.threadId || crypto.randomUUID()
      return threads.run(threadId, async () => {
        const run = await runSupervised(v, threadId, null)
        return run.response
      })
    },

    // v10: live progress as Server-Sent Events. Events: start, node, tool_call, tool_result, critic,
    // handoff, ask, trace, done (the final response) and error. The classic endpoints are unchanged.
    'POST /api/agent/stream': async ({ req, res, body }) => {
      const v = V.validateSupervisor(body)
      v.studentId = resolveStudent(v.studentId, res) // before the stream starts (sets X-Student-Id)
      const threadId = v.threadId || crypto.randomUUID()
      res.writeHead(200, { ...BASE_HEADERS, 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no', connection: 'keep-alive' })
      let closed = false
      res.on('close', () => (closed = true))
      let seq = 0
      const send = (ev) => {
        if (closed || res.writableEnded) return
        res.write(`id: ${++seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(jsonSafe(ev))}\n\n`)
      }
      const heartbeat = setInterval(() => !closed && res.write(': keep-alive\n\n'), 15000)
      heartbeat.unref?.()
      try {
        await threads.run(threadId, () => runSupervised(v, threadId, send))
      } catch (e) {
        send({ type: 'error', error: e?.expose ? e.message : 'The agent run failed.', at: Date.now() })
      } finally {
        clearInterval(heartbeat)
        if (!res.writableEnded) res.end()
      }
      return undefined // response already streamed
    },

    // v11: the profile also carries the student's preferences (normalised) and a progress summary
    'GET /api/profile/:id': async ({ params, res, url }) => {
      const p = store.getProfile(resolveStudent(V.validateProfileId(params.id), res))
      return { ...p, prefs: normalizePrefs(p.prefs), progress: progressSummary(p, V.todayOf(url.searchParams.get('today'))) }
    },

    // ---------- v11: personal profile, calendar, important dates, reviews and sessions ----------
    'POST /api/profile/:id/prefs': async ({ params, body, res }) => {
      const id = resolveStudent(V.validateProfileId(params.id), res)
      const { prefs, today } = V.validatePrefs(body)
      if (id === 'anonymous') throw new HttpError(400, 'A student id is required.')
      const p = store.update(id, (pr) => {
        if (prefs.name !== undefined) pr.name = prefs.name || null
        const { name: _n, ...rest } = prefs
        pr.prefs = normalizePrefs({ ...normalizePrefs(pr.prefs), ...rest })
      })
      return { ...p, prefs: normalizePrefs(p.prefs), progress: progressSummary(p, today) }
    },
    'GET /api/coach/calendar/:id': async ({ params, res, url }) => {
      const id = resolveStudent(V.validateProfileId(params.id), res)
      const today = V.todayOf(url.searchParams.get('today'))
      const month = V.validateMonth(url.searchParams.get('month'))
      const p = store.getProfile(id)
      return { name: p.name || null, plan: p.plan || null, progress: progressSummary(p, today), calendar: calendarView(p, { today, month }) }
    },
    'GET /api/coach/ics/:id': async ({ params, res, url }) => {
      const id = resolveStudent(V.validateProfileId(params.id), res)
      const today = V.todayOf(url.searchParams.get('today'))
      const view = calendarView(store.getProfile(id), { today })
      const body = toIcs(view, { stamp: new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z') })
      res.writeHead(200, { ...BASE_HEADERS, 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'attachment; filename="algometis-calendar.ics"', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) })
      res.end(body)
      return undefined
    },
    'POST /api/coach/events/:id': async ({ params, body, res }) => {
      const id = resolveStudent(V.validateProfileId(params.id), res)
      const v = V.validateEventAction(body)
      if (id === 'anonymous') throw new HttpError(400, 'A student id is required to save important dates.')
      let r
      store.update(id, (p) => {
        if (v.action === 'add') r = addEvent(p, v.event, v.today)
        else if (v.action === 'remove') r = removeEvent(p, v.eventId)
        else {
          const ev = (p.events || []).find((e) => e.id === v.eventId)
          const next = ev && normalizeEvent({ ...ev, ...v.event, id: ev.id })
          if (!ev) r = { error: 'No important date with that id.' }
          else if (!next) r = { error: 'That important date is not valid.' }
          else {
            Object.assign(ev, next)
            r = { ok: true, event: next }
          }
        }
      })
      if (r.error) throw new HttpError(400, r.error)
      return { ...r, calendar: calendarView(store.getProfile(id), { today: v.today, month: (r.event?.date || v.today).slice(0, 7) }) }
    },
    'POST /api/coach/reviews/:id': async ({ params, body, res }) => {
      const id = resolveStudent(V.validateProfileId(params.id), res)
      const v = V.validateReviewAction(body)
      if (id === 'anonymous') throw new HttpError(400, 'A student id is required.')
      if (!Object.hasOwn(ALGORITHMS, v.algorithmId)) throw new HttpError(400, 'unknown algorithmId')
      let r
      store.update(id, (p) => {
        if (v.action === 'done') r = markReviewDone(p, v.algorithmId, v.today, Date.now())
        else if (!p.reviews || !Object.hasOwn(p.reviews, v.algorithmId)) r = { error: 'There is no review of that algorithm in your calendar.' }
        else {
          p.reviews[v.algorithmId].due = `${addDays(v.today, 1)}T12:00:00.000Z`
          r = { ok: true, algorithmId: v.algorithmId, next: addDays(v.today, 1), snoozed: true }
        }
      })
      if (r.error) throw new HttpError(400, r.error)
      return { ...r, calendar: calendarView(store.getProfile(id), { today: v.today }) }
    },
    'POST /api/coach/sessions/:id': async ({ params, body, res }) => {
      const id = resolveStudent(V.validateProfileId(params.id), res)
      const v = V.validateSessionDone(body)
      if (id === 'anonymous') throw new HttpError(400, 'A student id is required.')
      const algoId = v.sessionId.split(':')[1]
      if (!Object.hasOwn(ALGORITHMS, algoId)) throw new HttpError(400, 'unknown algorithm in sessionId')
      store.update(id, (p) => {
        p.done = p.done && typeof p.done === 'object' && !Array.isArray(p.done) ? p.done : {}
        if (v.done) {
          p.done[v.sessionId] = new Date().toISOString()
          p.activity = [...new Set([...(Array.isArray(p.activity) ? p.activity : []), v.today])].slice(-180)
        } else delete p.done[v.sessionId]
        // keep the last 400 marks
        const keys = Object.keys(p.done)
        if (keys.length > 400) for (const k of keys.sort().slice(0, keys.length - 400)) delete p.done[k]
      })
      if (v.done) store.recordStudied(id, algoId)
      return { ok: true, sessionId: v.sessionId, done: v.done, calendar: calendarView(store.getProfile(id), { today: v.today, month: v.sessionId.slice(0, 7) }) }
    },

    'POST /api/profile/:id/studied': async ({ params, body, res }) => {
      const id = resolveStudent(V.validateProfileId(params.id), res)
      const { algoId } = V.validateStudied(body)
      if (!Object.hasOwn(ALGORITHMS, algoId) && !(await getAlgorithmFor(algoId, id))) return [400, { error: 'unknown algoId' }]
      store.recordStudied(id, algoId)
      return store.getProfile(id)
    },

    'POST /api/profile/:id/name': async ({ params, body, res }) => {
      const id = resolveStudent(V.validateProfileId(params.id), res)
      store.setName(id, V.validateName(body).name)
      return store.getProfile(id)
    },
  }
}

/** Compile "METHOD /a/:id/b" keys into matchers. Returns (method, pathname) → { key, handler, params } | { allow } | null. */
export function compileRoutes(table) {
  const list = Object.entries(table).map(([key, handler]) => {
    const [method, pattern] = key.split(' ')
    const names = []
    const re = new RegExp('^' + pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\/:(\w+)/g, (_m, n) => (names.push(n), '/([^/]+)')) + '$')
    return { key, method, re, names, handler }
  })
  return (method, pathname) => {
    const allow = []
    for (const r of list) {
      const m = r.re.exec(pathname)
      if (!m) continue
      if (r.method === method || (method === 'HEAD' && r.method === 'GET')) {
        const params = Object.create(null)
        r.names.forEach((n, i) => (params[n] = m[i + 1]))
        return { key: r.key, handler: r.handler, params }
      }
      allow.push(r.method)
    }
    return allow.length ? { allow } : null
  }
}
