# Chrome extension

Build from the repository root with `npm run build --workspace @oit/extension`. In Chrome, open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select `apps/extension/dist`.

Start the local API and document reader using the root setup instructions. A small button appears on the edge of HTTP and HTTPS pages where Chrome permits this extension. Click it to translate with your saved language and backend settings; click it again to show the original page. A check on the icon means the page is translated, a ring means it is working, and a red **!** means something failed. Hover over it (or focus it with the keyboard, or long-press on touch) for small **Translate again** and **×** (hide) buttons. Drag the button to move it: it snaps to the nearer side and keeps that position on every site. Hide it until reload, on one site, or everywhere; the toolbar popup's **Show page button** brings it back. The original text, links and event handlers remain in place. The toolbar popup also provides language selection and translation controls.

The extension reads the rendered DOM and computed CSS locally to group block/inline content into paragraphs. It inserts bilingual additions next to source nodes and copies their typography; the browser's existing CSS still determines layout. It sends prepared paragraph text to the backend, not the whole page's HTML/CSS.

Translation targets reading content, not interface chrome. Interactive widgets (buttons, tabs, menu items, switches and other ARIA widget roles) are left alone. So is text that is only handles, hashtags, links, e-mail addresses or numbers and counters such as `1.2K` or `3h`. When a block's own text sits before nested paragraphs (a Hacker News comment, a list item with a sub-list), its translation goes right after that text. Inline text longer than a short title gets its translation on its own line.

On these sites, [`src/site-rules.ts`](src/site-rules.ts) limits translation to what people read there. Names, handles, counters, sidebars, menus and metadata keep their original text and layout:

| Site | Translated | Left original |
| --- | --- | --- |
| X / Twitter | Posts (quoted ones too), bios, link cards, Community Notes, articles | Names, handles, timestamps, trends, sidebars, action bars |
| GitHub | READMEs, issues, PRs, discussions, releases, wikis, issue/PR titles, repository descriptions (About, trending, search, profiles) | File trees, code, commit lists, labels, user names, counters |
| Hacker News, Lobsters | Story titles, comments, story text | Domains, users, points, ages, links |
| LinkedIn | Posts, comments, job descriptions, articles | Names, headlines, sidebars, reactions, menus, job lists |
| Indeed, Glassdoor | Job titles and descriptions, Glassdoor review text | Companies, locations, salaries, filters |
| Greenhouse, Lever, Workday job boards | Job titles and descriptions | Teams, locations, application forms, Apply buttons |
| Quora | Questions and answers | Names, credentials, votes, ads |
| Reddit (new and old) | Post titles, self-text, comments | Subreddit and user names, votes, menus |
| Stack Overflow / Stack Exchange | Question titles, questions, answers, comments, question lists | Votes, tags, user cards, sidebars |
| Wikipedia | Title and article prose, captions, hatnotes | Edit links, citation markers, references, navboxes, infoboxes, maintenance notices, categories |
| arXiv (and ar5iv) | Titles and abstracts on abstract, listing and search pages; the body of HTML papers | Authors, subjects, IDs, dates, references, section/equation numbers, tables |
| Hugging Face | Paper titles and abstracts, the daily-papers list, model/dataset cards, docs, blog | Repository names, tags, stats, file lists |
| YouTube | Video titles, the description once expanded, comments | Channel names, view counts, menus |
| MDN | The article | Sidebars, table of contents, compatibility tables, live examples |
| PubMed, Google Scholar, Google Search | Result titles and snippets, PubMed titles and abstracts | Authors, venues, URLs, result tags |
| OpenReview, PyPI, npm | Paper titles and note fields, package summaries and READMEs | Field labels, metadata, navigation |
| pkg.go.dev | Package overview and doc comments | Declarations, index, versions, example code |

Docs generators, job boards and forum software are recognized on any domain from the markers they put in every page, so one rule covers every site built with them. A site rule above takes precedence:

| Built with | Examples | Translated | Left original |
| --- | --- | --- | --- |
| Docusaurus | React Native, Jest, Docusaurus docs and blogs | Doc and blog article | Sidebar, table of contents, breadcrumbs, version badge, edit links |
| VitePress | Vite, Vue, Vitest, VitePress | Doc body; hero and feature text on home pages | Sidebar, outline, code-group tabs, prev/next links |
| Material for MkDocs, Zensical | FastAPI, Pydantic, uv | Article | Navigation, breadcrumbs, permalinks, tab labels |
| Sphinx (any theme) | Python, NumPy, pandas, PyTorch, Read the Docs projects | Main article | API signatures, permalinks, toctrees, in-page contents, prev/next links |
| GitBook | GitBook-hosted docs | Page title, description and blocks | Navigation and page outline |
| rustdoc | docs.rs, the Rust standard library | Doc comments and item summaries | Signatures, item names, stability badges, trait-implementation lists |
| Discourse | discuss.pytorch.org, discuss.huggingface.co, community.openai.com | Topic titles, topic lists, posts | Usernames, dates, categories, likes, quote attributions |
| Mastodon | Any instance | Posts, link cards, bios | Names, handles, counters |
| Ashby job boards | jobs.ashbyhq.com and company domains | Job titles and descriptions | Teams, locations, application forms |
| XenForo | Physics Forums, XDA, AnandTech, Student Doctor Network | Thread titles, posts | Usernames, signatures, "X said:" quote headers |
| phpBB | Bogleheads, Raspberry Pi forums, phpbb.com | Topic titles, posts | Usernames, signatures, quote attributions, code boxes |
| vBulletin 3–5 | CFD Online, many engineering and hobby forums | Thread titles, posts | "Originally Posted by" quote headers, signatures |
| Simple Machines Forum | Lazarus/Free Pascal, many hobby forums | Topic titles, posts | Quote and code headers, signatures |
| Invision Community 4–5 | invisioncommunity.com, game and hobby communities | Topic titles, posts | Quote citations, signatures, code |
| MyBB | community.mybb.com | Thread titles, posts | Signatures, quote attributions |
| Flarum | discuss.flarum.org | Discussion titles, posts | Usernames, tags, counters |
| NodeBB | community.nodebb.org | Topic titles, posts | Usernames, counters |
| Lemmy | lemmy.ml, lemmy.world | Post titles, posts, comments | Community sidebar, usernames, votes |

Text inside a closed `<details>` element counts as hidden until it is opened. Every other site is translated as a whole page with the filters above.

Before submitting paragraphs, the extension uses [Chrome's built-in language detection](https://developer.chrome.com/docs/extensions/reference/api/i18n#method-detectLanguage). Confident target-language paragraphs and explicit matching source/target settings are left unchanged without a translation job. Mixed or uncertain paragraphs remain eligible; a page-wide `lang` attribute alone never suppresses foreign text. Detection has a short timeout and no model download. Chinese script conversion stays enabled when the detector reports only generic `zh`. Any identical or whitespace-equivalent returned text is not inserted twice and is counted as **unchanged**, separately from translated paragraphs.

The extension requests `activeTab`, `scripting` and `storage`, plus HTTP access to `localhost`/`127.0.0.1` for your local API. Declarative content scripts request access to HTTP and HTTPS websites so the page control can appear before opening the toolbar. Chrome's site-access setting must permit the page. Injection is limited to the top frame; the toolbar can additionally translate frames covered by its active-tab grant. A page control uses its own sender tab and previously injected frames. It cannot select another tab or supply backend credentials. Provider keys belong on the API server. Settings can change local API/reader ports, source/target language and bilingual theme.

The launcher is passive: installing it does not scan page paragraphs, start a translation job, or send page text to the backend. Translation begins after you choose Translate. After rebuilding an unpacked extension, use **Reload** on its card at `chrome://extensions`, accept any updated site-access permission, and reload website tabs. Repository builds cannot reload a user's installed extension automatically.

Paragraphs near the viewport are queued in bounded batches. When nearby content is finished, the control shows **Ready** with **Scroll to translate more** and stops spinning. Scrolling to deferred content resumes translation automatically; **Translated** means no paragraphs remain. The popup distinguishes active requests from deferred content too. Newly inserted or edited content is reconsidered after a short quiet period. Rich inline tags use a restricted identity-token grammar; code, equations and images remain local protected elements. Provider HTML is never inserted as HTML. Failures are summarized in the page control and popup, leaving source text and layout intact. Translate checks the service before scanning; a connection failure during translation pauses further requests until you choose Retry. The popup checks for reconnection automatically and disables Translate while the service is offline or needs a provider.

Translation uses server jobs and short polling requests. Slow local-model inference does not hold a Manifest V3 service worker fetch open. Restoring/restarting the page aborts polling and cancels the current server job; a session generation also prevents late results from entering the DOM.

This release supports bilingual mode only. Chrome internal pages, the Web Store, built-in PDF views, shadow-root contents and frames without active-tab permission are outside this DOM translator. Reloading or navigating clears translation and requires another user action. It does not translate image-only/canvas text. For PDFs and other files, use the document app. For the production server (`npm start`), change **Settings → Document app** to `http://127.0.0.1:8787`.

Tests cover paragraph grouping, exclusions, safe rich rendering, marker validation, restoration, stale pending responses, host edits and dynamic insertion without self-triggered translation loops.
