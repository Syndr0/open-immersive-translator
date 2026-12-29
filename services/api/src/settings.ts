import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_ANTIGRAVITY_MODEL } from './antigravity-provider.ts';
import { DEFAULT_CODEX_MODEL } from './codex-provider.ts';

/** Built-in services a user can pick in the app. `demo` stays environment-only, for tests. */
export const PROVIDER_KINDS = ['microsoft-free', 'compatible', 'codex', 'antigravity'] as const;
export const DEFAULT_COMPATIBLE_ID = 'default';
export const MAX_COMPATIBLE_APIS = 20;
const COMPATIBLE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * Services that run an agent CLI per batch. They suit documents, where a batch can take
 * seconds, but not website translation, which needs short answers for many small requests.
 */
export const CLI_KINDS: readonly string[] = ['codex', 'antigravity'];
export const forWebsites = (kind: string) => !CLI_KINDS.includes(kind);
/** Where website translation goes when no other service has been chosen for it. */
const DEFAULT_WEBSITE_KIND = 'microsoft-free';

/** Services that were replaced: a saved or configured old name means its successor. */
const RENAMED: Record<string, string> = { 'google-free': 'microsoft-free' };
export function currentKind(kind: string | undefined): string | undefined {
  if (!kind) return kind;
  if (Object.hasOwn(RENAMED, kind)) return RENAMED[kind];
  if (kind === `compatible:${DEFAULT_COMPATIBLE_ID}`) return 'compatible';
  return kind;
}

export function isCompatibleKind(kind: string): boolean {
  return kind === 'compatible' || (kind.startsWith('compatible:') && COMPATIBLE_ID_PATTERN.test(kind.slice('compatible:'.length)));
}
export function compatibleIdOf(kind: string): string | undefined {
  if (kind === 'compatible') return DEFAULT_COMPATIBLE_ID;
  if (kind.startsWith('compatible:')) {
    const id = kind.slice('compatible:'.length);
    return COMPATIBLE_ID_PATTERN.test(id) ? id : undefined;
  }
  return undefined;
}
export function compatibleKind(id: string): string {
  return id === DEFAULT_COMPATIBLE_ID ? 'compatible' : `compatible:${id}`;
}
export function isValidServiceKind(kind: string): boolean {
  return (PROVIDER_KINDS as readonly string[]).includes(kind) || isCompatibleKind(kind);
}

export interface CompatibleApi {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string;
}

export interface ProviderSettings {
  /** The service for documents, and for websites too unless it is a CLI. */
  kind: string;
  /** The service for websites: the last one chosen that is not a CLI. */
  websiteKind: string;
  /** Primary compatible slot mirrored for backwards compatibility with older callers. */
  compatible: { baseUrl: string; model: string; apiKey: string };
  /** Named OpenAI-compatible APIs. Each entry can be selected independently. */
  apis: CompatibleApi[];
  codex: { model: string };
  antigravity: { model: string };
}

const text = (maximum: number) => z.string().trim().max(maximum);
const baseUrl = text(500).min(1).refine(value => {
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password; } catch { return false; }
}, 'Use an http(s) URL without embedded credentials');
const optionalBaseUrl = z.union([z.literal(''), baseUrl]);
const model = text(200).min(1);
const apiKey = text(1000);
const apiId = z.string().trim().regex(COMPATIBLE_ID_PATTERN, 'Use lowercase letters, numbers or hyphens for API IDs');
const apiName = text(60);
const serviceKindSchema = z.string().trim().refine(isValidServiceKind, 'Unknown translation service');

const storedApi = z.object({ id: apiId, name: apiName.default(''), baseUrl: optionalBaseUrl, model: text(200), apiKey });
const stored = z.object({
  kind: text(60).min(1),
  // Settings saved before websites had their own service have none.
  websiteKind: text(60).min(1).optional(),
  compatible: z.object({ baseUrl: optionalBaseUrl, model: text(200), apiKey }),
  // Settings saved before multiple custom APIs were supported have no `apis` array.
  apis: z.array(storedApi).max(MAX_COMPATIBLE_APIS).optional(),
  codex: z.object({ model }),
  // Settings saved before Antigravity was offered have no entry for it.
  antigravity: z.object({ model }).default({ model: DEFAULT_ANTIGRAVITY_MODEL }),
});

/**
 * A change request. Omitted fields keep their saved value; an empty API key clears it.
 * The Codex and Antigravity executable paths are deliberately not settable through the API.
 */
export const providerInput = z.object({
  kind: serviceKindSchema,
  compatible: z.object({ name: apiName, baseUrl: optionalBaseUrl, model: text(200), apiKey }).partial().optional(),
  codex: z.object({ model }).partial().optional(),
  antigravity: z.object({ model }).partial().optional(),
});
export type ProviderInput = z.infer<typeof providerInput>;

const websiteKindFor = (kind: string, saved?: string) => forWebsites(kind) ? kind : saved && forWebsites(saved) ? saved : DEFAULT_WEBSITE_KIND;
const EMPTY_COMPATIBLE = { baseUrl: '', model: '', apiKey: '' };

function syncLegacyCompatible(settings: ProviderSettings): void {
  const primary = settings.apis.find(entry => entry.id === DEFAULT_COMPATIBLE_ID) ?? settings.apis[0];
  settings.compatible = primary ? { baseUrl: primary.baseUrl, model: primary.model, apiKey: primary.apiKey } : { ...EMPTY_COMPATIBLE };
}

export function findCompatibleApi(settings: ProviderSettings, kind = settings.kind): CompatibleApi | undefined {
  const id = compatibleIdOf(kind);
  if (!id) return undefined;
  return settings.apis.find(entry => entry.id === id);
}

/** Optional label for an OpenAI-compatible API; falls back to host when multiple APIs exist. */
export function displayApiName(api: Pick<CompatibleApi, 'name' | 'baseUrl'>, totalApis: number): string | undefined {
  if (api.name.trim()) return api.name.trim();
  if (totalApis > 1 && api.baseUrl) {
    try { return new URL(api.baseUrl).host; } catch { /* ignore */ }
  }
  return undefined;
}

export function serviceDisplayName(settings: ProviderSettings, kind: string): string | undefined {
  const api = findCompatibleApi(settings, kind);
  return api ? displayApiName(api, settings.apis.length) : undefined;
}

/** Mirrors the defaults the provider factories apply to an empty environment. */
export function settingsFromEnv(env: NodeJS.ProcessEnv): ProviderSettings {
  const kind = currentKind(env.TRANSLATION_PROVIDER) || 'microsoft-free';
  const compatible = {
    baseUrl: env.COMPATIBLE_BASE_URL?.trim() || '',
    model: env.COMPATIBLE_MODEL?.trim() || '',
    apiKey: env.COMPATIBLE_API_KEY?.trim() || '',
  };
  const apis: CompatibleApi[] = compatible.baseUrl || compatible.model || compatible.apiKey
    ? [{ id: DEFAULT_COMPATIBLE_ID, name: '', ...compatible }]
    : [];
  return {
    kind,
    websiteKind: websiteKindFor(kind),
    compatible,
    apis,
    codex: { model: env.CODEX_MODEL?.trim() || DEFAULT_CODEX_MODEL },
    antigravity: { model: env.ANTIGRAVITY_MODEL?.trim() || DEFAULT_ANTIGRAVITY_MODEL },
  };
}

/** The provider factories read an environment map; settings are an overlay on it. */
export function settingsToEnv(settings: ProviderSettings, env: NodeJS.ProcessEnv, kind = settings.kind): NodeJS.ProcessEnv {
  const api = findCompatibleApi(settings, kind);
  const resolvedKind = isCompatibleKind(kind) ? 'compatible' : kind;
  return { ...env,
    TRANSLATION_PROVIDER: resolvedKind,
    COMPATIBLE_BASE_URL: api?.baseUrl ?? '',
    COMPATIBLE_MODEL: api?.model ?? '',
    COMPATIBLE_API_KEY: api?.apiKey ?? '',
    CODEX_MODEL: settings.codex.model,
    ANTIGRAVITY_MODEL: settings.antigravity.model,
  };
}

const sameOrigin = (a: string, b: string) => { try { return new URL(a).origin === new URL(b).origin; } catch { return false; } };

export function mergeProviderSettings(current: ProviderSettings, input: ProviderInput): ProviderSettings {
  const next: ProviderSettings = structuredClone(current);
  const normalizedKind = currentKind(input.kind)!;
  next.kind = normalizedKind;
  next.websiteKind = websiteKindFor(normalizedKind, current.websiteKind);
  if (input.compatible !== undefined) {
    const targetId = compatibleIdOf(normalizedKind) ?? DEFAULT_COMPATIBLE_ID;
    const index = next.apis.findIndex(entry => entry.id === targetId);
    const existing = index >= 0 ? next.apis[index]! : undefined;
    if (!existing && next.apis.length >= MAX_COMPATIBLE_APIS) {
      throw new Error(`You can save at most ${MAX_COMPATIBLE_APIS} OpenAI-compatible APIs.`);
    }
    const previousUrl = existing?.baseUrl ?? '';
    const updated: CompatibleApi = {
      id: targetId,
      name: input.compatible.name !== undefined ? input.compatible.name : (existing?.name ?? ''),
      baseUrl: input.compatible.baseUrl !== undefined ? input.compatible.baseUrl : previousUrl,
      model: input.compatible.model !== undefined ? input.compatible.model : (existing?.model ?? ''),
      apiKey: existing?.apiKey ?? '',
    };
    // A saved key belongs to the server it was entered for. Pointing the service at
    // another host without re-entering the key must never send the old key there.
    if (input.compatible.apiKey !== undefined) updated.apiKey = input.compatible.apiKey;
    else if (!sameOrigin(updated.baseUrl, previousUrl)) updated.apiKey = '';
    if (index >= 0) next.apis[index] = updated;
    else next.apis.push(updated);
    syncLegacyCompatible(next);
  }
  if (input.codex?.model !== undefined) next.codex.model = input.codex.model;
  if (input.antigravity?.model !== undefined) next.antigravity.model = input.antigravity.model;
  return next;
}

export function removeCompatibleApi(current: ProviderSettings, id: string): ProviderSettings | undefined {
  if (!COMPATIBLE_ID_PATTERN.test(id)) return undefined;
  const index = current.apis.findIndex(entry => entry.id === id);
  if (index < 0) return undefined;
  const next: ProviderSettings = structuredClone(current);
  next.apis.splice(index, 1);
  syncLegacyCompatible(next);
  const removedKind = compatibleKind(id);
  const fallback = next.apis.find(entry => Boolean(entry.baseUrl && entry.model));
  const fallbackKind = fallback ? compatibleKind(fallback.id) : DEFAULT_WEBSITE_KIND;
  if (next.kind === removedKind) next.kind = fallbackKind;
  if (next.websiteKind === removedKind) next.websiteKind = forWebsites(next.kind) ? next.kind : fallbackKind;
  return next;
}

/** The saved model of a service; free Microsoft has none to choose. */
export function modelOf(settings: ProviderSettings, kind: string): string {
  if (isCompatibleKind(kind)) return findCompatibleApi(settings, kind)?.model ?? '';
  return kind === 'codex' ? settings.codex.model : kind === 'antigravity' ? settings.antigravity.model : '';
}

/**
 * A switch between services and models that are already set up. It names a service and
 * optionally one of the models that service lists, so it can never point text or a key at
 * a new server; that is why the extension popup may use it.
 */
export const serviceSwitch = z.object({ kind: serviceKindSchema, model: model.optional(), for: z.literal('website').optional() }).strict();

/** What a browser may see: keys are reported only as present or absent. */
export function publicProviderSettings(settings: ProviderSettings) {
  return {
    kind: settings.kind, websiteKind: settings.websiteKind,
    compatible: { baseUrl: settings.compatible.baseUrl, model: settings.compatible.model, hasApiKey: Boolean(settings.compatible.apiKey) },
    apis: settings.apis.map(api => ({
      id: api.id,
      kind: compatibleKind(api.id),
      name: api.name,
      baseUrl: api.baseUrl,
      model: api.model,
      hasApiKey: Boolean(api.apiKey),
    })),
    codex: { ...settings.codex },
    antigravity: { ...settings.antigravity },
  };
}

/** Saved choices live beside the documents, readable only by the owner. */
export class SettingsFile {
  private readonly path: string;
  constructor(directory: string) { this.path = join(directory, 'settings.json'); }
  async loadWithStatus(): Promise<{ settings?: ProviderSettings; error?: string }> {
    let raw: string;
    try {
      raw = await readFile(this.path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      return { error: `Saved translation settings could not be read: ${error instanceof Error ? error.message : String(error)}` };
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      return { error: 'Saved translation settings in settings.json contain invalid JSON.' };
    }
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      return { error: 'Saved translation settings in settings.json have an invalid format.' };
    }
    const providerField = (decoded as { provider?: unknown }).provider;
    if (providerField === undefined) return {};
    const parsed = stored.safeParse(providerField);
    if (!parsed.success) return { error: 'Saved translation settings in settings.json failed validation.' };
    const kind = currentKind(parsed.data.kind)!;
    if (!isValidServiceKind(kind)) return { error: `Saved translation service "${kind}" is not recognized.` };
    const apis: CompatibleApi[] = parsed.data.apis
      ? parsed.data.apis
      : (parsed.data.compatible.baseUrl || parsed.data.compatible.model || parsed.data.compatible.apiKey
          ? [{ id: DEFAULT_COMPATIBLE_ID, name: '', ...parsed.data.compatible }]
          : []);
    const seen = new Set<string>();
    const uniqueApis = apis.filter(api => { if (seen.has(api.id)) return false; seen.add(api.id); return true; });
    const websiteCandidate = currentKind(parsed.data.websiteKind);
    const validWebsite = websiteCandidate && isValidServiceKind(websiteCandidate) ? websiteCandidate : undefined;
    const result: ProviderSettings = {
      kind,
      websiteKind: websiteKindFor(kind, validWebsite),
      compatible: parsed.data.compatible,
      apis: uniqueApis,
      codex: parsed.data.codex,
      antigravity: parsed.data.antigravity,
    };
    syncLegacyCompatible(result);
    return { settings: result };
  }
  async load(): Promise<ProviderSettings | undefined> {
    return (await this.loadWithStatus()).settings;
  }
  async save(provider: ProviderSettings | undefined): Promise<void> {
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify({ version: 1, ...(provider ? { provider } : {}) }), { encoding: 'utf8', mode: 0o600 });
    await rename(temporary, this.path);
  }
}

/** Available models for an OpenAI-compatible server, to offer as choices. Failures only mean no suggestions. */
export async function listModels(settings: ProviderSettings, signal: AbortSignal, kind = settings.kind): Promise<string[]> {
  if (!isCompatibleKind(kind)) return [];
  const api = findCompatibleApi(settings, kind);
  const base = api?.baseUrl.replace(/\/$/, '') ?? '';
  if (!base) return [];
  const response = await fetch(`${base}/models`, {
    headers: api?.apiKey ? { Authorization: `Bearer ${api.apiKey}` } : {},
    signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
  });
  if (!response.ok) throw new Error(`The service returned HTTP ${response.status}`);
  const body = await response.json() as { data?: Array<{ id?: unknown }> };
  const names = body.data?.map(item => item?.id);
  return [...new Set((names ?? []).filter((name): name is string => typeof name === 'string' && name.length > 0 && name.length <= 200))].sort().slice(0, 200);
}
