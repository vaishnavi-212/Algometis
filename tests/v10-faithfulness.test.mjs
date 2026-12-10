import test from 'node:test'
import assert from 'node:assert/strict'
import { compareWithStory, verifyIssues, runFaithfulness } from '../server/agents/faithfulness.js'
import { buildSolveGraph, freshInput } from '../server/agent/solveGraph.js'
import { createMock } from '../server/llm/mock.js'
import { createStorage } from '../server/storage/index.js'

const STORY = 'In the attendance list 34, 7, 23, 32, 5, 62, 42, 15 find roll number 42 for Priya.'

test('compare_with_story lists story numbers and names the input leaves out', () => {
  const c = compareWithStory(STORY, { algorithmId: 'linear_search', input: { values: [34, 7, 23, 1, 2, 3], target: 42 } })
  assert.deepEqual(c.missingNumbers, [32, 5, 62, 15])
  assert.deepEqual(c.missingNames, ['Priya'])
  assert.deepEqual(c.extraNumbers, [1, 2, 3])
})

test('verifier keeps only issues that quote the story', () => {
  const { kept, dropped } = verifyIssues([{ quote: '62, 42', problem: 'dropped' }, { quote: 'roll number 99', problem: 'invented' }, { quote: '', problem: 'empty' }], STORY)
  assert.equal(kept.length, 1)
  assert.equal(dropped.length, 2)
})

function scripted(faith) {
  const base = createMock()
  const calls = { faithfulness: 0, executorBriefs: [] }
  return {
    calls,
    llm: {
      async chat(args) {
        if (args.purpose === 'faithfulness') {
          calls.faithfulness++
          return { ...(await faith(args)), label: 'scripted', isMock: false }
        }
        if (args.purpose === 'executor') calls.executorBriefs.push(args.messages.filter((m) => m.role === 'user').at(-1).content)
        return base.chat(args)
      },
    },
  }
}
const tc = (name, args = {}) => ({ text: '', toolCalls: [{ id: `${name}${Math.random()}`, name, args }] })
const run = (llm, story = STORY) => buildSolveGraph().invoke(freshInput('f', story), { threadId: `t${Math.random()}`, context: { llm, store: createStorage({ kind: 'memory' }).profiles } })

test('a valid flag sends exactly one revision back to the executor; the deterministic critic still decides', async () => {
  const { llm, calls } = scripted(async (args) => {
    const compared = args.messages.some((m) => m.role === 'tool' && m.name === 'compare_with_story')
    return compared ? tc('submit_verdict', { verdict: 'revise', issues: [{ quote: 'roll number 42', problem: 'Check the target.' }] }) : tc('compare_with_story')
  })
  const out = await run(llm)
  assert.equal(out.status, 'done')
  assert.equal(calls.faithfulness, 2, 'one loop: compare, then verdict; it does not run again after the revision')
  assert.match(calls.executorBriefs.at(-1), /^FAITHFULNESS REVIEW/)
  assert.deepEqual(out.path.filter((n) => ['executor', 'faithfulness', 'critic'].includes(n)), ['executor', 'faithfulness', 'executor', 'faithfulness', 'critic'])
  const t = out.state.trace.filter((e) => e.node === 'faithfulness')
  assert.ok(t.some((e) => /one revision requested/.test(e.title)))
  assert.equal(out.state.response.recommendation.algorithmId, 'linear_search')
})

test('an invented quote is dropped by the verifier, so no revision happens', async () => {
  const { llm, calls } = scripted(async (args) => (args.messages.some((m) => m.role === 'tool') ? tc('submit_verdict', { verdict: 'revise', issues: [{ quote: 'a list of 500 names', problem: 'made up' }] }) : tc('compare_with_story')))
  const out = await run(llm)
  assert.equal(out.state.response.status, 'done')
  assert.ok(!calls.executorBriefs.some((b) => b.startsWith('FAITHFULNESS')))
  assert.ok(out.state.trace.some((e) => e.node === 'faithfulness' && e.kind === 'check' && e.ok === false))
})

test('the critic may only flag: an unknown tool is refused and its LLM failing does not fail the run', async () => {
  const r = await runFaithfulness({ story: STORY, submission: { algorithmId: 'linear_search', input: { values: [1, 2], target: 1 } } }, { llm: { chat: async () => tc('submit_recommendation', { algorithmId: 'binary_search' }) }, maxTurns: 2 })
  assert.equal(r.verdict, 'ok')
  assert.ok(r.trace.some((e) => e.kind === 'tool_result' && /not allowed/.test(e.detail)))
  const down = await runFaithfulness({ story: STORY, submission: { algorithmId: 'x', input: {} } }, { llm: { chat: async () => { throw new Error('down') } } })
  assert.equal(down.verdict, 'ok')
  assert.equal(down.skipped, true)
})

test('offline: the critic runs on every solve, approves faithful input, and flags data that drops most of the story', async () => {
  const out = await run(createMock())
  assert.ok(out.path.includes('faithfulness'))
  assert.equal(out.state.faithfulness.verdict, 'ok')
  const r = await runFaithfulness({ story: STORY, submission: { algorithmId: 'linear_search', input: { values: [1, 2, 3], target: 4 } } }, { llm: createMock() })
  assert.equal(r.verdict, 'revise')
  assert.ok(r.issues.every((i) => STORY.includes(i.quote)))
})
