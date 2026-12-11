import { _electron as electron, expect, test } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

type Hook = {
  translate(paths: string[]): Promise<void>;
  actions: { chooseService(kind: string): void; setLanguage(code: string): void };
  menu(): Array<{ label?: string; enabled?: boolean; submenu?: Array<{ label?: string; checked?: boolean }> }>;
  title(): string | undefined;
  url(): string | undefined;
  notifications(): Array<{ title: string; body: string }>;
  clickNotification(index: number): void;
  togglePanel(): void;
  panelUrl(): string | undefined;
  setPdfDestination(path: string | undefined): void;
  lastPdfFilename(): string | undefined;
};
declare global { var __oitDesktop: Hook | undefined; }

// The app is for macOS. Electron fetches its binary the first time the package is loaded, so
// the binary is looked for directly: elsewhere (as in CI) the test skips without a download.
const electronPackage = resolve('node_modules/electron');
const executable = existsSync(join(electronPackage, 'path.txt')) ? join(electronPackage, 'dist', readFileSync(join(electronPackage, 'path.txt'), 'utf8')) : undefined;
test.skip(process.platform !== 'darwin' || !executable || !existsSync(executable), 'The desktop app needs macOS and the Electron binary (npm run desktop fetches it)');
test.afterEach(async ({ request }) => { await request.delete('/api/settings/provider'); });
// The menu-bar panel is a window too, so the reader is found by its address.
async function readerWindow(app: Awaited<ReturnType<typeof electron.launch>>) {
  await expect.poll(() => app.windows().some(page => page.url().startsWith('http://127.0.0.1:8788'))).toBe(true);
  return app.windows().find(page => page.url().startsWith('http://127.0.0.1:8788'))!;
}

test('the desktop app shows the reader, translates a file dropped on the menu-bar icon, and switches service from its menu', async ({ request }) => {
  const dir = await mkdtemp(join(tmpdir(), 'oit-desktop-e2e-'));
  const file = join(dir, 'menu-bar-drop.md');
  await writeFile(file, '# Dropped on the menu bar\n\nA paragraph translated from the menu bar.\n');
  const app = await electron.launch({
    executablePath: executable, args: [resolve('apps/desktop')],
    env: { ...process.env, OIT_PORT: '8788', OIT_DESKTOP_TEST: '1', OIT_DESKTOP_USER_DATA: join(dir, 'user-data') },
  });
  try {
    const window = await readerWindow(app);
    await expect(window.getByRole('heading', { level: 1 })).toBeVisible();
    const menu = () => app.evaluate(() => globalThis.__oitDesktop!.menu().map(item => ({ label: item.label, enabled: item.enabled, submenu: item.submenu?.map(sub => ({ label: sub.label, checked: sub.checked })) })));
    // The menu-bar menu waits for the service, then shows the active one and offers the rest.
    await expect.poll(async () => (await menu())[0]!.label).toBe('Demo provider  fixture-only');
    const items = await menu();
    expect(items.map(item => item.label)).toEqual(expect.arrayContaining(['Translate a File…', 'Or drop files on this icon', 'Translate Into', 'Service', 'Model', 'Open Documents', 'Quit']));
    expect(items.find(item => item.label === 'Service')!.submenu!.map(item => item.label)).toContain('Microsoft Translator (free)');

    // A dropped file is uploaded and translated with the chosen service; a notification says
    // so, and the window stays where it was until the notification is clicked.
    await app.evaluate((_electron, path) => globalThis.__oitDesktop!.translate([path]), file);
    await expect.poll(async () => (await menu()).some(item => item.label === 'menu-bar-drop.md  Done')).toBe(true);
    expect(await app.evaluate(() => globalThis.__oitDesktop!.notifications())).toEqual([{ title: 'Translated', body: 'menu-bar-drop.md' }]);
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(await app.evaluate(() => globalThis.__oitDesktop!.url() ?? '')).not.toContain('?document=');
    await app.evaluate(() => globalThis.__oitDesktop!.clickNotification(0));
    await expect.poll(() => app.evaluate(() => globalThis.__oitDesktop!.url() ?? '')).toContain('?document=');
    await expect(window.getByRole('heading', { name: 'menu-bar-drop.md', level: 1 })).toBeVisible();
    await expect(window.locator('.translated-content').first()).toContainText('[Demo · zh-Hans]');
    expect(await app.evaluate(() => globalThis.__oitDesktop!.title())).toBe('');
    expect((await menu()).some(item => item.label === 'menu-bar-drop.md  Done')).toBe(true);

    // Exporting PDF in the desktop app uses Electron's native Skia webContents.printToPDF()
    // with Immersive Translate's `<name>-zh-CN-dual.pdf` naming convention.
    const pdfPath = join(dir, 'exported.pdf');
    await app.evaluate((_electron, dest) => globalThis.__oitDesktop!.setPdfDestination(dest), pdfPath);
    await window.getByRole('button', { name: 'PDF / Print', exact: true }).click();
    await expect.poll(() => existsSync(pdfPath)).toBe(true);
    expect(await app.evaluate(() => globalThis.__oitDesktop!.lastPdfFilename())).toBe('menu-bar-drop-zh-CN-dual.pdf');
    const pdfBytes = await readFile(pdfPath);
    expect(pdfBytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdfBytes.length).toBeGreaterThan(2_000);
    expect(pdfBytes.length).toBeLessThan(500_000);

    // The target language and the service are chosen from the menu.
    await app.evaluate(() => globalThis.__oitDesktop!.actions.setLanguage('ja'));
    expect((await menu()).find(item => item.label === 'Translate Into')!.submenu!.filter(item => item.checked).map(item => item.label)).toEqual(['日本語']);
    expect(JSON.parse(await readFile(join(dir, 'user-data', 'settings.json'), 'utf8'))).toEqual({ targetLanguage: 'ja' });
    await app.evaluate(() => globalThis.__oitDesktop!.actions.chooseService('microsoft-free'));
    await expect.poll(async () => (await (await request.get('/api/settings')).json()).active.kind).toBe('microsoft-free');
    await expect.poll(async () => (await menu())[0]!.label).toBe('Microsoft Translator (free)');
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the menu-bar panel takes documents, shows their progress, and chooses the service and target language', async ({ request }) => {
  const dir = await mkdtemp(join(tmpdir(), 'oit-desktop-panel-'));
  const file = join(dir, 'panel-drop.md');
  await writeFile(file, '# Dropped on the panel\n\nA paragraph translated from the panel.\n');
  const app = await electron.launch({
    executablePath: executable, args: [resolve('apps/desktop')],
    env: { ...process.env, OIT_PORT: '8788', OIT_DESKTOP_TEST: '1', OIT_DESKTOP_USER_DATA: join(dir, 'user-data') },
  });
  try {
    const window = await readerWindow(app);
    await expect(window.getByRole('heading', { level: 1 })).toBeVisible();
    await app.evaluate(() => globalThis.__oitDesktop!.togglePanel());
    await expect.poll(() => app.windows().some(page => page.url().endsWith('/panel.html'))).toBe(true);
    const panel = app.windows().find(page => page.url().endsWith('/panel.html'))!;
    // The same drop area as the reader, with Choose Documents, the service and the language.
    await expect(panel.getByRole('heading', { name: 'Drop documents here' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Choose Documents' })).toBeEnabled();
    await expect(panel.locator('#service-name')).toHaveText('Demo provider');
    await expect(panel.locator('#service-model')).toHaveText('fixture-only');
    await expect(panel.locator('#language')).toHaveValue('zh-Hans');

    // A file handed over by the panel is translated and listed with its progress; it opens
    // from its row, not by itself.
    await panel.evaluate(path => (window as unknown as { oit: { translatePaths(paths: string[]): Promise<void> } }).oit.translatePaths([path]), file);
    const row = panel.locator('.job.done', { hasText: 'panel-drop.md' });
    await expect(row).toContainText('Open');
    expect(await app.evaluate(() => globalThis.__oitDesktop!.notifications())).toEqual([{ title: 'Translated', body: 'panel-drop.md' }]);
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(window.url()).not.toContain('?document=');
    await row.click();
    await expect(window.getByRole('heading', { name: 'panel-drop.md', level: 1 })).toBeVisible();
    await expect(window.locator('.translated-content').first()).toContainText('[Demo · zh-Hans]');

    // The target language and the service are chosen in the panel.
    await panel.locator('#language').selectOption('ko');
    await expect.poll(async () => (await app.evaluate(() => globalThis.__oitDesktop!.menu())).find(item => item.label === 'Translate Into')!.submenu!.find(item => item.checked)?.label).toBe('한국어');
    await panel.locator('#service').click();
    await panel.getByRole('menuitemradio', { name: /Microsoft Translator \(free\)/ }).click();
    await expect.poll(async () => (await (await request.get('/api/settings')).json()).active.kind).toBe('microsoft-free');
    await expect(panel.locator('#service-name')).toHaveText('Microsoft Translator (free)');
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
