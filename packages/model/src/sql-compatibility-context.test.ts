import { expect, test } from 'vitest';
import { parseSqlDefault, parseSqlPredicate } from './sql-ddl';
import { newDocument, newField, newFunction, newTable, validateApplication } from './application';
import {
  definitionScanEntries,
  editDefinitionScanEntry,
  applyDefinitionScan,
  previewDefinitionScan,
} from './definition-scan';
import {
  sqlCompatibilityContextSchema,
  sqlConnectionRegister,
  sqlContextCandidates,
  type SqlCompatibilityContext,
} from './sql-compatibility-context';
export const context: SqlCompatibilityContext = {
  version: 1,
  connectionUser: 'Connection owner',
  currentSchema: 'Business',
  sqlAuthorization: true,
  currentRole: 'Sales "lead"',
  territory: null,
  formatProfile: null,
};
test.each(['USER', 'CURRENT_USER', 'SESSION_USER'])(
  '%s is the explicit connection identity, not a Web user',
  (name) => {
    expect(sqlConnectionRegister(name, context)).toBe('Connection owner');
    expect(() => sqlConnectionRegister(name)).toThrow('D15');
  },
);
test.each(['CURRENT SCHEMA', 'CURRENT SQLID'])('%s is the explicit current schema', (name) => {
  expect(sqlConnectionRegister(name, context)).toBe('Business');
  expect(() => sqlConnectionRegister(name)).toThrow('D15');
});
test('CURRENT_ROLE uses Derby delimited identifiers, NULL and SQL authorization refusal', () => {
  expect(sqlConnectionRegister('CURRENT_ROLE', context)).toBe('"Sales ""lead"""');
  expect(sqlConnectionRegister('CURRENT_ROLE', { ...context, currentRole: null })).toBeNull();
  expect(() =>
    sqlConnectionRegister('CURRENT_ROLE', {
      ...context,
      sqlAuthorization: false,
      currentRole: null,
    }),
  ).toThrow('SQL authorization');
  expect(() => sqlConnectionRegister('CURRENT_ROLE')).toThrow('D15');
});
test('context validation does not silently trim, normalize, infer or accept unsupported territories', () => {
  expect(sqlCompatibilityContextSchema.parse(context)).toEqual(context);
  expect(
    sqlCompatibilityContextSchema.parse({ ...context, currentSchema: undefined }).currentSchema,
  ).toBe(context.connectionUser);
  for (const patch of [
    { connectionUser: '' },
    { currentSchema: '' },
    { sqlAuthorization: false },
    { territory: 'tr_TR' },
    { formatProfile: 'host' },
    { connectionUser: 'a\n' },
    { connectionUser: '\ud800' },
    { version: 2 },
  ])
    expect(sqlCompatibilityContextSchema.safeParse({ ...context, ...patch }).success).toBe(false);
});
test('RV02 CURRENT_ROLE is bare-only, never a JDBC USER escape, even with roles enabled', () => {
  const scope = { table: newTable('T', 'T'), sqlContext: context };
  expect(() => parseSqlPredicate('CURRENT_ROLE={fn CURRENT_ROLE()}', scope)).toThrow(
    'CURRENT_ROLE',
  );
  expect(() => parseSqlDefault('DATE(LENGTH({fn CURRENT_ROLE()}))')).toThrow('CURRENT_ROLE');
  expect(() => parseSqlPredicate('CURRENT_ROLE=CURRENT_ROLE', scope)).not.toThrow();
  expect(parseSqlDefault('CURRENT_ROLE')).toMatchObject({ kind: 'register', sql: 'CURRENT_ROLE' });
});

test('RV02 all three legal JDBC USER escapes remain valid in predicates and temporal-root DEFAULTs', () => {
  for (const name of ['USER', 'CURRENT_USER', 'SESSION_USER']) {
    const escape = '{fn ' + name + '()}';
    expect(() =>
      parseSqlPredicate(name + '=' + escape, {
        table: newTable('T', 'T'),
        sqlContext: { ...context, sqlAuthorization: false, currentRole: null },
      }),
    ).not.toThrow();
    expect(parseSqlDefault('DATE(LENGTH(' + escape + '))')).toMatchObject({
      kind: 'temporal',
      type: 'DATE',
    });
  }
});

test.each([
  ['en_US', 'java8-en-US-long-utc-v1'],
  ['ja_JP', 'java8-ja-JP-long-utc-v1'],
] as const)(
  'accepts only an exactly matching explicit territory/profile pair: %s',
  (territory, formatProfile) => {
    expect(sqlCompatibilityContextSchema.parse({ ...context, territory, formatProfile })).toEqual({
      ...context,
      territory,
      formatProfile,
    });
    for (const patch of [
      { territory: null },
      { formatProfile: null },
      { territory: territory === 'en_US' ? 'ja_JP' : 'en_US' },
      { formatProfile: 'host-locale' },
    ])
      expect(
        sqlCompatibilityContextSchema.safeParse({ ...context, territory, formatProfile, ...patch })
          .success,
      ).toBe(false);
  },
);

test('ordinary diagnostics and both E14 confirmation paths use the same explicit context', () => {
  const document = newDocument('runtime', 'CONTEXT', 'Context');
  const table = newTable('ROWS', 'Rows');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
    newField('V', 'Value'),
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  const fn = newFunction('BROWSE', table, 'XF100');
  fn.attributes.FixedWhere = "V='old'";
  document.functions = [fn];
  const entry = definitionScanEntries(document).find((entry) => entry.attribute === 'FixedWhere')!;
  expect(editDefinitionScanEntry(document, entry, 'V=CURRENT_USER')).toBeNull();
  const changed = editDefinitionScanEntry(document, entry, 'V=CURRENT_USER', undefined, context)!;
  expect(changed).not.toBeNull();
  expect(
    validateApplication({ formatVersion: 2, documents: [changed], mappings: [] }, context).filter(
      (issue) => issue.code === 'sql-predicate',
    ),
  ).toEqual([]);
  expect(
    validateApplication({ formatVersion: 2, documents: [changed], mappings: [] }).some(
      (issue) => issue.code === 'sql-predicate',
    ),
  ).toBe(true);
  const preview = previewDefinitionScan(document, "V='old'", 'V=CURRENT_USER', 'all', false);
  expect(applyDefinitionScan(document, preview)).toBeNull();
  expect(applyDefinitionScan(document, preview, undefined, context)).not.toBeNull();
});

test('imported candidates retain user and only nonsecret URL settings; nothing is authenticated or confirmed', () => {
  const candidates = sqlContextCandidates([
    {
      id: 'original',
      attributes: {
        DatabaseUser: 'OriginalUser',
        DatabaseName:
          'jdbc:derby://user:secret@localhost/db;user=other;password=hidden;territory=ja_JP;sqlAuthorization=true',
      },
    },
  ]);
  expect(candidates).toEqual([
    {
      document: 'original',
      connectionUser: 'OriginalUser',
      urlUser: 'other',
      protocol: 'derby',
      territory: 'ja_JP',
      sqlAuthorization: true,
      requiresConfirmation: true,
    },
  ]);
  expect(JSON.stringify(candidates)).not.toMatch(/secret|hidden|localhost/);
  expect(sqlContextCandidates([{ id: 'web', attributes: {} }])).toEqual([]);
});
