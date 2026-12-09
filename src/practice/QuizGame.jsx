// v10: quiz mode. Questions come from the Quiz agent: the algorithm generators run on real inputs and give
// the ground truth, the agent only writes the wording, and a verifier recomputes every answer key before a
// question is shown. Answers are checked on the server and feed the Coach's spaced reviews.
import React, { useState } from 'react'
import { api } from '../api.js'
import { ALGORITHMS, CATEGORIES } from '../../shared/registry.js'
import { TracePanel } from '../components/TracePanel.jsx'
import { Kicker } from '../components/ui.jsx'

const LEVEL = ['', 'easy', 'medium', 'hard']

export function QuizGame({ algoId }) {
  const [algo, setAlgo] = useState(algoId && ALGORITHMS[algoId] ? algoId : '')
  const [quiz, setQuiz] = useState(null)
  const [i, setI] = useState(0)
  const [answers, setAnswers] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const start = async () => {
    setBusy(true)
    setError('')
    try {
      const q = await api.quiz(algo || null, 3)
      setQuiz(q)
      setI(0)
      setAnswers({})
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const pick = async (q, choice) => {
    if (answers[q.id] || busy) return
    setBusy(true)
    try {
      const r = await api.quizAnswer(quiz.quizId, q.id, choice)
      setAnswers((a) => ({ ...a, [q.id]: { ...r, choice } }))
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  if (!quiz) {
    return (
      <div className="stack">
        <div className="card pad row" style={{ flexWrap: 'wrap', gap: 12 }}>
          <Kicker>Topic</Kicker>
          <select className="text" style={{ width: 280 }} value={algo} onChange={(e) => setAlgo(e.target.value)} aria-label="Quiz topic">
            <option value="">Let the Quiz agent choose (weak and due topics first)</option>
            {CATEGORIES.map((c) => (
              <optgroup key={c.id} label={c.label}>
                {Object.entries(ALGORITHMS)
                  .filter(([, a]) => a.category === c.id)
                  .map(([id, a]) => (
                    <option key={id} value={id}>
                      {a.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
          <button className="btn cyan" onClick={start} disabled={busy}>
            {busy ? (
              <>
                <span className="spinner" /> Building questions…
              </>
            ) : (
              'Start the quiz'
            )}
          </button>
          <span className="tiny subtle">Three questions. Every answer key is recomputed from a real run of the algorithm before you see the question.</span>
        </div>
        {error && <div className="banner warn">{error}</div>}
      </div>
    )
  }

  const qs = quiz.questions || []
  const q = qs[i]
  const a = q && answers[q.id]
  const right = Object.values(answers).filter((x) => x.correct).length
  const finished = qs.length > 0 && Object.keys(answers).length === qs.length
  return (
    <div className="stack">
      <div className="card pad stack">
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Kicker>
            Question {Math.min(i + 1, qs.length)} of {qs.length}
          </Kicker>
          {q && <span className="chip">{q.algorithmName}</span>}
          {q && <span className="chip">{LEVEL[q.level] || `level ${q.level}`}</span>}
          <span className="grow" />
          <span className="chip ok">
            ✓ {quiz.verifiedCount ?? qs.length}/{qs.length} answer keys verified
          </span>
        </div>
        {qs.length === 0 && <p className="muted">The Quiz agent could not build a verified question for this topic. Try another topic.</p>}
        {q && (
          <>
            <h3 style={{ fontSize: 17, marginTop: 6 }}>{q.text}</h3>
            <div className="stack-sm">
              {q.options.map((o, k) => (
                <button key={k} className={`quiz-opt ${a ? (k === a.correctIndex ? 'right' : k === a.choice ? 'wrong' : '') : ''}`} onClick={() => pick(q, k)} disabled={!!a || busy}>
                  {o}
                </button>
              ))}
            </div>
            {a && (
              <div className={`banner ${a.correct ? 'ok' : 'warn'}`}>
                <strong>{a.correct ? 'Correct! ' : 'Not quite. '}</strong>
                {a.explanation}
                {a.nextReview && <span className="tiny subtle"> · Next review: {new Date(a.nextReview).toLocaleDateString()}</span>}
              </div>
            )}
            <div className="row" style={{ gap: 8 }}>
              {a && i < qs.length - 1 && (
                <button className="btn" onClick={() => setI(i + 1)}>
                  Next question
                </button>
              )}
            </div>
          </>
        )}
        {finished && (
          <div className="banner info">
            <strong>
              {right} of {qs.length} correct.{' '}
            </strong>
            Your results were saved for the Coach, which schedules reviews and revises your plan.{' '}
            <a href="#/coach">Open my learning plan</a> ·{' '}
            <button className="btn sm ghost" onClick={() => setQuiz(null)}>
              New quiz
            </button>
          </div>
        )}
        {error && <div className="banner warn">{error}</div>}
      </div>
      {quiz.trace && (
        <div className="card pad">
          <details>
            <summary className="tiny muted">How the Quiz agent built these questions ({quiz.trace.length} steps)</summary>
            <TracePanel trace={quiz.trace} />
          </details>
        </div>
      )}
    </div>
  )
}
