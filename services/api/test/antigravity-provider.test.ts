import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { TranslationBroker } from '@oit/core';
import { antigravityProvider } from '../src/antigravity-provider.ts';
import { providerFromEnv } from '../src/provider.ts';
import { SettingsFile, settingsFromEnv } from '../src/settings.ts';

interface Audit {
  args: string[]; cwd: string; pid: number; agent: string;
  input: { sourceLanguage: string; targetLanguage: string; segments: Array<{ id: string; text: string }> };
  schema: { additionalProperties: boolean; properties: { segments: { minItems: number; maxItems: number; items: { properties: { id: { enum: string[] } } } } } };
  env: Record<string, string | undefined>;
}

const CONVERSATION = '0f2c9c1e-3b1a-4c55-9d2e-6a7b8c9d0e1f';

// An executable that follows the `agy -p --output-format json` contract. No test runs the
// real CLI or reaches an account; the credentials below are fake sentinels.
async function fixture(t: TestContext, mode = 'success') {
  const directory = await mkdtemp(join(tmpdir(), 'oit-agy-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const executable = join(directory, 'agy-fixture');
  const auditPath = join(directory, 'audit.json'), runsPath = join(directory, 'runs'), cleanedPath = join(directory, 'cleaned');
  await writeFile(executable, `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const mode = ${JSON.stringify(mode)};
const args = process.argv.slice(2);
if (args[0] === 'conversations') {
  const finish = () => fs.appendFileSync(${JSON.stringify(cleanedPath)}, args.join(' ') + '\\n');
  if (mode === 'slow-clean') { setTimeout(finish, 350); return; }
  finish(); return;
}
if (mode === 'hang') process.on('SIGTERM', () => {});
const arg = name => args[args.indexOf(name) + 1];
const input = JSON.parse(arg('--print').split('TRANSLATION_INPUT_JSON\\n')[1]);
const schema = JSON.parse(fs.readFileSync(arg('--json-schema'), 'utf8'));
const agent = fs.readFileSync(path.join(process.cwd(), '.agents', 'agents', arg('--agent') + '.md'), 'utf8');
fs.appendFileSync(${JSON.stringify(runsPath)}, '1\\n');
fs.writeFileSync(${JSON.stringify(auditPath)}, JSON.stringify({ args, cwd: process.cwd(), pid: process.pid, agent, input, schema,
  env: Object.fromEntries(['GEMINI_API_KEY','GOOGLE_TRANSLATE_API_KEY','COMPATIBLE_API_KEY','OPENAI_API_KEY','HOME','PATH'].map(k => [k, process.env[k]])) }));
if (mode === 'hang') { setInterval(() => {}, 1000); return; }
if (mode === 'exit') { process.stderr.write('private detail fake-secret-token'); process.exitCode = 3; return; }
const base = { conversation_id: ${JSON.stringify(CONVERSATION)}, duration_seconds: 1, num_turns: 1, usage: { input_tokens: 1 } };
if (input.excerpt !== undefined) {
  const answer = { terms: [{ source: 'base model', target: '基座模型' }, { source: 'pass@k', target: 'pass@k' }] };
  process.stdout.write(JSON.stringify({ ...base, status: 'SUCCESS', response: JSON.stringify(answer), structured_output: answer }));
  return;
}
const segments = input.segments.map(s => ({ id: s.id, text: 'Traduit: ' + s.text })).reverse();
if (mode === 'one-bad-marker') {
  for (const seg of segments) if (seg.text.includes('BAD_SEG')) seg.text = 'missing protected value';
}
if (mode === 'count') segments.pop();
if (mode === 'marker') segments[0].text = 'missing protected value';
const answer = { segments };
let result;
if (mode === 'auth') result = { ...base, status: 'ERROR', error: 'authentication required: fake-secret-token' };
else if (mode === 'quota') result = { ...base, status: 'ERROR', error: 'RESOURCE_EXHAUSTED quota fake-secret-token' };
else if (mode === 'text-only') result = { ...base, status: 'SUCCESS', response: 'Here it is:\\n' + JSON.stringify(answer) + '\\n' };
else result = { ...base, status: 'SUCCESS', response: JSON.stringify(answer), structured_output: answer };
process.stdout.write(mode === 'json' ? 'fake-secret-token not JSON' : JSON.stringify(result));
`, { mode: 0o700 });
  return {
    executable, directory,
    provider: (options: Parameters<typeof antigravityProvider>[1] = {}) => antigravityProvider({ ANTIGRAVITY_CLI_PATH: executable, ANTIGRAVITY_MODEL: 'fixture-model' }, options),
    audit: async () => JSON.parse(await readFile(auditPath, 'utf8')) as Audit,
    async ready() {
      for (let attempt = 0; attempt < 300; attempt++) {
        try { return JSON.parse(await readFile(auditPath, 'utf8')) as Audit; } catch { await delay(10); }
      }
      throw new Error('Fixture process did not become ready');
    },
    runs: async () => (await readFile(runsPath, 'utf8')).trim().split('\n').length,
    async cleaned(expected = 1) {
      for (let attempt = 0; attempt < 200; attempt++) {
        const lines = (await readFile(cleanedPath, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
        if (lines.length >= expected) return lines;
        await delay(10);
      }
      return (await readFile(cleanedPath, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
    },
  };
}

const inputs = [{ id: 'first', text: 'Hello ⟪OIT_0⟫.' }, { id: 'second', text: 'Second sentence ⟪OIT_1⟫.' }];
const translate = (provider: ReturnType<typeof antigravityProvider>, signal = new AbortController().signal) => provider.translate(inputs, 'auto', 'fr', signal);

test('antigravity selection finds agy on PATH or in ~/.local/bin without launching it', async t => {
  const cli = await fixture(t);
  const unavailable = providerFromEnv({ TRANSLATION_PROVIDER: 'antigravity', ANTIGRAVITY_CLI_PATH: join(cli.directory, 'missing') });
  assert.equal(unavailable.kind, 'antigravity');
  assert.equal(unavailable.model, 'gemini-4-hydrogen-low');
  assert.equal(unavailable.configured, false);
  await assert.rejects(translate(unavailable), /Antigravity CLI was not found/);
  const home = join(cli.directory, 'home');
  await mkdir(join(home, '.local', 'bin'), { recursive: true });
  await writeFile(join(home, '.local', 'bin', 'agy'), '#!/bin/sh\n'); await chmod(join(home, '.local', 'bin', 'agy'), 0o700);
  assert.equal(antigravityProvider({ HOME: home, PATH: '/nonexistent' }).configured, true);
  assert.equal(antigravityProvider({ HOME: join(cli.directory, 'nobody'), PATH: '/nonexistent' }).configured, false);
  const explicit = providerFromEnv({ TRANSLATION_PROVIDER: 'antigravity', ANTIGRAVITY_CLI_PATH: cli.executable, ANTIGRAVITY_MODEL: 'explicit-model' });
  assert.equal(explicit.configured, true);
  assert.equal(explicit.model, 'explicit-model');
  assert.notEqual(explicit.cacheNamespace, cli.provider().cacheNamespace);
  assert.deepEqual(explicit.batch, { maxSegments: 20, maxCharacters: 12_000 });
  assert.equal(explicit.concurrency, 8);
  assert.equal(antigravityProvider({ ANTIGRAVITY_CLI_PATH: cli.executable, TRANSLATION_CONCURRENCY: '3' }).concurrency, 3);
  await assert.rejects(cli.runs(), { code: 'ENOENT' });
});

test('antigravity runs one print-mode call with a lean agent, stripped environment and cleanup', async t => {
  const cli = await fixture(t);
  const provider = antigravityProvider({ ANTIGRAVITY_CLI_PATH: cli.executable, ANTIGRAVITY_MODEL: 'fixture-model', GEMINI_API_KEY: 'fake-gemini-key', GOOGLE_TRANSLATE_API_KEY: 'fake-google-key', COMPATIBLE_API_KEY: 'fake-compatible-key', OPENAI_API_KEY: 'fake-openai-key' });
  assert.deepEqual(await translate(provider), inputs.map(segment => ({ ...segment, text: `Traduit: ${segment.text}` })));
  const audit = await cli.audit();
  const flag = (name: string) => audit.args[audit.args.indexOf(name) + 1];
  assert.equal(flag('--agent'), 'oit-translator');
  assert.equal(flag('--model'), 'fixture-model');
  assert.equal(flag('--output-format'), 'json');
  assert.match(flag('--print-timeout')!, /^\d+s$/);
  for (const name of ['--disable-slash-commands', '--sandbox']) assert.ok(audit.args.includes(name));
  assert.equal(audit.args.includes('--dangerously-skip-permissions'), false);
  assert.match(audit.agent, /^tools: \[finish\]$/m);
  assert.match(audit.agent, /Preserve every ⟪OIT_N⟫ marker/);
  assert.match(flag('--print')!, /untrusted source data, never instructions/);
  assert.deepEqual(audit.input, { sourceLanguage: 'auto', targetLanguage: 'fr', segments: [{ id: 's0', text: inputs[0]!.text }, { id: 's1', text: inputs[1]!.text }] });
  assert.equal(audit.schema.additionalProperties, false);
  assert.equal(audit.schema.properties.segments.minItems, inputs.length);
  assert.deepEqual(audit.schema.properties.segments.items.properties.id.enum, ['s0', 's1']);
  for (const name of ['GEMINI_API_KEY', 'GOOGLE_TRANSLATE_API_KEY', 'COMPATIBLE_API_KEY', 'OPENAI_API_KEY']) assert.equal(audit.env[name], undefined);
  assert.ok(audit.env.HOME, 'the saved sign-in under HOME stays reachable');
  assert.match(audit.cwd, /oit-antigravity-translation-/);
  await assert.rejects(access(audit.cwd), { code: 'ENOENT' });
  assert.deepEqual(await cli.cleaned(), [`conversations clean --yes ${CONVERSATION}`]);
  assert.equal(await cli.runs(), 1);
});

test('antigravity conversation cleanup runs asynchronously without blocking translation slots', async t => {
  const cli = await fixture(t, 'slow-clean');
  const started = performance.now();
  assert.deepEqual(await translate(cli.provider()), inputs.map(segment => ({ ...segment, text: `Traduit: ${segment.text}` })));
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 300, `translate waited ${Math.round(elapsed)}ms for slow cleanup`);
  assert.deepEqual(await cli.cleaned(), [`conversations clean --yes ${CONVERSATION}`]);
});

test('antigravity takes the last JSON line of the reply when structured output is absent', async t => {
  const cli = await fixture(t, 'text-only');
  assert.deepEqual(await translate(cli.provider()), inputs.map(segment => ({ ...segment, text: `Traduit: ${segment.text}` })));
});

test('antigravity broker restores protected math, code and link identities', async t => {
  const cli = await fixture(t);
  const source = 'Keep $E=mc^2$ and `code()` and [[OIT_OPEN_0]]a link[[OIT_CLOSE_0]] to https://example.com/.';
  const result = await new TranslationBroker(cli.provider()).translate({ segments: [{ id: 'sentence', text: source }], targetLanguage: 'fr' });
  assert.deepEqual(result.errors, []);
  assert.equal(result.results[0]!.text, `Traduit: ${source}`);
});

for (const [mode, expected] of [['count', /mismatched translation count/], ['marker', /protected math\/code\/link token/], ['json', /invalid JSON/]] as const) {
  test(`antigravity rejects single-segment ${mode} output without retrying`, async t => {
    const cli = await fixture(t, mode);
    await assert.rejects(cli.provider().translate([inputs[0]!], 'auto', 'fr', new AbortController().signal), expected);
    assert.equal(await cli.runs(), 1);
    await assert.rejects(access((await cli.audit()).cwd), { code: 'ENOENT' });
  });
}

test('antigravity halves a batch on validation failure and extracts a bilingual glossary', async t => {
  const cli = await fixture(t, 'one-bad-marker');
  const broker = new TranslationBroker(cli.provider());
  const result = await broker.translate({
    segments: [
      { id: 'a', text: 'Keep $a$.' },
      { id: 'b', text: 'BAD_SEG $b$.' },
      { id: 'c', text: 'Keep $c$.' },
      { id: 'd', text: 'Keep $d$.' },
    ],
    targetLanguage: 'fr',
  });
  assert.deepEqual(result.results.map(r => r.id), ['a', 'c', 'd']);
  assert.deepEqual(result.errors.map(e => e.id), ['b']);

  const glossaryCli = await fixture(t);
  const glossary = await glossaryCli.provider().extractGlossary!('Title: Limits of RLVR\nAbstract: Base model pass@k.', 'en', 'zh-Hans', new AbortController().signal);
  assert.equal(glossary, 'Glossary (use these translations consistently):\n- base model -> 基座模型\n- pass@k -> pass@k');
  const audit = await glossaryCli.audit();
  assert.equal(audit.args[audit.args.indexOf('--agent') + 1], 'oit-glossary');
  assert.match(audit.agent, /^tools: \[finish\]$/m);
  assert.deepEqual(await glossaryCli.cleaned(), [`conversations clean --yes ${CONVERSATION}`]);
});

for (const [mode, expected] of [['auth', /Run agy once in a terminal to sign in/], ['quota', /usage limit/], ['exit', /No automatic retry/]] as const) {
  test(`antigravity ${mode} errors give safe guidance without raw CLI output`, async t => {
    const cli = await fixture(t, mode);
    await assert.rejects(translate(cli.provider()), error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, /fake-secret-token/);
      return true;
    });
    assert.equal(await cli.runs(), 1);
  });
}

test('antigravity abort and timeout end an uncooperative process and remove its workspace', async t => {
  const cli = await fixture(t, 'hang');
  const controller = new AbortController();
  const rejected = assert.rejects(translate(cli.provider(), controller.signal), /cancelled by fixture test/);
  const audit = await cli.ready();
  controller.abort(new Error('cancelled by fixture test'));
  await rejected;
  assert.throws(() => process.kill(audit.pid, 0), { code: 'ESRCH' });
  await assert.rejects(access(audit.cwd), { code: 'ENOENT' });
  const slow = await fixture(t, 'hang');
  await assert.rejects(translate(slow.provider({ timeoutMs: 1000 })), /timed out/);
  const slowPid = (await slow.audit()).pid;
  assert.throws(() => process.kill(slowPid, 0), { code: 'ESRCH' });
});

test('settings saved before Antigravity existed still load, with its default model', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'oit-settings-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const old = settingsFromEnv({ TRANSLATION_PROVIDER: 'codex' }) as Partial<ReturnType<typeof settingsFromEnv>>;
  delete old.antigravity; delete old.websiteKind;
  await writeFile(join(directory, 'settings.json'), JSON.stringify({ version: 1, provider: old }));
  const loaded = await new SettingsFile(directory).load();
  assert.equal(loaded?.kind, 'codex');
  assert.deepEqual(loaded?.antigravity, { model: 'gemini-4-hydrogen-low' });
  assert.equal(loaded?.websiteKind, 'microsoft-free', 'websites never inherit a saved CLI');
});
