import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { type AgentConfig, REPO_ROOT, loopbackOrigin } from './config.ts';

const MAX_RESPONSE_BYTES = 50 * 1024 * 1024;
export class ApiError extends Error {}

async function boundedBody(response: Response, signal: AbortSignal): Promise<Buffer> {
  const length = Number(response.headers.get('content-length') || 0);
  if (length > MAX_RESPONSE_BYTES) { await response.body?.cancel(); throw new ApiError('API response exceeds the 50 MB safety limit.'); }
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) throw new ApiError('API response exceeds the 50 MB safety limit.');
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  return Buffer.concat(chunks, total);
}

const OFFLINE = 'Cannot reach the local Open Immersive Translator API. Start it from the repository with npm start (or npm run dev), then check OIT_API_URL.';
const START_WAIT_MS = 45_000, START_POLL_MS = 500, RESTART_PAUSE_MS = 60_000;
class Offline extends Error {}
const refused = (error: unknown): boolean => {
  const cause = (error as { cause?: { code?: string } })?.cause;
  return cause?.code === 'ECONNREFUSED' || /ECONNREFUSED/.test(String((error as Error)?.message ?? ''));
};

/** HTTP is confined to the configured loopback origin. No tool accepts a destination URL. */
export class AgentApi {
  readonly origin: string;
  private starting?: Promise<void>;
  private lastFailedStart = 0;
  /** `startApi` launches the local API; when given, an unreachable API is started once and the request retried. */
  constructor(config: AgentConfig, private fetcher: typeof fetch = fetch, private startApi?: () => void,
    private timing = { waitMs: START_WAIT_MS, pollMs: START_POLL_MS, pauseMs: RESTART_PAUSE_MS }) { this.origin = loopbackOrigin(config.apiUrl); }

  async request(path: string, init: RequestInit = {}, signal: AbortSignal = new AbortController().signal): Promise<Buffer> {
    try { return await this.attempt(path, init, signal); }
    catch (error) {
      if (!(error instanceof Offline)) throw error;
      if (!this.startApi || Date.now() - this.lastFailedStart < this.timing.pauseMs) throw new ApiError(OFFLINE);
      await this.ensureStarted(signal);
      try { return await this.attempt(path, init, signal); }
      catch (retry) { throw retry instanceof Offline ? new ApiError(OFFLINE) : retry; }
    }
  }

  /** One launch at a time; concurrent callers wait for the same health check. */
  private ensureStarted(signal: AbortSignal): Promise<void> {
    this.starting ??= (async () => {
      try {
        this.startApi!();
        const deadline = Date.now() + this.timing.waitMs;
        while (Date.now() < deadline) {
          signal.throwIfAborted();
          try { await this.attempt('/api/health', {}, signal); return; }
          catch (error) { if (!(error instanceof Offline)) throw error; }
          await new Promise(resolve => setTimeout(resolve, this.timing.pollMs));
        }
        this.lastFailedStart = Date.now();
        throw new ApiError(`Started the local API automatically, but it did not answer within ${Math.round(this.timing.waitMs / 1000)} s. See .data/api-autostart.log in the repository, or start it with npm start.`);
      } finally { this.starting = undefined; }
    })();
    return this.starting;
  }

  private async attempt(path: string, init: RequestInit, signal: AbortSignal): Promise<Buffer> {
    if (!path.startsWith('/api/') || path.startsWith('//') || path.includes('\\')) throw new ApiError('Invalid local API path.');
    const url = new URL(path, this.origin);
    if (url.origin !== this.origin || !url.pathname.startsWith('/api/')) throw new ApiError('Requests must remain on the local API origin and API path.');
    signal.throwIfAborted();
    try {
      const response = await this.fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) });
      if (response.status >= 300 && response.status < 400) throw new ApiError('The local API returned a redirect; redirects are not followed.');
      const bytes = await boundedBody(response, signal);
      signal.throwIfAborted();
      if (!response.ok) {
        let detail = '';
        try { const body = JSON.parse(bytes.toString('utf8')); if (typeof body.error === 'string') detail = body.error.slice(0, 2000); } catch { /* Only structured local API errors are shown. */ }
        throw new ApiError(`Local API returned HTTP ${response.status}${detail ? `: ${detail}` : '.'}`);
      }
      return bytes;
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ApiError) throw error;
      // Only a refused connection means nothing is listening. A request that
      // timed out or broke mid-way may have reached the API, so it is not retried.
      if (refused(error)) throw new Offline(OFFLINE);
      if ((error as Error)?.name === 'TimeoutError') throw new ApiError('The local API did not answer within 120 s.');
      throw new ApiError(OFFLINE);
    }
  }
  async json<T>(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
    const bytes = await this.request(path, init, signal);
    try { return JSON.parse(bytes.toString('utf8')) as T; }
    catch { throw new ApiError('The local API returned invalid JSON. Check that OIT_API_URL points to Open Immersive Translator.'); }
  }
  post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    return this.json(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, signal);
  }
}

/**
 * Launches this repository's API on the configured port, detached so it keeps serving the reader
 * and extension after the agent exits. Output goes to .data/api-autostart.log: stdout belongs to MCP.
 */
export function spawnLocalApi(config: AgentConfig): void {
  const url = new URL(config.apiUrl);
  mkdirSync(join(REPO_ROOT, '.data'), { recursive: true });
  const log = openSync(join(REPO_ROOT, '.data', 'api-autostart.log'), 'a');
  try {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      cwd: join(REPO_ROOT, 'services', 'api'), detached: true, stdio: ['ignore', log, log],
      env: { ...process.env, PORT: url.port || '80' },
    });
    child.on('error', error => { console.error(`Open Immersive Translator MCP: could not start the local API: ${error.message}`); });
    child.unref();
  } finally { closeSync(log); }
}
