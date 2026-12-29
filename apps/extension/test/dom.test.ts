import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { paragraphCandidates, paragraphOwner, renderTranslation, scanParagraphs, serializeParagraph, translatable } from '../src/dom';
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

const X_TIMELINE = `
<header role="banner"><nav role="navigation"><a href="/home"><span>Home</span></a><a href="/explore"><span>Explore</span></a></nav></header>
<main role="main"><div aria-label="Timeline: Your Home Timeline">
  <article role="article" data-testid="tweet">
    <div data-testid="User-Name"><a href="/jack"><span>Jack Dorsey</span></a><a href="/jack"><span>@jack</span></a><time datetime="2026-12-01">Dec 1</time></div>
    <div lang="en" dir="auto" data-testid="tweetText"><span>Shipping a new protocol today, read more at </span><a href="https://t.co/x"><span>example.com/post</span></a><span> and tell me what you think.</span></div>
    <div role="link"><div data-testid="tweetText"><span>A quoted post with its own words.</span></div></div>
    <div data-testid="card.layoutLarge.detail"><div><span>example.com</span></div><div><span>A card headline about the protocol</span></div></div>
    <div role="group"><div data-testid="reply"><span>1.2K</span></div><div data-testid="like"><span>24K</span></div></div>
    <div role="button"><span>Show more replies</span></div>
  </article>
</div></main>
<div data-testid="sidebarColumn"><section><h2>What's happening</h2><div data-testid="trend"><span>Trending in Technology</span><span>Quantum computing</span></div></section>
<div data-testid="UserCell"><span>Ada Lovelace</span><span>@ada</span><span>Follows you</span></div></div>`;

test('on X only posts, cards and bios are translated; names, handles, sidebars and controls stay original', () => {
  for (const host of ['x.com', 'twitter.com', 'mobile.twitter.com']) {
    const document = new JSDOM(X_TIMELINE, { url: `https://${host}/home` }).window.document;
    assert.deepEqual(scanParagraphs(document.body).map(node => serializeParagraph(node).sourceText), [
      'Shipping a new protocol today, read more at example.com/post and tell me what you think.',
      'A quoted post with its own words.',
      'A card headline about the protocol',
    ], host);
  }
  const profile = new JSDOM('<div data-testid="UserName"><span>Ada Lovelace</span></div><div data-testid="UserDescription"><span>Writing about engines and poetry.</span></div>', { url: 'https://x.com/ada' }).window.document;
  assert.deepEqual(scanParagraphs(profile.body).map(node => serializeParagraph(node).sourceText), ['Writing about engines and poetry.']);
});

test('the X reading scope is the paragraph even when the scope element is inline', () => {
  const document = new JSDOM('<div>Sidebar label<span data-testid="tweetText">Inline post <b>text</b> here.</span></div>', { url: 'https://x.com/home' }).window.document;
  const paragraphs = scanParagraphs(document.body);
  assert.deepEqual(paragraphs.map(node => node.getAttribute('data-testid')), ['tweetText']);
});

test('other sites keep translating navigation and headings outside the X scope', () => {
  const document = documentFor(X_TIMELINE);
  const texts = scanParagraphs(document.body).map(node => serializeParagraph(node).sourceText);
  assert.ok(texts.includes("What's happening"));
  assert.ok(!texts.includes('Show more replies'), 'widget roles are UI controls');
  assert.ok(!texts.includes('1.2K') && !texts.includes('@jack'));
});

test('handles, links, counters and timestamps alone are not translation requests', () => {
  for (const value of ['@jack', '#AI', '1.2K', '24K', '3h', '12:30', '2026/12/10', 'example.com', 'https://t.co/abc', 'me@example.com', '@jack · 3h']) assert.equal(translatable(value), false, value);
  for (const value of ['Hello world', 'Dec 1', '你好', 'Read example.com today', '3 new posts']) assert.equal(translatable(value), true, value);
});

// Real sites send a doctype: without one, class selectors match case-insensitively.
const texts = (html: string, url: string) => scanParagraphs(new JSDOM(`<!DOCTYPE html>${html}`, { url }).window.document.body).map(node => serializeParagraph(node).sourceText.replace(/\s+/g, ' ').trim());

test('GitHub: READMEs, issue titles/bodies and descriptions, not file trees, names or counters', () => {
  assert.deepEqual(texts(`
    <header><nav><a href="/features">Product</a><a href="/pricing">Pricing</a></nav></header>
    <div class="sidebarSection__x"><h2><span>About</span></h2><p class="description__abc">Visual Studio Code is a code editor.</p></div>
    <table><tr><td><a href="/src">src</a></td><td><a href="/c/1">Merge pull request from a branch</a></td><td>2 days ago</td></tr></table>
    <article class="markdown-body"><h2>Getting started</h2><p>Install the extension and open a folder.</p><pre>npm install</pre></article>`,
    'https://github.com/microsoft/vscode'), ['Visual Studio Code is a code editor.', 'Getting started', 'Install the extension and open a folder.']);
  assert.deepEqual(texts(`
    <h1><bdi class="markdown-title" data-testid="issue-title">Crash when opening large files</bdi><span>#123</span></h1>
    <a data-testid="avatar-link" href="/octocat">octocat</a><span>opened 3 days ago</span>
    <div data-testid="issue-body-viewer"><div class="markdown-body"><span class="MarkdownViewerHelpText__x">No description provided.</span><p>The editor freezes on files over a gigabyte.</p></div></div>
    <div data-testid="sidebar-labels-section"><span>bug</span><span>needs triage</span></div>`,
    'https://github.com/microsoft/vscode/issues/123'), ['Crash when opening large files', 'The editor freezes on files over a gigabyte.']);
});

test('Hacker News: titles and comments, not domains, users, points or links', () => {
  assert.deepEqual(texts(`
    <table><tr class="athing"><td class="title"><span class="rank">1.</span></td><td class="title"><span class="titleline"><a href="https://example.com">Run an operating system as an app</a><span class="sitebit comhead"> (<a href="from?site=example.com"><span class="sitestr">example.com</span></a>)</span></span></td></tr>
    <tr><td class="subtext"><span class="score">120 points</span> by <a class="hnuser">someone</a> <span class="age">3 hours ago</span> | <a>hide</a> | <a>45 comments</a></td></tr></table>
    <div class="comment"><div class="commtext c00">Tried it on my phone.<p>Gestures do not work yet.</p></div><div class="reply"><p><a href="reply?id=1">reply</a></p></div></div>`,
    'https://news.ycombinator.com/item?id=1'), ['Run an operating system as an app', 'Tried it on my phone.', 'Gestures do not work yet.']);
});

test('arXiv: titles and abstracts without labels, authors or subjects', () => {
  assert.deepEqual(texts(`
    <h1 class="title mathjax"><span class="descriptor">Title:</span>Attention Is All You Need</h1>
    <div class="authors"><span class="descriptor">Authors:</span><a href="/a">Ashish Vaswani</a>, <a href="/b">Noam Shazeer</a></div>
    <blockquote class="abstract mathjax"><span class="descriptor">Abstract:</span>The dominant sequence transduction models are based on recurrent networks.</blockquote>
    <td class="tablecell label">Subjects:</td><td class="tablecell subjects">Computation and Language (cs.CL)</td>`,
    'https://arxiv.org/abs/1706.03762'), ['Attention Is All You Need', 'The dominant sequence transduction models are based on recurrent networks.']);
  assert.deepEqual(texts(`
    <dl id="articles"><dt><a href="/abs/1">arXiv:2612.00001</a> [<a href="/pdf/1">pdf</a>]</dt>
    <dd><div class="meta"><div class="list-title mathjax"><span class="descriptor">Title:</span> Compact Adaptation for Retrieval</div>
    <div class="list-authors"><a href="/x">Ada Lovelace</a></div><div class="list-subjects"><span class="descriptor">Subjects:</span> Computation and Language (cs.CL)</div>
    <p class="mathjax">Support logs are noisy and verbose.</p></div></dd></dl>`,
    'https://arxiv.org/list/cs.CL/new'), ['Compact Adaptation for Retrieval', 'Support logs are noisy and verbose.']);
  assert.deepEqual(texts(`
    <h1 class="title is-clearfix">Showing 1–50 of 187,974 results for all: transformer</h1>
    <ol><li class="arxiv-result"><p class="list-title"><a href="/abs/1">arXiv:2612.15489</a> [<a href="/pdf/1">pdf</a>, <a href="/ps/1">ps</a>, <a href="/format/1">other</a>]</p>
    <p class="title is-5 mathjax">Learning to Write Visual Memories</p><p class="authors"><span>Authors:</span><a href="/s">Thao Nguyen</a></p>
    <p class="abstract mathjax"><span class="search-hit">Abstract</span>: <span class="abstract-short">We introduce a memory-writing agent. <a class="is-size-7">▽ More</a></span><span class="abstract-full" style="display: none;">We introduce a memory-writing agent that learns.</span></p></li></ol>`,
    'https://arxiv.org/search/?query=transformer'), ['Learning to Write Visual Memories', 'We introduce a memory-writing agent.']);
  assert.deepEqual(texts(`
    <nav class="ltx_page_navbar"><nav class="ltx_TOC"><a href="#S1">1 Introduction</a></nav></nav>
    <article class="ltx_document"><h1 class="ltx_title ltx_title_document">Mistral 7B</h1><div class="ltx_authors"><span class="ltx_personname">Albert Jiang</span></div>
    <section class="ltx_section"><h2 class="ltx_title"><span class="ltx_tag ltx_tag_section">1 </span>Introduction</h2><div class="ltx_para"><p class="ltx_p">We introduce a language model.</p></div></section>
    <figure><figcaption><span class="ltx_tag ltx_tag_figure">Figure 1: </span>Sliding window attention.</figcaption></figure>
    <section class="ltx_bibliography"><ul><li><span class="ltx_bibblock">A. Author. Some cited paper title. 2020.</span></li></ul></section></article>`,
    'https://arxiv.org/html/2310.06825'), ['Mistral 7B', 'Introduction', 'We introduce a language model.', 'Sliding window attention.']);
});

test('Wikipedia: article prose, not edit links, citations, navboxes or references', () => {
  assert.deepEqual(texts(`
    <div id="mw-panel"><a href="/wiki/Main_Page">Main page</a></div>
    <h1 id="firstHeading">Transformer (deep learning)</h1>
    <div id="mw-content-text"><div class="mw-parser-output"><div class="shortdescription">Machine learning architecture</div>
    <p>A transformer is a neural network architecture.<sup class="reference"><a href="#cite-1">[1]</a></sup></p>
    <div class="mw-heading"><h2>History</h2><span class="mw-editsection">[<a href="?action=edit">edit</a>]</span></div>
    <div class="navbox"><a href="/a">Related topic one</a> <a href="/b">Related topic two</a></div>
    <div class="reflist"><ol class="references"><li>Vaswani, Ashish. Attention is all you need.</li></ol></div></div></div>`,
    'https://en.wikipedia.org/wiki/Transformer_(deep_learning)'), ['Transformer (deep learning)', 'A transformer is a neural network architecture.', 'History']);
});

test('rules follow single-page navigation and only apply on their paths', () => {
  const window = new JSDOM('<h1>Attention Is All You Need</h1><div><h2>Abstract</h2><div><p>The dominant models are recurrent.</p></div></div>', { url: 'https://huggingface.co/papers/1706.03762' }).window;
  const read = () => scanParagraphs(window.document.body).map(node => serializeParagraph(node).sourceText);
  assert.deepEqual(read(), ['Attention Is All You Need', 'The dominant models are recurrent.']);
  window.history.pushState({}, '', '/meta-llama/Llama-3.1-8B');
  assert.deepEqual(read(), []);
  assert.deepEqual(texts('<div id="search"><a><h3>The borrow checker explained</h3><cite>doc.rust-lang.org</cite></a><div class="VwiC3b">Rust uses ownership to manage memory.</div></div>', 'https://www.google.com/search?q=rust'),
    ['The borrow checker explained', 'Rust uses ownership to manage memory.']);
  assert.equal(texts('<div id="search"><h3>Unrelated page heading</h3></div>', 'https://www.google.com/maps').length, 1);
});

test('docs generators are detected on any domain and translate only the article', () => {
  // Docusaurus
  assert.deepEqual(texts(`
    <nav class="theme-layout-navbar"><a href="/docs">Docs</a><a href="/blog">Blog</a></nav>
    <aside class="theme-doc-sidebar-container"><a class="theme-doc-sidebar-item-link">Getting started</a></aside>
    <div class="theme-doc-markdown markdown"><header><h1>Introduction</h1></header><p>Ship a documentation site in no time.<a class="hash-link" href="#x">​</a></p></div>
    <div class="theme-doc-toc-desktop"><a href="#a">Fast track</a></div>
    <footer class="theme-doc-footer"><a class="theme-edit-this-page">Edit this page</a></footer>`.replace('<nav', '<html class="plugin-docs plugin-id-default"><body><nav'),
    'https://docs.example.dev/docs'), ['Introduction', 'Ship a documentation site in no time.']);
  // VitePress
  assert.deepEqual(texts(`<meta name="generator" content="VitePress v2.0.0">
    <aside class="VPSidebar"><a class="VPLink">Routing</a></aside>
    <div class="vp-doc"><h1>Getting Started<a class="header-anchor" href="#x">​</a></h1><p>Try it in your browser.</p></div>
    <a class="pager-link prev" href="/a"><span>Previous page</span></a>`,
    'https://vitepress.dev/guide/getting-started'), ['Getting Started', 'Try it in your browser.']);
  // Material for MkDocs
  assert.deepEqual(texts(`
    <nav class="md-nav"><a class="md-nav__link">Tutorial - User Guide</a></nav>
    <div class="md-content" data-md-component="content"><article class="md-content__inner md-typeset">
    <nav class="md-path"><a class="md-path__link">Learn</a></nav><h1>First Steps<a class="headerlink" href="#">¶</a></h1><p>The simplest file looks like this.</p></article></div>`,
    'https://fastapi.tiangolo.com/tutorial/first-steps/'), ['First Steps', 'The simplest file looks like this.']);
  // Sphinx (any theme)
  assert.deepEqual(texts(`<script src="_static/documentation_options.js"></script>
    <div class="sphinxsidebar"><h3>Navigation</h3><p>Previous topic</p></div>
    <div class="body" role="main"><h1><code class="xref py py-mod docutils literal notranslate"><span class="pre">functools</span></code> — Higher-order functions<a class="headerlink" href="#">¶</a></h1>
    <dl class="py function"><dt class="sig sig-object py">functools.cache(user_function)</dt><dd><p>Simple lightweight unbounded function cache.</p></dd></dl>
    <div class="toctree-wrapper"><ul><li><a href="x.html">Installation guide</a></li></ul></div></div>`,
    'https://docs.python.org/3/library/functools.html'), ['— Higher-order functions', 'Simple lightweight unbounded function cache.']);
  // rustdoc
  assert.deepEqual(texts(`<meta name="generator" content="rustdoc">
    <nav class="sidebar"><a href="#">Derive Macros</a></nav>
    <div class="main-heading"><h1>Crate serde</h1></div>
    <div class="docblock"><h2><a class="doc-anchor" href="#serde">§</a>Serde</h2><p>Serde is a framework for serializing data.</p></div>
    <div id="trait-implementations-list"><div class="docblock"><p>Performs the conversion.</p></div></div>`,
    'https://docs.rs/serde/latest/serde/'), ['Serde', 'Serde is a framework for serializing data.']);
  // A site rule wins over a detected tool; pages without a tool marker stay whole-page.
  assert.deepEqual(texts('<script src="_static/documentation_options.js"></script><div role="main"><p>Main article.</p></div><p>Elsewhere words.</p>', 'https://example.com/docs/'),
    ['Main article.']);
  assert.deepEqual(texts('<div role="main"><p>Main article.</p></div><p>Elsewhere words.</p>', 'https://example.com/docs/'), ['Main article.', 'Elsewhere words.']);
});

test('Discourse forums translate titles and posts, not names, dates or quote attributions', () => {
  assert.deepEqual(texts(`<meta name="generator" content="Discourse 2026.11.0">
    <h1 data-topic-id="1"><span class="topic-statuses"></span><a class="fancy-title" href="/t/1">How do you filter uncertain annotations?</a></h1>
    <div class="topic-meta-data"><span class="names"><a href="/u/ada">ada_lovelace</a></span><span class="relative-date">2h</span></div>
    <div class="cooked"><aside class="quote"><div class="title">alan said:</div><blockquote><p>Quoted text from an earlier post.</p></blockquote></aside><p>I am building a dataset for robots.</p></div>
    <div class="post-controls"><span>3 likes</span></div>`,
    'https://discuss.pytorch.org/t/1'), ['How do you filter uncertain annotations?', 'Quoted text from an earlier post.', 'I am building a dataset for robots.']);
});

test('text inside a closed <details> is hidden until it opens', () => {
  const document = new JSDOM('<!DOCTYPE html><details><summary>Show the explanation</summary><p>Hidden explanation text.</p></details>', { url: 'https://example.com/' }).window.document;
  const read = () => scanParagraphs(document.body).map(node => serializeParagraph(node).sourceText);
  assert.deepEqual(read(), ['Show the explanation']);
  document.querySelector('details')!.setAttribute('open', '');
  assert.deepEqual(read(), ['Show the explanation', 'Hidden explanation text.']);
});

test('a positioned app shell taller than the window is not mistaken for an off-screen skip link', () => {
  const window = new JSDOM('<!DOCTYPE html><div id="app" style="position:absolute;top:0;left:0;right:0;bottom:-3759px"><h1 id="title">Let us build a model from scratch</h1></div><a id="skip" href="#main" style="position:absolute;left:-10000px">Skip to content</a>', { url: 'https://example.com/' }).window;
  const document = window.document;
  // jsdom has no layout: give the shell its real on-page box, and the skip link its off-page box.
  document.querySelector('#app')!.getBoundingClientRect = () => new window.DOMRect(0, 0, 1009, 4527);
  document.querySelector('#skip')!.getBoundingClientRect = () => new window.DOMRect(-10000, 0, 120, 20);
  assert.deepEqual(scanParagraphs(document.body).map(node => serializeParagraph(node).sourceText), ['Let us build a model from scratch']);
});

test('pretty-printed HTML indentation collapses, empty inline wrappers drop, and pure code/unit tokens skip translation', () => {
  const document = documentFor('<p>\n    Read   \n    <a href="#empty"></a><a href="/x">\n      this   guide\n    </a>\n    today.<br>Next line.\n  </p>');
  const serialized = serializeParagraph(document.querySelector('p')!);
  assert.equal(serialized.text, 'Read [[OIT_OPEN_0]] this guide [[OIT_CLOSE_0]] today.\nNext line.');
  assert.doesNotMatch(serialized.text, /\t| {2,}/);
  assert.equal(serialized.sourceText.replace(/ {2,}/g, ' '), 'Read this guide today.\nNext line.');
  for (const skip of ['src/components/App.tsx', '--max-tokens', 'v2.4.1-beta.1', 'a3f9c2d1e4', 'snake_case_var', 'camelCaseFn', '120ms', '4.5GB', '60fps']) {
    assert.equal(translatable(skip), false, skip);
  }
  assert.equal(translatable('Use camelCaseFn in src/app.ts today'), true);
});

test('expanded site and CMS rules focus on reading content on Substack, BBC, Nature, Mintlify and Ghost', () => {
  assert.deepEqual(texts(`
    <header><nav><a href="/">Home</a></nav></header>
    <h1 class="post-title">DeepSeek Flash Architecture</h1>
    <div class="body markup"><p>Sparse attention cuts memory traffic.</p><div class="subscribe-widget"><p>Subscribe now</p></div></div>`,
    'https://newsletter.substack.com/p/deepseek'), ['DeepSeek Flash Architecture', 'Sparse attention cuts memory traffic.']);
  assert.deepEqual(texts(`
    <meta name="generator" content="Ghost 5.90">
    <nav><a href="/about">About</a></nav>
    <h1 class="gh-article-title">Fast Browser Translation</h1>
    <section class="gh-content"><p>Stream lines as they arrive.</p><div class="gh-post-upgrade-cta"><p>Upgrade membership</p></div></section>`,
    'https://engineering.example.org/fast-translation/'), ['Fast Browser Translation', 'Stream lines as they arrive.']);
  assert.deepEqual(texts(`
    <nav><a href="/news">News</a></nav>
    <article><div data-component="headline-block"><h1>Global Chips Summit</h1></div><div data-component="text-block"><p>Engineers gathered in Tokyo.</p></div><div data-component="tag-list"><a href="/t">Technology</a></div></article>`,
    'https://www.bbc.com/news/articles/c123'), ['Global Chips Summit', 'Engineers gathered in Tokyo.']);
});

test('translate="no" on <html> or <body> blocks only browser auto-translate; opt-outs inside the page still count', () => {
  const read = (html: string) => {
    const document = new JSDOM(`<!DOCTYPE html>${html}`, { url: 'https://example.com/post' }).window.document;
    return scanParagraphs(document.body).map(node => serializeParagraph(node).sourceText.trim());
  };
  // LinkedIn, for one, marks the whole page this way to keep Chrome's translator off it.
  assert.deepEqual(read('<html lang="en" translate="no"><body><main><p>A post about reproducible research tools.</p><p translate="no">Brand Name Inc.</p></main></body></html>'), ['A post about reproducible research tools.']);
  assert.deepEqual(read('<html class="notranslate"><body class="notranslate"><p>Readers still choose to translate this.</p><p class="notranslate">Keep this as is, please.</p></body></html>'), ['Readers still choose to translate this.']);
});

test('LinkedIn translates post, comment and job text, not names, headlines or the sidebar', () => {
  const document = new JSDOM(`<!DOCTYPE html><html lang="en" translate="no"><body><main>
    <aside><p>Sichuan University Alumni</p><p>Try Premium for HK$0 and access exclusive tools</p></aside>
    <div role="list"><div role="listitem">
      <p>Jane Researcher</p><p>Senior scientist working on reproducible machine learning</p>
      <p><span data-testid="expandable-text-box">We released an open benchmark for evaluating long-document reading.</span></p>
      <button data-testid="expandable-text-button">…more</button>
      <div data-testid="commentListAbc"><p><span data-testid="expandable-text-box">Congratulations, this looks really useful for our lab.</span></p></div>
    </div></div>
  </main></body></html>`, { url: 'https://www.linkedin.com/feed/' }).window.document;
  assert.deepEqual(scanParagraphs(document.body).map(node => serializeParagraph(node).sourceText.trim()), [
    'We released an open benchmark for evaluating long-document reading.',
    'Congratulations, this looks really useful for our lab.',
  ]);
});

test('forum software is recognized on any domain: titles and posts, not names, signatures or quote headers', () => {
  const read = (html: string, url: string) => scanParagraphs(new JSDOM(html, { url }).window.document.body).map(node => serializeParagraph(node).sourceText.replace(/\s+/g, ' ').trim());
  // XenForo (Physics Forums and thousands more).
  assert.deepEqual(read(`<!DOCTYPE html><html id="XF" data-app="public"><body>
    <nav><a>Forums</a><a>Quantum Physics</a></nav><h1 class="p-title-value">Do any Bell papers plot raw data for controls?</h1>
    <article class="message"><h4 class="message-name">renormalize</h4><div class="message-body"><div class="bbWrapper">
      <blockquote class="bbCodeBlock bbCodeBlock--quote"><div class="bbCodeBlock-title">Scott said:</div><div class="bbCodeBlock-content">Raw data shows the correlation clearly.</div></blockquote>
      I would like to see the uncorrected coincidence counts first.</div></div>
      <aside class="message-signature"><div class="bbWrapper">Physics is fun, mostly.</div></aside></article></body></html>`, 'https://www.physicsforums.com/threads/x.1/'), [
    'Do any Bell papers plot raw data for controls?', 'Raw data shows the correlation clearly.', 'I would like to see the uncorrected coincidence counts first.',
  ]);
  // vBulletin 3: the "Originally Posted by" line inside a quote stays original.
  assert.deepEqual(read(`<!DOCTYPE html><html><head><meta name="generator" content="vBulletin 3.8.9"></head><body>
    <div id="post_message_1"><div class="smallfont">Quote:</div><table><tr><td class="alt2"><div>Originally Posted by <strong>MangoNrFive</strong> <a href="#p">View Post</a></div><div>Your boundary condition is zero at the wall.</div></td></tr></table>
    Would you change the boundary condition at the next step?</div></body></html>`, 'https://www.cfd-online.com/Forums/main/1-x.html'), [
    'Your boundary condition is zero at the wall.', 'Would you change the boundary condition at the next step?',
  ]);
});

test('job boards translate titles and descriptions, not filters, locations or Apply buttons', () => {
  const read = (html: string, url: string) => scanParagraphs(new JSDOM(`<!DOCTYPE html>${html}`, { url }).window.document.body).map(node => serializeParagraph(node).sourceText.replace(/\s+/g, ' ').trim());
  // Lever's job list: one section holds the filters and every posting.
  assert.deepEqual(read(`<div class="section-wrapper"><div class="section page-centered"><div class="filter-bar">Location Team Work type</div>
    <div class="postings-wrapper"><div class="posting"><a class="posting-btn-submit">Apply</a><a class="posting-title"><h5 data-qa="posting-name">Administrative Business Partner</h5>
    <div class="posting-categories">On-site — Full-time London, United Kingdom</div></a></div></div></div></div>`, 'https://jobs.lever.co/palantir'), ['Administrative Business Partner']);
  assert.deepEqual(read(`<h2 data-automation-id="jobPostingHeader">Senior Software Engineer - Networking</h2><div data-automation-id="locations">US, CA, Santa Clara</div>
    <div data-automation-id="jobPostingDescription"><p>Build the industry's most open network operating system.</p></div><a data-automation-id="adventureButton">Apply</a>`,
  'https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/x'), ['Senior Software Engineer - Networking', "Build the industry's most open network operating system."]);
});
