/** Browser-safe document helpers shared by the API and reader. */
import type { DocumentBlock, Segment } from './types.ts';

export type { BlockType, DocumentBlock } from './types.ts';

/** Figures, display formulas, code, tables and references are shown as-is and never sent to a provider. */
export const isTranslatable = (block: Pick<DocumentBlock, 'type'>) =>
  block.type !== 'code' && block.type !== 'formula' && block.type !== 'figure' && block.type !== 'table' && block.type !== 'reference';

export type ExportMode = 'bilingual' | 'translated' | 'source';
export type ExportFormat = 'pdf' | 'html' | 'md';
export type FrontMatterRole = 'title' | 'authors' | 'abstract' | 'author-note';

/** Authors and affiliations are kept in the original language and never sent for translation. */
export const isBlockTranslatable = (block: Pick<DocumentBlock, 'type'>, role?: FrontMatterRole) =>
  isTranslatable(block) && role !== 'authors' && role !== 'author-note';

/** Returns the blocks of a document that should be translated (excluding non-prose blocks and paper authors/affiliations). */
export function translatableBlocks<T extends Pick<DocumentBlock, 'type' | 'text' | 'level' | 'page'>>(blocks: ReadonlyArray<T>): T[] {
  const roles = frontMatterRoles(blocks);
  return blocks.filter((block, index) => isBlockTranslatable(block, roles.get(index)));
}

const EXPORT_LANGUAGE_TAGS: Record<string, string> = {
  'zh-hans': 'zh-CN',
  'zh-hant': 'zh-TW',
};

/** Maps internal target language codes to Immersive Translate's filename locale tags (e.g. zh-Hans -> zh-CN). */
export function exportLanguageTag(language: string): string {
  const cleaned = language.trim();
  return EXPORT_LANGUAGE_TAGS[cleaned.toLowerCase()] ?? cleaned.replace(/[\\/:*?"<>|\s]+/g, '-');
}

/**
 * Builds the exported filename matching Immersive Translate's convention:
 * - Bilingual: `<name>-zh-CN-dual.<ext>`
 * - Translated-only: `<name>-zh-CN-mono.<ext>`
 * - Source-only: `<name>-source.<ext>`
 */
export function exportFilename(name: string, targetLanguage: string, mode: ExportMode, format: ExportFormat): string {
  const stem = name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim() || 'document';
  if (mode === 'source') return `${stem}-source.${format}`;
  const lang = exportLanguageTag(targetLanguage) || 'translated';
  const suffix = mode === 'translated' ? 'mono' : 'dual';
  return `${stem}-${lang}-${suffix}.${format}`;
}

const AFFILIATION = /\b(?:Universit|Institut|Department|Dept\.|School of|College|Laborator|Academy|Faculty|Cent(?:er|re) for|Research|Inc\.|Corporation)|orcid\.org\/|[\w.}-]@[\w-]+\.\w/i;
const INTRODUCTION = /^(?:(?:\d+|[IVX]+)[.\s]\s*)?Introduction\s*$/i;
const AUTHOR_NOTE = /\b(?:equal(?:ly)? contribut\w+|contributed equally|corresponding authors?|correspondence to|work (?:done|performed) (?:during|while|at))\b/i;

const CONTACT_INFORMATION = /^Authors?[’']s?\s+(?:Contact Information|address(?:es)?)\s*:/i;

/** Names, institutions and addresses are mostly capitalized words; a sentence is mostly lowercase ones. */
function readsAsSentence(text: string): boolean {
  const words = text.replace(/\{[^}]*\}@\S+|\S+@\S+|https?:\/\/\S+/g, ' ').match(/\p{L}[\p{L}’'-]+/gu) ?? [];
  return words.filter(word => /^\p{Ll}/u.test(word)).length * 2 > words.length;
}

/**
 * Footnotes of a title page that say who the authors are: their affiliations (as ICML papers print
 * them), who corresponds and who contributed equally. Footnotes that explain the text are not these.
 * Older readings of a PDF kept some of them, and ACM's list of contacts, as paragraphs.
 */
function markAuthorNotes(blocks: ReadonlyArray<Pick<DocumentBlock, 'type' | 'text' | 'page'>>, titleIndex: number, roles: Map<number, FrontMatterRole>): void {
  const page = blocks[titleIndex]!.page;
  if (page === undefined) return;
  for (let i = titleIndex + 1; i < blocks.length && (blocks[i]!.page ?? page) <= page + 1; i++) {
    const block = blocks[i]!, text = block.text.trim();
    if (block.page !== page || roles.has(i)) continue;
    if (block.type === 'paragraph' && CONTACT_INFORMATION.test(text)) { roles.set(i, 'author-note'); continue; }
    if (text.length > 900 || (block.type !== 'footnote' && !(block.type === 'paragraph' && /^(?:\\\*|[∗†‡§⋆✉])/.test(text)))) continue;
    if (AUTHOR_NOTE.test(text) || (AFFILIATION.test(text) && !readsAsSentence(text))) roles.set(i, 'author-note');
  }
}

/**
 * Authors of a paper whose abstract has no heading, as ACM journals print it: the lines of names
 * and affiliations between the title and a first long paragraph, with an Introduction to follow.
 */
function unmarkedAuthors(blocks: ReadonlyArray<Pick<DocumentBlock, 'type' | 'text' | 'level' | 'page'>>, titleIndex: number): number[] {
  const title = blocks[titleIndex]!;
  if (title.level !== 1 || title.page !== 1) return [];
  let index = titleIndex + 1;
  const authors: number[] = [];
  for (; index < blocks.length && index <= titleIndex + 20; index++) {
    const block = blocks[index]!, text = block.text.trim();
    if (block.type !== 'paragraph' || block.page !== 1 || text.length > 900 || !AFFILIATION.test(text) || /[a-z]{2}[.!?]$/.test(text)) break;
    authors.push(index);
  }
  const abstract = blocks[index];
  if (!authors.length || abstract?.type !== 'paragraph' || abstract.page !== 1 || abstract.text.length < 200) return [];
  return blocks.slice(index + 1, index + 20).some(block => block.type === 'heading' && INTRODUCTION.test(block.text.trim())) ? authors : [];
}

/**
 * Identifies academic paper front-matter blocks (centered title, author/affiliation lines,
 * and Abstract heading) so the reader and HTML/PDF export can format the opening like a paper
 * and leave authors and affiliations in the original.
 * Only activates when an Abstract marker appears shortly after the opening title heading, or
 * when author lines and an unmarked abstract stand between the title and the Introduction.
 */
export function frontMatterRoles(blocks: ReadonlyArray<Pick<DocumentBlock, 'type' | 'text' | 'level' | 'page'>>): Map<number, FrontMatterRole> {
  const roles = new Map<number, FrontMatterRole>();
  const titleIndex = blocks.findIndex((block, index) => index <= 2 && block.type === 'heading' && (block.page === undefined || block.page === 1) && block.text.trim().length > 0);
  if (titleIndex < 0) return roles;
  const titlePage = blocks[titleIndex]!.page;
  const limit = Math.min(blocks.length - 1, titleIndex + 20);
  let abstractIndex = -1;
  let abstractIsHeading = false;
  for (let i = titleIndex + 1; i <= limit; i++) {
    const block = blocks[i]!;
    if (titlePage !== undefined && block.page !== undefined && block.page !== titlePage) break;
    const trimmed = block.text.trim();
    if (block.type === 'heading' && /^abstract[.:\s]*$/i.test(trimmed)) {
      abstractIndex = i;
      abstractIsHeading = true;
      break;
    }
    if (block.type === 'paragraph' && /^(?:\*\*)?abstract(?:\*\*)?[\s.:—–-]+/i.test(trimmed)) {
      abstractIndex = i;
      break;
    }
    // Stop scanning if another body section heading intervenes before Abstract.
    if (block.type === 'heading' && /^\d+[.\s]/.test(trimmed)) break;
  }
  if (abstractIndex < 0) {
    const authors = unmarkedAuthors(blocks, titleIndex);
    if (authors.length) {
      roles.set(titleIndex, 'title');
      for (const index of authors) roles.set(index, 'authors');
      markAuthorNotes(blocks, titleIndex, roles);
    }
    return roles;
  }
  roles.set(titleIndex, 'title');
  for (let i = titleIndex + 1; i < abstractIndex; i++) {
    const block = blocks[i]!;
    if (block.type === 'paragraph' && block.text.trim().length > 0 && block.text.length <= 900) roles.set(i, 'authors');
  }
  if (abstractIsHeading) roles.set(abstractIndex, 'abstract');
  markAuthorNotes(blocks, titleIndex, roles);
  return roles;
}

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
export function titleContext(blocks: DocumentBlock[], name: string, maximum = 160): string {
  const title = blocks.filter(isTranslatable).find(block => block.type === 'heading')?.text ?? name;
  return `Title: ${title.replace(/\s+/g, ' ').trim()}`.slice(0, maximum);
}

/** Title and abstract give the model the paper's subject and terminology. */
export function documentContext(blocks: DocumentBlock[], name: string, maximum = 1500): string {
  const prose = blocks.filter(isTranslatable);
  const title = prose.find(block => block.type === 'heading')?.text ?? name;
  const marker = prose.findIndex(block => /^abstract\b/i.test(block.text.trim()));
  const abstractBlock = marker < 0 ? prose.find(block => block.type === 'paragraph' && block.text.length > 300)
    : /^abstract\W*$/i.test(prose[marker]!.text.trim()) ? prose.slice(marker + 1).find(block => block.type === 'paragraph') : prose[marker];
  const abstract = abstractBlock?.text.replace(/^abstract\W*/i, '').replace(/\s+/g, ' ').trim();
  return `Title: ${title.replace(/\s+/g, ' ').trim()}${abstract ? `\nAbstract: ${abstract}` : ''}`.slice(0, maximum);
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
 * Read-only local background for each translatable block: the active section heading and
 * the tail of the preceding prose in that section, so parallel batches keep continuity
 * across batch boundaries and figure/table breaks.
 */
export function blockContexts(blocks: DocumentBlock[], maxPreceding = 220): Record<string, string> {
  const contexts: Record<string, string> = {};
  const title = blocks.find(block => block.type === 'heading')?.text.replace(/\s+/g, ' ').trim();
  let section = '';
  let recent: string[] = [];
  for (const block of blocks) {
    const text = block.text.replace(/\s+/g, ' ').trim();
    if (block.type === 'heading') {
      if (text && text !== title) section = text;
      recent = [];
      continue;
    }
    if (!isTranslatable(block) || !text) continue;
    const parts: string[] = [];
    if (section) parts.push(`Section: ${section}`);
    if (recent.length) parts.push(`Preceding text: ${tailText(recent.join(' '), maxPreceding)}`);
    if (parts.length) contexts[block.id] = parts.join('\n');
    // Captions and footnotes do not displace the body prose that may continue right after a figure.
    if (block.type === 'paragraph' || block.type === 'list') recent = [...recent.slice(-1), text];
  }
  return contexts;
}
