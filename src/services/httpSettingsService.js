// The HTTP adapters of the settings and storage services (see settingsService.js, storageService.js). PROPOSED CONTRACT,
// NOT AGREED (docs/api/openapi.draft.yaml, tags `settings`; `GET /storage/status`). Every value is PROVISIONAL and decided by
// the server; the interface only reads, previews and writes them. The server validates again and answers `invalidInput`
// with `fields`, which the forms show next to the field.

import { apiClient as defaultClient } from './apiClient.js'
import { toSystemError } from './apiErrors.js'
import { createCaller, expectBody, isObject } from './httpSupport.js'
import { coerceSection, getEmployeeLimits, normalizeSettings, REQUIRED_SETTINGS_SECTIONS, SETTINGS_SECTIONS } from '../domain/settings/settings.js'
import { getStorageLevel, getUsedPercent } from '../domain/storage/storage.js'
import { SYSTEM_ERROR, SystemError } from './systemErrors.js'

const sectionPath = (section) => {
  // A section name only ever comes from the closed list: anything else is refused before a request is made.
  if (!SETTINGS_SECTIONS.includes(section)) throw new SystemError(SYSTEM_ERROR.invalidInput, { fields: { section: 'unknownSection' } })
  return `/settings/${section}`
}

// The settings answer must hold every section; the optional keys of a section are filled by normalizeSettings (the same
// function the screens always used). A missing section is a malformed answer, not something to fill with defaults.
function toSettings(body) {
  expectBody(body, (value) => isObject(value) && REQUIRED_SETTINGS_SECTIONS.every((section) => isObject(value[section])), 'settings answer')
  return normalizeSettings(body)
}

export function createHttpSettingsService({ client = defaultClient } = {}) {
  const call = createCaller(toSystemError)
  return {
    isMock: false,

    getSettings: async ({ signal } = {}) => toSettings(await call(() => client.get('/settings', { signal }))),

    // Every signed-in user may read the limits (they decide whether a file or a page selection is accepted).
    getLimits: async ({ signal } = {}) => {
      const body = await call(() => client.get('/settings/limits', { signal }))
      expectBody(body, (value) => isObject(value) && Number.isInteger(value.maxFileSizeMb) && Number.isInteger(value.maxSelectedPages), 'limits answer')
      return getEmployeeLimits({ uploads: body })
    },

    previewImpact: async (section, values) => {
      const body = await call(() => client.post(`${sectionPath(section)}/preview`, coerceSection(section, values)))
      expectBody(body, isObject, 'impact answer')
      return { recycleBinExpiring: body.recycleBinExpiring ?? 0, auditEntriesExpiring: body.auditEntriesExpiring ?? 0, backupsExpiring: body.backupsExpiring ?? 0 }
    },

    updateSection: async (section, values) => toSettings(await call(() => client.put(sectionPath(section), coerceSection(section, values)))),
  }
}

// Storage monitoring (Admin only). The server measures; the percentage and the level are DERIVED here from its figures and
// from ITS thresholds with the same pure functions the screens always used.
export function createHttpStorageService({ client = defaultClient } = {}) {
  const call = createCaller(toSystemError)
  return {
    isMock: false,

    getStatus: async ({ signal } = {}) => {
      const body = await call(() => client.get('/storage/status', { signal }))
      expectBody(body, (value) => isObject(value) && Number.isFinite(value.totalBytes) && Number.isFinite(value.usedBytes) && isObject(value.thresholds) && Number.isFinite(value.thresholds.warningPercent) && Number.isFinite(value.thresholds.criticalPercent), 'storage answer')
      const usedPercent = getUsedPercent(body.usedBytes, body.totalBytes)
      return {
        totalBytes: body.totalBytes,
        usedBytes: body.usedBytes,
        usedPercent,
        level: getStorageLevel(usedPercent, body.thresholds),
        breakdown: isObject(body.breakdown) ? { ...body.breakdown } : {},
        thresholds: { warningPercent: body.thresholds.warningPercent, criticalPercent: body.thresholds.criticalPercent },
      }
    },
  }
}
