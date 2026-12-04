// PDF generation for the capture session (Decision 52), entirely in the browser with pdf-lib (a pure
// JavaScript library bundled with the application; it is loaded only when a PDF is generated).
//
// - One PDF page per captured page, in the session's order.
// - Each PDF page has EXACTLY the proportions of its image (long side = A4's long side, 841.89 pt), so nothing
//   is stretched and there are no blank margins.
// - JPEG pages are embedded as they are (no second lossy pass). Only when the PDF exceeds the permitted size are
//   the pages re-encoded at gradually lower quality / resolution; the ladder stops at a level that still keeps
//   printed and handwritten Arabic readable. If even that is too large the caller is told and the user returns
//   to the session (nothing is lost) to remove pages.
// - The result is a normal `File` of type application/pdf: the existing upload page treats it like any picked
//   PDF (validation, preview, page selection, "Start processing").

export const PDF_MIME = 'application/pdf'
export const PDF_LONG_SIDE_POINTS = 841.89

export const PDF_ERROR = Object.freeze({ empty: 'empty', tooLarge: 'tooLarge', failed: 'failed' })

// Re-encoding ladder, tried in order when the size limit is exceeded. Level 0 keeps the captured bytes.
export const COMPRESSION_LEVELS = Object.freeze([
  Object.freeze({ id: 'original', scale: 1, quality: null }),
  Object.freeze({ id: 'high', scale: 1, quality: 0.8 }),
  Object.freeze({ id: 'medium', scale: 0.8, quality: 0.7 }),
  Object.freeze({ id: 'low', scale: 0.65, quality: 0.6 }),
])

const pad = (number) => String(number).padStart(2, '0')

// scan-2026-12-02-1530.pdf — plain ASCII, no document content in the name.
export function captureFileName(date = new Date()) {
  return `scan-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}.pdf`
}

export function pdfPageSize(imageWidth, imageHeight) {
  const factor = PDF_LONG_SIDE_POINTS / Math.max(imageWidth, imageHeight)
  return { width: imageWidth * factor, height: imageHeight * factor }
}

// images: [{ blob, width, height, mime }] in final order. Returns the PDF bytes (Uint8Array).
export async function buildPdfBytes(images, { onProgress } = {}) {
  const { PDFDocument } = await import('pdf-lib')
  const pdf = await PDFDocument.create()
  pdf.setProducer('AIDP')
  pdf.setCreator('AIDP')
  for (let index = 0; index < images.length; index += 1) {
    const image = images[index]
    const bytes = new Uint8Array(await image.blob.arrayBuffer())
    const embedded = image.mime === 'image/png' ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes)
    const size = pdfPageSize(image.width, image.height)
    const page = pdf.addPage([size.width, size.height])
    page.drawImage(embedded, { x: 0, y: 0, width: size.width, height: size.height })
    await onProgress?.({ phase: 'building', done: index + 1, total: images.length })
  }
  return pdf.save()
}

// Builds the PDF and checks it against `maxBytes` (the Admin's maximum file size, in bytes; null = unknown).
//   pages:      the session's pages, each with `result` = { blob, width, height, mime }
//   reencode:   async (result, level) => result — only called when a smaller file is needed (browser only)
//   onProgress: ({ phase, done, total, level })
// Resolves to { ok: true, file, size, level, pageCount } or { ok: false, code, size?, maxBytes? }.
export async function createCapturePdf({ pages, maxBytes = null, reencode, onProgress, now = new Date() }) {
  if (!pages || pages.length === 0) return { ok: false, code: PDF_ERROR.empty }
  const limit = Number.isFinite(maxBytes) ? maxBytes : null
  let lastSize = 0
  try {
    for (const level of COMPRESSION_LEVELS) {
      let images = pages.map((page) => page.result)
      if (level.quality !== null) {
        if (!reencode) break
        const encoded = []
        for (let index = 0; index < pages.length; index += 1) {
          encoded.push(await reencode(pages[index].result, level))
          await onProgress?.({ phase: 'compressing', done: index + 1, total: pages.length, level: level.id })
        }
        images = encoded
      }
      const bytes = await buildPdfBytes(images, { onProgress: (progress) => onProgress?.({ ...progress, level: level.id }) })
      lastSize = bytes.byteLength
      if (limit === null || bytes.byteLength <= limit) {
        const file = new File([bytes], captureFileName(now), { type: PDF_MIME, lastModified: now.getTime() })
        return { ok: true, file, size: bytes.byteLength, level: level.id, pageCount: pages.length }
      }
    }
  } catch {
    // The cause may mention document data: it is not logged, only classified.
    return { ok: false, code: PDF_ERROR.failed }
  }
  return { ok: false, code: PDF_ERROR.tooLarge, size: lastSize, maxBytes: limit }
}
