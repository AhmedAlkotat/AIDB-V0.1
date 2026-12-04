import 'prosemirror-view/style/prosemirror.css'
import 'prosemirror-gapcursor/style/gapcursor.css'
import 'prosemirror-tables/style/tables.css'
import { EditorState, Selection } from 'prosemirror-state'
import { selectedRect } from 'prosemirror-tables'
import { EditorView } from 'prosemirror-view'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { planConversion } from '../../../domain/document/conversion.js'
import { searchPageElements } from '../../../domain/document/search.js'
import { generateId } from '../../../domain/document/ids.js'
import {
  columnAfter, columnBefore, columnsHoldText, deleteTopBlock, describeSelection, insertField, insertParagraph, insertTable, moveTopBlock, removeColumn,
  removeRow, rowAfter, rowBefore, rowsHoldText, setAlign, setBlockKind, setFontSize, toggleMarkOf,
} from '../../../editor/commands.js'
import { elementsToDoc, reconcileElements } from '../../../editor/convert.js'
import { createPlugins, searchKey } from '../../../editor/plugins.js'
import { schema } from '../../../editor/schema.js'
import { useTranslation } from '../../../hooks/useTranslation.js'
import { ACTION } from '../../../state/documentSession/documentReducer.js'
import { Alert } from '../../common/Alert.jsx'
import { ConfirmDialog } from '../ConfirmDialog.jsx'
import { summarizeElement } from '../elementSummary.js'
import { getErrorMessageKey } from '../errorMessages.js'
import { DocumentToolbar } from './DocumentToolbar.jsx'

const COMMIT_DELAY_MS = 400
// Refusals that mean "not now" (the lock, the approval, the session): what was typed STAYS in the editor, unsaved and visible, and is
// committed as soon as editing is possible again. Any other refusal means the editor produced something the model rejects: the editor then
// goes back to the model's content (the model is the source of truth) and says so.
const NOT_NOW = new Set(['LOCK_NOT_HELD', 'ACCESS_SUSPENDED', 'APPROVAL_PENDING', 'DOCUMENT_APPROVED', 'PAGE_PROCESSING'])

// A table with real content, or unclassified data with preserved raw data, is "complex": deleting it asks for confirmation (it can still be undone).
function isComplex(element) {
  if (!element) return false
  if (element.type === 'table') return element.content.rows.some((row) => row.cells.some((cell) => cell.text.trim() !== ''))
  return element.type === 'unclassified' && element.content.raw !== null
}

function sameInfo(a, b) {
  if (a === b) return true
  if (!a || !b) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((key) => (key === 'top' ? a.top?.id === b.top?.id && a.top?.index === b.top?.index && a.top?.type === b.top?.type : a[key] === b[key]))
}

// The whole page as ONE continuous document: headings, paragraphs, key-value fields and tables in reading order on a single white surface,
// edited in place (M1). It is a rich-text editor (ProseMirror, bundled with the application: no CDN, no Internet) whose document is the
// canonical page and nothing else: see src/editor/schema.js (the vocabulary), convert.js (canonical <-> editor) and
// the reducer's `pageContentEdited` (what an edit may and may not change).
//
// How it stays correct:
//   - what is typed is committed to the session after a short pause, on blur, before any action that depends on the content (the session
//     asks through `setPending`) and when the editor goes away: ONE undoable edit per burst, never one per character;
//   - the commit starts from the canonical elements it replaces: ids, order, source, coordinates, metadata and unclassified raw data are kept;
//   - undo / redo, an accepted re-extraction or any other change made elsewhere rebuilds the editor from the canonical content;
//   - nothing can be typed without the document's edit lock (the editor is read-only); if the lock is lost while text is waiting to
//     be committed the text stays on screen and counts as unsaved (never silently dropped).
//
// Props: { pageNumber, elements, query, onQueryChange, disabled, dispatch(action), setPending(key, flag, commitNow), onActivate(element | null),
//          onEditAttempt() (optional: called when the user reaches for the read-only page; M2 takes the edit lock again then),
//          history: { canUndo, canRedo, undoDepth, redoDepth, onUndo, onRedo } }
export function DocumentEditor({ pageNumber, elements, query, onQueryChange, disabled, dispatch, setPending, onActivate, history, onEditAttempt }) {
  const { t, direction, language } = useTranslation()
  const mountRef = useRef(null)
  const viewRef = useRef(null)
  const timerRef = useRef(null)
  const pendingRef = useRef(false)
  const lastEmitted = useRef(elements)
  const activeId = useRef(null)
  const [info, setInfo] = useState(null)
  const [failure, setFailure] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const pendingKey = `editor:${pageNumber}`
  const search = useMemo(() => searchPageElements(elements, query), [elements, query])

  // The newest props, for the handlers the editor view keeps (updated after every render).
  const latest = useRef({})
  useLayoutEffect(() => {
    latest.current = { pageNumber, elements, disabled, dispatch, setPending, onActivate, history, pendingKey }
  })

  const snapshot = useCallback((state) => {
    const base = describeSelection(state)
    const current = latest.current
    const element = base.top ? current.elements?.find((candidate) => candidate.id === base.top.id) : null
    // The last row / column of a table cannot be deleted (the canonical table keeps at least one of each).
    const rect = base.inTable ? selectedRect(state) : null
    return {
      ...base,
      empty: state.selection.empty,
      canMoveUp: Boolean(base.top) && base.top.index > 0,
      canMoveDown: Boolean(base.top) && base.top.index < base.count - 1,
      hasLocation: Boolean(element?.location),
      canDeleteRow: Boolean(rect) && rect.map.height - (rect.bottom - rect.top) >= 1,
      canDeleteColumn: Boolean(rect) && rect.map.width - (rect.right - rect.left) >= 1,
    }
  }, [])

  // ---- committing what is typed to the canonical document -------------------------------------------------------------------------
  // Rebuilds the editor from the canonical content (after a refusal, or when the content changed elsewhere).
  const showCanonical = useCallback((canonical) => {
    const view = viewRef.current
    if (!view) return
    const before = view.state.selection.head
    const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, elementsToDoc(canonical).content).setMeta('canonical', true)
    tr.setSelection(Selection.near(tr.doc.resolve(Math.min(before, tr.doc.content.size)), -1))
    view.dispatch(tr)
    lastEmitted.current = canonical
  }, [])

  // `commitNow` is stable (the view and the session keep it); the real work is the newest `commit` below.
  const commitRef = useRef(null)
  const commitNow = useCallback(() => commitRef.current(), [])

  const setPendingFlag = useCallback(
    (value) => {
      const current = latest.current
      if (pendingRef.current === value) return
      pendingRef.current = value
      current.setPending(current.pendingKey, value, value ? commitNow : undefined)
    },
    [commitNow],
  )

  const commit = () => {
    clearTimeout(timerRef.current)
    const view = viewRef.current
    const current = latest.current
    if (!view || !pendingRef.current) return { ok: true, elements: current.elements }
    const next = reconcileElements(current.elements, view.state.doc, { generateId })
    if (next === current.elements) {
      setPendingFlag(false)
      return { ok: true, elements: current.elements }
    }
    const result = current.dispatch({ type: ACTION.pageContentEdited, pageNumber: current.pageNumber, elements: next })
    if (result.ok) {
      lastEmitted.current = next
      setPendingFlag(false)
      setFailure(null)
      return { ok: true, elements: next }
    }
    setFailure(result)
    if (!NOT_NOW.has(result.code)) {
      setPendingFlag(false)
      showCanonical(current.elements)
    }
    return { ok: false, elements: current.elements }
  }
  useLayoutEffect(() => {
    commitRef.current = commit
  })

  const schedule = useCallback(() => {
    setPendingFlag(true)
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(commitNow, COMMIT_DELAY_MS)
  }, [setPendingFlag, commitNow])

  // ---- the editor view -----------------------------------------------------------------------------------------------------------------------
  useEffect(() => {
    const plugins = createPlugins({
      generateId,
      undo: () => {
        commitNow()
        latest.current.dispatch({ type: ACTION.undone, pageNumber: latest.current.pageNumber })
      },
      redo: () => {
        commitNow()
        latest.current.dispatch({ type: ACTION.redone, pageNumber: latest.current.pageNumber })
      },
    })
    const view = new EditorView(mountRef.current, {
      state: EditorState.create({ schema, doc: elementsToDoc(latest.current.elements), plugins }),
      editable: () => !latest.current.disabled,
      attributes: { class: 'doc-prose', role: 'textbox', 'aria-multiline': 'true', spellcheck: 'false' },
      dispatchTransaction(transaction) {
        const state = this.state.apply(transaction)
        this.updateState(state)
        if (transaction.docChanged && !transaction.getMeta('canonical')) schedule()
        const next = snapshot(state)
        setInfo((previous) => (sameInfo(previous, next) ? previous : next))
        if (transaction.selectionSet || transaction.docChanged) {
          const id = next.top?.id ?? null
          if (id !== activeId.current) {
            activeId.current = id
            latest.current.onActivate?.(latest.current.elements.find((element) => element.id === id) ?? null)
          }
        }
      },
      handleDOMEvents: {
        blur: () => {
          commitNow()
          return false
        },
      },
    })
    viewRef.current = view
    setInfo(snapshot(view.state))
    return () => {
      commitNow()
      clearTimeout(timerRef.current)
      view.destroy()
      viewRef.current = null
    }
  }, [snapshot, commitNow, schedule])

  // Read-only follows the lock, the approval and the processing state; typing that was waiting when editing became impossible is
  // committed as soon as it is possible again.
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.setProps({ editable: () => !latest.current.disabled })
    if (!disabled && pendingRef.current) schedule()
  }, [disabled, schedule])

  // Changes made elsewhere (undo, redo, an accepted re-extraction) are shown in the editor — unless the user is typing (their text goes first).
  useEffect(() => {
    const view = viewRef.current
    if (!view || pendingRef.current || elements === lastEmitted.current) return
    lastEmitted.current = elements
    if (reconcileElements(elements, view.state.doc, { generateId }) !== elements) showCanonical(elements)
  }, [elements, showCanonical])

  useEffect(() => {
    const view = viewRef.current
    if (view) view.dispatch(view.state.tr.setMeta(searchKey, query ?? ''))
  }, [query])

  // ---- toolbar actions ------------------------------------------------------------------------------------------------------------------
  const run = useCallback((command, refocus) => {
    const view = viewRef.current
    if (!view || latest.current.disabled) return false
    const done = command(view.state, view.dispatch, view)
    if (refocus) view.focus()
    // A toolbar action is one deliberate step: it is committed at once, so it is ONE undo step of its own (typing is committed after a
    // short pause instead, so a burst of typing is one step too).
    if (done) commitNow()
    return done
  }, [commitNow])

  const askBeforeDeleting = useCallback(
    (holdsText, perform, title, text, confirmLabel) => {
      const view = viewRef.current
      if (!holdsText(view.state)) return perform()
      return setConfirm({ title, text, confirmLabel, onConfirm: perform })
    },
    [],
  )

  const topElement = useCallback(() => {
    const view = viewRef.current
    const id = view ? describeSelection(view.state).top?.id : null
    return latest.current.elements.find((element) => element.id === id) ?? null
  }, [])

  const actions = {
    toggleMark: (type, refocus) => run(toggleMarkOf(type), refocus),
    setAlign: (align) => run(setAlign(align), true),
    setFontSize: (size) => run(setFontSize(size), true),
    setBlockKind(value) {
      run(value === 'paragraph' ? setBlockKind('paragraph') : setBlockKind('heading', Number(value.replace('heading', ''))), true)
    },
    insert(kind, refocus) {
      const command = kind === 'table' ? insertTable(3, 3) : kind === 'field' ? insertField() : insertParagraph()
      run(command, refocus)
    },
    moveBlock: (direction_, refocus) => run(moveTopBlock(direction_), refocus),
    deleteBlock() {
      const view = viewRef.current
      if (!view) return
      const proceed = () => run(deleteTopBlock(), true)
      // The element as the model holds it (a table with text, unclassified data with raw data: ask first; the deletion can be undone).
      const element = topElement()
      if (!isComplex(element)) return proceed()
      return setConfirm({ title: t('review.delete.title'), text: t('review.delete.text'), confirmLabel: t('review.delete.confirm'), onConfirm: proceed })
    },
    table(operation, refocus) {
      switch (operation) {
        case 'rowBefore':
          return run(rowBefore, refocus)
        case 'rowAfter':
          return run(rowAfter, refocus)
        case 'columnBefore':
          return run(columnBefore, refocus)
        case 'columnAfter':
          return run(columnAfter, refocus)
        case 'removeRow':
          return askBeforeDeleting(rowsHoldText, () => run(removeRow, true), t('review.doc.table.removeRowTitle'), t('review.table.removeRowText'), t('review.table.removeRowConfirm'))
        default:
          return askBeforeDeleting(columnsHoldText, () => run(removeColumn, true), t('review.doc.table.removeColumnTitle'), t('review.table.removeColumnText'), t('review.table.removeColumnConfirm'))
      }
    },
    locate() {
      const element = topElement()
      if (element) latest.current.onActivate?.(element, { reveal: true })
    },
    // Changing what a block IS (a paragraph into a field, a table, ...) is the model's own conversion, with its own confirmation when something
    // would be lost. The editor commits first, converts through the session and then shows the converted content.
    convert(targetType) {
      const committed = commitNow()
      const element = topElement()
      const source = element && committed.elements.find((candidate) => candidate.id === element.id)
      if (!source || source.type === targetType) return
      let plan
      try {
        plan = planConversion(source, targetType)
      } catch {
        setFailure({ code: 'INVALID_CONVERSION' })
        return
      }
      const apply = (confirmed) => {
        const result = latest.current.dispatch({ type: ACTION.elementTypeChanged, pageNumber: latest.current.pageNumber, elementId: source.id, targetType, confirmed })
        setFailure(result.ok ? null : result)
      }
      if (plan.lossless) return apply(false)
      const preview = summarizeElement(plan.preview)
      return setConfirm({
        title: t('review.convert.title'),
        confirmLabel: t('review.convert.confirm'),
        tone: 'danger',
        text: (
          <>
            <p>{t('review.convert.intro', { from: t(`review.element.types.${plan.from}`), to: t(`review.element.types.${plan.to}`) })}</p>
            <ul className="confirm-list">
              {plan.lostData.map((lost) => (
                <li key={lost.code}>{t(`review.convert.lost.${lost.code}`)}</li>
              ))}
            </ul>
            <p className="confirm-preview">
              <strong>{t('review.convert.preview')}</strong>
              <span dir="auto">{preview.text || t('review.convert.emptyPreview')}</span>
            </p>
            <p className="confirm-note">{t('review.convert.undoNote')}</p>
          </>
        ),
        onConfirm: () => apply(true),
      })
    },
    // Cut / copy use the browser's own command (the editor serialises the selection); paste reads the clipboard and sends it through the
    // very pipeline Ctrl+V uses (so it is sanitised the same way). A browser that refuses clipboard access gets a message, never a silent no-op.
    async clipboard(kind) {
      const view = viewRef.current
      if (!view) return
      view.focus()
      if (kind !== 'paste') {
        if (kind === 'cut' && latest.current.disabled) return
        if (!document.execCommand(kind)) setFailure({ code: 'CLIPBOARD_DENIED' })
        return
      }
      if (latest.current.disabled) return
      try {
        let html = ''
        let text = ''
        if (navigator.clipboard?.read) {
          for (const item of await navigator.clipboard.read()) {
            if (item.types.includes('text/html')) html = await (await item.getType('text/html')).text()
            if (item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text()
          }
        } else {
          text = await navigator.clipboard.readText()
        }
        view.focus()
        if (html) view.pasteHTML(html)
        else if (text) view.pasteText(text)
      } catch {
        setFailure({ code: 'CLIPBOARD_DENIED' })
      }
    },
  }

  const onEmptyClick = () => {
    if (!disabled) run(insertParagraph(), true)
  }

  const isEmpty = (info?.count ?? elements.length) === 0

  return (
    <div className="doc-editor" lang={language} dir={direction}>
      <DocumentToolbar info={info} disabled={disabled} history={history} query={query} onQueryChange={onQueryChange} actions={actions} />
      {failure && (
        <Alert tone="error" title={t('review.errors.title')} onDismiss={() => setFailure(null)} dismissLabel={t('review.errors.dismiss')}>
          {t(failure.code === 'CLIPBOARD_DENIED' ? 'review.doc.clipboardDenied' : getErrorMessageKey(failure.code))}
        </Alert>
      )}
      {disabled && <p className="editor-notice">{t('review.editor.readOnly')}</p>}
      {query?.trim() && (
        <p className="search-summary" role="status">
          {search.total > 0 ? t('review.search.results', { count: search.total.toLocaleString(language === 'ar' ? 'ar' : 'en') }) : t('review.search.none')}
        </p>
      )}
      <div
        className="doc-page"
        // Texts the stylesheet shows inside empty fields (custom properties, set through the CSSOM: no inline <style>, the strict CSP stays satisfied).
        style={{
          '--doc-placeholder-key': JSON.stringify(t('review.doc.placeholder.key')),
          '--doc-placeholder-value': JSON.stringify(t('review.doc.placeholder.value')),
          '--doc-raw-note': JSON.stringify(t('review.doc.rawNote')),
        }}
        data-empty={isEmpty ? 'true' : undefined}
        data-readonly={disabled ? 'true' : undefined}
        aria-label={t('review.doc.page')}
        onMouseDown={disabled ? onEditAttempt : undefined}
        onKeyDown={disabled ? onEditAttempt : undefined}
      >
        <div className="doc-page__mount" ref={mountRef} />
        {isEmpty &&
          (disabled ? (
            <p className="doc-page__empty">{t('review.editor.empty')}</p>
          ) : (
            <button type="button" className="doc-page__empty doc-page__empty--action" onClick={onEmptyClick}>
              {t('review.doc.emptyStart')}
            </button>
          ))}
      </div>

      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.title}
        confirmLabel={confirm?.confirmLabel}
        cancelLabel={t('review.confirm.cancel')}
        tone={confirm?.tone ?? 'danger'}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const { onConfirm } = confirm
          setConfirm(null)
          onConfirm()
        }}
      >
        {typeof confirm?.text === 'string' ? <p>{confirm.text}</p> : confirm?.text}
      </ConfirmDialog>
    </div>
  )
}
