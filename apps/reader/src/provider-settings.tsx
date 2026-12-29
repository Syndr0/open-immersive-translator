import { useEffect, useId, useRef, useState } from 'react';
import { Check, LoaderCircle, Plus } from 'lucide-react';
import { type Health, jsonOptions, request } from './api';
import { type TranslationKey, type UiMessage, showMessage, uiError, useI18n } from './i18n';
import { SERVICE_NAMES } from './service-names';

const BUILTIN_BEFORE = ['microsoft-free'] as const;
const BUILTIN_AFTER = ['codex', 'antigravity'] as const;
const DEEPSEEK_PRESET = {
  name: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-flash',
  keysUrl: 'https://platform.deepseek.com/api_keys',
} as const;
const isDeepSeekUrl = (value: string) => { try { return new URL(value).hostname === 'api.deepseek.com'; } catch { return false; } };
const isCompatibleKind = (value: string) => value === 'compatible' || value.startsWith('compatible:');
const apiIdOf = (kind: string) => kind === 'compatible' ? 'default' : kind.slice('compatible:'.length);
const kindForApi = (id: string) => id === 'default' ? 'compatible' : `compatible:${id}`;
const hostOf = (url: string) => { try { return new URL(url).host; } catch { return ''; } };
const originOf = (url: string) => { try { return new URL(url.trim()).origin; } catch { return ''; } };

interface ApiSummary {
  id: string;
  kind: string;
  name: string;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
}

interface SettingsResponse {
  active: Health['provider'];
  provider: {
    kind: string;
    compatible: { baseUrl: string; model: string; hasApiKey: boolean };
    /** Absent from a server older than multi-API support. */
    apis?: ApiSummary[];
    codex: { model: string };
    /** Absent from a server older than the reader. */
    antigravity?: { model: string };
  };
}
type TestResult = { ok: true; text: string } | { ok: false; error: string };

const HINTS: Record<string, TranslationKey> = {
  'microsoft-free': 'hintMicrosoftFree', compatible: 'hintCompatible', codex: 'hintCodex', antigravity: 'hintAntigravity',
};
const isSelectableKind = (value: string) =>
  ['microsoft-free', 'codex', 'antigravity'].includes(value) || isCompatibleKind(value);

function apisFrom(response: SettingsResponse): ApiSummary[] {
  if (response.provider.apis) return response.provider.apis;
  const legacy = response.provider.compatible;
  if (legacy.baseUrl || legacy.model || legacy.hasApiKey) {
    return [{ id: 'default', kind: 'compatible', name: '', ...legacy }];
  }
  return [];
}

function nextApiId(existing: readonly ApiSummary[]): string {
  const taken = new Set(existing.map((item) => item.id));
  if (!taken.has('default')) return 'default';
  for (let n = 2; ; n++) {
    const candidate = `api-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Pick, try and save the translation service. Keys go to the local server and are never read back. */
export function ProviderSettings({ language, onChanged }: { language: string; onChanged: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [kind, setKind] = useState<string | null>(null);
  const [draftApiId, setDraftApiId] = useState<string | null>(null);
  const [compatible, setCompatible] = useState({ name: '', baseUrl: '', model: '', apiKey: '' });
  const [codexModel, setCodexModel] = useState('');
  const [antigravityModel, setAntigravityModel] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [busy, setBusy] = useState<'test' | 'save' | 'delete' | null>(null);
  const [status, setStatus] = useState<{ tone: 'ok' | 'error'; message: UiMessage } | null>(null);
  const apiKeyInput = useRef<HTMLInputElement>(null);
  const presetAutoName = useRef(false);
  /** Origin for which the unsaved API key in the form was entered, so changing hosts never leaks it. */
  const unsavedKeyOrigin = useRef('');

  const savedApis = settings ? apisFrom(settings) : [];

  function loadCompatibleFields(targetKind: string, apis: readonly ApiSummary[]) {
    const entry = apis.find((item) => item.kind === targetKind);
    presetAutoName.current = false;
    unsavedKeyOrigin.current = '';
    setCompatible({
      name: entry?.name ?? '',
      baseUrl: entry?.baseUrl ?? '',
      model: entry?.model ?? '',
      apiKey: '',
    });
  }

  function adopt(next: SettingsResponse, preferredKind?: string) {
    const apis = apisFrom(next);
    const chosen = preferredKind ?? (isSelectableKind(next.provider.kind) ? next.provider.kind : null);
    setSettings(next);
    setDraftApiId(null);
    setKind(chosen);
    if (chosen && isCompatibleKind(chosen)) loadCompatibleFields(chosen, apis);
    else loadCompatibleFields(apis[0]?.kind ?? 'compatible', apis);
    setCodexModel(next.provider.codex.model);
    setAntigravityModel(next.provider.antigravity?.model ?? '');
  }

  useEffect(() => {
    const controller = new AbortController();
    request<SettingsResponse>('/api/settings', { signal: controller.signal }).then((next) => adopt(next))
      .catch(() => { if (!controller.signal.aborted) setStatus({ tone: 'error', message: { key: 'apiNotConnected' } }); });
    return () => controller.abort();
  }, []);

  function selectKind(nextKind: string) {
    if (!draftApiId || nextKind !== kindForApi(draftApiId)) setDraftApiId(null);
    setKind(nextKind);
    setStatus(null);
    if (isCompatibleKind(nextKind)) loadCompatibleFields(nextKind, savedApis);
  }

  function startNewApi() {
    const newId = nextApiId(savedApis);
    const newKind = kindForApi(newId);
    setDraftApiId(newId);
    setKind(newKind);
    presetAutoName.current = false;
    unsavedKeyOrigin.current = '';
    setCompatible({ name: '', baseUrl: '', model: '', apiKey: '' });
    setModels([]);
    setStatus(null);
  }

  // Only the selected service's fields are sent; a blank key means "keep the saved one".
  const input = (selected: string, removeKey = false) => ({
    kind: selected,
    ...(isCompatibleKind(selected) ? {
      compatible: {
        name: compatible.name,
        baseUrl: compatible.baseUrl,
        model: compatible.model,
        ...(removeKey ? { apiKey: '' } : compatible.apiKey ? { apiKey: compatible.apiKey } : {}),
      },
    }
      : selected === 'codex' ? { codex: { model: codexModel } }
      : selected === 'antigravity' ? { antigravity: { model: antigravityModel } } : {}),
  });

  const compatibleSelected = !!kind && isCompatibleKind(kind);
  const server = compatibleSelected ? compatible.baseUrl.trim() : '';
  const selectedSavedApi = compatibleSelected ? savedApis.find((item) => item.kind === kind) : undefined;
  // Bumped to refetch model suggestions after entering a key or clicking Fetch models.
  const [modelsRefresh, setModelsRefresh] = useState(0);
  const modelsFor = useRef('');
  useEffect(() => {
    if (modelsFor.current !== `${kind}|${server}`) { modelsFor.current = `${kind}|${server}`; setModels([]); }
    if (!server || !kind || !isCompatibleKind(kind)) { setLoadingModels(false); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (compatible.apiKey.trim() && !unsavedKeyOrigin.current) unsavedKeyOrigin.current = originOf(server);
      setLoadingModels(true);
      request<{ models: string[] }>('/api/settings/provider/models', jsonOptions(input(kind), controller.signal))
        .then((result) => setModels(result.models))
        .catch(() => {})
        .finally(() => { if (!controller.signal.aborted) setLoadingModels(false); });
    }, 400);
    return () => { clearTimeout(timer); controller.abort(); };
    // Typing every character of a key or model should not spam /models; blur or Fetch models triggers modelsRefresh.
  }, [kind, server, modelsRefresh]);

  function applyDeepSeekPreset() {
    const keepModel = isDeepSeekUrl(compatible.baseUrl) && compatible.model.trim();
    const shouldFillName = !compatible.name.trim();
    const nextOrigin = originOf(DEEPSEEK_PRESET.baseUrl);
    const clearKey = Boolean(compatible.apiKey && unsavedKeyOrigin.current && unsavedKeyOrigin.current !== nextOrigin);
    if (clearKey) unsavedKeyOrigin.current = '';
    else if (compatible.apiKey && !unsavedKeyOrigin.current) unsavedKeyOrigin.current = nextOrigin;
    if (shouldFillName) presetAutoName.current = true;
    setCompatible((current) => ({
      ...current,
      name: current.name.trim() ? current.name : DEEPSEEK_PRESET.name,
      baseUrl: DEEPSEEK_PRESET.baseUrl,
      model: keepModel ? current.model : DEEPSEEK_PRESET.model,
      ...(clearKey ? { apiKey: '' } : {}),
    }));
    setStatus(null);
    if ((clearKey || !compatible.apiKey) && !(selectedSavedApi?.hasApiKey && isDeepSeekUrl(selectedSavedApi.baseUrl))) {
      queueMicrotask(() => apiKeyInput.current?.focus());
    }
  }

  function changeServerUrl(value: string) {
    setCompatible((current) => {
      const clearAutoName = presetAutoName.current && current.name === DEEPSEEK_PRESET.name && !isDeepSeekUrl(value);
      if (clearAutoName) presetAutoName.current = false;
      const nextOrigin = originOf(value);
      const boundOrigin = unsavedKeyOrigin.current;
      const clearKey = Boolean(current.apiKey && boundOrigin && nextOrigin !== boundOrigin);
      if (clearKey) unsavedKeyOrigin.current = '';
      return { ...current, baseUrl: value, ...(clearAutoName ? { name: '' } : {}), ...(clearKey ? { apiKey: '' } : {}) };
    });
  }

  async function test() {
    if (!kind) return;
    setBusy('test'); setStatus(null);
    try {
      const result = await request<TestResult>('/api/settings/provider/test', jsonOptions({ ...input(kind), targetLanguage: language }));
      setStatus(result.ok ? { tone: 'ok', message: { key: 'testPassed', parameters: { text: result.text } } } : { tone: 'error', message: { raw: result.error } });
    } catch (caught) { setStatus({ tone: 'error', message: uiError(caught) }); }
    finally { setBusy(null); }
  }
  async function save(removeKey = false) {
    if (!kind) return;
    setBusy('save'); setStatus(null);
    try {
      const next = await request<SettingsResponse>('/api/settings/provider', { ...jsonOptions(input(kind, removeKey)), method: 'PUT' });
      adopt(next); onChanged(); setModelsRefresh((value) => value + 1);
      setStatus(next.active.configured ? { tone: 'ok', message: { key: 'serviceSaved' } } : { tone: 'error', message: { key: 'providerIncomplete' } });
    } catch (caught) { setStatus({ tone: 'error', message: uiError(caught) }); }
    finally { setBusy(null); }
  }
  async function deleteSelectedApi() {
    if (!kind || !selectedSavedApi) return;
    setBusy('delete'); setStatus(null);
    try {
      const next = await request<SettingsResponse>(`/api/settings/apis/${encodeURIComponent(apiIdOf(kind))}`, { method: 'DELETE' });
      adopt(next); onChanged();
      setStatus({ tone: 'ok', message: { key: 'apiDeleted' } });
    } catch (caught) { setStatus({ tone: 'error', message: uiError(caught) }); }
    finally { setBusy(null); }
  }

  const hasKey = compatibleSelected ? Boolean(selectedSavedApi?.hasApiKey) : false;
  const deepSeekSelected = isDeepSeekUrl(compatible.baseUrl);
  const labelForSavedApi = (api: ApiSummary) => api.name.trim() || (savedApis.length > 1 && hostOf(api.baseUrl)) || t('compatibleTranslation');

  const keyField = (value: string, change: (value: string) => void, onBlur?: () => void) => <label className="field">
    <span>{t('fieldApiKey')}</span>
    <span className="field-row">
      <input ref={compatibleSelected ? apiKeyInput : undefined} type="password" autoComplete="off" spellCheck={false} value={value} placeholder={hasKey ? t('keySaved') : ''} onChange={(event) => change(event.target.value)} onBlur={onBlur} />
      {hasKey && <button type="button" className="text-button" disabled={!!busy} onClick={() => void save(true)}>{t('removeKey')}</button>}
    </span>
  </label>;
  const modelField = (value: string, change: (value: string) => void, options?: { placeholder?: string; canFetch?: boolean }) => <div className="field">
    <span className="field-label-row">
      <label htmlFor={`${id}-model`}>{t('fieldModel')}</label>
      {options?.canFetch && <button type="button" className="text-button" disabled={!server || loadingModels || !!busy} onClick={() => setModelsRefresh((count) => count + 1)}>
        {loadingModels && <LoaderCircle size={13} className="spin" />}{t('fetchModels')}
      </button>}
    </span>
    <input id={`${id}-model`} value={value} placeholder={options?.placeholder} list={`${id}-models`} autoComplete="off" spellCheck={false} onFocus={() => setModelsRefresh((count) => count + 1)} onChange={(event) => change(event.target.value)} />
    {options?.canFetch && models.length > 0 && <div className="model-chips">
      {models.slice(0, 12).map((name) => <button key={name} type="button" className={`chip-button ${value.trim() === name ? 'selected' : ''}`} onClick={() => change(name)}>{name}</button>)}
    </div>}
  </div>;
  const incomplete = !status && !!settings && !settings.active.configured && settings.active.kind === kind;
  const hintKey = kind ? (isCompatibleKind(kind) ? HINTS.compatible : HINTS[kind]) : undefined;

  const radioOption = (optionKind: string, label: string, detail?: string) => (
    <label key={optionKind} className={`service-option ${kind === optionKind ? 'selected' : ''}`}>
      <input type="radio" name={`${id}-service`} value={optionKind} checked={kind === optionKind} disabled={!settings} onChange={() => selectKind(optionKind)} />
      <span>{label}</span>
      {detail && <small className="service-option-detail">{detail}</small>}
      {settings?.active.kind === optionKind && <Check size={16} aria-label={t('serviceInUse')} />}
    </label>
  );

  return <form className="provider-settings" onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <div className="service-list" role="radiogroup" aria-label={t('ownProvider')}>
      {BUILTIN_BEFORE.map((option) => radioOption(option, t(SERVICE_NAMES[option])))}
      {savedApis.length === 0 && !draftApiId
        ? radioOption('compatible', t('compatibleTranslation'))
        : <>
            {savedApis.map((api) => radioOption(api.kind, labelForSavedApi(api), api.model || undefined))}
            {draftApiId && radioOption(kindForApi(draftApiId), compatible.name.trim() || t('newApi'))}
            {!draftApiId && savedApis.length < 20 && (
              <button type="button" className="service-add" disabled={!settings || !!busy} onClick={startNewApi}>
                <Plus size={16} aria-hidden="true" /><span>{t('addApi')}</span>
              </button>
            )}
          </>}
      {BUILTIN_AFTER.map((option) => radioOption(option, t(SERVICE_NAMES[option])))}
    </div>
    {kind && hintKey && <div className="service-fields">
      <p className="field-hint">{t(hintKey)}</p>
      {compatibleSelected && <>
        <div className="preset-row">
          <span className="preset-label">{t('quickPreset')}</span>
          <button type="button" className={`chip-button ${deepSeekSelected ? 'selected' : ''}`} onClick={applyDeepSeekPreset}>DeepSeek</button>
          <a className="preset-link" href={DEEPSEEK_PRESET.keysUrl} target="_blank" rel="noopener noreferrer">{t('deepseekApiKeys')} ↗</a>
        </div>
        <label className="field"><span>{t('fieldApiName')}</span><input value={compatible.name} placeholder={DEEPSEEK_PRESET.name} autoComplete="off" spellCheck={false} onChange={(event) => { presetAutoName.current = false; setCompatible({ ...compatible, name: event.target.value }); }} /></label>
        <label className="field"><span>{t('fieldServer')}</span><input type="url" value={compatible.baseUrl} placeholder={DEEPSEEK_PRESET.baseUrl} autoComplete="off" spellCheck={false} onChange={(event) => changeServerUrl(event.target.value)} /></label>
        {keyField(compatible.apiKey, (apiKey) => {
          unsavedKeyOrigin.current = apiKey.trim() ? originOf(compatible.baseUrl) : '';
          setCompatible((current) => ({ ...current, apiKey }));
        }, () => { if (compatible.apiKey.trim() && server) setModelsRefresh((count) => count + 1); })}
        {modelField(compatible.model, (model) => setCompatible({ ...compatible, model }), { placeholder: DEEPSEEK_PRESET.model, canFetch: true })}
      </>}
      {kind === 'codex' && modelField(codexModel, setCodexModel)}
      {kind === 'antigravity' && modelField(antigravityModel, setAntigravityModel)}
      <datalist id={`${id}-models`}>{models.map((name) => <option key={name} value={name} />)}</datalist>
    </div>}
    <div className="service-actions">
      {selectedSavedApi && <button type="button" className="text-button danger-text service-delete" disabled={!!busy} onClick={() => void deleteSelectedApi()}>{t('deleteApi')}</button>}
      {draftApiId && <button type="button" className="text-button service-delete" disabled={!!busy} onClick={() => selectKind(savedApis[0]?.kind ?? 'microsoft-free')}>{t('cancel')}</button>}
      <button type="button" className="button outline" disabled={!kind || !!busy} onClick={() => void test()}>{busy === 'test' && <LoaderCircle size={15} className="spin" />}{t('testService')}</button>
      <button type="submit" className="button primary" disabled={!kind || !!busy}>{busy === 'save' && <LoaderCircle size={15} className="spin" />}{t('saveService')}</button>
    </div>
    <p className={`service-status ${status?.tone ?? (incomplete ? 'error' : '')}`} role="status" aria-live="polite">{status ? showMessage(status.message, t) : incomplete ? t('providerIncomplete') : ''}</p>
  </form>;
}
