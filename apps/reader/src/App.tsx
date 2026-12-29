import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle, ArrowDownToLine, BookOpen, ChevronLeft, ChevronRight, Columns2, FileText, List,
  LoaderCircle, Maximize, Minimize, Menu as MenuIcon, PanelLeft, Plus, Printer, RefreshCw, Trash2, Upload, X,
} from 'lucide-react';
import {
  type ChapterProgress, type DocumentResponse, type DocumentSummary, type Health, type ReadingDocument,
  type TranslationJob, MAX_UPLOAD_BYTES, isAborted, jsonOptions, readRecentIds,
  request, wait, writeRecentIds,
} from './api';
import { BookToc } from './book-toc';
import { BrandMark } from './brand-mark';
import { ThemeGlyph, useTheme } from './theme';
import { I18nProvider, LocalizedError, type UiMessage, showMessage, uiError, useI18n } from './i18n';
import { readReaderLink } from './reader-links';
import { Menu } from './menu';
import { ProviderMenu } from './provider-menu';
import { ReaderPanel, preloadSettings } from './reader-panel';
import { Segmented } from './segmented';
import { type Mode, ReadingBlock } from './reading-block';
import { chapterProgress, isBookDocument, isTranslatable } from '@oit/core/document';

type WorkspaceSection = 'documents' | 'books';

const LANGUAGES = [
  ['zh-Hans', '简体中文'], ['zh-Hant', '繁體中文'], ['en', 'English'], ['ja', '日本語'],
  ['ko', '한국어'], ['es', 'Español'], ['fr', 'Français'], ['de', 'Deutsch'],
  ['pt', 'Português'], ['it', 'Italiano'], ['ar', 'العربية'], ['hi', 'हिन्दी'],
] as const;

const languageName = (value: string) => LANGUAGES.find(([code]) => code === value)?.[1] ?? value;
const isRunning = (job: TranslationJob | null) => !!job && ['queued', 'running'].includes(job.status);
const isBookSummary = (item: Pick<DocumentSummary, 'kind' | 'format'>) => item.kind === 'book' || item.format.toLowerCase() === 'epub';
const summarize = ({ id, name, format, kind, pageCount, chapters, blocks, createdAt }: ReadingDocument, totalBlocks?: number): DocumentSummary => ({
  id, name, format,
  ...(kind ? { kind } : {}),
  ...(pageCount !== undefined ? { pageCount } : {}),
  ...(chapters?.length ? { chapterCount: chapters.length } : {}),
  blockCount: totalBlocks ?? blocks.length,
  createdAt,
});
const documentPath = (id: string, language: string, chapterId?: string) =>
  `/api/documents/${encodeURIComponent(id)}?targetLanguage=${encodeURIComponent(language)}${chapterId ? `&chapterId=${encodeURIComponent(chapterId)}` : ''}`;
const chapterParsePath = (id: string, chapterId: string, language: string) =>
  `/api/documents/${encodeURIComponent(id)}/chapters/${encodeURIComponent(chapterId)}/parse?targetLanguage=${encodeURIComponent(language)}`;
const SIDEBAR_KEY = 'oit.sidebar-collapsed.v1';
const readCollapsed = () => { try { return localStorage.getItem(SIDEBAR_KEY) === '1'; } catch { return false; } };
/** Up to this width the sidebar is a drawer opened from the top bar rather than a column. */
const NARROW = '(max-width: 1000px)';

function ReaderApp() {
  const { locale, setLocale, t } = useI18n();
  const { theme, toggle: toggleTheme } = useTheme();
  const [initialLink] = useState(() => readReaderLink(window.location.search));
  const [section, setSection] = useState<WorkspaceSection>('documents');
  const [health, setHealth] = useState<Health | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [library, setLibrary] = useState<DocumentSummary[]>([]);
  const [document, setDocument] = useState<ReadingDocument | null>(null);
  const [units, setUnits] = useState<Record<string, string>>({});
  const [activeChapterId, setActiveChapterId] = useState<string>('');
  const [chapterStats, setChapterStats] = useState<Record<string, ChapterProgress>>({});
  const [tocOpen, setTocOpen] = useState(false);
  const [target, setTarget] = useState(initialLink.targetLanguage);
  const [mode, setMode] = useState<Mode>('bilingual');
  const [busy, setBusy] = useState<'upload' | 'load' | null>(null);
  const [chapterLoading, setChapterLoading] = useState<'load' | 'parse' | null>(null);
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
  const [fullscreen, setFullscreen] = useState(false);
  const readerCard = useRef<HTMLElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const epoch = useRef(0);
  const actionController = useRef<AbortController | null>(null);
  const chapterController = useRef<AbortController | null>(null);
  const activeJob = useRef<string | null>(null);
  const activeChapterRef = useRef<string>('');
  activeChapterRef.current = activeChapterId;

  const beginAction = useCallback(() => {
    actionController.current?.abort();
    chapterController.current?.abort();
    setChapterLoading(null);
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

  const parseDeferredChapter = useCallback(async (id: string, chapterId: string, language: string) => {
    chapterController.current?.abort();
    const controller = new AbortController();
    chapterController.current = controller;
    setChapterLoading('parse');
    setError('');
    try {
      const response = await request<DocumentResponse>(chapterParsePath(id, chapterId, language), { method: 'POST', signal: controller.signal });
      if (controller.signal.aborted) return;
      setDocument(current => current?.id === id ? response.document : current);
      setUnits(response.translations?.targetLanguage === language ? response.translations.units : {});
      if (response.chapterProgress) setChapterStats(response.chapterProgress);
      setLibrary(items => items.map(item => item.id === id ? summarize(response.document, response.totalBlocks) : item));
    } catch (caught) {
      if (!isAborted(caught)) setError(uiError(caught));
    } finally {
      if (!controller.signal.aborted) setChapterLoading(null);
    }
  }, []);

  const applyLoadedDocument = useCallback((response: DocumentResponse, language: string, autoToc = true) => {
    const doc = response.document;
    const book = isBookDocument(doc);
    setSection(book ? 'books' : 'documents');
    setDocument(doc);
    setUnits(response.translations?.targetLanguage === language ? response.translations.units : {});
    setChapterStats(response.chapterProgress ?? (doc.chapters?.length ? chapterProgress(doc.blocks, doc.chapters, response.translations?.units ?? {}) : {}));
    const chosenChapter = response.chapterId ?? (doc.chapters?.length ? doc.chapters[0]!.id : '');
    setActiveChapterId(chosenChapter);
    if (autoToc) setTocOpen((doc.chapters?.length ?? 0) >= 2 && window.innerWidth > 1100);
    const chosen = doc.chapters?.find(chapter => chapter.id === chosenChapter);
    if (chosen?.parsed === false) void parseDeferredChapter(doc.id, chosen.id, language);
  }, [parseDeferredChapter]);

  const fetchDocumentView = useCallback(async (id: string, language: string, signal: AbortSignal, preferredChapter?: string): Promise<DocumentResponse> => {
    if (preferredChapter) {
      try { return await request<DocumentResponse>(documentPath(id, language, preferredChapter), { signal }); }
      catch (caught) {
        if (isAborted(caught) || !(caught instanceof Error && /chapter not found/i.test(caught.message))) throw caught;
      }
    }
    return request<DocumentResponse>(documentPath(id, language), { signal });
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
          const summary = documents.find(item => item.id === id);
          const initialChapter = initialLink.chapterId ?? ((summary?.chapterCount ?? 0) >= 2 ? 'ch-1' : undefined);
          const response = await fetchDocumentView(id, initialLink.targetLanguage, controller.signal, initialChapter);
          if (controller.signal.aborted || generation !== epoch.current) return;
          applyLoadedDocument(response, initialLink.targetLanguage);
          writeRecentIds([id, ...readRecentIds()]);
        } catch {
          if (controller.signal.aborted || generation !== epoch.current) return;
          if (requested) setError({ key: 'documentLinkUnavailable' });
        }
      }
      setBusy(null);
    })();
    return () => { controller.abort(); actionController.current?.abort(); chapterController.current?.abort(); };
  }, [initialLink, refreshHealth, fetchDocumentView, applyLoadedDocument]);

  useEffect(() => {
    if (!document) return;
    const url = new URL(window.location.href);
    url.searchParams.set('document', document.id);
    url.searchParams.set('targetLanguage', target);
    if (activeChapterId && (document.chapters?.length ?? 0) >= 2) url.searchParams.set('chapter', activeChapterId);
    else url.searchParams.delete('chapter');
    window.history.replaceState(window.history.state, '', url);
  }, [document?.id, document?.chapters?.length, target, activeChapterId]);

  // A long PDF arrives a few pages at a time: poll until every page is in. Blocks
  // that did not change keep their objects, so memoized blocks do not re-render.
  const [pollRetry, setPollRetry] = useState(0);
  useEffect(() => {
    if (!document?.parsing) return;
    const id = document.id;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const chapterParam = (document.chapters?.length ?? 0) >= 2 && activeChapterRef.current ? activeChapterRef.current : undefined;
        const response = await fetchDocumentView(id, target, controller.signal, chapterParam);
        const next = response.document;
        setDocument(current => {
          if (current?.id !== id) return current;
          const previous = new Map(current.blocks.map(block => [block.id, block]));
          return { ...next, blocks: next.blocks.map(block => { const old = previous.get(block.id); return old && JSON.stringify(old) === JSON.stringify(block) ? old : block; }) };
        });
        if (response.chapterProgress) setChapterStats(response.chapterProgress);
        if (!activeChapterRef.current && next.chapters?.length) setActiveChapterId(next.chapters[0]!.id);
        if (!next.parsing) setLibrary(items => items.map(item => item.id === id ? summarize(next, response.totalBlocks) : item));
      } catch (caught) { if (!isAborted(caught)) setPollRetry(count => count + 1); }
    }, 600);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [document, target, pollRetry, fetchDocumentView]);

  useEffect(() => {
    const idle = window.requestIdleCallback?.(preloadSettings, { timeout: 3000 }) ?? window.setTimeout(preloadSettings, 1500);
    return () => { if (window.cancelIdleCallback) window.cancelIdleCallback(idle); else window.clearTimeout(idle); };
  }, []);

  useEffect(() => {
    const headingTitle = document ? (document.metadata?.title || document.name) : section === 'books' ? t('books') : t('documents');
    globalThis.document.title = document ? `${headingTitle} - ${t('appName')}` : t('appName');
  }, [document, section, t]);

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

  function remember(next: ReadingDocument, totalBlocks?: number) {
    setLibrary((previous) => previous.some((item) => item.id === next.id)
      ? previous.map(item => item.id === next.id ? summarize(next, totalBlocks) : item)
      : [summarize(next, totalBlocks), ...previous]);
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

  async function selectDocument(id: string, language = target, preferredChapter?: string) {
    const { generation, signal } = beginAction();
    void cancelPrevious();
    setBusy('load'); setError(''); setJob(null); setOriginal(false); setOriginalClosing(false); setMobileSidebar(false);
    try {
      const summary = library.find(item => item.id === id);
      const chapterToLoad = preferredChapter ?? ((summary?.chapterCount ?? 0) >= 2 ? 'ch-1' : undefined);
      const response = await fetchDocumentView(id, language, signal, chapterToLoad);
      if (generation !== epoch.current) return;
      applyLoadedDocument(response, language);
      remember(response.document, response.totalBlocks);
    } catch (caught) {
      if (!isAborted(caught) && generation === epoch.current) setError(uiError(caught));
    } finally { if (generation === epoch.current) setBusy(null); }
  }

  /** Switches chapters without cancelling a whole-book translation that may be running. */
  async function selectChapter(chapterId: string) {
    if (!document || chapterId === activeChapterId) return;
    const chosen = document.chapters?.find(chapter => chapter.id === chapterId);
    const needsParse = chosen?.parsed === false;
    chapterController.current?.abort();
    const controller = new AbortController();
    chapterController.current = controller;
    const currentId = document.id;
    const currentTarget = target;
    setActiveChapterId(chapterId);
    setChapterLoading(needsParse ? 'parse' : 'load');
    setError('');
    if (window.matchMedia(NARROW).matches) setTocOpen(false);
    try {
      const response = needsParse
        ? await request<DocumentResponse>(chapterParsePath(currentId, chapterId, currentTarget), { method: 'POST', signal: controller.signal })
        : await request<DocumentResponse>(documentPath(currentId, currentTarget, chapterId), { signal: controller.signal });
      if (controller.signal.aborted) return;
      setDocument(response.document);
      setUnits(response.translations?.targetLanguage === currentTarget ? response.translations.units : {});
      if (response.chapterProgress) setChapterStats(response.chapterProgress);
      if (needsParse) setLibrary(items => items.map(item => item.id === currentId ? summarize(response.document, response.totalBlocks) : item));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (caught) {
      if (!isAborted(caught)) setError(uiError(caught));
    } finally {
      if (!controller.signal.aborted) setChapterLoading(null);
    }
  }

  function clearLocation() {
    const url = new URL(window.location.href);
    url.searchParams.delete('document'); url.searchParams.delete('targetLanguage'); url.searchParams.delete('chapter');
    window.history.replaceState(window.history.state, '', url);
  }

  /** Documents or Books opens the corresponding import screen; the library stays in the sidebar. */
  function showImport(nextSection: WorkspaceSection = section) {
    beginAction();
    void cancelPrevious();
    setSection(nextSection);
    setDocument(null); setUnits({}); setActiveChapterId(''); setChapterStats({}); setTocOpen(false);
    setJob(null); setOriginal(false); setOriginalClosing(false); setBusy(null);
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
      setDocument(null); setUnits({}); setActiveChapterId(''); setChapterStats({}); setTocOpen(false);
      setJob(null); setOriginal(false); setOriginalClosing(false); setBusy(null);
      clearLocation();
    }
  }

  async function upload(file?: File, uploadSection: WorkspaceSection = section) {
    if (!file) return;
    if (!/\.(pdf|epub|txt|md|markdown|html?|docx)$/i.test(file.name)) { setError({ key: 'invalidDocument' }); return; }
    if (file.size > MAX_UPLOAD_BYTES) { setError({ key: 'fileTooLarge' }); return; }
    const asBook = uploadSection === 'books' || /\.epub$/i.test(file.name);
    const { generation, signal } = beginAction();
    void cancelPrevious();
    if (asBook) setSection('books');
    setBusy('upload'); setError(''); setJob(null); setOriginal(false); setOriginalClosing(false); setMobileSidebar(false);
    try {
      const response = await request<DocumentResponse>('/api/documents', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name),
          ...(asBook ? { 'X-Document-Kind': 'book' } : {}),
        },
        body: file, signal,
      });
      if (generation !== epoch.current) return;
      const fullDoc = response.document;
      const totalBlocks = fullDoc.blocks.length;
      if (fullDoc.chapters && fullDoc.chapters.length >= 2) {
        const first = fullDoc.chapters[0]!;
        const initialStats = chapterProgress(fullDoc.blocks, fullDoc.chapters, {});
        const sliced: ReadingDocument = { ...fullDoc, blocks: fullDoc.blocks.slice(first.startBlock, first.endBlock) };
        applyLoadedDocument({ document: sliced, chapterId: first.id, totalBlocks, chapterProgress: initialStats }, target);
      } else {
        applyLoadedDocument(response, target);
      }
      remember(fullDoc, totalBlocks);
      setMode('bilingual');
      void refreshHealth();
    } catch (caught) {
      if (!isAborted(caught) && generation === epoch.current) setError(uiError(caught));
    } finally {
      if (generation === epoch.current) setBusy(null);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  async function translate(options: { chapterId?: string; resume?: boolean } = {}) {
    if (!document || busy || isRunning(job)) return;
    const currentDocument = document;
    const currentTarget = target;
    const { generation, signal } = beginAction();
    setError('');
    const scopeTotal = options.chapterId
      ? (chapterStats[options.chapterId]?.total ?? currentDocument.blocks.filter(isTranslatable).length)
      : (currentDocument.chapters?.length
        ? Object.values(chapterStats).reduce((sum, stat) => sum + stat.total, 0) || currentDocument.blocks.filter(isTranslatable).length
        : currentDocument.blocks.filter(isTranslatable).length);
    setJob({ id: '', status: 'queued', completed: 0, total: scopeTotal, ...(options.chapterId ? { chapterId: options.chapterId } : {}) });
    try {
      const started = await request<{ jobId: string }>(
        `/api/documents/${encodeURIComponent(currentDocument.id)}/translate`,
        jsonOptions({
          targetLanguage: currentTarget,
          sourceLanguage: 'auto',
          ...(options.chapterId ? { chapterId: options.chapterId } : {}),
          ...(options.resume ? { resume: true } : {}),
        }, signal),
      );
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
        // but the active view is only refetched when progress actually moved.
        if (finished || next.completed !== fetched) {
          fetched = next.completed;
          const chapterParam = (currentDocument.chapters?.length ?? 0) >= 2 && activeChapterRef.current ? activeChapterRef.current : undefined;
          const response = await fetchDocumentView(currentDocument.id, currentTarget, signal, chapterParam);
          if (generation !== epoch.current) return;
          setDocument(current => {
            if (current?.id !== currentDocument.id) return current;
            const previous = new Map(current.blocks.map(block => [block.id, block]));
            return { ...response.document, blocks: response.document.blocks.map(block => { const old = previous.get(block.id); return old && JSON.stringify(old) === JSON.stringify(block) ? old : block; }) };
          });
          if (response.translations?.targetLanguage === currentTarget) setUnits(response.translations.units);
          if (response.chapterProgress) setChapterStats(response.chapterProgress);
          setChapterLoading(null);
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
        const chapterParam = (document.chapters?.length ?? 0) >= 2 && activeChapterRef.current ? activeChapterRef.current : undefined;
        const response = await fetchDocumentView(document.id, target, signal, chapterParam);
        if (generation === epoch.current) {
          if (response.translations?.targetLanguage === target) setUnits(response.translations.units);
          if (response.chapterProgress) setChapterStats(response.chapterProgress);
        }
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

  const book = !!document && isBookDocument(document);
  const chapters = document?.chapters ?? [];
  const multiChapter = chapters.length >= 2;
  const activeChapterIndex = multiChapter ? Math.max(0, chapters.findIndex(chapter => chapter.id === activeChapterId)) : -1;
  const activeChapter = activeChapterIndex >= 0 ? chapters[activeChapterIndex] : undefined;
  const previousChapter = activeChapterIndex > 0 ? chapters[activeChapterIndex - 1] : undefined;
  const nextChapter = activeChapterIndex >= 0 && activeChapterIndex + 1 < chapters.length ? chapters[activeChapterIndex + 1] : undefined;

  async function download(format: 'epub' | 'html' | 'md') {
    if (!document) return;
    setExporting(true); setError('');
    try {
      const partial = book ? '&allowPartial=true' : '';
      const response = await fetch(`/api/documents/${encodeURIComponent(document.id)}/export?format=${format}&mode=${mode === 'translated' ? 'translated' : 'bilingual'}&targetLanguage=${encodeURIComponent(target)}${partial}`);
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw typeof body.error === 'string' ? new Error(body.error) : new LocalizedError('exportError');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = globalThis.document.createElement('a');
      anchor.href = url; anchor.download = `${document.name.replace(/\.[^.]+$/, '')}-${target}.${format}`;
      globalThis.document.body.append(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (caught) { setError(uiError(caught)); }
    finally { setExporting(false); }
  }

  const openSettings = () => { setSettingsOpen(true); setMobileSidebar(false); };
  const translatedCount = document?.blocks.filter((block) => isTranslatable(block) && Object.hasOwn(units, block.id)).length ?? 0;
  const totalCount = document?.blocks.filter(isTranslatable).length ?? 0;
  const bookTotals = multiChapter
    ? chapters.reduce((acc, chapter) => {
      const stat = chapterStats[chapter.id];
      if (stat) { acc.done += stat.translated; acc.total += stat.total; }
      return acc;
    }, { done: 0, total: 0 })
    : { done: translatedCount, total: totalCount };
  const chapterStat = activeChapter ? (chapterStats[activeChapter.id] ?? { translated: translatedCount, total: totalCount }) : { translated: translatedCount, total: totalCount };
  const hasDeferredChapters = chapters.some(chapter => chapter.parsed === false);
  const activeChapterDeferred = activeChapter?.parsed === false;
  const chapterComplete = !!document && !document.parsing && !activeChapterDeferred && chapterStat.total > 0 && chapterStat.translated >= chapterStat.total;
  const bookComplete = !!document && !document.parsing && !hasDeferredChapters && bookTotals.total > 0 && bookTotals.done >= bookTotals.total;
  const running = isRunning(job);
  // Once every block is translated there is nothing left for the button to do.
  const complete = multiChapter ? bookComplete : (!!document && !document.parsing && totalCount > 0 && translatedCount >= totalCount);
  const canDownload = book ? bookTotals.done > 0 : translatedCount > 0;
  // The server's progress counts pages still being read, so it never runs ahead and falls back.
  const progress = Math.min(100, Math.round((job?.progress ?? (job?.total ? job.completed / job.total : 0)) * 100));
  const offline = !health && !healthLoading;
  const demo = health?.provider.kind === 'demo';
  const visibleLibrary = library.filter(item => section === 'books' ? isBookSummary(item) : !isBookSummary(item));
  const downloadFormats: ReadonlyArray<'epub' | 'md' | 'html'> = book ? ['epub', 'md', 'html'] : ['md', 'html'];
  const originalSrc = document
    ? `/api/documents/${encodeURIComponent(document.id)}/source${activeChapter?.startPage ? `#page=${activeChapter.startPage}` : ''}`
    : '';
  const headingText = document ? (book && document.metadata?.title ? document.metadata.title : document.name) : section === 'books' ? t('books') : t('documents');

  return (
    <div className={`app-shell ${collapsed ? 'sidebar-collapsed' : ''}`}>
      <input
        ref={fileInput}
        className="visually-hidden"
        type="file"
        accept=".pdf,.epub,.txt,.md,.markdown,.html,.htm,.docx"
        aria-label={section === 'books' ? t('importBook') : t('importDocument')}
        onChange={(event) => void upload(event.target.files?.[0], section)}
      />
      {mobileSidebar && <button className="sidebar-scrim" aria-label={t('closeLibrary')} onClick={() => setMobileSidebar(false)} />}
      <aside className={`sidebar ${mobileSidebar ? 'is-open' : ''}`}>
        <div className="sidebar-head">
          <a className="brand" href="/" aria-label={t('home')}><BrandMark size={28} /></a>
          <button ref={collapseButton} className="icon-button sidebar-toggle" aria-label={t('collapseSidebar')} title={t('collapseSidebar')} onClick={() => window.matchMedia(NARROW).matches ? setMobileSidebar(false) : setSidebarCollapsed(true)}><PanelLeft size={20} /></button>
        </div>
        <nav className="nav">
          <button className={`nav-item ${section === 'documents' ? 'active' : ''}`} aria-current={section === 'documents' && !document && !busy ? 'page' : undefined} onClick={() => showImport('documents')}><FileText size={22} /><span>{t('documents')}</span></button>
          <button className={`nav-item ${section === 'books' ? 'active' : ''}`} aria-current={section === 'books' && !document && !busy ? 'page' : undefined} onClick={() => showImport('books')}><BookOpen size={22} /><span>{t('books')}</span></button>
        </nav>
        <div className="library-heading">
          <span>{section === 'books' ? t('booksLibrary') : t('library')}</span>
          <button className="icon-button" aria-label={section === 'books' ? t('newBook') : t('newDocument')} title={section === 'books' ? t('newBook') : t('newDocument')} onClick={() => fileInput.current?.click()} disabled={busy === 'upload'}><Plus size={18} /></button>
        </div>
        <ul className="library-list">
          {visibleLibrary.map((item) => (
            <li key={item.id} className={`library-item ${document?.id === item.id ? 'selected' : ''}`}>
              <button className="library-open" onClick={() => void selectDocument(item.id)} disabled={busy === 'upload'} aria-current={document?.id === item.id ? 'true' : undefined}>
                <strong>{item.name}</strong>
                <small>{section === 'books' && item.chapterCount ? `${item.format.toUpperCase()} · ${t('chaptersCount', { count: item.chapterCount })}` : item.format.toUpperCase()}</small>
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
          {/* The open document's name is the page heading; without one it is the active section. */}
          <h1 title={headingText}>{headingText}</h1>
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
            <section className={`dropzone ${dragging ? 'dragging' : ''}`} onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }} onDrop={(event) => { event.preventDefault(); setDragging(false); void upload(event.dataTransfer.files[0], section); }}>
              {section === 'books' ? <BookOpen size={28} strokeWidth={1.6} aria-hidden="true" /> : <Upload size={28} strokeWidth={1.6} aria-hidden="true" />}
              <h2>{dragging ? t('dropHere') : section === 'books' ? t('dropBook') : t('dropDocument')}</h2>
              {section === 'books' && <p className="dropzone-hint">{t('dropBookHint')}</p>}
              <button className="button primary" onClick={() => fileInput.current?.click()}>{section === 'books' ? t('chooseBook') : t('chooseDocument')}</button>
            </section>
          ) : busy ? (
            <section className="loading-card" role="status"><LoaderCircle className="spin" size={28} /><span>{busy === 'upload' ? (section === 'books' ? t('preparingBook') : t('preparingDocument')) : (section === 'books' ? t('openingBook') : t('openingDocument'))}</span></section>
          ) : document && (
            <section ref={readerCard} className="reader-card">
              <div className="translation-toolbar">
                <div className="language-group">
                  {multiChapter && (
                    <button
                      className={`icon-button ${tocOpen ? 'selected' : ''}`}
                      aria-pressed={tocOpen}
                      aria-label={t('contents')}
                      title={t('contents')}
                      onClick={() => setTocOpen(open => !open)}
                    >
                      <List size={18} />
                    </button>
                  )}
                  <select aria-label={t('targetLanguage')} value={target} disabled={!!busy || running} onChange={(event) => { const next = event.target.value; setTarget(next); setUnits({}); void selectDocument(document.id, next, activeChapterId || undefined); }}>
                    {!LANGUAGES.some(([code]) => code === target) && <option value={target}>{target}</option>}
                    {LANGUAGES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                  </select>
                  <Segmented label={t('readingMode')} value={mode} onChange={setMode} options={[['bilingual', t('bilingual')], ['translated', t('translation')], ['source', t('source')]]} />
                </div>
                <div className="toolbar-actions">
                  {document.format.toLowerCase() === 'pdf' && <button className={`icon-button original-toggle ${original && !originalClosing ? 'selected' : ''}`} aria-pressed={original && !originalClosing} aria-label={t('originalPdf')} title={t('originalPdf')} onClick={toggleOriginal}><Columns2 size={17} /></button>}
                  <Menu className="download-menu" label={t('download')} title={t('download')} disabled={exporting || running || !canDownload} button={() => exporting ? <LoaderCircle className="spin" size={17} /> : <ArrowDownToLine size={17} />}>
                    {(close) => downloadFormats.map(format => (
                      <button key={format} type="button" role="menuitem" className="menu-item" onClick={() => { close(); void download(format); }}>
                        <span className="menu-label"><span>{format === 'epub' ? 'EPUB' : format === 'md' ? 'Markdown' : 'HTML'}</span></span>
                      </button>
                    ))}
                  </Menu>
                  <button className="icon-button" disabled={running} aria-label={t('pdfPrint')} title={t('pdfPrint')} onClick={() => window.print()}><Printer size={17} /></button>
                  {globalThis.document.fullscreenEnabled && <button className="icon-button" aria-label={t(fullscreen ? 'exitFullScreen' : 'fullScreen')} title={t(fullscreen ? 'exitFullScreen' : 'fullScreen')} onClick={() => void toggleFullscreen()}>{fullscreen ? <Minimize size={17} /> : <Maximize size={17} />}</button>}
                  {running ? (
                    <button className="button primary" onClick={() => void stop()}>{t('stop')}</button>
                  ) : multiChapter ? (
                    <>
                      {!chapterComplete && activeChapter && (
                        <button
                          className="button primary"
                          onClick={() => void translate({ chapterId: activeChapter.id, resume: true })}
                          disabled={offline || !health?.provider.configured || (!activeChapterDeferred && chapterStat.total === 0)}
                        >
                          {chapterStat.translated > 0 ? t('continueChapter') : t('translateChapter')}
                        </button>
                      )}
                      {!bookComplete && (
                        <button
                          className={`button ${chapterComplete ? 'primary' : 'outline'}`}
                          onClick={() => void translate({ resume: true })}
                          disabled={offline || !health?.provider.configured || (!hasDeferredChapters && bookTotals.total === 0)}
                        >
                          {bookTotals.done > 0 ? t('continueBook') : t('translateBook')}
                        </button>
                      )}
                    </>
                  ) : !complete && (
                    <button
                      className="button primary"
                      onClick={() => void translate(book ? { resume: true } : {})}
                      disabled={offline || !health?.provider.configured || totalCount === 0}
                    >
                      {book ? (translatedCount > 0 ? t('continueBook') : t('translateBook')) : (translatedCount > 0 ? t('translateAgain') : t('translateDocument'))}
                    </button>
                  )}
                </div>
              </div>
              {running && (
                <div className="translation-progress" role="status" aria-label={t('translatingTo', { language: languageName(target) })}>
                  <div className="progress-track"><div style={{ width: `${progress}%` }} /></div>
                  <span>{(job?.total ?? 0) === 0 && (activeChapterDeferred || hasDeferredChapters) ? t('parsingChapter') : `${job?.completed ?? 0} / ${job?.total ?? totalCount}`}</span>
                </div>
              )}
              <div className={`reading-layout ${original && !originalClosing ? 'with-original' : ''} ${tocOpen && multiChapter ? 'with-toc' : ''}`}>
                {tocOpen && multiChapter && (
                  <>
                    <button className="toc-scrim" aria-label={t('closeContents')} onClick={() => setTocOpen(false)} />
                    <BookToc
                      documentId={document.id}
                      name={document.name}
                      metadata={document.metadata}
                      chapters={chapters}
                      activeChapterId={activeChapterId}
                      progress={chapterStats}
                      parsing={document.parsing}
                      onSelect={(id) => void selectChapter(id)}
                      onClose={() => setTocOpen(false)}
                    />
                  </>
                )}
                {original && <div className={`original-preview ${originalClosing ? 'closing' : ''}`}><iframe title={t('originalTitle', { name: document.name })} src={originalSrc} /></div>}
                <article className={`paper mode-${mode}`} lang={mode === 'translated' ? target : 'und'}>
                  <div className="print-title"><h1>{headingText}</h1><p>{languageName(target)}</p></div>
                  {multiChapter && activeChapter && (
                    <div className="chapter-banner">
                      <span className="chapter-banner-title">{activeChapter.title}</span>
                      {activeChapter.startPage !== undefined && (
                        <span className="chapter-banner-pages">
                          {activeChapter.endPage && activeChapter.endPage > activeChapter.startPage
                            ? `${t('pageShort', { page: activeChapter.startPage })}–${activeChapter.endPage}`
                            : t('pageShort', { page: activeChapter.startPage })}
                        </span>
                      )}
                    </div>
                  )}
                  {chapterLoading || (running && activeChapterDeferred && document.blocks.length === 0) ? (
                    <div className="loading-card" role="status"><LoaderCircle className="spin" size={24} /><span>{chapterLoading === 'load' ? t('openingBook') : t('parsingChapter')}</span></div>
                  ) : document.blocks.length === 0 ? (
                    <div className="no-text"><h3>{t('noReadableText')}</h3><p>{t('needsOcr')}</p></div>
                  ) : (
                    <>
                      {document.blocks.map((block, index) => (
                        <ReadingBlock key={block.id} documentId={document.id} block={block} translation={units[block.id]} mode={mode} language={target} index={index} editable={!running} onSave={saveUnit} />
                      ))}
                      {multiChapter && (previousChapter || nextChapter) && (
                        <nav className="chapter-nav" aria-label={t('contents')}>
                          {previousChapter ? (
                            <button type="button" className="chapter-nav-button prev" onClick={() => void selectChapter(previousChapter.id)}>
                              <ChevronLeft size={18} />
                              <span><small>{t('previousChapter')}</small><strong>{previousChapter.title}</strong></span>
                            </button>
                          ) : <span />}
                          {nextChapter && (
                            <button type="button" className="chapter-nav-button next" onClick={() => void selectChapter(nextChapter.id)}>
                              <span><small>{t('nextChapter')}</small><strong>{nextChapter.title}</strong></span>
                              <ChevronRight size={18} />
                            </button>
                          )}
                        </nav>
                      )}
                    </>
                  )}
                </article>
              </div>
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
