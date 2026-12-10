// The core agent loop: THINK (LLM) → ACT (tool) → OBSERVE (result) → repeat.
// Used by both the solve-executor and the tutor.

import { T } from './trace.js'
import { jsonSafe } from '../../shared/util.js'
import { emitTrace } from './events.js'
import { validateArgs } from '../agents/safety.js'

/**
 * @param {object} o
 * @param {object} o.llm         LLM client
 * @param {string} o.system      system prompt
 * @param {Array}  o.messages    conversation so far (internal format)
 * @param {Array}  o.tools       tool definitions
 * @param {object} o.handlers    { toolName: async (args) => result }
 * @param {number} o.maxTurns    guardrail on LLM calls
 * @param {string} o.node        name used in the trace
 * @param {string} [o.stopTool]  calling this tool ends the loop
 * @param {string} [o.purpose]   for the offline mock
 * @param {function} [o.hint]    () => hint object for the offline mock
 * @param {string[]} [o.allow]   v10: the agent's tool allowlist (server/agents/allowlists.js). Tools outside it
 *                               are not offered to the model, and a call to one is refused in code.
 * @param {string[]} [o.stopTools] v10: more tools that end the loop (like stopTool)
 * @param {string} [o.agent]     v10: agent id for usage accounting when an agent runs inside another's run
 */
export async function runToolLoop({ llm, system, messages, tools, handlers, maxTurns, node, stopTool, purpose, hint, allow, stopTools = [], agent }) {
  const msgs = [...messages]
  const trace = []
  // every trace entry is also sent live to an active progress stream (no-op otherwise)
  trace.push = (...entries) => {
    for (const e of entries) emitTrace(e)
    return Array.prototype.push.apply(trace, entries)
  }
  const allowed = allow ? new Set(allow) : null
  if (allowed) tools = tools.filter((t) => allowed.has(t.name))
  const stops = new Set([stopTool, ...stopTools].filter(Boolean))
  const toolDefs = new Map(tools.filter((t) => t && t.parameters).map((t) => [t.name, t]))
  let argErrors
  let finalText = ''
  for (let turn = 1; turn <= maxTurns; turn++) {
    const res = await llm.chat({ system, messages: msgs, tools, toolChoice: 'auto', purpose, hint: hint ? hint() : undefined, ...(agent ? { agent } : {}) })
    msgs.push({ role: 'assistant', content: res.text || '', toolCalls: res.toolCalls })
    if (res.text) trace.push(T.llm(node, `Thinks (turn ${turn}${res.label ? ` · ${res.isMock ? 'offline rules' : res.label}` : ''})`, res.text))
    if (!res.toolCalls?.length) {
      finalText = res.text
      return { messages: msgs, trace, turns: turn, finalText, stopped: false }
    }
    let stop = false
    for (const tc of res.toolCalls) {
      trace.push(T.call(node, tc.name, tc.args))
      let result
      let ok = true
      if (tc.args && tc.args.__invalidJson) {
        result = { error: 'Your tool arguments were not valid JSON. Send valid JSON matching the schema.' }
        ok = false
      } else if (allowed && !allowed.has(tc.name)) {
        result = { error: `Tool "${tc.name}" is not allowed for this agent. Allowed: ${[...allowed].join(', ')}` }
        ok = false
      } else if (Object.hasOwn(handlers, tc.name) && toolDefs.has(tc.name) && (argErrors = validateArgs(toolDefs.get(tc.name).parameters, tc.args ?? {})).length) {
        // v10: arguments are schema-validated in code before any handler runs
        result = { error: `Invalid arguments for ${tc.name}: ${argErrors.slice(0, 5).join('; ')}` }
        ok = false
      } else if (!Object.hasOwn(handlers, tc.name)) {
        result = { error: `Unknown tool "${tc.name}". Available: ${Object.keys(handlers).join(', ')}` }
        ok = false
      } else {
        try {
          result = await handlers[tc.name](tc.args || {})
          if (result && result.error) ok = false
        } catch (e) {
          result = { error: e.message }
          ok = false
        }
      }
      const safe = jsonSafe(result)
      trace.push(T.result(node, tc.name, safe, ok))
      msgs.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content: JSON.stringify(safe) })
      if (stops.has(tc.name) && ok) stop = true
    }
    if (stop) return { messages: msgs, trace, turns: turn, finalText, stopped: true, lastToolCalls: res.toolCalls }
  }
  trace.push(T.error(node, `Stopped after ${maxTurns} turns (guardrail)`, 'The loop hit its maximum number of LLM calls.'))
  return { messages: msgs, trace, turns: maxTurns, finalText, stopped: false, exhausted: true }
}
