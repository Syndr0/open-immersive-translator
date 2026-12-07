import { emphasisPairs, starRuns, type TextRange } from './document.ts';

const PROTECTED = /\[\[OIT_(?:OPEN|CLOSE|KEEP)_\d+\]\]|```[\s\S]*?```|`[^`\n]+`|\$\$[\s\S]*?\$\$|\$[^$\n]+\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|https?:\/\/[^\s<>"']+/g;
const TOKEN = /⟪OIT_\d+⟫/g;
const tokenId = (token: string) => Number(token.slice(5, -1));

export interface ProtectedText {
  text: string;
  values: string[];
  /** The token ids of each bold or italic pair, opening then closing. */
  pairs: Array<[number, number]>;
}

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
  const inside = (mark: TextRange) => {
    let low = 0, high = literals.length;
    while (low < high) { const middle = (low + high) >> 1; if (literals[middle]!.end <= mark.start) low = middle + 1; else high = middle; }
    return low < literals.length && literals[low]!.start < mark.end;
  };
  const marks = text.includes('*') ? emphasisPairs(text).filter(pair => !pair.some(inside)) : [];
  const spans: Array<TextRange & { pair?: number; side?: 0 | 1 }> = [...literals, ...marks.flatMap(([open, close], pair) => [{ ...open, pair, side: 0 as const }, { ...close, pair, side: 1 as const }])];
  spans.sort((a, b) => a.start - b.start);
  const values: string[] = [], pairs = marks.map((): [number, number] => [0, 0]);
  let encoded = '', last = 0;
  for (const span of spans) {
    const id = values.push(text.slice(span.start, span.end)) - 1;
    if (span.pair !== undefined) pairs[span.pair]![span.side!] = id;
    encoded += `${text.slice(last, span.start)}⟪OIT_${id}⟫`;
    last = span.end;
  }
  return { text: encoded + text.slice(last), values, pairs };
}

/** The tokens a provider must return exactly once, sorted: all but bold and italic marks. */
export function requiredTokens(text: string, values: readonly string[]): string[] {
  return (text.match(TOKEN) ?? []).filter(token => !isEmphasis(values[tokenId(token)] ?? '')).sort();
}

/**
 * Puts the protected values back. Code, math, links and extension markers must each come back
 * exactly once. A provider may drop or repeat bold and italic; such a pair loses its formatting,
 * never the translation.
 */
export function restore(text: string, protectedText: ProtectedText): string {
  const { values, pairs } = protectedText;
  const counts = new Map<number, number>();
  for (const token of text.match(TOKEN) ?? []) counts.set(tokenId(token), (counts.get(tokenId(token)) ?? 0) + 1);
  if ([...counts.keys()].some(id => id >= values.length) || values.some((value, id) => !isEmphasis(value) && counts.get(id) !== 1)) {
    throw new Error('Provider changed or omitted a protected math/code/link token');
  }
  return emphasize(text, values, pairs.filter(pair => pair.every(id => counts.get(id) === 1)));
}

/**
 * Restores a translation whose bold and italic pairs each came back once, so that every mark
 * left shows as formatting. Marks take the roles they had in the source, each kind in the order
 * the marks came back, so nested pairs stay nested and swapped ones still pair up. A space just
 * inside a pair moves outside it, a pair left empty is dropped, and two spans of one kind that
 * now touch become one; otherwise Markdown would show `** x **`, `****` or `*a**b*` as stars. A
 * mark the reader would still show as a star, as in `称为*注意力*机制`, is dropped.
 */
function emphasize(text: string, values: readonly string[], pairs: ReadonlyArray<readonly [number, number]>): string {
  // Text at even indexes, tokens at odd ones.
  const pieces = text.split(/(⟪OIT_\d+⟫)/);
  const kept = new Set(pairs.flat());
  const valueAt = (at: number) => values[tokenId(pieces[at]!)]!;
  const marks: number[] = [];
  for (let at = 1; at < pieces.length; at += 2) {
    if (!isEmphasis(valueAt(at))) continue;
    if (kept.has(tokenId(pieces[at]!))) marks.push(at); else pieces[at] = '';
  }
  const opens = new Map<number, boolean>(), partner = new Map<number, number>();
  for (const kind of ['*', '**']) {
    const roles: Array<[number, boolean]> = [];
    for (const [open, close] of pairs) if (values[open] === kind) roles.push([open, true], [close, false]);
    roles.sort((a, b) => a[0] - b[0]);
    const stack: number[] = [];
    marks.filter(at => valueAt(at) === kind).forEach((at, index) => {
      const role = roles[index]![1];
      opens.set(at, role);
      if (role) stack.push(at);
      else { const open = stack.pop()!; partner.set(open, at); partner.set(at, open); }
    });
  }
  // Spaces move outside their pair, openings right to left so `*** x` keeps both marks together.
  let lead = 0, tail = pieces.length - 1;
  while (lead < pieces.length && !pieces[lead]) lead++;
  while (tail >= 0 && !pieces[tail]) tail--;
  for (const at of [...marks].reverse()) {
    const space = opens.get(at) && /^\s+/.exec(pieces[at + 1]!)?.[0];
    if (!space) continue;
    pieces[at + 1] = pieces[at + 1]!.slice(space.length);
    if (lead < at && !/\s$/.test(pieces[at - 1]!)) pieces[at - 1] += space;
  }
  for (const at of marks) {
    const space = !opens.get(at) && /\s+$/.exec(pieces[at - 1]!)?.[0];
    if (!space) continue;
    pieces[at - 1] = pieces[at - 1]!.slice(0, -space.length);
    if (tail > at && !/^\s/.test(pieces[at + 1]!)) pieces[at + 1] = space + pieces[at + 1];
  }
  // An empty pair is dropped, inner pairs first; a pair that stays is content for the pairs around it.
  let content = 0;
  const since = new Map<number, number>();
  pieces.forEach((piece, at) => {
    if (!piece) return;
    if (!partner.has(at)) content++;
    else if (opens.get(at)) since.set(at, content);
    else if (since.get(partner.get(at)!) === content) pieces[at] = pieces[partner.get(at)!] = '';
    else content++;
  });
  // Two spans of one kind that now touch become one.
  let previous = -1;
  for (const at of marks) {
    if (!pieces[at]) continue;
    if (previous >= 0 && !opens.get(previous) && opens.get(at) && valueAt(previous) === valueAt(at) && !pieces.slice(previous + 1, at).some(Boolean)) {
      const first = partner.get(previous)!, last = partner.get(at)!;
      pieces[previous] = pieces[at] = '';
      partner.set(first, last); partner.set(last, first);
      previous = -1;
    } else previous = at;
  }
  // A mark the reader would show as a star is dropped, until every mark left is formatting.
  for (let round = 0; ; round++) {
    let output = '';
    const starts = new Map<number, number>(), ours = new Set<number>();
    pieces.forEach((piece, at) => {
      if (at % 2 === 0 || !piece) { output += piece; return; }
      const value = valueAt(at);
      if (isEmphasis(value)) { starts.set(at, output.length); for (let i = 0; i < value.length; i++) ours.add(output.length + i); }
      output += value;
    });
    if (!starts.size) return output;
    // Stars in a run are interchangeable: a run is right when it formats at least as many stars as are ours.
    const formatted = new Set<number>();
    for (const run of starRuns(output)) {
      let count = 0;
      for (let i = run.start; i < run.start + run.length; i++) if (ours.has(i)) count++;
      if (count <= run.formatting) for (let i = run.start; i < run.start + run.length; i++) formatted.add(i);
    }
    const literal = [...starts].filter(([at, start]) => !formatted.has(start) || !formatted.has(start + valueAt(at).length - 1)).map(([at]) => at);
    if (!literal.length) return output;
    for (const at of round < 2 ? literal : starts.keys()) pieces[at] = '';
  }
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
