import {
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

type Identity = { dev: number; ino: number };
const same = (a: Identity, b: Identity) => a.dev === b.dev && a.ino === b.ino;

/** Reserve only a NEW scratch JSON, before the workload starts. Existing files
 * and links are never opened for writing, including on the final result path.
 * The optional anchor is for the helper's isolated unit fixtures, not a CLI flag. */
export function reserveCapacityOutput(output: string, anchor = resolve('.scratch/o07-capacity')) {
  const path = resolve(output);
  const root = resolve(anchor);
  const child = relative(root, path);
  if (
    !child ||
    child === '..' ||
    child.startsWith('..' + sep) ||
    isAbsolute(child) ||
    !path.endsWith('.json')
  )
    throw Error('Capacity output must be a new .json file under .scratch/o07-capacity.');
  // Portable components also reject Windows ADS/device names and trailing
  // dot/space aliases: wx alone would allow a new stream on an existing file.
  if (
    child
      .split(sep)
      .some(
        (part) =>
          !/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(part) ||
          part.endsWith('.') ||
          /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part),
      )
  )
    throw Error('Capacity output requires portable, non-device path components.');
  const directories: { path: string; identity: Identity }[] = [];
  // Inspect/create one component at a time. Never recursively follow an ancestor
  // supplied as a junction/symlink, including .scratch or the anchor itself.
  const parent = dirname(root);
  for (const directory of [
    parent,
    root,
    ...relative(root, dirname(path))
      .split(sep)
      .filter(Boolean)
      .map((_, index, parts) => resolve(root, ...parts.slice(0, index + 1))),
  ]) {
    try {
      mkdirSync(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw Error('Capacity output directory must not be a link.');
    directories.push({ path: directory, identity: { dev: stat.dev, ino: stat.ino } });
  }
  // wx is exclusive and refuses existing files, hard links, symlinks and dangling links.
  const fd = openSync(path, 'wx', 0o600);
  const created = fstatSync(fd);
  let closed = false;
  const close = () => {
    if (!closed) {
      closed = true;
      closeSync(fd);
    }
  };
  return {
    path,
    close,
    write(content: string) {
      if (closed) throw Error('Capacity output reservation is closed.');
      try {
        for (const directory of directories) {
          const stat = lstatSync(directory.path);
          if (!stat.isDirectory() || stat.isSymbolicLink() || !same(stat, directory.identity))
            throw Error('Capacity output directory changed after reservation.');
        }
        const current = lstatSync(path),
          held = fstatSync(fd);
        if (
          current.isSymbolicLink() ||
          !current.isFile() ||
          !same(current, created) ||
          !same(held, created) ||
          held.nlink !== 1 ||
          held.size !== 0
        )
          throw Error('Capacity output changed after reservation.');
        writeFileSync(fd, content, { encoding: 'utf8' });
        fsyncSync(fd);
      } finally {
        close();
      }
    },
  };
}
