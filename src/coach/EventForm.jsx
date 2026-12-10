// v11: add or edit an important date (exam, assignment deadline, interview, contest, study day, other).
// Topics are optional: a whole category ("Graphs") or single algorithms. With topics, the Coach plans
// revision sessions for them before the day.
import React, { useState } from 'react'
import { ALGORITHMS, CATEGORIES } from '../../shared/registry.js'

export const TYPE_LABEL = { exam: 'Exam', assignment: 'Assignment', interview: 'Interview', contest: 'Contest', study: 'Study', other: 'Other' }
const TYPES = Object.keys(TYPE_LABEL)

export function EventForm({ initial = {}, today, busy, onSave, onCancel }) {
  const [title, setTitle] = useState(initial.title || '')
  const [date, setDate] = useState(initial.date || today)
  const [type, setType] = useState(initial.type || 'exam')
  const [topics, setTopics] = useState(initial.topics || [])
  const [note, setNote] = useState(initial.note || '')
  const [error, setError] = useState('')
  const toggle = (id) => setTopics((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id].slice(0, 8)))
  const submit = (e) => {
    e.preventDefault()
    if (!title.trim()) return setError('Give it a title, for example “DSA mid-sem”.')
    if (!date) return setError('Pick a date.')
    if (!initial.id && date < today) return setError('That date is in the past.')
    setError('')
    onSave({ title: title.trim(), date, type, topics, note: note.trim() })
  }
  return (
    <form className="stack-sm event-form" onSubmit={submit} aria-label={initial.id ? 'Edit important date' : 'Add an important date'}>
      <div className="cal-side-day">{initial.id ? 'Edit important date' : 'Add an important date'}</div>
      <label className="kicker" htmlFor="ev-title">
        Title
      </label>
      <input id="ev-title" className="text" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. DSA mid-sem exam" autoFocus />
      <div className="row" style={{ gap: 8 }}>
        <div className="stack-sm" style={{ flex: 1, minWidth: 140 }}>
          <label className="kicker" htmlFor="ev-date">
            Date
          </label>
          <input id="ev-date" className="text" type="date" value={date} min={initial.id ? undefined : today} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="stack-sm" style={{ flex: 1, minWidth: 140 }}>
          <label className="kicker" htmlFor="ev-type">
            Type
          </label>
          <select id="ev-type" className="text" value={type} onChange={(e) => setType(e.target.value)}>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <span className="kicker">Topics (optional)</span>
      <div className="row topic-chips" role="group" aria-label="Topics">
        {CATEGORIES.map((c) => (
          <button type="button" key={c.id} className={`chip${topics.includes(c.id) ? ' purple' : ''}`} aria-pressed={topics.includes(c.id)} onClick={() => toggle(c.id)}>
            {c.label}
          </button>
        ))}
      </div>
      <select className="text" value="" aria-label="Add one algorithm" onChange={(e) => e.target.value && toggle(e.target.value)}>
        <option value="">+ add one algorithm…</option>
        {Object.entries(ALGORITHMS)
          .filter(([id]) => !topics.includes(id))
          .map(([id, a]) => (
            <option key={id} value={id}>
              {a.name}
            </option>
          ))}
      </select>
      {topics.some((t) => ALGORITHMS[t]) && (
        <div className="row topic-chips">
          {topics
            .filter((t) => ALGORITHMS[t])
            .map((t) => (
              <button type="button" key={t} className="chip purple" onClick={() => toggle(t)} aria-label={`Remove ${ALGORITHMS[t].name}`}>
                {ALGORITHMS[t].name} ×
              </button>
            ))}
        </div>
      )}
      <label className="kicker" htmlFor="ev-note">
        Note (optional)
      </label>
      <input id="ev-note" className="text" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Room, syllabus, link…" />
      {error && <div className="banner warn small">{error}</div>}
      <div className="row" style={{ gap: 8 }}>
        <button className="btn cyan sm" type="submit" disabled={busy}>
          {initial.id ? 'Save changes' : 'Add to calendar'}
        </button>
        <button className="btn ghost sm" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}
