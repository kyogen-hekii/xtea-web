import type { AppPage } from '@xtea/model';
import {
  LIST_READ_SCAN_LIMIT,
  LIST_READ_SCAN_BUDGET_MS,
} from '../packages/storage/src/application-list-read-snapshot';
import type { CapacityListRules } from './capacity-workload';

/** Pure correctness check shared by the standalone diagnostic and its regressions. */
export function assertSparseCapacityPage(
  page: AppPage,
  rows: number,
  sparseEvery: number,
  listRules: CapacityListRules,
  elapsedMs: number,
) {
  const matched = Math.floor(rows / sparseEvery);
  const candidates = listRules === 'none' ? matched : rows;
  const maximumScan = Math.min(rows, 50 * sparseEvery, LIST_READ_SCAN_LIMIT);
  const scanned = listRules === 'none' ? Math.min(50, matched) : (page.readCount ?? -1);
  const accepted = listRules === 'none' ? scanned : Math.floor(scanned / sparseEvery);
  const hasMore = listRules === 'none' ? matched > accepted : scanned < rows;
  const expectedKeys = Array.from({ length: accepted }, (_, i) => String((i + 1) * sparseEvery));
  if (
    !Number.isSafeInteger(scanned) ||
    scanned < 0 ||
    // A physical predicate may leave no candidate at all. An evaluated filter
    // with no accepted rows still has source candidates that must make progress.
    (candidates > 0 && scanned === 0) ||
    (listRules === 'filtered' &&
      (scanned > maximumScan || (scanned < maximumScan && elapsedMs < LIST_READ_SCAN_BUDGET_MS))) ||
    page.total !== (hasMore && listRules === 'filtered' ? rows : matched) ||
    page.loadedCount !== accepted ||
    page.readCount !== scanned ||
    page.hasMore !== hasMore ||
    JSON.stringify(page.records.map((row) => row.key.ID)) !== JSON.stringify(expectedKeys) ||
    (listRules === 'filtered' &&
      page.records.some(
        (row) =>
          row.values['ITEMS.READ_SCORE'] !== row.key.ID ||
          row.fieldStates?.['ITEMS.TITLE']?.color !== 'blue',
      ))
  )
    throw Error(
      'Sparse page correctness mismatch: ' +
        JSON.stringify({
          total: page.total,
          loaded: page.loadedCount,
          read: page.readCount,
          keys: page.records.map((row) => row.key.ID),
        }),
    );
}
