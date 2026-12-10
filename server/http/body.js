// Request body reading: JSON only (CSRF protection: a cross-site form or a no-preflight fetch cannot
// send application/json), with a size limit.

import { HttpError } from './errors.js'

export function isJsonType(ct) {
  const t = String(ct || '').split(';')[0].trim().toLowerCase()
  return t === 'application/json' || (t.startsWith('application/') && t.endsWith('+json'))
}

export function readJsonBody(req, { limit = 256 * 1024 } = {}) {
  const declared = Number(req.headers['content-length'])
  const chunked = /chunked/i.test(String(req.headers['transfer-encoding'] || ''))
  const hasType = !!req.headers['content-type']
  if (Number.isFinite(declared) && declared > limit) {
    req.resume()
    return Promise.reject(new HttpError(413, 'Request body too large'))
  }
  if ((declared > 0 || chunked || hasType) && !isJsonType(req.headers['content-type'])) {
    if (!(declared === 0 && !chunked)) {
      req.resume()
      return Promise.reject(new HttpError(415, 'Content-Type must be application/json'))
    }
  }
  return new Promise((resolve, reject) => {
    let size = 0
    let done = false
    const chunks = []
    req.on('data', (c) => {
      if (done) return
      size += c.length
      if (size > limit) {
        done = true
        req.resume()
        reject(new HttpError(413, 'Request body too large'))
      } else chunks.push(c)
    })
    req.on('end', () => {
      if (done) return
      done = true
      if (!chunks.length) return resolve({})
      if (!isJsonType(req.headers['content-type'])) return reject(new HttpError(415, 'Content-Type must be application/json'))
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new HttpError(400, 'Invalid JSON body'))
      }
    })
    req.on('error', (e) => {
      if (!done) {
        done = true
        reject(new HttpError(400, `Request aborted: ${e.message}`))
      }
    })
  })
}

/** A response body that is already serialised (e.g. the catalog, serialised once at start-up). */
export class RawJson {
  constructor(text) {
    this.text = text
  }
}
