# Setup and technical reference

**Bilingual websites and documents, using a translation provider you choose.**

An independent, MIT-licensed implementation of paragraph-based website translation and a reflowed document translation workspace. A Chrome extension and a document reader share one local translation backend. The implementation follows the architecture established during a browser-artifact investigation; it contains original code and uses no Immersive Translate service, proprietary source, branding or rule database.

## What works

- **Websites:** use a small edge button that toggles translation and the original page, can be dragged or hidden, show completed paragraphs progressively in the page's typography, retain the original page, and handle newly inserted content.
- **Interface:** switch between Chinese and English with the **中 / EN** control. Your choice is saved separately from the document translation language.
- **Agent help:** attach a document to your agent and get bilingual files back through the local MCP service. The agent can supply translations using its own model without a separate translation API key.
- **Documents:** import text PDFs, DOCX, HTML, Markdown and TXT; translate blocks; edit translations; export bilingual HTML/Markdown or print to PDF.
- **Providers:** free Microsoft Translator without a key, Google Cloud Translation, local Ollama, an installed Codex or Antigravity CLI, or a compatible chat-completion endpoint. Provider credentials stay in the backend environment.
- **Shared core:** protected code/math/link tokens, identified results, bounded requests, caching and explicit per-segment failures.
- **Papers:** with the [MinerU parser](../workers/mineru/README.md), PDFs keep inline and display math as LaTeX (rendered with KaTeX), tables (each cell translated beside its source), figures, captions, footnotes and references. Docling is a lighter alternative and the fallback. The built-in parser needs no Python: it recovers headings, lists, captions and references from the text layer, but not math, figures or table grids.

Documents are reflowed into a bilingual reading view, not redrawn at the original PDF coordinates. Parser and translation quality depend on the chosen engines; for papers, an LLM provider (Codex or a 7B+ local model) handles terminology better than the free Microsoft service. See [architecture and limits](architecture.md).

## Translate documents with your agent

Attach your file to the agent and ask: **“Use Open Immersive Translator to translate this into Chinese and show me the bilingual output.”** See the [agent service setup and workflow](agent-service.md).

## Quick start

Requirements: Node.js **22.22.2+**, npm, and access to a translation provider. A local language model is optional.

```sh
git clone https://github.com/Syndr0/open-immersive-translator.git
cd open-immersive-translator
npm ci
cp -n .env.example .env
```

The example configuration selects Microsoft Translator's free service. Source text is sent to Microsoft when you translate; no key or billing setup is needed. See the free services below. Start the app:

```sh
npm run dev
```

For offline translation, set `TRANSLATION_PROVIDER=ollama`, install [Ollama](https://ollama.com/) and run `ollama pull qwen3.5:2b` before starting the app. A 7B or larger model is not required. For a smaller download, try `ollama pull qwen3.5:0.8b` and set `OLLAMA_MODEL=qwen3.5:0.8b` in `.env`. Available memory, context length and hardware affect speed and memory use. Smaller models can make more translation or structured-output errors, especially with technical documents. These are setup options, not benchmarked translation-quality recommendations. [Qwen3.5 model catalog](https://ollama.com/library/qwen3.5).

Open **http://127.0.0.1:5173** for the document workspace. The API listens on **http://127.0.0.1:8787**. Choose a target language, import a file and select Translate. Your selected provider must be available for actual translation; there is no silent mock fallback.

### Choose the translation service in the app

Select the service name at the bottom of the sidebar, then **Translation settings**, to open **Translation service**. Pick Microsoft Translator (free), Google Cloud Translation, Ollama, an OpenAI-compatible API, Codex or Antigravity, fill in its address, model or API key, select **Test** to translate one sentence, then **Save**. The change applies to new translations at once; no restart or file editing is needed.

- The same menu, and the service line in the extension popup, switch at once between services that are already set up and between the models the current service lists. They cannot change a server address or key; that stays in **Translation settings**.
- A choice saved in the app is stored in `settings.json` in the data folder and takes precedence over `.env`. The `.env` values below remain the defaults until something is saved.
- API keys are sent only to the local server and are never returned to the page. Changing an OpenAI-compatible server address clears its saved key, so a key is never sent to a server it was not entered for.
- Ollama and OpenAI-compatible services suggest their installed models in the Model field.

For a single-server build:

```sh
npm run build
npm start
```

Open **http://127.0.0.1:8787**. Keep the repository dependencies installed: the API runs TypeScript through `tsx`.

### Free translation without a model or API key

Microsoft Translator (free) needs no account, API key, model download or billing setup. Pick it in the app, or set it in `.env` and restart the API:

```dotenv
TRANSLATION_PROVIDER=microsoft-free
```

It uses the free endpoint Microsoft Edge uses to translate pages (`edge.microsoft.com/translate/translatetext`). It is fast and reachable from mainland China. It batches up to 50 paragraphs within 10,000 characters per request; these are this application's bounds, not a published quota. It handles everyday text and short headings well and is weaker on specialist terms.

It is a free service without published limits or an availability guarantee. Throttling and failures are reported, and the app never falls back to Codex or a paid provider. Source text is sent to Microsoft when you translate; both documents and the extension use it through the same local backend.

Literal source markup is sent escaped and every protected token is validated before local restoration. A closing bracket the service sometimes drops before Chinese text is restored, and a paragraph whose token is still damaged is recovered by translating only the prose between tokens; valid peers are kept.

Earlier versions used Google's unofficial web endpoint as the free default. A saved or configured `google-free` choice now selects Microsoft Translator.

### Use your existing Codex sign-in

The standalone Codex CLI can translate documents using your account's existing allowance. Install it and sign in once:

```bash
npm install -g @openai/codex
codex login
```

Then set these backend values and restart the API:

```dotenv
TRANSLATION_PROVIDER=codex
CODEX_CLI_PATH=codex
CODEX_MODEL=gpt-6.1-sol
```

Use an absolute `CODEX_CLI_PATH`, such as `/opt/homebrew/bin/codex`, if the desktop app cannot find `codex` on its PATH. Point it at the standalone CLI, not at a copy of Codex bundled inside another app, which can be a prerelease build. The adapter uses the official CLI's saved authentication without reading or copying tokens. Each bounded translation runs in an isolated temporary directory with command/browser tools disabled, read-only sandboxing, no inherited user configuration, and a structured JSON output schema. A translation brief replaces Codex's built-in coding-agent instructions, and the request carries no tools, so a batch costs about half the input tokens of a default `codex exec` run. No separate API key or model download is needed. Account limits and model availability still apply; this is not unlimited free inference. [Official non-interactive Codex documentation](https://developers.openai.com/codex/noninteractive).

### Codex and Antigravity CLIs translate documents only

Each batch through a CLI is a separate agent run of several seconds. That suits a document, but not a website, which sends many small requests as you scroll. So the extension never lists the two CLIs, and the API refuses them for website translation. When documents use a CLI, websites keep the last other service chosen (Microsoft Translator if none). Choosing a service in the extension then changes websites only; choosing a service other than a CLI in the reader or menu bar changes both.

### Use your existing Antigravity sign-in

The Antigravity CLI (`agy`) can translate with the Gemini models of the account signed in to it. Install it with Google's installer, run `agy` once in a terminal to sign in, then choose **Antigravity CLI** in Translation settings, or set:

```dotenv
TRANSLATION_PROVIDER=antigravity
ANTIGRAVITY_MODEL=gemini-4-hydrogen-low
```

`agy` is found on PATH or in `~/.local/bin`, where the installer puts it; set `ANTIGRAVITY_CLI_PATH` otherwise. `agy models` lists the models and `agy usage` the remaining quota.

Each batch of up to 20 paragraphs is one `agy -p` call in a temporary workspace that holds only a tool-free translation agent (`tools: []`). That agent replaces the CLI's default agent instructions and tools (about 10k tokens per call) with a compact translation brief, so a call runs in one turn with minimal overhead and zero thinking tokens. Up to eight calls run at once (`TRANSLATION_CONCURRENCY` changes it). The conversation the CLI saves for each call is deleted afterwards asynchronously. API keys in the backend environment are not passed to it. Print mode takes its prompt only as a command-line argument, so the batch text is briefly visible to other processes of the same user.

### Use Google Translate without a local model

Use [Google Cloud Translation Basic](https://docs.cloud.google.com/translate/docs/setup): select a Cloud project, enable billing and the Cloud Translation API, then create an API key. Restrict the key to the Cloud Translation API. Set these values in your server's `.env` and restart the backend:

```dotenv
TRANSLATION_PROVIDER=google
GOOGLE_TRANSLATE_API_KEY=your-api-key
```

Google translates extracted website paragraphs and document blocks using its hosted NMT service. No Ollama installation or local model is needed. This uses the official Cloud API, which has its own [usage pricing](https://cloud.google.com/translate/pricing); a consumer Google Translate account is not an API credential. The key stays on the backend. Source text is sent to Google when you translate. PDF recognition and reflowed export still use this project's document pipeline.

### Use a compatible model API

Set these values in `.env`, then restart the backend:

```dotenv
TRANSLATION_PROVIDER=compatible
COMPATIBLE_BASE_URL=http://127.0.0.1:1234/v1
COMPATIBLE_MODEL=your-model
COMPATIBLE_API_KEY=
```

The compatible adapter sends chat-completion requests and expects JSON containing identified translations. Configure a model that can reliably follow structured instructions. The API key is optional for local servers and required when your chosen provider requires one. Only send documents/page text to a provider you intend to use.

### Install the Chrome extension

1. Run `npm run build` and keep the API running.
2. Open `chrome://extensions`, enable **Developer mode**, and select **Load unpacked**.
3. Choose this repository's **`apps/extension/dist`** folder.
4. Open or refresh a normal website and click the **A文** button on its right edge. Use the extension popup to choose a language.
5. Click the button again to remove the bilingual additions. Drag it to move it; use the **×** that appears on hover to hide it, and **Show page button** in the toolbar popup to bring it back. The extension's backend and Document app both default to `http://127.0.0.1:8787`. If you use the separate development reader, change Document app to `http://127.0.0.1:5173` in extension settings.

After rebuilding an installed unpacked extension, click **Reload** on its card in `chrome://extensions`, accept any new site-access prompt, then refresh the website.

The extension installs its control on HTTP/HTTPS pages and requests site access for that purpose. It scans and submits text only after you choose Translate. Browser-internal pages, inaccessible frames, shadow-root content and canvas/image-only text require further integrations. Website text is sent to your configured backend/provider when you translate.

### Use the desktop app (macOS)

`npm run desktop` opens the document reader as a Mac app with a menu-bar icon. Its panel takes documents dropped on it (or on the icon) or picked with **Choose Documents**, and switches the target language, service and model. It uses the running local service or starts it, and `npm run desktop:package` builds a `.app`. See [the desktop app](../apps/desktop/README.md).

### Optional MinerU and Docling parsers

For math-heavy PDFs, install the [MinerU parser](../workers/mineru/README.md) and set `PARSER=mineru`; the API starts and stops it for you.


The Python worker is optional and separate from the Node installation, but recommended for papers. Follow the [Docling worker setup](../workers/docling/README.md), set `PARSER=docling` and point `DOCLING_PYTHON` at that environment's Python (relative paths resolve from the repository root). See [document parsing](architecture.md#document-parsing). Model downloads may be needed on the first run. Code and model licenses are separate; select and pin the models for your deployment.

## Develop and verify

```sh
npm run verify                 # TypeScript, unit/integration tests, app/extension builds
npx playwright install chromium
npm run test:e2e               # browser workflow with an explicit test provider
```

Tests use an explicitly selected deterministic demo/fake provider. Demo output is labeled and is not evidence of machine-translation quality. The example configuration selects `microsoft-free`; with no provider setting, the code falls back to Ollama. Review real translations with your selected provider before relying on them.

```text
apps/reader       React document workspace
apps/extension    Manifest V3 Chrome extension
services/api      Local upload, parse, job, edit and export API
services/agent    Local MCP document tools for coding agents
packages/core     Shared broker, provider adapters and cache
workers           Optional document recognition adapter
skills            Agent skills, installed with npm run install-skills
tests             Browser integration tests
```

Runtime documents, translation caches and credentials are ignored by Git. Do not commit `.env`, `.data`, personal documents or provider keys. The local API is designed for a single-user loopback deployment; adding remote hosting needs authentication and per-user isolation.

## Design background

The important discovery was the separation between recognition, translation and rendering:

```text
Website DOM ────────────────┐
                           ├─ protected segments → shared broker → provider
Document → parser → blocks ┘                           ↓
                                 bilingual DOM / document → export
```

The source product's PDF Pro client consumes Mathpix Markdown and prints a reflowed HTML view. This project uses replaceable parsing and independent interfaces rather than calling its private endpoints. Coordinate-preserving PDF output, sophisticated table/figure recovery and broad per-site rules remain future work.

See [architecture](architecture.md), [contributing](../CONTRIBUTING.md), and [license](../LICENSE). This project is not affiliated with Immersive Translate or Mathpix.
