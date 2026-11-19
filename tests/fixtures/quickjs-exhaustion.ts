/** Reject one oversized QuickJS-managed allocation, without a speed-dependent loop.
 * All consumers use a 16 MiB heap limit. A 32 MiB buffer exceeds that limit
 * before allocating/zero-filling its bytes, even under CPU contention.
 * `heap` remains available to the existing catch/finally cleanup probes. */
export const exhaustQuickJSHeap = 'var heap=[]; heap.push(new Uint8Array(32 * 1024 * 1024));';
