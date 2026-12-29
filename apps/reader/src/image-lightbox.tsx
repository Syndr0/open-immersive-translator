import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useI18n } from './i18n';

export interface LightboxImage {
  src: string;
  alt: string;
  kind: 'figure' | 'table' | 'formula';
}

const ZOOM_STEPS = [1, 1.5, 2, 2.5, 3] as const;

/** Full-viewport preview for figures, tables and formula crops with fit/zoom controls. */
export function ImageLightbox({ image, onClose }: { image: LightboxImage; onClose: () => void }) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [zoom, setZoom] = useState<'fit' | number>('fit');
  const [naturalWidth, setNaturalWidth] = useState(0);

  useEffect(() => { setZoom('fit'); setNaturalWidth(0); }, [image.src]);
  useLayoutEffect(() => {
    const img = imgRef.current;
    if (img?.complete && img.naturalWidth > 0) setNaturalWidth(img.naturalWidth);
  }, [image.src]);

  const currentRatio = useCallback(() => {
    if (typeof zoom === 'number') return zoom;
    const img = imgRef.current;
    if (!img || !img.naturalWidth) return 1;
    return img.clientWidth / img.naturalWidth;
  }, [zoom]);

  const zoomIn = useCallback(() => {
    const ratio = currentRatio();
    const next = ZOOM_STEPS.find(step => step > ratio + 0.08);
    if (next !== undefined) setZoom(next);
  }, [currentRatio]);

  const zoomOut = useCallback(() => {
    if (zoom === 'fit') return;
    const previous = [...ZOOM_STEPS].reverse().find(step => step < zoom - 0.08);
    setZoom(previous ?? 'fit');
  }, [zoom]);

  const actionsRef = useRef({ zoomIn, zoomOut });
  actionsRef.current = { zoomIn, zoomOut };

  const toggleZoom = useCallback(() => {
    if (typeof zoom === 'number') { setZoom('fit'); return; }
    const ratio = currentRatio();
    setZoom(ratio < 0.92 ? 1 : 1.5);
  }, [zoom, currentRatio]);

  // Modal accessibility: move focus in, trap Tab, close on Escape, zoom with +/-/0, restore focus on exit.
  useEffect(() => {
    const opener = globalThis.document.activeElement as HTMLElement | null;
    const previousOverflow = globalThis.document.body.style.overflow;
    globalThis.document.body.style.overflow = 'hidden';
    dialog.current?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeRef.current(); return; }
      if (event.key === '+' || event.key === '=') { event.preventDefault(); actionsRef.current.zoomIn(); return; }
      if (event.key === '-') { event.preventDefault(); actionsRef.current.zoomOut(); return; }
      if (event.key === '0') { event.preventDefault(); setZoom('fit'); return; }
      if (event.key !== 'Tab' || !dialog.current) return;
      const focusable = [...dialog.current.querySelectorAll<HTMLElement>('button')].filter(el => !el.hasAttribute('disabled') && el.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (event.shiftKey && (globalThis.document.activeElement === first || globalThis.document.activeElement === dialog.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && globalThis.document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => {
      window.removeEventListener('keydown', handleKey, true);
      globalThis.document.body.style.overflow = previousOverflow;
      opener?.focus?.();
    };
  }, []);

  const zoomed = typeof zoom === 'number' && naturalWidth > 0;
  const maxStep = ZOOM_STEPS[ZOOM_STEPS.length - 1];

  return (
    <div
      ref={dialog}
      tabIndex={-1}
      className="lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('imagePreview')}
      onClick={onClose}
    >
      <div className="lightbox-toolbar" onClick={(event) => event.stopPropagation()}>
        <button type="button" className="lightbox-button" aria-label={t('zoomOut')} title={t('zoomOut')} onClick={zoomOut} disabled={zoom === 'fit'}><ZoomOut size={18} /></button>
        <button type="button" className="lightbox-button lightbox-reset" aria-label={t('resetZoom')} title={t('resetZoom')} onClick={() => setZoom('fit')} disabled={zoom === 'fit'}>
          {zoomed ? <span>{Math.round(zoom * 100)}%</span> : <RotateCcw size={16} />}
        </button>
        <button type="button" className="lightbox-button" aria-label={t('zoomIn')} title={t('zoomIn')} onClick={zoomIn} disabled={typeof zoom === 'number' && zoom >= maxStep}><ZoomIn size={18} /></button>
        <button type="button" className="lightbox-button" aria-label={t('closePreview')} title={t('closePreview')} onClick={onClose}><X size={19} /></button>
      </div>
      <div className="lightbox-stage">
        <div
          className={`lightbox-frame lightbox-frame-${image.kind}${zoomed ? ' is-zoomed' : ''}`}
          onClick={(event) => { event.stopPropagation(); toggleZoom(); }}
        >
          <img
            ref={imgRef}
            className="lightbox-image"
            src={image.src}
            alt={image.alt}
            style={zoomed ? { width: `${Math.round(naturalWidth * zoom)}px` } : undefined}
            onLoad={(event) => setNaturalWidth(event.currentTarget.naturalWidth)}
          />
        </div>
      </div>
    </div>
  );
}
