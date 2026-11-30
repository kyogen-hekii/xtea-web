import { expect, test } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  dataColumnSchema,
  losslessDataTypes,
  newDocument,
  newTable,
  newField,
  newFunction,
  type DataColumn,
} from '@xtea/model';
import { dataFixture, definitionInput, encodeData } from '../../../tests/fixtures/legacy/data';
import { sqlValue } from './legacy-data';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

const column = (type: DataColumn['type'], size = 30, scale = 0): DataColumn => ({
  name: 'VALUE',
  type,
  size,
  scale,
  nullable: true,
});

for (const [type, min, max] of [
  ['SMALLINT', '-32768', '32767'],
  ['INTEGER', '-2147483648', '2147483647'],
  ['BIGINT', '-9223372036854775808', '9223372036854775807'],
] as const)
  test(`${type} exact signed limits and canonical integer transfer`, () => {
    const c = column(type);
    for (const value of [min, '0', max]) expect(sqlValue(c, value)).toBe(BigInt(value));
    for (const value of [
      String(BigInt(min) - 1n),
      String(BigInt(max) + 1n),
      '-0',
      '+0',
      '01',
      '1.0',
      '',
      '1e2',
    ])
      expect(() => sqlValue(c, value)).toThrow();
    expect(sqlValue(c, null)).toBeNull();
  });

for (const type of ['DECIMAL', 'NUMERIC'] as const)
  test(`${type} keeps 20-place scale and signed zero; rejects rounding and invalid metadata`, () => {
    const c = column(type, 31, 20);
    for (const value of [
      '99999999999.12345678901234567890',
      '-0.00000000000000000000',
      '0.00000000000000000000',
    ])
      expect(sqlValue(c, value)).toBe(value);
    for (const value of [
      '100000000000.12345678901234567890',
      '0.123456789012345678901',
      '0.1',
      '1e-20',
      '',
      'NaN',
      'Infinity',
    ])
      expect(() => sqlValue(c, value)).toThrow();
    for (const invalid of [column(type, 0, 0), column(type, 1, 2), column(type, 2, -1)]) {
      expect(dataColumnSchema.safeParse(invalid).success).toBe(false);
      expect(() => sqlValue(invalid, null)).toThrow('桁数定義');
      expect(() => sqlValue(invalid, '0')).toThrow('桁数定義');
    }
    expect(sqlValue(column(type, 2, 2), '-0.00')).toBe('-0.00');
    expect(() => sqlValue(column(type, 2, 2), '1.00')).toThrow();
  });

test('temporal validity and fractions are calendar text, not instants or local-time conversions', () => {
  for (const value of ['2000-02-29', '2024-02-29', '9999-12-31'])
    expect(sqlValue(column('DATE'), value)).toBe(value);
  for (const value of [
    '0000-01-01',
    '1900-02-29',
    '2025-02-29',
    '2024-04-31',
    '2024-13-01',
    '',
    '2024-1-01',
    '2024-01-01Z',
  ])
    expect(() => sqlValue(column('DATE'), value)).toThrow();
  for (const value of ['00:00:00', '23:59:59', '24:00:00'])
    expect(sqlValue(column('TIME'), value)).toBe(value);
  for (const value of ['24:00:01', '24:01:00', '12:60:00', '12:00:60', '12:00:00.1', '12:00:00Z'])
    expect(() => sqlValue(column('TIME'), value)).toThrow();
  for (const value of [
    '2024-03-10 02:30:00',
    '2024-11-03 01:30:00.0',
    '2024-02-29 23:59:59.123456789',
    '2024-01-01 24:00:00',
    '2024-01-01 24:00:00.123456789',
  ])
    expect(sqlValue(column('TIMESTAMP'), value)).toBe(value);
  for (const value of [
    '2024-02-30 12:00:00',
    '2024-01-01 24:00:01',
    '2024-01-01 12:00:00.1234567890',
    '2024-01-01T12:00:00Z',
  ])
    expect(() => sqlValue(column('TIMESTAMP'), value)).toThrow();
});

test('every lossless type survives SQLite, fresh process/timezone and original file output without normalization', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-all-types-')));
  const id = store.importLegacy(definitionInput).id;
  const data = dataFixture();
  const text = '日本語e\u0301\u{2000b}\u{1f642}\r\nnext\n';
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i)).toString('base64');
  const values: Record<DataColumn['type'], string> = {
    CHAR: text.padEnd(300),
    VARCHAR: text,
    'LONG VARCHAR': text,
    CLOB: text,
    SMALLINT: '-32768',
    INTEGER: '2147483647',
    BIGINT: '-9223372036854775808',
    REAL: '1.25',
    DOUBLE: '1e-17',
    DECIMAL: '-0.00000000000000000000',
    NUMERIC: '12345678901.12345678901234567890',
    DATE: '2024-02-29',
    TIME: '23:59:59',
    TIMESTAMP: '2024-03-10 02:30:00.123456789',
    BOOLEAN: 'false',
    'CHAR FOR BIT DATA': bytes,
    'VARCHAR FOR BIT DATA': bytes,
    'LONG VARCHAR FOR BIT DATA': bytes,
    BLOB: bytes,
  };
  const table = data.tables[2]!;
  losslessDataTypes.forEach((type, i) => {
    table.columns.push({
      ...column(
        type,
        type === 'CHAR FOR BIT DATA' ? 256 : ['DECIMAL', 'NUMERIC'].includes(type) ? 31 : 300,
        ['DECIMAL', 'NUMERIC'].includes(type) ? 20 : 0,
      ),
      name: 'T' + i,
    });
    table.rows[0]!.push(values[type]);
  });
  store.importLegacyData(id, encodeData(data));
  expect(new ProjectStore(store.root).legacyDataPage(id, table.name).rows).toEqual(table.rows);
  expect(JSON.parse(store.legacyDataOriginal(id).toString())).toEqual(data);
  const script = `import { ProjectStore } from ${JSON.stringify(new URL('./index.ts', import.meta.url).href)}; const s=new ProjectStore(${JSON.stringify(store.root)}); process.stdout.write(JSON.stringify(s.legacyDataPage(${JSON.stringify(id)},${JSON.stringify(table.name)}).rows));`;
  for (const TZ of ['UTC', 'Asia/Tokyo', 'America/New_York']) {
    const child = spawnSync(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', script],
      {
        encoding: 'utf8',
        env: { ...process.env, TZ },
        timeout: 20000,
      },
    );
    expect(child.status, child.stderr).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual(table.rows);
  }
}, 60000);

test('1001 rows and a million-character cell page completely; cell/file/row limits refuse before publication', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-data-capacity-')));
  const id = store.importLegacy(definitionInput).id;
  const data = dataFixture();
  const table = data.tables[0]!;
  // Extra physical metadata is supplied by the DB, not invented by the runtime definition.
  table.columns.push({ ...column('LONG VARCHAR', 1_000_001), name: 'LONG_TEXT' });
  table.rows = Array.from({ length: 1001 }, (_, i) => [
    String(i + 1).padStart(5, '0'),
    ('部門' + i).padEnd(30),
    '00001',
    '0',
    i === 1000 ? '' : null,
    i === 1000 ? 'あ'.repeat(1_000_000) : '',
  ]);
  const start = performance.now();
  store.importLegacyData(id, encodeData(data));
  const restored = new ProjectStore(store.root);
  const rows = [];
  for (let offset = 0; offset < 1001; offset += 50) {
    const page = restored.legacyDataPage(id, table.name, '', offset);
    expect(page.total).toBe(1001);
    rows.push(...page.rows);
  }
  expect(rows).toEqual(table.rows);
  expect(JSON.parse(restored.legacyDataOriginal(id).toString())).toEqual(data);
  console.info(
    'O07 workload: 1001 rows, 1M Japanese UTF-16 units, import/reopen/21 pages/output ms=',
    Math.round(performance.now() - start),
  );
  const emptyId = store.importLegacy(definitionInput).id;
  table.rows[1000]![5] += 'x';
  expect(() => store.importLegacyData(emptyId, encodeData(data))).toThrow('対応するデータ形式');
  expect(store.legacyDataReport(emptyId)).toBeNull();
  table.rows = Array.from({ length: 50_001 }, () => table.rows[0]!);
  expect(() => store.importLegacyData(emptyId, encodeData(data))).toThrow('対応するデータ形式');
  expect(store.legacyDataReport(emptyId)).toBeNull();
  expect(() =>
    store.importLegacyData(emptyId, {
      base64: Buffer.alloc(10 * 1024 * 1024 + 1, 32).toString('base64'),
    }),
  ).toThrow('10MB');
  expect(store.legacyDataReport(emptyId)).toBeNull();
});

test('authored definitions preserve exact values, audit and revision through invalid assignment, stale conflict and late rule failure', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-authored-types-')));
  const id = store.create({ name: 'Authored type boundaries' }).id;
  const document = newDocument('runtime', 'AuthoredTypes', 'Authored types');
  const table = newTable('Entries', 'Entries');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'BIGINT', size: 19, nullable: false },
    { ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 31, scale: 20 },
    { ...newField('TEXT', 'Text'), type: 'CHAR', size: 40 },
    { ...newField('WHEN', 'When'), type: 'TIMESTAMP', size: 29 },
    { ...newField('BYTES', 'Bytes'), type: 'VARCHAR FOR BIT DATA', size: 256 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const fn = newFunction('Maintain', table, 'XF200');
  table.scripts = [
    {
      id: 'late',
      name: 'Late validation',
      event: 'AU',
      phase: 'BR()',
      attributes: {},
      text: "if(Entries_TEXT.value==='late') throw Error('late failure');",
    },
  ];
  document.tables = [table];
  document.functions = [fn];
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  const values = {
    ID: '9223372036854775807',
    AMOUNT: '-0.00000000000000000000',
    TEXT: '日本e\u0301\u{2000b}\u{1f642}\r\n次行',
    WHEN: '2024-11-03 01:30:00.123456789',
    BYTES: 'AAH/',
  };
  const saved = store.writeApplicationRecord(id, fn.id, 'create', {
    definitionRevision: 1,
    values,
  })!;
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const q = db.prepare(
        'SELECT * FROM ' + quoteIdentifier(physicalTable(db, document.id, table.id)),
      );
      q.setReadBigInts(true);
      return {
        rows: q.all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
      };
    } finally {
      db.close();
    }
  };
  const before = snapshot();
  const reopened = new ProjectStore(store.root);
  for (const [field, value] of Object.entries(values))
    expect(reopened.applicationRecord(id, fn.id, saved.key).values['Entries.' + field]).toBe(value);
  for (const patch of [
    { AMOUNT: '1.123456789012345678901' },
    { WHEN: '2025-02-29 12:00:00' },
    { TEXT: 'late' },
  ]) {
    expect(() =>
      store.writeApplicationRecord(id, fn.id, 'update', {
        definitionRevision: 1,
        key: saved.key,
        revision: saved.revision,
        values: { ...values, ...patch },
      }),
    ).toThrow();
    expect(snapshot()).toEqual(before);
  }
  const changed = store.writeApplicationRecord(id, fn.id, 'update', {
    definitionRevision: 1,
    key: saved.key,
    revision: saved.revision,
    values: { ...values, TEXT: 'accepted' },
  })!;
  const committed = snapshot();
  expect(() =>
    store.writeApplicationRecord(id, fn.id, 'update', {
      definitionRevision: 1,
      key: saved.key,
      revision: saved.revision,
      values,
    }),
  ).toThrow();
  expect(snapshot()).toEqual(committed);
  expect(changed.revision).not.toBe(saved.revision);
  expect(committed.history.length).toBe(before.history.length + 1);
});

test('unsupported physical/opaque types remain explicit even for NULL; NULL, empty and binary errors stay distinct', () => {
  for (const type of [
    'FLOAT',
    'DOUBLE PRECISION',
    'TEXT',
    'DATETIME',
    'BINARY',
    'VARBINARY',
    'BYTEA',
    'TIME WITH TIME ZONE',
    'UNKNOWN',
  ]) {
    const c = { ...column('VARCHAR'), type } as DataColumn;
    expect(dataColumnSchema.safeParse(c).success).toBe(false);
    expect(() => sqlValue(c, null)).toThrow('未対応');
  }
  for (const type of losslessDataTypes) {
    const c = column(type, 4, ['DECIMAL', 'NUMERIC'].includes(type) ? 2 : 0);
    expect(sqlValue(c, null)).toBeNull();
    expect(() => sqlValue({ ...c, nullable: false }, null)).toThrow('NULL');
  }
  expect(sqlValue(column('VARCHAR'), '')).toBe('');
  expect(sqlValue(column('CLOB'), '')).toBe('');
  expect(() => sqlValue(column('CLOB', 1), 'ab')).toThrow('型・桁数');
  expect(sqlValue(column('VARCHAR FOR BIT DATA'), '')).toEqual(Buffer.alloc(0));
  expect(sqlValue(column('BLOB', 0), '')).toEqual(Buffer.alloc(0));
  expect(sqlValue(column('BLOB', 0), 'AP8=')).toEqual(Buffer.from([0, 255]));
  expect(sqlValue(column('BOOLEAN'), 'true')).toBe('true');
  for (const value of ['', '0', 'TRUE']) expect(() => sqlValue(column('BOOLEAN'), value)).toThrow();
  for (const value of ['@@@', 'YQ', 'YR==', 'YQ==\n'])
    expect(() => sqlValue(column('VARCHAR FOR BIT DATA'), value)).toThrow('Base64');
  expect(() => sqlValue(column('CHAR FOR BIT DATA', 2), 'YQ==')).toThrow();
  expect(() => sqlValue(column('VARCHAR FOR BIT DATA', 0), 'YQ==')).toThrow();
});
