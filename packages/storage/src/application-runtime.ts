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
    const output = evaluateRules(db, document, table, fn, input, 'AR', phase, undefined, result);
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
  const statement = db.prepare(
    'SELECT * FROM ' + physical + where + ' ORDER BY ' + ordering.join(', ') + ' LIMIT 50 OFFSET ?',
  );
  statement.setReadBigInts(true);
  const records = statement.all(...params, query.offset ?? 0).map((row) => {
    const item = record(db, document, table, row);
    return {
      ...item,
      values: preview
        ? references(db, document, table, item.values)
        : readValues(db, document, table, fn, item.values, ambient),
    };
  });
  return { records, total, offset: query.offset ?? 0, limit: 50 };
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
    const { document, revision: definitionRevision, fn, table } = context(db, functionId);
    if (fn.type !== 'XF200') fail('この機能は単票編集ではありません。');
    if (['T', 'true'].includes(table.attributes.NoUpdate ?? ''))
      fail('このテーブルは更新禁止です。');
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
    let values = operation === 'delete' ? before!.values : { ...before?.values, ...input.values };
    if (before && primaryKey(table).some((id) => values[id] !== before.values[id]))
      fail('登録済みの主キーは変更できません。');
    for (const field of Object.keys(input.values)) {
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
        !['', 'BR()', 'AR()'].includes(script.phase)
      )
        fail('このイベントの実行段階は未対応です: ' + script.phase);
    for (const script of [...table.scripts, ...fn.scripts])
      if (script.event.split(';').includes('A' + event) && script.phase)
        fail('更新後ルールの実行段階は未対応です: ' + script.phase);
    values = evaluateRules(db, document, table, fn, values, 'B' + event, 'BR()', before?.values);
    values = evaluateRules(db, document, table, fn, values, 'B' + event, '', before?.values);
    if (operation !== 'delete') {
      values = normalized(table, values);
      validateReferences(db, document, table, values);
    } else guardDelete(db, document, table, values);
    values = evaluateRules(db, document, table, fn, values, 'B' + event, 'AR()', before?.values);
    if (operation !== 'delete') {
      values = normalized(table, values);
      validateReferences(db, document, table, values);
    }
    const key = Object.fromEntries(
      primaryKey(table).map((id) => [id, values[id]!]),
    ) as RecordValues;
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
        const extra =
          counterExists && !fields.some((field) => field.id === counter) ? [counter] : [];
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
          db.prepare('DELETE FROM ' + physical + ' WHERE ' + condition.sql).run(
            ...condition.params,
          );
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
    evaluateRules(db, document, table, fn, values, 'A' + event, '');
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
      functionId,
      operation,
      new Date().toISOString(),
      before ? JSON.stringify(before) : null,
      after ? JSON.stringify(after) : null,
    );
    return after;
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
