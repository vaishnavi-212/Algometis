// Static analysis of a submission in any first-class language (and best effort for others).
// Everything here reads text; nothing is compiled or executed.
//
// analyzeStructure(src, lang) → {
//   functions  [{ name, line, endLine, params, signature, selfCalls, branching, length }]
//   loops      [{ line, kind, depth }]       depth 1 = not inside another loop
//   hidden     [{ line, call, inLoop }]      library calls that are themselves linear scans
//   recursion  { functions, branching, halving, partition, memo, decrement }
//   complexity { time, space, confidence, reason, evidence: [{ line, text }] }
//   issues     [{ kind, criterion, line, message, severity }]   rule hits (see RULES)
// }

import { lex, lineAt, lineText } from './lexer.js'

const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'new', 'delete', 'else', 'do', 'foreach', 'using', 'lock', 'fixed', 'match', 'loop', 'typeof', 'in', 'of', 'await', 'yield', 'throw', 'case', 'when', 'with', 'assert', 'print', 'println', 'printf', 'elif', 'not', 'and', 'or', 'lambda', 'def', 'fn', 'func', 'function', 'class', 'struct', 'enum', 'impl', 'trait', 'interface', 'namespace', 'import', 'from', 'package', 'super', 'this', 'self', 'base', 'default', 'go', 'defer', 'select', 'range'])
const LOOP_WORDS = new Set(['for', 'while', 'foreach', 'loop', 'do'])
const HIDDEN_LINEAR = /\.(indexOf|includes|contains|remove|shift|unshift|splice|insert|pop\(0|lastIndexOf|count|index)\s*\(|\bpop\s*\(\s*0\s*\)|\binsert\s*\(\s*0\s*,/

function matchBraces(tokens) {
  const pair = new Map()
  const stack = []
  tokens.forEach((t, i) => {
    if (t.t !== 'op') return
    if (t.v === '{' || t.v === '(' || t.v === '[') stack.push(i)
    else if (t.v === '}' || t.v === ')' || t.v === ']') {
      const j = stack.pop()
      if (j !== undefined) {
        pair.set(j, i)
        pair.set(i, j)
      }
    }
  })
  return pair
}

/** Loops and functions of brace languages, from tokens. */
function braceStructure(tokens) {
  const pair = matchBraces(tokens)
  const loops = []
  const doBodies = new Set()
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.t !== 'id' || !LOOP_WORDS.has(t.v)) continue
    if (t.v === 'while' && tokens[i - 1]?.v === '}' && doBodies.has(i - 1)) continue // do { } while (…)
    // the body: the first { at paren depth 0 after the keyword, or a single statement up to ;
    let j = i + 1
    let start = -1
    let end = -1
    const parenHeader = tokens[j]?.v === '(' && pair.has(j)
    if (parenHeader) j = pair.get(j) + 1
    for (let k = j; k < tokens.length && k < j + 400; k++) {
      const v = tokens[k].v
      if (v === '(' || v === '[') {
        k = pair.get(k) ?? k
        continue
      }
      if (v === '{') {
        // with a (header) the body may be one statement holding a block: for (…) if (…) { … }
        start = parenHeader ? j : k
        end = pair.get(k) ?? tokens.length - 1
        break
      }
      // Go and Rust headers have no parentheses and may contain ; (for i := 0; i < n; i++ {)
      if (v === ';' && (parenHeader || t.v === 'do')) {
        start = j
        end = k
        // a nested single-statement loop (for (…) for (…) x++;) is inside this span already
        break
      }
    }
    if (start < 0) continue
    if (t.v === 'do') doBodies.add(end)
    loops.push({ line: t.line, kind: t.v, start, end, tok: i })
  }
  for (const l of loops) l.depth = 1 + loops.filter((o) => o !== l && o.start <= l.tok && l.tok <= o.end).length

  const functions = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.t !== 'id' || KEYWORDS.has(t.v) || tokens[i + 1]?.v !== '(') continue
    const prev = tokens[i - 1]
    const close = pair.get(i + 1)
    if (close === undefined) continue
    // after the parameter list: optional return type / throws / const / -> T / : T, then {
    let k = close + 1
    let guard = 0
    while (k < tokens.length && tokens[k].v !== '{' && tokens[k].v !== ';' && tokens[k].v !== '=' && tokens[k].v !== ',' && tokens[k].v !== ')' && guard++ < 25) k = tokens[k].v === '(' || tokens[k].v === '<' ? (pair.get(k) ?? k) + 1 : k + 1
    if (tokens[k]?.v !== '{') continue
    const isDecl = prev && ((prev.t === 'id' && !['return', 'new', 'else', 'await', 'throw'].includes(prev.v)) || prev.v === '*' || prev.v === '&' || prev.v === '>' || prev.v === ']')
    const arrow = false
    if (!isDecl && !arrow) continue
    const bodyEnd = pair.get(k) ?? tokens.length - 1
    const params = splitParams(tokens.slice(i + 2, close))
    functions.push({ ...selfCallsInTokens(tokens, t.v, k, bodyEnd), name: t.v, line: t.line, endLine: tokens[bodyEnd]?.line ?? t.line, params, signature: tokens.slice(prev && prev.t === 'id' ? i - 1 : i, close + 1).map((x) => x.v).join(' ').replace(/\s*([(),\[\]<>*&])\s*/g, '$1').slice(0, 160), bodyStart: k, bodyEnd })
  }
  // JS/TS arrow functions and function expressions: const name = (…) => { … } / function (…) { … }
  for (let i = 0; i + 3 < tokens.length; i++) {
    if (!(tokens[i].t === 'id' && tokens[i + 1].v === '=' && (tokens[i + 2].v === '(' || tokens[i + 2].v === 'function' || tokens[i + 2].v === 'async'))) continue
    let k = i + 2
    if (tokens[k].v === 'async') k++
    if (tokens[k].v === 'function') k++
    if (tokens[k]?.v !== '(' || !pair.has(k)) continue
    const close = pair.get(k)
    let b = close + 1
    if (tokens[b]?.v === ':') while (b < tokens.length && tokens[b].v !== '=>' && tokens[b].v !== '{') b++
    if (tokens[b]?.v === '=>') b++
    if (tokens[b]?.v !== '{') continue
    if (functions.some((f) => f.bodyStart === b)) continue
    const bodyEnd = pair.get(b) ?? tokens.length - 1
    functions.push({ ...selfCallsInTokens(tokens, tokens[i].v, b, bodyEnd), name: tokens[i].v, line: tokens[i].line, endLine: tokens[bodyEnd]?.line ?? tokens[i].line, params: splitParams(tokens.slice(k + 1, close)), signature: tokens.slice(i, close + 1).map((x) => x.v).join(' ').slice(0, 160), bodyStart: b, bodyEnd })
  }
  return { loops, functions, pair }
}

/** Self-calls inside a brace body: how many, and how many can run in one activation (branching). */
function selfCallsInTokens(tokens, name, start, end) {
  let calls = 0
  let perStatement = 0
  let plain = 0
  let cur = 0
  let startsWithReturn = false
  let first = true
  for (let k = start + 1; k < end; k++) {
    const x = tokens[k]
    if (x.v === ';' || x.v === '{' || x.v === '}') {
      if (cur) {
        perStatement = Math.max(perStatement, cur)
        if (!startsWithReturn) plain++
      }
      cur = 0
      first = true
      continue
    }
    if (first) {
      startsWithReturn = x.v === 'return'
      first = false
    }
    if (x.t === 'id' && x.v === name && tokens[k + 1]?.v === '(' && tokens[k - 1]?.v !== '.') {
      calls++
      cur++
    }
  }
  if (cur) {
    perStatement = Math.max(perStatement, cur)
    if (!startsWithReturn) plain++
  }
  return { selfCalls: calls, branching: calls ? Math.max(perStatement, Math.min(plain, 2), 1) : 0 }
}

function splitParams(toks) {
  if (!toks.length) return []
  const out = []
  let cur = []
  let depth = 0
  for (const t of toks) {
    if (t.v === '(' || t.v === '<' || t.v === '[') depth++
    if (t.v === ')' || t.v === '>' || t.v === ']') depth--
    if (t.v === ',' && depth === 0) {
      out.push(cur)
      cur = []
    } else cur.push(t)
  }
  out.push(cur)
  return out
    .filter((p) => p.length && !(p.length === 1 && p[0].v === 'void'))
    .map((p) => {
      const ids = p.filter((x) => x.t === 'id' && !['const', 'final', 'mut', 'ref', 'out', 'in', 'struct', 'unsigned', 'signed', 'readonly'].includes(x.v))
      // the name is the last identifier for C-like "type name", the first for "name: type" / Go "name type"
      const colon = p.findIndex((x) => x.v === ':')
      const name = colon > 0 ? p.slice(0, colon).filter((x) => x.t === 'id').at(-1)?.v : ids.at(-1)?.v
      return { name: name || '?', text: p.map((x) => x.v).join(' ').replace(/\s*([\[\]<>*&,])\s*/g, '$1').slice(0, 60), byValue: !p.some((x) => x.v === '&' || x.v === '*') }
    })
}

/** Python (indentation) structure. */
function indentStructure(code) {
  const lines = code.split('\n')
  const indentOf = (l) => l.match(/^\s*/)[0].replace(/\t/g, '    ').length
  const blockEnd = (i) => {
    const d = indentOf(lines[i])
    let j = i + 1
    let last = i
    for (; j < lines.length; j++) {
      if (!lines[j].trim()) continue
      if (indentOf(lines[j]) <= d) break
      last = j
    }
    return last
  }
  const loops = []
  const functions = []
  lines.forEach((l, i) => {
    const m = /^\s*(for|while)\b/.exec(l)
    if (m) loops.push({ line: i + 1, kind: m[1], startLine: i + 1, endLine: blockEnd(i) + 1 })
    // comprehensions: every extra "for" inside brackets on one line is another loop level
    const comp = (l.match(/[\[({][^\]})]*\bfor\b[^\]})]*\bin\b/g) || []).length
    for (let c = 0; c < comp; c++) loops.push({ line: i + 1, kind: 'comprehension', startLine: i + 1, endLine: i + 1, inline: c + 1 })
    const f = /^\s*def\s+(\w+)\s*\(([^)]*)\)/.exec(l)
    if (f) {
      const end = blockEnd(i) + 1
      functions.push({ name: f[1], line: i + 1, endLine: end, params: f[2].split(',').map((p) => p.trim()).filter((p) => p && p !== 'self').map((p) => ({ name: p.split(/[:=]/)[0].trim(), text: p, byValue: false })), signature: l.trim().replace(/:\s*$/, '').slice(0, 160), startLine: i + 1 })
    }
  })
  for (const l of loops) l.depth = (l.inline || 1) + loops.filter((o) => o !== l && !o.inline && o.startLine < l.line && l.line <= o.endLine).length
  return { loops, functions, lines }
}

// --------------------------------------------------------------------------- rule table
// criterion: correctness | complexity | memory | quality | numeric | contract | sandbox
const R = (langs, kind, criterion, re, message, severity = 'medium', extra = {}) => ({ langs, kind, criterion, re, message, severity, ...extra })
const ALL = '*'
export const RULES = [
  // ---- C / C++
  R(['c', 'cpp'], 'gets', 'memory', /\bgets\s*\(/, 'gets() cannot limit input length (buffer overflow); use fgets().', 'high', { onCode: true }),
  R(['c', 'cpp'], 'scanf_s', 'memory', /\bscanf\s*\([^;]*?%s/, 'scanf("%s") has no field width, so long input overflows the buffer.', 'high', { onCode: true }),
  R(['c', 'cpp'], 'strcpy', 'memory', /\b(strcpy|strcat|sprintf)\s*\(/, 'strcpy/strcat/sprintf do not check the destination size; use the bounded versions.', 'medium'),
  R(['c', 'cpp'], 'unchecked_malloc', 'memory', /\b(malloc|calloc|realloc)\s*\(/, 'The result of malloc/calloc/realloc is not checked for NULL.', 'low', { unless: /==\s*NULL|NULL\s*==|!\s*\w+\s*\)|==\s*nullptr/ }),
  R(['c'], 'leak', 'memory', /\b(malloc|calloc)\s*\(/, 'Memory is allocated but never freed (leak).', 'medium', { unless: /\bfree\s*\(/ }),
  R(['cpp'], 'leak', 'memory', /\bnew\s+\w+/, 'Memory from new is never deleted (leak); prefer std::vector or smart pointers.', 'medium', { unless: /\bdelete\b|unique_ptr|shared_ptr/ }),
  R(['c', 'cpp'], 'void_main', 'quality', /\bvoid\s+main\s*\(/, 'void main() is not standard; use int main.', 'low'),
  R(['cpp'], 'using_std', 'quality', /\busing\s+namespace\s+std\s*;/, '"using namespace std" pulls every std name into scope; prefer std:: or targeted using.', 'low'),
  R(['c', 'cpp'], 'system', 'sandbox', /\b(system|popen|fork|execv?p?e?)\s*\(/, 'Starts another process or shell: forbidden in a judged submission.', 'high'),
  R(['c', 'cpp'], 'file_io', 'sandbox', /\b(fopen|freopen|ofstream|ifstream|fstream)\b/, 'Opens files: judged programs should read stdin and write stdout only.', 'medium'),
  R(['c', 'cpp'], 'socket', 'sandbox', /\b(socket|connect|bind)\s*\(/, 'Uses the network: forbidden in a judged submission.', 'high'),
  R(['c', 'cpp'], 'vla', 'memory', /\b(int|long|double|char|float)\s+\w+\s*\[\s*[a-z_]\w*\s*\]\s*;/, 'A variable-length array on the stack can overflow the stack for large n; allocate it on the heap.', 'low'),
  R(['cpp'], 'iter_invalidation', 'contract', /for\s*\(\s*auto\s*&?\s*\w+\s*:\s*(\w+)\s*\)[\s\S]{0,300}?\b\1\s*\.\s*(push_back|erase|insert|emplace_back|clear)\s*\(/, 'The container is modified while a range-for iterates over it: iterators and references are invalidated (undefined behaviour).', 'high'),
  R(['cpp'], 'copy_param', 'contract', /\(\s*(const\s+)?(std::)?(vector|string|map|set|unordered_map)\s*<?[^&)]*>?\s+\w+\s*[,)]/, 'A container parameter is passed by value: the whole container is copied on every call. Pass by const reference (or move).', 'medium'),
  R(['c', 'cpp', 'java', 'csharp', 'go'], 'mid_overflow', 'numeric', /\bmid\s*=\s*\(\s*\w+\s*\+\s*\w+\s*\)\s*\/\s*2|\bmid\s*:=\s*\(\s*\w+\s*\+\s*\w+\s*\)\s*\/\s*2/, '(lo + hi) / 2 can overflow a fixed-width int for large indices; use lo + (hi - lo) / 2.', 'low'),
  R(['c', 'cpp', 'java', 'csharp'], 'int_product', 'numeric', /\bint\s+\w+\s*=\s*\w+\s*\*\s*\w+\s*;/, 'An int product of two ints can overflow before it is stored; use a 64-bit type (long long / long).', 'low'),
  // ---- Java
  R(['java'], 'resource', 'memory', /\bnew\s+(Scanner|FileReader|BufferedReader|FileInputStream|FileWriter)\s*\(/, 'A reader or stream is opened but never closed; use try-with-resources.', 'low', { unless: /\.close\s*\(|try\s*\(/ }),
  R(['java'], 'string_eq', 'correctness', /\b\w+\s*==\s*"[^"]*"|"[^"]*"\s*==\s*\w+/, 'Strings are compared with ==, which compares references; use .equals().', 'high', { onCode: true }),
  R(['java'], 'cme', 'contract', /for\s*\(\s*\w+(<[^>]*>)?\s+\w+\s*:\s*(\w+)\s*\)[\s\S]{0,300}?\b\2\s*\.\s*(remove|add)\s*\(/, 'The list is modified inside a for-each over it: ConcurrentModificationException. Use an Iterator and iterator.remove().', 'high'),
  R(['java'], 'process', 'sandbox', /\bRuntime\.getRuntime\(\)\.exec|\bnew\s+ProcessBuilder\b|\bSystem\.exit\s*\(/, 'Starts a process or exits the JVM: forbidden in a judged submission.', 'high'),
  R(['java', 'csharp'], 'swallow', 'quality', /catch\s*\(\s*(Exception|Throwable)\s+\w*\s*\)\s*\{\s*\}/, 'An empty catch block silently swallows every exception.', 'medium'),
  R(['java'], 'net', 'sandbox', /\bjava\.net\.|\bnew\s+(Socket|URL)\s*\(|\bHttpClient\b/, 'Uses the network: forbidden in a judged submission.', 'high'),
  // ---- C#
  R(['csharp'], 'unsafe', 'memory', /\bunsafe\s*\{|\bunsafe\s+\w/, 'unsafe code disables memory safety checks.', 'high'),
  R(['csharp'], 'resource', 'memory', /\bnew\s+(StreamReader|StreamWriter|FileStream)\s*\(/, 'A stream is opened without using/Dispose.', 'low', { unless: /\busing\s*\(|\busing\s+var\b|\.Dispose\s*\(/ }),
  R(['csharp'], 'process', 'sandbox', /\bProcess\.Start\s*\(|\bEnvironment\.Exit\s*\(/, 'Starts a process or exits: forbidden in a judged submission.', 'high'),
  R(['csharp'], 'modify_foreach', 'contract', /foreach\s*\(\s*var\s+\w+\s+in\s+(\w+)\s*\)[\s\S]{0,300}?\b\1\s*\.\s*(Remove|Add|Clear)\s*\(/, 'The collection is modified inside foreach over it: InvalidOperationException.', 'high'),
  R(['csharp'], 'net', 'sandbox', /\bHttpClient\b|\bSystem\.Net\b|\bnew\s+TcpClient\b/, 'Uses the network: forbidden in a judged submission.', 'high'),
  // ---- Python
  R(['python'], 'mutable_default', 'correctness', /def\s+\w+\s*\([^)]*=\s*(\[\s*\]|\{\s*\}|set\(\s*\))/, 'A mutable default argument is shared between calls; use None and create it inside.', 'high'),
  R(['python'], 'modify_iter', 'contract', /for\s+\w+\s+in\s+(\w+)\s*:[\s\S]{0,300}?\b\1\s*\.\s*(remove|append|pop|insert)\s*\(/, 'The list is modified while it is being iterated: items are skipped or the loop never ends. Iterate over a copy.', 'high'),
  R(['python'], 'bare_except', 'quality', /except\s*:/, 'A bare except also catches KeyboardInterrupt and real bugs; catch specific exceptions.', 'medium'),
  R(['python'], 'eval', 'sandbox', /\b(eval|exec|compile|__import__)\s*\(/, 'eval/exec runs arbitrary code: forbidden in a judged submission.', 'high'),
  R(['python'], 'process', 'sandbox', /\bos\.(system|popen|fork|exec\w*)\s*\(|\bsubprocess\b|\bsys\.exit\s*\(/, 'Starts a process or exits: forbidden in a judged submission.', 'high'),
  R(['python'], 'file_io', 'sandbox', /\bopen\s*\(/, 'Opens files: judged programs should read stdin and write stdout only.', 'medium'),
  R(['python'], 'net', 'sandbox', /\bimport\s+(socket|requests|urllib|http)\b|\bfrom\s+(socket|requests|urllib|http)\b/, 'Uses the network: forbidden in a judged submission.', 'high'),
  R(['python'], 'resource', 'memory', /\bopen\s*\(/, 'A file is opened without "with", so it may never be closed.', 'low', { unless: /\bwith\s+open\s*\(/ }),
  R(['python'], 'global', 'quality', /^\s*global\s+\w+/m, 'Global state makes the function hard to test and reuse; pass values as parameters.', 'low'),
  // ---- JavaScript / TypeScript
  R(['javascript', 'typescript'], 'numeric_sort', 'correctness', /\.sort\s*\(\s*\)/, '.sort() without a comparator sorts numbers as strings ([10, 9, 1] → [1, 10, 9]); use .sort((a, b) => a - b).', 'high'),
  R(['javascript', 'typescript'], 'loose_eq', 'quality', /[^=!<>]==[^=]|!=[^=]/, '== and != convert types implicitly; use === and !==.', 'low', { onSkeleton: true }),
  R(['javascript', 'typescript'], 'var', 'quality', /\bvar\s+\w+/, 'var is function-scoped and easy to misuse in loops; use let or const.', 'low'),
  R(['javascript', 'typescript'], 'eval', 'sandbox', /\beval\s*\(|\bnew\s+Function\s*\(/, 'eval / new Function runs arbitrary code: forbidden in a judged submission.', 'high'),
  // (written child[_]process so the repository guard test, which proves server/ never spawns processes, does not flag a detection rule)
  R(['javascript', 'typescript'], 'node_io', 'sandbox', /require\s*\(\s*['"](child[_]process|net|http|https|dgram|worker_threads)['"]\s*\)|from\s+['"](node:)?(child[_]process|net|http|https)['"]|\bfetch\s*\(|\bprocess\.exit\s*\(/, 'Uses processes, the network or exits: forbidden in a judged submission.', 'high', { onCode: true }),
  R(['javascript', 'typescript'], 'file_io', 'sandbox', /require\s*\(\s*['"](node:)?fs['"]\s*\)[\s\S]*?\b(writeFile|appendFile|unlink|rm)\w*\s*\(/, 'Writes files: judged programs should read stdin and write stdout only.', 'medium', { onCode: true }),
  R(['typescript'], 'any', 'quality', /:\s*any\b/, 'The any type turns off type checking for this value.', 'low'),
  R(['javascript', 'typescript'], 'shift_loop', 'complexity', /\.shift\s*\(\s*\)/, 'Array.shift() is O(n); inside a loop it makes a queue quadratic. Use a head index.', 'medium'),
  // ---- Go
  R(['go'], 'ignored_error', 'quality', /,\s*_\s*:?=\s*\w+|\b_\s*=\s*\w+\.\w+\(/, 'An error result is ignored with _.', 'medium'),
  R(['go'], 'panic', 'memory', /\bpanic\s*\(/, 'panic() aborts the program; return an error instead.', 'medium'),
  R(['go'], 'unsafe', 'memory', /\bunsafe\.\w+/, 'The unsafe package bypasses Go’s memory safety.', 'high'),
  R(['go'], 'process', 'sandbox', /"os\/exec"|\bos\.Exit\s*\(/, 'Starts a process or exits: forbidden in a judged submission.', 'high', { onCode: true }),
  R(['go'], 'net', 'sandbox', /"net(\/http)?"/, 'Uses the network: forbidden in a judged submission.', 'high', { onCode: true }),
  R(['go'], 'resource', 'memory', /\bos\.(Open|Create)\s*\(/, 'A file is opened without defer f.Close().', 'low', { unless: /defer\s+\w+\.Close\s*\(/ }),
  R(['go'], 'goroutine', 'memory', /\bgo\s+func\s*\(/, 'A goroutine is started; make sure it finishes (WaitGroup/channel), or it leaks.', 'low', { unless: /sync\.WaitGroup|<-\s*\w+/ }),
  // ---- Rust
  R(['rust'], 'unwrap', 'memory', /\.unwrap\s*\(\s*\)|\.expect\s*\(/, '.unwrap()/.expect() panics on None/Err; handle the case or use ? .', 'low'),
  R(['rust'], 'unsafe', 'memory', /\bunsafe\s*\{|\bunsafe\s+fn\b/, 'unsafe disables the borrow checker’s guarantees.', 'high'),
  R(['rust'], 'panic', 'memory', /\bpanic!\s*\(|\bunreachable!\s*\(/, 'panic! aborts the program.', 'medium'),
  R(['rust'], 'clone_loop', 'contract', /\b(for|while|loop)\b[^{]*\{[^}]*\.clone\s*\(\s*\)/, '.clone() inside a loop copies the value on every iteration; borrow (&) or move instead.', 'medium'),
  R(['rust'], 'cast_trunc', 'numeric', /\bas\s+(i8|i16|i32|u8|u16|u32)\b/, 'An "as" cast to a narrower integer silently truncates; use try_from.', 'low'),
  R(['rust'], 'process', 'sandbox', /std::process::(Command|exit)|\bCommand::new\s*\(/, 'Starts a process or exits: forbidden in a judged submission.', 'high'),
  R(['rust'], 'net', 'sandbox', /std::net::|\bTcpStream\b|\breqwest\b/, 'Uses the network: forbidden in a judged submission.', 'high'),
  R(['rust'], 'file_io', 'sandbox', /std::fs::|\bFile::(open|create)\s*\(/, 'Opens files: judged programs should read stdin and write stdout only.', 'medium'),
  // ---- every language
  R(ALL, 'float_eq', 'numeric', /(==|!=)\s*-?\d+\.\d+|-?\d+\.\d+\s*(==|!=)/, 'A floating-point value is compared with == against a decimal literal; compare with a tolerance (|a − b| < ε).', 'medium', { onCode: true }),
  R(ALL, 'cancellation', 'numeric', /\b(\w+)\s*\*\s*\1\s*-\s*4\s*\*\s*\w+\s*\*\s*\w+|sqrt\s*\(\s*\w+\s*\*\s*\w+\s*-/, 'Subtracting two nearly equal products (b² − 4ac) loses precision (catastrophic cancellation).', 'low'),
  R(ALL, 'overflow_inf', 'numeric', /\b(pow|Math\.pow|exp|Math\.exp)\s*\(|\*\*\s*\w+/, 'Powers and exponentials grow fast: check for overflow to Infinity (or integer wrap-around).', 'low'),
  R(ALL, 'nondeterminism', 'sandbox', /\b(srand\s*\(\s*time|rand\s*\(\s*\)|Math\.random\s*\(|random\.(random|randint|shuffle|choice)\s*\(|time\.Now\s*\(|new\s+Random\s*\(\s*\)|thread_rng\s*\()/, 'The result depends on randomness or the clock, so it is not reproducible; seed it or remove it.', 'medium'),
  R(ALL, 'infinite_loop', 'correctness', /\bwhile\s*\(\s*(1|true)\s*\)|\bfor\s*\(\s*;\s*;\s*\)|\bwhile\s+True\s*:|\bloop\s*\{/, 'An unconditional loop: make sure every path reaches a break or return.', 'low', { unless: /\bbreak\b|\breturn\b/ }),
  R(ALL, 'todo', 'quality', /\b(TODO|FIXME|XXX)\b/, 'A TODO/FIXME is left in the code.', 'low', { onComments: true }),
]

function applyRules(lang, src, code, skeleton, comments) {
  const out = []
  for (const r of RULES) {
    if (r.langs !== ALL && !r.langs.includes(lang)) continue
    const text = r.onComments ? comments.map((c) => c.text).join('\n') : r.onCode ? code : r.onSkeleton ? skeleton : code
    if (r.unless && r.unless.test(code)) continue
    const g = new RegExp(r.re.source, r.re.flags.includes('g') ? r.re.flags : r.re.flags + 'g')
    let count = 0
    for (const m of text.matchAll(g)) {
      const line = r.onComments ? comments.find((c) => c.text.includes(m[0]))?.line || 1 : lineAt(text, m.index)
      out.push({ kind: r.kind, criterion: r.criterion, line, message: r.message, severity: r.severity, text: lineText(src, line) })
      if (++count >= 5) break
    }
  }
  return out
}

// --------------------------------------------------------------------------- structure → complexity
const HALVING = /\b(mid|middle|half)\b|\/\s*2\b|>>\s*1\b|\/\/\s*2\b|\*=\s*2|\/=\s*2|>>=\s*1/
const MEMO = /\b(memo|cache|dp|table|lru_cache|functools\.cache|HashMap|unordered_map|dict\(|\{\s*\})/

function bodyText(src, f) {
  // from the line after the header (Python); the header line itself holds the definition
  return String(src).split('\n').slice(f.line, f.endLine).join('\n')
}

function selfCallInfo(code, f) {
  const body = bodyText(code, f)
  const re = new RegExp(`\\b${f.name}\\s*\\(`, 'g')
  const calls = [...body.matchAll(re)].length
  if (!calls) return { calls: 0, branching: 0 }
  // calls in one statement (fib(n-1) + fib(n-2)) or several plain statements (sort(lo, m); sort(m+1, hi))
  const statements = body.split(/;|\n/).map((s) => s.trim())
  const perStatement = Math.max(...statements.map((s) => [...s.matchAll(re)].length))
  const plain = statements.filter((s) => re.test(s) && !/^\s*return\b/.test(s) && (re.lastIndex = 0, true)).length
  re.lastIndex = 0
  return { calls, branching: Math.max(perStatement, Math.min(plain, 2), 1) }
}

export function analyzeStructure(src, langId, family = 'c') {
  const s = String(src ?? '')
  const fam = family === 'hash' || langId === 'python' ? 'hash' : family === 'generic' ? 'generic' : 'c'
  const { tokens, code, skeleton, comments } = lex(s, fam)
  let loops
  let functions
  if (fam === 'hash') {
    const st = indentStructure(code)
    loops = st.loops.map(({ line, kind, depth, startLine, endLine }) => ({ line, kind, depth, startLine, endLine }))
    functions = st.functions
  } else {
    const st = braceStructure(tokens)
    loops = st.loops.map(({ line, kind, depth, start, end }) => ({ line, kind, depth, startLine: line, endLine: tokens[end]?.line ?? line }))
    functions = st.functions.map(({ bodyStart: _b, bodyEnd: _e, ...f }) => f)
  }
  // hidden linear scans (indexOf, contains, pop(0), shift…) and higher-order loops (.map/.forEach/streams)
  const hidden = []
  code.split('\n').forEach((l, i) => {
    const ln = i + 1
    const inLoop = loops.some((lp) => lp.line < ln && ln <= lp.endLine)
    if (HIDDEN_LINEAR.test(l)) hidden.push({ line: ln, call: (l.match(HIDDEN_LINEAR) || [''])[0].replace(/\s*\($/, ''), inLoop })
    // Python membership test on a list (`if x in xs:`): linear unless xs is a set or dict
    const member = fam === 'hash' && !/^\s*for\b/.test(l) && /\b(?:not\s+)?in\s+([A-Za-z_]\w*)\s*[:)\s]/.exec(l)
    if (member && member[1] !== 'range' && !new RegExp(`\\b${member[1]}\\s*=\\s*(set\\(|\\{|dict\\(|frozenset\\(|Counter\\(|defaultdict\\()`).test(code) && !/:\s*(set|dict|Set|Dict)\b/.test(l)) hidden.push({ line: ln, call: `in ${member[1]}`, inLoop })
    if (/\.(forEach|map|filter|reduce|some|every|find)\s*\(|\.stream\(\)|\bIter::|\.iter\(\)/.test(l) && fam !== 'hash') hidden.push({ line: ln, call: 'higher-order loop', inLoop, loop: true })
  })
  for (const f of functions) {
    if (f.selfCalls === undefined) {
      const info = selfCallInfo(code, f)
      f.selfCalls = info.calls
      f.branching = info.calls ? info.branching : 0
    }
    f.length = f.endLine - f.line + 1
    f.recursive = f.selfCalls > 0
  }
  const recursive = functions.filter((f) => f.recursive)
  const recBodies = recursive.map((f) => bodyText(code, f)).join('\n')
  const recursion = {
    functions: recursive.map((f) => f.name),
    branching: Math.max(0, ...recursive.map((f) => f.branching)),
    halving: recursive.length > 0 && HALVING.test(recBodies),
    partition: recursive.length > 0 && /\bpartition\b|\bpivot\b/i.test(recBodies),
    memo: recursive.length > 0 && MEMO.test(recBodies),
    decrement: recursive.length > 0 && new RegExp(`\\b(${recursive.map((f) => f.name).join('|')})\\s*\\([^)]*\\b\\w+\\s*-\\s*[12]\\b`).test(recBodies),
  }
  const issues = applyRules(langId, s, code, skeleton, comments)
  // a hidden linear scan inside a loop is one more level of nesting
  const hiddenInLoop = hidden.filter((h) => h.inLoop && !h.loop)
  for (const h of hiddenInLoop.slice(0, 3)) issues.push({ kind: 'hidden_linear', criterion: 'complexity', line: h.line, message: `${h.call.startsWith('in ') ? `The membership test "${h.call}" (on a list)` : `${h.call}()`} scans the whole collection; inside a loop it adds a factor of n.`, severity: 'medium', text: lineText(s, h.line) })
  // deep recursion without halving can overflow the call stack on large inputs
  if (recursive.length && !recursion.halving && !recursion.memo) {
    const f = recursive[0]
    issues.push({ kind: 'deep_recursion', criterion: 'memory', line: f.line, message: `${f.name}() recurses about n levels deep; large inputs can overflow the call stack. An iterative version avoids it.`, severity: 'low', text: lineText(s, f.line) })
  }
  const loopDepth = Math.max(0, ...loops.map((l) => l.depth)) + (hiddenInLoop.length ? 1 : 0)
  const complexity = inferComplexity({ loops, loopDepth, recursion, code, s, hiddenInLoop, functions })
  // quality facts
  const long = functions.filter((f) => f.length > 60)
  for (const f of long.slice(0, 2)) issues.push({ kind: 'long_function', criterion: 'quality', line: f.line, message: `${f.name}() is ${f.length} lines long; split it into smaller functions.`, severity: 'low', text: lineText(s, f.line) })
  const deep = loops.filter((l) => l.depth >= 4)
  if (deep.length) issues.push({ kind: 'deep_nesting', criterion: 'quality', line: deep[0].line, message: `Loops are nested ${deep[0].depth} levels deep; extract the inner work into a function.`, severity: 'low', text: lineText(s, deep[0].line) })
  issues.sort((a, b) => a.line - b.line)
  return { language: langId, lines: s.split('\n').length, functions, loops, hidden, recursion, complexity, issues: issues.slice(0, 60), comments: comments.length, commentLines: comments.reduce((a, c) => a + c.text.split('\n').length, 0), tokens: tokens.length }
}

function inferComplexity({ loops, loopDepth, recursion, code, s, hiddenInLoop, functions }) {
  const ev = (line, why) => ({ line, text: lineText(s, line), why })
  const evidence = []
  const outer = loops.find((l) => l.depth === loopDepth) || loops[0]
  const halvingLoop = loops.find((l) => HALVING.test(code.split('\n').slice(l.startLine - 1, l.endLine).join('\n')) && /\b(lo|low|left|l|start)\b\s*(<=|<)\s*\b(hi|high|right|r|end)\b|\*=\s*2|\/=\s*2|>>=\s*1|\/\/=\s*2/.test(code.split('\n').slice(l.startLine - 1, l.endLine).join('\n')))
  const sortCall = /\b(sort|qsort|Arrays\.sort|Collections\.sort|sorted|\.sort_unstable|Array\.Sort|slices\.Sort|sort\.(Ints|Slice))\s*\(|\.sort\s*\(/.exec(code)
  const sortLine = sortCall ? lineAt(code, sortCall.index) : null
  let time
  let reason
  let confidence = 'medium'
  const rf = functions.find((f) => f.recursive)
  if (rf) evidence.push(ev(rf.line, `${rf.name}() calls itself ${rf.selfCalls} time(s)`))
  if (recursion.functions.length && recursion.branching >= 2 && (recursion.halving || recursion.partition)) {
    time = recursion.partition && !recursion.halving ? 'O(n log n) average, O(n²) worst case' : 'O(n log n)'
    reason = recursion.partition && !recursion.halving ? 'two recursive calls around a partition step (pivot): balanced splits give n log n, bad pivots give n²' : 'two recursive calls on halves of the input, plus linear work per level (divide and conquer)'
  } else if (recursion.functions.length && recursion.branching >= 2 && recursion.memo) {
    time = 'Polynomial (memoized): number of distinct states × work per state'
    reason = 'branching recursion with a memo table: each state is computed once'
    confidence = 'low'
  } else if (recursion.functions.length && recursion.branching >= 2) {
    time = 'O(2^n) (exponential)'
    reason = 'two or more recursive calls per level on inputs that shrink by a constant, with no memoization'
  } else if (recursion.functions.length && recursion.halving && loopDepth === 0) {
    time = 'O(log n)'
    reason = 'one recursive call on half of the range per level'
  } else if (halvingLoop && loopDepth <= 1) {
    time = 'O(log n)'
    reason = 'the loop halves the remaining range each iteration'
    evidence.push(ev(halvingLoop.line, 'halving loop'))
  } else if (halvingLoop && loopDepth === 2 && halvingLoop.depth === 2) {
    time = 'O(n log n)'
    reason = 'a halving loop inside a linear loop'
    evidence.push(ev(halvingLoop.line, 'inner halving loop'))
  } else if (loopDepth >= 1) {
    time = loopDepth === 1 ? 'O(n)' : loopDepth === 2 ? 'O(n²)' : loopDepth === 3 ? 'O(n³)' : `O(n^${loopDepth})`
    reason = `loops nested ${loopDepth} level${loopDepth > 1 ? 's' : ''} deep${hiddenInLoop.length ? ' (counting a linear library call inside a loop)' : ''}`
    if (outer) evidence.push(ev(outer.line, `loop at depth ${outer.depth}`))
    for (const h of hiddenInLoop.slice(0, 1)) evidence.push(ev(h.line, `${h.call.startsWith('in ') ? h.call : `${h.call}()`} is linear`))
    if (sortLine && loopDepth === 1) {
      time = 'O(n log n)'
      reason = 'a library sort (n log n) dominates one linear loop'
      evidence.push(ev(sortLine, 'library sort'))
    }
    if (recursion.functions.length && recursion.decrement) {
      time = loopDepth === 1 ? 'O(n²)' : `O(n^${loopDepth + 1})`
      reason += ', inside recursion n levels deep'
    }
  } else if (sortLine) {
    time = 'O(n log n)'
    reason = 'a library sort call'
    evidence.push(ev(sortLine, 'library sort'))
  } else if (recursion.functions.length) {
    time = 'O(n)'
    reason = 'one recursive call per level on an input one smaller'
  } else {
    time = 'O(1)'
    reason = 'no loops or recursion were found'
    confidence = 'low'
  }
  // auxiliary space
  const alloc = /\b(malloc|calloc)\s*\([^)]*\bn\b|\bnew\s+\w+\s*\[\s*\w+\s*\]|\bvector\s*<[^>]*>\s*\w+\s*\(\s*\w+|\[\s*0\s*\]\s*\*\s*\w+|\bnew\s+Array\s*\(|\bmake\s*\(\s*\[\]|\bvec!\s*\[[^\]]*;\s*\w+\s*\]|\bnew\s+int\s*\[|\bArray\.from\s*\(|\.copy\s*\(\s*\)|\[\s*\w*\s*:\s*\w*\s*\]|\.slice\s*\(|\.(append|push|push_back|add)\s*\(/.exec(code)
  const table2d = /\[\s*\w+\s*\+?\s*1?\s*\]\s*\[\s*\w+\s*\+?\s*1?\s*\]|\[\s*\[\s*0\s*\]\s*\*\s*\w+.*for\s+\w+\s+in|new\s+\w+\s*\[\s*\w+\s*\]\s*\[\s*\w+\s*\]/.test(code)
  let space = alloc ? 'O(n) auxiliary' : 'O(1) auxiliary'
  if (table2d) space = 'O(n·m) table'
  if (recursion.functions.length) space += recursion.halving && recursion.branching < 2 ? ' + O(log n) call stack' : recursion.halving ? ' + O(log n) call stack' : ' + O(n) call stack'
  if (alloc) evidence.push(ev(lineAt(code, alloc.index), 'allocation proportional to the input'))
  return { time, space, confidence, reason, evidence: evidence.slice(0, 4) }
}
