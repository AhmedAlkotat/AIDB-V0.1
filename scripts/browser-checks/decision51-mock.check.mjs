// Browser check (Mock mode, dev server): Decision 51 and cross-tab logout with the development simulations, in a real browser.
//
//   npm run dev -- --port 5199        (terminal 1)
//   node scripts/browser-checks/decision51-mock.check.mjs
//
// The HTTP-mode equivalents (real 401s, the real refresh cookie, two tabs) are in cross-tab.check.mjs and http-mode.check.mjs. Mock mode has no
// server to reject a session, so the review page's development tools offer "Simulate an expired session", which does exactly what an HTTP 401
// does (AuthProvider.expireSession). Mock sessions live in each tab's sessionStorage, so two tabs are two independent sessions that only share
// the BroadcastChannel signal.

import { sleep } from './cdp.mjs'
import { BASE_URL, REVIEW_URL, runChecks, typeInFirstBlock } from './harness.mjs'

const SECRET = 'نص-تجريبي-لم-يُحفظ-٩٤٢'

const exists = (page, selector) => page.eval(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)

async function typeInto(page, selector, text) {
  await page.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select() })()`)
  await page.type(text)
}

async function openReviewWithUnsavedEdit(browser) {
  const page = await browser.newPage({ width: 1280, height: 900 })
  await page.goto(REVIEW_URL)
  await page.waitFor(`document.querySelectorAll('.doc-prose > [data-id]').length >= 1`, { timeout: 20000 })
  await sleep(500)
  // The simulated storage fails every save, so the edit stays unsaved (a real server that cannot be reached would do the same).
  await page.eval(`document.querySelector('.mock-tools input[type=checkbox]').click()`)
  await typeInFirstBlock(page, SECRET)
  await page.eval(`document.activeElement.blur()`)
  await sleep(1200)
  return page
}

await runChecks('Decision 51 and cross-tab logout (Mock mode)', async ({ browser, check }) => {
  // ============================================================================ Decision 51
  const page = await openReviewWithUnsavedEdit(browser)
  check('the edit is on screen and not saved (the simulated save failed)', (await page.eval(`[...document.querySelectorAll('.doc-prose')].some((el) => el.innerText.includes(${JSON.stringify(SECRET)}))`)) && (await page.eval(`!document.querySelector('.save-status--saved')`)))

  await page.eval(`document.querySelector('[data-dev="expire-session"]').click()`)
  await page.waitFor(`document.querySelector('[data-auth-gate="reauth"]')`, { timeout: 10000 })
  check('expired authentication with unsaved work: the Arabic re-authentication screen covers the application at once', await page.eval(`Boolean(document.querySelector('[role="alertdialog"].reauth-gate')) && document.body.innerText.includes('أُخفي محتوى المستند')`))
  check('the document content is hidden: no editor in the DOM, the typed text is nowhere in the page, the interface is hidden and inert', await page.eval(`!document.querySelector('.review-page') && !document.querySelector('.doc-prose') && !document.documentElement.innerHTML.includes(${JSON.stringify(SECRET)}) && (() => { const shell = document.querySelector('.app-shell'); return shell.hidden && shell.inert && getComputedStyle(shell).display === 'none' })()`))
  // L-5: the sign-in screen is usable from the keyboard.
  check('L-5: focus moved INTO the sign-in screen (the account field) when it appeared', await page.eval(`document.activeElement?.name === 'identifier' && Boolean(document.activeElement.closest('.reauth-gate'))`))
  const visited = new Set()
  let outside = 0
  for (let press = 0; press < 10; press += 1) {
    await page.key('Tab', { code: 'Tab', vk: 9 })
    const where = await page.eval(`(() => { const el = document.activeElement; return { inside: Boolean(el?.closest('.reauth-gate')), id: (el?.name ?? el?.tagName ?? '') + ':' + (el?.type ?? '') } })()`)
    if (!where.inside) outside += 1
    visited.add(where.id)
  }
  check('L-5: Tab walks through the fields and buttons of the sign-in screen and NEVER leaves it (10 presses wrap around inside)', outside === 0 && visited.size >= 3, JSON.stringify({ outside, visited: [...visited] }))
  await page.key('Tab', { shift: true, code: 'Tab', vk: 9 })
  check('L-5: Shift+Tab stays inside too', await page.eval(`Boolean(document.activeElement?.closest('.reauth-gate'))`))
  check('L-5: nothing behind the screen can take focus or be reached (the interface is hidden, inert and not in the accessibility tree)', await page.eval(`(() => { const shell = document.querySelector('.app-shell'); return shell.contains(document.activeElement) === false && shell.getAttribute('aria-hidden') === 'true' && shell.inert })()`))
  check('L-5: the screen is announced as a modal alert dialog with a title that names it', await page.eval(`(() => { const gate = document.querySelector('.reauth-gate'); return gate.getAttribute('role') === 'alertdialog' && gate.getAttribute('aria-modal') === 'true' && document.getElementById(gate.getAttribute('aria-labelledby'))?.textContent.trim().length > 0 })()`))
  const storage = await page.eval(`JSON.stringify({ ...localStorage, ...sessionStorage })`)
  check('the preserved edit is NOT in localStorage or sessionStorage', !storage.includes(SECRET))
  check('the screen tells the user the edits live in memory only and are lost on reload', await page.eval(`document.body.innerText.includes('ذاكرة هذا التبويب فقط') && document.body.innerText.includes('فستضيع هذه التعديلات')`))

  await typeInto(page, '.reauth-gate input[name=identifier]', 'admin')
  await typeInto(page, '.reauth-gate input[name=password]', 'admin-dev')
  await page.click('.reauth-gate button[type=submit]')
  await page.waitFor(`document.body.innerText.includes('هذه ليست بيانات المستخدم الذي بدأ هذا العمل')`, { timeout: 10000 }).catch(() => {})
  check('ANOTHER user (the mock Admin) is refused: the gate stays, no content is shown', await page.eval(`document.body.innerText.includes('هذه ليست بيانات المستخدم الذي بدأ هذا العمل') && Boolean(document.querySelector('[data-auth-gate]')) && !document.querySelector('.doc-prose')`))

  await typeInto(page, '.reauth-gate input[name=identifier]', 'employee')
  await typeInto(page, '.reauth-gate input[name=password]', 'wrong-password')
  await page.click('.reauth-gate button[type=submit]')
  await page.waitFor(`document.body.innerText.includes('اسم المستخدم أو كلمة المرور غير صحيحة')`, { timeout: 10000 }).catch(() => {})
  check('a wrong password keeps the gate and says so in Arabic (failed re-authentication)', await page.eval(`document.body.innerText.includes('اسم المستخدم أو كلمة المرور غير صحيحة') && Boolean(document.querySelector('[data-auth-gate]'))`))

  await typeInto(page, '.reauth-gate input[name=identifier]', 'employee')
  await typeInto(page, '.reauth-gate input[name=password]', 'employee-dev')
  await page.click('.reauth-gate button[type=submit]')
  await page.waitFor(`!document.querySelector('[data-auth-gate]') && document.querySelector('.review-page')`, { timeout: 15000 }).catch(() => {})
  check('L-5: when the gate closes focus returns to the page content (not left on a hidden element)', await page.eval(`document.activeElement?.id === 'main-content'`))
  check('the SAME user signs in again: the review page is back and the edit is exactly as typed', await page.eval(`!document.querySelector('[data-auth-gate]') && [...document.querySelectorAll('.doc-prose')].some((el) => el.innerText.includes(${JSON.stringify(SECRET)}))`))
  // The simulated storage still fails saves: the edit is still unsaved and still there. Fixing the storage lets the retry store it.
  await page.eval(`(() => { const box = document.querySelector('.mock-tools input[type=checkbox]'); if (box.checked) box.click() })()`)
  await page.click('.save-status__draft')
  await page.waitFor(`document.querySelector('.save-status--saved')`, { timeout: 15000 }).catch(() => {})
  check('after the re-check the preserved edit can be saved (nothing was lost while signed out)', await page.eval(`Boolean(document.querySelector('.save-status--saved'))`))

  // Expiry WITHOUT unsaved work is unchanged: the session simply ends.
  const clean = await browser.newPage({ width: 1280, height: 900 })
  await clean.goto(REVIEW_URL)
  await clean.waitFor(`document.querySelectorAll('.doc-prose > [data-id]').length >= 1`, { timeout: 20000 })
  await sleep(1500)
  await clean.eval(`document.querySelector('[data-dev="expire-session"]').click()`)
  await clean.waitFor(`location.pathname === '/login'`, { timeout: 10000 }).catch(() => {})
  check('without unsaved work an expired session ends as before (login page, "session ended" message)', (await clean.eval(`location.pathname`)) === '/login' && (await clean.eval(`document.body.innerText.includes('انتهت جلستك')`)))

  // ============================================================================ cross-tab
  const a = await browser.newPage({ width: 1280, height: 900 })
  const b = await browser.newPage({ width: 1280, height: 900 })
  await a.goto(`${BASE_URL}/archive`)
  await b.goto(`${BASE_URL}/archive`)
  await a.waitFor(`document.querySelector('.user-badge')`, { timeout: 15000 })
  await b.waitFor(`document.querySelector('.user-badge')`, { timeout: 15000 })
  await a.click('a.sidebar__logout')
  await a.waitFor(`location.pathname === '/login'`, { timeout: 15000 })
  await b.waitFor(`location.pathname === '/login'`, { timeout: 10000 }).catch(() => {})
  check('logout in tab A ends tab B without any action there (login page, Arabic reason)', (await b.eval(`location.pathname`)) === '/login' && (await b.eval(`document.body.innerText.includes('سُجّل الخروج من تبويب آخر')`)))
  check('tab A (the one that logged out) shows no "signed out elsewhere" message of its own', await a.eval(`!document.body.innerText.includes('سُجّل الخروج من تبويب آخر')`))

  // a tab with unsaved edits keeps them (Decision 51) when ANOTHER tab logs out
  const c = await browser.newPage({ width: 1280, height: 900 })
  await c.goto(`${BASE_URL}/archive`)
  await c.waitFor(`document.querySelector('.user-badge')`, { timeout: 15000 })
  const d = await openReviewWithUnsavedEdit(browser)
  await c.click('a.sidebar__logout')
  await c.waitFor(`location.pathname === '/login'`, { timeout: 15000 })
  await d.waitFor(`document.querySelector('[data-auth-gate]')`, { timeout: 10000 }).catch(() => {})
  check('logout in another tab while this tab has unsaved edits: the gate appears, the content is hidden and NOT discarded', await d.eval(`Boolean(document.querySelector('[data-auth-gate]')) && !document.querySelector('.doc-prose') && !document.documentElement.innerHTML.includes(${JSON.stringify(SECRET)})`))
  await typeInto(d, '.reauth-gate input[name=identifier]', 'employee')
  await typeInto(d, '.reauth-gate input[name=password]', 'employee-dev')
  await d.click('.reauth-gate button[type=submit]')
  await d.waitFor(`!document.querySelector('[data-auth-gate]') && document.querySelector('.review-page')`, { timeout: 15000 }).catch(() => {})
  check('the same user recovers the edit in that tab', await d.eval(`[...document.querySelectorAll('.doc-prose')].some((el) => el.innerText.includes(${JSON.stringify(SECRET)}))`))
  // ============================================================================ SAVED edits, expiry and who signs in next (UAT finding)
  // The edit below is AUTOSAVED (nothing is unsaved when the session expires), so Decision 51 has nothing to preserve: the saved data must simply still be
  // there for the SAME user, must never reach a DIFFERENT user, and must be wiped by an explicit sign-out and by a logout in another tab.
  const SAVED = 'نص-محفوظ-تلقائيًا-٧١٣'
  const INPUT = '.doc-prose > [data-id]:nth-child(1)'
  async function signInForm(tab, identifier, password) {
    await tab.waitFor(`document.querySelector('#login-identifier')`, { timeout: 15000 })
    await typeInto(tab, '#login-identifier', identifier)
    await typeInto(tab, '#login-password', password)
    await tab.click('.auth-form__submit')
  }
  async function openAndAutosave() {
    const tab = await browser.newPage({ width: 1280, height: 900 })
    await tab.goto(REVIEW_URL)
    await tab.waitFor(`document.querySelectorAll('${INPUT}').length >= 1`, { timeout: 20000 })
    await sleep(500)
    await typeInFirstBlock(tab, SAVED)
    await tab.eval(`document.activeElement.blur()`)
    await tab.waitFor(`!document.querySelector('.save-status--saved')`, { timeout: 5000 }).catch(() => {}) // the edit makes it "unsaved" first
    await tab.waitFor(`document.querySelector('.save-status--saved')`, { timeout: 15000 }) // ... and the AUTOSAVE (no button) saves it
    return tab
  }
  const firstValue = (tab) => tab.eval(`(document.querySelector('${INPUT}')?.innerText ?? '').trim() || null`)
  const anywhere = (tab) => tab.eval(`document.documentElement.innerHTML.includes(${JSON.stringify(SAVED)}) || [...document.querySelectorAll('textarea, input, .doc-prose')].some((el) => (el.value ?? el.innerText) === ${JSON.stringify(SAVED)})`)
  // In-app navigation (a reload would empty the in-memory documents, which is stated on the screens): sidebar -> queue -> the demo document. After a
  // sign-in the app may already be ON the review page (it returns to where the user was): then it only waits for the (mock) extraction to show the editor
  // - leaving at once would be held by the unsaved-work guard, correctly.
  async function openDemoInApp(tab) {
    if ((await tab.eval('location.pathname')).startsWith('/corrections/review/')) {
      await tab.waitFor(`document.querySelectorAll('${INPUT}').length >= 1`, { timeout: 40000 })
      return
    }
    await tab.click('a.sidebar__link[href="/corrections"]')
    await tab.waitFor(`document.querySelector('a[href="/corrections/review/demo-review-8-pages"]')`, { timeout: 15000 })
    await tab.eval(`document.querySelector('a[href="/corrections/review/demo-review-8-pages"]').click()`)
    await tab.waitFor(`document.querySelectorAll('${INPUT}').length >= 1`, { timeout: 20000 })
  }

  // 1. same user, saved edit, expiry, signs in again WITHOUT reloading
  const saved = await openAndAutosave()
  check('SAVED: the autosave indicator says saved and the typed text is on screen', await saved.eval(`Boolean(document.querySelector('.save-status--saved'))`) && (await firstValue(saved)) === SAVED)
  await saved.eval(`document.querySelector('[data-dev="expire-session"]').click()`)
  await saved.waitFor(`location.pathname === '/login'`, { timeout: 10000 })
  check('SAVED: with nothing unsaved the expired session simply ends (login page, no re-authentication gate)', !(await exists(saved, '[data-auth-gate]')))
  check('SAVED: the saved text is not anywhere in the page while signed out', !(await anywhere(saved)))
  await signInForm(saved, 'employee', 'employee-dev')
  await saved.waitFor(`document.querySelectorAll('${INPUT}').length >= 1`, { timeout: 20000 })
  check('SAVED + the SAME user signs in again (no reload): the document is back WITH the saved edit', (await firstValue(saved)) === SAVED, await firstValue(saved))

  // 2. a DIFFERENT user after an expiry never sees the employee's edit
  const other = await openAndAutosave()
  await other.eval(`document.querySelector('[data-dev="expire-session"]').click()`)
  await other.waitFor(`location.pathname === '/login'`, { timeout: 10000 })
  await signInForm(other, 'admin', 'admin-dev')
  await other.waitFor(`document.querySelector('.user-badge')`, { timeout: 15000 })
  await sleep(2500) // the redirected review page (if any) has loaded and its mock extraction has run
  check('DIFFERENT user (the Admin) after an expiry: the previous user\'s saved edit is nowhere in the page or in any field', !(await anywhere(other)))
  await sleep(8000) // the Admin lands on the review page of the same document; whatever it shows (an Admin does not extract an untouched document) must not hold the employee's edit
  check('DIFFERENT user: and it is not in the document page the Admin lands on either, however long it is open', (await firstValue(other)) !== SAVED && !(await anywhere(other)))

  // 3. an EXPLICIT sign-out wipes: the same user does not get the earlier (saved) edit back
  const explicit = await openAndAutosave()
  await explicit.click('a.sidebar__logout')
  await explicit.waitFor(`location.pathname === '/login'`, { timeout: 15000 })
  await signInForm(explicit, 'employee', 'employee-dev')
  await explicit.waitFor(`document.querySelector('.user-badge')`, { timeout: 15000 })
  await openDemoInApp(explicit)
  check('EXPLICIT sign-out: after signing in again as the same user the earlier saved edit is gone (the existing wipe on sign-out is kept)', (await firstValue(explicit)) !== SAVED && !(await anywhere(explicit)))

  // 4. a logout in ANOTHER TAB wipes this tab's saved data too
  const watcher = await openAndAutosave()
  const logoutTab = await browser.newPage({ width: 1280, height: 900 })
  await logoutTab.goto(`${BASE_URL}/archive`)
  await logoutTab.waitFor(`document.querySelector('.user-badge')`, { timeout: 15000 })
  await logoutTab.click('a.sidebar__logout')
  await logoutTab.waitFor(`location.pathname === '/login'`, { timeout: 15000 })
  await watcher.waitFor(`location.pathname === '/login'`, { timeout: 10000 }).catch(() => {})
  check('CROSS-TAB: the other tab\'s logout ends this tab (saved edits only: no gate)', (await watcher.eval(`location.pathname`)) === '/login' && !(await exists(watcher, '[data-auth-gate]')))
  await signInForm(watcher, 'employee', 'employee-dev')
  await watcher.waitFor(`document.querySelector('.user-badge')`, { timeout: 15000 })
  await openDemoInApp(watcher)
  check('CROSS-TAB: after signing in again here the saved edit is gone (an explicit logout elsewhere wipes like an explicit logout here)', (await firstValue(watcher)) !== SAVED && !(await anywhere(watcher)))
  check('no console errors from the application in the new scenarios', [saved, other, explicit, watcher, logoutTab].every((tab) => tab.consoleErrors.filter((entry) => !/Failed to load resource|net::ERR/i.test(entry)).length === 0), [saved, other, explicit, watcher, logoutTab].flatMap((tab) => tab.consoleErrors).join(' | ').slice(0, 300))

  check('no console errors from the application during the whole run', [a, b, c, d, page, clean].every((tab) => tab.consoleErrors.filter((entry) => !/Failed to load resource|net::ERR/i.test(entry)).length === 0), [a, b, c, d, page, clean].flatMap((tab) => tab.consoleErrors).join(' | ').slice(0, 300))
})
