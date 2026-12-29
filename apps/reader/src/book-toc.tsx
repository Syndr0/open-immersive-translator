import { Check, X } from 'lucide-react';
import type { ChapterProgress, DocumentChapter, DocumentMetadata } from './api';
import { useI18n } from './i18n';

/** Collapsible Table of Contents for books and multi-chapter textbooks. */
export function BookToc({
  documentId,
  name,
  metadata,
  chapters,
  activeChapterId,
  progress,
  parsing,
  onSelect,
  onClose,
}: {
  documentId: string;
  name: string;
  metadata?: DocumentMetadata;
  chapters: DocumentChapter[];
  activeChapterId: string;
  progress: Record<string, ChapterProgress>;
  parsing?: { pages: number; total: number };
  onSelect: (chapterId: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const title = metadata?.title?.trim() || name.replace(/\.[^.]+$/, '');
  const totals = chapters.reduce(
    (acc, chapter) => {
      const stat = progress[chapter.id];
      if (stat) { acc.done += stat.translated; acc.total += stat.total; }
      return acc;
    },
    { done: 0, total: 0 },
  );

  return (
    <aside className="book-toc" aria-label={t('contents')}>
      <div className="book-toc-head">
        <span>{t('contents')}</span>
        <button className="icon-button" aria-label={t('closeContents')} title={t('closeContents')} onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      <div className="book-toc-meta">
        {metadata?.coverAsset && (
          <img
            className="book-toc-cover"
            src={`/api/documents/${encodeURIComponent(documentId)}/assets/${encodeURIComponent(metadata.coverAsset)}`}
            alt={title}
            loading="lazy"
          />
        )}
        <div className="book-toc-info">
          <strong title={title}>{title}</strong>
          {metadata?.author && <small title={metadata.author}>{metadata.author}</small>}
          {totals.total > 0 && <small className="book-toc-progress">{t('bookProgress', totals)}</small>}
          {parsing && <small className="book-toc-progress">{t('readingPages', parsing)}</small>}
        </div>
      </div>
      <ol className="book-toc-list">
        {chapters.map((chapter) => {
          const stat = progress[chapter.id];
          const done = chapter.parsed !== false && !!stat && stat.total > 0 && stat.translated >= stat.total;
          const partial = chapter.parsed !== false && !!stat && stat.translated > 0 && stat.translated < stat.total;
          const active = chapter.id === activeChapterId;
          return (
            <li key={chapter.id} className={`book-toc-item level-${Math.min(3, Math.max(1, chapter.level ?? 1))} ${active ? 'selected' : ''}`}>
              <button
                type="button"
                aria-current={active ? 'location' : undefined}
                onClick={() => onSelect(chapter.id)}
              >
                <span className="book-toc-title">{chapter.title}</span>
                <span className="book-toc-meta-right">
                  {chapter.startPage !== undefined && <span className="book-toc-page">{t('pageShort', { page: chapter.startPage })}</span>}
                  {done
                    ? <span className="book-toc-done" aria-hidden="true"><Check size={13} /></span>
                    : partial
                      ? <span className="book-toc-count">{stat.translated}/{stat.total}</span>
                      : null}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </aside>
  );
}
