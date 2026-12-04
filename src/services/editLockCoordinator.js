// M2: keeps the review sessions of ONE browser tab from stepping on each other's edit lock.
//
// THE RACE it removes: leaving a review releases the lock (after saving), and opening the same document again takes it. With a real network
// those two requests are in flight at the same time; if the release of the session that was LEFT reaches the server after the acquisition of
// the session that was just OPENED, the new session silently loses the lock it was granted and the user sees "Start editing" for no reason.
//
// THE RULE: every session gets its own handle on the service (`forSession()`), and per document
//   - acquire and release go out one after the other (a release that was asked for first is finished before the next acquisition starts);
//   - a handle releases the lock only while it is the one that took it last: if another session of this tab has taken the lock since, the old
//     session's release does nothing (the lock now belongs to the new session, it is the same user's lock).
// Renewing, checking and watching are passed through unchanged. Nothing here weakens the lock: the SERVER still grants it to one user at a
// time, checks it on every save, and refuses to let anyone release a lock that is not theirs.
//
// Several TABS of one user are not coordinated here (the lock is the USER's: see docs/unified-editor.md §9): each tab has its own coordinator.

export function createLockCoordinator(service) {
  const documents = new Map() // documentId -> { tail: Promise, owner: object | null }
  const stateOf = (documentId) => {
    if (!documents.has(documentId)) documents.set(documentId, { tail: Promise.resolve(), owner: null })
    return documents.get(documentId)
  }
  // Runs `task` after everything asked for this document before it, whether that succeeded or not.
  const inOrder = (documentId, task) => {
    const state = stateOf(documentId)
    const run = state.tail.then(task, task)
    state.tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  return {
    forSession() {
      const handle = {}
      return {
        get isMock() {
          return service.isMock
        },
        acquire: (documentId) =>
          inOrder(documentId, async () => {
            const outcome = await service.acquire(documentId)
            if (outcome.granted) stateOf(documentId).owner = handle
            return outcome
          }),
        release: (documentId) =>
          inOrder(documentId, async () => {
            const state = stateOf(documentId)
            if (state.owner !== handle) return // another session of this tab holds the lock now (or this one never took it)
            state.owner = null
            await service.release(documentId)
          }),
        renew: (documentId) => service.renew(documentId),
        assertHeld: (documentId) => service.assertHeld(documentId),
        subscribe: (documentId, listener) => service.subscribe(documentId, listener),
      }
    },
  }
}
