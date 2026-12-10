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
