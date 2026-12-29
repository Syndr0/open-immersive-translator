import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TranslationBroker } from '@oit/core';
import { providerFromEnv } from '../src/provider.ts';

const provider = () => providerFromEnv({ TRANSLATION_PROVIDER: 'microsoft-free' });
const signal = () => new AbortController().signal;
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
/** Microsoft's reply: one item per text, in order. */
const reply = (texts: string[]) => json(texts.map(text => ({ detectedLanguage: { language: 'en', score: 1 }, translations: [{ text, to: 'fr' }] })));
const sent = (init?: RequestInit) => JSON.parse(String(init?.body)) as string[];

test('free Microsoft batches escaped paragraphs at the no-key Edge endpoint and decodes text once', async context => {
  const requests: { url: URL; headers: Headers; method?: string; texts: string[] }[] = [];
  context.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: new URL(String(url)), method: init?.method, headers: new Headers(init?.headers), texts: sent(init) });
    assert.equal(init?.credentials, 'omit');
    return reply(['Bonjour ⟪OIT_0⟫ &amp;amp; texte', '&lt;em&gt;texte littéral&lt;/em&gt;']);
  });
  const free = provider();
  assert.equal(free.kind, 'microsoft-free'); assert.equal(free.model, ''); assert.equal(free.configured, true);
  assert.deepEqual(free.batch, { maxSegments: 50, maxCharacters: 10000 });
  assert.deepEqual(await free.translate([{ id: 'a', text: 'Hello ⟪OIT_0⟫ &amp; text' }, { id: 'b', text: '<em>literal text</em>' }], 'en', 'fr', signal()),
    [{ id: 'a', text: 'Bonjour ⟪OIT_0⟫ &amp; texte' }, { id: 'b', text: '<em>texte littéral</em>' }]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.url.origin + requests[0]!.url.pathname, 'https://edge.microsoft.com/translate/translatetext');
  assert.deepEqual([...requests[0]!.url.searchParams], [['from', 'en'], ['to', 'fr'], ['isEnterpriseClient', 'false']]);
  assert.equal(requests[0]!.method, 'POST');
  assert.deepEqual(requests[0]!.texts, ['Hello ⟪OIT_0⟫ &amp;amp; text', '&lt;em&gt;literal text&lt;/em&gt;']);
  assert.deepEqual([...requests[0]!.headers], [['content-type', 'application/json']]);
});

test('free Microsoft keeps Chinese script codes, maps region codes and leaves the source empty to detect it', async context => {
  const languages: string[][] = [];
  context.mock.method(globalThis, 'fetch', async (url: unknown) => {
    const query = new URL(String(url)).searchParams;
    languages.push([query.get('from')!, query.get('to')!]);
    return reply(['你好']);
  });
  assert.deepEqual(await provider().translate([{ id: 'a', text: 'Hello' }], 'auto', 'zh-Hans', signal()), [{ id: 'a', text: '你好' }]);
  await provider().translate([{ id: 'a', text: '简体中文' }], 'zh-CN', 'zh-Hant', signal());
  await provider().translate([{ id: 'a', text: 'Hello' }], '', 'zh-TW', signal());
  assert.deepEqual(languages, [['', 'zh-Hans'], ['zh-Hans', 'zh-Hant'], ['', 'zh-Hant']]);
});

test('free Microsoft short-circuits same-language input without a network request', async context => {
  const fetch = context.mock.method(globalThis, 'fetch', async () => { throw new Error('Should not fetch'); });
  const segments = [{ id: 'a', text: 'Already translated ⟪OIT_0⟫' }];
  assert.deepEqual(await provider().translate(segments, 'zh-Hans', 'zh-CN', signal()), segments);
  assert.equal(fetch.mock.callCount(), 0);
});

test('free Microsoft broker batches many identified segments and restores code/math/inline tokens', async context => {
  const batches: string[][] = [];
  context.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    const texts = sent(init); batches.push(texts);
    return reply(texts.map(text => `Traduit: ${text}`));
  });
  const source = 'Keep $E=mc^2$, `code()` and https://example.com. [[OIT_OPEN_0]]Read[[OIT_CLOSE_0]] [[OIT_KEEP_1]]';
  const segments = Array.from({ length: 80 }, (_, i) => ({ id: `p${i}`, text: `${i}: ${source}` }));
  const result = await new TranslationBroker(provider()).translate({ segments, targetLanguage: 'fr' });
  assert.deepEqual(batches.map(batch => batch.length), [40, 40]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.results.length, 80);
  assert.equal(result.results[0]!.text, `Traduit: 0: ${source}`);
  assert.equal(result.results[79]!.id, 'p79');
});

for (const [name, envelope] of [
  ['missing list', {}], ['wrong count', []], ['null entry', [null]],
  ['missing translations', [{}]], ['nonstring text', [{ translations: [{ text: 42 }] }]], ['blank text', [{ translations: [{ text: '   ' }] }]],
] as const) {
  test(`free Microsoft rejects ${name} without retry or leaked raw response`, async context => {
    const fetch = context.mock.method(globalThis, 'fetch', async () => json(envelope));
    await assert.rejects(() => provider().translate([{ id: 'a', text: 'Hello' }], 'auto', 'fr', signal()), /Microsoft Translator returned/);
    assert.equal(fetch.mock.callCount(), 1);
  });
}

for (const [name, translated] of [
  ['lost marker', 'Aucun marqueur'], ['duplicated marker', '⟪OIT_0⟫ ⟪OIT_0⟫'],
  ['invented marker', '⟪OIT_0⟫ ⟪OIT_1⟫'], ['malformed marker', '⟪OIT_0⟫ ⟪OIT_broken⟫'],
] as const) {
  test(`free Microsoft recovers a ${name} without losing valid peers`, async context => {
    const batches: string[][] = [];
    context.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
      batches.push(sent(init));
      return reply(batches.length === 1 ? ['Un titre correct', translated] : ['Conserver']);
    });
    const result = await provider().translate([{ id: 'title', text: 'A valid title' }, { id: 'a', text: 'Keep ⟪OIT_0⟫' }], 'auto', 'fr', signal());
    assert.deepEqual(result, [{ id: 'title', text: 'Un titre correct' }, { id: 'a', text: 'Conserver ⟪OIT_0⟫' }]);
    assert.deepEqual(batches, [['A valid title', 'Keep ⟪OIT_0⟫'], ['Keep']]);
  });
}

test('a placeholder whose closing bracket the service dropped before Chinese text gets it back', async context => {
  const fetch = context.mock.method(globalThis, 'fetch', async () => reply(['用⟪OIT_0 进行评估，并保留⟪OIT_1⟫。']));
  assert.deepEqual(await provider().translate([{ id: 'a', text: 'Evaluate with ⟪OIT_0⟫ and keep ⟪OIT_1⟫.' }], 'en', 'zh-Hans', signal()),
    [{ id: 'a', text: '用⟪OIT_0⟫ 进行评估，并保留⟪OIT_1⟫。' }]);
  assert.equal(fetch.mock.callCount(), 1, 'no fragment recovery needed');
});

test('a dropped bracket on a placeholder the paragraph does not have is not invented', async context => {
  let calls = 0;
  context.mock.method(globalThis, 'fetch', async () => reply(++calls === 1 ? ['用⟪OIT_7 进行评估'] : ['评估']));
  const result = await provider().translate([{ id: 'a', text: 'Evaluate ⟪OIT_0⟫' }], 'en', 'zh-Hans', signal());
  assert.deepEqual(result, [{ id: 'a', text: '评估 ⟪OIT_0⟫' }]);
  assert.equal(calls, 2, 'the paragraph went through fragment recovery');
});

test('free Microsoft never retries rate limiting or forbidden responses and never falls back', async context => {
  let status = 429;
  const fetch = context.mock.method(globalThis, 'fetch', async () => json({ error: 'Private provider diagnostic' }, status));
  await assert.rejects(() => provider().translate([{ id: 'a', text: 'Hello' }], 'en', 'fr', signal()), /rate limited/);
  assert.equal(fetch.mock.callCount(), 1); status = 403;
  await assert.rejects(() => provider().translate([{ id: 'a', text: 'Hello' }], 'en', 'fr', signal()), /HTTP 403/);
  assert.equal(fetch.mock.callCount(), 2);
});

test('free Microsoft retries one transient server failure then accepts the batch', async context => {
  let calls = 0;
  context.mock.method(globalThis, 'fetch', async () => ++calls === 1 ? json({}, 503) : reply(['Bonjour']));
  assert.deepEqual(await provider().translate([{ id: 'a', text: 'Hello' }], 'en', 'fr', signal()), [{ id: 'a', text: 'Bonjour' }]);
  assert.equal(calls, 2);
});

test('free Microsoft sanitizes transport errors and malformed JSON', async context => {
  let mode = 'network';
  context.mock.method(globalThis, 'fetch', async () => { if (mode === 'network') throw new Error('private request text'); return new Response('private invalid body'); });
  const assertSafe = (error: unknown) => { assert.ok(error instanceof Error); assert.equal(error.message.includes('private'), false); assert.match(error.message, /Microsoft Translator/); return true; };
  await assert.rejects(() => provider().translate([{ id: 'a', text: 'Hello' }], 'en', 'fr', signal()), assertSafe);
  mode = 'json';
  await assert.rejects(() => provider().translate([{ id: 'a', text: 'Hello' }], 'en', 'fr', signal()), assertSafe);
});

test('free Microsoft aborts without retry and discards a late ignored-abort response', async context => {
  let release!: (response: Response) => void;
  const fetch = context.mock.method(globalThis, 'fetch', async () => new Promise<Response>(resolve => { release = resolve; }));
  const controller = new AbortController();
  const pending = provider().translate([{ id: 'a', text: 'Hello' }], 'auto', 'fr', controller.signal);
  controller.abort(new Error('Restored')); release(reply(['Bonjour']));
  await assert.rejects(() => pending, /Restored/); assert.equal(fetch.mock.callCount(), 1);
});

test('free Microsoft rejects oversized or invalid direct batches before fetching', async context => {
  const fetch = context.mock.method(globalThis, 'fetch', async () => reply(['Unused']));
  for (const segments of [
    Array.from({ length: 51 }, (_, i) => ({ id: String(i), text: 'Hello' })),
    [{ id: 'a', text: 'a'.repeat(10001) }],
    [{ id: 'a', text: 'Hello' }, { id: 'a', text: 'Duplicate' }],
    [{ id: 'a', text: '' }],
  ]) await assert.rejects(() => provider().translate(segments, 'auto', 'fr', signal()));
  await assert.rejects(() => provider().translate([{ id: 'a', text: 'Hello' }], 'en', 'auto', signal()), /explicit target/);
  assert.equal(fetch.mock.callCount(), 0);
});

test('recovery retains exact inline identities, punctuation and whitespace while translating only prose', async context => {
  const batches: string[][] = [];
  context.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    batches.push(sent(init));
    return reply(batches.length === 1 ? ['Bad output without markers'] : ['Lire', 'cette recherche', ',\n garder']);
  });
  const source = 'Read ⟪OIT_0⟫this research⟪OIT_1⟫,\n keep ⟪OIT_2⟫.';
  const result = await provider().translate([{ id: 'paragraph', text: source }], 'en', 'fr', signal());
  assert.deepEqual(result, [{ id: 'paragraph', text: 'Lire ⟪OIT_0⟫cette recherche⟪OIT_1⟫,\n garder ⟪OIT_2⟫.' }]);
  assert.deepEqual(batches, [[source], ['Read', 'this research', ',\n keep']]);
});

test('literal source markup goes out as entities and comes back as the same text', async context => {
  context.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    const [text] = sent(init);
    assert.equal(text, '&lt;code translate="no"&gt;example&lt;/code&gt; &amp;lt;reader&amp;gt; &lt;script&gt;literal&lt;/script&gt;');
    return reply([text!]);
  });
  const source = '<code translate="no">example</code> &lt;reader&gt; <script>literal</script>';
  assert.deepEqual(await provider().translate([{ id: 'literal', text: source }], 'en', 'fr', signal()), [{ id: 'literal', text: source }]);
});

test('unexpected markup from the service fails only its paragraph and never escapes as a successful translation', async context => {
  let calls = 0;
  context.mock.method(globalThis, 'fetch', async () => reply(++calls === 1 ? ['Titre valide', '<b onclick="bad()">⟪OIT_0⟫</b>'] : ['<img src=x onerror=bad()>']));
  const result = await provider().translate([{ id: 'good', text: 'A title' }, { id: 'bad', text: 'Keep ⟪OIT_0⟫' }], 'en', 'fr', signal());
  assert.deepEqual(result[0], { id: 'good', text: 'Titre valide' });
  assert.ok('error' in result[1]!);
  assert.equal(calls, 2);
});

test('entity-only blank translations cannot succeed or displace valid peer results', async context => {
  let calls = 0;
  context.mock.method(globalThis, 'fetch', async () => reply(++calls === 1 ? ['Titre valide', '&#32;&nbsp;'] : ['&#x20;']));
  const result = await provider().translate([{ id: 'good', text: 'A title' }, { id: 'bad', text: 'A paragraph' }], 'en', 'fr', signal());
  assert.deepEqual(result[0], { id: 'good', text: 'Titre valide' });
  assert.ok('error' in result[1]!);
  assert.equal(calls, 2);
});

test('recovery rate limits affect only the failed paragraph and successful peers remain cached', async context => {
  let calls = 0;
  context.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    calls++;
    const texts = sent(init);
    if (calls === 1) return reply(texts.map((_text, index) => index === 0 ? 'Titre correct' : 'Missing marker'));
    if (calls === 2) return json({ error: 'Private diagnostic' }, 429);
    return reply(texts.map(text => `Traduit: ${text}`));
  });
  const broker = new TranslationBroker(provider());
  const request = { targetLanguage: 'fr', segments: [{ id: 'title', text: 'A valid title' }, { id: 'paragraph', text: 'Keep `code()` unchanged.' }, { id: 'alias', text: 'Keep `code()` unchanged.' }] };
  const first = await broker.translate(request);
  assert.deepEqual(first.results.map(result => result.id), ['title']);
  assert.deepEqual(first.errors.map(error => error.id), ['paragraph', 'alias']);
  assert.ok(first.errors.every(error => /rate limited/.test(error.message) && !error.message.includes('Private')));
  assert.equal(calls, 2, 'rate limiting must not trigger immediate repeated recovery');
  const retry = await broker.translate(request);
  assert.deepEqual(retry.errors, []);
  assert.deepEqual(retry.results.map(result => result.cached), [true, false, false]);
  assert.ok(retry.results[1]!.text.includes('`code()`'));
  assert.equal(calls, 3);
});

test('malformed or invented recovery results fail only their owner without leaking raw data', async context => {
  for (const recovery of [json([]), reply(['Invented ⟪OIT_999⟫'])]) {
    let calls = 0;
    context.mock.method(globalThis, 'fetch', async () => ++calls === 1 ? reply(['Titre', 'Lost marker']) : recovery);
    const result = await provider().translate([{ id: 'title', text: 'A valid title' }, { id: 'bad', text: 'Keep ⟪OIT_0⟫.' }], 'auto', 'fr', signal());
    assert.deepEqual(result[0], { id: 'title', text: 'Titre' });
    assert.equal(result[1]!.id, 'bad');
    assert.ok('error' in result[1]!);
    assert.equal(calls, 2);
    context.mock.restoreAll();
  }
});

test('recovery batches more than 50 prose fragments without transmitting protected markers', async context => {
  const source = Array.from({ length: 60 }, (_, i) => `word${i}⟪OIT_${i}⟫ `).join('');
  const batches: string[][] = [];
  context.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    const texts = sent(init); batches.push(texts);
    return reply(batches.length === 1 ? ['Lost markers'] : texts.map(text => `fr:${text}`));
  });
  const result = await provider().translate([{ id: 'many-links', text: source }], 'en', 'fr', signal());
  assert.deepEqual(batches.map(batch => batch.length), [1, 50, 10]);
  assert.ok(batches.slice(1).flat().every(text => !text.includes('⟪OIT_')));
  assert.deepEqual(result, [{ id: 'many-links', text: Array.from({ length: 60 }, (_, i) => `fr:word${i}⟪OIT_${i}⟫ `).join('') }]);
});

test('marker-only and punctuation units stay local without a provider request', async context => {
  const fetch = context.mock.method(globalThis, 'fetch', async () => { throw new Error('Do not send protected-only input'); });
  const segments = [{ id: 'math', text: '⟪OIT_0⟫, ⟪OIT_1⟫.' }, { id: 'numeric', text: '1234 / 5678' }];
  assert.deepEqual(await provider().translate(segments, 'auto', 'fr', signal()), segments);
  assert.equal(fetch.mock.callCount(), 0);
});

test('Restore aborts token recovery and discards even completed primary peers', async context => {
  const controller = new AbortController();
  let release!: (response: Response) => void;
  let calls = 0;
  context.mock.method(globalThis, 'fetch', async () => ++calls === 1
    ? reply(['Titre', 'Lost token'])
    : new Promise<Response>(resolve => { release = resolve; }));
  const pending = provider().translate([{ id: 'title', text: 'A title' }, { id: 'bad', text: 'Keep ⟪OIT_0⟫' }], 'auto', 'fr', controller.signal);
  while (!release) await new Promise(resolve => setImmediate(resolve));
  controller.abort(new Error('Restored during token recovery'));
  release(reply(['Conserver']));
  await assert.rejects(pending, /Restored during token recovery/);
  assert.equal(calls, 2);
});

test('a shared recovery rate limit stops requests for later paragraph groups', async context => {
  let calls = 0;
  context.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    calls++;
    return calls === 1 ? reply(sent(init).map(() => 'Missing markers')) : json({}, 429);
  });
  const source = (count: number) => Array.from({ length: count }, (_, i) => `word${i}⟪OIT_${i}⟫ `).join('');
  const result = await provider().translate([{ id: 'first', text: source(51) }, { id: 'later', text: source(16) }], 'en', 'fr', signal());
  assert.equal(calls, 2);
  assert.ok(result.every(item => 'error' in item && /rate limited/.test(item.error)));
});

test('a configured or saved free Google service now means free Microsoft', () => {
  const replaced = providerFromEnv({ TRANSLATION_PROVIDER: 'google-free' });
  assert.equal(replaced.kind, 'microsoft-free');
});
