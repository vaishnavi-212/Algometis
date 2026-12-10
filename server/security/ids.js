// Signed student ids (v10).
//
// A student id is the key of a profile (long-term memory). In v8/v9 it was a random string chosen
// by the browser, so anyone who learned it could read or write that profile. v10 signs ids:
//
//   signed id = <base>-<hmac16>     hmac16 = first 16 hex chars of HMAC-SHA256(ID_SECRET, base)
//
// Transparent upgrade: a request with an old (unsigned) id still works and gets the signed id
// back in the `X-Student-Id` response header; the browser stores it (src/api.js). The first time a
// profile is used with its signed id, the profile is marked `signedOnly`, and from then on the
// unsigned id is refused (403). The profile key stays the base id, so no data moves.
//
// ID_SECRET comes from the environment; without it a random secret is created once and kept in
// <DATA_DIR>/.id-secret (mode 600), so signatures stay valid across restarts.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { HttpError } from '../http/errors.js'

const SIGNED_RE = /^([A-Za-z0-9_-]{1,47})-([0-9a-f]{16})$/
export const MAX_BASE = 47

export function loadOrCreateSecret(dataDir, { log = () => {} } = {}) {
  const file = path.join(dataDir, '.id-secret')
  try {
    const s = fs.readFileSync(file, 'utf8').trim()
    if (s.length >= 32) return s
  } catch {
    /* create below */
  }
  const s = crypto.randomBytes(32).toString('hex')
  try {
    fs.mkdirSync(dataDir, { recursive: true })
    fs.writeFileSync(file, s, { mode: 0o600, flag: 'wx' })
    log({ level: 'info', msg: 'created a new student-id signing secret', file })
    return s
  } catch (e) {
    if (e.code === 'EEXIST') return fs.readFileSync(file, 'utf8').trim()
    log({ level: 'warn', msg: 'could not save the student-id secret; ids signed now will not verify after a restart', error: e.message })
    return s
  }
}

export function createIdSigner(secret) {
  if (!secret || String(secret).length < 16) throw new Error('ID_SECRET must be at least 16 characters')
  const mac = (base) => crypto.createHmac('sha256', String(secret)).update(base).digest('hex').slice(0, 16)
  return {
    sign: (base) => (base.length <= MAX_BASE && base !== 'anonymous' ? `${base}-${mac(base)}` : null),
    /** { base, signed } for a valid id; throws 403 for a signed-looking id with a wrong signature. */
    parse(id) {
      const m = SIGNED_RE.exec(id)
      if (!m) return { base: id, signed: false }
      const expected = Buffer.from(mac(m[1]))
      const got = Buffer.from(m[2])
      if (expected.length === got.length && crypto.timingSafeEqual(expected, got)) return { base: m[1], signed: true }
      throw new HttpError(403, 'invalid student id signature')
    },
  }
}

/**
 * Resolve the id a request carries into the profile key, enforcing the upgrade rules.
 * `res` (optional) receives the X-Student-Id header when an unsigned id can be upgraded.
 */
export function createStudentResolver({ signer, store }) {
  return function resolveStudent(id, res) {
    if (!id || id === 'anonymous') return 'anonymous'
    const { base, signed } = signer.parse(id)
    const exists = store.has(base)
    if (signed) {
      if (exists && !store.getProfile(base).signedOnly) store.update(base, (p) => void (p.signedOnly = true))
      return base
    }
    if (exists && store.getProfile(base).signedOnly) throw new HttpError(403, 'This student id is protected: use the signed id (X-Student-Id) that the server issued.')
    const s = signer.sign(base)
    if (s && res && !res.headersSent) res.setHeader('x-student-id', s)
    return base
  }
}
