// Batch E / Wave 2 (decision D5): the Vite cache of the development server and the cache of every test process are separate, so
// they cannot corrupt each other (see vite.cache.js for the problem and the rule).

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { removeOnExit, resolveCacheDir, TEST_CACHE_ROOT } from '../vite.cache.js'

const root = fileURLToPath(new URL('..', import.meta.url))

describe('the cache directory rule', () => {
  test('a test process (NODE_TEST_CONTEXT set by `node --test`) gets its own directory named after its process id', () => {
    const a = resolveCacheDir({ env: { NODE_TEST_CONTEXT: 'child-v8' }, pid: 111, root: '/project' })
    const b = resolveCacheDir({ env: { NODE_TEST_CONTEXT: 'child-v8' }, pid: 222, root: '/project' })
    assert.notEqual(a, b)
    assert.equal(a, resolve('/project', TEST_CACHE_ROOT, '111'))
    assert.ok(a.includes('.vite-test'))
  })

  test('everything else keeps Vite\'s default cache (the dev server, `vite build`, `vite preview`): undefined means "the default"', () => {
    assert.equal(resolveCacheDir({ env: {}, pid: 1, root: '/project' }), undefined)
    assert.equal(resolveCacheDir({ env: { NODE_ENV: 'production' }, pid: 1, root: '/project' }), undefined)
  })

  test('AIDP_VITE_CACHE_DIR overrides both (relative to the project, or absolute); blank is ignored', () => {
    assert.equal(resolveCacheDir({ env: { AIDP_VITE_CACHE_DIR: 'tmp/cache-b' }, root: '/project' }), resolve('/project', 'tmp/cache-b'))
    assert.equal(resolveCacheDir({ env: { AIDP_VITE_CACHE_DIR: '/abs/cache', NODE_TEST_CONTEXT: 'child' }, root: '/project' }), '/abs/cache')
    assert.equal(resolveCacheDir({ env: { AIDP_VITE_CACHE_DIR: '   ' }, root: '/project' }), undefined)
  })

  test('the private cache of a test process is removed when it ends, once; a dev server never registers a removal', () => {
    const listeners = []
    const proc = { once: (event, listener) => listeners.push([event, listener]) }
    removeOnExit(undefined, { env: { NODE_TEST_CONTEXT: 'x' }, proc })
    removeOnExit('/p/.vite-test/1', { env: {}, proc })
    assert.equal(listeners.length, 0)
    removeOnExit('/p/.vite-test/1', { env: { NODE_TEST_CONTEXT: 'x' }, proc })
    removeOnExit('/p/.vite-test/1', { env: { NODE_TEST_CONTEXT: 'x' }, proc })
    assert.deepEqual(listeners.map(([event]) => event), ['exit'])
  })
})

describe('two Vite servers in two parallel processes do not share a cache', () => {
  // Each child starts a REAL Vite server with the project's own config, renders a module (so the cache is used) and reports the
  // cache directory it used. The children run AT THE SAME TIME.
  function runChild(env) {
    const code = `
      import { pathToFileURL } from 'node:url'
      const { createServer } = await import(pathToFileURL(${JSON.stringify(join(root, 'node_modules/vite/dist/node/index.js'))}).href)
      const server = await createServer({ root: ${JSON.stringify(root)}, appType: 'custom', server: { middlewareMode: true, hmr: false }, logLevel: 'error', optimizeDeps: { noDiscovery: true } })
      await server.ssrLoadModule('/src/domain/document/archiveFilter.js')
      console.log(JSON.stringify({ cacheDir: server.config.cacheDir, pid: process.pid }))
      await server.close()
    `
    return new Promise((resolveChild, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', code], { cwd: root, env: { ...process.env, NODE_TEST_CONTEXT: '', AIDP_VITE_CACHE_DIR: '', ...env } })
      let out = ''
      let err = ''
      child.stdout.on('data', (chunk) => (out += chunk))
      child.stderr.on('data', (chunk) => (err += chunk))
      child.on('exit', (status) => (status === 0 ? resolveChild(JSON.parse(out.trim().split('\n').at(-1))) : reject(new Error(err || `exit ${status}`))))
    })
  }

  test('parallel test processes use different directories under node_modules/.vite-test, and remove them when they end', async () => {
    const [a, b] = await Promise.all([runChild({ NODE_TEST_CONTEXT: 'child-v8' }), runChild({ NODE_TEST_CONTEXT: 'child-v8' })])
    assert.notEqual(a.cacheDir, b.cacheDir)
    for (const used of [a, b]) {
      assert.ok(used.cacheDir.replaceAll(String.fromCharCode(92), '/').includes('node_modules/.vite-test/'), used.cacheDir)
      assert.ok(used.cacheDir.endsWith(String(used.pid)), used.cacheDir)
      assert.equal(existsSync(used.cacheDir), false, 'the private cache was left behind')
    }
  })

  test('the development server keeps the default cache (node_modules/.vite), so a test run never touches it', async () => {
    const dev = await runChild({})
    assert.equal(resolve(dev.cacheDir), resolve(root, 'node_modules', '.vite'))
    const test = await runChild({ NODE_TEST_CONTEXT: 'child-v8' })
    assert.notEqual(resolve(test.cacheDir), resolve(dev.cacheDir))
  })

  test('the override lets two dev servers run side by side', async () => {
    const [a, b] = await Promise.all([runChild({ AIDP_VITE_CACHE_DIR: 'node_modules/.vite-a' }), runChild({ AIDP_VITE_CACHE_DIR: 'node_modules/.vite-b' })])
    assert.ok(a.cacheDir.endsWith('.vite-a'))
    assert.ok(b.cacheDir.endsWith('.vite-b'))
  })
})

describe('the build is unchanged', () => {
  test('vite.config.js keeps the React plugin and adds only the cache directory, the development-only proxy and (L-8) the framework chunk split', async () => {
    const config = (await import(pathToFileURL(join(root, 'vite.config.js')).href)).default
    assert.equal(config.plugins.length > 0, true)
    assert.equal(Object.hasOwn(config, 'base'), false)
    assert.ok(Object.keys(config).every((key) => ['plugins', 'cacheDir', 'server', 'build'].includes(key)))
    // The ONLY build setting is the split of the framework into its own chunk: no changed limit, no minifier or target change, no other output option.
    assert.deepEqual(Object.keys(config.build), ['rolldownOptions'])
    assert.deepEqual(Object.keys(config.build.rolldownOptions), ['output'])
    assert.deepEqual(Object.keys(config.build.rolldownOptions.output), ['codeSplitting'])
    assert.deepEqual(config.build.rolldownOptions.output.codeSplitting.groups.map((group) => group.name), ['framework'])
  })
})
