import { defaults, type Settings } from './settings';
import type { PageStatus } from './engine';
import { popupLocale, popupStrings, type InterfaceLanguage, type PopupStrings } from './popup-strings';
import { hasReachedService, serviceHost, serviceState, START_COMMAND, type Health, type ServiceState } from './service-state';

type TextKey = { [K in keyof PopupStrings]: PopupStrings[K] extends string ? K : never }[keyof PopupStrings];
/** The popup's own 中/EN choice, kept apart from the settings the options page rewrites. */
const LANGUAGE_KEY = 'interfaceLanguage';
let locale: InterfaceLanguage = 'en';
let t: PopupStrings = popupStrings('en');
function applyStrings(next: InterfaceLanguage): void {
  locale = next;
  t = popupStrings(next);
  document.documentElement.lang = next === 'zh' ? 'zh-CN' : 'en';
  for (const node of document.querySelectorAll<HTMLElement>('[data-i18n]')) node.textContent = t[node.dataset.i18n as TextKey] ?? node.textContent;
  for (const node of document.querySelectorAll<HTMLElement>('[data-i18n-label]')) node.setAttribute('aria-label', t[node.dataset.i18nLabel as TextKey] ?? node.getAttribute('aria-label') ?? '');
  document.getElementById('ui-language')?.setAttribute('aria-checked', String(next === 'zh'));
  const knob = document.getElementById('ui-language-knob');
  if (knob) { knob.textContent = next === 'zh' ? '中' : 'EN'; knob.lang = next === 'zh' ? 'zh-CN' : 'en'; knob.classList.toggle('end', next === 'en'); }
}
// Chrome's language until a stored choice is read, so the first paint is already right for most.
applyStrings(popupLocale(globalThis.chrome?.i18n?.getUILanguage?.() ?? navigator.language));

const element = <T extends HTMLElement>(id: string) => document.getElementById(id)! as T;
const language = element<HTMLSelectElement>('language');
const translate = element<HTMLButtonElement>('translate');
const error = element('error');
const connection = element('connection');
const service = element<HTMLButtonElement>('service');
const serviceMenu = element('service-menu');
const status = element('status');
const offline = element('service-offline');
const stoppedStatus = element('stopped-status');
const retry = element<HTMLButtonElement>('retry');
const copyStart = element<HTMLButtonElement>('copy-start');
const setupGuide = element('setup-guide');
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

const serviceName = (kind?: string) => kind ? t.services[kind] ?? kind : t.localServer;
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
  const value = document.createElement(tag);
  if (className) value.className = className;
  if (text) value.textContent = text;
  return value;
};

let lastState: ServiceState | undefined;
let lastHealth: Health | undefined;
function render(state: ServiceState, health: Health | undefined): void {
  lastState = state; lastHealth = health;
  serviceReady = state === 'ready';
  connection.classList.toggle('ok', serviceReady);
  const kind = health?.provider?.kind;
  if (state === 'ready' && kind !== 'demo') connection.replaceChildren(node('strong', '', serviceName(kind)), node('small', '', health?.provider?.model ?? t.connected));
  else connection.textContent = state === 'ready' ? t.demo : state === 'needs-provider' ? t.needsProvider : state === 'stopped' ? t.stopped(host) : t.notSetUp(host);
  // The service can be switched only while the local service answers.
  service.disabled = !serviceReady;
  if (!serviceReady) closeServiceMenu();
  // Both offline states need the service started; only a first run also needs the setup guide.
  offline.hidden = state !== 'stopped' && state !== 'not-set-up';
  setupGuide.hidden = state !== 'not-set-up';
  if (offline.hidden) stoppedStatus.textContent = '';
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

interface Choices { active: { kind: string; model?: string }; services: Array<{ kind: string; model: string; configured: boolean }>; models: string[] }
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

function closeServiceMenu(): void {
  serviceMenu.hidden = true;
  service.setAttribute('aria-expanded', 'false');
}
function menuItem(label: string, detail: string, selected: boolean, choose: () => void): HTMLButtonElement {
  const item = node('button', 'menu-item');
  item.type = 'button';
  item.setAttribute('role', 'menuitemradio');
  item.setAttribute('aria-checked', String(selected));
  const check = node('span', 'menu-check');
  if (selected) check.innerHTML = CHECK;
  const text = node('span', 'menu-label');
  text.append(node('span', '', label));
  if (detail) text.append(node('small', '', detail));
  item.append(check, text);
  item.addEventListener('click', () => { if (selected) closeServiceMenu(); else choose(); });
  return item;
}
/** Services already set up in the app, and the models the active one lists. */
function renderChoices(choices: Choices): void {
  const items: HTMLElement[] = [node('div', 'menu-heading', t.serviceHeading)];
  for (const option of choices.services.filter(option => option.configured)) {
    items.push(menuItem(serviceName(option.kind), option.model, option.kind === choices.active.kind, () => { void switchService({ kind: option.kind }); }));
  }
  if (choices.models.length > 1) {
    items.push(node('div', 'menu-heading', t.modelHeading));
    for (const model of choices.models) items.push(menuItem(model, '', model === choices.active.model, () => { void switchService({ kind: choices.active.kind, model }); }));
  }
  serviceMenu.replaceChildren(...items);
  serviceMenu.querySelector<HTMLElement>('button')?.focus();
}
async function openServiceMenu(): Promise<void> {
  serviceMenu.hidden = false;
  service.setAttribute('aria-expanded', 'true');
  serviceMenu.replaceChildren(node('p', 'menu-note', t.loading));
  try { renderChoices(await send({ type: 'oit:services' }) as Choices); }
  catch (cause) { serviceMenu.replaceChildren(node('p', 'menu-note error', cause instanceof Error ? cause.message : t.requestFailed)); }
}
async function switchService(choice: { kind: string; model?: string }): Promise<void> {
  for (const item of serviceMenu.querySelectorAll('button')) item.disabled = true;
  try {
    await send({ type: 'oit:switch-service', ...choice });
    closeServiceMenu();
    await updateConnection();
  } catch (cause) {
    serviceMenu.append(node('p', 'menu-note error', cause instanceof Error ? cause.message : t.requestFailed));
    for (const item of serviceMenu.querySelectorAll('button')) item.disabled = false;
  }
}
function setLanguage(next: InterfaceLanguage, save: boolean): void {
  applyStrings(next);
  if (lastState) render(lastState, lastHealth);
  closeServiceMenu();
  void updateStatus().catch(() => {});
  if (save) void Promise.resolve(globalThis.chrome?.storage?.local?.set?.({ [LANGUAGE_KEY]: next })).catch(() => {});
}
let languageChosen = false;
element('ui-language').addEventListener('click', () => { languageChosen = true; setLanguage(locale === 'zh' ? 'en' : 'zh', true); });
void Promise.resolve(globalThis.chrome?.storage?.local?.get?.(LANGUAGE_KEY)).then(stored => {
  const value = (stored as Record<string, unknown> | undefined)?.[LANGUAGE_KEY];
  if (!languageChosen && (value === 'en' || value === 'zh') && value !== locale) setLanguage(value, false);
}).catch(() => {});

service.addEventListener('click', () => { if (serviceMenu.hidden) void openServiceMenu(); else closeServiceMenu(); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !serviceMenu.hidden) { event.preventDefault(); closeServiceMenu(); service.focus(); }
});
document.addEventListener('click', event => {
  if (!serviceMenu.hidden && !serviceMenu.contains(event.target as Node) && !service.contains(event.target as Node)) closeServiceMenu();
});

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
    const state = await updateConnection();
    if (state === 'stopped' || state === 'not-set-up') stoppedStatus.textContent = t.stillStopped(host);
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
