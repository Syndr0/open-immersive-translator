import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import type { Provider } from '@oit/core';
import { createApp } from '../src/app.ts';
import { formatGlossary, hasPlainTerms } from '../src/cli-process.ts';

const lines = (terms: Record<string, string>) => formatGlossary(terms)?.split('\n').slice(1);

test('a glossary gives each term one form, so batches do not repeat both at every mention', () => {
  // An abbreviation stays itself; a full term loses the bracket it gained.
  assert.deepEqual(lines({ LLM: '大语言模型 (LLM)' }), ['LLM=LLM']);
  assert.deepEqual(lines({ LLMs: '大语言模型（LLM）' }), ['LLMs=LLMs']);
  assert.deepEqual(lines({ LLM: 'LLM（大语言模型）' }), ['LLM=LLM']);
  assert.deepEqual(lines({ RL: 'apprentissage par renforcement (RL)' }), ['RL=RL']);
  assert.deepEqual(lines({ 'reinforcement learning': '强化学习 (RL)' }), ['reinforcement learning=强化学习']);
  assert.deepEqual(lines({ 'execution consistency': '执行一致性 (Execution Consistency)' }), ['execution consistency=执行一致性']);
  // A term listed together with its abbreviation becomes two entries, and a later repeat is dropped.
  assert.deepEqual(lines({ 'large language model (LLM)': '大语言模型 (LLM)', LLM: '大语言模型' }), ['large language model=大语言模型', 'LLM=LLM']);
});

test('brackets that belong to a term stay in the glossary', () => {
  const terms = { 'f(x)': 'f(x)', 'function f(x)': '函数 f(x)', 'F1 (macro)': 'F1（宏平均）', 'loss (training)': '损失（训练）', 'pass@k': 'pass@k', 'base model': '基座模型' };
  assert.deepEqual(lines(terms), ['f(x)=f(x)', 'function f(x)=函数 f(x)', 'F1 (macro)=F1（宏平均）', 'loss (training)=损失（训练）', 'pass@k=pass@k', 'base model=基座模型']);
  assert.equal(hasPlainTerms(formatGlossary(terms)!), true);
});

test('a saved glossary with two forms for a term is recognised', () => {
  assert.equal(hasPlainTerms('Glossary:\nSQL=SQL\nLLM=大语言模型 (LLM)'), false);
  assert.equal(hasPlainTerms('Glossary:\nlarge language model (LLM)=大语言模型 (LLM)'), false);
  assert.equal(hasPlainTerms('Glossary:\nSQL=SQL\nLLM=LLM'), true);
  assert.equal(hasPlainTerms(''), true);
  // Another layout is not read as terms.
  assert.equal(hasPlainTerms('Glossary (use these translations consistently):\n- base model -> 基座模型'), true);
});

test('a saved glossary with two forms is extracted again once, then reused', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-glossary-forms-`);
  const extracted = ['Glossary:\nLLM=大语言模型 (LLM)', 'Glossary:\nLLM=LLM'];
  let joint = 0;
  let contexts: string[] = [];
  const provider: Provider = {
    kind: 'mock-llm', model: 'm', configured: true, batch: { maxSegments: 2, maxCharacters: 4000 }, concurrency: 2,
    async translateWithGlossary(segments) {
      return { results: segments.map(segment => ({ ...segment, text: `译：${segment.text}` })), glossary: extracted[joint++] };
    },
    async translate(segments, _source, _target, _signal, context) {
      contexts.push(context ?? '');
      return segments.map(segment => ({ ...segment, text: `译：${segment.text}` }));
    },
  };
  const api = await createApp({ dataDir, provider });
  const server = api.app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const body = '# Fixing datasets\n\nLLMs learn from data.\n\nAn LLM repeats errors.\n\nThe LLM is then repaired.\n\nEvery LLM improves.';
    const { document } = await fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'fixing.md' }, body }).then(r => r.json());
    const run = async () => {
      contexts = [];
      const { jobId } = await fetch(`${base}/api/documents/${document.id}/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'zh-Hans' }) }).then(r => r.json());
      for (let i = 0; i < 200; i++) {
        const job = await fetch(`${base}/api/jobs/${jobId}`).then(r => r.json());
        if (job.status !== 'queued' && job.status !== 'running') return job.status;
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      throw new Error('job did not finish');
    };
    // This provider hands over a list as an older version would have saved it.
    assert.equal(await run(), 'completed');
    assert.equal(joint, 1);
    // The next run does not follow that list: it asks for a new one and gives it to the later batches.
    assert.equal(await run(), 'completed');
    assert.equal(joint, 2);
    assert.ok(contexts.length > 0);
    assert.ok(contexts.every(context => context.includes('LLM=LLM') && !context.includes('大语言模型')));
    // The new list is kept, and so are the translations made with it.
    assert.equal(await run(), 'completed');
    assert.equal(joint, 2);
    assert.equal(contexts.length, 0);
  } finally { api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
});

test('a paper that fits one large call still gets a glossary, a short note does not', async () => {
  const dataDir = await mkdtemp(`${tmpdir()}/oit-glossary-size-`);
  let joint = 0;
  const answer = (segments: Array<{ id: string; text: string }>) => segments.map(segment => ({ ...segment, text: `译：${segment.text}` }));
  const provider: Provider = {
    kind: 'mock-llm', model: 'm', configured: true, batch: { maxSegments: 80, maxCharacters: 24_000 }, concurrency: 2,
    async translateWithGlossary(segments) { joint++; return { results: answer(segments), glossary: 'Glossary:\nLLM=LLM' }; },
    async translate(segments) { return answer(segments); },
  };
  const api = await createApp({ dataDir, provider });
  const server = api.app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    for (const [paragraphs, expected] of [[12, 0], [60, 1]] as const) {
      joint = 0;
      const body = Array.from({ length: paragraphs }, (_, index) => `Paragraph ${index} of ${paragraphs} is about an LLM.`).join('\n\n');
      const { document } = await fetch(`${base}/api/documents`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': `${paragraphs}.md` }, body }).then(r => r.json());
      const { jobId } = await fetch(`${base}/api/documents/${document.id}/translate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'zh-Hans' }) }).then(r => r.json());
      let job = { status: 'queued', completed: 0 };
      for (let i = 0; i < 400 && ['queued', 'running'].includes(job.status); i++) { await new Promise(resolve => setTimeout(resolve, 5)); job = await fetch(`${base}/api/jobs/${jobId}`).then(r => r.json()); }
      assert.deepEqual([job.status, job.completed], ['completed', paragraphs]);
      assert.equal(joint, expected, `${paragraphs} paragraphs`);
    }
  } finally { api.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dataDir, { recursive: true, force: true }); }
});
