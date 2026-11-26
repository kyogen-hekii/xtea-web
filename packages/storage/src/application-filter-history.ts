import { DatabaseSync } from 'node:sqlite';
import { sqlitePath } from './sqlite-path';
import { existsSync } from 'node:fs';
import { workspaceSidecarPath } from './workspace-files';
import {
  fieldOptionDefinition,
  filterInitialValue,
  optionTokens,
  promptListDefinition,
  sourceField,
  unpadChar,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
  type RecordValues,
} from '@xtea/model';
import { assertMainWrite, controlKeyEquals } from './application-store';
import { referenceTable } from './application-reference-table';
import { resolveSessionValue, runtimeSession } from './application-session';
import { StorageError, webLimitRefusal } from './errors';
import { assertOfferAllowsIndependentWrite } from './application-offer-projection';

/** The documented Driver user attributes; supplied only by a trusted host authentication adapter. */
export type RuntimeUser = {
  ID: string;
  Name?: string | null;
  EmployeeNo?: string | null;
  EmailAddress?: string | null;
};

function historyContext(db: DatabaseSync, document: ModelDocument, write = false) {
  const id = document.attributes.UserFilterValueTable;
  if (!id) return undefined;
  const table = document.tables.find((item) => item.id === id);
  const fields = ['IDUSER', 'IDFUNCTION', 'IDFILTER', 'TXVALUE'];
  if (
    !table ||
    fields.some((id) => !table.fields.some((field) => field.id === id && !field.virtual))
  )
    throw new StorageError('UserFilterValueTable のテーブル定義を確認してください: ' + id, 422);
  const user = runtimeSession(db).user;
  if (!user) return undefined; // A runtime client cookie is NOT an authenticated user.
  // A snapshot can supply initial history, but is never an autonomous writable
  // preference store. Refuse writes before opening a sidecar or resolving data.
  if (write) assertMainWrite(db, document.id, table, 'UserFilterValueTable');
  return {
    user: user.ID,
    // Legacy control rows and existing sidecars belong to project runtime users.
    // Owner IDs are in a separate authentication domain, even when text matches.
    owner: runtimeSession(db).principalRole === 'owner',
    table: referenceTable(db, document, table),
    remote: !!table.attributes.DB,
    definition: table,
    id,
  };
}

// Preferences have the Driver's autonomous lifetime, not the business transaction's lifetime.
// A separate per-project SQLite file avoids committing a suspended run's unrelated writes.
function withHistory<T>(
  db: DatabaseSync,
  read: boolean,
  owner: boolean,
  action: (history: DatabaseSync, table: string) => T,
): T | undefined {
  const file =
    workspaceSidecarPath(db) ??
    String(
      db
        .prepare('PRAGMA database_list')
        .all()
        .find((row) => row.name === 'main')?.file ?? '',
    );
  if (!file) throw new StorageError('検索履歴には永続プロジェクトが必要です。', 422);
  const path = sqlitePath(file + '.filters');
  if (read) {
    // Opening an absent file would make metadata preparation a write operation.
    if (!existsSync(path)) return undefined;
  }
  const history = new DatabaseSync(sqlitePath(path), { readOnly: read, timeout: 5000 });
  // Additive storage evolution: never reassign old runtime preferences to owners.
  const table = owner ? 'owner_filter_values' : 'filter_values';
  try {
    if (
      read &&
      !history
        .prepare('SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?')
        .get('table', table)
    ) {
      // A missing role table is valid only beside the other known namespace.
      // An empty/damaged schema must not masquerade as an empty saved history.
      const other = owner ? 'filter_values' : 'owner_filter_values';
      if (
        !history
          .prepare('SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?')
          .get('table', other)
      )
        throw new StorageError('検索履歴の保存形式を確認してください。', 422);
      return undefined;
    }
    if (!read)
      history.exec(
        'CREATE TABLE IF NOT EXISTS ' +
          table +
          ' (document TEXT NOT NULL, control_table TEXT NOT NULL, user TEXT NOT NULL, function TEXT NOT NULL, source TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(document,control_table,user,function,source)) STRICT',
      );
    return action(history, table);
  } finally {
    history.close();
  }
}

// Only a registered workspace list supplies this read-through binding. It
// resolves history on the committed project connection, never on its image.
const workspaceHistory = new WeakMap<DatabaseSync, (functionId: unknown) => RecordValues>();
export function withWorkspaceFilterHistory<T>(
  db: DatabaseSync,
  read: (functionId: unknown) => RecordValues,
  action: () => T,
): T {
  const previous = workspaceHistory.get(db);
  workspaceHistory.set(db, read);
  try {
    return action();
  } finally {
    if (previous) workspaceHistory.set(db, previous);
    else workspaceHistory.delete(db);
  }
}

export function getFilterValueMap(
  db: DatabaseSync,
  document: ModelDocument,
  functionId: unknown,
): RecordValues {
  const read = workspaceHistory.get(db);
  if (read && document.attributes.UserFilterValueTable) return read(functionId);
  const context = historyContext(db, document);
  if (!context) return {};
  const values: RecordValues = Object.create(null);
  // Preserve imported content as the initial preference snapshot. Remote CHAR
  // keys use the shared storage-padding adapter; the trusted user.ID and MAIN
  // sidecar key/identity policy are unchanged. Control rows belong to project
  // runtime users, never to the owner.
  if (!context.owner)
    for (const row of db
      .prepare(
        'SELECT IDFILTER, TXVALUE FROM ' +
          context.table +
          ' WHERE ' +
          (context.remote ? controlKeyEquals(context.definition, 'IDUSER') : 'IDUSER = ?') +
          ' AND ' +
          (context.remote ? controlKeyEquals(context.definition, 'IDFUNCTION') : 'IDFUNCTION = ?'),
      )
      .all(context.user, String(functionId)))
      values[
        context.remote &&
        context.definition.fields.find((field) => field.id === 'IDFILTER')?.type.toUpperCase() ===
          'CHAR'
          ? unpadChar(String(row.IDFILTER))
          : String(row.IDFILTER)
      ] = row.TXVALUE == null ? '' : String(row.TXVALUE).trimEnd();
  if (context.remote) return values; // Do not overlay stale MAIN preferences on snapshot data.
  withHistory(db, true, context.owner, (history, table) => {
    for (const row of history
      .prepare(
        'SELECT source, value FROM ' +
          table +
          ' WHERE document = ? AND control_table = ? AND user = ? AND function = ?',
      )
      .all(document.id, context.id, context.user, String(functionId)))
      values[String(row.source)] = String(row.value);
  });
  return values;
}

export function setFilterValue(
  db: DatabaseSync,
  document: ModelDocument,
  functionId: unknown,
  source: unknown,
  value: unknown,
) {
  assertOfferAllowsIndependentWrite(db, 'setFilterValue');
  const context = historyContext(db, document, true);
  if (!context) return;
  if (
    typeof functionId !== 'string' ||
    !functionId ||
    typeof source !== 'string' ||
    !source ||
    value == null
  )
    throw new StorageError('保存する検索条件の形式を確認してください。', 422);
  if (String(value).length > 1000)
    throw webLimitRefusal('保存する検索条件の形式を確認してください。', 422);
  withHistory(db, false, context.owner, (history, table) => {
    history
      .prepare(
        'INSERT INTO ' +
          table +
          ' VALUES (?,?,?,?,?,?) ON CONFLICT(document,control_table,user,function,source) DO UPDATE SET value=excluded.value',
      )
      .run(document.id, context.id, context.user, functionId, source, String(value));
  });
}

export function validateFilterDefault(options: string) {
  const value = filterInitialValue(options);
  if (
    value.startsWith('USER_ATTRIBUTE:') &&
    !['ID', 'Name', 'EmployeeNo'].includes(value.slice(15).trim())
  )
    throw new StorageError('利用者属性の定義を確認してください: ' + value, 422);
  if (value.startsWith('SESSION_ATTRIBUTE:') && !value.slice(18).trim())
    throw new StorageError('セッション属性の定義を確認してください: ' + value, 422);
}

export function filterDefault(
  db: DatabaseSync,
  field: NonNullable<ReturnType<typeof sourceField>>['field'],
  options: string,
) {
  const value = filterInitialValue(options);
  if (value) return resolveSessionValue(db, value);
  // Filter controls prioritize BOOLEAN over KUBUN/VALUES, unlike edit controls.
  const prompt = promptListDefinition(field, options);
  if (prompt?.mode === 'boolean') return prompt.values[1]!;
  const definition = fieldOptionDefinition(field);
  return definition?.kind === 'boolean' ? definition.values[1]! : '';
}

/** XFUtility.getBasicTypeOf: STRING is the fallback; native datetime types are separate. */
export function historyEligible(
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  index: number,
) {
  const filter = fn.filters[index]!;
  const field = sourceField(document, table, filter.source)?.field;
  const type = field?.type.toUpperCase() ?? '';
  return (
    fn.type === 'XF100' &&
    !!field &&
    ![
      'SMALLINT',
      'INTEGER',
      'BIGINT',
      'DOUBLE',
      'DECIMAL',
      'FLOAT',
      'DOUBLE PRECISION',
      'NUMERIC',
      'REAL',
      'BINARY',
      'VARBINARY',
      'BLOB',
      'CLOB',
      'BYTEA',
      'DATE',
      'DATETIME',
    ].includes(type) &&
    !type.startsWith('TIME') &&
    !optionTokens(filter.options).some((token) => ['NON_EDITABLE', 'NO_EDIT'].includes(token))
  );
}

export function saveFilterValues(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  values: RecordValues,
) {
  if (!document.attributes.UserFilterValueTable || !runtimeSession(db).user) return;
  fn.filters.forEach((filter, index) => {
    if (!historyEligible(document, table, fn, index)) return;
    let initial: string;
    try {
      initial = filterDefault(
        db,
        sourceField(document, table, filter.source)!.field,
        filter.options,
      );
    } catch (error) {
      // An unresolved attribute has no empty default and is not eligible for automatic save.
      // The preparation/query already diagnoses it; explicit manual search remains recoverable.
      if (error instanceof StorageError && /初期化|選択・認証/.test(error.message)) return;
      throw error;
    }
    if (initial === '')
      setFilterValue(db, document, fn.id, filter.source, values[String(index)] ?? '');
  });
}
