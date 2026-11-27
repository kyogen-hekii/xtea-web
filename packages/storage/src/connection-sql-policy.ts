import { constants, type DatabaseSync } from 'node:sqlite';
import type { ModelDocument } from '@xtea/model';
import { physicalTable, quoteIdentifier } from './application-store';
import { StorageError } from './errors';
import { sqlExecutionValidationActive } from './sql-execution-dependencies';

type Authorizer = Exclude<Parameters<DatabaseSync['setAuthorizer']>[0], null>;
export type CredentialRule = { schema: string; table: string; column: string };
type Policies = {
  credential: CredentialRule[];
  credentialSource?: { document: string; table: string };
  scopes: Authorizer[];
  managedAttach?: boolean;
  credentialReadProbe?: { denied: boolean };
};
const policies = new WeakMap<DatabaseSync, Policies>();
const lower = (value: string | null) => value?.toLowerCase() ?? '';

/** Shared by parent and isolated snapshot reader. Return DENY, never IGNORE:
 * silently replacing secrets with NULL could change rule/authorization meaning. */
export function credentialSqlDecision(
  rules: readonly CredentialRule[],
  code: number,
  table: string | null,
  column: string | null,
  schema: string | null,
): number {
  if (!rules.length) return constants.SQLITE_OK;
  const target = rules.some((rule) => lower(table) === rule.table && lower(schema) === rule.schema);
  if (
    target &&
    (code === constants.SQLITE_INSERT ||
      code === constants.SQLITE_DELETE ||
      ((code === constants.SQLITE_READ || code === constants.SQLITE_UPDATE) &&
        rules.some(
          (rule) =>
            lower(table) === rule.table &&
            lower(schema) === rule.schema &&
            lower(column) === rule.column,
        )))
  )
    return constants.SQLITE_DENY;
  // Guest/runtime work cannot replace a protected relation, change its view or
  // trigger graph, attach a different file, or turn off the policy via PRAGMA.
  if (
    [
      constants.SQLITE_DROP_TABLE,
      constants.SQLITE_DROP_VIEW,
      constants.SQLITE_ALTER_TABLE,
      constants.SQLITE_CREATE_TABLE,
      constants.SQLITE_CREATE_VIEW,
      constants.SQLITE_CREATE_TRIGGER,
      constants.SQLITE_DROP_TRIGGER,
      constants.SQLITE_ATTACH,
      constants.SQLITE_DETACH,
    ].includes(code)
  )
    return constants.SQLITE_DENY;
  return constants.SQLITE_OK;
}
function install(db: DatabaseSync, state: Policies) {
  db.setAuthorizer(
    state.credential.length || state.scopes.length
      ? (code, a, b, schema, trigger) => {
          // Only synchronous host metadata reads acquire this allowance.
          // Read snapshots never gain transaction-control authority.
          if (
            sqlExecutionValidationActive(db) &&
            code === constants.SQLITE_READ &&
            schema === 'main' &&
            ((['sqlite_master', 'sqlite_schema'].includes(lower(a)) && lower(b) === 'name') ||
              (lower(a) === 'xtea_sql_context_versions' &&
                ['context', 'revision'].includes(lower(b))))
          )
            return constants.SQLITE_OK;
          // The only attachment exception is one fixed host-prepared ATTACH below. Guest
          // SQL cannot acquire this allowance, nor may it bypass column rules.
          const managedAttach =
            state.managedAttach &&
            code === constants.SQLITE_ATTACH &&
            a === null &&
            trigger === null;
          if (managedAttach) state.managedAttach = false;
          const decision = managedAttach
            ? constants.SQLITE_OK
            : credentialSqlDecision(state.credential, code, a, b, schema);
          if (decision !== constants.SQLITE_OK) {
            if (code === constants.SQLITE_READ && state.credentialReadProbe)
              state.credentialReadProbe.denied = true;
            return decision;
          }
          for (const scope of state.scopes) {
            const result = scope(code, a, b, schema, trigger);
            if (result !== constants.SQLITE_OK) return result;
          }
          return constants.SQLITE_OK;
        }
      : null,
  );
}

/** Host-only: install before LoginScript/record reads. Only metadata selects the
 * credential source; a business field named PASSWORD in another table is legal.
 * DB-tagged/ambiguous legacy controls remain closed instead of using a shadow. */
export function bindCredentialSqlPolicy(
  db: DatabaseSync,
  document: ModelDocument,
  runtime: boolean,
) {
  const state = policies.get(db) ?? { credential: [], scopes: [] };
  if (state.scopes.length) throw new StorageError('実行資料を確認できません。', 409);
  const rules: CredentialRule[] = [];
  if (runtime && document.attributes.UserTable) {
    const tables = document.tables.filter((table) => table.id === document.attributes.UserTable);
    const table = tables[0];
    if (
      tables.length !== 1 ||
      !table ||
      table.attributes.DB ||
      table.fields.filter((field) => field.id === 'TXPASSWORD' && !field.virtual).length !== 1
    )
      throw new StorageError('実行資料を確認できません。', 409);
    const physical = physicalTable(db, document.id, table.id);
    const relation = db
      .prepare('PRAGMA main.table_list')
      .all()
      .find((row) => lower(String(row.name)) === physical.toLowerCase() && row.schema === 'main');
    // A view/virtual relation can conceal credential inputs in other columns or
    // base tables. Its apparent column list is not credential-source provenance.
    if (relation?.type !== 'table')
      throw new StorageError(
        'UserTableの接続先が通常テーブルではありません。所有者が認証元を確認してください。',
        409,
      );
    const columns = db.prepare('PRAGMA main.table_xinfo(' + quoteIdentifier(physical) + ')').all();
    // SQLite authorizes STORED generated values as independent columns; it
    // need not report a READ of their expression's credential inputs. Protect
    // every generated column, including chains and independent expressions:
    // we do not have a validated dependency proof that could safely exempt one.
    // A generated credential itself could hide an ordinary source column, so
    // that schema cannot be admitted at all without an owner-established source.
    const credential = columns.filter((column) => lower(String(column.name)) === 'txpassword');
    if (
      credential.length !== 1 ||
      Number(credential[0]!.hidden) !== 0 ||
      columns.some((column) => ![0, 2, 3].includes(Number(column.hidden)))
    )
      throw new StorageError(
        'UserTableの認証列・生成列を確認できません。所有者が通常の認証列を確認してください。',
        409,
      );
    for (const column of columns)
      if (lower(String(column.name)) === 'txpassword' || [2, 3].includes(Number(column.hidden)))
        rules.push({
          schema: 'main',
          table: physical.toLowerCase(),
          column: String(column.name).toLowerCase(),
        });
  }
  state.credential = rules;
  state.credentialSource = rules.length
    ? { document: document.id, table: document.attributes.UserTable! }
    : undefined;
  policies.set(db, state);
  install(db, state);
}
/** Only the verified sub-DB resolver calls this fixed, synchronous statement.
 * No caller callback/guest SQL runs inside the one-use attachment allowance.
 * The resolver has already checked the managed file/hash/binding; immutable
 * read-only URI and schema shape are independently required here as well. */
export function attachVerifiedReadOnlyDatabase(db: DatabaseSync, uri: string, schema: string) {
  const query = '?mode=ro&immutable=1';
  if (
    !/^xtea_sub_[a-f0-9]{24}$/.test(schema) ||
    !uri.startsWith('file:') ||
    !uri.endsWith(query) ||
    uri.slice(0, -query.length).includes('?') ||
    uri.includes('#')
  )
    throw new StorageError('検証済みサブDBの接続先を確認できません。', 409);
  const state = policies.get(db) ?? { credential: [], scopes: [] };
  if (state.scopes.length || state.managedAttach)
    throw new StorageError('SQL読取制限中はサブDBを追加できません。', 409);
  policies.set(db, state);
  state.managedAttach = true;
  install(db, state);
  try {
    db.prepare('ATTACH DATABASE ? AS "' + schema + '"').run(uri);
  } finally {
    state.managedAttach = false;
    install(db, state);
  }
}

export function credentialSqlRules(db: DatabaseSync): CredentialRule[] {
  return structuredClone(policies.get(db)?.credential ?? []);
}

/** Host-only logical provenance captured only after successful source/schema
 * validation. Binding guest fields is not a physical read: design-only tables
 * and remote definitions must not go through the main-table resolver here.
 * Actual SQL remains protected by the concrete rules, independently of metadata. */
export function credentialSqlColumns(db: DatabaseSync, document: string, table: string) {
  const state = policies.get(db);
  return state?.credentialSource?.document === document && state.credentialSource.table === table
    ? state.credential.map((rule) => rule.column)
    : [];
}

/** Observe a denial from the installed credential policy during a synchronous
 * prepare. This conveys provenance only; it never grants access. */
export function probeCredentialRead<T>(
  db: DatabaseSync,
  evidence: { denied: boolean },
  prepare: () => T,
): T {
  const state = policies.get(db);
  if (!state) return prepare();
  const previous = state.credentialReadProbe;
  state.credentialReadProbe = evidence;
  try {
    return prepare();
  } finally {
    state.credentialReadProbe = previous;
    if (previous && evidence.denied) previous.denied = true;
  }
}

export function isCurrentSqlPolicy(db: DatabaseSync, policy: Authorizer) {
  return policies.get(db)?.scopes.at(-1) === policy;
}

/** Temporary operator read restrictions compose with, and restore, the persistent
 * credential boundary. No caller may directly reset DatabaseSync's authorizer. */
export function withSqlPolicy<T>(db: DatabaseSync, policy: Authorizer, run: () => T): T {
  const state = policies.get(db) ?? { credential: [], scopes: [] };
  policies.set(db, state);
  state.scopes.push(policy);
  install(db, state);
  try {
    return run();
  } finally {
    state.scopes.pop();
    install(db, state);
  }
}
