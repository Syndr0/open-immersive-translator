import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import type { DocumentBlock, SourceDocument } from '@oit/core';
import { imageDimensions } from '../src/image-size.ts';
import { MineruService, joinPicturePages, mineruBlocks, picturePageJobs, type MineruBBox, type MineruResult } from '../src/mineru.ts';
import { restoreCover } from '../src/restore-cover.ts';
import { Store } from '../src/store.ts';

const WIDTH = 600, HEIGHT = 800;
type Rect = [left: number, bottom: number, right: number, top: number];
interface Page { pictures?: Rect[]; clip?: Rect; text?: string; textAt?: [x: number, y: number]; rotate?: number; form?: boolean }

/** A PDF whose pages hold embedded pictures, with no blank part in them, and a line of real text. */
function picturesPdf(pages: Page[]): Buffer {
  const chunks: Buffer[] = [];
  const offsets: number[] = [];
  let size = 0;
  const push = (data: string | Buffer) => { chunks.push(Buffer.from(data)); size += chunks.at(-1)!.length; };
  const object = (number: number, entries: string, stream?: string | Buffer) => {
    offsets[number] = size;
    push(`${number} 0 obj\n<< ${entries}${stream === undefined ? '' : ` /Length ${Buffer.from(stream).length}`} >>\n`);
    if (stream !== undefined) { push('stream\n'); push(stream); push('\nendstream\n'); }
    push('endobj\n');
  };
  push('%PDF-1.7\n');
  object(1, '/Type /Catalog /Pages 2 0 R');
  object(3, '/Type /Font /Subtype /Type1 /BaseFont /Helvetica');
  const pixels = Buffer.from(Array.from({ length: 40 * 40 * 3 }, (_, index) => 20 + index % 180));
  object(4, '/Type /XObject /Subtype /Image /Width 40 /Height 40 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode', deflateSync(pixels));
  const kids: number[] = [];
  let next = 5;
  for (const page of pages) {
    const clip = page.clip ? `${page.clip[0]} ${page.clip[1]} ${page.clip[2] - page.clip[0]} ${page.clip[3] - page.clip[1]} re W n ` : '';
    const pictures = (page.pictures ?? []).map(([l, b, r, t]) => `q ${clip}${r - l} 0 0 ${t - b} ${l} ${b} cm /Im Do Q`).join('\n');
    const text = page.text ? `\nBT /F 12 Tf ${(page.textAt ?? [72, 60]).join(' ')} Td (${page.text}) Tj ET` : '';
    const [form, content, kid] = [next, next + 1, next + 2];
    next += 3;
    // The form halves what it holds and the page doubles the form, so a form's own coordinates are not the page's.
    object(form, `/Type /XObject /Subtype /Form /BBox [0 0 ${WIDTH} ${HEIGHT}] /Matrix [0.5 0 0 0.5 0 0] /Resources << /XObject << /Im 4 0 R >> >>`, pictures);
    object(content, '', (page.form ? 'q 2 0 0 2 0 0 cm /Fm Do Q' : pictures) + text);
    object(kid, `/Type /Page /Parent 2 0 R /MediaBox [0 0 ${WIDTH} ${HEIGHT}] /Rotate ${page.rotate ?? 0} /Contents ${content} 0 R /Resources << /XObject << /Im 4 0 R /Fm ${form} 0 R >> /Font << /F 3 0 R >> >>`);
    kids.push(kid);
  }
  object(2, `/Type /Pages /Kids [${kids.map(kid => `${kid} 0 R`).join(' ')}] /Count ${kids.length}`);
  const xref = size;
  push(`xref\n0 ${next}\n0000000000 65535 f \n${Array.from({ length: next - 1 }, (_, index) => `${String(offsets[index + 1]).padStart(10, '0')} 00000 n \n`).join('')}`);
  push(`trailer\n<< /Size ${next} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(chunks);
}

/** What MinerU reports for a part of an unrotated page, from the PDF's own coordinates. */
const box = ([l, b, r, t]: Rect): MineruBBox => [l / WIDTH, 1 - t / HEIGHT, r / WIDTH, 1 - b / HEIGHT];
const jpeg = (width = 8, height = 8) => new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 0x01, 0x11, 0x00, 0xff, 0xd9]);
const points = (pixels: number) => Math.round(pixels * 72 / 200);

const COVER: Rect = [80, 200, 530, 785];
/** The cover of a real book as MinerU 4.2 returns it: the words in the picture as text, and the animal as its only figure. */
const cover = (page_idx = 0) => ({ page_idx, blocks: [
  { type: 'text', content: "O'REILLY", bbox: box([112, 730, 236, 758]) },
  { type: 'doc_title', level: 1, content: 'Software Engineering at Google', bbox: box([112, 565, 400, 715]) },
  { type: 'text', content: 'Lessons Learned from Programming Over Time', bbox: box([112, 490, 270, 560]) },
  { type: 'image', content: '', image_source: `images/page_${page_idx}_image_3.jpg`, bbox: box([275, 270, 480, 600]) },
  { type: 'text', content: 'Curated by Titus Winters', bbox: box([215, 215, 505, 260]) },
] });
const files = (result: MineruResult) => Object.fromEntries(result.pages.flatMap(page => page.blocks).flatMap(block => block.image_source ? [[block.image_source, jpeg()]] : []));
const shape = (result: MineruResult) => mineruBlocks(result, files(result)).blocks.map(block => [block.type, block.asset ? 'image' : block.text]);

test('a page that is one picture becomes one figure where its first piece stood, and keeps its words', () => {
  const result: MineruResult = { pages: [cover(), { page_idx: 1, blocks: [
    { type: 'table', content: '| A | B |\n| --- | --- |', image_source: 'images/t1.jpg', captions: [{ content: 'Needs attention' }], bbox: [0.1, 0.1, 0.9, 0.3] },
    { type: 'table', content: '| Words in a box |\n| --- |', image_source: 'images/t2.jpg', bbox: [0.1, 0.32, 0.9, 0.38] },
    { type: 'chart', content: '', image_source: 'images/c1.jpg', footnotes: [{ content: 'A note.' }], bbox: [0.1, 0.4, 0.9, 0.6] },
  ] }] };
  const joined = joinPicturePages(result, new Map([[0, 'images/page_0_image_3.jpg'], [1, 'images/t1.jpg']]));
  // Same blocks in the same places: titles, chapters and the outline find what they always found.
  assert.deepEqual(shape({ pages: [joined.pages[0]!] }), shape({ pages: [result.pages[0]!] }));
  assert.deepEqual(shape({ pages: [joined.pages[1]!] }), [['figure', 'image'], ['caption', 'Needs attention'], ['footnote', 'A note.'], ['paragraph', 'Words in a box']]);
  assert.equal(joinPicturePages(result, new Map()).pages[0], result.pages[0]);
});

test('only pages with a cut-out picture and a few words may be one picture', () => {
  const pages = [cover(),
    { page_idx: 1, blocks: [{ type: 'text', content: 'Read as text only.', bbox: [0.1, 0.1, 0.9, 0.2] as MineruBBox }] },
    // A scanned page of text with a figure in it, bound into a book that is not a scan.
    { page_idx: 2, blocks: [{ type: 'image', image_source: 'images/scan.jpg', bbox: [0.2, 0.1, 0.8, 0.3] as MineruBBox }, { type: 'text', content: 'A page to read. '.repeat(40), bbox: [0.1, 0.4, 0.9, 0.9] as MineruBBox }] },
    { page_idx: 3, blocks: [{ type: 'image', image_source: 'images/nowhere.jpg' }] },
  ];
  const jobs = picturePageJobs({ pages }, files({ pages }));
  assert.deepEqual(jobs.map(job => [job.kind, job.page_idx, job.image_source, job.others!.length]), [['page', 0, 'images/page_0_image_3.jpg', 5]]);
});

const root = fileURLToPath(new URL('../../../', import.meta.url));
const python = process.env.MINERU_PYTHON || `${root}.venv-mineru/bin/python`;
const installed = spawnSync(python, ['-I', '-c', 'import numpy, PIL, pypdfium2']).status === 0;
const skip = installed ? false : 'MinerU\'s Python is not installed';

async function crops(pdf: Buffer, result: MineruResult) {
  const directory = await mkdtemp(`${tmpdir()}/oit-pictures-`);
  try {
    const service = new MineruService({ PARSER: 'mineru', MINERU_PYTHON: python }, root, directory);
    const output = await service.padTableImages(pdf, { result, files: files(result) });
    const { blocks, assets } = mineruBlocks(output.result, output.files);
    return { blocks: blocks.map(block => [block.type, block.asset ? 'image' : block.text]), sizes: assets.map(asset => { const { width, height } = imageDimensions(asset.bytes)!; return [points(width), points(height)]; }), widths: blocks.flatMap(block => block.widthPt ? [Math.round(block.widthPt)] : []) };
  } finally { await rm(directory, { recursive: true, force: true }); }
}
const near = (actual: number[], expected: number[], within = 2) => assert.ok(actual.length === expected.length && actual.every((value, index) => Math.abs(value - expected[index]!) <= within), `${actual} is not ${expected}`);
const TEXT = { text: 'A page of ordinary text, as in any book.' };

test('a cover that is one embedded picture is shown whole', { skip }, async () => {
  const result = { pages: [cover()] };
  for (const page of [{ pictures: [COVER] }, { pictures: [COVER], form: true }]) {
    const { blocks, sizes, widths } = await crops(picturesPdf([page, TEXT, TEXT]), result);
    assert.deepEqual(blocks, shape(result));
    near(sizes[0]!, [450, 585]);
    near(widths, [450]);
  }
});

test('a cover on a turned page is shown whole', { skip }, async () => {
  // Shown turned by 90 degrees, the picture spans 585 by 450 points of an 800 by 600 page.
  const result: MineruResult = { pages: [{ page_idx: 0, blocks: [{ type: 'image', image_source: 'images/turned.jpg', bbox: [0.4, 0.3, 0.6, 0.6] }] }] };
  const { sizes } = await crops(picturesPdf([{ pictures: [COVER], rotate: 90 }, TEXT, TEXT]), result);
  near(sizes[0]!, [585, 450]);
});

test('a scanned book, where every page is a picture, is read as text as before', { skip }, async () => {
  const scan: Rect = [0, 0, WIDTH, HEIGHT];
  const figure = { type: 'image', content: '', image_source: 'images/page_2_image_1.jpg', bbox: box([200, 500, 400, 700]) };
  const result: MineruResult = { pages: [cover(), { page_idx: 1, blocks: [figure, { type: 'text', content: 'The text of a scanned page.', bbox: box([60, 100, 540, 450]) }] }] };
  // With and without the invisible text that recognition software leaves behind the picture.
  for (const pages of [[{ pictures: [scan] }, { pictures: [scan] }, { pictures: [scan] }], [{ pictures: [scan] }, { pictures: [scan], ...TEXT }, { pictures: [scan], ...TEXT }], [{ pictures: [scan] }]]) {
    const kept: MineruResult = { pages: result.pages.slice(0, pages.length) };
    const { blocks, sizes } = await crops(picturesPdf(pages), kept);
    assert.deepEqual(blocks, shape(kept));
    // The figures keep MinerU's box and its padding, far from the size of the page.
    for (const [width, height] of sizes) assert.ok(width! < 300 && height! < 370, `${width} x ${height}`);
  }
});

test('an ordinary page with a large figure keeps its text, and the figure is not cut out of its own picture', { skip }, async () => {
  const picture: Rect = [80, 300, 520, 760];
  const text = { type: 'text', content: 'Text under the figure.', bbox: box([72, 55, 300, 75]) };
  // MinerU's box misses the title at the top of the picture and reads it as a caption.
  const image = { type: 'image', content: '', image_source: 'images/f.jpg', bbox: box([85, 305, 515, 700]), captions: [{ content: 'Title', bbox: box([250, 735, 350, 755]) }, { content: 'Figure 1. A figure', bbox: box([200, 270, 400, 290]) }] };
  const pdf = picturesPdf([{ pictures: [picture], ...TEXT }, TEXT, TEXT]);
  for (const type of ['image', 'chart']) {
    const result: MineruResult = { pages: [{ page_idx: 0, blocks: [{ ...image, type }, text] }] };
    const { blocks, sizes } = await crops(pdf, result);
    assert.deepEqual(blocks, [['figure', 'image'], ['caption', 'Title'], ['caption', 'Figure 1. A figure'], ['paragraph', 'Text under the figure.']]);
    near(sizes[0]!, [440, 460], 5);
  }
});

test('a page with a picture and a text layer of its own, or with something beside the picture, stays in pieces', { skip }, async () => {
  const pieces = shape({ pages: [cover()] });
  const withText = await crops(picturesPdf([{ pictures: [COVER], ...TEXT }, TEXT, TEXT]), { pages: [cover()] });
  assert.deepEqual(withText.blocks, pieces);
  // The words MinerU read in the picture also keep the figure from growing over them.
  assert.ok(withText.sizes[0]![0]! < 300 && withText.sizes[0]![1]! < 370);
  const beside: MineruResult = { pages: [{ page_idx: 0, blocks: [...cover().blocks, { type: 'text', content: 'Drawn as lines, below the picture.', bbox: box([80, 100, 500, 140]) }] }] };
  const partly = await crops(picturesPdf([{ pictures: [COVER] }, TEXT, TEXT]), beside);
  assert.deepEqual(partly.blocks, shape(beside));
  assert.ok(partly.sizes[0]![0]! < 300);
});

test('a figure never takes in its own printed caption or a part of the picture the page hides', { skip }, async () => {
  const figure: Rect = [100, 420, 500, 700], caption: Rect = [100, 396, 400, 412];
  const pageOf = (page_idx: number) => ({ page_idx, blocks: [
    { type: 'text', content: 'A paragraph.', bbox: box([72, 56, 300, 74]) },
    { type: 'image', image_source: `images/f${page_idx}.jpg`, bbox: box([102, 424, 498, 698]), captions: [{ content: 'Figure 3: Success rate.', bbox: box(caption) }] },
  ] });
  const printed = { text: 'Figure 3: Success rate.', textAt: [102, 400] as [number, number] };
  const { sizes } = await crops(picturesPdf([
    // Trimmed as LaTeX does it: the picture reaches below its caption, but a clip path hides that part.
    { pictures: [[100, 340, 500, 700]], clip: figure, ...printed },
    // The picture's blank edge runs under the caption.
    { pictures: [[100, 380, 500, 700]], ...printed },
    { text: 'Text.' }, { text: 'Text.' }, { text: 'Text.' }, { text: 'Text.' },
  ]), { pages: [pageOf(0), pageOf(1)] });
  near(sizes[0]!, [400, 280], 6);
  assert.ok(sizes[1]![1]! < 300, `the caption was cut into the figure: ${sizes[1]}`);
  // Mostly hidden, a picture is not the page: here only the piece MinerU found is shown.
  const hidden = await crops(picturesPdf([{ pictures: [[40, 140, 560, 660]], clip: [200, 400, 400, 560] }, { text: 'Text.' }, { text: 'Text.' }, { text: 'Text.' }]), { pages: [{ page_idx: 0, blocks: [
    { type: 'image', image_source: 'images/f.jpg', bbox: box([202, 402, 398, 558]) }] }] });
  near(hidden.sizes[0]!, [200, 160], 6);
});

test('a chart that is not an embedded picture keeps MinerU\'s own image', { skip }, async () => {
  const result: MineruResult = { pages: [{ page_idx: 0, blocks: [{ type: 'chart', content: '', image_source: 'images/c.jpg', bbox: box([100, 300, 500, 600]) }] }] };
  const directory = await mkdtemp(`${tmpdir()}/oit-pictures-`);
  try {
    const before = files(result);
    const { files: after } = await new MineruService({ MINERU_PYTHON: python }, root, directory).padTableImages(picturesPdf([TEXT, TEXT]), { result, files: before });
    assert.deepEqual(after, before);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('a saved book gets its whole cover while every other block, chapter and translation stays as it was', async () => {
  const directory = await mkdtemp(`${tmpdir()}/oit-cover-`);
  const store = new Store(directory);
  try {
    await store.initialize();
    const id = '00000000-0000-4000-8000-000000000001';
    const blocks: DocumentBlock[] = [
      { id: 'a', type: 'paragraph', text: "O'REILLY", page: 1 }, { id: 'b', type: 'heading', level: 1, text: 'Software Engineering at Google', page: 1 },
      { id: 'c', type: 'figure', text: '', asset: 'figure-1.jpg', widthPt: 210.2, page: 1 }, { id: 'd', type: 'paragraph', text: 'Text.', page: 2 },
      { id: 'e', type: 'figure', text: '', asset: 'figure-2.jpg', widthPt: 300, page: 2 }, { id: 'f', type: 'paragraph', text: 'Long. '.repeat(100), page: 3 }, { id: 'g', type: 'figure', text: '', asset: 'figure-3.jpg', page: 3 },
    ];
    const document: SourceDocument = { id, name: 'book.pdf', format: 'pdf', kind: 'book', sourceHash: 'x', pageCount: 3, blocks, warnings: [], createdAt: '2026-01-01T00:00:00.000Z',
      chapters: [{ id: 'ch-1', title: 'Cover', startBlock: 0, endBlock: 3 }, { id: 'ch-2', title: 'Text', startBlock: 3, endBlock: 7 }] };
    const assets = ['figure-1.jpg', 'figure-2.jpg', 'figure-3.jpg'].map(name => ({ name, bytes: Buffer.from(name) }));
    await store.create(document, picturesPdf([{ pictures: [COVER] }, TEXT, TEXT]), assets);
    await store.saveUnits(id, 'zh-Hans', { b: 'Google 软件工程', d: '正文。', f: '很长。' });
    const before = (await store.load(id))!;

    let asked = 0;
    const mineru = { pagePicture: async (_input: Buffer, page: number) => { asked++; return page === 2 ? undefined : jpeg(1250, 1625); } } as unknown as MineruService;
    assert.equal(await restoreCover(store, mineru, id, 2), undefined);
    assert.equal(asked, 1);
    assert.equal(await restoreCover(store, mineru, id, 3), undefined);
    assert.equal(asked, 1, 'a page with a lot of text is not even looked at');
    assert.deepEqual(await store.load(id), before);

    assert.deepEqual(await restoreCover(store, mineru, id), { blockId: 'c', from: 'figure-1.jpg', to: 'figure-1-whole.jpg', widthPt: 450 });
    const after = (await store.load(id))!;
    assert.deepEqual(after.document.blocks[2], { ...blocks[2], asset: 'figure-1-whole.jpg', widthPt: 450 });
    assert.deepEqual({ ...after, document: { ...after.document, blocks: after.document.blocks.map(block => block.id === 'c' ? blocks[2]! : block) } }, before);
    assert.deepEqual(imageDimensions(await readFile(store.assetPath(id, 'figure-1-whole.jpg')!)), { width: 1250, height: 1625 });
    for (const { name, bytes } of assets) assert.deepEqual(await readFile(store.assetPath(id, name)!), bytes);

    // Running it again changes nothing.
    assert.equal(await restoreCover(store, mineru, id), undefined);
    assert.deepEqual(await store.load(id), after);
  } finally { await store.close(); await rm(directory, { recursive: true, force: true }); }
});
