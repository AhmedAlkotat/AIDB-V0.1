// Small helpers shared by the HTTP adapters (Batch E, Wave 2). They contain NO endpoint and no schema: every adapter owns
// its own paths and DTO mapping. What they do is the same everywhere:
//   - a failure of the caller's OWN cancellation is passed through unchanged (it is not a service failure);
//   - every other failure becomes the domain error the screens already understand (apiErrors.js), so a status code
//     never leaves the services;
//   - a malformed answer (not the shape the contract promises) is an error, never a guess and never a simulated success.

import { SYSTEM_ERROR, SystemError } from './systemErrors.js'

// Cancelled by the caller (a screen that was left): neither a network failure nor a server failure.
export const isCancellation = (error) => error?.name === 'AbortError'

// `idSegment('a/b')` -> 'a%2Fb': an id taken from user-visible data can never change the path it is put into.
export const idSegment = (id) => encodeURIComponent(String(id))

// Runs an operation and turns its failure into the domain error made by `toError` (apiErrors.js).
export function createCaller(toError) {
  return async function call(operation) {
    try {
      return await operation()
    } catch (error) {
      if (isCancellation(error)) throw error
      throw toError(error)
    }
  }
}

export const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// The answer of the server must be what the contract says. `check` is a predicate over the parsed body.
export function expectBody(body, check, what) {
  if (!check(body)) throw new SystemError(SYSTEM_ERROR.unknown, { message: `The server sent an unexpected ${what}.` })
  return body
}

const abortError = () => Object.assign(new Error('Aborted'), { name: 'AbortError' })

// Identical READS that are in flight at the same time are made ONCE (L7: polling amplification). Every polling tick makes every
// subscribed screen re-read its data; without this three screens watching the document list sent three identical requests per
// tick. `shared(key, load, signal)` starts `load(signal)` for the first caller and hands the same answer to the others. A
// caller that cancels only stops WAITING; the request itself is cancelled when NO caller waits any more. A failed read is shared
// too, and the next call after it starts a fresh request.
export function createSharedReads() {
  const inFlight = new Map()
  return function shared(key, load, signal) {
    let entry = inFlight.get(key)
    if (!entry) {
      const controller = new AbortController()
      entry = { controller, waiters: 0, settled: false }
      const current = entry
      current.promise = load(controller.signal).finally(() => {
        current.settled = true
        if (inFlight.get(key) === current) inFlight.delete(key)
      })
      current.promise.catch(() => {}) // every waiter handles its own rejection; this only prevents an unhandled one
      inFlight.set(key, current)
    }
    const current = entry
    current.waiters += 1
    return new Promise((resolve, reject) => {
      let done = false
      const leave = () => {
        if (done) return
        done = true
        signal?.removeEventListener('abort', onAbort)
        current.waiters -= 1
        if (current.waiters === 0 && !current.settled) {
          current.controller.abort()
          if (inFlight.get(key) === current) inFlight.delete(key)
        }
      }
      const onAbort = () => {
        leave()
        reject(abortError())
      }
      if (signal?.aborted) return onAbort()
      signal?.addEventListener('abort', onAbort, { once: true })
      current.promise.then(
        (value) => {
          if (done) return
          leave()
          resolve(value)
        },
        (error) => {
          if (done) return
          leave()
          reject(error)
        },
      )
    })
  }
}
