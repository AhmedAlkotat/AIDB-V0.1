import { FONT_SIZES } from '../../../domain/document/format.js'
import { ELEMENT_TYPE_LIST } from '../../../domain/document/schema.js'
import { useTranslation } from '../../../hooks/useTranslation.js'
import { HEADING_LEVEL_LIST } from '../../../editor/commands.js'
import { Icon } from '../../common/Icon.jsx'

// The ONE toolbar of the document editor (M1). Every control runs a real editor command; there are no decorative buttons:
//   history       undo / redo of the page (the review session's history, shared with the JSON tab and Ctrl+Z)
//   clipboard     cut / copy / paste (paste goes through the same sanitising pipeline as Ctrl+V)
//   style         paragraph / heading level, font size
//   format        bold, italic, underline
//   alignment     start / centre / end / justify (physical names follow the reading direction)
//   insert        a paragraph, a table, a key-value field (after the block under the caret, or at the end of the page)
// A second line (fixed height, so nothing moves when it fills) holds the tools of the block under the caret: move, delete, convert,
// show it on the original page, and the row / column tools while the caret is in a table.
// The toolbar is sticky: it stays at the top while the page scrolls. It wraps instead of overflowing, so it stays usable in a narrow pane.
//
// Props: { info (the editor's selection snapshot, see DocumentEditor), disabled, history, query, onQueryChange, actions }
export function DocumentToolbar({ info, disabled, history, query, onQueryChange, actions }) {
  const { t, formatNumber, direction } = useTranslation()
  const off = disabled || !info
  const isRtl = direction === 'rtl'
  // Mouse: the editor keeps its focus and selection. Keyboard: the focus stays on the toolbar (Tab moves along it).
  const keepFocus = (event) => event.preventDefault()
  const press = (action) => (event) => action(event.detail > 0)

  const alignItems = [
    { value: 'start', icon: isRtl ? 'alignRight' : 'alignLeft', label: t(isRtl ? 'review.doc.align.right' : 'review.doc.align.left') },
    { value: 'center', icon: 'alignCenter', label: t('review.doc.align.center') },
    { value: 'end', icon: isRtl ? 'alignLeft' : 'alignRight', label: t(isRtl ? 'review.doc.align.left' : 'review.doc.align.right') },
    { value: 'justify', icon: 'alignJustify', label: t('review.doc.align.justify') },
  ]

  const iconButton = (command, icon, label, { pressed, enabled = !off, onClick, flip = false } = {}) => (
    <button
      key={command}
      type="button"
      className={`doc-tool${pressed ? ' is-on' : ''}`}
      data-command={command}
      aria-label={label}
      title={label}
      aria-pressed={pressed === undefined ? undefined : pressed}
      disabled={!enabled}
      onMouseDown={keepFocus}
      onClick={press(onClick)}
    >
      <Icon name={icon} size={18} className={flip ? 'icon--flip-rtl' : ''} />
    </button>
  )

  const textButton = (command, icon, label, { enabled = !off, onClick, danger = false } = {}) => (
    <button
      key={command}
      type="button"
      className={`doc-tool doc-tool--text${danger ? ' doc-tool--danger' : ''}`}
      data-command={command}
      title={label}
      disabled={!enabled}
      onMouseDown={keepFocus}
      onClick={press(onClick)}
    >
      {icon && <Icon name={icon} size={16} />}
      {label}
    </button>
  )

  const kindValue = info?.blockKind ?? info?.top?.type ?? ''
  const topType = info?.top?.type ?? null
  const topLabel = topType ? t(`review.element.types.${topType}`) : null

  return (
    <div className="doc-toolbar">
      <div className="doc-toolbar__row" role="toolbar" aria-label={t('review.doc.toolbar')} data-toolbar="main">
        <div className="doc-toolbar__group" role="group" aria-label={t('review.doc.group.history')}>
          <button type="button" className="doc-tool" data-command="undo" disabled={disabled || !history.canUndo} aria-label={t('review.toolbar.undo')} title={t('review.toolbar.undoHint')} onMouseDown={keepFocus} onClick={history.onUndo}>
            <Icon name="undo" size={18} className="icon--flip-rtl" />
            {history.undoDepth > 0 && <span className="doc-tool__count">{formatNumber(history.undoDepth)}</span>}
          </button>
          <button type="button" className="doc-tool" data-command="redo" disabled={disabled || !history.canRedo} aria-label={t('review.toolbar.redo')} title={t('review.toolbar.redoHint')} onMouseDown={keepFocus} onClick={history.onRedo}>
            <Icon name="redo" size={18} className="icon--flip-rtl" />
            {history.redoDepth > 0 && <span className="doc-tool__count">{formatNumber(history.redoDepth)}</span>}
          </button>
        </div>

        <div className="doc-toolbar__group" role="group" aria-label={t('review.doc.group.clipboard')}>
          {iconButton('cut', 'cut', t('review.doc.cut'), { onClick: () => actions.clipboard('cut'), enabled: !off && !info.empty })}
          {iconButton('copy', 'copy', t('review.doc.copy'), { onClick: () => actions.clipboard('copy'), enabled: Boolean(info) && !info.empty })}
          {iconButton('paste', 'clipboard', t('review.doc.paste'), { onClick: () => actions.clipboard('paste') })}
        </div>

        <div className="doc-toolbar__group" role="group" aria-label={t('review.doc.group.style')}>
          <label className="doc-select">
            <span className="visually-hidden">{t('review.doc.blockKind')}</span>
            <select data-command="blockKind" value={kindValue} disabled={off || !info.blockKind} onChange={(event) => actions.setBlockKind(event.target.value)}>
              {!info?.blockKind && kindValue !== '' && <option value={kindValue}>{t(`review.element.types.${kindValue}`)}</option>}
              {!info?.blockKind && kindValue === '' && <option value="" />}
              <option value="paragraph">{t('review.element.types.paragraph')}</option>
              {HEADING_LEVEL_LIST.map((level) => (
                <option key={level} value={`heading${level}`}>
                  {t('review.doc.heading', { level: formatNumber(level) })}
                </option>
              ))}
            </select>
          </label>
          <label className="doc-select doc-select--size">
            <span className="visually-hidden">{t('review.doc.fontSize')}</span>
            <select data-command="fontSize" value={info?.size ?? ''} disabled={off || !info.canSize} onChange={(event) => actions.setFontSize(event.target.value === '' ? null : Number(event.target.value))}>
              <option value="">{t('review.doc.sizeAuto')}</option>
              {info?.size && !FONT_SIZES.includes(info.size) && <option value={info.size}>{formatNumber(info.size)}</option>}
              {FONT_SIZES.map((size) => (
                <option key={size} value={size}>
                  {formatNumber(size)}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="doc-toolbar__group" role="group" aria-label={t('review.doc.group.format')}>
          {iconButton('bold', 'bold', t('review.doc.bold'), { pressed: Boolean(info?.bold), enabled: !off && info.canFormat, onClick: () => actions.toggleMark('bold') })}
          {iconButton('italic', 'italic', t('review.doc.italic'), { pressed: Boolean(info?.italic), enabled: !off && info.canFormat, onClick: () => actions.toggleMark('italic') })}
          {iconButton('underline', 'underline', t('review.doc.underline'), { pressed: Boolean(info?.underline), enabled: !off && info.canFormat, onClick: () => actions.toggleMark('underline') })}
        </div>

        <div className="doc-toolbar__group" role="group" aria-label={t('review.doc.group.align')}>
          {alignItems.map((item) => iconButton(`align-${item.value}`, item.icon, item.label, { pressed: info?.align === item.value, enabled: !off && info.canFormat, onClick: () => actions.setAlign(item.value) }))}
        </div>

        <div className="doc-toolbar__group" role="group" aria-label={t('review.doc.group.insert')}>
          {textButton('insert-paragraph', 'paragraph', t('review.doc.insert.paragraph'), { onClick: (refocus) => actions.insert('paragraph', refocus) })}
          {textButton('insert-table', 'table', t('review.doc.insert.table'), { onClick: (refocus) => actions.insert('table', refocus) })}
          {textButton('insert-field', 'field', t('review.doc.insert.field'), { onClick: (refocus) => actions.insert('field', refocus) })}
        </div>

        <label className="doc-toolbar__search">
          <Icon name="search" size={16} />
          <span className="visually-hidden">{t('review.search.label')}</span>
          <input type="search" value={query} placeholder={t('review.search.placeholder')} dir="auto" onChange={(event) => onQueryChange(event.target.value)} />
        </label>
      </div>

      <div className="doc-toolbar__context" role="group" aria-label={t('review.doc.context.label')} data-toolbar="context">
        <span className="doc-toolbar__selected" aria-live="polite">
          {info?.top ? t('review.doc.context.selected', { type: topLabel, position: formatNumber(info.top.index + 1), count: formatNumber(info.count) }) : t('review.doc.context.none')}
        </span>
        {!disabled && info?.top && (
          <>
            <label className="doc-select doc-select--convert">
              <span className="visually-hidden">{t('review.doc.context.convert')}</span>
              <select data-command="convert" value={topType} onChange={(event) => actions.convert(event.target.value)}>
                {ELEMENT_TYPE_LIST.map((type) => (
                  <option key={type} value={type}>
                    {t(`review.element.types.${type}`)}
                  </option>
                ))}
              </select>
            </label>
            {iconButton('move-up', 'arrowUp', t('review.doc.context.moveUp'), { enabled: info.canMoveUp, onClick: (refocus) => actions.moveBlock(-1, refocus) })}
            {iconButton('move-down', 'arrowDown', t('review.doc.context.moveDown'), { enabled: info.canMoveDown, onClick: (refocus) => actions.moveBlock(1, refocus) })}
            {info.hasLocation && iconButton('locate', 'mapPin', t('review.doc.context.locate'), { enabled: true, onClick: () => actions.locate() })}
            {iconButton('delete-block', 'trash', t('review.doc.context.delete'), { enabled: true, onClick: () => actions.deleteBlock() })}
          </>
        )}
        {!disabled && info?.inTable && (
          <span className="doc-toolbar__table" role="group" aria-label={t('review.doc.table.label')}>
            {textButton('row-before', 'plus', t('review.doc.table.rowBefore'), { onClick: (refocus) => actions.table('rowBefore', refocus) })}
            {textButton('row-after', 'plus', t('review.doc.table.rowAfter'), { onClick: (refocus) => actions.table('rowAfter', refocus) })}
            {textButton('row-delete', 'trash', t('review.doc.table.rowDelete'), { enabled: info.canDeleteRow, danger: true, onClick: (refocus) => actions.table('removeRow', refocus) })}
            {textButton('column-before', 'plus', t('review.doc.table.columnBefore'), { onClick: (refocus) => actions.table('columnBefore', refocus) })}
            {textButton('column-after', 'plus', t('review.doc.table.columnAfter'), { onClick: (refocus) => actions.table('columnAfter', refocus) })}
            {textButton('column-delete', 'trash', t('review.doc.table.columnDelete'), { enabled: info.canDeleteColumn, danger: true, onClick: (refocus) => actions.table('removeColumn', refocus) })}
          </span>
        )}
      </div>
    </div>
  )
}
