import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { DocumentKind, DocumentTranslation, SourceDocument, TranslationCache } from '@oit/core';

export const ASSET_NAME = /^[a-z0-9-]{1,64}\.(?:png|jpg|webp|gif)$/;
export const assetMimeType = (name: string) => name.endsWith('.jpg') ? 'image/jpeg' : name.endsWith('.webp') ? 'image/webp' : name.endsWith('.gif') ? 'image/gif' : 'image/png';
export interface DocumentAsset { name: string; bytes: Buffer }

export interface DocumentSummary {
  id: string;
  name: string;
  format: string;
  kind?: DocumentKind;
  pageCount?: number;
  chapterCount?: number;
  blockCount: number;
  createdAt: string;
}

export interface DocumentRecord {
  document: SourceDocument;
  translations: Record<string, DocumentTranslation>;
  latestLanguage?: string;
}

const ID = /^[0-9a-f-]{36}$/;
const CACHE_LIMIT = 200_000;

/**
 * Documents, translations and the translation cache live in one SQLite database
 * (WAL mode); source files and figures stay on disk beside it.
 *
 * - Every `load` returns a freshly parsed record, so a caller that edits one never
 *   changes what another request or job sees.
 * - Translations are stored one row per block, so saving a batch writes that batch
 *   only, and the document list reads summary columns without parsing any blocks.
 * - Nothing is held in memory beyond SQLite's own page cache.
 */
export class Store implements TranslationCache {
  private db!: DatabaseSync;
  private statements!: ReturnType<Store['prepare']>;
  private cacheWrites = 0;
  // File writes (sources and figures) still in flight; shutdown waits for them.
  private writes = new Set<Promise<unknown>>();
  constructor(readonly directory: string) {}

  async initialize(options: { recoverInterrupted?: boolean } = {}) {
    await mkdir(join(this.directory, 'assets'), { recursive: true });
    await mkdir(join(this.directory, 'sources'), { recursive: true });
    this.db = new DatabaseSync(join(this.directory, 'library.sqlite'));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, format TEXT NOT NULL, page_count INTEGER,
        block_count INTEGER NOT NULL, created_at TEXT NOT NULL, latest_language TEXT, body TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS documents_created ON documents (created_at DESC);
      CREATE TABLE IF NOT EXISTS units (
        document_id TEXT NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
        language TEXT NOT NULL, block_id TEXT NOT NULL, text TEXT NOT NULL,
        PRIMARY KEY (document_id, language, block_id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    // Added after the first SQLite release: which file a document came from, and the
    // parser that read it, so a second upload of the same file reuses the result.
    const columns = new Set((this.db.prepare('PRAGMA table_info(documents)').all() as Array<{ name: string }>).map(column => column.name));
    if (!columns.has('source_hash')) this.db.exec('ALTER TABLE documents ADD COLUMN source_hash TEXT');
    if (!columns.has('parser_key')) this.db.exec('ALTER TABLE documents ADD COLUMN parser_key TEXT');
    this.db.exec('CREATE INDEX IF NOT EXISTS documents_source ON documents (source_hash, parser_key)');
    this.statements = this.prepare();
    if (options.recoverInterrupted !== false) this.finishInterrupted();
    await this.importJsonFiles();
  }

  private prepare() {
    const db = this.db;
    return {
      cacheGet: db.prepare('SELECT value FROM cache WHERE key = ?'),
      // Replacing moves the row to the end, so the oldest-written entries go first.
      cacheSet: db.prepare('INSERT OR REPLACE INTO cache (key, value) VALUES (?, ?)'),
      cacheTrim: db.prepare(`DELETE FROM cache WHERE rowid IN (SELECT rowid FROM cache ORDER BY rowid LIMIT max(0, (SELECT count(*) FROM cache) - ${CACHE_LIMIT}))`),
      insert: db.prepare('INSERT INTO documents (id, name, format, page_count, block_count, created_at, latest_language, body, source_hash, parser_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
      parsed: db.prepare('SELECT id FROM documents WHERE source_hash = ? AND parser_key = ? ORDER BY created_at DESC LIMIT 1'),
      parserKey: db.prepare('UPDATE documents SET parser_key = ? WHERE id = ?'),
      interrupted: db.prepare("SELECT id FROM documents WHERE json_extract(body, '$.parsing') IS NOT NULL"),
      update: db.prepare('UPDATE documents SET name = ?, format = ?, page_count = ?, block_count = ?, body = ? WHERE id = ?'),
      latest: db.prepare('UPDATE documents SET latest_language = ? WHERE id = ?'),
      document: db.prepare('SELECT body, latest_language FROM documents WHERE id = ?'),
      exists: db.prepare('SELECT 1 FROM documents WHERE id = ?'),
      units: db.prepare('SELECT language, block_id, text FROM units WHERE document_id = ?'),
      unit: db.prepare('INSERT OR REPLACE INTO units (document_id, language, block_id, text) VALUES (?, ?, ?, ?)'),
      clearUnits: db.prepare('DELETE FROM units WHERE document_id = ?'),
      list: db.prepare("SELECT id, name, format, page_count, block_count, created_at, json_extract(body, '$.kind') AS kind, json_array_length(body, '$.chapters') AS chapter_count FROM documents ORDER BY created_at DESC"),
      search: db.prepare(`
        SELECT d.id, d.name, d.format, d.page_count, d.block_count, d.created_at,
          json_extract(d.body, '$.kind') AS kind, json_array_length(d.body, '$.chapters') AS chapter_count
        FROM documents d
        WHERE lower(d.name) LIKE ? ESCAPE '\\'
           OR EXISTS (
             SELECT 1 FROM json_each(d.body, '$.blocks') b
             WHERE lower(json_extract(b.value, '$.text')) LIKE ? ESCAPE '\\'
           )
           OR EXISTS (
             SELECT 1 FROM units u
             WHERE u.document_id = d.id AND lower(u.text) LIKE ? ESCAPE '\\'
           )
        ORDER BY d.created_at DESC
      `),
      remove: db.prepare('DELETE FROM documents WHERE id = ?'),
    } satisfies Record<string, StatementSync>;
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  get(key: string) { return (this.statements.cacheGet.get(key) as { value: string } | undefined)?.value; }
  set(key: string, value: string) {
    this.statements.cacheSet.run(key, value);
    if (++this.cacheWrites % 500 === 0) this.statements.cacheTrim.run();
  }

  /** `parserKey` marks a complete parse that later uploads of the same file may reuse. */
  async create(document: SourceDocument, source: Buffer, assets: DocumentAsset[] = [], parserKey?: string) {
    await this.track((async () => {
      await writeFile(this.sourcePath(document.id), source, { flag: 'wx' });
      if (assets.length) {
        await mkdir(this.assetDirectory(document.id));
        for (const asset of assets) await writeFile(this.assetPath(document.id, asset.name)!, asset.bytes, { flag: 'wx' });
      }
    })());
    this.statements.insert.run(document.id, document.name, document.format, document.pageCount ?? null, document.blocks.length, document.createdAt, null, JSON.stringify(document), document.sourceHash, parserKey ?? null);
    return { document, translations: {} } satisfies DocumentRecord;
  }

  /** The newest document read from the same file by the same parser, with its figures and formula images. */
  async findParsed(sourceHash: string, parserKey: string): Promise<{ document: SourceDocument; assets: DocumentAsset[] } | undefined> {
    const row = this.statements.parsed.get(sourceHash, parserKey) as { id: string } | undefined;
    const record = row && await this.load(row.id);
    if (!record) return undefined;
    const names = new Set([
      ...record.document.blocks.flatMap(block => block.asset ? [block.asset] : []),
      ...(record.document.metadata?.coverAsset ? [record.document.metadata.coverAsset] : []),
    ]);
    try {
      const assets = await Promise.all([...names].map(async name => ({ name, bytes: await readFile(this.assetPath(record.document.id, name)!) })));
      return { document: record.document, assets };
    } catch { return undefined; }
  }

  /**
   * Replaces the blocks of a document that is still being read, adding new images.
   * Returns false when the document was deleted meanwhile.
   */
  async updateParse(document: SourceDocument, assets: DocumentAsset[], parserKey?: string): Promise<boolean> {
    if (!this.statements.exists.get(document.id)) return false;
    await this.track((async () => {
      await mkdir(this.assetDirectory(document.id), { recursive: true });
      for (const asset of assets) {
        await writeFile(this.assetPath(document.id, asset.name)!, asset.bytes, { flag: 'wx' }).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; });
      }
    })());
    const changed = this.statements.update.run(document.name, document.format, document.pageCount ?? null, document.blocks.length, JSON.stringify(document), document.id).changes > 0;
    // Deleted while the images were being written: remove what was just added.
    if (!changed) { await rm(this.assetDirectory(document.id), { recursive: true, force: true }); return false; }
    if (parserKey) this.statements.parserKey.run(parserKey, document.id);
    return true;
  }

  /** Writes newly parsed chapter assets without touching existing files. */
  async saveAssets(id: string, assets: DocumentAsset[]): Promise<boolean> {
    if (!assets.length) return Boolean(this.statements.exists.get(id));
    if (!this.statements.exists.get(id)) return false;
    await this.track((async () => {
      await mkdir(this.assetDirectory(id), { recursive: true });
      for (const asset of assets) {
        await writeFile(this.assetPath(id, asset.name)!, asset.bytes, { flag: 'wx' }).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; });
      }
    })());
    return Boolean(this.statements.exists.get(id));
  }

  /** A restart stops any PDF still being read; what was read stays, with a note. */
  finishInterrupted() {
    for (const { id } of this.statements.interrupted.all() as Array<{ id: string }>) {
      const row = this.statements.document.get(id) as { body: string };
      const { parsing, ...document } = JSON.parse(row.body) as SourceDocument;
      document.warnings = [...document.warnings, `Reading stopped at page ${parsing!.pages} of ${parsing!.total} when the server restarted. Import the file again to read the rest.`];
      this.statements.update.run(document.name, document.format, document.pageCount ?? null, document.blocks.length, JSON.stringify(document), id);
    }
  }

  async load(id: string): Promise<DocumentRecord | undefined> {
    if (!ID.test(id)) return undefined;
    const row = this.statements.document.get(id) as { body: string; latest_language: string | null } | undefined;
    if (!row) return undefined;
    const translations: Record<string, DocumentTranslation> = {};
    for (const unit of this.statements.units.all(id) as Array<{ language: string; block_id: string; text: string }>) {
      (translations[unit.language] ??= { targetLanguage: unit.language, units: {} }).units[unit.block_id] = unit.text;
    }
    return { document: JSON.parse(row.body) as SourceDocument, translations, ...(row.latest_language ? { latestLanguage: row.latest_language } : {}) };
  }

  /** A document without its translations, for work that only follows its blocks. */
  async document(id: string): Promise<SourceDocument | undefined> {
    const row = ID.test(id) ? this.statements.document.get(id) as { body: string } | undefined : undefined;
    return row && JSON.parse(row.body) as SourceDocument;
  }

  async list(query?: string): Promise<DocumentSummary[]> {
    const trimmed = query?.trim().slice(0, 200);
    const rows = trimmed
      ? (() => {
          const pattern = `%${trimmed.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
          return this.statements.search.all(pattern, pattern, pattern);
        })()
      : this.statements.list.all();
    return (rows as Array<{ id: string; name: string; format: string; page_count: number | null; block_count: number; created_at: string; kind: string | null; chapter_count: number | null }>)
      .map(row => ({
        id: row.id, name: row.name, format: row.format,
        ...(row.kind === 'book' || row.kind === 'document' ? { kind: row.kind } : {}),
        ...(row.page_count === null ? {} : { pageCount: row.page_count }),
        ...(row.chapter_count ? { chapterCount: row.chapter_count } : {}),
        blockCount: row.block_count, createdAt: row.created_at,
      }));
  }

  async delete(id: string) {
    if (!ID.test(id) || !this.statements.remove.run(id).changes) return false;
    await Promise.all([...this.writes].map(write => write.catch(() => {})));
    await rm(this.sourcePath(id), { force: true });
    await rm(this.assetDirectory(id), { recursive: true, force: true });
    return true;
  }

  /**
   * Saves translations for some blocks and leaves every other block as it was.
   * Returns false when the document was deleted meanwhile.
   */
  async saveUnits(id: string, language: string, units: Record<string, string>): Promise<boolean> {
    return this.transaction(() => {
      if (!this.statements.exists.get(id)) return false;
      for (const [blockId, text] of Object.entries(units)) this.statements.unit.run(id, language, blockId, text);
      this.statements.latest.run(language, id);
      return true;
    });
  }

  /** Changes a document's blocks atomically; a deleted document is left deleted. */
  async updateDocument(id: string, change: (document: SourceDocument) => SourceDocument): Promise<SourceDocument | undefined> {
    return this.transaction(() => {
      const row = this.statements.document.get(id) as { body: string } | undefined;
      if (!row) return undefined;
      const next = change(JSON.parse(row.body) as SourceDocument);
      this.statements.update.run(next.name, next.format, next.pageCount ?? null, next.blocks.length, JSON.stringify(next), id);
      return next;
    });
  }

  /** Replaces a whole record (document and every translation). A deleted document stays deleted. */
  async save(record: DocumentRecord) {
    const { document } = record;
    this.transaction(() => {
      if (!this.statements.update.run(document.name, document.format, document.pageCount ?? null, document.blocks.length, JSON.stringify(document), document.id).changes) return;
      this.statements.clearUnits.run(document.id);
      for (const translation of Object.values(record.translations)) {
        for (const [blockId, text] of Object.entries(translation.units)) this.statements.unit.run(document.id, translation.targetLanguage, blockId, text);
      }
      this.statements.latest.run(record.latestLanguage ?? null, document.id);
    });
  }

  sourcePath(id: string) { return join(this.directory, 'sources', `${id}.bin`); }
  private assetDirectory(id: string) { return join(this.directory, 'assets', id); }
  /** Asset names are generated by the parser; anything else is rejected. */
  assetPath(id: string, name: string) { return ASSET_NAME.test(name) ? join(this.assetDirectory(id), name) : undefined; }

  /** Waits for file writes in flight, then closes the database. */
  async close() {
    await Promise.all([...this.writes].map(write => write.catch(() => {})));
    if (this.db?.isOpen) this.db.close();
  }

  private async track<T>(write: Promise<T>): Promise<T> {
    this.writes.add(write);
    try { return await write; } finally { this.writes.delete(write); }
  }

  /** Earlier versions kept one JSON file per document and a cache.json; both are imported once and moved aside. */
  private async importJsonFiles() {
    const folder = join(this.directory, 'documents');
    let names: string[] = [];
    try { names = (await readdir(folder)).filter(name => /^[0-9a-f-]{36}\.json$/.test(name)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const records: DocumentRecord[] = [];
    for (const name of names) {
      try { records.push(JSON.parse(await readFile(join(folder, name), 'utf8')) as DocumentRecord); }
      catch { /* An unreadable file stays in the moved-aside folder. */ }
    }
    let cache: [string, string][] = [];
    const cacheFile = join(this.directory, 'cache.json');
    try { cache = JSON.parse(await readFile(cacheFile, 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') cache = []; }
    if (!records.length && !cache.length) return;
    this.transaction(() => {
      for (const { document, translations, latestLanguage } of records) {
        if (this.statements.exists.get(document.id)) continue;
        this.statements.insert.run(document.id, document.name, document.format, document.pageCount ?? null, document.blocks.length, document.createdAt, latestLanguage ?? null, JSON.stringify(document), document.sourceHash ?? null, null);
        for (const translation of Object.values(translations ?? {})) {
          for (const [blockId, text] of Object.entries(translation.units)) this.statements.unit.run(document.id, translation.targetLanguage, blockId, text);
        }
      }
      for (const entry of cache.slice(-CACHE_LIMIT)) if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string') this.statements.cacheSet.run(entry[0], entry[1]);
    });
    if (names.length) await rename(folder, `${folder}-imported-${Date.now()}`);
    if (cache.length) await rename(cacheFile, `${cacheFile}.imported`);
  }
}
