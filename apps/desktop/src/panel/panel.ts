// The menu-bar panel's page. It only draws the state the app sends and passes requests back
// through the bridge in preload.ts.
import type { PopoverState } from '../popover-state.ts';

interface Bridge {
  state(): Promise<PopoverState>;
  onState(listener: (state: PopoverState) => void): void;
  translateFiles(files: File[]): Promise<void>;
  chooseFiles(): Promise<void>;
  setLanguage(code: string): Promise<void>;
  chooseService(kind: string): Promise<void>;
  chooseModel(kind: string, model: string): Promise<void>;
  openDocuments(): Promise<void>;
  openJob(key: number): Promise<void>;
  clearFinished(): Promise<void>;
  quit(): Promise<void>;
  hide(): Promise<void>;
  setHeight(height: number): Promise<void>;
}
const oit = (window as unknown as { oit: Bridge }).oit;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const drop = $('drop'), jobs = $('jobs'), status = $('status');
const service = $<HTMLButtonElement>('service'), serviceMenu = $('service-menu');
const language = $<HTMLSelectElement>('language'), choose = $<HTMLButtonElement>('choose');
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
let current: PopoverState | undefined;
let dragging = 0;

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
};

function menuItem(label: string, detail: string, selected: boolean, onChoose: () => void, available = true) {
  const item = node('button', 'menu-item');
  item.type = 'button'; item.setAttribute('role', 'menuitemradio'); item.setAttribute('aria-checked', String(selected));
  item.disabled = !available;
  const check = node('span', 'menu-check'); if (selected) check.innerHTML = CHECK;
  const text = node('span', 'menu-label'); text.append(node('span', '', label));
  if (detail) text.append(node('small', '', detail));
  item.append(check, text);
  item.addEventListener('click', () => { closeServiceMenu(); if (!selected) onChoose(); });
  return item;
}
function closeServiceMenu() { serviceMenu.hidden = true; service.setAttribute('aria-expanded', 'false'); }
function renderServiceMenu(state: PopoverState) {
  const items: HTMLElement[] = [node('div', 'menu-heading', state.labels.service)];
  for (const option of state.services) items.push(menuItem(option.name, option.detail, option.active, () => void oit.chooseService(option.kind), option.available));
  if (state.models.length && state.service) {
    items.push(node('div', 'menu-heading', state.labels.model));
    for (const model of state.models) items.push(menuItem(model.name, '', model.active, () => void oit.chooseModel(state.service!.kind, model.name)));
  }
  serviceMenu.replaceChildren(...items);
}

function render(state: PopoverState) {
  const first = !current;
  current = state;
  const t = state.labels;
  document.documentElement.lang = /[一-鿿]/.test(t.appName) ? 'zh-CN' : 'en';
  $('title').textContent = t.appName;
  $('drop-title').textContent = dragging ? t.dropRelease : t.dropTitle;
  choose.textContent = t.chooseDocuments; choose.disabled = !state.ready;
  drop.classList.toggle('disabled', !state.ready);
  status.hidden = !state.status; status.textContent = state.status;

  service.disabled = !state.service;
  $('service-name').textContent = state.service?.name ?? state.status;
  $('service-model').textContent = state.service?.model ?? '';
  if (!serviceMenu.hidden) renderServiceMenu(state);
  if (!state.service) closeServiceMenu();

  $('language-label').textContent = t.translateInto;
  // The list is built once, so an open dropdown survives progress updates.
  if (first || language.options.length !== state.languages.length) {
    language.replaceChildren(...state.languages.map(option => { const element = node('option', '', option.label); element.value = option.code; return element; }));
  }
  if (document.activeElement !== language) language.value = state.targetLanguage;

  jobs.hidden = !state.jobs.length;
  jobs.replaceChildren(...state.jobs.map(job => {
    const row = node('div', `job ${job.status}`);
    row.append(node('span', 'job-name', job.name), node('span', 'job-text', job.status === 'done' ? t.open : job.text));
    if (job.error) row.append(node('span', 'job-error', job.error));
    if (job.status === 'uploading' || job.status === 'translating') {
      // While the total is not known yet (uploading, or a PDF still being read) the bar keeps moving.
      const bar = node('span', `job-bar ${job.progress === null ? 'indeterminate' : ''}`);
      const fill = node('span'); if (job.progress !== null) fill.style.width = `${Math.round(job.progress * 100)}%`;
      bar.append(fill); row.append(bar);
    }
    if (job.status === 'done') { row.tabIndex = 0; row.setAttribute('role', 'button'); row.addEventListener('click', () => void oit.openJob(job.key)); }
    return row;
  }));
  if (state.jobs.some(job => job.status === 'done' || job.status === 'failed')) {
    const clear = node('button', 'clear', t.clearFinished); clear.type = 'button';
    clear.addEventListener('click', () => void oit.clearFinished());
    jobs.append(clear);
  }
  $('documents').textContent = t.openDocuments; ($('documents') as HTMLButtonElement).disabled = !state.ready;
  $('quit').textContent = t.quit;
}

// Files can be dropped anywhere on the panel; the drop area lights up while they are over it.
const setDragging = (next: number) => {
  dragging = Math.max(0, next);
  drop.classList.toggle('dragging', dragging > 0);
  if (current) $('drop-title').textContent = dragging ? current.labels.dropRelease : current.labels.dropTitle;
};
document.addEventListener('dragenter', event => { event.preventDefault(); setDragging(dragging + 1); });
document.addEventListener('dragover', event => { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = current?.ready ? 'copy' : 'none'; });
document.addEventListener('dragleave', () => setDragging(dragging - 1));
document.addEventListener('drop', event => {
  event.preventDefault(); setDragging(0);
  const files = [...(event.dataTransfer?.files ?? [])];
  if (files.length && current?.ready) void oit.translateFiles(files);
});

choose.addEventListener('click', () => void oit.chooseFiles());
service.addEventListener('click', () => {
  if (!current?.service) return;
  if (serviceMenu.hidden) { renderServiceMenu(current); serviceMenu.hidden = false; service.setAttribute('aria-expanded', 'true'); }
  else closeServiceMenu();
});
language.addEventListener('change', () => void oit.setLanguage(language.value));
$('documents').addEventListener('click', () => void oit.openDocuments());
$('quit').addEventListener('click', () => void oit.quit());
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  if (!serviceMenu.hidden) closeServiceMenu(); else void oit.hide();
});

// Reopening the panel must not show a focus ring on whatever was clicked last time.
window.addEventListener('blur', () => { (document.activeElement as HTMLElement | null)?.blur(); });

// The window is sized to the panel, so it grows with the file list and the service menu.
new ResizeObserver(() => void oit.setHeight(Math.ceil($('panel').getBoundingClientRect().height))).observe($('panel'));
oit.onState(render);
void oit.state().then(render);
