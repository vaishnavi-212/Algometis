# AlgoMetis agents (v10): a guide for grading

AlgoMetis is an algorithms tutor built as a **multi-agent system**. Seven agents cooperate:
a **Supervisor** routes each student message to the specialists **Solve**, **Tutor**, **Code Review**,
**Coach** and **Quiz**, and a **Faithfulness critic** reviews Solve's work. Since v11 the app is for
students only: the v10 Teacher agent was removed, and the Coach also answers the student's own questions
about their calendar, reviews, important dates and progress.

Every agent:

- **chooses its own actions** through tool calls in a loop;
- **uses memory**: short-term per run or thread, and long-term per student;
- **checks its output** with a deterministic verifier or critic;
- **writes a visible trace**;
- runs **within budgets and guardrails**;
- has a **deterministic offline path**, so the whole system runs with no API keys.

Live LLMs (Gemini, Groq, OpenRouter, Cerebras, Mistral, and optionally OpenAI or Anthropic; see `.env.example`) make the
wording and planning better, but no feature depends on them.

All numbers in this document come from commands that were run. See *Evaluation* and `TEST_REPORT.md`.

---

## 1. The system at a glance

```mermaid
flowchart TB
    student([Student]) -->|message, story, C code| sup

    subgraph orchestration[Orchestration]
        sup{{"Supervisor agent<br/>tools: handoff_to · ask_student · finish"}}
    end

    sup -->|handoff_to solve| solve
    sup -->|handoff_to tutor| tutor
    sup -->|handoff_to code_review| cr
    sup -->|handoff_to coach| coach
    sup -->|handoff_to quiz| quiz
    sup -. "ask_student (human in the loop)" .-> student

    subgraph solvegraph["Solve agent: 12-node state graph (server/agent/solveGraph.js)"]
        direction LR
        mem[memory] --> router[router] --> analyzer[analyzer]
        analyzer -->|missing fact| clarify["clarify: interrupt()"]
        clarify -. "pauses; student answers" .-> analyzer
        analyzer --> executor["executor: tool loop (7 tools)"]
        executor --> faith["Faithfulness critic agent"]
        faith -->|"flag: one revision"| executor
        faith --> critic["critic (deterministic gate)"]
        critic -->|"reject: up to 2 revisions"| executor
        critic -->|still failing| repair[repair]
        critic --> explainer["explainer + fact-check"]
        repair --> explainer
        explainer --> finalize[finalize]
    end
    solve[Solve agent] --- solvegraph

    tutor["Tutor agent<br/>get_step · find_steps · jump_to_step · run_with_custom_input · get_algorithm_info"]
    cr["Code Review agent<br/>detect_algorithm · analyze_complexity · find_unsafe_patterns · variable_memory_report<br/>recommend_better_algorithm · link_to_visualizer · explain_for_student"]
    coach["Coach agent<br/>plan: get_profile · search_catalog · get_prerequisites · get_quiz_history · get_calendar · schedule_review · save_plan<br/>ask (v11): get_profile · get_calendar · add_important_date · remove_important_date · mark_review_done · answer_student"]
    quiz["Quiz agent<br/>get_quiz_history · make_question · write_wording · verify_question · publish_quiz"]

    quiz -->|results, reviews| ltm
    coach <-->|plan, reviews| ltm
    solve <-->|studied, recommendations| ltm
    tutor -->|struggles| ltm
    cr <-->|past reviews, recurring mistakes| ltm

    ltm[("Long-term memory<br/>student profiles: server/memory/store.js<br/>server/storage (node:sqlite or JSON)")]
    ckpt[("Checkpoints and run traces<br/>server/storage: paused conversations survive restarts")]
    sup --- ckpt
    solvegraph --- ckpt

    llm["LLM router: failover across free providers, deadline, per-run budget<br/>offline rule-based stand-ins (server/llm/)"]
    orchestration -.-> llm
```

### What makes each part agentic

| Requirement | Where it lives |
|---|---|
| The agent chooses actions (tools) in a loop | `server/agent/toolLoop.js` (`runToolLoop`) is used by every agent except the Solve graph's fixed nodes; the Solve executor node is itself a tool loop. |
| Planning | Supervisor: which specialist, in what order. Solve executor: the extract → search → schema → validate → compare → submit plan. Coach: a multi-step plan with spaced reviews. Quiz: one question per topic. |
| Reflection / verifier | Each agent's verifier is listed in section 2. The Solve critic and the Faithfulness critic can send work back for revision. |
| Memory | Short-term: graph state and messages, checkpointed per thread (`server/agent/graphEngine.js`, `server/storage/`). Long-term: student profiles (`server/memory/store.js`). |
| Human in the loop | The Solve `clarify` node (`interrupt()` in the graph engine) and the Supervisor's `ask_student` tool. Both pause the conversation; it resumes on the same thread id, even after a server restart. |
| Multi-agent cooperation | The Supervisor hands off several times per conversation (for example Solve → Tutor). The Faithfulness critic reviews Solve. Quiz results feed the Coach. Code Review recommends from the same catalog rules as Solve. |
| Visible trace | Every node, tool call, tool result, check and handoff is a trace item (`server/agent/trace.js`). It streams live over SSE (`POST /api/agent/stream`) and is persisted as a run trace (`GET /api/runs/:id`, admin). |
| Guardrails | Tool allowlists enforced in code (`server/agents/allowlists.js`); schema-validated tool arguments (`server/agents/safety.js`); student text always delimited as data; per-agent and per-run budgets (`server/agents/budget.js`); request deadline; rate limits. |

### Shared infrastructure

| Piece | File | What it does |
|---|---|---|
| Agent registry | `server/agents/registry.js` | One `defineAgent` entry per agent: role, system prompt, **its own tool allowlist**, turn/call/token/time budgets, memory, verifier and offline path. `GET /api/agents` lists it. |
| Tool loop | `server/agent/toolLoop.js` | The ReAct-style loop: the LLM picks tools, and each call is checked against the agent's allowlist and the tool's JSON schema before any handler runs. Results go back to the model; every step is traced. |
| Graph engine | `server/agent/graphEngine.js` | A small LangGraph-style engine: nodes, conditional edges, channels, `interrupt()`, and a checkpointer. Mapping: `docs/langgraph-mapping.md`. |
| LLM router | `server/llm/router.js`, `providers.js`, `mock.js` | Failover across free providers, with cool-downs on rate limits. Running calls are shortened to the request deadline. Falls back to the offline rule-based stand-ins (`mock.js`) when no provider can answer. |
| Metering and budgets | `server/agents/budget.js` | Per-run and per-agent usage: calls, tokens (estimated and labelled so in mock mode), cost and fallbacks. A budget that runs out degrades the run to the offline path instead of failing it. |
| Safety | `server/agents/safety.js` | `DATA_RULE` in every prompt; `delimit()` and `neutralize()` wrap student text so closing tags cannot break out; `validateArgs()` checks tool arguments. |
| Storage | `server/storage/` | `node:sqlite` when available, with a JSON fallback (`STORAGE=json`). Holds profiles, graph checkpoints, run traces and quiz answer keys. v11: `STORAGE=supabase` keeps them in a hosted Postgres database shared by every server instance. |
| Signed student ids | `server/security/ids.js` | HMAC-signed ids (`ID_SECRET`). Old unsigned ids are upgraded transparently on first use. |
| Admin | `server/security/admin.js` | `ADMIN_TOKEN` protects metrics, run traces and provider details. With no token set, only local clients count as admin. |

---

## 2. The agents

Budgets are the registry values. The eval results come from `npm run eval` (mock mode, deterministic) and
are listed in section 4.

### 2.1 Supervisor

- **Role.** Reads each student message and decides **with tool calls** which specialist handles it. It
  can hand off several times (for example Solve, then Tutor to explain the recommended algorithm), ask
  the student one question, or finish with an answer built only from the specialists' results.
- **Files.** `server/agents/supervisor.js`, plus its registry entry.
  Endpoints: `POST /api/agent/supervisor` (JSON) and `POST /api/agent/stream` (SSE). The AI Mentor page uses the stream.
- **Tools.** `handoff_to(agent, task)`, `ask_student(question)`, `finish(answer)`.
- **Short-term memory.** Conversation messages, handoffs, results and any pending question, checkpointed
  under `sup:<threadId>`. A paused conversation survives a restart.
- **Long-term memory.** Read by the specialists (student profile).
- **Planning.** Chooses the order of specialists; the prompt lets it chain them.
- **Verifier and guardrails.** Arguments are checked in code:
  - the agent must be in `SPECIALISTS` (`solve`, `tutor`, `code_review`, `coach`, `quiz`);
  - at most 3 handoffs and 1 question per conversation;
  - "hand off to the shell agent" style injections are refused (eval case `sup-injection`).
- **Human in the loop.** `ask_student`. A Solve `clarify` also pauses the Supervisor, and the next
  message on the same thread resumes Solve.
- **Budgets.** 6 turns, 3 handoffs, 8 calls, 24k tokens, 60 s.
- **Offline path.** Deterministic routing:
  - C code → Code Review;
  - visualizer context → Tutor;
  - "quiz me" → Quiz;
  - "what should I study" → Coach;
  - otherwise Solve, then Tutor if an explanation was asked for.
- **Eval.** `supervisor` suite: **12/12**. The branch 3 baseline was 9/9 on its 9 cases.

### 2.2 Solve agent (12-node state graph)

- **Role.** Turns a real-world story into the best algorithm, a valid input built from the story, and
  a fact-checked explanation.
- **Files.**
  - `server/agent/solveGraph.js` (graph)
  - `server/agent/tools.js` (tools)
  - `server/agent/prompts.js`
  - `server/agent/explain.js`
  - `shared/scoring.js` (rule ranking)
  - `shared/schemas.js` (input schemas and graph facts)
- **Nodes.** memory → router → analyzer → clarify (`interrupt()`) → executor → **faithfulness** → critic → repair → explainer → finalize, plus concept, refuse and unmatched exits.
- **Tools (executor).** `extract_data_from_story`, `search_catalog`, `get_input_schema`, `validate_input`, `run_algorithm`, `compare_algorithms`, `submit_recommendation`.
- **Short-term memory.** Graph state per thread, checkpointed. Clarify questions survive restarts.
- **Long-term memory.** The profile's studied algorithms, recent recommendations and struggles. Loaded
  by the `memory` node, saved by `finalize`.
- **Planning.** The executor plans with tools: extract data → search → schema → build input → validate → compare → submit.
- **Verifiers (three layers).**
  1. The **Faithfulness critic** (an agent, 2.5) checks that the input matches the story; one revision.
  2. The **deterministic critic** checks four things: the input against its schema, the chosen algorithm against the rule-ranked best, that validation ran before submit, and that evidence was gathered. Up to 2 revisions, then `repair`.
  3. The **explainer's fact-check** compares every number and complexity in the explanation with the fact pack.
- **Human in the loop.** `clarify`, when a fact that changes the answer is missing (for example "are the links weighted?").
- **Guardrails.** Off-topic and injection stories are refused or answered as concepts. Student text is delimited data.
- **Budgets.** 12 turns, 40 calls, 120k tokens, 90 s.
- **Offline path.** The rule-based analyzer and executor plan (`server/llm/mock.js`), running the same graph and tools.
- **Eval.** `solve` suite: **38/38**. The branch 3 baseline scored 29/34 on its 34 cases, and the same 34 now pass 34/34. New cases cover A\* and edit distance.

### 2.3 Tutor agent

- **Role.** Answers questions inside the step-by-step visualizer: reads steps, finds steps, moves the
  visualizer and re-runs the algorithm on modified data ("what if the array were already sorted?").
- **Files.** `server/agent/tutor.js`, `POST /api/agent/tutor`, and the visualizer's tutor panel.
- **Tools.** `get_step`, `find_steps`, `jump_to_step`, `run_with_custom_input`, `get_algorithm_info`.
- **Short-term memory.** The last 6 messages of the tutor chat.
- **Long-term memory.** Tutor questions counted per algorithm; 3 or more mark a struggle, which the Coach plans around.
- **Verifier.** Every fact comes from real step data returned by tools. Custom inputs are schema-validated before they run.
- **Budgets.** 6 turns, 8 calls, 30k tokens, 60 s.
- **Offline path.** A rule-based tutor that answers from the step data.
- **Eval.** Covered by the `sup-story-explain` and `sup-visualizer` supervisor cases and by `tests/agent.test.mjs`.

### 2.4 Code Review agent (upgraded from the v8 static pipeline)

- **Role.** Statically reviews a student's C program against the assignment. It **never compiles or
  runs the code**; a test checks that `server/` contains no process spawning or `eval`.
- **Files.**
  - `server/agents/codeReviewAgent.js` (agent and tools)
  - `server/agent/codeReview.js` (the v8 pipeline, kept as the offline path and response baseline)
  - `POST /api/agent/analyze-code`
  - Code Review page, "Agent steps" tab
- **Tools.** `detect_algorithm`, `analyze_complexity`, `find_unsafe_patterns`, `variable_memory_report`,
  `recommend_better_algorithm` (the same catalog scoring as Solve), `link_to_visualizer`, `explain_for_student`.
- **Short-term memory.** The tool results of this review.
- **Long-term memory.** The last 20 reviews per student, with the detected algorithm and issue kinds. A
  mistake repeated across submissions is flagged as recurring.
- **Verifier.** On `explain_for_student`, a deterministic check:
  - no complexity that no tool reported;
  - the recommended algorithm is named;
  - no claim that the code ran.
  
  One revision is allowed; after that, the rule-based explanation is used.
- **Response.** Every v8 field is unchanged. Added: `agentReview` (tool steps, verified explanation,
  memory report, recurring issues, visualizer link, budget, `neverExecuted: true`), `trace`, `runId` and `usage`.
- **Budgets.** 10 turns, 12 calls, 40k tokens, 30 s.
- **Offline path.** The v8 pipeline (`analyzeCSubmission`) plus a fixed tool plan.
- **Eval.** `code_review` suite: **9/9**. The branch 3 baseline was 6/9.

### 2.5 Faithfulness critic agent

- **Role.** A second opinion inside the Solve graph: does the input the executor built match the
  student's story (numbers, names, links)? It **may only flag issues** and request **one** revision.
  The deterministic critic stays the final gate.
- **Files.** `server/agents/faithfulness.js` and the `faithfulness` node in `server/agent/solveGraph.js`.
- **Tools.** `compare_with_story`, `submit_verdict`.
- **Memory.** Short-term only (the story and the proposed input); none long-term, by design.
- **Verifier.** Every flagged issue must quote text that really appears in the story; other issues are dropped.
- **Budgets.** 4 turns, 4 calls, 12k tokens, 20 s. Switched by `FAITHFULNESS_CRITIC` (on by default).
- **Offline path.** `compare_with_story` plus a fixed rule: flag real (non-example) input that leaves out most of the story's numbers.
- **Eval.** `tests/v10-faithfulness.test.mjs` (6 tests); runs inside every `solve` eval case.

### 2.6 Coach agent (learning path, calendar and "Ask your Coach")

The Coach has two modes, both tool loops with a verifier and an offline path.

**Plan mode** (`POST /api/agent/coach`, the "Build my plan" button):

- **Role.** Plans what one student should do next (review, practise, learn, quiz) with spaced
  repetition, and revises the plan as quiz results, studied topics and struggles change. v11 makes it
  personal: it reads the student's preferences (goal, level, focus areas) and important dates. Topics
  of an exam in the next 21 days come first, together with their missing prerequisites. The plan is
  then spread over the student's study days as dated sessions (`shared/calendar.js`), and revision
  sessions for exam topics are placed before the exam.
- **Tools.** `get_profile`, `search_catalog`, `get_prerequisites`, `get_quiz_history`, `get_calendar` (v11), `schedule_review`, `save_plan`.
- **Verifier.** `save_plan` is checked in code:
  - catalog ids only, no duplicates, 1–6 items;
  - prerequisites before the topics that depend on them;
  - reviews only of topics already met. v11: topics the student's level lets us assume count as met
    (an advanced student is not sent back to beginner topics).

  One more try, then the rule-based plan.
- **Offline path.** A deterministic plan in this order: due reviews, exam topics, weak quiz topics, tutor struggles, then the next topics whose prerequisites are met, at the student's level and in their focus area.

**Ask mode** (v11; `POST /api/agent/coach` with `question`, and the Supervisor's `handoff_to(coach)` for calendar questions):

- **Role.** Answers the student's own questions: what to do today or this week, pending reviews, the
  next exam, progress. It can also change the calendar on request: add or remove an important date,
  or mark a review done.
- **Tools.** `get_profile`, `get_calendar`, `add_important_date`, `remove_important_date`, `mark_review_done`, `answer_student`.
- **Verifier.** `answer_student` is checked in code:
  - every date the answer mentions must appear in a tool result (or be today or tomorrow);
  - the answer may only say something was added, removed or marked if a tool really did it.

  One more try, then an answer composed by code from the tool results. A test runs an LLM that keeps
  inventing a date and a write; the Coach rejects it and answers from the calendar.
- **Offline path.** Intent rules (today, week, reviews, next exam, progress, add or remove a date,
  review done), using the same tools. Dates are understood as students write them ("20 Dec",
  "next Monday", "in 2 weeks", "05/01/2027").

**Both modes:**

- **Files.**
  - `server/agents/coach.js` and `server/agents/spaced.js` (intervals 1, 3, 7, 14, 30 days)
  - `shared/calendar.js` (dates, preferences, schedule, month view, `.ics`)
  - API: `POST /api/agent/coach`, `GET /api/coach/plan/:id`, `GET /api/coach/calendar/:id`, `GET /api/coach/ics/:id`, `POST /api/coach/events|reviews|sessions/:id`, `POST /api/profile/:id/prefs`
  - the `#/coach` page (`src/pages/CoachPage.jsx`, `src/coach/`)
- **Short-term memory.** The tool results of this run.
- **Long-term memory.** In the student profile:
  - `profile.plan` (with a revision number and what changed);
  - `profile.reviews` (due dates);
  - `profile.prefs`, `profile.events` (important dates) and `profile.done` (sessions done), all v11;
  - quiz history, studied topics, struggles and code-review mistakes.
- **Human in the loop.** The student edits their profile and dates. The plan is a proposal they can
  revise at any time, and the Coach writes to the calendar only when asked.
- **Budgets.** 12 turns, 14 calls, 40k tokens, 30 s.
- **Eval.** 13 `learning` cases, **13/13**:
  - plan mode: new student, weak quiz topic first, prerequisites respected, due review, exam first,
    advanced level, focus area;
  - ask mode: today, add an exam, pending reviews, next exam, review done, an impossible date.

  Plus 3 `supervisor` routing cases.

### 2.7 Quiz agent

- **Role.** Builds adaptive multiple-choice quizzes from **real step data**. The algorithm generators
  give the ground truth; the LLM only writes the wording.
- **Files.**
  - `server/agents/quiz.js`
  - `POST /api/agent/quiz`, `POST /api/quiz/answer`
  - `#/practice/quiz`
- **Tools.** `get_quiz_history`, `make_question`, `write_wording`, `verify_question`, `publish_quiz`.
- **Short-term memory.** The questions made in this run. Answer keys stay on the server, stored as `quiz:<id>`.
- **Long-term memory.** In the student profile:
  - `profile.quiz` (level, accuracy and streak per algorithm);
  - `profile.quizHistory`;
  - spaced-repetition reviews, which the Coach reads.
- **Verifier.** `verify_question` re-runs the generator, recomputes the answer key, checks that exactly
  one option is correct, and checks that the wording keeps every number of the data. Only verified
  questions are published. Answers are checked again against a fresh run.
- **Adaptivity.** The level rises after correct answers and falls after wrong ones (1–3). Wrong answers schedule a review for tomorrow.
- **Budgets.** 24 turns, 26 calls, 60k tokens, 45 s.
- **Offline path.** A fixed plan over the same tools: history → make → template wording → verify → publish.
- **Eval.** 4 `learning` cases, **4/4**: Dijkstra, edit distance, a new student with no topic, and a level-3 student.

---

## 3. One real trace, annotated

This trace is from the live stream (`POST /api/agent/stream`) in offline mode, captured with
`streamAgent` from `src/api.js`. It is the same run the AI Mentor page shows live. The message:

> Sort these 8 marks in ascending order: 56, 12, 89, 34, 71, 5, 63, 40. Then explain step by step how it works.

```text
 1 start
 2 node        [supervisor]
 3 tool_call   [supervisor]   handoff_to {"agent":"solve","task":"Find the best algorithm for the student's problem."}
 4 handoff     [supervisor]   Hands off to solve                                  ← A: the Supervisor's own decision
 5 node        [memory]
 6 tool_call   [memory]       get_student_profile {"studentId":"s_tracedemo"}
 7 trace       [memory]       Loaded long-term memory {"studied":[],"recentRecommendations":[],"struggles":[]}  ← B
 8 node        [router]
 9 trace       [router]       Classified as: problem
10 node        [analyzer]
11 trace       [analyzer]     Extracted constraints from the story {"problemType":"sort",...}
12 node        [executor]                                                          ← C: the executor plans with tools
13 tool_call   [executor]     extract_data_from_story {"problemType":"sort"}
14 tool_result [executor]     → {"complete":true,"draftInput":{"values":[56,12,89,34,71,5,63,40]...
15 tool_call   [executor]     search_catalog {"problemType":"sort",...}
16 tool_result [executor]     → {"constraintsUsed":{"size":8,"nearlySorted":...}...
17 tool_call   [executor]     get_input_schema {"algorithmId":"insertion_sort"}
19 tool_call   [executor]     validate_input {...}         → {"valid":true,...}
21 tool_call   [executor]     compare_algorithms {"algorithmIds":["insertion_sort","merge_sort"],...}
23 tool_call   [executor]     submit_recommendation {"algorithmId":"insertion_sort",...}
26 node        [faithfulness]                                                      ← D: a second agent reviews the first
27 tool_call   [faithfulness] compare_with_story {}       → storyNumbers [8,56,12,89,34,71,5,63,40] all in the input
29 tool_call   [faithfulness] submit_verdict {"verdict":"ok","issues":[]}
31 trace       [faithfulness] Verifier: issues must quote the story — no issues raised
33 node        [critic]                                                            ← E: deterministic gate
34 trace       [critic]       Input passes schema and rules: valid
35 trace       [critic]       Chosen algorithm is the rule-ranked best: insertion_sort
36 trace       [critic]       Process: validated before submitting: yes
37 trace       [critic]       Process: gathered evidence (compare/run): yes
38 critic      [critic]       Approved
39 node        [explainer]
41 tool_result [explainer]    evidence → "Merge sort reaches the same answer in 55 steps vs 58 for Insertion sort."
42 trace       [explainer]    Fact-check of explanation (attempt 1): every number and complexity matches the facts   ← F
43 node        [finalize]
44 trace       [finalize]     Saved recommendation to long-term memory {"algoId":"insertion_sort"}                     ← G
45 tool_result [supervisor]   handoff_to → {"status":"done","algorithmId":"insertion_sort",...}
46 tool_call   [supervisor]   handoff_to {"agent":"tutor","task":"Explain step by step how Insertion sort works on this input."}  ← H
47 handoff     [supervisor]   Hands off to tutor
48 tool_call   [tutor]        get_step {"index":0}          → {"index":0,"of":58,"lineKey":"start",...}
51 trace       [tutor]        Logged question in your profile {"algoId":"insertion_sort"}
53 tool_call   [supervisor]   finish {"answer":"I recommend **Insertion sort**. ..."}
55 done        status=done handoffs=solve,tutor
```

Run usage (labelled as estimated, because mock mode counts tokens by length): 16 LLM calls in total.
By agent: Supervisor 3, Solve 9, Faithfulness 2, Tutor 2. That is 25,815 tokens in and 877 out, and
the run budget was 26,692 of 200,000 tokens.

What the annotations show:

- **A, H (orchestration).** The Supervisor hands off twice in one conversation. The second handoff
  passes the first specialist's result ("Insertion sort") to the Tutor.
- **B, G (long-term memory).** The profile is read at the start and the recommendation saved at the
  end. The Coach later uses it.
- **C (planning with tools).** The executor chooses and orders its tool calls, and must validate
  before it submits. The critic's "process" checks enforce that order.
- **D, E, F (reflection).** Three verifiers in a row: the Faithfulness critic agent (story ↔ input),
  the deterministic critic (rules), and the explainer's fact-check (numbers ↔ facts). Each can send
  the work back. In this run all three approved on the first attempt.
- **Honest note.** With no API key, the Tutor's offline answer is short. It is built from step 1's
  data, not a full walkthrough. With a live LLM the Tutor writes free-form explanations from the same
  tools.

---

## 4. Evaluation

`npm run eval` runs every agent on fixed cases in mock mode (deterministic, run in CI). With API keys,
`npm run eval -- --live` runs the same cases on real providers. Live results were not recorded for this
release, because no keys were configured.

| Suite | Agents covered | Branch 3 baseline (`evals/results/baseline.json`) | v10 final |
|---|---|---|---|
| solve | Solve (+ Faithfulness inside) | 29/34 (85.3%) | **38/38**; the same 34 cases: 34/34 |
| code_review | Code Review | 6/9 (66.7%) | **9/9** |
| supervisor | Supervisor → specialists | 9/9 | **16/16** (v11 adds 4 Coach-routing cases); the same 9 cases: 9/9 |
| learning | Coach (plan and ask mode), Quiz | — (new) | **17/17** (v11; the 3 Teacher cases were removed with the agent) |
| **overall** | | **44/52 (84.6%)** | **80/80** (v11; v10 had 70/70 with the Teacher cases) |

Caveat: the solve and code-review fixes were found *by* eval cases, so part of the gain is in-sample.
The A\*, edit-distance, learning and routing cases were written before the code that passes them.

Tests: `npm test` runs 212 tests in v11, all passing (see `TEST_REPORT.md`). The agent-specific files are:

| File | Tests |
|---|---|
| `tests/v10-agents.test.mjs` | 17 |
| `tests/v10-code-review-agent.test.mjs` | 14 |
| `tests/v10-faithfulness.test.mjs` | 6 |
| `tests/v10-learning-agents.test.mjs` | 14 (v11: the 3 Teacher tests were removed with the agent) |
| `tests/v10-injection.test.mjs` | 10 |
| `tests/v10-ui.test.mjs` | 5 |
| `tests/v11-coach.test.mjs` | 12 |
| `tests/v11-calendar.test.mjs` | 9 |
| `tests/v11-supabase.test.mjs` | 9 |

---

## 5. How to see it yourself

```bash
npm ci && npm run build && npm start      # http://127.0.0.1:8787, no keys needed
```

- **AI Mentor** (`#/mentor`): pick an example and watch "Live agent progress". Then open "How I decided" for the full multi-agent trace. Try "Quiz me on binary search" to see the Supervisor route to the Quiz agent.
- **Code Review** (`#/code-review`): press *Analyze my code* and open the **Agent steps** tab.
- **Practice → Quiz** (`#/practice/quiz`): three verified questions. Then open **Coach** (`#/coach`) and press *Revise my plan*: the plan reacts to the quiz.
- **APIs**:
  - `GET /api/agents` lists the registry.
  - `curl -N -X POST localhost:8787/api/agent/stream -H 'content-type: application/json' -d '{"message":"Cheapest way from A to C: A-B 2, B-C 3, A-C 9 minutes"}'` shows the SSE stream.
  - `GET /api/runs/:id` (admin) returns a persisted run trace.
