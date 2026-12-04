// BATCH 1 — render tests of the capture policy notice, the page check (every outcome), the review badges and the station gating, in Arabic
// (RTL, default) and English (LTR), through Vite's SSR loader (as in captureStationUi.test.js). Interactions in a real browser are in
// scripts/browser-checks/capture-assist.check.mjs.

import { realpathSync } from 'node:fs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { after, before, describe, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { PAGE_CHECK, PAGE_CHECK_ACTIONS, POLICY_STATUS } from '../src/domain/captureAssist/captureAssist.js'
import { translations } from '../src/i18n/translations.js'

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
const decode = (html) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/<!-- -->/g, '')

async function render(file, exportName, props, { language = 'ar' } = {}) {
  if (!modules.has(file)) modules.set(file, await server.ssrLoadModule(file))
  const Component = modules.get(file)[exportName]
  const tree = h(router.MemoryRouter, { initialEntries: ['/capture-station'] }, h(Component, props))
  if (language === 'ar') return decode(renderToString(h(LanguageProvider, null, tree)))
  return decode(renderToString(h(LanguageContext.Provider, { value: { language, direction: 'ltr', setLanguage: noop } }, tree)))
}

const policyOf = (status, extra = {}) => ({ status, evaluatedBy: status === 'permitted' ? 'server' : null, checkedAt: 1, validUntil: Date.now() + 30_000, checking: false, ...extra })
const monitorOf = (state) => ({ getState: () => state, subscribe: () => () => {}, check: async () => state, ensure: async () => ({ ok: state.status === 'permitted', status: state.status }), report: noop, reset: noop })
const validation = (outcome, evaluatedBy = 'ai') => ({ outcome, confidence: null, evaluatedBy, modelVersion: null })
const quality = (outcome, issues = [], evaluatedBy = 'ai') => ({ outcome, issues, evaluatedBy, modelVersion: null })
const pageCheck = (check, language) => render('/src/components/capture/PageCheck.jsx', 'PageCheck', { number: 2, check: { running: false, stage: 'validating', previewUrl: null, ...check }, onAction: noop, onCancel: noop }, { language })
const actionsIn = (html) => [...html.matchAll(/data-action="(\w+)"/g)].map((match) => match[1])

describe('the page check shows exactly what the approved workflow allows (Arabic first)', () => {
  test('while the server checks the page: progress text, the privacy note, and a way to cancel (no result yet)', async () => {
    const html = await pageCheck({ running: true, stage: 'validating', result: null })
    assert.match(html, /جارٍ التحقق من أن الصورة مستند/)
    assert.match(html, /تُرسل هذه الصفحة مؤقتًا إلى خادم المؤسسة المحلي للفحص فقط، ولا تُحفظ هناك/)
    assert.match(html, /إلغاء الفحص/)
    assert.match(await pageCheck({ running: true, stage: 'assessing', result: null }), /جارٍ تقييم جودة الصورة ووضوح القراءة/)
  })

  test('confirmed non-document: a clear rejection, recapture or edit only (it cannot be kept)', async () => {
    const html = await pageCheck({ result: { kind: PAGE_CHECK.nonDocument, validation: validation('nonDocument') } })
    assert.match(html, /الصورة ليست مستندًا/)
    assert.match(html, /تأكد النظام أن هذه الصورة لا تمثل مستندًا فلم تُضف إلى الصفحات/)
    assert.deepEqual(actionsIn(html), ['recapture', 'edit'])
    assert.match(html, /alert--error/)
  })

  test('uncertain: NOT a rejection; the employee can confirm, check again, retake or edit', async () => {
    const html = await pageCheck({ result: { kind: PAGE_CHECK.uncertain, validation: validation('uncertain') } })
    assert.match(html, /تعذّر الجزم بأن الصورة مستند/)
    assert.match(html, /ولم تُرفض الصورة/)
    assert.deepEqual(actionsIn(html), ['confirmDocument', 'retry', 'recapture', 'edit'])
    assert.match(html, /إعادة الفحص/)
    assert.doesNotMatch(html, /alert--error/)
  })

  test('validation failed or unavailable: says it is not a rejection and that the page is kept; retry, recapture or edit; the cause is told', async () => {
    for (const [code, text] of [['assistUnavailable', /خدمة الفحص غير متاحة حاليًا/], ['network', /تعذّر الوصول إلى خادم المؤسسة أو انتهت مهلة الطلب/], ['invalidResponse', /ردّ الخدمة غير مفهوم/], ['whatever', /حدث خطأ غير متوقع أثناء الفحص/]]) {
      const html = await pageCheck({ result: { kind: PAGE_CHECK.validationFailed, code } })
      assert.match(html, /تعذّر فحص الصورة/)
      assert.match(html, /لا يعني ذلك أن الصورة مرفوضة/)
      assert.match(html, text)
      assert.deepEqual(actionsIn(html), ['retry', 'keepUnchecked', 'recapture', 'edit'], 'the approved fallback: continue unchecked, after a confirmation')
      assert.match(html, /متابعة بالصفحة دون فحص/)
      assert.doesNotMatch(html, /data-action="confirmUnchecked"/, 'the confirmation appears only after the employee asks for it')
      assert.doesNotMatch(html, /الصورة ليست مستندًا/)
    }
  })

  test('low quality: the issues are listed in Arabic and recapture is the recommended action; keeping is allowed', async () => {
    const html = await pageCheck({ result: { kind: PAGE_CHECK.lowQuality, validation: validation('document'), quality: quality('lowQuality', ['blur', 'poorLighting', 'glare', 'wrongOrientation', 'incompleteCapture', 'lowResolution']) } })
    assert.match(html, /جودة الصورة منخفضة/)
    for (const text of [/غير واضحة/, /الإضاءة ضعيفة/, /انعكاس ضوء زائد/, /اتجاه الصفحة غير صحيح/, /جزء من الصفحة خارج الصورة/, /دقة الصورة منخفضة/]) assert.match(html, text)
    assert.deepEqual(actionsIn(html), ['recapture', 'keep', 'edit'])
    assert.match(html, /button--primary" data-action="recapture"/)
  })

  test('difficult to read: a valid document, never rejected; it continues to the manual review and correction workflow', async () => {
    const html = await pageCheck({ result: { kind: PAGE_CHECK.difficultToRead, validation: validation('document'), quality: quality('difficultToRead') } })
    assert.match(html, /المستند صعب القراءة/)
    assert.match(html, /هذا مستند صالح ولن يُرفض/)
    assert.match(html, /مسار المراجعة والتصحيح اليدوي المعتمد/)
    assert.match(html, /متابعة بهذه الصفحة/)
    assert.deepEqual(actionsIn(html), ['keep', 'recapture', 'edit'])
    assert.doesNotMatch(html, /alert--error/)
  })

  test('quality assessment failed: the document is confirmed; continue without assessment, retry or recapture', async () => {
    const html = await pageCheck({ result: { kind: PAGE_CHECK.qualityFailed, validation: validation('document'), code: 'assistUnavailable' } })
    assert.match(html, /تعذّر تقييم جودة الصورة/)
    assert.match(html, /متابعة دون تقييم/)
    assert.deepEqual(actionsIn(html), ['keep', 'retry', 'recapture', 'edit'])
  })

  test('blocked by the policy: explains why, the page is safe; only a policy re-check or editing', async () => {
    const html = await pageCheck({ result: { kind: PAGE_CHECK.blocked, policyStatus: POLICY_STATUS.internetAvailable } })
    assert.match(html, /تعذّر فحص الصفحة الآن/)
    assert.match(html, /صفحتك محفوظة ولم تُفقد/)
    assert.match(html, /الالتقاط ممنوع: الإنترنت متاح/)
    assert.deepEqual(actionsIn(html), ['recheckPolicy', 'edit'])
  })

  test('a simulated result is labelled as a simulation; a real one is not', async () => {
    const simulated = await pageCheck({ result: { kind: PAGE_CHECK.difficultToRead, validation: validation('document', 'simulation'), quality: quality('difficultToRead', [], 'simulation') } })
    assert.match(simulated, /نتيجة محاكاة للتطوير \(مُبرمجة مسبقًا\)، وليست تصنيفًا حقيقيًا بالذكاء الاصطناعي/)
    const real = await pageCheck({ result: { kind: PAGE_CHECK.difficultToRead, validation: validation('document'), quality: quality('difficultToRead') } })
    assert.doesNotMatch(real, /محاكاة/)
  })

  test('English: the same states, left to right', async () => {
    const html = await pageCheck({ result: { kind: PAGE_CHECK.nonDocument, validation: validation('nonDocument') } }, 'en')
    assert.match(html, /The image is not a document/)
    assert.match(await pageCheck({ result: { kind: PAGE_CHECK.difficultToRead, validation: validation('document'), quality: quality('difficultToRead') } }, 'en'), /valid document and it will not be rejected/)
    assert.match(await pageCheck({ result: { kind: PAGE_CHECK.uncertain, validation: validation('uncertain') } }, 'en'), /This is a document page, continue/)
  })

  test('the translations cover every outcome, issue, action and policy state in both languages', () => {
    for (const language of ['ar', 'en']) {
      const { check, policy } = translations[language].capture
      for (const kind of Object.values(PAGE_CHECK)) if (kind !== PAGE_CHECK.accepted) assert.ok(check[kind]?.title && check[kind]?.text, `${language} ${kind}`)
      for (const action of new Set(Object.values(PAGE_CHECK_ACTIONS).flat())) assert.ok(check[action], `${language} action ${action}`)
      for (const issue of ['blur', 'poorLighting', 'glare', 'wrongOrientation', 'incompleteCapture', 'lowResolution']) assert.ok(check.issues[issue], `${language} ${issue}`)
      for (const status of ['internetAvailable', 'serverUnavailable', 'unknown', 'deviceRevoked']) assert.ok(policy[status].title && policy[status].text, `${language} ${status}`)
      for (const code of ['capturePolicyDenied', 'capturePolicyUnknown', 'assistUnavailable']) assert.ok(translations[language].captureErrors[code], `${language} ${code}`)
    }
  })
})

describe('the capture policy notice', () => {
  const notice = (status, props = {}, language) => render('/src/components/capture/PolicyNotice.jsx', 'PolicyNotice', { policy: policyOf(status), onRecheck: noop, ...props }, { language })

  test('nothing is shown while capture is permitted', async () => {
    assert.equal((await notice('permitted')).trim(), '')
  })

  test('Internet available, server unreachable, unknown and revoked each have their own Arabic text; none of them reads as permission', async () => {
    assert.match(await notice('internetAvailable'), /الالتقاط ممنوع: الإنترنت متاح[\s\S]*الشبكة المؤسسية المحلية دون إنترنت[\s\S]*صفحاتك الملتقطة محفوظة على الجهاز ولن تُفقد/)
    assert.match(await notice('serverUnavailable'), /تعذّر الوصول إلى خادم المؤسسة[\s\S]*لا يُسمح بالالتقاط أو الإرسال/)
    const unknown = await notice('unknown')
    assert.match(unknown, /تعذّر التأكد من سياسة الالتقاط[\s\S]*ولا يُعد ذلك إذنًا/)
    assert.match(unknown, /alert--warning/)
    const revoked = await notice('deviceRevoked')
    assert.match(revoked, /أُلغي اعتماد هذا الجهاز/)
    assert.doesNotMatch(revoked, /إعادة التحقق/, 'a revoked device cannot "check again"')
  })

  test('the re-check button, its busy state, and the simulation label', async () => {
    assert.match(await notice('internetAvailable'), /إعادة التحقق/)
    const busy = await notice('unknown', { policy: policyOf('unknown', { checking: true }) })
    assert.match(busy, /جارٍ التحقق من سياسة الالتقاط/)
    assert.match(busy, /disabled/)
    assert.match(await notice('internetAvailable', { simulated: true }), /محاكاة للتطوير وليس فرضًا حقيقيًا للسياسة/)
    assert.doesNotMatch(await notice('internetAvailable'), /محاكاة/)
    assert.match(await notice('internetAvailable', {}, 'en'), /Capture is prohibited: Internet access is available/)
  })
})

describe('the station gates capture and submission on the policy', () => {
  const CONFIG = { maxFileSizeMb: 10, maxSelectedPages: 100, uploadsAvailable: true, reason: null }
  const IDLE = { status: 'idle', code: null, outcome: null, answer: null }
  const workspace = (props = {}, language) =>
    render('/src/station/StationWorkspace.jsx', 'StationWorkspace', { config: CONFIG, configStatus: 'ready', onReloadConfig: noop, document: null, submission: IDLE, isMock: false, onCaptured: noop, onSubmit: noop, onDiscard: noop, onCaptureAnother: noop, onSelectionChange: noop, ...props }, { language })
  const captureButton = (html) => /<button[^>]*station-capture-button[^>]*>/.exec(html)?.[0] ?? ''
  const doc = (extra = {}) => ({ id: 'd1', file: new File([new Uint8Array(2048)], 'scan.pdf', { type: 'application/pdf' }), pageCount: 3, holderId: 'u1', submissionId: 'k1', ...extra })

  test('permitted: the capture button is enabled and no notice is shown', async () => {
    const html = await workspace({ policy: monitorOf(policyOf('permitted')), service: {} })
    assert.doesNotMatch(captureButton(html), /disabled/)
    assert.doesNotMatch(html, /policy-notice/)
  })

  test('Internet available, unreachable, unknown, revoked, and a station WITHOUT a policy monitor: the capture button is disabled and the reason is shown', async () => {
    for (const status of ['internetAvailable', 'serverUnavailable', 'unknown', 'deviceRevoked']) {
      const html = await workspace({ policy: monitorOf(policyOf(status)), service: {} })
      assert.match(captureButton(html), /disabled/, status)
      assert.match(html, new RegExp(`data-policy-status="${status}"`), status)
    }
    const none = await workspace({})
    assert.match(captureButton(none), /disabled/, 'no policy monitor = the policy is not verified = no capture')
  })

  test('before the first answer the station says it is checking the policy, not that the policy is unknown', async () => {
    const html = await workspace({ policy: monitorOf(policyOf('unknown', { checkedAt: null, checking: true })), service: {} })
    assert.match(html, /جارٍ التحقق من سياسة الالتقاط/)
    assert.doesNotMatch(html, /policy-notice/)
    assert.match(captureButton(html), /disabled/)
  })

  test('a held document: "Submit" is enabled only while permitted; otherwise it says why and the document stays', async () => {
    const submit = (html) => /<button[^>]*station-submit[^>]*>/.exec(html)?.[0] ?? ''
    const permitted = await workspace({ document: doc(), policy: monitorOf(policyOf('permitted')), service: {} })
    assert.ok(permitted.includes('scan.pdf'))
    assert.doesNotMatch(permitted, /الإرسال متوقف/, 'no policy hint while permitted (the button itself waits for the PDF page count in this render)')
    for (const status of ['internetAvailable', 'serverUnavailable', 'unknown']) {
      const html = await workspace({ document: doc(), policy: monitorOf(policyOf(status)), service: {} })
      assert.match(submit(html), /disabled/, status)
      assert.match(html, /الإرسال متوقف حتى يُؤكَّد أن الالتقاط مسموح على هذه الشبكة/, status)
      assert.ok(html.includes('scan.pdf'), 'the document is still held')
      assert.match(html, /إلغاء المستند|تجاهل|حذف/, 'the employee can still discard it')
    }
  })

  test('a refused submission (policy) is explained with the captureErrors text and the document stays', async () => {
    const html = await workspace({ document: doc(), policy: monitorOf(policyOf('internetAvailable')), service: {}, submission: { status: 'failed', code: 'capturePolicyDenied', outcome: 'refused', answer: null } })
    assert.match(html, /الالتقاط والإرسال ممنوعان لأن الإنترنت متاح على هذه الشبكة/)
    assert.ok(html.includes('scan.pdf'))
  })

  test('hard-to-read pages are flagged on the held document (manual-processing note), not as an error', async () => {
    const html = await workspace({ document: doc({ assessment: { pageCount: 3, manualProcessingAdvised: true, pages: [] } }), policy: monitorOf(policyOf('permitted')), service: {} })
    assert.match(html, /صفحات صعبة القراءة: سيُنبَّه إليها عند المعالجة/)
  })
})

describe('the review shows what the checks found', () => {
  test('badges: hard to read, low quality, not assessed, confirmed by the employee', async () => {
    const page = (id, assessment) => ({ id, url: `blob:${id}`, thumbUrl: `blob:t${id}`, assessment })
    const base = { validation: { outcome: 'document', confirmedByEmployee: false, evaluatedBy: 'ai' }, quality: { outcome: 'acceptable', issues: [], evaluatedBy: 'ai' } }
    const show = async (assessment) => render('/src/components/capture/ReviewView.jsx', 'ReviewView', { pages: [page('a', assessment)], selectedId: 'a', onSelect: noop, onMove: noop, onEdit: noop, onRetake: noop, onDelete: noop, onAddPage: noop, onGenerate: noop })
    assert.match(await show({ ...base, quality: { outcome: 'difficultToRead', issues: [], evaluatedBy: 'ai' } }), /data-badge="difficultToRead"[^>]*>قراءة صعبة/)
    assert.match(await show({ ...base, quality: { outcome: 'lowQuality', issues: ['blur'], evaluatedBy: 'ai' } }), /data-badge="lowQuality"[^>]*>جودة منخفضة/)
    assert.match(await show({ ...base, quality: { outcome: 'unavailable', issues: [], evaluatedBy: null } }), /data-badge="unassessed"[^>]*>دون تقييم/)
    assert.match(await show({ ...base, validation: { outcome: 'uncertain', confirmedByEmployee: true, evaluatedBy: 'ai' } }), /data-badge="uncertain"[^>]*>اعتمدتها أنت/)
    assert.doesNotMatch(await show(base), /data-badge/)
    assert.doesNotMatch(await show(undefined), /data-badge/)
  })
})
