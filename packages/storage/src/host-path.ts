import { realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, sep } from 'node:path';

const normalize = (value: string) =>
  process.platform === 'win32' && value.startsWith('\\\\?\\')
    ? value.startsWith('\\\\?\\UNC\\')
      ? '\\\\' + value.slice(8)
      : value.slice(4)
    : value;

/** Coarse lexical prefilter only. Windows relative() folds case; this is NOT
 * authority. Always follow with hostPathWithin on the resolved candidate. */
export function hostPathLexicallyWithin(root: string, candidate: string): boolean {
  if (!isAbsolute(root) || !isAbsolute(candidate)) return false;
  const child = relative(normalize(root), normalize(candidate));
  return child === '' || (child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child));
}

/** Real ancestry, independent of filesystem case sensitivity. Stable shared
 * signature for chooser, S26 file delivery/attachments and future folder users.
 * A grant is canonical: replacing its path with a link cannot widen it.
 * Filesystem administrators must not adversarially race directory replacement. */
export function hostPathWithin(root: string, candidate: string): boolean {
  try {
    if (!isAbsolute(root) || !isAbsolute(candidate) || realpathSync.native(root) !== root)
      return false;
    const granted = statSync(root, { bigint: true });
    if (!granted.isDirectory() || granted.ino === 0n) return false;
    let ancestor = realpathSync.native(candidate);
    if (!statSync(ancestor).isDirectory()) ancestor = dirname(ancestor);
    for (;;) {
      const info = statSync(ancestor, { bigint: true });
      if (info.isDirectory() && info.dev === granted.dev && info.ino === granted.ino) return true;
      const parent = dirname(ancestor);
      if (parent === ancestor) return false;
      ancestor = parent;
    }
  } catch {
    return false;
  }
}
