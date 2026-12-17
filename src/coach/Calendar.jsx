// v11: the student's month calendar. Each day shows its important dates (exams, deadlines…), the
// spaced reviews that fall due and the Coach's study sessions. Clicking a day opens it on the right:
// sessions can be ticked off, reviews marked done or snoozed, dates edited or removed, and a new
// important date added. Data comes from GET /api/coach/calendar (shared/calendar.js on the server).
import React, { useEffect, useMemo, useState } from 'react'
import { ALGORITHMS } from '../../shared/registry.js'
import { Kicker, Icon } from '../components/ui.jsx'
import { EventForm, TYPE_LABEL } from './EventForm.jsx'

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const ACTION = { learn: 'Learn', practice: 'Practise', review: 'Review', quiz: 'Quiz', revise: 'Revise' }
export const nameOf = (id) => ALGORITHMS[id]?.name || id
const dayNum = (day) => Number(day.slice(8))
export function longDay(day) {
  const d = new Date(`${day}T00:00:00Z`)
  return `${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`
}
const shiftMonth = (month, n) => {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + n, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}
const href = (s) => (s.action === 'quiz' ? `#/practice/quiz/${s.algorithmId}` : `#/visualize/${s.algorithmId}`)

export function CalendarCard({ cal, focusDate, month, onMonth, busy, onSession, onReview, onSaveEvent, onRemoveEvent, icsUrl }) {
  const [selected, setSelected] = useState(null)
  const [editing, setEditing] = useState(null) // null | 'new' | event
  useEffect(() => {
    if (focusDate) setSelected(focusDate.day)
  }, [focusDate])
  const today = cal?.today
  const sel = selected && cal?.days.find((d) => d.day === selected) ? selected : today
  const selDay = useMemo(() => cal?.days.find((d) => d.day === sel) || null, [cal, sel])
  if (!cal) return null
  const [y, m] = cal.month.split('-').map(Number)

  return (
    <div className="card cal-card">
      <div className="card-h cal-head">
        <div className="cal-title">
          <Kicker>Your calendar</Kicker>
          <h2 className="cal-month">
            {MONTHS[m - 1]} {y}
          </h2>
        </div>
        <div className="row cal-nav">
          <button className="btn sm icon" aria-label="Previous month" onClick={() => onMonth(shiftMonth(cal.month, -1))} disabled={busy}>
            <Icon name="prev" size={12} />
          </button>
          <button className="btn sm" onClick={() => (onMonth(null), setSelected(today))} disabled={busy}>
            Today
          </button>
          <button className="btn sm icon" aria-label="Next month" onClick={() => onMonth(shiftMonth(cal.month, 1))} disabled={busy}>
            <Icon name="next" size={12} />
          </button>
          <button className="btn sm cyan" onClick={() => setEditing('new')}>
            + Important date
          </button>
          <a className="btn sm ghost" href={icsUrl} download="algometis-calendar.ics" title="Download for Google Calendar, Apple Calendar or Outlook">
            Export .ics
          </a>
        </div>
      </div>
      <div className="cal-legend tiny">
        <span>
          <i className="cal-dot ev-exam" /> Exam
        </span>
        <span>
          <i className="cal-dot ev-assignment" /> Deadline
        </span>
        <span>
          <i className="cal-dot ev-interview" /> Interview / contest
        </span>
        <span>
          <i className="cal-dot review" /> Review due
        </span>
        <span>
          <i className="cal-dot session" /> Study session
        </span>
        <span>
          <i className="cal-dot studyday" /> Your study days
        </span>
      </div>
      <div className="cal-body">
        <div className="cal-grid" role="grid" aria-label={`${MONTHS[m - 1]} ${y}`}>
          {DOW.map((d) => (
            <div key={d} className="cal-dow" role="columnheader">
              {d}
            </div>
          ))}
          {cal.days.map((d) => {
            const n = d.events.length + d.reviews.length + d.sessions.length
            const cls = ['cal-day', d.inMonth ? '' : 'out', d.isToday ? 'today' : '', d.day === sel ? 'sel' : '', d.studyDay ? 'study' : '', d.isPast ? 'past' : ''].filter(Boolean).join(' ')
            const label = `${longDay(d.day)}${n ? `: ${[d.events.length && `${d.events.length} important date${d.events.length > 1 ? 's' : ''}`, d.reviews.length && `${d.reviews.length} review${d.reviews.length > 1 ? 's' : ''}`, d.sessions.length && `${d.sessions.length} session${d.sessions.length > 1 ? 's' : ''}`].filter(Boolean).join(', ')}` : ''}`
            return (
              <button key={d.day} className={cls} onClick={() => setSelected(d.day)} aria-label={label} aria-pressed={d.day === sel} role="gridcell">
                <span className="cal-num">{dayNum(d.day)}</span>
                <span className="cal-items">
                  {d.events.map((e) => (
                    <span key={e.id || e.title} className={`cal-pill ev-${e.type}`} title={`${TYPE_LABEL[e.type]}: ${e.title}`}>
                      {e.title}
                    </span>
                  ))}
                  {d.reviews.map((r) => (
                    <span key={`r-${r.algorithmId}`} className={`cal-pill review${r.overdue ? ' overdue' : ''}`} title={`Review ${nameOf(r.algorithmId)}`}>
                      ↻ {nameOf(r.algorithmId)}
                    </span>
                  ))}
                  {d.sessions.map((s) => (
                    <span key={s.id} className={`cal-pill session${s.done ? ' done' : ''}`} title={`${ACTION[s.action]} ${nameOf(s.algorithmId)} (${s.minutes} min)`}>
                      {s.done ? '✓ ' : ''}
                      {nameOf(s.algorithmId)}
                    </span>
                  ))}
                </span>
                {n > 0 && <span className="cal-count" aria-hidden="true">{n}</span>}
              </button>
            )
          })}
        </div>

        <aside className="cal-side" aria-live="polite">
          {editing ? (
            <EventForm
              initial={editing === 'new' ? { date: sel >= today ? sel : today } : editing}
              today={today}
              busy={busy}
              onCancel={() => setEditing(null)}
              onSave={async (ev) => {
                const ok = await onSaveEvent(ev, editing === 'new' ? null : editing.id)
                if (ok) {
                  setEditing(null)
                  setSelected(ev.date)
                }
              }}
            />
          ) : (
            selDay && (
              <div className="stack-sm">
                <div>
                  <div className="cal-side-day">{longDay(selDay.day)}</div>
                  <div className="tiny subtle">
                    {selDay.isToday ? 'Today' : selDay.isPast ? 'Past day' : `In ${Math.round((Date.parse(selDay.day) - Date.parse(today)) / 86400000)} days`}
                    {selDay.studyDay ? ' · one of your study days' : ''}
                  </div>
                </div>
                {!selDay.events.length && !selDay.reviews.length && !selDay.sessions.length && <p className="muted small">Nothing planned{selDay.isPast ? '' : '. Add an important date, or press “Build my plan” to fill your study days'}.</p>}
                {selDay.events.map((e) => (
                  <div key={e.id || e.title} className={`cal-entry ev-${e.type}`}>
                    <div className="cal-entry-main">
                      <span className="chip">{TYPE_LABEL[e.type]}</span>
                      <strong>{e.title}</strong>
                      {e.topics?.length > 0 && <span className="tiny subtle">Topics: {e.topics.map(nameOf).join(', ')}</span>}
                      {e.note && <span className="tiny subtle">{e.note}</span>}
                    </div>
                    {e.id && (
                      <div className="row cal-entry-act">
                        <button className="btn sm ghost" onClick={() => setEditing(e)}>
                          Edit
                        </button>
                        <button className="btn sm ghost" onClick={() => onRemoveEvent(e.id)} disabled={busy} aria-label={`Remove ${e.title}`}>
                          Remove
                        </button>
                      </div>
                    )}
                  </div>
                ))}
                {selDay.reviews.map((r) => (
                  <div key={r.algorithmId} className="cal-entry review">
                    <div className="cal-entry-main">
                      <span className={`chip ${r.overdue ? 'warn' : ''}`}>{r.overdue ? 'Review overdue' : 'Review'}</span>
                      <a href={`#/visualize/${r.algorithmId}`}>{nameOf(r.algorithmId)}</a>
                    </div>
                    {selDay.day <= today && (
                      <div className="row cal-entry-act">
                        <button className="btn sm" onClick={() => onReview(r.algorithmId, 'done')} disabled={busy}>
                          Done
                        </button>
                        <button className="btn sm ghost" onClick={() => onReview(r.algorithmId, 'snooze')} disabled={busy}>
                          Tomorrow
                        </button>
                      </div>
                    )}
                  </div>
                ))}
                {selDay.sessions.map((s) => (
                  <label key={s.id} className={`cal-entry session${s.done ? ' done' : ''}`}>
                    <input type="checkbox" checked={s.done} disabled={busy} onChange={(e) => onSession(s.id, e.target.checked)} />
                    <span className="cal-entry-main">
                      <span>
                        <strong>
                          {ACTION[s.action]} {nameOf(s.algorithmId)}
                        </strong>{' '}
                        <span className="tiny subtle">· {s.minutes} min</span>
                      </span>
                      <span className="tiny subtle">{s.reason}</span>
                      <a className="tiny" href={href(s)}>
                        Open {s.action === 'quiz' ? 'the quiz' : 'the visualizer'} →
                      </a>
                    </span>
                  </label>
                ))}
                {!selDay.isPast && (
                  <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => setEditing('new')}>
                    + Add a date on this day
                  </button>
                )}
              </div>
            )
          )}
        </aside>
      </div>
    </div>
  )
}
