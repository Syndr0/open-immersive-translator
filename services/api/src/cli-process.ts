import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import type { Segment } from '@oit/core';

/** Shared by the providers that drive a signed-in agent CLI (Codex, Antigravity). */
export class CliProviderError extends Error {}

const MARKER = /⟪OIT_\d+⟫/g;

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
  if (!value || typeof value !== 'object' || Object.keys(value).some(key => key !== 'segments') || !Array.isArray((value as { segments?: unknown }).segments)) throw new CliProviderError(`${label} returned an invalid structured translation.`);
  const entries = (value as { segments: unknown[] }).segments;
  if (entries.length !== inputs.length) throw new CliProviderError(`${label} returned a mismatched translation count.`);
  const expected = new Map(inputs.map(segment => [segment.id, segment]));
  const outputs = new Map<string, Segment>();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Object.keys(entry).some(key => !['id', 'text'].includes(key))) throw new CliProviderError(`${label} returned an invalid translation entry.`);
    const item = entry as { id?: unknown; text?: unknown };
    if (typeof item.id !== 'string' || typeof item.text !== 'string' || !expected.has(item.id) || outputs.has(item.id)) throw new CliProviderError(`${label} returned invalid, duplicate or unknown segment IDs.`);
    const source = expected.get(item.id)!;
    if (source.text.trim() && !item.text.trim()) throw new CliProviderError(`${label} returned an empty translation.`);
    if (JSON.stringify((source.text.match(MARKER) ?? []).sort()) !== JSON.stringify((item.text.match(MARKER) ?? []).sort())) throw new CliProviderError(`${label} changed or omitted a protected math/code/link token.`);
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
