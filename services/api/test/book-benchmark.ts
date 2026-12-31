/**
 * Times the translation of a whole book against stand-ins for MinerU and the translation service.
 * Not a test: run it by hand with `node --import tsx services/api/test/book-benchmark.ts [mode]`.
 *
 * Modes: `chapters` (a PDF with bookmarks, read chapter by chapter), `pages` (one without, read from
 * the first page on) and `read` (every page already read). The book has the chapters, pages and
 * blocks of a real one of 617 pages. Delays are those measured with MinerU 4.2 `basic` on a Mac:
 * two parts are accepted at once, but its models read one part at a time.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import type { Provider } from '@oit/core';
import { createApp } from '../src/app.ts';
import { bookMineru, longOutlinedPdf } from './book-fixture.ts';

const mode = process.argv[2] ?? 'chapters';
const number = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const CALL_MS = number('CALL_MS', 6000), CALLS = number('CALLS', 8), SEGMENTS = number('SEGMENTS', 20), PAGE_MS = number('PAGE_MS', 410), PART_MS = number('PART_MS', 300);
const PAGES = 617;
/** First page of each chapter and the blocks it has. */
const CHAPTERS: Array<[page: number, blocks: number]> = [[1, 32], [5, 8], [7, 99], [16, 168], [42, 154], [61, 226], [88, 78], [100, 171], [129, 134], [148, 106], [169, 173], [195, 150], [216, 179], [240, 186], [267, 214], [295, 220], [321, 331], [355, 88], [370, 150], [396, 153], [418, 217], [452, 148], [471, 80], [484, 192], [516, 170], [538, 228], [568, 81], [580, 202], [614, 18]];

const perPage = new Map<number, unknown[]>();
CHAPTERS.forEach(([start, blocks], chapter) => {
  const end = (CHAPTERS[chapter + 1]?.[0] ?? PAGES + 1) - 1;
  for (let page = start; page <= end; page++) perPage.set(page, []);
  for (let index = 0; index < blocks; index++) {
    const page = start + Math.floor(index * (end - start + 1) / blocks);
    const words = `Block ${index} of chapter ${chapter + 1} says something of its own. `;
    perPage.get(page)!.push(index === 0 ? { type: 'paragraph_title', level: 2, content: `Chapter ${chapter + 1}. Subject ${chapter + 1}` }
      : index % 6 === 0 ? { type: 'paragraph_title', level: 2, content: `Section ${chapter + 1}-${index}` }
      : { type: 'text', content: words.repeat(1 + (index % 13)).trim() });
  }
});

const started = performance.now();
const at = () => Math.round((performance.now() - started) / 100) / 10;
let model = Promise.resolve(), readMs = mode === 'read' ? 0 : 1, lastRead = 0;
const mineru = await bookMineru(PAGES, page => perPage.get(page) ?? [], async part => {
  await delay(PART_MS * readMs);
  const turn = model.then(() => part.cancelled ? undefined : delay((part.end - part.start + 1) * PAGE_MS * readMs));
  model = turn.then(() => undefined);
  await turn;
  lastRead = at();
});

const calls: Array<{ start: number; end: number; segments: number }> = [];
const work = async (segments: number, ms = CALL_MS) => { const start = at(); await delay(ms); calls.push({ start, end: at(), segments }); };
const provider: Provider = {
  kind: 'antigravity', model: 'benchmark', configured: true, concurrency: CALLS, batch: { maxSegments: SEGMENTS, maxCharacters: 12_000 },
  async translate(segments) { await work(segments.length); return segments.map(({ id, text }) => ({ id, text: `译 ${text}` })); },
  async extractGlossary() { await delay(CALL_MS); return 'Glossary:\nblock=块'; },
};
const dataDir = await mkdtemp(`${tmpdir()}/oit-book-benchmark-`);
const { app, close } = await createApp({ dataDir, provider, env: { PARSER: 'mineru', MINERU_URL: mineru.url, MINERU_PYTHON: `${dataDir}/no-python` } });
const server = app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
const json = async (path: string, init?: RequestInit) => (await fetch(`${base}${path}`, init)).json();
try {
  const pdf = longOutlinedPdf(PAGES, mode === 'chapters' ? CHAPTERS.map(([page], index) => ({ title: `Chapter ${index + 1}. Subject ${index + 1}`, page })) : []);
  const { document } = await json('/documents', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'book.pdf', 'X-Document-Kind': 'book' }, body: new Uint8Array(pdf) });
  if (mode === 'read') while ((await json(`/documents/${document.id}`)).document.parsing) await delay(200);
  const cpu = process.cpuUsage(), lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();
  const from = at();
  const { jobId } = await json(`/documents/${document.id}/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'zh-Hans', resume: true }) });
  let job = await json(`/jobs/${jobId}`), progress = 0;
  while (job.status === 'queued' || job.status === 'running') {
    await delay(250);
    job = await json(`/jobs/${jobId}`);
    if (job.progress < progress) throw new Error('Progress went back');
    progress = job.progress;
  }
  const total = at() - from, used = process.cpuUsage(cpu);
  const busy = calls.reduce((sum, call) => sum + call.end - call.start, 0);
  console.log(JSON.stringify({
    mode, status: job.status, error: job.error, seconds: Math.round(total * 10) / 10, blocks: `${job.completed}/${job.total}`,
    firstCallAt: Math.min(...calls.map(call => call.start)) - from, lastPageReadAt: Math.round((lastRead - from) * 10) / 10, parts: mineru.parts.length,
    calls: calls.length, smallCalls: calls.filter(call => call.segments < SEGMENTS * 0.5).length,
    slotsBusy: `${Math.round(100 * busy / (total * CALLS))}%`,
    cpuSeconds: Math.round((used.user + used.system) / 1e5) / 10, worstPauseMs: Math.round(lag.max / 1e6), heapMb: Math.round(process.memoryUsage().heapUsed / 1e6),
  }));
} finally {
  await close(); server.closeAllConnections(); server.close(); await mineru.close(); await rm(dataDir, { recursive: true, force: true });
}
