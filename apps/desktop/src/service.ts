import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { LocalApi } from './api.ts';

/**
 * Apps opened from the Finder get a bare PATH, without Homebrew, nvm or the Codex CLI. The
 * user's login shell knows them, so the local service sees the same tools as `npm start` does.
 */
export function loginEnvironment(base: NodeJS.ProcessEnv = process.env): { env: NodeJS.ProcessEnv; node?: string } {
  const shell = base.SHELL || '/bin/zsh';
  try {
    const output = execFileSync(shell, ['-lc', 'printf "%s\\n%s" "$PATH" "$(command -v node)"'], { encoding: 'utf8', timeout: 8_000, env: base });
    const [path, node] = output.split('\n');
    return { env: { ...base, ...(path ? { PATH: path } : {}) }, node: node || undefined };
  } catch { return { env: base }; }
}

export interface ServiceOptions {
  api: LocalApi;
  repoRoot: string;
  port: number;
  /** The node that built the app, if it still exists; otherwise the login shell's. */
  node?: string;
  logFile: string;
  timeoutMs?: number;
  spawner?: typeof spawn;
  environment?: () => { env: NodeJS.ProcessEnv; node?: string };
}

/**
 * Uses the local service if it is already running (the reader, extension and agent share it);
 * otherwise starts this repository's API and waits for it to answer. Returns the process it
 * started, so the app can stop it on quit, or undefined when it found one running.
 */
export async function ensureService(options: ServiceOptions): Promise<ChildProcess | undefined> {
  if (await options.api.healthy()) return undefined;
  const { env, node } = (options.environment ?? loginEnvironment)();
  const executable = options.node && existsSync(options.node) ? options.node : node || 'node';
  mkdirSync(dirname(options.logFile), { recursive: true });
  const log = openSync(options.logFile, 'a');
  const child = (options.spawner ?? spawn)(executable, ['--import', 'tsx', 'src/index.ts'], {
    cwd: join(options.repoRoot, 'services', 'api'), env: { ...env, PORT: String(options.port) }, stdio: ['ignore', log, log],
  });
  let exited: string | undefined;
  child.once('exit', code => { exited = `exited with code ${code}`; });
  child.once('error', error => { exited = error.message; });
  const deadline = Date.now() + (options.timeoutMs ?? 60_000);
  while (Date.now() < deadline) {
    if (exited) throw new Error(`The local service ${exited}.`);
    if (await options.api.healthy()) return child;
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  child.kill('SIGTERM');
  throw new Error('The local service did not answer in time.');
}
