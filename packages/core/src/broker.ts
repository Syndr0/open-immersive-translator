import { createHash } from 'node:crypto';
import { mixesDollarAmounts, peelInlineWrappers, protect, restore, splitText } from './protection.ts';
import type { Provider, ProviderResult, TranslationCache, TranslationRequest, TranslationResponse, TranslationResult } from './types.ts';

export class MemoryCache implements TranslationCache {
  private values = new Map<string, string>();
  constructor(private maximum = 10_000) {}
  get(key: string) { return this.values.get(key); }
  set(key: string, value: string) {
    this.values.delete(key); this.values.set(key, value);
    if (this.values.size > this.maximum) this.values.delete(this.values.keys().next().value!);
  }
}

/**
 * The translations of one long block's parts, in order. Where the source parts met at a space,
 * the translations are kept apart by one, except in languages written without spaces
 * between sentences: translators drop the space at the end of a part.
 */
function joinParts(sources: string[], translations: Array<string | undefined>, target: string): string {
  const unspaced = /^(?:zh|ja|yue|lzh)(?:-|$)/i.test(target);
  return translations.reduce<string>((joined, part = '', index) => {
    if (!index) return part;
    const seam = /\s$/.test(sources[index - 1]!) || /^\s/.test(sources[index]!);
    return joined + (seam && !unspaced && !/\s$/.test(joined) && !/^\s/.test(part) ? ' ' : '') + part;
  }, '');
}

function unmask(text: string, values: string[]): string {
  return text.replace(/⟪OIT_(\d+)⟫/g, (_match, index: string) => values[Number(index)] ?? '');
}

function precedingTail(text: string, maximum = 220): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= maximum) return compact;
  const slice = compact.slice(-maximum);
  const space = slice.indexOf(' ');
  return space > 0 && space < slice.length / 2 ? `…${slice.slice(space + 1)}` : `…${slice}`;
}

/** Blocks with no natural-language words outside protected tokens (bare URLs/DOIs/math/numbers) or stock boilerplate skip the model. */
function isLiteralPassthrough(raw: string, encodedText: string): boolean {
  const trimmed = raw.trim();
  if (/^(?:©\s*(?:The\s+)?Author|doi:\s*\S+$|check for updates$)/i.test(trimmed)) return true;
  const prose = encodedText.replace(/⟪OIT_\d+⟫/g, '');
  return !/\p{L}/u.test(prose);
}

/** Packs chunks greedily in order into the minimum possible number of batches. */
function greedyBatches<T extends { text: string }>(chunks: T[], maxSegments: number, maxCharacters: number): T[][] {
  const batches: T[][] = [];
  let batch: T[] = [], characters = 0;
  for (const chunk of chunks) {
    if (batch.length && (batch.length >= maxSegments || characters + chunk.text.length > maxCharacters)) {
      batches.push(batch); batch = []; characters = 0;
    }
    batch.push(chunk); characters += chunk.text.length;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

/**
 * Re-balances contiguous batches across the exact same minimum batch count to minimize the
 * heaviest batch's character length. Keeps document order, obeys segment/character budgets,
 * and adds zero extra provider calls (zero extra prompt/framework tokens).
 */
export function balanceBatches<T extends { text: string }>(chunks: T[], maxSegments: number, maxCharacters: number): T[][] {
  const greedy = greedyBatches(chunks, maxSegments, maxCharacters);
  const count = greedy.length;
  const n = chunks.length;
  if (count <= 1 || n <= count) return greedy;
  const prefix = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i]! + chunks[i]!.text.length;
  if (n <= 400 && count <= 32) {
    const dp: number[][] = Array.from({ length: count + 1 }, () => new Array<number>(n + 1).fill(Infinity));
    const prev: Int32Array[] = Array.from({ length: count + 1 }, () => new Int32Array(n + 1).fill(-1));
    dp[0]![0] = 0;
    for (let b = 1; b <= count; b++) {
      const maxI = n - (count - b);
      for (let i = b; i <= maxI; i++) {
        let best = Infinity, bestJ = -1;
        const minJ = Math.max(b - 1, i - maxSegments);
        for (let j = i - 1; j >= minJ; j--) {
          const chars = prefix[i]! - prefix[j]!;
          if (j < i - 1 && chars > maxCharacters) break;
          const prior = dp[b - 1]![j]!;
          if (prior === Infinity) continue;
          const worst = prior > chars ? prior : chars;
          if (worst < best) { best = worst; bestJ = j; }
        }
        dp[b]![i] = best;
        prev[b]![i] = bestJ;
      }
    }
    if (dp[count]![n]! < Infinity) {
      const balanced: T[][] = new Array(count);
      let cursor = n;
      for (let b = count; b >= 1; b--) {
        const start = prev[b]![cursor]!;
        balanced[b - 1] = chunks.slice(start, cursor);
        cursor = start;
      }
      return balanced;
    }
  }
  return greedy;
}

export class TranslationBroker {
  private active = 0;
  private waiters: Array<{ ready: () => void; abort: () => void; signal: AbortSignal }> = [];
  constructor(readonly provider: Provider, private cache: TranslationCache = new MemoryCache(), private concurrency = Math.max(1, Math.min(16, provider.concurrency ?? 2))) {}

  async translate(request: TranslationRequest, signal: AbortSignal = new AbortController().signal, onProgress?: (snapshot: TranslationResponse) => void): Promise<TranslationResponse> {
    const results = new Map<string, TranslationResult>();
    const errors = new Map<string, { id: string; message: string }>();
    const ids = new Set<string>();
    for (const segment of request.segments) {
      if (ids.has(segment.id)) throw new Error('Segment IDs must be unique');
      ids.add(segment.id);
    }
    const maxSegments = this.provider.batch?.maxSegments ?? 1;
    const maxCharacters = this.provider.batch?.maxCharacters ?? 3500;
    const targetCharacters = this.provider.batch?.targetCharacters ?? maxCharacters;
    if (!Number.isSafeInteger(maxSegments) || maxSegments < 1 || !Number.isSafeInteger(maxCharacters) || maxCharacters < 2 || !Number.isSafeInteger(targetCharacters) || targetCharacters < 2) throw new Error('Provider batch limits must be positive integers with at least 2 characters');
    const metadata = { provider: this.provider.kind, model: this.provider.model };
    let extractedGlossary: string | undefined;
    const snapshot = (): TranslationResponse => ({ ...metadata,
      results: request.segments.flatMap(segment => { const result = results.get(segment.id); return result ? [{ ...result }] : []; }),
      errors: request.segments.flatMap(segment => { const error = errors.get(segment.id); return error ? [{ ...error }] : []; }),
      ...(extractedGlossary ? { glossary: extractedGlossary } : {}),
    });
    const emit = () => {
      // Observers receive independent cumulative values and cannot fail translation.
      try { onProgress?.(snapshot()); } catch { /* An observer does not own provider work. */ }
    };
    const cacheKeyFor = (text: string, glossary?: string) => createHash('sha256').update(JSON.stringify([
      mixesDollarAmounts(text) ? 'v2' : 'v1', this.provider.cacheNamespace ?? this.provider.kind, this.provider.model,
      request.sourceLanguage ?? 'auto', request.targetLanguage,
      ...(glossary ? [glossary] : request.context ? ['context', request.context] : []),
      text,
    ])).digest('hex');
    interface Alias { id: string; prefix: string; suffix: string }
    interface Work {
      key: string; sourceText: string; aliases: Alias[]; encoded: ReturnType<typeof protect>;
      parts: string[]; translated: Array<string | undefined>; remaining: number; settled: boolean;
    }
    interface Chunk { id: string; text: string; index: number; work: Work }
    // Deduplicate only inside this request. Independent callers own cancellation.
    const workByKey = new Map<string, Work>();
    const chunks: Chunk[] = [];
    const fail = (work: Work, error: unknown) => {
      if (work.settled) return;
      work.settled = true;
      for (const alias of work.aliases) errors.set(alias.id, { id: alias.id, message: error instanceof Error ? error.message : 'Translation failed' });
      emit();
    };
    let immediateUpdates = 0;
    for (const segment of request.segments) {
      try {
        signal.throwIfAborted();
        if (!segment.text.trim()) { results.set(segment.id, { ...segment, cached: true }); immediateUpdates++; continue; }
        const { prefix, core, suffix } = peelInlineWrappers(segment.text);
        if (!core.trim()) { results.set(segment.id, { ...segment, cached: true }); immediateUpdates++; continue; }
        const key = cacheKeyFor(core, request.glossary);
        const cached = this.cache.get(key);
        if (cached !== undefined) { results.set(segment.id, { id: segment.id, text: `${prefix}${cached}${suffix}`, cached: true }); immediateUpdates++; continue; }
        const alias: Alias = { id: segment.id, prefix, suffix };
        const existing = workByKey.get(key);
        if (existing) { existing.aliases.push(alias); continue; }
        const encoded = protect(core);
        if (isLiteralPassthrough(core, encoded.text)) { results.set(segment.id, { ...segment, cached: true }); immediateUpdates++; continue; }
        const parts = splitText(encoded.text, Math.min(3500, maxCharacters));
        const work: Work = { key, sourceText: core, aliases: [alias], encoded, parts, translated: new Array(parts.length), remaining: parts.length, settled: false };
        workByKey.set(key, work);
        for (let index = 0; index < parts.length; index++) chunks.push({ id: `${segment.id}:${index}`, text: parts[index]!, index, work });
      } catch (error) {
        errors.set(segment.id, { id: segment.id, message: error instanceof Error ? error.message : 'Translation failed' }); immediateUpdates++;
      }
    }
    if (immediateUpdates) emit();
    const batches: Chunk[][] = [];
    const jointFirst = Boolean(request.extractGlossary && this.provider.translateWithGlossary);
    // Batches are packed to the provider's soft target; one paragraph over it still travels whole.
    const packCharacters = Math.min(maxCharacters, targetCharacters);
    let tailStart = 0;
    if (jointFirst && chunks.length) {
      // Keep Batch 0 lean (title + abstract) so Page 1 & glossary unlock parallel batches quickly.
      const firstMaxSegments = Math.min(maxSegments, 6);
      const firstMaxChars = Math.min(packCharacters, 2400);
      const firstBatch: Chunk[] = [];
      let characters = 0;
      for (const chunk of chunks) {
        if (firstBatch.length && (firstBatch.length >= firstMaxSegments || characters + chunk.text.length > firstMaxChars)) break;
        firstBatch.push(chunk); characters += chunk.text.length;
      }
      batches.push(firstBatch);
      tailStart = firstBatch.length;
    }
    if (tailStart < chunks.length) batches.push(...balanceBatches(chunks.slice(tailStart), maxSegments, packCharacters));
    const markers = (value: string) => JSON.stringify((value.match(/⟪OIT_\d+⟫/g) ?? []).sort());
    const commitChunk = (chunk: Chunk, output: ProviderResult) => {
      const work = chunk.work;
      if (work.settled) return;
      try {
        if ('error' in output) throw new Error(output.error);
        const text = output.text;
        // Validate each identified chunk before combining the original block.
        if (markers(text) !== markers(chunk.text)) throw new Error('Provider changed or omitted a protected math/code/link token');
        work.translated[chunk.index] = text; work.remaining--;
        if (!work.remaining) {
          const restored = restore(joinParts(work.parts, work.translated, request.targetLanguage), work.encoded);
          signal.throwIfAborted();
          const effectiveKey = extractedGlossary && !request.glossary ? cacheKeyFor(work.sourceText, extractedGlossary) : work.key;
          this.cache.set(effectiveKey, restored);
          work.settled = true;
          for (const alias of work.aliases) results.set(alias.id, { id: alias.id, text: `${alias.prefix}${restored}${alias.suffix}`, cached: false });
          emit();
        }
      } catch (error) { fail(work, error); }
    };
    const runBatch = async (currentBatch: Chunk[], withGlossary: boolean, extraContext?: string) => {
      try {
        await this.withPermit(async () => {
          signal.throwIfAborted();
          const pending = currentBatch.filter(chunk => !chunk.work.settled);
          if (!pending.length) return;
          const first = pending[0]!;
          let local = request.segmentContext?.[first.work.aliases[0]!.id];
          if (first.index > 0) {
            const prior = precedingTail(unmask(first.work.parts[first.index - 1]!, first.work.encoded.values));
            const headers = local?.split('\n').filter(line => line.startsWith('Chapter: ') || line.startsWith('Section: ')) ?? [];
            local = [...headers, prior ? `Preceding text: ${prior}` : ''].filter(Boolean).join('\n') || local;
          }
          const batchContext = [request.context, extraContext, local].filter(Boolean).join('\n\n') || undefined;
          const byChunkId = new Map(pending.map(chunk => [chunk.id, chunk]));
          const streamed = new Set<string>();
          const onStreamResult = (output: ProviderResult) => {
            if (signal.aborted || !output || typeof output.id !== 'string') return;
            const chunk = byChunkId.get(output.id);
            if (!chunk || streamed.has(output.id)) return;
            if ('error' in output) {
              if (typeof output.error !== 'string' || !output.error.trim() || 'text' in output) return;
            } else if (typeof output.text !== 'string' || !output.text.trim()) return;
            streamed.add(output.id);
            commitChunk(chunk, output);
          };
          let outputs: ProviderResult[];
          if (withGlossary && this.provider.translateWithGlossary) {
            const reply = await this.provider.translateWithGlossary(pending.map(({ id, text }) => ({ id, text })), request.sourceLanguage ?? 'auto', request.targetLanguage, signal, batchContext);
            outputs = reply.results;
            if (reply.glossary) extractedGlossary = reply.glossary;
          } else {
            outputs = await this.provider.translate(pending.map(({ id, text }) => ({ id, text })), request.sourceLanguage ?? 'auto', request.targetLanguage, signal, batchContext, onStreamResult);
          }
          signal.throwIfAborted();
          const expected = new Set(pending.map(chunk => chunk.id));
          const byId = new Map<string, ProviderResult>();
          if (!Array.isArray(outputs) || outputs.length !== pending.length) throw new Error('Provider returned missing, duplicate or mismatched segment IDs');
          for (const output of outputs) {
            if (!output || typeof output.id !== 'string' || !expected.has(output.id) || byId.has(output.id)) throw new Error('Provider returned missing, duplicate or mismatched segment IDs');
            if ('error' in output) {
              if (typeof output.error !== 'string' || !output.error.trim() || 'text' in output) throw new Error('Provider returned an invalid segment error');
            } else if (typeof output.text !== 'string' || !output.text.trim()) throw new Error('Provider returned missing, duplicate or mismatched segment IDs');
            byId.set(output.id, output);
          }
          for (const chunk of pending) {
            if (streamed.has(chunk.id)) continue;
            commitChunk(chunk, byId.get(chunk.id)!);
          }
        }, signal);
      } catch (error) { for (const chunk of currentBatch) fail(chunk.work, error); }
    };
    if (request.extractGlossary && this.provider.translateWithGlossary && batches.length) {
      await runBatch(batches[0]!, true);
      await Promise.all(batches.slice(1).map(next => runBatch(next, false, extractedGlossary)));
    } else {
      await Promise.all(batches.map(next => runBatch(next, false)));
    }
    return snapshot();
  }

  private async withPermit<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    if (this.active >= this.concurrency) await new Promise<void>((resolve, reject) => {
      const waiter = {
        signal,
        ready: () => { signal.removeEventListener('abort', waiter.abort); resolve(); },
        abort: () => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(signal.reason);
        },
      };
      this.waiters.push(waiter);
      signal.addEventListener('abort', waiter.abort, { once: true });
    }); else this.active++;
    try { return await work(); }
    finally { const next = this.waiters.shift(); if (next) next.ready(); else this.active--; }
  }
}
