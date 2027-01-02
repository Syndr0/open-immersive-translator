import type { DocumentBlock } from '@oit/core';
import { ListDepth, bulletItem, listItem } from './list-marker.ts';

/** The subset of a PDF.js text item this layout pass reads; `mono` when its font is monospaced. */
export interface PdfTextItem { str: string; transform: number[]; width: number; height: number; hasEOL?: boolean; mono?: boolean }
export interface PdfPage { width: number; height: number; items: PdfTextItem[] }

/**
 * A line of text; `mark` when it opens with a short run set smaller and raised, as footnote marks are ("¹The…"),
 * `cells` when it looks like part of a table row (a gap wider than a space, or another line on its baseline),
 * and `mono` when most of it is in a monospaced font. `size` is its largest type, `startSize` the type it starts in.
 */
interface Fragment { page: number; x0: number; x1: number; y: number; size: number; startSize: number; text: string; column: 'full' | 'left' | 'right'; mark?: boolean; base?: number; cells?: boolean; mono?: boolean }
type Block = Omit<DocumentBlock, 'id'>;

const SENTENCE_END = /[.!?:;。！？：；)\]]["'”’]?$/;
// A sentence that has ended for certain: a full stop or a question or exclamation mark, perhaps in quotes or brackets.
const FULL_STOP = /[.!?。！？]["'”’)\]]?$/;
// Text that has ended a sentence or a clause, or that introduces what follows.
const ENDED = /[.!?:;。！？：；]["'”’)\]]*$/;
// A line that opens like an entry of a list, the references or the notes, in any language: a bullet or other symbol,
// a bracket, "(a)", "1.", "1)", "1The", "a)", "A.", "一、".
const MARKER = /^(?:[^\p{L}\p{N}"'“‘«]|\(\s*[\p{L}\p{N}]{1,4}\s*\)|\p{N}{1,3}(?:[.)\]:、．]|\p{L}|$)|\p{L}{1,2}[.)](?:\s|$)|[一二三四五六七八九十百]+[、．.])/u;
// A line that reads like code or a command rather than prose: braces, comparisons, assignments, arrows, calls, flags,
// names_with_underscores, links and dot leaders.
const CODE = /[{}<>=|\\^~`$#@]|->|←|→|::|\w\(|\b\w+_\w|(?:^|\s)--?[A-Za-z]|:\/\/|(?:\.\s*){3,}/u;
const CAPTION = /^(?:Figure|Fig\.|Table|Algorithm)\s*[A-Z]?\d+(?:\.\d+)?\s*[:.|]/i;
const NUMBERED_HEADING = /^(?:\d+(?:\.\d+)*\.?|[A-Z](?:\.\d+)+|[IVX]+\.)\s+\p{Lu}/u;
const CHAPTER_HEADING = /^(?:(?:Part|Book|Unit|Module|Chapter|Ch\.?|Appendix|Lecture)\s+(?:[IVXLCDM]+|\d+|[A-Z])(?:\b|[:.\-–—\s])|第\s*[零一二三四五六七八九十百千万0-9]+\s*[部卷篇章回节])/i;
const NAMED_HEADING = /^(?:Abstract|Introduction|Preface|Foreword|Prologue|Epilogue|Afterword|Related Work|Background|Method(?:s|ology)?|Experiments?|Results|Discussion|Conclusions?|Summary|Exercises|Problems|Limitations|Acknowledge?ments?|References|Bibliography|Glossary|Index|Appendix(?:\s+[A-Z])?)\s*$/i;
const REFERENCE_START = /^\[\d{1,3}\]\s/;
// A footnote's mark: a symbol, or its number right before a capital or a link, as in "1The…" or "2 https://…".
const FOOTNOTE_MARK = /^(?:[*∗†‡⋆]|(\d{1,3})\s?(?=\p{Lu}|https?:|www\.))/u;
const percentile = (values: number[], share: number) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.floor(sorted.length * share)] ?? 0; };
const median = (values: number[]) => percentile(values, 0.5);

/** Lines of upright text, split at wide gaps so two columns never merge. */
function fragments(pages: PdfPage[]): Fragment[] {
  const output: Fragment[] = [];
  pages.forEach((page, index) => {
    const items = page.items.filter(item => item.str.trim() && Math.abs(item.transform[1]!) < 0.01 * Math.abs(item.transform[0]!) && Math.abs(item.transform[2]!) < 0.01 * Math.abs(item.transform[3]!))
      .map(item => ({ x: item.transform[4]!, y: item.transform[5]!, size: Math.abs(item.transform[3]!) || item.height, width: item.width, text: item.str, mono: !!item.mono }));
    const rows: typeof items[] = [];
    for (const item of [...items].sort((a, b) => b.y - a.y || a.x - b.x)) {
      // Superscripts sit a little higher than their line; tolerate half a line.
      const row = rows.find(candidate => Math.abs(candidate[0]!.y - item.y) < Math.max(candidate[0]!.size, item.size) * 0.5);
      if (row) row.push(item); else rows.push([item]);
    }
    for (const row of rows) {
      row.sort((a, b) => a.x - b.x);
      let current: Fragment | undefined, lead: typeof row[number] | undefined, monoLength = 0, length = 0;
      for (const item of row) {
        const size = Math.max(...row.map(entry => entry.size));
        if (current && item.x - current.x1 < size * 2.5) {
          const gap = item.x - current.x1;
          // A short first run, smaller than the text after it and raised above it, is a footnote mark, such as "¹"
          // or "∗†"; `base` keeps the text's own baseline.
          if (lead && Math.abs(item.size - lead.size) < 0.1 && Math.abs(item.y - lead.y) < 0.5) lead = { ...lead, text: lead.text + item.text };
          else {
            if (lead && lead.text.trim().length <= 3 && lead.size <= item.size * 0.9 && lead.y - item.y >= item.size * 0.15) { current.mark = true; current.base = item.y; }
            lead = undefined;
          }
          // Table cells stand further apart than words; a space is about a quarter of the type size.
          if (gap >= size * 0.6) current.cells = true;
          current.text += gap > size * 0.15 && !/\s$/.test(current.text) && !/^\s/.test(item.text) ? ` ${item.text}` : item.text;
          current.x1 = Math.max(current.x1, item.x + item.width);
          current.size = Math.max(current.size, item.size);
        } else {
          current = { page: index + 1, x0: item.x, x1: item.x + item.width, y: item.y, size: item.size, startSize: item.size, text: item.text, column: 'full' };
          lead = item; monoLength = 0; length = 0;
          output.push(current);
        }
        length += item.text.length;
        if (item.mono) monoLength += item.text.length;
        current.mono = monoLength * 2 > length;
      }
    }
  });
  for (const fragment of output) {
    const width = pages[fragment.page - 1]!.width;
    fragment.text = fragment.text.replace(/\s+/g, ' ').trim();
    fragment.column = fragment.x1 <= width * 0.53 ? 'left' : fragment.x0 >= width * 0.47 ? 'right' : 'full';
  }
  return output;
}

/** Full-width lines in page order; within a two-column band, the left column first. */
function readingOrder(page: Fragment[]): Fragment[] {
  const sorted = [...page].sort((a, b) => b.y - a.y || a.x0 - b.x0);
  const twoColumn = sorted.filter(item => item.column === 'right').length >= 2 && sorted.filter(item => item.column === 'left').length >= 2;
  if (!twoColumn) return sorted.sort((a, b) => b.y - a.y || a.x0 - b.x0);
  const ordered: Fragment[] = [];
  let band: Fragment[] = [];
  const flush = () => { ordered.push(...band.filter(item => item.column !== 'right'), ...band.filter(item => item.column === 'right')); band = []; };
  for (const item of sorted) {
    if (item.column === 'full') { flush(); ordered.push(item); } else band.push(item);
  }
  flush();
  return ordered;
}

/** Text repeated at the same height on several pages is a running header or footer. */
function repeatedMargins(lines: Fragment[], pageCount: number): Set<string> {
  const counts = new Map<string, Set<number>>();
  for (const line of lines) {
    const key = `${Math.round(line.y / 4)}:${line.text.replace(/\d+/g, '#')}`;
    (counts.get(key) ?? counts.set(key, new Set()).get(key)!).add(line.page);
  }
  return new Set([...counts].filter(([, pages]) => pageCount >= 3 && pages.size >= Math.max(3, pageCount * 0.4)).map(([key]) => key));
}

/**
 * Whether `text` opens a new footnote where marks are not set raised: footnotes follow one another
 * at normal spacing, so only the mark's text tells them apart. A number has to follow `last`, the
 * last footnote's, so a line of the same footnote that begins "8 GPUs…" or "973 Program…" carries on.
 */
function nextFootnote(text: string, last: number): boolean {
  const mark = FOOTNOTE_MARK.exec(text);
  return !!mark && (!mark[1] || Number(mark[1]) === last + 1);
}

/**
 * Where the text starts and ends in each column of a page, from at least five lines of body text: their median start
 * and 80th-percentile end. A page whose body lines mostly span its middle is set in one column.
 */
function columnEdges(lines: Fragment[], body: number): Partial<Record<Fragment['column'], { left: number; right: number }>> {
  const bodyLines = lines.filter(line => Math.abs(line.size - body) < 0.6);
  const edge = (group: Fragment[]) => group.length < 5 ? undefined : { left: median(group.map(line => line.x0)), right: percentile(group.map(line => line.x1), 0.8) };
  const fullWidth = bodyLines.filter(line => line.column === 'full');
  const full = edge(fullWidth);
  if (fullWidth.length * 2 > bodyLines.length) return { full, left: full, right: full };
  return { full, left: edge(bodyLines.filter(line => line.column === 'left')), right: edge(bodyLines.filter(line => line.column === 'right')) };
}

function join(previous: string, next: string): string {
  if (!previous) return next;
  if (/\p{L}-$/u.test(previous) && /^\p{Ll}/u.test(next)) return previous.slice(0, -1) + next;
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(previous) && /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(next)) return previous + next;
  return `${previous} ${next}`;
}

/**
 * Turns positioned PDF text into reading blocks: headings by size or numbering,
 * paragraphs across lines, columns and page breaks, captions, lists, footnotes
 * and one block per reference. It cannot see figures, formulas or table grids.
 */
export function layoutBlocks(pages: PdfPage[]): Block[] {
  const all = fragments(pages);
  const margins = repeatedMargins(all, pages.length);
  const body = median(all.flatMap(line => Array(Math.min(line.text.length, 200)).fill(Math.round(line.size * 2) / 2)));
  // Typical distance between consecutive body lines; a larger gap separates paragraphs.
  const pitches: number[] = [];
  for (let index = 1; index < all.length; index++) {
    const [above, below] = [all[index - 1]!, all[index]!];
    const gap = above.y - below.y;
    if (above.page === below.page && above.column === below.column && Math.abs(below.size - body) < 0.6 && gap > 0 && gap < body * 3) pitches.push(gap);
  }
  const pitch = median(pitches) || body * 1.2;
  const small = (size: number) => size <= body * 0.92;
  // A small line that opens with a raised mark, a footnote's first line, sits on its text's baseline, so the gap to the
  // footnote's next line is measured right. Lines of body type keep their place, so the body's pitch is as on main.
  for (const line of all) if (line.base !== undefined && small(line.size)) line.y = line.base;
  const blocks: Block[] = [];
  let open: (Block & { last: Fragment }) | undefined;
  let inReferences = false;
  // Whether the open footnote's mark was set raised, so the next footnote's will be too; the last footnote number.
  let raisedMarks = false, footnoteNumber = 0;
  // How deep the current list goes, from where its items start.
  const depth = new ListDepth(body * 0.8);
  // How many lines the open block has, where its widest one ends and where its first one starts.
  let openLines = 0, openRight = 0, openLeft = 0;
  // The last body block, so a paragraph broken by a page footer or footnote can resume.
  let lastProse: (Block & { last: Fragment }) | undefined, lastProseIndex = -1;
  const close = () => {
    if (!open) return;
    const { last: _, ...block } = open;
    blocks.push({ ...block, text: block.text.trim() });
    if (['paragraph', 'list', 'reference'].includes(open.type)) { lastProse = { ...open, last: open.last }; lastProseIndex = blocks.length - 1; }
    open = undefined;
  };

  for (let page = 1; page <= pages.length; page++) {
    const height = pages[page - 1]!.height;
    const lines = readingOrder(all.filter(line => line.page === page)).filter(line => {
      const margin = line.y > height * 0.92 || line.y < height * 0.08;
      if (margin && /^(?:\d{1,4}|[ivxl]{1,6}|Page \d+( of \d+)?)$/i.test(line.text)) return false;
      return !(margin && margins.has(`${Math.round(line.y / 4)}:${line.text.replace(/\d+/g, '#')}`));
    });
    // Small lines that share a baseline with another are table cells, unless the two sit on either side of the page's
    // middle and one of them is long: then they are lines of two text columns.
    const middle = pages[page - 1]!.width / 2;
    const columns = (a: Fragment, b: Fragment) => ((a.x1 <= middle && b.x0 >= middle) || (b.x1 <= middle && a.x0 >= middle))
      && Math.max(a.x1 - a.x0, b.x1 - b.x0) >= middle * 0.4;
    for (const line of lines.filter(line => small(line.size) && !line.cells)) {
      line.cells = lines.some(other => other !== line && Math.abs(other.y - line.y) < line.size * 0.3
        && (other.x0 >= line.x1 || other.x1 <= line.x0) && !columns(line, other));
    }
    const edges = columnEdges(lines, body);
    // The width of a line's first word and the space before it, from a narrow or a wide guess at its letters. Chinese and
    // Japanese break between any two characters, so there the first character is the word.
    const word = (line: Fragment, letter: number) => /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(line.text)
      ? line.size : (line.text.split(' ')[0]!.length + 1) * line.size * letter;
    /**
     * Whether a small line clearly carries on the prose of the block above, so it may join it. Main gave every small
     * line a block of its own, and so does this unless all of these hold: the line above is full within its measure
     * (the column's, or once it has two lines a caption's own), the sentence goes on, both lines are the same size at
     * normal spacing and start together, and neither looks like code, a table row or an entry of a list or the
     * references.
     */
    const carriesProse = (block: Block & { last: Fragment }, line: Fragment) => {
      const above = block.last;
      if (block.type === 'footnote' || block.type === 'heading' || above.page !== line.page) return false;
      if (small(above.size) ? Math.abs(line.size - above.size) > body * 0.05 : block.type !== 'paragraph') return false;
      const gap = above.y - line.y;
      if (gap < line.size * 0.5 || gap > (small(above.size) ? line.size * 1.35 : pitch * 1.15)) return false;
      const tolerance = Math.max(2, line.size * 0.25), indent = above.x0 - line.x0;
      if (Math.abs(indent) > tolerance && !(openLines === 1 && block.type !== 'caption' && indent > 0 && indent <= line.size * 3)) return false;
      if (ENDED.test(block.text)) return false;
      if ([above, line].some(entry => entry.mark || entry.mono || entry.cells || MARKER.test(entry.text) || CODE.test(entry.text))) return false;
      const edge = edges[above.column], inset = edge ? line.x0 - edge.left : 0;
      const right = block.type === 'caption' && openLines > 1 ? openRight
        : edge && inset < (edge.right - edge.left) * 0.25 ? edge.right - Math.max(0, inset) : undefined;
      return right !== undefined && above.x1 + word(line, 0.45) > right;
    };
    // Short steps numbered one right after the other are a list; headings have text between them.
    const step = (line: Fragment | undefined) => line && /^\d{1,2}[.)]\s/.test(line.text) ? parseInt(line.text, 10) : undefined;
    const numberedStep = (index: number) => {
      const line = lines[index]!, number = step(line);
      return number !== undefined && [-1, 1].some(side => {
        const other = lines[index + side];
        return step(other) === number + side && other!.column === line.column && Math.abs(other!.x0 - line.x0) < line.size && Math.abs(other!.y - line.y) < pitch * 1.6;
      });
    };
    for (const [index, line] of lines.entries()) {
      const text = line.text;
      const larger = line.size >= body * 1.12;
      const smaller = small(line.size);
      const heading = text.length <= 120 && !SENTENCE_END.test(text.replace(/\s*\.$/, ''))
        && (NAMED_HEADING.test(text) || CHAPTER_HEADING.test(text) || (larger && text.length > 1) || (NUMBERED_HEADING.test(text) && !numberedStep(index) && text.length <= 80 && !/[,;]$/.test(text) && line.size >= body * 0.98));
      if (heading && !(open?.type === 'heading' && open.last.page === page && Math.abs(open.last.size - line.size) < 0.5 && open.last.y - line.y < line.size * 1.8)) {
        close();
        const numbering = /^(\d+(?:\.\d+)*)\.?\s/.exec(text)?.[1];
        const level = (larger && line.size >= body * 1.5) || CHAPTER_HEADING.test(text) ? 1 : numbering ? Math.min(4, numbering.split('.').length + 1) : 2;
        open = { type: 'heading', text, level, page, last: line };
        inReferences = /^(?:\d+\.?\s*)?(?:References|Bibliography)$/i.test(text);
        continue;
      }
      if (open?.type === 'heading' && heading) { open.text = join(open.text, text); open.last = line; continue; }

      const gap = open ? (open.last.page === page ? open.last.y - line.y : Infinity) : Infinity;
      // Moving up the page means a new column: an unfinished sentence carries over, anything else starts afresh.
      const columnJump = !!open && open.last.page === page && gap < -body;
      const continuesColumn = columnJump && open!.type !== 'heading' && !SENTENCE_END.test(open!.text) && /^[\p{Ll}(,]/u.test(text);
      const sameColumn = open && open.last.page === page && open.last.column === line.column;
      // Text that starts left of an item's own bullet is no part of the item.
      const outdented = open?.type === 'list' && open.last.page === page && !columnJump && line.x0 < openLeft - body * 0.4;
      const indented = sameColumn && line.x0 - open!.last.x0 > body * 0.8;
      // Sub-items such as "(d) …" inside a caption stay part of it.
      const startsList = !inReferences && open?.type !== 'caption' ? listItem(text) : bulletItem(text);
      const startsReference = inReferences && REFERENCE_START.test(text);
      // Footnotes run on as on main. A line opening with a mark starts the next one only once the footnote above has
      // ended, with a full stop or a last line that stops short (by more than the next word, or four letter widths if
      // that word is a long link); so a line of it that opens with a raised run, such as the mass number in ¹³C, carries
      // on. Where the open footnote's mark was not raised, the mark's text has to tell.
      const edge = open && edges[open.last.column];
      const footnoteEnded = open?.type === 'footnote' && (FULL_STOP.test(open.text) || (!!edge && open.last.x1 + Math.min(word(line, 0.6), line.size * 4) <= edge.right));
      const startsFootnote = smaller && footnoteEnded && (!!line.mark || (!raisedMarks && nextFootnote(text, footnoteNumber)));
      // A block the line can carry on from an earlier page: unfinished, its last line starting in the type this line
      // starts in (a heading of the other column, joined onto the line, does not count).
      const resumable = [open && ['paragraph', 'list', 'reference'].includes(open.type) ? open : undefined, lastProse]
        .find(candidate => candidate && candidate.last.page !== page && !SENTENCE_END.test(candidate.text) && Math.abs(candidate.last.startSize - line.startSize) <= body * 0.05);
      const continuesPage = !!resumable && (!open || open.last.page !== page) && /^[\p{Ll}(,]/u.test(text);
      if (continuesPage && resumable !== open) {
        // Reopen the interrupted block; the footer or footnote between stays before it.
        const index = lastProseIndex;
        close();
        blocks.splice(index, 1);
        open = resumable; lastProse = undefined;
        openLines = 2; openRight = resumable!.last.x1;
      }
      // A small line outside a footnote starts a block, as on main, unless it clearly carries on the prose above.
      const smallBreak = !!open && smaller && open.type !== 'footnote' && !carriesProse(open, line);
      // Back in body type after a footnote, as on main, or after a caption, the text starts afresh.
      const leavesSmall = !!open && !smaller && small(open.last.size) && (open.type === 'footnote' || open.type === 'caption');
      const newBlock = !open || open.type === 'heading' || CAPTION.test(text) || startsList || startsReference || startsFootnote
        || (columnJump && !continuesColumn)
        || (!continuesPage && (open.last.page !== page || gap > Math.max(pitch * 1.3, open.last.size * 1.15) || (indented && !inReferences && SENTENCE_END.test(open.text))))
        || smallBreak || leavesSmall || outdented;
      if (newBlock && !continuesPage) {
        const before = open;
        close();
        // Small text at the page bottom is a footnote, and so is small text below mid-page that opens with a raised
        // mark right after body text or a footnote, as in a tall footnote area. Among the references, only one with a
        // mark is.
        const marked = !!line.mark || FOOTNOTE_MARK.test(text);
        const tall = !!line.mark && line.y < height * 0.5 && (!before || before.type === 'footnote' || !small(before.last.size));
        const footnote = smaller && (line.y < height * 0.25 || tall) && (!inReferences || marked);
        const type: Block['type'] = CAPTION.test(text) ? 'caption' : footnote ? 'footnote' : startsReference || inReferences ? 'reference' : startsList ? 'list' : 'paragraph';
        if (type !== 'list' && type !== 'footnote') depth.reset();
        const level = type === 'list' ? depth.next(line.x0, edges[line.column]?.right ?? line.x1) : 1;
        open = { type, text: startsList && type === 'list' ? startsList.text : text, page, last: line, ...(type === 'list' ? { marker: startsList!.marker, ...(level > 1 ? { level } : {}) } : {}) };
        if (type === 'footnote') {
          raisedMarks = !!line.mark;
          const number = line.mark ? /^\d{1,3}/.exec(text)?.[0] : FOOTNOTE_MARK.exec(text)?.[1];
          if (number) footnoteNumber = Number(number);
        }
        openLines = 1; openRight = line.x1; openLeft = line.x0;
      } else {
        open!.text = join(open!.text, text); open!.last = line;
        openLines++; openRight = Math.max(openRight, line.x1);
      }
    }
  }
  close();
  // Page-local parts of a block too long to translate in one request.
  return blocks.flatMap(block => block.text.length <= 6000 ? [block] : block.text.match(/[^]{1,6000}(?:[.!?。！？]\s|$)/g)!.map(text => ({ ...block, text: text.trim() })));
}
