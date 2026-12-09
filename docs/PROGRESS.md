# Progress log (v9 + v10)

- **Baseline commit (v8, `main`):** `b111fb04fd2fcb4229b32340b1bb5717b3223b04` (`b111fb0 docs: revamp README with architecture and project overview`)
- Pre-flight (2026-12-09): working tree clean, `main` == `origin/main`, remote `origin` present. `gh auth status` reports the token as invalid in this cloud session, but `gh api` works with push/admin permission, so PRs are opened through `gh api` (REST) instead of `gh pr create`.

## Current branch
`v10/4-agents-safety` (branch 4 of 5). Earlier: `v9/1-security-reliability`, `v9/2-performance-algorithms`, `v10/3-foundation-orchestration`.

## Done
- Branch 1 complete: inventory check, audit (`docs/v9-audit.md`), baseline bench, HTTP layer, store, security, validation, rate limits, deadline, threads, observability, .env parsing, 26 new tests (71 total).

- Branch 2 complete: counting mode, MinHeap teaching code (4,000+ generator runs, 0 differences), static delivery (br/gzip, ETag, 304, in-memory assets), h1 + font loading, screenshots/CSP/a11y/e2e scripts, benchmarks, ENGINEERING_REPORT, TEST_REPORT, CHANGELOG 9.0.0.
- Branch 3 complete: CI (Ubuntu Node 20/22 + Windows), eval harness (52 cases, baseline 44/52 = 84.6%), durable storage (`node:sqlite` + JSON fallback, profile import), agent registry, Supervisor (handoff_to / ask_student / finish), SSE `/api/agent/stream`, `docs/langgraph-mapping.md`.
- Branch 4 (in progress, all committed):
  - Prompt-injection defence (delimited student text, schema-validated tool arguments, allowlists in code).
  - Signed student ids (HMAC), `ADMIN_TOKEN`, run traces API, token and cost accounting per run/agent/provider.
  - A* search and edit distance (generators, JS/Python code, registry, scoring, brute-force tests).
  - Code Review agent (7 tools, verifier, memory of past mistakes); bugs found by the evals fixed.
  - Faithfulness critic agent in the Solve graph (one revision; quotes verified).
  - Coach, Quiz and Teacher agents; Supervisor hands off to Coach and Quiz.
  - Evals: 70/70 in mock mode (baseline cases: 44/52 → 52/52); `evals/results/v10-branch4.json`.
  - Benchmarks vs branch 3: `docs/bench/v10-branch4.json`.

## Next
- Push branch 4 and open PR #4.
- Branch 5: UI additions (live progress, Coach page, quiz mode, Code Review tool steps, Teacher page, first-visit tour), screenshot comparison vs branch 2, accessibility, extended e2e, `docs/AGENTS.md`, release 10.0.0 docs, clean-clone check, PR #5.

## PR links
1. https://github.com/vaishnavi-212/Algometis/pull/1 (`v9/1-security-reliability`)
2. https://github.com/vaishnavi-212/Algometis/pull/2 (`v9/2-performance-algorithms`)
3. https://github.com/vaishnavi-212/Algometis/pull/3 (`v10/3-foundation-orchestration`)

## Open questions
(none)
