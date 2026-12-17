// v10 branch 5: the browser-side pieces the new UI depends on, tested against a real server.
// - the SSE client in src/api.js (streamAgent) parses the live stream and returns the final response;
// - src/agentEvents.js maps live events to trace items and the Supervisor's response to the Mentor page's shape;
// - the Mentor page's clarify flow works through the stream (pause, then resume on the same thread);
// - navigation and routes are only added to (v8 links and routes keep their order and targets).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { startApp, postJson } from './helpers.mjs'
import { streamAgent } from '../src/api.js'
import { eventToTrace, fromSupervisor } from '../src/agentEvents.js'

/** Run streamAgent (which fetches a relative URL, as in the browser) against a test server. */
async function withBase(base, fn) {
  const real = globalThis.fetch
  globalThis.fetch = (url, opts) => real(typeof url === 'string' && url.startsWith('/') ? base + url : url, opts)
  try {
    return await fn()
  } finally {
    globalThis.fetch = real
  }
}

test('ui: streamAgent parses the live stream; events map to trace items; the result has the classic Solve shape', async () => {
  const app = await startApp()
  try {
    const events = []
    const final = await withBase(app.base, () => streamAgent({ message: 'Cheapest way from A to C: A-B 2, B-C 3, A-C 9 minutes', studentId: 's_uitest01' }, (e) => events.push(e)))
    const types = new Set(events.map((e) => e.type))
    for (const t of ['start', 'node', 'tool_call', 'tool_result', 'critic', 'handoff', 'done']) assert.ok(types.has(t), `event ${t}`)
    assert.equal(events[0].type, 'start')
    assert.equal(events.at(-1).type, 'done')

    const items = events.map(eventToTrace).filter(Boolean)
    assert.ok(items.length >= 10)
    for (const it of items) assert.ok(it.node && it.kind && typeof it.title === 'string', JSON.stringify(it))
    assert.ok(items.some((it) => it.kind === 'handoff' && it.node === 'supervisor'))
    assert.ok(items.some((it) => it.kind === 'check' && it.node === 'critic'))
    assert.equal(eventToTrace({ type: 'done' }), null)
    assert.equal(eventToTrace(null), null)

    const r = fromSupervisor(final)
    assert.equal(r.status, 'done')
    assert.equal(r.recommendation.algorithmId, 'dijkstra')
    assert.ok(Array.isArray(r.path) && r.path.length > 3)
    assert.ok(r.trace.some((t) => t.node === 'supervisor'), 'the card shows the whole multi-agent trace')
    assert.ok(r.threadId && r.runId)
    assert.match(r.message, /Dijkstra/)
  } finally {
    await app.close()
  }
})

test('ui: the Mentor clarify flow works through the stream (pause, then resume on the same thread)', async () => {
  const app = await startApp()
  try {
    const first = await withBase(app.base, () => streamAgent({ message: 'I want the shortest path between places in my town', studentId: 's_uitest02' }))
    const c = fromSupervisor(first)
    assert.equal(c.status, 'clarify')
    assert.ok(c.message.length > 10)
    assert.ok(c.threadId)
    const second = await withBase(app.base, () => streamAgent({ threadId: c.threadId, message: 'The roads have travel times in minutes: Home-Park 4, Park-School 3, Home-School 9', studentId: 's_uitest02' }))
    const d = fromSupervisor(second)
    assert.equal(d.threadId, c.threadId)
    assert.equal(d.status, 'done')
    // the same two messages through the classic endpoint give the same recommendation (the stream changes
    // how progress is shown, not the answer). With 3 places the catalog's work estimate picks Bellman-Ford.
    const a1 = await (await postJson(app.base, '/api/agent/solve', { message: 'I want the shortest path between places in my town', studentId: 's_uitest02' })).json()
    assert.equal(a1.status, 'clarify')
    assert.deepEqual(a1.questions, first.results.solve.questions ?? a1.questions)
    const a2 = await (await postJson(app.base, '/api/agent/solve', { threadId: a1.threadId, message: 'The roads have travel times in minutes: Home-Park 4, Park-School 3, Home-School 9', studentId: 's_uitest02' })).json()
    assert.equal(d.recommendation?.algorithmId, a2.recommendation?.algorithmId)
    assert.deepEqual(d.recommendation.input, a2.recommendation.input)
  } finally {
    await app.close()
  }
})

test('ui: a quiz request through the Mentor becomes an "answered" result with the quiz handoff (link to the quiz)', async () => {
  const app = await startApp()
  try {
    const final = await withBase(app.base, () => streamAgent({ message: 'Quiz me on binary search', studentId: 's_uitest03' }))
    const r = fromSupervisor(final)
    assert.ok(r.handoffs.some((h) => h.agent === 'quiz'), JSON.stringify(r.handoffs))
    assert.equal(r.status, 'answered')
    assert.ok(r.message.length > 0)
  } finally {
    await app.close()
  }
})

test('ui: streamAgent surfaces HTTP errors with their status (the Mentor page falls back only on 404/5xx/network)', async () => {
  const app = await startApp()
  try {
    await assert.rejects(
      withBase(app.base, () => streamAgent({ message: '' })),
      (e) => e.status === 400 && /message is required/.test(e.message),
    )
  } finally {
    await app.close()
  }
})

test('ui: navigation and routes are only added to (v8 links keep their order; new pages are routed)', () => {
  const nav = fs.readFileSync(new URL('../src/components/Navbar.jsx', import.meta.url), 'utf8')
  const links = [...nav.matchAll(/\['([a-z-]+)', '([^']+)', '(#\/[a-z-]*)'\]/g)].map((m) => m.slice(1).join('|'))
  assert.deepEqual(links.slice(0, 5), ['home|Home|#/', 'mentor|AI Mentor|#/mentor', 'code-review|Code Review|#/code-review', 'explore|Visualizers|#/explore', 'practice|Practice|#/practice'])
  assert.ok(links.includes('coach|Coach|#/coach'))
  assert.ok(!links.some(link => link.startsWith('calendar|')))
  assert.ok(!links.some((l) => l.startsWith('teacher|')), 'v11: no Teacher link')
  const app = fs.readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8')
  for (const r of ['mentor', 'solve', 'code-review', 'review', 'explore', 'learn', 'visualize', 'practice', 'coach']) assert.match(app, new RegExp(`page === '${r}'`), r)
  assert.equal(app.match(/<CoachPage/g).length, 1)
  assert.match(app, /page === 'calendar'/, 'old bookmarks open Coach')
  const coach = fs.readFileSync(new URL('../src/pages/CoachPage.jsx', import.meta.url), 'utf8')
  assert.equal(coach.match(/<CalendarCard/g).length, 1)
  assert.doesNotMatch(app, /page === 'teacher'/, 'v11: no Teacher page')
})

test('invalid student signature offers calendar and stream recovery without replacing the saved ID', async t => {
  const app = await startApp()
  t.after(app.close)
  const original = 's_invalidtest-0000000000000000'
  const saved = new Map([['algometis.studentId', original]])
  const tab = new Map()
  const storage = map => ({
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: key => map.delete(key),
  })
  const browser = new EventTarget()
  browser.location = { reload() {} }
  let alerts = 0
  browser.addEventListener('algometis:invalid-student', () => alerts++)
  for (const [key, value] of Object.entries({ window: browser, localStorage: storage(saved), sessionStorage: storage(tab) })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key])
  }
  const client = await import('../src/api.js?stale')
  await withBase(app.base, async () => {
    await assert.rejects(client.api.calendar(), /cannot verify/)
    await assert.rejects(client.api.stream(null, 'Hello'), /cannot verify/)
    assert.equal(alerts, 2)
    client.switchTestProfile(true)
    const fresh = await import('../src/api.js?fresh')
    assert.ok((await fresh.api.calendar()).calendar.days.length >= 28)
    assert.match(fresh.studentId(), /-[a-f0-9]{16}$/)
    assert.equal(saved.get('algometis.studentId'), original)
    fresh.switchTestProfile(false)
    assert.equal(fresh.getStudentId(), original)
  })
})
