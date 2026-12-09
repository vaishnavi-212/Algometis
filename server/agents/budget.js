// Per-run budgets and usage metering for agents.
//
// Budget: LLM calls, tokens and wall time for one agent run. When a budget is spent, the metered
// LLM stops calling providers and answers with the deterministic offline rules instead, so a run
// always finishes (and says so in its usage record).
// Tokens: providers' reported usage when available; otherwise estimated as characters / 4 and
// labelled `estimated: true` (always the case in offline mode).

import { createMock } from '../llm/mock.js'

// Serialised length of a value. Plain objects (one message, one tool definition) are measured once
// and cached: a tool loop re-sends the same messages every turn, and re-serialising the whole
// conversation per call was 15% of a Code Review run's CPU. Arrays are not cached (loops append).
const lengthCache = new WeakMap()
function charsOf(v) {
  if (v === undefined || v === null) return 0
  if (typeof v === 'string') return v.length
  if (typeof v !== 'object') return String(v).length
  if (Array.isArray(v)) return v.reduce((a, x) => a + charsOf(x) + 1, 1)
  let n = lengthCache.get(v)
  if (n === undefined) {
    n = (JSON.stringify(v) || '').length
    lengthCache.set(v, n)
  }
  return n
}

export const estimateTokens = (value) => Math.ceil(charsOf(value) / 4)

export class Budget {
  /** `parent` (optional): a run-level budget that every agent of the run also charges and respects. */
  constructor({ maxCalls = Infinity, maxTokens = Infinity, timeMs = Infinity } = {}, { now = () => Date.now(), parent = null } = {}) {
    this.limits = { maxCalls, maxTokens, timeMs }
    this.parent = parent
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
    this.parent?.charge({ tokensIn, tokensOut })
  }
  /** null while within budget, otherwise the reason (string). */
  exceeded() {
    if (this.calls >= this.limits.maxCalls) return `call budget spent (${this.limits.maxCalls} LLM calls)`
    if (this.tokens >= this.limits.maxTokens) return `token budget spent (${this.tokens}/${this.limits.maxTokens})`
    if (this.now() >= this.deadline) return `time budget spent (${this.limits.timeMs} ms)`
    const p = this.parent?.exceeded()
    return p ? `run ${p}` : null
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
          if (budget.parent) budget.parent.fallbacks++
          res = { ...(await mock.chat(args)), provider: 'mock', label: 'Offline rules', model: 'rule-based', isMock: true, budgetFallback: reason }
        } else {
          const deadline = Math.min(Number.isFinite(args.deadline) ? args.deadline : Infinity, budget?.deadline ?? Infinity)
          res = await target.chat(Number.isFinite(deadline) ? { ...args, deadline } : args)
        }
        const tok = tokensOf(res, args)
        if (!reason) budget?.charge(tok)
        usage.push({ agent: typeof args.agent === 'string' ? args.agent : agent, purpose: args.purpose || null, provider: res.provider || (res.isMock ? 'mock' : target.provider || 'unknown'), model: res.model || target.model || null, ...tok, offline: !!res.isMock, budgetFallback: reason || null, ms: Date.now() - t0 })
        return res
      }
    },
  })
}

/**
 * Estimated cost in USD. Free tiers, local models and the offline rules cost 0. Paid providers have
 * no built-in price (prices change): set LLM_PRICES='{"openai":{"in":0.15,"out":0.6}}' (USD per 1M
 * tokens) to estimate them; otherwise their cost is null ("unknown").
 */
export function costOf(provider, tokensIn, tokensOut, { prices = {}, paid = new Set() } = {}) {
  const p = prices[provider]
  if (p && Number.isFinite(p.in) && Number.isFinite(p.out)) return (tokensIn * p.in + tokensOut * p.out) / 1e6
  return paid.has(provider) ? null : 0
}

export function summarizeUsage(usage = [], pricing = {}) {
  const add = (o, u) => {
    o.calls++
    o.tokensIn += u.tokensIn
    o.tokensOut += u.tokensOut
    o.estimated ||= u.estimated
    o.offline += u.offline ? 1 : 0
    const c = costOf(u.provider, u.tokensIn, u.tokensOut, pricing)
    o.costUsd = o.costUsd === null || c === null ? null : Math.round((o.costUsd + c) * 1e6) / 1e6
    return o
  }
  const blank = () => ({ calls: 0, tokensIn: 0, tokensOut: 0, estimated: false, offline: 0, costUsd: 0 })
  const by = (key) => {
    const out = {}
    for (const u of usage) add((out[u[key] || 'unknown'] ||= blank()), u)
    return out
  }
  const total = usage.reduce((o, u) => add(o, u), blank())
  return { total, byAgent: by('agent'), byProvider: by('provider'), note: total.estimated ? 'Token counts marked estimated are characters ÷ 4 (offline rules, or a provider that reported no usage).' : undefined }
}
