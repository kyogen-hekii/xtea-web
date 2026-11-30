import { test } from '@playwright/test';

const enabled = process.env.XTEA_TEST_TIMINGS === '1';

/** Add timing detail only to explicit diagnostic runs, without changing the wait. */
export function timedBrowserStep<T>(label: string, run: () => Promise<T>): Promise<T> {
  return enabled ? test.step('timing: ' + label, run) : run();
}
