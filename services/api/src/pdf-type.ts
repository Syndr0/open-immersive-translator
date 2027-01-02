import { listItem } from './list-marker.ts';

/**
 * What a PDF shows by its type and MinerU's plain text does not: italic and bold words, inline code,
 * letters a broken font table turns into other characters, and the lines of a framed algorithm.
 * Everything is matched by the words around it, so a passage that cannot be placed stays as it was.
 */

/** A stretch of text set apart by its type, with the letters before and after it; `tex` is what a stretch of math stands for. */
export interface PdfRun { page: number; kind: 'em' | 'strong' | 'code' | 'math'; text: string; tex?: string; before: string; after: string }
/** A line of a framed passage: its text, its indent in ems, and how far across the frame it reaches. */
export interface PdfLine { text: string; indent: number; end: number }

const HIDDEN = /\$\$[\s\S]*?\$\$|(?<![\\$])\$(?!\$)[^$\n]+\$|`[^`\n]*`|\]\([^()\s]*(?:\([^()\s]*\)[^()\s]*)*\)|https?:\/\/[^\s<>"']+|<[^>]*>/g;
const LETTER = /[\p{L}\p{N}]/u;
/** The letters and digits of a text outside its math, code and link addresses, with where each stands. */
function letters(text: string): { plain: string; at: number[] } {
  const hidden = text.replace(HIDDEN, match => ' '.repeat(match.length));
  let plain = '';
  const at: number[] = [];
  for (let index = 0; index < hidden.length;) {
    const character = String.fromCodePoint(hidden.codePointAt(index)!);
    if (LETTER.test(character)) { const lower = character.toLowerCase(); plain += lower; for (let i = 0; i < lower.length; i++) at.push(index); }
    index += character.length;
  }
  return { plain, at };
}

const only = (text: string) => [...text.toLowerCase()].filter(character => LETTER.test(character)).join('');
const suffix = (a: string, b: string) => { let n = 0; while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++; return n; };
const prefix = (a: string, b: string) => { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; return n; };

/** How well the letters around [from, to) of `plain` are those around the run; 0 if not enough of them are. */
function fits(run: PdfRun, plain: string, from: number, to: number): number {
  const before = suffix(plain.slice(Math.max(0, from - 24), from), only(run.before)), after = prefix(plain.slice(to, to + 24), only(run.after));
  // The start and the end of a block are as good as a match: the page goes on with another block there.
  const left = before >= 6 || before === from, right = after >= 6 || after === plain.length - to;
  return left && right || (left || right) && (to - from >= 10 || Math.max(before, after) >= 12) ? before + after + 1 : 0;
}

function best(run: PdfRun, plain: string, places: Array<[from: number, to: number]>): number {
  const scores = places.map(([from, to]) => fits(run, plain, from, to)), top = Math.max(0, ...scores);
  return top && scores.indexOf(top) === scores.lastIndexOf(top) ? scores.indexOf(top) : -1;
}

/** Puts a stretch of math back as `$…$`; undefined if its place cannot be told. */
function withMath(text: string, run: PdfRun): string | undefined {
  const { plain, at } = letters(text), index = (position: number) => { let n = 0; while (n < at.length && at[n]! < position) n++; return n; };
  const shown = [...run.text.replace(/\s/g, '')];
  if (!shown.length) {
    // The character was left out altogether: it stood between the two words it is found between.
    const places = at.flatMap((_, i): Array<[number, number]> => i && suffix(plain.slice(0, i), only(run.before)) >= 6 && prefix(plain.slice(i), only(run.after)) >= 6 ? [[i, i]] : []);
    if (places.length !== 1) return undefined;
    const from = at[places[0]![0] - 1]! + 1, gap = text.slice(from, at[places[0]![0]]);
    if (/[$`*_]/.test(gap)) return undefined;
    const brackets = /\(\s*\)/.exec(gap);
    if (brackets) return `${text.slice(0, from + brackets.index)}($${run.tex}$)${text.slice(from + brackets.index + brackets[0].length)}`;
    const space = gap.search(/\s/) + 1;
    return space ? `${text.slice(0, from + space)}$${run.tex}$${text.slice(from + space).replace(/^\s+(?=[\p{L}\p{N}(])/u, ' ').replace(/^\s+(?=[,.;:)])/, '').replace(/^(?=[\p{L}\p{N}(])/u, ' ')}` : undefined;
  }
  const hidden = text.replace(HIDDEN, match => '\n'.repeat(match.length));
  const pattern = new RegExp(shown.map(character => character.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[ \\t]*'), 'gu');
  const found = [...hidden.matchAll(pattern)].map(match => [match.index, match.index + match[0].length] as const)
    .filter(([from, to]) => !LETTER.test(shown[0]!) || !/[\p{L}\p{N}'’\\]/u.test(`${text[from - 1] ?? ' '}${text[to] ?? ' '}`));
  const chosen = best(run, plain, found.map(([from, to]) => [index(from), index(to)]));
  if (chosen < 0) return undefined;
  const [from, to] = found[chosen]!;
  return `${text.slice(0, from)}$${run.tex}$${text.slice(to)}`;
}

/** Labels the reader and the importers tell a block by, and set in their own way: a mark would hide them. */
const LABEL = /^(?:abstract|keywords?|index\s+terms|(?:figure|fig\.|table)\s*[A-Z]?\d)/i;

/** Marks a stretch of text as Markdown does; undefined if its place cannot be told, or if it is marked already. */
function withStyle(text: string, run: PdfRun): string | undefined {
  const { plain, at } = letters(text), wanted = only(run.text);
  if (wanted.length < 2 || wanted.length >= plain.length * 0.85) return undefined;
  const places: Array<[number, number]> = [];
  for (let i = plain.indexOf(wanted); i >= 0; i = plain.indexOf(wanted, i + 1)) places.push([i, i + wanted.length]);
  const chosen = best(run, plain, places);
  if (chosen < 0) return undefined;
  let from = at[places[chosen]![0]]!, to = at[places[chosen]![1] - 1]! + 1;
  if (/[\p{L}\p{N}]/u.test(`${text[from - 1] ?? ' '}${text[to] ?? ' '}`)) return undefined;
  if (!letters(text.slice(0, from)).plain && (LABEL.test(text.slice(from)) || listItem(text))) return undefined;
  if (run.kind === 'code') {
    // Code starts and ends with whatever is set in its type, brackets and quotes included.
    for (const character of [.../^[^\p{L}\p{N}]*/u.exec(run.text)![0].replace(/\s/g, '')].reverse()) { if (text[from - 1] !== character) break; from--; if (text[from - 1] === '\\') from--; }
    for (const character of /[^\p{L}\p{N}]*$/u.exec(run.text)![0].replace(/\s/g, '')) { const next = text[to] === '\\' ? to + 1 : to; if (text[next] !== character) break; to = next + 1; }
  }
  const inner = text.slice(from, to), around = `${text[from - 1] ?? ''}${text[to] ?? ''}`;
  if (/[*_`]/.test(around) || /[*`\n]/.test(inner) || run.kind === 'code' && (/[$⟪]/.test(inner) || inner.length > 80)) return undefined;
  if (run.kind === 'code') return `${text.slice(0, from)}\`${inner.replace(/\\([!-/:-@[-`{-~])/g, '$1')}\`${text.slice(to)}`;
  const mark = run.kind === 'strong' ? '**' : '*';
  return `${text.slice(0, from)}${mark}${inner}${mark}${text.slice(to)}`;
}

/** Words whose letters a broken font table changed or dropped (`di↵erent`, `eciency`), as they are printed. */
export function repairWords(text: string, words: ReadonlyArray<readonly [seen: string, word: string]>): string {
  if (!words.length) return text;
  const known = new Map(words), pattern = new RegExp(`(?<![\\p{L}\\p{N}\\\\])(?:${[...known.keys()].sort((a, b) => b.length - a.length).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{N}])`, 'gu');
  let result = '', last = 0;
  for (const match of [...text.matchAll(HIDDEN), undefined]) {
    // A word cut otherwise than on the page still has the arrow such a font gives for its ff.
    result += text.slice(last, match?.index).replace(pattern, word => known.get(word)!).replace(/(?<=\p{L})↵|↵(?=\p{L})/gu, 'ff') + (match?.[0] ?? '');
    last = match ? match.index + match[0].length : text.length;
  }
  return result;
}

/** Marks what the type of the PDF sets apart in a text; the runs that found their place are taken out of `runs`. Without `styles` only symbols are put back. */
export function markType(text: string, runs: PdfRun[], styles = true): string {
  // Math first: a letter that is a symbol is no longer in the way of the words around it.
  for (const math of styles ? [true, false] : [true]) {
    for (let i = 0; i < runs.length;) {
      const run = runs[i]!;
      const marked = (run.kind === 'math') !== math ? undefined : math ? withMath(text, run) : withStyle(text, run);
      if (marked === undefined) i++;
      else { text = marked; runs.splice(i, 1); }
    }
  }
  return text;
}

/** Letters and digits with their places, of math too, without its commands (`\operatorname { m a x }` is `max`). */
function allLetters(text: string): { plain: string; at: number[] } {
  const bare = text.replace(/\\[A-Za-z]+/g, match => ' '.repeat(match.length));
  let plain = '';
  const at: number[] = [];
  for (let i = 0; i < bare.length; i++) if (/[\p{L}\p{N}]/u.test(bare[i]!)) { plain += bare[i]!.toLowerCase()[0]; at.push(i); }
  return { plain, at };
}

/** An algorithm as its frame shows it: MinerU runs its lines together. Prose that fills its lines stays one paragraph. */
export function breakLines(text: string, lines: PdfLine[]): string {
  const short = lines.slice(0, -1).filter(line => line.end < 0.85).length;
  if (text.includes('\n') || lines.length < 5 || short < 0.4 * (lines.length - 1)) return text;
  const { plain: a, at } = allLetters(text), rows = lines.map(line => only(line.text)), b = rows.join('');
  if (!a || !b || a.length * b.length > 25_000_000) return text;
  // The longest common subsequence pairs the letters of the text with those of the page.
  const width = b.length + 1, table = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
  }
  if (table[0]! < 0.7 * Math.min(a.length, b.length)) return text;
  const pair = new Int32Array(b.length).fill(-1);
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) { pair[j] = i; i++; j++; } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) i++; else j++;
  }
  const math = [...text.matchAll(/(?<![\\$])\$(?!\$)[^$\n]+\$/g)].map(match => [match.index, match.index + match[0].length] as const);
  const left = Math.min(...lines.map(line => line.indent)), breaks: Array<[at: number, indent: number]> = [];
  let start = 0, previous = 0;
  rows.forEach((row, index) => {
    const first = pair.slice(start, start + Math.min(row.length, 4)).find(i => i >= 0);
    start += row.length;
    if (!index || first === undefined) return;
    let place = at[first]!;
    const inside = math.find(([from, to]) => place > from && place < to);
    // A formula two lines share cannot be cut.
    if (inside) { if (inside[0] < previous) return; place = inside[0]; } else while (place > previous && /[^\s\p{L}\p{N}$]/u.test(text[place - 1]!)) place--;
    if (place <= previous) return;
    breaks.push([place, Math.round((lines[index]!.indent - left) / 1.5)]);
    previous = place;
  });
  if (breaks.length < 0.5 * (lines.length - 1)) return text;
  let result = '', last = 0;
  for (const [place, indent] of breaks) { result += `${text.slice(last, place).trimEnd()}\n${'\u2003'.repeat(Math.min(6, Math.max(0, indent)))}`; last = place; }
  result += text.slice(last);
  // Lines that mostly go on in mid-sentence, with no indent of their own, are prose set narrow beside a figure, not steps.
  const broken = result.split('\n'), indent = (line: string) => /^\u2003*/.exec(line)![0].length;
  const running = broken.slice(1).filter((line, index) => /^\u2003*\p{Ll}/u.test(line) && /[\p{L}\p{N}]$/u.test(broken[index]!) && indent(line) === indent(broken[index]!)).length;
  return running > 0.4 * (broken.length - 1) ? text : result;
}
