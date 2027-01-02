import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { unzipSync, strFromU8 } from 'fflate';
import { formatTable, type BlockType, type DocumentBlock } from '@oit/core';
import { ListDepth, listItem } from './list-marker.ts';
import { STRUCTURE_SCRIPT, applyStructure, type PdfStructure } from './pdf-structure.ts';
import { imageDimensions, mineruRenderScale, pixelsToPt } from './image-size.ts';
import type { DocumentAsset } from './store.ts';

/**
 * MinerU (https://github.com/opendatalab/MinerU) reads PDFs with layout and formula
 * models and returns LaTeX for display and inline math. It runs as its own local
 * HTTP service so its models stay loaded between documents.
 */

type Block = Omit<DocumentBlock, 'id'>;
export type MineruBBox = [number, number, number, number];
interface MineruCaption { content?: string; bbox?: MineruBBox }
export interface MineruBlock {
  type: string; sub_type?: string; level?: number; content?: string; image_source?: string;
  bbox?: MineruBBox;
  /** The bullet the PDF shows before the text, which MinerU leaves out, and where it stands across the page. */
  marker?: string; indent?: number;
  /** The text before italics, bold and code were marked in it: where it belongs is told from this. */
  plain?: string;
  /** The box drawn around the block on its page: neighbours with the same number share it. */
  box?: number;
  captions?: MineruCaption[]; footnotes?: MineruCaption[];
}
export interface MineruResult { pages: Array<{ page_idx: number; blocks: MineruBlock[] }>; metadata?: { document?: { page_count?: number } } }

const DROPPED = new Set(['header', 'footer', 'page_number', 'aside_text', 'page_header', 'page_footer']);
/** Text that has come to an end: closing punctuation, also inside a formula MinerU closed after it (`$q.$`). */
const ENDED = /(?:[.!?:;。！？：；]["'”’)\]]*|[.!?]\s*\$)$/;
/** Abbreviations whose full stop does not end a sentence. */
const ABBREVIATION = /(?:\bet al|\be\.g|\bi\.e|\bcf|\bvs)\.$/;
const FLOATS = new Set(['image', 'chart', 'table']);
/** A caption MinerU set apart from its figure as ordinary text: `Figure 1. Decision paths…`, not `Figure 1 shows…`. */
const CAPTION_TEXT = /^(?:\*\*)?(?:Figure|Fig\.|Table)\s*[A-Z]?\d+(?:\.\d+)*\s*[.:|](?:\*\*)?\s+\S/;
/** A numbered statement or caption opens a block of its own wherever it stands. */
const OPENS_BLOCK = /^(?:\*\*|(?:Theorem|Lemma|Proposition|Corollary|Definition|Algorithm|Assumption|Example|Remark|Claim|Fact|Figure|Fig\.|Table)\s*[A-Z]?\d|Proof\b)/;
/** Text that opens with a raised mark, as only a footnote does. */
const RAISED_MARK = /^\s*<sup>\s*(?:\d{1,2}|(?:\\?[*∗†‡§¶⋆])+)\s*<\/sup>/;
const ORCID_AUTHOR = /\[[^\]\n]+\]\(https:\/\/orcid\.org\//;
const THEOREM = /^(?:Theorem|Lemma|Proposition|Corollary|Definition|Algorithm|Assumption|Example|Remark|Claim|Fact|Proof)\b[^\n]{0,160}$/;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** Prefixes that legitimately keep their hyphen when split across a column/page break (e.g. `pre-` + `training`). */
const COMPOUND_HYPHEN_PREFIXES = new Set([
  'pre', 'post', 'non', 'self', 'semi', 'multi', 'cross', 'zero', 'one', 'two', 'few', 'fine',
  'high', 'low', 'max', 'min', 'mid', 'sub', 'co', 're', 'bi', 'tri', 'log', 'in', 'out', 'end',
  'real', 'open', 'full', 'half', 'top', 'all', 'well', 'long', 'short', 'large', 'small',
  'text', 'image', 'vision', 'task', 'data', 'class', 'batch', 'layer', 'step', 'stage', 'scale',
  'time', 'world', 'level', 'based', 'free', 'wise', 'like', 'style', 'left', 'right', 'single',
  'double', 'dual', 'inter', 'intra', 'over', 'under', 'meta', 'auto', 'zero', 'anti', 'de',
]);

/** Joins a paragraph fragment split across a column or page break, repairing hyphenated word breaks. */
function joinContinuation(previous: string, next: string): string {
  // Italics or bold that go on over the break are one stretch.
  const mark = /(?<![*\\])(\*{1,2})(-?)$/.exec(previous);
  if (mark && next.startsWith(mark[1]!) && /[^*\s]/.test(next[mark[1]!.length] ?? ' ')) return joinContinuation(previous.slice(0, mark.index) + mark[2], next.slice(mark[1]!.length));
  const hyphen = /([A-Za-z]{2,})-$/.exec(previous);
  if (hyphen && /^[a-z]/.test(next)) {
    return COMPOUND_HYPHEN_PREFIXES.has(hyphen[1]!.toLowerCase()) ? `${previous}${next}` : `${previous.slice(0, -1)}${next}`;
  }
  // One link broken over two lines comes back as two links to the same address.
  const open = /\[([^\]\n]+)\]\(([^\s()]+)\)$/.exec(previous), rest = /^\[([^\]\n]+)\]\(([^\s()]+)\)/.exec(next);
  if (open && rest && open[2] === rest[2]) return `${previous.slice(0, open.index)}[${open[1]}${rest[1]}](${open[2]})${next.slice(rest[0].length)}`;
  return `${previous} ${next}`;
}

/** Section numbering gives a heading's depth (`2` → 2, `2.1` → 3); MinerU reports one level for all of them. */
function headingLevel(text: string, reported = 2): number {
  const numbering = /^(\d+(?:\.\d+)*|[A-Z](?:\.\d+)+)\.?\s+\S/.exec(text)?.[1];
  return Math.min(4, Math.max(2, reported, numbering ? numbering.split('.').length + 1 : 2));
}

const comparable = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();

function validBBox(bbox: unknown): bbox is MineruBBox {
  return Array.isArray(bbox) && bbox.length === 4
    && bbox.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1)
    && bbox[2]! > bbox[0]! && bbox[3]! > bbox[1]!;
}

/** MinerU output is Markdown-flavoured: decode entities and keep the text of the few HTML tags it emits. */
function clean(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t: string, inner: string) => {
      const core = inner.trim();
      return core ? `${/^\s*/.exec(inner)![0]}**${core}**${/\s*$/.exec(inner)![0]}` : inner;
    })
    .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t: string, inner: string) => {
      const core = inner.trim();
      return core ? `${/^\s*/.exec(inner)![0]}*${core}*${/\s*$/.exec(inner)![0]}` : inner;
    })
    .replace(/<sup>(.*?)<\/sup>/g, '$1').replace(/<sub>(.*?)<\/sub>/g, '$1').replace(/<\/?(?:span|b|i|em|strong|u)\b[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|apos|nbsp);|&#(\d+);|&#x([0-9a-f]+);/gi, (match, name?: string, decimal?: string, hex?: string) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? match;
      const code = decimal ? Number(decimal) : parseInt(hex!, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    // Math MinerU wrapped in escaped dollars (`\$v \leq \hat{v}\$`) is still math; two amounts around a name (`gpt\_4o`) are not.
    .replace(/\\\$([^$\n]+?)\\\$/g, (match, math: string) => /\\[A-Za-z]|(?<!\\)[_^]/.test(math) ? `$${math}$` : match)
    // Inline math as `$x$`, without the padding spaces some models add inside the delimiters.
    .replace(/(?<![\\$])\$(?!\$)\s*([^$\n]+?)\s*\$(?!\$)/g, (_match, math: string) => `$${math}$`)
    .replace(/[ \t]+/g, ' ').trim();
}

/** HTML tables (used for merged cells) as a grid; a spanning cell repeats its text across the cells it covers. */
function htmlTableRows(html: string): string[][] | undefined {
  const grid: string[][] = [];
  const pending = new Map<string, string>();
  [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].forEach((row, r) => {
    const cells = grid[r] ??= [];
    let c = 0;
    for (const cell of row[1]!.matchAll(/<t([dh])\b([^>]*)>([\s\S]*?)<\/t\1>/gi)) {
      while (cells[c] !== undefined || pending.has(`${r}:${c}`)) { if (pending.has(`${r}:${c}`)) { cells[c] = pending.get(`${r}:${c}`)!; pending.delete(`${r}:${c}`); } c++; }
      const rows = Math.min(50, Number(/rowspan="?(\d+)/i.exec(cell[2]!)?.[1] ?? 1)), columns = Math.min(50, Number(/colspan="?(\d+)/i.exec(cell[2]!)?.[1] ?? 1));
      const text = clean(cell[3]!.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ''));
      for (let dr = 0; dr < rows; dr++) for (let dc = 0; dc < columns; dc++) {
        if (dr === 0) cells[c + dc] = text; else pending.set(`${r + dr}:${c + dc}`, text);
      }
      c += columns;
    }
    for (const [key, text] of pending) { const [pr, pc] = key.split(':').map(Number); if (pr === r && cells[pc!] === undefined) { cells[pc!] = text; pending.delete(key); } }
  });
  const rows = grid.filter(row => row.some(cell => cell?.trim())).map(row => Array.from(row, cell => cell ?? ''));
  // Rows that only exist to hold a rowspan repeat the row above; keep one.
  return rows.length ? rows.filter((row, index) => index === 0 || row.join('|') !== rows[index - 1]!.join('|')) : undefined;
}

/** A pipe table with one column is a boxed theorem or note that layout analysis took for a table. */
function singleColumnRows(table: string): string[] | undefined {
  if (/<table\b/i.test(table)) return undefined;
  const rows = table.trim().split('\n').filter(line => !/^\|?[\s:|-]+\|?$/.test(line));
  if (!rows.length || !rows.some(row => /(?<!\\)\|/.test(row)) || rows.some(row => (row.match(/(?<!\\)\|/g) ?? []).length > 2)) return undefined;
  return rows.map(row => row.replace(/^\s*\|/, '').replace(/\|\s*$/, '').trim()).filter(Boolean);
}

/**
 * Whether `next` goes on with the unfinished paragraph `previous`. Starting in lower case is
 * proof enough. A capital (`Pourreza and` + `Rafiei, 2024`) counts only right after a page or
 * column break, when the text before it stops at a word instead of at punctuation.
 */
function continues(previous: string, next: string, position: { pageBreak: boolean; from?: MineruBBox; to?: MineruBBox }): boolean {
  if (listItem(next) || (ENDED.test(previous) && !ABBREVIATION.test(previous))) return false;
  if (previous.length < 25 && !/[A-Za-z]{2,}-$/.test(previous)) return false;
  if (/^[\p{Ll}(,$&]/u.test(next)) return true;
  const { pageBreak, from, to } = position;
  const columnBreak = !!from && !!to && from[3] >= 0.6 && to[1] < from[1] && to[0] >= from[2] - 0.02;
  return (pageBreak || columnBreak) && previous.length >= 60 && /[\p{L},]$/u.test(previous) && /^\p{Lu}/u.test(next) && !OPENS_BLOCK.test(next);
}

export interface MineruBlocks { blocks: Block[]; assets: DocumentAsset[]; pageCount: number }
/** Page widths and heights in points by 1-based page number, for sizing images as printed. */
export type PageSizes = ReadonlyMap<number, readonly [number, number]>;

/**
 * Turns MinerU's pages into blocks a few pages at a time, in page order, so a long book is
 * never converted twice and the images of pages already read need not stay in memory.
 * `push` returns every block so far, but only the images its own pages added.
 */
export function createMineruAccumulator(assetPrefix = '', pageSizes?: PageSizes) {
  const blocks: Block[] = [];
  let figures = 0, formulas = 0, tables = 0, pageCount = 0;
  // How deep the current list goes, from where its items stand across the page (9 pt on a letter page).
  const depth = new ListDepth(0.015);
  const prose = (text: string, page: number, type: BlockType = 'paragraph', raw?: MineruBlock) => {
    if (!text) return;
    const item = type !== 'paragraph' ? undefined : raw?.marker ? { marker: raw.marker, text } : listItem(text);
    if (!item) { blocks.push({ type, text, page }); return; }
    const start = raw?.indent ?? raw?.bbox?.[0];
    const level = start === undefined ? 1 : depth.next(start, raw?.bbox?.[2]);
    blocks.push({ type: 'list', marker: item.marker, text: item.text, ...(level > 1 ? { level } : {}), page });
  };
  // Prose a box held: a theorem title becomes a small heading, the statement one paragraph.
  const boxed = (lines: string[], page: number) => {
    const [first, ...rest] = lines;
    if (first && THEOREM.test(first) && rest.length) { blocks.push({ type: 'heading', text: first, level: 4, page }); prose(rest.join(' '), page); }
    else prose(lines.join(' '), page);
  };
  // The paragraph or list item the text may still carry on from, and where its last part stands.
  let lastProse: Block | undefined, lastPlain = '', lastPage = -1, lastBox: MineruBBox | undefined;
  // Page headers seen so far and the title, which MinerU now and then reads as body text on a later page.
  const runningHeads = new Set<string>();
  let previousPage = 0;

  const snapshot = () => ({ blocks: blocks.filter(block => block.text.trim() || block.asset).map(block => ({ ...block })), pageCount });
  const push = (result: MineruResult, files: Record<string, Uint8Array>): MineruBlocks => {
    const newAssets: DocumentAsset[] = [];
    const image = (source: string | undefined, kind: 'figure' | 'formula' | 'table', pageNumber: number) => {
      const bytes = source ? files[source] : undefined;
      const extension = source?.toLowerCase().match(/\.(png|jpe?g)$/)?.[1];
      if (!bytes?.length || !extension) return undefined;
      const index = kind === 'figure' ? ++figures : kind === 'formula' ? ++formulas : ++tables;
      const name = `${assetPrefix}${kind}-${index}.${extension === 'png' ? 'png' : 'jpg'}`;
      newAssets.push({ name, bytes: Buffer.from(bytes) });
      const dims = imageDimensions(bytes);
      const widthPt = dims ? pixelsToPt(dims.width, mineruRenderScale(pageSizes?.get(pageNumber))) : undefined;
      return { name, widthPt };
    };
    if (result.metadata?.document?.page_count) pageCount = result.metadata.document.page_count;
    for (const page of [...result.pages].sort((a, b) => a.page_idx - b.page_idx)) {
      const number = page.page_idx + 1;
      pageCount = Math.max(pageCount, number);
      // Nothing carries on over a page that was not read.
      if (number !== previousPage + 1) lastProse = undefined;
      previousPage = number;
      // A footnote MinerU lists ahead of the page's text, even ahead of the title, goes after it.
      const firstText = page.blocks.findIndex(block => !DROPPED.has(block.type) && block.type !== 'page_footnote');
      const early = page.blocks.slice(0, Math.max(0, firstText)).filter(block => block.type === 'page_footnote');
      let afterFloat = false;
      for (const raw of [...page.blocks.filter(block => !early.includes(block)), ...early]) {
        const box = validBBox(raw.bbox) ? raw.bbox : undefined;
        if (DROPPED.has(raw.type)) {
          if (raw.type === 'header' || raw.type === 'page_header') runningHeads.add(comparable(clean(raw.content ?? '')));
          continue;
        }
        let text = clean(raw.content ?? '');
        const plain = raw.plain === undefined ? text : clean(raw.plain);
        if (raw.type === 'text' && box && box[3] <= 0.12 && text && runningHeads.has(comparable(text))) continue;
        const besideFloat = afterFloat;
        afterFloat = FLOATS.has(raw.type);
        const captions = (raw.captions ?? []).map(caption => clean(caption.content ?? '')).filter(Boolean);
        const notes = (raw.footnotes ?? []).map(note => clean(note.content ?? '')).filter(Boolean);
        const before = blocks.length;
        switch (raw.type) {
          case 'doc_title': case 'title':
            runningHeads.add(comparable(text));
            blocks.push({ type: 'heading', text, level: 1, page: number }); break;
          case 'paragraph_title':
            blocks.push({ type: 'heading', text, level: headingLevel(text, raw.level), page: number }); break;
          case 'equation': case 'interline_equation': {
            const img = image(raw.image_source, 'formula', number);
            // LaTeX renders; the crop stays for an agent to check or repair it.
            const latex = (raw.content ?? '').replace(/&(lt|gt|amp);/g, (_m, name: string) => ENTITIES[name]!).trim();
            if (latex || img) blocks.push({ type: 'formula', text: latex, page: number, ...(img ? { asset: img.name, ...(img.widthPt ? { widthPt: img.widthPt } : {}) } : {}) });
            break;
          }
          case 'image': case 'chart': {
            const img = image(raw.image_source, 'figure', number);
            if (img) blocks.push({ type: 'figure', text: '', asset: img.name, ...(img.widthPt ? { widthPt: img.widthPt } : {}), page: number });
            for (const caption of captions) blocks.push({ type: 'caption', text: caption, page: number });
            break;
          }
          case 'table': {
            const rows = singleColumnRows(raw.content ?? '');
            // A captionless single-column pipe table is a boxed theorem or note, not a data table.
            if (rows && !captions.length) { boxed(rows.map(clean), number); break; }
            for (const caption of captions) blocks.push({ type: 'caption', text: caption, page: number });
            const img = image(raw.image_source, 'table', number);
            if (img) { blocks.push({ type: 'table', text: '', asset: img.name, ...(img.widthPt ? { widthPt: img.widthPt } : {}), page: number }); break; }
            const html = /<table\b/i.test(raw.content ?? '') ? htmlTableRows(raw.content!) : undefined;
            if (html) blocks.push({ type: 'table', text: formatTable(html), page: number });
            else if (rows) boxed(rows.map(clean), number);
            else if (text) blocks.push({ type: 'table', text: (raw.content ?? '').split('\n').map(line => clean(line)).join('\n'), page: number });
            break;
          }
          case 'code':
            if (raw.sub_type === 'algorithm' && /[a-z]{3,}\s+[a-z]{3,}/i.test(text) && !/[;{}]\s*$/m.test(raw.content ?? '')) boxed((raw.content ?? '').split('\n').map(clean).filter(Boolean), number);
            else if (raw.content?.trim()) blocks.push({ type: 'code', text: raw.content.replace(/\s+$/, ''), page: number });
            break;
          case 'ref_text': {
            // The rest of an entry cut by a page break has no `[12]` of its own.
            const entry = blocks.at(-1);
            if (entry?.type === 'reference' && /^\[\d+\]/.test(entry.text) && !/^\[\d+\]\s/.test(text)) { entry.text = joinContinuation(entry.text, text); continue; }
            prose(text, number, 'reference'); break;
          }
          case 'page_footnote': case 'footnote': prose(text, number, 'footnote'); break;
          case 'list':
            // A line with no marker of its own is still an item: MinerU says this is a list.
            for (const line of (raw.content ?? '').split('\n').map(clean).filter(Boolean)) prose(line, number, 'paragraph', listItem(line) ? raw : { ...raw, marker: '•' });
            break;
          default: {
            if (besideFloat && CAPTION_TEXT.test(plain)) { afterFloat = true; blocks.push({ type: 'caption', text, page: number }); break; }
            if (box && box[1] >= 0.5 && RAISED_MARK.test(raw.plain ?? raw.content ?? '')) { prose(text, number, 'footnote'); break; }
            // A paragraph cut by a column or page break, or by a figure set at the top of a page, continues
            // mid-word (`compro-` + `mises`) or mid-sentence (`... learns a` + `multi-modal ...`).
            if (lastProse && !raw.marker && raw.box === lastProse.box && continues(lastPlain, plain, { pageBreak: lastPage !== number, from: lastBox, to: box })) {
              lastProse.text = joinContinuation(lastProse.text, text); lastPlain = `${lastPlain} ${plain}`; lastPage = number; lastBox = box; continue;
            }
            // Journal title pages give each author a line of name and affiliation; MinerU runs several into one.
            if (number === 1) {
              text = text.replace(/https:\/\/orcid\.org\//gi, 'https://orcid.org/');
              if (text.search(ORCID_AUTHOR) === 0) {
                // A line of names and affiliations is not prose that later text could carry on.
                prose(text.replace(new RegExp(`\\s+(?=${ORCID_AUTHOR.source})`, 'g'), '\n'), number); lastProse = undefined; continue;
              }
            }
            prose(text, number, 'paragraph', raw);
          }
        }
        for (const note of notes) blocks.push({ type: 'footnote', text: note, page: number });
        const added = blocks.slice(before);
        const tail = added.at(-1);
        // Figures, tables, numbered algorithms and footnotes are set into the text, not part of it: what they interrupt goes on after them.
        const inset = FLOATS.has(raw.type) && added.some(block => block.type === 'figure' || block.type === 'table' || block.type === 'caption')
          || raw.type === 'code' && /^Algorithm\s+\d/.test(text) || added.every(block => block.type === 'footnote' || block.type === 'caption');
        if (raw.box) for (const block of added) block.box = raw.box;
        if (inset) continue;
        if (tail?.type !== 'list') depth.reset();
        if (tail && (tail.type === 'paragraph' || tail.type === 'list')) { lastProse = tail; lastPlain = raw.plain === undefined ? tail.text : plain; lastPage = number; lastBox = box; }
        else lastProse = undefined;
      }
    }
    return { ...snapshot(), assets: newAssets };
  };
  return { push, snapshot };
}

export const mineruBlocks = (result: MineruResult, files: Record<string, Uint8Array>, pageSizes?: PageSizes): MineruBlocks =>
  createMineruAccumulator('', pageSizes).push(result, files);

/** MinerU's structured pages and the images they reference, before conversion to blocks. */
export interface MineruOutput { result: MineruResult; files: Record<string, Uint8Array> }

export function unpackMineruArchive(zip: Uint8Array): MineruOutput {
  const files = unzipSync(zip, { filter: file => file.name === 'structured_content.json' || (/^images\/[^/]+\.(?:png|jpe?g)$/i.test(file.name) && file.originalSize < 20_000_000) });
  const structured = files['structured_content.json'];
  if (!structured) throw new Error('MinerU returned no structured content');
  delete files['structured_content.json'];
  return { result: JSON.parse(strFromU8(structured)) as MineruResult, files };
}

export interface TableCropJob {
  image_source: string;
  page_idx: number;
  bbox: MineruBBox;
  min_y: number | null;
  max_y: number | null;
  /** A `chart` is only cut again when it is one embedded picture; `page` asks whether the whole page is one, taken apart by MinerU. */
  kind?: 'table' | 'image' | 'chart' | 'page';
  min_x?: number | null;
  max_x?: number | null;
  /** For a figure, everything else MinerU read on its page but its own captions; for a page, everything on it. */
  others?: MineruBBox[];
  /** The figure's own captions and footnotes; they may be words inside the picture itself. */
  own?: MineruBBox[];
}

/**
 * Finds MinerU table blocks that have both an image crop and normalized page bbox,
 * together with vertical neighbor bounds on the same page so padded re-cropping
 * captures clipped `\toprule`/`\bottomrule` borders without bleeding into captions.
 */
export function tableCropJobs(result: MineruResult, files: Record<string, Uint8Array>): TableCropJob[] {
  const jobs: TableCropJob[] = [];
  for (const page of result.pages) {
    // Gather every non-table bounding box (including captions, footnotes, headers/footers) on this page.
    const boxes: Array<{ owner: MineruBlock; isTableSelf: boolean; bbox: MineruBBox }> = [];
    for (const block of page.blocks) {
      if (validBBox(block.bbox)) boxes.push({ owner: block, isTableSelf: true, bbox: block.bbox });
      for (const ann of [...(block.captions ?? []), ...(block.footnotes ?? [])]) {
        if (validBBox(ann.bbox)) boxes.push({ owner: block, isTableSelf: false, bbox: ann.bbox });
      }
    }
    for (const block of page.blocks) {
      if (block.type !== 'table' || !block.image_source || !files[block.image_source] || !validBBox(block.bbox)) continue;
      // Match mineruBlocks(): captionless single-column pipe tables become prose boxes, not table images.
      const captions = (block.captions ?? []).map(c => clean(c.content ?? '')).filter(Boolean);
      if (singleColumnRows(block.content ?? '') && !captions.length) continue;
      const [x0, y0, x1, y1] = block.bbox;
      let minY: number | null = null;
      let maxY: number | null = null;
      for (const other of boxes) {
        if (other.owner === block && other.isTableSelf) continue;
        const [ox0, oy0, ox1, oy1] = other.bbox;
        // Ignore boxes in another column that do not horizontally overlap this table.
        if (ox1 <= x0 || ox0 >= x1) continue;
        if (oy1 <= y0 + 0.004) minY = minY === null ? oy1 : Math.max(minY, oy1);
        if (oy0 >= y1 - 0.004) maxY = maxY === null ? oy0 : Math.min(maxY, oy0);
      }
      jobs.push({ image_source: block.image_source, page_idx: page.page_idx, bbox: block.bbox, min_y: minY, max_y: maxY });
    }
  }
  return jobs;
}

/**
 * Finds MinerU figure (`image` and `chart`) blocks with normalized page bboxes plus both vertical
 * and horizontal neighbor bounds so padded re-cropping recovers clipped figure labels
 * (e.g. wide titles or axis labels extending slightly outside MinerU's detection box)
 * without bleeding into adjacent columns or captions.
 */
export function figureCropJobs(result: MineruResult, files: Record<string, Uint8Array>): TableCropJob[] {
  const jobs: TableCropJob[] = [];
  for (const page of result.pages) {
    const boxes: Array<{ owner: MineruBlock; isSelf: boolean; bbox: MineruBBox }> = [];
    for (const block of page.blocks) {
      if (validBBox(block.bbox)) boxes.push({ owner: block, isSelf: true, bbox: block.bbox });
      for (const ann of [...(block.captions ?? []), ...(block.footnotes ?? [])]) {
        if (validBBox(ann.bbox)) boxes.push({ owner: block, isSelf: false, bbox: ann.bbox });
      }
    }
    for (const block of page.blocks) {
      if ((block.type !== 'image' && block.type !== 'chart') || !block.image_source || !files[block.image_source] || !validBBox(block.bbox)) continue;
      const others = boxes.filter(other => other.owner !== block).map(other => other.bbox);
      const own = boxes.filter(other => other.owner === block && !other.isSelf).map(other => other.bbox);
      const [x0, y0, x1, y1] = block.bbox;
      let minY: number | null = null;
      let maxY: number | null = null;
      let minX: number | null = null;
      let maxX: number | null = null;
      for (const other of boxes) {
        if (other.owner === block && other.isSelf) continue;
        const [ox0, oy0, ox1, oy1] = other.bbox;
        if (ox1 > x0 && ox0 < x1) {
          if (oy1 <= y0 + 0.004) minY = minY === null ? oy1 : Math.max(minY, oy1);
          if (oy0 >= y1 - 0.004) maxY = maxY === null ? oy0 : Math.min(maxY, oy0);
        }
        if (oy1 > y0 && oy0 < y1) {
          if (ox1 <= x0 + 0.004) minX = minX === null ? ox1 : Math.max(minX, ox1);
          if (ox0 >= x1 - 0.004) maxX = maxX === null ? ox0 : Math.min(maxX, ox0);
        }
      }
      jobs.push({ kind: block.type, image_source: block.image_source, page_idx: page.page_idx, bbox: block.bbox, min_y: minY, max_y: maxY, min_x: minX, max_x: maxX, others, own });
    }
  }
  return jobs;
}

/** A page without a text layer that holds more characters than this is a scanned page to read, not a cover or a plate to look at. */
export const PICTURE_PAGE_TEXT = 400;

/** A part MinerU shows as an image. A one-column table without a caption is boxed prose, which mineruBlocks() reads as text. */
const isPiece = (block: MineruBlock) => FLOATS.has(block.type) && !!block.image_source
  && !(block.type === 'table' && singleColumnRows(block.content ?? '') && !block.captions?.some(caption => clean(caption.content ?? '')));

/**
 * Pages that may be one picture MinerU took apart, such as a book cover: it cut a picture out of them
 * and read only a few words. Whether they are is for the PDF itself to say.
 */
export function picturePageJobs(result: MineruResult, files: Record<string, Uint8Array>): TableCropJob[] {
  return result.pages.flatMap((page): TableCropJob[] => {
    const blocks = page.blocks.filter(block => !DROPPED.has(block.type));
    const piece = blocks.find(block => isPiece(block) && files[block.image_source!]);
    const others = blocks.map(block => block.bbox).filter(validBBox);
    const characters = blocks.reduce((sum, block) => sum + (isPiece(block) ? 0 : clean(block.content ?? '').length), 0);
    if (!piece || others.length < blocks.length || characters > PICTURE_PAGE_TEXT) return [];
    return [{ kind: 'page', image_source: piece.image_source!, page_idx: page.page_idx, bbox: piece.bbox!, min_y: null, max_y: null, others }];
  });
}

/**
 * Puts pages that are one picture back together: the whole picture stands where its first piece stood.
 * The words MinerU read in it stay where they are, since they may be all that names the book, and the
 * picture's own words can be neither searched nor translated. `pictures` gives each such page its image.
 */
export function joinPicturePages(result: MineruResult, pictures: ReadonlyMap<number, string>): MineruResult {
  return { ...result, pages: result.pages.map(page => {
    const image_source = pictures.get(page.page_idx);
    if (!image_source) return page;
    const pieces = page.blocks.filter(isPiece);
    const whole: MineruBlock = { type: 'image', image_source, captions: pieces.flatMap(piece => piece.captions ?? []), footnotes: pieces.flatMap(piece => piece.footnotes ?? []) };
    return { ...page, blocks: page.blocks.flatMap(block => block === pieces[0] ? [whole] : pieces.includes(block) ? [] : [block]) };
  }) };
}

const PAD_TABLE_SCRIPT = [
  'import base64, ctypes, io, json, sys',
  'import numpy as np',
  'import pypdfium2 as pdfium',
  'import pypdfium2.raw as pdfium_c',
  'jobs = json.loads(sys.stdin.buffer.readline())',
  'data = sys.stdin.buffer.read()',
  'if not jobs or not data:',
  '    print(json.dumps({"images": {}, "pictures": {}}))',
  '    sys.exit(0)',
  'doc = pdfium.PdfDocument(data)',
  'base_scale, max_edge, trim_margin = 200.0 / 72.0, 3500.0, 6',
  '# What a page shows of a picture: LaTeX trims one by drawing it whole behind a clip path.',
  'def visible(obj):',
  '    l, b, r, t = obj.get_bounds()',
  '    clip = pdfium_c.FPDFPageObj_GetClipPath(obj)',
  '    for path in range(max(0, pdfium_c.FPDFClipPath_CountPaths(clip)) if clip else 0):',
  '        points = []',
  '        for part in range(max(0, pdfium_c.FPDFClipPath_CountPathSegments(clip, path))):',
  '            x, y = ctypes.c_float(), ctypes.c_float()',
  '            if pdfium_c.FPDFPathSegment_GetPoint(pdfium_c.FPDFClipPath_GetPathSegment(clip, path, part), x, y):',
  '                points.append((x.value, y.value))',
  '        if points:',
  '            xs, ys = zip(*points)',
  '            l, b, r, t = max(l, min(xs)), max(b, min(ys)), min(r, max(xs)), min(t, max(ys))',
  '    return l, b, r, t',
  '# The pictures embedded in a page: the share of the page each covers, and its corners in page units.',
  'def embedded(page):',
  '    left, bottom, right, top = page.get_bbox()',
  '    found = []',
  '    for obj in page.get_objects(filter=[pdfium_c.FPDF_PAGEOBJ_IMAGE]):',
  '        l, b, r, t = visible(obj)',
  '        if r <= l or t <= b:',
  '            continue',
  '        corners = [(l, b), (l, t), (r, b), (r, t)]',
  '        form = obj.container',
  '        while form is not None:',
  '            matrix = form.get_matrix()',
  '            corners = [matrix.on_point(x, y) for x, y in corners]',
  '            form = form.container',
  '        xs, ys = zip(*corners)',
  '        l, b, r, t = max(left, min(xs)), max(bottom, min(ys)), min(right, max(xs)), min(top, max(ys))',
  '        if r > l and t > b:',
  '            found.append(((r - l) * (t - b) / ((right - left) * (top - bottom)), (l, b, r, t)))',
  '    return found',
  '# In a scan every page is a picture; its pages are there to be read.',
  'def is_scan():',
  '    sample = range(0, len(doc), max(1, len(doc) // 20))',
  '    return 2 * sum(any(share >= 0.4 for share, _ in embedded(doc[i])) for i in sample) > len(sample)',
  'def on_bitmap(box, bitmap, page):',
  '    convert = bitmap.get_posconv(page)',
  '    (ax, ay), (bx, by) = convert.to_bitmap(box[0], box[1]), convert.to_bitmap(box[2], box[3])',
  '    return max(0, min(ax, bx)), max(0, min(ay, by)), min(bitmap.width, max(ax, bx)), min(bitmap.height, max(ay, by))',
  '# Whether the PDF has real text there. Words that are part of a picture are not.',
  'def printed(o, w, h, bitmap, page):',
  '    convert = bitmap.get_posconv(page)',
  '    (ax, ay), (bx, by) = convert.to_page(int(o[0] * w), int(o[1] * h)), convert.to_page(int(o[2] * w), int(o[3] * h))',
  '    return bool(page.get_textpage().get_text_bounded(min(ax, bx), min(ay, by), max(ax, bx), max(ay, by)).strip())',
  'def overlap(a, b):',
  '    return max(0.0, min(a[2], b[2]) - max(a[0], b[0])), max(0.0, min(a[3], b[3]) - max(a[1], b[1]))',
  'def inside(box, outer, part):',
  '    x, y = overlap(box, outer)',
  '    return x * y >= part * (box[2] - box[0]) * (box[3] - box[1])',
  'def encode(crop, name):',
  '    buf = io.BytesIO()',
  '    if name.lower().endswith(".png"):',
  '        crop.save(buf, format="PNG", optimize=True)',
  '    else:',
  '        crop.save(buf, format="JPEG", quality=92, subsampling=0)',
  '    return base64.b64encode(buf.getvalue()).decode("ascii")',
  'by_page = {}',
  'for job in jobs:',
  '    by_page.setdefault(int(job["page_idx"]), []).append(job)',
  'out, pictures, scan = {}, {}, None',
  'for page_idx, page_jobs in by_page.items():',
  '    if page_idx < 0 or page_idx >= len(doc):',
  '        continue',
  '    page = doc[page_idx]',
  '    pw, ph = page.get_size()',
  '    long_side = max(pw, ph)',
  '    scale = min(base_scale, max_edge / long_side) if long_side > 0 else base_scale',
  '    gap = 1.5 * scale',
  '    bitmap = page.render(scale=scale)',
  '    img = bitmap.to_pil().convert("RGB")',
  '    w, h = img.size',
  '    whole = next((job for job in page_jobs if job.get("kind") == "page"), None)',
  '    try:',
  '        drawn = [(share, on_bitmap(box, bitmap, page)) for share, box in embedded(page)]',
  '        if drawn and scan is None:',
  '            scan = is_scan()',
  '        if scan:',
  '            drawn = []',
  '        if whole and drawn and page.get_textpage().get_text_range().strip():',
  '            whole = None',
  '    except Exception:',
  '        drawn = []',
  '    if whole and drawn:',
  '        share, box = max(drawn)',
  '        if share >= 0.4 and all(inside((o[0] * w, o[1] * h, o[2] * w, o[3] * h), box, 0.8) for o in whole["others"]):',
  '            out[whole["image_source"]] = encode(img.crop(box), str(whole["image_source"]))',
  '            pictures[page_idx] = whole["image_source"]',
  '            continue',
  '    for job in [job for job in page_jobs if job.get("kind") != "page"]:',
  '        is_image = job.get("kind") == "image"',
  '        pad_x = (40.0 if is_image else 8.0) * scale',
  '        pad_top = (14.0 if is_image else 6.0) * scale',
  '        pad_bottom = (14.0 if is_image else 12.0) * scale',
  '        x0, y0, x1, y1 = job["bbox"]',
  '        px0, py0, px1, py1 = x0 * w, y0 * h, x1 * w, y1 * h',
  '        nx0 = max(0.0, px0 - pad_x)',
  '        if job.get("min_x") is not None:',
  '            nx0 = max(nx0, min(px0, float(job["min_x"]) * w + gap))',
  '        nx1 = min(float(w), px1 + pad_x)',
  '        if job.get("max_x") is not None:',
  '            nx1 = min(nx1, max(px1, float(job["max_x"]) * w - gap))',
  '        ny0 = max(0.0, py0 - pad_top)',
  '        if job.get("min_y") is not None:',
  '            ny0 = max(ny0, min(py0, float(job["min_y"]) * h + gap))',
  '        ny1 = min(float(h), py1 + pad_bottom)',
  '        if job.get("max_y") is not None:',
  '            ny1 = min(ny1, max(py1, float(job["max_y"]) * h - gap))',
  '        # A figure that is one embedded picture is never cropped smaller than that picture, unless something else was read there.',
  '        stops = (job.get("others") or []) + [o for o in job.get("own") or [] if drawn and printed(o, w, h, bitmap, page)]',
  '        source = next((box for _, box in drawn if job.get("others") is not None and inside((px0, py0, px1, py1), box, 0.9)',
  '            and not any(min(overlap((o[0] * w, o[1] * h, o[2] * w, o[3] * h), box)) > gap for o in stops)), None)',
  '        if job.get("kind") == "chart":',
  '            if source is None:',
  '                continue',
  '            nx0, ny0, nx1, ny1 = px0, py0, px1, py1',
  '        if source:',
  '            nx0, ny0, nx1, ny1 = min(nx0, source[0]), min(ny0, source[1]), max(nx1, source[2]), max(ny1, source[3])',
  '        if nx1 <= nx0 or ny1 <= ny0:',
  '            continue',
  '        crop = img.crop((int(nx0), int(ny0), int(nx1 + 0.999), int(ny1 + 0.999)))',
  '        arr = np.asarray(crop)',
  '        if arr.size > 0:',
  '            mask = np.any(arr < 245, axis=2)',
  '            if np.any(mask):',
  '                ys = np.where(mask.any(axis=1))[0]',
  '                xs = np.where(mask.any(axis=0))[0]',
  '                crop = crop.crop((max(0, int(xs[0]) - trim_margin), max(0, int(ys[0]) - trim_margin), min(crop.width, int(xs[-1]) + 1 + trim_margin), min(crop.height, int(ys[-1]) + 1 + trim_margin)))',
  '        out[job["image_source"]] = encode(crop, str(job["image_source"]))',
  'doc.close()',
  'print(json.dumps({"images": out, "pictures": pictures}))',
].join('\n');

/** Reads MinerU's result archive: structured blocks plus the images they reference. */
export function readMineruArchive(zip: Uint8Array) {
  const { result, files } = unpackMineruArchive(zip);
  return mineruBlocks(result, files);
}

export type OcrMode = 'auto' | 'txt' | 'ocr';
interface TaskFile { status: string; result_url?: string | null; error?: { message?: string } | null; upload?: { url: string } | null }
/** How soon a part is wanted. It can become urgent while it waits: someone opened the chapter it belongs to. */
export interface ReadPriority { urgent: boolean }
interface Task { task_id: string; status: string; files: TaskFile[]; error?: { message?: string } | null }

/**
 * Talks to a MinerU API service: `MINERU_URL` if set, otherwise one this process
 * starts from `MINERU_COMMAND` and stops on close. Only loopback addresses are used.
 */
export class MineruService {
  private child?: ChildProcess;
  private ready?: Promise<string>;
  private reading = 0;
  private waiting: Array<{ priority: ReadPriority; start: () => void }> = [];
  /** `root` resolves MINERU_COMMAND; MinerU's own lock and task files live in `workDirectory`. */
  constructor(private readonly env: NodeJS.ProcessEnv, private readonly root: string, private readonly workDirectory = root) {}

  get enabled() { return this.env.PARSER === 'mineru'; }

  /**
   * Runs `read` when it is its turn: urgent parts first, then in the order they were asked for.
   * MinerU's models take one part at a time, so two at once keep them busy; any more would
   * wait inside MinerU, ahead of a chapter someone opens meanwhile.
   */
  async turn<T>(priority: ReadPriority, signal: AbortSignal | undefined, read: () => Promise<T>): Promise<T> {
    signal?.throwIfAborted();
    const limit = Math.max(1, Math.min(4, Number(this.env.MINERU_PARSE_CONCURRENCY) || 2));
    if (this.reading >= limit) await new Promise<void>((resolveTurn, reject) => {
      const abort = () => { this.waiting = this.waiting.filter(item => item !== waiter); reject(signal!.reason); };
      const waiter = { priority, start: () => { signal?.removeEventListener('abort', abort); resolveTurn(); } };
      this.waiting.push(waiter);
      signal?.addEventListener('abort', abort, { once: true });
    }); else this.reading++;
    try { return await read(); }
    finally {
      const next = this.waiting.find(item => item.priority.urgent) ?? this.waiting[0];
      if (next) { this.waiting = this.waiting.filter(item => item !== next); next.start(); } else this.reading--;
    }
  }

  /** Starts loading models early so the first import does not wait for them. */
  warm() { if (this.enabled) this.origin().catch(() => { this.ready = undefined; }); }

  private origin(): Promise<string> {
    if (this.ready) return this.ready;
    const configured = this.env.MINERU_URL?.trim();
    if (configured) {
      const url = new URL(configured);
      if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('MINERU_URL must be a loopback http:// address');
      return (this.ready = Promise.resolve(url.origin));
    }
    const port = Number(this.env.MINERU_PORT || 8793);
    const origin = `http://127.0.0.1:${port}`;
    this.ready = (async () => {
      if (await this.healthy(origin)) return origin;
      const command = resolve(this.root, this.env.MINERU_COMMAND || '.venv-mineru/bin/mineru-kit');
      await mkdir(this.workDirectory, { recursive: true });
      // MinerU's log goes to a file, not a pipe to this process: the server outlives a restart of
      // this process and is reused, and once a pipe's reader is gone every log line MinerU writes
      // fails with "Broken pipe", and so does every PDF it is reading.
      const logPath = join(this.workDirectory, 'mineru.log');
      let log: number | undefined;
      try { log = openSync(logPath, 'w'); } catch { /* no log, then */ }
      let child: ChildProcess;
      try {
        const tier = this.env.MINERU_TIER || 'basic';
        const concurrency = Math.max(1, Math.min(4, Number(this.env.MINERU_CONCURRENCY) || 2));
        child = spawn(command, ['api-server', '--host', '127.0.0.1', '--port', String(port), '--tier', tier, '--concurrency', String(concurrency), '--preload-models',
          '--retention-seconds', '600', '--upload-dir', join(this.workDirectory, 'uploads')], { cwd: this.workDirectory, stdio: ['ignore', 'ignore', log ?? 'ignore'], shell: false,
          // ONNX Runtime inside MinerU reports usage to Microsoft while models load, and loading
          // waits for it: behind a proxy that holds the connection open, MinerU never came up.
          env: { ...process.env, ORT_DISABLE_TELEMETRY: process.env.ORT_DISABLE_TELEMETRY ?? '1' } });
      } finally { if (log !== undefined) closeSync(log); }
      this.child = child;
      // A crash after start-up (out of memory, killed) must not leave a dead address
      // cached: the next import starts a fresh server.
      child.once('exit', () => { if (this.child === child) { this.child = undefined; this.ready = undefined; } });
      const exited = new Promise<never>((_resolve, reject) => {
        child.once('error', () => reject(new Error('Cannot start MinerU. Install it (see workers/mineru/README.md) or set MINERU_COMMAND.')));
        child.once('exit', async code => {
          const last = log === undefined ? '' : (await readFile(logPath, 'utf8').catch(() => '')).slice(-2000).split(/[\r\n]/).filter(line => line.trim()).at(-1) ?? '';
          reject(new Error(`MinerU stopped (exit ${code}). ${last}`.trim()));
        });
      });
      exited.catch(() => {});
      const deadline = Date.now() + 180_000;
      while (Date.now() < deadline) {
        if (await Promise.race([this.healthy(origin), exited])) return origin;
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      throw new Error('MinerU did not start within 3 minutes');
    })();
    this.ready.catch(() => { this.ready = undefined; this.child?.kill(); this.child = undefined; });
    return this.ready;
  }

  private pythonExecutable(): string {
    return this.env.MINERU_PYTHON?.trim() ? resolve(this.root, this.env.MINERU_PYTHON.trim())
      : join(dirname(resolve(this.root, this.env.MINERU_COMMAND || '.venv-mineru/bin/mineru-kit')), 'python');
  }

  /**
   * Whether MinerU would read this PDF from its text layer (`txt`) or by recognising page
   * images (`ocr`) if given the whole file, from MinerU's own classifier; `auto` when
   * MinerU's Python cannot be run here. Given a few pages at a time, MinerU judges each part
   * from its own pages alone, and a part dense with math symbols can fail a check the whole
   * file passes: it was then read by OCR, more than ten times slower.
   */
  async classify(input: Buffer, signal?: AbortSignal): Promise<OcrMode> {
    const python = this.pythonExecutable();
    const script = 'import sys, pypdfium2\nfrom docvortex.document.pdf.classify import classify\ndata = sys.stdin.buffer.read()\nprint(classify(pypdfium2.PdfDocument(data), data))';
    await mkdir(this.workDirectory, { recursive: true }).catch(() => {});
    return new Promise<OcrMode>(resolveMode => {
      let stdout = '';
      const child = spawn(python, ['-I', '-c', script], { cwd: this.workDirectory, stdio: ['pipe', 'pipe', 'ignore'], shell: false, signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]) });
      child.stdout.on('data', chunk => { stdout = (stdout + String(chunk)).slice(-200); });
      child.on('error', () => resolveMode('auto'));
      child.on('close', code => { const mode = stdout.trim().split('\n').at(-1); resolveMode(code === 0 && (mode === 'txt' || mode === 'ocr') ? mode : 'auto'); });
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  }

  /** Cuts images out of the PDF; undefined if pypdfium2 is unavailable. `pictures` names the image of each page that is one picture. */
  private async crop(input: Buffer, jobs: TableCropJob[], signal?: AbortSignal): Promise<{ images: Record<string, Uint8Array>; pictures: Map<number, string> } | undefined> {
    const python = this.pythonExecutable();
    await mkdir(this.workDirectory, { recursive: true }).catch(() => {});
    return new Promise(resolveCrops => {
      const chunks: Buffer[] = [];
      let total = 0;
      const child = spawn(python, ['-I', '-c', PAD_TABLE_SCRIPT], {
        cwd: this.workDirectory, stdio: ['pipe', 'pipe', 'ignore'], shell: false,
        signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
      });
      child.stdout.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total <= 64 * 1024 * 1024) chunks.push(chunk);
      });
      child.on('error', () => resolveCrops(undefined));
      child.on('close', code => {
        if (code !== 0 || !chunks.length || total > 64 * 1024 * 1024) { resolveCrops(undefined); return; }
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { images: Record<string, string>; pictures: Record<string, string> };
          resolveCrops({
            images: Object.fromEntries(Object.entries(parsed.images).filter(([, b64]) => b64.length > 0).map(([name, b64]) => [name, new Uint8Array(Buffer.from(b64, 'base64'))])),
            pictures: new Map(Object.entries(parsed.pictures).map(([page, name]) => [Number(page), name])),
          });
        } catch { resolveCrops(undefined); }
      });
      child.stdin.on('error', () => {});
      // The jobs go ahead of the PDF: as an argument, the boxes of a crowded page can be too long.
      child.stdin.write(`${JSON.stringify(jobs)}\n`);
      child.stdin.end(input);
    });
  }

  /**
   * Re-crops table and figure images from the source PDF with safe padding so MinerU's
   * tight layout bounding boxes do not clip LaTeX table rules or wide figure labels, and
   * shows a page that is one picture, such as a cover, whole.
   * Fails open to MinerU's original crops if pypdfium2 is unavailable.
   */
  async padTableImages(input: Buffer, output: MineruOutput, signal?: AbortSignal): Promise<MineruOutput> {
    const jobs = [...tableCropJobs(output.result, output.files), ...figureCropJobs(output.result, output.files), ...picturePageJobs(output.result, output.files)];
    const cropped = jobs.length ? await this.crop(input, jobs, signal) : undefined;
    return cropped ? { result: joinPicturePages(output.result, cropped.pictures), files: { ...output.files, ...cropped.images } } : output;
  }

  /** What the PDF itself shows about the lists and headings of some pages (0-based); undefined if pypdfium2 is unavailable. */
  async structure(input: Buffer, pages: number[], signal?: AbortSignal): Promise<PdfStructure | undefined> {
    const python = this.pythonExecutable();
    await mkdir(this.workDirectory, { recursive: true }).catch(() => {});
    return new Promise(resolveStructure => {
      const chunks: Buffer[] = [];
      const child = spawn(python, ['-I', '-c', STRUCTURE_SCRIPT], {
        cwd: this.workDirectory, stdio: ['pipe', 'pipe', 'ignore'], shell: false,
        signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]),
      });
      child.stdout.on('data', (chunk: Buffer) => { chunks.push(chunk); });
      child.on('error', () => resolveStructure(undefined));
      child.on('close', code => {
        try { resolveStructure(code === 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as PdfStructure : undefined); } catch { resolveStructure(undefined); }
      });
      child.stdin.on('error', () => {});
      child.stdin.write(`${JSON.stringify([pages, input.length])}\n`);
      child.stdin.end(input);
    });
  }

  /** Adds to MinerU's output what it leaves out or cuts off but the PDF still has: bullets, headings and the edges of images. */
  async complete(input: Buffer, output: MineruOutput, signal?: AbortSignal): Promise<MineruOutput> {
    const [padded, structure] = await Promise.all([
      this.padTableImages(input, output, signal),
      this.structure(input, output.result.pages.map(page => page.page_idx), signal),
    ]);
    return structure ? { ...padded, result: applyStructure(padded.result, structure) } : padded;
  }

  /** The picture a page (1-based) consists of, or undefined if it is not one picture. */
  async pagePicture(input: Buffer, page: number, signal?: AbortSignal): Promise<Uint8Array | undefined> {
    const name = 'page.jpg';
    const cropped = await this.crop(input, [{ kind: 'page', image_source: name, page_idx: page - 1, bbox: [0, 0, 1, 1], min_y: null, max_y: null, others: [] }], signal);
    return cropped?.pictures.has(page - 1) ? cropped.images[name] : undefined;
  }

  private async healthy(origin: string) {
    try { return (await fetch(`${origin}/v1/health`, { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; }
  }

  private async call(origin: string, path: string, init: RequestInit, signal: AbortSignal) {
    const response = await fetch(`${origin}${path}`, { ...init, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]) });
    if (!response.ok) throw new Error(`MinerU returned HTTP ${response.status}`);
    return response;
  }

  async parse(name: string, input: Buffer, signal: AbortSignal = AbortSignal.timeout(1_200_000)) {
    const raw = await this.read(name, input, '', signal);
    const { result, files } = await this.complete(input, raw, signal);
    return mineruBlocks(result, files);
  }

  /**
   * Reads some pages (`pageRange` such as `3-6`, 1-based; empty for all) and returns MinerU's raw output.
   * `ocrMode` says whether to read the text layer or recognise page images; `auto` lets MinerU decide
   * from the pages it is given.
   */
  async read(name: string, input: Buffer, pageRange = '', signal: AbortSignal = AbortSignal.timeout(1_200_000), ocrMode: OcrMode = 'auto', sha256sum?: string): Promise<MineruOutput> {
    const timeoutMs = Math.max(100, Number(this.env.MINERU_TASK_TIMEOUT_MS) || 1_200_000);
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    const json = { 'Content-Type': 'application/json' };
    const digest = sha256sum ?? createHash('sha256').update(input).digest('hex');
    const post = (origin: string, mode: OcrMode) => this.call(origin, '/v1/tasks', { method: 'POST', headers: json,
      body: JSON.stringify({ files: [{ file_name: name.replace(/[/\\:\p{Cc}]/gu, '_') || 'document.pdf', bytes: input.length, sha256sum: digest }], output_formats: ['default'], tier: this.env.MINERU_TIER || 'basic', ...(mode === 'auto' ? {} : { ocr_mode: mode }), ...(pageRange ? { page_range: pageRange } : {}) }) }, AbortSignal.timeout(30_000));
    // Not ended by `signal`: MinerU may have the task already, and without its id it could not be cancelled.
    deadline.throwIfAborted();
    const create = async (origin: string) => {
      try { return await post(origin, ocrMode); }
      catch (error) {
        // A MinerU without the ocr_mode option rejects it; it then decides as it always has.
        if (ocrMode === 'auto' || !(error instanceof Error) || !error.message.endsWith('HTTP 422')) throw error;
        return post(origin, 'auto');
      }
    };
    let origin = await this.origin();
    let response: Response;
    try { response = await create(origin); }
    catch (error) {
      // A server found already running may have stopped since; start or find it again once.
      if (!(error instanceof TypeError) || this.env.MINERU_URL?.trim() || deadline.aborted) throw error;
      if (this.child) { this.child.kill(); this.child = undefined; }
      this.ready = undefined;
      origin = await this.origin();
      response = await create(origin);
    }
    const created = await response.json() as Task;
    const firstFile = created.files[0];
    let task = created;
    try {
      deadline.throwIfAborted();
      // When sha256sum matches an already-uploaded PDF on MinerU, the file starts pending with no upload needed.
      if (firstFile?.status === 'waiting-file') {
        const upload = firstFile.upload?.url;
        // The upload link must stay on the same local service.
        if (!upload || new URL(upload).origin !== origin) throw new Error('MinerU returned an unexpected upload address');
        await this.call(origin, new URL(upload).pathname, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(input) }, deadline);
      }
      // A loopback status check is cheap; checking often matters when a PDF is read in several parts.
      while (!['completed', 'failed', 'canceled'].includes(task.status)) {
        await delay(100, undefined, { signal: deadline });
        deadline.throwIfAborted();
        task = await (await this.call(origin, `/v1/tasks/${encodeURIComponent(created.task_id)}`, {}, deadline)).json() as Task;
      }
    } catch (error) {
      await fetch(`${origin}/v1/tasks/${encodeURIComponent(created.task_id)}/cancel`, { method: 'POST', signal: AbortSignal.timeout(5000) }).catch(() => {});
      throw error;
    }
    const file = task.files[0];
    if (task.status !== 'completed' || !file?.result_url) throw new Error(`MinerU could not read this PDF${file?.error?.message || task.error?.message ? `: ${(file?.error?.message || task.error?.message)!.slice(0, 300)}` : ''}`);
    if (new URL(file.result_url).origin !== origin) throw new Error('MinerU returned an unexpected result address');
    const archive = new Uint8Array(await (await this.call(origin, new URL(file.result_url).pathname, {}, deadline)).arrayBuffer());
    return unpackMineruArchive(archive);
  }

  close() { const child = this.child; this.child = undefined; this.ready = undefined; child?.kill(); }
}
