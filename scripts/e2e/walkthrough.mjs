#!/usr/bin/env node
// Browser walkthrough of the whole app in offline mock mode.
//   node scripts/e2e/walkthrough.mjs [--dir <checkout>] [--axe <path to axe.min.js>] [--clicks 300] [--out docs/e2e/walkthrough.json]
// Checks: 0 CSP violations, 0 page errors / console errors, every algorithm in Solo/Compare/Predict,
// every AI Mentor example, the Code Review flow with a sample C program, the 3 games, theme switching,
// N seeded random clicks, and an accessibility scan (axe-core if given, plus built-in checks).
// Extra flows for newer versions are listed in EXTRA_FLOWS (added by later branches).

import fs from 'node:fs'
import path from 'node:path'
import { loadPlaywright, startServer, prepareContext, settle, arg, ROOT, PAGES, NEW_PAGES } from './lib.mjs'

const { chromium } = loadPlaywright()
const dir = path.resolve(arg('--dir', ROOT))
const axePath = arg('--axe', process.env.AXE_PATH || '')
const clicks = Number(arg('--clicks', 300))
const out = arg('--out', 'docs/e2e/walkthrough.json')

const srv = await startServer(dir)
const browser = await chromium.launch()
const ctx = await prepareContext(browser, { width: 1280, mode: 'dark', reducedMotion: 'no-preference' })
await ctx.addInitScript(() => {
  window.__csp = []
  document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`))
})
const page = await ctx.newPage()
const problems = { pageErrors: [], consoleErrors: [], csp: [], boundary: [] }
const steps = []
page.on('pageerror', (e) => problems.pageErrors.push(`${page.url()} :: ${e.message}`))
page.on('console', (m) => {
  if (m.type() !== 'error') return
  const t = m.text()
  if (/Content Security Policy/i.test(t)) problems.csp.push(t)
  // fonts.googleapis.com may be unreachable in a sandbox: not an app error
  else if (!/fonts\.(googleapis|gstatic)\.com|ERR_TUNNEL|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION/i.test(t)) problems.consoleErrors.push(`${page.url()} :: ${t}`)
})
const go = async (hash) => {
  await page.goto(`${srv.url}/${hash}`)
  await page.waitForLoadState('networkidle').catch(() => {})
}
const checkBoundary = async (label) => {
  const txt = await page.locator('main').innerText().catch(() => '')
  if (/Something went wrong|This page hit an error|crashed/i.test(txt)) problems.boundary.push(`${label}: ${txt.slice(0, 200)}`)
  const csp = await page.evaluate(() => window.__csp || [])
  for (const c of csp) problems.csp.push(`${label}: ${c}`)
  await page.evaluate(() => (window.__csp = []))
}
const step = async (name, fn) => {
  const t0 = Date.now()
  let ok = true
  let error = null
  try {
    await fn()
  } catch (e) {
    ok = false
    error = e.message.split('\n')[0]
  }
  await checkBoundary(name)
  steps.push({ name, ok, ms: Date.now() - t0, ...(error ? { error } : {}) })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${error ? ` :: ${error}` : ''}`)
}

const catalog = await (await fetch(`${srv.url}/api/catalog`)).json()
const algoIds = Array.isArray(catalog.algorithms) ? catalog.algorithms.map((a) => a.id) : Object.keys(catalog.algorithms)

// 1. every algorithm in Solo / Compare / Predict
for (const id of algoIds) {
  await step(`visualize ${id} solo`, async () => {
    await go(`#/visualize/${id}`)
    await page.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 5000 })
    const next = page.locator('button[aria-label*="ext"], button[title*="ext"]').first()
    if (await next.count()) for (let i = 0; i < 3; i++) await next.click({ timeout: 2000 }).catch(() => {})
  })
  await step(`visualize ${id} compare`, async () => {
    await go(`#/visualize/${id}/compare`)
    await page.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 5000 })
  })
  await step(`visualize ${id} predict`, async () => {
    await go(`#/visualize/${id}/predict`)
    await page.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 5000 })
    const opt = page.locator('.quiz-opt, .predict button').first()
    if (await opt.count()) await opt.click({ timeout: 2000 }).catch(() => {})
  })
}

// 2. every AI Mentor example (offline rules)
const examples = await (async () => {
  await go('#/mentor')
  return page.locator('.gallery button').count()
})()
for (let i = 0; i < examples; i++) {
  await step(`mentor example ${i + 1}`, async () => {
    await go('#/mentor')
    const reset = page.getByRole('button', { name: 'New problem' })
    if (await reset.count()) await reset.click()
    const btn = page.locator('.gallery button').nth(i)
    const title = await btn.locator('.g-title').innerText()
    await btn.click()
    await page.waitForFunction(() => !document.querySelector('.working'), null, { timeout: 30000 })
    const agentBubbles = await page.locator('.bubble.agent').count()
    if (!agentBubbles) throw new Error(`no agent answer for "${title}"`)
  })
}

// 3. Code Review flow with the sample C program
await step('code review: analyze sample C program', async () => {
  await go('#/code-review')
  await page.getByRole('button', { name: /Analyze my code/ }).click()
  await page.getByText('Analysis ready').waitFor({ timeout: 15000 })
  for (const tab of ['15 metrics', 'Alternatives', 'Code observations', 'Overview']) await page.getByRole('button', { name: tab, exact: true }).click()
  const detected = await page.locator('.detected-card h3').innerText()
  if (!/Bubble/i.test(detected)) throw new Error(`detected "${detected}"`)
})

// 4. the three games
for (const g of ['predict', 'guess', 'fits']) {
  await step(`practice game ${g}`, async () => {
    await go(`#/practice/${g}`)
    await page.waitForTimeout(300)
    for (let i = 0; i < 3; i++) {
      const opt = page.locator('.quiz-opt:not([disabled])').first()
      if (await opt.count()) await opt.click({ timeout: 2000 }).catch(() => {})
      const next = page.getByRole('button', { name: /next|new round|another/i }).first()
      if (await next.count()) await next.click({ timeout: 2000 }).catch(() => {})
    }
  })
}

// 5. theme switching
await step('theme switching', async () => {
  await go('#/')
  const before = await page.evaluate(() => document.documentElement.dataset.mode)
  await page.locator('button[aria-label^="Switch to"]').click()
  const after = await page.evaluate(() => document.documentElement.dataset.mode)
  if (before === after) throw new Error('mode did not change')
  await page.locator('button[aria-label="Appearance"]').click()
  const opts = page.locator('.ap-opt')
  for (let i = 0; i < Math.min(3, await opts.count()); i++) await opts.nth(i).click()
  await page.keyboard.press('Escape')
  await page.locator('button[aria-label^="Switch to"]').click()
})

// 6. extra flows (filled in by later versions)
const hasV10 = fs.existsSync(path.join(dir, 'src', 'pages', 'CoachPage.jsx'))
const EXTRA_FLOWS = !hasV10
  ? []
  : [
      // v10: the Mentor runs through the Supervisor stream; the result card shows the multi-agent trace
      ['v10 mentor: live multi-agent trace (Supervisor → Solve)', async () => {
        await go('#/mentor')
        const reset = page.getByRole('button', { name: 'New problem' })
        if (await reset.count()) await reset.click()
        await page.locator('.gallery button').first().click()
        await page.waitForFunction(() => !document.querySelector('.working'), null, { timeout: 30000 })
        if (!(await page.locator('.trace-node', { hasText: 'Supervisor' }).count())) throw new Error('no Supervisor node in the trace')
        if (!(await page.locator('.trace .kind.handoff').count())) throw new Error('no handoff item in the trace')
      }],
      ['v10 mentor: a quiz request is routed to the Quiz agent', async () => {
        await go('#/mentor')
        const reset = page.getByRole('button', { name: 'New problem' })
        if (await reset.count()) await reset.click()
        await page.locator('.chat-input textarea').fill('Quiz me on binary search')
        await page.getByRole('button', { name: 'Send', exact: true }).click()
        await page.getByRole('link', { name: 'Take the quiz' }).waitFor({ timeout: 15000 })
      }],
      ['v10 code review: the agent steps tab', async () => {
        await go('#/code-review')
        await page.getByRole('button', { name: /Analyze my code/ }).click()
        await page.getByText('Analysis ready').waitFor({ timeout: 15000 })
        await page.getByRole('button', { name: 'Agent steps', exact: true }).click()
        const steps = await page.locator('.agent-strip strong').allInnerTexts()
        if (!steps.includes('detect_algorithm') || !steps.includes('explain_for_student')) throw new Error(`steps: ${steps.join(',')}`)
        await page.getByText('verified against the tool results').waitFor({ timeout: 3000 })
      }],
      ['v10 quiz: three verified questions, answered', async () => {
        await go('#/practice/quiz')
        await page.getByRole('button', { name: 'Start the quiz' }).click()
        await page.getByText(/answer keys verified/).waitFor({ timeout: 15000 })
        for (let i = 0; i < 3; i++) {
          await page.locator('.quiz-opt:not([disabled])').first().click()
          await page.locator('.banner.ok, .banner.warn').first().waitFor({ timeout: 5000 })
          const next = page.getByRole('button', { name: 'Next question' })
          if (await next.count()) await next.click()
        }
        await page.getByText(/of 3 correct/).waitFor({ timeout: 5000 })
      }],
      ['v10 coach: build and revise a plan after the quiz', async () => {
        await go('#/coach')
        await page.locator('#coach-goal').fill('graphs')
        await page.getByRole('button', { name: /Build my plan|Revise my plan/ }).click()
        await page.locator('.coach-plan li').first().waitFor({ timeout: 15000 })
        await page.getByRole('button', { name: 'Revise my plan' }).click()
        await page.getByText(/Revision 2/).waitFor({ timeout: 15000 })
        if (!(await page.getByText(/due now|in \d+ days?/).count())) throw new Error('no spaced review shown after the quiz')
      }],
      ['v11 coach: profile, important date, calendar, review and Ask your Coach', async () => {
        await go('#/coach')
        await page.locator('.cal-day.today').waitFor({ timeout: 10000 })
        await page.locator('.profile-card').getByRole('button', { name: 'Edit' }).click()
        await page.locator('#pf-name').fill('Walkthrough')
        await page.getByRole('button', { name: 'Save profile' }).click()
        await page.getByText('Walkthrough’s learning plan').waitFor({ timeout: 10000 })
        await page.getByRole('button', { name: '+ Important date' }).click()
        await page.locator('#ev-title').fill('E2E exam')
        await page.getByRole('button', { name: 'Graphs' }).first().click()
        await page.getByRole('button', { name: 'Add to calendar' }).click()
        await page.locator('.cal-pill.ev-exam', { hasText: 'E2E exam' }).first().waitFor({ timeout: 10000 })
        await page.getByRole('button', { name: 'Revise my plan' }).click()
        await page.locator('.cal-pill.session').first().waitFor({ timeout: 15000 })
        await page.getByRole('button', { name: 'Next month' }).click()
        await page.getByRole('button', { name: 'Today', exact: true }).click()
        await page.getByRole('button', { name: 'When is my next exam?' }).click()
        await page.locator('.ask-log .bubble.agent', { hasText: 'E2E exam' }).waitFor({ timeout: 15000 })
        const ics = await page.evaluate(async () => (await fetch(document.querySelector('a[download="algometis-calendar.ics"]').getAttribute('href'))).text())
        if (!ics.includes('SUMMARY:Exam: E2E exam')) throw new Error('the .ics export lacks the exam')
        await page.getByRole('button', { name: 'Remove E2E exam' }).first().click().catch(async () => {
          await page.locator('.cal-pill.ev-exam', { hasText: 'E2E exam' }).first().click()
          await page.getByRole('button', { name: 'Remove E2E exam' }).first().click()
        })
      }],
      ['v11 no Teacher page: #/teacher shows the home page and no Teacher link', async () => {
        await go('#/teacher')
        if (await page.getByRole('link', { name: 'Teacher' }).count()) throw new Error('a Teacher link is still shown')
      }],
      ['v10 tour: shown on the first visit, dismissible, not shown again', async () => {
        const fresh = await browser.newContext({ viewport: { width: 1280, height: 900 } })
        const p2 = await fresh.newPage()
        p2.on('pageerror', (e) => problems.pageErrors.push(`tour :: ${e.message}`))
        await p2.goto(`${srv.url}/#/`)
        await p2.getByRole('dialog', { name: 'Welcome to AlgoMetis' }).waitFor({ timeout: 5000 })
        for (let i = 0; i < 3; i++) await p2.getByRole('button', { name: 'Next' }).click()
        await p2.getByRole('button', { name: 'Done' }).click()
        await p2.reload()
        await p2.waitForTimeout(500)
        if (await p2.locator('.tour').count()) throw new Error('the tour came back after Done')
        await p2.evaluate(() => localStorage.removeItem('algometis.tourDone'))
        await p2.reload()
        await p2.locator('.tour').waitFor({ timeout: 5000 })
        await p2.keyboard.press('Escape')
        if (await p2.locator('.tour').count()) throw new Error('Escape did not close the tour')
        await fresh.close()
      }],
    ]
for (const [name, fn] of EXTRA_FLOWS) await step(name, () => fn({ page, go, srv }))

// 7. seeded random clicks over every page
await step(`${clicks} random clicks`, async () => {
  let s = 1234
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648)
  const pages = [...PAGES.map(([, h]) => h), '#/practice/guess', ...(hasV10 ? NEW_PAGES.map(([, h]) => h) : [])]
  let done = 0
  await go(pages[0])
  while (done < clicks) {
    if (done % 25 === 0) await go(pages[Math.floor(rnd() * pages.length)])
    const els = page.locator('main button:visible:not([disabled]), main a[href^="#"]:visible, main [role="tab"]:visible, nav a[href^="#"]:visible')
    const n = await els.count()
    if (!n) {
      await go(pages[Math.floor(rnd() * pages.length)])
      continue
    }
    await els.nth(Math.floor(rnd() * n)).click({ timeout: 1500 }).catch(() => {})
    done++
    if (done % 10 === 0) await checkBoundary(`random click ${done}`)
  }
})

// 8. accessibility scan
const a11y = {}
const axeSrc = axePath && fs.existsSync(axePath) ? fs.readFileSync(axePath, 'utf8') : null
// axe is injected as an inline script, which our CSP (correctly) blocks: scan in a CSP-bypassing context.
const a11yCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, bypassCSP: true })
const a11yPage = await a11yCtx.newPage()
for (const [name, hash] of [...PAGES, ['practice-guess', '#/practice/guess'], ...(hasV10 ? NEW_PAGES : [])]) {
  const page = a11yPage
  await page.goto(`${srv.url}/${hash}`)
  await settle(page)
  const builtIn = await page.evaluate(() => {
    const issues = []
    if (document.querySelectorAll('h1').length !== 1) issues.push(`h1 count = ${document.querySelectorAll('h1').length}`)
    if (!document.documentElement.lang) issues.push('html has no lang')
    for (const b of document.querySelectorAll('button')) if (!(b.innerText.trim() || b.getAttribute('aria-label') || b.getAttribute('title'))) issues.push(`button without a name: ${b.outerHTML.slice(0, 80)}`)
    for (const i of document.querySelectorAll('img')) if (!i.hasAttribute('alt')) issues.push('img without alt')
    for (const f of document.querySelectorAll('input:not([type=hidden]), textarea, select')) {
      const named = f.getAttribute('aria-label') || f.getAttribute('aria-labelledby') || f.getAttribute('placeholder') || (f.id && document.querySelector(`label[for="${f.id}"]`)) || f.closest('label')
      if (!named) issues.push(`form field without a label: ${f.outerHTML.slice(0, 80)}`)
    }
    return issues
  })
  let axe = null
  if (axeSrc) {
    await page.addScriptTag({ content: axeSrc })
    axe = await page.evaluate(async () => {
      const r = await window.axe.run(document, { resultTypes: ['violations'] })
      return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length }))
    })
  }
  a11y[name] = { builtIn, axe }
}

await browser.close()
await srv.stop()
const axeTotals = {}
for (const r of Object.values(a11y)) for (const v of r.axe || []) axeTotals[`${v.impact}:${v.id}`] = (axeTotals[`${v.impact}:${v.id}`] || 0) + v.nodes
const report = {
  date: new Date().toISOString(),
  dir,
  steps: { total: steps.length, ok: steps.filter((s) => s.ok).length, failed: steps.filter((s) => !s.ok) },
  cspViolations: problems.csp.length,
  pageErrors: problems.pageErrors,
  consoleErrors: problems.consoleErrors,
  errorBoundaries: problems.boundary,
  csp: problems.csp,
  a11y,
  axeTotals,
  axeUsed: !!axeSrc,
}
fs.mkdirSync(path.dirname(path.resolve(ROOT, out)), { recursive: true })
fs.writeFileSync(path.resolve(ROOT, out), JSON.stringify(report, null, 2) + '\n')
console.log(`\nsteps ok ${report.steps.ok}/${report.steps.total} · CSP violations ${report.cspViolations} · page errors ${report.pageErrors.length} · console errors ${report.consoleErrors.length} · error boundaries ${report.errorBoundaries.length}`)
console.log('axe (impact:rule → nodes):', JSON.stringify(axeTotals))
console.log('built-in a11y issues:', JSON.stringify(Object.fromEntries(Object.entries(a11y).map(([k, v]) => [k, v.builtIn.length]))))
process.exit(report.steps.failed.length || report.cspViolations || report.pageErrors.length || report.errorBoundaries.length ? 1 : 0)
