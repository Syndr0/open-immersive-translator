# Repository Guidelines for Agents

## Reader UI Design Principles (`apps/reader`)

This app follows a strict monochrome, editorial minimalist aesthetic (pure `#fff` / `#000` canvas, subtle neutral cards, `1px` hairlines, high-contrast monochrome pills). When adding features or modifying `apps/reader`, preserve visual and architectural consistency strictly.

### 1. Layout & Information Architecture (Never Inflate Chrome)
- **Single sidebar only**: Never introduce a second sidebar, secondary TOC drawer, or third sidebar tab.
- **Fixed sidebar rhythm**:
  - Top row (`.sidebar-head`): brand mark on the left, sidebar collapse button on the right — nothing else.
  - Second row (`.library-heading`): two-tab `Segmented` switch (`Library | Contents`) on the left; contextual icon actions (`Search` + `+` on `Library`, fold-all icon on `Contents`) on the right.
- **Unified Library**: All documents and books (PDF, EPUB, Markdown, DOCX, HTML, TXT) live in the single `Library` list. Do not split `Books` into a separate tab or add a `Documents` nav button.
- **Unified Contents**: Papers and multi-chapter books share the same `OutlineTree` in the `Contents` tab. Opening a document, a book included, never switches the sidebar tab. For multi-chapter books, `Contents` shows chapters as top-level nodes and expands the active chapter's subsections inline.
- **Direct actions over modals**: Clicking `+` opens the native file picker directly (no intermediate dropzone modal); batch drag-and-drop works directly on the sidebar.

### 2. Zero Redundant Small Text, Counters, or Status Microcopy
- **Never** add helper captions, format lists, or file-size hints under dropzones, inputs, or headings (e.g. no `"PDF, EPUB… up to 150 MB"`).
- **Never** display numeric counters, page numbers, or progress captions in the UI:
  - No `1 / 160`, `150 / 4218 translated`, `Reading pages 8 / 400…`, `12/45`, `p. 195`, or `· 25 chapters`.
  - Translation progress renders **only** as a flush `2px` hairline bar (`.translation-progress`) with zero visible text (use `aria-label` / `aria-valuenow` for accessibility).
  - Deferred/loading states use a clean spinner without verbose sub-captions.
- **Library item rows**: Show only the filename (`<strong>`) and uppercase format (`<small>PDF</small>`, `<small>EPUB</small>`) — no chapter counts, page counts, or badges.
- **No duplicate headers or labels**:
  - Do not repeat the document title, cover, or author metadata inside the sidebar.
  - Do not add a `.chapter-banner` above a chapter's content heading.
  - Previous/Next chapter buttons show only the chevron and chapter title — no `<small>Previous</small>` / `<small>Next</small>` kicker text.
  - In `Contents`, deduplicate a chapter's leading heading against its chapter row and filter out admonition callout headings (`NOTE`, `TIP`, `WARNING`, `CAUTION`, `IMPORTANT`, `注`, `提示`, `注意`, `警告`).
- **Silent completion**: Never add success/completion/stopped notice bars or collapsible info banners. Control state communicates completion (e.g. `Download` becomes enabled; the translation bar disappears once done). Only actionable issues (server offline, demo mode, errors) use `.message`.

### 3. Reuse Primitives & Visual Discipline
- **Reuse before creating**: Build new UI on existing primitives (`Segmented`, `OutlineTree`, `Menu`, `.icon-button`, `.button.primary` / `.button.outline`). Do not create parallel styling systems for new features.
- **Monochrome discipline**: Avoid decorative color accents or status checkmarks in navigation lists. Maintain high contrast in dark mode (`> 8:1` for secondary text on `#000`). Search inputs use neutral gray/charcoal focus borders, never blue.
- **Read-only translations**: Do not add manual per-block translation editing UI.

### 4. Verification & Anti-Regression Guardrails
- Before finishing changes, run `npm run check`, `npm test`, and `npm run build` (plus affected Playwright E2E specs in `tests/e2e/`).
- When adding or refactoring reader UI, add negative E2E assertions to guard minimalism (e.g. verifying no secondary TOC drawer, no dropzone hint, no progress counter text, and clean format-only library labels).
