import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export type InterfaceLanguage = 'en' | 'zh';
type Parameters = Record<string, string | number>;
type Phrase = string | { one: string; other: string };

const en = {
  appName: 'Open Immersive Translator',
  home: 'Open Immersive Translator home',
  interfaceLanguage: 'Interface language',
  chineseInterface: 'Chinese interface (中文)',
  switchLanguage: 'Switch to 中文',
  darkMode: 'Dark mode',
  toLightMode: 'Switch to light mode',
  toDarkMode: 'Switch to dark mode',
  importDocument: 'Import document',
  closeLibrary: 'Close library',
  openLibrary: 'Open library',
  collapseSidebar: 'Collapse sidebar',
  expandSidebar: 'Expand sidebar',
  library: 'Library',
  connecting: 'Connecting…',
  serverOffline: 'Server offline',
  demoProvider: 'Demo provider',
  localTranslation: 'Ollama (local model)',
  googleTranslation: 'Google Cloud Translation',
  microsoftFreeTranslation: 'Microsoft Translator (free)',
  codexCli: 'Codex CLI',
  antigravityCli: 'Antigravity CLI',
  documents: 'Documents',
  books: 'Books',
  booksLibrary: 'Shelf',
  importBook: 'Import book',
  newBook: 'New book',
  dropBook: 'Drop a book or textbook here',
  dropBookHint: 'EPUB, PDF textbooks with formulas and figures, Markdown, DOCX or TXT (up to 150 MB)',
  chooseBook: 'Choose a book',
  preparingBook: 'Preparing your book',
  openingBook: 'Opening your book',
  parsingChapter: 'Reading chapter pages…',
  contents: 'Contents',
  closeContents: 'Close contents',
  chaptersCount: { one: '{count} chapter', other: '{count} chapters' },
  pageShort: 'p. {page}',
  translateChapter: 'Translate chapter',
  continueChapter: 'Continue chapter',
  translateBook: 'Translate book',
  continueBook: 'Continue book',
  previousChapter: 'Previous',
  nextChapter: 'Next',
  bookProgress: '{done} / {total} translated',
  readingPages: 'Reading pages {pages} / {total}…',
  translationSettings: 'Translation settings',
  switchService: 'Switch translation service',
  serviceHeading: 'Service',
  modelHeading: 'Model',
  download: 'Download',
  newDocument: 'New document',
  serverOfflineTitle: 'The translation server is offline.',
  reconnect: 'Reconnect',
  demoTitle: 'Demo mode is active. Output is not a real translation.',
  setupProvider: 'Set up provider',
  dismissError: 'Dismiss error',
  dropHere: 'Release to import',
  chooseDocument: 'Choose a document',
  preparingDocument: 'Preparing your document',
  openingDocument: 'Opening your document',
  targetLanguage: 'Target language',
  originalPdf: 'Original PDF',
  stop: 'Stop',
  translateAgain: 'Translate again',
  translateDocument: 'Translate document',
  translatingTo: 'Translating to {language}',
  readingMode: 'Reading mode',
  bilingual: 'Bilingual',
  translation: 'Translation',
  source: 'Source',
  pdfPrint: 'PDF / Print',
  fullScreen: 'Full screen',
  exitFullScreen: 'Exit full screen',
  originalTitle: 'Original: {name}',
  noReadableText: 'No readable text was found.',
  needsOcr: 'This document may need OCR. Enable the optional Docling parser on your server, then import it again.',
  closeDialog: 'Close dialog',
  ownProvider: 'Translation service',
  apiNotConnected: 'API not connected',
  providerIncomplete: 'This service is not fully set up yet.',
  googleSetupDocs: 'Google Cloud setup guide',
  sourceUntranslated: 'Source, not yet translated',
  editBlock: 'Edit translation for block {number}',
  cancel: 'Cancel',
  saveEdit: 'Save edit',
  invalidDocument: 'Choose a PDF, EPUB, TXT, Markdown, HTML or DOCX file.',
  partialTranslationError: 'Some paragraphs could not be translated. Successful results are kept; retry to continue.',
  exportError: 'Could not export this document.',
  unexpectedError: 'Something went wrong. Please try again.',
  invalidDocumentLink: 'This document link contains an invalid document ID or target language. Check the link, or choose a document from your library.',
  documentLinkUnavailable: 'The document from this link could not be opened. Check that the agent and this reader use the same local service, or choose a document from your library.',
  deleteDocument: 'Delete {name}',
  confirmDelete: 'Delete “{name}” and all of its translations?',
  fileTooLarge: 'Choose a file of 150 MB or less.',
  dropDocument: 'Drop a document here',
  compatibleTranslation: 'OpenAI-compatible API',
  hintMicrosoftFree: 'No key needed. Fast, and works everywhere. Text goes to the free Microsoft Translator service that Microsoft Edge uses.',
  hintGoogle: 'Needs a Google Cloud API key with Cloud Translation and billing enabled.',
  hintOllama: 'Runs on this computer. Install Ollama and pull a model first.',
  hintCompatible: 'Any OpenAI-compatible chat API, local or hosted.',
  hintCodex: 'Uses the Codex CLI already signed in on this computer. Documents only: websites keep the last other service you chose.',
  hintAntigravity: 'Uses the Antigravity CLI (agy) already signed in on this computer; agy models lists the models. Documents only: websites keep the last other service you chose.',
  fieldServer: 'Server URL',
  fieldModel: 'Model',
  fieldApiKey: 'API key',
  keySaved: 'Saved. Leave blank to keep it.',
  removeKey: 'Remove key',
  testService: 'Test',
  saveService: 'Save',
  serviceInUse: 'In use',
  testPassed: 'Works: {text}',
  serviceSaved: 'Saved. New translations use this service.',
} satisfies Record<string, Phrase>;

export type TranslationKey = keyof typeof en;
const zh: Record<TranslationKey, Phrase> = {
  appName: '沉浸式翻译',
  home: '沉浸式翻译首页',
  interfaceLanguage: '界面语言',
  chineseInterface: '中文界面',
  switchLanguage: '切换到 English',
  darkMode: '深色模式',
  toLightMode: '切换到浅色模式',
  toDarkMode: '切换到深色模式',
  importDocument: '导入文档',
  closeLibrary: '关闭文档库',
  openLibrary: '打开文档库',
  collapseSidebar: '收起侧边栏',
  expandSidebar: '展开侧边栏',
  library: '文档库',
  connecting: '正在连接…',
  serverOffline: '服务未连接',
  demoProvider: '演示翻译服务',
  localTranslation: 'Ollama（本地模型）',
  googleTranslation: 'Google 云翻译',
  microsoftFreeTranslation: '微软翻译（免费）',
  codexCli: 'Codex CLI',
  antigravityCli: 'Antigravity CLI',
  documents: '文档',
  books: '书籍',
  booksLibrary: '书架',
  importBook: '导入书籍',
  newBook: '导入书籍',
  dropBook: '将书籍或教科书拖放到这里',
  dropBookHint: '支持 EPUB、含公式图表的 PDF 教科书、Markdown、DOCX 或 TXT（最大 150 MB）',
  chooseBook: '选择书籍',
  preparingBook: '正在解析书籍',
  openingBook: '正在打开书籍',
  parsingChapter: '正在解析本章页面…',
  contents: '目录',
  closeContents: '关闭目录',
  chaptersCount: '{count} 章',
  pageShort: '第 {page} 页',
  translateChapter: '翻译本章',
  continueChapter: '继续翻译本章',
  translateBook: '翻译全书',
  continueBook: '继续翻译全书',
  previousChapter: '上一章',
  nextChapter: '下一章',
  bookProgress: '已译 {done} / {total}',
  readingPages: '正在解析第 {pages} / {total} 页…',
  translationSettings: '翻译设置',
  switchService: '切换翻译服务',
  serviceHeading: '翻译服务',
  modelHeading: '模型',
  download: '下载',
  newDocument: '新建文档',
  serverOfflineTitle: '翻译服务尚未连接。',
  reconnect: '重新连接',
  demoTitle: '当前为演示模式，输出并非真实译文。',
  setupProvider: '配置翻译服务',
  dismissError: '关闭错误提示',
  dropHere: '松开即可导入',
  chooseDocument: '选择文档',
  preparingDocument: '正在准备文档',
  openingDocument: '正在打开文档',
  targetLanguage: '目标语言',
  originalPdf: '原始 PDF',
  stop: '停止',
  translateAgain: '重新翻译',
  translateDocument: '翻译文档',
  translatingTo: '正在翻译为{language}',
  readingMode: '阅读模式',
  bilingual: '双语对照',
  translation: '译文',
  source: '原文',
  pdfPrint: 'PDF / 打印',
  fullScreen: '全屏',
  exitFullScreen: '退出全屏',
  originalTitle: '原文：{name}',
  noReadableText: '未找到可读取的文本。',
  needsOcr: '此文档可能需要文字识别。请在服务端启用可选的 Docling 解析器，然后重新导入。',
  closeDialog: '关闭对话框',
  ownProvider: '翻译服务',
  apiNotConnected: '接口未连接',
  providerIncomplete: '该服务尚未完成设置。',
  googleSetupDocs: 'Google Cloud 配置指南',
  sourceUntranslated: '原文（尚未翻译）',
  editBlock: '编辑第 {number} 段译文',
  cancel: '取消',
  saveEdit: '保存修改',
  invalidDocument: '请选择 PDF、EPUB、TXT、Markdown、HTML 或 DOCX 文件。',
  partialTranslationError: '部分段落未能完成翻译。成功的结果已保留，可重试以继续。',
  exportError: '无法导出此文档。',
  unexpectedError: '发生错误，请重试。',
  invalidDocumentLink: '此文档链接中的文档标识或目标语言无效。请检查链接，或从文档库选择文档。',
  documentLinkUnavailable: '无法打开链接中的文档。请确认代理和阅读器使用同一个本地服务，或从文档库选择文档。',
  deleteDocument: '删除 {name}',
  confirmDelete: '删除“{name}”及其全部译文？',
  fileTooLarge: '请选择不超过 150 MB 的文件。',
  dropDocument: '将文档拖放到这里',
  compatibleTranslation: 'OpenAI 兼容接口',
  hintMicrosoftFree: '无需密钥。速度快，各地都能使用。文本会发送到 Microsoft Edge 使用的免费微软翻译服务。',
  hintGoogle: '需要已启用 Cloud Translation 和结算的 Google Cloud API 密钥。',
  hintOllama: '在本机运行。请先安装 Ollama 并拉取模型。',
  hintCompatible: '任何兼容 OpenAI 的对话接口，本地或云端均可。',
  hintCodex: '使用本机已登录的 Codex CLI。仅用于文档：网页继续使用你上次选择的其他服务。',
  hintAntigravity: '使用本机已登录的 Antigravity CLI（agy），可用 agy models 查看模型。仅用于文档：网页继续使用你上次选择的其他服务。',
  fieldServer: '服务地址',
  fieldModel: '模型',
  fieldApiKey: 'API 密钥',
  keySaved: '已保存，留空则保持不变。',
  removeKey: '移除密钥',
  testService: '测试',
  saveService: '保存',
  serviceInUse: '使用中',
  testPassed: '可用：{text}',
  serviceSaved: '已保存，新的翻译将使用此服务。',
};

export type Translate = (key: TranslationKey, parameters?: Parameters) => string;
export type UiMessage = '' | { key: TranslationKey; parameters?: Parameters } | { raw: string };
const dictionaries: Record<InterfaceLanguage, Record<TranslationKey, Phrase>> = { en, zh };
const STORAGE_KEY = 'oit.interface-language.v1';

function readLanguage(): InterfaceLanguage {
  try { return localStorage.getItem(STORAGE_KEY) === 'zh' ? 'zh' : 'en'; }
  catch { return 'en'; }
}

/** Source text and translation language are independent of this UI preference. */
export function translatePhrase(locale: InterfaceLanguage, key: TranslationKey, parameters: Parameters = {}): string {
  const entry = dictionaries[locale][key];
  const phrase = typeof entry === 'string' ? entry : entry[new Intl.PluralRules(locale).select(Number(parameters.count ?? 0)) === 'one' ? 'one' : 'other'];
  return phrase.replace(/\{(\w+)\}/g, (token, name: string) => String(parameters[name] ?? token));
}

const I18nContext = createContext<{ locale: InterfaceLanguage; setLocale: (locale: InterfaceLanguage) => void; t: Translate } | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, updateLocale] = useState<InterfaceLanguage>(readLanguage);
  const setLocale = useCallback((next: InterfaceLanguage) => {
    updateLocale(next);
    try { localStorage.setItem(STORAGE_KEY, next); } catch { /* Switching still works if storage is blocked. */ }
  }, []);
  const t = useCallback<Translate>((key, parameters) => translatePhrase(locale, key, parameters), [locale]);
  useEffect(() => { document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en'; }, [locale]);
  const value = useMemo(() => ({ locale, setLocale, t }), [locale, setLocale, t]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n requires I18nProvider');
  return value;
}

export function showMessage(message: UiMessage, t: Translate): string {
  return !message ? '' : 'key' in message ? t(message.key, message.parameters) : message.raw;
}

/** Technical server errors stay intact; application fallbacks remain localizable. */
export function uiError(error: unknown): UiMessage {
  if (error instanceof LocalizedError) return { key: error.translationKey };
  if (!(error instanceof Error) || error.message === en.unexpectedError) return { key: 'unexpectedError' };
  return { raw: error.message };
}

export class LocalizedError extends Error {
  constructor(public readonly translationKey: TranslationKey) { super(translationKey); }
}
