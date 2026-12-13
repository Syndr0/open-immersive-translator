import { OWNED, inlineTail, owned, paragraphCandidates, paragraphOwner, renderTranslation, scanParagraphs, serializeParagraph, translatable, type Serialization } from './dom';
import { createTranslationPresentation, syncSiblingSpacing } from './presentation';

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
interface Paragraph {
  id: string;
  host: Element;
  source: Serialization;
  status: 'queued' | 'pending' | 'translated' | 'skipped' | 'failed';
  visible: boolean;
  wrapper?: Element;
  error?: string;
}
interface ScanTask { generation: number; iterator: Generator<Element | null>; candidates: Set<Element>; timer?: ReturnType<typeof setTimeout> }

/** One frame owns this engine, its DOM references and cancellation generation. */
const LOOKAHEAD_PX = 150;
const MAX_CONCURRENT_FLUSHES = 3;

export class PageTranslator {
  private records = new Map<Element, Paragraph>();
  private generation = 0;
  private nextId = 0;
  private enabled = false;
  private inFlight = 0;
  private verifiedOnline = false;
  private pausedError?: string;
  private observer?: MutationObserver;
  private intersections?: IntersectionObserver;
  private lookahead = 0;
  private onFirstScroll?: () => void;
  private flushTimer?: ReturnType<typeof setTimeout>;
  private flushDelay?: number;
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
    this.lookahead = 0;
    const attachObserver = (margin: number) => {
      this.intersections?.disconnect();
      if (typeof window.IntersectionObserver !== 'function') return;
      this.intersections = new window.IntersectionObserver(entries => {
        const height = this.document.defaultView?.innerHeight ?? 800;
        let hasInViewport = false;
        for (const entry of entries) {
          const record = this.records.get(entry.target);
          if (record) {
            record.visible = entry.isIntersecting;
            if (entry.isIntersecting) {
              const box = entry.boundingClientRect;
              if (!box || (box.top < height && box.bottom >= 0)) hasInViewport = true;
            }
          }
        }
        this.schedule(hasInViewport ? 20 : 120); this.report();
      }, { rootMargin: `${margin}px 0px` });
      for (const host of this.records.keys()) this.intersections.observe(host);
    };
    attachObserver(0);
    if (typeof window.addEventListener === 'function' && typeof window.IntersectionObserver === 'function') {
      // Only enable offscreen lookahead once the reader actually scrolls; initial click translates strictly the viewport.
      this.onFirstScroll = () => {
        if (!this.enabled || this.lookahead === LOOKAHEAD_PX) return;
        this.lookahead = LOOKAHEAD_PX;
        const height = this.document.defaultView?.innerHeight ?? 800;
        for (const record of this.records.values()) {
          if (record.status === 'queued' && !record.visible) {
            const box = record.host.getBoundingClientRect();
            if (box.top < height + LOOKAHEAD_PX && box.bottom >= -LOOKAHEAD_PX) record.visible = true;
          }
        }
        attachObserver(LOOKAHEAD_PX);
        this.schedule(120); this.report();
      };
      window.addEventListener('scroll', this.onFirstScroll, { once: true, passive: true });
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
      attributeFilter: ['href', 'src', 'alt', 'title', 'translate', 'contenteditable', 'hidden', 'aria-hidden', 'class', 'style', 'open', 'slot'],
    });
    this.report();
  }

  restore(): void {
    this.enabled = false;
    this.generation++;
    this.controller.abort(new Error('Page translation was restored or restarted.'));
    this.observer?.disconnect();
    this.intersections?.disconnect();
    if (this.onFirstScroll) {
      this.document.defaultView?.removeEventListener('scroll', this.onFirstScroll);
      this.onFirstScroll = undefined;
    }
    this.lookahead = 0;
    clearTimeout(this.flushTimer);
    clearTimeout(this.mutationTimer);
    this.flushTimer = undefined;
    this.flushDelay = undefined;
    this.mutationTimer = undefined;
    this.dirty.clear();
    for (const task of this.scans.values()) clearTimeout(task.timer);
    this.scans.clear();
    for (const record of this.records.values()) record.wrapper?.remove();
    // Host applications can clone/replace a subtree containing our injected nodes.
    for (const element of this.document.querySelectorAll(`[${OWNED}="translation"],[${OWNED}="controls"]`)) element.remove();
    this.records.clear();
    this.inFlight = 0;
    this.verifiedOnline = false;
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
    const active = this.inFlight > 0 || this.scans.size > 0 || values.some(record => record.status === 'pending' || (record.status === 'queued' && record.visible));
    return { state: !this.enabled ? 'idle' : active ? 'translating' : pending ? 'waiting' : 'ready', total: values.length, translated, failed, pending, ...(skipped ? { skipped } : {}), ...(error ? { error } : {}) };
  }

  private removeDetached(): void {
    for (const [host, record] of this.records) {
      if (!this.inBody(host)) { record.wrapper?.remove(); this.records.delete(host); this.intersections?.unobserve(host); }
    }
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
          if (this.intersections) record.visible = boxes[index]!.top < height + this.lookahead && boxes[index]!.bottom >= -this.lookahead;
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
          for (const [host, record] of this.records) {
            if ((root === host || root.contains(host)) && !task.candidates.has(host) && !scanParagraphs(host).includes(host)) {
              record.wrapper?.remove(); this.records.delete(host); this.intersections?.unobserve(host);
            }
          }
          this.schedule(); this.report();
          return;
        }
        const host = item.value;
        if (host && this.inBody(host)) {
          const source = serializeParagraph(host);
          if (translatable(source.sourceText)) {
            task.candidates.add(host);
            const previous = this.records.get(host);
            if (previous?.source.signature !== source.signature) {
              previous?.wrapper?.remove();
              const record: Paragraph = { id: `p${this.nextId++}`, host, source, status: 'queued', visible: true };
              this.records.set(host, record); this.intersections?.observe(host);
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

  private maxInFlight(): number {
    return this.verifiedOnline ? MAX_CONCURRENT_FLUSHES : 1;
  }

  private schedule(delayMs = 20): void {
    if (!this.enabled || this.pausedError || this.inFlight >= this.maxInFlight()) return;
    if (this.flushTimer) {
      // Upgrade a slower scroll-settle timer to an urgent viewport timer when needed.
      if (this.flushDelay !== undefined && delayMs < this.flushDelay) {
        clearTimeout(this.flushTimer);
        this.flushTimer = undefined;
      } else return;
    }
    this.flushDelay = delayMs;
    this.flushTimer = setTimeout(() => { this.flushTimer = undefined; this.flushDelay = undefined; void this.flush(); }, delayMs);
  }

  private async flush(): Promise<void> {
    if (!this.enabled || this.inFlight >= this.maxInFlight() || !this.options || this.pausedError) return;
    this.removeDetached();
    const generation = this.generation;
    const selected: Paragraph[] = [];
    let size = 0;
    // Translate strictly on-screen reading content before lookahead margin or navigation labels.
    const queued = [...this.records.values()].filter(record => record.status === 'queued' && record.visible);
    if (!queued.length) return;
    const height = this.document.defaultView?.innerHeight ?? 800;
    const boxes = new Map(queued.map(record => [record, record.host.getBoundingClientRect()]));
    const inViewport = (record: Paragraph) => {
      const box = boxes.get(record)!;
      return box.top < height && box.bottom >= 0;
    };
    const urgent = queued.filter(inViewport);
    const pool = urgent.length ? urgent : queued;
    const priority = (record: Paragraph) => {
      const host = record.host, box = boxes.get(record)!;
      let score = box.top >= height || box.bottom < 0 ? 100 : 0;
      if (host.closest('main,article,[role="main"]')) score -= 10;
      if (/^H[1-6]$/.test(host.tagName)) score -= 5;
      else if (host.matches('p,blockquote,figcaption')) score -= 3;
      if (host.closest('nav,header,footer,aside,[role="navigation"],[role="banner"],[role="contentinfo"]')) score += 20;
      if (record.source.sourceText.length < 20 && !/^H[1-6]$/.test(host.tagName)) score += 3;
      return score;
    };
    const priorities = new Map(pool.map(record => [record, priority(record)]));
    pool.sort((a, b) => priorities.get(a)! - priorities.get(b)!);
    for (const record of pool) {
      if (record.status !== 'queued' || !record.visible) continue;
      if (record.source.text.length > 20000) {
        this.failParagraph(record, 'This paragraph is too long. Split it into smaller blocks.');
        continue;
      }
      // One request carries a screenful; the server spreads it across parallel streaming calls.
      if (selected.length && (selected.length >= 64 || size + record.source.text.length > 48000)) break;
      record.status = 'pending'; selected.push(record); size += record.source.text.length;
      const pending = this.wrapper(record);
      pending.setAttribute('data-oit-pending', 'true'); pending.setAttribute('aria-busy', 'true');
      const label = this.document.createElement('span'); label.className = 'oit-loading-label'; label.textContent = 'Translating…';
      pending.append(label);
    }
    this.report();
    if (!selected.length) return;
    this.inFlight++;
    try {
      const result = await this.options.translate(selected.map(record => ({ id: record.id, text: record.source.text })), this.controller.signal,
        progress => {
          if (this.enabled && generation === this.generation) {
            if (progress.results.length) this.verifiedOnline = true;
            this.applyReply(selected, progress, false);
          }
        });
      if (!this.enabled || generation !== this.generation) return;
      this.verifiedOnline = true;
      this.applyReply(selected, result, true);
    } catch (error) {
      if (!this.enabled || generation !== this.generation) return;
      // A dead service must not drain every queued/offscreen batch into failures.
      // Keep completed translations and wait for an explicit user retry.
      this.pausedError = (error instanceof Error ? error.message : 'Translation failed.').trim().slice(0, 600) || 'Translation failed.';
      for (const record of [...this.records.values()]) if ((record.status === 'queued' || record.status === 'pending') && this.current(record)) this.failParagraph(record, this.pausedError);
    } finally {
      if (generation === this.generation) {
        this.inFlight = Math.max(0, this.inFlight - 1);
        this.report();
        const remaining = [...this.records.values()].filter(record => record.status === 'queued' && record.visible);
        if (remaining.length) {
          const hasViewport = remaining.some(record => {
            const box = record.host.getBoundingClientRect();
            return box.top < height && box.bottom >= 0;
          });
          this.schedule(hasViewport ? 20 : 120);
        }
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
    if (!this.inBody(record.host) || this.records.get(record.host) !== record) return false;
    if (serializeParagraph(record.host).signature !== record.source.signature) {
      this.refresh(record.host);
      return false;
    }
    return true;
  }

  private wrapper(record: Paragraph): Element {
    // A document permits only one root element. Never insert a sibling beside
    // <html>, head metadata, or a portal another extension moved outside body.
    if (!this.inBody(record.host)) throw new Error('The source paragraph is outside the page body.');
    if (record.wrapper?.isConnected) {
      record.wrapper.removeAttribute('data-oit-pending'); record.wrapper.removeAttribute('aria-busy');
      record.wrapper.replaceChildren();
      return record.wrapper;
    }
    const tail = inlineTail(record.host);
    const wasLast = !tail && !record.host.nextElementSibling;
    const { element, placement } = createTranslationPresentation(record.host, record.source.sourceText.length, { inside: !!tail });
    element.setAttribute(OWNED, 'translation');
    element.className = `oit-translation oit-${this.options?.theme ?? 'subtle'}`;
    element.setAttribute('lang', this.options?.targetLanguage ?? '');
    element.setAttribute('dir', /^(ar|he|fa|ur)(-|$)/.test(this.options?.targetLanguage ?? '') ? 'rtl' : 'auto');
    if (tail) tail.after(element);
    else if (placement === 'append') record.host.append(element);
    else {
      record.host.after(element);
      if (wasLast) syncSiblingSpacing(record.host, element);
    }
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

  private report(): void { this.options?.onStatus?.(this.status()); }
}
