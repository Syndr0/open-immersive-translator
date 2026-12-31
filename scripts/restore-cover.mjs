/**
 * Gives a book already in the library its whole cover:
 *   node --import tsx scripts/restore-cover.mjs <data folder> <document id> [page]
 * Try it on a copy of the data folder first. Only the image of the one figure on that page changes.
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { MineruService } from '../services/api/src/mineru.ts';
import { restoreCover } from '../services/api/src/restore-cover.ts';
import { Store } from '../services/api/src/store.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
config({ path: join(root, '.env'), quiet: true });
const [folder, id, page = '1'] = process.argv.slice(2);
if (!folder || !id || !existsSync(join(folder, 'library.sqlite'))) {
  console.error('Usage: node --import tsx scripts/restore-cover.mjs <data folder> <document id> [page]');
  process.exit(1);
}
const store = new Store(resolve(folder));
// Another process may be reading a document into this library; that is not ours to mark as stopped.
await store.initialize({ recoverInterrupted: false });
try {
  const done = await restoreCover(store, new MineruService(process.env, root, join(resolve(folder), 'mineru')), id, Number(page));
  console.log(done ? `Page ${page}: ${done.from} is now ${done.to}.` : `Nothing changed: page ${page} is not one picture that was cut down to one figure, or MinerU's Python was not found.`);
} finally { await store.close(); }
