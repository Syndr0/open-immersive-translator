/** Browser-safe document helpers shared by the API, reader and agent service. */
import type { DocumentBlock, Segment } from './types.ts';

export type { BlockType, DocumentBlock } from './types.ts';

/** Figures, display formulas and code are shown as-is and never sent to a provider. */
export const isTranslatable = (block: Pick<DocumentBlock, 'type'>) => block.type !== 'code' && block.type !== 'formula' && block.type !== 'figure';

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

/** CamelCase, digits, acronyms and capitalised hyphen names: model, method and dataset names. */
const nameLike = (word: string) => /\p{Ll}\p{Lu}|\d|^\p{Lu}+-/u.test(word) || /^\p{Lu}{2,}$/u.test(word);
/**
 * A cell is translated only for its ordinary words. Numbers, symbols and names
 * read the same in every language, and a lone name gives a provider no context.
 */
const needsTranslation = (cell: string) => (cell.replace(/\$[^$]*\$/g, '').match(/[\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*/gu) ?? [])
  .some(word => /\p{L}{2,}/u.test(word) && !nameLike(word));
const cellId = (blockId: string, row: number, column: number) => `${blockId}~${row}~${column}`;

/** One provider segment per table cell, so pipes and alignment never reach the model. */
export function translationSegments(block: DocumentBlock): Segment[] {
  if (!isTranslatable(block)) return [];
  if (block.type !== 'table') return [{ id: block.id, text: block.text }];
  return parseTable(block.text).flatMap((row, r) => row.flatMap((cell, c) => needsTranslation(cell) ? [{ id: cellId(block.id, r, c), text: cell }] : []));
}

/**
 * The saved translation for a block from its segment results, or undefined while
 * any segment is missing. Untranslated table cells keep their source value.
 */
export function assembleTranslation(block: DocumentBlock, results: ReadonlyMap<string, string>): string | undefined {
  if (block.type !== 'table') return results.get(block.id);
  const segments = translationSegments(block);
  if (segments.some(segment => !results.has(segment.id))) return undefined;
  return formatTable(parseTable(block.text).map((row, r) => row.map((cell, c) => results.get(cellId(block.id, r, c)) ?? cell)));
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
  return mathParts(text).map(({ part }) => part);
}

/** splitMath's parts, each with the offset where it starts in the text. */
function mathParts(text: string): Array<{ part: InlinePart; start: number }> {
  const parts: Array<{ part: InlinePart; start: number }> = [];
  // Escaped dollars around LaTeX commands (`\$\hat{v}\$`) are math a parser escaped by mistake.
  const pattern = /\\\$(?!\s)([^$\n]*?\\[A-Za-z][^$\n]*?)(?<!\s)\\\$|\$\$([\s\S]+?)\$\$|(?<![\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) parts.push({ part: { kind: 'text', value: text.slice(last, match.index) }, start: last });
    const inline = match[1] ?? match[3];
    parts.push({ part: inline === undefined ? { kind: 'math', value: match[2]!.trim(), display: true } : { kind: 'math', value: inline, display: TAGGED.test(inline) }, start: match.index });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ part: { kind: 'text', value: text.slice(last) }, start: last });
  return parts;
}

export type RichPart = InlinePart & { strong?: boolean; em?: boolean; href?: string };
/** One `*` or `**` of a star run; `start` is its offset in the text, and a matched opener knows its closer. */
type Mark = { value: '*' | '**'; start: number; matched?: 'open' | 'close'; closer?: Mark };
/** One to three stars together. Matching decides what each star is: formatting, or shown as written. */
type Run = { kind: 'run'; start: number; length: number; open: boolean; close: boolean; marks: Mark[] };
const ESCAPABLE = /[!-/:-@[-`{-~]/;
const WORD = /[\p{L}\p{N}]/u;
/**
 * Letters of scripts that run words together (Chinese, Japanese, Thai…) and of Korean, whose
 * particles attach to words. A single star between two of them stays as written, as in a masked
 * name (王*明, 김*수) or a product (长*宽*高).
 */
const UNSPACED = /(?=[\p{L}\p{M}\p{N}])[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}]/u;
const OPENING = /[\p{Ps}\p{Pi}]/u;
/** `[text](url)`, for web and mail addresses only. */
const LINK = /\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s()]+)\)/iy;
const LINK_END = /[\]\n]/g;
const unescape = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, '$1');

/**
 * Splits prose for display. Parsers write the PDF's bold as Markdown `**…**`, italic as
 * `*…*` and links as `[text](url)`, and escape punctuation (`\*`, `\_`, `\~`); these become
 * formatting, links and plain characters. A formula counts as one character, so bold text
 * may hold math. A `*` without a partner stays as written, and so does a single `*` inside a
 * word (`5*3*2`, `王*明`).
 */
export function splitRich(text: string): RichPart[] {
  const output: RichPart[] = [];
  let strong = 0, em = 0;
  const add = (part: RichPart) => {
    if (strong) part.strong = true;
    if (em) part.em = true;
    const previous = output.at(-1);
    if (part.kind === 'text' && previous?.kind === 'text' && !part.href && !previous.href && !previous.strong === !part.strong && !previous.em === !part.em) previous.value += part.value;
    else output.push(part);
  };
  for (const token of inlineTokens(text)) {
    if (token.kind !== 'run') { add({ ...token }); continue; }
    for (const mark of token.marks) {
      if (!mark.matched) { add({ kind: 'text', value: mark.value }); continue; }
      const step = mark.matched === 'open' ? 1 : -1;
      if (mark.value === '**') strong += step; else em += step;
    }
  }
  return output;
}

export interface TextRange { start: number; end: number }

/**
 * The `*` and `**` marks splitRich shows as italic and bold, as [opening, closing] ranges
 * of the text in reading order. Stars it shows as written are not included.
 */
export function emphasisPairs(text: string): Array<[TextRange, TextRange]> {
  const range = (mark: Mark): TextRange => ({ start: mark.start, end: mark.start + mark.value.length });
  return inlineTokens(text).flatMap(token => token.kind !== 'run' ? [] : token.marks.flatMap(mark => mark.closer ? [[range(mark), range(mark.closer)] as [TextRange, TextRange]] : []));
}

/** The runs of one to three stars splitRich reads, and how many stars of each become formatting. */
export function starRuns(text: string): Array<{ start: number; length: number; formatting: number }> {
  return inlineTokens(text).flatMap(token => token.kind !== 'run' ? [] : [{ start: token.start, length: token.length, formatting: token.marks.reduce((sum, mark) => sum + (mark.matched ? mark.value.length : 0), 0) }]);
}

/**
 * Whether a single star can open or close italic. Inside a word it cannot. Against Chinese or
 * Japanese text it still opens before another script or an opening bracket or quote, and closes
 * after another script, a digit or closing punctuation: `这个*Transformer*模型`,
 * `论文*《标题》*`, `*实现细节。*我们`.
 */
function italic(before: string, after: string): { open: boolean; close: boolean } {
  const otherScript = (char: string) => /\p{L}/u.test(char) && !UNSPACED.test(char);
  return {
    open: !/\s/.test(after) && (!WORD.test(before) || UNSPACED.test(before) && (otherScript(after) || OPENING.test(after))),
    close: !/\s/.test(before) && (!WORD.test(after) || UNSPACED.test(after) && !UNSPACED.test(before) && !OPENING.test(before)),
  };
}

/** Text, math, links and star runs, each run's stars matched the way splitRich shows them. */
function inlineTokens(text: string): Array<RichPart | Run> {
  const parts = mathParts(text);
  const tokens: Array<RichPart | Run> = [];
  parts.forEach(({ part, start }, index) => {
    if (part.kind === 'math') { tokens.push(part); return; }
    const value = part.value;
    // Next to a formula counts as next to a character; the ends of the text as space.
    const charAt = (i: number) => i >= 0 && i < value.length ? value[i]! : (i < 0 ? index > 0 : index < parts.length - 1) ? 'x' : ' ';
    let plain = '', noLinkBefore = 0;
    const flush = () => { if (plain) tokens.push({ kind: 'text', value: plain }); plain = ''; };
    for (let i = 0; i < value.length;) {
      if (value[i] === '\\' && ESCAPABLE.test(value[i + 1] ?? '')) { plain += value[i + 1]; i += 2; continue; }
      if (value[i] === '[' && i >= noLinkBefore) {
        LINK.lastIndex = i;
        const link = LINK.exec(value);
        if (link) { flush(); tokens.push({ kind: 'text', value: unescape(link[1]!), href: link[2]! }); i += link[0].length; continue; }
        // Every `[` before the next `]` or line end fails the same way.
        LINK_END.lastIndex = i + 1;
        noLinkBefore = LINK_END.exec(value)?.index ?? value.length;
      }
      if (value[i] !== '*') { plain += value[i]; i++; continue; }
      let end = i;
      while (value[end] === '*') end++;
      const length = end - i;
      if (length > 3) { plain += value.slice(i, end); i = end; continue; }
      flush();
      const before = charAt(i - 1), after = charAt(end);
      // Bold and bold italic open before, and close after, anything but a space.
      tokens.push({ kind: 'run', start: start + i, length, marks: [], ...(length === 1 ? italic(before, after) : { open: !/\s/.test(after), close: !/\s/.test(before) }) });
      i = end;
    }
    flush();
  });
  // A closer takes the nearest open mark of its kind, and marks opened inside it stay as written.
  // Three stars close the inner of an open italic and bold first, and open bold outside italic.
  const stack: Mark[] = [];
  const opened = { '*': [] as number[], '**': [] as number[] };
  const nearest = (value: '*' | '**') => opened[value].at(-1) ?? -1;
  for (const run of tokens) {
    if (run.kind !== 'run') continue;
    let at = run.start, rest = run.length;
    const take = (value: '*' | '**') => { const mark: Mark = { value, start: at }; run.marks.push(mark); at += value.length; rest -= value.length; return mark; };
    if (run.close) {
      const kinds: Array<'*' | '**'> = rest === 3 ? ['*', '**'] : [rest === 2 ? '**' : '*'];
      for (let index = Math.max(...kinds.map(nearest)); index >= 0 && kinds.length; index = Math.max(-1, ...kinds.map(nearest))) {
        const opener = stack[index]!, closer = take(opener.value);
        opener.matched = 'open'; opener.closer = closer; closer.matched = 'close';
        kinds.splice(kinds.indexOf(opener.value), 1);
        stack.length = index;
        for (const list of [opened['*'], opened['**']]) while ((list.at(-1) ?? -1) >= index) list.pop();
      }
    }
    for (const value of rest === 3 ? ['**', '*'] as const : rest === 2 ? ['**'] as const : rest === 1 ? ['*'] as const : []) {
      const mark = take(value);
      if (run.open) { opened[value].push(stack.length); stack.push(mark); }
    }
  }
  return tokens;
}

/**
 * Prose for Markdown: numbered equations kept inline become `$$…$$` so renderers show them
 * as display math, and every formula gets the same repairs the reader applies.
 */
export function displayTaggedMath(text: string): string {
  return splitMath(text).map(part => part.kind === 'text' ? part.value : part.display ? `$$${repairLatex(part.value)}$$` : `$${repairLatex(part.value)}$`).join('');
}

/** Title and abstract give the model the paper's subject and terminology. */
export function documentContext(blocks: DocumentBlock[], name: string, maximum = 1500): string {
  const prose = blocks.filter(block => isTranslatable(block) && block.type !== 'table');
  const title = prose.find(block => block.type === 'heading')?.text ?? name;
  const marker = prose.findIndex(block => /^abstract\b/i.test(block.text.trim()));
  const abstractBlock = marker < 0 ? prose.find(block => block.type === 'paragraph' && block.text.length > 300)
    : /^abstract\W*$/i.test(prose[marker]!.text.trim()) ? prose.slice(marker + 1).find(block => block.type === 'paragraph') : prose[marker];
  const abstract = abstractBlock?.text.replace(/^abstract\W*/i, '').replace(/\s+/g, ' ').trim();
  return `Title: ${title.replace(/\s+/g, ' ').trim()}${abstract ? `\nAbstract: ${abstract}` : ''}`.slice(0, maximum);
}
