// Bundles the React frontend into dist/ with esbuild.  Usage: node scripts/build.mjs [--watch]
import * as esbuild from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')
const watch = process.argv.includes('--watch')

fs.mkdirSync(dist, { recursive: true })
fs.copyFileSync(path.join(root, 'public/index.html'), path.join(dist, 'index.html'))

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
  define: { 'process.env.NODE_ENV': JSON.stringify(watch ? 'development' : 'production') },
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
