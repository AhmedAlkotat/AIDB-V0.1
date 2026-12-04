// Real PDFs for the tests that upload to the development contract server. Since the final remediation batch the server READS the page count of
// every uploaded PDF (it no longer trusts the client), so placeholder bytes such as `new Uint8Array(2048)` are rightly refused. Not a test file.

import { PDFDocument } from 'pdf-lib'

const cache = new Map()

// A valid PDF with `pageCount` blank pages (a few hundred bytes), as bytes. Cached: the same bytes for the same count.
export async function makePdfBytes(pageCount = 1) {
  if (!cache.has(pageCount)) {
    const document = await PDFDocument.create()
    for (let index = 0; index < pageCount; index += 1) document.addPage([200, 200])
    cache.set(pageCount, await document.save())
  }
  return cache.get(pageCount)
}

export async function makePdfFile(name = 'scan.pdf', pageCount = 1) {
  return new File([await makePdfBytes(pageCount)], name, { type: 'application/pdf' })
}
