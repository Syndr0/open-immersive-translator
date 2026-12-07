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
/** `start` is the offset in the text; a matched opener knows its closer. */
type Delimiter = { kind: 'delimiter'; value: '*' | '**'; start: number; open: boolean; close: boolean; matched?: 'open' | 'close'; closer?: Delimiter };
const ESCAPABLE = /[!-/:-@[-`{-~]/;
/**
 * A letter or digit that puts a single `*` beside it inside a word, as in `5*3*2`. Chinese,
 * Japanese, Thai and similar scripts run words together and Korean attaches particles, so
 * their letters do not: `这个*Transformer*模型` is italic.
 */
const WORD = /(?![\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}])[\p{L}\p{N}]/u;
const PUNCTUATION = /[\p{P}\p{S}]/u;
/** `[text](url)`, for web and mail addresses only. */
const LINK = /^\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s()]+)\)/i;
const unescape = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, '$1');

/**
 * Splits prose for display. Parsers write the PDF's bold as Markdown `**…**`, italic as
 * `*…*` and links as `[text](url)`, and escape punctuation (`\*`, `\_`, `\~`); these become
 * formatting, links and plain characters. A formula counts as one character, so bold text
 * may hold math. A `*` without a partner stays as written, and a single `*` inside a word
 * (`5*3*2`) is not italic, though one against Chinese or Japanese text is (`这个*Transformer*模型`).
 */
export function splitRich(text: string): RichPart[] {
  const output: RichPart[] = [];
  let strong = 0, em = 0;
  for (const token of inlineTokens(text)) {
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

export interface TextRange { start: number; end: number }

/**
 * The `*` and `**` marks splitRich shows as italic and bold, as [opening, closing] ranges
 * of the text in reading order. Stars it shows as written are not included.
 */
export function emphasisPairs(text: string): Array<[TextRange, TextRange]> {
  const range = (mark: Delimiter): TextRange => ({ start: mark.start, end: mark.start + mark.value.length });
  return inlineTokens(text).flatMap(token => token.kind === 'delimiter' && token.closer ? [[range(token), range(token.closer)] as [TextRange, TextRange]] : []);
}

/** Text, math and links, with each `*` run as delimiters paired the way splitRich shows them. */
function inlineTokens(text: string): Array<InlinePart | Delimiter> {
  const parts = mathParts(text);
  const tokens: Array<InlinePart | Delimiter> = [];
  parts.forEach(({ part, start }, index) => {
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
      // A single star beside punctuation also needs a space or punctuation on its other side, as in
      // CommonMark, so footnote stars after names (`张三*，李四*`) stay as written.
      const italicOpen = open && !WORD.test(before) && (!PUNCTUATION.test(after) || /\s/.test(before) || PUNCTUATION.test(before));
      const italicClose = close && !WORD.test(after) && (!PUNCTUATION.test(before) || /\s/.test(after) || PUNCTUATION.test(after));
      flush();
      const pieces: Array<'*' | '**'> = run === 3 ? (open && !close ? ['**', '*'] : ['*', '**']) : [run === 2 ? '**' : '*'];
      let at = start + i;
      for (const piece of pieces) {
        tokens.push({ kind: 'delimiter', value: piece, start: at, open: piece === '**' ? open : italicOpen, close: piece === '**' ? close : italicClose });
        at += piece.length;
      }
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
      if (at >= 0) { stack[at]!.matched = 'open'; stack[at]!.closer = token; token.matched = 'close'; stack.length = at; continue; }
    }
    if (token.open) stack.push(token);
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
