# Architecture

## Shared translation boundary

Website paragraphs and document blocks become `{id, text}` segments with source/target language. The server selects an environment-configured provider, protects inline literals, validates identified results and caches compatible successful translations. Provider output remains text; it is never trusted as executable page HTML.

Original source content and translated overlays are stored separately. A document can be translated again without repeating parsing. Job progress records count actual units; cancellation prevents a late job from publishing a newer result.

The OpenAI-compatible chat adapter requests identified JSON translations (and streams compact line-delimited output for websites) from an instruction model. The optional Codex and Antigravity adapters invoke installed CLIs with existing authentication in isolated temporary workspaces without coding tools. Provider keys stay on the backend.

The default no-key `microsoft-free` adapter calls the free Microsoft Translator endpoint that Microsoft Edge uses (`edge.microsoft.com/translate/translatetext`): a JSON array of escaped paragraphs in, one translation per paragraph out, with no key or token. It has no availability guarantee. Literal source markup travels escaped and any tag in a reply is rejected; a placeholder whose closing bracket the service dropped is restored only when it belongs to that paragraph. It replaces the earlier unofficial Google web adapter, and a saved `google-free` choice maps to `microsoft-free`.

Complete paragraphs remain intact on the primary path. If a protected token is damaged, only that paragraph uses bounded prose-fragment recovery; marker-only and punctuation fragments remain local, and original identities/spacing are reassembled without accepting altered markers. Recovery errors are per segment, and a shared rate limit stops remaining recovery groups. Fragment recovery can lose sentence context across inline boundaries; it is a fallback, not a claim of identical translation quality. All adapters pass through the same protected-token validation and provider-scoped cache boundary. Providers translate parsed blocks rather than receiving the original PDF; changing translation providers does not change document recognition or export fidelity.

Providers can declare bounded batch capacity. The broker packs protected chunks across paragraph IDs into actual provider requests, runs as many requests at once as the provider declares (two by default, at most 16), validates complete response ID sets, and emits cumulative progress as original segments finish. Duplicate text within a request shares work. A block longer than one request allows is split at a sentence end where one falls in the second half of the budget, and its translated parts are rejoined with a space where the source had one, except in languages written without spaces between sentences. Cache entries are committed only after a complete original segment validates. Providers without a batching hint retain single-segment behavior. Adapters may return an identified error instead of text for a segment; the broker validates the full ID set and error shape before committing any result, then fails only the affected original block and its aliases. Successful peers remain cacheable, and failed blocks remain retryable. Documents use up to 32 blocks per broker call when the provider supports it, rather than always serializing eight-block groups.

## Website flow

An HTTP/HTTPS content script installs a compact shadow-DOM button on the edge of the top-level page. It toggles between translation and the original page, marks its state with a badge on the icon, reveals small secondary buttons on hover or keyboard focus, can be dragged to either side, and can be hidden per page, per site or everywhere (position and hide choices live in `chrome.storage.local`). It does not scan prose or contact the translation backend before activation. The launcher asks the background worker to start translation for its own sender tab; the toolbar remains another entry point. The script discovers prose in short tasks, prioritizes visible reading content, and queues up to 32 paragraphs/24,000 characters at a time with a 1,200-pixel reading-ahead margin. Hidden descendants and screen-reader-only labels are excluded from translation input. Code, math and safe inline links remain protected.

The background worker brokers short start/status requests to asynchronous API jobs. Polling happens in the content context so a slow local model does not require a long-lived Manifest V3 worker fetch. Running jobs expose cumulative validated results: completed paragraphs render without waiting for the entire group. Loading feedback is removed as each paragraph finishes. Bilingual translations inherit source typography, color and suitable spacing rather than imposing one heading size or universal border. Original DOM nodes remain intact. Restore removes translations, disconnects translation observation and cancels pending jobs, leaving the idle button available. Source changes, body replacements and new sessions invalidate stale results and clean up cloned overlays.

The initial renderer prioritizes safe bilingual prose translation. It does not traverse shadow roots, claim universal interactive-widget fidelity, or OCR canvas/images. Automatic dynamic handling applies after translation is invoked in the current page context.

## Document parsing

OpenAI-compatible APIs receive many paragraphs per request and run several requests in parallel, configurable with `TRANSLATION_BATCH_SEGMENTS`, `TRANSLATION_BATCH_CHARACTERS` and `TRANSLATION_CONCURRENCY`. Moderate parallel batches finish sooner than one large reply, which is capped in length and written token by token; a batch whose reply is cut off or misses a paragraph is split in half and retried, so one difficult paragraph does not fail the rest. On Lecture 3 (110 paragraphs) against a stand-in writing 100 tokens per second, this took 17 s, against 61 s one paragraph at a time and 41 s in a single request.

Documents become typed blocks: `heading`, `paragraph`, `list` (with its marker), `caption`, `footnote`, `reference`, `table` (a Markdown pipe table), `formula` (LaTeX), `figure` (a stored PNG asset) and `code`. Authors and affiliations stay in the original (`translatableBlocks`), also in documents saved with a translation of them, and title-page notes such as "Corresponding author" are left out of the reader and exports (`frontMatterRoles`). Figures, formulas and code are never sent to a provider. Tables are translated cell by cell; cells holding only names, numbers or math are kept. Every provider request for a document carries its title and abstract as terminology context. For a document of more than one batch, an LLM provider also returns a short glossary with the first batch, and every later batch follows it. The first batch, which holds the opening of the document, introduces each abbreviation in full once; the glossary then lists a single short form per term (`LLM=LLM`, never `LLM=大语言模型 (LLM)`), because batches run in parallel and cannot know whether a term was already introduced.

Basic parsing supports text-layer PDF, TXT, Markdown, HTML and DOCX. For PDFs, a layout pass over PDF.js text positions recovers headings (font size and numbering), two-column reading order, lists, captions, footnotes and one block per reference; it rejoins hyphenated words and paragraphs split by page breaks, and drops page numbers, running headers and rotated margin text. It cannot see figures, formulas or table grids. HTML is reduced to safe readable content; importing a document does not execute its scripts.

The recommended PDF parser is MinerU, run as its own local service that the API starts with the models preloaded (`services/api/src/mineru.ts`). Its structured output becomes the same blocks: inline math as `$…$` in prose, display formulas as LaTeX with a cropped image fallback, HTML tables with merged cells as grids, and boxed theorems that layout analysis labels as code or one-column tables turned back into prose. A paragraph cut by a page or column break, or by a figure, table or footnote set into it, is joined again. If it fails, the import falls back to Docling, then to the built-in parser, with a note on the document.

Every PDF, whichever parser read it, then goes from page order to reading order (`services/api/src/arrange.ts`). A numbered figure or table moves with its caption to right after the paragraph that presents it, looking at most two pages of text away; one that nothing nearby refers to stays where it was printed. Publisher boilerplate (permission and copyright notices, the ACM reference format, authors' contact details, submission dates) is left out; ordinary footnotes stay. Block IDs come from the order the parser read the blocks in, so translations hold while later pages arrive and move a figure.

Books are documents with chapters (`kind: 'book'`). EPUBs (`services/api/src/epub.ts`) take theirs from the table of contents; a PDF takes them from its bookmarks, but only when it has 40 pages or more and no Abstract on its first page, so papers with bookmarks stay papers (an API client can ask for a book with `X-Document-Kind: book`). With MinerU, such a PDF opens at once and each chapter's pages are read when the chapter is first opened or translated. The reader lists books with the other documents and their chapters in Contents, where a chapter goes by its translated name once all of it is translated. Credit lines such as "Written by …" stay in the original. The reader loads one chapter at a time, translates a chapter or the rest of the book, and exports books as EPUB 3 too.

The optional Python worker runs Docling with table structure and figure extraction, and emits the same typed blocks plus PNG images. Display formulas are kept as images by default (a formula block with empty LaTeX, an image asset and the PDF text as a hint) because Docling's formula model is too slow on typical CPUs. `DOCLING_FORMULAS=local` runs Docling's model instead. Pages without a text layer are recognized with OCR. Install `workers` requirements in a Python environment and configure:

```dotenv
PARSER=docling
DOCLING_PYTHON=/absolute/path/to/venv/bin/python
```

The worker contract and installation command live beside its source. Parsing models can require substantial downloads and hardware resources. Review their separate licenses. Optional Docling integration does not establish equivalent accuracy to the proprietary recognition backend studied during research.

## Export

HTML and Markdown exports escape untrusted text and include explicit source/translation sections according to the selected mode. Figures are embedded, and HTML formulas are MathML that keeps the LaTeX source. Browser print uses a document-only stylesheet for a reflowed PDF. It cannot preserve original PDF coordinates. Missing/failed translations remain visible as source or are reported; successful output must not silently imply that every segment was translated.

## Local deployment boundary

The API binds to loopback. Provider credentials come from environment variables or from the app's Translation service screen, which saves them in the data folder's `settings.json` (owner-readable only). They are never returned by the API, stored in the browser, or readable by extension settings or page scripts. Browser extensions may read which service is active but cannot change it, because a changed service address redirects where text and keys are sent. Browser origins and request hosts are checked. Uploaded files and persistent caches remain in an ignored data directory. A network-hosted multi-user service requires authentication, resource limits, ownership checks and user-separated storage beyond this local deployment.

## Deliberate future work

- Source geometry for layout-preserving PDF output.
- Per-site extraction rules authored independently with regression fixtures.
- Accessible translation-only display, richer trusted inline reconstruction and frame coordination.
- A separate coordinate-preserving PDF backend with font and overflow handling.

The research exposed client interfaces and rendering behavior. It did not recover private OCR models, training, production backend code or remote prompts. This implementation uses its own provider prompts and adapters.
