import { afterEach, beforeEach } from 'vitest';
import { listReadScanClock } from '../../packages/storage/src/application-list-scan-clock';

const productionClock = listReadScanClock.now;
// Row-count, paging, lifetime and script-semantic units must not become timing
// tests under gate load. D14 time-cap cases explicitly advance this same seam.
// No Date/performance globals, script budgets or application timers are changed.
beforeEach(() => {
  listReadScanClock.now = () => 0;
});
afterEach(() => {
  listReadScanClock.now = productionClock;
});
