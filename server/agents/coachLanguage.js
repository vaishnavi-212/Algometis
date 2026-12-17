// Tiny, read-only intent classifier. Compare the student's vocabulary to examples
// in pretrained GloVe space. The model has no access to calendar write tools.
import { vectors } from './coachVectors.js'
import { cosine } from '../rag/embeddings.js'

const examples = {
  study_support: ['worried', 'nervous', 'overwhelmed', 'tired', 'stress', 'stressed', 'struggling'],
  progress: ['scores', 'grades', 'statistics', 'performance', 'achievements', 'progress', 'results', 'marks'],
  week: ['schedule', 'timetable', 'agenda', 'calendar', 'sessions'],
  next_event: ['deadline', 'upcoming', 'assessment', 'exam', 'assignment', 'events'],
  revision_tip: ['practice', 'prepare', 'revision', 'review', 'exercise', 'study'],
}

// Precompute the closest example per word and intent once. No inference service,
// model files to download at startup, or student text sent outside the server.
const words = new Map(Object.entries(vectors).map(([key, value]) => [key, new Int8Array(Buffer.from(value, 'base64'))]))
const scores = new Map()
for (const [word, vector] of words) {
  const matches = Object.entries(examples).map(([intent, anchors]) => ({
    intent, score: Math.max(...anchors.map(anchor => cosine(vector, words.get(anchor)))),
  }))
  scores.set(word, matches)
}

export function studyIntent(text) {
  const input = String(text).toLowerCase()
  if (/\b(no|not|never|don'?t|isn'?t|aren'?t|without)\b/.test(input)) return null
  const best = new Map()
  for (const token of new Set(input.match(/[a-z]+/g))) {
    for (const { intent, score } of scores.get(token) || []) {
      if (score > (best.get(intent) || 0)) best.set(intent, score)
    }
  }
  // In “I feel anxious about my exam”, the feeling is the request and the exam is context.
  const support = best.get('study_support')
  if (support >= 0.74 && /\b(i feel|i am|i'm|feeling|i get)\b/.test(input)) {
    return { intent: 'study_support', method: 'GloVe', similarity: Number(support.toFixed(2)) }
  }
  const [[intent, score] = [], [, runnerUp = 0] = []] = [...best].sort((a, b) => b[1] - a[1])
  // A weak or ambiguous match should lead to a question, never a guessed action.
  if (!intent || score < 0.66 || score - runnerUp < 0.055) return null
  return { intent, method: 'GloVe', similarity: Number(score.toFixed(2)) }
}
