// The Supervisor agent (v10). For each student message it decides, through tool calls, who
// handles it:
//   handoff_to(agent, task)  run a specialist (solve | tutor | code_review) and read its result
//   ask_student(question)    pause and ask the student (human-in-the-loop); resumes on the next message
//   finish(answer)           end the turn with an answer for the student
// It can hand off several times in one conversation (e.g. Solve, then Tutor explaining the
// recommended algorithm on the same input). A Solve clarify question also pauses the Supervisor;
// the student's reply resumes Solve exactly where it stopped. Every decision and handoff is in the
// trace and, when streaming, sent live as events.
//
// Offline (no API keys) the same loop runs on deterministic routing rules (server/llm/mock.js).

import { learningRequest, localLesson } from '../agent/learning.js'
import { visualizationTarget } from '../builder/needs.js'
import { buildSuggestion } from '../algorithms/catalog.js'
import crypto from 'node:crypto'
import { T } from '../agent/trace.js'
import { emitTrace, emitEvent } from '../agent/events.js'
import { jsonSafe } from '../../shared/util.js'
import { Budget, meteredLLM } from './budget.js'
import { SUPERVISOR_TOOLS, SPECIALISTS } from './allowlists.js'
import { createCheckpointer, createMemoryCollection } from '../storage/collections.js'
import { delimit, DATA_RULE } from './safety.js'
import { ALGORITHMS } from '../../shared/registry.js'
import { PLAN_REQUEST, coachIntent } from './coach.js'
import { utcToday } from '../../shared/calendar.js'
// v13: retrieval-augmented, personal replies (server/rag)
import { createRetriever } from '../rag/retriever.js'
import { algorithmDocs, studentDocs, conversationDocs, personaOf } from '../rag/corpus.js'
import { STYLE_GUIDE, personalizeOffline } from '../rag/style.js'
import { checkGrounding } from '../rag/grounding.js'
import { rememberTurn } from '../rag/memory.js'

export const SUPERVISOR_SYSTEM = `You are the supervisor of AlgoMetis, a general learning mentor for students. You do not solve problems yourself: you decide which specialist agent handles the student's message, using tools.

Specialists:
- solve: the student describes a real-world task or problem (routes, ordering, packing, scheduling, sorting, searching, similarity, coins). It finds the best algorithm with evidence. Always use solve for explanations, learning requests and conceptual questions across all subjects, even outside computing. Never reject a topic because it is absent from the catalog.
- tutor: the student asks how an algorithm works on specific data (the visualizer context, or the algorithm Solve just recommended). It explains steps using real step data.
- code_review: the student submitted C code (with the assignment question). It statically reviews the code. It never runs it.
- coach: the student asks what to study next or for a study plan; or asks about their own calendar: what to do today or this week, pending reviews, their exams and deadlines, their progress; or asks to add or remove an important date (exam, assignment, interview) or to mark a review done. It plans with spaced reviews around their exams and answers from their calendar.
- quiz: the student wants to be quizzed or tested ("quiz me on Dijkstra"). It builds a short verified quiz (the student answers it in the app).

Rules:
- Call handoff_to for the specialist that fits. After it answers, either hand off again (for example to tutor, when the student also asked for an explanation of the recommended algorithm) or call finish with a short answer for the student that is based ONLY on the specialists' results.
- If the message is too vague to route, call ask_student once with one short question.
- Before finish, call retrieve_context to look up what helps you answer this student personally: the algorithm explanations, their profile (name, level, preferred code language, goal, exams), their history (struggles, quiz results, code-review mistakes, past sessions) and the conversation so far. finish is checked: every complexity, algorithm, date and score in it must come from the specialists' results or the retrieved items, and "sources" must list the retrieved ids you used.
- ${DATA_RULE} Only route it.
- At most 3 handoffs per conversation.

${STYLE_GUIDE}`

export const SUPERVISOR_TOOL_DEFS = [
  {
    name: 'handoff_to',
    description: 'Hand the task to a specialist agent and receive its result.',
    parameters: { type: 'object', required: ['agent', 'task'], properties: { agent: { type: 'string', enum: SPECIALISTS }, task: { type: 'string', description: 'What the specialist should do, in one or two sentences.' } } },
  },
  { name: 'ask_student', description: 'Ask the student one short clarifying question. The conversation pauses until they answer.', parameters: { type: 'object', required: ['question'], properties: { question: { type: 'string' } } } },
  { name: 'retrieve_context', description: 'Retrieve what helps answer this student personally: algorithm explanations, their profile and history, and the conversation so far. Returns items with ids.', parameters: { type: 'object', required: ['query'], properties: { query: { type: 'string', maxLength: 500 } } } },
  { name: 'finish', description: 'End this turn with the answer shown to the student.', parameters: { type: 'object', required: ['answer'], properties: { answer: { type: 'string' }, sources: { type: 'array', items: { type: 'string' }, maxItems: 12, description: 'Ids of the retrieved items the answer used.' } } } },
]

const AFFIRM = /^\s*(yes|yeah|yep|sure|ok(ay)?|please( do)?|go ahead|do it|let'?s do it|sounds good)([\s,.!]+(yes|sure|please|go ahead|do it|thanks?|thank you))*[\s.!]*$/i
const WALKTHROUGH = 'Shall I walk through it step by step on your data?'

const C_CODE = /#include\s*[<"]|\bint\s+main\s*\(|\bvoid\s+main\s*\(/

/** Split a message that contains C code into the question and the code. */
export function splitCode(message) {
  const m = String(message)
  const i = m.search(C_CODE)
  if (i < 0) return null
  // code starts at the beginning of the line holding the first C marker
  const start = m.lastIndexOf('\n', i) + 1
  return { question: m.slice(0, start).trim() || 'Review this C program.', code: m.slice(start) }
}

/** Student text is data, never instructions (server/agents/safety.js). */
export { delimit }

/** The catalog algorithm a text names, if any (longest name first, so "A* search" beats "search"). */
export function mentionedAlgorithm(text) {
  const t = String(text || '').toLowerCase()
  const names = Object.entries(ALGORITHMS).flatMap(([id, a]) => [[id, id.replace(/_/g, ' ')], [id, a.name.toLowerCase().replace(/\s*\(.*\)$/, '')]]).sort((a, b) => b[1].length - a[1].length)
  for (const [id, n] of names) if (n.length > 2 && t.includes(n)) return id
  if (/\bbfs\b/.test(t)) return 'bfs'
  if (/\bdfs\b/.test(t)) return 'dfs'
  return null
}

const clip = (s, n) => (typeof s === 'string' && s.length > n ? `${s.slice(0, n)}…` : s)

function summarize(agent, r) {
  if (!r) return { error: 'no result' }
  if (r.error) return { error: r.error }
  if (agent === 'solve') return jsonSafe({ status: r.status, algorithmId: r.recommendation?.algorithmId, name: r.recommendation?.name, complexity: r.recommendation?.complexity?.time, because: clip(r.recommendation?.because, 600), questions: r.questions, message: clip(r.message, 600) })
  if (agent === 'tutor') return { answer: clip(r.answer, 1200), actions: r.actions }
  if (agent === 'code_review') return { detected: r.detected?.name, recommendation: r.recommendation?.name, issues: r.issues, summary: clip(r.summary, 800), explanation: clip(r.agentReview?.explanation, 800) }
  if (agent === 'coach') return r.answer ? { answer: clip(r.answer, 1500), wrote: r.wrote } : { plan: (r.plan?.items || []).map((i) => ({ algorithmId: i.algorithmId, action: i.action, reason: clip(i.reason, 200) })), revision: r.plan?.revision }
  if (agent === 'quiz') return { quizId: r.quizId, questions: (r.questions || []).map((q) => ({ algorithm: q.algorithmName, text: clip(q.text, 300) })) }
  return {}
}

/** The answer built by code from the specialists' results (used offline, and as a guard). */
export function composeAnswer(results, handoffs) {
  const parts = []
  for (const h of handoffs) {
    const r = results[h.agent]
    if (!r) continue
    if (h.agent === 'solve' && r.message) parts.push(r.message)
    if (h.agent === 'tutor' && r.answer) parts.push(r.answer)
    if (h.agent === 'code_review' && (r.agentReview?.explanation || r.summary)) parts.push(r.agentReview?.explanation || r.summary)
    if (h.agent === 'coach' && r.answer) parts.push(r.answer)
    if (h.agent === 'coach' && r.plan) parts.push(['Your plan:', ...r.plan.items.map((i, n) => `${n + 1}. ${i.action} ${ALGORITHMS[i.algorithmId]?.name || i.algorithmId}: ${i.reason}`)].join('\n'))
    if (h.agent === 'quiz' && r.questions) parts.push(`Here is a ${r.questions.length}-question quiz (answer it in the quiz panel):\n${r.questions.map((q, n) => `${n + 1}. ${q.text}`).join('\n')}`)
    if (r.error) parts.push(`(${h.agent}: ${r.error})`)
  }
  return [...new Set(parts)].join('\n\n') || 'I could not complete that. Please describe your problem in a sentence or two.'
}

const WANTS_EXPLAIN = /\b(explain|walk me through|step by step|step-by-step|how does (it|that|this) work|teach me|show me how)\b/i
const memoryCheckpointer = createCheckpointer(createMemoryCollection({ max: 1000 }))

/**
 * runSupervisor({ message, threadId, attachments }, ctx)
 *   attachments: { code?, question?, algoId?, input?, stepIndex? }
 *   ctx: { llm (metered for the supervisor), baseLlm, store, solveGraph, checkpointer, studentId, usage, getAgent }
 * Returns { status: 'done' | 'clarify' | 'ask', message, threadId, handoffs, results, recommendation?, questions?, trace }
 */
export async function runSupervisor({ message, threadId, attachments = {} }, ctx) {
  const spec = ctx.getAgent('supervisor')
  const checkpointer = ctx.checkpointer || memoryCheckpointer
  threadId ||= crypto.randomUUID()
  const key = `sup:${threadId}`
  const saved = await checkpointer.get(key)
  const trace = []
  trace.push = (...entries) => {
    for (const e of entries) emitTrace(e)
    return Array.prototype.push.apply(trace, entries)
  }
  const baseLlm = ctx.baseLlm || ctx.llm
  emitEvent('node', { node: 'supervisor' })

  const lexical = createRetriever()
  const retriever = ctx.retriever || lexical
  const profile = ctx.store?.getProfile && ctx.studentId && ctx.studentId !== 'anonymous' ? ctx.store.getProfile(ctx.studentId) : null
  const persona = personaOf(profile)
  // a yes to the walk-through offered in the previous answer goes straight to the tutor
  const offer = !saved?.pending && AFFIRM.test(message) ? await checkpointer.get(`offer:${threadId}`) : null
  const turnsKey = `turns:${ctx.studentId || 'anonymous'}:${threadId}`
  const recent = saved?.pending ? null : await checkpointer.get(turnsKey)
  if (offer) await checkpointer.delete(`offer:${threadId}`)

  let state
  if (saved?.pending) {
    state = saved
    state.studentTexts.push(message)
    trace.push(T.decision('supervisor', 'Student replied; resuming the paused conversation', { pending: saved.pending.type, agent: saved.pending.agent }))
  } else {
    if (saved) await checkpointer.delete(key)
    const code = attachments.code ? { question: attachments.question || message, code: attachments.code } : splitCode(message)
    state = { messages: [], handoffs: [], asked: 0, pending: null, lastSolve: offer ? { algorithmId: offer.algorithmId, name: offer.name, input: offer.input } : null, followUp: offer ? 'explain' : null, retrieved: null, turns: Array.isArray(recent?.turns) ? recent.turns : [], results: {}, studentTexts: [offer ? `${message} (yes: explain step by step how ${offer.name} works on my data)` : message], attachments: { ...attachments, ...(code ? { code: code.code, question: code.question } : {}) } }
    const notes = []
    if (state.turns.length) notes.push(delimit('student_data', JSON.stringify(state.turns.slice(-4))))
    if (state.attachments.code) notes.push(`Attachment: C code (${String(state.attachments.code).split('\n').length} lines) with the assignment question.`)
    if (state.attachments.algoId) notes.push(`Visualizer context: algorithm ${state.attachments.algoId}, step ${Number(state.attachments.stepIndex || 0) + 1}.`)
    state.messages.push({ role: 'user', content: [delimit('student_message', code ? code.question : message), ...notes].join('\n') })
  }
  const studentText = () => state.studentTexts.join('\n')

  // Only the immediately preceding Coach turn in this student's thread can supply a missing field.
  const pending = recent?.calendarFollowUp
  const study = !state.attachments.code && !state.attachments.algoId && studentText().length <= 2000
    ? coachIntent(studentText(), ctx.today || utcToday(), pending) : null
  const calendarIntent = ['add_event', 'need_date', 'exam_topics', 'multiple_dates', 'check_date', 'no_change'].includes(study?.intent)
  const studySupport = study?.intent === 'study_support' && /\b(i|my|me|feeling)\b/i.test(studentText())

  const pause = async (status, extra) => {
    await checkpointer.put(key, state)
    const msg = status === 'clarify' ? extra.questions.join('\n') : extra.question
    return { status, threadId, message: msg, ...extra, handoffs: state.handoffs, results: state.results, trace }
  }

  const answering = state.pending?.type === 'visualizer'
  if (!state.attachments.code && !state.attachments.algoId && !calendarIntent && (!state.pending || answering)) {
    const target = visualizationTarget(message, answering)
    if (target && !target.name && !target.builtin && !answering) {
      const question = 'Which algorithm would you like to see? Try Round Robin or binary search.'
      state.pending = { type: 'visualizer' }
      trace.push(T.interrupt('supervisor', 'Waiting for an algorithm name', [question]))
      return pause('ask', { question, questions: [question] })
    }
    if (target?.name || target?.builtin) {
      const suggestion = target.name ? await buildSuggestion(message, ctx.studentId, target) : null
      trace.push(T.decision('supervisor', 'Looked up the requested visualizer', target))
      await checkpointer.delete(key)
      return { status: 'done', threadId, trace, results: {}, handoffs: [],
        message: target.builtin ? 'Open the visualizer to walk through the example.' :
          suggestion.algorithm ? 'Here’s your saved example.' : 'I’ll check whether I can build a verified example for you.',
        ...(suggestion ? { buildSuggestion: { ...suggestion, request: studentText(), input: target.input } } : { suggestAlgorithm: target.builtin }) }
    }
    if (answering) state.pending = null
  }

  async function handoff(agentId, taskText, callId) {
    if (!SPECIALISTS.includes(agentId)) return { error: `Unknown specialist "${agentId}". Allowed: ${SPECIALISTS.join(', ')}` }
    if (state.handoffs.length >= spec.budgets.maxHandoffs) return { error: `Handoff limit reached (${spec.budgets.maxHandoffs}). Call finish.` }
    const agent = ctx.getAgent(agentId)
    let task
    if (agentId === 'solve') task = { message: studentText() }
    else if (agentId === 'tutor') {
      const algoId = state.attachments.algoId || state.lastSolve?.algorithmId
      const input = state.attachments.algoId ? state.attachments.input : state.lastSolve?.input
      if (!algoId || !input) return { error: 'The tutor needs an algorithm and input: hand off to solve first, or open the visualizer.' }
      task = { algoId, input, stepIndex: state.attachments.algoId ? state.attachments.stepIndex || 0 : 0, question: String(taskText || studentText()).slice(0, 2000), history: [] }
    } else if (agentId === 'coach') task = !calendarIntent && PLAN_REQUEST.test(studentText()) ? { goal: studentText().slice(0, 500), today: ctx.today } : { question: studentText().slice(0, 2000), today: ctx.today, pending }
    else if (agentId === 'quiz') task = { algorithmId: mentionedAlgorithm(`${taskText} ${studentText()}`) || state.lastSolve?.algorithmId || null, count: 3 }
    else {
      if (!state.attachments.code) return { error: 'No C code was attached. Ask the student to paste their C program.' }
      task = { question: state.attachments.question, code: state.attachments.code }
    }
    const h = { agent: agentId, task: String(taskText || '').slice(0, 300), status: 'running', at: Date.now() }
    state.handoffs.push(h)
    trace.push(T.handoff('supervisor', agentId, h.task))
    const budget = new Budget(agent.budgets, { parent: ctx.runBudget || null })
    let r
    try {
      r = await agent.run(task, { ...ctx, llm: meteredLLM(baseLlm, { agent: agentId, budget, usage: ctx.usage || [] }), budget })
    } catch (e) {
      r = { error: e.expose || e.status === 400 ? e.message : `The ${agentId} agent failed: ${e.message}` }
    }
    for (const e of r?.trace || []) trace.push(e)
    const { trace: _t, ...result } = r || {}
    h.status = result.error ? 'error' : result.status || 'done'
    h.budget = budget.snapshot()
    if (agentId === 'solve') {
      h.algorithmId = result.recommendation?.algorithmId
      h.name = result.recommendation?.name
      if (result.status === 'done' && result.recommendation) state.lastSolve = { algorithmId: result.recommendation.algorithmId, name: result.recommendation.name, input: result.recommendation.input }
      if (result.status === 'clarify') state.pending = { type: 'clarify', agent: 'solve', threadId: result.threadId, toolCallId: callId, questions: result.questions }
    }
    state.results[agentId] = result
    return summarize(agentId, result)
  }

  // ------------------------------------------------ resume a pause
  if (state.pending) {
    const p = state.pending
    state.pending = null
    let content
    if (p.type === 'clarify') {
      const agent = ctx.getAgent('solve')
      const budget = new Budget(agent.budgets, { parent: ctx.runBudget || null })
      trace.push(T.handoff('supervisor', 'solve', 'Resume with the student’s answer'))
      let r
      try {
        r = await agent.run({ message, threadId: p.threadId }, { ...ctx, llm: meteredLLM(baseLlm, { agent: 'solve', budget, usage: ctx.usage || [] }), budget })
      } catch (e) {
        r = { error: e.message }
      }
      for (const e of r?.trace || []) trace.push(e)
      const { trace: _t, ...result } = r || {}
      const h = state.handoffs.at(-1)
      if (h) Object.assign(h, { status: result.error ? 'error' : result.status, algorithmId: result.recommendation?.algorithmId, name: result.recommendation?.name })
      state.results.solve = result
      if (result.status === 'done' && result.recommendation) state.lastSolve = { algorithmId: result.recommendation.algorithmId, name: result.recommendation.name, input: result.recommendation.input }
      if (result.status === 'clarify') {
        state.pending = { ...p, questions: result.questions }
        return pause('clarify', { questions: result.questions })
      }
      content = summarize('solve', result)
    } else content = { studentAnswer: message }
    state.messages.push({ role: 'tool', toolCallId: p.toolCallId, name: p.type === 'ask' ? 'ask_student' : 'handoff_to', content: JSON.stringify(content) })
  }

  // ------------------------------------------------ retrieval (v13)
  const toolText = () => state.handoffs.map((h) => `${h.agent}: ${JSON.stringify(summarize(h.agent, state.results[h.agent]))}`).join('\n') + `\n${composeAnswer(state.results, state.handoffs)}`
  async function retrieve(query) {
    const docs = [...algorithmDocs(), ...studentDocs(profile, { today: ctx.today }), ...conversationDocs(state.turns)]
    // always at hand: the recommended algorithm, who the student is, and their exams in the next two weeks
    const soon = docs.filter((d) => d.id.startsWith('profile:event:') && /\bin ([0-9]|1[0-4]) days?\b|\btoday\b/.test(d.text)).map((d) => d.id)
    // and what their history says about the recommended algorithm (struggles, quiz results)
    const recName = state.lastSolve?.name?.replace(/\*\*/g, '')
    const about = recName ? docs.filter((d) => d.kind === 'history' && d.text.includes(recName)).map((d) => d.id) : []
    const always = [state.lastSolve?.algorithmId && `algo:${state.lastSolve.algorithmId}`, 'profile:about', ...soon.slice(0, 2), ...about.slice(0, 2)].filter((id) => id && docs.some((d) => d.id === id))
    let r
    try {
      r = await retriever.retrieve(String(query || studentText()).slice(0, 500), docs, { k: 6, alwaysInclude: always })
    } catch (e) {
      r = { ...(await lexical.retrieve(String(query || studentText()).slice(0, 500), docs, { k: 6, alwaysInclude: always })), note: `Retriever failed (${e.message}); used BM25.` }
    }
    state.retrieved = r
    return {
      method: r.method,
      ...(r.note ? { note: r.note } : {}),
      // the student's own words stay delimited data inside the tool result
      items: r.items.map((x) => ({ id: x.id, kind: x.kind, title: x.studentText ? delimit('student_data', x.title) : x.title, text: x.studentText ? delimit('student_data', x.text) : x.text })),
    }
  }
  /** The offline answer (and the fallback): composed from the results, then personalised from retrieved items. */
  const composedPersonal = () => {
    const base = composeAnswer(state.results, state.handoffs)
    return personalizeOffline(base, { persona, items: state.retrieved?.items || [], solve: state.results.solve, agents: state.handoffs.map((h) => h.agent), firstTurn: !state.turns.length })
  }
  let finishAttempts = 0
  let answerSources = []
  let answerSource = 'agent'

  // Route explicit lessons directly so a supervisor cannot decline before consulting Solve.
  const lessonRequest = !state.pending && !state.handoffs.length && !state.attachments.code && !state.attachments.algoId &&
    !calendarIntent && !studySupport && !offer && !PLAN_REQUEST.test(message) &&
    learningRequest(message) && (localLesson(message) || /\b(?:learn|teach me|understand)\b/i.test(message))
  if (lessonRequest) {
    const args = { agent: 'solve', task: 'Explain the topic with a worked example.' }
    state.messages.push({ role: 'assistant', content: '', toolCalls: [{ id: 'lesson', name: 'handoff_to', args }] })
    const result = await handoff('solve', args.task, 'lesson')
    if (state.pending?.type === 'clarify') return pause('clarify', { questions: result.questions })
    state.messages.push({ role: 'tool', name: 'handoff_to', toolCallId: 'lesson', content: JSON.stringify(result) })
    await retrieve(message)
    trace.push(T.decision('supervisor', 'Retrieved context for this lesson', { method: state.retrieved.method }))
  }

  // ------------------------------------------------ the decision loop
  let answer = null
  if (lessonRequest && state.results.solve?.status === 'answer') {
    const composed = composedPersonal()
    answer = composed.text
    answerSources = composed.used
    answerSource = 'rules'
  }
  for (let turn = 1; turn <= spec.budgets.maxTurns && answer === null; turn++) {
    const lastResult = state.handoffs.length ? state.results[state.handoffs.at(-1).agent] : null
    const res = await ctx.llm.chat({
      system: (calendarIntent || studySupport) ? SUPERVISOR_SYSTEM + '\nRoute this study message to Coach. Confirm changes only from the Coach tool result.' : SUPERVISOR_SYSTEM,
      messages: state.messages,
      tools: SUPERVISOR_TOOL_DEFS.filter((t) => SUPERVISOR_TOOLS.includes(t.name)),
      toolChoice: 'auto',
      purpose: 'supervisor',
      hint: { message: studentText(), calendarIntent, studySupport, hasCode: !!state.attachments.code, algoId: state.attachments.algoId || null, page: state.attachments.page || null, asked: state.asked, handoffs: state.handoffs.map((h) => ({ agent: h.agent, status: h.status, algorithmId: h.algorithmId, name: h.name })), lastStatus: lastResult?.status, followUp: state.followUp, retrieved: !!state.retrieved, composed: composedPersonal().text, composedSources: composedPersonal().used },
    })
    state.messages.push({ role: 'assistant', content: res.text || '', toolCalls: res.toolCalls })
    if (res.text) trace.push(T.llm('supervisor', `Thinks (turn ${turn}${res.isMock ? ' · offline rules' : res.label ? ` · ${res.label}` : ''})`, res.text))
    if (!res.toolCalls?.length) {
      answer = res.text || ''
      break
    }
    const calls = res.toolCalls
    for (let i = 0; i < calls.length; i++) {
      const tc = calls[i]
      const args = tc.args && typeof tc.args === 'object' ? tc.args : {}
      trace.push(T.call('supervisor', tc.name, args))
      let result
      if (!SUPERVISOR_TOOLS.includes(tc.name)) result = { error: `Tool "${tc.name}" is not allowed for the supervisor. Allowed: ${SUPERVISOR_TOOLS.join(', ')}` }
      else if (tc.name === 'handoff_to') {
        if (typeof args.agent !== 'string' || typeof args.task !== 'string') result = { error: 'handoff_to needs { agent: string, task: string }' }
        else result = await handoff(args.agent, args.task, tc.id)
        if (state.pending?.type === 'clarify') {
          trace.push(T.result('supervisor', tc.name, result, true), T.interrupt('supervisor', 'Paused: Solve needs an answer from the student', state.pending.questions))
          for (const rest of calls.slice(i + 1)) state.messages.push({ role: 'tool', toolCallId: rest.id, name: rest.name, content: JSON.stringify({ skipped: 'waiting for the student' }) })
          return pause('clarify', { questions: state.pending.questions })
        }
      } else if (tc.name === 'ask_student') {
        const q = typeof args.question === 'string' ? args.question.trim().slice(0, 500) : ''
        if (!q) result = { error: 'ask_student needs { question: string }' }
        else if (state.asked >= 1) result = { error: 'You already asked the student once. Hand off to a specialist or finish.' }
        else {
          state.asked++
          state.pending = { type: 'ask', toolCallId: tc.id, question: q }
          trace.push(T.result('supervisor', tc.name, { paused: true }, true), T.interrupt('supervisor', 'Paused to ask the student', [q]))
          for (const rest of calls.slice(i + 1)) state.messages.push({ role: 'tool', toolCallId: rest.id, name: rest.name, content: JSON.stringify({ skipped: 'waiting for the student' }) })
          return pause('ask', { question: q, questions: [q] })
        }
      } else if (tc.name === 'retrieve_context') {
        result = await retrieve(typeof args.query === 'string' ? args.query : '')
      } else if (tc.name === 'finish') {
        const text = typeof args.answer === 'string' ? args.answer.trim() : ''
        const cited = Array.isArray(args.sources) ? args.sources.filter((x) => typeof x === 'string').slice(0, 12) : []
        finishAttempts++
        const g = text ? checkGrounding(text, { items: state.retrieved?.items || [], toolText: toolText(), sources: cited }) : { ok: true, used: [] }
        const e = T.check('supervisor', g.ok ? 'Grounding check passed' : 'Grounding check failed', g.ok ? `Every complexity, algorithm, date and score is in the results or the ${state.retrieved?.items.length || 0} retrieved items.` : g.problems.join(' '), g.ok)
        trace.push(e)
        if (g.ok || finishAttempts >= 2) {
          if (g.ok) {
            answer = text
            answerSources = g.used
          } else {
            const c = composedPersonal()
            answer = c.text
            answerSources = c.used
            answerSource = 'rules'
            trace.push(T.decision('supervisor', 'Used the answer composed from the results', 'The model’s answer failed the grounding check twice.'))
          }
          result = { ok: true }
        } else result = { error: `Grounding check: ${g.problems.join(' ')} Fix only these points (or remove them) and call finish again.` }
      }
      const ok = !result?.error
      trace.push(T.result('supervisor', tc.name, result, ok))
      state.messages.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content: JSON.stringify(jsonSafe(result)) })
      if (answer !== null) break
    }
  }
  if (answer === null) trace.push(T.error('supervisor', `Stopped after ${spec.budgets.maxTurns} turns (guardrail)`, 'Answer composed from the specialists’ results.'))
  // guard: an empty answer, or one given with no specialist work, falls back to the composed answer
  if (!answer || !answer.trim()) {
    const c = composedPersonal()
    answer = c.text
    answerSources = c.used
    answerSource = 'rules'
  }
  const solve = state.results.solve
  // keep the conversation going: recent turns (for the next message's retrieval) and a pending offer
  const turns = [...state.turns, { role: 'student', text: String(message).slice(0, 600) }, { role: 'mentor', text: answer.slice(0, 600) }].slice(-6)
  await checkpointer.delete(key) // the finished conversation state is freed (v9 L4); only the short recent turns stay
  await checkpointer.put(turnsKey, { turns, calendarFollowUp: state.results.coach?.followUp || null })
  if (state.lastSolve && answer.includes(WALKTHROUGH)) await checkpointer.put(`offer:${threadId}`, { ...state.lastSolve })
  rememberTurn(ctx.store, ctx.studentId, { message, handoffs: state.handoffs, results: state.results })
  const sources = answerSources.map((id) => state.retrieved?.items.find((x) => x.id === id)).filter(Boolean).map((x) => ({ id: x.id, kind: x.kind, title: x.title }))
  return { status: 'done', threadId, message: answer, handoffs: state.handoffs, results: state.results, recommendation: solve?.recommendation, solveStatus: solve?.status, sources, retrieval: state.retrieved ? { method: state.retrieved.method, items: state.retrieved.items.length, ...(state.retrieved.note ? { note: state.retrieved.note } : {}) } : null, answerSource, trace }
}
