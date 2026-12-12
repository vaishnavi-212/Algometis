import React from 'react'

// v13: the retrieved items an answer used (RAG grounding), shown quietly under the reply.
const KIND = { algorithm: 'algorithm notes', profile: 'your profile', history: 'your history', conversation: 'this conversation' }

export function Sources({ items }) {
  if (!items?.length) return null
  return (
    <div className="sources tiny" aria-label="Based on">
      <span className="subtle">Based on: </span>
      {items.map((s, i) => (
        <span key={s.id} title={KIND[s.kind] || s.kind}>
          {i ? ' · ' : ''}
          {s.title}
        </span>
      ))}
    </div>
  )
}
