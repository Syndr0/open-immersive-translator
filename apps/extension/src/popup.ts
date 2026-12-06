import { defaults, type Settings } from './settings';
import type { PageStatus } from './engine';
import { bindAgentHelp } from './agent-help';
import { popupLocale, popupStrings, type PopupStrings } from './popup-strings';
import { hasReachedService, serviceHost, serviceState, START_COMMAND, type Health, type ServiceState } from './service-state';

const uiLanguage = globalThis.chrome?.i18n?.getUILanguage?.() ?? navigator.language;
const locale = popupLocale(uiLanguage);
const t = popupStrings(uiLanguage);
document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
type TextKey = { [K in keyof PopupStrings]: PopupStrings[K] extends string ? K : never }[keyof PopupStrings];
for (const node of document.querySelectorAll<HTMLElement>('[data-i18n]')) node.textContent = t[node.dataset.i18n as TextKey] ?? node.textContent;
for (const node of document.querySelectorAll<HTMLElement>('[data-i18n-label]')) node.setAttribute('aria-label', t[node.dataset.i18nLabel as TextKey] ?? node.getAttribute('aria-label') ?? '');
bindAgentHelp(locale, { copied: t.agentCopied, select: t.agentSelect });

const element = <T extends HTMLElement>(id: string) => document.getElementById(id)! as T;
const language = element<HTMLSelectElement>('language');
const translate = element<HTMLButtonElement>('translate');
const error = element('error');
const connection = element('connection');
const status = element('status');
const agentHelp = element('agent-help');
const stopped = element('service-stopped');
const stoppedStatus = element('stopped-status');
const retry = element<HTMLButtonElement>('retry');
const copyStart = element<HTMLButtonElement>('copy-start');
const setupAgain = element<HTMLDetailsElement>('setup-again');
// Where the agent setup section lives when it is the main action.
const agentHome = document.createComment('agent-help');
agentHelp.before(agentHome);
let tabId: number | undefined;
let host = serviceHost(defaults.backendUrl);
let serviceReady = false;
let actionPending = false;
let connectionCheck: Promise<ServiceState> | undefined;

function updateTranslate(): void {
  translate.disabled = actionPending || !serviceReady || tabId === undefined;
}

async function send(message: Record<string, unknown>): Promise<any> {
  const reply = await chrome.runtime.sendMessage(message);
  if (reply?.error) throw new Error(reply.error);
  return reply;
}
async function updateStatus(): Promise<void> {
  if (tabId === undefined) return;
  const value = await send({ type: 'oit:tab-status', tabId }) as PageStatus;
  status.textContent = value.state === 'idle' ? '' : [
    t.counts(value.translated, value.total),
    value.skipped ? t.skipped(value.skipped) : '',
    value.failed ? t.failed(value.failed) : '',
    value.state === 'waiting' ? t.scroll : value.pending ? t.pending(value.pending) : '',
    value.error ?? '',
  ].filter(Boolean).join(' · ');
}

function render(state: ServiceState, health: Health | undefined): void {
  serviceReady = state === 'ready';
  connection.classList.toggle('ok', serviceReady);
  connection.textContent = state === 'ready'
    ? health?.provider?.kind === 'demo' ? t.demo : `${health?.provider?.kind ?? t.localServer} · ${health?.provider?.model ?? t.connected}`
    : state === 'needs-provider' ? t.needsProvider : state === 'stopped' ? t.stopped(host) : t.notSetUp;
  stopped.hidden = state !== 'stopped';
  if (state === 'stopped') {
    if (agentHelp.parentElement !== setupAgain) setupAgain.append(agentHelp);
  } else {
    if (agentHelp.parentElement === setupAgain) agentHome.after(agentHelp);
    stoppedStatus.textContent = '';
  }
  agentHelp.hidden = state === 'ready';
  updateTranslate();
}

async function checkConnection(): Promise<ServiceState> {
  let health: Health | undefined;
  try { health = await send({ type: 'oit:health' }) as Health; }
  catch { health = undefined; }
  const state = serviceState(health, health ? true : await hasReachedService(chrome.storage?.local));
  render(state, health);
  return state;
}
/** Shares an in-flight check, so Retry never waits on nothing. */
function updateConnection(): Promise<ServiceState> {
  connectionCheck ??= checkConnection().finally(() => { connectionCheck = undefined; });
  return connectionCheck;
}

async function action(task: () => Promise<unknown>): Promise<void> {
  error.textContent = '';
  actionPending = true;
  updateTranslate();
  try { await task(); await updateStatus(); }
  catch (cause) { error.textContent = cause instanceof Error ? cause.message : t.requestFailed; }
  finally { actionPending = false; updateTranslate(); }
}

language.addEventListener('change', () => { void action(() => send({ type: 'oit:save-settings', settings: { targetLanguage: language.value } })); });
translate.addEventListener('click', () => { void action(async () => {
  if (tabId === undefined) throw new Error(t.noTab);
  await send({ type: 'oit:save-settings', settings: { targetLanguage: language.value } });
  await send({ type: 'oit:start-tab', tabId });
}); });
element('restore').addEventListener('click', () => { void action(() => send({ type: 'oit:restore-tab', tabId })); });
element('reader').addEventListener('click', () => { void action(() => send({ type: 'oit:reader' })); });

let copiedTimer: ReturnType<typeof setTimeout> | undefined;
copyStart.addEventListener('click', () => { void (async () => {
  try {
    await navigator.clipboard.writeText(START_COMMAND);
    copyStart.textContent = t.copied;
    stoppedStatus.textContent = t.commandCopied;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => { copyStart.textContent = t.copy; }, 1500);
  } catch {
    const range = document.createRange();
    range.selectNodeContents(element('start-command'));
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
    stoppedStatus.textContent = t.commandSelect;
  }
})(); });
retry.addEventListener('click', () => { void (async () => {
  retry.disabled = true;
  retry.textContent = t.retrying;
  stoppedStatus.textContent = '';
  try {
    if (await updateConnection() === 'stopped') stoppedStatus.textContent = t.stillStopped(host);
    else { await updateStatus().catch(() => {}); await updateLauncher().catch(() => {}); }
  } finally {
    retry.disabled = false;
    retry.textContent = t.retry;
  }
})(); });

const showLauncher = element<HTMLButtonElement>('show-launcher');
async function updateLauncher(): Promise<void> {
  if (tabId === undefined || !chrome.tabs?.sendMessage) return;
  // Only a page with the launcher script answers; other pages leave the link hidden.
  const reply = await chrome.tabs.sendMessage(tabId, { type: 'oit:launcher-visibility' }, { frameId: 0 }).catch(() => undefined);
  showLauncher.hidden = reply?.hidden !== true;
}
showLauncher.addEventListener('click', () => { void (async () => {
  if (tabId === undefined) return;
  await chrome.tabs.sendMessage(tabId, { type: 'oit:show-launcher' }, { frameId: 0 }).catch(() => undefined);
  await updateLauncher();
})(); });
element('settings').addEventListener('click', () => { void chrome.runtime.openOptionsPage(); });

void (async () => {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tabs[0]?.id;
  const settings: Settings = await send({ type: 'oit:settings' }).catch(() => defaults);
  host = serviceHost(settings.backendUrl ?? defaults.backendUrl);
  if (![...language.options].some(option => option.value === settings.targetLanguage)) language.add(new Option(settings.targetLanguage, settings.targetLanguage));
  language.value = settings.targetLanguage;
  await updateConnection();
  await updateStatus().catch(() => {});
  await updateLauncher().catch(() => {});
  setInterval(() => { void updateStatus().catch(() => {}); }, 1200);
  setInterval(() => { void updateConnection(); }, 3000);
})().catch(cause => { error.textContent = String(cause); });
