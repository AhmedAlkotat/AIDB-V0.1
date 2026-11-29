// The HTTP adapters of the Admin-side services that only read or call simple operations: recycle bin, backups, audit log and
// the template catalogue (see recycleBinService.js, backupService.js, auditLogService.js, templateService.js).
// PROPOSED CONTRACT, NOT AGREED (docs/api/openapi.draft.yaml, tags `recycle-bin`, `backups`, `audit`, `templates`).
//
// The SERVER enforces who may call what (Admin only for all but the template list) and every retention, protection and
// restore rule; these adapters only translate. Nothing here is simulated: when the server cannot be reached the call fails.

import { apiClient as defaultClient } from './apiClient.js'
import { toSystemError } from './apiErrors.js'
import { createCaller, expectBody, idSegment, isObject } from './httpSupport.js'
import { BACKUP_STATUS, BACKUP_TYPE, RESTORE_STEP_STATUS } from '../domain/backup/backup.js'
import { AUDIT_CATEGORIES } from '../domain/audit/audit.js'
import { toSummary } from './documentDto.js'
import { getPurgeAt } from '../domain/recycleBin/recycleBin.js'
import { normalizeSettings } from '../domain/settings/settings.js'

// ---------------------------------------------------------------- recycle bin (decisions 42-45)

const DAY_MS = 24 * 60 * 60 * 1000

export function createHttpRecycleBinService({ client = defaultClient, now = () => new Date() } = {}) {
  const call = createCaller(toSystemError)

  // The server says when an item will be deleted automatically (`purgeAt`) when it can; otherwise the date is derived from the
  // Admin's own settings (the bin is Admin-only, so reading them is allowed). A failure to read them never hides the bin.
  async function retentionPolicy(signal) {
    try {
      const body = await client.get('/settings', { signal })
      return normalizeSettings(body).recycleBin
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      return null
    }
  }

  return {
    isMock: false,

    listDeleted: async ({ signal } = {}) => {
      const body = await call(() => client.get('/recycle-bin', { signal }))
      expectBody(body, Array.isArray, 'recycle-bin list')
      // `purgeAt` is the server's answer: a date, or null for "never deleted automatically". When the server does not send the
      // field at all (the draft's DeletedDocument has none, Q-E6) the date is derived from the Admin's retention settings.
      const policy = body.some((item) => isObject(item) && item.purgeAt === undefined) ? await retentionPolicy(signal) : null
      return body
        .map((dto) => {
          const summary = toSummary(dto)
          if (!summary || typeof dto.deletedAt !== 'string') return null
          const purgeAt = typeof dto.purgeAt === 'string' ? dto.purgeAt : dto.purgeAt === undefined && policy ? getPurgeAt(dto.deletedAt, policy) : null
          const daysRemaining = purgeAt === null ? null : Math.max(0, Math.ceil((new Date(purgeAt).getTime() - now().getTime()) / DAY_MS))
          return { ...summary, deletedAt: dto.deletedAt, deletedBy: dto.deletedBy ?? null, purgeAt, daysRemaining }
        })
        .filter(Boolean)
    },

    // Soft delete; the server also stops the processing of a document that is queued or running (decision 45).
    moveToBin: async (id) => {
      const body = await call(() => client.post(`/documents/${idSegment(id)}/trash`))
      expectBody(body, (value) => isObject(value) && typeof value.cancelledProcessing === 'boolean', 'move-to-bin answer')
      return { cancelledProcessing: body.cancelledProcessing }
    },

    restore: async (id) => {
      await call(() => client.post(`/recycle-bin/${idSegment(id)}/restore`))
    },

    deletePermanently: async (id) => {
      await call(() => client.delete(`/recycle-bin/${idSegment(id)}`))
    },
  }
}

// ---------------------------------------------------------------- backups (decisions 25-30)

const BACKUP_TYPES = Object.values(BACKUP_TYPE)
const BACKUP_STATUSES = Object.values(BACKUP_STATUS)
const STEP_STATUSES = Object.values(RESTORE_STEP_STATUS)

// Backup DTO -> the record the screens use. CONTRACT DISCREPANCY (docs/api/questions.md Q-E5): the screens list SEVERAL
// locations (`locations: ['local', 'external']`) and show a "verified" badge; the draft has ONE `location` and no `verifiedAt`.
// The adapter accepts `locations` when the server sends it, otherwise wraps `location`; it never invents either.
export function toBackup(dto) {
  if (!isObject(dto) || typeof dto.id !== 'string' || !BACKUP_TYPES.includes(dto.type) || !BACKUP_STATUSES.includes(dto.status) || typeof dto.createdAt !== 'string') return null
  const locations = Array.isArray(dto.locations) ? dto.locations.filter((place) => typeof place === 'string') : typeof dto.location === 'string' ? [dto.location] : []
  return {
    id: dto.id,
    type: dto.type,
    status: dto.status,
    createdAt: dto.createdAt,
    protected: dto.protected === true,
    sizeBytes: Number.isFinite(dto.sizeBytes) ? dto.sizeBytes : 0,
    locations,
    encrypted: dto.encrypted === true,
    verifiedAt: typeof dto.verifiedAt === 'string' ? dto.verifiedAt : null,
  }
}

const requireBackup = (body) => {
  const backup = toBackup(body)
  return expectBody(backup, (value) => value !== null, 'backup')
}

export function createHttpBackupService({ client = defaultClient } = {}) {
  const call = createCaller(toSystemError)
  return {
    isMock: false,

    listBackups: async ({ signal } = {}) => {
      const body = await call(() => client.get('/backups', { signal }))
      expectBody(body, Array.isArray, 'backup list')
      return body.map(toBackup).filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    },

    createBackup: async () => requireBackup(await call(() => client.post('/backups'))),

    setProtected: async (id, isProtected) => requireBackup(await call(() => client.put(`/backups/${idSegment(id)}/protection`, { protected: Boolean(isProtected) }))),

    // The restore TEST (decision 26): integrity and decryption, nothing changes. The draft's `checks` is a list of
    // { name, ok }; the screens read an object { name: ok }.
    verifyBackup: async (id) => {
      const body = await call(() => client.post(`/backups/${idSegment(id)}/verify`))
      expectBody(body, (value) => isObject(value) && typeof value.ok === 'boolean', 'verification')
      const checks = Array.isArray(body.checks) ? Object.fromEntries(body.checks.filter((check) => isObject(check) && typeof check.name === 'string').map((check) => [check.name, check.ok === true])) : isObject(body.checks) ? { ...body.checks } : {}
      return { ok: body.ok, checks }
    },

    // `acknowledged` is the Admin's explicit confirmation (decision 30); the server refuses without it. The server answers
    // once, with every step (Q-E1), so `onStep` is called for each reported step in order AFTER the answer: the screen shows
    // what the server did, it does not pretend to follow it live.
    restoreBackup: async (id, { acknowledged = false, onStep = () => {} } = {}) => {
      const body = await call(() => client.post(`/backups/${idSegment(id)}/restore`, { acknowledged: acknowledged === true }))
      expectBody(body, (value) => isObject(value) && typeof value.ok === 'boolean' && Array.isArray(value.steps), 'restore result')
      const steps = body.steps.filter((entry) => isObject(entry) && typeof entry.step === 'string' && STEP_STATUSES.includes(entry.status)).map(({ step, status }) => ({ step, status }))
      for (const step of steps) onStep(step)
      return { ok: body.ok, steps }
    },
  }
}

// ---------------------------------------------------------------- audit log (decisions 31-33; NO export exists)

const CATEGORIES = new Set(AUDIT_CATEGORIES)
const AUDIT_PAGE_SIZE = 200
const MAX_AUDIT_PAGES = 100

function toAuditEntry(dto) {
  if (!isObject(dto) || typeof dto.id !== 'string' || typeof dto.at !== 'string' || !CATEGORIES.has(dto.category) || typeof dto.action !== 'string') return null
  return { id: dto.id, at: dto.at, category: dto.category, action: dto.action, actorId: dto.actorId ?? null, actorName: dto.actorName ?? null, subject: dto.subject ?? '', outcome: dto.outcome === 'failure' ? 'failure' : 'success' }
}

export function createHttpAuditLogService({ client = defaultClient } = {}) {
  const call = createCaller(toSystemError)
  const readPage = async (query, signal) => {
    const body = await call(() => client.get('/audit-log', { query, signal }))
    expectBody(body, (value) => isObject(value) && Array.isArray(value.items), 'audit page')
    return { items: body.items.map(toAuditEntry).filter(Boolean), received: body.items.length, total: Number.isInteger(body.total) ? body.total : body.items.length, page: body.page ?? query.page ?? 1, pageSize: body.pageSize ?? query.pageSize ?? body.items.length }
  }
  return {
    isMock: false,

    // Every entry the Admin may see, newest first (the screen filters them in the interface as it always did).
    listEntries: async ({ signal } = {}) => {
      const entries = []
      let received = 0
      for (let page = 1; page <= MAX_AUDIT_PAGES; page += 1) {
        const result = await readPage({ page, pageSize: AUDIT_PAGE_SIZE }, signal)
        entries.push(...result.items)
        received += result.received // what the server SENT (an entry that was dropped as malformed still counts as read)
        if (received >= result.total || result.received === 0) break
      }
      return entries
    },

    // The server-side query of the contract (category, outcome, from, to, q, page, pageSize), for a screen that pages.
    listPage: async (query = {}, { signal } = {}) => {
      const { received: _received, ...page } = await readPage({ category: query.category, outcome: query.outcome, from: query.from, to: query.to, q: query.query, page: query.page, pageSize: query.pageSize }, signal)
      return page
    },
  }
}

// ---------------------------------------------------------------- templates (read only, clarification 3)

export function createHttpTemplateService({ client = defaultClient } = {}) {
  const call = createCaller(toSystemError)
  return {
    isMock: false,

    // Unknown layouts are never rejected; this only lists what the system recognises.
    list: async ({ signal } = {}) => {
      const body = await call(() => client.get('/templates', { signal }))
      expectBody(body, Array.isArray, 'template list')
      return body.filter((item) => isObject(item) && typeof item.id === 'string' && typeof item.name === 'string').map((item) => ({ id: item.id, name: item.name, documentType: item.documentType ?? null }))
    },
  }
}
