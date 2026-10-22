#!/usr/bin/env node
// Browser tests reload through reloadSettled() in tests/e2e/support/settle.ts. page.reload() resolves at
// the document load event, before project bootstrap and run recovery, and it races pending debounced
// queries; under parallel full-gate load that race fails intermittently. A test holding the recovery
// request itself uses reloadHeld(); any other raw reload marks the line, or the line above, with
// `raw-reload: <reason>`. Run by `npm run check`.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '..');
const helper = join(root, 'tests', 'e2e', 'support', 'settle.ts');
const files = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return entry.name.endsWith('.ts') && path !== helper ? [path] : [];
  });
const marked = (line) => /raw-reload:\s*\S/.test(line ?? '');
const problems = files(join(root, 'tests', 'e2e')).flatMap((file) => {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  return lines.flatMap((line, index) =>
    /\.reload\s*\(/.test(line) && !marked(line) && !marked(lines[index - 1])
      ? [`${relative(root, file).replaceAll('\\', '/')}:${index + 1}: ${line.trim()}`]
      : [],
  );
});
if (problems.length) {
  console.error(
    'Use reloadSettled(page) or reloadHeld(page) from tests/e2e/support/settle.ts, or mark a ' +
      'deliberate raw reload with a `raw-reload: <reason>` comment:\n' +
      problems.join('\n'),
  );
  process.exit(1);
}
