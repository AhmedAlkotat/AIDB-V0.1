// Geometry for the document-capture feature (Decision 52). Pure functions, no DOM: they work on plain
// {x, y} points so they can be tested in Node and reused by the detector, the corner editor and the
// perspective correction.
//
// Corners are always kept in the order [top-left, top-right, bottom-right, bottom-left] of the IMAGE as
// it is shown on screen (physical directions, never mirrored by RTL), and in NORMALISED coordinates
// (0..1 of the image width / height) so they stay valid when the same image is processed at another
// resolution.

export const CORNER_ORDER = Object.freeze(['topLeft', 'topRight', 'bottomRight', 'bottomLeft'])

// The whole frame: what "restore the original" selects.
export function fullFrameCorners() {
  return [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ]
}

// A starting quadrilateral when nothing was detected: the frame with a small margin, so the handles are
// visible and can be dragged inwards.
export function defaultCorners(inset = 0.06) {
  return [
    { x: inset, y: inset },
    { x: 1 - inset, y: inset },
    { x: 1 - inset, y: 1 - inset },
    { x: inset, y: 1 - inset },
  ]
}

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
export const clampPoint = (point) => ({ x: clamp(point.x, 0, 1), y: clamp(point.y, 0, 1) })

// Sorts four unordered points into [top-left, top-right, bottom-right, bottom-left] with the classic
// sum / difference rule: the top-left point has the smallest x + y, the bottom-right the largest, the
// top-right the largest x - y and the bottom-left the smallest. Falls back to an angular sort when two
// roles would pick the same point (a very rotated quadrilateral).
export function orderCorners(points) {
  if (!Array.isArray(points) || points.length !== 4) throw new RangeError('orderCorners needs exactly four points')
  const by = (score, pick) => points.reduce((best, point) => (pick(score(point), score(best)) ? point : best))
  const ordered = [
    by((p) => p.x + p.y, (a, b) => a < b),
    by((p) => p.x - p.y, (a, b) => a > b),
    by((p) => p.x + p.y, (a, b) => a > b),
    by((p) => p.x - p.y, (a, b) => a < b),
  ]
  if (new Set(ordered).size === 4) return ordered.map((point) => ({ ...point }))
  const center = { x: points.reduce((sum, p) => sum + p.x, 0) / 4, y: points.reduce((sum, p) => sum + p.y, 0) / 4 }
  const byAngle = [...points].sort((a, b) => Math.atan2(a.y - center.y, a.x - center.x) - Math.atan2(b.y - center.y, b.x - center.x))
  // Angles run clockwise on screen (y grows downwards) starting at the left; rotate so the top-left is first.
  const start = byAngle.reduce((best, point, index) => (point.x + point.y < byAngle[best].x + byAngle[best].y ? index : best), 0)
  return [0, 1, 2, 3].map((offset) => ({ ...byAngle[(start + offset) % 4] }))
}

// Shoelace area of a polygon (absolute value).
export function polygonArea(points) {
  let sum = 0
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index]
    const b = points[(index + 1) % points.length]
    sum += a.x * b.y - b.x * a.y
  }
  return Math.abs(sum) / 2
}

// True when the polygon is convex and not degenerate (all cross products have the same sign).
export function isConvex(points) {
  let sign = 0
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index]
    const b = points[(index + 1) % points.length]
    const c = points[(index + 2) % points.length]
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
    if (Math.abs(cross) < 1e-12) return false
    const current = Math.sign(cross)
    if (sign === 0) sign = current
    else if (sign !== current) return false
  }
  return true
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)

// Whether four ordered corners (normalised) can be used for a perspective correction: convex and not
// vanishingly small. `minArea` is a fraction of the whole frame.
export function isUsableQuad(corners, minArea = 0.02) {
  if (!Array.isArray(corners) || corners.length !== 4) return false
  if (corners.some((point) => !Number.isFinite(point?.x) || !Number.isFinite(point?.y))) return false
  return isConvex(corners) && polygonArea(corners) >= minArea
}

// Size (in pixels) of the corrected rectangle for corners given in PIXELS: the longer of each pair of
// opposite sides, so no detail is lost. Optionally limited to `maxLongSide` (aspect ratio kept).
export function correctedSize(cornersPx, maxLongSide = Infinity) {
  const [tl, tr, br, bl] = cornersPx
  let width = Math.max(distance(tl, tr), distance(bl, br))
  let height = Math.max(distance(tl, bl), distance(tr, br))
  const longSide = Math.max(width, height)
  if (longSide > maxLongSide) {
    const factor = maxLongSide / longSide
    width *= factor
    height *= factor
  }
  return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) }
}

// Solves the linear system A·x = b (n×n) by Gaussian elimination with partial pivoting.
function solveLinear(matrix, vector) {
  const n = vector.length
  const a = matrix.map((row, index) => [...row, vector[index]])
  for (let column = 0; column < n; column += 1) {
    let pivot = column
    for (let row = column + 1; row < n; row += 1) if (Math.abs(a[row][column]) > Math.abs(a[pivot][column])) pivot = row
    if (Math.abs(a[pivot][column]) < 1e-12) return null
    ;[a[column], a[pivot]] = [a[pivot], a[column]]
    for (let row = column + 1; row < n; row += 1) {
      const factor = a[row][column] / a[column][column]
      for (let k = column; k <= n; k += 1) a[row][k] -= factor * a[column][k]
    }
  }
  const solution = new Array(n).fill(0)
  for (let row = n - 1; row >= 0; row -= 1) {
    let sum = a[row][n]
    for (let k = row + 1; k < n; k += 1) sum -= a[row][k] * solution[k]
    solution[row] = sum / a[row][row]
  }
  return solution
}

// The 3×3 homography H (row-major, 9 numbers, h33 = 1) that maps each `from[i]` to `to[i]`, or null when
// the points are degenerate (three on a line).
export function computeHomography(from, to) {
  const matrix = []
  const vector = []
  for (let index = 0; index < 4; index += 1) {
    const { x, y } = from[index]
    const { x: u, y: v } = to[index]
    matrix.push([x, y, 1, 0, 0, 0, -u * x, -u * y])
    vector.push(u)
    matrix.push([0, 0, 0, x, y, 1, -v * x, -v * y])
    vector.push(v)
  }
  const solution = solveLinear(matrix, vector)
  return solution ? [...solution, 1] : null
}

export function applyHomography(h, x, y) {
  const w = h[6] * x + h[7] * y + h[8]
  return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w }
}

// Moves one corner by (dx, dy) in normalised units, keeping it inside the frame.
export function moveCorner(corners, index, dx, dy) {
  return corners.map((point, i) => (i === index ? clampPoint({ x: point.x + dx, y: point.y + dy }) : { ...point }))
}

export const toPixels = (corners, width, height) => corners.map((point) => ({ x: point.x * width, y: point.y * height }))
export const toNormalised = (cornersPx, width, height) => cornersPx.map((point) => ({ x: point.x / width, y: point.y / height }))
