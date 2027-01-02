/**
 * Gives PDFs already in the library what the importer now recovers: bullets, dropped headings, emphasis, inline code,
 * mended letters and framed passages. Nothing is read or translated again, and translations stay with their blocks:
 *   node --import tsx scripts/restore-structure.mjs <data folder> <document id>... [--dry-run]
 * Back up library.sqlite and try it on a copy first, and wait for a running translation to finish.
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { MineruService } from '../services/api/src/mineru.ts';
import { restoreStructureIn } from '../services/api/src/restore-structure.ts';
import { Store } from '../services/api/src/store.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
config({ path: join(root, '.env'), quiet: true });
const dryRun = process.argv.includes('--dry-run');
const [folder, ...ids] = process.argv.slice(2).filter(argument => argument !== '--dry-run');
if (!folder || !ids.length || !existsSync(join(folder, 'library.sqlite'))) {
  console.error('Usage: node --import tsx scripts/restore-structure.mjs <data folder> <document id>... [--dry-run]');
  process.exit(1);
}
const store = new Store(resolve(folder));
await store.initialize({ recoverInterrupted: false });
try {
  const mineru = new MineruService(process.env, root, join(resolve(folder), 'mineru'));
  for (const id of ids) {
    const done = await restoreStructureIn(store, mineru, id, dryRun);
    console.log(done ? `${id}: ${dryRun ? 'would change' : 'changed'} ${done.changed} blocks; ${done.lists} more list items, ${done.headings} more headings. New blocks: ${done.added.join(' | ') || 'none'}` : `${id}: not a fully read PDF, or MinerU's Python was not found.`);
  }
} finally { await store.close(); }
