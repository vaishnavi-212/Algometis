// JSON-lines logger. LOG_LEVEL = silent | error | warn | info | debug.

const LEVELS = { silent: 0, error: 1, warn: 2, info: 3, debug: 4 }

export function createLogger({ level = 'info', stream = process.stdout, errStream = process.stderr, now = () => new Date() } = {}) {
  const max = LEVELS[level] ?? LEVELS.info
  const write = (lvl, fields) => {
    if ((LEVELS[lvl] ?? 3) > max) return
    const line = JSON.stringify({ time: now().toISOString(), level: lvl, ...fields })
    ;(lvl === 'error' || lvl === 'warn' ? errStream : stream).write(line + '\n')
  }
  const logger = {
    level,
    error: (fields) => write('error', fields),
    warn: (fields) => write('warn', fields),
    info: (fields) => write('info', fields),
    debug: (fields) => write('debug', fields),
    /** Adapter for modules that log { level, msg, ... } objects. */
    event: (fields) => write(fields.level || 'info', fields),
  }
  return logger
}
