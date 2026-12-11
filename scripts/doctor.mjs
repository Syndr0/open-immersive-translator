#!/usr/bin/env node
// Verifies a local Open Immersive Translator installation and prints a concise status report.
// Used by humans and AI agents after setup. Exits non-zero when a required check fails.
// Flags: --json (machine-readable output), --offline (skip checking the live local API).
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = new Set(process.argv.slice(2));
const asJson = args.has('--json');
const offline = args.has('--offline');
const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

/** Minimal .env parser so doctor works even before dependencies are installed. */
function readDotEnv(filePath) {
  if (!existsSync(filePath)) return undefined;
  const values = {};
  for (const rawLine of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

function isExecutable(filePath) {
  try {
    accessSync(filePath, isWin ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function semverGte(version, minMajor, minMinor, minPatch = 0) {
  const [major = 0, minor = 0, patch = 0] = version.split('.').map(part => Number.parseInt(part, 10) || 0);
  if (major !== minMajor) return major > minMajor;
  if (minor !== minMinor) return minor > minMinor;
  return patch >= minPatch;
}

const dotEnv = readDotEnv(join(repoRoot, '.env'));
const env = { ...(dotEnv ?? {}), ...process.env };
const port = Number(env.PORT || 8787);
const apiOrigin = (env.OIT_API_URL || `http://127.0.0.1:${port}`).replace(/\/$/, '');
const readerDist = join(repoRoot, 'apps', 'reader', 'dist');
const extensionDist = join(repoRoot, 'apps', 'extension', 'dist');

const checks = [];
const add = (name, status, detail) => checks.push({ name, status, detail });

// 1. Node.js version
const nodeVersion = process.versions.node;
add(
  'node',
  semverGte(nodeVersion, 22, 13, 0) ? 'ok' : 'fail',
  semverGte(nodeVersion, 22, 13, 0) ? `v${nodeVersion}` : `v${nodeVersion} (requires >= 22.13.0)`,
);

// 2. Dependencies and builds
add(
  'dependencies',
  existsSync(join(repoRoot, 'node_modules')) ? 'ok' : 'fail',
  existsSync(join(repoRoot, 'node_modules')) ? 'node_modules installed' : 'missing node_modules (run npm ci)',
);
add(
  'reader-build',
  existsSync(join(readerDist, 'index.html')) ? 'ok' : 'fail',
  existsSync(join(readerDist, 'index.html')) ? 'apps/reader/dist ready' : 'missing apps/reader/dist (run npm run build)',
);
add(
  'extension-build',
  existsSync(join(extensionDist, 'manifest.json')) ? 'ok' : 'fail',
  existsSync(join(extensionDist, 'manifest.json')) ? extensionDist : 'missing apps/extension/dist (run npm run build)',
);

// 3. .env presence
add(
  'env-file',
  dotEnv ? 'ok' : 'warn',
  dotEnv ? '.env present' : '.env not found (defaults to microsoft-free and basic parser)',
);

// 4. Local API health
if (offline) {
  add('api', 'warn', `skipped (--offline); expected at ${apiOrigin}`);
} else {
  try {
    const response = await fetch(`${apiOrigin}/api/health`, { signal: AbortSignal.timeout(2_500) });
    if (!response.ok) {
      add('api', 'fail', `${apiOrigin}/api/health returned HTTP ${response.status}`);
    } else {
      const health = await response.json();
      const doc = health?.provider?.kind ?? 'unknown';
      const docModel = health?.provider?.model ? ` (${health.provider.model})` : '';
      const web = health?.website?.kind ?? doc;
      const configured = health?.provider?.configured !== false;
      add(
        'api',
        configured ? 'ok' : 'warn',
        `${apiOrigin} · documents: ${doc}${docModel}${web !== doc ? `, websites: ${web}` : ''}${configured ? '' : ' (provider not configured)'}`,
      );
    }
  } catch {
    add('api', 'fail', `not reachable at ${apiOrigin} (start the desktop app or run npm start)`);
  }
}

// 5. Paper layout parser
const parser = (env.PARSER || 'basic').trim().toLowerCase();
if (parser === 'mineru') {
  const tier = (env.MINERU_TIER || 'basic').trim();
  const defaultBin = isWin ? '.venv-mineru/Scripts/mineru-kit.exe' : '.venv-mineru/bin/mineru-kit';
  const mineruBin = resolve(repoRoot, env.MINERU_COMMAND || defaultBin);
  if (!isExecutable(mineruBin)) {
    add('parser', 'fail', `PARSER=mineru, but ${mineruBin} was not found`);
  } else {
    const verify = spawnSync(mineruBin, ['models', 'verify', '--tier', tier], {
      encoding: 'utf8',
      timeout: 20_000,
      env: { ...process.env, ORT_DISABLE_TELEMETRY: process.env.ORT_DISABLE_TELEMETRY ?? '1' },
    });
    if (verify.status === 0) {
      add('parser', 'ok', `mineru ready (tier: ${tier})`);
    } else {
      const reason = (verify.stderr || verify.stdout || verify.error?.message || 'model verification failed').trim().split(/\r?\n/)[0];
      add('parser', 'fail', `mineru models not ready for tier ${tier}: ${reason.slice(0, 180)}`);
    }
  }
} else if (parser === 'docling') {
  const defaultPy = isWin ? '.venv-docling/Scripts/python.exe' : '.venv-docling/bin/python';
  const pythonBin = resolve(repoRoot, env.DOCLING_PYTHON || defaultPy);
  add(
    'parser',
    isExecutable(pythonBin) ? 'ok' : 'fail',
    isExecutable(pythonBin) ? `docling ready (${pythonBin})` : `PARSER=docling, but ${pythonBin} was not found`,
  );
} else {
  add('parser', 'warn', 'basic text-layer parser (set PARSER=mineru for paper math, figures and tables)');
}

// 6. macOS menu-bar app
if (isMac) {
  const systemApp = '/Applications/Open Immersive Translator.app';
  const userApp = join(homedir(), 'Applications', 'Open Immersive Translator.app');
  const installedApp = existsSync(systemApp) ? systemApp : existsSync(userApp) ? userApp : undefined;
  const builtApp = join(repoRoot, 'apps', 'desktop', 'release', `Open Immersive Translator-darwin-${process.arch}`, 'Open Immersive Translator.app');
  if (installedApp) {
    add('desktop-app', 'ok', installedApp);
  } else if (existsSync(builtApp)) {
    add('desktop-app', 'warn', `built at ${builtApp} (not copied to /Applications yet)`);
  } else {
    add('desktop-app', 'warn', 'not packaged yet (run npm run desktop:package)');
  }
}

// 7. Agent skills
const home = homedir();
const codebuddyRoot = process.env.CODEBUDDY_CONFIG_DIR || join(home, '.codebuddy');
const skillTargets = [
  ['Codex', join(process.env.CODEX_HOME || join(home, '.codex'), 'skills', 'immersive-translate', 'SKILL.md')],
  ['Claude Code', join(home, '.claude', 'skills', 'immersive-translate', 'SKILL.md')],
  ['Antigravity', join(home, '.gemini', 'config', 'skills', 'immersive-translate', 'SKILL.md')],
  ['WorkBuddy', join(home, '.workbuddy', 'skills', 'immersive-translate', 'SKILL.md')],
  ['CodeBuddy', join(codebuddyRoot, 'skills', 'immersive-translate', 'SKILL.md')],
  ['DeepSeek Harness', join(home, '.dsh', 'skills', 'immersive-translate', 'SKILL.md')],
  ['Shared', join(home, '.agents', 'skills', 'immersive-translate', 'SKILL.md')],
];
const installedSkills = skillTargets.filter(([, file]) => existsSync(file)).map(([agent]) => agent);
add(
  'agent-skills',
  installedSkills.length ? 'ok' : 'warn',
  installedSkills.length ? `installed for ${installedSkills.join(', ')}` : 'not installed (run npm run install-skills)',
);

const failed = checks.some(item => item.status === 'fail');
const report = {
  ok: !failed,
  repoRoot,
  readerUrl: apiOrigin,
  extensionPath: extensionDist,
  checks,
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const icon = { ok: 'OK  ', warn: 'WARN', fail: 'FAIL' };
  console.log('Open Immersive Translator — Setup Doctor\n');
  for (const item of checks) {
    console.log(`  [${icon[item.status]}] ${item.name.padEnd(16)} ${item.detail}`);
  }
  console.log(`\n  Reader:     ${apiOrigin}`);
  console.log(`  Extension:  ${extensionDist}`);
  console.log(`  Result:     ${failed ? 'Action needed (see FAIL items above)' : 'Ready to use'}`);
}

process.exit(failed ? 1 : 0);
