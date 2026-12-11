// A small, dependency-free lexer for the languages Code Review understands. It never executes code.
//
// lex(src, family) returns:
//   tokens    [{ t: 'id' | 'num' | 'str' | 'op', v, line }]   comments are dropped
//   code      the source with comments blanked (same length, same line numbers; strings kept)
//   skeleton  the source with comments AND string/char contents blanked (for structural scans)
//   comments  [{ line, text }]
//
// Families: 'c' (C, C++, Java, C#, JS/TS, Go, Rust, Kotlin, Swift, Scala, Dart: // and /* */),
//           'hash' (Python, Ruby, shell-like: # comments), 'generic' (both, best effort).

const isIdStart = (c) => /[A-Za-z_$]/.test(c)
const isId = (c) => /[A-Za-z0-9_$]/.test(c)
const OPS3 = ['>>>=', '<<=', '>>=', '===', '!==', '**=', '...', '->*', '<=>', '>>>', '::', '->', '=>', '==', '!=', '<=', '>=', '&&', '||', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '**', ':=', '//']

/** Blank every non-newline character (keeps offsets and line numbers). */
const blank = (s) => s.replace(/[^\n]/g, ' ')

export function lex(src, family = 'c') {
  const s = String(src ?? '')
  const n = s.length
  const tokens = []
  const comments = []
  let code = ''
  let skeleton = ''
  let line = 1
  let i = 0
  const lineComment = family === 'hash' ? ['#'] : family === 'generic' ? ['//', '#'] : ['//']
  const blockComment = family !== 'hash'
  const push = (t, v, ln) => tokens.push({ t, v, line: ln })
  const emit = (text, { comment = false, string = false } = {}) => {
    code += comment ? blank(text) : text
    if (comment) skeleton += blank(text)
    else if (string) skeleton += text.length >= 2 ? text[0] + blank(text.slice(1, -1)) + text.at(-1) : blank(text)
    else skeleton += text
    line += (text.match(/\n/g) || []).length
  }
  while (i < n) {
    const c = s[i]
    const two = s.slice(i, i + 2)
    // ---- comments
    if (blockComment && two === '/*') {
      const end = s.indexOf('*/', i + 2)
      const j = end < 0 ? n : end + 2
      comments.push({ line, text: s.slice(i, j) })
      emit(s.slice(i, j), { comment: true })
      i = j
      continue
    }
    // (in the C family # is not a comment marker: #include and #define lines stay code)
    if (lineComment.some((m) => s.startsWith(m, i))) {
      const end = s.indexOf('\n', i)
      const j = end < 0 ? n : end
      comments.push({ line, text: s.slice(i, j) })
      emit(s.slice(i, j), { comment: true })
      i = j
      continue
    }
    // ---- strings
    const tripleQ = s.startsWith('"""', i) || s.startsWith("'''", i)
    if (family !== 'c' && tripleQ) {
      const q = s.slice(i, i + 3)
      const end = s.indexOf(q, i + 3)
      const j = end < 0 ? n : end + 3
      push('str', s.slice(i, j), line)
      emit(s.slice(i, j), { string: true })
      i = j
      continue
    }
    // Rust raw strings r"..." / r#"..."#, C# verbatim @"...", Python prefixes r/b/f handled as identifiers + string
    const raw = family === 'c' ? /^r(#*)"/.exec(s.slice(i, i + 8)) : null
    if (raw && (i === 0 || !isId(s[i - 1]))) {
      const close = `"${raw[1]}`
      const end = s.indexOf(close, i + raw[0].length)
      const j = end < 0 ? n : end + close.length
      push('str', s.slice(i, j), line)
      emit(s.slice(i, j), { string: true })
      i = j
      continue
    }
    if (c === '@' && s[i + 1] === '"') {
      let j = i + 2
      while (j < n && !(s[j] === '"' && s[j + 1] !== '"')) j += s[j] === '"' ? 2 : 1
      j = Math.min(n, j + 1)
      push('str', s.slice(i, j), line)
      emit(s.slice(i, j), { string: true })
      i = j
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1
      while (j < n && s[j] !== c) {
        if (s[j] === '\\') j++
        else if (s[j] === '\n' && c !== '`') break // unterminated: stop at the line end
        j++
      }
      j = Math.min(n, j + 1)
      push('str', s.slice(i, j), line)
      emit(s.slice(i, j), { string: true })
      i = j
      continue
    }
    // ---- whitespace
    if (/\s/.test(c)) {
      emit(c)
      i++
      continue
    }
    // ---- identifiers, numbers, operators
    if (isIdStart(c)) {
      let j = i + 1
      while (j < n && isId(s[j])) j++
      push('id', s.slice(i, j), line)
      emit(s.slice(i, j))
      i = j
      continue
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(s[i + 1] || ''))) {
      const m = /^(0[xX][0-9a-fA-F_]+|0[bB][01_]+|[0-9][0-9_]*\.?[0-9_]*(?:[eE][+-]?[0-9]+)?|\.[0-9]+(?:[eE][+-]?[0-9]+)?)[A-Za-z]*/.exec(s.slice(i, i + 64))
      const v = m ? m[0] : c
      push('num', v, line)
      emit(v)
      i += v.length
      continue
    }
    const op = OPS3.find((o) => s.startsWith(o, i)) || c
    push('op', op, line)
    emit(op)
    i += op.length
  }
  return { tokens, code, skeleton, comments }
}

/** 1-based line of a character offset. */
export const lineAt = (text, index) => {
  let l = 1
  for (let k = 0; k < index && k < text.length; k++) if (text.charCodeAt(k) === 10) l++
  return l
}

/** The trimmed source line `ln` (1-based), clipped for evidence. */
export const lineText = (src, ln, max = 160) => {
  const t = String(src).split('\n')[ln - 1]
  return t === undefined ? '' : t.trim().slice(0, max)
}
