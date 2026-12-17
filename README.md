
<div align="center">

#  AlgoMetis

### Think Algorithms. See Them Work. Understand Why.

**An Agentic AI-Powered Platform for Intelligent Algorithm Learning**

Transform real-world problems into algorithmic solutions through AI reasoning, explainable recommendations and interactive visualizations.

<br/>

[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)]()
[![Node.js](https://img.shields.io/badge/Node.js-Backend-339933?logo=nodedotjs&logoColor=white)]()
[![AI](https://img.shields.io/badge/AI-Agentic%20Architecture-8B5CF6)]()
[![Algorithms](https://img.shields.io/badge/Algorithms-22-00A98F)]()

<br/>

[Overview](#overview) · [Features](#features) · [Agents](#agentic-ai-in-algometis) · [Setup](#getting-started) · [Deploy](#deployment-vercel--render--supabase)

<br/>

<img src="docs/screenshots/home.png" width="90%" alt="AlgoMetis Dashboard"/>

</div>

---

## Overview

AlgoMetis bridges the gap between understanding algorithms and applying them to real-world problems.

Instead of manually searching for solutions, students can describe problems in natural language, receive intelligent algorithm recommendations, inspect the reasoning behind them and visualize their execution using custom inputs.

**One platform. From problem understanding to algorithm execution.**

## Features

| | Feature | Description |
|:---:|---|---|
| 🤖 | **AI Problem Solver** | Converts natural-language problems into algorithmic solutions. |
| 📊 | **Dynamic Visualizer** | Executes algorithms step by step with synchronized code and variable tracking. |
| 🧑‍🏫 | **AI Mentor** | Provides contextual explanations and interactive learning assistance. |
| ⚖️ | **Algorithm Comparison** | Compares algorithm behavior, operations and complexity. |
| 🔍 | **Explainable Recommendations** | Uses deterministic scoring, execution evidence and verification. |
| 💻 | **C Code Review** | Analyses C programs using static analysis and complexity heuristics. |
| 🎮 | **Practice Arena** | Interactive challenges to strengthen algorithmic thinking. |
| 🧠 | **Student Memory** | Maintains learning context for personalized interactions. |
| 🧭 | **Coach agent** | Plans your next topics with spaced reviews around your exams and study days, and answers your questions about your schedule. |
| 📅 | **Study calendar** | Month view of your important dates, study sessions and reviews; mark them done; export to Google/Apple Calendar (.ics). |
| 👤 | **Personal profile** | Your goal, level, focus areas, study days and hours, with progress by category and a study streak. |
| 📝 | **Quiz agent** | Quizzes built from real algorithm runs; every answer key is verified before you see it. |
| ☁️ | **Free hosted database** | Supabase (Postgres) storage, used when the app is deployed. |
| 🌐 | **Multi-language Code Review** | C, C++, Java, Python, JavaScript/TypeScript, Go, Rust and C#, plus a lower-confidence review for any other language. Expand each Rubric row to see how it is checked, which methods ran, their confidence and the evidence. |
| 🧪 | **Optional sandbox runs** | With a self-hosted Judge0 or Piston configured, submissions are run on generated small, medium, large and adversarial inputs and compared with the reference algorithms. Without one, execution criteria honestly say "not run". |
| 🧬 | **Similarity notes** | Structural fingerprints compared only with submissions in the same deployment, shown as neutral notes; raw code is not stored. |
| 🛠️ | **Algorithm Builder** | When a problem needs an algorithm outside the 22 (KMP, Union-Find, Trie, N-Queens, max flow, ...), an agent writes it, verifies it in an isolated process and adds it to a separate "AI-generated" catalog after admin review. |
| 💬 | **Personal mentor with RAG** | Mentor and Ask-your-Coach replies use your name, level, preferred language, struggles and exams, retrieved with a built-in BM25 retriever (optional embeddings), and show which items they were based on. |

## Preview

<div align="center">

<table>
<tr>
<td align="center">
<img src="docs/screenshots/visualizer.png" width="100%"/>
<br/><b>Algorithm Visualizer</b>
</td>
<td align="center">
<img src="docs/screenshots/ai-mentor.png" width="100%"/>
<br/><b>AI Mentor</b>
</td>
</tr>
<tr>
<td align="center">
<img src="docs/screenshots/graph.png" width="100%"/>
<br/><b>Graph Algorithms</b>
</td>
<td align="center">
<img src="docs/screenshots/explore.png" width="100%"/>
<br/><b>Explore Algorithms</b>
</td>
</tr>
</table>

</div>

## Architecture

AlgoMetis combines two complementary approaches:

- **Deterministic computation:** Handles algorithm execution, validation, scoring and visualization.
- **LLM-powered reasoning:** Handles natural-language understanding, recommendations, tool selection and explanations.

```mermaid
flowchart TD
    A["Student Input"] --> B["React Frontend"]
    B --> C["Node.js Backend"]

    C --> D["Agent Orchestration"]
    D --> E["LLM Router"]
    E --> F["Gemini / Groq / OpenRouter / Others"]

    D --> G["Tool Registry"]
    G --> H["Algorithm Engine"]
    G --> I["Validation & Scoring"]
    G --> J["Execution Evidence"]

    H --> K["Execution Steps"]
    K --> L["Dynamic Visualizer"]
    I --> M["Verified Recommendations"]
    J --> M
    F --> N["AI Explanations"]

    D --> RAG["Retriever (BM25, optional embeddings)"]
    D --> BLD["Algorithm Builder"]
    BLD --> SBX["Isolated process sandbox"]
    SBX -->|passes verification| PRIVATE["Pending, visible to requester"]
    PRIVATE -->|ADMIN_TOKEN approval| GEN["Shared AI-generated catalog"]
    GEN --> H
    D --> RV["Code Review + Rubric Grader"]
    RV -.->|optional| EXT["Self-hosted Judge0 / Piston"]
```

### Dynamic Visualization

The visualizer does not depend on AI-generated animations. Each algorithm executes through a deterministic step generator, producing structured execution states that React renders interactively.

```mermaid
flowchart LR
    A["User Input"] --> B["Validation"]
    B --> C["Algorithm Execution"]
    C --> D["Execution States"]
    D --> E["Playback Engine"]
    E --> F["React Visualization"]

    F --> G["Code Highlighting"]
    F --> H["Variable Tracking"]
    F --> I["Data Structure View"]
```

### Agentic AI Workflow

The AI agent dynamically selects backend tools, observes their results and continues reasoning until it produces a validated recommendation.

```mermaid
flowchart TD
    A["Natural Language Problem"] --> B["LLM Agent"]
    B --> C["Select Tools"]
    C --> D["Extract / Search / Validate"]
    D --> E["Algorithm Execution"]
    E --> F["Critic Verification"]
    F --> G{"Valid?"}
    G -->|No| B
    G -->|Yes| H["Explainable Recommendation"]
```

## Algorithm Library

**22 verified algorithms across five categories**, plus AI-generated ones (see below).

| Category | Algorithms |
|---|---|
| Searching | Linear Search, Binary Search |
| Sorting | Bubble, Insertion, Merge, Quick |
| Graphs | BFS, DFS, Dijkstra, A\*, Bellman-Ford, Floyd-Warshall, Prim's, Kruskal's, Topological Sort |
| Greedy | Fractional Knapsack, Activity Selection, Greedy Coin Change |
| Dynamic Programming | 0/1 Knapsack, LCS, Edit Distance, Coin Change |

### Planning for exams

**Coach** brings chat, the calendar and the study plan together on one page.
In **Ask your Coach**, try “I have exams on 4th Jan”. Coach uses the next occurrence of that
date, shows the year and asks what to revise. Reply in the same chat with “graphs and DP” to
add topics to the exam. **View in calendar** opens the selected date. Revision sessions use your
available study days in the next six weeks. Give one date at a time. The offline parser recognises
common English phrases and catalog topics.

The offline Coach uses a small, quantized subset of [Stanford GloVe](https://github.com/stanfordnlp/GloVe)
6B 50-dimensional English word vectors from [wink-embeddings-small-en-50d 0.0.3](https://www.npmjs.com/package/wink-embeddings-small-en-50d).
It compares words with examples for five read-only intents. Try “I’m frustrated with binary search”
or “How are my grades?” It runs on the server without a new dependency, API key or runtime download.
Vocabulary is limited. The classifier cannot edit a calendar or generate free-form answers.

### Reading a review

Open **Code Review**, submit the example and choose **Rubric**. Each row lists the intended checks.
The evidence below it shows what ran. Mixed categories can earn a static score while execution checks
remain unscored. Failed compilation, unavailable providers and skipped tests do not count as wrong answers.
The counterexample is the smallest failure among the generated inputs. Similarity uses normalised token
shingles. AST comparison, signature harnesses and live container stress tests are unavailable.

The external adapter expects complete stdin/stdout programs for sorting, searching, topological ordering,
coin change, edit distance, longest common subsequence and 0/1 knapsack. Judge0 can also run C and C++
warning builds, sanitizers and optimisation comparisons if the installation supports the requested flags.
Check the reported method before interpreting a score.

### AI-generated algorithms

AI Mentor accepts learning questions across subjects. Try “teach me SQL joins” or “I want to learn linear regression”.
For linear regression, step through the point totals and fitted line. The example accepts 2–32 integer
pairs with coordinates from −1000 to 1000. This lesson uses one predictor. Local lessons work offline.
For other topics a configured model can explain concepts and identify additional methods for the Builder.
A model explanation without a local reference is labeled in chat. The Builder checks the implementation,
not the accuracy of every sentence in the lesson.

In AI Mentor or Code Review, ask for KMP string search. When the UI receives a recognised missing
algorithm, it starts the rate-limited Builder automatically. Offline recipes cover KMP, Union-Find,
Trie, N-Queens, maximum flow, linear regression, logistic regression and Round Robin.
Try “teach me logistic regression” for a binary classifier with one feature, editable labeled points
and a probability curve that updates over 12 training passes. The gate checks the gradient updates
against finite differences of the loss. Ask Mentor for a visualizer, then reply “Round Robin”
or try “visualize Round Robin bursts [5, 2, 1] quantum 2”. The preview opens in chat. Open the
full player for code and editable input. All processes arrive at zero. Custom bursts stay separate
from the catalog sample. For unfamiliar names try “visualize <name>”. These builds need a model
and may fail verification. Detection uses phrases
and can miss unfamiliar names. Verification compares two implementations on sampled inputs and
checks growth using steps and elapsed time. Agreement cannot prove correctness or oracle independence.


The 22 algorithms above are hand-written and verified; agents cannot change them. Algorithms the
Algorithm Builder creates live in a **separate catalog** (`generated_algorithms` in Supabase), carry an
**AI-generated** badge and their verification results, and use the same views (array, graph, table, items,
timeline, recursion tree), code panel and Explore page as the built-in ones.

- **Untrusted code, isolated run.** Generated step generators never run in the server process or in the
  browser. They first pass a parser-based allowlist (`sandbox/restricted.mjs`: no imports, `require`, globals,
  timers, `eval`/`Function`, network or prototype tricks), then run in a separate Node child process
  (`sandbox/host.mjs`) with Node's permission model (no file system writes, child processes or workers),
  a small heap, a hard timeout and an output size cap, inside a `vm` context with no host objects.
- **Verification gate.** The example input must match the schema; repeated runs must give the same output;
  steps must fit the step format and the chosen view; results must match an independently written
  reference on random and edge inputs; timing growth must roughly confirm the claimed complexity. The
  Builder requests a JSON draft when there is no local implementation. The server submits drafts to
  the verification gate and permits at most two revisions. If verification fails, the app explains
  what failed and offers a related built-in only when a match is available.
- **Human review.** The student who asked sees the new algorithm at once, marked "not yet reviewed".
  Everyone else sees it only after an admin approves it at `#/admin/algorithms` (needs `ADMIN_TOKEN`).
  Duplicates are removed by canonical name.

## AI Infrastructure

AlgoMetis uses a modular LLM provider architecture.

| Provider | Integration |
|---|---|
| Google Gemini | API |
| Groq | API |
| OpenRouter | API |
| Cerebras | API |
| Mistral | API |
| OpenAI / Anthropic | Optional API integrations |
| Ollama | Optional local inference |

Provider routing supports configurable selection, failover and offline rule-based fallback.

**Ollama is optional.** The algorithm execution and visualization engines work independently of LLM providers.

## Tech Stack

<div align="center">

| Layer | Technologies |
|---|---|
| Frontend | React, CSS, JavaScript |
| Backend | Node.js (`node:http`, no runtime dependencies) |
| AI | Gemini, Groq, OpenRouter, Cerebras, Mistral, Ollama |
| Agent Framework | Custom LangGraph-style graph engine (checkpoints, `interrupt()`) and a ReAct tool-calling loop |
| Algorithm Engine | JavaScript |
| Data Exchange | JSON |
| Persistence | Supabase (Postgres) when deployed; `node:sqlite` or JSON files locally; LocalStorage |
| Build | esbuild |
| Testing | Node.js Test Runner, offline agent evals, GitHub Actions CI |
| Hosting | Vercel (frontend), Render (API), Supabase (database), all on free plans |

</div>

## Agentic AI in AlgoMetis

AlgoMetis is built as a team of nine cooperating agents. Each agent chooses its own tool calls in a loop,
keeps memory, checks its output with a verifier written in code, records a visible trace and runs within a
budget. Every agent also has an offline path, so the app keeps working when no AI provider is reachable.

### 1. Automation opportunities

| Manual task for a student | Automated by |
|---|---|
| Turning a real-world problem into the right algorithm and a valid input | **Solve** agent |
| Checking that the chosen input really matches the student's story | **Faithfulness critic** |
| Explaining what happens at a given step of a visualization | **Tutor** agent |
| Reviewing C code for complexity, bugs and style | **Code Review** agent |
| Grading code in eight languages on a rubric, with evidence and counterexamples | **Rubric Grader** agent |
| Adding an algorithm the catalog does not have, with a visualization | **Algorithm Builder** agent |
| Answering in a personal way, grounded in your own data | **Supervisor** with retrieval (RAG) |
| Writing practice questions and their answer keys | **Quiz** agent |
| Planning what to study next, spacing reviews, scheduling around exams | **Coach** agent |
| Deciding which of these to use for a message | **Supervisor** agent |

### 2. Agentic workflows

The agents use a **custom tool-calling framework modelled on LangGraph** (no external agent library):

- `server/agent/graphEngine.js`: a state graph with nodes, conditional edges, a checkpointer and `interrupt()`.
- `server/agent/toolLoop.js`: a ReAct loop. The model picks a tool, the server runs it, the result goes back to the model, until it calls `finish`.
- `server/agents/registry.js`: every agent with its tools, budget, memory, verifier and offline path (`GET /api/agents`).

| Agent | What it does | Verifier |
|---|---|---|
| **Supervisor** | Routes each message to a specialist with `handoff_to`, `ask_student`, `retrieve_context` and `finish`; can chain them (Solve → Tutor); writes a personal reply from retrieved context | allowlist, handoff limits, grounding check of every Big-O, algorithm name, date and score |
| **Solve** | 12-node graph: story → best algorithm → input from your data → explanation | Faithfulness critic, deterministic critic, fact-check |
| **Tutor** | Answers questions inside the visualizer from real step data | facts only from tool results |
| **Code Review** | 7 tools over your C code (never compiled or run) | explanation checked against the tool results |
| **Faithfulness critic** | Checks that Solve's input matches your story | issues must quote the story |
| **Coach** | Learning plan, calendar, spaced reviews, important dates; answers schedule questions | catalog ids, prerequisites, no invented dates or changes |
| **Quiz** | Questions from real algorithm runs; adapts to you | every answer key recomputed |
| **Rubric Grader** | Language detection, static analysis per language, optional sandbox tiers, similarity notes, nine-criterion scorecard | explanation checked against the tool results; skipped checks show “not run (no sandbox configured)” in static mode |
| **Algorithm Builder** | Writes a structured spec (schema, example, view, step generator) for a missing algorithm | parser allowlist + isolated run + five-part verification gate; at most two revisions |

```mermaid
flowchart TD
    S["Student message"] --> SUP["Supervisor"]
    SUP -->|handoff_to| SOLVE["Solve graph"]
    SUP -->|handoff_to| TUT["Tutor"]
    SUP -->|handoff_to| CR["Code Review"]
    SUP -->|handoff_to| CO["Coach"]
    SUP -->|ask_student| HITL["Pause: question to the student"]
    SUP -->|retrieve_context| RAG["Retriever: catalog, profile, runs, chat"]
    CR --> GR["Rubric Grader"]
    SOLVE -->|missing algorithm| BLD["Algorithm Builder"]
    GR -->|missing algorithm| BLD
    BLD --> SBX["Process sandbox + verification gate"]
    SBX --> ADM["Admin review"]
    SOLVE --> FC["Faithfulness critic"] --> CRIT["Deterministic critic"]
    CRIT -->|rejected| SOLVE
    CRIT -->|verified| OUT["Answer + trace"]
    TUT --> OUT
    CR --> OUT
    CO --> OUT
```

### 3. Safety and guardrails

| Guardrail | Where |
|---|---|
| **Human-in-the-loop checkpoints** | The Solve graph calls `interrupt()` when the story is ambiguous and waits for the student's answer; the Supervisor can `ask_student`. Paused conversations are checkpointed and resume on the next message, across restarts. |
| **Validation** | Every agent output passes a verifier in code before it is shown: inputs are validated against schemas, recommendations are re-scored, quiz answer keys are recomputed, Coach plans are checked against the catalog and prerequisites. |
| **Error handling** | Provider failover (Gemini → Groq → OpenRouter → Cerebras → Mistral), request deadlines, per-run token, call and time budgets, then a deterministic offline answer instead of a failure. |
| **Tool allowlists** | Each agent may call only its own tools; unknown tools and bad arguments are rejected and reported back to the model. |
| **Prompt-injection defence** | Student text, retrieved student content and code are wrapped and treated as data; the server never executes student code. |
| **Untrusted generated code** | Parser allowlist, then a separate child process with Node's permission model, a `vm` context with no host objects, heap limit, timeout and output cap. The page and the server process never evaluate it; the CSP has no `unsafe-eval`. |
| **Code execution** | Only through an optional self-hosted Judge0 or Piston, set by `SANDBOX_*`; never on the API host. Without it, execution criteria show "not run". |
| **Stricter rate limits** | Algorithm Builder: 4 per 15 minutes; sandbox runs and generated-algorithm runs: 6 per 10 minutes, per client. |
| **Academic integrity** | Similarity is compared only within the deployment, from fingerprints. AI-generation is a weak signal with a disclaimer and never changes a score. |
| **Server security** | Host allowlist, JSON-only POSTs, CORS allowlist, hash-based CSP, rate limits, signed student ids, admin token for metrics and traces. |

### 4. Measured results

`npm run eval` runs 133 agent cases offline and deterministically (also in CI). The same command with
`--live` runs them on real providers.

| Suite | Cases | Passed | Tool calls per case | p50 latency (offline) |
|---|---|---|---|---|
| Solve | 40 | 40 | 8.4 | 2.7 ms |
| Code Review | 9 | 9 | 7 | 1.1 ms |
| Supervisor | 16 | 16 | 8.6 | 3.3 ms |
| Learning (Coach + Quiz) | 23 | 23 | 4.4 | 0.2 ms |
| Code Review, 8 languages + fallback | 20 | 20 | 11.5 | 2.1 ms |
| Algorithm Builder | 12 | 12 | 3.2 | 208 ms (child processes) |
| Mentor (RAG, personal replies) | 7 | 7 | 3 | 1.2 ms |

The baseline committed at the start of the multi-agent work scored 29/34 on the Solve cases and 6/9 on the
Code Review cases; this version scores 34/34 and 9/9 on the same cases. Latency with real providers depends on
the provider and is shown for each run in the trace panel.

## Project Structure

```text
algometis/
├── server/
│   ├── agent/          # Graph engine, ReAct tool loop, Solve graph, Tutor, tools, traces
│   ├── agents/         # Supervisor, Code Review, Rubric Grader, Builder, Faithfulness, Coach, Quiz, registry, safety, budgets
│   ├── algorithms/     # One catalog for built-in and approved AI-generated algorithms
│   ├── builder/        # Algorithm Builder: needs, recipes, verification gate, generated store
│   ├── rag/            # BM25 retriever, optional embeddings, corpus, style guide, grounding, rolling summary
│   ├── review/         # Per-language static analysis, rubric, test tiers, sandbox adapter, fingerprints
│   ├── http/           # Routing, validation, CORS, security headers, rate limits, static files
│   ├── llm/            # Provider adapters, failover router, offline rules
│   ├── memory/         # Student memory
│   ├── security/       # Signed student ids and the admin token
│   ├── storage/        # Supabase, node:sqlite or JSON: profiles, checkpoints, run traces
│   └── index.js        # Backend server
├── shared/             # Algorithms, registry, schemas, scoring, evidence, calendar (used by both sides)
├── sandbox/            # Isolated child process and parser allowlist for generated algorithms
├── src/                # React app: pages, visualizer, practice games, coach, generated algorithms
├── public/             # index.html
├── tests/              # Automated tests (node --test)
├── evals/              # Agent evaluation: cases, runner, baseline
├── supabase/           # Database schema
├── scripts/            # Build, dev server, LLM key check, Supabase migration
├── docs/screenshots/   # Images used in this README
├── render.yaml         # Render blueprint (API)
├── vercel.json         # Vercel settings (frontend)
├── .env.example        # Every setting, documented
└── package.json
```

## Getting Started

### Prerequisites

- Node.js 20+ (22 recommended)
- npm
- LLM API keys (optional; without them the app runs in offline mode)

### Run locally

```bash
git clone https://github.com/YOUR_USERNAME/algometis.git
cd algometis
npm ci
cp .env.example .env
npm run build
npm start
```

Open `http://localhost:8787`. Add free keys to `.env` (Gemini, Groq, OpenRouter, Cerebras, Mistral) and check
them with `npm run check-llm`. Never commit `.env`.

```bash
npm run dev      # rebuild and restart on changes
npm test         # all tests
npm run eval     # agent evaluation (offline)
```

## Deployment (Vercel + Render + Supabase)

All three are free plans. The frontend is static files on Vercel; the API runs on Render; students' data
lives in Supabase, because Render's free disk is wiped on every deploy.

```mermaid
flowchart LR
    B["Browser"] -->|"page, JS, CSS"| V["Vercel (frontend)"]
    B -->|"/api calls (CORS)"| R["Render (Node API)"]
    R --> SB["Supabase (Postgres)"]
    R --> L["Gemini / Groq / ... (LLMs)"]
```

### Step 1: Supabase (database)

1. Create a free project at [supabase.com](https://supabase.com).
2. **SQL Editor → New query**, paste `supabase/schema.sql`, **Run**.
3. **Project Settings → API Keys**: copy the project URL and a **secret key** (`sb_secret_…`). Keep it secret: it goes only into Render, never into the frontend or git.

### Step 2: Render (backend API)

1. Push the repository to GitHub.
2. On [render.com](https://render.com): **New → Blueprint**, pick the repository. Render reads `render.yaml` and creates the free web service `algometis-api` (build `npm ci && npm run build`, start `node server/index.js`, health check `/api/health`). `ID_SECRET` and `ADMIN_TOKEN` are generated for you.
3. Fill in the secret values it asks for:
   - `SUPABASE_URL`, `SUPABASE_SECRET_KEY` from step 1
   - `GEMINI_API_KEY`, `GROQ_API_KEY`, … (any you have; empty ones are skipped)
   - `ALLOWED_ORIGINS`: leave empty for now
4. Deploy, then open `https://algometis-api.onrender.com/api/health` (your service URL). It should answer with JSON.

On Render the server configures itself: it listens on `0.0.0.0`, trusts Render's proxy and accepts its
`*.onrender.com` hostname. The free plan sleeps after about 15 minutes without traffic; the next request
takes up to a minute while it starts, and the frontend shows a "Starting the server…" notice meanwhile.

### Step 3: Vercel (frontend)

1. On [vercel.com](https://vercel.com): **Add New → Project**, import the same repository. `vercel.json` sets the build (`npm run build`, output `dist`, no framework).
2. **Environment Variables**: `API_URL` = your Render URL, e.g. `https://algometis-api.onrender.com`. The build bakes it into the app and into the page's Content Security Policy.
3. Deploy. Note the URL, e.g. `https://algometis.vercel.app`.

### Step 4: Connect them

1. In Render → **Environment**, set `ALLOWED_ORIGINS` to the Vercel URL: `https://algometis.vercel.app`. To also allow preview deployments, add a pattern: `https://algometis.vercel.app,https://algometis-*-yourname.vercel.app`.
2. Save (Render redeploys). Open the Vercel URL: pages, AI Mentor, Coach and calendar now use the Render API and Supabase.

If you change the Render URL, update `API_URL` in Vercel and redeploy. Supabase pauses free projects after a
week without activity; if the API stops saving, open the Supabase dashboard and restore the project.

| Where | Variable | Value |
|---|---|---|
| Render | `STORAGE` | `supabase` (set by `render.yaml`) |
| Render | `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | from Supabase |
| Render | `ALLOWED_ORIGINS` | your Vercel URL(s) |
| Render | `ID_SECRET`, `ADMIN_TOKEN` | generated by `render.yaml`; keep `ID_SECRET` unchanged |
| Render | `GEMINI_API_KEY`, `GROQ_API_KEY`, … | your free LLM keys |
| Vercel | `API_URL` | your Render URL |
| Render | `ALGORITHM_BUILDER` | `on` (set by `render.yaml`); `off` disables the Algorithm Builder |
| Render | `SANDBOX_PROVIDER`, `SANDBOX_URL`, `SANDBOX_TOKEN` | optional: your own Judge0 or Piston server for running code |
| Render | `EMBEDDINGS_PROVIDER`, `EMBEDDINGS_API_KEY` | optional: `gemini` or `mistral` embeddings for retrieval; default `off` (BM25 only) |

### Version 13 additions

1. **Supabase:** run `supabase/schema.sql` again in the SQL Editor. It only adds what is missing: the
   `generated_algorithms` table (catalog of AI-generated algorithms, with a status check, a unique index on
   the canonical name and row-level security). Existing tables and data are not changed.
2. **Render:** a Blueprint sync adds the new variables from `render.yaml`. Nothing else is required: the
   Algorithm Builder is on, code execution and embeddings are off.
3. **Admin review:** open `#/admin/algorithms` and paste the `ADMIN_TOKEN` from Render to approve or reject
   AI-generated algorithms. Local review also requires `ADMIN_TOKEN`. Put it in `.env` and restart the API.
4. **Optional code execution:** host [Judge0 CE](https://github.com/judge0/judge0) or [Piston](https://github.com/engineer-man/piston#public-api) yourself (for example on your own machine or a VM;
   not on Render's free plan, and not on a public instance whose terms forbid this use), then set
   `SANDBOX_PROVIDER` (`judge0` or `piston`), `SANDBOX_URL` and, if it needs one, `SANDBOX_TOKEN`.
   Use a private endpoint with network access disabled for student programs. The adapter refuses known
   public services and redirects, and caps each response at 1 MiB. The API host never runs student code.
5. **Optional embeddings:** set `EMBEDDINGS_PROVIDER=gemini` (or `mistral`). The existing Gemini or Mistral
   key is reused unless `EMBEDDINGS_API_KEY` is set. Vectors are cached in the existing `docs` table (a JSON column; pgvector is not needed for a corpus this small); if
   the provider fails, retrieval falls back to BM25.
6. **Vercel** needs only the existing build-time `API_URL`. Rebuild after changing it.
   Set `ALLOWED_ORIGINS` on Render to the exact frontend origin. Keep all tokens on Render.

The whole app also runs as a single Render service without Vercel: the API serves the built frontend
itself, and `API_URL` / `ALLOWED_ORIGINS` are not needed.

## Engineering Principles

- **Explainability:** Recommendations are supported by deterministic scoring and execution evidence.
- **Reliability:** Core algorithm execution does not depend on external AI services.
- **Verification:** No agent output reaches the student without a check in code.
- **Modularity:** Independent algorithm, agent, visualization and provider layers.
- **Resilience:** Multiple AI providers with failover and an offline fallback.

## Roadmap

- [ ] Expand the algorithm library.
- [ ] Add AST-based C code analysis.
- [x] Introduce secure sandboxed code execution (optional, self-hosted Judge0 or Piston).
- [x] Grade code in more languages on a rubric.
- [x] Add algorithms beyond the built-in 22, verified and admin-reviewed.
- [ ] Add actual runtime and memory benchmarking.
- [ ] Expand personalized learning analytics.
- [ ] Improve multi-agent verification.
- [ ] Extend interactive visualization capabilities.

---

<div align="center">

### From Understanding to Execution.

**AlgoMetis — Making algorithmic thinking visual, intelligent and interactive.**

<br/>

Built with curiosity, code and a passion for learning.

</div>
