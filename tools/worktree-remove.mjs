#!/usr/bin/env node
// Remove a task worktree without touching what its junctions point to. Git for Windows'
// `git worktree remove` and recursive deletes descend into junctions and delete the target's contents,
// which wiped main's node_modules and the shared source cache once. So unlink every link first (without
// traversing it), then let Git deregister the worktree, then delete what is left.
// Usage, from the main checkout: node tools/worktree-remove.mjs <worktree path> [...]
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, rmdirSync, rmSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const worktrees = git('worktree', 'list', '--porcelain')
  .split('\n')
  .filter((l) => l.startsWith('worktree '))
  .map((l) => resolve(l.slice(9)));
const main = worktrees[0];

function unlinkAll(dir) {
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink() || lstatSync(path).isSymbolicLink()) {
      // Junctions and directory symlinks: rmdir removes the link itself, never the target.
      try {
        rmdirSync(path);
      } catch {
        unlinkSync(path);
      }
      count++;
    } else if (entry.isDirectory() && entry.name !== '.git') {
      count += unlinkAll(path);
    }
  }
  return count;
}

for (const arg of process.argv.slice(2)) {
  const target = resolve(arg);
  if (target === main) throw new Error('Refusing to remove the main checkout.');
  if (!worktrees.includes(target)) throw new Error(`Not a registered worktree: ${target}`);
  const links = unlinkAll(target);
  // No links remain, so Git's recursive delete can only reach this worktree's own files.
  try {
    git('worktree', 'remove', '--force', target);
  } catch {
    // Windows often reports "Directory not empty" after deregistering; the leftovers are deleted below.
  }
  git('worktree', 'prune');
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  console.log(`removed ${target} (${links} links unlinked first)`);
}
