// v10: the Teacher agent (admin only). It answers class-level questions with query tools over aggregate,
// anonymous data (groups smaller than the anonymity threshold are suppressed), and a verifier checks every
// number in its answer against the tool results. The admin token is kept only in this tab's sessionStorage.
import React, { useEffect, useState } from 'react'
import { api, getAdminToken, setAdminToken } from '../api.js'
import { ALGORITHMS } from '../../shared/registry.js'
import { TracePanel } from '../components/TracePanel.jsx'
import { Kicker } from '../components/ui.jsx'

const QUESTIONS = ['Which topic is the class weakest in?', 'How accurate are the quiz answers overall?', 'Which code issues come up most often?', 'How many students are active?']
const pct = (x) => (x === null || x === undefined ? '—' : `${Math.round(x * 100)}%`)

function TokenForm({ onSaved, message }) {
  const [token, setToken] = useState('')
  return (
    <div className="card pad stack" style={{ maxWidth: 560 }}>
      <Kicker>Teacher access</Kicker>
      <p className="small muted">{message || 'This page shows class-level data, so it needs the server’s ADMIN_TOKEN. The token stays in this browser tab only.'}</p>
      <form
        className="row"
        style={{ gap: 8 }}
        onSubmit={(e) => {
          e.preventDefault()
          if (!token.trim()) return
          setAdminToken(token.trim())
          onSaved()
        }}
      >
        <input className="text" type="password" autoComplete="off" aria-label="Admin token" placeholder="ADMIN_TOKEN" value={token} onChange={(e) => setToken(e.target.value)} style={{ flex: 1 }} />
        <button className="btn cyan" type="submit">
          Unlock
        </button>
      </form>
    </div>
  )
}

export function TeacherPage() {
  const [overview, setOverview] = useState(null)
  const [denied, setDenied] = useState('')
  const [question, setQuestion] = useState(QUESTIONS[0])
  const [run, setRun] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)

  useEffect(() => {
    setError('')
    api
      .teacherOverview()
      .then((o) => {
        setOverview(o)
        setDenied('')
      })
      .catch((e) => {
        if (e.status === 401 || e.status === 403) {
          setDenied(getAdminToken() ? 'That token was not accepted. Check ADMIN_TOKEN in the server’s .env.' : e.message)
          setOverview(false)
        } else setError(e.message)
      })
  }, [tick])

  const ask = async (q = question) => {
    if (busy || !q.trim()) return
    setBusy(true)
    setError('')
    try {
      setRun(await api.teacher(q.trim()))
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="stack">
      <div className="page-head">
        <div className="page-head-main">
          <span className="eyebrow">Teacher agent · admin</span>
          <h1>How is the class doing?</h1>
          <p className="page-sub">Ask about the whole class. The agent only sees aggregate, anonymous numbers: topics with fewer than three active students are hidden, and every number in its answer is checked against the data.</p>
        </div>
      </div>
      {overview === false && <TokenForm message={denied} onSaved={() => setTick((t) => t + 1)} />}
      {error && <div className="banner warn">{error}</div>}
      {overview && (
        <>
          <div className="card pad stack">
            <label className="kicker" htmlFor="teacher-q">
              Your question
            </label>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <input id="teacher-q" className="text" style={{ flex: 1, minWidth: 220 }} value={question} maxLength={1000} onChange={(e) => setQuestion(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && ask()} />
              <button className="btn cyan" onClick={() => ask()} disabled={busy}>
                {busy ? (
                  <>
                    <span className="spinner" /> Asking…
                  </>
                ) : (
                  'Ask the Teacher agent'
                )}
              </button>
            </div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {QUESTIONS.map((q) => (
                <button
                  key={q}
                  className="chip"
                  onClick={() => {
                    setQuestion(q)
                    ask(q)
                  }}
                >
                  {q}
                </button>
              ))}
            </div>
            {run && (
              <div className="banner info">
                <p style={{ margin: 0, whiteSpace: 'pre-line' }}>{run.answer}</p>
                <div className="tiny subtle" style={{ marginTop: 6 }}>
                  {run.source === 'agent' ? 'Agent answer, numbers verified against the data' : 'Deterministic answer from the aggregate data'}
                </div>
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-h">
              <Kicker>Class overview</Kicker>
              <span className="grow" />
              <button className="btn sm ghost" onClick={() => setTick((t) => t + 1)}>
                Refresh
              </button>
              <button
                className="btn sm ghost"
                onClick={() => {
                  setAdminToken('')
                  setOverview(false)
                  setRun(null)
                }}
              >
                Lock
              </button>
            </div>
            <div className="card-b stack">
              <div className="tiles">
                <div className="tile">
                  <div className="t">Students</div>
                  <div className="v">{overview.students}</div>
                </div>
                <div className="tile">
                  <div className="t">Active</div>
                  <div className="v">{overview.active ?? 'hidden'}</div>
                </div>
                <div className="tile">
                  <div className="t">Quiz accuracy</div>
                  <div className="v">{pct(overview.accuracy)}</div>
                </div>
              </div>
              {overview.note && <p className="tiny muted">{overview.note}</p>}
              {overview.topics?.length > 0 && (
                <div className="stack-sm">
                  {overview.topics.map((t) => (
                    <div key={t.algorithmId} className="item-row">
                      <span className="small">{ALGORITHMS[t.algorithmId]?.name || t.algorithmId}</span>
                      <span className="row" style={{ gap: 8 }}>
                        <span className="meter" style={{ flex: 1 }}>
                          <span style={{ width: pct(t.accuracy) }} />
                        </span>
                        <span className="tiny mono">
                          {pct(t.accuracy)} · {t.students} students
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {overview.suppressedTopics > 0 && <p className="tiny subtle">{overview.suppressedTopics} topic(s) hidden: fewer than {overview.minGroup} students.</p>}
            </div>
          </div>
          {run?.trace && (
            <div className="card pad">
              <details>
                <summary className="tiny muted">How the Teacher agent answered ({run.trace.length} steps)</summary>
                <TracePanel trace={run.trace} />
              </details>
            </div>
          )}
        </>
      )}
    </div>
  )
}
