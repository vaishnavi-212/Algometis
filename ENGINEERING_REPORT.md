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

## Version 10: agentic expansion

Each item is marked *Verified* (a test or measurement shows it), *Implemented* (built, with tests
for its contract) or *Recommended* (not done). The agent design is documented in
[`docs/AGENTS.md`](docs/AGENTS.md).

| Area | Change | Status |
|---|---|---|
| Orchestration | Agent registry with per-agent tool allowlists and budgets. The Supervisor hands off with tool calls; SSE live progress. | Verified (`tests/v10-agents.test.mjs`, supervisor evals 12/12) |
| Agents | Code Review agent (7 tools), Faithfulness critic, Coach, Quiz and Teacher, each with a deterministic verifier and an offline path | Verified (evals 70/70; agent test files) |
| Human in the loop | Solve `clarify` interrupt and Supervisor `ask_student`; paused threads survive restarts | Verified (`tests/v10-storage.test.mjs`, `tests/v10-ui.test.mjs`) |
| Storage | `node:sqlite` with a JSON fallback; profile import; checkpoints and run traces | Verified (contract tests on both backends) |
| Safety | Delimited student text, allowlists in code, schema-validated tool arguments, signed ids, `ADMIN_TOKEN`, k-anonymity for teacher data | Verified (`tests/v10-injection.test.mjs`, `tests/v10-security.test.mjs`) |
| Accounting | Tokens and cost per run, agent and provider (estimated in mock mode); per-run budgets degrade to offline | Verified |
| Algorithms | A\* (consistent-heuristic check) and edit distance | Verified (brute-force tests) |
| UI | Live trace, Coach, quiz mode, Code Review agent steps, Teacher, tour; nav fixed for 700–1440 px | Verified (walkthrough 89/89, screenshots, accessibility) |
| AST-based C analysis | Would need a parser dependency | Recommended (not done) |
| Sandboxed execution of student C | Unsafe without an isolated runner | Recommended (not done) |
| Live-provider evals | Need API keys | Recommended (`npm run eval -- --live`) |

### Measurements v9 → v10 (same machine, servers alternated per endpoint)
4 vCPU Intel Xeon @ 2.30 GHz, Node v22.23.5, 20 concurrent clients, 5 s per endpoint, mock mode.
Before = `26079f5` (v9 final), after = `7a945a0` (v10). Raw data: `docs/bench/v10-final.json`.

| Endpoint | v9 rps | v9 p50 / p95 / p99 (ms) | v10 rps | v10 p50 / p95 / p99 (ms) | rps change | statuses |
|---|---|---|---|---|---|---|
| `GET /api/health` | 30,561 | 0.52 / 1.28 / 2.08 | 36,404 | 0.5 / 1.03 / 1.58 | +19 % | 200 |
| `GET /api/catalog` | 23,986 | 0.65 / 1.65 / 3.12 | 25,108 | 0.65 / 1.52 / 3.07 | +5 % | 200 |
| `GET /` | 38,534 | 0.43 / 0.99 / 1.6 | 35,501 | 0.46 / 1.06 / 1.78 | -8 % | 200 |
| `GET /app.js` | 4,786 | 3.82 / 7.1 / 9.84 | 6,008 | 3.05 / 5.73 / 7.66 | +26 % | 200 |
| `GET /app.js (br)` | 11,654 | 1.53 / 2.98 / 4.13 | 12,269 | 1.41 / 2.92 / 4.29 | +5 % | 200 |
| `POST /api/rescore` | 1,916 | 9 / 16.42 / 24.86 | 1,747 | 10.67 / 18.17 / 23.66 | -9 % | 200 |
| `POST /api/agent/solve` | 596 | 31.56 / 44.92 / 68.99 | 388 | 48.14 / 74.22 / 96.87 | -35 % | 200 |
| `POST /api/agent/tutor` | 2,425 | 7.52 / 14.33 / 16.41 | 2,011 | 8.62 / 18.03 / 28.32 | -17 % | 200 |
| `POST /api/agent/analyze-code` | 12,040 | 1.47 / 2.86 / 3.92 | 1,600 | 10.45 / 25.06 / 40.98 | -87 % | 200 |

| Micro-benchmark (ms per call) | v9 | v10 |
|---|---|---|
| buildEvidence:search | 0.029 | 0.026 |
| buildEvidence:sort | 0.121 | 0.104 |
| buildEvidence:traversal | 0.192 | 0.29 |
| buildEvidence:shortest_path | 0.33 | 0.404 |
| buildEvidence:mst | 0.136 | 0.128 |
| buildEvidence:ordering | 0.067 | 0.063 |
| buildEvidence:knapsack | 0.113 | 0.089 |
| buildEvidence:scheduling | 0.038 | 0.027 |
| buildEvidence:sequence_similarity | 0.1 | 0.129 |
| buildEvidence:coin_change | 0.086 | 0.055 |
| profileSave20k_ms | 50.8 | 42.97 |
| profileFileBytes20k | 8047107 | 8047107 |
| profileSave20k_syncBlock_ms | 40.68 | 27.89 |

**Regressions, stated plainly.** The agent endpoints do more work in v10.

- **`/api/agent/analyze-code` (−87 %).** This is no longer one static pass. It is a tool loop of about 7 LLM calls (offline stand-ins in mock mode), plus a verifier, memory reads and writes, metering and a persisted run trace. Branch 4 profiled and cut its in-process cost (0.45 → 0.21 ms); what remains is the agent loop itself. In absolute terms the p50 is 10 ms.
- **`/api/agent/solve` (−35 %).** It adds the Faithfulness critic node (2 more LLM calls), per-agent metering, durable checkpoints and run-trace persistence.
- **`/api/agent/tutor` (−17 %).** It is now metered and its runs are persisted.
- **`buildEvidence:shortest_path` and `:sequence_similarity`.** These now compare one more candidate each (A\*, edit distance).
- **`buildEvidence:traversal` (0.19 → 0.29 ms).** This family has the same candidates as in v9; the cause was not investigated and may be noise.

The other endpoints changed between −9 % and +26 % (health +19 %, `/app.js` +26 %, `/` −8 %, rescore −9 %).
These numbers are reported as measured; no cause was investigated for them.

## Version 11: a personal study space

Each item is marked *Verified* (a test or measurement shows it), *Implemented* (built, with tests for its
contract) or *Recommended* (not done). Test and benchmark output is in `TEST_REPORT.md`.

| Area | Change | Status |
|---|---|---|
| Scope | The Teacher agent, page, API, link, tests and eval cases are removed; AlgoMetis is for students only. Nothing else was removed (inventory 0 removed), and the other pages are unchanged (66/66 screenshots identical below the nav). | Verified |
| Calendar logic | `shared/calendar.js`: day arithmetic on UTC midnights with the student's local "today" (sent by the browser, checked to be within ±2 days of the server's date), date parsing, preference normalisation, important dates, the study schedule, the month view, streak and progress, `.ics` export. Pure functions with no clock. | Verified (`tests/v11-calendar.test.mjs`) |
| Coach, plan mode | Personal: exam topics in the next 21 days first (with prerequisites), level-assumed topics accepted by the verifier, focus areas, `get_calendar`, dated schedule in the response | Verified (tests, 7 eval cases) |
| Coach, ask mode | New tool loop with calendar tools and a verifier: dates must come from tool results, and no claimed writes without a tool; offline intent rules | Verified (tests incl. a lying LLM, 6 eval cases) |
| Supervisor | Calendar, review, date and progress questions go to the Coach; Coach-page context; problems still go to Solve | Verified (4 eval cases, tests) |
| API | `POST /api/profile/:id/prefs`, `GET /api/coach/calendar/:id`, `GET /api/coach/ics/:id`, `POST /api/coach/events/:id`, `/reviews/:id`, `/sessions/:id`; `GET /api/profile/:id` adds `prefs` and `progress`; `POST /api/agent/coach` accepts `question`. All validated (17 tested 400s); anonymous students cannot write. | Verified |
| UI | Coach page: today strip, pending reviews (done / tomorrow), important dates, month calendar with day panel and date form, profile card, Ask your Coach; preferred code language in the visualizer. Existing components and design tokens only, in all palettes and light mode. | Verified (walkthrough 90/90, screenshots) |
| Storage | `STORAGE=supabase`: hosted Postgres over PostgREST with `fetch` and no dependency. Lazy per-student profiles with a freshness window; unsaved local changes win; shared checkpoints, quiz keys and traces; outage → 503 with no overwrite; `docs/supabase-schema.sql` (RLS on, no policies); `npm run db:migrate`; new secret keys on `apikey` only | Verified against a local PostgREST stand-in; **not run against a real Supabase project** |

### Design notes
- **Why Supabase over REST, not a Postgres driver.** The server has zero runtime dependencies, and a driver (`pg`) would be the first. PostgREST over HTTPS needs only `fetch`, works from any free host, and Supabase's free tier is enough for a class.
- **Consistency across instances.** Each profile is one row, and the last write wins per student. With `PROFILE_CACHE_MS=2000`, an instance re-reads a student at most every 2 s. Two devices of the same student changing the same profile within that window on different instances can lose one change. This is acceptable for one student's own data, and it is fixed properly by the 11.1 item below.
- **Rate limits stay per process.** Several instances behind a load balancer each keep their own token buckets, so the effective limit multiplies by the number of instances.

### Limitations
- Not tested against a real Supabase project (see `TEST_REPORT.md`).
- Live-provider evals were still not run; no keys were configured.
- The Coach plans whole sessions. It does not split topics into time slots within a day, and it does not read external calendars.

### Recommended for 11.1
1. **Optimistic concurrency for profile rows.** Save with `updated_at=eq.<last read>`; on a conflict, re-read and re-apply the change. This removes the lost-update window between instances.
2. **Notifications.** A daily summary (today's sessions, reviews due, exams this week): Web Push, or email through a free provider. Also a reminder N days before an important date.
3. **Accounts across devices.** Sign in (Supabase Auth, free) so a student's calendar follows them from laptop to phone. Today the profile is tied to one browser's signed id.
4. **Calendar sync in.** Import an `.ics` URL (a college timetable or exam schedule) as important dates, in addition to the export.
5. **Weekly review agent step.** Each week the Coach compares planned and done sessions, adjusts the study load (hours a week) and reports what moved.
6. **Shared rate limits.** Keep token buckets in the database (or Redis) when running several instances.
7. **Live evals.** Run `npm run eval -- --live` with free keys and record per-provider accuracy, including the new Coach ask cases.
