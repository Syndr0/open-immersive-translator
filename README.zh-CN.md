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
  <img src="docs/images/reader.png" alt="论文《Attention Is All You Need》的原文与双语译文并排显示，两侧是同一张插图">
</p>

## 功能

### 翻译任意网页

点击页面边缘的按钮，每个段落正下方都会出现译文，并沿用网站原有的字体。译文会保留原文的链接和格式，页面上新出现的内容也会随之翻译，再点一下即可恢复原网页。目标语言和翻译服务可以在浏览器工具栏的弹窗里选择。

<p align="center">
  <img src="docs/images/website.png" alt="文章《How I Randomly Started Caring About Coconut Water》，标题和第一段的中文译文显示在英文下方">
</p>

### 双语对照阅读文档

打开 PDF、Word、Markdown、HTML 或纯文本文件，即可在整洁的双语页面中阅读。可以把原始 PDF 放在译文旁边对照，在双语对照、译文、原文三种阅读模式之间切换，编辑任意一段译文，还能下载或打印翻译结果。

配置好论文版面解析后，图、表、公式、脚注和参考文献都会保留下来。

<p align="center">
  <img src="docs/images/reader-dark.png" alt="深色模式下论文的一个小节，英文原文和中文译文中的公式都已渲染">
</p>

### 拖到菜单栏即可翻译

在 Mac 上，把文档拖到菜单栏的图标或面板上就能翻译。面板会显示每份文档的翻译进度，完成后弹出通知，点通知即可打开译文；目标语言和翻译服务也可以直接在面板里切换。

<p align="center">
  <img src="docs/images/menu-bar.png" width="600" alt="菜单栏面板：目标语言、拖放区、一份已译好的文档、一份正在翻译的文档，以及翻译服务">
</p>

### 自由选择翻译服务

- **微软翻译**，免费，开箱即用
- **Google 云翻译**（Google Cloud Translation）
- **任意 OpenAI 兼容接口**，例如 DeepSeek 或 OpenAI
- **本地模型**，通过 Ollama 运行
- **Codex CLI**，沿用你已有的登录状态（仅文档）
- **Antigravity CLI**，使用你 Antigravity 账号的 Gemini 模型（仅文档）

在阅读器、浏览器扩展和菜单栏里都能直接切换服务和模型，切换后全局生效。

### 与 AI 智能体协作

让 Claude Code、Codex 或其他 AI 智能体翻译一份文档或整个文件夹，即可拿到双语文件。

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

需要安装 [Node.js](https://nodejs.org/zh-cn) 和 npm。

```sh
git clone https://github.com/Syndr0/open-immersive-translator.git
cd open-immersive-translator
npm ci
cp -n .env.example .env
npm run build
npm start
```

打开 **http://127.0.0.1:8787** 即可翻译文档。如需翻译网页，请打开 `chrome://extensions`，开启**开发者模式**，点击**加载未打包的扩展程序**，然后选择 `apps/extension/dist` 文件夹。在 Mac 上运行 `npm run desktop`，即可打开菜单栏应用。

## 了解更多

- [安装与设置](docs/setup.md)（英文）：翻译服务、Chrome 扩展和论文版面解析
- [AI 智能体服务](docs/agent-service.md)（英文）：用 Claude Code、Codex 等智能体翻译
- [Mac 应用](apps/desktop/README.md)（英文）：菜单栏应用及其构建方法
- [参与贡献](CONTRIBUTING.md)（英文）

## 许可证

[MIT](LICENSE)

<sub>截图中展示的是 Vaswani 等人的论文《Attention Is All You Need》，以及 Nate Wooding 的文章《How I Randomly Started Caring About Coconut Water》。</sub>
