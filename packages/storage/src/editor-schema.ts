import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import {
  editorSystemOf,
  fieldWithDefinitionDimensions,
  modelFieldSchema,
  tableDependencies,
  type ModelField,
  newField,
  primaryKey,
  sqliteRuntimeAffinity,
  type ApplicationDefinition,
  type ModelDocument,
  type ModelTable,
} from '@xtea/model';
import {
  applicationState,
  existingTable,
  hasTable,
  quoteIdentifier as q,
} from './application-store';
import { applicationPlanToken, createIndependentModule } from './application-migration';
import { applicationSqlValue, applicationTypeProblem } from './application-physical-values';
import { backupCheckpointSync, transaction } from './sqlite';
import { ensureSubDb } from './subdb';
import { sqliteIdentifierKey, subDbPhysicalColumn } from './subdb-column-mapping';
import { StorageError } from './errors';

function target(
  db: DatabaseSync,
  initial: ApplicationDefinition,
  documentId: string,
  revision: number,
) {
  const state = applicationState(db, initial);
  if (state.revision !== revision)
    throw new StorageError('保存版が変更されました。再読込して照合してください。', 409);
  const matches = state.definition.documents.filter((item) => item.id === documentId);
  const document = matches[0];
  if (matches.length !== 1 || document?.kind !== 'runtime')
    throw new StorageError('実行定義を一意に選択してください。', 422);
  return { state, document };
}

function mainBinding(db: DatabaseSync, document: string, id: string) {
  if (!hasTable(db, 'xtea_table_bindings')) return undefined;
  return db
    .prepare('SELECT physical,definition FROM xtea_table_bindings WHERE document=? AND table_id=?')
    .get(document, id) as { physical: string; definition: string } | undefined;
}

function declaredType(declared: string) {
  return /^([A-Z]+(?: [A-Z]+)*)(?:\s*\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\))?$/.exec(
    declared.trim().toUpperCase(),
  );
}
function physicalAffinity(type: string) {
  if (/INT/i.test(type)) return 'INTEGER';
  if (/CHAR|CLOB|TEXT/i.test(type)) return 'TEXT';
  if (!type || /BLOB/i.test(type)) return 'BLOB';
  if (/REAL|FLOA|DOUB/i.test(type)) return 'REAL';
  return 'NUMERIC';
}

type TableComparison = {
  table: string;
  connection: string;
  physical: string;
  differences: { kind: string; field?: string; expected: string; actual: string }[];
  suggestions: ModelTable['fields'];
  archivable: boolean;
  fieldCorrections?: ModelField[];
  primaryCorrection?: string[];
  creatable?: boolean;
  error?: string;
};

type Column = Record<string, SQLOutputValue>;
function columnDimensions(column: Column, previous?: ModelField) {
  const declaration = declaredType(String(column.type));
  const native = declaration?.[1];
  const size = Number(declaration?.[2] ?? 0);
  const scale = Number(declaration?.[3] ?? 0);
  if (previous && physicalAffinity(String(column.type)) === sqliteRuntimeAffinity(previous.type)) {
    return {
      type: previous.type,
      size: declaration?.[2] ? size : previous.size,
      scale: declaration?.[2] ? scale : previous.scale,
    };
  }
  const type =
    native === 'INTEGER'
      ? 'BIGINT'
      : native === 'TEXT'
        ? 'LONG VARCHAR'
        : native === 'REAL'
          ? 'DOUBLE'
          : native;
  if (
    !type ||
    !['BIGINT', 'SMALLINT', 'LONG VARCHAR', 'VARCHAR', 'CHAR', 'DOUBLE', 'BLOB'].includes(type)
  )
    return undefined;
  if ((type === 'VARCHAR' || type === 'CHAR') !== Boolean(declaration?.[2]) || declaration?.[3])
    return undefined;
  return { type, size: size || (type === 'LONG VARCHAR' ? 32700 : 0), scale };
}
function assertPhysicalValues(
  db: DatabaseSync,
  schema: string,
  physical: string,
  column: Column,
  field: ModelField,
) {
  const read = db.prepare(
    `SELECT ${q(String(column.name))} AS value FROM ${q(schema)}.${q(physical)}`,
  );
  read.setReadBigInts(true);
  for (const { value } of read.iterate()) {
    const converted = applicationSqlValue(
      field,
      value == null
        ? null
        : value instanceof Uint8Array
          ? Buffer.from(value).toString('base64')
          : String(value),
    );
    const equal =
      value instanceof Uint8Array && converted instanceof Uint8Array
        ? Buffer.from(value).equals(Buffer.from(converted))
        : converted === value ||
          (typeof value === 'bigint' &&
            typeof converted === 'number' &&
            Number.isSafeInteger(converted) &&
            BigInt(converted) === value);
    if (!equal) throw new Error('保存形式が一致しません。');
  }
}

function inspectTable(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  initial: ApplicationDefinition,
  directory: string,
): TableComparison {
  const sub = table.attributes.DB;
  const connection = sub || 'メインDB';
  const bound = mainBinding(db, document.id, table.id);
  let physical = bound?.physical || unarchivedOriginal(db, initial, document, table.id);
  let schema = 'main';
  const differences: TableComparison['differences'] = [];
  const suggestions: ModelTable['fields'] = [];
  const fieldCorrections: ModelField[] = [];
  let primaryCorrection: string[] | undefined;
  const counters = table.attributes.UpdateCounter || 'UPDCOUNTER';
  try {
    if (sub) {
      if (
        editorSystemOf(document).subDBs.filter((item) => (item.attributes.ID ?? item.id) === sub)
          .length !== 1
      )
        throw new Error('サブDB定義が未定義または重複しています。');
      schema = ensureSubDb(db, directory, document.id, sub).schema;
      physical = table.attributes.ModuleID || table.id;
      if (/^sqlite_/i.test(physical)) throw new Error('内部表は比較できません。');
    } else if (bound && (JSON.parse(bound.definition) as ModelTable).attributes.DB) {
      throw new Error('サブDBからメインDBへの移行は未対応です。');
    }
    const listed = db
      .prepare(`PRAGMA ${q(schema)}.table_list`)
      .all()
      .find(
        (item) =>
          item.name === physical ||
          (sub && sqliteIdentifierKey(String(item.name)) === sqliteIdentifierKey(physical)),
      );
    if (!listed) {
      differences.push({ kind: 'テーブル不足', expected: table.id, actual: '（なし）' });
      return {
        table: table.id,
        connection,
        physical,
        differences,
        suggestions,
        archivable: false,
        creatable: !sub && !bound,
      };
    }
    if (listed.type !== 'table' && listed.type !== 'view')
      throw new Error('通常のテーブル・ビューではありません。');
    physical = String(listed.name);
    const view = listed.type === 'view';
    const columns = db.prepare(`PRAGMA ${q(schema)}.table_xinfo(${q(physical)})`).all();
    const indexes = db.prepare(`PRAGMA ${q(schema)}.index_list(${q(physical)})`).all();
    const nameKey = (name: string) => (sub ? sqliteIdentifierKey(name) : name);
    const byPhysical = new Map<string, ModelField>();
    for (const field of table.fields.filter((field) => !field.virtual)) {
      const name = nameKey(sub ? subDbPhysicalColumn(field) : field.id);
      if (byPhysical.has(name)) throw new Error('物理項目の対応が重複しています: ' + name);
      byPhysical.set(name, field);
    }
    const byLogical = (name: SQLOutputValue | undefined) =>
      byPhysical.get(nameKey(String(name)))?.id ?? null;
    const key = columns
      .filter((column) => Number(column.pk) > 0)
      .sort((a, b) => Number(a.pk) - Number(b.pk))
      .map((item) => String(item.name));
    const logicalKey = key.map(byLogical);
    const expectedKey = primaryKey(table);
    const indexColumns = (name: string) =>
      db
        .prepare(`PRAGMA ${q(schema)}.index_xinfo(${q(name)})`)
        .all()
        .filter((column) => column.key);
    const pkIndex = indexes.find((index) => index.origin === 'pk');
    const notNull = (column: Column) =>
      Boolean(column.notnull) ||
      (key.length === 1 &&
        key[0] === column.name &&
        String(column.type).toUpperCase() === 'INTEGER' &&
        !pkIndex);
    if (view || JSON.stringify(logicalKey) !== JSON.stringify(expectedKey))
      differences.push({
        kind: '主キー（順序）',
        expected: expectedKey.join(';'),
        actual: view
          ? 'ビュー（値の検証は適用計画）'
          : key.map((name) => byLogical(name) ?? name).join(';'),
      });
    // Only propose a reorder of the same established PK membership (or completion
    // of a missing PK). Do not reinterpret active row identity, controls or joins.
    if (
      !view &&
      key.length &&
      logicalKey.every((id): id is string => id !== null) &&
      JSON.stringify(logicalKey) !== JSON.stringify(expectedKey) &&
      table.keys.filter((item) => item.type === 'PK').length <= 1 &&
      (!expectedKey.length ||
        JSON.stringify([...logicalKey].sort()) === JSON.stringify([...expectedKey].sort())) &&
      (!pkIndex ||
        indexColumns(String(pkIndex.name)).every((item) => !item.desc && item.coll === 'BINARY')) &&
      key.every((name) => columns.some((column) => column.name === name && notNull(column))) &&
      !table.attributes.DetailRowNumberAuto?.includes('T') &&
      !table.scripts.length &&
      !table.references.length &&
      !tableDependencies(document, table).length &&
      !document.functions.some((fn) => fn.type === 'XF000') &&
      !document.scripts.length &&
      !Object.entries(document.attributes).some(
        ([name, value]) => name.endsWith('Table') && value === table.id,
      )
    ) {
      primaryCorrection = logicalKey;
    }
    const matchedIndexes = new Set<string>();
    for (const wanted of table.keys.filter(
      (item) => ['SK', 'XK'].includes(item.type) && item.fields.length,
    )) {
      const shape = wanted.fields.map((name, index) => [
        name,
        wanted.type === 'XK' && wanted.components?.[index]?.ascDesc === 'D',
      ]);
      const matching = indexes.filter(
        (index) =>
          !index.partial &&
          index.origin !== 'pk' &&
          Boolean(index.unique) === (wanted.type === 'SK') &&
          JSON.stringify(
            indexColumns(String(index.name)).map((column) => [
              byLogical(column.name),
              Boolean(column.desc),
              column.coll,
            ]),
          ) === JSON.stringify(shape.map(([name, descending]) => [name, descending, 'BINARY'])),
      );
      matching.forEach((index) => matchedIndexes.add(String(index.name)));
      if (!matching.length)
        differences.push({
          kind: '索引不足・不一致',
          expected:
            wanted.type + ' ' + shape.map(([name, desc]) => name + (desc ? '(D)' : '')).join(';'),
          actual: '（一致なし）',
        });
    }
    for (const index of indexes) {
      const name = String(index.name);
      if (index.origin === 'pk' || matchedIndexes.has(name)) continue;
      const parts = indexColumns(name).map((column) =>
        `${column.name ?? '（式）'} ${column.desc ? 'DESC' : 'ASC'} ${column.coll ?? ''}`.trim(),
      );
      differences.push({
        kind: '定義外の物理索引',
        expected: '保持（自動補正なし）',
        actual: `${name} (${parts.join('; ')})${index.unique ? ' UNIQUE' : ''}${index.partial ? ' PARTIAL' : ''}`,
      });
    }
    if (!view) {
      const fk = db.prepare(`PRAGMA ${q(schema)}.foreign_key_list(${q(physical)})`).all();
      const groups = new Map<SQLOutputValue, typeof fk>();
      for (const part of fk) groups.set(part.id!, [...(groups.get(part.id!) ?? []), part]);
      for (const group of groups.values()) {
        const parts = group.sort((a, b) => Number(a.seq) - Number(b.seq));
        const head = parts[0]!;
        differences.push({
          kind: '物理外部キー',
          expected: '保持（Referとは別の制約）',
          actual: `${parts.map((p) => p.from).join(';')} → ${head.table} (${parts.map((p) => p.to ?? 'PK').join(';')}); UPDATE ${head.on_update}; DELETE ${head.on_delete}`,
        });
      }
    }
    for (const field of table.fields.filter((entry) => !entry.virtual)) {
      const column = columns.find((item) => byLogical(item.name) === field.id);
      const expected = `${field.type}(${field.size},${field.scale})`;
      if (!column) {
        differences.push({ kind: 'DB項目不足', field: field.id, expected, actual: '（なし）' });
        continue;
      }
      const actual = String(column.type);
      const declaration = declaredType(actual);
      const wrongType =
        (!view || actual) && physicalAffinity(actual) !== sqliteRuntimeAffinity(field.type);
      const wrongSize =
        !!declaration?.[2] &&
        (Number(declaration[2]) !== field.size || Number(declaration[3] ?? 0) !== field.scale);
      if (wrongType) differences.push({ kind: '型', field: field.id, expected, actual });
      if (wrongSize) differences.push({ kind: '宣言桁', field: field.id, expected, actual });
      const nullable = !notNull(column);
      const wrongNull = !view && (!field.nullable || expectedKey.includes(field.id)) !== !nullable;
      if (wrongNull)
        differences.push({
          kind: 'NULL制約',
          field: field.id,
          expected: !field.nullable || expectedKey.includes(field.id) ? '必須' : 'NULL可',
          actual: nullable ? 'NULL可' : '必須',
        });
      if (
        !(wrongType || wrongSize || wrongNull) ||
        view ||
        column.hidden ||
        field.domainId ||
        field.id === counters
      )
        continue;
      const dimensions = columnDimensions(column, field);
      // No implication that an incompatible physical PK can become nullable.
      if (!dimensions || (nullable && expectedKey.includes(field.id))) continue;
      const proposed = fieldWithDefinitionDimensions(field, { ...dimensions, nullable });
      if (
        applicationTypeProblem(proposed) ||
        (field.type !== proposed.type &&
          (field.attributes.TypeOptions ||
            field.attributes.Default ||
            field.attributes.ByteaTypeField))
      )
        continue;
      try {
        assertPhysicalValues(db, schema, physical, column, proposed);
        fieldCorrections.push(proposed);
      } catch (error) {
        differences.push({
          kind: '自動修正不可',
          field: field.id,
          expected: expected,
          actual: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (
      !view &&
      counters !== '*NONE' &&
      !table.fields.some((field) => !field.virtual && field.id === counters)
    ) {
      const counter = columns.find((column) => column.name === counters);
      if (!counter || physicalAffinity(String(counter.type)) !== 'INTEGER' || !counter.notnull)
        differences.push({
          kind: '更新カウンタ',
          field: counters,
          expected: 'INTEGER NOT NULL',
          actual: counter
            ? String(counter.type) + (counter.notnull ? ' NOT NULL' : '')
            : '（なし）',
        });
    }
    for (const column of columns.filter(
      (item) => nameKey(String(item.name)) !== nameKey(counters) && !byLogical(item.name),
    )) {
      const id = String(column.name);
      const actual = String(column.type);
      differences.push({ kind: '定義外の物理項目', field: id, expected: '（なし）', actual });
      // Only known declarations, not an arbitrary affinity guess. No generated,
      // defaulted, PK, view, or case-colliding field can be auto-projected.
      if (
        view ||
        column.hidden ||
        column.pk ||
        column.dflt_value != null ||
        table.fields.some((field) => field.id.toUpperCase() === id.toUpperCase())
      )
        continue;
      const dimensions = columnDimensions(column);
      if (!dimensions) continue;
      const proposal = modelFieldSchema.safeParse({
        ...newField(id, id),
        ...dimensions,
        nullable: !column.notnull,
      });
      if (!proposal.success || applicationTypeProblem(proposal.data)) continue;
      try {
        assertPhysicalValues(db, schema, physical, column, proposal.data);
        suggestions.push(proposal.data);
      } catch (error) {
        differences.push({
          kind: '自動補完不可',
          field: id,
          expected: dimensions.type,
          actual: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return {
      table: table.id,
      connection,
      physical,
      differences,
      suggestions,
      fieldCorrections,
      primaryCorrection,
      archivable: !!bound && !sub && !view,
    };
  } catch (error) {
    return {
      table: table.id,
      connection,
      physical,
      differences,
      suggestions: [],
      archivable: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function inspectEditorSchema(
  db: DatabaseSync,
  initial: ApplicationDefinition,
  documentId: string,
  revision: number,
  directory: string,
) {
  // Read-side snapshot only. The project-owned sub-DB helper pins verified images read-only.
  const { document } = target(db, initial, documentId, revision);
  return {
    revision,
    tables: document.tables.map((table) => inspectTable(db, document, table, initial, directory)),
    archives: editorArchives(db, documentId),
  };
}

function unarchivedOriginal(
  db: DatabaseSync,
  initial: ApplicationDefinition,
  document: ModelDocument,
  table: string,
) {
  const physical = existingTable(db, document, table, initial);
  return physical &&
    hasTable(db, 'xtea_schema_archives') &&
    db.prepare('SELECT 1 FROM xtea_schema_archives WHERE physical=?').get(physical)
    ? ''
    : physical;
}

function checkpoint(
  db: DatabaseSync,
  directory: string,
  revision: number,
  scope: string,
  token: string,
  operation: string,
) {
  const location = join(directory, 'backups', 'before-module-' + operation + '-' + randomUUID());
  backupCheckpointSync(db, location, (copy) => {
    if (applicationPlanToken(copy, revision, scope) !== token)
      throw new StorageError('バックアップが確認済みの状態と一致しません。', 409);
  });
}

export function createEditorModule(
  db: DatabaseSync,
  initial: ApplicationDefinition,
  directory: string,
  documentId: string,
  tableId: string,
  revision: number,
  expected?: string,
  mode: 'create' | 'alter' = 'create',
) {
  return transaction(db, () => {
    const { state, document } = target(db, initial, documentId, revision);
    const tables = document.tables.filter((table) => table.id === tableId);
    if (mode === 'alter') {
      const before = mainBinding(db, documentId, tableId);
      const after = tables.length === 1 ? tables[0] : undefined;
      if (
        !before ||
        !after ||
        after.attributes.DB ||
        state.activeDocument === documentId ||
        !/^app_[a-f0-9]{24}$/.test(before.physical) ||
        !db
          .prepare(
            `SELECT 1 FROM pragma_table_list WHERE schema='main' AND name=? AND type='table' AND strict=1`,
          )
          .get(before.physical) ||
        state.issues.some(
          (item) =>
            item.document === documentId && item.target === tableId && item.severity === 'error',
        )
      )
        throw new StorageError('単独変更には停止済みの主DB定義と管理テーブルが必要です。', 422);
      const previous = JSON.parse(before.definition) as ModelTable;
      const { fields, ...tableAttrs } = after;
      const { fields: oldFields, ...oldAttrs } = previous;
      const added = fields.slice(oldFields.length);
      const extensions = db
        .prepare(`SELECT name,type,hidden FROM pragma_table_xinfo(?, 'main')`)
        .all(before.physical);
      if (
        db
          .prepare(`SELECT 1 FROM main.sqlite_schema WHERE type IN ('view','trigger') LIMIT 1`)
          .get()
      )
        throw new StorageError('ビュー・トリガーがあるDBでは単独変更できません。', 422);
      if (
        !added.length ||
        new Set(added.map((field) => sqliteIdentifierKey(field.id))).size !== added.length ||
        !isDeepStrictEqual(tableAttrs, oldAttrs) ||
        !isDeepStrictEqual(fields.slice(0, oldFields.length), oldFields) ||
        added.some(
          (field) =>
            field.virtual ||
            !field.nullable ||
            field.attributes.Default ||
            applicationTypeProblem(field) ||
            extensions.some(
              (item) => sqliteIdentifierKey(String(item.name)) === sqliteIdentifierKey(field.id),
            ),
        ) ||
        !oldFields
          .filter((field) => !field.virtual)
          .every((field) =>
            extensions.some(
              (item) =>
                item.name === field.id &&
                item.hidden === 0 &&
                item.type === sqliteRuntimeAffinity(field.type),
            ),
          )
      )
        throw new StorageError(
          '単独変更では、既存定義を変更せずNULL可・既定値なしの物理項目だけを末尾に追加できます。',
          422,
        );
      const scope = JSON.stringify([documentId, tableId, 'editor-append-columns']);
      const token = applicationPlanToken(db, revision, scope);
      const differences = added.map(
        (field) => `追加: ${field.id} ${sqliteRuntimeAffinity(field.type)} (NULL)`,
      );
      if (expected !== undefined) {
        if (expected !== token)
          throw new StorageError('差分確認後にDBが変更されました。再確認してください。', 409);
        checkpoint(db, directory, revision, scope, token, 'alter');
        for (const field of added)
          db.exec(
            `ALTER TABLE main.${q(before.physical)} ADD COLUMN ${q(field.id)} ${sqliteRuntimeAffinity(field.type)}`,
          );
        db.prepare(
          'UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?',
        ).run(JSON.stringify(after), documentId, tableId);
      }
      return { physical: before.physical, differences, table: tableId, token };
    }
    const table = tables.length === 1 ? tables[0] : undefined;
    if (
      !revision ||
      !table ||
      table.attributes.DB ||
      mainBinding(db, documentId, tableId) ||
      unarchivedOriginal(db, initial, document, tableId)
    )
      throw new StorageError('保存済みの未作成メインDBモジュールを選択してください。', 422);
    if (state.activeDocument === documentId)
      throw new StorageError(
        '有効な実行定義では、単独作成でなく「実行に適用」を使ってください。',
        422,
      );
    if (
      table.references.length ||
      Object.entries(document.attributes).some(
        ([name, value]) => value === tableId && name.endsWith('Table'),
      )
    )
      throw new StorageError(
        '参照またはシステム制御に依存するテーブルは一括適用してください。',
        422,
      );
    const issues = state.issues.filter(
      (issue) =>
        issue.document === documentId && issue.severity === 'error' && issue.target === tableId,
    );
    if (issues.length) throw new StorageError(issues.map((issue) => issue.message).join('\n'), 422);
    const scope = JSON.stringify([documentId, tableId, 'editor-create']);
    const token = applicationPlanToken(db, revision, scope);
    if (expected !== undefined && expected !== token)
      throw new StorageError('差分確認後にDBが変更されました。再確認してください。', 409);
    if (expected !== undefined) checkpoint(db, directory, revision, scope, token, 'create');
    return {
      ...createIndependentModule(db, document, table, expected !== undefined),
      table: tableId,
      token,
    };
  });
}

function editorArchives(db: DatabaseSync, document: string) {
  if (!hasTable(db, 'xtea_schema_archives')) return [];
  return db
    .prepare(`SELECT a.id,a.table_id AS tableId,a.physical,a.revision FROM xtea_schema_archives a
    JOIN pragma_table_list t ON t.schema='main' AND t.name=a.physical AND t.type='table' AND t.strict=1
    WHERE a.document=? ORDER BY a.revision DESC,a.id`)
    .all(document) as { id: string; tableId: string; physical: string; revision: number }[];
}

/** Operate only on a previously archived local physical table. Never publish a Driver revision. */
export function changeEditorArchive(
  db: DatabaseSync,
  initial: ApplicationDefinition,
  directory: string,
  documentId: string,
  archive: string,
  revision: number,
  action: 'restore' | 'drop',
  expected?: string,
) {
  return transaction(db, () => {
    const { document, state } = target(db, initial, documentId, revision);
    const row = editorArchives(db, documentId).find((item) => item.id === archive);
    if (!row) throw new StorageError('退避表が見つかりません。', 404);
    const record = db
      .prepare('SELECT definition FROM xtea_schema_archives WHERE id=?')
      .get(archive)!;
    const archived = JSON.parse(String(record.definition)) as ModelTable;
    const bound = db
      .prepare('SELECT 1 FROM xtea_table_bindings WHERE physical=? COLLATE NOCASE')
      .get(row.physical);
    if (
      archived.attributes.DB ||
      archived.id !== row.tableId ||
      bound ||
      /^xtea_|^sqlite_/i.test(row.physical)
    )
      throw new StorageError('単独で操作できるメインDBの退避表ではありません。', 422);
    if (action === 'restore') {
      const matches = document.tables.filter(
        (table) => table.id === row.tableId && !table.attributes.DB,
      );
      if (
        matches.length !== 1 ||
        state.activeDocument === documentId ||
        mainBinding(db, documentId, row.tableId)
      )
        throw new StorageError('復元には未割当の主DB定義と停止済みのDriverが必要です。', 422);
    } else {
      if (!/^app_[a-f0-9]{24}$/.test(row.physical))
        throw new StorageError('Webで作成した退避表のみ物理削除できます。', 422);
      // No dependency inference for unmanaged views/triggers; conservatively keep
      // even unrelated ones. This also rules out trigger/cascade effects on DROP.
      if (
        db
          .prepare(`SELECT 1 FROM main.sqlite_schema WHERE type IN ('view','trigger') LIMIT 1`)
          .get() ||
        db
          .prepare(`SELECT 1 FROM pragma_table_list t JOIN pragma_foreign_key_list(t.name,'main') f
            WHERE t.schema='main' AND t.type='table' AND (f."table"=? COLLATE NOCASE OR t.name=?) LIMIT 1`)
          .get(row.physical, row.physical) ||
        db
          .prepare('SELECT 1 FROM xtea_schema_archives WHERE physical=? COLLATE NOCASE AND id<>?')
          .get(row.physical, archive)
      )
        throw new StorageError(
          'ビュー・トリガー・外部キーまたは別の退避があるDBではこの表を削除できません。',
          422,
        );
    }
    const scope = JSON.stringify([documentId, archive, action]);
    const token = applicationPlanToken(db, revision, scope);
    const count = Number(
      db.prepare(`SELECT count(*) AS rows FROM main.${q(row.physical)}`).get()!.rows,
    );
    if (expected !== undefined) {
      if (expected !== token)
        throw new StorageError('差分確認後にDBが変更されました。再確認してください。', 409);
      checkpoint(db, directory, revision, scope, token, action);
      if (action === 'restore') {
        db.prepare('INSERT INTO xtea_table_bindings VALUES (?,?,?,?)').run(
          documentId,
          row.tableId,
          row.physical,
          record.definition!,
        );
      } else db.exec(`DROP TABLE main.${q(row.physical)}`);
      db.prepare('DELETE FROM xtea_schema_archives WHERE id=?').run(archive);
    }
    return { ...row, count, token };
  });
}

/** An active binding can only be archived with an explicit full Driver deactivation. */
export function archiveEditorModule(
  db: DatabaseSync,
  initial: ApplicationDefinition,
  directory: string,
  documentId: string,
  tableId: string,
  revision: number,
  expected: string | undefined,
  allowDeactivate: boolean,
  assertNoDriver: () => void,
) {
  return transaction(db, () => {
    const { state, document } = target(db, initial, documentId, revision);
    const deactivates = state.activeDocument === documentId;
    if (deactivates && expected !== undefined && !allowDeactivate)
      throw new StorageError('有効な実行定義を停止することを明示的に確認してください。', 422);
    const tables = document.tables.filter((table) => table.id === tableId);
    const binding = mainBinding(db, documentId, tableId);
    if (
      tables.length !== 1 ||
      tables[0]?.attributes.DB ||
      !binding ||
      (JSON.parse(binding.definition) as ModelTable).attributes.DB ||
      !hasTable(db, binding.physical)
    )
      throw new StorageError('退避できる既存のメインDBモジュールがありません。', 422);
    const scope = JSON.stringify([documentId, tableId, 'editor-archive']);
    const token = applicationPlanToken(db, revision, scope);
    if (expected !== undefined) {
      if (expected !== token)
        throw new StorageError('差分確認後にDBが変更されました。再確認してください。', 409);
      if (deactivates) assertNoDriver();
      checkpoint(db, directory, revision, scope, token, 'archive');
      db.exec(
        'CREATE TABLE IF NOT EXISTS xtea_schema_archives (id TEXT PRIMARY KEY, document TEXT NOT NULL, table_id TEXT NOT NULL, revision INTEGER NOT NULL, physical TEXT NOT NULL, definition TEXT NOT NULL) STRICT',
      );
      db.prepare('INSERT INTO xtea_schema_archives VALUES (?,?,?,?,?,?)').run(
        randomUUID(),
        documentId,
        tableId,
        revision,
        binding.physical,
        binding.definition,
      );
      db.prepare('DELETE FROM xtea_table_bindings WHERE document=? AND table_id=?').run(
        documentId,
        tableId,
      );
      if (deactivates) db.exec('UPDATE xtea_application SET active=NULL, document=NULL WHERE id=1');
    }
    return { token, physical: binding.physical, table: tableId, deactivates };
  });
}
