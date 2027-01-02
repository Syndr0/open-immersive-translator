import { expect, test } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { readFile } from 'node:fs/promises';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function buildE2eTextbookEpub(): Buffer {
  const container = `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  const opf = `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:uuid:e2e-book</dc:identifier><dc:title>Calculus Textbook</dc:title><dc:creator>L. Euler</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="fig" href="images/graph.png" media-type="image/png"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`;
  const nav = `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">Chapter 1: Derivatives</a></li><li><a href="c2.xhtml">Chapter 2: Integrals</a></li></ol></nav></body></html>`;
  const c1 = `<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter 1: Derivatives</h1><p>Written by Ada Lovelace and Alan Turing</p><h2>Instantaneous Rate</h2><p>The derivative measures instantaneous rate of change <math><semantics><mi>f</mi><annotation encoding="application/x-tex">f'(x)</annotation></semantics></math>.</p><h3>NOTE</h3><figure><img src="images/graph.png" alt="Slope"/><figcaption>Figure 1: Tangent line.</figcaption></figure></body></html>`;
  const c2 = `<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter 2: Integrals</h1><p>The fundamental theorem links derivatives and integrals.</p><math display="block"><semantics><mi>I</mi><annotation encoding="application/x-tex">\\int_a^b f(x)\\,dx = F(b) - F(a)</annotation></semantics></math></body></html>`;
  return Buffer.from(zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(container),
    'OEBPS/content.opf': strToU8(opf),
    'OEBPS/nav.xhtml': strToU8(nav),
    'OEBPS/c1.xhtml': strToU8(c1),
    'OEBPS/c2.xhtml': strToU8(c2),
    'OEBPS/images/graph.png': new Uint8Array(PNG),
  }));
}

test('import EPUB textbook in unified Library, stay on Library, show its chapters in Contents, translate, and export EPUB', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');

  // Single unified sidebar: Library and Contents only (no separate Books tab or format hint).
  const sidebarSwitch = page.getByRole('group', { name: 'Sidebar view', exact: true });
  await expect(sidebarSwitch.getByRole('button')).toHaveText(['Library', 'Contents']);
  await expect(page.locator('.dropzone-hint')).toHaveCount(0);

  await page.getByLabel('Import document', { exact: true }).setInputFiles({
    name: 'calculus-textbook.epub',
    mimeType: 'application/epub+zip',
    buffer: buildE2eTextbookEpub(),
  });

  // Opens on Chapter 1 and leaves the sidebar on Library (no second Chapters drawer).
  await expect(page.getByRole('heading', { name: 'Calculus Textbook', level: 1 })).toBeVisible();
  await expect(page.locator('.book-toc')).toHaveCount(0);
  await expect(page.locator('.chapter-banner')).toHaveCount(0);
  const contents = page.getByRole('navigation', { name: 'Contents', exact: true });
  const book = page.locator('.library-item.selected');
  await expect(book.locator('small')).toHaveText('EPUB');
  // Clicking a book, from a paper too, opens it without leaving Library.
  await page.getByLabel('Import document', { exact: true }).setInputFiles({ name: 'beside-the-book.md', mimeType: 'text/markdown', buffer: Buffer.from('# Beside the book\n\nA short note.\n') });
  await expect(page.getByRole('heading', { name: 'beside-the-book.md', level: 1 })).toBeVisible();
  await page.locator('.library-item', { hasText: 'calculus-textbook' }).first().click();
  await expect(page.getByRole('heading', { name: 'Calculus Textbook', level: 1 })).toBeVisible();
  await expect(sidebarSwitch.getByRole('button', { name: 'Library', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(contents).toHaveCount(0);
  await sidebarSwitch.getByRole('button', { name: 'Contents', exact: true }).click();
  await expect(contents).toBeVisible();
  // Active chapter expands its non-duplicate subsections and drops callout noise ("NOTE"), with zero counters.
  await expect(contents.locator('.outline-item')).toHaveText([
    'Chapter 1: Derivatives',
    'Instantaneous Rate',
    'Chapter 2: Integrals',
  ]);
  await expect(contents.getByRole('button', { name: 'Chapter 1: Derivatives', exact: true })).toHaveAttribute('aria-current', 'location');
  await expect(page.locator('.block-paragraph .source-content .katex')).toHaveCount(1);
  await expect(page.locator('.figure-image')).toBeVisible();

  // Unified Library lists the EPUB cleanly with only its format label (no chapter count small text).
  await sidebarSwitch.getByRole('button', { name: 'Library', exact: true }).click();
  await expect(page.locator('.library-item.selected small')).toHaveText('EPUB');
  await sidebarSwitch.getByRole('button', { name: 'Contents', exact: true }).click();

  // Translate Chapter 1 only.
  await page.getByRole('button', { name: 'Translate chapter', exact: true }).click();
  await expect(page.locator('.translated-content').first()).toContainText('[Demo');
  await expect(page.getByRole('button', { name: 'Translate chapter', exact: true })).toHaveCount(0);
  // The byline stays in the original, and the finished chapter now goes by its translated name.
  await expect(page.locator('.block-paragraph', { hasText: 'Written by Ada Lovelace and Alan Turing' }).locator('.translated-content')).toHaveCount(0);
  const chapterRows = contents.locator('.outline-chapter > .outline-row .outline-item');
  await expect(chapterRows).toHaveText(['[Demo · zh-Hans] Chapter 1: Derivatives', 'Chapter 2: Integrals']);
  await page.getByRole('button', { name: 'Source', exact: true }).click();
  await expect(chapterRows).toHaveText(['Chapter 1: Derivatives', 'Chapter 2: Integrals']);
  await page.getByRole('button', { name: 'Bilingual', exact: true }).click();
  const listTop = () => contents.locator('.outline-item').first().evaluate(element => element.getBoundingClientRect().top);
  const topWithSections = await listTop();
  // Book still has Chapter 2 left, so Continue book is shown.
  await expect(page.getByRole('button', { name: 'Continue book', exact: true })).toBeVisible();

  // Navigate to Chapter 2 via Next chapter button (no redundant "Next" small label) and verify display math renders.
  const nextButton = page.locator('.chapter-nav-button.next');
  await expect(nextButton.locator('small')).toHaveCount(0);
  await nextButton.click();
  await expect(page).toHaveURL(/chapter=ch-2/);
  await expect(contents.getByRole('button', { name: 'Chapter 2: Integrals', exact: true })).toHaveAttribute('aria-current', 'location');
  await expect(page.getByText('The fundamental theorem links derivatives and integrals.')).toBeVisible();
  // A chapter without sections has no fold button; the list must not move for it.
  await expect(contents.locator('.outline-item')).toHaveCount(2);
  expect(await listTop()).toBe(topWithSections);
  await expect(page.locator('.block-formula .katex')).toHaveCount(1);
  await expect(page.locator('.translated-content')).toHaveCount(0);

  // Resume translating the rest of the book.
  await page.getByRole('button', { name: 'Continue book', exact: true }).click();
  await expect(page.locator('.translated-content').first()).toContainText('[Demo');
  await expect(page.getByRole('button', { name: /Translate|Continue/ })).toHaveCount(0);

  // Download menu for books offers EPUB, Markdown, HTML; EPUB downloads cleanly.
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['EPUB', 'Markdown', 'HTML']);
  await page.getByRole('menuitem', { name: 'EPUB', exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/calculus-textbook-zh-CN-dual\.epub$/);
  const savedPath = await download.path();
  expect(savedPath).toBeTruthy();
  const bytes = await readFile(savedPath!);
  expect(bytes.subarray(0, 4).toString('binary')).toBe('PK\x03\x04');
  expect(bytes.subarray(30, 58).toString('ascii')).toBe('mimetypeapplication/epub+zip');

  // Reloading restores the same book, chapter and saved translations.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Calculus Textbook', level: 1 })).toBeVisible();
  await expect(sidebarSwitch.getByRole('button', { name: 'Library', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('The fundamental theorem links derivatives and integrals.', { exact: true })).toBeVisible();
  await expect(page.locator('.translated-content').first()).toContainText('[Demo');
  expect(errors).toEqual([]);
});

test('another chapter opens from the sidebar without leaving full screen', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Import document', { exact: true }).setInputFiles({ name: 'fullscreen-textbook.epub', mimeType: 'application/epub+zip', buffer: buildE2eTextbookEpub() });
  await expect(page.getByRole('heading', { name: 'Calculus Textbook', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await expect(page.locator('.sidebar')).toBeHidden();
  await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
  await page.getByRole('group', { name: 'Sidebar view', exact: true }).getByRole('button', { name: 'Contents', exact: true }).click();
  const contents = page.getByRole('navigation', { name: 'Contents', exact: true });
  await contents.getByRole('button', { name: 'Chapter 2: Integrals', exact: true }).click();
  await expect(page.locator('.paper')).toContainText('The fundamental theorem links derivatives and integrals.');
  await expect(contents.getByRole('button', { name: 'Chapter 2: Integrals', exact: true })).toHaveAttribute('aria-current', 'location');
  expect(await page.evaluate(() => document.fullscreenElement === document.documentElement)).toBe(true);
  await expect(page.locator('.sidebar')).toBeVisible();
});
