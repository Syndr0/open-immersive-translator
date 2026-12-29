import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { zipSync, strToU8 } from 'fflate';
import { isTranslatable, type Provider } from '@oit/core';
import { createApp } from '../src/app.ts';

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const fixture: Provider = { kind: 'fixture', model: 'test', configured: true, async translate(segments) { return segments; } };

/** A PDF with one line of real text per page, so the text-layer fallback can read it. */
function pagesPdf(lines: string[]): Buffer {
  const objects: string[] = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids: number[] = [];
  for (const line of lines) {
    const stream = `BT /F1 12 Tf 72 720 Td (${line}) Tj ET`;
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    const content = objects.length;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
    kids.push(objects.length);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.map(kid => `${kid} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let body = '%PDF-1.7\n';
  const offsets = objects.map((object, index) => { const offset = body.length; body += `${index + 1} 0 obj\n${object}\nendobj\n`; return offset; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${body}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

/**
 * A stand-in for MinerU's task API that reads only the requested pages. The first
 * task finishes at once; later ones wait until released, or fail when told to.
 */
async function fakeMineru(total: number, options: { failFrom?: number; runOnto?: number; rejectOcrMode?: boolean; cutText?: string } = {}) {
  const ranges: string[] = [];
  const modes: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const tasks = new Map<string, { start: number; end: number }>();
  const server = createServer((request, response) => {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', async () => {
      const send = (body: unknown) => { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(body)); };
      const url = request.url!;
      if (request.method === 'POST' && url === '/v1/tasks') {
        const body = JSON.parse(Buffer.concat(chunks).toString());
        modes.push(body.ocr_mode ?? 'none');
        // An older MinerU rejects options it does not know.
        if (options.rejectOcrMode && body.ocr_mode) { response.statusCode = 422; return send({ detail: 'extra fields not permitted' }); }
        const range = body.page_range || `1-${total}`;
        ranges.push(body.page_range ?? '');
        const [start, end] = range.split('-').map(Number);
        const id = `job_${tasks.size}`;
        tasks.set(id, { start, end });
        return send({ task_id: id, status: 'waiting-file', files: [{ status: 'waiting-file', upload: { url: `${origin}/v1/tasks/${id}/upload` } }] });
      }
      if (request.method === 'PUT') return send({ status: 'pending' });
      const status = /^\/v1\/tasks\/(job_\d+)$/.exec(url);
      if (status) {
        const task = tasks.get(status[1]!)!;
        if (task.start > 1) await gate;
        if (options.failFrom !== undefined && task.start >= options.failFrom) return send({ task_id: status[1], status: 'failed', files: [{ status: 'failed', error: { message: 'out of memory' } }] });
        return send({ task_id: status[1], status: 'completed', files: [{ status: 'completed', result_url: `${origin}/v1/results/${status[1]}` }] });
      }
      const result = /^\/v1\/results\/(job_\d+)$/.exec(url);
      if (result) {
        const { start, end } = tasks.get(result[1]!)!;
        const pages = [];
        const files: Record<string, Uint8Array> = {};
        for (let page = start; page <= end; page++) {
          files[`images/page_${page - 1}_equation_1.jpg`] = jpeg;
          pages.push({ page_idx: page - 1, blocks: [
            { type: 'text', content: page === options.runOnto ? `continued on page ${page}.` : page + 1 === options.runOnto ? options.cutText ?? `MinerU text of page ${page} that is` : `MinerU text of page ${page}.` },
            // A paragraph that runs onto the next page ends its page.
            ...(page + 1 === options.runOnto ? options.cutText ? [{ type: 'page_footnote', content: 'A footnote.' }] : [] : [{ type: 'equation', content: `x_{${page}}`, image_source: `images/page_${page - 1}_equation_1.jpg` }]),
          ] });
        }
        files['structured_content.json'] = strToU8(JSON.stringify({ metadata: { document: { page_count: total } }, pages }));
        response.setHeader('Content-Type', 'application/zip');
        return response.end(Buffer.from(zipSync(files)));
      }
      response.statusCode = 404; response.end();
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, ranges, modes, release: () => release(), url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function serve(mineruUrl: string, env: NodeJS.ProcessEnv = {}, provider = fixture) {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-chunks-test-`);
  // MinerU's own classifier is not installed in tests unless a test supplies a stand-in.
  const api = await createApp({ dataDir, provider, env: { PARSER: 'mineru', MINERU_URL: mineruUrl, MINERU_PYTHON: `${dataDir}/no-python`, ...env } });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const stop = async () => { await api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); };
  return { api, base, stop };
}
const upload = (base: string, pdf: Buffer) => fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'paper.pdf' }, body: new Uint8Array(pdf) });
const until = async <T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> => {
  for (let attempt = 0; attempt < 300; attempt++) { const value = await read(); if (done(value)) return value; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw new Error('Condition not reached');
};
const texts = (document: { blocks: Array<{ type: string; text: string }> }) => document.blocks.filter(block => block.type === 'paragraph').map(block => block.text);

test('a long PDF answers after its first pages and the rest arrive in the background', async () => {
  const mineru = await fakeMineru(12);
  const { base, stop } = await serve(mineru.url);
  try {
    const response = await upload(base, pagesPdf(Array.from({ length: 12 }, (_, index) => `Text layer ${index + 1}`)));
    assert.equal(response.status, 201);
    const { document } = await response.json();
    // Pages 1–2 are in; the upload did not wait for pages 3–12.
    assert.deepEqual(document.parsing, { pages: 2, total: 12 });
    assert.deepEqual(texts(document), ['MinerU text of page 1.', 'MinerU text of page 2.']);
    assert.equal(document.pageCount, 12);
    mineru.release();
    const finished = (await until(() => fetch(`${base}/api/documents/${document.id}`).then(r => r.json()), body => !body.document.parsing)).document;
    assert.deepEqual([...mineru.ranges].sort(), ['1-2', '11-12', '3-10']);
    assert.deepEqual(texts(finished), Array.from({ length: 12 }, (_, index) => `MinerU text of page ${index + 1}.`));
    // Earlier blocks keep their IDs as pages are added, and every formula image is served.
    assert.deepEqual(finished.blocks.slice(0, document.blocks.length).map((block: { id: string }) => block.id), document.blocks.map((block: { id: string }) => block.id));
    const formulas = finished.blocks.filter((block: { type: string }) => block.type === 'formula');
    assert.equal(formulas.length, 12);
    for (const formula of formulas) assert.equal((await fetch(`${base}/api/documents/${document.id}/assets/${formula.asset}`)).status, 200);
    assert.deepEqual(finished.warnings, []);

    // A second upload of the same file reuses the finished result without reading it again.
    const again = await (await upload(base, pagesPdf(Array.from({ length: 12 }, (_, index) => `Text layer ${index + 1}`)))).json();
    assert.equal(mineru.ranges.length, 3);
    assert.equal(again.document.parsing, undefined);
    assert.deepEqual(texts(again.document), texts(finished));
  } finally { mineru.release(); await stop(); await new Promise<void>(resolve => mineru.server.close(() => resolve())); }
});

test('pages MinerU cannot finish are read from the text layer, with a note, and not cached', async () => {
  const mineru = await fakeMineru(5, { failFrom: 3 });
  const { base, stop } = await serve(mineru.url);
  const pdf = pagesPdf(['Layer one', 'Layer two', 'Layer three', 'Layer four', 'Layer five']);
  try {
    const { document } = await (await upload(base, pdf)).json();
    mineru.release();
    const finished = (await until(() => fetch(`${base}/api/documents/${document.id}`).then(r => r.json()), body => !body.document.parsing)).document;
    assert.deepEqual(texts(finished), ['MinerU text of page 1.', 'MinerU text of page 2.', 'Layer three', 'Layer four', 'Layer five']);
    assert.match(finished.warnings[0], /^MinerU stopped at page 3 \(.*out of memory.*\), so pages 3–5 were read from the text layer/);
    await (await upload(base, pdf)).json();
    assert.equal(mineru.ranges.filter(range => range === '1-2').length, 2, 'an incomplete read is not reused');
  } finally { mineru.release(); await stop(); await new Promise<void>(resolve => mineru.server.close(() => resolve())); }
});

test('deleting a document while it is being read stops the reading', async () => {
  const mineru = await fakeMineru(9);
  const { api, base, stop } = await serve(mineru.url);
  try {
    const { document } = await (await upload(base, pagesPdf(Array.from({ length: 9 }, (_, index) => `Layer ${index}`)))).json();
    assert.equal((await fetch(`${base}/api/documents/${document.id}`, { method: 'DELETE' })).status, 204);
    mineru.release();
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(await api.store.load(document.id), undefined);
    assert.deepEqual(await api.store.list(), []);
    assert.ok(mineru.ranges.length <= 2, 'no further pages are requested');
  } finally { mineru.release(); await stop(); await new Promise<void>(resolve => mineru.server.close(() => resolve())); }
});

test('a PDF can be translated while it is still being read, and a paragraph that runs onto the next page is translated whole', async () => {
  const mineru = await fakeMineru(5, { runOnto: 3 });
  const { base, stop } = await serve(mineru.url);
  try {
    const { document } = await (await upload(base, pagesPdf(['One', 'Two', 'Three', 'Four', 'Five']))).json();
    assert.deepEqual(document.parsing, { pages: 2, total: 5 });
    const started = await fetch(`${base}/api/documents/${document.id}/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'fr' }) });
    assert.equal(started.status, 202);
    const { jobId } = await started.json();
    const job = () => fetch(`${base}/api/jobs/${jobId}`).then(r => r.json());
    // Page 1 is translated now; the last paragraph read so far waits, as it may go on.
    const translated = await until(() => fetch(`${base}/api/documents/${document.id}?targetLanguage=fr`).then(r => r.json()), body => Object.keys(body.translations?.units ?? {}).length > 0);
    assert.deepEqual(Object.values(translated.translations.units), ['MinerU text of page 1.']);
    const early = await job();
    assert.equal(early.status, 'running');
    // Two of five pages are read: the total counts blocks expected on the other three,
    // so one block done is a small share, not most of the job.
    assert.ok(early.total >= 4, `estimated total ${early.total}`);
    assert.ok(early.progress > 0 && early.progress <= 0.25, `progress ${early.progress}`);

    mineru.release();
    const finished = await until(job, value => value.status !== 'running' && value.status !== 'queued');
    assert.equal(finished.status, 'completed');
    const { document: full, translations } = await (await fetch(`${base}/api/documents/${document.id}?targetLanguage=fr`)).json();
    assert.equal(full.parsing, undefined);
    const blocks = full.blocks.filter(isTranslatable);
    assert.equal(finished.total, blocks.length);
    assert.equal(finished.completed, blocks.length);
    assert.equal(finished.progress, 1);
    // The fixture provider echoes its input, so each translation is the block's final text.
    assert.deepEqual(blocks.map((block: { id: string }) => translations.units[block.id]), blocks.map((block: { text: string }) => block.text));
    assert.ok(blocks.some((block: { text: string }) => block.text === 'MinerU text of page 2 that is continued on page 3.'));
  } finally { mineru.release(); await stop(); await new Promise<void>(resolve => mineru.server.close(() => resolve())); }
});

test('a late translation of half a paragraph never replaces the translation of the whole one', async () => {
  // `et al.` looks like the end of a sentence, so this half is sent before the rest of it is read.
  const half = 'MinerU text of page 2 by Kim et al.', whole = `${half} continued on page 3.`;
  const mineru = await fakeMineru(5, { runOnto: 3, cutText: half });
  let answer!: () => void, asked = false;
  const slow = new Promise<void>(resolve => { answer = resolve; });
  const { base, stop } = await serve(mineru.url, {}, { ...fixture, async translate(segments) {
    if (segments.some(segment => segment.text === half)) { asked = true; await slow; }
    return segments;
  } });
  try {
    const { document } = await (await upload(base, pagesPdf(['One', 'Two', 'Three', 'Four', 'Five']))).json();
    const { jobId } = await (await fetch(`${base}/api/documents/${document.id}/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'fr' }) })).json();
    await until(async () => asked, value => value);
    mineru.release();
    const units = () => fetch(`${base}/api/documents/${document.id}?targetLanguage=fr`).then(r => r.json()).then(body => Object.values(body.translations?.units ?? {}));
    await until(units, values => values.includes(whole));
    answer();
    const finished = await until(() => fetch(`${base}/api/jobs/${jobId}`).then(r => r.json()), value => value.status !== 'running' && value.status !== 'queued');
    assert.equal(finished.status, 'completed');
    assert.equal(finished.completed, finished.total);
    const values = await units();
    assert.ok(values.includes(whole));
    assert.ok(!values.includes(half));
  } finally { answer(); mineru.release(); await stop(); await new Promise<void>(resolve => mineru.server.close(() => resolve())); }
});

/** Stands in for MinerU's Python: reads the PDF from stdin and answers as its classifier would. */
async function fakeClassifier(answer: string) {
  const folder = await mkdtemp(`${tmpdir()}/oit-classify-test-`);
  const python = `${folder}/python`;
  await writeFile(python, `#!/bin/sh\ncat > /dev/null\necho "a log line"\necho ${answer}\n`);
  await chmod(python, 0o755);
  return { folder, python };
}

test('when MinerU trusts the whole file\'s text layer, every part is read from it', async () => {
  const mineru = await fakeMineru(12);
  const { folder, python } = await fakeClassifier('txt');
  const { base, stop } = await serve(mineru.url, { MINERU_PYTHON: python });
  try {
    const { document } = await (await upload(base, pagesPdf(Array.from({ length: 12 }, (_, index) => `Layer ${index + 1}`)))).json();
    mineru.release();
    await until(() => fetch(`${base}/api/documents/${document.id}`).then(r => r.json()), body => !body.document.parsing);
    assert.deepEqual([...mineru.ranges].sort(), ['1-2', '11-12', '3-10']);
    assert.deepEqual(mineru.modes, ['txt', 'txt', 'txt']);
  } finally { mineru.release(); await stop(); await rm(folder, { recursive: true, force: true }); await new Promise<void>(resolve => mineru.server.close(() => resolve())); }
});

test('a file MinerU would read by OCR leaves each part to MinerU as before', async () => {
  const mineru = await fakeMineru(5);
  const { folder, python } = await fakeClassifier('ocr');
  const { base, stop } = await serve(mineru.url, { MINERU_PYTHON: python });
  try {
    const { document } = await (await upload(base, pagesPdf(['One', 'Two', 'Three', 'Four', 'Five']))).json();
    mineru.release();
    await until(() => fetch(`${base}/api/documents/${document.id}`).then(r => r.json()), body => !body.document.parsing);
    assert.deepEqual(mineru.modes, ['none', 'none']);
  } finally { mineru.release(); await stop(); await rm(folder, { recursive: true, force: true }); await new Promise<void>(resolve => mineru.server.close(() => resolve())); }
});

test('without MinerU\'s classifier, MinerU decides each part itself as before', async () => {
  const mineru = await fakeMineru(5);
  const { base, stop } = await serve(mineru.url);
  try {
    const { document } = await (await upload(base, pagesPdf(['One', 'Two', 'Three', 'Four', 'Five']))).json();
    mineru.release();
    await until(() => fetch(`${base}/api/documents/${document.id}`).then(r => r.json()), body => !body.document.parsing);
    // The option is left out, so MinerU behaves exactly as it did before it was added.
    assert.deepEqual(mineru.modes, ['none', 'none']);
  } finally { mineru.release(); await stop(); await new Promise<void>(resolve => mineru.server.close(() => resolve())); }
});

test('a MinerU that does not know the reading-mode option still reads every page', async () => {
  const mineru = await fakeMineru(5, { rejectOcrMode: true });
  const { folder, python } = await fakeClassifier('txt');
  const { base, stop } = await serve(mineru.url, { MINERU_PYTHON: python });
  try {
    const { document } = await (await upload(base, pagesPdf(['One', 'Two', 'Three', 'Four', 'Five']))).json();
    mineru.release();
    const finished = (await until(() => fetch(`${base}/api/documents/${document.id}`).then(r => r.json()), body => !body.document.parsing)).document;
    assert.deepEqual(texts(finished), Array.from({ length: 5 }, (_, index) => `MinerU text of page ${index + 1}.`));
    assert.deepEqual(finished.warnings, []);
    assert.deepEqual(mineru.modes, ['txt', 'none', 'txt', 'none']);
  } finally { mineru.release(); await stop(); await rm(folder, { recursive: true, force: true }); await new Promise<void>(resolve => mineru.server.close(() => resolve())); }
});

test('export refuses an in-progress PDF with 409 parsing_incomplete until all pages arrive', async () => {
  const mineru = await fakeMineru(6);
  const { base, stop } = await serve(mineru.url);
  try {
    const { document } = await (await upload(base, pagesPdf(['P1', 'P2', 'P3', 'P4', 'P5', 'P6']))).json();
    assert.deepEqual(document.parsing, { pages: 2, total: 6 });
    const early = await fetch(`${base}/api/documents/${document.id}/export?format=md&mode=source`);
    assert.equal(early.status, 409);
    assert.equal((await early.json()).code, 'parsing_incomplete');
    const explicitPartial = await fetch(`${base}/api/documents/${document.id}/export?format=md&mode=source&allowPartial=true`);
    assert.equal(explicitPartial.status, 200);
    mineru.release();
    await until(() => fetch(`${base}/api/documents/${document.id}`).then(r => r.json()), body => !body.document.parsing);
    const complete = await fetch(`${base}/api/documents/${document.id}/export?format=md&mode=source`);
    assert.equal(complete.status, 200);
    assert.match(await complete.text(), /MinerU text of page 6\./);
  } finally { mineru.release(); await stop(); await new Promise<void>(resolve => mineru.server.close(() => resolve())); }
});
