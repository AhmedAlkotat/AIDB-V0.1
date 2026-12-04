// How the unified editor PRESENTS the canonical elements (Batch 2, modification 4). Nothing here changes the data: the canonical
// document stays heading / paragraph / table / field / unclassified (schema.js), and what is shown is derived from it.
//
// LISTS. The canonical model has no list type, and none is invented. A paragraph whose text starts with a list marker ("- ", "• ",
// "1. ", "١) ", "أ- " ...) is PRESENTED as a list item (indented, with its marker kept in the text, editable like any text). When
// the AI contract gains a real list block (docs/unified-editor.md §4) the canonical model changes first; until then this is display only.

// bullet: - * • – — ·      ordered: 1. 1) (1)   ١.  ١)   a.  a)   أ-   أ.   أ)
const BULLET = /^\s*([-*•–—·])\s+\S/u
const ORDERED = /^\s*(\(?(?:\d{1,3}|[٠-٩]{1,3}|[A-Za-z]|[ء-ي])[.)-])\s+\S/u

// null when the text is not a list item; otherwise { kind: 'bullet' | 'ordered', marker }.
export function listItemOf(text) {
  if (typeof text !== 'string') return null
  const bullet = BULLET.exec(text)
  if (bullet) return { kind: 'bullet', marker: bullet[1] }
  const ordered = ORDERED.exec(text)
  if (ordered) return { kind: 'ordered', marker: ordered[1] }
  return null
}

// The list item of a paragraph element, or null (only paragraphs are presented as list items).
export const listItemOfElement = (element) => (element?.type === 'paragraph' ? listItemOf(element.content?.text) : null)
