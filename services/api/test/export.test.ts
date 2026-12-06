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

test('a numbered equation left inline exports as display math, with no KaTeX error', () => {
  const html = exportDocument(record, 'zh-Hans', 'html', 'bilingual');
  assert.doesNotMatch(html, /katex-error|ParseError/);
  assert.equal(html.match(/<math[^>]*display="block"/g)?.length, 2);
  assert.match(html, /5\.6/);

  const markdown = exportDocument(record, 'zh-Hans', 'md', 'bilingual');
  assert.match(markdown, /We use \$\$a \\leq b \\tag\{5\.6\}\$\$ for any \$a\$\./);
  assert.match(markdown, /我们使用 \$\$a \\leq b \\tag\{5\.6\}\$\$，对任意 \$a\$ 成立。/);
});
