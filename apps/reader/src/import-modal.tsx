import { useEffect, useRef, useState } from 'react';
import { Upload, X } from 'lucide-react';
import { useI18n } from './i18n';

/** Centered medium-sized modal for dragging in or choosing a new document. */
export function ImportModal({ busy = false, onChoose, onDropFile, onClose }: {
  busy?: boolean;
  onChoose: () => void;
  onDropFile: (file?: File) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [dragging, setDragging] = useState(false);

  // Modal: focus moves in, Tab stays inside, Escape closes, focus returns to the opener.
  useEffect(() => {
    const opener = globalThis.document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { close.current(); return; }
      if (event.key !== 'Tab' || !dialog.current) return;
      const focusable = [...dialog.current.querySelectorAll<HTMLElement>('button, a[href], summary, textarea, select, input')].filter((element) => !element.hasAttribute('disabled') && element.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0]!, last = focusable[focusable.length - 1]!;
      if (event.shiftKey && (globalThis.document.activeElement === first || globalThis.document.activeElement === dialog.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && globalThis.document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', handleKey);
    return () => { window.removeEventListener('keydown', handleKey); opener?.focus?.(); };
  }, []);

  return (
    <div
      className="modal-backdrop import-modal-backdrop"
      onClick={onClose}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => event.preventDefault()}
    >
      <section
        ref={dialog}
        tabIndex={-1}
        className="import-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-modal-heading"
        onClick={(event) => event.stopPropagation()}
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const file = event.dataTransfer.files[0];
          if (file) onDropFile(file);
        }}
      >
        <button type="button" className="icon-button import-modal-close" aria-label={t('closeDialog')} onClick={onClose}>
          <X size={18} />
        </button>
        <div className={`dropzone import-modal-dropzone ${dragging ? 'dragging' : ''}`}>
          <Upload size={28} strokeWidth={1.6} aria-hidden="true" />
          <h2 id="import-modal-heading">{dragging ? t('dropHere') : t('dropDocument')}</h2>
          <button type="button" className="button primary" disabled={busy} onClick={onChoose}>{t('chooseDocument')}</button>
        </div>
      </section>
    </div>
  );
}
