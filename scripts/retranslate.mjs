/**
 * Translates again the passages whose translation lacks italics, bold, code or line breaks that the source has, as
 * after scripts/restore-structure.mjs, with the service chosen in the app. All other translations stay as they are:
 *   node --import tsx scripts/retranslate.mjs <data folder> <document id>... [--language=zh-Hans] [--limit=20] [--dry-run]
 * This uses the quota of that service. Back up library.sqlite first, and translate nothing in the app meanwhile.
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { providerFromEnv } from '../services/api/src/provider.ts';
import { retranslate } from '../services/api/src/retranslate.ts';
import { SettingsFile, settingsToEnv } from '../services/api/src/settings.ts';
import { Store } from '../services/api/src/store.ts';

config({ path: join(fileURLToPath(new URL('..', import.meta.url)), '.env'), quiet: true });
const option = name => process.argv.find(argument => argument.startsWith(`--${name}=`))?.split('=')[1];
const [folder, ...ids] = process.argv.slice(2).filter(argument => !argument.startsWith('--'));
const limit = option('limit') === undefined ? undefined : Number(option('limit'));
if (!folder || !ids.length || !existsSync(join(folder, 'library.sqlite')) || limit !== undefined && !(limit >= 1)) {
  console.error('Usage: node --import tsx scripts/retranslate.mjs <data folder> <document id>... [--language=zh-Hans] [--limit=20] [--dry-run]');
  process.exit(1);
}
const { settings, error } = await new SettingsFile(resolve(folder)).loadWithStatus();
if (error) { console.error(error); process.exit(1); }
const provider = providerFromEnv(settings ? settingsToEnv(settings, process.env) : process.env);
const store = new Store(resolve(folder));
await store.initialize({ recoverInterrupted: false });
const stop = new AbortController();
process.once('SIGINT', () => stop.abort(new Error('Stopped')));
try {
  console.log(`${provider.kind} ${provider.model}`);
  for (const id of ids) {
    let shown = 0;
    const done = await retranslate(store, provider, id, option('language') ?? 'zh-Hans', {
      limit, dryRun: process.argv.includes('--dry-run'), signal: stop.signal,
      onProgress: ({ wanted, replaced }) => { if (replaced >= shown + 100) { shown = replaced; console.log(`  ${replaced} of ${wanted}`); } },
    });
    console.log(done ? `${id}: ${done.wanted} passages, ${done.replaced} replaced, ${done.partial} still lack some marks, ${done.failed} failed` : `${id}: not in the library, still being read, or not translated into this language`);
  }
} finally { await store.close(); }
