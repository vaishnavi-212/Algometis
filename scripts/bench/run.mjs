#!/usr/bin/env node
// Benchmark runner.
//   node scripts/bench/run.mjs --out docs/bench/baseline.json [--dir <checkout>] [--seconds 6] [--concurrency 20]
//   node scripts/bench/run.mjs --compare <baselineCheckout> --out docs/bench/compare.json   (alternates servers per endpoint)
// Starts the server(s) in offline mock mode with rate limits raised, runs every endpoint, plus in-process
// micro-benchmarks of buildEvidence and of the profile store save at 20k profiles.

import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runLoad } from './load.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d }
const seconds = Number(arg('--seconds', 6))
const concurrency = Number(arg('--concurrency', 20))
const out = arg('--out', 'docs/bench/result.json')
const dir = path.resolve(arg('--dir', ROOT))
const compareDir = arg('--compare') ? path.resolve(arg('--compare')) : null
const only = arg('--only') ? arg('--only').split(',') : null

const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)) }) })

const CLEAN_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_API_KEY$|^LLM_|^OLLAMA_URL$/.test(k)))

async function startServer(checkout) {
  const port = await freePort()
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-data-'))
  const env = { ...CLEAN_ENV, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: data, LOG_LEVEL: 'silent', RATE_LIMIT_MAX: '100000000', RATE_LIMIT_RESCORE_MAX: '100000000', RATE_LIMIT_WRITE_MAX: '100000000', NODE_ENV: 'production' }
  const proc = spawn(process.execPath, ['server/index.js'], { cwd: checkout, env, stdio: ['ignore', 'pipe', 'pipe'] })
  proc.stdout.on('data', () => {})
  proc.stderr.on('data', () => {})
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) break } catch {}
    await new Promise((r) => setTimeout(r, 100))
  }
  return { port, stop: () => new Promise((r) => { proc.once('exit', r); proc.kill('SIGTERM'); setTimeout(() => proc.kill('SIGKILL'), 3000) }), data }
}

async function endpoints(checkout) {
  const reg = await import(pathToFileURL(path.join(checkout, 'shared/registry.js')))
  const STARTER = `#include <stdio.h>\n\nvoid bubbleSort(int a[], int n) {\n    for (int i = 0; i < n - 1; i++) {\n        for (int j = 0; j < n - i - 1; j++) {\n            if (a[j] > a[j + 1]) {\n                int temp = a[j];\n                a[j] = a[j + 1];\n                a[j + 1] = temp;\n            }\n        }\n    }\n}\n\nint main(void) {\n    int a[] = {64, 25, 12, 22, 11};\n    int n = sizeof(a) / sizeof(a[0]);\n    bubbleSort(a, n);\n    for (int i = 0; i < n; i++) printf("%d ", a[i]);\n    return 0;\n}`
  return [
    { name: 'GET /api/health', path: '/api/health' },
    { name: 'GET /api/catalog', path: '/api/catalog' },
    { name: 'GET /', path: '/' },
    { name: 'GET /app.js', path: '/app.js' },
    { name: 'GET /app.js (br)', path: '/app.js', headers: { 'accept-encoding': 'br' } },
    { name: 'POST /api/rescore', path: '/api/rescore', method: 'POST', body: { problemType: 'shortest_path', constraints: { weighted: true }, input: reg.ALGORITHMS.dijkstra.sample } },
    { name: 'POST /api/agent/solve', path: '/api/agent/solve', method: 'POST', body: { message: 'Find the fastest delivery route from Kitchen to Station. Kitchen to Market 4 min, Kitchen to Park 2 min, Park to Market 1 min, Market to School 5 min, School to Station 6 min.', studentId: 'bench' } },
    { name: 'POST /api/agent/tutor', path: '/api/agent/tutor', method: 'POST', body: { algoId: 'bubble_sort', input: reg.ALGORITHMS.bubble_sort.sample, stepIndex: 3, question: 'Why does this step happen?', studentId: 'bench' } },
    { name: 'POST /api/agent/analyze-code', path: '/api/agent/analyze-code', method: 'POST', body: { question: 'Write a C program to sort n numbers in ascending order.', code: STARTER, studentId: 'bench' } },
  ].filter((e) => !only || only.includes(e.name))
}

async function micro(checkout) {
  const script = `
    const { ALGORITHMS } = await import(${JSON.stringify(pathToFileURL(path.join(checkout, 'shared/registry.js')).href)})
    const { scoreFamily, FAMILIES } = await import(${JSON.stringify(pathToFileURL(path.join(checkout, 'shared/scoring.js')).href)})
    const { buildEvidence, validateFor } = await import(${JSON.stringify(pathToFileURL(path.join(checkout, 'shared/evidence.js')).href)})
    const { createProfileStore } = await import(${JSON.stringify(pathToFileURL(path.join(checkout, 'server/memory/store.js')).href)})
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path')
    const res = {}
    const time = (fn, iters) => { for (let i = 0; i < Math.min(20, iters); i++) fn(); const t0 = process.hrtime.bigint(); for (let i = 0; i < iters; i++) fn(); return Number(process.hrtime.bigint() - t0) / 1e6 / iters }
    for (const fam of Object.keys(FAMILIES)) {
      const best = scoreFamily(fam, {}, {}).best
      const input = ALGORITHMS[best].sample
      const v = validateFor(best, input)
      const s = scoreFamily(fam, {}, v.facts)
      res['buildEvidence:' + fam] = Math.round(time(() => buildEvidence(s, input, s.best), 200) * 1000) / 1000
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-store-'))
    const store = createProfileStore(dir)
    for (let i = 0; i < 20000; i++) { store.recordStudied('s_' + i, 'bubble_sort'); store.recordRecommendation('s_' + i, 'dijkstra', 'route problem ' + i) }
    if (store.flush) await store.flush()
    const t0 = process.hrtime.bigint(); for (let i = 0; i < 5; i++) { store.recordStudied('s_' + i, 'dfs'); await store.flush() } res['profileSave20k_ms'] = Math.round(Number(process.hrtime.bigint() - t0) / 1e6 / 5 * 100) / 100
    res['profileFileBytes20k'] = fs.statSync(path.join(dir, 'profiles.json')).size
    // event-loop block during a save: how long a timer scheduled before save is delayed
    store.recordStudied('s_x', 'bubble_sort')
    const t1 = process.hrtime.bigint(); const p = store.flush(); const blockedMs = Number(process.hrtime.bigint() - t1) / 1e6; await p
    res['profileSave20k_syncBlock_ms'] = Math.round(blockedMs * 100) / 100
    fs.rmSync(dir, { recursive: true, force: true })
    console.log(JSON.stringify(res))
    process.exit(0)
  `
  const outp = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: checkout, encoding: 'utf8', env: { ...CLEAN_ENV, LOG_LEVEL: 'silent' } })
  return JSON.parse(outp.trim().split('\n').at(-1))
}

const result = { date: new Date().toISOString(), node: process.version, cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model, concurrency, seconds, mode: 'offline mock (no API keys), rate limits raised' }
const sha = (d) => { try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: d, encoding: 'utf8' }).trim() } catch { return null } }

if (!compareDir) {
  result.commit = sha(dir)
  const srv = await startServer(dir)
  result.http = {}
  for (const e of await endpoints(dir)) {
    result.http[e.name] = await runLoad({ url: `http://127.0.0.1:${srv.port}${e.path}`, method: e.method, headers: e.headers, body: e.body, concurrency, durationMs: seconds * 1000 })
    console.log(e.name.padEnd(30), JSON.stringify(result.http[e.name]))
  }
  await srv.stop()
  result.micro = await micro(dir)
  console.log('micro', JSON.stringify(result.micro))
} else {
  result.baselineCommit = sha(compareDir)
  result.currentCommit = sha(dir)
  const a = await startServer(compareDir)
  const b = await startServer(dir)
  result.http = {}
  for (const e of await endpoints(dir)) {
    const before = await runLoad({ url: `http://127.0.0.1:${a.port}${e.path}`, method: e.method, headers: e.headers, body: e.body, concurrency, durationMs: seconds * 1000 })
    const after = await runLoad({ url: `http://127.0.0.1:${b.port}${e.path}`, method: e.method, headers: e.headers, body: e.body, concurrency, durationMs: seconds * 1000 })
    result.http[e.name] = { before, after }
    for (const [k, r] of Object.entries({ before, after })) if (Object.keys(r.statuses).some((s) => s !== '200')) console.warn(`  WARNING ${e.name} ${k}: non-200 statuses ${JSON.stringify(r.statuses)}`)
    console.log(e.name.padEnd(30), `before ${before.rps} rps p50 ${before.p50} p99 ${before.p99} | after ${after.rps} rps p50 ${after.p50} p99 ${after.p99}`)
  }
  await a.stop()
  await b.stop()
  result.micro = { before: await micro(compareDir), after: await micro(dir) }
  console.log('micro', JSON.stringify(result.micro))
}
fs.mkdirSync(path.dirname(path.resolve(ROOT, out)), { recursive: true })
fs.writeFileSync(path.resolve(ROOT, out), JSON.stringify(result, null, 2) + '\n')
console.log('wrote', out)
