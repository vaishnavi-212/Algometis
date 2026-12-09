import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { analyzeCSubmission, inferQuestion, detectAlgorithm, inferComplexity, variableReport } from '../server/agent/codeReview.js'
import { runCodeReviewAgent, findUnsafePatterns, verifyExplanation, detectCatalogAlgorithm, stripComments } from '../server/agents/codeReviewAgent.js'
import { runAgent, getAgent } from '../server/agents/registry.js'
import { CODE_REVIEW_TOOLS } from '../server/agents/allowlists.js'
import { createMock } from '../server/llm/mock.js'
import { createStorage } from '../server/storage/index.js'
import { startApp, postJson } from './helpers.mjs'

const BUBBLE_T = `#include <stdio.h>
int main(void) {
  int a[1000], i, j, t;
  for (i = 0; i < 1000; i++) for (j = 0; j < 999 - i; j++) if (a[j] > a[j+1]) { t = a[j]; a[j] = a[j+1]; a[j+1] = t; }
  return 0;
}`
const BINARY = `#include <stdio.h>
int binarySearch(int a[], int n, int x) {
  int lo = 0, hi = n - 1;
  while (lo <= hi) { int mid = lo + (hi - lo) / 2; if (a[mid] == x) return mid; if (a[mid] < x) lo = mid + 1; else hi = mid - 1; }
  return -1;
}
int main(void) { int a[5] = {1, 3, 5, 7, 9}; printf("%d", binarySearch(a, 5, 7)); return 0; }`
const UNSAFE = `#include <stdio.h>
#include <string.h>
#include <stdlib.h>
void main() {
  char name[10];
  int a[N];
  gets(name);
  strcpy(name, "too long for ten");
  int *p = malloc(40);
  for (int i = 0; i <= N; i++) a[i] = 0;
}`

const mem = () => createStorage({ kind: 'memory' }).profiles

// ---------- bug fixes found by the branch 3 evals (each failed before the fix) ----------

test('fix: "sorted"/"unsorted" in a search question no longer classifies it as Sorting', () => {
  assert.equal(inferQuestion('Search a sorted array of roll numbers for a given roll number.').category, 'Searching')
  assert.equal(inferQuestion('Search for a name in an unsorted list of 100 names.').category, 'Searching')
  assert.equal(inferQuestion('Sort a nearly sorted array of student marks.').category, 'Sorting')
  assert.equal(inferQuestion('Arrange 50 numbers in descending order.').category, 'Sorting')
  assert.equal(analyzeCSubmission({ question: 'Search for a name in an unsorted list.', code: BINARY }).recommendation.id, 'linear-search')
  assert.equal(analyzeCSubmission({ question: 'Search a sorted array.', code: BINARY }).recommendation.id, 'binary-search')
})

test('fix: bubble sort with any temp variable name (t) is detected', () => {
  assert.equal(detectAlgorithm(BUBBLE_T.toLowerCase())?.id, 'bubble')
})

test('fix: a binary-search loop is O(log n), not O(n)', () => {
  assert.match(inferComplexity(BINARY).time, /O\(log n\)/)
  assert.match(analyzeCSubmission({ question: 'Search a sorted array.', code: BINARY }).metrics[0].value, /O\(log n\)/)
})

// ---------- tools ----------

test('find_unsafe_patterns reports kinds with correct line numbers; comments are ignored', () => {
  const issues = findUnsafePatterns(UNSAFE)
  const at = (kind) => issues.filter((i) => i.kind === kind).map((i) => i.line)
  assert.deepEqual(at('void_main'), [4])
  assert.deepEqual(at('gets'), [7])
  assert.deepEqual(at('strcpy'), [8])
  assert.deepEqual(at('leak'), [9])
  assert.deepEqual(at('off_by_one'), [10])
  assert.deepEqual(findUnsafePatterns('/* gets(x); */\nint main(void){return 0;}'), [])
  assert.equal(stripComments('a /* x\ny */ b').split('\n').length, 2, 'line numbers kept')
})

test('catalog detection covers searches, graphs and DP, for visualizer links', () => {
  assert.equal(detectCatalogAlgorithm(BINARY).id, 'binary_search')
  assert.equal(detectCatalogAlgorithm(BUBBLE_T).id, 'bubble_sort')
  assert.equal(detectCatalogAlgorithm('for(i=1;i<=m;i++)for(j=1;j<=n;j++) if(a[i-1]==b[j-1]) dp[i][j]=dp[i-1][j-1]+1; else dp[i][j]=max(dp[i-1][j],dp[i][j-1]);').id, 'lcs')
  assert.equal(detectCatalogAlgorithm('for(k=0;k<n;k++)for(i=0;i<n;i++)for(j=0;j<n;j++) if(dist[i][k]+dist[k][j]<dist[i][j]) dist[i][j]=dist[i][k]+dist[k][j];').id, 'floyd_warshall')
})

test('verifier: rejects invented complexities, a missing recommendation, claims of running the code, and "perfect" with issues', () => {
  const facts = { results: { analyze_complexity: { time: 'O(n²) nested' } }, mentionedIds: ['merge_sort'], recommendedName: 'Merge sort', issueCount: 1 }
  assert.equal(verifyExplanation('Your bubble sort is O(n²). Merge sort would be O(n log n), which is better here.', facts).ok, true)
  const bad = verifyExplanation('I ran your code and it is perfect: O(1) time. Quick sort is best.', facts)
  assert.equal(bad.ok, false)
  assert.match(bad.problems.join(' '), /O\(1\)/)
  assert.match(bad.problems.join(' '), /Merge sort/)
  assert.match(bad.problems.join(' '), /run or compiled/)
  assert.match(bad.problems.join(' '), /perfect/)
})

// ---------- the agent loop ----------

test('offline: the agent calls all seven tools in order, the verifier passes, and the v8 report is unchanged', async () => {
  const q = 'Write a C program to sort 10000 numbers in ascending order.'
  const r = await runCodeReviewAgent({ question: q, code: BUBBLE_T }, { llm: createMock(), store: mem(), studentId: 's1' })
  assert.deepEqual(r.agentReview.toolSteps, CODE_REVIEW_TOOLS)
  assert.equal(r.agentReview.verified, true)
  assert.equal(r.agentReview.explanationSource, 'agent')
  assert.equal(r.agentReview.neverExecuted, true)
  assert.ok(r.trace.some((e) => e.kind === 'check' && e.ok === true))
  const base = analyzeCSubmission({ question: q, code: BUBBLE_T })
  for (const k of Object.keys(base)) if (k !== 'generatedAt') assert.deepEqual(r[k], base[k], `field ${k} unchanged`)
  // the catalog's own scoring (shared/scoring.js), the same rules the Solve agent uses
  assert.equal(r.agentReview.recommendation.best, 'quick_sort')
  assert.equal(r.agentReview.visualizer.url, '#/visualize/quick_sort')
  assert.match(r.agentReview.explanation, /Quick sort[\s\S]*classic report below suggests Merge Sort/)
  const stable = await runCodeReviewAgent({ question: 'Sort 10000 records and keep equal keys stable.', code: BUBBLE_T }, { llm: createMock(), store: mem() })
  assert.equal(stable.agentReview.recommendation.best, 'merge_sort')
})

function scriptedLLM(steps) {
  let i = 0
  const calls = []
  return {
    calls,
    async chat(req) {
      calls.push(req)
      const s = steps[Math.min(i++, steps.length - 1)]
      return { ...(typeof s === 'function' ? s(req) : s), label: 'scripted', isMock: false }
    },
  }
}
const tc = (name, args = {}) => ({ text: '', toolCalls: [{ id: `${name}-${Math.random()}`, name, args }] })

test('LLM path: the model picks its own order, a rejected explanation is revised once, and disallowed tools are refused', async () => {
  const llm = scriptedLLM([
    tc('find_unsafe_patterns'),
    tc('run_algorithm', { algorithmId: 'bubble_sort' }), // not in the Code Review allowlist
    tc('recommend_better_algorithm'),
    tc('explain_for_student', { explanation: 'I compiled and ran it: perfect, O(1) time. Use quick sort.' }),
    tc('explain_for_student', { explanation: 'Your code uses gets() on line 7, which can overflow. For this sorting task the rules recommend Merge sort with O(n log n) time. The code was only inspected.' }),
  ])
  const r = await runCodeReviewAgent({ question: 'Sort 1000 numbers.', code: UNSAFE }, { llm, store: mem(), studentId: 's2' })
  assert.equal(r.agentReview.explanationSource, 'agent')
  assert.equal(r.agentReview.verifierAttempts, 2)
  assert.equal(r.agentReview.mode, 'scripted')
  const refused = r.trace.find((e) => e.kind === 'tool_result' && e.tool === 'run_algorithm')
  assert.equal(refused.ok, false)
  assert.match(refused.detail, /not allowed/)
  assert.deepEqual(r.agentReview.toolSteps.slice(0, 2), ['find_unsafe_patterns', 'recommend_better_algorithm'])
  // tools the model skipped are filled in deterministically and marked in the trace
  assert.ok(r.trace.some((e) => /Filled in detect_algorithm/.test(e.title)))
  // the C code reaches the model only inside <student_code>, never as tool arguments
  const first = llm.calls[0].messages[0].content
  assert.match(first, /<student_code>[\s\S]*gets\(name\)[\s\S]*<\/student_code>/)
  assert.ok(!llm.calls[0].tools.some((t) => JSON.stringify(t.parameters).includes('code')), 'no tool takes the code as an argument')
})

test('LLM path: two failed explanations fall back to the rule-based one; a failing LLM falls back too', async () => {
  const bad = tc('explain_for_student', { explanation: 'Your program is perfect and runs in O(1) time, trust me on this one.' })
  const r = await runCodeReviewAgent({ question: 'Sort 1000 numbers.', code: UNSAFE }, { llm: scriptedLLM([bad, bad, { text: 'giving up', toolCalls: [] }]), store: mem() })
  assert.equal(r.agentReview.explanationSource, 'rules')
  assert.ok(r.trace.some((e) => /rule-based explanation/.test(e.title)))
  const broken = { async chat() { throw new Error('provider down') } }
  const r2 = await runCodeReviewAgent({ question: 'Sort 1000 numbers.', code: UNSAFE }, { llm: broken, store: mem() })
  assert.equal(r2.agentReview.explanationSource, 'rules')
  assert.equal(r2.detected.id, analyzeCSubmission({ question: 'Sort 1000 numbers.', code: UNSAFE }).detected.id)
})

test('long-term memory: a mistake repeated in a later review is flagged as recurring', async () => {
  const store = mem()
  const ctx = { llm: createMock(), store, studentId: 'repeat' }
  const first = await runCodeReviewAgent({ question: 'Sort 1000 numbers.', code: UNSAFE }, ctx)
  assert.equal(first.agentReview.issues.some((i) => i.recurring), false)
  const second = await runCodeReviewAgent({ question: 'Sort 1000 numbers.', code: UNSAFE }, ctx)
  assert.ok(second.agentReview.recurringIssues.includes('gets'))
  assert.match(second.agentReview.explanation, /earlier review/)
  assert.equal(store.getProfile('repeat').codeReviews.length, 2)
})

test('registry: Code Review declares its seven tools and runs through runAgent with usage metering', async () => {
  assert.deepEqual([...getAgent('code_review').tools], CODE_REVIEW_TOOLS)
  const usage = []
  const { result, budget } = await runAgent('code_review', { question: 'Sort 1000 numbers.', code: BUBBLE_T }, { llm: createMock(), store: mem(), studentId: 'r', usage })
  assert.equal(result.agentReview.toolSteps.length, 7)
  assert.equal(usage.length, 7, 'one metered LLM call per turn')
  assert.equal(budget.calls, 7)
})

test('the code is never compiled or executed: no process, vm or worker APIs in the review modules', () => {
  for (const f of ['server/agent/codeReview.js', 'server/agents/codeReviewAgent.js']) {
    const src = fs.readFileSync(f, 'utf8')
    assert.ok(!/child_process|node:vm|worker_threads|\beval\s*\(|new Function/.test(src), f)
  }
})

test('POST /api/agent/analyze-code: v8 fields kept, agentReview + runId + usage added, v8 400s unchanged', async (t) => {
  const app = await startApp()
  t.after(() => app.close())
  const res = await postJson(app.base, '/api/agent/analyze-code', { question: 'Sort 10000 numbers.', code: BUBBLE_T })
  assert.equal(res.status, 200)
  const r = await res.json()
  for (const k of ['status', 'language', 'generatedAt', 'agents', 'assignment', 'detected', 'recommendation', 'alternatives', 'metrics', 'issues', 'limitations', 'summary']) assert.ok(k in r, k)
  assert.equal(r.status, 'analyzed')
  assert.equal(r.agentReview.toolSteps.length, 7)
  assert.ok(r.runId && r.usage)
  const bad = await postJson(app.base, '/api/agent/analyze-code', { question: '', code: 'int main(){}' })
  assert.equal(bad.status, 400)
  assert.match((await bad.json()).error, /required/)
})

test('bug fix: the variable memory report does not count function names (int main, int sum) as variables', () => {
  const vars = variableReport('int sum(int a[], int n) { int s = 0; return s; }\nint main(void) { int x[4]; return sum(x, 4); }')
  const names = vars.map((v) => v.name)
  assert.ok(!names.includes('main'), names.join(','))
  assert.ok(!names.includes('sum'), names.join(','))
  assert.deepEqual(names, ['a', 'n', 's', 'x'])
  assert.equal(vars.find((v) => v.name === 'a').type, 'int *') // an unsized array parameter is a pointer
})
