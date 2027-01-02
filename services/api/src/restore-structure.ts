import { readFile } from 'node:fs/promises';
import type { DocumentBlock, SourceDocument } from '@oit/core';
import { ListDepth, bulletGlyph, bulletItem, listItem } from './list-marker.ts';
import type { MineruService } from './mineru.ts';
import type { PdfHead, PdfMark, PdfStructure } from './pdf-structure.ts';
import { breakLines, markType, repairWords, type PdfRun } from './pdf-type.ts';
import type { Store } from './store.ts';

/**
 * Gives a PDF read by an earlier version what the importer now recovers: bullets and their levels, emphasis,
 * inline code, mended letters and framed passages. Saved blocks have no place on the page, so all of it is
 * found by its words. Blocks keep their ids, and with them their translations.
 */
export function restoreStructure(document: SourceDocument, structure: PdfStructure, units: Array<Record<string, string>> = [], newId: () => string = () => crypto.randomUUID()): { document: SourceDocument; units: Array<Record<string, string>>; changed: string[]; added: string[] } {
  const key = (text: string) => [...text.toLowerCase()].filter(character => /[\p{L}\p{N}]/u.test(character)).join('');
  const translated = units.map(own => ({ ...own })), changed: string[] = [], added: string[] = [];
  const pages = <T extends { page: number }>(items: T[] = []) => { const map = new Map<number, T[]>(); for (const item of items) map.set(item.page + 1, [...map.get(item.page + 1) ?? [], item]); return map; };
  const marks = pages(structure.marks), runs = pages(structure.runs), frames = pages(structure.frames);
  const depth = new ListDepth(0.015);
  // Each bullet goes to the block that opens with its words; of several, to the one whose neighbours open with the bullets next to it.
  const opening = (mark: PdfMark | undefined, block: DocumentBlock | undefined) => { const wanted = key(mark?.text ?? ''); return wanted.length >= 3 && Boolean(block) && key(block!.text).startsWith(wanted); };
  const bullets = new Map<string, PdfMark>();
  for (const [page, own] of marks) {
    own.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
    const here = document.blocks.filter(block => block.page === page && block.text.trim());
    for (const [index, mark] of [...own].entries()) {
      const all = [...marks.get(page)!], fit = here.flatMap((block, place) => ['paragraph', 'list'].includes(block.type) && !bullets.has(block.id) && opening(mark, block)
        ? [{ block, score: Number(opening(own[index + 1], here[place + 1])) + Number(place > 0 && bullets.has(here[place - 1]!.id)) }] : []);
      const best = fit.sort((a, b) => b.score - a.score)[0];
      if (best) { bullets.set(best.block.id, mark); marks.set(page, all.filter(other => other !== mark)); }
    }
  }
  const at: number[] = [], blocks: DocumentBlock[] = [];
  // Headings at the top of a page that were taken for running heads: nothing saved near that page has their words.
  const saved = new Map<number, string>();
  for (const block of document.blocks) if (block.page !== undefined) saved.set(block.page, (saved.get(block.page) ?? '') + key(block.text));
  const missing = new Map<number, PdfHead>();
  for (const head of structure.heads) {
    const wanted = key(head.text);
    // Words of a figure or a formula, or a line of text set in another type, stand there too.
    const titled = /^[\p{Lu}\p{N}“"][\p{L}\p{M}\p{N}\s:,.&/()'’“”"?!–—-]*[\p{L}\p{N})”"?!]$/u.test(head.text) && head.text.length <= 90 && head.box[2] - head.box[0] < 0.8;
    const first = document.blocks.find(block => block.page === head.page + 1);
    if (titled && ['paragraph', 'list', 'heading'].includes(first?.type ?? '') && wanted.length >= 4 && head.box[1] < 0.13 && saved.has(head.page + 1) && ![0, 1, 2].some(offset => saved.get(head.page + offset)?.includes(wanted.slice(0, 30)))) missing.set(head.page + 1, head);
  }
  for (const block of document.blocks) {
    at.push(blocks.length);
    const page = block.page, head = page === undefined ? undefined : missing.get(page);
    if (head) {
      const id = newId(); added.push(id); missing.delete(page!);
      blocks.push({ id, type: 'heading', level: 2, text: head.text, page });
    }
    if (page === undefined || !block.text.trim()) { blocks.push(block); if (block.type !== 'formula') depth.reset(); continue; }
    let parts: DocumentBlock[] = [block];
    if (block.type === 'paragraph' || block.type === 'list') {
      const first = bullets.get(block.id);
      if (first) {
        const level = depth.next(first.box[0], Infinity);
        parts = [{ ...block, type: 'list', marker: block.type === 'list' && block.marker ? block.marker : bulletGlyph(first.marker), text: bulletItem(block.text)?.text ?? block.text, ...(level > 1 ? { level } : {}) }];
      } else if (block.type === 'paragraph') depth.reset();
      // Items that were run together, on this page or going over to the next.
      for (const mark of [...marks.get(page) ?? [], ...marks.get(page + 1) ?? []]) {
        const tail = parts.at(-1)!, wanted = key(mark.text);
        if (mark.drawn || wanted.length < 20) continue;
        const starts = [...tail.text.matchAll(/(?<=\s)\S/g)].filter(match => key(tail.text.slice(match.index, match.index + 200)).startsWith(wanted));
        if (starts.length !== 1 || listItem(tail.text.slice(0, starts[0]!.index).split(/\s+/).at(-2) ?? '')) continue;
        const own = marks.get(mark.page + 1)!; own.splice(own.indexOf(mark), 1);
        parts[parts.length - 1] = { ...tail, text: tail.text.slice(0, starts[0]!.index).trimEnd() };
        const id = newId(); added.push(id);
        parts.push({ id, type: 'list', marker: bulletGlyph(mark.marker), text: tail.text.slice(starts[0]!.index), page: mark.page + 1 });
      }
    } else depth.reset();
    if (!['code', 'formula', 'table', 'figure'].includes(block.type)) parts = parts.map(part => {
      const near = [...runs.get(page) ?? [], ...runs.get(page + 1) ?? []], left = [...near];
      const styles = ['paragraph', 'list', 'footnote'].includes(part.type) && part.text.length >= (page > 1 ? 40 : 200);
      let text = markType(part.text, left, styles);
      const placed = near.filter(run => !left.includes(run));
      for (const list of [runs.get(page), runs.get(page + 1)]) if (list) for (const run of placed) if (list.includes(run)) list.splice(list.indexOf(run), 1);
      for (const own of translated) if (own[part.id] !== undefined) own[part.id] = sameSymbols(part.text, own[part.id]!, placed);
      const index = (frames.get(page) ?? []).findIndex(frame => { const start = key(plainText(part.text)).slice(0, 14); return start.length > 5 && key(frame.lines.map(line => line.text).join('')).includes(start); });
      if (index >= 0 && part.type === 'paragraph') text = breakLines(text, frames.get(page)![index]!.lines);
      return { ...part, text, ...(index >= 0 ? { box: (page - 1) * 100 + index + 1 } : {}) };
    });
    parts = parts.map(part => ({ ...part, text: ['code', 'formula'].includes(part.type) ? part.text : repairWords(part.text, [...structure.words?.[page - 1] ?? [], ...structure.words?.[page] ?? []]) }));
    if (parts.length > 1 || JSON.stringify(parts[0]) !== JSON.stringify(block)) changed.push(block.id);
    blocks.push(...parts);
  }
  at.push(blocks.length);
  const warnings = document.warnings;
  return {
    document: { ...document, blocks, warnings, ...(document.chapters ? { chapters: document.chapters.map(chapter => ({ ...chapter, title: repairWords(chapter.title, Object.values(structure.words ?? {}).flat()), startBlock: at[chapter.startBlock]!, endBlock: at[chapter.endBlock]! })) } : {}) },
    units: translated, changed, added,
  };
}

const plainText = (text: string) => text.replace(/\$[^$\n]+\$/g, ' ');

/** Symbols a translation copied as the broken font gave them, as in its source. */
function sameSymbols(source: string, translation: string, runs: PdfRun[]): string {
  for (const run of runs) {
    const shown = run.text.replace(/\s/g, '');
    if (run.kind !== 'math' || !shown || /[\p{L}\p{N}"']/u.test(shown)) continue;
    const pattern = new RegExp([...shown].join('[ \\t]*'), 'gu');
    const outside = (text: string) => [...text.replace(/\$[^$\n]+\$/g, match => ' '.repeat(match.length)).matchAll(pattern)];
    const here = outside(translation);
    if (here.length && here.length <= outside(source).length) translation = `${translation.slice(0, here[0]!.index)}$${run.tex}$${translation.slice(here[0]!.index + here[0]![0].length)}`;
  }
  return translation;
}

/** Repairs a saved PDF in its library in one step, or tells what that would change. Undefined if it cannot be done. */
export async function restoreStructureIn(store: Store, mineru: MineruService, id: string, dryRun = false): Promise<{ changed: number; added: string[]; lists: number; headings: number } | undefined> {
  const record = await store.load(id);
  if (!record || record.document.format !== 'pdf' || record.document.parsing || record.document.chapters?.some(chapter => chapter.parsed === false)) return undefined;
  const structure = await mineru.structure(await readFile(store.sourcePath(id)), Array.from({ length: record.document.pageCount ?? 0 }, (_, page) => page));
  if (!structure) return undefined;
  const languages = Object.keys(record.translations);
  const result = restoreStructure(record.document, structure, languages.map(language => record.translations[language]!.units));
  if (!dryRun) await store.save({ document: result.document, translations: Object.fromEntries(languages.map((language, index) => [language, { ...record.translations[language]!, units: result.units[index]! }])) });
  const count = (type: string) => result.document.blocks.filter(block => block.type === type).length - record.document.blocks.filter(block => block.type === type).length;
  return { changed: result.changed.length, added: result.document.blocks.filter(block => result.added.includes(block.id)).map(block => `${block.page}: ${block.text.slice(0, 60)}`), lists: count('list'), headings: count('heading') };
}
