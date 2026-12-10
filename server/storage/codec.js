// JSON encoding for stored state. Plain JSON loses Infinity/NaN (they become null), and agent state
// (scores, distances) can contain them, so non-finite numbers are tagged and restored.

const TAG = '$num'

export function encode(value) {
  return JSON.stringify(value, (_k, v) => (typeof v === 'number' && !Number.isFinite(v) ? { [TAG]: String(v) } : v))
}

export function decode(text) {
  return JSON.parse(text, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && typeof v[TAG] === 'string' ? Number(v[TAG]) : v))
}
