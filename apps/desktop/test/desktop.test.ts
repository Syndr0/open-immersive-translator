import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MenuItemConstructorOptions } from 'electron';
import type { JobStatus, LocalApi, ServiceChoices } from '../src/api.ts';
import { trayMenu, trayTitle, type MenuActions } from '../src/menu.ts';
import { popoverState } from '../src/popover-state.ts';
import { TranslationQueue, type Job } from '../src/queue.ts';
import { ensureService } from '../src/service.ts';
import { stringsFor } from '../src/strings.ts';

/** A local service stand-in: each translation reports progress in two polls, then finishes. */
function fakeApi(outcome: (name: string) => JobStatus['status'] = () => 'completed') {
  const calls: string[] = [];
  const polls = new Map<string, number>();
  const names = new Map<string, string>();
  const api = {
    async upload(name: string, bytes: Uint8Array) { calls.push(`upload ${name} ${bytes.length}`); names.set(`doc-${name}`, name); return { document: { id: `doc-${name}`, name } }; },
    async translate(id: string, language: string) { calls.push(`translate ${id} ${language}`); return { jobId: `job-${id}` }; },
    async job(jobId: string): Promise<JobStatus> {
      const count = (polls.get(jobId) ?? 0) + 1; polls.set(jobId, count);
      if (count < 2) return { status: 'running', completed: 1, total: 4 };
      const status = outcome(names.get(jobId.slice(4)) ?? '');
      return { status, completed: status === 'completed' ? 4 : 2, total: 4, ...(status === 'failed' ? { error: 'The provider refused the request.' } : {}) };
    },
  };
  return { api: api as unknown as LocalApi, calls };
}
const files = (sizes: Record<string, number> = {}) => ({
  size: async (path: string) => sizes[path] ?? 10,
  read: async (path: string) => new Uint8Array(sizes[path] ?? 10),
});
const settle = (queue: TranslationQueue) => new Promise<void>(resolve => { const check = () => queue.active ? setTimeout(check, 5) : resolve(); check(); });

test('dropped files are uploaded, translated, and reported when done', async () => {
  const { api, calls } = fakeApi();
  const finished: Job[] = [];
  let changes = 0;
  const queue = new TranslationQueue(api, files(), { changed: () => changes++, finished: job => finished.push(job) }, 1, 1);
  queue.add(['/papers/a.pdf', '/notes/b.md'], 'ja');
  assert.equal(queue.progress, 0);
  await settle(queue);
  assert.deepEqual(calls, ['upload a.pdf 10', 'translate doc-a.pdf ja', 'upload b.md 10', 'translate doc-b.md ja']);
  assert.deepEqual(finished.map(job => [job.name, job.status, job.documentId, job.completed, job.total]), [['a.pdf', 'done', 'doc-a.pdf', 4, 4], ['b.md', 'done', 'doc-b.md', 4, 4]]);
  assert.ok(changes > 4);
  assert.equal(queue.progress, undefined);
  queue.clearFinished();
  assert.equal(queue.jobs.length, 0);
});

test('a few files translate at once; the rest wait, and say so, until a slot is free', async () => {
  const { api, calls } = fakeApi();
  const queue = new TranslationQueue(api, files(), { changed() {}, finished() {} }, 1, 2);
  const [a, b, c] = queue.add(['/a.pdf', '/b.pdf', '/c.pdf'], 'ja');
  assert.deepEqual([a!.status, b!.status, c!.status], ['uploading', 'uploading', 'waiting']);
  assert.equal(stringsFor('en').waiting, 'Waiting');
  assert.equal(popoverState({ strings: stringsFor('zh'), ready: true, starting: false, targetLanguage: 'ja', jobs: [c!] }).jobs[0]!.text, '等待中');
  await settle(queue);
  // The first two files start together; the third only once one of them is done.
  assert.deepEqual(calls.slice(0, 2), ['upload a.pdf 10', 'upload b.pdf 10']);
  assert.ok(calls.indexOf('upload c.pdf 10') > calls.indexOf('translate doc-a.pdf ja'));
  assert.deepEqual(queue.jobs.map(job => job.status), ['done', 'done', 'done']);
});

test('progress never goes back: not when a file finishes, nor when a document\'s estimated size grows', async () => {
  const statuses: JobStatus[] = [
    { status: 'running', completed: 6, total: 10, progress: 0.6 },
    // More pages were read, so the estimate grew; the service keeps its progress where it was.
    { status: 'running', completed: 7, total: 40, progress: 0.6 },
    { status: 'running', completed: 30, total: 40, progress: 0.75 },
    { status: 'completed', completed: 40, total: 40, progress: 1 },
  ];
  let poll = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const api = {
    async upload(name: string) { if (name === 'slow.pdf') await gate; return { document: { id: name, name } }; },
    async translate(id: string) { return { jobId: id }; },
    // Only paper.pdf reads the scripted statuses; the other two finish at their first check.
    async job(id: string): Promise<JobStatus> { return id === 'paper.pdf' ? statuses[Math.min(poll++, statuses.length - 1)]! : { status: 'completed', completed: 1, total: 1, progress: 1 }; },
  } as unknown as LocalApi;
  const seen: number[] = [];
  const titles: number[] = [];
  let queue!: TranslationQueue;
  queue = new TranslationQueue(api, files(), { changed: () => { const job = queue.jobs.find(item => item.name === 'paper.pdf'); if (job?.progress !== undefined) seen.push(job.progress); if (queue.progress !== undefined) titles.push(queue.progress); }, finished() {} }, 1, 3);
  queue.add(['/quick.md', '/paper.pdf', '/slow.pdf'], 'ja');
  await new Promise(resolve => setTimeout(resolve, 40));
  release();
  await settle(queue);
  assert.deepEqual(seen.filter((value, index) => value !== seen[index - 1]), [0.6, 0.75, 1]);
  assert.ok(titles.every((value, index) => index === 0 || value >= titles[index - 1]!), `menu-bar progress only rises: ${titles.join(', ')}`);
});

test('unsupported, oversized and failing files are reported without stopping the others', async () => {
  const { api, calls } = fakeApi(name => name === 'bad.pdf' ? 'failed' : 'completed');
  const finished: Job[] = [];
  const queue = new TranslationQueue(api, files({ '/big.pdf': 151 * 1024 * 1024 }), { changed() {}, finished: job => finished.push(job) }, 1);
  queue.add(['/photo.png', '/big.pdf', '/bad.pdf', '/good.txt', '/textbook.epub'], 'zh-Hans');
  await settle(queue);
  assert.deepEqual(finished.map(job => [job.name, job.status, job.error]), [
    ['photo.png', 'failed', 'unsupported'], ['big.pdf', 'failed', 'too-large'],
    ['bad.pdf', 'failed', 'The provider refused the request.'], ['good.txt', 'done', undefined],
    ['textbook.epub', 'done', undefined],
  ]);
  assert.ok(!calls.some(call => call.includes('photo.png') || call.includes('big.pdf')), 'nothing is sent for files that cannot be translated');
});

const choices: ServiceChoices = {
  active: { kind: 'compatible', model: 'deepseek-flash', configured: true },
  services: [{ kind: 'microsoft-free', model: '', configured: true }, { kind: 'codex', model: '', configured: false }, { kind: 'compatible', model: 'deepseek-flash', configured: true }],
  models: ['deepseek-v4-pro', 'deepseek-flash'],
};
function menuWith(overrides: Partial<Parameters<typeof trayMenu>[0]> = {}) {
  const called: string[] = [];
  const actions = new Proxy({}, { get: (_target, name) => (...args: unknown[]) => called.push(`${String(name)} ${args.map(arg => typeof arg === 'object' ? (arg as Job).name : arg).join(' ')}`.trim()) }) as MenuActions;
  const items = trayMenu({ strings: stringsFor('en'), ready: true, starting: false, choices, targetLanguage: 'zh-Hans', jobs: [], ...overrides }, actions);
  const find = (label: string) => items.find(item => item.label === label)!;
  const sub = (label: string) => find(label).submenu as MenuItemConstructorOptions[];
  const click = (item: MenuItemConstructorOptions) => (item.click as () => void)();
  return { items, find, sub, click, called };
}

test('the menu-bar menu offers translation, the target language, and the services and models that are set up', () => {
  const { items, find, sub, click, called } = menuWith();
  assert.equal(items[0]!.label, 'OpenAI-compatible API  deepseek-flash');
  assert.equal(items[0]!.enabled, false);
  assert.equal(find('Translate a File…').enabled, true);
  assert.equal(find('Or drop files on this icon').enabled, false);
  assert.deepEqual(sub('Translate Into').filter(item => item.checked).map(item => item.label), ['简体中文']);
  // An unconfigured service is marked as not configured and cannot be chosen.
  assert.deepEqual(sub('Service').map(item => [item.label, item.sublabel, item.checked, item.enabled]), [
    ['Microsoft Translator (free)', undefined, false, true],
    ['Codex CLI', 'Not configured', false, false],
    ['OpenAI-compatible API', 'deepseek-flash', true, true],
  ]);
  assert.deepEqual(sub('Model').map(item => [item.label, item.checked]), [['deepseek-v4-pro', false], ['deepseek-flash', true]]);
  click(sub('Service')[0]!); click(sub('Model')[0]!); click(sub('Translate Into')[3]!); click(find('Translate a File…'));
  // Choosing what is already active does nothing.
  click(sub('Model')[1]!);
  assert.deepEqual(called, ['chooseService microsoft-free', 'chooseModel compatible deepseek-v4-pro', 'setLanguage ja', 'translateFiles']);
  assert.ok(!JSON.stringify(items.map(item => item.label)).includes('·'), 'no middle dots in labels');
});

test('the menu shows progress, lets finished files open, and waits for the service', () => {
  const jobs: Job[] = [
    { key: 1, name: 'paper.pdf', status: 'translating', completed: 3, total: 10, targetLanguage: 'zh-Hans' },
    { key: 2, name: 'notes.md', status: 'done', completed: 5, total: 5, documentId: 'd2', targetLanguage: 'zh-Hans' },
    { key: 3, name: 'broken.pdf', status: 'failed', completed: 0, total: 0, targetLanguage: 'zh-Hans', error: 'unsupported' },
  ];
  const { find, click, called } = menuWith({ jobs });
  assert.equal(find('paper.pdf  Translating 3/10').enabled, false);
  click(find('notes.md  Done'));
  click(find('Clear Finished'));
  assert.deepEqual(called, ['openJob notes.md', 'clearFinished']);
  assert.equal(trayTitle(0.3), ' 30%');
  assert.equal(trayTitle(undefined), '');

  const waiting = menuWith({ ready: false, starting: true, choices: undefined });
  assert.equal(waiting.items[0]!.label, 'Starting the local service…');
  assert.equal(waiting.find('Translate a File…').enabled, false);
  assert.equal(waiting.find('Service').enabled, false);
  assert.equal(menuWith({ choices: undefined, strings: stringsFor('zh'), ready: false }).items[0]!.label, '本地服务未运行');
});

test('the app uses a running service, or starts this repository\'s API and waits for it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oit-desktop-'));
  try {
    const spawned: Array<{ command: string; args: readonly string[]; cwd?: string; port?: string }> = [];
    const spawner = ((command: string, args: readonly string[], options: { cwd?: string; env?: NodeJS.ProcessEnv }) => {
      spawned.push({ command, args, cwd: options.cwd, port: options.env?.PORT });
      return Object.assign(new EventEmitter(), { kill() {} });
    }) as unknown as NonNullable<Parameters<typeof ensureService>[0]['spawner']>;
    const base = { repoRoot: '/repo', port: 8787, logFile: join(dir, 'api.log'), spawner, timeoutMs: 2_000, environment: () => ({ env: { PATH: '/login/bin' }, node: '/login/node' }) };

    const running = { healthy: async () => true } as unknown as LocalApi;
    assert.equal(await ensureService({ ...base, api: running }), undefined);
    assert.equal(spawned.length, 0, 'a running service is reused');

    let checks = 0;
    const starts = { healthy: async () => ++checks > 2 } as unknown as LocalApi;
    const child = await ensureService({ ...base, api: starts });
    assert.ok(child);
    assert.deepEqual(spawned, [{ command: '/login/node', args: ['--import', 'tsx', 'src/index.ts'], cwd: '/repo/services/api', port: '8787' }]);

    const exits = ((command: string) => { const child = Object.assign(new EventEmitter(), { kill() {} }); setTimeout(() => child.emit('exit', 1), 5); return child; }) as unknown as typeof spawner;
    await assert.rejects(ensureService({ ...base, spawner: exits, api: { healthy: async () => false } as unknown as LocalApi }), /exited with code 1/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('the menu-bar panel gets its labels, the services and models, and each file\'s progress as plain data', () => {
  const jobs: Job[] = [
    { key: 1, name: 'paper.pdf', status: 'translating', completed: 3, total: 12, targetLanguage: 'zh-Hans' },
    { key: 2, name: 'notes.md', status: 'done', completed: 5, total: 5, documentId: 'd2', targetLanguage: 'zh-Hans' },
    { key: 3, name: 'photo.png', status: 'failed', completed: 0, total: 0, targetLanguage: 'zh-Hans', error: 'unsupported' },
  ];
  const state = popoverState({ strings: stringsFor('zh'), ready: true, starting: false, choices, targetLanguage: 'ja', jobs });
  assert.equal(state.labels.dropTitle, '将文档拖放到这里');
  assert.equal(state.labels.chooseDocuments, '选择文档');
  assert.deepEqual(state.service, { kind: 'compatible', name: 'OpenAI 兼容接口', model: 'deepseek-flash' });
  assert.deepEqual(state.services.map(item => [item.name, item.detail, item.active, item.available]), [
    ['微软翻译（免费）', '', false, true], ['Codex CLI', '未配置', false, false], ['OpenAI 兼容接口', 'deepseek-flash', true, true],
  ]);
  assert.deepEqual(state.models, [{ name: 'deepseek-v4-pro', active: false }, { name: 'deepseek-flash', active: true }]);
  assert.equal(state.targetLanguage, 'ja');
  assert.equal(state.languages.length, 12);
  assert.deepEqual(state.jobs.map(job => [job.name, job.text, job.progress, job.error]), [
    ['paper.pdf', '翻译中 3/12', 0.25, undefined], ['notes.md', '已完成', 1, undefined], ['photo.png', '失败', null, '请选择 PDF、EPUB、DOCX、Markdown、TXT 或 HTML 文件。'],
  ]);
  assert.equal(state.status, '');
  // While the service starts there is no service to show, only the status.
  const waiting = popoverState({ strings: stringsFor('en'), ready: false, starting: true, targetLanguage: 'zh-Hans', jobs: [] });
  assert.equal(waiting.service, undefined);
  assert.equal(waiting.status, 'Starting the local service…');
  assert.deepEqual(waiting.services, []);
  assert.ok(!JSON.stringify(state).includes('·'), 'no middle dots');
});
