import { copyTypography, presentationFingerprint } from './presentation';
import { siteSkipSelector } from './sites';

export const OWNED = 'data-oit-owned';
const BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'FIGCAPTION', 'CAPTION', 'TD', 'TH', 'DD', 'DT', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'ASIDE', 'BODY']);
const SKIP = 'script,style,noscript,template,textarea,input,select,button,pre,[contenteditable]:not([contenteditable="false"]),[translate="no"],.notranslate,[data-oit-ignore]';
// Ignore injected targets/UI while retaining the coinstalled extension's source nodes.
const OTHER_TRANSLATOR = 'immersive-translate-target-wrapper,immersive-translate-target-inner,[class*="immersive-translate-target-"],[data-immersive-translate-target],.immersive-translate-loading,.immersive-translate-error,[id^="immersive-translate-"]:not([id^="immersive-translate-original"])';
const PROTECTED = 'code,kbd,samp,math,.katex,.MathJax,mjx-container,svg,img';
const INLINE = new Set(['A', 'EM', 'STRONG', 'B', 'I', 'U', 'S', 'SUB', 'SUP', 'MARK', 'SMALL']);
export const TOKEN = /\[\[OIT_(OPEN|CLOSE|KEEP)_(\d+)\]\]/g;

export interface Serialization {
  text: string;
  sourceText: string;
  /** Local identity includes protected contents/attributes that are opaque to the provider. */
  signature: string;
  templates: Map<number, Element>;
  protectedNodes: Map<number, Element>;
  tokens: string[];
}

/** One unit of translation: a block's own text, or one run of it. */
export interface Segment {
  /** The nearest layout block of the text. */
  host: Element;
  /**
   * Set when block children split host's own inline content into runs: the
   * first child node of this run. The run ends before the next such block.
   */
  start?: ChildNode;
}

export function owned(node: Node | null): boolean {
  const element = node?.nodeType === 1 ? node as Element : node?.parentElement;
  return !!element?.closest(`[${OWNED}]`);
}

function inDocumentBody(node: Node): boolean {
  const body = node.ownerDocument?.body;
  const element = node.nodeType === 1 ? node as Element : node.parentElement;
  return !!body && !!element && element.tagName !== 'HTML' && !element.closest('head') && (node === body || body.contains(node));
}

const skipSelectors = new WeakMap<Document, string>();
/** Generic exclusions plus the page chrome of a known site (see sites.ts). */
function skipSelector(document: Document): string {
  let selector = skipSelectors.get(document);
  if (selector === undefined) {
    selector = [SKIP, OTHER_TRANSLATOR, siteSkipSelector(document.location?.hostname ?? '')].filter(Boolean).join(',');
    skipSelectors.set(document, selector);
  }
  return selector;
}

function excluded(element: Element): boolean {
  return owned(element) || !!element.closest(skipSelector(element.ownerDocument));
}

function isBlock(element: Element): boolean {
  if (BLOCK_TAGS.has(element.tagName)) return true;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  if (!style) return false;
  if (['block', 'list-item', 'table-cell', 'flex', 'grid'].includes(style.display)) return true;
  // A table or flow-root box (a flow-root <nav>, a display:table link or legend) owns its
  // text where its translation can follow it in normal flow. As a float, a positioned box
  // or a flex or grid item, it leaves its text to its container, whose translation goes
  // after the whole row instead of between the items. A <caption> always owns its text.
  return ['table', 'flow-root'].includes(style.display) && inNormalFlow(element, style);
}

const floated = (style: CSSStyleDeclaration) => /^(left|right|inline-start|inline-end)$/.test(style.getPropertyValue('float'));

/** Neither floated nor positioned, and not an item of a flex or grid container (display: contents is see-through). */
function inNormalFlow(element: Element, style: CSSStyleDeclaration): boolean {
  if (floated(style) || ['absolute', 'fixed'].includes(style.position)) return false;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const display = element.ownerDocument.defaultView?.getComputedStyle(parent).display ?? '';
    if (display !== 'contents') return !/flex|grid/.test(display);
  }
  return true;
}

/**
 * Detect intentionally hidden source, without excluding ordinary below-fold prose.
 * A scan passes one cache for its pass, so siblings share their ancestors' style reads
 * instead of each text node walking the whole ancestor chain again.
 */
export function hidden(element: Element, cache?: Map<Element, boolean>): boolean {
  const walked: Element[] = [];
  let result = false;
  for (let current: Element | null = element; current; current = current.parentElement) {
    const known = cache?.get(current);
    if (known !== undefined) { result = known; break; }
    walked.push(current);
    if (hiddenSelf(current)) { result = true; break; }
  }
  // Everything below a hidden element is hidden; below a visible chain, visible.
  if (cache) for (const element of walked) cache.set(element, result);
  return result;
}

function hiddenSelf(current: Element): boolean {
  {
    if (current.hasAttribute('hidden') || current.getAttribute('aria-hidden')?.trim().toLowerCase() === 'true') return true;
    const style = current.ownerDocument.defaultView?.getComputedStyle(current);
    if (!style) return false;
    if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility) || style.opacity === '0' || style.getPropertyValue('content-visibility') === 'hidden') return true;
    const positioned = ['absolute', 'fixed'].includes(style.position);
    const clip = style.clip.trim().toLowerCase();
    const clipPath = style.getPropertyValue('clip-path').replace(/\s/g, '').toLowerCase();
    const tiny = parseFloat(style.width) <= 1 && parseFloat(style.height) <= 1;
    const rect = clip.match(/^rect\(([^)]+)\)$/)?.[1].split(/[,\s]+/).map(value => parseFloat(value));
    const zeroClip = !!rect && rect.length === 4 && rect.every(Number.isFinite) && rect[1] - rect[3] <= 1 && rect[2] - rect[0] <= 1;
    const clipped = zeroClip || /^inset\(50%(?:[^)]*)\)$/.test(clipPath);
    if (clipped && (positioned || tiny || clipPath.startsWith('inset(50%'))) return true;
    if (positioned && tiny && [style.overflow, style.overflowX, style.overflowY].some(value => ['hidden', 'clip'].includes(value))) return true;
    if (positioned && [style.left, style.right, style.top, style.bottom, style.getPropertyValue('inset-inline-start')].some(value => parseFloat(value) <= -1000)) return true;
    const fragmentLink = current.tagName === 'A' && current.getAttribute('href')?.startsWith('#');
    if (positioned && fragmentLink && [style.left, style.top].some(value => parseFloat(value) < 0)) return true;
    // Skip-link conventions use large transforms, not normal page scrolling.
    const translation = style.transform.match(/translate(?:X|Y)?\(\s*(-?\d+(?:\.\d+)?)px/i);
    if (positioned && translation && Number(translation[1]) <= -1000) return true;
    if (positioned && fragmentLink && /translate(?:X|Y)?\(\s*-/.test(style.transform)) return true;
  }
  return false;
}

export function paragraphOwner(node: Node): Element | null {
  if (!inDocumentBody(node)) return null;
  const body = node.ownerDocument!.body;
  let element = node.nodeType === 1 ? node as Element : node.parentElement;
  while (element) {
    if (element.tagName === 'HTML' || element.tagName === 'HEAD') return null;
    if (isBlock(element)) return element;
    if (element === body) break;
    element = element.parentElement;
  }
  return null;
}

/** Group nested inline text by its nearest layout block; never split link text into a separate request. */
export function* paragraphCandidates(root: Element): Generator<Element | null> {
  const document = root.ownerDocument;
  const body = document.body;
  if (!body) return;
  // Mutation observers may report <html> or extension portals beside <body>.
  // Ancestor scans cover body prose only; sibling/head roots are not content.
  const scanRoot = root === body || body.contains(root) ? root : root.contains(body) ? body : undefined;
  if (!scanRoot || !inDocumentBody(scanRoot)) return;
  const walker = document.createTreeWalker(scanRoot, 4);
  const seen = new Set<Element>();
  // Valid for one slice of the scan: the page may restyle while the scan yields.
  let styles = new Map<Element, boolean>();
  let visits = 0;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (++visits % 128 === 0) { yield null; styles = new Map(); }
    const parent = node.parentElement;
    if (!parent || !node.textContent?.trim() || excluded(parent) || parent.closest(PROTECTED) || hidden(parent, styles)) continue;
    const owner = paragraphOwner(node);
    if (!owner || seen.has(owner) || excluded(owner) || hidden(owner, styles)) continue;
    seen.add(owner);
    yield owner;
  }
}

/** Worth a provider request: at least two characters, including a letter. */
export function translatable(source: Serialization): boolean {
  const value = source.sourceText.trim();
  return value.length >= 2 && /\p{L}/u.test(value);
}

export function scanParagraphs(root: Element): Element[] {
  return [...paragraphCandidates(root)].filter((element): element is Element => !!element).filter(element => translatable(serializeParagraph(element)));
}

// Display types that start their own lines inside a block container.
const BLOCK_LEVEL = new Set(['block', 'list-item', 'table', 'flex', 'grid', 'flow-root']);

/**
 * A child on its own lines in normal flow: its parent's text before and after
 * it reads as separate paragraphs. Floats and positioned boxes leave that text
 * in one flow; owned translations are not page content.
 *
 * Only a child that owns its text (isBlock, as paragraphOwner sees it) may
 * split, so every text node the parent owns stays in one of its runs.
 *
 * Two kinds of block sit inside a sentence and never split it: an image, svg
 * or video that a CSS reset made a block (Tailwind does), and display math.
 * A wrapper block holding only an image or a video splits paragraphs (Blogger's
 * separators, a video container), but not a sentence it sits in (an equation
 * image centred in its own <div> or <p>).
 */
function breaksFlow(node: Node): boolean {
  if (node.nodeType !== 1 || owned(node)) return false;
  const element = node as Element;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  if (!style || !isBlock(element) || !BLOCK_LEVEL.has(style.display)) return false;
  if (floated(style) || ['absolute', 'fixed'].includes(style.position)) return false;
  if (element.matches(MEDIA) || displayMath(element)) return false;
  return !holdsOnly(element, MEDIA) || !midSentence(element);
}

// What Tailwind's base styles make blocks.
const MEDIA = 'audio,canvas,embed,iframe,img,object,picture,svg,video';
// Rendered math: MathML, MathJax 3 and 2 (HTML-CSS, CommonHTML, SVG), KaTeX, MediaWiki.
const MATH = 'math,mjx-container,.MathJax,.MathJax_Display,.MathJax_CHTML,.mjx-chtml,.MJXc-display,.MathJax_SVG,.MathJax_SVG_Display,.katex,.katex-display,.mwe-math-element';

/** A math renderer's block, or one whose visible text is all inside math (aria-hidden glyphs aside). */
function displayMath(element: Element): boolean {
  return element.matches(MATH) || holdsOnly(element, MATH);
}

/** Element holds content matching selector and no visible text outside it. */
function holdsOnly(element: Element, selector: string): boolean {
  if (!element.querySelector(selector)) return false;
  const styles = new Map<Element, boolean>();
  const walker = element.ownerDocument.createTreeWalker(element, 4);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const parent = text.parentElement!;
    if (text.textContent?.trim() && !parent.closest(selector) && !hidden(parent, styles)) return false;
  }
  return true;
}

// The end of a sentence or clause, before any closing quotes or brackets.
const SENTENCE_END = /[.!?:;\u2026\u203C\u2047-\u2049\u3002\uFF01\uFF1A\uFF1B\uFF1F]["'\u00BB\u2019\u201D)\]\u300D\u300F\u3011\uFF09]*$/u;
// A capital letter, after any opening quotes or brackets: a new sentence.
const SENTENCE_START = /^["'\u00AB\u2018\u201C(\[\u300C\u300E\u3010\uFF08]*[\p{Lu}\p{Lt}]/u;

/**
 * The text on both sides of node reads as one sentence: the text before it
 * does not end a sentence or clause, and the text after it does not start
 * with a capital. Text on one side only is not a sentence around node.
 */
function midSentence(node: ChildNode): boolean {
  const before = besideText(node, 'previousSibling'), after = besideText(node, 'nextSibling');
  return !!before && !!after && !SENTENCE_END.test(before) && !SENTENCE_START.test(after);
}

/** The nearest text among node's siblings in one direction; owned, unrendered and empty nodes are passed over. */
function besideText(node: ChildNode, direction: 'previousSibling' | 'nextSibling'): string {
  for (let sibling = node[direction]; sibling; sibling = sibling[direction]) {
    if (sibling.nodeType === 1 ? owned(sibling) || (sibling as Element).matches('script,style,noscript,template') || hidden(sibling as Element) : sibling.nodeType !== 3) continue;
    const text = sibling.textContent!.trim();
    if (text) return text;
  }
  return '';
}

/** First nodes of the runs of host's own inline content, when its block children split it. */
function runStarts(host: Element): ChildNode[] | undefined {
  // Flex and grid children are laid out as items; a block between them would change that layout.
  if (/flex|grid/.test(host.ownerDocument.defaultView?.getComputedStyle(host).display ?? '')) return undefined;
  const starts: ChildNode[] = [];
  let split = false, open = false;
  for (const child of host.childNodes) {
    if (child.nodeType === 1 && owned(child)) continue;
    if (breaksFlow(child)) { split = true; open = false; }
    else if (!open) { starts.push(child); open = true; }
  }
  return split ? starts : undefined;
}

/**
 * Host's own text as one segment, or one segment per run when block children
 * split it: Hacker News puts a comment's first paragraph as bare text before its
 * <p> elements, and that paragraph's translation belongs right below it.
 */
export function segmentsOf(host: Element): Segment[] {
  return runStarts(host)?.map(start => ({ host, start })) ?? [{ host }];
}

/** The run from start up to the next block child; owned nodes are not part of it. */
function runNodes(host: Element, start: ChildNode): ChildNode[] {
  const nodes: ChildNode[] = [];
  if (start.parentNode !== host) return nodes;
  for (let node: ChildNode | null = start; node && !breaksFlow(node); node = node.nextSibling) {
    if (node.nodeType !== 1 || !owned(node)) nodes.push(node);
  }
  return nodes;
}

/** A run's translation goes right after its last node; the blocks beside the run set its spacing. */
export function runBoundary(host: Element, start: ChildNode): { last: ChildNode; next: Element | null; previous: Element | null } {
  const last = runNodes(host, start).at(-1) ?? start;
  let next = last.nextSibling;
  while (next && !breaksFlow(next)) next = next.nextSibling;
  let previous = start.previousSibling;
  while (previous && !breaksFlow(previous)) previous = previous.previousSibling;
  return { last, next: next as Element | null, previous: previous as Element | null };
}

export function serializeSegment(segment: Segment): Serialization {
  return segment.start ? serialize(segment.host, runNodes(segment.host, segment.start)) : serialize(segment.host);
}

export function serializeParagraph(host: Element): Serialization {
  return serialize(host);
}

/** The whole host, or only the given run of its child nodes. */
function serialize(host: Element, run?: Node[]): Serialization {
  if (!inDocumentBody(host)) return { text: '', sourceText: '', signature: 'outside-document-body', templates: new Map(), protectedNodes: new Map(), tokens: [] };
  let next = 0;
  let sourceText = '';
  const templates = new Map<number, Element>();
  const protectedNodes = new Map<number, Element>();
  const styles = new Map<Element, boolean>();
  const visit = (node: Node): string => {
    if (node.nodeType === 3) { sourceText += node.textContent ?? ''; return node.textContent ?? ''; }
    if (node.nodeType !== 1) return '';
    const element = node as Element;
    if (excluded(element) || hidden(element, styles) || (element !== host && isBlock(element))) return '';
    if (element.matches(PROTECTED)) {
      const id = next++;
      protectedNodes.set(id, element);
      sourceText += element.textContent || element.getAttribute('alt') || '';
      return `[[OIT_KEEP_${id}]]`;
    }
    if (element.tagName === 'BR') { sourceText += '\n'; return '\n'; }
    const content = () => [...element.childNodes].map(visit).join('');
    if (INLINE.has(element.tagName) && (element !== host || element.tagName === 'A')) {
      const id = next++;
      templates.set(id, element);
      return `[[OIT_OPEN_${id}]]${content()}[[OIT_CLOSE_${id}]]`;
    }
    return content();
  };
  // A run's top-level text nodes have no element of their own to check: check the host.
  const text = (!run ? visit(host) : excluded(host) || hidden(host, styles) ? '' : run.map(visit).join('')).trim();
  const signature = JSON.stringify([
    text,
    ['hidden', 'aria-hidden', 'translate', 'contenteditable', 'class', 'style'].map(name => [name, host.getAttribute(name)]),
    presentationFingerprint(host),
    [...templates].map(([id, element]) => [id, element.tagName, element.getAttributeNames().map(name => [name, element.getAttribute(name)])]),
    [...protectedNodes].map(([id, element]) => [id, element.outerHTML]),
  ]);
  return { text, sourceText: sourceText.trim(), signature, templates, protectedNodes, tokens: text.match(TOKEN) ?? [] };
}

let cloneSequence = 0;
function safeClone(source: Element, deep: boolean): Element {
  const clone = deep ? source.cloneNode(true) as Element : source.ownerDocument.createElement(source.tagName.toLowerCase());
  if (deep && source.matches('code,kbd,samp')) {
    // A hidden code label may depend on an original ancestor selector that no
    // longer matches the clone. Omit it rather than accidentally revealing it.
    const originals = [...source.querySelectorAll('*')];
    const copies = [...clone.querySelectorAll('*')];
    originals.forEach((element, index) => {
      if (excluded(element) || hidden(element)) copies[index]?.remove();
    });
    copyTypography(source, clone as HTMLElement);
  }
  if (!deep) {
    for (const name of ['href', 'target', 'rel', 'title', 'lang', 'dir']) {
      const value = source.getAttribute(name);
      if (value !== null) clone.setAttribute(name, value);
    }
    copyTypography(source, clone as HTMLElement);
  }
  const ids = new Map<string, string>();
  if (deep) {
    const prefix = `oit-protected-${++cloneSequence}-`;
    for (const element of [clone, ...clone.querySelectorAll('[id]')]) {
      const id = element.getAttribute('id');
      if (id) ids.set(id, `${prefix}${ids.size}`);
    }
  }
  for (const element of [clone, ...clone.querySelectorAll('*')]) {
    for (const name of element.getAttributeNames()) {
      if (name.startsWith('on') || name === 'contenteditable' || name === 'srcdoc') { element.removeAttribute(name); continue; }
      const value = element.getAttribute(name)!;
      if (name === 'id') {
        if (ids.has(value)) element.setAttribute(name, ids.get(value)!);
        else element.removeAttribute(name);
      } else if (['href', 'xlink:href'].includes(name) && value.startsWith('#') && ids.has(value.slice(1))) {
        element.setAttribute(name, `#${ids.get(value.slice(1))}`);
      } else if (name === 'aria-labelledby' || name === 'aria-describedby') {
        element.setAttribute(name, value.split(/\s+/).map(id => ids.get(id) ?? id).join(' '));
      } else if (value.includes('url(')) {
        element.setAttribute(name, value.replace(/url\(\s*(['"]?)#([^\s)'"#]+)\1\s*\)/g, (original, _quote: string, id: string) => ids.has(id) ? `url(#${ids.get(id)})` : original));
      }
    }
    if (element.tagName.toUpperCase() === 'A') {
      const href = element.getAttribute('href') ?? '';
      try {
        if (!['http:', 'https:', 'mailto:', 'tel:'].includes(new URL(href, source.ownerDocument.baseURI).protocol)) element.removeAttribute('href');
      } catch { element.removeAttribute('href'); }
      if (element.getAttribute('target') === '_blank') element.setAttribute('rel', 'noopener noreferrer');
    }
  }
  return clone;
}

/** Provider output is parsed as text and a restricted token grammar, never as HTML. */
export function renderTranslation(serialization: Serialization, translated: string, document: Document): DocumentFragment {
  const expected = [...serialization.tokens].sort();
  const actual = (translated.match(TOKEN) ?? []).sort();
  if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error('The translation changed protected inline markers.');
  if (/\[\[OIT_/.test(translated.replace(TOKEN, ''))) throw new Error('The translation contains an unknown inline marker.');
  const fragment = document.createDocumentFragment();
  const stack: Array<{ id: number; container: DocumentFragment | Element }> = [{ id: -1, container: fragment }];
  let last = 0;
  for (const match of translated.matchAll(TOKEN)) {
    stack.at(-1)!.container.append(document.createTextNode(translated.slice(last, match.index)));
    const [, kind, number] = match;
    const id = Number(number);
    if (kind === 'OPEN') {
      const source = serialization.templates.get(id);
      if (!source) throw new Error('Unknown inline element.');
      const element = safeClone(source, false);
      stack.at(-1)!.container.append(element);
      stack.push({ id, container: element });
    } else if (kind === 'CLOSE') {
      if (stack.length <= 1 || stack.at(-1)!.id !== id) throw new Error('Unbalanced translated inline elements.');
      stack.pop();
    } else {
      const source = serialization.protectedNodes.get(id);
      if (!source) throw new Error('Unknown protected element.');
      stack.at(-1)!.container.append(safeClone(source, true));
    }
    last = match.index! + match[0].length;
  }
  if (stack.length !== 1) throw new Error('Unclosed translated inline elements.');
  fragment.append(document.createTextNode(translated.slice(last)));
  return fragment;
}
