import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { SourceDocument } from '@oit/core';
import { MineruService, mineruBlocks, type MineruBBox, type MineruResult } from '../src/mineru.ts';
import { applyStructure, type PdfStructure } from '../src/pdf-structure.ts';
import { restoreStructure } from '../src/restore-structure.ts';

const WIDTH = 600, HEIGHT = 800;
type Line = [font: string, size: number, x: number, y: number, text: string];
/** A PDF with one content stream a page, in the standard fonts. */
function pdf(pages: Array<{ lines: Line[]; draw?: string }>): Buffer {
  const fonts = { F: 'Helvetica', B: 'Helvetica-Bold', I: 'Helvetica-Oblique', C: 'Courier', S: 'Symbol' };
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '', ...Object.values(fonts).map(name => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} >>`)];
  const used = Object.keys(fonts).map((key, index) => `/${key} ${index + 3} 0 R`).join(' ');
  const kids = pages.map(({ lines, draw = '' }) => {
    const stream = `${draw}\n${lines.map(([font, size, x, y, text]) => `BT /${font} ${size} Tf ${x} ${y} Td (${text}) Tj ET`).join('\n')}`;
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${WIDTH} ${HEIGHT}] /Contents ${objects.length + 1} 0 R /Resources << /Font << ${used} >> >> >>`);
    return `${objects.length} 0 R`;
  });
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
  let file = '%PDF-1.7\n';
  const offsets = objects.map((object, index) => { const at = file.length; file += `${index + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const xref = file.length;
  return Buffer.from(`${file}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1');
}
const box = (left: number, bottom: number, right: number, top: number): MineruBBox => [left / WIDTH, 1 - top / HEIGHT, right / WIDTH, 1 - bottom / HEIGHT];

const root = fileURLToPath(new URL('../../../', import.meta.url));
const python = process.env.MINERU_PYTHON || `${root}.venv-mineru/bin/python`;
const skip = spawnSync(python, ['-I', '-c', 'import pypdfium2']).status === 0 ? false : 'MinerU\'s Python is not installed';

const BODY = 'The committee reviewed the plan in detail and found that it keeps the promises made before.';
const PAGE = { lines: [
  ['F', 11, 72, 700, BODY],
  ['S', 11, 72, 670, '\\267'], ['F', 11, 90, 670, 'Keep every promise the interface has made'],
  ['S', 11, 108, 650, '\\267'], ['F', 11, 126, 650, 'A nested promise about storage'],
  ['F', 11, 72, 620, 'We call this'], ['I', 11, 138, 620, 'policy iteration'], ['F', 11, 220, 620, 'and run it with'], ['C', 11, 300, 620, 'gofmt_all'], ['F', 11, 365, 620, 'every day of the week.'],
  ['F', 11, 100, 570, 'Policy evaluation of the plan'], ['F', 11, 118, 554, 'Loop for each state'], ['F', 11, 136, 538, 'update the value'], ['F', 11, 118, 522, 'until it is small'], ['F', 11, 100, 506, 'Policy improvement.'],
] as Line[], draw: '0.9 g 90 495 420 92 re f 0 g' };
const TOP = { lines: [['F', 15, 72, 750, 'Example: Hash Ordering'], ['F', 11, 72, 700, BODY]] as Line[] };
const PLAIN = { lines: [['F', 9, 72, 760, 'Running head of the book'], ['F', 11, 72, 700, BODY], ['F', 11, 72, 684, BODY]] as Line[] };
const plain = (page_idx: number) => ({ page_idx, blocks: [{ type: 'header', content: 'Running head of the book', bbox: box(72, 757, 180, 769) }, { type: 'text', content: `${BODY} ${BODY}`, bbox: box(72, 680, 540, 712) }] });
// The first page is a plain one: names and addresses at the top of a paper are left as they are read.
const READ: MineruResult = { pages: [
  plain(0),
  { page_idx: 1, blocks: [
    { type: 'text', content: BODY, bbox: box(72, 696, 540, 712) },
    { type: 'text', content: 'Keep every promise the interface has made', bbox: box(90, 666, 300, 682) },
    { type: 'text', content: 'A nested promise about storage', bbox: box(126, 646, 290, 662) },
    { type: 'text', content: 'We call this policy iteration and run it with gofmt\\_all every day of the week.', bbox: box(72, 616, 490, 632) },
    { type: 'text', content: 'Policy evaluation of the plan Loop for each state update the value until it is small Policy improvement.', bbox: box(100, 502, 300, 582) },
  ] },
  { page_idx: 2, blocks: [{ type: 'header', content: 'Example: Hash Ordering', bbox: box(72, 746, 240, 765) }, { type: 'text', content: BODY, bbox: box(72, 696, 540, 712) }] },
  ...[3, 4, 5].map(plain),
] };

async function structureOf(file: Buffer): Promise<PdfStructure> {
  const directory = await mkdtemp(`${tmpdir()}/oit-structure-`);
  try { return (await new MineruService({ ...process.env, MINERU_PYTHON: python }, root, directory).structure(file, [0, 1, 2, 3, 4, 5]))!; } finally { await rm(directory, { recursive: true, force: true }); }
}

test('bullets, nesting, emphasis, code, framed lines and a heading taken for a running head come from the PDF itself', { skip }, async () => {
  const structure = await structureOf(pdf([PLAIN, PAGE, TOP, PLAIN, PLAIN, PLAIN]));
  const { blocks } = mineruBlocks(applyStructure(READ, structure), {});
  assert.deepEqual(blocks.slice(1, 8).map(block => [block.type, block.level ?? null, block.marker ?? null, Boolean(block.box), block.text]), [
    ['paragraph', null, null, false, BODY],
    ['list', null, '•', false, 'Keep every promise the interface has made'],
    ['list', 2, '•', false, 'A nested promise about storage'],
    ['paragraph', null, null, false, 'We call this *policy iteration* and run it with `gofmt_all` every day of the week.'],
    ['paragraph', null, null, true, 'Policy evaluation of the plan\n\u2003Loop for each state\n\u2003\u2003update the value\n\u2003until it is small\nPolicy improvement.'],
    ['heading', blocks[6]!.level, null, false, 'Example: Hash Ordering'],
    ['paragraph', null, null, false, BODY],
  ]);
  assert.equal(blocks.some(block => block.text.includes('Running head')), false);
});

test('a book read before gets the same in place: ids, translations and chapters stay with their blocks', { skip }, async () => {
  const structure = await structureOf(pdf([PLAIN, PAGE, TOP, PLAIN, PLAIN, PLAIN]));
  const saved = mineruBlocks(READ, {}).blocks.map((block, index) => ({ ...block, id: `b${index}` }));
  assert.equal(saved.filter(block => block.type === 'list').length, 0);
  const document: SourceDocument = {
    id: 'd', name: 'book.pdf', format: 'pdf', sourceHash: 'x', warnings: [], createdAt: '2026-12-31T00:00:00.000Z', pageCount: 6, blocks: saved,
    chapters: [{ id: 'one', title: 'One', startBlock: 0, endBlock: 6 }, { id: 'two', title: 'Two', startBlock: 6, endBlock: saved.length }],
  };
  const units = Object.fromEntries(saved.map(block => [block.id, `译 ${block.id}`]));
  const done = restoreStructure(document, structure, [units], () => 'new');
  assert.deepEqual(done.document.blocks.slice(1, 8).map(block => [block.id, block.type, block.level ?? null]), [['b1', 'paragraph', null], ['b2', 'list', null], ['b3', 'list', 2], ['b4', 'paragraph', null], ['b5', 'paragraph', null], ['new', 'heading', 2], ['b6', 'paragraph', null]]);
  assert.match(done.document.blocks[4]!.text, /\*policy iteration\* and run it with `gofmt_all`/);
  assert.match(done.document.blocks[5]!.text, /\n\u2003Loop for each state\n/);
  assert.deepEqual(done.document.chapters!.map(chapter => [chapter.startBlock, chapter.endBlock]), [[0, 6], [6, saved.length + 1]]);
  assert.deepEqual(done.units[0], units);
  // Doing it again changes nothing.
  assert.deepEqual(restoreStructure(done.document, structure, done.units).changed, []);
});

test('a paragraph cut by a page is joined as before when its ends are in italics or bold', () => {
  const styled = (text: string, kind: 'em' | 'strong', before: string, after: string, page: number) => ({ page, kind, text, before, after });
  const first = 'We compare the method with supervised training, prompting and the state-of-the-art', second = 'RL-based methods. Each of them is described in the appendix of the paper.';
  const cut = 'The values are found by the procedure that is known as policy iter-', rest = 'ation and it is repeated until nothing changes any more in the table.';
  const joined = (texts: string[], runs: PdfStructure['runs']) => mineruBlocks(applyStructure({ pages: texts.map((content, i) => ({ page_idx: i + 1, blocks: [{ type: 'text', content, bbox: box(72, 300, 540, 340) }] })) }, { marks: [], heads: [], runs }), {}).blocks.map(block => block.text);
  assert.deepEqual(joined([first, second], [styled('RL-based methods', 'em', '', 'eachofthemisdescribed', 2)]), [`${first} *RL-based methods*. Each of them is described in the appendix of the paper.`]);
  assert.deepEqual(joined([cut, rest], [styled('policy iter', 'em', 'thatisknownas', '', 1), styled('ation', 'em', '', 'anditisrepeated', 2)]), ['The values are found by the procedure that is known as *policy iteration* and it is repeated until nothing changes any more in the table.']);
});
