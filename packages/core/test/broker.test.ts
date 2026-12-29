import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MemoryCache, balanceBatches, peelInlineWrappers, protect, restore, splitText, TranslationBroker, type Provider, type Segment, type TranslationResponse } from '../src/index.ts';

test('protected code, math, links and extension identities survive valid output', () => {
  const source = 'Read [[OIT_OPEN_0]]this[[OIT_CLOSE_0]] and `x=1`, $a+b$, https://example.test/a.';
  const encoded = protect(source);
  assert.equal(restore(encoded.text, encoded), source);
  assert.throws(() => restore(encoded.text.replace('⟪OIT_0⟫', ''), encoded), /protected/);
  assert.throws(() => restore(`${encoded.text} ⟪OIT_0⟫`, encoded), /protected/);
});

test('dollar amounts are prose, so what lies between two of them is translated', () => {
  const prose = [
    'Terra cost \\$3.082 and matched 136 references. One Sol draw per question cost \\$1.061 in total.',
    'The basic plan costs $5 a month and the team plan costs $12 a month.',
    'A range of $5-$10, or US$5M–$10M.',
    'It costs \\$5 for gpt\\_4o and \\$10 for its successor.',
    'It costs $5 for gpt_4o and $10 for its successor.',
    'Set $HOME and $PATH first.',
  ];
  for (const text of prose) assert.deepEqual(protect(text), { text, values: [] });
  const math: Array<[string, string[]]> = [
    ['Let $x$ and $2 ^ { 3 } ,$ hold.', ['$x$', '$2 ^ { 3 } ,$']],
    ['Padded $ \\alpha + 1 $ and $ q _ { n l } $ too.', ['$ \\alpha + 1 $', '$ q _ { n l } $']],
    ['Escaped by mistake: \\$\\hat{v}\\$ here.', ['\\$\\hat{v}\\$']],
    ['Displayed $$\\sum_i x_i$$ here.', ['$$\\sum_i x_i$$']],
    // An amount does not take the first dollar of a formula after it.
    ['It costs \\$5 when $x > 0$ and \\$10 when $\\alpha$ grows.', ['$x > 0$', '$\\alpha$']],
    ['It costs $5 when $x > 0$ holds.', ['$x > 0$']],
  ];
  for (const [text, values] of math) {
    const encoded = protect(text);
    assert.deepEqual(encoded.values, values);
    assert.equal(restore(encoded.text, encoded), text);
  }
});

test('translations cached while amounts counted as formulas are made again; all others are kept', async () => {
  const cache = new MemoryCache();
  const legacy = (text: string) => createHash('sha256').update(JSON.stringify(['v1', 'mock', 'm', 'auto', 'zh-Hans', text])).digest('hex');
  const kept = ['Plain prose.', 'A formula $a+b$ and $c$.', 'One amount: \\$5.'];
  const renewed = ['From \\$3.08 for Terra to \\$1.06 for Sol.', 'It costs $5 when $x$ holds.'];
  for (const text of [...kept, ...renewed]) cache.set(legacy(text), 'cached');
  const sent: string[] = [];
  const broker = new TranslationBroker({
    kind: 'mock', model: 'm', configured: true, batch: { maxSegments: 8, maxCharacters: 1000 },
    async translate(segments) { sent.push(...segments.map(segment => segment.text)); return segments.map(segment => ({ id: segment.id, text: `译${segment.text}` })); },
  }, cache);
  const translate = () => broker.translate({ targetLanguage: 'zh-Hans', segments: [...kept, ...renewed].map((text, index) => ({ id: String(index), text })) });
  assert.deepEqual((await translate()).results.map(result => result.text), ['cached', 'cached', 'cached', ...renewed.map(text => `译${text}`)]);
  assert.deepEqual(sent, [renewed[0], 'It costs $5 when ⟪OIT_0⟫ holds.']);
  // The new translations are cached in turn.
  await translate();
  assert.equal(sent.length, 2);
});

test('long strings split losslessly without cutting protected IDs or Unicode pairs', () => {
  const source = `${'hello '.repeat(20)}⟪OIT_123⟫${'😀 text '.repeat(20)}`;
  const parts = splitText(source, 35);
  assert.equal(parts.join(''), source);
  assert.ok(parts.every(part => !/^\uDE00|\uD83D$/.test(part)));
  assert.equal(parts.filter(part => part.includes('⟪OIT_123⟫')).length, 1);
});

test('long text splits at the end of a sentence when one ends past the middle of the budget', () => {
  const source = 'The first sentence is short. The second sentence keeps going for quite a while';
  assert.deepEqual(splitText(source, 50), ['The first sentence is short. ', 'The second sentence keeps going for quite a while']);
  assert.deepEqual(splitText('第一句话写得稍微长一点。第二句话短一些。', 16), ['第一句话写得稍微长一点。', '第二句话短一些。']);
  // With no sentence end past the middle, it falls back to a space.
  assert.deepEqual(splitText('one two three four five six seven eight nine ten', 20).join(''), 'one two three four five six seven eight nine ten');
});

test('the parts of a long block are rejoined with a space where the source had one, except in Chinese and Japanese', async () => {
  const provider: Provider = { kind: 'fixture', model: 'v1', configured: true, batch: { maxSegments: 1, maxCharacters: 40 },
    // Like a real translator, it drops the space at the end of each part.
    async translate(segments) { return segments.map(segment => ({ id: segment.id, text: segment.text.trim().toUpperCase() })); } };
  const text = 'The first sentence is here. The second one follows it.';
  const french = await new TranslationBroker(provider).translate({ segments: [{ id: 'a', text }], targetLanguage: 'fr' });
  assert.equal(french.results[0]?.text, 'THE FIRST SENTENCE IS HERE. THE SECOND ONE FOLLOWS IT.');
  const chinese = await new TranslationBroker(provider).translate({ segments: [{ id: 'a', text }], targetLanguage: 'zh-Hans' });
  assert.equal(chinese.results[0]?.text, 'THE FIRST SENTENCE IS HERE.THE SECOND ONE FOLLOWS IT.');
  const thai = await new TranslationBroker(provider).translate({ segments: [{ id: 'a', text }], targetLanguage: 'th' });
  assert.equal(thai.results[0]?.text, 'THE FIRST SENTENCE IS HERE. THE SECOND ONE FOLLOWS IT.');
});

test('cache is keyed by target language and provider output is associated with original IDs', async () => {
  let calls = 0;
  const provider: Provider = { kind: 'fixture', model: 'v1', configured: true,
    async translate(segments, _source, target) { calls++; return segments.map(s => ({ ...s, text: `${target}: ${s.text}` })); } };
  const broker = new TranslationBroker(provider);
  const request = { segments: [{ id: 'a', text: 'hello $x$' }], targetLanguage: 'fr' };
  const first = await broker.translate(request);
  assert.equal(first.results[0]?.text, 'fr: hello $x$');
  assert.equal((await broker.translate(request)).results[0]?.cached, true);
  await broker.translate({ ...request, targetLanguage: 'de' });
  assert.equal(calls, 2);
});

test('corrupt provider IDs and protected tokens fail without entering cache', async () => {
  const provider: Provider = { kind: 'bad', model: 'v1', configured: true,
    async translate(segments) { return [{ id: segments[0]!.id, text: 'lost the placeholder' }]; } };
  const result = await new TranslationBroker(provider).translate({ segments: [{ id: 'a', text: 'keep `code`' }], targetLanguage: 'fr' });
  assert.equal(result.results.length, 0); assert.match(result.errors[0]!.message, /protected/);
  await assert.rejects(() => new TranslationBroker(provider).translate({ segments: [{ id: 'a', text: 'x' }, { id: 'a', text: 'y' }], targetLanguage: 'fr' }), /unique/);
});

test('concurrency permits are released after errors and cancellation does not commit', async () => {
  let running = 0, peak = 0;
  const provider: Provider = { kind: 'fixture', model: 'v1', configured: true,
    async translate(segments) {
      running++; peak = Math.max(peak, running);
      await new Promise(resolve => setTimeout(resolve, 5)); running--;
      if (segments[0]!.text === 'fail') throw new Error('fixture failure');
      return segments;
    } };
  const broker = new TranslationBroker(provider, undefined, 2);
  const result = await broker.translate({ segments: ['fail', 'okay', 'again'].map((text, i) => ({ id: String(i), text })), targetLanguage: 'fr' });
  assert.equal(peak, 2); assert.equal(result.results.length, 2); assert.equal(result.errors.length, 1);
  const controller = new AbortController(); controller.abort(new Error('cancelled'));
  assert.match((await broker.translate({ segments: [{ id: 'last', text: 'late' }], targetLanguage: 'fr' }, controller.signal)).errors[0]!.message, /cancelled/);
});

test('a provider runs as many requests at once as it declares, up to 16', async () => {
  for (const [declared, expected] of [[12, 12], [99, 16]] as const) {
    let running = 0, peak = 0;
    const provider: Provider = { kind: 'fixture', model: 'v1', configured: true, concurrency: declared, batch: { maxSegments: 1, maxCharacters: 100 },
      async translate(segments) { running++; peak = Math.max(peak, running); await new Promise(resolve => setTimeout(resolve, 5)); running--; return segments; } };
    const segments = Array.from({ length: 40 }, (_, index) => ({ id: String(index), text: `Paragraph ${index}.` }));
    const result = await new TranslationBroker(provider).translate({ segments, targetLanguage: 'fr' });
    assert.equal(result.results.length, 40); assert.equal(peak, expected);
  }
});

test('duplicate text shares work within a request without merging segment identities', async () => {
  let calls = 0;
  const provider: Provider = { kind: 'fixture', model: 'v1', configured: true,
    async translate(segments) { calls++; await new Promise(resolve => setTimeout(resolve, 5)); return segments; } };
  const broker = new TranslationBroker(provider);
  const result = await broker.translate({ segments: [{ id: 'a', text: 'Repeated paragraph' }, { id: 'b', text: 'Repeated paragraph' }], targetLanguage: 'fr' });
  assert.equal(calls, 1);
  assert.deepEqual(result.results.map(item => item.id), ['a', 'b']);
});

test('aborting a queued request removes it without waiting for an occupied permit', async () => {
  let release!: () => void, started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  const provider: Provider = { kind: 'fixture', model: 'v1', configured: true,
    async translate(segments) { calls.push(segments[0]!.text); if (calls.length === 1) { started(); await gate; } return segments; } };
  const broker = new TranslationBroker(provider, undefined, 1);
  const first = broker.translate({ segments: [{ id: 'first', text: 'Occupied' }], targetLanguage: 'fr' });
  await ready;
  const controller = new AbortController();
  const second = broker.translate({ segments: [{ id: 'second', text: 'Cancelled' }], targetLanguage: 'fr' }, controller.signal);
  controller.abort(new Error('cancelled while queued'));
  const cancelled = await second;
  assert.match(cancelled.errors[0]!.message, /cancelled while queued/);
  release(); await first;
  const third = await broker.translate({ segments: [{ id: 'third', text: 'Next' }], targetLanguage: 'fr' });
  assert.equal(third.errors.length, 0);
  assert.deepEqual(calls, ['Occupied', 'Next']);
});

test('opt-in batching translates distinct paragraphs in one call with stable IDs and aliases', async () => {
  const calls: Segment[][] = [];
  const provider: Provider = { kind: 'batch', model: 'v1', configured: true, batch: { maxSegments: 8, maxCharacters: 12_000 },
    async translate(segments) { calls.push(segments); return segments.map(segment => ({ ...segment, text: `fr: ${segment.text}` })).reverse(); } };
  const broker = new TranslationBroker(provider);
  const segments = ['One `code` paragraph.', 'Second $x$ paragraph.', 'A third paragraph.', 'One `code` paragraph.'].map((text, index) => ({ id: `p${index}`, text }));
  const result = await broker.translate({ segments, targetLanguage: 'fr' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.length, 3);
  assert.deepEqual(result.results.map(({ id, text }) => ({ id, text })), segments.map(segment => ({ ...segment, text: `fr: ${segment.text}` })));
  assert.deepEqual(result.errors, []);
  const cached = await broker.translate({ segments, targetLanguage: 'fr' });
  assert.ok(cached.results.every(result => result.cached));
  assert.equal(calls.length, 1);
});

test('batch character and item budgets preserve long Unicode blocks and protected chunks', async () => {
  const calls: Segment[][] = [];
  let running = 0, peak = 0;
  const provider: Provider = { kind: 'batch', model: 'v1', configured: true, batch: { maxSegments: 3, maxCharacters: 100 },
    async translate(segments) {
      calls.push(segments); running++; peak = Math.max(peak, running);
      await new Promise(resolve => setTimeout(resolve, 2)); running--;
      return [...segments].reverse();
    } };
  const long = `${'😀 natural words. '.repeat(20)}keep \`code()\` and $E=mc^2$.`;
  const segments = [{ id: 'long', text: long }, { id: 'alias', text: long }, { id: 'short', text: 'A short paragraph.' }, { id: 'other', text: 'Another paragraph.' }];
  const result = await new TranslationBroker(provider).translate({ segments, targetLanguage: 'fr' });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.results.map(({ id, text }) => ({ id, text })), segments);
  assert.ok(calls.length > 1);
  assert.ok(calls.every(call => call.length <= 3 && call.reduce((sum, segment) => sum + segment.text.length, 0) <= 100));
  assert.ok(calls.flat().every(segment => !/^\uDC00|[\uD800-\uDBFF]$/.test(segment.text)));
  assert.equal(new Set(calls.flat().map(segment => segment.id)).size, calls.flat().length);
  assert.equal(calls.flat().some(segment => segment.id.startsWith('alias:')), false);
  assert.equal(peak, 2);
});

test('progress exposes cache hits and out-of-order completions with independent cumulative snapshots', async () => {
  const pending = new Map<string, { finish: () => void }>();
  let gated = false;
  const provider: Provider = { kind: 'fixture', model: 'v1', configured: true,
    async translate(segments) {
      if (gated) await new Promise<void>(resolve => { pending.set(segments[0]!.text, { finish: resolve }); });
      return segments.map(segment => ({ ...segment, text: `fr: ${segment.text}` }));
    } };
  const broker = new TranslationBroker(provider);
  await broker.translate({ segments: [{ id: 'warm', text: 'Cached' }], targetLanguage: 'fr' });
  gated = true;
  const snapshots: TranslationResponse[] = [];
  const segments = [{ id: 'slow', text: 'Slow' }, { id: 'cache', text: 'Cached' }, { id: 'fast', text: 'Fast' }, { id: 'alias', text: 'Fast' }, { id: 'blank', text: ' ' }];
  const resultPromise = broker.translate({ segments, targetLanguage: 'fr' }, undefined, snapshot => { snapshots.push(snapshot); });
  assert.deepEqual(snapshots.map(snapshot => snapshot.results.map(result => result.id)), [['cache', 'blank']]);
  snapshots[0]!.results[0]!.text = 'observer mutation';
  snapshots[0]!.results.push({ id: 'injected', text: 'injected' });
  pending.get('Fast')!.finish();
  await new Promise(resolve => setImmediate(resolve));
  const partial = snapshots.at(-1)!;
  assert.deepEqual(partial.results.map(result => result.id), ['cache', 'fast', 'alias', 'blank']);
  assert.equal(partial.results[0]!.text, 'fr: Cached');
  assert.equal(partial.results[0]!.cached, true);
  assert.equal(partial.results[1]!.cached, false);
  assert.notStrictEqual(partial.results[0], snapshots[0]!.results[0]);
  pending.get('Slow')!.finish();
  const result = await resultPromise;
  assert.deepEqual(result.results.map(result => result.id), segments.map(segment => segment.id));
  assert.deepEqual(result.errors, []);
  assert.notStrictEqual(result.results, snapshots.at(-1)!.results);
  assert.deepEqual(snapshots[0]!.results.map(result => result.id), ['cache', 'blank', 'injected']);
});

test('a marker-invalid batch member fails its aliases while valid peers alone enter cache', async () => {
  let corrupt = true;
  const calls: Segment[][] = [];
  const provider: Provider = { kind: 'batch', model: 'v1', configured: true, batch: { maxSegments: 8, maxCharacters: 12_000 },
    async translate(segments) {
      calls.push(segments);
      return segments.map(segment => ({ ...segment, text: corrupt && segment.text.includes('Bad') ? 'Bad missing token' : segment.text }));
    } };
  const broker = new TranslationBroker(provider);
  const request = { segments: [{ id: 'bad', text: 'Bad `code`' }, { id: 'good', text: 'Good $x$' }, { id: 'alias', text: 'Bad `code`' }], targetLanguage: 'fr' };
  const snapshots: TranslationResponse[] = [];
  const first = await broker.translate(request, undefined, snapshot => { snapshots.push(snapshot); });
  assert.deepEqual(first.results.map(result => result.id), ['good']);
  assert.deepEqual(first.errors.map(error => error.id), ['bad', 'alias']);
  assert.ok(first.errors.every(error => /protected/.test(error.message)));
  assert.ok(snapshots.some(snapshot => snapshot.errors.length === 2 && snapshot.results.length === 0));
  assert.equal(calls.length, 1);
  corrupt = false;
  const second = await broker.translate(request);
  assert.deepEqual(second.errors, []);
  assert.deepEqual(second.results.map(result => result.cached), [false, true, false]);
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.length, 1);
  assert.ok((await broker.translate(request)).results.every(result => result.cached));
  assert.equal(calls.length, 2);
});

for (const mode of ['missing', 'duplicate', 'unknown'] as const) {
  test(`a ${mode} batch ID set fails the batch without partial cache commits or hidden retries`, async () => {
    let calls = 0;
    const provider: Provider = { kind: 'batch', model: 'v1', configured: true, batch: { maxSegments: 8, maxCharacters: 12_000 },
      async translate(segments) {
        calls++;
        return mode === 'missing' ? segments.slice(1) : segments.map((segment, index) => ({ ...segment, id: index === 1 ? (mode === 'duplicate' ? segments[0]!.id : 'unknown') : segment.id }));
      } };
    const broker = new TranslationBroker(provider);
    const request = { segments: [{ id: 'a', text: 'One' }, { id: 'b', text: 'Two' }], targetLanguage: 'fr' };
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await broker.translate(request);
      assert.equal(result.results.length, 0);
      assert.deepEqual(result.errors.map(error => error.id), ['a', 'b']);
      assert.ok(result.errors.every(error => /segment IDs/.test(error.message)));
      assert.equal(calls, attempt + 1);
    }
  });
}

test('cancelled batches discard late output and remove queued work without caching aliases', async () => {
  let release!: () => void;
  let first = true;
  const calls: Segment[][] = [];
  const provider: Provider = { kind: 'batch', model: 'v1', configured: true, batch: { maxSegments: 2, maxCharacters: 100 },
    async translate(segments) {
      calls.push(segments);
      if (first) { first = false; await new Promise<void>(resolve => { release = resolve; }); }
      return segments;
    } };
  const broker = new TranslationBroker(provider, undefined, 1);
  const request = { segments: [{ id: 'a', text: 'One' }, { id: 'b', text: 'Two' }, { id: 'alias', text: 'One' }, { id: 'queued', text: 'Three' }], targetLanguage: 'fr' };
  const controller = new AbortController();
  const snapshots: TranslationResponse[] = [];
  const pending = broker.translate(request, controller.signal, snapshot => { snapshots.push(snapshot); });
  controller.abort(new Error('batch cancelled'));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(snapshots.some(snapshot => snapshot.errors.some(error => error.id === 'queued')));
  assert.equal(calls.length, 1);
  release();
  const cancelled = await pending;
  assert.deepEqual(cancelled.results, []);
  assert.deepEqual(cancelled.errors.map(error => error.id), request.segments.map(segment => segment.id));
  assert.ok(cancelled.errors.every(error => /batch cancelled/.test(error.message)));
  const recovered = await broker.translate(request);
  assert.deepEqual(recovered.errors, []);
  assert.ok(recovered.results.every(result => result.cached === false));
  assert.equal(calls.length, 3);
});

test('long-block progress waits for every chunk and cancellation keeps only finished peers', async () => {
  let release!: () => void;
  let hold = true;
  const calls: Segment[][] = [];
  const provider: Provider = { kind: 'batch', model: 'v1', configured: true, batch: { maxSegments: 2, maxCharacters: 100 },
    async translate(segments) {
      calls.push(segments);
      if (hold && calls.length === 2) await new Promise<void>(resolve => { release = resolve; });
      return segments;
    } };
  const broker = new TranslationBroker(provider);
  const long = 'words '.repeat(45);
  const request = { segments: [{ id: 'short', text: 'Done' }, { id: 'long', text: long }, { id: 'alias', text: long }], targetLanguage: 'fr' };
  const snapshots: TranslationResponse[] = [];
  const controller = new AbortController();
  const pending = broker.translate(request, controller.signal, snapshot => { snapshots.push(snapshot); });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(snapshots.at(-1)!.results.map(result => result.id), ['short']);
  controller.abort(new Error('long cancelled')); release();
  const cancelled = await pending;
  assert.deepEqual(cancelled.results.map(result => result.id), ['short']);
  assert.deepEqual(cancelled.errors.map(error => error.id), ['long', 'alias']);
  hold = false;
  const recovered = await broker.translate(request);
  assert.deepEqual(recovered.errors, []);
  assert.deepEqual(recovered.results.map(result => result.cached), [true, false, false]);
  assert.equal(recovered.results[1]!.text, long);
});

test('progress observer exceptions do not change results or poison cached output', async () => {
  const provider: Provider = { kind: 'fixture', model: 'v1', configured: true, async translate(segments) { return segments; } };
  const broker = new TranslationBroker(provider);
  const request = { segments: [{ id: 'a', text: 'One' }, { id: 'b', text: 'Two' }], targetLanguage: 'fr' };
  const first = await broker.translate(request, undefined, snapshot => { snapshot.results.length = 0; throw new Error('observer failed'); });
  assert.deepEqual(first.results.map(result => result.text), ['One', 'Two']);
  assert.deepEqual(first.errors, []);
  assert.ok((await broker.translate(request)).results.every(result => result.cached));
});

test('explicit provider errors fail only their aliases while successful peers are cached and failures remain retryable', async () => {
  let unavailable = true;
  const calls: Segment[][] = [];
  const provider: Provider = { kind: 'batch-errors', model: 'v1', configured: true, batch: { maxSegments: 8, maxCharacters: 12_000 },
    async translate(segments) {
      calls.push(segments);
      return segments.map(segment => unavailable && segment.text.includes('Unavailable')
        ? { id: segment.id, error: 'Fixture translation unavailable.' }
        : { ...segment, text: `fr: ${segment.text}` }).reverse();
    } };
  const broker = new TranslationBroker(provider);
  const request = { segments: [{ id: 'bad', text: 'Unavailable `code` paragraph' }, { id: 'good', text: 'Available $x$ paragraph' }, { id: 'bad-alias', text: 'Unavailable `code` paragraph' }, { id: 'good-alias', text: 'Available $x$ paragraph' }], targetLanguage: 'fr' };
  const snapshots: TranslationResponse[] = [];
  const first = await broker.translate(request, undefined, snapshot => {
    snapshots.push(structuredClone(snapshot));
    if (snapshot.errors[0]) snapshot.errors[0].message = 'observer mutation';
  });
  assert.deepEqual(first.results.map(result => result.id), ['good', 'good-alias']);
  assert.ok(first.results.every(result => result.text === 'fr: Available $x$ paragraph'));
  assert.deepEqual(first.errors, [{ id: 'bad', message: 'Fixture translation unavailable.' }, { id: 'bad-alias', message: 'Fixture translation unavailable.' }]);
  assert.ok(snapshots.some(snapshot => snapshot.errors.length === 2));
  assert.deepEqual(snapshots.at(-1), first);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.length, 2);

  const retry = await broker.translate(request);
  assert.deepEqual(retry.results.map(result => result.cached), [true, true]);
  assert.deepEqual(retry.errors, first.errors);
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.length, 1);
  assert.match(calls[1]![0]!.text, /Unavailable/);
  unavailable = false;
  const recovered = await broker.translate(request);
  assert.deepEqual(recovered.errors, []);
  assert.deepEqual(recovered.results.map(result => result.cached), [false, true, false, true]);
  assert.equal(calls.length, 3);
  assert.equal(calls[2]!.length, 1);
  assert.ok((await broker.translate(request)).results.every(result => result.cached));
  assert.equal(calls.length, 3);
});

test('an explicit failed long chunk cannot cache a partially translated block or its duplicate aliases', async () => {
  let failMiddle = true;
  const calls: Segment[][] = [];
  const provider: Provider = { kind: 'chunk-errors', model: 'v1', configured: true, batch: { maxSegments: 8, maxCharacters: 12_000 },
    async translate(segments) {
      calls.push(segments);
      return segments.map(segment => failMiddle && segment.id === 'long:1'
        ? { id: segment.id, error: 'The middle chunk is unavailable.' }
        : { ...segment }).reverse();
    } };
  const broker = new TranslationBroker(provider);
  const long = `${'Long paragraph words. '.repeat(360)}Keep \`code()\` and $E=mc^2$.`;
  const request = { segments: [{ id: 'long', text: long }, { id: 'peer', text: 'A complete peer with `code`.' }, { id: 'alias', text: long }], targetLanguage: 'fr' };
  const snapshots: TranslationResponse[] = [];
  const first = await broker.translate(request, undefined, snapshot => { snapshots.push(snapshot); });
  assert.deepEqual(first.results.map(result => result.id), ['peer']);
  assert.deepEqual(first.errors, [{ id: 'long', message: 'The middle chunk is unavailable.' }, { id: 'alias', message: 'The middle chunk is unavailable.' }]);
  assert.ok(snapshots.every(snapshot => snapshot.results.every(result => !['long', 'alias'].includes(result.id))));
  assert.equal(calls.length, 1);
  assert.ok(calls[0]!.some(segment => segment.id === 'long:0'));
  assert.ok(calls[0]!.some(segment => segment.id === 'long:2'));
  assert.equal(calls[0]!.some(segment => segment.id.startsWith('alias:')), false);

  failMiddle = false;
  const recovered = await broker.translate(request);
  assert.deepEqual(recovered.errors, []);
  assert.deepEqual(recovered.results.map(result => result.cached), [false, true, false]);
  assert.equal(recovered.results[0]!.text, long);
  assert.equal(recovered.results[2]!.text, long);
  assert.equal(calls.length, 2);
  assert.ok(calls[1]!.every(segment => segment.id.startsWith('long:')));
  assert.ok(calls[1]!.some(segment => segment.id === 'long:0'), 'successful chunks of a failed original block must also be retried');
  assert.ok((await broker.translate(request)).results.every(result => result.cached));
  assert.equal(calls.length, 2);
});

for (const malformed of [
  { name: 'non-string error', value: { error: 42 } },
  { name: 'blank error', value: { error: ' \n ' } },
  { name: 'null error', value: { error: null } },
  { name: 'both text and error', value: { text: 'Ambiguous success', error: 'Ambiguous failure' } },
] as const) {
  test(`a ${malformed.name} envelope fails atomically before caching a preceding valid peer`, async () => {
    let invalid = true;
    const calls: Segment[][] = [];
    const provider: Provider = { kind: 'malformed-errors', model: 'v1', configured: true, batch: { maxSegments: 8, maxCharacters: 12_000 },
      async translate(segments) {
        calls.push(segments);
        return segments.map((segment, index) => invalid && index === 1 ? { id: segment.id, ...malformed.value } : { ...segment }) as unknown as Awaited<ReturnType<Provider['translate']>>;
      } };
    const broker = new TranslationBroker(provider);
    const request = { segments: [{ id: 'valid-first', text: 'Valid peer `code`' }, { id: 'invalid-second', text: 'Invalid peer $x$' }], targetLanguage: 'fr' };
    const result = await broker.translate(request);
    assert.deepEqual(result.results, []);
    assert.deepEqual(result.errors.map(error => error.id), ['valid-first', 'invalid-second']);
    assert.equal(calls.length, 1, 'malformed output must not trigger hidden retries');
    invalid = false;
    const recovered = await broker.translate(request);
    assert.deepEqual(recovered.errors, []);
    assert.deepEqual(recovered.results.map(result => result.cached), [false, false]);
    assert.equal(calls.length, 2);
    assert.equal(calls[1]!.length, 2, 'the earlier valid peer must not have entered cache from the malformed batch');
    assert.ok((await broker.translate(request)).results.every(result => result.cached));
    assert.equal(calls.length, 2);
  });
}

test('explicit error entries still require the exact unique batch ID set', async () => {
  for (const wrongId of ['unknown', 'duplicate']) {
    let invalid = true, calls = 0;
    const provider: Provider = { kind: 'wrong-error-id', model: 'v1', configured: true, batch: { maxSegments: 8, maxCharacters: 12_000 },
      async translate(segments) {
        calls++;
        return invalid ? [{ ...segments[0]! }, { id: wrongId === 'unknown' ? 'not-requested' : segments[0]!.id, error: 'Unavailable' }] : segments;
      } };
    const broker = new TranslationBroker(provider);
    const request = { segments: [{ id: 'a', text: 'First' }, { id: 'b', text: 'Second' }], targetLanguage: 'fr' };
    const result = await broker.translate(request);
    assert.deepEqual(result.results, []);
    assert.deepEqual(result.errors.map(error => error.id), ['a', 'b']);
    assert.equal(calls, 1);
    invalid = false;
    const recovered = await broker.translate(request);
    assert.ok(recovered.results.every(result => result.cached === false));
    assert.equal(calls, 2);
  }
});

test('cancellation discards late explicit failures and successful peers without caching either', async () => {
  let release!: () => void;
  let first = true, calls = 0;
  const provider: Provider = { kind: 'cancel-errors', model: 'v1', configured: true, batch: { maxSegments: 8, maxCharacters: 12_000 },
    async translate(segments) {
      calls++;
      if (first) {
        first = false;
        await new Promise<void>(resolve => { release = resolve; });
        return [{ ...segments[0]! }, { id: segments[1]!.id, error: 'Late provider failure' }];
      }
      return segments;
    } };
  const broker = new TranslationBroker(provider);
  const request = { segments: [{ id: 'good', text: 'Good paragraph' }, { id: 'bad', text: 'Unavailable paragraph' }], targetLanguage: 'fr' };
  const controller = new AbortController();
  const pending = broker.translate(request, controller.signal);
  controller.abort(new Error('Request cancelled before provider completion')); release();
  const result = await pending;
  assert.deepEqual(result.results, []);
  assert.deepEqual(result.errors.map(error => error.id), ['good', 'bad']);
  assert.ok(result.errors.every(error => /cancelled before provider completion/.test(error.message)));
  const recovered = await broker.translate(request);
  assert.deepEqual(recovered.errors, []);
  assert.ok(recovered.results.every(result => result.cached === false));
  assert.equal(calls, 2);
});

test('broker appends per-batch local context and unmasked long-paragraph tails, and scopes cache by glossary', async () => {
  const seen: Array<{ ids: string[]; context: string | undefined }> = [];
  const provider: Provider = {
    kind: 'mock', model: 'm', configured: true, batch: { maxSegments: 1, maxCharacters: 120 }, concurrency: 1,
    async translate(segments, _source, target, _signal, context) {
      seen.push({ ids: segments.map(segment => segment.id), context });
      return segments.map(segment => ({ id: segment.id, text: `[${target}] ${segment.text}` }));
    },
  };
  const broker = new TranslationBroker(provider);
  const longBlock = 'First sentence keeps $E=mc^2$ intact. '.repeat(3) + 'Final sentence continues cleanly after the split.';
  const glossaryA = 'Glossary:\n- base model -> 基座模型';
  await broker.translate({
    targetLanguage: 'zh-Hans',
    context: `Title: Paper\n\n${glossaryA}`,
    glossary: glossaryA,
    segmentContext: { p1: 'Section: 1. Intro', p2: 'Section: 1. Intro\nPreceding text: First paragraph ending.' },
    segments: [{ id: 'p1', text: longBlock }, { id: 'p2', text: 'Second paragraph.' }],
  });
  assert.ok(seen.length >= 3, 'long block splits across batches before p2');
  assert.equal(seen[0]!.context, `Title: Paper\n\n${glossaryA}\n\nSection: 1. Intro`);
  // Continuation chunk gets unmasked preceding prose (original math, never ⟪OIT_N⟫ markers).
  assert.match(seen[1]!.context!, /Section: 1\. Intro\nPreceding text:/);
  assert.match(seen[1]!.context!, /\$E=mc\^2\$/);
  assert.doesNotMatch(seen[1]!.context!, /⟪OIT_/);
  assert.equal(seen.at(-1)!.context, `Title: Paper\n\n${glossaryA}\n\nSection: 1. Intro\nPreceding text: First paragraph ending.`);

  // Same glossary hits cache; a different glossary translates fresh instead of reusing stale terms.
  const same = await broker.translate({ targetLanguage: 'zh-Hans', glossary: glossaryA, segments: [{ id: 'p2', text: 'Second paragraph.' }] });
  assert.equal(same.results[0]!.cached, true);
  const other = await broker.translate({ targetLanguage: 'zh-Hans', glossary: 'Glossary:\n- base model -> 基础模型', segments: [{ id: 'p2', text: 'Second paragraph.' }] });
  assert.equal(other.results[0]!.cached, false);
});

test('broker skips non-prose literals locally and extracts Batch-0 joint glossary for remaining batches', async () => {
  const calls: Array<{ kind: string; ids: string[]; context?: string }> = [];
  const provider: Provider = {
    kind: 'mock', model: 'm', configured: true, batch: { maxSegments: 2, maxCharacters: 1000 }, concurrency: 2,
    async translateWithGlossary(segments, _s, target, _sig, context) {
      calls.push({ kind: 'joint', ids: segments.map(s => s.id), context });
      return { results: segments.map(s => ({ id: s.id, text: `${target}:${s.text}` })), glossary: 'Glossary:\nRLVR=RLVR' };
    },
    async translate(segments, _s, target, _sig, context) {
      calls.push({ kind: 'plain', ids: segments.map(s => s.id), context });
      return segments.map(s => ({ id: s.id, text: `${target}:${s.text}` }));
    },
  };
  const broker = new TranslationBroker(provider);
  const result = await broker.translate({
    targetLanguage: 'zh-Hans',
    context: 'Title: RLVR Study',
    extractGlossary: true,
    segments: [
      { id: 'doi', text: 'https://doi.org/10.1038/s41467-024-53387-y' },
      { id: 'copy', text: '© The Author(s) 2024' },
      { id: 'p1', text: 'First prose paragraph.' },
      { id: 'p2', text: 'Second prose paragraph.' },
      { id: 'p3', text: 'Third prose paragraph.' },
    ],
  });
  assert.equal(result.errors.length, 0);
  assert.equal(result.glossary, 'Glossary:\nRLVR=RLVR');
  assert.equal(result.results.find(r => r.id === 'doi')?.cached, true);
  assert.equal(result.results.find(r => r.id === 'copy')?.cached, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.kind, 'joint');
  assert.deepEqual(calls[0]!.ids, ['p1:0', 'p2:0']);
  assert.equal(calls[1]!.kind, 'plain');
  assert.match(calls[1]!.context!, /Glossary:\nRLVR=RLVR/);
  // Re-running with the cached glossary hits 100% cache (0 provider calls).
  const rerun = await broker.translate({
    targetLanguage: 'zh-Hans',
    glossary: result.glossary,
    segments: [{ id: 'p1', text: 'First prose paragraph.' }, { id: 'p3', text: 'Third prose paragraph.' }],
  });
  assert.ok(rerun.results.every(r => r.cached));
  assert.equal(calls.length, 2);
});

test('outer inline wrappers are peeled locally, share cache with bare text, and re-wrap losslessly', async () => {
  assert.deepEqual(peelInlineWrappers('[[OIT_OPEN_0]]Title[[OIT_CLOSE_0]]'), { prefix: '[[OIT_OPEN_0]]', core: 'Title', suffix: '[[OIT_CLOSE_0]]' });
  assert.deepEqual(peelInlineWrappers('  [[OIT_OPEN_0]][[OIT_OPEN_1]]Bold link[[OIT_CLOSE_1]][[OIT_CLOSE_0]] '), {
    prefix: '  [[OIT_OPEN_0]][[OIT_OPEN_1]]', core: 'Bold link', suffix: '[[OIT_CLOSE_1]][[OIT_CLOSE_0]] ',
  });
  // Two adjacent wrappers must never be peeled together.
  const two = '[[OIT_OPEN_0]]A[[OIT_CLOSE_0]] and [[OIT_OPEN_1]]B[[OIT_CLOSE_1]]';
  assert.deepEqual(peelInlineWrappers(two), { prefix: '', core: two, suffix: '' });

  const sent: string[] = [];
  const provider: Provider = {
    kind: 'fixture', model: 'v1', configured: true, batch: { maxSegments: 8, maxCharacters: 4000 },
    async translate(segments) {
      sent.push(...segments.map(s => s.text));
      return segments.map(s => ({ id: s.id, text: `译:${s.text}` }));
    },
  };
  const broker = new TranslationBroker(provider);
  const first = await broker.translate({
    targetLanguage: 'zh-Hans',
    segments: [
      { id: 'link', text: '[[OIT_OPEN_0]]Read more[[OIT_CLOSE_0]]' },
      { id: 'plain', text: 'Read more' },
      { id: 'bold', text: '[[OIT_OPEN_3]]Read more[[OIT_CLOSE_3]]' },
    ],
  });
  assert.deepEqual(sent, ['Read more'], 'all three variants deduplicate into one marker-free call');
  assert.deepEqual(first.results.map(r => r.text), [
    '[[OIT_OPEN_0]]译:Read more[[OIT_CLOSE_0]]',
    '译:Read more',
    '[[OIT_OPEN_3]]译:Read more[[OIT_CLOSE_3]]',
  ]);
  const second = await broker.translate({
    targetLanguage: 'zh-Hans',
    segments: [{ id: 'later', text: '[[OIT_OPEN_7]]Read more[[OIT_CLOSE_7]]' }],
  });
  assert.equal(second.results[0]!.cached, true);
  assert.equal(second.results[0]!.text, '[[OIT_OPEN_7]]译:Read more[[OIT_CLOSE_7]]');
  assert.equal(sent.length, 1);
});

test('broker streams partial onResult updates immediately and respects soft targetCharacters without chopping single paragraphs', async () => {
  const sizes: number[][] = [];
  const snapshots: Array<string[]> = [];
  let releaseSecond!: () => void;
  const gate = new Promise<void>(resolve => { releaseSecond = resolve; });
  const provider: Provider = {
    kind: 'stream', model: 'v1', configured: true,
    batch: { maxSegments: 10, maxCharacters: 400, targetCharacters: 80 },
    concurrency: 4,
    async translate(segments, _source, _target, _signal, _context, onResult) {
      sizes.push(segments.map(s => s.text.length));
      if (segments.length === 2) {
        onResult?.({ id: segments[0]!.id, text: `T:${segments[0]!.text}` });
        await gate;
        onResult?.({ id: segments[1]!.id, text: `T:${segments[1]!.text}` });
      }
      return segments.map(s => ({ id: s.id, text: `T:${s.text}` }));
    },
  };
  const broker = new TranslationBroker(provider);
  const longPara = 'A single intact paragraph longer than targetCharacters. '.repeat(3).trim();
  const pending = broker.translate({
    targetLanguage: 'zh-Hans',
    segments: [
      { id: 's1', text: 'First short line.' },
      { id: 's2', text: 'Second short line.' },
      { id: 'long', text: longPara },
    ],
  }, undefined, snap => { snapshots.push(snap.results.map(r => r.id)); });
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.ok(snapshots.some(ids => ids.includes('s1') && !ids.includes('s2')), 'first streamed segment emits before second finishes');
  releaseSecond();
  const result = await pending;
  assert.equal(result.errors.length, 0);
  assert.equal(result.results.find(r => r.id === 'long')!.text, `T:${longPara}`);
  assert.ok(sizes.some(batch => batch.length === 1 && batch[0] === longPara.length), 'single paragraph > targetCharacters stays unsplit');
});

test('balanceBatches evens out heavy-tail loads without adding extra batches or reordering segments', () => {
  const skewed = [35, 35, 30, 5].map((len, i) => ({ id: `s${i}`, text: 'a'.repeat(len) }));
  const balanced = balanceBatches(skewed, 4, 100);
  assert.equal(balanced.length, 2, 'must keep exact minimum batch count');
  assert.deepEqual(balanced.flat().map(c => c.id), skewed.map(c => c.id), 'must preserve exact order');
  const weights = balanced.map(b => b.reduce((s, c) => s + c.text.length, 0));
  assert.deepEqual(weights, [70, 35], 'reduces max batch weight from 100 to 70 with zero extra calls');

  const realistic = [
    ...Array.from({ length: 12 }, (_, i) => ({ id: `a${i}`, text: 'x'.repeat(500) })),
    ...Array.from({ length: 12 }, (_, i) => ({ id: `b${i}`, text: 'y'.repeat(600) })),
    ...Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, text: 'z'.repeat(1100) })),
  ];
  const out = balanceBatches(realistic, 16, 12_000);
  assert.equal(out.length, 3, 'keeps exact 3 batches');
  assert.ok(out.every(b => b.length <= 16));
  const maxWeight = Math.max(...out.map(b => b.reduce((s, c) => s + c.text.length, 0)));
  assert.ok(maxWeight <= 8500, `expected balanced max weight <= 8500, got ${maxWeight}`);
  assert.deepEqual(out.flat().map(c => c.id), realistic.map(c => c.id));
});

test('cache keys isolate distinct contexts while keeping same-context hits', async () => {
  let calls = 0;
  const provider: Provider = {
    kind: 'ctx', model: 'v1', configured: true,
    async translate(segments, _source, _target, _signal, context) {
      calls++;
      return segments.map(segment => ({
        id: segment.id,
        text: context?.includes('geography') ? '河岸' : '银行',
      }));
    },
  };
  const broker = new TranslationBroker(provider);
  const finance = await broker.translate({ segments: [{ id: '1', text: 'bank' }], targetLanguage: 'zh-Hans', context: 'finance' });
  const geography = await broker.translate({ segments: [{ id: '1', text: 'bank' }], targetLanguage: 'zh-Hans', context: 'geography' });
  const financeAgain = await broker.translate({ segments: [{ id: '1', text: 'bank' }], targetLanguage: 'zh-Hans', context: 'finance' });
  assert.equal(finance.results[0]!.text, '银行');
  assert.equal(geography.results[0]!.text, '河岸');
  assert.equal(geography.results[0]!.cached, false);
  assert.equal(financeAgain.results[0]!.text, '银行');
  assert.equal(financeAgain.results[0]!.cached, true);
  assert.equal(calls, 2);
});

test('cached pre-scan emits a single batched progress snapshot instead of O(n^2) callbacks', async () => {
  const provider: Provider = {
    kind: 'fast', model: 'v1', configured: true, batch: { maxSegments: 100, maxCharacters: 50_000 },
    async translate(segments) { return segments.map(segment => ({ id: segment.id, text: `zh:${segment.text}` })); },
  };
  const broker = new TranslationBroker(provider);
  const segments = Array.from({ length: 400 }, (_, i) => ({ id: `s${i}`, text: `Sentence number ${i}.` }));
  await broker.translate({ segments, targetLanguage: 'zh-Hans' });
  let callbacks = 0;
  let totalRecords = 0;
  const cached = await broker.translate({ segments, targetLanguage: 'zh-Hans' }, undefined, snapshot => {
    callbacks++;
    totalRecords += snapshot.results.length;
  });
  assert.equal(cached.results.length, 400);
  assert.ok(cached.results.every(item => item.cached));
  assert.equal(callbacks, 1);
  assert.equal(totalRecords, 400);
});
