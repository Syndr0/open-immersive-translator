import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { zipSync, strToU8 } from 'fflate';
import { MineruService, figureCropJobs, mineruBlocks, readMineruArchive, tableCropJobs, type MineruBBox, type MineruResult } from '../src/mineru.ts';
import { createApp } from '../src/app.ts';
import type { Provider } from '@oit/core';

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
// Shapes taken from MinerU 4.2 output for real lecture notes and a paper.
const result: MineruResult = { metadata: { document: { page_count: 2 } }, pages: [
  { page_idx: 0, blocks: [
    { type: 'header', content: 'LECTURE 3' },
    { type: 'doc_title', level: 1, content: 'Fixed Horizon' },
    { type: 'paragraph_title', level: 2, content: '3.1 Setting' },
    { type: 'text', content: 'A finite-horizon MDP with horizon  $ N \\in \\mathbb{N} $ , where &lt;dishu&gt;' },
    { type: 'text', content: '1. Set up the fixed-horizon problem.' },
    { type: 'equation', content: '\\pi_t^\\star(a\\mid s)&gt;0', image_source: 'images/page_0_equation_9.jpg' },
    { type: 'code', sub_type: 'algorithm', content: 'Theorem 3.1: Adequacy of Markov policies\nFix an initial distribution $\\mu_0$. For any policy\n$\\pi \\in \\Pi$ the value is preserved.' },
    { type: 'code', sub_type: 'code', content: 'for t in range(N):\n    v[t] = max(q[t])' },
    { type: 'table', content: '| Theorem 4.4: Exact policy evaluation |\n| --- |\n| Let $\\pi \\in \\Pi_S$ and $\\gamma \\in (0,1)$. |', captions: [] },
    { type: 'image', content: '', image_source: 'images/page_0_image_8.jpg', captions: [{ content: 'Figure 3.1: A small problem.' }], footnotes: [{ content: '<sup>2</sup>Edges are rewards.' }] },
    { type: 'text', content: 'The recursion runs backwards and its cost grows with the' },
    { type: 'page_number', content: '1' },
  ] },
  { page_idx: 1, blocks: [
    { type: 'header', content: 'LECTURE 3' },
    { type: 'text', content: 'number of stages, not exponentially.' },
    { type: 'table', content: '<table><tbody><tr><td rowspan="2"></td><td rowspan="2">without</td><td>with</td></tr><tr><td>context</td></tr><tr><td>T-Rand</td><td>13.89</td><td>66.53</td></tr></tbody></table>', image_source: 'images/page_1_table_3.jpg', captions: [{ content: 'Table 6: Context ablation.' }] },
    { type: 'ref_text', content: '[1] Martin L. Puterman. Markov Decision Processes. Wiley &amp; Sons, 1994.' },
    { type: 'page_footnote', content: '<sup>∗</sup>Correspondence to: &lt;a@b.org&gt;' },
    { type: 'aside_text', content: 'arXiv:2306.10998v1 [cs.LG]' },
  ] },
] };

test('MinerU blocks map onto reading blocks: math, boxes, table images, figures, references and page breaks', () => {
  const { blocks, assets, pageCount } = mineruBlocks(result, { 'images/page_0_equation_9.jpg': jpeg, 'images/page_0_image_8.jpg': jpeg, 'images/page_1_table_3.jpg': jpeg });
  assert.equal(pageCount, 2);
  assert.deepEqual(assets.map(asset => asset.name), ['formula-1.jpg', 'figure-1.jpg', 'table-1.jpg']);
  assert.deepEqual(blocks.map(block => [block.type, block.level ?? block.marker ?? block.asset ?? null, block.text]), [
    ['heading', 1, 'Fixed Horizon'],
    ['heading', 3, '3.1 Setting'],
    ['paragraph', null, 'A finite-horizon MDP with horizon $N \\in \\mathbb{N}$ , where <dishu>'],
    ['list', '1.', 'Set up the fixed-horizon problem.'],
    ['formula', 'formula-1.jpg', '\\pi_t^\\star(a\\mid s)>0'],
    ['heading', 4, 'Theorem 3.1: Adequacy of Markov policies'],
    ['paragraph', null, 'Fix an initial distribution $\\mu_0$. For any policy $\\pi \\in \\Pi$ the value is preserved.'],
    ['code', null, 'for t in range(N):\n    v[t] = max(q[t])'],
    ['heading', 4, 'Theorem 4.4: Exact policy evaluation'],
    ['paragraph', null, 'Let $\\pi \\in \\Pi_S$ and $\\gamma \\in (0,1)$.'],
    ['figure', 'figure-1.jpg', ''],
    ['caption', null, 'Figure 3.1: A small problem.'],
    ['footnote', null, '2Edges are rewards.'],
    ['paragraph', null, 'The recursion runs backwards and its cost grows with the number of stages, not exponentially.'],
    ['caption', null, 'Table 6: Context ablation.'],
    ['table', 'table-1.jpg', ''],
    ['reference', null, '[1] Martin L. Puterman. Markov Decision Processes. Wiley & Sons, 1994.'],
    ['footnote', null, '∗Correspondence to: <a@b.org>'],
  ]);
  // Without an image crop, a data table falls back to Markdown table text (still untranslated).
  const fallback = mineruBlocks(result, { 'images/page_0_equation_9.jpg': jpeg, 'images/page_0_image_8.jpg': jpeg });
  const fallbackTable = fallback.blocks.find(block => block.type === 'table');
  assert.equal(fallbackTable?.asset, undefined);
  assert.equal(fallbackTable?.text, '|  | without | with |\n| --- | --- | --- |\n|  | without | context |\n| T-Rand | 13.89 | 66.53 |');
});

test('math MinerU wraps in escaped dollars is read as math, so it is protected from translation', () => {
  const { blocks } = mineruBlocks({ pages: [{ page_idx: 0, blocks: [
    { type: 'text', content: 'Step 1: \\$v^{\\pi} \\leq \\hat{v}\\$ for all $\\pi$. A ticket costs \\$5.' },
  ] }] }, {});
  assert.deepEqual(blocks.map(block => block.text), ['Step 1: $v^{\\pi} \\leq \\hat{v}$ for all $\\pi$. A ticket costs \\$5.']);
});

test('dollar amounts are not read as math, even around an escaped underscore or before a formula', () => {
  const text = 'It costs \\$5 for gpt\\_4o and \\$10 for gpt\\_5, or \\$2 when $x > 0$ holds.';
  const { blocks } = mineruBlocks({ pages: [{ page_idx: 0, blocks: [{ type: 'text', content: text }] }] }, {});
  assert.deepEqual(blocks.map(block => block.text), [text]);
});

test('captionless HTML tables stay table images and control bytes are stripped', () => {
  const sample: MineruResult = { pages: [{ page_idx: 0, blocks: [
    { type: 'text', content: 'Huazhu Fu2(\u0000), and Yong Xia1,3,4(\u0000)' },
    { type: 'table', content: '<table><tr><td colspan="2">Clinical Data</td></tr><tr><td>Original</td><td>cT2, N1a</td></tr></table>', image_source: 'images/page_0_table_1.jpg', captions: [] },
  ] }] };
  const withImage = mineruBlocks(sample, { 'images/page_0_table_1.jpg': jpeg });
  assert.deepEqual(withImage.blocks.map(block => [block.type, block.asset ?? null, block.text]), [
    ['paragraph', null, 'Huazhu Fu2(), and Yong Xia1,3,4()'],
    ['table', 'table-1.jpg', ''],
  ]);
  const withoutImage = mineruBlocks(sample, {});
  assert.deepEqual(withoutImage.blocks.map(block => [block.type, block.asset ?? null, block.text]), [
    ['paragraph', null, 'Huazhu Fu2(), and Yong Xia1,3,4()'],
    ['table', null, '| Clinical Data | Clinical Data |\n| --- | --- |\n| Original | cT2, N1a |'],
  ]);
});

test('the result archive is read without extracting anything to disk', () => {
  const archive = zipSync({ 'structured_content.json': strToU8(JSON.stringify(result)), 'images/page_0_equation_9.jpg': jpeg, 'images/page_0_image_8.jpg': jpeg, 'images/../escape.jpg': jpeg, 'markdown.md': strToU8('# ignored') });
  const read = readMineruArchive(archive);
  assert.equal(read.assets.length, 2);
  assert.throws(() => readMineruArchive(zipSync({ 'markdown.md': strToU8('# only markdown') })), /no structured content/);
});

const fixture: Provider = { kind: 'fixture', model: 'test', configured: true, async translate(segments) { return segments; } };

/** A one-page PDF with a real text layer, so the built-in fallback has something to read. */
function textPdf(line: string): Buffer {
  const stream = `BT /F1 12 Tf 72 720 Td (${line}) Tj ET`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let body = '%PDF-1.7\n';
  const offsets = objects.map((object, index) => { const offset = body.length; body += `${index + 1} 0 obj\n${object}\nendobj\n`; return offset; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${body}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

test('imports use a running MinerU service and fall back with a note when it fails', async () => {
  const uploads: number[] = [];
  let fail = false;
  const archive = zipSync({ 'structured_content.json': strToU8(JSON.stringify(result)), 'images/page_0_equation_9.jpg': jpeg, 'images/page_0_image_8.jpg': jpeg });
  // A stand-in for MinerU's task API.
  const mineru = createServer((request, response) => {
    const origin = `http://127.0.0.1:${(mineru.address() as AddressInfo).port}`;
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const send = (body: unknown) => { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(body)); };
      if (request.url === '/v1/health') return send({ status: 'ok' });
      if (request.method === 'POST' && request.url === '/v1/tasks') return send({ task_id: 'job_1', status: 'waiting-file', files: [{ file_id: 'file-1', status: 'waiting-file', upload: { url: `${origin}/v1/tasks/job_1/uploads/file-1` } }] });
      if (request.method === 'PUT') { uploads.push(Buffer.concat(chunks).length); return send({ status: 'pending' }); }
      if (request.url === '/v1/tasks/job_1') return send(fail ? { task_id: 'job_1', status: 'failed', files: [{ status: 'failed', error: { message: 'model crashed' } }] } : { task_id: 'job_1', status: 'completed', files: [{ status: 'completed', result_url: `${origin}/v1/files/file-1/content` }] });
      if (request.url === '/v1/files/file-1/content') { response.setHeader('Content-Type', 'application/zip'); return response.end(Buffer.from(archive)); }
      response.statusCode = 404; response.end();
    });
  });
  await new Promise<void>(resolve => mineru.listen(0, '127.0.0.1', resolve));
  const dataDir = await mkdtemp(`${tmpdir()}/oit-mineru-test-`);
  const api = await createApp({ dataDir, provider: fixture, env: { PARSER: 'mineru', MINERU_URL: `http://127.0.0.1:${(mineru.address() as AddressInfo).port}` } });
  const server = api.app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const pdf = textPdf('First upload, read by MinerU.');
  const upload = (file = pdf) => fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'lecture.pdf' }, body: new Uint8Array(file) }).then(r => r.json());
  try {
    const { document } = await upload();
    assert.deepEqual(uploads, [pdf.length]);
    // The page count is the file's own (one page), not what the parser reports.
    assert.equal(document.pageCount, 1);
    assert.deepEqual(document.warnings, []);
    assert.equal(document.blocks.length, 18);
    const formula = document.blocks.find((block: { type: string }) => block.type === 'formula');
    assert.equal(formula.text, '\\pi_t^\\star(a\\mid s)>0');
    const image = await fetch(`${base}/api/documents/${document.id}/assets/${formula.asset}`);
    assert.equal(image.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(new Uint8Array(await image.arrayBuffer()), jpeg);

    // The same file again is not read a second time.
    const again = (await upload()).document;
    assert.deepEqual(uploads, [pdf.length]);
    assert.notEqual(again.id, document.id);
    assert.deepEqual(again.blocks, document.blocks);
    assert.deepEqual(new Uint8Array(await (await fetch(`${base}/api/documents/${again.id}/assets/${formula.asset}`)).arrayBuffer()), jpeg);

    fail = true;
    const fallback = (await upload(textPdf('Fallback text survives a parser failure.'))).document;
    assert.deepEqual(fallback.blocks.map((block: { text: string }) => block.text), ['Fallback text survives a parser failure.']);
    assert.match(fallback.warnings[0], /^MinerU could not read this PDF \(MinerU could not read this PDF: model crashed\), so a simpler parser was used\.$/);
  } finally { api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await new Promise<void>(resolve => mineru.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
});

test('MinerU is only reached on this computer', async () => {
  const { MineruService } = await import('../src/mineru.ts');
  await assert.rejects(new MineruService({ PARSER: 'mineru', MINERU_URL: 'http://example.org:8793' }, '/').parse('x.pdf', Buffer.from('%PDF')), /loopback/);
  await assert.rejects(new MineruService({ PARSER: 'mineru', MINERU_URL: 'http://127.0.0.1:9' }, '/').parse('x.pdf', Buffer.from('%PDF')));
  await assert.rejects(new MineruService({ PARSER: 'mineru', MINERU_COMMAND: '/nonexistent/mineru-kit', MINERU_PORT: '9' }, '/').parse('x.pdf', Buffer.from('%PDF')), /Cannot start MinerU/);
});

test('a MinerU server that crashes is started again on the next import', async () => {
  const { MineruService } = await import('../src/mineru.ts');
  const { writeFile, readFile, chmod } = await import('node:fs/promises');
  const directory = await mkdtemp(`${tmpdir()}/oit-mineru-restart-`);
  const command = `${directory}/fake-mineru.mjs`;
  // Stands in for mineru-kit: logs each start; the first server dies on its first task.
  await writeFile(command, `#!/usr/bin/env node
import { createServer } from 'node:http';
import { appendFileSync, readFileSync } from 'node:fs';
appendFileSync('starts.log', \`start \${process.env.ORT_DISABLE_TELEMETRY}\\n\`);
const first = readFileSync('starts.log', 'utf8').trim().split('\\n').length === 1;
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
createServer((request, response) => {
  if (request.url === '/v1/health') { response.end('{}'); return; }
  if (first) process.exit(1);
  response.statusCode = 404; response.end();
}).listen(port, '127.0.0.1');
`);
  await chmod(command, 0o755);
  const probe = createServer(); await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port; await new Promise<void>(resolve => probe.close(() => resolve()));
  const service = new MineruService({ PARSER: 'mineru', MINERU_COMMAND: command, MINERU_PORT: String(port) }, '/', directory);
  try {
    await assert.rejects(service.parse('x.pdf', Buffer.from('%PDF')), /MinerU returned HTTP 404/);
    // Both starts ran with ONNX Runtime's telemetry off.
    assert.deepEqual((await readFile(`${directory}/starts.log`, 'utf8')).trim().split('\n'), ['start 1', 'start 1']);
  } finally { service.close(); await rm(directory, { recursive: true, force: true }); }
});

test('a MinerU server left running by an earlier API process still reads PDFs', async () => {
  const { MineruService } = await import('../src/mineru.ts');
  const { writeFile, readFile, chmod } = await import('node:fs/promises');
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const directory = await mkdtemp(`${tmpdir()}/oit-mineru-orphan-`);
  const command = `${directory}/fake-mineru.mjs`;
  // Stands in for mineru-kit: logs a line for every task, as MinerU logs progress, and fails the task if it cannot.
  await writeFile(command, `#!/usr/bin/env node
import { createServer } from 'node:http';
import { writeFileSync, writeSync } from 'node:fs';
writeFileSync('pid', String(process.pid));
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
createServer((request, response) => {
  if (request.url === '/v1/health') { response.end('{}'); return; }
  try { writeSync(2, 'reading a page\\n'); response.statusCode = 404; } catch { response.statusCode = 500; }
  response.end();
}).listen(port, '127.0.0.1');
`);
  await chmod(command, 0o755);
  const probe = createServer(); await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port; await new Promise<void>(resolve => probe.close(() => resolve()));
  const env = { PARSER: 'mineru', MINERU_COMMAND: command, MINERU_PORT: String(port) };
  // An earlier API process starts MinerU, then exits without stopping it.
  const earlier = `${directory}/earlier-api.mts`;
  await writeFile(earlier, `import { MineruService } from ${JSON.stringify(fileURLToPath(new URL('../src/mineru.ts', import.meta.url)))};
await new MineruService(${JSON.stringify(env)}, '/', ${JSON.stringify(directory)}).parse('x.pdf', Buffer.from('%PDF')).catch(() => {});
process.exit(0);
`);
  assert.equal(spawnSync(process.execPath, ['--import', 'tsx', earlier], { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: 'ignore' }).status, 0);
  const service = new MineruService(env, '/', directory);
  try {
    // The server it left is reused, and can still write its log: the task reaches it and is answered.
    await assert.rejects(service.parse('x.pdf', Buffer.from('%PDF')), /MinerU returned HTTP 404/);
    assert.match(await readFile(`${directory}/mineru.log`, 'utf8'), /reading a page\nreading a page/);
  } finally {
    const pid = Number(await readFile(`${directory}/pid`, 'utf8').catch(() => '0'));
    if (pid) try { process.kill(pid); } catch { /* already gone */ }
    service.close(); await rm(directory, { recursive: true, force: true });
  }
});

test('a MinerU server that cannot start says why, from its log', async () => {
  const { MineruService } = await import('../src/mineru.ts');
  const { writeFile, chmod } = await import('node:fs/promises');
  const directory = await mkdtemp(`${tmpdir()}/oit-mineru-fails-`);
  const command = `${directory}/fake-mineru.mjs`;
  await writeFile(command, `#!/usr/bin/env node
process.stderr.write('loading models\\nModel weights are missing\\n', () => process.exit(3));
`);
  await chmod(command, 0o755);
  const service = new MineruService({ PARSER: 'mineru', MINERU_COMMAND: command, MINERU_PORT: '9' }, '/', directory);
  try { await assert.rejects(service.parse('x.pdf', Buffer.from('%PDF')), /^Error: MinerU stopped \(exit 3\)\. Model weights are missing$/); }
  finally { service.close(); await rm(directory, { recursive: true, force: true }); }
});

test('same-page cross-column hyphen and sentence splits merge while keeping compound hyphens and lists', () => {
  const sample: MineruResult = {
    pages: [{
      page_idx: 1,
      blocks: [
        { type: 'text', content: 'However, it is not without compro-' },
        { type: 'text', content: 'mises. Both works limit supervision.' },
        { type: 'text', content: 'Taori et al. (2020) handle this by max-' },
        { type: 'text', content: 'pooling predictions across sub-classes.' },
        { type: 'text', content: 'To do this, CLIP learns a' },
        { type: 'text', content: 'multi-modal embedding space.' },
        { type: 'text', content: 'We evaluate the following items:' },
        { type: 'text', content: '(a) first item in a list.' },
      ],
    }],
  };
  const { blocks } = mineruBlocks(sample, {});
  assert.deepEqual(blocks.map(b => [b.type, b.text]), [
    ['paragraph', 'However, it is not without compromises. Both works limit supervision.'],
    ['paragraph', 'Taori et al. (2020) handle this by max-pooling predictions across sub-classes.'],
    ['paragraph', 'To do this, CLIP learns a multi-modal embedding space.'],
    ['paragraph', 'We evaluate the following items:'],
    ['list', 'first item in a list.'],
  ]);
});

test('a paragraph interrupted by figures, tables, footnotes or an algorithm box is read whole', () => {
  const sample: MineruResult = { pages: [
    { page_idx: 0, blocks: [
      { type: 'text', bbox: [0.1, 0.8, 0.9, 0.9], content: 'At this point the solver encodes the value assignment into the formula’s' },
      { type: 'page_footnote', bbox: [0.1, 0.91, 0.9, 0.93], content: '<sup>1</sup>A note.' },
    ] },
    { page_idx: 1, blocks: [
      { type: 'chart', bbox: [0.1, 0.1, 0.4, 0.25], image_source: 'a.jpg', captions: [{ content: 'Fig. 2. Error rates.' }] },
      { type: 'table', bbox: [0.1, 0.3, 0.9, 0.4], image_source: 'b.jpg', content: '<table><tr><td>A</td><td>B</td></tr></table>', captions: [{ content: 'Table 1. Rates.' }] },
      { type: 'text', bbox: [0.1, 0.42, 0.9, 0.5], content: 'counterexample, which queries can share [33]' },
    ] },
    { page_idx: 2, blocks: [
      { type: 'code', sub_type: 'algorithm', content: 'Algorithm 1 Incremental Execution\nRequire the query and return the clause' },
      { type: 'text', content: 'by construction. The next sentence follows.' },
      { type: 'equation', content: 'x = 1' },
      { type: 'text', content: 'where a new paragraph follows the formula and stops' },
      { type: 'paragraph_title', content: '2.1 Next' },
      { type: 'text', content: 'after a heading nothing is joined.' },
    ] },
  ] };
  const { blocks } = mineruBlocks(sample, { 'a.jpg': jpeg, 'b.jpg': jpeg });
  assert.deepEqual(blocks.filter(block => block.type === 'paragraph').map(block => block.text), [
    'At this point the solver encodes the value assignment into the formula’s counterexample, which queries can share [33] by construction. The next sentence follows.',
    'Require the query and return the clause',
    'where a new paragraph follows the formula and stops',
    'after a heading nothing is joined.',
  ]);
});

test('a continuation that starts with a capital joins only across a page or column break', () => {
  const start = 'Early approaches adopted supervised tuning to match gold queries (Gao et al., 2024; Pourreza and';
  const join = (previous: string, next: string, boxes: [MineruBBox, MineruBBox], pages = 1) => {
    const [a, b] = [{ type: 'text', bbox: boxes[0], content: previous }, { type: 'text', bbox: boxes[1], content: next }];
    return mineruBlocks({ pages: pages === 1 ? [{ page_idx: 0, blocks: [a, b] }] : [{ page_idx: 0, blocks: [a] }, { page_idx: 1, blocks: [b] }] }, {}).blocks.length === 1;
  };
  const columns: [MineruBBox, MineruBBox] = [[0.11, 0.85, 0.49, 0.9], [0.51, 0.52, 0.89, 0.61]];
  const stacked: [MineruBBox, MineruBBox] = [[0.1, 0.4, 0.9, 0.5], [0.1, 0.5, 0.9, 0.6]];
  assert.equal(join(start, 'Rafiei, 2024). Prompt-based methods help.', columns), true);
  assert.equal(join(start, 'Rafiei, 2024). Prompt-based methods help.', stacked, 2), true);
  assert.equal(join(start, 'Rafiei, 2024). Prompt-based methods help.', stacked), false, 'same column: a paragraph of its own');
  assert.equal(join(start, '**Baselines.** We compare.', columns), false, 'a run-in heading opens a paragraph');
  assert.equal(join(start, 'Theorem 2 holds.', columns), false);
  assert.equal(join('The method is described in full, with every detail, in Appendix B.1', 'We then evaluate.', columns), false, 'a number may end a paragraph');
  // Authors printed side by side at the top of a page are not one paragraph.
  assert.equal(join('Alice Smith Department of Computer Science, First University, City, Country', 'Bob Jones Second University', [[0.1, 0.2, 0.4, 0.28], [0.6, 0.12, 0.9, 0.2]]), false);
});

test('title pages: early footnotes follow the text, running heads go, authors get a line each, footnotes set as text are footnotes', () => {
  const title = 'Validating Translation with Consistency';
  const { blocks } = mineruBlocks({ pages: [
    { page_idx: 0, blocks: [
      { type: 'page_footnote', bbox: [0.1, 0.8, 0.9, 0.87], content: '<sup>∗</sup>Equal contribution.' },
      { type: 'doc_title', bbox: [0.1, 0.1, 0.9, 0.16], content: title },
      { type: 'text', bbox: [0.1, 0.17, 0.9, 0.22], content: '[ANN LEE](HTTPS://ORCID.ORG/0009-0004-5303-259X), First University, China [BO XU](HTTPS://ORCID.ORG/0000-0002-0220-5726)<sup>∗</sup>, Second University, USA' },
      { type: 'text', bbox: [0.1, 0.63, 0.5, 0.65], content: '<sup>∗</sup>Corresponding author (bo@second.edu)' },
    ] },
    { page_idx: 6, blocks: [
      { type: 'text', bbox: [0.09, 0.084, 0.7, 0.098], content: title },
      { type: 'text', bbox: [0.1, 0.3, 0.9, 0.4], content: 'Body text that ends here.' },
      { type: 'text', bbox: [0.1, 0.9, 0.9, 0.92], content: '<sup>4</sup>In this definition the query is unambiguous.' },
    ] },
  ] }, {});
  assert.deepEqual(blocks.map(block => [block.type, block.text]), [
    ['heading', title],
    ['paragraph', '[ANN LEE](https://orcid.org/0009-0004-5303-259X), First University, China\n[BO XU](https://orcid.org/0000-0002-0220-5726)∗, Second University, USA'],
    ['footnote', '∗Corresponding author (bo@second.edu)'],
    ['footnote', '∗Equal contribution.'],
    ['paragraph', 'Body text that ends here.'],
    ['footnote', '4In this definition the query is unambiguous.'],
  ]);
});

test('section numbers set heading depth, a stray caption is a caption, and a reference cut by a page break is one entry', () => {
  const { blocks } = mineruBlocks({ pages: [
    { page_idx: 0, blocks: [
      { type: 'paragraph_title', level: 2, content: '3 Method' },
      { type: 'paragraph_title', level: 2, content: '3.2.1 Correct Result' },
      { type: 'paragraph_title', level: 2, content: 'A.1 Difference Types' },
      { type: 'paragraph_title', level: 2, content: 'References' },
      { type: 'image', image_source: 'a.jpg', content: '', captions: [{ content: 'Both paths share a step.' }] },
      { type: 'text', content: 'Figure 1. Decision paths for one question.' },
      { type: 'text', content: 'Figure 1 shows two paths.' },
      { type: 'ref_text', content: '[5] Adithya Bhaskar. 2023. Benchmarking. [https:](https://doi.org/10.18653/v1/2023.436)' },
    ] },
    { page_idx: 1, blocks: [
      { type: 'ref_text', content: '[//doi.org/10.18653/v1/2023.436](https://doi.org/10.18653/v1/2023.436)' },
      { type: 'ref_text', content: '[6] Mark Chen. 2021. Evaluating.' },
    ] },
  ] }, { 'a.jpg': jpeg });
  assert.deepEqual(blocks.map(block => [block.type, block.level ?? null, block.text]), [
    ['heading', 2, '3 Method'], ['heading', 4, '3.2.1 Correct Result'], ['heading', 3, 'A.1 Difference Types'], ['heading', 2, 'References'],
    ['figure', null, ''], ['caption', null, 'Both paths share a step.'], ['caption', null, 'Figure 1. Decision paths for one question.'],
    ['paragraph', null, 'Figure 1 shows two paths.'],
    ['reference', null, '[5] Adithya Bhaskar. 2023. Benchmarking. [https://doi.org/10.18653/v1/2023.436](https://doi.org/10.18653/v1/2023.436)'],
    ['reference', null, '[6] Mark Chen. 2021. Evaluating.'],
  ]);
});

test('tableCropJobs collects normalized table boxes with same-column neighbor bounds', () => {
  const sample: MineruResult = {
    pages: [{
      page_idx: 4,
      blocks: [
        { type: 'text', bbox: [0.08, 0.1, 0.48, 0.18], content: 'Left column text above table.' },
        { type: 'text', bbox: [0.55, 0.2, 0.92, 0.45], content: 'Right column text (should not clamp left table).' },
        {
          type: 'table',
          bbox: [0.08, 0.2, 0.48, 0.4],
          image_source: 'images/p4_table_1.jpg',
          content: '<table><tr><td>A</td><td>B</td></tr></table>',
          captions: [{ bbox: [0.08, 0.415, 0.48, 0.45], content: 'Table 1.' }],
        },
        {
          type: 'table',
          bbox: [0.55, 0.5, 0.92, 0.6],
          image_source: 'images/p4_box.jpg',
          content: '| Theorem 1 |\n| --- |\n| Boxed note |',
          captions: [],
        },
      ],
    }],
  };
  const jobs = tableCropJobs(sample, { 'images/p4_table_1.jpg': jpeg, 'images/p4_box.jpg': jpeg });
  assert.equal(jobs.length, 1);
  assert.deepEqual(jobs[0], {
    image_source: 'images/p4_table_1.jpg',
    page_idx: 4,
    bbox: [0.08, 0.2, 0.48, 0.4],
    min_y: 0.18,
    max_y: 0.415,
  });
});

test('figureCropJobs collects normalized figure boxes with vertical and horizontal neighbor bounds', () => {
  const sample: MineruResult = {
    pages: [{
      page_idx: 3,
      blocks: [
        { type: 'text', bbox: [0.1, 0.08, 0.9, 0.14], content: 'Heading above figure.' },
        { type: 'text', bbox: [0.55, 0.18, 0.92, 0.42], content: 'Right column text beside left-column figure.' },
        {
          type: 'image',
          bbox: [0.12, 0.18, 0.48, 0.38],
          image_source: 'images/p3_fig_1.jpg',
          content: '',
          captions: [{ bbox: [0.1, 0.4, 0.5, 0.44], content: 'Figure 1.' }],
        },
      ],
    }],
  };
  const jobs = figureCropJobs(sample, { 'images/p3_fig_1.jpg': jpeg });
  assert.equal(jobs.length, 1);
  assert.deepEqual(jobs[0], {
    kind: 'image',
    image_source: 'images/p3_fig_1.jpg',
    page_idx: 3,
    bbox: [0.12, 0.18, 0.48, 0.38],
    min_y: 0.14,
    max_y: 0.4,
    min_x: null,
    max_x: 0.55,
    others: [[0.1, 0.08, 0.9, 0.14], [0.55, 0.18, 0.92, 0.42]],
    own: [[0.1, 0.4, 0.5, 0.44]],
  });
});

test('mineruBlocks computes physical widthPt from cropped image headers and page render scale', () => {
  const sizedJpeg = (width: number, height: number) => new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00, 0xff, 0xd9,
  ]);
  const sample: MineruResult = {
    pages: [
      {
        page_idx: 0,
        blocks: [
          { type: 'image', image_source: 'images/p0_fig.jpg', content: '' },
          { type: 'table', image_source: 'images/p0_tbl.jpg', content: '<table><tr><td>A</td></tr></table>', captions: [] },
        ],
      },
      {
        page_idx: 1,
        blocks: [{ type: 'image', image_source: 'images/p1_poster.jpg', content: '' }],
      },
    ],
  };
  const files = {
    'images/p0_fig.jpg': sizedJpeg(1351, 489),
    'images/p0_tbl.jpg': sizedJpeg(574, 143),
    'images/p1_poster.jpg': sizedJpeg(1750, 1000),
  };
  const pageSizes = new Map<number, [number, number]>([
    [1, [612, 792]],
    // Oversized poster: 2000 pt * 200/72 > 3500 px, so MinerU renders at scale = 3500/2000 = 1.75 px/pt.
    [2, [1500, 2000]],
  ]);
  const { blocks } = mineruBlocks(sample, files, pageSizes);
  assert.deepEqual(blocks.map(b => [b.type, b.asset, b.widthPt]), [
    ['figure', 'figure-1.jpg', 486.4],
    ['table', 'table-1.jpg', 206.6],
    ['figure', 'figure-2.jpg', 1000],
  ]);
});

test('MinerU read enforces a total task timeout even when the caller passes an external AbortSignal', async () => {
  let cancelled = false;
  const server = createServer((request, response) => {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    response.setHeader('Content-Type', 'application/json');
    if (request.method === 'POST' && request.url === '/v1/tasks') {
      return response.end(JSON.stringify({ task_id: 'stuck_1', status: 'running', files: [{ status: 'running' }] }));
    }
    if (request.method === 'GET' && request.url === '/v1/tasks/stuck_1') {
      return response.end(JSON.stringify({ task_id: 'stuck_1', status: 'running', files: [{ status: 'running' }] }));
    }
    if (request.method === 'POST' && request.url === '/v1/tasks/stuck_1/cancel') {
      cancelled = true;
      return response.end(JSON.stringify({ status: 'canceled' }));
    }
    response.statusCode = 404; response.end(JSON.stringify({ origin }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const external = new AbortController();
  try {
    const service = new MineruService({ MINERU_URL: url, MINERU_TASK_TIMEOUT_MS: '250' }, process.cwd(), tmpdir());
    await assert.rejects(() => service.read('stuck.pdf', Buffer.from('%PDF-1.7'), '1-2', external.signal), /abort|timeout/i);
    assert.equal(cancelled, true);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
