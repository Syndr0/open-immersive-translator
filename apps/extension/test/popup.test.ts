import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const bundle = (await build({ entryPoints: [fileURLToPath(new URL('../src/popup.ts', import.meta.url))], bundle: true, write: false, platform: 'browser', format: 'iife' })).outputFiles[0]!.text;
const html = (await readFile(new URL('../public/popup.html', import.meta.url), 'utf8')).replace(/<script[^>]*><\/script>/, '');
const ready = { ok: true, provider: { configured: true, kind: 'ollama', model: 'qwen' } };
const guide = 'https://github.com/Syndr0/open-immersive-translator/blob/main/docs/setup.md';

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

test('set up before but stopped: start command and Retry, no setup guide', async t => {
  const { document, $, until, visible } = popup(t, { reachedBefore: true });
  await until(() => !$('service-offline').hidden);
  assert.equal($('connection').textContent, "Local service isn't running (127.0.0.1:8787)");
  assert.equal($('start-command').textContent, 'npm start');
  assert.ok(visible('retry'));
  assert.equal(visible('setup-guide'), false);
  assert.equal($<HTMLButtonElement>('translate').disabled, true);
  // Nothing in the popup offers an agent request any more.
  assert.equal(document.querySelector('#copy-agent, #agent-help, textarea'), null);
});

test('never set up: start command and Retry, plus the setup guide', async t => {
  const { $, until, visible, state } = popup(t);
  await until(() => state.healthChecks > 0 && !$('service-offline').hidden);
  assert.equal($('connection').textContent, "Can't reach the local service (127.0.0.1:8787)");
  assert.ok(visible('retry'));
  assert.ok(visible('setup-guide'));
  assert.equal($<HTMLAnchorElement>('setup-guide').href, guide);
  assert.equal($<HTMLAnchorElement>('setup-guide').target, '_blank');
});

test('Retry reports a still-stopped service, then switches to the normal popup once it answers', async t => {
  const { $, until, state } = popup(t, { reachedBefore: true });
  await until(() => !$('service-offline').hidden);
  $('retry').click();
  await until(() => $('stopped-status').textContent !== '');
  assert.equal($('stopped-status').textContent, 'Still not reachable at 127.0.0.1:8787. Start the service, then retry.');
  assert.equal($<HTMLButtonElement>('retry').disabled, false);
  state.online = true;
  $('retry').click();
  await until(() => $('connection').classList.contains('ok'));
  assert.equal($('connection').textContent, 'ollama · qwen');
  assert.equal($('service-offline').hidden, true);
  assert.equal($<HTMLButtonElement>('translate').disabled, false);
});

test('Retry works the same on a first run', async t => {
  const { $, until, state } = popup(t);
  await until(() => !$('service-offline').hidden);
  state.online = true;
  $('retry').click();
  await until(() => $('connection').classList.contains('ok'));
  assert.equal($('service-offline').hidden, true);
});

test('the copy button copies the start command', async t => {
  const { $, until, copied } = popup(t, { reachedBefore: true });
  await until(() => !$('service-offline').hidden);
  $('copy-start').click();
  await until(() => $('copy-start').textContent === 'Copied');
  assert.deepEqual(copied, ['npm start']);
  assert.equal($('stopped-status').textContent, 'Copied. Run it in a terminal in the project folder, then retry.');
});

test('a denied clipboard selects the start command instead', async t => {
  const { dom, $, until } = popup(t, { reachedBefore: true, clipboard: 'denied' });
  await until(() => !$('service-offline').hidden);
  $('copy-start').click();
  await until(() => $('stopped-status').textContent === 'Select the command and copy it.');
  assert.equal(dom.window.getSelection()?.toString(), 'npm start');
});

test('a Chinese browser gets Chinese popup text', async t => {
  const { document, $, until } = popup(t, { uiLanguage: 'zh-CN' });
  await until(() => !$('service-offline').hidden);
  assert.equal(document.documentElement.lang, 'zh-CN');
  assert.equal($('connection').textContent, '无法连接本地服务（127.0.0.1:8787）');
  assert.equal($('setup-guide').textContent, '第一次使用？查看安装指南 ↗');
  assert.equal($('retry').textContent, '重新连接');
  assert.equal($('translate').textContent, '翻译此页面');
});
