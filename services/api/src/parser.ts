import { createHash, randomUUID } from 'node:crypto';
import { extname, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  chaptersFromOutline, inferChapters, outlineChaptersByPage,
  type SourceDocument, type DocumentBlock, type DocumentChapter, type DocumentKind, type DocumentMetadata, type BlockType, type PdfOutlineEntry,
} from '@oit/core';
import { layoutBlocks, type PdfPage } from './pdf-text.ts';
import { arrangeBlocks } from './arrange.ts';
import { ListDepth, bulletGlyph, bulletItem, isBullet } from './list-marker.ts';
import { createMineruAccumulator, type MineruBlocks, type MineruOutput, type MineruService, type OcrMode, type PageSizes, type ReadPriority } from './mineru.ts';
import { parseEpub } from './epub.ts';
import { ASSET_NAME, type DocumentAsset } from './store.ts';
import { ClientError } from './errors.ts';

export interface ParsedDocument extends SourceDocument {
  assets: DocumentAsset[];
  /** Set when the result can be reused for another upload of the same file. */
  parserKey?: string;
}
const BLOCK_TYPES: BlockType[] = ['heading', 'paragraph', 'list', 'caption', 'reference', 'footnote', 'table', 'code', 'formula', 'figure'];

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const supported = ['.pdf', '.epub', '.txt', '.md', '.markdown', '.html', '.htm', '.docx'];

export const MAX_DOCUMENT_BYTES = 150 * 1024 * 1024;
export const MAX_PAGES = 2000;
export const MAX_BLOCKS = 50_000;
/** A PDF this long that is not a paper is read as a book, by chapter. */
const BOOK_PAGES = 40;

/** Bound declared ZIP expansion before handing DOCX data to the parser. */
export function validateDocxArchive(input: Buffer): void {
  const end = input.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 22 > input.length || end + 22 + input.readUInt16LE(end + 20) !== input.length) throw new ClientError('DOCX has an invalid ZIP directory', 422);
  const count = input.readUInt16LE(end + 10);
  let offset = input.readUInt32LE(end + 16), expanded = 0;
  if (count > 2000 || count === 0 || offset === 0xffffffff || input.readUInt16LE(end + 4) !== 0) throw new ClientError('DOCX ZIP exceeds supported archive limits', 422);
  for (let entry = 0; entry < count; entry++) {
    if (offset + 46 > end || input.readUInt32LE(offset) !== 0x02014b50) throw new ClientError('DOCX has an invalid ZIP entry', 422);
    const size = input.readUInt32LE(offset + 24);
    expanded += size;
    if (size > 30 * 1024 * 1024 || expanded > 100 * 1024 * 1024 || (input.readUInt16LE(offset + 8) & 1)) throw new ClientError('DOCX is encrypted or exceeds the expanded-size limit', 422);
    offset += 46 + input.readUInt16LE(offset + 28) + input.readUInt16LE(offset + 30) + input.readUInt16LE(offset + 32);
  }
  if (offset > end) throw new ClientError('DOCX has an invalid ZIP directory size', 422);
}

/** The marker, indent and text of a line that opens a list item in Markdown or plain text. */
function listLine(line: string): { marker: string; indent: number; text: string } | undefined {
  // `* * *` and `---` are rules, and `**bold**` opens a paragraph.
  if (/^\s*(?:([-*_])\s*)(?:\1\s*){2,}$/.test(line)) return undefined;
  const [, space, rest] = /^(\s*)(.*)$/s.exec(line)!;
  const indent = space!.replace(/\t/g, '    ').length;
  const item = /^([-*+]|\d{1,3}[.)])\s+(?=\S)/.exec(rest!);
  if (item) {
    const text = rest!.slice(item[0].length), box = /^\[([ xX])\]\s+/.exec(text);
    if (box) return { marker: box[1] === ' ' ? '☐' : '☑', indent, text: text.slice(box[0].length) };
    return { marker: /\d/.test(item[1]!) ? item[1]! : '•', indent, text };
  }
  const bullet = rest && isBullet([...rest][0]!) ? bulletItem(rest) : undefined;
  return bullet?.text ? { ...bullet, indent } : undefined;
}

export function markdownBlocks(markdown: string): Omit<DocumentBlock, 'id'>[] {
  const blocks: Omit<DocumentBlock, 'id'>[] = [];
  let lines: string[] = [], code: string[] | undefined, item: { marker: string; level: number } | undefined;
  // Two spaces already nest an item in Markdown.
  const depth = new ListDepth(1);
  const flush = () => {
    const text = lines.join('\n').trim();
    lines = [];
    if (text && item) blocks.push({ type: 'list', marker: item.marker, text, ...(item.level > 1 ? { level: item.level } : {}) });
    else if (text) { depth.reset(); blocks.push({ type: /^\|.*\|\s*\n\|?\s*:?-/.test(text) ? 'table' : 'paragraph', text }); }
    item = undefined;
  };
  for (const line of markdown.replace(/\r\n/g, '\n').split('\n')) {
    if (/^\s*```/.test(line)) {
      if (code) { blocks.push({ type: 'code', text: code.join('\n') }); code = undefined; }
      else { flush(); code = []; }
    } else if (code) code.push(line);
    else if (/^#{1,6}\s/.test(line)) {
      flush(); depth.reset(); const match = /^(#{1,6})\s+(.*)$/.exec(line)!;
      blocks.push({ type: 'heading', text: match[2]!, level: match[1]!.length });
    } else if (!line.trim()) flush();
    else {
      const next = listLine(line);
      // A wrapped line of prose can start with a year or a number: only a list that begins at 1 follows text directly.
      if (next && (item || !lines.length || !/^\d/.test(next.marker) || /^1[.)]$/.test(next.marker))) {
        flush();
        item = { marker: next.marker, level: depth.next(next.indent, Infinity) };
        lines.push(next.text);
      } else lines.push(item ? line.trim() : line);
    }
  }
  if (code) blocks.push({ type: 'code', text: code.join('\n') });
  flush();
  return blocks;
}

export function htmlToText(input: string): string {
  // No HTML is executed or mounted. This adapter intentionally extracts prose only.
  const lists: Array<{ next?: number }> = [];
  return input.replace(/[\uE000\uE001]/g, '').replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    // Items keep their marker and depth as Markdown; the private-use pair holds them until the tags are gone.
    .replace(/<(\/?)(ul|ol|menu|li)\b([^>]*)>/gi, (_, close: string, tag: string, attributes: string) => {
      if (tag.toLowerCase() !== 'li') {
        if (close) lists.pop();
        else lists.push(tag.toLowerCase() === 'ol' ? { next: Number(/\bstart\s*=\s*["']?(\d{1,3})\b/i.exec(attributes)?.[1] ?? 1) } : {});
        return '\n\n';
      }
      if (close) return '\n\n';
      const list = lists.at(-1);
      return `\n\n\uE000${'    '.repeat(Math.max(0, lists.length - 1))}${list?.next === undefined ? '-' : `${list.next++}.`}\uE001`;
    })
    .replace(/<h([1-6])\b[^>]*>/gi, (_, n: string) => `\n\n${'#'.repeat(Number(n))} `)
    .replace(/<\/(?:p|div|h[1-6]|section|article|tr)>/gi, '\n\n')
    .replace(/<br\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, '')
    .replace(/\uE000([^\uE001]*)\uE001\s*/g, '$1 ')
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp);|&#(?:x[0-9a-f]+|\d+);/gi, entity => {
      const named: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' };
      if (named[entity.toLowerCase()]) return named[entity.toLowerCase()]!;
      const raw = entity.slice(2, -1), code = raw[0]?.toLowerCase() === 'x' ? parseInt(raw.slice(1), 16) : parseInt(raw, 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

/** Bumped when parsing changes, so cached results and block IDs from older parsers are not reused. */
const PARSER_VERSION = 'parser-v12';
export const sourceHash = (input: Buffer) => hash(input);

function basicFormat(extension: string): string {
  if (extension === '.htm') return 'html';
  if (extension === '.markdown') return 'md';
  return extension.slice(1) || 'txt';
}

/**
 * The parser and settings a file would be read with. Two uploads of the same file
 * with the same key produce the same blocks, so the second can reuse the first.
 */
export function parserKey(name: string, env: NodeJS.ProcessEnv = process.env, kind?: DocumentKind): string {
  const extension = extname(name).toLowerCase();
  if (extension === '.epub') return `epub:${PARSER_VERSION}`;
  const book = kind === 'book' ? ':book' : '';
  if (extension !== '.pdf') return `basic:${basicFormat(extension)}:${PARSER_VERSION}${book}`;
  if (env.PARSER === 'mineru') return `mineru:${env.MINERU_TIER || 'basic'}:${PARSER_VERSION}${book}`;
  if (env.PARSER === 'docling') return `docling:${env.DOCLING_FORMULAS === 'local' ? 'local' : 'images'}:${PARSER_VERSION}${book}`;
  return `basic:pdf:${PARSER_VERSION}${book}`;
}

/** Word's own styles for a title and for nested lists, which carry no list level of their own. */
const DOCX_STYLES = ["p[style-name='Title'] => h1:fresh", ...[['Bullet', 'ul'], ['Number', 'ol']].flatMap(([style, list]) => [
  `p[style-name='List ${style} 2'] => ul|ol > li > ${list} > li:fresh`,
  `p[style-name='List ${style} 3'] => ul|ol > li > ul|ol > li > ${list} > li:fresh`,
])];

export interface ParseOptions {
  mineru?: MineruService;
  /** Explicitly mark an upload as a book/textbook so chapters are always constructed. */
  kind?: DocumentKind;
  /** Called with the pages read so far while a long PDF is read in parts. */
  onProgress?: (partial: ParsedDocument) => Promise<void> | void;
  signal?: AbortSignal;
}

type RawBlock = Omit<DocumentBlock, 'id'>;

const JUNK_TITLE = /^(?:untitled|document|microsoft word\b|powerpoint\b|latex\b|.*\.(?:pdf|docx?|tex|dvi|ps))$/i;

interface PdfOutlineNode { title?: string; dest?: string | unknown[] | null; items?: PdfOutlineNode[] }

async function loadPdf(input: Buffer) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(input), useSystemFonts: true, verbosity: 0 });
  const pdf = await task.promise.catch(() => { throw new ClientError('This PDF could not be opened. It may be damaged or password-protected.', 422); });
  if (pdf.numPages > MAX_PAGES) { await task.destroy(); throw new ClientError(`PDF exceeds ${MAX_PAGES}-page limit`, 422); }
  return { pdf, close: () => task.destroy() };
}

type OpenPdf = Awaited<ReturnType<typeof loadPdf>>['pdf'];

/** What a PDF says about itself: title and author, bookmarks, and whether it opens like a paper. */
interface PdfInfo { metadata?: DocumentMetadata; outline: PdfOutlineEntry[]; paper: boolean }
const NO_INFO: PdfInfo = { outline: [], paper: false };

async function pdfPageSizes(pdf: OpenPdf, fromPage = 1, toPage = pdf.numPages): Promise<PageSizes> {
  const sizes = new Map<number, [number, number]>();
  for (let number = fromPage; number <= Math.min(toPage, pdf.numPages); number++) {
    const { width, height } = (await pdf.getPage(number)).getViewport({ scale: 1 });
    sizes.set(number, [width, height]);
  }
  return sizes;
}

/** Sizes of the 1-based pages `[fromPage, toPage]` of a PDF file. */
export async function readPageSizes(input: Buffer, fromPage: number, toPage: number): Promise<PageSizes> {
  const { pdf, close } = await loadPdf(input);
  try { return await pdfPageSizes(pdf, fromPage, toPage); } finally { await close(); }
}

/** Whether the first page has an `Abstract` line with an abstract's worth of text after it. */
async function opensWithAbstract(pdf: OpenPdf): Promise<boolean> {
  const { items } = await (await pdf.getPage(1)).getTextContent();
  const lines = items.map(item => 'str' in item ? `${item.str}${item.hasEOL ? '\n' : ''}` : '').join('').split('\n');
  // Some journals space the word out: `A B S T R A C T`.
  const at = lines.findIndex(line => /^(?:abstract|摘要)(?:$|[.:：—–-])/i.test(line.replace(/\s+/g, '')));
  return at >= 0 && lines.slice(at).join(' ').length >= 200;
}

/** Bookmarks come as 1-based page anchors with their depth. */
async function pdfInfo(pdf: OpenPdf): Promise<PdfInfo> {
  let metadata: DocumentMetadata | undefined;
  try {
    const info = (await pdf.getMetadata()).info as Record<string, unknown> | undefined;
    const rawTitle = typeof info?.Title === 'string' ? info.Title.replace(/\s+/g, ' ').trim() : '';
    const rawAuthor = typeof info?.Author === 'string' ? info.Author.replace(/\s+/g, ' ').trim() : '';
    const title = rawTitle && !JUNK_TITLE.test(rawTitle) ? rawTitle.slice(0, 200) : undefined;
    const author = rawAuthor ? rawAuthor.slice(0, 200) : undefined;
    if (title || author) metadata = { ...(title ? { title } : {}), ...(author ? { author } : {}) };
  } catch { /* Metadata is optional. */ }

  const outline: PdfOutlineEntry[] = [];
  try {
    const raw = (await pdf.getOutline()) as PdfOutlineNode[] | null;
    if (Array.isArray(raw) && raw.length) {
      const resolvePage = async (dest: string | unknown[] | null | undefined): Promise<number | undefined> => {
        if (!dest) return undefined;
        let resolved: unknown[] | null = null;
        if (typeof dest === 'string') resolved = await pdf.getDestination(dest).catch(() => null);
        else if (Array.isArray(dest)) resolved = dest;
        const ref = resolved?.[0];
        if (!ref) return undefined;
        if (typeof ref === 'number' && Number.isInteger(ref) && ref >= 0) return ref + 1;
        if (typeof ref === 'object') {
          try {
            const index = await pdf.getPageIndex(ref as Parameters<typeof pdf.getPageIndex>[0]);
            if (Number.isInteger(index) && index >= 0) return index + 1;
          } catch { /* Ignore broken bookmark targets. */ }
        }
        return undefined;
      };
      const walk = async (nodes: PdfOutlineNode[], level: number) => {
        for (const node of nodes) {
          if (outline.length >= 400) return;
          const title = typeof node.title === 'string' ? node.title.replace(/\s+/g, ' ').trim() : '';
          const page = title ? await resolvePage(node.dest) : undefined;
          const hasChildren = Array.isArray(node.items) && node.items.length > 0;
          if (title && page !== undefined) outline.push({ title: title.slice(0, 160), page, level, ...(hasChildren ? { hasChildren } : {}) });
          if (level < 3 && hasChildren) await walk(node.items!, level + 1);
        }
      };
      await walk(raw, 1);
    }
  } catch { /* Outline is optional. */ }
  return { metadata, outline, paper: await opensWithAbstract(pdf).catch(() => false) };
}

/** Text-layer extraction for a 1-based page range `[fromPage, toPage]`. */
async function pdfTextBlocks(input: Buffer, fromPage = 1, toPage?: number): Promise<{ blocks: RawBlock[]; pageCount: number; info: PdfInfo }> {
  const { pdf, close } = await loadPdf(input);
  try {
    const info = fromPage === 1 && toPage === undefined ? await pdfInfo(pdf) : NO_INFO;
    const last = Math.min(pdf.numPages, toPage ?? pdf.numPages);
    const pages: PdfPage[] = [];
    for (let number = 1; number <= last; number++) {
      const page = await pdf.getPage(number);
      const { width, height } = page.getViewport({ scale: 1 });
      // Earlier pages stay empty, so page numbers still count from the first page.
      if (number < fromPage) { pages.push({ width, height, items: [] }); continue; }
      const content = await page.getTextContent();
      // A monospaced font marks code, which the layout pass keeps line by line.
      const items = content.items.filter(item => 'str' in item).map(item => {
        const mono = content.styles[item.fontName]?.fontFamily === 'monospace';
        // Word sets its second-level bullet as a letter o of a typewriter font.
        return { ...item, mono, ...(mono && item.str.trim() === 'o' ? { str: '◦' } : {}) };
      });
      pages.push({ width, height, items });
    }
    return { blocks: layoutBlocks(pages), pageCount: pdf.numPages, info };
  } finally { await close(); }
}

/**
 * MinerU reads the first pages on their own, then the rest a few pages at a time.
 * Chunks are converted incrementally in contiguous page order and released right after
 * emitting their new assets, keeping memory bounded even on 1,000-page textbooks.
 */
async function mineruInParts(
  name: string,
  input: Buffer,
  mineru: MineruService,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal | undefined,
  streaming: boolean,
  onPages: (parsed: MineruBlocks, pages: number, total: number, info: PdfInfo) => Promise<void>,
): Promise<MineruBlocks & { info: PdfInfo; stoppedAt?: number; error?: unknown }> {
  const [{ total, pageSizes, info }, whole] = await Promise.all([
    loadPdf(input).then(async ({ pdf, close }) => {
      try { return { total: pdf.numPages, pageSizes: await pdfPageSizes(pdf), info: await pdfInfo(pdf) }; }
      finally { await close(); }
    }),
    mineru.classify(input, signal),
  ]);
  // A file whose text layer MinerU trusts is read from it throughout, as MinerU reads it in
  // one go; otherwise each part is left to MinerU, whose verdict can differ page to page.
  const ocrMode = whole === 'txt' ? 'txt' : 'auto';
  const digest = hash(input);
  const first = Math.max(1, Number(env.MINERU_FIRST_PAGES) || 2);
  const size = Math.max(1, Number(env.MINERU_CHUNK_PAGES) || 8);
  const ranges: Array<[number, number]> = [];
  for (let start = 1; start <= total; start = ranges.at(-1)![1] + 1) ranges.push([start, Math.min(total, start + (start === 1 ? first : size) - 1)]);

  const accumulator = createMineruAccumulator('', pageSizes);
  const retainedAssets: DocumentAsset[] = [];

  // Read the opening pages first so the reader shows them in seconds and MinerU caches the PDF blob.
  const [firstStart, firstEnd] = ranges[0]!;
  signal?.throwIfAborted();
  const outputs: Array<MineruOutput | undefined> = new Array(ranges.length);
  // Somebody waits for a document they added, so it does not queue behind chapters read ahead for a translation.
  const readPart = async (range: string) => {
    const part = await mineru.turn({ urgent: true }, signal, () => mineru.read(name, input, range, signal, ocrMode, digest));
    return mineru.complete(input, part, signal);
  };
  const firstOutput = await readPart(ranges.length === 1 ? '' : `${firstStart}-${firstEnd}`);
  const firstChunk = accumulator.push(firstOutput.result, firstOutput.files);
  if (!streaming) retainedAssets.push(...firstChunk.assets);
  if (ranges.length === 1) return { ...firstChunk, pageCount: total, info };
  await onPages({ ...firstChunk, pageCount: total }, firstEnd, total, info);

  // Remaining chunks overlap while emitting progress strictly in contiguous page order.
  const parseConcurrency = Math.max(1, Math.min(4, Number(env.MINERU_PARSE_CONCURRENCY) || 2));
  let nextIndex = 1, emitted = 0;
  let failure: { index: number; error: unknown } | undefined;
  let emitChain: Promise<void> = Promise.resolve();
  let finalAssets: DocumentAsset[] = [];

  const flushReady = () => {
    emitChain = emitChain.then(async () => {
      while (emitted + 1 < ranges.length && outputs[emitted + 1] && (!failure || emitted + 1 < failure.index)) {
        emitted++;
        const next = outputs[emitted]!;
        // Release raw ZIP image buffers immediately once converted into DocumentAssets.
        outputs[emitted] = undefined;
        const step = accumulator.push(next.result, next.files);
        if (!streaming) retainedAssets.push(...step.assets);
        if (emitted < ranges.length - 1) {
          await onPages({ ...step, pageCount: total }, ranges[emitted]![1], total, info);
        } else {
          finalAssets = step.assets;
        }
      }
    });
    return emitChain;
  };

  await Promise.all(Array.from({ length: Math.min(parseConcurrency, ranges.length - 1) }, async () => {
    for (;;) {
      const index = nextIndex++;
      if (index >= ranges.length || (failure && index > failure.index)) return;
      signal?.throwIfAborted();
      const [start, end] = ranges[index]!;
      try {
        outputs[index] = await readPart(`${start}-${end}`);
        await flushReady();
      } catch (error) {
        if (signal?.aborted) throw error;
        if (!failure || index < failure.index) failure = { index, error };
        return;
      }
    }
  }));
  await emitChain;
  const snapshot = accumulator.snapshot();
  if (failure) {
    return { blocks: snapshot.blocks, assets: streaming ? finalAssets : retainedAssets, pageCount: total, info, stoppedAt: ranges[failure.index]![0], error: failure.error };
  }
  return { blocks: snapshot.blocks, assets: streaming ? finalAssets : retainedAssets, pageCount: total, info };
}

/** Chapters by the PDF's bookmarks, or else by its headings. A figure moved to its text says nothing about where a page starts. */
function buildChapters(
  blocks: RawBlock[],
  outline: PdfOutlineEntry[],
  options: { forceBook: boolean; pageCount?: number; name: string },
): DocumentChapter[] | undefined {
  const flow = blocks.map(({ page, ...block }) => page === undefined || ['figure', 'table', 'caption'].includes(block.type) ? block : { ...block, page });
  return chaptersFromOutline(flow, outline) ?? inferChapters(flow, { force: options.forceBook, pageCount: options.pageCount, name: options.name });
}

export async function parseDocument(name: string, input: Buffer, env: NodeJS.ProcessEnv = process.env, options: ParseOptions = {}): Promise<ParsedDocument> {
  const extension = extname(name).toLowerCase();
  if (!supported.includes(extension)) throw new ClientError('Supported formats: PDF, EPUB, TXT, Markdown, HTML and DOCX', 415);
  if (!input.length) throw new ClientError('Document is empty');
  if (input.length > MAX_DOCUMENT_BYTES) throw new ClientError('Document exceeds 150 MB limit', 413);
  if (extension === '.pdf' && !input.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new ClientError('File does not contain a PDF header', 422);

  const id = randomUUID(), createdAt = new Date().toISOString(), digest = hash(input);
  let raw: RawBlock[] = [];
  let assets: DocumentAsset[] = [];
  const warnings: string[] = [];
  let pageCount: number | undefined;
  let metadata: DocumentMetadata | undefined;
  let chapters: DocumentChapter[] | undefined;
  let info = NO_INFO;
  let parser = 'basic';
  const requestedBook = options.kind === 'book' || extension === '.epub';

  // IDs come from the order the parser read the blocks in, so they hold while later pages
  // arrive and move a figure or complete a paragraph.
  const identify = (blocks: RawBlock[], engine: string): DocumentBlock[] => {
    const identified = blocks.map((block, index) => ({ ...block, id: hash(`${digest}:${PARSER_VERSION}:${engine}:${index}`).slice(0, 24) }));
    return extension === '.pdf' ? arrangeBlocks(identified) : identified;
  };
  // Papers have bookmarks too. A PDF is split into chapters only when it is a book: added as
  // one, or of a book's length and without an abstract on its first page.
  const pdfChapters = (blocks: RawBlock[], info: PdfInfo) => {
    if (!requestedBook && ((pageCount ?? 0) < BOOK_PAGES || info.paper)) return undefined;
    const found = buildChapters(blocks, info.outline, { forceBook: requestedBook, pageCount, name });
    return requestedBook || (found?.length ?? 0) >= 2 ? found : undefined;
  };
  const assemble = (blocks: DocumentBlock[], chunkAssets: DocumentAsset[], currentChapters?: DocumentChapter[], currentMeta?: DocumentMetadata): ParsedDocument => {
    const book = requestedBook || (extension === '.pdf' && Boolean(currentChapters?.length));
    return {
      id, name, format: extension.slice(1),
      ...(book ? { kind: 'book' as const } : {}),
      sourceHash: digest, pageCount,
      ...(book && currentMeta && Object.keys(currentMeta).length ? { metadata: currentMeta } : {}),
      ...(currentChapters?.length ? { chapters: currentChapters } : {}),
      blocks, warnings: [...warnings], createdAt, assets: chunkAssets,
    };
  };

  if (extension === '.epub') {
    const epub = parseEpub(input, name);
    raw = epub.blocks;
    assets = epub.assets;
    chapters = epub.chapters;
    metadata = epub.metadata;
    warnings.push(...epub.warnings);
    parser = 'epub';
  } else {
    // Large PDF textbooks with embedded bookmarks open instantly with their full Table of Contents
    // and parse individual chapters on demand with MinerU, instead of blocking 10+ minutes upfront.
    if (extension === '.pdf' && env.PARSER === 'mineru' && options.mineru) {
      try {
        const pdfMeta = await loadPdf(input).then(async ({ pdf, close }) => {
          try { return { pages: pdf.numPages, ...(await pdfInfo(pdf)) }; }
          finally { await close(); }
        });
        const deferredChapters = pdfMeta.pages >= BOOK_PAGES && (requestedBook || !pdfMeta.paper) ? outlineChaptersByPage(pdfMeta.outline, pdfMeta.pages) : undefined;
        if (deferredChapters && deferredChapters.length >= 2) {
          const whole = await options.mineru.classify(input, options.signal);
          const ocrMode: OcrMode = whole === 'txt' ? 'txt' : 'auto';
          return {
            id, name, format: 'pdf', kind: 'book', sourceHash: digest, pageCount: pdfMeta.pages,
            ...(pdfMeta.metadata && Object.keys(pdfMeta.metadata).length ? { metadata: pdfMeta.metadata } : {}),
            chapters: deferredChapters,
            blocks: [],
            warnings: [],
            createdAt,
            assets: [],
            pdfOcrMode: ocrMode,
            parserKey: parserKey(name, env, options.kind),
          };
        }
      } catch (error) {
        if (error instanceof ClientError || options.signal?.aborted) throw error;
        // Fall through to the standard engine loop so MinerU errors degrade cleanly to Docling/basic.
      }
    }

    // Layout parsers from the configured one down; one that fails hands over with a note.
    const engines = extension !== '.pdf' ? [] : env.PARSER === 'mineru' ? ['mineru', ...(env.DOCLING_PYTHON ? ['docling'] : [])] : env.PARSER === 'docling' ? ['docling'] : [];
    for (const engine of engines) {
      try {
        if (engine === 'mineru') {
          if (!options.mineru) throw new Error('the MinerU service is not available');
          const result = await mineruInParts(name, input, options.mineru, env, options.signal, Boolean(options.onProgress), async (partial, pages, total, partialInfo) => {
            pageCount = total;
            const arranged = identify(partial.blocks, 'mineru');
            await options.onProgress?.({ ...assemble(arranged, partial.assets, pdfChapters(arranged, partialInfo), partialInfo.metadata), parsing: { pages, total } });
          });
          raw = result.blocks; pageCount = result.pageCount; assets = result.assets; info = result.info; parser = engine;
          if (result.stoppedAt) {
            // Pages MinerU could not finish come from the text layer instead.
            raw = [...raw, ...(await pdfTextBlocks(input, result.stoppedAt)).blocks];
            warnings.push(`MinerU stopped at page ${result.stoppedAt} (${result.error instanceof Error ? result.error.message : 'unknown error'}), so pages ${result.stoppedAt}–${result.pageCount} were read from the text layer without formulas.`);
          }
        } else {
          const [result, found] = await Promise.all([
            docling(input, env),
            loadPdf(input).then(async ({ pdf, close }) => { try { return await pdfInfo(pdf); } finally { await close(); } }).catch(() => NO_INFO),
          ]);
          raw = result.blocks; pageCount = result.pageCount; assets = result.assets; info = found; parser = engine;
        }
        break;
      } catch (error) {
        if (error instanceof ClientError || options.signal?.aborted) throw error;
        warnings.push(`${engine === 'mineru' ? 'MinerU' : 'Docling'} could not read this PDF (${error instanceof Error ? error.message : 'unknown error'}), so a simpler parser was used.`);
      }
    }
    if (extension === '.pdf') {
      if (parser === 'basic') {
        const result = await pdfTextBlocks(input);
        raw = result.blocks; pageCount = result.pageCount; info = result.info;
        warnings.push('Built-in PDF extraction reads the text layer only: figures, formulas and table grids need the MinerU or Docling parser.');
      }
      metadata = info.metadata;
    } else if (extension === '.docx') {
      validateDocxArchive(input);
      const mammoth = await import('mammoth');
      // Headings and lists are only in the HTML; its images would be inlined, and they are not kept.
      const result = await mammoth.convertToHtml({ buffer: input }, { styleMap: DOCX_STYLES, convertImage: mammoth.images.imgElement(async () => ({ src: '' })) })
        .catch(() => { throw new ClientError('This DOCX could not be read', 422); });
      raw = markdownBlocks(htmlToText(result.value));
      warnings.push('DOCX text is reflowed. Images, run styling, headers and original-layout DOCX export are not preserved.');
      warnings.push(...result.messages.filter(message => !/^Unrecognised|^An unrecognised/i.test(message.message)).map(message => message.message));
      chapters = inferChapters(raw, { force: requestedBook, name });
    } else {
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(input).replace(/^\uFEFF/, ''); }
      catch { throw new ClientError('Text files must be UTF-8', 422); }
      if (extension === '.html' || extension === '.htm') {
        text = htmlToText(text); warnings.push('HTML is imported as text. Scripts, styles, images and original page layout are discarded.');
      }
      raw = markdownBlocks(text);
      chapters = inferChapters(raw, { force: requestedBook, name });
    }
  }

  if (!raw.some(block => block.text.trim() || block.asset)) throw new ClientError('No readable text found. For scanned PDFs, enable the optional Docling OCR adapter.', 422);
  if (raw.length > MAX_BLOCKS) throw new ClientError(`Document exceeds ${MAX_BLOCKS}-block limit`, 422);
  const blocks = identify(raw, parser);
  if (extension === '.pdf') chapters = pdfChapters(blocks, info);
  // Reusable only when the configured parser did the whole job; a fallback is not cached.
  const configured = extension === '.epub' ? 'epub' : extension === '.pdf' && (env.PARSER === 'mineru' || env.PARSER === 'docling') ? env.PARSER : 'basic';
  const used = parser === configured ? parserKey(name, env, options.kind) : undefined;
  const complete = used && !warnings.some(warning => warning.startsWith('MinerU stopped'));
  return { ...assemble(blocks, assets, chapters, metadata), ...(complete ? { parserKey: used } : {}) };
}

/**
 * Parses a single deferred chapter of a large PDF textbook (`[startPage, endPage]`) on demand
 * with MinerU (falling back to the text layer if MinerU fails). Block IDs and asset names are
 * scoped to `chapterId`, so parsing chapters in any order never invalidates earlier chapters.
 */
export async function parsePdfChapter(
  input: Buffer,
  document: SourceDocument,
  chapterId: string,
  mineru: MineruService | undefined,
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
  priority: ReadPriority = { urgent: true },
): Promise<{ blocks: DocumentBlock[]; assets: DocumentAsset[]; warning?: string }> {
  const chapter = document.chapters?.find(item => item.id === chapterId);
  if (!chapter) throw new ClientError('Chapter not found', 404);
  if (chapter.startPage === undefined || chapter.endPage === undefined) {
    return { blocks: document.blocks.slice(chapter.startBlock, chapter.endBlock), assets: [] };
  }
  const startPage = Math.max(1, chapter.startPage);
  const endPage = Math.min(document.pageCount ?? chapter.endPage, Math.max(startPage, chapter.endPage));
  let raw: RawBlock[] = [];
  let assets: DocumentAsset[] = [];
  let engine = 'basic';
  let warning: string | undefined;

  if (env.PARSER === 'mineru' && mineru) {
    try {
      const ocrMode: OcrMode = document.pdfOcrMode ?? 'auto';
      const chunkSize = Math.max(1, Number(env.MINERU_CHUNK_PAGES) || 8);
      const ranges: Array<[number, number]> = [];
      for (let start = startPage; start <= endPage; start += chunkSize) ranges.push([start, Math.min(endPage, start + chunkSize - 1)]);
      // One part that fails ends the chapter's reading, so the parts still waiting give up their turns.
      const failed = new AbortController();
      const part = AbortSignal.any([failed.signal, ...(signal ? [signal] : [])]);
      const [pageSizes, ...outputs]: [PageSizes, ...Array<MineruOutput | undefined>] = await Promise.all([
        readPageSizes(input, startPage, endPage),
        ...ranges.map(async ([s, e]) => {
          const output = await mineru.turn(priority, part, () => mineru.read(document.name, input, `${s}-${e}`, part, ocrMode, document.sourceHash));
          return mineru.complete(input, output, part);
        }),
      ]).catch(error => { failed.abort(error); throw error; });
      const accumulator = createMineruAccumulator(`${chapter.id}-`, pageSizes);
      for (let i = 0; i < outputs.length; i++) {
        const output = outputs[i]!;
        outputs[i] = undefined;
        const step = accumulator.push(output.result, output.files);
        assets.push(...step.assets);
      }
      raw = accumulator.snapshot().blocks;
      engine = 'mineru';
    } catch (error) {
      if (signal?.aborted) throw error;
      warning = `MinerU could not read "${chapter.title}" (${error instanceof Error ? error.message : 'unknown error'}), so its text layer was used.`;
    }
  }
  if (engine === 'basic') {
    const fallback = await pdfTextBlocks(input, startPage, endPage);
    raw = fallback.blocks;
  }
  const blocks: DocumentBlock[] = arrangeBlocks(raw.map((block, index) => ({
    ...block,
    id: hash(`${document.sourceHash}:${PARSER_VERSION}:${engine}:${chapter.id}:${index}`).slice(0, 24),
  })));
  return { blocks, assets, ...(warning ? { warning } : {}) };
}

/** Inserts a newly parsed chapter's blocks into `document.blocks` at chapter order and shifts chapter ranges cleanly. */
export function spliceChapterBlocks(
  document: SourceDocument,
  chapterId: string,
  newBlocks: DocumentBlock[],
  warning?: string,
): SourceDocument {
  const chapters = document.chapters ?? [];
  const targetIndex = chapters.findIndex(item => item.id === chapterId);
  if (targetIndex < 0) return document;
  const target = chapters[targetIndex]!;
  // Find insertion offset right after all earlier chapters' blocks.
  const insertAt = target.parsed === false
    ? chapters.slice(0, targetIndex).reduce((max, item) => Math.max(max, item.endBlock), 0)
    : target.startBlock;
  const removeCount = target.parsed === false ? 0 : Math.max(0, target.endBlock - target.startBlock);
  const delta = newBlocks.length - removeCount;
  const blocks = [
    ...document.blocks.slice(0, insertAt),
    ...newBlocks,
    ...document.blocks.slice(insertAt + removeCount),
  ];
  const nextChapters: DocumentChapter[] = chapters.map((item, idx) => {
    if (idx < targetIndex) return item;
    if (idx === targetIndex) return { ...item, startBlock: insertAt, endBlock: insertAt + newBlocks.length, parsed: true };
    if (item.parsed === false) return { ...item, startBlock: item.startBlock + delta, endBlock: item.endBlock + delta };
    return { ...item, startBlock: item.startBlock + delta, endBlock: item.endBlock + delta };
  });
  return {
    ...document,
    blocks,
    chapters: nextChapters,
    warnings: warning ? [...document.warnings, warning] : document.warnings,
  };
}

async function docling(input: Buffer, env: NodeJS.ProcessEnv): Promise<{ blocks: Omit<DocumentBlock, 'id'>[]; pageCount?: number; assets: DocumentAsset[] }> {
  const directory = await mkdtemp(`${tmpdir()}/oit-docling-`);
  const path = `${directory}/input.pdf`, assetDirectory = `${directory}/assets`;
  await writeFile(path, input);
  await mkdir(assetDirectory);
  try {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const worker = fileURLToPath(new URL('../../../workers/docling/parse.py', import.meta.url));
    const output = await new Promise<string>((resolveOutput, reject) => {
      const formulas = env.DOCLING_FORMULAS === 'local' ? 'local' : 'images';
      const child = spawn(resolve(root, env.DOCLING_PYTHON || 'python3'), [worker, path, assetDirectory, formulas], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], shell: false });
      let stdout = '', stderr = '', finished = false;
      const timeout = setTimeout(() => { finished = true; child.kill('SIGTERM'); reject(new Error('Docling recognition timed out after 10 minutes')); }, 600_000);
      child.stdout.on('data', chunk => { stdout += String(chunk); if (stdout.length > 50_000_000) { child.kill('SIGTERM'); } });
      child.stderr.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-3000); });
      child.on('error', () => { clearTimeout(timeout); reject(new Error('Cannot start Docling. Set DOCLING_PYTHON to the Python environment with workers/docling/requirements.txt installed.')); });
      child.on('close', code => {
        clearTimeout(timeout); if (finished) return;
        if (code !== 0) reject(new Error(`Docling recognition failed. Check the parser environment and model installation.${stderr.includes('No module named') ? ' The docling package is missing.' : ''}`));
        else resolveOutput(stdout);
      });
    });
    const parsed = JSON.parse(output) as { blocks?: unknown; pageCount?: number };
    if (!Array.isArray(parsed.blocks)) throw new Error('Docling returned an invalid document');
    const names = new Set((await readdir(assetDirectory)).filter(name => ASSET_NAME.test(name)));
    const blocks: Omit<DocumentBlock, 'id'>[] = [];
    for (const value of parsed.blocks as Array<Record<string, unknown>>) {
      const type = value.type as BlockType;
      if (!BLOCK_TYPES.includes(type) || typeof value.text !== 'string' || value.text.length > 100_000) continue;
      const asset = typeof value.asset === 'string' && names.has(value.asset) ? value.asset : undefined;
      if (type === 'figure' && !asset) continue;
      if ((type === 'formula' || type === 'table') && !value.text.trim() && !asset) continue;
      const widthPt = typeof value.widthPt === 'number' && Number.isFinite(value.widthPt) && value.widthPt > 0 ? Math.round(value.widthPt * 10) / 10 : undefined;
      blocks.push({ type, text: value.text,
        ...(Number.isInteger(value.page) ? { page: value.page as number } : {}),
        ...(type === 'heading' && Number.isInteger(value.level) ? { level: Math.min(6, Math.max(1, value.level as number)) } : {}),
        ...(type === 'list' && typeof value.marker === 'string' ? { marker: bulletGlyph(value.marker.slice(0, 16)) } : {}),
        ...((type === 'figure' || type === 'formula' || type === 'table') && asset ? { asset, ...(widthPt ? { widthPt } : {}) } : {}),
        ...(type === 'formula' && asset && typeof value.hint === 'string' && value.hint.trim() ? { hint: value.hint.trim().slice(0, 2000) } : {}) });
    }
    const used = new Set(blocks.flatMap(block => block.asset ? [block.asset] : []));
    const assets = await Promise.all([...used].map(async name => ({ name, bytes: await readFile(`${assetDirectory}/${name}`) })));
    return { blocks, pageCount: parsed.pageCount, assets };
  } finally { await rm(directory, { recursive: true, force: true }); }
}
