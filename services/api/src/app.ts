import express from 'express';
import cors from 'cors';
import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { MemoryCache, TranslationBroker, assembleTranslation, blockContexts, documentContext, exportFilename, glossarySample, isPendingFormula, isTranslatable, protect, restore, titleContext, translationSegments, type Provider, type TranslationJob, type TranslationResponse } from '@oit/core';
import { ClientError } from './errors.ts';
import type { SourceDocument } from '@oit/core';
import type { ParsedDocument } from './parser.ts';
import { Store, assetMimeType } from './store.ts';
import { parseDocument, parserKey, sourceHash } from './parser.ts';
import { MineruService } from './mineru.ts';
import { providerFromEnv } from './provider.ts';
import { exportDocument } from './export.ts';
import { inferAssetWidthPt } from './image-size.ts';
import katex from 'katex';
import { CLI_KINDS, PROVIDER_KINDS, SettingsFile, compatibleKind, currentKind, forWebsites, isCompatibleKind, listModels, mergeProviderSettings, modelOf, providerInput, publicProviderSettings, removeCompatibleApi, serviceDisplayName, serviceSwitch, settingsFromEnv, settingsToEnv, type ProviderSettings } from './settings.ts';

const language = z.string().trim().min(2).max(60).regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/, 'Use a language tag such as en, zh-Hans or auto');
const requestSchema = z.object({
  segments: z.array(z.object({ id: z.string().min(1).max(200), text: z.string().max(100_000) })).min(1).max(100),
  targetLanguage: language, sourceLanguage: language.optional(),
});
const translationSchema = z.object({ targetLanguage: language, sourceLanguage: language.optional() });
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const version = (JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as { version: string }).version;
const MAX_JOBS = 1000;
/** How often a translation waiting for more pages of a PDF checks for them. */
const PAGE_WAIT_MS = 150;

/**
 * Blocks a document still being read is expected to have on the pages not read yet,
 * from the blocks per page so far. A translation that starts while a PDF is read
 * counts them, so its progress does not near 100% after the first pages.
 */
export function unreadEstimate(document: SourceDocument): number {
  if (!document.parsing) return 0;
  const { pages, total } = document.parsing;
  return Math.round(document.blocks.filter(isTranslatable).length * Math.max(0, total - pages) / Math.max(1, pages));
}
/** Moves `progress` forward only, and keeps it short of 1 until the job completes. */
function advance(job: TranslationJob): void {
  job.progress = Math.max(job.progress ?? 0, job.total ? Math.min(0.99, job.completed / job.total) : 0);
}

export async function createApp(options: { dataDir?: string; provider?: Provider; env?: NodeJS.ProcessEnv } = {}) {
  const env = options.env || process.env;
  const store = new Store(options.dataDir || resolve(repoRoot, env.DATA_DIR || '.data'));
  await store.initialize();
  const mineru = new MineruService(env, repoRoot, resolve(store.directory, 'mineru'));
  mineru.warm();
  // The service chosen in the app wins over the environment and can change while running.
  const settingsFile = new SettingsFile(store.directory);
  let saved = options.provider ? undefined : await settingsFile.load();
  let provider = options.provider || providerFromEnv(env);
  if (saved) {
    try { provider = providerFromEnv(settingsToEnv(saved, env)); }
    catch { saved = undefined; }
  }
  let broker = new TranslationBroker(provider, store);
  const providerSettings = (): ProviderSettings => saved ?? settingsFromEnv(env);
  let activeKind = saved?.kind ?? provider.kind;
  let activeWebsiteKind = forWebsites(activeKind) ? activeKind : (saved?.websiteKind ?? 'microsoft-free');
  // Websites never go to a CLI: they share the documents' service when it suits them,
  // and otherwise use the last other service chosen. Hosted OpenAI-compatible services
  // (such as DeepSeek) get the lean streaming website mode to minimize tokens and latency.
  const websiteProviderFor = (documents: Provider, docKind: string): { provider: Provider; kind: string } => {
    if (options.provider && documents === options.provider) return { provider: documents, kind: docKind };
    const settings = providerSettings();
    if (forWebsites(docKind)) {
      if (!isCompatibleKind(docKind)) return { provider: documents, kind: docKind };
      try { return { provider: providerFromEnv(settingsToEnv(settings, env, docKind), { mode: 'website' }), kind: docKind }; }
      catch { return { provider: documents, kind: docKind }; }
    }
    try { return { provider: providerFromEnv(settingsToEnv(settings, env, settings.websiteKind), { mode: 'website' }), kind: settings.websiteKind }; }
    catch { return { provider: providerFromEnv({ ...env, TRANSLATION_PROVIDER: 'microsoft-free' }), kind: 'microsoft-free' }; }
  };
  let websiteResolved = websiteProviderFor(provider, activeKind);
  let websiteProvider = websiteResolved.provider;
  activeWebsiteKind = websiteResolved.kind;
  let websiteBroker = websiteProvider === provider ? broker : new TranslationBroker(websiteProvider, store);
  const useProvider = (next: Provider, docKind: string) => {
    provider = next; broker = new TranslationBroker(provider, store);
    activeKind = docKind;
    websiteResolved = websiteProviderFor(provider, docKind);
    websiteProvider = websiteResolved.provider;
    activeWebsiteKind = websiteResolved.kind;
    websiteBroker = websiteProvider === provider ? broker : new TranslationBroker(websiteProvider, store);
  };
  const describe = (value: Provider, kind: string) => {
    const name = serviceDisplayName(providerSettings(), kind);
    return { kind, ...(name ? { name } : {}), model: value.model, configured: value.configured };
  };
  const settingsView = () => ({
    active: describe(provider, activeKind), website: describe(websiteProvider, activeWebsiteKind),
    source: saved ? 'saved' : 'environment', provider: publicProviderSettings(providerSettings()),
  });
  const jobs = new Map<string, TranslationJob>();
  const controllers = new Map<string, AbortController>();
  const jobWaiters = new Map<string, Set<() => void>>();
  const notifyJob = (id: string) => {
    const waiters = jobWaiters.get(id);
    if (!waiters) return;
    jobWaiters.delete(id);
    for (const wake of waiters) wake();
  };
  const generations = new Map<string, number>();
  const activeTranslations = new Map<string, AbortController>();
  // PDFs still being read in the background, by document, so a delete or shutdown stops them.
  const parsing = new Map<string, AbortController>();
  const parsingDocuments = new Set<AbortController>();
  const app = express();
  app.disable('x-powered-by');
  app.use((request, response, next) => {
    const hostname = request.hostname;
    if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(hostname)) { response.status(403).json({ error: 'Only loopback hostnames are allowed' }); return; }
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });
  const appPort = env.PORT || '8787';
  app.use(cors({ origin(origin, callback) {
    if (!origin || /^chrome-extension:\/\/[a-p]{32}$/.test(origin) || ['http://localhost:5173', 'http://127.0.0.1:5173', `http://localhost:${appPort}`, `http://127.0.0.1:${appPort}`].includes(origin)) callback(null, true);
    else callback(Object.assign(new Error('Origin is not allowed'), { status: 403 }));
  }, exposedHeaders: ['Content-Disposition'] }));
  app.use(express.json({ limit: '2mb' }));

  // Finished jobs are kept for status polling, then evicted oldest-first.
  function track(job: TranslationJob, controller: AbortController) {
    if (jobs.size >= MAX_JOBS) for (const id of jobs.keys()) { if (!controllers.has(id)) jobs.delete(id); if (jobs.size < MAX_JOBS * .9) break; }
    if (jobs.size >= MAX_JOBS) return false;
    jobs.set(job.id, job); controllers.set(job.id, controller);
    return true;
  }

  app.get('/api/health', (_request, response) => response.json({ ok: true, version, provider: describe(provider, activeKind), website: describe(websiteProvider, activeWebsiteKind) }));
  // Settings can redirect where text and API keys are sent, so only the app's own
  // pages and local tools may change them; browser extensions may not.
  const appOnly: express.RequestHandler = (request, response, next) => {
    if (request.get('Origin')?.startsWith('chrome-extension://')) { response.status(403).json({ error: 'Change translation settings in the app' }); return; }
    next();
  };
  const candidateProvider = (input: unknown) => {
    const parsed = providerInput.parse(input);
    let settings: ProviderSettings;
    try { settings = mergeProviderSettings(providerSettings(), parsed); }
    catch (error) { throw new ClientError(error instanceof Error ? error.message : 'Invalid provider settings'); }
    try { return { settings, provider: providerFromEnv(settingsToEnv(settings, env)) }; }
    catch (error) { throw new ClientError(error instanceof Error ? error.message : 'Invalid provider settings'); }
  };
  const adoptSettings = async (next: { settings: ProviderSettings; provider: Provider }) => {
    await settingsFile.save(next.settings);
    saved = next.settings; useProvider(next.provider, next.settings.kind);
  };
  const isConfigured = (settings: ProviderSettings, kind = settings.kind) => { try { return providerFromEnv(settingsToEnv(settings, env, kind)).configured; } catch { return false; } };
  const modelsOf = (settings: ProviderSettings, kind = settings.kind) => listModels(settings, AbortSignal.timeout(6_000), kind).catch(() => [] as string[]);
  // The services and models a quick switch offers: every built-in service plus each saved
  // OpenAI-compatible API (or one unconfigured placeholder when none are saved), and the
  // models the active one lists. Read-only and without keys, so the extension may ask too.
  const serviceChoices = async (website: boolean) => {
    const current = providerSettings();
    const active = website ? websiteProvider : provider;
    const currentKindValue = website ? activeWebsiteKind : activeKind;
    const kinds: string[] = [];
    for (const kind of PROVIDER_KINDS) {
      if (website && !forWebsites(kind)) continue;
      if (kind === 'compatible') {
        if (current.apis.length) kinds.push(...current.apis.map(api => compatibleKind(api.id)));
        else kinds.push('compatible');
      } else {
        kinds.push(kind);
      }
    }
    const models = await modelsOf(current, currentKindValue);
    const model = modelOf(current, currentKindValue);
    return {
      active: describe(active, currentKindValue),
      services: kinds.map(kind => {
        const name = serviceDisplayName(current, kind);
        return { kind, ...(name ? { name } : {}), model: modelOf(current, kind), configured: isConfigured(current, kind) };
      }),
      models: model && !models.includes(model) && models.length ? [model, ...models] : models,
    };
  };
  const forWebsite = (request: express.Request) => request.query.for === 'website' || Boolean(request.get('Origin')?.startsWith('chrome-extension://'));
  app.get('/api/settings', (_request, response) => response.json(settingsView()));
  app.get('/api/settings/services', async (request, response) => response.json(await serviceChoices(forWebsite(request))));
  app.put('/api/settings/provider/active', async (request, response) => {
    const parsedSwitch = serviceSwitch.parse(request.body);
    const kind = currentKind(parsedSwitch.kind)!;
    const { model, for: scope } = parsedSwitch;
    const website = scope === 'website' || forWebsite(request);
    if (website && !forWebsites(kind)) throw new ClientError('The Codex and Antigravity CLIs translate documents, not websites. Choose another service for websites.');
    const current = providerSettings();
    if (model !== undefined && model !== modelOf(current, kind) && !(await modelsOf(current, kind)).includes(model)) throw new ClientError('Choose one of the models this service lists, or set the model in Translation settings.');
    const patch = model === undefined ? { kind }
      : isCompatibleKind(kind) ? { kind, compatible: { model } }
      : ['codex', 'antigravity'].includes(kind) ? { kind, [kind]: { model } }
      : { kind };
    const next = candidateProvider(patch);
    if (!next.provider.configured) throw new ClientError('Set up this service in Translation settings first.');
    // Choosing a website service while documents use a CLI leaves the documents' CLI as it is.
    if (website && !forWebsites(current.kind)) {
      const settings = { ...next.settings, kind: current.kind, websiteKind: kind };
      await adoptSettings({ settings, provider: providerFromEnv(settingsToEnv(settings, env)) });
    } else await adoptSettings(next);
    response.json(await serviceChoices(website));
  });
  app.put('/api/settings/provider', appOnly, async (request, response) => {
    await adoptSettings(candidateProvider(request.body));
    response.json(settingsView());
  });
  app.delete('/api/settings/apis/:id', appOnly, async (request, response) => {
    const id = String(request.params.id ?? '');
    const nextSettings = removeCompatibleApi(providerSettings(), id);
    if (!nextSettings) throw new ClientError('API configuration not found', 404);
    await adoptSettings({ settings: nextSettings, provider: providerFromEnv(settingsToEnv(nextSettings, env)) });
    response.json(settingsView());
  });
  app.delete('/api/settings/provider', appOnly, async (_request, response) => {
    const next = providerFromEnv(env);
    await settingsFile.save(undefined);
    saved = undefined; useProvider(next, next.kind);
    response.json(settingsView());
  });
  // Tries unsaved choices with one real sentence, so mistakes surface before saving.
  app.post('/api/settings/provider/test', appOnly, async (request, response) => {
    const candidate = candidateProvider(request.body).provider;
    if (!candidate.configured) { response.json({ ok: false, error: 'This service is not fully set up yet.' }); return; }
    const targetLanguage = language.catch('zh-Hans').parse((request.body as { targetLanguage?: unknown }).targetLanguage);
    const started = Date.now();
    try {
      const result = await new TranslationBroker(candidate, new MemoryCache(1)).translate({ segments: [{ id: 'test', text: 'Open tools make research reproducible.' }], targetLanguage }, AbortSignal.timeout(120_000));
      if (!result.results[0]) throw new Error(result.errors[0]?.message ?? 'No translation was returned');
      response.json({ ok: true, text: result.results[0].text, model: candidate.model, milliseconds: Date.now() - started });
    } catch (error) { response.json({ ok: false, error: error instanceof Error ? error.message : 'The test translation failed' }); }
  });
  app.post('/api/settings/provider/models', appOnly, async (request, response) => {
    const { settings } = candidateProvider(request.body);
    try { response.json({ models: await listModels(settings, AbortSignal.timeout(6_000)) }); }
    catch { response.json({ models: [] }); }
  });
  app.post('/api/translate', async (request, response) => {
    const input = requestSchema.parse(request.body);
    if (input.segments.reduce((sum, segment) => sum + segment.text.length, 0) > 200_000) { response.status(400).json({ error: 'Request exceeds 200000 characters' }); return; }
    response.json(await websiteBroker.translate(input));
  });
  // Short start/status requests survive MV3 worker suspension and slow local models.
  app.post('/api/translation-jobs', (request, response) => {
    const input = requestSchema.parse(request.body);
    if (input.segments.reduce((sum, segment) => sum + segment.text.length, 0) > 200_000) { response.status(400).json({ error: 'Request exceeds 200000 characters' }); return; }
    const job: TranslationJob = { id: randomUUID(), status: 'queued', completed: 0, total: input.segments.length };
    const controller = new AbortController();
    if (!track(job, controller)) { response.status(429).json({ error: 'Too many active jobs' }); return; }
    response.status(202).json({ jobId: job.id });
    // A job keeps the service it started with if the user switches meanwhile.
    const jobBroker = websiteBroker;
    void (async () => {
      job.status = 'running';
      const result = await jobBroker.translate(input, controller.signal, snapshot => {
        if (controller.signal.aborted || job.status !== 'running') return;
        job.result = snapshot;
        job.completed = snapshot.results.length + snapshot.errors.length;
        advance(job);
        notifyJob(job.id);
      });
      controller.signal.throwIfAborted();
      job.result = result;
      job.completed = input.segments.length;
      job.progress = 1;
      job.status = 'completed';
    })().catch(error => {
      if (controller.signal.aborted) job.status = 'cancelled';
      else { job.status = 'failed'; job.error = error instanceof Error ? error.message : 'Translation failed'; }
    }).finally(() => { controllers.delete(job.id); notifyJob(job.id); });
  });
  app.post('/api/documents', express.raw({ type: 'application/octet-stream', limit: '25mb' }), async (request, response) => {
    if (!Buffer.isBuffer(request.body)) { response.status(415).json({ error: 'Upload raw bytes with Content-Type: application/octet-stream' }); return; }
    let name: string;
    try { name = decodeURIComponent(request.get('X-File-Name') || 'document.txt').split(/[\\/]/).pop()!.replace(/[\x00-\x1f]/g, '').slice(0, 200); }
    catch { response.status(400).json({ error: 'Invalid filename encoding' }); return; }
    const input = request.body;
    // The same file read by the same parser gives the same blocks: reuse them,
    // including formulas an agent has repaired since.
    const key = parserKey(name, env);
    const cached = await store.findParsed(sourceHash(input), key);
    if (cached) {
      const document: SourceDocument = { ...cached.document, id: randomUUID(), name, createdAt: new Date().toISOString() };
      await store.create(document, input, cached.assets, key);
      response.status(201).json({ document });
      return;
    }
    // A long PDF is answered after its first pages; the rest are added while the reader shows them.
    const controller = new AbortController();
    parsingDocuments.add(controller);
    let created: string | undefined;
    const onProgress = async ({ assets, parserKey: _key, ...document }: ParsedDocument) => {
      if (!created) {
        await store.create(document, input, assets);
        created = document.id;
        parsing.set(document.id, controller);
        response.status(201).json({ document });
      } else if (!(await store.updateParse(document, assets))) controller.abort(new Error('Document deleted'));
    };
    try {
      const { assets, parserKey: complete, ...document } = await parseDocument(name, input, env, { mineru, onProgress, signal: controller.signal });
      if (!created) { await store.create(document, input, assets, complete); response.status(201).json({ document }); }
      else await store.updateParse(document, assets, complete);
    } catch (error) {
      if (!created) throw error;
      // The reader already has the first pages; keep them and say where reading stopped.
      if (!controller.signal.aborted) {
        console.error(JSON.stringify({ level: 'error', time: new Date().toISOString(), route: '/api/documents', document: created, message: error instanceof Error ? error.message : String(error) }));
        await store.updateDocument(created, ({ parsing: progress, ...document }) => ({ ...document, warnings: [...document.warnings, `Reading stopped at page ${progress?.pages ?? '?'}: ${error instanceof Error ? error.message : 'unknown error'}`] }));
      }
    } finally {
      parsingDocuments.delete(controller);
      if (created) parsing.delete(created);
    }
  });
  app.get('/api/documents', async (_request, response) => { response.json({ documents: await store.list() }); });
  app.get('/api/documents/:id', async (request, response) => {
    const record = await store.load(request.params.id);
    if (!record) { response.status(404).json({ error: 'Document not found' }); return; }
    const selected = typeof request.query.targetLanguage === 'string' ? request.query.targetLanguage : record.latestLanguage;
    response.json({ document: record.document, translations: selected ? record.translations[selected] : undefined });
  });
  app.delete('/api/documents/:id', async (request, response) => {
    const id = request.params.id;
    for (const [key, controller] of activeTranslations) if (key.startsWith(`${id}:`)) controller.abort(new Error('Document deleted'));
    parsing.get(id)?.abort(new Error('Document deleted'));
    if (!(await store.delete(id))) { response.status(404).json({ error: 'Document not found' }); return; }
    response.status(204).end();
  });
  app.get('/api/documents/:id/source', async (request, response) => {
    const record = await store.load(request.params.id);
    if (!record) { response.status(404).json({ error: 'Document not found' }); return; }
    response.setHeader('Content-Disposition', `${record.document.format === 'pdf' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(record.document.name)}`);
    response.type(record.document.format === 'pdf' ? 'application/pdf' : 'application/octet-stream');
    response.sendFile(store.sourcePath(record.document.id), { dotfiles: 'allow' });
  });
  app.get('/api/documents/:id/assets/:name', async (request, response) => {
    const record = await store.load(request.params.id);
    const path = record && record.document.blocks.some(block => block.asset === request.params.name) ? store.assetPath(record.document.id, request.params.name) : undefined;
    if (!path) { response.status(404).json({ error: 'Asset not found' }); return; }
    // Cache headers go only on a served file, never on an error a browser would then keep.
    response.type(assetMimeType(request.params.name)).sendFile(path, { dotfiles: 'allow', cacheControl: false, headers: { 'Cache-Control': 'private, max-age=31536000, immutable' } });
  });
  app.post('/api/documents/:id/translate', async (request, response) => {
    const record = await store.load(request.params.id);
    if (!record) { response.status(404).json({ error: 'Document not found' }); return; }
    const input = translationSchema.parse(request.body);
    const translationKey = `${record.document.id}:${input.targetLanguage}`;
    activeTranslations.get(translationKey)?.abort(new Error('Superseded by a newer translation'));
    const generation = (generations.get(translationKey) || 0) + 1;
    generations.set(translationKey, generation);
    const job: TranslationJob = { id: randomUUID(), status: 'queued', completed: 0, total: record.document.blocks.filter(isTranslatable).length + unreadEstimate(record.document), progress: 0 };
    const controller = new AbortController();
    if (!track(job, controller)) { response.status(429).json({ error: 'Too many active jobs' }); return; }
    activeTranslations.set(translationKey, controller);
    response.status(202).json({ jobId: job.id });
    const jobBroker = broker, jobProvider = provider;
    const changed = () => { if (generations.get(translationKey) !== generation) throw new Error('Translation changed while this job was running; newer edits were preserved'); };
    void (async () => {
      job.status = 'running';
      const failures: string[] = [];
      // Saves blocks whose every segment has arrived, as each provider request
      // finishes, so progress moves steadily and a stop keeps what was done. A newer
      // job, an edit or agent translations for this language take precedence.
      const commit = async (units: Record<string, string>) => {
        if (!Object.keys(units).length || generations.get(translationKey) !== generation) return;
        if (!(await store.saveUnits(record.document.id, input.targetLanguage, units))) throw new Error('Document was deleted');
      };
      // A PDF still being read is translated as its pages arrive. Each block is sent
      // with the text it has; one whose text grew since (a paragraph continued on the
      // next page) is sent again.
      const sent = new Map<string, string>();
      const completedBlocks = new Set<string>();
      const inFlight = new Set<Promise<void>>();
      let waveError: unknown;
      let saving: Promise<void> = Promise.resolve();
      let document = record.document;
      let glossary: string | undefined;
      let glossaryChecked = false;
      const glossaryCacheKey = createHash('sha256').update(JSON.stringify([
        'glossary-v2', jobProvider.cacheNamespace ?? jobProvider.kind, jobProvider.model,
        input.sourceLanguage ?? 'auto', input.targetLanguage, document.sourceHash,
      ])).digest('hex');
      try {
        for (;;) {
          controller.signal.throwIfAborted();
          changed();
          if (waveError) throw waveError;
          const translatable = document.blocks.filter(isTranslatable);
          // While pages are still coming, the last block may continue on the next page.
          const ready = document.parsing ? translatable.slice(0, -1) : translatable;
          const pending = ready.filter(block => sent.get(block.id) !== block.text);
          const queuedCount = [...sent.keys()].filter(id => !completedBlocks.has(id)).length;
          job.total = completedBlocks.size + queuedCount + pending.length + translatable.length - ready.length + unreadEstimate(document);
          advance(job);
          if (!pending.length) {
            if (!document.parsing) break;
            await delay(PAGE_WAIT_MS, undefined, { signal: controller.signal });
          } else {
            let jointGlossary = false;
            if (!glossaryChecked && (jobProvider.translateWithGlossary || jobProvider.extractGlossary)) {
              const maxSegments = jobProvider.batch?.maxSegments ?? 8;
              const maxCharacters = jobProvider.batch?.maxCharacters ?? 3500;
              const pendingCharacters = pending.reduce((sum, block) => sum + block.text.length, 0);
              if (job.total > maxSegments || pendingCharacters > maxCharacters) {
                glossaryChecked = true;
                const cached = store.get(glossaryCacheKey);
                if (cached !== undefined) {
                  glossary = cached || undefined;
                } else if (jobProvider.translateWithGlossary) {
                  // Piggyback glossary extraction on Batch 0: saves a full call and shows Page 1 immediately.
                  jointGlossary = true;
                } else if (jobProvider.extractGlossary) {
                  const sample = glossarySample(document.blocks, document.name);
                  if (sample.trim()) {
                    try {
                      glossary = await jobProvider.extractGlossary(sample, input.sourceLanguage ?? 'auto', input.targetLanguage, controller.signal);
                      if (glossary) store.set(glossaryCacheKey, glossary);
                    } catch (error) {
                      if (controller.signal.aborted) throw error;
                    }
                  }
                }
              } else if (!document.parsing) {
                glossaryChecked = true;
              }
            }
            // When extracting a joint glossary during progressive parsing, send only a lean Batch 0 (up to 6 blocks / 2.4k chars)
            // so glossary + Page 1 return fast and leftover blocks merge into balanced full batches with pages 3+.
            // For CLI providers (high per-call fixed prompt overhead), hold back tiny trailing remainders while more pages
            // are still being parsed so they coalesce with the next MinerU chunk instead of burning an extra CLI call.
            let selected = pending;
            if (jointGlossary && document.parsing) {
              const limit = Math.min(jobProvider.batch?.maxSegments ?? 6, 6);
              selected = [];
              let chars = 0;
              for (const block of pending) {
                if (selected.length && (selected.length >= limit || chars + block.text.length > 2400)) break;
                selected.push(block);
                chars += block.text.length;
              }
            } else if (!jointGlossary && document.parsing && CLI_KINDS.includes(jobProvider.kind)) {
              const maxSegs = jobProvider.batch?.maxSegments ?? 16;
              const maxChars = jobProvider.batch?.maxCharacters ?? 12_000;
              const minSegs = Math.ceil(maxSegs * 0.75);
              const minChars = Math.round(maxChars * 0.6);
              const full: typeof pending = [];
              let current: typeof pending = [];
              let chars = 0;
              for (const block of pending) {
                if (current.length && (current.length >= maxSegs || chars + block.text.length > maxChars)) {
                  full.push(...current);
                  current = [];
                  chars = 0;
                }
                current.push(block);
                chars += block.text.length;
              }
              if (current.length >= minSegs || chars >= minChars) full.push(...current);
              selected = full;
            }
            if (!selected.length) {
              await delay(PAGE_WAIT_MS, undefined, { signal: controller.signal });
              const current = await store.load(record.document.id);
              if (!current) throw new Error('Document was deleted');
              document = current.document;
              continue;
            }
            // Hand all ready blocks to the broker's sliding concurrency pool at once (no wave barrier).
            const batch = selected.map(block => ({ block, ids: translationSegments(block).map(segment => segment.id) }));
            for (const { block } of batch) {
              sent.set(block.id, block.text);
              completedBlocks.delete(block.id);
            }
            const settled = new Set<string>();
            const collect = (snapshot: TranslationResponse) => {
              const segments = new Map(snapshot.results.map(item => [item.id, item.text]));
              const errors = new Set(snapshot.errors.map(item => item.id));
              const units: Record<string, string> = {};
              for (const { block, ids } of batch) {
                if (settled.has(block.id) || !ids.every(id => segments.has(id) || errors.has(id))) continue;
                settled.add(block.id);
                completedBlocks.add(block.id);
                const text = assembleTranslation(block, segments);
                if (text !== undefined) units[block.id] = text;
              }
              job.completed = completedBlocks.size;
              advance(job);
              // Saves run one after another, so an older batch never lands after a newer one.
              saving = saving.then(() => commit(units));
              return saving;
            };
            const baseContext = glossary
              ? [titleContext(document.blocks, document.name), glossary].filter(Boolean).join('\n\n')
              : jointGlossary
                ? titleContext(document.blocks, document.name)
                : documentContext(document.blocks, document.name) || undefined;
            const localContexts = blockContexts(document.blocks);
            const wave = (async () => {
              const result = await jobBroker.translate({
                ...input,
                context: baseContext,
                glossary,
                extractGlossary: jointGlossary,
                segmentContext: localContexts,
                segments: batch.flatMap(({ block }) => translationSegments(block)),
              }, controller.signal, snapshot => {
                if (job.status === 'running') void collect(snapshot).catch(() => {});
              });
              controller.signal.throwIfAborted();
              changed();
              if (result.glossary && !glossary) {
                glossary = result.glossary;
                store.set(glossaryCacheKey, glossary);
              }
              await collect(result);
              failures.push(...result.errors.map(item => item.message));
            })().catch(error => { waveError ??= error; });
            inFlight.add(wave);
            void wave.finally(() => inFlight.delete(wave));
            // Wait for Batch 0 when extracting the glossary (or when parsing is already done);
            // while pages are still arriving with glossary ready, keep polling so new chunks fill idle slots immediately.
            if (jointGlossary || !document.parsing) await wave;
          }
          const current = await store.load(record.document.id);
          if (!current) throw new Error('Document was deleted');
          document = current.document;
        }
        await Promise.all(inFlight);
      } finally { await saving.catch(() => {}); }
      if (waveError) throw waveError;
      controller.signal.throwIfAborted();
      changed();
      job.completed = completedBlocks.size;
      advance(job);
      if (failures.length) throw new Error(`${failures.length} segments could not be translated. Completed translations were saved. ${failures[0]}`);
      job.progress = 1;
      job.status = 'completed';
    })().catch(error => {
      if (controller.signal.aborted) job.status = 'cancelled';
      else { job.status = 'failed'; job.error = error instanceof Error ? error.message : 'Translation failed'; }
    }).finally(() => { controllers.delete(job.id); if (activeTranslations.get(translationKey) === controller) activeTranslations.delete(translationKey); });
  });
  app.get('/api/jobs/:id', (request, response) => {
    const job = jobs.get(request.params.id);
    if (!job) { response.status(404).json({ error: 'Job not found; jobs are session-local and do not survive an API restart' }); return; }
    const wait = Math.max(0, Math.min(5_000, Number(request.query.wait) || 0));
    const after = Math.max(0, Number(request.query.after) || 0);
    if (wait > 0 && (job.status === 'queued' || job.status === 'running') && job.completed <= after) {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        response.off('close', finish);
        const set = jobWaiters.get(job.id);
        if (set) { set.delete(finish); if (!set.size) jobWaiters.delete(job.id); }
        if (!response.writableEnded) response.json(job);
      };
      const timer = setTimeout(finish, wait);
      response.once('close', finish);
      let set = jobWaiters.get(job.id);
      if (!set) { set = new Set(); jobWaiters.set(job.id, set); }
      set.add(finish);
      return;
    }
    response.json(job);
  });
  // An agent can supply its own translations without a separate model/API account.
  // Validate the entire batch before cancelling work or changing any saved value.
  app.post('/api/documents/:id/translations', async (request, response) => {
    const input = z.object({
      targetLanguage: language,
      segments: z.array(z.object({ id: z.string().min(1).max(200), text: z.string().min(1).max(100_000) })).min(1).max(100),
    }).parse(request.body);
    if (input.segments.reduce((sum, segment) => sum + segment.text.length, 0) > 200_000) {
      response.status(400).json({ error: 'Translation batch exceeds 200000 characters' }); return;
    }
    const record = await store.load(request.params.id);
    if (!record) { response.status(404).json({ error: 'Document not found' }); return; }
    const blocks = new Map(record.document.blocks.map(block => [block.id, block]));
    const seen = new Set<string>();
    const validated: Record<string, string> = {};
    for (const segment of input.segments) {
      const block = blocks.get(segment.id);
      if (!block || !isTranslatable(block) || seen.has(segment.id)) {
        response.status(400).json({ error: 'Use unique IDs of translatable document blocks' }); return;
      }
      if (!segment.text.trim()) { response.status(400).json({ error: 'Translations must not be blank' }); return; }
      seen.add(segment.id);
      try { validated[segment.id] = restore(segment.text, protect(block.text)); }
      catch (error) { response.status(400).json({ error: error instanceof Error ? error.message : 'Translation does not match its block' }); return; }
    }
    const translationKey = `${record.document.id}:${input.targetLanguage}`;
    generations.set(translationKey, (generations.get(translationKey) || 0) + 1);
    activeTranslations.get(translationKey)?.abort(new Error('Agent translations saved; pending job cancelled to preserve edits'));
    // Only these blocks are written; other blocks and languages stay as they are.
    if (!(await store.saveUnits(record.document.id, input.targetLanguage, validated))) { response.status(404).json({ error: 'Document not found' }); return; }
    const current = (await store.load(record.document.id))!;
    const translatable = current.document.blocks.filter(isTranslatable);
    const translated = translatable.filter(block => current.translations[input.targetLanguage]!.units[block.id] !== undefined).length;
    response.json({ documentId: current.document.id, targetLanguage: input.targetLanguage, method: 'agent', saved: seen.size, translated, total: translatable.length, complete: translated === translatable.length });
  });
  app.post('/api/jobs/:id/cancel', (request, response) => {
    const job = jobs.get(request.params.id);
    if (!job) { response.status(404).json({ error: 'Job not found' }); return; }
    if (job.status === 'queued' || job.status === 'running') { controllers.get(job.id)?.abort(new Error('Translation cancelled')); job.status = 'cancelled'; notifyJob(job.id); }
    response.json(job);
  });
  // An agent reads formula images with its own model and supplies LaTeX. The batch is
  // validated as a whole, so one unreadable formula never leaves the others half-saved.
  app.put('/api/documents/:id/formulas', async (request, response) => {
    const input = z.object({ formulas: z.array(z.object({ id: z.string().min(1).max(200), latex: z.string().trim().min(1).max(5000) }).strict()).min(1).max(100) }).strict().parse(request.body);
    const record = await store.load(request.params.id);
    if (!record) { response.status(404).json({ error: 'Document not found' }); return; }
    // New pages replace the block list; a repair made now could be overwritten.
    if (record.document.parsing) throw new ClientError('This document is still being read. Save formulas once every page is in.', 409);
    const blocks = new Map(record.document.blocks.map(block => [block.id, block]));
    const seen = new Set<string>();
    const problems: string[] = [];
    for (const { id, latex } of input.formulas) {
      if (blocks.get(id)?.type !== 'formula' || seen.has(id)) { problems.push(`${id}: not a formula block of this document, or listed twice`); continue; }
      seen.add(id);
      // Links, images and HTML attributes are never rendered; KaTeX would show them as red error text.
      const untrusted: string[] = [];
      try {
        katex.renderToString(latex, { displayMode: true, throwOnError: true, trust: context => { untrusted.push(context.command); return false; }, strict: 'ignore', maxExpand: 1000 });
        if (untrusted.length) problems.push(`${id}: ${[...new Set(untrusted)].join(', ')} is not allowed in a formula`);
      } catch (error) { problems.push(`${id}: ${error instanceof Error ? error.message.replace(/^KaTeX parse error: /, '').slice(0, 300) : 'invalid LaTeX'}`); }
    }
    if (problems.length) { response.status(400).json({ error: `No formulas were saved. Fix these and resubmit the batch: ${problems.join('; ')}` }); return; }
    // Changed in one transaction, so a concurrent translation or edit of other blocks is kept.
    const latexById = new Map(input.formulas.map(({ id, latex }) => [id, latex]));
    const updated = await store.updateDocument(record.document.id, document => ({ ...document, blocks: document.blocks.map(block => latexById.has(block.id) ? { ...block, text: latexById.get(block.id)! } : block) }));
    if (!updated) { response.status(404).json({ error: 'Document not found' }); return; }
    const formulas = updated.blocks.filter(block => block.type === 'formula');
    response.json({ documentId: updated.id, saved: latexById.size, pending: formulas.filter(isPendingFormula).length, total: formulas.length });
  });
  app.patch('/api/documents/:id/blocks/:blockId', async (request, response) => {
    const input = z.object({ text: z.string().max(100_000), targetLanguage: language }).parse(request.body);
    const record = await store.load(request.params.id);
    if (!record || !record.document.blocks.some(block => block.id === request.params.blockId)) { response.status(404).json({ error: 'Document block not found' }); return; }
    const translationKey = `${record.document.id}:${input.targetLanguage}`;
    generations.set(translationKey, (generations.get(translationKey) || 0) + 1);
    activeTranslations.get(translationKey)?.abort(new Error('Translation edited; pending job cancelled to preserve your edit'));
    if (!(await store.saveUnits(record.document.id, input.targetLanguage, { [request.params.blockId]: input.text }))) { response.status(404).json({ error: 'Document block not found' }); return; }
    response.json({ ok: true, translations: (await store.load(record.document.id))!.translations[input.targetLanguage] });
  });
  app.get('/api/documents/:id/export', async (request, response) => {
    const record = await store.load(request.params.id);
    if (!record) { response.status(404).json({ error: 'Document not found' }); return; }
    const selected = typeof request.query.targetLanguage === 'string' ? request.query.targetLanguage : record.latestLanguage || 'unknown';
    const format = request.query.format === 'md' ? 'md' : 'html';
    const mode = request.query.mode === 'translated' ? 'translated' : 'bilingual';
    const units = record.translations[selected]?.units || {};
    const missing = record.document.blocks.filter(block => isTranslatable(block) && units[block.id] === undefined);
    if (missing.length && request.query.allowPartial !== 'true') { response.status(409).json({ error: `${missing.length} blocks are untranslated. Complete translation or explicitly export with allowPartial=true.` }); return; }
    response.type(format === 'md' ? 'text/markdown' : 'text/html');
    response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(exportFilename(record.document.name, selected, mode, format))}`);
    response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'");
    // Figures are embedded so the exported file stands alone.
    const images = new Map<string, string>();
    const assetWidthsPt = new Map<string, number>();
    for (const block of record.document.blocks) {
      const path = block.asset ? store.assetPath(record.document.id, block.asset) : undefined;
      if (!path) continue;
      const bytes = await readFile(path).catch(() => Buffer.alloc(0));
      images.set(block.asset!, `data:${assetMimeType(block.asset!)};base64,${bytes.toString('base64')}`);
      if (block.widthPt === undefined && bytes.length) {
        const inferred = inferAssetWidthPt(block.asset!, bytes);
        if (inferred !== undefined) assetWidthsPt.set(block.asset!, inferred);
      }
    }
    response.send(exportDocument(record, selected, format, mode, images, assetWidthsPt));
  });
  app.use('/api', (_request, response) => response.status(404).json({ error: 'API route not found' }));
  const reader = resolve(repoRoot, 'apps/reader/dist');
  if (existsSync(reader)) {
    app.use(express.static(reader));
    app.get('/{*path}', (_request, response) => response.sendFile(resolve(reader, 'index.html')));
  }
  // Client mistakes get a 4xx and their message. Everything else is a server fault:
  // logged as one structured line with a reference the user can quote, answered
  // with a plain 500 so internal details (paths, provider replies) stay out of the UI.
  app.use((error: unknown, request: express.Request, response: express.Response, _next: express.NextFunction) => {
    if (error instanceof z.ZodError) { response.status(400).json({ error: 'Invalid request', details: error.issues.map(issue => ({ path: issue.path, message: issue.message })) }); return; }
    // ClientError, and the 4xx errors Express's body parsers and CORS raise.
    const status = Number((error as { status?: unknown }).status);
    if (error instanceof ClientError || (status >= 400 && status < 500 && (error as { expose?: boolean }).expose !== false)) {
      response.status(status >= 400 && status < 500 ? status : 400).json({ error: error instanceof Error ? error.message : 'Bad request' });
      return;
    }
    const reference = randomUUID();
    const failure = error instanceof Error ? error : new Error(String(error));
    console.error(JSON.stringify({ level: 'error', time: new Date().toISOString(), reference, method: request.method, route: request.route?.path ?? request.path, status: 500, error: failure.name, message: failure.message, stack: failure.stack }));
    if (response.headersSent) { response.end(); return; }
    response.status(500).json({ error: 'Something went wrong on the local server. Details are in its log.', reference });
  });
  // Stops running jobs, then waits for pending writes before closing the database.
  const close = async () => {
    for (const controller of controllers.values()) controller.abort(new Error('Server shutting down'));
    for (const id of [...jobWaiters.keys()]) notifyJob(id);
    for (const controller of parsingDocuments) controller.abort(new Error('Server shutting down'));
    mineru.close();
    await store.close();
  };
  return { app, store, get broker() { return broker; }, jobs, close };
}
