import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strToU8, zipSync } from 'fflate';
import { exportDocument } from '../src/export.ts';
import { parseDocument } from '../src/parser.ts';
import type { DocumentRecord } from '../src/store.ts';

const read = async (name: string, input: string | Uint8Array) => (await parseDocument(name, Buffer.from(input), { PARSER: 'basic' })).blocks;
const shape = (blocks: Awaited<ReturnType<typeof read>>) => blocks.map(block => [block.type, block.level ?? null, block.marker ?? null, block.text]);

test('Markdown lists keep their markers, nesting and wrapped lines; rules, bold openings and years are no items', async () => {
  assert.deepEqual(shape(await read('t.md', 'Written in\n2020. A year, then:\n- one\n  goes on\n  - inner\n    1. deep\n- [ ] open\n- [x] done\n\n* * *\n\n**Bold** opens.\n\n3) third\n')), [
    ['paragraph', null, null, 'Written in\n2020. A year, then:'],
    ['list', null, '•', 'one\ngoes on'], ['list', 2, '•', 'inner'], ['list', 3, '1.', 'deep'],
    ['list', null, '☐', 'open'], ['list', null, '☑', 'done'],
    ['paragraph', null, null, '* * *'], ['paragraph', null, null, '**Bold** opens.'], ['list', null, '3)', 'third'],
  ]);
});

test('HTML lists keep their markers, start number and nesting', async () => {
  assert.deepEqual(shape(await read('t.html', '<p>Goals:</p><ul><li>One <b>bold</b><li><p>Two</p><ul><li>Inner</li></ul></li></ul><ol start="3"><li>Third</li><li>Fourth</li></ol><p>End.</p>')), [
    ['paragraph', null, null, 'Goals:'], ['list', null, '•', 'One bold'], ['list', null, '•', 'Two'], ['list', 2, '•', 'Inner'],
    ['list', null, '3.', 'Third'], ['list', null, '4.', 'Fourth'], ['paragraph', null, null, 'End.'],
  ]);
});

test('Word documents keep their headings and lists', async () => {
  const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"', xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const p = (text: string, props = '') => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;
  const item = (level: number) => `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr>`;
  const docx = zipSync(Object.fromEntries(Object.entries({
    '[Content_Types].xml': `${xml}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>`,
    '_rels/.rels': `${xml}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${xml}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="r2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>`,
    'word/styles.xml': `${xml}<w:styles ${w}><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>`,
    'word/numbering.xml': `${xml}<w:numbering ${w}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
    'word/document.xml': `${xml}<w:document ${w}><w:body>${p('Goals', '<w:pStyle w:val="Heading1"/>')}${p('The report has these goals:')}${p('Keep promises', item(0))}${p('First step', item(1))}${p('Save time &amp; money', item(0))}${p('A closing line.')}</w:body></w:document>`,
  }).map(([name, text]) => [name, strToU8(text)])));
  assert.deepEqual(shape(await read('t.docx', docx)), [
    ['heading', 1, null, 'Goals'], ['paragraph', null, null, 'The report has these goals:'],
    ['list', null, '•', 'Keep promises'], ['list', 2, '1.', 'First step'], ['list', null, '•', 'Save time & money'], ['paragraph', null, null, 'A closing line.'],
  ]);
});

test('exports keep nested lists, inline code, emphasis and frames', () => {
  const record: DocumentRecord = {
    document: { id: 'x', name: 'notes.pdf', format: 'pdf', sourceHash: 'x', warnings: [], createdAt: '2026-12-31T00:00:00.000Z', blocks: [
      { id: 'a', type: 'list', marker: '•', text: 'Run `go fmt`' }, { id: 'b', type: 'list', marker: '◦', level: 2, text: 'every *single* day' },
      { id: 'c', type: 'paragraph', box: 1, text: 'Loop:\n\u2003step' }, { id: 'd', type: 'paragraph', box: 1, text: 'Done.' }, { id: 'e', type: 'paragraph', text: 'After.' },
    ] },
    translations: { 'zh-Hans': { targetLanguage: 'zh-Hans', units: { a: '运行 `go fmt`', b: '*每一*天', c: '循环：\n\u2003步骤', d: '完成。', e: '之后。' } } },
  };
  const md = exportDocument(record, 'zh-Hans', 'md', 'source'), html = exportDocument(record, 'zh-Hans', 'html', 'bilingual');
  assert.match(md, /^- Run `go fmt`$/m);
  assert.match(md, /^ {4}- every \*single\* day$/m);
  assert.match(html, /运行 <code>go fmt<\/code>/);
  assert.match(html, /<em>每一<\/em>天/);
  assert.match(html, /class="list" style="margin-left:1\.75em"/);
  assert.match(html, /class="paragraph boxed box-start">[\s\S]*循环：<br>\u2003步骤[\s\S]*class="paragraph boxed box-end">[\s\S]*class="paragraph">/);
});
