# Progress log (v9 + v10)

- **Baseline commit (v8, `main`):** `b111fb04fd2fcb4229b32340b1bb5717b3223b04` (`b111fb0 docs: revamp README with architecture and project overview`)
- Pre-flight (2026-12-09): working tree clean, `main` == `origin/main`, remote `origin` present. `gh auth status` reports the token as invalid in this cloud session, but `gh api` works with push/admin permission, so PRs are opened through `gh api` (REST) instead of `gh pr create`.

## Current branch
`v9/1-security-reliability`

## Done
- Inventory check (`npm run check:inventory`) and baseline `docs/inventory-baseline.json`.

## Next
- Audit, baseline benchmarks, HTTP layer.

## PR links
(none yet)

## Open questions
(none)
