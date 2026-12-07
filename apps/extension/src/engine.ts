import { OWNED, owned, paragraphCandidates, paragraphOwner, renderTranslation, runBoundary, scanParagraphs, segmentsOf, serializeSegment, translatable, type Segment, type Serialization } from './dom';
import { createRunPresentation, createTranslationPresentation } from './presentation';

export interface TranslationReply {
  results: Array<{ id: string; text: string }>;
  errors: Array<{ id: string; message: string }>;
}
export interface PageStatus { state: 'idle' | 'translating' | 'waiting' | 'ready'; total: number; translated: number; failed: number; pending: number; skipped?: number; error?: string }
export interface EngineOptions {
  targetLanguage: string;
  theme: 'subtle' | 'accent';
  translate: (segments: Array<{ id: string; text: string }>, signal: AbortSignal, onProgress?: (reply: TranslationReply) => void) => Promise<TranslationReply>;
  onStatus?: (status: PageStatus) => void;
}
interface Paragraph extends Segment {
  id: string;
  key: string;
  source: Serialization;
  status: 'queued' | 'pending' | 'translated' | 'skipped' | 'failed';
  visible: boolean;
  wrapper?: Element;
  error?: string;
}
interface ScanTask { generation: number; iterator: Generator<Element | null>; candidates: Set<string>; timer?: ReturnType<typeof setTimeout> }

/** One frame owns this engine, its DOM references and cancellation generation. */
export class PageTranslator {
  /** Keyed by segment: a whole block, or one run of a block's own text. */
  private records = new Map<string, Paragraph>();
  /** Hosts observed for visibility, with how many records share each. */
  private observed = new Map<Element, number>();
  private nodeIds = new WeakMap<Node, number>();
  private nextNodeId = 0;
  private generation = 0;
  private nextId = 0;
  private enabled = false;
  private busy = false;
  private pausedError?: string;
  private observer?: MutationObserver;
  private intersections?: IntersectionObserver;
  private flushTimer?: ReturnType<typeof setTimeout>;
  private mutationTimer?: ReturnType<typeof setTimeout>;
  private dirty = new Set<Element>();
  private scans = new Map<Element, ScanTask>();
  private options?: EngineOptions;
  private controller = new AbortController();

  constructor(private document: Document) {}

  start(options: EngineOptions): void {
    this.restore();
    this.controller = new AbortController();
    this.options = options;
    this.enabled = true;
    const window = this.document.defaultView!;
    if (typeof window.IntersectionObserver === 'function') {
      this.intersections = new window.IntersectionObserver(entries => {
        // Runs of one block share its visibility; a later entry is the newer state.
        const visible = new Map(entries.map(entry => [entry.target, entry.isIntersecting]));
        for (const record of this.records.values()) {
          const value = visible.get(record.host);
          if (value !== undefined) record.visible = value;
        }
        this.schedule(); this.report();
      }, { rootMargin: '1200px 0px' });
    }
    if (this.document.body) {
      this.refresh(this.document.body);
      // Discover the first reading region without waiting behind a large site menu.
      const reading = this.document.querySelector('main,article,[role="main"],#content');
      if (reading && reading !== this.document.body) this.refresh(reading);
    }
    this.observer = new window.MutationObserver(mutations => {
      for (const mutation of mutations) {
        if (owned(mutation.target)) continue;
        if (mutation.type === 'childList') {
          const nodes = [...mutation.addedNodes, ...mutation.removedNodes];
          if (nodes.length && nodes.every(owned)) continue;
        }
        const target = paragraphOwner(mutation.target) ?? this.document.body;
        if (target) this.dirty.add(target);
      }
      if (this.dirty.size && !this.mutationTimer) {
        this.mutationTimer = setTimeout(() => {
          this.mutationTimer = undefined;
          if (!this.enabled) return;
          for (const root of this.dirty) if (root.isConnected) this.refresh(root);
          this.dirty.clear();
          this.removeDetached();
        }, 250);
      }
    });
    if (this.document.documentElement) this.observer.observe(this.document.documentElement, {
      subtree: true, characterData: true, childList: true, attributes: true,
      attributeFilter: ['href', 'src', 'alt', 'title', 'translate', 'contenteditable', 'hidden', 'aria-hidden', 'class', 'style'],
    });
    this.report();
  }

  restore(): void {
    this.enabled = false;
    this.generation++;
    this.controller.abort(new Error('Page translation was restored or restarted.'));
    this.observer?.disconnect();
    this.intersections?.disconnect();
    clearTimeout(this.flushTimer);
    clearTimeout(this.mutationTimer);
    this.flushTimer = undefined;
    this.mutationTimer = undefined;
    this.dirty.clear();
    for (const task of this.scans.values()) clearTimeout(task.timer);
    this.scans.clear();
    for (const record of this.records.values()) record.wrapper?.remove();
    // Host applications can clone/replace a subtree containing our injected nodes.
    for (const element of this.document.querySelectorAll(`[${OWNED}="translation"],[${OWNED}="controls"]`)) element.remove();
    this.records.clear();
    this.observed.clear();
    this.busy = false;
    this.pausedError = undefined;
    this.report();
  }

  status(): PageStatus {
    const values = [...this.records.values()];
    const translated = values.filter(record => record.status === 'translated').length;
    const failed = values.filter(record => record.status === 'failed').length;
    const skipped = values.filter(record => record.status === 'skipped').length;
    const pending = values.length - translated - failed - skipped;
    const error = this.pausedError || values.find(record => record.status === 'failed')?.error;
    const active = this.busy || this.scans.size > 0 || values.some(record => record.status === 'pending' || (record.status === 'queued' && record.visible));
    return { state: !this.enabled ? 'idle' : active ? 'translating' : pending ? 'waiting' : 'ready', total: values.length, translated, failed, pending, ...(skipped ? { skipped } : {}), ...(error ? { error } : {}) };
  }

  private removeDetached(): void {
    for (const [key, record] of this.records) if (!this.attached(record)) this.forget(key);
    const registered = new Set([...this.records.values()].map(record => record.wrapper).filter(Boolean));
    for (const element of this.document.querySelectorAll(`[${OWNED}="translation"]`)) if (!registered.has(element)) element.remove();
    this.report();
  }

  private refresh(root: Element): void {
    // Discover and serialize within short tasks, allowing input and rendering on long pages.
    for (const [other, task] of this.scans) if (other === root || root.contains(other)) {
      clearTimeout(task.timer); this.scans.delete(other);
    }
    const task: ScanTask = { generation: this.generation, iterator: paragraphCandidates(root), candidates: new Set() };
    this.scans.set(root, task);
    const step = () => {
      if (!this.enabled || task.generation !== this.generation || this.scans.get(root) !== task) return;
      const started = performance.now();
      let visited = 0;
      // Layout is read once per step, after this step's DOM writes, not once per paragraph.
      const fresh: Paragraph[] = [];
      const measure = () => {
        const height = this.document.defaultView?.innerHeight ?? 800;
        const boxes = this.intersections ? fresh.map(record => record.host.getBoundingClientRect()) : [];
        fresh.forEach((record, index) => {
          if (this.intersections) record.visible = boxes[index]!.top < height + 1200 && boxes[index]!.bottom >= -1200;
          if (this.pausedError) this.failParagraph(record, this.pausedError);
        });
        fresh.length = 0;
      };
      while (true) {
        const item = task.iterator.next();
        if (item.done) {
          measure();
          this.scans.delete(root);
          // A concurrent, smaller dirty-root scan may have discovered a new source.
          // Recheck absent owners before removing their current record.
          for (const [key, record] of this.records) {
            if ((root === record.host || root.contains(record.host)) && !task.candidates.has(key) && !this.stillTranslatable(record)) this.forget(key);
          }
          this.schedule(); this.report();
          return;
        }
        const host = item.value;
        if (host && this.inBody(host)) {
          for (const segment of segmentsOf(host)) {
            const source = serializeSegment(segment);
            if (!translatable(source)) continue;
            const key = this.key(segment);
            task.candidates.add(key);
            const previous = this.records.get(key);
            if (previous?.source.signature !== source.signature) {
              if (previous) this.forget(key);
              const record: Paragraph = { ...segment, id: `p${this.nextId++}`, key, source, status: 'queued', visible: true };
              this.remember(record);
              fresh.push(record);
            }
          }
        }
        if (++visited >= 24 || performance.now() - started >= 8) break;
      }
      measure();
      this.schedule(); this.report();
      task.timer = setTimeout(step, 0);
    };
    step();
  }

  private schedule(): void {
    if (!this.enabled || this.busy || this.flushTimer) return;
    this.flushTimer = setTimeout(() => { this.flushTimer = undefined; void this.flush(); }, 30);
  }

  private async flush(): Promise<void> {
    if (!this.enabled || this.busy || !this.options || this.pausedError) return;
    this.removeDetached();
    const generation = this.generation;
    const selected: Paragraph[] = [];
    let size = 0;
    // Reading content reaches the provider before short navigation labels.
    const queued = [...this.records.values()].filter(record => record.status === 'queued' && record.visible);
    const priority = (record: Paragraph) => {
      const host = record.host, box = host.getBoundingClientRect();
      let score = box.top >= (this.document.defaultView?.innerHeight ?? 800) || box.bottom < 0 ? 100 : 0;
      if (host.closest('main,article,[role="main"]')) score -= 10;
      if (/^H[1-6]$/.test(host.tagName)) score -= 5;
      // A run of text between blocks is prose, like the <p> elements beside it.
      else if (record.start || host.matches('p,blockquote,figcaption')) score -= 3;
      if (host.closest('nav,header,footer,aside,[role="navigation"],[role="banner"],[role="contentinfo"]')) score += 20;
      if (record.source.sourceText.length < 20 && !/^H[1-6]$/.test(host.tagName)) score += 3;
      return score;
    };
    const priorities = new Map(queued.map(record => [record, priority(record)]));
    queued.sort((a, b) => priorities.get(a)! - priorities.get(b)!);
    for (const record of queued) {
      if (record.status !== 'queued' || !record.visible) continue;
      if (record.source.text.length > 20000) {
        this.failParagraph(record, 'This paragraph is too long. Split it into smaller blocks.');
        continue;
      }
      if (selected.length && (selected.length >= 32 || size + record.source.text.length > 24000)) break;
      record.status = 'pending'; selected.push(record); size += record.source.text.length;
      const pending = this.wrapper(record);
      pending.setAttribute('data-oit-pending', 'true'); pending.setAttribute('aria-busy', 'true');
      const label = this.document.createElement('span'); label.className = 'oit-loading-label'; label.textContent = 'Translating…';
      pending.append(label);
    }
    this.report();
    if (!selected.length) return;
    this.busy = true;
    try {
      const result = await this.options.translate(selected.map(record => ({ id: record.id, text: record.source.text })), this.controller.signal,
        progress => { if (this.enabled && generation === this.generation) this.applyReply(selected, progress, false); });
      if (!this.enabled || generation !== this.generation) return;
      this.applyReply(selected, result, true);
    } catch (error) {
      if (!this.enabled || generation !== this.generation) return;
      // A dead service must not drain every queued/offscreen batch into failures.
      // Keep completed translations and wait for an explicit user retry.
      this.pausedError = (error instanceof Error ? error.message : 'Translation failed.').trim().slice(0, 600) || 'Translation failed.';
      for (const record of [...this.records.values()]) if ((record.status === 'queued' || record.status === 'pending') && this.current(record)) this.failParagraph(record, this.pausedError);
    } finally {
      if (generation === this.generation) {
        this.busy = false;
        this.report();
        if ([...this.records.values()].some(record => record.status === 'queued' && record.visible)) this.schedule();
      }
    }
  }

  private applyReply(selected: Paragraph[], reply: TranslationReply, final: boolean): void {
    const expected = new Set(selected.map(record => record.id)), seen = new Set<string>();
    if (!reply || !Array.isArray(reply.results) || !Array.isArray(reply.errors)) throw new Error('The server returned an invalid translation result.');
    for (const item of [...reply.results, ...reply.errors]) {
      if (!item || typeof item.id !== 'string' || !expected.has(item.id) || seen.has(item.id)) throw new Error('The server returned duplicate or unknown paragraph IDs.');
      seen.add(item.id);
    }
    if (reply.results.some(item => typeof item.text !== 'string' || !item.text.trim()) || reply.errors.some(item => typeof item.message !== 'string')) throw new Error('The server returned an invalid paragraph result.');
    for (const record of selected) {
      if (record.status !== 'pending' || !this.current(record)) continue;
      const value = reply.results.find(item => item.id === record.id);
      const error = reply.errors.find(item => item.id === record.id);
      if (!value && !error && !final) continue;
      try {
        if (!value) throw new Error(error?.message ?? 'The server returned no translation.');
        if (value.text.replace(/\s+/g, ' ').trim() === record.source.text.replace(/\s+/g, ' ').trim()) {
          record.wrapper?.remove(); record.wrapper = undefined; record.status = 'skipped';
          continue;
        }
        const fragment = renderTranslation(record.source, value.text, this.document);
        const wrapper = this.wrapper(record);
        wrapper.replaceChildren(fragment); record.status = 'translated';
      } catch (cause) {
        this.failParagraph(record, cause instanceof Error ? cause.message : 'Translation failed.');
      }
    }
    this.report();
  }

  private current(record: Paragraph): boolean {
    if (!this.inBody(record.host) || this.records.get(record.key) !== record) return false;
    if (!this.attached(record) || serializeSegment(record).signature !== record.source.signature) {
      this.refresh(record.host);
      return false;
    }
    return true;
  }

  private wrapper(record: Paragraph): Element {
    // A document permits only one root element. Never insert a sibling beside
    // <html>, head metadata, or a portal another extension moved outside body.
    if (!this.attached(record)) throw new Error('The source paragraph is outside the page body.');
    if (record.wrapper?.isConnected) {
      record.wrapper.removeAttribute('data-oit-pending'); record.wrapper.removeAttribute('aria-busy');
      record.wrapper.replaceChildren();
      return record.wrapper;
    }
    let element: HTMLElement, insert: (element: Element) => void;
    if (record.start) {
      // Inside the host, between this run and the block that follows it.
      const { last, next, previous } = runBoundary(record.host, record.start);
      element = createRunPresentation(record.host, next, previous);
      insert = element => last.after(element);
    } else {
      const presentation = createTranslationPresentation(record.host);
      element = presentation.element;
      insert = element => presentation.placement === 'append' ? record.host.append(element) : record.host.after(element);
    }
    element.setAttribute(OWNED, 'translation');
    element.className = `oit-translation oit-${this.options?.theme ?? 'subtle'}`;
    element.setAttribute('lang', this.options?.targetLanguage ?? '');
    element.setAttribute('dir', /^(ar|he|fa|ur)(-|$)/.test(this.options?.targetLanguage ?? '') ? 'rtl' : 'auto');
    insert(element);
    record.wrapper = element;
    return element;
  }

  private failParagraph(record: Paragraph, message: string): void {
    record.status = 'failed';
    record.error = message.trim().slice(0, 600) || 'Translation failed.';
    // Failure belongs in the single page control. Repeated inline errors change
    // website layout and provide no translated content to justify an overlay.
    record.wrapper?.remove();
    record.wrapper = undefined;
  }

  private inBody(host: Element): boolean {
    const body = this.document.body;
    return host.isConnected && !!body && (host === body || body.contains(host));
  }

  /** The host is in the body and, for a run, its first node is still the host's child. */
  private attached(record: Paragraph): boolean {
    return this.inBody(record.host) && (!record.start || record.start.parentNode === record.host);
  }

  /** Whether a record the last scan did not reach still matches its host's current segments. */
  private stillTranslatable(record: Paragraph): boolean {
    if (!scanParagraphs(record.host).includes(record.host)) return false;
    return segmentsOf(record.host).some(segment => segment.start === record.start && translatable(serializeSegment(segment)));
  }

  /**
   * Stable per segment while its nodes live; blocks and runs never share a key.
   * A run's key includes its host: a site may move the run's nodes into a new
   * element, and that new host needs its own record and translation.
   */
  private key(segment: Segment): string {
    const id = (node: Node) => {
      let value = this.nodeIds.get(node);
      if (value === undefined) { value = this.nextNodeId++; this.nodeIds.set(node, value); }
      return value;
    };
    return segment.start ? `run:${id(segment.host)}:${id(segment.start)}` : `block:${id(segment.host)}`;
  }

  private remember(record: Paragraph): void {
    this.records.set(record.key, record);
    const count = this.observed.get(record.host) ?? 0;
    if (!count) this.intersections?.observe(record.host);
    this.observed.set(record.host, count + 1);
  }

  private forget(key: string): void {
    const record = this.records.get(key);
    if (!record) return;
    record.wrapper?.remove();
    this.records.delete(key);
    const count = (this.observed.get(record.host) ?? 1) - 1;
    if (count > 0) this.observed.set(record.host, count);
    else { this.observed.delete(record.host); this.intersections?.unobserve(record.host); }
  }

  private report(): void { this.options?.onStatus?.(this.status()); }
}
