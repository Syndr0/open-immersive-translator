import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import type { ProviderResult, Segment } from '@oit/core';

/** Shared by the providers that drive a signed-in agent CLI (Codex, Antigravity). */
export class CliProviderError extends Error {
  /** True only when the CLI ran and answered, but its structured translation failed validation. */
  readonly invalid: boolean;
  constructor(message: string, options?: { invalid?: boolean }) {
    super(message);
    this.invalid = Boolean(options?.invalid);
  }
}

const MARKER = /⟪OIT_\d+⟫/g;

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

export const TRANSLATION_BRIEF = `Translate each value of the input JSON object into targetLanguage accurately and fluently for academic/technical writing. Keep proper nouns, model/method/dataset names, code, citations ([12]), and numbers unchanged. Context (title, glossary, chapter, section, preceding text) is read-only reference; follow its glossary consistently and never translate context. Preserve every ⟪OIT_N⟫ marker exactly once and unchanged. Return ONLY a valid JSON object with the exact same numeric keys ("0","1",...). No markdown or commentary.`;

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

/**
 * Like validateMapOutput, but when all expected keys "0".."n-1" are present (so alignment is
 * guaranteed 1-to-1 with no skipped/shifted keys), separates valid peers from individual entries
 * that failed emptiness or protected-marker checks so callers retry only the bad entries.
 */
export function partitionMapOutput(value: unknown, inputs: Segment[], label: string): { valid: Map<string, Segment>; failed: Segment[]; firstError?: Error } {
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
    if (typeof text !== 'string') {
      firstError ??= new CliProviderError(`${label} returned an invalid translation entry.`, { invalid: true });
      failed.push(source);
    } else if (source.text.trim() && !text.trim()) {
      firstError ??= new CliProviderError(`${label} returned an empty translation.`, { invalid: true });
      failed.push(source);
    } else if (JSON.stringify((source.text.match(MARKER) ?? []).sort()) !== JSON.stringify((text.match(MARKER) ?? []).sort())) {
      firstError ??= new CliProviderError(`${label} changed or omitted a protected math/code/link token.`, { invalid: true });
      failed.push(source);
    } else {
      valid.set(source.id, { id: source.id, text });
    }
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

/**
 * Splits a CLI batch in half only on output validation errors (`invalid: true`), isolating
 * a single bad segment without losing its peers. Auth, rate-limit, timeout, abort and
 * non-zero exit errors fail immediately with no retry.
 */
export async function translateWithHalving(
  segments: Segment[],
  signal: AbortSignal,
  runOnce: (batch: Segment[]) => Promise<Segment[]>,
): Promise<ProviderResult[]> {
  const state = { succeeded: 0, leafFailures: 0, firstError: undefined as Error | undefined };
  const run = async (batch: Segment[]): Promise<ProviderResult[]> => {
    signal.throwIfAborted();
    try {
      const outputs = await runOnce(batch);
      state.succeeded += outputs.length;
      return outputs;
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof CliProviderError) || !error.invalid) throw error;
      state.firstError ??= error;
      if (batch.length < 2) {
        state.leafFailures++;
        // Stop early when a broken CLI fails consecutive single-segment calls with zero successes.
        if (state.succeeded === 0 && state.leafFailures >= 2) throw state.firstError;
        return [{ id: batch[0]!.id, error: error.message }];
      }
      const middle = Math.ceil(batch.length / 2);
      const left = await run(batch.slice(0, middle));
      const right = await run(batch.slice(middle));
      return [...left, ...right];
    }
  };
  const results = await run(segments);
  if (state.succeeded === 0 && state.firstError) throw state.firstError;
  return results;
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

export const AUTHENTICATION_FAILURE = /not logged|not signed in|log.?in required|sign.?in required|please (log|sign).?in|authentication required|unauthoriz|unauthenticated|\b401\b/i;
export const RATE_LIMITED = /rate.?limit|usage.?limit|quota|resource.?exhausted|\b429\b/i;

export interface CliRun {
  executable: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv;
  /** Written to stdin, which is then closed. */
  input?: string;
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
    let authenticationFailure = false, rateLimited = false, settled = false;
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
      if (keep) stdout.push(chunk);
      const text = chunk.toString('utf8');
      authenticationFailure ||= AUTHENTICATION_FAILURE.test(text);
      rateLimited ||= RATE_LIMITED.test(text);
    };
    child.stdout.on('data', chunk => onOutput(chunk as Buffer, true));
    child.stderr.on('data', chunk => onOutput(chunk as Buffer, false));
    child.stdin.on('error', () => { /* A CLI that exits early can close stdin before the input is written. */ });
    child.once('error', () => finish(new CliProviderError(messages.launch)));
    child.once('close', code => {
      if (failure) { finish(failure); return; }
      if (signal.aborted) { finish(new CliProviderError(messages.cancelled)); return; }
      if (code !== 0) { finish(new CliProviderError(authenticationFailure ? messages.authentication : rateLimited ? messages.rateLimited : messages.failed)); return; }
      finish();
    });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    child.stdin.end(options.input ?? '', 'utf8');
  });
}
