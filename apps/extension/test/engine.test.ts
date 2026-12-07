import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { PageTranslator, type TranslationReply } from '../src/engine';

async function waitFor(check: () => boolean, timeout = 2000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for DOM state');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const fixtureResults = (segments: Array<{ id: string; text: string }>) => segments.map(segment => ({ ...segment, text: `Fixture: ${segment.text}` }));

test('unchanged target text is not inserted twice and is counted separately', async () => {
  const window = new JSDOM('<main><p id="same">Keep <a href="/source">this source</a> and <code>x = 1</code> unchanged.</p><p id="other">Foreign source.</p></main>').window;
  const original = window.document.querySelector('#same')!;
  const html = original.outerHTML;
  const engine = new PageTranslator(window.document);
  engine.start({ targetLanguage: 'en', theme: 'subtle', translate: async segments => ({ results: segments.map(segment => ({ ...segment, text: segment.text.startsWith('Keep') ? segment.text : 'Translated foreign text.' })), errors: [] }) });
  await waitFor(() => engine.status().state === 'ready');
  assert.deepEqual(engine.status(), { state: 'ready', total: 2, translated: 1, skipped: 1, failed: 0, pending: 0 });
  assert.equal(original.outerHTML, html);
  assert.equal(original.nextElementSibling?.id, 'other');
  assert.equal(window.document.querySelectorAll('[data-oit-owned="translation"]').length, 1);
  engine.restore(); assert.equal(engine.status().skipped, undefined); window.close();
});

test('offscreen queued paragraphs wait without active translation and resume on intersection', async () => {
  const window = new JSDOM('<main><p id="near">Near public paragraph.</p><p id="far">Far public paragraph.</p></main>').window;
  const near = window.document.querySelector('#near')!, far = window.document.querySelector('#far')!;
  const original = window.document.querySelector('main')!.innerHTML;
  far.getBoundingClientRect = () => new window.DOMRect(0, 5000, 300, 20);
  let intersect!: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void;
  Object.assign(window, { IntersectionObserver: class {
    constructor(callback: typeof intersect) { intersect = callback; }
    observe() {} unobserve() {} disconnect() {}
  } });
  const engine = new PageTranslator(window.document);
  const calls: Array<Array<{ id: string; text: string }>> = [];
  let finish!: (reply: TranslationReply) => void;
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: segments => {
    calls.push(segments); return new Promise(resolve => { finish = resolve; });
  } });
  await waitFor(() => calls.length === 1);
  assert.equal(calls[0]!.length, 1);
  assert.equal(engine.status().state, 'translating');
  finish({ results: fixtureResults(calls[0]!), errors: [] });
  await waitFor(() => engine.status().state === 'waiting');
  assert.deepEqual(engine.status(), { state: 'waiting', total: 2, translated: 1, failed: 0, pending: 1 });
  assert.equal(window.document.querySelector('[data-oit-pending="true"]'), null);
  await sleep(80); assert.equal(calls.length, 1);
  intersect([{ target: near, isIntersecting: false }, { target: far, isIntersecting: true }]);
  assert.equal(engine.status().state, 'translating');
  await waitFor(() => calls.length === 2);
  assert.equal(calls[1]!.length, 1);
  finish({ results: fixtureResults(calls[1]!), errors: [] });
  await waitFor(() => engine.status().state === 'ready');
  assert.deepEqual(engine.status(), { state: 'ready', total: 2, translated: 2, failed: 0, pending: 0 });
  engine.restore();
  assert.equal(window.document.querySelector('main')!.innerHTML, original);
  window.close();
});

test('Restore while waiting prevents a stale visibility callback from resuming translation', async () => {
  const window = new JSDOM('<p>Deferred public paragraph.</p>').window;
  const paragraph = window.document.querySelector('p')!;
  paragraph.getBoundingClientRect = () => new window.DOMRect(0, 5000, 300, 20);
  let intersect!: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void;
  Object.assign(window, { IntersectionObserver: class {
    constructor(callback: typeof intersect) { intersect = callback; }
    observe() {} unobserve() {} disconnect() {}
  } });
  let calls = 0;
  const engine = new PageTranslator(window.document);
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: async segments => { calls++; return { results: fixtureResults(segments), errors: [] }; } });
  await waitFor(() => engine.status().state === 'waiting');
  assert.equal(engine.status().pending, 1);
  engine.restore(); intersect([{ target: paragraph, isIntersecting: true }]);
  await sleep(80);
  assert.equal(calls, 0);
  assert.deepEqual(engine.status(), { state: 'idle', total: 0, translated: 0, failed: 0, pending: 0 });
  assert.equal(window.document.querySelector('[data-oit-owned]'), null);
  window.close();
});

test('bilingual mode preserves original node identity/listeners and restores completely', async () => {
  const window = new JSDOM('<p>Read <a href="/article">the article</a> now.</p>', { url: 'https://example.com' }).window;
  const document = window.document;
  const paragraph = document.querySelector('p')!;
  const link = document.querySelector('a')!;
  let clicks = 0; link.addEventListener('click', event => { event.preventDefault(); clicks++; });
  const engine = new PageTranslator(document);
  engine.start({ targetLanguage: 'zh-Hans', theme: 'subtle', translate: async segments => ({ results: segments.map(segment => ({ ...segment, text: segment.text.replace('Read', '阅读') })), errors: [] }) });
  await waitFor(() => engine.status().translated === 1);
  assert.equal(document.querySelector('p'), paragraph);
  assert.equal(paragraph.querySelector('a'), link);
  assert.equal(paragraph.textContent, 'Read the article now.');
  link.click(); assert.equal(clicks, 1);
  assert.equal(document.querySelectorAll('[data-oit-owned]').length, 1);
  engine.restore();
  assert.equal(document.querySelectorAll('[data-oit-owned]').length, 0);
  assert.equal(paragraph.textContent, 'Read the article now.');
  assert.equal(engine.status().state, 'idle');
  window.close();
});

test('restore invalidates a response that arrives after cancellation', async () => {
  const window = new JSDOM('<p>Original sentence.</p>').window;
  const engine = new PageTranslator(window.document);
  let finish: ((reply: TranslationReply) => void) | undefined;
  let request: Array<{ id: string; text: string }> = [];
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: async segments => { request = segments; return new Promise(resolve => { finish = resolve; }); } });
  await waitFor(() => !!finish);
  engine.restore();
  finish!({ results: request.map(segment => ({ id: segment.id, text: 'Late translation' })), errors: [] });
  await sleep(60);
  assert.equal(window.document.querySelector('[data-oit-owned]'), null);
  assert.equal(window.document.body.textContent, 'Original sentence.');
  window.close();
});

test('host edit while pending discards old result and translates the new source', async () => {
  const window = new JSDOM('<p>First source.</p>').window;
  const engine = new PageTranslator(window.document);
  let finish: ((reply: TranslationReply) => void) | undefined;
  let first: Array<{ id: string; text: string }> = [];
  let calls = 0;
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: async segments => {
    calls++;
    if (calls === 1) { first = segments; return new Promise(resolve => { finish = resolve; }); }
    return { results: segments.map(segment => ({ id: segment.id, text: 'New result' })), errors: [] };
  } });
  await waitFor(() => !!finish);
  window.document.querySelector('p')!.textContent = 'Other source.'; // same length is still a change
  finish!({ results: first.map(segment => ({ id: segment.id, text: 'Stale result' })), errors: [] });
  await waitFor(() => window.document.querySelector('[data-oit-owned]')?.textContent === 'New result');
  assert.equal(window.document.body.textContent?.includes('Stale result'), false);
  assert.equal(calls, 2);
  engine.restore(); window.close();
});

test('new dynamic paragraphs translate once and own DOM changes do not loop', async () => {
  const window = new JSDOM('<main><p>First paragraph.</p></main>').window;
  const engine = new PageTranslator(window.document);
  let calls = 0;
  engine.start({ targetLanguage: 'es', theme: 'accent', translate: async segments => {
    calls++; return { results: segments.map(segment => ({ ...segment, text: `Translated ${segment.text}` })), errors: [] };
  } });
  await waitFor(() => engine.status().translated === 1);
  const next = window.document.createElement('p'); next.textContent = 'Second paragraph.';
  window.document.querySelector('main')!.append(next);
  await waitFor(() => engine.status().translated === 2);
  await sleep(600);
  assert.equal(calls, 2);
  assert.equal(window.document.querySelectorAll('[data-oit-owned]').length, 2);
  engine.restore(); window.close();
});

test('invalid protected output reports failure without adding an error overlay or damaging source', async () => {
  const window = new JSDOM('<p>Keep <code>x=1</code> unchanged.</p>').window;
  const engine = new PageTranslator(window.document);
  engine.start({ targetLanguage: 'de', theme: 'subtle', translate: async segments => ({ results: segments.map(segment => ({ id: segment.id, text: 'Dropped the code marker' })), errors: [] }) });
  await waitFor(() => engine.status().failed === 1);
  assert.equal(window.document.querySelector('p')?.textContent, 'Keep x=1 unchanged.');
  assert.equal(window.document.querySelector('[data-oit-owned]'), null);
  assert.match(engine.status().error!, /protected/);
  engine.restore(); window.close();
});

test('protected inline source changes refresh local clones even when provider text stays identical', async () => {
  const window = new JSDOM('<p>Keep <code>x=1</code> unchanged.</p>').window;
  const engine = new PageTranslator(window.document);
  const requests: string[] = [];
  engine.start({ targetLanguage: 'de', theme: 'subtle', translate: async segments => {
    requests.push(...segments.map(segment => segment.text));
    return { results: fixtureResults(segments), errors: [] };
  } });
  await waitFor(() => engine.status().translated === 1);
  window.document.querySelector('p code')!.textContent = 'x=2';
  await waitFor(() => window.document.querySelector('[data-oit-owned] code')?.textContent === 'x=2');
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
  engine.restore(); window.close();
});

test('bare body prose receives a wrapper inside the body', async () => {
  const window = new JSDOM('Bare prose without a paragraph element.').window;
  const engine = new PageTranslator(window.document);
  engine.start({ targetLanguage: 'de', theme: 'subtle', translate: async segments => ({ results: segments.map(segment => ({ id: segment.id, text: 'Translated prose' })), errors: [] }) });
  await waitFor(() => engine.status().translated === 1);
  assert.equal(window.document.querySelector('[data-oit-owned]')?.parentElement, window.document.body);
  engine.restore(); window.close();
});

test('a source paragraph hidden by the host removes its visible translation', async () => {
  const window = new JSDOM('<p>Visible source.</p>').window;
  const engine = new PageTranslator(window.document);
  engine.start({ targetLanguage: 'de', theme: 'subtle', translate: async segments => ({ results: segments.map(segment => ({ id: segment.id, text: 'Visible translation' })), errors: [] }) });
  await waitFor(() => engine.status().translated === 1);
  window.document.querySelector('p')!.hidden = true;
  await waitFor(() => !window.document.querySelector('[data-oit-owned]'));
  assert.equal(engine.status().total, 0);
  engine.restore(); window.close();
});

test('completed paragraphs render during a running batch and stale progress cannot survive Restore', async () => {
  const window = new JSDOM('<main><p>First public paragraph.</p><p>Second public paragraph.</p></main>').window;
  const engine = new PageTranslator(window.document);
  let notify!: (reply: TranslationReply) => void;
  let finish!: (reply: TranslationReply) => void;
  let input: Array<{ id: string; text: string }> = [];
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: (segments, _signal, onProgress) => {
    input = segments; notify = onProgress!;
    return new Promise(resolve => { finish = resolve; });
  } });
  await waitFor(() => !!finish);
  assert.equal(window.document.querySelectorAll('[data-oit-pending="true"]').length, 2);
  const first = { results: [{ id: input[0]!.id, text: 'First translation' }], errors: [] };
  notify(first);
  assert.equal(engine.status().translated, 1);
  assert.equal(window.document.querySelector('[data-oit-owned]')?.textContent, 'First translation');
  assert.equal(window.document.querySelectorAll('[data-oit-pending="true"]').length, 1);
  notify(first);
  assert.equal(window.document.querySelectorAll('[data-oit-owned]').length, 2);
  engine.restore();
  const completed = { results: input.map(segment => ({ id: segment.id, text: 'Late translation' })), errors: [] };
  notify(completed); finish(completed);
  await sleep(60);
  assert.equal(window.document.querySelector('[data-oit-owned]'), null);
  assert.equal(window.document.querySelector('p')?.textContent, 'First public paragraph.');
  window.close();
});

test('a later batch failure retains already rendered valid paragraphs', async () => {
  const window = new JSDOM('<p>First source.</p><p>Second source.</p>').window;
  const engine = new PageTranslator(window.document);
  let notify!: (reply: TranslationReply) => void, reject!: (error: Error) => void;
  let input: Array<{ id: string; text: string }> = [];
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: (segments, _signal, onProgress) => {
    input = segments; notify = onProgress!;
    return new Promise((_resolve, fail) => { reject = fail; });
  } });
  await waitFor(() => !!reject);
  notify({ results: [{ id: input[0]!.id, text: 'Valid completed translation' }], errors: [] });
  reject(new Error('The remaining translation failed'));
  await waitFor(() => engine.status().failed === 1);
  assert.equal(engine.status().translated, 1);
  assert.equal(window.document.querySelector('[data-oit-owned]')?.textContent, 'Valid completed translation');
  assert.equal(window.document.querySelectorAll('[data-oit-owned="translation"]').length, 1);
  assert.equal(window.document.querySelector('.oit-error'), null);
  assert.match(engine.status().error!, /remaining translation failed/);
  engine.restore(); window.close();
});

test('visible reading content is requested before a long navigation menu', async () => {
  const window = new JSDOM(`<header><nav>${Array.from({ length: 12 }, (_, i) => `<a href="/${i}">Menu label ${i}</a>`).join(' ')}</nav></header><main><h1>Paper title</h1><p>A public research paragraph.</p></main>`).window;
  const engine = new PageTranslator(window.document);
  const calls: string[][] = [];
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: async segments => {
    calls.push(segments.map(segment => segment.text));
    return { results: fixtureResults(segments), errors: [] };
  } });
  await waitFor(() => engine.status().state === 'ready');
  assert.equal(calls[0]![0], 'Paper title');
  assert.equal(calls[0]![1], 'A public research paragraph.');
  engine.restore(); window.close();
});

test('large page discovery yields and Restore cancels scheduled scan work', async () => {
  const window = new JSDOM(`<main>${Array.from({ length: 200 }, (_, i) => `<p>Public paragraph ${i}.</p>`).join('')}</main>`).window;
  const engine = new PageTranslator(window.document);
  let calls = 0;
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: async segments => {
    calls++; return { results: fixtureResults(segments), errors: [] };
  } });
  assert.ok(engine.status().total < 200, 'discovery must yield before serializing the entire page');
  engine.restore();
  await sleep(80);
  assert.equal(engine.status().total, 0);
  assert.equal(calls, 0);
  assert.equal(window.document.querySelector('[data-oit-owned]'), null);
  assert.equal(window.document.querySelectorAll('p').length, 200);
  window.close();
});

test('host-cloned pending translations are discarded and Restore removes every owned clone', async () => {
  const window = new JSDOM('<main><p>Public source paragraph.</p></main>').window;
  const engine = new PageTranslator(window.document);
  const finish: Array<() => void> = [];
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: segments => new Promise(resolve => {
    finish.push(() => resolve({ results: segments.map(segment => ({ id: segment.id, text: 'Valid translation' })), errors: [] }));
  }) });
  await waitFor(() => finish.length === 1);
  window.document.body.replaceWith(window.document.body.cloneNode(true));
  await sleep(320);
  engine.restore();
  for (const resolve of finish) resolve();
  await sleep(80);
  assert.equal(window.document.querySelector('[data-oit-owned]'), null);
  assert.equal(window.document.querySelector('p')?.textContent, 'Public source paragraph.');
  window.close();
});

test('a cloned completed body is translated once without keeping duplicate injected results', async () => {
  const window = new JSDOM('<main><p>Public source paragraph.</p></main>').window;
  const engine = new PageTranslator(window.document);
  let calls = 0;
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: async segments => {
    calls++; return { results: segments.map(segment => ({ id: segment.id, text: 'Valid translation' })), errors: [] };
  } });
  await waitFor(() => engine.status().translated === 1);
  window.document.body.replaceWith(window.document.body.cloneNode(true));
  await waitFor(() => calls === 2 && engine.status().translated === 1);
  assert.equal(window.document.querySelectorAll('[data-oit-owned="translation"]').length, 1);
  engine.restore();
  assert.equal(window.document.querySelector('[data-oit-owned]'), null);
  window.close();
});

test('a reading batch can translate more than eight paragraphs together', async () => {
  const window = new JSDOM(`<main>${Array.from({ length: 20 }, (_, i) => `<p>Public reading paragraph number ${i}.</p>`).join('')}</main>`).window;
  const engine = new PageTranslator(window.document);
  const batches: number[] = [];
  // Scanning is time-sliced, so a slow machine may send a small first batch.
  // Holding it until every paragraph is discovered makes the next batch
  // carry the remainder, whatever the scan speed.
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: async segments => {
    batches.push(segments.length);
    if (batches.length === 1) await gate;
    return { results: fixtureResults(segments), errors: [] };
  } });
  await waitFor(() => batches.length === 1 && engine.status().total === 20);
  release();
  await waitFor(() => engine.status().translated === 20);
  assert.ok(batches.some(count => count > 8), 'reading batches should no longer stop after eight paragraphs');
  assert.ok(batches.every(count => count <= 32), 'page batches remain bounded');
  engine.restore(); window.close();
});

test('document-root text added by another extension never becomes a translation host', async () => {
  const window = new JSDOM('<!doctype html><html><head><title>Private metadata label</title></head><body><main><p>Public reading paragraph.</p></main></body></html>').window;
  const document = window.document;
  const engine = new PageTranslator(document);
  const requested: string[] = [];
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: async segments => {
    requested.push(...segments.map(segment => segment.text));
    return { results: segments.map(segment => ({ ...segment, text: 'Translated public paragraph.' })), errors: [] };
  } });
  await waitFor(() => engine.status().translated === 1);
  document.documentElement.append(document.createTextNode('External extension portal label'));
  const metadata = document.createElement('meta'); metadata.name = 'test-root-mutation'; document.head.append(metadata);
  await sleep(350);
  assert.deepEqual(requested, ['Public reading paragraph.']);
  assert.equal(document.children.length, 1);
  assert.equal(document.documentElement.tagName, 'HTML');
  assert.equal(document.querySelectorAll('[data-oit-owned="translation"]').length, 1);
  engine.restore();
  assert.equal(document.querySelectorAll('[data-oit-owned="translation"]').length, 0);
  assert.equal(document.querySelector('p')?.textContent, 'Public reading paragraph.');
  assert.ok(document.documentElement.textContent?.includes('External extension portal label'));
  window.close();
});

test('a pending paragraph moved outside body receives no late translation overlay', async () => {
  const window = new JSDOM('<main><p>Source moved by another extension.</p></main>').window;
  const document = window.document;
  const paragraph = document.querySelector('p')!;
  const engine = new PageTranslator(document);
  let finish!: () => void;
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: segments => new Promise(resolve => {
    finish = () => resolve({ results: segments.map(segment => ({ ...segment, text: 'Late translation' })), errors: [] });
  }) });
  await waitFor(() => !!finish);
  document.documentElement.append(paragraph);
  finish();
  await waitFor(() => engine.status().total === 0);
  assert.equal(document.querySelector('[data-oit-owned="translation"]'), null);
  assert.equal(paragraph.textContent, 'Source moved by another extension.');
  engine.restore(); window.close();
});

test('a dead backend pauses the page without repeated errors or queued network work and a fresh retry recovers', async () => {
  const window = new JSDOM(`<main>${Array.from({ length: 150 }, (_, index) => `<p>Reading paragraph ${index} with <code>code()</code>.</p>`).join('')}</main>`).window;
  const document = window.document;
  const original = document.querySelector('main')!.innerHTML;
  const engine = new PageTranslator(document);
  let calls = 0;
  engine.start({ targetLanguage: 'fr', theme: 'accent', translate: async () => { calls++; throw new Error('Cannot reach the translation service. Start the local server.'); } });
  await waitFor(() => engine.status().total === 150 && engine.status().state === 'ready', 5000);
  assert.deepEqual(engine.status(), { state: 'ready', total: 150, translated: 0, failed: 150, pending: 0, error: 'Cannot reach the translation service. Start the local server.' });
  assert.equal(calls, 1, 'a fatal service failure must not drain later/offscreen batches');
  assert.equal(document.querySelector('[data-oit-owned]'), null);
  assert.equal(document.querySelector('main')!.innerHTML, original);
  const dynamic = document.createElement('p'); dynamic.textContent = 'New source while the backend is unavailable.'; document.querySelector('main')!.append(dynamic);
  await waitFor(() => engine.status().total === 151 && engine.status().failed === 151);
  assert.equal(calls, 1, 'dynamic content must remain source-only until explicit retry');
  assert.equal(document.querySelector('[data-oit-owned]'), null);
  // An older content-script version may have left owned failure wrappers behind.
  const legacy = document.createElement('div'); legacy.setAttribute('data-oit-owned', 'translation'); legacy.className = 'oit-error'; legacy.textContent = 'Translation unavailable'; document.body.append(legacy);
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: async segments => ({ results: fixtureResults(segments), errors: [] }) });
  await waitFor(() => engine.status().translated === 151 && engine.status().state === 'ready', 5000);
  assert.deepEqual(engine.status(), { state: 'ready', total: 151, translated: 151, failed: 0, pending: 0 });
  assert.equal(document.querySelector('.oit-error'), null);
  assert.equal(document.querySelectorAll('[data-oit-owned="translation"]').length, 151);
  engine.restore();
  assert.deepEqual(engine.status(), { state: 'idle', total: 0, translated: 0, failed: 0, pending: 0 });
  assert.equal(document.querySelector('[data-oit-owned]'), null);
  assert.equal(document.querySelectorAll('p').length, 151);
  window.close();
});

test('per-paragraph failures leave valid peers and later dynamic translation available without inline error text', async () => {
  const window = new JSDOM('<main><p id="good">Available paragraph.</p><p id="bad">Unavailable paragraph.</p></main>').window;
  const engine = new PageTranslator(window.document);
  const sources = [...window.document.querySelectorAll('p')].map(element => element.outerHTML);
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: async segments => ({
    results: segments.filter(segment => !segment.text.startsWith('Unavailable')).map(segment => ({ ...segment, text: `Translated: ${segment.text}` })),
    errors: segments.filter(segment => segment.text.startsWith('Unavailable')).map(segment => ({ id: segment.id, message: 'Provider rejected this paragraph.' })),
  }) });
  await waitFor(() => engine.status().state === 'ready');
  assert.deepEqual(engine.status(), { state: 'ready', total: 2, translated: 1, failed: 1, pending: 0, error: 'Provider rejected this paragraph.' });
  assert.equal(window.document.querySelectorAll('[data-oit-owned="translation"]').length, 1);
  assert.equal(window.document.querySelector('#bad + [data-oit-owned]'), null);
  assert.deepEqual([...window.document.querySelectorAll('p')].map(element => element.outerHTML), sources);
  const dynamic = window.document.createElement('p'); dynamic.textContent = 'A later available paragraph.'; window.document.querySelector('main')!.append(dynamic);
  await waitFor(() => engine.status().translated === 2);
  assert.equal(engine.status().failed, 1);
  assert.equal(engine.status().pending, 0);
  assert.equal(window.document.querySelector('.oit-error'), null);
  engine.restore(); assert.equal(engine.status().error, undefined); window.close();
});

test('a late fatal error after Restore cannot recreate errors, overlays or failed counts', async () => {
  const window = new JSDOM('<p>Original paragraph.</p>').window;
  const original = window.document.body.innerHTML;
  const engine = new PageTranslator(window.document);
  let reject!: (error: Error) => void;
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: () => new Promise((_resolve, fail) => { reject = fail; }) });
  await waitFor(() => !!reject);
  engine.restore(); reject(new Error('Late service failure'));
  await sleep(60);
  assert.deepEqual(engine.status(), { state: 'idle', total: 0, translated: 0, failed: 0, pending: 0 });
  assert.equal(window.document.body.innerHTML, original);
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: async segments => ({ results: fixtureResults(segments), errors: [] }) });
  await waitFor(() => engine.status().translated === 1);
  assert.equal(engine.status().failed, 0); assert.equal(engine.status().error, undefined);
  engine.restore(); window.close();
});

const layout = (host: Element) => [...host.childNodes].map(node => node.nodeType === 3 ? `text:${node.textContent}`
  : (node as Element).matches('[data-oit-owned]') ? `translation:${node.textContent}` : (node as Element).id || (node as Element).tagName);

test('a bare first paragraph is translated right below itself, not after the whole block', async () => {
  // Hacker News comment text: the first paragraph is bare text before the <p> elements.
  const window = new JSDOM('<main><div id="comment">First paragraph of a <a href="/c">comment</a>.<p id="second">Second paragraph.</p><pre id="code">npm start</pre><p id="third">Third paragraph.</p></div></main>', { url: 'https://example.com/' }).window;
  const host = window.document.querySelector('#comment')!;
  const original = host.outerHTML;
  const requests: string[] = [];
  const engine = new PageTranslator(window.document);
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: async segments => {
    requests.push(...segments.map(segment => segment.text));
    return { results: fixtureResults(segments), errors: [] };
  } });
  await waitFor(() => engine.status().state === 'ready');
  assert.deepEqual(engine.status(), { state: 'ready', total: 3, translated: 3, failed: 0, pending: 0 });
  assert.deepEqual(requests.sort(), ['First paragraph of a [[OIT_OPEN_0]]comment[[OIT_CLOSE_0]].', 'Second paragraph.', 'Third paragraph.']);
  assert.deepEqual(layout(host), ['text:First paragraph of a ', 'A', 'text:.', 'translation:Fixture: First paragraph of a comment.', 'second', 'translation:Fixture: Second paragraph.', 'code', 'third', 'translation:Fixture: Third paragraph.']);
  assert.equal(host.querySelector('[data-oit-owned] a')?.getAttribute('href'), '/c');
  assert.equal(host.nextSibling, null);
  engine.restore();
  assert.equal(host.outerHTML, original);
  window.close();
});

test('an edited run is translated again in place, and a block that loses its blocks becomes one segment', async () => {
  const window = new JSDOM('<main><div id="comment">Lead paragraph.<p id="second">Second paragraph.</p></div></main>').window;
  const host = window.document.querySelector('#comment')!;
  const requests: string[] = [];
  const engine = new PageTranslator(window.document);
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: async segments => {
    requests.push(...segments.map(segment => segment.text));
    return { results: fixtureResults(segments), errors: [] };
  } });
  await waitFor(() => engine.status().translated === 2);
  (host.firstChild as Text).data = 'Edited lead paragraph.';
  await waitFor(() => layout(host)[1] === 'translation:Fixture: Edited lead paragraph.');
  assert.deepEqual(layout(host), ['text:Edited lead paragraph.', 'translation:Fixture: Edited lead paragraph.', 'second', 'translation:Fixture: Second paragraph.']);
  assert.equal(requests.length, 3);
  host.querySelector('p')!.remove();
  await waitFor(() => host.nextElementSibling?.textContent === 'Fixture: Edited lead paragraph.');
  assert.deepEqual(layout(host), ['text:Edited lead paragraph.']);
  assert.deepEqual(engine.status(), { state: 'ready', total: 1, translated: 1, failed: 0, pending: 0 });
  engine.restore();
  assert.equal(window.document.querySelector('[data-oit-owned]'), null);
  window.close();
});

test('runs of one block share its visibility and keep it observed until the last run goes', async () => {
  const window = new JSDOM('<main><p id="near">Near paragraph.</p><div id="far">Far lead text.<p id="far-p">Far paragraph.</p>Far trailing text.</div></main>').window;
  const far = window.document.querySelector('#far')!, farParagraph = window.document.querySelector('#far-p')!;
  for (const element of [far, farParagraph]) element.getBoundingClientRect = () => new window.DOMRect(0, 5000, 300, 20);
  let intersect!: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void;
  const observed: Element[] = [], unobserved: Element[] = [];
  Object.assign(window, { IntersectionObserver: class {
    constructor(callback: typeof intersect) { intersect = callback; }
    observe(target: Element) { observed.push(target); } unobserve(target: Element) { unobserved.push(target); } disconnect() {}
  } });
  const engine = new PageTranslator(window.document);
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: async segments => ({ results: fixtureResults(segments), errors: [] }) });
  await waitFor(() => engine.status().state === 'waiting');
  assert.deepEqual(engine.status(), { state: 'waiting', total: 4, translated: 1, failed: 0, pending: 3 });
  assert.equal(observed.filter(target => target === far).length, 1);
  intersect([{ target: far, isIntersecting: true }, { target: farParagraph, isIntersecting: true }]);
  await waitFor(() => engine.status().state === 'ready');
  assert.deepEqual(layout(far), ['text:Far lead text.', 'translation:Fixture: Far lead text.', 'far-p', 'translation:Fixture: Far paragraph.', 'text:Far trailing text.', 'translation:Fixture: Far trailing text.']);
  far.lastChild!.previousSibling!.remove();
  await waitFor(() => engine.status().total === 3);
  assert.equal(unobserved.includes(far), false);
  far.remove();
  await waitFor(() => engine.status().total === 1);
  assert.equal(unobserved.filter(target => target === far).length, 1);
  engine.restore(); window.close();
});

test('a table caption is translated inside the caption, and a row of tables or cards keeps its items', async () => {
  const window = new JSDOM(`<main><div id="article"><p id="intro">Intro paragraph.</p><table id="table"><caption>Population by year</caption><tr><th>Year</th><td>1990</td></tr></table><p id="closing">Closing paragraph.</p></div>
    <div id="plans" style="display:flex;gap:2em"><table id="basic"><caption>Basic plan</caption><tr><td>5</td></tr></table><table id="premium"><caption>Premium plan</caption><tr><td>9</td></tr></table></div>
    <div id="wiki"><table id="t2019" style="float:left"><caption>Election of 2019</caption><tr><td>12</td></tr></table><table id="t2023" style="float:left"><caption>Election of 2023</caption><tr><td>14</td></tr></table></div>
    <div id="cards" style="display:grid;grid-template-columns:repeat(3,1fr)"><a id="first" href="/a" style="display:flow-root">First card title</a> <a id="second" href="/b" style="display:flow-root">Second card title</a></div></main>`).window;
  const document = window.document;
  const requests: string[] = [];
  const engine = new PageTranslator(document);
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: async segments => {
    requests.push(...segments.map(segment => segment.text));
    return { results: fixtureResults(segments), errors: [] };
  } });
  await waitFor(() => engine.status().state === 'ready');
  assert.deepEqual(requests.sort(), ['Basic plan', 'Closing paragraph.', 'Election of 2019', 'Election of 2023', 'Intro paragraph.', 'Population by year', 'Premium plan', 'Year',
    '[[OIT_OPEN_0]]First card title[[OIT_CLOSE_0]] [[OIT_OPEN_1]]Second card title[[OIT_CLOSE_1]]']);
  assert.deepEqual(layout(document.getElementById('article')!), ['intro', 'translation:Fixture: Intro paragraph.', 'table', 'closing', 'translation:Fixture: Closing paragraph.']);
  // Inside each caption, under its text; the flex row, the floats and the grid hold only their own items.
  for (const id of ['table', 'basic', 'premium', 't2019', 't2023']) {
    const caption = document.querySelector(`#${id} caption`)!;
    assert.deepEqual(layout(caption), [`text:${caption.firstChild!.textContent}`, `translation:Fixture: ${caption.firstChild!.textContent}`], id);
  }
  assert.deepEqual(layout(document.getElementById('plans')!), ['basic', 'premium']);
  assert.deepEqual(layout(document.getElementById('wiki')!), ['t2019', 't2023']);
  assert.deepEqual(layout(document.getElementById('cards')!), ['first', 'text: ', 'second']);
  assert.equal(document.getElementById('cards')!.nextElementSibling?.textContent, 'Fixture: First card title Second card title');
  engine.restore();
  assert.equal(document.querySelector('[data-oit-owned]'), null);
  window.close();
});

test('a block re-created around the same nodes is translated again', async () => {
  for (const lead of ['Lead text of the comment.', '<a href="/u">Author</a> wrote this lead text.']) {
    const window = new JSDOM(`<main><div class="body" id="old">${lead}<p>Second paragraph.</p></div></main>`, { url: 'https://example.com/' }).window;
    const document = window.document;
    const engine = new PageTranslator(document);
    const requests: string[] = [];
    engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: async segments => {
      requests.push(...segments.map(segment => segment.text));
      return { results: fixtureResults(segments), errors: [] };
    } });
    await waitFor(() => engine.status().translated === 2);
    // A site re-wraps the comment: a new element with the same class takes the old one's children.
    const old = document.getElementById('old')!;
    const fresh = document.createElement('div'); fresh.className = 'body';
    fresh.append(...old.childNodes); old.replaceWith(fresh);
    const leadText = old.ownerDocument.createRange().createContextualFragment(lead).textContent!;
    await waitFor(() => engine.status().state === 'ready' && fresh.querySelectorAll('[data-oit-owned]').length === 2 && requests.length === 3);
    assert.deepEqual(engine.status(), { state: 'ready', total: 2, translated: 2, failed: 0, pending: 0 }, lead);
    assert.equal(fresh.querySelector('[data-oit-owned]')!.textContent, `Fixture: ${leadText}`, lead);
    assert.equal(fresh.querySelector('[data-oit-owned]')!.nextElementSibling?.tagName, 'P', lead);
    engine.restore();
    assert.equal(document.querySelector('[data-oit-owned]'), null);
    window.close();
  }
});

test('a long post of bare text between image separators is translated section by section, each in place', async () => {
  // Blogger's markup: bare text in div.post-body, images in div.separator between the sections.
  const separator = '<div class="separator" style="clear:both;text-align:center"><a href="big.jpg"><img src="small.jpg"></a></div>';
  const sections = Array.from({ length: 30 }, (_, index) => `Section ${index} of the travel story. ${'We walked along the river and talked about the long road ahead of us. '.repeat(10)}`);
  const window = new JSDOM(`<main><div class="post-body" id="post">${sections.join(separator)}</div><div id="results">Here are the results:<table><tr><td>12</td></tr></table><p>Discussion.</p></div></main>`).window;
  const engine = new PageTranslator(window.document);
  engine.start({ targetLanguage: 'fr', theme: 'subtle', translate: async segments => ({ results: fixtureResults(segments), errors: [] }) });
  await waitFor(() => engine.status().state === 'ready', 5000);
  // One whole-block segment of 23,000 characters would fail as too long.
  // 30 sections, the lead and the paragraph after the table; the cell "12" has no letters.
  assert.deepEqual(engine.status(), { state: 'ready', total: 32, translated: 32, failed: 0, pending: 0 });
  const post = window.document.getElementById('post')!;
  const order = layout(post).map(entry => entry.startsWith('text:') ? 'text' : entry.startsWith('translation:') ? 'translation' : entry);
  assert.deepEqual(order, sections.flatMap((_, index) => index ? ['DIV', 'text', 'translation'] : ['text', 'translation']));
  // A lead before a table without a caption is translated above the table.
  assert.deepEqual(layout(window.document.getElementById('results')!), ['text:Here are the results:', 'translation:Fixture: Here are the results:', 'TABLE', 'P', 'translation:Fixture: Discussion.']);
  engine.restore(); window.close();
});
