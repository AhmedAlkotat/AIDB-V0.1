// Offline PDF.js (decision 21: no Internet in the final system). PDF.js 6.x needs runtime assets the application never configured:
// character maps (cMapUrl), standard-font substitutes (standardFontDataUrl) and the JBIG2 / JPEG 2000 decoders (wasmUrl). They ship
// with the application under public/pdfjs, copied unchanged from the installed pdfjs-dist by scripts/sync-pdfjs-assets.mjs.
//
// These tests prove the wiring and the shipped files. Real rendering (Arabic with embedded fonts, standard fonts, a predefined CMap,
// a JPEG 2000 image) with the Internet blocked is verified in a real browser by scripts/browser-checks/pdf-offline.check.mjs.

import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { installedVersion, PDFJS_ASSET_SETS, plannedFiles, sync } from '../scripts/sync-pdfjs-assets.mjs'
import { getPdfjsAssetOptions, PDFJS_ASSET_FOLDERS, resolvePdfjsAssetOptions } from '../src/services/pdfjsAssets.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (path) => readFileSync(join(root, path), 'utf8')
const list = (path) => readdirSync(join(root, path))

describe('where PDF.js finds its assets', () => {
  test('absolute URLs on the application\'s own origin, under <base>/pdfjs/, packed CMaps', () => {
    const options = resolvePdfjsAssetOptions({ baseUrl: '/', documentBase: 'http://192.168.1.10:8080/corrections/review/d1' })
    assert.deepEqual(options, {
      cMapUrl: 'http://192.168.1.10:8080/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: 'http://192.168.1.10:8080/pdfjs/standard_fonts/',
      wasmUrl: 'http://192.168.1.10:8080/pdfjs/wasm/',
    })
  })

  test('a build under a sub-path, or with relative asset paths, still resolves next to the application (Vite BASE_URL)', () => {
    assert.equal(resolvePdfjsAssetOptions({ baseUrl: '/aidp/', documentBase: 'http://host/aidp/archive' }).cMapUrl, 'http://host/aidp/pdfjs/cmaps/')
    assert.equal(resolvePdfjsAssetOptions({ baseUrl: '/aidp', documentBase: 'http://host/aidp/archive' }).wasmUrl, 'http://host/aidp/pdfjs/wasm/', 'a missing trailing slash is added')
    assert.equal(resolvePdfjsAssetOptions({ baseUrl: './', documentBase: 'http://host/app/' }).standardFontDataUrl, 'http://host/app/pdfjs/standard_fonts/')
  })

  test('every URL ends with a slash (PDF.js appends file names) and points at a folder that is shipped', () => {
    const options = resolvePdfjsAssetOptions()
    for (const key of ['cMapUrl', 'standardFontDataUrl', 'wasmUrl']) {
      assert.match(options[key], /\/$/, key)
      assert.equal(new URL(options[key]).origin, 'http://localhost')
    }
    for (const folder of Object.values(PDFJS_ASSET_FOLDERS)) assert.ok(existsSync(join(root, 'public', folder)), folder)
  })

  test('the running application asks for the same (the document base falls back safely outside a browser)', () => {
    assert.deepEqual(Object.keys(getPdfjsAssetOptions()).sort(), ['cMapPacked', 'cMapUrl', 'standardFontDataUrl', 'wasmUrl'])
    assert.match(getPdfjsAssetOptions().cMapUrl, /\/pdfjs\/cmaps\/$/)
  })

  test('the viewer opens PDFs with those options, still without WebAssembly (no CSP exception) and without XFA', () => {
    const source = read('src/services/pdfDocumentService.js')
    assert.match(source, /getPdfjsAssetOptions\(\)/)
    assert.match(source, /pdfjs\.getDocument\(\{ data, useWasm: false, enableXfa: false, isEvalSupported: false, \.\.\.getPdfjsAssetOptions\(\) \}\)/) // L-7: evaluation is switched off too
    assert.doesNotMatch(source.replace(/\/\/[^\n]*/g, ''), /https?:\/\//)
  })
})

describe('the shipped assets', () => {
  test('public/pdfjs is byte-identical to the installed pdfjs-dist (run `npm run assets:pdfjs` after an upgrade) and holds nothing stale', () => {
    const result = sync({ checkOnly: true })
    assert.deepEqual(result.problems, [])
    assert.equal(result.version, installedVersion())
    assert.match(read('public/pdfjs/NOTICE.txt'), new RegExp(`pdfjs-dist@${installedVersion().replaceAll('.', '\\.')}`))
  })

  test('what is shipped: the packed CMaps, the standard-font substitutes and ONLY the JavaScript image decoders', () => {
    assert.ok(list('public/pdfjs/cmaps').filter((name) => name.endsWith('.bcmap')).length > 150)
    assert.ok(list('public/pdfjs/cmaps').includes('UniJIS-UCS2-H.bcmap'))
    assert.ok(list('public/pdfjs/cmaps').includes('Identity-H.bcmap') === false, 'Identity is built into PDF.js and has no file')
    for (const name of ['FoxitDingbats.pfb', 'FoxitSymbol.pfb', 'FoxitSerif.pfb', 'FoxitFixed.pfb', 'LiberationSans-Regular.ttf', 'LiberationSans-Bold.ttf']) assert.ok(list('public/pdfjs/standard_fonts').includes(name), name)
    assert.deepEqual(list('public/pdfjs/wasm').filter((name) => /\.(?:js|wasm)$/.test(name)).sort(), ['jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js'])
  })

  test('nothing unnecessary is copied: no .wasm binary, no QuickJS scripting sandbox, no ICC profile, no CJK-free subset of the package', () => {
    const everything = []
    const walk = (directory) => {
      for (const name of readdirSync(join(root, directory))) {
        const path = `${directory}/${name}`
        if (statSync(join(root, path)).isDirectory()) walk(path)
        else everything.push(path)
      }
    }
    walk('public/pdfjs')
    assert.deepEqual(everything.filter((path) => /\.wasm$|quickjs|\.icc$/i.test(path)), [])
    assert.equal(everything.filter((path) => !/^public\/pdfjs\/(?:cmaps|standard_fonts|wasm)\/|^public\/pdfjs\/NOTICE\.txt$/.test(path)).length, 0)
    assert.equal(everything.length, plannedFiles().length + 1) // every planned file and the NOTICE
    for (const [folder, wanted] of Object.entries(PDFJS_ASSET_SETS)) assert.ok(list(`public/pdfjs/${folder}`).every(wanted), folder)
  })

  test('licenses and attribution are preserved next to what they cover, and PDF.js\'s own license is served', () => {
    assert.match(read('public/licenses/pdfjs-Apache-2.0.txt'), /Apache License[\s\S]*Version 2\.0/)
    assert.match(read('public/pdfjs/cmaps/LICENSE'), /Apache License|Copyright/)
    assert.ok(read('public/pdfjs/standard_fonts/LICENSE_FOXIT').length > 100)
    assert.match(read('public/pdfjs/standard_fonts/LICENSE_LIBERATION'), /Liberation|SIL|Copyright/)
    assert.ok(read('public/pdfjs/wasm/LICENSE_JBIG2').length > 100)
    assert.ok(read('public/pdfjs/wasm/LICENSE_OPENJPEG').length > 100)
    assert.match(read('public/pdfjs/NOTICE.txt'), /Apache-2\.0/)
  })

  test('the shipped JavaScript contains no external URL that could be requested', () => {
    for (const name of ['jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js']) {
      const text = read(`public/pdfjs/wasm/${name}`)
      assert.equal(/\bfetch\s*\(\s*["'`]https?:/.test(text), false, name)
      assert.equal(/(?:src|href|import)\s*[=(]\s*["'`]https?:/.test(text), false, name)
    }
  })

  test('the npm script exists and the check mode is wired into the offline browser checks', () => {
    const scripts = JSON.parse(read('package.json')).scripts
    assert.equal(scripts['assets:pdfjs'], 'node scripts/sync-pdfjs-assets.mjs')
    assert.match(scripts['check:browser:self-contained'], /pdf-offline\.check\.mjs/)
    assert.match(scripts['check:browser:self-contained'], /cross-tab\.check\.mjs/)
  })

  test('the linter does not lint the vendored files', () => {
    assert.ok(JSON.parse(read('.oxlintrc.json')).ignorePatterns.includes('public/pdfjs/**'))
  })
})
