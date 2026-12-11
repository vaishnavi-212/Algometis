// Starts sandbox/runner.mjs in a separate, locked-down Node process to run AI-generated algorithm code
// (v13, Algorithm Builder). This is the ONLY place in the project that starts a process; the API
// server (server/) never evaluates generated code itself, and student-submitted code is never run
// here at all (that goes only to an optional external sandbox, server/review/sandbox.js).
//
// Why a child process with the permission model (and not a browser iframe): the verification gate
// must run before anything is shown, on the server, deterministically and with limits the server
// controls. Each run gets:
//   - Node's permission model: read access to runner.mjs only; no writes, no child processes,
//     no worker threads, no native addons, no WASI (--permission, or --experimental-permission on 20)
//   - --disallow-code-generation-from-strings, and a vm context per call with code generation off
//   - an empty environment (no secrets), cwd set to this folder
//   - a 64 MB heap, a hard wall-clock kill, a per-call vm timeout, an output size cap
//   - at most SANDBOX_CONCURRENCY children at once (default 1) to fit a 512 MB host
// Network: Node's permission model (v20/22) does not restrict sockets, so the vm context simply has no
// networking objects (no require, import, fetch, process); the parser allowlist rejects any way to
// name them before the code is sent.

import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const RUNNER = path.join(HERE, 'runner.mjs')

/** The permission flag this Node version supports, or null (then nothing is run). */
export function permissionFlag(flags = process.allowedNodeEnvironmentFlags) {
  if (flags.has('--permission')) return '--permission'
  if (flags.has('--experimental-permission')) return '--experimental-permission'
  return null
}

/** The command-line flags every sandbox child is started with (exported for tests). */
export function childArgs(perm, heapMb = 64) {
  return [perm, `--allow-fs-read=${RUNNER}`, '--disallow-code-generation-from-strings', `--max-old-space-size=${heapMb}`, '--max-semi-space-size=4', '--stack-size=900', RUNNER]
}

export function createProcessSandbox({ concurrency = 1, wallMs = 8000, maxOutputBytes = 4 * 1024 * 1024, heapMb = 64, nodePath = process.execPath } = {}) {
  const perm = permissionFlag()
  let active = 0
  const queue = []
  const stats = { runs: 0, killed: 0, failures: 0 }

  const acquire = () => new Promise((resolve) => (active < concurrency ? (active++, resolve()) : queue.push(resolve)))
  const release = () => {
    const nextOne = queue.shift()
    if (nextOne) nextOne()
    else active--
  }

  /**
   * Run calls against one validated source in a fresh child process.
   * @param {string} source  validated by sandbox/restricted.mjs first (the caller's job)
   * @param {Array<{fn:'run'|'oracle'|'gen', args:any[], steps?:boolean}>} calls
   */
  async function exec(source, calls, { timeoutMs = 2000, maxSteps = 5000 } = {}) {
    if (!perm) return { ok: false, error: 'This Node version has no permission model, so generated code is not run.' }
    await acquire()
    stats.runs++
    try {
      return await new Promise((resolve) => {
        const args = childArgs(perm, heapMb)
        const child = spawn(nodePath, args, { cwd: HERE, env: {}, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
        let out = ''
        let err = ''
        let bytes = 0
        let done = false
        const finish = (r) => {
          if (done) return
          done = true
          clearTimeout(timer)
          resolve(r)
        }
        const kill = (why) => {
          stats.killed++
          child.kill('SIGKILL')
          finish({ ok: false, error: why })
        }
        const timer = setTimeout(() => kill(`killed after ${wallMs} ms (wall-clock limit)`), wallMs)
        child.stdout.on('data', (c) => {
          bytes += c.length
          if (bytes > maxOutputBytes) return kill(`output larger than ${maxOutputBytes} bytes`)
          out += c
        })
        child.stderr.on('data', (c) => {
          if (err.length < 2000) err += c
        })
        child.on('error', (e) => finish({ ok: false, error: `could not start the sandbox process: ${e.message}` }))
        child.on('close', (code) => {
          if (done) return
          if (code !== 0) {
            stats.failures++
            return finish({ ok: false, error: /heap out of memory|Allocation failed/i.test(err) ? 'out of memory (64 MB heap limit)' : `sandbox exited with code ${code}${err ? `: ${err.split('\n').find((l) => l.trim()) || ''}` : ''}`.slice(0, 300) })
          }
          try {
            finish(JSON.parse(out))
          } catch {
            finish({ ok: false, error: 'the sandbox returned invalid output' })
          }
        })
        child.stdin.on('error', () => {})
        child.stdin.end(JSON.stringify({ source, calls, timeoutMs, maxSteps }))
      })
    } finally {
      release()
    }
  }
  return { exec, available: !!perm, permissionFlag: perm, stats: () => ({ ...stats, active, queued: queue.length }) }
}
