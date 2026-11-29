// Batch E / Wave 2 (decision 21): the frontend must load and run with NO Internet access (the final system is local; only the
// LAN to the local Backend remains). These tests scan the SOURCE for every way a page can reach an external host; the
// browser check scripts/browser-checks/offline.check.mjs verifies the real thing in Chrome against the production build.

import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (path) => readFileSync(join(root, path), 'utf8')

function filesUnder(directory, extensions) {
  const found = []
  for (const name of readdirSync(join(root, directory))) {
    const path = join(directory, name)
    if (statSync(join(root, path)).isDirectory()) found.push(...filesUnder(path, extensions))
    else if (extensions.some((extension) => name.endsWith(extension))) found.push(path)
  }
  return found
}

// Comments may mention URLs (a license, a project page); code and markup may not LOAD from them.
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1').replace(/<!--[\s\S]*?-->/g, '')
const EXTERNAL = /\b(?:https?:)?\/\/(?!localhost\b|127\.0\.0\.1\b|www\.w3\.org\/)[a-z0-9-]+\.[a-z]{2,}/i

describe('no external host is loaded at run time', () => {
  test('index.html loads nothing from the Internet (no font service, no CDN script or stylesheet, no preconnect)', () => {
    const html = withoutComments(read('index.html'))
    assert.doesNotMatch(html, /fonts\.googleapis|fonts\.gstatic|cdn\.|unpkg|jsdelivr|cloudflare/i)
    assert.doesNotMatch(html, /rel="preconnect"/)
    for (const [tag] of html.matchAll(/<(?:link|script|img|iframe)\b[^>]*>/gi)) assert.doesNotMatch(tag, /(?:src|href)="(?:https?:)?\/\//i, tag)
  })

  test('no stylesheet imports or references an external URL (@import, url(...))', () => {
    for (const file of filesUnder('src', ['.css'])) {
      const css = withoutComments(read(file))
      for (const [, target] of css.matchAll(/(?:@import\s+(?:url\()?|url\()\s*['"]?([^'")\s]+)/gi)) {
        assert.doesNotMatch(target, /^(?:https?:)?\/\//i, `${file} loads ${target}`)
        if (!/^(?:data:|#)/.test(target)) assert.ok(existsSync(join(root, file, '..', target)), `${file}: ${target} does not exist`)
      }
    }
  })

  test('no source file fetches, imports or embeds an external URL (the SVG/XML namespace is not a request)', () => {
    const allowed = [/^src\/dev\//, /^src\/data\/mock\//] // the development simulations are not part of the production bundle
    const offenders = []
    for (const file of filesUnder('src', ['.js', '.jsx'])) {
      if (allowed.some((pattern) => pattern.test(relative(root, join(root, file)).replaceAll('\\', '/')))) continue
      const code = withoutComments(read(file))
      for (const match of code.matchAll(/(['"`])((?:https?:)?\/\/[^'"`\s]+)\1/g)) {
        if (/^https?:\/\/www\.w3\.org\//.test(match[2])) continue
        if (EXTERNAL.test(match[2])) offenders.push(`${file}: ${match[2]}`)
      }
    }
    assert.deepEqual(offenders, [])
  })

  test('the public folder holds no remote reference either', () => {
    for (const file of filesUnder('public', ['.html', '.svg', '.css', '.js', '.json', '.webmanifest'])) {
      const text = withoutComments(read(file)).replace(/xmlns(?::\w+)?="[^"]*"/g, '')
      assert.doesNotMatch(text, /(?:src|href)=["'](?:https?:)?\/\//i, file)
      assert.doesNotMatch(text, /url\(\s*['"]?(?:https?:)?\/\//i, file)
    }
  })

  test('PDF.js and its worker are bundled by Vite (a local `?url` import), never fetched from a CDN', () => {
    const source = read('src/services/pdfMetadataService.js')
    assert.match(source, /pdf\.worker\.min\.mjs\?url/)
    assert.doesNotMatch(withoutComments(source), /https?:\/\//)
  })
})

describe('the Cairo font is served by this application (SIL OFL 1.1)', () => {
  const fontFiles = ['cairo-arabic-wght-normal.woff2', 'cairo-latin-ext-wght-normal.woff2', 'cairo-latin-wght-normal.woff2']

  test('the three WOFF2 subsets exist, are real WOFF2 files, and are small enough to ship', () => {
    for (const name of fontFiles) {
      const bytes = readFileSync(join(root, 'src/assets/fonts', name))
      assert.equal(bytes.subarray(0, 4).toString('latin1'), 'wOF2', `${name} is not a WOFF2 file`)
      assert.ok(bytes.length > 10_000 && bytes.length < 200_000, `${name}: ${bytes.length} bytes`)
    }
  })

  test('fonts.css declares family "Cairo" from LOCAL files only, with a unicode-range per subset, covering the Arabic block', () => {
    const css = read('src/styles/fonts.css')
    const code = withoutComments(css)
    assert.equal((code.match(/@font-face/g) ?? []).length, 3)
    assert.equal((code.match(/font-family: 'Cairo'/g) ?? []).length, 3)
    for (const name of fontFiles) assert.match(code, new RegExp(`url\\('\\.\\./assets/fonts/${name}'\\) format\\('woff2'\\)`))
    assert.equal((code.match(/unicode-range:/g) ?? []).length, 3)
    assert.match(code, /U\+0600-06FF/) // Arabic
    assert.match(code, /font-display: swap/)
    assert.doesNotMatch(code, /https?:/)
  })

  test('the application imports the font styles, and the typeface name used everywhere is still "Cairo" with the same fallbacks', () => {
    assert.match(read('src/bootstrap.jsx'), /import '\.\/styles\/fonts\.css'/)
    assert.ok(read('src/bootstrap.jsx').indexOf('fonts.css') < read('src/bootstrap.jsx').indexOf('global.css'))
    assert.match(read('src/styles/global.css'), /--font-sans: 'Cairo', Tahoma, Arial, sans-serif;/)
  })

  test('the license and the attribution are kept: OFL text next to the fonts and served with the app, the copyright holder named', () => {
    for (const path of ['src/assets/fonts/OFL.txt', 'public/licenses/Cairo-OFL-1.1.txt']) {
      const text = read(path)
      assert.match(text, /Copyright 2009 The Cairo Project Authors/)
      assert.match(text, /SIL OPEN FONT LICENSE Version 1\.1/)
    }
    assert.equal(read('src/assets/fonts/OFL.txt'), read('public/licenses/Cairo-OFL-1.1.txt'))
    const notice = read('src/assets/fonts/README.md')
    assert.match(notice, /SIL Open Font License 1\.1/)
    assert.match(notice, /@fontsource-variable\/cairo/)
    assert.match(notice, /unchanged/i)
  })

  test('the Arabic RTL typography is untouched: the document is still lang=ar dir=rtl and no external font service remains anywhere', () => {
    const html = read('index.html')
    assert.match(html, /<html lang="ar" dir="rtl">/)
    for (const file of [...filesUnder('src', ['.css', '.js', '.jsx']), 'index.html']) assert.doesNotMatch(read(file), /fonts\.googleapis\.com|fonts\.gstatic\.com/, file)
  })
})
