// The Faithfulness critic agent (v10). A second opinion, between the Solve executor and the
// deterministic critic: does the input the executor built actually match the student's story?
// (Right numbers, right names, nothing invented.)
//
// It works in a tool loop:
//   compare_with_story()                 deterministic diff of the story's numbers/names vs the input
//   submit_verdict(verdict, issues[])    'ok' or 'revise'; each issue must quote the story
//
// Guardrails, enforced in code:
//   - it can only FLAG issues; it cannot change the input or the algorithm;
//   - at most ONE revision per run is sent back to the executor;
//   - verifier: every issue must quote text that really appears in the story (no invented
//     complaints); issues without a valid quote are dropped, and a 'revise' with no valid issue
//     becomes 'ok';
//   - the deterministic critic stays the final gate either way.

import { runToolLoop } from '../agent/toolLoop.js'
import { T } from '../agent/trace.js'
import { emitTrace } from '../agent/events.js'
import { FAITHFULNESS_TOOLS } from './allowlists.js'
import { delimit, DATA_RULE, neutralize } from './safety.js'

export const FAITHFULNESS_SYSTEM = `You are the Faithfulness critic of AlgoMetis. Another agent read a student's story and built input data for an algorithm. Your only job: check that the input matches the story (the numbers, names and links the student gave), and nothing important is missing or invented.

1. Call compare_with_story to see which numbers and names from the story appear in the input.
2. Call submit_verdict: "ok" if the input is faithful (or clearly marked as example data), otherwise "revise" with up to 3 issues. Each issue must include a short exact quote from the story that the input gets wrong or leaves out.

You cannot change the input yourself, and minor formatting differences are fine. ${DATA_RULE}`

export const FAITHFULNESS_TOOL_DEFS = [
  { name: 'compare_with_story', description: 'Compare the numbers and names in the story with those in the proposed input.', parameters: { type: 'object', properties: {} } },
  {
    name: 'submit_verdict',
    description: 'Finish with your verdict.',
    parameters: {
      type: 'object',
      required: ['verdict'],
      properties: {
        verdict: { type: 'string', enum: ['ok', 'revise'] },
        issues: { type: 'array', maxItems: 3, items: { type: 'object', required: ['quote', 'problem'], properties: { quote: { type: 'string', description: 'Exact words from the story.' }, problem: { type: 'string' } } } },
      },
    },
  },
]

const NUM = /-?\d+(?:\.\d+)?/g
const numbersIn = (text) => [...new Set((String(text).match(NUM) || []).map(Number))]
function valuesOf(v, out = { numbers: new Set(), strings: new Set() }) {
  if (typeof v === 'number') out.numbers.add(v)
  else if (typeof v === 'string') out.strings.add(v.toLowerCase())
  else if (Array.isArray(v)) v.forEach((x) => valuesOf(x, out))
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (k !== 'meta') valuesOf(x, out)
  return out
}
// Capitalised words and quoted phrases are the names a student usually gives (places, people, tasks).
const STOP = new Set(['I', 'A', 'An', 'The', 'We', 'My', 'Our', 'In', 'On', 'At', 'To', 'From', 'For', 'Each', 'Every', 'If', 'It', 'How', 'What', 'Which', 'Find', 'There', 'This', 'That', 'Then', 'And', 'Or', 'With', 'Can', 'Is', 'Are', 'Student', 'Assistant'])
const namesIn = (text) => [...new Set([...String(text).matchAll(/\b[A-Z][A-Za-z0-9]{1,20}\b/g)].map((m) => m[0]).filter((w) => !STOP.has(w)))]

/** Deterministic comparison of the story with the proposed input (the tool's result). */
export function compareWithStory(story, submission) {
  const input = submission?.input
  const got = valuesOf(input)
  const storyNumbers = numbersIn(story).filter((n) => Math.abs(n) < 1e7)
  const missingNumbers = storyNumbers.filter((n) => !got.numbers.has(n))
  const storyNames = namesIn(story)
  const allStrings = [...got.strings].join(' ')
  const missingNames = storyNames.filter((n) => !allStrings.includes(n.toLowerCase()))
  const extraNumbers = [...got.numbers].filter((n) => !storyNumbers.includes(n))
  return {
    algorithmId: submission?.algorithmId ?? null,
    inputIsExample: !!submission?.inputIsExample,
    storyNumbers: storyNumbers.slice(0, 40),
    missingNumbers: missingNumbers.slice(0, 20),
    extraNumbers: extraNumbers.slice(0, 20),
    storyNames: storyNames.slice(0, 30),
    missingNames: missingNames.slice(0, 20),
    note: 'Sizes like "1000 students" describe the real problem and need not appear in the small demo input.',
  }
}

/** Verifier: keep only issues whose quote really appears in the story. */
export function verifyIssues(issues, story) {
  const s = String(story).toLowerCase().replace(/\s+/g, ' ')
  const kept = []
  const dropped = []
  for (const i of Array.isArray(issues) ? issues.slice(0, 3) : []) {
    const q = String(i?.quote || '').toLowerCase().replace(/\s+/g, ' ').trim()
    if (q.length >= 2 && s.includes(q)) kept.push({ quote: String(i.quote).slice(0, 200), problem: String(i.problem || '').slice(0, 300) })
    else dropped.push(i)
  }
  return { kept, dropped }
}

/**
 * Run the critic on one submission.
 * @returns {{ verdict: 'ok'|'revise', issues, dropped, trace, comparison, skipped? }}
 */
export async function runFaithfulness({ story, submission }, { llm, maxTurns = 4 }) {
  if (!submission?.input) return { verdict: 'ok', issues: [], dropped: [], trace: [T.decision('faithfulness', 'Nothing to check', 'No input was submitted; the deterministic critic handles this.')], skipped: true }
  const results = {}
  let verdict = null
  const handlers = {
    compare_with_story: async () => (results.compare_with_story = compareWithStory(story, submission)),
    submit_verdict: async (args) => {
      verdict = args
      return { ok: true }
    },
  }
  const brief = [`STORY (data):\n${delimit('student_story', story)}`, `PROPOSED INPUT for ${submission.algorithmId}${submission.inputIsExample ? ' (marked as EXAMPLE data)' : ''}:\n${neutralize(JSON.stringify(submission.input))}`].join('\n\n')
  let loop
  try {
    loop = await runToolLoop({
      llm,
      system: FAITHFULNESS_SYSTEM,
      messages: [{ role: 'user', content: brief }],
      tools: FAITHFULNESS_TOOL_DEFS,
      handlers,
      maxTurns,
      node: 'faithfulness',
      stopTool: 'submit_verdict',
      allow: FAITHFULNESS_TOOLS,
      purpose: 'faithfulness',
      agent: 'faithfulness',
      hint: () => ({ results }),
    })
  } catch (e) {
    const t = T.error('faithfulness', 'Second opinion unavailable; continuing with the deterministic critic', e.message)
    emitTrace(t)
    return { verdict: 'ok', issues: [], dropped: [], trace: [t], skipped: true }
  }
  const trace = [...loop.trace]
  if (!verdict) {
    const t = T.decision('faithfulness', 'No verdict given: treated as ok', 'The deterministic critic remains the final gate.')
    emitTrace(t)
    return { verdict: 'ok', issues: [], dropped: [], trace: [...trace, t], comparison: results.compare_with_story ?? null }
  }
  const { kept, dropped } = verifyIssues(verdict.issues, story)
  const final = verdict.verdict === 'revise' && kept.length ? 'revise' : 'ok'
  const check = T.check('faithfulness', 'Verifier: issues must quote the story', dropped.length ? `${dropped.length} issue(s) without a real quote were dropped` : kept.length ? `${kept.length} issue(s) quote the story` : 'no issues raised', dropped.length === 0)
  const decision = T.decision('faithfulness', final === 'revise' ? `Flags ${kept.length} issue(s): one revision requested` : 'Input matches the story', final === 'revise' ? kept.map((i) => `“${i.quote}”: ${i.problem}`) : verdict.verdict === 'revise' ? 'All flagged issues were dropped by the verifier.' : 'ok')
  emitTrace(check)
  emitTrace(decision)
  return { verdict: final, issues: kept, dropped, trace: [...trace, check, decision], comparison: results.compare_with_story ?? null }
}
