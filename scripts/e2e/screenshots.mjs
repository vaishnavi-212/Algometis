#!/usr/bin/env node
// Pixel comparison of every existing page between a baseline checkout and this tree.
//   node scripts/e2e/screenshots.mjs --base <baselineCheckout> [--cur <checkout>] [--shots <dir>] [--out docs/e2e/screenshots-v9.json]
// Widths 1440/1024/390, dark and light. Both servers run the same way; differences are reported with
// the number of differing pixels and their bounding box so each one can be explained.
// v10: each result also has `belowNav`: the same comparison below each page's own navigation bar and within
// the viewport width, so pages can be checked as unchanged when only the nav gained links.
// --reuse compares screenshots already in --shots (pages are still opened to measure the nav).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadPlaywright, startServer, PAGES, prepareContext, settle, arg, ROOT } from './lib.mjs'

const { chromium } = loadPlaywright()
const baseDir = path.resolve(arg('--base', ''))
const curDir = path.resolve(arg('--cur', ROOT))
const shots = path.resolve(arg('--shots', fs.mkdtempSync(path.join(os.tmpdir(), 'shots-'))))
const out = arg('--out', 'docs/e2e/screenshots.json')
const widths = (arg('--widths', '1440,1024,390')).split(',').map(Number)
const modes = (arg('--modes', 'dark,light')).split(',')
fs.mkdirSync(shots, { recursive: true })

const A = await startServer(baseDir)
const B = await startServer(curDir)
const browser = await chromium.launch()
const report = { date: new Date().toISOString(), base: baseDir, cur: curDir, results: [] }

const reuse = process.argv.includes('--reuse')
async function shot(url, width, mode, file) {
  const ctx = await prepareContext(browser, { width, mode })
  const page = await ctx.newPage()
  await page.goto(url)
  await settle(page)
  const navH = await page.evaluate(() => Math.ceil(document.querySelector('.nav')?.getBoundingClientRect().height || 0))
  if (!(reuse && fs.existsSync(file))) await page.screenshot({ path: file, fullPage: true })
  await ctx.close()
  return navH
}

// Compare two PNGs inside the browser (canvas), so no image library is needed.
const cmpPage = await (await browser.newContext()).newPage()
async function compare(fa, fb, crop = null) {
  const a = fs.readFileSync(fa).toString('base64')
  const b = fs.readFileSync(fb).toString('base64')
  return cmpPage.evaluate(async ({ a, b, crop }) => {
    const load = (s) => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.src = 'data:image/png;base64,' + s })
    const [ia, ib] = await Promise.all([load(a), load(b)])
    // crop: { topA, topB, width }: compare from each image's own top offset, within the given width
    const w = crop ? crop.width : Math.max(ia.width, ib.width)
    const h = crop ? Math.max(ia.height - crop.topA, ib.height - crop.topB) : Math.max(ia.height, ib.height)
    const data = (img, top = 0) => { const c = new OffscreenCanvas(w, h); const x = c.getContext('2d'); x.drawImage(img, 0, -top); return x.getImageData(0, 0, w, h).data }
    const da = data(ia, crop ? crop.topA : 0), db = data(ib, crop ? crop.topB : 0)
    let diff = 0, minX = w, minY = h, maxX = -1, maxY = -1
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = (y * w + x) * 4
      if (da[k] !== db[k] || da[k + 1] !== db[k + 1] || da[k + 2] !== db[k + 2] || da[k + 3] !== db[k + 3]) {
        diff++
        if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y
      }
    }
    return { sizeA: [ia.width, ia.height], sizeB: [ib.width, ib.height], diffPixels: diff, bbox: diff ? [minX, minY, maxX, maxY] : null }
  }, { a, b, crop })
}

const extra = (arg('--pages', '') || '').split(',').filter(Boolean)
const pages = extra.length ? PAGES.filter(([n]) => extra.includes(n)) : PAGES
for (const [name, hash] of pages)
  for (const width of widths)
    for (const mode of modes) {
      const fa = path.join(shots, `${name}-${width}-${mode}-base.png`)
      const fb = path.join(shots, `${name}-${width}-${mode}-cur.png`)
      const navA = await shot(`${A.url}/${hash}`, width, mode, fa)
      const navB = await shot(`${B.url}/${hash}`, width, mode, fb)
      const r = { page: name, width, mode, ...(await compare(fa, fb)) }
      const below = await compare(fa, fb, { topA: navA, topB: navB, width })
      r.belowNav = { navHeight: [navA, navB], diffPixels: below.diffPixels, bbox: below.bbox }
      report.results.push(r)
      console.log(`${name.padEnd(20)} ${String(width).padEnd(5)} ${mode.padEnd(6)} ${r.diffPixels === 0 ? 'identical' : `${r.diffPixels} px differ, bbox ${JSON.stringify(r.bbox)}, sizes ${JSON.stringify(r.sizeA)} vs ${JSON.stringify(r.sizeB)}`} | below nav: ${below.diffPixels === 0 ? 'identical' : `${below.diffPixels} px, bbox ${JSON.stringify(below.bbox)}`} (nav ${navA}/${navB})`)
    }
await browser.close()
await A.stop()
await B.stop()
report.identical = report.results.filter((r) => r.diffPixels === 0).length
report.identicalBelowNav = report.results.filter((r) => r.belowNav.diffPixels === 0).length
report.total = report.results.length
report.shots = shots
fs.mkdirSync(path.dirname(path.resolve(ROOT, out)), { recursive: true })
fs.writeFileSync(path.resolve(ROOT, out), JSON.stringify(report, null, 2) + '\n')
console.log(`\n${report.identical}/${report.total} identical; ${report.identicalBelowNav}/${report.total} identical below the navigation bar. Screenshots in ${shots}. Report: ${out}`)
