// Live progress events for one agent run (used by POST /api/agent/stream, Server-Sent Events).
// The event sink travels with the async call chain (AsyncLocalStorage), so the graph engine and
// the tool loop can report progress without changing any function signatures. With no sink
// active (the classic JSON endpoints), every emit is a no-op.
//
// Event types: node, tool_call, tool_result, critic, handoff, ask, trace (+ start/done/error from the route)

import { AsyncLocalStorage } from 'node:async_hooks'

const als = new AsyncLocalStorage()

/** Run fn with `emit(event)` receiving every progress event produced inside it. */
export function withEvents(emit, fn) {
  return als.run({ emit, seen: new WeakSet() }, fn)
}

export const eventsActive = () => !!als.getStore()

export function emitEvent(type, data = {}) {
  const s = als.getStore()
  if (!s) return
  try {
    s.emit({ type, ...data, at: Date.now() })
  } catch {
    /* a broken listener (closed connection) never breaks the agent */
  }
}

/** Convert a trace entry (server/agent/trace.js) into a progress event. Each entry is sent once. */
export function emitTrace(entry) {
  const s = als.getStore()
  if (!s || !entry || typeof entry !== 'object' || s.seen.has(entry)) return
  s.seen.add(entry)
  const base = { node: entry.node, title: entry.title }
  if (entry.kind === 'tool_call') return emitEvent('tool_call', { ...base, tool: entry.tool, args: entry.detail })
  if (entry.kind === 'tool_result') return emitEvent('tool_result', { ...base, tool: entry.tool, ok: entry.ok, result: entry.detail })
  if (entry.node === 'critic' && entry.kind === 'decision') return emitEvent('critic', { ...base, ok: entry.title === 'Approved', verdict: entry.title, detail: entry.detail })
  if (entry.kind === 'interrupt') return emitEvent('ask', { ...base, questions: entry.detail })
  if (entry.kind === 'handoff') return emitEvent('handoff', { ...base, from: entry.node, to: entry.to, task: entry.detail })
  return emitEvent('trace', { ...base, kind: entry.kind, detail: entry.detail, ok: entry.ok })
}

export function emitTraces(entries) {
  if (!als.getStore()) return
  for (const e of Array.isArray(entries) ? entries : [entries]) emitTrace(e)
}
