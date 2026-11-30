import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { nativeBinaryType, primaryKey, type ModelTable, type MaintenanceBrowse } from '@xtea/model';
import { applicationSqlValue } from './application-physical-values';
import { hasTable, physicalTable, quoteIdentifier as q } from './application-store';
import { StorageError } from './errors';
import { excelWorkbook, type ExcelCell } from './excel-workbook';
import {
  decodeExchange,
  encodeExchange,
  exchangeCharset,
  exchangeCellLimit,
  exchangeColumnLimit,
  exchangeLimit,
  exchangeRowLimit,
  readMaintenanceTSV,
  readRawMaintenanceTSV,
  writeMaintenanceTSV,
  writeRawMaintenanceTSV,
} from './exchange-text';
import { calendarDate, excelDateSerial, openExchangeWorkbook } from './exchange-xlsx';
import { transaction } from './sqlite';
import { maintenanceExportRows } from './table-maintenance';

export type MaintenanceOptions = {
  document: string;
  table: string;
  format: 'tsv' | 'xlsx';
  charset: string;
  dialect?: 'quoted' | 'raw';
  headings?: 'id' | 'name';
  fields?: string[];
};
const fail = (message: string) => new StorageError(message, 422);
const integers = ['SMALLINT', 'INTEGER', 'BIGINT'];
const decimals = ['DECIMAL', 'NUMERIC'];
const floats = ['REAL', 'FLOAT', 'DOUBLE', 'DOUBLE PRECISION'];
function resolveTable(db: DatabaseSync, options: MaintenanceOptions) {
  const physical = physicalTable(db, options.document, options.table);
  const stored = db
    .prepare('SELECT definition FROM xtea_table_bindings WHERE document=? AND table_id=?')
    .get(options.document, options.table);
  const table = JSON.parse(String(stored!.definition)) as ModelTable;
  const key = primaryKey(table);
  const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
  const columns = db.prepare('SELECT name, pk, hidden FROM pragma_table_xinfo(?)').all(physical);
  const fields = table.fields.filter(
    (f) =>
      !f.virtual &&
      f.id !== counter &&
      !nativeBinaryType(f.type) &&
      !f.type.endsWith('FOR BIT DATA'),
  );
  const actualKey = columns
    .filter((c) => Number(c.pk) > 0)
    .sort((a, b) => Number(a.pk) - Number(b.pk))
    .map((c) => c.name);
  if (
    !hasTable(db, physical) ||
    !key.length ||
    JSON.stringify(key) !== JSON.stringify(actualKey) ||
    key.some((id) => !fields.some((f) => f.id === id)) ||
    fields.some((f) => !columns.some((c) => c.name === f.id && c.hidden === 0)) ||
    fields.length > exchangeColumnLimit
  )
    throw fail('データ保守には定義と一致する主キー付きの実テーブルが必要です。');
  return {
    physical: q(physical),
    table,
    key,
    fields,
    counter: columns.some((c) => c.name === counter && c.hidden === 0) ? counter : null,
  };
}
function exportCell(type: string, value: string | null): ExcelCell {
  if (value === null) return { value };
  if (type === 'DATE' && value >= '1900-01-01')
    return { value: excelDateSerial(value), format: 'yyyy-mm-dd' };
  if (type === 'BOOLEAN') return { value: value === 'true' };
  if (integers.includes(type) && /^-?\d{1,15}$/.test(value))
    return { value: Number(value), format: '0' };
  return { value };
}
export function exportMaintenance(
  db: DatabaseSync,
  options: MaintenanceOptions,
  selection?: Omit<MaintenanceBrowse, 'offset'>,
) {
  return transaction(db, () => encodeMaintenance(db, options, selection), 'DEFERRED');
}
function encodeMaintenance(
  db: DatabaseSync,
  options: MaintenanceOptions,
  selection?: Omit<MaintenanceBrowse, 'offset'>,
) {
  const { fields: available, key, physical, table } = resolveTable(db, options);
  const requested = options.fields;
  if (
    requested &&
    (!selection || !requested.length || new Set(requested).size !== requested.length)
  )
    throw fail('選択した出力項目を一意に指定してください。');
  const fields =
    requested?.map((id) => {
      const field = available.find((f) => f.id === id);
      if (!field) throw fail('出力できない項目です: ' + id);
      return field;
    }) ?? available;
  const ids = fields.map((f) => f.id);
  const selected = () => {
    if (selection) return maintenanceExportRows(db, selection, ids, exchangeRowLimit);
    const query = db.prepare(
      `SELECT ${ids.map(q).join(',')} FROM ${physical} ORDER BY ${key.map(q).join(',')} LIMIT ${exchangeRowLimit}`,
    );
    query.setReadBigInts(true);
    return query.iterate();
  };
  const rows: (string | null)[][] = [
    fields.map((f) => (options.headings === 'name' ? f.name || f.id : f.id)),
  ];
  let size = 0,
    cells = fields.length;
  // The shared XML reader caps each part at 100,000 nodes. The XLSX
  // writer uses at most four nodes per output cell, including the row.
  const maxCells = options.format === 'xlsx' ? 24_000 : exchangeCellLimit;
  for (const record of selected()) {
    const row = fields.map((f) => {
      const v = record[f.id];
      if (v === undefined || ArrayBuffer.isView(v))
        throw fail('実データと対応する項目型が一致しません: ' + f.id);
      const value = v === null ? null : String(v);
      // Fail closed on schema drift or invalid stored data; do not encode e.g.
      // an invalid BOOLEAN as false or silently round a SQLite numeric value.
      if (applicationSqlValue(f, value) !== v) throw fail('保存値と項目型が一致しません: ' + f.id);
      return value;
    });
    size += row.reduce((n, v) => n + Buffer.byteLength(v ?? '') + 1, 0);
    cells += row.length;
    if (rows.length >= exchangeRowLimit || size > exchangeLimit || cells > maxCells)
      throw fail('出力の行数・セル数またはサイズ上限です。');
    rows.push(row);
  }
  const bytes =
    options.format === 'tsv'
      ? encodeExchange(
          options.dialect === 'raw' ? writeRawMaintenanceTSV(rows) : writeMaintenanceTSV(rows),
          exchangeCharset(options.charset),
        )
      : excelWorkbook({
          name: table.id,
          widths: fields.map(() => 120),
          rows: rows.map((row, i) =>
            row.map((value, j) =>
              i === 0 ? { value, heading: true } : exportCell(fields[j]!.type, value),
            ),
          ),
        });
  if (bytes.length > exchangeLimit) throw fail('出力は8MiB以内です。');
  return bytes;
}
function normalization(
  field: ModelTable['fields'][number],
  value: string | null,
  nativeBlank: boolean,
): SQLInputValue {
  let v = value;
  if (
    nativeBlank &&
    v === '' &&
    ['DATE', 'TIME', 'TIMESTAMP', 'TIMETZ', 'TIMESTAMPTZ'].includes(field.type)
  )
    v = null;
  if (nativeBlank && v === '' && [...integers, ...decimals, ...floats].includes(field.type))
    v = '0';
  if (v !== null) {
    if (field.type === 'CHAR') v = v.padEnd(field.size, ' ');
    if (field.type === 'DATE' && v) v = calendarDate(v);
    if (
      integers.includes(field.type) ||
      decimals.includes(field.type) ||
      floats.includes(field.type)
    ) {
      v = v.trim();
      if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(v)) v = v.replaceAll(',', '');
      if (integers.includes(field.type) && /^[+-]?\d{1,40}$/.test(v)) v = String(BigInt(v));
      if (decimals.includes(field.type) && /^[+-]?\d+(?:\.\d+)?$/.test(v)) {
        const [whole, fraction = ''] = v.replace(/^[+-]/, '').split('.');
        const absolute =
          whole!.replace(/^0+(?=\d)/, '') +
          (field.scale ? '.' + fraction.padEnd(field.scale, '0') : '');
        if (fraction.length <= field.scale) v = (v.startsWith('-') ? '-' : '') + absolute;
      }
    }
  }
  return applicationSqlValue(field, v);
}
function inputRows(options: MaintenanceOptions, bytes: Uint8Array) {
  if (options.format === 'tsv') {
    const text = decodeExchange(bytes, exchangeCharset(options.charset));
    return options.dialect === 'raw' ? readRawMaintenanceTSV(text) : readMaintenanceTSV(text);
  }
  const book = openExchangeWorkbook(bytes);
  if (book.count !== 1) throw fail('インポートするXLSXにはシートが1つ必要です。');
  return book.rows(0).map((row, i) =>
    row.map((cell) => {
      if (cell?.kind === 'date' && cell.hasTime)
        throw fail(`${i + 1}行: 時刻を含むExcel日付は取り込めません。`);
      return cell?.kind === 'boolean'
        ? cell.value === '1'
          ? 'true'
          : 'false'
        : (cell?.value ?? null);
    }),
  );
}
export function importMaintenance(
  db: DatabaseSync,
  options: MaintenanceOptions,
  bytes: Uint8Array,
  signal?: AbortSignal,
) {
  const abort = () => {
    if (signal?.aborted) throw new StorageError('取り込みを取り消しました。', 409);
  };
  abort();
  const rows = inputRows(options, bytes),
    heading = rows.shift();
  if (!heading?.length || !rows.length || (rows.length + 1) * heading.length > exchangeCellLimit)
    throw fail('フィールド見出しとデータが必要です（上限5万セル）。');
  abort();
  return transaction(db, () => {
    const { fields, key, counter, physical } = resolveTable(db, options);
    if (new Set(heading).size !== heading.length) throw fail('見出しが重複しています。');
    const seen = new Set<string>();
    const mapped = heading.map((name, i) => {
      if (name === counter) return undefined;
      const exact = fields.find((f) => f.id === name);
      const named = exact ? [exact] : fields.filter((f) => f.name === name);
      if (!named.length && i === 0 && /^(?:no\.?|#|番号)$/i.test(name ?? '')) return undefined;
      if (named.length !== 1 || seen.has(named[0]!.id))
        throw fail('未知・重複または一意でないフィールド見出しです: ' + (name ?? 'NULL'));
      seen.add(named[0]!.id);
      return named[0];
    });
    if (key.some((id) => !seen.has(id))) throw fail('すべての主キーフィールドを指定してください。');
    const columns = mapped.flatMap((f, i) => (f ? [{ f, i }] : []));
    const indexes = key.map((id) => columns.findIndex(({ f }) => f.id === id));
    const updateColumns = columns.filter(({ f }) => !key.includes(f.id));
    const updates = updateColumns.map(({ f }) => `${q(f.id)}=?`);
    if (updates.length && counter) updates.push(`${q(counter)}=${q(counter)}+1`);
    const where = key.map((id) => `${q(id)}=?`).join(' AND ');
    const keys = key.map(q).join(',');
    const find = db.prepare(`SELECT ${keys} FROM ${physical} WHERE ${where}`);
    find.setReadBigInts(true);
    const update = updates.length
      ? db.prepare(`UPDATE ${physical} SET ${updates.join(',')} WHERE ${where}`)
      : null;
    const legacyRaw = options.format === 'tsv' && options.dialect === 'raw';
    // Editor.java:45129–45184 supplies basic-type empty values on INSERT,
    // but leaves omitted fields alone on UPDATE. Quoted TSV/XLSX keep SQL defaults.
    const omitted = legacyRaw ? fields.filter((f) => !seen.has(f.id)) : [];
    const insertion = [...columns.map(({ f }) => f), ...omitted];
    const insert = db.prepare(
      `INSERT OR ABORT INTO ${physical} (${insertion.map((f) => q(f.id)).join(',')}) VALUES (${insertion.map(() => '?').join(',')}) RETURNING ${keys}`,
    );
    insert.setReadBigInts(true);
    const byId = new Map(columns.map(({ f }, i) => [f.id, i]));
    const seenKeys = new Set<string>();
    let changed = 0;
    rows.forEach((row, r) => {
      abort();
      if (
        row.length !== heading.length &&
        (options.format !== 'xlsx' || row.length > heading.length || !row.length)
      )
        throw fail(`${r + 2}行: 見出しと列数が一致しません。`);
      try {
        const values = columns.map(({ f, i }) =>
          normalization(f, row[i] ?? null, options.format === 'tsv'),
        );
        const pk = indexes.map((i) => {
          const value = values[i];
          if (value == null) throw fail('主キーにNULLを使えません。');
          return value;
        });
        const existing = find.get(...pk);
        const stored =
          existing ?? insert.get(...values, ...omitted.map((f) => normalization(f, '', true)));
        if (!stored) throw fail('データベースが追加を拒否しました。');
        const identity = JSON.stringify(key.map((id) => String(stored[id])));
        if (!legacyRaw && seenKeys.has(identity)) throw fail('入力内で主キーが重複しています。');
        seenKeys.add(identity);
        if (!existing) changed++;
        else if (update) {
          const count = update.run(
            ...updateColumns.map(({ f }) => values[byId.get(f.id)!]!),
            ...pk,
          ).changes;
          if (Number(count) !== 1) throw fail('データベースが更新を拒否しました。');
          changed++;
        }
      } catch (error) {
        if (error instanceof StorageError) throw fail(`${r + 2}行: ${error.message}`);
        if (
          typeof error === 'object' &&
          error &&
          'errcode' in error &&
          (Number(error.errcode) & 255) === 19
        )
          throw fail(`${r + 2}行: データベース制約に違反しています。`);
        throw error;
      }
    });
    abort();
    return { rows: rows.length, changed };
  });
}
