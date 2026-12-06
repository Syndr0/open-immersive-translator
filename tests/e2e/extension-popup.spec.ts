import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

type PopupHealth = 'offline' | 'healthy' | 'unconfigured' | 'invalid';
interface PopupFixtureState {
  health: PopupHealth;
  messages: string[];
  optionsOpened: number;
  failAction?: string;
  pageStatus?: { state: 'waiting' | 'translating' | 'ready'; total: number; translated: number; failed: number; pending: number; skipped?: number };
}

async function openPopupFixture(page: Page, health: PopupHealth, reachedBefore = false): Promise<void> {
  await page.clock.install();
  await page.addInitScript(([initialHealth, reached]) => {
    const fixture: PopupFixtureState = { health: initialHealth, messages: [], optionsOpened: 0 };
    const state = window as unknown as { chrome: unknown; popupFixture: PopupFixtureState };
    state.popupFixture = fixture;
    state.chrome = {
      tabs: { query: async () => [{ id: 1 }] },
      storage: { local: { get: async () => (reached ? { serviceReachedAt: 1 } : {}), set: async () => {} } },
      runtime: {
        openOptionsPage: async () => { fixture.optionsOpened++; },
        sendMessage: async (message: { type: string }) => {
          fixture.messages.push(message.type);
          if (fixture.failAction === message.type) return { error: 'The local service is unavailable for this action.' };
          if (message.type === 'oit:health') {
            if (fixture.health === 'offline') return { error: 'The local service is unavailable' };
            return { ok: fixture.health !== 'invalid', provider: { kind: 'google-free', model: 'web-unofficial', configured: fixture.health !== 'unconfigured' } };
          }
          if (message.type === 'oit:settings') return { backendUrl: 'http://127.0.0.1:8787', readerUrl: 'http://127.0.0.1:8787', targetLanguage: 'zh-Hans', sourceLanguage: 'auto', theme: 'subtle' };
          if (message.type === 'oit:tab-status') return fixture.pageStatus || { state: 'idle', total: 0, translated: 0, failed: 0, pending: 0 };
          return {};
        },
      },
    };
  }, [health, reachedBefore] as const);
  await page.route('**/ui.css', async route => route.fulfill({ contentType: 'text/css', body: await readFile(resolve('apps/extension/dist/ui.css'), 'utf8') }));
  const html = (await readFile(resolve('apps/extension/dist/popup.html'), 'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
  await page.route('**/extension-health-fixture', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('/extension-health-fixture');
  // The built markup must be safe before asynchronous health/settings checks run.
  await expect(page.locator('#translate')).toBeDisabled();
  await expect(page.locator('#connection')).not.toHaveClass(/\bok\b/);
  await page.addScriptTag({ path: resolve('apps/extension/dist/popup.js') });
}

async function setPopupHealth(page: Page, health: PopupHealth): Promise<void> {
  await page.evaluate(value => { (window as unknown as { popupFixture: PopupFixtureState }).popupFixture.health = value; }, health);
  await page.clock.runFor(3000);
}

test('built popup automatically recovers offline to healthy and disables translation when service disappears', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await openPopupFixture(page, 'offline');
  const translate = page.locator('#translate'), connection = page.locator('#connection');
  await expect(connection).toContainText("Can't reach the local service");
  await expect(connection).not.toHaveClass(/\bok\b/);
  await expect(translate).toBeDisabled();

  await setPopupHealth(page, 'healthy');
  await expect(connection).toContainText('Google Translate (free web)');
  await expect(connection).toHaveClass(/\bok\b/);
  await expect(translate).toBeEnabled();

  await setPopupHealth(page, 'offline');
  await expect(connection).toContainText("Can't reach the local service");
  await expect(connection).not.toHaveClass(/\bok\b/);
  await expect(translate).toBeDisabled();
  // Action completion must not overwrite the last known unhealthy state.
  await page.locator('#restore').click();
  await expect(translate).toBeDisabled();
  await page.locator('#language').selectOption('ja');
  await expect(translate).toBeDisabled();
  await page.locator('#settings').click();
  await expect(translate).toBeDisabled();
  const fixture = await page.evaluate(() => (window as unknown as { popupFixture: PopupFixtureState }).popupFixture);
  expect(fixture.messages.filter(type => type === 'oit:health').length).toBeGreaterThanOrEqual(3);
  expect(fixture.messages).toContain('oit:restore-tab');
  expect(fixture.messages).toContain('oit:save-settings');
  expect(fixture.optionsOpened).toBe(1);
  expect(fixture.messages).not.toContain('oit:start-tab');
  expect(errors).toEqual([]);
});

test('a popup that reached the service before offers the start command and Retry', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const state = window as unknown as { copied: string[] };
    state.copied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { state.copied.push(text); } } });
  });
  await openPopupFixture(page, 'offline', true);
  const connection = page.locator('#connection'), stopped = page.locator('#service-offline');
  await expect(connection).toHaveText("Local service isn't running (127.0.0.1:8787)");
  await expect(stopped).toBeVisible();
  await expect(page.locator('#start-command')).toHaveText('npm start');
  await expect(page.locator('#setup-guide')).toBeHidden();
  await expect(page.locator('#translate')).toBeDisabled();

  await page.getByRole('button', { name: 'Copy start command' }).click();
  await expect(page.locator('#copy-start')).toHaveText('Copied');
  const copied = await page.evaluate(() => (window as unknown as { copied: string[] }).copied);
  expect(copied).toEqual(['npm start']);

  await page.getByRole('button', { name: 'Retry connection' }).click();
  await expect(page.locator('#stopped-status')).toHaveText('Still not reachable at 127.0.0.1:8787. Start the service, then retry.');
  await page.evaluate(() => { (window as unknown as { popupFixture: PopupFixtureState }).popupFixture.health = 'healthy'; });
  await page.getByRole('button', { name: 'Retry connection' }).click();
  await expect(connection).toHaveClass(/\bok\b/);
  await expect(stopped).toBeHidden();
  await expect(page.locator('#translate')).toBeEnabled();
  expect(errors).toEqual([]);
});

test('popup tells deferred content apart from requests still running', async ({ page }) => {
  await openPopupFixture(page, 'healthy');
  await expect(page.locator('#translate')).toBeEnabled();
  await page.evaluate(() => { (window as unknown as { popupFixture: PopupFixtureState }).popupFixture.pageStatus = { state: 'waiting', total: 2, translated: 1, failed: 0, pending: 1 }; });
  await page.clock.runFor(1200);
  await expect(page.locator('#status')).toHaveText('1 of 2 paragraphs translated · Ready. Scroll to translate more.');
  await page.evaluate(() => { (window as unknown as { popupFixture: PopupFixtureState }).popupFixture.pageStatus!.state = 'translating'; });
  await page.clock.runFor(1200);
  await expect(page.locator('#status')).toHaveText('1 of 2 paragraphs translated · 1 remaining');
  await page.evaluate(() => { (window as unknown as { popupFixture: PopupFixtureState }).popupFixture.pageStatus = { state: 'ready', total: 2, translated: 2, failed: 0, pending: 0 }; });
  await page.clock.runFor(1200);
  await expect(page.locator('#status')).toHaveText('2 of 2 paragraphs translated');
  await page.evaluate(() => { (window as unknown as { popupFixture: PopupFixtureState }).popupFixture.pageStatus = { state: 'ready', total: 2, translated: 0, skipped: 2, failed: 0, pending: 0 }; });
  await page.clock.runFor(1200);
  await expect(page.locator('#status')).toHaveText('0 of 2 paragraphs translated · 2 unchanged');
});

test('built popup requires both successful health and a configured provider', async ({ page }) => {
  await openPopupFixture(page, 'unconfigured');
  const translate = page.locator('#translate'), connection = page.locator('#connection');
  await expect(connection).toContainText('No translation service chosen');
  await expect(connection).not.toHaveClass(/\bok\b/);
  await expect(translate).toBeDisabled();
  await page.locator('#restore').click();
  await page.locator('#language').selectOption('fr');
  await expect(translate).toBeDisabled();

  // A configured provider on a failed health response is still not ready.
  await setPopupHealth(page, 'invalid');
  await expect(connection).toContainText('No translation service chosen');
  await expect(connection).not.toHaveClass(/\bok\b/);
  await expect(translate).toBeDisabled();
  await setPopupHealth(page, 'healthy');
  await expect(translate).toBeEnabled();
});

test('failed offline actions stay visible across reconnect polling and never enable Translate', async ({ page }) => {
  await openPopupFixture(page, 'offline');
  await expect(page.locator('#connection')).toContainText("Can't reach the local service");
  await page.evaluate(() => { (window as unknown as { popupFixture: PopupFixtureState }).popupFixture.failAction = 'oit:reader'; });
  await page.locator('#reader').click();
  await expect(page.locator('#error')).toHaveText('The local service is unavailable for this action.');
  await expect(page.locator('#error')).toBeVisible();
  await expect(page.locator('#translate')).toBeDisabled();
  await page.clock.runFor(6000);
  await expect(page.locator('#error')).toHaveText('The local service is unavailable for this action.');
  await expect(page.locator('#connection')).toContainText("Can't reach the local service");
  await expect(page.locator('#connection')).not.toHaveClass(/\bok\b/);
  await expect(page.locator('#translate')).toBeDisabled();
});

test('a first-run popup links the setup guide and the settings page shows its form directly', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await openPopupFixture(page, 'offline');
  await expect(page.locator('#connection')).toHaveText("Can't reach the local service (127.0.0.1:8787)");
  await expect(page.locator('#service-offline')).toBeVisible();
  const guide = page.getByRole('link', { name: 'First time? Follow the setup guide ↗' });
  await expect(guide).toHaveAttribute('href', 'https://github.com/Syndr0/open-immersive-translator/blob/main/docs/setup.md');
  await expect(guide).toHaveAttribute('target', '_blank');
  await expect(page.locator('textarea')).toHaveCount(0);

  const html = (await readFile(resolve('apps/extension/dist/options.html'), 'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
  await page.route('**/extension-options-fixture', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('/extension-options-fixture');
  await page.addScriptTag({ path: resolve('apps/extension/dist/options.js') });
  await expect(page.getByLabel('Translation server')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save' })).toBeVisible();
  await expect(page.locator('textarea')).toHaveCount(0);
  expect(errors).toEqual([]);
});
