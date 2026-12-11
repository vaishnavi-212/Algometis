import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// Minimal .env loader (no dependency). Existing environment variables win.
// Handles CRLF line endings, an optional "export " prefix, single/double quotes and inline
// "# comments" (a # that follows whitespace, outside quotes).
export function parseDotEnv(text) {
  const out = {}
  for (const raw of String(text).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const body = line.startsWith('export ') ? line.slice(7).trim() : line
    const eq = body.indexOf('=')
    if (eq <= 0) continue
    const key = body.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let val = body.slice(eq + 1).trim()
    const q = val[0]
    if ((q === '"' || q === "'") && val.indexOf(q, 1) > 0) {
      val = val.slice(1, val.indexOf(q, 1))
      if (q === '"') val = val.replace(/\\n/g, '\n')
    } else {
      const hash = val.search(/\s#/)
      if (hash >= 0) val = val.slice(0, hash).trim()
    }
    out[key] = val
  }
  return out
}
function loadDotEnv() {
  const file = path.join(ROOT, '.env')
  if (!fs.existsSync(file)) return
  for (const [key, val] of Object.entries(parseDotEnv(fs.readFileSync(file, 'utf8')))) if (process.env[key] === undefined) process.env[key] = val
}
loadDotEnv()

// ---------------------------------------------------------------------------------------------
// LLM providers. Every provider here speaks the OpenAI chat-completions format except Anthropic.
// `models` is tried in order; on free tiers each model usually has its OWN quota, so listing two
// models doubles the free budget. `rpm` is a self-imposed requests-per-minute cap kept a little
// below the provider's free limit so we move to the next provider BEFORE getting a 429.
// Model names change over time: override with <PROVIDER>_MODELS=model-a,model-b in .env.
// ---------------------------------------------------------------------------------------------
export const PROVIDERS = {
  gemini: { kind: 'openai', label: 'Google Gemini', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', models: ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.6-flash'], rpm: 8, keyEnv: 'GEMINI_API_KEY', signup: 'https://aistudio.google.com/apikey' },
  groq: { kind: 'openai', label: 'Groq', baseURL: 'https://api.groq.com/openai/v1', models: ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'llama-3.3-70b-versatile'], rpm: 25, keyEnv: 'GROQ_API_KEY', signup: 'https://console.groq.com/keys' },
  openrouter: { kind: 'openai', label: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1', models: ['openrouter/free'], rpm: 15, keyEnv: 'OPENROUTER_API_KEY', signup: 'https://openrouter.ai/settings/keys' },
  cerebras: { kind: 'openai', label: 'Cerebras', baseURL: 'https://api.cerebras.ai/v1', models: ['gpt-oss-120b', 'qwen-3-235b-a22b-instruct-2507'], rpm: 25, keyEnv: 'CEREBRAS_API_KEY', signup: 'https://cloud.cerebras.ai' },
  mistral: { kind: 'openai', label: 'Mistral', baseURL: 'https://api.mistral.ai/v1', models: ['mistral-small-latest'], rpm: 50, keyEnv: 'MISTRAL_API_KEY', signup: 'https://console.mistral.ai/api-keys' },
  openai: { kind: 'openai', label: 'OpenAI', baseURL: 'https://api.openai.com/v1', models: ['gpt-4o-mini'], rpm: 400, keyEnv: 'OPENAI_API_KEY', paid: true },
  anthropic: { kind: 'anthropic', label: 'Anthropic Claude', baseURL: 'https://api.anthropic.com/v1', models: ['claude-sonnet-5-5'], rpm: 40, keyEnv: 'ANTHROPIC_API_KEY', paid: true },
  ollama: { kind: 'openai', label: 'Ollama (local)', baseURL: 'http://localhost:11434/v1', models: ['qwen2.5:7b'], rpm: 1000, noKey: true },
}
export const DEFAULT_ORDER = ['gemini', 'groq', 'openrouter', 'cerebras', 'mistral', 'openai', 'anthropic', 'ollama']

const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean)

/**
 * Build the ordered backup chain: one entry per (provider × model × key).
 * - LLM_CHAIN=gemini,groq,...   explicit order (otherwise every provider that has a key, in DEFAULT_ORDER)
 * - <PROVIDER>_API_KEY=k1,k2    several keys are rotated before moving on
 * - <PROVIDER>_MODELS=m1,m2     override models;  <PROVIDER>_RPM=n  override the per-minute cap
 * - LLM_PROVIDER / LLM_API_KEY / LLM_MODEL / LLM_BASE_URL (v1-v7 style) still work and go first.
 */
export function buildChain(env = process.env) {
  const entries = []
  const add = (name, p, key, model, extra = {}) =>
    entries.push({ id: `${name}:${model}${key ? `:${key.slice(-4)}` : ''}`, name, kind: p.kind, label: p.label, baseURL: extra.baseURL || p.baseURL, model, apiKey: key || '', rpm: num(env[`${name.toUpperCase()}_RPM`], p.rpm || 30, { min: 1 }), keyHint: key ? `…${key.slice(-4)}` : 'no key' })

  // legacy single-provider settings
  const legacy = (env.LLM_PROVIDER || '').toLowerCase().trim()
  if (legacy && legacy !== 'mock' && (env.LLM_API_KEY || PROVIDERS[legacy]?.noKey || env.LLM_BASE_URL)) {
    const p = PROVIDERS[legacy] || { kind: 'openai', label: 'OpenAI-compatible', baseURL: env.LLM_BASE_URL, models: [env.LLM_MODEL || 'default'], rpm: 30 }
    const models = env.LLM_MODEL ? [env.LLM_MODEL] : p.models
    for (const m of models) for (const k of list(env.LLM_API_KEY).length ? list(env.LLM_API_KEY) : ['']) add(legacy, p, k, m, { baseURL: env.LLM_BASE_URL })
  }

  const explicit = list(env.LLM_CHAIN).map((x) => x.toLowerCase()).filter((x) => x !== 'mock')
  const order = explicit.length ? explicit : DEFAULT_ORDER.filter((n) => n !== 'ollama' || env.OLLAMA_URL)
  for (const name of order) {
    const p = PROVIDERS[name]
    if (!p) continue
    const keys = p.noKey ? [''] : list(env[p.keyEnv])
    if (!keys.length) continue
    const models = list(env[`${name.toUpperCase()}_MODELS`]).length ? list(env[`${name.toUpperCase()}_MODELS`]) : p.models
    const baseURL = name === 'ollama' && env.OLLAMA_URL ? env.OLLAMA_URL : undefined
    for (const m of models) for (const k of keys) if (!entries.some((e) => e.name === name && e.model === m && e.apiKey === k)) add(name, p, k, m, { baseURL })
  }
  return entries
}

/** Read a numeric setting; anything that is not a finite number (or is out of range) uses the default. Never NaN. */
export function num(value, def, { min = -Infinity, max = Infinity, int = false } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') return def
  const n = Number(String(value).trim())
  if (!Number.isFinite(n) || n < min || n > max) return def
  return int ? Math.floor(n) : n
}
const bool = (v, def) => (v === undefined || v === '' ? def : /^(1|true|yes|on)$/i.test(String(v).trim()))

function parsePrices(raw) {
  if (!raw) return {}
  try {
    const p = JSON.parse(raw)
    return Object.fromEntries(Object.entries(p && typeof p === 'object' ? p : {}).filter(([, v]) => v && Number.isFinite(v.in) && Number.isFinite(v.out)))
  } catch {
    return {}
  }
}

export function buildConfig(env = process.env) {
  const onRender = String(env.RENDER || '').toLowerCase() === 'true'
  return {
    port: num(env.PORT, 8787, { min: 0, max: 65535, int: true }),
    // On Render (it sets RENDER=true) the server must listen on every interface, sits behind Render's
    // proxy, and is reached by the hostname Render gives it.
    host: String(env.HOST || (onRender ? '0.0.0.0' : '127.0.0.1')).trim(),
    allowedHosts: [...list(env.ALLOWED_HOSTS), ...(env.RENDER_EXTERNAL_HOSTNAME ? [env.RENDER_EXTERNAL_HOSTNAME] : [])].map((h) => h.toLowerCase()),
    trustProxy: bool(env.TRUST_PROXY, onRender),
    // Browser origins allowed to call the API from another domain (the frontend on Vercel), e.g.
    // https://algometis.vercel.app. A "*" inside a host matches preview URLs: https://algometis-*.vercel.app
    allowedOrigins: list(env.ALLOWED_ORIGINS).map((o) => o.toLowerCase().replace(/\/+$/, '')),
    logLevel: String(env.LOG_LEVEL || 'info').trim().toLowerCase(),
    bodyLimit: num(env.BODY_LIMIT_BYTES, 256 * 1024, { min: 1024, int: true }),
    agentDeadlineMs: num(env.AGENT_DEADLINE_MS, 90000, { min: 1000, int: true }),
    shutdownTimeoutMs: num(env.SHUTDOWN_TIMEOUT_MS, 10000, { min: 0, int: true }),
    profileLimit: num(env.PROFILE_LIMIT, 100000, { min: 1, int: true }),
    llmChain: buildChain(env),
    llmRouter: {
      timeoutMs: num(env.LLM_TIMEOUT_MS, 30000, { min: 1 }),
      maxWaitMs: num(env.LLM_MAX_WAIT_MS, 8000, { min: 0 }),
      offlineFallback: env.LLM_OFFLINE_FALLBACK !== 'off',
    },
    dataDir: path.resolve(ROOT, env.DATA_DIR || 'data'),
    // v10 durable storage: auto | sqlite | json; v11: supabase (hosted Postgres, see server/storage/index.js)
    storage: ['auto', 'sqlite', 'json', 'supabase'].includes(String(env.STORAGE || '').trim().toLowerCase()) ? String(env.STORAGE).trim().toLowerCase() : 'auto',
    supabaseUrl: String(env.SUPABASE_URL || '').trim(),
    // a secret key (sb_secret_…); SUPABASE_SERVICE_KEY is the legacy service_role name
    supabaseKey: String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_KEY || '').trim(),
    profileCacheMs: num(env.PROFILE_CACHE_MS, 2000, { min: 0, int: true }),
    checkpointTtlMs: num(env.CHECKPOINT_TTL_MS, 24 * 60 * 60 * 1000, { min: 1000, int: true }),
    runTraceLimit: num(env.RUN_TRACE_LIMIT, 500, { min: 1, int: true }),
    // v10 security: HMAC secret for signed student ids (generated into DATA_DIR/.id-secret if unset),
    // and the admin token for metrics, run traces and provider details.
    idSecret: String(env.ID_SECRET || '').trim(),
    adminToken: String(env.ADMIN_TOKEN || '').trim(),
    // v13: optional self-hosted code sandbox for executed grading (off unless both are set)
    sandbox: { provider: String(env.SANDBOX_PROVIDER || '').trim().toLowerCase(), url: String(env.SANDBOX_URL || '').trim(), token: String(env.SANDBOX_TOKEN || '').trim(), timeoutMs: num(env.SANDBOX_TIMEOUT_MS, 20000, { min: 1000, int: true }) },
    // v13: optional embeddings for the Mentor/Coach retriever (off by default; BM25 is always available)
    embeddings: (() => {
      const provider = String(env.EMBEDDINGS_PROVIDER || 'off').trim().toLowerCase()
      const reuse = provider === 'gemini' ? env.GEMINI_API_KEY : provider === 'mistral' ? env.MISTRAL_API_KEY : ''
      return { provider, apiKey: String(env.EMBEDDINGS_API_KEY || reuse || '').trim(), model: String(env.EMBEDDINGS_MODEL || '').trim() || undefined, dims: num(env.EMBEDDINGS_DIMS, 256, { min: 32, max: 3072, int: true }), timeoutMs: num(env.EMBEDDINGS_TIMEOUT_MS, 2500, { min: 200, max: 20000, int: true }) }
    })(),
    // v13: the Algorithm Builder (generated code runs only in a permission-restricted child process)
    builder: { enabled: !/^(0|off|false|no)$/i.test(String(env.ALGORITHM_BUILDER ?? 'on').trim()), timeoutMs: num(env.BUILDER_RUN_TIMEOUT_MS, 2000, { min: 200, max: 10000, int: true }), heapMb: num(env.BUILDER_HEAP_MB, 64, { min: 16, max: 256, int: true }) },
    // v10 per-run budget (all agents of one request together) and optional prices for cost estimates
    runTokenBudget: num(env.RUN_TOKEN_BUDGET, 200000, { min: 1000, int: true }),
    llmPrices: parsePrices(env.LLM_PRICES),
    // Token buckets per client and route class. RATE_LIMIT_MAX / RATE_LIMIT_WINDOW_MS (v8 names) still set the agent class.
    rateLimit: {
      windowMs: num(env.RATE_LIMIT_WINDOW_MS, 5 * 60 * 1000, { min: 1000 }),
      max: num(env.RATE_LIMIT_MAX, 40, { min: 1 }),
      classes: {
        agent: { capacity: num(env.RATE_LIMIT_MAX, 40, { min: 1 }), windowMs: num(env.RATE_LIMIT_WINDOW_MS, 5 * 60 * 1000, { min: 1000 }) },
        rescore: { capacity: num(env.RATE_LIMIT_RESCORE_MAX, 300, { min: 1 }), windowMs: num(env.RATE_LIMIT_RESCORE_WINDOW_MS, 60 * 1000, { min: 1000 }) },
        write: { capacity: num(env.RATE_LIMIT_WRITE_MAX, 120, { min: 1 }), windowMs: num(env.RATE_LIMIT_WRITE_WINDOW_MS, 60 * 1000, { min: 1000 }) },
        // v13: stricter classes for sandbox execution (checked only when a sandbox is configured) and the Algorithm Builder
        execute: { capacity: num(env.RATE_LIMIT_EXECUTE_MAX, 6, { min: 1 }), windowMs: num(env.RATE_LIMIT_EXECUTE_WINDOW_MS, 10 * 60 * 1000, { min: 1000 }) },
        builder: { capacity: num(env.RATE_LIMIT_BUILDER_MAX, 4, { min: 1 }), windowMs: num(env.RATE_LIMIT_BUILDER_WINDOW_MS, 15 * 60 * 1000, { min: 1000 }) },
      },
    },
    agent: { maxExecutorTurns: num(env.AGENT_MAX_TURNS, 12, { min: 1, max: 50, int: true }), maxRevisions: 2, maxClarifyRounds: 2, maxTutorTurns: 6, faithfulness: !/^(0|off|false|no)$/i.test(String(env.FAITHFULNESS_CRITIC ?? 'on').trim()) },
  }
}

export const config = buildConfig()
