import { expect, test } from 'vitest';
import { recordByteaCompanionSource } from './ExecutionRecord';

test('BYTEA draft uses the first matching form companion before the primary-table fallback', () => {
  expect(
    recordByteaCompanionSource(
      ['REF.EXT', 'TASKS.FILE', 'TASKS.EXT'],
      'TASKS',
      ['ID', 'FILE', 'EXT'],
      'EXT',
    ),
  ).toBe('REF.EXT');
});

test('BYTEA draft falls back to primary-table companion order when no form field matches', () => {
  expect(recordByteaCompanionSource(['TASKS.FILE'], 'TASKS', ['ID', 'EXT'], 'EXT')).toBe(
    'TASKS.EXT',
  );
});
