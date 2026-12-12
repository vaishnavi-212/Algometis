import React, { useMemo, useState } from 'react'
import { api } from '../api.js'
import { Kicker } from '../components/ui.jsx'
import { TracePanel } from '../components/TracePanel.jsx'
import { BuildOffer } from '../generated/Generated.jsx'
import { Scorecard } from '../components/Scorecard.jsx'

// v10: the Code Review agent's own tool steps (agentReview), shown in an added tab
const TOOL_TEXT = {
  detect_algorithm: 'Recognised the algorithm in your code',
  analyze_complexity: 'Estimated time and space from the loop structure',
  find_unsafe_patterns: 'Looked for unsafe C patterns',
  variable_memory_report: 'Listed variables and their sizes',
  recommend_better_algorithm: 'Scored the alternatives with the catalog rules',
  link_to_visualizer: 'Picked a visualizer for you',
  explain_for_student: 'Wrote the explanation (then a verifier checked it)',
  // v13: the Rubric Grader
  get_review_facts: 'Read what the Code Review agent found',
  run_tests: 'Ran generated tests in the sandbox (or reported "not run")',
  similarity_check: 'Compared structure with earlier submissions (fingerprints only)',
  score_rubric: 'Scored the nine rubric criteria in code',
  explain_grade: 'Explained the grade (then a verifier checked it)',
}
// v13: languages the review understands (auto-detect by default)
const LANGS = [['auto', 'Auto-detect', 'main.txt'], ['c', 'C', 'main.c'], ['cpp', 'C++', 'main.cpp'], ['java', 'Java', 'Main.java'], ['python', 'Python', 'main.py'], ['javascript', 'JavaScript', 'main.js'], ['typescript', 'TypeScript', 'main.ts'], ['go', 'Go', 'main.go'], ['rust', 'Rust', 'main.rs'], ['csharp', 'C#', 'Main.cs'], ['other', 'Other', 'main.txt']]
function AgentSteps({ review, grade, trace }) {
  return <div className="stack">
    <div className="agent-strip">{[...review.toolSteps, ...(grade?.toolSteps || [])].map((t,i)=><div key={`${t}-${i}`}><span className="agent-number">{String(i+1).padStart(2,'0')}</span><div><strong>{t}</strong><small>{TOOL_TEXT[t] || 'Tool call'}</small></div><span className="agent-done">✓</span></div>)}</div>
    <article className="review-panel summary-card">
      <div className="review-metric-top"><Kicker>AGENT EXPLANATION</Kicker><span className={`confidence ${review.verified ? 'good' : 'caution'}`}>{review.verified ? 'verified against the tool results' : 'deterministic summary'}</span></div>
      <p style={{whiteSpace:'pre-line'}}>{review.explanation}</p>
      <p className="tiny muted">{review.turns} agent turns · {review.mode} · your code was never compiled or run</p>
      {review.visualizer && <a className="btn sm" href={review.visualizer.url} style={{alignSelf:'flex-start'}}>Visualize {review.visualizer.name}</a>}
    </article>
    {grade && <article className="review-panel summary-card">
      <div className="review-metric-top"><Kicker>RUBRIC GRADER</Kicker><span className={`confidence ${grade.verified ? 'good' : 'caution'}`}>{grade.verified ? 'verified against the rubric' : 'deterministic summary'}</span></div>
      <p style={{whiteSpace:'pre-line'}}>{grade.explanation}</p>
    </article>}
    {review.recommendation?.bestName && <article className="review-panel"><Kicker>CATALOG RECOMMENDATION</Kicker><h3>{review.recommendation.bestName}</h3><p className="muted small">{review.recommendation.familyLabel} · {review.recommendation.rule}</p></article>}
    {(review.issues?.length > 0 || review.recurringIssues?.length > 0) && <div className="review-panel issue-list">
      {review.issues.map((x,i)=><p key={i}>⚠ Line {x.line}: {x.message}{x.recurring ? ' (seen in your earlier submissions too)' : ''}</p>)}
      {review.recurringIssues?.length > 0 && <p className="muted">Recurring for you: {review.recurringIssues.join(', ')}</p>}
    </div>}
    {review.memory?.variables?.length > 0 && <div className="review-panel"><Kicker>VARIABLES AND MEMORY</Kicker><div className="alt-complexity" style={{flexWrap:'wrap'}}>{review.memory.variables.map((v,i)=><span key={`${v.name}-${i}`}>{v.name}: {v.type}{v.count > 1 ? `[${v.count}]` : ''} · {v.bytes} B</span>)}</div><p className="tiny muted">{review.memory.totalBytes} B in total · {review.memory.assumptions}</p></div>}
    {trace?.length > 0 && <details className="review-panel"><summary className="tiny muted">Full agent trace ({trace.length} steps)</summary><TracePanel trace={trace}/></details>}
  </div>
}

const STARTER = `#include <stdio.h>\n\nvoid bubbleSort(int a[], int n) {\n    for (int i = 0; i < n - 1; i++) {\n        for (int j = 0; j < n - i - 1; j++) {\n            if (a[j] > a[j + 1]) {\n                int temp = a[j];\n                a[j] = a[j + 1];\n                a[j + 1] = temp;\n            }\n        }\n    }\n}\n\nint main(void) {\n    int a[] = {64, 25, 12, 22, 11};\n    int n = sizeof(a) / sizeof(a[0]);\n    bubbleSort(a, n);\n    for (int i = 0; i < n; i++) printf("%d ", a[i]);\n    return 0;\n}`

function MetricCard({ item }) {
  const tone = item.confidence === 'high' ? 'good' : item.confidence === 'low' ? 'caution' : ''
  return <article className="review-metric">
    <div className="review-metric-top"><strong>{item.name}</strong><span className={`confidence ${tone}`}>{item.confidence} confidence</span></div>
    <div className="review-metric-value">{item.value}</div>
    <p>{item.method}</p>
  </article>
}

export function SolvePage() {
  const [question, setQuestion] = useState('Write a C program to sort n numbers in ascending order.')
  const [code, setCode] = useState(STARTER)
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [tab, setTab] = useState('overview')
  const [showAll, setShowAll] = useState(true)
  const [language, setLanguage] = useState('auto')
  const lang = LANGS.find(([id]) => id === language) || LANGS[0]
  const ready = question.trim().length > 0 && code.trim().length > 0
  const analyze = async () => {
    if (!ready || busy) return
    setBusy(true); setError(''); setResult(null)
    try { setResult(await api.analyzeCode(question, code, language)); setTab('overview') }
    catch (e) { setError(e.message || 'Analysis failed. Please try again.') }
    finally { setBusy(false) }
  }
  const visibleMetrics = useMemo(() => showAll ? result?.metrics || [] : (result?.metrics || []).slice(0, 5), [result, showAll])

  return <div className="code-review-page">
    <div className="review-hero">
      <div><Kicker>ALGOMETIS · STUDENT CODE REVIEW</Kicker><h1>Bring your code.<br/><span>We'll inspect the thinking.</span></h1><p>Submit the assignment question and your solution in C, C++, Java, Python, JavaScript/TypeScript, Go, Rust or C#. AlgoMetis identifies the likely algorithm, reviews its structure, evaluates 15 metrics, grades it on a nine-criterion rubric and compares it with stronger alternatives.</p></div>
      <div className="review-hero-chip"><span className="pulse-dot"/> <span>8 languages + general checks</span><b>15 metrics · rubric</b></div>
    </div>

    <section className="review-input-grid">
      <div className="review-panel">
        <div className="review-panel-head"><div><span className="step-index">01</span><div><h2>Assignment question</h2><p>What did your lecturer ask you to solve?</p></div></div><span className="panel-tag">NATURAL LANGUAGE</span></div>
        <textarea className="review-question" value={question} onChange={e=>setQuestion(e.target.value)} placeholder="Paste the complete assignment question here..." rows={6}/>
        <div className="review-hint">Include constraints such as input size, sorted/unsorted data, memory limits or stability requirements.</div>
      </div>
      <div className="review-panel code-panel">
        <div className="review-panel-head"><div><span className="step-index">02</span><div><h2>Your {language === 'auto' || language === 'other' ? '' : `${lang[1]} `}solution</h2><p>Paste or edit the code you wrote.</p></div></div><label className="language-pill"><span className="sr-only">Language</span><select value={language} onChange={e=>setLanguage(e.target.value)} aria-label="Language">{LANGS.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label></div>
        <div className="editor-toolbar"><span><i/> {lang[2]}</span><span>Editable source</span><button onClick={()=>setCode(STARTER)}>Reset example</button></div>
        <textarea spellCheck="false" autoCapitalize="off" autoCorrect="off" className="review-code" value={code} onChange={e=>setCode(e.target.value)} placeholder="// Write or paste your code here..." rows={18}/>
        <div className="editor-foot"><span>{code.split('\n').length} lines</span><span>{code.length.toLocaleString()} characters</span></div>
      </div>
    </section>

    <div className="review-action-row"><div><strong>Ready for a code review?</strong><span>Code Review + Rubric Grader agents · Static inspection · Code runs only in a self-hosted sandbox, if one is configured</span></div><button className="btn cyan review-run" onClick={analyze} disabled={!ready || busy}>{busy ? <><span className="spinner"/> Reviewing…</> : 'Analyze my code →'}</button></div>
    {error && <div className="banner warn">{error}</div>}
    {busy && <div className="agent-progress">{['Assignment understanding','Code analysis','15-metric evaluation','Rubric grading','Critic and validation'].map((x,i)=><div key={x}><span className="spinner"/><span>{x}</span></div>)}</div>}

    {result && <section className="review-results" aria-live="polite">
      <div className="results-title"><div><Kicker>ANALYSIS COMPLETE</Kicker><h2>Your code, decoded.</h2><p>Here is what the system found and how your implementation compares.</p></div><span className="result-status">✓ Analysis ready</span></div>
      <div className="agent-strip">{result.agents.map((a,i)=><div key={a.name}><span className="agent-number">0{i+1}</span><div><strong>{a.name}</strong><small>{a.detail}</small></div><span className="agent-done">✓</span></div>)}</div>
      {result.agentReview?.language && <p className="small muted">Reviewed as <b>{result.agentReview.language.name}</b>{result.agentReview.language.chosen ? ' (your choice)' : ` (auto-detected, ${result.agentReview.language.detected?.confidence || 'low'} confidence)`}{result.agentReview.language.firstClass ? '' : ': general checks only, lower confidence'}.</p>}
      <div className="review-tabs">{[['overview','Overview'],...(result.rubric?[['rubric','Rubric']]:[]),['metrics','15 metrics'],['alternatives','Alternatives'],['issues','Code observations'],...(result.agentReview?[['agent','Agent steps']]:[])].map(([id,label])=><button className={tab===id?'active':''} onClick={()=>setTab(id)} key={id}>{label}</button>)}</div>
      {tab==='overview' && <div className="review-overview-grid">
        <article className="review-panel detected-card"><Kicker>DETECTED IN YOUR CODE</Kicker><h3>{result.detected.name}</h3><p>{result.detected.confidence} identification · {result.assignment.category}</p><div className="complexity-pair"><div><small>Time complexity</small><b>{result.metrics[0].value}</b></div><div><small>Auxiliary space</small><b>{result.metrics[1].value}</b></div></div></article>
        <article className="review-panel best-card"><Kicker>RECOMMENDED ALTERNATIVE</Kicker><h3>{result.recommendation.name}</h3><p>{result.recommendation.reason}</p><div className="best-chips"><span>Time: {result.recommendation.avg}</span><span>Space: {result.recommendation.space}</span><span>{result.recommendation.stable?'Stable':'Not stable'}</span></div></article>
        <article className="review-panel summary-card"><Kicker>AGENT SUMMARY</Kicker><p>{result.summary}</p></article>
        {result.buildSuggestion && <div style={{ gridColumn: '1 / -1' }}><BuildOffer suggestion={result.buildSuggestion} request={question}/></div>}
      </div>}
      {tab==='metrics' && <><div className="metrics-grid">{visibleMetrics.map(m=><MetricCard item={m} key={m.name}/>)}</div><button className="btn sm ghost" onClick={()=>setShowAll(v=>!v)}>{showAll?'Show key metrics':'Show all 15 metrics'}</button></>}
      {tab==='alternatives' && <div className="alternatives-grid">{result.alternatives.map(a=><article className={`review-metric ${a.id===result.recommendation.id?'recommended':''}`} key={a.id}><div className="review-metric-top"><strong>{a.name}</strong>{a.id===result.recommendation.id&&<span className="confidence good">Recommended</span>}</div><div className="alt-complexity"><span>Best {a.best}</span><span>Average {a.avg}</span><span>Worst {a.worst}</span><span>Space {a.space}</span></div><p>{a.suitability}</p></article>)}</div>}
      {tab==='issues' && <div className="review-panel issue-list">{result.issues.length ? result.issues.map((x,i)=><p key={i}>⚠ {x}</p>) : <p>No obvious heuristic warnings found. This does not replace compiler diagnostics or testing.</p>}<h3>Analysis boundaries</h3>{result.limitations.map((x,i)=><p className="muted" key={i}>{i+1}. {x}</p>)}</div>}
      {tab==='rubric' && result.rubric && <Scorecard rubric={result.rubric} execution={result.execution} similarity={result.similarity}/>}
      {tab==='agent' && result.agentReview && <AgentSteps review={result.agentReview} grade={result.agentGrade} trace={result.trace}/>}
      <div className="review-disclaimer"><strong>Interpret metrics responsibly.</strong> Static source inspection can infer patterns, but it cannot measure the submitted program's actual runtime, peak memory or CPU cache misses. Those require a controlled compile-and-benchmark environment. This prototype labels estimates and unavailable hardware counters instead of inventing measurements.</div>
    </section>}
  </div>
}
