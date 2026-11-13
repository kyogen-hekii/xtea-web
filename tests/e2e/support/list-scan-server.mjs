// Import the built production entry, including its normal startup, auth and
// shutdown. Only the shared D14 scan clock is stopped for row-window assertions;
// Date/performance globals, script budgets and application timers stay real.
// No environment/HTTP/definition escape hatch is added to production startup.
import { listReadScanClock } from '../../../dist/server/index.mjs';

listReadScanClock.now = () => 0;
console.log('E2E: D14 scan clock stopped; row-count windows are deterministic.');
