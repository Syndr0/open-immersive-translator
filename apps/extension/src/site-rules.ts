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
  host: RegExp;
  /** Matched against `location.pathname`; omitted means every page of the host. */
  path?: RegExp;
}

const list = (...selectors: string[]) => selectors.join(',');

/** The first entry whose host and path match wins; no match means whole-page translation. */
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
];

const cache = new WeakMap<Document, { href: string; rule?: SiteRule }>();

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
  const rule = RULES.find(entry => entry.host.test(host) && (!entry.path || entry.path.test(path)));
  const value = rule ? { include: rule.include, exclude: rule.exclude } : undefined;
  cache.set(document, { href, rule: value });
  return value;
}
