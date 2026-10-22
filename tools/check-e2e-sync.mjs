#!/usr/bin/env node
// Browser tests reload and choose files through tests/e2e/support/settle.ts. page.reload() resolves at the
// document load event, before project bootstrap and run recovery, and it races pending debounced queries;
// locator.setInputFiles() fires change on a disabled input while its panel is still loading. Under parallel
// full-gate load both races fail intermittently. Use reloadSettled()/reloadHeld() and chooseFiles(); any
// other raw call marks the line, or the line above, with `raw-reload: <reason>` or `raw-files: <reason>`.
// Run by `npm run check`.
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
const rules = [
  {
    call: /\.reload\s*\(/,
    marker: /raw-reload:\s*\S/,
    use: 'reloadSettled(page) or reloadHeld(page)',
  },
  { call: /\.setInputFiles\s*\(/, marker: /raw-files:\s*\S/, use: 'chooseFiles(locator, files)' },
];
const problems = files(join(root, 'tests', 'e2e')).flatMap((file) => {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  return lines.flatMap((line, index) =>
    rules
      .filter(
        (rule) =>
          rule.call.test(line) &&
          !rule.marker.test(line) &&
          !rule.marker.test(lines[index - 1] ?? ''),
      )
      .map(
        (rule) =>
          `${relative(root, file).replaceAll('\\', '/')}:${index + 1}: use ${rule.use}: ${line.trim()}`,
      ),
  );
});
if (problems.length) {
  console.error(
    'Use the helpers from tests/e2e/support/settle.ts, or mark a deliberate raw call with a ' +
      '`raw-reload: <reason>` or `raw-files: <reason>` comment:\n' +
      problems.join('\n'),
  );
  process.exit(1);
}
