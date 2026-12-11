import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle, ArrowDownToLine, Columns2, FileText, LoaderCircle, Maximize, Minimize,
  Menu as MenuIcon, PanelLeft, Plus, Printer, RefreshCw, Trash2, Upload, X,
} from 'lucide-react';
import {
  type DocumentResponse, type DocumentSummary, type Health, type ReadingDocument,
  type TranslationJob, MAX_UPLOAD_BYTES, isAborted, jsonOptions, readRecentIds,
  request, wait, writeRecentIds,
} from './api';
import { BrandMark } from './brand-mark';
import { ThemeGlyph, useTheme } from './theme';
import { I18nProvider, LocalizedError, type UiMessage, showMessage, uiError, useI18n } from './i18n';
import { readReaderLink } from './reader-links';
import { Menu } from './menu';
import { ProviderMenu } from './provider-menu';
import { ReaderPanel, preloadSettings } from './reader-panel';
import { Segmented } from './segmented';
import { ImageLightbox, type LightboxImage } from './image-lightbox';
import { type Mode, ReadingBlock } from './reading-block';
import { exportFilename, frontMatterRoles, isTranslatable } from '@oit/core/document';

interface DesktopReaderBridge {
  exportPdf(filename: string): Promise<{ saved: boolean; cancelled?: boolean; path?: string }>;
}
const desktopReader = (): DesktopReaderBridge | undefined => (window as unknown as { oitReader?: DesktopReaderBridge }).oitReader;

const LANGUAGES = [
  ['zh-Hans', '简体中文'], ['zh-Hant', '繁體中文'], ['en', 'English'], ['ja', '日本語'],
  ['ko', '한국어'], ['es', 'Español'], ['fr', 'Français'], ['de', 'Deutsch'],
  ['pt', 'Português'], ['it', 'Italiano'], ['ar', 'العربية'], ['hi', 'हिन्दी'],
] as const;

const languageName = (value: string) => LANGUAGES.find(([code]) => code === value)?.[1] ?? value;
const isRunning = (job: TranslationJob | null) => !!job && ['queued', 'running'].includes(job.status);
const summarize = ({ id, name, format, pageCount, blocks, createdAt }: ReadingDocument): DocumentSummary => ({ id, name, format, pageCount, blockCount: blocks.length, createdAt });
const documentPath = (id: string, language: string) => `/api/documents/${encodeURIComponent(id)}?targetLanguage=${encodeURIComponent(language)}`;
const SIDEBAR_KEY = 'oit.sidebar-collapsed.v1';
const readCollapsed = () => { try { return localStorage.getItem(SIDEBAR_KEY) === '1'; } catch { return false; } };
/** Up to this width the sidebar is a drawer opened from the top bar rather than a column. */
const NARROW = '(max-width: 1000px)';

function ReaderApp() {
  const { locale, setLocale, t } = useI18n();
  const { theme, toggle: toggleTheme } = useTheme();
  const [initialLink] = useState(() => readReaderLink(window.location.search));
  const [health, setHealth] = useState<Health | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [library, setLibrary] = useState<DocumentSummary[]>([]);
  const [document, setDocument] = useState<ReadingDocument | null>(null);
  const [units, setUnits] = useState<Record<string, string>>({});
  const [target, setTarget] = useState(initialLink.targetLanguage);
  const [mode, setMode] = useState<Mode>('bilingual');
  const [busy, setBusy] = useState<'upload' | 'load' | null>(null);
  const [job, setJob] = useState<TranslationJob | null>(null);
  const [error, setError] = useState<UiMessage>(initialLink.invalid ? { key: 'invalidDocumentLink' } : '');
  const [dragging, setDragging] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [original, setOriginal] = useState(false);
  // The side-by-side original shrinks away before it unmounts.
  const [originalClosing, setOriginalClosing] = useState(false);
  const [mobileSidebar, setMobileSidebar] = useState(false);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const collapseButton = useRef<HTMLButtonElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const sidebarToggled = useRef(false);
  const [exporting, setExporting] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [lightbox, setLightbox] = useState<LightboxImage | null>(null);
  const openLightbox = useCallback((image: LightboxImage) => setLightbox(image), []);
  const closeLightbox = useCallback(() => setLightbox(null), []);
  const readerCard = useRef<HTMLElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const epoch = useRef(0);
  const actionController = useRef<AbortController | null>(null);
  const activeJob = useRef<string | null>(null);

  const beginAction = useCallback(() => {
    actionController.current?.abort();
    const controller = new AbortController();
    actionController.current = controller;
    return { generation: ++epoch.current, signal: controller.signal };
  }, []);

  const refreshHealth = useCallback(async () => {
    setHealthLoading(true);
    try { setHealth(await request<Health>('/api/health')); }
    catch { setHealth(null); }
    finally { setHealthLoading(false); }
  }, []);

  useEffect(() => {
    void refreshHealth();
    const controller = new AbortController();
    const generation = epoch.current;
    const requested = initialLink.requestedDocument && !initialLink.invalid ? initialLink.documentId : undefined;
    if (requested || (!initialLink.requestedDocument && !initialLink.invalid && readRecentIds().length)) setBusy('load');
    void (async () => {
      let documents: DocumentSummary[] = [];
      try { documents = (await request<{ documents: DocumentSummary[] }>('/api/documents', { signal: controller.signal })).documents; }
      catch { /* An offline server leaves the library empty; the banner explains why. */ }
      if (controller.signal.aborted || generation !== epoch.current) return;
      setLibrary(documents);
      // A link that names a document never silently falls back to a different one.
      const id = initialLink.requestedDocument || initialLink.invalid ? requested : readRecentIds().find((recent) => documents.some((item) => item.id === recent));
      if (id) {
        try {
          const response = await request<DocumentResponse>(documentPath(id, initialLink.targetLanguage), { signal: controller.signal });
          if (controller.signal.aborted || generation !== epoch.current) return;
          setDocument(response.document);
          setUnits(response.translations?.targetLanguage === initialLink.targetLanguage ? response.translations.units : {});
          writeRecentIds([id, ...readRecentIds()]);
        } catch {
          if (controller.signal.aborted || generation !== epoch.current) return;
          if (requested) setError({ key: 'documentLinkUnavailable' });
        }
      }
      setBusy(null);
    })();
    return () => { controller.abort(); actionController.current?.abort(); };
  }, [initialLink, refreshHealth]);

  useEffect(() => {
    setLightbox(null);
  }, [document?.id]);

  useEffect(() => {
    if (!document) return;
    const url = new URL(window.location.href);
    url.searchParams.set('document', document.id);
    url.searchParams.set('targetLanguage', target);
    window.history.replaceState(window.history.state, '', url);
  }, [document?.id, target]);

  // A long PDF arrives a few pages at a time: poll until every page is in. Blocks
  // that did not change keep their objects, so memoized blocks do not re-render.
  const [pollRetry, setPollRetry] = useState(0);
  useEffect(() => {
    if (!document?.parsing) return;
    const id = document.id;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const { document: next } = await request<DocumentResponse>(documentPath(id, target), { signal: controller.signal });
        setDocument(current => {
          if (current?.id !== id) return current;
          const previous = new Map(current.blocks.map(block => [block.id, block]));
          return { ...next, blocks: next.blocks.map(block => { const old = previous.get(block.id); return old && JSON.stringify(old) === JSON.stringify(block) ? old : block; }) };
        });
        if (!next.parsing) setLibrary(items => items.map(item => item.id === id ? summarize(next) : item));
      } catch (caught) { if (!isAborted(caught)) setPollRetry(count => count + 1); }
    }, 600);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [document, target, pollRetry]);

  useEffect(() => {
    const idle = window.requestIdleCallback?.(preloadSettings, { timeout: 3000 }) ?? window.setTimeout(preloadSettings, 1500);
    return () => { if (window.cancelIdleCallback) window.cancelIdleCallback(idle); else window.clearTimeout(idle); };
  }, []);

  useEffect(() => {
    globalThis.document.title = document ? `${document.name} - ${t('appName')}` : t('appName');
  }, [document, t]);

  // Escape, or the document closing, also leaves full screen; follow the browser's state.
  useEffect(() => {
    let was = false;
    const update = () => {
      const card = readerCard.current;
      const now = !!card && globalThis.document.fullscreenElement === card;
      // Leaving full screen is instant in the browser; the document settles back in with a short fade.
      if (was && !now && card && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) card.animate([{ opacity: .4 }, { opacity: 1 }], { duration: 260, easing: 'ease-out' });
      was = now;
      setFullscreen(now);
    };
    globalThis.document.addEventListener('fullscreenchange', update);
    return () => globalThis.document.removeEventListener('fullscreenchange', update);
  }, []);
  // The collapsed sidebar is remembered; focus moves to the button that undoes it.
  function setSidebarCollapsed(next: boolean) {
    sidebarToggled.current = true;
    setCollapsed(next);
    try { localStorage.setItem(SIDEBAR_KEY, next ? '1' : '0'); } catch { /* Still applies until the page reloads. */ }
  }
  useEffect(() => {
    if (!sidebarToggled.current) return;
    sidebarToggled.current = false;
    (collapsed ? expandButton : collapseButton).current?.focus();
  }, [collapsed]);

  function toggleOriginal() {
    if (original && !originalClosing) { setOriginalClosing(true); return; }
    setOriginal(true); setOriginalClosing(false);
  }
  useEffect(() => {
    if (!originalClosing) return;
    const timer = window.setTimeout(() => { setOriginal(false); setOriginalClosing(false); }, 260);
    return () => window.clearTimeout(timer);
  }, [originalClosing]);

  async function toggleFullscreen() {
    try {
      if (globalThis.document.fullscreenElement) await globalThis.document.exitFullscreen();
      else await readerCard.current?.requestFullscreen();
    } catch { /* A browser may refuse full screen; the reader simply stays as it is. */ }
  }


  function remember(next: ReadingDocument) {
    setLibrary((previous) => previous.some((item) => item.id === next.id) ? previous : [summarize(next), ...previous]);
    writeRecentIds([next.id, ...readRecentIds()]);
  }

  async function cancelPrevious() {
    const id = activeJob.current;
    activeJob.current = null;
    if (id) {
      try { await request(`/api/jobs/${encodeURIComponent(id)}/cancel`, jsonOptions({})); }
      catch { /* A late or already-completed job cannot update the new view. */ }
    }
  }

  async function selectDocument(id: string, language = target) {
    const { generation, signal } = beginAction();
    void cancelPrevious();
    setBusy('load'); setError(''); setJob(null); setOriginal(false); setOriginalClosing(false); setMobileSidebar(false);
    try {
      const response = await request<DocumentResponse>(documentPath(id, language), { signal });
      if (generation !== epoch.current) return;
      setDocument(response.document);
      setUnits(response.translations?.targetLanguage === language ? response.translations.units : {});
      remember(response.document);
    } catch (caught) {
      if (!isAborted(caught) && generation === epoch.current) setError(uiError(caught));
    } finally { if (generation === epoch.current) setBusy(null); }
  }

  function clearLocation() {
    const url = new URL(window.location.href);
    url.searchParams.delete('document'); url.searchParams.delete('targetLanguage');
    window.history.replaceState(window.history.state, '', url);
  }

  /** Documents opens the import screen; the library stays in the sidebar. */
  function showImport() {
    beginAction();
    void cancelPrevious();
    setDocument(null); setUnits({}); setJob(null); setOriginal(false); setOriginalClosing(false); setBusy(null);
    setError(''); setMobileSidebar(false);
    clearLocation();
  }

  async function removeDocument(item: DocumentSummary) {
    if (!window.confirm(t('confirmDelete', { name: item.name }))) return;
    const current = document?.id === item.id;
    if (current) { beginAction(); await cancelPrevious(); }
    try {
      await request(`/api/documents/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
    } catch (caught) {
      // Already gone on the server: still remove the stale entry here.
      if (!(caught instanceof Error && /not found/i.test(caught.message))) { setError(uiError(caught)); return; }
    }
    setLibrary((previous) => previous.filter((entry) => entry.id !== item.id));
    writeRecentIds(readRecentIds().filter((id) => id !== item.id));
    if (current) {
      setDocument(null); setUnits({}); setJob(null); setOriginal(false); setOriginalClosing(false); setBusy(null);
      clearLocation();
    }
  }

  async function upload(file?: File) {
    if (!file) return;
    if (!/\.(pdf|txt|md|markdown|html?|docx)$/i.test(file.name)) { setError({ key: 'invalidDocument' }); return; }
    if (file.size > MAX_UPLOAD_BYTES) { setError({ key: 'fileTooLarge' }); return; }
    const { generation, signal } = beginAction();
    void cancelPrevious();
    setBusy('upload'); setError(''); setJob(null); setOriginal(false); setOriginalClosing(false); setMobileSidebar(false);
    try {
      const response = await request<DocumentResponse>('/api/documents', {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
        body: file, signal,
      });
      if (generation !== epoch.current) return;
      setDocument(response.document); setUnits({}); remember(response.document); setMode('bilingual');
      void refreshHealth();
    } catch (caught) {
      if (!isAborted(caught) && generation === epoch.current) setError(uiError(caught));
    } finally {
      if (generation === epoch.current) setBusy(null);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  async function translate() {
    if (!document || busy || isRunning(job)) return;
    const currentDocument = document;
    const currentTarget = target;
    const { generation, signal } = beginAction();
    setError('');
    setJob({ id: '', status: 'queued', completed: 0, total: currentDocument.blocks.filter(isTranslatable).length });
    try {
      const started = await request<{ jobId: string }>(`/api/documents/${encodeURIComponent(currentDocument.id)}/translate`, jsonOptions({ targetLanguage: currentTarget, sourceLanguage: 'auto' }, signal));
      if (generation !== epoch.current) {
        void request(`/api/jobs/${encodeURIComponent(started.jobId)}/cancel`, jsonOptions({})).catch(() => {});
        return;
      }
      activeJob.current = started.jobId;
      let fetched = -1;
      while (!signal.aborted && generation === epoch.current) {
        const next = await request<TranslationJob>(`/api/jobs/${encodeURIComponent(started.jobId)}`, { signal });
        if (generation !== epoch.current) return;
        setJob(next);
        const finished = !['queued', 'running'].includes(next.status);
        // Partial results matter (a failed paragraph must not hide successful ones),
        // but the document is only refetched when progress actually moved.
        if (finished || next.completed !== fetched) {
          fetched = next.completed;
          const response = await request<DocumentResponse>(documentPath(currentDocument.id, currentTarget), { signal });
          if (generation !== epoch.current) return;
          if (response.translations?.targetLanguage === currentTarget) setUnits(response.translations.units);
        }
        if (finished) {
          activeJob.current = null;
          if (next.status === 'failed') setError(next.error ? { raw: next.error } : { key: 'partialTranslationError' });
          break;
        }
        await wait(300, signal);
      }
    } catch (caught) {
      if (!isAborted(caught) && generation === epoch.current) {
        setError(uiError(caught));
        setJob((previous) => previous ? { ...previous, status: 'failed' } : null);
        void cancelPrevious();
      }
    }
  }

  async function stop() {
    const { generation, signal } = beginAction();
    await cancelPrevious();
    if (generation !== epoch.current) return;
    setJob((previous) => previous ? { ...previous, status: 'cancelled' } : null);
    if (document) {
      try {
        const response = await request<DocumentResponse>(documentPath(document.id, target), { signal });
        if (generation === epoch.current && response.translations?.targetLanguage === target) setUnits(response.translations.units);
      } catch { /* Keep the last successful snapshot visible. */ }
    }
  }

  // Stable across renders so memoized blocks skip unrelated updates; reads the
  // current document and language through a ref.
  const latest = useRef({ document, target });
  latest.current = { document, target };
  const saveUnit = useCallback(async (blockId: string, text: string) => {
    const { document: current, target: language } = latest.current;
    if (!current) return;
    const generation = epoch.current;
    await request(`/api/documents/${encodeURIComponent(current.id)}/blocks/${encodeURIComponent(blockId)}`, {
      ...jsonOptions({ text, targetLanguage: language }), method: 'PATCH',
    });
    if (generation === epoch.current) setUnits((previous) => ({ ...previous, [blockId]: text }));
  }, []);

  async function prepareForPrint() {
    setLightbox(null);
    setPrinting(true);
    // Flush layout with `content-visibility: visible` so offscreen lazy figures/tables mount and decode.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const images = Array.from(readerCard.current?.querySelectorAll<HTMLImageElement>('img') ?? []);
    await Promise.all(images.map(img => new Promise<void>(resolve => {
      img.loading = 'eager';
      const finish = () => {
        if (typeof img.decode === 'function') img.decode().catch(() => {}).finally(resolve);
        else resolve();
      };
      if (img.complete && img.naturalWidth > 0) { finish(); return; }
      const timer = window.setTimeout(resolve, 6000);
      const done = () => { window.clearTimeout(timer); finish(); };
      img.addEventListener('load', done, { once: true });
      img.addEventListener('error', () => { window.clearTimeout(timer); resolve(); }, { once: true });
    })));
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  }

  async function exportPdf() {
    if (!document || exporting || printing) return;
    const filename = exportFilename(document.name, target, mode, 'pdf');
    const bridge = desktopReader();
    if (bridge) {
      setExporting(true); setError('');
      try {
        await prepareForPrint();
        await bridge.exportPdf(filename);
      } catch (caught) { setError(uiError(caught)); }
      finally { setPrinting(false); setExporting(false); }
      return;
    }
    const previousTitle = globalThis.document.title;
    try {
      await prepareForPrint();
      globalThis.document.title = filename.replace(/\.pdf$/i, '');
      const restore = () => { globalThis.document.title = previousTitle; setPrinting(false); };
      window.addEventListener('afterprint', restore, { once: true });
      window.print();
      window.setTimeout(restore, 1000);
    } catch (caught) {
      globalThis.document.title = previousTitle;
      setPrinting(false);
      setError(uiError(caught));
    }
  }

  // Intercept Cmd/Ctrl+P inside the Electron desktop app so it uses Skia printToPDF instead of Quartz.
  const exportPdfRef = useRef(exportPdf);
  exportPdfRef.current = exportPdf;
  useEffect(() => {
    if (!desktopReader()) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'p') {
        if (!latest.current.document) return;
        event.preventDefault();
        void exportPdfRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  async function download(format: 'html' | 'md') {
    if (!document) return;
    setExporting(true); setError('');
    try {
      const exportMode = mode === 'translated' ? 'translated' : 'bilingual';
      const response = await fetch(`/api/documents/${encodeURIComponent(document.id)}/export?format=${format}&mode=${exportMode}&targetLanguage=${encodeURIComponent(target)}`);
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw typeof body.error === 'string' ? new Error(body.error) : new LocalizedError('exportError');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = globalThis.document.createElement('a');
      anchor.href = url; anchor.download = exportFilename(document.name, target, exportMode, format);
      globalThis.document.body.append(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (caught) { setError(uiError(caught)); }
    finally { setExporting(false); }
  }

  const frontMatter = useMemo(() => document ? frontMatterRoles(document.blocks) : new Map(), [document]);
  const hasDesktopPdf = Boolean(desktopReader());

  const openSettings = () => { setSettingsOpen(true); setMobileSidebar(false); };
  const translatedCount = document?.blocks.filter((block) => isTranslatable(block) && Object.hasOwn(units, block.id)).length ?? 0;
  const totalCount = document?.blocks.filter(isTranslatable).length ?? 0;
  const running = isRunning(job);
  // Once every block is translated there is nothing left for the button to do.
  const complete = !!document && !document.parsing && totalCount > 0 && translatedCount >= totalCount;
  // The server's progress counts pages still being read, so it never runs ahead and falls back.
  const progress = Math.min(100, Math.round((job?.progress ?? (job?.total ? job.completed / job.total : 0)) * 100));
  const offline = !health && !healthLoading;
  const demo = health?.provider.kind === 'demo';

  return (
    <div className={`app-shell ${collapsed ? 'sidebar-collapsed' : ''}`}>
      <input ref={fileInput} className="visually-hidden" type="file" accept=".pdf,.txt,.md,.markdown,.html,.htm,.docx" aria-label={t('importDocument')} onChange={(event) => void upload(event.target.files?.[0])} />
      {mobileSidebar && <button className="sidebar-scrim" aria-label={t('closeLibrary')} onClick={() => setMobileSidebar(false)} />}
      <aside className={`sidebar ${mobileSidebar ? 'is-open' : ''}`}>
        <div className="sidebar-head">
          <a className="brand" href="/" aria-label={t('home')}><BrandMark size={28} /></a>
          <button ref={collapseButton} className="icon-button sidebar-toggle" aria-label={t('collapseSidebar')} title={t('collapseSidebar')} onClick={() => window.matchMedia(NARROW).matches ? setMobileSidebar(false) : setSidebarCollapsed(true)}><PanelLeft size={20} /></button>
        </div>
        <nav className="nav">
          <button className="nav-item active" aria-current={document || busy ? undefined : 'page'} onClick={showImport}><FileText size={22} /><span>{t('documents')}</span></button>
        </nav>
        <div className="library-heading">
          <span>{t('library')}</span>
          <button className="icon-button" aria-label={t('newDocument')} title={t('newDocument')} onClick={() => fileInput.current?.click()} disabled={busy === 'upload'}><Plus size={18} /></button>
        </div>
        <ul className="library-list">
          {library.map((item) => (
            <li key={item.id} className={`library-item ${document?.id === item.id ? 'selected' : ''}`}>
              <button className="library-open" onClick={() => void selectDocument(item.id)} disabled={busy === 'upload'} aria-current={document?.id === item.id ? 'true' : undefined}>
                <strong>{item.name}</strong>
                <small>{item.format.toUpperCase()}</small>
              </button>
              <button className="icon-button library-delete" aria-label={t('deleteDocument', { name: item.name })} title={t('deleteDocument', { name: item.name })} onClick={() => void removeDocument(item)}><Trash2 size={15} /></button>
            </li>
          ))}
        </ul>
        <ProviderMenu health={health} loading={healthLoading} onChanged={() => void refreshHealth()} onSettings={openSettings} />
      </aside>

      <main className="main-workspace">
        <header className="topbar page-heading">
          <button className="icon-button mobile-menu" aria-label={t('openLibrary')} onClick={() => setMobileSidebar(true)}><MenuIcon size={20} /></button>
          {collapsed && <button ref={expandButton} className="icon-button sidebar-expand" aria-label={t('expandSidebar')} title={t('expandSidebar')} onClick={() => setSidebarCollapsed(false)}><PanelLeft size={20} /></button>}
          {/* The open document's name is the page heading; without one it is the document list. */}
          <h1 title={document?.name}>{document ? document.name : t('documents')}</h1>
          <div className="topbar-right">
            <button type="button" role="switch" className="switch" aria-checked={theme === 'dark'} aria-label={t('darkMode')} title={t(theme === 'dark' ? 'toLightMode' : 'toDarkMode')} onClick={toggleTheme}><span className={`switch-knob ${theme === 'dark' ? '' : 'end'}`}><ThemeGlyph dark={theme === 'dark'} /></span></button>
            <button type="button" role="switch" className="switch" data-testid="ui-language" aria-checked={locale === 'zh'} aria-label={t('chineseInterface')} title={t('switchLanguage')} onClick={() => setLocale(locale === 'zh' ? 'en' : 'zh')}><span className={`switch-knob ${locale === 'zh' ? '' : 'end'}`} lang={locale === 'zh' ? 'zh-CN' : 'en'}>{locale === 'zh' ? '中' : 'EN'}</span></button>
          </div>
        </header>

        <div className="workspace-content">
          {offline && <div className="message warning"><AlertCircle size={18} /><span>{t('serverOfflineTitle')}</span><button className="text-button" onClick={() => void refreshHealth()}><RefreshCw size={14} />{t('reconnect')}</button></div>}
          {demo && <div className="message warning"><AlertCircle size={18} /><span>{t('demoTitle')}</span><button className="text-button" onClick={openSettings}>{t('setupProvider')}</button></div>}
          {error && <div className="message error" role="alert"><AlertCircle size={18} /><span>{showMessage(error, t)}</span><button className="icon-button" aria-label={t('dismissError')} onClick={() => setError('')}><X size={16} /></button></div>}

          {!document && !busy ? (
            <section className={`dropzone ${dragging ? 'dragging' : ''}`} onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }} onDrop={(event) => { event.preventDefault(); setDragging(false); void upload(event.dataTransfer.files[0]); }}>
              <Upload size={28} strokeWidth={1.6} aria-hidden="true" />
              <h2>{dragging ? t('dropHere') : t('dropDocument')}</h2>
              <button className="button primary" onClick={() => fileInput.current?.click()}>{t('chooseDocument')}</button>
            </section>
          ) : busy ? (
            <section className="loading-card" role="status"><LoaderCircle className="spin" size={28} /><span>{busy === 'upload' ? t('preparingDocument') : t('openingDocument')}</span></section>
          ) : document && (
            <section ref={readerCard} className="reader-card">
              <div className="translation-toolbar">
                <div className="language-group">
                  <select aria-label={t('targetLanguage')} value={target} disabled={!!busy || running} onChange={(event) => { const next = event.target.value; setTarget(next); setUnits({}); void selectDocument(document.id, next); }}>
                    {!LANGUAGES.some(([code]) => code === target) && <option value={target}>{target}</option>}
                    {LANGUAGES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                  </select>
                  <Segmented label={t('readingMode')} value={mode} onChange={setMode} options={[['bilingual', t('bilingual')], ['translated', t('translation')], ['source', t('source')]]} />
                </div>
                <div className="toolbar-actions">
                  {document.format.toLowerCase() === 'pdf' && <button className={`icon-button original-toggle ${original && !originalClosing ? 'selected' : ''}`} aria-pressed={original && !originalClosing} aria-label={t('originalPdf')} title={t('originalPdf')} onClick={toggleOriginal}><Columns2 size={17} /></button>}
                  <Menu className="download-menu" label={t('download')} title={t('download')} disabled={exporting || running || translatedCount === 0} button={() => exporting ? <LoaderCircle className="spin" size={17} /> : <ArrowDownToLine size={17} />}>
                    {(close) => <>
                      {hasDesktopPdf && <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); void exportPdf(); }}><span className="menu-label"><span>PDF</span></span></button>}
                      {(['md', 'html'] as const).map(format => <button key={format} type="button" role="menuitem" className="menu-item" onClick={() => { close(); void download(format); }}><span className="menu-label"><span>{format === 'md' ? 'Markdown' : 'HTML'}</span></span></button>)}
                    </>}
                  </Menu>
                  <button className="icon-button" disabled={running || exporting} aria-label={t('pdfPrint')} title={t('pdfPrint')} onClick={() => void exportPdf()}><Printer size={17} /></button>
                  {globalThis.document.fullscreenEnabled && <button className="icon-button" aria-label={t(fullscreen ? 'exitFullScreen' : 'fullScreen')} title={t(fullscreen ? 'exitFullScreen' : 'fullScreen')} onClick={() => void toggleFullscreen()}>{fullscreen ? <Minimize size={17} /> : <Maximize size={17} />}</button>}
                  {running
                    ? <button className="button primary" onClick={() => void stop()}>{t('stop')}</button>
                    : !complete && <button className="button primary" onClick={() => void translate()} disabled={offline || !health?.provider.configured || totalCount === 0}>{translatedCount > 0 ? t('translateAgain') : t('translateDocument')}</button>}
                </div>
              </div>
              {running && <div className="translation-progress" role="status" aria-label={t('translatingTo', { language: languageName(target) })}><div className="progress-track"><div style={{ width: `${progress}%` }} /></div><span>{job?.completed ?? 0} / {job?.total ?? totalCount}</span></div>}
              <div className={`reading-layout ${original && !originalClosing ? 'with-original' : ''}`}>
                {original && <div className={`original-preview ${originalClosing ? 'closing' : ''}`}><iframe title={t('originalTitle', { name: document.name })} src={`/api/documents/${encodeURIComponent(document.id)}/source`} /></div>}
                <article className={`paper mode-${mode}${frontMatter.size ? ' has-front-matter' : ''}${printing ? ' printing' : ''}`} lang={mode === 'translated' ? target : 'und'}>
                  <div className="print-title"><h1>{document.name}</h1><p>{languageName(target)}</p></div>
                  {document.blocks.length === 0 ? <div className="no-text"><h3>{t('noReadableText')}</h3><p>{t('needsOcr')}</p></div> : document.blocks.map((block, index) => <ReadingBlock key={block.id} documentId={document.id} block={block} translation={units[block.id]} mode={mode} language={target} index={index} editable={!running} frontMatter={frontMatter.get(index)} onSave={saveUnit} onZoom={openLightbox} />)}
                </article>
              </div>
              {lightbox && <ImageLightbox image={lightbox} onClose={closeLightbox} />}
            </section>
          )}
        </div>
      </main>

      {settingsOpen && <ReaderPanel target={target} onClose={() => setSettingsOpen(false)} onProviderChanged={() => void refreshHealth()} />}
    </div>
  );
}

function App() {
  return <I18nProvider><ReaderApp /></I18nProvider>;
}

export default App;
