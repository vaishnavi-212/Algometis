import React from 'react'
import { Kicker } from './ui.jsx'

// v13: the Rubric Grader's scorecard: nine criteria, each expandable to its checks and evidence.
const STATUS = {
  pass: ['✓', 'good', 'pass'],
  warn: ['!', 'caution', 'warning'],
  fail: ['✗', 'bad', 'fail'],
  not_run: ['–', '', 'not run'],
  not_applicable: ['·', '', 'not applicable'],
  info: ['i', '', 'note'],
}
const CRIT_STATUS = { scored: '', partial: 'some checks not run', not_run: 'not run', not_applicable: 'not applicable', not_scored: 'never scored' }

const methodName = { static: 'static analysis', executed: 'executed', llm: 'LLM judgement' }

function Check({ k }) {
  const [icon, tone, label] = STATUS[k.status] || STATUS.info
  return <li className={`rubric-check ${tone}`}>
    <span className="rubric-check-icon" aria-label={label}>{icon}</span>
    <div>
      <div className="rubric-check-head"><strong>{k.name}</strong><span className="confidence">{k.label || label}{!['not_run', 'not_applicable'].includes(k.status) && ` · ${methodName[k.method]}`}{k.confidence ? ` · ${k.confidence} confidence` : ''}</span></div>
      {k.detail && <p className="small muted">{k.detail}</p>}
      {k.evidence?.length > 0 && <ul className="rubric-evidence">{k.evidence.map((e, i) => <li key={i}>{e.line ? <span className="mono">line {e.line}</span> : null}{e.text ? <code>{e.text}</code> : null}{e.note ? <span className="tiny muted">{e.note}</span> : null}</li>)}</ul>}
    </div>
  </li>
}

export function Scorecard({ rubric, execution, similarity }) {
  if (!rubric) return null
  return <div className="stack">
    <article className="review-panel rubric-head">
      <div className="review-metric-top"><Kicker>RUBRIC SCORE · {rubric.language}</Kicker><span className={`confidence ${rubric.executed ? 'good' : 'caution'}`}>{rubric.executed ? 'static analysis + sandbox run' : 'static analysis only'}</span></div>
      <div className="rubric-overall"><b>{rubric.overall ?? '–'}</b><span>/ {rubric.max}</span></div>
      <p className="small muted">{rubric.basis}. Academic integrity is never scored.</p>
      {rubric.note && <p className="banner warn small">{rubric.note}</p>}
    </article>

    <div className="rubric-list">{rubric.criteria.map((c) => <details className="review-panel rubric-criterion" key={c.id}>
      <summary>
        <span className="rubric-name">{c.name}</span>
        <span className="rubric-bar" aria-hidden="true"><i style={{ width: `${c.score === null ? 0 : c.score * 10}%` }}/></span>
        <span className="rubric-score">{c.score === null ? '–' : c.score.toFixed(1)}</span>
        <span className="confidence">{[c.status === 'not_run' ? c.checks.find(k => k.label)?.label : CRIT_STATUS[c.status], ...(c.methods || []).map(m => methodName[m]), c.confidence && `${c.confidence} confidence`].filter(Boolean).join(' · ')}</span>
      </summary>
      <p className="small muted"><strong>How we check it</strong> · {c.how}</p>
      <ul className="rubric-checks">{c.checks.map((k, i) => <Check k={k} key={i}/>)}</ul>
    </details>)}</div>

    {execution?.ran && execution.counterexample && <article className="review-panel">
      <Kicker>COUNTEREXAMPLE · {execution.counterexample.tier} tier</Kicker>
      <h3>{execution.counterexample.name}</h3>
      <div className="rubric-cx"><div><small>Input</small><pre>{execution.counterexample.input}</pre></div><div><small>Expected</small><pre>{execution.counterexample.expected}</pre></div><div><small>Your output</small><pre>{execution.counterexample.got || '(nothing)'}</pre></div></div>
      {execution.counterexample.stderr && <pre className="tiny muted">{execution.counterexample.stderr}</pre>}
    </article>}
    {execution?.ran && !execution.counterexample && !execution.compileError && execution.cases?.length > 0 && execution.cases.every(c => c.pass === true) && <p className="small muted">Every generated test passed in the sandbox ({execution.provider}).</p>}
    {execution?.compileError && <pre className="banner warn">{execution.compileError}</pre>}
    {execution && (!execution.ran || execution.reason) && <article className="review-panel">
      <Kicker>{execution.ran ? 'INCOMPLETE TEST RUN' : 'EXECUTED CHECKS: NOT RUN'}</Kicker>
      <p className="small">{execution.reason || 'The code was not run.'}</p>
      {execution.ioFormat && <p className="tiny muted">When a sandbox is configured, tests use this format: input {execution.ioFormat.stdin}; output {execution.ioFormat.stdout}.</p>}
    </article>}

    {similarity && <article className="review-panel">
      <Kicker>SIMILARITY NOTES</Kicker>
      {similarity.unavailable ? <p className="small muted">{similarity.unavailable}</p> : similarity.notes?.length ? similarity.notes.map((n, i) => <p className="small" key={i}>{Math.round(n.similarity * 100)}% structural overlap with an earlier submission to the same assignment{n.when ? ` (${n.when})` : ''}{n.lines ? `, lines ${n.lines.join('–')}` : ''}{n.structure ? <><br/><code className="tiny">{n.structure}</code></> : null}</p>) : <p className="small muted">Compared with {similarity.compared} earlier submission(s) to this assignment: no notable structural overlap.</p>}
      {similarity.disclaimer && <p className="tiny muted">{similarity.disclaimer}</p>}
      {rubric.aiSignal && <p className="tiny muted">AI-generation signal (weak): {rubric.aiSignal.level}. {rubric.aiSignal.disclaimer}</p>}
    </article>}
  </div>
}
