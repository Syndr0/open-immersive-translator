import { Suspense, lazy, useEffect, useRef } from 'react';
import { LoaderCircle, X } from 'lucide-react';
import type { ReadingDocument } from './api';
import { useI18n } from './i18n';
import { AgentPromptCard } from './agent-prompt-card';

export type Panel = 'settings' | 'extension' | 'document-agent';

// Settings open rarely, so their code is a separate chunk, fetched once the page is idle.
const loadSettings = () => import('./provider-settings');
const ProviderSettings = lazy(() => loadSettings().then(module => ({ default: module.ProviderSettings })));
export const preloadSettings = () => { void loadSettings().catch(() => {}); };

/** The modal for provider settings, the website extension and the document agent. */
export function ReaderPanel({ panel, document, target, languageName, onClose, onProviderChanged }: {
  panel: Panel; document: ReadingDocument | null; target: string; languageName: string;
  onClose: () => void; onProviderChanged: () => void;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  // Modal: focus moves in, Tab stays inside, Escape closes, focus returns to the opener.
  useEffect(() => {
    const opener = globalThis.document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { close.current(); return; }
      if (event.key !== 'Tab' || !dialog.current) return;
      const focusable = [...dialog.current.querySelectorAll<HTMLElement>('button, a[href], summary, textarea, select, input')].filter((element) => !element.hasAttribute('disabled') && element.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (event.shiftKey && (globalThis.document.activeElement === first || globalThis.document.activeElement === dialog.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && globalThis.document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', handleKey);
    return () => { window.removeEventListener('keydown', handleKey); opener?.focus?.(); };
  }, []);

  return <div className="modal-backdrop" onClick={onClose}>
    <section ref={dialog} tabIndex={-1} className="settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-heading" onClick={(event) => event.stopPropagation()}>
      <div className="modal-heading">
        <h2 id="settings-heading">{t(panel === 'settings' ? 'ownProvider' : panel === 'extension' ? 'translateWeb' : 'agentDocumentTitle')}</h2>
        <button className="icon-button" aria-label={t('closeDialog')} onClick={() => onClose()}><X size={19} /></button>
      </div>
      {panel === 'settings' ? <>
        <Suspense fallback={<div className="loading-card" aria-hidden="true"><LoaderCircle className="spin" size={22} /></div>}>
          <ProviderSettings language={target} onChanged={onProviderChanged} />
        </Suspense>
        <AgentPromptCard kind="provider" />
      </> : panel === 'extension' ? <>
        <AgentPromptCard kind="website" />
        <details className="manual-setup"><summary>{t('manualSetup')}</summary><ol className="setup-steps">
          <li><strong>{t('buildExtension')}</strong><code>npm run build --workspace @oit/extension</code></li>
          <li><strong>{t('loadChrome')}</strong><p>{t('loadChromeFirst')} <code>chrome://extensions</code>{t('loadChromeSecond')} <code>apps/extension/dist</code>{t('loadChromeLast')}</p></li>
          <li><strong>{t('chooseAndTranslate')}</strong><p>{t('extensionUse')}</p></li>
        </ol></details>
        <p className="settings-footnote">{t('extensionPrivacy')}</p>
      </> : <>
        {document && <p className="agent-document-context">{t('agentExistingDocument', { name: document.name, language: languageName })}</p>}
        <ol className="setup-steps agent-document-steps">
          <li><strong>{t(document ? 'agentDocumentStep1Existing' : 'agentDocumentStep1')}</strong></li>
          <li><strong>{t('agentDocumentStep2')}</strong></li>
          <li><strong>{t('agentDocumentStep3')}</strong></li>
        </ol>
        <AgentPromptCard kind="document" document={document} targetLanguage={document ? target : undefined} />
      </>}
    </section>
  </div>;
}
