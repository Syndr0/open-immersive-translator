import express from 'express';
import cors from 'cors';
import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { MemoryCache, TranslationBroker, assembleTranslation, blockContexts, bookGlossarySample, chapterProgress, documentContext, exportFilename, glossarySample, isBookDocument, titleContext, translatableBlocks, translationSegments, type DocumentKind, type Provider, type TranslationJob, type TranslationResponse } from '@oit/core';
import { ClientError } from './errors.ts';
import type { SourceDocument } from '@oit/core';
import type { ParsedDocument } from './parser.ts';
import { Store, assetMimeType, type DocumentRecord } from './store.ts';
import { parseDocument, parsePdfChapter, parserKey, sourceHash, spliceChapterBlocks } from './parser.ts';
import { MineruService } from './mineru.ts';
import { providerFromEnv } from './provider.ts';
import { hasPlainTerms } from './cli-process.ts';
import { exportDocument, exportEpub, usesAssetImage } from './export.ts';
import { inferAssetWidthPt } from './image-size.ts';
import { CLI_KINDS, PROVIDER_KINDS, SettingsFile, compatibleKind, currentKind, forWebsites, isCompatibleKind, listModels, mergeProviderSettings, modelOf, providerInput, publicProviderSettings, removeCompatibleApi, serviceDisplayName, serviceSwitch, settingsFromEnv, settingsToEnv, type ProviderSettings } from './settings.ts';

const language = z.string().trim().min(2).max(60).regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/, 'Use a language tag such as en, zh-Hans or auto');
const requestSchema = z.object({
  segments: z.array(z.object({ id: z.string().min(1).max(200), text: z.string().max(100_000) })).min(1).max(100),
  targetLanguage: language, sourceLanguage: language.optional(),
});
const translationSchema = z.object({
  targetLanguage: language,
  sourceLanguage: language.optional(),
  chapterId: z.string().min(1).max(200).optional(),
  resume: z.boolean().optional(),
});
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
  return Math.round(translatableBlocks(document.blocks).length * Math.max(0, total - pages) / Math.max(1, pages));
}
/** Moves `progress` forward only, and keeps it short of 1 until the job completes. */
function advance(job: TranslationJob): void {
  job.progress = Math.max(job.progress ?? 0, job.total ? Math.min(0.99, job.completed / job.total) : 0);
}

export async function createApp(options: { dataDir?: string; provider?: Provider; env?: NodeJS.ProcessEnv; recoverInterrupted?: boolean } = {}) {
  const env = options.env || process.env;
  const store = new Store(options.dataDir || resolve(repoRoot, env.DATA_DIR || '.data'));
  await store.initialize({ recoverInterrupted: options.recoverInterrupted });
  const mineru = new MineruService(env, repoRoot, resolve(store.directory, 'mineru'));
  mineru.warm();
  const corruptedProvider = (message: string): Provider => ({
    kind: 'unconfigured',
    model: '',
    configured: false,
    async translate() { throw new Error(message); },
  });
  // The service chosen in the app wins over the environment and can change while running.
  const settingsFile = new SettingsFile(store.directory);
  const loadedSettings = options.provider ? {} : await settingsFile.loadWithStatus();
  let saved = loadedSettings.settings;
  let settingsError = loadedSettings.error;
  let provider = options.provider || (settingsError ? corruptedProvider(settingsError) : providerFromEnv(env));
  if (saved) {
    try { provider = providerFromEnv(settingsToEnv(saved, env)); }
    catch (error) {
      saved = undefined;
      settingsError = `Saved translation settings could not be applied: ${error instanceof Error ? error.message : String(error)}`;
      provider = corruptedProvider(settingsError);
    }
  }
  if (settingsError) {
    console.error(JSON.stringify({ level: 'error', time: new Date().toISOString(), file: 'settings.json', message: settingsError }));
  }
  let broker = new TranslationBroker(provider, store);
  const providerSettings = (): ProviderSettings => saved ?? settingsFromEnv(env);
  let activeKind = settingsError ? provider.kind : (saved?.kind ?? provider.kind);
  let activeWebsiteKind = settingsError ? provider.kind : (forWebsites(activeKind) ? activeKind : (saved?.websiteKind ?? 'microsoft-free'));
  // Websites never go to a CLI: they share the documents' service when it suits them,
  // and otherwise use the last other service chosen. Hosted OpenAI-compatible services
  // (such as DeepSeek) get the lean streaming website mode to minimize tokens and latency.
  const websiteProviderFor = (documents: Provider, docKind: string): { provider: Provider; kind: string } => {
    if (options.provider && documents === options.provider) return { provider: documents, kind: docKind };
    if (settingsError) return { provider: documents, kind: docKind };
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
  const activeTranslations = new Map<string, { job: TranslationJob; controller: AbortController }>();
  // PDFs still being read in the background, by document, so a delete or shutdown stops them.
  const parsing = new Map<string, AbortController>();
  const parsingDocuments = new Set<AbortController>();
  /** Chapters being read now, with the translation that asked first, if one did. */
  const chapterParses = new Map<string, { work: Promise<SourceDocument | undefined>; controller: AbortController; asker?: AbortSignal }>();

  /** Parses one deferred chapter of a large PDF textbook on demand, deduplicating concurrent requests. */
  async function ensureChapterParsed(id: string, chapterId: string, signal?: AbortSignal): Promise<SourceDocument | undefined> {
    const record = await store.load(id);
    if (!record) return undefined;
    const chapter = record.document.chapters?.find(item => item.id === chapterId);
    if (!chapter) throw new ClientError('Chapter not found', 404);
    if (chapter.parsed !== false) return record.document;
    const key = `${id}:${chapterId}`;
    const existing = chapterParses.get(key);
    // Stopping the translation that began this read must not take the chapter from a reader who opened it.
    if (existing) return existing.work.catch(error => {
      if (signal?.aborted || existing.controller.signal.aborted || !existing.asker?.aborted) throw error;
      return ensureChapterParsed(id, chapterId, signal);
    });
    const controller = new AbortController();
    const linked = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    parsingDocuments.add(controller);
    const work = (async () => {
      const source = await readFile(store.sourcePath(id));
      const result = await parsePdfChapter(source, record.document, chapterId, mineru, env, linked);
      if (!(await store.saveAssets(id, result.assets))) return undefined;
      return store.updateDocument(id, current => {
        const target = current.chapters?.find(item => item.id === chapterId);
        if (!target || target.parsed !== false) return current;
        return spliceChapterBlocks(current, chapterId, result.blocks, result.warning);
      });
    })().finally(() => {
      chapterParses.delete(key);
      parsingDocuments.delete(controller);
    });
    chapterParses.set(key, { work, controller, asker: signal });
    return work;
  }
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
    saved = next.settings; settingsError = undefined; useProvider(next.provider, next.settings.kind);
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
    saved = undefined; settingsError = undefined; useProvider(next, next.kind);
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
  app.post('/api/documents', express.raw({ type: 'application/octet-stream', limit: '150mb' }), async (request, response) => {
    if (!Buffer.isBuffer(request.body)) { response.status(415).json({ error: 'Upload raw bytes with Content-Type: application/octet-stream' }); return; }
    let name: string;
    try { name = decodeURIComponent(request.get('X-File-Name') || 'document.txt').split(/[\\/]/).pop()!.replace(/[\x00-\x1f]/g, '').slice(0, 200); }
    catch { response.status(400).json({ error: 'Invalid filename encoding' }); return; }
    const rawKind = request.get('X-Document-Kind');
    const kind: DocumentKind | undefined = rawKind === 'book' || rawKind === 'document' ? rawKind : undefined;
    const input = request.body;
    // The same file read by the same parser gives the same blocks: reuse them.
    const key = parserKey(name, env, kind);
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
      const { assets, parserKey: complete, ...document } = await parseDocument(name, input, env, { mineru, kind, onProgress, signal: controller.signal });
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
  app.get('/api/documents', async (request, response) => {
    const query = typeof request.query.q === 'string' ? request.query.q : undefined;
    response.json({ documents: await store.list(query) });
  });
  /** A document as the reader opens it: in full, or one chapter of a book with the progress of them all. */
  const documentView = (record: DocumentRecord, language: string | undefined, chapterId?: string) => {
    const { document } = record;
    const chapter = chapterId ? document.chapters?.find(item => item.id === chapterId) : undefined;
    if (chapterId && !chapter) return undefined;
    const translation = language ? record.translations[language] : undefined;
    const running = language ? activeTranslations.get(`${document.id}:${language}`)?.job : undefined;
    const activeJob = running && (running.status === 'queued' || running.status === 'running') ? running : undefined;
    const extras = {
      ...(document.chapters?.length ? { chapterProgress: chapterProgress(document.blocks, document.chapters, translation?.units) } : {}),
      ...(activeJob ? { activeJob } : {}),
    };
    if (!chapter) return { document, translations: translation, ...extras };
    const blocks = document.blocks.slice(chapter.startBlock, chapter.endBlock);
    const units = Object.fromEntries(blocks.flatMap(block => translation && Object.hasOwn(translation.units, block.id) ? [[block.id, translation.units[block.id]!]] : []));
    return { document: { ...document, blocks }, translations: language ? { targetLanguage: language, units } : undefined, chapterId: chapter.id, totalBlocks: document.blocks.length, ...extras };
  };
  app.get('/api/documents/:id', async (request, response) => {
    const record = await store.load(request.params.id);
    if (!record) { response.status(404).json({ error: 'Document not found' }); return; }
    const selected = typeof request.query.targetLanguage === 'string' ? request.query.targetLanguage : record.latestLanguage;
    const chapterId = typeof request.query.chapterId === 'string' && request.query.chapterId ? request.query.chapterId : undefined;
    const view = documentView(record, selected, chapterId);
    if (!view) { response.status(404).json({ error: 'Chapter not found' }); return; }
    response.json(view);
  });
  app.post('/api/documents/:id/chapters/:chapterId/parse', async (request, response) => {
    const updated = await ensureChapterParsed(request.params.id, request.params.chapterId);
    if (!updated) { response.status(404).json({ error: 'Document not found' }); return; }
    const record = (await store.load(request.params.id))!;
    const selected = typeof request.query.targetLanguage === 'string' ? request.query.targetLanguage : record.latestLanguage;
    const view = documentView(record, selected, request.params.chapterId);
    if (!view) { response.status(404).json({ error: 'Chapter not found' }); return; }
    response.json(view);
  });
  app.delete('/api/documents/:id', async (request, response) => {
    const id = request.params.id;
    for (const [key, entry] of activeTranslations) if (key.startsWith(`${id}:`)) entry.controller.abort(new Error('Document deleted'));
    parsing.get(id)?.abort(new Error('Document deleted'));
    if (!(await store.delete(id))) { response.status(404).json({ error: 'Document not found' }); return; }
    response.status(204).end();
  });
  app.get('/api/documents/:id/source', async (request, response) => {
    const record = await store.load(request.params.id);
    if (!record) { response.status(404).json({ error: 'Document not found' }); return; }
    response.setHeader('Content-Disposition', `${record.document.format === 'pdf' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(record.document.name)}`);
    response.type(record.document.format === 'pdf' ? 'application/pdf' : record.document.format === 'epub' ? 'application/epub+zip' : 'application/octet-stream');
    response.sendFile(store.sourcePath(record.document.id), { dotfiles: 'allow' });
  });
  app.get('/api/documents/:id/assets/:name', async (request, response) => {
    const record = await store.load(request.params.id);
    const allowed = !!record && (record.document.metadata?.coverAsset === request.params.name || record.document.blocks.some(block => block.asset === request.params.name));
    const path = allowed ? store.assetPath(record.document.id, request.params.name) : undefined;
    if (!path) { response.status(404).json({ error: 'Asset not found' }); return; }
    // Cache headers go only on a served file, never on an error a browser would then keep.
    response.type(assetMimeType(request.params.name)).sendFile(path, { dotfiles: 'allow', cacheControl: false, headers: { 'Cache-Control': 'private, max-age=31536000, immutable' } });
  });
  app.post('/api/documents/:id/translate', async (request, response) => {
    const record = await store.load(request.params.id);
    if (!record) { response.status(404).json({ error: 'Document not found' }); return; }
    const input = translationSchema.parse(request.body);
    if (input.chapterId && !record.document.chapters?.some(chapter => chapter.id === input.chapterId)) {
      response.status(404).json({ error: 'Chapter not found' }); return;
    }
    const translationKey = `${record.document.id}:${input.targetLanguage}`;
    activeTranslations.get(translationKey)?.controller.abort(new Error('Superseded by a newer translation'));
    const generation = (generations.get(translationKey) || 0) + 1;
    generations.set(translationKey, generation);
    // What this job covers: one chapter of a book, or everything. Which lines are authors or notes
    // is told from the whole document, so a chapter never mistakes its own opening for a title page.
    const scopeFor = (doc: SourceDocument) => {
      if (!input.chapterId) return { blocks: translatableBlocks(doc.blocks), reading: Boolean(doc.parsing) };
      const chapter = doc.chapters?.find(item => item.id === input.chapterId);
      if (!chapter) return { blocks: [], reading: false };
      return { blocks: translatableBlocks(doc.blocks, chapter.startBlock, chapter.endBlock), reading: Boolean(doc.parsing) && chapter.endBlock >= doc.blocks.length };
    };
    const { blocks: initialTranslatable, reading: initiallyReading } = scopeFor(record.document);
    const existingUnits = input.resume ? record.translations[input.targetLanguage]?.units ?? {} : {};
    const initialDone = input.resume ? initialTranslatable.filter(block => Object.prototype.hasOwnProperty.call(existingUnits, block.id)).length : 0;
    const job: TranslationJob = {
      id: randomUUID(), status: 'queued', completed: initialDone,
      total: initialTranslatable.length + (initiallyReading ? unreadEstimate(record.document) : 0),
      progress: 0,
      ...(input.chapterId ? { chapterId: input.chapterId } : {}),
    };
    advance(job);
    const controller = new AbortController();
    if (!track(job, controller)) { response.status(429).json({ error: 'Too many active jobs' }); return; }
    activeTranslations.set(translationKey, { job, controller });
    response.status(202).json({ jobId: job.id });
    const jobBroker = broker, jobProvider = provider;
    const changed = () => { if (generations.get(translationKey) !== generation) throw new Error('Translation changed while this job was running; newer translations were preserved'); };
    void (async () => {
      job.status = 'running';
      const failures: string[] = [];
      // Saves blocks whose every segment has arrived, as each provider request
      // finishes, so progress moves steadily and a stop keeps what was done. A newer
      // job for this language takes precedence.
      const commit = async (units: Record<string, string>) => {
        if (!Object.keys(units).length || generations.get(translationKey) !== generation) return;
        if (!(await store.saveUnits(record.document.id, input.targetLanguage, units))) throw new Error('Document was deleted');
      };
      // A PDF still being read is translated as its pages arrive. Each block is sent
      // with the text it has; one whose text grew since (a paragraph continued on the
      // next page) is sent again. When resuming, already-saved blocks are skipped cleanly.
      const sent = new Map<string, string>();
      const completedBlocks = new Set<string>();
      if (input.resume) {
        for (const block of initialTranslatable) {
          if (Object.prototype.hasOwnProperty.call(existingUnits, block.id)) {
            sent.set(block.id, block.text);
            completedBlocks.add(block.id);
          }
        }
      }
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
        // Parse deferred chapter(s) on demand right before translating them.
        if (input.chapterId) {
          const targetChapter = document.chapters?.find(item => item.id === input.chapterId);
          if (targetChapter?.parsed === false) {
            const updated = await ensureChapterParsed(record.document.id, input.chapterId, controller.signal);
            if (!updated) throw new Error('Document was deleted');
            document = updated;
          }
        }
        for (;;) {
          controller.signal.throwIfAborted();
          changed();
          if (waveError) throw waveError;
          if (!input.chapterId) {
            const nextDeferred = document.chapters?.find(item => item.parsed === false);
            if (nextDeferred) {
              const updated = await ensureChapterParsed(record.document.id, nextDeferred.id, controller.signal);
              if (!updated) throw new Error('Document was deleted');
              document = updated;
            }
          }
          const scope = scopeFor(document);
          const hasMoreDeferred = !input.chapterId && Boolean(document.chapters?.some(item => item.parsed === false));
          const translatable = scope.blocks;
          // While pages are still coming, the last block may continue on the next page, and so may
          // the last paragraph when it stops mid-sentence above a footnote, figure or table.
          const lastProse = translatable.filter(block => block.type === 'paragraph' || block.type === 'list').at(-1);
          const unfinished = lastProse && !/[.!?:。！？：]["'”’)\]]*$/.test(lastProse.text) ? lastProse : undefined;
          const ready = scope.reading ? translatable.slice(0, -1).filter(block => block !== unfinished) : translatable;
          const pending = ready.filter(block => sent.get(block.id) !== block.text);
          const queuedCount = [...sent.keys()].filter(id => !completedBlocks.has(id)).length;
          const deferredPages = !input.chapterId
            ? (document.chapters?.filter(item => item.parsed === false).reduce((sum, item) => sum + Math.max(1, (item.endPage ?? item.startPage ?? 1) - (item.startPage ?? 1) + 1), 0) ?? 0)
            : 0;
          const parsedPages = Math.max(1, (document.pageCount ?? 1) - deferredPages);
          const deferredEstimate = deferredPages > 0 ? Math.round(Math.max(1, translatable.length) * deferredPages / parsedPages) : 0;
          job.total = completedBlocks.size + queuedCount + pending.length + translatable.length - ready.length + (scope.reading ? unreadEstimate(document) : 0) + deferredEstimate;
          advance(job);
          if (!pending.length) {
            if (!scope.reading && !hasMoreDeferred) break;
            if (scope.reading) await delay(PAGE_WAIT_MS, undefined, { signal: controller.signal });
          } else {
            let jointGlossary = false;
            if (!glossaryChecked && (jobProvider.translateWithGlossary || jobProvider.extractGlossary)) {
              const maxSegments = jobProvider.batch?.maxSegments ?? 8;
              const maxCharacters = jobProvider.batch?.maxCharacters ?? 3500;
              const pendingCharacters = pending.reduce((sum, block) => sum + block.text.length, 0);
              const multiChapterBook = isBookDocument(document) && (document.chapters?.length ?? 0) >= 2;
              const wholeTranslatable = multiChapterBook ? translatableBlocks(document.blocks).length : job.total;
              if (wholeTranslatable > maxSegments || pendingCharacters > maxCharacters) {
                glossaryChecked = true;
                const cached = store.get(glossaryCacheKey);
                if (cached !== undefined && hasPlainTerms(cached)) {
                  glossary = cached || undefined;
                } else if (multiChapterBook && jobProvider.extractGlossary) {
                  // Books sample across chapters once so every chapter shares consistent terminology.
                  const sample = bookGlossarySample(document.blocks, document.name, document.chapters, document.metadata);
                  if (sample.trim()) {
                    try {
                      glossary = await jobProvider.extractGlossary(sample, input.sourceLanguage ?? 'auto', input.targetLanguage, controller.signal);
                      if (glossary) store.set(glossaryCacheKey, glossary);
                    } catch (error) {
                      if (controller.signal.aborted) throw error;
                    }
                  }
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
              } else if (!scope.reading) {
                glossaryChecked = true;
              }
            }
            // When extracting a joint glossary during progressive parsing, send only a lean Batch 0 (up to 6 blocks / 2.4k chars)
            // so glossary + Page 1 return fast and leftover blocks merge into balanced full batches with pages 3+.
            // For CLI providers (high per-call fixed prompt overhead), hold back tiny trailing remainders while more pages
            // are still being parsed so they coalesce with the next MinerU chunk instead of burning an extra CLI call.
            let selected = pending;
            if (jointGlossary && scope.reading) {
              const limit = Math.min(jobProvider.batch?.maxSegments ?? 6, 6);
              selected = [];
              let chars = 0;
              for (const block of pending) {
                if (selected.length && (selected.length >= limit || chars + block.text.length > 2400)) break;
                selected.push(block);
                chars += block.text.length;
              }
            } else if (!jointGlossary && scope.reading && CLI_KINDS.includes(jobProvider.kind)) {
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
                // Its text has grown and was sent again meanwhile: that translation is the one to keep.
                if (sent.get(block.id) !== block.text) continue;
                completedBlocks.add(block.id);
                const text = assembleTranslation(block, segments);
                if (text !== undefined) units[block.id] = text;
              }
              job.completed = completedBlocks.size;
              advance(job);
              notifyJob(job.id);
              // Saves run one after another, so an older batch never lands after a newer one.
              saving = saving.then(() => commit(units));
              return saving;
            };
            const baseContext = glossary
              ? [titleContext(document.blocks, document.name, 160, document.metadata), glossary].filter(Boolean).join('\n\n')
              : jointGlossary
                ? titleContext(document.blocks, document.name, 160, document.metadata)
                : documentContext(document.blocks, document.name, 1500, document.metadata) || undefined;
            const localContexts = blockContexts(document.blocks, 220, document.chapters);
            const wave = (async () => {
              const result = await jobBroker.translate({
                targetLanguage: input.targetLanguage,
                sourceLanguage: input.sourceLanguage,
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
            if (jointGlossary || !scope.reading) await wave;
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
    }).finally(() => {
      controllers.delete(job.id);
      if (activeTranslations.get(translationKey)?.controller === controller) activeTranslations.delete(translationKey);
      notifyJob(job.id);
    });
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
  app.post('/api/jobs/:id/cancel', (request, response) => {
    const job = jobs.get(request.params.id);
    if (!job) { response.status(404).json({ error: 'Job not found' }); return; }
    if (job.status === 'queued' || job.status === 'running') { controllers.get(job.id)?.abort(new Error('Translation cancelled')); job.status = 'cancelled'; notifyJob(job.id); }
    response.json(job);
  });
  app.get('/api/documents/:id/export', async (request, response) => {
    const record = await store.load(request.params.id);
    if (!record) { response.status(404).json({ error: 'Document not found' }); return; }
    const selected = typeof request.query.targetLanguage === 'string' ? request.query.targetLanguage : record.latestLanguage || 'unknown';
    const format = request.query.format === 'md' ? 'md' : request.query.format === 'epub' ? 'epub' : 'html';
    const mode = request.query.mode === 'translated' ? 'translated' : request.query.mode === 'source' ? 'source' : 'bilingual';
    const allowPartial = request.query.allowPartial === 'true';
    const chapterId = typeof request.query.chapterId === 'string' && request.query.chapterId ? request.query.chapterId : undefined;
    const chapter = chapterId ? record.document.chapters?.find(item => item.id === chapterId) : undefined;
    if (chapterId && !chapter) { response.status(404).json({ error: 'Chapter not found' }); return; }
    if (chapter?.parsed === false) { response.status(409).json({ error: 'This chapter has not been parsed yet. Open or translate it first.' }); return; }
    if (record.document.parsing && !allowPartial) {
      const { pages, total } = record.document.parsing;
      response.status(409).json({
        error: `Document is still being read (${pages}/${total} pages). Wait for reading to finish or explicitly export with allowPartial=true.`,
        code: 'parsing_incomplete',
      });
      return;
    }
    const unread = chapter ? 0 : record.document.chapters?.filter(item => item.parsed === false).length ?? 0;
    if (unread && !allowPartial) {
      response.status(409).json({ error: `${unread} chapters have not been parsed yet. Complete book translation or explicitly export with allowPartial=true.`, code: 'parsing_incomplete' });
      return;
    }
    const [start, end] = chapter ? [chapter.startBlock, chapter.endBlock] : [0, record.document.blocks.length];
    const units = record.translations[selected]?.units || {};
    const missing = mode === 'source' ? [] : translatableBlocks(record.document.blocks, start, end).filter(block => units[block.id] === undefined);
    if (missing.length && !allowPartial) {
      response.status(409).json({
        error: `${missing.length} blocks are untranslated. Complete translation or explicitly export with allowPartial=true.`,
        code: 'translation_incomplete',
        missing: missing.length,
      });
      return;
    }
    const filename = exportFilename(chapterId ? record.document.name.replace(/(\.[^.]+)?$/, (extension = '') => `-${chapterId}${extension}`) : record.document.name, selected, mode, format);
    response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    // Only the images this export shows.
    const files = new Map<string, Buffer>();
    const names = new Set(record.document.blocks.slice(start, end).flatMap(block => block.asset && usesAssetImage(block) ? [block.asset] : []));
    if (format === 'epub' && record.document.metadata?.coverAsset) names.add(record.document.metadata.coverAsset);
    for (const name of names) {
      const path = store.assetPath(record.document.id, name);
      const bytes = path ? await readFile(path).catch(() => undefined) : undefined;
      if (bytes?.length) files.set(name, bytes);
    }
    if (format === 'epub') {
      response.type('application/epub+zip');
      response.send(exportEpub(record, selected, mode, files, { chapterId }));
      return;
    }
    response.type(format === 'md' ? 'text/markdown' : 'text/html');
    response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'");
    // Figures are embedded so the exported file stands alone.
    const images = new Map<string, string>();
    const assetWidthsPt = new Map<string, number>();
    for (const [name, bytes] of files) {
      images.set(name, `data:${assetMimeType(name)};base64,${bytes.toString('base64')}`);
      const inferred = inferAssetWidthPt(name, bytes);
      if (inferred !== undefined) assetWidthsPt.set(name, inferred);
    }
    response.send(exportDocument(record, selected, format, mode, images, assetWidthsPt, { chapterId }));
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
