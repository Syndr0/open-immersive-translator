import { basename } from 'node:path';
import type { LocalApi } from './api.ts';

export const MAX_BYTES = 25 * 1024 * 1024;
export const SUPPORTED = /\.(pdf|txt|md|markdown|html?|docx)$/i;

export interface Job {
  key: number;
  name: string;
  status: 'uploading' | 'translating' | 'done' | 'failed';
  completed: number;
  total: number;
  documentId?: string;
  targetLanguage: string;
  error?: string;
}

export interface QueueEvents {
  changed(): void;
  finished(job: Job): void;
}

export interface FileSource {
  size(path: string): Promise<number>;
  read(path: string): Promise<Uint8Array>;
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Files dropped on the menu-bar icon: each is uploaded, translated with the service and model
 * chosen in the app, and reported when done. Files run one after another, so a batch does not
 * flood the provider.
 */
export class TranslationQueue {
  readonly jobs: Job[] = [];
  private next = 1;
  private running = false;
  private pending: Array<{ job: Job; path: string }> = [];

  constructor(private api: LocalApi, private files: FileSource, private events: QueueEvents, private pollMs = 1_000) {}

  add(paths: string[], targetLanguage: string): Job[] {
    const added = paths.map(path => {
      const job: Job = { key: this.next++, name: basename(path), status: 'uploading', completed: 0, total: 0, targetLanguage };
      this.jobs.push(job);
      this.pending.push({ job, path });
      return job;
    });
    this.events.changed();
    void this.drain();
    return added;
  }

  get active(): boolean { return this.jobs.some(job => job.status === 'uploading' || job.status === 'translating'); }

  /** Overall progress of unfinished files, 0–1, for the menu-bar title. */
  get progress(): number | undefined {
    const unfinished = this.jobs.filter(job => job.status === 'uploading' || job.status === 'translating');
    if (!unfinished.length) return undefined;
    const total = unfinished.reduce((sum, job) => sum + (job.total || 1), 0);
    return unfinished.reduce((sum, job) => sum + (job.total ? job.completed : 0), 0) / total;
  }

  clearFinished(): void {
    for (let index = this.jobs.length - 1; index >= 0; index--) if (this.jobs[index]!.status === 'done' || this.jobs[index]!.status === 'failed') this.jobs.splice(index, 1);
    this.events.changed();
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (let item = this.pending.shift(); item; item = this.pending.shift()) await this.run(item.job, item.path);
    } finally { this.running = false; }
  }

  private fail(job: Job, message: string): void {
    job.status = 'failed'; job.error = message;
    this.events.changed(); this.events.finished(job);
  }

  private async run(job: Job, path: string): Promise<void> {
    try {
      if (!SUPPORTED.test(path)) { this.fail(job, 'unsupported'); return; }
      if (await this.files.size(path) > MAX_BYTES) { this.fail(job, 'too-large'); return; }
      const { document } = await this.api.upload(job.name, await this.files.read(path));
      job.documentId = document.id;
      const { jobId } = await this.api.translate(document.id, job.targetLanguage);
      job.status = 'translating';
      this.events.changed();
      for (;;) {
        const status = await this.api.job(jobId);
        job.completed = status.completed; job.total = status.total;
        if (status.status === 'completed') { job.status = 'done'; this.events.changed(); this.events.finished(job); return; }
        if (status.status === 'failed' || status.status === 'cancelled') { this.fail(job, status.error || status.status); return; }
        this.events.changed();
        await wait(this.pollMs);
      }
    } catch (error) { this.fail(job, error instanceof Error ? error.message : String(error)); }
  }
}
