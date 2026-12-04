// Browser check (Decisions 52 and 53): multi-page document capture with the camera, through the INSTITUTIONAL CAPTURE STATION, in a
// REAL Chrome/Edge, on the PRODUCTION build.
//
//   npm run build
//   node scripts/browser-checks/camera-capture.check.mjs
//
// THE CAMERA IS SIMULATED. Chrome is started with --use-fake-device-for-media-stream and --use-fake-ui-for-media-stream and is fed
// a generated video file (a page with text lines lying in perspective on a dark desk). Everything AFTER the camera is real: the
// browser's getUserMedia / MediaStream / <video> / Canvas / createImageBitmap, the bundled pdf-lib, PDF.js reading and DRAWING the
// result, the station, and the development contract server playing the local Backend (the PROPOSED contract; it is NOT the
// Backend). A pass here is NOT a test with a physical camera or a phone: those are in the manual acceptance checklists
// (docs/decision-52-camera-capture.md, docs/decision-53-capture-stations.md).
//
// The page is served by scripts/browser-checks/static-server.mjs under the same strict Content-Security-Policy as csp.check.mjs
// (object-src 'none' included), and every request to a host other than this machine is failed as "Internet disconnected".
//
// What it checks: Decision 53 — the desktop upload page has no camera; the station enrolls with the Admin's one-time code, the
// assigned employee signs in, the station shows device / connection / employee. Decision 52 — camera start, live outline,
// capture, automatic boundary detection on a real frame, keyboard corner adjustment, rotation; the camera RELEASED when the editor
// opens, in the review and when the dialog closes; three pages, reorder, delete (with confirmation), retake, edit; the discard
// confirmation; the local PDF (page count read back by PDF.js, page selection) and its CANVAS preview under the strict CSP with
// zero violations; NOTHING sent before "Submit for processing"; one submission, owned by the employee on the server; the document
// cleared after the acknowledgement; mobile layout and RTL; and the error screens for a refused permission, a camera in use, no
// camera, a disconnected camera and an insecure (plain HTTP, non-localhost) address.

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchBrowser, sleep } from './cdp.mjs'
import { startStaticServer } from './static-server.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PORT = 5197
const API_PORT = 5307
const BASE = `http://localhost:${PORT}`
const API = `http://127.0.0.1:${API_PORT}/api/v1`
const INSECURE_HOST = 'aidp-lan.test'
const OUT = join(tmpdir(), 'aidp-browser-checks', 'camera')

// The same strict policy as csp.check.mjs (kept in step by hand: importing that script would run it).
const STRICT_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  "connect-src 'self' blob:",
  "worker-src 'self' blob:",
  "manifest-src 'self'", // Batch 2: the PWA manifest (without it default-src 'none' blocks it)
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

const results = []
const check = (name, passed, detail = '') => {
  results.push({ name, passed: Boolean(passed) })
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail && !passed ? `  -> ${detail}` : ''}`)
}

// ------------------------------------------------------------------ a synthetic "camera": Y4M video of a page on a desk

function writeDocumentVideo(path, width = 1280, height = 720) {
  // A portrait page (taller than wide), tilted and in perspective.
  const quad = [
    [450, 60],
    [850, 95],
    [835, 680],
    [415, 650],
  ]
  // Inverse bilinear is enough for a test picture: map (x, y) to page (u, v) by solving the quad as two triangles via a homography.
  const solve = (from, to) => {
    const a = []
    const b = []
    for (let i = 0; i < 4; i += 1) {
      const [x, y] = from[i]
      const [u, v] = to[i]
      a.push([x, y, 1, 0, 0, 0, -u * x, -u * y])
      b.push(u)
      a.push([0, 0, 0, x, y, 1, -v * x, -v * y])
      b.push(v)
    }
    for (let c = 0; c < 8; c += 1) {
      let p = c
      for (let r = c + 1; r < 8; r += 1) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r
      ;[a[c], a[p]] = [a[p], a[c]]
      ;[b[c], b[p]] = [b[p], b[c]]
      for (let r = c + 1; r < 8; r += 1) {
        const f = a[r][c] / a[c][c]
        for (let k = c; k < 8; k += 1) a[r][k] -= f * a[c][k]
        b[r] -= f * b[c]
      }
    }
    const h = new Array(8).fill(0)
    for (let r = 7; r >= 0; r -= 1) {
      let s = b[r]
      for (let k = r + 1; k < 8; k += 1) s -= a[r][k] * h[k]
      h[r] = s / a[r][r]
    }
    return [...h, 1]
  }
  const h = solve(quad, [[0, 0], [1, 0], [1, 1], [0, 1]])
  const luma = Buffer.alloc(width * height)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const w = h[6] * x + h[7] * y + h[8]
      const u = (h[0] * x + h[1] * y + h[2]) / w
      const v = (h[3] * x + h[4] * y + h[5]) / w
      let value = 45 + ((x * 7 + y * 3) % 11) // a dark, slightly textured desk
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
        const line = v > 0.1 && v < 0.9 && Math.floor(v * 60) % 3 === 0 && u > 0.08 && u < 0.92 && Math.floor(u * 40) % 7 !== 6
        value = line ? 40 : 232
      }
      luma[y * width + x] = value
    }
  }
  const chroma = Buffer.alloc((width / 2) * (height / 2), 128)
  const frame = Buffer.concat([Buffer.from('FRAME\n'), luma, chroma, chroma])
  writeFileSync(path, Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F30:1 Ip A1:1 C420jpeg\n`), frame, frame]))
  return { quad: quad.map(([x, y]) => ({ x: x / width, y: y / height })) }
}

// ------------------------------------------------------------------ helpers

const isLocal = (url) => {
  try {
    const { protocol, hostname } = new URL(url)
    return ['data:', 'blob:', 'about:'].includes(protocol) || ['localhost', '127.0.0.1', '[::1]', INSECURE_HOST].includes(hostname)
  } catch {
    return true
  }
}

// The Admin's part, done directly against the contract server: an institutional device (optionally assigned: metadata only) and its
// one-time code.
async function issueCode(assignedEmployeeId, label) {
  const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: 'admin', password: 'fixture-admin' }) })
  const { accessToken } = await login.json()
  const answer = await fetch(`${API}/capture-devices`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ assignedEmployeeId, label }) })
  return (await answer.json()).enrollment.code
}

const typeInto = async (page, selector, text) => {
  await page.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select() })()`)
  await page.type(text)
}

// Opens the station on `base` and brings it to the signed-in workspace: enrolls with `code` when the device is not enrolled
// yet, signs in when there is no capture session (the tabs of this browser share the station's cookies, like one phone).
async function openStation(page, base, { code, identifier = 'employee', password = 'fixture-employee' }) {
  await page.goto(`${base}/capture-station`)
  await page.waitFor(`document.querySelector('#station-enroll-code, #station-identifier, .station-capture-button, .station-document')`, { timeout: 20000 })
  if (await page.eval(`Boolean(document.querySelector('#station-enroll-code'))`)) {
    await typeInto(page, '#station-enroll-code', code)
    await page.click('.auth-form__submit')
    await page.waitFor(`document.querySelector('#station-identifier')`, { timeout: 20000 })
  }
  if (await page.eval(`Boolean(document.querySelector('#station-identifier'))`)) {
    await typeInto(page, '#station-identifier', identifier)
    await typeInto(page, '#station-password', password)
    await page.click('.auth-form__submit')
  }
  await page.waitFor(`document.querySelector('.station-capture-button:not([disabled])')`, { timeout: 20000 })
}

const cameraReady = `document.querySelector('.capture-shutter') && !document.querySelector('.capture-shutter').disabled && document.querySelector('.capture-camera__video')?.readyState >= 2`

async function openCapture(page) {
  await page.click('.station-capture-button')
  await page.waitFor(`document.querySelector('dialog.capture-dialog[open]')`, { timeout: 20000 })
}

// Captures one page and accepts it. Returns what the editor showed.
async function captureAndAccept(page, { rotate = false } = {}) {
  await page.waitFor(cameraReady, { timeout: 20000 })
  await page.eval(`window.__lastTrack = document.querySelector('.capture-camera__video').srcObject.getVideoTracks()[0]`)
  await page.click('.capture-shutter')
  await page.waitFor(`document.querySelector('.page-editor')`, { timeout: 20000 })
  const info = await page.eval(`({
    notice: document.querySelector('.page-editor__notice')?.className ?? '',
    trackEnded: window.__lastTrack.readyState === 'ended',
  })`)
  if (rotate) {
    await page.eval(`[...document.querySelectorAll('.page-editor__tab')][1].click()`)
    await page.waitFor(`document.querySelector('.page-editor__canvas')`, { timeout: 20000 })
    await page.eval(`[...document.querySelectorAll('.page-editor__panel:not([hidden]) .button')].find((b) => b.textContent.includes('تدوير لليمين')).click()`)
    await sleep(400)
  }
  await page.eval(`document.querySelector('.page-editor__actions .button--primary').click()`)
  // Batch 1: a saved page is CHECKED (policy, validation, quality: the contract server's default answers accept it) before it joins the pages.
  await page.waitFor(`!document.querySelector('.page-editor') && !document.querySelector('.page-check')`, { timeout: 30000 })
  return info
}

// ------------------------------------------------------------------ run

let contract
let server
let browser
try {
  if (!existsSync(join(root, 'dist', 'index.html'))) throw new Error('dist/ is missing: run `npm run build` first')
  mkdirSync(OUT, { recursive: true })
  const video = join(OUT, 'document-on-desk.y4m')
  const truth = writeDocumentVideo(video)

  contract = spawn(process.execPath, [join(root, 'scripts/contract-server/server.mjs'), '--port', String(API_PORT)], { cwd: root, stdio: 'ignore', windowsHide: true })
  for (const begin = Date.now(); ; await sleep(200)) {
    try {
      if ((await fetch(`${API}/templates`)).status < 500) break
    } catch {
      // not up yet
    }
    if (Date.now() - begin > 20000) throw new Error('the contract server did not start')
  }
  server = await startStaticServer({ dir: join(root, 'dist'), port: PORT, apiTarget: `http://127.0.0.1:${API_PORT}`, headers: { 'Content-Security-Policy': STRICT_CSP } })

  browser = await launchBrowser({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${video}`, `--host-resolver-rules=MAP ${INSECURE_HOST} 127.0.0.1`],
  })
  console.log('\n=== Decisions 52 + 53: camera capture at the capture station (SIMULATED camera, production build, strict CSP, Internet blocked) ===')

  const page = await browser.newPage({ width: 1280, height: 900, session: null })
  const blocked = []
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
  page.on('Fetch.requestPaused', (event) => {
    if (isLocal(event.request.url)) page.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => {})
    else {
      blocked.push(event.request.url)
      page.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'InternetDisconnected' }).catch(() => {})
    }
  })
  await page.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__cspViolations = []; document.addEventListener('securitypolicyviolation', (e) => window.__cspViolations.push(e.violatedDirective + ' ' + e.blockedURI))`,
  })

  // ---- Decision 53: the desktop upload page has no camera
  await page.goto(`${BASE}/login`)
  await page.waitFor(`document.querySelector('#login-identifier')`, { timeout: 20000 })
  await typeInto(page, '#login-identifier', 'employee')
  await typeInto(page, '#login-password', 'fixture-employee')
  await page.click('.auth-form__submit')
  await page.waitFor(`document.querySelector('.user-badge')`, { timeout: 20000 })
  await page.goto(`${BASE}/upload`)
  await page.waitFor(`document.querySelector('.dropzone')`, { timeout: 20000 })
  check('Decision 53: the desktop upload page offers file upload and NO camera action', (await page.eval(`!document.querySelector('.dropzone__capture') && [...document.querySelectorAll('.dropzone .button')].some((b) => b.textContent.includes('تصفح الملفات'))`)))

  // ---- the station: enrollment and the employee's restricted session
  const code = await issueCode('usr-employee-1', 'هاتف الاستقبال')
  const submissions = () => server.hits.filter((hit) => hit.method === 'POST' && /\/api\/v1\/(capture-station\/)?documents$/.test(hit.path)).length
  await openStation(page, BASE, { code })
  check('the station is a separate Arabic RTL application (no desktop sidebar)', await page.eval(`document.documentElement.dir === 'rtl' && !document.querySelector('.sidebar') && Boolean(document.querySelector('.station-header'))`))
  const header = await page.eval(`document.querySelector('.station-header').textContent`)
  check('the header shows the authorized device, the local-server connection and the employee', header.includes('جهاز معتمد') && header.includes('هاتف الاستقبال') && header.includes('متصل بالخادم المحلي') && header.includes('موظف تجريبي'), header)

  // ---- the camera
  await openCapture(page)
  await page.waitFor(cameraReady, { timeout: 20000 })
  const stream = await page.eval(`(() => { const v = document.querySelector('.capture-camera__video'); const t = v.srcObject.getVideoTracks(); return { tracks: t.length, live: t[0].readyState, width: v.videoWidth, height: v.videoHeight } })()`)
  check('the camera starts: one live video track shown in the preview', stream.tracks === 1 && stream.live === 'live' && stream.width > 0, JSON.stringify(stream))
  check('the preview keeps the picture unmirrored (dir="ltr" frame) inside the RTL dialog', await page.eval(`getComputedStyle(document.querySelector('.capture-dialog')).direction === 'rtl' && document.querySelector('.capture-camera__frame').getAttribute('dir') === 'ltr'`))
  const outlined = await page.waitFor(`document.querySelector('.capture-camera__outline polygon')`, { timeout: 8000 }).then(() => true, () => false)
  check('the live preview outlines the detected document', outlined)

  // ---- page 1: detection, keyboard adjustment, release of the camera while editing
  await page.eval(`window.__lastTrack = document.querySelector('.capture-camera__video').srcObject.getVideoTracks()[0]`)
  await page.click('.capture-shutter')
  await page.waitFor(`document.querySelector('.page-editor')`, { timeout: 20000 })
  const detected = await page.eval(`document.querySelector('.page-editor__notice')?.className.includes('detected') && !document.querySelector('.page-editor__notice').className.includes('notDetected')`)
  const handles = await page.eval(`[...document.querySelectorAll('.corner-editor__handle')].map((h) => ({ x: parseFloat(h.style.left) / 100, y: parseFloat(h.style.top) / 100 }))`)
  const error = Math.max(...handles.map((point, index) => Math.hypot(point.x - truth.quad[index].x, point.y - truth.quad[index].y)))
  check('automatic boundary detection finds the page in a real captured frame (corners within 4 % of the truth)', detected && error < 0.04, `detected=${detected} maxError=${error.toFixed(3)} ${JSON.stringify(handles)}`)
  check('the camera is RELEASED while the page is edited (the track has ended)', await page.eval(`window.__lastTrack.readyState === 'ended'`))
  const before = await page.eval(`document.querySelector('.corner-editor__handle').style.left`)
  await page.eval(`document.querySelector('.corner-editor__handle').focus()`)
  await page.key('ArrowRight', { shift: true, code: 'ArrowRight', vk: 39 })
  const after = await page.eval(`document.querySelector('.corner-editor__handle').style.left`)
  check('a corner can be moved with the keyboard (arrow keys)', parseFloat(after) > parseFloat(before), `${before} -> ${after}`)
  await page.eval(`[...document.querySelectorAll('.page-editor__tab')][1].click()`)
  await page.waitFor(`document.querySelector('.page-editor__canvas')`, { timeout: 20000 })
  const preview = await page.eval(`(() => { const c = document.querySelector('.page-editor__canvas'); return { w: c.width, h: c.height } })()`)
  check('the corrected preview is rendered (perspective removed: an upright portrait page)', preview.h > preview.w, JSON.stringify(preview))
  await page.eval(`document.querySelector('.page-editor__actions .button--primary').click()`)
  await page.waitFor(`!document.querySelector('.page-editor') && document.querySelector('.capture-shutter')`, { timeout: 30000 })
  check('after accepting, the camera is ready for the next page and the count shows 1', (await page.eval(`document.querySelector('.capture-dialog__count').textContent`)).includes('1'))

  // ---- pages 2 and 3 (page 3 rotated)
  await captureAndAccept(page)
  const third = await captureAndAccept(page, { rotate: true })
  check('three pages captured in one session', (await page.eval(`document.querySelector('.capture-dialog__count').textContent`)).includes('3'))
  check('the camera was released for every edit', third.trackEnded)

  // ---- review: reorder, delete, retake, edit
  await page.waitFor(cameraReady, { timeout: 20000 })
  await page.eval(`window.__cameraTrack = document.querySelector('.capture-camera__video').srcObject.getVideoTracks()[0]`)
  await page.eval(`[...document.querySelectorAll('.capture-camera__controls .button')].find((b) => b.textContent.includes('عرض الصفحات')).click()`)
  await page.waitFor(`document.querySelectorAll('.capture-thumbs__button').length === 3`, { timeout: 10000 })
  check('the camera is released in the page review', await page.eval(`window.__cameraTrack.readyState === 'ended' && !document.querySelector('video')`))
  const thumbs = () => page.eval(`[...document.querySelectorAll('.capture-thumbs__button img')].map((img) => img.src)`)
  const original = await thumbs()
  const landscape = await page.eval(`(() => { const imgs = [...document.querySelectorAll('.capture-thumbs__button img')]; return imgs.map((i) => i.naturalWidth > i.naturalHeight) })()`)
  check('the rotated page is landscape, the others portrait', JSON.stringify(landscape) === '[false,false,true]', JSON.stringify(landscape))
  await page.eval(`document.querySelectorAll('.capture-thumbs__button')[2].click()`)
  await page.eval(`[...document.querySelectorAll('.capture-review__page-actions .button')].find((b) => b.textContent.includes('تقديم')).click()`)
  await sleep(200)
  const reordered = await thumbs()
  check('reordering: page 3 moved before page 2', reordered[1] === original[2] && reordered[2] === original[1])
  await page.eval(`document.querySelectorAll('.capture-thumbs__button')[0].click()`)
  await page.eval(`[...document.querySelectorAll('.capture-review__page-actions .button')].find((b) => b.textContent.includes('حذف')).click()`)
  await page.waitFor(`document.querySelectorAll('dialog[open]').length === 2`, { timeout: 5000 })
  check('deleting asks for confirmation first', (await page.eval(`document.querySelector('.confirm-dialog[open]')?.textContent ?? ''`)).includes('حذف الصفحة'))
  await page.key('Escape', { code: 'Escape', vk: 27 })
  await page.waitFor(`document.querySelectorAll('dialog[open]').length === 1`, { timeout: 5000 })
  await sleep(200)
  check('Escape on the delete confirmation closes only that confirmation (no discard question, the page stays)', await page.eval(`document.querySelectorAll('dialog[open]').length === 1 && document.querySelectorAll('.capture-thumbs__button').length === 3`))
  await page.eval(`[...document.querySelectorAll('.capture-review__page-actions .button')].find((b) => b.textContent.includes('حذف')).click()`)
  await page.waitFor(`document.querySelectorAll('dialog[open]').length === 2`, { timeout: 5000 })
  await page.eval(`document.querySelector('.confirm-dialog[open] button[type=submit]').click()`)
  await page.waitFor(`document.querySelectorAll('.capture-thumbs__button').length === 2`, { timeout: 5000 })
  check('the page is deleted and the others keep their order', JSON.stringify(await thumbs()) === JSON.stringify([reordered[1], reordered[2]]))

  const beforeRetake = await thumbs()
  await page.eval(`document.querySelectorAll('.capture-thumbs__button')[1].click()`)
  await page.eval(`[...document.querySelectorAll('.capture-review__page-actions .button')].find((b) => b.textContent.includes('إعادة الالتقاط')).click()`)
  await page.waitFor(`document.querySelector('.capture-camera__banner')`, { timeout: 10000 })
  check('retake opens the camera for that page (banner names page 2)', (await page.eval(`document.querySelector('.capture-camera__banner').textContent`)).includes('2'))
  await captureAndAccept(page)
  await page.waitFor(`document.querySelectorAll('.capture-thumbs__button').length === 2`, { timeout: 10000 })
  const afterRetake = await thumbs()
  check('the retaken page replaces page 2 in place; page 1 is untouched', afterRetake[0] === beforeRetake[0] && afterRetake[1] !== beforeRetake[1])

  await page.eval(`[...document.querySelectorAll('.capture-review__page-actions .button')].find((b) => b.textContent.includes('تعديل')).click()`)
  await page.waitFor(`document.querySelector('.page-editor')`, { timeout: 10000 })
  await page.eval(`[...document.querySelectorAll('.page-editor__actions .button')].find((b) => b.textContent.includes('العودة إلى الصفحات')).click()`)
  await page.waitFor(`document.querySelectorAll('.capture-thumbs__button').length === 2`, { timeout: 10000 })
  check('a page can be opened again for editing and left without changes', JSON.stringify(await thumbs()) === JSON.stringify(afterRetake))

  // ---- protection against losing the pages
  await page.key('Escape', { code: 'Escape', vk: 27 })
  await page.waitFor(`document.querySelectorAll('dialog[open]').length === 2`, { timeout: 5000 })
  check('Escape with captured pages asks before discarding them', (await page.eval(`document.querySelector('.confirm-dialog[open]').textContent`)).includes('تجاهل الصفحات'))
  await page.eval(`[...document.querySelectorAll('.confirm-dialog[open] button')].find((b) => b.type === 'button').click()`)
  await sleep(200)
  check('cancelling keeps the dialog and the pages', (await page.eval(`document.querySelectorAll('.capture-thumbs__button').length`)) === 2)

  // ---- mobile layout
  await page.setViewport(390, 844)
  const mobile = await page.eval(`(() => { const r = document.querySelector('.capture-dialog').getBoundingClientRect(); const b = document.querySelector('.capture-dialog__body'); return { w: r.width, h: r.height, overflow: b.scrollWidth - b.clientWidth } })()`)
  check('on a phone-sized screen the dialog fills the screen with no sideways scrolling', mobile.w >= 389 && mobile.h >= 843 && mobile.overflow <= 1, JSON.stringify(mobile))

  // (page 1 of the generated PDF is the rotated, landscape page here: only that the canvas is drawn and painted is asserted)
  // ---- generate: the PDF becomes the station's document; nothing is sent before "Submit for processing"
  const postsBefore = submissions()
  await page.eval(`document.querySelector('.capture-review__generate').click()`)
  await page.waitFor(`!document.querySelector('dialog.capture-dialog')`, { timeout: 60000 })
  await page.waitFor(`document.querySelector('.station-document')`, { timeout: 20000 })
  const name = await page.eval(`document.querySelector('.station-facts dd').textContent`)
  check('the PDF is generated locally and shown as the document to send (scan-….pdf)', /^scan-\d{4}-\d{2}-\d{2}-\d{4}\.pdf$/.test(name), name)
  await page.waitFor(`document.querySelector('.page-selection__option')`, { timeout: 20000 })
  const pagesLabel = await page.eval(`document.querySelector('.page-selection__option').textContent`)
  check('PDF.js reads 2 pages from the generated PDF (page selection with the upload page\'s rules)', /2|٢/.test(pagesLabel), pagesLabel)
  check('the camera was released when the dialog closed', await page.eval(`window.__lastTrack.readyState === 'ended'`))
  const phoneLayout = await page.eval(`(() => { const d = document.querySelector('.station-document'); return { overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, columns: getComputedStyle(d).gridTemplateColumns.split(' ').length } })()`)
  check('on a phone the station shows the preview and the controls in one column with no sideways scrolling', phoneLayout.overflow <= 1 && phoneLayout.columns === 1, JSON.stringify(phoneLayout))
  await page.setViewport(1280, 900)
  await page.waitFor(`document.querySelector('.pdf-canvas__canvas') && document.querySelector('.pdf-canvas__canvas').width > 0 && !document.querySelector('.pdf-canvas__status')`, { timeout: 20000 })
  const drawn = await page.eval(`(() => { const c = document.querySelector('.pdf-canvas__canvas'); const x = c.getContext('2d').getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data; return { w: c.width, h: c.height, page: document.querySelector('.pdf-canvas__page').textContent, painted: x[3] > 0 } })()`)
  check('the PDF preview is DRAWN by the bundled PDF.js on a canvas (no <object>) under the production CSP', drawn.w > 0 && drawn.h > 0 && drawn.painted && !(await page.eval(`Boolean(document.querySelector('object, embed, iframe'))`)), JSON.stringify(drawn))
  await page.eval(`document.querySelectorAll('.pdf-canvas__toolbar .icon-button')[1].click()`)
  await page.waitFor(`/2|٢/.test(document.querySelector('.pdf-canvas__page').textContent)`, { timeout: 10000 }).catch(() => {})
  check('the preview navigates between the pages', /2|٢/.test(await page.eval(`document.querySelector('.pdf-canvas__page').textContent`)))
  const guard = await page.eval(`(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented })()`)
  check('while the document is held, leaving or reloading the page asks first (beforeunload)', guard)
  await sleep(1500)
  check('NOTHING was sent by capturing, generating or previewing', submissions() === postsBefore, String(submissions() - postsBefore))

  // ---- submit: one submission, acknowledged by the (contract) server, owned by the employee; the document is cleared
  await page.waitFor(`document.querySelector('.station-submit:not([disabled])')`, { timeout: 20000 })
  await page.click('.station-submit')
  await page.waitFor(`document.querySelector('.station-result')`, { timeout: 30000 })
  check('"Submit for processing" sends the document ONCE and shows the acknowledgement', submissions() === postsBefore + 1 && (await page.eval(`document.querySelector('.station-result').textContent`)).includes('تم استلام المستند'))
  check('the acknowledgement is the server\'s (no simulation notice) and the temporary document is cleared', await page.eval(`!document.querySelector('.station-result .alert--warning') && !document.querySelector('.station-document') && document.querySelector('.station-result').textContent.includes('حُذفت الصور')`))
  const afterSubmit = await page.eval(`(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented })()`)
  check('after the acknowledgement nothing is held any more (no leave warning)', afterSubmit === false)
  const employeeLogin = await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: 'employee', password: 'fixture-employee' }) })).json()
  const listed = await (await fetch(`${API}/documents?view=all&pageSize=200`, { headers: { Authorization: `Bearer ${employeeLogin.accessToken}` } })).json()
  const stored = listed.items.filter((item) => item.name === name)
  check('on the server: ONE pending document, owned by the employee who signed in at the station', stored.length === 1 && stored[0].ownerId === 'usr-employee-1' && stored[0].state === 'pending', JSON.stringify(stored))
  await page.click('.station-result .station-capture-button')
  await page.waitFor(`document.querySelector('.station-start .station-capture-button')`, { timeout: 5000 })
  check('"Capture another document" returns to a clean capture screen without signing in again', await page.eval(`Boolean(document.querySelector('.station-header__user'))`))

  // ---- offline and CSP
  check('no request tried to reach the Internet during the whole session', blocked.length === 0, blocked.join(' | '))
  const violations = await page.eval('window.__cspViolations')
  check('ZERO Content-Security-Policy violations (camera, canvas, blob images, pdf-lib, PDF.js canvas preview, lazy chunks)', violations.length === 0, JSON.stringify(violations))
  check('no error was reported by the page', page.consoleErrors.length === 0, page.consoleErrors.join(' | '))

  // ---- a disconnected camera (simulated by the track's "ended" event): pages are kept; closing releases the camera
  await openCapture(page)
  await captureAndAccept(page)
  await page.waitFor(cameraReady, { timeout: 20000 })
  await page.eval(`document.querySelector('.capture-camera__video').srcObject.getVideoTracks()[0].dispatchEvent(new Event('ended'))`)
  await page.waitFor(`document.querySelector('.capture-camera__message')`, { timeout: 5000 })
  const disconnected = await page.eval(`document.querySelector('.capture-camera__message').textContent`)
  check('a disconnected camera shows its message, keeps the captured page and offers a retry', disconnected.includes('انقطع الاتصال بالكاميرا') && disconnected.includes('إعادة المحاولة') && (await page.eval(`document.querySelector('.capture-dialog__count').textContent`)).includes('1'))
  await page.eval(`document.querySelector('.capture-camera__message button').click()`)
  check('retry brings the camera back', await page.waitFor(cameraReady, { timeout: 20000 }).then(() => true, () => false))
  await page.eval(`window.__closeTrack = document.querySelector('.capture-camera__video').srcObject.getVideoTracks()[0]`)
  await page.eval(`document.querySelector('.capture-dialog__close').click()`)
  await page.waitFor(`document.querySelectorAll('dialog[open]').length === 2`, { timeout: 5000 })
  await page.eval(`document.querySelector('.confirm-dialog[open] button[type=submit]').click()`)
  await page.waitFor(`!document.querySelector('dialog.capture-dialog')`, { timeout: 5000 })
  check('closing the dialog (after the discard confirmation) stops the camera track', await page.eval(`window.__closeTrack.readyState === 'ended'`))

  // ---- error screens: the browser's own answers, forced per page (the station's cookies are shared: same "phone")
  for (const [label, errorName, text] of [
    ['a refused permission', 'NotAllowedError', 'تم رفض إذن الكاميرا'],
    ['a camera in use by another application', 'NotReadableError', 'الكاميرا مستخدمة'],
    ['no camera', 'NotFoundError', 'لا توجد كاميرا متصلة'],
  ]) {
    const errorPage = await browser.newPage({ width: 1280, height: 900, session: null })
    await errorPage.send('Page.addScriptToEvaluateOnNewDocument', { source: `navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('simulated', '${errorName}'))` })
    await openStation(errorPage, BASE, { code })
    await openCapture(errorPage)
    await errorPage.waitFor(`document.querySelector('.capture-camera__message')`, { timeout: 10000 })
    check(`${label} (${errorName}, simulated) shows its Arabic explanation`, (await errorPage.eval(`document.querySelector('.capture-camera__message').textContent`)).includes(text))
  }

  // Permission DENIED through the browser's OWN permission system (no replaced function). `--use-fake-ui-for-media-stream`, used by the browser above,
  // auto-grants every camera request and bypasses the permission decision, so this part runs in a SECOND browser that has the fake camera DEVICE but not
  // the auto-grant flag. Browser.setPermission is a BROWSER-level DevTools command (it is refused from a page session, which is why this check used to
  // be skipped), so it goes through `browser.send`. A GRANTED control proves the check can pass as well as fail.
  const strict = await launchBrowser({ args: ['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`] })
  try {
    const request = `navigator.mediaDevices.getUserMedia({ video: true }).then((stream) => (stream.getTracks().forEach((track) => track.stop()), 'granted'), (error) => error.name)`
    const permissionPage = await strict.newPage({ width: 1280, height: 900, session: null })
    await strict.send('Browser.setPermission', { permission: { name: 'camera' }, setting: 'granted', origin: BASE })
    await openStation(permissionPage, BASE, { code: await issueCode(null, 'هاتف الأذونات') })
    check('control: with the camera permission GRANTED in the browser the same request succeeds (so the denial below means something)', (await permissionPage.eval(request)) === 'granted')
    await strict.send('Browser.setPermission', { permission: { name: 'camera' }, setting: 'denied', origin: BASE })
    const verdict = await permissionPage.eval(request)
    check('with the camera permission DENIED in the browser, getUserMedia really fails with NotAllowedError (the browser\'s own denial, not a stub)', verdict === 'NotAllowedError', String(verdict))
    await openCapture(permissionPage)
    await permissionPage.waitFor(`document.querySelector('.capture-camera__message')`, { timeout: 10000 })
    check('a permission DENIED in the browser settings shows the permission message', (await permissionPage.eval(`document.querySelector('.capture-camera__message').textContent`)).includes('تم رفض إذن الكاميرا'))
  } catch (error) {
    check(`permission-denial check: ${error.message}`, false)
  } finally {
    await strict.close()
  }
  // ---- an insecure address (plain HTTP, not localhost): the browser hides the camera, the station explains why
  const insecure = await browser.newPage({ width: 1280, height: 900, session: null })
  const insecureBase = `http://${INSECURE_HOST}:${PORT}`
  await openStation(insecure, insecureBase, { code: await issueCode('usr-employee-2', 'هاتف المختبر'), identifier: 'employee2', password: 'fixture-employee2' })
  check('the LAN address over plain HTTP is NOT a secure context, and the station warns about it', (await insecure.eval('window.isSecureContext')) === false && (await insecure.eval(`document.querySelector('.station-main').textContent.includes('الاتصال غير آمن')`)))
  await openCapture(insecure)
  await insecure.waitFor(`document.querySelector('.capture-camera__message')`, { timeout: 10000 })
  const insecureText = await insecure.eval(`document.querySelector('.capture-camera__message').textContent`)
  check('over plain HTTP the dialog explains the HTTPS requirement (and offers no pointless retry)', insecureText.includes('HTTPS') && !insecureText.includes('إعادة المحاولة'), insecureText)
} catch (error) {
  check(`script error: ${error.message}`, false)
} finally {
  await browser?.close()
  await server?.close()
  contract?.kill()
}

const failed = results.filter((result) => !result.passed).length
console.log(`--- camera capture at the station (simulated camera): ${results.length - failed} passed, ${failed} failed`)
process.exitCode = failed > 0 ? 1 : 0
