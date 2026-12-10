// HTTP server: JSON API + static frontend. Uses only Node built-ins.
//
// v9: this file is the wiring, start-up and shutdown. The HTTP layer lives in server/http/
// (app, routes, body, static, security, validate, rateLimit, metrics, log, errors).

import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { config, ROOT } from './config.js'
import { createLLM } from './llm/index.js'
import { createStorage, memoryStorage } from './storage/index.js'
import { loadOrCreateSecret } from './security/ids.js'
import { buildSolveGraph } from './agent/solveGraph.js'
import { createHttpApp } from './http/app.js'
import { createLogger } from './http/log.js'

export function createApp({ llm, store, storage, staticDir = path.join(ROOT, 'dist'), cfg = config, logger = createLogger({ level: cfg.logLevel }), now, rateLimiter } = {}) {
  llm ||= createLLM(cfg.llmChain, { ...cfg.llmRouter, log: (m) => logger.warn({ msg: m }) })
  // v10: profiles, graph checkpoints and run traces come from one storage backend (SQLite or JSON).
  // An explicitly given profile store (tests) gets in-memory checkpoints and traces.
  storage ||= store ? memoryStorage({ profiles: store, checkpointTtlMs: cfg.checkpointTtlMs }) : createStorage({ kind: cfg.storage, dataDir: cfg.dataDir, profileLimit: cfg.profileLimit, checkpointTtlMs: cfg.checkpointTtlMs, maxRuns: cfg.runTraceLimit, log: logger.event, supabase: { url: cfg.supabaseUrl, key: cfg.supabaseKey }, profileCacheMs: cfg.profileCacheMs })
  store = storage.profiles
  const checkpointer = storage.checkpointer
  const solveGraph = buildSolveGraph({ checkpointer })
  // signed student ids: ID_SECRET, or a secret kept next to durable data (in-memory storage: per process)
  if (!cfg.idSecret && process.env.RENDER === 'true') logger.warn({ msg: 'ID_SECRET is not set: Render wipes the disk on each deploy, so students would lose their signed ids. Set ID_SECRET.' })
  const idSecret = cfg.idSecret || (storage.kind === 'memory' ? undefined : loadOrCreateSecret(cfg.dataDir, { log: logger.event }))
  return createHttpApp({ llm, store, storage, idSecret, solveGraph, checkpointer, staticDir, cfg, logger, now, rateLimiter })
}

/** Graceful shutdown: stop accepting, close idle connections, force-close after a timer, flush the store. */
export function shutdown(server, { timeoutMs = config.shutdownTimeoutMs, logger } = {}) {
  const app = server.app
  if (app.state.shuttingDown) return app.state.shutdownPromise
  app.state.shuttingDown = true
  app.state.shutdownPromise = new Promise((resolve) => {
    const force = setTimeout(() => {
      logger?.warn({ msg: 'shutdown timer expired; closing remaining connections' })
      server.closeAllConnections?.()
    }, timeoutMs)
    force.unref?.()
    server.close(async () => {
      clearTimeout(force)
      let ok = true
      try {
        await app.storage?.traces?.flush?.() // batched run traces (best-effort)
        await app.store.flush?.()
      } catch (e) {
        ok = false
        logger?.error({ msg: 'final store flush failed', error: e.message })
      }
      app.store.close?.()
      app.storage?.close?.()
      resolve(ok)
    })
    server.closeIdleConnections?.()
  })
  return app.state.shutdownPromise
}

// Start when run directly: `node server/index.js`
const isMain = process.argv[1] && (import.meta.url === pathToFileURL(process.argv[1]).href || process.argv[1].endsWith(path.join('server', 'index.js')))
if (isMain) {
  const logger = createLogger({ level: config.logLevel })
  const server = createApp({ logger })
  server.listen(config.port, config.host, () => {
    const addr = server.address()
    const chain = config.llmChain
    const shown = addr.address === '0.0.0.0' || addr.address === '::' ? 'localhost' : addr.address.includes(':') ? `[${addr.address}]` : addr.address
    if (config.logLevel !== 'silent') {
      console.log(`\n  AlgoMetis running → http://${shown}:${addr.port}  (bound to ${addr.address}:${addr.port})`)
      if (!chain.length) console.log('  AI: offline demo mode (no API keys in .env). See .env.example to connect free providers.\n')
      else {
        console.log(`  AI backup chain (${chain.length} entries, tried top to bottom):`)
        chain.forEach((e, i) => console.log(`    ${String(i + 1).padStart(2)}. ${e.label.padEnd(18)} ${e.model.padEnd(34)} key ${e.keyHint}  (≤${e.rpm}/min)`))
        console.log(`  Offline rules are used only if every entry is unavailable. Test keys with: npm run check-llm\n`)
      }
    }
    logger.info({ msg: 'listening', address: addr.address, port: addr.port })
    // v11: check the hosted database once at start-up and say clearly what is wrong
    const st = server.app.storage
    if (st?.check)
      st.check().then(
        () => config.logLevel !== 'silent' && console.log(`  Storage: Supabase database ${config.supabaseUrl} (tables found, key works)\n`),
        (e) => console.error(`  Storage: the Supabase database is not ready: ${e.message}\n  Run supabase/schema.sql in the Supabase SQL editor and check SUPABASE_URL / SUPABASE_SECRET_KEY.\n`),
      )
  })
  let signals = 0
  const onSignal = async (sig) => {
    if (++signals > 1) process.exit(1)
    logger.info({ msg: 'shutting down', signal: sig })
    const ok = await shutdown(server, { logger })
    process.exit(ok ? 0 : 1)
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
}
