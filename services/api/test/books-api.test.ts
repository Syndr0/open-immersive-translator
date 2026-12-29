import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { chapterProgress, translatableBlocks, type Provider, type SourceDocument } from '@oit/core';
import { createApp } from '../src/app.ts';
import { parseDocument, spliceChapterBlocks } from '../src/parser.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function sampleEpub(): Buffer {
  const container = `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  const opf = `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:book-api</dc:identifier><dc:title>Deep Learning Foundations</dc:title><dc:creator>I. Author</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="cov" href="images/cover.png" media-type="image/png" properties="cover-image"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`;
  const nav = `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">Chapter 1: Tensors</a></li><li><a href="c2.xhtml">Chapter 2: Backpropagation</a></li></ol></nav></body></html>`;
  const c1 = `<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter 1: Tensors</h1><p>Definition 1.1: A tensor generalizes scalars, vectors, and matrices with rank $k$.</p><p>Each axis has a fixed dimension.</p></body></html>`;
  const c2 = `<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter 2: Backpropagation</h1><p>Theorem 2.1: Reverse-mode automatic differentiation computes all gradients in one backward pass.</p><p>Keep gradients bounded during training.</p></body></html>`;
  return Buffer.from(zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(container),
    'OEBPS/content.opf': strToU8(opf),
    'OEBPS/nav.xhtml': strToU8(nav),
    'OEBPS/c1.xhtml': strToU8(c1),
    'OEBPS/c2.xhtml': strToU8(c2),
    'OEBPS/images/cover.png': new Uint8Array(PNG),
  }));
}

/** Builds a valid PDF with embedded `/Outlines` bookmarks pointing to specific pages. */
function outlinedTextbookPdf(): Buffer {
  const s1 = 'BT /F1 16 Tf 72 720 Td (Chapter 1 Mechanics) Tj /F1 12 Tf 0 -30 Td (Newton established the laws of motion.) Tj ET';
  const numbered: string[] = [];
  const push = (value: string) => { numbered.push(value); return numbered.length; };
  // 1: Catalog (placeholder), 2: Pages (placeholder), 3: Font
  push(''); push(''); push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const c1 = push(`<< /Length ${s1.length} >>\nstream\n${s1}\nendstream`);
  const p1 = push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${c1} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
  const s2 = 'BT /F1 16 Tf 72 720 Td (Chapter 2 Thermodynamics) Tj /F1 12 Tf 0 -30 Td (Entropy never decreases in isolated systems.) Tj ET';
  const c2 = push(`<< /Length ${s2.length} >>\nstream\n${s2}\nendstream`);
  const p2 = push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${c2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
  // 8: Outlines root, 9: Outline item 1, 10: Outline item 2, 11: Info
  const outlinesRoot = push('');
  const o1 = push(`<< /Title (Chapter 1 Mechanics) /Parent ${outlinesRoot} 0 R /Next ${outlinesRoot + 2} 0 R /Dest [${p1} 0 R /XYZ 0 792 0] >>`);
  const o2 = push(`<< /Title (Chapter 2 Thermodynamics) /Parent ${outlinesRoot} 0 R /Prev ${o1} 0 R /Dest [${p2} 0 R /XYZ 0 792 0] >>`);
  const info = push('<< /Title (Physics Textbook) /Author (R. Feynman) >>');
  numbered[outlinesRoot - 1] = `<< /Type /Outlines /First ${o1} 0 R /Last ${o2} 0 R /Count 2 >>`;
  numbered[1] = `<< /Type /Pages /Kids [${p1} 0 R ${p2} 0 R] /Count 2 >>`;
  numbered[0] = `<< /Type /Catalog /Pages 2 0 R /Outlines ${outlinesRoot} 0 R >>`;

  let body = '%PDF-1.7\n';
  const offsets = numbered.map((obj, idx) => { const off = body.length; body += `${idx + 1} 0 obj\n${obj}\nendobj\n`; return off; });
  const xref = body.length;
  body += `xref\n0 ${numbered.length + 1}\n0000000000 65535 f \n${offsets.map(off => `${String(off).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${body}trailer\n<< /Size ${numbered.length + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

async function waitJob(base: string, jobId: string) {
  for (let i = 0; i < 150; i++) {
    const job = await fetch(`${base}/api/jobs/${jobId}`).then(r => r.json());
    if (job.status !== 'queued' && job.status !== 'running') return job;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Job timed out');
}

test('EPUB book imports, serves cover, translates chapter-by-chapter with shared book glossary, resumes without retranslating, and exports EPUB 3', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-book-api-`);
  const translatedIds: string[] = [];
  const contextsSeen: Array<string | undefined> = [];
  let glossaryCalls = 0;
  const provider: Provider = {
    kind: 'fixture',
    model: 'book-test',
    configured: true,
    batch: { maxSegments: 2, maxCharacters: 4000 },
    async extractGlossary(sample) {
      glossaryCalls++;
      assert.match(sample, /Chapter 1: Tensors/);
      assert.match(sample, /Chapter 2: Backpropagation/);
      return 'Glossary:\ntensor=张量\nbackpropagation=反向传播';
    },
    async translate(segments, _source, target, _signal, context) {
      contextsSeen.push(context);
      for (const s of segments) translatedIds.push(s.id);
      return segments.map(s => ({ id: s.id, text: `${target}: ${s.text}` }));
    },
  };
  const api = await createApp({ dataDir, provider });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const upload = await fetch(`${base}/api/documents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'deep-learning.epub' },
      body: new Uint8Array(sampleEpub()),
    });
    assert.equal(upload.status, 201);
    const { document } = await upload.json();
    assert.equal(document.kind, 'book');
    assert.equal(document.chapters.length, 2);
    assert.equal(document.metadata.coverAsset, 'cover.png');

    // Cover image is served through the asset route, and library lists book summary with chapterCount.
    const cover = await fetch(`${base}/api/documents/${document.id}/assets/cover.png`);
    assert.equal(cover.status, 200);
    const { documents } = await fetch(`${base}/api/documents`).then(r => r.json());
    assert.equal(documents[0].kind, 'book');
    assert.equal(documents[0].chapterCount, 2);

    // Chapter-scoped fetch returns only Chapter 2 blocks plus whole-book chapterProgress.
    const ch2View = await fetch(`${base}/api/documents/${document.id}?targetLanguage=zh-Hans&chapterId=ch-2`).then(r => r.json());
    assert.equal(ch2View.chapterId, 'ch-2');
    assert.equal(ch2View.document.blocks.length, 3);
    assert.deepEqual(ch2View.chapterProgress, { 'ch-1': { translated: 0, total: 3 }, 'ch-2': { translated: 0, total: 3 } });

    // Translate Chapter 1 only: book glossary extracted once, only Chapter 1's 3 blocks translated.
    const startCh1 = await fetch(`${base}/api/documents/${document.id}/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetLanguage: 'zh-Hans', chapterId: 'ch-1', resume: true }),
    }).then(r => r.json());
    const job1 = await waitJob(base, startCh1.jobId);
    assert.equal(job1.status, 'completed');
    assert.equal(job1.chapterId, 'ch-1');
    assert.equal(glossaryCalls, 1);
    assert.equal(translatedIds.length, 3);
    assert.ok(contextsSeen.some(ctx => ctx?.includes('tensor=张量') && ctx?.includes('Chapter: Chapter 1: Tensors')));

    // Partial export of whole book fails without allowPartial, succeeds for completed Chapter 1.
    assert.equal((await fetch(`${base}/api/documents/${document.id}/export?format=epub&targetLanguage=zh-Hans`)).status, 409);
    const ch1Epub = await fetch(`${base}/api/documents/${document.id}/export?format=epub&targetLanguage=zh-Hans&chapterId=ch-1`);
    assert.equal(ch1Epub.status, 200);

    // Resume whole book: skips the 3 already-translated Chapter 1 blocks and reuses cached book glossary.
    translatedIds.length = 0;
    const startBook = await fetch(`${base}/api/documents/${document.id}/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetLanguage: 'zh-Hans', resume: true }),
    }).then(r => r.json());
    const job2 = await waitJob(base, startBook.jobId);
    assert.equal(job2.status, 'completed');
    assert.equal(glossaryCalls, 1, 'cached book glossary is reused across chapters');
    assert.equal(translatedIds.length, 3, 'only Chapter 2 blocks are sent on resume');

    // Full EPUB 3 export succeeds and contains both translated chapters and embedded cover.
    const exported = await fetch(`${base}/api/documents/${document.id}/export?format=epub&targetLanguage=zh-Hans&mode=bilingual`);
    assert.equal(exported.status, 200);
    assert.equal(exported.headers.get('content-type'), 'application/epub+zip');
    const bytes = new Uint8Array(await exported.arrayBuffer());
    const unpacked = unzipSync(bytes);
    assert.ok(unpacked['OEBPS/chapter-001.xhtml']);
    assert.ok(unpacked['OEBPS/chapter-002.xhtml']);
    assert.match(strFromU8(unpacked['OEBPS/chapter-002.xhtml']!), /zh-Hans: Theorem 2\.1/);
  } finally {
    await api.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('PDF textbook imports extract embedded PDF outline bookmarks and metadata as chapters', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-pdf-book-`);
  const provider: Provider = { kind: 'fixture', model: 'test', configured: true, async translate(segments) { return segments; } };
  const api = await createApp({ dataDir, provider });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const upload = await fetch(`${base}/api/documents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'physics.pdf', 'X-Document-Kind': 'book' },
      body: new Uint8Array(outlinedTextbookPdf()),
    });
    assert.equal(upload.status, 201);
    const { document } = await upload.json();
    assert.equal(document.kind, 'book');
    assert.equal(document.metadata?.title, 'Physics Textbook');
    assert.equal(document.metadata?.author, 'R. Feynman');
    assert.deepEqual(document.chapters?.map((c: { id: string; title: string; startPage?: number }) => [c.id, c.title, c.startPage]), [
      ['ch-1', 'Chapter 1 Mechanics', 1],
      ['ch-2', 'Chapter 2 Thermodynamics', 2],
    ]);
  } finally {
    await api.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dataDir, { recursive: true, force: true });
  }
});

/** Builds an N-page outlined PDF so deferred MinerU textbook parsing (>= 40 pages) can be tested end-to-end. */
function longOutlinedPdf(totalPages: number, chapterStarts: Array<{ title: string; page: number }>, firstPage = ['Page 1 content.']): Buffer {
  const numbered: string[] = [];
  const push = (value: string) => { numbered.push(value); return numbered.length; };
  push(''); push(''); push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageObjs: number[] = [];
  for (let p = 1; p <= totalPages; p++) {
    const lines = p === 1 ? firstPage : [`Page ${p} content.`];
    const stream = `BT /F1 12 Tf 72 720 Td ${lines.map(line => `(${line}) Tj 0 -16 Td`).join(' ')} ET`;
    const c = push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    pageObjs.push(push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${c} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`));
  }
  const outlinesRoot = push('');
  const outlineObjs: number[] = [];
  for (let i = 0; i < chapterStarts.length; i++) outlineObjs.push(push(''));
  for (let i = 0; i < chapterStarts.length; i++) {
    const item = chapterStarts[i]!;
    const prev = i > 0 ? `/Prev ${outlineObjs[i - 1]} 0 R ` : '';
    const next = i + 1 < chapterStarts.length ? `/Next ${outlineObjs[i + 1]} 0 R ` : '';
    numbered[outlineObjs[i]! - 1] = `<< /Title (${item.title}) /Parent ${outlinesRoot} 0 R ${prev}${next}/Dest [${pageObjs[item.page - 1]} 0 R /XYZ 0 792 0] >>`;
  }
  const info = push('<< /Title (Long RL Textbook) /Author (R. Sutton) >>');
  numbered[outlinesRoot - 1] = `<< /Type /Outlines /First ${outlineObjs[0]} 0 R /Last ${outlineObjs.at(-1)} 0 R /Count ${outlineObjs.length} >>`;
  numbered[1] = `<< /Type /Pages /Kids [${pageObjs.map(id => `${id} 0 R`).join(' ')}] /Count ${totalPages} >>`;
  numbered[0] = `<< /Type /Catalog /Pages 2 0 R /Outlines ${outlinesRoot} 0 R >>`;
  let body = '%PDF-1.7\n';
  const offsets = numbered.map((obj, idx) => { const off = body.length; body += `${idx + 1} 0 obj\n${obj}\nendobj\n`; return off; });
  const xref = body.length;
  body += `xref\n0 ${numbered.length + 1}\n0000000000 65535 f \n${offsets.map(off => `${String(off).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${body}trailer\n<< /Size ${numbered.length + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

test('spliceChapterBlocks maintains chapter ordering and stable block IDs regardless of parse order', () => {
  const base: SourceDocument = {
    id: 'doc-1', name: 'rl.pdf', format: 'pdf', kind: 'book', sourceHash: 'h', pageCount: 60, createdAt: '2026-01-01T00:00:00Z', warnings: [],
    blocks: [],
    chapters: [
      { id: 'ch-1', title: 'Ch 1', level: 1, startBlock: 0, endBlock: 0, startPage: 1, endPage: 20, parsed: false },
      { id: 'ch-2', title: 'Ch 2', level: 1, startBlock: 0, endBlock: 0, startPage: 21, endPage: 40, parsed: false },
      { id: 'ch-3', title: 'Ch 3', level: 1, startBlock: 0, endBlock: 0, startPage: 41, endPage: 60, parsed: false },
    ],
  };
  const afterCh3 = spliceChapterBlocks(base, 'ch-3', [{ id: 'c3-0', type: 'paragraph', text: 'Three', page: 41 }]);
  const afterCh1 = spliceChapterBlocks(afterCh3, 'ch-1', [{ id: 'c1-0', type: 'heading', text: 'One', level: 1, page: 1 }, { id: 'c1-1', type: 'paragraph', text: 'One body', page: 2 }]);
  const afterCh2 = spliceChapterBlocks(afterCh1, 'ch-2', [{ id: 'c2-0', type: 'paragraph', text: 'Two', page: 21 }]);
  assert.deepEqual(afterCh2.blocks.map(b => b.id), ['c1-0', 'c1-1', 'c2-0', 'c3-0']);
  assert.deepEqual(afterCh2.chapters?.map(c => [c.id, c.startBlock, c.endBlock, c.parsed]), [
    ['ch-1', 0, 2, true],
    ['ch-2', 2, 3, true],
    ['ch-3', 3, 4, true],
  ]);
});

/** The API with a stand-in for MinerU, whose uploads wait for `held`. */
async function startBookApi(held: () => Promise<void> = async () => {}) {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-deferred-pdf-`);
  const requestedRanges: string[] = [];
  let taskCounter = 0;
  const taskArchive = new Map<string, Uint8Array>();
  const mineru = createServer((request, response) => {
    const origin = `http://127.0.0.1:${(mineru.address() as AddressInfo).port}`;
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const send = (body: unknown) => { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(body)); };
      if (request.url === '/v1/health') return send({ status: 'ok' });
      if (request.method === 'POST' && request.url === '/v1/tasks') {
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { page_range?: string };
        const range = payload.page_range ?? '';
        requestedRanges.push(range);
        const id = `job_${++taskCounter}`;
        const startPage = Math.max(1, Number(range.split('-')[0]) || 1);
        const result = {
          metadata: { document: { page_count: 45 } },
          pages: [{
            page_idx: startPage - 1,
            blocks: [
              { type: 'paragraph_title', level: 2, content: `Section on page ${startPage}` },
              { type: 'text', content: `Bellman equation on page ${startPage} with $v_\\pi(s)$.` },
              { type: 'equation', content: 'v_\\pi(s) = \\sum_a \\pi(a|s) q_\\pi(s, a)', image_source: 'images/eq.png' },
            ],
          }],
        };
        taskArchive.set(id, zipSync({ 'structured_content.json': strToU8(JSON.stringify(result)), 'images/eq.png': new Uint8Array(PNG) }));
        return send({ task_id: id, status: 'waiting-file', files: [{ file_id: `f_${id}`, status: 'waiting-file', upload: { url: `${origin}/v1/tasks/${id}/uploads/f_${id}` } }] });
      }
      if (request.method === 'PUT') { void held().then(() => send({ status: 'pending' })); return; }
      const statusMatch = /^\/v1\/tasks\/(job_\d+)$/.exec(request.url ?? '');
      if (statusMatch) return send({ task_id: statusMatch[1], status: 'completed', files: [{ status: 'completed', result_url: `${origin}/v1/files/${statusMatch[1]}/content` }] });
      const fileMatch = /^\/v1\/files\/(job_\d+)\/content$/.exec(request.url ?? '');
      if (fileMatch) { response.setHeader('Content-Type', 'application/zip'); return response.end(Buffer.from(taskArchive.get(fileMatch[1]!)!)); }
      response.statusCode = 404; response.end();
    });
  });
  await new Promise<void>(resolve => mineru.listen(0, '127.0.0.1', resolve));
  const provider: Provider = {
    kind: 'fixture', model: 'test', configured: true,
    async translate(segments, _s, target) { return segments.map(s => ({ id: s.id, text: `[${target}] ${s.text}` })); },
  };
  const api = await createApp({
    dataDir,
    provider,
    env: { PARSER: 'mineru', MINERU_URL: `http://127.0.0.1:${(mineru.address() as AddressInfo).port}`, MINERU_CHUNK_PAGES: '15' },
  });
  const server = api.app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const close = async () => {
    await api.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await new Promise<void>(resolve => mineru.close(() => resolve()));
    await rm(dataDir, { recursive: true, force: true });
  };
  return { base, requestedRanges, close };
}

test('large outlined PDFs with MinerU open instantly with deferred chapters and parse only requested chapter pages on demand', async () => {
  const { base, requestedRanges, close } = await startBookApi();
  try {
    const pdf = longOutlinedPdf(45, [
      { title: 'Chapter 1 Introduction', page: 1 },
      { title: 'Chapter 2 Bandits', page: 16 },
      { title: 'Chapter 3 Dynamic Programming', page: 31 },
    ]);
    const upload = await fetch(`${base}/api/documents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'rlbook.pdf', 'X-Document-Kind': 'book' },
      body: new Uint8Array(pdf),
    });
    assert.equal(upload.status, 201);
    const { document } = await upload.json();
    assert.equal(document.kind, 'book');
    assert.equal(document.pageCount, 45);
    assert.equal(document.blocks.length, 0);
    assert.equal(requestedRanges.length, 0, 'upload opens instantly without sending all 45 pages to MinerU');
    assert.deepEqual(document.chapters.map((c: { id: string; startPage: number; endPage: number; parsed: boolean }) => [c.id, c.startPage, c.endPage, c.parsed]), [
      ['ch-1', 1, 15, false],
      ['ch-2', 16, 30, false],
      ['ch-3', 31, 45, false],
    ]);

    // Exporting an unparsed chapter is rejected cleanly with 409.
    assert.equal((await fetch(`${base}/api/documents/${document.id}/export?format=epub&targetLanguage=zh-Hans&chapterId=ch-3`)).status, 409);

    // Translating Chapter 3 directly parses ONLY pages 31-45 on demand, then translates them.
    const started = await fetch(`${base}/api/documents/${document.id}/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetLanguage: 'zh-Hans', chapterId: 'ch-3', resume: true }),
    }).then(r => r.json());
    const job = await waitJob(base, started.jobId);
    assert.equal(job.status, 'completed');
    assert.deepEqual(requestedRanges, ['31-45']);

    // Chapter 3 is now parsed and translated; Chapter 1 & 2 remain deferred, and Chapter 3 exports cleanly to EPUB 3.
    const ch3View = await fetch(`${base}/api/documents/${document.id}?targetLanguage=zh-Hans&chapterId=ch-3`).then(r => r.json());
    assert.equal(ch3View.document.blocks.length, 3);
    assert.equal(ch3View.chapterProgress['ch-3'].translated, 2);
    assert.equal(ch3View.chapterProgress['ch-3'].total, 2);
    assert.equal(ch3View.document.chapters[2].parsed, true);
    assert.equal(ch3View.document.chapters[0].parsed, false);

    const epub = await fetch(`${base}/api/documents/${document.id}/export?format=epub&targetLanguage=zh-Hans&chapterId=ch-3`);
    assert.equal(epub.status, 200);
    const files = unzipSync(new Uint8Array(await epub.arrayBuffer()));
    assert.match(strFromU8(files['OEBPS/chapter-001.xhtml']!), /\[zh-Hans\] Bellman equation on page 31/);
  } finally { await close(); }
});

test('a PDF is read as a book when added as one or long, and papers with bookmarks stay papers', async () => {
  const sections = [{ title: '1 Introduction', page: 1 }, { title: '2 Method', page: 5 }, { title: '3 Results', page: 9 }];
  const paper = ['A Survey of Methods', 'Abstract', ...Array.from({ length: 6 }, () => 'We study a long list of methods and compare what they get right.'), '1 Introduction'];
  const read = async (pages: number, firstPage?: string[], kind?: 'book') => {
    const document = await parseDocument('file.pdf', longOutlinedPdf(pages, sections, firstPage), { PARSER: 'basic' }, kind ? { kind } : {});
    return [document.kind, document.chapters?.length, document.metadata?.title];
  };
  assert.deepEqual(await read(12), [undefined, undefined, undefined], 'a short PDF with bookmarks');
  assert.deepEqual(await read(48, paper), [undefined, undefined, undefined], 'a long paper');
  assert.deepEqual(await read(48), ['book', 3, 'Long RL Textbook'], 'a long PDF');
  assert.deepEqual(await read(48, ['Abstract Algebra', 'Theory and Applications']), ['book', 3, 'Long RL Textbook'], 'a book about abstract algebra');
  assert.deepEqual(await read(12, paper, 'book'), ['book', 4, 'Long RL Textbook'], 'added under Books, with the pages before the first section as a chapter');
});

test('one chapter never takes its own opening for a title page', () => {
  const block = (id: string, type: 'heading' | 'paragraph' | 'footnote', text: string, page: number, level?: number): SourceDocument['blocks'][number] => ({ id, type, text, page, ...(level ? { level } : {}) });
  const blocks = [
    block('t', 'heading', 'Collected Essays', 1, 1), block('p', 'paragraph', 'About this collection.', 1),
    block('c', 'heading', 'Reading Machines', 2, 1), block('a', 'paragraph', 'Ada Lovelace, University of London', 2), block('ab', 'heading', 'Abstract', 2, 2), block('b', 'paragraph', 'What machines read.', 2),
  ];
  const chapters = [{ id: 'ch-1', title: 'Collected Essays', startBlock: 0, endBlock: 2 }, { id: 'ch-2', title: 'Reading Machines', startBlock: 2, endBlock: 6 }];
  assert.deepEqual(chapterProgress(blocks, chapters), { 'ch-1': { translated: 0, total: 2 }, 'ch-2': { translated: 0, total: 4 } });
  assert.deepEqual(translatableBlocks(blocks, 2, 6).map(item => item.id), ['c', 'a', 'ab', 'b']);
  // In a paper the authors stay out of the count.
  const paper = [block('t', 'heading', 'A Paper', 1, 1), block('a', 'paragraph', 'Ada Lovelace', 1), block('ab', 'heading', 'Abstract', 1, 2), block('b', 'paragraph', 'We study.', 1)];
  assert.deepEqual(chapterProgress(paper, [{ id: 'ch-1', title: 'A Paper', startBlock: 0, endBlock: 4 }]), { 'ch-1': { translated: 0, total: 3 } });
});

test('a chapter opened while the book is being translated still arrives when the translation is stopped', async () => {
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { base, requestedRanges, close } = await startBookApi(() => gate);
  try {
    const post = (path: string, body?: unknown) => fetch(`${base}/api/${path}`, { method: 'POST', ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    const { document } = await fetch(`${base}/api/documents`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'rlbook.pdf' },
      body: new Uint8Array(longOutlinedPdf(45, [{ title: 'One', page: 1 }, { title: 'Two', page: 16 }, { title: 'Three', page: 31 }])),
    }).then(r => r.json());
    const { jobId } = await (await post(`documents/${document.id}/translate`, { targetLanguage: 'zh-Hans', resume: true })).json();
    while (!requestedRanges.length) await delay(5);
    // The reader asks for the chapter the translation is reading: one read serves both.
    const opened = post(`documents/${document.id}/chapters/ch-1/parse?targetLanguage=zh-Hans`);
    await delay(50);
    assert.deepEqual(requestedRanges, ['1-15']);
    await post(`jobs/${jobId}/cancel`);
    while (requestedRanges.length < 2) await delay(5);
    release();
    const response = await opened;
    assert.equal(response.status, 200);
    const view = await response.json();
    assert.equal(view.chapterId, 'ch-1');
    assert.equal(view.document.blocks.length, 3);
    assert.deepEqual(view.document.chapters.map((chapter: { parsed: boolean }) => chapter.parsed), [true, false, false]);
  } finally { release(); await close(); }
});
