// Small PDFs written BY HAND (no dependency) that exercise exactly the PDF.js runtime assets the application ships under
// public/pdfjs (see scripts/sync-pdfjs-assets.mjs). Each one is valid, tiny and deterministic.
//
//   standardFontsPdf()   two NON-embedded standard fonts (ZapfDingbats and Symbol): drawn only from the bundled standard-font data
//   cMapPdf()            a NON-embedded Japanese font with the predefined CMap UniJIS-UCS2-H: its characters need cmaps/UniJIS-UCS2-H.bcmap
//   jpxPdf()             a JPEG 2000 image (left half red, right half blue): decoded by the bundled JavaScript OpenJPEG fallback
//
// Not covered because no encoder is available here: a real JBIG2 stream. It shares the loading mechanism with JPEG 2000 (wasmUrl +
// the *_nowasm_fallback.js file), which the JPEG 2000 file does exercise.

const JPX_BASE64 = 'AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAAQAAAAEAAAwcHAAAAAAAPY29scgEAAAAAABAAAAF1anAyY/9P/1EALwAAAAAAQAAAAEAAAAAAAAAAAAAAAEAAAABAAAAAAAAAAAAAAwcBAQcBAQcBAf9SAAwAAAABAAUEBAAB/1wAE0BASEhQSEhQSEhQSEhQSEhQ/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAA7gAB/5PfgCgCntn0n8+0FAh+9u6J34AoCVblvH/H2ggAAWtV88D5AYAIGH/H2ggACCNe5sfaEgAX1uNcyJ/K0IbA+QMAFyrhOC5/x9oSABcq4VzIn8rQF8faGAAiGgkhRL0xWAMFfyfA+QQAIW3xjr91sy/H2hgAIW4HIUS9MVgDBX8nx9osADaeQataR8ZElB7+IibUVt1+cHfN83/B84sANfI/433LysixWwXH2iwANfI/q1pHxkSUHv4iJtRW3X5wd83zf8faDABfpsc//3/A+QMAXvrFP5v7x9oMAF76xT//f//Z'

// Writes a PDF from a list of object bodies (1-based object numbers), with a correct cross-reference table.
function buildPdf(objects) {
  const encoder = new TextEncoder()
  const chunks = [encoder.encode('%PDF-1.7\n')]
  const offsets = []
  let length = chunks[0].length
  objects.forEach((body, index) => {
    offsets.push(length)
    const head = encoder.encode(`${index + 1} 0 obj\n`)
    const tail = encoder.encode('\nendobj\n')
    const middle = typeof body === 'string' ? encoder.encode(body) : body
    for (const chunk of [head, middle, tail]) {
      chunks.push(chunk)
      length += chunk.length
    }
  })
  const xrefAt = length
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) xref += `${String(offset).padStart(10, '0')} 00000 n \n`
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`
  chunks.push(encoder.encode(xref))
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}

const stream = (dictionary, content) => {
  const body = typeof content === 'string' ? new TextEncoder().encode(content) : content
  const head = new TextEncoder().encode(`<< ${dictionary} /Length ${body.length} >>\nstream\n`)
  const tail = new TextEncoder().encode('\nendstream')
  const joined = new Uint8Array(head.length + body.length + tail.length)
  joined.set(head, 0)
  joined.set(body, head.length)
  joined.set(tail, head.length + body.length)
  return joined
}

const page = (resources, content, size = '[0 0 300 200]') => [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  `<< /Type /Page /Parent 2 0 R /MediaBox ${size} /Contents 4 0 R /Resources << ${resources} >> >>`,
  stream('', content),
]

export const standardFontsPdf = () =>
  buildPdf([
    ...page('/Font << /F1 5 0 R /F2 6 0 R >>', 'BT /F1 48 Tf 20 120 Td (abcdefgh) Tj ET BT /F2 48 Tf 20 50 Td (abcdefgh) Tj ET'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /ZapfDingbats >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Symbol >>',
  ])

// 日本 in UCS-2. The font is not embedded and its encoding is a predefined CMap that PDF.js must load.
export const cMapPdf = () =>
  buildPdf([
    ...page('/Font << /F1 5 0 R >>', 'BT /F1 60 Tf 20 80 Td <65E5672C> Tj ET'),
    '<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiMin-W3-UniJIS-UCS2-H /Encoding /UniJIS-UCS2-H /DescendantFonts [6 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiMin-W3 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /DW 1000 >>',
  ])

export const jpxPdf = () =>
  buildPdf([
    ...page('/XObject << /Im0 5 0 R >>', 'q 200 0 0 200 0 0 cm /Im0 Do Q', '[0 0 200 200]'),
    stream('/Type /XObject /Subtype /Image /Width 64 /Height 64 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /JPXDecode', Uint8Array.from(Buffer.from(JPX_BASE64, 'base64'))),
  ])
