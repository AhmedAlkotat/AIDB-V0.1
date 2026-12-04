// The result tabs of the review (decision 4, changed by Batch 2 modification 4): the UNIFIED EDITOR and the JSON.
//
// Before Batch 2 the result was split into Texts, Tables and Fields tabs. A page is one document, so the unified editor shows ALL of it
// as one flow of blocks in reading order (headings, paragraphs, list items, tables, key-value fields and anything the model could not
// classify) and edits it in place. The JSON stays a separate, read-only tab.
//
// Both tabs work on the SAME page content (the canonical document); nothing is copied, so the JSON can never differ from what the editor
// shows, and switching tabs, pages or reloading never loses an edit (every edit is already in the session when the tab changes).
//   unified  every element of the page
//   json     the read-only JSON of the current page
export const RESULT_TABS = Object.freeze([
  { id: 'unified', types: null },
  { id: 'json', types: null },
])

export const DEFAULT_RESULT_TAB = 'unified'
