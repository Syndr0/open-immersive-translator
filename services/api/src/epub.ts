import { unzipSync, strFromU8 } from 'fflate';
import { formatTable, type BlockType, type DocumentBlock, type DocumentChapter, type DocumentMetadata } from '@oit/core';
import type { DocumentAsset } from './store.ts';
import { ClientError } from './errors.ts';

type RawBlock = Omit<DocumentBlock, 'id'>;

const MAX_EPUB_ENTRIES = 5_000;
const MAX_EPUB_ENTRY_BYTES = 50 * 1024 * 1024;
const MAX_EPUB_EXPANDED_BYTES = 300 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** Bound declared ZIP expansion and reject encrypted or malformed EPUB archives before unzipping. */
export function validateEpubArchive(input: Buffer): void {
  const floor = Math.max(0, input.length - 65_557);
  let end = -1;
  for (let pos = input.length - 22; pos >= floor; pos--) {
    if (input.readUInt32LE(pos) === 0x06054b50 && pos + 22 + input.readUInt16LE(pos + 20) === input.length) {
      end = pos;
      break;
    }
  }
  if (end < 0) throw new ClientError('EPUB has an invalid ZIP directory', 422);
  const count = input.readUInt16LE(end + 10);
  let offset = input.readUInt32LE(end + 16), expanded = 0;
  if (count > MAX_EPUB_ENTRIES || count === 0 || offset === 0xffffffff || input.readUInt16LE(end + 4) !== 0) {
    throw new ClientError('EPUB ZIP exceeds supported archive limits', 422);
  }
  for (let entry = 0; entry < count; entry++) {
    if (offset + 46 > end || input.readUInt32LE(offset) !== 0x02014b50) throw new ClientError('EPUB has an invalid ZIP entry', 422);
    const size = input.readUInt32LE(offset + 24);
    expanded += size;
    if (size > MAX_EPUB_ENTRY_BYTES || expanded > MAX_EPUB_EXPANDED_BYTES || (input.readUInt16LE(offset + 8) & 1)) {
      throw new ClientError('EPUB is encrypted or exceeds the expanded-size limit', 422);
    }
    offset += 46 + input.readUInt16LE(offset + 28) + input.readUInt16LE(offset + 30) + input.readUInt16LE(offset + 32);
  }
  if (offset > end) throw new ClientError('EPUB has an invalid ZIP directory size', 422);
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ensp: ' ', emsp: ' ', thinsp: ' ', shy: '',
  mdash: '—', ndash: '–', hellip: '…', bull: '•', middot: '·',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  copy: '©', reg: '®', trade: '™', sect: '§', para: '¶', deg: '°', prime: '′', Prime: '″',
  times: '×', divide: '÷', minus: '−', plusmn: '±', le: '≤', ge: '≥', ne: '≠', asymp: '≈', equiv: '≡',
  infin: '∞', sum: '∑', prod: '∏', int: '∫', part: '∂', nabla: '∇', radic: '√', prop: '∝',
  rarr: '→', larr: '←', harr: '↔', rArr: '⇒', lArr: '⇐', hArr: '⇔', uarr: '↑', darr: '↓',
  forall: '∀', exist: '∃', isin: '∈', notin: '∉', sub: '⊂', sup: '⊃', sube: '⊆', supe: '⊇',
  cup: '∪', cap: '∩', empty: '∅', and: '∧', or: '∨', not: '¬', perp: '⊥', ang: '∠',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ',
  iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π',
  rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Alpha: 'Α', Beta: 'Β', Gamma: 'Γ', Delta: 'Δ', Epsilon: 'Ε', Zeta: 'Ζ', Eta: 'Η', Theta: 'Θ',
  Iota: 'Ι', Kappa: 'Κ', Lambda: 'Λ', Mu: 'Μ', Nu: 'Ν', Xi: 'Ξ', Omicron: 'Ο', Pi: 'Π',
  Rho: 'Ρ', Sigma: 'Σ', Tau: 'Τ', Upsilon: 'Υ', Phi: 'Φ', Chi: 'Χ', Psi: 'Ψ', Omega: 'Ω',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-zA-Z][a-zA-Z0-9]+));/g, (match, hex?: string, dec?: string, name?: string) => {
    if (name) return NAMED_ENTITIES[name] ?? NAMED_ENTITIES[name.toLowerCase()] ?? match;
    const code = hex ? parseInt(hex, 16) : parseInt(dec!, 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

interface XmlElement {
  kind: 'element';
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}
interface XmlText { kind: 'text'; text: string }
type XmlNode = XmlElement | XmlText;

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr', 'mspace']);
const RAW_SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template']);

function localName(name: string): string {
  const colon = name.indexOf(':');
  return (colon >= 0 ? name.slice(colon + 1) : name).toLowerCase();
}

function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of source.matchAll(pattern)) {
    const rawName = match[1]!;
    const value = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
    attrs[rawName.toLowerCase()] = value;
    const short = localName(rawName);
    if (!(short in attrs)) attrs[short] = value;
  }
  return attrs;
}

/** Lightweight non-executing XML/XHTML parser for EPUB metadata, TOC, chapters and MathML. */
function parseMarkup(source: string): XmlElement {
  const root: XmlElement = { kind: 'element', tag: '#root', attrs: {}, children: [] };
  const stack: XmlElement[] = [root];
  const length = source.length;
  let i = 0;

  while (i < length) {
    const lt = source.indexOf('<', i);
    if (lt < 0) {
      const tail = decodeEntities(source.slice(i));
      if (tail) stack.at(-1)!.children.push({ kind: 'text', text: tail });
      break;
    }
    if (lt > i) {
      const text = decodeEntities(source.slice(i, lt));
      if (text) stack.at(-1)!.children.push({ kind: 'text', text });
    }
    if (source.startsWith('<!--', lt)) {
      const close = source.indexOf('-->', lt + 4);
      i = close < 0 ? length : close + 3;
      continue;
    }
    if (source.startsWith('<![CDATA[', lt)) {
      const close = source.indexOf(']]>', lt + 9);
      const text = close < 0 ? source.slice(lt + 9) : source.slice(lt + 9, close);
      if (text) stack.at(-1)!.children.push({ kind: 'text', text });
      i = close < 0 ? length : close + 3;
      continue;
    }
    if (source.startsWith('<?', lt)) {
      const close = source.indexOf('?>', lt + 2);
      i = close < 0 ? length : close + 2;
      continue;
    }
    if (source.startsWith('<!', lt)) {
      // Skip DOCTYPE (including optional internal subset `[...]`) and other declarations.
      let pos = lt + 2, bracket = 0;
      while (pos < length) {
        const ch = source[pos]!;
        if (ch === '[') bracket++;
        else if (ch === ']' && bracket > 0) bracket--;
        else if (ch === '>' && bracket === 0) { pos++; break; }
        pos++;
      }
      i = pos;
      continue;
    }
    // Scan tag end respecting quoted attributes.
    let pos = lt + 1;
    let quote: string | undefined;
    while (pos < length) {
      const ch = source[pos]!;
      if (quote) { if (ch === quote) quote = undefined; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
      pos++;
    }
    if (pos >= length) break;
    const rawTag = source.slice(lt + 1, pos).trim();
    i = pos + 1;
    if (!rawTag) continue;
    if (rawTag.startsWith('/')) {
      const closeTag = localName(rawTag.slice(1).trim().split(/\s+/)[0] ?? '');
      for (let s = stack.length - 1; s >= 1; s--) {
        if (stack[s]!.tag === closeTag) { stack.length = s; break; }
      }
      continue;
    }
    const selfClosing = rawTag.endsWith('/');
    const body = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const space = body.search(/[\s/]/);
    const name = localName(space < 0 ? body : body.slice(0, space));
    if (!name || !/^[a-z][a-z0-9_-]*$/.test(name)) continue;
    const attrSource = space < 0 ? '' : body.slice(space);
    if (RAW_SKIP_TAGS.has(name)) {
      if (!selfClosing) {
        const endPattern = new RegExp(`</(?:[a-z0-9_-]+:)?${name}\\s*>`, 'i');
        const match = endPattern.exec(source.slice(i));
        i = match ? i + match.index + match[0].length : length;
      }
      continue;
    }
    const element: XmlElement = { kind: 'element', tag: name, attrs: attrSource ? parseAttributes(attrSource) : {}, children: [] };
    stack.at(-1)!.children.push(element);
    if (!selfClosing && !VOID_TAGS.has(name)) stack.push(element);
  }
  return root;
}

function findElements(node: XmlElement, tag: string): XmlElement[] {
  const matches: XmlElement[] = [];
  const visit = (current: XmlElement) => {
    for (const child of current.children) {
      if (child.kind !== 'element') continue;
      if (child.tag === tag) matches.push(child);
      visit(child);
    }
  };
  visit(node);
  return matches;
}

function findFirst(node: XmlElement, tag: string): XmlElement | undefined {
  for (const child of node.children) {
    if (child.kind !== 'element') continue;
    if (child.tag === tag) return child;
    const nested = findFirst(child, tag);
    if (nested) return nested;
  }
  return undefined;
}

function elementChildren(node: XmlElement): XmlElement[] {
  return node.children.filter((child): child is XmlElement => child.kind === 'element');
}

function plainText(node: XmlNode): string {
  if (node.kind === 'text') return node.text;
  if (node.tag === 'br') return '\n';
  return node.children.map(plainText).join('');
}

const MATH_SYMBOLS: Record<string, string> = {
  'α': '\\alpha', 'β': '\\beta', 'γ': '\\gamma', 'δ': '\\delta', 'ε': '\\epsilon', 'ϵ': '\\varepsilon',
  'ζ': '\\zeta', 'η': '\\eta', 'θ': '\\theta', 'ϑ': '\\vartheta', 'ι': '\\iota', 'κ': '\\kappa',
  'λ': '\\lambda', 'μ': '\\mu', 'ν': '\\nu', 'ξ': '\\xi', 'π': '\\pi', 'ρ': '\\rho', 'σ': '\\sigma',
  'τ': '\\tau', 'υ': '\\upsilon', 'φ': '\\phi', 'ϕ': '\\varphi', 'χ': '\\chi', 'ψ': '\\psi', 'ω': '\\omega',
  'Γ': '\\Gamma', 'Δ': '\\Delta', 'Θ': '\\Theta', 'Λ': '\\Lambda', 'Ξ': '\\Xi', 'Π': '\\Pi',
  'Σ': '\\Sigma', 'Υ': '\\Upsilon', 'Φ': '\\Phi', 'Ψ': '\\Psi', 'Ω': '\\Omega',
  '≤': '\\le', '≥': '\\ge', '≠': '\\ne', '≈': '\\approx', '≡': '\\equiv', '∼': '\\sim', '∝': '\\propto',
  '×': '\\times', '÷': '\\div', '·': '\\cdot', '⋅': '\\cdot', '±': '\\pm', '∓': '\\mp', '−': '-',
  '∞': '\\infty', '∑': '\\sum', '∏': '\\prod', '∫': '\\int', '∬': '\\iint', '∮': '\\oint',
  '∂': '\\partial', '∇': '\\nabla', '√': '\\sqrt', '→': '\\to', '←': '\\leftarrow', '↔': '\\leftrightarrow',
  '⇒': '\\Rightarrow', '⇐': '\\Leftarrow', '⇔': '\\Leftrightarrow', '↦': '\\mapsto',
  '∀': '\\forall', '∃': '\\exists', '∈': '\\in', '∉': '\\notin', '⊂': '\\subset', '⊃': '\\supset',
  '⊆': '\\subseteq', '⊇': '\\supseteq', '∪': '\\cup', '∩': '\\cap', '∅': '\\emptyset',
  '∧': '\\land', '∨': '\\lor', '¬': '\\neg', '⊥': '\\perp', '∥': '\\parallel', '∠': '\\angle',
  '…': '\\dots', '⋯': '\\cdots', '⋮': '\\vdots', '⋱': '\\ddots', 'ℝ': '\\mathbb{R}', 'ℕ': '\\mathbb{N}',
  'ℤ': '\\mathbb{Z}', 'ℚ': '\\mathbb{Q}', 'ℂ': '\\mathbb{C}', '𝔼': '\\mathbb{E}', 'ℙ': '\\mathbb{P}',
};

function mapMathSymbol(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (MATH_SYMBOLS[trimmed]) return `${MATH_SYMBOLS[trimmed]} `;
  let output = '';
  for (const ch of trimmed) output += MATH_SYMBOLS[ch] ? `${MATH_SYMBOLS[ch]} ` : ch;
  return output;
}

function cleanLatex(raw: string): string {
  return raw.trim()
    .replace(/^\$\$([\s\S]+)\$\$$/, '$1')
    .replace(/^\\\(([\s\S]+)\\\)$/, '$1')
    .replace(/^\\\[([\s\S]+)\\\]$/, '$1')
    .replace(/^\$([^$]+)\$$/, '$1')
    .trim();
}

function renderMathNode(node: XmlNode): string {
  if (node.kind === 'text') return mapMathSymbol(node.text);
  const kids = elementChildren(node);
  const render = (el: XmlElement | undefined) => el ? renderMathNode(el).trim() : '';
  switch (node.tag) {
    case 'semantics': {
      const tex = kids.find(child => child.tag === 'annotation' && /tex/i.test(child.attrs.encoding ?? ''));
      if (tex) { const cleaned = cleanLatex(plainText(tex)); if (cleaned) return cleaned; }
      const first = kids.find(child => child.tag !== 'annotation' && child.tag !== 'annotation-xml');
      return first ? renderMathNode(first) : '';
    }
    case 'annotation': case 'annotation-xml': return '';
    case 'mi': {
      const value = plainText(node).trim();
      if (!value) return '';
      if (MATH_SYMBOLS[value]) return `${MATH_SYMBOLS[value]} `;
      if (value.length > 1 && /^[a-zA-Z]+$/.test(value)) return `\\operatorname{${value}} `;
      return mapMathSymbol(value);
    }
    case 'mn': return plainText(node).trim();
    case 'mo': {
      const value = plainText(node).trim();
      if (!value) return '';
      if (value === '{') return '\\{';
      if (value === '}') return '\\}';
      return mapMathSymbol(value);
    }
    case 'mtext': {
      const value = plainText(node).replace(/\s+/g, ' ').trim();
      return value ? `\\text{${value.replace(/[{}]/g, '')}}` : '';
    }
    case 'mspace': return '\\,';
    case 'mfrac': return `\\frac{${render(kids[0])}}{${render(kids[1])}}`;
    case 'msqrt': return `\\sqrt{${kids.map(render).join(' ')}}`;
    case 'mroot': return `\\sqrt[${render(kids[1])}]{${render(kids[0])}}`;
    case 'msup': return `{${render(kids[0])}}^{${render(kids[1])}}`;
    case 'msub': return `{${render(kids[0])}}_{${render(kids[1])}}`;
    case 'msubsup': return `{${render(kids[0])}}_{${render(kids[1])}}^{${render(kids[2])}}`;
    case 'mover': {
      const base = render(kids[0]), over = plainText(kids[1] ?? { kind: 'text', text: '' }).trim();
      if (over === '^' || over === 'ˆ') return `\\hat{${base}}`;
      if (over === '~' || over === '˜') return `\\tilde{${base}}`;
      if (over === '¯' || over === '‾' || over === '-') return `\\bar{${base}}`;
      if (over === '→' || over === '⃗') return `\\vec{${base}}`;
      return `\\overset{${render(kids[1])}}{${base}}`;
    }
    case 'munder': {
      const base = render(kids[0]), under = render(kids[1]);
      return /^\\(?:sum|prod|int|lim|min|max|inf|sup|bigcup|bigcap)\b/.test(base) ? `${base}_{${under}}` : `\\underset{${under}}{${base}}`;
    }
    case 'munderover': return `${render(kids[0])}_{${render(kids[1])}}^{${render(kids[2])}}`;
    case 'mfenced': {
      const open = node.attrs.open ?? '(', close = node.attrs.close ?? ')';
      const sep = (node.attrs.separators ?? ',').trim()[0] ?? ',';
      const left = open === '{' ? '\\{' : open || '.';
      const right = close === '}' ? '\\}' : close || '.';
      return `\\left${left} ${kids.map(render).join(`${sep} `)} \\right${right}`;
    }
    case 'mtable': {
      const rows = kids.filter(child => child.tag === 'mtr' || child.tag === 'mlabeledtr')
        .map(row => elementChildren(row).filter(cell => cell.tag === 'mtd').map(render).join(' & '));
      return `\\begin{matrix}${rows.join(' \\\\ ')}\\end{matrix}`;
    }
    default:
      return node.children.map(renderMathNode).join(' ');
  }
}

/** Extracts LaTeX from an EPUB `<math>` element via TeX annotation, `alttext`, or Presentation MathML conversion. */
export function mathmlToLatex(math: XmlElement): string {
  const annotations = findElements(math, 'annotation');
  const tex = annotations.find(el => /tex/i.test(el.attrs.encoding ?? ''));
  if (tex) { const cleaned = cleanLatex(plainText(tex)); if (cleaned) return cleaned; }
  const alt = math.attrs.alttext?.trim();
  if (alt) { const cleaned = cleanLatex(alt); if (cleaned) return cleaned; }
  return renderMathNode(math).replace(/\s+/g, ' ').replace(/\s+([,.;:)])/g, '$1').replace(/(\()\s+/g, '$1').trim();
}

function normalizePath(path: string): string {
  let decoded = path.replace(/\\/g, '/').split('#')[0]!.split('?')[0]!;
  try { decoded = decodeURIComponent(decoded); } catch { /* Keep raw path if not percent-encoded. */ }
  const parts: string[] = [];
  for (const segment of decoded.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') { if (parts.length) parts.pop(); continue; }
    parts.push(segment);
  }
  return parts.join('/');
}

function resolveRelative(baseFile: string, target: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) return '';
  const dir = baseFile.includes('/') ? baseFile.slice(0, baseFile.lastIndexOf('/')) : '';
  return normalizePath(target.startsWith('/') ? target.slice(1) : dir ? `${dir}/${target}` : target);
}

const SAFE_IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;
const IMAGE_EXT_FROM_MIME: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
};

function safeExternalHref(href: string | undefined): string | undefined {
  if (!href) return undefined;
  const trimmed = href.trim();
  return /^(?:https?:\/\/|mailto:)/i.test(trimmed) ? trimmed : undefined;
}

/** The number of an `<ol>` item as its `type` shows it: `3.`, `c.`, `C.`, `iii.` or `III.`. */
function orderedMarker(value: number, type?: string): string {
  if ((type === 'a' || type === 'A') && value >= 1 && value <= 26) return `${String.fromCharCode(type.charCodeAt(0) + value - 1)}.`;
  if ((type === 'i' || type === 'I') && value >= 1 && value < 40) {
    const roman = 'x'.repeat(Math.floor(value / 10)) + ['', 'i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix'][value % 10]!;
    return `${type === 'I' ? roman.toUpperCase() : roman}.`;
  }
  return `${value}.`;
}

function cleanProse(text: string): string {
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/[ \t\r\n]+/g, ' ').trim();
}

function parseTableElement(table: XmlElement): string[][] | undefined {
  const rows = findElements(table, 'tr');
  if (!rows.length) return undefined;
  const grid: string[][] = [];
  const pending = new Map<string, string>();
  rows.forEach((row, r) => {
    const cells = grid[r] ??= [];
    let c = 0;
    for (const child of elementChildren(row)) {
      if (child.tag !== 'td' && child.tag !== 'th') continue;
      while (cells[c] !== undefined || pending.has(`${r}:${c}`)) {
        if (pending.has(`${r}:${c}`)) { cells[c] = pending.get(`${r}:${c}`)!; pending.delete(`${r}:${c}`); }
        c++;
      }
      const rowspan = Math.max(1, Math.min(50, Number(child.attrs.rowspan) || 1));
      const colspan = Math.max(1, Math.min(50, Number(child.attrs.colspan) || 1));
      const text = cleanProse(inlineText(child, () => {}));
      for (let dr = 0; dr < rowspan; dr++) for (let dc = 0; dc < colspan; dc++) {
        if (dr === 0) cells[c + dc] = text; else pending.set(`${r + dr}:${c + dc}`, text);
      }
      c += colspan;
    }
    for (const [key, text] of pending) {
      const [pr, pc] = key.split(':').map(Number);
      if (pr === r && cells[pc!] === undefined) { cells[pc!] = text; pending.delete(key); }
    }
  });
  const nonEmpty = grid.filter(row => row.some(cell => cell?.trim())).map(row => Array.from(row, cell => cell ?? ''));
  return nonEmpty.length ? nonEmpty : undefined;
}

function inlineText(node: XmlNode, onImage: (src: string) => void): string {
  if (node.kind === 'text') return node.text;
  switch (node.tag) {
    case 'br': return ' ';
    case 'img': {
      const src = node.attrs.src;
      if (src) onImage(src);
      return '';
    }
    case 'svg': {
      for (const img of findElements(node, 'image')) {
        const src = img.attrs.href || img.attrs['xlink:href'];
        if (src) onImage(src);
      }
      return '';
    }
    case 'math': {
      const latex = mathmlToLatex(node);
      return latex ? `$${latex}$` : '';
    }
    case 'code': case 'tt': case 'kbd': {
      const inner = cleanProse(plainText(node));
      return inner ? (inner.includes('`') ? inner : `\`${inner}\``) : '';
    }
    case 'strong': case 'b': {
      const inner = cleanProse(node.children.map(child => inlineText(child, onImage)).join(''));
      return inner ? `**${inner}**` : '';
    }
    case 'em': case 'i': {
      const inner = cleanProse(node.children.map(child => inlineText(child, onImage)).join(''));
      return inner ? `*${inner}*` : '';
    }
    case 'a': {
      const inner = cleanProse(node.children.map(child => inlineText(child, onImage)).join(''));
      const href = safeExternalHref(node.attrs.href);
      return href && inner && !inner.includes(']') ? `[${inner}](${href})` : inner;
    }
    default:
      return node.children.map(child => inlineText(child, onImage)).join('');
  }
}

const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'dd', 'details', 'div', 'dl', 'dt',
  'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header',
  'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul',
]);

function hasBlockChild(node: XmlElement): boolean {
  return node.children.some(child => child.kind === 'element' && (BLOCK_TAGS.has(child.tag) || (child.tag === 'math' && child.attrs.display === 'block')));
}

/**
 * Unwraps KaTeX/MathJax/Pandoc `<span>` wrappers when a container holds only a single `<math>` element
 * (with no surrounding prose), so display equations inside `<span class="katex-display">` become formula blocks.
 */
function soleMathElement(node: XmlElement): XmlElement | undefined {
  let current = node;
  for (let depth = 0; depth < 6; depth++) {
    if (current.children.some(child => child.kind === 'text' && child.text.trim().length > 0)) return undefined;
    const kids = elementChildren(current);
    if (kids.length !== 1) return undefined;
    const only = kids[0]!;
    if (only.tag === 'math') return only;
    if (only.tag === 'span') { current = only; continue; }
    return undefined;
  }
  return undefined;
}

function isFootnoteElement(el: XmlElement): boolean {
  const type = `${el.attrs['epub:type'] ?? ''} ${el.attrs.role ?? ''} ${el.attrs.class ?? ''}`.toLowerCase();
  return /\b(?:footnote|endnote|rearnote|doc-footnote|doc-endnote)\b/.test(type);
}

function isBibliographyElement(el: XmlElement): boolean {
  const type = `${el.attrs['epub:type'] ?? ''} ${el.attrs.role ?? ''} ${el.attrs.class ?? ''}`.toLowerCase();
  return /\b(?:bibliography|doc-bibliography|references)\b/.test(type);
}

function isCaptionElement(el: XmlElement): boolean {
  const cls = (el.attrs.class ?? '').toLowerCase();
  return el.tag === 'figcaption' || /\b(?:caption|figcaption|figure-caption|table-caption)\b/.test(cls);
}

export interface ParsedEpub {
  blocks: RawBlock[];
  assets: DocumentAsset[];
  chapters: DocumentChapter[];
  metadata: DocumentMetadata;
  warnings: string[];
}

interface TocEntry { title: string; level: number; href: string }

function parseNavToc(root: XmlElement, navPath: string): TocEntry[] {
  const navs = findElements(root, 'nav');
  const tocNav = navs.find(nav => /\btoc\b/i.test(`${nav.attrs['epub:type'] ?? ''} ${nav.attrs.role ?? ''}`)) ?? navs[0];
  if (!tocNav) return [];
  const entries: TocEntry[] = [];
  const walkList = (container: XmlElement, level: number) => {
    for (const child of elementChildren(container)) {
      if (child.tag === 'ol' || child.tag === 'ul') walkList(child, level);
      else if (child.tag === 'li') {
        const link = elementChildren(child).find(item => item.tag === 'a') ?? findFirst(child, 'a');
        const title = cleanProse(link ? plainText(link) : '');
        const href = link?.attrs.href ? resolveRelative(navPath, link.attrs.href) : '';
        if (title && href) entries.push({ title, level: Math.min(3, level), href });
        for (const sub of elementChildren(child)) {
          if (sub.tag === 'ol' || sub.tag === 'ul') walkList(sub, level + 1);
        }
      }
    }
  };
  walkList(tocNav, 1);
  return entries;
}

function parseNcxToc(root: XmlElement, ncxPath: string): TocEntry[] {
  const navMap = findFirst(root, 'navmap');
  if (!navMap) return [];
  const entries: TocEntry[] = [];
  const walkPoints = (container: XmlElement, level: number) => {
    for (const child of elementChildren(container)) {
      if (child.tag !== 'navpoint') continue;
      const label = findFirst(child, 'navlabel');
      const content = elementChildren(child).find(item => item.tag === 'content');
      const title = cleanProse(label ? plainText(label) : '');
      const href = content?.attrs.src ? resolveRelative(ncxPath, content.attrs.src) : '';
      if (title && href) entries.push({ title, level: Math.min(3, level), href });
      walkPoints(child, level + 1);
    }
  };
  walkPoints(navMap, 1);
  return entries;
}

/** Parses an EPUB 2/3 archive into structured blocks, chapters, metadata and image assets. */
export function parseEpub(input: Buffer, fallbackName: string): ParsedEpub {
  validateEpubArchive(input);
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(input, { filter: file => file.originalSize <= MAX_EPUB_ENTRY_BYTES });
  } catch {
    throw new ClientError('This EPUB archive could not be extracted.', 422);
  }
  const byPath = new Map<string, Uint8Array>();
  const byLower = new Map<string, Uint8Array>();
  for (const [name, bytes] of Object.entries(files)) {
    const norm = normalizePath(name);
    if (!norm) continue;
    byPath.set(norm, bytes);
    byLower.set(norm.toLowerCase(), bytes);
  }
  const readBytes = (path: string): Uint8Array | undefined => byPath.get(path) ?? byLower.get(path.toLowerCase());
  const readText = (path: string): string | undefined => {
    const bytes = readBytes(path);
    return bytes ? strFromU8(bytes) : undefined;
  };

  const containerXml = readText('META-INF/container.xml');
  if (!containerXml) throw new ClientError('EPUB is missing META-INF/container.xml', 422);
  const container = parseMarkup(containerXml);
  const rootfile = findFirst(container, 'rootfile');
  const opfPath = rootfile?.attrs['full-path'] ? normalizePath(rootfile.attrs['full-path']) : '';
  const opfXml = opfPath ? readText(opfPath) : undefined;
  if (!opfXml) throw new ClientError('EPUB package document (OPF) was not found', 422);

  const opf = parseMarkup(opfXml);
  const metaNode = findFirst(opf, 'metadata');
  const metadata: DocumentMetadata = {};
  if (metaNode) {
    const title = cleanProse(plainText(findFirst(metaNode, 'title') ?? { kind: 'text', text: '' }));
    const author = cleanProse(plainText(findFirst(metaNode, 'creator') ?? { kind: 'text', text: '' }));
    const language = cleanProse(plainText(findFirst(metaNode, 'language') ?? { kind: 'text', text: '' }));
    if (title) metadata.title = title.slice(0, 200);
    if (author) metadata.author = author.slice(0, 200);
    if (language) metadata.language = language.slice(0, 40);
  }

  interface ManifestItem { id: string; href: string; path: string; mediaType: string; properties: string }
  const manifest = new Map<string, ManifestItem>();
  const manifestByPath = new Map<string, ManifestItem>();
  const manifestNode = findFirst(opf, 'manifest');
  for (const item of manifestNode ? findElements(manifestNode, 'item') : []) {
    const id = item.attrs.id ?? '';
    const href = item.attrs.href ?? '';
    const path = resolveRelative(opfPath, href);
    if (!id || !path) continue;
    const entry: ManifestItem = { id, href, path, mediaType: (item.attrs['media-type'] ?? '').toLowerCase(), properties: (item.attrs.properties ?? '').toLowerCase() };
    manifest.set(id, entry);
    manifestByPath.set(path.toLowerCase(), entry);
  }

  // Extract assets on demand, deduplicated by archive path and restricted to safe raster image formats.
  const assets: DocumentAsset[] = [];
  const assetByPath = new Map<string, string>();
  let figureIndex = 0;
  const registerImage = (archivePath: string, prefix: 'figure' | 'cover' = 'figure'): string | undefined => {
    if (!archivePath) return undefined;
    const existing = assetByPath.get(archivePath.toLowerCase());
    if (existing) return existing;
    const bytes = readBytes(archivePath);
    if (!bytes?.length || bytes.length > MAX_IMAGE_BYTES) return undefined;
    const item = manifestByPath.get(archivePath.toLowerCase());
    const extMatch = SAFE_IMAGE_EXT.exec(archivePath);
    const extRaw = extMatch?.[1]?.toLowerCase() ?? IMAGE_EXT_FROM_MIME[item?.mediaType ?? ''];
    if (!extRaw) return undefined;
    const ext = extRaw === 'jpeg' ? 'jpg' : extRaw;
    const name = prefix === 'cover' ? `cover.${ext}` : `figure-${++figureIndex}.${ext}`;
    assets.push({ name, bytes: Buffer.from(bytes) });
    assetByPath.set(archivePath.toLowerCase(), name);
    return name;
  };

  // Cover image via EPUB 3 `properties="cover-image"` or EPUB 2 `<meta name="cover" content="id">`.
  let coverItem = [...manifest.values()].find(item => /\bcover-image\b/.test(item.properties));
  if (!coverItem && metaNode) {
    const coverMeta = findElements(metaNode, 'meta').find(el => (el.attrs.name ?? '').toLowerCase() === 'cover');
    if (coverMeta?.attrs.content) coverItem = manifest.get(coverMeta.attrs.content);
  }
  if (coverItem) {
    const coverAsset = registerImage(coverItem.path, 'cover');
    if (coverAsset) metadata.coverAsset = coverAsset;
  }

  // Table of Contents: prefer EPUB 3 nav, fallback to EPUB 2 NCX.
  const spineNode = findFirst(opf, 'spine');
  const navItem = [...manifest.values()].find(item => /\bnav\b/.test(item.properties));
  const ncxId = spineNode?.attrs.toc;
  const ncxItem = (ncxId ? manifest.get(ncxId) : undefined) ?? [...manifest.values()].find(item => item.mediaType === 'application/x-dtbncx+xml');
  let tocEntries: TocEntry[] = [];
  if (navItem) {
    const navXml = readText(navItem.path);
    if (navXml) tocEntries = parseNavToc(parseMarkup(navXml), navItem.path);
  }
  if (!tocEntries.length && ncxItem) {
    const ncxXml = readText(ncxItem.path);
    if (ncxXml) tocEntries = parseNcxToc(parseMarkup(ncxXml), ncxItem.path);
  }
  const tocByPath = new Map<string, TocEntry>();
  for (const entry of tocEntries) {
    const key = entry.href.toLowerCase();
    if (!tocByPath.has(key)) tocByPath.set(key, entry);
  }

  const spineRefs = spineNode ? findElements(spineNode, 'itemref') : [];
  if (!spineRefs.length) throw new ClientError('EPUB spine contains no readable chapters', 422);

  const blocks: RawBlock[] = [];
  const chapters: DocumentChapter[] = [];
  const warnings: string[] = [];

  for (const ref of spineRefs) {
    const idref = ref.attrs.idref ?? '';
    const item = manifest.get(idref);
    if (!item) continue;
    // Skip non-linear nav-only pages when real chapters exist.
    if (ref.attrs.linear === 'no' && spineRefs.length > 1) continue;
    if (navItem && item.path === navItem.path && spineRefs.length > 1 && !tocByPath.has(item.path.toLowerCase())) continue;
    const html = readText(item.path);
    if (!html) continue;

    const doc = parseMarkup(html);
    const body = findFirst(doc, 'body') ?? doc;
    const startBlock = blocks.length;

    const emitImage = (src: string) => {
      const resolved = resolveRelative(item.path, src);
      const asset = registerImage(resolved, 'figure');
      if (asset) blocks.push({ type: 'figure', text: '', asset });
    };

    let listLevel = 0;
    const walk = (container: XmlElement, inBibliography: boolean) => {
      let pendingInline = '';
      const flushInline = (type: BlockType = inBibliography ? 'reference' : 'paragraph') => {
        const text = cleanProse(pendingInline);
        if (text) blocks.push({ type, text });
        pendingInline = '';
      };

      for (const child of container.children) {
        if (child.kind === 'text') {
          pendingInline += child.text;
          continue;
        }
        const tag = child.tag;
        if (tag === 'head' || tag === 'nav') continue;

        if (/^h[1-6]$/.test(tag)) {
          flushInline();
          const imgs: string[] = [];
          const text = cleanProse(inlineText(child, src => imgs.push(src)));
          if (text) blocks.push({ type: 'heading', text, level: Number(tag[1]) });
          for (const src of imgs) emitImage(src);
          continue;
        }
        if (tag === 'pre') {
          flushInline();
          const text = plainText(child).replace(/\r\n/g, '\n').replace(/^\n+|\s+$/g, '');
          if (text) blocks.push({ type: 'code', text });
          continue;
        }
        if (tag === 'table') {
          flushInline();
          const rows = parseTableElement(child);
          if (rows) blocks.push({ type: 'table', text: formatTable(rows) });
          continue;
        }
        if (tag === 'math' && (child.attrs.display === 'block' || container.tag === 'body' || container.tag === 'section' || container.tag === 'div' || container.tag === 'figure')) {
          flushInline();
          const latex = mathmlToLatex(child);
          if (latex) blocks.push({ type: 'formula', text: latex });
          continue;
        }
        if (tag === 'figure') {
          flushInline();
          for (const itemChild of elementChildren(child)) {
            if (itemChild.tag === 'figcaption') {
              const caption = cleanProse(inlineText(itemChild, emitImage));
              if (caption) blocks.push({ type: 'caption', text: caption });
            } else if (itemChild.tag === 'math') {
              const latex = mathmlToLatex(itemChild);
              if (latex) blocks.push({ type: 'formula', text: latex });
            } else if (itemChild.tag === 'img') {
              if (itemChild.attrs.src) emitImage(itemChild.attrs.src);
            } else if (itemChild.tag === 'svg') {
              for (const img of findElements(itemChild, 'image')) {
                const src = img.attrs.href || img.attrs['xlink:href'];
                if (src) emitImage(src);
              }
            } else if (itemChild.tag === 'table') {
              const rows = parseTableElement(itemChild);
              if (rows) blocks.push({ type: 'table', text: formatTable(rows) });
            } else {
              walk(itemChild, inBibliography);
            }
          }
          continue;
        }
        if (tag === 'ul' || tag === 'ol') {
          flushInline();
          let counter = Math.max(1, Number(child.attrs.start) || 1);
          listLevel++;
          for (const li of elementChildren(child)) {
            if (li.tag !== 'li') continue;
            if (tag === 'ol' && /^\d+$/.test(li.attrs.value ?? '')) counter = Number(li.attrs.value);
            const marker = tag === 'ol' ? orderedMarker(counter++, child.attrs.type) : '•';
            const place = { marker, ...(listLevel > 1 ? { level: listLevel } : {}) };
            if (hasBlockChild(li)) {
              const before = blocks.length;
              walk(li, inBibliography);
              if (blocks.length > before && blocks[before]!.type === 'paragraph') {
                blocks[before] = { type: 'list', ...place, text: blocks[before]!.text };
              }
            } else {
              const imgs: string[] = [];
              const text = cleanProse(inlineText(li, src => imgs.push(src)));
              if (text) blocks.push({ type: inBibliography ? 'reference' : 'list', ...(inBibliography ? {} : place), text });
              for (const src of imgs) emitImage(src);
            }
          }
          listLevel--;
          continue;
        }
        if (tag === 'p' || tag === 'dt' || tag === 'dd') {
          flushInline();
          // A paragraph whose sole content is `<math>` (possibly inside a `<span>` wrapper) is a display equation.
          const math = soleMathElement(child);
          if (math) {
            const latex = mathmlToLatex(math);
            if (latex) blocks.push({ type: 'formula', text: latex });
            continue;
          }
          const imgs: string[] = [];
          const text = cleanProse(inlineText(child, src => imgs.push(src)));
          const blockType: BlockType = isFootnoteElement(child) ? 'footnote' : isCaptionElement(child) ? 'caption' : inBibliography ? 'reference' : 'paragraph';
          if (text) blocks.push({ type: blockType, text });
          for (const src of imgs) emitImage(src);
          continue;
        }
        if (tag === 'aside' && isFootnoteElement(child)) {
          flushInline();
          const text = cleanProse(inlineText(child, emitImage));
          if (text) blocks.push({ type: 'footnote', text });
          continue;
        }
        if (tag === 'figcaption') {
          flushInline();
          const text = cleanProse(inlineText(child, emitImage));
          if (text) blocks.push({ type: 'caption', text });
          continue;
        }
        if (tag === 'img') {
          flushInline();
          if (child.attrs.src) emitImage(child.attrs.src);
          continue;
        }
        if (tag === 'svg') {
          flushInline();
          for (const img of findElements(child, 'image')) {
            const src = img.attrs.href || img.attrs['xlink:href'];
            if (src) emitImage(src);
          }
          continue;
        }
        if (BLOCK_TAGS.has(tag)) {
          flushInline();
          const math = soleMathElement(child);
          if (math) {
            const latex = mathmlToLatex(math);
            if (latex) blocks.push({ type: 'formula', text: latex });
            continue;
          }
          const childBib = inBibliography || isBibliographyElement(child);
          if (hasBlockChild(child)) walk(child, childBib);
          else {
            const imgs: string[] = [];
            const text = cleanProse(inlineText(child, src => imgs.push(src)));
            const blockType: BlockType = isFootnoteElement(child) ? 'footnote' : isCaptionElement(child) ? 'caption' : childBib ? 'reference' : 'paragraph';
            if (text) blocks.push({ type: blockType, text });
            for (const src of imgs) emitImage(src);
          }
          continue;
        }
        // Inline element directly inside a container: accumulate as prose.
        pendingInline += inlineText(child, emitImage);
      }
      flushInline();
    };

    walk(body, isBibliographyElement(body));
    const endBlock = blocks.length;
    if (endBlock <= startBlock) continue;

    const toc = tocByPath.get(item.path.toLowerCase());
    const firstHeading = blocks.slice(startBlock, endBlock).find(block => block.type === 'heading')?.text;
    const title = (toc?.title || firstHeading || `Chapter ${chapters.length + 1}`).slice(0, 160);
    chapters.push({
      id: `ch-${chapters.length + 1}`,
      title,
      level: toc?.level ?? 1,
      startBlock,
      endBlock,
    });
  }

  if (!blocks.length) throw new ClientError('No readable text or chapters found in this EPUB.', 422);
  if (!metadata.title) metadata.title = fallbackName.replace(/\.epub$/i, '');
  if (!chapters.length) {
    chapters.push({ id: 'ch-1', title: metadata.title, level: 1, startBlock: 0, endBlock: blocks.length });
  }
  return { blocks, assets, chapters, metadata, warnings };
}
