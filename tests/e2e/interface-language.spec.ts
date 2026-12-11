import { expect, test } from '@playwright/test';
import { openSettings, targetLanguage } from './settings';

test('interface language switches independently and survives a reload', async ({ page }) => {
  await page.goto('/');
  // One switch in Settings, drawn like the day/night switch: its knob shows the current language.
  await openSettings(page);
  const language = page.getByTestId('ui-language');
  const heading = page.locator('.page-heading h1');

  await expect(heading).toHaveText('Documents');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(language).toHaveAttribute('role', 'switch');
  await expect(language).not.toBeChecked();
  await expect(language).toHaveText('EN');

  await language.click();
  await expect(heading).toHaveText('文档');
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(language).toBeChecked();
  await expect(language).toHaveText('中');
  expect(await page.evaluate(() => localStorage.getItem('oit.interface-language.v1'))).toBeTruthy();

  await page.reload();
  await expect(heading).toHaveText('文档');
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await openSettings(page);
  await expect(language).toBeChecked();

  await language.click();
  await expect(heading).toHaveText('Documents');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(language).not.toBeChecked();
});

test('interface language controls stay visible without horizontal overflow on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open library', exact: true }).click();
  await openSettings(page);
  const language = page.getByTestId('ui-language');

  await expect(language).toBeVisible();
  await expect(language).toBeInViewport();
  await language.click();
  await expect(page.locator('.page-heading h1')).toHaveText('文档');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(language).toBeInViewport();

  await language.click();
  await expect(page.locator('.page-heading h1')).toHaveText('Documents');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('changing interface language preserves document, target, translations and an unsaved edit', async ({ page }) => {
  const translationPosts: string[] = [];
  const editWrites: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && (/^\/api\/documents\/[^/]+\/translate$/.test(path) || path === '/api/translation-jobs' || path === '/api/translate')) translationPosts.push(path);
    if (request.method() === 'PATCH' && /^\/api\/documents\/[^/]+\/blocks\//.test(path)) editWrites.push(path);
  });
  await page.goto('/');
  const uploaded = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/documents');
  await page.getByLabel('Import document', { exact: true }).setInputFiles({
    name: 'interface-language-notes.md', mimeType: 'text/markdown',
    buffer: Buffer.from('# Original research notes\n\nOriginal prose about scientific reading and reproducible tools.\n\nKeep $E=mc^2$ and `source_code()` unchanged.\n\n```js\nconst original = 42;\n```\n'),
  });
  const uploadResponse = await uploaded;
  expect(uploadResponse.ok()).toBe(true);
  const { document } = await uploadResponse.json() as { document: { id: string } };
  await expect(page.getByRole('heading', { name: 'interface-language-notes.md' })).toBeVisible();

  await openSettings(page);
  const target = targetLanguage(page);
  await target.selectOption('es');
  await expect(target).toHaveValue('es');
  const translate = page.getByRole('button', { name: 'Translate document', exact: true });
  await expect(translate).toBeEnabled();
  await translate.click();
  // Translation has finished once Download is available; nothing announces it.
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled();
  await expect(page.locator('.message[role="status"]')).toHaveCount(0);
  await expect(page.locator('.translated-content')).toHaveCount(3);
  const originalSource = await page.locator('.source-content').allTextContents();
  const originalTranslations = await page.locator('.translated-content').allTextContents();
  const savedResponse = await page.request.get(`/api/documents/${document.id}?targetLanguage=es`);
  expect(savedResponse.ok()).toBe(true);
  const savedBefore = await savedResponse.json();
  expect(translationPosts).toHaveLength(1);

  await page.locator('.reading-block.block-paragraph .edit-block-button').first().click();
  const draft = page.locator('.edit-area textarea');
  const unsaved = 'UNSAVED DRAFT — keep this wording while changing the interface.';
  await draft.fill(unsaved);

  await openSettings(page);
  await page.getByTestId('ui-language').click();
  // The heading is the open document's name in either language; the controls change language.
  await expect(page.getByRole('button', { name: '双语对照', exact: true })).toBeVisible();
  await expect(page.locator('.page-heading h1')).toHaveText('interface-language-notes.md');
  await expect(target).toHaveValue('es');
  await expect(draft).toHaveValue(unsaved);
  await expect(page.locator('.source-content')).toHaveText(originalSource);
  await expect(page.locator('.translated-content')).toHaveCount(3);

  await openSettings(page);
  await page.getByTestId('ui-language').click();
  await expect(page.getByRole('button', { name: 'Bilingual', exact: true })).toBeVisible();
  await expect(draft).toHaveValue(unsaved);
  await expect(target).toHaveValue('es');
  await page.locator('.edit-area').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('.source-content')).toHaveText(originalSource);
  await expect(page.locator('.translated-content')).toHaveText(originalTranslations);

  const afterResponse = await page.request.get(`/api/documents/${document.id}?targetLanguage=es`);
  expect(afterResponse.ok()).toBe(true);
  const savedAfter = await afterResponse.json();
  expect(savedAfter.document.blocks).toEqual(savedBefore.document.blocks);
  expect(savedAfter.translations).toEqual(savedBefore.translations);
  expect(translationPosts).toHaveLength(1);
  expect(editWrites).toHaveLength(0);
});
