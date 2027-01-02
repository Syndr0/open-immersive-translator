/** Browser-safe document helpers shared by the API and reader. */
import type { ChapterProgress, DocumentBlock, DocumentChapter, DocumentKind, DocumentMetadata, Segment, SourceDocument } from './types.ts';

export type { BlockType, ChapterProgress, DocumentBlock, DocumentChapter, DocumentKind, DocumentMetadata } from './types.ts';

/** Figures, display formulas, code, tables and references are shown as-is and never sent to a provider. */
export const isTranslatable = (block: Pick<DocumentBlock, 'type'>) =>
  block.type !== 'code' && block.type !== 'formula' && block.type !== 'figure' && block.type !== 'table' && block.type !== 'reference';

export type ExportMode = 'bilingual' | 'translated' | 'source';
export type ExportFormat = 'pdf' | 'html' | 'md' | 'epub';
export type FrontMatterRole = 'title' | 'authors' | 'abstract' | 'abstract-body' | 'keywords' | 'ignored';

/** Authors, affiliations, bylines and ignored front-page header/footer notes are never sent for translation. */
export const isBlockTranslatable = (block: Pick<DocumentBlock, 'type' | 'text'>, role?: FrontMatterRole) =>
  isTranslatable(block) && role !== 'authors' && role !== 'ignored' && !isByline(block);

const CREDIT = '(?:written|authored|edited|translated|illustrated|reviewed|compiled|curated|contributed)';
const BYLINE_START = new RegExp(`^[\\s*_[]*(?:${CREDIT}|by)\\b`, 'i');
const BYLINE_LEAD = new RegExp(`^(${CREDIT}(?:\\s*(?:,|and|&)\\s*${CREDIT})*\\s+)?by:?\\s+`, 'i');
const NAME_WORD = "(?:(?:\\p{Lu}\\.)+|(?:St|Dr|Jr|Sr|Prof|Mr|Ms|Mrs)\\.|\\p{Lu}[\\p{L}\\p{M}'’-]*)";
const PERSON = `${NAME_WORD}(?:\\s+(?:(?:van|von|der|den|de|del|della|da|di|dos|du|la|le|bin|ibn|al|el)\\s+)*${NAME_WORD}){1,4}`;
const PEOPLE = new RegExp(`^${PERSON}(?:\\s*(?:,\\s*(?:and\\s+|&\\s*)?|and\\s+|&\\s*)${PERSON})*$`, 'u');
/** "By Business Segment" breaks something down; it names nobody. */
const BREAKDOWN = /\b(?:age|area|categor(?:y|ie)|channel|city|class|countr(?:y|ie)|customer|dataset|date|default|demand|department|design|division|example|function|gender|group|industr(?:y|ie)|language|level|location|method|metric|model|month|number|period|phase|product|quarter|region|role|sector|segment|service|size|source|stage|state|status|task|team|technique|topic|type|unit|year)s?$/i;

/** A line that only credits people by name, such as "Written by Ada Lovelace and Alan Turing". */
export function isByline(block: Pick<DocumentBlock, 'type' | 'text'>): boolean {
  if ((block.type !== 'paragraph' && block.type !== 'heading') || block.text.length > 400 || !BYLINE_START.test(block.text)) return false;
  const text = plainHeadingText(block.text);
  const lead = BYLINE_LEAD.exec(text);
  if (!lead) return false;
  const people = text.slice(lead[0].length).replace(/(?<=\p{Ll})\.$/u, '');
  return PEOPLE.test(people) && (!!lead[1] || !BREAKDOWN.test(people));
}

/** Returns the blocks of a document that should be translated (excluding non-prose blocks and paper authors/affiliations). */
export function translatableBlocks<T extends Pick<DocumentBlock, 'type' | 'text' | 'level' | 'page'>>(blocks: ReadonlyArray<T>, start = 0, end = blocks.length): T[] {
  const roles = frontMatterRoles(blocks);
  return blocks.filter((block, index) => index >= start && index < end && isBlockTranslatable(block, roles.get(index)));
}
export interface OutlineNode {
  id: string;
  text: string;
  depth: number;
  children: OutlineNode[];
}

const SYMBOLS: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ',
  pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  approx: '≈', times: '×', infty: '∞', square: '□',
};
/** A formula of single symbols (`\lambda`, `q_{*}`) as plain characters; undefined for anything more. */
function plainSymbols(latex: string): string | undefined {
  const plain = latex.replace(/\\math(?:bf|rm|it|cal|bb)\s*(?=\{)/g, '').replace(/\\([A-Za-z]+)\s*/g, (command, name: string) => SYMBOLS[name] ?? command).replace(/[{}_^\s]/g, '');
  return plain && plain.length <= 12 && !plain.includes('\\') ? plain : undefined;
}

/** Strips inline Markdown emphasis/code/links from a heading for clean TOC display and pattern checks. */
export function plainHeadingText(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(?<![\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g, (math, latex: string) => plainSymbols(latex) ?? math)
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

/** A footnote's back link, or a bare address: notes that layout parsers take for headings. */
const OUTLINE_NOTE = /^\[\d{1,3}\]\([^)]*#[^)]*(?:fn|note|marker)[^)]*\)/i;
const OUTLINE_ADDRESS = /^(?:\d{1,3}[.\s]\s*)?https?:\/\/\S+$/i;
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
    if (block.type !== 'heading' || isByline(block) || OUTLINE_NOTE.test(block.text.trim())) return [];
    const text = plainHeadingText(block.text);
    if (!text || OUTLINE_ADDRESS.test(text)) return [];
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
  const text = results.get(block.id);
  if (text === undefined || !block.text.includes('\n')) return text;
  // The lines of an algorithm keep the indents they have in the source, which models tend to drop.
  const source = block.text.split('\n'), lines = text.split('\n');
  return lines.length === source.length ? lines.map((line, index) => /^\u2003*/.exec(source[index]!)![0] + line.trimStart()).join('\n') : text;
}

/** Classes for a block in a box the source draws: neighbours in the same box share one frame. Empty outside of boxes. */
export function frameClasses(blocks: ReadonlyArray<Pick<DocumentBlock, 'box'>>, index: number): string {
  const box = blocks[index]?.box;
  if (box === undefined) return '';
  return `boxed${blocks[index - 1]?.box === box ? '' : ' box-start'}${blocks[index + 1]?.box === box ? '' : ' box-end'}`;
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

export type RichPart = InlinePart & { strong?: boolean; em?: boolean; code?: boolean; href?: string };
type Delimiter = { kind: 'delimiter'; value: '*' | '**' | '_' | '__'; open: boolean; close: boolean; matched?: 'open' | 'close' };
const ESCAPABLE = /[!-/:-@[-`{-~]/;
const ASCII_WORD = /[A-Za-z0-9]/;
/** `[text](url)`, for web and mail addresses only. */
const LINK = /^\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s()]+)\)/i;
const unescape = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, '$1');

/**
 * Splits prose for display. Parsers write the PDF's bold as Markdown `**…**` (or `__…__`),
 * italic as `*…*` (or `_…_`), code as `` `…` `` and links as `[text](url)`, and escape punctuation (`\*`, `\_`,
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
      const code = value[i] === '`' ? /^`([^`\n]+)`/.exec(value.slice(i)) : null;
      if (code) { flush(); tokens.push({ kind: 'text', value: code[1]!, code: true } as RichPart); i += code[0].length; continue; }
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
    if (part.kind === 'text' && previous?.kind === 'text' && !part.href && !previous.href && !part.code && !previous.code && !previous.strong === !part.strong && !previous.em === !part.em) previous.value += part.value;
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

const CHAPTER_LABEL = /^(?:(?:chapter|part|appendix)\s+(\d+|[IVXLC]+|[A-Z])\b|第\s*([一二三四五六七八九十百零\d]+|[IVXLC]+)\s*(?:部分|[章部篇]))[\s.:：—–-]*/i;
/** A number that stands alone before a name, as bookmarks have it: `I Tabular Solution Methods`, `4. Dynamic Programming`. */
const CHAPTER_NUMBER = /^(\d+|[IVXLC]+|[A-Z])[.:：]?\s+(?=\S)/;
const headingKey = (text: string) => plainHeadingText(text).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
/** A chapter's name without its number, and that number. */
function numbered(text: string): { number?: string; name: string; bare?: true } {
  const label = CHAPTER_LABEL.exec(text), match = label ?? CHAPTER_NUMBER.exec(text);
  return match ? { number: (match[1] ?? match[2])!, name: headingKey(text.slice(match[0].length)), ...(label ? {} : { bare: true as const }) } : { name: headingKey(text) };
}

/**
 * The headings that spell out a chapter's name at its start (`all`), and those its name in another language is
 * taken from (`named`). The title may be numbered in another way than the page: `I Tabular Methods` in the
 * bookmarks is `Part I: Tabular Methods` there, or `Dynamic Programming` stands below a line `Chapter 4`.
 */
function matchChapter(
  blocks: ReadonlyArray<Pick<DocumentBlock, 'type' | 'text'>>,
  chapter: Pick<DocumentChapter, 'title' | 'startBlock' | 'endBlock'>,
): { all: number[]; named: number[]; relabelled?: true } {
  const headings: Array<{ index: number; key: string; number?: string; name: string }> = [];
  for (let index = chapter.startBlock; index < Math.min(blocks.length, chapter.endBlock, chapter.startBlock + 6); index++) {
    if (blocks[index]!.type === 'heading') headings.push({ index, key: headingKey(blocks[index]!.text), ...numbered(plainHeadingText(blocks[index]!.text)) });
  }
  const full = headingKey(chapter.title), title = numbered(chapter.title);
  const split = headings.findIndex(({ key }, at) => key && key !== full && key + (headings[at + 1]?.key ?? '') === full);
  let at = headings.findIndex(({ key }) => key && key === full);
  if (at < 0 && split >= 0) { const pair = [headings[split]!.index, headings[split + 1]!.index]; return { all: pair, named: pair }; }
  const same = (number?: string) => !number || !title.number || number.toLowerCase() === title.number.toLowerCase();
  const relabelled = at < 0;
  if (relabelled) at = headings.findIndex(({ name, number }) => name && name === title.name && same(number));
  if (at < 0) return { all: [], named: [] };
  const named = [headings[at]!.index], above = headings[at - 1];
  // "Chapter 4" on a line of its own belongs to the name below it.
  const all = above && !above.name && above.number && same(above.number) ? [above.index, ...named] : named;
  return { all, named, ...(relabelled ? { relabelled } : {}) };
}

/** The heading that spells out a chapter's name at its start, or two where "CHAPTER 9" stands on its own line. */
export function chapterHeadings(
  blocks: ReadonlyArray<Pick<DocumentBlock, 'type' | 'text'>>,
  chapter: Pick<DocumentChapter, 'title' | 'startBlock' | 'endBlock'>,
): number[] {
  return matchChapter(blocks, chapter).all;
}

/** A chapter's name in the target language, numbered as its title is: `I Tabular Methods` is `I 表格型方法`. */
function translatedTitle(
  blocks: ReadonlyArray<Pick<DocumentBlock, 'id' | 'type' | 'text'>>, chapter: DocumentChapter, units: Readonly<Record<string, string>>,
): string | undefined {
  const { named, relabelled } = matchChapter(blocks, chapter), names = named.map(index => units[blocks[index]!.id]);
  if (!names.length || !names.every(name => name?.trim())) return undefined;
  const text = plainHeadingText(names.join(' ')), title = numbered(chapter.title), heading = numbered(plainHeadingText(blocks[named[0]!]!.text));
  if (!relabelled || title.number && !title.bare) return text;
  // The label of the page goes, in whatever language (`第一部分：`, `Parte I:`), if it can be told from the name.
  const name = heading.number ? text.replace(CHAPTER_LABEL, '').replace(new RegExp(`^\\p{L}+\\s+${heading.number}(?![\\p{L}\\p{N}])[\\s.:：—–-]*`, 'iu'), '').trim() : text;
  if (!name || heading.number && name === text) return text;
  return title.number ? `${title.number} ${name}` : name;
}

/**
 * Computes translated and total translatable block counts for each chapter in one pass. A chapter
 * that is translated to the end also gets its name in the target language, taken from its heading.
 */
export function chapterProgress(
  blocks: ReadonlyArray<Pick<DocumentBlock, 'id' | 'type' | 'text' | 'level' | 'page'>>,
  chapters: ReadonlyArray<DocumentChapter>,
  units: Readonly<Record<string, string>> = {},
): Record<string, ChapterProgress> {
  const progress: Record<string, ChapterProgress> = {};
  const roles = frontMatterRoles(blocks);
  for (const chapter of chapters) {
    let translated = 0, total = 0;
    const end = Math.min(blocks.length, chapter.endBlock);
    for (let i = Math.max(0, chapter.startBlock); i < end; i++) {
      const block = blocks[i]!;
      if (!isBlockTranslatable(block, roles.get(i))) continue;
      total++;
      if (Object.prototype.hasOwnProperty.call(units, block.id)) translated++;
    }
    const title = total > 0 && translated >= total ? translatedTitle(blocks, chapter, units) : undefined;
    progress[chapter.id] = { translated, total, ...(title ? { title } : {}) };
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
