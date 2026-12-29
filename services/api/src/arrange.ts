import type { DocumentBlock } from '@oit/core';

type Arrangeable = Omit<DocumentBlock, 'id'>;

/**
 * Publisher boilerplate printed around a paper: permission and copyright notices, serial
 * numbers, submission dates and the authors' postal details. None of it is part of the text
 * a reader came for, and it was translated and shown ahead of the title. Each pattern is
 * anchored to the opening words, so a paragraph that merely mentions copyright is kept.
 */
const NOTICES = [
  /^Permission to make digital or hard copies\b/i,
  /^Permission to copy without fee\b/i,
  /^Provided proper attribution is provided\b/i,
  /^Personal use of this material is permitted\b/i,
  /^Authorized licensed use limited to\b/i,
  /^This work is licensed under (?:a|the) Creative Commons\b/i,
  /^(?:©|\(c\)\s|Copyright\s+(?:©|\(c\)|\d{4}\b|held by\b))/i,
  /^Publication rights licensed to\b/i,
  /^Manuscript submitted to ACM\b/i,
  /^ACM (?:ISBN\s|\d{4}-\d{3}[\dX]\/)/i,
  /^\d{3}-\d-\d{3,5}-\d{3,5}-[\dX]\/\d{2}\/\$/i,
  /^Authors?[’']s?\s+(?:Contact Information|address(?:es)?)\s*:/i,
  /^(?:ACM|PVLDB) Reference Format\s*:\s*\S/i,
  /^Received\s+(?:\d{1,2}\s+)?[A-Z][a-z]+\s+(?:\d{1,2},\s*)?\d{4}\s*[;,.]\s*(?:revised|accepted)\b/i,
];
const REFERENCE_FORMAT = /^(?:ACM|PVLDB) Reference Format\s*:?\s*$/i;
/** A notice is a short block; anything longer that opens like one has real text run into it. */
const NOTICE_LENGTH = 1500;
const CONTACT = /^Authors?[’']/i;

/** Which blocks are publisher boilerplate rather than part of the paper. */
function noticeIndexes(blocks: readonly Arrangeable[]): Set<number> {
  const dropped = new Set<number>();
  blocks.forEach((block, index) => {
    if (!['paragraph', 'footnote', 'heading', 'list'].includes(block.type)) return;
    const text = block.text.replace(/\*\*/g, '').trim();
    if (REFERENCE_FORMAT.test(text)) {
      // The heading introduces one paragraph: how to cite this very paper.
      dropped.add(index);
      if (blocks[index + 1]?.type === 'paragraph') dropped.add(index + 1);
    } else if (block.type !== 'heading' && (text.length <= NOTICE_LENGTH || CONTACT.test(text)) && NOTICES.some(pattern => pattern.test(text))) dropped.add(index);
  });
  return dropped;
}

const NUMBER = String.raw`[A-Z]?\d+(?:\.\d+)*`;
const FLOAT_LABEL = new RegExp(String.raw`^(?:\*\*)?(?:(Fig(?:ure|\.)?|图|圖)|(Table|表))\s*(${NUMBER})(?![\d])`, 'i');
/** `Figure 3`, `Figs. 2 and 3`, `Tables 1–4`, and `Table $2 ^ { 3 }$` where a footnote mark was read as math. */
const MENTION = new RegExp(String.raw`(?<![A-Za-z])(?:(Fig(?:ure)?s?\.?|图|圖)|(Tables?|Tab\.|表))[\s~$^{]*(${NUMBER}(?:[a-z]\b)?(?:\s*(?:,\s*and|,|and|&|to|–|—|-)\s*${NUMBER}(?:[a-z]\b)?)*)`, 'g');

const label = (text: string) => {
  const match = FLOAT_LABEL.exec(text.trim());
  return match ? `${match[1] ? 'figure' : 'table'} ${match[3]!.toUpperCase()}` : undefined;
};

/** Wording that presents a figure (`Figure 11 shows`, `as shown in Table 7`) rather than mentioning it in passing. */
const PRESENTED_AFTER = /^[\s})$]*(?:shows?|presents?|illustrates?|depicts?|lists?|gives?|summari[sz]es?|reports?|compares?|provides?|demonstrates?|displays?|describes?|examines?|analy[sz]es?|outlines?|reveals?|categori[sz]es?|classif(?:y|ies)|details?|highlights?|visuali[sz]es?|contains?|counts?|plots?|covers?)\b/;
const PRESENTED_BEFORE = /\b(?:shown|presented|illustrated|depicted|listed|given|summari[sz]ed|reported|compared|provided|plotted|displayed|described|outlined)\s+in\s+$/;

/**
 * Every figure and table a paragraph refers to, by the labels `label()` gives their captions,
 * and whether the paragraph presents it.
 */
function mentions(text: string): Map<string, boolean> {
  const found = new Map<string, boolean>();
  for (const match of text.matchAll(MENTION)) {
    const presented = PRESENTED_AFTER.test(text.slice(match.index + match[0].length)) || PRESENTED_BEFORE.test(text.slice(Math.max(0, match.index - 40), match.index));
    const add = (name: string) => found.set(name, presented || !!found.get(name));
    const kind = match[1] ? 'figure' : 'table';
    const numbers = match[3]!.split(/\s*(,\s*and|,|and|&|to|–|—|-)\s*/).map(part => part.replace(/(\d)[a-z]$/, '$1').toUpperCase());
    for (let index = 0; index < numbers.length; index += 2) {
      add(`${kind} ${numbers[index]}`);
      const from = Number(numbers[index]), to = Number(numbers[index + 2]);
      if (/^(?:TO|–|—|-)$/.test(numbers[index + 1] ?? '') && to > from && to - from <= 20) for (let n = from + 1; n < to; n++) add(`${kind} ${n}`);
    }
  }
  return found;
}

interface Float<T> { blocks: T[]; label?: string; page?: number }

/** Splits a run of neighbouring figures, tables and captions into one group per numbered figure or table. */
function floatGroups<T extends Arrangeable>(run: readonly T[]): Float<T>[] {
  const groups: Float<T>[] = [];
  let current: Float<T> = { blocks: [] };
  const isAsset = (block: T | undefined) => block?.type === 'figure' || block?.type === 'table';
  const close = () => { if (current.blocks.length) groups.push(current); current = { blocks: [] }; };
  run.forEach((block, index) => {
    const name = block.type === 'caption' ? label(block.text) : undefined;
    const filled = current.blocks.some(isAsset);
    if (name) {
      // A caption names what stands before it, unless that already has a name or, for a table, the next block is its body.
      const below = filled && !current.label && !(name.startsWith('table') && run[index + 1]?.type === 'table');
      if (!below) close();
      current.blocks.push(block); current.label = name;
      if (below) close();
      return;
    }
    if (isAsset(block) && current.label && filled) close();
    // A note after a finished figure belongs to that figure.
    if (!isAsset(block) && !current.blocks.length && groups.length) groups.at(-1)!.blocks.push(block);
    else current.blocks.push(block);
  });
  close();
  for (const group of groups) group.page = group.blocks.find(isAsset)?.page ?? group.blocks[0]!.page;
  return groups;
}

const FINISHED = /[.!?。！？]["'”’)\]]*$/;

/** Whether `next` completes what `block` says, so nothing may be put between the two. */
function runsOn(block: Arrangeable, next: Arrangeable | undefined): boolean {
  if (!next) return false;
  if (next.type === 'list') return block.type === 'list' || /[:：]$/.test(block.text.trim());
  if (next.type === 'formula' || next.type === 'code') return block.type === 'formula' || !FINISHED.test(block.text.trim());
  return block.type === 'formula' && next.type === 'paragraph' && /^\p{Ll}/u.test(next.text.trim());
}

/**
 * Turns page order into reading order. A PDF sets figures and tables wherever a page has room,
 * often a page away from the text about them and in the middle of an unrelated paragraph or
 * list. Each numbered one moves to right after the paragraph that first presents it, or else
 * first mentions it, looking on nearby pages only, so an appendix table named in the introduction stays in the appendix.
 * One that nothing nearby refers to stays where it was printed. Publisher notices are removed.
 */
export function arrangeBlocks<T extends Arrangeable>(input: readonly T[]): T[] {
  const notices = noticeIndexes(input);
  const blocks = input.filter((_, index) => !notices.has(index));
  // `body` is the running text; `floats` remembers after which body block each group was printed.
  const body: T[] = [];
  const floats: Array<Float<T> & { after: number }> = [];
  for (let index = 0; index < blocks.length;) {
    if (!['figure', 'table', 'caption'].includes(blocks[index]!.type)) { body.push(blocks[index++]!); continue; }
    let end = index + 1;
    while (end < blocks.length && ['figure', 'table', 'caption', 'footnote'].includes(blocks[end]!.type)) end++;
    for (const group of floatGroups(blocks.slice(index, end))) floats.push({ ...group, after: body.length - 1 });
    index = end;
  }
  if (!floats.length) return body;

  const referring = body.map(block => block.type === 'paragraph' || block.type === 'list' ? mentions(block.text) : undefined);
  // Distance in pages of text: pages holding only figures do not separate a figure from its text.
  const textPages = [...new Set(body.flatMap(block => block.page === undefined ? [] : [block.page]))].sort((a, b) => a - b);
  const rank = (page: number | undefined) => page === undefined ? 0 : textPages.filter(candidate => candidate <= page).length;
  const placed = new Map<number, T[]>();
  for (const float of floats) {
    let at = float.after;
    if (float.label) {
      const near = referring.flatMap((names, index) => {
        const presented = names?.get(float.label!), distance = Math.abs(rank(body[index]!.page) - rank(float.page));
        return presented === undefined || distance > 2 ? [] : [{ index, presented, distance }];
      });
      const anchor = near.find(mention => mention.presented) ?? near.find(mention => mention.distance <= 1) ?? near[0];
      if (anchor) {
        at = anchor.index;
        while (runsOn(body[at]!, body[at + 1])) at++;
      }
    }
    placed.set(at, [...(placed.get(at) ?? []), ...float.blocks]);
  }
  return [...(placed.get(-1) ?? []), ...body.flatMap((block, index) => [block, ...(placed.get(index) ?? [])])];
}
