// Agent registry (v10). Every agent declares, in one place:
//   role, system prompt, its own tool allowlist, budgets (turns, LLM calls, tokens, time),
//   memory (short- and long-term), its verifier, and its offline fallback.
// run(task, ctx) executes the agent with a metered LLM (budget + usage accounting).
//
// Solve, Tutor and Code Review are wrapped without changing their behaviour: run() calls the same
// code the classic endpoints call (the Solve endpoint itself now goes through runSolve below).
// Branch 4: Code Review became a tool-loop agent (codeReviewAgent.js); its response is the old
// analyzeCSubmission report plus an `agentReview` section.

import crypto from 'node:crypto'
import { Command } from '../agent/graphEngine.js'
import { buildSolveGraph, freshInput } from '../agent/solveGraph.js'
import { runTutor } from '../agent/tutor.js'
import { runCodeReviewAgent, CODE_REVIEW_SYSTEM } from './codeReviewAgent.js'
import { EXECUTOR_SYSTEM, TUTOR_SYSTEM } from '../agent/prompts.js'
import { config } from '../config.js'
import { Budget, meteredLLM } from './budget.js'
import { SOLVE_TOOLS, TUTOR_TOOLS, CODE_REVIEW_TOOLS, SUPERVISOR_TOOLS, SPECIALISTS, FAITHFULNESS_TOOLS, COACH_TOOLS, QUIZ_TOOLS, TEACHER_TOOLS } from './allowlists.js'
import { runSupervisor, SUPERVISOR_SYSTEM } from './supervisor.js'
import { runFaithfulness, FAITHFULNESS_SYSTEM } from './faithfulness.js'
import { runCoach, COACH_SYSTEM } from './coach.js'
import { runQuiz, QUIZ_SYSTEM } from './quiz.js'
import { runTeacher, TEACHER_SYSTEM } from './teacher.js'

let defaultSolveGraph = null

/** The Solve agent's conversation step (new message or resume after a clarify question). */
export async function runSolve({ message, threadId, studentId = 'anonymous' }, { llm, store, solveGraph }) {
  const graph = solveGraph || (defaultSolveGraph ||= buildSolveGraph())
  threadId ||= crypto.randomUUID()
  const saved = await graph.getState(threadId)
  let out
  try {
    if (saved?.interrupt && saved.next) out = await graph.invoke(new Command({ resume: message }), { threadId, context: { llm, store } })
    else {
      if (saved) await graph.checkpointer.delete(threadId)
      out = await graph.invoke(freshInput(studentId, message), { threadId, context: { llm, store } })
    }
  } catch (e) {
    await graph.checkpointer.delete(threadId)
    throw e
  }
  const trace = out.state.trace
  if (out.status === 'interrupted') return { status: 'clarify', threadId, questions: out.interrupt.questions, fields: out.interrupt.fields, message: out.interrupt.questions.join('\n'), trace, path: out.path }
  await graph.checkpointer.delete(threadId) // finished conversations are not kept
  return { ...out.state.response, threadId, trace, path: out.path }
}

const head = (s, n = 400) => (typeof s === 'function' ? s({ name: '<algorithm>', code: '<code>', lines: {}, stepIndex: 0, total: 0, complexity: '<complexity>' }) : String(s)).slice(0, n)

function defineAgent(spec) {
  for (const k of ['id', 'name', 'role', 'systemPrompt', 'tools', 'budgets', 'memory', 'verifier', 'offline', 'run']) if (spec[k] === undefined) throw new Error(`agent ${spec.id}: missing ${k}`)
  return Object.freeze({ ...spec, tools: Object.freeze([...spec.tools]), budgets: Object.freeze({ ...spec.budgets }) })
}

export const AGENTS = {
  supervisor: defineAgent({
    id: 'supervisor',
    name: 'Supervisor',
    role: 'Reads each student message and decides, with tool calls, which specialist handles it; can hand off several times (e.g. Solve → Tutor) and ask the student a question.',
    systemPrompt: SUPERVISOR_SYSTEM,
    tools: SUPERVISOR_TOOLS,
    budgets: { maxTurns: 6, maxHandoffs: 3, maxCalls: 8, maxTokens: 24000, timeMs: 60000 },
    memory: { shortTerm: 'Conversation messages and pending question, checkpointed per thread (survives restarts).', longTerm: 'Student profile, read by the specialists.' },
    verifier: 'Arguments are checked in code: the agent must be in the specialist allowlist, at most 3 handoffs and 1 question per conversation; specialists verify their own output.',
    offline: 'Deterministic routing rules (C code → Code Review; visualizer context → Tutor; otherwise Solve, then Tutor if the student asked for an explanation).',
    specialists: SPECIALISTS,
    run: (task, ctx) => runSupervisor(task, { ...ctx, getAgent }),
  }),
  solve: defineAgent({
    id: 'solve',
    name: 'Solve agent',
    role: 'Turns a real-world story into the best algorithm, a valid input built from the story, and a fact-checked explanation (12-node state graph).',
    systemPrompt: EXECUTOR_SYSTEM,
    tools: SOLVE_TOOLS,
    budgets: { maxTurns: config.agent.maxExecutorTurns, maxCalls: 40, maxTokens: 120000, timeMs: 90000 },
    memory: { shortTerm: 'Graph state per thread (checkpointed; clarify questions survive restarts).', longTerm: 'Student profile: studied algorithms, past recommendations, struggles.' },
    verifier: 'Deterministic critic (catalog, schema, rule ranking, process) with up to 2 revisions, then repair; the explanation is fact-checked against the fact pack.',
    offline: 'Rule-based analyzer and executor plan (server/llm/mock.js) running the same graph and tools.',
    run: (task, ctx) => runSolve({ ...task, studentId: ctx.studentId }, ctx),
  }),
  tutor: defineAgent({
    id: 'tutor',
    name: 'Tutor agent',
    role: 'Answers questions inside the step-by-step visualizer: reads steps, finds steps, moves the visualizer and re-runs the algorithm on modified data.',
    systemPrompt: TUTOR_SYSTEM,
    tools: TUTOR_TOOLS,
    budgets: { maxTurns: config.agent.maxTutorTurns, maxCalls: 8, maxTokens: 30000, timeMs: 60000 },
    memory: { shortTerm: 'The last 6 messages of the tutor chat.', longTerm: 'Counts tutor questions per algorithm (3+ marks a struggle).' },
    verifier: 'Every fact comes from real step data returned by tools; custom inputs are schema-validated before running.',
    offline: 'Rule-based tutor that answers from the step data (jump, get_step, re-run).',
    run: (task, ctx) => runTutor({ llm: ctx.llm, store: ctx.store, studentId: ctx.studentId, algoId: task.algoId, input: task.input, stepIndex: task.stepIndex, question: task.question, history: task.history || [] }),
  }),
  code_review: defineAgent({
    id: 'code_review',
    name: 'C Code Review agent',
    role: 'Statically reviews a student C program against the assignment: detects the algorithm, estimates complexity and memory, flags unsafe patterns, recommends a better algorithm. Never compiles or runs the code.',
    systemPrompt: CODE_REVIEW_SYSTEM,
    tools: CODE_REVIEW_TOOLS,
    budgets: { maxTurns: 10, maxCalls: 12, maxTokens: 40000, timeMs: 30000 },
    memory: { shortTerm: 'Tool results of this review (the loop reads them before explaining).', longTerm: 'Last 20 reviews per student (detected algorithm, issue kinds): repeated mistakes are flagged as recurring.' },
    verifier: 'Deterministic verifier on explain_for_student: no complexity that no tool reported, the recommended algorithm is named, no claim that the code ran; one revision, then the rule-based explanation. Confidence labels on every metric.',
    offline: 'The static pipeline (analyzeCSubmission) plus a fixed tool plan in server/llm/mock.js; the explanation is composed from tool results.',
    run: (task, ctx) => runCodeReviewAgent({ question: task.question, code: task.code }, { llm: ctx.llm, store: ctx.store, studentId: ctx.studentId, budget: ctx.budget }),
  }),
  faithfulness: defineAgent({
    id: 'faithfulness',
    name: 'Faithfulness critic',
    role: 'Second opinion inside the Solve graph: checks that the input the executor built matches the student’s story (numbers, names, links). It may only flag issues and request one revision.',
    systemPrompt: FAITHFULNESS_SYSTEM,
    tools: FAITHFULNESS_TOOLS,
    budgets: { maxTurns: 4, maxCalls: 4, maxTokens: 12000, timeMs: 20000 },
    memory: { shortTerm: 'The story and the proposed input of the current run.', longTerm: 'None: it judges one submission at a time.' },
    verifier: 'Every flagged issue must quote text that really appears in the story; others are dropped. At most one revision; the deterministic critic stays the final gate.',
    offline: 'compare_with_story plus a fixed rule: flag real (non-example) input that leaves out most of the story’s numbers.',
    run: (task, ctx) => runFaithfulness({ story: task.story, submission: task.submission }, { llm: ctx.llm }),
  }),
  coach: defineAgent({
    id: 'coach',
    name: 'Coach (learning path)',
    role: 'Plans what one student should do next (review, practise, learn, quiz) with spaced repetition, and revises the plan as quiz results, studied topics and struggles change.',
    systemPrompt: COACH_SYSTEM,
    tools: COACH_TOOLS,
    budgets: { maxTurns: 12, maxCalls: 14, maxTokens: 40000, timeMs: 30000 },
    memory: { shortTerm: 'Tool results of this planning run.', longTerm: 'profile.plan (with revision number), profile.reviews (spaced-repetition due dates), quiz history, studied topics, struggles, code-review mistakes.' },
    verifier: 'save_plan is checked in code: catalog ids, no duplicates, 1-6 items, prerequisites before dependants, reviews only of topics already met; one more try, then the rule-based plan.',
    offline: 'Deterministic plan: due reviews, weak quiz topics, tutor struggles, then the next topics whose prerequisites are met (server/agents/coach.js proposePlan).',
    run: (task, ctx) => runCoach({ goal: task.goal }, { llm: ctx.llm, store: ctx.store, studentId: ctx.studentId }),
  }),
  quiz: defineAgent({
    id: 'quiz',
    name: 'Quiz agent',
    role: 'Builds adaptive multiple-choice quizzes from real step data: the generators give the ground truth, the LLM writes only the wording. Results feed the Coach.',
    systemPrompt: QUIZ_SYSTEM,
    tools: QUIZ_TOOLS,
    budgets: { maxTurns: 24, maxCalls: 26, maxTokens: 60000, timeMs: 45000 },
    memory: { shortTerm: 'The questions made in this run (answer keys stay on the server).', longTerm: 'profile.quiz (level, accuracy, streak per algorithm), profile.quizHistory, spaced-repetition reviews.' },
    verifier: 'verify_question re-runs the generator, recomputes the answer key, checks exactly one option is correct and that the wording keeps every number of the data; only verified questions are published. Answers are re-checked against a fresh run.',
    offline: 'A fixed plan (history → make → template wording → verify → publish) over the same tools.',
    run: (task, ctx) => runQuiz({ algorithmId: task.algorithmId, count: task.count }, { llm: ctx.llm, store: ctx.store, studentId: ctx.studentId, quizzes: ctx.quizzes || ctx.checkpointer }),
  }),
  teacher: defineAgent({
    id: 'teacher',
    name: 'Teacher agent',
    role: 'Answers class-level questions (weakest topics, common mistakes) over aggregate, anonymous data. Admin only.',
    systemPrompt: TEACHER_SYSTEM,
    tools: TEACHER_TOOLS,
    budgets: { maxTurns: 8, maxCalls: 9, maxTokens: 24000, timeMs: 30000 },
    memory: { shortTerm: 'Tool results of this question.', longTerm: 'The previous answer’s snapshot (weakest topics) to report changes; aggregates are computed from all profiles.' },
    verifier: 'Every number in the answer must appear in a tool result; no student ids; groups under 3 students are suppressed before any tool sees them.',
    offline: 'Fixed query plan (overview → weakest topics → code issues) and an answer composed from those results.',
    run: (task, ctx) => runTeacher({ question: task.question }, { llm: ctx.llm, store: ctx.store, history: ctx.teacherHistory || ctx.checkpointer }),
  }),
}

export function getAgent(id) {
  return Object.hasOwn(AGENTS, id) ? AGENTS[id] : null
}

/** Public description of every agent (no functions). */
export function listAgents() {
  return Object.values(AGENTS).map((a) => ({ id: a.id, name: a.name, role: a.role, tools: [...a.tools], budgets: { ...a.budgets }, memory: a.memory, verifier: a.verifier, offline: a.offline, systemPromptPreview: head(a.systemPrompt) }))
}

/**
 * Run one agent with its budgets: the LLM is metered (usage recorded in ctx.usage), and the
 * agent's time budget becomes a deadline for every provider call.
 */
export async function runAgent(id, task, ctx = {}) {
  const agent = getAgent(id)
  if (!agent) throw new Error(`unknown agent "${id}"`)
  const budget = new Budget(agent.budgets, { parent: ctx.runBudget || null })
  const usage = ctx.usage || []
  const llm = ctx.llm ? meteredLLM(ctx.llm, { agent: id, budget, usage }) : ctx.llm
  const result = await agent.run(task, { ...ctx, llm, baseLlm: ctx.baseLlm || ctx.llm, usage, budget })
  return { agent: id, result, budget: budget.snapshot() }
}
