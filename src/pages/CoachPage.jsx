// v10: the Coach (learning-path) agent. The agent chooses its own tools (get_profile, search_catalog,
// get_prerequisites, get_quiz_history, schedule_review, save_plan); a deterministic verifier checks the plan
// before it is saved to long-term memory. This page shows the plan, what changed, due reviews and the trace.
//
// v11: the page is the student's personal study space. It adds today's summary, pending reviews (done /
// tomorrow), a month calendar with important dates and dated study sessions (.ics export), the student's
// profile (goal, level, focus, study days and hours) and "Ask your Coach" (any question, answered by the
// agents). Everything is saved in the student's profile on the server.
import React, { useCallback, useEffect, useState } from 'react'
import { api, setPreferredCodeLang } from '../api.js'
import { TracePanel } from '../components/TracePanel.jsx'
import { Kicker, Icon } from '../components/ui.jsx'
import { CalendarCard, nameOf, longDay } from '../coach/Calendar.jsx'
import { ProfileCard } from '../coach/ProfileCard.jsx'
import { AskCoach } from '../coach/AskCoach.jsx'
import { TYPE_LABEL } from '../coach/EventForm.jsx'

const GOALS = ['Get ready for graph questions', 'Dynamic programming for interviews', 'Sorting and searching basics', 'Shortest paths with A*']
const ACTION = { learn: 'Learn', review: 'Review', practice: 'Practice', quiz: 'Quiz' }
const inDays = (today, day) => Math.round((Date.parse(day) - Date.parse(today)) / 86400000)
const when = (today, day) => {
  const d = inDays(today, day)
  return d <= 0 ? 'due now' : d === 1 ? 'in 1 day' : `in ${d} days`
}
const shortDay = (day) => longDay(day).replace(/^(\w{3})\w*, (\d+) (\w{3})\w*$/, '$1 $2 $3')

export function CoachPage() {
  const [goal, setGoal] = useState('')
  const [data, setData] = useState(null) // { name, plan, progress, calendar }
  const [focusDate, setFocusDate] = useState(null)
  const [month, setMonth] = useState(null)
  const [run, setRun] = useState(null)
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(
    (m = month) =>
      api
        .calendar(m || undefined)
        .then((r) => {
          setError('')
          setData(r)
          return r
        })
        .catch((e) => setError(e.message)),
    [month],
  )
  useEffect(() => {
    load().then((r) => {
      if (r?.plan?.goal) setGoal(r.plan.goal)
      else if (r?.calendar?.prefs?.goal) setGoal(r.calendar.prefs.goal)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const flash = (msg) => {
    setNotice(msg)
    setTimeout(() => setNotice(''), 3500)
  }
  const act = async (fn, okMsg) => {
    if (saving) return false
    setSaving(true)
    setError('')
    try {
      const r = await fn()
      if (r?.calendar) setData((d) => ({ ...d, calendar: r.calendar }))
      if (okMsg) flash(okMsg)
      return r || true
    } catch (e) {
      setError(e.message)
      return false
    } finally {
      setSaving(false)
    }
  }

  const build = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const r = await api.coach(goal.trim())
      setRun(r)
      await load()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const cal = data?.calendar
  const today = cal?.today
  const plan = run?.plan || data?.plan
  const name = data?.name
  const pending = cal ? [...cal.pending.overdue, ...cal.pending.today] : []
  const upcoming = cal?.pending.upcoming || []
  const firstSession = (id) => cal?.sessions.find((s) => s.algorithmId === id && !s.done && s.day >= today)
  const todaySessions = cal?.pending.sessionsToday || []
  const next = cal?.nextEvent

  const calendar = cal ? (
      <CalendarCard
        cal={cal}
        focusDate={focusDate}
        month={month}
        busy={saving}
        icsUrl={api.icsUrl()}
        onMonth={(m) => {
          setMonth(m)
          load(m)
        }}
        onSession={(id, done) => act(() => api.sessionDone(id, done), done ? 'Nice! Session done.' : null)}
        onReview={(algo, action) => act(() => api.reviewAction(algo, action), action === 'done' ? `${nameOf(algo)} reviewed.` : `${nameOf(algo)} moved to tomorrow.`)}
        onSaveEvent={(ev, id) => act(() => api.saveEvent(ev, id), id ? 'Important date updated.' : `Added “${ev.title}” to your calendar.`)}
        onRemoveEvent={(id) => act(() => api.removeEvent(id), 'Important date removed.')}
      />
  ) : error ? null : <p role="status">Loading your calendar…</p>

  return (
    <div className="stack">
      <div className="page-head">
        <div className="page-head-main">
          <span className="eyebrow">Coach agent</span>
          <h1>{name ? `${name}’s learning plan` : 'Your learning plan'}</h1>
          <p className="page-sub">The Coach reads what you studied and how your quizzes went, checks prerequisites, and plans your next topics with spaced reviews. It revises the plan as your results change, and fits it around your exams and study days.</p>
          <div className="row">
            <button className="btn sm" onClick={() => document.querySelector('.ask-coach textarea')?.focus()}>Ask your Coach</button>
            <button className="btn sm" onClick={() => document.querySelector('.cal-card')?.scrollIntoView({ block: 'center' })} disabled={!cal}>View calendar</button>
          </div>
        </div>
      </div>
      {error && <div className="banner warn" role="alert">{error}</div>}

      {cal && (
        <div className="card coach-today">
          <div className="today-main">
            <Kicker>Today · {longDay(today)}</Kicker>
            <div className="today-line">
              {todaySessions.length || pending.length ? (
                <>
                  {todaySessions.length > 0 && (
                    <span>
                      <strong>{todaySessions.filter((s) => !s.done).length}</strong> of {todaySessions.length} session{todaySessions.length === 1 ? '' : 's'} left
                    </span>
                  )}
                  {pending.length > 0 && (
                    <span>
                      <strong>{pending.length}</strong> review{pending.length === 1 ? '' : 's'} pending
                    </span>
                  )}
                </>
              ) : (
                <span className="subtle">Nothing due today{cal.prefs.studyDays.includes(new Date(`${today}T00:00:00Z`).getUTCDay()) ? '' : ' (not one of your study days)'}.</span>
              )}
            </div>
            {todaySessions.length > 0 && (
              <div className="row today-sessions">
                {todaySessions.map((s) => (
                  <label key={s.id} className={`chip today-session${s.done ? ' ok' : ''}`}>
                    <input type="checkbox" checked={s.done} disabled={saving} onChange={(e) => act(() => api.sessionDone(s.id, e.target.checked), e.target.checked ? 'Nice! Session done.' : null)} />
                    {ACTION[s.action] || 'Revise'} {nameOf(s.algorithmId)} · {s.minutes} min
                  </label>
                ))}
              </div>
            )}
          </div>
          <div className="today-tiles">
            <div className="tile">
              <div className="t">Streak</div>
              <div className="v">{data.progress?.streak ? `${data.progress.streak} 🔥` : '—'}</div>
            </div>
            <div className={`tile${next && next.inDays <= 7 ? ' soon' : ''}`}>
              <div className="t">{next ? TYPE_LABEL[next.type] || 'Next date' : 'Next important date'}</div>
              <div className="v">{next ? `${next.title} · ${next.inDays === 0 ? 'today' : next.inDays === 1 ? 'tomorrow' : `in ${next.inDays} days`}` : 'none yet'}</div>
            </div>
          </div>
        </div>
      )}

      <div className="coach-grid coach-bottom">
        <AskCoach name={name} onChanged={(day, reveal) => {
          if (!day) return load()
          const target = day.slice(0, 7)
          setMonth(target)
          setFocusDate({ day })
          if (reveal) document.querySelector('.cal-card')?.scrollIntoView({ block: 'center' })
          return load(target)
        }} />
        {cal && (
          <ProfileCard
            name={name}
            prefs={cal.prefs}
            progress={data.progress}
            busy={saving}
            onSave={async (prefs) => {
              const ok = await act(() => api.savePrefs(prefs), 'Profile saved. Press “Revise my plan” to update your plan.')
              if (ok) {
                setPreferredCodeLang(prefs.language)
                await load()
              }
              return !!ok
            }}
          />
        )}
      </div>

      {calendar}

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

      {notice && (
        <div className="banner ok" role="status">
          {notice}
        </div>
      )}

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
                {plan.items.map((it, i) => {
                  const s = firstSession(it.algorithmId)
                  return (
                    <li key={`${it.algorithmId}-${i}`}>
                      <a href={it.action === 'quiz' ? `#/practice/quiz/${it.algorithmId}` : `#/visualize/${it.algorithmId}`}>
                        <span className="step-index">{String(i + 1).padStart(2, '0')}</span>
                        <span className="nl-main">
                          <span className="nl-title">
                            {nameOf(it.algorithmId)} <span className="chip">{ACTION[it.action] || it.action}</span>
                            {s && <span className="chip cyan plan-day">{s.day === today ? 'today' : shortDay(s.day)}</span>}
                          </span>
                          <span className="nl-text">{it.reason}</span>
                        </span>
                        <Icon name="arrow" size={13} />
                      </a>
                    </li>
                  )
                })}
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
              {pending.length > 0 && <span className="chip warn">{pending.length} pending</span>}
            </div>
            <div className="card-b stack-sm">
              {!pending.length && !upcoming.length ? (
                <p className="muted small">Reviews appear after quizzes. A right answer pushes the next review further out (1, 3, 7, 14, 30 days); a wrong one brings it back to tomorrow.</p>
              ) : (
                <>
                  {pending.map((r) => (
                    <div key={r.algorithmId} className="row review-row" style={{ gap: 8 }}>
                      <a className="small" href={`#/visualize/${r.algorithmId}`} style={{ flex: 1 }}>
                        {nameOf(r.algorithmId)}
                      </a>
                      <span className="chip warn">{r.overdue ? `overdue ${-inDays(today, r.day)}d` : 'due now'}</span>
                      <button className="btn sm" disabled={saving} onClick={() => act(() => api.reviewAction(r.algorithmId, 'done'), `${nameOf(r.algorithmId)} reviewed. Next review moved further out.`)}>
                        Done
                      </button>
                      <button className="btn sm ghost" disabled={saving} onClick={() => act(() => api.reviewAction(r.algorithmId, 'snooze'), `${nameOf(r.algorithmId)} moved to tomorrow.`)}>
                        Tomorrow
                      </button>
                    </div>
                  ))}
                  {upcoming.map((r) => (
                    <div key={r.algorithmId} className="row" style={{ gap: 8 }}>
                      <span className="small" style={{ flex: 1 }}>
                        {nameOf(r.algorithmId)}
                      </span>
                      <span className="chip">{when(today, r.day)}</span>
                    </div>
                  ))}
                </>
              )}
              <a className="btn sm" href="#/practice/quiz" style={{ alignSelf: 'flex-start' }}>
                Take a quiz
              </a>
            </div>
          </div>
          {cal?.upcomingEvents?.length > 0 && (
            <div className="card">
              <div className="card-h">
                <Kicker>Important dates</Kicker>
              </div>
              <div className="card-b stack-sm">
                {cal.upcomingEvents.slice(0, 5).map((e) => (
                  <div key={e.id || e.title} className="row upcoming-ev" style={{ gap: 8 }}>
                    <i className={`cal-dot ev-${e.type}`} aria-hidden="true" />
                    <span className="small" style={{ flex: 1 }}>
                      {e.title}
                      <span className="tiny subtle"> · {shortDay(e.date)}</span>
                    </span>
                    <span className={`chip${e.inDays <= 3 ? ' warn' : ''}`}>{e.inDays === 0 ? 'today' : e.inDays === 1 ? 'tomorrow' : `in ${e.inDays} days`}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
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
