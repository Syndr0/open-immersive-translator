/** Browser-safe document helpers shared by the API and reader. */
import type { DocumentBlock, Segment } from './types.ts';

export type { BlockType, DocumentBlock } from './types.ts';

/** Figures, display formulas, code, tables and references are shown as-is and never sent to a provider. */
export const isTranslatable = (block: Pick<DocumentBlock, 'type'>) =>
  block.type !== 'code' && block.type !== 'formula' && block.type !== 'figure' && block.type !== 'table' && block.type !== 'reference';

export type ExportMode = 'bilingual' | 'translated' | 'source';
export type ExportFormat = 'pdf' | 'html' | 'md';
export type FrontMatterRole = 'title' | 'authors' | 'abstract' | 'abstract-body' | 'keywords' | 'ignored';

/** Authors, affiliations, and ignored front-page header/footer notes are never sent for translation. */
export const isBlockTranslatable = (block: Pick<DocumentBlock, 'type'>, role?: FrontMatterRole) =>
  isTranslatable(block) && role !== 'authors' && role !== 'ignored';

/** Returns the blocks of a document that should be translated (excluding non-prose blocks and paper authors/affiliations). */
export function translatableBlocks<T extends Pick<DocumentBlock, 'type' | 'text' | 'level' | 'page'>>(blocks: ReadonlyArray<T>): T[] {
  const roles = frontMatterRoles(blocks);
  return blocks.filter((block, index) => isBlockTranslatable(block, roles.get(index)));
}
export interface OutlineNode {
  id: string;
  text: string;
  depth: number;
  children: OutlineNode[];
}

/** Strips inline Markdown emphasis/code/links from a heading for clean TOC display and pattern checks. */
export function plainHeadingText(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\\([\\*_`[\]])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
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

// A `*` that closes again later is bold or italic text, not a note mark.
const FRONT_MATTER_NOTE = /^(?:(?:\\\*|\*(?!.*[^*\s]\*)|[∗†‡⋆§✉])\s*\S|.*(?:equal contribution|contributed equally|corresponding authors?|correspondence to|work (?:done|performed) (?:during|while)|this work was supported by|preprint\.?\s*under review|published as a conference paper|under review as a conference paper|provided proper attribution is provided|permission is granted|copyright\s*©|©\s*\d{4}|creative commons))/i;
/** ACM's list of the authors' addresses, which older readings of a PDF kept. */
const CONTACT_INFORMATION = /^Authors?[’']s?\s+(?:Contact Information|address(?:es)?)\s*:/i;
const AFFILIATION = /\b(?:Universit|Institut|Department|Dept\.|School of|College|Laborator|Academy|Faculty|Cent(?:er|re) for|Research|Inc\.|Corporation)|orcid\.org\/|[\w.}-]@[\w-]+\.\w/i;
const INTRODUCTION = /^(?:(?:\d+|[IVX]+)[.\s]\s*)?Introduction\s*$/i;
const INLINE_ABSTRACT_SOURCE = /^(?:\*\*)?(abstract)(?:\*\*)?[\s.:：。．—–-]+([\s\S]+)$/i;
const INLINE_ABSTRACT_TRANSLATION = /^(?:\*\*)?(摘要|Abstract|Resumen|Résumé|Zusammenfassung|概要|초록|Аннотация|الملخص)(?:\*\*)?[\s.:：。．—–-]+([\s\S]+)$/i;
const KEYWORDS_PREFIX = /^(\*\*)?(keywords?|index\s+terms|关键词|關鍵詞)(\*\*)?([\s.:：。．—–-]+)([\s\S]+)$/i;

/** Splits an inline "Abstract. <body>" block (and its translation) into a unified Abstract heading + body. */
export function splitInlineAbstract(source: string, translation?: string): {
  heading: string;
  body: string;
  translatedHeading?: string;
  translatedBody?: string;
} {
  const sourceMatch = INLINE_ABSTRACT_SOURCE.exec(source.trim());
  const heading = sourceMatch ? 'Abstract' : 'Abstract';
  const body = sourceMatch ? sourceMatch[2]!.trim() : source.trim();
  if (translation === undefined) return { heading, body };
  const trMatch = INLINE_ABSTRACT_TRANSLATION.exec(translation.trim());
  if (trMatch) {
    return { heading, body, translatedHeading: trMatch[1]!.trim(), translatedBody: trMatch[2]!.trim() };
  }
  return { heading, body, translatedBody: translation.trim() };
}

/** Ensures a leading "Keywords:" / "关键词：" label is rendered in bold Markdown emphasis. */
export function formatKeywordsText(text: string): string {
  const match = KEYWORDS_PREFIX.exec(text.trim());
  if (!match) return text;
  const label = match[2]!;
  const sep = match[4]!;
  const rest = match[5]!;
  const trimmedSep = sep.trimEnd();
  const trailingSpace = sep.slice(trimmedSep.length);
  return `**${label}${trimmedSep}**${trailingSpace}${rest}`;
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
 * Leaves out the title page's header notes and footnotes (equal contribution, corresponding authors,
 * affiliations, copyright, etc.), and administrative author/correspondence footnotes on any page.
 */
function ignoreFrontNotes(blocks: ReadonlyArray<Pick<DocumentBlock, 'type' | 'text' | 'page'>>, titleIndex: number, lastFrontIndex: number, roles: Map<number, FrontMatterRole>): void {
  const titlePage = blocks[titleIndex]!.page;
  for (let i = 0; i < blocks.length; i++) {
    if (i === titleIndex || roles.has(i)) continue;
    const block = blocks[i]!;
    const trimmed = block.text.trim();
    if (!trimmed) continue;
    if (i < titleIndex) {
      if ((block.type === 'paragraph' || block.type === 'footnote') && (titlePage === undefined || block.page === undefined || block.page === titlePage)) roles.set(i, 'ignored');
      continue;
    }
    const onTitlePage = titlePage !== undefined ? block.page === titlePage : i <= lastFrontIndex + 6;
    if (block.type === 'footnote' && (onTitlePage || FRONT_MATTER_NOTE.test(trimmed))) {
      roles.set(i, 'ignored');
    } else if (block.type === 'paragraph' && onTitlePage && ((trimmed.length <= 420 && FRONT_MATTER_NOTE.test(trimmed)) || CONTACT_INFORMATION.test(trimmed))) {
      roles.set(i, 'ignored');
    }
  }
}

/**
 * Identifies academic paper front-matter blocks (centered title, author/affiliation lines,
 * Abstract heading/inline abstract, Keywords, and ignored front-page header/footer notes)
 * so the reader and HTML/PDF export can format the opening cleanly and skip translating metadata.
 * Only activates when an Abstract marker appears shortly after the opening title heading, or
 * when author lines and an unmarked abstract stand between the title and the Introduction.
 */
export function frontMatterRoles(blocks: ReadonlyArray<Pick<DocumentBlock, 'type' | 'text' | 'level' | 'page'>>): Map<number, FrontMatterRole> {
  const roles = new Map<number, FrontMatterRole>();
  const titleIndex = blocks.findIndex((block, index) => index <= 3 && block.type === 'heading' && (block.page === undefined || block.page === 1) && block.text.trim().length > 0);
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
    if (block.type === 'paragraph' && INLINE_ABSTRACT_SOURCE.test(trimmed)) {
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
      ignoreFrontNotes(blocks, titleIndex, authors.at(-1)!, roles);
    }
    return roles;
  }
  roles.set(titleIndex, 'title');
  for (let i = titleIndex + 1; i < abstractIndex; i++) {
    const block = blocks[i]!;
    if (block.type === 'paragraph' && block.text.trim().length > 0 && block.text.length <= 900) roles.set(i, 'authors');
  }
  if (abstractIsHeading) roles.set(abstractIndex, 'abstract');
  else roles.set(abstractIndex, 'abstract-body');
  const keywordsLimit = Math.min(blocks.length - 1, abstractIndex + (abstractIsHeading ? 3 : 2));
  for (let i = abstractIndex + 1; i <= keywordsLimit; i++) {
    const block = blocks[i]!;
    if (titlePage !== undefined && block.page !== undefined && block.page !== titlePage) break;
    if (block.type === 'heading') break;
    if (block.type === 'paragraph' && KEYWORDS_PREFIX.test(block.text.trim())) {
      roles.set(i, 'keywords');
      break;
    }
  }
  ignoreFrontNotes(blocks, titleIndex, abstractIndex, roles);
  return roles;
}

const OUTLINE_MULTI_DECIMAL = /^(\d{1,2}(?:\.\d{1,2})+)(?:\.\s+\S|[)）、．]\s*\S|\s+\S|\.(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]))/u;
const OUTLINE_MULTI_APPENDIX = /^(?:Appendix\s+)?([A-Z](?:\.\d{1,2})+)(?:\.\s+\S|[)）、．]\s*\S|\s+\S|\.(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]))/u;
const OUTLINE_PUNCTUATED_DECIMAL = /^(\d{1,2})(?:\.\s+\S|[)）、．]\s*\S|\.(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]))/u;
const OUTLINE_SPACED_DECIMAL = /^(\d{1,2})\s+[\p{L}\p{N}]/u;
const OUTLINE_ROMAN = /^(?:XII|XI|IX|X|VIII|VII|VI|IV|V|III|II|I)\.\s+\S/;
const OUTLINE_MULTI_CHAR_ROMAN = /^(?:XII|XI|IX|VIII|VII|VI|IV|III|II)\.\s+\S/;
const OUTLINE_LETTER = /^([A-Z])(?:\.\s+\S|[、．]\s*\S|\.(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]))/u;
const OUTLINE_APPENDIX = /^Appendix(?:\s+[A-Z0-9]+)?(?:\b|[.:\s]|$)/i;
const OUTLINE_CHAPTER = /^(?:Chapter|Part)\s+(?:\d+|[IVX]+)\b/i;
const OUTLINE_CJK_CHAPTER = /^(?:第[一二三四五六七八九十百零\d]+[章部篇]|[一二三四五六七八九十百]+[、．.]\s*\S)/;
const OUTLINE_CJK_SECTION = /^(?:第[一二三四五六七八九十百零\d]+[节節]|[（(][一二三四五六七八九十百]+[）)]\s*\S)/;
const OUTLINE_THEOREM = /^(?:Theorem|Lemma|Proposition|Corollary|Definition|Algorithm|Assumption|Example|Remark|Claim|Fact|Proof)\b/i;
const OUTLINE_NAMED_MAJOR = /^(?:Abstract|Introduction|Related Work|Background|Overview|Preliminaries|Problem Formulation|Methodology|Method|Methods|Approach|Architecture|Model|Experiments?|Evaluation|Results?|Analysis|Ablation(?: Stud(?:y|ies))?|Discussion|Limitations?|Broader Impacts?|Societal Impacts?|Ethics(?: Statement)?|Impact Statement|Future Work|Conclusions?|Summary|Acknowledge?ments?|Author Contributions?|References|Bibliography|Appendi(?:x|ces)|Supplementary(?: Material)?|摘要|引言|绪论|背景|相关工作|方法|模型|实验|结果|分析|讨论|局限性|结论|总结|致谢|参考文献|附录|补充材料)[.:\s]*$/i;

type HeadingMatch =
  | { kind: 'multi-decimal' | 'multi-appendix'; depth: number }
  | { kind: 'punctuated-decimal' | 'spaced-decimal' | 'roman' | 'letter' | 'appendix' | 'chapter' | 'cjk-chapter' | 'cjk-section' };

function matchHeadingNumbering(text: string, usesRoman: boolean): HeadingMatch | null {
  const multiDecimal = OUTLINE_MULTI_DECIMAL.exec(text);
  if (multiDecimal) return { kind: 'multi-decimal', depth: Math.min(3, multiDecimal[1]!.split('.').length - 1) };
  const multiAppendix = OUTLINE_MULTI_APPENDIX.exec(text);
  if (multiAppendix) return { kind: 'multi-appendix', depth: Math.min(3, multiAppendix[1]!.split('.').length - 1) };
  if (usesRoman && OUTLINE_ROMAN.test(text)) return { kind: 'roman' };
  if (OUTLINE_APPENDIX.test(text)) return { kind: 'appendix' };
  if (OUTLINE_CHAPTER.test(text)) return { kind: 'chapter' };
  if (OUTLINE_CJK_CHAPTER.test(text)) return { kind: 'cjk-chapter' };
  if (OUTLINE_CJK_SECTION.test(text)) return { kind: 'cjk-section' };
  if (OUTLINE_PUNCTUATED_DECIMAL.test(text)) return { kind: 'punctuated-decimal' };
  if (OUTLINE_LETTER.test(text)) return { kind: 'letter' };
  if (OUTLINE_SPACED_DECIMAL.test(text)) return { kind: 'spaced-decimal' };
  return null;
}

/**
 * Builds a hierarchical table of contents from a document's headings.
 * Combines parser/Markdown heading levels with section numbering (1., 2.4., 3.1.1., A.1,
 * Roman numerals, Chinese chapters) so PDFs whose layout parser emits flat heading levels
 * still group subsections cleanly under their major chapters.
 */
export function documentOutline(
  blocks: ReadonlyArray<Pick<DocumentBlock, 'id' | 'type' | 'text' | 'level' | 'page'>>,
  frontMatter: ReadonlyMap<number, FrontMatterRole> = frontMatterRoles(blocks),
): OutlineNode[] {
  const headings = blocks.flatMap((block, blockIndex) => {
    const role = frontMatter.get(blockIndex);
    if (role === 'ignored') return [];
    if (role === 'abstract-body') {
      return [{ id: block.id, text: 'Abstract', rawLevel: 2, isTitle: false, isAbstract: true }];
    }
    if (block.type !== 'heading') return [];
    const text = plainHeadingText(block.text);
    if (!text) return [];
    return [{
      id: block.id,
      text,
      rawLevel: block.level ?? 2,
      isTitle: role === 'title',
      isAbstract: role === 'abstract',
    }];
  });
  if (!headings.length) return [];

  const usesRoman = headings.some((heading) => !heading.isTitle && OUTLINE_MULTI_CHAR_ROMAN.test(heading.text));
  const matches = headings.map((heading) => heading.isTitle ? null : matchHeadingNumbering(heading.text, usesRoman));
  const confidentCount = matches.filter((match) => match !== null && match.kind !== 'spaced-decimal' && match.kind !== 'letter').length;
  const spacedCount = matches.filter((match) => match?.kind === 'spaced-decimal').length;
  const hasMultiLevel = matches.some((match) => match?.kind === 'multi-decimal' || match?.kind === 'multi-appendix' || match?.kind === 'cjk-section');
  const hasNumberedOutline = confidentCount >= 2 || hasMultiLevel || (confidentCount + spacedCount >= 2 && spacedCount >= 1);

  const numberedDepth = (match: HeadingMatch | null): number | null => {
    if (!match || !hasNumberedOutline) return null;
    switch (match.kind) {
      case 'multi-decimal':
      case 'multi-appendix':
        return match.depth;
      case 'roman':
      case 'appendix':
      case 'chapter':
      case 'cjk-chapter':
        return 0;
      case 'cjk-section':
        return 1;
      case 'letter':
        return usesRoman ? 1 : 0;
      case 'punctuated-decimal':
        return usesRoman ? 2 : 0;
      case 'spaced-decimal':
        return usesRoman ? null : 0;
    }
  };

  let depths: Array<{ depth: number; standalone: boolean }>;
  if (hasNumberedOutline) {
    const explicit = matches.map(numberedDepth);
    const explicitValues = explicit.filter((value): value is number => value !== null);
    const minExplicit = explicitValues.length ? Math.min(...explicitValues) : 0;
    const normalizedExplicit = explicit.map((value) => value === null ? null : Math.max(0, value - minExplicit));
    const topSectionLevels = headings.filter((_heading, index) => normalizedExplicit[index] === 0).map((heading) => heading.rawLevel);
    const baseSectionLevel = topSectionLevels.length ? Math.min(...topSectionLevels) : Math.min(...headings.filter((heading) => !heading.isTitle).map((heading) => heading.rawLevel), 2);
    const firstNumberedIndex = normalizedExplicit.findIndex((value) => value !== null);

    let lastSectionDepth = 0;
    depths = headings.map((heading, index) => {
      if (heading.isTitle) return { depth: 0, standalone: true };
      const numbered = normalizedExplicit[index];
      if (numbered !== null) {
        lastSectionDepth = numbered;
        return { depth: numbered, standalone: false };
      }
      if (heading.isAbstract || OUTLINE_NAMED_MAJOR.test(heading.text)) {
        lastSectionDepth = 0;
        return { depth: 0, standalone: false };
      }
      if (index === 0 && firstNumberedIndex > 0 && heading.rawLevel < baseSectionLevel) {
        return { depth: 0, standalone: true };
      }
      if (OUTLINE_THEOREM.test(heading.text)) {
        return { depth: Math.min(3, lastSectionDepth + 1), standalone: false };
      }
      if (heading.rawLevel > baseSectionLevel) {
        const relative = Math.min(3, Math.max(1, heading.rawLevel - baseSectionLevel));
        return { depth: relative, standalone: false };
      }
      lastSectionDepth = 0;
      return { depth: 0, standalone: false };
    });
  } else {
    const nonTitles = headings.filter((heading) => !heading.isTitle);
    const minLevel = nonTitles.length ? Math.min(...nonTitles.map((heading) => heading.rawLevel)) : headings[0]!.rawLevel;
    depths = headings.map((heading) => {
      if (heading.isTitle) return { depth: 0, standalone: true };
      return { depth: Math.min(3, Math.max(0, heading.rawLevel - minLevel)), standalone: false };
    });
  }

  const roots: OutlineNode[] = [];
  const stack: Array<{ node: OutlineNode; targetDepth: number; standalone: boolean }> = [];
  for (let i = 0; i < headings.length; i++) {
    const heading = headings[i]!;
    const { depth: targetDepth, standalone } = depths[i]!;
    while (stack.length > 0 && (stack.at(-1)!.standalone || stack.at(-1)!.targetDepth >= targetDepth)) {
      stack.pop();
    }
    const node: OutlineNode = {
      id: heading.id,
      text: heading.text,
      depth: Math.min(3, stack.length),
      children: [],
    };
    if (stack.length === 0) roots.push(node);
    else stack.at(-1)!.node.children.push(node);
    stack.push({ node, targetDepth, standalone });
  }
  return roots;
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
type Delimiter = { kind: 'delimiter'; value: '*' | '**' | '_' | '__'; open: boolean; close: boolean; matched?: 'open' | 'close' };
const ESCAPABLE = /[!-/:-@[-`{-~]/;
const ASCII_WORD = /[A-Za-z0-9]/;
/** `[text](url)`, for web and mail addresses only. */
const LINK = /^\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s()]+)\)/i;
const unescape = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, '$1');

/**
 * Splits prose for display. Parsers write the PDF's bold as Markdown `**…**` (or `__…__`),
 * italic as `*…*` (or `_…_`) and links as `[text](url)`, and escape punctuation (`\*`, `\_`,
 * `\~`); these become formatting, links and plain characters. A formula counts as one character,
 * so bold text may hold math. A `*` without a partner stays as written, and a single `*` or `_`
 * inside an ASCII word (`5*3*2`, `foo_bar_baz`) is not italic, while CJK emphasis works inline.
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
      const ch = value[i];
      if (ch !== '*' && ch !== '_') { plain += ch; i++; continue; }
      let end = i;
      while (value[end] === ch) end++;
      const run = end - i, before = charAt(i - 1), after = charAt(end);
      if (run > 3) { plain += value.slice(i, end); i = end; continue; }
      // Underscore runs inside ASCII identifiers (e.g. `foo_bar_baz` or `__init__` inside words) stay literal.
      if (ch === '_' && ASCII_WORD.test(before) && ASCII_WORD.test(after)) { plain += value.slice(i, end); i = end; continue; }
      const open = !/\s/.test(after), close = !/\s/.test(before);
      flush();
      const single = ch === '*' ? '*' : '_';
      const dbl = ch === '*' ? '**' : '__';
      const pieces: Array<'*' | '**' | '_' | '__'> = run === 3 ? (open && !close ? [dbl, single] : [single, dbl]) : [run === 2 ? dbl : single];
      for (const piece of pieces) {
        const isSingle = piece.length === 1;
        tokens.push({
          kind: 'delimiter',
          value: piece,
          open: open && (!isSingle || !ASCII_WORD.test(before)),
          close: close && (!isSingle || !ASCII_WORD.test(after)),
        });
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
      if (at >= 0) { stack[at]!.matched = 'open'; token.matched = 'close'; stack.length = at; continue; }
    }
    if (token.open) stack.push(token);
  }
  const output: RichPart[] = [];
  let strong = 0, em = 0;
  for (const token of tokens) {
    if (token.kind === 'delimiter' && token.matched) {
      const step = token.matched === 'open' ? 1 : -1;
      if (token.value === '**' || token.value === '__') strong += step; else em += step;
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
