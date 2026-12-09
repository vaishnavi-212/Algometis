// Static frontend files from dist/ with a SPA fallback to index.html.
// Paths are decoded safely (malformed escapes → 400) and confined to the static directory (→ 403).

import fs from 'node:fs'
import path from 'node:path'
import { HttpError } from './errors.js'
import { inlineScriptHashes, cspFor, BASE_HEADERS } from './security.js'

export const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.map': 'application/json', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2' }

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

export function createStatic({ dir }) {
  const root = path.resolve(dir)
  let indexCache = null // { mtimeMs, size, body, csp }

  const loadIndex = () => {
    const file = path.join(root, 'index.html')
    let st
    try {
      st = fs.statSync(file)
    } catch {
      return null
    }
    if (!indexCache || indexCache.mtimeMs !== st.mtimeMs || indexCache.size !== st.size) {
      const body = fs.readFileSync(file)
      indexCache = { mtimeMs: st.mtimeMs, size: st.size, body, csp: cspFor(inlineScriptHashes(body.toString('utf8'))) }
    }
    return indexCache
  }

  return {
    root,
    cspHeader: () => loadIndex()?.csp || cspFor([]),
    serve(req, res, pathname) {
      let file = resolveStaticPath(root, pathname)
      let st = null
      try {
        st = fs.statSync(file)
      } catch {}
      if (!st || st.isDirectory() || path.basename(file) === 'index.html') {
        const idx = loadIndex()
        if (!idx) {
          res.writeHead(500, { 'content-type': 'text/plain', ...BASE_HEADERS })
          return res.end('Frontend not built yet. Run: npm run build')
        }
        res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache', 'content-security-policy': idx.csp, 'content-length': idx.body.length, ...BASE_HEADERS })
        return res.end(req.method === 'HEAD' ? undefined : idx.body)
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', 'content-length': st.size, ...BASE_HEADERS })
      if (req.method === 'HEAD') return res.end()
      const s = fs.createReadStream(file)
      s.on('error', () => res.destroy())
      s.pipe(res)
    },
  }
}
