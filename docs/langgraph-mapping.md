# How the AlgoMetis graph engine maps to LangGraph

AlgoMetis keeps its own small state-graph engine (`server/agent/graphEngine.js`, about 190 lines,
no dependencies) instead of depending on `@langchain/langgraph` (decision D1). The engine uses the
same concepts as LangGraph, so the agents can be explained, and ported, in LangGraph terms. This
page lists every concept with the file that implements it.

## Concepts

| LangGraph | AlgoMetis | Where |
|---|---|---|
| `StateGraph(Annotation.Root({...}))` | `new StateGraph(CHANNELS)`, where each channel has a `default()` and an optional `reducer(old, update)` | `server/agent/graphEngine.js`, `CHANNELS` in `server/agent/solveGraph.js` |
| Reducer channel (for example `messagesStateReducer`, or `(a, b) => a.concat(b)`) | `{ default: () => [], reducer: append }` for `trace` and `conversation` | `server/agent/solveGraph.js` |
| `graph.addNode(name, fn)` | `g.addNode(name, async (state, context) => partialUpdate)` | `graphEngine.js` |
| `graph.addEdge(a, b)`, `START`, `END` | `g.addEdge(a, b)`, `START`, `END` | `graphEngine.js` |
| `graph.addConditionalEdges(a, router)` | `g.addConditionalEdges(a, (state) => nextNode)` | `solveGraph.js` (router, analyzer, critic) |
| `graph.compile({ checkpointer })` | `g.compile({ checkpointer, maxSteps })` | `graphEngine.js` |
| `recursionLimit` | `maxSteps` (default 60): an error, not an infinite loop | `graphEngine.js` |
| `MemorySaver` | `MemoryCheckpointer` (TTL, maximum number of threads) | `graphEngine.js` |
| `SqliteSaver` / `PostgresSaver` | `createCheckpointer(collection)` over SQLite (`node:sqlite`) or JSON files | `server/storage/collections.js`, `server/storage/sqlite.js`, `server/storage/files.js` |
| `config.configurable.thread_id` | `invoke(input, { threadId })` | `graphEngine.js` |
| `interrupt(value)` inside a node | `interrupt({ questions, fields })`, which throws `GraphInterrupt`; the checkpoint stores `{ state, next, interrupt }` | `clarifyNode` in `solveGraph.js` |
| `new Command({ resume })` | `new Command({ resume: answer })`: the paused node re-runs and `interrupt()` returns the answer | `graphEngine.js`; `runSolve` in `server/agents/registry.js` |
| `graph.getState(config)` | `graph.getState(threadId)` | `graphEngine.js` |
| `graph.stream(..., { streamMode: 'updates' })` | progress events: `node` when a node starts, and the node's new `trace` entries as `tool_call`, `tool_result`, `critic`, `ask` and `trace` events; the `onUpdate(node, update)` callback | `server/agent/events.js`, `graphEngine.js` |
| `ToolNode` and `toolsCondition` (ReAct loop) | `runToolLoop`: think (LLM) → act (tool) → observe (result), until a stop tool or `maxTurns` | `server/agent/toolLoop.js` |
| Tools bound to a model (`bindTools`) | Tool definitions per agent; the allowlist is enforced in `runToolLoop({ allow })` | `server/agents/allowlists.js` |
| Multi-agent supervisor (`createSupervisor`, handoff tools, `Command({ goto })`) | The Supervisor agent with `handoff_to(agent, task)`, `ask_student(question)` and `finish(answer)` | `server/agents/supervisor.js` |
| Long-term memory store (`BaseStore`) | The student profile store (`getProfile`, `record*`), in SQLite or JSON | `server/memory/store.js`, `server/storage/` |
| LangSmith run traces | Run records (events, handoffs, usage, budgets) saved per run | `server/storage/collections.js` (`createTraceStore`) |

## The Solve graph in LangGraph terms

```
START → memory → router ─┬─ off_topic ────────► refuse → END
                         ├─ concept_question ─► concept → END
                         └─ problem → analyzer ─┬─ unknown ───► unmatched → END
                                                ├─ missing ───► clarify (interrupt) → analyzer
                                                └─ ok ────────► executor (ReAct tool loop) → critic ─┬─ ok ─► explainer → finalize → END
                                                                         ▲                           ├─ issues (≤ 2) ─┘
                                                                         └───────────────────────────┘ still bad ► repair → explainer
```

Branch 4 adds one node between the executor and the critic: **faithfulness** (the Faithfulness critic
agent, `server/agents/faithfulness.js`). It runs a small tool loop of its own and can send the
executor back exactly once; in LangGraph terms it is a node with a conditional edge:

```
executor → faithfulness ─┬─ revise (once) ─► executor
                         └─ ok ────────────► critic
```

```js
g.addNode('faithfulness', faithfulnessNode)
 .addEdge('executor', 'faithfulness')
 .addConditionalEdges('faithfulness', (s) => (s.faithfulness?.verdict === 'revise' && !s.faithfulness.answered ? 'executor' : 'critic'))
```

The other branch 4 agents (Code Review, Coach, Quiz; the Teacher agent was removed in v11) are single ReAct loops
(`runToolLoop`), the equivalent of LangGraph's prebuilt `createReactAgent` with a tool allowlist and
a finishing tool whose result is checked by a deterministic verifier.

A LangGraph port would keep the same nodes and edges, one to one:

```js
// Sketch only: not used by the app.
const g = new StateGraph(SolveState)
  .addNode('memory', memoryNode).addNode('router', routerNode) /* … the 12 nodes … */
  .addEdge(START, 'memory').addEdge('memory', 'router')
  .addConditionalEdges('router', (s) => ({ problem: 'analyzer', concept_question: 'concept', off_topic: 'refuse' })[s.route.kind])
  /* … the same edges as buildSolveGraph() … */
  .compile({ checkpointer: new SqliteSaver(db) })
```

## Differences, and why the custom engine stays

- **No dependency.** The server has zero runtime dependencies besides React for the frontend.
  LangGraph would add `@langchain/langgraph` and `@langchain/core` with their own dependency trees.
- **Small enough to read.** The whole engine fits on two screens, so students can follow every
  step of a run.
- **Interrupt semantics are the same.** The interrupted node re-runs on resume, as in LangGraph,
  so nodes before `interrupt()` must be safe to repeat. Here, `clarifyNode` calls `interrupt()` first.
- **Streaming is event-based.** The engine has no async-iterator `stream()`. Progress goes
  through an `AsyncLocalStorage` event sink, so the classic JSON endpoints and the SSE endpoint
  (`POST /api/agent/stream`) run exactly the same code.
- **Checkpoints are whole-state snapshots.** They are kept per thread, not per step: there is no
  time travel or `getStateHistory`. A paused conversation survives a restart, because the
  checkpointer is SQLite or JSON-file backed.
