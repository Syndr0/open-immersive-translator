import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { paragraphCandidates, paragraphOwner, renderTranslation, runBoundary, scanParagraphs, segmentsOf, serializeParagraph, serializeSegment, translatable } from '../src/dom';
import { loopbackUrl } from '../src/settings';

const documentFor = (html: string) => new JSDOM(html, { url: 'https://example.com/' }).window.document;

test('one paragraph retains sentence context across links and emphasis', () => {
  const document = documentFor('<p>Read <a href="/article">this <em>article</em></a> now.</p><h2>Next heading</h2>');
  const paragraphs = scanParagraphs(document.body);
  assert.equal(paragraphs.length, 2);
  const value = serializeParagraph(paragraphs[0]);
  assert.equal(value.sourceText, 'Read this article now.');
  assert.equal(value.text, 'Read [[OIT_OPEN_0]]this [[OIT_OPEN_1]]article[[OIT_CLOSE_1]][[OIT_CLOSE_0]] now.');
});

test('nested layout blocks are independently owned without duplicate parent content', () => {
  const document = documentFor('<div>Outer words<p>Inner words <span>with inline text</span></p></div>');
  const paragraphs = scanParagraphs(document.body);
  assert.deepEqual(paragraphs.map(node => serializeParagraph(node).sourceText), ['Outer words', 'Inner words with inline text']);
});

test('exclusions and hidden content do not enter translation', () => {
  const document = documentFor('<p>Visible words</p><pre>const code = true</pre><p translate="no">Leave me</p><div contenteditable="true">Editing text</div><p hidden>Secret words</p><p>1234</p><button>Click here</button>');
  assert.deepEqual(scanParagraphs(document.body).map(node => serializeParagraph(node).sourceText), ['Visible words']);
});

test('safe rendering allows reordering, keeps local attributes and never parses provider HTML', () => {
  const document = documentFor('<p>Read <a href="/article" target="_blank" onclick="bad()" id="source">article</a> and <code>x += 1</code>.</p>');
  const value = serializeParagraph(document.querySelector('p')!);
  const fragment = renderTranslation(value, '[[OIT_KEEP_1]] — [[OIT_OPEN_0]]文章[[OIT_CLOSE_0]] <img src=x onerror=bad()>', document);
  const holder = document.createElement('div'); holder.append(fragment);
  assert.equal(holder.querySelector('code')?.textContent, 'x += 1');
  const link = holder.querySelector('a')!;
  assert.equal(link.getAttribute('href'), '/article');
  assert.equal(link.textContent, '文章');
  assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
  assert.equal(link.hasAttribute('onclick'), false);
  assert.equal(link.hasAttribute('id'), false);
  assert.equal(holder.querySelector('img'), null);
  assert.ok(holder.textContent?.includes('<img src=x onerror=bad()>'));
});

test('missing, duplicate, unknown and crossed markers are rejected', () => {
  const document = documentFor('<p><strong>Bold <em>words</em></strong><code>42</code></p>');
  const value = serializeParagraph(document.querySelector('p')!);
  assert.throws(() => renderTranslation(value, 'No markers', document), /markers/);
  assert.throws(() => renderTranslation(value, value.text + '[[OIT_KEEP_2]]', document), /markers/);
  assert.throws(() => renderTranslation(value, value.text + '[[OIT_OTHER_9]]', document), /unknown/);
  assert.throws(() => renderTranslation(value, '[[OIT_OPEN_0]][[OIT_OPEN_1]]wrong[[OIT_CLOSE_0]][[OIT_CLOSE_1]][[OIT_KEEP_2]]', document), /Unbalanced/);
});

test('original javascript link destinations are not copied into translated links', () => {
  const document = documentFor('<p>Read <a href="javascript:alert(1)">more</a></p>');
  const value = serializeParagraph(document.querySelector('p')!);
  const fragment = renderTranslation(value, value.text, document);
  assert.equal(fragment.querySelector('a')?.hasAttribute('href'), false);
});

test('settings accept only a loopback HTTP origin', () => {
  assert.equal(loopbackUrl('http://127.0.0.1:8787/'), 'http://127.0.0.1:8787');
  assert.equal(loopbackUrl('http://localhost:5173'), 'http://localhost:5173');
  for (const bad of ['https://example.com', 'http://localhost.evil.com', 'http://localhost:8787/secret', 'http://user:pass@localhost']) assert.throws(() => loopbackUrl(bad));
});

test('protected SVG math remaps glyph IDs while retaining local references', () => {
  const document = documentFor('<p>Equation <svg><defs><path id="glyph" d="M0 0"/><clipPath id="clip"><path d="M0 0"/></clipPath></defs><use href="#glyph" clip-path="url(#clip)"/></svg> is protected.</p>');
  const value = serializeParagraph(document.querySelector('p')!);
  const fragment = renderTranslation(value, value.text, document);
  const cloned = fragment.querySelector('svg')!;
  const glyph = cloned.querySelector('defs path')!;
  assert.notEqual(glyph.id, 'glyph');
  assert.ok(glyph.id.startsWith('oit-protected-'));
  assert.equal(cloned.querySelector('use')!.getAttribute('href'), `#${glyph.id}`);
  assert.equal(cloned.querySelector('use')!.getAttribute('clip-path'), `url(#${cloned.querySelector('clipPath')!.id})`);
  assert.equal(document.querySelector('svg defs path')!.id, 'glyph');
});

test('hidden inline descendants never enter a visible paragraph or its translation', () => {
  const document = documentFor('<style>#source .secret-label{display:none}</style><p id="source">Visible <span style="display:none">display secret</span><span style="visibility:hidden">visibility secret</span><span aria-hidden="true">ARIA secret</span><span class="secret-label">selector secret</span>words <a href="/safe"><span hidden>hidden link label</span>read more</a>.</p>');
  const original = document.querySelector('p')!;
  const originalHtml = original.innerHTML;
  const value = serializeParagraph(original);
  assert.equal(value.sourceText, 'Visible words read more.');
  for (const text of ['display secret', 'visibility secret', 'ARIA secret', 'selector secret', 'hidden link label']) assert.equal(value.text.includes(text), false);
  const holder = document.createElement('div'); holder.append(renderTranslation(value, value.text, document));
  assert.equal(holder.textContent, 'Visible words read more.');
  assert.equal(holder.querySelector('a')?.getAttribute('href'), '/safe');
  assert.equal(original.innerHTML, originalHtml);
});

test('screen reader labels and offscreen skip links are omitted without dropping ordinary below-fold prose', () => {
  const document = documentFor('<style>.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0px,0px,0px,0px)}.clip-path{position:absolute;width:1px;height:1px;clip-path:inset(50%)}</style><a href="#main" style="position:absolute;top:-40px">Skip to main</a><a href="#content" style="position:fixed;transform:translateY(-100%)">Skip to content</a><p>Visible words <span class="sr-only">screen reader duplicate</span><span class="clip-path">clipped label</span><span style="position:absolute;left:-9999px">offscreen label</span>remain.</p><p style="margin-top:9000px">Ordinary below-fold prose</p>');
  assert.deepEqual(scanParagraphs(document.body).map(element => serializeParagraph(element).sourceText), ['Visible words remain.', 'Ordinary below-fold prose']);
});

test('coinstalled Immersive Translate targets and controls are skipped while its original source is retained', () => {
  const document = documentFor('<p id="immersive-translate-original-0" class="immersive-translate-original">Original paragraph <font class="immersive-translate-target-wrapper"><font class="immersive-translate-target-inner">Injected translation</font></font> stays.</p><div id="immersive-translate-popup">Extension controls</div><div data-immersive-translate-target>Another target</div>');
  const original = document.querySelector('p')!;
  const html = original.innerHTML;
  assert.deepEqual(scanParagraphs(document.body).map(element => serializeParagraph(element).sourceText), ['Original paragraph  stays.']);
  assert.equal(original.innerHTML, html);
  assert.equal(original.querySelector('.immersive-translate-target-inner')?.textContent, 'Injected translation');
});

test('incremental candidate discovery yields heartbeats through large excluded trees', () => {
  const document = documentFor(`<pre>${Array.from({ length: 300 }, () => '<span>excluded text</span>').join('')}</pre><p>Visible paragraph.</p>`);
  const candidates = [...paragraphCandidates(document.body)];
  assert.ok(candidates.filter(value => value === null).length >= 2);
  assert.deepEqual(candidates.filter(Boolean), [document.querySelector('p')]);
});

test('host class/style and inherited typography changes invalidate source signatures', () => {
  const document = documentFor('<style>.larger p{font-size:28px}</style><div><p>Same source text.</p></div>');
  const host = document.querySelector('p')!;
  const first = serializeParagraph(host);
  host.className = 'new-host-class';
  const second = serializeParagraph(host);
  assert.notEqual(first.signature, second.signature);
  (host as HTMLElement).style.textAlign = 'center';
  const third = serializeParagraph(host);
  assert.notEqual(second.signature, third.signature);
  host.parentElement!.className = 'larger';
  assert.notEqual(third.signature, serializeParagraph(host).signature);
  assert.equal(first.sourceText, serializeParagraph(host).sourceText);
});

test('block-level root links retain safe destinations without copying arbitrary attributes', () => {
  const document = documentFor('<nav><a id="source-link" class="menu" data-private="value" style="display:block;color:white;font-weight:600" href="/news">Latest news</a></nav>');
  const source = document.querySelector('a')!;
  const html = source.outerHTML;
  const value = serializeParagraph(source);
  const holder = document.createElement('div'); holder.append(renderTranslation(value, value.text.replace('Latest news', '最新消息'), document));
  const clone = holder.querySelector('a')!;
  assert.equal(clone.getAttribute('href'), '/news');
  assert.equal(clone.hasAttribute('id'), false);
  assert.equal(clone.hasAttribute('class'), false);
  assert.equal(clone.hasAttribute('data-private'), false);
  assert.equal(clone.style.color, 'rgb(255, 255, 255)');
  assert.equal(clone.style.fontWeight, '600');
  assert.equal(source.outerHTML, html);
});

test('hidden code labels are not revealed when protected code is cloned outside its source selector', () => {
  const document = documentFor('<style>#source code .label{display:none}</style><p id="source">Keep <code>x=1<span class="label">hidden duplicate</span></code> unchanged.</p>');
  const host = document.querySelector('p')!;
  const value = serializeParagraph(host);
  const holder = document.createElement('div'); holder.append(renderTranslation(value, value.text, document));
  assert.equal(holder.querySelector('code')?.textContent, 'x=1');
  assert.equal(host.querySelector('code')?.textContent, 'x=1hidden duplicate');
});

test('text inserted directly under HTML never becomes a paragraph owner', () => {
  const document = documentFor('<p>Actual body prose.</p>');
  const portalText = document.createTextNode('External extension label');
  document.documentElement.append(portalText);
  assert.equal(paragraphOwner(portalText), null);
  assert.equal(paragraphOwner(document.documentElement), null);
  assert.equal(paragraphOwner(document), null);
  assert.deepEqual(scanParagraphs(document.documentElement).map(element => serializeParagraph(element).sourceText), ['Actual body prose.']);
  assert.equal(serializeParagraph(document.documentElement).sourceText, '');
  assert.equal(portalText.parentNode, document.documentElement);
});

test('head metadata and outside-body portals are not promoted by root scans', () => {
  const document = documentFor('<title>Head metadata</title><style>head,title{display:block}</style><p>Actual body prose.</p>');
  const title = document.querySelector('title')!;
  const portal = document.createElement('div'); portal.textContent = 'Outside body extension UI'; document.documentElement.append(portal);
  assert.equal(paragraphOwner(title.firstChild!), null);
  assert.equal(paragraphOwner(document.head), null);
  assert.equal(paragraphOwner(portal.firstChild!), null);
  assert.deepEqual(scanParagraphs(document.head), []);
  assert.deepEqual(scanParagraphs(portal), []);
  assert.equal(serializeParagraph(title).sourceText, '');
  assert.equal(serializeParagraph(portal).sourceText, '');
  assert.deepEqual(scanParagraphs(document.documentElement).map(element => serializeParagraph(element).sourceText), ['Actual body prose.']);
});

test('body prose and later attached paragraphs remain eligible after outside-root mutations', () => {
  const document = documentFor('Bare body prose.');
  assert.equal(paragraphOwner(document.body.firstChild!), document.body);
  const detached = document.createElement('p'); detached.textContent = 'New body paragraph.';
  assert.equal(paragraphOwner(detached.firstChild!), null);
  assert.equal(serializeParagraph(detached).sourceText, '');
  document.documentElement.append(document.createTextNode('Unrelated extension text'));
  document.head.append(document.createElement('meta'));
  document.body.append(detached);
  assert.equal(paragraphOwner(detached.firstChild!), detached);
  assert.deepEqual(scanParagraphs(document.documentElement).map(element => serializeParagraph(element).sourceText), ['Bare body prose.', 'New body paragraph.']);
});

test('bare text beside block children becomes one segment per run, each placed before the next block', () => {
  // Hacker News comment text: the first paragraph is bare text before the <p> elements.
  const document = documentFor('<div id="host">First <a href="/x">linked</a> paragraph.<p>Second paragraph.</p><pre>npm start</pre>Trailing <em>words</em>.</div>');
  const host = document.querySelector('#host')!;
  const segments = segmentsOf(host);
  assert.deepEqual(segments.map(segment => serializeSegment(segment).text), ['First [[OIT_OPEN_0]]linked[[OIT_CLOSE_0]] paragraph.', 'Trailing [[OIT_OPEN_0]]words[[OIT_CLOSE_0]].']);
  assert.deepEqual(segments.map(segment => segment.start), [host.firstChild, document.querySelector('pre')!.nextSibling]);
  const first = runBoundary(host, segments[0]!.start!);
  assert.equal(first.last.textContent, ' paragraph.');
  assert.equal(first.next, document.querySelector('p'));
  assert.equal(first.previous, null);
  const trailing = runBoundary(host, segments[1]!.start!);
  assert.equal(trailing.last, host.lastChild);
  assert.equal(trailing.next, null);
  assert.equal(trailing.previous, document.querySelector('pre'));
  // The <p> stays its own paragraph and the whole-host text is unchanged.
  assert.deepEqual(segmentsOf(document.querySelector('p')!).map(segment => serializeSegment(segment).sourceText), ['Second paragraph.']);
  assert.deepEqual(scanParagraphs(document.body), [host, document.querySelector('p')]);
});

test('text without a flow-breaking child stays one whole-block segment', () => {
  const document = documentFor(`<div id="inline">Text <span style="display:inline-block">badge</span> <div style="display:inline">inline div</div> <img src="x.png" alt=""><br>more.</div>
    <div id="float"><div style="float:left">Float</div>Wrapped text.</div>
    <div id="positioned">Text <div style="position:absolute">Overlay</div> continues.</div>
    <div id="hidden">Text <div style="display:none">gone</div> continues.</div>
    <div id="flex" style="display:flex">Label<div>Value</div></div>`);
  for (const id of ['inline', 'float', 'positioned', 'hidden', 'flex']) {
    const host = document.getElementById(id)!;
    assert.deepEqual(segmentsOf(host), [{ host }], id);
  }
});

test('injected translations never split a run, and a removed run start empties its text', () => {
  const document = documentFor('<div id="host">Lead text.<p>Paragraph.</p></div>');
  const host = document.querySelector('#host')!;
  const wrapper = document.createElement('div'); wrapper.setAttribute('data-oit-owned', 'translation'); wrapper.textContent = 'Translation';
  host.firstChild!.after(wrapper);
  const segments = segmentsOf(host);
  assert.equal(segments.length, 1);
  assert.equal(serializeSegment(segments[0]!).sourceText, 'Lead text.');
  assert.equal(runBoundary(host, segments[0]!.start!).last, host.firstChild);
  const start = segments[0]!.start!;
  start.remove();
  assert.equal(translatable(serializeSegment({ host, start })), false);
});

test('a run in a hidden or excluded host has no text', () => {
  const document = documentFor('<div id="host" style="visibility:hidden">Lead text.<p>Paragraph.</p></div><div id="skip" translate="no">Lead text.<p>Paragraph.</p></div>');
  for (const id of ['host', 'skip']) {
    const host = document.getElementById(id)!;
    const [run] = segmentsOf(host);
    assert.ok(run?.start, id);
    assert.equal(serializeSegment(run!).sourceText, '', id);
  }
});

const hackerNewsComment = `<table><tr class="athing comtr"><td class="default"><div style="margin-top:2px; margin-bottom:-10px;"><span class="comhead">
  <a href="user?id=thetrustworthy" class="hnuser">thetrustworthy</a> <span class="age" title="2026-12-06T19:00:00"><a href="item?id=2">6 hours ago</a></span>
  <span class="navs"> | <a href="#3" class="clicky">next</a> <a class="togg clicky" href="javascript:void(0)">[–]</a></span></span></div><br>
  <div class="comment"><div class="commtext c00">First paragraph of the comment.<p>Second paragraph.</p></div>
  <div class="reply"><p><font size="1"><u><a href="reply?id=2">reply</a></u></font></p></div></div></td></tr></table>
  <table><tr><td class="subtext"><span class="subline"><span class="score">128 points</span> by <a href="user?id=thetrustworthy" class="hnuser">thetrustworthy</a> <span class="age"><a href="item?id=1">6 hours ago</a></span> | <a href="hide?id=1">hide</a></span></td></tr></table>`;

test('on Hacker News, usernames, meta lines and reply links are never picked', () => {
  const document = new JSDOM(hackerNewsComment, { url: 'https://news.ycombinator.com/item?id=1' }).window.document;
  const picked = scanParagraphs(document.body).flatMap(segmentsOf).map(segment => serializeSegment(segment).sourceText);
  assert.deepEqual(picked, ['First paragraph of the comment.', 'Second paragraph.']);
});

test('on Hacker News, the story title in a comment header is translated without the rest of the header', () => {
  // /newcomments, /threads and a comment's own page name the story in each header: "| on: <title>".
  const header = (navs: string, story: string) => `<div style="margin-top:2px; margin-bottom:-10px;"><span class="comhead">
    <a href="user?id=nicbou" class="hnuser">nicbou</a> <span class="age" title="2026-12-07T09:00:00"><a href="item?id=9">0 minutes ago</a></span> <span id="unv_9"></span> <span class="navs">
      ${navs}<span class="onstory">${story}</span></span></span></div>`;
  const document = new JSDOM(`<table><tr class="athing"><td class="default">${header('| <a href="item?id=8">parent</a> | <a href="context?id=9">context</a> | <a href="fave?id=9">favorite</a> | <a href="flag?id=9">flag</a>', ' |  on: <a href="item?id=1" title="Visited Links Are Purple">Visited Links Are Purple</a>')}<br>
    <div class="comment"><div class="commtext c00">Purple links are one of the few conventions every browser agrees on.</div></div></td></tr>
    <tr class="athing"><td class="default">${header('| <a href="#8" class="clicky">parent</a> <a class="togg clicky" href="javascript:void(0)">[–]</a>', '')}<br>
    <div class="comment"><div class="commtext c00">Same here.</div></div></td></tr></table>
    <table><tr><td class="title"><span class="titleline"><a href="https://example.com/">A story title</a><span class="sitebit comhead"> (<a href="from?site=example.com"><span class="sitestr">example.com</span></a>)</span></span></td></tr></table>`, { url: 'https://news.ycombinator.com/newcomments' }).window.document;
  const picked = scanParagraphs(document.body).flatMap(segmentsOf).map(segment => serializeSegment(segment).text.replace(/\s+/g, ' '));
  // Of the header, only the title and its "on:" label are sent, with the bare "|" separators between the skipped links.
  assert.match(picked[0]!, /^[| ]+on: \[\[OIT_OPEN_0\]\]Visited Links Are Purple\[\[OIT_CLOSE_0\]\]$/);
  assert.deepEqual(picked.slice(1), ['Purple links are one of the few conventions every browser agrees on.', 'Same here.', '[[OIT_OPEN_0]]A story title[[OIT_CLOSE_0]]']);
});

test('the Hacker News rule applies to that host only', () => {
  const document = new JSDOM(hackerNewsComment, { url: 'https://example.com/item?id=1' }).window.document;
  const picked = scanParagraphs(document.body).map(element => serializeParagraph(element).sourceText.replace(/\s+/g, ' '));
  assert.ok(picked.some(text => text.startsWith('thetrustworthy 6 hours ago')), picked.join(' / '));
  assert.ok(picked.includes('reply'));
  assert.ok(picked.some(text => text.startsWith('128 points by thetrustworthy')));
});

test('a caption, a flow-root container and a display:table box own their text, like a block', () => {
  const document = documentFor(`<style>legend{display:table}</style>
    <div id="wrap"><table><caption>Population by year</caption><tr><th>Year</th><td>1990</td></tr></table></div>
    <div id="article"><p>Intro paragraph.</p><table id="table"><caption>Dates and amounts</caption><tr><td>12</td></tr></table><p>Closing paragraph.</p></div>
    <header><nav style="display:flow-root"><a href="/">Home</a> <a href="/about">About us</a></nav></header>
    <div id="post"><p>Body text of the post.</p><a href="/more" style="display:table;margin:0 auto">Read more</a></div>
    <form><fieldset><legend>Shipping address</legend><label>Street name <input name="street"></label></fieldset></form>`);
  const picked = scanParagraphs(document.body).flatMap(segmentsOf).map(segment => serializeSegment(segment).sourceText);
  for (const text of ['Population by year', 'Dates and amounts', 'Home About us', 'Read more', 'Shipping address', 'Street name']) assert.ok(picked.includes(text), `${text} in ${JSON.stringify(picked)}`);
  // A caption owns its own text; its translation goes inside it.
  const caption = document.querySelector('#table caption')!;
  assert.equal(paragraphOwner(caption.firstChild!), caption);
  assert.deepEqual(segmentsOf(caption), [{ host: caption }]);
  assert.equal(serializeParagraph(document.getElementById('table')!).sourceText, '');
});

test('a table or flow-root box in a flex or grid row, or floated, leaves its text to its container; a caption keeps its own', () => {
  const document = documentFor(`
    <div id="plans" style="display:flex;gap:2em"><table><caption>Basic plan</caption><tr><td>5</td></tr></table><table><caption>Premium plan</caption><tr><td>9</td></tr></table></div>
    <div id="wiki"><table style="float:left"><caption>Election of 2019</caption><tr><td>12</td></tr></table><table style="float:left"><caption>Election of 2023</caption><tr><td>14</td></tr></table><p>Results by region.</p></div>
    <div id="cards" style="display:grid;grid-template-columns:repeat(3,1fr)"><a id="card" href="/a" style="display:flow-root"><img src="a.png" style="float:left">First card title</a><a href="/b" style="display:flow-root">Second card title</a></div>
    <div id="buttons" style="display:flex"><span style="display:contents"><a id="button" href="/go" style="display:table">Get started</a></span></div>
    <div id="aside">Lead text.<nav id="floated" style="display:flow-root;float:right">Menu links</nav><span style="display:table;position:absolute">Overlay label</span></div>`);
  // Each caption is its own paragraph, as in normal flow.
  for (const caption of document.querySelectorAll('caption')) assert.equal(paragraphOwner(caption.firstChild!), caption, caption.textContent!);
  // The items' text belongs to the row or grid, as one paragraph translated after it.
  assert.equal(paragraphOwner(document.getElementById('card')!.lastChild!), document.getElementById('cards'));
  assert.deepEqual(segmentsOf(document.getElementById('cards')!), [{ host: document.getElementById('cards')! }]);
  assert.equal(paragraphOwner(document.getElementById('button')!.firstChild!), document.getElementById('buttons'));
  // A floated or positioned box neither owns its text nor splits its container's.
  const aside = document.getElementById('aside')!;
  assert.equal(paragraphOwner(document.getElementById('floated')!.firstChild!), aside);
  assert.deepEqual(segmentsOf(aside), [{ host: aside }]);
  assert.equal(serializeParagraph(aside).sourceText, 'Lead text.Menu linksOverlay label');
  assert.deepEqual(scanParagraphs(document.body).map(element => element.id || element.textContent), ['Basic plan', 'Premium plan', 'Election of 2019', 'Election of 2023', 'Results by region.', 'cards', 'buttons', 'aside']);
});

test('the runs of a block hold all of its own text', () => {
  const document = documentFor(`<div id="mixed">Lead<p>Para</p><table><caption>Caption</caption></table>Trailing <a href="/x" style="display:table">link</a><ul><li>Item</li></ul><nav style="display:flow-root">Nav text</nav><hr>After rule<pre><code>npm start</code></pre>Tail <span style="display:flow-root">clearfix</span></div>`);
  const hosts = scanParagraphs(document.body);
  assert.ok(hosts.includes(document.getElementById('mixed')!));
  for (const host of hosts) {
    const whole = serializeParagraph(host).sourceText.replace(/\s+/g, '');
    const runs = segmentsOf(host).map(segment => serializeSegment(segment).sourceText).join('').replace(/\s+/g, '');
    assert.equal(runs, whole, host.id || host.tagName);
  }
  // Lead | <p> | <table> | Trailing | <a> | <ul> | <nav> | <hr> | After rule | <pre> | Tail | <span>
  assert.deepEqual(segmentsOf(document.getElementById('mixed')!).map(segment => serializeSegment(segment).sourceText), ['Lead', 'Trailing', 'After rule', 'Tail']);
});

test('tables, flow-root boxes and wrappers holding only an image or a video split a block\'s bare text', () => {
  // Blogger puts images between bare-text paragraphs in div.separator, and image captions in tables.
  const document = documentFor(`
    <div id="results">Here are the results:<table><tr><td>12</td><td>34</td></tr></table><p>Discussion of the results.</p></div>
    <div id="tables">Intro sentence before the table.<table><tr><td>12</td></tr></table>Conclusion after the table.<p>More.</p></div>
    <div id="list">First run of text here.<ul style="display:flow-root"><li>An item</li></ul>Second run of text here.</div>
    <div id="blogger">First paragraph about the trip.<br><br><div class="separator" style="clear:both;text-align:center"><a href="big.jpg"><img src="small.jpg"></a></div>Second paragraph about the hotel.</div>
    <div id="video">Watch the talk below before reading on.<div class="video-container"><iframe src="https://example.com/embed"></iframe></div>The speaker makes three points.</div>
    <div id="figure">Look at this screenshot from the release:<figure><img src="shot.png"></figure>It shows the new page button.</div>`);
  const runs = (id: string) => segmentsOf(document.getElementById(id)!).map(segment => serializeSegment(segment).sourceText).filter(Boolean);
  assert.deepEqual(runs('results'), ['Here are the results:']);
  assert.deepEqual(runs('tables'), ['Intro sentence before the table.', 'Conclusion after the table.']);
  assert.deepEqual(runs('list'), ['First run of text here.', 'Second run of text here.']);
  assert.deepEqual(runs('blogger'), ['First paragraph about the trip.', 'Second paragraph about the hotel.']);
  assert.deepEqual(runs('video'), ['Watch the talk below before reading on.', 'The speaker makes three points.']);
  assert.deepEqual(runs('figure'), ['Look at this screenshot from the release:', 'It shows the new page button.']);
  // The lead's translation goes right after its text: above the table, above the image.
  const results = document.getElementById('results')!;
  assert.equal(runBoundary(results, results.firstChild!).next?.tagName, 'TABLE');
  const blogger = document.getElementById('blogger')!;
  const lead = runBoundary(blogger, blogger.firstChild!);
  assert.equal((lead.last as Element).tagName, 'BR');
  assert.equal(lead.next?.className, 'separator');
});

test('a wrapper holding only an image stays inside a sentence it sits in; between sentences it splits', () => {
  // An equation image centred in its own block: a Blogger separator, QuickLaTeX's <p>, a README's <div align="center">.
  const document = documentFor(`
    <div id="blogger" class="post-body">The kinetic energy of the particle is<br><div class="separator" style="clear:both;text-align:center"><a href="eq.png"><img src="eq.png"></a></div>where m is the mass and v the velocity.<br><br>Next we look at momentum.</div>
    <ul><li id="quicklatex">The energy satisfies <p class="ql-center-displayed-equation"><span class="ql-right-eqno"> &nbsp; </span><span class="ql-left-eqno"> &nbsp; </span><img class="ql-img-displayed-equation" src="eq.png"></p> for every particle at rest.</li>
    <li id="centered">The loss is <div align="center"><img src="loss.svg"></div><!-- equation --> summed over all training samples.</li></ul>
    <div id="photo">Day three in Kyoto<br><div class="separator"><a href="kyoto.jpg"><img src="kyoto.jpg"></a></div>We woke up early and walked to the temple.</div>
    <div id="colon">The setup looks like this:<div class="separator"><img src="setup.png"></div>where every box is a service.</div>
    <div id="quoted">She said “we are done.”<div class="separator"><img src="end.png"></div>and closed the book.</div>`);
  const runs = (id: string) => segmentsOf(document.getElementById(id)!).map(segment => serializeSegment(segment).sourceText);
  for (const id of ['blogger', 'quicklatex', 'centered']) {
    const host = document.getElementById(id)!;
    assert.deepEqual(segmentsOf(host), [{ host }], id);
  }
  assert.equal(serializeParagraph(document.getElementById('blogger')!).sourceText, 'The kinetic energy of the particle is\nwhere m is the mass and v the velocity.\n\nNext we look at momentum.');
  assert.equal(serializeParagraph(document.getElementById('quicklatex')!).sourceText, 'The energy satisfies  for every particle at rest.');
  // A capital after the image, or a sentence or clause ending before it: separate paragraphs.
  assert.deepEqual(runs('photo'), ['Day three in Kyoto', 'We woke up early and walked to the temple.']);
  assert.deepEqual(runs('colon'), ['The setup looks like this:', 'where every box is a service.']);
  assert.deepEqual(runs('quoted'), ['She said “we are done.”', 'and closed the book.']);
  // A translation inserted beside the image does not change where the sentence ends.
  const blogger = document.getElementById('blogger')!;
  const translation = document.createElement('div'); translation.setAttribute('data-oit-owned', 'translation'); translation.textContent = 'Une traduction.';
  blogger.querySelector('.separator')!.before(translation);
  assert.deepEqual(segmentsOf(blogger), [{ host: blogger }]);
  const photo = document.getElementById('photo')!;
  photo.querySelector('.separator')!.after(translation);
  assert.deepEqual(runs('photo'), ['Day three in Kyoto', 'We woke up early and walked to the temple.']);
});

test('display math, block images and icons stay inside their sentence; a code block still splits', () => {
  // KaTeX and MathJax display math, and Tailwind's base styles (every img and svg a block).
  const document = documentFor(`<style>.katex-display{display:block} img,svg,video{display:block}</style>
    <p id="mathjax">We have <mjx-container class="MathJax" display="true" style="display:block"><mjx-math>E=mc2</mjx-math></mjx-container> which implies that mass is energy.</p>
    <p id="katex">Then the integral <span class="katex-display"><span class="katex">∫ f dx</span></span> converges for every bounded function.</p>
    <div id="mathjax2">Since <div class="MathJax_Display"><span class="MathJax">x &gt; 0</span></div> the sum converges.</div>
    <div id="mathjax2-svg">Since <div class="MathJax_SVG_Display"><span class="MathJax_SVG"><svg viewBox="0 0 8 8"><path d="M0 0"></path></svg></span></div> the sum converges.</div>
    <p id="image">Click the <img src="gear.png" alt=""> icon to open the settings.</p>
    <p id="icon">Press <svg viewBox="0 0 8 8"><text>+</text></svg> to add a row.</p>
    <div id="video">Watch the clip <video src="clip.mp4">No video support.</video> before you start.</div>
    <div id="code">Run this command:<pre><code>npm start</code></pre>Then open the page.</div>`);
  for (const id of ['mathjax', 'katex', 'mathjax2', 'mathjax2-svg', 'image', 'icon', 'video']) {
    const host = document.getElementById(id)!;
    assert.deepEqual(segmentsOf(host), [{ host }], id);
  }
  assert.equal(serializeParagraph(document.getElementById('mathjax')!).sourceText, 'We have  which implies that mass is energy.');
  assert.deepEqual(segmentsOf(document.getElementById('code')!).map(segment => serializeSegment(segment).sourceText), ['Run this command:', 'Then open the page.']);
});

test('MathJax 2 CommonHTML display math stays inside its sentence', () => {
  // The default output of MathJax 2.7's TeX-AMS_CHTML configs, with and without AssistiveMML:
  // a display:block span whose glyphs are text in aria-hidden spans, MathML beside them.
  const style = `<style>.mjx-chtml{display:inline-block;white-space:nowrap}.MJXc-display{display:block;text-align:center;margin:1em 0}
    .mjx-math{display:inline-block}.mjx-math *{display:inline-block}
    .MJX_Assistive_MathML{position:absolute!important;top:0;left:0;clip:rect(1px,1px,1px,1px);height:1px!important;width:1px!important;overflow:hidden!important;display:block!important}</style>`;
  const display = (assistive: boolean, wrapper = 'mjx-chtml MJXc-display') => `<span class="MathJax_Preview" style="display:none"></span><span class="${wrapper}"><span class="mjx-chtml MathJax_CHTML" role="presentation">`
    + `<span class="mjx-math"${assistive ? ' aria-hidden="true"' : ''}><span class="mjx-mrow"><span class="mjx-mi"><span class="mjx-char">E</span></span><span class="mjx-mo"><span class="mjx-char">=</span></span><span class="mjx-mi"><span class="mjx-char">m</span></span></span></span>`
    + (assistive ? '<span class="MJX_Assistive_MathML MJX_Assistive_MathML_Block"><math display="block"><mi>E</mi><mo>=</mo><mi>m</mi></math></span>' : '')
    + '</span></span><script type="math/tex; mode=display">E=m</script>';
  const document = documentFor(`${style}<p id="assistive">We have <i id="a"></i> which implies that mass is energy.</p>
    <ul><li id="item">The energy satisfies <i id="b"></i> for every particle at rest.</li></ul>
    <p id="plain">We have <i id="c"></i> which implies that mass is energy.</p>
    <div id="site-wrapper">We have <i id="d"></i> which implies that mass is energy.</div>`);
  // MathJax inserts its output with DOM calls; so does this test.
  const insert = (id: string, html: string) => { const template = document.createElement('template'); template.innerHTML = html; document.getElementById(id)!.replaceWith(template.content); };
  insert('a', display(true)); insert('b', display(true)); insert('c', display(false));
  // A site's own block around the math: its only visible text is the math.
  insert('d', `<div class="equation" style="display:block">${display(true, 'mjx-chtml MathJax_CHTML_wrapper')}</div>`);
  for (const [id, text] of [['assistive', 'We have  which implies that mass is energy.'], ['item', 'The energy satisfies  for every particle at rest.'], ['plain', null], ['site-wrapper', 'We have  which implies that mass is energy.']] as const) {
    const host = document.getElementById(id)!;
    assert.deepEqual(segmentsOf(host), [{ host }], id);
    if (text) assert.equal(serializeParagraph(host).sourceText, text, id);
  }
});

test('on Hacker News, the signed-in user\'s own name in the top bar is not picked either', () => {
  const document = new JSDOM('<table><tr><td><span class="pagetop"><a id="me" href="user?id=quietgardener">quietgardener</a> (1234) | <a id="logout" href="logout?goto=news">logout</a></span></td></tr></table>', { url: 'https://news.ycombinator.com/news' }).window.document;
  assert.deepEqual(scanParagraphs(document.body).map(element => serializeParagraph(element).sourceText), ['(1234) | logout']);
});
