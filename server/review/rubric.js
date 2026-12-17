// The grading rubric: nine criteria, each built from sub-checks. Every check states its method
// ('static' analysis, 'executed' in the external sandbox, or 'llm' judgement), a confidence, and
// evidence (line numbers, or tool output). A check that needs execution is 'not_run' unless a sandbox
// ran it; nothing is ever reported as run when it was not.
//
// Scores: pass = 10, warn = 6, fail = 2 per check; a criterion's score is the mean of its scored
// checks (0–10, one decimal). Academic integrity is never scored.

import { lineText } from './lexer.js'
import { LANGUAGES } from './languages.js'
import { aiSignal } from './fingerprint.js'

export const CRITERIA = [
  { id: 'correctness', name: 'Functional Correctness', how: 'unit tests, boundary cases, custom checkers (accept any valid answer)' },
  { id: 'complexity', name: 'Complexity & Runtime', how: 'scale tests, worst-case inputs, fast I/O checks' },
  { id: 'memory', name: 'Memory & Safety', how: 'memory limits, sanitizers, recursion depth checks' },
  { id: 'quality', name: 'Quality & Fidelity', how: 'paradigm checks, compiler/linter flags with warnings on, readability review' },
  { id: 'numeric', name: 'Numerical Precision', how: 'epsilon comparisons, stable math formulas, inf/NaN detection' },
  { id: 'contract', name: 'API & Object Lifetimes', how: 'test harnesses for signatures, container stress tests (insert/erase/resize during iteration)' },
  { id: 'sandbox', name: 'Sandbox & Optimization', how: 'sandboxed runs, output stream checks, builds at several optimisation flags' },
  { id: 'integrity', name: 'Originality & Integrity', how: 'AST similarity checks, style consistency review' },
  { id: 'diagnostics', name: 'Partial Credit & Feedback', how: 'tiered subtasks, smallest failing example' },
]

const POINTS = { pass: 10, warn: 6, fail: 2 }
const ev = (src, line, note) => ({ line, text: lineText(src, line), ...(note ? { note } : {}) })
const fromIssues = (src, issues) => issues.slice(0, 6).map((i) => ({ line: i.line, text: i.text ?? lineText(src, i.line), note: i.message }))
const worst = (issues) => (issues.some((i) => i.severity === 'high') ? 'fail' : issues.length ? 'warn' : 'pass')
const check = (name, status, method, confidence, evidence = [], detail = '') => ({ name, status, method, confidence, evidence, detail })
const notRun = (name, why) => check(name, 'not_run', 'executed', null, [], why)
const na = (name, why) => check(name, 'not_applicable', 'static', null, [], why)

const PRINT = /\b(printf|puts|cout\s*<<|cerr\s*<<|System\.(out|err)\.print|console\.(log|error)|print\s*\(|println!|eprintln!|dbg!|fmt\.Print|Console\.Write)/
const MAIN = /^(main|Main)$/

const FLOATY = /\b(float|double|f32|f64|Float|Double|decimal|Decimal)\b|\b\d+\.\d+\b|\/\s*2\.0|math\.sqrt|Math\.sqrt|sqrt\s*\(/

/** Expected function name and arity from the assignment text, when it states one. */
export function expectedSignature(question) {
  const q = String(question || '')
  const code = /`([^`]{3,120})`/.exec(q)?.[1] || /\b(?:function|method|def)\s+(?:named|called)?\s*`?([A-Za-z_]\w*)\s*\(([^)]*)\)/.exec(q)?.[0]
  const m = /([A-Za-z_]\w*)\s*\(([^)]*)\)/.exec(code || '')
  if (m && !['main', 'printf', 'print'].includes(m[1])) return { name: m[1], arity: m[2].trim() ? m[2].split(',').length : 0, text: m[0] }
  const named = /\b(?:function|method)\s+(?:named|called)\s+`?([A-Za-z_]\w*)`?/i.exec(q)
  return named ? { name: named[1], arity: null, text: named[1] } : null
}

/** The paradigm the assignment asks for, if it names one. */
export function intendedParadigm(question, recommendedId) {
  const q = String(question || '').toLowerCase()
  if (/dynamic programming|\bdp\b|memoi[sz]/.test(q)) return 'dp'
  if (/divide and conquer|divide-and-conquer|merge sort|quick ?sort|recursive(ly)?/.test(q)) return 'divide'
  if (/greedy/.test(q)) return 'greedy'
  if (/binary search|logarithmic/.test(q)) return 'halving'
  if (/\bbfs\b|breadth[- ]first|queue/.test(q)) return 'bfs'
  const byId = { merge_sort: 'divide', quick_sort: 'divide', binary_search: 'halving', knapsack_01: 'dp', lcs: 'dp', edit_distance: 'dp', coin_change: 'dp', activity_selection: 'greedy', fractional_knapsack: 'greedy', bfs: 'bfs' }
  return byId[recommendedId] || null
}

function paradigmCheck(paradigm, a, src) {
  if (!paradigm) return check('Uses the intended paradigm', 'pass', 'static', 'low', [], 'The assignment does not name a paradigm.')
  const rec = a.recursion
  const hasTable = /\b(dp|memo|table|cache)\b/.test(src)
  const ok = {
    dp: hasTable || rec.memo,
    divide: rec.functions.length > 0 && rec.branching >= 2,
    greedy: /\bsort|sorted|\.sort\b/.test(src) || a.loops.length > 0,
    halving: /O\(log n\)|n log n/.test(a.complexity.time),
    bfs: /queue|deque|Queue|VecDeque|shift\s*\(|\bhead\b/.test(src),
  }[paradigm]
  const label = { dp: 'dynamic programming (a table or memo)', divide: 'divide and conquer (two recursive calls on parts)', greedy: 'a greedy choice', halving: 'halving the search range', bfs: 'a queue (breadth-first)' }[paradigm]
  const f = a.functions.find((x) => x.recursive) || a.functions[0]
  return check('Uses the intended paradigm', ok ? 'pass' : 'warn', 'static', 'medium', f ? [ev(src, f.line)] : [], ok ? `Uses ${label}, as the assignment expects.` : `The assignment points to ${label}, which was not found in the code.`)
}

function ioEfficiency(lang, src, a) {
  const issues = []
  const inLoop = (re) => a.loops.some((l) => String(src).split('\n').slice(l.line - 1, l.endLine).some((t) => re.test(t)))
  if (lang === 'cpp' && /\bcin\s*>>/.test(src) && !/sync_with_stdio\s*\(\s*false\s*\)/.test(src)) issues.push('cin without ios::sync_with_stdio(false) is slow for large inputs')
  if (lang === 'cpp' && inLoop(/<<\s*endl/)) issues.push('endl inside a loop flushes the output every time; use "\\n"')
  if (lang === 'java' && /\bnew\s+Scanner\s*\(\s*System\.in/.test(src)) issues.push('Scanner is slow for 10⁵+ numbers; use BufferedReader')
  if (lang === 'java' && inLoop(/System\.out\.print/)) issues.push('System.out.println inside a loop; collect output in a StringBuilder')
  if (lang === 'python' && inLoop(/\binput\s*\(/)) issues.push('input() inside a loop is slow for large inputs; read sys.stdin at once')
  if (lang === 'python' && inLoop(/\bprint\s*\(/)) issues.push('print() inside a loop; join the output and print once')
  if (lang === 'csharp' && inLoop(/Console\.WriteLine/)) issues.push('Console.WriteLine inside a loop; use a StringBuilder')
  return check('I/O efficiency', issues.length ? 'warn' : 'pass', 'static', 'medium', [], issues.length ? issues.join('; ') + '.' : 'No slow input/output pattern found.')
}

function debugOutput(src, a) {
  const hits = []
  for (const f of a.functions) {
    if (MAIN.test(f.name)) continue
    String(src)
      .split('\n')
      .slice(f.line, f.endLine)
      .forEach((t, i) => {
        if (PRINT.test(t) && hits.length < 4) hits.push(ev(src, f.line + 1 + i, `inside ${f.name}()`))
      })
  }
  return check('No stray debug output', hits.length ? 'warn' : 'pass', 'static', 'medium', hits, hits.length ? 'Output printed inside helper functions mixes with the answer a judge reads.' : 'Only the main program prints.')
}

function unusedVariables(src, lang) {
  const decl = /\b(?:int|long|double|float|char|bool|boolean|var|let|const|auto|string|String|usize|i32|i64)\s+(?:mut\s+)?([A-Za-z_]\w*)\s*(?==|;|:)/g
  const out = []
  for (const m of String(src).matchAll(decl)) {
    const name = m[1]
    if (name.length < 2 && !/^[a-z]$/.test(name)) continue
    const uses = (String(src).match(new RegExp(`\\b${name}\\b`, 'g')) || []).length
    if (uses === 1 && out.length < 4) out.push({ name, line: String(src).slice(0, m.index).split('\n').length })
  }
  if (lang === 'python') return out // python has no declarations; this list stays empty
  return out
}

/**
 * Build the rubric.
 * @param {object} o
 * @param {string} o.src, o.question
 * @param {object} o.lang          resolveLanguage(...) result
 * @param {object} o.analysis      analyzeStructure(...) result
 * @param {object} [o.cIssues]     for C: findUnsafePatterns(...) (the v10 C rules, line-accurate)
 * @param {object} [o.recommendation]  recommendFromCatalog(...) (best catalog algorithm for the assignment)
 * @param {object} [o.execution]   runTests(...) result
 * @param {object} [o.similarity]  similarityCheck(...) result
 */
export function buildRubric({ src, question, lang, analysis: a, cIssues = [], recommendation = null, execution = null, similarity = null }) {
  const L = LANGUAGES[lang.id] || { id: lang.id, name: lang.name, managed: true, fixedInts: false, concepts: { iterators: false, copyMove: false, exceptions: true, unsafeBlocks: false } }
  const ran = !!execution?.ran && !execution.compileError
  const issues = [...a.issues, ...cIssues.map((i) => ({ ...i, criterion: i.kind === 'off_by_one' ? 'correctness' : 'memory', text: lineText(src, i.line) }))]
  const by = (criterion, kinds) => issues.filter((i) => i.criterion === criterion && (!kinds || kinds.includes(i.kind)))
  const noSandbox = !execution || execution.configured === false || /^No sandbox/.test(execution.reason || '')
  const why = execution?.compileError ? 'Compilation failed. No tests ran.' : execution?.reason || (noSandbox ? 'not run (no sandbox configured)' : 'This check did not complete.')
  const tier = (t) => execution?.tiers?.[t]
  const tierCheck = (name, t) => {
    if (!ran || !tier(t)) return notRun(name, why)
    const x = tier(t)
    return check(name, x.passed === x.cases ? 'pass' : x.passed === 0 ? 'fail' : 'warn', 'executed', 'high', [{ line: null, text: `${x.passed}/${x.cases} ${t} tests passed`, note: 'sandbox output' }], `${x.passed} of ${x.cases} ${t}-tier tests passed.`)
  }
  const criteria = {}

  // 1. functional correctness
  const correctnessIssues = by('correctness')
  const numericLimits = by('numeric', ['mid_overflow', 'int_product', 'cast_trunc'])
  criteria.correctness = [
    tierCheck('Nominal cases', 'medium'),
    tierCheck('Edge and boundary cases (empty, one item, duplicates, disconnected)', 'small'),
    check('Static bug patterns', worst(correctnessIssues), 'static', correctnessIssues.length ? 'medium' : 'low', fromIssues(src, correctnessIssues), correctnessIssues.length ? `${correctnessIssues.length} likely bug pattern(s) found.` : 'No known bug pattern found (this is not proof of correctness).'),
    L.fixedInts ? check('Integer and numeric limits', ran && tier('large') ? (tier('large').passed === tier('large').cases && !numericLimits.length ? 'pass' : 'warn') : numericLimits.length ? 'warn' : 'pass', ran && tier('large') ? 'executed' : 'static', ran ? 'high' : 'low', fromIssues(src, numericLimits), numericLimits.length ? 'A fixed-width integer can overflow.' : 'No overflow-prone expression found.') : check('Integer and numeric limits', 'pass', 'static', 'medium', [], `${L.name} integers do not overflow at fixed width${lang.id === 'javascript' || lang.id === 'typescript' ? ' (but numbers above 2^53 lose precision)' : ''}.`),
    execution?.family === 'topo' || execution?.family === 'search' ? (ran ? check('Multi-solution validity', 'pass', 'executed', 'high', [], 'Any valid answer was accepted by the checker (any valid order / any index of the target).') : notRun('Multi-solution validity', why)) : na('Multi-solution validity', 'This problem has one correct output.'),
  ]

  // 2. complexity and performance
  const best = recommendation?.complexity?.time
  const mine = a.complexity.time
  const rank = (t) => (/2\^n|exponential/i.test(t) ? 6 : /n\^?[3³]/.test(t) ? 5 : /n²|n\^2/.test(t) ? 4 : /n log n/.test(t) ? 3 : /O\(n\)|O\(n\b/.test(t) ? 2 : /log n/.test(t) ? 1 : 0)
  const slower = best && rank(mine) > rank(best) && !/average/.test(mine)
  const cx = by('complexity')
  criteria.complexity = [
    check('Asymptotic time', slower ? 'warn' : 'pass', 'static', a.complexity.confidence, a.complexity.evidence.map((e) => ({ line: e.line, text: e.text, note: e.why })), `${mine}: ${a.complexity.reason}.${best ? ` The best catalog algorithm for this assignment (${recommendation.bestName}) is ${best}.` : ''}`),
    cx.length ? check('Hidden costs in loops', 'warn', 'static', 'medium', fromIssues(src, cx), 'A linear library call inside a loop.') : check('Hidden costs in loops', 'pass', 'static', 'medium', [], 'No linear library call inside a loop.'),
    ran && tier('large') ? check('Worst-case adversarial inputs', tier('large').passed === tier('large').cases ? 'pass' : 'fail', 'executed', 'high', [{ line: null, text: `large tier: ${tier('large').passed}/${tier('large').cases} passed, slowest ${tier('large').maxMs ?? '?'} ms`, note: 'sandbox timing' }], 'Timing from the sandbox on the large adversarial tier.') : notRun('Worst-case adversarial inputs', why),
    ioEfficiency(lang.id, src, a),
  ]

  // 3. memory safety and resources
  const leaks = by('memory', ['leak', 'resource', 'unchecked_malloc', 'goroutine'])
  const ub = by('memory', ['gets', 'scanf_s', 'strcpy', 'vla', 'unsafe', 'uninitialized']).concat(issues.filter((i) => i.kind === 'off_by_one'))
  const panics = by('memory', ['unwrap', 'panic'])
  const stack = by('memory', ['deep_recursion'])
  const peak = ran && Object.values(execution.tiers).some((t) => Number.isFinite(t.maxKb))
  criteria.memory = [
    ...(['c', 'cpp'].includes(lang.id) && !['pass', 'fail'].includes(execution?.sanitizers?.status)
      ? [notRun('Address and undefined behaviour sanitizers', execution?.sanitizers?.reason || why)] : []),
    peak ? check('Peak memory', 'pass', 'executed', 'high', [{ line: null, text: `peak ${Math.max(...Object.values(execution.tiers).map((t) => t.maxKb || 0))} KB`, note: 'sandbox measurement' }], 'Measured by the sandbox.') : notRun('Peak memory', ran ? 'The sandbox did not report memory.' : why),
    check(L.managed ? 'Unbounded growth and unclosed resources' : 'Leaks and heap hygiene', worst(leaks), 'static', 'medium', fromIssues(src, leaks), leaks.length ? `${leaks.length} resource problem(s).` : 'No resource leak pattern detected.'),
    execution?.sanitizers?.status === 'pass' || execution?.sanitizers?.status === 'fail'
      ? check(L.managed ? 'Unsafe blocks and bounds' : 'Undefined behaviour and bounds (sanitizers)', execution.sanitizers.status === 'pass' && !ub.length ? 'pass' : 'fail', 'executed', 'high', [...fromIssues(src, ub), ...execution.sanitizers.findings.map((f) => ({ line: null, text: f.report, note: f.test }))], 'AddressSanitizer and UndefinedBehaviorSanitizer runs plus static patterns.')
      : check(L.managed ? (L.concepts.unsafeBlocks ? 'Unsafe blocks and bounds' : 'Bounds safety') : 'Undefined behaviour and bounds', worst(ub), 'static', 'medium', fromIssues(src, ub), ub.length ? `${ub.length} unsafe pattern(s).` : 'No unsafe memory pattern found (sanitizer runs need the sandbox).'),
    check(L.managed ? 'Panics, uncaught exceptions and deep recursion' : 'Stack overflow from deep recursion', worst([...panics, ...stack]), 'static', 'medium', fromIssues(src, [...panics, ...stack]), panics.length || stack.length ? 'The program can abort on some inputs.' : 'No unbounded recursion or panic found.'),
  ]

  // 4. implementation quality
  const paradigm = intendedParadigm(question, recommendation?.best)
  const lint = by('quality')
  const unused = unusedVariables(src, lang.id)
  const longest = Math.max(0, ...a.functions.map((f) => f.length))
  criteria.quality = [
    Array.isArray(execution?.warnings)
      ? check('Compiler warning flags', execution.warnings.length ? 'warn' : 'pass', 'executed', 'medium',
          execution.warnings.slice(0, 5).map(text => ({ text, note: 'compiler output' })),
          `Judge0 returned ${execution.warnings.length} warnings with -Wall -Wextra -Wpedantic.`)
      : notRun('Compiler or linter warning flags', 'Requires a successful C or C++ warning build on Judge0.'),
    paradigmCheck(paradigm, a, src),
    check('Warning cleanliness (lint-style checks)', lint.length + unused.length > 3 ? 'warn' : lint.some((i) => i.severity !== 'low') ? 'warn' : 'pass', 'static', 'medium', [...fromIssues(src, lint), ...unused.map((u) => ev(src, u.line, `${u.name} is never used`))], `${lint.length} style warning(s), ${unused.length} unused variable(s). (Static checks, not a real compiler run.)`),
    check('Modularity and readability', a.functions.length <= 1 && a.lines > 40 ? 'warn' : longest > 60 ? 'warn' : 'pass', 'static', 'medium', a.functions.slice(0, 3).map((f) => ev(src, f.line, `${f.name}(): ${f.length} lines`)), `${a.functions.length} function(s); the longest is ${longest} lines.`),
  ]

  // 5. numerical stability
  const usesFloat = FLOATY.test(src)
  const num = (kinds) => by('numeric', kinds)
  criteria.numeric = [
    usesFloat ? check('Epsilon comparisons', num(['float_eq']).length ? 'fail' : 'pass', 'static', 'medium', fromIssues(src, num(['float_eq'])), num(['float_eq']).length ? 'Floating-point values compared with ==.' : 'No exact floating-point comparison found.') : na('Epsilon comparisons', 'The program uses no floating-point values.'),
    usesFloat ? check('Catastrophic cancellation', num(['cancellation']).length ? 'warn' : 'pass', 'static', 'low', fromIssues(src, num(['cancellation'])), num(['cancellation']).length ? 'Subtraction of nearly equal products.' : 'No cancellation-prone expression found.') : na('Catastrophic cancellation', 'The program uses no floating-point values.'),
    ...(/\b(?:nan|infinity|inf)\b/i.test(src) ? [check('Non-finite literals', 'info', 'static', 'low',
      [ev(src, src.split('\n').findIndex(line => /\b(?:nan|infinity|inf)\b/i.test(line)) + 1)], 'Check that non-finite sentinel values cannot reach the output.')] : []),
    check('Overflow to infinity or wrap-around', num(['overflow_inf', 'mid_overflow', 'int_product', 'cast_trunc']).length ? 'warn' : 'pass', 'static', 'low', fromIssues(src, num(['overflow_inf', 'mid_overflow', 'int_product', 'cast_trunc'])), 'Looks for fast-growing expressions and narrowing casts.'),
  ]

  // 6. API contract compliance
  const want = expectedSignature(question)
  const fn = want && a.functions.find((f) => f.name === want.name)
  const iter = by('contract', ['iter_invalidation', 'cme', 'modify_iter', 'modify_foreach'])
  const copies = by('contract', ['copy_param', 'clone_loop'])
  criteria.contract = [
    notRun('Signature harness and container stress tests', 'The adapter tests standard input and output only.'),
    want ? check('Function signature fidelity', fn && (want.arity === null || fn.params.length === want.arity) ? 'pass' : 'fail', 'static', 'high', fn ? [ev(src, fn.line, fn.signature)] : [], fn ? (want.arity === null || fn.params.length === want.arity ? `${want.text} is implemented as asked.` : `${want.name} takes ${fn.params.length} parameter(s), the assignment asks for ${want.arity}.`) : `The assignment asks for ${want.text}, which was not found.`) : check('Function signature fidelity', 'pass', 'static', 'low', [], 'The assignment does not state a signature.'),
    L.concepts.iterators ? check('Iterator and reference invalidation', worst(iter), 'static', 'medium', fromIssues(src, iter), iter.length ? 'A collection is changed while it is iterated.' : 'No collection is changed while it is iterated.') : na('Iterator and reference invalidation', `${L.name} has no iterator invalidation in this sense.`),
    L.concepts.copyMove ? check('Copy and move semantics', worst(copies), 'static', 'medium', fromIssues(src, copies), copies.length ? 'Large values are copied where a reference or move would do.' : 'No needless copies found.') : na('Copy and move semantics', `${L.name} has no user-visible copy/move semantics.`),
  ]

  // 7. sandbox security and determinism
  const forbidden = by('sandbox', ['system', 'process', 'eval', 'node_io', 'socket', 'net'])
  const files = by('sandbox', ['file_io'])
  const nondet = by('sandbox', ['nondeterminism'])
  criteria.sandbox = [
    ...(!['pass', 'fail'].includes(execution?.determinism?.status) ? [notRun('Repeated output comparison', why)] : []),
    check('No forbidden system calls', forbidden.length ? 'fail' : 'pass', 'static', 'high', fromIssues(src, forbidden), forbidden.length ? 'Process, shell, eval or network use.' : 'None found.'),
    check('No file or network access', files.length ? 'warn' : 'pass', 'static', 'medium', fromIssues(src, files), files.length ? 'Reads or writes files.' : 'No file access pattern detected.'),
    debugOutput(src, a),
    ['c', 'cpp'].includes(lang.id) ? (execution?.optimisation?.status === 'pass' || execution?.optimisation?.status === 'fail' ? check('Same behaviour at -O0 and -O2', execution.optimisation.status, 'executed', 'high', [], execution.optimisation.detail) : notRun('Same behaviour at -O0 and -O2', execution?.optimisation?.reason || why)) : na('Same behaviour at -O0 and -O2', 'Only meaningful for C and C++.'),
    execution?.determinism?.status === 'pass' || execution?.determinism?.status === 'fail' ? check('Deterministic output', execution.determinism.status === 'pass' && !nondet.length ? 'pass' : 'fail', 'executed', 'high', fromIssues(src, nondet), execution.determinism.detail) : check('Deterministic output', nondet.length ? 'warn' : 'pass', 'static', 'medium', fromIssues(src, nondet), nondet.length ? 'Uses randomness or the clock.' : 'No randomness or clock use found.'),
  ]

  // 8. academic integrity (never scored)
  const ai = aiSignal(src, a)
  criteria.integrity = [
    similarity?.unavailable
      ? check('Similarity notes', 'info', 'static', null, [], similarity.unavailable)
      : check('Similarity notes', 'info', 'static', 'medium', (similarity?.notes || []).map((n) => ({ line: n.lines?.[0] ?? null, text: n.structure, note: `structural similarity ${Math.round(n.similarity * 100)}% with an earlier submission (${n.when || 'date unknown'}), lines ${n.lines?.join('–')}` })), similarity ? (similarity.notes.length ? `${similarity.notes.length} earlier submission(s) to the same assignment in this deployment share structure with this one. Similar structure is common for standard algorithms; this is a note for a human, not a finding.` : `Compared with ${similarity.compared} earlier submission(s) to the same assignment in this deployment: no notable structural similarity.`) : 'Not checked.'),
    check('AST similarity', 'info', 'static', null, [], 'AST comparison was not run. Similarity notes use normalised token shingles.'),
    check('AI-generation signal (weak)', 'info', 'static', 'low', [], `${ai.level === 'low' ? 'No notable signal.' : `Weak signal: ${ai.reasons.join('; ')}.`} ${ai.disclaimer}`),
  ]

  // 9. diagnostics and partial credit
  const tiersRan = ran ? ['small', 'medium', 'large'].filter((t) => tier(t)) : []
  criteria.diagnostics = [
    ran ? check('Scores by input tier', tiersRan.every((t) => tier(t).passed === tier(t).cases) ? 'pass' : tiersRan.some((t) => tier(t).passed > 0) ? 'warn' : 'fail', 'executed', 'high', tiersRan.map((t) => ({ line: null, text: `${t}: ${tier(t).passed}/${tier(t).cases}`, note: 'sandbox' })), tiersRan.map((t) => `${t} ${Math.round((100 * tier(t).passed) / tier(t).cases)}%`).join(' · ')) : notRun('Scores by input tier', why),
    ran && execution.reason && !execution.counterexample ? notRun('Counterexample', why) : ran ? check('Counterexample', execution.counterexample ? 'fail' : 'pass', 'executed', 'high', execution.counterexample ? [{ line: null, text: execution.counterexample.input, note: `expected ${execution.counterexample.expected}, got ${execution.counterexample.got || '(nothing)'}` }] : [], execution.counterexample ? `First failure: ${execution.counterexample.name}.` : 'No failing input found in the generated tiers.') : check('Counterexample', 'not_run', 'executed', null, correctnessIssues.slice(0, 2).map((i) => ({ line: i.line, text: i.text ?? lineText(src, i.line), note: `likely failure point (static hypothesis): ${i.message}` })), 'A concrete counterexample needs the sandbox; static likely failure points are listed instead.'),
  ]

  return finalize(criteria, { ran, noSandbox, why, language: lang, firstClass: lang.firstClass !== false, ai })
}

function finalize(criteria, { ran, noSandbox, why, language, firstClass, ai }) {
  const out = CRITERIA.map((c) => {
    const checks = criteria[c.id]
    for (const k of checks) {
      if (k.status === 'not_run') k.label = noSandbox ? 'not run (no sandbox configured)' : 'not run'
      if (!firstClass && k.confidence) k.confidence = 'low'
    }
    const scored = checks.filter((k) => POINTS[k.status] !== undefined)
    const score = c.id === 'integrity' || !scored.length ? null : Math.round((10 * scored.reduce((s, k) => s + POINTS[k.status], 0)) / scored.length) / 10
    const notRunCount = checks.filter((k) => k.status === 'not_run').length
    const methods = [...new Set(checks.filter(k => k.status !== 'not_run' && k.status !== 'not_applicable').map(k => k.method))]
    const status = c.id === 'integrity' ? 'not_scored' : !scored.length ? (notRunCount ? 'not_run' : 'not_applicable') : notRunCount ? 'partial' : 'scored'
    const confs = scored.map((k) => k.confidence).filter(Boolean)
    const confidence = !confs.length ? null : confs.includes('low') ? 'low' : confs.every((x) => x === 'high') ? 'high' : 'medium'
    return { ...c, methods, score, max: 10, status, method: methods.length > 1 ? 'mixed' : methods[0] || (notRunCount ? 'executed' : 'static'), confidence: firstClass ? confidence : confidence && 'low', checks }
  })
  const scored = out.filter((c) => c.score !== null)
  const overall = scored.length ? Math.round((10 * scored.reduce((s, c) => s + c.score, 0)) / scored.length) / 10 : null
  return {
    language: language.name,
    firstClass,
    executed: ran,
    overall,
    max: 10,
    reason: ran ? null : why,
    basis: ran ? 'static analysis and sandbox execution' : noSandbox ? 'static analysis only, execution checks not run (no sandbox configured)' : 'static analysis only, execution checks not run',
    criteria: out,
    integrityAffectsScore: false,
    aiSignal: ai,
    note: firstClass ? null : `${language.name} is reviewed with the universal checks only: lower confidence.`,
  }
}
