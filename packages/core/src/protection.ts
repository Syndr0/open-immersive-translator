import { emphasisPairs, type TextRange } from './document.ts';

const PROTECTED = /\[\[OIT_(?:OPEN|CLOSE|KEEP)_\d+\]\]|```[\s\S]*?```|`[^`\n]+`|\$\$[\s\S]*?\$\$|\$[^$\n]+\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|https?:\/\/[^\s<>"']+/g;
const TOKEN = /⟪OIT_\d+⟫/g;

export interface ProtectedText { text: string; values: string[] }

/** Whether a protected value is a bold or italic mark: no other value is stars alone. */
export const isEmphasis = (value: string) => value === '*' || value === '**';

/**
 * Replaces code, math, links, extension markers and the Markdown stars that make bold and
 * italic with ⟪OIT_N⟫ tokens a provider returns unchanged. Bare stars do not survive machine
 * translation: `**Ashish Vaswani**∗` came back as `**Ashish Vaswani******`.
 */
export function protect(text: string): ProtectedText {
  if (text.match(TOKEN)) throw new Error('Source contains reserved translation tokens');
  const literals: TextRange[] = [...text.matchAll(PROTECTED)].map(match => ({ start: match.index, end: match.index + match[0].length }));
  // A pair with either mark inside code, math or a link stays part of that literal.
  const outside = (mark: TextRange) => literals.every(literal => mark.end <= literal.start || literal.end <= mark.start);
  const marks = emphasisPairs(text).filter(pair => pair.every(outside)).flat();
  const values: string[] = [];
  let encoded = '', last = 0;
  for (const { start, end } of [...literals, ...marks].sort((a, b) => a.start - b.start)) {
    encoded += `${text.slice(last, start)}⟪OIT_${values.push(text.slice(start, end)) - 1}⟫`;
    last = end;
  }
  return { text: encoded + text.slice(last), values };
}

export function restore(text: string, protectedText: ProtectedText): string {
  const seen = new Map<string, number>();
  for (const token of text.match(TOKEN) ?? []) seen.set(token, (seen.get(token) ?? 0) + 1);
  if (seen.size !== protectedText.values.length || protectedText.values.some((_, i) => seen.get(`⟪OIT_${i}⟫`) !== 1)) {
    throw new Error('Provider changed or omitted a protected math/code/link token');
  }
  return tidyEmphasis(text, protectedText.values).replace(TOKEN, token => protectedText.values[Number(token.slice(5, -1))]!);
}

/**
 * Markdown shows `** bold **` and `****` as stars, so a translator that leaves a space inside
 * bold or italic, or moves every word out of it, would bring the stars back. Marks pair up in
 * the order they return, as a reader pairs them; a space moves outside its pair, and a pair
 * left empty is dropped.
 */
function tidyEmphasis(text: string, values: readonly string[]): string {
  // Text at even indexes, tokens at odd ones.
  const pieces = text.split(/(⟪OIT_\d+⟫)/);
  const marks = new Map<string, number[]>();
  for (let at = 1; at < pieces.length; at += 2) {
    const value = values[Number(pieces[at]!.slice(5, -1))]!;
    if (isEmphasis(value)) marks.set(value, [...(marks.get(value) ?? []), at]);
  }
  const pairs = [...marks.values()].flatMap(ats => ats.flatMap((at, i) => i % 2 ? [] : [[at, ats[i + 1]!] as const]));
  if (!pairs.length) return text;
  // Right to left, so a space after `***` leaves both opening marks.
  for (const at of pairs.map(([open]) => open).sort((a, b) => b - a)) {
    const space = /^\s+/.exec(pieces[at + 1]!)?.[0];
    if (!space) continue;
    pieces[at + 1] = pieces[at + 1]!.slice(space.length);
    if ((at > 1 || pieces[0]) && !/\s$/.test(pieces[at - 1]!)) pieces[at - 1] += space;
  }
  for (const at of pairs.map(([, close]) => close).sort((a, b) => a - b)) {
    const space = /\s+$/.exec(pieces[at - 1]!)?.[0];
    if (!space) continue;
    pieces[at - 1] = pieces[at - 1]!.slice(0, -space.length);
    if ((at < pieces.length - 2 || pieces[at + 1]) && !/^\s/.test(pieces[at + 1]!)) pieces[at + 1] = space + pieces[at + 1];
  }
  // Inner pairs empty first, so repeat until nothing changes.
  for (let dropped = true; dropped;) {
    dropped = false;
    for (const [open, close] of pairs) {
      if (!pieces[open] || pieces.slice(open + 1, close).some(Boolean)) continue;
      pieces[open] = pieces[close] = '';
      dropped = true;
    }
  }
  return pieces.join('');
}

/** Split at natural boundaries, never through a protected identity or surrogate pair. */
export function splitText(text: string, maximum = 3500): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > maximum) {
    let cut = maximum;
    const window = rest.slice(0, maximum);
    const natural = Math.max(window.lastIndexOf('\n'), window.lastIndexOf('. '), window.lastIndexOf(' '));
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
