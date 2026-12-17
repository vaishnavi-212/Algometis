// v13: AI-generated algorithms in the UI. The steps are computed on the server, in the process
// sandbox (sandbox/host.mjs); this page only renders them with the existing views and panels, so no
// generated code ever runs in the browser and the page CSP stays as strict as before.

import React, { useEffect, useMemo, useState } from 'react'
import { TracePanel } from '../components/TracePanel.jsx'
import { api } from '../api.js'
import { useStepPlayback } from '../visualizer/useStepPlayback.js'
import { Stage } from '../visualizer/Visualizer.jsx'
import { CodePanel } from '../visualizer/CodePanel.jsx'
import { StepInsight, VariablesPanel, ControlsBar, KeyHint } from '../visualizer/panels.jsx'
import { TutorPanel } from '../visualizer/TutorPanel.jsx'
import { Kicker, Icon, CATEGORY_ACCENT } from '../components/ui.jsx'
import { ErrorBoundary } from '../components/ErrorBoundary.jsx'

const CAT_LABEL = { searching: 'Searching', sorting: 'Sorting', graphs: 'Graphs', greedy: 'Greedy', dp: 'Dynamic programming', strings: 'Strings', backtracking: 'Backtracking', structures: 'Data structures', flows: 'Network flows', math: 'Math', scheduling: 'Scheduling' }

/** The "AI-generated" badge with its review status. */
export function GeneratedBadge({ generated }) {
  if (!generated) return null
  return (
    <span className={`chip ${generated.reviewed ? 'ok' : 'warn'}`} title="Written by the Algorithm Builder agent and checked by the verification gate (independent brute-force oracle, determinism, step format, complexity growth).">
      {generated.label}
    </span>
  )
}

/** Explore: the generated algorithms this student can see (approved ones, plus their own pending ones). */
export function GeneratedSection() {
  const [list, setList] = useState(null)
  useEffect(() => {
    api
      .generatedList()
      .then((r) => setList(r.algorithms || []))
      .catch(() => setList([]))
  }, [])
  if (!list?.length) return null
  return (
    <section className="stack" style={{ marginTop: 'var(--s6)' }} aria-labelledby="gen-h">
      <div className="section-head">
        <div>
          <h2 id="gen-h">AI-generated algorithms</h2>
          <p>Built by the Algorithm Builder agent when a problem needed something outside the 22 verified algorithms. Each one passed an automatic verification gate; “not yet reviewed” ones are visible only to you until a teacher approves them.</p>
        </div>
      </div>
      <div className="algo-grid">
        {list.map((a) => (
          <a key={a.id} className="algo-card" href={`#/visualize/${a.id}`} style={{ '--cat': CATEGORY_ACCENT[a.category] || 'var(--cyan)' }}>
            <div className="algo-card-top">
              <span className="cat">{CAT_LABEL[a.category] || a.category}</span>
              <span className="cx mono">{a.complexity?.time}</span>
            </div>
            <h3>{a.name}</h3>
            <p>{a.description}</p>
            <div className="foot">
              <GeneratedBadge generated={a.generated} />
              <span className="go">
                Open <Icon name="arrow" size={12} />
              </span>
            </div>
          </a>
        ))}
      </div>
    </section>
  )
}

const Safe = ({ name, k, children }) => (
  <ErrorBoundary level="panel" name={name} resetKey={k}>
    {children}
  </ErrorBoundary>
)

// Carry a requested dataset to the player without putting it in a public catalog or URL.
let requestedExample = null

/** The visualizer page of a generated algorithm (steps from the server). */
export function GeneratedVisualizePage({ algoId }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [input, setInput] = useState(null)
  const [run, setRun] = useState(null)
  const [draft, setDraft] = useState('')
  const [inputError, setInputError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState('auto')
  const [jump, setJump] = useState(null)

  useEffect(() => {
    setData(null)
    setError(null)
    api
      .generatedOne(algoId)
      .then((r) => {
        setData(r)
        const example = requestedExample?.id === algoId ? requestedExample : null
        requestedExample = null
        const initial = example?.input || r.algorithm.sample
        setInput(initial)
        setDraft(JSON.stringify(initial, null, 2))
        setRun(example?.run || r.run)
        api.studied(algoId)
      })
      .catch((e) => setError(e.status === 404 ? null : e.message) || setData(false))
  }, [algoId])

  const steps = run?.ok ? run.steps : []
  const pb = useStepPlayback(steps)
  useEffect(() => {
    if (jump) pb.goTo(jump.index)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump])

  const apply = async (value) => {
    setInputError(null)
    let parsed = value
    if (typeof value === 'string') {
      try {
        parsed = JSON.parse(value)
      } catch {
        return setInputError('This is not valid JSON.')
      }
    }
    setBusy(true)
    try {
      const r = await api.generatedRun(algoId, parsed)
      setInput(parsed)
      setDraft(JSON.stringify(parsed, null, 2))
      setRun(r.run)
      setJump(null)
    } catch (e) {
      setInputError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const code = data?.code?.javascript
  const step = pb.step
  const activeLine = step && code ? code.lines[step.line] : null
  const A = data?.algorithm
  const title = useMemo(() => (A ? { meta: { title: A.name } } : { meta: {} }), [A])

  if (data === false || error)
    return (
      <div className="card pad">
        {error ? `Could not load this algorithm: ${error}` : `Unknown algorithm “${algoId}”.`} <a href="#/explore">Back to visualizers</a>
      </div>
    )
  if (!data) return <div className="card pad muted">Loading the AI-generated algorithm…</div>

  return (
    <div className="vpage">
      <div className="page-head">
        <div className="page-head-main">
          <nav className="crumbs" aria-label="Breadcrumb">
            <a href="#/explore">Visualizers</a>
            <span>/</span>
            <span>{CAT_LABEL[A.category] || A.category}</span>
          </nav>
          <div className="title-row">
            <h1>{A.name}</h1>
            <GeneratedBadge generated={A.generated} />
          </div>
          <p className="page-sub">{A.description}</p>
        </div>
      </div>
      {!A.generated.reviewed && (
        <div className="banner warn small" role="note">
          AI-generated and not yet reviewed by a teacher. It passed every automatic check below, but treat it with care; only you can see it until it is approved.
        </div>
      )}
      <div className="vlayout">
        <div className="band band-work">
          <Safe name="Visualization" k={algoId}>
            {run?.ok ? <Stage step={step} input={title} /> : <div className="card pad err">{run?.errors?.join(' ') || 'No steps.'}</div>}
          </Safe>
          <Safe name="Code" k={algoId}>
            {code && <CodePanel code={code.code} lang="javascript" langs={['javascript']} onLang={() => {}} activeLine={activeLine} title={A.name} />}
          </Safe>
        </div>
        <ControlsBar pb={pb} mode={mode} setMode={setMode} />
        {pb.isLast && run?.result ? (
          <div className="banner ok">
            <strong>Result: </strong>
            {run.result.summary}
          </div>
        ) : (
          <div className="band-note">
            <KeyHint />
          </div>
        )}
        <div className="band band-3">
          <Safe name="Step insight" k={algoId}>
            <StepInsight step={step} prevStep={steps[pb.index - 1]} index={pb.index} total={pb.total} activeLine={activeLine} />
          </Safe>
          <Safe name="Variables" k={algoId}>
            <VariablesPanel step={step} prevStep={steps[pb.index - 1]} />
          </Safe>
          <Safe name="Your data" k={algoId}>
            <div className="card pad stack-sm">
              <Kicker>Your data (JSON)</Kicker>
              <textarea className="text mono" rows={8} value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Input as JSON" spellCheck={false} />
              {inputError && <div className="err small">{inputError}</div>}
              <div className="row">
                <button className="btn primary sm" disabled={busy} onClick={() => apply(draft)}>
                  {busy ? 'Running…' : 'Run on this data'}
                </button>
                <button className="btn sm" disabled={busy} onClick={() => apply(A.sample)}>
                  Example
                </button>
              </div>
              <span className="tiny muted">Runs on the server in an isolated process; it is never run in your browser.</span>
            </div>
          </Safe>
        </div>
        <div className="band band-2">
          <Safe name="AI tutor" k={algoId}>
            <TutorPanel key={`t-${algoId}`} algoId={algoId} input={input} stepIndex={pb.index} onJump={(i) => setJump({ index: i, at: Date.now() })} onLoadInput={(v) => apply(v)} />
          </Safe>
          <Safe name="Verification" k={algoId}>
            <div className="card pad stack-sm">
              <Kicker>How it was checked</Kicker>
              <div className="small">
                Time {A.complexity?.time} · space {A.complexity?.space}
              </div>
              <p className="small muted">{A.whenToUse}</p>
              {A.pitfalls && <p className="small muted">Pitfalls: {A.pitfalls}</p>}
              <ul className="stack-sm small" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                {A.generated.checks.map((c) => (
                  <li key={c.name}>
                    <span className={`chip ${c.ok ? 'ok' : 'warn'}`}>{c.ok ? '✓' : '✗'} {c.name}</span> <span className="tiny muted">{c.detail}</span>
                  </li>
                ))}
              </ul>
            </div>
          </Safe>
        </div>
      </div>
    </div>
  )
}

function ExamplePreview({ id, input, onReady }) {
  const [steps, setSteps] = useState([])
  const [index, setIndex] = useState(0)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    const example = input ? api.generatedRun(id, input) : api.generatedOne(id)
    example.then(({ run }) => {
      if (!run?.steps?.length) throw new Error('Example unavailable.')
      if (active) {
        setSteps(run.steps)
        if (input) onReady({ id, input, run })
      }
    }).catch(e => { if (active) setError(e.message) })
    return () => { active = false }
  }, [id, input, onReady])
  if (!steps.length) return <span role="status">{error || 'Loading example…'}</span>
  return <>
    <Stage compact step={steps[index]} input={{}} title="Example" />
    <div aria-live="polite">{steps[index].message}</div>
    <div className="row">
      <button className="btn sm" disabled={!index} onClick={() => setIndex(index - 1)}>Previous</button>
      <span className="small">{index + 1} / {steps.length}</span>
      <button className="btn sm" disabled={index === steps.length - 1} onClick={() => setIndex(index + 1)}>Next</button>
    </div>
  </>
}

// A suggestion belongs to one response. Reopening a tab or StrictMode remounts reuse its build.
const builds = new WeakMap()
export function BuildOffer({ suggestion, request }) {
  const [example, setExample] = useState(null)
  const [completed, setCompleted] = useState(null)
  const state = completed?.suggestion === suggestion ? completed.result : null
  const eligible = suggestion?.canBuild && !suggestion.pending && !suggestion.algorithm
  useEffect(() => {
    if (!eligible) return
    if (!builds.has(suggestion)) {
      const task = api.buildAlgorithm((suggestion.request || request).slice(0, 2000), suggestion.name)
        .catch(e => ({ status: 'error', message: e.status === 429 ? 'Builder limit reached. Try again later.' : e.message }))
      builds.set(suggestion, task)
    }
    let active = true
    builds.get(suggestion).then(result => {
      if (active) setCompleted({ suggestion, result })
    })
    return () => { active = false }
  }, [eligible, suggestion, request])
  if (!suggestion) return null
  const algo = state?.algorithm || suggestion.algorithm || (state?.existing?.url ? state.existing : null)
  return (
    <div className="card pad stack-sm" style={{ marginTop: 'var(--s3)' }}>
      <Kicker>Beyond the 22 verified algorithms</Kicker>
      <div className="small">
        This needs <strong>{suggestion.name}</strong>.
      </div>
      {algo ? (
        <a className="btn sm" onClick={() => { requestedExample = example?.input === suggestion.input ? example : null }} href={algo.url || `#/visualize/${algo.id}`}>
          Open {algo.name} <Icon name="arrow" size={12} />
        </a>
      ) : state ? null : eligible ? (
        <span role="status" className="small muted">Building and verifying…</span>
      ) : (
        <span className="tiny muted">{suggestion.pending ? 'Someone already asked for it; it is waiting for a teacher’s review.' : 'Building new algorithms is turned off on this server.'}</span>
      )}
      {state && <div className={`banner small ${state.status === 'verified' || state.status === 'exists' ? 'ok' : 'warn'}`}>{state.message}</div>}
      {algo && <span className="tiny muted">{algo.generated?.label || algo.label}</span>}
      {algo && !algo.builtin && <Safe name="Example" k={algo.id}><ExamplePreview key={algo.id} id={algo.id} input={suggestion.input} onReady={setExample} /></Safe>}
      {state?.trace?.length > 0 && <TracePanel trace={state.trace} />}
      {state?.closest && (
        <a className="btn sm" href={state.closest.url}>
          Open {state.closest.name} instead <Icon name="arrow" size={12} />
        </a>
      )}
    </div>
  )
}

/** Admin view (#/admin/algorithms): approve or reject AI-generated algorithms. */
export function AdminAlgorithmsPage() {
  const [token, setToken] = useState(() => {
    try {
      return sessionStorage.getItem('algometis.adminToken') || ''
    } catch {
      return ''
    }
  })
  const [list, setList] = useState(null)
  const [error, setError] = useState(null)
  const [open, setOpen] = useState(null)
  const load = (t = token) => {
    setError(null)
    api
      .adminGenerated(t)
      .then((r) => setList(r.algorithms))
      .catch((e) => (setList(null), setError(e.message)))
  }
  useEffect(() => {
    load()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const review = async (id, action) => {
    try {
      await api.adminReview(token, id, action)
      load()
    } catch (e) {
      setError(e.message)
    }
  }
  return (
    <div className="stack">
      <div className="page-head">
        <div className="page-head-main">
          <span className="eyebrow">Admin</span>
          <h1>AI-generated algorithms</h1>
          <p className="page-sub">Approve an algorithm to show it to every student; reject it to hide it. Read the source and the verification checks first.</p>
        </div>
      </div>
      <form
        className="card pad row"
        onSubmit={(e) => {
          e.preventDefault()
          try {
            sessionStorage.setItem('algometis.adminToken', token)
          } catch {
            /* storage unavailable */
          }
          load(token)
        }}
      >
        <label className="small" htmlFor="admin-token">
          Admin token
        </label>
        <input id="admin-token" className="text" type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" style={{ maxWidth: 320 }} />
        <button className="btn sm" type="submit">
          Load
        </button>
        <span className="tiny muted">Set ADMIN_TOKEN on the API server to enable review.</span>
      </form>
      {error && <div className="banner warn small">{error}</div>}
      {list && !list.length && <div className="card pad muted">No AI-generated algorithms yet.</div>}
      {list?.map((a) => (
        <div key={a.id} className="card pad stack-sm">
          <div className="row">
            <strong>{a.name}</strong>
            <span className={`chip ${a.status === 'approved' ? 'ok' : a.status === 'rejected' ? '' : 'warn'}`}>{a.status}</span>
            <span className="chip mono">{a.complexity?.time}</span>
            <span className="chip">{a.view} view</span>
            <span className="grow" />
            {a.status !== 'approved' && (
              <button className="btn primary sm" onClick={() => review(a.id, 'approve')}>
                Approve
              </button>
            )}
            {a.status !== 'rejected' && (
              <button className="btn sm" onClick={() => review(a.id, 'reject')}>
                Reject
              </button>
            )}
          </div>
          <div className="small muted">{a.description}</div>
          <div className="tiny muted">Requested as: “{a.request}”</div>
          <ul className="small" style={{ margin: 0 }}>
            {a.checks.map((c) => (
              <li key={c.name}>
                {c.ok ? '✓' : '✗'} {c.name}: {c.detail}
              </li>
            ))}
          </ul>
          <button className="btn sm" onClick={() => setOpen(open === a.id ? null : a.id)} aria-expanded={open === a.id}>
            {open === a.id ? 'Hide source' : 'Show source'}
          </button>
          {open === a.id && <pre className="code-body mono tiny" style={{ maxHeight: 420, overflow: 'auto', whiteSpace: 'pre' }}>{a.source}</pre>}
        </div>
      ))}
    </div>
  )
}
