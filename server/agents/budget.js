// Per-run budgets and usage metering for agents.
//
// Budget: LLM calls, tokens and wall time for one agent run. When a budget is spent, the metered
// LLM stops calling providers and answers with the deterministic offline rules instead, so a run
// always finishes (and says so in its usage record).
// Tokens: providers' reported usage when available; otherwise estimated as characters / 4 and
// labelled `estimated: true` (always the case in offline mode).

import { createMock } from '../llm/mock.js'

export const estimateTokens = (value) => {
  if (value === undefined || value === null) return 0
  const s = typeof value === 'string' ? value : JSON.stringify(value)
  return Math.ceil((s || '').length / 4)
}

export class Budget {
  constructor({ maxCalls = Infinity, maxTokens = Infinity, timeMs = Infinity } = {}, { now = () => Date.now() } = {}) {
    this.limits = { maxCalls, maxTokens, timeMs }
    this.now = now
    this.startedAt = now()
    this.deadline = Number.isFinite(timeMs) ? this.startedAt + timeMs : Infinity
    this.calls = 0
    this.tokens = 0
    this.fallbacks = 0
  }
  charge({ tokensIn = 0, tokensOut = 0 } = {}) {
    this.calls++
    this.tokens += tokensIn + tokensOut
  }
  /** null while within budget, otherwise the reason (string). */
  exceeded() {
    if (this.calls >= this.limits.maxCalls) return `call budget spent (${this.limits.maxCalls} LLM calls)`
    if (this.tokens >= this.limits.maxTokens) return `token budget spent (${this.tokens}/${this.limits.maxTokens})`
    if (this.now() >= this.deadline) return `time budget spent (${this.limits.timeMs} ms)`
    return null
  }
  snapshot() {
    return { calls: this.calls, tokens: this.tokens, ms: this.now() - this.startedAt, fallbacks: this.fallbacks, limits: { ...this.limits } }
  }
}

function tokensOf(res, args) {
  const u = res?.usage
  const tin = u && (u.prompt_tokens ?? u.input_tokens)
  const tout = u && (u.completion_tokens ?? u.output_tokens)
  if (Number.isFinite(tin) && Number.isFinite(tout)) return { tokensIn: tin, tokensOut: tout, estimated: false }
  return { tokensIn: estimateTokens([args.system, args.messages, args.tools]), tokensOut: estimateTokens([res?.text, res?.toolCalls]), estimated: true }
}

/**
 * Wrap an LLM client for one agent: charges the budget, records usage, carries the budget's
 * deadline to the router, and degrades to offline rules when the budget is spent.
 */
export function meteredLLM(llm, { agent, budget, usage = [] } = {}) {
  const mock = createMock()
  return new Proxy(llm, {
    get(target, key) {
      if (key !== 'chat') return target[key]
      return async (args = {}) => {
        const t0 = Date.now()
        const reason = budget?.exceeded()
        let res
        if (reason) {
          budget.fallbacks++
          res = { ...(await mock.chat(args)), provider: 'mock', label: 'Offline rules', model: 'rule-based', isMock: true, budgetFallback: reason }
        } else {
          const deadline = Math.min(Number.isFinite(args.deadline) ? args.deadline : Infinity, budget?.deadline ?? Infinity)
          res = await target.chat(Number.isFinite(deadline) ? { ...args, deadline } : args)
        }
        const tok = tokensOf(res, args)
        if (!reason) budget?.charge(tok)
        usage.push({ agent, purpose: args.purpose || null, provider: res.provider || (res.isMock ? 'mock' : target.provider || 'unknown'), model: res.model || target.model || null, ...tok, offline: !!res.isMock, budgetFallback: reason || null, ms: Date.now() - t0 })
        return res
      }
    },
  })
}

export function summarizeUsage(usage = []) {
  const by = (key) => {
    const out = {}
    for (const u of usage) {
      const k = u[key] || 'unknown'
      const o = (out[k] ||= { calls: 0, tokensIn: 0, tokensOut: 0, estimated: false, offline: 0 })
      o.calls++
      o.tokensIn += u.tokensIn
      o.tokensOut += u.tokensOut
      o.estimated ||= u.estimated
      o.offline += u.offline ? 1 : 0
    }
    return out
  }
  const total = usage.reduce((a, u) => ({ calls: a.calls + 1, tokensIn: a.tokensIn + u.tokensIn, tokensOut: a.tokensOut + u.tokensOut, estimated: a.estimated || u.estimated, offline: a.offline + (u.offline ? 1 : 0) }), { calls: 0, tokensIn: 0, tokensOut: 0, estimated: false, offline: 0 })
  return { total, byAgent: by('agent'), byProvider: by('provider') }
}
