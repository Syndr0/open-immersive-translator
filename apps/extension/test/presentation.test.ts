import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { createTranslationPresentation, presentationFingerprint, syncSiblingSpacing } from '../src/presentation';
import { renderTranslation, serializeParagraph } from '../src/dom';

const documentFor = (html: string) => new JSDOM(html, { url: 'https://example.com/' }).window.document;

test('heading translation captures typography, alignment and margins without copying source identity', () => {
  const document = documentFor('<h1 id="page-title" class="title" data-secret="local" style="font-family:Georgia;font-size:42px;font-weight:700;color:rgb(24,40,56);line-height:1.2;text-align:center;margin:12px 7px 20px">Page heading</h1>');
  const host = document.querySelector('h1')!;
  const originalHtml = host.outerHTML;
  const { element, placement } = createTranslationPresentation(host);
  assert.equal(placement, 'after');
  assert.equal(element.style.fontFamily, 'Georgia');
  assert.equal(element.style.fontSize, '42px');
  assert.equal(element.style.fontWeight, '700');
  assert.equal(element.style.color, 'rgb(24, 40, 56)');
  assert.equal(element.style.textAlign, 'center');
  assert.equal(element.style.marginLeft, '7px');
  assert.equal(element.style.marginBottom, '20px');
  // Tight pairing gap (7px) against h1's 20px bottom margin -> -13px top margin, never copying h1's top margin.
  assert.equal(element.style.marginTop, '-13px');
  assert.equal(element.getAttribute('role'), 'heading');
  assert.equal(element.getAttribute('aria-level'), '1');
  assert.equal(element.hasAttribute('id'), false);
  assert.equal(element.hasAttribute('class'), false);
  assert.equal(element.hasAttribute('data-secret'), false);
  element.textContent = '页面标题'; host.after(element);
  assert.equal(document.querySelector('h1'), host);
  assert.equal(host.outerHTML, originalHtml);
  element.remove(); assert.equal(host.outerHTML, originalHtml);
});

test('heading with large top margin and small bottom margin binds tightly to its original instead of drifting toward metadata', () => {
  const document = documentFor('<article><h1 style="font-size:32px;margin:40px 0 8px">How I self-host my agent factory</h1><div class="meta">2026-12-01</div></article>');
  const host = document.querySelector('h1')!;
  const { element, placement } = createTranslationPresentation(host);
  assert.equal(placement, 'after');
  // Effective gap = 8px (h1 margin-bottom) + (-4px) = 4px, strictly smaller than the 8px gap before .meta.
  assert.equal(element.style.marginTop, '-4px');
  assert.equal(element.style.marginBottom, '8px');
});

test('body paragraphs tighten intra-pair spacing below inter-paragraph margins and handle vertical flex gaps', () => {
  const document = documentFor(`
    <article><p id="prose" style="font-size:16px;margin:0 0 22px">First body paragraph.</p></article>
    <section style="display:flex;flex-direction:column;row-gap:20px"><h2 id="flex-h" style="font-size:24px;margin:0">Flex heading</h2><p id="flex-p" style="font-size:16px;margin:0">Flex paragraph.</p></section>
    <div style="display:flex;flex-direction:row;column-gap:16px"><p id="row-p" style="font-size:16px;margin:10px 0 20px">Horizontal flex item.</p></div>
  `);
  const prose = createTranslationPresentation(document.querySelector('#prose')!).element;
  assert.equal(prose.style.marginTop, '-16px'); // 22 + (-16) = 6px intra-pair vs 22px inter-paragraph
  assert.equal(prose.style.marginBottom, '22px');

  const flexHeading = createTranslationPresentation(document.querySelector('#flex-h')!).element;
  assert.equal(flexHeading.style.marginTop, '-16px'); // 20px row-gap + (-16px) = 4px
  const flexPara = createTranslationPresentation(document.querySelector('#flex-p')!).element;
  assert.equal(flexPara.style.marginTop, '-14px'); // 20px row-gap + (-14px) = 6px

  // Horizontal flex keeps vertical row alignment instead of pulling margin-top upward.
  const rowPara = createTranslationPresentation(document.querySelector('#row-p')!).element;
  assert.equal(rowPara.style.marginTop, '10px');
});

test('dark navigation links retain their computed appearance and use inline wrappers without clobbering start spacing', () => {
  const document = documentFor('<style>nav a{color:rgb(250,250,250);font-family:Arial;font-size:15px;font-weight:600;text-decoration:underline;margin-left:0px}</style><nav style="background:rgb(20,30,40)"><a href="/news">Latest news</a></nav>');
  const host = document.querySelector('a')!;
  const serialization = serializeParagraph(host);
  const { element, placement } = createTranslationPresentation(host, serialization.sourceText.length);
  assert.equal(element.tagName, 'SPAN');
  assert.equal(element.style.display, 'inline');
  assert.equal(placement, 'after');
  assert.equal(element.style.marginLeft, '');
  assert.equal(element.style.color, 'rgb(250, 250, 250)');
  assert.equal(element.style.fontWeight, '600');
  element.append(renderTranslation(serialization, serialization.text.replace('Latest news', '最新消息'), document));
  host.after(element);
  assert.equal(element.querySelector('a')?.getAttribute('href'), '/news');
  assert.equal((element.querySelector('a') as HTMLElement).style.color, 'rgb(250, 250, 250)');
  assert.equal(host.textContent, 'Latest news');
});

test('horizontal flex navigation items stay inline on one row and group tightly with their source', () => {
  const document = documentFor(`
    <header style="display:flex;flex-direction:row;justify-content:space-between;column-gap:16px"><a id="brand" href="/" style="display:block">My Blog</a><nav>Links</nav></header>
    <nav><ul style="display:flex;flex-direction:row;column-gap:24px"><li id="nav-li"><a href="/about">about me</a></li></ul></nav>
    <nav id="flex-links" style="display:flex;flex-direction:row;column-gap:20px"><a id="flex-a" href="/search" style="display:block">search</a></nav>
  `);
  const brandResult = createTranslationPresentation(document.querySelector('#brand')!, 'My Blog'.length);
  assert.equal(brandResult.placement, 'after');
  assert.equal(brandResult.element.getAttribute('data-oit-layout'), 'inline');
  assert.equal(brandResult.element.style.marginRight, 'auto');
  assert.equal(brandResult.element.style.marginLeft, 'calc(0.35em - 16px)');

  const liResult = createTranslationPresentation(document.querySelector('#nav-li')!, 'about me'.length);
  assert.equal(liResult.placement, 'append');
  assert.equal(liResult.element.tagName, 'SPAN');
  assert.equal(liResult.element.getAttribute('data-oit-layout'), 'inline');
  assert.equal(liResult.element.style.marginLeft, '');

  const aResult = createTranslationPresentation(document.querySelector('#flex-a')!, 'search'.length);
  assert.equal(aResult.placement, 'after');
  assert.equal(aResult.element.tagName, 'SPAN');
  assert.equal(aResult.element.getAttribute('data-oit-layout'), 'inline');
  assert.equal(aResult.element.style.marginLeft, 'calc(0.35em - 20px)');
});

test('blockquote indentation and padded borders remain aligned in the matching block presentation', () => {
  const document = documentFor(`
    <blockquote id="margins" style="margin-left:40px;margin-right:35px;font-style:italic;color:rgb(55,55,55)">A quoted passage.</blockquote>
    <blockquote id="padded" style="margin:16px 0;padding-left:16px;border-left:4px solid rgb(200,200,200)">A bordered quote.</blockquote>
  `);
  const host = document.querySelector('#margins')!;
  const { element, placement } = createTranslationPresentation(host);
  assert.equal(placement, 'after');
  assert.equal(element.style.marginLeft, '40px');
  assert.equal(element.style.marginRight, '35px');
  assert.equal(element.style.fontStyle, 'italic');
  assert.equal(element.style.display, 'block');

  const padded = createTranslationPresentation(document.querySelector('#padded')!).element;
  assert.equal(padded.style.marginLeft, '20px');
  assert.equal(padded.style.paddingLeft, '');
});

test('list, table and inside-host targets stay inside without double-indenting outer margins', () => {
  const document = documentFor('<ul><li style="margin:10px 0 12px 24px">List content</li></ul><table><tbody><tr><td>Cell content</td></tr></tbody></table><div id="tail" style="margin:16px 0 16px 20px">Intro<p>More</p></div>');
  for (const selector of ['li', 'td']) {
    const result = createTranslationPresentation(document.querySelector(selector)!);
    assert.equal(result.placement, 'append');
    assert.equal(result.element.style.marginLeft, '0px');
    assert.equal(result.element.style.marginBottom, '0px');
    assert.equal(result.element.style.marginTop, '6px');
  }
  const inside = createTranslationPresentation(document.querySelector('#tail')!, 5, { inside: true }).element;
  assert.equal(inside.style.marginLeft, '0px');
  assert.equal(inside.style.marginBottom, '0px');
  assert.equal(inside.style.marginTop, '6px');
});

test('syncSiblingSpacing tightens top margin when a former :last-child gains bottom margin after insertion', () => {
  const document = documentFor('<style>.card p{font-size:16px;margin:0 0 18px}.card p:last-child{margin-bottom:0}</style><div class="card"><p>Final paragraph.</p></div>');
  const host = document.querySelector('p')!;
  const { element } = createTranslationPresentation(host);
  assert.equal(element.style.marginBottom, '0px');
  assert.equal(element.style.marginTop, '6px');
  host.after(element);
  syncSiblingSpacing(host, element);
  assert.equal(element.style.marginTop, '-12px'); // 18px live margin-bottom + (-12px) = 6px
  assert.equal(element.style.marginBottom, '0px'); // preserves original card bottom edge
});

test('slotted web-component hosts keep sibling translations in the same named slot and omit slot when placed inside', () => {
  const document = documentFor(`
    <shreddit-post>
      <a id="feed-title" slot="title" href="/r/n8n/comments/1" style="display:block;font-size:18px;margin:0 0 8px">Self-hosted Notion AI</a>
      <h1 id="detail-title" slot="title" style="font-size:24px;margin:0 0 16px">Self-hosted Notion AI</h1>
      <li id="slotted-li" slot="items" style="margin:0 0 8px">Slotted list item</li>
    </shreddit-post>
  `);
  const feed = createTranslationPresentation(document.querySelector('#feed-title')!, 'Self-hosted Notion AI'.length);
  assert.equal(feed.placement, 'after');
  assert.equal(feed.element.getAttribute('slot'), 'title');
  assert.equal(feed.element.style.marginTop, '-5px');
  assert.equal(feed.element.style.marginBottom, '8px');

  const detail = createTranslationPresentation(document.querySelector('#detail-title')!, 'Self-hosted Notion AI'.length);
  assert.equal(detail.placement, 'after');
  assert.equal(detail.element.getAttribute('slot'), 'title');
  assert.equal(detail.element.style.marginTop, '-12px');
  assert.equal(detail.element.style.marginBottom, '16px');

  const inside = createTranslationPresentation(document.querySelector('#slotted-li')!, 'Slotted list item'.length);
  assert.equal(inside.placement, 'append');
  assert.equal(inside.element.hasAttribute('slot'), false);
});

test('presentation signatures exclude dimensions and position changed by inserted translations', () => {
  const document = documentFor('<p style="width:200px;height:20px;position:relative;left:0px;font-size:16px">Stable source.</p>');
  const host = document.querySelector('p') as HTMLElement;
  const initial = presentationFingerprint(host);
  host.style.width = '400px'; host.style.height = '80px'; host.style.left = '25px'; host.style.marginBottom = '40px';
  assert.deepEqual(presentationFingerprint(host), initial);
  host.style.fontSize = '20px';
  assert.notDeepEqual(presentationFingerprint(host), initial);
});
