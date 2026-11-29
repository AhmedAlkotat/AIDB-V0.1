// Where Vite keeps its dependency cache (Batch E, Wave 2: cache isolation).
//
// THE PROBLEM it solves: the development server (`npm run dev`, start_AIDP.bat, the browser checks) and every test process
// (`npm test` runs each test file in its OWN process, in parallel, and several create their own Vite server for server-side
// rendering) all used the single default cache `node_modules/.vite`. Two Vite instances writing optimized dependencies into one
// directory can corrupt each other: the symptom was "Invalid hook call" (two copies of React) in the render tests whenever a
// dev server was running, and flaky runs when test files raced.
//
// THE RULE:
//   - a TEST process (`node --test` sets NODE_TEST_CONTEXT in every child) gets its OWN directory, named after its process id,
//     under node_modules/.vite-test/. Nothing is shared between test processes or with the dev server, and the directory is
//     removed when the process ends;
//   - everything else (dev server, `vite build`, `vite preview`) keeps Vite's default cache, untouched;
//   - AIDP_VITE_CACHE_DIR overrides both (an absolute or project-relative path), e.g. to run two dev servers side by side.
//
// No change to the build: the cache only holds pre-bundled dependencies, never the production output.

import { rmSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

export const TEST_CACHE_ROOT = join('node_modules', '.vite-test')

// `env` and `pid` are parameters so the rule is testable. Returns a path, or undefined for "Vite's default".
export function resolveCacheDir({ env = process.env, pid = process.pid, root = process.cwd() } = {}) {
  const override = typeof env.AIDP_VITE_CACHE_DIR === 'string' ? env.AIDP_VITE_CACHE_DIR.trim() : ''
  if (override !== '') return isAbsolute(override) ? override : resolve(root, override)
  if (env.NODE_TEST_CONTEXT) return resolve(root, TEST_CACHE_ROOT, String(pid))
  return undefined
}

const CLEANUP = Symbol.for('aidp.viteTestCacheCleanup')

// Removes this test process's private cache when the process ends (the config is loaded once per Vite server, so this is
// registered once per process).
export function removeOnExit(dir, { env = process.env, proc = process } = {}) {
  if (!dir || !env.NODE_TEST_CONTEXT || proc[CLEANUP]) return
  proc[CLEANUP] = true
  proc.once('exit', () => {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // A leftover cache directory is harmless (it is ignored by Git and never read by another process).
    }
  })
}
