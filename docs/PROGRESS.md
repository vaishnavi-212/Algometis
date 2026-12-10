# Progress log (v9 + v10)

> **v11 (10 December 2026):** the Teacher agent was removed (student-only app), and the Coach page
> became the student's study space: profile, important dates, calendar, reviews, Ask your Coach.
> Optional Supabase storage was added. See `CHANGELOG.md` 11.0.0. The log below is the v9/v10 build
> history and mentions the Teacher agent as it was then.

- **Baseline commit (v8, `main`):** `b111fb04fd2fcb4229b32340b1bb5717b3223b04` (`b111fb0 docs: revamp README with architecture and project overview`)
- Pre-flight (2026-12-09): working tree clean, `main` == `origin/main`, remote `origin` present. `gh auth status` reports the token as invalid in this cloud session, but `gh api` works with push/admin permission, so PRs are opened through `gh api` (REST) instead of `gh pr create`.

## Current branch
`v10/5-ui-docs-release` (branch 5 of 5). Earlier: `v9/1-security-reliability`, `v9/2-performance-algorithms`, `v10/3-foundation-orchestration`, `v10/4-agents-safety`.

## Done
- Branch 1 complete: inventory check, audit (`docs/v9-audit.md`), baseline bench, HTTP layer, store, security, validation, rate limits, deadline, threads, observability, .env parsing, 26 new tests (71 total).

- Branch 2 complete: counting mode, MinHeap teaching code (4,000+ generator runs, 0 differences), static delivery (br/gzip, ETag, 304, in-memory assets), h1 + font loading, screenshots/CSP/a11y/e2e scripts, benchmarks, ENGINEERING_REPORT, TEST_REPORT, CHANGELOG 9.0.0.
- Branch 3 complete: CI (Ubuntu Node 20/22 + Windows), eval harness (52 cases, baseline 44/52 = 84.6%), durable storage (`node:sqlite` + JSON fallback, profile import), agent registry, Supervisor (handoff_to / ask_student / finish), SSE `/api/agent/stream`, `docs/langgraph-mapping.md`.
- Branch 4 complete (PR #4):
  - Prompt-injection defence (delimited student text, schema-validated tool arguments, allowlists in code).
  - Signed student ids (HMAC), `ADMIN_TOKEN`, run traces API, token and cost accounting per run/agent/provider.
  - A* search and edit distance (generators, JS/Python code, registry, scoring, brute-force tests).
  - Code Review agent (7 tools, verifier, memory of past mistakes); bugs found by the evals fixed.
  - Faithfulness critic agent in the Solve graph (one revision; quotes verified).
  - Coach, Quiz and Teacher agents; Supervisor hands off to Coach and Quiz.
  - Evals: 70/70 in mock mode (baseline cases: 44/52 → 52/52); `evals/results/v10-branch4.json`.
  - Benchmarks vs branch 3: `docs/bench/v10-branch4.json`.
  - CI fix: the Windows job failed on a `URL.pathname` path in a test (fixed with `fileURLToPath`; CI green on all 3 jobs).
- Branch 5 complete:
  - UI (additions only):
    - live agent progress on AI Mentor (Supervisor stream, fallback to `/api/agent/solve`);
    - `#/coach`, `#/practice/quiz` and `#/teacher` (admin);
    - the Code Review "Agent steps" tab;
    - a first-visit tour;
    - nav links appended, with a "More" menu at 701–1399 px. The nav no longer overflows or wraps at any width from 700 to 1440 px.
  - Fix: the Code Review memory report listed function names as variables (a v8 bug).
  - Verification:
    - walkthrough 89/89, 0 CSP violations;
    - screenshots vs branch 2: 37/66 identical below the nav, every other difference explained;
    - axe totals unchanged (contrast 52, heading-order 10).
  - `docs/AGENTS.md` (grading guide, Mermaid diagram, annotated real trace).
  - Release 10.0.0: CHANGELOG, TEST_REPORT, ENGINEERING_REPORT, IMPLEMENTATION_STATUS, README, complete `.env.example`.
  - Benchmarks v9 → v10: `docs/bench/v10-final.json`. The agent endpoints are slower (analyze-code −87 %, solve −35 %, tutor −17 %); reasons are in ENGINEERING_REPORT.

## Next
- All five PRs are open and ready for review. Nothing is merged and nothing was pushed to `main` (still `b111fb0`).
- Clean-clone check done (npm ci, build, 185 tests, inventory, eval 70/70, start, API/UI smoke test: all OK).
- After the owner merges all five (in order, each with "Create a merge commit"), the owner tags `v9.0.0` on PR #2's merge commit and `v10.0.0` on PR #5's.

## PR links
1. https://github.com/vaishnavi-212/Algometis/pull/1 (`v9/1-security-reliability`)
2. https://github.com/vaishnavi-212/Algometis/pull/2 (`v9/2-performance-algorithms`)
3. https://github.com/vaishnavi-212/Algometis/pull/3 (`v10/3-foundation-orchestration`)
4. https://github.com/vaishnavi-212/Algometis/pull/4 (`v10/4-agents-safety`)
5. https://github.com/vaishnavi-212/Algometis/pull/5 (`v10/5-ui-docs-release`)

## Final results (all from commands run in this session)
- Tests: 45 (baseline) → 185, all passing (`npm test`).
- Inventory: 0 items removed. Files 78 → 164, routes 9 → 12, nav links 5 → 7, API endpoints 9 → 22, npm scripts 6 → 12, CSS selectors 534 → 552, tests 45 → 185.
- Evals (mock): baseline 44/52 (84.6 %) → final 70/70; the 52 baseline cases now pass 52/52.
- Benchmarks v9 → v10 (req/s): health +19 %, catalog +5 %, `/` −8 %, app.js +26 %, app.js br +5 %, rescore −9 %, solve −35 %, tutor −17 %, analyze-code −87 % (`docs/bench/v10-final.json`; v8 → v9 numbers are in ENGINEERING_REPORT).
- Walkthrough 89/89, 0 CSP violations; axe totals unchanged from v9.

## Not done / risks
- No live (keyed) evals were run; only mock mode.
- AST-based C analysis and sandboxed execution: not done (recommendations only). Matrix chain multiplication: not done (optional).
- The nav bar changes at 701–1399 px (a "More" menu holds the new links), so screenshots there differ from branch 2.
- The agent endpoints are slower than in v9 because of the extra agent work (see above).

## Open questions
(none)
