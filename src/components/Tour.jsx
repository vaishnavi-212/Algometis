// v10: a short, dismissible first-visit tour. It is shown once (until "Skip" or "Done"), never blocks the
// page (no overlay, no focus trap) and closes with Escape. The flag lives in localStorage.
import React, { useEffect, useState } from 'react'
import { Icon } from './ui.jsx'

const KEY = 'algometis.tourDone'
export const STEPS = [
  { title: 'Welcome to AlgoMetis', text: 'A team of AI agents helps you pick, understand and practise algorithms. Everything works offline; API keys only make the answers smarter.', href: null },
  { title: 'AI Mentor', text: 'Describe a real problem. The Supervisor hands it to the Solve agent, and you can watch every tool call and critic check live.', href: '#/mentor' },
  { title: 'Code Review', text: 'Paste your C code. The Code Review agent picks its own tools, explains the result, and never compiles or runs your code.', href: '#/code-review' },
  { title: 'Coach and quizzes', text: 'The Coach plans your next topics with spaced reviews. Quizzes are built from real algorithm runs and feed your plan.', href: '#/coach' },
]

function seen() {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return true // no storage: do not nag on every visit
  }
}

export function FirstVisitTour() {
  const [open, setOpen] = useState(() => !seen())
  const [i, setI] = useState(0)
  const close = () => {
    try {
      localStorage.setItem(KEY, '1')
    } catch {
      /* storage unavailable */
    }
    setOpen(false)
  }
  useEffect(() => {
    if (!open) return undefined
    const esc = (e) => e.key === 'Escape' && close()
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [open])
  if (!open) return null
  const s = STEPS[i]
  const last = i === STEPS.length - 1
  return (
    <div className="tour" role="dialog" aria-modal="false" aria-labelledby="tour-title">
      <div className="row" style={{ gap: 8 }}>
        <span className="tiny subtle">
          {i + 1} / {STEPS.length}
        </span>
        <span className="grow" />
        <button className="icon-btn" onClick={close} aria-label="Close the tour" title="Close">
          <Icon name="x" size={14} />
        </button>
      </div>
      <h2 id="tour-title" className="tour-title">
        {s.title}
      </h2>
      <p className="small muted">{s.text}</p>
      <div className="row" style={{ gap: 8 }}>
        {s.href && (
          <a className="btn sm ghost" href={s.href}>
            Open
          </a>
        )}
        <span className="grow" />
        {i > 0 && (
          <button className="btn sm ghost" onClick={() => setI(i - 1)}>
            Back
          </button>
        )}
        {i === 0 && (
          <button className="btn sm ghost" onClick={close}>
            Skip
          </button>
        )}
        <button className="btn sm cyan" onClick={() => (last ? close() : setI(i + 1))}>
          {last ? 'Done' : 'Next'}
        </button>
      </div>
    </div>
  )
}
