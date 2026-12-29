import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Provider, SourceDocument } from '@oit/core';
import { Store } from '../src/store.ts';
import { createApp } from '../src/app.ts';

const sample = (id: string, blocks = 2): SourceDocument => ({
  id, name: `${id.slice(0, 4)}.md`, format: 'md', sourceHash: 'hash', warnings: [], createdAt: new Date().toISOString(),
  blocks: Array.from({ length: blocks }, (_, index) => ({ id: `b${index}`, type: 'paragraph' as const, text: `Paragraph ${index}.` })),
});
const ID_A = '00000000-0000-4000-8000-00000000000a';
const ID_B = '00000000-0000-4000-8000-00000000000b';

async function withStore(run: (store: Store, directory: string) => Promise<void>) {
  const directory = await mkdtemp(`${tmpdir()}/oit-store-test-`);
  const store = new Store(directory);
  await store.initialize();
  try { await run(store, directory); } finally { await store.close(); await rm(directory, { recursive: true, force: true }); }
}

test('every load is a separate copy, so one caller cannot change what another sees', () => withStore(async store => {
  await store.create(sample(ID_A), Buffer.from('x'));
  const first = (await store.load(ID_A))!;
  first.document.blocks[0]!.text = 'changed in memory only';
  first.translations.fr = { targetLanguage: 'fr', units: { b0: 'unsaved' } };
  const second = (await store.load(ID_A))!;
  assert.equal(second.document.blocks[0]!.text, 'Paragraph 0.');
  assert.deepEqual(second.translations, {});
}));

test('translations are saved block by block and other blocks and languages are kept', () => withStore(async store => {
  await store.create(sample(ID_A, 3), Buffer.from('x'));
  assert.equal(await store.saveUnits(ID_A, 'fr', { b0: 'Un' }), true);
  assert.equal(await store.saveUnits(ID_A, 'de', { b0: 'Eins' }), true);
  assert.equal(await store.saveUnits(ID_A, 'fr', { b1: 'Deux' }), true);
  const record = (await store.load(ID_A))!;
  assert.deepEqual(record.translations, { fr: { targetLanguage: 'fr', units: { b0: 'Un', b1: 'Deux' } }, de: { targetLanguage: 'de', units: { b0: 'Eins' } } });
  assert.equal(record.latestLanguage, 'fr');
}));

test('a deleted document stays deleted when a late job or edit tries to save it', () => withStore(async store => {
  await store.create(sample(ID_A), Buffer.from('x'));
  const stale = (await store.load(ID_A))!;
  assert.equal(await store.delete(ID_A), true);
  assert.equal(await store.saveUnits(ID_A, 'fr', { b0: 'Un' }), false);
  await store.save(stale);
  assert.equal(await store.updateDocument(ID_A, document => document), undefined);
  assert.equal(await store.load(ID_A), undefined);
  assert.deepEqual(await store.list(), []);
  assert.equal(await store.delete(ID_A), false);
}));

test('the library lists summaries newest first', () => withStore(async store => {
  await store.create({ ...sample(ID_A, 5), createdAt: '2026-01-01T00:00:00.000Z', pageCount: 3 }, Buffer.from('x'));
  await store.create({ ...sample(ID_B, 1), createdAt: '2026-02-01T00:00:00.000Z' }, Buffer.from('y'));
  assert.deepEqual(await store.list(), [
    { id: ID_B, name: '0000.md', format: 'md', blockCount: 1, createdAt: '2026-02-01T00:00:00.000Z' },
    { id: ID_A, name: '0000.md', format: 'md', pageCount: 3, blockCount: 5, createdAt: '2026-01-01T00:00:00.000Z' },
  ]);
}));

test('the translation cache keeps entries across restarts', async () => {
  const directory = await mkdtemp(`${tmpdir()}/oit-store-test-`);
  try {
    const store = new Store(directory); await store.initialize();
    store.set('key', 'value'); store.set('key', 'newer');
    await store.close();
    const reopened = new Store(directory); await reopened.initialize();
    assert.equal(reopened.get('key'), 'newer');
    assert.equal(reopened.get('missing'), undefined);
    await reopened.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('documents and the cache saved by earlier versions as JSON files are imported once', async () => {
  const directory = await mkdtemp(`${tmpdir()}/oit-store-test-`);
  try {
    await mkdir(join(directory, 'documents'));
    await writeFile(join(directory, 'documents', `${ID_A}.json`), JSON.stringify({ document: sample(ID_A), translations: { fr: { targetLanguage: 'fr', units: { b0: 'Un' } } }, latestLanguage: 'fr' }));
    await writeFile(join(directory, 'cache.json'), JSON.stringify([['old-key', 'old-value']]));
    const store = new Store(directory); await store.initialize();
    const record = (await store.load(ID_A))!;
    assert.equal(record.translations.fr!.units.b0, 'Un');
    assert.equal(record.latestLanguage, 'fr');
    assert.equal(store.get('old-key'), 'old-value');
    const names = await readdir(directory);
    assert.ok(!names.includes('documents') && !names.includes('cache.json'));
    assert.ok(names.some(name => name.startsWith('documents-imported-')) && names.includes('cache.json.imported'));
    await store.close();
    const again = new Store(directory); await again.initialize();
    assert.equal((await again.list()).length, 1);
    await again.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

/** Translates the first request at once; later ones wait until released or stopped. */
function steppedProvider() {
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const provider: Provider = {
    kind: 'stepped', model: 'test', configured: true, batch: { maxSegments: 5, maxCharacters: 100_000 }, concurrency: 2,
    async translate(segments, _source, target, signal) {
      if (calls++ > 0) await new Promise<void>((resolve, reject) => {
        void gate.then(resolve);
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      return segments.map(segment => ({ id: segment.id, text: `${target}: ${segment.text}` }));
    },
  };
  return { provider, release: () => release() };
}

async function serve(provider: Provider) {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-progress-test-`);
  const api = await createApp({ dataDir, provider });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const stop = async () => { await api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); };
  return { api, base, stop };
}
const json = (body: unknown) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const until = async (check: () => Promise<boolean>) => {
  for (let attempt = 0; attempt < 200; attempt++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw new Error('Condition not reached');
};

test('a document translation saves each finished batch, and a stop keeps them', async () => {
  const stepped = steppedProvider();
  const { api, base, stop } = await serve(stepped.provider);
  try {
    const text = Array.from({ length: 10 }, (_, index) => `Paragraph number ${index}.`).join('\n\n');
    const { document } = await fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'ten.md' }, body: text }).then(r => r.json());
    assert.equal(document.blocks.length, 10);
    const { jobId } = await fetch(`${base}/api/documents/${document.id}/translate`, json({ targetLanguage: 'fr' })).then(r => r.json());
    // Both halves of the first step are in flight; the first half finishes alone.
    await until(async () => (await fetch(`${base}/api/jobs/${jobId}`).then(r => r.json())).completed === 5);
    const job = await fetch(`${base}/api/jobs/${jobId}`).then(r => r.json());
    assert.equal(job.status, 'running');
    assert.equal(Object.keys((await api.store.load(document.id))!.translations.fr!.units).length, 5);

    const stopped = await fetch(`${base}/api/jobs/${jobId}/cancel`, json({})).then(r => r.json());
    assert.equal(stopped.status, 'cancelled');
    stepped.release();
    await new Promise(resolve => setTimeout(resolve, 30));
    const units = (await api.store.load(document.id))!.translations.fr!.units;
    assert.deepEqual(Object.keys(units).sort(), document.blocks.slice(0, 5).map((block: { id: string }) => block.id).sort());
  } finally { stepped.release(); await stop(); }
});

test('unknown failures answer 500 with a reference and log one structured line; client mistakes stay 4xx', async context => {
  const { api, base, stop } = await serve({ kind: 'fixture', model: 'test', configured: true, async translate(segments) { return segments; } });
  const logged: string[] = [];
  context.mock.method(console, 'error', (line: string) => { logged.push(line); });
  try {
    api.store.list = async () => { throw new Error('disk failure at /private/secret/path'); };
    const failed = await fetch(`${base}/api/documents`);
    assert.equal(failed.status, 500);
    const body = await failed.json();
    assert.doesNotMatch(JSON.stringify(body), /secret/);
    assert.match(body.reference, /^[0-9a-f-]{36}$/);
    assert.equal(logged.length, 1);
    const entry = JSON.parse(logged[0]!);
    assert.deepEqual([entry.level, entry.reference, entry.method, entry.route, entry.status, entry.message], ['error', body.reference, 'GET', '/api/documents', 500, 'disk failure at /private/secret/path']);

    const upload = (name: string, body: string) => fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': name }, body });
    const unsupported = await upload('notes.exe', 'x');
    assert.equal(unsupported.status, 415);
    assert.match((await unsupported.json()).error, /Supported formats/);
    assert.equal((await upload('fake.pdf', 'not a pdf')).status, 422);
    assert.equal((await fetch(`${base}/api/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{broken' })).status, 400);
    assert.equal(logged.length, 1, 'client mistakes are not logged as server faults');
  } finally { await stop(); }
});

test('a PDF still being read when the server stops keeps its pages and says where reading stopped', async () => {
  const directory = await mkdtemp(`${tmpdir()}/oit-store-test-`);
  try {
    const store = new Store(directory); await store.initialize();
    await store.create({ ...sample(ID_A), parsing: { pages: 2, total: 9 } }, Buffer.from('x'));
    assert.equal(await store.findParsed('hash', 'mineru:standard:parser-v2'), undefined, 'a partial read is never reused');
    await store.close();
    const reopened = new Store(directory); await reopened.initialize();
    const { document } = (await reopened.load(ID_A))!;
    assert.equal(document.parsing, undefined);
    assert.match(document.warnings.at(-1)!, /stopped at page 2 of 9/);
    await reopened.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('initializing a second Store with recoverInterrupted: false leaves active parsing state intact', async () => {
  const directory = await mkdtemp(`${tmpdir()}/oit-store-second-`);
  try {
    const first = new Store(directory); await first.initialize();
    await first.create({ ...sample(ID_A), parsing: { pages: 2, total: 12 } }, Buffer.from('x'));
    const second = new Store(directory); await second.initialize({ recoverInterrupted: false });
    assert.deepEqual((await first.load(ID_A))!.document.parsing, { pages: 2, total: 12 });
    second.finishInterrupted();
    assert.equal((await first.load(ID_A))!.document.parsing, undefined);
    await second.close();
    await first.close();
  } finally { await rm(directory, { recursive: true, force: true }); }
});
