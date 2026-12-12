// A parser-based allowlist for AI-generated algorithm code (v13, Algorithm Builder).
//
// Generated step generators are untrusted. Before anything runs, the source is tokenised and parsed
// by this recursive-descent parser for a SMALL subset of JavaScript. Anything outside the grammar is
// rejected, so the subset itself is the allowlist:
//
//   program    := functionDecl*                       (top level: function declarations only)
//   statements := let/const/var, if/else, for(;;), for (const x of …), while, break, continue,
//                 return, blocks, expression statements
//   expressions:= literals (numbers, strings, template strings, true/false/null), identifiers,
//                 array and object literals (plain keys, shorthand, spread), member access (.name,
//                 [index]), calls, arrow functions, `new` of Array/Map/Set only, unary, binary,
//                 logical, conditional, assignment, ++/--
//
// Not in the grammar (rejected): import/export/require, class, this, eval, with, async/await,
// yield/generators, getters/setters, labels, try/throw, regex literals, `in`/instanceof/delete,
// computed object keys, tagged templates, comma expressions outside for-headers.
//
// After parsing, scope analysis checks every identifier: it must be declared in the program (a
// function, parameter or variable) or be one of a few allowlisted globals (Math, Number, Array, …),
// and member names on those globals must be on a per-global allowlist. Property names and string
// literals that reach prototypes or code generation (constructor, __proto__, prototype, call, apply,
// bind, …) are rejected everywhere. The runtime adds defence in depth (sandbox/runner.mjs): a fresh
// vm context with code generation from strings disabled, inside a child process started with Node's
// permission model.
//
// This module is pure (no I/O) so the server can validate before it starts the child process.

const KEYWORDS = new Set(['function', 'return', 'let', 'const', 'var', 'if', 'else', 'for', 'of', 'while', 'break', 'continue', 'true', 'false', 'null', 'new'])
const BANNED_WORDS = new Set(['import', 'export', 'require', 'class', 'this', 'eval', 'with', 'async', 'await', 'yield', 'get', 'set', 'try', 'catch', 'finally', 'throw', 'in', 'instanceof', 'delete', 'void', 'typeof', 'debugger', 'super', 'arguments', 'globalThis', 'global', 'window', 'self', 'process', 'module', 'exports', 'Function', 'Reflect', 'Proxy', 'Symbol', 'WebAssembly', 'Atomics', 'SharedArrayBuffer', 'Buffer', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'fetch', 'XMLHttpRequest', 'WebSocket', 'Worker', 'Promise', 'Date', 'performance', 'console', 'structuredClone', 'switch', 'case', 'default', 'do', 'enum', 'implements', 'interface', 'package', 'private', 'protected', 'public', 'static'])
// `get`/`set` are only banned as object-literal accessor keywords; they are allowed as names elsewhere
const ACCESSOR_WORDS = new Set(['get', 'set'])
export const FORBIDDEN_PROPS = new Set(['constructor', '__proto__', 'prototype', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__', 'caller', 'callee', 'arguments', 'call', 'apply', 'bind', 'toString', 'valueOf', 'toLocaleString', 'then', 'eval', 'Function', 'require', 'process', 'globalThis', 'mainModule', 'constructor.constructor'])
// globals the generated code may use, and the members it may use on them
export const GLOBALS = {
  Math: new Set(['abs', 'min', 'max', 'floor', 'ceil', 'round', 'sqrt', 'log', 'log2', 'log10', 'pow', 'sign', 'trunc', 'hypot', 'PI', 'E', 'LN2', 'cbrt', 'exp']),
  Number: new Set(['isInteger', 'isFinite', 'isNaN', 'MAX_SAFE_INTEGER', 'MIN_SAFE_INTEGER', 'POSITIVE_INFINITY', 'NEGATIVE_INFINITY', 'EPSILON']),
  Array: new Set(['from', 'isArray', 'of']),
  Object: new Set(['keys', 'values', 'entries', 'fromEntries']),
  String: new Set(['fromCharCode']),
  JSON: new Set(['stringify', 'parse']),
  Infinity: new Set(),
  NaN: new Set(),
  undefined: new Set(),
  Map: new Set(),
  Set: new Set(),
  Boolean: new Set(),
}
const NEWABLE = new Set(['Array', 'Map', 'Set'])
const CALLABLE_GLOBALS = new Set(['Number', 'String', 'Boolean']) // conversions only

export class RestrictedError extends Error {
  constructor(message, line) {
    super(line ? `line ${line}: ${message}` : message)
    this.line = line
  }
}

// ---------------------------------------------------------------- tokenizer

const PUNCT = ['>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>', '{', '}', '(', ')', '[', ']', ';', ',', '<', '>', '+', '-', '*', '/', '%', '&', '|', '^', '!', '~', '?', ':', '=', '.']

export function tokenize(src) {
  const toks = []
  let i = 0
  let line = 1
  const n = src.length
  const push = (type, value, extra = {}) => toks.push({ type, value, line, ...extra })
  while (i < n) {
    const c = src[i]
    if (c === '\n') {
      line++
      i++
      continue
    }
    if (/\s/.test(c)) {
      i++
      continue
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++
      continue
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      if (end < 0) throw new RestrictedError('unterminated comment', line)
      line += (src.slice(i, end).match(/\n/g) || []).length
      i = end + 2
      continue
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++
      const w = src.slice(i, j)
      if (w.includes('$')) throw new RestrictedError(`identifier "${w}" uses $`, line)
      if (w.startsWith('__')) throw new RestrictedError(`names starting with "__" are reserved`, line)
      push(KEYWORDS.has(w) ? 'kw' : 'id', w)
      i = j
      continue
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      const m = /^(0[xX][0-9a-fA-F]+|(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?)/.exec(src.slice(i))
      if (!m || /[A-Za-z_$]/.test(src[i + m[0].length] || '')) throw new RestrictedError('bad number', line)
      push('num', Number(m[0]))
      i += m[0].length
      continue
    }
    if (c === '"' || c === "'") {
      let j = i + 1
      let s = ''
      while (j < n && src[j] !== c) {
        if (src[j] === '\n') throw new RestrictedError('unterminated string', line)
        if (src[j] === '\\') {
          const e = src[j + 1]
          const map = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', '`': '`', 0: '\0' }
          if (!(e in map)) throw new RestrictedError(`escape \\${e} is not allowed`, line)
          s += map[e]
          j += 2
          continue
        }
        s += src[j++]
      }
      if (j >= n) throw new RestrictedError('unterminated string', line)
      push('str', s)
      i = j + 1
      continue
    }
    if (c === '`') {
      // template: a list of string chunks and ${ expression } token lists
      const parts = []
      let j = i + 1
      let s = ''
      const startLine = line
      while (j < n && src[j] !== '`') {
        if (src[j] === '\\') {
          const e = src[j + 1]
          const map = { n: '\n', t: '\t', '\\': '\\', '`': '`', $: '$' }
          if (!(e in map)) throw new RestrictedError(`escape \\${e} is not allowed`, line)
          s += map[e]
          j += 2
          continue
        }
        if (src[j] === '$' && src[j + 1] === '{') {
          parts.push({ str: s })
          s = ''
          let depth = 1
          let k = j + 2
          while (k < n && depth) {
            if (src[k] === '{') depth++
            else if (src[k] === '}') depth--
            else if (src[k] === '`') throw new RestrictedError('nested template strings are not allowed', line)
            if (depth) k++
          }
          if (depth) throw new RestrictedError('unterminated template expression', line)
          parts.push({ expr: tokenize(src.slice(j + 2, k)).map((t) => ({ ...t, line: t.line + line - 1 })) })
          j = k + 1
          continue
        }
        if (src[j] === '\n') line++
        s += src[j++]
      }
      if (j >= n) throw new RestrictedError('unterminated template string', startLine)
      parts.push({ str: s })
      toks.push({ type: 'tpl', parts, line: startLine })
      i = j + 1
      continue
    }
    const p = PUNCT.find((x) => src.startsWith(x, i))
    if (!p) throw new RestrictedError(`character "${c}" is not allowed`, line)
    if (p === '?.') throw new RestrictedError('optional chaining is not allowed', line)
    push('p', p)
    i += p.length
  }
  toks.push({ type: 'eof', value: null, line })
  return toks
}

// ---------------------------------------------------------------- parser

const BIN_PREC = [['??'], ['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!=', '===', '!=='], ['<', '>', '<=', '>='], ['<<', '>>', '>>>'], ['+', '-'], ['*', '/', '%'], ['**']]
const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=', '&&=', '||=', '??='])

export function parse(src, { maxTokens = 40000, maxDepth = 120 } = {}) {
  const toks = typeof src === 'string' ? tokenize(src) : src
  if (toks.length > maxTokens) throw new RestrictedError(`program too long (${toks.length} tokens, limit ${maxTokens})`)
  let pos = 0
  let depth = 0
  const peek = (o = 0) => toks[pos + o]
  const at = (type, value) => peek().type === type && (value === undefined || peek().value === value)
  const isP = (v) => at('p', v)
  const isK = (v) => at('kw', v)
  const fail = (msg, t = peek()) => {
    throw new RestrictedError(msg, t.line)
  }
  const next = () => toks[pos++]
  const expectP = (v) => (isP(v) ? next() : fail(`expected "${v}" but found ${describe(peek())}`))
  const expectK = (v) => (isK(v) ? next() : fail(`expected "${v}" but found ${describe(peek())}`))
  const ident = () => {
    const t = peek()
    if (t.type !== 'id') fail(`expected a name but found ${describe(t)}`)
    if (BANNED_WORDS.has(t.value) && !ACCESSOR_WORDS.has(t.value)) fail(`"${t.value}" is not allowed`)
    if (FORBIDDEN_PROPS.has(t.value)) fail(`the name "${t.value}" is not allowed`)
    return next().value
  }
  const deeper = (fn) => {
    if (++depth > maxDepth) fail('nesting too deep')
    try {
      return fn()
    } finally {
      depth--
    }
  }

  function program() {
    const body = []
    while (!at('eof')) {
      if (!isK('function')) fail(`only function declarations are allowed at the top level, found ${describe(peek())}`)
      body.push(functionDecl())
    }
    return { type: 'Program', body }
  }
  function functionDecl() {
    const line = expectK('function').line
    if (isP('*')) fail('generator functions are not allowed')
    const name = ident()
    const params = paramList()
    const body = block()
    return { type: 'FunctionDecl', name, params, body, line }
  }
  function paramList() {
    expectP('(')
    const params = []
    while (!isP(')')) {
      if (isP('...')) fail('rest parameters are not allowed')
      const name = ident()
      let def = null
      if (isP('=')) {
        next()
        def = assignExpr()
      }
      params.push({ name, def })
      if (!isP(')')) expectP(',')
    }
    expectP(')')
    return params
  }
  function block() {
    const line = expectP('{').line
    const body = []
    while (!isP('}')) {
      if (at('eof')) fail('unexpected end of code: missing "}"')
      body.push(statement())
    }
    expectP('}')
    return { type: 'Block', body, line }
  }
  function statement() {
    return deeper(() => {
      const t = peek()
      if (isP('{')) return block()
      if (isP(';')) {
        next()
        return { type: 'Empty', line: t.line }
      }
      if (isK('let') || isK('const') || isK('var')) {
        const d = varDecl()
        semi()
        return d
      }
      if (isK('function')) return functionDecl()
      if (isK('if')) {
        next()
        expectP('(')
        const test = expression()
        expectP(')')
        const cons = statement()
        let alt = null
        if (isK('else')) {
          next()
          alt = statement()
        }
        return { type: 'If', test, cons, alt, line: t.line }
      }
      if (isK('while')) {
        next()
        expectP('(')
        const test = expression()
        expectP(')')
        return { type: 'While', test, body: statement(), line: t.line }
      }
      if (isK('for')) return forStatement()
      if (isK('return')) {
        next()
        // a line break after return ends the statement (as in JavaScript)
        const arg = isP(';') || isP('}') || at('eof') || peek().line > t.line ? null : expression()
        semi()
        return { type: 'Return', arg, line: t.line }
      }
      if (isK('break') || isK('continue')) {
        next()
        if (at('id') && peek().line === t.line) fail('labels are not allowed')
        semi()
        return { type: t.value === 'break' ? 'Break' : 'Continue', line: t.line }
      }
      if (t.type === 'id' && toks[pos + 1]?.type === 'p' && toks[pos + 1].value === ':') fail('labels are not allowed')
      const expr = expression()
      semi()
      return { type: 'ExprStmt', expr, line: t.line }
    })
  }
  function semi() {
    if (isP(';')) next()
    // automatic semicolon insertion: accept a newline, "}" or end of input
    else if (!(isP('}') || at('eof') || peek().line > toks[pos - 1].line)) fail(`expected ";" but found ${describe(peek())}`)
  }
  function varDecl() {
    const kind = next().value
    const decls = []
    do {
      if (decls.length) next()
      const t = peek()
      if (isP('[') || isP('{')) {
        decls.push({ pattern: pattern(), init: (expectP('='), assignExpr()), line: t.line })
        continue
      }
      const name = ident()
      let init = null
      if (isP('=')) {
        next()
        init = assignExpr()
      } else if (kind === 'const') fail('const needs a value')
      decls.push({ name, init, line: t.line })
    } while (isP(','))
    return { type: 'VarDecl', kind, decls, line: decls[0]?.line }
  }
  /** Destructuring: [a, b] or { a, b: c } with plain names only. */
  function pattern() {
    const names = []
    if (isP('[')) {
      next()
      while (!isP(']')) {
        if (isP(',')) {
          next()
          continue
        }
        names.push(ident())
        if (!isP(']')) expectP(',')
      }
      expectP(']')
      return { type: 'ArrayPattern', names }
    }
    expectP('{')
    while (!isP('}')) {
      const key = ident()
      let local = key
      if (isP(':')) {
        next()
        local = ident()
      }
      names.push(local)
      if (!isP('}')) expectP(',')
    }
    expectP('}')
    return { type: 'ObjectPattern', names }
  }
  function forStatement() {
    const line = expectK('for').line
    expectP('(')
    if ((isK('let') || isK('const') || isK('var')) && (toks[pos + 2]?.type === 'kw' && toks[pos + 2].value === 'of')) {
      const kind = next().value
      const name = ident()
      expectK('of')
      const iter = expression()
      expectP(')')
      return { type: 'ForOf', kind, name, iter, body: statement(), line }
    }
    if ((isK('let') || isK('const')) && (isP('[') || toks[pos + 1]?.value === '[' || toks[pos + 1]?.value === '{')) {
      // for (const [a, b] of …)
      const save = pos
      next()
      if (isP('[') || isP('{')) {
        const pat = pattern()
        if (isK('of')) {
          next()
          const iter = expression()
          expectP(')')
          return { type: 'ForOf', kind: 'const', pattern: pat, iter, body: statement(), line }
        }
      }
      pos = save
    }
    const init = isP(';') ? null : isK('let') || isK('var') || isK('const') ? varDecl() : { type: 'ExprStmt', expr: expression() }
    expectP(';')
    const test = isP(';') ? null : expression()
    expectP(';')
    const update = []
    while (!isP(')')) {
      update.push(assignExpr())
      if (!isP(')')) expectP(',')
    }
    expectP(')')
    return { type: 'For', init, test, update, body: statement(), line }
  }

  function expression() {
    return assignExpr()
  }
  function isArrowAhead() {
    // ident => …   or   ( a, b ) => …
    if (at('id') && toks[pos + 1]?.value === '=>') return true
    if (!isP('(')) return false
    let d = 0
    for (let k = pos; k < toks.length; k++) {
      const t = toks[k]
      if (t.type === 'p' && t.value === '(') d++
      else if (t.type === 'p' && t.value === ')') {
        d--
        if (d === 0) return toks[k + 1]?.type === 'p' && toks[k + 1].value === '=>'
      }
    }
    return false
  }
  function arrow() {
    const line = peek().line
    let params
    if (at('id')) params = [{ name: ident(), def: null }]
    else params = paramList()
    expectP('=>')
    const body = isP('{') ? block() : assignExpr()
    return { type: 'Arrow', params, body, line }
  }
  function assignExpr() {
    return deeper(() => {
      if (isArrowAhead()) return arrow()
      const left = conditional()
      if (at('p') && ASSIGN.has(peek().value)) {
        const op = next().value
        if (!['Identifier', 'Member'].includes(left.type)) fail('invalid assignment target')
        return { type: 'Assign', op, left, right: assignExpr(), line: left.line }
      }
      return left
    })
  }
  function conditional() {
    const test = binary(0)
    if (!isP('?')) return test
    next()
    const cons = assignExpr()
    expectP(':')
    return { type: 'Cond', test, cons, alt: assignExpr(), line: test.line }
  }
  function binary(level) {
    if (level >= BIN_PREC.length) return unary()
    let left = binary(level + 1)
    while (at('p') && BIN_PREC[level].includes(peek().value)) {
      const op = next().value
      const right = op === '**' ? binary(level) : binary(level + 1)
      left = { type: 'Binary', op, left, right, line: left.line }
    }
    return left
  }
  function unary() {
    return deeper(() => {
      const t = peek()
      if (at('p') && ['!', '-', '+', '~'].includes(t.value)) {
        next()
        return { type: 'Unary', op: t.value, arg: unary(), line: t.line }
      }
      if (at('p') && (t.value === '++' || t.value === '--')) {
        next()
        const arg = unary()
        if (!['Identifier', 'Member'].includes(arg.type)) fail('invalid ++/-- target')
        return { type: 'Update', op: t.value, prefix: true, arg, line: t.line }
      }
      const e = postfix()
      if (at('p') && (peek().value === '++' || peek().value === '--') && peek().line === toks[pos - 1].line) {
        if (!['Identifier', 'Member'].includes(e.type)) fail('invalid ++/-- target')
        return { type: 'Update', op: next().value, prefix: false, arg: e, line: e.line }
      }
      return e
    })
  }
  function postfix() {
    let e = primary()
    for (;;) {
      if (isP('.')) {
        next()
        const t = peek()
        if (t.type !== 'id' && t.type !== 'kw') fail('expected a property name after "."')
        const name = next().value
        if (FORBIDDEN_PROPS.has(name)) fail(`property "${name}" is not allowed`, t)
        e = { type: 'Member', object: e, prop: name, computed: false, line: t.line }
      } else if (isP('[')) {
        const line = next().line
        const prop = expression()
        expectP(']')
        e = { type: 'Member', object: e, prop, computed: true, line }
      } else if (isP('(')) {
        const line = next().line
        const args = []
        while (!isP(')')) {
          if (isP('...')) {
            next()
            args.push({ type: 'Spread', arg: assignExpr() })
          } else args.push(assignExpr())
          if (!isP(')')) expectP(',')
        }
        expectP(')')
        e = { type: 'Call', callee: e, args, line }
      } else if (at('tpl')) fail('tagged templates are not allowed')
      else return e
    }
  }
  function primary() {
    const t = peek()
    if (t.type === 'num') return next(), { type: 'Literal', value: t.value, line: t.line }
    if (t.type === 'str') {
      next()
      if (FORBIDDEN_PROPS.has(t.value)) fail(`the string "${t.value}" is not allowed`, t)
      return { type: 'Literal', value: t.value, line: t.line }
    }
    if (t.type === 'tpl') {
      next()
      return {
        type: 'Template',
        line: t.line,
        parts: t.parts.map((p) => {
          if ('str' in p) return { str: p.str }
          const sub = parse([...p.expr, { type: 'eof', value: null, line: t.line }], { maxTokens, maxDepth, exprOnly: true })
          return { expr: sub }
        }),
      }
    }
    if (isK('true') || isK('false')) return next(), { type: 'Literal', value: t.value === 'true', line: t.line }
    if (isK('null')) return next(), { type: 'Literal', value: null, line: t.line }
    if (isK('function')) fail('function expressions are not allowed; use an arrow function or a declaration')
    if (isK('new')) {
      next()
      const name = ident()
      if (!NEWABLE.has(name)) fail(`"new ${name}" is not allowed (only Array, Map and Set)`, t)
      const args = []
      if (isP('(')) {
        next()
        while (!isP(')')) {
          args.push(assignExpr())
          if (!isP(')')) expectP(',')
        }
        expectP(')')
      }
      return { type: 'New', callee: name, args, line: t.line }
    }
    if (t.type === 'id') return { type: 'Identifier', name: ident(), line: t.line }
    if (isP('(')) {
      next()
      const e = expression()
      expectP(')')
      return e
    }
    if (isP('[')) {
      next()
      const elements = []
      while (!isP(']')) {
        if (isP(',')) fail('holes in array literals are not allowed')
        if (isP('...')) {
          next()
          elements.push({ type: 'Spread', arg: assignExpr() })
        } else elements.push(assignExpr())
        if (!isP(']')) expectP(',')
      }
      expectP(']')
      return { type: 'ArrayLit', elements, line: t.line }
    }
    if (isP('{')) {
      next()
      const props = []
      while (!isP('}')) {
        if (isP('...')) {
          next()
          props.push({ spread: assignExpr() })
        } else {
          const k = peek()
          if (isP('[')) fail('computed object keys are not allowed')
          if (k.type !== 'id' && k.type !== 'str' && k.type !== 'num' && k.type !== 'kw') fail(`bad object key ${describe(k)}`)
          next()
          const key = String(k.value)
          if (FORBIDDEN_PROPS.has(key)) fail(`object key "${key}" is not allowed`, k)
          if (k.type === 'id' && ACCESSOR_WORDS.has(key) && peek().type === 'id') fail('getters and setters are not allowed')
          if (isP('(')) fail('object methods are not allowed; use an arrow function value')
          if (isP(':')) {
            next()
            props.push({ key, value: assignExpr() })
          } else {
            if (k.type !== 'id') fail('shorthand keys must be names')
            if (BANNED_WORDS.has(key)) fail(`"${key}" is not allowed`, k)
            props.push({ key, value: { type: 'Identifier', name: key, line: k.line } })
          }
        }
        if (!isP('}')) expectP(',')
      }
      expectP('}')
      return { type: 'ObjectLit', props, line: t.line }
    }
    return fail(`unexpected ${describe(t)}`)
  }

  if (arguments[1]?.exprOnly) {
    const e = expression()
    if (!at('eof')) fail(`unexpected ${describe(peek())}`)
    return e
  }
  return program()
}

function describe(t) {
  if (!t || t.type === 'eof') return 'end of code'
  if (t.type === 'tpl') return 'a template string'
  return `"${t.value}"`
}

// ---------------------------------------------------------------- scope analysis

/**
 * Validate a generated program.
 * @param {string} src
 * @param {object} o
 * @param {string[]} o.required  function names that must be declared at the top level
 * @param {Object<string,number>} [o.arity]  required parameter counts
 * @param {string[]} [o.injected] names provided by the runtime (e.g. none: step comes as a parameter)
 * @returns {{ ok: boolean, errors: string[], functions: string[] }}
 */
export function validateProgram(src, { required = [], arity = {}, maxBytes = 60000 } = {}) {
  const errors = []
  if (typeof src !== 'string' || !src.trim()) return { ok: false, errors: ['the source is empty'], functions: [] }
  if (src.length > maxBytes) return { ok: false, errors: [`the source is too long (${src.length} characters, limit ${maxBytes})`], functions: [] }
  let ast
  try {
    ast = parse(src)
  } catch (e) {
    return { ok: false, errors: [e.message], functions: [] }
  }
  const top = new Map(ast.body.map((f) => [f.name, f]))
  for (const name of required) {
    if (!top.has(name)) errors.push(`missing function ${name}()`)
    else if (arity[name] !== undefined && top.get(name).params.length !== arity[name]) errors.push(`${name}() must take ${arity[name]} parameter(s)`)
  }
  if (ast.body.length !== top.size) errors.push('a top-level function is declared twice')

  const scopes = [new Set(top.keys())]
  const declare = (name, line) => {
    if (GLOBALS[name] || BANNED_WORDS.has(name)) errors.push(`line ${line}: "${name}" cannot be redeclared`)
    scopes[scopes.length - 1].add(name)
  }
  const known = (name) => scopes.some((s) => s.has(name))
  const withScope = (fn) => {
    scopes.push(new Set())
    try {
      fn()
    } finally {
      scopes.pop()
    }
  }
  // function declarations are hoisted within a block
  const hoist = (body) => body.filter((s) => s.type === 'FunctionDecl').forEach((f) => declare(f.name, f.line))

  function fnBody(params, body) {
    withScope(() => {
      for (const p of params) {
        if (p.def) expr(p.def)
        declare(p.name, body.line)
      }
      if (body.type === 'Block') {
        hoist(body.body)
        body.body.forEach(stmt)
      } else expr(body)
    })
  }
  function stmt(s) {
    switch (s.type) {
      case 'FunctionDecl':
        return fnBody(s.params, s.body)
      case 'Block':
        return withScope(() => {
          hoist(s.body)
          s.body.forEach(stmt)
        })
      case 'VarDecl':
        for (const d of s.decls) {
          // an arrow function may call itself recursively: its name is in scope inside its body
          const early = !d.pattern && d.init?.type === 'Arrow'
          if (early) declare(d.name, d.line)
          if (d.init) expr(d.init)
          if (d.pattern) d.pattern.names.forEach((n) => declare(n, d.line))
          else if (!early) declare(d.name, d.line)
        }
        return
      case 'If':
        expr(s.test)
        stmt(s.cons)
        if (s.alt) stmt(s.alt)
        return
      case 'While':
        expr(s.test)
        return stmt(s.body)
      case 'For':
        return withScope(() => {
          if (s.init) stmt(s.init)
          if (s.test) expr(s.test)
          s.update.forEach(expr)
          stmt(s.body)
        })
      case 'ForOf':
        expr(s.iter)
        return withScope(() => {
          if (s.pattern) s.pattern.names.forEach((n) => declare(n, s.line))
          else declare(s.name, s.line)
          stmt(s.body)
        })
      case 'Return':
        if (s.arg) expr(s.arg)
        return
      case 'ExprStmt':
        return expr(s.expr)
      default:
        return
    }
  }
  function expr(e) {
    if (!e) return
    switch (e.type) {
      case 'Identifier':
        if (!known(e.name) && !GLOBALS[e.name]) errors.push(`line ${e.line}: "${e.name}" is not declared (only your own functions and variables, and ${Object.keys(GLOBALS).join(', ')} may be used)`)
        if (GLOBALS[e.name] && !known(e.name) && !CALLABLE_GLOBALS.has(e.name) && !['Infinity', 'NaN', 'undefined'].includes(e.name)) errors.push(`line ${e.line}: ${e.name} may only be used through its allowed members`)
        return
      case 'Member': {
        // Math.max, Array.from, …: the member must be on that global's allowlist
        if (e.object.type === 'Identifier' && GLOBALS[e.object.name] && !known(e.object.name)) {
          if (e.computed || !GLOBALS[e.object.name].has(e.prop)) errors.push(`line ${e.line}: ${e.object.name}.${e.computed ? '[…]' : e.prop} is not allowed`)
        } else expr(e.object)
        if (e.computed) expr(e.prop)
        return
      }
      case 'Call':
        if (e.callee.type === 'Identifier' && GLOBALS[e.callee.name] && !known(e.callee.name) && !CALLABLE_GLOBALS.has(e.callee.name)) errors.push(`line ${e.line}: ${e.callee.name}() cannot be called`)
        else if (!(e.callee.type === 'Identifier' && CALLABLE_GLOBALS.has(e.callee.name))) expr(e.callee)
        e.args.forEach(expr)
        return
      case 'New':
        return e.args.forEach(expr)
      case 'Spread':
        return expr(e.arg)
      case 'Arrow':
        return fnBody(e.params, e.body)
      case 'Unary':
      case 'Update':
        return expr(e.arg)
      case 'Binary':
        expr(e.left)
        return expr(e.right)
      case 'Assign':
        if (e.left.type === 'Identifier' && !known(e.left.name)) errors.push(`line ${e.line}: assignment to undeclared "${e.left.name}"`)
        if (e.left.type === 'Identifier' && top.has(e.left.name) && scopes.findIndex((s) => s.has(e.left.name)) === 0) errors.push(`line ${e.line}: a top-level function cannot be reassigned`)
        expr(e.left)
        return expr(e.right)
      case 'Cond':
        expr(e.test)
        expr(e.cons)
        return expr(e.alt)
      case 'ArrayLit':
        return e.elements.forEach(expr)
      case 'ObjectLit':
        return e.props.forEach((p) => expr(p.spread || p.value))
      case 'Template':
        return e.parts.forEach((p) => p.expr && expr(p.expr))
      default:
        return
    }
  }
  for (const f of ast.body) stmt(f)
  return { ok: errors.length === 0, errors: [...new Set(errors)].slice(0, 20), functions: [...top.keys()] }
}
