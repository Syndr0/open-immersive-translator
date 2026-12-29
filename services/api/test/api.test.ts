import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import type { Provider } from '@oit/core';
import { createApp } from '../src/app.ts';
import { parseDocument, htmlToText, validateDocxArchive } from '../src/parser.ts';
import { providerFromEnv } from '../src/provider.ts';

const fixture: Provider = { kind: 'fixture', model: 'test', configured: true,
  async translate(segments, _source, target) { return segments.map(segment => ({ ...segment, text: `${target}: ${segment.text}` })); } };

test('Markdown preserves headings/code/table identity; HTML strips executable content', async () => {
  const document = await parseDocument('sample.md', Buffer.from('# Title\n\nHello.\n\n```js\nx = 1\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |'));
  assert.deepEqual(document.blocks.map(block => block.type), ['heading', 'paragraph', 'code', 'table']);
  assert.equal(new Set(document.blocks.map(block => block.id)).size, 4);
  assert.equal(htmlToText('<script>bad()</script><h1>A &amp; B</h1><p>safe</p>').includes('bad'), false);
  await assert.rejects(() => parseDocument('fake.pdf', Buffer.from('not pdf')), /PDF header/);
});

test('DOCX preflight rejects excessive declared expansion and malformed archives', () => {
  const zip = Buffer.alloc(68);
  zip.writeUInt32LE(0x02014b50, 0);
  zip.writeUInt32LE(120 * 1024 * 1024, 24);
  zip.writeUInt32LE(0x06054b50, 46);
  zip.writeUInt16LE(1, 56);
  assert.throws(() => validateDocxArchive(zip), /expanded-size/);
  assert.throws(() => validateDocxArchive(Buffer.from('not a docx')), /invalid ZIP/);
});

test('API imports, translates, edits, exports escaped HTML and survives reload', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-api-test-`);
  const api = await createApp({ dataDir, provider: fixture });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal((await fetch(`${base}/api/health`).then(r => r.json())).provider.kind, 'fixture');
    const upload = await fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'example.md' }, body: '# Title\n\nHello <script>alert(1)</script> and `x = 1`.' });
    assert.equal(upload.status, 201);
    const { document } = await upload.json();
    const { jobId } = await fetch(`${base}/api/documents/${document.id}/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'fr' }) }).then(r => r.json());
    let job;
    for (let i = 0; i < 100; i++) { job = await fetch(`${base}/api/jobs/${jobId}`).then(r => r.json()); if (job.status === 'completed' || job.status === 'failed') break; await new Promise(resolve => setTimeout(resolve, 5)); }
    assert.equal(job.status, 'completed');
    const translated = await fetch(`${base}/api/documents/${document.id}?targetLanguage=fr`).then(r => r.json());
    assert.equal(Object.keys(translated.translations.units).length, 2);
    const html = await fetch(`${base}/api/documents/${document.id}/export?format=html`).then(r => r.text());
    assert.ok(html.includes('&lt;script&gt;')); assert.ok(!html.includes('<script>'));
    const edit = await fetch(`${base}/api/documents/${document.id}/blocks/${document.blocks[1].id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Manual translation', targetLanguage: 'fr' }) });
    assert.equal(edit.status, 404);
    const reloaded = await createApp({ dataDir, provider: fixture });
    const record = await reloaded.store.load(document.id);
    assert.equal(record?.translations.fr?.units[document.blocks[1].id], translated.translations.units[document.blocks[1].id]);
    assert.equal(record?.document.blocks[1].text, document.blocks[1].text);
    const denied = await fetch(`${base}/api/health`, { headers: { Origin: 'https://untrusted.example' } });
    assert.equal(denied.status, 403);
    const source = await fetch(`${base}/api/documents/${document.id}/source`).then(r => r.text()); assert.ok(source.includes('# Title'));
  } finally { api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
});

test('authors and affiliations are never sent to the provider, and the job and export count as complete without them', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-api-test-`);
  const seen: string[] = [];
  const api = await createApp({ dataDir, provider: { ...fixture, async translate(segments, source, target, ...rest) { seen.push(...segments.map(segment => segment.text)); return fixture.translate(segments, source, target, ...rest); } } });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const paper = '# Cheap but Correct?\n\n**Yang Han** Johns Hopkins University\n\n## Abstract\n\nWe compare two models.';
    const { document } = await fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'paper.md' }, body: paper }).then(r => r.json());
    const { jobId } = await fetch(`${base}/api/documents/${document.id}/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'fr' }) }).then(r => r.json());
    let job;
    for (let i = 0; i < 100; i++) { job = await fetch(`${base}/api/jobs/${jobId}`).then(r => r.json()); if (job.status === 'completed' || job.status === 'failed') break; await new Promise(resolve => setTimeout(resolve, 5)); }
    assert.deepEqual([job.status, job.completed, job.total], ['completed', 3, 3]);
    assert.deepEqual(seen, ['Cheap but Correct?', 'Abstract', 'We compare two models.']);
    for (const format of ['html', 'md']) {
      const exported = await fetch(`${base}/api/documents/${document.id}/export?format=${format}&targetLanguage=fr`);
      assert.equal(exported.status, 200);
      const text = await exported.text();
      assert.equal(text.match(/Johns Hopkins University/g)?.length, 1);
      assert.doesNotMatch(text, /Untranslated source/);
    }
  } finally { api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
});

test('cancelled document job never saves late provider output', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-cancel-test-`);
  let release: (() => void) | undefined;
  const provider: Provider = { ...fixture, async translate(segments) { await new Promise<void>(resolve => { release = resolve; }); return segments; } };
  const api = await createApp({ dataDir, provider });
  const server = api.app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const { document } = await fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'x.txt' }, body: 'Pending text' }).then(r => r.json());
    const { jobId } = await fetch(`${base}/api/documents/${document.id}/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'fr' }) }).then(r => r.json());
    await fetch(`${base}/api/jobs/${jobId}/cancel`, { method: 'POST' }); release?.();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal((await api.store.load(document.id))?.translations.fr, undefined);
  } finally { release?.(); api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
});

test('demo is explicit and real provider does not silently return fixture translations', () => {
  assert.equal(providerFromEnv({}).kind, 'microsoft-free');
  assert.equal(providerFromEnv({ TRANSLATION_PROVIDER: 'demo' }).kind, 'demo');
  assert.throws(() => providerFromEnv({ TRANSLATION_PROVIDER: 'unknown' }), /must be/);
});

test('OpenAI-compatible health reports configuration without returning the server API key', async () => {
  for (const configured of [false, true]) {
    const key = configured ? 'test-only-compatible-health-key' : undefined;
    const dataDir = await mkdtemp(`${tmpdir()}/oit-compatible-health-`);
    const api = await createApp({
      dataDir,
      env: configured
        ? { TRANSLATION_PROVIDER: 'compatible', COMPATIBLE_BASE_URL: 'https://api.deepseek.com/v1', COMPATIBLE_MODEL: 'deepseek-flash', COMPATIBLE_API_KEY: key }
        : { TRANSLATION_PROVIDER: 'compatible' },
    });
    const server = api.app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const response = await fetch(`${base}/api/health`);
      assert.equal(response.status, 200);
      const body = await response.text();
      assert.deepEqual(JSON.parse(body).provider, { kind: 'compatible', model: configured ? 'deepseek-flash' : '', configured });
      assert.equal(body.includes('COMPATIBLE_API_KEY'), false);
      if (key) assert.equal(body.includes(key), false);
    } finally {
      api.close(); await new Promise<void>(resolve => server.close(() => resolve()));
      await rm(dataDir, { recursive: true, force: true });
    }
  }
});

test('removed MCP batch-translation and formula-repair routes return 404, and HTML export escapes markup while keeping MathML LaTeX', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-removed-mcp-`);
  const xssProvider: Provider = {
    kind: 'fixture', model: 'test', configured: true,
    async translate(segments) { return segments.map(segment => ({ ...segment, text: `研究 <script>alert(1)</script> ${segment.text}` })); },
  };
  const api = await createApp({ dataDir, provider: xssProvider });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const source = '# Research\n\nKeep $E=mc^2$, `code()` and https://example.com.\n\n```js\nconst source = 1;\n```';
    const { document } = await fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'notes.md' }, body: source }).then(response => response.json());
    const [heading, prose, code] = document.blocks;
    assert.equal((await fetch(`${base}/api/documents/${document.id}/translations`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'zh-Hans', segments: [{ id: heading.id, text: '研究' }] }) })).status, 404);
    assert.equal((await fetch(`${base}/api/documents/${document.id}/formulas`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ formulas: [{ id: heading.id, latex: 'x' }] }) })).status, 404);
    const { jobId } = await fetch(`${base}/api/documents/${document.id}/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'zh-Hans' }) }).then(response => response.json());
    for (let attempt = 0; attempt < 100; attempt++) {
      const job = await fetch(`${base}/api/jobs/${jobId}`).then(response => response.json());
      if (job.status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    const record = (await api.store.load(document.id))!;
    assert.equal(record.document.blocks[1]!.text, prose.text);
    assert.equal(record.translations['zh-Hans']!.units[code.id], undefined);
    const exported = await fetch(`${base}/api/documents/${document.id}/export?format=html&targetLanguage=zh-Hans`).then(response => response.text());
    assert.ok(exported.includes('研究 &lt;script&gt;'));
    assert.ok(exported.includes('<annotation encoding="application/x-tex">E=mc^2</annotation>'));
    assert.ok(exported.includes('const source = 1;'));
    assert.ok(!exported.includes('<script>'));
  } finally { api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
});

test('partial job failure preserves successful blocks and requires explicit partial export', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-partial-test-`);
  const provider: Provider = { ...fixture, async translate(segments) {
    if (segments[0]!.text.includes('fails')) throw new Error('Fixture failure');
    return segments.map(segment => ({ ...segment, text: `Translated: ${segment.text}` }));
  } };
  const api = await createApp({ dataDir, provider });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const { document } = await fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'partial.txt' }, body: 'This succeeds.\n\nThis fails.' }).then(response => response.json());
    const { jobId } = await fetch(`${base}/api/documents/${document.id}/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'fr' }) }).then(response => response.json());
    let job;
    for (let attempt = 0; attempt < 100; attempt++) {
      job = await fetch(`${base}/api/jobs/${jobId}`).then(response => response.json());
      if (job.status === 'failed') break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(job.status, 'failed');
    const record = await api.store.load(document.id);
    assert.equal(Object.keys(record!.translations.fr!.units).length, 1);
    assert.equal(record!.translations.fr!.units[document.blocks[0].id], 'Translated: This succeeds.');
    assert.equal((await fetch(`${base}/api/documents/${document.id}/export`)).status, 409);
    const partial = await fetch(`${base}/api/documents/${document.id}/export?allowPartial=true`).then(response => response.text());
    assert.ok(partial.includes('Untranslated source'));
  } finally { api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
});

test('website jobs return immediately and cancellation discards a late provider result', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-web-job-test-`);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const provider: Provider = { ...fixture, async translate(segments) { await gate; return segments; } };
  const api = await createApp({ dataDir, provider });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const response = await fetch(`${base}/api/translation-jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'fr', segments: [{ id: 'paragraph', text: 'Pending prose' }] }) });
    assert.equal(response.status, 202);
    const { jobId } = await response.json();
    assert.equal((await fetch(`${base}/api/jobs/${jobId}`).then(result => result.json())).status, 'running');
    await fetch(`${base}/api/jobs/${jobId}/cancel`, { method: 'POST' });
    release(); await new Promise(resolve => setTimeout(resolve, 10));
    const cancelled = await fetch(`${base}/api/jobs/${jobId}`).then(result => result.json());
    assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.result, undefined);
  } finally { release(); api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
});

test('website jobs expose cache hits and fast results while another segment remains gated', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-web-progress-test-`);
  let release!: () => void, slowStarted!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { slowStarted = resolve; });
  const calls: string[] = [];
  const api = await createApp({ dataDir, provider: { ...fixture, async translate(segments) {
    calls.push(segments[0]!.text);
    if (segments[0]!.text === 'Slow source') { slowStarted(); await gate; }
    return segments.map(segment => ({ ...segment, text: `Translated: ${segment.text}` }));
  } } });
  const server = api.app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    await post('/api/translate', { targetLanguage: 'fr', segments: [{ id: 'warmup', text: 'Cached source' }] });
    const response = await post('/api/translation-jobs', { targetLanguage: 'fr', segments: [{ id: 'cached', text: 'Cached source' }, { id: 'fast', text: 'Fast source' }, { id: 'slow', text: 'Slow source' }] });
    assert.equal(response.status, 202);
    const { jobId } = await response.json(); await started;
    let progress;
    for (let attempt = 0; attempt < 100; attempt++) {
      progress = await fetch(`${base}/api/jobs/${jobId}`).then(result => result.json());
      if (progress.completed === 2) break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(progress.status, 'running'); assert.equal(progress.total, 3); assert.equal(progress.completed, 2);
    assert.deepEqual(progress.result.results.map((result: { id: string }) => result.id).sort(), ['cached', 'fast']);
    assert.equal(progress.result.results.find((result: { id: string }) => result.id === 'cached').cached, true);
    assert.equal(calls.filter(text => text === 'Cached source').length, 1);
    release();
    let final;
    for (let attempt = 0; attempt < 100; attempt++) {
      final = await fetch(`${base}/api/jobs/${jobId}`).then(result => result.json());
      if (final.status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(final.status, 'completed'); assert.equal(final.completed, 3); assert.equal(final.result.results.length, 3);
  } finally { release(); api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
});

test('cancelling a partially completed website job freezes its validated progress', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-web-progress-cancel-`);
  let release!: () => void, slowStarted!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { slowStarted = resolve; });
  const api = await createApp({ dataDir, provider: { ...fixture, async translate(segments) {
    if (segments[0]!.text === 'Slow source') { slowStarted(); await gate; }
    return segments.map(segment => ({ ...segment, text: `Translated: ${segment.text}` }));
  } } });
  const server = api.app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const { jobId } = await fetch(`${base}/api/translation-jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'fr', segments: [{ id: 'fast', text: 'Fast source' }, { id: 'slow', text: 'Slow source' }] }) }).then(result => result.json());
    await started;
    let progress;
    for (let attempt = 0; attempt < 100; attempt++) {
      progress = await fetch(`${base}/api/jobs/${jobId}`).then(result => result.json());
      if (progress.completed === 1) break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(progress.status, 'running'); assert.equal(progress.result.results[0].id, 'fast');
    await fetch(`${base}/api/jobs/${jobId}/cancel`, { method: 'POST' }); release();
    await new Promise(resolve => setTimeout(resolve, 20));
    const cancelled = await fetch(`${base}/api/jobs/${jobId}`).then(result => result.json());
    assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.completed, 1);
    assert.deepEqual(cancelled.result, progress.result);
  } finally { release(); api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
});

test('documents use the provider batch capacity instead of a fixed eight-block serial loop', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-document-batch-`);
  const batches: number[] = [];
  const api = await createApp({ dataDir, provider: { ...fixture, batch: { maxSegments: 32, maxCharacters: 12000 }, async translate(segments) {
    batches.push(segments.length);
    return segments.map(segment => ({ ...segment, text: `Translated: ${segment.text}` }));
  } } });
  const server = api.app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const source = Array.from({ length: 20 }, (_, i) => `Public document paragraph number ${i}.`).join('\n\n');
    const { document } = await fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'batch.txt' }, body: source }).then(response => response.json());
    const { jobId } = await fetch(`${base}/api/documents/${document.id}/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'fr' }) }).then(response => response.json());
    let job;
    for (let attempt = 0; attempt < 100; attempt++) {
      job = await fetch(`${base}/api/jobs/${jobId}`).then(response => response.json());
      if (job.status === 'completed' || job.status === 'failed') break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(job.status, 'completed'); assert.equal(job.completed, 20);
    assert.deepEqual(batches, [20]);
  } finally { api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
});

test('library lists documents newest first and delete removes source, record and running work', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-library-test-`);
  let release: (() => void) | undefined;
  const provider: Provider = { ...fixture, async translate(segments) { await new Promise<void>(resolve => { release = resolve; }); return segments; } };
  const api = await createApp({ dataDir, provider });
  const server = api.app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const upload = (name: string) => fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': name }, body: `Text of ${name}` }).then(r => r.json());
  try {
    const { document: first } = await upload('first.txt');
    await new Promise(resolve => setTimeout(resolve, 5));
    const { document: second } = await upload('second.txt');
    const { documents } = await fetch(`${base}/api/documents`).then(r => r.json());
    assert.deepEqual(documents.map((item: { name: string }) => item.name), ['second.txt', 'first.txt']);
    assert.equal(documents[0].blockCount, 1);
    assert.equal('blocks' in documents[0], false);

    const { jobId } = await fetch(`${base}/api/documents/${second.id}/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'fr' }) }).then(r => r.json());
    assert.equal((await fetch(`${base}/api/documents/${second.id}`, { method: 'DELETE' })).status, 204);
    release?.();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal((await fetch(`${base}/api/jobs/${jobId}`).then(r => r.json())).status, 'cancelled');
    assert.equal((await fetch(`${base}/api/documents/${second.id}`)).status, 404);
    assert.equal((await fetch(`${base}/api/documents/${second.id}/source`)).status, 404);
    assert.equal((await fetch(`${base}/api/documents/${second.id}`, { method: 'DELETE' })).status, 404);
    const reloaded = await createApp({ dataDir, provider: fixture });
    assert.deepEqual((await reloaded.store.list()).map(item => item.id), [first.id]);
  } finally { release?.(); api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
});

test('papers: Docling output is validated, figures and tables stay original images, references stay untranslated, and batches receive local context', async () => {
  // A dot-folder, like the default .data directory, must still serve files.
  const root = await mkdtemp(`${tmpdir()}/oit-paper-test-`), dataDir = `${root}/.data`;
  const worker = `${root}/fake-docling.sh`;
  // Stands in for the Python worker: writes figure and table images and prints structured blocks, some invalid.
  await writeFile(worker, `#!/bin/sh\nprintf 'PNGDATA' > "$3/figure-1.png"\nprintf 'TABLEPNG' > "$3/table-1.png"\nprintf 'secret' > "$3/../input-copy.txt"\ncat <<'JSON'\n${JSON.stringify({ pageCount: 2, blocks: [
    { type: 'heading', text: 'A Paper Title', level: 1, page: 1 },
    { type: 'heading', text: 'Abstract', level: 2, page: 1 },
    { type: 'paragraph', text: 'We study tables and figures.', page: 1 },
    { type: 'figure', text: '', asset: 'figure-1.png', page: 1 },
    { type: 'figure', text: '', asset: '../input.pdf', page: 1 },
    { type: 'script', text: 'not a block type' },
    { type: 'caption', text: 'Figure 1: An overview.', page: 1 },
    { type: 'formula', text: 'E = mc^2', page: 2 },
    { type: 'table', text: '', asset: 'table-1.png', page: 2 },
    { type: 'list', text: 'First contribution.', marker: '1.', page: 2 },
    { type: 'reference', text: '[1] A. Author. Paper title. 2025.', page: 2 },
  ] })}\nJSON\n`, { mode: 0o755 });
  const contexts: Array<string | undefined> = [];
  const provider: Provider = { ...fixture, async translate(segments, _source, target, _signal, context) {
    contexts.push(context);
    return segments.map(segment => ({ ...segment, text: `${target}: ${segment.text}` }));
  } };
  const api = await createApp({ dataDir, provider, env: { PARSER: 'docling', DOCLING_PYTHON: worker } });
  const server = api.app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const upload = await fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'paper.pdf' }, body: '%PDF-1.7 fake' });
    assert.equal(upload.status, 201);
    const { document } = await upload.json();
    assert.deepEqual(document.blocks.map((block: { type: string }) => block.type), ['heading', 'heading', 'paragraph', 'figure', 'caption', 'formula', 'table', 'list', 'reference']);
    assert.equal('assets' in document, false);
    const figure = document.blocks.find((block: { type: string }) => block.type === 'figure');
    const image = await fetch(`${base}/api/documents/${document.id}/assets/${figure.asset}`);
    assert.equal(image.status, 200); assert.equal(image.headers.get('content-type'), 'image/png'); assert.equal(await image.text(), 'PNGDATA');
    assert.match(image.headers.get('cache-control')!, /immutable/);
    const table = document.blocks.find((block: { type: string }) => block.type === 'table');
    const tableImage = await fetch(`${base}/api/documents/${document.id}/assets/${table.asset}`);
    assert.equal(tableImage.status, 200); assert.equal(await tableImage.text(), 'TABLEPNG');
    for (const name of ['figure-2.png', '..%2Finput.pdf', 'input-copy.txt']) {
      const missing = await fetch(`${base}/api/documents/${document.id}/assets/${name}`);
      assert.equal(missing.status, 404); assert.doesNotMatch(missing.headers.get('cache-control') ?? '', /immutable/);
    }

    const { jobId } = await fetch(`${base}/api/documents/${document.id}/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'fr' }) }).then(r => r.json());
    let job;
    for (let i = 0; i < 100; i++) { job = await fetch(`${base}/api/jobs/${jobId}`).then(r => r.json()); if (job.status !== 'queued' && job.status !== 'running') break; await new Promise(resolve => setTimeout(resolve, 5)); }
    assert.equal(job.status, 'completed'); assert.equal(job.total, 5); assert.equal(job.completed, 5);
    assert.ok(contexts.every(context => context?.startsWith('Title: A Paper Title\nAbstract: We study tables and figures.')));
    assert.ok(contexts.some(context => context?.includes('Section: Abstract\nPreceding text: We study tables and figures.')));
    const { translations } = await fetch(`${base}/api/documents/${document.id}?targetLanguage=fr`).then(r => r.json());
    assert.equal(translations.units[table.id], undefined, 'tables are never translated');
    const reference = document.blocks.find((block: { type: string }) => block.type === 'reference');
    assert.equal(translations.units[reference.id], undefined, 'references are never translated');
    assert.equal(Object.keys(translations.units).length, 5, 'figure, formula, table and reference are not translated');
    const html = await fetch(`${base}/api/documents/${document.id}/export?format=html&targetLanguage=fr`).then(r => r.text());
    assert.ok(html.includes(`<img src="data:image/png;base64,${Buffer.from('PNGDATA').toString('base64')}"`));
    assert.ok(html.includes(`<img src="data:image/png;base64,${Buffer.from('TABLEPNG').toString('base64')}"`));
    assert.ok(html.includes('<annotation encoding="application/x-tex">E = mc^2</annotation>'));
    assert.ok(html.includes('[1] A. Author. Paper title. 2025.'));

    assert.equal((await fetch(`${base}/api/documents/${document.id}`, { method: 'DELETE' })).status, 204);
    await assert.rejects(stat(`${dataDir}/assets/${document.id}`));
  } finally { api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); }
});

test('multi-batch document translation extracts a cached glossary once and fails open if extraction errors', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-glossary-test-`);
  let glossaryCalls = 0;
  let failGlossary = false;
  const contexts: Array<string | undefined> = [];
  const provider: Provider = {
    kind: 'mock-llm', model: 'm', configured: true, batch: { maxSegments: 2, maxCharacters: 4000 }, concurrency: 2,
    async extractGlossary(sample) {
      glossaryCalls++;
      if (failGlossary) throw new Error('temporary glossary error');
      assert.match(sample, /Limits of RLVR/);
      return 'Glossary (use these translations consistently):\n- base model -> 基座模型';
    },
    async translate(segments, _source, target, _signal, context) {
      contexts.push(context);
      return segments.map(segment => ({ ...segment, text: `${target}: ${segment.text}` }));
    },
  };
  const api = await createApp({ dataDir, provider });
  const server = api.app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const body = '# Limits of RLVR\n\n## 1. Intro\n\nBase model reasoning.\n\nSecond paragraph.\n\nThird paragraph.';
    const { document } = await fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'rlvr.md' }, body }).then(r => r.json());
    const run = async (targetLanguage: string) => {
      const { jobId } = await fetch(`${base}/api/documents/${document.id}/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage }) }).then(r => r.json());
      for (let i = 0; i < 100; i++) {
        const job = await fetch(`${base}/api/jobs/${jobId}`).then(r => r.json());
        if (job.status !== 'queued' && job.status !== 'running') return job;
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      throw new Error('job did not finish');
    };
    const first = await run('zh-Hans');
    assert.equal(first.status, 'completed');
    assert.equal(glossaryCalls, 1);
    assert.ok(contexts.length >= 2);
    assert.ok(contexts.every(context => context?.includes('- base model -> 基座模型')));
    // A second run for the same document and language reuses the cached glossary without extracting again.
    const second = await run('zh-Hans');
    assert.equal(second.status, 'completed');
    assert.equal(glossaryCalls, 1);

    // If glossary extraction throws for another language, translation still completes cleanly.
    failGlossary = true;
    const third = await run('ja');
    assert.equal(third.status, 'completed');
    assert.equal(glossaryCalls, 2);
  } finally { api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
});

test('Docling keeps display formulas as images by default and supports local formula enrichment', async () => {
  const root = await mkdtemp(`${tmpdir()}/oit-formula-test-`), dataDir = `${root}/.data`;
  const worker = `${root}/fake-docling.sh`;
  // Records the formula mode it was started with, and returns one image and one LaTeX formula.
  await writeFile(worker, `#!/bin/sh\nprintf '%s' "$4" > "${root}/mode.txt"\nprintf 'FORMULAPNG' > "$3/formula-1.png"\ncat <<'JSON'\n${JSON.stringify({ pageCount: 1, blocks: [
    { type: 'paragraph', text: 'The return is defined as follows.', page: 1 },
    { type: 'formula', text: '', asset: 'formula-1.png', hint: 'Gt := ∞∑ k=0 γ kRt+k+1', page: 1 },
    { type: 'formula', text: 'E = mc^2', page: 1 },
    { type: 'formula', text: '', asset: 'formula-9.png', page: 1 },
  ] })}\nJSON\n`, { mode: 0o755 });
  const api = await createApp({ dataDir, provider: fixture, env: { PARSER: 'docling', DOCLING_PYTHON: worker } });
  const server = api.app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const { document } = await fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'lecture.pdf' }, body: '%PDF-1.7 fake' }).then(r => r.json());
    assert.equal(await readFile(`${root}/mode.txt`, 'utf8'), 'images', 'the slow formula model is off by default');
    const formulas = document.blocks.filter((block: { type: string }) => block.type === 'formula');
    assert.equal(formulas.length, 2, 'a formula with neither LaTeX nor a stored image is dropped');
    const [imageFormula, latexFormula] = formulas;
    assert.deepEqual([imageFormula.text, imageFormula.asset, imageFormula.hint], ['', 'formula-1.png', 'Gt := ∞∑ k=0 γ kRt+k+1']);
    assert.equal(latexFormula.text, 'E = mc^2');
    assert.equal(await fetch(`${base}/api/documents/${document.id}/assets/formula-1.png`).then(r => r.text()), 'FORMULAPNG');
    const html = await fetch(`${base}/api/documents/${document.id}/export?format=html&allowPartial=true`).then(r => r.text());
    assert.ok(html.includes(`<img src="data:image/png;base64,${Buffer.from('FORMULAPNG').toString('base64')}"`));
    assert.ok(html.includes('<annotation encoding="application/x-tex">E = mc^2</annotation>'));

    const local = await createApp({ dataDir: `${root}/local`, provider: fixture, env: { PARSER: 'docling', DOCLING_PYTHON: worker, DOCLING_FORMULAS: 'local' } });
    const localServer = local.app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => localServer.once('listening', resolve));
    await fetch(`http://127.0.0.1:${(localServer.address() as AddressInfo).port}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'lecture.pdf' }, body: '%PDF-1.7 fake' });
    await new Promise<void>(resolve => localServer.close(() => resolve()));
    assert.equal(await readFile(`${root}/mode.txt`, 'utf8'), 'local');
  } finally { api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); }
});

test('website job status long-poll wakes immediately when streamed progress arrives', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-longpoll-test-`);
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
  const secondGate = new Promise<void>(resolve => { releaseSecond = resolve; });
  const provider: Provider = {
    kind: 'stream-fixture', model: 'test', configured: true, batch: { maxSegments: 4, maxCharacters: 4000 },
    async translate(segments, _source, _target, _signal, _context, onResult) {
      await firstGate;
      onResult?.({ id: segments[0]!.id, text: 'First streamed' });
      await secondGate;
      onResult?.({ id: segments[1]!.id, text: 'Second streamed' });
      return [
        { id: segments[0]!.id, text: 'First streamed' },
        { id: segments[1]!.id, text: 'Second streamed' },
      ];
    },
  };
  const api = await createApp({ dataDir, provider });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const { jobId } = await fetch(`${base}/api/translation-jobs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetLanguage: 'zh-Hans', segments: [{ id: 's1', text: 'One' }, { id: 's2', text: 'Two' }] }),
    }).then(r => r.json());
    const t0 = Date.now();
    const waitOne = fetch(`${base}/api/jobs/${jobId}?after=0&wait=3000`).then(r => r.json());
    setTimeout(releaseFirst, 30);
    const snap1 = await waitOne;
    assert.equal(snap1.completed, 1);
    assert.equal(snap1.result.results[0].text, 'First streamed');
    assert.ok(Date.now() - t0 < 500, 'woke right after first segment instead of waiting full timeout');
    const waitTwo = fetch(`${base}/api/jobs/${jobId}?after=1&wait=3000`).then(r => r.json());
    setTimeout(releaseSecond, 30);
    const snap2 = await waitTwo;
    assert.equal(snap2.completed, 2);
    assert.equal(snap2.result.results[1].text, 'Second streamed');
    const finalSnap = snap2.status === 'completed'
      ? snap2
      : await fetch(`${base}/api/jobs/${jobId}?after=2&wait=3000`).then(r => r.json());
    assert.equal(finalSnap.status, 'completed');
    assert.equal(finalSnap.completed, 2);
  } finally { releaseFirst(); releaseSecond(); api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
});

test('identical content uploaded as TXT then HTML parses with format-isolated cache keys and supports source export', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-format-cache-`);
  const api = await createApp({ dataDir, provider: fixture });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const content = '<h1>Title</h1><p>Paragraph</p>';
    const txt = (await fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'notes.txt' }, body: content }).then(r => r.json())).document;
    const html = (await fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'notes.html' }, body: content }).then(r => r.json())).document;
    assert.equal(txt.format, 'txt');
    assert.deepEqual(txt.blocks.map((b: { text: string }) => b.text), [content]);
    assert.equal(html.format, 'html');
    assert.deepEqual(html.blocks.map((b: { type: string; text: string }) => [b.type, b.text]), [['heading', 'Title'], ['paragraph', 'Paragraph']]);

    // Source-only export works before translating and omits translations; bilingual export returns 409 with structured code.
    const sourceMd = await fetch(`${base}/api/documents/${html.id}/export?format=md&mode=source&targetLanguage=zh-Hans`);
    assert.equal(sourceMd.status, 200);
    assert.match(sourceMd.headers.get('content-disposition') ?? '', /notes-source\.md/);
    const mdText = await sourceMd.text();
    assert.match(mdText, /# Title[\s\S]*Paragraph/);
    assert.doesNotMatch(mdText, /Untranslated/);
    const bilingual = await fetch(`${base}/api/documents/${html.id}/export?format=md&mode=bilingual&targetLanguage=zh-Hans`);
    assert.equal(bilingual.status, 409);
    const conflict = await bilingual.json();
    assert.equal(conflict.code, 'translation_incomplete');
    assert.equal(conflict.missing, 2);
  } finally { api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
});

test('document endpoint reports activeJob while translating and supports full-text search across names, source, and translations', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-search-activejob-`);
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const running = new Promise<void>(resolve => { started = resolve; });
  const slowProvider: Provider = {
    kind: 'fixture', model: 'test', configured: true,
    async translate(segments) {
      started();
      await gate;
      return segments.map(segment => ({ ...segment, text: segment.text.includes('coastal') ? '海岸生态研究' : `译文: ${segment.text}` }));
    },
  };
  const api = await createApp({ dataDir, provider: slowProvider });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const docA = (await fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'botany.md' }, body: '# Flora\n\nA study of coastal plants.\n' }).then(r => r.json())).document;
    const docB = (await fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'physics.md' }, body: '# Quantum\n\nWavefunction collapse.\n' }).then(r => r.json())).document;

    const { jobId } = await fetch(`${base}/api/documents/${docA.id}/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'zh-Hans' }) }).then(r => r.json());
    await running;
    const mid = await fetch(`${base}/api/documents/${docA.id}?targetLanguage=zh-Hans`).then(r => r.json());
    assert.equal(mid.activeJob?.id, jobId);
    assert.equal(mid.activeJob?.status, 'running');
    const otherLang = await fetch(`${base}/api/documents/${docA.id}?targetLanguage=ja`).then(r => r.json());
    assert.equal(otherLang.activeJob, undefined);

    release();
    for (let i = 0; i < 100; i++) {
      const status = (await fetch(`${base}/api/jobs/${jobId}`).then(r => r.json())).status;
      if (status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    const after = await fetch(`${base}/api/documents/${docA.id}?targetLanguage=zh-Hans`).then(r => r.json());
    assert.equal(after.activeJob, undefined);

    // Search matches filename, source block text, and translated text, but not raw JSON schema keys.
    const byName = await fetch(`${base}/api/documents?q=physics`).then(r => r.json());
    assert.deepEqual(byName.documents.map((d: { id: string }) => d.id), [docB.id]);
    const bySource = await fetch(`${base}/api/documents?q=Wavefunction`).then(r => r.json());
    assert.deepEqual(bySource.documents.map((d: { id: string }) => d.id), [docB.id]);
    const byTranslation = await fetch(`${base}/api/documents?q=${encodeURIComponent('海岸生态')}`).then(r => r.json());
    assert.deepEqual(byTranslation.documents.map((d: { id: string }) => d.id), [docA.id]);
    const byJsonKey = await fetch(`${base}/api/documents?q=sourceHash`).then(r => r.json());
    assert.deepEqual(byJsonKey.documents, []);
  } finally { release?.(); api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
});
