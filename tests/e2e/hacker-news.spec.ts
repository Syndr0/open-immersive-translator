import { chromium, expect, test, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

// A Hacker News discussion page: tables, a "user 6 hours ago | next [–]" meta
// line above each comment, and each comment's first paragraph as bare text in
// .commtext before its <p> elements.
const fixture = readFile(resolve('tests/e2e/fixtures/hacker-news-item.html'), 'utf8');
// /newcomments: each comment header ends with "| on: <story title>".
const newComments = readFile(resolve('tests/e2e/fixtures/hacker-news-newcomments.html'), 'utf8');
const spacer = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const usernames = ['quietgardener', 'thetrustworthy', 'nightowl', 'paperplane'];
const demo = (text: string) => `[Demo · zh-Hans] ${text}`;
const lead = (text: string) => [`text: ${text}`, `translation: ${demo(text)}`];
const paragraph = (text: string) => [`P: ${text}`, `translation: ${demo(text)}`];

// Each comment's text in page order: a bare first paragraph, then <p> and <pre> blocks.
const comments: Record<string, string[]> = {
  47000001: [
    ...lead('I tried this on a long essay last night, and reading each paragraph with its translation right below it kept me from losing my place.'),
    ...paragraph('One thing I would change: a translation should never drift away from its paragraph. If it ends up at the bottom of a long comment, you have to scroll back and forth to match the two.'),
    ...paragraph('The design notes explain why links and emphasis stay intact.'),
  ],
  // A single bare paragraph: the block itself, so its translation follows the block.
  47000002: ['text: Agreed. Keeping every translation next to its source paragraph is what makes a bilingual view worth using.'],
  47000003: [
    ...lead('You can try it on any page with two commands:'),
    'PRE: npm install npm start',
    ...paragraph('Then open an article and press the button on the edge of the page.'),
  ],
  47000004: [
    ...lead('Does it keep up with pages that load more comments as you scroll?'),
    ...paragraph('I mostly read long discussion threads, so that matters more to me than raw speed.'),
  ],
};

async function withExtension(testInfo: TestInfo, run: (context: BrowserContext, inputs: string[]) => Promise<void>): Promise<void> {
  // A fresh automated Chromium profile with the actual unpacked extension, as in native-extension.spec.ts.
  const backendUrl = testInfo.project.use.baseURL!;
  const profile = await mkdtemp(join(tmpdir(), 'oit-hn-e2e-'));
  const extensionPath = resolve('apps/extension/dist');
  const errors: string[] = [];
  const inputs: string[] = [];
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    context.on('weberror', event => { errors.push(event.error().message); });
    context.on('console', message => {
      if (message.type() === 'error' && message.location().url.startsWith('chrome-extension://')) errors.push(message.text());
    });
    context.on('request', outgoing => {
      if (outgoing.method() === 'POST' && outgoing.url() === `${backendUrl}/api/translation-jobs`) inputs.push(...outgoing.postDataJSON().segments.map((segment: { text: string }) => segment.text));
    });
    let [worker] = context.serviceWorkers();
    worker ||= await context.waitForEvent('serviceworker');
    await worker.evaluate(async backend => {
      await chrome.storage.local.set({ settings: { backendUrl: backend, readerUrl: backend, sourceLanguage: 'auto', targetLanguage: 'zh-Hans', theme: 'subtle' } });
    }, backendUrl);
    await run(context, inputs);
    expect(errors).toEqual([]);
  } finally {
    await testInfo.attach('hacker-news-diagnostics', { body: JSON.stringify({ extensionPath, errors, inputs }, null, 2), contentType: 'application/json' });
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
}

/** Serve the fixtures as /item and /newcomments on the given host; the spacer GIF for indentation, nothing else. */
async function openPage(context: BrowserContext, host: string, path = '/item?id=47000000'): Promise<Page> {
  const pages: Record<string, string> = { '/item': await fixture, '/newcomments': await newComments };
  await context.route(`https://${host}/**`, route => {
    const { pathname } = new URL(route.request().url());
    if (pages[pathname]) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: pages[pathname] });
    if (pathname === '/s.gif') return route.fulfill({ contentType: 'image/gif', body: spacer });
    return route.fulfill({ status: 404, body: '' });
  });
  const page = await context.newPage();
  await page.goto(`https://${host}${path}`);
  return page;
}

async function translate(page: Page): Promise<void> {
  const launcher = page.locator('[data-oit-launcher]');
  await launcher.getByRole('button', { name: 'Translate this page', exact: true }).click();
  await expect(launcher.getByRole('status')).toHaveText(/^(\d+) of \1 paragraphs translated$/);
  await expect(page.locator('[data-oit-pending="true"]')).toHaveCount(0);
}

/** A comment's text block as [kind: text] entries, plus a translation placed right after the block. */
function commentLayout(page: Page, id: string): Promise<string[]> {
  return page.evaluate(commentId => {
    const block = document.getElementById(commentId)!.querySelector('.commtext')!;
    const text = (node: Node) => node.textContent!.replace(/\s+/g, ' ').trim();
    const entries: string[] = [];
    let run = '';
    const flush = () => { if (run.trim()) entries.push(`text: ${run.replace(/\s+/g, ' ').trim()}`); run = ''; };
    for (const node of block.childNodes) {
      const element = node.nodeType === 1 ? node as Element : undefined;
      if (element?.matches('[data-oit-owned]')) { flush(); entries.push(`translation: ${text(element)}`); }
      else if (element && ['P', 'PRE'].includes(element.tagName)) { flush(); entries.push(`${element.tagName}: ${text(element)}`); }
      else run += node.textContent;
    }
    flush();
    const after = block.nextElementSibling;
    if (after?.matches('[data-oit-owned]')) entries.push(`after block: ${text(after)}`);
    return entries;
  }, id);
}

test('Hacker News comments are translated paragraph by paragraph, leaving usernames and meta lines alone', async ({ request }, testInfo) => {
  const health = await (await request.get('/api/health')).json();
  expect(health.provider.kind).toBe('demo');
  await withExtension(testInfo, async (context, inputs) => {
    const page = await openPage(context, 'news.ycombinator.com');
    const tree = page.locator('table.comment-tree');
    const originalTree = await tree.innerHTML();
    const metaLines = page.locator('td.default > div:first-child');
    const originalMeta = await metaLines.evaluateAll(lines => lines.map(line => line.outerHTML));
    const originalSubtext = await page.locator('td.subtext').innerHTML();
    await translate(page);

    // Each paragraph's translation sits right below that paragraph, the bare first one included.
    for (const [id, layout] of Object.entries(comments)) {
      const expected = id === '47000002' ? [...layout, `after block: ${demo(layout[0]!.slice('text: '.length))}`] : layout;
      expect(await commentLayout(page, id), `comment ${id}`).toEqual(expected);
    }
    await expect(page.locator('.commtext a[href="https://example.com/notes"]')).toHaveCount(2);
    await expect(page.locator('.commtext pre + [data-oit-owned]')).toHaveCount(0);

    // Usernames, the story's "points by" line, comment meta lines and reply links are never sent or changed.
    const sent = inputs.join('\n');
    for (const name of usernames) expect(sent).not.toContain(name);
    expect(sent).not.toMatch(/hours ago|points|favorite|reply|\[–\]/);
    await expect(page.locator('.hnuser')).toHaveText([usernames[1]!, ...usernames]);
    expect(await metaLines.evaluateAll(lines => lines.map(line => line.outerHTML))).toEqual(originalMeta);
    expect(await metaLines.evaluateAll(lines => lines.every(line => line.nextElementSibling?.tagName === 'BR'))).toBe(true);
    expect(await page.locator('td.subtext').innerHTML()).toBe(originalSubtext);
    await expect(page.locator('.comhead [data-oit-owned], .subtext [data-oit-owned], .reply [data-oit-owned], .reply + [data-oit-owned]')).toHaveCount(0);
    // The story title is still translated, without its (site) label.
    await expect(page.locator('td.title [data-oit-owned]')).toHaveText(demo('Show HN: A reader that keeps each translation beside its paragraph'));

    await page.locator('[data-oit-launcher]').getByRole('button', { name: 'Restore original page' }).click();
    await expect(page.locator('[data-oit-owned="translation"]')).toHaveCount(0);
    expect(await tree.innerHTML()).toBe(originalTree);
  });
});

test('on Hacker News, the story title in each comment header is translated below the header, without the rest of it', async ({}, testInfo) => {
  await withExtension(testInfo, async (context, inputs) => {
    const page = await openPage(context, 'news.ycombinator.com', '/newcomments');
    const tree = page.locator('table.comment-tree');
    const originalTree = await tree.innerHTML();
    const headers = page.locator('td.default > div:first-child');
    const originalHeaders = await headers.evaluateAll(lines => lines.map(line => line.outerHTML));
    await page.addStyleTag({ content: 'html { zoom: 1.3 }' });
    await translate(page);

    // Only "on:" and the title (as live HN cuts it) are sent from each header, between the bare "|" separators.
    const titles = ['Why bilingual readers keep their place better', 'A field guide to reading long technical threads in...'];
    for (const title of titles) expect(inputs).toContainEqual(`|  |  |  on: [[OIT_OPEN_0]]${title}[[OIT_CLOSE_0]]`);
    const sent = inputs.join('\n');
    for (const meta of ['quietgardener', 'nightowl', 'minutes ago', 'parent', 'context']) expect(sent).not.toContain(meta);
    // Its translation sits right below the header, above the comment, without covering either, zoomed or not.
    await expect(page.locator('td.default > div:first-child + [data-oit-owned="translation"]')).toHaveText(titles.map(title => new RegExp(`^\\[Demo · zh-Hans\\] \\|\\s+\\|\\s+\\|\\s+on: ${title.replace(/[.]/g, '\\.')}$`)));
    expect(await page.locator('td.default > div:first-child + [data-oit-owned] a').evaluateAll(links => links.map(link => link.getAttribute('href')))).toEqual(['item?id=47090000', 'item?id=47090001']);
    for (const zoom of ['1.3', '1']) {
      await page.evaluate(value => { document.documentElement.style.zoom = value; }, zoom);
      const gaps = await headers.evaluateAll(lines => lines.map(line => {
        const [source, below, next] = [line, line.nextElementSibling!, line.parentElement!.querySelector('.comment')!].map(element => element.getBoundingClientRect());
        return { overSource: source.bottom - below.top, overComment: below.bottom - next.top };
      }));
      for (const gap of gaps) {
        expect(gap.overSource, `zoom ${zoom}`).toBeLessThanOrEqual(0);
        expect(gap.overComment, `zoom ${zoom}`).toBeLessThanOrEqual(0);
      }
    }
    expect(await headers.evaluateAll(lines => lines.map(line => line.outerHTML))).toEqual(originalHeaders);
    await expect(page.locator('.comhead [data-oit-owned]')).toHaveCount(0);
    await expect(page.locator('.commtext + [data-oit-owned]')).toHaveText([
      demo('Reading each paragraph with its translation right below it is the only way I can follow long threads.'),
      demo('The trick is to keep the original text exactly where it was.'),
    ]);

    await page.locator('[data-oit-launcher]').getByRole('button', { name: 'Restore original page' }).click();
    await expect(page.locator('[data-oit-owned="translation"]')).toHaveCount(0);
    expect(await tree.innerHTML()).toBe(originalTree);
  });
});

test('on other sites a meta line with a negative bottom margin gets its translation below it, zoomed or not', async ({}, testInfo) => {
  // The same markup on a host without a site rule takes the generic path: the
  // meta line is translated, and the translation used to be drawn 8px (10.4px
  // at zoom 1.3) over the original line by the copied margin-bottom:-10px.
  await withExtension(testInfo, async context => {
    const page = await openPage(context, 'forum.example');
    await page.addStyleTag({ content: 'html { zoom: 1.3 }' });
    await translate(page);
    expect(await commentLayout(page, '47000001')).toEqual(comments[47000001]);
    const gaps = () => page.locator('td.default > div:first-child').evaluateAll(lines => lines.map(line => {
      const translation = line.nextElementSibling!, comment = line.parentElement!.querySelector('.comment')!;
      if (!translation.matches('[data-oit-owned]')) return null;
      const [source, below, next] = [line, translation, comment].map(element => element.getBoundingClientRect());
      return { overSource: Math.round((source.bottom - below.top) * 10) / 10, overComment: Math.round((below.bottom - next.top) * 10) / 10 };
    }));
    for (const zoom of ['1.3', '1']) {
      await page.evaluate(value => { document.documentElement.style.zoom = value; }, zoom);
      const measured = await gaps();
      expect(measured, `zoom ${zoom}`).toHaveLength(4);
      for (const gap of measured) {
        expect(gap, `zoom ${zoom}`).not.toBeNull();
        expect(gap!.overSource, `zoom ${zoom}`).toBeLessThanOrEqual(0);
        expect(gap!.overComment, `zoom ${zoom}`).toBeLessThanOrEqual(0);
      }
    }
  });
});
