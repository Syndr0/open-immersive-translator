import { getSettings, type Settings } from './settings';
import type { PageStatus } from './engine';
import { FrameRegistry } from './frames';
import { rememberServiceReached } from './service-state';

const frames = new FrameRegistry(chrome.storage.session);
const statuses = new Map<number, Map<number, PageStatus>>();
let serviceReached = false;

async function request(path: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<unknown> {
  const settings = await getSettings();
  let response: Response;
  try {
    response = await fetch(`${settings.backendUrl}${path}`, {
      ...init, signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Content-Type': 'application/json', ...init.headers },
    });
  } catch {
    throw new Error('The translation service is offline or not responding. Start it with npm start in the project folder, then retry.');
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error?.message ?? body.error ?? `Server returned ${response.status}.`);
  return body;
}

async function health(): Promise<{ ok: true; provider: { configured: boolean; kind?: string; model?: string } }> {
  type Service = { configured?: boolean; kind?: string; model?: string };
  const reply = await request('/api/health', {}, 5_000) as { ok?: boolean; provider?: Service; website?: Service } | null;
  // Websites have their own service, never a CLI; a server older than this extension has one for all.
  const value = reply && { ...reply, provider: reply.website ?? reply.provider };
  if (value?.ok !== true || typeof value.provider?.configured !== 'boolean') {
    throw new Error('The selected service is not a working Open Immersive Translator backend. Check the translation server address in the extension settings.');
  }
  if (!serviceReached) {
    // Lets the popup later say "start the service" rather than "set it up".
    serviceReached = true;
    void rememberServiceReached(chrome.storage.local).catch(() => { serviceReached = false; });
  }
  return value as { ok: true; provider: { configured: boolean; kind?: string; model?: string } };
}

async function start(tabId: number, fromLauncher = false): Promise<unknown> {
  // Check only after an explicit Translate command, before scanning the page.
  if (!(await health()).provider.configured) throw new Error('A translation provider needs to be set up. Choose one in the document app, then retry.');
  const settings = await getSettings();
  let frameIds: number[];
  if (fromLauncher) {
    // The declarative top-frame script is already present. Reuse any additional
    // frames previously injected by the toolbar, without requesting activeTab.
    frameIds = [...new Set([0, ...await frames.get(tabId)])];
  } else {
    // The toolbar's activeTab grant permits explicit injection into allowed frames.
    let injected: chrome.scripting.InjectionResult[];
    try {
      injected = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content.js'] });
    } catch {
      injected = await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    }
    frameIds = injected.map(item => item.frameId);
    await chrome.scripting.insertCSS({ target: { tabId, frameIds }, files: ['content.css'] });
  }
  await frames.remember(tabId, frameIds);
  statuses.set(tabId, new Map());
  const replies = await Promise.allSettled(frameIds.map(frameId => chrome.tabs.sendMessage(tabId, { type: 'oit:start', settings }, { frameId })));
  if (replies.every(reply => reply.status === 'rejected')) throw new Error('This page does not allow extension translation. Try a regular website tab.');
  return { ok: true, frames: replies.filter(reply => reply.status === 'fulfilled').length };
}

async function restore(tabId: number): Promise<unknown> {
  await Promise.allSettled((await frames.get(tabId)).map(frameId => chrome.tabs.sendMessage(tabId, { type: 'oit:restore' }, { frameId })));
  statuses.delete(tabId);
  return { ok: true };
}

async function status(tabId: number): Promise<PageStatus> {
  // Asking the content scripts also recovers state after a worker suspension.
  const fresh = await Promise.allSettled((await frames.get(tabId)).map(frameId => chrome.tabs.sendMessage(tabId, { type: 'oit:page-status' }, { frameId })));
  const values = fresh.filter((value): value is PromiseFulfilledResult<PageStatus> => value.status === 'fulfilled' && !!value.value?.state).map(value => value.value);
  if (!values.length) return { state: 'idle', total: 0, translated: 0, failed: 0, pending: 0 };
  return values.reduce((combined, value) => ({
    state: combined.state === 'translating' || value.state === 'translating' ? 'translating'
      : combined.state === 'waiting' || value.state === 'waiting' ? 'waiting'
      : value.state === 'ready' || combined.state === 'ready' ? 'ready' : 'idle',
    total: combined.total + value.total, translated: combined.translated + value.translated,
    failed: combined.failed + value.failed, pending: combined.pending + value.pending,
    ...(combined.skipped || value.skipped ? { skipped: (combined.skipped || 0) + (value.skipped || 0) } : {}),
    ...(combined.error || value.error ? { error: combined.error || value.error } : {}),
  }), { state: 'idle', total: 0, translated: 0, failed: 0, pending: 0 } as PageStatus);
}

async function handle(message: Record<string, unknown>, sender: chrome.runtime.MessageSender): Promise<unknown> {
  if (message.type === 'oit:launcher-start' || message.type === 'oit:launcher-restore') {
    const tabId = sender.tab?.id;
    let protocol: string | undefined;
    try { protocol = new URL(sender.url || '').protocol; } catch { /* Reject unknown/non-web senders. */ }
    if (!Number.isInteger(tabId) || Number(tabId) < 0 || sender.frameId !== 0 || !['http:', 'https:'].includes(protocol || '')) throw new Error('Page controls are available only in the top frame of a website tab.');
    return message.type === 'oit:launcher-start' ? start(tabId!, true) : restore(tabId!);
  }
  if (message.type === 'oit:status') {
    if (sender.tab?.id !== undefined) {
      const byFrame = statuses.get(sender.tab.id) ?? new Map();
      byFrame.set(sender.frameId ?? 0, message.status as PageStatus);
      statuses.set(sender.tab.id, byFrame);
    }
    return { ok: true };
  }
  if (message.type === 'oit:translation-start') {
    if (!sender.tab) throw new Error('Translation requests must come from a translated tab.');
    return request('/api/translation-jobs', { method: 'POST', body: JSON.stringify({ segments: message.segments, targetLanguage: message.targetLanguage, sourceLanguage: message.sourceLanguage }) });
  }
  if (message.type === 'oit:translation-status' || message.type === 'oit:translation-cancel') {
    if (!sender.tab) throw new Error('Translation requests must come from a translated tab.');
    if (typeof message.jobId !== 'string' || !/^[0-9a-f-]{36}$/.test(message.jobId)) throw new Error('Invalid translation job ID.');
    if (message.type === 'oit:translation-cancel') return request(`/api/jobs/${message.jobId}/cancel`, { method: 'POST' });
    const after = Number.isInteger(message.after) && Number(message.after) >= 0 ? Number(message.after) : undefined;
    const query = after !== undefined ? `?after=${after}&wait=4000` : '';
    return request(`/api/jobs/${message.jobId}${query}`, { method: 'GET' });
  }
  // Commands are accepted only from this extension's own pages.
  if (sender.tab) throw new Error('This command is available only in the extension popup.');
  if (message.type === 'oit:health') return health();
  if (message.type === 'oit:settings') return getSettings();
  if (message.type === 'oit:save-settings') {
    const old = await getSettings();
    const settings = { ...old, ...(message.settings as Partial<Settings>) };
    await chrome.storage.local.set({ settings });
    return { ok: true };
  }
  // Switching only picks a service or a listed model already set up in the app; the
  // server refuses anything that would point text or a key somewhere new.
  if (message.type === 'oit:services') return request('/api/settings/services?for=website', {}, 10_000);
  if (message.type === 'oit:switch-service') {
    if (typeof message.kind !== 'string') throw new Error('Choose a translation service.');
    return request('/api/settings/provider/active', { method: 'PUT', body: JSON.stringify({ kind: message.kind, ...(typeof message.model === 'string' ? { model: message.model } : {}), for: 'website' }) }, 15_000);
  }
  if (message.type === 'oit:start-tab') return start(Number(message.tabId));
  if (message.type === 'oit:restore-tab') return restore(Number(message.tabId));
  if (message.type === 'oit:tab-status') return status(Number(message.tabId));
  if (message.type === 'oit:reader') {
    const settings = await getSettings();
    await chrome.tabs.create({ url: settings.readerUrl });
    return { ok: true };
  }
  throw new Error('Unknown extension command.');
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  void handle(message as Record<string, unknown>, sender).then(respond).catch(error => respond({ error: error instanceof Error ? error.message : 'Extension request failed.' }));
  return true;
});
chrome.tabs.onRemoved.addListener(tabId => { void frames.forget(tabId).catch(() => {}); statuses.delete(tabId); });
