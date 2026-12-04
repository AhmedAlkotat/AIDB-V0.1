// Final remediation, interface part. Components are rendered to HTML through Vite's SSR loader (as in ui.test.js).
//
//   H-1  a REAL (HTTP-mode) screen never calls an operation a simulation or demo; Mock mode keeps saying so; both languages
//   L-5  the sign-in screen shown when authentication expired is keyboard-usable (what can be checked without a browser;
//        the real focus behaviour is verified in a browser by scripts/browser-checks/decision51-mock.check.mjs)
//
// IMPORTANT: this proves wording and structure. Nothing here has been run against the real Backend.

import { realpathSync } from 'node:fs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { after, before, describe, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { mockKey } from '../src/i18n/modeKey.js'
import { translate, translations } from '../src/i18n/translations.js'
import { ACTION } from '../src/state/documentSession/documentReducer.js'
import { makeEditor } from './helpers.js'

// The drive letter must have the case Node itself uses (c:\ vs C:\), or React loads twice (one copy per spelling) and hooks fail.
const root = realpathSync.native(process.cwd())
const require = createRequire(`${root}/package.json`)
const React = require('react')
const { renderToString } = require('react-dom/server')
const h = React.createElement

let server
let LanguageContext
let AuthContext
const modules = new Map()

before(async () => {
  const { createServer } = await import(pathToFileURL(`${root}/node_modules/vite/dist/node/index.js`).href)
  server = await createServer({ root, appType: 'custom', server: { middlewareMode: true, hmr: false }, logLevel: 'error', optimizeDeps: { noDiscovery: true } })
  ;({ LanguageContext } = await server.ssrLoadModule('/src/contexts/languageContext.js'))
  ;({ AuthContext } = await server.ssrLoadModule('/src/contexts/authContext.js'))
})
after(async () => {
  await server?.close()
})

const noop = () => {}
const LANGUAGES = [
  ['ar', 'rtl'],
  ['en', 'ltr'],
]
// What marks a text as describing a simulation, a demonstration or a not-yet-connected stage, in either language.
const SIMULATION_WORDS = /simulat|\bdemo\b|demonstrat|this stage|this phase|later phase|browser tab|made-up|محاكا|تجريب|ذاكرة المتصفح|هذه المرحلة|مرحلة لاحقة/i

async function render(file, exportName, props, { language = 'ar', auth = null } = {}) {
  if (!modules.has(file)) modules.set(file, await server.ssrLoadModule(file))
  const direction = language === 'ar' ? 'rtl' : 'ltr'
  let tree = h(modules.get(file)[exportName], props)
  if (auth) tree = h(AuthContext.Provider, { value: auth }, tree)
  return renderToString(h(LanguageContext.Provider, { value: { language, direction, setLanguage: noop } }, tree))
}
const decode = (html) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')

describe('H-1: the wording of a REAL service never describes a simulation (both languages)', () => {
  // Every key whose text used to describe a simulation although a real service shows it, with the key of its simulation wording.
  const MODE_KEYS = [
    'backups.creating', 'backups.notice.created', 'backups.notice.createFailed', 'backups.notice.verified', 'backups.config.encryptionText', 'backups.empty.text',
    'backups.restore.progressTitle', 'backups.restore.done', 'review.approval.notice.approved.text', 'review.forbidden.text', 'review.missing.text',
    'review.processing.running', 'review.processing.retry', 'review.processing.reprocess', 'review.processing.start', 'review.processing.comparison.intro', 'upload.autoClassify.text',
  ]

  for (const [language] of LANGUAGES) {
    test(`[${language}] the shared key of every mode-dependent text is accurate wording for the real service, and its Mock key keeps the simulation wording`, () => {
      for (const key of MODE_KEYS) {
        const real = translate(language, key, { attempt: 1 })
        const mock = translate(language, `${key}Mock`, { attempt: 1 })
        assert.notEqual(real, key, `${key} has no ${language} text`)
        assert.notEqual(mock, `${key}Mock`, `${key}Mock has no ${language} text`)
        assert.doesNotMatch(real, SIMULATION_WORDS, `${key} (${language}) still reads like a simulation: ${real}`)
        assert.match(mock, SIMULATION_WORDS, `${key}Mock (${language}) should keep saying it is a simulation: ${mock}`)
      }
    })
  }

  test('mockKey picks the simulation wording ONLY when isMock is exactly true: a service that does not say so is treated as real', () => {
    assert.equal(mockKey('backups.creating', true), 'backups.creatingMock')
    for (const value of [false, undefined, null, 0, 'true', {}]) assert.equal(mockKey('backups.creating', value), 'backups.creating')
  })

  test('the new wording that replaces the simulation text exists in both languages: the real restore warning and the approval note', () => {
    for (const [language] of LANGUAGES) {
      for (const key of ['backups.restore.realWarning', 'review.approval.serverNote', 'review.processing.connectionLostTitle', 'review.processing.connectionLostText']) {
        assert.notEqual(translate(language, key), key, `${key} (${language})`)
        assert.doesNotMatch(translate(language, key), SIMULATION_WORDS, key)
      }
    }
  })

  test('a text that mentions a simulation, a demonstration or "this stage" may only live under a key that is reviewed as simulation-only (nothing new slips into a real screen)', () => {
    const allowed = [
      /Mock$/, // the simulation wording of a mode-dependent text
      /\.(simulation|simulated|simulatedText|simulatedTitle|simulatedNote|temporaryNote|temporaryTitle|mockNote|jsonNote)$/, // shown only while service.isMock
      /^simulation\./, /^common\.demoData$/, /^employees\.mock\./, /\.dev\./, /^auth\.dev\./, /^upload\.dev\./, /^review\.mockTools\./, /^templates\.simulated$/,
      // not simulation wording: accurate statements about the real system, reviewed one by one
      /^auth\.reauth\.blocked\.preserved$/, // "nothing was sent to the server and no server content was replaced"
      /^review\.approval\.noBackend$/, // the Mock-only approval note (a real service shows review.approval.serverNote)
      /^review\.approval\.notice\.notConnected\.text$/, // the not-connected stub only
      /^upload\.processing\.notConnectedText$/, // the not-connected stub only
      // Batch 2: the guest DEMONSTRATION MODE is a real, named feature of the product (a temporary, isolated session), not a simulation of a
      // missing service: its texts say "demonstration" / "temporary" because that is what the mode is. Reviewed as a group.
      /^guest\./, /^auth\.login\.guest\./, /^roles\.guest$/, /^auth\.errors\.guest(Disabled|SessionEnded)$/, /^audit\.actions\.guest(SessionStarted|SessionEnded)$/, /^systemSettings\.guest\./, /^workflow\.errors\.guestLimitReached$/,
      /^review\.save\.temporaryShort$/, /^review\.leave\.reasons\.temporaryStorage$/, // shown only while the store is not durable (Mock)
    ]
    const offenders = []
    const walk = (value, path, language) => {
      for (const [key, item] of Object.entries(value)) {
        const full = path ? `${path}.${key}` : key
        if (typeof item === 'string') {
          if (SIMULATION_WORDS.test(item) && !allowed.some((pattern) => pattern.test(full))) offenders.push(`${language}:${full}`)
        } else if (item && typeof item === 'object') walk(item, full, language)
      }
    }
    for (const [language] of LANGUAGES) walk(translations[language], '', language)
    assert.deepEqual(offenders, [])
  })

  for (const [language] of LANGUAGES) {
    test(`[${language}] the restore confirmation: Mock says it is a simulation, the real service warns plainly that real data will be replaced`, async () => {
      const backup = { id: 'b1', createdAt: '2026-05-30T02:00:00.000Z', status: 'completed', type: 'scheduled', locations: ['local'], sizeBytes: 1024, protected: false }
      const show = (service) => render('/src/components/admin/RestoreDialog.jsx', 'RestoreDialog', { backup, service, onClose: noop, onFinished: noop }, { language }).then(decode)
      const mock = await show({ isMock: true })
      assert.match(mock, /data-restore-warning="simulation"/)
      assert.match(mock, new RegExp(translate(language, 'backups.restore.simulation').slice(0, 14)))
      for (const service of [{ isMock: false }, {}, undefined]) {
        const real = await show(service)
        assert.match(real, /data-restore-warning="real"/)
        assert.ok(real.includes(translate(language, 'backups.restore.realWarning')), 'the plain warning about real data is shown')
        assert.ok(real.includes(translate(language, 'backups.restore.points.dataLoss', { date: '' }).slice(0, 12)), 'the consequences are still listed')
        assert.doesNotMatch(real, SIMULATION_WORDS)
        assert.match(real, /type="checkbox"/, 'the explicit acknowledgement is still required')
        assert.match(real, /<button type="submit" class="button button--danger" disabled=""/, 'the destructive button is off until the acknowledgement is ticked')
      }
    })

    test(`[${language}] the approval panel: Mock says approval is simulated, the real service says the server records it`, async () => {
      const props = { eligibility: { eligible: true, blockers: [], reviewedCount: 3, totalPages: 3 }, isApproved: false, canCreateNewVersion: false, role: 'employee', onApprove: noop, onNewVersion: noop }
      const mock = decode(await render('/src/components/review/ApprovalPanel.jsx', 'ApprovalPanel', { ...props, isMock: true }, { language }))
      assert.ok(mock.includes(translate(language, 'review.approval.noBackend')))
      for (const isMock of [false, undefined]) {
        const real = decode(await render('/src/components/review/ApprovalPanel.jsx', 'ApprovalPanel', { ...props, isMock }, { language }))
        assert.ok(real.includes(translate(language, 'review.approval.serverNote')))
        assert.doesNotMatch(real, SIMULATION_WORDS)
      }
    })

    test(`[${language}] the processing panel: the buttons and the running text say "(demo)" only in Mock mode`, async () => {
      const editor = makeEditor()
      const idle = editor.page(1)
      editor.dispatch({ type: ACTION.pageProcessingStatusSet, pageNumber: 1, status: 'processing', errorCode: null })
      const running = editor.page(1)
      const base = { isApproved: false, notice: null, candidate: null, onProcess: noop, onDismissNotice: noop, onAccept: noop, onKeep: noop }
      for (const isMock of [true, false]) {
        const startHtml = decode(await render('/src/components/review/ProcessingPanel.jsx', 'ProcessingPanel', { ...base, page: idle, isMock }, { language }))
        const runningHtml = decode(await render('/src/components/review/ProcessingPanel.jsx', 'ProcessingPanel', { ...base, page: running, isMock }, { language }))
        const start = translate(language, mockKey('review.processing.start', isMock))
        assert.ok(startHtml.includes(start), `the button reads "${start}"`)
        assert.ok(runningHtml.includes(translate(language, mockKey('review.processing.running', isMock))))
        if (isMock) assert.match(startHtml + runningHtml, SIMULATION_WORDS)
        else assert.doesNotMatch(startHtml + runningHtml, SIMULATION_WORDS)
      }
    })
  }

  test('the connection-lost notice of a reprocessing says the result may still arrive, that nothing was cancelled or failed, and is not the failure text', () => {
    for (const [language] of LANGUAGES) {
      const text = translate(language, 'review.processing.connectionLostText')
      assert.notEqual(text, translate(language, 'review.processing.reprocessFailedText'))
      assert.notEqual(translate(language, 'review.processing.connectionLostTitle'), translate(language, 'review.processing.reprocessFailedTitle'))
      assert.match(text, language === 'ar' ? /لم تُلغَ المعالجة ولم يُبلَّغ عن فشلها/ : /not cancelled and was not reported as failed/)
    }
  })
})

describe('L-5: the expired-session sign-in screen is usable from the keyboard', () => {
  const expired = (recovery, extra = {}) => ({ status: 'expired', user: { id: 'u1', displayName: 'x', role: 'employee' }, error: null, isSubmitting: false, recovery, login: noop, logout: noop, reauthenticate: noop, retryRevalidation: noop, keepEditsReadOnly: noop, ...extra })

  for (const [language] of LANGUAGES) {
    test(`[${language}] every step has a focusable heading (tabindex -1) so focus can be moved there, and nothing of the document is in the page`, async () => {
      for (const phase of ['reauth', 'revalidating', 'blocked']) {
        const html = await render('/src/components/auth/ReauthGate.jsx', 'ReauthGate', {}, { language, auth: expired({ phase, reason: phase === 'blocked' ? 'network' : null, canViewReadOnly: true }) })
        assert.match(html, /<h1 id="reauth-title"[^>]*tabindex="-1"/, phase)
        assert.match(html, /role="alertdialog"/)
        assert.match(html, /aria-modal="true"/)
        assert.match(html, new RegExp(`data-auth-gate="${phase}"`))
      }
    })
  }

  test('the blocked step marks the check-again button as the primary control, which receives focus first', async () => {
    const html = await render('/src/components/auth/ReauthGate.jsx', 'ReauthGate', {}, { auth: expired({ phase: 'blocked', reason: 'revisionConflict', canViewReadOnly: true }) })
    assert.match(html, /<button[^>]*data-gate-primary[^>]*>/)
  })

  test('the account field comes before the password field and neither is a hidden or disabled control while the step is open', async () => {
    const html = await render('/src/components/auth/ReauthGate.jsx', 'ReauthGate', {}, { auth: expired({ phase: 'reauth', reason: null, canViewReadOnly: false }) })
    assert.ok(html.indexOf('name="identifier"') > 0 && html.indexOf('name="identifier"') < html.indexOf('name="password"'))
    assert.doesNotMatch(html, /<input[^>]*name="(identifier|password)"[^>]*disabled/)
  })

  test('nothing renders when authentication is not expired', async () => {
    const html = await render('/src/components/auth/ReauthGate.jsx', 'ReauthGate', {}, { auth: { ...expired(null), status: 'authenticated' } })
    assert.equal(html, '')
  })
})
