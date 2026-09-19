import { createHash } from 'node:crypto';
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import {
  legacyDataExportSchema,
  legacyDataInputSchema,
  LEGACY_DATA_FILE_LIMIT,
  type DataColumn,
  type DataTable,
  type LegacyBundle,
  type LegacyDataInput,
  type LegacyDataReport,
  type LegacyDataPage,
  type DataTableReport,
} from '@xtea/model';
import { StorageError } from './errors';
import { transaction } from './sqlite';

const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const identifier = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const physical = (name: string) => identifier('legacy_' + name);
const isInteger = (column: DataColumn) => ['SMALLINT', 'INTEGER', 'BIGINT'].includes(column.type);
const isBinary = (column: DataColumn) => column.type.endsWith('FOR BIT DATA');
const sqliteType = (column: DataColumn) =>
  isInteger(column) ? 'INTEGER' : isBinary(column) ? 'BLOB' : 'TEXT';
function invalid(message: string): never {
  throw new StorageError(message, 422);
}
function base64(value: string): Buffer {
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) invalid('Base64の形式が正しくありません。');
  return bytes;
}
function validDate(value: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
export function sqlValue(column: DataColumn, value: string | null): SQLInputValue {
  if (
    ![
      'CHAR',
      'VARCHAR',
      'LONG VARCHAR',
      'SMALLINT',
      'INTEGER',
      'BIGINT',
      'DECIMAL',
      'NUMERIC',
      'DATE',
      'TIME',
      'TIMESTAMP',
      'BOOLEAN',
      'CHAR FOR BIT DATA',
      'VARCHAR FOR BIT DATA',
      'LONG VARCHAR FOR BIT DATA',
    ].includes(column.type)
  )
    invalid('未対応のデータ型です: ' + column.type);
  if (value === null) {
    if (!column.nullable) invalid(column.name + ': NULLにできない項目です。');
    return null;
  }
  const fail = () => invalid(column.name + ': 型・桁数と値が一致しません。');
  if (isInteger(column)) {
    if (!/^(0|[1-9]\d*|-[1-9]\d*)$/.test(value) || value.length > 20) return fail();
    const number = BigInt(value);
    const bits = column.type === 'SMALLINT' ? 16n : column.type === 'INTEGER' ? 32n : 64n;
    if (number < -(2n ** (bits - 1n)) || number >= 2n ** (bits - 1n)) return fail();
    return number;
  }
  if (isBinary(column)) {
    const bytes = base64(value);
    if (
      bytes.length > column.size ||
      (column.type === 'CHAR FOR BIT DATA' && bytes.length !== column.size)
    )
      return fail();
    return bytes;
  }
  if (column.type === 'CHAR' || column.type === 'VARCHAR' || column.type === 'LONG VARCHAR') {
    if (value.length > column.size || (column.type === 'CHAR' && value.length !== column.size))
      return fail();
  } else if (column.type === 'DECIMAL' || column.type === 'NUMERIC') {
    if (!/^-?(0|[1-9]\d*)(\.\d+)?$/.test(value)) return fail();
    const [whole = '', fraction = ''] = value.replace(/^-/, '').split('.');
    if (
      fraction.length !== column.scale ||
      (whole === '0' ? 0 : whole.length) > column.size - column.scale
    )
      return fail();
  } else if (column.type === 'DATE') {
    if (!validDate(value)) return fail();
  } else if (column.type === 'TIME') {
    if (!/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value)) return fail();
  } else if (column.type === 'TIMESTAMP') {
    if (
      !/^\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?$/.test(value) ||
      !validDate(value.slice(0, 10))
    )
      return fail();
  } else if (column.type === 'BOOLEAN' && value !== 'true' && value !== 'false') return fail();
  return value;
}
function wireValue(column: DataColumn, value: SQLOutputValue): string | null {
  if (value === null) return null;
  return isBinary(column) ? Buffer.from(value as Uint8Array).toString('base64') : String(value);
}
function readRows(
  db: DatabaseSync,
  table: Pick<DataTable, 'name' | 'columns'>,
  suffix = '',
  params: SQLInputValue[] = [],
) {
  const query = db.prepare(
    'SELECT ' +
      table.columns.map((column) => identifier(column.name)).join(', ') +
      ' FROM ' +
      physical(table.name) +
      suffix,
  );
  query.setReadBigInts(true);
  return query
    .all(...params)
    .map((row) => table.columns.map((column) => wireValue(column, row[column.name]!)));
}
// Sort encoded rows so Derby/SQLite collation differences cannot hide or invent a mismatch.
function contentHash(rows: (string | null)[][]): string {
  return hash(JSON.stringify(rows.map((row) => JSON.stringify(row)).sort()));
}
export function dataReport(db: DatabaseSync): LegacyDataReport | null {
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'legacy_data_import'")
      .get()
  )
    return null;
  const row = db.prepare('SELECT report FROM legacy_data_import WHERE id = 1').get();
  return row ? (JSON.parse(String(row.report)) as LegacyDataReport) : null;
}
export function dataOriginal(db: DatabaseSync): Buffer {
  if (!dataReport(db)) throw new StorageError('データはまだ取り込まれていません。', 404);
  return Buffer.from(
    db.prepare('SELECT original FROM legacy_data_import WHERE id = 1').get()!
      .original as Uint8Array,
  );
}
export function dataSummary(db: DatabaseSync) {
  const report = dataReport(db);
  const currentCounts: Record<string, number> | undefined = report
    ? Object.fromEntries(
        report.tables.map((table) => [
          table.name,
          Number(db.prepare('SELECT COUNT(*) AS total FROM ' + physical(table.name)).get()!.total),
        ]),
      )
    : undefined;
  return { report, currentCounts };
}
function checkTables(tables: DataTable[], bundle: LegacyBundle, definitionHash: string) {
  const document = bundle.documents.find(
    (doc) => doc.kind === 'runtime' && doc.sha256 === definitionHash,
  );
  if (!document)
    invalid(
      'このプロジェクトの実行仕様と、データの取り出し元が一致しません。対応するxeafを確認してください。',
    );
  if (new Set(tables.map((table) => table.name)).size !== tables.length)
    invalid('同じテーブルが複数含まれています。');
  return tables.map((table) => {
    const definition = document.tables.find((item) => item.id === table.name);
    if (!definition) invalid(table.name + ': 実行仕様にテーブルがありません。');
    const names = new Set(table.columns.map((column) => column.name));
    if (
      names.size !== table.columns.length ||
      new Set(table.primaryKey).size !== table.primaryKey.length ||
      table.primaryKey.some((key) => !names.has(key))
    )
      invalid(table.name + ': 列・主キーの定義が不正です。');
    const definedKey = definition.keys.find((key) => key.type === 'PK')?.fields;
    if (JSON.stringify(definedKey) !== JSON.stringify(table.primaryKey))
      invalid(table.name + ': 実DBと実行仕様の主キーが一致しません。');
    for (const field of definition.fields) {
      if (field.virtual) continue;
      const column = table.columns.find((item) => item.name === field.id);
      if (
        !column ||
        column.type !==
          (field.dataType.toUpperCase() === 'DATETIME'
            ? 'TIMESTAMP'
            : field.dataType.toUpperCase()) ||
        (field.nullable !== null && field.nullable !== column.nullable) ||
        (['CHAR', 'VARCHAR', 'DECIMAL', 'NUMERIC'].includes(column.type) &&
          field.length &&
          Number(field.length) !== column.size) ||
        (['DECIMAL', 'NUMERIC'].includes(column.type) &&
          field.decimals &&
          Number(field.decimals) !== column.scale)
      )
        invalid(table.name + '.' + field.id + ': 実DBと実行仕様の項目定義が一致しません。');
    }
    for (const row of table.rows) {
      if (row.length !== table.columns.length)
        invalid(table.name + ': 列数とデータが一致しません。');
      row.forEach((value, index) => sqlValue(table.columns[index]!, value));
    }
    return {
      extraColumns: table.columns
        .filter((column) => !definition.fields.some((field) => field.id === column.name))
        .map((column) => column.name),
      virtualFields: definition.fields.filter((field) => field.virtual).map((field) => field.id),
    };
  });
}
function checkReferences(
  db: DatabaseSync,
  tables: DataTable[],
  bundle: LegacyBundle,
  definitionHash: string,
): LegacyDataReport['references'] {
  const document = bundle.documents.find((item) => item.sha256 === definitionHash)!;
  return document.tables.flatMap((from) =>
    from.references.flatMap((ref) => {
      const target = document.tables.find((item) => item.id === ref.targetTable);
      const local = ref.fields
        .split(';')
        .filter(Boolean)
        .map((id) => (id.startsWith(from.id + '.') ? id.slice(from.id.length + 1) : id));
      const keys = ref.targetFields
        ? ref.targetFields.split(';')
        : (target?.keys.find((key) => key.type === 'PK')?.fields ?? []);
      if (
        !keys.length ||
        local.length !== keys.length ||
        !local.every((id) =>
          tables
            .find((table) => table.name === from.id)
            ?.columns.some((column) => column.name === id),
        ) ||
        !keys.every((id) =>
          tables
            .find((table) => table.name === target?.id)
            ?.columns.some((column) => column.name === id),
        )
      )
        return [];
      const row = db
        .prepare(
          'SELECT COUNT(*) AS missing FROM ' +
            physical(from.id) +
            ' a WHERE ' +
            local.map((id) => 'a.' + identifier(id) + ' IS NOT NULL').join(' AND ') +
            ' AND NOT EXISTS (SELECT 1 FROM ' +
            physical(target!.id) +
            ' b WHERE ' +
            keys
              .map((key, index) => 'a.' + identifier(local[index]!) + ' = b.' + identifier(key))
              .join(' AND ') +
            ')',
        )
        .get()!;
      return [
        {
          name: from.name + ' → ' + target!.name + ' (' + local.join(', ') + ')',
          missing: Number(row.missing),
        },
      ];
    }),
  );
}
export function importData(
  db: DatabaseSync,
  bundle: LegacyBundle,
  input: LegacyDataInput,
): { report: LegacyDataReport; unchanged: boolean } {
  const parsed = legacyDataInputSchema.safeParse(input);
  if (!parsed.success) invalid('取り込みファイルの形式・大きさを確認してください。');
  const bytes = base64(parsed.data.base64);
  if (bytes.length > LEGACY_DATA_FILE_LIMIT) invalid('データファイルは10MB以内で選んでください。');
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    invalid('UTF-8のJSONファイルを選んでください。');
  }
  const parsedData = legacyDataExportSchema.safeParse(json);
  if (!parsedData.success)
    invalid(
      '対応するデータ形式ではありません。X-TEAデータの取り出しツールで作成したJSONを選んでください。',
    );
  const data = parsedData.data;
  const extraColumns = checkTables(data.tables, bundle, data.source.definitionSha256);
  const fileSha256 = hash(bytes);
  return transaction(db, () => {
    const previous = dataReport(db);
    if (previous) {
      if (previous.fileSha256 === fileSha256) return { report: previous, unchanged: true };
      throw new StorageError(
        'このプロジェクトにはデータが取り込まれています。別のデータは新しいプロジェクトへ取り込んでください。',
        409,
      );
    }
    const tables: DataTableReport[] = [];
    for (const [index, table] of data.tables.entries()) {
      db.exec(
        `CREATE TABLE ${physical(table.name)} (${table.columns.map((column) => identifier(column.name) + ' ' + sqliteType(column) + (!column.nullable || table.primaryKey.includes(column.name) ? ' NOT NULL' : '')).join(', ')}, PRIMARY KEY (${table.primaryKey.map(identifier).join(', ')})) STRICT`,
      );
      const insert = db.prepare(
        `INSERT INTO ${physical(table.name)} VALUES (${table.columns.map(() => '?').join(', ')})`,
      );
      try {
        for (const row of table.rows)
          insert.run(
            ...row.map((value, columnIndex) => sqlValue(table.columns[columnIndex]!, value)),
          );
      } catch (error) {
        if (error instanceof Error && /constraint/i.test(error.message))
          invalid(table.name + ': 主キーの重複またはNULLがあります。取り込みを取り消しました。');
        throw error;
      }
      const stored = readRows(db, table);
      const contentSha256 = contentHash(table.rows);
      if (stored.length !== table.rows.length || contentHash(stored) !== contentSha256)
        throw new StorageError(
          table.name + ': 保存後の値が一致しないため取り込みを取り消しました。',
          500,
        );
      tables.push({
        name: table.name,
        columns: table.columns,
        primaryKey: table.primaryKey,
        rowCount: stored.length,
        contentSha256,
        ...extraColumns[index]!,
      });
    }
    const report: LegacyDataReport = {
      importedAt: new Date().toISOString(),
      fileSha256,
      source: data.source,
      verified: true,
      tables,
      references: checkReferences(db, data.tables, bundle, data.source.definitionSha256),
    };
    db.exec(
      'CREATE TABLE legacy_data_import (id INTEGER PRIMARY KEY CHECK(id = 1), report TEXT NOT NULL, original BLOB NOT NULL) STRICT',
    );
    db.prepare('INSERT INTO legacy_data_import VALUES (1, ?, ?)').run(
      JSON.stringify(report),
      bytes,
    );
    return { report, unchanged: false };
  });
}
export function dataPage(
  db: DatabaseSync,
  name: string,
  search: string,
  offset: number,
): LegacyDataPage {
  if (!dataReport(db)?.tables.some((table) => table.name === name))
    throw new StorageError('テーブルが見つかりません。', 404);
  if (search.length > 100 || !Number.isSafeInteger(offset) || offset < 0 || offset > 50_000)
    invalid('検索条件・ページを確認してください。');
  const table = dataReport(db)?.tables.find((item) => item.name === name);
  if (!table) throw new StorageError('このテーブルのデータは取り込まれていません。', 404);
  const where = search
    ? ' WHERE ' +
      table.columns
        .map((column) => `instr(lower(CAST(${identifier(column.name)} AS TEXT)), lower(?)) > 0`)
        .join(' OR ')
    : '';
  const params = search ? table.columns.map(() => search) : [];
  const total = Number(
    db.prepare('SELECT COUNT(*) AS total FROM ' + physical(name) + where).get(...params)!.total,
  );
  const limit = 50;
  return {
    table,
    rows: readRows(
      db,
      table,
      where + ' ORDER BY ' + table.primaryKey.map(identifier).join(', ') + ' LIMIT ? OFFSET ?',
      [...params, limit, offset],
    ),
    total,
    offset,
    limit,
  };
}
