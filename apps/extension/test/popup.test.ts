import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const bundle = (await build({ entryPoints: [fileURLToPath(new URL('../src/popup.ts', import.meta.url))], bundle: true, write: false, platform: 'browser', format: 'iife' })).outputFiles[0]!.text;
const html = (await readFile(new URL('../public/popup.html', import.meta.url), 'utf8')).replace(/<script[^>]*><\/script>/, '');
const ready = { ok: true, provider: { configured: true, kind: 'compatible', model: 'deepseek-flash' } };
const guide = 'https://github.com/Syndr0/open-immersive-translator/blob/main/docs/setup.md';

interface Options { reachedBefore?: boolean; online?: boolean; uiLanguage?: string; clipboard?: 'ok' | 'denied'; storedLanguage?: 'en' | 'zh' }

function popup(t: TestContext, options: Options = {}) {
  const dom = new JSDOM(html, { url: 'chrome-extension://test/popup.html', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const state = { online: options.online ?? false, healthChecks: 0, kind: 'compatible', model: 'deepseek-flash', switches: [] as unknown[] };
  const copied: string[] = [];
  const local: Record<string, unknown> = { ...(options.reachedBefore ? { serviceReachedAt: 1 } : {}), ...(options.storedLanguage ? { interfaceLanguage: options.storedLanguage } : {}) };
  Object.defineProperty(dom.window.navigator, 'clipboard', { value: { async writeText(text: string) { if (options.clipboard === 'denied') throw new Error('denied'); copied.push(text); } } });
  Object.assign(dom.window, { chrome: {
    i18n: { getUILanguage: () => options.uiLanguage ?? 'en-US' },
    storage: { local: { async get(key: string) { return key in local ? { [key]: local[key] } : {}; }, async set(items: Record<string, unknown>) { Object.assign(local, items); } } },
    tabs: { async query() { return [{ id: 7 }]; }, async sendMessage() { return undefined; } },
    runtime: {
      openOptionsPage() {},
      async sendMessage(message: { type: string }) {
        if (message.type === 'oit:health') { state.healthChecks++; return state.online ? { ...ready, provider: { ...ready.provider, kind: state.kind, model: state.model } } : { error: 'The translation service is offline or not responding.' }; }
        const choices = () => ({ active: { kind: state.kind, model: state.model, configured: true }, models: state.kind === 'compatible' ? ['deepseek-flash', 'deepseek-v4-pro'] : [],
          services: [{ kind: 'microsoft-free', model: '', configured: true }, { kind: 'compatible:api-2', name: 'Backup API', model: '', configured: false }, { kind: 'compatible', model: 'deepseek-flash', configured: true }] });
        if (message.type === 'oit:services') return choices();
        if (message.type === 'oit:switch-service') {
          const { kind, model } = message as unknown as { kind: string; model?: string };
          state.switches.push(model === undefined ? { kind } : { kind, model });
          state.kind = kind; state.model = model ?? (kind === 'compatible' ? 'deepseek-flash' : '');
          return choices();
        }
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
  assert.equal($('connection').querySelector('strong')?.textContent, 'OpenAI-compatible API');
  assert.equal($('connection').querySelector('small')?.textContent, 'deepseek-flash');
  assert.equal($<HTMLButtonElement>('service').disabled, false);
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

test('the service row switches between set-up services and the models the active one lists', async t => {
  const { document, $, until, state } = popup(t, { online: true });
  await until(() => $('connection').classList.contains('ok'));
  assert.ok(document.querySelector('#service .switch-icon'));
  $('service').click();
  await until(() => document.querySelectorAll('#service-menu .menu-item').length > 0);
  assert.equal($('service').getAttribute('aria-expanded'), 'true');
  const labels = [...document.querySelectorAll('#service-menu .menu-item')].map(item => item.querySelector('.menu-label > span')?.textContent);
  assert.deepEqual(labels, ['Microsoft Translator (free)', 'Backup API', 'OpenAI-compatible API', 'deepseek-flash', 'deepseek-v4-pro']);
  // An unconfigured service is marked as not configured and cannot be chosen.
  const backup = document.querySelectorAll<HTMLButtonElement>('#service-menu .menu-item')[1]!;
  assert.equal(backup.textContent, 'Backup APINot configured');
  assert.equal(backup.disabled, true);
  assert.equal(document.activeElement, document.querySelector('#service-menu .menu-item'));
  assert.deepEqual([...document.querySelectorAll('#service-menu [aria-checked="true"]')].map(item => item.textContent), ['OpenAI-compatible APIdeepseek-flash', 'deepseek-flash']);
  (document.querySelectorAll('#service-menu .menu-item')[4] as HTMLButtonElement).click();
  await until(() => $('service-menu').hidden && $('connection').querySelector('small')?.textContent === 'deepseek-v4-pro');
  $('service').click();
  await until(() => document.querySelectorAll('#service-menu .menu-item').length > 0);
  (document.querySelectorAll('#service-menu .menu-item')[0] as HTMLButtonElement).click();
  await until(() => $('connection').querySelector('strong')?.textContent === 'Microsoft Translator (free)');
  assert.deepEqual(state.switches, [{ kind: 'compatible', model: 'deepseek-v4-pro' }, { kind: 'microsoft-free' }]);
});

test('the service row cannot be opened while the local service is unreachable', async t => {
  const { $, until } = popup(t, { reachedBefore: true });
  await until(() => !$('service-offline').hidden);
  assert.equal($<HTMLButtonElement>('service').disabled, true);
});

test('the 中/EN switch changes the popup language at once and remembers it', async t => {
  const { document, $, until, local } = popup(t, { online: true });
  await until(() => $('connection').classList.contains('ok'));
  assert.equal($('ui-language').getAttribute('aria-checked'), 'false');
  assert.equal($('ui-language-knob').textContent, 'EN');
  $('ui-language').click();
  assert.equal($('translate').textContent, '翻译此页面');
  assert.equal($('restore').textContent, '显示原文');
  assert.equal(document.querySelector('h1')?.textContent, '沉浸式翻译');
  assert.equal($('connection').querySelector('strong')?.textContent, 'OpenAI 兼容接口');
  assert.equal($('ui-language').getAttribute('aria-checked'), 'true');
  assert.equal($('ui-language-knob').textContent, '中');
  assert.equal($('ui-language').getAttribute('aria-label'), '中文界面');
  assert.equal(document.documentElement.lang, 'zh-CN');
  await until(() => local.interfaceLanguage === 'zh');
  $('ui-language').click();
  assert.equal($('translate').textContent, 'Translate this page');
  assert.equal($('ui-language-knob').textContent, 'EN');
  assert.equal(document.querySelector('h1')?.textContent, 'Open Immersive Translator');
  await until(() => local.interfaceLanguage === 'en');
});

test("a saved popup language wins over Chrome's language", async t => {
  const { $, until } = popup(t, { online: true, uiLanguage: 'zh-CN', storedLanguage: 'en' });
  await until(() => $('translate').textContent === 'Translate this page');
  assert.equal($('ui-language').getAttribute('aria-checked'), 'false');
  await until(() => $('connection').querySelector('strong')?.textContent === 'OpenAI-compatible API');
});
