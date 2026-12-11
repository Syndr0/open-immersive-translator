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
  expect(download.suggestedFilename()).toMatch(/reading-notes-zh-CN-dual\.html$/);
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

test('high-DPI figures and tables scale to physical width on screen and print, and open in a zoomable lightbox', async ({ page }) => {
  // Minimal valid SVG-free solid-color PNG generator (uncompressed zlib stored blocks) is overkill;
  // use an HTML canvas inside the page to mint real PNG/JPEG bytes at exact 200 DPI pixel sizes.
  await page.goto('/');
  const assets = await page.evaluate(async () => {
    const make = async (w: number, h: number, mime: 'image/jpeg' | 'image/png', color: string) => {
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = color; ctx.fillRect(0, 0, w, h);
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b!), mime));
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    };
    return {
      wideFig: await make(1351, 489, 'image/jpeg', '#d9e8f5'),
      singleColFig: await make(659, 432, 'image/jpeg', '#e8f5d9'),
      singleColTable: await make(574, 143, 'image/jpeg', '#f5e8d9'),
      doclingPng: await make(480, 320, 'image/png', '#eee0f5'),
    };
  });

  const docId = '11111111-1111-4111-8111-111111111111';
  await page.route(`**/api/documents/${docId}**`, async route => {
    const url = route.request().url();
    if (url.includes('/assets/figure-wide.jpg')) return route.fulfill({ contentType: 'image/jpeg', body: Buffer.from(assets.wideFig) });
    if (url.includes('/assets/figure-legacy.jpg')) return route.fulfill({ contentType: 'image/jpeg', body: Buffer.from(assets.singleColFig) });
    if (url.includes('/assets/table-narrow.jpg')) return route.fulfill({ contentType: 'image/jpeg', body: Buffer.from(assets.singleColTable) });
    if (url.includes('/assets/figure-docling.png')) return route.fulfill({ contentType: 'image/png', body: Buffer.from(assets.doclingPng) });
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        document: {
          id: docId,
          name: 'CLIP.pdf',
          format: 'pdf',
          sourceHash: 'fixture',
          pageCount: 2,
          warnings: [],
          createdAt: '2026-12-10T00:00:00.000Z',
          blocks: [
            { id: 'b1', type: 'figure', text: '', asset: 'figure-wide.jpg', widthPt: 486.4, page: 1 },
            // Legacy block without widthPt: reader infers 200 DPI for .jpg -> 237.2 pt.
            { id: 'b2', type: 'figure', text: '', asset: 'figure-legacy.jpg', page: 1 },
            { id: 'b3', type: 'table', text: '', asset: 'table-narrow.jpg', widthPt: 206.6, page: 1 },
            // Legacy Docling PNG without widthPt: reader infers 144 DPI for .png -> 240 pt.
            { id: 'b4', type: 'figure', text: '', asset: 'figure-docling.png', page: 2 },
          ],
        },
        translations: { targetLanguage: 'zh-Hans', units: {} },
      }),
    });
  });

  await page.goto(`/?document=${docId}&targetLanguage=zh-Hans`);
  const wide = page.locator('[data-block-id="b1"] img');
  const legacyFig = page.locator('[data-block-id="b2"] img');
  const narrowTable = page.locator('[data-block-id="b3"] img');
  const doclingFig = page.locator('[data-block-id="b4"] img');
  await expect(wide).toBeVisible();
  await expect(doclingFig).toBeVisible();

  // Wait for every image to load and apply legacy --asset-width inference.
  await expect.poll(() => page.evaluate(() => {
    const imgs = [...document.querySelectorAll<HTMLImageElement>('.paper img')];
    return imgs.length === 4 && imgs.every(img => img.complete && img.naturalWidth > 0 && Boolean(img.parentElement?.style.getPropertyValue('--asset-width')));
  })).toBe(true);

  // Screen scale (1.25× physical pt, clamped to 784 px paper width):
  // - wide 2-column figure (486.4pt * 1.25 = 810.7px) fills the 784px column
  // - legacy single-column figure (237.2pt * 1.25 = 395.3px) is ~half width instead of 659px
  // - narrow table (206.6pt * 1.25 = 344.3px + 30px card = 374.3px) instead of 574px
  // - legacy Docling PNG (240pt * 1.25 = 400px) instead of 480px
  const screenWidths = await page.evaluate(() => ({
    wide: document.querySelector('[data-block-id="b1"] img')!.getBoundingClientRect().width,
    legacyFig: document.querySelector('[data-block-id="b2"] img')!.getBoundingClientRect().width,
    narrowTable: document.querySelector('[data-block-id="b3"] img')!.getBoundingClientRect().width,
    doclingFig: document.querySelector('[data-block-id="b4"] img')!.getBoundingClientRect().width,
  }));
  expect(screenWidths.wide).toBeGreaterThan(760);
  expect(screenWidths.wide).toBeLessThanOrEqual(785);
  expect(screenWidths.legacyFig).toBeGreaterThan(380);
  expect(screenWidths.legacyFig).toBeLessThan(410);
  expect(screenWidths.narrowTable).toBeGreaterThan(360);
  expect(screenWidths.narrowTable).toBeLessThan(390);
  expect(screenWidths.doclingFig).toBeGreaterThan(385);
  expect(screenWidths.doclingFig).toBeLessThan(415);

  // Print scale (1.0× physical pt): single-column figure ~316px (84mm), narrow table ~302px (80mm).
  await page.emulateMedia({ media: 'print' });
  const printWidths = await page.evaluate(() => ({
    wide: document.querySelector('[data-block-id="b1"] img')!.getBoundingClientRect().width,
    legacyFig: document.querySelector('[data-block-id="b2"] img')!.getBoundingClientRect().width,
    narrowTable: document.querySelector('[data-block-id="b3"] img')!.getBoundingClientRect().width,
  }));
  expect(printWidths.wide).toBeGreaterThan(635);
  expect(printWidths.wide).toBeLessThan(665);
  expect(printWidths.legacyFig).toBeGreaterThan(305);
  expect(printWidths.legacyFig).toBeLessThan(330);
  expect(printWidths.narrowTable).toBeGreaterThan(290);
  expect(printWidths.narrowTable).toBeLessThan(315);

  // Back to screen: click-to-zoom lightbox opens, steps zoom, resets, and closes on Escape.
  await page.emulateMedia({ media: 'screen' });
  const trigger = page.locator('[data-block-id="b3"] .asset-zoom-trigger');
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Image preview' });
  await expect(dialog).toBeVisible();
  const previewImg = dialog.locator('.lightbox-image');
  await expect(previewImg).toBeVisible();
  const fitWidth = await previewImg.evaluate(el => (el as HTMLImageElement).clientWidth);
  await dialog.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(() => previewImg.evaluate(el => (el as HTMLImageElement).clientWidth)).toBeGreaterThan(fitWidth + 100);
  await dialog.getByRole('button', { name: 'Fit to screen' }).click();
  await expect.poll(() => previewImg.evaluate(el => (el as HTMLImageElement).clientWidth)).toBeLessThanOrEqual(fitWidth + 2);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});
