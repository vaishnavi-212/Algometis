# AlgoMetis engineering report

Status labels: **Verified** = implemented and checked by a test or a measured run quoted here;
**Implemented** = in the code, covered indirectly; **Recommended** = not done, suggested next step.

## Version 9: engineering hardening

Baseline: v8, commit `b111fb0`. Evidence for every finding (reproduction commands and output) is in
[`docs/v9-audit.md`](docs/v9-audit.md).

| ID | Finding | Root cause | Change | Status |
|---|---|---|---|---|
| C1 | `GET /%E0%A4%A` killed the process | `decodeURIComponent` in the static handler ran outside the request try/catch | `server/http/static.js` decodes safely (400); `server/http/app.js` has one error boundary per request plus a last-resort catch; `clientError` handler | Verified (`tests/v9-security.test.mjs`) |
| C2 | `__proto__` profile id polluted `Object.prototype` | profiles in a plain object keyed by a URL segment | `Map` store, id allowlist `^[A-Za-z0-9_-]{1,64}$`, reserved names refused | Verified |
| C3 | truncated `profiles.json` wiped on next save | parse error → empty db → overwrite | quarantine to `profiles.corrupt-<ts>.json`, never overwritten; malformed entries skipped | Verified |
| H1 | cross-site `text/plain` POSTs accepted (CSRF) | body parsed as JSON whatever its type | 415 unless `application/json`; empty untyped POST = `{}` | Verified |
| H2 | all interfaces + any Host (DNS rebinding) | `listen(port)` with no host, no Host check | `HOST=127.0.0.1` default, Host allowlist + `ALLOWED_HOSTS`; LAN mode accepts any Host when bound to a non-loopback address without `ALLOWED_HOSTS` | Verified |
| H3 | changes lost under load or on Ctrl-C | trailing debounce without max wait; no signal handling | 100 ms debounce, 1 s max wait, retry after 1 s, flush on SIGINT/SIGTERM | Verified (incl. real child process) |
| H4 | sync whole-file writes; GET created profiles | `writeFileSync`; `db[id] ||= blank` on read | async atomic single-flight writes (temp + fsync + rename); GET never creates; `PROFILE_LIMIT` | Verified |
| M1 | evidence/compare deep-copied every frame to count steps | recorder always `structuredClone`d vars and view | counting mode (`{ line }` per step) for evidence, compare and agent run tools | Verified (identical counts/results/stats, all 20 algorithms, 1,200+ runs); buildEvidence 2.5–6.2× faster |
| M2 | shown JS for Dijkstra/Prim re-sorted the queue, BFS used `shift()` | teaching shortcut | `shared/algorithms/heap.js` (MinHeap) imported with one line; head-index queues in BFS/topological sort, in both shown code and generators; Python unchanged | Verified: 4,420 runs vs baseline, 0 differences; shown code executed in tests |
| M3 | no validation (`history:[null]` → 500) | handlers trusted the body | `server/http/validate.js`, one error shape `{ error, requestId }` | Verified |
| M4 | time-based thread ids, no per-thread lock | `t_${Date.now()}` | `crypto.randomUUID()`, keyed lock | Verified |
| M5 | static files uncompressed, no ETag | `createReadStream` per request | build writes minified CSS + `.br`/`.gz`; negotiation, ETag, Last-Modified, Vary, 304; ≤ 2 MB served from memory; catalog serialised once | Verified |
| M6 | fixed window, never pruned, proxy-unaware | one Map of IP → window | token buckets per client and route class, swept, `Retry-After`, `TRUST_PROXY` | Verified (fake clock) |
| M7 | no overall deadline per agent request | per-provider timeouts only | `AGENT_DEADLINE_MS` → router shortens calls, never starts one with ≤ 250 ms left, then offline rules | Verified |
| L1 | no logs, request ids or metrics | — | JSON-lines logs, `X-Request-Id`, `/api/metrics` (local only, refuses non-local `X-Forwarded-For`) | Verified |
| L2 | no graceful shutdown | — | stop accepting, close idle, 10 s force timer, flush store | Verified |
| L3 | no security headers / CSP | — | nosniff, no-referrer, DENY, COOP; CSP with inline-script SHA-256 hashes computed from `index.html` | Verified (0 CSP violations in the browser walkthrough) |
| L4 | finished conversations kept in memory | checkpointer kept `next: END` threads | deleted after the answer | Verified |
| L5 | `server/index.js` mixed everything | — | `server/http/*` modules; `index.js` = wiring/start-up/shutdown | Implemented |
| L7 | Mentor page had no h1; fonts blocked rendering | — | h1 with the same inline style; fonts loaded by the hashed inline bootstrap script | Verified (axe `page-has-heading-one` gone; screenshots) |
| CR1 | Code Review accepted non-string fields | `String(v)` coercion | strings required (400) | Verified |

### Measurements (same machine, servers alternated per endpoint)

`node scripts/bench/run.mjs --compare <baseline checkout> --out docs/bench/v9-final.json --seconds 5`,
20 keep-alive clients, 5 s per endpoint after a 0.5 s warm-up, offline mock mode, rate limits raised.
Node v22.23.5. All responses were HTTP 200.

| Endpoint | before rps | before p50 / p95 / p99 (ms) | after rps | after p50 / p95 / p99 (ms) | rps change |
|---|---|---|---|---|---|
| `GET /api/health` | 34,292 | 0.54 / 1.17 / 1.73 | 30,565 | 0.56 / 1.26 / 1.97 | -11 % |
| `GET /api/catalog` | 10,703 | 1.64 / 3.01 / 4.65 | 20,741 | 0.85 / 2.01 / 3.96 | +94 % |
| `GET /` | 7,369 | 2.64 / 3.54 / 4.31 | 24,457 | 0.72 / 1.59 / 2.48 | +232 % |
| `GET /app.js` | 3,001 | 6.19 / 10.04 / 15.5 | 4,226 | 4.24 / 8.03 / 11.98 | +41 % |
| `GET /app.js (br)` | 2,100 | 7.98 / 25.77 / 28.15 | 10,321 | 1.43 / 4.58 / 8.35 | +391 % |
| `POST /api/rescore` | 476 | 38.96 / 74.6 / 82.88 | 1,610 | 10.57 / 19.02 / 30.42 | +238 % |
| `POST /api/agent/solve` | 293 | 61.86 / 98.7 / 129.95 | 593 | 32.44 / 38.84 / 65.41 | +102 % |
| `POST /api/agent/tutor` | 2,317 | 7.31 / 15.84 / 20.44 | 2,121 | 8.14 / 15.49 / 20.09 | -8 % |
| `POST /api/agent/analyze-code` | 10,868 | 1.45 / 3.29 / 4.7 | 9,819 | 1.69 / 3.88 / 5.02 | -10 % |

| Micro-benchmark (ms per call) | before | after |
|---|---|---|
| `buildEvidence:search` | 0.074 | 0.029 |
| `buildEvidence:sort` | 0.787 | 0.12 |
| `buildEvidence:traversal` | 0.797 | 0.188 |
| `buildEvidence:shortest_path` | 2.059 | 0.331 |
| `buildEvidence:mst` | 0.669 | 0.14 |
| `buildEvidence:ordering` | 0.282 | 0.067 |
| `buildEvidence:knapsack` | 0.51 | 0.095 |
| `buildEvidence:scheduling` | 0.103 | 0.026 |
| `buildEvidence:sequence_similarity` | 0.466 | 0.084 |
| `buildEvidence:coin_change` | 0.19 | 0.057 |
| `profileSave20k_ms` | 36.65 | 51.19 |
| `profileSave20k_syncBlock_ms` | 32.33 | 32.83 |

Regressions, honestly: `/api/health` (−11 %), `/api/agent/tutor` (−8 %) and `/api/agent/analyze-code`
(−10 %) pay for the per-request Host check, security headers, request id, metrics and logging. A 20k-profile
save takes longer in total because it now fsyncs; the event-loop block from `JSON.stringify` of 8 MB is
unchanged (~33 ms).

### Limitations and recommendations
- **Recommended:** the JSON store serialises the whole file on every save (~33 ms block at 20k profiles). v10 adds SQLite with the JSON store as fallback.
- **Recommended:** colour contrast. axe reports `color-contrast` on 52 nodes (baseline 51) and `heading-order` on 10 (baseline 10). Fixing them changes the visual design, which v9 must not do.
- **Implemented, not verified at scale:** rate-limit numbers are per process; several processes behind a load balancer each keep their own buckets.
- The CSP allows `'unsafe-inline'` for **styles** (React `style={{…}}` attributes need it); scripts are hash-only.
