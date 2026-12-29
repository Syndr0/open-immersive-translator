import { copyTypography, presentationFingerprint } from './presentation';
import { siteRule } from './site-rules';

export const OWNED = 'data-oit-owned';
const BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'FIGCAPTION', 'TD', 'TH', 'DD', 'DT', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'ASIDE', 'BODY']);
// Interactive widgets are UI controls, not reading content, whatever their tag.
const WIDGET_ROLES = ['button', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'option', 'switch', 'checkbox', 'radio', 'slider', 'spinbutton', 'tooltip', 'progressbar', 'combobox', 'searchbox', 'textbox']
  .map(role => `[role="${role}"]`).join(',');
// translate="no" or .notranslate on <html>/<body> (LinkedIn, for one) only turns off the browser's
// automatic page translation; the reader asked for this one, so only opt-outs inside the page count.
const OPTED_OUT = ':is([translate="no"],.notranslate):not(html):not(body)';
const SKIP = `script,style,noscript,template,textarea,input,select,button,pre,[contenteditable]:not([contenteditable="false"]),${OPTED_OUT},[data-oit-ignore],${WIDGET_ROLES}`;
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

export function owned(node: Node | null): boolean {
  const element = node?.nodeType === 1 ? node as Element : node?.parentElement;
  return !!element?.closest(`[${OWNED}]`);
}

function inDocumentBody(node: Node): boolean {
  const body = node.ownerDocument?.body;
  const element = node.nodeType === 1 ? node as Element : node.parentElement;
  return !!body && !!element && element.tagName !== 'HTML' && !element.closest('head') && (node === body || body.contains(node));
}

function excluded(element: Element): boolean {
  if (owned(element) || element.closest(`${SKIP},${OTHER_TRANSLATOR}`)) return true;
  const rule = siteRule(element.ownerDocument);
  return !!rule?.exclude && !!element.closest(rule.exclude);
}

/**
 * Text worth a translation request: something left once handles, hashtags, links,
 * e-mail addresses, file paths, CLI flags, code identifiers, versions, hashes and
 * numbers/counters ("1.2K", "3h", "12:30", "120ms", "4.5GB") are removed.
 */
export function translatable(sourceText: string): boolean {
  const rest = sourceText
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, ' ')
    .replace(/(?:https?:\/\/|www\.)\S+/gi, ' ')
    .replace(/\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}(?:\/\S*)?/gi, ' ')
    .replace(/(?:^|\s)(?:\.{0,2}\/|~\/)[\w./@-]+/g, ' ')
    .replace(/(?:^|\s)[\w-]+(?:\/[\w.-]+)+/g, ' ')
    .replace(/(?:^|\s)--?[a-zA-Z][\w-]*/g, ' ')
    .replace(/[@#][\p{L}\p{N}_]+/gu, ' ')
    .replace(/\bv?\d+\.\d+(?:\.\d+)*(?:-[\w.-]+)?(?:\+[\w.-]+)?\b/gi, ' ')
    .replace(/\b(?:0x[0-9a-f]+|[0-9a-f]{7,})\b/gi, ' ')
    .replace(/\b(?:[a-z]+_[a-z0-9_]+|[A-Z]{2,}_[A-Z0-9_]+|[a-z]+[A-Z][a-zA-Z0-9]*)\b/g, ' ')
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:ms|us|ns|fps|bps|kbps|mbps|gbps|kb|mb|gb|tb|pb|kib|mib|gib|px|em|rem|vh|vw|hz|khz|mhz|ghz|kg|mg|km|cm|mm|mo|yr|yrs|hr|hrs|min|mins|sec|secs)\b/gi, ' ')
    .replace(/\p{N}[\p{N}.,:/]*\s*[A-Za-z万亿]?(?![\p{L}])/gu, ' ')
    .replace(/[\s\p{P}\p{S}]+/gu, '');
  return rest.length >= 2 && /\p{L}/u.test(rest);
}

function isBlock(element: Element): boolean {
  if (BLOCK_TAGS.has(element.tagName)) return true;
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  return !!style && ['block', 'list-item', 'table-cell', 'flex', 'grid'].includes(style.display);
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
    // A closed <details> renders only its summary.
    const parent = current.parentElement;
    if (parent?.tagName === 'DETAILS' && !parent.hasAttribute('open') && !(current.tagName === 'SUMMARY' && parent.querySelector(':scope > summary') === current)) return true;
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
    // Large negative offsets also come from a positioned app shell taller than the window
    // (YouTube's <ytd-app> computes bottom: -3700px), so confirm the box really left the page.
    if (positioned && [style.left, style.right, style.top, style.bottom, style.getPropertyValue('inset-inline-start')].some(value => parseFloat(value) <= -1000) && offPage(current)) return true;
    const fragmentLink = current.tagName === 'A' && current.getAttribute('href')?.startsWith('#');
    if (positioned && fragmentLink && [style.left, style.top].some(value => parseFloat(value) < 0)) return true;
    // Skip-link conventions use large transforms, not normal page scrolling.
    const translation = style.transform.match(/translate(?:X|Y)?\(\s*(-?\d+(?:\.\d+)?)px/i);
    if (positioned && translation && Number(translation[1]) <= -1000) return true;
    if (positioned && fragmentLink && /translate(?:X|Y)?\(\s*-/.test(style.transform)) return true;
  }
  return false;
}

/**
 * A host's own text can sit before nested blocks (`<div>Intro<p>More</p></div>`).
 * Its translation belongs right after that text, not after the whole host.
 */
export function inlineTail(host: Element): ChildNode | undefined {
  let tail: ChildNode | undefined, blockAfter = false;
  for (const child of host.childNodes) {
    if (owned(child) || !child.textContent?.trim()) continue;
    if (child.nodeType === 1) {
      const element = child as Element;
      // Hidden and out-of-flow children (screen-reader labels, badges) are not paragraphs below the text.
      if (hidden(element)) continue;
      const position = element.ownerDocument.defaultView?.getComputedStyle(element).position;
      if (position === 'absolute' || position === 'fixed') continue;
      if (isBlock(element)) { if (tail) blockAfter = true; continue; }
    }
    tail = child; blockAfter = false;
  }
  return blockAfter ? tail : undefined;
}

/** The box lies entirely before the page origin or past its right edge (skip links, off-screen labels). */
function offPage(element: Element): boolean {
  const view = element.ownerDocument.defaultView;
  const box = element.getBoundingClientRect();
  const x = view?.scrollX ?? 0, y = view?.scrollY ?? 0;
  const width = element.ownerDocument.documentElement.scrollWidth;
  return box.right + x <= 0 || box.bottom + y <= 0 || (width > 0 && box.left + x >= width);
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
  const include = siteRule(document)?.include;
  const seen = new Set<Element>();
  // Valid for one slice of the scan: the page may restyle while the scan yields.
  let styles = new Map<Element, boolean>();
  let visits = 0;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (++visits % 128 === 0) { yield null; styles = new Map(); }
    const parent = node.parentElement;
    if (!parent || !node.textContent?.trim()) continue;
    // A site's reading scope: one paragraph per scope element, never its surroundings.
    const scope = include ? parent.closest(include) : undefined;
    if (include && !scope) continue;
    if (excluded(parent) || parent.closest(PROTECTED) || hidden(parent, styles)) continue;
    let owner = paragraphOwner(node);
    if (scope && owner && !scope.contains(owner)) owner = scope;
    if (!owner || seen.has(owner) || excluded(owner) || hidden(owner, styles)) continue;
    seen.add(owner);
    yield owner;
  }
}

export function scanParagraphs(root: Element): Element[] {
  return [...paragraphCandidates(root)].filter((element): element is Element => !!element).filter(element => {
    return translatable(serializeParagraph(element).sourceText.trim());
  });
}

export function serializeParagraph(host: Element): Serialization {
  if (!inDocumentBody(host)) return { text: '', sourceText: '', signature: 'outside-document-body', templates: new Map(), protectedNodes: new Map(), tokens: [] };
  let next = 0;
  let sourceText = '';
  const templates = new Map<number, Element>();
  const protectedNodes = new Map<number, Element>();
  const styles = new Map<Element, boolean>();
  const visit = (node: Node): string => {
    if (node.nodeType === 3) {
      const raw = node.textContent ?? '';
      // Collapse pretty-printed HTML indentation/tabs/runs of spaces inside a text node
      // without changing single spaces or explicit <br> breaks.
      const normalized = /[\r\n\t]| {2,}/.test(raw) ? raw.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ') : raw;
      sourceText += normalized;
      return normalized;
    }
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
      const inner = content();
      if (!inner) { if (next === id + 1) next = id; return ''; }
      templates.set(id, element);
      return `[[OIT_OPEN_${id}]]${inner}[[OIT_CLOSE_${id}]]`;
    }
    return content();
  };
  const text = visit(host).trim();
  const signature = JSON.stringify([
    text,
    ['hidden', 'aria-hidden', 'translate', 'contenteditable', 'class', 'style', 'slot'].map(name => [name, host.getAttribute(name)]),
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
