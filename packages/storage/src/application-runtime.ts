import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import {
  primaryKey,
  sourceField,
  detailKeyMapping,
  type AppRecord,
  type AppPage,
  type ModelDocument,
  type ModelTable,
  type ModelFunction,
  type ModelDetail,
  type RecordValues,
  type RecordWrite,
  type AggregateWrite,
  type AppAggregate,
} from '@xtea/model';
import { activeApplication, physicalTable, quoteIdentifier as quote } from './application-store';
import { evaluateRules } from './application-rules';
import { StorageError } from './errors';
import { transaction } from './sqlite';
import { sqlValue } from './legacy-data';

function fail(message: string, field?: string): never {
  throw new StorageError(message, 422, field);
}
function context(db: DatabaseSync, functionId: string) {
  const active = activeApplication(db);
  const fn = active.document.functions.find((item) => item.id === functionId);
  if (!fn) throw new StorageError('機能が見つかりません。', 404);
  const table = active.document.tables.find((item) => item.id === fn.table);
  if (!table) fail('使用するテーブルが見つかりません。');
  if (!['XF100', 'XF200', 'XF300', 'XF310'].includes(fn.type))
    fail('この機能タイプはまだ汎用実行に対応していません: ' + fn.type);
  if (fn.attributes.FixedWhere || table.attributes.ActiveWhere || table.attributes.RangeKey)
    fail('この機能の固定検索条件・範囲キーはまだ実行できません。');
  if (
    fn.fields
      .concat(fn.type === 'XF310' ? [] : fn.columns, fn.filters)
      .some((field) => !sourceField(active.document, table, field.source))
  )
    fail('この機能に存在しない項目が指定されています。設計を確認してください。');
  return { ...active, fn, table };
}
function wire(value: SQLOutputValue | undefined, trim = false): string | null {
  return value == null
    ? null
    : value instanceof Uint8Array
      ? Buffer.from(value).toString('base64')
      : trim
        ? String(value).trimEnd()
        : String(value);
}
function normalized(table: ModelTable, values: RecordValues): RecordValues {
  const result: RecordValues = {};
  for (const key of Object.keys(values))
    if (!table.fields.some((field) => field.id === key)) fail('定義にない項目です: ' + key);
  for (const field of table.fields.filter((field) => !field.virtual)) {
    let value = values[field.id] ?? null;
    if (
      value !== null &&
      ['DECIMAL', 'NUMERIC'].includes(field.type) &&
      /^-?\d+(\.\d+)?$/.test(value)
    ) {
      const [whole, fraction = ''] = value.split('.');
      if (fraction.length <= field.scale)
        value = whole + (field.scale ? '.' + fraction.padEnd(field.scale, '0') : '');
    }
    if (
      value !== null &&
      ['SMALLINT', 'INTEGER', 'BIGINT'].includes(field.type) &&
      field.size > 0 &&
      value.replace(/^-/, '').length > field.size
    )
      fail(field.name + ': 入力桁数を超えています。', field.id);
    if (
      (!field.nullable || primaryKey(table).includes(field.id)) &&
      (value === null || !value.trim())
    )
      fail(field.name + 'を入力してください。', field.id);
    if (value !== null && (Buffer.from(value).toString('utf8') !== value || value.includes('\0')))
      fail(field.name + ': 文字を確認してください。', field.id);
    try {
      const padded = value !== null && field.type === 'CHAR' ? value.padEnd(field.size) : value;
      sqlValue(
        {
          name: field.id,
          type: field.type as Parameters<typeof sqlValue>[0]['type'],
          size: field.size,
          scale: field.scale,
          nullable: field.nullable,
        },
        padded,
      );
      result[field.id] = padded;
    } catch (error) {
      if (error instanceof StorageError) fail(field.name + ': ' + error.message, field.id);
      throw error;
    }
  }
  return result;
}
function boundValue(table: ModelTable, fieldId: string, value: string | null): SQLInputValue {
  const field = table.fields.find((field) => field.id === fieldId);
  if (!field || field.virtual) fail('物理項目がありません: ' + fieldId);
  return sqlValue(
    {
      name: field.id,
      type: field.type as Parameters<typeof sqlValue>[0]['type'],
      size: field.size,
      scale: field.scale,
      nullable: field.nullable,
    },
    value !== null && field.type === 'CHAR' ? value.padEnd(field.size) : value,
  );
}
function keyCondition(table: ModelTable, key: RecordValues) {
  const keys = primaryKey(table);
  if (Object.keys(key).length !== keys.length || keys.some((id) => key[id] == null))
    fail('レコードのキーを確認してください。');
  return {
    sql: keys.map((id) => quote(id) + ' = ?').join(' AND '),
    params: keys.map((id) => boundValue(table, id, key[id]!)),
  };
}
function revision(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  row: Record<string, SQLOutputValue>,
): string {
  const key = JSON.stringify(
    primaryKey(table).map((id) =>
      wire(row[id], table.fields.find((field) => field.id === id)?.type === 'CHAR'),
    ),
  );
  const token =
    db
      .prepare(
        'SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?',
      )
      .get(document.id, table.id, key)?.token ?? '';
  return createHash('sha256')
    .update(JSON.stringify([Object.entries(row).map(([key, value]) => [key, wire(value)]), token]))
    .digest('hex');
}
function record(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  row: Record<string, SQLOutputValue>,
): AppRecord {
  const values = Object.fromEntries(
    table.fields.map((field) => [field.id, wire(row[field.id], field.type === 'CHAR')]),
  );
  return {
    key: Object.fromEntries(primaryKey(table).map((id) => [id, values[id]!])),
    revision: revision(db, document, table, row),
    values,
  };
}
function rawRecord(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  key: RecordValues,
) {
  const condition = keyCondition(table, key);
  const statement = db.prepare(
    'SELECT * FROM ' + quote(physicalTable(db, document.id, table.id)) + ' WHERE ' + condition.sql,
  );
  statement.setReadBigInts(true);
  const row = statement.get(...condition.params);
  if (!row) throw new StorageError('レコードが見つかりません。', 404);
  return row;
}
function references(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  values: RecordValues,
  fn?: ModelFunction,
  ambient: RecordValues = {},
  event = 'AR',
  previous?: RecordValues,
  scopeWrites?: RecordValues,
): RecordValues {
  const result: RecordValues = {
    ...ambient,
    ...Object.fromEntries(
      Object.entries(values).map(([key, value]) => [table.id + '.' + key, value]),
    ),
  };
  const run = (phase: string) => {
    if (!fn) return;
    const input = Object.fromEntries(
      table.fields.map((field) => [field.id, result[table.id + '.' + field.id] ?? null]),
    );
    const output = evaluateRules(
      db,
      document,
      table,
      fn,
      input,
      event,
      phase,
      previous,
      result,
      scopeWrites,
    );
    for (const [key, value] of Object.entries(output)) result[table.id + '.' + key] = value;
  };
  for (const reference of table.references) {
    const target = document.tables.find((item) => item.id === reference.target);
    for (const field of target?.fields ?? [])
      result[(reference.alias || reference.target) + '.' + field.id] = null;
  }
  run('BR()');
  for (const reference of table.references) {
    const target = document.tables.find((item) => item.id === reference.target);
    if (!target) fail('参照先が見つかりません: ' + reference.target);
    const keys = reference.targetFields.length ? reference.targetFields : primaryKey(target);
    if (keys.length !== reference.fields.length || !keys.length)
      fail('結合キーの対応を確認してください。');
    run('BR(' + (reference.alias || reference.target) + ')');
    const params = reference.fields.map((id, index) => {
      const value = result[id.includes('.') ? id : table.id + '.' + id] ?? null;
      return value === null ? null : boundValue(target, keys[index]!, value);
    });
    if (params.every((value) => value === null || value === '')) continue;
    const statement = db.prepare(
      'SELECT * FROM ' +
        quote(physicalTable(db, document.id, target.id)) +
        ' WHERE ' +
        keys.map((id) => quote(id) + ' = ?').join(' AND '),
    );
    statement.setReadBigInts(true);
    const row = statement.get(...params);
    for (const field of target.fields)
      result[(reference.alias || reference.target) + '.' + field.id] = row
        ? wire(row[field.id], field.type === 'CHAR')
        : null;
    if (row) run('AR(' + (reference.alias || reference.target) + ')');
  }
  run('AR()');
  run('');
  return result;
}
export function applicationList(
  db: DatabaseSync,
  functionId: string,
  query: { search?: string; offset?: number; sort?: string; direction?: 'asc' | 'desc' },
): AppPage {
  const { document, fn, table } = context(db, functionId);
  return listRecords(
    db,
    document,
    table,
    fn,
    query,
    undefined,
    undefined,
    ['XF300', 'XF310'].includes(fn.type),
  );
}
function listRecords(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  query: { search?: string; offset?: number; sort?: string; direction?: 'asc' | 'desc' },
  condition?: { sql: string; params: SQLInputValue[] },
  ambient?: RecordValues,
  preview = false,
  limit = 50,
): AppPage {
  const fields = table.fields.filter((field) => !field.virtual);
  const searchFields = fn.filters.length
    ? fn.filters
        .map((filter) => sourceField(document, table, filter.source))
        .filter((value) => value?.table.id === table.id)
        .map((value) => value!.field)
    : fields;
  if (fn.filters.some((filter) => !/^(SCAN|CAPTION\([^)]*\)|,|\s)*$/.test(filter.options)))
    fail('未対応の検索オプションがあるため実行できません。');
  const search = query.search ?? '';
  if (search && fn.filters.length && !searchFields.length)
    fail('参照先を使った検索条件はまだ実行できません。');
  const searchCondition =
    search && searchFields.length
      ? searchFields
          .map((field) => 'instr(lower(CAST(' + quote(field.id) + ' AS TEXT)), lower(?)) > 0')
          .join(' OR ')
      : '';
  const parts = [condition?.sql, searchCondition].filter(Boolean);
  const where = parts.length ? ' WHERE ' + parts.map((part) => '(' + part + ')').join(' AND ') : '';
  const params: SQLInputValue[] = [
    ...(condition?.params ?? []),
    ...(search && searchFields.length ? searchFields.map(() => search) : []),
  ];
  const sort = query.sort ? sourceField(document, table, query.sort) : undefined;
  if (query.sort && (!sort || sort.table.id !== table.id)) fail('並べ替え項目を確認してください。');
  const ordering = sort
    ? [quote(sort.field.id) + (query.direction === 'desc' ? ' DESC' : ' ASC')]
    : fn.attributes.OrderBy
      ? fn.attributes.OrderBy.split(';')
          .filter(Boolean)
          .map((entry) => {
            const match = /^(.*?)(?:\((A|D)\)|\s+(ASC|DESC))?$/.exec(entry.trim())!;
            const resolved = sourceField(document, table, match[1]!);
            if (!resolved || resolved.table.id !== table.id)
              fail('定義の並べ替え項目は未対応です: ' + entry);
            return (
              quote(resolved.field.id) +
              (match[2] === 'D' || match[3] === 'DESC' ? ' DESC' : ' ASC')
            );
          })
      : [];
  ordering.push(...primaryKey(table).map(quote));
  const physical = quote(physicalTable(db, document.id, table.id));
  const total = Number(
    db.prepare('SELECT COUNT(*) AS n FROM ' + physical + where).get(...params)!.n,
  );
  if (limit === 1000 && total > limit)
    fail('一括編集は1000行までです。明細を省略せず、処理を中止しました。');
  const statement = db.prepare(
    'SELECT * FROM ' + physical + where + ' ORDER BY ' + ordering.join(', ') + ' LIMIT ? OFFSET ?',
  );
  statement.setReadBigInts(true);
  const records = statement.all(...params, limit, query.offset ?? 0).map((row) => {
    const item = record(db, document, table, row);
    return {
      ...item,
      values: preview
        ? references(db, document, table, item.values)
        : readValues(db, document, table, fn, item.values, ambient),
    };
  });
  return { records, total, offset: query.offset ?? 0, limit };
}
export function applicationRecord(db: DatabaseSync, functionId: string, key: RecordValues) {
  const { document, table, fn } = context(db, functionId);
  if (['XF300', 'XF310'].includes(fn.type)) return loadHeader(db, document, table, fn, key);
  const item = record(db, document, table, rawRecord(db, document, table, key));
  return { ...item, values: readValues(db, document, table, fn, item.values) };
}
function readValues(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  fn: ReturnType<typeof context>['fn'],
  input: RecordValues,
  ambient?: RecordValues,
) {
  const phases = [
    '',
    'BR()',
    'AR()',
    ...table.references.flatMap((ref) => [
      'BR(' + (ref.alias || ref.target) + ')',
      'AR(' + (ref.alias || ref.target) + ')',
    ]),
  ];
  for (const script of [...table.scripts, ...fn.scripts])
    if (script.event.split(';').includes('AR') && !phases.includes(script.phase))
      fail('読取ルールの実行段階は未対応です: ' + script.phase);
  return references(db, document, table, input, fn, ambient);
}
function loadHeader(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  key: RecordValues,
) {
  const keys = fn.headerKeys.length ? fn.headerKeys : primaryKey(table);
  if (Object.keys(key).length !== keys.length || keys.some((field) => key[field] == null))
    fail('見出しのキーを入力してください。');
  const prepared = evaluateRules(db, document, table, fn, key, 'BR', '');
  const statement = db.prepare(
    'SELECT * FROM ' +
      quote(physicalTable(db, document.id, table.id)) +
      ' WHERE ' +
      keys.map((field) => quote(field) + ' = ?').join(' AND ') +
      ' LIMIT 2',
  );
  statement.setReadBigInts(true);
  const rows = statement.all(
    ...keys.map((field) => boundValue(table, field, prepared[field] ?? null)),
  );
  if (!rows.length) throw new StorageError('見出しレコードが見つかりません。', 404);
  if (rows.length > 1) fail('見出しキーでレコードを一意に選択できません。');
  const item = record(db, document, table, rows[0]!);
  return { ...item, values: readValues(db, document, table, fn, item.values) };
}
function detailContext(db: DatabaseSync, functionId: string, detailId: string) {
  const active = context(db, functionId);
  if (!['XF300', 'XF310'].includes(active.fn.type)) fail('見出し・明細機能ではありません。');
  const detail = active.fn.details.find((item) => item.id === detailId);
  const table = active.document.tables.find((item) => item.id === detail?.table);
  if (!table || !detail) throw new StorageError('明細の定義が見つかりません。', 404);
  if (detail.attributes.FixedWhere || table.attributes.ActiveWhere || table.attributes.RangeKey)
    fail('明細の固定検索条件・範囲キーはまだ実行できません。');
  if (
    [...detail.columns, ...detail.filters].some(
      (field) => !sourceField(active.document, table, field.source),
    )
  )
    fail('明細の表示項目を確認してください。');
  return { ...active, headerTable: active.table, table, detail };
}
function detailCondition(
  headerTable: ModelTable,
  table: ModelTable,
  detail: ModelDetail,
  values: RecordValues,
) {
  const mapping = detailKeyMapping(headerTable, table, detail);
  if (
    !mapping.length ||
    mapping.some((pair) => !pair.detail || values[headerTable.id + '.' + pair.header] == null)
  )
    fail('見出しと明細のキー対応を確認してください。');
  return {
    sql: mapping.map((pair) => quote(pair.detail) + ' = ?').join(' AND '),
    params: mapping.map((pair) =>
      boundValue(table, pair.detail, values[headerTable.id + '.' + pair.header]!),
    ),
  };
}
function detailFunction(fn: ModelFunction, detail: ModelDetail): ModelFunction {
  return {
    ...fn,
    table: detail.table,
    columns: detail.columns,
    fields: detail.columns,
    filters: detail.filters,
    scripts: detail.scripts,
    attributes: detail.attributes,
  };
}
export function applicationDetail(
  db: DatabaseSync,
  functionId: string,
  detailId: string,
  key: RecordValues,
  query: Parameters<typeof applicationList>[2],
) {
  return transaction(db, () => {
    const { document, fn, headerTable, table, detail } = detailContext(db, functionId, detailId);
    const header = loadHeader(db, document, headerTable, fn, key);
    const scoped = detailFunction(fn, detail);
    evaluateRules(db, document, table, scoped, {}, 'BR', '', undefined, { ...header.values });
    return listRecords(
      db,
      document,
      table,
      scoped,
      query,
      detailCondition(headerTable, table, detail, header.values),
      header.values,
    );
  });
}
function validateReferences(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  values: RecordValues,
) {
  for (const reference of table.references) {
    const target = document.tables.find((item) => item.id === reference.target)!;
    const targetKeys = reference.targetFields.length ? reference.targetFields : primaryKey(target);
    const local = reference.fields.map((id) =>
      id.includes('.') ? id.slice(id.indexOf('.') + 1) : id,
    );
    if (local.every((id) => values[id] == null || values[id] === '')) continue;
    const params = local.map((id, index) =>
      boundValue(target, targetKeys[index]!, values[id] ?? null),
    );
    if (reference.attributes.Acyclic === 'true' && target.id === table.id) {
      const visited = new Set([JSON.stringify(targetKeys.map((id) => values[id] ?? null))]);
      let next = local.map((id) => values[id] ?? null);
      while (next.every((value) => value != null && value !== '')) {
        const key = JSON.stringify(next);
        if (visited.has(key)) fail('参照関係が循環しています。', local[0]);
        visited.add(key);
        const statement = db.prepare(
          'SELECT ' +
            local.map(quote).join(',') +
            ' FROM ' +
            quote(physicalTable(db, document.id, table.id)) +
            ' WHERE ' +
            targetKeys.map((id) => quote(id) + ' = ?').join(' AND '),
        );
        statement.setReadBigInts(true);
        const row = statement.get(
          ...next.map((value, index) => boundValue(table, targetKeys[index]!, value)),
        );
        if (!row) break;
        next = local.map((id) =>
          wire(row[id], table.fields.find((field) => field.id === id)?.type === 'CHAR'),
        );
      }
    }
    if (
      !db
        .prepare(
          'SELECT 1 FROM ' +
            quote(physicalTable(db, document.id, target.id)) +
            ' WHERE ' +
            targetKeys.map((id) => quote(id) + ' = ?').join(' AND '),
        )
        .get(...params)
    )
      fail('参照先の' + target.name + 'が見つかりません。', local[0]);
  }
}
function guardDelete(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  values: RecordValues,
) {
  for (const from of document.tables)
    for (const ref of from.references.filter((ref) => ref.enforce && ref.target === table.id)) {
      const keys = ref.targetFields.length ? ref.targetFields : primaryKey(table);
      const local = ref.fields.map((id) => (id.includes('.') ? id.slice(id.indexOf('.') + 1) : id));
      const params = local.map((id, index) => boundValue(from, id, values[keys[index]!] ?? null));
      if (
        db
          .prepare(
            'SELECT 1 FROM ' +
              quote(physicalTable(db, document.id, from.id)) +
              ' WHERE ' +
              local.map((id) => quote(id) + ' = ?').join(' AND '),
          )
          .get(...params)
      )
        throw new StorageError(from.name + 'から参照されているため削除できません。', 409);
    }
}
export function writeApplicationRecord(
  db: DatabaseSync,
  functionId: string,
  operation: 'create' | 'update' | 'delete',
  input: RecordWrite,
): AppRecord | null {
  return transaction(db, () => {
    const ctx = context(db, functionId);
    if (ctx.fn.type !== 'XF200') fail('この機能は単票編集ではありません。');
    return persistWrite(db, ctx.document, prepareWrite(db, ctx, operation, input));
  });
}
type WriteContext = ReturnType<typeof context>;
type PreparedWrite = {
  table: ModelTable;
  fn: ModelFunction;
  operation: 'create' | 'update' | 'delete';
  values: RecordValues;
  before: AppRecord | null;
  event: string;
  scope: RecordValues;
  scopeWrites: RecordValues;
};
function prepareWrite(
  db: DatabaseSync,
  ctx: WriteContext,
  operation: PreparedWrite['operation'],
  input: RecordWrite,
  scope: RecordValues = {},
  links: RecordValues = {},
  summary = false,
): PreparedWrite {
  const { document, revision: definitionRevision, fn, table } = ctx;
  if (['T', 'true'].includes(table.attributes.NoUpdate ?? '')) fail('このテーブルは更新禁止です。');
  if (input.definitionRevision !== definitionRevision)
    throw new StorageError('実行中の定義が変更されています。最新の画面を開いてください。', 409);
  const before =
    operation !== 'create'
      ? record(db, document, table, rawRecord(db, document, table, input.key ?? {}))
      : null;
  if (before && input.revision !== before.revision)
    throw new StorageError(
      '別の画面でデータが変更されています。入力を保持したまま最新版を確認してください。',
      409,
    );
  let values =
    operation === 'delete' ? before!.values : { ...before?.values, ...input.values, ...links };
  if (before && primaryKey(table).some((id) => values[id] !== before.values[id]))
    fail('登録済みの主キーは変更できません。');
  for (const field of Object.keys(input.values)) {
    if (Object.hasOwn(links, field)) {
      if (
        String(boundValue(table, field, input.values[field]!)) !==
        String(boundValue(table, field, links[field]!))
      )
        fail('明細を別の見出しに移すことはできません。', field);
      continue;
    }
    const spec = fn.fields.find((item) => item.source === table.id + '.' + field);
    if (!spec || /(?:^|,)NO_EDIT(?:,|$)/.test(spec.options)) {
      if (!before || input.values[field] !== before.values[field])
        fail('この画面では変更できない項目です: ' + field, field);
    }
  }
  const event = operation === 'create' ? 'C' : operation === 'update' ? 'U' : 'D';
  for (const script of [...table.scripts, ...fn.scripts])
    if (
      script.event.split(';').some((value) => ['B' + event, 'A' + event].includes(value)) &&
      ![
        '',
        'BR()',
        'AR()',
        ...(summary ? ['AS()'] : []),
        ...table.references.flatMap((ref) => [
          'BR(' + (ref.alias || ref.target) + ')',
          'AR(' + (ref.alias || ref.target) + ')',
        ]),
      ].includes(script.phase)
    )
      fail('このイベントの実行段階は未対応です: ' + script.phase);
  for (const script of [...table.scripts, ...fn.scripts])
    if (script.event.split(';').includes('A' + event) && script.phase)
      fail('更新後ルールの実行段階は未対応です: ' + script.phase);
  const scopeWrites: RecordValues = {};
  scope = references(
    db,
    document,
    table,
    values,
    fn,
    scope,
    'B' + event,
    before?.values,
    scopeWrites,
  );
  values = Object.fromEntries(
    table.fields.map((field) => [field.id, scope[table.id + '.' + field.id] ?? null]),
  );
  if (operation !== 'delete') {
    values = { ...values, ...normalized(table, values) };
    validateReferences(db, document, table, values);
  } else guardDelete(db, document, table, values);
  const prepared = { table, fn, operation, values, before, event, scope, scopeWrites };
  assertWriteKeys(prepared, links);
  return prepared;
}
function assertWriteKeys(prepared: PreparedWrite, links: RecordValues = {}) {
  const { table, before, values } = prepared;
  if (
    before &&
    primaryKey(table).some(
      (id) =>
        String(boundValue(table, id, values[id] ?? null)) !==
        String(boundValue(table, id, before.values[id] ?? null)),
    )
  )
    fail('ルールで登録済みの主キーを変更することはできません。');
  for (const [id, value] of Object.entries(links))
    if (String(boundValue(table, id, values[id] ?? null)) !== String(boundValue(table, id, value)))
      fail('ルールで明細の所属を変更することはできません。');
}
function persistWrite(
  db: DatabaseSync,
  document: ModelDocument,
  prepared: PreparedWrite,
  deferAfter = false,
): AppRecord | null {
  const { table, fn, operation, values, before, event, scope } = prepared;
  const key = Object.fromEntries(primaryKey(table).map((id) => [id, values[id]!])) as RecordValues;
  const physical = quote(physicalTable(db, document.id, table.id));
  const fields = table.fields.filter((field) => !field.virtual);
  const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
  const counterExists =
    counter !== '*NONE' &&
    db
      .prepare('PRAGMA table_info(' + physical + ')')
      .all()
      .some((column) => column.name === counter);
  try {
    if (operation === 'create') {
      const extra = counterExists && !fields.some((field) => field.id === counter) ? [counter] : [];
      db.prepare(
        'INSERT INTO ' +
          physical +
          ' (' +
          [...fields.map((field) => field.id), ...extra].map(quote).join(', ') +
          ') VALUES (' +
          [...fields, ...extra].map(() => '?').join(', ') +
          ')',
      ).run(
        ...fields.map((field) => boundValue(table, field.id, values[field.id]!)),
        ...extra.map(() => 0),
      );
    } else {
      const condition = keyCondition(table, before!.key);
      if (operation === 'delete')
        db.prepare('DELETE FROM ' + physical + ' WHERE ' + condition.sql).run(...condition.params);
      else {
        if (counterExists) {
          const raw = rawRecord(db, document, table, before!.key);
          if (raw[counter] == null || BigInt(raw[counter] as bigint) >= 2147483647n)
            fail('更新カウンターがNULLまたは上限に達しているため更新できません。');
        }
        const updateFields = fields.filter(
          (field) => !primaryKey(table).includes(field.id) && field.id !== counter,
        );
        const assignments = updateFields.map((field) => quote(field.id) + ' = ?');
        if (counterExists) assignments.push(quote(counter) + ' = ' + quote(counter) + ' + 1');
        if (assignments.length)
          db.prepare(
            'UPDATE ' + physical + ' SET ' + assignments.join(', ') + ' WHERE ' + condition.sql,
          ).run(
            ...updateFields.map((field) => boundValue(table, field.id, values[field.id]!)),
            ...condition.params,
          );
      }
    }
  } catch (error) {
    if (error instanceof Error && /constraint/i.test(error.message))
      fail('キーの重複、必須項目、参照制約を確認してください。');
    throw error;
  }
  if (!deferAfter)
    evaluateRules(db, document, table, fn, values, 'A' + event, '', before?.values, scope);
  const keyText = JSON.stringify(
    primaryKey(table).map((id) =>
      table.fields.find((field) => field.id === id)?.type === 'CHAR'
        ? (values[id]?.trimEnd() ?? null)
        : (values[id] ?? null),
    ),
  );
  db.prepare(
    'INSERT INTO xtea_app_versions VALUES (?, ?, ?, ?) ON CONFLICT(document,table_id,record_key) DO UPDATE SET token=excluded.token',
  ).run(document.id, table.id, keyText, randomUUID());
  const after =
    operation === 'delete'
      ? null
      : record(db, document, table, rawRecord(db, document, table, key));
  db.prepare('INSERT INTO xtea_app_history VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    randomUUID(),
    document.id,
    fn.id,
    operation,
    new Date().toISOString(),
    before ? JSON.stringify(before) : null,
    after ? JSON.stringify(after) : null,
  );
  return after;
}
function aggregateContext(db: DatabaseSync, functionId: string) {
  const ctx = context(db, functionId);
  if (ctx.fn.type !== 'XF310' || ctx.fn.details.length !== 1)
    fail('一括編集にはXF310と1つの明細定義が必要です。');
  return detailContext(db, functionId, ctx.fn.details[0]!.id);
}
function localValues(table: ModelTable, qualified: RecordValues): RecordValues {
  return Object.fromEntries(
    table.fields.map((field) => [field.id, qualified[table.id + '.' + field.id] ?? null]),
  );
}
function runScopedRule(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  values: RecordValues,
  event: string,
  phase: string,
) {
  const output = evaluateRules(
    db,
    document,
    table,
    fn,
    localValues(table, values),
    event,
    phase,
    undefined,
    values,
  );
  for (const [key, value] of Object.entries(output)) values[table.id + '.' + key] = value;
}
function loadAggregate(db: DatabaseSync, functionId: string, key: RecordValues): AppAggregate {
  const { document, revision, fn, table, headerTable, detail } = aggregateContext(db, functionId);
  const header = loadHeader(db, document, headerTable, fn, key);
  runScopedRule(db, document, headerTable, fn, header.values, 'BU', 'AR()');
  const scoped = detailFunction(fn, detail);
  evaluateRules(db, document, table, scoped, {}, 'BR', '', undefined, { ...header.values });
  const rows = listRecords(
    db,
    document,
    table,
    scoped,
    {},
    detailCondition(headerTable, table, detail, header.values),
    header.values,
    false,
    1000,
  ).records;
  for (const row of rows) runScopedRule(db, document, table, scoped, row.values, 'BU', 'AR()');
  runScopedRule(db, document, headerTable, fn, header.values, 'BU', 'AS()');
  return {
    header,
    rows,
    detailId: detail.id,
    definitionRevision: revision,
    revision: createHash('sha256')
      .update(
        JSON.stringify([
          revision,
          fn.id,
          detail.id,
          header.revision,
          rows.map((row) => [row.key, row.revision]),
        ]),
      )
      .digest('hex'),
  };
}
export function applicationAggregate(db: DatabaseSync, functionId: string, key: RecordValues) {
  return transaction(db, () => loadAggregate(db, functionId, key));
}
export function writeApplicationAggregate(
  db: DatabaseSync,
  functionId: string,
  input: AggregateWrite,
) {
  return transaction(db, () => {
    const ctx = aggregateContext(db, functionId);
    const { document, revision, fn, table, headerTable, detail } = ctx;
    if (revision !== input.definitionRevision)
      throw new StorageError('実行中の定義が変更されています。最新の画面を開いてください。', 409);
    const current = loadAggregate(db, functionId, input.key);
    if (input.revision !== current.revision)
      throw new StorageError(
        '見出しまたは明細が別の画面で変更されています。入力は保持しています。最新版を確認してください。',
        409,
      );
    const header = prepareWrite(
      db,
      { ...ctx, table: headerTable },
      'update',
      {
        definitionRevision: revision,
        values: input.header,
        key: current.header.key,
        revision: current.header.revision,
      },
      {},
      {},
      true,
    );
    const mapping = detailKeyMapping(headerTable, table, detail);
    const links = Object.fromEntries(
      mapping.map((pair) => [
        pair.detail,
        current.header.values[headerTable.id + '.' + pair.header] ?? null,
      ]),
    );
    function checkHeaderLinks() {
      for (const pair of mapping)
        if (
          String(boundValue(headerTable, pair.header, header.values[pair.header] ?? null)) !==
          String(
            boundValue(
              headerTable,
              pair.header,
              current.header.values[headerTable.id + '.' + pair.header] ?? null,
            ),
          )
        )
          fail('明細と対応する見出し項目は一括編集で変更できません。');
    }
    checkHeaderLinks();
    const keyText = (key: RecordValues) =>
      JSON.stringify(primaryKey(table).map((id) => String(boundValue(table, id, key[id] ?? null))));
    const existing = new Map(current.rows.map((row) => [keyText(row.key), row]));
    const seen = new Set<string>();
    const prepared: PreparedWrite[] = [];
    for (const row of input.rows) {
      if (row.operation !== 'create') {
        const identity = keyText(row.key ?? {});
        if (!existing.has(identity)) fail('この見出しに属さない明細は更新・削除できません。');
        if (seen.has(identity)) fail('同じ明細が重複しています。');
        seen.add(identity);
      } else if (row.key || row.revision)
        fail('新しい明細に既存レコードのキー・版は指定できません。');
      const scope = {
        ...header.scope,
        ...Object.fromEntries(
          Object.entries(header.values).map(([key, value]) => [headerTable.id + '.' + key, value]),
        ),
      };
      const entry = prepareWrite(
        db,
        { ...ctx, fn: detailFunction(fn, detail) },
        row.operation,
        { ...row, definitionRevision: revision },
        scope,
        links,
        true,
      );
      prepared.push(entry);
      for (const field of headerTable.fields)
        if (Object.hasOwn(entry.scopeWrites, headerTable.id + '.' + field.id))
          header.values[field.id] = entry.scopeWrites[headerTable.id + '.' + field.id]!;
    }
    if (seen.size !== existing.size)
      fail('読み込んだ明細が不足しています。削除する行は削除として指定してください。');
    function summary(entry: PreparedWrite) {
      if (entry.operation === 'delete') return;
      entry.scope = {
        ...entry.scope,
        ...Object.fromEntries(
          Object.entries(header.values).map(([key, value]) => [headerTable.id + '.' + key, value]),
        ),
      };
      entry.values = evaluateRules(
        db,
        document,
        entry.table,
        entry.fn,
        entry.values,
        'B' + entry.event,
        'AS()',
        entry.before?.values,
        entry.scope,
        entry.scopeWrites,
      );
      if (entry !== header)
        for (const field of headerTable.fields)
          if (Object.hasOwn(entry.scopeWrites, headerTable.id + '.' + field.id))
            header.values[field.id] = entry.scopeWrites[headerTable.id + '.' + field.id]!;
    }
    summary(header);
    for (const entry of prepared) summary(entry);
    for (const entry of [header, ...prepared]) {
      assertWriteKeys(entry, entry === header ? {} : links);
      if (entry.operation !== 'delete') {
        entry.values = { ...entry.values, ...normalized(entry.table, entry.values) };
        validateReferences(db, document, entry.table, entry.values);
      }
    }
    checkHeaderLinks();
    const savedHeader = persistWrite(db, document, header, true)!;
    for (const entry of prepared.filter((item) => item.operation === 'delete'))
      persistWrite(db, document, entry);
    for (const entry of prepared.filter((item) => item.operation !== 'delete'))
      persistWrite(db, document, entry);
    evaluateRules(
      db,
      document,
      headerTable,
      fn,
      header.values,
      'AU',
      '',
      header.before?.values,
      header.scope,
    );
    return { key: savedHeader.key, updated: true as const };
  });
}
export function referenceOptions(
  db: DatabaseSync,
  functionId: string,
  referenceId: string,
  search: string,
  offset: number,
) {
  const { document, table } = context(db, functionId);
  const reference = table.references.find((item) => item.id === referenceId);
  const target = document.tables.find((item) => item.id === reference?.target);
  if (!target || !reference) throw new StorageError('参照定義がありません。', 404);
  const fields = target.fields.filter((field) => !field.virtual);
  const where = search
    ? ' WHERE ' +
      fields
        .map((field) => 'instr(lower(CAST(' + quote(field.id) + ' AS TEXT)), lower(?)) > 0')
        .join(' OR ')
    : '';
  const params = search ? fields.map(() => search) : [];
  const physical = quote(physicalTable(db, document.id, target.id));
  const statement = db.prepare(
    'SELECT * FROM ' +
      physical +
      where +
      ' ORDER BY ' +
      primaryKey(target).map(quote).join(', ') +
      ' LIMIT 50 OFFSET ?',
  );
  statement.setReadBigInts(true);
  return {
    table: target,
    reference,
    total: Number(db.prepare('SELECT COUNT(*) AS n FROM ' + physical + where).get(...params)!.n),
    records: statement.all(...params, offset).map((row) => record(db, document, target, row)),
    offset,
  };
}
