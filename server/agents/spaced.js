// Simple spaced repetition (shared by the Quiz and Coach agents). Each algorithm a student practises
// gets a review entry in their profile: { interval (days), due (ISO), lastResult }.
// A correct answer moves to the next interval in INTERVALS; a wrong one goes back to 1 day.

export const INTERVALS = [1, 3, 7, 14, 30]
const DAY = 86400000

const nextInterval = (cur) => INTERVALS.find((d) => d > (cur || 0)) ?? INTERVALS.at(-1)

export function scheduleAfterQuiz(profile, algoId, correct, now = Date.now()) {
  profile.reviews = profile.reviews && typeof profile.reviews === 'object' && !Array.isArray(profile.reviews) ? profile.reviews : {}
  const cur = Object.hasOwn(profile.reviews, algoId) ? profile.reviews[algoId] : null
  const interval = correct ? nextInterval(cur?.interval) : 1
  profile.reviews[algoId] = { interval, due: new Date(now + interval * DAY).toISOString(), lastResult: correct ? 'correct' : 'wrong', source: 'quiz' }
  return profile.reviews[algoId]
}

/** Set a review explicitly (the Coach's schedule_review tool). Days are clamped to 1..60. */
export function scheduleReview(profile, algoId, days, now = Date.now(), reason = '') {
  profile.reviews = profile.reviews && typeof profile.reviews === 'object' && !Array.isArray(profile.reviews) ? profile.reviews : {}
  const d = Math.max(1, Math.min(60, Math.round(Number(days) || 1)))
  const prev = Object.hasOwn(profile.reviews, algoId) ? profile.reviews[algoId] : {}
  profile.reviews[algoId] = { ...prev, interval: d, due: new Date(now + d * DAY).toISOString(), source: 'coach', reason: String(reason).slice(0, 200) }
  return profile.reviews[algoId]
}

/** Reviews due on or before `now`, most overdue first. */
export function dueReviews(profile, now = Date.now()) {
  const r = profile?.reviews && typeof profile.reviews === 'object' ? profile.reviews : {}
  return Object.entries(r)
    .filter(([, v]) => v && Date.parse(v.due) <= now)
    .sort((a, b) => Date.parse(a[1].due) - Date.parse(b[1].due))
    .map(([algorithmId, v]) => ({ algorithmId, ...v }))
}
