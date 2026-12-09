// API route table. Keys are literal "METHOD /path" strings (":id" marks a path parameter).
// Every v8 endpoint is kept with the same behaviour, error messages and response shapes.

import crypto from 'node:crypto'
import { ALGORITHMS, CATEGORIES, publicCatalog } from '../../shared/registry.js'
import { FAMILIES, scoreFamily } from '../../shared/scoring.js'
import { INPUT_KINDS, deriveFacts } from '../../shared/schemas.js'
import { buildEvidence, validateFor } from '../../shared/evidence.js'
import { jsonSafe } from '../../shared/util.js'
import { analyzeCSubmission } from '../agent/codeReview.js'
import { runTutor } from '../agent/tutor.js'
import { runSolve, runAgent, listAgents } from '../agents/registry.js'
import { withEvents } from '../agent/events.js'
import { summarizeUsage } from '../agents/budget.js'
import { HttpError } from './errors.js'
import { RawJson } from './body.js'
import { isLoopback, BASE_HEADERS } from './security.js'
import * as V from './validate.js'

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

export function buildRoutes({ llm, store, storage, solveGraph, checkpointer, cfg, metrics, readiness }) {
  const threads = createKeyedLock()
  const traces = storage?.traces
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
    const ctx = { llm: withDeadline(llm, deadline()), store, solveGraph, checkpointer, studentId: v.studentId, usage }
    const { result, budget } = await withEvents(emit, () => runAgent('supervisor', { message: v.message, threadId, attachments: v.attachments }, ctx))
    const response = jsonSafe({ ...result, runId, usage: summarizeUsage(usage), budget })
    emit({ type: 'done', runId, response, at: Date.now() })
    saveRun(runId, { kind: 'supervisor', threadId, startedAt: t0, ms: Date.now() - t0, status: result.status, handoffs: result.handoffs, usage, events: events.filter((e) => e.type !== 'done') })
    return { runId, response }
  }

  return {
    'GET /api/health': async () => ({ ok: true, provider: llm.provider, label: llm.label, model: llm.model, offlineDemo: !!llm.isMock, llm: llm.status ? llm.status() : null }),

    'GET /api/health/ready': async () => {
      const r = readiness()
      return r.ready ? { ready: true, store: r.store } : [503, { ready: false, reason: r.reason, store: r.store }]
    },

    'GET /api/metrics': async ({ req }) => {
      if (!isLocalRequest(req)) throw new HttpError(403, 'metrics are only available to local clients')
      return { ...metrics.snapshot(), store: store.status ? store.status() : null, llm: llm.status ? llm.status().stats : null }
    },

    'GET /api/catalog': async () => catalogJson,

    'POST /api/agent/solve': async ({ body }) => {
      const v = V.validateSolve(body)
      const { message, studentId } = v
      const threadId = v.threadId || crypto.randomUUID() // server-generated, unguessable
      const llmD = withDeadline(llm, deadline())
      return threads.run(threadId, async () => {
        const t0 = Date.now()
        let r
        try {
          // v10: the same Solve agent the Supervisor uses (server/agents/registry.js → runSolve)
          r = await runSolve({ message, threadId, studentId }, { llm: llmD, store, solveGraph })
        } catch (e) {
          if (e && e.status === 400) throw new HttpError(400, e.message)
          return [502, { error: `Agent failed: ${e.message}`, hint: llm.isMock ? undefined : 'Check the API keys in .env (run: npm run check-llm)' }]
        }
        const runId = crypto.randomUUID()
        saveRun(runId, { kind: 'solve', threadId, startedAt: t0, ms: Date.now() - t0, status: r.status, algorithmId: r.recommendation?.algorithmId ?? null, path: r.path, trace: r.trace })
        if (r.status === 'clarify') return { status: 'clarify', threadId, questions: r.questions, message: r.message, trace: r.trace, path: r.path, runId }
        return { ...r, runId }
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

    'POST /api/agent/analyze-code': async ({ body }) => {
      const { question, code } = V.validateAnalyzeCode(body)
      try {
        return analyzeCSubmission({ question, code })
      } catch (e) {
        // analyzeCSubmission throws plain Errors only for invalid submissions (v8 behaviour: 400 + message)
        if (e instanceof Error && /required|too large/i.test(e.message)) return [400, { error: e.message }]
        throw e
      }
    },

    'POST /api/agent/tutor': async ({ body }) => {
      const b = V.validateTutor(body)
      const r = await runTutor({ llm: withDeadline(llm, deadline()), store, studentId: b.studentId, algoId: b.algoId, input: b.input, stepIndex: b.stepIndex, question: b.question, history: b.history })
      return r.error ? [400, r] : r
    },

    // v10: the agent registry (roles, tools, budgets, memory, verifier, offline path) for the UI and docs
    'GET /api/agents': async () => ({ agents: listAgents() }),

    // v10: the Supervisor agent as one JSON response (same run as the stream below)
    'POST /api/agent/supervisor': async ({ body }) => {
      const v = V.validateSupervisor(body)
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

    'GET /api/profile/:id': async ({ params }) => store.getProfile(V.validateProfileId(params.id)),

    'POST /api/profile/:id/studied': async ({ params, body }) => {
      const id = V.validateProfileId(params.id)
      const { algoId } = V.validateStudied(body)
      if (!Object.hasOwn(ALGORITHMS, algoId)) return [400, { error: 'unknown algoId' }]
      store.recordStudied(id, algoId)
      return store.getProfile(id)
    },

    'POST /api/profile/:id/name': async ({ params, body }) => {
      const id = V.validateProfileId(params.id)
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
