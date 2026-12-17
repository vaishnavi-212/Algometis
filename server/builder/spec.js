// The structured spec an Algorithm Builder produces, and the checks on its shape (v13).
//
// A spec is data plus one untrusted source file. Fields:
//   id, name, aliases[], category, description, whenToUse, pitfalls
//   complexity { time, space }, growth (the class the gate checks: '1' | 'log n' | 'n' | 'n log n' |
//     'n^2' | 'n^3' | '2^n'), growthBase (smallest n for the timing runs)
//   inputSchema (JSON-schema subset), example (an input), edgeCases (inputs)
//   view: one of the existing visualizer views ('array' | 'graph' | 'table' | 'items' | 'timeline')
//   source: restricted JavaScript (sandbox/restricted.mjs) with three functions:
//     run(input, step)  the step generator; step(line, message, why, vars, view) records one step
//                       in the shared step format; returns { answer, compare, summary }
//     oracle(input)     an independently written brute-force/reference; returns what run's
//                       `compare` must equal
//     gen(n, rand)      a random input of size n (rand() returns [0, 1)); used for random, edge and
//                       timing tests
//   code { javascript, python? }: the code shown in the code panel, with //@marker (#@marker) line
//     markers; every step's `line` must be one of these markers

import { parseSource } from '../../shared/util.js'
import { ALGORITHMS, CATEGORIES } from '../../shared/registry.js'

export const VIEWS = ['array', 'graph', 'table', 'items', 'timeline']
export const GROWTH = { 1: 0, 'log n': 0.3, n: 1, 'n log n': 1.25, 'n^2': 2, 'n^3': 3, '2^n': null }
export const GENERATED_CATEGORIES = [...CATEGORIES.map((c) => c.id), 'strings', 'backtracking', 'structures', 'flows', 'math', 'scheduling']

/** A small JSON-schema subset: type, properties, required, additionalProperties:false, items, enum, min/max. */
export function checkSchema(schema, value, at = 'input', depth = 0) {
  const errs = []
  if (!schema || typeof schema !== 'object') return errs
  if (depth > 8) return [`${at}: too deeply nested`]
  const t = schema.type
  const is = { object: (v) => v && typeof v === 'object' && !Array.isArray(v), array: Array.isArray, string: (v) => typeof v === 'string', number: (v) => typeof v === 'number' && Number.isFinite(v), integer: Number.isInteger, boolean: (v) => typeof v === 'boolean' }
  if (t && is[t] && !is[t](value)) return [`${at} must be ${t === 'integer' ? 'an integer' : t === 'object' || t === 'array' ? `an ${t}` : `a ${t}`}`]
  if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) errs.push(`${at} must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(', ')}`)
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errs.push(`${at} must be ≥ ${schema.minimum}`)
    if (schema.maximum !== undefined && value > schema.maximum) errs.push(`${at} must be ≤ ${schema.maximum}`)
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errs.push(`${at} must have at least ${schema.minLength} characters`)
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errs.push(`${at} must have at most ${schema.maxLength} characters`)
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errs.push(`${at} needs at least ${schema.minItems} items`)
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errs.push(`${at} has more than ${schema.maxItems} items`)
    if (schema.items) value.forEach((v, i) => errs.push(...checkSchema(schema.items, v, `${at}[${i}]`, depth + 1)))
  }
  if (is.object(value)) {
    for (const r of schema.required || []) if (value[r] === undefined) errs.push(`${at}.${r} is required`)
    for (const [k, v] of Object.entries(value)) {
      if (schema.properties?.[k]) errs.push(...checkSchema(schema.properties[k], v, `${at}.${k}`, depth + 1))
      else if (schema.additionalProperties === false && k !== 'meta') errs.push(`${at}.${k} is not part of the input schema`)
    }
  }
  return errs.slice(0, 20)
}

const isStr = (v) => typeof v === 'string'
const strArr = (v) => Array.isArray(v) && v.every(isStr)

/** Does one view object satisfy the contract of the visualizer view it claims? */
export function checkView(kind, view) {
  const e = []
  if (!view || typeof view !== 'object') return ['the step has no view']
  if (view.kind !== kind) return [`view.kind is "${view.kind}", the spec says "${kind}"`]
  if (kind === 'array') {
    if (!Array.isArray(view.values) || !view.values.every((x) => typeof x === 'number' && Number.isFinite(x))) e.push('array view: values must be finite numbers')
    if (view.labels && (!Array.isArray(view.labels) || view.labels.length !== view.values?.length)) e.push('array view: labels must match values')
    if (view.highlight && typeof view.highlight !== 'object') e.push('array view: highlight must be an object')
  } else if (kind === 'graph') {
    if (!strArr(view.nodes) || !view.nodes.length) e.push('graph view: nodes must be a non-empty list of names')
    else if (new Set(view.nodes).size !== view.nodes.length) e.push('graph view: node names must be unique')
    if (!Array.isArray(view.edges)) e.push('graph view: edges must be a list')
    else if (strArr(view.nodes)) for (const x of view.edges) if (!x || !view.nodes.includes(x.from) || !view.nodes.includes(x.to)) e.push(`graph view: edge ${JSON.stringify(x).slice(0, 60)} uses an unknown node`)
  } else if (kind === 'table') {
    if (!Array.isArray(view.rowHeaders) || !Array.isArray(view.colHeaders) || !Array.isArray(view.cells)) e.push('table view: rowHeaders, colHeaders and cells are required')
    else {
      if (view.cells.length !== view.rowHeaders.length) e.push('table view: one row of cells per row header')
      if (view.cells.some((r) => !Array.isArray(r) || r.length !== view.colHeaders.length)) e.push('table view: one cell per column header in every row')
    }
  } else if (kind === 'items') {
    if (!Array.isArray(view.items) || view.items.some((it) => !it || !isStr(it.name) || typeof it.fill !== 'number' || it.fill < 0 || it.fill > 1)) e.push('items view: items need a name and a fill between 0 and 1')
  } else if (kind === 'timeline') {
    if (!Array.isArray(view.activities) || view.activities.some((a) => !a || typeof a.start !== 'number' || typeof a.end !== 'number')) e.push('timeline view: activities need numeric start and end')
  }
  return [...new Set(e)].slice(0, 5)
}

export const canonicalName = (name) =>
  String(name || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[–—-]/g, ' ')
    .replace(/[^a-z0-9 ]+/g, '')
    .replace(/\b(algorithm|the|s)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** Shape checks that need no execution. Returns { errors, code } (code = parsed display code). */
export function checkSpecShape(spec) {
  const errors = []
  if (!spec || typeof spec !== 'object') return { errors: ['the spec must be an object'] }
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(String(spec.id || ''))) errors.push('id must be 2-40 lowercase letters, digits or _')
  if (Object.hasOwn(ALGORITHMS, spec.id)) errors.push(`id "${spec.id}" belongs to a verified built-in algorithm`)
  for (const k of ['name', 'description', 'whenToUse']) if (!isStr(spec[k]) || !spec[k].trim() || spec[k].length > 600) errors.push(`${k} is required (at most 600 characters)`)
  if (!GENERATED_CATEGORIES.includes(spec.category)) errors.push(`category must be one of ${GENERATED_CATEGORIES.join(', ')}`)
  if (!spec.complexity || !/^O\(.{1,30}\)$/.test(spec.complexity.time || '') || !/^O\(.{1,30}\)$/.test(spec.complexity.space || '')) errors.push('complexity needs time and space in O(...) form')
  if (!Object.hasOwn(GROWTH, String(spec.growth))) errors.push(`growth must be one of ${Object.keys(GROWTH).join(', ')}`)
  if (!VIEWS.includes(spec.view)) errors.push(`view must be one of ${VIEWS.join(', ')}`)
  if (!spec.inputSchema || spec.inputSchema.type !== 'object') errors.push('inputSchema must be an object schema')
  if (spec.example === undefined) errors.push('example input is required')
  if (spec.edgeCases !== undefined && !Array.isArray(spec.edgeCases)) errors.push('edgeCases must be a list of inputs')
  if (!isStr(spec.source)) errors.push('source is required')
  let code = null
  if (!spec.code || !isStr(spec.code.javascript)) errors.push('code.javascript (the code panel, with //@ line markers) is required')
  else {
    const js = parseSource(spec.code.javascript, '//')
    if (!Object.keys(js.lines).length) errors.push('code.javascript has no //@marker lines')
    code = { javascript: js }
    if (isStr(spec.code.python)) code.python = parseSource(spec.code.python, '#')
  }
  if (JSON.stringify(spec).length > 120000) errors.push('the spec is too large')
  return { errors, code }
}
