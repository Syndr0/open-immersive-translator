import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportDocument } from '../src/export.ts';
import type { DocumentRecord } from '../src/store.ts';

// MinerU sometimes keeps a numbered equation inside its paragraph as `$…\tag{n}$`.
const record: DocumentRecord = {
  document: {
    id: '00000000-0000-0000-0000-000000000000', name: 'notes.pdf', format: 'pdf', sourceHash: 'x', warnings: [], createdAt: '2026-12-06T00:00:00.000Z',
    blocks: [{ id: 'p', type: 'paragraph', text: 'We use $a \\leq b \\tag{5.6}$ for any $a$.' }],
  },
  translations: { 'zh-Hans': { targetLanguage: 'zh-Hans', units: { p: '我们使用 $a \\leq b \\tag{5.6}$，对任意 $a$ 成立。' } } },
};

test('Markdown bold and escapes in a block export as HTML formatting, and stay Markdown in Markdown', () => {
  const bold: DocumentRecord = {
    document: { ...record.document, blocks: [{ id: 'q', type: 'paragraph', text: '**RQ1: Efficacy.** We use search\\_method.' }, { id: 'a', type: 'paragraph', text: 'By [A. Author](https://orcid.org/1?a=1&b=2).' }] },
    translations: { 'zh-Hans': { targetLanguage: 'zh-Hans', units: { q: '**RQ1：效能。** 我们使用 search\\_method。', a: '作者 [A. Author](https://orcid.org/1?a=1&b=2)。' } } },
  };
  const html = exportDocument(bold, 'zh-Hans', 'html', 'bilingual');
  assert.match(html, /By <a href="https:\/\/orcid\.org\/1\?a=1&amp;b=2">A\. Author<\/a>\./);
  assert.match(html, /<strong>RQ1: Efficacy\.<\/strong> We use search_method\./);
  assert.match(html, /<strong>RQ1：效能。<\/strong> 我们使用 search_method。/);
  assert.doesNotMatch(html, /\*\*/);
  assert.match(exportDocument(bold, 'zh-Hans', 'md', 'bilingual'), /\*\*RQ1: Efficacy\.\*\* We use search\\_method\./);
});

test('a numbered equation left inline exports as display math, with no KaTeX error', () => {
  const html = exportDocument(record, 'zh-Hans', 'html', 'bilingual');
  assert.doesNotMatch(html, /katex-error|ParseError/);
  assert.equal(html.match(/<math[^>]*display="block"/g)?.length, 2);
  assert.match(html, /5\.6/);

  const markdown = exportDocument(record, 'zh-Hans', 'md', 'bilingual');
  assert.match(markdown, /We use \$\$a \\leq b \\tag\{5\.6\}\$\$ for any \$a\$\./);
  assert.match(markdown, /我们使用 \$\$a \\leq b \\tag\{5\.6\}\$\$，对任意 \$a\$ 成立。/);
});

test('tables with original images and references export as-is without translation', () => {
  const paper: DocumentRecord = {
    document: {
      ...record.document,
      blocks: [
        { id: 'c', type: 'caption', text: 'Table 1: Experimental setup.' },
        { id: 't', type: 'table', text: '', asset: 'table-1.jpg' },
        { id: 'r', type: 'reference', text: '[1] Vaswani et al. Attention Is All You Need. 2017.' },
      ],
    },
    translations: { 'zh-Hans': { targetLanguage: 'zh-Hans', units: { c: '表 1：实验设置。' } } },
  };
  const images = new Map([['table-1.jpg', 'data:image/jpeg;base64,QUJD']]);
  const html = exportDocument(paper, 'zh-Hans', 'html', 'translated', images);
  assert.match(html, /表 1：实验设置。/);
  assert.match(html, /<section class="table"><img src="data:image\/jpeg;base64,QUJD" alt=""><\/section>/);
  assert.match(html, /<section class="reference"><p>\[1\] Vaswani et al\. Attention Is All You Need\. 2017\.<\/p><\/section>/);
  const md = exportDocument(paper, 'zh-Hans', 'md', 'bilingual', images);
  assert.match(md, /!\[\]\(data:image\/jpeg;base64,QUJD\)/);
  assert.match(md, /\[1\] Vaswani et al\. Attention Is All You Need\. 2017\./);
  assert.doesNotMatch(md, /Untranslated source/);
});

test('academic paper HTML export applies front-matter classes, serif English / sans Chinese, and white table cards', () => {
  const paper: DocumentRecord = {
    document: {
      ...record.document,
      blocks: [
        { id: 'h0', type: 'heading', level: 1, page: 1, text: 'Learning Transferable Visual Models' },
        { id: 'au', type: 'paragraph', page: 1, text: '**Alec Radford** 1' },
        { id: 'ab', type: 'heading', level: 2, page: 1, text: 'Abstract' },
        { id: 'bd', type: 'paragraph', page: 1, text: 'Vision systems are trained to predict fixed categories.' },
      ],
    },
    translations: {
      'zh-Hans': {
        targetLanguage: 'zh-Hans',
        units: {
          h0: '学习可迁移的视觉模型',
          // Saved before authors were left alone; no longer shown.
          au: '**亚历克·拉德福德** 1',
          ab: '摘要',
          bd: '视觉系统通常被训练来预测固定类别。',
        },
      },
    },
  };
  const html = exportDocument(paper, 'zh-Hans', 'html', 'bilingual');
  assert.match(html, /<section class="heading front-title">/);
  assert.match(html, /<section class="paragraph front-authors">/);
  assert.match(html, /<section class="heading front-abstract">/);
  for (const [format, mode] of [['html', 'bilingual'], ['html', 'translated'], ['md', 'bilingual'], ['md', 'translated']] as const) {
    const text = exportDocument(paper, 'zh-Hans', format, mode);
    assert.match(text, /Alec Radford/); assert.doesNotMatch(text, /拉德福德/);
  }
  assert.doesNotMatch(html, /<p class="note">Open Immersive Translator/);
  assert.match(html, /Georgia/);
  assert.match(html, /\.table img\{[^}]*padding:10px 14px/);
});

test('HTML export writes physical --asset-width from block.widthPt or legacy fallback map with screen/print scale', () => {
  const paper: DocumentRecord = {
    document: {
      ...record.document,
      blocks: [
        { id: 'f1', type: 'figure', text: '', asset: 'figure-1.jpg', widthPt: 486.4 },
        { id: 't1', type: 'table', text: '', asset: 'table-1.jpg' },
        { id: 'eq', type: 'formula', text: '', asset: 'formula-1.png', widthPt: 180 },
      ],
    },
    translations: { 'zh-Hans': { targetLanguage: 'zh-Hans', units: {} } },
  };
  const images = new Map([
    ['figure-1.jpg', 'data:image/jpeg;base64,QUJD'],
    ['table-1.jpg', 'data:image/jpeg;base64,QUJD'],
    ['formula-1.png', 'data:image/png;base64,QUJD'],
  ]);
  const legacyWidths = new Map([['table-1.jpg', 206.6]]);
  const html = exportDocument(paper, 'zh-Hans', 'html', 'bilingual', images, legacyWidths);
  assert.match(html, /--asset-scale:1\.25/);
  assert.match(html, /@media print\{body\{--asset-scale:1/);
  assert.match(html, /<section class="figure"><img src="data:image\/jpeg;base64,QUJD" alt="" style="--asset-width:486\.4pt"><\/section>/);
  assert.match(html, /<section class="table"><img src="data:image\/jpeg;base64,QUJD" alt="" style="--asset-width:206\.6pt"><\/section>/);
  assert.match(html, /<section class="formula"><img src="data:image\/png;base64,QUJD" alt="" style="--asset-width:180pt"><\/section>/);
});

test('source mode exports original blocks only without translations or untranslated placeholders', () => {
  const md = exportDocument(record, 'zh-Hans', 'md', 'source');
  assert.match(md, /We use \$\$a \\leq b \\tag\{5\.6\}\$\$ for any \$a\$\./);
  assert.doesNotMatch(md, /我们使用|Untranslated source/);
  const html = exportDocument(record, 'zh-Hans', 'html', 'source');
  assert.match(html, /<html lang="und">/);
  assert.match(html, /Open Immersive Translator · Source/);
  assert.doesNotMatch(html, /class="translation"|我们使用|Untranslated source/);
});
