# AlgoMetis test report

Every result below is the real output of a command run on this branch (Linux, Node v22.23.5,
offline mock mode, no API keys).

## Version 9.0.0

| Check | Command | Result |
|---|---|---|
| Unit + integration tests | `npm test` | **85 / 85 pass**, 0 fail (v8 baseline: 45 / 45) |
| Build | `npm run build` | ok: `dist/app.js` 399.0 KB, `dist/app.css` 59.5 KB minified (69.0 KB source); `app.js.br` 107.5 KB, `app.js.gz` 125.3 KB |
| Inventory | `npm run check:inventory` | 0 items removed (output below) |
| Generators vs v8 | `npm run compare:generators -- <v8 checkout>` | **4,420 runs, 20 algorithms, 0 differences** (full steps and results) |
| Browser walkthrough | `npm run e2e:walkthrough -- --axe <axe.min.js>` | **76 / 76 steps ok**, **0 CSP violations**, 0 page errors, 0 console errors, 0 error boundaries |
| Screenshots vs v8 | `npm run e2e:screenshots -- --base <v8 checkout>` | 51 / 66 identical (11 pages × 1440/1024/390 × dark/light); every difference explained below |
| Accessibility | axe-core 4 (tool, not a dependency) + built-in checks | built-in: 0 issues on 12 pages (v8: 1, Mentor had no h1). axe: color-contrast 52 nodes (v8 51), heading-order 10 (v8 10), page-has-heading-one 0 (v8 1) |
| Benchmarks | `npm run bench -- --compare <v8 checkout> --out docs/bench/v9-final.json --seconds 5` | see `ENGINEERING_REPORT.md` |

### New test files
- `tests/v9-security.test.mjs` (10): malformed URLs, traversal, prototype pollution, 415, Host/403, 413, headers + CSP hashes, generic 500, 404 shape.
- `tests/v9-reliability.test.mjs` (16): old file format, corrupt-file quarantine, malformed entries, max wait, GET does not create + `PROFILE_LIMIT`, readiness on a real failed save (a directory squatting on `profiles.json.tmp`) and recovery, SIGTERM flush in a real child process, rate limits with a fake clock, 429 + `Retry-After`, validation, the Code Review endpoint, the deadline, thread ids/locks, serialised concurrent requests, metrics locality, `.env` parsing.
- `tests/v9-algorithms.test.mjs` (2): counting mode identical for all algorithms on samples and seeded random inputs.
- `tests/v9-shown-code.test.mjs` (7): MinHeap, the shown JS of all 20 algorithms loads, and BFS/Dijkstra/Prim/topological sort shown code run and match the generators (topological sort throws on a cycle).
- `tests/v9-static.test.mjs` (5): encoding negotiation, precompressed copies, ETag/Last-Modified/Vary/304, stale copies ignored, memory refresh, > 2 MB streamed, pre-serialised catalog.

### Screenshot differences (all explained)
| Page / widths | Pixels | Cause |
|---|---|---|
| `visualize-dijkstra` 1440 | ~40k | Intended (M2): the code panel shows `import { MinHeap }` and the heap version of the loop. |
| `visualize-dijkstra` 1024, 390 | page 44 px taller, everything below shifts | Same: two more code lines (`import` + blank line) in the stacked layout. |
| `home` 1440, 1024 | ~16–22k inside the hero code preview | Same: the hero preview animates the Dijkstra code. |
| `mentor`, `visualize-bubble` 390 | 26–27 px on the theme icon in the top bar | Antialiasing that depends on when the (now non-blocking) web fonts finish loading; it appeared/disappeared between repeated runs with identical code. No layout change. |
| `code-review` 1440 (and once at 390) | 3–11 px at the textarea edge | Flaky scrollbar/resize-corner rendering: different pixels on each run, also between two runs of the same build. |

The Mentor page's new `h1` uses the same inline style as the old `h3`; its screenshots are identical at 1440 and 1024.

### Inventory output
```
Inventory check against baseline b111fb0
  files         baseline   78  now  114  missing 0
  pageRoutes    baseline    9  now    9  missing 0
  navLinks      baseline    5  now    5  missing 0
  apiEndpoints  baseline    9  now   11  missing 0
  npmScripts    baseline    6  now   11  missing 0
  cssSelectors  baseline  534  now  534  missing 0
  tests         baseline   45  now   85  missing 0
OK: current tree is a superset of the baseline (0 items removed).
```
