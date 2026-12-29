/** The few calls the desktop app makes to the local Open Immersive Translator service. */
export interface ServiceChoices {
  active: { kind: string; name?: string; model?: string; configured: boolean };
  services: Array<{ kind: string; name?: string; model: string; configured: boolean }>;
  models: string[];
}
export interface JobStatus { status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'; completed: number; total: number; progress?: number; error?: string }

export class LocalApi {
  constructor(readonly origin: string, private fetcher: typeof fetch = fetch) {}

  private async call<T>(path: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<T> {
    const response = await this.fetcher(`${this.origin}${path}`, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    const body = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : `The local service answered ${response.status}.`);
    return body as T;
  }
  private json = (method: string, value: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });

  async healthy(): Promise<boolean> {
    try { return (await this.call<{ ok?: boolean }>('/api/health', {}, 2_000)).ok === true; } catch { return false; }
  }
  upload(name: string, bytes: Uint8Array): Promise<{ document: { id: string; name: string } }> {
    return this.call('/api/documents', {
      // A copy backed by a plain ArrayBuffer, which is what fetch bodies accept.
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(name) }, body: new Uint8Array(bytes),
    }, 300_000);
  }
  translate(documentId: string, targetLanguage: string): Promise<{ jobId: string }> {
    return this.call(`/api/documents/${encodeURIComponent(documentId)}/translate`, this.json('POST', { targetLanguage, sourceLanguage: 'auto' }));
  }
  job(jobId: string): Promise<JobStatus> { return this.call(`/api/jobs/${encodeURIComponent(jobId)}`); }
  /** Lists the active service's models, so it can take a few seconds. */
  choices(): Promise<ServiceChoices> { return this.call('/api/settings/services', {}, 10_000); }
  choose(kind: string, model?: string): Promise<ServiceChoices> {
    return this.call('/api/settings/provider/active', this.json('PUT', model === undefined ? { kind } : { kind, model }), 15_000);
  }
}
