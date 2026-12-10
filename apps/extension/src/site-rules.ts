/**
 * Per-site reading scopes. On application-like sites most visible text is UI
 * chrome (names, handles, menus, counters, trends); translating it all crowds
 * the layout without helping the reader. A rule with `include` limits
 * translation to the content people actually read there; `exclude` drops
 * metadata inside that content (labels, citations, edit links, tags).
 *
 * Selectors come from each site's rendered DOM. Prefer stable hooks
 * (data-testid, semantic classes, ids) over generated class names.
 */
export interface SiteRule {
  /** Only text inside these elements is translated. */
  include?: string;
  /** Text inside these elements is never translated, even within `include`. */
  exclude?: string;
}

interface Entry extends SiteRule {
  /** Matched against `location.hostname`; omitted means any host. */
  host?: RegExp;
  /** Matched against `location.pathname`; omitted means every page of the host. */
  path?: RegExp;
  /**
   * A selector the page must match. Docs generators and forum software mark
   * their pages the same way on every domain, so one entry covers them all.
   */
  detect?: string;
}

const list = (...selectors: string[]) => selectors.join(',');

/**
 * The first entry whose host, path and detection all match wins; no match means
 * whole-page translation. Site entries come before tool entries, so a known
 * site keeps its own rule even when it is built with a detected tool.
 */
const RULES: Entry[] = [
  {
    // Posts (quoted ones too), bios, link cards, Community Notes and articles.
    // Names, handles, timestamps, sidebars, trends, menus and action bars stay original.
    host: /(?:^|\.)(?:x|twitter)\.com$/,
    include: list(
      '[data-testid="tweetText"]', '[data-testid="UserDescription"]',
      '[data-testid="card.layoutLarge.detail"]', '[data-testid="card.layoutSmall.detail"]',
      '[data-testid="birdwatch-pivot"]', '[data-testid="twitter-article-title"]',
      '[data-testid="twitterArticleRichTextView"]', '[data-testid="longformRichTextComponent"]',
    ),
  },
  {
    // READMEs, issues, PRs, discussions, releases and wikis (all `.markdown-body`), issue/PR titles,
    // and repository descriptions in the About box, trending, search, profiles and repository lists.
    // File trees, code, commit lists, labels, user names and counters stay original.
    host: /^github\.com$/,
    include: list(
      '.markdown-body', '.markdown-title', '[data-testid="issue-title"]', '[data-testid="issue-listitem-title-link"]',
      '[class*="sidebarSection"] p[class*="description__"]', 'article.Box-row > p',
      '[data-testid="results-list"] [class^="Content__"]', '[itemprop="description"]',
      '.user-profile-bio', '.pinned-item-desc',
    ),
    exclude: '[class*="MarkdownViewerHelpText"]',
  },
  {
    // Story titles, comments and Ask/Show HN text. Domains, users, points, ages and links stay original.
    host: /^news\.ycombinator\.com$/,
    include: list('.titleline > a', '.commtext', '.toptext'),
    exclude: '.reply',
  },
  {
    host: /^lobste\.rs$/,
    include: list('.story .link', '.story_text', '.comment_text'),
  },
  {
    // New Reddit (shreddit) and old Reddit: post titles, self-text and comments.
    host: /(?:^|\.)reddit\.com$/,
    include: list(
      '[slot="title"]', 'h1[id^="post-title"]', '[data-testid="post-title-text"]', '[slot="text-body"]',
      '[slot="comment"]', '[property="schema:articleBody"]', 'a.title', '.usertext-body .md',
    ),
  },
  {
    // Question titles, question/answer bodies, comments, and question lists.
    host: /(?:^|\.)(?:stackoverflow\.com|stackexchange\.com|superuser\.com|serverfault\.com|askubuntu\.com|mathoverflow\.net|stackapps\.com)$/,
    include: list(
      '#question-header h1', '.js-post-body', '.comment-copy',
      '.s-post-summary--content-title', '.s-post-summary--content-excerpt',
    ),
  },
  {
    // Article title and body. Edit links, citation markers, reference lists,
    // navboxes, infoboxes, maintenance notices and categories stay original.
    host: /(?:^|\.)wikipedia\.org$/,
    include: list('#firstHeading', '#mw-content-text'),
    exclude: list(
      '.mw-editsection', 'sup.reference', '.mw-cite-backlink', '.reflist', '.references', '.mw-references-wrap', '.refbegin',
      '.navbox', '.navbox-styles', '.vertical-navbox', '.sidebar', '.infobox', '.ambox', '.ombox', '.tmbox', '.metadata',
      '.shortdescription', '.catlinks', '#toc', '.toc', '.sistersitebox', '.side-box', '.portalbox', '.noprint',
    ),
  },
  {
    // Titles and abstracts on abstract, listing and search pages; the body of HTML papers.
    // Authors, subjects, IDs, dates, references, equation/section numbers and tables stay original.
    host: /(?:^|\.)(?:arxiv\.org|ar5iv\.org)$/,
    include: list(
      'h1.title.mathjax', 'blockquote.abstract', 'dd .list-title', 'dd p.mathjax',
      'li.arxiv-result p.title', 'li.arxiv-result .abstract-short', 'li.arxiv-result .abstract-full',
      'article.ltx_document',
    ),
    exclude: list(
      '.descriptor', '.abstract a.is-size-7', '.ltx_authors', '.ltx_bibliography', '.ltx_tag', '.ltx_dates',
      '.ltx_TOC', '.ltx_page_footer', '.ltx_tabular', '.ltx_equation', '.ltx_equationgroup', '.ltx_listing',
    ),
  },
  {
    // Video titles, the description once expanded, and comments. Channel names, counts and menus stay original.
    host: /(?:^|\.)youtube\.com$/,
    include: list(
      'h1.ytd-watch-metadata', '#description-inline-expander #expanded', '#content-text',
      'h3.ytLockupMetadataViewModelHeadingReset', 'h3:has(#video-title)',
    ),
  },
  { host: /^huggingface\.co$/, path: /^\/papers\/[^/]+/, include: list('h1', 'h2 + div p') },
  {
    // Model/dataset cards, docs, blog and the daily-papers list. Repository names, tags and stats stay original.
    host: /^huggingface\.co$/,
    include: list('.model-card-content', '.prose-doc', '.blog-content', 'article h3', 'a[href^="/blog/"] h2', 'a[href^="/blog/"] h3'),
  },
  {
    // The article itself: no sidebars, table of contents, compatibility tables or live examples.
    host: /^developer\.mozilla\.org$/,
    include: list('main#content .layout__header h1', 'main#content .layout__body', '.main-page-content'),
    exclude: list('aside', '.example-header', 'mdn-compat-table-lazy', '.bc-table', 'interactive-example', '.baseline-indicator'),
  },
  {
    host: /^pubmed\.ncbi\.nlm\.nih\.gov$/,
    include: list('.docsum-title', '.full-view-snippet', 'h1.heading-title', '.abstract-content'),
  },
  {
    // Result titles and snippets; authors, venues and the [PDF]/[BOOK] tags stay original.
    host: /^scholar\.google\.[a-z.]+$/,
    include: list('.gs_rt', '.gs_rs'),
    exclude: list('.gs_ctg2', '.gs_ctc', '.gs_ct1', '.gs_ct2'),
  },
  { host: /^(?:www\.)?google\.[a-z.]+$/, path: /^\/search/, include: list('#search h3', '#search .VwiC3b') },
  {
    host: /^openreview\.net$/,
    include: list('.forum-title h2', '.note-content-value'),
    exclude: '.note-content-field',
  },
  { host: /^pypi\.org$/, include: list('.package-description__summary', '.project-description') },
  { host: /^(?:www\.)?npmjs\.com$/, include: '#readme' },
  {
    // Go package docs: package overview and doc comments. Declarations, the index,
    // "Added in" versions and example code stay original.
    host: /^pkg\.go\.dev$/,
    include: list('.Documentation-content', '.UnitReadme-content', '.UnitHeader-overview'),
    exclude: list(
      '.Documentation-toc', '.Documentation-index', '.Documentation-declaration', '.Documentation-sinceVersion',
      '.Documentation-typeHeader', '.Documentation-typeFuncHeader', '.Documentation-typeMethodHeader', '.Documentation-functionHeader',
      '.Documentation-exampleButtonsContainer', '.Documentation-exampleOutputLabel', '.Documentation-exampleCode', '.Documentation-exampleOutput',
    ),
  },

  // Docs generators and forum software, detected on any domain.
  {
    // Docusaurus docs and blog pages (custom home pages keep whole-page translation).
    detect: 'html.plugin-docs, html.plugin-blog',
    include: list('.theme-doc-markdown', 'article .markdown', 'article header h1', 'article header h2'),
    exclude: list(
      '.hash-link', '.theme-doc-toc-mobile', '.theme-doc-footer', '.theme-blog-footer-edit-meta-row', '.theme-code-block',
      '.theme-doc-version-badge', '.theme-doc-breadcrumbs', '.theme-last-updated', '.theme-edit-this-page',
    ),
  },
  {
    // VitePress: the doc body, and the hero text and feature cards on home pages.
    detect: 'meta[name="generator"][content^="VitePress"]',
    include: list('.vp-doc', '.VPHero .text', '.VPHero .tagline', '.VPFeature .title', '.VPFeature .details'),
    exclude: list('.header-anchor', '.vp-code-block-title', '.vp-code-group .tabs', '.lang', '.edit-link', '.prev-next', '.pager-link'),
  },
  {
    // Material for MkDocs and Zensical.
    detect: '[data-md-component="content"]',
    include: '.md-content',
    exclude: list('.md-content__button', '.md-path', '.headerlink', '.md-source-file', '.md-feedback', '.tabbed-labels', '.md-tags', '.md-annotation__index', '.md-clipboard'),
  },
  {
    // Sphinx with any theme (Python docs, Read the Docs, Furo, PyData, Alabaster, Book):
    // the main article. API signatures, permalinks, source links, toctrees,
    // in-page tables of contents and previous/next links stay original.
    detect: 'script[src*="documentation_options.js"], html[data-content_root]',
    include: '[role="main"]',
    exclude: list(
      '.headerlink', '.viewcode-link', '.viewcode-back', 'dt.sig', '.sig', '.toctree-wrapper', '.related', '.sphinxsidebar',
      '.rst-footer-buttons', '.wy-breadcrumbs', '.bd-sidebar-secondary', '.bd-toc', '.bd-header-article', '.bd-footer-article',
      '.prev-next-area', '.prev-next-footer', '.content-icon-container', '.related-pages', '.sd-tab-label', '.tab-set > label', '.copybtn', '.citation',
      'nav', 'footer',
    ),
  },
  {
    // GitBook: page title and description, then the page blocks.
    detect: 'meta[name="generator"][content^="GitBook"]',
    include: list('header:has(+ .contents) h1', 'header:has(+ .contents) > p', '.contents[data-content-ref-root]'),
  },
  {
    // rustdoc (docs.rs, the standard library): doc comments and item summaries,
    // not signatures, item names or stability badges.
    detect: 'meta[name="generator"][content="rustdoc"]',
    include: list('.docblock', '.docblock-short'),
    exclude: list(
      '.doc-anchor', '.code-header', '.example-wrap', '.stab', '.tooltip',
      // Hundreds of near-identical trait impl notes ("Performs the conversion.").
      '#trait-implementations-list', '#synthetic-implementations-list', '#blanket-implementations-list',
    ),
  },
  {
    // Discourse forums: topic titles, topic lists and posts. Usernames, dates,
    // categories, tags, like counts and quote attributions stay original.
    detect: 'meta[name="generator"][content^="Discourse"]',
    include: list('h1[data-topic-id]', 'a.raw-topic-link', '.topic-excerpt', '.cooked'),
    exclude: list('aside.quote > .title', '.lightbox-wrapper .meta', '.topic-statuses'),
  },
  {
    // Mastodon (any instance): posts, link cards and profile bios; not names, handles or counters.
    detect: '#mastodon',
    include: list('.status__content__text', '.status-card__title', '.status-card__description', '.account__header__content'),
  },
];

const cache = new WeakMap<Document, { href: string; rule?: SiteRule }>();

function detected(document: Document, selector: string): boolean {
  try { return !!document.querySelector(selector); } catch { return false; }
}

/** Re-evaluated when a single-page app changes its URL. */
export function siteRule(document: Document): SiteRule | undefined {
  let href = '', host = '', path = '';
  try {
    const location = document.location;
    if (location) ({ href, hostname: host, pathname: path } = location);
  } catch { /* detached document */ }
  const known = cache.get(document);
  if (known?.href === href) return known.rule;
  host = host.toLowerCase();
  const rule = RULES.find(entry => (!entry.host || entry.host.test(host)) && (!entry.path || entry.path.test(path))
    && (!entry.detect || detected(document, entry.detect)));
  const value = rule ? { include: rule.include, exclude: rule.exclude } : undefined;
  cache.set(document, { href, rule: value });
  return value;
}
