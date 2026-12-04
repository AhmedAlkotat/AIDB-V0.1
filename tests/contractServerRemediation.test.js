// Final remediation batch (after the audit of Decisions 52 and 53) — three behaviours of the development CONTRACT SERVER, which is a test tool
// and NOT the Backend (a pass here proves the frontend and the proposed contract agree, nothing about production):
//
//   1. an uploaded PDF is READ: malformed / encrypted / empty files and selections beyond the real last page are refused, and the page count the
//      server records is the file's own, never the client's claim (desktop upload AND capture station);
//   2. `Secure` is added to the authentication and device cookies only when a TRUSTED PROXY says the browser spoke HTTPS (a spoofed header from
//      anybody else changes nothing, plain HTTP is unchanged);
//   3. the opt-in `--auto-process` worker is SIMULATED: one worker, FIFO, Pending -> Processing -> Ready for Review, no overlap, no duplicate run,
//      paused while storage is full, cancelled by a move to the recycle bin, labelled as simulated, and OFF by default.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createContractServer, readPdfPageCount } from '../scripts/contract-server/server.mjs'
import { makePdfBytes } from './pdfHelpers.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const JSON_HEADERS = { 'Content-Type': 'application/json' }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const PASSWORDS = { employee: 'fixture-employee', employee2: 'fixture-employee2', admin: 'fixture-admin' }

// A private contract server on a free port, closed (worker timers included) by `done()`.
async function start(options) {
  const contract = createContractServer(options)
  const running = await contract.listen(0)
  const api = running.url
  const control = (name, body = {}) => fetch(`${running.control}/${name}`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) })
  async function login(identifier, headers = {}) {
    const response = await fetch(`${api}/auth/login`, { method: 'POST', headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify({ identifier, password: PASSWORDS[identifier] }) })
    const body = await response.json()
    return { token: body.accessToken, response, cookies: response.headers.getSetCookie() }
  }
  const get = async (path, token) => {
    const response = await fetch(`${api}${path}`, { headers: { Authorization: `Bearer ${token}` } })
    return { status: response.status, body: await response.json().catch(() => null), response }
  }
  async function upload(token, { name = 'scan.pdf', bytes, pages = [1], type = 'application/pdf', extra = {} }) {
    const form = new FormData()
    form.append('file', new File([bytes], name, { type }))
    form.append('selectedPages', JSON.stringify(pages))
    for (const [key, value] of Object.entries(extra)) form.append(key, value)
    const response = await fetch(`${api}/documents`, { method: 'POST', body: form, headers: { Authorization: `Bearer ${token}` } })
    return { status: response.status, body: await response.json() }
  }
  return { contract, api, control, login, get, upload, done: () => running.close() }
}

const errorOf = (answer) => answer.body.error

// ---------------------------------------------------------------------------------------------------------------- 1. real PDF validation
describe('the contract server READS an uploaded PDF (page count, malformed files, selection inside the real document)', () => {
  test('readPdfPageCount: the real count of a valid PDF; null for anything that is not a readable PDF', async () => {
    assert.equal(await readPdfPageCount(await makePdfBytes(1)), 1)
    assert.equal(await readPdfPageCount(await makePdfBytes(5)), 5)
    for (const bad of [new Uint8Array(0), new Uint8Array(2048), new TextEncoder().encode('%PDF-'), new TextEncoder().encode('%PDF-1.7\ngarbage that is not a document'), new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('<html>%PDF-</html>')]) {
      assert.equal(await readPdfPageCount(bad), null)
    }
    // a truncated copy of a real PDF is refused as well
    const real = await makePdfBytes(3)
    assert.equal(await readPdfPageCount(real.slice(0, Math.floor(real.length / 2))), null)
  })

  test('the recorded page count is the FILE\'s own (a client claiming 9 pages is ignored) and the selection and its order are preserved', async () => {
    const server = await start()
    try {
      const { token } = await server.login('employee')
      const two = await server.upload(token, { name: 'two.pdf', bytes: await makePdfBytes(2), pages: [1, 2], extra: { totalPages: '9' } })
      assert.equal(two.status, 202)
      const record = (await server.get(`/documents/${two.body.documentId}`, token)).body
      assert.equal(record.snapshot.file.totalPages, 2, 'not 9')
      assert.deepEqual(record.snapshot.selectedPages, [1, 2])
      const four = await server.upload(token, { name: 'four.pdf', bytes: await makePdfBytes(4), pages: [2, 4] })
      const fourRecord = (await server.get(`/documents/${four.body.documentId}`, token)).body
      assert.equal(fourRecord.snapshot.file.totalPages, 4)
      assert.deepEqual(fourRecord.snapshot.selectedPages, [2, 4])
      assert.deepEqual(fourRecord.snapshot.pages.map((page) => page.pageNumber), [2, 4], 'ascending, as selected')
      const summary = (await server.get(`/documents/${four.body.documentId}/status`, token)).body
      assert.equal(summary.totalPages, 4)
      assert.equal(summary.selectedCount, 2)
    } finally {
      await server.done()
    }
  })

  test('a malformed, empty, truncated or non-PDF file sent as a PDF is refused (400 invalidInput, fields.file = invalidPdf) and NOTHING is stored', async () => {
    const server = await start()
    try {
      const { token } = await server.login('employee')
      const before = (await server.get('/documents?view=all&pageSize=200', token)).body.total
      const real = await makePdfBytes(2)
      for (const bytes of [new Uint8Array(2048), new Uint8Array(0), new TextEncoder().encode('%PDF-'), real.slice(0, Math.floor(real.length / 2)), new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])]) {
        const answer = await server.upload(token, { bytes, pages: [1] })
        assert.equal(answer.status, 400)
        assert.equal(errorOf(answer).code, 'invalidInput')
        assert.equal(errorOf(answer).fields.file, 'invalidPdf')
      }
      assert.equal((await server.get('/documents?view=all&pageSize=200', token)).body.total, before)
    } finally {
      await server.done()
    }
  })

  test('a selection beyond the real last page is refused (fields.selectedPages = outOfRange, the real count is returned); the selection\'s own rules still apply first', async () => {
    const server = await start()
    try {
      const { token } = await server.login('employee')
      const before = (await server.get('/documents?view=all&pageSize=200', token)).body.total
      const beyond = await server.upload(token, { bytes: await makePdfBytes(2), pages: [1, 3] })
      assert.equal(beyond.status, 400)
      assert.equal(errorOf(beyond).fields.selectedPages, 'outOfRange')
      assert.equal(errorOf(beyond).details.pageCount, 2)
      const exact = await server.upload(token, { bytes: await makePdfBytes(2), pages: [2] })
      assert.equal(exact.status, 202, 'the last real page is selectable')
      for (const pages of ['[2,1]', '[0]', '[]']) {
        const answer = await server.upload(token, { bytes: await makePdfBytes(2), pages: JSON.parse(pages) })
        assert.equal(errorOf(answer).fields.selectedPages, 'invalid', pages)
      }
      assert.equal((await server.get('/documents?view=all&pageSize=200', token)).body.total, before + 1, 'only the valid upload was stored')
    } finally {
      await server.done()
    }
  })

  test('the order of the refusals is unchanged: size (413) and free space (507) come before the file is read; an image is not parsed', async () => {
    const server = await start()
    try {
      const { token } = await server.login('employee')
      const admin = await server.login('admin')
      await fetch(`${server.api}/settings/uploads`, { method: 'PUT', headers: { ...JSON_HEADERS, Authorization: `Bearer ${admin.token}` }, body: JSON.stringify({ maxFileSizeMb: 1, maxSelectedPages: 100 }) })
      assert.equal(errorOf(await server.upload(token, { bytes: new Uint8Array(1024 * 1024 + 1), pages: [1] })).code, 'fileTooLarge')
      await server.control('set-storage-full', { full: true })
      assert.equal(errorOf(await server.upload(token, { bytes: new Uint8Array(10), pages: [1] })).code, 'storageFull')
      await server.control('set-storage-full', { full: false })
      const image = await server.upload(token, { name: 'photo.png', bytes: new Uint8Array(64), type: 'image/png', pages: [1] })
      assert.equal(image.status, 202, 'images are registered as before (one page)')
    } finally {
      await server.done()
    }
  })

  // The capture station: the same validation, and a rejected upload never claims its idempotency key.
  async function stationOf(server) {
    const admin = await server.login('admin')
    const issued = await (await fetch(`${server.api}/capture-devices`, { method: 'POST', headers: { ...JSON_HEADERS, Authorization: `Bearer ${admin.token}` }, body: JSON.stringify({ label: 'هاتف' }) })).json()
    const enroll = await fetch(`${server.api}/capture-station/enroll`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ enrollmentCode: issued.enrollment.code }) })
    const device = enroll.headers.getSetCookie().find((cookie) => cookie.startsWith('aidp_device=')).split(';')[0]
    const login = await fetch(`${server.api}/capture-station/login`, { method: 'POST', headers: { ...JSON_HEADERS, Cookie: device }, body: JSON.stringify({ identifier: 'employee', password: PASSWORDS.employee }) })
    const { accessToken } = await login.json()
    const submit = async ({ bytes, pages, key = crypto.randomUUID(), name = 'scan-2026-12-02-1200.pdf' }) => {
      const form = new FormData()
      form.append('file', new File([bytes], name, { type: 'application/pdf' }))
      form.append('selectedPages', JSON.stringify(pages))
      const response = await fetch(`${server.api}/capture-station/documents`, { method: 'POST', body: form, headers: { Authorization: `Bearer ${accessToken}`, Cookie: device, 'Idempotency-Key': key } })
      return { status: response.status, body: await response.json(), key }
    }
    return { submit, admin }
  }

  test('capture station: the same checks (page count read from the file, malformed refused, selection inside the document); a refusal does not use up the key', async () => {
    const server = await start()
    try {
      const station = await stationOf(server)
      const key = crypto.randomUUID()
      const bad = await station.submit({ bytes: new Uint8Array(4096), pages: [1], key })
      assert.equal(errorOf(bad).fields.file, 'invalidPdf')
      const beyond = await station.submit({ bytes: await makePdfBytes(2), pages: [1, 2, 3], key })
      assert.equal(errorOf(beyond).fields.selectedPages, 'outOfRange')
      const ok = await station.submit({ bytes: await makePdfBytes(2), pages: [1, 2], key })
      assert.equal(ok.status, 202, 'the same key is still free after refusals')
      const stored = (await server.get(`/documents/${ok.body.documentId}`, station.admin.token)).body
      assert.equal(stored.snapshot.file.totalPages, 2)
      assert.equal(stored.summary.ownerId, 'usr-employee-1')
    } finally {
      await server.done()
    }
  })

  test('capture station: two simultaneous submissions with the SAME key create ONE document (the file is read asynchronously, the key is re-checked)', async () => {
    const server = await start()
    try {
      const station = await stationOf(server)
      const key = crypto.randomUUID()
      const bytes = await makePdfBytes(3)
      const [first, second] = await Promise.all([station.submit({ bytes, pages: [1, 2, 3], key, name: 'race.pdf' }), station.submit({ bytes, pages: [1, 2, 3], key, name: 'race.pdf' })])
      assert.deepEqual([first.status, second.status], [202, 202])
      assert.equal(first.body.documentId, second.body.documentId)
      assert.deepEqual([first.body.duplicate, second.body.duplicate].sort(), [false, true])
      const all = (await server.get('/documents?view=all&pageSize=200', station.admin.token)).body.items
      assert.equal(all.filter((item) => item.name === 'race.pdf').length, 1)
    } finally {
      await server.done()
    }
  })
})

// ---------------------------------------------------------------------------------------------------------------- 2. Secure cookies behind a trusted proxy
describe('Secure cookies: added only for a TRUSTED proxy that says the browser spoke HTTPS', () => {
  const secure = (cookies) => cookies.every((cookie) => /;\s*Secure(;|$)/.test(cookie))
  const hardened = (cookies) => cookies.every((cookie) => /HttpOnly/.test(cookie) && /SameSite=Strict/.test(cookie))

  test('desktop cookies (sign-in, silent refresh, sign-out): Secure with X-Forwarded-Proto: https from the trusted proxy; never over plain HTTP; HttpOnly and SameSite always', async () => {
    const server = await start()
    try {
      const https = await server.login('employee', { 'X-Forwarded-Proto': 'https' })
      assert.equal(https.cookies.length, 1)
      assert.ok(secure(https.cookies) && hardened(https.cookies), https.cookies.join(' | '))
      const cookie = https.cookies[0].split(';')[0]
      const refreshed = await fetch(`${server.api}/auth/refresh`, { method: 'POST', headers: { Cookie: cookie, 'X-Forwarded-Proto': 'https' } })
      assert.ok(secure(refreshed.headers.getSetCookie()))
      const out = await fetch(`${server.api}/auth/logout`, { method: 'POST', headers: { Cookie: cookie, 'X-Forwarded-Proto': 'https' } })
      assert.ok(secure(out.headers.getSetCookie()) && /Max-Age=0/.test(out.headers.getSetCookie()[0]), 'the clearing cookie matches')

      const plain = await server.login('employee')
      assert.equal(plain.cookies.some((cookie) => /Secure/i.test(cookie)), false, 'plain local HTTP keeps working: no Secure attribute')
      assert.ok(hardened(plain.cookies))
    } finally {
      await server.done()
    }
  })

  test('only the exact value "https" counts ("http", a list, another case are ignored)', async () => {
    const server = await start()
    try {
      for (const value of ['http', 'https, http', 'HTTPS', 'on', '']) {
        const { cookies } = await server.login('employee', { 'X-Forwarded-Proto': value })
        assert.equal(cookies.some((cookie) => /Secure/i.test(cookie)), false, JSON.stringify(value))
      }
    } finally {
      await server.done()
    }
  })

  test('a header from a peer that is NOT a trusted proxy is ignored (no Secure), whatever it says', async () => {
    const server = await start({ trustedProxies: [] })
    try {
      const { cookies } = await server.login('employee', { 'X-Forwarded-Proto': 'https' })
      assert.equal(cookies.some((cookie) => /Secure/i.test(cookie)), false)
      assert.ok(hardened(cookies))
    } finally {
      await server.done()
    }
  })

  test('capture-station cookies (device credential, capture refresh, cleared cookies) get Secure the same way', async () => {
    const server = await start()
    try {
      const admin = await server.login('admin')
      const issued = await (await fetch(`${server.api}/capture-devices`, { method: 'POST', headers: { ...JSON_HEADERS, Authorization: `Bearer ${admin.token}` }, body: JSON.stringify({ label: 'هاتف' }) })).json()
      const viaProxy = { ...JSON_HEADERS, 'X-Forwarded-Proto': 'https' }
      const enroll = await fetch(`${server.api}/capture-station/enroll`, { method: 'POST', headers: viaProxy, body: JSON.stringify({ enrollmentCode: issued.enrollment.code }) })
      const cookies = enroll.headers.getSetCookie()
      assert.equal(cookies.length, 2)
      assert.ok(secure(cookies) && hardened(cookies), cookies.join(' | '))
      const device = cookies.find((cookie) => cookie.startsWith('aidp_device=')).split(';')[0]
      const login = await fetch(`${server.api}/capture-station/login`, { method: 'POST', headers: { ...viaProxy, Cookie: device }, body: JSON.stringify({ identifier: 'employee', password: PASSWORDS.employee }) })
      assert.ok(secure(login.headers.getSetCookie()))
      const logout = await fetch(`${server.api}/capture-station/logout`, { method: 'POST', headers: { ...viaProxy, Cookie: device } })
      assert.ok(secure(logout.headers.getSetCookie()))
      // the same flow over plain HTTP sets no Secure
      const second = await fetch(`${server.api}/capture-devices`, { method: 'POST', headers: { ...JSON_HEADERS, Authorization: `Bearer ${admin.token}` }, body: JSON.stringify({ label: 'هاتف ٢', assignedEmployeeId: null }) })
      const plain = await fetch(`${server.api}/capture-station/enroll`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ enrollmentCode: (await second.json()).enrollment.code }) })
      assert.equal(plain.headers.getSetCookie().some((cookie) => /Secure/i.test(cookie)), false)
    } finally {
      await server.done()
    }
  })
})

// ---------------------------------------------------------------------------------------------------------------- 3. the opt-in simulated worker
const FAST = { pollMs: 8, startDelayMs: 60, perPageMs: 25 }

// Samples the state of every document every few ms until `until(states)` holds (or the timeout), returning the samples.
async function watch(server, token, until, { timeoutMs = 6000 } = {}) {
  const samples = []
  const begin = Date.now()
  for (;;) {
    const list = (await server.get('/documents?view=all&pageSize=200', token)).body.items
    const states = Object.fromEntries(list.map((item) => [item.id, item.state]))
    samples.push({ at: Date.now() - begin, states, list })
    if (until(states, list)) return samples
    if (Date.now() - begin > timeoutMs) throw new Error(`timed out; last states: ${JSON.stringify(states)}`)
    await sleep(6)
  }
}

describe('--auto-process: a SIMULATED single FIFO worker (off by default)', () => {
  test('OFF by default: a registered document stays Pending, nothing moves it, no simulation label', async () => {
    const server = await start()
    try {
      const { token } = await server.login('employee')
      const registered = await server.upload(token, { bytes: await makePdfBytes(2), pages: [1, 2] })
      await sleep(400)
      const summary = (await server.get(`/documents/${registered.body.documentId}/status`, token)).body
      assert.equal(summary.state, 'pending')
      assert.equal(summary.processingSimulated, undefined)
      assert.equal((await server.get('/queue', token)).response.headers.get('x-aidp-simulation'), null)
      assert.equal((await server.get('/documents/fx-pending/status', token)).body.state, 'pending', 'the fixture is untouched too')
    } finally {
      await server.done()
    }
  })

  test('ON: Pending -> Processing -> Ready for Review, page by page, with the fixture extraction, labelled as simulated, one attempt, an owner notification', async () => {
    const server = await start({ autoProcess: { ...FAST, perPageMs: 150 } }) // slow enough for the sampling below to see each page
    try {
      const { token } = await server.login('employee')
      const registered = await server.upload(token, { bytes: await makePdfBytes(2), pages: [1, 2] })
      const id = registered.body.documentId
      const samples = await watch(server, token, (states) => states[id] === 'readyForReview')
      const seen = samples.map((sample) => sample.states[id]).filter((state, index, all) => index === 0 || state !== all[index - 1])
      assert.deepEqual(seen, ['pending', 'processing', 'readyForReview'], 'every state visible, in order, none repeated')
      const processing = samples.filter((sample) => sample.states[id] === 'processing').map((sample) => sample.list.find((item) => item.id === id))
      assert.ok(processing.some((item) => item.processingCount === 1), 'the page being extracted is shown as processing')
      assert.ok(processing.some((item) => item.processedCount === 1 && item.selectedCount === 2), 'progress is page by page')

      const done = (await server.get(`/documents/${id}/status`, token)).body
      assert.equal(done.processedCount, 2)
      assert.equal(done.processingSimulated, true, 'the summary says the extraction is simulated')
      assert.ok(done.finishedAt && done.startedAt)
      const record = (await server.get(`/documents/${id}`, token)).body
      assert.ok(record.snapshot.pages.every((page) => page.processing.status === 'succeeded' && page.elements.length === 4 && page.originalExtraction.elements.length === 4))
      assert.match(JSON.stringify(record.snapshot.pages[0].elements), /نص تجريبي/, 'fixture sample text, not an AI result')
      const meta = (await server.get(`/documents/${id}/meta`, token)).body
      assert.equal(meta.attempts.length, 1, 'processed exactly once')
      const notices = (await server.get('/notifications', token)).body.filter((item) => item.documentId === id)
      assert.equal(notices.length, 1)
      assert.equal((await server.get('/queue', token)).response.headers.get('x-aidp-simulation')?.startsWith('auto-process'), true, 'every response carries the simulation label')
    } finally {
      await server.done()
    }
  })

  test('FIFO and a SINGLE worker: the older fixture goes first, then each upload in arrival order; never two documents processing at once; each processed once', async () => {
    const server = await start({ autoProcess: FAST })
    try {
      const { token } = await server.login('employee')
      const ids = []
      for (const name of ['a.pdf', 'b.pdf', 'c.pdf']) ids.push((await server.upload(token, { name, bytes: await makePdfBytes(1), pages: [1] })).body.documentId)
      const everyone = ['fx-pending', ...ids]
      const samples = await watch(server, token, (states) => everyone.every((id) => states[id] === 'readyForReview'), { timeoutMs: 10000 })
      for (const sample of samples) {
        assert.ok(Object.values(sample.states).filter((state) => state === 'processing').length <= 1, `two documents processing at ${sample.at} ms`)
      }
      const finished = Object.fromEntries(samples.at(-1).list.map((item) => [item.id, item.finishedAt]))
      const order = everyone.map((id) => finished[id])
      assert.deepEqual([...order].sort(), order, `completion order is the arrival order: ${JSON.stringify(finished)}`)
      for (const id of everyone) assert.equal((await server.get(`/documents/${id}/meta`, token)).body.attempts.length, 1, `${id} processed once`)
      // the arrival positions the owner saw while waiting were FIFO (the fixture first)
      const early = samples.find((sample) => sample.list.filter((item) => item.state === 'pending').length >= 3)
      if (early) assert.deepEqual(early.list.filter((item) => item.state === 'pending').sort((a, b) => a.queuePosition - b.queuePosition).map((item) => item.id).slice(0, 2), ['fx-pending', ids[0]])
    } finally {
      await server.done()
    }
  })

  test('the queue lists the running document as `running` (position null) and the waiting ones as `queued` in FIFO order', async () => {
    const server = await start({ autoProcess: { ...FAST, startDelayMs: 0, perPageMs: 120 } })
    try {
      const { token } = await server.login('employee')
      const registered = await server.upload(token, { bytes: await makePdfBytes(2), pages: [1, 2] })
      const jobs = []
      for (let attempt = 0; attempt < 80 && !jobs.some((job) => job.state === 'running'); attempt += 1) {
        jobs.splice(0, jobs.length, ...(await server.get('/queue', token)).body.jobs)
        await sleep(10)
      }
      const running = jobs.filter((job) => job.state === 'running')
      assert.equal(running.length, 1, JSON.stringify(jobs))
      assert.equal(running[0].position, null)
      const queued = jobs.filter((job) => job.state === 'queued')
      assert.deepEqual(queued.map((job) => job.position), queued.map((_, index) => index + 1), 'waiting jobs keep their FIFO places')
      assert.ok([...running, ...queued].some((job) => job.documentId === registered.body.documentId))
    } finally {
      await server.done()
    }
  })

  test('processing pauses while storage is full (decision 35) and resumes when space returns', async () => {
    // A new document waits 500 ms in Pending before the worker may take it: storage fills inside that window.
    const server = await start({ autoProcess: { ...FAST, startDelayMs: 500, perPageMs: 20 } })
    try {
      const { token } = await server.login('employee')
      await watch(server, token, (states) => states['fx-pending'] === 'readyForReview') // the old fixture is out of the way
      const registered = await server.upload(token, { bytes: await makePdfBytes(1), pages: [1] })
      const id = registered.body.documentId
      await server.control('set-storage-full', { full: true })
      await sleep(900) // far beyond the start delay
      assert.equal((await server.get(`/documents/${id}/status`, token)).body.state, 'pending', 'paused: not started while storage is full')
      await server.control('set-storage-full', { full: false })
      await watch(server, token, (states) => states[id] === 'readyForReview')
    } finally {
      await server.done()
    }
  })

  test('a document moved to the recycle bin while it is processed is NOT completed (cancelled, decision 45); restored, it is processed again', async () => {
    const server = await start({ autoProcess: { ...FAST, startDelayMs: 0, perPageMs: 80 } })
    try {
      const { token } = await server.login('employee')
      const admin = await server.login('admin')
      const registered = await server.upload(token, { bytes: await makePdfBytes(3), pages: [1, 2, 3] })
      const id = registered.body.documentId
      // wait for the fixture to finish (it is older) and for this document to start
      await watch(server, token, (states) => states[id] === 'processing', { timeoutMs: 8000 })
      const trashed = await fetch(`${server.api}/documents/${id}/trash`, { method: 'POST', headers: { Authorization: `Bearer ${admin.token}` } })
      assert.equal(trashed.status, 200)
      await sleep(500) // longer than the remaining pages
      const bin = (await server.get('/recycle-bin', admin.token)).body
      assert.equal(bin.find((item) => item.id === id).state, 'pending', 'back to waiting, not completed')
      const restored = await fetch(`${server.api}/recycle-bin/${id}/restore`, { method: 'POST', headers: { Authorization: `Bearer ${admin.token}` } })
      assert.equal(restored.status, 204)
      await watch(server, token, (states) => states[id] === 'readyForReview', { timeoutMs: 8000 })
      assert.equal((await server.get(`/documents/${id}/meta`, token)).body.attempts.length, 1, 'processed once, after the restore')
    } finally {
      await server.done()
    }
  })

  test('a reset discards work in flight: the simulation starts again from the fixtures, with the worker still running', async () => {
    const server = await start({ autoProcess: { ...FAST, startDelayMs: 0, perPageMs: 60 } })
    try {
      let session = await server.login('employee')
      await server.upload(session.token, { bytes: await makePdfBytes(2), pages: [1, 2] })
      await sleep(40)
      await server.control('reset')
      session = await server.login('employee')
      assert.deepEqual((await server.get('/documents?view=all&pageSize=200', session.token)).body.items.map((item) => item.id).sort(), ['fx-approved', 'fx-pending', 'fx-ready'], 'only the employee\'s fixtures: the upload made before the reset is gone')
      await watch(server, session.token, (states) => states['fx-pending'] === 'readyForReview')
      assert.equal((await server.get('/documents/fx-pending/meta', session.token)).body.attempts.length, 1)
    } finally {
      await server.done()
    }
  })

  test('the command line: --auto-process turns the worker on (and says so); without it the banner says OFF and no simulation header is sent', async () => {
    const run = (extra) =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [join(root, 'scripts/contract-server/server.mjs'), '--port', '0', ...extra], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
        let output = ''
        const timer = setTimeout(() => (child.kill(), reject(new Error(`no banner: ${output}`))), 15000)
        child.stdout.on('data', (chunk) => {
          output += chunk
          if (output.includes('--auto-process is')) {
            clearTimeout(timer)
            resolve({ output, child })
          }
        })
      })
    const on = await run(['--auto-process', '--auto-process-delay-ms', '0', '--auto-process-page-ms', '20'])
    try {
      assert.match(on.output, /--auto-process is ON: a SIMULATED single FIFO worker/)
      assert.match(on.output, /NOT an AI result/)
      assert.match(on.output, /loses every document, device enrollment and session/)
      const api = /listening on (http:\/\/127\.0\.0\.1:\d+\/api\/v1)/.exec(on.output)[1]
      const login = await (await fetch(`${api}/auth/login`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ identifier: 'employee', password: PASSWORDS.employee }) })).json()
      let state = 'pending'
      for (let attempt = 0; attempt < 100 && state !== 'readyForReview'; attempt += 1) {
        await sleep(30)
        state = (await (await fetch(`${api}/documents/fx-pending/status`, { headers: { Authorization: `Bearer ${login.accessToken}` } })).json()).state
      }
      assert.equal(state, 'readyForReview')
    } finally {
      on.child.kill()
    }
    const off = await run([])
    try {
      assert.match(off.output, /--auto-process is OFF \(default\)/)
      const api = /listening on (http:\/\/127\.0\.0\.1:\d+\/api\/v1)/.exec(off.output)[1]
      const answer = await fetch(`${api}/auth/login`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ identifier: 'employee', password: PASSWORDS.employee }) })
      assert.equal(answer.headers.get('x-aidp-simulation'), null)
    } finally {
      off.child.kill()
    }
  })
})
