import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { dataFixture, definitionInput, encodeData } from '../../../tests/fixtures/legacy/data';

function setup() {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-data-test-')));
  const project = store.importLegacy(definitionInput);
  return { store, id: project.id, data: dataFixture() };
}
test('preserves padded CHAR, leading zeros, NULL, empty string, dates and counters after reopening', () => {
  const { store, id, data } = setup();
  const result = store.importLegacyData(id, encodeData(data));
  expect(result.unchanged).toBe(false);
  expect(result.report.tables.map((table) => table.rowCount)).toEqual([2, 1, 1, 1]);
  expect(result.report.tables[3]!.virtualFields).toEqual(['DTLASTNENGETSU']);
  expect(result.report.references).toHaveLength(5);
  expect(result.report.references.every((reference) => reference.missing === 0)).toBe(true);
  const reopened = new ProjectStore(store.root);
  for (const table of data.tables)
    expect(reopened.legacyDataPage(id, table.name).rows).toEqual(table.rows);
  expect(reopened.legacyDataOriginal(id).toString()).toBe(JSON.stringify(data));
  expect(reopened.legacyDataReport(id)).toEqual(result.report);
});
test('normalizes explicit physical table and composite key column names without rewriting the transfer', () => {
  const { store, id, data } = setup();
  const table = data.tables[1]!;
  table.name = 'Historical Rows';
  table.columns[0]!.name = 'Old Code';
  table.columns[1]!.name = '開始日';
  table.primaryKey = ['Old Code', '開始日'];
  expect(() => store.importLegacyData(id, encodeData(data))).toThrow();
  expect(store.legacyDataReport(id)).toBeNull();
  data.bindings = [
    {
      physicalTable: table.name,
      table: 'AT011',
      columns: [
        { physical: 'Old Code', field: 'CDBUMON' },
        { physical: '開始日', field: 'CDBUMON' },
      ],
    },
  ];
  expect(() => store.importLegacyData(id, encodeData(data))).toThrow();
  expect(store.legacyDataReport(id)).toBeNull();
  data.bindings[0]!.columns![1]!.field = 'DTHAKKOUNENGETSU';
  const report = store.importLegacyData(id, encodeData(data)).report;
  expect(report.tables[1]).toMatchObject({
    name: 'AT011',
    primaryKey: ['CDBUMON', 'DTHAKKOUNENGETSU'],
  });
  expect(report.references).toHaveLength(5);
  expect(report.references.every(({ missing }) => missing === 0)).toBe(true);
  const reopened = new ProjectStore(store.root);
  expect(reopened.legacyDataPage(id, 'AT011').rows).toEqual(table.rows);
  expect(reopened.legacyDataOriginal(id).toString()).toBe(JSON.stringify(data));
  expect(reopened.importLegacyData(id, encodeData(data)).unchanged).toBe(true);
});

test('stores 64-bit integers and decimal scale without JavaScript number conversion, and binary exactly', () => {
  const { store, id, data } = setup();
  data.tables[2]!.columns.push(
    { name: 'LARGE_NUMBER', type: 'BIGINT', size: 19, scale: 0, nullable: false },
    { name: 'AMOUNT', type: 'DECIMAL', size: 31, scale: 4, nullable: false },
    { name: 'PAYLOAD', type: 'VARCHAR FOR BIT DATA', size: 100, scale: 0, nullable: false },
    { name: 'CHANGED_AT', type: 'TIMESTAMP', size: 29, scale: 9, nullable: false },
    { name: 'UNLIMITED_NOTE', type: 'VARCHAR', size: 0, scale: 0, nullable: true },
  );
  data.tables[2]!.rows[0]!.push(
    '9223372036854775807',
    '12345678901234567890123456.7800',
    'AAEC//4=',
    '2024-02-29 12:34:56.123456789',
    '複数行\r\n including trailing  ',
  );
  store.importLegacyData(id, encodeData(data));
  expect(new ProjectStore(store.root).legacyDataPage(id, 'AT020').rows).toEqual(
    data.tables[2]!.rows,
  );
});
test('rolls back every table and manifest if a later table contains duplicate composite keys', () => {
  const { store, id, data } = setup();
  data.tables[3]!.rows.push([...data.tables[3]!.rows[0]!]);
  expect(() => store.importLegacyData(id, encodeData(data))).toThrow('主キーの重複');
  expect(store.legacyDataReport(id)).toBeNull();
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'legacy_%'").all()).toEqual(
      [],
    );
  } finally {
    db.close();
  }
  data.tables[3]!.rows.pop();
  expect(store.importLegacyData(id, encodeData(data)).report.verified).toBe(true);
});
test('reopens CLOBs, BLOBs and selected attachments with independent hashes', () => {
  const { store, id, data } = setup();
  const table = data.tables[0]!;
  table.columns.push(
    { name: 'NOTES', type: 'CLOB', size: 1000, scale: 0, nullable: true },
    { name: 'PAYLOAD', type: 'BLOB', size: 1000, scale: 0, nullable: true },
  );
  table.rows[0]!.push('  文\r\n\u{1f642} ', 'AP8=');
  table.rows[1]!.push('', '');
  const asset = {
    kind: 'attachment',
    name: 'note.bin',
    path: 'docs/note.bin',
    mime: 'application/octet-stream',
    base64: 'AP8=',
    metadata: {},
  } as const;
  const input = encodeData({ ...data, assets: [asset] });
  const report = store.importLegacyData(id, input).report;
  const reopened = new ProjectStore(store.root);
  expect(reopened.legacyDataPage(id, table.name).rows).toEqual(table.rows);
  expect(reopened.exportAssets(id).assets).toEqual([asset]);
  expect(report.assets).toEqual([
    {
      path: asset.path,
      size: 2,
      sha256: '06eb7d6a69ee19e5fbdf749018d3d2abfa04bcbd1365db312eb86dc7169389b8',
    },
  ]);
  expect(reopened.importLegacyData(id, input).unchanged).toBe(true);
  const target = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-data-assets-restore-')));
  const restored = target.confirmRestore(
    target.previewBackup(Buffer.from(JSON.stringify(reopened.exportBackup(id)))).id,
  );
  expect(target.legacyDataReport(restored.id)).toEqual(report);
  expect(target.exportAssets(restored.id).assets).toEqual([asset]);
});

test('compares composite primary-key values by type without rewriting timestamp carriers', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-data-typed-pk-')));
  const bytes = Buffer.from(
    '<System Name="Typed"><Table ID="ENTRIES"><Field ID="ID" Type="BIGINT" Size="19" Nullable="F"/><Field ID="STAMP" Type="DATETIME" Size="29" Nullable="F"/><Key Type="PK" Fields="ID;STAMP"/></Table></System>',
  );
  const id = store.importLegacy({
    name: 'Typed',
    files: [{ name: 'typed.xeaf', base64: bytes.toString('base64') }],
  }).id;
  const data = dataFixture();
  data.source.definitionSha256 = createHash('sha256').update(bytes).digest('hex');
  data.tables = [
    {
      name: 'ENTRIES',
      primaryKey: ['ID', 'STAMP'],
      columns: [
        { name: 'ID', type: 'BIGINT', size: 19, scale: 0, nullable: false },
        { name: 'STAMP', type: 'TIMESTAMP', size: 29, scale: 9, nullable: false },
      ],
      rows: [
        ['9223372036854775807', '2024-01-01 24:00:00'],
        ['9223372036854775807', '2024-01-01 24:00:00.000'],
      ],
    },
  ];
  expect(() => store.importLegacyData(id, encodeData(data))).toThrow('主キーの重複');
  expect(store.legacyDataReport(id)).toBeNull();
  data.tables[0]!.rows[1]![1] = '2024-01-01 24:00:00.000000001';
  store.importLegacyData(id, encodeData(data));
  expect(store.legacyDataPage(id, 'ENTRIES').rows).toEqual(data.tables[0]!.rows);
});

test('compares typed composite references and preserves finite Derby floating values', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-data-typed-ref-')));
  const bytes = Buffer.from(`<System Name="Typed">
    <Table ID="TARGET" Name="Target"><Field ID="CODE" Type="CHAR" Size="3" Nullable="F"/><Field ID="STAMP" Type="DATETIME" Nullable="F"/><Key Type="PK" Fields="CODE;STAMP"/></Table>
    <Table ID="ENTRY" Name="Entry"><Field ID="ID" Type="INTEGER" Nullable="F"/><Field ID="CODE" Type="VARCHAR" Size="3"/><Field ID="STAMP" Type="DATETIME"/><Field ID="SINGLE" Type="REAL"/><Field ID="WIDE" Type="DOUBLE"/><Key Type="PK" Fields="ID"/><Refer ToTable="TARGET" WithKeyFields="ENTRY.CODE;ENTRY.STAMP"/></Table>
  </System>`);
  const id = store.importLegacy({
    name: 'Typed',
    files: [{ name: 'typed.xeaf', base64: bytes.toString('base64') }],
  }).id;
  const data = dataFixture();
  data.source.definitionSha256 = createHash('sha256').update(bytes).digest('hex');
  const timestamp = '2024-02-29 12:34:56';
  data.tables = [
    {
      name: 'TARGET',
      primaryKey: ['CODE', 'STAMP'],
      columns: [
        { name: 'CODE', type: 'CHAR', size: 3, scale: 0, nullable: false },
        { name: 'STAMP', type: 'TIMESTAMP', size: 29, scale: 9, nullable: false },
      ],
      rows: [['A  ', timestamp + '.100000000']],
    },
    {
      name: 'ENTRY',
      primaryKey: ['ID'],
      columns: [
        { name: 'ID', type: 'INTEGER', size: 10, scale: 0, nullable: false },
        { name: 'CODE', type: 'VARCHAR', size: 3, scale: 0, nullable: true },
        { name: 'STAMP', type: 'TIMESTAMP', size: 29, scale: 9, nullable: true },
        { name: 'SINGLE', type: 'REAL', size: 7, scale: 0, nullable: true },
        { name: 'WIDE', type: 'DOUBLE', size: 15, scale: 0, nullable: true },
      ],
      rows: [
        ['1', 'A', timestamp + '.1', '0.1', '-0.0'],
        ['2', 'A', timestamp + '.100000001', null, '1.0'],
        ['3', null, timestamp, null, null],
      ],
    },
  ];
  expect(() => store.importLegacyData(id, encodeData(data))).toThrow('型・桁数');
  expect(store.legacyDataReport(id)).toBeNull();
  data.tables[1]!.rows[0]![4] = '1.7976931348623157E308';
  const { report } = store.importLegacyData(id, encodeData(data));
  expect(report.references).toEqual([{ name: 'Entry → Target (CODE, STAMP)', missing: 1 }]);
  expect(store.legacyDataPage(id, 'ENTRY').rows[0]).toEqual([
    '1',
    'A',
    timestamp + '.1',
    String(Math.fround(0.1)),
    String(Number.MAX_VALUE),
  ]);
  expect(store.legacyDataOriginal(id).toString()).toBe(JSON.stringify(data));
});

test('refuses invalid attachments atomically after staging rows', () => {
  const { store, id, data } = setup();
  expect(() =>
    store.importLegacyData(
      id,
      encodeData({
        ...data,
        assets: [
          {
            kind: 'attachment',
            name: 'note.txt',
            path: '../note.txt',
            mime: 'text/plain',
            base64: 'YQ==',
            metadata: {},
          },
        ],
      }),
    ),
  ).toThrow('安全でない');
  expect(store.legacyDataReport(id)).toBeNull();
  expect(store.exportAssets(id).assets).toEqual([]);
  expect(store.importLegacyData(id, encodeData(data)).unchanged).toBe(false);
});

test('same bytes are idempotent; different bytes cannot replace imported records', () => {
  const { store, id, data } = setup();
  const initial = store.importLegacyData(id, encodeData(data));
  expect(store.importLegacyData(id, encodeData(data))).toEqual({ ...initial, unchanged: true });
  data.tables[0]!.rows[0]![4] = '変更しない';
  expect(() => store.importLegacyData(id, encodeData(data))).toThrow(
    '別のデータは新しいプロジェクト',
  );
  expect(store.legacyDataPage(id, 'AT010').rows[0]![4]).toBeNull();
});
test('rejects mismatched definitions, schema, malformed values and identifiers before publishing', () => {
  const { store, id } = setup();
  const wrongHash = dataFixture();
  wrongHash.source.definitionSha256 = 'b'.repeat(64);
  expect(() => store.importLegacyData(id, encodeData(wrongHash))).toThrow('実行仕様と');
  const wrongColumn = dataFixture();
  wrongColumn.tables[0]!.columns[1]!.size = 29;
  expect(() => store.importLegacyData(id, encodeData(wrongColumn))).toThrow('項目定義が一致');
  const badDate = dataFixture();
  badDate.tables[2]!.rows[0]![2] = '2025-02-29';
  expect(() => store.importLegacyData(id, encodeData(badDate))).toThrow('型・桁数');
  const overflow = dataFixture();
  overflow.tables[0]!.rows[0]![3] = '2147483648';
  expect(() => store.importLegacyData(id, encodeData(overflow))).toThrow('型・桁数');
  const nullKey = dataFixture();
  nullKey.tables[0]!.rows[0]![0] = null;
  expect(() => store.importLegacyData(id, encodeData(nullKey))).toThrow('NULL');
  const badName = dataFixture();
  badName.tables[0]!.columns[0]!.name = 'A";DROP TABLE x;--';
  expect(() => store.importLegacyData(id, encodeData(badName))).toThrow('対応が存在しない');
  expect(() => store.importLegacyData(id, { base64: '@@@' })).toThrow('Base64');
  expect(store.legacyDataReport(id)).toBeNull();
});
test('search is literal, paging is stable, and a second project stays empty', () => {
  const { store, id, data } = setup();
  data.tables[0]!.rows = Array.from({ length: 55 }, (_, i) => [
    String(i + 1).padStart(5, '0'),
    ('部門' + i).padEnd(30),
    '00001',
    '0',
    i === 30 ? '100%_一致' : null,
  ]);
  store.importLegacyData(id, encodeData(data));
  expect(store.legacyDataPage(id, 'AT010').rows).toHaveLength(50);
  expect(store.legacyDataPage(id, 'AT010', '', 50).rows).toHaveLength(5);
  expect(store.legacyDataPage(id, 'AT010', '%_').rows[0]![0]).toBe('00031');
  expect(store.legacyDataPage(id, 'AT010', "' OR 1=1 --").total).toBe(0);
  expect(() => store.legacyDataPage(id, 'AT010;DROP')).toThrow('テーブルが見つかりません');
  expect(() => store.legacyDataPage(id, 'AT010', '', -1)).toThrow('ページ');
  const another = store.importLegacy(definitionInput);
  expect(store.legacyDataReport(another.id)).toBeNull();
  expect(() => store.legacyDataOriginal(another.id)).toThrow('まだ取り込まれていません');
});
test('reports orphan references without changing source records or pretending they are enforced foreign keys', () => {
  const { store, id, data } = setup();
  data.tables[0]!.rows[0]![2] = '99999';
  const { report } = store.importLegacyData(id, encodeData(data));
  expect(report.references[0]!.missing).toBe(1);
  expect(store.legacyDataPage(id, 'AT010').rows[0]![2]).toBe('99999');
});
