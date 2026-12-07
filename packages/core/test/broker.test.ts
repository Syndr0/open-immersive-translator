import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MemoryCache, protect, restore, splitRich, splitText, TranslationBroker, type Provider, type Segment, type TranslationResponse } from '../src/index.ts';

test('protected code, math, links and extension identities survive valid output', () => {
  const source = 'Read [[OIT_OPEN_0]]this[[OIT_CLOSE_0]] and `x=1`, $a+b$, https://example.test/a.';
  const encoded = protect(source, { emphasis: true });
  assert.equal(restore(encoded.text, encoded), source);
  assert.throws(() => restore(encoded.text.replace('⟪OIT_0⟫', ''), encoded), /protected/);
  assert.throws(() => restore(`${encoded.text} ⟪OIT_0⟫`, encoded), /protected/);
});

const markdown = { emphasis: true };

test('in Markdown, bold and italic stars travel as tokens; stars the reader shows as written stay text', () => {
  const author = '**Ashish Vaswani**∗ Google Brain avaswani@google.com';
  const encoded = protect(author, markdown);
  assert.deepEqual(encoded, { text: '⟪OIT_0⟫Ashish Vaswani⟪OIT_1⟫∗ Google Brain avaswani@google.com', values: ['**', '**'], pairs: [[0, 1]] });
  assert.equal(restore(encoded.text, encoded), author);
  assert.deepEqual(protect('***Both*** and *one*, not $x*y$ or `*z*`', markdown), {
    text: '⟪OIT_0⟫⟪OIT_1⟫Both⟪OIT_2⟫⟪OIT_3⟫ and ⟪OIT_4⟫one⟪OIT_5⟫, not ⟪OIT_6⟫ or ⟪OIT_7⟫', values: ['**', '*', '*', '**', '*', '*', '$x*y$', '`*z*`'], pairs: [[0, 3], [1, 2], [4, 5]],
  });
  for (const plain of ['5*3*2 = 30', 'a * b * c', 'one ** unmatched', '**** rule', 'p < 0.05*', '(EditCode)\\*, \\*\\*x\\*\\*', '原告王*明与被告李*华', '姓名*（必填）、电话*（必填）', '张三*（通讯作者），李四*，王五', '这个*Transformer*模型', '《红楼梦》*和《水浒传》*都是名著']) {
    assert.deepEqual(protect(plain, markdown), { text: plain, values: [], pairs: [] });
  }
  // Outside Markdown, as on web pages, a star is only a character.
  assert.deepEqual(protect('Read **this** and $x$'), { text: 'Read **this** and ⟪OIT_0⟫', values: ['$x$'], pairs: [] });
});

test('a space left inside bold or a pair emptied by translation does not bring the stars back', () => {
  const author = protect('**Ashish Vaswani**∗ Google Brain', markdown);
  const back = (text: string) => restore(text, author);
  assert.equal(back('⟪OIT_0⟫ 阿希什·瓦斯瓦尼 ⟪OIT_1⟫∗ 谷歌大脑'), '**阿希什·瓦斯瓦尼** ∗ 谷歌大脑');
  assert.equal(back('谷歌大脑的⟪OIT_0⟫ Ashish⟪OIT_1⟫'), '谷歌大脑的 **Ashish**');
  assert.equal(back('⟪OIT_1⟫阿希什⟪OIT_0⟫∗ 谷歌大脑'), '**阿希什**∗ 谷歌大脑');
  assert.equal(back('⟪OIT_0⟫⟪OIT_1⟫阿希什∗ 谷歌大脑'), '阿希什∗ 谷歌大脑');
});

test('a provider that drops or repeats bold keeps the translation and loses only the bold', async () => {
  const translate = async (change: (text: string) => string) => {
    const provider: Provider = { kind: 'fixture', model: 'v1', configured: true,
      async translate(segments) { return segments.map(s => ({ id: s.id, text: change(s.text).replace('Keep', 'Gardez') })); } };
    const result = await new TranslationBroker(provider).translate({ markdown: true, segments: [{ id: 'p', text: 'Keep **Transformer** and $E=mc^2$ here.' }], targetLanguage: 'fr' });
    return [result.results.map(item => item.text), result.errors.map(item => item.message)];
  };
  assert.deepEqual(await translate(text => text.replace(/⟪OIT_[01]⟫/g, '')), [['Gardez Transformer and $E=mc^2$ here.'], []]);
  assert.deepEqual(await translate(text => text.replace('⟪OIT_1⟫', '')), [['Gardez Transformer and $E=mc^2$ here.'], []]);
  assert.deepEqual(await translate(text => `${text} ⟪OIT_0⟫Transformer⟪OIT_1⟫`), [['Gardez Transformer and $E=mc^2$ here. Transformer'], []]);
  // A formula must still come back exactly once, and no token may be invented.
  assert.deepEqual(await translate(text => text.replace('⟪OIT_2⟫', '')), [[], ['Provider changed or omitted a protected math/code/link token']]);
  const encoded = protect('Keep **Transformer** and $E=mc^2$ here.', markdown);
  assert.equal(restore('Gardez Transformer and ⟪OIT_2⟫ here.', encoded), 'Gardez Transformer and $E=mc^2$ here.');
  assert.throws(() => restore('Gardez ⟪OIT_0⟫Transformer⟪OIT_1⟫ and ⟪OIT_2⟫ ⟪OIT_9⟫.', encoded), /protected/);
});

test('a changed bold token fails the paragraph instead of reaching the translation or the cache', async () => {
  const cache = new MemoryCache();
  for (const change of [(t: string) => t.replace('⟪OIT_1⟫', '⟪OIT_１⟫'), (t: string) => t.replace('⟪OIT_1⟫', '⟪OIT_1 ⟫'), (t: string) => t.replace(/⟪OIT_(\d)⟫/g, '<OIT_$1>'), (t: string) => t.replace(/⟪OIT_(\d)⟫/g, '⟪oit_$1⟫')]) {
    const provider: Provider = { kind: 'fixture', model: 'v1', configured: true, async translate(segments) { return segments.map(s => ({ id: s.id, text: change(s.text).replace('Keep', '保留') })); } };
    const result = await new TranslationBroker(provider, cache).translate({ markdown: true, segments: [{ id: 'p', text: 'Keep **Transformer** here.' }], targetLanguage: 'zh-Hans' });
    assert.deepEqual(result.results, []);
    assert.deepEqual(result.errors.map(item => item.message), ['Provider changed or omitted a protected math/code/link token']);
  }
  // Text that already held such characters may keep them.
  const quoted = protect('The ⟪ and ⟫ brackets and OIT_LOG are **kept**.', markdown);
  assert.equal(restore('Les crochets ⟪ et ⟫ et OIT_LOG sont ⟪OIT_0⟫gardés⟪OIT_1⟫.', quoted), 'Les crochets ⟪ et ⟫ et OIT_LOG sont **gardés**.');
});

test('spans of one kind that touch after translation become one span, never four stars', () => {
  const title = protect('**Attention Is All** **You Need**', markdown);
  assert.equal(restore('⟪OIT_0⟫注意力就是⟪OIT_1⟫⟪OIT_2⟫你所需要的⟪OIT_3⟫', title), '**注意力就是你所需要的**');
  const terms = protect('We test *in vitro* *and* *in vivo*.', markdown);
  assert.equal(restore('We test ⟪OIT_0⟫in vitro⟪OIT_1⟫⟪OIT_2⟫and⟪OIT_3⟫ ⟪OIT_4⟫in vivo⟪OIT_5⟫.', terms), 'We test *in vitroand* *in vivo*.');
  // Italic between Chinese letters would show as stars, so it goes.
  assert.equal(restore('我们测试了⟪OIT_0⟫体外⟪OIT_1⟫⟪OIT_2⟫和⟪OIT_3⟫⟪OIT_4⟫体内⟪OIT_5⟫。', terms), '我们测试了体外和体内。');
});

test('every pair left is one the reader shows as that pair; any other is dropped whole', () => {
  const back = (source: string, translation: string) => restore(translation, protect(source, markdown));
  // Italic beside Chinese letters cannot show; dropping one mark alone would pair its partner with another span or with a star of the text.
  assert.equal(back('In addition, *attention* differs from *convolution*.', '此外，⟪OIT_0⟫注意力⟪OIT_1⟫不同于⟪OIT_2⟫卷积⟪OIT_3⟫。'), '此外，注意力不同于卷积。');
  assert.equal(back('*Attention* is a mechanism; its variant is *self-attention*.', '⟪OIT_0⟫注意力⟪OIT_1⟫是一种机制；它的变体是⟪OIT_2⟫自注意力⟪OIT_3⟫。'), '注意力是一种机制；它的变体是自注意力。');
  assert.equal(back('Results: *attention* helps, significant at p < 0.05* only.', '结果：⟪OIT_0⟫注意力⟪OIT_1⟫有帮助，仅在 p < 0.05* 时显著。'), '结果：注意力有帮助，仅在 p < 0.05* 时显著。');
  assert.equal(back('*Implementation details.* We train.', '⟪OIT_0⟫实现细节。⟪OIT_1⟫我们训练。'), '实现细节。我们训练。');
  // Bold the reader can show stays when italic in the same run of stars cannot.
  assert.equal(back('the **Transformer** *architecture* is', '⟪OIT_0⟫Transformer⟪OIT_1⟫⟪OIT_2⟫架构⟪OIT_3⟫是'), '**Transformer**架构是');
  assert.equal(back('**Proof of *Theorem 1***', '⟪OIT_0⟫证明⟪OIT_1⟫定理一⟪OIT_2⟫⟪OIT_3⟫'), '**证明定理一**');
  assert.equal(back('***Implementation* details**', '⟪OIT_0⟫⟪OIT_1⟫实现⟪OIT_2⟫细节⟪OIT_3⟫'), '**实现细节**');
  assert.equal(back('This is ***both*** here.', '这是⟪OIT_0⟫⟪OIT_1⟫两者⟪OIT_2⟫⟪OIT_3⟫这里。'), '这是**两者**这里。');
  // Where spaces surround it, italic shows as in the source.
  assert.equal(back('We use *dropout* here.', 'Nous utilisons ⟪OIT_0⟫dropout⟪OIT_1⟫ ici.'), 'Nous utilisons *dropout* ici.');
  assert.deepEqual(splitRich(back('**bold** *italic*', '⟪OIT_0⟫gras⟪OIT_1⟫ ⟪OIT_2⟫italique⟪OIT_3⟫')), [{ kind: 'text', value: 'gras', strong: true }, { kind: 'text', value: ' ' }, { kind: 'text', value: 'italique', em: true }]);
});

test('a source comes back unchanged when its tokens come back as sent', () => {
  for (const text of ['*a *b* c*', '**a **b** c**', '这是***两者***这里。', '**a***b*', '***Both*** here']) { const encoded = protect(text, markdown); assert.equal(restore(encoded.text, encoded), text); }
  // Random mixes of stars, spaces, letters, Chinese and Korean, punctuation, math, code, escapes and links.
  const atoms = ['*', '**', '***', ' ', 'a', '甲', '김', '，', '《', '”', '1', '$x$', '`c*`', '\\*', '[l](https://x.y)', '∗'];
  let seed = 1;
  const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
  for (let k = 0; k < 20_000; k++) {
    let text = '';
    for (let i = 3 + Math.floor(random() * 10); i > 0; i--) text += atoms[Math.floor(random() * atoms.length)];
    const encoded = protect(text, markdown);
    assert.equal(restore(encoded.text, encoded), text);
  }
});

test('protecting and restoring long runs of brackets, marks and escaped dollars takes linear time', () => {
  const started = performance.now();
  for (const text of ['['.repeat(100_000), '**a** $x$ '.repeat(10_000), '*a '.repeat(25_000) + 'b** '.repeat(25_000), '*\\$' + '\\a'.repeat(50_000)]) { const encoded = protect(text, markdown); restore(encoded.text, encoded); }
  assert.ok(performance.now() - started < 2000);
});

test('Markdown text with stars is keyed anew, so a translation cached from bare stars is not reused; a hit needs no scan', async () => {
  const cache = new MemoryCache();
  const key = (version: string, text: string) => createHash('sha256').update(JSON.stringify([version, 'fixture', 'v1', 'auto', 'zh-Hans', text])).digest('hex');
  cache.set(key('v1', '**Ashish Vaswani**∗ Google Brain'), '**Ashish Vaswani****** 谷歌大脑');
  cache.set(key('v1', 'Google Brain'), '谷歌大脑');
  const sent: string[] = [];
  const provider: Provider = { kind: 'fixture', model: 'v1', configured: true,
    async translate(segments) { sent.push(...segments.map(s => s.text)); return segments.map(s => ({ id: s.id, text: s.text.replace('Google Brain', '谷歌大脑') })); } };
  const broker = new TranslationBroker(provider, cache);
  const request = { markdown: true, segments: [{ id: 'author', text: '**Ashish Vaswani**∗ Google Brain' }, { id: 'plain', text: 'Google Brain' }], targetLanguage: 'zh-Hans' };
  const result = await broker.translate(request);
  assert.deepEqual(sent, ['⟪OIT_0⟫Ashish Vaswani⟪OIT_1⟫∗ Google Brain']);
  assert.deepEqual(result.results, [{ id: 'author', text: '**Ashish Vaswani**∗ 谷歌大脑', cached: false }, { id: 'plain', text: '谷歌大脑', cached: true }]);
  // Website text keeps the keys it always had and is sent with its stars.
  assert.deepEqual((await broker.translate({ ...request, markdown: false })).results.map(item => [item.text, item.cached]), [['**Ashish Vaswani****** 谷歌大脑', true], ['谷歌大脑', true]]);
  // Two cached segments too long and costly to scan come back at once.
  const long = '*\\$' + '\\a'.repeat(50_000);
  cache.set(key('v2', long), 'cached'); cache.set(key('v2', `${long} `), 'cached');
  const started = performance.now();
  const cached = await broker.translate({ ...request, segments: [{ id: 'a', text: long }, { id: 'b', text: `${long} ` }] });
  assert.ok(cached.results.every(item => item.cached) && performance.now() - started < 200);
});

test('long strings split losslessly without cutting protected IDs or Unicode pairs', () => {
  const source = `${'hello '.repeat(20)}⟪OIT_123⟫${'😀 text '.repeat(20)}`;
  const parts = splitText(source, 35);
  assert.equal(parts.join(''), source);
  assert.ok(parts.every(part => !/^\uDE00|\uD83D$/.test(part)));
  assert.equal(parts.filter(part => part.includes('⟪OIT_123⟫')).length, 1);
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
  assert.deepEqual(snapshots.map(snapshot => snapshot.results.map(result => result.id)), [['cache'], ['cache', 'blank']]);
  snapshots[0]!.results[0]!.text = 'observer mutation';
  snapshots[0]!.results.push({ id: 'injected', text: 'injected' });
  pending.get('Fast')!.finish();
  await new Promise(resolve => setImmediate(resolve));
  const partial = snapshots.at(-1)!;
  assert.deepEqual(partial.results.map(result => result.id), ['cache', 'fast', 'alias', 'blank']);
  assert.equal(partial.results[0]!.text, 'fr: Cached');
  assert.equal(partial.results[0]!.cached, true);
  assert.equal(partial.results[1]!.cached, false);
  assert.notStrictEqual(partial.results[0], snapshots[1]!.results[0]);
  pending.get('Slow')!.finish();
  const result = await resultPromise;
  assert.deepEqual(result.results.map(result => result.id), segments.map(segment => segment.id));
  assert.deepEqual(result.errors, []);
  assert.notStrictEqual(result.results, snapshots.at(-1)!.results);
  assert.deepEqual(snapshots[1]!.results.map(result => result.id), ['cache', 'blank']);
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
