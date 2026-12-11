import { memo, useEffect, useState } from 'react';
import { LoaderCircle, Pencil } from 'lucide-react';
import type { DocumentBlock } from './api';
import { type UiMessage, showMessage, uiError, useI18n } from './i18n';
import { RichText, MathBlock } from './math';
import { type FrontMatterRole, isTranslatable, parseTable } from '@oit/core/document';

export type Mode = 'bilingual' | 'translated' | 'source';

/**
 * One paragraph, heading, table or formula. Memoized with a stable `onSave`, so a
 * job poll or an edit elsewhere re-renders only the blocks whose props changed.
 */
export const ReadingBlock = memo(function ReadingBlock({ block, documentId, translation, mode, language, index, editable, frontMatter, onSave }: {
  block: DocumentBlock; documentId: string; translation?: string; mode: Mode; language: string; index: number;
  editable: boolean; frontMatter?: FrontMatterRole; onSave: (blockId: string, text: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(translation ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<UiMessage>('');
  useEffect(() => { setDraft(translation ?? ''); setEditing(false); setError(''); }, [translation, language]);
  const translatable = isTranslatable(block);
  const translated = translatable && typeof translation === 'string';
  const canEdit = editable && translated;
  // A bilingual table carries both languages in each cell instead of two tables.
  const merged = block.type === 'table' && mode === 'bilingual' && translated && !editing;
  // URLs, names and numbers come back unchanged; repeating them adds nothing.
  const unchanged = translated && !editing && translation!.trim() === block.text.trim();
  const showSource = !merged && (mode !== 'translated' || !translated);
  const content = (text: string, other?: string) => <BlockContent block={block} text={text} documentId={documentId} translation={other} />;

  async function save() {
    setSaving(true); setError('');
    try { await onSave(block.id, draft); setEditing(false); }
    catch (caught) { setError(uiError(caught)); }
    finally { setSaving(false); }
  }

  const body = <>
    {showSource && <div className="source-content">{content(block.text)}{mode === 'translated' && translatable && !translated && <span className="untranslated-note">{t('sourceUntranslated')}</span>}</div>}
    {mode !== 'source' && translated && !(unchanged && mode === 'bilingual') ? <div className="translated-content" lang={language} dir={['ar', 'he', 'fa', 'ur'].includes(language) ? 'rtl' : 'auto'}>
      {editing ? <><div className="edit-area"><textarea aria-label={t('editBlock', { number: index + 1 })} value={draft} onChange={(event) => setDraft(event.target.value)} rows={Math.min(14, Math.max(3, Math.ceil(draft.length / 75)))} autoFocus /><div className="edit-actions"><button className="button ghost" onClick={() => { setEditing(false); setDraft(translation!); setError(''); }} disabled={saving}>{t('cancel')}</button><button className="button primary" onClick={() => void save()} disabled={saving || !draft.trim()}>{saving && <LoaderCircle size={14} className="spin" />}{t('saveEdit')}</button></div>{error && <p className="edit-error" role="alert">{showMessage(error, t)}</p>}</div><div className="saved-print">{content(translation!)}</div></> : <>{merged ? content(block.text, translation) : content(translation!)}{canEdit && <button className="edit-block-button" aria-label={t('editBlock', { number: index + 1 })} onClick={() => { setDraft(translation!); setEditing(true); }}><Pencil size={14} /></button>}</>}
    </div> : null}
  </>;

  return <section className={`reading-block block-${block.type}${translated ? ' has-translation' : ''}${frontMatter ? ` front-${frontMatter}` : ''}${editing ? ' is-editing' : ''}`} data-block-id={block.id}>
    {block.type === 'list' ? <><span className="list-marker" aria-hidden="true">{block.marker ?? '•'}</span><div className="list-body">{body}</div></> : body}
  </section>;
});

function BlockContent({ block, text, documentId, translation }: { block: DocumentBlock; text: string; documentId: string; translation?: string }) {
  if (block.type === 'code') return <pre><code>{text}</code></pre>;
  if (block.type === 'formula') return text.trim() ? <MathBlock latex={text} />
    : block.asset ? <img className="formula-image" src={`/api/documents/${encodeURIComponent(documentId)}/assets/${encodeURIComponent(block.asset)}`} alt={block.hint ?? ''} loading="lazy" /> : null;
  if (block.type === 'figure') return block.asset ? <img className="figure-image" src={`/api/documents/${encodeURIComponent(documentId)}/assets/${encodeURIComponent(block.asset)}`} alt="" loading="lazy" /> : null;
  if (block.type === 'heading') {
    const level = Math.min(6, Math.max(2, block.level ?? 2));
    const Heading = level === 2 ? 'h2' : level === 3 ? 'h3' : 'h4';
    return <Heading><RichText text={text} /></Heading>;
  }
  if (block.type === 'table') {
    if (block.asset) return <img className="table-image" src={`/api/documents/${encodeURIComponent(documentId)}/assets/${encodeURIComponent(block.asset)}`} alt="" loading="lazy" />;
    const rows = parseTable(text);
    const other = translation === undefined ? undefined : parseTable(translation);
    const cell = (value: string, r: number, c: number) => {
      const translated = other?.[r]?.[c];
      return <><RichText text={value} />{translated && translated !== value && <span className="cell-translation"><RichText text={translated} /></span>}</>;
    };
    if (rows.length) return <div className="table-scroll"><table><thead><tr>{rows[0].map((value, c) => <th key={c}>{cell(value, 0, c)}</th>)}</tr></thead><tbody>{rows.slice(1).map((row, r) => <tr key={r}>{row.map((value, c) => <td key={c}>{cell(value, r + 1, c)}</td>)}</tr>)}</tbody></table></div>;
  }
  return <p><RichText text={text} /></p>;
}
