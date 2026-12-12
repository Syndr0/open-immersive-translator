import { expect, test, type Page } from '@playwright/test';
import { openSettings } from './settings';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

type Active = { kind: string; name?: string; model: string; configured: boolean };
/** Shows the app as if the server ran this service, without contacting a real provider. */
async function pretendService(page: Page, active: Active, compatible: { baseUrl?: string; model?: string; hasApiKey?: boolean } = {}) {
  await page.route('**/api/health', route => route.fulfill({ json: { ok: true, version: '0.1.0', provider: active } }));
  await page.route('**/api/settings', route => route.fulfill({ json: { active, source: 'environment', provider: {
    kind: active.kind,
    compatible: { baseUrl: compatible.baseUrl ?? '', model: compatible.model ?? '', hasApiKey: !!compatible.hasApiKey },
    apis: compatible.baseUrl || compatible.model || compatible.hasApiKey
      ? [{ id: 'default', kind: 'compatible', name: active.name ?? '', baseUrl: compatible.baseUrl ?? '', model: compatible.model ?? '', hasApiKey: !!compatible.hasApiKey }]
      : [],
    codex: { model: active.kind === 'codex' ? active.model : 'gpt-6.1-terra' }, antigravity: { model: 'gemini-4-hydrogen-low' },
  } } }));
}

test.afterEach(async ({ request }) => { await request.delete('/api/settings/provider'); });

test('services are listed in both interface languages with the active one selected', async ({ page }) => {
  await pretendService(page, { kind: 'compatible', model: 'deepseek-flash', configured: true }, { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash', hasApiKey: true });
  await page.goto('/');
  await expect(page.locator('.provider-card')).toContainText('OpenAI-compatible API');
  await page.locator('.provider-card').click();
  await page.getByRole('menuitem', { name: /Translation settings|翻译设置/ }).click();
  let dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Translation service' })).toBeVisible();
  await expect(dialog.getByRole('radio')).toHaveCount(4);
  await expect(dialog.getByRole('radio', { name: /OpenAI-compatible API/ })).toBeChecked();
  await expect(dialog).toContainText('Any OpenAI-compatible chat API.');
  await expect(dialog.getByRole('link', { name: 'DeepSeek API keys' })).toHaveAttribute('href', 'https://platform.deepseek.com/api_keys');
  // A saved key is never sent back to the page; the field only says one exists.
  const key = dialog.getByLabel('API key');
  await expect(key).toHaveAttribute('type', 'password');
  await expect(key).toHaveValue('');
  await expect(key).toHaveAttribute('placeholder', 'Saved. Leave blank to keep it.');
  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();

  await openSettings(page);
  await page.getByTestId('ui-language').click();
  await expect(page.locator('.provider-card')).toContainText('OpenAI 兼容接口');
  await page.locator('.provider-card').click();
  await page.getByRole('menuitem', { name: /Translation settings|翻译设置/ }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: '翻译服务' })).toBeVisible();
  await expect(dialog.getByRole('radio', { name: /OpenAI 兼容接口/ })).toBeChecked();
  await expect(dialog.getByRole('link', { name: '获取 DeepSeek API 密钥' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  const save = dialog.getByRole('button', { name: '保存', exact: true });
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeInViewport();
});

test('an unconfigured compatible API leaves document import available and translation disabled', async ({ page }) => {
  await pretendService(page, { kind: 'compatible', model: '', configured: false });
  await page.goto('/');
  await page.getByLabel('Import document', { exact: true }).setInputFiles({
    name: 'provider-setup.md', mimeType: 'text/markdown',
    buffer: Buffer.from('# Provider setup\n\nThis source remains readable before a translation provider is configured.\n'),
  });
  await expect(page.getByRole('heading', { name: 'provider-setup.md' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Translate document', exact: true })).toBeDisabled();
  await expect(page.locator('.source-content')).toContainText(['Provider setup', 'This source remains readable']);
  await page.locator('.provider-card').click();
  await page.getByRole('menuitem', { name: /Translation settings|翻译设置/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('status').first()).toHaveText('This service is not fully set up yet.');
  await expect(dialog.getByLabel('API key')).toHaveAttribute('placeholder', '');
});

test('the free Microsoft service explains itself next to a configured Codex service', async ({ page }) => {
  await pretendService(page, { kind: 'codex', model: 'gpt-6.1-sol', configured: true });
  await page.goto('/');
  await expect(page.locator('.provider-card')).toContainText('Codex CLI');
  await expect(page.locator('.provider-card')).toContainText('gpt-6.1-sol');
  await page.locator('.provider-card').click();
  await page.getByRole('menuitem', { name: /Translation settings|翻译设置/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('radio', { name: /Codex CLI/ })).toBeChecked();
  await expect(dialog.getByLabel('Model', { exact: true })).toHaveValue('gpt-6.1-sol');
  await expect(dialog).toContainText('Uses the Codex CLI already signed in on this computer.');
  await dialog.getByRole('radio', { name: /Microsoft Translator \(free\)/ }).check();
  await expect(dialog).toContainText('No key needed. Fast, and works everywhere.');
  await expect(dialog.locator('.field')).toHaveCount(0);

  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await openSettings(page);
  await page.getByTestId('ui-language').click();
  await expect(page.locator('.provider-card')).toContainText('Codex CLI');
  await page.locator('.provider-card').click();
  await page.getByRole('menuitem', { name: /Translation settings|翻译设置/ }).click();
  await page.getByRole('dialog').getByRole('radio', { name: /微软翻译（免费）/ }).check();
  await expect(page.getByRole('dialog')).toContainText('各地都能使用');
});

test('switching service in the app takes effect at once, survives a reload, and hides the key', async ({ page }) => {
  // A stand-in OpenAI-compatible service that records the credentials sent with translations.
  const authorizations: Array<string | undefined> = [];
  const service = createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      response.setHeader('Content-Type', 'application/json');
      // The model list is requested as soon as the address is typed, before any key exists.
      if (request.url === '/v1/models') { response.end(JSON.stringify({ data: [{ id: 'paper-model' }] })); return; }
      authorizations.push(request.headers.authorization);
      // The request ends with a compact indexed map {"0":"text",...}; any lines before it are context.
      const content = JSON.parse(body).messages[1].content as string;
      const input = JSON.parse(content.slice(content.lastIndexOf('\n') + 1)) as Record<string, string>;
      const output = Object.fromEntries(Object.entries(input).map(([index, text]) => [index, `[Stand-in] ${text}`]));
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(output) } }] }));
    });
  });
  await new Promise<void>(resolve => service.listen(0, '127.0.0.1', resolve));
  const settingsBodies: string[] = [];
  page.on('response', async response => { if (new URL(response.url()).pathname.startsWith('/api/settings')) settingsBodies.push(await response.text().catch(() => '')); });
  try {
    await page.goto('/');
    await expect(page.getByText('Demo mode is active.')).toBeVisible();
    await page.locator('.provider-card').click();
    await page.getByRole('menuitem', { name: /Translation settings|翻译设置/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('radio', { checked: true })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    await dialog.getByRole('radio', { name: /OpenAI-compatible API/ }).check();
    await dialog.getByRole('button', { name: 'DeepSeek', exact: true }).click();
    await expect(dialog.getByLabel('Name (optional)')).toHaveValue('DeepSeek');
    await expect(dialog.getByLabel('Server URL')).toHaveValue('https://api.deepseek.com/v1');
    await expect(dialog.getByLabel('Model', { exact: true })).toHaveValue('deepseek-flash');
    await dialog.getByLabel('Server URL').fill(`http://127.0.0.1:${(service.address() as AddressInfo).port}/v1`);
    await expect(dialog.getByLabel('Name (optional)')).toHaveValue('');
    await dialog.getByLabel('API key').fill('e2e-dummy-key');
    await expect(dialog.locator('datalist option')).toHaveCount(1);
    await dialog.getByRole('button', { name: 'paper-model', exact: true }).click();
    await expect(dialog.getByLabel('Model', { exact: true })).toHaveValue('paper-model');

    await dialog.getByRole('button', { name: 'Test', exact: true }).click();
    await expect(dialog.locator('.service-status')).toHaveText('Works: [Stand-in] Open tools make research reproducible.');
    await expect(page.getByText('Demo mode is active.')).toBeVisible();

    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog.locator('.service-status')).toHaveText('Saved. New translations use this service.');
    await expect(page.getByText('Demo mode is active.')).toHaveCount(0);
    await expect(page.locator('.provider-card')).toContainText('OpenAI-compatible API');
    await expect(page.locator('.provider-card')).toContainText('paper-model');
    await expect(dialog.getByLabel('API key')).toHaveValue('');
    await expect(dialog.getByLabel('API key')).toHaveAttribute('placeholder', 'Saved. Leave blank to keep it.');
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();

    await page.getByLabel('Import document', { exact: true }).setInputFiles({
      name: 'switch-service.md', mimeType: 'text/markdown', buffer: Buffer.from('# Switching\n\nTranslated by the selected service.\n'),
    });
    await page.getByRole('button', { name: 'Translate document', exact: true }).click();
    await expect(page.locator('.translated-content')).toHaveText(['[Stand-in] Switching', '[Stand-in] Translated by the selected service.']);
    expect(authorizations.length).toBeGreaterThanOrEqual(2);
    expect(authorizations.every(value => value === 'Bearer e2e-dummy-key')).toBe(true);

    await page.reload();
    await expect(page.locator('.provider-card')).toContainText('OpenAI-compatible API');
    await page.locator('.provider-card').click();
    await page.getByRole('menuitem', { name: /Translation settings|翻译设置/ }).click();
    await expect(page.getByRole('dialog').getByRole('radio', { name: /OpenAI-compatible API/ })).toBeChecked();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove key', exact: true }).click();
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Remove key', exact: true })).toHaveCount(0);
    expect(settingsBodies.length).toBeGreaterThan(3);
    expect(settingsBodies.some(body => body.includes('e2e-dummy-key'))).toBe(false);
    expect(await page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage))).not.toContain('e2e-dummy-key');
  } finally { await new Promise<void>(resolve => service.close(() => resolve())); }
});

test('the sidebar menu switches to another service that is set up, without opening settings', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.status-dot')).toHaveCount(0);
  await page.locator('.provider-card').click();
  const menu = page.getByRole('menu');
  // Services that are not set up are listed but cannot be chosen.
  const compatible = menu.getByRole('menuitemradio', { name: /OpenAI-compatible API/ });
  await expect(compatible).toContainText('Not configured');
  await expect(compatible).toBeDisabled();
  await menu.getByRole('menuitemradio', { name: /Microsoft Translator \(free\)/ }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.provider-card')).toContainText('Microsoft Translator (free)');
  await expect(page.getByText('Demo mode is active.')).toHaveCount(0);
});

test('multiple named APIs can be added, switched from the sidebar, and deleted', async ({ page }) => {
  const makeStandIn = async (prefix: string, model: string) => {
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', chunk => { body += chunk; });
      request.on('end', () => {
        response.setHeader('Content-Type', 'application/json');
        if (request.url === '/v1/models') { response.end(JSON.stringify({ data: [{ id: model }] })); return; }
        const content = JSON.parse(body).messages[1].content as string;
        const input = JSON.parse(content.slice(content.lastIndexOf('\n') + 1)) as Record<string, string>;
        const output = Object.fromEntries(Object.entries(input).map(([index, text]) => [index, `${prefix}${text}`]));
        response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(output) } }] }));
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return { server, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
  };
  const first = await makeStandIn('A:', 'alpha-model');
  const second = await makeStandIn('B:', 'beta-model');
  try {
    await page.goto('/');
    await page.locator('.provider-card').click();
    await page.getByRole('menuitem', { name: /Translation settings|翻译设置/ }).click();
    const dialog = page.getByRole('dialog');

    await dialog.getByRole('radio', { name: /OpenAI-compatible API/ }).check();
    await dialog.getByLabel('Name (optional)').fill('Alpha API');
    await dialog.getByLabel('Server URL').fill(first.baseUrl);
    await dialog.getByLabel('API key').fill('alpha-key');
    await dialog.getByLabel('Model', { exact: true }).fill('alpha-model');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog.locator('.service-status')).toHaveText('Saved. New translations use this service.');
    await expect(page.locator('.provider-card')).toContainText('Alpha API');

    await dialog.getByRole('button', { name: 'Add API', exact: true }).click();
    await dialog.getByLabel('Name (optional)').fill('Beta API');
    await dialog.getByLabel('Server URL').fill(second.baseUrl);
    await dialog.getByLabel('API key').fill('beta-key');
    await dialog.getByLabel('Model', { exact: true }).fill('beta-model');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog.locator('.service-status')).toHaveText('Saved. New translations use this service.');
    await expect(page.locator('.provider-card')).toContainText('Beta API');
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();

    // Both named APIs appear independently in the sidebar switcher.
    await page.locator('.provider-card').click();
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitemradio', { name: /Alpha API/ })).toBeEnabled();
    await expect(menu.getByRole('menuitemradio', { name: /Beta API/ })).toBeChecked();
    await menu.getByRole('menuitemradio', { name: /Alpha API/ }).click();
    await expect(page.locator('.provider-card')).toContainText('Alpha API');

    // Deleting the active API removes it and falls back cleanly to the remaining one.
    await page.locator('.provider-card').click();
    await page.getByRole('menuitem', { name: /Translation settings|翻译设置/ }).click();
    await expect(dialog.getByRole('radio', { name: /Alpha API/ })).toBeChecked();
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(dialog.locator('.service-status')).toHaveText('API removed.');
    await expect(page.locator('.provider-card')).toContainText('Beta API');
  } finally {
    await new Promise<void>(resolve => first.server.close(() => resolve()));
    await new Promise<void>(resolve => second.server.close(() => resolve()));
  }
});

test('changing server host clears unsaved API key and window focus refreshes external service switches', async ({ page }) => {
  const modelRequests: Array<{ baseUrl?: string; apiKey?: string }> = [];
  let healthKind: Active = { kind: 'demo', model: 'fixture-only', configured: true };
  await page.route('**/api/health', route => route.fulfill({ json: { ok: true, version: '0.1.0', provider: healthKind } }));
  await page.route('**/api/settings/provider/models', async route => {
    const body = route.request().postDataJSON() as { compatible?: { baseUrl?: string; apiKey?: string } };
    modelRequests.push({ baseUrl: body.compatible?.baseUrl, apiKey: body.compatible?.apiKey });
    await route.fulfill({ json: { models: [] } });
  });

  await page.goto('/');
  await expect(page.locator('.provider-card')).toContainText('Demo provider');

  // External client switches service -> focusing the reader refreshes the footer without reload.
  healthKind = { kind: 'microsoft-free', model: '', configured: true };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('.provider-card')).toContainText('Microsoft Translator (free)');

  // Entering an unsaved API key for one host, then switching hosts, clears the key before /models fires.
  await page.locator('.provider-card').click();
  await page.getByRole('menuitem', { name: 'Translation settings', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: /OpenAI-compatible API/ }).check();
  await dialog.getByLabel('Server URL').fill('https://first.example.com/v1');
  await dialog.getByLabel('API key').fill('sk-secret-first-host');
  await dialog.getByLabel('Server URL').fill('https://second.example.com/v1');
  await expect(dialog.getByLabel('API key')).toHaveValue('');
  await expect.poll(() => modelRequests.some(req => req.baseUrl === 'https://second.example.com/v1')).toBe(true);
  const secondRequests = modelRequests.filter(req => req.baseUrl === 'https://second.example.com/v1');
  expect(secondRequests.every(req => !req.apiKey)).toBe(true);
});
