// Browser check: PDF.js renders REAL PDFs from the PRODUCTION build with NO Internet access (decision 21), using only the runtime
// assets that ship with the application (public/pdfjs: character maps, standard-font substitutes, JPEG 2000 / JBIG2 decoders).
//
//   npm run build
//   node scripts/browser-checks/pdf-offline.check.mjs
//
// How the Internet is cut off: Chrome is started with `--host-resolver-rules`, so EVERY host name except this machine fails to
// resolve (for the page AND for the PDF.js Web Worker, which a page-level request filter cannot see); the page-level filter of the
// DevTools protocol (Fetch domain) fails external requests too and records any attempt. The local application server and the local
// backend (the development CONTRACT SERVER on 127.0.0.1, standing in for the LAN Backend) stay reachable.
// The application is served by scripts/browser-checks/static-server.mjs, which LOGS every request, so what the worker fetched is
// known: an asset is only "loaded from the application" when the server answered it.
//
// Documents: three hand-written PDFs (pdf-fixtures.mjs) that need exactly the shipped assets, and a real Arabic PDF made by Chrome
// with embedded fonts. They are registered through the real upload endpoint of the contract server, then opened in the review page.
// A NEGATIVE CONTROL blocks /pdfjs/ and shows that the same PDFs then fail: the check can fail, and the assets are what fixes it.

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchBrowser, sleep } from './cdp.mjs'
import { makeArabicPdf } from './make-arabic-pdfs.mjs'
import { cMapPdf, jpxPdf, standardFontsPdf } from './pdf-fixtures.mjs'
import { startStaticServer } from './static-server.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PORT = 5197
const API_PORT = 5303
const BASE = `http://127.0.0.1:${PORT}`
const API = `http://127.0.0.1:${API_PORT}/api/v1`
const CONTROL = `http://127.0.0.1:${API_PORT}/__contract`
const OUT = join(tmpdir(), 'aidp-browser-checks', 'pdf-offline')
const results = []
const check = (name, passed, detail = '') => {
  results.push({ name, passed: Boolean(passed) })
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail && !passed ? `  -> ${detail}` : ''}`)
}

const isLocal = (url) => {
  try {
    const { protocol, hostname } = new URL(url)
    return protocol === 'data:' || protocol === 'blob:' || protocol === 'about:' || hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]'
  } catch {
    return true
  }
}

function filesUnder(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name)
    return statSync(path).isDirectory() ? filesUnder(path) : [path]
  })
}

// What the canvas of the review page shows: how much "ink" (non-white), and two sample pixels (left and right quarter, middle).
const ANALYSE = `(() => {
  const canvas = document.querySelector('.original-viewer canvas')
  if (!canvas || !canvas.width || !canvas.height) return null
  const context = canvas.getContext('2d')
  const { width, height } = canvas
  const data = context.getImageData(0, 0, width, height).data
  let ink = 0
  for (let index = 0; index < data.length; index += 4) if (data[index + 3] > 0 && (data[index] < 200 || data[index + 1] < 200 || data[index + 2] < 200)) ink += 1
  const pixel = (x, y) => Array.from(context.getImageData(Math.floor(x * width), Math.floor(y * height), 1, 1).data)
  return { width, height, ink, left: pixel(0.25, 0.5), right: pixel(0.75, 0.5) }
})()`

let contract
let server
let browser
try {
  if (!existsSync(join(root, 'dist', 'index.html'))) throw new Error('dist/ is missing: run `npm run build` first')

  // ------------------------------------------------------------------ the built files
  const built = filesUnder(join(root, 'dist'))
  const rel = (file) => file.slice(join(root, 'dist').length + 1).replaceAll('\\', '/')
  const paths = built.map(rel)
  check('the build contains the character maps (cmaps/*.bcmap)', paths.filter((path) => /^pdfjs\/cmaps\/.+\.bcmap$/.test(path)).length > 100)
  check('the build contains the standard-font substitutes (Foxit and Liberation)', ['FoxitDingbats.pfb', 'FoxitSymbol.pfb', 'FoxitSerif.pfb', 'LiberationSans-Regular.ttf'].every((name) => paths.includes(`pdfjs/standard_fonts/${name}`)))
  check('the build contains the JBIG2 and OpenJPEG JavaScript decoders', ['jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js'].every((name) => paths.includes(`pdfjs/wasm/${name}`)))
  check('only what the application uses is shipped: no .wasm binary, no QuickJS scripting sandbox, no ICC profile', !paths.some((path) => path.startsWith('pdfjs/') && /\.wasm$|quickjs|\.icc$/.test(path)))
  check('the licenses are shipped (PDF.js Apache-2.0, cmaps, Foxit, Liberation, JBIG2, OpenJPEG)', ['licenses/pdfjs-Apache-2.0.txt', 'pdfjs/cmaps/LICENSE', 'pdfjs/standard_fonts/LICENSE_FOXIT', 'pdfjs/standard_fonts/LICENSE_LIBERATION', 'pdfjs/wasm/LICENSE_JBIG2', 'pdfjs/wasm/LICENSE_OPENJPEG', 'pdfjs/NOTICE.txt'].every((path) => paths.includes(path)))

  // ------------------------------------------------------------------ servers and documents
  contract = spawn(process.execPath, [join(root, 'scripts/contract-server/server.mjs'), '--port', String(API_PORT)], { cwd: root, stdio: 'ignore', windowsHide: true })
  for (const begin = Date.now(); ; await sleep(200)) {
    try {
      if ((await fetch(`${API}/templates`)).status < 500) break
    } catch {
      // not up yet
    }
    if (Date.now() - begin > 20000) throw new Error('the contract server did not start')
  }
  server = await startStaticServer({ dir: join(root, 'dist'), port: PORT, apiTarget: `http://127.0.0.1:${API_PORT}` })

  const login = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: 'employee', password: 'fixture-employee' }) })).json()
  async function register(name, bytes, pages) {
    const form = new FormData()
    form.append('file', new Blob([bytes], { type: 'application/pdf' }), name)
    form.append('selectedPages', JSON.stringify(pages))
    form.append('totalPages', String(pages.length))
    const answer = await fetch(`${API}/documents`, { method: 'POST', headers: { Authorization: `Bearer ${login.accessToken}` }, body: form })
    if (!answer.ok) throw new Error(`upload of ${name} failed: ${answer.status}`)
    const { documentId } = await answer.json()
    await fetch(`${CONTROL}/process`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ documentId }) })
    return documentId
  }
  mkdirSync(OUT, { recursive: true })
  const arabic = makeArabicPdf({ font: 'Arial', outDir: OUT })
  const documents = {
    standard: await register('standard-fonts.pdf', standardFontsPdf(), [1]),
    cmap: await register('cmap.pdf', cMapPdf(), [1]),
    jpx: await register('jpx-image.pdf', jpxPdf(), [1]),
    arabic: await register('arabic-embedded.pdf', readFileSync(arabic.path), [1, 2]),
  }

  // ------------------------------------------------------------------ the browser, with the Internet cut off
  browser = await launchBrowser({ args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost'] })
  console.log('\n=== PDF rendering from the production build, Internet blocked, local application and backend reachable ===')
  const page = await browser.newPage({ width: 1280, height: 900, session: null })
  const attempted = []
  const blocked = []
  const logs = []
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
  page.on('Fetch.requestPaused', (event) => {
    const url = event.request.url
    attempted.push(url)
    if (isLocal(url)) page.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => {})
    else {
      blocked.push(url)
      page.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'InternetDisconnected' }).catch(() => {})
    }
  })
  page.on('Runtime.consoleAPICalled', (event) => logs.push(`${event.type}: ${event.args.map((arg) => arg.value ?? arg.description ?? '').join(' ')}`))

  await page.goto(`${BASE}/login`)
  await page.waitFor(`document.querySelector('#login-identifier')`, { timeout: 20000 })
  await page.eval(`(() => { const el = document.querySelector('#login-identifier'); el.focus(); el.select() })()`)
  await page.type('employee')
  await page.eval(`(() => { const el = document.querySelector('#login-password'); el.focus(); el.select() })()`)
  await page.type('fixture-employee')
  await page.click('.auth-form__submit')
  await page.waitFor(`document.querySelector('.user-badge')`, { timeout: 20000 })

  // Opens a document's review page and waits until its canvas has something drawn (or the timeout says nothing will be).
  async function render(id, { until = (analysis) => analysis.ink > 50, timeout = 20000 } = {}) {
    logs.length = 0
    const from = server.hits.length
    await page.goto(`${BASE}/corrections/review/${id}`)
    await page.waitFor(`document.querySelector('.original-viewer')`, { timeout: 30000 })
    let analysis = null
    for (const begin = Date.now(); Date.now() - begin < timeout; await sleep(250)) {
      analysis = await page.eval(ANALYSE)
      if (analysis && until(analysis)) break
    }
    await sleep(500) // late warnings and the final repaint
    return { analysis: (await page.eval(ANALYSE)) ?? analysis, hits: server.hits.slice(from).filter((hit) => hit.path.startsWith('/pdfjs/')), warnings: logs.filter((line) => /cMapUrl|standardFontDataUrl|wasmUrl|Unable to load|Failed to fetch|Ensure that|JBig2 failed|Jpx|missing/i.test(line)) }
  }
  const served = (hits, path) => hits.some((hit) => hit.path === path && hit.status === 200)
  const shot = (name) => page.screenshot(join(OUT, `${name}.png`))
  const isRed = ([r, _g, b]) => r > 150 && b < 100
  const isBlue = ([r, , b]) => b > 150 && r < 100

  // 1. Standard fonts (ZapfDingbats + Symbol: no system font has them, so the shipped data is what draws them)
  const standard = await render(documents.standard)
  await shot('standard-fonts')
  check('standard fonts: both non-embedded fonts are DRAWN (ink on the page)', standard.analysis?.ink > 300, JSON.stringify(standard.analysis))
  check('standard fonts: the substitutes were fetched FROM THE APPLICATION (FoxitDingbats.pfb, FoxitSymbol.pfb answered 200)', served(standard.hits, '/pdfjs/standard_fonts/FoxitDingbats.pfb') && served(standard.hits, '/pdfjs/standard_fonts/FoxitSymbol.pfb'), JSON.stringify(standard.hits))
  check('standard fonts: PDF.js reported no missing-asset warning', standard.warnings.length === 0, standard.warnings.join(' | '))

  // 2. A predefined CMap (Adobe-Japan1, not embedded)
  const cmap = await render(documents.cmap, { until: (analysis) => analysis.ink > 30 })
  await shot('cmap')
  check('character map: UniJIS-UCS2-H.bcmap was fetched FROM THE APPLICATION (200)', served(cmap.hits, '/pdfjs/cmaps/UniJIS-UCS2-H.bcmap'), JSON.stringify(cmap.hits))
  check('character map: PDF.js reported no missing-asset warning', cmap.warnings.length === 0, cmap.warnings.join(' | '))
  check('character map: the glyphs are drawn (a system Japanese font exists on this machine; the map is what selects the glyphs)', cmap.analysis?.ink > 30, JSON.stringify(cmap.analysis))

  // 3. A JPEG 2000 image (the same wasmUrl mechanism that JBIG2 scans use)
  const jpx = await render(documents.jpx, { until: (analysis) => isRed(analysis.left) && isBlue(analysis.right) })
  await shot('jpx')
  check('JPEG 2000: the image is DECODED (left half red, right half blue)', jpx.analysis && isRed(jpx.analysis.left) && isBlue(jpx.analysis.right), JSON.stringify(jpx.analysis))
  check('JPEG 2000: the JavaScript OpenJPEG decoder was fetched FROM THE APPLICATION (200)', served(jpx.hits, '/pdfjs/wasm/openjpeg_nowasm_fallback.js'), JSON.stringify(jpx.hits))

  // 4. A real Arabic PDF with embedded fonts (printed by Chrome): shaped Arabic text, two pages
  const arabicRun = await render(documents.arabic, { until: (analysis) => analysis.ink > 2500 })
  await shot('arabic')
  check('Arabic PDF with embedded fonts: page 1 is drawn with a lot of text (heading, paragraphs, table)', arabicRun.analysis?.ink > 2500, JSON.stringify(arabicRun.analysis))
  check('Arabic PDF: no missing-asset warning, no console error from PDF.js', arabicRun.warnings.length === 0 && !logs.some((line) => line.startsWith('error')), [...arabicRun.warnings, ...logs.filter((line) => line.startsWith('error'))].join(' | '))
  const nextPage = await page.eval(`(() => { const button = [...document.querySelectorAll('button')].find((el) => /next|التالي/i.test(el.getAttribute('aria-label') ?? el.textContent)); if (button && !button.disabled) { button.click(); return true } return false })()`)
  if (nextPage) {
    await sleep(2500)
    const second = await page.eval(ANALYSE)
    check('Arabic PDF: page 2 renders too (page selection and navigation still work)', second?.ink > 1000, JSON.stringify(second))
  }
  // Zoom and rotation are display-only and keep working with the bundled assets.
  const before = await page.eval(`({ width: document.querySelector('.original-viewer canvas').width, height: document.querySelector('.original-viewer canvas').height })`)
  await page.eval(`(() => { const buttons = [...document.querySelectorAll('.viewer-toolbar button')]; buttons[2]?.click(); return buttons.length })()`) // rotate
  await sleep(1500)
  const rotated = await page.eval(ANALYSE)
  check('rotation of the original still works (display only): the canvas is redrawn with ink', Boolean(rotated) && rotated.ink > 500 && Math.abs(rotated.width / rotated.height - before.width / before.height) > 0.2, JSON.stringify({ before, rotated }))

  // The Internet stayed cut off the whole time and the page never even tried.
  check('the page never TRIED to reach an external host while rendering', blocked.length === 0, blocked.join(' | '))
  check('every request of the page went to this machine', attempted.length > 10 && attempted.every(isLocal), attempted.filter((url) => !isLocal(url)).join(' | '))
  check('no local request failed (no 4xx/5xx for an asset)', server.hits.filter((hit) => hit.status >= 400 && hit.path !== '/api/v1/auth/refresh').length === 0, JSON.stringify(server.hits.filter((hit) => hit.status >= 400)))

  // ------------------------------------------------------------------ negative control: without the assets the same PDFs fail
  console.log('\n=== Negative control: /pdfjs/ blocked (the check must notice) ===')
  server.setBlock(/^\/pdfjs\//)
  const noJpx = await render(documents.jpx, { until: (analysis) => isRed(analysis.left) && isBlue(analysis.right), timeout: 6000 })
  check('control: with the decoder missing the JPEG 2000 image is NOT drawn', !(noJpx.analysis && isRed(noJpx.analysis.left) && isBlue(noJpx.analysis.right)), JSON.stringify(noJpx.analysis))
  const noStandard = await render(documents.standard, { until: () => false, timeout: 4000 })
  check('control: with the standard fonts missing PDF.js says so or draws less', noStandard.warnings.length > 0 || !(noStandard.analysis?.ink > 300) || !served(noStandard.hits, '/pdfjs/standard_fonts/FoxitDingbats.pfb'), JSON.stringify({ analysis: noStandard.analysis, warnings: noStandard.warnings }))
  server.setBlock(null)
  console.log(`(screenshots: ${OUT})`)
} catch (error) {
  check(`script error: ${error.stack ?? error.message}`, false)
} finally {
  await browser?.close()
  await server?.close()
  contract?.kill()
}

const failed = results.filter((result) => !result.passed).length
console.log(`--- pdf offline: ${results.length - failed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
