import { readFileSync } from 'node:fs';

const requirement = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  .engines.node;

/** Check before running tests or replacing evidence with an unsupported-runtime verdict. */
export function assertGateRuntime(version = process.versions.node) {
  // The repository declares an inclusive three-part minimum and exclusive major ceiling.
  // Fail visibly if that declaration changes to a range this preflight cannot interpret.
  const range = /^>=(\d+)\.(\d+)\.(\d+) <(\d+)$/.exec(requirement);
  if (!range) throw new Error('Update gate runtime preflight for engines.node: ' + requirement);
  const minimum = range.slice(1, 4).map(Number);
  const current = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);
  const comparison =
    current && (current[0] - minimum[0] || current[1] - minimum[1] || current[2] - minimum[2]);
  if (!current || comparison < 0 || current[0] >= Number(range[4]))
    throw new Error(
      `Gate requires Node.js ${requirement}; received v${version}. Select a supported Node runtime before invoking npm run gate.`,
    );
}
