import { performance } from 'node:perf_hooks';

// Explicit opt-in for narrow profiling, not part of the gate command or verdict.
const enabled = process.env.XTEA_TEST_TIMINGS === '1';

function record(phase: string, start: number) {
  const ms = performance.now() - start;
  console.log(
    'XTEA_TEST_TIMING ' +
      JSON.stringify({ phase, ms, pid: process.pid, rss: process.memoryUsage.rss() }),
  );
}

export function measureFixture<T>(phase: string, run: () => T): T {
  if (!enabled) return run();
  const start = performance.now();
  try {
    return run();
  } finally {
    record(phase, start);
  }
}

export async function measureFixtureAsync<T>(phase: string, run: () => Promise<T>): Promise<T> {
  if (!enabled) return run();
  const start = performance.now();
  try {
    return await run();
  } finally {
    record(phase, start);
  }
}
