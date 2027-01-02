import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { DocumentBlock } from './api';
import { useI18n } from './i18n';
import type { LightboxImage } from './image-lightbox';
import { RichText, MathBlock } from './math';
import { type FrontMatterRole, formatKeywordsText, isBlockTranslatable, parseTable, splitInlineAbstract } from '@oit/core/document';

export type Mode = 'bilingual' | 'translated' | 'source';

/**
 * One paragraph, heading, table or formula. Memoized, so a job poll re-renders
 * only the blocks whose props changed.
 */
export const ReadingBlock = memo(function ReadingBlock({ block, documentId, translation, mode, language, frontMatter, frame, onZoom }: {
  block: DocumentBlock; documentId: string; translation?: string; mode: Mode; language: string;
  frontMatter?: FrontMatterRole;
  /** Classes that join the block with its neighbours in one frame. */
  frame?: string;
  onZoom?: (image: LightboxImage) => void;
}) {
  const { t } = useI18n();
  if (frontMatter === 'ignored') return null;
  const translatable = isBlockTranslatable(block, frontMatter);
  const translated = translatable && typeof translation === 'string';
  const dir = ['ar', 'he', 'fa', 'ur'].includes(language) ? 'rtl' : 'auto';

  // Inline "Abstract. <body>" paragraphs (e.g. Springer/MICCAI/IEEE) render with the exact same
  // centered Abstract heading + full-width body layout as separate-heading papers.
  if (frontMatter === 'abstract-body') {
    const parts = splitInlineAbstract(block.text, translated ? translation : undefined);
    const headingTranslation = parts.translatedHeading ?? (translated && language.toLowerCase().startsWith('zh') ? '摘要' : undefined);
    const showHeadingSource = mode !== 'translated' || !headingTranslation;
    const showBodySource = mode !== 'translated' || !translated;
    return <>
      <section className={`reading-block block-heading front-abstract${headingTranslation ? ' has-translation' : ''}`} data-block-id={block.id}>
        {showHeadingSource && <div className="source-content"><h2>{parts.heading}</h2></div>}
        {mode !== 'source' && headingTranslation && !(headingTranslation === parts.heading && mode === 'bilingual') && (
          <div className="translated-content" lang={language} dir={dir}><h2>{headingTranslation}</h2></div>
        )}
      </section>
      <section className={`reading-block block-paragraph${translated ? ' has-translation' : ''}`}>
        {showBodySource && <div className="source-content"><p><RichText text={parts.body} /></p>{mode === 'translated' && !translated && <span className="untranslated-note">{t('sourceUntranslated')}</span>}</div>}
        {mode !== 'source' && translated && parts.translatedBody && !(parts.translatedBody === parts.body && mode === 'bilingual') && (
          <div className="translated-content" lang={language} dir={dir}><p><RichText text={parts.translatedBody} /></p></div>
        )}
      </section>
    </>;
  }

  // A bilingual table carries both languages in each cell instead of two tables.
  const merged = block.type === 'table' && mode === 'bilingual' && translated;
  // URLs, names and numbers come back unchanged; repeating them adds nothing.
  const unchanged = translated && translation!.trim() === block.text.trim();
  const showSource = !merged && (mode !== 'translated' || !translated);
  const sourceText = frontMatter === 'keywords' ? formatKeywordsText(block.text) : block.text;
  const translatedText = translated && frontMatter === 'keywords' ? formatKeywordsText(translation!) : translation;
  const content = (text: string, other?: string) => <BlockContent block={block} text={text} documentId={documentId} translation={other} onZoom={onZoom} />;

  const body = <>
    {showSource && <div className="source-content">{content(sourceText)}{mode === 'translated' && translatable && !translated && <span className="untranslated-note">{t('sourceUntranslated')}</span>}</div>}
    {mode !== 'source' && translated && !(unchanged && mode === 'bilingual') ? <div className="translated-content" lang={language} dir={dir}>
      {merged ? content(sourceText, translatedText) : content(translatedText!)}
    </div> : null}
  </>;

  return <section className={`reading-block block-${block.type}${translated ? ' has-translation' : ''}${frontMatter ? ` front-${frontMatter}` : ''}${frame ? ` ${frame}` : ''}`}
    style={block.type === 'list' && (block.level ?? 1) > 1 ? { '--list-level': Math.min(6, block.level!) - 1 } as CSSProperties : undefined} data-block-id={block.id}>
    {block.type === 'list' ? <><span className="list-marker" aria-hidden="true">{block.marker ?? '•'}</span><div className="list-body">{body}</div></> : body}
  </section>;
});

/**
 * Scales high-DPI PDF crops back to their physical width in PDF points (`widthPt`),
 * falling back to default parser DPI (200 for MinerU .jpg, 144 for Docling .png)
 * on older documents that were imported before `widthPt` was recorded.
 */
function AssetImage({ block, documentId, kind, className, alt, onZoom }: {
  block: DocumentBlock; documentId: string; kind: 'figure' | 'table' | 'formula'; className: string; alt: string;
  onZoom?: (image: LightboxImage) => void;
}) {
  const { t } = useI18n();
  const asset = block.asset!;
  const src = `/api/documents/${encodeURIComponent(documentId)}/assets/${encodeURIComponent(asset)}`;
  const imgRef = useRef<HTMLImageElement>(null);
  const storedWidthPt = typeof block.widthPt === 'number' && Number.isFinite(block.widthPt) && block.widthPt > 0 ? block.widthPt : undefined;
  const [inferredWidthPt, setInferredWidthPt] = useState<number | undefined>(undefined);
  useEffect(() => { setInferredWidthPt(undefined); }, [src, storedWidthPt]);

  const syncLegacyWidth = useCallback((img: HTMLImageElement | null) => {
    if (storedWidthPt !== undefined || !img || !img.naturalWidth) return;
    const dpi = asset.toLowerCase().endsWith('.png') ? 144 : 200;
    const pt = Math.round(((img.naturalWidth * 72) / dpi) * 10) / 10;
    if (pt > 0) {
      // Update the container CSS variable immediately so print/PDF export sees it on the next frame.
      img.parentElement?.style.setProperty('--asset-width', `${pt}pt`);
      setInferredWidthPt(pt);
    }
  }, [asset, storedWidthPt]);

  useLayoutEffect(() => {
    const img = imgRef.current;
    if (img?.complete && img.naturalWidth > 0) syncLegacyWidth(img);
  }, [src, syncLegacyWidth]);

  const effectiveWidthPt = storedWidthPt ?? inferredWidthPt;
  const style = effectiveWidthPt !== undefined ? ({ '--asset-width': `${effectiveWidthPt}pt` } as CSSProperties) : undefined;
  const image = <img ref={imgRef} className={className} src={src} alt={alt} loading="lazy" onLoad={(event) => syncLegacyWidth(event.currentTarget)} />;

  if (!onZoom) return <span className={`asset-zoom-trigger asset-zoom-${kind}`} style={style}>{image}</span>;
  return (
    <button
      type="button"
      className={`asset-zoom-trigger asset-zoom-${kind}`}
      style={style}
      aria-label={t('zoomImage')}
      title={t('zoomImage')}
      onClick={() => onZoom({ src, alt, kind })}
    >
      {image}
    </button>
  );
}

function BlockContent({ block, text, documentId, translation, onZoom }: {
  block: DocumentBlock; text: string; documentId: string; translation?: string; onZoom?: (image: LightboxImage) => void;
}) {
  if (block.type === 'code') return <pre><code>{text}</code></pre>;
  if (block.type === 'formula') return text.trim() ? <MathBlock latex={text} />
    : block.asset ? <AssetImage block={block} documentId={documentId} kind="formula" className="formula-image" alt={block.hint ?? ''} onZoom={onZoom} /> : null;
  if (block.type === 'figure') return block.asset ? <AssetImage block={block} documentId={documentId} kind="figure" className="figure-image" alt="" onZoom={onZoom} /> : null;
  if (block.type === 'heading') {
    const level = Math.min(6, Math.max(2, block.level ?? 2));
    const Heading = level === 2 ? 'h2' : level === 3 ? 'h3' : 'h4';
    return <Heading><RichText text={text} /></Heading>;
  }
  if (block.type === 'table') {
    if (block.asset) return <AssetImage block={block} documentId={documentId} kind="table" className="table-image" alt="" onZoom={onZoom} />;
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
