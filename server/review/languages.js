// Languages Code Review understands, and language detection from source text.
//
// First-class languages get language-specific static analysis and rubric rules. Any other language
// is detected by name only and gets the universal checks plus (when an LLM is configured) an LLM
// review, clearly labelled as lower confidence.

export const LANGUAGES = {
  c: { id: 'c', name: 'C', family: 'c', firstClass: true, managed: false, fixedInts: true, file: 'main.c', concepts: { iterators: false, copyMove: false, exceptions: false, unsafeBlocks: false } },
  cpp: { id: 'cpp', name: 'C++', family: 'c', firstClass: true, managed: false, fixedInts: true, file: 'main.cpp', concepts: { iterators: true, copyMove: true, exceptions: true, unsafeBlocks: false } },
  java: { id: 'java', name: 'Java', family: 'c', firstClass: true, managed: true, fixedInts: true, file: 'Main.java', concepts: { iterators: true, copyMove: false, exceptions: true, unsafeBlocks: false } },
  python: { id: 'python', name: 'Python', family: 'hash', firstClass: true, managed: true, fixedInts: false, file: 'main.py', concepts: { iterators: true, copyMove: false, exceptions: true, unsafeBlocks: false } },
  javascript: { id: 'javascript', name: 'JavaScript', family: 'c', firstClass: true, managed: true, fixedInts: false, file: 'main.js', concepts: { iterators: true, copyMove: false, exceptions: true, unsafeBlocks: false } },
  typescript: { id: 'typescript', name: 'TypeScript', family: 'c', firstClass: true, managed: true, fixedInts: false, file: 'main.ts', concepts: { iterators: true, copyMove: false, exceptions: true, unsafeBlocks: false } },
  go: { id: 'go', name: 'Go', family: 'c', firstClass: true, managed: true, fixedInts: true, file: 'main.go', concepts: { iterators: false, copyMove: false, exceptions: false, unsafeBlocks: true } },
  rust: { id: 'rust', name: 'Rust', family: 'c', firstClass: true, managed: true, fixedInts: true, file: 'main.rs', concepts: { iterators: true, copyMove: true, exceptions: false, unsafeBlocks: true } },
  csharp: { id: 'csharp', name: 'C#', family: 'c', firstClass: true, managed: true, fixedInts: true, file: 'Main.cs', concepts: { iterators: true, copyMove: false, exceptions: true, unsafeBlocks: true } },
}

/** Languages recognised by name only (generic review). */
const OTHER = [
  ['kotlin', 'Kotlin', 'c', [/\bfun\s+main\s*\(/, /\bval\s+\w+\s*[:=]/, /\bprintln\s*\(/]],
  ['swift', 'Swift', 'c', [/\bimport\s+Foundation\b/, /\bfunc\s+\w+\s*\([^)]*\)\s*(->|\{)/, /\bvar\s+\w+\s*:\s*\[?Int/]],
  ['scala', 'Scala', 'c', [/\bobject\s+\w+\s+extends\s+App\b|\bobject\s+\w+\s*\{/, /\bdef\s+main\s*\(/, /\bval\s+\w+\s*=/]],
  ['ruby', 'Ruby', 'hash', [/^\s*def\s+\w+.*\n[\s\S]*?^\s*end\b/m, /\bputs\b/, /\.each\s+do\s*\|/]],
  ['php', 'PHP', 'c', [/<\?php/, /\$\w+\s*=/, /\becho\b/]],
  ['haskell', 'Haskell', 'generic', [/^\w+\s*::\s*.+->/m, /\bwhere\b/, /^main\s*=\s*do\b/m]],
  ['lua', 'Lua', 'generic', [/\blocal\s+function\b/, /\bfunction\s+\w+\s*\(.*\)\s*$/m, /\bend\s*$/m]],
  ['dart', 'Dart', 'c', [/\bvoid\s+main\s*\(\s*\)\s*\{/, /\bfinal\s+\w+\s*=/, /\bprint\s*\(/]],
  ['r', 'R', 'hash', [/\w+\s*<-\s*function\s*\(/, /\bc\s*\(\s*\d/]],
  ['julia', 'Julia', 'hash', [/^function\s+\w+\(.*\)\s*$/m, /\bprintln\s*\(/, /^end\s*$/m]],
  ['pascal', 'Pascal', 'generic', [/\bprogram\s+\w+\s*;/i, /\bbegin\b/i, /\bwriteln\s*\(/i]],
  ['fortran', 'Fortran', 'generic', [/\bprogram\s+\w+/i, /\bimplicit\s+none\b/i, /\bend\s+program\b/i]],
]

const MARKERS = {
  c: [[/#include\s*<(stdio|stdlib|string|math|limits|stdbool)\.h>/, 5], [/\bprintf\s*\(/, 2], [/\bscanf\s*\(/, 3], [/\b(malloc|calloc|free)\s*\(/, 2], [/\bint\s+main\s*\(/, 1], [/\bstruct\s+\w+\s*\{/, 1]],
  cpp: [[/#include\s*<(iostream|vector|string|algorithm|map|set|queue|bits\/stdc\+\+\.h)>/, 6], [/\bstd::/, 4], [/\b(cout|cin)\s*(<<|>>)/, 5], [/\busing\s+namespace\s+std\b/, 5], [/\btemplate\s*</, 3], [/\bvector\s*</, 3], [/\b(new|delete)\b/, 1], [/\bnullptr\b/, 3]],
  java: [[/\bpublic\s+(final\s+)?class\s+\w+/, 4], [/\bSystem\.out\.print/, 6], [/\bpublic\s+static\s+void\s+main\s*\(\s*String/, 6], [/\bimport\s+java\./, 6], [/\bnew\s+(ArrayList|HashMap|Scanner|int\s*\[)/, 3]],
  csharp: [[/\busing\s+System(\.\w+)*\s*;/, 6], [/\bConsole\.(Write|Read)/, 6], [/\bstatic\s+void\s+Main\s*\(/, 6], [/\bnamespace\s+\w+/, 2], [/\bList<\w+>\s+\w+\s*=\s*new/, 2], [/\bforeach\s*\(\s*var\b/, 3]],
  python: [[/^\s*def\s+\w+\s*\([^)]*\)\s*(->\s*[^:]+)?:\s*$/m, 5], [/^\s*(from\s+\w+\s+)?import\s+\w+/m, 1], [/\bprint\s*\(/, 1], [/^\s*(elif|except)\b/m, 4], [/:\s*\n\s+\S/, 2], [/\brange\s*\(/, 2], [/\bself\b/, 1], [/\b(True|False|None)\b/, 2], [/\blen\s*\(/, 2]],
  javascript: [[/\bfunction\s+\w+\s*\(/, 2], [/\b(const|let)\s+\w+\s*=/, 3], [/\bconsole\.log\s*\(/, 5], [/=>/, 2], [/\brequire\s*\(/, 3], [/\bmodule\.exports\b|\bexport\s+(default|function|const)\b/, 3], [/===|!==/, 3]],
  typescript: [[/\b(const|let)\s+\w+\s*:\s*(number|string|boolean|\w+\[\])/, 6], [/\bfunction\s+\w+\s*\([^)]*:\s*(number|string|boolean|\w+\[\]|Array<)/, 6], [/\binterface\s+\w+\s*\{/, 4], [/\)\s*:\s*(number|string|void|boolean)\s*\{/, 5], [/\bconsole\.log\s*\(/, 2]],
  go: [[/^\s*package\s+\w+/m, 6], [/\bfunc\s+(\(\w+\s+\*?\w+\)\s*)?\w+\s*\(/, 4], [/:=/, 3], [/\bfmt\.(Print|Scan)/, 6], [/\bimport\s+(\(|")/, 2]],
  rust: [[/\bfn\s+\w+\s*(<[^>]*>)?\s*\(/, 5], [/\blet\s+mut\b/, 5], [/\bprintln!\s*\(/, 6], [/\bVec</, 3], [/\buse\s+std::/, 5], [/&mut\b/, 3], [/\bimpl\b/, 2], [/\bmatch\s+\w+\s*\{/, 1]],
}

/**
 * Detect the language of a submission.
 * @returns {{ id, name, firstClass, confidence: 'high'|'medium'|'low', scores, evidence: string[] }}
 */
export function detectLanguage(src) {
  const s = String(src || '')
  const scores = {}
  const evidence = {}
  for (const [id, rules] of Object.entries(MARKERS)) {
    scores[id] = 0
    evidence[id] = []
    for (const [re, w] of rules) {
      const m = re.exec(s)
      if (m) {
        scores[id] += w
        evidence[id].push(m[0].trim().slice(0, 40))
      }
    }
  }
  // C++ is a superset of most C markers; TypeScript of JavaScript
  if (scores.cpp >= 4) scores.c -= 3
  if (scores.typescript >= 5) scores.javascript -= 2
  // C-family keywords that never occur in Python
  if (/[;{}]\s*$/m.test(s)) scores.python -= 3
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1])
  const [bestId, best] = ranked[0]
  const second = ranked[1][1]
  if (best >= 4) {
    const L = LANGUAGES[bestId]
    return { id: bestId, name: L.name, firstClass: true, confidence: best >= 8 && best - second >= 4 ? 'high' : 'medium', scores, evidence: evidence[bestId] }
  }
  for (const [id, name, family, rules] of OTHER) {
    const hits = rules.filter((re) => re.test(s))
    if (hits.length >= 2) return { id, name, family, firstClass: false, confidence: 'low', scores, evidence: hits.map((re) => re.source.slice(0, 40)) }
  }
  if (best >= 2) {
    const L = LANGUAGES[bestId]
    return { id: bestId, name: L.name, firstClass: true, confidence: 'low', scores, evidence: evidence[bestId] }
  }
  return { id: 'unknown', name: 'Unknown language', family: 'generic', firstClass: false, confidence: 'low', scores, evidence: [] }
}

/** Accepts ids and common names ("C++", "cpp", "c#", "ts", "py", "auto"). Returns an id, 'auto' or null. */
export function normalizeLanguage(value) {
  const v = String(value ?? 'auto').trim().toLowerCase()
  const alias = { '': 'auto', auto: 'auto', c: 'c', 'c++': 'cpp', cpp: 'cpp', cxx: 'cpp', java: 'java', python: 'python', py: 'python', python3: 'python', javascript: 'javascript', js: 'javascript', node: 'javascript', typescript: 'typescript', ts: 'typescript', go: 'go', golang: 'go', rust: 'rust', rs: 'rust', 'c#': 'csharp', csharp: 'csharp', cs: 'csharp', other: 'other' }
  if (Object.hasOwn(alias, v)) return alias[v]
  return /^[a-z][a-z0-9+#.-]{0,20}$/.test(v) ? v : null
}

/**
 * Choose the language to analyse: the student's choice wins; otherwise detection.
 * `legacyC` (requests without a language field, as every client before v13 sent): anything not
 * confidently another first-class language is reviewed as C, exactly as before.
 */
export function resolveLanguage(choice, src, { legacyC = false } = {}) {
  const detected = detectLanguage(src)
  const want = normalizeLanguage(choice)
  if (legacyC && (!want || want === 'auto') && !(detected.firstClass && detected.confidence !== 'low' && detected.id !== 'c')) return { ...LANGUAGES.c, chosen: false, detected, legacy: true }
  if (want && want !== 'auto' && want !== 'other') {
    if (LANGUAGES[want]) return { ...LANGUAGES[want], chosen: true, detected }
    const other = OTHER.find(([id]) => id === want)
    return { id: want, name: other ? other[1] : want, family: other ? other[2] : 'generic', firstClass: false, chosen: true, detected }
  }
  if (detected.firstClass) return { ...LANGUAGES[detected.id], chosen: false, detected }
  return { id: detected.id, name: detected.name, family: detected.family || 'generic', firstClass: false, chosen: false, detected }
}

export const FIRST_CLASS = Object.keys(LANGUAGES)
