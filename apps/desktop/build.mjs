// Bundles the desktop app: the Electron main process, the menu-bar panel and its preload bridge.
import { build } from 'esbuild';
import { copyFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, 'dist');
const common = { bundle: true, logLevel: 'warning' };
// The main process and the panel's preload run in Electron's Node; the panel page in Chromium.
await build({ ...common, entryPoints: [join(here, 'src', 'main.ts')], outfile: join(dist, 'main.cjs'), platform: 'node', format: 'cjs', target: 'node24', external: ['electron'] });
await build({ ...common, entryPoints: [join(here, 'src', 'preload.ts')], outfile: join(dist, 'preload.cjs'), platform: 'node', format: 'cjs', target: 'node24', external: ['electron'] });
await build({ ...common, entryPoints: [join(here, 'src', 'reader-preload.ts')], outfile: join(dist, 'reader-preload.cjs'), platform: 'node', format: 'cjs', target: 'node24', external: ['electron'] });
await build({ ...common, entryPoints: [join(here, 'src', 'panel', 'panel.ts')], outfile: join(dist, 'panel.js'), platform: 'browser', format: 'iife', target: 'chrome156' });
for (const file of ['panel.html', 'panel.css']) await copyFile(join(here, 'src', 'panel', file), join(dist, file));
