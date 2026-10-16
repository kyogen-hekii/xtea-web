import { expect, test } from 'vitest';
import { newField } from './application';
import { formatReportField } from './report-edit-value';
const options = {
  context: { now: () => new Date(0), offsetMinutes: 540 },
  systemDateFormat: 'jp51',
};
test('R15 scalar hook: date override/fallback, text/KUBUN, exact integer options and Double decimal', () => {
  const field = newField('unrelated', 'Field');
  expect(formatReportField(field, '日本語', options)).toBe('日本語');
  expect(formatReportField({ ...field, type: 'DATE' }, '2019-05-01 12:34:56', options)).toBe(
    '令和01年05月01日(水)',
  );
  expect(
    formatReportField({ ...field, type: 'DATE' }, '2019-05-01', { ...options, format: 'en11' }),
  ).toBe('Wed,May01,2019');
  expect(formatReportField({ ...field, type: 'DATE' }, null, options)).toBe('');
  expect(formatReportField({ ...field, type: 'BIGINT' }, '-9223372036854775808', options)).toBe(
    '9,223,372,036,854,775,808-',
  );
  expect(
    formatReportField({ ...field, type: 'DECIMAL', scale: 2 }, '-999999999999999.995', {
      ...options,
      format: 'g1',
    }),
  ).toBe('-1.000.000.000.000.000,00');
  expect(
    formatReportField(
      { ...field, type: 'INTEGER', size: 4, attributes: { TypeOptions: 'NO_EDIT' } },
      '7',
      options,
    ),
  ).toBe('0007');
  expect(
    formatReportField(
      { ...field, type: 'INTEGER', attributes: { TypeOptions: 'ZERO_SUPPRESS' } },
      '0',
      options,
    ),
  ).toBe('0');
  expect(formatReportField(field, '1', { ...options, externalText: '区分名' })).toBe('区分名');
  expect(() =>
    formatReportField({ ...field, attributes: { TypeOptions: 'MSEQ' } }, '1', options),
  ).toThrow('externalText');
});
