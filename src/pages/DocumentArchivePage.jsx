import { useState } from 'react'
import { Alert } from '../components/common/Alert.jsx'
import { Icon } from '../components/common/Icon.jsx'
import { ArchiveFilters } from '../components/documents/ArchiveFilters.jsx'
import { ExportDialog } from '../components/documents/ExportDialog.jsx'
import { DocumentListItem } from '../components/review/DocumentListItem.jsx'
import { archiveTypeOptions } from '../domain/document/archiveFilter.js'
import { useArchiveQuery } from '../hooks/useArchiveQuery.js'
import { useDocumentDeletion } from '../hooks/useDocumentDeletion.jsx'
import { useDocumentRetry } from '../hooks/useDocumentRetry.jsx'
import { useTranslation } from '../hooks/useTranslation.js'
import { documentService } from '../services/documentService.js'

// Archive (decisions 7, 9, 12, 15, 39, 42, 43, 46): every document in every lifecycle state EXCEPT Pending
// (decision 12, which supersedes the earlier "approved only" rule), with search and filters by name, document
// type, status and date. An employee sees their own documents, the Admin all of them; a document in the
// recycle bin is not listed (decision 43). What each row offers depends on the state and the role
// (domain/document/permissions.js): open (read-only once approved), retry or manual entry for a failed
// one, export of the approved results, and "move to the recycle bin" for the Admin only.
//
// The archive is a SERVER query (Batch E, Wave 2): the filters, the sort and the page the user chose are sent to the document
// service, which answers one page (the Backend in 'http' mode, the labelled simulation in development). The screen does not
// filter anything itself, so what it shows is what the server decided the caller may see. `service` can be replaced (tests).
export default function DocumentArchivePage({ service = documentService }) {
  const { t, formatNumber } = useTranslation()
  const archive = useArchiveQuery({ service })
  const deletion = useDocumentDeletion()
  const retry = useDocumentRetry()
  const [exporting, setExporting] = useState(null)

  const list = archive.resource
  const items = list.data?.items ?? []
  const total = list.data?.total ?? 0

  let body
  if (list.status === 'loading') {
    body = (
      <p className="auth-loading" role="status">
        <span className="spinner" aria-hidden="true" />
        {t('common.loading')}
      </p>
    )
  } else if (list.status === 'error') {
    body = (
      <Alert tone="error" title={t('common.loadFailed')}>
        <p>
          <button type="button" className="button button--secondary button--sm" onClick={() => list.reload()}>
            <Icon name="refresh" size={16} />
            {t('common.retry')}
          </button>
        </p>
      </Alert>
    )
  } else if (total === 0 && !archive.hasFilters) {
    body = (
      <section className="card queue-empty">
        <p>{t('archive.empty')}</p>
      </section>
    )
  } else if (items.length === 0 && total === 0) {
    body = (
      <section className="card queue-empty">
        <p>{t('archive.noResults')}</p>
        <button type="button" className="button button--secondary" onClick={archive.clear}>
          {t('archive.filters.clear')}
        </button>
      </section>
    )
  } else {
    body = (
      <>
        <ul className="queue-list" aria-label={t('archive.listLabel')} aria-busy={list.isFetching}>
          {items.map((item) => (
            <DocumentListItem key={item.id} item={item} onDelete={deletion.onDelete} onRetry={retry.onRetry} isRetrying={retry.busyId === item.id} onExport={setExporting} />
          ))}
        </ul>
        {archive.pageCount > 1 && (
          <nav className="archive-pagination" aria-label={t('archive.pagination.label')}>
            <button type="button" className="button button--secondary button--sm" disabled={archive.page <= 1} onClick={() => archive.setPage(archive.page - 1)}>
              {t('archive.pagination.previous')}
            </button>
            <span role="status">{t('archive.pagination.pageOf', { page: formatNumber(archive.page), pages: formatNumber(archive.pageCount) })}</span>
            <button type="button" className="button button--secondary button--sm" disabled={archive.page >= archive.pageCount} onClick={() => archive.setPage(archive.page + 1)}>
              {t('archive.pagination.next')}
            </button>
          </nav>
        )}
      </>
    )
  }

  return (
    <div className="page">
      <section className="card page-intro" aria-labelledby="archive-title">
        <span className="page-intro__icon">
          <Icon name="archive" size={26} />
        </span>
        <div className="page-intro__text">
          <h2 id="archive-title" className="page-intro__title">
            {t('nav.archive')}
          </h2>
          <p className="page-intro__description">{t('archive.description')}</p>
        </div>
      </section>

      {deletion.feedback}
      {retry.feedback}

      {service.isMock && (
        <Alert tone="info" title={t('archive.temporaryTitle')}>
          <p>{t('archive.temporaryNote')}</p>
          <p>{t('queue.simulatedNote')}</p>
        </Alert>
      )}

      {list.refreshError && (
        <Alert tone="warning">
          <p>{t('archive.refreshFailed')}</p>
        </Alert>
      )}

      <ArchiveFilters
        filters={archive.filters}
        types={archiveTypeOptions(items)}
        shown={items.length}
        total={total}
        canClear={archive.hasFilters}
        onChange={archive.setFilters}
        onClear={archive.clear}
        sort={archive.sort}
        onSortChange={archive.setSort}
      />
      {list.isFetching && list.status === 'ready' && (
        <p className="auth-loading" role="status">
          <span className="spinner" aria-hidden="true" />
          {t('archive.refreshing')}
        </p>
      )}

      {body}
      {deletion.dialog}
      {exporting && <ExportDialog item={exporting} onClose={() => setExporting(null)} />}
    </div>
  )
}
