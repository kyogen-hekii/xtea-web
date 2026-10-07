import { expect, test } from 'vitest';
import { newField } from './application';
import { temporalFilterKey, temporalFilterValue } from './filter-time';

test('timestamp segments use source lower/upper boundaries, normalized separators and exact fractional keys', () => {
  const field = { ...newField('STAMP', 'Timestamp'), type: 'TIMESTAMP' };
  expect(temporalFilterValue(field, '2028/02', 'GE')).toBe('20280200000000000000');
  expect(temporalFilterValue(field, '2028/02', 'GT')).toBe('20280299999999999999');
  expect(temporalFilterValue(field, '2028-02-29 12', 'GENERIC')).toBe('2028022912');
  expect(temporalFilterValue(field, '2028-02-29 12:30:00.000001', 'EQ')).toBe(
    '20280229123000000001',
  );
  expect(temporalFilterKey('TIMESTAMP', '2028-02-29 12:30:00.0')).toBe(
    temporalFilterKey('TIMESTAMP', '2028-02-29 12:30:00'),
  );
  expect(() => temporalFilterValue(field, '2027-02-29', 'GE')).toThrow();
  expect(() => temporalFilterValue(field, '2028-02-29 24:00', 'GE')).toThrow();
  expect(temporalFilterValue({ ...field, type: 'TIME' }, '12:30:00', 'EQ')).toBe('123000000000');
});
