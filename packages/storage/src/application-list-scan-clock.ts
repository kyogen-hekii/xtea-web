/** Host-owned monotonic clock for the shared D14 scan. Never accepted from a
 * definition, guest script or HTTP query. Tests may replace only this clock,
 * without changing script budgets, timers, row rules or the 500-slot ceiling. */
export const listReadScanClock = { now: () => performance.now() };
