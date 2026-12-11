// The classic review report for languages other than C, with exactly the fields of
// analyzeCSubmission() (server/agent/codeReview.js), so the page, the API and the Supervisor read
// every language the same way. C itself keeps analyzeCSubmission unchanged.

import { SORTS, detectAlgorithm, inferQuestion, recommendForQuestion } from '../agent/codeReview.js'
import { lex } from './lexer.js'

const metric = (name, value, method, confidence) => ({ name, value, method, confidence })

// Swaps of neighbours written the way other languages write them (tuple swap, std::swap, mem::swap, .swap)
const NEIGHBOUR_SWAP = /(\w+)\s*\[\s*(\w+)\s*\]\s*,\s*\1\s*\[\s*\2\s*\+\s*1\s*\]\s*=|\bswap\s*\(\s*&?\s*(\w+)\s*\[\s*(\w+)\s*\]\s*,\s*&?\s*\3\s*\[\s*\4\s*\+\s*1\s*\]|\.swap\s*\(\s*(\w+)\s*,\s*\5\s*\+\s*1\s*\)/

/** Sorting pattern for any language: the C detector, plus neighbour swaps in other syntaxes. */
export function detectSortAnyLanguage(code) {
  return detectAlgorithm(code) || (NEIGHBOUR_SWAP.test(code) ? SORTS.find((x) => x.id === 'bubble') : null)
}

/** Declared variables with sizes, per language (fixed-width types only; managed objects are references). */
export function declarationsReport(code, langId) {
  const sizes = { byte: 1, sbyte: 1, char: 2, short: 2, int: 4, float: 4, long: 8, double: 8, bool: 1, boolean: 1, i8: 1, u8: 1, i16: 2, u16: 2, i32: 4, u32: 4, f32: 4, i64: 8, u64: 8, f64: 8, usize: 8, isize: 8, int32: 4, int64: 8, float64: 8, uint: 4 }
  const out = []
  const push = (name, type, note) => out.length < 30 && !out.some((v) => v.name === name) && out.push({ name, type, count: 1, bytes: sizes[type] ?? 8, note })
  if (langId === 'python' || langId === 'javascript' || langId === 'typescript') {
    for (const m of code.matchAll(/\b(?:let|const|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*([\w[\]<>]+))?/g)) push(m[1], m[2] || 'reference', 'a reference to a runtime object; size depends on the engine')
    if (langId === 'python') for (const m of code.matchAll(/^\s*([A-Za-z_]\w*)\s*=(?!=)/gm)) push(m[1], 'object', 'a Python object; size depends on the interpreter (sys.getsizeof)')
    return out
  }
  if (langId === 'go') for (const m of code.matchAll(/\b(?:var\s+(\w+)\s+(\[\]?\w+)|(\w+)\s*:=)/g)) push(m[1] || m[3], m[2] || 'inferred', m[2] && sizes[m[2]] ? 'fixed-width value' : 'type inferred by the compiler')
  else if (langId === 'rust') for (const m of code.matchAll(/\blet\s+(?:mut\s+)?(\w+)\s*(?::\s*([\w<>[\];\s]+?))?\s*=/g)) push(m[1], (m[2] || 'inferred').trim(), m[2] && sizes[m[2].trim()] ? 'fixed-width value' : 'type inferred by the compiler')
  else for (const m of code.matchAll(/\b(int|long|double|float|char|short|byte|bool|boolean|string|String|var|auto)\s+(\w+)\s*(?=[=;,)])/g)) push(m[2], m[1], sizes[m[1]] ? 'fixed-width value' : 'object reference; the object lives on the heap')
  return out
}

/**
 * @param {object} o  { question, code, lang (resolveLanguage result), analysis (analyzeStructure result), detected (catalog detection) }
 */
export function analyzeSubmission({ question, code, lang, analysis: a, detected }) {
  const q = String(question || '').trim()
  const src = String(code || '').trim()
  if (!q || !src) throw new Error('Both the assignment question and C code are required.')
  if (src.length > 50000) throw new Error('C code is too large. Please keep it below 50,000 characters.')
  const { code: clean } = lex(src, lang.family || 'c')
  const sort = detectSortAnyLanguage(clean)
  const qInfo = inferQuestion(q)
  const n = Number(qInfo.inputSize) || 1000
  const best = recommendForQuestion(q, sort, qInfo.category)
  const vars = declarationsReport(clean, lang.id)
  const loopCount = a.loops.length
  const maxDepth = Math.max(0, ...a.loops.map((l) => l.depth))
  const cyclomatic = 1 + (clean.match(/\b(if|elif|for|while|case|catch|except)\b|&&|\|\||\band\b|\bor\b/g) || []).length
  const growth = a.complexity.time
  const nlogn = Math.ceil(n * Math.log2(Math.max(2, n)))
  const operationEstimate = /n²|n\^2/.test(growth) ? n * n : /n log n/.test(growth) ? nlogn : /log n/.test(growth) ? Math.ceil(Math.log2(n)) : n
  const confidence = lang.firstClass ? a.complexity.confidence : 'low'
  const metrics = [
    metric('Time complexity', growth, `Static structure inference (${a.complexity.reason}); confirm with tests.`, confidence),
    metric('Auxiliary space complexity', a.complexity.space, 'Allocation and recursion patterns; runtime-managed memory is not measured.', lang.firstClass ? 'medium' : 'low'),
    metric('Estimated execution time', `~${Math.max(0.01, operationEstimate / 180000).toFixed(2)} ms at n=${n.toLocaleString()}`, 'Model-based estimate, NOT measured runtime.', 'low'),
    metric('Estimated declared memory', lang.id === 'c' || lang.id === 'cpp' ? `~${vars.reduce((s, v) => s + v.bytes, 0)} bytes (${vars.length} declarations)` : `${vars.length} declarations (${lang.name} values are mostly runtime-managed objects)`, 'Declarations only; heap objects and the runtime are excluded.', 'low'),
    metric('Cache memory / locality', 'Pattern-dependent; cache behaviour unknown.', 'Cache behaviour needs hardware counters; not inferred from source.', 'low'),
    metric('Execution speed class', /n²|n\^2|n³|2\^n/.test(growth) ? 'Polynomial or worse — slow for large n' : /n log n/.test(growth) ? 'Linearithmic growth — scales well' : /log n|O\(1\)/.test(growth) ? 'Sub-linear growth' : 'Linear growth — generally scalable', 'Growth-class interpretation, not a measured speed ranking.', 'medium'),
    metric('Variable sizes', vars.length ? vars.slice(0, 8).map((v) => `${v.name}: ${v.type}`).join(' · ') : 'No declarations detected', `${lang.name} type sizes are common defaults; managed objects are references.`, 'low'),
    metric('Loop count / nesting', `${loopCount} loop(s); deepest nesting ${maxDepth}`, 'Token/indentation-based structure scan.', 'medium'),
    metric('Comparison density', `${(clean.match(/(?:<=|>=|==|!=|<|>)/g) || []).length} comparison/operator occurrence(s)`, 'Static source count, not dynamic comparison count.', 'low'),
    metric('Data movement proxy', `${(clean.match(/\bswap\b|\btemp\b|\[[^\]]+\]\s*=/g) || []).length} swap/assignment pattern(s)`, 'Source-pattern count; not an execution counter.', 'low'),
    metric('Recursion', a.recursion.functions.length ? `Recursive: ${a.recursion.functions.join(', ')} (up to ${a.recursion.branching} call(s) per level)` : 'No self-recursion detected', 'Indirect recursion may not be detected.', 'medium'),
    metric('Input scalability', `At n=${n.toLocaleString()}, inferred growth class is ${growth}`, 'Input size from the question when stated; otherwise n=1,000.', 'medium'),
    metric('Cyclomatic complexity', `${cyclomatic} (approximate)`, 'Estimated from branches, loops and boolean operators.', 'medium'),
    metric('Source size', `${src.split(/\r?\n/).length} lines; ${src.length} characters`, 'Whitespace and comments are included.', 'high'),
    metric('Code pattern / maintainability', detected?.name ? `${detected.name} pattern recognized` : sort ? `${sort.name} pattern recognized` : 'Algorithm not confidently recognized', 'Heuristic classification; inspect the source and validate with test cases.', detected?.name || sort ? 'medium' : 'low'),
  ]
  const issues = a.issues.filter((i) => i.severity !== 'low' || i.criterion !== 'quality').slice(0, 12).map((i) => `Line ${i.line}: ${i.message}`)
  if (!lang.firstClass) issues.push(`${lang.name} is not a first-class language here: only the universal checks were applied (lower confidence).`)
  const alternatives = qInfo.category === 'Sorting' ? SORTS.filter((x) => x.id !== sort?.id).map((x) => ({ ...x, suitability: x.id === best.id ? 'Recommended for the stated requirements' : 'Alternative with different trade-offs' })) : []
  const found = detected?.name || sort?.name || null
  return {
    status: 'analyzed',
    language: lang.name,
    generatedAt: new Date().toISOString(),
    agents: [
      { name: 'Assignment Understanding Agent', status: 'completed', detail: `Classified the task as ${qInfo.category}.` },
      { name: `${lang.name} Code Analysis Agent`, status: 'completed', detail: found ? `Recognized a likely ${found} implementation.` : 'Scanned syntax and control-flow patterns; algorithm confidence is limited.' },
      { name: 'Metrics Evaluation Agent', status: 'completed', detail: 'Computed 15 static and model-based metrics.' },
      { name: 'Algorithm Recommendation Agent', status: 'completed', detail: `Compared candidates and selected ${best.name} for the stated requirements.` },
      { name: 'Critic / Validation Agent', status: 'completed', detail: 'Added confidence labels and separated measured facts from estimates.' },
    ],
    assignment: qInfo,
    detected: found ? { ...(sort || {}), name: found, confidence: 'heuristic — review recommended' } : { name: 'Not confidently identified', confidence: 'low' },
    recommendation: { ...best, reason: best.note },
    alternatives,
    metrics,
    issues,
    limitations: [
      `Submitted ${lang.name} is statically inspected and is NOT compiled or executed on the AlgoMetis server.`,
      'Execution time is a model-based estimate, not a stopwatch measurement.',
      'Executed checks (tests by tier, timing, peak memory) need the optional self-hosted sandbox.',
      ...(lang.firstClass ? [] : [`${lang.name} support is generic: language-specific rules were not applied.`]),
    ],
    summary: `Your ${lang.name} code appears to implement ${found || 'an unclassified algorithm'} (${growth}). The question is classified as ${qInfo.category}; ${best.name} is the recommended choice for it.`,
  }
}
