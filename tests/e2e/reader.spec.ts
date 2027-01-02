import { expect, test, type Page } from '@playwright/test';
import { openSettings } from './settings';

test('import, translate, persist and export a bilingual document', async ({ page }) => {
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

  // Translations are read-only: there is no way to edit them by hand.
  await expect(page.getByRole('button', { name: /^Edit translation/ })).toHaveCount(0);
  await expect(page.locator('.edit-block-button, .edit-area')).toHaveCount(0);

  await page.reload();
  await expect(page.locator('.translated-content').first()).toContainText('[Demo');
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
  expect(html).toContain('[Demo');
  expect(html).toContain('E=mc^2');
  expect(html).not.toContain('<script');

  // Full screen shows the document alone, and the same button leaves it.
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === document.documentElement)).toBe(true);
  // Its name stands in for the reading controls at the top left.
  await expect(page.locator('.translation-toolbar .fullscreen-title')).toHaveText('reading-notes.md');
  await expect(page.getByRole('group', { name: 'Reading mode', exact: true })).toHaveCount(0);
  await expect(page.locator('.topbar')).toBeHidden();
  await page.getByRole('button', { name: 'Exit full screen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
  await expect(page.getByRole('group', { name: 'Reading mode', exact: true })).toBeVisible();

  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.sidebar')).toBeHidden();
  await expect(page.locator('.paper')).toBeVisible();

  // The library shows only the format; the redundant Documents nav button is gone because + adds documents.
  await page.emulateMedia({ media: 'screen' });
  await expect(page.locator('.library-item.selected small')).toHaveText('MD');
  await expect(page.getByRole('button', { name: 'Documents', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New document', exact: true })).toBeVisible();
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

/** Where the text being read is: the first block below the toolbar, its height on the page and its width. */
const readingPlace = (page: Page) => page.evaluate(() => {
  const block = [...document.querySelectorAll<HTMLElement>('.reading-block')].find(element => element.getBoundingClientRect().bottom > 120)!;
  const { top, left, width } = block.getBoundingClientRect();
  return { id: block.dataset.blockId, top, left, width };
});
const isFullscreen = (page: Page) => page.evaluate(() => document.fullscreenElement === document.documentElement);
const LONG_NOTES = Array.from({ length: 12 }, (_, index) => `# Section ${index + 1}\n\n${Array.from({ length: 5 }, (_, line) => `Paragraph ${line + 1} of section ${index + 1} is long enough to wrap over a few lines, so that any change to the width of the text would move what comes after it. ${'Readers keep their place on the page. '.repeat(4)}`).join('\n\n')}`).join('\n\n');

test('full screen opens and closes the one sidebar over the page margin without moving the text', async ({ page }) => {
  await page.goto('/');
  const upload = async (name: string, body: string) => {
    await page.getByLabel('Import document', { exact: true }).setInputFiles({ name, mimeType: 'text/markdown', buffer: Buffer.from(body) });
    await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  };
  await upload('fullscreen-other.md', '# Another document\n\nA short text.\n');
  await upload('fullscreen-long.md', LONG_NOTES);
  const sidebar = page.locator('.sidebar');
  const expand = page.getByRole('button', { name: 'Expand sidebar', exact: true });
  const collapse = page.getByRole('button', { name: 'Collapse sidebar', exact: true });
  await expect(sidebar).toBeVisible();

  // It starts closed although the window shows it, and leaves one icon button in the toolbar and no text.
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await expect.poll(() => isFullscreen(page)).toBe(true);
  await expect(sidebar).toBeHidden();
  await expect(expand).toHaveCount(1);
  await expect(expand).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.translation-toolbar')).toHaveText('fullscreen-long.md');

  await page.evaluate(() => window.scrollTo(0, 1500));
  await page.waitForTimeout(300);
  const before = await readingPlace(page);
  await expand.click();
  await expect(sidebar).toBeVisible();
  await expect(collapse).toHaveAttribute('aria-expanded', 'true');
  await expect(expand).toHaveCount(0);
  // The same sidebar, not a second one, beside the text rather than on it.
  await expect(page.locator('aside')).toHaveCount(1);
  await expect(page.getByRole('group', { name: 'Sidebar view', exact: true })).toHaveCount(1);
  await expect(page.locator('.sidebar-scrim')).toBeHidden();
  await expect.poll(() => sidebar.evaluate(element => element.getBoundingClientRect().left)).toBe(0);
  expect(await readingPlace(page)).toEqual(before);
  expect((await sidebar.boundingBox())!.width).toBeLessThan(before.left);

  // A section of Contents scrolls the page; the sidebar has room, so it stays.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('group', { name: 'Sidebar view', exact: true }).getByRole('button', { name: 'Contents', exact: true }).click();
  await page.locator('.outline-item', { hasText: 'Section 7' }).click();
  const heading = page.locator('.paper .block-heading', { hasText: 'Section 7' });
  await expect.poll(async () => Math.abs((await heading.boundingBox())!.y - 84)).toBeLessThan(30);
  await expect(sidebar).toBeVisible();

  // Menus and dialogs opened from it are drawn in full screen too.
  await openSettings(page);
  await expect.poll(() => page.evaluate(() => {
    const popover = document.querySelector('.settings-popover')!, box = popover.getBoundingClientRect();
    return document.fullscreenElement!.contains(popover) && popover.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  })).toBe(true);
  await page.getByRole('button', { name: 'Translation settings', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: false }).first().click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // A click on the page closes it and leaves the text alone.
  await page.waitForTimeout(300);
  const place = await readingPlace(page);
  await page.mouse.click(1300, 600);
  await expect(sidebar).toBeHidden();
  expect(await readingPlace(page)).toEqual(place);

  // The shortcut opens and closes it, and focus goes along. It keeps the tab it was on.
  await page.keyboard.press('ControlOrMeta+b');
  await expect(collapse).toBeFocused();
  await expect(page.getByRole('navigation', { name: 'Contents', exact: true })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+b');
  await expect(sidebar).toBeHidden();
  await expect(expand).toBeFocused();
  await expand.press('Enter');
  await expect(collapse).toBeFocused();

  // Another document opens without leaving full screen.
  await page.getByRole('group', { name: 'Sidebar view', exact: true }).getByRole('button', { name: 'Library', exact: true }).click();
  await page.locator('.library-item', { hasText: 'fullscreen-other.md' }).first().locator('.library-open').click();
  await expect(page.locator('.fullscreen-title')).toHaveText('fullscreen-other.md');
  expect(await isFullscreen(page)).toBe(true);
  await expect(sidebar).toBeVisible();

  // The window gets its own sidebar back: open here, collapsed below.
  await collapse.click();
  await expect(sidebar).toBeHidden();
  await page.getByRole('button', { name: 'Exit full screen', exact: true }).click();
  await expect.poll(() => isFullscreen(page)).toBe(false);
  await expect(sidebar).toBeVisible();
  await expect(page.locator('.topbar')).toBeVisible();
  await collapse.click();
  await expect(sidebar).toBeHidden();
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await expect.poll(() => isFullscreen(page)).toBe(true);
  await expect(expand).toHaveCount(1);
  await expand.click();
  await expect(sidebar).toBeVisible();
  await page.evaluate(() => document.exitFullscreen());
  await expect.poll(() => isFullscreen(page)).toBe(false);
  await expect(sidebar).toBeHidden();
  await page.reload();
  await expect(sidebar).toBeHidden();
});

test('without room in the margin the full-screen sidebar covers the text instead of squeezing it', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Import document', { exact: true }).setInputFiles({ name: 'fullscreen-narrow.md', mimeType: 'text/markdown', buffer: Buffer.from(LONG_NOTES) });
  await expect(page.getByRole('heading', { name: 'fullscreen-narrow.md', level: 1 })).toBeVisible();
  const sidebar = page.locator('.sidebar');
  const expand = page.getByRole('button', { name: 'Expand sidebar', exact: true });
  for (const size of [{ width: 1024, height: 768 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    await page.getByRole('button', { name: 'Full screen', exact: true }).click();
    await expect.poll(() => isFullscreen(page)).toBe(true);
    await page.evaluate(() => window.scrollTo(0, 1500));
    await page.waitForTimeout(400);
    const before = await readingPlace(page);
    await expand.click();
    await expect(sidebar).toBeVisible();
    expect(await readingPlace(page)).toEqual(before);
    // The rest of the page is one target that closes it.
    await expect(page.locator('.sidebar-scrim')).toBeVisible();
    await page.mouse.click(size.width - 30, 500);
    await expect(sidebar).toBeHidden();
    expect(await readingPlace(page)).toEqual(before);
    // Picking a section shows it, so the sidebar gets out of the way.
    await expand.click();
    await page.getByRole('group', { name: 'Sidebar view', exact: true }).getByRole('button', { name: 'Contents', exact: true }).click();
    await page.locator('.outline-item', { hasText: 'Section 5' }).click();
    await expect(sidebar).toBeHidden();
    await expect.poll(async () => Math.abs((await page.locator('.paper .block-heading', { hasText: 'Section 5' }).boundingBox())!.y - 84)).toBeLessThan(30);
    expect(await isFullscreen(page)).toBe(true);
    await page.getByRole('button', { name: 'Exit full screen', exact: true }).click();
    await expect.poll(() => isFullscreen(page)).toBe(false);
  }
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
  await expect(page.getByRole('group', { name: 'Sidebar view', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Search documents', exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.has('document')).toBe(false);
  await page.reload();
  await expect(page.locator('.library-item', { hasText: 'to-delete.md' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Sidebar view', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Search documents', exact: true })).toBeVisible();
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

test('sidebar switches cleanly between document library with search and article outline with jump-to-heading', async ({ page }) => {
  await page.goto('/');
  const tag = Date.now().toString(36);
  const floraName = `coastal-flora-${tag}.md`;
  const guideName = `transformer-guide-${tag}.md`;
  const initialCount = await page.locator('.library-item').count();
  const upload = async (name: string, body: string) => {
    await page.getByLabel('Import document', { exact: true }).setInputFiles({
      name, mimeType: 'text/markdown', buffer: Buffer.from(body),
    });
    await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  };

  await upload(floraName, `# Coastal Flora\n\nMangrove ecosystems thrive in tidal estuaries-${tag}.\n\n## Soil Salinity\n\nSalt tolerance varies across species.\n`);
  await upload(guideName, '# Introduction\n\nSequence transduction models.\n\n## Model Architecture\n\nEncoder and decoder stacks.\n\n### Multi-Head Attention\n\nScaled dot-product attention in parallel.\n');

  // Search button toggles the smooth monochrome search pill, supports Up/Down + Enter selection, and filters full text.
  await page.getByRole('button', { name: 'Search documents', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Search documents', exact: true });
  await expect(search).toBeFocused();
  await expect(search).not.toHaveAttribute('placeholder', /.+/);
  // Focused search frame uses dark gray/charcoal, never blue.
  const searchBorder = await page.locator('.sidebar-search').evaluate(el => getComputedStyle(el).borderColor);
  expect(searchBorder).not.toBe('rgb(29, 155, 240)');
  await search.fill(`coastal-flora-${tag}`);
  await expect(page.locator('.library-item')).toHaveCount(1);
  await expect(page.locator('.library-item').first()).toContainText(floraName);
  await expect(page.locator('.library-item').first()).toHaveClass(/search-active/);

  // Full-text search matches body prose even when the filename does not contain the term.
  await search.fill(`estuaries-${tag}`);
  await expect(page.locator('.library-item')).toHaveCount(1);
  await expect(page.locator('.library-item').first()).toContainText(floraName);

  // ArrowDown/ArrowUp move through matching results and Enter opens the active document.
  await search.fill(tag);
  await expect(page.locator('.library-item')).toHaveCount(2);
  const firstResult = page.locator('.library-item').nth(0);
  const secondResult = page.locator('.library-item').nth(1);
  await expect(firstResult).toHaveAttribute('data-search-active', 'true');
  // Adjacent library item bounding boxes stay separated without overlap.
  const libraryGap = await page.evaluate(() => {
    const items = [...document.querySelectorAll('.library-item')];
    const first = items[0]!.getBoundingClientRect();
    const second = items[1]!.getBoundingClientRect();
    return second.top - first.bottom;
  });
  expect(libraryGap).toBeGreaterThanOrEqual(3);
  await search.press('ArrowDown');
  await expect(secondResult).toHaveAttribute('data-search-active', 'true');
  await search.press('ArrowUp');
  await expect(firstResult).toHaveAttribute('data-search-active', 'true');
  await search.press('ArrowDown');
  await expect(secondResult).toHaveAttribute('data-search-active', 'true');
  const expectedTarget = await secondResult.locator('.library-open strong').textContent();
  await search.press('Enter');
  await expect(page.getByRole('heading', { name: expectedTarget!, level: 1 })).toBeVisible();
  await expect(search).toHaveCount(0);

  // Reopen search, verify clicking outside collapses it and restores the full library.
  await page.getByRole('button', { name: 'Search documents', exact: true }).click();
  await expect(search).toBeFocused();
  await search.fill(`coastal-flora-${tag}`);
  await expect(page.locator('.library-item')).toHaveCount(1);
  await page.locator('.paper').click();
  await expect(search).toHaveCount(0);
  await expect(page.locator('.library-item')).toHaveCount(initialCount + 2);

  // Reopen search and verify Escape clears query first, then closes.
  await page.getByRole('button', { name: 'Search documents', exact: true }).click();
  await search.fill(`coastal-flora-${tag}`);
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(page.locator('.library-item')).toHaveCount(initialCount + 2);
  await search.press('Escape');
  await expect(search).toHaveCount(0);

  // Re-select guideName so outline assertions test its nested hierarchy.
  await page.locator('.library-item', { hasText: guideName }).first().locator('.library-open').click();
  await expect(page.getByRole('heading', { name: guideName, level: 1 })).toBeVisible();

  // Switch sidebar to Contents (outline) using the shared Segmented control and verify hierarchy, spacing, collapse & jump.
  const sidebarSwitch = page.getByRole('group', { name: 'Sidebar view', exact: true });
  await expect(sidebarSwitch.locator('.segment-indicator')).toHaveCount(1);
  await sidebarSwitch.getByRole('button', { name: 'Contents', exact: true }).click();
  const outlineItems = page.locator('.outline-item');
  await expect(outlineItems).toHaveText(['Introduction', 'Model Architecture', 'Multi-Head Attention']);

  // All outline levels share uniform typography, indent strictly per level, and adjacent rows never overlap.
  const outlineMetrics = await page.evaluate(() => {
    const items = [...document.querySelectorAll<HTMLElement>('.outline-item')];
    const rows = [...document.querySelectorAll<HTMLElement>('.outline-row')];
    const styles = items.map((el) => getComputedStyle(el));
    const lefts = items.map((el) => el.getBoundingClientRect().left);
    const gaps = rows.slice(1).map((row, index) => row.getBoundingClientRect().top - rows[index]!.getBoundingClientRect().bottom);
    return {
      weights: styles.map((s) => Number(s.fontWeight)),
      sizes: styles.map((s) => parseFloat(s.fontSize)),
      lefts,
      minGap: Math.min(...gaps),
    };
  });
  expect(outlineMetrics.weights[0]).toBe(outlineMetrics.weights[1]);
  expect(outlineMetrics.sizes[0]).toBe(outlineMetrics.sizes[1]);
  expect(outlineMetrics.lefts[1]).toBeGreaterThan(outlineMetrics.lefts[0]!);
  expect(outlineMetrics.lefts[2]).toBeGreaterThan(outlineMetrics.lefts[1]!);
  expect(outlineMetrics.minGap).toBeGreaterThanOrEqual(3);

  // Collapsing a chapter hides its subsections; expanding brings them back.
  const chapterToggle = page.getByRole('button', { name: 'Collapse Introduction', exact: true });
  await expect(chapterToggle).toHaveAttribute('aria-expanded', 'true');
  await chapterToggle.click();
  await expect(page.getByRole('button', { name: 'Expand Introduction', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(outlineItems.nth(1)).toBeHidden();
  await expect(outlineItems.nth(2)).toBeHidden();
  await page.getByRole('button', { name: 'Expand Introduction', exact: true }).click();
  await expect(outlineItems.nth(2)).toBeVisible();

  await outlineItems.nth(2).click();
  await expect(outlineItems.nth(2)).not.toHaveClass(/active/);

  // Collapse all / Expand all button toggles every collapsible chapter in one click.
  await page.getByRole('button', { name: 'Collapse all sections', exact: true }).click();
  await expect(outlineItems.nth(1)).toBeHidden();
  await page.getByRole('button', { name: 'Expand all sections', exact: true }).click();
  await expect(outlineItems.nth(2)).toBeVisible();

  // Translating updates outline labels in bilingual mode; switching to Source shows original headings.
  await page.getByRole('button', { name: 'Translate document', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeEnabled();
  await expect(outlineItems.first()).toContainText('[Demo');
  await page.getByRole('button', { name: 'Source', exact: true }).click();
  await expect(outlineItems).toHaveText(['Introduction', 'Model Architecture', 'Multi-Head Attention']);

  // Dark mode secondary gray text maintains clear contrast (> 8:1 on black).
  await openSettings(page);
  await page.getByRole('switch', { name: 'Dark mode', exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const sample = document.querySelector<HTMLElement>('.provider-card small')!;
    const rgb = getComputedStyle(sample).color.match(/\d+/g)!.map(Number);
    const channel = (value: number) => {
      const s = value / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    const lum = 0.2126 * channel(rgb[0]!) + 0.7152 * channel(rgb[1]!) + 0.0722 * channel(rgb[2]!);
    return (lum + 0.05) / 0.05;
  })).toBeGreaterThan(8);
  await page.getByRole('switch', { name: 'Dark mode', exact: true }).click();
  await page.keyboard.press('Escape');

  // Switching back to Library restores the document list and there is no Documents nav button.
  await sidebarSwitch.getByRole('button', { name: 'Library', exact: true }).click();
  await expect(page.locator('.library-item')).toHaveCount(initialCount + 2);
  await expect(page.getByRole('button', { name: 'Documents', exact: true })).toHaveCount(0);

  // Dragging a document reorders the library smoothly without opening it and persists across reload.
  const firstRow = page.locator('.library-item').nth(0);
  const secondRow = page.locator('.library-item').nth(1);
  const firstBefore = await firstRow.locator('.library-open strong').textContent();
  const secondBefore = await secondRow.locator('.library-open strong').textContent();
  const box1 = (await firstRow.boundingBox())!;
  const box2 = (await secondRow.boundingBox())!;
  await page.mouse.move(box1.x + box1.width / 2, box1.y + box1.height / 2);
  await page.mouse.down();
  await page.mouse.move(box2.x + box2.width / 2, box2.y + box2.height * 0.85, { steps: 6 });
  await expect(page.locator('.library-item.drag-over-before, .library-item.drag-over-after')).toHaveCount(1);
  await page.mouse.up();
  await expect(page.locator('.library-item').nth(0).locator('.library-open strong')).toHaveText(secondBefore!);
  await expect(page.locator('.library-item').nth(1).locator('.library-open strong')).toHaveText(firstBefore!);
  await page.reload();
  await expect(page.locator('.library-item').nth(0).locator('.library-open strong')).toHaveText(secondBefore!);
  await expect(page.locator('.library-item').nth(1).locator('.library-open strong')).toHaveText(firstBefore!);
});

test('outline groups numbered paper headings with flat parser levels into collapsible major chapters', async ({ page }) => {
  const docId = '22222222-2222-4222-8222-222222222222';
  await page.route(`**/api/documents/${docId}**`, async route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      document: {
        id: docId,
        name: 'CLIP-outline.pdf',
        format: 'pdf',
        sourceHash: 'fixture-outline',
        pageCount: 4,
        warnings: [],
        createdAt: '2026-12-10T00:00:00.000Z',
        blocks: [
          { id: 't0', type: 'heading', level: 1, page: 1, text: 'Learning Transferable Visual Models From Natural Language Supervision' },
          { id: 'a0', type: 'paragraph', page: 1, text: 'Alec Radford, Jong Wook Kim' },
          { id: 'h0', type: 'heading', level: 2, page: 1, text: 'Abstract' },
          { id: 'p0', type: 'paragraph', page: 1, text: 'State-of-the-art computer vision systems...' },
          { id: 'h1', type: 'heading', level: 2, page: 1, text: '1. Introduction' },
          { id: 'h2', type: 'heading', level: 2, page: 2, text: '2. Approach' },
          { id: 'h2_4', type: 'heading', level: 2, page: 2, text: '2.4. Choosing and Scaling a Model' },
          { id: 'h2_5', type: 'heading', level: 2, page: 2, text: '2.5. Training' },
          { id: 'h3', type: 'heading', level: 2, page: 3, text: '3. Experiments' },
          { id: 'h3_1', type: 'heading', level: 2, page: 3, text: '3.1. Zero-Shot Transfer' },
        ],
      },
      translations: {
        targetLanguage: 'zh-Hans',
        units: {
          h2: '2. 方法',
          h2_4: '2.4. 选择与扩展模型',
          h2_5: '2.5. 训练',
          h3: '3. 实验',
          h3_1: '3.1. 零样本迁移',
        },
      },
    }),
  }));

  await page.goto(`/?document=${docId}&targetLanguage=zh-Hans`);
  await expect(page.getByRole('heading', { name: 'CLIP-outline.pdf', level: 1 })).toBeVisible();
  await page.getByRole('group', { name: 'Sidebar view', exact: true }).getByRole('button', { name: 'Contents', exact: true }).click();

  // Top-level chapters include Abstract, 1. Introduction, 2. Approach, and 3. Experiments (not nested under the title).
  await expect(page.locator('.outline-chapter > .outline-row .outline-item')).toHaveText([
    'Learning Transferable Visual Models From Natural Language Supervision',
    'Abstract',
    '1. Introduction',
    '2. 方法',
    '3. 实验',
  ]);
  await expect(page.getByRole('button', { name: '2.4. 选择与扩展模型', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '2.5. 训练', exact: true })).toBeVisible();

  // Collapsing chapter 2 hides 2.4 and 2.5 while keeping chapter 3 and 3.1 visible.
  await page.getByRole('button', { name: 'Collapse 2. 方法', exact: true }).click();
  await expect(page.getByRole('button', { name: '2.4. 选择与扩展模型', exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: '2.5. 训练', exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: '3. 实验', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '3.1. 零样本迁移', exact: true })).toBeVisible();
});

test('source mode exports original-only files before translation, navigation preserves running jobs, and Escape closes mobile drawer', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Import document', { exact: true }).setInputFiles({
    name: 'source-export.md', mimeType: 'text/markdown', buffer: Buffer.from('# Field Study\n\nA field study of coastal plants.\n'),
  });
  await expect(page.getByRole('heading', { name: 'source-export.md', level: 1 })).toBeVisible();

  // Bilingual mode keeps Download disabled before translation; Original mode allows immediate source export.
  const downloadButton = page.getByRole('button', { name: 'Download', exact: true });
  await expect(downloadButton).toBeDisabled();
  await page.getByRole('button', { name: 'Source', exact: true }).click();
  await expect(downloadButton).toBeEnabled();
  const downloadPromise = page.waitForEvent('download');
  await downloadButton.click();
  await page.getByRole('menuitem', { name: 'Markdown', exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('source-export-source.md');
  const { readFile } = await import('node:fs/promises');
  const content = await readFile((await download.path())!, 'utf8');
  expect(content).toContain('A field study of coastal plants.');
  expect(content).not.toContain('[Demo');

  // Navigating to another document does not cancel an in-flight translation job.
  await page.getByRole('button', { name: 'Bilingual', exact: true }).click();
  await page.getByLabel('Import document', { exact: true }).setInputFiles({
    name: 'second-doc.md', mimeType: 'text/markdown', buffer: Buffer.from('# Second\n\nAnother document.\n'),
  });
  await expect(page.getByRole('heading', { name: 'second-doc.md', level: 1 })).toBeVisible();

  let cancelCalls = 0;
  let pollCalls = 0;
  await page.route('**/api/jobs/*/cancel', async route => {
    cancelCalls++;
    await route.continue();
  });
  await page.route('**/api/jobs/*', async route => {
    if (route.request().method() === 'GET' && !route.request().url().endsWith('/cancel')) {
      pollCalls++;
      if (pollCalls === 1) {
        await route.fulfill({ status: 503, json: { error: 'Temporary blip' } });
        return;
      }
      await route.fulfill({ json: { id: 'mock-job', status: 'running', completed: 0, total: 2, progress: 0.2 } });
      return;
    }
    await route.continue();
  });
  await page.route('**/api/documents/*/translate', async route => {
    await route.fulfill({ status: 202, json: { jobId: 'mock-job' } });
  });

  await page.getByRole('button', { name: 'Translate document', exact: true }).click();
  await expect(page.locator('.translation-progress')).toBeVisible();
  await expect(page.locator('.translation-progress')).toHaveText('');
  // A single 503 poll blip retries without failing or cancelling.
  await expect.poll(() => pollCalls).toBeGreaterThanOrEqual(2);
  expect(cancelCalls).toBe(0);
  // Switching to another document stops local polling without sending /cancel to the server.
  await page.locator('.library-item', { hasText: 'source-export.md' }).first().locator('.library-open').click();
  await expect(page.getByRole('heading', { name: 'source-export.md', level: 1 })).toBeVisible();
  expect(cancelCalls).toBe(0);

  // Mobile drawer closes on Escape.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open library', exact: true }).click();
  await expect(page.locator('.sidebar.is-open')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.sidebar.is-open')).toHaveCount(0);
});

test('new document button opens file picker directly and dropping files onto the sidebar batch-imports them', async ({ page }) => {
  await page.goto('/');
  const addButton = page.getByRole('button', { name: 'New document', exact: true });
  const chooserPromise = page.waitForEvent('filechooser');
  await addButton.click();
  const chooser = await chooserPromise;
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await chooser.setFiles({
    name: 'active-doc.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Active Document\n\nCurrently reading.\n'),
  });
  await expect(page.getByRole('heading', { name: 'active-doc.md', level: 1 })).toBeVisible();

  // Dragging multiple files directly onto the sidebar shows the drop overlay and batch-adds them without leaving the current document.
  const dataTransfer = await page.evaluateHandle(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['# Batch One\n\nFirst body.\n'], 'batch-one.md', { type: 'text/markdown' }));
    dt.items.add(new File(['# Batch Two\n\nSecond body.\n'], 'batch-two.md', { type: 'text/markdown' }));
    return dt;
  });
  const sidebar = page.locator('.sidebar');
  await sidebar.dispatchEvent('dragenter', { dataTransfer });
  await sidebar.dispatchEvent('dragover', { dataTransfer });
  await expect(page.locator('.sidebar-drop-overlay')).toBeVisible();
  await sidebar.dispatchEvent('drop', { dataTransfer });
  await expect(page.locator('.sidebar-drop-overlay')).toHaveCount(0);

  await expect(page.locator('.library-item', { hasText: 'batch-one.md' })).toBeVisible();
  await expect(page.locator('.library-item', { hasText: 'batch-two.md' })).toBeVisible();
  // Currently open document remains uninterrupted.
  await expect(page.getByRole('heading', { name: 'active-doc.md', level: 1 })).toBeVisible();
});

test('leaving full screen does not slide the text, and a long error leaves the toolbar and headings free', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Import document', { exact: true }).setInputFiles({ name: 'fullscreen-error.md', mimeType: 'text/markdown', buffer: Buffer.from(LONG_NOTES) });
  await expect(page.getByRole('heading', { name: 'fullscreen-error.md', level: 1 })).toBeVisible();
  await page.getByRole('group', { name: 'Sidebar view', exact: true }).getByRole('button', { name: 'Contents', exact: true }).click();
  await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
  await page.waitForTimeout(400);
  const textLeft = () => page.locator('.reading-block').first().evaluate(element => Math.round(element.getBoundingClientRect().left));
  const left = await textLeft();
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await expect.poll(() => isFullscreen(page)).toBe(true);
  await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
  await expect.poll(() => page.locator('.sidebar').evaluate(element => element.getBoundingClientRect().left)).toBe(0);

  await page.route('**/translate', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The translation service gave a long answer about what went wrong. '.repeat(12) }) }));
  await page.locator('.translation-bar .button.primary').click();
  await expect(page.locator('.message.error')).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.outline-item', { hasText: 'Section 6' }).click();
  const edges = () => page.evaluate(() => {
    const at = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    const heading = [...document.querySelectorAll('.paper .block-heading')].find(element => element.textContent!.includes('Section 6'))!;
    return { error: at('.message.error').bottom, toolbar: at('.translation-toolbar').top, toolbarEnd: at('.translation-toolbar').bottom, heading: heading.getBoundingClientRect().top };
  });
  await expect.poll(async () => { const { toolbarEnd, heading } = await edges(); return heading >= toolbarEnd && heading < toolbarEnd + 60; }).toBe(true);
  const { error, toolbar } = await edges();
  expect(toolbar).toBeGreaterThanOrEqual(error - 1);
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  // Watched on every frame, since the sidebar used to push the text aside and slide back.
  await page.evaluate(() => {
    const seen = new Set<number>();
    const watch = () => { seen.add(Math.round(document.querySelector('.reading-block')!.getBoundingClientRect().left)); requestAnimationFrame(watch); };
    watch();
    Object.assign(window, { textLefts: seen });
  });
  await page.getByRole('button', { name: 'Exit full screen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => [...(window as unknown as { textLefts: Set<number> }).textLefts])).toEqual([left]);
});

test('lists read as groups, code and emphasis show as type, and a boxed passage shares one bare frame', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Import document', { exact: true }).setInputFiles({ name: 'structure.md', mimeType: 'text/markdown', buffer: Buffer.from('# Structure\n\nBefore the list.\n\n- Run `gofmt` on *every* file\n  - A nested item\n- Another item\n\nAfter the list.\n\nPolicy evaluation\n\nStep by step\n') });
  await expect(page.locator('.reading-block.block-list')).toHaveCount(3);
  await expect(page.locator('.list-marker')).toHaveText(['•', '•', '•']);
  const first = page.locator('.block-list').first();
  await expect(first.locator('code')).toHaveText('gofmt');
  await expect(first.locator('em')).toHaveText('every');
  await expect(first).not.toContainText('`');
  const gap = (locator: ReturnType<typeof page.locator>) => locator.evaluate(element => parseFloat(getComputedStyle(element).marginBottom));
  expect(await gap(first)).toBeLessThan(await gap(page.locator('.block-paragraph').first()));
  const left = (index: number) => page.locator('.list-marker').nth(index).evaluate(element => element.getBoundingClientRect().left);
  expect(await left(1)).toBeGreaterThan(await left(0) + 10);

  const id = new URL(page.url()).searchParams.get('document');
  await page.route(`**/api/documents/${id}**`, async route => {
    const response = await route.fetch(), record = await response.json();
    for (const block of record.document?.blocks ?? []) if (/^(Policy|Step)/.test(block.text)) block.box = 1;
    await route.fulfill({ response, json: record });
  });
  await page.reload();
  const boxed = page.locator('.reading-block.boxed');
  await expect(boxed).toHaveCount(2);
  const frame = (index: number) => boxed.nth(index).evaluate(element => { const style = getComputedStyle(element); return [style.borderTopWidth, style.borderBottomWidth, style.borderLeftWidth, element.getBoundingClientRect().top, element.getBoundingClientRect().bottom] as const; });
  const [top, bottom] = [await frame(0), await frame(1)];
  expect([top.slice(0, 3), bottom.slice(0, 3)]).toEqual([['1px', '0px', '1px'], ['0px', '1px', '1px']]);
  expect(Math.abs(Number(top[4]) - Number(bottom[3]))).toBeLessThan(1);
  // The frame is a hairline and nothing more: no label, badge or counter.
  await expect(boxed.first()).toHaveText('Policy evaluation');
  await expect(page.locator('.boxed small, .boxed .badge, .chapter-banner')).toHaveCount(0);
});
