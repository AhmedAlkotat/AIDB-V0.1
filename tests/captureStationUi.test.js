// DECISION 53 — render tests of the institutional capture station and the Admin's device page, in Arabic (RTL, default) and
// English (LTR), through Vite's SSR loader (as in cameraCaptureUi.test.js). Also the canvas PDF preview that replaced the
// <object> viewer (the CSP fix). Interactions in a real browser (enrollment, sign-in, simulated camera, preview under the
// production CSP, submission, revocation) are in scripts/browser-checks/capture-station.check.mjs and camera-capture.check.mjs.

import { realpathSync } from 'node:fs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { after, before, describe, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { getNavigationGroup } from '../src/routes/navigation.js'
import { USER_ROLES } from '../src/constants/roles.js'

// The drive letter must have the case Node itself uses (c:\ vs C:\), or React loads twice (one copy per spelling) and hooks fail.
const root = realpathSync.native(process.cwd())
const require = createRequire(`${root}/package.json`)
const React = require('react')
const { renderToString } = require('react-dom/server')
const h = React.createElement

let server
let LanguageProvider
let LanguageContext
let router
const modules = new Map()

before(async () => {
  const { createServer } = await import(pathToFileURL(`${root}/node_modules/vite/dist/node/index.js`).href)
  server = await createServer({ root, appType: 'custom', server: { middlewareMode: true, hmr: false }, logLevel: 'error', optimizeDeps: { noDiscovery: true } })
  ;({ LanguageProvider } = await server.ssrLoadModule('/src/contexts/LanguageProvider.jsx'))
  ;({ LanguageContext } = await server.ssrLoadModule('/src/contexts/languageContext.js'))
  router = await server.ssrLoadModule('react-router')
})

after(async () => {
  await server?.close()
})

const noop = () => {}
const never = () => new Promise(() => {})
const ar = (value) => new Intl.NumberFormat('ar').format(value)
const decode = (html) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/<!-- -->/g, '')

async function render(file, exportName, props, { language = 'ar' } = {}) {
  if (!modules.has(file)) modules.set(file, await server.ssrLoadModule(file))
  const Component = modules.get(file)[exportName]
  const tree = h(router.MemoryRouter, { initialEntries: ['/capture-station'] }, h(Component, props))
  if (language === 'ar') return decode(renderToString(h(LanguageProvider, null, tree)))
  return decode(renderToString(h(LanguageContext.Provider, { value: { language, direction: 'ltr', setLanguage: noop } }, tree)))
}

const silentService = (isMock = false) => ({ isMock, getDeviceStatus: never, restoreSession: never, enrollDevice: never, login: never, logout: never, getConfig: never, submitDocument: never })
const CONFIG = { maxFileSizeMb: 10, maxSelectedPages: 100, uploadsAvailable: true, reason: null }
const IDLE = { status: 'idle', code: null, outcome: null, answer: null }
const workspace = (props = {}, options) =>
  render('/src/station/StationWorkspace.jsx', 'StationWorkspace', { config: CONFIG, configStatus: 'ready', onReloadConfig: noop, document: null, submission: IDLE, isMock: false, onCaptured: noop, onSubmit: noop, onDiscard: noop, onCaptureAnother: noop, onSelectionChange: noop, ...props }, options)
const doc = () => ({ id: 'd1', file: new File([new Uint8Array(2048)], 'scan-2026-12-02-1000.pdf', { type: 'application/pdf' }), pageCount: 3, holderId: 'u1', submissionId: 'k1' })

describe('the capture station shell (a separate application, restricted to capture)', () => {
  test('starts by checking the device; shows AIDP branding and no desktop navigation or screen', async () => {
    const html = await render('/src/station/StationApp.jsx', 'StationApp', { service: silentService() })
    assert.match(html, /جارٍ التحقق من الجهاز/)
    assert.match(html, /AIDP/)
    assert.match(html, /محطة التقاط المستندات/)
    assert.doesNotMatch(html, /href="\/(archive|corrections|upload|admin|templates|notifications|settings)?"/, 'no link into the desktop application')
    assert.doesNotMatch(html, /class="sidebar|لوحة التحكم|الأرشيف|قائمة التصحيح/)
    assert.doesNotMatch(html, /simulation|محاكاة/, 'a real service is never labelled as a simulation')
  })

  test('the development simulation is labelled as such', async () => {
    const html = await render('/src/station/StationApp.jsx', 'StationApp', { service: silentService(true) })
    assert.match(html, /هذه محطة محاكاة للتطوير/)
  })

  test('the header shows the authorized device, the local-server connection, the employee and sign-out', async () => {
    const state = { phase: 'ready', device: { id: 'd', label: 'هاتف الاستقبال', status: 'active' }, user: { id: 'u', displayName: 'علي حسن' }, connection: 'online' }
    const html = await render('/src/station/StationHeader.jsx', 'StationHeader', { state, onLogout: noop })
    assert.match(html, /جهاز معتمد/)
    assert.match(html, /هاتف الاستقبال/)
    assert.match(html, /متصل بالخادم المحلي/)
    assert.match(html, /علي حسن/)
    assert.match(html, /تسجيل الخروج/)
    assert.match(html, /تسجيل الخروج \/ تبديل الموظف/, 'sign-out is also how employees switch on a shared institutional device')
    const offline = await render('/src/station/StationHeader.jsx', 'StationHeader', { state: { ...state, user: null, connection: 'offline', phase: 'revoked' }, onLogout: noop })
    assert.match(offline, /غير متصل بالخادم/)
    assert.match(offline, /جهاز ملغى/)
    assert.doesNotMatch(offline, /تسجيل الخروج/, 'no sign-out without a session')
  })
})

describe('enrollment and sign-in screens', () => {
  test('enrollment asks for the one-time code in an LTR field that is not autofilled from a password manager', async () => {
    const html = await render('/src/station/StationEnrollment.jsx', 'StationEnrollment', { busy: false, error: null, onEnroll: noop, onClearError: noop })
    assert.match(html, /تسجيل هذا الجهاز/)
    assert.match(html, /رمز التسجيل/)
    assert.match(html, /id="station-enroll-code"[^>]*autoComplete="one-time-code"|id="station-enroll-code"[^>]*autocomplete="one-time-code"/i)
    assert.match(html, /id="station-enroll-code"[^>]*dir="ltr"/)
    assert.match(html, /ABCD-EFGH-JKMN/)
  })

  test('a revoked device says so; an invalid code reads as a clear Arabic message', async () => {
    const html = await render('/src/station/StationEnrollment.jsx', 'StationEnrollment', { busy: false, error: 'enrollmentCodeInvalid', revoked: true, onEnroll: noop, onClearError: noop })
    assert.match(html, /أُلغي اعتماد هذا الجهاز/)
    assert.match(html, /رمز التسجيل غير صالح أو انتهت صلاحيته أو سبق استخدامه/)
  })

  test('sign-in: any active employee with their existing account (an institutional device), the device named, expired session and held document explained', async () => {
    const html = await render('/src/station/StationSignIn.jsx', 'StationSignIn', { device: { label: 'هاتف ٢' }, busy: false, error: 'invalidCredentials', reason: 'sessionExpired', holdsDocument: true, onLogin: noop, onClearError: noop })
    assert.match(html, /تسجيل دخول الموظف/)
    assert.match(html, /يسجّل أي موظف نشط الدخول بحسابه/)
    assert.match(html, /الجهاز: هاتف ٢/)
    assert.match(html, /انتهت جلسة الالتقاط/)
    assert.match(html, /المستند الملتقط ما زال في هذه الصفحة/)
    assert.doesNotMatch(html, /المخصص له|مخصصًا لحسابك/, 'no device-to-employee restriction is mentioned')
    assert.match(html, /autoComplete="current-password"|autocomplete="current-password"/i)
  })
})

describe('the capture workspace', () => {
  test('a prominent capture action with the Admin limits; nothing opens the camera by itself', async () => {
    const html = await workspace()
    assert.match(html, /class="button button--primary station-capture-button"[^>]*>.*التقاط مستند/s)
    assert.match(html, new RegExp(`الحد الأقصى لحجم الملف ${ar(10)} ميجابايت، والحد الأقصى للصفحات المختارة للمعالجة ${ar(100)}`))
    assert.match(html, /لا تُحفظ في معرض الصور/)
    assert.doesNotMatch(html, /<video|capture-dialog/)
  })

  test('storage full or limits not loaded: the capture action is disabled with a reason', async () => {
    const full = await workspace({ config: { ...CONFIG, uploadsAvailable: false, reason: 'storageFull' } })
    assert.match(full, /station-capture-button"[^>]*disabled=""/)
    const failed = await workspace({ config: null, configStatus: 'error' })
    assert.match(failed, /تعذر تحميل حدود الرفع/)
    assert.match(failed, /station-capture-button"[^>]*disabled=""/)
  })

  test('the document before submission: canvas PDF preview (no <object>), page selection, explicit submit and discard', async () => {
    const html = await workspace({ document: doc() })
    assert.match(html, /معاينة المستند/)
    assert.match(html, /أدوات معاينة ملف PDF/)
    assert.doesNotMatch(html, /<object|<embed|<iframe/)
    assert.match(html, /scan-2026-12-02-1000\.pdf/)
    assert.match(html, /إرسال للمعالجة/)
    assert.match(html, /إلغاء المستند/)
    assert.match(html, /<fieldset class="station-fieldset">/, 'the page selection is editable before any attempt')
  })

  test('an attempt without an answer: the same document is retried with the same key and the page selection is locked', async () => {
    const html = await workspace({ document: doc(), submission: { status: 'failed', code: 'network', outcome: 'unknown', answer: null } })
    assert.match(html, /لم يصل تأكيد من الخادم/)
    assert.match(html, /إعادة الإرسال آمنة/)
    assert.match(html, /إعادة الإرسال/)
    assert.match(html, /<fieldset class="station-fieldset" disabled="">/)
  })

  test('a definite refusal reads as its reason and the selection stays editable', async () => {
    const html = await workspace({ document: doc(), submission: { status: 'failed', code: 'tooManyPages', outcome: 'refused', answer: null } })
    assert.match(html, /لم يُقبل المستند/)
    assert.match(html, /<fieldset class="station-fieldset">/)
  })

  test('while sending: progress, nothing can be submitted twice or discarded', async () => {
    const html = await workspace({ document: doc(), submission: { ...IDLE, status: 'sending' } })
    assert.match(html, /يُرسل المستند إلى الخادم المحلي/)
    assert.match(html, /<progress/)
    assert.match(html, /station-submit"[^>]*disabled=""/)
  })

  test('success: the acknowledgement, the queue position, the cleared document and "capture another"; a simulated acknowledgement says so', async () => {
    const answer = { submissionId: 'k', documentId: 'doc-9', queuePosition: 3, receivedAt: '2026-12-02T10:00:00.000Z', duplicate: false, acknowledgedBy: 'server' }
    const real = await workspace({ submission: { ...IDLE, status: 'done', answer } })
    assert.match(real, /تم استلام المستند/)
    assert.match(real, new RegExp(`ترتيبه في قائمة الانتظار: ${ar(3)}`))
    assert.match(real, /حُذفت الصور والملف المؤقت/)
    assert.match(real, /التقاط مستند آخر/)
    assert.doesNotMatch(real, /المحاكاة/)
    assert.doesNotMatch(real, /doc-9/, 'no document reference or content is shown on the station')
    const mock = await workspace({ submission: { ...IDLE, status: 'done', answer: { ...answer, acknowledgedBy: 'mock', duplicate: true } } })
    assert.match(mock, /استلام من المحاكاة التجريبية/)
    assert.match(mock, /لم يُنشأ مستند مكرر/)
  })

  test('English (LTR) renders the same workspace', async () => {
    const html = await workspace({}, { language: 'en' })
    assert.match(html, /Capture a document/)
    assert.match(html, /Maximum file size 10 MB/)
  })
})

describe('the Admin device page and navigation', () => {
  test('the device page: title, register action, station address with the HTTPS requirement; a simulation is labelled', async () => {
    const service = { isMock: true, listDevices: never }
    const html = await render('/src/pages/CaptureDevicesPage.jsx', 'default', { service, employees: { listEmployees: never } })
    assert.match(html, /الأجهزة المؤسسية/)
    assert.match(html, /تسجيل جهاز/)
    assert.match(html, /\/capture-station/)
    assert.match(html, /HTTPS بشهادة موثوقة/)
    assert.match(html, /محاكاة/)
    const real = await render('/src/pages/CaptureDevicesPage.jsx', 'default', { service: { isMock: false, listDevices: never }, employees: { listEmployees: never } })
    assert.doesNotMatch(real, /محاكاة/)
  })

  test('only the Admin navigation has the device page', () => {
    assert.ok(getNavigationGroup('admin', USER_ROLES.orgAdmin).some((item) => item.id === 'adminDevices'))
    assert.equal(getNavigationGroup('admin', USER_ROLES.employee).length, 0)
    assert.equal(getNavigationGroup('main', USER_ROLES.employee).some((item) => item.id === 'adminDevices'), false)
  })
})

describe('the canvas PDF preview (CSP fix)', () => {
  test('the upload preview of a PDF has page navigation, zoom and rotation, and no plugin element or "open in new tab"', async () => {
    const file = new File([new Uint8Array(10)], 'تقرير.pdf', { type: 'application/pdf' })
    const html = await render('/src/components/upload/DocumentPreview.jsx', 'DocumentPreview', { file, kind: 'pdf', url: 'blob:x' })
    assert.match(html, /الصفحة السابقة/)
    assert.match(html, /الصفحة التالية/)
    assert.match(html, /تدوير العرض/)
    assert.match(html, /استخدم أدوات المعاينة للتنقل بين الصفحات/)
    assert.doesNotMatch(html, /<object|<embed|<iframe|فتح في علامة تبويب جديدة/)
  })

  test('an image preview is unchanged (still an <img>, no PDF toolbar)', async () => {
    const file = new File([new Uint8Array(10)], 'scan.png', { type: 'image/png' })
    const html = await render('/src/components/upload/DocumentPreview.jsx', 'DocumentPreview', { file, kind: 'image', url: 'blob:y' })
    assert.match(html, /<img/)
    assert.doesNotMatch(html, /أدوات معاينة ملف PDF/)
  })
})

describe('station layout: RTL and mobile', () => {
  const css = readFileSync('src/styles/station.css', 'utf8')

  test('logical properties only (RTL by default), and the station loads the shared design system', () => {
    assert.doesNotMatch(css, /(?:^|[\s;{])(?:margin|padding)-(?:left|right)\s*:|(?:^|[\s;{])(?:left|right)\s*:|text-align:\s*(?:left|right)/m)
    const entry = readFileSync('src/station/startStation.jsx', 'utf8')
    for (const sheet of ['global.css', 'components.css', 'auth.css', 'capture.css', 'station.css']) assert.match(entry, new RegExp(`styles/${sheet.replace('.', '\\.')}`), sheet)
  })

  test('phone-first: finger-sized primary actions, one column on phones, preview and controls side by side on wide screens', () => {
    assert.match(css, /\.station-capture-button\s*{[^}]*min-block-size: 64px/)
    assert.match(css, /\.station-submit\s*{[^}]*min-block-size: 56px/)
    assert.match(css, /\.station-document\s*{[^}]*grid-template-columns: minmax\(0, 1fr\)/)
    assert.match(css, /@media \(min-width: 900px\)\s*{\s*\.station-document\s*{\s*grid-template-columns: minmax\(0, 1fr\) minmax\(320px, 400px\)/)
    assert.match(css, /min-block-size: 100dvh/)
  })
})
