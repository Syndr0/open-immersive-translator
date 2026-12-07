// Packages the desktop app as a macOS .app in apps/desktop/release. The app runs this
// repository's local service, so it records where the repository and node are.
import { packager } from '@electron/packager';
import { execFileSync } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const name = 'Open Immersive Translator';
execFileSync(process.execPath, [join(here, 'build.mjs')], { stdio: 'inherit' });
const appConfig = join(here, 'dist', 'app-config.json');
await writeFile(appConfig, JSON.stringify({ repoRoot: resolve(here, '..', '..'), node: process.execPath }, null, 2));
try {
  const [output] = await packager({
    dir: here, out: join(here, 'release'), overwrite: true, name, executableName: name,
    platform: 'darwin', arch: process.arch, icon: join(here, 'assets', 'icon.icns'),
    appBundleId: 'local.open-immersive-translator', appCategoryType: 'public.app-category.productivity',
    asar: true, prune: false, quiet: true,
    // Only the bundled main process, its assets and package.json go into the app.
    ignore: [/^\/src(\/|$)/, /^\/test(\/|$)/, /^\/release(\/|$)/, /^\/node_modules(\/|$)/, /^\/build\.mjs$/, /^\/package\.mjs$/],
  });
  console.log(`Built ${join(output, `${name}.app`)}`);
} finally {
  // A development run finds the repository from its own location.
  await rm(appConfig, { force: true });
}
