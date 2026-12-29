import { createHash, randomUUID } from 'node:crypto';
import { extname, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { SourceDocument, DocumentBlock, BlockType } from '@oit/core';
import { layoutBlocks, type PdfPage } from './pdf-text.ts';
import { arrangeBlocks } from './arrange.ts';
import { joinMineruOutputs, mineruBlocks, type MineruOutput, type MineruService } from './mineru.ts';
import { ASSET_NAME, type DocumentAsset } from './store.ts';
import { ClientError } from './errors.ts';

export interface ParsedDocument extends SourceDocument {
  assets: DocumentAsset[];
  /** Set when the result can be reused for another upload of the same file. */
  parserKey?: string;
}
const BLOCK_TYPES: BlockType[] = ['heading', 'paragraph', 'list', 'caption', 'reference', 'footnote', 'table', 'code', 'formula', 'figure'];

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const supported = ['.pdf', '.txt', '.md', '.markdown', '.html', '.htm', '.docx'];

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

export function markdownBlocks(markdown: string): Omit<DocumentBlock, 'id'>[] {
  const blocks: Omit<DocumentBlock, 'id'>[] = [];
  let lines: string[] = [], code: string[] | undefined;
  const flush = () => { const text = lines.join('\n').trim(); if (text) blocks.push({ type: /^\|.*\|\s*\n\|?\s*:?-/.test(text) ? 'table' : 'paragraph', text }); lines = []; };
  for (const line of markdown.replace(/\r\n/g, '\n').split('\n')) {
    if (/^\s*```/.test(line)) {
      if (code) { blocks.push({ type: 'code', text: code.join('\n') }); code = undefined; }
      else { flush(); code = []; }
    } else if (code) code.push(line);
    else if (/^#{1,6}\s/.test(line)) {
      flush(); const match = /^(#{1,6})\s+(.*)$/.exec(line)!;
      blocks.push({ type: 'heading', text: match[2]!, level: match[1]!.length });
    } else if (!line.trim()) flush();
    else lines.push(line);
  }
  if (code) blocks.push({ type: 'code', text: code.join('\n') });
  flush();
  return blocks;
}

export function htmlToText(input: string): string {
  // No HTML is executed or mounted. This adapter intentionally extracts prose only.
  return input.replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<h([1-6])\b[^>]*>/gi, (_, n: string) => `\n\n${'#'.repeat(Number(n))} `)
    .replace(/<\/(?:p|div|h[1-6]|section|article|li|tr)>/gi, '\n\n')
    .replace(/<br\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, '')
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp);|&#(?:x[0-9a-f]+|\d+);/gi, entity => {
      const named: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' };
      if (named[entity.toLowerCase()]) return named[entity.toLowerCase()]!;
      const raw = entity.slice(2, -1), code = raw[0]?.toLowerCase() === 'x' ? parseInt(raw.slice(1), 16) : parseInt(raw, 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

/** Bumped when parsing changes, so cached results and block IDs from older parsers are not reused. */
const PARSER_VERSION = 'parser-v9';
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
export function parserKey(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const extension = extname(name).toLowerCase();
  if (extension !== '.pdf') return `basic:${basicFormat(extension)}:${PARSER_VERSION}`;
  if (env.PARSER === 'mineru') return `mineru:${env.MINERU_TIER || 'basic'}:${PARSER_VERSION}`;
  if (env.PARSER === 'docling') return `docling:${env.DOCLING_FORMULAS === 'local' ? 'local' : 'images'}:${PARSER_VERSION}`;
  return `basic:pdf:${PARSER_VERSION}`;
}

export interface ParseOptions {
  mineru?: MineruService;
  /** Called with the pages read so far while a long PDF is read in parts. */
  onProgress?: (partial: ParsedDocument) => Promise<void> | void;
  signal?: AbortSignal;
}

type RawBlock = Omit<DocumentBlock, 'id'>;
const MAX_PAGES = 300;

async function loadPdf(input: Buffer) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(input), useSystemFonts: true, verbosity: 0 });
  const pdf = await task.promise.catch(() => { throw new ClientError('This PDF could not be opened. It may be damaged or password-protected.', 422); });
  if (pdf.numPages > MAX_PAGES) { await task.destroy(); throw new ClientError(`PDF exceeds ${MAX_PAGES}-page limit`, 422); }
  return { pdf, close: () => task.destroy() };
}

/** Text-layer extraction, from `fromPage` (1-based) to the end. */
async function pdfTextBlocks(input: Buffer, fromPage = 1): Promise<{ blocks: RawBlock[]; pageCount: number }> {
  const { pdf, close } = await loadPdf(input);
  try {
    const pages: PdfPage[] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const { width, height } = page.getViewport({ scale: 1 });
      // Earlier pages stay empty, so page numbers still count from the first page.
      if (number < fromPage) { pages.push({ width, height, items: [] }); continue; }
      const content = await page.getTextContent();
      // A monospaced font marks code, which the layout pass keeps line by line.
      const items = content.items.filter(item => 'str' in item).map(item => ({ ...item, mono: content.styles[item.fontName]?.fontFamily === 'monospace' }));
      pages.push({ width, height, items });
    }
    return { blocks: layoutBlocks(pages), pageCount: pdf.numPages };
  } finally { await close(); }
}

/**
 * MinerU reads the first pages on their own, then the rest a few pages at a time.
 * Its time grows with the amount of math, so a long paper took minutes before
 * anything showed; now the first pages arrive in seconds and the rest follow.
 */
async function mineruInParts(name: string, input: Buffer, mineru: MineruService, env: NodeJS.ProcessEnv, signal: AbortSignal | undefined,
  onPages: (parsed: ReturnType<typeof mineruBlocks>, pages: number, total: number) => Promise<void>): Promise<ReturnType<typeof mineruBlocks> & { stoppedAt?: number; error?: unknown }> {
  const [{ total, pageSizes }, whole] = await Promise.all([
    loadPdf(input).then(async ({ pdf, close }) => {
      try {
        const sizes = new Map<number, [number, number]>();
        for (let number = 1; number <= pdf.numPages; number++) {
          const page = await pdf.getPage(number);
          const { width, height } = page.getViewport({ scale: 1 });
          sizes.set(number, [width, height]);
        }
        return { total: pdf.numPages, pageSizes: sizes };
      } finally { await close(); }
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
  // Read the opening pages first so the reader shows them in seconds and MinerU caches the PDF blob.
  const [firstStart, firstEnd] = ranges[0]!;
  signal?.throwIfAborted();
  const outputs: Array<MineruOutput | undefined> = new Array(ranges.length);
  const readPart = async (range: string) => {
    const part = await mineru.read(name, input, range, signal, ocrMode, digest);
    return mineru.padTableImages(input, part, signal);
  };
  outputs[0] = await readPart(ranges.length === 1 ? '' : `${firstStart}-${firstEnd}`);
  if (ranges.length === 1) return { ...mineruBlocks(outputs[0].result, outputs[0].files, pageSizes), pageCount: total };
  await onPages(mineruBlocks(outputs[0].result, outputs[0].files, pageSizes), firstEnd, total);

  // Remaining chunks overlap while emitting progress strictly in contiguous page order.
  const parseConcurrency = Math.max(1, Math.min(4, Number(env.MINERU_PARSE_CONCURRENCY) || 2));
  let nextIndex = 1, emitted = 0;
  let failure: { index: number; error: unknown } | undefined;
  let emitChain: Promise<void> = Promise.resolve();
  const flushReady = () => {
    emitChain = emitChain.then(async () => {
      while (emitted + 1 < ranges.length - 1 && outputs[emitted + 1] && (!failure || emitted + 1 < failure.index)) {
        emitted++;
        const joined = joinMineruOutputs(outputs.slice(0, emitted + 1) as MineruOutput[]);
        await onPages(mineruBlocks(joined.result, joined.files, pageSizes), ranges[emitted]![1], total);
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
  if (failure) {
    const kept = outputs.slice(0, failure.index).filter((output): output is MineruOutput => Boolean(output));
    const joined = joinMineruOutputs(kept);
    return { ...mineruBlocks(joined.result, joined.files, pageSizes), pageCount: total, stoppedAt: ranges[failure.index]![0], error: failure.error };
  }
  const joined = joinMineruOutputs(outputs as MineruOutput[]);
  return { ...mineruBlocks(joined.result, joined.files, pageSizes), pageCount: total };
}

export async function parseDocument(name: string, input: Buffer, env: NodeJS.ProcessEnv = process.env, options: ParseOptions = {}): Promise<ParsedDocument> {
  const extension = extname(name).toLowerCase();
  if (!supported.includes(extension)) throw new ClientError('Supported formats: PDF, TXT, Markdown, HTML and DOCX', 415);
  if (!input.length) throw new ClientError('Document is empty');
  if (input.length > 25 * 1024 * 1024) throw new ClientError('Document exceeds 25 MB limit', 413);
  if (extension === '.pdf' && !input.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new ClientError('File does not contain a PDF header', 422);
  const id = randomUUID(), createdAt = new Date().toISOString(), digest = hash(input);
  let raw: RawBlock[] = [];
  let assets: DocumentAsset[] = [];
  const warnings: string[] = [];
  let pageCount: number | undefined;
  let parser = 'basic';
  const assemble = (blocks: RawBlock[], engine: string): ParsedDocument => {
    // IDs come from the order the parser read the blocks in, so they hold while later pages
    // arrive and move a figure or complete a paragraph.
    const identified = blocks.map((block, index) => ({ ...block, id: hash(`${digest}:${PARSER_VERSION}:${engine}:${index}`).slice(0, 24) }));
    return {
      id, name, format: extension.slice(1), sourceHash: digest, pageCount,
      blocks: extension === '.pdf' ? arrangeBlocks(identified) : identified,
      warnings: [...warnings], createdAt, assets,
    };
  };
  // Layout parsers from the configured one down; one that fails hands over with a note.
  const engines = extension !== '.pdf' ? [] : env.PARSER === 'mineru' ? ['mineru', ...(env.DOCLING_PYTHON ? ['docling'] : [])] : env.PARSER === 'docling' ? ['docling'] : [];
  for (const engine of engines) {
    try {
      if (engine === 'mineru') {
        if (!options.mineru) throw new Error('the MinerU service is not available');
        const result = await mineruInParts(name, input, options.mineru, env, options.signal, async (partial, pages, total) => {
          pageCount = total; assets = partial.assets;
          await options.onProgress?.({ ...assemble(partial.blocks, 'mineru'), parsing: { pages, total } });
        });
        raw = result.blocks; pageCount = result.pageCount; assets = result.assets; parser = engine;
        if (result.stoppedAt) {
          // Pages MinerU could not finish come from the text layer instead.
          raw = [...raw, ...(await pdfTextBlocks(input, result.stoppedAt)).blocks];
          warnings.push(`MinerU stopped at page ${result.stoppedAt} (${result.error instanceof Error ? result.error.message : 'unknown error'}), so pages ${result.stoppedAt}–${result.pageCount} were read from the text layer without formulas.`);
        }
      } else {
        const result = await docling(input, env);
        raw = result.blocks; pageCount = result.pageCount; assets = result.assets; parser = engine;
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
      raw = result.blocks; pageCount = result.pageCount;
      warnings.push('Built-in PDF extraction reads the text layer only: figures, formulas and table grids need the MinerU or Docling parser.');
    }
  } else if (extension === '.docx') {
    validateDocxArchive(input);
    const mammoth = await import('mammoth');
    const result = await mammoth.extractRawText({ buffer: input }).catch(() => { throw new ClientError('This DOCX could not be read', 422); });
    raw = markdownBlocks(result.value);
    warnings.push('DOCX text is reflowed. Images, run styling, headers and original-layout DOCX export are not preserved.');
    warnings.push(...result.messages.map(message => message.message));
  } else {
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(input).replace(/^\uFEFF/, ''); }
    catch { throw new ClientError('Text files must be UTF-8', 422); }
    if (extension === '.html' || extension === '.htm') {
      text = htmlToText(text); warnings.push('HTML is imported as text. Scripts, styles, images and original page layout are discarded.');
    }
    raw = markdownBlocks(text);
  }
  if (!raw.some(block => block.text.trim())) throw new ClientError('No readable text found. For scanned PDFs, enable the optional Docling OCR adapter.', 422);
  if (raw.length > 5000) throw new ClientError('Document exceeds 5000-block limit', 422);
  // Reusable only when the configured parser did the whole job; a fallback is not cached.
  const used = parser === 'mineru' ? `mineru:${env.MINERU_TIER || 'basic'}:${PARSER_VERSION}`
    : parser === 'docling' ? `docling:${env.DOCLING_FORMULAS === 'local' ? 'local' : 'images'}:${PARSER_VERSION}` : `basic:${basicFormat(extension)}:${PARSER_VERSION}`;
  const complete = used === parserKey(name, env) && !warnings.some(warning => warning.startsWith('MinerU stopped'));
  return { ...assemble(raw, parser), ...(complete ? { parserKey: used } : {}) };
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
      child.stdout.on('data', chunk => { stdout += String(chunk); if (stdout.length > 20_000_000) { child.kill('SIGTERM'); } });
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
        ...(type === 'list' && typeof value.marker === 'string' ? { marker: value.marker.slice(0, 16) } : {}),
        ...((type === 'figure' || type === 'formula' || type === 'table') && asset ? { asset, ...(widthPt ? { widthPt } : {}) } : {}),
        ...(type === 'formula' && asset && typeof value.hint === 'string' && value.hint.trim() ? { hint: value.hint.trim().slice(0, 2000) } : {}) });
    }
    const used = new Set(blocks.flatMap(block => block.asset ? [block.asset] : []));
    const assets = await Promise.all([...used].map(async name => ({ name, bytes: await readFile(`${assetDirectory}/${name}`) })));
    return { blocks, pageCount: parsed.pageCount, assets };
  } finally { await rm(directory, { recursive: true, force: true }); }
}
