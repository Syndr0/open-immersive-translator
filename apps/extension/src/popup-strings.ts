export type InterfaceLanguage = 'en' | 'zh';

const STRINGS = {
  en: {
    appName: 'Open Immersive Translator', checking: 'Checking local server…', targetLabel: 'Translate into', translate: 'Translate this page', restore: 'Restore original',
    showLauncher: 'Show page button', documents: 'Documents', settings: 'Settings',
    notSetUp: (host: string) => `Can't reach the local service (${host})`,
    needsProvider: 'No translation service chosen. Choose one in Documents.',
    demo: 'Demo mode: test output, not real translation', localServer: 'Local server', connected: 'Connected',
    switchService: 'Switch translation service', chineseInterface: 'Chinese interface (中文)', serviceHeading: 'Service', modelHeading: 'Model', loading: 'Loading…',
    services: { 'google-free': 'Google Translate (free web)', google: 'Google Cloud Translation', ollama: 'Ollama (local model)', compatible: 'OpenAI-compatible API', codex: 'Codex translation' } as Record<string, string>,
    stopped: (host: string) => `Local service isn't running (${host})`,
    stoppedSection: 'Start the local service', startHint: 'Start it from the project folder:',
    copy: 'Copy', copied: 'Copied', copyCommand: 'Copy start command',
    commandCopied: 'Copied. Run it in a terminal in the project folder, then retry.', commandSelect: 'Select the command and copy it.',
    retry: 'Retry connection', retrying: 'Checking…',
    stillStopped: (host: string) => `Still not reachable at ${host}. Start the service, then retry.`,
    setupGuide: 'First time? Follow the setup guide ↗',
    counts: (translated: number, total: number) => `${translated} of ${total} paragraphs translated`,
    skipped: (n: number) => `${n} unchanged`, failed: (n: number) => `${n} unavailable`, pending: (n: number) => `${n} remaining`,
    scroll: 'Ready. Scroll to translate more.',
    noTab: 'Open a regular website tab first.', requestFailed: 'The request failed.',
  },
  zh: {
    appName: '沉浸式翻译', checking: '正在检查本地服务…', targetLabel: '翻译为', translate: '翻译此页面', restore: '显示原文',
    showLauncher: '显示页面按钮', documents: '文档', settings: '设置',
    notSetUp: (host: string) => `无法连接本地服务（${host}）`,
    needsProvider: '尚未选择翻译服务，请在“文档”中选择。',
    demo: '演示模式：测试输出，并非真实翻译', localServer: '本地服务', connected: '已连接',
    switchService: '切换翻译服务', chineseInterface: '中文界面', serviceHeading: '翻译服务', modelHeading: '模型', loading: '正在加载…',
    services: { 'google-free': 'Google 翻译（免费网页接口）', google: 'Google 云翻译', ollama: 'Ollama（本地模型）', compatible: 'OpenAI 兼容接口', codex: 'Codex 翻译' } as Record<string, string>,
    stopped: (host: string) => `本地服务未运行（${host}）`,
    stoppedSection: '启动本地服务', startHint: '在项目文件夹中启动：',
    copy: '复制', copied: '已复制', copyCommand: '复制启动命令',
    commandCopied: '已复制。请在项目文件夹的终端中运行，然后重新连接。', commandSelect: '请选中命令并复制。',
    retry: '重新连接', retrying: '正在检查…',
    stillStopped: (host: string) => `仍无法连接 ${host}。请先启动服务，再重新连接。`,
    setupGuide: '第一次使用？查看安装指南 ↗',
    counts: (translated: number, total: number) => `已翻译 ${translated}/${total} 段`,
    skipped: (n: number) => `${n} 段无需翻译`, failed: (n: number) => `${n} 段失败`, pending: (n: number) => `${n} 段待翻译`,
    scroll: '已就绪，滚动页面以翻译更多内容。',
    noTab: '请先打开一个普通网页标签页。', requestFailed: '请求失败。',
  },
};

export type PopupStrings = typeof STRINGS.en;
export const popupLocale = (language = ''): InterfaceLanguage => /^zh\b/i.test(language) ? 'zh' : 'en';
export const popupStrings = (language = ''): PopupStrings => STRINGS[popupLocale(language)];
