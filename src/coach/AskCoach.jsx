// v11: "Ask your Coach". Any question goes to the Supervisor agent with the Coach page as context:
// questions about the student's own study (today, this week, reviews, exams, progress, adding or
// removing a date) go to the Coach; algorithm questions and problems go to Solve, Tutor or Quiz.
// When the Coach changes the calendar (adds a date, marks a review), the page reloads it.
import React, { useEffect, useRef, useState } from 'react'
import { api } from '../api.js'
import { Kicker } from '../components/ui.jsx'
import { Sources } from '../components/Sources.jsx'

const PROMPTS = ['What should I do today?', 'What is my plan for this week?', 'Which reviews are pending?', 'When is my next exam?', 'Add my DSA exam on 20 Dec', 'How am I doing?']
const WHO = { coach: 'Coach', solve: 'Solve agent', tutor: 'Tutor', quiz: 'Quiz agent', code_review: 'Code Review' }

export function AskCoach({ name, onChanged }) {
  const [messages, setMessages] = useState([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [threadId, setThreadId] = useState(null)
  const log = useRef(null)
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [messages, busy])

  const send = async (msg) => {
    const m = String(msg ?? text).trim()
    if (!m || busy) return
    setText('')
    setMessages((xs) => [...xs, { me: true, text: m }])
    setBusy(true)
    try {
      const r = await api.askCoach(m, threadId)
      // a paused conversation (a clarifying question) continues on the same thread
      // v13: the same thread for the whole chat, so the Coach remembers the last few turns
      setThreadId(r.threadId || threadId)
      const agents = (r.handoffs || []).map((h) => WHO[h.agent] || h.agent)
      const coach = r.results?.coach
      setMessages((xs) => [...xs, { me: false, eventDate: coach?.eventDate, text: r.message || 'Done.', who: agents.length ? agents.join(' → ') : 'Coach', algo: r.recommendation?.algorithmId || null, sources: r.sources || [] }])
      if (coach?.wrote?.length || coach?.eventDate) onChanged?.(coach.eventDate)
    } catch (e) {
      setMessages((xs) => [...xs, { me: false, text: `Sorry, that did not work: ${e.message}`, who: 'Coach' }])
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card ask-coach">
      <div className="card-h">
        <div>
          <Kicker>Ask your Coach</Kicker>
          <div className="tiny subtle" style={{ marginTop: 4 }}>
            Your schedule, reviews, exams and progress, or any algorithm question.
          </div>
        </div>
      </div>
      <div className="chat-log ask-log" ref={log} aria-live="polite">
        {!messages.length && (
          <div className="bubble agent">
            <span className="who">Coach</span>
            {`Hi${name ? ` ${name}` : ''}! Ask me what to study today, what is pending, or tell me “I have exams on 4th Jan”. I’ll add the date and ask what you’d like to revise.`}
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`bubble ${m.me ? 'me' : 'agent'}`}>
            {!m.me && <span className="who">{m.who}</span>}
            {m.text}
            {!m.me && <Sources items={m.sources} />}
            {m.eventDate && <div><button className="btn sm" onClick={() => onChanged?.(m.eventDate, true)}>View in calendar</button></div>}
            {m.algo && (
              <div style={{ marginTop: 8 }}>
                <a className="btn sm" href={`#/visualize/${m.algo}`}>
                  Watch it run
                </a>
              </div>
            )}
          </div>
        ))}
        {busy && (
          <div className="bubble agent">
            <span className="who">Coach</span>
            <span className="spinner" /> Thinking…
          </div>
        )}
      </div>
      <div className="ask-prompts row">
        {PROMPTS.map((p) => (
          <button key={p} className="chip" onClick={() => send(p)} disabled={busy}>
            {p}
          </button>
        ))}
      </div>
      <form
        className="chat-input"
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
      >
        <textarea
          className="text"
          aria-label="Ask your Coach"
          value={text}
          maxLength={2000}
          rows={1}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send()
            }
          }}
          placeholder="e.g. what should I revise before my exam?"
        />
        <button className="btn cyan" type="submit" disabled={busy || !text.trim()}>
          Ask
        </button>
      </form>
    </div>
  )
}
