// v13 Feature 1: multi-language Code Review (lexer, language detection, static analysis, report).
import test from 'node:test'
import assert from 'node:assert/strict'
import { lex } from '../server/review/lexer.js'
import { detectLanguage, resolveLanguage, normalizeLanguage } from '../server/review/languages.js'
import { analyzeStructure } from '../server/review/analyze.js'
import { analyzeSubmission, declarationsReport } from '../server/review/report.js'
import { runCodeReviewAgent } from '../server/agents/codeReviewAgent.js'
import { createMock } from '../server/llm/mock.js'
import { SAMPLES } from './v13-samples.mjs'

test('lexer: comments are blanked with line numbers kept; strings are kept in code and blanked in the skeleton', () => {
  const { tokens, code, skeleton, comments } = lex('int a = 1; // gets(x)\n/* two\nlines */ char *s = "gets(y)";', 'c')
  assert.equal(code.split('\n').length, 3)
  assert.ok(!code.includes('gets(x)'))
  assert.ok(code.includes('"gets(y)"'))
  assert.ok(!skeleton.includes('gets(y)'))
  assert.equal(comments.length, 2)
  assert.equal(tokens.find((t) => t.v === 'char').line, 3)
  const py = lex('x = 1  # note\ns = """doc\nstring"""\ny = 2', 'hash')
  assert.ok(!py.code.includes('note'))
  assert.equal(py.tokens.find((t) => t.v === 'y').line, 4)
})

test('language detection: every first-class sample is recognised with at least medium confidence', () => {
  for (const [id, s] of Object.entries(SAMPLES)) {
    const d = detectLanguage(s.code)
    assert.equal(d.id, id, `${id} detected as ${d.id}`)
    assert.notEqual(d.confidence, 'low', id)
    assert.equal(d.firstClass, true)
  }
  const kt = detectLanguage('fun main() {\n  val xs = listOf(1, 2)\n  println(xs)\n}')
  assert.equal(kt.id, 'kotlin')
  assert.equal(kt.firstClass, false)
  assert.equal(detectLanguage('hello there').id, 'unknown')
})

test('resolveLanguage: the student choice wins; requests without a language stay C unless clearly another language', () => {
  assert.equal(normalizeLanguage('C++'), 'cpp')
  assert.equal(normalizeLanguage('c#'), 'csharp')
  assert.equal(resolveLanguage('python', 'int main(){}').id, 'python')
  assert.equal(resolveLanguage(undefined, 'int main(){ return 0; }', { legacyC: true }).id, 'c')
  assert.equal(resolveLanguage(undefined, SAMPLES.java.code, { legacyC: true }).id, 'java')
  assert.equal(resolveLanguage('auto', SAMPLES.rust.code).id, 'rust')
  const other = resolveLanguage('kotlin', 'fun main() {}')
  assert.equal(other.firstClass, false)
})

test('static analysis: complexity, recursion and language rules for every first-class language', () => {
  for (const [id, s] of Object.entries(SAMPLES)) {
    const a = analyzeStructure(s.code, id, id === 'python' ? 'hash' : 'c')
    assert.match(a.complexity.time, s.expect.time, `${id}: ${a.complexity.time}`)
    for (const kind of s.expect.issues || []) assert.ok(a.issues.some((i) => i.kind === kind), `${id}: expected issue ${kind}, got ${a.issues.map((i) => i.kind)}`)
    for (const i of a.issues) assert.ok(i.line >= 1 && i.line <= a.lines, `${id}: issue line ${i.line}`)
  }
})

test('static analysis: recursion shapes (divide and conquer, exponential, logarithmic) and loop depth', () => {
  const fib = analyzeStructure('function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2) }', 'javascript')
  assert.match(fib.complexity.time, /2\^n/)
  const bs = analyzeStructure('def bs(a, lo, hi, t):\n    if lo > hi:\n        return -1\n    mid = (lo + hi) // 2\n    if a[mid] == t:\n        return mid\n    if a[mid] < t:\n        return bs(a, mid + 1, hi, t)\n    return bs(a, lo, mid - 1, t)\n', 'python', 'hash')
  assert.match(bs.complexity.time, /log n/)
  const go = analyzeStructure('package main\nfunc f(a []int) {\n  for i := 0; i < len(a); i++ {\n    for j := 0; j < i; j++ {\n      for k := 0; k < j; k++ {\n      }\n    }\n  }\n}', 'go')
  assert.equal(Math.max(...go.loops.map((l) => l.depth)), 3)
  assert.match(go.complexity.time, /n³/)
  const hidden = analyzeStructure('function f(a, b) {\n  for (const x of a) {\n    if (b.includes(x)) return true\n  }\n}', 'javascript')
  assert.match(hidden.complexity.time, /n²/)
  assert.ok(hidden.issues.some((i) => i.kind === 'hidden_linear'))
})

test('rule hits inside comments or strings are ignored where the rule reads code only', () => {
  const a = analyzeStructure('#include <iostream>\n// system("rm -rf /")\nint main() { std::cout << "eval(x)"; }', 'cpp')
  assert.ok(!a.issues.some((i) => i.kind === 'system'))
})

test('report for non-C languages has exactly the fields of the C report', () => {
  const s = SAMPLES.python
  const lang = resolveLanguage('python', s.code)
  const r = analyzeSubmission({ question: s.question, code: s.code, lang, analysis: analyzeStructure(s.code, 'python', 'hash'), detected: null })
  for (const k of ['status', 'language', 'generatedAt', 'agents', 'assignment', 'detected', 'recommendation', 'alternatives', 'metrics', 'issues', 'limitations', 'summary']) assert.ok(k in r, k)
  assert.equal(r.metrics.length, 15)
  assert.equal(r.language, 'Python')
  assert.throws(() => analyzeSubmission({ question: '', code: 'x', lang, analysis: analyzeStructure('x', 'python', 'hash') }), /required/)
  assert.ok(declarationsReport('let mut v: Vec<i32> = vec![];\nlet n: i64 = 3;', 'rust').some((d) => d.name === 'n' && d.bytes === 8))
})

test('Code Review agent: every first-class language runs the same tools offline and the verifier passes', async () => {
  for (const [id, s] of Object.entries(SAMPLES)) {
    const r = await runCodeReviewAgent({ question: s.question, code: s.code, language: id }, { llm: createMock(), studentId: 'anonymous' })
    // the five analysis tools and the explanation always run; link_to_visualizer only when there is a catalog algorithm to link
    for (const t of ['detect_algorithm', 'analyze_complexity', 'find_unsafe_patterns', 'variable_memory_report', 'recommend_better_algorithm', 'explain_for_student']) assert.ok(r.agentReview.toolSteps.includes(t), `${id}: ${t}`)
    assert.equal(r.agentReview.verified, true, `${id}: ${r.agentReview.explanation}`)
    assert.equal(r.agentReview.language.id, id)
    assert.equal(r.agentReview.neverExecuted, true)
    if (s.expect.detected) assert.equal(r.agentReview.detected.id, s.expect.detected, id)
  }
})

test('Code Review agent: a language that is not first-class gets the generic review, labelled lower confidence', async () => {
  const r = await runCodeReviewAgent({ question: 'Sort the numbers.', code: 'fun main() {\n  val xs = listOf(3, 1, 2)\n  for (x in xs.sorted()) println(x)\n}', language: 'auto' }, { llm: createMock() })
  assert.equal(r.agentReview.language.firstClass, false)
  assert.equal(r.language, 'Kotlin')
  assert.ok(r.issues.some((m) => /not a first-class language/.test(m)))
  assert.equal(r.agentReview.complexity.confidence, 'low')
})

test('a Python membership test on a list inside a loop counts as a hidden linear scan, a set does not', async () => {
  const { analyzeStructure } = await import('../server/review/analyze.js')
  const list = analyzeStructure('def f(a, b):\n    t = 0\n    for x in a:\n        if x in b:\n            t += 1\n    return t\n', 'python', 'hash')
  assert.ok(list.issues.some((i) => i.kind === 'hidden_linear' && i.line === 4))
  assert.match(list.complexity.time, /n²/)
  const set = analyzeStructure('def f(a, b):\n    s = set(b)\n    t = 0\n    for x in a:\n        if x in s:\n            t += 1\n    return t\n', 'python', 'hash')
  assert.ok(!set.issues.some((i) => i.kind === 'hidden_linear'))
  assert.doesNotMatch(set.complexity.time, /n²/)
})

test('an unidentified algorithm is not described as "looks like Not confidently identified"', async () => {
  const { composeExplanation } = await import('../server/agents/codeReviewAgent.js')
  const t = composeExplanation({ detect_algorithm: { id: null, name: 'Not confidently identified' }, analyze_complexity: { time: 'O(n)', space: 'O(1)' } })
  assert.doesNotMatch(t, /looks like Not/)
  assert.match(t, /could not confidently identify/)
})
