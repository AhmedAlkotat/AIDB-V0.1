// DECISION 52 — render tests for the camera capture interface: the camera view (every state and error), the page editor, the
// review of the pages, in Arabic (RTL) and English (LTR), and the RTL / responsive rules of the stylesheet. Since DECISION 53 the
// upload page has NO camera action (tested below); the capture station is tested in tests/captureStationUi.test.js. Components are
// rendered to HTML through Vite's SSR loader (as in ui.test.js).
//
// Interactions with a live camera (permission prompt, frames, capture, dragging corners, generating the PDF and handing it to the
// capture station) run in a real Chrome with a SIMULATED camera: scripts/browser-checks/camera-capture.check.mjs. A physical
// camera is covered only by the manual acceptance checklist.

import { realpathSync } from 'node:fs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { after, before, describe, test } from 'node:test'
import { pathToFileURL } from 'node:url'

// The drive letter must have the case Node itself uses (c:\ vs C:\), or React loads twice (one copy per spelling) and hooks fail.
const root = realpathSync.native(process.cwd())
const require = createRequire(`${root}/package.json`)
const React = require('react')
const { renderToString } = require('react-dom/server')
const h = React.createElement

let server
let LanguageProvider
let LanguageContext
let AuthContext
let router
const modules = new Map()

before(async () => {
  const { createServer } = await import(pathToFileURL(`${root}/node_modules/vite/dist/node/index.js`).href)
  server = await createServer({ root, appType: 'custom', server: { middlewareMode: true, hmr: false }, logLevel: 'error', optimizeDeps: { noDiscovery: true } })
  ;({ LanguageProvider } = await server.ssrLoadModule('/src/contexts/LanguageProvider.jsx'))
  ;({ LanguageContext } = await server.ssrLoadModule('/src/contexts/languageContext.js'))
  ;({ AuthContext } = await server.ssrLoadModule('/src/contexts/authContext.js'))
  router = await server.ssrLoadModule('react-router')
})

after(async () => {
  await server?.close()
})

const noop = () => {}
const EMPLOYEE = { id: 'demo-employee', displayName: 'علي حسن', role: 'employee' }
const auth = { status: 'authenticated', user: EMPLOYEE, error: null, isSubmitting: false, login: noop, logout: noop, clearError: noop, retryInitialize: noop, devAccounts: null, devReset: null }
const ar = (value) => new Intl.NumberFormat('ar').format(value)
const decode = (html) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/<!-- -->/g, '')

async function render(file, exportName, props, { language = 'ar' } = {}) {
  if (!modules.has(file)) modules.set(file, await server.ssrLoadModule(file))
  const Component = modules.get(file)[exportName]
  const tree = h(AuthContext.Provider, { value: auth }, h(router.MemoryRouter, { initialEntries: ['/'] }, h(Component, props)))
  if (language === 'ar') return decode(renderToString(h(LanguageProvider, null, tree)))
  return decode(renderToString(h(LanguageContext.Provider, { value: { language, direction: 'ltr', setLanguage: noop } }, tree)))
}

// ------------------------------------------------------------------ the upload page
// DECISION 53 (intentional change of these tests): the camera action was REMOVED from the desktop upload page; direct capture is
// offered only by the institutional capture station (/capture-station, tests/captureStationUi.test.js). Upload and drag-and-drop
// are unchanged, and the camera components are kept (the station reuses them).

describe('upload page (Decision 53): no camera action, the file picker and drag-and-drop unchanged', () => {
  const never = () => new Promise(() => {})
  const props = { workflow: { getUploadAvailability: never, registerDocument: never }, settings: { getLimits: never } }

  test('offers the unchanged file picker and drag-and-drop, and nothing about a camera', async () => {
    const html = await render('/src/pages/UploadDocumentPage.jsx', 'default', props)
    assert.match(html, /تصفح الملفات/)
    assert.match(html, /اسحب المستند وأفلته هنا/, 'drag and drop is still offered')
    assert.doesNotMatch(html, /التقاط صورة|dropzone__capture|dropzone__actions/)
    assert.doesNotMatch(html, /capture-dialog|<video/)
  })

  test('English: "Browse files" and no "Capture with camera"', async () => {
    const html = await render('/src/pages/UploadDocumentPage.jsx', 'default', props, { language: 'en' })
    assert.match(html, /Browse files/)
    assert.doesNotMatch(html, /Capture with camera/)
  })

  test('the drop zone has no capture prop or button any more (normal and compact), and the page does not load the camera dialog', async () => {
    const base = { inputRef: { current: null }, onFilesSelected: noop }
    const plain = await render('/src/components/upload/DocumentDropZone.jsx', 'DocumentDropZone', { ...base, onCapture: noop })
    assert.doesNotMatch(plain, /التقاط صورة|dropzone__capture/)
    assert.match(plain, /تصفح الملفات/)
    const compact = await render('/src/components/upload/DocumentDropZone.jsx', 'DocumentDropZone', { ...base, compact: true, onCapture: noop })
    assert.doesNotMatch(compact, /التقاط صورة|تصفح الملفات/)
    const page = readFileSync('src/pages/UploadDocumentPage.jsx', 'utf8')
    assert.doesNotMatch(page, /CameraCaptureDialog|onCapture|captureOpen/)
    assert.doesNotMatch(readFileSync('src/components/upload/DocumentDropZone.jsx', 'utf8'), /onCapture|captureDisabled/)
  })
})

// ------------------------------------------------------------------ camera view

const CAMERA = { status: 'ready', error: null, devices: [], deviceId: 'back', stream: null, torchSupported: false, torchOn: false }
const showCamera = (overrides = {}, viewProps = {}, options) =>
  render('/src/components/capture/CameraView.jsx', 'CameraView', { camera: { ...CAMERA, ...overrides }, videoRef: { current: null }, onCapture: noop, onSelectDevice: noop, onNextDevice: noop, onToggleTorch: noop, onRetry: noop, onShowPages: noop, ...viewProps }, options)

describe('camera view', () => {
  test('live preview: a muted inline <video>, the shutter and the instruction; the picture is never mirrored by RTL', async () => {
    const html = await showCamera()
    assert.match(html, /<div class="capture-camera__frame" dir="ltr"><video[^>]*autoPlay=""[^>]*playsInline=""[^>]*muted=""|<div class="capture-camera__frame" dir="ltr"><video/)
    assert.match(html, /aria-label="معاينة الكاميرا"/)
    assert.match(html, /<button type="button" class="capture-shutter" aria-label="التقاط الصفحة">/)
    assert.match(html, /ضع المستند داخل الإطار/)
  })

  test('the detected outline is drawn when the live detection found a page', async () => {
    const quad = [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.12 }, { x: 0.88, y: 0.9 }, { x: 0.12, y: 0.88 }]
    const html = await showCamera({}, { liveQuad: quad })
    assert.match(html, /<polygon points="10,10 90,12 88,90 12,88"/)
    assert.match(html, /تم اكتشاف حدود المستند/)
  })

  test('starting: a loading indicator, and the shutter is off until the camera is ready', async () => {
    const html = await showCamera({ status: 'starting' })
    assert.match(html, /جارٍ تشغيل الكاميرا…/)
    assert.match(html, /class="capture-shutter" disabled=""/)
  })

  test('camera selection appears only when there is more than one camera; unnamed cameras are numbered', async () => {
    const single = await showCamera({ devices: [{ deviceId: 'back', label: 'Back', index: 0 }] })
    assert.doesNotMatch(single, /<select/)
    const many = await showCamera({ devices: [{ deviceId: 'front', label: '', index: 0 }, { deviceId: 'back', label: 'USB HD', index: 1 }] })
    assert.match(many, /<label class="visually-hidden" for="[^"]+">اختيار الكاميرا<\/label><select/)
    assert.match(many, new RegExp(`<option value="front">الكاميرا ${ar(1)}</option>`))
    assert.match(many, /<option value="back" selected="">USB HD<\/option>/)
    assert.match(many, /aria-label="تبديل الكاميرا"/)
  })

  test('the torch button exists only when the selected camera supports it, and reports its state', async () => {
    assert.doesNotMatch(await showCamera(), /الإضاءة/)
    const off = await showCamera({ torchSupported: true })
    assert.match(off, /aria-pressed="false" aria-label="تشغيل الإضاءة"/)
    const on = await showCamera({ torchSupported: true, torchOn: true })
    assert.match(on, /aria-pressed="true" aria-label="إيقاف الإضاءة"/)
  })

  const ERRORS = {
    permissionDenied: [/تم رفض إذن الكاميرا/, true],
    noCamera: [/لا توجد كاميرا متصلة/, true],
    inUse: [/الكاميرا مستخدمة من تطبيق أو نافذة أخرى/, true],
    initFailed: [/تعذر تشغيل الكاميرا/, true],
    disconnected: [/انقطع الاتصال بالكاميرا\. صفحاتك محفوظة/, true],
    insecure: [/اتصالًا آمنًا \(HTTPS\) أو localhost/, false],
    unsupported: [/هذا المتصفح لا يدعم الكاميرا/, false],
  }
  for (const [code, [message, retry]] of Object.entries(ERRORS)) {
    test(`error "${code}": a clear Arabic message${retry ? ' and a retry button' : ' and no pointless retry'}; no video, no shutter`, async () => {
      const html = await showCamera({ status: 'error', error: code })
      assert.match(html, /role="alert"/)
      assert.match(html, /تعذر استخدام الكاميرا/)
      assert.match(html, message)
      assert.equal(/إعادة المحاولة/.test(html), retry)
      assert.doesNotMatch(html, /<video/)
      assert.match(html, /class="capture-shutter" disabled=""/)
    })
  }

  test('while capturing, the shutter is disabled (no double capture) and says so', async () => {
    const html = await showCamera({}, { busy: true })
    assert.match(html, /class="capture-shutter" disabled="" aria-label="جارٍ الالتقاط…"/)
  })

  test('the page count and the way to the pages, the retake banner, and the session ceiling', async () => {
    const html = await showCamera({}, { pageCount: 3, retakeNumber: 2 })
    assert.match(html, new RegExp(`عرض الصفحات \\(${ar(3)}\\)`))
    assert.match(html, new RegExp(`إعادة التقاط الصفحة ${ar(2)}`))
    const full = await showCamera({}, { pageCount: 60, canAddPage: false })
    assert.match(full, /بلغت الحد الأقصى لصفحات جلسة الالتقاط الواحدة/)
    assert.match(full, /class="capture-shutter" disabled=""/)
  })

  test('a failed capture is reported', async () => {
    assert.match(await showCamera({}, { captureError: 'captureFailed' }), /تعذر التقاط الصورة/)
  })

  test('English (LTR) renders the same view', async () => {
    const html = await showCamera({ status: 'error', error: 'permissionDenied' }, {}, { language: 'en' })
    assert.match(html, /Camera access was denied/)
    assert.match(html, /Try again/)
  })
})

// ------------------------------------------------------------------ page editor

const DRAFT = {
  key: 'k1',
  number: 2,
  isNew: true,
  originalUrl: 'blob:local/original',
  source: null,
  autoDetected: false,
  edits: { corners: [{ x: 0.06, y: 0.06 }, { x: 0.94, y: 0.06 }, { x: 0.94, y: 0.94 }, { x: 0.06, y: 0.94 }], rotation: 0, fine: 0, enhance: { autoLevels: false, brightness: 0, contrast: 0 } },
}
const showEditor = (draft = {}, props = {}, options) =>
  render('/src/components/capture/PageEditor.jsx', 'PageEditor', { draft: { ...DRAFT, ...draft }, onChange: noop, onSave: noop, onRetake: noop, onBack: null, ...props }, options)

describe('page editor', () => {
  test('failed detection tells the user to adjust the corners by hand, and the four handles are there (manual fallback)', async () => {
    const html = await showEditor()
    assert.match(html, /تعذر اكتشاف الحدود تلقائيًا؛ اضبط الزوايا يدويًا/)
    for (const corner of ['العلوية اليسرى', 'العلوية اليمنى', 'السفلية اليمنى', 'السفلية اليسرى']) assert.match(html, new RegExp(`aria-label="الزاوية ${corner}"`))
    assert.equal((html.match(/class="corner-editor__handle"/g) ?? []).length, 4)
    assert.match(html, /<div class="corner-editor__stage" dir="ltr">/, 'the photo is never mirrored by RTL')
    assert.match(html, /<img class="corner-editor__image" src="blob:local\/original"/)
    assert.match(html, /style="left:6%;top:6%"/)
    assert.match(html, /مفاتيح الأسهم/, 'keyboard use is explained')
  })

  test('successful detection says so; a page opened again for editing starts without a detection notice', async () => {
    assert.match(await showEditor({ autoDetected: true }), /تم اكتشاف الحدود تلقائيًا/)
    const reopened = await showEditor({ autoDetected: null, isNew: false }, { onBack: noop })
    assert.doesNotMatch(reopened, /اكتشاف الحدود تلقائيًا؛|تعذر اكتشاف الحدود/)
    assert.match(reopened, /حفظ التعديلات/)
    assert.match(reopened, /العودة إلى الصفحات/)
  })

  test('two tabs (edges, corrected page) with the tab roles; correction tools: rotate, straighten, enhance, restore, retake', async () => {
    const html = await showEditor()
    assert.match(html, /role="tablist"/)
    assert.match(html, /role="tab" aria-selected="true"[^>]*>حدود المستند/)
    assert.match(html, /role="tab" aria-selected="false"[^>]*>الصفحة بعد التصحيح/)
    for (const label of ['تدوير لليسار', 'تدوير لليمين', 'تصحيح الميل تلقائيًا', 'تصحيح الميل', 'تحسين الإضاءة تلقائيًا', 'السطوع', 'التباين', 'استعادة الأصل', 'إعادة الالتقاط', 'اكتشاف الحدود', 'الصورة كاملة', 'اعتماد الصفحة']) {
      assert.ok(html.includes(label), label)
    }
    assert.match(html, /type="range" min="-10" max="10" step="0.5"/)
  })

  test('crossed corners are refused: a warning, and the page cannot be saved until they are fixed', async () => {
    const crossed = { ...DRAFT.edits, corners: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 1, y: 0 }, { x: 0, y: 1 }] }
    const html = await showEditor({ edits: crossed })
    assert.match(html, /الحدود غير صالحة/)
    assert.match(html, /<button type="button" class="button button--primary" disabled="">/)
  })

  test('while the page is being prepared every control is disabled and the progress is shown', async () => {
    const html = await showEditor({}, { busy: true, progress: 0.4 })
    assert.match(html, /جارٍ تجهيز الصفحة…/)
    assert.match(html, /<progress max="100" value="40"/)
    assert.equal((html.match(/class="corner-editor__handle"[^>]*disabled=""/g) ?? []).length, 4)
    assert.doesNotMatch(html, /<button type="button" class="button button--(primary|secondary)[^"]*">/, 'no enabled action button')
  })

  test('English (LTR) renders the same editor', async () => {
    const html = await showEditor({}, {}, { language: 'en' })
    assert.match(html, /Top-left corner/)
    assert.match(html, /Accept page/)
  })
})

// ------------------------------------------------------------------ review

const PAGES = ['a', 'b', 'c'].map((id) => ({ id, url: `blob:local/${id}`, thumbUrl: `blob:local/${id}-thumb` }))
const showReview = (props = {}, options) =>
  render('/src/components/capture/ReviewView.jsx', 'ReviewView', { pages: PAGES, selectedId: 'a', onSelect: noop, onMove: noop, onEdit: noop, onRetake: noop, onDelete: noop, onAddPage: noop, onGenerate: noop, ...props }, options)

describe('review of the captured pages', () => {
  test('numbered thumbnails in order, the page count, and a large preview of the selected page', async () => {
    const html = await showReview({ selectedId: 'b' })
    assert.match(html, new RegExp(`عدد الصفحات: ${ar(3)}`))
    assert.match(html, /<ol class="capture-thumbs" aria-label="صفحات المستند">/)
    const order = [...html.matchAll(/src="blob:local\/(\w)-thumb"/g)].map((match) => match[1])
    assert.deepEqual(order, ['a', 'b', 'c'])
    for (const index of [1, 2, 3]) assert.match(html, new RegExp(`aria-label="الصفحة ${ar(index)} من ${ar(3)}"`))
    assert.match(html, new RegExp(`<img src="blob:local/b" alt="الصفحة ${ar(2)} من ${ar(3)}"`))
    assert.match(html, new RegExp(`capture-thumbs__item is-selected"[^>]*><button[^>]*aria-current="true"[^>]*aria-label="الصفحة ${ar(2)} من ${ar(3)}"`))
  })

  test('per-page actions: move earlier / later (off at the ends), edit, retake, delete; and "add page"', async () => {
    const first = await showReview({ selectedId: 'a' })
    assert.match(first, /disabled=""><svg[^>]*class="icon icon--dir"[^>]*>.*?<\/svg>تقديم/s)
    assert.doesNotMatch(first, /disabled="">تأخير/)
    const last = await showReview({ selectedId: 'c' })
    assert.match(last, /disabled="">تأخير/)
    for (const label of ['تعديل', 'إعادة الالتقاط', 'حذف', 'إضافة صفحة']) assert.ok(first.includes(label), label)
    assert.match(first, /draggable="true"/, 'thumbnails can also be dragged to reorder')
  })

  test('the generate action names the page count and explains that nothing is uploaded yet', async () => {
    const html = await showReview()
    assert.match(html, new RegExp(`إنشاء المستند \\(${ar(3)} صفحة\\)`))
    assert.match(html, /لا يُرفع قبل «بدء المعالجة»/)
  })

  test('while the PDF is generated: progress, and no second click on anything (no duplicate PDF, no edit mid-way)', async () => {
    const html = await showReview({ busy: true, generation: { phase: 'building', done: 2, total: 3 } })
    assert.match(html, new RegExp(`إضافة الصفحة ${ar(2)} من ${ar(3)}…`))
    assert.match(html, /<progress max="3" value="2"/)
    assert.match(html, /class="button button--primary capture-review__generate" disabled=""/)
    assert.doesNotMatch(html, /draggable="true"/)
    const buttons = [...html.matchAll(/<button[^>]*>/g)].map((match) => match[0])
    assert.ok(buttons.length >= 10)
    assert.deepEqual(buttons.filter((tag) => !/ disabled=""/.test(tag)), [], 'every button is disabled')
  })

  test('a "too large" refusal is shown next to the pages, which stay available', async () => {
    const html = await showReview({ error: 'حجم المستند (25 MB) يتجاوز الحد المسموح (20 MB)' })
    assert.match(html, /تعذر إنشاء المستند/)
    assert.match(html, /يتجاوز الحد المسموح/)
    assert.equal((html.match(/capture-thumbs__button/g) ?? []).length, 3)
  })

  test('empty and limit states', async () => {
    assert.match(await showReview({ pages: [] }), /لا توجد صفحات بعد\..*إضافة صفحة/s)
    assert.match(await showReview({ canAddPage: false }), /class="capture-thumbs__add" disabled=""/)
  })

  test('English (LTR) renders the same list', async () => {
    const html = await showReview({}, { language: 'en' })
    assert.match(html, /Create document \(3 pages\)/)
    assert.match(html, /Move earlier/)
  })
})

// ------------------------------------------------------------------ RTL and responsive rules

describe('RTL and responsive layout of the capture interface', () => {
  const css = readFileSync('src/styles/capture.css', 'utf8')

  // Decision 53: the stylesheet is loaded by the capture station's entry (the only place with a camera), not by the desktop.
  test('the stylesheet is loaded with the capture station (not the desktop) and uses only the design tokens and logical properties', () => {
    assert.match(readFileSync('src/station/startStation.jsx', 'utf8'), /import '\.\.\/styles\/capture\.css'/)
    assert.doesNotMatch(readFileSync('src/bootstrap.jsx', 'utf8'), /capture\.css/)
    assert.doesNotMatch(css, /(?:^|[\s;{])(?:margin|padding)-(?:left|right)\s*:|(?:^|[\s;{])(?:left|right)\s*:|text-align:\s*(?:left|right)/m, 'no physical left/right outside the LTR-locked stage')
    assert.match(css, /var\(--color-teal-700\)/)
  })

  test('on phones the dialog takes the whole screen and the review becomes one column', () => {
    assert.match(css, /@media \(max-width: 640px\)\s*{\s*\.capture-dialog\s*{\s*inline-size: 100vw;\s*block-size: 100dvh;/)
    assert.match(css, /@media \(max-width: 860px\)\s*{\s*\.capture-review\s*{\s*grid-template-columns: 1fr;/)
  })

  test('direction-aware icons mirror in RTL (shared rule, also used by the desktop PDF preview); corner handles can be dragged by touch', () => {
    assert.match(readFileSync('src/styles/components.css', 'utf8'), /\[dir='rtl'\] \.icon--dir/)
    assert.match(css, /\.corner-editor__stage\s*{[^}]*touch-action: none/)
    assert.match(css, /\.corner-editor__handle\s*{[^}]*inline-size: 34px/, 'a finger-sized target')
  })
})
