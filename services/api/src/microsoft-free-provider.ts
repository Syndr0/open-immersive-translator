import type { Provider, ProviderResult, Segment } from '@oit/core';
import { decodeHTMLStrict } from 'entities';

// Microsoft Translator's free endpoint: the one Microsoft Edge uses to translate pages.
// It is undocumented and needs no key, cookie or token. Its limits are not published,
// so batches stay well under the sizes it is known to accept.
const ENDPOINT = 'https://edge.microsoft.com/translate/translatetext';
const NAME = 'Microsoft Translator';
const MAX_SEGMENTS = 50;
const MAX_CHARACTERS = 10_000;
const MARKER = /⟪OIT_\d+⟫/g;

/** The endpoint reads a bare < as the start of a tag, so source markup goes out as entities. */
function toWire(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Back to plain text. All source markup went out as entities, so a tag in the reply is
 * unexpected and fails instead of reaching a renderer. The service sometimes drops a
 * placeholder's closing bracket right before Chinese text ("⟪OIT_0 进行"): a placeholder
 * of this paragraph gets its bracket back, and anything else is left for the checks below.
 */
function fromWire(text: string, source: string): string | null {
  if (/[<>]/.test(text)) return null;
  const tokens = new Set(source.match(MARKER) ?? []);
  const decoded = decodeHTMLStrict(text).replace(/⟪OIT_(\d+)(?![\d⟫])/g, (open, digits: string) => tokens.has(`⟪OIT_${digits}⟫`) ? `⟪OIT_${digits}⟫` : open);
  return decoded.trim() ? decoded : null;
}

class FreeEndpointError extends Error {
  constructor(message: string, readonly retryable = false, readonly status?: number) { super(message); }
}

/** Microsoft takes BCP 47 codes as they are (zh-Hans, zh-Hant). An empty source means detect it. */
function languageCode(value: string): string {
  const code = value.trim();
  if (!code || /^auto$/i.test(code)) return '';
  if (/^zh(?:-(?:CN|SG))?$/i.test(code)) return 'zh-Hans';
  if (/^zh-(?:TW|HK|MO)$/i.test(code)) return 'zh-Hant';
  if (!/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(code)) throw new FreeEndpointError(`Choose a valid source and target language for ${NAME}.`);
  return code;
}

function markersMatch(source: string, translated: string): boolean {
  const tokens = (text: string) => JSON.stringify((text.match(MARKER) ?? []).sort());
  return tokens(source) === tokens(translated) && !/⟪OIT_/.test(translated.replace(MARKER, ''));
}

function retryDelay(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 500);
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
  });
}

/** Shape/count validation is atomic; marker validation is isolated per segment below. */
async function requestTranslations(texts: string[], source: string, target: string, signal: AbortSignal): Promise<Array<string | null>> {
  const url = new URL(ENDPOINT);
  url.search = new URLSearchParams({ from: source, to: target, isEnterpriseClient: 'false' }).toString();
  let last = new FreeEndpointError(`${NAME} is unavailable. Try again later.`);
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted();
    try {
      const response = await fetch(url, {
        method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(texts.map(toWire)), signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if (response.status === 429) throw new FreeEndpointError(`${NAME} is rate limited (HTTP 429). Wait a moment before retrying.`, false, 429);
        throw new FreeEndpointError(`${NAME} is unavailable (HTTP ${response.status}). Try again later or choose another service.`, response.status >= 500, response.status);
      }
      let envelope: unknown;
      try { envelope = await response.json(); }
      catch { throw new FreeEndpointError(`${NAME} returned invalid JSON.`); }
      if (!Array.isArray(envelope) || envelope.length !== texts.length) throw new FreeEndpointError(`${NAME} returned a mismatched segment count.`);
      const translated = envelope.map((item: unknown, index) => {
        const text = (item as { translations?: Array<{ text?: unknown }> } | null)?.translations?.[0]?.text;
        if (typeof text !== 'string' || !text.trim()) throw new FreeEndpointError(`${NAME} returned an invalid translation.`);
        return fromWire(text, texts[index]!);
      });
      signal.throwIfAborted();
      return translated;
    } catch (error) {
      signal.throwIfAborted();
      last = error instanceof FreeEndpointError ? error : new FreeEndpointError(`Cannot reach ${NAME}. Check your connection or choose another service.`, true);
      if (!last.retryable || attempt === 1) break;
      await retryDelay(signal);
    }
  }
  throw last;
}

interface FallbackPart { owner: number; index: number; text: string; before: string; after: string }
interface FallbackPlan { source: string; parts: string[]; error?: string }

/** The no-key default. Our conservative budgets are not service quotas. */
export function microsoftFreeProvider(): Provider {
  return {
    kind: 'microsoft-free', model: '', configured: true,
    cacheNamespace: 'microsoft-free:edge:translatetext:escaped:local-marker-fallback:v1',
    batch: { maxSegments: MAX_SEGMENTS, maxCharacters: MAX_CHARACTERS },
    async translate(segments: Segment[], source: string, target: string, signal: AbortSignal): Promise<ProviderResult[]> {
      signal.throwIfAborted();
      if (!segments.length) return [];
      if (segments.length > MAX_SEGMENTS || segments.reduce((sum, segment) => sum + segment.text.length, 0) > MAX_CHARACTERS) throw new FreeEndpointError(`${NAME} is limited to ${MAX_SEGMENTS} segments and ${MAX_CHARACTERS} characters per application batch.`);
      if (new Set(segments.map(segment => segment.id)).size !== segments.length || segments.some(segment => !segment.id || typeof segment.text !== 'string' || !segment.text.trim())) throw new FreeEndpointError('Use unique IDs and nonempty text for each free translation segment.');
      const targetCode = languageCode(target);
      if (!targetCode) throw new FreeEndpointError(`Choose an explicit target language for ${NAME}.`);
      const sourceCode = languageCode(source || 'auto');
      if (sourceCode && sourceCode.toLowerCase() === targetCode.toLowerCase()) return segments.map(segment => ({ ...segment }));
      const outputs: ProviderResult[] = segments.map(segment => ({ ...segment }));
      const remote = segments.map((segment, index) => ({ ...segment, index })).filter(segment => /\p{L}/u.test(segment.text.replace(MARKER, '')));
      // Marker-only/numeric/punctuation units need no remote request.
      if (!remote.length) return outputs;
      const translated = await requestTranslations(remote.map(segment => segment.text), sourceCode, targetCode, signal);
      const plans = new Map<number, FallbackPlan>();
      const parts: FallbackPart[] = [];
      remote.forEach((segment, index) => {
        const text = translated[index]!;
        if (text !== null && markersMatch(segment.text, text)) { outputs[segment.index] = { id: segment.id, text }; return; }
        // Keep identities local if the service rewrites even one marker: only the prose
        // between markers is translated again. Whitespace and punctuation stay as written.
        const plan: FallbackPlan = { source: segment.text, parts: segment.text.split(/(⟪OIT_\d+⟫)/g) };
        plans.set(segment.index, plan);
        plan.parts.forEach((part, partIndex) => {
          if (/^⟪OIT_\d+⟫$/.test(part) || !/\p{L}/u.test(part)) return;
          const before = part.match(/^\s*/)?.[0] || '', after = part.match(/\s*$/)?.[0] || '';
          const prose = part.slice(before.length, part.length - after.length);
          if (prose) parts.push({ owner: segment.index, index: partIndex, text: prose, before, after });
        });
      });
      const groups: FallbackPart[][] = [];
      let group: FallbackPart[] = [], characters = 0;
      for (const part of parts) {
        if (group.length && (group.length >= MAX_SEGMENTS || characters + part.text.length > MAX_CHARACTERS)) { groups.push(group); group = []; characters = 0; }
        group.push(part); characters += part.text.length;
      }
      if (group.length) groups.push(group);
      // Sequential fallback groups preserve the broker's global two-request cap.
      for (const candidates of groups) {
        signal.throwIfAborted();
        const active = candidates.filter(part => !plans.get(part.owner)!.error);
        if (!active.length) continue;
        try {
          const fallback = await requestTranslations(active.map(part => part.text), sourceCode, targetCode, signal);
          active.forEach((part, index) => {
            const text = fallback[index]!;
            const plan = plans.get(part.owner)!;
            if (text === null || /⟪OIT_/.test(text)) { plan.error = `${NAME} returned unsafe markup or protected tokens during recovery.`; return; }
            plan.parts[part.index] = part.before + text.trim() + part.after;
          });
        } catch (error) {
          signal.throwIfAborted();
          const message = error instanceof FreeEndpointError ? error.message : `${NAME} could not safely recover this paragraph.`;
          for (const part of active) plans.get(part.owner)!.error = message;
          if (error instanceof FreeEndpointError && error.status === 429) {
            // A shared endpoint quota applies to the remaining recovery groups too.
            for (const plan of plans.values()) plan.error ||= message;
            break;
          }
        }
      }
      for (const [index, plan] of plans) {
        signal.throwIfAborted();
        const text = plan.parts.join('');
        outputs[index] = plan.error || !markersMatch(plan.source, text)
          ? { id: segments[index]!.id, error: plan.error || `${NAME} could not preserve protected math/code/link tokens.` }
          : { id: segments[index]!.id, text };
      }
      signal.throwIfAborted();
      return outputs;
    },
  };
}
