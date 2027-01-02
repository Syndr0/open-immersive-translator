import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { ProviderResult, Segment } from '@oit/core';

/** Shared by the providers that drive a signed-in agent CLI (Codex, Antigravity). */
export class CliProviderError extends Error {
  /** True only when the CLI ran and answered, but its structured translation failed validation. */
  readonly invalid: boolean;
  /** The account or service turned the call away; the same call can succeed after a wait. */
  readonly refused: boolean;
  /** Every other call would fail the same way (not signed in, plan limit used up). */
  readonly final: boolean;
  constructor(message: string, options?: { invalid?: boolean; refused?: boolean; final?: boolean }) {
    super(message);
    this.invalid = Boolean(options?.invalid);
    this.refused = Boolean(options?.refused);
    this.final = Boolean(options?.final);
  }
}

const MARKER = /⟪OIT_\d+⟫/g;

/** What one call gave: the translations to keep and the segments to ask for again. */
export interface PartialAnswer { valid: Map<string, Segment>; failed: Segment[]; firstError?: Error }

/** Normalizes batch segment IDs to short sequential keys so every equal-sized batch shares one JSON schema. */
export function toShortSegments(segments: Segment[]): { short: Segment[]; toOriginal: Map<string, string> } {
  const toOriginal = new Map<string, string>();
  const short = segments.map((segment, index) => {
    const id = `s${index}`;
    toOriginal.set(id, segment.id);
    return { id, text: segment.text };
  });
  return { short, toOriginal };
}

/** Compact indexed map {"0":"...","1":"..."} eliminates repeated id/text keys and long hashes on input & output. */
export function toIndexedMap(segments: Segment[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (let i = 0; i < segments.length; i++) map[String(i)] = segments[i]!.text;
  return map;
}

/** Splits static document context (title + glossary, cacheable prefix) from dynamic per-batch local context. */
export function splitStaticContext(context?: string): { staticContext?: string; localContext?: string } {
  const trimmed = context?.trim();
  if (!trimmed) return {};
  if (/^(?:Chapter|Section|Preceding text): /i.test(trimmed)) return { localContext: trimmed };
  const match = /\n\n(?=(?:Chapter|Section|Preceding text): )/i.exec(trimmed);
  if (!match) return { staticContext: trimmed };
  return {
    staticContext: trimmed.slice(0, match.index).trim() || undefined,
    localContext: trimmed.slice(match.index + 2).trim() || undefined,
  };
}

/** Parses a JSON object from raw model output, stripping optional markdown fences or stray wrapper prose. */
export function extractJsonObject(raw: string, label: string): unknown {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '').trim();
  try { return JSON.parse(trimmed); } catch { /* Fall back to outermost JSON object span. */ }
  const first = trimmed.indexOf('{'), last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try { return JSON.parse(trimmed.slice(first, last + 1)); } catch { /* Invalid JSON below. */ }
  }
  throw new CliProviderError(`${label} returned invalid JSON.`, { invalid: true });
}

export const GLOSSARY_INSTRUCTIONS = `Extract 12–20 concise recurring domain terms, title/method concepts, or acronyms from the excerpt for consistent translation into targetLanguage. Prefer short atomic terms over long phrases, and explicitly include recurring acronyms that stay in English (e.g. "ICL":"ICL"). Give each term the single short form for every mention, never two forms or brackets. Omit author names, citations, and numbers. Return ONLY a JSON object {"source":"target",...}.`;

export const TRANSLATION_BRIEF = `Translate each value of the input JSON object into targetLanguage accurately and fluently for academic/technical writing. Keep proper nouns, model/method/dataset names, code, citations ([12]), and numbers unchanged. Context (title, glossary, chapter, section, preceding text) is read-only reference; follow its glossary consistently and never translate context. Preserve every ⟪OIT_N⟫ marker exactly once and unchanged. Keep *emphasis* and **bold** marks around the matching words, and every line break. Return ONLY a valid JSON object with the exact same numeric keys ("0","1",...). No markdown or commentary.`;

/** The first call translates the opening of the document, so it alone can tell where a term is first mentioned. */
export const JOINT_GLOSSARY_BRIEF = `${TRANSLATION_BRIEF} These segments open the document, so introduce each abbreviated domain term once: at its first mention write the full translated term with the abbreviation in brackets, even where the source has only the abbreviation (e.g. "RAG" → "检索增强生成 (RAG)" in Chinese); from then on use the abbreviation alone. Never spell out household abbreviations (SQL, API, GPU, PDF) or names. Translate the title too, but introduce nothing in it. Also extract 12–20 concise recurring domain terms/acronyms from these segments into "g" ({"term":"translation","ICL":"ICL"}), each with the single short form for every later mention: an abbreviation is listed as itself, never with two forms or brackets. Return ONLY JSON: {"g":{...},"t":{"0":"...",...}}.`;

export function glossarySchema() {
  return {
    type: 'object', additionalProperties: false, required: ['terms'],
    properties: {
      terms: {
        type: 'array', maxItems: 30,
        items: {
          type: 'object', additionalProperties: false, required: ['source', 'target'],
          properties: { source: { type: 'string' }, target: { type: 'string' } },
        },
      },
    },
  };
}

const BRACKETED = /^(.+?)\s*[(（]\s*([^()（）]+?)\s*[)）]$/;
/** One word with at least two capitals: LLM, LLMs, RLVR, ResNet-50, Text-to-SQL. */
const ABBREVIATION = /^(?=(?:.*\p{Lu}){2})[\p{L}\d][\p{L}\d.@/+-]*$/u;

/**
 * A glossary entry with one form per term. Models like to answer "LLM" with "大语言模型 (LLM)", and
 * every batch then writes both forms at every mention, because it follows the glossary to the letter.
 */
function plainTerms(source: string, target: string): Array<[string, string]> {
  const both = BRACKETED.exec(target);
  if (!both || source === target) return [[source, target]];
  const outer = both[1]!, inner = both[2]!;
  const same = (a: string, b: string) => a.toLowerCase().replace(/s$/, '') === b.toLowerCase().replace(/s$/, '');
  if (same(outer, source)) return [[source, outer]];
  if (same(inner, source)) return [[source, ABBREVIATION.test(source) ? source : outer]];
  if (!ABBREVIATION.test(inner)) return [[source, target]];
  // "large language model (LLM)" defines two terms; "reinforcement learning" only gained a bracket.
  const defined = BRACKETED.exec(source);
  if (defined && same(defined[2]!, inner)) return [[defined[1]!, outer], [defined[2]!, defined[2]!]];
  return [[source, outer]];
}

/** Whether a saved glossary has one form per term; one saved before plainTerms existed may not. */
export function hasPlainTerms(glossary: string): boolean {
  return glossary.split('\n').every(line => {
    const cut = line.indexOf('=');
    if (cut < 1) return true;
    const source = line.slice(0, cut), target = line.slice(cut + 1);
    const terms = plainTerms(source, target);
    return terms.length === 1 && terms[0]![1] === target;
  });
}

/** Validates and formats extracted glossary entries (either {"terms":[...]} or compact {"src":"tgt"}) into a tight prompt block. */
export function formatGlossary(value: unknown, maxCharacters = 850): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const cleanLine = (raw: string) => raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  const pairs: Array<[string, string]> = [];
  if (Array.isArray((value as { terms?: unknown }).terms)) {
    for (const entry of (value as { terms: unknown[] }).terms) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as { source?: unknown; target?: unknown };
      if (typeof item.source === 'string' && typeof item.target === 'string') pairs.push([item.source, item.target]);
    }
  } else if (!Array.isArray(value)) {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (typeof v === 'string') pairs.push([k, v]);
    }
  }
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const [rawSource, rawTarget] of pairs) {
    const source = cleanLine(rawSource), target = cleanLine(rawTarget);
    if (!source || !target || source.length > 80 || target.length > 80) continue;
    if (/⟪OIT_\d+⟫/.test(source) || /⟪OIT_\d+⟫/.test(target)) continue;
    for (const [term, form] of plainTerms(source, target)) {
      const key = term.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(`${term}=${form}`);
    }
    if (lines.length >= 25) break;
  }
  if (!lines.length) return undefined;
  const header = 'Glossary:';
  const kept: string[] = [header];
  let length = header.length;
  for (const line of lines) {
    if (length + 1 + line.length > maxCharacters) break;
    kept.push(line);
    length += 1 + line.length;
  }
  return kept.length > 1 ? kept.join('\n') : undefined;
}

/** Checks a compact indexed JSON object {"0":"...","1":"..."} against inputs, in order. */
export function validateMapOutput(value: unknown, inputs: Segment[], label: string): Segment[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CliProviderError(`${label} returned an invalid structured translation.`, { invalid: true });
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== inputs.length) throw new CliProviderError(`${label} returned a mismatched translation count.`, { invalid: true });
  const outputs: Segment[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const key = String(i);
    if (!Object.prototype.hasOwnProperty.call(record, key)) throw new CliProviderError(`${label} returned invalid, duplicate or unknown segment IDs.`, { invalid: true });
    const text = record[key];
    if (typeof text !== 'string') throw new CliProviderError(`${label} returned an invalid translation entry.`, { invalid: true });
    const source = inputs[i]!;
    if (source.text.trim() && !text.trim()) throw new CliProviderError(`${label} returned an empty translation.`, { invalid: true });
    if (JSON.stringify((source.text.match(MARKER) ?? []).sort()) !== JSON.stringify((text.match(MARKER) ?? []).sort())) throw new CliProviderError(`${label} changed or omitted a protected math/code/link token.`, { invalid: true });
    outputs.push({ id: source.id, text });
  }
  return outputs;
}

/** Why one entry cannot stand as the translation of its source, or undefined when it can. */
function entryProblem(source: Segment, text: unknown, label: string): CliProviderError | undefined {
  if (typeof text !== 'string') return new CliProviderError(`${label} returned an invalid translation entry.`, { invalid: true });
  if (source.text.trim() && !text.trim()) return new CliProviderError(`${label} returned an empty translation.`, { invalid: true });
  if (JSON.stringify((source.text.match(MARKER) ?? []).sort()) !== JSON.stringify((text.match(MARKER) ?? []).sort())) return new CliProviderError(`${label} changed or omitted a protected math/code/link token.`, { invalid: true });
  return undefined;
}

/**
 * Like validateMapOutput, but when all expected keys "0".."n-1" are present (so alignment is
 * guaranteed 1-to-1 with no skipped/shifted keys), separates valid peers from individual entries
 * that failed emptiness or protected-marker checks so callers retry only the bad entries.
 */
export function partitionMapOutput(value: unknown, inputs: Segment[], label: string): PartialAnswer {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CliProviderError(`${label} returned an invalid structured translation.`, { invalid: true });
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== inputs.length) throw new CliProviderError(`${label} returned a mismatched translation count.`, { invalid: true });
  for (let i = 0; i < inputs.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(record, String(i))) throw new CliProviderError(`${label} returned invalid, duplicate or unknown segment IDs.`, { invalid: true });
  }
  const valid = new Map<string, Segment>();
  const failed: Segment[] = [];
  let firstError: Error | undefined;
  for (let i = 0; i < inputs.length; i++) {
    const text = record[String(i)];
    const source = inputs[i]!;
    const problem = entryProblem(source, text, label);
    if (problem) { firstError ??= problem; failed.push(source); }
    else valid.set(source.id, { id: source.id, text: text as string });
  }
  if (!valid.size && firstError) throw firstError;
  return { valid, failed, firstError };
}

/** Validates Batch-0 joint output {"g":{...},"t":{"0":"..."}} (or direct {"0":"..."} if glossary omitted). */
export function validateJointOutput(value: unknown, inputs: Segment[], label: string): { segments: Segment[]; glossary?: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CliProviderError(`${label} returned an invalid structured translation.`, { invalid: true });
  const record = value as Record<string, unknown>;
  if (record.t && typeof record.t === 'object' && !Array.isArray(record.t) && Object.keys(record).every(k => k === 't' || k === 'g')) {
    return { segments: validateMapOutput(record.t, inputs, label), glossary: record.g !== undefined ? formatGlossary(record.g) : undefined };
  }
  return { segments: validateMapOutput(record, inputs, label) };
}

/** An entry counts as written once the next key or the closing brace follows, so a stray quote inside a text cannot end it early. */
const WRITTEN_ENTRY = /[{,]\s*"(\d+)"\s*:\s*("[^"\\]*(?:\\.[^"\\]*)*")(?=\s*(?:,\s*"\d+"\s*:|\}))/g;

/** The entries of {"0":"…","1":"…"} that are complete, also while the answer is still being written or when it was cut off. */
function writtenEntries(answer: string): Map<number, string> {
  const entries = new Map<number, string>();
  for (const [, key, value] of answer.matchAll(WRITTEN_ENTRY)) {
    if (entries.has(Number(key))) continue;
    try { entries.set(Number(key), JSON.parse(value!) as string); } catch { /* Asked for again like a missing entry. */ }
  }
  return entries;
}

const FOLLOWERS = 4;
/** How many segments skipped or split in a row are still noticed. */
const REACH = 6;
/** How much better a neighbour must fit, added up over several texts, before the texts count as shifted. */
const SHIFTED = 3;
const markersOf = (text: string) => (text.match(MARKER) ?? []).sort().join();

/**
 * Whether translations belong to the segments with the same numbers. A model that skips, joins or splits segments
 * and keeps counting shifts all later texts, and even the count can come out right. Lengths and markers show it: a
 * translation keeps a steady length ratio and the same markers as its own source, not as a segment further on.
 * `drift` adds up how much better each neighbour fits. The first `sure` texts are in place: no neighbour fitted
 * better there, and four more texts followed. Once `shifted`, nothing after them can be trusted.
 */
export function checkPlaces(inputs: Segment[], texts: ReadonlyArray<string | undefined>): { sure: number; shifted: boolean } {
  const sizeOf = (text: string) => Math.log(text.length + 4);
  const sizes = inputs.map(source => sizeOf(source.text)), markers = inputs.map(source => markersOf(source.text));
  const drift = new Array<number>(2 * REACH + 1).fill(0);
  let sum = 0, seen = 0, sure = 0;
  for (let i = 0; i < Math.min(inputs.length, texts.length); i++) {
    const text = texts[i];
    if (!text?.trim()) continue;
    const size = sizeOf(text), marks = markersOf(text);
    sum += size - sizes[i]!;
    const usual = sum / ++seen;
    const misfit = (at: number) => Math.abs(size - sizes[at]! - usual) + (marks === markers[at] ? 0 : 1);
    const own = misfit(i);
    for (let at = Math.max(0, i - REACH); at <= Math.min(inputs.length - 1, i + REACH); at++) {
      if (at === i) continue;
      const slot = at - i + REACH;
      drift[slot] = Math.max(0, drift[slot]! + own - misfit(at));
      if (drift[slot]! >= SHIFTED) return { sure, shifted: true };
    }
    if (drift.every(value => !value)) sure = Math.max(sure, i + 1 - FOLLOWERS);
  }
  return { sure, shifted: false };
}

/** The entries written without a gap from the start of the answer. */
function leadingTexts(entries: Map<number, string>): string[] {
  const texts: string[] = [];
  while (entries.has(texts.length)) texts.push(entries.get(texts.length)!);
  return texts;
}

/** Reads the answer to one batch: whole answers entry by entry, damaged or cut-off ones as far as they can be trusted. */
export function readAnswer(answer: string, inputs: Segment[], label: string): PartialAnswer {
  try {
    const whole = partitionMapOutput(extractJsonObject(answer, label), inputs, label);
    const { sure, shifted } = checkPlaces(inputs, inputs.map(({ id }) => whole.valid.get(id)?.text));
    if (!shifted) return whole;
    const valid = new Map(inputs.slice(0, sure).flatMap(({ id }) => whole.valid.has(id) ? [[id, whole.valid.get(id)!] as const] : []));
    const firstError = new CliProviderError(`${label} mixed up the order of the translations.`, { invalid: true });
    if (!valid.size) throw firstError;
    return { valid, failed: inputs.filter(({ id }) => !valid.has(id)), firstError };
  } catch (error) {
    const entries = writtenEntries(answer), last = inputs.length - 1;
    // With the last number in its place, only what surrounds a gap is in doubt: a neighbour may hold the missing text too.
    const counted = entries.has(last) && Math.max(...entries.keys()) === last;
    const { sure, shifted } = checkPlaces(inputs, counted ? inputs.map((_, i) => entries.get(i)) : leadingTexts(entries));
    const trusted = (i: number) => counted && !shifted
      ? (i === 0 || entries.has(i - 1)) && (i === last || entries.has(i + 1))
      : i < sure;
    const valid = new Map<string, Segment>();
    inputs.forEach((source, i) => {
      if (trusted(i) && !entryProblem(source, entries.get(i), label)) valid.set(source.id, { id: source.id, text: entries.get(i)! });
    });
    if (!valid.size) throw error;
    return { valid, failed: inputs.filter(source => !valid.has(source.id)), firstError: error as Error };
  }
}

/** Hands over the translations of a batch while its answer is being written. */
export function answerReader(inputs: Segment[], label: string, onResult?: (result: ProviderResult) => void) {
  const handed = new Map<string, Segment>();
  const withHanded = ({ valid, firstError }: Omit<PartialAnswer, 'failed'>): PartialAnswer => {
    for (const [id, segment] of handed) valid.set(id, segment);
    return { valid, failed: inputs.filter(source => !valid.has(source.id)), firstError };
  };
  return {
    get started() { return handed.size > 0; },
    /** Takes everything written so far. */
    update(answer: string) {
      const texts = leadingTexts(writtenEntries(answer));
      const { sure } = checkPlaces(inputs, texts);
      for (let i = 0; i < sure; i++) {
        const source = inputs[i]!, segment = { id: source.id, text: texts[i]! };
        if (handed.has(source.id) || entryProblem(source, segment.text, label)) continue;
        handed.set(source.id, segment);
        onResult?.(segment);
      }
    },
    finish: (answer: string): PartialAnswer => withHanded(readAnswer(answer, inputs, label)),
    /** The call ended early: what was handed over stays, unless nothing was or no other call can succeed either. */
    interrupted(error: unknown): PartialAnswer {
      if (!handed.size || !(error instanceof CliProviderError) || error.final) throw error;
      return withHanded({ valid: new Map(), firstError: error });
    },
  };
}

/** Enough to find one bad segment among 100 by halving, with some to spare. Every few good translations allow one more,
 * and a half that was never sent on its own still gets one call. */
const MAXIMUM_CALLS = 24;

/**
 * Translates one batch in as few calls as its answers allow. Good translations are kept and only the rest is
 * asked for again; an answer with nothing usable splits the batch in half, which isolates a segment that spoils
 * its whole batch. Other errors (sign-in, limits, timeouts, failed calls) end the batch, which keeps what it has.
 */
export async function translateWithRecovery(
  segments: Segment[],
  signal: AbortSignal,
  runOnce: (batch: Segment[]) => Promise<PartialAnswer>,
): Promise<ProviderResult[]> {
  const results = new Map<string, ProviderResult>();
  let calls = 0, succeeded = 0, leafFailures = 0, firstError: Error | undefined;
  const giveUp = (batch: Segment[]) => { for (const { id } of batch) results.set(id, { id, error: firstError?.message ?? 'Translation failed' }); };
  const run = async (batch: Segment[], untried = false): Promise<void> => {
    signal.throwIfAborted();
    const last = calls >= MAXIMUM_CALLS + succeeded / 4;
    if (last && !untried) return giveUp(batch);
    calls++;
    let rest: Segment[], split = false;
    try {
      const answer = await runOnce(batch);
      for (const [id, segment] of answer.valid) results.set(id, segment);
      succeeded += answer.valid.size;
      firstError ??= answer.firstError;
      rest = answer.failed;
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof CliProviderError) || !error.invalid) throw error;
      firstError ??= error;
      if (batch.length < 2) {
        leafFailures++;
        // Stop early when a broken CLI fails consecutive single-segment calls with zero successes.
        if (!succeeded && leafFailures >= 2) throw firstError;
        results.set(batch[0]!.id, { id: batch[0]!.id, error: error.message });
        return;
      }
      if (last) return giveUp(batch);
      const middle = Math.ceil(batch.length / 2);
      await run(batch.slice(0, middle), true);
      rest = batch.slice(middle);
      split = true;
    }
    if (rest.length) await run(rest, split);
  };
  try { await run(segments); }
  catch (error) {
    signal.throwIfAborted();
    if (!succeeded || !(error instanceof CliProviderError)) throw error;
    firstError = error;
  }
  if (!succeeded && firstError) throw firstError;
  return segments.map(({ id }) => results.get(id) ?? { id, error: firstError?.message ?? 'Translation failed' });
}

/** After giving up, calls still queued fail at once for this long instead of each trying the account again. */
const GIVEN_UP_MS = 5_000;

/**
 * Lets the calls of one provider share an account. When a call is refused, no new one starts for a while, then a
 * single one tries again after 5, 10, 20 and 40 seconds. Once it is accepted the others follow, half as many side
 * by side as before and slowly more with each success. If every try is refused, all waiting calls give up. So they
 * do after a sign-in or plan error, but once calls have worked, only when the next one meets it too.
 */
export class CallPacer {
  private active = 0;
  private limit: number;
  private refusals = 0;
  private worked = false;
  private pauses = 0;
  private resumeAt = 0;
  /** The single call trying after a refusal. */
  private trying?: object;
  private givenUp?: { error: CliProviderError; until: number };
  private waiting = new Set<() => void>();
  constructor(private readonly most: number, private readonly retries: number, private readonly baseMs: number) { this.limit = most; }

  /** The retry settings the HTTP providers use too, with longer waits: a CLI already waits out short limits itself. */
  static fromEnv(env: NodeJS.ProcessEnv, most: number): CallPacer {
    return new CallPacer(most, Math.max(0, Math.min(10, Number(env.TRANSLATION_RETRIES ?? 4))), Math.max(1, Number(env.TRANSLATION_RETRY_BASE_MS) || 5_000));
  }

  /**
   * `call` may report that its answer has begun, so the others need not wait for the end of it. `repeatable` is
   * asked before a refused call is made again: one that already gave part of its answer is not.
   */
  async run<T>(signal: AbortSignal, call: (answering: () => void) => Promise<T>, repeatable: () => boolean = () => true): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const ticket = {};
      await this.turn(signal, ticket);
      const pause = this.pauses;
      try {
        const value = await call(() => { if (this.trying === ticket) { this.trying = undefined; this.accepted(pause); this.wake(); } });
        this.accepted(pause);
        return value;
      } catch (error) {
        if (!(error instanceof CliProviderError)) throw error;
        // Not refused, so the account does take calls; what is wrong concerns this one.
        if (error.invalid) this.accepted(pause);
        const refused = error.refused || error.final;
        if (refused) this.refused(error, pause);
        if (!refused || this.givenUp || attempt >= this.retries || !repeatable()) throw error;
      } finally {
        this.active--;
        if (this.trying === ticket) this.trying = undefined;
        this.wake();
      }
    }
  }

  /** Waits until a call may start. */
  private async turn(signal: AbortSignal, ticket: object): Promise<void> {
    for (;;) {
      signal.throwIfAborted();
      if (this.givenUp && Date.now() < this.givenUp.until) throw this.givenUp.error;
      this.givenUp = undefined;
      const wait = this.resumeAt - Date.now();
      if (wait <= 0 && (this.refusals ? !this.trying : this.active < Math.floor(this.limit))) {
        this.active++;
        if (this.refusals) this.trying = ticket;
        return;
      }
      await this.change(signal, wait);
    }
  }

  private accepted(pause: number) {
    this.worked = true;
    // A call that began before the last refusal says nothing about the account now.
    if (pause !== this.pauses) return;
    this.refusals = 0;
    this.limit = Math.min(this.most, this.limit + 1 / this.limit);
  }

  private refused(error: CliProviderError, pause: number) {
    // Calls running side by side are refused together: that is one refusal, not many.
    if (pause !== this.pauses) return;
    this.pauses++;
    if (++this.refusals > this.retries || error.final && (this.refusals > 1 || !this.worked)) { this.giveUp(error); return; }
    // Only the first refusal met calls side by side; the later ones met a single call.
    if (this.refusals === 1) this.limit = Math.max(1, Math.floor(this.limit / 2));
    this.resumeAt = Date.now() + Math.min(60_000, this.baseMs * 2 ** (this.refusals - 1));
  }

  private giveUp(error: CliProviderError) {
    this.givenUp = { error, until: Date.now() + GIVEN_UP_MS };
    this.refusals = 0;
    this.worked = false;
    this.resumeAt = 0;
  }

  private wake() { for (const ready of [...this.waiting]) ready(); }

  private change(signal: AbortSignal, ms: number): Promise<void> {
    return new Promise(resolve => {
      const ready = () => { clearTimeout(timer); signal.removeEventListener('abort', ready); this.waiting.delete(ready); resolve(); };
      const timer = ms > 0 ? setTimeout(ready, ms) : undefined;
      this.waiting.add(ready);
      signal.addEventListener('abort', ready, { once: true });
    });
  }
}

/** The first executable file a command names, on its own or along PATH. */
export function executablePath(command: string, env: NodeJS.ProcessEnv): string | undefined {
  const paths = isAbsolute(command) || /[\\/]/.test(command)
    ? [resolve(command)]
    : (env.PATH || env.Path || '').split(delimiter).filter(Boolean).flatMap(directory => process.platform === 'win32' && !/\.exe$/i.test(command) ? [join(directory, `${command}.exe`), join(directory, command)] : [join(directory, command)]);
  for (const path of paths) {
    try { accessSync(path, constants.X_OK); if (statSync(path).isFile()) return path; } catch { /* Try the next PATH entry. */ }
  }
  return undefined;
}

const BASE_ENV = ['HOME', 'USERPROFILE', 'USER', 'LOGNAME', 'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'LC_CTYPE', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS'];

/**
 * Only what a CLI needs to find its own saved sign-in under HOME and reach the network.
 * API keys, the app's configuration and any inherited agent task context stay behind.
 */
export function childEnvironment(env: NodeJS.ProcessEnv, extra: string[] = []): NodeJS.ProcessEnv {
  const output: NodeJS.ProcessEnv = {};
  for (const key of [...BASE_ENV, ...extra]) if (env[key] !== undefined) output[key] = env[key];
  return output;
}

/** The schema a CLI must answer with: exactly these IDs, each once, with text. */
export function outputSchema(segments: Segment[]) {
  return { type: 'object', additionalProperties: false, required: ['segments'], properties: {
    segments: { type: 'array', minItems: segments.length, maxItems: segments.length, items: { type: 'object', additionalProperties: false, required: ['id', 'text'], properties: { id: { type: 'string', enum: segments.map(segment => segment.id) }, text: { type: 'string' } } } },
  } };
}

/** Checks a CLI's structured answer against the segments it was given, in their order. */
export function validateOutput(value: unknown, inputs: Segment[], label: string): Segment[] {
  if (!value || typeof value !== 'object' || Object.keys(value).some(key => key !== 'segments') || !Array.isArray((value as { segments?: unknown }).segments)) throw new CliProviderError(`${label} returned an invalid structured translation.`, { invalid: true });
  const entries = (value as { segments: unknown[] }).segments;
  if (entries.length !== inputs.length) throw new CliProviderError(`${label} returned a mismatched translation count.`, { invalid: true });
  const expected = new Map(inputs.map(segment => [segment.id, segment]));
  const outputs = new Map<string, Segment>();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Object.keys(entry).some(key => !['id', 'text'].includes(key))) throw new CliProviderError(`${label} returned an invalid translation entry.`, { invalid: true });
    const item = entry as { id?: unknown; text?: unknown };
    if (typeof item.id !== 'string' || typeof item.text !== 'string' || !expected.has(item.id) || outputs.has(item.id)) throw new CliProviderError(`${label} returned invalid, duplicate or unknown segment IDs.`, { invalid: true });
    const source = expected.get(item.id)!;
    if (source.text.trim() && !item.text.trim()) throw new CliProviderError(`${label} returned an empty translation.`, { invalid: true });
    if (JSON.stringify((source.text.match(MARKER) ?? []).sort()) !== JSON.stringify((item.text.match(MARKER) ?? []).sort())) throw new CliProviderError(`${label} changed or omitted a protected math/code/link token.`, { invalid: true });
    outputs.set(item.id, { id: item.id, text: item.text });
  }
  return inputs.map(input => outputs.get(input.id)!);
}

/** What went wrong, in words safe to show: raw CLI output is never part of them. */
export interface CliMessages { cancelled: string; timedOut: string; outputLimit: string; launch: string; authentication: string; rateLimited: string; failed: string }

const AUTHENTICATION_FAILURE = /not logged|not signed in|log.?in required|sign.?in required|please (log|sign).?in|authentication required|unauthoriz|unauthenticated|\b401\b/i;
/** A limit of the plan (five hours, a week): waiting seconds does not help. */
const PLAN_LIMIT = /usage.?limit|quota (?:limit|reached)|(?:reached|hit|exhausted) your (?!rate)(?:\S+ )?(?:quota|limit)|NON_RETRYABLE/i;
const RATE_LIMITED = /rate.?limit|quota|resource.?exhausted|too many requests|\b429\b/i;
const OVERLOADED = /overloaded|(?:service|temporarily) unavailable|high (?:demand|traffic)|\b50[0234]\b/i;

/** The error for what a failed call printed, which is only searched and never shown. */
export function cliFailure(printed: string, messages: CliMessages): CliProviderError {
  if (AUTHENTICATION_FAILURE.test(printed)) return new CliProviderError(messages.authentication, { final: true });
  if (PLAN_LIMIT.test(printed)) return new CliProviderError(messages.rateLimited, { final: true });
  if (RATE_LIMITED.test(printed)) return new CliProviderError(messages.rateLimited, { refused: true });
  return new CliProviderError(messages.failed, { refused: OVERLOADED.test(printed) });
}

export interface CliRun {
  executable: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv;
  /** Written to stdin, which is then closed. */
  input?: string;
  /** Reads stdout line by line as it arrives, instead of keeping it. Returns the part of a line that may name an error. */
  onLine?: (line: string) => string | undefined;
  signal: AbortSignal; timeoutMs: number; maximumOutputBytes: number; messages: CliMessages;
}

/**
 * Runs a CLI in its own process group and returns its stdout. Cancelling, the time limit and
 * the output limit end the whole group. A non-zero exit becomes a sign-in, limit or generic
 * error; what the CLI printed is only searched for those, never logged or returned in an error.
 */
export async function runCli(options: CliRun): Promise<string> {
  const { signal, messages } = options;
  signal.throwIfAborted();
  return await new Promise<string>((resolveRun, rejectRun) => {
    const child = spawn(options.executable, options.args, { cwd: options.cwd, env: options.env, stdio: 'pipe', shell: false, windowsHide: true, detached: process.platform !== 'win32' });
    let failure: CliProviderError | undefined;
    let outputBytes = 0;
    const stdout: Buffer[] = [];
    const decoder = new StringDecoder('utf8');
    let printed = '', line = '', settled = false;
    let forceKill: ReturnType<typeof setTimeout> | undefined;
    const kill = (kind: NodeJS.Signals) => {
      try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, kind); else child.kill(kind); } catch { /* It may already have exited. */ }
    };
    const terminate = () => {
      kill('SIGTERM');
      if (!forceKill) forceKill = setTimeout(() => { kill('SIGKILL'); child.stdout.destroy(); child.stderr.destroy(); }, 500);
    };
    const abort = () => { failure = new CliProviderError(messages.cancelled); terminate(); };
    const timeout = setTimeout(() => { failure = new CliProviderError(messages.timedOut); terminate(); }, options.timeoutMs);
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true; clearTimeout(timeout); clearTimeout(forceKill); signal.removeEventListener('abort', abort);
      error ? rejectRun(error) : resolveRun(Buffer.concat(stdout).toString('utf8'));
    };
    const onOutput = (chunk: Buffer, keep: boolean) => {
      outputBytes += chunk.length;
      if (outputBytes > options.maximumOutputBytes) { failure = new CliProviderError(messages.outputLimit); terminate(); return; }
      if (keep && options.onLine) { readLines(decoder.write(chunk)); return; }
      if (keep) stdout.push(chunk);
      note(chunk.toString('utf8'));
    };
    const note = (text: string) => { printed = (printed + text).slice(-65_536); };
    const readLines = (text: string) => {
      const lines = (line + text).split('\n');
      line = lines.pop()!;
      for (const complete of lines) if (complete.trim()) note(`${options.onLine!(complete) ?? ''}\n`);
    };
    child.stdout.on('data', chunk => onOutput(chunk as Buffer, true));
    child.stderr.on('data', chunk => onOutput(chunk as Buffer, false));
    child.stdin.on('error', () => { /* A CLI that exits early can close stdin before the input is written. */ });
    child.once('error', () => finish(new CliProviderError(messages.launch)));
    child.once('close', code => {
      if (options.onLine) readLines(`${decoder.end()}\n`);
      if (failure) { finish(failure); return; }
      if (signal.aborted) { finish(new CliProviderError(messages.cancelled)); return; }
      if (code !== 0) { finish(cliFailure(printed, messages)); return; }
      finish();
    });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    child.stdin.end(options.input ?? '', 'utf8');
  });
}
