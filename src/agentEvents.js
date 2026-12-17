// v10: pure helpers for the live agent stream (POST /api/agent/stream). No React, so node:test can test them.

/**
 * v10: turn one live event from POST /api/agent/stream into a trace item for TracePanel.
 * Returns null for events that are not trace items (start, node, done).
 */
export function eventToTrace(ev) {
  if (!ev || typeof ev !== 'object') return null
  switch (ev.type) {
    case 'trace':
      return { node: ev.node, kind: ev.kind, title: ev.title, detail: ev.detail, ok: ev.ok }
    case 'tool_call':
      return { node: ev.node, kind: 'tool_call', title: ev.title || `Calls ${ev.tool}`, detail: ev.args }
    case 'tool_result':
      return { node: ev.node, kind: 'tool_result', title: ev.title || `${ev.tool} answered`, detail: ev.detail ?? ev.result, ok: ev.ok }
    case 'critic':
      return { node: ev.node || 'critic', kind: 'check', title: ev.title || ev.verdict, detail: ev.detail, ok: ev.ok }
    case 'handoff':
      return { node: ev.node || 'supervisor', kind: 'handoff', title: ev.title || `Hands off to ${ev.to}`, detail: ev.task }
    case 'ask':
      return { node: ev.node || 'supervisor', kind: 'interrupt', title: ev.title || 'Asks you a question', detail: ev.question }
    case 'error':
      return { node: ev.node || 'supervisor', kind: 'error', title: 'The run failed', detail: ev.error, ok: false }
    default:
      return null
  }
}


/**
 * v10: map the Supervisor's final response (from the live stream) to the shape this page already shows
 * (the classic /api/agent/solve response), so the result card and clarify flow stay the same.
 */
export function fromSupervisor(r) {
  if (r.status === 'clarify' || r.status === 'ask') return { status: 'clarify', message: r.message, trace: r.trace, threadId: r.threadId }
  const solve = r.results?.solve
  const onlySolve = solve && (r.handoffs || []).every((h) => h.agent === 'solve')
  // v13: the Supervisor's (personalised, grounded) answer and the retrieved items it used
  const rag = { ...(r.buildSuggestion && { buildSuggestion: r.buildSuggestion }), ...(r.suggestAlgorithm && { suggestAlgorithm: r.suggestAlgorithm }), sources: r.sources || [], retrieval: r.retrieval || null }
  if (onlySolve) return { ...solve, ...(solve.status === 'done' ? {} : { message: r.message }), personal: solve.status === 'done' ? r.message : null, ...rag, trace: r.trace, threadId: r.threadId, runId: r.runId, handoffs: r.handoffs }
  return { ...(solve || {}), status: solve?.status === 'done' && solve.recommendation ? 'done' : 'answered', message: r.message, ...rag, trace: r.trace, threadId: r.threadId, runId: r.runId, handoffs: r.handoffs || [] }
}
