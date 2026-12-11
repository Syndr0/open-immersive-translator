<p align="center">
  <img src="apps/desktop/assets/icon.png" width="112" alt="Open Immersive Translator">
</p>

<h1 align="center">Open Immersive Translator</h1>

<p align="center">
  Read websites and documents in two languages, with every translation right below the original.
</p>

<p align="center">
  <a href="README.md"><kbd><b>English</b></kbd></a>
  <a href="README.zh-CN.md"><kbd>简体中文</kbd></a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-2ea44f"></a>
  <img alt="Chrome extension" src="https://img.shields.io/badge/Chrome-extension-4285F4?logo=googlechrome&logoColor=white">
  <img alt="Mac app" src="https://img.shields.io/badge/macOS-menu%20bar%20app-111111?logo=apple&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white">
</p>

<p align="center">
  <img src="docs/images/reader.png" alt="Attention Is All You Need open beside its bilingual translation, with the same figure on both sides, translated with Antigravity CLI">
</p>

## Features

### Translate any website

Click the button at the edge of the page and every paragraph gets its translation right underneath, in the site's own fonts. Links and formatting carry over into the translation, new content is translated as it appears, and one click brings back the original page. Choose the target language and the translation service from the toolbar popup.

<p align="center">
  <img src="docs/images/website.png" alt="How I Randomly Started Caring About Coconut Water, with its title and first paragraph translated into Chinese below the English">
</p>

### Read documents side by side

Open a PDF, Word document, Markdown, HTML or text file and read it as a clean bilingual page. Keep the original PDF next to the translation, switch between bilingual, translation-only and original views, click figures or tables to zoom, edit any translation, and export as PDF, Markdown or HTML.

With paper layout set up, papers keep their figures, tables, formulas, footnotes and references.

<p align="center">
  <img src="docs/images/reader-dark.png" alt="Section 3.2.1 of Attention Is All You Need in dark mode, with inline and display formulas rendered in both the English and the Chinese text">
</p>

### Export clean bilingual PDFs

Export your finished translation as a crisp A4 bilingual or translation-only PDF with selectable text, embedded fonts, centered paper front matter, figures, tables, and formulas ready to read or archive on any device.

<p align="center">
  <img src="docs/images/pdf-export.png" width="560" alt="Page 1 of the exported bilingual PDF for Learning Transferable Visual Models From Natural Language Supervision (CLIP), with centered title, authors, abstract, and section headings in English and Chinese">
</p>

### Drop files on the menu bar

On a Mac, the menu-bar panel takes documents dropped on it or on its icon, shows how far along each one is, and notifies you when its translation is ready. The target language and the translation service are right there in the panel.

<p align="center">
  <img src="docs/images/menu-bar.png" width="600" alt="The menu-bar panel with the target language, a drop area, CLIP.pdf ready to open, Attention Is All You Need.pdf translating, and Antigravity CLI selected">
</p>

### Your choice of translation service

- **Microsoft Translator**, free and ready to use
- **DeepSeek and multiple OpenAI-compatible APIs**, with a one-click DeepSeek preset and support for saving multiple named APIs in settings
- **Codex CLI**, with the sign-in you already have (documents only)
- **Antigravity CLI**, with your Antigravity account's Gemini models (documents only)

Switch services and models right from the reader, the extension or the menu bar, and the choice applies everywhere.

### Works with your AI agent

Ask Claude Code, Codex, Antigravity, WorkBuddy, DeepSeek Harness or another MCP-capable agent to translate a document or a whole folder, and get bilingual files back.

### Comfortable to read

Light and dark themes, a Chinese or English interface, full-screen reading and a library that keeps every document you have translated.

## Tech stack

| Part | Built with |
| --- | --- |
| Reader | React, Vite, KaTeX |
| Browser extension | Chrome extension APIs |
| Mac app | Electron |
| Local service | Node.js, Express, PDF.js, Mammoth |
| Paper layout | MinerU, Docling |
| Agent integration | Model Context Protocol |
| Language and tests | TypeScript, Playwright |

## Get started

### One-click setup with your AI agent

Paste this into Claude Code, Codex, Antigravity, WorkBuddy, DeepSeek Harness, Cursor or another coding agent:

```text
Clone and set up https://github.com/Syndr0/open-immersive-translator by following its docs/agent-setup.md.
```

Your agent will install the local reader with free Microsoft Translator, build the Chrome extension, set up MinerU (`basic` tier) for paper formulas and figures, package the Mac menu-bar app into `/Applications` (on macOS), install the MCP server and `immersive-translate` skill, and verify the installation with `npm run doctor`. Every step is auditable in [docs/agent-setup.md](docs/agent-setup.md).

**Use DeepSeek or multiple custom APIs:** open **http://127.0.0.1:8787** → click the service name at the bottom-left → **Translation settings** → select **OpenAI-compatible API** (or **Add API** to save more) → click **DeepSeek** or enter your server URL → paste your API key → click **Test** and **Save**. Keys stay on your local server only—no need to edit `.env` or paste keys into agent chats.

<details>
<summary>Manual setup (Node.js 22.13+)</summary>

```sh
git clone https://github.com/Syndr0/open-immersive-translator.git
cd open-immersive-translator
npm ci
cp -n .env.example .env
npm run build
npm start
```

Open **http://127.0.0.1:8787** to translate documents. For websites, open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select `apps/extension/dist`. On a Mac, `npm run desktop` opens the menu-bar app and `npm run desktop:package` builds `.app`.

</details>

## Learn more

- [Agent one-click setup](docs/agent-setup.md): full automated setup runbook for coding agents
- [Setup](docs/setup.md): translation services, the Chrome extension and paper layout
- [Agent service](docs/agent-service.md): translating with Claude Code, Codex, Antigravity, WorkBuddy, DeepSeek Harness and other agents
- [Mac app](apps/desktop/README.md): the menu-bar app and how to build it
- [Contributing](CONTRIBUTING.md)

## License

[MIT](LICENSE)

<sub>Screenshots feature <i>Attention Is All You Need</i> by Vaswani et al. (translated with Antigravity CLI), <i>Learning Transferable Visual Models From Natural Language Supervision</i> (CLIP) by Radford et al., and <i>How I Randomly Started Caring About Coconut Water</i> by Nate Wooding.</sub>
