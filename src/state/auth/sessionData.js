// WHEN THE LOCAL DOCUMENT DATA IS WIPED (Decision 51 follow-up; Mock mode in practice).
//
// In development the "server" of the documents is an in-memory store (src/dev, src/services/documentStore.js). It is wiped when a session ends so that
// one user's documents never reach the next user. That wipe used to run for EVERY end of a session, including an expiry: a user whose edits had already
// been autosaved (nothing unsaved, so Decision 51 had nothing to preserve) signed in again as the same user and found the saved edits gone. A real
// server does not forget saved data when a session expires, so neither may the simulation of it.
//
// The rule, in one place (no browser and no React needed to test it):
//
//   a session ENDS by an EXPIRY        -> the data STAYS (Mock only: keepOnExpiry), remembered for the SAME user's next sign-in; the sign-in screen
//                                         shows nothing of it
//   a session ENDS any other way       -> WIPE, after the screens of the ended session have unmounted (they store their pending edits while
//                                         unmounting): an explicit sign-out in this tab, a logout signalled by another tab, a discard of preserved edits
//   a DIFFERENT user becomes signed in -> WIPE, synchronously, BEFORE any listener (so before any render) can see the new user
//   the same user signs in again       -> nothing is wiped
//
// With keepOnExpiry false (every real, HTTP-mode build) an expiry wipes exactly as before: nothing is held there but revision numbers, and the server
// owns the documents. Nothing is ever written to localStorage, sessionStorage or IndexedDB by this module: the data stays only where it already was, in
// the memory of the tab, and a reload loses it as before.
//
// Decision 51 (unsaved edits) is untouched: while edits are unsaved the authentication state is "expired" and the user is NOT ended at all.

import { SESSION_EXPIRED } from './authStore.js'

// clear() wipes the local document data. Returns:
//   onStateChange(state, previous)  hand it to createAuthStore as onStateChange (runs synchronously, before any listener)
//   setClear(fn)                    replaces clear (used to keep the application's latest callback)
//   afterRender()                   call it after the interface has re-rendered for a state change (a React effect): performs the wipe of an ended session
export function createSessionDataGuard({ clear = () => {}, keepOnExpiry = false } = {}) {
  let wipe = clear
  // The id of the user whose data the local store may still hold (kept across an expiry); null when it holds nobody's data.
  let holder = null
  // A session ended in a way that must wipe, and the wipe is waiting for the screens of that session to unmount.
  let wipePending = false

  return {
    onStateChange(state, previous) {
      const user = state.user
      if (user) {
        // A DIFFERENT user is signing in while the previous user's data is still held (it was kept across an expiry), or a wipe is still waiting: wipe
        // NOW, in the same synchronous step that publishes the new state, i.e. before the interface can render anything for the new user.
        if (wipePending || (holder !== null && holder !== user.id)) wipe()
        wipePending = false
        holder = user.id
        return
      }
      // Only the moment a user's session ENDS matters (later states with nobody signed in change nothing).
      if (previous?.user) {
        if (keepOnExpiry && state.error === SESSION_EXPIRED) return // an expiry: the data stays for the same user, holder is kept
        wipePending = true // an explicit sign-out, a logout in another tab, a discard
        holder = null
      }
    },

    afterRender() {
      if (!wipePending) return
      wipePending = false
      wipe()
    },

    // The application replaces what a wipe does whenever its callback changes (a React effect, never during a render).
    setClear(next) {
      wipe = typeof next === 'function' ? next : clear
    },
  }
}
