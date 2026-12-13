import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';

async function installChromeTransport(page: Page): Promise<void> {
  // Emulate only the Chrome message transport. The bundled content script,
  // browser DOM/observers and translation HTTP backend are real.
  await page.addInitScript(() => {
    const state = window as unknown as { __oitListeners: Array<(message: unknown, sender: unknown, respond: (reply: unknown) => void) => void>; chrome: unknown };
    state.__oitListeners = [];
    state.chrome = { runtime: {
      onMessage: { addListener: (listener: typeof state.__oitListeners[number]) => state.__oitListeners.push(listener) },
      sendMessage: async (message: { type: string; segments?: unknown; targetLanguage?: string; sourceLanguage?: string; jobId?: string }) => {
        if (message.type === 'oit:launcher-start' || message.type === 'oit:launcher-restore') {
          return new Promise(resolveReply => {
            for (const listener of state.__oitListeners) listener(message.type === 'oit:launcher-start'
              ? { type: 'oit:start', settings: { targetLanguage: 'zh-Hans', sourceLanguage: 'auto', theme: 'subtle' } }
              : { type: 'oit:restore' }, {}, resolveReply);
          });
        }
        let response: Response;
        if (message.type === 'oit:translation-start') response = await fetch('/api/translation-jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message) });
        else if (message.type === 'oit:translation-status') response = await fetch(`/api/jobs/${message.jobId}`);
        else if (message.type === 'oit:translation-cancel') response = await fetch(`/api/jobs/${message.jobId}/cancel`, { method: 'POST' });
        else return {};
        return response.json();
      },
    } };
  });
}

async function installBuiltTranslator(page: Page): Promise<void> {
  await page.addStyleTag({ path: resolve('apps/extension/dist/content.css') });
  await page.addScriptTag({ path: resolve('apps/extension/dist/content.js') });
}

async function startBuiltTranslator(page: Page): Promise<void> {
  await installBuiltTranslator(page);
  await page.evaluate(() => {
    const state = window as unknown as { __oitListeners: Array<(message: unknown, sender: unknown, respond: (reply: unknown) => void) => void> };
    for (const listener of state.__oitListeners) listener({ type: 'oit:start', settings: { targetLanguage: 'zh-Hans', sourceLanguage: 'auto', theme: 'subtle' } }, {}, () => {});
  });
}

test('built content script translates through the backend and restores original DOM', async ({ page }) => {
  await page.route('**/web-fixture', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><body>
    <main><h1>Open tools for readers</h1><p id="intro">Read <a href="https://example.org/research">this research</a> and keep <code>npm test</code> intact.</p><pre>const untouched = true;</pre></main>
  </body></html>` }));
  await installChromeTransport(page);
  await page.goto('/web-fixture');
  const original = await page.locator('#intro').innerHTML();
  await startBuiltTranslator(page);
  await expect(page.locator('[data-oit-owned="translation"]')).toHaveCount(2);
  await expect(page.locator('#intro + [data-oit-owned]')).toContainText('[Demo');
  await expect(page.locator('#intro + [data-oit-owned] a')).toHaveAttribute('href', 'https://example.org/research');
  await expect(page.locator('#intro + [data-oit-owned] code')).toHaveText('npm test');
  expect(await page.locator('#intro').innerHTML()).toBe(original);

  await page.evaluate(() => {
    const paragraph = document.createElement('p');
    paragraph.id = 'dynamic'; paragraph.textContent = 'New content should become bilingual too.';
    document.querySelector('main')!.append(paragraph);
  });
  await expect(page.locator('#dynamic + [data-oit-owned]')).toContainText('[Demo');
  await page.evaluate(() => {
    const state = window as unknown as { __oitListeners: Array<(message: unknown, sender: unknown, respond: (reply: unknown) => void) => void> };
    for (const listener of state.__oitListeners) listener({ type: 'oit:restore' }, {}, () => {});
  });
  await expect(page.locator('[data-oit-owned="translation"]')).toHaveCount(0);
  expect(await page.locator('#intro').innerHTML()).toBe(original);
  await expect(page.locator('pre')).toHaveText('const untouched = true;');
});

test('built website translation retains page typography and safe identities while excluding hidden labels', async ({ page }) => {
  const inputs: Array<{ id: string; text: string }> = [];
  await page.route('**/api/translation-jobs', async route => {
    inputs.push(...route.request().postDataJSON().segments);
    await route.continue();
  });
  await page.route('**/arxiv-style-fixture', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head><style>
    body { margin: 0; color: #333; font: 16px/1.5 Georgia, serif; }
    nav { background: #242424; color: #fff; padding: 12px 24px; }
    main { max-width: 900px; margin: 24px auto; }
    h1 { font: 700 40px/1.15 Georgia, serif; margin: 18px 0 24px; }
    blockquote { margin: 24px 56px; font-style: italic; }
    .descriptor { display: none; }
    .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; }
    .skip-link { position: absolute; left: -10000px; top: 0; }
  </style></head><body>
    <a class="skip-link" href="#main">SKIP_LINK_SENTINEL</a>
    <nav id="dark-nav">Research tools for everyone</nav>
    <main id="main">
      <h1 id="paper-title"><span class="descriptor">Title:</span> Open methods for scientific readers</h1>
      <section><span class="descriptor">Abstract:</span><p id="abstract-summary">Read <a id="research-link" href="https://example.org/research" target="_blank" onclick="window.unsafeClick = true">this research</a> and keep <code id="source-code" onclick="window.unsafeCode = true">npm test</code> and <math id="source-equation"><mi>x</mi><mo>=</mo><mn>1</mn></math> intact.<span aria-hidden="true">ARIA_HIDDEN_SENTINEL</span><span class="sr-only">SCREEN_READER_SENTINEL</span></p></section>
      <blockquote id="quotation">Open knowledge should remain accessible to every reader.</blockquote>
      <p hidden>HIDDEN_PARAGRAPH_SENTINEL</p>
    </main>
  </body></html>` }));
  await installChromeTransport(page);
  await page.goto('/arxiv-style-fixture');
  const original = await page.locator('#abstract-summary').innerHTML();
  await startBuiltTranslator(page);
  await expect(page.locator('[data-oit-owned="translation"]')).toHaveCount(4);
  await expect(page.locator('[data-oit-pending="true"]')).toHaveCount(0);

  const title = page.locator('#paper-title + [data-oit-owned="translation"]');
  await expect(title).toContainText('[Demo');
  await expect(title).toHaveCSS('font-size', '40px');
  await expect(title).toHaveCSS('font-weight', '700');
  const navigation = page.locator('#dark-nav + [data-oit-owned="translation"]');
  await expect(navigation).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(navigation).toHaveCSS('background-color', 'rgb(36, 36, 36)');
  const quotation = page.locator('#quotation + [data-oit-owned="translation"]');
  await expect(quotation).toHaveCSS('margin-left', '56px');
  const sourceBox = await page.locator('#quotation').boundingBox();
  const translatedBox = await quotation.boundingBox();
  expect(sourceBox).not.toBeNull(); expect(translatedBox).not.toBeNull();
  expect(translatedBox!.x).toBeCloseTo(sourceBox!.x, 1);

  const paragraph = page.locator('#abstract-summary + [data-oit-owned="translation"]');
  await expect(paragraph.locator('a')).toHaveAttribute('href', 'https://example.org/research');
  await expect(paragraph.locator('a')).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(paragraph.locator('a')).not.toHaveAttribute('onclick');
  await expect(paragraph.locator('code')).toHaveText('npm test');
  await expect(paragraph.locator('code')).not.toHaveAttribute('onclick');
  await expect(paragraph.locator('math')).toHaveText('x=1');
  await expect(page.locator('#research-link')).toHaveCount(1);
  await expect(page.locator('#source-code')).toHaveCount(1);
  await expect(page.locator('#source-equation')).toHaveCount(1);
  expect(await page.locator('#abstract-summary').innerHTML()).toBe(original);
  const sent = JSON.stringify(inputs);
  expect(inputs).toHaveLength(4);
  expect(sent).not.toMatch(/Title:|Abstract:|ARIA_HIDDEN_SENTINEL|SCREEN_READER_SENTINEL|SKIP_LINK_SENTINEL|HIDDEN_PARAGRAPH_SENTINEL|npm test|x=1/);
  expect(sent).toContain('[[OIT_KEEP_');
  expect(await page.locator('[data-oit-owned="translation"]').allTextContents()).not.toEqual(expect.arrayContaining([expect.stringMatching(/Title:|Abstract:|SENTINEL/)]));

  await page.getByRole('button', { name: 'Restore original page' }).click();
  await expect(page.locator('[data-oit-owned]:not([data-oit-owned="launcher"])')).toHaveCount(0);
  await expect(page.locator('[data-oit-launcher]')).toHaveCount(1);
  expect(await page.locator('#abstract-summary').innerHTML()).toBe(original);
});

test('built website translation shows partial progress and Restore cancels before late output', async ({ page }) => {
  let segments: Array<{ id: string; text: string }> = [];
  let releaseFinal!: () => void;
  const finalGate = new Promise<void>(resolveGate => { releaseFinal = resolveGate; });
  let finalReady = false, cancelled = false, statusCalls = 0;
  const jobId = 'website-progress-fixture';
  await page.route('**/api/translation-jobs', async route => {
    segments = route.request().postDataJSON().segments;
    void finalGate.then(() => { finalReady = true; });
    await route.fulfill({ json: { jobId } });
  });
  await page.route(`**/api/jobs/${jobId}`, async route => {
    statusCalls++;
    const results = (finalReady ? segments : segments.slice(0, 1)).map(segment => ({ id: segment.id, text: `已翻译：${segment.text}` }));
    await route.fulfill({ json: { id: jobId, status: finalReady ? 'completed' : 'running', completed: results.length, total: segments.length, result: { results, errors: [] } } });
  });
  await page.route(`**/api/jobs/${jobId}/cancel`, async route => {
    expect(route.request().method()).toBe('POST'); cancelled = true;
    await route.fulfill({ json: { id: jobId, status: 'cancelled' } });
  });
  await page.route('**/website-progress-page', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><body><main>
    <p id="first">The first paragraph can appear before the whole page finishes.</p>
    <p id="second">The second paragraph is deliberately waiting for a slower translation.</p>
  </main></body></html>` }));
  await installChromeTransport(page);
  await page.goto('/website-progress-page');
  const original = await page.locator('main').innerHTML();
  await startBuiltTranslator(page);
  await expect(page.locator('#first + [data-oit-owned="translation"]')).toContainText('已翻译：');
  const second = page.locator('#second + [data-oit-owned="translation"]');
  await expect(second).toHaveAttribute('data-oit-pending', 'true');
  await expect(second).toHaveAttribute('aria-busy', 'true');
  await expect(second).toHaveText('Translating…');
  expect(segments).toHaveLength(2);
  expect(finalReady).toBe(false);
  await expect(page.locator('[data-oit-owned="launcher"]').getByRole('status')).toContainText('1 of 2');
  await page.getByRole('button', { name: 'Restore original page' }).click();
  await expect(page.locator('[data-oit-owned]:not([data-oit-owned="launcher"])')).toHaveCount(0);
  await expect(page.locator('[data-oit-launcher]')).toHaveCount(1);
  await expect.poll(() => cancelled).toBe(true);
  const pollsAtRestore = statusCalls;
  releaseFinal();
  await expect.poll(() => finalReady).toBe(true);
  // Let an additional polling interval elapse after the deliberately late result.
  await page.waitForTimeout(650);
  await expect(page.locator('[data-oit-owned]:not([data-oit-owned="launcher"])')).toHaveCount(0);
  await expect(page.locator('[data-oit-launcher]')).toHaveCount(1);
  expect(statusCalls).toBe(pollsAtRestore);
  expect(await page.locator('main').innerHTML()).toBe(original);
});

test('automatic launcher is passive until a trusted Translate click and remains available after Restore', async ({ page }) => {
  let starts = 0;
  await page.route('**/api/translation-jobs', async route => { starts++; await route.continue(); });
  await page.route('**/automatic-launcher-page', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en"><body><main><p id="passive-source">A website control should wait for the reader to choose translation.</p></main></body></html>' }));
  await installChromeTransport(page);
  await page.goto('/automatic-launcher-page');
  const original = await page.locator('#passive-source').innerHTML();
  await installBuiltTranslator(page);
  const launcher = page.locator('[data-oit-launcher]');
  await expect(launcher).toHaveCount(1);
  await expect(launcher.getByRole('button', { name: 'Translate this page', exact: true })).toBeVisible();
  await expect(page.locator('[data-oit-owned="translation"]')).toHaveCount(0);
  await page.evaluate(() => {
    const host = document.querySelector('[data-oit-launcher]')!;
    (host.shadowRoot!.querySelector('[data-action="main"]') as HTMLButtonElement).click();
  });
  await page.waitForTimeout(150);
  expect(starts).toBe(0);
  await expect(page.locator('[data-oit-owned="translation"]')).toHaveCount(0);
  await launcher.getByRole('button', { name: 'Translate this page', exact: true }).click();
  await expect(page.locator('#passive-source + [data-oit-owned="translation"]')).toContainText('[Demo');
  expect(starts).toBe(1);
  await launcher.getByRole('button', { name: 'Restore original page' }).click();
  await expect(page.locator('[data-oit-owned="translation"]')).toHaveCount(0);
  await expect(launcher).toHaveCount(1);
  await expect(launcher.getByRole('button', { name: 'Translate this page', exact: true })).toBeVisible();
  expect(await page.locator('#passive-source').innerHTML()).toBe(original);
});

test('long-page translation stops spinning while offscreen content waits and resumes on scroll', async ({ page }) => {
  let starts = 0;
  let release!: () => void;
  const secondRequest = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/translation-jobs', async route => {
    starts++;
    if (starts === 2) await secondRequest;
    await route.continue();
  });
  await page.route('**/scroll-waiting-fixture', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en"><body><main><p id="near">A nearby public paragraph.</p><div aria-hidden="true" style="height:4800px"></div><p id="far">An offscreen public paragraph.</p></main></body></html>' }));
  await installChromeTransport(page);
  await page.goto('/scroll-waiting-fixture');
  const original = await page.locator('main').innerHTML();
  await installBuiltTranslator(page);
  const launcher = page.locator('[data-oit-launcher]');
  await launcher.getByRole('button', { name: 'Translate this page', exact: true }).click();
  await expect(page.locator('#near + [data-oit-owned="translation"]')).toContainText('[Demo');
  await expect(launcher.getByRole('status')).toHaveText('1 of 2 paragraphs translated · 1 remaining. Scroll to translate more.');
  await expect(launcher.locator('.rail')).toHaveAttribute('data-state', 'waiting');
  await expect(launcher.locator('.rail')).not.toHaveClass(/working/);
  await expect(launcher.locator('[data-action="main"]')).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('[data-oit-pending="true"]')).toHaveCount(0);
  expect(starts).toBe(1);
  try {
    await page.locator('#far').scrollIntoViewIfNeeded();
    await expect.poll(() => starts).toBe(2);
    await expect(launcher.locator('.rail')).toHaveAttribute('data-state', 'translating');
    await expect(launcher.locator('[data-action="main"]')).toHaveAttribute('aria-busy', 'true');
  } finally { release(); }
  await expect(page.locator('#far + [data-oit-owned="translation"]')).toContainText('[Demo');
  await expect(launcher.getByRole('status')).toHaveText('2 of 2 paragraphs translated');
  await expect(launcher.locator('.rail')).toHaveAttribute('data-state', 'translated');
  await expect(launcher.locator('[data-action="main"]')).toHaveAttribute('aria-busy', 'false');
  await launcher.getByRole('button', { name: 'Restore original page' }).click();
  await expect(page.locator('[data-oit-owned="translation"]')).toHaveCount(0);
  expect(await page.locator('main').innerHTML()).toBe(original);
});

test('the page button reveals details on hover, drags to the other edge and hides on a site', async ({ page }) => {
  await page.route('**/launcher-placement-page', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en"><body><main><p>Placement controls should stay out of the way.</p></main></body></html>' }));
  await installChromeTransport(page);
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.goto('/launcher-placement-page');
  await installBuiltTranslator(page);
  const launcher = page.locator('[data-oit-launcher]');
  const main = launcher.locator('[data-action="main"]');
  await expect(main).toHaveAccessibleName('Translate this page');
  const box = (await main.boundingBox())!;
  // Edge-attached and compact: a 38px-tall tab with a 4px rim around a 30px circle, flush with the right edge.
  expect(box.width).toBe(44); expect(box.height).toBe(38);
  expect(box.x + box.width).toBe(1000);
  await expect(launcher.locator('.panel')).toBeHidden();
  await main.hover();
  await expect(launcher.locator('.panel')).toBeVisible();
  await expect(launcher.locator('.rail')).toHaveAttribute('data-state', 'idle');
  await page.mouse.move(500, 300);
  await expect(launcher.locator('.panel')).toBeHidden();

  // A drag past 6px moves the button without translating, then snaps to the nearer edge.
  let starts = 0;
  await page.route('**/api/translation-jobs', async route => { starts++; await route.continue(); });
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(300, 200, { steps: 6 });
  await expect(launcher.locator('.rail')).toHaveClass(/dragging/);
  await page.mouse.up();
  const moved = (await main.boundingBox())!;
  expect(moved.x).toBe(0);
  expect(moved.y).toBe(181);
  await expect(launcher.locator('.rail')).toHaveClass(/left/);
  await page.waitForTimeout(150);
  expect(starts).toBe(0);
  await expect(page.locator('[data-oit-owned="translation"]')).toHaveCount(0);
  // A normal click still translates, and the panel opens toward the page.
  await main.click();
  await expect(page.locator('[data-oit-owned="translation"]')).toHaveCount(1);
  expect(starts).toBe(1);
  // Translated is shown by a check on the icon, not by text.
  await expect(launcher.locator('.rail')).toHaveAttribute('data-state', 'translated');
  await expect(launcher.locator('.badge svg')).toBeVisible();
  await expect(launcher.locator('.panel')).toBeVisible();
  await expect(launcher.locator('.panel')).toHaveText('');
  const panel = (await launcher.locator('.panel').boundingBox())!;
  expect(panel.x).toBeGreaterThan(44);

  // Hide asks where, then removes the button from the page.
  await launcher.getByRole('button', { name: 'Hide button' }).click();
  await expect(launcher.getByRole('button', { name: 'Hide everywhere' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(launcher.getByRole('button', { name: 'Hide everywhere' })).toBeHidden();
  await main.hover();
  await expect(launcher.getByRole('button', { name: 'Translate again' })).toBeVisible();
  await launcher.getByRole('button', { name: 'Hide button' }).click();
  await launcher.getByRole('button', { name: /^Hide on / }).click();
  await expect(launcher).toHaveCount(0);
  // Translation stays until the reader restores it from the toolbar.
  await expect(page.locator('[data-oit-owned="translation"]')).toHaveCount(1);
});

test('keyboard focus opens the panel and Escape closes it', async ({ page }) => {
  await page.route('**/launcher-keyboard-page', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en"><body><main><a href="#top">First link</a></main></body></html>' }));
  await installChromeTransport(page);
  await page.goto('/launcher-keyboard-page');
  await installBuiltTranslator(page);
  const launcher = page.locator('[data-oit-launcher]');
  await expect(launcher).toHaveCount(1);
  await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
  await expect(launcher.getByRole('button', { name: 'Translate this page', exact: true })).toBeFocused();
  await expect(launcher.locator('.panel')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(launcher.getByRole('button', { name: 'Hide button' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(launcher.locator('.panel')).toBeHidden();
  await expect(launcher.getByRole('button', { name: 'Translate this page', exact: true })).toBeFocused();
});

test('the page button takes its light or dark look from the page behind it, not the system', async ({ page }) => {
  await page.route('**/launcher-tone-page', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en"><body style="margin:0;background:#111;color:#eee"><main><p>A dark site.</p></main></body></html>' }));
  await installChromeTransport(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/launcher-tone-page');
  await installBuiltTranslator(page);
  const launcher = page.locator('[data-oit-launcher]');
  await expect(launcher).toHaveAttribute('data-tone', 'dark');
  const tab = launcher.locator('[data-action="main"]');
  const circle = launcher.locator('.icon');
  // The tab is a translucent grey layer the page shows through; the circle keeps its colours.
  await expect(tab).toHaveCSS('background-color', 'rgba(170, 170, 170, 0.18)');
  await expect(circle).toHaveCSS('background-color', 'rgb(15, 20, 25)');
  // The site switching itself to light is followed, whatever the system says.
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => { document.body.style.background = '#fff'; });
  await expect(launcher).toHaveAttribute('data-tone', 'light');
  await expect(circle).toHaveCSS('background-color', 'rgb(15, 20, 25)');
  // The circle rests translucent and turns solid under the pointer.
  await expect(circle).toHaveCSS('opacity', '0.55');
  await tab.hover();
  await expect(circle).toHaveCSS('opacity', '1');
});

test('bilingual website headings, paragraphs, flex stacks and nav bars keep harmonious spacing', async ({ page }) => {
  const translations: Record<string, string> = {
    'My Blog': '我的博客',
    '[[OIT_OPEN_0]]about me[[OIT_CLOSE_0]]': '[[OIT_OPEN_0]]关于我[[OIT_CLOSE_0]]',
    '[[OIT_OPEN_0]]search[[OIT_CLOSE_0]]': '[[OIT_OPEN_0]]搜索[[OIT_CLOSE_0]]',
    'How I self-host my agent factory': '我如何自托管我的智能体工厂',
    'First paragraph describing a self-hosted software development setup.': '第一段介绍自托管软件开发环境的基本方案。',
    'Second paragraph continuing the discussion of the setup.': '第二段继续讨论这一方案的具体实现细节。',
    'Routing work to older machines': '把重任务分发给旧机器',
    'A short follow-up paragraph beneath the section heading.': '小节标题下方的一小段正文说明。',
    'Only paragraph inside a card with zero trailing margin.': '卡片内唯一一段且尾部外边距为零的正文。',
    'Flex stacked heading': '弹性纵向排列的标题',
    'Flex stacked paragraph below the heading.': '位于弹性纵向标题下方的正文段落。',
  };
  let pendingSegments: Array<{ id: string; text: string }> = [];
  await page.route('**/api/translation-jobs', async route => {
    pendingSegments = route.request().postDataJSON().segments;
    await route.fulfill({ json: { jobId: 'blog-layout-job' } });
  });
  await page.route('**/api/jobs/blog-layout-job', async route => {
    const results = pendingSegments.map(segment => ({ id: segment.id, text: translations[segment.text] ?? `译文：${segment.text}` }));
    await route.fulfill({ json: { id: 'blog-layout-job', status: 'completed', completed: results.length, total: results.length, result: { results, errors: [] } } });
  });
  await page.route('**/blog-layout-fixture', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html lang="en"><head><style>
    body { margin: 0; font: 16px/1.6 system-ui, sans-serif; color: #1f2328; }
    .shell { max-width: 680px; margin: 0 auto; padding: 24px; }
    header { display: flex; justify-content: space-between; align-items: center; padding-bottom: 16px; border-bottom: 1px solid #e5e7eb; }
    header ul { display: flex; gap: 20px; list-style: none; margin: 0; padding: 0; }
    article h1 { font-size: 32px; line-height: 1.2; font-weight: 700; margin: 40px 0 8px; }
    .meta { color: #666; font-size: 14px; margin: 0 0 28px; }
    article p { margin: 0 0 22px; }
    article h2 { font-size: 24px; line-height: 1.3; margin: 36px 0 12px; }
    .card { padding: 16px; border: 1px solid #e5e7eb; }
    .card p { margin: 0 0 18px; }
    .card p:last-child { margin-bottom: 0; }
    .stack { display: flex; flex-direction: column; gap: 20px; margin-top: 24px; }
    .stack h3, .stack p { margin: 0; }
    .stack h3 { font-size: 22px; line-height: 1.25; }
  </style></head><body><div class="shell">
    <header>
      <span id="brand">My Blog</span>
      <nav><ul><li id="nav-about"><a href="/about">about me</a></li><li id="nav-search"><a href="/search">search</a></li></ul></nav>
    </header>
    <article>
      <h1 id="post-title">How I self-host my agent factory</h1>
      <div id="post-meta" class="meta">2026-12-01 · 17 min</div>
      <p id="p1">First paragraph describing a self-hosted software development setup.</p>
      <p id="p2">Second paragraph continuing the discussion of the setup.</p>
      <h2 id="section-title">Routing work to older machines</h2>
      <p id="p3">A short follow-up paragraph beneath the section heading.</p>
      <div id="card" class="card"><p id="card-last">Only paragraph inside a card with zero trailing margin.</p></div>
      <div class="stack"><h3 id="stack-h">Flex stacked heading</h3><p id="stack-p">Flex stacked paragraph below the heading.</p></div>
    </article>
  </div></body></html>` }));
  await installChromeTransport(page);
  await page.setViewportSize({ width: 1000, height: 1200 });
  await page.goto('/blog-layout-fixture');
  const originalArticle = await page.locator('article').innerHTML();
  await startBuiltTranslator(page);
  await expect(page.locator('[data-oit-pending="true"]')).toHaveCount(0);
  await expect(page.locator('#post-title + [data-oit-owned="translation"]')).toHaveText('我如何自托管我的智能体工厂');

  // Split-bar brand stays grouped on the left instead of drifting to the center.
  const brandBox = (await page.locator('#brand').boundingBox())!;
  const brandTransBox = (await page.locator('#brand + [data-oit-owned="translation"]').boundingBox())!;
  expect(Math.abs(brandTransBox.y - brandBox.y)).toBeLessThan(6);
  expect(brandTransBox.x - (brandBox.x + brandBox.width)).toBeGreaterThanOrEqual(2);
  expect(brandTransBox.x - (brandBox.x + brandBox.width)).toBeLessThan(16);

  // Horizontal flex nav items stay on a single line instead of stacking vertically.
  const navAboutLink = (await page.locator('#nav-about > a').boundingBox())!;
  const navAboutTrans = (await page.locator('#nav-about [data-oit-owned="translation"]').boundingBox())!;
  expect(Math.abs(navAboutTrans.y - navAboutLink.y)).toBeLessThan(6);
  expect(navAboutTrans.x - (navAboutLink.x + navAboutLink.width)).toBeGreaterThanOrEqual(2);
  expect(navAboutTrans.x - (navAboutLink.x + navAboutLink.width)).toBeLessThan(16);

  // Title translation binds tightly under h1 instead of inheriting h1's 40px top margin.
  const titleBox = (await page.locator('#post-title').boundingBox())!;
  const titleTransBox = (await page.locator('#post-title + [data-oit-owned="translation"]').boundingBox())!;
  const metaBox = (await page.locator('#post-meta').boundingBox())!;
  const titlePairGap = titleTransBox.y - (titleBox.y + titleBox.height);
  const titleMetaGap = metaBox.y - (titleTransBox.y + titleTransBox.height);
  expect(titlePairGap).toBeGreaterThanOrEqual(2);
  expect(titlePairGap).toBeLessThanOrEqual(6);
  expect(titleMetaGap).toBeGreaterThan(titlePairGap);

  // Body paragraphs group tightly with their translations while preserving the 22px inter-paragraph break.
  const p1Box = (await page.locator('#p1').boundingBox())!;
  const p1TransBox = (await page.locator('#p1 + [data-oit-owned="translation"]').boundingBox())!;
  const p2Box = (await page.locator('#p2').boundingBox())!;
  const paraPairGap = p1TransBox.y - (p1Box.y + p1Box.height);
  const paraNextGap = p2Box.y - (p1TransBox.y + p1TransBox.height);
  expect(paraPairGap).toBeGreaterThanOrEqual(4);
  expect(paraPairGap).toBeLessThanOrEqual(8);
  expect(paraNextGap).toBeGreaterThanOrEqual(paraPairGap * 2.5);

  // Section heading (margin: 36px 0 12px) stays tightly paired with its translation.
  const h2Box = (await page.locator('#section-title').boundingBox())!;
  const h2TransBox = (await page.locator('#section-title + [data-oit-owned="translation"]').boundingBox())!;
  const p3Box = (await page.locator('#p3').boundingBox())!;
  const h2PairGap = h2TransBox.y - (h2Box.y + h2Box.height);
  const h2NextGap = p3Box.y - (h2TransBox.y + h2TransBox.height);
  expect(h2PairGap).toBeGreaterThanOrEqual(2);
  expect(h2PairGap).toBeLessThanOrEqual(6);
  expect(h2NextGap).toBeGreaterThan(h2PairGap * 2);

  // A former :last-child paragraph still gets the tight intra-pair gap without adding trailing card margin.
  const cardLastBox = (await page.locator('#card-last').boundingBox())!;
  const cardLastTransBox = (await page.locator('#card-last + [data-oit-owned="translation"]').boundingBox())!;
  const cardBox = (await page.locator('#card').boundingBox())!;
  const cardPairGap = cardLastTransBox.y - (cardLastBox.y + cardLastBox.height);
  expect(cardPairGap).toBeGreaterThanOrEqual(4);
  expect(cardPairGap).toBeLessThanOrEqual(8);
  expect((cardBox.y + cardBox.height) - (cardLastTransBox.y + cardLastTransBox.height)).toBeCloseTo(17, 1);

  // Vertical flex stack subtracts row-gap inside the pair while preserving 20px between pairs.
  const stackHBox = (await page.locator('#stack-h').boundingBox())!;
  const stackHTransBox = (await page.locator('#stack-h + [data-oit-owned="translation"]').boundingBox())!;
  const stackPBox = (await page.locator('#stack-p').boundingBox())!;
  const stackPairGap = stackHTransBox.y - (stackHBox.y + stackHBox.height);
  const stackNextGap = stackPBox.y - (stackHTransBox.y + stackHTransBox.height);
  expect(stackPairGap).toBeGreaterThanOrEqual(2);
  expect(stackPairGap).toBeLessThanOrEqual(6);
  expect(stackNextGap).toBeCloseTo(20, 1);

  // Restore leaves the original article DOM intact.
  await page.getByRole('button', { name: 'Restore original page' }).click();
  await expect(page.locator('[data-oit-owned="translation"]')).toHaveCount(0);
  expect(await page.locator('article').innerHTML()).toBe(originalArticle);
});

test('slotted web-component titles (such as Reddit shreddit-post) render in their named slot above media and body', async ({ page }) => {
  await page.route('**/slotted-post-fixture', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html lang="en"><head><style>
    body { margin: 0; font: 16px/1.5 system-ui, sans-serif; color: #111; }
    .feed-title { display: block; font-size: 18px; line-height: 24px; font-weight: 600; margin: 0 0 8px; color: #111; text-decoration: none; }
    .detail-title { font-size: 24px; line-height: 28px; font-weight: 600; margin: 0 0 16px; }
    .flair { display: inline-block; padding: 2px 8px; border-radius: 999px; background: #e5e7eb; font-size: 12px; margin-bottom: 8px; }
    .media { height: 220px; background: #111827; border-radius: 12px; margin-bottom: 12px; }
    .body p { margin: 0 0 12px; }
  </style></head><body>
    <reddit-feed-post id="feed-post">
      <a id="feed-title" slot="title" class="feed-title" href="/r/n8n/comments/1">I built a self-hosted alternative to Notion AI</a>
      <span id="feed-flair" slot="post-flair" class="flair">API / Integrations</span>
      <div id="feed-media" slot="post-media-container" class="media"></div>
    </reddit-feed-post>
    <reddit-detail-post id="detail-post">
      <h1 id="detail-title" slot="title" class="detail-title">I built a self-hosted alternative to Notion AI</h1>
      <span id="detail-flair" slot="post-flair" class="flair">API / Integrations</span>
      <div id="detail-media" slot="post-media-container" class="media"></div>
      <div id="detail-body" slot="text-body" class="body"><p id="detail-p">Happy to answer any questions about the setup!</p></div>
    </reddit-detail-post>
    <script>
      class FeedPost extends HTMLElement {
        constructor() {
          super();
          const root = this.attachShadow({ mode: 'open' });
          root.innerHTML = \`
            <div style="display:flex"><div style="display:flex;flex-direction:column;flex:1">
              <h2 style="margin:0"><slot name="title"></slot></h2>
              <div><slot name="post-flair"></slot></div>
            </div></div>
            <slot name="post-media-container"></slot>
            <slot></slot>
          \`;
        }
      }
      class DetailPost extends HTMLElement {
        constructor() {
          super();
          const root = this.attachShadow({ mode: 'open' });
          root.innerHTML = \`
            <div style="display:flex"><div style="display:flex;flex-direction:column;flex:1">
              <slot name="title"></slot>
              <slot name="post-flair"></slot>
            </div></div>
            <slot name="post-media-container"></slot>
            <slot name="text-body"></slot>
            <slot></slot>
          \`;
        }
      }
      customElements.define('reddit-feed-post', FeedPost);
      customElements.define('reddit-detail-post', DetailPost);
    </script>
  </body></html>` }));
  await installChromeTransport(page);
  await page.setViewportSize({ width: 900, height: 1200 });
  await page.goto('/slotted-post-fixture');
  await startBuiltTranslator(page);
  await expect(page.locator('[data-oit-pending="true"]')).toHaveCount(0);

  // Feed card: title translation stays inside slot="title", directly under the title and ABOVE flair & media.
  const feedTitle = page.locator('#feed-title');
  const feedTitleTrans = page.locator('#feed-title + [data-oit-owned="translation"]');
  await expect(feedTitleTrans).toHaveAttribute('slot', 'title');
  const feedTitleBox = (await feedTitle.boundingBox())!;
  const feedTransBox = (await feedTitleTrans.boundingBox())!;
  const feedFlairBox = (await page.locator('#feed-flair').boundingBox())!;
  const feedMediaBox = (await page.locator('#feed-media').boundingBox())!;
  const feedPairGap = feedTransBox.y - (feedTitleBox.y + feedTitleBox.height);
  expect(feedPairGap).toBeGreaterThanOrEqual(2);
  expect(feedPairGap).toBeLessThanOrEqual(6);
  expect(feedTransBox.y + feedTransBox.height).toBeLessThanOrEqual(feedFlairBox.y);
  expect(feedFlairBox.y).toBeLessThan(feedMediaBox.y);

  // Post detail: title translation stays inside slot="title", ABOVE flair, media and post body.
  const detailTitle = page.locator('#detail-title');
  const detailTitleTrans = page.locator('#detail-title + [data-oit-owned="translation"]');
  await expect(detailTitleTrans).toHaveAttribute('slot', 'title');
  const detailTitleBox = (await detailTitle.boundingBox())!;
  const detailTransBox = (await detailTitleTrans.boundingBox())!;
  const detailFlairBox = (await page.locator('#detail-flair').boundingBox())!;
  const detailBodyBox = (await page.locator('#detail-body').boundingBox())!;
  const detailPairGap = detailTransBox.y - (detailTitleBox.y + detailTitleBox.height);
  expect(detailPairGap).toBeGreaterThanOrEqual(2);
  expect(detailPairGap).toBeLessThanOrEqual(6);
  expect(detailTransBox.y + detailTransBox.height).toBeLessThanOrEqual(detailFlairBox.y);
  expect(detailFlairBox.y).toBeLessThan(detailBodyBox.y);

  await page.getByRole('button', { name: 'Restore original page' }).click();
  await expect(page.locator('[data-oit-owned="translation"]')).toHaveCount(0);
});
