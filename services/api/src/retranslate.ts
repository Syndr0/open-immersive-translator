import { TranslationBroker, assembleTranslation, blockContexts, documentContext, splitRich, titleContext, translatableBlocks, translationSegments, type DocumentBlock, type Provider, type TranslationCache } from '@oit/core';
import { hasPlainTerms } from './cli-process.ts';
import { glossaryKey } from './provider.ts';
import type { Store } from './store.ts';

interface Type { em: number; strong: number; code: number; lines: number; stray: number; length: number }
/** What a text sets apart: its italic, bold and code passages and its lines; `stray` counts marks that would show as characters. */
function typeOf(text: string): Type {
  const type: Type = { em: 0, strong: 0, code: 0, lines: text.split('\n').length, stray: 0, length: 0 };
  let last = { em: false, strong: false };
  for (const part of splitRich(text)) {
    // A formula inside a passage does not end it.
    if (part.kind === 'text') {
      if (part.code) type.code++;
      else type.stray += (part.value.match(/[*`]/g) ?? []).length;
      type.length += part.value.replace(/\s/g, '').length;
    }
    const em = Boolean(part.em), strong = Boolean(part.strong);
    if (em && !last.em) type.em++;
    if (strong && !last.strong) type.strong++;
    last = { em, strong };
  }
  return type;
}
/** How much of the type of the source a translation has lost; 0 when all of it is there. */
function missing(source: string, translation: string): number {
  const from = typeOf(source), to = typeOf(translation);
  const lines = from.lines > 1 && to.lines !== from.lines ? Math.max(1, from.lines - to.lines) : 0;
  return Math.max(0, from.em - to.em) + Math.max(0, from.strong - to.strong) + Math.max(0, from.code - to.code) + lines;
}

/** Whether a translation lacks italics, bold, code or line breaks that its source has, or is not there at all. */
export const lacksType = (source: string, translation: string | undefined) => translation === undefined || missing(source, translation) > 0;

/** Whether a new translation may take the place of the old one: it keeps more of the type, and is as complete and as clean. */
export function improves(source: string, old: string | undefined, next: string): boolean {
  if (!next.trim()) return false;
  if (old === undefined) return true;
  const before = typeOf(old), after = typeOf(next);
  return missing(source, next) < missing(source, old) && after.stray <= Math.max(before.stray, typeOf(source).stray)
    && after.length >= before.length * 0.6 && after.length <= before.length * 1.7 + 20;
}

export interface Retranslated { wanted: number; replaced: number;
  /** Blocks that still lack some of the type of their source. */
  partial: number; failed: number }

/**
 * Translates again only the blocks whose translation lacks type the source has, with the glossary the document was
 * translated with. Each translation is replaced as its better one arrives; what does not improve, or fails, stays.
 */
export async function retranslate(store: Store, provider: Provider, id: string, language: string, options: { limit?: number; dryRun?: boolean; signal?: AbortSignal; onProgress?: (done: Retranslated) => void } = {}): Promise<Retranslated | undefined> {
  const record = await store.load(id);
  const units = record?.translations[language]?.units;
  if (!record || !units || record.document.parsing) return undefined;
  const { document } = record;
  const wanted = translatableBlocks(document.blocks).filter(block => lacksType(block.text, units[block.id])).slice(0, options.limit);
  const done: Retranslated = { wanted: wanted.length, replaced: 0, partial: 0, failed: 0 };
  if (options.dryRun || !wanted.length) return done;

  const saved = store.get(glossaryKey(provider, undefined, language, document.sourceHash));
  const glossary = saved && hasPlainTerms(saved) ? saved : undefined;
  const context = glossary
    ? [titleContext(document.blocks, document.name, 160, document.metadata), glossary].filter(Boolean).join('\n\n')
    : documentContext(document.blocks, document.name, 1500, document.metadata) || undefined;
  const segmentContext = blockContexts(document.blocks, 220, document.chapters);
  // An answer from before is what is being replaced, so only new ones are remembered.
  const cache: TranslationCache = { get: () => undefined, set: (key, value) => store.set(key, value) };
  const broker = new TranslationBroker(provider, cache);
  const replaced = new Set<string>();
  let saving: Promise<unknown> = Promise.resolve();
  const run = async (blocks: DocumentBlock[]) => {
    const settled = new Set<string>();
    const collect = (results: ReadonlyArray<{ id: string; text: string }>) => {
      const texts = new Map(results.map(result => [result.id, result.text])), better: Record<string, string> = {};
      for (const block of blocks) {
        const text = settled.has(block.id) ? undefined : assembleTranslation(block, texts);
        if (text === undefined) continue;
        settled.add(block.id);
        if (improves(block.text, units[block.id], text)) { better[block.id] = units[block.id] = text; replaced.add(block.id); }
      }
      done.replaced = replaced.size;
      if (Object.keys(better).length) saving = saving.then(() => store.saveUnits(id, language, better));
      options.onProgress?.({ ...done });
    };
    const result = await broker.translate({ targetLanguage: language, context, glossary, segmentContext, segments: blocks.flatMap(translationSegments) }, options.signal, snapshot => collect(snapshot.results));
    collect(result.results);
    await saving;
    return result.errors.length;
  };
  done.failed = await run(wanted);
  // A model now and then drops a mark or a line: those few get one more try, and then keep the better of what they have.
  const again = wanted.filter(block => lacksType(block.text, units[block.id]));
  if (again.length) done.failed = await run(again);
  done.partial = wanted.filter(block => lacksType(block.text, units[block.id])).length;
  return done;
}
