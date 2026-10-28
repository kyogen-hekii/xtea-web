import { mkdirSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, toNamespacedPath } from 'node:path';

// Vitest invokes global setup in its own process, before it constructs worker
// environments. Both npm test and the gate invoke this same configuration.
export default function setup(project) {
  const parent = join(project.config.root, '.scratch', 'unit-tmp');
  mkdirSync(parent, { recursive: true });
  const root = toNamespacedPath(mkdtempSync(join(parent, 'run-')));
  const previous = Object.fromEntries(
    ['TMP', 'TEMP', 'TMPDIR'].map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(previous)) process.env[key] = root;

  // Global teardown precedes pool shutdown. Windows cannot remove SQLite files
  // still open in a worker, so clean on runner close, concurrently with the pool
  // closing, and retry transient sharing violations. Vitest logs close errors
  // without failing its exit code; explicitly fail if cleanup cannot complete.
  project.vitest.onClose(async () => {
    try {
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (error) {
      process.exitCode = 1;
      throw error;
    }
  });
  return () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}
