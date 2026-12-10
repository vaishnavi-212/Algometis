# Changelog

## 11.0.0: a personal study space

AlgoMetis is now for students only. The Teacher agent is removed; everything else from v8 to v10 is
kept (`npm run check:inventory`: 0 items removed). Every page except the Coach page looks exactly as in
v10: 66/66 screenshots are identical below the navigation bar, and the only change above it is the
Teacher link that is gone.

### Removed
- **Teacher agent**, its page (`#/teacher`), its API (`POST /api/agent/teacher`, `GET /api/teacher/overview`), its navigation link, tests and eval cases. Files deleted: `server/agents/teacher.js`, `src/pages/TeacherPage.jsx`.
- The admin-token helpers in the browser, which only the Teacher page used. `ADMIN_TOKEN` still protects metrics, run traces and provider details on the server.

### The Coach page, now the student's study space
- **Personal profile.** Name, goal, level, focus areas, study days, hours a week, session length and code language. Shows progress by category, quiz accuracy and a study streak. `POST /api/profile/:id/prefs`; `GET /api/profile/:id` also returns `prefs` and `progress`.
- **Important dates.** Exams, assignments, interviews, contests, study days and other dates, each with optional topics (a category or single algorithms) and a note. Add, edit and remove them from the calendar, or by asking the Coach. `POST /api/coach/events/:id`.
- **Calendar.** A month view (Monday first) with important dates, dated study sessions and spaced reviews:
  - tick a session off (`POST /api/coach/sessions/:id`; it also records the topic as studied);
  - mark a review done, or move it to tomorrow (`POST /api/coach/reviews/:id`);
  - `GET /api/coach/calendar/:id` serves the view; `GET /api/coach/ics/:id` exports everything as an `.ics` file for Google Calendar, Apple Calendar or Outlook.
- **Today strip.** Today's sessions (tick them off here too), pending reviews, the streak and the next important date.
- **Ask your Coach.** A chat on the Coach page through the Supervisor. Calendar questions go to the Coach; algorithm questions and problems go to Solve, Tutor or Quiz.
- Your preferred code language becomes the default in the visualizer and the Predict game.

### Agents
- **Coach, plan mode.** Uses the student's preferences and important dates:
  - topics of an exam in the next 21 days come first, with their missing prerequisites;
  - an advanced student is not sent back to beginner topics;
  - focus areas break ties;
  - new tool `get_calendar`; the result includes `schedule` (dated sessions).
- **Coach, ask mode (new).**
  - Tools: `get_profile`, `get_calendar`, `add_important_date`, `remove_important_date`, `mark_review_done`, `answer_student`.
  - Verifier: every date in the answer must come from a tool result, and nothing may be claimed as added, removed or marked unless a tool did it.
  - Offline: intent rules over the same tools. Dates are understood as students write them ("20 Dec", "next Monday", "in 2 weeks", "05/01/2027").
- **Supervisor.** Routes calendar, review, date and progress questions to the Coach. On the Coach page, non-algorithm questions go to the Coach too; a real problem still goes to Solve.

### Storage
- **`STORAGE=supabase`: a free hosted Postgres database** (Supabase), reached over its REST API with Node's `fetch`, so no new dependency.
  - Profiles are loaded one student at a time and re-read after `PROFILE_CACHE_MS` (default 2 s), so several server instances share the same students.
  - Paused conversations, quiz answer keys and run traces are shared too.
  - Unsaved local changes win over a re-read.
  - When the database is down, requests get a clear 503 and nothing is overwritten.
- Setup files: `docs/supabase-schema.sql` (tables, row level security on with no policies) and `npm run db:migrate` (copies local profiles into Supabase).
- Supports Supabase's new secret keys (`SUPABASE_SECRET_KEY=sb_secret_…`, sent on the `apikey` header only) and the legacy `service_role` key (`SUPABASE_SERVICE_KEY`).

### Tests and evals
- Tests: 185 → 212.
  - New: `v11-calendar` (9), `v11-coach` (12), `v11-supabase` (9, against a local PostgREST stand-in).
  - Removed: 3 Teacher tests.
- Evals: 80/80. New: 9 Coach cases in `learning`, 4 Coach-routing cases in `supervisor`; the 3 Teacher cases were removed.
- Browser walkthrough: 90/90 steps, including the v11 Coach flow, with 0 CSP violations, 0 page errors and 0 console errors.

## 10.0.0: agentic expansion

Every v8 and v9 page, route, endpoint, CSS rule, npm script and test is still there
(`npm run check:inventory`: 0 items removed). Details: [`docs/AGENTS.md`](docs/AGENTS.md).

### Multi-agent system
- **Agent registry** (`server/agents/registry.js`). Each agent declares its role, prompt, its own tool allowlist, budgets, memory, verifier and offline path. `GET /api/agents` lists them.
- **Supervisor agent.** Decides with tool calls (`handoff_to`, `ask_student`, `finish`) which specialist handles a message. It can hand off several times per conversation.
- **Code Review agent.** The v8 static pipeline became 7 tools that an agent chooses and orders. It adds a verified explanation, memory of recurring mistakes and a visualizer link. All v8 response fields are kept, and the C code is never compiled or run.
- **Faithfulness critic agent.** Inside the Solve graph, it checks that the input matches the story. It may request one revision; the deterministic critic stays the final gate.
- **Coach agent.** A learning plan with spaced repetition (1, 3, 7, 14, 30 days), revised as results change.
- **Quiz agent.** Questions come from real generator runs; a verifier recomputes every answer key. Difficulty adapts, and results feed the Coach.
- **Teacher agent.** Class-level questions over aggregate, anonymous data (groups under 3 are suppressed). Admin only.
- **Live progress.** `POST /api/agent/stream` streams Server-Sent Events: node, tool call, tool result, critic verdict, handoff, done.

### Algorithms
- **A\*** (with a consistent-heuristic check) and **edit distance**. Each has a generator, JavaScript and Python code with line markers, scoring rows and brute-force tests. 22 algorithms in total.

### Safety and accounting
- Student text (stories, C code, goals, teacher questions) is always delimited data. Tool allowlists are enforced in code, and tool arguments are schema-validated. An injection test suite covers this.
- Token and cost accounting per run, agent and provider (labelled *estimated* in mock mode). Per-run budgets degrade to the offline path instead of failing.
- Persisted run traces: `GET /api/runs`, `GET /api/runs/:id` (admin).
- HMAC-signed student ids (`ID_SECRET`); old ids are upgraded transparently.
- `ADMIN_TOKEN` protects metrics, run traces, provider details and the teacher data API.

### Storage, evals and CI
- `server/storage/` uses `node:sqlite` when available, with the JSON store as a fallback (`STORAGE=json`). It holds profiles, graph checkpoints and run traces, so paused clarify conversations survive restarts. `data/profiles.json` is imported once and kept as a backup.
- `npm run eval`: 70 cases across solve, code review, supervisor and learning, deterministic in mock mode. The baseline is committed at `evals/results/baseline.json`.
- GitHub Actions CI: build, test, inventory and eval on Node 20 and 22 (Ubuntu) and Node 22 (Windows).

### UI (additions only)
- AI Mentor shows **live agent progress** in the existing trace view, with the Supervisor and every specialist in one trace.
- New pages: **Coach** (`#/coach`), **Quiz mode** in Practice (`#/practice/quiz`) and **Teacher** (`#/teacher`, admin).
- Code Review has an **Agent steps** tab.
- A dismissible **first-visit tour**.
- Nav links are appended. Between 701 and 1399 px the new links sit in a "More" menu, and the nav no longer overflows or wraps (v9 overflowed by up to 117 px at some widths).

### Fixes
- Windows: a test walked `server/` through `URL.pathname` (`/D:/...`); it now uses `fileURLToPath`.
- Code Review: the memory report no longer lists function names (`int main(`) as variables.
- Code Review: search questions mentioning "sorted"/"unsorted" were classified as Sorting; bubble sort with a temp named `t` was not detected; binary search was reported as O(n).
- Offline analyzer: several story phrasings that were refused or misread (see `ENGINEERING_REPORT.md`).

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
