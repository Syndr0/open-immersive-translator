import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { TranslationBroker } from '@oit/core';
import { providerFromEnv } from '../src/provider.ts';

const parseUserMap = (content: string) => JSON.parse(content.slice(content.indexOf('{')) ) as Record<string, string>;

const cases = [
  { kind: 'ollama', name: 'default Qwen3.5 model', expectedModel: 'qwen3.5:2b', modelOverride: undefined, expectedThink: false },
  { kind: 'ollama', name: 'configured Qwen3.5 variant', expectedModel: 'qwen3.5:4b', modelOverride: 'qwen3.5:4b', expectedThink: false },
  { kind: 'ollama', name: 'arbitrary configured model', expectedModel: 'gpt-oss:20b', modelOverride: 'gpt-oss:20b', expectedThink: undefined },
  { kind: 'compatible', name: 'configured compatible model', expectedModel: 'fixture-model', modelOverride: 'qwen3.5:2b', expectedThink: undefined },
] as const;

for (const { kind, name, expectedModel, modelOverride, expectedThink } of cases) {
  test(`${kind} ${name} preserves its structured HTTP contract and protected values`, async () => {
    const seen: Array<{ path: string; authorization?: string; input: {
      model?: unknown; stream?: unknown; think?: unknown; format?: unknown;
      response_format?: unknown; temperature?: unknown; options?: unknown;
      messages: Array<{ role: string; content: string }>;
    } }> = [];
    const server = createServer(async (request, response) => {
      try {
        let body = '';
        for await (const part of request) body += String(part);
        const input = JSON.parse(body);
        seen.push({ path: request.url!, authorization: request.headers.authorization, input });
        const payload = parseUserMap(input.messages[1].content);
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(payload)) out[k] = `Bonjour: ${v}`;
        const content = JSON.stringify(out);
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify(kind === 'ollama' ? { message: { content } } : { choices: [{ message: { content } }] }));
      } catch {
        response.statusCode = 400;
        response.end(JSON.stringify({ error: 'Invalid fixture request' }));
      }
    });
    server.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const provider = providerFromEnv({ TRANSLATION_PROVIDER: kind, OLLAMA_BASE_URL: base, OLLAMA_MODEL: modelOverride, COMPATIBLE_BASE_URL: `${base}/v1`, COMPATIBLE_MODEL: 'fixture-model', COMPATIBLE_API_KEY: 'test-only-key' });
      const result = await new TranslationBroker(provider).translate({ segments: [{ id: 'sentence', text: 'Keep $E=mc^2$ and `code()`.' }], targetLanguage: 'fr' });
      assert.equal(result.errors.length, 0);
      assert.equal(result.results[0]!.text, 'Bonjour: Keep $E=mc^2$ and `code()`.');
      assert.equal(provider.model, expectedModel);
      assert.equal(seen.length, 1);
      const recorded = seen[0]!;
      assert.equal(recorded.path, kind === 'ollama' ? '/api/chat' : '/v1/chat/completions');
      assert.equal(recorded.authorization, kind === 'compatible' ? 'Bearer test-only-key' : undefined);
      assert.equal(recorded.input.model, expectedModel);
      assert.equal(recorded.input.stream, false);
      assert.equal(recorded.input.think, expectedThink);
      assert.deepEqual(recorded.input.messages.map(message => message.role), ['system', 'user']);
      if (kind === 'ollama') {
        assert.equal(recorded.input.format, 'json');
        assert.deepEqual(recorded.input.options, { temperature: 0 });
        assert.equal('response_format' in recorded.input, false);
        assert.equal('think' in recorded.input, expectedThink !== undefined);
      } else {
        assert.deepEqual(recorded.input.response_format, { type: 'json_object' });
        assert.equal(recorded.input.temperature, 0);
        assert.equal('think' in recorded.input, false);
        assert.equal('thinking' in recorded.input, false);
        assert.equal('format' in recorded.input, false);
        assert.equal('options' in recorded.input, false);
      }
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
}

test('DeepSeek API requests turn thinking off, except for reasoner models and other hosts', async () => {
  const realFetch = globalThis.fetch;
  const bodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const input = JSON.parse(String(init!.body));
    bodies.push(input);
    const payload = parseUserMap(input.messages[1].content);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }), { headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    const cases = [
      { base: 'https://api.deepseek.com/v1', model: 'deepseek-flash', thinking: { type: 'disabled' } },
      { base: 'https://api.deepseek.com', model: 'deepseek-v4-pro', thinking: { type: 'disabled' } },
      { base: 'https://api.deepseek.com/v1', model: 'deepseek-reasoner', thinking: undefined },
      { base: 'https://openrouter.example/api/v1', model: 'deepseek-flash', thinking: undefined },
    ];
    const namespaces = new Set<string>();
    for (const { base, model, thinking } of cases) {
      const provider = providerFromEnv({ TRANSLATION_PROVIDER: 'compatible', COMPATIBLE_BASE_URL: base, COMPATIBLE_MODEL: model });
      await new TranslationBroker(provider).translate({ segments: [{ id: 's', text: `Hello from ${base} ${model}` }], targetLanguage: 'fr' });
      assert.deepEqual(bodies.at(-1)!.thinking, thinking, `${base} ${model}`);
      namespaces.add(provider.cacheNamespace!);
    }
    assert.equal(namespaces.size, cases.length);
  } finally { globalThis.fetch = realFetch; }
});

/** An OpenAI-compatible stand-in that records batch sizes and how many requests overlap. */
async function batchingService(options: { dropLastWhenLarger?: number; delayMs?: number } = {}) {
  const sizes: number[] = [];
  const systems: string[] = [];
  let active = 0, peak = 0;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += String(part);
    const parsed = JSON.parse(body) as { messages: Array<{ role: string; content: string }> };
    systems.push(parsed.messages[0]!.content);
    const payload = parseUserMap(parsed.messages[1]!.content);
    const entries = Object.entries(payload);
    sizes.push(entries.length); active++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, options.delayMs ?? 20));
    active--;
    // Long replies sometimes come back with a paragraph missing.
    const kept = options.dropLastWhenLarger !== undefined && entries.length > options.dropLastWhenLarger ? entries.slice(0, -1) : entries;
    const out = Object.fromEntries(kept.map(([k, v]) => [k, `T:${v}`]));
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }] }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, sizes, systems, peak: () => peak, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}
const paragraphs = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `p${index}`, text: `Paragraph ${index} about value functions.` }));

test('hosted LLMs get crisp parallel batches with byte-identical static system prefix for prompt caching', async () => {
  const service = await batchingService();
  try {
    const provider = providerFromEnv({ TRANSLATION_PROVIDER: 'compatible', COMPATIBLE_BASE_URL: service.base, COMPATIBLE_MODEL: 'cheap-model' });
    assert.deepEqual([provider.batch?.maxSegments, provider.batch?.maxCharacters, provider.concurrency], [12, 5_000, 16]);
    const result = await new TranslationBroker(provider).translate({
      segments: paragraphs(200),
      targetLanguage: 'zh-Hans',
      context: 'Title: Paper\n\nGlossary:\nvalue function=价值函数',
      segmentContext: { p0: 'Section: 1. Intro', p12: 'Section: 2. Method\nPreceding text: Earlier words.' },
    });
    assert.equal(result.errors.length, 0); assert.equal(result.results.length, 200);
    assert.deepEqual(service.sizes.sort((a, b) => b - a), [...Array(16).fill(12), 8]);
    assert.equal(service.peak(), 16);
    // Every batch shares the exact same system prompt prefix (static Title + Glossary, no dynamic local tail).
    assert.equal(new Set(service.systems).size, 1);
    assert.match(service.systems[0]!, /Title: Paper\n\nGlossary:\nvalue function=价值函数/);
    assert.doesNotMatch(service.systems[0]!, /Preceding text:/);
  } finally { await new Promise<void>(resolve => service.server.close(() => resolve())); }
});

test('a batch with aligned keys keeps valid peers and retries only entries with broken markers', async () => {
  const sizes: number[] = [];
  let droppedOnce = false;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += String(part);
    const payload = parseUserMap(JSON.parse(body).messages[1].content);
    const entries = Object.entries(payload);
    sizes.push(entries.length);
    const out: Record<string, string> = {};
    for (const [k, v] of entries) {
      if (!droppedOnce && k === '3') { droppedOnce = true; out[k] = 'Dropped marker text'; }
      else out[k] = `T:${v}`;
    }
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }] }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  try {
    const provider = providerFromEnv({ TRANSLATION_PROVIDER: 'compatible', COMPATIBLE_BASE_URL: base, COMPATIBLE_MODEL: 'm', TRANSLATION_RETRY_BASE_MS: '1' });
    const inputs = Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, text: i === 3 ? 'Value $x_i$ holds.' : `Sentence ${i}.` }));
    const result = await new TranslationBroker(provider).translate({ segments: inputs, targetLanguage: 'zh-Hans' });
    assert.equal(result.errors.length, 0);
    assert.equal(result.results.length, 6);
    assert.equal(result.results[3]!.text, 'T:Value $x_i$ holds.');
    // Only the 1 bad segment was retried; the 5 valid peers were never re-sent.
    assert.deepEqual(sizes, [6, 1]);
  } finally { await close(server); }
});

test('a permanently corrupted segment is isolated without failing its valid batch peers', async () => {
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += String(part);
    const payload = parseUserMap(JSON.parse(body).messages[1].content);
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(payload)) {
      out[k] = v.includes('⟪OIT_0⟫') ? 'Always drops protected marker' : `T:${v}`;
    }
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }] }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  try {
    const provider = providerFromEnv({ TRANSLATION_PROVIDER: 'compatible', COMPATIBLE_BASE_URL: base, COMPATIBLE_MODEL: 'm', TRANSLATION_RETRY_BASE_MS: '1' });
    const inputs = [
      { id: 'a', text: 'First sentence.' },
      { id: 'b', text: 'Keep $E=mc^2$ intact.' },
      { id: 'c', text: 'Third sentence.' },
    ];
    const result = await new TranslationBroker(provider).translate({ segments: inputs, targetLanguage: 'zh-Hans' });
    assert.deepEqual(result.results.map(r => r.id), ['a', 'c']);
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]!.id, 'b');
  } finally { await close(server); }
});

test('a batch with a missing paragraph is split and retried instead of failing every paragraph', async () => {
  const service = await batchingService({ dropLastWhenLarger: 5 });
  try {
    const provider = providerFromEnv({ TRANSLATION_PROVIDER: 'compatible', COMPATIBLE_BASE_URL: service.base, COMPATIBLE_MODEL: 'cheap-model' });
    const result = await new TranslationBroker(provider).translate({ segments: paragraphs(20), targetLanguage: 'zh-Hans' });
    assert.equal(result.errors.length, 0);
    assert.deepEqual(result.results.map(item => item.text), paragraphs(20).map(item => `T:${item.text}`));
    assert.ok(service.sizes.every(size => size <= 20) && service.sizes.some(size => size <= 5));
  } finally { await new Promise<void>(resolve => service.server.close(() => resolve())); }
});

test('local Ollama stays one request at a time; batch size and parallelism can be configured', () => {
  const local = providerFromEnv({ TRANSLATION_PROVIDER: 'ollama' });
  assert.deepEqual([local.batch?.maxSegments, local.batch?.maxCharacters, local.concurrency], [10, 4000, 1]);
  const tuned = providerFromEnv({ TRANSLATION_PROVIDER: 'compatible', TRANSLATION_BATCH_SEGMENTS: '110', TRANSLATION_BATCH_CHARACTERS: '60000', TRANSLATION_CONCURRENCY: '1' });
  assert.deepEqual([tuned.batch, tuned.concurrency], [{ maxSegments: 100, maxCharacters: 60000 }, 1]);
  assert.equal(new TranslationBroker(tuned)['concurrency'], 1);
});

/** Answers with the scripted statuses in order, then translates; records each batch size. */
async function flakyService(statuses: Array<number | { status: number; retryAfter?: string }>) {
  const sizes: number[] = [];
  const times: number[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += String(part);
    const payload = parseUserMap(JSON.parse(body).messages[1].content);
    const entries = Object.entries(payload);
    sizes.push(entries.length); times.push(Date.now());
    const next = statuses.shift();
    if (next !== undefined) {
      const { status, retryAfter } = typeof next === 'number' ? { status: next, retryAfter: undefined } : next;
      if (retryAfter) response.setHeader('Retry-After', retryAfter);
      response.statusCode = status; response.end('{"error":"secret upstream detail"}'); return;
    }
    const out = Object.fromEntries(entries.map(([k, v]) => [k, `T:${v}`]));
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }] }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, sizes, times, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}
const close = (server: ReturnType<typeof createServer>) => new Promise<void>(resolve => server.close(() => resolve()));

test('rate limits and server errors are retried whole with backoff, never split', async () => {
  const service = await flakyService([429, 503, 500]);
  try {
    const provider = providerFromEnv({ TRANSLATION_PROVIDER: 'compatible', COMPATIBLE_BASE_URL: service.base, TRANSLATION_RETRY_BASE_MS: '5' });
    const output = await provider.translate(paragraphs(10), 'auto', 'fr', new AbortController().signal);
    assert.equal(output.length, 10);
    assert.deepEqual(service.sizes, [10, 10, 10, 10]);
  } finally { await close(service.server); }
});

test('a provider that keeps failing gives up after the retry budget, without splitting or leaking the body', async () => {
  const service = await flakyService(Array(20).fill(503));
  try {
    const provider = providerFromEnv({ TRANSLATION_PROVIDER: 'compatible', COMPATIBLE_BASE_URL: service.base, TRANSLATION_RETRY_BASE_MS: '1', TRANSLATION_RETRIES: '2' });
    await assert.rejects(provider.translate(paragraphs(8), 'auto', 'fr', new AbortController().signal), (error: Error) => /HTTP 503/.test(error.message) && !/secret/.test(error.message));
    assert.deepEqual(service.sizes, [8, 8, 8]);
  } finally { await close(service.server); }
});

test('Retry-After is honoured and auth errors fail at once', async () => {
  const service = await flakyService([{ status: 429, retryAfter: '0.2' }, 401]);
  try {
    const provider = providerFromEnv({ TRANSLATION_PROVIDER: 'compatible', COMPATIBLE_BASE_URL: service.base, TRANSLATION_RETRY_BASE_MS: '1' });
    await assert.rejects(provider.translate(paragraphs(3), 'auto', 'fr', new AbortController().signal), /HTTP 401/);
    assert.deepEqual(service.sizes, [3, 3]);
    assert.ok(service.times[1]! - service.times[0]! >= 180, 'waited for Retry-After');
  } finally { await close(service.server); }
});

test('a stop during a backoff wait ends the request at once', async () => {
  const service = await flakyService(Array(5).fill({ status: 429, retryAfter: '30' }));
  try {
    const provider = providerFromEnv({ TRANSLATION_PROVIDER: 'compatible', COMPATIBLE_BASE_URL: service.base });
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error('stopped')), 100);
    const started = Date.now();
    await assert.rejects(provider.translate(paragraphs(2), 'auto', 'fr', controller.signal), /stopped/);
    assert.ok(Date.now() - started < 2000);
  } finally { await close(service.server); }
});

test('backoff doubles with jitter and Retry-After reads seconds or a date', async () => {
  const { backoff, retryAfter } = await import('../src/provider.ts');
  assert.deepEqual([0, 1, 2, 3].map(attempt => backoff(attempt, 1000, () => 0)), [500, 1000, 2000, 4000]);
  assert.deepEqual([0, 1, 2, 3].map(attempt => backoff(attempt, 1000, () => 1)), [1000, 2000, 4000, 8000]);
  assert.equal(backoff(20, 1000, () => 1), 30_000);
  assert.equal(retryAfter('3'), 3000);
  assert.equal(retryAfter('600'), 60_000);
  assert.equal(retryAfter(new Date(Date.UTC(2026, 0, 1, 0, 0, 5)).toUTCString(), Date.UTC(2026, 0, 1)), 5000);
  assert.equal(retryAfter('soon'), undefined);
  assert.equal(retryAfter(null), undefined);
});

test('compatible and ollama providers extract compact glossaries (standalone and Batch-0 joint) and ignore malformed replies', async () => {
  const { createServer } = await import('node:http');
  let reply: unknown = { choices: [{ message: { content: JSON.stringify({ 'base model': '基座模型', 'BASE MODEL': 'duplicate', RLVR: 'RLVR' }) } }] };
  const server = createServer((_request, response) => { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(reply)); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/v1`;
  try {
    const provider = providerFromEnv({ TRANSLATION_PROVIDER: 'compatible', COMPATIBLE_BASE_URL: base, COMPATIBLE_MODEL: 'm' });
    const glossary = await provider.extractGlossary!('Title: Limits of RLVR', 'en', 'zh-Hans', new AbortController().signal);
    assert.equal(glossary, 'Glossary:\nbase model=基座模型\nRLVR=RLVR');
    reply = { choices: [{ message: { content: JSON.stringify({ g: { 'base model': '基座模型', RLVR: 'RLVR' }, t: { '0': '翻译一', '1': '翻译二' } }) } }] };
    const joint = await provider.translateWithGlossary!([{ id: 'a', text: 'One' }, { id: 'b', text: 'Two' }], 'en', 'zh-Hans', new AbortController().signal);
    assert.deepEqual(joint, { results: [{ id: 'a', text: '翻译一' }, { id: 'b', text: '翻译二' }], glossary: 'Glossary:\nbase model=基座模型\nRLVR=RLVR' });
    reply = { choices: [{ message: { content: 'not json' } }] };
    assert.equal(await provider.extractGlossary!('Title: Limits of RLVR', 'en', 'zh-Hans', new AbortController().signal), undefined);
  } finally { await close(server); }
});

test('website mode streams lean N|text responses with compact markers, partial recovery, and local marker fallback', async () => {
  const requests: Array<{ stream?: unknown; response_format?: unknown; thinking?: unknown; messages: Array<{ role: string; content: string }> }> = [];
  let dropMarkerForIndex1 = true;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += String(part);
    const input = JSON.parse(body) as typeof requests[number];
    requests.push(input);
    const user = input.messages[1]!.content;
    const isMulti = /^\d+\|/.test(user);
    response.setHeader('Content-Type', 'text/event-stream');
    if (isMulti) {
      const lines = user.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const [, idx, text] = lines[i]!.match(/^(\d+)\|(.*)$/)!;
        // Deliberately drop marker on segment 1 once to test zero-waste recovery without re-sending valid peers.
        const out = dropMarkerForIndex1 && idx === '1' && text!.includes('<0>')
          ? `${idx}|翻译丢了标记\n`
          : `${idx}|译:${text}\n`;
        if (idx === '1') dropMarkerForIndex1 = false;
        response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: out } }] })}\n\n`);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    } else {
      // Single-segment retry still drops marker to verify local prose-fragment fallback kicks in.
      const out = user.includes('<0>') ? '还是丢了标记' : `译:${user}`;
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: out } }] })}\n\n`);
    }
    response.write('data: [DONE]\n\n');
    response.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  try {
    const provider = providerFromEnv({
      TRANSLATION_PROVIDER: 'compatible',
      COMPATIBLE_BASE_URL: base,
      COMPATIBLE_MODEL: 'deepseek-flash',
      TRANSLATION_RETRY_BASE_MS: '1',
    }, { mode: 'website' });
    assert.equal(provider.batch?.maxSegments, 32);
    assert.equal(provider.batch?.targetCharacters, 900);
    const streamed: string[] = [];
    const result = await new TranslationBroker(provider).translate({
      targetLanguage: 'zh-Hans',
      segments: [
        { id: 'a', text: '[[OIT_OPEN_0]]Wrapped title[[OIT_CLOSE_0]]' },
        { id: 'b', text: 'Keep `code()` intact.' },
        { id: 'c', text: 'Third plain line.' },
      ],
    }, undefined, snapshot => {
      for (const item of snapshot.results) if (!streamed.includes(item.id)) streamed.push(item.id);
    });
    assert.equal(result.errors.length, 0);
    assert.deepEqual(result.results.map(r => r.text), [
      '[[OIT_OPEN_0]]译:Wrapped title[[OIT_CLOSE_0]]',
      '译:Keep `code()` 译:intact.',
      '译:Third plain line.',
    ]);
    // Streamed segments 'a' and 'c' arrived before recovery finished for 'b'.
    assert.ok(streamed.indexOf('a') < streamed.indexOf('b'));
    assert.ok(streamed.indexOf('c') < streamed.indexOf('b'));
    // First batch used lean streaming prompt (no json_object, compact <0> instead of ⟪OIT_0⟫, outer wrapper peeled).
    assert.equal(requests[0]!.stream, true);
    assert.equal(requests[0]!.response_format, undefined);
    assert.ok(requests[0]!.messages[0]!.content.length < 180, 'lean website system prompt');
    assert.doesNotMatch(requests[0]!.messages[1]!.content, /⟪OIT_/);
    assert.match(requests[0]!.messages[1]!.content, /0\|Wrapped title/);
    assert.match(requests[0]!.messages[1]!.content, /1\|Keep <0> intact\./);
    // Valid peers 'a' and 'c' were never re-sent during recovery of 'b'.
    assert.equal(requests.slice(1).some(req => req.messages[1]!.content.includes('Wrapped title')), false);
    assert.equal(requests.slice(1).some(req => req.messages[1]!.content.includes('Third plain line')), false);
  } finally { await close(server); }
});
