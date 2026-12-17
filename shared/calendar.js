// v11: the student's calendar. Pure functions, used by the server (Coach agent, calendar API), the
// tests and the evals. No I/O, no clock: "today" is always passed in.
//
// Days are calendar days written 'YYYY-MM-DD' in the student's own time zone (the browser sends its
// local "today"), so a date never shifts by one when the server runs in another zone. Arithmetic is
// done on UTC midnights, where every day is exactly 24 hours.
//
// What the calendar shows, per day:
//   event    an important date the student added (exam, assignment, interview, contest, study, other)
//   review   a spaced-repetition review that falls due that day (profile.reviews, set by Quiz/Coach)
//   session  a study session: the Coach plan's items spread over the student's study days, with
//            exam topics placed before their exam (buildSchedule below)

import { ALGORITHMS, CATEGORIES } from './registry.js'

export const EVENT_TYPES = ['exam', 'assignment', 'interview', 'contest', 'study', 'other']
export const LEVELS = ['beginner', 'intermediate', 'advanced']
export const LANGUAGES = ['javascript', 'python', 'c']
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const MAX_EVENTS = 100
const DAY_MS = 86400000
const CATEGORY_IDS = CATEGORIES.map((c) => c.id)

// ------------------------------------------------------------------ days

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
/** True for a real calendar day written YYYY-MM-DD (2026-02-30 is false). */
export function isDay(s) {
  const m = typeof s === 'string' && DAY_RE.exec(s)
  if (!m) return false
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3]
}
const toMs = (day) => Date.parse(`${day}T00:00:00Z`)
const fromMs = (ms) => new Date(ms).toISOString().slice(0, 10)
export const addDays = (day, n) => fromMs(toMs(day) + n * DAY_MS)
export const daysBetween = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY_MS)
/** 0 = Sunday … 6 = Saturday. */
export const weekday = (day) => new Date(toMs(day)).getUTCDay()
/** The server's own date (UTC) when the client did not send one. */
export const utcToday = (now = Date.now()) => fromMs(now)
/** The calendar day of an ISO timestamp, seen from `today`'s zone is not known: use the UTC day. */
export const dayOfIso = (iso) => (typeof iso === 'string' && iso.length >= 10 && isDay(iso.slice(0, 10)) ? iso.slice(0, 10) : null)
export function formatDay(day, { weekday: wd = true } = {}) {
  const d = new Date(toMs(day))
  return `${wd ? `${WEEKDAYS[d.getUTCDay()]} ` : ''}${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCFullYear()}`
}

const MONTH_WORDS = MONTHS.map((m) => m.toLowerCase())
function monthIndex(word) {
  const w = String(word).toLowerCase().replace(/\.$/, '')
  if (w.length < 3) return -1
  return MONTH_WORDS.findIndex((m) => m.startsWith(w) || (w === 'sept' && m === 'september'))
}
const DAY_WORDS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

/**
 * Find a date in free text, relative to `today`. Understands:
 *   2026-12-20 · 20/12/2026 · 20-12-2026 · 20 Dec (2026) · 20th December · Dec 20 · December 20th
 *   today · tomorrow · day after tomorrow · in 5 days · in 2 weeks · next Monday · on Friday · this Friday
 * A day and month without a year means the next such date on or after today.
 * Returns 'YYYY-MM-DD' or null.
 */
export function parseDay(text, today) {
  const t = ` ${String(text || '').toLowerCase()} `
  let m = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(t)
  if (m) return ymd(+m[1], +m[2], +m[3])
  m = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/.exec(t) // day/month/year (the format used in India and Europe)
  if (m) return ymd(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1])
  m = /\b(\d{1,2})(?:st|nd|rd|th)?(?:\s+of)?\s+([a-z]{3,9})\.?(?:,?\s+(\d{4}))?\b/.exec(t)
  if (m && monthIndex(m[2]) >= 0) return nextYmd(today, +m[1], monthIndex(m[2]) + 1, m[3] && +m[3])
  m = /\b((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/.exec(t)
  if (m && monthIndex(m[1]) >= 0) return nextYmd(today, +m[2], monthIndex(m[1]) + 1, m[3] && +m[3])
  if (/\bday after tomorrow\b/.test(t)) return addDays(today, 2)
  if (/\btomorrow\b/.test(t)) return addDays(today, 1)
  if (/\btoday\b|\btonight\b/.test(t)) return today
  m = /\bin\s+(\d{1,3}|a|one|two|three)\s+(day|days|week|weeks)\b/.exec(t)
  if (m) {
    const n = { a: 1, one: 1, two: 2, three: 3 }[m[1]] ?? +m[1]
    return addDays(today, m[2].startsWith('week') ? 7 * n : n)
  }
  m = /\b(next|this|on|coming)\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/.exec(t)
  if (m) {
    const target = DAY_WORDS.indexOf(m[2])
    let diff = (target - weekday(today) + 7) % 7
    if (m[1] === 'next' && diff === 0) diff = 7
    if (m[1] !== 'next' && m[1] !== 'this' && diff === 0) diff = 7
    return addDays(today, diff)
  }
  return null
}
function ymd(y, mo, d) {
  const s = `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  return isDay(s) ? s : null
}
function nextYmd(today, d, mo, y) {
  if (y) return ymd(y, mo, d)
  const year = +today.slice(0, 4)
  const same = ymd(year, mo, d)
  if (same && same >= today) return same
  return ymd(year + 1, mo, d)
}

// ------------------------------------------------------------------ profile preferences

export const DEFAULT_PREFS = Object.freeze({ goal: '', level: 'beginner', language: 'javascript', weeklyHours: 5, sessionMinutes: 45, studyDays: [1, 3, 5, 6], focus: [] })

/** Clean preferences (unknown or out-of-range values fall back to the defaults). */
export function normalizePrefs(raw = {}) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const days = Array.isArray(r.studyDays) ? [...new Set(r.studyDays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : null
  return {
    goal: typeof r.goal === 'string' ? r.goal.trim().slice(0, 200) : DEFAULT_PREFS.goal,
    level: LEVELS.includes(r.level) ? r.level : DEFAULT_PREFS.level,
    language: LANGUAGES.includes(r.language) ? r.language : DEFAULT_PREFS.language,
    weeklyHours: Number.isFinite(r.weeklyHours) ? Math.max(1, Math.min(40, Math.round(r.weeklyHours))) : DEFAULT_PREFS.weeklyHours,
    sessionMinutes: [25, 30, 45, 60, 90].includes(r.sessionMinutes) ? r.sessionMinutes : DEFAULT_PREFS.sessionMinutes,
    studyDays: days && days.length ? days : [...DEFAULT_PREFS.studyDays],
    focus: Array.isArray(r.focus) ? [...new Set(r.focus.filter((c) => CATEGORY_IDS.includes(c)))].slice(0, CATEGORY_IDS.length) : [],
  }
}

// ------------------------------------------------------------------ important dates

/** Topic ids an event can name: catalog algorithm ids or category ids. */
export const isTopic = (t) => typeof t === 'string' && (Object.hasOwn(ALGORITHMS, t) || CATEGORY_IDS.includes(t))

/** Clean one important date; null if it is not usable. */
export function normalizeEvent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const title = typeof raw.title === 'string' ? raw.title.trim().replace(/\s+/g, ' ').slice(0, 80) : ''
  if (!title || !isDay(raw.date)) return null
  return {
    id: typeof raw.id === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(raw.id) ? raw.id : null,
    title,
    date: raw.date,
    type: EVENT_TYPES.includes(raw.type) ? raw.type : 'other',
    topics: Array.isArray(raw.topics) ? [...new Set(raw.topics.filter(isTopic))].slice(0, 8) : [],
    note: typeof raw.note === 'string' ? raw.note.trim().slice(0, 300) : '',
    important: raw.important !== false,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : null,
  }
}

/** Guess the event type and topics from a sentence ("my DSA exam on graphs", "Dijkstra assignment"). */
export function guessEvent(text) {
  const t = String(text || '').toLowerCase()
  const type = /\b(exam(?:ination)?s?|tests?|mid[- ]?sems?|end[- ]?sems?|midterms?|finals?|vivas?)\b/.test(t) ? 'exam' : /\b(assignments?|homework|submissions?|deadlines?|projects?|lab)\b/.test(t) ? 'assignment' : /\binterview/.test(t) ? 'interview' : /\b(contest|hackathon|olympiad|codeforces|leetcode contest)\b/.test(t) ? 'contest' : /\b(study|revise|revision|practice)\b/.test(t) ? 'study' : 'other'
  const topics = []
  for (const [id, a] of Object.entries(ALGORITHMS)) {
    const name = a.name.toLowerCase().replace(/\s*\(.*\)$/, '')
    if (t.includes(name) || t.includes(id.replace(/_/g, ' '))) topics.push(id)
  }
  if (/\bbfs\b/.test(t) && !topics.includes('bfs')) topics.push('bfs')
  if (/\bdfs\b/.test(t) && !topics.includes('dfs')) topics.push('dfs')
  const cats = { graphs: /\bgraphs?\b|shortest path|spanning tree/, sorting: /\bsort(ing)?\b/, searching: /\bsearch(ing)?\b/, dp: /dynamic programming|\bdp\b/, greedy: /\bgreedy\b/ }
  for (const [c, re] of Object.entries(cats)) if (re.test(t)) topics.push(c)
  return { type, topics: topics.slice(0, 8) }
}

/** Algorithms an event covers: named algorithms, plus every algorithm of a named category. */
export function eventAlgorithms(ev) {
  const out = []
  for (const t of ev.topics || []) {
    if (Object.hasOwn(ALGORITHMS, t)) out.push(t)
    else for (const [id, a] of Object.entries(ALGORITHMS)) if (a.category === t) out.push(id)
  }
  return [...new Set(out)]
}

// ------------------------------------------------------------------ schedule

/**
 * Spread the Coach plan over the student's study days, from today for `horizonDays`.
 *   - capacity per study day = weeklyHours / study days per week, in sessions of sessionMinutes (1-3)
 *   - plan items are placed in order, one session each; a "learn" item also gets a practice session
 *     on the next free study day
 *   - for every upcoming exam/interview/contest with topics: one revision session per covered topic
 *     on the last study days before it (never on or after the event day)
 *   - an event that names a whole category revises only the algorithms of it the student already
 *     knows (`known`) or has in the plan; if there are none, the category's first two algorithms
 * Returns sessions sorted by day: { id, day, algorithmId, action, minutes, reason, forEvent? }.
 */
export function buildSchedule({ plan, prefs, events = [], today, horizonDays = 42, known = [] }) {
  const p = normalizePrefs(prefs)
  const perDay = Math.max(1, Math.min(3, Math.round((p.weeklyHours * 60) / p.studyDays.length / p.sessionMinutes)))
  const studyDays = []
  for (let i = 0; i < horizonDays; i++) {
    const d = addDays(today, i)
    if (p.studyDays.includes(weekday(d))) studyDays.push(d)
  }
  const load = new Map(studyDays.map((d) => [d, 0]))
  const sessions = []
  const place = (day, algorithmId, action, reason, forEvent) => {
    load.set(day, (load.get(day) || 0) + 1)
    sessions.push({ id: `${day}:${algorithmId}:${action}`, day, algorithmId, action, minutes: p.sessionMinutes, reason, ...(forEvent ? { forEvent } : {}) })
  }
  const firstFree = (from = today, before = null) => studyDays.find((d) => d >= from && (!before || d < before) && load.get(d) < perDay)

  // 1. exam revision first: it has a hard deadline
  const upcoming = events.filter((e) => e.date > today && e.date <= addDays(today, horizonDays) && ['exam', 'interview', 'contest'].includes(e.type)).sort((a, b) => a.date.localeCompare(b.date))
  for (const ev of upcoming) {
    const planned = (plan?.items || []).map((i) => i.algorithmId)
    const named = ev.topics.filter((t) => Object.hasOwn(ALGORITHMS, t))
    const fromCategories = []
    for (const cat of ev.topics.filter((t) => CATEGORY_IDS.includes(t))) {
      const inCat = Object.keys(ALGORITHMS).filter((id) => ALGORITHMS[id].category === cat)
      const mine = inCat.filter((id) => known.includes(id) || planned.includes(id))
      fromCategories.push(...(mine.length ? mine : inCat.slice(0, 2)))
    }
    // named algorithms first, then the category's known or planned ones; at most 4 revision sessions
    const chosen = [...named, ...fromCategories].filter((a, i, arr) => arr.indexOf(a) === i).slice(0, 4)
    const slots = studyDays.filter((d) => d < ev.date && d >= today).reverse() // latest first
    for (const a of chosen) {
      const day = slots.find((d) => load.get(d) < perDay)
      if (day) place(day, a, 'revise', `Revision before ${ev.title} (${formatDay(ev.date, { weekday: false })}).`, ev.id || ev.title)
    }
  }
  // 2. the plan, in order. A topic an upcoming exam covers is placed before that exam when there is room.
  const deadline = new Map()
  for (const ev of upcoming) for (const a of eventAlgorithms(ev)) if (!deadline.has(a)) deadline.set(a, ev.date)
  let cursor = today
  for (const it of plan?.items || []) {
    const by = deadline.get(it.algorithmId)
    const day = (by && firstFree(cursor, by)) || (by && firstFree(today, by)) || firstFree(cursor)
    if (!day) break
    place(day, it.algorithmId, it.action, it.reason)
    if (day > cursor) cursor = day
    if (it.action === 'learn') {
      const next = (by && firstFree(addDays(day, 1), by)) || (!by && firstFree(addDays(day, 1)))
      if (next) place(next, it.algorithmId, 'practice', 'Practise what you learned in the previous session.')
    }
  }
  return sessions.sort((a, b) => a.day.localeCompare(b.day) || a.algorithmId.localeCompare(b.algorithmId))
}

// ------------------------------------------------------------------ the month view

/** Reviews as calendar items: { day, algorithmId, interval, lastResult, overdue }. */
export function reviewItems(reviews, today) {
  const out = []
  for (const [algorithmId, r] of Object.entries(reviews && typeof reviews === 'object' ? reviews : {})) {
    const day = dayOfIso(r?.due)
    if (!day || !Object.hasOwn(ALGORITHMS, algorithmId)) continue
    out.push({ day, algorithmId, interval: r.interval ?? null, lastResult: r.lastResult ?? null, source: r.source ?? null, overdue: day < today })
  }
  return out.sort((a, b) => a.day.localeCompare(b.day))
}

/**
 * Everything the calendar page needs, from one profile.
 * @param profile  the stored profile (prefs, events, reviews, plan, done, studied, quiz)
 * @param month    'YYYY-MM' (default: today's month)
 */
export function calendarView(profile, { today, month } = {}) {
  const prefs = normalizePrefs(profile?.prefs)
  const events = (profile?.events || []).map(normalizeEvent).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date))
  const done = profile?.done && typeof profile.done === 'object' ? profile.done : {}
  const known = [...Object.keys(profile?.studied || {}), ...Object.keys(profile?.quiz || {})]
  const sessions = buildSchedule({ plan: profile?.plan, prefs, events, today, known }).map((s) => ({ ...s, done: !!done[s.id] }))
  const reviews = reviewItems(profile?.reviews, today)
  const mon = /^\d{4}-\d{2}$/.test(month || '') && isDay(`${month}-01`) ? month : today.slice(0, 7)
  const first = `${mon}-01`
  const gridStart = addDays(first, -((weekday(first) + 6) % 7)) // weeks start on Monday
  const days = []
  for (let i = 0; i < 42; i++) {
    const day = addDays(gridStart, i)
    if (i >= 35 && day.slice(0, 7) !== mon) break
    days.push({
      day,
      inMonth: day.slice(0, 7) === mon,
      isToday: day === today,
      isPast: day < today,
      studyDay: prefs.studyDays.includes(weekday(day)),
      events: events.filter((e) => e.date === day),
      reviews: reviews.filter((r) => r.day === day),
      sessions: sessions.filter((s) => s.day === day),
    })
  }
  const pendingReviews = reviews.filter((r) => r.day <= today)
  const upcomingEvents = events.filter((e) => e.date >= today)
  const next = upcomingEvents[0] || null
  return {
    today,
    month: mon,
    prefs,
    days,
    events,
    sessions,
    reviews,
    pending: {
      overdue: pendingReviews.filter((r) => r.day < today),
      today: pendingReviews.filter((r) => r.day === today),
      upcoming: reviews.filter((r) => r.day > today).slice(0, 6),
      sessionsToday: sessions.filter((s) => s.day === today),
    },
    nextEvent: next ? { ...next, inDays: daysBetween(today, next.date) } : null,
    upcomingEvents: upcomingEvents.slice(0, 8).map((e) => ({ ...e, inDays: daysBetween(today, e.date) })),
  }
}

// ------------------------------------------------------------------ progress (for the profile card)

/** Days with any recorded activity (studied, quiz answers, sessions done, reviews done). */
export function activityDays(profile) {
  const s = new Set()
  for (const v of Object.values(profile?.studied || {})) if (dayOfIso(v?.last)) s.add(dayOfIso(v.last))
  for (const q of profile?.quizHistory || []) if (dayOfIso(q?.at)) s.add(dayOfIso(q.at))
  for (const [k, v] of Object.entries(profile?.done || {})) if (v && isDay(k.slice(0, 10))) s.add(k.slice(0, 10))
  for (const d of profile?.activity || []) if (isDay(d)) s.add(d)
  return [...s].sort()
}

/** Consecutive active days ending today (or yesterday, so a streak is not lost before today's work). */
export function streak(profile, today) {
  const days = new Set(activityDays(profile))
  let d = days.has(today) ? today : addDays(today, -1)
  let n = 0
  while (days.has(d)) {
    n++
    d = addDays(d, -1)
  }
  return n
}

export function progressSummary(profile, today) {
  const studied = Object.keys(profile?.studied || {}).filter((k) => Object.hasOwn(ALGORITHMS, k))
  const quiz = Object.values(profile?.quiz || {})
  const answered = quiz.reduce((a, q) => a + (q.total || 0), 0)
  const correct = quiz.reduce((a, q) => a + (q.correct || 0), 0)
  const byCategory = Object.fromEntries(CATEGORIES.map((c) => [c.id, { label: c.label || c.name || c.id, total: 0, studied: 0 }]))
  for (const [id, a] of Object.entries(ALGORITHMS)) {
    if (!byCategory[a.category]) continue
    byCategory[a.category].total++
    if (studied.includes(id)) byCategory[a.category].studied++
  }
  return {
    studied: studied.length,
    catalog: Object.keys(ALGORITHMS).length,
    quizAnswers: answered,
    quizAccuracy: answered ? Math.round((100 * correct) / answered) : null,
    streak: streak(profile, today),
    activeDays: activityDays(profile).length,
    byCategory,
  }
}

// ------------------------------------------------------------------ export (.ics)

const icsEscape = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
const icsDay = (day) => day.replace(/-/g, '')
/** Fold long lines at 75 octets as RFC 5545 asks (approximated by characters). */
const fold = (line) => (line.length <= 74 ? line : line.match(/.{1,74}/g).join('\r\n '))

/** An iCalendar file of the student's important dates, reviews and study sessions (all-day entries). */
export function toIcs(view, { name = 'AlgoMetis study plan', stamp = '20260101T000000Z' } = {}) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//AlgoMetis//Study calendar//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${icsEscape(name)}`]
  const add = (uid, day, summary, description) => {
    lines.push('BEGIN:VEVENT', `UID:${uid}@algometis`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${icsDay(day)}`, `DTEND;VALUE=DATE:${icsDay(addDays(day, 1))}`, fold(`SUMMARY:${icsEscape(summary)}`))
    if (description) lines.push(fold(`DESCRIPTION:${icsEscape(description)}`))
    lines.push('END:VEVENT')
  }
  const nm = (id) => ALGORITHMS[id]?.name || CATEGORIES.find((c) => c.id === id)?.label || id
  for (const e of view.events) add(`event-${e.id || icsDay(e.date)}`, e.date, `${e.type === 'other' ? '' : `${e.type[0].toUpperCase()}${e.type.slice(1)}: `}${e.title}`, [e.topics.length ? `Topics: ${e.topics.map(nm).join(', ')}` : '', e.note].filter(Boolean).join('\n'))
  for (const r of view.reviews) add(`review-${r.algorithmId}-${icsDay(r.day)}`, r.day, `Review: ${nm(r.algorithmId)}`, 'Spaced-repetition review (AlgoMetis).')
  for (const s of view.sessions) add(`session-${s.id.replace(/[^A-Za-z0-9-]/g, '-')}`, s.day, `${s.action[0].toUpperCase()}${s.action.slice(1)}: ${nm(s.algorithmId)} (${s.minutes} min)`, s.reason)
  lines.push('END:VCALENDAR')
  return lines.join('\r\n') + '\r\n'
}
