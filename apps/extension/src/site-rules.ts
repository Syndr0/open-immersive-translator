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
    // Posts, comments and job descriptions (one test id in the current layout), plus the older
    // layout's post, comment, article and job text. Names, headlines, sidebars, reactions,
    // menus and the job list stay original.
    host: /(?:^|\.)linkedin\.com$/,
    include: list(
      '[data-testid="expandable-text-box"]',
      '.update-components-text', '.comments-comment-item__main-content', '.comments-comment-item-content-body',
      '.jobs-description__content', '.reader-article-header__title', '.reader-article-content',
    ),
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
  {
    // GitLab: READMEs, issue/MR titles, descriptions and comment bodies.
    host: /(?:^|\.)gitlab\.com$/,
    include: list('.md', '.js-task-list-container', '[data-testid="issue-title"]', '.detail-page-description .title', '.note-text'),
  },
  {
    // Substack newsletters: article title, subtitle, post body and comments.
    host: /(?:^|\.)substack\.com$/,
    include: list('h1.post-title', 'h3.subtitle', '.body.markup', '.available-content', '.comment-body'),
    exclude: list('.subscribe-widget', '.subscription-widget-wrap', '.post-ufi', '.captioned-button-wrap'),
  },
  {
    // Medium publications: article body only, not nav, clap/share toolbars or recommendations.
    host: /(?:^|\.)medium\.com$/,
    include: 'article',
    exclude: list('nav', 'footer', '[data-testid="audioPlayButton"]', '[data-testid="headerSocialShareButton"]'),
  },
  {
    // Bluesky: post copy and profile bios; not handles, names, nav or counters.
    host: /^bsky\.app$/,
    include: list('[data-testid="postText"]', '[data-testid="profileHeaderDescription"]'),
  },
  {
    // Major English news & tech journalism: article headlines, standfirsts and body prose.
    host: /(?:^|\.)(?:bbc\.com|bbc\.co\.uk)$/,
    include: list('article', '[data-component="headline-block"]', '[data-component="text-block"]', '[data-component="subheadline-block"]'),
    exclude: list('[data-component="links-block"]', '[data-component="tag-list"]', '[data-component="byline-block"]', 'aside'),
  },
  {
    host: /(?:^|\.)theguardian\.com$/,
    include: list('[data-gu-name="headline"]', '[data-gu-name="standfirst"]', '[data-gu-name="body"]'),
    exclude: list('aside', '[data-gu-name="meta"]', '[data-component="rich-link"]'),
  },
  {
    host: /(?:^|\.)nytimes\.com$/,
    include: list('article header h1', 'article header p', 'section[name="articleBody"]'),
    exclude: list('aside', 'nav', 'footer', '[data-testid="companionColumn"]'),
  },
  {
    host: /(?:^|\.)reuters\.com$/,
    include: list('[data-testid="Heading"]', '[data-testid="Body"]', 'article [data-testid^="paragraph-"]'),
    exclude: list('aside', 'nav', 'footer'),
  },
  {
    host: /(?:^|\.)(?:techcrunch\.com|theverge\.com|wired\.com|arstechnica\.com)$/,
    include: list('article header h1', 'article header h2', '.entry-content', '.post-content', '.duet--article--article-body-component', '[data-testid="BodyWrapper"]', '#comments .body'),
    exclude: list('aside', 'nav', 'footer', '.related-posts', '.newsletter-signup', '.ad-wrapper'),
  },
  {
    // Academic publishers: titles, abstracts and article bodies, not references/metrics/author bars.
    host: /(?:^|\.)(?:nature\.com|springer\.com|link\.springer\.com)$/,
    include: list('h1.c-article-title', '#Abs1-content', '.c-article-body', '.c-article-section__content'),
    exclude: list('.c-article-references', '.c-bibliographic-information', '.c-article-author-list', 'aside', 'nav'),
  },
  {
    host: /(?:^|\.)aclanthology\.org$/,
    include: list('#title', '.acl-abstract', 'p.d-sm-flex span.d-block strong a'),
  },
  {
    host: /(?:^|\.)semanticscholar\.org$/,
    include: list('[data-test-id="paper-detail-title"]', '[data-test-id="abstract-text"]', '[data-test-id="tldr-text"]', '.cl-paper-title', '.cl-paper-abstract'),
  },
  {
    host: /(?:^|\.)(?:notion\.site|notion\.so)$/,
    include: '.notion-page-content',
  },

  // Career sites and the job boards behind most company career pages: job titles and
  // descriptions (and Glassdoor reviews). Companies, locations, salaries, filters and
  // application forms stay original.
  {
    host: /(?:^|\.)indeed\.[a-z.]+$/,
    include: list('[data-testid="jobsearch-JobInfoHeader-title"]', '#jobDescriptionText', 'h2.jobTitle'),
  },
  {
    host: /(?:^|\.)glassdoor\.[a-z.]+$/,
    include: list('[id^="jd-job-title"]', '[class*="JobDetails_jobDescription"]', '[data-test="job-title"]', '[data-test^="review-text-"]'),
  },
  {
    // Greenhouse boards, current and classic.
    host: /^(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io$/,
    include: list('.job__title h1', '.job__description', '.app-title', '#content'),
  },
  {
    // Lever: the posting's sections, not its header (team, location), the Apply block or
    // the job list's filters, locations and Apply buttons.
    host: /^jobs\.(?:eu\.)?lever\.co$/,
    include: list('.posting-headline h2', '[data-qa="posting-name"]', '.section.page-centered:not(.posting-header):not(.last-section-apply):not(:has(.postings-wrapper))'),
  },
  {
    host: /\.myworkdayjobs\.com$/,
    include: list('[data-automation-id="jobTitle"]', '[data-automation-id="jobPostingHeader"]', '[data-automation-id="jobPostingDescription"]'),
  },
  {
    // Questions and answers; names, credentials, votes and ads stay original.
    host: /(?:^|\.)quora\.com$/,
    include: list('.puppeteer_test_question_title', '.puppeteer_test_answer_content'),
  },

  // Docs generators, CMS blogs and forum software, detected on any domain.
  {
    // Substack custom domains.
    detect: 'meta[name="generator"][content*="Substack"], .available-content .body.markup',
    include: list('h1.post-title', 'h3.subtitle', '.body.markup', '.comment-body'),
    exclude: list('.subscribe-widget', '.subscription-widget-wrap', '.post-ufi'),
  },
  {
    // Medium custom domains.
    detect: 'meta[property="al:ios:app_name"][content="Medium"]',
    include: 'article',
    exclude: list('nav', 'footer'),
  },
  {
    // Dev.to and Forem communities on any domain.
    detect: 'meta[name="forem:name"]',
    include: list('#main-title h1', '#article-body', '.crayons-story__title', '.comment__body'),
  },
  {
    // Mintlify docs.
    detect: 'meta[name="generator"][content*="Mintlify"], #content-area .mdx-content',
    include: list('#content-area header', '#content-area .mdx-content'),
    exclude: list('nav', 'aside', 'footer', '.code-block'),
  },
  {
    // Astro Starlight docs.
    detect: 'meta[name="generator"][content^="Starlight"], .sl-markdown-content',
    include: list('main h1#_top', '.sl-markdown-content'),
    exclude: list('nav', 'aside', 'footer', '.sl-anchor-link', '.expressive-code'),
  },
  {
    // Nextra docs.
    detect: 'article.nextra-content, main.nextra-content',
    include: list('article.nextra-content', 'main.nextra-content'),
    exclude: list('nav', 'aside', 'footer', '.nextra-toc', '.nextra-breadcrumb'),
  },
  {
    // Quarto / Jupyter Book docs & articles.
    detect: 'meta[name="generator"][content^="quarto" i]',
    include: 'main#quarto-document-content',
    exclude: list('#quarto-margin-sidebar', 'nav', 'footer', '.anchorjs-link', '.sourceCode', '#refs'),
  },
  {
    // Ghost blogs on any domain.
    detect: 'meta[name="generator"][content^="Ghost"]',
    include: list('.gh-article-title', '.gh-article-excerpt', '.gh-content', '.post-full-title', '.post-full-content', '.article-title'),
    exclude: list('nav', 'aside', 'footer', '.gh-post-upgrade-cta', '.kg-bookmark-metadata'),
  },
  {
    // WordPress posts/pages (only when standard article body container is present).
    detect: 'meta[name="generator"][content^="WordPress"]',
    include: list('article .entry-title', 'article .entry-content', 'article .post-content', '.wp-block-post-title', '.wp-block-post-content', '.comment-content'),
    exclude: list('nav', 'aside', 'footer', '.sharedaddy', '.jp-relatedposts', '.post-navigation'),
  },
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
  {
    // Ashby job boards, on jobs.ashbyhq.com or a company's own domain.
    detect: '.ashby-job-posting-heading, .ashby-job-posting-brief-title',
    include: list('.ashby-job-posting-heading', '.ashby-job-posting-brief-title', '.ashby-job-posting-description'),
  },

  // Forum software behind most field-specific communities (science, medicine, finance, law,
  // hardware, games…). Each: thread titles in lists, the thread title and post bodies.
  // Usernames, ranks, dates, signatures, quote attributions ("X said:"), code headers,
  // counters, breadcrumbs and menus stay original.
  {
    detect: 'html#XF[data-app]',
    include: list('h1.p-title-value', '.structItem-title a[data-tp-primary]', '.message-body .bbWrapper'),
    exclude: list('.bbCodeBlock-title', '.message-signature', '.bbCodeBlock--code', '.bbCodeBlock-expandLink'),
  },
  {
    detect: 'body#phpbb',
    include: list('h2.topic-title', 'a.topictitle', '.postbody .content'),
    exclude: list('.signature', 'blockquote cite', '.codebox'),
  },
  {
    // vBulletin 3, 4 and 5.
    detect: 'meta[name="generator"][content^="vBulletin"]',
    include: list(
      'a[id^="thread_title_"]', 'span.threadtitle', 'h1.main-title', 'a.topic-title',
      '[id^="post_message_"]', 'blockquote.postcontent', '.js-post__content-text',
    ),
    exclude: list('[id^="post_message_"] div.smallfont', '[id^="post_message_"] td.alt2 > div:first-child:has(> strong)', '.bbcode_postedby', '.bbcode_description', '.signature', '.signaturecontainer', '.bbcode_code'),
  },
  {
    // Simple Machines Forum.
    detect: '.inner[id^="msg_"], span[id^="msg_"] > a',
    include: list('span[id^="msg_"] > a', '.inner[id^="msg_"]'),
    exclude: list('.quoteheader', '.codeheader', '.signature', '.bbc_code', 'blockquote cite'),
  },
  {
    // Invision Community 4 and 5.
    detect: 'body.ipsApp',
    include: list(
      '.ipsPageHeader__title h1', 'h1.ipsType_pageTitle', '.ipsData__title h4 a', '.ipsDataItem_title .ipsContained > a',
      '[data-role="commentContent"]',
    ),
    exclude: list('.ipsQuote_citation', '[data-role="memberSignature"]', '.ipsCode'),
  },
  {
    detect: 'script[src*="jscripts/general.js"]',
    include: list('.subject_new a', '.subject_old a', '.post_body'),
    exclude: list('.signature', 'blockquote cite', '.codeblock'),
  },
  {
    detect: '#flarum-json-payload',
    include: list('.DiscussionHero-title', '.DiscussionListItem-title', '.Post-body'),
  },
  {
    detect: '[component="post/content"], [component="category/topic"]',
    include: list('[component="topic/title"]', '[component="category/topic"] [component="topic/header"] a', '[component="post/content"]'),
  },
  {
    // Lemmy (any instance): post titles, post bodies and comments, not the community sidebar.
    detect: '#app.lemmy-site',
    include: list('.post-title', '.md-div'),
    exclude: list('aside', '#sidebarContainer'),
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
