import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Provider } from '@oit/core';
import { glossaryKey } from '../src/provider.ts';
import { improves, lacksType, retranslate } from '../src/retranslate.ts';
import { Store } from '../src/store.ts';

test('a translation lacks type when italics, bold, code or lines of its source are gone', () => {
  assert.equal(lacksType('We call this *policy iteration* here.', '我们称之为策略迭代。'), true);
  assert.equal(lacksType('We call this *policy iteration* here.', '我们称之为*策略迭代*。'), false);
  assert.equal(lacksType('Run `go fmt` and **stop**.', '运行 `go fmt` 并停止。'), true);
  assert.equal(lacksType('Loop:\n\u2003step', '循环：步骤'), true);
  assert.equal(lacksType('Loop:\n\u2003step', '循环：\n\u2003步骤'), false);
  assert.equal(lacksType('Plain words with $\\pi$.', '带 $\\pi$ 的普通文字。'), false);
  assert.equal(lacksType('Anything', undefined), true);
});

test('only a translation that keeps more, whole and without loose marks, takes the place of another', () => {
  const source = 'We call this *policy iteration* and **stop** here.', old = '我们称之为策略迭代，并在此停止。';
  assert.equal(improves(source, old, '我们称之为*策略迭代*，并在此**停止**。'), true);
  assert.equal(improves(source, old, '我们称之为*策略迭代*，并在此停止。'), true, 'part of it is better than none');
  assert.equal(improves(source, old, '我们称之为策略迭代，并在这里停止。'), false);
  assert.equal(improves(source, old, '*策略迭代*。'), false, 'most of it is missing');
  assert.equal(improves(source, old, '我们称之为*策略迭代*，并在此**停止。'), false, 'a mark would show');
  assert.equal(improves(source, '我们称之为*策略迭代*，并**停止**。', '我们称之为*策略迭代*，并在此停止。'), false);
});

test('only blocks that lost their type are sent, with the glossary of the document, and worse answers change nothing', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'oit-retranslate-')), store = new Store(directory);
  await store.initialize();
  try {
    const sent: string[][] = [], contexts: Array<string | undefined> = [];
    const provider: Provider = {
      kind: 'test', model: 'one', configured: true, batch: { maxSegments: 10, maxCharacters: 5_000 },
      async translate(segments, _source, _target, _signal, context) {
        sent.push(segments.map(segment => segment.text)); contexts.push(context);
        return segments.map(({ id, text }) => ({ id, text: text.startsWith('Call') ? '称为*策略迭代*的方法。' : text.startsWith('Loop') ? '循环：\n步骤' : text.startsWith('Stub') ? '这个译文仍然没有标记。' : '新的*译文*。' }));
      },
    };
    const id = '11111111-1111-4111-8111-111111111111', createdAt = '2027-01-01T00:00:00.000Z';
    await store.create({ id, name: 'book.pdf', format: 'pdf', sourceHash: 'hash', warnings: [], createdAt, blocks: [
      { id: 'a', type: 'paragraph', text: 'Call it *policy iteration*.' }, { id: 'b', type: 'paragraph', text: 'Plain text.' }, { id: 'c', type: 'paragraph', text: 'Loop:\n\u2003step', box: 101 },
      { id: 'd', type: 'paragraph', text: 'Stubborn *words* stay.' }, { id: 'e', type: 'paragraph', text: 'Kept *already*.' }, { id: 'f', type: 'code', text: 'x = *y*' },
    ] }, Buffer.from('pdf'));
    const before = { a: '称为策略迭代的方法。', b: '普通文字。', c: '循环：步骤', d: '固执的词保持不变。', e: '*已经*保留。' };
    await store.saveUnits(id, 'zh-Hans', before);
    store.set(glossaryKey(provider, undefined, 'zh-Hans', 'hash'), 'Glossary:\npolicy iteration=策略迭代');

    assert.deepEqual(await retranslate(store, provider, id, 'zh-Hans', { dryRun: true }), { wanted: 3, replaced: 0, partial: 0, failed: 0 });
    assert.equal(sent.length, 0);
    assert.deepEqual(await retranslate(store, provider, id, 'zh-Hans'), { wanted: 3, replaced: 2, partial: 1, failed: 0 });
    // The one that came back without its mark is asked for once more, alone, and then left as it was.
    assert.deepEqual(sent, [['Call it *policy iteration*.', 'Loop:\n\u2003step', 'Stubborn *words* stay.'], ['Stubborn *words* stay.']]);
    assert.match(contexts[0]!, /policy iteration=策略迭代/);
    assert.deepEqual((await store.load(id))!.translations['zh-Hans']!.units, { ...before, a: '称为*策略迭代*的方法。', c: '循环：\n\u2003步骤' });
    assert.equal(await retranslate(store, provider, id, 'fr'), undefined);

    const failing: Provider = { ...provider, async translate() { throw new Error('no quota'); } };
    assert.deepEqual(await retranslate(store, failing, id, 'zh-Hans'), { wanted: 1, replaced: 0, partial: 1, failed: 1 });
    assert.equal((await store.load(id))!.translations['zh-Hans']!.units.d, before.d);
  } finally { await store.close(); await rm(directory, { recursive: true, force: true }); }
});
