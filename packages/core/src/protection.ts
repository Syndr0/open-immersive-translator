/**
 * Inline math between dollar signs, not a pair of dollar amounts: "cost \$3.08 for A and \$1.06 for B" is prose,
 * and shielding what lies between would leave it untranslated. As in splitMath, a formula has no space just inside
 * its dollars and no digit after them; one that breaks this must hold LaTeX. An escaped pair is math only around LaTeX.
 */
const INLINE_MATH = [
  /\\\$(?!\s)[^$\n]*?\\[A-Za-z][^$\n]*?(?<!\s)\\\$/,
  /(?<![\\$])\$(?!\s)[^$\n]+?(?<![\s\\])\$(?!\d)/,
  /(?<!\\)\$[^$\n]*(?:\\[A-Za-z]|[_^]\s*\{)[^$\n]*(?<!\\)\$/,
].map(pattern => pattern.source).join('|');
const PROTECTED = new RegExp([
  /\[\[OIT_(?:OPEN|CLOSE|KEEP)_\d+\]\]|```[\s\S]*?```|`[^`\n]+`|\$\$[\s\S]*?\$\$/.source,
  INLINE_MATH,
  /\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|https?:\/\/[^\s<>"']+/.source,
].join('|'), 'g');
const TOKEN = /⟪OIT_\d+⟫/g;

export interface ProtectedText { text: string; values: string[] }

export interface PeeledText { prefix: string; core: string; suffix: string }

const OUTER_WRAPPER = /^\[\[OIT_OPEN_(\d+)\]\]([\s\S]*)\[\[OIT_CLOSE_(\d+)\]\]$/;

/**
 * Peels outer whitespace and outermost matched `[[OIT_OPEN_k]]...[[OIT_CLOSE_k]]`
 * wrappers that enclose the entire segment. Reattaching `prefix + translated + suffix`
 * is lossless, avoids sending redundant markers to the model, and lets identical text
 * inside different wrapper tags (e.g. `<a>` vs `<strong>` vs plain text) share one cache key.
 */
export function peelInlineWrappers(text: string): PeeledText {
  let prefix = '';
  let suffix = '';
  let core = text;
  while (core.length) {
    const lead = core.match(/^\s+/)?.[0] ?? '';
    const trail = core.slice(lead.length).match(/\s+$/)?.[0] ?? '';
    if (lead || trail) {
      prefix += lead;
      suffix = trail + suffix;
      core = core.slice(lead.length, core.length - trail.length);
      continue;
    }
    const match = core.match(OUTER_WRAPPER);
    if (!match || match[1] !== match[3]) break;
    const id = match[1]!;
    const inner = match[2]!;
    // Only peel when OPEN_id stays open for the entire inner span (never closed earlier).
    if (inner.includes(`[[OIT_CLOSE_${id}]]`)) break;
    prefix += `[[OIT_OPEN_${id}]]`;
    suffix = `[[OIT_CLOSE_${id}]]` + suffix;
    core = inner;
  }
  return { prefix, core, suffix };
}

export function protect(text: string): ProtectedText {
  if (text.match(TOKEN)) throw new Error('Source contains reserved translation tokens');
  const values: string[] = [];
  return { text: text.replace(PROTECTED, value => {
    const id = values.push(value) - 1;
    return `⟪OIT_${id}⟫`;
  }), values };
}

/**
 * Whether the text holds several dollar signs that are not all math. Translations of such text cached before
 * amounts were told apart from formulas may have English left between two amounts.
 */
export function mixesDollarAmounts(text: string): boolean {
  return (text.match(/\$/g)?.length ?? 0) > 1 && text.replace(PROTECTED, '').includes('$');
}

export function restore(text: string, protectedText: ProtectedText): string {
  const seen = new Map<string, number>();
  for (const token of text.match(TOKEN) ?? []) seen.set(token, (seen.get(token) ?? 0) + 1);
  if (seen.size !== protectedText.values.length || protectedText.values.some((_, i) => seen.get(`⟪OIT_${i}⟫`) !== 1)) {
    throw new Error('Provider changed or omitted a protected math/code/link token');
  }
  return text.replace(TOKEN, (token, offset: number, whole: string) => {
    const value = protectedText.values[Number(token.slice(5, -1))]!;
    const nextMatch = whole.slice(offset + token.length).match(/^⟪OIT_(\d+)⟫/);
    if (nextMatch) {
      const next = protectedText.values[Number(nextMatch[1])]!;
      if ((value.endsWith('$') && next.startsWith('$')) || (value.endsWith('`') && next.startsWith('`'))) {
        return `${value} `;
      }
    }
    return value;
  });
}

const SENTENCE_ENDS = ['. ', '? ', '! ', '; ', '.\n', '。', '！', '？', '；'];

/**
 * Split at natural boundaries, never through a protected identity or surrogate pair. A part
 * ends with a sentence when one ends past the middle of the budget, so each part is
 * translated as whole sentences; otherwise it ends at a line break or a space.
 */
export function splitText(text: string, maximum = 3500): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > maximum) {
    let cut = maximum;
    const window = rest.slice(0, maximum);
    const sentence = Math.max(...SENTENCE_ENDS.map(mark => { const at = window.lastIndexOf(mark); return at < 0 ? -1 : at + mark.length - 1; }));
    const natural = sentence > maximum / 2 ? sentence : Math.max(window.lastIndexOf('\n'), window.lastIndexOf(' '));
    if (natural > maximum / 2) cut = natural + 1;
    const open = rest.lastIndexOf('⟪', cut - 1), close = rest.lastIndexOf('⟫', cut - 1);
    if (open > close) cut = open;
    if (cut === 0) throw new Error('Protected token exceeds translation budget');
    if (/^[\uDC00-\uDFFF]$/.test(rest[cut] ?? '')) cut--;
    parts.push(rest.slice(0, cut)); rest = rest.slice(cut);
  }
  if (rest) parts.push(rest);
  return parts.length ? parts : [''];
}
