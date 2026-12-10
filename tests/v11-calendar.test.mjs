// v11: the student's calendar (shared/calendar.js): dates, preferences, important dates, the study
// schedule, the month view, progress and the .ics export. Pure functions: no clock, no I/O.
import test from 'node:test'
import assert from 'node:assert/strict'
import { isDay, addDays, daysBetween, weekday, parseDay, normalizePrefs, normalizeEvent, guessEvent, eventAlgorithms, buildSchedule, calendarView, reviewItems, streak, progressSummary, toIcs, DEFAULT_PREFS, MAX_EVENTS } from '../shared/calendar.js'
import { ALGORITHMS } from '../shared/registry.js'

const TODAY = '2026-12-10' // a Thursday

test('days: validation, arithmetic across months and years, weekdays', () => {
  assert.equal(isDay('2026-02-28'), true)
  assert.equal(isDay('2026-02-29'), false, 'not a leap year')
  assert.equal(isDay('2028-02-29'), true)
  assert.equal(isDay('2026-13-01'), false)
  assert.equal(isDay('20-12-2026'), false)
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
  assert.equal(addDays('2026-03-01', -1), '2026-02-28')
  assert.equal(daysBetween('2026-12-10', '2027-01-09'), 30)
  assert.equal(weekday(TODAY), 4)
})

test('parseDay understands the ways students write dates', () => {
  const cases = {
    'DSA exam on 20 Dec': '2026-12-20',
    'due 2026-12-18': '2026-12-18',
    'interview 05/01/2027': '2027-01-05', // day/month/year
    'viva 5-1-27': '2027-01-05',
    'test next monday': '2026-12-14',
    'on friday': '2026-12-11',
    'quiz tomorrow': '2026-12-11',
    'day after tomorrow': '2026-12-12',
    'exam in 2 weeks': '2026-12-24',
    'in 3 days': '2026-12-13',
    'Dec 31st': '2026-12-31',
    '20th of December': '2026-12-20',
    'March 3': '2027-03-03', // already past this year → next year
    '5 Jan': '2027-01-05',
    '10 Dec': '2026-12-10', // today counts as upcoming
    '31 Feb': null,
    'no date here': null,
  }
  for (const [text, want] of Object.entries(cases)) assert.equal(parseDay(text, TODAY), want, text)
})

test('preferences are normalised: unknown values fall back, ranges are clamped', () => {
  assert.deepEqual(normalizePrefs(undefined), { ...DEFAULT_PREFS, studyDays: [...DEFAULT_PREFS.studyDays], focus: [] })
  const p = normalizePrefs({ level: 'god', language: 'rust', weeklyHours: 99, sessionMinutes: 17, studyDays: [6, 1, 1, 9], focus: ['graphs', 'nope'], goal: '  interviews  ' })
  assert.equal(p.level, 'beginner')
  assert.equal(p.language, 'javascript')
  assert.equal(p.weeklyHours, 40)
  assert.equal(p.sessionMinutes, 45)
  assert.deepEqual(p.studyDays, [1, 6])
  assert.deepEqual(p.focus, ['graphs'])
  assert.equal(p.goal, 'interviews')
  assert.deepEqual(normalizePrefs({ studyDays: [] }).studyDays, DEFAULT_PREFS.studyDays, 'no study days → default')
})

test('important dates: validation, topics, type guessing', () => {
  assert.equal(normalizeEvent({ title: 'x', date: '2026-02-30' }), null)
  assert.equal(normalizeEvent({ title: '   ', date: TODAY }), null)
  const e = normalizeEvent({ title: '  DSA   exam ', date: '2026-12-20', type: 'party', topics: ['graphs', 'dijkstra', 'not_a_topic', 'graphs'] })
  assert.equal(e.title, 'DSA exam')
  assert.equal(e.type, 'other')
  assert.deepEqual(e.topics, ['graphs', 'dijkstra'])
  assert.ok(eventAlgorithms(e).includes('prim') && eventAlgorithms(e).includes('dijkstra'))
  assert.deepEqual(guessEvent('My DSA exam on graphs and Dijkstra'), { type: 'exam', topics: ['dijkstra', 'graphs'] })
  assert.equal(guessEvent('DBMS assignment submission').type, 'assignment')
  assert.equal(guessEvent('Google interview').type, 'interview')
  assert.equal(MAX_EVENTS, 100)
})

test('schedule: sessions only on study days, within capacity, exam revision strictly before the exam', () => {
  const plan = { items: [{ algorithmId: 'bfs', action: 'learn', reason: 'r' }, { algorithmId: 'dijkstra', action: 'learn', reason: 'r' }, { algorithmId: 'merge_sort', action: 'review', reason: 'r' }] }
  const prefs = { studyDays: [1, 3, 5], weeklyHours: 3, sessionMinutes: 60 } // 1 session per study day
  const events = [normalizeEvent({ id: 'ex01', title: 'Mid-sem', date: '2026-12-21', type: 'exam', topics: ['dijkstra'] })]
  const s = buildSchedule({ plan, prefs, events, today: TODAY })
  assert.ok(s.length >= 4)
  for (const x of s) assert.ok([1, 3, 5].includes(weekday(x.day)), `${x.day} is a study day`)
  const perDay = new Map()
  for (const x of s) perDay.set(x.day, (perDay.get(x.day) || 0) + 1)
  assert.ok([...perDay.values()].every((n) => n <= 1), 'capacity: one 60-min session per day at 3 h a week')
  const rev = s.filter((x) => x.action === 'revise')
  assert.deepEqual(rev.map((x) => x.algorithmId), ['dijkstra'])
  assert.ok(rev[0].day < '2026-12-21' && rev[0].forEvent === 'ex01')
  assert.equal(s.find((x) => x.algorithmId === 'bfs' && x.action === 'learn').day, '2026-12-11', 'first plan item on the first free study day (Fri)')
  assert.ok(s.some((x) => x.algorithmId === 'bfs' && x.action === 'practice'), 'a learn item gets a practice session')
  assert.ok(s.filter((x) => x.algorithmId === 'dijkstra').every((x) => x.day < '2026-12-21'), 'everything about an exam topic happens before the exam')
})

test('schedule: a category exam revises only what the student knows or plans (never an unseen advanced topic)', () => {
  const events = [normalizeEvent({ id: 'g', title: 'Graphs test', date: '2026-12-17', type: 'exam', topics: ['graphs'] })]
  const s = buildSchedule({ plan: null, prefs: {}, events, today: TODAY, known: ['bfs', 'dijkstra'] })
  assert.deepEqual(s.filter((x) => x.action === 'revise').map((x) => x.algorithmId).sort(), ['bfs', 'dijkstra'])
  const none = buildSchedule({ plan: null, prefs: {}, events, today: TODAY })
  assert.equal(none.filter((x) => x.action === 'revise').length, 2, 'nothing known: the category’s first two algorithms')
  assert.ok(!none.some((x) => x.algorithmId === 'astar'))
})

test('month view: Monday-first grid, today, pending reviews, next event', () => {
  const profile = {
    prefs: { studyDays: [1, 4] },
    events: [{ id: 'e1', title: 'OS exam', date: '2026-12-22', type: 'exam' }, { id: 'e0', title: 'Old', date: '2026-11-01', type: 'other' }],
    reviews: { bfs: { due: '2026-12-08T09:00:00.000Z', interval: 3 }, lcs: { due: '2026-12-10T09:00:00.000Z', interval: 1 }, dfs: { due: '2026-12-15T09:00:00.000Z', interval: 7 }, not_real: { due: '2026-12-10T00:00:00Z' } },
    plan: { items: [{ algorithmId: 'dfs', action: 'learn', reason: 'r' }] },
    done: { '2026-12-10:dfs:learn': '2026-12-10T10:00:00Z' },
  }
  const v = calendarView(profile, { today: TODAY })
  assert.equal(v.month, '2026-12')
  assert.equal(v.days[0].day, '2026-11-30', 'the grid starts on a Monday')
  assert.equal(weekday(v.days[0].day), 1)
  assert.equal(v.days.length % 7, 0)
  assert.equal(v.days.filter((d) => d.isToday).length, 1)
  assert.deepEqual(v.pending.overdue.map((r) => r.algorithmId), ['bfs'])
  assert.deepEqual(v.pending.today.map((r) => r.algorithmId), ['lcs'])
  assert.ok(!v.reviews.some((r) => r.algorithmId === 'not_real'), 'unknown algorithms are skipped')
  assert.equal(v.nextEvent.title, 'OS exam')
  assert.equal(v.nextEvent.inDays, 12)
  assert.equal(v.sessions.find((s) => s.id === '2026-12-10:dfs:learn').done, true)
  assert.equal(calendarView(profile, { today: TODAY, month: '2027-02' }).days[0].day, '2027-02-01', 'Feb 2027 starts on a Monday')
  assert.equal(calendarView(profile, { today: TODAY, month: 'nope' }).month, '2026-12')
  assert.equal(reviewItems(null, TODAY).length, 0)
})

test('progress: streak counts consecutive active days ending today or yesterday', () => {
  const p = { studied: { bfs: { count: 1, last: '2026-12-09T08:00:00Z' } }, activity: ['2026-12-08', '2026-12-07'], quiz: { bfs: { correct: 3, total: 4 } } }
  assert.equal(streak(p, TODAY), 3, '7, 8, 9 (today not yet)')
  assert.equal(streak({ ...p, activity: [...p.activity, TODAY] }, TODAY), 4)
  assert.equal(streak({ activity: ['2026-12-01'] }, TODAY), 0)
  const s = progressSummary(p, TODAY)
  assert.equal(s.studied, 1)
  assert.equal(s.catalog, Object.keys(ALGORITHMS).length)
  assert.equal(s.quizAccuracy, 75)
  assert.equal(s.byCategory.graphs.studied, 1)
})

test('.ics export: valid structure, all-day entries, escaped text, CRLF line ends', () => {
  const v = calendarView({ events: [{ id: 'e1', title: 'Exam; part 1, graphs', date: '2026-12-20', type: 'exam', topics: ['graphs'] }], reviews: { bfs: { due: '2026-12-12T00:00:00Z' } }, plan: { items: [{ algorithmId: 'dfs', action: 'learn', reason: 'Because, reasons' }] } }, { today: TODAY })
  const ics = toIcs(v)
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'))
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'))
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, v.events.length + v.reviews.length + v.sessions.length)
  assert.match(ics, /SUMMARY:Exam: Exam\\; part 1\\, graphs/)
  assert.match(ics, /DESCRIPTION:Topics: Graphs/)
  assert.match(ics, /DTSTART;VALUE=DATE:20261220\r\nDTEND;VALUE=DATE:20261221/)
  assert.ok(!/[^\r]\n/.test(ics), 'every line ends with CRLF')
})
