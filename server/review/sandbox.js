// Optional external code-execution sandbox for executed grading.
//
// Student code is NEVER run on the AlgoMetis server (or the Render host). When, and only when,
// SANDBOX_PROVIDER and SANDBOX_URL are set, submissions are sent to a sandbox you host yourself:
//
//   SANDBOX_PROVIDER=piston   a self-hosted Piston (github.com/engineer-man/piston): POST /api/v2/execute
//   SANDBOX_PROVIDER=judge0   a self-hosted Judge0 CE (github.com/judge0/judge0): POST /submissions?wait=true
//
// Public instances are refused (emkc.org's Piston API and ce.judge0.com / RapidAPI's Judge0 are
// shared services whose terms or quotas do not allow a deployed app to send third-party student code;
// host your own). With the adapter unset the app works fully in static mode and every criterion that
// needs execution reports "not run".

const PUBLIC_HOSTS = [/(^|\.)emkc\.org$/i, /(^|\.)judge0\.com$/i, /(^|\.)rapidapi\.com$/i, /(^|\.)sulu\.sh$/i]

// Piston runtime names and Judge0 CE language ids (defaults of a standard install).
const PISTON = { c: 'c', cpp: 'c++', java: 'java', python: 'python', javascript: 'javascript', typescript: 'typescript', go: 'go', rust: 'rust', csharp: 'csharp' }
const JUDGE0 = { c: 50, cpp: 54, java: 62, python: 71, javascript: 63, typescript: 74, go: 60, rust: 73, csharp: 51 }
const FILES = { c: 'main.c', cpp: 'main.cpp', java: 'Main.java', python: 'main.py', javascript: 'main.js', typescript: 'main.ts', go: 'main.go', rust: 'main.rs', csharp: 'Main.cs' }

/** Why a sandbox URL is refused, or null when it is acceptable. */
export function refuseUrl(url) {
  let u
  try {
    u = new URL(url)
  } catch {
    return 'SANDBOX_URL is not a valid URL'
  }
  if (!/^https?:$/.test(u.protocol)) return 'SANDBOX_URL must be http(s)'
  if (PUBLIC_HOSTS.some((re) => re.test(u.hostname.replace(/\.+$/, '')))) return `${u.hostname} is a public shared instance; point SANDBOX_URL at a sandbox you host yourself`
  return null
}

/**
 * @returns null when not configured (static mode), otherwise { provider, url, supportsFlags, execute(req) }.
 * execute({ language, source, stdin, flags?, timeLimitMs? }) →
 *   { status: 'ok' | 'compile_error' | 'runtime_error' | 'timeout' | 'error', stdout, stderr, timeMs, memoryKb }
 */
export function createSandbox({ provider, url, token, timeoutMs = 20000, fetchImpl = globalThis.fetch, log = () => {} } = {}) {
  const kind = String(provider || '').toLowerCase()
  if (!kind || !url) return null
  if (!['piston', 'judge0'].includes(kind)) throw new Error('SANDBOX_PROVIDER must be "piston" or "judge0"')
  const refused = refuseUrl(url)
  if (refused) throw new Error(refused)
  const base = url.replace(/\/+$/, '')
  const headers = { 'content-type': 'application/json', ...(token ? (kind === 'judge0' ? { 'x-auth-token': token } : { authorization: token }) : {}) }

  async function post(path, body) {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), timeoutMs)
    try {
      const res = await fetchImpl(`${base}${path}`, { method: 'POST', redirect: 'error', headers, body: JSON.stringify(body), signal: ctl.signal })
      const chunks = []
      let bytes = 0
      for await (const chunk of res.body) {
        bytes += chunk.length
        if (bytes > 1024 * 1024) throw new Error('Sandbox response exceeds 1 MiB')
        chunks.push(chunk)
      }
      const text = Buffer.concat(chunks).toString('utf8')
      if (!res.ok) throw new Error(`sandbox HTTP ${res.status}: ${text.slice(0, 200)}`)
      return JSON.parse(text)
    } finally {
      clearTimeout(timer)
    }
  }

  async function execute({ language, source, stdin = '', flags = null, timeLimitMs = 5000 }) {
    if (!PISTON[language]) return { status: 'error', stdout: '', stderr: `language ${language} is not supported by the sandbox adapter`, timeMs: null, memoryKb: null }
    try {
      if (kind === 'piston') {
        const r = await post('/api/v2/execute', { language: PISTON[language], version: '*', files: [{ name: FILES[language], content: source }], stdin, run_timeout: timeLimitMs, compile_timeout: 10000, run_memory_limit: 256 * 1024 * 1024 })
        if (r.compile && r.compile.code) return { status: 'compile_error', stdout: '', stderr: String(r.compile.stderr || r.compile.output || '').slice(0, 2000), timeMs: null, memoryKb: null }
        const run = r.run
        if (!run || (!Number.isInteger(run.code) && !run.signal)) throw new Error('Missing sandbox run result')
        const status = run.signal === 'SIGKILL' ? 'timeout' : run.signal || run.code ? 'runtime_error' : 'ok'
        return { status, stdout: String(run.stdout || ''), stderr: String(run.stderr || '').slice(0, 2000), timeMs: Number.isFinite(run.cpu_time) ? run.cpu_time : null, memoryKb: Number.isFinite(run.memory) ? Math.round(run.memory / 1024) : null, timeSource: Number.isFinite(run.cpu_time) ? 'sandbox' : null }
      }
      const r = await post('/submissions?base64_encoded=false&wait=true', { source_code: source, enable_network: false, language_id: JUDGE0[language], stdin, cpu_time_limit: timeLimitMs / 1000, memory_limit: 256000, ...(flags ? { compiler_options: flags } : {}) })
      const id = r.status?.id
      const status = id === 3 ? 'ok' : id === 6 ? 'compile_error' : id === 5 ? 'timeout' : id >= 7 && id <= 12 ? 'runtime_error' : id === 4 ? 'ok' : 'error'
      return { status, compilerOutput: String(r.compile_output || '').slice(0, 2000), stdout: String(r.stdout || ''), stderr: String(r.stderr || r.compile_output || r.message || '').slice(0, 2000), timeMs: r.time ? Math.round(Number(r.time) * 1000) : null, memoryKb: Number.isFinite(r.memory) ? r.memory : null, timeSource: 'sandbox' }
    } catch (e) {
      log({ level: 'warn', msg: 'sandbox request failed', error: e.message })
      return { status: 'error', stdout: '', stderr: e.name === 'AbortError' ? `sandbox timed out after ${timeoutMs} ms` : e.message, timeMs: null, memoryKb: null }
    }
  }
  return { provider: kind, url: base, supportsFlags: kind === 'judge0', execute }
}
