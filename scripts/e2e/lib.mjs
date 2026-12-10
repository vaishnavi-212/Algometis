// Shared helpers for the browser checks. Playwright is a dev-only TOOL here (pre-installed globally or
// installed by you); it is never a dependency of the project.

import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export function loadPlaywright() {
  const req = createRequire(path.join(process.cwd(), 'noop.js'))
  try {
    return req('playwright')
  } catch {
    console.error('Playwright is not installed. Install it as a tool (e.g. `npm i -g playwright`), not as a project dependency.')
    process.exit(2)
  }
}

export const arg = (k, d) => {
  const i = process.argv.indexOf(k)
  return i > 0 ? process.argv[i + 1] : d
}

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)) }) })
const CLEAN_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_API_KEY$|^LLM_|^OLLAMA_URL$/.test(k)))

/** Start `node server/index.js` from a checkout (offline mock mode, fresh data dir). */
export async function startServer(checkout, extraEnv = {}) {
  const port = await freePort()
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'))
  const env = { ...CLEAN_ENV, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: data, LOG_LEVEL: 'error', RATE_LIMIT_MAX: '100000', RATE_LIMIT_RESCORE_MAX: '100000', RATE_LIMIT_WRITE_MAX: '100000', ...extraEnv }
  const proc = spawn(process.execPath, ['server/index.js'], { cwd: checkout, env, stdio: ['ignore', 'ignore', 'pipe'] })
  let err = ''
  proc.stderr.on('data', (c) => (err += c))
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break
    } catch {}
    await new Promise((r) => setTimeout(r, 100))
  }
  return { url: `http://127.0.0.1:${port}`, stderr: () => err, stop: () => new Promise((r) => { proc.once('exit', r); proc.kill('SIGTERM'); setTimeout(() => proc.kill('SIGKILL'), 3000) }) }
}

/** Existing pages (v8) plus any extra routes passed in. */
export const PAGES = [
  ['home', '#/'],
  ['mentor', '#/mentor'],
  ['code-review', '#/code-review'],
  ['explore', '#/explore'],
  ['visualize-bubble', '#/visualize/bubble_sort'],
  ['visualize-dijkstra', '#/visualize/dijkstra'],
  ['visualize-compare', '#/visualize/bubble_sort/compare/merge_sort'],
  ['visualize-predict', '#/visualize/quick_sort/predict'],
  ['practice', '#/practice'],
  ['practice-predict', '#/practice/predict'],
  ['practice-fits', '#/practice/fits'],
]

/** v10 pages (no baseline to compare with; screenshotted and walked through). */
export const NEW_PAGES = [
  ['coach', '#/coach'],
  ['practice-quiz', '#/practice/quiz'],
  ['teacher', '#/teacher'],
]

/** Make pages deterministic: seeded Math.random, no animations/transitions, chosen theme mode. */
export async function prepareContext(browser, { width, mode, reducedMotion = 'reduce' }) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1, reducedMotion })
  await ctx.addInitScript(({ mode }) => {
    let a = 42
    Math.random = () => {
      a = (a + 0x6d2b79f5) >>> 0
      let t = a
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    try {
      localStorage.setItem('algometis.look.v6', JSON.stringify({ palette: 'aurora', type: 'clean', mode }))
      localStorage.setItem('algometis.studentId', 's_e2etest1')
      // v10: the first-visit tour is tested on its own (walkthrough); screenshots compare pages without it
      localStorage.setItem('algometis.tourDone', '1')
    } catch {}
  }, { mode })
  return ctx
}

export async function settle(page) {
  await page.waitForLoadState('networkidle').catch(() => {})
  await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {})
  await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' }).catch(() => {})
  await page.waitForTimeout(400)
}
