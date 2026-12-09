// Static frontend files from dist/ with a SPA fallback to index.html.
// Paths are decoded safely (malformed escapes → 400) and confined to the static directory (→ 403).
//
// v9 delivery (M5): files of 2 MB or less are served from memory (refreshed when the file's mtime or
// size changes), with ETag + Last-Modified + Vary: Accept-Encoding and 304 answers. Precompressed
// .br / .gz copies written by the build are used only when they are newer than the source file.

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { HttpError } from './errors.js'
import { inlineScriptHashes, cspFor, BASE_HEADERS } from './security.js'

export const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.map': 'application/json', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2' }
export const MEMORY_LIMIT = 2 * 1024 * 1024
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.map', '.json', '.txt'])

/** Decode a URL pathname into a file path inside root, or throw HttpError(400/403). */
export function resolveStaticPath(root, pathname) {
  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    throw new HttpError(400, 'Malformed URL')
  }
  if (decoded.includes('\0')) throw new HttpError(400, 'Malformed URL')
  const rootAbs = path.resolve(root)
  const file = path.resolve(rootAbs, '.' + path.posix.normalize('/' + decoded.replace(/\\/g, '/')))
  if (file !== rootAbs && !file.startsWith(rootAbs + path.sep)) throw new HttpError(403, 'forbidden')
  return file
}

/** Pick 'br', 'gzip' or null from an Accept-Encoding header (q=0 means "not acceptable"). */
export function negotiateEncoding(header, available) {
  const prefs = {}
  for (const part of String(header || '').split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';')
    if (!name) continue
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='))
    prefs[name] = q ? Number(q.slice(2)) : 1
  }
  const ok = (e) => available.includes(e) && (prefs[e] ?? prefs['*'] ?? 0) > 0
  if (ok('br')) return 'br'
  if (ok('gzip')) return 'gzip'
  return null
}

const statOrNull = (f) => {
  try {
    return fs.statSync(f)
  } catch {
    return null
  }
}

export function createStatic({ dir, memoryLimit = MEMORY_LIMIT }) {
  const root = path.resolve(dir)
  const cache = new Map() // file → entry

  /** Load (or refresh) the in-memory entry for a file; null if missing, { big: true } if over the limit. */
  function entryFor(file, st) {
    const hit = cache.get(file)
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit
    if (st.size > memoryLimit) return { big: true, file, ext: path.extname(file), size: st.size, mtimeMs: st.mtimeMs, etag: `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`, mtime: st.mtime }
    const body = fs.readFileSync(file)
    const ext = path.extname(file)
    const hash = crypto.createHash('sha1').update(body).digest('base64url').slice(0, 20)
    const variants = {}
    if (COMPRESSIBLE.has(ext))
      for (const [enc, suffix] of [
        ['br', '.br'],
        ['gzip', '.gz'],
      ]) {
        const vs = statOrNull(file + suffix)
        if (vs && vs.mtimeMs >= st.mtimeMs && vs.size <= memoryLimit) variants[enc] = fs.readFileSync(file + suffix)
      }
    const e = {
      file,
      ext,
      body,
      variants,
      size: st.size,
      mtimeMs: st.mtimeMs,
      mtime: st.mtime,
      etag: `"${hash}"`,
      lastModified: st.mtime.toUTCString(),
      csp: ext === '.html' ? cspFor(inlineScriptHashes(body.toString('utf8'))) : null,
    }
    cache.set(file, e)
    return e
  }

  function notModified(req, etag, mtime) {
    const inm = req.headers['if-none-match']
    if (inm) return inm.split(',').some((t) => t.trim() === etag || t.trim() === `W/${etag}` || t.trim() === '*')
    const ims = req.headers['if-modified-since']
    if (ims) {
      const t = Date.parse(ims)
      return Number.isFinite(t) && Math.floor(mtime.getTime() / 1000) * 1000 <= t
    }
    return false
  }

  function send(req, res, e) {
    const headers = { 'content-type': MIME[e.ext] || 'application/octet-stream', 'cache-control': 'no-cache', 'last-modified': e.lastModified || e.mtime.toUTCString(), ...BASE_HEADERS }
    if (e.csp) headers['content-security-policy'] = e.csp
    if (e.big) {
      headers.etag = e.etag
      if (notModified(req, e.etag, e.mtime)) return res.writeHead(304, headers), res.end()
      headers['content-length'] = e.size
      res.writeHead(200, headers)
      if (req.method === 'HEAD') return res.end()
      const s = fs.createReadStream(e.file)
      s.on('error', () => res.destroy())
      return s.pipe(res)
    }
    const available = Object.keys(e.variants)
    if (available.length || COMPRESSIBLE.has(e.ext)) headers.vary = 'Accept-Encoding'
    const enc = available.length ? negotiateEncoding(req.headers['accept-encoding'], available) : null
    const etag = enc ? `${e.etag.slice(0, -1)}-${enc}"` : e.etag
    headers.etag = etag
    if (notModified(req, etag, e.mtime)) {
      res.writeHead(304, headers)
      return res.end()
    }
    const body = enc ? e.variants[enc] : e.body
    if (enc) headers['content-encoding'] = enc
    headers['content-length'] = body.length
    res.writeHead(200, headers)
    res.end(req.method === 'HEAD' ? undefined : body)
  }

  const indexEntry = () => {
    const file = path.join(root, 'index.html')
    const st = statOrNull(file)
    return st && st.isFile() ? entryFor(file, st) : null
  }

  return {
    root,
    cspHeader: () => indexEntry()?.csp || cspFor([]),
    serve(req, res, pathname) {
      const file = resolveStaticPath(root, pathname)
      const st = statOrNull(file)
      if (!st || st.isDirectory()) {
        const idx = indexEntry()
        if (!idx) {
          res.writeHead(500, { 'content-type': 'text/plain', ...BASE_HEADERS })
          return res.end('Frontend not built yet. Run: npm run build')
        }
        return send(req, res, idx)
      }
      return send(req, res, entryFor(file, st))
    },
  }
}
