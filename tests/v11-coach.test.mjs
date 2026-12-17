// v11: a personal Coach. Plan mode reads the student's preferences and important dates; ask mode
// answers their own questions with calendar tools and a verifier; the HTTP API saves preferences,
// important dates, reviews and sessions; the Supervisor routes calendar questions to the Coach.
import test from 'node:test'
import assert from 'node:assert/strict'
import { learnerState, proposePlan, verifyPlan, runCoach, runCoachAsk, coachIntent, eventTitle, verifyCoachAnswer, composeCoachAnswer, markReviewDone, addEvent, removeEvent, PLAN_REQUEST, levelAssumed } from '../server/agents/coach.js'
import { runAgent, AGENTS } from '../server/agents/registry.js'
import { createMock } from '../server/llm/mock.js'
import { createStorage } from '../server/storage/index.js'
import { addDays } from '../shared/calendar.js'
import { startApp, postJson } from './helpers.mjs'

const TODAY = '2026-12-10'
const fresh = () => createStorage({ kind: 'memory' }).profiles
const tc = (name, args = {}) => ({ text: '', toolCalls: [{ id: `${name}${Math.random()}`, name, args }] })
const nowAt = () => Date.parse(`${TODAY}T08:00:00Z`)

// ---------------------------------------------------------------- plan mode: personal

test('plan: an exam in the next 21 days comes first, with its prerequisites, and passes the verifier', () => {
  const profile = { prefs: { focus: ['graphs'] }, events: [{ id: 'ev_mid', title: 'DSA mid-sem', date: '2026-12-20', type: 'exam', topics: ['dijkstra'] }], studied: {} }
  const st = learnerState(profile, TODAY)
  assert.equal(st.exams.length, 1)
  const plan = proposePlan(st, {})
  assert.deepEqual(plan.slice(0, 2).map((i) => `${i.action}:${i.algorithmId}`), ['learn:bfs', 'learn:dijkstra'])
  assert.match(plan[0].reason, /DSA mid-sem/)
  assert.ok(verifyPlan(plan, st).ok)
  assert.ok(!plan.some((i) => /^You know/.test(i.reason) && i.reason.includes('Breadth')), 'a prerequisite that is only planned is not "known"')
  const far = learnerState({ ...profile, events: [{ ...profile.events[0], date: '2027-02-20' }] }, TODAY)
  assert.equal(far.exams.length, 0, 'an exam more than 21 days away does not reorder the plan')
})

test('plan: the level decides where a student starts; the verifier accepts topics the level assumes', () => {
  const adv = learnerState({ prefs: { level: 'advanced' } }, TODAY)
  assert.ok(adv.assumed.includes('bfs') && adv.assumed.includes('bubble_sort'))
  const plan = proposePlan(adv, {})
  assert.ok(plan.every((i) => i.action !== 'learn' || !['linear_search', 'bubble_sort', 'bfs'].includes(i.algorithmId)), 'no beginner topics for an advanced student')
  assert.ok(verifyPlan(plan, adv).ok, verifyPlan(plan, adv).problems.join())
  assert.equal(levelAssumed('beginner', new Set()).size, 0)
  assert.ok(levelAssumed('intermediate', new Set(['merge_sort'])).has('bubble_sort'), 'intermediate: a beginner topic is assumed once its category is known')
  assert.ok(!levelAssumed('intermediate', new Set(['merge_sort'])).has('bfs'))
})

test('plan (offline agent): uses get_calendar, saves the plan and returns dated sessions on study days', async () => {
  const store = fresh()
  store.update('p1', (p) => {
    p.prefs = { studyDays: [1, 3, 5], weeklyHours: 3, sessionMinutes: 60 }
    p.events = [{ id: 'ev_test1', title: 'Graphs test', date: '2026-12-18', type: 'exam', topics: ['bfs'] }]
  })
  const r = await runCoach({ today: TODAY }, { llm: createMock(), store, studentId: 'p1', now: nowAt })
  assert.equal(r.source, 'agent')
  assert.ok(r.trace.some((e) => e.tool === 'get_calendar'), 'the agent read the calendar')
  assert.equal(r.plan.items[0].algorithmId, 'bfs')
  assert.ok(r.schedule.length >= 2)
  assert.ok(r.schedule.every((s) => [1, 3, 5].includes(new Date(`${s.day}T00:00:00Z`).getUTCDay())))
  assert.ok(r.schedule.filter((s) => s.algorithmId === 'bfs').every((s) => s.day < '2026-12-18'))
})

// ---------------------------------------------------------------- ask mode: rules and verifier

test('ask: intents from the student’s words', () => {
  const cases = [
    ['What should I do today?', 'today'],
    ['Add my DSA exam on 20 Dec', 'add_event'],
    ['remind me about the Google interview next monday', 'add_event'],
    ['Remove the DBMS assignment', 'remove_event'],
    ['I reviewed Dijkstra, mark the review done', 'review_done'],
    ['Which reviews are pending?', 'reviews'],
    ['When is my next exam?', 'next_event'],
    ['How am I doing?', 'progress'],
    ['What is my plan for this week?', 'week'],
  ]
  for (const [q, want] of cases) assert.equal(coachIntent(q, TODAY).intent, want, q)
  const add = coachIntent('Add my DSA mid-sem exam on graphs on 20 Dec', TODAY)
  assert.equal(add.date, '2026-12-20')
  assert.equal(add.type, 'exam')
  assert.deepEqual(add.topics, ['graphs'])
  assert.equal(add.title, 'DSA mid-sem exam on graphs')
  assert.equal(eventTitle('please add my OS exam tomorrow', 'exam'), 'OS exam')
  assert.equal(eventTitle('add 20 Dec', 'other'), 'Important date')
  assert.ok(PLAN_REQUEST.test('What should I study next?') && !PLAN_REQUEST.test('What should I do today?'))
})

test('ask verifier: dates must come from tool results; no claimed writes without a tool', () => {
  const allowedDays = new Set(['2026-12-20'])
  assert.ok(verifyCoachAnswer('Your exam is on 20 Dec 2026.', { today: TODAY, allowedDays, wrote: [] }).ok)
  assert.ok(verifyCoachAnswer('Do it today or tomorrow.', { today: TODAY, allowedDays, wrote: [] }).ok)
  assert.match(verifyCoachAnswer('Your exam is on 22 Dec.', { today: TODAY, allowedDays, wrote: [] }).problems.join(), /22 Dec/)
  assert.match(verifyCoachAnswer('I have added it to your calendar.', { today: TODAY, allowedDays, wrote: [] }).problems.join(), /no tool did that/)
  assert.ok(verifyCoachAnswer('I have added it on 20 Dec.', { today: TODAY, allowedDays, wrote: ['add_important_date'] }).ok)
  assert.equal(verifyCoachAnswer('', { today: TODAY, allowedDays, wrote: [] }).ok, false)
})

test('ask helpers: add (validated, no duplicates), remove, review done moves to the next interval', () => {
  const p = {}
  assert.match(addEvent(p, { title: 'Exam', date: '2026-12-01' }, TODAY).error, /past/)
  assert.match(addEvent(p, { title: 'Exam', date: '2029-01-01' }, TODAY).error, /two years/)
  const a = addEvent(p, { title: 'Exam', date: '2026-12-20', type: 'exam' }, TODAY, 1)
  assert.ok(a.ok && /^ev_/.test(a.event.id))
  assert.equal(addEvent(p, { title: 'exam', date: '2026-12-20' }, TODAY, 2).duplicate, true)
  assert.equal(p.events.length, 1)
  assert.equal(removeEvent(p, 'ev_nope').error, 'No important date with that id.')
  assert.ok(removeEvent(p, a.event.id).ok)
  assert.equal(p.events.length, 0)
  const q = { reviews: { bfs: { interval: 3, due: '2026-12-09T12:00:00Z' } } }
  const d = markReviewDone(q, 'bfs', TODAY, 0)
  assert.equal(d.interval, 7)
  assert.equal(d.next, addDays(TODAY, 7))
  assert.ok(q.activity.includes(TODAY))
  assert.match(markReviewDone(q, 'lcs', TODAY, 0).error, /no review/)
})

test('ask (offline agent): adds, answers from the calendar, removes, marks a review; anonymous cannot write', async () => {
  const store = fresh()
  store.update('s1', (p) => {
    p.name = 'Asha'
    p.reviews = { dfs: { interval: 1, due: '2026-12-09T12:00:00Z' } }
  })
  const ctx = { llm: createMock(), store, studentId: 's1', now: nowAt }
  const add = await runCoachAsk({ question: 'Add my DSA mid-sem exam on graphs on 20 Dec', today: TODAY }, ctx)
  assert.equal(add.source, 'agent')
  assert.deepEqual(add.wrote, ['add_important_date'])
  assert.match(add.answer, /Added "DSA mid-sem exam on graphs" on Sun 20 Dec 2026/)
  assert.equal(store.getProfile('s1').events[0].topics[0], 'graphs')
  assert.ok(add.trace.some((e) => e.kind === 'check' && e.ok), 'the answer passed the verifier')
  const next = await runCoachAsk({ question: 'When is my next exam?', today: TODAY }, ctx)
  assert.match(next.answer, /Asha, your next important date is DSA mid-sem exam on graphs on Sun 20 Dec 2026 \(in 10 days\)/)
  const rev = await runCoachAsk({ question: 'Which reviews are pending?', today: TODAY }, ctx)
  assert.match(rev.answer, /Depth-first search \(DFS\) \(1 day overdue\)/)
  const done = await runCoachAsk({ question: 'I reviewed DFS, mark the review done', today: TODAY }, ctx)
  assert.deepEqual(done.wrote, ['mark_review_done'])
  assert.equal(store.getProfile('s1').reviews.dfs.interval, 3)
  const rm = await runCoachAsk({ question: 'Remove the mid-sem exam', today: TODAY }, ctx)
  assert.deepEqual(rm.wrote, ['remove_important_date'])
  assert.equal(store.getProfile('s1').events.length, 0)
  const anon = await runCoachAsk({ question: 'Add my exam on 20 Dec', today: TODAY }, { ...ctx, studentId: 'anonymous' })
  assert.deepEqual(anon.wrote, [])
  assert.match(anon.answer, /could not add/)
})

test('ask (LLM path): an answer that invents a date or a write is rejected; the code answer is used', async () => {
  const store = fresh()
  store.update('s2', (p) => (p.events = [{ id: 'ev_real1', title: 'OS exam', date: '2026-12-22', type: 'exam', topics: [] }]))
  let n = 0
  const lying = {
    chat: async () => {
      n++
      if (n === 1) return tc('get_calendar', {})
      return tc('answer_student', { answer: 'I have added your exam on 25 Dec.' }) // invented date and write, twice
    },
  }
  const r = await runCoachAsk({ question: 'When is my OS exam?', today: TODAY }, { llm: lying, store, studentId: 's2', now: nowAt })
  assert.equal(r.source, 'rules')
  assert.match(r.answer, /OS exam on Tue 22 Dec 2026/)
  assert.ok(r.trace.filter((e) => e.kind === 'check' && !e.ok).length >= 1)
  assert.ok(!/25 Dec/.test(r.answer))
})

test('ask: the Coach is registered with both tool sets and an allowlist; compose works without data', () => {
  for (const t of ['get_calendar', 'add_important_date', 'remove_important_date', 'mark_review_done', 'answer_student', 'save_plan']) assert.ok(AGENTS.coach.tools.includes(t), t)
  assert.match(composeCoachAnswer({ intent: 'today' }, {}, { today: TODAY }), /could not read your calendar/)
})

// ---------------------------------------------------------------- Supervisor routing

test('supervisor: calendar questions go to the Coach (ask mode); plan requests still build a plan', async () => {
  const store = fresh()
  const ctx = { llm: createMock(), store, studentId: 'sv1', usage: [], today: TODAY }
  const a = (await runAgent('supervisor', { message: 'add my OS exam on 22 Dec' }, ctx)).result
  assert.deepEqual(a.handoffs.map((h) => h.agent), ['coach'])
  assert.match(a.message, /Added "OS exam" on Tue 22 Dec 2026/)
  const b = (await runAgent('supervisor', { message: 'What should I study next?' }, { ...ctx, usage: [] })).result
  assert.match(b.message, /Your plan:/)
  const c = (await runAgent('supervisor', { message: 'anything due?', attachments: { page: 'coach' } }, { ...ctx, usage: [] })).result
  assert.deepEqual(c.handoffs.map((h) => h.agent), ['coach'], 'on the Coach page, non-algorithm questions go to the Coach')
  const d = (await runAgent('supervisor', { message: 'Cheapest route from A to C: A-B 2, B-C 3, A-C 9', attachments: { page: 'coach' } }, { ...ctx, usage: [] })).result
  assert.deepEqual(d.handoffs.map((h) => h.agent), ['solve'], 'a real problem still goes to Solve, even from the Coach page')
})

// ---------------------------------------------------------------- HTTP

test('HTTP: preferences, important dates, reviews, sessions, calendar and .ics', async (t) => {
  const app = await startApp()
  t.after(() => app.close())
  const today = new Date().toISOString().slice(0, 10)
  const j = async (r) => [r.status, await r.json()]
  const [s1, prof] = await j(await postJson(app.base, '/api/profile/web1/prefs', { name: 'Ravi', level: 'intermediate', weeklyHours: 6, studyDays: [1, 2, 4, 6], focus: ['dp'], goal: 'interviews', today }))
  assert.equal(s1, 200)
  assert.equal(prof.name, 'Ravi')
  assert.deepEqual(prof.prefs.studyDays, [1, 2, 4, 6])
  assert.equal(prof.progress.catalog, 22)
  const ev = await j(await postJson(app.base, '/api/coach/events/web1', { event: { title: 'DP quiz', date: addDays(today, 9), type: 'exam', topics: ['dp'] }, today }))
  assert.equal(ev[0], 200)
  assert.ok(ev[1].event.id && ev[1].calendar.events.length === 1)
  const upd = await j(await postJson(app.base, '/api/coach/events/web1', { action: 'update', eventId: ev[1].event.id, event: { title: 'DP test', date: addDays(today, 10), type: 'exam' }, today }))
  assert.equal(upd[1].event.title, 'DP test')
  await postJson(app.base, '/api/agent/coach', { studentId: 'web1', today })
  const [cs, cal] = await j(await fetch(`${app.base}/api/coach/calendar/web1?today=${today}`))
  assert.equal(cs, 200)
  assert.equal(cal.name, 'Ravi')
  assert.ok(cal.calendar.sessions.length > 0)
  assert.equal(cal.calendar.nextEvent.title, 'DP test')
  const sid = cal.calendar.sessions[0].id
  const [ss, sess] = await j(await postJson(app.base, '/api/coach/sessions/web1', { sessionId: sid, done: true, today }))
  assert.equal(ss, 200)
  assert.equal(sess.calendar.sessions.find((x) => x.id === sid).done, true)
  const after = await j(await fetch(`${app.base}/api/profile/web1?today=${today}`))
  assert.ok(after[1].progress.streak >= 1, 'a session done today starts a streak')
  assert.equal((await postJson(app.base, '/api/coach/reviews/web1', { algorithmId: 'lcs', action: 'done', today })).status, 400, 'no such review')
  const ics = await fetch(`${app.base}/api/coach/ics/web1?today=${today}`)
  assert.equal(ics.status, 200)
  assert.match(ics.headers.get('content-type'), /text\/calendar/)
  assert.match(await ics.text(), /SUMMARY:Exam: DP test/)
  const ask = await j(await postJson(app.base, '/api/agent/coach', { studentId: 'web1', question: 'When is my next exam?', today }))
  assert.equal(ask[1].status, 'answer')
  assert.match(ask[1].answer, /Ravi, your next important date is DP test/)
  const rm = await j(await postJson(app.base, '/api/coach/events/web1', { action: 'remove', eventId: ev[1].event.id, today }))
  assert.equal(rm[1].calendar.events.length, 0)
})

test('HTTP: v11 validation (400s) and anonymous writes are refused', async (t) => {
  const app = await startApp()
  t.after(() => app.close())
  const bad = [
    ['/api/profile/x1/prefs', { level: 'god' }],
    ['/api/profile/x1/prefs', { studyDays: [7] }],
    ['/api/profile/x1/prefs', { weeklyHours: 0 }],
    ['/api/profile/x1/prefs', { focus: ['cooking'] }],
    ['/api/profile/x1/prefs', { today: '1999-01-01' }],
    ['/api/coach/events/x1', { event: { title: 'x', date: '2026-02-30' } }],
    ['/api/coach/events/x1', { event: { title: '', date: '2026-12-20' } }],
    ['/api/coach/events/x1', { event: { title: 'x', date: '2026-12-20', topics: ['nope'] } }],
    ['/api/coach/events/x1', { action: 'remove' }],
    ['/api/coach/reviews/x1', { algorithmId: 'bfs', action: 'later' }],
    ['/api/coach/sessions/x1', { sessionId: 'nope', done: true }],
    ['/api/coach/sessions/x1', { sessionId: '2026-12-10:bfs:learn', done: 'yes' }],
    ['/api/profile/anonymous/prefs', { level: 'beginner' }],
    ['/api/coach/events/anonymous', { event: { title: 'x', date: '2026-12-20' } }],
  ]
  for (const [path, body] of bad) assert.equal((await postJson(app.base, path, body)).status, 400, `${path} ${JSON.stringify(body)}`)
  assert.equal((await fetch(`${app.base}/api/coach/calendar/x1?month=2026-13`)).status, 400)
  assert.equal((await fetch(`${app.base}/api/coach/calendar/x1?today=nope`)).status, 400)
  assert.equal((await fetch(`${app.base}/api/coach/calendar/x1`)).status, 200, 'an unknown student gets an empty calendar')
})

test('natural announcements set the date, take topics in context and never duplicate an exam', async () => {
  const store = fresh()
  const ctx = { store, today: '2026-12-17', llm: createMock(), studentId: 'exam_student' }
  const ask = async (message, threadId = 'exam_thread') =>
    (await runAgent('supervisor', { message, threadId, attachments: { page: 'coach' } }, { ...ctx, usage: [] })).result
  const first = await ask('i have exams on 4th jan')
  assert.match(first.message, /Mon 4 Jan 2027 \(in 18 days\)/)
  assert.match(first.message, /Which topics/)
  assert.equal(first.results.coach.eventDate, '2027-01-04')
  assert.deepEqual(first.results.coach.wrote, ['add_important_date'])
  await ask('graphs and DP', 'another_thread')
  assert.deepEqual(store.getProfile(ctx.studentId).events[0].topics, [])
  const follow = await ask('graphs and DP')
  assert.deepEqual(follow.results.coach.wrote, ['set_exam_topics'])
  assert.match(follow.message, /first revision session/)
  const repeat = await ask('i have exams on 4th jan')
  assert.deepEqual(repeat.results.coach.wrote, [])
  assert.match(repeat.message, /already on your calendar/)
  const events = store.getProfile(ctx.studentId).events
  assert.equal(events.length, 1)
  assert.deepEqual(events[0].topics, ['graphs', 'dp'])
})

test('Coach asks for a missing date and accepts a date-only reply for that student', async () => {
  const store = fresh()
  const ask = async (message, studentId = 'student_a') =>
    (await runAgent('supervisor', { message, threadId: 'date_thread', attachments: { page: 'coach' } },
      { llm: createMock(), today: TODAY, usage: [], store, studentId })).result
  const pending = await ask('I have my DSA exams')
  assert.match(pending.message, /What date/)
  await ask('January 4th', 'student_b')
  assert.equal(store.getProfile('student_b').events?.length || 0, 0)
  const saved = await ask('January 4th')
  assert.match(saved.message, /DSA exams.*4 Jan 2027/)
  assert.equal(store.getProfile('student_a').events.length, 1)
  await ask('Explain graphs to me')
  assert.deepEqual(store.getProfile('student_a').events[0].topics, [])
})

test('Coach distinguishes questions, uncertainty, invalid dates and multiple dates from writes', async () => {
  const ctx = { llm: createMock(), store: fresh(), studentId: 'student_c' }
  for (const question of ['I don’t have exams on 4th Jan', 'What if my exam is on 4 Jan?', 'Do I have exams tomorrow?',
    'I have exams on Jan 4 and 6', 'Exams on 4th and 6th Jan', 'My exam is on 31 February', 'Test me on graphs tomorrow']) {
    const result = await runCoachAsk({ question, today: TODAY }, ctx)
    assert.deepEqual(result.wrote, [], question)
    assert.notEqual(result.intent, 'today', question)
  }
  assert.equal(ctx.store.getProfile(ctx.studentId).events?.length || 0, 0)
  assert.equal(coachIntent('My OS exam is on Jan 8th', TODAY).title, 'OS exam')
  assert.equal(coachIntent('I have finals next Monday', TODAY).date, '2026-12-14')
})

test('calendar fallback records the requested date even if a model supplies a different date', async () => {
  const store = fresh()
  const llm = { chat: async () => tc('add_important_date', { title: 'Wrong', date: '2027-04-01' }) }
  const r = await runCoachAsk({ question: 'I have exams on 4th Jan', today: TODAY }, { store, llm, studentId: 'student_d', maxTurns: 2 })
  assert.equal(r.source, 'rules')
  assert.deepEqual(store.getProfile('student_d').events.map(e => e.date), ['2027-01-04'])
})

test('pretrained vectors recognize paraphrases and abstain on weak or conflicting signals', async () => {
  const { studyIntent } = await import('../server/agents/coachLanguage.js')
  const { vectors } = await import('../server/agents/coachVectors.js')
  for (const value of Object.values(vectors)) assert.equal(Buffer.from(value, 'base64').length, 50)
  for (const [question, expected] of [
    ['I feel anxious about my exams', 'study_support'],
    ['I am exhausted', 'study_support'],
    ['Am I improving?', 'progress'],
    ['How should I get prepared?', 'revision_tip'],
    ['Show my timetable', 'week'],
    ['Forthcoming', 'next_event'],
  ]) {
    const r = studyIntent(question)
    assert.equal(r?.intent, expected, question)
    assert.equal(r.method, 'GloVe')
  }
  for (const question of ['hi', 'I am not worried', 'schedule and grades', 'xyzzy']) assert.equal(studyIntent(question), null, question)
})

test('Coach chat uses the catalog for study support without writing any calendar data', async () => {
  const store = fresh()
  const ctx = { store, llm: createMock(), studentId: 'study_support', today: TODAY, usage: [] }
  const { result } = await runAgent('supervisor', { message: 'I am frustrated with binary search', attachments: { page: 'coach' } }, ctx)
  assert.match(result.message, /Look at the middle item/)
  assert.deepEqual(result.results.coach.wrote, [])
  assert.ok(result.trace.some(t => t.node === 'coach' && t.title.includes('GloVe')))
  for (const question of ['I am anxious about my exam tomorrow', 'How are my grades?', 'Can you help me practice?']) {
    const r = await runCoachAsk({ question, today: TODAY }, ctx)
    assert.deepEqual(r.wrote, [])
    assert.doesNotMatch(r.answer, /nothing is due today/)
  }
  assert.equal(store.getProfile(ctx.studentId).events?.length || 0, 0)
})
