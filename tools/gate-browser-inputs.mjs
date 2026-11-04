import { posix } from 'node:path';

export const browserSupportInput = (path) => path.startsWith('tests/e2e/support/');
export const browserSpecInput = (path) => /^tests\/e2e\/[^/]+\.spec\.ts$/.test(path);

/* Unit-cache input contract (not a general JavaScript sandbox):
 * - Browser helpers may be omitted only as committed, regular tests/e2e/support/** files. Existing
 *   browser-spec/task-record exemptions remain; shared tests/fixtures are inputs.
 * - apps/** and packages/** (including the actual *.test.* units), shared test code, root configs,
 *   nested configs/setup and their literal local dependencies must not consume omitted browser code.
 * - This deliberately conservative lexical guard checks ALL strings, including comments and data,
 *   not just imports: static/re-export, literal import()/require(), fs paths and new URL() paths are
 *   covered without the unavailable TypeScript JS API. Escapes and slash/dot normalization apply.
 * - Nonliteral import()/require() is ineligible. Arbitrary computed/aliased filesystem access,
 *   eval/generated code, custom loader resolution and directory discovery are NOT supported by this
 *   cache contract: callers introducing those accesses to checkout inputs must use fresh/full units
 *   until their input boundary is explicitly modeled. Dynamic access is NOT proven safe here.
 *   In particular this is not a claim that arbitrary program behavior can be statically validated.
 * - Literal filesystem reads/discovery of ancestors of the omitted tree also fail closed.
 * False positives are intentional cache misses, never execution failures.
 * All bytes supplied here MUST have passed the caller's metadata/secret/link checks first.
 */
const textInput = /\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|toml)$/i;
const rootInput = (path) =>
  /^(?:apps|packages|tests)\//.test(path) ||
  /(?:^|\/)\.?configs?\//.test(path) ||
  !path.includes('/') ||
  /(?:^|\/)[^/]*(?:config|setup)[^/]*\.[^/]+$/i.test(path);

// Do not evaluate source text. Decode the escape forms that can hide a path in JS/JSON strings.
function decode(text) {
  return text.replace(
    /\\(?:u\{([\da-f]+)\}|u([\da-f]{4})|x([\da-f]{2})|([0-7]{1,3})|\r?\n|(.))/gi,
    (_, wide, unicode, hex, octal, char) => {
      if (wide || unicode || hex) return String.fromCodePoint(parseInt(wide || unicode || hex, 16));
      if (octal) return String.fromCodePoint(parseInt(octal, 8));
      if (char === undefined) return '';
      return { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v' }[char] ?? char;
    },
  );
}

const normalized = (text) => posix.normalize(text.replaceAll('\\', '/')).toLowerCase();
const omitted = (path) =>
  browserSupportInput(path) || browserSpecInput(path) || path === 'tests/e2e/support';
const ancestors = new Set(['.', 'tests', 'tests/e2e', 'tests/e2e/support']);
function spelling(value) {
  // URLs, query strings and Windows drive prefixes must not disguise checkout-relative paths.
  let path = value;
  try {
    path = decodeURIComponent(path);
  } catch {
    /* Still inspect the unescaped spelling. */
  }
  return path
    .replace(/[?#].*$/, '')
    .replace(/^file:\/\//i, '')
    .replaceAll('\\', '/');
}
function candidates(file, value) {
  const path = spelling(value);
  const paths = [normalized(path), normalized(posix.join(posix.dirname(file), path))];
  // Absolute URLs/paths and aliases containing the explicit browser boundary are conservative misses.
  const marker = normalized(path).indexOf('tests/e2e/');
  if (marker >= 0) paths.push(normalized(path).slice(marker));
  return paths;
}

// Overlapping lookahead starts at EVERY quote, so quotes in comments/regexes cannot swallow a real
// literal later in the file. Extra strings only produce conservative matches.
const STRINGS = /(?=(['"`])((?:\\[\s\S]|(?!\1)[^\\])*?)\1)/g;

// Normalized, lower-case checkout paths that each string literal of a file can name. A spelling of
// only dots and slashes ('', '.', './', '#fff' or '?' once the query is cut) would name the file's
// own directory from every split('.') or color value.
export function literalPaths(file, source) {
  return [...source.matchAll(STRINGS)]
    .map((match) => decode(match[2]))
    .filter((value) => !/^[./]*$/.test(spelling(value)))
    .flatMap((value) => candidates(file, value));
}

export function assertBrowserInputBoundary(trackedContents) {
  // Case-fold conservatively for Windows and reject ambiguous case-only names on any platform.
  const contents = new Map([...trackedContents].map(([path, bytes]) => [normalized(path), bytes]));
  if (contents.size !== trackedContents.size) throw new Error('ambiguous source paths');
  const pending = [...contents.keys()].filter((path) => rootInput(path) && textInput.test(path));
  const visited = new Set();
  while (pending.length) {
    const file = pending.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    const source = contents.get(file).toString('utf8');
    // A lexical rather than semantic restriction: aliases/custom loaders are outside the contract.
    if (/\b(?:import|require)\s*\(\s*(?!\s|['"`])/.test(source))
      throw new Error('nonliteral module dependency');
    for (const match of source.matchAll(STRINGS)) {
      const value = decode(match[2]);
      const prefix = source.slice(Math.max(0, match.index - 80), match.index);
      if (
        /\b(?:import|require)\s*\(\s*$/.test(prefix) &&
        (value.includes('${') || !/^\s*\)/.test(source.slice(match.index + match[2].length + 2)))
      )
        throw new Error('computed module dependency');
      const paths = candidates(file, value);
      if (paths.some(omitted)) throw new Error('unit dependency on browser-only input');
      // Literal fs reads, globs and URL construction may consume whole directories. Do not follow
      // them: reject checkout ancestors rather than reading any excluded or external target.
      const before = source.slice(Math.max(0, match.index - 160), match.index);
      if (
        /\b(?:readFile(?:Sync)?|readdir(?:Sync)?|opendir(?:Sync)?|createReadStream|glob(?:Sync)?)\s*\([^;]*$/.test(
          before,
        ) &&
        paths.some((path) => ancestors.has(path.replace(/\/(?:\*.*)?$/, '')))
      )
        throw new Error('directory access overlaps browser-only inputs');
      // Follow literal local dependencies, including extensionless TS and emitted .js specifiers.
      for (const path of paths) {
        for (const candidate of [
          path,
          ...['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json'].flatMap(
            (ext) => [path + ext, path + '/index' + ext],
          ),
          path.replace(/\.([cm]?)js(x?)$/, '.$1ts$2'),
        ]) {
          // Omitted files are deliberately absent from contents. Check every resolution form
          // before lookup, including bridge.spec -> bridge.spec.ts and .spec.js -> .spec.ts.
          if (omitted(candidate)) throw new Error('unit dependency on browser-only input');
          if (textInput.test(candidate) && contents.has(candidate) && !visited.has(candidate))
            pending.push(candidate);
        }
      }
    }
  }
}
