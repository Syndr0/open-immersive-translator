import { useState } from 'react';
import { Check, ChevronsUpDown, LoaderCircle, Settings } from 'lucide-react';
import { type Health, jsonOptions, request } from './api';
import { type UiMessage, showMessage, uiError, useI18n } from './i18n';
import { Menu } from './menu';
import { SERVICE_NAMES } from './service-names';

interface Choices {
  active: Health['provider'];
  services: Array<{ kind: string; name?: string; model: string; configured: boolean }>;
  models: string[];
}

const displayModelName = (model: string) => model.replace(/-(?:low|medium|high|xhigh)$/i, '');

/**
 * The sidebar's translation service. It opens a menu to switch between services that
 * are set up and the models the active one lists; the others are shown as not configured.
 * Full setup is in Translation settings.
 */
export function ProviderMenu({ health, loading, onChanged, onSettings }: {
  health: Health | null; loading: boolean; onChanged: () => void; onSettings: () => void;
}) {
  const { t } = useI18n();
  const [choices, setChoices] = useState<Choices | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<UiMessage>('');
  const name = (service: { kind: string; name?: string }) =>
    service.name || (SERVICE_NAMES[service.kind] ? t(SERVICE_NAMES[service.kind]) : service.kind.startsWith('compatible:') ? t('compatibleTranslation') : service.kind);

  async function load() {
    setError('');
    try {
      const next = await request<Choices>('/api/settings/services');
      setChoices(next);
      if (
        !health ||
        next.active.kind !== health.provider.kind ||
        next.active.model !== health.provider.model ||
        next.active.name !== health.provider.name ||
        next.active.configured !== health.provider.configured
      ) onChanged();
    } catch (caught) { setChoices(null); setError(uiError(caught)); }
  }
  async function choose(close: () => void, kind: string, model?: string) {
    setPending(model === undefined ? `s:${kind}` : `m:${model}`); setError('');
    try {
      setChoices(await request<Choices>('/api/settings/provider/active', { ...jsonOptions(model === undefined ? { kind } : { kind, model }), method: 'PUT' }));
      onChanged(); close();
    } catch (caught) { setError(uiError(caught)); }
    finally { setPending(null); }
  }

  const active = choices?.active ?? health?.provider;
  const item = (key: string, selected: boolean, label: string, detail: string, onClick: () => void, available = true) =>
    <button key={key} type="button" role="menuitemradio" aria-checked={selected} className="menu-item" disabled={!available || !!pending} onClick={onClick}>
      <span className="menu-check">{pending === key ? <LoaderCircle className="spin" size={15} /> : selected && <Check size={15} />}</span>
      <span className="menu-label"><span>{label}</span>{detail && <small>{detail}</small>}</span>
    </button>;

  return <Menu className="provider-switch" buttonClassName="provider-card" label={t('switchService')} title={t('switchService')} onOpen={() => void load()}
    button={() => <>
      <ChevronsUpDown size={20} strokeWidth={2.6} aria-hidden="true" />
      <span><strong>{loading ? t('connecting') : !health ? t('serverOffline') : name(health.provider)}</strong>{health?.provider.model && <small>{displayModelName(health.provider.model)}</small>}</span>
    </>}>
    {(close) => <>
      {!choices && !error && <div className="menu-loading"><LoaderCircle className="spin" size={16} /></div>}
      {choices && <>
        <div className="menu-heading">{t('serviceHeading')}</div>
        {choices.services.map(service => item(`s:${service.kind}`, active?.kind === service.kind, name(service), service.configured ? displayModelName(service.model) : t('notConfigured'),
          () => active?.kind === service.kind ? close() : void choose(close, service.kind), service.configured))}
        {choices.models.length > 1 && active && <>
          <div className="menu-heading">{t('modelHeading')}</div>
          {choices.models.map(model => item(`m:${model}`, active.model === model, displayModelName(model), '', () => active.model === model ? close() : void choose(close, active.kind, model)))}
        </>}
      </>}
      {error && <p className="menu-error" role="alert">{showMessage(error, t)}</p>}
      <div className="menu-separator" role="separator" />
      <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); onSettings(); }}>
        <span className="menu-check"><Settings size={15} /></span><span className="menu-label"><span>{t('translationSettings')}</span></span>
      </button>
    </>}
  </Menu>;
}
