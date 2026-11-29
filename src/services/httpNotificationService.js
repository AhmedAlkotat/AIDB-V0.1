// The HTTP adapter of the notification service (see notificationService.js). PROPOSED CONTRACT, NOT AGREED
// (docs/api/openapi.draft.yaml, tag `notifications`). The server decides what each user may see (an employee: their own
// documents only; the Admin: everything plus the system alerts); the frontend only shows the list it receives.
//
// A notification only OFFERS a link, it never navigates (decision 3). The shell (NotificationsProvider) already re-reads the
// list every 30 seconds and when the window regains focus (decision D8: polling first), so `subscribe` does not poll again:
// it only tells listeners that THIS client changed something (read state), and a later push channel (SSE) would call the
// same listeners.

import { apiClient as defaultClient } from './apiClient.js'
import { toSystemError } from './apiErrors.js'
import { createCaller, expectBody, idSegment, isObject } from './httpSupport.js'
import { NOTIFICATION_TYPE } from '../domain/notification/notification.js'

const TYPES = Object.values(NOTIFICATION_TYPE)

// Notification DTO { id, type, createdAt, read, documentId?, documentName?, params? } -> the view the shell uses
// ({ ..., unread }). A type the screens cannot describe is dropped (it would render as an empty line), never invented.
function toView(dto) {
  if (!isObject(dto) || typeof dto.id !== 'string' || !TYPES.includes(dto.type) || typeof dto.createdAt !== 'string') return null
  return {
    id: dto.id,
    type: dto.type,
    createdAt: dto.createdAt,
    documentId: dto.documentId ?? null,
    documentName: dto.documentName ?? null,
    params: isObject(dto.params) ? { ...dto.params } : {},
    unread: dto.read !== true,
  }
}

export function createHttpNotificationService({ client = defaultClient } = {}) {
  const call = createCaller(toSystemError)
  const listeners = new Set()
  const notify = () => {
    for (const listener of [...listeners]) listener()
  }
  return {
    isMock: false,

    list: async ({ signal } = {}) => {
      const body = await call(() => client.get('/notifications', { signal }))
      expectBody(body, Array.isArray, 'notification list')
      return body.map(toView).filter(Boolean)
    },

    markRead: async (id) => {
      await call(() => client.post(`/notifications/${idSegment(id)}/read`))
      notify()
    },

    markAllRead: async () => {
      await call(() => client.post('/notifications/read-all'))
      notify()
    },

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
