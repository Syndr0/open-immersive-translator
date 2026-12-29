import { basename } from 'node:path';
import type { LocalApi } from './api.ts';

export const MAX_BYTES = 150 * 1024 * 1024;
export const SUPPORTED = /\.(pdf|epub|txt|md|markdown|html?|docx)$/i;
/** Files translated at once. More would mostly wait on the same provider and parser. */
export const PARALLEL_FILES = 3;

export interface Job {
  key: number;
  name: string;
  /** `waiting` until one of the parallel slots is free. */
  status: 'waiting' | 'uploading' | 'translating' | 'done' | 'failed';
  completed: number;
  total: number;
  /** Share done, 0–1, as the service reports it; it never goes back. */
  progress?: number;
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

const unfinished = (job: Job) => job.status === 'waiting' || job.status === 'uploading' || job.status === 'translating';
const share = (job: Job) => unfinished(job) ? job.progress ?? (job.total ? job.completed / job.total : 0) : 1;

/**
 * Files dropped on the menu-bar icon: each is uploaded, translated with the service and model
 * chosen in the app, and reported when done. A few files run at once, so one file's reading
 * overlaps another's translation; the service still caps requests to the provider overall.
 */
export class TranslationQueue {
  readonly jobs: Job[] = [];
  private next = 1;
  private workers = 0;
  /** The first job of the files added since the queue was last idle. */
  private batchStart = 1;
  private pending: Array<{ job: Job; path: string }> = [];

  constructor(private api: LocalApi, private files: FileSource, private events: QueueEvents, private pollMs = 1_000, private parallel = PARALLEL_FILES) {}

  add(paths: string[], targetLanguage: string): Job[] {
    if (!this.active) this.batchStart = this.next;
    const added = paths.map(path => {
      const job: Job = { key: this.next++, name: basename(path), status: 'waiting', completed: 0, total: 0, targetLanguage };
      this.jobs.push(job);
      this.pending.push({ job, path });
      return job;
    });
    this.events.changed();
    void this.drain();
    return added;
  }

  get active(): boolean { return this.jobs.some(unfinished); }

  /**
   * Overall progress, 0–1, for the menu-bar title: the files added since the queue was last
   * idle, each counted equally, finished ones as whole. A file finishing does not pull it back.
   */
  get progress(): number | undefined {
    if (!this.active) return undefined;
    const batch = this.jobs.filter(job => job.key >= this.batchStart);
    return batch.reduce((sum, job) => sum + share(job), 0) / batch.length;
  }

  clearFinished(): void {
    for (let index = this.jobs.length - 1; index >= 0; index--) if (this.jobs[index]!.status === 'done' || this.jobs[index]!.status === 'failed') this.jobs.splice(index, 1);
    this.events.changed();
  }

  private async drain(): Promise<void> {
    while (this.workers < this.parallel && this.pending.length) {
      this.workers++;
      void (async () => {
        try { for (let item = this.pending.shift(); item; item = this.pending.shift()) await this.run(item.job, item.path); }
        finally { this.workers--; }
      })();
    }
  }

  private fail(job: Job, message: string): void {
    job.status = 'failed'; job.error = message;
    this.events.changed(); this.events.finished(job);
  }

  private async run(job: Job, path: string): Promise<void> {
    try {
      job.status = 'uploading';
      this.events.changed();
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
        const progress = status.progress ?? (status.total ? status.completed / status.total : undefined);
        if (progress !== undefined) job.progress = Math.max(job.progress ?? 0, progress);
        if (status.status === 'completed') { job.status = 'done'; this.events.changed(); this.events.finished(job); return; }
        if (status.status === 'failed' || status.status === 'cancelled') { this.fail(job, status.error || status.status); return; }
        this.events.changed();
        await wait(this.pollMs);
      }
    } catch (error) { this.fail(job, error instanceof Error ? error.message : String(error)); }
  }
}
