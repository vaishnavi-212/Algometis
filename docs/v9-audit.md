# v9 audit of the v8 baseline (`b111fb0`)

Every finding below was checked against the baseline code and, where possible, reproduced on a
running baseline server (`node server/index.js` from a detached checkout of `b111fb0`, offline mock
mode, Node v22.23.5). Commands and their real output are quoted. "Fix" names the v9 change.

| ID | Status on baseline | Evidence | Fix (branch) |
|---|---|---|---|
| C1 | **Reproduced** | `curl localhost:8801/%E0%A4%A` → connection reset (`000`), next `curl /api/health` → `000`; log ends with `URIError: URI malformed … Node.js v22.23.5` (process exited). `decodeURIComponent` runs in `serveStatic`, outside the request try/catch. | `server/http/static.js` safe decode → 400; one error boundary per request in `server/http/app.js` (1) |
| C2 | **Reproduced** | In-process: `store.setName('__proto__','polluted')` then `({}).name` → `polluted`. Over HTTP `POST /api/profile/__proto__/name` → `{"error":"Cannot convert undefined or null to object"}` (500) *after* `Object.prototype.name` was set. | `Map`-based store + id allowlist, reserved names refused (1) |
| C3 | **Reproduced** | Truncated `profiles.json` (two profiles, second cut off) → store starts empty; after one `recordStudied` + `flush` the file keys are `[ 's_9' ]`: the surviving profile `s_1` was wiped. | corrupt file quarantined to `profiles.corrupt-<ts>.json`, malformed entries skipped (1) |
| H1 | **Reproduced** | `curl -X POST /api/profile/abc/name -H 'content-type: text/plain' -H 'origin: https://evil.example' -d '{"name":"pwned"}'` → `200`. A cross-site form/`fetch` with `text/plain` needs no CORS preflight. | 415 unless `application/json`; empty untyped POST = `{}` (1) |
| H2 | **Reproduced** | `server.listen(port)` binds all interfaces; `curl /api/health -H 'Host: attacker.example'` → `200` (DNS rebinding possible). | `HOST=127.0.0.1` default; Host allowlist (1) |
| H3 | **Confirmed by reading** | `save()` does `clearTimeout(timer)` on every call: under continuous writes faster than 100 ms nothing is ever written. No `SIGINT`/`SIGTERM` handler, so up to 100 ms (or more) of changes are lost on Ctrl-C. | debounce 100 ms + max wait 1 s, flush on shutdown (1) |
| H4 | **Reproduced / confirmed** | `GET /api/profile/ghost1` returns a fresh profile and inserts it into the in-memory db (persisted on the next write). Saves are `fs.writeFileSync` of the whole file: at 20k profiles one save blocks the event loop for **34.99 ms** (`docs/bench/baseline.json`, `profileSave20k_syncBlock_ms`). | async atomic single-flight writes; GET does not create; `PROFILE_LIMIT` (1) |
| M1 | **Confirmed by reading + measured** | `recorder().add` deep-copies `vars` and `view` (`structuredClone`) for every step; `buildEvidence`/`compareAlgorithms` only use `steps.length`. `buildEvidence` costs 0.09–1.97 ms per call (baseline micro-bench). | counting mode (2) |
| M2 | **Confirmed by reading** | Shown JS: BFS `queue.shift()` (line 55), Dijkstra `pq.sort(...)` + `pq.shift()` (248–249), Prim `pq.sort(...) // a heap in real code` (567–568), topo sort `queue.shift()` (772). Generators do the same (102, 305–306, 622–623, 825). | `MinHeap`, head-index queues (2) |
| M3 | **Reproduced** | `POST /api/agent/tutor` with `"history":[null]` → **500** `{"error":"Cannot read properties of null (reading 'role')"}`. No schema validation on any endpoint. | `server/http/validate.js` (1) |
| M4 | **Reproduced** | `POST /api/agent/solve` without `threadId` → `"threadId":"t_1796814184727"` (time-based, guessable, collides for two requests in the same ms). No per-thread lock: two concurrent requests on one thread both read and write the same checkpoint. | `crypto.randomUUID()`, per-thread lock (1) |
| M5 | **Reproduced** | `curl -sI -H 'accept-encoding: br' /app.js` → no `content-encoding`, no `etag`; `cache-control: no-cache` without a validator means every reload re-downloads 398 KB. | precompressed `.br`/`.gz`, ETag/304 (2) |
| M6 | **Confirmed by reading** | Fixed window per `remoteAddress`, `hits` Map never pruned (grows with every client IP), unaware of proxies (all clients behind a proxy share one bucket). | token buckets per client+route class, swept (1) |
| M7 | **Confirmed by reading** | Router per-provider timeout 30 s, up to 2 tries per entry × N entries + 8 s waits; executor up to 12 turns: one agent request can run for minutes. | `AGENT_DEADLINE_MS` (1) |
| L1 | **Confirmed** | Only `console.log` at start and `console.warn` from the router. No request ids, access log or metrics. | JSON-lines logs, `X-Request-Id`, `/api/metrics` (1) |
| L2 | **Confirmed** | No signal handlers; the store's pending debounce is lost on exit. | graceful shutdown (1) |
| L3 | **Reproduced** | `curl -sI /` → only `content-type`, `cache-control`: no CSP, `X-Frame-Options`, `Referrer-Policy`, COOP (JSON responses do have `nosniff`). | `server/http/security.js` (1) |
| L4 | **Confirmed by reading** | `MemoryCheckpointer` keeps finished threads (`next: END`) for 2 h / up to 1000 threads, each with the full trace and executor messages. | finished threads freed (1) |
| L5 | **Confirmed** | `server/index.js` (191 lines) mixes rate limiting, body parsing, routing, static files, profiles and start-up. | `server/http/*` modules (1) |
| L7 | **Confirmed** | `src/pages/MentorPage.jsx` has `<h2>` headings but no `<h1>`. `public/index.html` loads Google Fonts with a render-blocking `<link rel="stylesheet">`. | (2) |

## Additional findings (Code Review endpoint and page)

| ID | Status | Evidence | Fix |
|---|---|---|---|
| CR1 | **Reproduced** | `POST /api/agent/analyze-code` with `{"question":["a"],"code":{"x":1}}` → `200 analyzed`: non-string fields are coerced with `String()` (`"[object Object]"`) and analysed as C. | strings required (400) (1) |
| CR2 | **Confirmed by reading** | Errors from `analyzeCSubmission` are returned as `400 { error: e.message }`; any unexpected exception (a bug) would also become a 400 with internal text. | only the known validation errors stay 400; other errors → generic 500 with `requestId` (1) |
| CR3 | **Confirmed by reading** | Analyze-code is under `/api/agent/` so it shares the 40-per-5-min agent limit even though it is a cheap deterministic call (11,144 rps in the baseline bench). Kept in the agent class (behaviour preserved; v10 makes it an LLM agent). | none (documented) |
| CR4 | **Confirmed by reading** | `src/pages/CodeReviewPage.jsx` exports its component as `SolvePage` (aliased in `App.jsx`). Cosmetic; kept (renaming an export is out of scope). | none |

## Baseline measurements

`node scripts/bench/run.mjs --dir <baseline checkout> --out docs/bench/baseline.json --seconds 6`
(20 concurrent keep-alive clients, 6 s per endpoint after 0.5 s warm-up, mock mode, rate limits raised).
See `docs/bench/baseline.json` for the full numbers.
