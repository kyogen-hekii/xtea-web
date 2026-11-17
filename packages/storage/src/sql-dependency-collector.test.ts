import { expect, test } from 'vitest';
import type { SqlCompatibilityContext } from '@xtea/model';
import {
  sqlBindingContext,
  sqlDependencyCollector,
  validateSqlDefaultDependencies,
} from './sql-native-functions';
const context: SqlCompatibilityContext = {
  version: 1,
  connectionUser: 'Owner',
  currentSchema: 'Business',
  sqlAuthorization: true,
  currentRole: 'Role',
  territory: 'en_US',
  formatProfile: 'java8-en-US-long-utc-v1',
};

test.each([
  ['DATE', 'February 29, 2028', '2028-02-29'],
  ['TIME', '1:02:03 PM UTC', '13:02:03'],
  ['TIMESTAMP', 'February 29, 2028 1:02:03 PM UTC', '2028-02-29 13:02:03'],
] as const)(
  'RV06 collector keeps original %s conversion instead of the ISO carrier',
  (type, original, iso) => {
    const collector = sqlDependencyCollector(context, true);
    collector.temporal(type, 'parse', iso);
    expect(collector.values()).toEqual([]);
    collector.temporal(type, 'parse', original);
    collector.temporal(type, 'parse', original);
    expect(collector.values()).toEqual([
      {
        kind: 'temporal',
        type,
        source: 'parse',
        value: original,
        bindingContext: sqlBindingContext(context),
      },
    ]);
    expect(() => validateSqlDefaultDependencies(collector.values(), context)).not.toThrow();
    for (const changed of [
      null,
      { ...context, connectionUser: 'Other' },
      { ...context, currentSchema: 'Other' },
      { ...context, currentRole: null },
      { ...context, sqlAuthorization: false, currentRole: null },
      { ...context, territory: null, formatProfile: null },
      { ...context, territory: 'ja_JP', formatProfile: 'java8-ja-JP-long-utc-v1' },
    ] as (SqlCompatibilityContext | null)[])
      expect(() => validateSqlDefaultDependencies(collector.values(), changed)).toThrow('D15');
    expect(() =>
      validateSqlDefaultDependencies(collector.values(), JSON.parse(JSON.stringify(context))),
    ).not.toThrow();
  },
);
test('RV06 snapshot is canonical by context value, not key order or version revision', () => {
  const reverse = Object.fromEntries(Object.entries(context).reverse()) as SqlCompatibilityContext;
  expect(sqlBindingContext(reverse)).toBe(sqlBindingContext(context));
  expect(sqlBindingContext(null)).toBe(sqlBindingContext(undefined));
});
test('RV06 unresolved input metadata is inert, preserves operation/source, and pins null context too', () => {
  const collector = sqlDependencyCollector(null, true);
  collector.add({ kind: 'context-input', operation: 'DATE:constructor', value: 'DATE(DS)' });
  expect(() => validateSqlDefaultDependencies(collector.values(), null)).not.toThrow();
  expect(() => validateSqlDefaultDependencies(collector.values(), context)).toThrow('D15');
  expect(() =>
    validateSqlDefaultDependencies(
      [{ kind: 'context-input', operation: 0, value: 'DATE(DS)' }],
      null,
    ),
  ).toThrow('形式');
  expect(() =>
    validateSqlDefaultDependencies(
      [
        {
          kind: 'context-input',
          operation: 'DATE:constructor',
          value: 'DATE(DS)',
          bindingContext: null,
        },
      ],
      null,
    ),
  ).toThrow('D15');
});
test('RV06 DEFAULT retains fresh-context semantics and legacy dependency ABI', () => {
  const collector = sqlDependencyCollector();
  collector.add({ kind: 'register', name: 'USER' });
  collector.add({ kind: 'case', value: "UPPER('ß')" });
  expect(collector.values().every((value) => !('bindingContext' in value))).toBe(true);
  expect(() =>
    validateSqlDefaultDependencies(collector.values(), { ...context, connectionUser: 'Other' }),
  ).not.toThrow();
  expect(() => validateSqlDefaultDependencies(['USER'], context)).not.toThrow();
  expect(() => validateSqlDefaultDependencies([{ kind: 'unknown' }], context)).toThrow('形式');
});
