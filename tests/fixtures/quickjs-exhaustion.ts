/** Allocate actual QuickJS-managed heap until its configured limit rejects an allocation.
 * Typed-array buffers avoid spending most of the wall-clock budget interpreting Array.fill.
 * `heap` stays reachable so catch/finally tests can inspect and release the allocations. */
export const exhaustQuickJSHeap =
  'var heap=[]; while(true) heap.push(new Uint8Array(1024 * 1024));';
