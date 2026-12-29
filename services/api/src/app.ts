import express from 'express';
import cors from 'cors';
import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { MemoryCache, TranslationBroker, assembleTranslation, blockContexts, bookGlossarySample, chapterProgress, documentContext, glossarySample, isBookDocument, isPendingFormula, isTranslatable, protect, restore, titleContext, translationSegments, type DocumentKind, type Provider, type TranslationJob, type TranslationResponse } from '@oit/core';
import { ClientError } from './errors.ts';
import type { SourceDocument } from '@oit/core';
import type { ParsedDocument } from './parser.ts';
import { Store, assetMimeType } from './store.ts';
import { parseDocument, parsePdfChapter, parserKey, sourceHash, spliceChapterBlocks } from './parser.ts';
import { MineruService } from './mineru.ts';
import { providerFromEnv } from './provider.ts';
import { exportDocument, exportEpub, usesAssetImage } from './export.ts';
import katex from 'katex';
import { PROVIDER_KINDS, SettingsFile, forWebsites, listModels, mergeProviderSettings, modelOf, providerInput, publicProviderSettings, serviceSwitch, settingsFromEnv, settingsToEnv, type ProviderSettings } from './settings.ts';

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
  // Websites never go to a CLI: they share the documents' service when it suits them,
  // and otherwise use the last other service chosen.
  const websiteProviderFor = (documents: Provider): Provider => {
    if (forWebsites(documents.kind)) return documents;
    const settings = saved ?? settingsFromEnv(env);
    try { return providerFromEnv(settingsToEnv(settings, env, settings.websiteKind)); }
    catch { return providerFromEnv({ ...env, TRANSLATION_PROVIDER: 'microsoft-free' }); }
  };
  let websiteProvider = websiteProviderFor(provider);
  let websiteBroker = websiteProvider === provider ? broker : new TranslationBroker(websiteProvider, store);
  const useProvider = (next: Provider) => {
    provider = next; broker = new TranslationBroker(provider, store);
    websiteProvider = websiteProviderFor(provider);
    websiteBroker = websiteProvider === provider ? broker : new TranslationBroker(websiteProvider, store);
  };
  const describe = (value: Provider) => ({ kind: value.kind, model: value.model, configured: value.configured });
  const providerSettings = (): ProviderSettings => saved ?? settingsFromEnv(env);
  const settingsView = () => ({
    active: describe(provider), website: describe(websiteProvider),
    source: saved ? 'saved' : 'environment', provider: publicProviderSettings(providerSettings()),
  });
  const jobs = new Map<string, TranslationJob>();
  const controllers = new Map<string, AbortController>();
  const generations = new Map<string, number>();
  const activeTranslations = new Map<string, AbortController>();
  // PDFs still being read in the background, by document, so a delete or shutdown stops them.
  const parsing = new Map<string, AbortController>();
  const parsingDocuments = new Set<AbortController>();
  const chapterParses = new Map<string, Promise<SourceDocument | undefined>>();

  /** Parses one deferred chapter of a large PDF textbook on demand, deduplicating concurrent requests. */
  async function ensureChapterParsed(id: string, chapterId: string, signal?: AbortSignal): Promise<SourceDocument | undefined> {
    const record = await store.load(id);
    if (!record) return undefined;
    const chapter = record.document.chapters?.find(item => item.id === chapterId);
    if (!chapter) throw new ClientError('Chapter not found', 404);
    if (chapter.parsed !== false) return record.document;
    const key = `${id}:${chapterId}`;
    const existing = chapterParses.get(key);
    if (existing) return existing;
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
    chapterParses.set(key, work);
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

  app.get('/api/health', (_request, response) => response.json({ ok: true, version, provider: describe(provider), website: describe(websiteProvider) }));
  // Settings can redirect where text and API keys are sent, so only the app's own
  // pages and local tools may change them; browser extensions may not.
  const appOnly: express.RequestHandler = (request, response, next) => {
    if (request.get('Origin')?.startsWith('chrome-extension://')) { response.status(403).json({ error: 'Change translation settings in the app' }); return; }
    next();
  };
  const candidateProvider = (input: unknown) => {
    const settings = mergeProviderSettings(providerSettings(), providerInput.parse(input));
    try { return { settings, provider: providerFromEnv(settingsToEnv(settings, env)) }; }
    catch (error) { throw new ClientError(error instanceof Error ? error.message : 'Invalid provider settings'); }
  };
  const adoptSettings = async (next: { settings: ProviderSettings; provider: Provider }) => {
    await settingsFile.save(next.settings);
    saved = next.settings; useProvider(next.provider);
  };
  const isConfigured = (settings: ProviderSettings) => { try { return providerFromEnv(settingsToEnv(settings, env)).configured; } catch { return false; } };
  const modelsOf = (settings: ProviderSettings) => listModels(settings, AbortSignal.timeout(6_000)).catch(() => [] as string[]);
  // The services and models a quick switch offers: every service that is set up, and the
  // models the active one lists. Read-only and without keys, so the extension may ask too.
  // For websites (the extension) the list leaves out the CLIs.
  const serviceChoices = async (website: boolean) => {
    const current = providerSettings();
    const active = website ? websiteProvider : provider;
    const listed = { ...current, kind: active.kind };
    const models = await modelsOf(listed);
    const model = modelOf(current, active.kind);
    return {
      active: describe(active),
      services: PROVIDER_KINDS.filter(kind => !website || forWebsites(kind)).map(kind => ({ kind, model: modelOf(current, kind), configured: isConfigured({ ...current, kind }) })),
      models: model && !models.includes(model) && models.length ? [model, ...models] : models,
    };
  };
  const forWebsite = (request: express.Request) => request.query.for === 'website' || Boolean(request.get('Origin')?.startsWith('chrome-extension://'));
  app.get('/api/settings', (_request, response) => response.json(settingsView()));
  app.get('/api/settings/services', async (request, response) => response.json(await serviceChoices(forWebsite(request))));
  app.put('/api/settings/provider/active', async (request, response) => {
    const { kind, model, for: scope } = serviceSwitch.parse(request.body);
    const website = scope === 'website' || forWebsite(request);
    if (website && !forWebsites(kind)) throw new ClientError('The Codex and Antigravity CLIs translate documents, not websites. Choose another service for websites.');
    const current = providerSettings();
    if (model !== undefined && model !== modelOf(current, kind) && !(await modelsOf({ ...current, kind })).includes(model)) throw new ClientError('Choose one of the models this service lists, or set the model in Translation settings.');
    const next = candidateProvider(model === undefined || !['ollama', 'compatible', 'codex', 'antigravity'].includes(kind) ? { kind } : { kind, [kind]: { model } });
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
  app.delete('/api/settings/provider', appOnly, async (_request, response) => {
    const next = providerFromEnv(env);
    await settingsFile.save(undefined);
    saved = undefined; useProvider(next);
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
      });
      controller.signal.throwIfAborted();
      job.result = result;
      job.completed = input.segments.length;
      job.progress = 1;
      job.status = 'completed';
    })().catch(error => {
      if (controller.signal.aborted) job.status = 'cancelled';
      else { job.status = 'failed'; job.error = error instanceof Error ? error.message : 'Translation failed'; }
    }).finally(() => controllers.delete(job.id));
  });
  app.post('/api/documents', express.raw({ type: 'application/octet-stream', limit: '150mb' }), async (request, response) => {
    if (!Buffer.isBuffer(request.body)) { response.status(415).json({ error: 'Upload raw bytes with Content-Type: application/octet-stream' }); return; }
    let name: string;
    try { name = decodeURIComponent(request.get('X-File-Name') || 'document.txt').split(/[\\/]/).pop()!.replace(/[\x00-\x1f]/g, '').slice(0, 200); }
    catch { response.status(400).json({ error: 'Invalid filename encoding' }); return; }
    const rawKind = request.get('X-Document-Kind');
    const kind: DocumentKind | undefined = rawKind === 'book' || rawKind === 'document' ? rawKind : undefined;
    const input = request.body;
    // The same file read by the same parser gives the same blocks: reuse them,
    // including formulas an agent has repaired since.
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
  app.get('/api/documents', async (_request, response) => { response.json({ documents: await store.list() }); });
  app.get('/api/documents/:id', async (request, response) => {
    const record = await store.load(request.params.id);
    if (!record) { response.status(404).json({ error: 'Document not found' }); return; }
    const selected = typeof request.query.targetLanguage === 'string' ? request.query.targetLanguage : record.latestLanguage;
    const allUnits = selected ? record.translations[selected]?.units ?? {} : {};
    const stats = record.document.chapters?.length ? chapterProgress(record.document.blocks, record.document.chapters, allUnits) : undefined;
    const chapterId = typeof request.query.chapterId === 'string' && request.query.chapterId ? request.query.chapterId : undefined;
    if (chapterId) {
      const chapter = record.document.chapters?.find(item => item.id === chapterId);
      if (!chapter) { response.status(404).json({ error: 'Chapter not found' }); return; }
      const blocks = record.document.blocks.slice(chapter.startBlock, chapter.endBlock);
      const units: Record<string, string> = {};
      for (const block of blocks) {
        if (Object.prototype.hasOwnProperty.call(allUnits, block.id)) units[block.id] = allUnits[block.id]!;
      }
      response.json({
        document: { ...record.document, blocks },
        translations: selected ? { targetLanguage: selected, units } : undefined,
        chapterId: chapter.id,
        totalBlocks: record.document.blocks.length,
        ...(stats ? { chapterProgress: stats } : {}),
      });
      return;
    }
    response.json({
      document: record.document,
      translations: selected ? record.translations[selected] : undefined,
      ...(stats ? { chapterProgress: stats } : {}),
    });
  });
  app.post('/api/documents/:id/chapters/:chapterId/parse', async (request, response) => {
    const updated = await ensureChapterParsed(request.params.id, request.params.chapterId);
    if (!updated) { response.status(404).json({ error: 'Document not found' }); return; }
    const record = (await store.load(request.params.id))!;
    const selected = typeof request.query.targetLanguage === 'string' ? request.query.targetLanguage : record.latestLanguage;
    const allUnits = selected ? record.translations[selected]?.units ?? {} : {};
    const stats = record.document.chapters?.length ? chapterProgress(record.document.blocks, record.document.chapters, allUnits) : undefined;
    const chapter = record.document.chapters?.find(item => item.id === request.params.chapterId);
    if (!chapter) { response.status(404).json({ error: 'Chapter not found' }); return; }
    const blocks = record.document.blocks.slice(chapter.startBlock, chapter.endBlock);
    const units: Record<string, string> = {};
    for (const block of blocks) {
      if (Object.prototype.hasOwnProperty.call(allUnits, block.id)) units[block.id] = allUnits[block.id]!;
    }
    response.json({
      document: { ...record.document, blocks },
      translations: selected ? { targetLanguage: selected, units } : undefined,
      chapterId: chapter.id,
      totalBlocks: record.document.blocks.length,
      ...(stats ? { chapterProgress: stats } : {}),
    });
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
    activeTranslations.get(translationKey)?.abort(new Error('Superseded by a newer translation'));
    const generation = (generations.get(translationKey) || 0) + 1;
    generations.set(translationKey, generation);
    const scopeFor = (doc: SourceDocument) => {
      if (!input.chapterId) return { blocks: doc.blocks, reading: Boolean(doc.parsing) };
      const chapter = doc.chapters?.find(item => item.id === input.chapterId);
      if (!chapter) return { blocks: [], reading: false };
      return { blocks: doc.blocks.slice(chapter.startBlock, chapter.endBlock), reading: Boolean(doc.parsing) && chapter.endBlock >= doc.blocks.length };
    };
    const initialScope = scopeFor(record.document);
    const initialTranslatable = initialScope.blocks.filter(isTranslatable);
    const existingUnits = input.resume ? record.translations[input.targetLanguage]?.units ?? {} : {};
    const initialDone = input.resume ? initialTranslatable.filter(block => Object.prototype.hasOwnProperty.call(existingUnits, block.id)).length : 0;
    const job: TranslationJob = {
      id: randomUUID(), status: 'queued', completed: initialDone,
      total: initialTranslatable.length + (initialScope.reading ? unreadEstimate(record.document) : 0),
      progress: 0,
      ...(input.chapterId ? { chapterId: input.chapterId } : {}),
    };
    advance(job);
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
          const translatable = scope.blocks.filter(isTranslatable);
          // While pages are still coming, the last block may continue on the next page.
          const ready = scope.reading ? translatable.slice(0, -1) : translatable;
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
              const wholeTranslatable = multiChapterBook ? document.blocks.filter(isTranslatable).length : job.total;
              if (wholeTranslatable > maxSegments || pendingCharacters > maxCharacters) {
                glossaryChecked = true;
                const cached = store.get(glossaryCacheKey);
                if (cached !== undefined) {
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
            // When extracting a joint glossary during progressive parsing, send only Batch 0 (up to 8 blocks / 4k chars)
            // so its leftover blocks merge into full batches with pages 3+ as soon as Batch 0 returns.
            let selected = pending;
            if (jointGlossary && scope.reading) {
              const limit = Math.min(jobProvider.batch?.maxSegments ?? 8, 8);
              selected = [];
              let chars = 0;
              for (const block of pending) {
                if (selected.length && (selected.length >= limit || chars + block.text.length > 4000)) break;
                selected.push(block);
                chars += block.text.length;
              }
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
    }).finally(() => { controllers.delete(job.id); if (activeTranslations.get(translationKey) === controller) activeTranslations.delete(translationKey); });
  });
  app.get('/api/jobs/:id', (request, response) => {
    const job = jobs.get(request.params.id);
    if (!job) { response.status(404).json({ error: 'Job not found; jobs are session-local and do not survive an API restart' }); return; }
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
    if (job.status === 'queued' || job.status === 'running') { controllers.get(job.id)?.abort(new Error('Translation cancelled')); job.status = 'cancelled'; }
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
    const format = request.query.format === 'md' ? 'md' : request.query.format === 'epub' ? 'epub' : 'html';
    const mode = request.query.mode === 'translated' ? 'translated' : 'bilingual';
    const chapterId = typeof request.query.chapterId === 'string' && request.query.chapterId ? request.query.chapterId : undefined;
    let scopedBlocks = record.document.blocks;
    if (chapterId) {
      const chapter = record.document.chapters?.find(item => item.id === chapterId);
      if (!chapter) { response.status(404).json({ error: 'Chapter not found' }); return; }
      if (chapter.parsed === false) { response.status(409).json({ error: 'This chapter has not been parsed yet. Open or translate it first.' }); return; }
      scopedBlocks = record.document.blocks.slice(chapter.startBlock, chapter.endBlock);
    } else if (request.query.allowPartial !== 'true' && record.document.chapters?.some(item => item.parsed === false)) {
      const unparsed = record.document.chapters.filter(item => item.parsed === false).length;
      response.status(409).json({ error: `${unparsed} chapters have not been parsed yet. Complete book translation or explicitly export with allowPartial=true.` });
      return;
    }
    const units = record.translations[selected]?.units || {};
    const missing = scopedBlocks.filter(block => isTranslatable(block) && units[block.id] === undefined);
    if (missing.length && request.query.allowPartial !== 'true') { response.status(409).json({ error: `${missing.length} blocks are untranslated. Complete translation or explicitly export with allowPartial=true.` }); return; }
    const stem = chapterId ? `${record.document.name.replace(/\.[^.]+$/, '')}-${chapterId}` : record.document.name;
    if (format === 'epub') {
      const rawImages = new Map<string, Buffer>();
      const assetNames = new Set(scopedBlocks.flatMap(block => block.asset && usesAssetImage(block) ? [block.asset] : []));
      if (record.document.metadata?.coverAsset) assetNames.add(record.document.metadata.coverAsset);
      for (const name of assetNames) {
        const path = store.assetPath(record.document.id, name);
        if (path) {
          const bytes = await readFile(path).catch(() => Buffer.alloc(0));
          if (bytes.length) rawImages.set(name, bytes);
        }
      }
      response.type('application/epub+zip');
      response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${stem.replace(/\.epub$/i, '')}.${selected}.epub`)}`);
      response.send(exportEpub(record, selected, mode, rawImages, { chapterId }));
      return;
    }
    response.type(format === 'md' ? 'text/markdown' : 'text/html');
    response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${stem}.${selected}.${format}`)}`);
    response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'");
    // Figures are embedded so the exported file stands alone.
    const images = new Map<string, string>();
    for (const block of scopedBlocks) {
      const path = block.asset && usesAssetImage(block) ? store.assetPath(record.document.id, block.asset) : undefined;
      if (path && !images.has(block.asset!)) images.set(block.asset!, `data:${assetMimeType(block.asset!)};base64,${(await readFile(path).catch(() => Buffer.alloc(0))).toString('base64')}`);
    }
    response.send(exportDocument(record, selected, format, mode, images, { chapterId }));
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
    for (const controller of parsingDocuments) controller.abort(new Error('Server shutting down'));
    mineru.close();
    await store.close();
  };
  return { app, store, get broker() { return broker; }, jobs, close };
}
