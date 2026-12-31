import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import type { Provider, Segment, TranslationJob } from '@oit/core';
import { createApp } from '../src/app.ts';
import { MineruService } from '../src/mineru.ts';
import { bookMineru, longOutlinedPdf, type FakeRead } from './book-fixture.ts';

const PAGES = 48, CHAPTERS = 6, CHAPTER_PAGES = PAGES / CHAPTERS;
/** Each paragraph names its chapter and page, `c3 p17`, so a call tells which chapter it is for. */
const chapterOf = (segment: Segment) => Number(/c(\d+) p/.exec(segment.text)![1]);
const rangeOf = (chapter: number) => `${(chapter - 1) * CHAPTER_PAGES + 1}-${chapter * CHAPTER_PAGES}`;
const json = (body: unknown) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const until = async (done: () => unknown | Promise<unknown>, what: string) => {
  for (let attempt = 0; attempt < 600; attempt++) { if (await done()) return; await delay(5); }
  throw new Error(`Never happened: ${what}`);
};
const gate = () => { let open!: () => void; const opened = new Promise<void>(resolve => { open = resolve; }); return { open, opened }; };

/** A book of six chapters of eight pages, none of them read yet, with stand-ins for MinerU and the translation service. */
async function book(options: {
  read?: (part: FakeRead) => Promise<void>;
  translate?: (segments: Segment[], signal: AbortSignal, context?: string) => Promise<void>;
  provider?: Partial<Provider>;
  /** The paragraphs on a page of a chapter; one by default. */
  page?: (chapter: number, page: number) => string[];
}) {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-pipeline-`);
  const mineru = await bookMineru(PAGES, page => {
    const chapter = Math.ceil(page / CHAPTER_PAGES);
    return (options.page?.(chapter, page) ?? [`Paragraph c${chapter} p${page} ends here.`]).map(content => ({ type: 'text', content }));
  }, options.read);
  const calls: Segment[][] = [];
  const provider: Provider = {
    kind: 'fixture', model: 'test', configured: true, concurrency: 2, batch: { maxSegments: 4, maxCharacters: 4000 }, ...options.provider,
    async translate(segments, _source, target, signal, context) {
      calls.push(segments);
      await options.translate?.(segments, signal, context);
      return segments.map(({ id, text }) => ({ id, text: `[${target}] ${text}` }));
    },
  };
  const api = await createApp({ dataDir, provider, env: { PARSER: 'mineru', MINERU_URL: mineru.url, MINERU_RETRY_MS: '10', MINERU_PYTHON: `${dataDir}/no-python` } });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const pdf = longOutlinedPdf(PAGES, Array.from({ length: CHAPTERS }, (_, index) => ({ title: `Chapter ${index + 1}`, page: index * CHAPTER_PAGES + 1 })));
  const { document } = await (await fetch(`${base}/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'book.pdf' }, body: new Uint8Array(pdf) })).json();
  assert.equal(document.chapters.length, CHAPTERS);
  assert.ok(document.chapters.every((chapter: { parsed: boolean }) => chapter.parsed === false));
  const id = document.id as string;
  const start = async (body: object = {}): Promise<TranslationJob> => {
    const { jobId } = await (await fetch(`${base}/documents/${id}/translate`, json({ targetLanguage: 'fr', resume: true, ...body }))).json();
    // The live job object, so progress can be watched without missing a step.
    return api.jobs.get(jobId)!;
  };
  return {
    api, base, id, calls, parts: mineru.parts, start,
    open: (chapter: number) => fetch(`${base}/documents/${id}?targetLanguage=fr&chapterId=ch-${chapter}`),
    ended: (job: TranslationJob) => until(() => job.status !== 'queued' && job.status !== 'running', 'the job ends'),
    units: async () => (await api.store.load(id))?.translations.fr?.units ?? {},
    async stop() {
      await api.close(); server.closeAllConnections(); server.close(); await mineru.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

test('a book is translated while its later chapters are still being read, and progress only goes forward', async () => {
  const last = gate();
  const { calls, parts, start, ended, units, api, id, stop } = await book({ read: async part => { if (part.range === rangeOf(CHAPTERS)) await last.opened; } });
  try {
    const job = await start();
    let progress = 0;
    const watch = setInterval(() => { assert.ok(job.progress! >= progress, 'progress never goes back'); progress = job.progress!; }, 1);
    // Every chapter but the last is translated before the last one is read.
    await until(() => new Set(calls.flat().map(chapterOf)).size === CHAPTERS - 1, 'five chapters are translated');
    await until(async () => Object.keys(await units()).length === PAGES - CHAPTER_PAGES, 'they are saved');
    assert.equal(job.status, 'running');
    assert.ok(job.progress! > 0.5 && job.progress! <= 0.9, `the unread chapter counts too: ${job.progress}`);
    last.open();
    await ended(job);
    clearInterval(watch);
    assert.equal(job.status, 'completed');
    assert.deepEqual([job.completed, job.total, job.progress], [PAGES, PAGES, 1]);
    assert.deepEqual(parts.map(part => part.range).sort(), Array.from({ length: CHAPTERS }, (_, index) => rangeOf(index + 1)).sort(), 'every page is read once');
    assert.equal(new Set(calls.flat().map(segment => segment.text)).size, calls.flat().length, 'nothing is sent twice');
    // However the chapters arrived, the book keeps its order.
    const { document } = (await api.store.load(id))!;
    assert.deepEqual(document.blocks.map(block => block.page), Array.from({ length: PAGES }, (_, index) => index + 1));
  } finally { last.open(); await stop(); }
});

test('reading does not wait for translating, and chapters are translated side by side', async () => {
  const held = gate();
  const { calls, api, id, start, ended, stop } = await book({ provider: { concurrency: 4 }, translate: () => held.opened });
  try {
    const job = await start();
    // Not one translation has come back, and the whole book is read.
    await until(async () => (await api.store.load(id))!.document.chapters!.every(chapter => chapter.parsed), 'every chapter is read');
    assert.equal(job.completed, 0);
    await until(() => calls.length === 4, 'four calls are under way');
    assert.ok(new Set(calls.flat().map(chapterOf)).size >= 2, 'they are for more than one chapter');
    held.open();
    await ended(job);
    assert.equal(job.status, 'completed');
    assert.equal(job.completed, PAGES);
  } finally { held.open(); await stop(); }
});

test('MinerU is asked for two parts at a time, and a chapter someone opens goes ahead of the rest', async () => {
  let reading = 0, most = 0;
  const held = gate();
  const { base, id, parts, start, ended, stop } = await book({ read: async () => { most = Math.max(most, ++reading); await held.opened; await delay(2); reading--; } });
  try {
    const job = await start();
    await until(() => parts.length === 2, 'two parts are asked for');
    await delay(30);
    assert.deepEqual(parts.map(part => part.range), [rangeOf(1), rangeOf(2)]);
    const opened = fetch(`${base}/documents/${id}/chapters/ch-5/parse?targetLanguage=fr`, { method: 'POST' });
    await delay(30);
    held.open();
    assert.equal((await opened).status, 200);
    await ended(job);
    assert.equal(job.status, 'completed');
    assert.equal(parts[2]!.range, rangeOf(5));
    assert.equal(parts.length, CHAPTERS, 'the chapter is read once for both');
    assert.equal(most, 2);
  } finally { held.open(); await stop(); }
});

test('a paper added while a book is translated is read before the rest of the book', async () => {
  const turns: Array<() => void> = [];
  let held = false;
  const { base, parts, start, stop } = await book({ read: part => held || part.name === 'book.pdf' ? new Promise<void>(resolve => turns.push(resolve)) : Promise.resolve() });
  try {
    await start();
    await until(() => turns.length === 2, 'the book is being read');
    const adding = fetch(`${base}/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'paper.pdf' }, body: new Uint8Array(longOutlinedPdf(24, [])) });
    await delay(50);
    // The first part of the paper takes the first free turn. Its next two are asked for once it is read, and then go first too.
    held = true;
    for (let count = 3; count <= 7; count++) {
      turns.shift()!();
      await until(() => parts.length === count, 'a turn is free');
      await delay(50);
    }
    assert.deepEqual(parts.map(part => part.name), ['book.pdf', 'book.pdf', 'paper.pdf', 'book.pdf', 'book.pdf', 'paper.pdf', 'paper.pdf']);
    void adding.catch(() => {});
  } finally { held = false; for (const turn of turns) turn(); await stop(); }
});

test('the chapter opened last goes before one opened earlier', async () => {
  const turns: Array<() => void> = [];
  const { base, id, parts, stop } = await book({ read: () => new Promise<void>(resolve => turns.push(resolve)) });
  const parse = (chapter: number) => fetch(`${base}/documents/${id}/chapters/ch-${chapter}/parse?targetLanguage=fr`, { method: 'POST' });
  try {
    const reads = [parse(1), parse(2)];
    await until(() => parts.length === 2, 'two chapters are being read');
    reads.push(parse(3));
    await delay(20);
    reads.push(parse(4));
    await delay(20);
    turns.shift()!();
    await until(() => parts.length === 3, 'a turn is free');
    assert.equal(parts[2]!.range, rangeOf(4));
    const finish = setInterval(() => turns.shift()?.(), 2);
    assert.ok((await Promise.all(reads)).every(response => response.status === 200));
    clearInterval(finish);
  } finally { for (const turn of turns) turn(); await stop(); }
});

test('a short failure of MinerU costs a book none of its chapters', async () => {
  let down = false, failed = 0;
  const { api, id, parts, start, ended, stop } = await book({ read: async () => { await delay(2); if (parts.length > 1 && failed < 5) down = true; if (down) { if (++failed >= 5) down = false; throw new Error('busy'); } } });
  try {
    const job = await start();
    await ended(job);
    assert.equal(job.status, 'completed');
    assert.ok(failed >= 5, `${failed} parts failed`);
    const { document } = (await api.store.load(id))!;
    assert.deepEqual(document.warnings.filter(warning => /text layer/.test(warning)), []);
    assert.equal(document.blocks.length, PAGES);
  } finally { await stop(); }
});

test('the chapter on screen is read and translated first, also when the reader turns to another one', async () => {
  const turns: Array<() => void> = [];
  const { calls, parts, api, id, start, ended, open, stop } = await book({
    provider: { concurrency: 1 },
    read: async part => { if (part.range !== rangeOf(4)) await delay(150); },
    translate: () => new Promise(resolve => { turns.push(resolve); }),
  });
  try {
    await open(4);
    const job = await start();
    await until(() => turns.length === 1, 'the first call');
    assert.equal(parts[0]!.range, rangeOf(4));
    assert.deepEqual([...new Set(calls[0]!.map(chapterOf))], [4]);
    const read = async () => (await api.store.load(id))!.document.chapters!.every(chapter => chapter.parsed);
    await until(read, 'the whole book is read');
    await open(6);
    await delay(20);
    turns.shift()!();
    await until(() => calls.length === 2, 'the second call');
    assert.deepEqual([...new Set(calls[1]!.map(chapterOf))], [6]);
    while (job.status === 'running') { turns.shift()?.(); await delay(1); }
    await ended(job);
    assert.equal(job.status, 'completed');
    // After it, what was left of the chapter opened before, then the rest of the book in its order.
    assert.deepEqual(calls.slice(3).flat().map(chapterOf), [...Array(4).fill(4), ...[1, 2, 3, 5].flatMap(chapter => Array(8).fill(chapter))]);
  } finally { for (const turn of turns) turn(); await stop(); }
});

test('a CLI gets full batches: what a chapter leaves over goes out with the next one', async () => {
  const { calls, start, ended, stop } = await book({
    provider: { kind: 'antigravity', batch: { maxSegments: 12, maxCharacters: 12_000 } }, read: () => delay(10),
    // A line with no words is never sent, so it takes no room in a batch either.
    page: (chapter, page) => [`Paragraph c${chapter} p${page} ends here.`, `${page} / 48 = ${page * 2}%`],
  });
  try {
    const job = await start();
    await ended(job);
    assert.equal(job.status, 'completed');
    // Six chapters of eight blocks would be six calls if each went out by itself.
    assert.deepEqual(calls.map(call => call.length), [12, 12, 12, 12]);
  } finally { await stop(); }
});

test('a CLI is not kept from the end of the chapter on screen, however short, by the reading of the next one', async () => {
  const held = gate();
  const { calls, start, ended, open, units, stop } = await book({
    provider: { kind: 'antigravity', batch: { maxSegments: 40, maxCharacters: 12_000 } },
    read: async part => { if (part.range !== rangeOf(2)) await held.opened; },
  });
  try {
    await open(2);
    const job = await start();
    await until(async () => Object.keys(await units()).length === CHAPTER_PAGES, 'the chapter is translated');
    assert.equal(calls.length, 1);
    held.open();
    await ended(job);
    assert.equal(job.status, 'completed');
    assert.equal(calls.flat().length, PAGES);
  } finally { held.open(); await stop(); }
});

test('stopping keeps what was done and stops the reading; going on skips it', async () => {
  let paused = true;
  const held = gate();
  const { calls, parts, api, id, start, ended, units, base, stop } = await book({
    read: async part => { if (paused && part.start > 3 * CHAPTER_PAGES) await held.opened; },
    translate: async segments => { if (paused && segments.some(segment => chapterOf(segment) === 3)) await held.opened; },
  });
  try {
    const job = await start();
    await until(async () => Object.keys(await units()).length === 2 * CHAPTER_PAGES, 'two chapters are saved');
    await until(async () => parts.length >= 5 && (await api.store.load(id))!.document.chapters![2]!.parsed, 'the third is read and later ones are being read');
    await fetch(`${base}/jobs/${job.id}/cancel`, json({}));
    assert.equal(job.status, 'cancelled');
    await until(() => parts.filter(part => part.start > 3 * CHAPTER_PAGES).every(part => part.cancelled), 'MinerU is told to stop');
    const asked = parts.length, sent = calls.length;
    paused = false; held.open();
    await delay(50);
    assert.equal(parts.length, asked, 'no more pages are read');
    assert.equal(calls.length, sent, 'nothing more is sent');
    const kept = await units();
    assert.equal(Object.keys(kept).length, 2 * CHAPTER_PAGES, 'a late answer is not saved');

    const again = await start();
    await ended(again);
    assert.equal(again.status, 'completed');
    assert.deepEqual([...new Set(calls.slice(sent).flat().map(chapterOf))].sort(), [3, 4, 5, 6]);
    assert.equal(Object.keys(await units()).length, PAGES);
    assert.equal(parts.filter(part => part.start <= 3 * CHAPTER_PAGES).length, 3, 'chapters that were read are not read again');
  } finally { held.open(); await stop(); }
});

test('deleting a book ends its translation and the reading ahead', async () => {
  const held = gate();
  const { calls, parts, api, base, id, start, ended, stop } = await book({ read: async part => { if (part.start > CHAPTER_PAGES) await held.opened; } });
  try {
    const job = await start();
    await until(() => job.completed === CHAPTER_PAGES, 'the first chapter is translated');
    assert.equal((await fetch(`${base}/documents/${id}`, { method: 'DELETE' })).status, 204);
    await ended(job);
    assert.equal(job.status, 'cancelled');
    await until(() => parts.slice(1).every(part => part.cancelled), 'MinerU is told to stop');
    const asked = parts.length, sent = calls.length;
    held.open();
    await delay(50);
    assert.deepEqual([parts.length, calls.length], [asked, sent]);
    assert.equal(await api.store.load(id), undefined);
  } finally { held.open(); await stop(); }
});

test('a newer translation takes over: the older one ends and its late answers are not kept', async () => {
  let first = true, late = 0;
  const { calls, start, ended, units, api, id, stop } = await book({ translate: async (segments, signal) => {
    if (!first) return;
    // A service that answers all the same, a little after it was told to stop.
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    await delay(20);
    for (const segment of segments) segment.text = 'late';
    late++;
  } });
  try {
    const older = await start({ resume: false });
    await until(() => calls.length === 2, 'the older translation is under way');
    first = false;
    const newer = await start({ resume: false });
    await ended(older);
    assert.equal(older.status, 'cancelled');
    await ended(newer);
    assert.equal(newer.status, 'completed');
    assert.equal(late, 2);
    const { document } = (await api.store.load(id))!;
    const saved = await units();
    assert.deepEqual(document.blocks.map(block => saved[block.id]), document.blocks.map(block => `[fr] ${block.text}`));
  } finally { await stop(); }
});

test('a chapter MinerU cannot read comes from the text layer; one that cannot be kept fails the job, and what was read is still translated', async () => {
  const failing = await book({ read: async part => { if (part.range === rangeOf(3)) throw new Error('out of memory'); }, translate: async segments => { for (const segment of segments) segment.text ||= '-'; } });
  try {
    const job = await failing.start();
    await failing.ended(job);
    assert.equal(job.status, 'completed');
    const { document } = (await failing.api.store.load(failing.id))!;
    assert.match(document.warnings.join(), /MinerU could not read "Chapter 3" .*out of memory.*, so its text layer was used/);
    assert.ok(document.blocks.some(block => block.text.includes('Page 17 content.')));
    assert.equal(Object.keys(await failing.units()).length, document.blocks.length);
  } finally { await failing.stop(); }

  const lost = await book({});
  try {
    // The third chapter to arrive cannot be stored.
    const saveAssets = lost.api.store.saveAssets.bind(lost.api.store);
    let arrived = 0;
    lost.api.store.saveAssets = async (...args) => { if (++arrived === 3) throw new Error('No space left'); return saveAssets(...args); };
    const job = await lost.start();
    await lost.ended(job);
    assert.equal(job.status, 'failed');
    assert.equal(job.error, 'No space left');
    const { document } = (await lost.api.store.load(lost.id))!;
    const read = document.chapters!.filter(chapter => chapter.parsed);
    assert.ok(read.length >= 2 && read.length < CHAPTERS);
    assert.equal(Object.keys(await lost.units()).length, document.blocks.length, 'every chapter that was read is translated');
    assert.ok(job.progress! < 1);
  } finally { await lost.stop(); }
});

test('all chapters share one glossary, made from more than the cover, which does not wait for it', async () => {
  const samples: string[] = [], contexts: Array<string | undefined> = [];
  const held = gate();
  const { start, ended, stop } = await book({
    // The first chapter is a cover: one line on its first page.
    read: async part => { if (part.start > 1) await held.opened; },
    page: (chapter, page) => chapter > 1 ? [`Paragraph c${chapter} p${page} says enough about the subject of the book to be of use in a sample.`] : page === 1 ? ['Cover c1 p1'] : [],
    translate: async (_segments, _signal, context) => { contexts.push(context); },
    provider: { batch: { maxSegments: 6, maxCharacters: 4000 }, async extractGlossary(sample) { samples.push(sample); await delay(10); return 'Glossary:\nparagraph=paragraphe'; } },
  });
  try {
    const job = await start();
    await until(() => job.completed === 1, 'the cover is translated');
    assert.equal(samples.length, 0);
    held.open();
    await ended(job);
    assert.equal(job.status, 'completed');
    assert.equal(samples.length, 1);
    assert.match(samples[0]!, /- Chapter 6/);
    assert.match(samples[0]!, /Excerpts:\n\[Chapter \d\] Paragraph/);
    assert.ok(contexts.length > 2 && contexts.slice(1).every(context => context?.includes('paragraph=paragraphe')));
  } finally { held.open(); await stop(); }
});

test('MinerU turns: urgent parts first, a part that is given up leaves the queue, and one that fails frees its place', async () => {
  const service = new MineruService({ PARSER: 'mineru', MINERU_PARSE_CONCURRENCY: '1' }, '/');
  const order: string[] = [], held = gate();
  const turn = (name: string, urgent = false, signal?: AbortSignal, fail = false) => service.turn({ urgent }, signal, async () => { order.push(name); if (name === 'first') await held.opened; if (fail) throw new Error(name); });
  const given = new AbortController(), later = { urgent: false };
  const first = turn('first'), second = turn('second', false, undefined, true), dropped = turn('dropped', true, given.signal);
  const becameUrgent = service.turn(later, undefined, async () => { order.push('became urgent'); });
  const urgent = turn('urgent', true);
  given.abort(new Error('given up'));
  await assert.rejects(dropped, /given up/);
  later.urgent = true;
  held.open();
  await assert.rejects(second, /second/);
  await Promise.all([first, becameUrgent, urgent]);
  assert.deepEqual(order, ['first', 'became urgent', 'urgent', 'second']);
  await turn('after');
  assert.equal(order.at(-1), 'after');
});
