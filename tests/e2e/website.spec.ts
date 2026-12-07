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

test('captions, flow-root and display:table text is translated, display math and equation images keep their sentence whole, and image separators split paragraphs', async ({ page }) => {
  // Boxes that own their text, captioned tables in a flex row and floated side by side,
  // display math inside a sentence (KaTeX, MathJax 2 CommonHTML), a Tailwind block image
  // and an equation image's own block inside a sentence, and a Blogger image separator
  // between paragraphs.
  const inputs: string[] = [];
  await page.route('**/api/translation-jobs', async route => {
    inputs.push(...route.request().postDataJSON().segments.map((segment: { text: string }) => segment.text));
    await route.continue();
  });
  const pixel = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  await page.route('**/block-children-fixture', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en"><head><style>
    legend { display: table; } img { display: block; } .katex-display { display: block; margin: 1em 0; text-align: center; }
    .mjx-chtml { display: inline-block; white-space: nowrap; } .MJXc-display { display: block; text-align: center; margin: 1em 0; }
    .mjx-math { display: inline-block; } .mjx-math * { display: inline-block; }
    .MJX_Assistive_MathML { position: absolute !important; top: 0; left: 0; clip: rect(1px, 1px, 1px, 1px); height: 1px !important; width: 1px !important; overflow: hidden !important; display: block !important; }
  </style></head><body>
    <header id="site-header"><nav id="site-nav" style="display:flow-root"><a href="/">Home</a> <a href="/about">About us</a></nav></header>
    <main>
      <div id="article"><p>Intro paragraph of the article.</p><table id="figures"><caption>Population by year</caption><tr><th>Year</th><td>1990</td></tr></table><p>Closing paragraph of the article.</p></div>
      <div id="plans" style="display:flex;gap:24px"><table id="basic" style="flex:1"><caption>Basic plan</caption><tr><td>5</td></tr></table><table id="premium" style="flex:1"><caption>Premium plan</caption><tr><td>9</td></tr></table></div>
      <div id="elections"><table id="e2019" style="float:left;margin-right:1em"><caption>Election of 2019</caption><tr><td>12</td></tr></table><table id="e2023" style="float:left"><caption>Election of 2023</caption><tr><td>14</td></tr></table><div style="clear:both"></div></div>
      <div id="post"><p>Body text of the post.</p><a id="more" href="/more" style="display:table;margin:0 auto">Read more</a></div>
      <form><fieldset id="shipping"><legend id="shipping-legend">Shipping address</legend><label>Street name <input name="street"></label></fieldset></form>
      <p id="math">Then the integral <span class="katex-display"><span class="katex">&#8747; f dx</span></span> converges for every bounded function.</p>
      <p id="chtml">We have <span class="mjx-chtml MJXc-display"><span class="mjx-chtml MathJax_CHTML" role="presentation"><span class="mjx-math" aria-hidden="true"><span class="mjx-mrow"><span class="mjx-mi"><span class="mjx-char">E</span></span><span class="mjx-mo"><span class="mjx-char">=</span></span><span class="mjx-mi"><span class="mjx-char">m</span></span></span></span><span class="MJX_Assistive_MathML MJX_Assistive_MathML_Block"><math display="block"><mi>E</mi><mo>=</mo><mi>m</mi></math></span></span></span> which implies that mass is energy.</p>
      <p id="image">Click the <img src="${pixel}" alt=""> icon to open the settings.</p>
      <div id="blog">First paragraph about the trip.<br><br><div class="separator" id="separator" style="clear:both;text-align:center"><a href="/big.jpg"><img src="${pixel}" alt=""></a></div>Second paragraph about the hotel.</div>
      <div id="energy">The kinetic energy of the particle is<br><div class="separator" style="clear:both;text-align:center"><a href="/eq.png"><img src="${pixel}" alt=""></a></div>where m is the mass and v the velocity.</div>
    </main>
  </body></html>` }));
  await installChromeTransport(page);
  await page.goto('/block-children-fixture');
  const content = page.locator('#site-header, main');
  const original = await content.evaluateAll(elements => elements.map(element => element.outerHTML));
  const tables = page.locator('#plans > table, #elections > table');
  const places = () => tables.evaluateAll(elements => elements.map(element => { const box = element.getBoundingClientRect(); return [Math.round(box.left), Math.round(box.top), Math.round(box.width)]; }));
  const placesBefore = await places();
  await startBuiltTranslator(page);
  const after = (selector: string) => page.locator(`${selector} + [data-oit-owned="translation"]`);
  // A caption's translation goes inside the caption: tables in a flex row or floated
  // side by side keep their places, and their containers hold no extra items.
  for (const [id, caption] of [['figures', 'Population by year'], ['basic', 'Basic plan'], ['premium', 'Premium plan'], ['e2019', 'Election of 2019'], ['e2023', 'Election of 2023']]) {
    await expect(page.locator(`#${id} > caption > [data-oit-owned="translation"]`)).toHaveText(`[Demo · zh-Hans] ${caption}`);
  }
  await expect(page.locator('#plans > [data-oit-owned], #elections > [data-oit-owned], #figures + [data-oit-owned]')).toHaveCount(0);
  const placesAfter = await places();
  expect(placesAfter.map(([left, , width]) => [left, width])).toEqual(placesBefore.map(([left, , width]) => [left, width]));
  expect(placesAfter[0]![1]).toBe(placesAfter[1]![1]);
  expect(placesAfter[2]![1]).toBe(placesAfter[3]![1]);
  await expect(after('#site-nav')).toHaveText('[Demo · zh-Hans] Home About us');
  await expect(after('#more')).toHaveText('[Demo · zh-Hans] Read more');
  await expect(after('#shipping-legend')).toHaveText('[Demo · zh-Hans] Shipping address');
  // The legend splits the fieldset: the label's translation sits right after it.
  await expect(after('#shipping label')).toHaveText('[Demo · zh-Hans] Street name');
  await expect(after('#math')).toHaveText(/^\[Demo · zh-Hans\] Then the integral\s+converges for every bounded function\.$/);
  await expect(after('#chtml')).toHaveText(/^\[Demo · zh-Hans\] We have\s+which implies that mass is energy\.$/);
  await expect(after('#image')).toHaveText(/^\[Demo · zh-Hans\] Click the\s+icon to open the settings\.$/);
  // The separator splits the post: the first paragraph's translation sits above the image.
  await expect(after('#blog br + br')).toHaveText('[Demo · zh-Hans] First paragraph about the trip.');
  await expect(page.locator('#blog > [data-oit-owned="translation"]').last()).toHaveText('[Demo · zh-Hans] Second paragraph about the hotel.');
  // An equation image in its own block inside a sentence keeps the sentence whole.
  await expect(after('#energy')).toHaveText(/^\[Demo · zh-Hans\] The kinetic energy of the particle is\s+where m is the mass and v the velocity\.$/);
  await expect(page.locator('#energy [data-oit-owned]')).toHaveCount(0);
  await expect(page.locator('[data-oit-pending="true"]')).toHaveCount(0);
  await expect(page.locator('#math [data-oit-owned], #chtml [data-oit-owned], #image [data-oit-owned]')).toHaveCount(0);
  expect(inputs).toEqual(expect.arrayContaining([
    expect.stringMatching(/^Then the integral\s+converges for every bounded function\.$/),
    expect.stringMatching(/^We have\s+which implies that mass is energy\.$/),
    expect.stringMatching(/^Click the\s+icon to open the settings\.$/),
    'First paragraph about the trip.', 'Second paragraph about the hotel.',
    expect.stringMatching(/^The kinetic energy of the particle is\s+where m is the mass and v the velocity\.$/),
    'Basic plan', 'Premium plan', 'Election of 2019', 'Election of 2023',
  ]));
  for (const fragment of ['Then the integral', 'We have', 'Click the', 'The kinetic energy of the particle is']) expect(inputs).not.toContain(fragment);
  await page.getByRole('button', { name: 'Restore original page' }).click();
  await expect(page.locator('[data-oit-owned="translation"]')).toHaveCount(0);
  expect(await content.evaluateAll(elements => elements.map(element => element.outerHTML))).toEqual(original);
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
