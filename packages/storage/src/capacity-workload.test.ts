import { expect, test } from 'vitest';
import {
  capacityDefinition,
  capacityRow,
  sampleStatistics,
} from '../../../tools/capacity-workload';

test('capacity data is deterministic, distinct, Unicode and valid at the 100000-row boundary', () => {
  expect(capacityRow(0)).toEqual({
    ID: '1',
    TITLE: '測定 e\u0301\u{2000b} 000001',
    AMOUNT: '0.25',
  });
  expect(capacityRow(99_999)).toEqual({
    ID: '100000',
    TITLE: '測定 e\u0301\u{2000b} 100000',
    AMOUNT: '9999.25',
  });
  expect(capacityRow(99_999)).toEqual(capacityRow(99_999));
  expect(capacityRow(100_000).ID).toBe('100001');
  for (const bad of [-1, 0.5, NaN, Infinity, 2_000_000_000])
    expect(() => capacityRow(bad)).toThrow();
  const definition = capacityDefinition();
  expect(definition.documents[0]!.functions.map((f) => f.type)).toEqual([
    'XF100',
    'XF110',
    'XF200',
    'XF300',
    'XF310',
  ]);
  expect(definition.documents[0]!.functions[0]!.attributes.InitialReadCount).toBe('50');
  expect(capacityDefinition(true).documents[0]!.functions[0]!.attributes.InitialReadCount).toBe(
    '0',
  );
});

test('statistics use median and nearest-rank p95 without mutating samples or dropping outliers', () => {
  const values = [20, 0, 10, 30];
  expect(sampleStatistics(values)).toEqual({
    count: 4,
    medianMs: 15,
    p95Ms: 30,
    minMs: 0,
    maxMs: 30,
  });
  expect(values).toEqual([20, 0, 10, 30]);
  expect(sampleStatistics([1])).toMatchObject({ medianMs: 1, p95Ms: 1 });
  expect(sampleStatistics([1, 3, 2])).toMatchObject({ medianMs: 2, p95Ms: 3 });
  expect(sampleStatistics(Array.from({ length: 20 }, (_, i) => i + 1))).toMatchObject({
    medianMs: 10.5,
    p95Ms: 19,
  });
  for (const bad of [[], [-1], [NaN], [Infinity]]) expect(() => sampleStatistics(bad)).toThrow();
});
