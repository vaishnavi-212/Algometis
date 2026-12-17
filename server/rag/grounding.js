// The grounding verifier for Mentor and Coach answers (v13). Deterministic: an answer may only
// state complexities, algorithm names, dates, day counts and scores that appear in the specialists'
// results or in the retrieved items. It also works out which retrieved items an answer used.

import { algorithmIds, getAlgorithm } from '../algorithms/catalog.js'

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ')
const bigO = (s) => (String(s).match(/O\([^()]*(\([^()]*\)[^()]*)*\)/g) || []).map((x) => x.replace(/\s+/g, '').toLowerCase())

/** Names of catalog algorithms mentioned in a text (longest first, so "A* search" beats "search"). */
function algorithmsIn(text) {
  const t = norm(text)
  const out = []
  const names = algorithmIds()
    .map((id) => [id, getAlgorithm(id).name.toLowerCase().replace(/\s*\(.*\)$/, '')])
    .sort((a, b) => b[1].length - a[1].length)
  let rest = t
  for (const [id, n] of names) {
    if (n.length > 3 && rest.includes(n)) {
      out.push(id)
      rest = rest.split(n).join(' ')
    }
  }
  return out
}

/**
 * @param {string} answer
 * @param {object} o  { items: retrieved items, toolText: JSON/text of the specialists' results, sources?: ids the model cited }
 * @returns {{ ok: boolean, problems: string[], used: string[] }}
 */
export function checkGrounding(answer, { items = [], toolText = '', sources = [] } = {}) {
  const problems = []
  const ctx = `${toolText}\n${items.map((x) => `${x.title}. ${x.text}`).join('\n')}`
  const ctxN = norm(ctx)
  // A student's past question or goal is not evidence for an algorithm's complexity.
  const algorithms = items.filter(x => x.kind === 'algorithm')
  const ctxO = new Set(bigO([toolText, ...algorithms.map(x => x.text)].join('\n')))
  for (const sentence of String(answer).split(/[.!?\n]/)) {
    const ids = algorithmsIn(sentence)
    if (ids.length !== 1) continue
    const doc = algorithms.find(x => x.algorithmId === ids[0])
    if (!doc) continue
    const allowed = new Set(bigO(doc.text))
    for (const o of bigO(sentence)) {
      if (ctxO.has(o) && !allowed.has(o)) problems.push(`${o} is not supported for ${doc.title}.`)
    }
  }
  for (const o of bigO(answer)) if (!ctxO.has(o)) problems.push(`The complexity ${o} is not in the results or the retrieved context.`)
  const known = new Set(algorithmsIn(ctx))
  for (const id of algorithmsIn(answer)) if (!known.has(id)) problems.push(`${getAlgorithm(id).name} is mentioned, but nothing retrieved or returned is about it.`)
  for (const d of String(answer).match(/\b20\d\d-\d\d-\d\d\b/g) || []) if (!ctx.includes(d)) problems.push(`The date ${d} is not in the context.`)
  for (const m of String(answer).matchAll(/\bin (\d+) days?\b/gi)) if (!ctxN.includes(`in ${m[1]} day`)) problems.push(`"in ${m[1]} days" is not in the context.`)
  const scores = text => Array.from(String(text).matchAll(/\b(\d+)\s*\/\s*(\d+)\s+correct\b/gi), m => `${m[1]}/${m[2]}`)
  const knownScores = new Set(scores([toolText, ...items.filter(x => x.id === 'history:quiz').map(x => x.text)].join('\n')))
  for (const score of scores(answer)) if (!knownScores.has(score)) problems.push(`The score ${score} is not in the context.`)
  for (const id of sources) if (!items.some((x) => x.id === id)) problems.push(`Source "${id}" was not retrieved.`)
  return { ok: problems.length === 0, problems, used: usedItems(answer, items, sources) }
}

/** Retrieved items an answer relies on: the cited ones, plus those whose distinctive facts it repeats. */
export function usedItems(answer, items, cited = []) {
  const a = norm(answer)
  const aO = new Set(bigO(answer))
  const used = new Set(cited.filter((id) => items.some((x) => x.id === id)))
  for (const x of items) {
    if (x.kind === 'algorithm' && x.algorithmId && a.includes(norm(getAlgorithm(x.algorithmId)?.name || '').replace(/\s*\(.*\)$/, ''))) used.add(x.id)
    else if (x.id.startsWith('profile:event:') && a.includes(norm(x.title))) used.add(x.id)
    else if (x.kind === 'algorithm' && bigO(x.text).some((o) => aO.has(o)) && x.algorithmId && a.includes(x.algorithmId.replace(/_/g, ' '))) used.add(x.id)
  }
  return [...used]
}
