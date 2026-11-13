import { expect, test } from 'vitest';
import type { AppPage } from '@xtea/model';
import { assertSparseCapacityPage } from '../../../tools/capacity-sparse-page';

function emptyPage(overrides: Partial<AppPage> = {}): AppPage {
  return {
    records: [],
    total: 0,
    offset: 0,
    limit: 50,
    loadedCount: 0,
    readCount: 0,
    hasMore: false,
    pagedRead: true,
    ...overrides,
  };
}

test('RV-D14T-1111A-01: physical predicate with no matching candidate accepts the complete zero-read page', () => {
  // Exact --rows 50 --sparse-every 100 --list-rules none result. No source
  // candidate remains after SQLite applies TITLE='selected', so no read is due.
  expect(() => assertSparseCapacityPage(emptyPage(), 50, 100, 'none', 0)).not.toThrow();
});

test.each([-1, undefined, 0.5, 1, NaN])(
  'an empty physical result must still report exactly zero reads, not %s',
  (readCount) => {
    expect(() => assertSparseCapacityPage(emptyPage({ readCount }), 50, 100, 'none', 1500)).toThrow(
      'Sparse page correctness mismatch',
    );
  },
);

test('an evaluated filter with no accepted rows must still consume a candidate even after the time budget', () => {
  const stalled = emptyPage({ total: 50, hasMore: true });
  expect(() => assertSparseCapacityPage(stalled, 50, 100, 'filtered', 1500)).toThrow(
    'Sparse page correctness mismatch',
  );
});

test('an evaluated filter may offer zero rows after making bounded timed progress', () => {
  const partial = emptyPage({ total: 50, hasMore: true, readCount: 1 });
  expect(() => assertSparseCapacityPage(partial, 50, 100, 'filtered', 1200)).not.toThrow();
  expect(() => assertSparseCapacityPage(partial, 50, 100, 'filtered', 0)).toThrow(
    'Sparse page correctness mismatch',
  );
});

test('exhausting evaluated candidates with no accepted rows reports all scanned rows and EOF', () => {
  expect(() =>
    assertSparseCapacityPage(emptyPage({ readCount: 50 }), 50, 100, 'filtered', 100),
  ).not.toThrow();
});

test('a nonempty physical candidate set still requires the exact matching row and scanned count', () => {
  const complete = emptyPage({
    total: 1,
    loadedCount: 1,
    readCount: 1,
    records: [{ key: { ID: '100' }, revision: '1', values: {} }],
  });
  expect(() => assertSparseCapacityPage(complete, 100, 100, 'none', 100)).not.toThrow();
  expect(() =>
    assertSparseCapacityPage({ ...complete, readCount: 0 }, 100, 100, 'none', 1500),
  ).toThrow('Sparse page correctness mismatch');
});
