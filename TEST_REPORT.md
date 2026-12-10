# AlgoMetis test report

Every result below is the real output of a command run on this branch (Linux, Node v22.23.5,
offline mock mode, no API keys).

## Version 11.0.0

Every result below is the real output of a command run on 10 December 2026 (Linux, Node v22.23.5,
offline mock mode, no API keys). "v10" means `main` at `29ae601` (the merge of PR #5).

| Check | Command | v10 | v11 |
|---|---|---|---|
| Unit + integration tests | `npm test` | 185 / 185 | **212 / 212 pass**, 0 fail (3 Teacher tests removed, 30 added) |
| Build | `npm run build` | ok | ok: `dist/app.js` 459 KB, `app.css` 68 KB minified; Brotli 121 KB / 11.7 KB |
| Inventory | `npm run check:inventory` | 0 removed | **0 removed**: files 78 → 174, routes 9 → 11, nav links 5 → 6, API endpoints 9 → 26, npm scripts 6 → 12, CSS selectors 534 → 627, tests 45 → 212 (baseline v8) |
| Agent evals (mock) | `npm run eval` | 70 / 70 | **80 / 80** (solve 38/38, code_review 9/9, supervisor 16/16, learning 17/17); report `evals/results/v11.json` |
| Browser walkthrough | `npm run e2e:walkthrough` | 89 / 89 | **90 / 90 steps ok**, 0 CSP violations, 0 page errors, 0 console errors, 0 error boundaries; built-in accessibility checks: 0 issues on 14 pages (axe-core was not run this time) |
| Screenshots vs v10 | `npm run e2e:screenshots -- --base <v10 checkout>` | — | **66 / 66 identical below the navigation bar**; 44/66 identical as whole pages. The other 22 differ only in the 1440 px nav bar, at x 719–773, where the Teacher link was. Report: `docs/e2e/screenshots-v11.json` |
| Benchmarks vs v10 | `node scripts/bench/run.mjs --compare <v10 checkout> --seconds 3` | — | see below; `docs/bench/v11.json` |

The inventory baseline is v8, and the Teacher feature did not exist then, so removing it does not count
against the check. Its removal is tested: the routes answer 404, and there is no page and no link.

### New test files in v11
- `tests/v11-calendar.test.mjs` (9): day arithmetic and validation (leap years, month/year edges); date parsing as students write dates (17 cases); preferences and important-date validation; the schedule (study days only, capacity, exam revision strictly before the exam, a category exam revises only known or planned topics); the month view (Monday-first grid, pending reviews, next event); streak and progress; `.ics` structure, escaping and CRLF.
- `tests/v11-coach.test.mjs` (12):
  - plan mode: exam first with prerequisites; level and the verifier; the offline agent using `get_calendar` with dated sessions;
  - ask mode: 9 intents and title extraction; the verifier (invented dates, invented writes); add, remove and review done; the offline agent end to end; anonymous students cannot write;
  - an LLM that keeps lying is rejected and the code answer used;
  - Supervisor routing; the HTTP endpoints end to end; 17 validation 400s.
- `tests/v11-supabase.test.mjs` (9), against a local stand-in for Supabase's REST API (`tests/fake-postgrest.mjs`):
  - the profile round-trip, loaded per student and never created by a read;
  - two instances sharing students, with unsaved local changes winning;
  - the freshness window and the cache cap;
  - checkpoints and traces (Infinity kept, prune);
  - an outage gives 503 and does not overwrite the student;
  - two app servers sharing calendars and resuming each other's clarify conversation;
  - misconfiguration is an error; config names;
  - new `sb_secret_` keys on `apikey` only, legacy keys also as Bearer;
  - the migration script (including a `__proto__` id that must be skipped).

**Not tested against a real Supabase project.** The sandbox could not reach supabase.co, so the backend
was tested against the stand-in, which implements the subset of PostgREST it uses: `eq.`/`in.` filters,
`select`, `order`, `limit`, `offset`, upsert with `on_conflict`, `DELETE`, and the `apikey` and
`Authorization` rules. Run `npm start` with `STORAGE=supabase` once against your project. The start-up
log says whether the tables were found and the key works.

### Benchmarks v10 → v11 (requests per second; 20 clients, 3 s per endpoint, servers alternated)

| Endpoint | v10 | v11 |
|---|---|---|
| `GET /api/health` | 18,992 | 23,066 |
| `GET /api/catalog` | 15,344 | 16,412 |
| `GET /` | 21,912 | 24,397 |
| `GET /app.js` (br) | 11,835 | 12,170 |
| `POST /api/rescore` | 1,132 | 1,143 |
| `POST /api/agent/solve` | 296 | 315 |
| `POST /api/agent/tutor` | 1,201 | 962 |
| `POST /api/agent/analyze-code` | 857 | 956 |

The tutor row is noise. Two repeat runs of that endpoint alone (5 s each) gave v10 1,323 vs v11 973,
then v10 1,006 vs v11 1,202. Its code did not change. On this shared 2-CPU machine, differences below
about 25% are not meaningful. v11 adds no work to these endpoints except a no-op profile check per
request with the local storage backends.

## Version 9.0.0

| Check | Command | Result |
|---|---|---|
| Unit + integration tests | `npm test` | **85 / 85 pass**, 0 fail (v8 baseline: 45 / 45) |
| Build | `npm run build` | ok: `dist/app.js` 399.0 KB, `dist/app.css` 59.5 KB minified (69.0 KB source); `app.js.br` 107.5 KB, `app.js.gz` 125.3 KB |
| Inventory | `npm run check:inventory` | 0 items removed (output below) |
| Generators vs v8 | `npm run compare:generators -- <v8 checkout>` | **4,420 runs, 20 algorithms, 0 differences** (full steps and results) |
| Browser walkthrough | `npm run e2e:walkthrough -- --axe <axe.min.js>` | **76 / 76 steps ok**, **0 CSP violations**, 0 page errors, 0 console errors, 0 error boundaries |
| Screenshots vs v8 | `npm run e2e:screenshots -- --base <v8 checkout>` | 51 / 66 identical (11 pages × 1440/1024/390 × dark/light); every difference explained below |
| Accessibility | axe-core 4 (tool, not a dependency) + built-in checks | built-in: 0 issues on 12 pages (v8: 1, Mentor had no h1). axe: color-contrast 52 nodes (v8 51), heading-order 10 (v8 10), page-has-heading-one 0 (v8 1) |
| Benchmarks | `npm run bench -- --compare <v8 checkout> --out docs/bench/v9-final.json --seconds 5` | see `ENGINEERING_REPORT.md` |

### New test files
- `tests/v9-security.test.mjs` (10): malformed URLs, traversal, prototype pollution, 415, Host/403, 413, headers + CSP hashes, generic 500, 404 shape.
- `tests/v9-reliability.test.mjs` (16): old file format, corrupt-file quarantine, malformed entries, max wait, GET does not create + `PROFILE_LIMIT`, readiness on a real failed save (a directory squatting on `profiles.json.tmp`) and recovery, SIGTERM flush in a real child process, rate limits with a fake clock, 429 + `Retry-After`, validation, the Code Review endpoint, the deadline, thread ids/locks, serialised concurrent requests, metrics locality, `.env` parsing.
- `tests/v9-algorithms.test.mjs` (2): counting mode identical for all algorithms on samples and seeded random inputs.
- `tests/v9-shown-code.test.mjs` (7): MinHeap, the shown JS of all 20 algorithms loads, and BFS/Dijkstra/Prim/topological sort shown code run and match the generators (topological sort throws on a cycle).
- `tests/v9-static.test.mjs` (5): encoding negotiation, precompressed copies, ETag/Last-Modified/Vary/304, stale copies ignored, memory refresh, > 2 MB streamed, pre-serialised catalog.

### Screenshot differences (all explained)
| Page / widths | Pixels | Cause |
|---|---|---|
| `visualize-dijkstra` 1440 | ~40k | Intended (M2): the code panel shows `import { MinHeap }` and the heap version of the loop. |
| `visualize-dijkstra` 1024, 390 | page 44 px taller, everything below shifts | Same: two more code lines (`import` + blank line) in the stacked layout. |
| `home` 1440, 1024 | ~16–22k inside the hero code preview | Same: the hero preview animates the Dijkstra code. |
| `mentor`, `visualize-bubble` 390 | 26–27 px on the theme icon in the top bar | Antialiasing that depends on when the (now non-blocking) web fonts finish loading; it appeared/disappeared between repeated runs with identical code. No layout change. |
| `code-review` 1440 (and once at 390) | 3–11 px at the textarea edge | Flaky scrollbar/resize-corner rendering: different pixels on each run, also between two runs of the same build. |

The Mentor page's new `h1` uses the same inline style as the old `h3`; its screenshots are identical at 1440 and 1024.

### Inventory output
```
Inventory check against baseline b111fb0
  files         baseline   78  now  114  missing 0
  pageRoutes    baseline    9  now    9  missing 0
  navLinks      baseline    5  now    5  missing 0
  apiEndpoints  baseline    9  now   11  missing 0
  npmScripts    baseline    6  now   11  missing 0
  cssSelectors  baseline  534  now  534  missing 0
  tests         baseline   45  now   85  missing 0
OK: current tree is a superset of the baseline (0 items removed).
```

## Version 10.0.0

Same machine and conditions as v9: Linux, Node v22.23.5, 4 vCPU Xeon @ 2.30 GHz, offline mock mode,
no API keys. "v9" means the tip of `v9/2-performance-algorithms` (`26079f5`).

| Check | Command | v9 | v10 |
|---|---|---|---|
| Unit + integration tests | `npm test` | 85 / 85 | **185 / 185 pass**, 0 fail |
| Build | `npm run build` | ok | ok |
| Inventory | `npm run check:inventory` | 0 removed | **0 removed** (output below) |
| Agent evals (mock) | `npm run eval` | — (harness added in v10) | **70 / 70**. The branch 3 baseline (`evals/results/baseline.json`) was 44 / 52; the same 52 cases now pass 52 / 52. |
| Browser walkthrough | `npm run e2e:walkthrough -- --axe <axe.min.js>` | 76 / 76 steps | **89 / 89 steps ok**, **0 CSP violations**, 0 page errors, 0 console errors, 0 error boundaries |
| Screenshots vs v9 | `npm run e2e:screenshots -- --base <v9 checkout>` | — | 0 / 66 identical as whole pages (the navigation bar gained links on every page); **37 / 66 identical below the navigation bar**. Every other difference is explained below. |
| Accessibility | axe-core 4 (a tool, not a dependency) + built-in checks, 15 pages | axe: color-contrast 52, heading-order 10 | axe: **color-contrast 52, heading-order 10** (unchanged; the 3 new pages add none). Built-in checks: 0 issues on all 15 pages. |
| CI | GitHub Actions: Ubuntu Node 20 + 22, Windows Node 22 | — | green on branch 4 after the Windows fix (see below) |

### Evals (mock mode, deterministic)

| Suite | Branch 3 baseline | v10 |
|---|---|---|
| solve | 29 / 34 | 38 / 38 (the same 34 cases: 34 / 34) |
| code_review | 6 / 9 | 9 / 9 |
| supervisor | 9 / 9 | 12 / 12 |
| learning (Coach, Quiz, Teacher) | — | 11 / 11 |
| **overall** | **44 / 52 (84.6 %)** | **70 / 70** |

In mock mode every LLM call is answered by the offline stand-ins, so the eval reports a 100 % offline-answer rate.
No live (`--live`) eval was run: no API keys were configured.

### New test files in v10
- `tests/v10-storage.test.mjs` (9): both storage backends pass the same contract; profile import; checkpoints survive a restart.
- `tests/v10-agents.test.mjs` (17): registry, allowlists, budgets, Supervisor routing and handoffs, SSE event order, old endpoints compatible.
- `tests/v10-evals.test.mjs` (2): the eval harness runs in mock mode.
- `tests/v10-security.test.mjs` (6): signed ids and upgrades, the admin token, run traces.
- `tests/v10-injection.test.mjs` (10): delimited student text, closing-tag neutralisation, allowlists and schema checks, no process spawning or `eval` in `server/`.
- `tests/v10-algorithms.test.mjs` (8): A\* and edit distance against brute force; heuristic checks.
- `tests/v10-code-review-agent.test.mjs` (14): the 7 tools, verifier, memory of recurring mistakes, v8 fields kept, function names not counted as variables.
- `tests/v10-faithfulness.test.mjs` (6): quotes must be real, one revision, the deterministic critic stays the final gate.
- `tests/v10-learning-agents.test.mjs` (17): verified quiz answer keys, adaptive levels, spaced reviews, plan verifier and revisions, k-anonymity, teacher number checks.
- `tests/v10-ui.test.mjs` (5): the browser SSE client against a real server, event → trace mapping, the clarify flow through the stream equals the classic endpoint, quiz routing, nav and routes only added to.

### Bugs found and fixed in branch 5 (each with a test that failed first)
- The injection test walked `server/` with `URL.pathname`, which is `/D:/...` on Windows. The Windows CI job failed on branch 4. Fixed with `fileURLToPath`; a test shows the difference.
- The Code Review memory report listed function names (`int main(`, `int sum(`) as 4-byte variables. This was a v8 bug.
- The navigation bar overflowed the viewport by up to 117 px between 780 and 1080 px wide, and wrapped "AI Mentor"/"Code Review" onto two lines at every width up to 1180 px. This was already true in v9, and new links would have made it worse. A sweep of every 20 px from 700 to 1440 now finds no overflow, no wrapping and no squeezed buttons.

### Screenshot differences below the navigation bar (all explained)
A second, independent run of the pages with small differences was used to separate real changes from render noise.

| Page / widths | Pixels | Cause |
|---|---|---|
| `explore` (all) | 300–500k | Intended: the catalog has 22 algorithms. The A\* and edit-distance cards shift the grid. |
| `practice` (all) | 78–148k | Intended: the new "Quiz (agent)" card below the three existing cards. |
| `visualize-dijkstra` (all) | 1.3–1.7k (1440, 1024); 95k at 390 | Intended: A\* joined the shortest-path family, so the complexity chart has an "A\* search" series and legend entry. At 390 px everything below it shifts by one legend row. |
| `home` (all) | 1.2–1.4k consistently | Intended: "Browse 22 algorithms" and the "22 algorithms" stat (v9: 20). |
| `home` 1440 dark, 1024 light | 17–22k more | Render noise: the animated hero code preview. The differing width and mode change between runs. |
| `mentor`, `practice-predict`, `practice-fits`, `visualize-dijkstra` (one mode at a time) | 1.3–4.6k | Render noise: present in one run and gone in the other, or moving between dark and light. |
| `code-review` 1440/1024 dark | 5–6 | The textarea resize corner, already flaky in v9. |

The navigation bar itself differs on every page: Coach is appended, plus Teacher on a loopback host or with an admin token. Between 701 and 1399 px both sit in a "More" menu. At 1024 px the search box is hidden (as it already was at ≤ 960 px), because the nav needs the room. The first-visit tour is disabled in screenshot runs and tested separately in the walkthrough.

### Benchmarks v9 → v10
`npm run bench -- --compare <v9 checkout> --out docs/bench/v10-final.json --seconds 5`: 20 concurrent clients, mock mode, servers alternated per endpoint. Results are in `ENGINEERING_REPORT.md`.

### Inventory output
```
Inventory check against baseline b111fb0
  files         baseline   78  now  163  missing 0
  pageRoutes    baseline    9  now   12  missing 0
  navLinks      baseline    5  now    7  missing 0
  apiEndpoints  baseline    9  now   22  missing 0
  npmScripts    baseline    6  now   12  missing 0
  cssSelectors  baseline  534  now  552  missing 0
  tests         baseline   45  now  185  missing 0
OK: current tree is a superset of the baseline (0 items removed).
```
