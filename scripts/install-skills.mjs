#!/usr/bin/env node
// Copies the skills in ./skills into the user-level skill folders of Codex, Claude Code and
// Antigravity. Re-run it after editing a skill. `--dry-run` only prints what it would do.
import { cp, mkdir, rm, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../skills/', import.meta.url));
const home = homedir();
const targets = [
  ['Codex', join(process.env.CODEX_HOME || join(home, '.codex'), 'skills')],
  ['Claude Code', join(home, '.claude', 'skills')],
  ['Antigravity', join(home, '.gemini', 'config', 'skills')],
];
const dryRun = process.argv.includes('--dry-run');

const skills = [];
for (const name of await readdir(source)) {
  if ((await stat(join(source, name))).isDirectory()) skills.push(name);
}
for (const [agent, folder] of targets) {
  for (const skill of skills) {
    const destination = join(folder, skill);
    console.log(`${dryRun ? 'Would install' : 'Installing'} ${skill} for ${agent}: ${destination}`);
    if (dryRun) continue;
    await mkdir(folder, { recursive: true });
    // Replace only this skill's own folder, so files removed from the skill do not linger.
    await rm(destination, { recursive: true, force: true });
    await cp(join(source, skill), destination, { recursive: true });
  }
}
