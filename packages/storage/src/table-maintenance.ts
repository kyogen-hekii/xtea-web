import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import {
  autoNumberId,
  primaryKey,
  recordInput,
  parseSqlPredicate,
  sqlTokenSpans,
  sqliteRuntimeAffinity,
  sqlTypeBinary,
  type ModelField,
  type RecordValues,
  type MaintenanceBrowse,
  type MaintenanceCommand,
  type MaintenancePlan,
  type MaintenanceTarget,
} from '@xtea/model';
import { activeApplication, physicalTable, quoteIdentifier as q } from './application-store';
import { applicationSqlValue, applicationTypeProblem } from './application-physical-values';
import { normalizeFieldValue, wire } from './application-record-values';
import { transaction } from './sqlite';
import { registerQueryFunctions } from './application-sql';
import { compileFixedWhere, FIXED_WHERE_ALIAS } from './application-fixed-where';
import { StorageError } from './errors';
import { repackMaintenanceTable } from './maintenance-compact';

const pageSize = 20;
const integer = new Set(['SMALLINT', 'INTEGER', 'BIGINT']);
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid = (message: string): never => {
  throw new StorageError(message, 422);
};
const stale = (): never => {
  throw new StorageError('保守対象が変更されました。再一覧または再確認してください。', 409);
};

export function maintenanceTables(db: DatabaseSync) {
  const { document, revision } = activeApplication(db);
  return {
    document: document.id,
    revision,
    tables: document.tables.map(({ id, name, attributes }) => ({
      id,
      name,
      readOnly: !!attributes.DB,
    })),
  };
}

type Raw = Record<string, SQLOutputValue>;
function tableContext(db: DatabaseSync, target: MaintenanceTarget) {
  const { document, revision } = activeApplication(db);
  if (document.id !== target.document || revision !== target.definitionRevision) stale();
  const table = document.tables.find((table) => table.id === target.table);
  if (!table) throw new StorageError('適用済みのテーブルが見つかりません。', 404);
  if (table.attributes.DB) invalid('サブDBの保守には対応していません。');
  const name = physicalTable(db, document.id, table.id);
  const physical = q(name);
  const kind = db
    .prepare("SELECT type, strict FROM pragma_table_list WHERE schema='main' AND name=?")
    .get(name);
  if (kind?.type !== 'table' || !kind.strict)
    invalid('保守には適用済みの通常のSTRICTテーブルが必要です。');
  const columns = db.prepare("SELECT * FROM pragma_table_xinfo(?, 'main') ORDER BY cid").all(name);
  const fields = table.fields.filter((f) => !f.virtual);
  const keys = primaryKey(table);
  const visible = fields;
  const scalar = visible.filter((f) => !sqlTypeBinary(f.type));
  const counterId = table.attributes.UpdateCounter || 'UPDCOUNTER';
  const counter = counterId !== '*NONE' ? columns.find((col) => col.name === counterId) : undefined;
  const physicalKey = columns.filter((col) => col.pk).sort((a, b) => Number(a.pk) - Number(b.pk));
  if (
    !keys.length ||
    JSON.stringify(keys) !== JSON.stringify(physicalKey.map((col) => col.name)) ||
    keys.some((id) => !scalar.some((f) => f.id === id)) ||
    fields.some(
      (f) =>
        applicationTypeProblem(f) ||
        !columns.some(
          (col) =>
            col.name === f.id &&
            col.type === sqliteRuntimeAffinity(f.type) &&
            col.hidden === 0 &&
            (!(!f.nullable || keys.includes(f.id)) || col.notnull || col.pk),
        ),
    ) ||
    (counter && (counter.type !== 'INTEGER' || counter.hidden !== 0 || keys.includes(counterId))) ||
    (counterId !== '*NONE' && !counter)
  )
    invalid('物理テーブルと定義が一致しないか、未対応のフィールドまたはキーがあります。');
  const tableId = table.id;
  const editable = visible.filter((f) => f.id !== counter?.name);
  const keyFields = keys.map((id) => visible.find((f) => f.id === id)!);
  const projection = columns.map((col) => q(String(col.name))).join(', ');
  const versions = db.prepare(
    'SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?',
  );
  const keyText = (key: RecordValues) => JSON.stringify(keys.map((id) => key[id]));
  function offer(row: Raw) {
    const values = Object.fromEntries(
      visible.map((f) => [f.id, wire(row[f.id], f.type === 'CHAR')]),
    );
    const key = Object.fromEntries(keys.map((id) => [id, values[id]!]));
    // Refuse rows introduced by outside SQL with a noncanonical key carrier.
    // Otherwise a padded CHAR/decimal key could select a different physical row.
    for (const field of keyFields) {
      const value = key[field.id];
      if (value == null || bound(field, value, true) !== row[field.id])
        invalid('一次キーが定義された型の保存形式と一致しません: ' + field.id);
    }
    const version = versions.get(document.id, tableId, keyText(key))?.token ?? '';
    return {
      values,
      key,
      revision: digest([document.id, tableId, revision, rawImage(row), version]),
    };
  }
  return {
    db,
    document,
    table,
    physical,
    name,
    keys,
    keyFields,
    columns,
    counter,
    editable,
    visible,
    projection,
    offer,
    keyText,
  };
}
type Context = ReturnType<typeof tableContext>;
const rawImage = (row: Raw) =>
  Object.entries(row).map(([field, value]) => [field, typeof value, wire(value)]);

function comparable(ctx: Context, id: string) {
  const field = ctx.visible.find((f) => f.id === id);
  if (!field || sqlTypeBinary(field.type))
    return invalid('検索・並べ替えに使用できない項目です: ' + id);
  if (['TIMETZ', 'TIMESTAMPTZ'].includes(field.type))
    invalid('タイムゾーン付き項目の検索・並べ替えには対応していません。');
  return field;
}
function bound(field: ModelField, value: string | null, key = false): SQLInputValue {
  return applicationSqlValue(field, normalizeFieldValue(field, value, key));
}
function searchable(field: ModelField, sql: string) {
  if (['DECIMAL', 'NUMERIC'].includes(field.type)) return `xtea_decimal_key(${sql})`;
  if (field.type === 'TIMESTAMP') return `xtea_timestamp_key(${sql})`;
  return sql;
}
function verifySelectionExpression(ctx: Context, value: unknown): void {
  if (!value || typeof value !== 'object') return;
  const node = value as Record<string, unknown>;
  if (
    node.query ||
    ['subquery', 'exists', 'attribute', 'aggregate', 'parameter'].includes(String(node.kind))
  )
    invalid('保守条件では副問合せ・集計・セッション属性・パラメーターを使用できません。');
  if (node.kind === 'field') comparable(ctx, String(node.field));
  Object.values(node).forEach((item) => verifySelectionExpression(ctx, item));
}
function orderByText(ctx: Context, input: string, params: SQLInputValue[]): string[] {
  const text = input.trim().replace(/^ORDER\s+BY\s+/i, '');
  try {
    const terms: ReturnType<typeof sqlTokenSpans>[] = [[]];
    let depth = 0;
    for (const token of sqlTokenSpans(text)) {
      if (token.text === '(') depth++;
      if (token.text === ')') depth--;
      if (token.text === ',' && depth === 0) terms.push([]);
      else terms.at(-1)!.push(token);
    }
    if (terms.length > 8) invalid('Order Byは8項目までです。');
    return terms.map((tokens) => {
      const direction = tokens.at(-1)?.text.toUpperCase();
      const explicit = tokens.length > 1 && (direction === 'ASC' || direction === 'DESC');
      if (explicit) tokens.pop();
      const suffix = explicit && direction === 'DESC' ? ' DESC' : ' ASC';
      const matches = (token: string, id: string) =>
        token.startsWith('"')
          ? token.slice(1, -1).replaceAll('""', '"') === id
          : token.toUpperCase() === id.toUpperCase();
      const column = tokens.at(-1)?.text ?? '';
      if (
        tokens.length === 1 ||
        (tokens.length === 3 && tokens[1]?.text === '.' && matches(tokens[0]!.text, ctx.table.id))
      ) {
        const fields = ctx.visible.filter((f) => matches(column, f.id));
        if (fields.length === 1)
          return searchable(comparable(ctx, fields[0]!.id), q(fields[0]!.id)) + suffix;
        invalid('Order Byの項目を特定できません。');
      }
      if (!tokens.length) invalid('Order Byの式を指定してください。');
      const term = text.slice(tokens[0]!.start, tokens.at(-1)!.end);
      const compiled = compileFixedWhere(ctx.db, ctx.table, '', FIXED_WHERE_ALIAS, {
        sort: { text: term, check: (node) => verifySelectionExpression(ctx, node) },
      });
      params.push(...compiled.params);
      return compiled.sql + suffix;
    });
  } catch (err) {
    if (err instanceof StorageError) throw err;
    return invalid('Order By: ' + (err instanceof Error ? err.message : String(err)));
  }
}
function selectionQuery(
  ctx: Context,
  input: Pick<MaintenanceBrowse, 'filter' | 'order' | 'whereText' | 'orderText'>,
  projection: string,
) {
  registerQueryFunctions(ctx.db);
  const params: SQLInputValue[] = [];
  const filters = input.filter.map(({ field: id, value }) => {
    const field = comparable(ctx, id);
    if (value === null) return q(id) + ' IS NULL';
    params.push(bound(field, value));
    return searchable(field, q(id)) + ' = ' + searchable(field, '?');
  });
  if (input.whereText?.trim()) {
    const text = input.whereText.trim().replace(/^WHERE\s+/i, '');
    try {
      const tree = parseSqlPredicate(text, { table: ctx.table });
      verifySelectionExpression(ctx, tree);
      const condition = compileFixedWhere(ctx.db, ctx.table, text, FIXED_WHERE_ALIAS);
      if (condition.sql) {
        filters.push(`(${condition.sql})`);
        params.push(...condition.params);
      }
    } catch (err) {
      if (err instanceof StorageError) throw err;
      invalid('Select Where: ' + (err instanceof Error ? err.message : String(err)));
    }
  }
  if (input.orderText?.trim() && input.order.length)
    invalid('Order Byと列見出しによる並べ替えを同時に指定できません。');
  const ordering = input.orderText?.trim()
    ? orderByText(ctx, input.orderText, params)
    : input.order.map(
        ({ field: id, direction }) =>
          searchable(comparable(ctx, id), q(id)) + (direction === 'desc' ? ' DESC' : ' ASC'),
      );
  // Keep a stable tie break regardless of selected direction (including numerically equal decimal spellings).
  const keyOrder = ctx.keyFields.map((field) => searchable(comparable(ctx, field.id), q(field.id)));
  const sql = `SELECT ${projection} FROM ${ctx.physical} AS ${q(FIXED_WHERE_ALIAS)} ${filters.length ? 'WHERE ' + filters.join(' AND ') : ''} ORDER BY ${[...ordering, ...keyOrder, ...ctx.keys.map(q)].join(', ')} LIMIT ? OFFSET ?`;
  const statement = ctx.db.prepare(sql);
  statement.setReadBigInts(true);
  return { statement, params };
}
export function maintenanceExportRows(
  db: DatabaseSync,
  input: Omit<MaintenanceBrowse, 'offset'>,
  fields: readonly string[],
  count: number,
) {
  const ctx = tableContext(db, input);
  for (const field of fields) {
    if (!ctx.visible.some((f) => f.id === field && !sqlTypeBinary(f.type)))
      invalid('出力できない項目です: ' + field);
  }
  const { statement, params } = selectionQuery(ctx, input, fields.map(q).join(', '));
  return statement.iterate(...params, count, 0);
}
function selection(
  ctx: Context,
  input: Parameters<typeof selectionQuery>[1],
  offset: number,
  count: number,
) {
  const { statement, params } = selectionQuery(ctx, input, ctx.projection);
  const rows: { raw: Raw; offer: ReturnType<Context['offer']> }[] = [];
  let bytes = 0;
  for (const raw of statement.iterate(...params, count, offset)) {
    for (const value of Object.values(raw)) {
      bytes +=
        typeof value === 'string'
          ? Buffer.byteLength(value)
          : value instanceof Uint8Array
            ? value.byteLength
            : 8;
      if (bytes > 2_000_000) invalid('保守範囲のデータが大きすぎます。検索条件を絞ってください。');
    }
    rows.push({ raw, offer: ctx.offer(raw) });
  }
  return rows;
}

export function maintenanceBrowse(db: DatabaseSync, input: MaintenanceBrowse) {
  return transaction(
    db,
    () => {
      const ctx = tableContext(db, input);
      const rows = selection(ctx, input, input.offset, pageSize + 1);
      const history = db
        .prepare(`SELECT at,operation,before_json,after_json FROM xtea_app_history
      WHERE document=? AND operation IN ('maintenance-create','maintenance-update','maintenance-delete','maintenance-renumber')
      AND function_id=? ORDER BY rowid DESC LIMIT 20`)
        .all(ctx.document.id, ctx.table.id)
        .map((row) => ({
          at: String(row.at),
          operation: String(row.operation),
          statements:
            (
              JSON.parse(String(row.after_json ?? row.before_json ?? '{}')) as {
                statements?: string[];
              }
            ).statements ?? [],
          before:
            row.before_json == null
              ? null
              : (JSON.parse(String(row.before_json)) as { key: RecordValues }).key,
          after:
            row.after_json == null
              ? null
              : (JSON.parse(String(row.after_json)) as { key: RecordValues }).key,
        }));
      return {
        imageFolder: ctx.document.attributes.ImageFileFolder ?? '',
        fields: ctx.visible.map((field) => {
          const { id, name, type, nullable, scale } = field;
          const input = recordInput(field, { source: id, caption: '', options: '', visible: true });
          return {
            id,
            name,
            type,
            nullable,
            scale,
            binary: sqlTypeBinary(type),
            imageRows: input.kind === 'image' ? input.rows : null,
            key: ctx.keys.includes(id),
            editable: ctx.editable.some((f) => f.id === id),
            renumberable: canRenumber(ctx, field),
            hasDefault:
              !ctx.keys.includes(id) &&
              ctx.columns.some((c) => c.name === id && c.dflt_value !== null),
          };
        }),
        omitted: ctx.table.fields.filter((f) => f.virtual).map((f) => f.id),
        rows: rows.slice(0, pageSize).map((row) => row.offer),
        more: rows.length > pageSize,
        pageSize,
        history,
      };
    },
    'DEFERRED',
  );
}

function condition(ctx: Context, key: RecordValues) {
  if (
    Object.keys(key).length !== ctx.keys.length ||
    ctx.keys.some((id) => !Object.hasOwn(key, id) || key[id] == null)
  )
    invalid('一次キーをすべて指定してください。');
  return {
    where: ctx.keys.map((id) => `${q(id)} = ?`).join(' AND '),
    params: ctx.keyFields.map((field) => bound(field, key[field.id]!, true)),
  };
}
function find(ctx: Context, key: RecordValues) {
  const { where, params } = condition(ctx, key);
  const stmt = ctx.db.prepare(`SELECT ${ctx.projection} FROM ${ctx.physical} WHERE ${where}`);
  stmt.setReadBigInts(true);
  return stmt.get(...params);
}
function requireOne(changes: number | bigint) {
  if (Number(changes) !== 1) stale();
}
function version(ctx: Context, key: RecordValues) {
  ctx.db
    .prepare(`INSERT INTO xtea_app_versions VALUES (?,?,?,?)
    ON CONFLICT(document,table_id,record_key) DO UPDATE SET token=excluded.token`)
    .run(ctx.document.id, ctx.table.id, ctx.keyText(key), randomUUID());
}
function log(
  ctx: Context,
  operation: string,
  before: RecordValues | null,
  after: RecordValues | null,
  statements: string[],
) {
  ctx.db
    .prepare('INSERT INTO xtea_app_history VALUES (?,?,?,?,?,?,?)')
    .run(
      randomUUID(),
      ctx.document.id,
      ctx.table.id,
      'maintenance-' + operation,
      new Date().toISOString(),
      before &&
        JSON.stringify({ table: ctx.table.id, key: before, ...(after ? {} : { statements }) }),
      after && JSON.stringify({ table: ctx.table.id, key: after, statements }),
    );
}
function noTriggers(ctx: Context) {
  if (
    ctx.db
      .prepare(`SELECT 1 FROM sqlite_schema WHERE type='trigger'
      AND tbl_name COLLATE NOCASE IN (?, 'xtea_app_versions', 'xtea_app_history')`)
      .get(ctx.name)
  )
    invalid('対象表または保守ログにトリガーがあるため更新できません。');
}
function noForeignKeys(ctx: Context, outbound: boolean) {
  if (
    ctx.db
      .prepare(`SELECT 1 FROM pragma_table_list AS t JOIN pragma_foreign_key_list(t.name, 'main') AS fk
    WHERE t.schema='main' AND t.type='table' AND (fk."table"=? COLLATE NOCASE OR (? AND t.name=?)) LIMIT 1`)
      .get(ctx.name, outbound ? 1 : 0, ctx.name)
  )
    invalid('関係する物理外部キーがあるため、この保守操作はできません。');
}
function nextCounter(ctx: Context, row: Raw) {
  if (!ctx.counter) return undefined;
  const old = row[String(ctx.counter.name)];
  if (typeof old !== 'bigint' || old >= 2147483647n)
    return invalid('更新カウンターがNULLまたは上限に達しています。');
  return old + 1n;
}
function canRenumber(ctx: Context, field: ModelField) {
  return (
    integer.has(field.type) &&
    ctx.editable.includes(field) &&
    !autoNumberId(field) &&
    field.attributes.NoUpdate !== 'T' &&
    ctx.document.attributes.NumberingTable !== ctx.table.id &&
    !(ctx.keys.includes(field.id) && ctx.table.attributes.DetailRowNumberAuto === 'T')
  );
}

function preview(ctx: Context, input: MaintenancePlan, applying = false) {
  const rows = selection(ctx, input, input.range.offset, input.range.count);
  if (rows.length !== input.range.count) {
    if (applying) stale();
    invalid('選択範囲が検索結果を超えています。');
  }
  const n = input.numbering;
  const field = n && ctx.editable.find((f) => f.id === n.field && canRenumber(ctx, f));
  const keyField = field && ctx.keys.includes(field.id);
  if (n && !field) invalid('再採番には自動採番や更新不可でない整数型項目を選択してください。');
  if (n) {
    noTriggers(ctx);
    noForeignKeys(ctx, true);
    if (
      ctx.document.relationships.some((r) => r.from === ctx.table.id || r.to === ctx.table.id) ||
      ctx.table.references.some((r) => r.fields.includes(n.field)) ||
      ctx.document.tables.some((table) => table.references.some((r) => r.target === ctx.table.id))
    )
      invalid('定義の関連・参照先を持つ表は再採番できません。');
    if (ctx.columns.some((c) => c.hidden !== 0)) invalid('生成列のある表は再採番できません。');
  }
  const selected = new Set(rows.map(({ offer }) => ctx.keyText(offer.key)));
  const proposed = new Set<string>();
  const entries = rows.map((row, i) => {
    const { offer } = row;
    const previous = field ? offer.values[field.id]! : null;
    const number = field && n ? String(BigInt(n.start) + BigInt(n.step) * BigInt(i)) : null;
    if (field) bound(field, number, keyField || false);
    const key = keyField && number !== null ? { ...offer.key, [field.id]: number } : offer.key;
    const id = ctx.keyText(key);
    if (previous !== number) nextCounter(ctx, row.raw);
    // Identify occupied keys by their actual PK (which can differ from the typed input's collation).
    const occupied = keyField && find(ctx, key);
    const conflict =
      proposed.has(id) || Boolean(occupied && !selected.has(ctx.keyText(ctx.offer(occupied).key)));
    proposed.add(id);
    return {
      position: input.range.offset + i + 1,
      before: offer.key,
      after: key,
      conflict,
      numbering: field ? { field: field.id, before: previous, after: number! } : null,
    };
  });
  const token = digest([
    input.document,
    input.table,
    input.definitionRevision,
    input.order,
    input.filter,
    input.whereText ?? '',
    input.orderText ?? '',
    input.range,
    n,
    rows.map((row) => row.offer.revision),
    entries,
  ]);
  return { rows, entries, token };
}

export function maintenancePreview(db: DatabaseSync, input: MaintenancePlan) {
  return transaction(
    db,
    () => {
      const { entries, token } = preview(tableContext(db, input), input);
      return { entries, token };
    },
    'DEFERRED',
  );
}

function renumber(ctx: Context, input: Extract<MaintenanceCommand, { operation: 'renumber' }>) {
  const plan = preview(ctx, input, true);
  if (input.preview !== plan.token) stale();
  if (plan.entries.some((entry) => entry.conflict)) invalid('再採番先のキーが重複しています。');
  const changed = plan.entries.flatMap((entry, i) =>
    entry.numbering?.before === entry.numbering?.after ? [] : [{ entry, raw: plan.rows[i]!.raw }],
  );
  const { field } = input.numbering;
  if (!ctx.keys.includes(field)) {
    for (const { entry, raw } of changed) {
      const { where, params } = condition(ctx, entry.before);
      const set = [`${q(field)}=?`];
      const values = [BigInt(entry.numbering!.after)];
      const counter = nextCounter(ctx, raw);
      if (counter !== undefined) {
        set.push(`${q(String(ctx.counter!.name))}=?`);
        values.push(counter);
      }
      const sql = `UPDATE OR ABORT ${ctx.physical} SET ${set.join(',')} WHERE ${where}`;
      requireOne(ctx.db.prepare(sql).run(...values, ...params).changes);
      const saved = find(ctx, entry.before);
      if (!saved || saved[field] !== values[0]) invalid('再採番後の値が確認結果と一致しません。');
      version(ctx, entry.before);
      log(ctx, input.operation, entry.before, entry.after, [sql]);
    }
    return changed.length;
  }
  // Snapshot every physical value, including omitted binary values and extensions. All
  // changed old keys are freed together, so overlaps and cycles are safe under the lock.
  for (const { entry } of changed) {
    const { where, params } = condition(ctx, entry.before);
    requireOne(ctx.db.prepare(`DELETE FROM ${ctx.physical} WHERE ${where}`).run(...params).changes);
  }
  const names = ctx.columns.map((col) => String(col.name));
  for (const { entry, raw } of changed) {
    const counter = nextCounter(ctx, raw);
    // Preview has already validated the proposed integer through the field adapter.
    const physicalValues: Raw = { ...raw, [field]: BigInt(entry.after[field]!) };
    if (counter !== undefined) physicalValues[String(ctx.counter!.name)] = counter;
    const insert = `INSERT OR ABORT INTO ${ctx.physical} (${ctx.projection}) VALUES (${names.map(() => '?').join(',')})`;
    requireOne(ctx.db.prepare(insert).run(...names.map((id) => physicalValues[id]!)).changes);
    const saved = find(ctx, entry.after);
    if (!saved || names.some((id) => wire(saved[id]) !== wire(physicalValues[id])))
      invalid('再採番後の値が確認結果と一致しません。');
    version(ctx, entry.before);
    version(ctx, entry.after);
    log(ctx, input.operation, entry.before, entry.after, [
      `DELETE FROM ${ctx.physical} WHERE ${condition(ctx, entry.before).where}`,
      insert,
    ]);
  }
  return changed.length;
}

function checkedDefault(field: ModelField, value: SQLOutputValue) {
  const affinity = sqliteRuntimeAffinity(field.type);
  if (
    value !== null &&
    !(
      (affinity === 'TEXT' && typeof value === 'string') ||
      (affinity === 'INTEGER' && typeof value === 'bigint') ||
      (affinity === 'REAL' && (typeof value === 'number' || typeof value === 'bigint')) ||
      (affinity === 'BLOB' && value instanceof Uint8Array)
    )
  )
    invalid('DEFAULTの保存形式が項目と一致しません: ' + field.id);
  const converted = bound(field, wire(value));
  if (
    wire(value) !==
    (converted instanceof Uint8Array
      ? Buffer.from(converted).toString('base64')
      : converted == null
        ? null
        : String(converted))
  )
    invalid('DEFAULTの値をそのまま保存できません: ' + field.id);
  return converted;
}

function defaultAssignments(ctx: Context, values: RecordValues, defaults: string[]) {
  const result = new Map<string, SQLInputValue>();
  for (const id of defaults) {
    const field = ctx.editable.find((f) => f.id === id && !ctx.keys.includes(id));
    const expression = ctx.columns.find((c) => c.name === id)?.dflt_value;
    if (!field || typeof expression !== 'string' || Object.hasOwn(values, id) || result.has(id))
      invalid('DEFAULTを設定できないか、入力が重複しています: ' + id);
    // Only SQLite's parsed DEFAULT clause from the actual table is evaluated;
    // neither request text nor uncompiled definition SQL is interpolated here.
    const read = ctx.db.prepare(`SELECT (${expression}) AS value`);
    read.setReadBigInts(true);
    const value = read.get()!.value!;
    result.set(id, checkedDefault(field!, value));
  }
  return result;
}

function editRecord(
  ctx: Context,
  input: Extract<MaintenanceCommand, { operation: 'create' | 'update' | 'delete' }>,
) {
  noTriggers(ctx);
  registerQueryFunctions(ctx.db);
  const defaults =
    input.operation === 'delete'
      ? new Map<string, SQLInputValue>()
      : defaultAssignments(ctx, input.values, input.defaults ?? []);
  if (input.operation === 'create') {
    const fields = Object.keys(input.values).map(
      (id) => ctx.editable.find((f) => f.id === id) ?? invalid('入力できない項目です: ' + id),
    );
    const key = Object.fromEntries(ctx.keys.map((id) => [id, input.values[id] ?? null]));
    condition(ctx, key); // No implicit/generated primary keys in maintenance.
    const names = fields.map((f) => f.id);
    const params = fields.map((f) => bound(f, input.values[f.id]!, ctx.keys.includes(f.id)));
    names.push(...defaults.keys());
    params.push(...defaults.values());
    if (ctx.counter) {
      names.push(String(ctx.counter.name));
      params.push(0);
    }
    const sql = `INSERT OR ABORT INTO ${ctx.physical} (${names.map(q).join(',')}) VALUES (${names.map(() => '?').join(',')})`;
    requireOne(ctx.db.prepare(sql).run(...params).changes);
    const raw = find(ctx, key) ?? invalid('確定後の一次キーを照合できません。');
    for (const field of ctx.editable) {
      if (
        !names.includes(field.id) &&
        ctx.columns.some((col) => col.name === field.id && col.dflt_value != null)
      )
        checkedDefault(field, raw[field.id]!);
    }
    const saved = ctx.offer(raw);
    version(ctx, saved.key);
    log(ctx, input.operation, null, saved.key, [sql]);
  } else {
    const raw = find(ctx, input.key) ?? stale();
    const before = ctx.offer(raw);
    if (before.revision !== input.revision) stale();
    const { where, params } = condition(ctx, before.key);
    noForeignKeys(ctx, false);
    if (input.operation === 'delete') {
      const sql = `DELETE FROM ${ctx.physical} WHERE ${where}`;
      requireOne(ctx.db.prepare(sql).run(...params).changes);
      log(ctx, input.operation, before.key, null, [sql]);
    } else {
      const fields = Object.keys(input.values).map(
        (id) =>
          ctx.editable.find((f) => f.id === id && !ctx.keys.includes(id)) ??
          invalid('更新できない項目です: ' + id),
      );
      if (!fields.length && !defaults.size) invalid('更新する項目を入力してください。');
      const names = [...fields.map((f) => f.id), ...defaults.keys()];
      const values = [...fields.map((f) => bound(f, input.values[f.id]!)), ...defaults.values()];
      const counter = nextCounter(ctx, raw);
      if (counter !== undefined) {
        names.push(String(ctx.counter!.name));
        values.push(counter);
      }
      const sql = `UPDATE OR ABORT ${ctx.physical} SET ${names.map((id) => q(id) + '=?').join(',')} WHERE ${where}`;
      requireOne(ctx.db.prepare(sql).run(...values, ...params).changes);
      log(ctx, input.operation, before.key, before.key, [sql]);
    }
    version(ctx, before.key);
  }
  return 1;
}

export function maintenanceCommand(db: DatabaseSync, input: MaintenanceCommand) {
  db.exec('PRAGMA busy_timeout=250');
  try {
    if (input.operation === 'compact') {
      if (!input.confirmed) invalid('主DB全体の圧縮を確認してください。');
      tableContext(db, input);
      registerQueryFunctions(db);
      const pageCount = () => Number(db.prepare('PRAGMA main.page_count').get()!.page_count);
      const before = pageCount();
      const size = Number(db.prepare('PRAGMA main.page_size').get()!.page_size);
      if (before * size > 32 * 1024 * 1024) invalid('画面から圧縮できるDBは32MiBまでです。');
      if (input.scope === 'table') {
        const reclaimedBytes = transaction(db, () => {
          const ctx = tableContext(db, input);
          noForeignKeys(ctx, true);
          try {
            return repackMaintenanceTable(db, ctx.name);
          } catch (error) {
            if (error instanceof StorageError) throw error;
            return invalid('選択表の圧縮に失敗しました: ' + String(error));
          }
        });
        return { changed: 0, reclaimedBytes };
      }
      // Database-wide VACUUM is atomic and must remain outside a transaction.
      db.exec('VACUUM main');
      return { changed: 0, reclaimedBytes: Math.max(0, before - pageCount()) * size };
    }
    const changed = transaction(db, () => {
      const ctx = tableContext(db, input);
      return input.operation === 'renumber' ? renumber(ctx, input) : editRecord(ctx, input);
    });
    return { changed, reclaimedBytes: null };
  } catch (error) {
    if (error instanceof Error && 'errcode' in error && typeof error.errcode === 'number') {
      if ((error.errcode & 255) === 19)
        invalid('キーの重複、必須項目、または物理制約により確定できません。');
      if ([5, 6].includes(error.errcode & 255))
        throw new StorageError('DBが使用中です。確定されていません。', 409);
    }
    throw error;
  }
}
