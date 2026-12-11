#!/usr/bin/env node
// Copies the skills in ./skills into user-level skill folders for Codex, Claude Code,
// Antigravity, the shared ~/.agents/skills directory, and (when present, or with `--all`)
// WorkBuddy, CodeBuddy and DeepSeek Harness (dsh). Re-run after editing a skill.
// `--dry-run` only prints what it would do.
import { existsSync } from 'node:fs';
import { cp, mkdir, rm, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../skills/', import.meta.url));
const home = homedir();
const dryRun = process.argv.includes('--dry-run');
const installAll = process.argv.includes('--all');
const codebuddyRoot = process.env.CODEBUDDY_CONFIG_DIR || join(home, '.codebuddy');

const alwaysTargets = [
  ['Codex', join(process.env.CODEX_HOME || join(home, '.codex'), 'skills')],
  ['Claude Code', join(home, '.claude', 'skills')],
  ['Antigravity', join(home, '.gemini', 'config', 'skills')],
  ['Shared (~/.agents/skills)', join(home, '.agents', 'skills')],
];
const optionalTargets = [
  ['WorkBuddy', join(home, '.workbuddy'), join(home, '.workbuddy', 'skills')],
  ['CodeBuddy', codebuddyRoot, join(codebuddyRoot, 'skills')],
  ['DeepSeek Harness', join(home, '.dsh'), join(home, '.dsh', 'skills')],
];

const targets = [
  ...alwaysTargets,
  ...optionalTargets
    .filter(([, root]) => installAll || existsSync(root))
    .map(([agent, , folder]) => [agent, folder]),
];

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
