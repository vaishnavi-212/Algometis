// Offline demo "LLM". It is NOT AI: it is a small rule-based stand-in that speaks the same
// tool-calling protocol as a real model, so the whole agent graph (router → analyzer →
// clarify → executor tool loop → critic → explainer) runs end-to-end without an API key.
// It understands far fewer phrasings than a real LLM and uses sample data instead of
// building data from your story. Set LLM_PROVIDER + LLM_API_KEY for the real thing.

import { learningRequest, localLesson } from '../agent/learning.js'
import { extractFromStory } from '../../shared/storyParser.js'

const FAMILY_PATTERNS = [
  ['ordering', /prerequisite|depends on|dependenc|before (you|we|i) can|order (of|my|the|these|our)? ?(tasks|courses|subjects|steps|modules|chapters)|course order|build order|schedule tasks with|\bbefore\b[^.]*\bbefore\b|\bneeds\b[^.]*\band\b[^.]*\bbefore\b/],
  ['mst', /connect (all|every|each)|minimum (total )?(cable|wire|pipe|cost to connect)|cable|wiring|pipeline network|lay (roads|pipes)|spanning|link all/],
  ['shortest_path', /shortest|fastest|quickest|cheapest (route|path|way)|route|path from|distance from|navigation|travel time|minimum time to reach|distance table|distances? between (every|all|each) pair/],
  ['traversal', /reachable|can .* reach|spread|explore|maze|connected to|friends of friends|degrees of separation|visit every|crawl|introductions? .*\breach\b|\bknows\b.*\bknows\b/],
  ['knapsack', /knapsack|bag|backpack|capacity|budget|truck|carry|pack .* (value|worth)|maximi[sz]e (value|profit)/],
  ['scheduling', /schedul|meeting|events?|seminar|hall|booking|non-?overlapping|time ?slots?|activities/],
  ['sequence_similarity', /similar|common (part|subsequence)|plagiari|dna|\bdiff\b|diff tool|compare (two )?(strings|texts|sequences)|matching characters|typo|misspel|spell ?check|autocorrect|edit distance|levenshtein|keystrokes|how many (edits|changes|letters)/],
  ['coin_change', /coins?|tokens?|denomination|change (for|of)|currency notes|make (an )?amount/],
  // v10: \bsort(s|ing)?\b, not \bsort: "sorted"/"unsorted" describe data in search stories
  ['sort', /\bsort(s|ing)?\b|\brank|leaderboard|arrange|order (them|by|students|items)|ascending|descending/],
  ['search', /search|find|look ?up|locate|check if .* (exists|present)|is .* in the list/],
]

export function guessFamily(text) {
  const t = text.toLowerCase()
  for (const [fam, re] of FAMILY_PATTERNS) if (re.test(t)) return fam
  return null
}

const DSA_TERMS = /algorithm|bfs|dfs|dijkstra|bellman|floyd|prim|kruskal|sort|search|graph|tree|heap|stack|queue|dynamic programming|\bdp\b|greedy|complexity|big ?o|recursion|knapsack|lcs|hash/

function yesNo(text) {
  const t = text.toLowerCase()
  if (/\b(no|not|never|can't|cannot|don't|doesn't|whole|all or nothing|same|equal|hops?)\b/.test(t)) return false
  if (/\b(yes|yeah|yep|sure|they do|can|different|vary|split|partial|negative)\b/.test(t)) return true
  return null
}

function analyze(conversationText, pending = []) {
  const t = conversationText.toLowerCase()
  const family = guessFamily(t)
  const parsed = family ? extractFromStory(family, conversationText) : { input: null }
  const hasWeights = parsed.input?.edges?.some((e) => e.weight != null)
  const constraints = {}
  const missing = []
  const assumptions = []
  const lastAnswer = conversationText.split('\n').filter(Boolean).at(-1) || ''
  const sizeMatch = t.match(/\b(\d{2,7})\s+(?:[a-z]+\s+)?(students|places|cities|stops|hostels|items|records|users|nodes|tasks|courses|events|people|houses|towns|villages|employees|products)\b/)
  if (sizeMatch) constraints.size = Number(sizeMatch[1])
  if (family === 'shortest_path') {
    const weightWords = /minute|min\b|km|kilomet|time|cost|distance|price|fare|₹|rs\b|hours?/.test(t)
    const hopWords = /stops|hops|steps|transfers|introductions/.test(t)
    if (pending.includes('weighted')) constraints.weighted = yesNo(lastAnswer) ?? true
    else if (hasWeights || weightWords) constraints.weighted = true
    else if (hopWords) constraints.weighted = false
    else missing.push({ field: 'weighted', question: 'Do the links have different costs (like travel time or distance), or does every hop count the same?' })
    if (/negative|cashback|refund|discount|earn/.test(t)) constraints.negativeWeights = true
    if (/every pair|all pairs|between (all|every|any two)|distance table/.test(t)) constraints.allPairs = true
    if (/straight[- ]line|as the crow flies|coordinates|estimat\w* (the )?(distance|cost|time) (left|remaining|to go|to the)|heuristic|\ba\*|a-star|a star search|gps|grid map/.test(t)) constraints.heuristic = true
  }
  if (family === 'sequence_similarity' && /typo|misspel|spell|autocorrect|edit distance|levenshtein|keystrokes|insert|delet|replac|how many (edits|changes|letters)/.test(t)) constraints.needEdits = true
  if (family === 'traversal') constraints.needShortestHops = /fewest|minimum (number of )?(steps|hops)|shortest|degrees|how many (introductions|hops|steps|jumps)/.test(t)
  if (family === 'knapsack') {
    if (pending.includes('itemsDivisible')) constraints.itemsDivisible = yesNo(lastAnswer) ?? false
    else if (/whole|all or nothing|can'?t be split|cannot be split|can'?t split|cannot split|not be split|no splitting|indivisible|can'?t be divided|cannot be divided/.test(t)) constraints.itemsDivisible = false
    else if (/split|fraction|partial|liquid|grain|kg of|litre|sand/.test(t)) constraints.itemsDivisible = true
    else missing.push({ field: 'itemsDivisible', question: 'Can an item be partly taken (like 2 kg out of 5 kg of rice), or is each item all-or-nothing?' })
  }
  if (family === 'sort') {
    if (/stable|same order|ties|equal/.test(t)) constraints.needStable = true
    if (/nearly|almost|mostly sorted|few new/.test(t)) constraints.nearlySorted = true
    if (/memory|ram|in place|in-place/.test(t)) constraints.memoryLimited = true
  }
  if (family === 'search' && /many times|repeatedly|again and again|thousands of (searches|queries|times)|every day|times a day|per day/.test(t)) constraints.manyQueries = true
  if (family === 'scheduling' && /priority|important|weight|value/.test(t)) constraints.weightedPriorities = true
  if (!constraints.size) assumptions.push('No real-world size given; using a typical size for this kind of problem.')
  return { problemType: family, constraints, missing, assumptions, summary: conversationText.split('\n')[0].slice(0, 300), entities: [] }
}

/** v10: the same rules, exported for agents that need constraints from text offline (Code Review). */
export const analyzeStory = (text) => analyze(String(text || ''), [])

// v10: deterministic tool plans for the new agents. Each step looks at which tools already
// returned results and calls the next one; it ends with the agent's finishing tool.
function codeReviewStep(hint) {
  const r = hint.results || {}
  const call = (name, args = {}) => ({ text: '', toolCalls: [{ id: `mock_${name}_${Object.keys(r).length}_${hint.verifierAttempts || 0}`, name, args }] })
  for (const name of ['detect_algorithm', 'analyze_complexity', 'find_unsafe_patterns', 'variable_memory_report', 'recommend_better_algorithm']) if (!r[name]) return call(name)
  const linkId = r.recommend_better_algorithm.best || r.detect_algorithm.id
  if (linkId && !r.link_to_visualizer) return call('link_to_visualizer', { algorithmId: linkId })
  return call('explain_for_student', { explanation: hint.composed })
}

// v13: the Rubric Grader's fixed plan: facts → tests (or "not run") → similarity → score → explain.
function graderStep(hint) {
  const r = hint.results || {}
  const call = (name, args = {}) => ({ text: '', toolCalls: [{ id: `mock_${name}_${Object.keys(r).length}_${hint.verifierAttempts || 0}`, name, args }] })
  for (const name of ['get_review_facts', 'run_tests', 'similarity_check', 'score_rubric']) if (!r[name]) return call(name)
  return call('explain_grade', { explanation: hint.composed })
}

function faithfulnessStep(hint) {
  const r = hint.results || {}
  const call = (name, args = {}) => ({ text: '', toolCalls: [{ id: `mock_${name}`, name, args }] })
  if (!r.compare_with_story) return call('compare_with_story')
  const c = r.compare_with_story
  // Offline rule: only flag real data (not example data) that drops most of the story's numbers.
  const flag = !c.inputIsExample && c.storyNumbers.length >= 3 && c.missingNumbers.length * 2 > c.storyNumbers.length
  if (!flag) return call('submit_verdict', { verdict: 'ok', issues: [] })
  return call('submit_verdict', { verdict: 'revise', issues: c.missingNumbers.slice(0, 3).map((n) => ({ quote: String(n), problem: `The story mentions ${n}, but the input does not use it.` })) })
}

function quizStep(hint) {
  const made = hint.made || []
  const call = (name, args = {}) => ({ text: '', toolCalls: [{ id: `mock_${name}_${made.length}`, name, args }] })
  if (!hint.historyLoaded) return call('get_quiz_history')
  const good = made.filter((q) => q.verified === true)
  if (good.length >= hint.count || made.length >= hint.count * 3) return call('publish_quiz', { questionIds: good.map((q) => q.id) })
  const open = made.find((q) => q.verified == null)
  if (open && !open.worded) return call('write_wording', { questionId: open.id, text: open.template })
  if (open) return call('verify_question', { questionId: open.id })
  const topic = hint.topics[Math.min(made.length, hint.topics.length - 1)]
  return call('make_question', { algorithmId: topic })
}

function coachStep(messages, hint) {
  const done = new Set(messages.filter((m) => m.role === 'tool').map((m) => m.name))
  const n = messages.length
  const call = (name, args = {}) => ({ text: '', toolCalls: [{ id: `mock_${name}_${n}`, name, args }] })
  if (!done.has('get_profile')) return call('get_profile')
  if (!done.has('get_quiz_history')) return call('get_quiz_history')
  if (!done.has('get_calendar')) return call('get_calendar', { days: 21 })
  const scheduled = new Set((hint.scheduled || []).map((s) => s.algorithmId))
  const weak = (hint.weak || []).find((id) => !scheduled.has(id))
  if (weak) return call('schedule_review', { algorithmId: weak, days: 1, reason: 'Weak quiz results: review tomorrow.' })
  const learn = (hint.proposal || []).find((it) => it.action === 'learn')
  if (learn && !done.has('get_prerequisites')) return call('get_prerequisites', { algorithmId: learn.algorithmId })
  return call('save_plan', { items: hint.proposal })
}

// v13: the Algorithm Builder. Offline it submits a hand-written recipe (server/builder/recipes.js)
// through the same verification gate; with no recipe it reports an honest failure.
function builderStep(hint) {
  const f = hint.facts || {}
  const done = new Set(hint.done || [])
  const call = (name, args = {}) => ({ text: '', toolCalls: [{ id: `mock_${name}_${done.size}_${f.submissions || 0}`, name, args }] })
  if (!done.has('check_catalog')) return call('check_catalog', { name: hint.name })
  if (f.existing || f.stored) return call('report_result', { status: f.stored ? 'verified' : 'exists', message: hint.composed })
  if (hint.recipe && !done.has('get_step_format')) return call('get_step_format', { view: hint.recipe.view })
  if (hint.recipe && (f.submissions || 0) === 0) return call('submit_spec', { spec: hint.recipe })
  return call('report_result', { status: 'failed', message: hint.composed })
}

// v11: the Coach answering the student's own questions (intent rules over the calendar tools)
function coachAskStep(hint) {
  const r = hint.results || {}
  const call = (name, args = {}) => ({ text: '', toolCalls: [{ id: `mock_${name}_${Object.keys(r).length}_${hint.attempts || 0}`, name, args }] })
  const it = hint.intent || { intent: 'today' }
  if (!r.get_calendar) return call('get_calendar', { days: 14 })
  if (it.intent === 'progress' && !r.get_profile) return call('get_profile')
  if (it.intent === 'exam_topics' && !r.set_exam_topics) return call('set_exam_topics')
  if (it.intent === 'add_event' && !r.add_important_date) return call('add_important_date', { title: it.title, date: it.date, type: it.type, topics: it.topics })
  if (it.intent === 'remove_event' && !r.remove_important_date && hint.removeId) return call('remove_important_date', { eventId: hint.removeId })
  if (it.intent === 'review_done' && !r.mark_review_done) return call('mark_review_done', { algorithmId: it.algorithmId })
  return call('answer_student', { answer: hint.composed })
}

const lastUserIndex = (messages) => {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') return i
  return -1
}

function executorStep(messages, hint) {
  const since = messages.slice(lastUserIndex(messages) + 1)
  const results = Object.fromEntries(since.filter((m) => m.role === 'tool').map((m) => [m.name, JSON.parse(m.content)]))
  const call = (name, args) => ({ text: '', toolCalls: [{ id: `mock_${name}_${since.length}`, name, args }] })
  // the inputJson used in the most recent validate_input call
  const lastValidateArgs = since.filter((m) => m.role === 'assistant').flatMap((m) => m.toolCalls || []).filter((t) => t.name === 'validate_input').at(-1)?.args

  if (!results.extract_data_from_story) return call('extract_data_from_story', { problemType: hint.problemType })
  const draft = results.extract_data_from_story.draftInput
  if (!results.search_catalog) return call('search_catalog', { problemType: hint.problemType, constraints: hint.constraints, ...(draft ? { inputJson: JSON.stringify(draft) } : {}) })
  const best = results.search_catalog.best
  if (!best) return { text: 'No suitable algorithm in the catalog.', toolCalls: [] }
  if (!results.get_input_schema) return call('get_input_schema', { algorithmId: best })
  const example = () => {
    const ex = structuredClone(results.get_input_schema.example)
    ex.meta = { ...(ex.meta || {}), title: hint.summary || ex.meta?.title, note: 'Example values: your message did not contain usable numbers. Edit them to match your case.' }
    return JSON.stringify(ex)
  }
  if (!results.validate_input) return call('validate_input', { algorithmId: best, inputJson: draft ? JSON.stringify(draft) : example() })
  if (!results.validate_input.valid) {
    if (lastValidateArgs.inputJson !== example()) return { text: `My parsed data fails validation (${results.validate_input.errors[0]}); I will use example values instead.`, toolCalls: [{ id: `mock_validate2_${since.length}`, name: 'validate_input', args: { algorithmId: best, inputJson: example() } }] }
    return { text: 'Even the example input failed validation.', toolCalls: [] }
  }
  const inputJson = lastValidateArgs.inputJson
  const isExample = !draft || inputJson !== JSON.stringify(draft)
  const alt = (results.search_catalog.ranking || []).find((r) => r.id !== best && r.status !== 'rejected')
  if (!results.compare_algorithms) return call('compare_algorithms', { algorithmIds: alt ? [best, alt.id] : [best], inputJson })
  return call('submit_recommendation', { algorithmId: best, inputJson, inputIsExample: isExample, alternatives: alt ? [alt.id] : [] })
}

function tutorStep(messages, hint) {
  const since = messages.slice(lastUserIndex(messages) + 1)
  const results = Object.fromEntries(since.filter((m) => m.role === 'tool').map((m) => [m.name, JSON.parse(m.content)]))
  const q = (hint.question || '').toLowerCase()
  const call = (name, args) => ({ text: '', toolCalls: [{ id: `mock_${name}_${since.length}`, name, args }] })
  const stepMatch = q.match(/step\s*(\d+)/)
  if (stepMatch && !results.jump_to_step) return call('jump_to_step', { index: Number(stepMatch[1]) - 1 })
  if (hint.inputKind?.startsWith('array') && /what if|sorted|reverse|already/.test(q) && !results.run_with_custom_input) {
    const vals = [...hint.input.values].sort((a, b) => a - b)
    if (/reverse|descending/.test(q)) vals.reverse()
    return call('run_with_custom_input', { inputJson: JSON.stringify({ ...hint.input, values: vals, itemLabels: undefined }) })
  }
  if (!results.get_step) return call('get_step', { index: stepMatch ? Number(stepMatch[1]) - 1 : hint.stepIndex })
  const s = results.get_step
  let text = `At step ${s.index + 1} (line ${s.lineNumber}): ${s.message}\n\nWhy: ${s.why}`
  const vars = Object.entries(s.vars || {}).map(([k, v]) => `${k} = ${v}`).join(', ')
  if (vars) text += `\n\nVariables right now: ${vars}.`
  if (results.run_with_custom_input) {
    const r = results.run_with_custom_input
    text = r.ok ? `I re-ran it on your modified data: ${r.summary} It took ${r.animationSteps} animation steps (stats: ${JSON.stringify(r.stats)}). The visualizer now shows that run.` : `That input is not valid: ${r.errors.join('; ')}`
  }
  if (results.jump_to_step) text = `Jumped to step ${results.jump_to_step.index + 1}. ` + text
  return { text: text + '\n\n(Offline demo tutor: answers are built from the step data. Connect an LLM for free-form explanations.)', toolCalls: [] }
}

// v10 Supervisor: deterministic routing rules with the same tool protocol (handoff_to / ask_student / finish).
const WANTS_EXPLAIN = /\b(explain|walk me through|step by step|step-by-step|how does (it|that|this) work|teach me|show me how)\b/i
const WANTS_QUIZ = /\b(quiz|test) me\b|\bgive me (a )?(short )?(quiz|test)\b|\bpractice questions\b|^\s*quiz\b/i
const WANTS_PLAN = /what (should|do|can) i (study|learn|revise|do) next|study plan|learning (path|plan)|what to (study|learn|revise)|plan my (study|learning|week)|what should i revise/i
// v11: questions about the student's own calendar, reviews, dates and progress go to the Coach (ask mode)
const WANTS_COACH = /\bmy (calendar|schedule|exams?|deadlines?|reviews?|plan|progress|streak|study (plan|days?)|important dates?)\b|\b(add|remind|put|note|save|remove|delete|cancel)\b.*\b(exam|test|deadline|assignment|interview|contest|mid-?sem|end-?sem|viva)\b|\bwhat should i (do|study|revise) (today|tomorrow|this week)\b|\bpending reviews?\b|\breviews? (due|pending)\b|\b(due|pending) reviews?\b|\bwhen is my\b|\bhow am i doing\b|\b(i )?(reviewed|revised)\b.*\breview\b|\bmark\b.*\breview\b.*\bdone\b/i
function supervisorStep(hint) {
  const call = (name, args) => ({ text: '', toolCalls: [{ id: `mock_${name}_${(hint.handoffs || []).length}`, name, args }] })
  const handoffs = hint.handoffs || []
  const text = String(hint.message || '')
  const t = text.toLowerCase()
  if (!handoffs.length) {
    // v13: a yes to the walk-through offered in the previous answer
    if (hint.followUp === 'explain') return call('handoff_to', { agent: 'tutor', task: 'Explain step by step how the recommended algorithm works on the student’s data.' })
    if (hint.hasCode) return call('handoff_to', { agent: 'code_review', task: 'Review the attached C program against the assignment question.' })
    if (hint.algoId) return call('handoff_to', { agent: 'tutor', task: text })
    if (hint.calendarIntent || hint.studySupport) return call('handoff_to', { agent: 'coach', task: 'Handle the student’s calendar message.' })
    if (WANTS_QUIZ.test(t)) return call('handoff_to', { agent: 'quiz', task: 'Make a short quiz for the student.' })
    if (WANTS_PLAN.test(t)) return call('handoff_to', { agent: 'coach', task: 'Plan what the student should study next.' })
    if (WANTS_COACH.test(t) || (hint.page === 'coach' && !guessFamily(t) && !DSA_TERMS.test(t))) return call('handoff_to', { agent: 'coach', task: 'Answer the student’s question about their own study calendar.' })
    if (learningRequest(text) || localLesson(text)) return call('handoff_to', { agent: 'solve', task: 'Teach the requested concept with an example.' })
    const words = t.split(/\s+/).filter(Boolean).length
    if (!hint.asked && words < 4 && !guessFamily(t) && !DSA_TERMS.test(t)) return call('ask_student', { question: 'Could you tell me a bit more? Describe the real-world task (for example "the fastest route between 5 places"), paste your C code for a review, or ask about an algorithm.' })
    return call('handoff_to', { agent: 'solve', task: 'Find the best algorithm for the student’s problem.' })
  }
  const last = handoffs.at(-1)
  if (last.agent === 'solve' && last.status === 'done' && last.algorithmId && WANTS_EXPLAIN.test(text) && !handoffs.some((h) => h.agent === 'tutor')) return call('handoff_to', { agent: 'tutor', task: `Explain step by step how ${last.name || last.algorithmId} works on this input.` })
  // v13: look up the student's context before answering (RAG), then finish with the personalised answer
  if (!hint.retrieved) return call('retrieve_context', { query: text.slice(0, 500) })
  return call('finish', { answer: hint.composed || 'Done.', sources: hint.composedSources || [] })
}

export function createMock() {
  return {
    label: 'Offline demo mode',
    model: 'rule-based-demo',
    async chat({ messages, tools = [], purpose, hint = {} }) {
      const userText = messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n')
      const call = (name, args) => ({ text: '', toolCalls: [{ id: `mock_${name}`, name, args }] })
      switch (purpose) {
        case 'router': {
          const t = (hint.latest || userText).toLowerCase()
          if (localLesson(t) || (learningRequest(t) && !/^(?:what (?:is|are)|how do i)\b/i.test(t) && !guessFamily(t))) return call('route', { kind: 'concept_question', reason: 'The student wants to learn a topic.' })
          if (guessFamily(t)) return call('route', { kind: 'problem', reason: 'Describes a task that matches a problem pattern in the catalog.' })
          if (DSA_TERMS.test(t)) return call('route', { kind: 'concept_question', reason: 'Asks about an algorithms concept.' })
          return call('route', { kind: 'off_topic', reason: 'No learning intent or problem recognized.' })
        }
        case 'analyzer':
          return call('report_constraints', analyze(hint.conversationText || userText, hint.pendingFields || []))
        case 'executor':
          return executorStep(messages, hint)
        case 'explainer':
          return call('write_explanation', hint.template)
        case 'concept':
          return { text: hint.lesson || (hint.mentioned ? `${hint.mentioned.name} helps here. ${hint.mentioned.whenToUse}` : 'I don’t have a local lesson for that topic and no model answered. Can you share a specific example or describe the step that’s confusing?'), toolCalls: [] }
        case 'tutor':
          return tutorStep(messages, hint)
        case 'supervisor':
          return supervisorStep(hint)
        case 'code_review':
          return codeReviewStep(hint)
        case 'code_grader':
          return graderStep(hint)
        case 'builder':
          return builderStep(hint)
        case 'faithfulness':
          return faithfulnessStep(hint)
        case 'quiz':
          return quizStep(hint)
        case 'coach':
          return hint.ask ? coachAskStep(hint) : coachStep(messages, hint)
        default:
          return { text: 'OK.', toolCalls: [] }
      }
    },
  }
}
