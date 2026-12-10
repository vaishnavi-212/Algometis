// Security headers, CSP with inline-script hashes, Host allowlist (DNS-rebinding protection).

import crypto from 'node:crypto'
import net from 'node:net'

const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

export function isLoopback(addr) {
  if (!addr) return false
  const a = String(addr).trim().toLowerCase()
  if (a === 'localhost' || a === '::1' || a === '[::1]') return true
  const v4 = a.startsWith('::ffff:') ? a.slice(7) : a
  return net.isIPv4(v4) && v4.startsWith('127.')
}

/** Strip the port from a Host header value ("example.com:8787", "[::1]:8787"). */
export function hostName(host) {
  const h = String(host || '').trim().toLowerCase()
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1)
  const i = h.lastIndexOf(':')
  return i > 0 && h.indexOf(':') === i ? h.slice(0, i) : h
}

/**
 * Host allowlist. Localhost names are always allowed, plus ALLOWED_HOSTS. If the server is bound to a
 * non-loopback address and ALLOWED_HOSTS is empty, any Host is accepted so LAN use keeps working.
 */
export function hostAllowed(hostHeader, { allowedHosts = [], boundAddress = '127.0.0.1' } = {}) {
  const name = hostName(hostHeader)
  if (!name) return false
  if (LOCAL_NAMES.has(name) || isLoopback(name)) return true
  if (allowedHosts.includes(name)) return true
  if (!allowedHosts.length && !isLoopback(boundAddress)) return true
  return false
}

/** SHA-256 CSP sources for every inline <script> (no src) in an HTML document. */
export function inlineScriptHashes(html) {
  const out = []
  for (const m of String(html).matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) out.push(`'sha256-${crypto.createHash('sha256').update(m[1], 'utf8').digest('base64')}'`)
  return out
}

export function cspFor(scriptHashes = [], { connectSrc = [], frameAncestors = true } = {}) {
  return [
    "default-src 'self'",
    `script-src 'self' ${scriptHashes.join(' ')}`.trim(),
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data:",
    ["connect-src 'self'", ...connectSrc].join(' '),
    "object-src 'none'",
    "base-uri 'none'",
    frameAncestors && "frame-ancestors 'none'",
    "form-action 'self'",
  ].filter(Boolean).join('; ')
}

/**
 * CORS: is this browser origin allowed to call the API? Exact origins, or a pattern with "*" in the
 * host (https://algometis-*.vercel.app matches Vercel preview deployments). Never a bare "*".
 */
export function originAllowed(origin, allowed = []) {
  if (!origin || !allowed.length) return false
  const o = String(origin).toLowerCase().replace(/\/+$/, '')
  for (const a of allowed) {
    if (a === o) return true
    if (a.includes('*') && a !== '*') {
      const re = new RegExp(`^${a.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[a-z0-9-]+')}$`)
      if (re.test(o)) return true
    }
  }
  return false
}

export const BASE_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
}
