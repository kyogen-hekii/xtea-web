import { beforeEach, expect, test, vi } from 'vitest';
import { dirname, join, resolve } from 'node:path';
const fs = vi.hoisted(() => ({
  nodes: new Map<string, { canonical: string; ino: bigint; directory: boolean }>(),
}));
vi.mock('node:fs', () => ({
  realpathSync: {
    native: (path: string) => {
      const node = fs.nodes.get(path);
      if (!node) throw Error('ENOENT');
      return node.canonical;
    },
  },
  statSync: (path: string) => {
    const node = fs.nodes.get(path);
    if (!node) throw Error('ENOENT');
    return { dev: 1n, ino: node.ino, isDirectory: () => node.directory };
  },
}));
import { hostPathLexicallyWithin, hostPathWithin } from './host-path';
const base = resolve('mock-case-sensitive-volume');
const allowed = join(base, 'allowed');
const sibling = join(base, 'ALLOWED');
beforeEach(() => {
  fs.nodes.clear();
  let path = base;
  let ino = 10n;
  for (;;) {
    fs.nodes.set(path, { canonical: path, ino: ino++, directory: true });
    const parent = dirname(path);
    if (parent === path) break;
    path = parent;
  }
  fs.nodes.set(allowed, { canonical: allowed, ino: 1n, directory: true });
  fs.nodes.set(sibling, { canonical: sibling, ino: 2n, directory: true });
  fs.nodes.set(join(allowed, 'file.txt'), {
    canonical: join(allowed, 'file.txt'),
    ino: 3n,
    directory: false,
  });
  fs.nodes.set(join(sibling, 'file.txt'), {
    canonical: join(sibling, 'file.txt'),
    ino: 4n,
    directory: false,
  });
});
test('distinct case-different siblings are never authorized by Windows case-folded relative paths', () => {
  if (process.platform === 'win32') expect(hostPathLexicallyWithin(allowed, sibling)).toBe(true);
  expect(hostPathWithin(allowed, allowed)).toBe(true);
  expect(hostPathWithin(allowed, join(allowed, 'file.txt'))).toBe(true);
  expect(hostPathWithin(allowed, sibling)).toBe(false);
  expect(hostPathWithin(allowed, join(sibling, 'file.txt'))).toBe(false);
});
test('a junction into the case-different sibling fails real ancestry, while genuine case aliases work', () => {
  const jump = join(allowed, 'jump');
  fs.nodes.set(jump, { canonical: sibling, ino: 2n, directory: true });
  fs.nodes.set(join(jump, 'file.txt'), {
    canonical: join(sibling, 'file.txt'),
    ino: 4n,
    directory: false,
  });
  expect(hostPathLexicallyWithin(allowed, jump)).toBe(true);
  expect(hostPathWithin(allowed, jump)).toBe(false);
  expect(hostPathWithin(allowed, join(jump, 'file.txt'))).toBe(false);
  const alias = join(base, 'aLlOwEd');
  fs.nodes.set(alias, { canonical: allowed, ino: 1n, directory: true });
  expect(hostPathWithin(allowed, alias)).toBe(true);
});
test('missing, relative, zero-identity, or replaced grants fail closed', () => {
  expect(hostPathWithin(allowed, join(base, 'missing'))).toBe(false);
  expect(hostPathWithin('relative', allowed)).toBe(false);
  fs.nodes.set(allowed, { canonical: allowed, ino: 0n, directory: true });
  expect(hostPathWithin(allowed, allowed)).toBe(false);
  fs.nodes.set(allowed, { canonical: sibling, ino: 2n, directory: true });
  expect(hostPathWithin(allowed, sibling)).toBe(false);
});
