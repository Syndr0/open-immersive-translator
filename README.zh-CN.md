<p align="center">
  <img src="apps/desktop/assets/icon.png" width="112" alt="Open Immersive Translator">
</p>

<h1 align="center">Open Immersive Translator</h1>

<p align="center">
  双语对照阅读网页和文档，每段译文都紧跟在原文下方。
</p>

<p align="center">
  <a href="README.md"><kbd>English</kbd></a>
  <a href="README.zh-CN.md"><kbd><b>简体中文</b></kbd></a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-2ea44f"></a>
  <img alt="Chrome extension" src="https://img.shields.io/badge/Chrome-extension-4285F4?logo=googlechrome&logoColor=white">
  <img alt="Mac app" src="https://img.shields.io/badge/macOS-menu%20bar%20app-111111?logo=apple&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white">
</p>

<p align="center">
  <img src="docs/images/reader.png" alt="论文《Attention Is All You Need》的原文与双语译文并排显示，两侧是同一张插图，使用 Antigravity CLI 翻译">
</p>

## 功能

### 翻译任意网页

点击页面边缘的按钮，每个段落正下方都会出现译文，并沿用网站原有的字体。译文会保留原文的链接和格式，页面上新出现的内容也会随之翻译，再点一下即可恢复原网页。目标语言和翻译服务可以在浏览器工具栏的弹窗里选择。

<p align="center">
  <img src="docs/images/website.png" alt="文章《How I Randomly Started Caring About Coconut Water》，标题和第一段的中文译文显示在英文下方">
</p>

### 双语对照阅读文档

打开 PDF、Word、Markdown、HTML 或纯文本文件，即可在整洁的双语页面中阅读。可以把原始 PDF 放在译文旁边对照，在双语对照、译文、原文三种阅读模式之间切换，点击图表放大查看，编辑任意一段译文，还能导出为 PDF、Markdown 或 HTML，或直接打印。

配置好论文版面解析后，图、表、公式、脚注和参考文献都会保留下来。

<p align="center">
  <img src="docs/images/reader-dark.png" alt="深色模式下论文《Attention Is All You Need》第 3.2.1 节，英文原文和中文译文中的行内与独立公式均已渲染">
</p>

### 导出排版整洁的双语 PDF

将翻译结果一键导出为清晰可复制的 A4 双语对照或纯译文 PDF，自动保留论文居中标题与作者区、图表、公式和章节层级，方便在任意设备阅读或归档。

<p align="center">
  <img src="docs/images/pdf-export.png" width="560" alt="论文《Learning Transferable Visual Models From Natural Language Supervision》（CLIP）导出的双语 PDF 第 1 页，包含居中标题、作者、摘要与正文的双语排版">
</p>

### 拖到菜单栏即可翻译

在 Mac 上，把文档拖到菜单栏的图标或面板上就能翻译。面板会显示每份文档的翻译进度，完成后弹出通知，点通知即可打开译文；目标语言和翻译服务也可以直接在面板里切换。

<p align="center">
  <img src="docs/images/menu-bar.png" width="600" alt="菜单栏面板：目标语言、拖放区、已译好的 CLIP.pdf、正在翻译的 Attention Is All You Need.pdf，以及已选中的 Antigravity CLI 服务">
</p>

### 自由选择翻译服务

- **微软翻译**，免费，开箱即用
- **DeepSeek 及多个 OpenAI 兼容接口**，内置 DeepSeek 一键预设，支持添加多条自定义 API 随时切换
- **Codex CLI**，沿用你已有的登录状态（仅文档）
- **Antigravity CLI**，使用你 Antigravity 账号的 Gemini 模型（仅文档）

在阅读器、浏览器扩展和菜单栏里都能直接切换服务和模型，切换后全局生效。

### 与 AI 智能体协作

让 Claude Code、Codex、Antigravity、WorkBuddy、DeepSeek Harness 或其他支持 MCP 的智能体翻译一份文档或整个文件夹，即可拿到双语文件。

### 舒适阅读

支持浅色和深色模式、中英文界面和全屏阅读，文档库会保存你翻译过的每一份文档。

## 技术栈

| 模块 | 技术 |
| --- | --- |
| 阅读器 | React、Vite、KaTeX |
| 浏览器扩展 | Chrome 扩展 API |
| Mac 应用 | Electron |
| 本地服务 | Node.js、Express、PDF.js、Mammoth |
| 论文版面解析 | MinerU、Docling |
| AI 智能体集成 | Model Context Protocol |
| 语言与测试 | TypeScript、Playwright |

## 快速开始

### 复制给 AI 助手一键安装

把下面这句话直接发给 Claude Code、Codex、Antigravity、WorkBuddy、DeepSeek Harness、Cursor 等任意 AI 助手：

```text
请按照 https://github.com/Syndr0/open-immersive-translator 中的 docs/agent-setup.md，帮我在这台电脑上完整安装并配置好 Open Immersive Translator。
```

AI 助手会自动完成全套配置：本地阅读器与免 Key 微软翻译、Chrome 扩展构建、MinerU 论文公式与图表解析（`basic` 档位）、Mac 菜单栏应用打包并安装到 `/Applications`（macOS）、当前 AI 助手的 MCP 与 `immersive-translate` 技能，最后运行 `npm run doctor` 自检。所有步骤透明可查：[docs/agent-setup.md](docs/agent-setup.md)。

**使用 DeepSeek 或添加多个自己的 API**：打开 **http://127.0.0.1:8787** → 点击左下角服务名 → **翻译设置** → 选 **OpenAI 兼容接口**（可点 **添加 API** 保存多条）→ 点 **DeepSeek** 预设或填写名称与服务地址 → 粘贴 API 密钥 → 点 **测试** 并 **保存**。每条已保存的 API 都会按名称出现在阅读器、扩展和菜单栏里，密钥只保存在本机服务端，无需改 `.env` 或把密钥发给 AI 助手。

<details>
<summary>手动安装（需要 Node.js 22.13+）</summary>

```sh
git clone https://github.com/Syndr0/open-immersive-translator.git
cd open-immersive-translator
npm ci
cp -n .env.example .env
npm run build
npm start
```

打开 **http://127.0.0.1:8787** 即可翻译文档。如需翻译网页，请打开 `chrome://extensions`，开启**开发者模式**，点击**加载未打包的扩展程序**，然后选择 `apps/extension/dist` 文件夹。在 Mac 上运行 `npm run desktop` 可打开菜单栏应用，`npm run desktop:package` 可构建 `.app`。

</details>

## 了解更多

- [AI 助手一键安装手册](docs/agent-setup.md)（英文）：全量自动化安装与校验流程
- [安装与设置](docs/setup.md)（英文）：翻译服务、Chrome 扩展和论文版面解析
- [AI 智能体服务](docs/agent-service.md)（英文）：用 Claude Code、Codex、Antigravity、WorkBuddy、DeepSeek Harness 等智能体翻译
- [Mac 应用](apps/desktop/README.md)（英文）：菜单栏应用及其构建方法
- [参与贡献](CONTRIBUTING.md)（英文）

## 许可证

[MIT](LICENSE)

<sub>截图中展示的是 Vaswani 等人的论文《Attention Is All You Need》（使用 Antigravity CLI 翻译）、Radford 等人的论文《Learning Transferable Visual Models From Natural Language Supervision》（CLIP），以及 Nate Wooding 的文章《How I Randomly Started Caring About Coconut Water》。</sub>
