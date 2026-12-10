import React from 'react'
export { eventToTrace } from '../agentEvents.js'

const NODE_LABEL = {
  memory: 'Memory',
  router: 'Router',
  analyzer: 'Analyzer',
  clarify: 'Clarify (asked you)',
  executor: 'Planner / executor (tool loop)',
  critic: 'Critic',
  repair: 'Repair',
  explainer: 'Explainer',
  finalize: 'Finalize',
  refuse: 'Guardrail',
  concept: 'Concept answer',
  unmatched: 'No match',
  tutor: 'Tutor',
  // v10 agents
  supervisor: 'Supervisor (routes to specialists)',
  faithfulness: 'Faithfulness critic',
  code_review: 'Code Review agent',
  coach: 'Coach agent',
  quiz: 'Quiz agent',
  teacher: 'Teacher agent',
}

const KIND_LABEL = { tool_call: 'tool call', tool_result: 'result', llm: 'LLM', decision: 'decision', check: 'check', interrupt: 'paused', memory: 'memory', error: 'error', handoff: 'handoff' }

export function TracePanel({ trace }) {
  const groups = []
  for (const t of trace) {
    const last = groups[groups.length - 1]
    if (last && last.node === t.node) last.items.push(t)
    else groups.push({ node: t.node, items: [t] })
  }
  return (
    <div className="trace">
      <p className="tiny muted">Every thought, tool call, result and check, in order. Click an item to see the exact data.</p>
      {groups.map((g, gi) => (
        <div key={gi}>
          <div className="trace-node">{NODE_LABEL[g.node] || g.node}</div>
          {g.items.map((t, i) => (
            <details key={i} className="trace-item">
              <summary>
                <span className={`kind ${t.kind} ${t.ok === false ? 'bad' : ''}`}>{KIND_LABEL[t.kind] || t.kind}</span>
                <span>{t.title}</span>
              </summary>
              {t.detail && <pre>{prettify(t.detail)}</pre>}
            </details>
          ))}
        </div>
      ))}
    </div>
  )
}

function prettify(s) {
  try {
    return JSON.stringify(JSON.parse(s), null, 2)
  } catch {
    return s
  }
}

/** v10: live agent progress, rendered with the same trace view as finished runs. */
export function LiveTrace({ items, current }) {
  return (
    <div className="live-trace" aria-live="polite">
      <div className="row" style={{ gap: 8 }}>
        <span className="spinner" />
        <strong className="small">Live agent progress</strong>
        {current && <span className="chip cyan">{NODE_LABEL[current] || current}</span>}
        <span className="grow" />
        <span className="tiny subtle">{items.length} steps</span>
      </div>
      <TracePanel trace={items} />
    </div>
  )
}

export const nodeLabel = (n) => NODE_LABEL[n] || n
