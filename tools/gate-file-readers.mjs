import { literalPaths } from './gate-browser-inputs.mjs';

// Vitest selects affected units through the module import graph only. Units that read checkout
// files by path (docs/inventory references, source scans such as dormant-attributes-boundary,
// shared fixtures loading data files) were skipped when only those files changed, and the miss
// surfaced later in a full gate (batch 1102b). Find every module with a string literal naming a
// changed file or one of its directories. Passed to `vp test related` with the changed files, a
// reader that is a shared module selects the tests importing it. Browser code never feeds units.
// The scan is lexical and conservative: an extra match only costs time.
const browserOnly = (path) =>
  path.startsWith('tests/e2e/') || /(?:^|\/)playwright\.config\.[cm]?[jt]s$/.test(path);
const sourceModule = (path) => /\.[cm]?[jt]sx?$/.test(path) && !browserOnly(path);

// Root and *.config modules set up every unit (globalSetup, aliases, data they load), and Vitest's
// graph never contains them. They count only for files they name exactly: their directory
// literals (the Vite root of the web app) name build roots whose modules the graph already covers.
export const configModule = (path) => !path.includes('/') || /\.config\.[cm]?[jt]s$/.test(path);

export function fileReaders({ tracked, changed, read }) {
  const targets = changed.map((path) => path.toLowerCase());
  const names = (exact) => (literal) => {
    const ref = literal.replace(/\/+$/, '');
    // A directory needs two segments: the checkout root or 'docs' alone would select every test.
    return targets.some(
      (path) => path === ref || (!exact && ref.includes('/') && path.startsWith(ref + '/')),
    );
  };
  return tracked
    .filter(sourceModule)
    .filter((module) => literalPaths(module, read(module)).some(names(configModule(module))))
    .sort();
}

// Vitest arguments for the unit stage. `related` with the changed files is the selection
// `--changed` makes; readers join it as related paths of their own, so tests importing a reader
// fixture run too. A config reader, or a list too long for one Windows command line, runs every
// unit.
export function unitArguments({ full, changed, readers }) {
  const related = [...changed, ...readers];
  return full || readers.some(configModule) || related.join(' ').length > 24_000
    ? ['run']
    : ['related', ...related, '--run', '--passWithNoTests'];
}
