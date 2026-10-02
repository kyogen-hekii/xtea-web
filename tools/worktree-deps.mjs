#!/usr/bin/env node
// Give a task worktree its own node_modules without reinstalling. Third-party entries are junctions to
// the main checkout's node_modules; @xtea/* points at this worktree's own workspace packages; caches stay
// per worktree. A plain junction to main's node_modules would make @xtea/* resolve to main's source, so
// typecheck, build and E2E would silently test main instead of the worktree.
// Usage, from the worktree: node <main>/tools/worktree-deps.mjs
// Remove such a worktree only with tools/worktree-remove.mjs; Git would delete through these junctions.
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  symlinkSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const root = resolve(git('rev-parse', '--show-toplevel'));
// `git worktree list` always lists the main worktree first.
const main = resolve(
  git('worktree', 'list', '--porcelain')
    .split('\n')[0]
    .replace(/^worktree /, ''),
);
if (root === main) throw new Error('Run this from a task worktree, not the main checkout.');
const source = join(main, 'node_modules');
if (!existsSync(source)) throw new Error(`Install dependencies in main first: ${source}`);

const CACHES = new Set(['.vite', '.vite-temp', '.cache']);
const workspaces = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).workspaces ?? [];
const ownPackages = workspaces.flatMap((pattern) => {
  const dir = pattern.replace(/\/\*$/, '');
  return readdirSync(join(root, dir), { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(root, dir, d.name, 'package.json')))
    .map((d) => {
      const path = join(root, dir, d.name);
      return { name: JSON.parse(readFileSync(join(path, 'package.json'), 'utf8')).name, path };
    });
});

const next = join(root, 'node_modules.next');
if (existsSync(next)) throw new Error(`Remove the leftover ${next} first.`);
mkdirSync(next);
for (const entry of readdirSync(source, { withFileTypes: true })) {
  if (CACHES.has(entry.name) || entry.name === '@xtea') continue;
  if (entry.isFile()) copyFileSync(join(source, entry.name), join(next, entry.name));
  else symlinkSync(join(source, entry.name), join(next, entry.name), 'junction');
}
for (const pkg of ownPackages) {
  const [scope, name] = pkg.name.split('/');
  if (!name) continue;
  mkdirSync(join(next, scope), { recursive: true });
  symlinkSync(pkg.path, join(next, scope, name), 'junction');
}

const target = join(root, 'node_modules');
if (existsSync(target) || lstatSync(target, { throwIfNoEntry: false })) {
  if (lstatSync(target).isSymbolicLink()) rmdirSync(target); // removes the junction, not main's files
  else renameSync(target, `${target}.old-${Date.now()}`);
}
renameSync(next, target);
console.log(
  `node_modules: third-party -> ${source}; ${ownPackages.map((p) => p.name).join(', ')} -> this worktree`,
);
