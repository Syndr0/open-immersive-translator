export interface Segment { id: string; text: string }
/** An adapter can fail one identified segment while retaining successful peers. */
export type ProviderResult = Segment | { id: string; error: string };
export interface TranslationRequest {
  segments: Segment[];
  sourceLanguage?: string;
  targetLanguage: string;
  /** Background for terminology (e.g. a paper's title, abstract and glossary); never translated itself. */
  context?: string;
  /** Extracted bilingual glossary included in cache keys so resumes keep consistent terminology. */
  glossary?: string;
  /** Per-segment local background (section heading and preceding prose) keyed by segment ID; read-only. */
  segmentContext?: Readonly<Record<string, string>>;
  /** When true and supported by the provider, the first batch extracts a bilingual glossary alongside its translations. */
  extractGlossary?: boolean;
}
export interface TranslationResult extends Segment { cached?: boolean }
export interface TranslationResponse {
  results: TranslationResult[];
  errors: { id: string; message: string }[];
  provider: string;
  model: string;
  /** Bilingual glossary extracted jointly during Batch 0 when requested. */
  glossary?: string;
}
/**
 * figure: `asset` names a stored image; formula: `text` is LaTeX, or empty while
 * only its cropped `asset` image is known (`hint` then holds the PDF's own text
 * for it); table: `asset` names the original table image from a PDF, or `text` is
 * a Markdown pipe table when imported from Markdown; list: `marker` is the original
 * bullet or number, and `level` how deep the item is nested (from 1, left out for 1).
 */
export type BlockType = 'heading' | 'paragraph' | 'list' | 'caption' | 'reference' | 'footnote' | 'table' | 'code' | 'formula' | 'figure';
export type DocumentKind = 'document' | 'book';
export interface DocumentMetadata {
  title?: string;
  author?: string;
  language?: string;
  coverAsset?: string;
}
export interface DocumentChapter {
  id: string;
  title: string;
  /** 1-based outline depth (1 = part/chapter, 2 = section, ...). */
  level?: number;
  /** Inclusive 0-based index of the first block in `blocks`. */
  startBlock: number;
  /** Exclusive 0-based index past the last block in `blocks`. */
  endBlock: number;
  /** 1-based source page range when known (PDF books and textbooks). */
  startPage?: number;
  endPage?: number;
  /** False when a large PDF textbook chapter is deferred for on-demand parsing. */
  parsed?: boolean;
}
export interface ChapterProgress {
  translated: number;
  total: number;
  /** The chapter's name in the target language, once the whole chapter is translated. */
  title?: string;
}
export interface DocumentBlock {
  id: string;
  type: BlockType;
  text: string;
  page?: number;
  level?: number;
  marker?: string;
  asset?: string;
  /** Physical width of the cropped asset in PDF points (1 pt = 1/72 in), so high-DPI crops render at true scale. */
  widthPt?: number;
  hint?: string;
  /** The box the source draws around the block: neighbours with the same number stand in one. */
  box?: number;
}
export interface SourceDocument {
  id: string;
  name: string;
  format: string;
  kind?: DocumentKind;
  sourceHash: string;
  pageCount?: number;
  metadata?: DocumentMetadata;
  chapters?: DocumentChapter[];
  blocks: DocumentBlock[];
  warnings: string[];
  createdAt: string;
  /** Present while a long PDF is still being read: pages read so far of the total. */
  parsing?: { pages: number; total: number };
  /** Cached whole-file MinerU OCR classification for on-demand PDF chapter parsing. */
  pdfOcrMode?: 'auto' | 'txt' | 'ocr';
}
export interface DocumentTranslation {
  targetLanguage: string;
  units: Record<string, string>;
}
export interface TranslationJob {
  id: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  completed: number;
  /** For a document still being read, includes an estimate for the pages not read yet. */
  total: number;
  /** Share done, 0–1. It never goes back while the job runs, even when the estimated total grows. */
  progress?: number;
  /** Set when this job translates one chapter of a book rather than the entire document. */
  chapterId?: string;
  error?: string;
  result?: TranslationResponse;
}
export interface Provider {
  kind: string;
  model: string;
  configured: boolean;
  cacheNamespace?: string;
  /** Opt in to identified multi-segment calls; maxCharacters must be at least 2. */
  batch?: {
    maxSegments: number;
    maxCharacters: number;
    /** Optional soft character target for packing multiple segments without splitting a single longer segment. */
    targetCharacters?: number;
  };
  /** Requests the provider serves well at once; the broker defaults to 2. */
  concurrency?: number;
  translate(
    segments: Segment[],
    source: string,
    target: string,
    signal: AbortSignal,
    context?: string,
    onResult?: (result: ProviderResult) => void,
  ): Promise<ProviderResult[]>;
  /** Optional one-shot glossary extraction before translating a multi-batch document. */
  extractGlossary?(sample: string, source: string, target: string, signal: AbortSignal): Promise<string | undefined>;
  /** Optional joint call: translates Batch 0 and returns a concise bilingual glossary in the same request. */
  translateWithGlossary?(segments: Segment[], source: string, target: string, signal: AbortSignal, context?: string): Promise<{ results: ProviderResult[]; glossary?: string }>;
}
export interface TranslationCache {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}
