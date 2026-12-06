import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { buildAgentPrompt } from '@oit/agent-prompts';

const bundle = (await build({ entryPoints: [fileURLToPath(new URL('../src/popup.ts', import.meta.url))], bundle: true, write: false, platform: 'browser', format: 'iife' })).outputFiles[0]!.text;
const html = (await readFile(new URL('../public/popup.html', import.meta.url), 'utf8')).replace(/<script[^>]*><\/script>/, '');
const ready = { ok: true, provider: { configured: true, kind: 'ollama', model: 'qwen' } };

interface Options { reachedBefore?: boolean; online?: boolean; uiLanguage?: string; clipboard?: 'ok' | 'denied' }

function popup(t: TestContext, options: Options = {}) {
  const dom = new JSDOM(html, { url: 'chrome-extension://test/popup.html', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const state = { online: options.online ?? false, healthChecks: 0 };
  const copied: string[] = [];
  const local: Record<string, unknown> = options.reachedBefore ? { serviceReachedAt: 1 } : {};
  Object.defineProperty(dom.window.navigator, 'clipboard', { value: { async writeText(text: string) { if (options.clipboard === 'denied') throw new Error('denied'); copied.push(text); } } });
  Object.assign(dom.window, { chrome: {
    i18n: { getUILanguage: () => options.uiLanguage ?? 'en-US' },
    storage: { local: { async get(key: string) { return key in local ? { [key]: local[key] } : {}; }, async set(items: Record<string, unknown>) { Object.assign(local, items); } } },
    tabs: { async query() { return [{ id: 7 }]; }, async sendMessage() { return undefined; } },
    runtime: {
      openOptionsPage() {},
      async sendMessage(message: { type: string }) {
        if (message.type === 'oit:health') { state.healthChecks++; return state.online ? ready : { error: 'The translation service is offline or not responding.' }; }
        if (message.type === 'oit:settings') return { backendUrl: 'http://127.0.0.1:8787', readerUrl: 'http://127.0.0.1:8787', targetLanguage: 'zh-Hans', sourceLanguage: 'auto', theme: 'subtle' };
        if (message.type === 'oit:tab-status') return { state: 'idle', total: 0, translated: 0, failed: 0, pending: 0 };
        return { ok: true };
      },
    },
  } });
  dom.window.eval(bundle);
  const document = dom.window.document;
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const until = async (condition: () => boolean) => {
    for (let i = 0; i < 200 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(condition(), 'condition was not met in time');
  };
  const visible = (id: string) => { for (let node: HTMLElement | null = $(id); node; node = node.parentElement) if (node.hidden) return false; return true; };
  return { dom, document, $, until, visible, state, copied, local };
}

test('set up before but stopped: start command and Retry, agent setup collapsed', async t => {
  const { $, until, visible } = popup(t, { reachedBefore: true });
  await until(() => !$('service-stopped').hidden);
  assert.equal($('connection').textContent, "Local service isn't running (127.0.0.1:8787)");
  assert.equal($('start-command').textContent, 'npm start');
  assert.ok(visible('retry'));
  // The agent prompt is still there, but inside a closed "Set it up" disclosure.
  assert.equal($('agent-help').parentElement, $('setup-again'));
  assert.equal($<HTMLDetailsElement>('setup-again').open, false);
  assert.ok(visible('copy-agent'));
  assert.equal($<HTMLButtonElement>('translate').disabled, true);
});

test('never set up: the agent setup flow stays the main action', async t => {
  const { $, until, visible, state } = popup(t);
  await until(() => state.healthChecks > 0 && !$('agent-help').hidden);
  assert.equal($('connection').textContent, 'Translation service offline · Use Copy for your agent below');
  assert.equal($('service-stopped').hidden, true);
  assert.notEqual($('agent-help').parentElement, $('setup-again'));
  assert.ok(visible('copy-agent'));
});

test('Retry reports a still-stopped service, then switches to the normal popup once it answers', async t => {
  const { $, until, visible, state } = popup(t, { reachedBefore: true });
  await until(() => !$('service-stopped').hidden);
  $('retry').click();
  await until(() => $('stopped-status').textContent !== '');
  assert.equal($('stopped-status').textContent, 'Still not reachable at 127.0.0.1:8787. Start the service, then retry.');
  assert.equal($<HTMLButtonElement>('retry').disabled, false);
  state.online = true;
  $('retry').click();
  await until(() => $('connection').classList.contains('ok'));
  assert.equal($('connection').textContent, 'ollama · qwen');
  assert.equal($('service-stopped').hidden, true);
  assert.equal(visible('agent-help'), false);
  // Back in its usual place should the service need setup again later.
  assert.notEqual($('agent-help').parentElement, $('setup-again'));
  assert.equal($<HTMLButtonElement>('translate').disabled, false);
});

test('copy buttons copy the start command and the agent setup request', async t => {
  const { $, until, copied } = popup(t, { reachedBefore: true });
  await until(() => !$('service-stopped').hidden);
  $('copy-start').click();
  await until(() => $('copy-start').textContent === 'Copied');
  assert.deepEqual(copied, ['npm start']);
  assert.equal($('stopped-status').textContent, 'Copied. Run it in a terminal in the project folder, then retry.');
  $('copy-agent').click();
  await until(() => copied.length === 2);
  assert.equal(copied[1], buildAgentPrompt({ kind: 'website', locale: 'en' }));
});

test('a denied clipboard selects the start command instead', async t => {
  const { dom, $, until } = popup(t, { reachedBefore: true, clipboard: 'denied' });
  await until(() => !$('service-stopped').hidden);
  $('copy-start').click();
  await until(() => $('stopped-status').textContent === 'Select the command and copy it.');
  assert.equal(dom.window.getSelection()?.toString(), 'npm start');
});

test('a Chinese browser gets Chinese popup text and a Chinese agent request', async t => {
  const { document, $, until, copied } = popup(t, { reachedBefore: true, uiLanguage: 'zh-CN' });
  await until(() => !$('service-stopped').hidden);
  assert.equal(document.documentElement.lang, 'zh-CN');
  assert.equal($('connection').textContent, '本地服务未运行（127.0.0.1:8787）');
  assert.equal($('retry').textContent, '重新连接');
  assert.equal($('translate').textContent, '翻译此页面');
  $('copy-agent').click();
  await until(() => copied.length === 1);
  assert.equal(copied[0], buildAgentPrompt({ kind: 'website', locale: 'zh' }));
});
