#!/usr/bin/env node
// Browser tests reload, choose files and send keys through tests/e2e/support/settle.ts. page.reload()
// resolves at the document load event, before project bootstrap and run recovery, and it races pending
// debounced queries; locator.setInputFiles() fires change on a disabled input while its panel is still
// loading; locator.press()/focus() silently fail to focus a disabled control, so the key reaches whatever
// had focus. Under parallel full-gate load these races fail intermittently. A fixed waitForTimeout() before
// a negative check passes vacuously when the deferred work runs late. Use reloadSettled()/reloadHeld(),
// chooseFiles(), pressKey()/typeKeys()/focusOn()/pressFocused() and settled(); any other raw call marks the
// line, or the line above, with `raw-reload:`, `raw-files:`, `raw-keys:` or `raw-sleep: <reason>`.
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
  {
    call: /\.press\s*\(/,
    marker: /raw-keys:\s*\S/,
    use: 'pressKey(locator, key) or pressFocused(page, key)',
  },
  { call: /\.pressSequentially\s*\(/, marker: /raw-keys:\s*\S/, use: 'typeKeys(locator, text)' },
  { call: /\.focus\s*\(\s*\)/, marker: /raw-keys:\s*\S/, use: 'focusOn(locator)' },
  {
    call: /\.keyboard\.(insertText|type|down|up)\s*\(/,
    marker: /raw-keys:\s*\S/,
    use: 'settled(page) first, and mark the call',
  },
  { call: /\.waitForTimeout\s*\(/, marker: /raw-sleep:\s*\S/, use: 'settled(page)' },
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
      '`raw-reload:`, `raw-files:`, `raw-keys:` or `raw-sleep: <reason>` comment:\n' +
      problems.join('\n'),
  );
  process.exit(1);
}
