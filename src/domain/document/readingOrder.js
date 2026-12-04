// Reading order of an extraction result (Batch 2, modification 4: the unified editor shows one page as ONE flow of blocks).
//
// The canonical document keeps the blocks of a page in reading order: `elements[i].order === i` (elements.js, normalizeOrder). An
// extraction result (the AI, later) arrives BEFORE that normalisation, and this module decides the order it is normalised to. The rule is
// deterministic and invents nothing:
//
//   1. DECLARED   every element carries an integer `order` and they are all different -> the elements are sorted by it (stable). This is
//                 the PROPOSED AI reading-order contract (docs/unified-editor.md §4): the model says where each block belongs.
//   2. RECEIVED   anything else (no `order`, repeated or partial values) -> the order the elements were RECEIVED in is the reading order.
//
// Coordinates are NOT used to guess an order: a page with two columns, a stamp or a table beside a text would be mis-ordered by geometry,
// and a wrong order is worse than the order the model returned. (Recorded as an open question in docs/api/questions.md.)
// Nothing is added, dropped or edited: the result is the same elements, in an order.

export const READING_ORDER_BASIS = Object.freeze({ declared: 'declared', received: 'received' })

const isDeclared = (elements) => {
  if (elements.length === 0) return false
  const orders = elements.map((element) => element?.order)
  return orders.every((order) => Number.isInteger(order)) && new Set(orders).size === orders.length
}

// Returns { elements, basis }. `elements` is a new array (the input is not changed); the elements themselves are the same objects.
export function resolveReadingOrder(elements) {
  if (!Array.isArray(elements) || !isDeclared(elements)) return { elements: Array.isArray(elements) ? [...elements] : elements, basis: READING_ORDER_BASIS.received }
  const sorted = elements.map((element, index) => ({ element, index })).sort((a, b) => a.element.order - b.element.order || a.index - b.index).map(({ element }) => element)
  return { elements: sorted, basis: READING_ORDER_BASIS.declared }
}
