// Academic integrity: structural similarity between submissions of the SAME deployment, and a weak
// AI-generation signal. Neither ever changes a score.
//
// Privacy: only fingerprints are stored, never the code. A fingerprint is the set of winnowed
// hashes of normalised token k-grams (identifiers → I, numbers → N, strings → S), so renaming
// variables or changing constants does not hide copying, and the stored data cannot be turned back
// into the program. Submissions are grouped by a hash of the assignment text and compared only
// within the same assignment and language; a student's own earlier submissions are skipped (their
// id is stored as a salted hash).

import crypto from 'node:crypto'
import { lex } from './lexer.js'

const K = 6 // tokens per k-gram
const W = 4 // winnowing window

const KEEP = new Set(['if', 'else', 'for', 'while', 'do', 'return', 'break', 'continue', 'switch', 'case', 'def', 'fn', 'func', 'function', 'class', 'new', 'in', 'of', 'let', 'const', 'var', 'int', 'long', 'double', 'float', 'char', 'void', 'bool', 'boolean', 'string', 'auto', 'struct', 'elif', 'and', 'or', 'not', 'true', 'false', 'True', 'False', 'None', 'null', 'nullptr', 'try', 'catch', 'except', 'loop', 'match', 'range', 'len', 'size', 'length', 'push', 'append', 'pop', 'swap', 'min', 'max'])

function fnv1a(str) {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

/** Normalised tokens with their lines. */
export function normalize(src, family = 'c') {
  const { tokens } = lex(src, family)
  return tokens.filter((t) => !(t.t === 'op' && /^[;,]$/.test(t.v))).map((t) => ({ v: t.t === 'id' ? (KEEP.has(t.v) ? t.v : 'I') : t.t === 'num' ? 'N' : t.t === 'str' ? 'S' : t.v, line: t.line }))
}

/** Winnowed k-gram hashes, each with the line range of its k-gram. */
export function fingerprint(src, family = 'c') {
  const norm = normalize(src, family)
  const grams = []
  for (let i = 0; i + K <= norm.length; i++) grams.push({ h: fnv1a(norm.slice(i, i + K).map((t) => t.v).join(' ')), from: norm[i].line, to: norm[i + K - 1].line, i })
  const picked = new Map()
  for (let i = 0; i + W <= grams.length; i++) {
    let m = grams[i]
    for (let j = i + 1; j < i + W; j++) if (grams[j].h <= m.h) m = grams[j]
    picked.set(m.i, m)
  }
  if (grams.length && grams.length < W) for (const g of grams) picked.set(g.i, g)
  const list = [...picked.values()]
  return { hashes: [...new Set(list.map((g) => g.h))], grams: list, tokens: norm.length, norm }
}

export const jaccard = (a, b) => {
  const A = new Set(a)
  const B = new Set(b)
  let inter = 0
  for (const x of A) if (B.has(x)) inter++
  const union = A.size + B.size - inter
  return union ? inter / union : 0
}

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 20)
export const assignmentKey = (question) => sha(`a:${String(question || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`)
export const studentKey = (studentId, salt = '') => sha(`s:${salt}:${studentId}`)

/** The matching structure, shown neutrally: the normalised tokens of the current submission's shared region. */
function sharedRegion(fp, shared) {
  const hits = fp.grams.filter((g) => shared.has(g.h)).sort((a, b) => a.from - b.from)
  if (!hits.length) return null
  // the longest run of consecutive lines covered by shared k-grams
  let best = { from: hits[0].from, to: hits[0].to }
  let cur = { ...best }
  for (const g of hits.slice(1)) {
    if (g.from <= cur.to + 1) cur.to = Math.max(cur.to, g.to)
    else {
      if (cur.to - cur.from > best.to - best.from) best = cur
      cur = { from: g.from, to: g.to }
    }
  }
  if (cur.to - cur.from > best.to - best.from) best = cur
  const structure = fp.norm.filter((t) => t.line >= best.from && t.line <= best.to).map((t) => t.v).join(' ').slice(0, 240)
  return { lines: [best.from, best.to], structure }
}

/**
 * Compare with stored fingerprints of the same assignment and language, then store this one.
 * @returns { compared, notes: [{ similarity, lines, structure, when }], stored, threshold }
 */
export async function similarityCheck({ collection, src, family, language, question, studentId = 'anonymous', salt = '', threshold = 0.45, now = Date.now(), store = true, limit = 300 }) {
  const fp = fingerprint(src, family)
  const a = assignmentKey(question)
  const me = studentKey(studentId, salt)
  const out = { compared: 0, notes: [], stored: false, threshold, tokens: fp.tokens }
  if (!collection) return { ...out, unavailable: 'No storage for fingerprints in this deployment.' }
  if (fp.hashes.length < 8) return { ...out, tooShort: true }
  let docs = []
  try {
    docs = (await collection.list(limit)).filter((d) => d && d.a === a && d.l === language && d.s !== me)
  } catch {
    docs = []
  }
  out.compared = docs.length
  for (const d of docs) {
    const sim = jaccard(fp.hashes, d.h || [])
    if (sim < threshold) continue
    const shared = new Set((d.h || []).filter((h) => fp.hashes.includes(h)))
    const region = sharedRegion(fp, shared)
    out.notes.push({ similarity: Math.round(sim * 100) / 100, lines: region?.lines || null, structure: region?.structure || null, when: d.at ? new Date(d.at).toISOString().slice(0, 10) : null })
  }
  out.notes.sort((x, y) => y.similarity - x.similarity)
  out.notes = out.notes.slice(0, 3)
  if (store && studentId !== 'anonymous') {
    const key = `fp:${a}:${me}:${sha(fp.hashes.join(','))}`
    try {
      await collection.put(key, { a, l: language, s: me, h: fp.hashes.slice(0, 600), at: now, savedAt: now })
      out.stored = true
    } catch {
      out.stored = false
    }
  }
  return out
}

export const AI_DISCLAIMER = 'This is a weak, unreliable signal, not evidence. Tools that guess whether code was AI-generated are often wrong, especially for short or textbook code. It never changes any score and must not be used as an accusation.'

/** A weak AI-generation signal from style features. Never used for scoring. */
export function aiSignal(src, analysis) {
  const s = String(src)
  const lines = s.split('\n').filter((l) => l.trim()).length || 1
  const reasons = []
  let score = 0
  const commentRatio = (analysis?.commentLines || 0) / lines
  if (commentRatio > 0.35) (score += 0.25), reasons.push(`many explanatory comments (${Math.round(commentRatio * 100)}% of lines)`)
  if (/(time|space)\s+complexity\s*[:=]/i.test(s)) (score += 0.2), reasons.push('complexity notes written in comments')
  if (/\b(example usage|here is|this function|step \d+:|edge case)/i.test(s)) (score += 0.2), reasons.push('tutorial-style phrases in comments')
  const docstrings = (s.match(/"""[\s\S]*?"""|\/\*\*[\s\S]*?\*\//g) || []).length
  if (docstrings >= 2 && docstrings >= (analysis?.functions?.length || 0)) (score += 0.15), reasons.push('a docstring on every function')
  const level = score >= 0.5 ? 'medium' : 'low'
  return { level, score: Math.round(score * 100) / 100, reasons, disclaimer: AI_DISCLAIMER, affectsScore: false }
}
