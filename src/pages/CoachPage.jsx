// v10: the Coach (learning-path) agent. The agent chooses its own tools (get_profile, search_catalog,
// get_prerequisites, get_quiz_history, schedule_review, save_plan); a deterministic verifier checks the plan
// before it is saved to long-term memory. This page shows the plan, what changed, due reviews and the trace.
import React, { useEffect, useState } from 'react'
import { api } from '../api.js'
import { ALGORITHMS } from '../../shared/registry.js'
import { TracePanel } from '../components/TracePanel.jsx'
import { Kicker, Icon } from '../components/ui.jsx'

const GOALS = ['Get ready for graph questions', 'Dynamic programming for interviews', 'Sorting and searching basics', 'Shortest paths with A*']
const ACTION = { learn: 'Learn', review: 'Review', practice: 'Practice', quiz: 'Quiz' }
const nameOf = (id) => ALGORITHMS[id]?.name || id
const when = (iso) => {
  if (!iso) return ''
  const days = Math.round((new Date(iso) - Date.now()) / 86400000)
  return days <= 0 ? 'due now' : days === 1 ? 'in 1 day' : `in ${days} days`
}

export function CoachPage() {
  const [goal, setGoal] = useState('')
  const [state, setState] = useState({ plan: null, reviews: {}, due: [] })
  const [run, setRun] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    api
      .coachPlan()
      .then((r) => {
        setState(r)
        if (r.plan?.goal) setGoal(r.plan.goal)
      })
      .catch(() => {})
  }, [])

  const build = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const r = await api.coach(goal.trim())
      setRun(r)
      setState((s) => ({ ...s, plan: r.plan }))
      api.coachPlan().then(setState).catch(() => {})
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const plan = run?.plan || state.plan
  const reviews = Object.entries(state.reviews || {}).sort((a, b) => String(a[1].due).localeCompare(String(b[1].due)))
  return (
    <div className="stack">
      <div className="page-head">
        <div className="page-head-main">
          <span className="eyebrow">Coach agent</span>
          <h1>Your learning plan</h1>
          <p className="page-sub">The Coach reads what you studied and how your quizzes went, checks prerequisites, and plans your next topics with spaced reviews. It revises the plan as your results change.</p>
        </div>
      </div>

      <div className="card pad stack">
        <label className="kicker" htmlFor="coach-goal">
          Your goal (optional)
        </label>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input id="coach-goal" className="text" style={{ flex: 1, minWidth: 220 }} value={goal} maxLength={500} onChange={(e) => setGoal(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && build()} placeholder="e.g. get ready for graph questions" />
          <button className="btn cyan" onClick={build} disabled={busy}>
            {busy ? (
              <>
                <span className="spinner" /> Planning…
              </>
            ) : plan ? (
              'Revise my plan'
            ) : (
              'Build my plan'
            )}
          </button>
        </div>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {GOALS.map((g) => (
            <button key={g} className="chip" onClick={() => setGoal(g)}>
              {g}
            </button>
          ))}
        </div>
      </div>
      {error && <div className="banner warn">{error}</div>}

      <div className="coach-grid">
        <div className="card">
          <div className="card-h">
            <div>
              <Kicker>Next topics</Kicker>
              {plan && (
                <div className="tiny subtle" style={{ marginTop: 4 }}>
                  Revision {plan.revision}
                  {plan.goal ? ` · goal: ${plan.goal}` : ''} · {new Date(plan.createdAt).toLocaleString()}
                </div>
              )}
            </div>
          </div>
          <div className="card-b">
            {!plan ? (
              <p className="muted small">No plan yet. Press “Build my plan”. With no history the Coach starts from beginner topics and prerequisites.</p>
            ) : (
              <ol className="next-list coach-plan">
                {plan.items.map((it, i) => (
                  <li key={`${it.algorithmId}-${i}`}>
                    <a href={it.action === 'quiz' ? `#/practice/quiz/${it.algorithmId}` : `#/visualize/${it.algorithmId}`}>
                      <span className="step-index">{String(i + 1).padStart(2, '0')}</span>
                      <span className="nl-main">
                        <span className="nl-title">
                          {nameOf(it.algorithmId)} <span className="chip">{ACTION[it.action] || it.action}</span>
                        </span>
                        <span className="nl-text">{it.reason}</span>
                      </span>
                      <Icon name="arrow" size={13} />
                    </a>
                  </li>
                ))}
              </ol>
            )}
            {run?.changes && (run.changes.added.length > 0 || run.changes.removed.length > 0) && (
              <div className="banner info" style={{ marginTop: 12 }}>
                <strong>What changed since the last plan: </strong>
                {[run.changes.added.length ? `added ${run.changes.added.map(nameOf).join(', ')}` : '', run.changes.removed.length ? `dropped ${run.changes.removed.map(nameOf).join(', ')}` : ''].filter(Boolean).join(' · ')}
              </div>
            )}
          </div>
        </div>

        <div className="stack">
          <div className="card">
            <div className="card-h">
              <Kicker>Spaced reviews</Kicker>
            </div>
            <div className="card-b stack-sm">
              {reviews.length === 0 ? (
                <p className="muted small">Reviews appear after quizzes. A right answer pushes the next review further out (1, 3, 7, 14, 30 days); a wrong one brings it back to tomorrow.</p>
              ) : (
                reviews.slice(0, 8).map(([id, r]) => (
                  <div key={id} className="row" style={{ gap: 8 }}>
                    <span className="small" style={{ flex: 1 }}>
                      {nameOf(id)}
                    </span>
                    <span className={`chip ${state.due?.some((d) => d.algorithmId === id) ? 'warn' : ''}`}>{when(r.due)}</span>
                  </div>
                ))
              )}
              <a className="btn sm" href="#/practice/quiz" style={{ alignSelf: 'flex-start' }}>
                Take a quiz
              </a>
            </div>
          </div>
          {plan?.basedOn && (
            <div className="card">
              <div className="card-h">
                <Kicker>What the Coach used</Kicker>
              </div>
              <div className="card-b">
                <div className="tiles">
                  <div className="tile">
                    <div className="t">Studied</div>
                    <div className="v">{plan.basedOn.studied ?? 0}</div>
                  </div>
                  <div className="tile">
                    <div className="t">Quiz answers</div>
                    <div className="v">{plan.basedOn.quizAnswers ?? 0}</div>
                  </div>
                  <div className="tile">
                    <div className="t">Weak topics</div>
                    <div className="v">{plan.basedOn.weak?.length ? plan.basedOn.weak.map(nameOf).join(', ') : 'none yet'}</div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {run?.trace && (
        <div className="card pad">
          <details>
            <summary className="tiny muted">
              How the Coach decided ({run.trace.length} steps · {run.source === 'agent' ? 'agent plan, verified' : 'deterministic plan'})
            </summary>
            <TracePanel trace={run.trace} />
          </details>
        </div>
      )}
    </div>
  )
}
