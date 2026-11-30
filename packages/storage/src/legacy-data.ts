import { createHash } from 'node:crypto';
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import {
  legacyDataExportSchema,
  legacyDataInputSchema,
  dataTypeProblem,
  isSqlTemporalValue,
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
import { legacyBoundTables } from './legacy-data-bindings';
import { transaction } from './sqlite';
import { assetInventoryOf, readAssets, replaceAssets, validateAsset } from './project-assets';
import {
  legacyBinary as isBinary,
  legacyDeclaredType,
  legacyInteger as isInteger,
  legacyFloat as isFloat,
  legacyFloatValue,
  legacyKeyDomain,
  legacyKeyPart,
  legacyKeys,
} from './legacy-data-values';

const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const identifier = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const physical = (name: string) => identifier('legacy_' + name);
const sqliteType = (column: DataColumn) =>
  isInteger(column) ? 'INTEGER' : isFloat(column) ? 'REAL' : isBinary(column) ? 'BLOB' : 'TEXT';
function invalid(message: string): never {
  throw new StorageError(message, 422);
}
function base64(value: string): Buffer {
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) invalid('Base64の形式が正しくありません。');
  return bytes;
}
export function sqlValue(column: DataColumn, value: string | null): SQLInputValue {
  const problem = dataTypeProblem(column);
  if (problem) invalid(column.name + ': ' + problem);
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
  if (isFloat(column)) {
    const number = legacyFloatValue(column, value);
    return Number.isFinite(number) ? number : fail();
  }
  if (isBinary(column)) {
    const bytes = base64(value);
    if (
      (column.type === 'BLOB'
        ? column.size > 0 && bytes.length > column.size
        : bytes.length > column.size) ||
      (column.type === 'CHAR FOR BIT DATA' && bytes.length !== column.size)
    )
      return fail();
    return bytes;
  }
  if (column.type === 'CHAR' || column.type === 'VARCHAR' || column.type === 'LONG VARCHAR') {
    // Editor Table.HTML:129: length 0 means no length declaration for VARCHAR.
    // CHAR still requires an exact fixed-width carrier, including size zero.
    if (
      (column.size > 0 && value.length > column.size) ||
      (column.type === 'CHAR' && value.length !== column.size)
    )
      return fail();
  } else if (column.type === 'CLOB') {
    if (column.size > 0 && value.length > column.size) return fail();
  } else if (column.type === 'DECIMAL' || column.type === 'NUMERIC') {
    if (!/^-?(0|[1-9]\d*)(\.\d+)?$/.test(value)) return fail();
    const [whole = '', fraction = ''] = value.replace(/^-/, '').split('.');
    if (
      fraction.length !== column.scale ||
      (whole === '0' ? 0 : whole.length) > column.size - column.scale
    )
      return fail();
  } else if (column.type === 'DATE' || column.type === 'TIME' || column.type === 'TIMESTAMP') {
    if (!isSqlTemporalValue(column.type, value)) return fail();
  } else if (column.type === 'BOOLEAN' && value !== 'true' && value !== 'false') return fail();
  return value;
}
function wireValue(column: DataColumn, value: SQLOutputValue): string | null {
  if (value === null) return null;
  if (isBinary(column) && value instanceof Uint8Array) return Buffer.from(value).toString('base64');
  if (isInteger(column) && typeof value === 'bigint') return value.toString();
  if (isFloat(column) && typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (!isBinary(column) && !isInteger(column) && !isFloat(column) && typeof value === 'string')
    return value;
  throw new StorageError(column.name + ': 保存後のデータ型が一致しません。', 500);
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
        column.type !== legacyDeclaredType(field.dataType) ||
        (field.nullable !== null && field.nullable !== column.nullable) ||
        ((['CHAR', 'VARCHAR', 'DECIMAL', 'NUMERIC'].includes(column.type) ||
          column.type.endsWith('FOR BIT DATA')) &&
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
      row.forEach((value, index) => {
        const column = table.columns[index]!;
        if (
          value !== null &&
          !isBinary(column) &&
          (value.includes('\0') || Buffer.from(value).toString('utf8') !== value)
        )
          invalid(
            table.name + '.' + column.name + ': SQLiteの実行用文字列として損失なく保存できません。',
          );
        sqlValue(column, value);
      });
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
  typed: boolean,
): Pick<LegacyDataReport, 'references' | 'unverifiedReferences'> {
  const document = bundle.documents.find((item) => item.sha256 === definitionHash)!;
  const byName = new Map(tables.map((table) => [table.name, table]));
  const unverifiedReferences: string[] = [];
  const references = document.tables.flatMap((from) =>
    from.references.flatMap((ref) => {
      const target = document.tables.find((item) => item.id === ref.targetTable);
      const local = ref.fields
        .split(';')
        .filter(Boolean)
        .map((id) => (id.startsWith(from.id + '.') ? id.slice(from.id.length + 1) : id));
      const keys = ref.targetFields
        ? ref.targetFields.split(';')
        : (target?.keys.find((key) => key.type === 'PK')?.fields ?? []);
      const source = byName.get(from.id);
      const destination = target && byName.get(target.id);
      const name =
        from.name + ' → ' + (target?.name ?? ref.targetTable) + ' (' + local.join(', ') + ')';
      const fromSlots = local.map(
        (id) => source?.columns.findIndex((col) => col.name === id) ?? -1,
      );
      const toSlots = keys.map(
        (id) => destination?.columns.findIndex((col) => col.name === id) ?? -1,
      );
      if (
        !source ||
        !destination ||
        !keys.length ||
        local.length !== keys.length ||
        [...fromSlots, ...toSlots].includes(-1)
      ) {
        if (typed && source) unverifiedReferences.push(name + ': 比較できる転送列がありません。');
        return [];
      }
      if (typed) {
        const domains = fromSlots.map((slot) => legacyKeyDomain(source.columns[slot]!));
        if (
          domains.some(
            (domain, i) => !domain || domain !== legacyKeyDomain(destination.columns[toSlots[i]!]!),
          )
        ) {
          unverifiedReferences.push(name + ': キーの型の組み合わせは未対応です。');
          return [];
        }
        const signature = (table: DataTable, slots: number[], row: DataTable['rows'][number]) => {
          if (slots.some((slot) => row[slot] === null)) return undefined;
          return JSON.stringify(
            slots.map((slot) => legacyKeyPart(table.columns[slot]!, row[slot]!)),
          );
        };
        const targets = new Set(
          destination.rows.map((row) => signature(destination, toSlots, row)),
        );
        let missing = 0;
        for (const row of source.rows) {
          const key = signature(source, fromSlots, row);
          if (key !== undefined && !targets.has(key)) missing++;
        }
        return [{ name, missing }];
      }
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
  return { references, ...(unverifiedReferences.length ? { unverifiedReferences } : {}) };
}
export function importData(
  db: DatabaseSync,
  bundle: LegacyBundle,
  input: LegacyDataInput,
  comparison: 'typed-v1' | 'historic' = 'typed-v1',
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
  const boundTables = legacyBoundTables(data);
  const extraColumns = checkTables(boundTables, bundle, data.source.definitionSha256);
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
    for (const [index, table] of boundTables.entries()) {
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
      const expectedKeys = legacyKeys(table, table.rows);
      if (!expectedKeys)
        invalid(table.name + ': 主キーの重複またはNULLがあります。取り込みを取り消しました。');
      const stored = readRows(db, table);
      const expectedRows = table.columns.some(isFloat)
        ? table.rows.map((row) =>
            row.map((value, i) =>
              value !== null && isFloat(table.columns[i]!)
                ? String(legacyFloatValue(table.columns[i]!, value))
                : value,
            ),
          )
        : table.rows;
      const contentSha256 = contentHash(expectedRows);
      if (
        stored.length !== table.rows.length ||
        contentHash(stored) !== contentSha256 ||
        JSON.stringify(legacyKeys(table, stored)) !== JSON.stringify(expectedKeys)
      )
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
    let assets: LegacyDataReport['assets'];
    if (data.assets?.length) {
      const current = readAssets(db);
      const incoming = data.assets.map((asset) => validateAsset(asset).asset);
      const names = new Set(incoming.map((asset) => asset.path.normalize('NFC').toLowerCase()));
      if (current.assets.some((asset) => names.has(asset.path.normalize('NFC').toLowerCase())))
        invalid('同じパスの添付ファイルが既にあります。');
      replaceAssets(db, current.revision, [...current.assets, ...incoming]);
      const stored = readAssets(db);
      for (const asset of incoming)
        if (stored.assets.find((entry) => entry.path === asset.path)?.base64 !== asset.base64)
          throw new StorageError('添付ファイルの保存後の値が一致しません。', 500);
      assets = assetInventoryOf(stored)
        .assets.filter((entry) => names.has(entry.path.normalize('NFC').toLowerCase()))
        .map(({ path, size, sha256 }) => ({ path, size, sha256 }));
    }
    const report: LegacyDataReport = {
      importedAt: new Date().toISOString(),
      fileSha256,
      source: data.source,
      verified: true,
      tables,
      ...(data.bindings?.length ? { bindings: data.bindings } : {}),
      ...(comparison === 'typed-v1' ? { referenceComparison: comparison } : {}),
      ...checkReferences(
        db,
        boundTables,
        bundle,
        data.source.definitionSha256,
        comparison === 'typed-v1',
      ),
      ...(assets ? { assets } : {}),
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
