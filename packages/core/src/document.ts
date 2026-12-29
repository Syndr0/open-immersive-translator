/** Browser-safe document helpers shared by the API, reader and agent service. */
import type { ChapterProgress, DocumentBlock, DocumentChapter, DocumentKind, DocumentMetadata, Segment, SourceDocument } from './types.ts';

export type { BlockType, ChapterProgress, DocumentBlock, DocumentChapter, DocumentKind, DocumentMetadata } from './types.ts';

/** Figures, display formulas, code, tables and references are shown as-is and never sent to a provider. */
export const isTranslatable = (block: Pick<DocumentBlock, 'type'>) =>
  block.type !== 'code' && block.type !== 'formula' && block.type !== 'figure' && block.type !== 'table' && block.type !== 'reference';

/** A formula whose LaTeX is not known yet; its image is shown until an agent reads it. */
export const isPendingFormula = (block: Pick<DocumentBlock, 'type' | 'text' | 'asset'>) => block.type === 'formula' && !block.text.trim() && !!block.asset;

const CELL_SEPARATOR = /(?<!\\)\|/;

/** Rows of a Markdown pipe table; the header separator row is dropped. */
export function parseTable(text: string): string[][] {
  return text.trim().split('\n').map(line => line.trim())
    .filter(line => line.includes('|') && !/^\|?[\s:|-]+\|?$/.test(line))
    .map(line => line.replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(CELL_SEPARATOR).map(cell => cell.trim().replace(/\\\|/g, '|')));
}

export function formatTable(rows: string[][]): string {
  const width = Math.max(1, ...rows.map(row => row.length));
  const line = (row: string[]) => `| ${Array.from({ length: width }, (_, index) => (row[index] ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ')} |`;
  return [line(rows[0] ?? []), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(line)].join('\n');
}

/** Translatable blocks become one segment each; tables, figures, formulas, code and references stay untranslated. */
export function translationSegments(block: DocumentBlock): Segment[] {
  if (!isTranslatable(block)) return [];
  return [{ id: block.id, text: block.text }];
}

/** The saved translation for a block from its segment results, or undefined while missing. */
export function assembleTranslation(block: DocumentBlock, results: ReadonlyMap<string, string>): string | undefined {
  return results.get(block.id);
}

export type InlinePart = { kind: 'text'; value: string } | { kind: 'math'; value: string; display: boolean };

/**
 * An equation number (`\tag{5.6}`) exists only in display math. Parsers sometimes keep a
 * numbered equation inside its paragraph as `$…$`; such a formula is shown as display math.
 */
const TAGGED = /\\tag\*?\s*\{/;

/**
 * Mends LaTeX slips that parsers and models make and KaTeX would show as a red error:
 * a double subscript such as `T_\pi_k` (printed as `T_{\pi_k}`), and a stray backslash
 * left at the end when an escaped `\$` delimiter lost half of itself.
 */
export function repairLatex(latex: string): string {
  return latex
    .replace(/([_^])(\\[A-Za-z]+)\1(\{[^{}]*\}|\\[A-Za-z]+|[A-Za-z0-9])/g, '$1{$2$1$3}')
    .replace(/(?<!\\)\\\s*$/, '');
}

/** Splits prose into text and `$…$` / `$$…$$` math, the form parsers emit for formulas. */
export function splitMath(text: string): InlinePart[] {
  const parts: InlinePart[] = [];
  // Escaped dollars around LaTeX commands (`\$\hat{v}\$`) are math a parser escaped by mistake.
  const pattern = /\\\$(?!\s)([^$\n]*?\\[A-Za-z][^$\n]*?)(?<!\s)\\\$|\$\$([\s\S]+?)\$\$|(?<![\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) parts.push({ kind: 'text', value: text.slice(last, match.index) });
    const inline = match[1] ?? match[3];
    parts.push(inline === undefined ? { kind: 'math', value: match[2]!.trim(), display: true } : { kind: 'math', value: inline, display: TAGGED.test(inline) });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ kind: 'text', value: text.slice(last) });
  return parts;
}

export type RichPart = InlinePart & { strong?: boolean; em?: boolean; href?: string };
type Delimiter = { kind: 'delimiter'; value: '*' | '**'; open: boolean; close: boolean; matched?: 'open' | 'close' };
const ESCAPABLE = /[!-/:-@[-`{-~]/;
const WORD = /[\p{L}\p{N}]/u;
/** `[text](url)`, for web and mail addresses only. */
const LINK = /^\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s()]+)\)/i;
const unescape = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, '$1');

/**
 * Splits prose for display. Parsers write the PDF's bold as Markdown `**…**`, italic as
 * `*…*` and links as `[text](url)`, and escape punctuation (`\*`, `\_`, `\~`); these become
 * formatting, links and plain characters. A formula counts as one character, so bold text
 * may hold math. A `*` without a partner stays as written, and a single `*` inside a word
 * (`5*3*2`) is not italic.
 */
export function splitRich(text: string): RichPart[] {
  const parts = splitMath(text);
  const tokens: Array<InlinePart | Delimiter> = [];
  parts.forEach((part, index) => {
    if (part.kind === 'math') { tokens.push(part); return; }
    const value = part.value;
    // Next to a formula counts as next to a character; the ends of the text as space.
    const charAt = (i: number) => i >= 0 && i < value.length ? value[i]! : (i < 0 ? index > 0 : index < parts.length - 1) ? 'x' : ' ';
    let plain = '';
    const flush = () => { if (plain) tokens.push({ kind: 'text', value: plain }); plain = ''; };
    for (let i = 0; i < value.length;) {
      if (value[i] === '\\' && ESCAPABLE.test(value[i + 1] ?? '')) { plain += value[i + 1]; i += 2; continue; }
      const link = value[i] === '[' ? LINK.exec(value.slice(i)) : null;
      if (link) { flush(); tokens.push({ kind: 'text', value: unescape(link[1]!), href: link[2]! } as RichPart); i += link[0].length; continue; }
      if (value[i] !== '*') { plain += value[i]; i++; continue; }
      let end = i;
      while (value[end] === '*') end++;
      const run = end - i, before = charAt(i - 1), after = charAt(end);
      if (run > 3) { plain += value.slice(i, end); i = end; continue; }
      const open = !/\s/.test(after), close = !/\s/.test(before);
      flush();
      const pieces: Array<'*' | '**'> = run === 3 ? (open && !close ? ['**', '*'] : ['*', '**']) : [run === 2 ? '**' : '*'];
      for (const piece of pieces) tokens.push({ kind: 'delimiter', value: piece, open: open && (piece === '**' || !WORD.test(before)), close: close && (piece === '**' || !WORD.test(after)) });
      i = end;
    }
    flush();
  });
  // Each closer takes the nearest open delimiter of its kind; openers left inside stay literal.
  const stack: Delimiter[] = [];
  for (const token of tokens) {
    if (token.kind !== 'delimiter') continue;
    if (token.close) {
      let at = stack.length - 1;
      while (at >= 0 && stack[at]!.value !== token.value) at--;
      if (at >= 0) { stack[at]!.matched = 'open'; token.matched = 'close'; stack.length = at; continue; }
    }
    if (token.open) stack.push(token);
  }
  const output: RichPart[] = [];
  let strong = 0, em = 0;
  for (const token of tokens) {
    if (token.kind === 'delimiter' && token.matched) {
      const step = token.matched === 'open' ? 1 : -1;
      if (token.value === '**') strong += step; else em += step;
      continue;
    }
    const part: RichPart = token.kind === 'delimiter' ? { kind: 'text', value: token.value } : { ...token };
    if (strong) part.strong = true;
    if (em) part.em = true;
    const previous = output.at(-1);
    if (part.kind === 'text' && previous?.kind === 'text' && !part.href && !previous.href && !previous.strong === !part.strong && !previous.em === !part.em) previous.value += part.value;
    else output.push(part);
  }
  return output;
}

/**
 * Prose for Markdown: numbered equations kept inline become `$$…$$` so renderers show them
 * as display math, and every formula gets the same repairs the reader applies.
 */
export function displayTaggedMath(text: string): string {
  return splitMath(text).map(part => part.kind === 'text' ? part.value : part.display ? `$$${repairLatex(part.value)}$$` : `$${repairLatex(part.value)}$`).join('');
}

/** Short title-only context for batches that already carry an extracted glossary (avoids repeating the full abstract). */
export function titleContext(blocks: DocumentBlock[], name: string, maximum = 160, metadata?: DocumentMetadata): string {
  const title = metadata?.title?.trim() || blocks.filter(isTranslatable).find(block => block.type === 'heading')?.text || name;
  const author = metadata?.author?.trim();
  return `Title: ${title.replace(/\s+/g, ' ').trim()}${author ? ` (${author.replace(/\s+/g, ' ').trim()})` : ''}`.slice(0, maximum);
}

/** Title and abstract give the model the paper's subject and terminology. */
export function documentContext(blocks: DocumentBlock[], name: string, maximum = 1500, metadata?: DocumentMetadata): string {
  const prose = blocks.filter(isTranslatable);
  const title = metadata?.title?.trim() || prose.find(block => block.type === 'heading')?.text || name;
  const author = metadata?.author?.trim();
  const marker = prose.findIndex(block => /^abstract\b/i.test(block.text.trim()));
  const abstractBlock = marker < 0 ? prose.find(block => block.type === 'paragraph' && block.text.length > 300)
    : /^abstract\W*$/i.test(prose[marker]!.text.trim()) ? prose.slice(marker + 1).find(block => block.type === 'paragraph') : prose[marker];
  const abstract = abstractBlock?.text.replace(/^abstract\W*/i, '').replace(/\s+/g, ' ').trim();
  return `Title: ${title.replace(/\s+/g, ' ').trim()}${author ? `\nAuthor: ${author.replace(/\s+/g, ' ').trim()}` : ''}${abstract ? `\nAbstract: ${abstract}` : ''}`.slice(0, maximum);
}

/** Whether a document should be presented and processed with book/chapter workflows. */
export function isBookDocument(document: Pick<SourceDocument, 'kind' | 'format' | 'chapters'>): boolean {
  return document.kind === 'book' || document.format.toLowerCase() === 'epub' || (document.chapters?.length ?? 0) > 1;
}

export interface PdfOutlineEntry {
  title: string;
  /** 1-based starting page number. */
  page: number;
  /** 1-based outline depth (1 = part/chapter, 2 = section, ...). */
  level?: number;
  /** Whether this outline node has nested child bookmarks (helps distinguish Parts from standalone Chapters). */
  hasChildren?: boolean;
}

/**
 * Selects chapter-level entries from a PDF bookmark tree:
 * when some level-1 entries are Parts whose level-2 children themselves contain sections (`hasChildren`),
 * keep those level-2 chapters while leaving standalone level-1 chapters (like Introduction) whole.
 */
function selectOutlineChapters(outline: ReadonlyArray<PdfOutlineEntry>): Array<{ title: string; page: number; level: number }> {
  const cleaned = outline
    .map(entry => ({
      title: entry.title.replace(/\s+/g, ' ').trim(),
      page: entry.page,
      level: Math.max(1, entry.level ?? 1),
      hasChildren: Boolean(entry.hasChildren),
    }))
    .filter(entry => entry.title && Number.isInteger(entry.page) && entry.page >= 1);
  if (!cleaned.length) return [];
  const minLevel = Math.min(...cleaned.map(entry => entry.level));
  const top = cleaned.filter(entry => entry.level === minLevel);
  const level2 = cleaned.filter(entry => entry.level === minLevel + 1);
  const topTwo = cleaned.filter(entry => entry.level <= minLevel + 1);
  // Check whether level-2 includes real chapter nodes (nodes that themselves have section children).
  const hasPartHierarchy = level2.some(entry => entry.hasChildren);
  if (hasPartHierarchy) {
    // Keep all level-1 items plus level-2 children only under Parts (level-1 items that own at least one level-2 with children).
    const selected: Array<{ title: string; page: number; level: number }> = [];
    for (let i = 0; i < cleaned.length; i++) {
      const entry = cleaned[i]!;
      if (entry.level === minLevel) {
        // Scan direct level-2 children belonging to this level-1 node.
        const children: typeof cleaned = [];
        for (let j = i + 1; j < cleaned.length && cleaned[j]!.level > minLevel; j++) {
          if (cleaned[j]!.level === minLevel + 1) children.push(cleaned[j]!);
        }
        const isPart = children.some(child => child.hasChildren);
        selected.push({ title: entry.title, page: entry.page, level: 1 });
        if (isPart) {
          for (const child of children) selected.push({ title: child.title, page: child.page, level: 2 });
        }
      }
    }
    if (selected.length >= 2 && selected.length <= 150) return selected;
  }
  const chosen = top.length <= 8 && topTwo.length > top.length && topTwo.length <= 100
    ? topTwo
    : top.length >= 2 && top.length <= 150
      ? (topTwo.length > top.length && topTwo.length <= 45 ? topTwo : top)
      : cleaned.slice(0, 150);
  return chosen.map(entry => ({ title: entry.title, page: entry.page, level: Math.min(3, entry.level - minLevel + 1) }));
}

/**
 * Builds an unparsed page-range Table of Contents immediately from a PDF's bookmarks and page count,
 * allowing 500+ page textbooks to open in <1 second and parse chapters on demand with MinerU.
 */
export function outlineChaptersByPage(outline: ReadonlyArray<PdfOutlineEntry>, pageCount: number): DocumentChapter[] | undefined {
  if (pageCount < 2 || !outline.length) return undefined;
  const selected = selectOutlineChapters(outline)
    .filter(entry => entry.page >= 1 && entry.page <= pageCount)
    .sort((a, b) => a.page - b.page);
  if (selected.length < 2) return undefined;
  // Deduplicate entries that start on the exact same page (prefer the deeper chapter over a Part title on the same page).
  const unique: Array<{ title: string; page: number; level: number }> = [];
  for (const entry of selected) {
    const prev = unique.at(-1);
    if (prev && prev.page === entry.page) {
      if (entry.level > prev.level) { prev.title = entry.title; prev.level = entry.level; }
      continue;
    }
    unique.push({ ...entry });
  }
  if (unique.length < 2) return undefined;
  const chapters: DocumentChapter[] = [];
  if (unique[0]!.page > 1) {
    chapters.push({
      id: `ch-${chapters.length + 1}`,
      title: 'Front Matter',
      level: 1,
      startBlock: 0,
      endBlock: 0,
      startPage: 1,
      endPage: unique[0]!.page - 1,
      parsed: false,
    });
  }
  for (let i = 0; i < unique.length; i++) {
    const startPage = unique[i]!.page;
    const endPage = i + 1 < unique.length ? Math.max(startPage, unique[i + 1]!.page - 1) : pageCount;
    chapters.push({
      id: `ch-${chapters.length + 1}`,
      title: unique[i]!.title.slice(0, 160),
      level: unique[i]!.level,
      startBlock: 0,
      endBlock: 0,
      startPage,
      endPage,
      parsed: false,
    });
  }
  return chapters.length >= 2 ? chapters : undefined;
}

const CHAPTER_HEADING = /^(?:(?:Part|Book|Unit|Module|Chapter|Ch\.?|Appendix|Lecture)\s+(?:[IVXLCDM]+|\d+|[A-Z])(?:\b|[:.\-–—\s])|第\s*[零一二三四五六七八九十百千万0-9]+\s*[部卷篇章回节]|Preface\b|Foreword\b|Prologue\b|Epilogue\b|Afterword\b|Glossary\b)/i;
const TEXTBOOK_CONCEPT = /\b(?:Definition|Theorem|Lemma|Proposition|Corollary|Axiom|Algorithm|Principle|Law)\b/;

function normalizeTitle(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function pageRangeOf(blocks: ReadonlyArray<Pick<DocumentBlock, 'page'>>, start: number, end: number): { startPage?: number; endPage?: number } {
  let startPage: number | undefined, endPage: number | undefined;
  for (let i = start; i < end; i++) {
    const page = blocks[i]?.page;
    if (typeof page !== 'number') continue;
    if (startPage === undefined || page < startPage) startPage = page;
    if (endPage === undefined || page > endPage) endPage = page;
  }
  return { ...(startPage !== undefined ? { startPage } : {}), ...(endPage !== undefined ? { endPage } : {}) };
}

/**
 * Turns PDF outline bookmarks into contiguous chapter block ranges.
 * Prefers chapter-level depth (including level 2 under a small number of Parts)
 * and snaps to matching headings on the target page when available.
 */
export function chaptersFromOutline(
  blocks: ReadonlyArray<Pick<DocumentBlock, 'type' | 'text' | 'page'>>,
  outline: ReadonlyArray<PdfOutlineEntry>,
): DocumentChapter[] | undefined {
  if (!blocks.length || !outline.length) return undefined;
  const chosen = selectOutlineChapters(outline);
  if (!chosen.length) return undefined;
  const ordered = [...chosen].sort((a, b) => a.page - b.page);
  const maxPage = blocks.reduce((max, block) => typeof block.page === 'number' && block.page > max ? block.page : max, 0);
  const anchors: Array<{ title: string; level: number; startBlock: number; page: number }> = [];
  let cursor = 0;
  for (const entry of ordered) {
    if (maxPage > 0 && entry.page > maxPage) continue;
    let index = -1;
    const needle = normalizeTitle(entry.title);
    for (let i = cursor; i < blocks.length; i++) {
      const block = blocks[i]!;
      if (block.page === entry.page && block.type === 'heading' && needle) {
        const heading = normalizeTitle(block.text);
        if (heading === needle || heading.includes(needle) || needle.includes(heading)) { index = i; break; }
      }
      if (typeof block.page === 'number' && block.page > entry.page) break;
    }
    if (index < 0) {
      index = blocks.findIndex((block, i) => i >= cursor && typeof block.page === 'number' && block.page >= entry.page);
    }
    if (index < 0) continue;
    const previous = anchors.at(-1);
    if (previous && previous.startBlock === index) {
      // Keep the more specific chapter heading when a Part and its first Chapter share the exact same starting block.
      if (entry.level > previous.level) { previous.title = entry.title; previous.level = entry.level; }
      continue;
    }
    anchors.push({ title: entry.title, level: entry.level, startBlock: index, page: entry.page });
    cursor = index;
  }
  if (!anchors.length) return undefined;
  const chapters: DocumentChapter[] = [];
  if (anchors[0]!.startBlock > 0) {
    const endBlock = anchors[0]!.startBlock;
    const firstHeading = blocks.slice(0, endBlock).find(block => block.type === 'heading')?.text.replace(/\s+/g, ' ').trim();
    chapters.push({ id: `ch-${chapters.length + 1}`, title: firstHeading && firstHeading.length <= 100 ? firstHeading : 'Front Matter', level: 1, startBlock: 0, endBlock, ...pageRangeOf(blocks, 0, endBlock) });
  }
  for (let i = 0; i < anchors.length; i++) {
    const startBlock = anchors[i]!.startBlock;
    const endBlock = i + 1 < anchors.length ? anchors[i + 1]!.startBlock : blocks.length;
    if (endBlock <= startBlock) continue;
    chapters.push({
      id: `ch-${chapters.length + 1}`,
      title: anchors[i]!.title.slice(0, 160),
      level: Math.min(3, Math.max(1, anchors[i]!.level)),
      startBlock,
      endBlock,
      ...pageRangeOf(blocks, startBlock, endBlock),
    });
  }
  return chapters.length >= 2 ? chapters : undefined;
}

/**
 * Infers chapter partitions from headings when no explicit EPUB spine or PDF outline exists.
 * Ordinary short papers/notes stay unchaptered unless `force` is true (book import) or
 * explicit chapter headings / book-scale length are present.
 */
export function inferChapters(
  blocks: ReadonlyArray<Pick<DocumentBlock, 'type' | 'text' | 'level' | 'page'>>,
  options: { force?: boolean; pageCount?: number; name?: string } = {},
): DocumentChapter[] | undefined {
  if (!blocks.length) return undefined;
  const headings = blocks
    .map((block, index) => ({ block, index, title: block.text.replace(/\s+/g, ' ').trim() }))
    .filter(({ block, title }) => block.type === 'heading' && title.length > 0 && title.length <= 160);
  const explicit = headings.filter(({ title }) => CHAPTER_HEADING.test(title));
  const bookLength = (options.pageCount ?? 0) >= 40 || blocks.length >= 200;
  let markers: typeof headings = [];
  if (explicit.length >= 2) {
    markers = explicit;
  } else if (options.force || bookLength) {
    const level1 = headings.filter(({ block }) => (block.level ?? 2) === 1);
    const level2 = headings.filter(({ block }) => (block.level ?? 2) === 2);
    if (level1.length >= 2 && level1.length <= 120) markers = level1;
    else if (level2.length >= 2 && level2.length <= 120) markers = level2;
    else if (headings.length >= 2 && headings.length <= 120) markers = headings;
  }
  if (markers.length >= 2) {
    const chapters: DocumentChapter[] = [];
    if (markers[0]!.index > 0) {
      const endBlock = markers[0]!.index;
      const opening = headings.find(({ index }) => index < endBlock)?.title;
      chapters.push({ id: `ch-${chapters.length + 1}`, title: opening || 'Front Matter', level: 1, startBlock: 0, endBlock, ...pageRangeOf(blocks, 0, endBlock) });
    }
    for (let i = 0; i < markers.length; i++) {
      const startBlock = markers[i]!.index;
      const endBlock = i + 1 < markers.length ? markers[i + 1]!.index : blocks.length;
      if (endBlock <= startBlock) continue;
      chapters.push({
        id: `ch-${chapters.length + 1}`,
        title: markers[i]!.title,
        level: /^Part\s+/i.test(markers[i]!.title) ? 1 : (markers[i]!.block.level ?? 1) > 1 && explicit.some(({ title }) => /^Part\s+/i.test(title)) ? 2 : 1,
        startBlock,
        endBlock,
        ...pageRangeOf(blocks, startBlock, endBlock),
      });
    }
    if (chapters.length >= 2) return chapters;
  }
  if (!options.force) return undefined;
  // A book without headings still splits into manageable reading parts when long, or one chapter when short.
  const chunkSize = 120;
  if (blocks.length > chunkSize * 1.5) {
    const chapters: DocumentChapter[] = [];
    for (let startBlock = 0; startBlock < blocks.length; startBlock += chunkSize) {
      const endBlock = Math.min(blocks.length, startBlock + chunkSize);
      const part = chapters.length + 1;
      chapters.push({ id: `ch-${part}`, title: `Part ${part}`, level: 1, startBlock, endBlock, ...pageRangeOf(blocks, startBlock, endBlock) });
    }
    return chapters;
  }
  const title = headings[0]?.title || options.name?.replace(/\.[^.]+$/, '') || 'Chapter 1';
  return [{ id: 'ch-1', title, level: 1, startBlock: 0, endBlock: blocks.length, ...pageRangeOf(blocks, 0, blocks.length) }];
}

/** Computes translated and total translatable block counts for each chapter in one pass. */
export function chapterProgress(
  blocks: ReadonlyArray<Pick<DocumentBlock, 'id' | 'type'>>,
  chapters: ReadonlyArray<DocumentChapter>,
  units: Readonly<Record<string, string>> = {},
): Record<string, ChapterProgress> {
  const progress: Record<string, ChapterProgress> = {};
  for (const chapter of chapters) {
    let translated = 0, total = 0;
    const end = Math.min(blocks.length, chapter.endBlock);
    for (let i = Math.max(0, chapter.startBlock); i < end; i++) {
      const block = blocks[i]!;
      if (!isTranslatable(block)) continue;
      total++;
      if (Object.prototype.hasOwnProperty.call(units, block.id)) translated++;
    }
    progress[chapter.id] = { translated, total };
  }
  return progress;
}

/**
 * Book-wide excerpt for glossary extraction: book title/author, full chapter outline, and
 * representative concept/opening prose distributed across chapters so textbooks keep consistent
 * terminology from Chapter 1 through the Appendix.
 */
export function bookGlossarySample(
  blocks: DocumentBlock[],
  name: string,
  chapters?: ReadonlyArray<DocumentChapter>,
  metadata?: DocumentMetadata,
  maximum = 3600,
): string {
  if (!chapters || chapters.length < 2) return glossarySample(blocks, name, Math.min(2400, maximum));
  const parts: string[] = [];
  let used = 0;
  const push = (text: string) => {
    if (!text || used >= maximum) return;
    const sep = parts.length ? '\n\n' : '';
    const room = maximum - used - sep.length;
    if (room <= 0) return;
    const piece = text.slice(0, room);
    parts.push(piece);
    used += sep.length + piece.length;
  };
  push(titleContext(blocks, name, 240, metadata));
  const toc = chapters.slice(0, 60).map(chapter => `- ${chapter.title}`).join('\n').slice(0, 1400);
  if (toc) push(`Chapters:\n${toc}`);
  // Sample up to 8 parsed chapters evenly across the book, prioritizing concept/definition prose.
  const populated = chapters.filter(chapter => chapter.endBlock > chapter.startBlock);
  const sampleCount = Math.min(populated.length, 8);
  const picked = new Set<number>();
  for (let i = 0; i < sampleCount; i++) {
    picked.add(Math.min(populated.length - 1, Math.floor((i * populated.length) / sampleCount)));
  }
  const excerpts: string[] = [];
  for (const idx of picked) {
    const chapter = populated[idx]!;
    const slice = blocks.slice(chapter.startBlock, chapter.endBlock).filter(block => block.type === 'paragraph' && block.text.trim().length > 60);
    const concept = slice.find(block => TEXTBOOK_CONCEPT.test(block.text));
    const chosen = concept ?? slice[0];
    if (chosen) excerpts.push(`[${chapter.title}] ${chosen.text.replace(/\s+/g, ' ').trim().slice(0, 260)}`);
  }
  if (excerpts.length) push(`Excerpts:\n${excerpts.join('\n')}`);
  return parts.join('\n\n').slice(0, maximum);
}

/**
 * Compact excerpt for one-shot glossary extraction: title, abstract, section headings
 * and opening paragraphs, bounded to keep the glossary call fast.
 */
export function glossarySample(blocks: DocumentBlock[], name: string, maximum = 2400): string {
  const parts: string[] = [];
  let used = 0;
  const push = (text: string) => {
    if (!text || used >= maximum) return;
    const sep = parts.length ? '\n\n' : '';
    const room = maximum - used - sep.length;
    if (room <= 0) return;
    const piece = text.slice(0, room);
    parts.push(piece);
    used += sep.length + piece.length;
  };
  const intro = documentContext(blocks, name, Math.min(2000, maximum));
  push(intro);
  const prose = blocks.filter(isTranslatable);
  const title = prose.find(block => block.type === 'heading')?.text.replace(/\s+/g, ' ').trim();
  const headings: string[] = [];
  const seen = new Set<string>(title ? [title.toLowerCase()] : []);
  for (const block of prose) {
    if (block.type !== 'heading') continue;
    const line = block.text.replace(/\s+/g, ' ').trim();
    if (!line || seen.has(line.toLowerCase())) continue;
    seen.add(line.toLowerCase());
    headings.push(line);
  }
  if (headings.length) push(`Headings:\n${headings.slice(0, 40).map(line => `- ${line}`).join('\n').slice(0, 1000)}`);
  const opening: string[] = [];
  for (const block of prose) {
    if (block.type !== 'paragraph') continue;
    const line = block.text.replace(/\s+/g, ' ').trim();
    if (!line || intro.includes(line.slice(0, Math.min(120, line.length)))) continue;
    opening.push(line);
    if (opening.join('\n').length >= maximum - used) break;
  }
  if (opening.length) push(`Excerpt:\n${opening.join('\n')}`);
  return parts.join('\n\n').slice(0, maximum);
}

function tailText(text: string, maximum: number): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= maximum) return compact;
  const slice = compact.slice(-maximum);
  const space = slice.indexOf(' ');
  return space > 0 && space < slice.length / 2 ? `…${slice.slice(space + 1)}` : `…${slice}`;
}

/**
 * Read-only local background for each translatable block: the active chapter/section heading and
 * the tail of the preceding prose in that section, so parallel batches keep continuity
 * across batch boundaries and figure/table breaks.
 */
export function blockContexts(
  blocks: DocumentBlock[],
  maxPreceding = 220,
  chapters?: ReadonlyArray<DocumentChapter>,
): Record<string, string> {
  const contexts: Record<string, string> = {};
  const title = blocks.find(block => block.type === 'heading')?.text.replace(/\s+/g, ' ').trim();
  let chapterIdx = 0;
  let section = '';
  let recent: string[] = [];
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]!;
    while (chapters && chapterIdx < chapters.length && index >= chapters[chapterIdx]!.endBlock) {
      chapterIdx++;
      section = '';
      recent = [];
    }
    const chapter = chapters && chapterIdx < chapters.length && index >= chapters[chapterIdx]!.startBlock ? chapters[chapterIdx]!.title : '';
    const text = block.text.replace(/\s+/g, ' ').trim();
    if (block.type === 'heading') {
      if (text && text !== title && text !== chapter) section = text;
      else if (text === chapter) section = '';
      recent = [];
      continue;
    }
    if (!isTranslatable(block) || !text) continue;
    const parts: string[] = [];
    if (chapter) parts.push(`Chapter: ${chapter}`);
    if (section) parts.push(`Section: ${section}`);
    if (recent.length) parts.push(`Preceding text: ${tailText(recent.join(' '), maxPreceding)}`);
    if (parts.length) contexts[block.id] = parts.join('\n');
    // Captions and footnotes do not displace the body prose that may continue right after a figure.
    if (block.type === 'paragraph' || block.type === 'list') recent = [...recent.slice(-1), text];
  }
  return contexts;
}
