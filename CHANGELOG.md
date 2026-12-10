# Changelog

## 9.0.0: engineering hardening

### Security
- Malformed URLs return 400 instead of crashing the process; one error boundary per request, generic 500 with a `requestId`.
- Profile store keyed by a `Map` with an id allowlist; `__proto__`/`constructor`/`prototype` refused.
- POST bodies must be `application/json` (415); 256 KB body limit (413).
- `HOST` defaults to `127.0.0.1`; Host allowlist (`ALLOWED_HOSTS`) against DNS rebinding.
- Security headers (nosniff, no-referrer, `X-Frame-Options: DENY`, COOP) and a CSP that allows inline scripts only by SHA-256 hash.
- Per-endpoint request validation with one error format `{ error, requestId }`.
- Token-bucket rate limits per client and route class with `Retry-After`; `TRUST_PROXY`.

### Reliability
- Corrupt `profiles.json` is quarantined, never overwritten; malformed entries are skipped.
- Async atomic single-flight saves (temp + fsync + rename), 100 ms debounce, 1 s max wait, retry on failure.
- GET no longer creates profiles; `PROFILE_LIMIT`.
- `AGENT_DEADLINE_MS` request deadline, enforced by the LLM router.
- Server-generated conversation ids, per-thread lock, finished conversations freed.
- JSON-lines logs, `X-Request-Id`, `GET /api/health/ready`, `GET /api/metrics` (local only), graceful shutdown.
- `.env` parsing handles inline comments, quotes and CRLF; numeric settings never become NaN.

### Performance
- Counting mode for evidence, compare and the agent's run tools (no per-frame deep copies).
- Precompressed (`.br`/`.gz`), minified, in-memory static delivery with ETag/304; catalog serialised once.

### Algorithms
- `shared/algorithms/heap.js` (`MinHeap`). The shown JavaScript for Dijkstra and Prim imports it; BFS and topological sort use a head-index queue. Steps and results are identical to v8 (4,420 compared runs).

### Frontend (minimal)
- The AI Mentor page heading is now an `h1` (same look); Google Fonts no longer block rendering.

### Tooling
- `npm run check:inventory` (nothing from v8 may disappear), `npm run bench`, `npm run compare:generators`, `npm run e2e:walkthrough`, `npm run e2e:screenshots`.
