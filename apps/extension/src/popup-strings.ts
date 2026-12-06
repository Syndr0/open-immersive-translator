import type { InterfaceLanguage } from '@oit/agent-prompts';

const STRINGS = {
  en: {
    checking: 'Checking local server…', targetLabel: 'Translate into', translate: 'Translate this page', restore: 'Restore original',
    showLauncher: 'Show page button', documents: 'Documents', settings: 'Settings',
    agentSection: 'Agent setup', agentTitle: 'Let your agent set it up', copyAgent: 'Copy for your agent', viewRequest: 'View agent request',
    requestLabel: 'Website setup request for your agent',
    agentCopied: 'Copied. Paste this into Codex or your coding agent.', agentSelect: 'Copy the selected text, then paste it into your agent.',
    notSetUp: 'Translation service offline · Use Copy for your agent below',
    needsProvider: 'Setup needed · Use Copy for your agent below',
    demo: 'DEMO MODE · Test output, not real translation', localServer: 'Local server', connected: 'Connected',
    stopped: (host: string) => `Local service isn't running (${host})`,
    stoppedSection: 'Start the local service', startHint: 'Start it from the project folder:',
    copy: 'Copy', copied: 'Copied', copyCommand: 'Copy start command',
    commandCopied: 'Copied. Run it in a terminal in the project folder, then retry.', commandSelect: 'Select the command and copy it.',
    retry: 'Retry connection', retrying: 'Checking…',
    stillStopped: (host: string) => `Still not reachable at ${host}. Start the service, then retry.`,
    setupAgain: 'New here? Let your agent set it up',
    counts: (translated: number, total: number) => `${translated} of ${total} paragraphs translated`,
    skipped: (n: number) => `${n} unchanged`, failed: (n: number) => `${n} unavailable`, pending: (n: number) => `${n} remaining`,
    scroll: 'Ready. Scroll to translate more.',
    noTab: 'Open a regular website tab first.', requestFailed: 'The request failed.',
  },
  zh: {
    checking: '正在检查本地服务…', targetLabel: '翻译为', translate: '翻译此页面', restore: '显示原文',
    showLauncher: '显示页面按钮', documents: '文档', settings: '设置',
    agentSection: '代理设置', agentTitle: '让代理帮你完成设置', copyAgent: '复制给代理', viewRequest: '查看代理请求',
    requestLabel: '给代理的网页翻译设置请求',
    agentCopied: '已复制。请粘贴到 Codex 或你的编程代理中。', agentSelect: '请复制已选中的文字，再粘贴给代理。',
    notSetUp: '翻译服务未连接 · 请使用下方的“复制给代理”',
    needsProvider: '需要设置 · 请使用下方的“复制给代理”',
    demo: '演示模式 · 测试输出，并非真实翻译', localServer: '本地服务', connected: '已连接',
    stopped: (host: string) => `本地服务未运行（${host}）`,
    stoppedSection: '启动本地服务', startHint: '在项目文件夹中启动：',
    copy: '复制', copied: '已复制', copyCommand: '复制启动命令',
    commandCopied: '已复制。请在项目文件夹的终端中运行，然后重新连接。', commandSelect: '请选中命令并复制。',
    retry: '重新连接', retrying: '正在检查…',
    stillStopped: (host: string) => `仍无法连接 ${host}。请先启动服务，再重新连接。`,
    setupAgain: '这台电脑还没设置过？让代理来完成',
    counts: (translated: number, total: number) => `已翻译 ${translated}/${total} 段`,
    skipped: (n: number) => `${n} 段无需翻译`, failed: (n: number) => `${n} 段失败`, pending: (n: number) => `${n} 段待翻译`,
    scroll: '已就绪，滚动页面以翻译更多内容。',
    noTab: '请先打开一个普通网页标签页。', requestFailed: '请求失败。',
  },
};

export type PopupStrings = typeof STRINGS.en;
export const popupLocale = (language = ''): InterfaceLanguage => /^zh\b/i.test(language) ? 'zh' : 'en';
export const popupStrings = (language = ''): PopupStrings => STRINGS[popupLocale(language)];
