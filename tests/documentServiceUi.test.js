// Batch E / Wave 1: the hooks and screens built on the asynchronous document service, rendered to HTML through Vite's SSR
// loader (as in documentUi.test.js). Effects do not run in a server render, so what is asserted here is the FIRST render:
// "loading" when the adapter cannot answer at once (an HTTP adapter), real data when it already holds it (the development
// simulation), and the same loading/missing/forbidden decisions the review screen relies on. The asynchronous behaviour
// (stale answers, cancellation, failures) is tested without React in liveResource.test.js.

import { realpathSync } from 'node:fs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { after, before, describe, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { createMemoryDocumentStore } from '../src/services/documentStore.js'
import { makeSnapshot } from './sessionHelpers.js'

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

const EMPLOYEE = { id: 'demo-employee', displayName: 'علي حسن', role: 'employee' }
const noop = () => {}
const auth = (extra = {}) => ({ status: 'authenticated', user: EMPLOYEE, error: null, isSubmitting: false, sessionExpiring: false, login: noop, logout: noop, reauthenticate: noop, clearError: noop, retryInitialize: noop, devAccounts: null, devReset: null, ...extra })

async function load(file) {
  if (!modules.has(file)) modules.set(file, await server.ssrLoadModule(file))
  return modules.get(file)
}

async function render(element, { language = 'ar', authValue = auth() } = {}) {
  const tree = h(AuthContext.Provider, { value: authValue }, h(router.MemoryRouter, { initialEntries: ['/'] }, element))
  if (language === 'ar') return renderToString(h(LanguageProvider, null, tree))
  return renderToString(h(LanguageContext.Provider, { value: { language, direction: 'ltr', setLanguage: noop } }, tree))
}

// A service that cannot answer synchronously, like the HTTP adapter.
const slowService = (overrides = {}) => ({ isMock: false, list: () => new Promise(() => {}), getSummary: () => new Promise(() => {}), getMeta: () => new Promise(() => {}), getDocument: () => new Promise(() => {}), subscribe: () => noop, getSessionStore: () => ({ isDurable: true }), ...overrides })

describe('the hooks\' first render', () => {
  test('the document list is "loading" for an adapter that cannot answer at once, and ready with data for one that can', async () => {
    const { useDocumentListState } = await load('/src/hooks/useDocumentListState.js')
    const Probe = ({ service }) => {
      const state = useDocumentListState({ service })
      return h('p', null, `${state.status}:${state.items.length}`)
    }
    assert.match(await render(h(Probe, { service: slowService() })), /loading:0/)
    const items = [{ id: 'a' }, { id: 'b' }]
    assert.match(await render(h(Probe, { service: slowService({ peekSummaries: () => items }) })), /ready:2/)
    assert.match(await render(h(Probe, { service: slowService({ peekSummaries: () => [] }) })), /ready:0/) // empty is "ready", not "loading"
  })

  test('the summary of one document: loading, unknown (ready with null), or known', async () => {
    const { useDocumentSummary } = await load('/src/hooks/useDocumentSummary.js')
    const Probe = ({ service }) => {
      const { status, summary } = useDocumentSummary('d1', { service })
      return h('p', null, `${status}:${summary?.id ?? 'none'}`)
    }
    assert.match(await render(h(Probe, { service: slowService() })), /loading:none/)
    assert.match(await render(h(Probe, { service: slowService({ peekSummary: () => null }) })), /ready:none/)
    assert.match(await render(h(Probe, { service: slowService({ peekSummary: () => ({ id: 'd1' }) }) })), /ready:d1/)
  })

  test('the metadata is null until it is known', async () => {
    const { useDocumentMeta } = await load('/src/hooks/useDocumentSummary.js')
    const Probe = ({ service }) => h('p', null, String(useDocumentMeta('d1', { service })?.attempts?.length ?? 'null'))
    assert.match(await render(h(Probe, { service: slowService() })), />null</)
    assert.match(await render(h(Probe, { service: slowService({ peekMeta: () => ({ attempts: [{}, {}] }) }) })), />2</)
  })
})

describe('the review session hook decides what the review address shows', () => {
  function recordService() {
    const store = createMemoryDocumentStore()
    const mine = store.create({ name: 'a.pdf', snapshot: makeSnapshot({ selectedPages: [1, 2], totalPages: 2 }), ownerId: EMPLOYEE.id })
    const theirs = store.create({ name: 'b.pdf', snapshot: makeSnapshot({ selectedPages: [1], totalPages: 1 }), ownerId: 'someone-else' })
    const broken = store.create({ name: 'c.pdf', snapshot: { schemaVersion: '0.1' }, ownerId: EMPLOYEE.id })
    return { ids: { mine, theirs, broken }, service: slowService({ peekDocument: (id) => store.get(id), getSessionStore: () => store }) }
  }
  async function statusOf(service, id, language = 'ar') {
    const { useReviewSession } = await load('/src/hooks/useReviewSession.js')
    const Probe = () => h('p', null, useReviewSession(id, { service }).status)
    return render(h(Probe), { language })
  }

  test('an adapter that must wait gives "loading" first (no session is created from nothing)', async () => {
    assert.match(await statusOf(slowService(), 'd1'), />loading</)
  })

  test('a known document of the signed-in employee opens; an unknown one is "missing"; someone else\'s is "forbidden"; invalid content is an "error"', async () => {
    const { service, ids } = recordService()
    assert.match(await statusOf(service, ids.mine), />ready</)
    assert.match(await statusOf(service, 'nope'), />missing</)
    assert.match(await statusOf(service, ids.theirs), />forbidden</)
    assert.match(await statusOf(service, ids.broken), />error</)
  })
})

describe('the re-authentication gate (Decision 51: expired authentication hides the document, nothing is discarded)', () => {
  const expired = (recovery, extra = {}) => auth({ status: 'expired', sessionExpiring: true, error: 'sessionExpired', recovery, ...extra })
  const reauthPhase = { phase: 'reauth', reason: null, canViewReadOnly: false }

  test('it renders nothing while authentication is fine', async () => {
    const { ReauthGate } = await load('/src/components/auth/ReauthGate.jsx')
    assert.equal(await render(h(ReauthGate)), '')
  })

  test('while expired it explains the hidden document, the memory-only preservation and the reload limit, offers a same-user sign-in and an explicit (confirmed) discard, in both languages', async () => {
    const { ReauthGate } = await load('/src/components/auth/ReauthGate.jsx')
    const ar = await render(h(ReauthGate), { authValue: expired(reauthPhase) })
    assert.match(ar, /انتهت جلستك، وأُخفي محتوى المستند/)
    assert.match(ar, /ذاكرة هذا التبويب فقط/)
    assert.match(ar, /فستضيع هذه التعديلات نهائيًا/)
    assert.match(ar, /تسجيل الدخول واستعادة عملي/)
    assert.match(ar, /تسجيل الخروج وتجاهل التعديلات/)
    assert.match(ar, /type="password"/)
    assert.match(ar, /role="alertdialog"/)
    const en = await render(h(ReauthGate), { language: 'en', authValue: expired(reauthPhase) })
    assert.match(en, /the document was hidden/)
    assert.match(en, /memory of this tab only/)
    assert.match(en, /lost for good/)
    assert.match(en, /Sign in and recover my work/)
    assert.match(en, /Sign out and discard the edits/)
    const mismatch = await render(h(ReauthGate), { language: 'en', authValue: expired(reauthPhase, { error: 'sessionUserMismatch' }) })
    assert.match(mismatch, /not the credentials of the user who started this work/)
    const elsewhere = await render(h(ReauthGate), { language: 'en', authValue: expired(reauthPhase, { error: 'loggedOutElsewhere' }) })
    assert.match(elsewhere, /signed out in another tab/)
  })

  test('the gate never renders the password field while the account is being re-checked, and says what is being checked', async () => {
    const { ReauthGate } = await load('/src/components/auth/ReauthGate.jsx')
    const checking = await render(h(ReauthGate), { authValue: expired({ phase: 'revalidating', reason: null, canViewReadOnly: false }) })
    assert.doesNotMatch(checking, /type="password"/)
    assert.match(checking, /جارٍ التحقق قبل استعادة عملك/)
  })

  test('a failed re-check gives an Arabic reason for each case, keeps the edits, and offers read-only viewing only when it is safe', async () => {
    const { ReauthGate } = await load('/src/components/auth/ReauthGate.jsx')
    const expectations = {
      revisionConflict: [/نسخة أحدث/, true],
      lockHeld: [/يحرر مستخدم آخر/, true],
      lockLost: [/انتهى قفل التحرير/, true],
      permissionsChanged: [/تغيّرت صلاحيات حسابك/, false],
      accessLost: [/لم يعد هذا المستند متاحًا لك/, false],
      accountUnavailable: [/لم يعد بإمكان هذا الحساب/, false],
      network: [/تعذر الوصول إلى الخادم/, false],
    }
    for (const [reason, [pattern, readOnly]] of Object.entries(expectations)) {
      const html = await render(h(ReauthGate), { authValue: expired({ phase: 'blocked', reason, canViewReadOnly: readOnly }) })
      assert.match(html, pattern, reason)
      assert.match(html, /ما زالت محفوظة في ذاكرة هذا التبويب/, reason)
      assert.match(html, /إعادة التحقق/, reason)
      assert.equal(html.includes('عرض تعديلاتي للقراءة فقط'), readOnly, reason)
      assert.doesNotMatch(html, /type="password"/, reason)
    }
    const unknown = await render(h(ReauthGate), { authValue: expired({ phase: 'blocked', reason: 'somethingNew', canViewReadOnly: false }) })
    assert.match(unknown, /خطأ غير متوقع/)
  })
})

describe('the read-only recovery banner of the review page (Decision 51: preserved edits that could not be revalidated)', () => {
  test('it renders nothing while access is fine and after an explicit discard', async () => {
    const { AccessRecoveryBanner } = await load('/src/components/review/AccessRecoveryBanner.jsx')
    assert.equal(await render(h(AccessRecoveryBanner, { access: { status: 'ok', reason: null }, onRecheck() {}, onDiscard() {} })), '')
    assert.equal(await render(h(AccessRecoveryBanner, { access: { status: 'suspended', reason: null }, onRecheck() {}, onDiscard() {} })), '')
    assert.equal(await render(h(AccessRecoveryBanner, { access: { status: 'blocked', reason: 'discarded' }, onRecheck() {}, onDiscard() {} })), '')
  })

  test('blocked: it says why in Arabic and English, that nothing is saved or overwritten, and offers a new check and a (confirmed) discard', async () => {
    const { AccessRecoveryBanner } = await load('/src/components/review/AccessRecoveryBanner.jsx')
    const access = { status: 'blocked', reason: 'revisionConflict' }
    const ar = await render(h(AccessRecoveryBanner, { access, onRecheck() {}, onDiscard() {} }))
    assert.match(ar, /معروضة للقراءة فقط/)
    assert.match(ar, /نسخة أحدث/)
    assert.match(ar, /لن تُرسل إلى الخادم/)
    assert.match(ar, /إعادة التحقق/)
    assert.match(ar, /تجاهل تعديلاتي وتحميل نسخة الخادم/)
    assert.match(ar, /data-access-reason="revisionConflict"/)
    const en = await render(h(AccessRecoveryBanner, { access: { status: 'blocked', reason: 'lockHeld' }, onRecheck() {}, onDiscard() {} }), { language: 'en' })
    assert.match(en, /shown read-only/)
    assert.match(en, /Another user is editing/)
    assert.match(en, /Discard my edits and load the server version/)
    const unknown = await render(h(AccessRecoveryBanner, { access: { status: 'blocked', reason: 'somethingNew' }, onRecheck() {}, onDiscard() {} }))
    assert.match(unknown, /خطأ غير متوقع/)
  })
})

describe('the screens that list documents', () => {
  test('the dashboard and the correction queue still render the simulated documents at once (the development adapter peeks)', async () => {
    const dashboard = await render(h((await load('/src/pages/DashboardPage.jsx')).default))
    assert.match(dashboard, /state-counts/)
    assert.doesNotMatch(dashboard, /spinner/)
    const queue = await render(h((await load('/src/pages/CorrectionQueuePage.jsx')).default))
    assert.match(queue, /queue-list|queue-empty/)
    assert.doesNotMatch(queue, /auth-loading/)
  })
})
