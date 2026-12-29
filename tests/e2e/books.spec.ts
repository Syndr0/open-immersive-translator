import { expect, test } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { readFile } from 'node:fs/promises';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function buildE2eTextbookEpub(): Buffer {
  const container = `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  const opf = `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:uuid:e2e-book</dc:identifier><dc:title>Calculus Textbook</dc:title><dc:creator>L. Euler</dc:creator><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="fig" href="images/graph.png" media-type="image/png"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`;
  const nav = `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">Chapter 1: Derivatives</a></li><li><a href="c2.xhtml">Chapter 2: Integrals</a></li></ol></nav></body></html>`;
  const c1 = `<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter 1: Derivatives</h1><p>The derivative measures instantaneous rate of change <math><semantics><mi>f</mi><annotation encoding="application/x-tex">f'(x)</annotation></semantics></math>.</p><figure><img src="images/graph.png" alt="Slope"/><figcaption>Figure 1: Tangent line.</figcaption></figure></body></html>`;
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

test('import EPUB textbook in Books view, navigate chapters, translate chapter then resume book, and export EPUB', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');

  // Books are a shelf of their own in the sidebar.
  await page.getByRole('button', { name: 'Books', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Books', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Drop a book or textbook here' })).toBeVisible();

  await page.getByLabel('Import book', { exact: true }).setInputFiles({
    name: 'calculus-textbook.epub',
    mimeType: 'application/epub+zip',
    buffer: buildE2eTextbookEpub(),
  });

  // Opens on Chapter 1 with book title, TOC, KaTeX math, and embedded figure.
  await expect(page.getByRole('heading', { name: 'Calculus Textbook', level: 1 })).toBeVisible();
  const toc = page.getByRole('complementary', { name: 'Chapters' });
  await expect(toc).toBeVisible();
  await expect(toc.getByRole('button', { name: /Chapter 1: Derivatives/ })).toBeVisible();
  await expect(toc.getByRole('button', { name: /Chapter 2: Integrals/ })).toBeVisible();
  await expect(page.locator('.block-paragraph .source-content .katex')).toHaveCount(1);
  await expect(page.locator('.figure-image')).toBeVisible();

  // Translate Chapter 1 only.
  await page.getByRole('button', { name: 'Translate chapter', exact: true }).click();
  await expect(page.locator('.translated-content').first()).toContainText('[Demo');
  await expect(page.getByRole('button', { name: 'Translate chapter', exact: true })).toHaveCount(0);
  // Book still has Chapter 2 left, so Continue book is shown.
  await expect(page.getByRole('button', { name: 'Continue book', exact: true })).toBeVisible();

  // Navigate to Chapter 2 via Next chapter button and verify display math renders.
  await page.locator('.chapter-nav-button.next').click();
  await expect(page).toHaveURL(/chapter=ch-2/);
  await expect(page.getByText('The fundamental theorem links derivatives and integrals.')).toBeVisible();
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

  // Reloading restores the same book, chapter, and saved translations.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Calculus Textbook', level: 1 })).toBeVisible();
  await expect(page.getByText('The fundamental theorem links derivatives and integrals.', { exact: true })).toBeVisible();
  await expect(page.locator('.translated-content').first()).toContainText('[Demo');
  expect(errors).toEqual([]);
});
