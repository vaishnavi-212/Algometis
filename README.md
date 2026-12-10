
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

[Overview](#overview) · [Features](#features) · [Architecture](#architecture) · [Tech Stack](#tech-stack) · [Setup](#getting-started)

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
| 🧭 | **Coach agent** (v10, v11) | Plans your next topics with spaced reviews around your exams and study days, and answers your questions about your schedule. |
| 📅 | **Study calendar** (v11) | Month view of your important dates, study sessions and reviews; mark them done; export to Google/Apple Calendar (.ics). |
| 👤 | **Personal profile** (v11) | Your goal, level, focus areas, study days and hours, with progress by category and a study streak. |
| 📝 | **Quiz agent** (v10) | Quizzes built from real algorithm runs; every answer key is verified before you see it. |
| ☁️ | **Free hosted database** (v11) | Optional Supabase (Postgres) storage, shared by every server instance. |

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

**22 algorithms across five categories.**

| Category | Algorithms |
|---|---|
| Searching | Linear Search, Binary Search |
| Sorting | Bubble, Insertion, Merge, Quick |
| Graphs | BFS, DFS, Dijkstra, A\* (v10), Bellman-Ford, Floyd-Warshall, Prim's, Kruskal's, Topological Sort |
| Greedy | Fractional Knapsack, Activity Selection, Greedy Coin Change |
| Dynamic Programming | 0/1 Knapsack, LCS, Edit Distance (v10), Coin Change |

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
| Backend | Node.js, HTTP APIs |
| AI | Gemini, Groq, OpenRouter, Ollama |
| Agent Framework | Custom tool-calling architecture |
| Algorithm Engine | JavaScript |
| Data Exchange | JSON |
| Persistence | `node:sqlite` with a JSON-file fallback (v10), LocalStorage |
| Build | esbuild |
| Testing | Node.js Test Runner |

</div>

## Project Structure

```text
algometis/
├── server/
│   ├── agent/          # Agent orchestration and tools
│   ├── agents/         # v10 agents: registry, Supervisor, Code Review, Faithfulness, Coach (v11: calendar, ask mode), Quiz, safety, budgets
│   ├── http/           # HTTP layer: routing, validation, security, rate limits, static files (v9)
│   ├── llm/            # Provider adapters and routing
│   ├── memory/         # Student memory
│   ├── security/       # Signed student ids and the admin token (v10)
│   ├── storage/        # node:sqlite, JSON or Supabase (v11): profiles, checkpoints, run traces
│   └── index.js        # Backend server
│
├── shared/
│   ├── algorithms/     # Algorithm implementations
│   ├── registry.js     # Algorithm registry
│   ├── schemas.js      # Input validation
│   ├── scoring.js      # Recommendation scoring
│   ├── evidence.js     # Execution evidence
│   └── calendar.js     # v11: dates, preferences, study schedule, month view, .ics export
│
├── src/
│   ├── components/     # Reusable UI components
│   ├── pages/          # Application pages
│   ├── visualizer/     # Visualization engine
│   ├── practice/       # Learning games
│   ├── coach/          # v11: calendar, important-date form, profile card, Ask your Coach
│   └── App.jsx
│
├── tests/              # Automated test suites
├── evals/              # Agent evaluation: cases, runner, committed results (v10)
├── .github/workflows/  # CI: Node 20 + 22 on Ubuntu, Node 22 on Windows (v10)
├── scripts/            # Build and development scripts
│   ├── bench/          # Load + micro benchmarks (v9)
│   ├── compare/        # Generator comparison against a baseline checkout (v9)
│   ├── e2e/            # Browser walkthrough and screenshot comparison (v9, Playwright as a tool)
│   ├── db/             # v11: copy local profiles into Supabase (npm run db:migrate)
│   └── check-inventory.mjs  # "Improve, never remove" check (v9)
├── docs/               # Screenshots and documentation
├── .env.example
└── package.json
```

## Getting Started

### Prerequisites

- Node.js 20+
- npm
- LLM API key (optional)

### Installation

```bash
# Clone repository
git clone https://github.com/YOUR_USERNAME/algometis.git

# Navigate into project
cd algometis

# Install dependencies (exact versions from package-lock.json)
npm ci

# Configure environment
cp .env.example .env

# Build application
npm run build

# Start server
npm start
```

Open the local URL displayed in the terminal (default: `http://localhost:8787`).

The server listens on `127.0.0.1` by default. To open it to other devices on your network, start it with
`HOST=0.0.0.0 npm start` (and optionally `ALLOWED_HOSTS=your-machine.local`).

### Development

```bash
npm run dev
```

### Run Tests

```bash
npm test
```

### LLM Configuration

Add the API keys for your preferred providers to `.env`.

```env
GEMINI_API_KEY=your_key
GROQ_API_KEY=your_key
OPENROUTER_API_KEY=your_key
```

Refer to `.env.example` for additional configuration.

Never commit API keys or your `.env` file.

## Engineering Principles

- **Explainability:** Recommendations are supported by deterministic scoring and execution evidence.
- **Reliability:** Core algorithm execution does not depend on external AI services.
- **Modularity:** Independent algorithm, agent, visualization and provider layers.
- **Reproducibility:** Algorithm execution produces structured, deterministic states.
- **Resilience:** Multiple AI providers with configurable fallback.

## Version 9: Engineering hardening

Version 9 keeps every v8 page, route, endpoint and test and hardens what is underneath them.
Details: [`ENGINEERING_REPORT.md`](ENGINEERING_REPORT.md), [`TEST_REPORT.md`](TEST_REPORT.md),
[`docs/v9-audit.md`](docs/v9-audit.md), [`CHANGELOG.md`](CHANGELOG.md).

| Area | What changed |
|---|---|
| Security | Safe URL decoding, prototype-pollution-proof store, JSON-only POSTs (CSRF), Host allowlist (DNS rebinding), `127.0.0.1` by default, security headers and a hash-based CSP, request validation, token-bucket rate limits |
| Reliability | Atomic async saves with max wait and retry, corrupt-file quarantine, request deadline for agents, per-conversation locks, graceful shutdown, readiness and metrics endpoints, JSON logs with request ids |
| Performance | Counting mode for evidence (2.5–6× faster), precompressed in-memory static files with ETag/304, pre-serialised catalog |
| Algorithms | A real `MinHeap` and head-index queues in the code you read; steps identical to v8 across 4,420 compared runs |
| Tooling | `npm run check:inventory`, `npm run bench`, `npm run compare:generators`, `npm run e2e:walkthrough`, `npm run e2e:screenshots` |

New settings are documented in `.env.example` (`HOST`, `ALLOWED_HOSTS`, `TRUST_PROXY`, `LOG_LEVEL`,
`AGENT_DEADLINE_MS`, `PROFILE_LIMIT`, rate limits per route class).

```bash
npm run check:inventory   # nothing from the v8 baseline may disappear
curl -s localhost:8787/api/health/ready
curl -s localhost:8787/api/metrics          # local clients only
```

## Version 10: Agentic expansion

Version 10 turns AlgoMetis into a team of cooperating agents (seven since v11, which removed the Teacher agent). Each one chooses its own tool
calls in a loop, uses memory, checks its output with a verifier, writes a visible trace and runs within
budgets. Everything still works offline. The grading guide is [`docs/AGENTS.md`](docs/AGENTS.md); see
also [`CHANGELOG.md`](CHANGELOG.md) and [`TEST_REPORT.md`](TEST_REPORT.md).

| Agent | What it does | Verifier |
|---|---|---|
| **Supervisor** | Routes each message to a specialist with `handoff_to`, `ask_student` and `finish`; can chain them (Solve → Tutor) | allowlist and handoff limits in code |
| **Solve** | 12-node graph: story → best algorithm → input from your data → explanation | Faithfulness critic, deterministic critic, fact-check |
| **Tutor** | Answers questions inside the visualizer from real step data | facts only from tool results |
| **Code Review** | 7 tools over your C code (never compiled or run) | explanation checked against the tool results |
| **Faithfulness critic** | Checks that Solve's input matches your story | issues must quote the story |
| **Coach** | Your learning plan with spaced reviews, revised as you go | plan checked: catalog ids, prerequisites |
| **Quiz** | Questions from real algorithm runs; adapts to you | every answer key recomputed |

What you can try:
- **AI Mentor** shows the agents working live.
- **Code Review** has an *Agent steps* tab.
- **Practice → Quiz** (`#/practice/quiz`) and **Coach** (`#/coach`) work together.
- A short tour appears on your first visit.

```bash
npm run eval              # 80 agent cases since v11, deterministic offline (80/80)
npm run eval -- --live    # the same cases on real providers (needs keys in .env)
curl -N -X POST localhost:8787/api/agent/stream -H 'content-type: application/json' \
  -d '{"message":"Cheapest way from A to C: A-B 2, B-C 3, A-C 9 minutes"}'   # live agent events (SSE)
curl -s localhost:8787/api/agents   # the agent registry: tools, budgets, memory, verifier, offline path
```

New settings are documented in `.env.example`:
- `STORAGE` (`auto`, `sqlite` or `json`);
- `ID_SECRET` (signed student ids);
- `ADMIN_TOKEN` (metrics, run traces);
- `FAITHFULNESS_CRITIC`;
- per-run budgets and `LLM_PRICES`.

## Version 11: A personal study space

Version 11 makes AlgoMetis fully student-focused: the Teacher agent, its page and its API are removed, and
the Coach page becomes the student's own study space. Nothing else was removed (`npm run check:inventory`),
and every other page looks exactly as in v10 (66/66 screenshots identical below the navigation bar).
Details: [`CHANGELOG.md`](CHANGELOG.md), [`TEST_REPORT.md`](TEST_REPORT.md), [`ENGINEERING_REPORT.md`](ENGINEERING_REPORT.md).

| What | How it works |
|---|---|
| **Your profile** | Name, goal, level (beginner, intermediate, advanced), focus areas, study days, hours a week, session length and code language. Progress by category, quiz accuracy and a study streak. |
| **Important dates** | Exams, assignment deadlines, interviews, contests. Give topics ("Graphs", "Dijkstra") and the Coach puts them first and schedules revision before the day. |
| **Calendar** | A month view of important dates, dated study sessions (the plan spread over your study days) and spaced reviews. Tick sessions off, mark reviews done or move them to tomorrow, export everything as an `.ics` file. |
| **Ask your Coach** | Ask anything: "what should I do today?", "which reviews are pending?", "add my OS exam on 22 Dec", "how am I doing?". Calendar questions go to the Coach, which uses calendar tools and a verifier (no invented dates, no claimed changes it did not make); algorithm questions go to the other agents. |
| **Free hosted database** | `STORAGE=supabase` keeps everything in a free Supabase Postgres database, so several server instances share the same students. Setup: run `docs/supabase-schema.sql`, then set `SUPABASE_URL` and `SUPABASE_SECRET_KEY` (see `.env.example`). `npm run db:migrate` copies existing local profiles. |

Your preferred code language also becomes the visualizer's default.

## Roadmap

- [ ] Expand the algorithm library.
- [ ] Add AST-based C code analysis.
- [ ] Introduce secure sandboxed code execution.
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
