import type { MenuItemConstructorOptions } from 'electron';
import type { ServiceChoices } from './api.ts';
import type { Job } from './queue.ts';
import { LANGUAGES, type Strings } from './strings.ts';

export interface MenuState {
  strings: Strings;
  ready: boolean;
  starting: boolean;
  choices?: ServiceChoices;
  targetLanguage: string;
  jobs: readonly Job[];
}

export interface MenuActions {
  translateFiles(): void;
  setLanguage(code: string): void;
  chooseService(kind: string): void;
  chooseModel(kind: string, model: string): void;
  openDocuments(): void;
  openJob(job: Job): void;
  clearFinished(): void;
  quit(): void;
}

export const jobStatusText = (job: Job, t: Strings) => job.status === 'waiting' ? t.waiting : job.status === 'uploading' ? t.uploading
  : job.status === 'translating' ? t.translating(job.completed, job.total)
  : job.status === 'done' ? t.done : t.failed;
export const jobErrorText = (error: string | undefined, t: Strings) => error === 'unsupported' ? t.unsupported : error === 'too-large' ? t.tooLarge : error ?? '';
const jobLabel = (job: Job, t: Strings) => `${job.name}  ${jobStatusText(job, t)}`;

/** The menu under the menu-bar icon, built from plain state so it can be tested without Electron. */
export function trayMenu(state: MenuState, actions: MenuActions): MenuItemConstructorOptions[] {
  const t = state.strings;
  const name = (service: { kind: string; name?: string }) => service.name || t.services[service.kind] || (service.kind.startsWith('compatible:') ? t.services.compatible : service.kind);
  const active = state.choices?.active;
  const status: MenuItemConstructorOptions = state.ready && active
    ? { label: `${name(active)}${active.model ? `  ${active.model}` : ''}`, enabled: false }
    : { label: state.starting ? t.starting : t.offline, enabled: false };

  const items: MenuItemConstructorOptions[] = [
    status,
    { type: 'separator' },
    { label: t.translateFile, accelerator: 'CommandOrControl+O', enabled: state.ready, click: () => actions.translateFiles() },
    { label: t.dropHint, enabled: false },
  ];

  if (state.jobs.length) {
    items.push({ type: 'separator' });
    for (const job of state.jobs) {
      items.push(job.status === 'done' && job.documentId
        ? { label: jobLabel(job, t), click: () => actions.openJob(job) }
        : { label: jobLabel(job, t), enabled: false, ...(job.error && job.status === 'failed' ? { toolTip: job.error } : {}) });
    }
    if (state.jobs.some(job => job.status === 'done' || job.status === 'failed')) items.push({ label: t.clearFinished, click: () => actions.clearFinished() });
  }

  items.push(
    { type: 'separator' },
    { label: t.translateInto, submenu: LANGUAGES.map(([code, label]) => ({ label, type: 'radio' as const, checked: state.targetLanguage === code, click: () => actions.setLanguage(code) })) },
    {
      label: t.service, enabled: !!state.choices,
      submenu: (state.choices?.services ?? []).map(service => ({
        label: name(service), sublabel: (service.configured ? service.model : t.notConfigured) || undefined, type: 'radio' as const,
        enabled: service.configured, checked: active?.kind === service.kind,
        click: () => { if (active?.kind !== service.kind) actions.chooseService(service.kind); },
      })),
    },
    {
      label: t.model, enabled: !!state.choices,
      submenu: state.choices && state.choices.models.length > 1 && active
        ? state.choices.models.map(model => ({ label: model, type: 'radio' as const, checked: active.model === model, click: () => { if (active.model !== model) actions.chooseModel(active.kind, model); } }))
        : [{ label: active?.model || t.noOtherModels, enabled: false }],
    },
    { type: 'separator' },
    { label: t.openDocuments, enabled: state.ready, click: () => actions.openDocuments() },
    { type: 'separator' },
    { label: t.quit, accelerator: 'CommandOrControl+Q', click: () => actions.quit() },
  );
  return items;
}

/** The menu-bar title beside the icon: overall progress while files translate, else nothing. */
export const trayTitle = (progress: number | undefined) => progress === undefined ? '' : ` ${Math.round(progress * 100)}%`;
