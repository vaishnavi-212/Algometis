# AlgoMetis: working rules (short form)

Resume from this file and `docs/PROGRESS.md` after any restart.

## 0. Improve, never remove
- Never delete, rename or replace an existing file, page route (`#/…`), nav link, API endpoint, CSS rule, npm script, test, doc or screenshot. Edit in place.
- Refactors must preserve behaviour and response shapes (adding fields is fine).
- Existing pages keep their look (only the listed v9 exceptions: one h1, font loading).
- Docs are extended, not rewritten.
- `npm run check:inventory` must pass before every commit and in CI. If something truly must go: stop and ask.

## 1. Git
- Never commit/push/merge/rebase/reset `main`. Never merge a PR.
- Exactly five stacked branches: `v9/1-security-reliability` → `v9/2-performance-algorithms` → `v10/3-foundation-orchestration` → `v10/4-agents-safety` → `v10/5-ui-docs-release`.
- Small Conventional Commits; each leaves `npm test`, `npm run build`, `npm run check:inventory` passing.
- Never commit `.env`, keys, `data/`, `dist/`, `node_modules/`, logs, `.DS_Store`. No AI co-author trailers.
- Push with `git push -u origin <branch>`; no force-push. Fix earlier-branch bugs on the current branch.
- PRs target `main`, ready for review, with merge order, "Create a merge commit", modified files + reasons, inventory output, real test output, real measurements.

## 2. Engineering
- No new runtime dependency without asking (except D1 if changed). Prefer stdlib.
- Offline first: every agent has a deterministic offline path; no keys needed.
- Never claim anything untested; every number comes from a command that was run.
- Tests use `node:test`. Every bug fix gets a test that failed before the fix.
- Course requirement: every new feature is an agent, or a tool an agent chooses in its own loop.
