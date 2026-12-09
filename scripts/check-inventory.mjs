#!/usr/bin/env node
// Inventory check: "improve, never remove".
//
//   node scripts/check-inventory.mjs                 check the working tree against docs/inventory-baseline.json
//   node scripts/check-inventory.mjs --record <rev>  (re)write the baseline from a git revision
//
// The baseline lists every tracked file, page route (src/App.jsx), navigation link
// (src/components/Navbar.jsx), API endpoint, npm script, CSS selector and test name of the
// baseline commit. The check fails if the current tree is not a SUPERSET of it.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASELINE = path.join(ROOT, 'docs', 'inventory-baseline.json')
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

// ---------------------------------------------------------------- extractors (pure: text in, list out)
export function routesFromApp(src) {
  const out = new Set(['home'])
  for (const m of src.matchAll(/page\s*===\s*'([\w-]+)'/g)) out.add(m[1])
  return [...out].sort()
}

export function navLinksFromNavbar(src) {
  const out = new Set()
  for (const m of src.matchAll(/\[\s*'([\w-]+)'\s*,\s*'([^']+)'\s*,\s*'(#\/[^']*)'\s*\]/g)) out.add(`${m[1]}|${m[2]}|${m[3]}`)
  return [...out].sort()
}

/** Endpoints are written as literal 'METHOD /api/...' strings; the v8 profile routes were regex-dispatched. */
export function endpointsFromServer(files) {
  const out = new Set()
  for (const src of files) {
    for (const m of src.matchAll(/['"`](GET|POST|PUT|PATCH|DELETE) (\/api\/[^'"`\s]*)['"`]/g)) out.add(`${m[1]} ${m[2]}`)
    if (/\\\/api\\\/profile\\\//.test(src)) {
      if (/method === 'GET' && !action/.test(src)) out.add('GET /api/profile/:id')
      for (const m of src.matchAll(/method === '(\w+)' && action === '(\w+)'/g)) out.add(`${m[1]} /api/profile/:id/${m[2]}`)
    }
  }
  return [...out].sort()
}

export function cssSelectors(css) {
  const out = new Set()
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const m of clean.matchAll(/([^{}]+)\{/g)) {
    const sel = m[1].trim().replace(/\s+/g, ' ')
    if (!sel || sel.startsWith('@media') || sel.startsWith('@supports') || /^(from|to|\d+%)/.test(sel)) continue
    out.add(sel)
  }
  return [...out].sort()
}

function testNames(cwd) {
  let tap = ''
  try {
    tap = execFileSync(process.execPath, ['--test', '--test-reporter=tap', ...fs.readdirSync(path.join(cwd, 'tests')).filter((f) => f.endsWith('.test.mjs')).map((f) => path.join('tests', f))], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, LOG_LEVEL: 'silent' } })
  } catch (e) {
    tap = String(e.stdout || '')
  }
  const out = new Set()
  for (const m of tap.matchAll(/^\s*(?:not )?ok \d+ - (.+?)(?: # .*)?$/gm)) out.add(m[1].trim())
  return [...out].sort()
}

// ---------------------------------------------------------------- snapshot of a tree
function snapshot({ files, read, testCwd }) {
  const serverFiles = files.filter((f) => /^server\/.*\.js$/.test(f)).map(read)
  const pkg = JSON.parse(read('package.json'))
  return {
    files: [...files].sort(),
    pageRoutes: routesFromApp(read('src/App.jsx')),
    navLinks: navLinksFromNavbar(read('src/components/Navbar.jsx')),
    apiEndpoints: endpointsFromServer(serverFiles),
    npmScripts: Object.keys(pkg.scripts || {}).sort(),
    cssSelectors: cssSelectors(read('src/styles.css')),
    tests: testNames(testCwd),
  }
}

function currentTree() {
  const files = git('ls-files', '--cached', '--others', '--exclude-standard').split('\n').filter(Boolean).filter((f) => fs.existsSync(path.join(ROOT, f)))
  return snapshot({ files, read: (f) => fs.readFileSync(path.join(ROOT, f), 'utf8'), testCwd: ROOT })
}

function treeAt(rev) {
  const files = git('ls-tree', '-r', '--name-only', rev).split('\n').filter(Boolean)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inventory-'))
  execFileSync('sh', ['-c', `git archive ${rev} | tar -x -C "${tmp}"`], { cwd: ROOT })
  if (fs.existsSync(path.join(ROOT, 'node_modules'))) fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(tmp, 'node_modules'))
  try {
    return snapshot({ files, read: (f) => git('show', `${rev}:${f}`), testCwd: tmp })
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

export function compare(base, now) {
  const missing = {}
  for (const [k, list] of Object.entries(base)) {
    if (!Array.isArray(list)) continue
    const have = new Set(now[k] || [])
    const gone = list.filter((x) => !have.has(x))
    if (gone.length) missing[k] = gone
  }
  return missing
}

// ---------------------------------------------------------------- CLI
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--record')
  if (i > 0) {
    const rev = process.argv[i + 1] || 'HEAD'
    const commit = git('rev-parse', rev).trim()
    const snap = treeAt(commit)
    fs.mkdirSync(path.dirname(BASELINE), { recursive: true })
    fs.writeFileSync(BASELINE, JSON.stringify({ baselineCommit: commit, recordedAt: new Date().toISOString(), ...snap }, null, 2) + '\n')
    console.log(`Recorded baseline from ${commit}: ${Object.entries(snap).map(([k, v]) => `${v.length} ${k}`).join(', ')}`)
    process.exit(0)
  }
  const base = JSON.parse(fs.readFileSync(BASELINE, 'utf8'))
  const now = currentTree()
  const missing = compare(base, now)
  const lines = Object.keys(now).map((k) => `  ${k.padEnd(13)} baseline ${String(base[k]?.length ?? 0).padStart(4)}  now ${String(now[k].length).padStart(4)}  missing ${missing[k]?.length || 0}`)
  console.log(`Inventory check against baseline ${base.baselineCommit.slice(0, 7)}`)
  console.log(lines.join('\n'))
  if (Object.keys(missing).length) {
    console.error('\nFAIL: items from the baseline are missing:')
    for (const [k, v] of Object.entries(missing)) for (const x of v) console.error(`  - [${k}] ${x}`)
    process.exit(1)
  }
  console.log('OK: current tree is a superset of the baseline (0 items removed).')
}
