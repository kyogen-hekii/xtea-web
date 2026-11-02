import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** The staging profile deliberately excludes dependencies. Copy its declared,
 * already-installed external prerequisites, never checkout sources or tsx. */
export function standaloneSubDbCli(directory: string) {
  cpSync(resolve('.scratch/distribution/extracted'), directory, { recursive: true });
  const copied = new Set<string>();
  function dependency(name: string, optional = false) {
    if (copied.has(name)) return;
    const source = resolve('node_modules', name);
    if (!existsSync(join(source, 'package.json'))) {
      if (optional) return;
      throw Error('Missing locked CLI prerequisite: ' + name);
    }
    copied.add(name);
    const metadata = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
    const destination = join(directory, 'node_modules', name);
    mkdirSync(join(destination, '..'), { recursive: true });
    cpSync(source, destination, { recursive: true, dereference: true });
    for (const child of Object.keys(metadata.dependencies ?? {})) dependency(child);
    for (const child of Object.keys(metadata.optionalDependencies ?? {})) dependency(child, true);
  }
  dependency('quickjs-emscripten');
  dependency('sharp');
  return join(directory, 'server', 'subdb.mjs');
}
