// Bundles the React frontend into dist/ with esbuild.  Usage: node scripts/build.mjs [--watch]
// API_URL=https://your-api.onrender.com builds a frontend that calls an API on another origin (Vercel + Render).
import * as esbuild from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { inlineScriptHashes, cspFor } from '../server/http/security.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')
const watch = process.argv.includes('--watch')

export function apiOrigin(value) {
  const v = String(value || '').trim()
  if (!v) return ''
  let u
  try {
    u = new URL(v)
  } catch {
    throw new Error(`API_URL is not a valid URL: ${v}`)
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('API_URL must start with https://')
  return u.origin
}

/** index.html for a separately hosted frontend: the CSP goes in a meta tag, since the API server does not serve the page. */
export function pageWithCsp(html, api) {
  if (!api) return html
  const csp = cspFor(inlineScriptHashes(html), { connectSrc: [api], frameAncestors: false })
  return html.replace('<meta charset="utf-8" />', `<meta charset="utf-8" />\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`)
}

const api = apiOrigin(process.env.API_URL)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await build()

async function build() {
fs.mkdirSync(dist, { recursive: true })
fs.writeFileSync(path.join(dist, 'index.html'), pageWithCsp(fs.readFileSync(path.join(root, 'public/index.html'), 'utf8'), api))
if (api) console.log(`  API_URL: ${api}`)

const options = {
  entryPoints: { app: path.join(root, 'src/main.jsx') },
  bundle: true,
  format: 'esm',
  outdir: dist,
  jsx: 'automatic',
  loader: { '.js': 'jsx' },
  minify: !watch,
  sourcemap: watch,
  target: ['es2022'],
  define: { 'process.env.NODE_ENV': JSON.stringify(watch ? 'development' : 'production'), __API_BASE__: JSON.stringify(api) },
  logLevel: 'info',
}

// styles.css → dist/app.css (minified in production builds)
const copyCss = () => fs.copyFileSync(path.join(root, 'src/styles.css'), path.join(dist, 'app.css'))
copyCss()

// Precompressed copies for the server (it uses them only when they are newer than the source file).
function compressAll() {
  for (const name of ['index.html', 'app.js', 'app.css']) {
    const file = path.join(dist, name)
    if (!fs.existsSync(file)) continue
    const data = fs.readFileSync(file)
    fs.writeFileSync(`${file}.br`, zlib.brotliCompressSync(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length } }))
    fs.writeFileSync(`${file}.gz`, zlib.gzipSync(data, { level: 9 }))
  }
}

if (watch) {
  const ctx = await esbuild.context(options)
  await ctx.watch()
  fs.watch(path.join(root, 'src'), (_e, f) => f === 'styles.css' && copyCss())
  console.log('esbuild watching src/ …')
} else {
  await esbuild.build(options)
  const css = fs.readFileSync(path.join(dist, 'app.css'), 'utf8')
  const min = await esbuild.transform(css, { loader: 'css', minify: true, target: ['es2022'] })
  fs.writeFileSync(path.join(dist, 'app.css'), min.code)
  compressAll()
  const size = (f) => `${(fs.statSync(path.join(dist, f)).size / 1024).toFixed(1)}kb`
  console.log(`  dist/app.css  ${size('app.css')} (minified; source ${(Buffer.byteLength(css) / 1024).toFixed(1)}kb)`)
  console.log(`  precompressed: app.js.br ${size('app.js.br')}, app.js.gz ${size('app.js.gz')}, app.css.br ${size('app.css.br')}, index.html.br ${size('index.html.br')}`)
}
}
