// Batch E / Wave 2: what the server-side archive page shows in each state it can be rendered in without a browser (the first
// render). Interactions (typing, paging, the filter reset, an error and its retry) need a real browser: see
// scripts/browser-checks/http-mode.check.mjs (against the contract server) and documents.check.mjs (the simulation).

import { realpathSync } from 'node:fs'
import assert from 'node:assert/strict'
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

const EMPLOYEE = { id: 'u1', displayName: 'علي حسن', role: 'employee' }
const noop = () => {}
const auth = { status: 'authenticated', user: EMPLOYEE, error: null, isSubmitting: false, sessionExpiring: false, login: noop, logout: noop, reauthenticate: noop, clearError: noop, retryInitialize: noop, devAccounts: null, devReset: null }

async function load(file) {
  if (!modules.has(file)) modules.set(file, await server.ssrLoadModule(file))
  return modules.get(file)
}

async function renderArchive(service, language = 'ar') {
  const Page = (await load('/src/pages/DocumentArchivePage.jsx')).default
  const tree = h(AuthContext.Provider, { value: auth }, h(router.MemoryRouter, { initialEntries: ['/archive'] }, h(Page, { service })))
  if (language === 'ar') return renderToString(h(LanguageProvider, null, tree))
  return renderToString(h(LanguageContext.Provider, { value: { language, direction: 'ltr', setLanguage: noop } }, tree))
}

const summary = (index) => ({ id: `d${index}`, name: `مستند رقم ${index}.pdf`, ownerId: 'u1', state: 'readyForReview', workflowPhase: 'completed', approvalStatus: 'none', documentType: 'invoice', createdAt: `2026-01-${String(10 + (index % 18)).padStart(2, '0')}T00:00:00.000Z`, updatedAt: '2026-01-20T00:00:00.000Z', revision: 1, totalPages: 2, selectedCount: 2, reviewedCount: 0, versionCount: 0, fileKind: 'pdf' })

// What a real (HTTP) adapter looks like to the page: no synchronous peek, answers later.
const httpLike = (extra = {}) => ({ isMock: false, listPage: () => new Promise(() => {}), subscribe: () => noop, ...extra })

describe('the archive page, first render', () => {
  test('a service that cannot answer at once (the HTTP adapter): a loading state, the filter form already usable, no simulation notice', async () => {
    const html = await renderArchive(httpLike())
    assert.match(html, /role="status"/)
    assert.match(html, /جارٍ التحميل/)
    assert.match(html, /role="search"/)
    assert.match(html, /type="search"/)
    assert.doesNotMatch(html, /محاكاة/)
    assert.doesNotMatch(html, /queue-list/)
  })

  test('filters offered: name, type (the functional classes + unclassified), state (every state but Pending), two UPLOAD dates, and the sort', async () => {
    const html = await renderArchive(httpLike())
    for (const label of ['بحث بالاسم', 'نوع المستند', 'الحالة', 'من تاريخ الرفع', 'إلى تاريخ الرفع', 'الترتيب']) assert.match(html, new RegExp(label))
    for (const label of ['فاتورة', 'شهادة', 'عقد', 'طلب إداري', 'غير مصنّف']) assert.match(html, new RegExp(label))
    for (const label of ['الأحدث رفعًا أولًا', 'الأقدم رفعًا أولًا', 'الاسم \\(أبجديًا\\)']) assert.match(html, new RegExp(label))
    const states = /<select[^>]*>[\s\S]*?<\/select>/g
    const stateSelect = [...html.matchAll(states)].map((match) => match[0]).find((markup) => markup.includes('قيد المعالجة'))
    assert.doesNotMatch(stateSelect, /قيد الانتظار/)
    assert.equal((html.match(/type="date"/g) ?? []).length, 2)
  })

  test('with the first page available at once (the simulation): the rows, the summary, and page controls when there is more than one page', async () => {
    const items = Array.from({ length: 25 }, (_, index) => summary(index + 1))
    const html = await renderArchive({ isMock: true, listPage: async () => ({ items, total: 60, page: 1, pageSize: 25 }), peekPage: () => ({ items, total: 60, page: 1, pageSize: 25 }), subscribe: () => noop })
    assert.equal((html.match(/<li class="card queue-item"/g) ?? []).length, 25)
    assert.match(html, /يعرض (25|٢٥) من (60|٦٠) مستند/)
    assert.match(html, /aria-label="التنقل بين صفحات الأرشيف"/)
    assert.match(html, /صفحة (1|١) من (3|٣)/)
    assert.match(html, /<button[^>]*disabled=""[^>]*>السابق<\/button>/) // page 1: no previous
    assert.doesNotMatch(html, /<button[^>]*disabled=""[^>]*>التالي<\/button>/)
    assert.match(html, /محاكاة/) // the simulation says so
  })

  test('a single page has no page controls; an empty archive says so (and offers nothing to reset)', async () => {
    const one = await renderArchive({ isMock: true, listPage: async () => ({ items: [summary(1)], total: 1, page: 1, pageSize: 25 }), peekPage: () => ({ items: [summary(1)], total: 1, page: 1, pageSize: 25 }), subscribe: () => noop })
    assert.doesNotMatch(one, /archive-pagination/)
    const empty = await renderArchive({ isMock: true, listPage: async () => ({ items: [], total: 0, page: 1, pageSize: 25 }), peekPage: () => ({ items: [], total: 0, page: 1, pageSize: 25 }), subscribe: () => noop })
    assert.match(empty, /لا توجد مستندات في الأرشيف حاليًا/)
    assert.doesNotMatch(empty, /مسح البحث والتصفية<\/button>/)
  })

  test('English renders the same page (LTR labels, no Arabic-only text left over)', async () => {
    const html = await renderArchive(httpLike(), 'en')
    for (const label of ['Search by name', 'Document type', 'Uploaded from', 'Uploaded until', 'Sort']) assert.match(html, new RegExp(label))
    assert.match(html, /Newest upload first/)
    assert.match(html, /Loading/)
  })

  test('the page never filters by itself: every row it shows came from the service (an employee\'s own scoping is the server\'s job)', async () => {
    const foreign = { ...summary(7), ownerId: 'someone-else', name: 'مستند موظف آخر.pdf' }
    const html = await renderArchive({ isMock: false, peekPage: () => ({ items: [foreign], total: 1, page: 1, pageSize: 25 }), listPage: async () => ({ items: [foreign], total: 1, page: 1, pageSize: 25 }), subscribe: () => noop })
    assert.match(html, /مستند موظف آخر/) // whatever the server returned is shown: filtering is not a screen concern
  })
})

describe('REGRESSION (found by the HTTP-mode browser check): the error state of every load-and-show screen renders', () => {
  test('ResourceState shows the failure message and a retry button instead of crashing with a ReferenceError', async () => {
    const { ResourceState } = await load('/src/components/common/ResourceState.jsx')
    const render = (resource) => renderToString(h(LanguageProvider, null, h(ResourceState, { resource }, h('p', null, 'READY-CONTENT'))))
    const failed = render({ status: 'error', error: 'network', reload: noop })
    assert.match(failed, /تعذر الوصول إلى الخادم/) // the message of the failure, in Arabic
    assert.match(failed, /إعادة المحاولة/) // and a retry button
    assert.doesNotMatch(failed, /READY-CONTENT/)
    assert.match(render({ status: 'error', error: 'something-new', reload: noop }), /alert/) // an unknown code reads as unknown, not a crash
    assert.match(render({ status: 'loading' }), /role="status"/)
    assert.match(render({ status: 'ready' }), /READY-CONTENT/)
  })
})
