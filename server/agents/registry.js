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
import { runGraderAgent, CODE_GRADER_SYSTEM } from './graderAgent.js'
import { EXECUTOR_SYSTEM, TUTOR_SYSTEM } from '../agent/prompts.js'
import { config } from '../config.js'
import { Budget, meteredLLM } from './budget.js'
import { SOLVE_TOOLS, TUTOR_TOOLS, CODE_REVIEW_TOOLS, CODE_GRADER_TOOLS, SUPERVISOR_TOOLS, SPECIALISTS, FAITHFULNESS_TOOLS, COACH_TOOLS, COACH_ASK_TOOLS, QUIZ_TOOLS, BUILDER_TOOLS } from './allowlists.js'
import { runSupervisor, SUPERVISOR_SYSTEM } from './supervisor.js'
import { runFaithfulness, FAITHFULNESS_SYSTEM } from './faithfulness.js'
import { runCoach, runCoachAsk, COACH_SYSTEM } from './coach.js'
import { runQuiz, QUIZ_SYSTEM } from './quiz.js'
import { buildSuggestion } from '../algorithms/catalog.js'
import { runBuilderAgent, BUILDER_SYSTEM, MAX_SUBMISSIONS } from './builderAgent.js'

let defaultSolveGraph = null

/** The Solve agent's conversation step (new message or resume after a clarify question). */
export async function runSolve(task, ctx) {
  const r = await runSolveGraph(task, ctx)
  // v13: a story that needs an algorithm outside the 22 built-ins gets the generated one, or an offer to build it
  if (r && r.status !== 'clarify' && typeof task.message === 'string') {
    const suggestion = await buildSuggestion(task.message, task.studentId || 'anonymous', r.method ? { name: r.method } : null).catch(() => null)
    if (!suggestion) return r
    if (r.status === 'refused' || r.status === 'unmatched') {
      // it is an algorithms question after all: say so instead of the off-topic or unmatched reply
      const where = suggestion.algorithm ? `There is an AI-generated version you can open: ${suggestion.algorithm.name} (${suggestion.algorithm.label}).` : suggestion.pending ? 'Another student already asked for it; it is waiting for a teacher’s review.' : suggestion.canBuild ? 'I can build it for you: the Algorithm Builder writes it, checks it against an independent brute-force method, and shows it as AI-generated and not yet reviewed.' : 'Building new algorithms is turned off on this server.'
      return { ...r, status: 'needs_algorithm', message: `This needs ${suggestion.name}, which is not one of the 22 verified algorithms. ${where}`, buildSuggestion: suggestion }
    }
    return { ...r, buildSuggestion: suggestion }
  }
  return r
}

async function runSolveGraph({ message, threadId, studentId = 'anonymous' }, { llm, store, solveGraph }) {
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
    run: (task, ctx) => runCodeReviewAgent({ question: task.question, code: task.code, language: task.language }, { llm: ctx.llm, store: ctx.store, studentId: ctx.studentId, budget: ctx.budget }),
  }),
  code_grader: defineAgent({
    id: 'code_grader',
    name: 'Rubric Grader',
    role: 'Grades a reviewed submission (C, C++, Java, Python, JS/TS, Go, Rust, C# or another language) on a nine-criterion rubric: runs generated test tiers in an optional self-hosted sandbox, adds neutral similarity notes, and explains the scorecard. Never runs code on the API host.',
    systemPrompt: CODE_GRADER_SYSTEM,
    tools: CODE_GRADER_TOOLS,
    budgets: { maxTurns: 8, maxCalls: 8, maxTokens: 30000, timeMs: 60000 },
    memory: { shortTerm: 'Tool results of this grading run and the Code Review agent\'s result.', longTerm: 'Structural fingerprints (hashes, no source) of earlier submissions to the same assignment in this deployment.' },
    verifier: 'Scores come only from score_rubric (code). explain_grade is checked in code: every stated score must be one the rubric gave, the overall score must be stated, no claim that tests ran without a sandbox, no accusation about similarity or AI use, and lower confidence named for non-first-class languages; one revision, then the rule-based explanation.',
    offline: 'A fixed plan (facts → tests or "not run" → similarity → score → explain) in server/llm/mock.js; the explanation is composed from the rubric.',
    run: (task, ctx) => runGraderAgent(task, { llm: ctx.llm, sandbox: ctx.sandbox, fingerprints: ctx.fingerprints, studentId: ctx.studentId, salt: ctx.salt, budget: ctx.budget, executionAllowed: ctx.executionAllowed !== false, executionDeniedReason: ctx.executionDeniedReason }),
  }),
  builder: defineAgent({
    id: 'builder',
    name: 'Algorithm Builder',
    role: 'When a problem or a piece of code needs an algorithm outside the 22 verified built-ins (KMP, Union-Find, N-Queens, max flow, tries…), writes it as a structured spec with a step generator, runs it through a verification gate in an isolated process, and stores it as AI-generated and not yet reviewed until an admin approves it.',
    systemPrompt: BUILDER_SYSTEM,
    tools: BUILDER_TOOLS,
    budgets: { maxTurns: 10, maxCalls: 10, maxTokens: 60000, timeMs: 90000 },
    memory: { shortTerm: 'Gate results of each submission in this run.', longTerm: 'The generated-algorithm catalog (specs, verification results, review status; the creator only as a salted hash).' },
    verifier: `The verification gate (server/builder/verify.js) in code: restricted-code parser, input schema, step format and view contract, determinism, an independent oracle on random and edge inputs, and complexity growth. ${MAX_SUBMISSIONS} submissions at most (the first and two revisions). report_result is checked against what the tools established.`,
    offline: 'Hand-written recipes (server/builder/recipes.js) submitted through the same gate; with no recipe, an honest failure that names the closest verified algorithm.',
    run: (task, ctx) => runBuilderAgent(task, { llm: ctx.llm, generated: ctx.generated, sandbox: ctx.builderSandbox, studentId: ctx.studentId, budget: ctx.budget }),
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
    role: 'Plans what one student should do next (review, practise, learn, quiz) with spaced repetition, spreads it over their study days around their exams and deadlines, and answers their own questions about their calendar, reviews and progress (v11).',
    systemPrompt: COACH_SYSTEM,
    tools: [...new Set([...COACH_TOOLS, ...COACH_ASK_TOOLS])],
    budgets: { maxTurns: 12, maxCalls: 14, maxTokens: 40000, timeMs: 30000 },
    memory: { shortTerm: 'Tool results of this run.', longTerm: 'profile.plan (with revision number), profile.reviews (spaced-repetition due dates), profile.prefs (goal, level, focus, study days and hours), profile.events (important dates), profile.done (sessions done), quiz history, studied topics, struggles, code-review mistakes.' },
    verifier: 'Plan mode: save_plan is checked in code (catalog ids, no duplicates, 1-6 items, prerequisites before dependants, reviews only of topics already met); one more try, then the rule-based plan. Ask mode: answer_student is checked in code (every date must come from a tool result; nothing may be claimed as added, removed or marked unless a tool did it); one more try, then an answer composed from the calendar.',
    offline: 'Deterministic plan (due reviews, exam topics, weak quiz topics, struggles, then ready topics at the student’s level and focus) and, in ask mode, rule-based intents (today, week, reviews, next exam, progress, add/remove a date, review done) over the same tools.',
    run: (task, ctx) => (task.question ? runCoachAsk({ question: task.question, pending: task.pending, today: task.today || ctx.today }, { llm: ctx.llm, store: ctx.store, studentId: ctx.studentId }) : runCoach({ goal: task.goal, today: task.today || ctx.today }, { llm: ctx.llm, store: ctx.store, studentId: ctx.studentId })),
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
