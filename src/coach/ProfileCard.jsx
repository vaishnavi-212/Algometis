// v11: the student's profile. What they tell the Coach (name, goal, level, focus areas, study days,
// weekly hours, session length, code language) personalises the plan and the calendar; the
// progress tiles come from their history (GET /api/profile/:id → progress).
import React, { useEffect, useState } from 'react'
import { CATEGORIES } from '../../shared/registry.js'
import { Kicker } from '../components/ui.jsx'

const DAYS = [
  [1, 'Mon'],
  [2, 'Tue'],
  [3, 'Wed'],
  [4, 'Thu'],
  [5, 'Fri'],
  [6, 'Sat'],
  [0, 'Sun'],
]
const LEVELS = [
  ['beginner', 'Beginner'],
  ['intermediate', 'Intermediate'],
  ['advanced', 'Advanced'],
]
const LANGS = [
  ['javascript', 'JavaScript'],
  ['python', 'Python'],
  ['c', 'C'],
]

export function ProfileCard({ name, prefs, progress, busy, onSave }) {
  const [edit, setEdit] = useState(false)
  const [form, setForm] = useState(null)
  useEffect(() => {
    if (prefs) setForm({ name: name || '', ...prefs })
  }, [name, prefs])
  if (!form) return null
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }))
  const toggleDay = (d) => set('studyDays', form.studyDays.includes(d) ? form.studyDays.filter((x) => x !== d) : [...form.studyDays, d].sort())
  const toggleFocus = (c) => set('focus', form.focus.includes(c) ? form.focus.filter((x) => x !== c) : [...form.focus, c])
  const perWeek = form.studyDays.length
  const sessionsPerDay = Math.max(1, Math.min(3, Math.round((form.weeklyHours * 60) / Math.max(1, perWeek) / form.sessionMinutes)))

  const save = async () => {
    if (!form.studyDays.length) return
    const ok = await onSave({ name: form.name.trim(), goal: form.goal.trim(), level: form.level, language: form.language, weeklyHours: Number(form.weeklyHours), sessionMinutes: Number(form.sessionMinutes), studyDays: form.studyDays, focus: form.focus })
    if (ok) setEdit(false)
  }

  return (
    <div className="card profile-card">
      <div className="card-h">
        <div className="profile-avatar" aria-hidden="true">
          {(name || 'You').trim().charAt(0).toUpperCase()}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Kicker>Your profile</Kicker>
          <div className="profile-name">{name || 'Add your name'}</div>
          <div className="tiny subtle">
            {LEVELS.find((l) => l[0] === prefs.level)?.[1]} · {prefs.weeklyHours} h a week · {DAYS.filter(([d]) => prefs.studyDays.includes(d)).map(([, l]) => l).join(', ')}
          </div>
        </div>
        {!edit && (
          <button className="btn sm" onClick={() => setEdit(true)}>
            Edit
          </button>
        )}
      </div>
      <div className="card-b stack-sm">
        {progress && (
          <div className="tiles profile-tiles">
            <div className="tile">
              <div className="t">Streak</div>
              <div className="v">{progress.streak ? `${progress.streak} day${progress.streak === 1 ? '' : 's'}` : '—'}</div>
            </div>
            <div className="tile">
              <div className="t">Studied</div>
              <div className="v">
                {progress.studied}/{progress.catalog}
              </div>
            </div>
            <div className="tile">
              <div className="t">Quiz accuracy</div>
              <div className="v">{progress.quizAccuracy === null ? '—' : `${progress.quizAccuracy}%`}</div>
            </div>
          </div>
        )}
        {progress && (
          <div className="cat-progress" aria-label="Progress by category">
            {Object.entries(progress.byCategory).map(([id, c]) => (
              <div key={id} className="cat-row" style={{ '--cat': `var(--cat-${id === 'dp' ? 'dp' : id})` }}>
                <span className="tiny">{c.label}</span>
                <span className="cat-bar">
                  <i style={{ width: `${c.total ? Math.round((100 * c.studied) / c.total) : 0}%` }} />
                </span>
                <span className="tiny subtle mono">
                  {c.studied}/{c.total}
                </span>
              </div>
            ))}
          </div>
        )}
        {prefs.goal && !edit && (
          <p className="small" style={{ margin: 0 }}>
            <span className="subtle">Goal: </span>
            {prefs.goal}
          </p>
        )}
        {prefs.focus.length > 0 && !edit && (
          <div className="row" style={{ gap: 6 }}>
            {prefs.focus.map((f) => (
              <span key={f} className="chip purple">
                {CATEGORIES.find((c) => c.id === f)?.label || f}
              </span>
            ))}
          </div>
        )}

        {edit && (
          <form
            className="stack-sm profile-form"
            onSubmit={(e) => {
              e.preventDefault()
              save()
            }}
          >
            <label className="kicker" htmlFor="pf-name">
              Name
            </label>
            <input id="pf-name" className="text" value={form.name} maxLength={40} onChange={(e) => set('name', e.target.value)} placeholder="What should the Coach call you?" />
            <label className="kicker" htmlFor="pf-goal">
              Goal
            </label>
            <input id="pf-goal" className="text" value={form.goal} maxLength={200} onChange={(e) => set('goal', e.target.value)} placeholder="e.g. placement interviews in March" />
            <span className="kicker">Level</span>
            <div className="seg" role="group" aria-label="Level">
              {LEVELS.map(([v, l]) => (
                <button type="button" key={v} className={form.level === v ? 'on' : ''} aria-pressed={form.level === v} onClick={() => set('level', v)}>
                  {l}
                </button>
              ))}
            </div>
            <span className="kicker">Focus areas</span>
            <div className="row topic-chips" role="group" aria-label="Focus areas">
              {CATEGORIES.map((c) => (
                <button type="button" key={c.id} className={`chip${form.focus.includes(c.id) ? ' purple' : ''}`} aria-pressed={form.focus.includes(c.id)} onClick={() => toggleFocus(c.id)}>
                  {c.label}
                </button>
              ))}
            </div>
            <span className="kicker">Study days</span>
            <div className="seg" role="group" aria-label="Study days">
              {DAYS.map(([d, l]) => (
                <button type="button" key={d} className={form.studyDays.includes(d) ? 'on' : ''} aria-pressed={form.studyDays.includes(d)} onClick={() => toggleDay(d)}>
                  {l}
                </button>
              ))}
            </div>
            <div className="row" style={{ gap: 8 }}>
              <div className="stack-sm" style={{ flex: 1, minWidth: 120 }}>
                <label className="kicker" htmlFor="pf-hours">
                  Hours a week: {form.weeklyHours}
                </label>
                <input id="pf-hours" type="range" min={1} max={40} value={form.weeklyHours} onChange={(e) => set('weeklyHours', Number(e.target.value))} />
              </div>
              <div className="stack-sm" style={{ flex: 1, minWidth: 120 }}>
                <label className="kicker" htmlFor="pf-session">
                  Session length
                </label>
                <select id="pf-session" className="text" value={form.sessionMinutes} onChange={(e) => set('sessionMinutes', Number(e.target.value))}>
                  {[25, 30, 45, 60, 90].map((m) => (
                    <option key={m} value={m}>
                      {m} minutes
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <span className="kicker">Code language</span>
            <div className="seg" role="group" aria-label="Code language">
              {LANGS.map(([v, l]) => (
                <button type="button" key={v} className={form.language === v ? 'on' : ''} aria-pressed={form.language === v} onClick={() => set('language', v)}>
                  {l}
                </button>
              ))}
            </div>
            <p className="tiny subtle" style={{ margin: 0 }}>
              {form.studyDays.length ? `About ${sessionsPerDay} session${sessionsPerDay === 1 ? '' : 's'} of ${form.sessionMinutes} min on each study day.` : 'Pick at least one study day.'}
              {form.language === 'c' ? ' The visualizer shows JavaScript or Python; C is used by Code Review.' : ''}
            </p>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn cyan sm" type="submit" disabled={busy || !form.studyDays.length}>
                Save profile
              </button>
              <button
                className="btn ghost sm"
                type="button"
                onClick={() => {
                  setForm({ name: name || '', ...prefs })
                  setEdit(false)
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
