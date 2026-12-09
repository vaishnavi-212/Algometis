// ADMIN_TOKEN (v10): protects metrics, run traces, provider-chain details and the teacher data API.
//
//   ADMIN_TOKEN set   → the request must send `Authorization: Bearer <token>` (or `X-Admin-Token`)
//   ADMIN_TOKEN unset → only local clients (v9 rule: loopback socket, no non-local forwarded address)

import crypto from 'node:crypto'
import { HttpError } from '../http/errors.js'

export function createAdminGuard({ token, isLocalRequest }) {
  const want = token ? Buffer.from(String(token)) : null
  const presented = (req) => {
    const auth = String(req.headers.authorization || '')
    if (/^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, '').trim()
    return req.headers['x-admin-token'] ? String(req.headers['x-admin-token']) : ''
  }
  function isAdmin(req) {
    if (!want) return isLocalRequest(req)
    const got = Buffer.from(presented(req))
    return got.length === want.length && crypto.timingSafeEqual(got, want)
  }
  return {
    configured: !!want,
    isAdmin,
    require(req, what = 'this endpoint') {
      if (isAdmin(req)) return
      if (want) throw new HttpError(401, `${what} needs the admin token (Authorization: Bearer <ADMIN_TOKEN>)`)
      throw new HttpError(403, `${what} is only available to local clients (set ADMIN_TOKEN to allow remote admin access)`)
    },
  }
}
