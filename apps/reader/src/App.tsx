import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  AlertCircle, ArrowDownToLine, ChevronLeft, ChevronRight, Columns2, LoaderCircle, Maximize, Minimize,
  Menu as MenuIcon, PanelLeft, Plus, Printer, RefreshCw, Search, Trash2, Upload, X,
} from 'lucide-react';
import {
  type ChapterProgress, type DocumentChapter, type DocumentResponse, type DocumentSummary, type Health, type ReadingDocument,
  type TranslationJob, MAX_UPLOAD_BYTES, isAborted, jsonOptions, readRecentIds,
  request, wait, writeRecentIds,
} from './api';
import { BrandMark } from './brand-mark';
import { I18nProvider, LocalizedError, type UiMessage, showMessage, uiError, useI18n } from './i18n';
import { readReaderLink } from './reader-links';
import { Menu } from './menu';
import { OutlineTree, collectCollapsibleIds, type OutlineEntry } from './outline-tree';
import { ProviderMenu } from './provider-menu';
import { ReaderPanel, preloadSettings } from './reader-panel';
import { LANGUAGES, SettingsMenu } from './settings-menu';
import { Segmented } from './segmented';
import { ImageLightbox, type LightboxImage } from './image-lightbox';
import { type Mode, ReadingBlock } from './reading-block';
import { chapterHeadings, chapterProgress, documentOutline, exportFilename, frameClasses, frontMatterRoles, isBlockTranslatable, isBookDocument, plainHeadingText, splitInlineAbstract, translatableBlocks, type FrontMatterRole, type OutlineNode } from '@oit/core/document';

interface DesktopReaderBridge {
  exportPdf(filename: string): Promise<{ saved: boolean; cancelled?: boolean; path?: string }>;
}
const desktopReader = (): DesktopReaderBridge | undefined => (window as unknown as { oitReader?: DesktopReaderBridge }).oitReader;

const languageName = (value: string) => LANGUAGES.find(([code]) => code === value)?.[1] ?? value;
const isRunning = (job: TranslationJob | null) => !!job && ['queued', 'running'].includes(job.status);
const CHAPTER_OUTLINE_PREFIX = 'chapter:';
const ADMONITION_HEADING_RE = /^(?:note|tip|warning|caution|important|sidebar|notice|注|提示|注意|警告)[\s.:：!！]*$/i;
/** Drops callout-box noise headings ("NOTE", "TIP", …) and the given ones, while keeping their nested children. */
function filterOutlineNoise(nodes: readonly OutlineNode[], dropped: ReadonlySet<string>): OutlineNode[] {
  return nodes.flatMap((node) => {
    const children = filterOutlineNoise(node.children, dropped);
    return dropped.has(node.id) || ADMONITION_HEADING_RE.test(node.text.trim()) ? children : [{ ...node, children }];
  });
}
/** `totalBlocks` is the size of the whole book when only one chapter is open. */
const summarize = ({ id, name, format, kind, pageCount, chapters, blocks, createdAt }: ReadingDocument, totalBlocks = blocks.length): DocumentSummary => ({
  id, name, format, ...(kind ? { kind } : {}), pageCount, ...(chapters?.length ? { chapterCount: chapters.length } : {}), blockCount: totalBlocks, createdAt,
});
const documentPath = (id: string, language: string, chapterId?: string) =>
  `/api/documents/${encodeURIComponent(id)}?targetLanguage=${encodeURIComponent(language)}${chapterId ? `&chapterId=${encodeURIComponent(chapterId)}` : ''}`;
const chapterParsePath = (id: string, chapterId: string, language: string) =>
  `/api/documents/${encodeURIComponent(id)}/chapters/${encodeURIComponent(chapterId)}/parse?targetLanguage=${encodeURIComponent(language)}`;
/** A document, or the wanted chapter of one; a chapter that is no longer there falls back to the whole. */
async function fetchDocumentView(id: string, language: string, signal: AbortSignal, chapterId?: string): Promise<DocumentResponse> {
  if (chapterId) {
    try { return await request<DocumentResponse>(documentPath(id, language, chapterId), { signal }); }
    catch (caught) { if (isAborted(caught) || !(caught instanceof Error && /chapter not found/i.test(caught.message))) throw caught; }
  }
  return request<DocumentResponse>(documentPath(id, language), { signal });
}
/** The same document read again, keeping block objects that did not change so memoized blocks do not re-render. */
function withKnownBlocks(current: ReadingDocument, next: ReadingDocument): ReadingDocument {
  const previous = new Map(current.blocks.map(block => [block.id, block]));
  return { ...next, blocks: next.blocks.map(block => { const old = previous.get(block.id); return old && JSON.stringify(old) === JSON.stringify(block) ? old : block; }) };
}
const NO_ROLES: ReadonlyMap<number, FrontMatterRole> = new Map();
const NO_CHAPTERS: DocumentChapter[] = [];
const SIDEBAR_KEY = 'oit.sidebar-collapsed.v1';
const SIDEBAR_WIDTH_KEY = 'oit.sidebar-width.v1';
const LIBRARY_ORDER_KEY = 'oit.library-order.v1';
const TARGET_KEY = 'oit.target-language.v1';
const DOCUMENT_TARGETS_KEY = 'oit.document-targets.v1';
const DEFAULT_SIDEBAR_WIDTH = 275;
const MIN_SIDEBAR_WIDTH = 260;
const MAX_SIDEBAR_WIDTH = 440;
const SUPPORTED_DOCUMENT_RE = /\.(pdf|epub|txt|md|markdown|html?|docx)$/i;

interface PendingUpload {
  id: string;
  file: File;
  name: string;
  format: string;
}

const hasDraggedFiles = (dataTransfer: DataTransfer | null) =>
  Boolean(dataTransfer && Array.from(dataTransfer.types).includes('Files'));

const fileFormatLabel = (name: string) => {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'markdown') return 'MD';
  if (ext === 'htm') return 'HTML';
  return ext.toUpperCase();
};

const clampSidebarWidth = (width: number) => Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(width)));
const readSidebarWidth = () => {
  try {
    const raw = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    return Number.isFinite(raw) && raw > 0 ? clampSidebarWidth(raw) : DEFAULT_SIDEBAR_WIDTH;
  } catch { return DEFAULT_SIDEBAR_WIDTH; }
};
const readLibraryOrder = (): string[] => {
  try {
    const parsed = JSON.parse(localStorage.getItem(LIBRARY_ORDER_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
};
const writeLibraryOrder = (ids: string[]) => {
  try { localStorage.setItem(LIBRARY_ORDER_KEY, JSON.stringify(ids)); } catch { /* Ignore storage failures. */ }
};
const applyLibraryOrder = (documents: DocumentSummary[]): DocumentSummary[] => {
  const order = readLibraryOrder();
  if (!order.length) return documents;
  const rank = new Map(order.map((id, index) => [id, index]));
  return [...documents].sort((a, b) => {
    const ra = rank.get(a.id);
    const rb = rank.get(b.id);
    if (ra === undefined && rb === undefined) return 0;
    if (ra === undefined) return -1;
    if (rb === undefined) return 1;
    return ra - rb;
  });
};
const readDocumentTargets = (): Record<string, string> => {
  try {
    const parsed = JSON.parse(localStorage.getItem(DOCUMENT_TARGETS_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? parsed as Record<string, string> : {};
  } catch { return {}; }
};
const readDocumentTarget = (id: string, fallback: string) => readDocumentTargets()[id] ?? fallback;
const writeDocumentTarget = (id: string, language: string) => {
  try {
    const next = { ...readDocumentTargets(), [id]: language };
    localStorage.setItem(DOCUMENT_TARGETS_KEY, JSON.stringify(next));
  } catch { /* Ignore storage failures. */ }
};
/** A link's language wins; otherwise the one last chosen in Settings. */
function initialReaderLink() {
  const link = readReaderLink(window.location.search);
  if (new URLSearchParams(window.location.search).has('targetLanguage')) return link;
  try {
    const saved = localStorage.getItem(TARGET_KEY);
    if (saved && LANGUAGES.some(([code]) => code === saved)) return { ...link, targetLanguage: saved };
  } catch { /* Falls back to the default language. */ }
  return link;
}
const readCollapsed = () => { try { return localStorage.getItem(SIDEBAR_KEY) === '1'; } catch { return false; } };
/** Up to this width the sidebar is a drawer opened from the top bar rather than a column. */
const NARROW = '(max-width: 1000px)';
/** The width of the text at its widest, and the space to keep between it and a sidebar beside it. */
const TEXT_WIDTH = 784;
const TEXT_GAP = 16;

/** Outward/inward vertical arrow pair for expanding or collapsing all outline sections. */
function OutlineFoldIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {expanded ? (
        <>
          <path d="M8 1.75v4.5M5.5 4 8 6.5 10.5 4" />
          <path d="M8 14.25v-4.5M5.5 12 8 9.5 10.5 12" />
        </>
      ) : (
        <>
          <path d="M8 6.5V2M5.5 4.25 8 1.75l2.5 2.5" />
          <path d="M8 9.5V14M5.5 11.75 8 14.25l2.5-2.5" />
        </>
      )}
    </svg>
  );
}

function ReaderApp() {
  const { t } = useI18n();
  const [initialLink] = useState(initialReaderLink);
  const [health, setHealth] = useState<Health | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [library, setLibrary] = useState<DocumentSummary[]>([]);
  const [document, setDocument] = useState<ReadingDocument | null>(null);
  const [units, setUnits] = useState<Record<string, string>>({});
  const [activeChapterId, setActiveChapterId] = useState('');
  const [chapterStats, setChapterStats] = useState<Record<string, ChapterProgress>>({});
  const [chapterLoading, setChapterLoading] = useState<'load' | 'parse' | null>(null);
  const [target, setTarget] = useState(initialLink.targetLanguage);
  const [mode, setMode] = useState<Mode>('bilingual');
  const [busy, setBusy] = useState<'upload' | 'load' | null>(null);
  const [job, setJob] = useState<TranslationJob | null>(null);
  const [error, setError] = useState<UiMessage>(initialLink.invalid ? { key: 'invalidDocumentLink' } : '');
  const [dragging, setDragging] = useState(false);
  const [sidebarFileDrag, setSidebarFileDrag] = useState(false);
  const [pendingUploads, setPendingUploads] = useState<PendingUpload[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [original, setOriginal] = useState(false);
  // The side-by-side original shrinks away before it unmounts.
  const [originalClosing, setOriginalClosing] = useState(false);
  // Whether the drawer is open: on a narrow window, and at any width in full screen.
  const [mobileSidebar, setMobileSidebar] = useState(false);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth);
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const [libraryDrag, setLibraryDrag] = useState<{
    item: DocumentSummary;
    fromIndex: number;
    insertIndex: number;
    x: number;
    y: number;
    width: number;
  } | null>(null);
  const suppressLibraryClick = useRef(false);
  const [sidebarTab, setSidebarTab] = useState<'library' | 'outline'>('library');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchMounted, setSearchMounted] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<DocumentSummary[] | null>(null);
  const [searchActiveId, setSearchActiveId] = useState<string | null>(null);
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(() => new Set());
  const searchInput = useRef<HTMLInputElement>(null);
  const searchBox = useRef<HTMLDivElement>(null);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const libraryList = useRef<HTMLUListElement>(null);
  const outlineNav = useRef<HTMLElement>(null);
  const jumpCleanup = useRef<(() => void) | null>(null);
  const collapseButton = useRef<HTMLButtonElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const sidebarToggled = useRef(false);
  const [marginFitsSidebar, setMarginFitsSidebar] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const errorBar = useRef<HTMLDivElement>(null);
  const [lightbox, setLightbox] = useState<LightboxImage | null>(null);
  const openLightbox = useCallback((image: LightboxImage) => setLightbox(image), []);
  const closeLightbox = useCallback(() => setLightbox(null), []);
  const readerCard = useRef<HTMLElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadQueue = useRef<PendingUpload[]>([]);
  const uploadWorkerRunning = useRef(false);
  const openDocumentRef = useRef<ReadingDocument | null>(null);
  openDocumentRef.current = document;
  const epoch = useRef(0);
  const actionController = useRef<AbortController | null>(null);
  const chapterController = useRef<AbortController | null>(null);
  const activeChapterRef = useRef('');
  activeChapterRef.current = activeChapterId;
  const activeJob = useRef<string | null>(null);
  const stopRequested = useRef(false);

  const beginAction = useCallback(() => {
    actionController.current?.abort();
    chapterController.current?.abort();
    setChapterLoading(null);
    const controller = new AbortController();
    actionController.current = controller;
    return { generation: ++epoch.current, signal: controller.signal };
  }, []);

  const refreshHealth = useCallback(async (silent = false) => {
    if (!silent) setHealthLoading(true);
    try { setHealth(await request<Health>('/api/health')); }
    catch { setHealth(null); }
    finally { if (!silent) setHealthLoading(false); }
  }, []);

  useEffect(() => {
    const sync = () => { if (globalThis.document.visibilityState !== 'hidden') void refreshHealth(true); };
    window.addEventListener('focus', sync);
    globalThis.document.addEventListener('visibilitychange', sync);
    return () => {
      window.removeEventListener('focus', sync);
      globalThis.document.removeEventListener('visibilitychange', sync);
    };
  }, [refreshHealth]);

  /** Brings the open document's translations up to date, and for a book also the chapters read meanwhile. */
  const refreshView = useCallback((response: DocumentResponse, language: string) => {
    if (response.chapterProgress) setChapterStats(response.chapterProgress);
    // The reader may have turned to another chapter since.
    if (response.chapterId !== (activeChapterRef.current || undefined)) return;
    if (response.chapterId) setDocument(current => current?.id === response.document.id ? withKnownBlocks(current, response.document) : current);
    if (response.translations?.targetLanguage === language) setUnits(response.translations.units);
  }, []);

  /** Loads one chapter of a book, having its pages read first when nobody opened it before. False when it failed. */
  const loadChapter = useCallback(async (id: string, chapterId: string, language: string, unread: boolean): Promise<boolean> => {
    chapterController.current?.abort();
    const controller = new AbortController();
    chapterController.current = controller;
    setChapterLoading(unread ? 'parse' : 'load');
    setError('');
    try {
      const response = unread
        ? await request<DocumentResponse>(chapterParsePath(id, chapterId, language), { method: 'POST', signal: controller.signal })
        : await request<DocumentResponse>(documentPath(id, language, chapterId), { signal: controller.signal });
      if (controller.signal.aborted) return true;
      setDocument(current => current?.id === id ? response.document : current);
      setUnits(response.translations?.targetLanguage === language ? response.translations.units : {});
      if (response.chapterProgress) setChapterStats(response.chapterProgress);
      if (unread) setLibrary(items => items.map(item => item.id === id ? summarize(response.document, response.totalBlocks) : item));
      return true;
    } catch (caught) {
      if (isAborted(caught)) return true;
      setError(uiError(caught));
      return false;
    } finally {
      if (!controller.signal.aborted) setChapterLoading(null);
    }
  }, []);

  /** Opens a loaded document; a multi-chapter book opens directly to Contents in the sidebar. */
  const showDocument = useCallback((response: DocumentResponse, language: string) => {
    let { document: next } = response;
    const chapters = next.chapters ?? [];
    const chapter = chapters.length >= 2 ? chapters.find(item => item.id === response.chapterId) ?? chapters[0]! : undefined;
    const units = response.translations?.targetLanguage === language ? response.translations.units : {};
    setChapterStats(response.chapterProgress ?? (chapters.length ? chapterProgress(next.blocks, chapters, units) : {}));
    // An import is answered with the whole book.
    if (chapter && !response.chapterId) next = { ...next, blocks: next.blocks.slice(chapter.startBlock, chapter.endBlock) };
    const previous = openDocumentRef.current;
    const openedMultiChapter = !!chapter && (previous?.id !== next.id || (previous.chapters?.length ?? 0) < 2);
    setDocument(next);
    setUnits(units);
    setActiveChapterId(chapter?.id ?? '');
    if (openedMultiChapter) {
      setSidebarTab('outline');
      setSearchOpen(false);
      setSearchQuery('');
      setSearchResults(null);
      setSearchActiveId(null);
      setSearchMounted(false);
    }
  }, []);

  const closeDocument = useCallback(() => {
    setDocument(null); setUnits({}); setActiveChapterId(''); setChapterStats({});
  }, []);

  const monitorJob = useCallback(async (jobId: string, documentId: string, targetLanguage: string, generation: number, signal: AbortSignal) => {
    activeJob.current = jobId;
    let fetched = -1;
    let consecutiveFailures = 0;
    while (!signal.aborted && generation === epoch.current) {
      try {
        const next = await request<TranslationJob>(`/api/jobs/${encodeURIComponent(jobId)}`, { signal });
        if (generation !== epoch.current) return;
        consecutiveFailures = 0;
        setJob(next);
        const finished = !['queued', 'running'].includes(next.status);
        // Partial results matter (a failed paragraph must not hide successful ones),
        // but the document is only refetched when progress actually moved.
        if (finished || next.completed !== fetched) {
          fetched = next.completed;
          const response = await fetchDocumentView(documentId, targetLanguage, signal, activeChapterRef.current || undefined);
          if (generation !== epoch.current) return;
          refreshView(response, targetLanguage);
        }
        if (finished) {
          if (activeJob.current === jobId) activeJob.current = null;
          if (next.status === 'failed') setError(next.error ? { raw: next.error } : { key: 'partialTranslationError' });
          break;
        }
        await wait(300, signal);
      } catch (caught) {
        if (isAborted(caught) || generation !== epoch.current) return;
        const status = (caught as { status?: number }).status;
        if (status === 404) {
          if (activeJob.current === jobId) activeJob.current = null;
          setJob(null);
          try {
            const response = await fetchDocumentView(documentId, targetLanguage, signal, activeChapterRef.current || undefined);
            if (generation === epoch.current) refreshView(response, targetLanguage);
          } catch { /* Keep the last visible snapshot. */ }
          break;
        }
        consecutiveFailures++;
        if (consecutiveFailures < 3) {
          try { await wait(400 * consecutiveFailures, signal); } catch { return; }
          continue;
        }
        // A polling error does not mean the server job failed; report it without cancelling the job.
        if (activeJob.current === jobId) activeJob.current = null;
        setJob(null);
        setError(uiError(caught));
        break;
      }
    }
  }, [refreshView]);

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
      setLibrary(applyLibraryOrder(documents));
      // A link that names a document never silently falls back to a different one.
      const id = initialLink.requestedDocument || initialLink.invalid ? requested : readRecentIds().find((recent) => documents.some((item) => item.id === recent));
      const initialTarget = id && !new URLSearchParams(window.location.search).has('targetLanguage')
        ? readDocumentTarget(id, initialLink.targetLanguage)
        : initialLink.targetLanguage;
      if (initialTarget !== initialLink.targetLanguage) setTarget(initialTarget);
      let opened: DocumentResponse | undefined;
      let reattach: { job: TranslationJob; documentId: string; targetLanguage: string } | undefined;
      if (id) {
        try {
          const chapters = documents.find(item => item.id === id)?.chapterCount ?? 0;
          const response = await fetchDocumentView(id, initialTarget, controller.signal, initialLink.chapterId ?? (chapters >= 2 ? 'ch-1' : undefined));
          if (controller.signal.aborted || generation !== epoch.current) return;
          opened = response;
          writeRecentIds([id, ...readRecentIds()]);
          if (response.activeJob && isRunning(response.activeJob)) {
            reattach = { job: response.activeJob, documentId: response.document.id, targetLanguage: initialTarget };
          }
        } catch {
          if (controller.signal.aborted || generation !== epoch.current) return;
          if (requested) setError({ key: 'documentLinkUnavailable' });
        }
      }
      setBusy(null);
      const poll = reattach ? beginAction() : undefined;
      // Shown after `beginAction`, which would stop a chapter from being read.
      if (opened) showDocument(opened, initialTarget);
      if (reattach && poll) {
        setJob(reattach.job);
        void monitorJob(reattach.job.id, reattach.documentId, reattach.targetLanguage, poll.generation, poll.signal);
      }
    })();
    return () => { controller.abort(); actionController.current?.abort(); chapterController.current?.abort(); };
  }, [initialLink, refreshHealth, beginAction, monitorJob, showDocument]);

  useEffect(() => {
    setLightbox(null);
    setCollapsedSections(new Set());
  }, [document?.id, activeChapterId]);

  useEffect(() => {
    if (!document) return;
    const url = new URL(window.location.href);
    url.searchParams.set('document', document.id);
    url.searchParams.set('targetLanguage', target);
    if (activeChapterId) url.searchParams.set('chapter', activeChapterId);
    else url.searchParams.delete('chapter');
    window.history.replaceState(window.history.state, '', url);
  }, [document?.id, target, activeChapterId]);

  // A long PDF arrives a few pages at a time: poll until every page is in.
  const [pollRetry, setPollRetry] = useState(0);
  useEffect(() => {
    if (!document?.parsing) return;
    const id = document.id;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetchDocumentView(id, target, controller.signal, activeChapterRef.current || undefined);
        const next = response.document;
        // The chapters of a book can show up with the first pages that name them.
        if (!response.chapterId && (next.chapters?.length ?? 0) >= 2) showDocument(response, target);
        else setDocument(current => current?.id === id ? withKnownBlocks(current, next) : current);
        if (response.chapterProgress) setChapterStats(response.chapterProgress);
        if (!next.parsing) setLibrary(items => items.map(item => item.id === id ? summarize(next, response.totalBlocks) : item));
      } catch (caught) { if (!isAborted(caught)) setPollRetry(count => count + 1); }
    }, 600);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [document, target, pollRetry, showDocument]);

  useEffect(() => {
    const idle = window.requestIdleCallback?.(preloadSettings, { timeout: 3000 }) ?? window.setTimeout(preloadSettings, 1500);
    return () => { if (window.cancelIdleCallback) window.cancelIdleCallback(idle); else window.clearTimeout(idle); };
  }, []);

  useEffect(() => {
    globalThis.document.title = document ? `${document.metadata?.title || document.name} - ${t('appName')}` : t('appName');
  }, [document, t]);

  // Escape, or the document closing, also leaves full screen; follow the browser's state.
  useEffect(() => {
    let was = false;
    const update = () => {
      const card = readerCard.current;
      const now = globalThis.document.fullscreenElement === globalThis.document.documentElement;
      // Leaving full screen is instant in the browser; the document settles back in with a short fade.
      if (was && !now && card && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) card.animate([{ opacity: .4 }, { opacity: 1 }], { duration: 260, easing: 'ease-out' });
      was = now;
      setFullscreen(now);
      // Full screen starts with the sidebar closed; the window's own state is `collapsed`, which it never touches.
      setMobileSidebar(false);
    };
    globalThis.document.addEventListener('fullscreenchange', update);
    return () => globalThis.document.removeEventListener('fullscreenchange', update);
  }, []);
  // An error stays above the toolbar in full screen, and may run over several lines.
  useEffect(() => {
    const bar = fullscreen && error ? errorBar.current : null;
    if (!bar) return;
    const root = globalThis.document.documentElement;
    const observer = new ResizeObserver(() => root.style.setProperty('--error-height', `${bar.offsetHeight}px`));
    observer.observe(bar);
    return () => { observer.disconnect(); root.style.removeProperty('--error-height'); };
  }, [fullscreen, error]);
  // Full screen without a document would be an empty screen with no button to leave it.
  useEffect(() => {
    if (fullscreen && !document && !busy) void globalThis.document.exitFullscreen().catch(() => {});
  }, [fullscreen, document, busy]);
  useEffect(() => {
    const media = window.matchMedia(`(min-width: ${TEXT_WIDTH + 2 * (sidebarWidth + TEXT_GAP)}px)`);
    const update = () => setMarginFitsSidebar(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [sidebarWidth]);
  // In full screen the sidebar slides over the page, so the text never moves. A wide screen has room for it in
  // the margin; anywhere else it covers the text and behaves as on a narrow window.
  const sidebarInMargin = fullscreen && marginFitsSidebar && !original;
  const sidebarCollapsed = fullscreen ? !mobileSidebar : collapsed;
  // The collapsed sidebar is remembered; focus moves to the button that undoes it.
  function setSidebarCollapsed(next: boolean) {
    if (fullscreen) {
      // After a mouse click focus stays with the page, where Space goes on scrolling it.
      sidebarToggled.current = !!globalThis.document.querySelector(':focus-visible');
      setMobileSidebar(!next);
      return;
    }
    sidebarToggled.current = true;
    setCollapsed(next);
    try { localStorage.setItem(SIDEBAR_KEY, next ? '1' : '0'); } catch { /* Still applies until the page reloads. */ }
  }
  useEffect(() => {
    if (!sidebarToggled.current) return;
    sidebarToggled.current = false;
    (sidebarCollapsed ? expandButton : collapseButton).current?.focus({ preventScroll: true });
  }, [sidebarCollapsed]);
  function closeDrawer() {
    if (fullscreen && mobileSidebar) setSidebarCollapsed(true);
    else setMobileSidebar(false);
  }
  /** Once something is picked in it, a drawer that covers the text gets out of the way. */
  function closeCoveringDrawer() {
    if (!sidebarInMargin) closeDrawer();
  }
  // Escape belongs to the browser in full screen, so the keyboard has a shortcut to open and close the sidebar.
  useEffect(() => {
    if (!fullscreen || settingsOpen || lightbox) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'b') return;
      event.preventDefault();
      if (event.repeat) return;
      sidebarToggled.current = true;
      setMobileSidebar(open => !open);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreen, settingsOpen, lightbox]);

  function toggleOriginal() {
    if (original && !originalClosing) { setOriginalClosing(true); return; }
    // The PDF takes the margin the sidebar was in.
    if (fullscreen) closeDrawer();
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
      // The whole page rather than the card: only what is inside the full-screen element is drawn, and the
      // sidebar, its menus and the settings are outside the card.
      else await globalThis.document.documentElement.requestFullscreen();
    } catch { /* A browser may refuse full screen; the reader simply stays as it is. */ }
  }


  function remember(next: ReadingDocument, totalBlocks?: number) {
    setLibrary((previous) => previous.some((item) => item.id === next.id) ? previous : [summarize(next, totalBlocks), ...previous]);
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

  async function selectDocument(id: string, language?: string, chapterId?: string) {
    const chosenLanguage = language ?? readDocumentTarget(id, target);
    if (chosenLanguage !== target) setTarget(chosenLanguage);
    const { generation, signal } = beginAction();
    activeJob.current = null;
    closeSearch();
    setBusy('load'); setError(''); setJob(null); setOriginal(false); setOriginalClosing(false); closeCoveringDrawer();
    try {
      const chapters = library.find(item => item.id === id)?.chapterCount ?? 0;
      const response = await fetchDocumentView(id, chosenLanguage, signal, chapterId ?? (chapters >= 2 ? 'ch-1' : undefined));
      if (generation !== epoch.current) return;
      showDocument(response, chosenLanguage);
      remember(response.document, response.totalBlocks);
      setBusy(null);
      if (response.activeJob && isRunning(response.activeJob)) {
        setJob(response.activeJob);
        void monitorJob(response.activeJob.id, response.document.id, chosenLanguage, generation, signal);
      }
    } catch (caught) {
      if (!isAborted(caught) && generation === epoch.current) setError(uiError(caught));
    } finally { if (generation === epoch.current) setBusy(null); }
  }

  /** Turns to another chapter; a translation that is running goes on. */
  async function selectChapter(chapterId: string) {
    if (!document || chapterId === activeChapterId) return;
    const previous = activeChapterId;
    activeChapterRef.current = chapterId;
    setActiveChapterId(chapterId); setError('');
    closeCoveringDrawer();
    window.scrollTo({ top: 0 });
    // One nobody opened yet is read by the effect below.
    if (document.chapters?.find(chapter => chapter.id === chapterId)?.parsed === false) return;
    if (!(await loadChapter(document.id, chapterId, target, false)) && activeChapterRef.current === chapterId) setActiveChapterId(previous);
  }

  function clearLocation() {
    const url = new URL(window.location.href);
    url.searchParams.delete('document'); url.searchParams.delete('targetLanguage'); url.searchParams.delete('chapter');
    window.history.replaceState(window.history.state, '', url);
  }

  async function removeDocument(item: DocumentSummary) {
    if (!window.confirm(t('confirmDelete', { name: item.name }))) return;
    const current = document?.id === item.id;
    if (current) { stopRequested.current = true; beginAction(); await cancelPrevious(); }
    try {
      await request(`/api/documents/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
    } catch (caught) {
      // Already gone on the server: still remove the stale entry here.
      if (!(caught instanceof Error && /not found/i.test(caught.message))) { setError(uiError(caught)); return; }
    }
    setLibrary((previous) => previous.filter((entry) => entry.id !== item.id));
    setSearchResults((previous) => previous ? previous.filter((entry) => entry.id !== item.id) : null);
    writeRecentIds(readRecentIds().filter((id) => id !== item.id));
    if (current) {
      closeDocument(); setJob(null); setOriginal(false); setOriginalClosing(false); setBusy(null);
      clearLocation();
    }
  }

  const uploadHeaders = (name: string) => ({
    'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(name),
  });

  async function upload(file?: File) {
    if (!file) return;
    if (!SUPPORTED_DOCUMENT_RE.test(file.name)) { setError({ key: 'invalidDocument' }); return; }
    if (file.size > MAX_UPLOAD_BYTES) { setError({ key: 'fileTooLarge' }); return; }
    const { generation, signal } = beginAction();
    activeJob.current = null;
    setBusy('upload'); setError(''); setJob(null); setOriginal(false); setOriginalClosing(false); closeCoveringDrawer();
    try {
      const response = await request<DocumentResponse>('/api/documents', {
        method: 'POST', headers: uploadHeaders(file.name),
        body: file, signal,
      });
      if (generation !== epoch.current) return;
      showDocument(response, target); remember(response.document); setMode('bilingual');
      void refreshHealth(true);
    } catch (caught) {
      if (!isAborted(caught) && generation === epoch.current) setError(uiError(caught));
    } finally {
      if (generation === epoch.current) setBusy(null);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  async function processUploadQueue() {
    if (uploadWorkerRunning.current) return;
    uploadWorkerRunning.current = true;
    try {
      while (uploadQueue.current.length > 0) {
        const entry = uploadQueue.current.shift()!;
        try {
          const response = await request<DocumentResponse>('/api/documents', {
            method: 'POST',
            headers: uploadHeaders(entry.file.name),
            body: entry.file,
          });
          remember(response.document);
          if (!openDocumentRef.current) {
            showDocument(response, target);
            openDocumentRef.current = response.document;
            setJob(null);
            setOriginal(false);
            setOriginalClosing(false);
            setMode('bilingual');
          }
          void refreshHealth(true);
        } catch (caught) {
          setError(uiError(caught));
        } finally {
          setPendingUploads((previous) => previous.filter((item) => item.id !== entry.id));
        }
      }
    } finally {
      uploadWorkerRunning.current = false;
    }
  }

  function enqueueBatchUpload(files: File[]) {
    const valid: PendingUpload[] = [];
    let rejected: UiMessage = '';
    const stamp = Date.now();
    files.forEach((file, index) => {
      if (!SUPPORTED_DOCUMENT_RE.test(file.name)) {
        if (!rejected) rejected = { key: 'invalidDocument' };
        return;
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        if (!rejected) rejected = { key: 'fileTooLarge' };
        return;
      }
      valid.push({
        id: `${stamp}-${index}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        name: file.name,
        format: fileFormatLabel(file.name),
      });
    });
    setError(rejected);
    if (!valid.length) return;
    setSidebarTab('library');
    closeSearch();
    uploadQueue.current.push(...valid);
    setPendingUploads((previous) => [...previous, ...valid]);
    void processUploadQueue();
  }

  function importFiles(fileList: FileList | File[] | null | undefined, { openSingle }: { openSingle: boolean }) {
    const files = Array.from(fileList ?? []);
    if (!files.length) return;
    if (openSingle && files.length === 1) {
      void upload(files[0]);
      return;
    }
    enqueueBatchUpload(files);
  }

  /** Books go on where they stopped; a chapter can be translated on its own. */
  async function translate(options: { chapterId?: string; resume?: boolean } = {}) {
    if (!document || busy || isRunning(job)) return;
    const currentDocument = document;
    const currentTarget = target;
    stopRequested.current = false;
    const { generation, signal } = beginAction();
    setError('');
    const total = options.chapterId ? chapterStats[options.chapterId]?.total ?? 0 : multiChapter ? bookTotals.total : translatableBlocks(currentDocument.blocks).length;
    setJob({ id: '', status: 'queued', completed: 0, total, ...(options.chapterId ? { chapterId: options.chapterId } : {}) });
    try {
      const started = await request<{ jobId: string }>(`/api/documents/${encodeURIComponent(currentDocument.id)}/translate`, jsonOptions({ targetLanguage: currentTarget, sourceLanguage: 'auto', ...options }, signal));
      if (generation !== epoch.current) {
        if (stopRequested.current) void request(`/api/jobs/${encodeURIComponent(started.jobId)}/cancel`, jsonOptions({})).catch(() => {});
        return;
      }
      await monitorJob(started.jobId, currentDocument.id, currentTarget, generation, signal);
    } catch (caught) {
      if (!isAborted(caught) && generation === epoch.current) {
        setError(uiError(caught));
        setJob(null);
      }
    }
  }

  async function stop() {
    stopRequested.current = true;
    const { generation, signal } = beginAction();
    await cancelPrevious();
    if (generation !== epoch.current) return;
    setJob((previous) => previous ? { ...previous, status: 'cancelled' } : null);
    if (document) {
      try {
        const response = await fetchDocumentView(document.id, target, signal, activeChapterId || undefined);
        if (generation === epoch.current) refreshView(response, target);
      } catch { /* Keep the last successful snapshot visible. */ }
    }
  }

  // Read by the desktop print shortcut, which is registered once.
  const latest = useRef({ document, target });
  latest.current = { document, target };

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

  async function download(format: 'epub' | 'html' | 'md') {
    if (!document) return;
    setExporting(true); setError('');
    try {
      const exportMode = mode;
      const response = await fetch(`/api/documents/${encodeURIComponent(document.id)}/export?format=${format}&mode=${exportMode}&targetLanguage=${encodeURIComponent(target)}${multiChapter ? '&allowPartial=true' : ''}`);
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: unknown; code?: unknown; missing?: unknown };
        if (body.code === 'parsing_incomplete') { setError({ key: 'exportParsingIncomplete' }); return; }
        if (body.code === 'translation_incomplete') { setError({ key: 'exportTranslationIncomplete', parameters: { count: typeof body.missing === 'number' ? body.missing : Math.max(1, totalCount - translatedCount) } }); return; }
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

  function changeTarget(next: string) {
    setTarget(next);
    try { localStorage.setItem(TARGET_KEY, next); } catch { /* Applies until the page reloads. */ }
    if (document) {
      writeDocumentTarget(document.id, next);
      setUnits({});
      void selectDocument(document.id, next, activeChapterId || undefined);
    }
  }

  const book = !!document && isBookDocument(document);
  const chapters = document?.chapters ?? NO_CHAPTERS;
  const multiChapter = chapters.length >= 2;
  const chapterIndex = multiChapter ? chapters.findIndex(chapter => chapter.id === activeChapterId) : -1;
  const chapter = chapters[chapterIndex];
  const previousChapter = chapterIndex > 0 ? chapters[chapterIndex - 1] : undefined;
  const nextChapter = chapterIndex >= 0 ? chapters[chapterIndex + 1] : undefined;
  const chapterUnread = chapter?.parsed === false;
  // A long book opens before its pages are read: each chapter's are read when it is first shown, also
  // ahead of a running translation. After an error this waits until the message is dismissed.
  const readChapterNow = chapterUnread && !chapterLoading && !busy && !error;
  useEffect(() => {
    if (readChapterNow && document) void loadChapter(document.id, activeChapterId, target, true);
  }, [readChapterNow, document?.id, activeChapterId, target, loadChapter]);
  // Only a document's own opening has a title page; a later chapter that starts with an abstract does not.
  const opensDocument = !chapter || chapter.startBlock === 0;
  const frontMatter = useMemo(() => document && opensDocument ? frontMatterRoles(document.blocks) : NO_ROLES, [document, opensDocument]);
  // A chapter goes by its translated name once all of it is translated, which also tells it is done.
  const chapterName = useCallback((item: DocumentChapter) => (mode !== 'source' && chapterStats[item.id]?.title) || item.title, [mode, chapterStats]);
  const outline = useMemo<OutlineEntry[]>(() => {
    if (!document) return [];
    const inlineAbstractIds = new Set(
      document.blocks.flatMap((block, index) => frontMatter.get(index) === 'abstract-body' ? [block.id] : []),
    );
    const decorate = (nodes: readonly OutlineNode[], depthOffset: number): OutlineEntry[] => nodes.map((node) => {
      const rawTranslated = typeof units[node.id] === 'string' && units[node.id]!.trim() ? units[node.id]! : undefined;
      const translated = rawTranslated
        ? inlineAbstractIds.has(node.id)
          ? (splitInlineAbstract(node.text, rawTranslated).translatedHeading ?? (target.toLowerCase().startsWith('zh') ? '摘要' : undefined))
          : plainHeadingText(rawTranslated)
        : undefined;
      const label = mode === 'source' ? node.text : (translated || node.text);
      const title = mode === 'bilingual' && translated && translated !== node.text ? `${translated}\n${node.text}` : label;
      const depth = Math.min(3, Math.max(0, node.depth + depthOffset));
      return { id: node.id, label, title, depth, children: decorate(node.children, depthOffset) };
    });
    const headings = documentOutline(document.blocks, frontMatter);
    if (!multiChapter) return decorate(filterOutlineNoise(headings, new Set()), 0);
    // The chapter's row already carries its name, so the heading that repeats it is left out.
    const sections = chapter && !chapterLoading && !chapterUnread
      ? filterOutlineNoise(headings, new Set(chapterHeadings(document.blocks, { title: chapter.title, startBlock: 0, endBlock: document.blocks.length }).map((index) => document.blocks[index]!.id)))
      : [];
    const minDepth = sections.length ? Math.min(...sections.map((node) => node.depth)) : 0;
    const activeChildren = decorate(sections, 1 - minDepth);
    return chapters.map((item) => {
      const isActive = item.id === activeChapterId;
      const indent = Math.min(2, Math.max(0, (item.level ?? 1) - 1));
      return {
        id: `${CHAPTER_OUTLINE_PREFIX}${item.id}`,
        label: chapterName(item),
        title: mode === 'bilingual' && chapterName(item) !== item.title ? `${chapterName(item)}\n${item.title}` : chapterName(item),
        depth: 0,
        ...(indent ? { indent } : {}),
        ...(isActive ? { selected: true } : {}),
        children: isActive ? activeChildren : [],
      };
    });
  }, [document, frontMatter, units, mode, target, multiChapter, chapters, chapter, chapterName, activeChapterId, chapterLoading, chapterUnread]);
  const collapsibleOutlineIds = useMemo(() => collectCollapsibleIds(outline), [outline]);
  const allOutlineCollapsed = collapsibleOutlineIds.length > 0 && collapsibleOutlineIds.every((id) => collapsedSections.has(id));

  useEffect(() => {
    if (!document) setSidebarTab('library');
  }, [document]);

  useEffect(() => {
    if (sidebarTab !== 'outline' || !activeChapterId) return;
    outlineNav.current?.querySelector<HTMLElement>('[data-outline-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [sidebarTab, activeChapterId]);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery('');
    setSearchResults(null);
    setSearchActiveId(null);
  }, []);

  useEffect(() => {
    if (searchOpen) {
      searchInput.current?.focus({ preventScroll: true });
      return;
    }
    if (!searchMounted) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer = window.setTimeout(() => setSearchMounted(false), reduced ? 0 : 220);
    return () => window.clearTimeout(timer);
  }, [searchOpen, searchMounted]);

  useEffect(() => {
    if (!searchOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (searchBox.current?.contains(target) || searchToggle.current?.contains(target)) return;
      // Keep rows stable until the click lands on the chosen document; selectDocument closes search.
      if (target.closest('.library-item')) return;
      closeSearch();
    };
    globalThis.document.addEventListener('pointerdown', onPointerDown);
    return () => globalThis.document.removeEventListener('pointerdown', onPointerDown);
  }, [searchOpen, closeSearch]);

  useEffect(() => {
    if (!mobileSidebar || settingsOpen || lightbox) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeDrawer();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileSidebar, settingsOpen, lightbox]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) { setSearchResults(null); return; }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await request<{ documents: DocumentSummary[] }>(`/api/documents?q=${encodeURIComponent(trimmed)}`, { signal: controller.signal });
        if (!controller.signal.aborted) setSearchResults(response.documents);
      } catch { /* Keep local filename matches if the search request is aborted or offline. */ }
    }, 160);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [searchQuery, library.length]);

  useEffect(() => () => { jumpCleanup.current?.(); }, []);

  const trimmedQuery = searchQuery.trim().toLowerCase();
  const visibleLibrary = useMemo(() => {
    if (!trimmedQuery) return library;
    if (searchResults !== null) return searchResults;
    return library.filter((item) => item.name.toLowerCase().includes(trimmedQuery) || item.format.toLowerCase().includes(trimmedQuery));
  }, [library, trimmedQuery, searchResults]);

  const activeSearchIndex = useMemo(() => {
    if (!searchOpen || visibleLibrary.length === 0) return -1;
    if (searchActiveId !== null) {
      const index = visibleLibrary.findIndex((item) => item.id === searchActiveId);
      if (index >= 0) return index;
    }
    return trimmedQuery ? 0 : -1;
  }, [searchOpen, visibleLibrary, searchActiveId, trimmedQuery]);
  const activeSearchItem = activeSearchIndex >= 0 ? visibleLibrary[activeSearchIndex] ?? null : null;

  useEffect(() => {
    if (!searchOpen || !activeSearchItem) return;
    const element = libraryList.current?.querySelector<HTMLElement>(`[data-doc-id="${CSS.escape(activeSearchItem.id)}"]`);
    element?.scrollIntoView({ block: 'nearest' });
  }, [searchOpen, activeSearchItem]);

  function toggleSearch() {
    if (searchOpen) closeSearch();
    else {
      setSearchMounted(true);
      setSearchOpen(true);
    }
  }

  function changeSidebarTab(next: 'library' | 'outline') {
    setSidebarTab(next);
    if (next === 'outline') {
      closeSearch();
      setSearchMounted(false);
    }
  }

  function toggleOutlineSection(id: string) {
    setCollapsedSections((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAllOutlineSections() {
    setCollapsedSections(allOutlineCollapsed ? new Set() : new Set(collapsibleOutlineIds));
  }

  function selectOutlineItem(id: string) {
    if (id.startsWith(CHAPTER_OUTLINE_PREFIX)) {
      const chapterId = id.slice(CHAPTER_OUTLINE_PREFIX.length);
      if (chapterId === activeChapterId) {
        closeCoveringDrawer();
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
        return;
      }
      void selectChapter(chapterId);
      return;
    }
    jumpToHeading(id);
  }

  function jumpToHeading(id: string) {
    jumpCleanup.current?.();
    closeCoveringDrawer();
    const find = () => globalThis.document.querySelector<HTMLElement>(`.paper [data-block-id="${CSS.escape(id)}"]`);
    const element = find();
    if (!element) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const expectedTop = parseFloat(getComputedStyle(element).scrollMarginTop);
    element.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });

    // Offscreen blocks use `content-visibility: auto`, so their real height is only measured
    // as the viewport passes them. Re-align once scrolling settles if layout expansion shifted the target.
    let active = true;
    const timers: number[] = [];
    const cancel = () => {
      if (!active) return;
      active = false;
      for (const timer of timers) window.clearTimeout(timer);
      window.removeEventListener('scrollend', align);
      window.removeEventListener('wheel', cancel);
      window.removeEventListener('touchstart', cancel);
      window.removeEventListener('keydown', cancel);
      if (jumpCleanup.current === cancel) jumpCleanup.current = null;
    };
    const align = () => {
      if (!active) return;
      const targetEl = find();
      if (!targetEl) { cancel(); return; }
      const top = targetEl.getBoundingClientRect().top;
      if (Math.abs(top - expectedTop) > 28) {
        targetEl.scrollIntoView({ behavior: 'auto', block: 'start' });
      }
    };
    window.addEventListener('scrollend', align, { once: true });
    window.addEventListener('wheel', cancel, { passive: true, once: true });
    window.addEventListener('touchstart', cancel, { passive: true, once: true });
    window.addEventListener('keydown', cancel, { once: true });
    timers.push(window.setTimeout(align, 360));
    timers.push(window.setTimeout(() => { align(); cancel(); }, 800));
    jumpCleanup.current = cancel;
  }

  function moveLibraryItem(fromIndex: number, insertIndex: number) {
    if (insertIndex === fromIndex || insertIndex === fromIndex + 1) return;
    setLibrary((previous) => {
      if (fromIndex < 0 || fromIndex >= previous.length) return previous;
      const next = [...previous];
      const [moved] = next.splice(fromIndex, 1);
      const targetIndex = fromIndex < insertIndex ? insertIndex - 1 : insertIndex;
      next.splice(Math.max(0, Math.min(next.length, targetIndex)), 0, moved!);
      writeLibraryOrder(next.map((item) => item.id));
      return next;
    });
  }

  function startLibraryDrag(event: React.PointerEvent<HTMLLIElement>, item: DocumentSummary, fromIndex: number) {
    if (event.button !== 0 || trimmedQuery) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('.library-delete')) return;
    const rowRect = event.currentTarget.getBoundingClientRect();
    const offsetX = event.clientX - rowRect.left;
    const offsetY = event.clientY - rowRect.top;
    const rowWidth = rowRect.width;
    const startX = event.clientX;
    const startY = event.clientY;
    let active = false;
    let latestInsert = fromIndex;

    const computeInsertIndex = (clientY: number) => {
      const list = libraryList.current;
      if (!list) return fromIndex;
      const rect = list.getBoundingClientRect();
      if (clientY < rect.top + 32) list.scrollTop = Math.max(0, list.scrollTop - 10);
      else if (clientY > rect.bottom - 32) list.scrollTop += 10;
      const rows = [...list.querySelectorAll<HTMLElement>('.library-item[data-doc-id]')];
      for (let i = 0; i < rows.length; i++) {
        const currentRect = rows[i]!.getBoundingClientRect();
        if (clientY < currentRect.top + currentRect.height / 2) return i;
      }
      return rows.length;
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown);
    };

    const onMove = (moveEvent: PointerEvent) => {
      if (!active) {
        if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 6) return;
        active = true;
      }
      moveEvent.preventDefault();
      latestInsert = computeInsertIndex(moveEvent.clientY);
      setLibraryDrag({
        item,
        fromIndex,
        insertIndex: latestInsert,
        x: moveEvent.clientX - offsetX,
        y: moveEvent.clientY - offsetY,
        width: rowWidth,
      });
    };

    const onUp = () => {
      cleanup();
      if (!active) return;
      suppressLibraryClick.current = true;
      window.setTimeout(() => { suppressLibraryClick.current = false; }, 0);
      setLibraryDrag(null);
      moveLibraryItem(fromIndex, latestInsert);
    };

    const onCancel = () => {
      cleanup();
      if (active) setLibraryDrag(null);
    };

    const onKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === 'Escape') onCancel();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown);
  }

  function startSidebarResize(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || window.matchMedia(NARROW).matches) return;
    event.preventDefault();
    setResizingSidebar(true);
    let latestWidth = sidebarWidth;
    const onMove = (moveEvent: PointerEvent) => {
      latestWidth = clampSidebarWidth(moveEvent.clientX);
      setSidebarWidth(latestWidth);
    };
    const onUp = () => {
      setResizingSidebar(false);
      try { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(latestWidth)); } catch { /* Ignore storage failures. */ }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  /** A click on the page goes back to reading; one on a control, or that ends a text selection, does not. */
  function closeDrawerFromPage(event: React.MouseEvent) {
    if ((event.target as HTMLElement).closest('button, a, select, label, .lightbox-backdrop')) return;
    if (globalThis.document.getSelection()?.isCollapsed === false) return;
    closeDrawer();
  }

  const hasDesktopPdf = Boolean(desktopReader());

  const openSettings = () => { setSettingsOpen(true); if (!sidebarInMargin) setMobileSidebar(false); };
  const translatedCount = document?.blocks.filter((block, index) => isBlockTranslatable(block, frontMatter.get(index)) && Object.hasOwn(units, block.id)).length ?? 0;
  const totalCount = document?.blocks.filter((block, index) => isBlockTranslatable(block, frontMatter.get(index))).length ?? 0;
  const running = isRunning(job);
  const unreadChapters = chapters.some(item => item.parsed === false);
  const chapterStat = chapter ? chapterStats[chapter.id] : undefined;
  const bookTotals = chapters.reduce((sum, item) => ({ done: sum.done + (chapterStats[item.id]?.translated ?? 0), total: sum.total + (chapterStats[item.id]?.total ?? 0) }), { done: 0, total: 0 });
  const chapterComplete = !!chapter && chapter.parsed !== false && !document?.parsing && !!chapterStat && chapterStat.translated >= chapterStat.total;
  // Once every block is translated there is nothing left for the button to do.
  const complete = !!document && !document.parsing && (multiChapter ? !unreadChapters && bookTotals.total > 0 && bookTotals.done >= bookTotals.total : totalCount > 0 && translatedCount >= totalCount);
  // A book can be downloaded with the chapters translated so far.
  const canDownload = !!document && !document.parsing && !exporting && !running && (multiChapter ? bookTotals.done > 0 || (mode === 'source' && document.blocks.length > 0)
    : mode === 'source' ? document.blocks.length > 0 : totalCount === 0 ? document.blocks.length > 0 : translatedCount >= totalCount);
  const canTranslate = !!health?.provider.configured;
  const documentTitle = document ? document.metadata?.title || document.name : '';
  // The server's progress counts pages still being read, so it never runs ahead and falls back.
  const progress = Math.min(100, Math.round((job?.progress ?? (job?.total ? job.completed / job.total : 0)) * 100));
  const offline = !health && !healthLoading;
  const demo = health?.provider.kind === 'demo';
  const sidebarShortcut = fullscreen ? 'Meta+B Control+B' : undefined;
  // In the top bar of the window, and in the document's toolbar in full screen.
  const expandSidebar = <button ref={expandButton} className="icon-button sidebar-expand" aria-label={t('expandSidebar')} title={t('expandSidebar')} aria-expanded={false} aria-controls="sidebar" aria-keyshortcuts={sidebarShortcut} onClick={() => setSidebarCollapsed(false)}><PanelLeft size={fullscreen ? 17 : 20} /></button>;

  return (
    <div
      className={`app-shell ${collapsed ? 'sidebar-collapsed' : ''}${sidebarInMargin && mobileSidebar ? ' sidebar-in-margin' : ''}${resizingSidebar ? ' sidebar-resizing' : ''}${libraryDrag ? ' library-dragging' : ''}`}
      style={{ '--sidebar-width': `${sidebarWidth}px` } as CSSProperties}
    >
      <input
        ref={fileInput}
        className="visually-hidden"
        tabIndex={-1}
        type="file"
        multiple
        accept=".pdf,.epub,.txt,.md,.markdown,.html,.htm,.docx"
        aria-label={t('importDocument')}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          importFiles(files, { openSingle: true });
        }}
      />
      {mobileSidebar && <button className="sidebar-scrim" aria-label={t('closeLibrary')} onClick={closeDrawer} />}
      <aside
        id="sidebar"
        className={`sidebar ${mobileSidebar ? 'is-open' : ''}${sidebarFileDrag ? ' file-dragging' : ''}`}
        onDragEnter={(event) => {
          if (!hasDraggedFiles(event.dataTransfer)) return;
          event.preventDefault();
          setSidebarFileDrag(true);
        }}
        onDragOver={(event) => {
          if (!hasDraggedFiles(event.dataTransfer)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          if (!sidebarFileDrag) setSidebarFileDrag(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node)) setSidebarFileDrag(false);
        }}
        onDrop={(event) => {
          if (!hasDraggedFiles(event.dataTransfer)) return;
          event.preventDefault();
          setSidebarFileDrag(false);
          importFiles(event.dataTransfer.files, { openSingle: false });
        }}
      >
        <div className="sidebar-head">
          <span className="brand" aria-hidden="true"><BrandMark size={28} /></span>
          <button ref={collapseButton} className="icon-button sidebar-toggle" aria-label={t('collapseSidebar')} title={t('collapseSidebar')} aria-expanded={true} aria-controls="sidebar" aria-keyshortcuts={sidebarShortcut} onClick={() => window.matchMedia(NARROW).matches ? closeDrawer() : setSidebarCollapsed(true)}><PanelLeft size={20} /></button>
        </div>
        <div className="library-heading">
          <Segmented
            className="sidebar-segmented"
            label={t('sidebarView')}
            value={sidebarTab}
            onChange={changeSidebarTab}
            options={[['library', t('library')], ['outline', t('outline')]]}
          />
          {sidebarTab === 'library' ? (
            <div className="sidebar-heading-actions">
              <button ref={searchToggle} type="button" className={`icon-button ${searchOpen ? 'selected' : ''}`} aria-label={t('searchDocuments')} aria-expanded={searchOpen} title={t('searchDocuments')} onClick={toggleSearch}><Search size={16} /></button>
              <button className="icon-button" aria-label={t('newDocument')} title={t('newDocument')} onClick={() => fileInput.current?.click()} disabled={busy === 'upload'}><Plus size={18} /></button>
            </div>
          ) : collapsibleOutlineIds.length > 0 && (
            <div className="sidebar-heading-actions">
              <button
                type="button"
                className="icon-button outline-collapse-all"
                aria-label={t(allOutlineCollapsed ? 'expandAllSections' : 'collapseAllSections')}
                title={t(allOutlineCollapsed ? 'expandAllSections' : 'collapseAllSections')}
                onClick={toggleAllOutlineSections}
              >
                <OutlineFoldIcon expanded={!allOutlineCollapsed} />
              </button>
            </div>
          )}
        </div>
        {sidebarTab === 'library' ? <div className="sidebar-pane sidebar-pane-library">
          <div className={`sidebar-search-slot${searchOpen ? ' is-open' : ''}`} aria-hidden={!searchOpen || undefined}>
            <div className="sidebar-search-slot-inner">
              {searchMounted && (
                <div ref={searchBox} className="sidebar-search">
                  <Search size={14} aria-hidden="true" />
                  <input
                    ref={searchInput}
                    type="search"
                    value={searchQuery}
                    tabIndex={searchOpen ? 0 : -1}
                    aria-label={t('searchDocuments')}
                    aria-activedescendant={searchOpen && activeSearchItem ? `library-option-${activeSearchItem.id}` : undefined}
                    onChange={(event) => {
                      setSearchQuery(event.target.value);
                      setSearchActiveId(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                        if (!visibleLibrary.length) return;
                        event.preventDefault();
                        const step = event.key === 'ArrowDown' ? 1 : -1;
                        const nextIndex = activeSearchIndex < 0
                          ? (step > 0 ? 0 : visibleLibrary.length - 1)
                          : (activeSearchIndex + step + visibleLibrary.length) % visibleLibrary.length;
                        setSearchActiveId(visibleLibrary[nextIndex]!.id);
                        return;
                      }
                      if (event.key === 'Enter') {
                        if (!activeSearchItem || busy === 'upload') return;
                        event.preventDefault();
                        void selectDocument(activeSearchItem.id);
                        return;
                      }
                      if (event.key !== 'Escape') return;
                      event.stopPropagation();
                      if (searchQuery) { setSearchQuery(''); setSearchResults(null); setSearchActiveId(null); }
                      else closeSearch();
                    }}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className="icon-button sidebar-search-clear"
                      tabIndex={searchOpen ? 0 : -1}
                      aria-label={t('clearSearch')}
                      onClick={() => { setSearchQuery(''); setSearchResults(null); setSearchActiveId(null); searchInput.current?.focus({ preventScroll: true }); }}
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
          <ul ref={libraryList} className="library-list">
            {!trimmedQuery && pendingUploads.map((item) => (
              <li key={item.id} className="library-item library-item-uploading" aria-busy="true">
                <div className="library-open">
                  <strong>{item.name}</strong>
                  <small>{item.format}</small>
                </div>
                <span className="library-upload-spinner" aria-hidden="true">
                  <LoaderCircle className="spin" size={15} />
                </span>
              </li>
            ))}
            {visibleLibrary.length === 0 && trimmedQuery ? (
              <li className="sidebar-empty">{t('noMatchingDocuments')}</li>
            ) : visibleLibrary.map((item, index) => {
              const isSelected = document?.id === item.id;
              const isSearchActive = searchOpen && activeSearchItem?.id === item.id;
              const isDragging = libraryDrag?.item.id === item.id;
              const showDropLine = libraryDrag !== null && libraryDrag.insertIndex !== libraryDrag.fromIndex && libraryDrag.insertIndex !== libraryDrag.fromIndex + 1;
              const dropBefore = showDropLine && libraryDrag.insertIndex === index;
              const dropAfter = showDropLine && libraryDrag.insertIndex === visibleLibrary.length && index === visibleLibrary.length - 1;
              return (
                <li
                  key={item.id}
                  id={searchOpen ? `library-option-${item.id}` : undefined}
                  data-doc-id={item.id}
                  data-search-active={isSearchActive ? 'true' : undefined}
                  className={`library-item${isSelected ? ' selected' : ''}${isSearchActive ? ' search-active' : ''}${isDragging ? ' is-dragging' : ''}${dropBefore ? ' drag-over-before' : ''}${dropAfter ? ' drag-over-after' : ''}`}
                  onPointerMove={() => { if (searchOpen && searchActiveId !== item.id) setSearchActiveId(item.id); }}
                  onPointerDown={(event) => startLibraryDrag(event, item, index)}
                >
                  <button
                    className="library-open"
                    onClick={() => { if (!suppressLibraryClick.current) void selectDocument(item.id); }}
                    disabled={busy === 'upload'}
                    aria-current={isSelected ? 'true' : undefined}
                  >
                    <strong>{item.name}</strong>
                    <small>{item.format.toUpperCase()}</small>
                  </button>
                  <button className="icon-button library-delete" aria-label={t('deleteDocument', { name: item.name })} title={t('deleteDocument', { name: item.name })} onClick={() => void removeDocument(item)}><Trash2 size={15} /></button>
                </li>
              );
            })}
          </ul>
        </div> : (
          <nav ref={outlineNav} className="sidebar-pane sidebar-pane-outline outline-list" aria-label={t('outline')}>
            {outline.length === 0 ? (
              <p className="sidebar-empty">{t('noHeadings')}</p>
            ) : (
              <OutlineTree
                nodes={outline}
                collapsed={collapsedSections}
                onToggle={toggleOutlineSection}
                onSelect={selectOutlineItem}
              />
            )}
          </nav>
        )}
        <div className="sidebar-footer">
          <ProviderMenu health={health} loading={healthLoading} onChanged={() => void refreshHealth(true)} onSettings={openSettings} />
          <SettingsMenu onServiceSettings={openSettings} />
        </div>
        {sidebarFileDrag && (
          <div className="sidebar-drop-overlay" aria-hidden="true">
            <Upload size={22} strokeWidth={1.7} />
            <strong>{t('dropHere')}</strong>
          </div>
        )}
        <div
          className="sidebar-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label={t('resizeSidebar')}
          onPointerDown={startSidebarResize}
          onDoubleClick={() => {
            setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
            try { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(DEFAULT_SIDEBAR_WIDTH)); } catch { /* Ignore storage failures. */ }
          }}
        />
      </aside>

      <main className="main-workspace" onClick={fullscreen && mobileSidebar ? closeDrawerFromPage : undefined}>
        <header className="topbar page-heading">
          <button className="icon-button mobile-menu" aria-label={t('openLibrary')} onClick={() => setMobileSidebar(true)}><MenuIcon size={20} /></button>
          {collapsed && !fullscreen && expandSidebar}
          {/* The open document's name is the page heading; without one it is the document list. */}
          <h1 title={document?.name}>{documentTitle || t('documents')}</h1>
        </header>

        <div className="workspace-content">
          {offline && <div className="message warning"><AlertCircle size={18} /><span>{t('serverOfflineTitle')}</span><button className="text-button" onClick={() => void refreshHealth()}><RefreshCw size={14} />{t('reconnect')}</button></div>}
          {demo && <div className="message warning"><AlertCircle size={18} /><span>{t('demoTitle')}</span><button className="text-button" onClick={openSettings}>{t('setupProvider')}</button></div>}
          {error && <div ref={errorBar} className="message error" role="alert"><AlertCircle size={18} /><span>{showMessage(error, t)}</span><button className="icon-button" aria-label={t('dismissError')} onClick={() => setError('')}><X size={16} /></button></div>}

          {!document && !busy ? (
            <section className={`dropzone ${dragging ? 'dragging' : ''}`} onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }} onDrop={(event) => { event.preventDefault(); setDragging(false); importFiles(event.dataTransfer.files, { openSingle: true }); }}>
              <Upload size={28} strokeWidth={1.6} aria-hidden="true" />
              <h2>{dragging ? t('dropHere') : t('dropDocument')}</h2>
              <button className="button primary" onClick={() => fileInput.current?.click()}>{t('chooseDocument')}</button>
            </section>
          ) : busy ? (
            <section className="loading-card" role="status"><LoaderCircle className="spin" size={28} /><span>{t(busy === 'upload' ? 'preparingDocument' : 'openingDocument')}</span></section>
          ) : document && (
            <section ref={readerCard} className="reader-card">
              <div className="translation-toolbar">
                {fullscreen && !mobileSidebar && expandSidebar}
                {/* Full screen shows the document alone: its name in place of the reading controls. */}
                {fullscreen
                  ? <h2 className="fullscreen-title" title={document.name}>{documentTitle}</h2>
                  : <div className="language-group">
                    <Segmented label={t('readingMode')} value={mode} onChange={setMode} options={[['bilingual', t('bilingual')], ['translated', t('translation')], ['source', t('source')]]} />
                  </div>}
                <div className="toolbar-actions">
                  {document.format.toLowerCase() === 'pdf' && <button className={`icon-button original-toggle ${original && !originalClosing ? 'selected' : ''}`} aria-pressed={original && !originalClosing} aria-label={t('originalPdf')} title={t('originalPdf')} onClick={toggleOriginal}><Columns2 size={17} /></button>}
                  <Menu className="download-menu" label={t('download')} title={t('download')} disabled={!canDownload} button={() => exporting ? <LoaderCircle className="spin" size={17} /> : <ArrowDownToLine size={17} />}>
                    {(close) => <>
                      {hasDesktopPdf && <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); void exportPdf(); }}><span className="menu-label"><span>PDF</span></span></button>}
                      {(book ? ['epub', 'md', 'html'] as const : ['md', 'html'] as const).map(format => <button key={format} type="button" role="menuitem" className="menu-item" onClick={() => { close(); void download(format); }}><span className="menu-label"><span>{format === 'epub' ? 'EPUB' : format === 'md' ? 'Markdown' : 'HTML'}</span></span></button>)}
                    </>}
                  </Menu>
                  <button className="icon-button" disabled={running || exporting} aria-label={t('pdfPrint')} title={t('pdfPrint')} onClick={() => void exportPdf()}><Printer size={17} /></button>
                  {globalThis.document.fullscreenEnabled && <button className="icon-button" aria-label={t(fullscreen ? 'exitFullScreen' : 'fullScreen')} title={t(fullscreen ? 'exitFullScreen' : 'fullScreen')} onClick={() => void toggleFullscreen()}>{fullscreen ? <Minimize size={17} /> : <Maximize size={17} />}</button>}
                </div>
              </div>
              {(running || !complete) && (
                <div className="translation-bar">
                  <label className="toolbar-target">
                    <span>{t('translateTo')}</span>
                    <select value={target} disabled={!!busy || running} aria-label={t('targetLanguage')} onChange={(event) => changeTarget(event.target.value)}>
                      {!LANGUAGES.some(([code]) => code === target) && <option value={target}>{target}</option>}
                      {LANGUAGES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                    </select>
                  </label>
                  {running
                    ? <button className="button primary" onClick={() => void stop()}>{t('stop')}</button>
                    : multiChapter ? (
                      <div className="book-actions">
                        {!complete && <button className={`button ${chapter && !chapterComplete ? 'outline' : 'primary'}`} onClick={() => void translate({ resume: true })} disabled={!canTranslate || (!unreadChapters && bookTotals.total === 0)}>{t(bookTotals.done > 0 ? 'continueBook' : 'translateBook')}</button>}
                        {chapter && !chapterComplete && <button className="button primary" onClick={() => void translate({ chapterId: chapter.id, resume: true })} disabled={!canTranslate}>{t(chapterStat?.translated ? 'continueChapter' : 'translateChapter')}</button>}
                      </div>
                    ) : <button className="button primary" onClick={() => void translate(book ? { resume: true } : {})} disabled={!canTranslate || totalCount === 0}>{t(book ? (translatedCount > 0 ? 'continueBook' : 'translateBook') : translatedCount > 0 ? 'translateAgain' : 'translateDocument')}</button>}
                </div>
              )}
              {running && (
                <div
                  className="translation-progress"
                  role="progressbar"
                  aria-label={t('translatingTo', { language: languageName(target) })}
                  aria-valuenow={job?.total === 0 && unreadChapters ? undefined : progress}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div className="progress-track">
                    <div
                      className={job?.total === 0 && unreadChapters ? 'indeterminate' : undefined}
                      style={job?.total === 0 && unreadChapters ? undefined : { width: `${progress}%` }}
                    />
                  </div>
                </div>
              )}
              <div className={`reading-layout ${original && !originalClosing ? 'with-original' : ''}`}>
                {original && <div className={`original-preview ${originalClosing ? 'closing' : ''}`}><iframe title={t('originalTitle', { name: document.name })} src={`/api/documents/${encodeURIComponent(document.id)}/source${chapter?.startPage ? `#page=${chapter.startPage}` : ''}`} /></div>}
                <article className={`paper mode-${mode}${frontMatter.size ? ' has-front-matter' : ''}${printing ? ' printing' : ''}`} lang={mode === 'translated' ? target : 'und'}>
                  <div className="print-title"><h1>{documentTitle}</h1><p>{languageName(target)}</p></div>
                  {chapterLoading || chapterUnread ? (!error || chapterLoading) && <div className="loading-card" role="status" aria-label={t(chapterLoading === 'load' ? 'openingDocument' : 'parsingChapter')}><LoaderCircle className="spin" size={24} /></div>
                  : document.blocks.length === 0 ? <div className="no-text"><h3>{t('noReadableText')}</h3><p>{t('needsOcr')}</p></div> : document.blocks.map((block, index) => <ReadingBlock key={block.id} documentId={document.id} block={block} translation={units[block.id]} mode={mode} language={target} frontMatter={frontMatter.get(index)} frame={frameClasses(document.blocks, index)} onZoom={openLightbox} />)}
                  {document.parsing && (
                    <div className="parsing-indicator" role="status" aria-label={t('preparingDocument')}>
                      <span /><span /><span /><span />
                    </div>
                  )}
                  {(previousChapter || nextChapter) && !chapterLoading && (
                    <nav className="chapter-nav" aria-label={t('chapters')}>
                      {previousChapter ? (
                        <button type="button" className="chapter-nav-button prev" aria-label={`${t('previousChapter')}: ${chapterName(previousChapter)}`} onClick={() => void selectChapter(previousChapter.id)}>
                          <ChevronLeft size={18} /><strong>{chapterName(previousChapter)}</strong>
                        </button>
                      ) : <span />}
                      {nextChapter && (
                        <button type="button" className="chapter-nav-button next" aria-label={`${t('nextChapter')}: ${chapterName(nextChapter)}`} onClick={() => void selectChapter(nextChapter.id)}>
                          <strong>{chapterName(nextChapter)}</strong><ChevronRight size={18} />
                        </button>
                      )}
                    </nav>
                  )}
                </article>
              </div>
              {lightbox && <ImageLightbox image={lightbox} onClose={closeLightbox} />}
            </section>
          )}
        </div>
      </main>

      {settingsOpen && <ReaderPanel target={target} onClose={() => setSettingsOpen(false)} onProviderChanged={() => void refreshHealth(true)} />}
      {libraryDrag && (
        <div
          className="library-drag-ghost"
          aria-hidden="true"
          style={{ width: `${libraryDrag.width}px`, transform: `translate3d(${libraryDrag.x}px, ${libraryDrag.y}px, 0)` }}
        >
          <strong>{libraryDrag.item.name}</strong>
          <small>{libraryDrag.item.format.toUpperCase()}</small>
        </div>
      )}
    </div>
  );
}

function App() {
  return <I18nProvider><ReaderApp /></I18nProvider>;
}

export default App;
