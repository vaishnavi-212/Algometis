# Progress log (v9 + v10)

- **Baseline commit (v8, `main`):** `b111fb04fd2fcb4229b32340b1bb5717b3223b04` (`b111fb0 docs: revamp README with architecture and project overview`)
- Pre-flight (2026-12-09): working tree clean, `main` == `origin/main`, remote `origin` present. `gh auth status` reports the token as invalid in this cloud session, but `gh api` works with push/admin permission, so PRs are opened through `gh api` (REST) instead of `gh pr create`.

## Current branch
`v9/1-security-reliability`

## Done
- Branch 1 complete: inventory check, audit (`docs/v9-audit.md`), baseline bench, HTTP layer, store, security, validation, rate limits, deadline, threads, observability, .env parsing, 26 new tests (71 total).

## Next
- Branch 2: counting mode, MinHeap, static delivery, h1/fonts, e2e/screenshots, benchmarks, docs.

## PR links
(none yet)

## Open questions
(none)
