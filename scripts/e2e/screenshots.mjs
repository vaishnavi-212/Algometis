#!/usr/bin/env node
// Pixel comparison of every existing page between a baseline checkout and this tree.
//   node scripts/e2e/screenshots.mjs --base <baselineCheckout> [--cur <checkout>] [--shots <dir>] [--out docs/e2e/screenshots-v9.json]
// Widths 1440/1024/390, dark and light. Both servers run the same way; differences are reported with
// the number of differing pixels and their bounding box so each one can be explained.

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

async function shot(url, width, mode, file) {
  const ctx = await prepareContext(browser, { width, mode })
  const page = await ctx.newPage()
  await page.goto(url)
  await settle(page)
  await page.screenshot({ path: file, fullPage: true })
  await ctx.close()
}

// Compare two PNGs inside the browser (canvas), so no image library is needed.
const cmpPage = await (await browser.newContext()).newPage()
async function compare(fa, fb) {
  const a = fs.readFileSync(fa).toString('base64')
  const b = fs.readFileSync(fb).toString('base64')
  return cmpPage.evaluate(async ({ a, b }) => {
    const load = (s) => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.src = 'data:image/png;base64,' + s })
    const [ia, ib] = await Promise.all([load(a), load(b)])
    const w = Math.max(ia.width, ib.width), h = Math.max(ia.height, ib.height)
    const data = (img) => { const c = new OffscreenCanvas(w, h); const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, w, h).data }
    const da = data(ia), db = data(ib)
    let diff = 0, minX = w, minY = h, maxX = -1, maxY = -1
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = (y * w + x) * 4
      if (da[k] !== db[k] || da[k + 1] !== db[k + 1] || da[k + 2] !== db[k + 2] || da[k + 3] !== db[k + 3]) {
        diff++
        if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y
      }
    }
    return { sizeA: [ia.width, ia.height], sizeB: [ib.width, ib.height], diffPixels: diff, bbox: diff ? [minX, minY, maxX, maxY] : null }
  }, { a, b })
}

const extra = (arg('--pages', '') || '').split(',').filter(Boolean)
const pages = extra.length ? PAGES.filter(([n]) => extra.includes(n)) : PAGES
for (const [name, hash] of pages)
  for (const width of widths)
    for (const mode of modes) {
      const fa = path.join(shots, `${name}-${width}-${mode}-base.png`)
      const fb = path.join(shots, `${name}-${width}-${mode}-cur.png`)
      await shot(`${A.url}/${hash}`, width, mode, fa)
      await shot(`${B.url}/${hash}`, width, mode, fb)
      const r = { page: name, width, mode, ...(await compare(fa, fb)) }
      report.results.push(r)
      console.log(`${name.padEnd(20)} ${String(width).padEnd(5)} ${mode.padEnd(6)} ${r.diffPixels === 0 ? 'identical' : `${r.diffPixels} px differ, bbox ${JSON.stringify(r.bbox)}, sizes ${JSON.stringify(r.sizeA)} vs ${JSON.stringify(r.sizeB)}`}`)
    }
await browser.close()
await A.stop()
await B.stop()
report.identical = report.results.filter((r) => r.diffPixels === 0).length
report.total = report.results.length
report.shots = shots
fs.mkdirSync(path.dirname(path.resolve(ROOT, out)), { recursive: true })
fs.writeFileSync(path.resolve(ROOT, out), JSON.stringify(report, null, 2) + '\n')
console.log(`\n${report.identical}/${report.total} identical. Screenshots in ${shots}. Report: ${out}`)
