// HTTP errors. Every error response has one shape: { error, requestId } (plus optional extra fields).

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.status = status
    this.extra = extra
    this.expose = true
  }
}

export const badRequest = (msg, extra) => new HttpError(400, msg, extra)

/** Turn any thrown value into [status, body]. Unknown errors become a generic 500 (details go to the log only). */
export function toErrorResponse(err, requestId) {
  if (err && err.expose && Number.isInteger(err.status)) return [err.status, { error: err.message, ...(err.extra || {}), requestId }]
  return [500, { error: 'Internal server error', requestId }]
}
