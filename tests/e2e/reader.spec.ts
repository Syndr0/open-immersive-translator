import { expect, test } from '@playwright/test';
import { openSettings } from './settings';

test('import, translate, edit, persist and export a bilingual document', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Documents', level: 1 })).toBeVisible();
  await expect(page.getByText('Demo mode is active.')).toBeVisible();

  await page.getByLabel('Import document', { exact: true }).setInputFiles({
    name: 'reading-notes.md', mimeType: 'text/markdown',
    buffer: Buffer.from('# Reading across languages\n\nA paragraph about open scientific tools and reproducible research.\n\nKeep the formula $E=mc^2$ and `code()` intact.\n\n```js\nconst untouched = 42;\n```\n'),
  });
  // The open document's name replaces "Documents" as the page heading, and is not repeated below.
  await expect(page.getByRole('heading', { name: 'reading-notes.md', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'reading-notes.md' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Translate document', exact: true }).click();
  // Translation has finished once Download is available; nothing announces it.
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled();
  await expect(page.locator('.message[role="status"]')).toHaveCount(0);
  // A finished translation leaves nothing for the Translate button to do.
  await expect(page.getByRole('button', { name: /^Translate (again|document)$/ })).toHaveCount(0);
  await expect(page.locator('.translated-content').first()).toContainText('[Demo');
  await expect(page.locator('.block-code')).toContainText('const untouched = 42;');
  await expect(page.locator('.block-code .translated-content')).toHaveCount(0);

  await page.getByRole('button', { name: 'Edit translation for block 2', exact: true }).click();
  await page.getByRole('textbox', { name: 'Edit translation for block 2', exact: true }).fill('人工编辑：开放工具促进可复现研究。');
  await page.getByRole('button', { name: 'Save edit', exact: true }).click();
  await expect(page.locator('.translated-content')).toContainText(['[Demo', '人工编辑：开放工具促进可复现研究。']);

  await page.reload();
  await expect(page.getByText('人工编辑：开放工具促进可复现研究。', { exact: true })).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Markdown', 'HTML']);
  await page.getByRole('menuitem', { name: 'HTML', exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/reading-notes-zh-Hans\.html$/);
  const path = await download.path();
  expect(path).toBeTruthy();
  const { readFile } = await import('node:fs/promises');
  const html = await readFile(path!, 'utf8');
  expect(html).toContain('人工编辑');
  expect(html).toContain('E=mc^2');
  expect(html).not.toContain('<script');

  // Full screen shows the document alone, and the same button leaves it.
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.classList.contains('reader-card') ?? false)).toBe(true);
  // Its name stands in for the reading controls at the top left.
  await expect(page.locator('.translation-toolbar .fullscreen-title')).toHaveText('reading-notes.md');
  await expect(page.getByRole('group', { name: 'Reading mode', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Exit full screen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
  await expect(page.getByRole('group', { name: 'Reading mode', exact: true })).toBeVisible();

  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.sidebar')).toBeHidden();
  await expect(page.locator('.paper')).toBeVisible();

  // The library shows only the format, and Documents returns to the import screen.
  await page.emulateMedia({ media: 'screen' });
  await expect(page.locator('.library-item.selected small')).toHaveText('MD');
  await page.getByRole('button', { name: 'Documents', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Drop a document here' })).toBeVisible();
  await expect(page).not.toHaveURL(/document=/);
  expect(errors).toEqual([]);
});

test('the sidebar collapses from its corner, stays collapsed after a reload, and expands again', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  await expect(page.locator('.sidebar')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Expand sidebar', exact: true })).toBeFocused();
  await page.reload();
  await expect(page.locator('.sidebar')).toBeHidden();
  await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
  await expect(page.locator('.sidebar')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Expand sidebar', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Collapse sidebar', exact: true })).toBeFocused();
});

test('the theme toggle switches between light and dark and remembers the choice', async ({ page }) => {
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.goto('/');
  expect(await background()).toBe('rgb(255, 255, 255)');
  await openSettings(page);
  const toggle = page.getByRole('switch', { name: 'Dark mode', exact: true });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect.poll(background).toBe('rgb(0, 0, 0)');
  // The saved choice applies from the first paint after a reload.
  await page.reload();
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  await expect.poll(background).toBe('rgb(0, 0, 0)');
  await openSettings(page);
  await page.getByRole('switch', { name: 'Dark mode', exact: true }).click();
  await expect.poll(background).toBe('rgb(255, 255, 255)');
});

test('without a choice the reader follows the system theme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(0, 0, 0)');
  await openSettings(page);
  await expect(page.getByRole('switch', { name: 'Dark mode', exact: true })).toBeChecked();
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(255, 255, 255)');
  await expect(page.getByRole('switch', { name: 'Dark mode', exact: true })).not.toBeChecked();
});

test('mobile layout, settings and language changes remain usable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open library', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Website translation', exact: false })).toHaveCount(0);
  await page.locator('.provider-card').click();
  await page.getByRole('menuitem', { name: 'Translation settings' }).click();
  await expect(page.getByRole('heading', { name: 'Translation service' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(noOverflow).toBe(true);
});

test('library lists server documents and deletes the open one after confirmation', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Import document', { exact: true }).setInputFiles({
    name: 'to-delete.md', mimeType: 'text/markdown', buffer: Buffer.from('# Temporary\n\nThis document will be deleted.\n'),
  });
  await expect(page.getByRole('heading', { name: 'to-delete.md' })).toBeVisible();
  const item = page.locator('.library-item', { hasText: 'to-delete.md' });
  await expect(item).toHaveCount(1);

  page.once('dialog', dialog => dialog.dismiss());
  await item.getByRole('button', { name: 'Delete to-delete.md', exact: true }).click();
  await expect(item).toHaveCount(1);

  page.once('dialog', dialog => dialog.accept());
  await item.getByRole('button', { name: 'Delete to-delete.md', exact: true }).click();
  await expect(item).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Drop a document here' })).toBeVisible();
  expect(new URL(page.url()).searchParams.has('document')).toBe(false);
  await page.reload();
  await expect(page.locator('.library-item', { hasText: 'to-delete.md' })).toHaveCount(0);
});

test('papers render math with KaTeX and leave tables untranslated', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Import document', { exact: true }).setInputFiles({
    name: 'paper-elements.md', mimeType: 'text/markdown',
    buffer: Buffer.from('# Results\n\nEach context has length $k = \\lceil L/l \\rceil$ tokens.\n\n| Model | Context type |\n|---|---|\n| SantaCoder | prior |\n'),
  });
  await expect(page.getByRole('heading', { name: 'paper-elements.md' })).toBeVisible();
  await page.getByRole('button', { name: 'Translate document', exact: true }).click();
  // Translation has finished once Download is available; nothing announces it.
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled();
  await expect(page.locator('.message[role="status"]')).toHaveCount(0);
  await expect(page.locator('.block-paragraph .source-content .katex')).toHaveCount(1);
  await expect(page.locator('.block-paragraph .translated-content .katex')).toHaveCount(1);
  const table = page.locator('.block-table table');
  await expect(table).toHaveCount(1);
  await expect(table.locator('.cell-translation')).toHaveCount(0);
  await expect(table.locator('td').first()).toHaveText('SantaCoder');
});
