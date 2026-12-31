import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export type InterfaceLanguage = 'en' | 'zh';
type Parameters = Record<string, string | number>;
type Phrase = string | { one: string; other: string };

const en = {
  appName: 'Open Immersive Translator',
  home: 'Open Immersive Translator home',
  interfaceLanguage: 'Interface language',
  settings: 'Settings',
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
  resizeSidebar: 'Resize sidebar',
  library: 'Library',
  outline: 'Contents',
  sidebarView: 'Sidebar view',
  searchDocuments: 'Search documents',
  clearSearch: 'Clear search',
  noMatchingDocuments: 'No matching documents',
  noHeadings: 'No headings in this document',
  collapseSection: 'Collapse {name}',
  expandSection: 'Expand {name}',
  collapseAllSections: 'Collapse all sections',
  expandAllSections: 'Expand all sections',
  connecting: 'Connecting…',
  serverOffline: 'Server offline',
  demoProvider: 'Demo provider',
  microsoftFreeTranslation: 'Microsoft Translator (free)',
  codexCli: 'Codex CLI',
  antigravityCli: 'Antigravity CLI',
  documents: 'Documents',
  parsingChapter: 'Reading chapter pages…',
  chapters: 'Chapters',
  translateChapter: 'Translate chapter',
  continueChapter: 'Continue chapter',
  translateBook: 'Translate book',
  continueBook: 'Continue book',
  previousChapter: 'Previous',
  nextChapter: 'Next',
  translationSettings: 'Translation settings',
  switchService: 'Switch translation service',
  serviceHeading: 'Service',
  notConfigured: 'Not configured',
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
  translateTo: 'Translate to',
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
  sourceUntranslated: 'Source, not yet translated',
  cancel: 'Cancel',
  invalidDocument: 'Choose a PDF, EPUB, TXT, Markdown, HTML or DOCX file.',
  partialTranslationError: 'Some paragraphs could not be translated. Successful results are kept; retry to continue.',
  exportError: 'Could not export this document.',
  exportParsingIncomplete: 'This document is still being read. Wait for all pages to finish before exporting.',
  exportTranslationIncomplete: { one: '{count} block is still untranslated. Complete translation before exporting.', other: '{count} blocks are still untranslated. Complete translation before exporting.' },
  settingsCorrupted: 'Settings error',
  unexpectedError: 'Something went wrong. Please try again.',
  invalidDocumentLink: 'This document link contains an invalid document ID or target language. Check the link, or choose a document from your library.',
  documentLinkUnavailable: 'The document from this link could not be opened. Check that it is still in your library, or choose another document.',
  deleteDocument: 'Delete {name}',
  confirmDelete: 'Delete “{name}” and all of its translations?',
  fileTooLarge: 'Choose a file of 150 MB or less.',
  dropDocument: 'Drop a document here',
  compatibleTranslation: 'OpenAI API',
  hintMicrosoftFree: 'No key needed. Fast, and works everywhere. Text goes to the free Microsoft Translator service that Microsoft Edge uses.',
  hintCompatible: 'Any OpenAI-compatible chat API. Use the DeepSeek preset or enter your own server URL.',
  quickPreset: 'Quick preset',
  deepseekApiKeys: 'DeepSeek API keys',
  fetchModels: 'Fetch models',
  fieldApiName: 'Name (optional)',
  addApi: 'Add API',
  newApi: 'New API',
  deleteApi: 'Delete',
  apiDeleted: 'API removed.',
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
  zoomImage: 'Enlarge image',
  imagePreview: 'Image preview',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  resetZoom: 'Fit to screen',
  closePreview: 'Close preview',
} satisfies Record<string, Phrase>;

export type TranslationKey = keyof typeof en;
const zh: Record<TranslationKey, Phrase> = {
  appName: '沉浸式翻译',
  home: '沉浸式翻译首页',
  interfaceLanguage: '界面语言',
  settings: '设置',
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
  resizeSidebar: '调整侧边栏宽度',
  library: '文档库',
  outline: '目录',
  sidebarView: '侧边栏视图',
  searchDocuments: '搜索文档',
  clearSearch: '清除搜索',
  noMatchingDocuments: '没有匹配的文档',
  noHeadings: '本文档暂无目录',
  collapseSection: '折叠 {name}',
  expandSection: '展开 {name}',
  collapseAllSections: '全部折叠',
  expandAllSections: '全部展开',
  connecting: '正在连接…',
  serverOffline: '服务未连接',
  demoProvider: '演示翻译服务',
  microsoftFreeTranslation: '微软翻译（免费）',
  codexCli: 'Codex CLI',
  antigravityCli: 'Antigravity CLI',
  documents: '文档',
  parsingChapter: '正在解析本章页面…',
  chapters: '章节',
  translateChapter: '翻译本章',
  continueChapter: '继续翻译本章',
  translateBook: '翻译全书',
  continueBook: '继续翻译全书',
  previousChapter: '上一章',
  nextChapter: '下一章',
  translationSettings: '翻译设置',
  switchService: '切换翻译服务',
  serviceHeading: '翻译服务',
  notConfigured: '未配置',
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
  translateTo: '翻译至',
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
  sourceUntranslated: '原文（尚未翻译）',
  cancel: '取消',
  invalidDocument: '请选择 PDF、EPUB、TXT、Markdown、HTML 或 DOCX 文件。',
  partialTranslationError: '部分段落未能完成翻译。成功的结果已保留，可重试以继续。',
  exportError: '无法导出此文档。',
  exportParsingIncomplete: '文档仍在解析中，请等待所有页面读取完成后再导出。',
  exportTranslationIncomplete: '还有 {count} 个段落尚未翻译，请完成翻译后再导出。',
  settingsCorrupted: '配置异常',
  unexpectedError: '发生错误，请重试。',
  invalidDocumentLink: '此文档链接中的文档标识或目标语言无效。请检查链接，或从文档库选择文档。',
  documentLinkUnavailable: '无法打开链接中的文档。请确认该文档仍在本地文档库中，或从文档库选择其他文档。',
  deleteDocument: '删除 {name}',
  confirmDelete: '删除“{name}”及其全部译文？',
  fileTooLarge: '请选择不超过 150 MB 的文件。',
  dropDocument: '将文档拖放到这里',
  compatibleTranslation: 'OpenAI 接口',
  hintMicrosoftFree: '无需密钥。速度快，各地都能使用。文本会发送到 Microsoft Edge 使用的免费微软翻译服务。',
  hintCompatible: '支持任意 OpenAI 兼容对话接口。可直接点 DeepSeek 预设，或填写自定义服务地址。',
  quickPreset: '快捷预设',
  deepseekApiKeys: '获取 DeepSeek API 密钥',
  fetchModels: '获取模型',
  fieldApiName: '名称（可选）',
  addApi: '添加 API',
  newApi: '新 API',
  deleteApi: '删除',
  apiDeleted: '已删除该 API。',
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
  zoomImage: '放大查看图片',
  imagePreview: '图片预览',
  zoomIn: '放大',
  zoomOut: '缩小',
  resetZoom: '适应屏幕',
  closePreview: '关闭预览',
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
