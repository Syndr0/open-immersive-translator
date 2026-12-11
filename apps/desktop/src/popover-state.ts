import { jobErrorText, jobStatusText, type MenuState } from './menu.ts';
import { LANGUAGES } from './strings.ts';

/** Everything the menu-bar panel shows, as plain data sent to its page. */
export interface PopoverState {
  labels: {
    appName: string; dropTitle: string; dropRelease: string; chooseDocuments: string;
    translateInto: string; service: string; model: string; openDocuments: string; quit: string; open: string; clearFinished: string;
  };
  ready: boolean;
  /** Shown instead of the service while it starts or is unreachable. */
  status: string;
  service?: { kind: string; name: string; model: string };
  /** Every service; `detail` is the model, or "not configured" for one that is not `available`. */
  services: Array<{ kind: string; name: string; detail: string; active: boolean; available: boolean }>;
  models: Array<{ name: string; active: boolean }>;
  targetLanguage: string;
  languages: Array<{ code: string; label: string }>;
  jobs: Array<{ key: number; name: string; status: string; text: string; progress: number | null; error?: string }>;
}

export function popoverState(state: MenuState): PopoverState {
  const t = state.strings;
  const name = (service: { kind: string; name?: string }) => service.name || t.services[service.kind] || (service.kind.startsWith('compatible:') ? t.services.compatible : service.kind);
  const active = state.choices?.active;
  return {
    labels: {
      appName: t.appName, dropTitle: t.dropTitle, dropRelease: t.dropRelease, chooseDocuments: t.chooseDocuments,
      translateInto: t.translateInto, service: t.service, model: t.model, openDocuments: t.openDocuments, quit: t.quit,
      open: t.openLabel, clearFinished: t.clearFinished,
    },
    ready: state.ready,
    status: state.ready ? '' : state.starting ? t.starting : t.offline,
    ...(state.ready && active ? { service: { kind: active.kind, name: name(active), model: active.model ?? '' } } : {}),
    services: (state.choices?.services ?? []).map(service => ({
      kind: service.kind, name: name(service), detail: service.configured ? service.model : t.notConfigured,
      active: active?.kind === service.kind, available: service.configured,
    })),
    models: state.choices && state.choices.models.length > 1 ? state.choices.models.map(model => ({ name: model, active: active?.model === model })) : [],
    targetLanguage: state.targetLanguage,
    languages: LANGUAGES.map(([code, label]) => ({ code, label })),
    jobs: state.jobs.map(job => ({
      key: job.key, name: job.name, status: job.status, text: jobStatusText(job, t),
      progress: job.status === 'done' ? 1 : job.progress ?? (job.total ? job.completed / job.total : null),
      ...(job.status === 'failed' ? { error: jobErrorText(job.error, t) } : {}),
    })),
  };
}
