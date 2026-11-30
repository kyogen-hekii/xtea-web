import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import {
  referenceFetchedFields,
  type ModelDocument,
  type ModelTable,
  type ModelReference,
} from '@xtea/model';
import { physicalTable, quoteIdentifier } from './application-store';
import { credentialSqlRules, credentialSqlColumns } from './connection-sql-policy';
import { StorageError } from './errors';
import { resolveSubDbTable } from './subdb';
import { externalRows, externalTarget, type ExternalPredicate } from './external-database';

function protectedColumns(db: DatabaseSync, document: ModelDocument, table: ModelTable) {
  return new Set(credentialSqlColumns(db, document.id, table.id));
}

export class ProtectedFieldReadError extends StorageError {
  constructor(message: string) {
    super(message, 422);
  }
}

/** Explicit requests are errors, not silently missing/NULL credential values.
 * SQLite independently enforces the same boundary for predicates/raw SQL/views. */
export function assertRuntimeReadFields(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  requested: Iterable<string>,
) {
  const protectedIds = protectedColumns(db, document, table);
  for (const id of requested)
    if (protectedIds.has(id.toLowerCase()))
      throw new ProtectedFieldReadError('access to ' + table.id + '.' + id + ' is prohibited');
}

/** The sole implicit-row rule: retain every physical column except protected
 * credentials. Never reduce a row to a reference's declared display fields.
 * No policy means the original wildcard (including counters/extra columns).
 * Sub-DB views retain their independently authorized resolver projection. */
export function runtimeReadProjection(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  requested: Iterable<string> = [],
) {
  assertRuntimeReadFields(db, document, table, requested);
  const protectedIds = protectedColumns(db, document, table);
  if (!protectedIds.size) return '*';
  return (
    db
      .prepare(
        'PRAGMA main.table_xinfo(' +
          quoteIdentifier(physicalTable(db, document.id, table.id)) +
          ')',
      )
      .all()
      .filter(
        (column) =>
          Number(column.hidden) !== 1 && !protectedIds.has(String(column.name).toLowerCase()),
      )
      .map((column) => quoteIdentifier(String(column.name)))
      .join(', ') || '1'
  );
}

/** Scope/choice metadata must follow the read rule too: do not manufacture a
 * credential NULL slot that later enters a guest or a safe presentation DTO. */
export function runtimeTableFields(db: DatabaseSync, document: ModelDocument, table: ModelTable) {
  const protectedIds = protectedColumns(db, document, table);
  return table.fields.filter((field) => !protectedIds.has(field.id.toLowerCase()));
}

/** Guest identifiers and public field lookup share source resolution with reads.
 * Denial bindings contain no credential value, not even a fabricated NULL. */
export function runtimeDeniedFieldBindings(
  db: DatabaseSync,
  document: ModelDocument,
  ...scopes: ModelTable[]
) {
  const aliases = new Set([
    ...document.tables.map((table) => table.id),
    ...scopes.flatMap((table) => table.references.map((ref) => ref.alias || ref.target)),
  ]);
  const columns = new Set(credentialSqlRules(db).map((rule) => rule.column));
  const denied: Record<string, string> = {};
  if (!columns.size) return denied;
  for (const alias of aliases) {
    const table =
      scopes
        .map((scope) =>
          scope.id === alias
            ? scope
            : document.tables.find(
                (target) =>
                  target.id ===
                  scope.references.find((ref) => (ref.alias || ref.target) === alias)?.target,
              ),
        )
        .find(Boolean) ?? document.tables.find((table) => table.id === alias);
    if (!table) continue;
    const protectedIds = protectedColumns(db, document, table);
    for (const column of columns) {
      // A read-scope table may already omit protected fields. Resolve their
      // public identifiers from the canonical definition, not the safe subset.
      const definition = document.tables.find((item) => item.id === table.id) ?? table;
      const fieldId = definition.fields.find((field) => field.id.toLowerCase() === column)?.id;
      if (fieldId && protectedIds.has(column))
        denied[alias + '_' + fieldId] = 'access to ' + alias + '.' + fieldId + ' is prohibited';
    }
  }
  return denied;
}

export function referenceScopeFields(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  reference: ModelReference,
) {
  const target = document.tables.find((target) => target.id === reference.target);
  if (!target) return [];
  assertRuntimeReadFields(db, document, target, referenceFetchedFields(document, table, reference));
  return runtimeTableFields(db, document, target);
}

/** Preflight a relation used as a lookup, not as a local SQL FROM clause. */
export function resolveReferenceSource(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
) {
  return externalTarget(db, document, table) ?? referenceTable(db, document, table);
}

export function externalReferenceRows(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  options: Omit<Parameters<typeof externalRows>[1], 'fields'> & {
    fields?: readonly string[];
    requested?: readonly string[];
    predicate?: {
      sql: string;
      params: readonly import('node:sqlite').SQLInputValue[];
      alias?: string;
      postgres?: ExternalPredicate;
    };
  },
) {
  const target = externalTarget(db, document, table);
  if (!target) return;
  const fields =
    options.fields ??
    runtimeTableFields(db, document, table)
      .filter((field) => !field.virtual)
      .map((field) => field.id);
  assertRuntimeReadFields(db, document, table, [
    ...fields,
    ...(options.requested ?? []),
    ...(options.keys?.map(([id]) => id) ?? []),
    ...(options.excludeKey?.map(([id]) => id) ?? []),
    ...(options.order?.map(({ field }) => field) ?? []),
  ]);
  const predicate = options.predicate;
  const projection = predicate?.sql
    ? runtimeTableFields(db, document, table).filter((field) => !field.virtual)
    : [];
  const selected = projection.length
    ? [...new Set([...fields, ...projection.map(({ id }) => id)])]
    : fields;
  const rows = externalRows(target, {
    ...options,
    fields: selected,
    limit: predicate?.sql ? 10001 : options.limit,
    compiledPredicate: predicate?.postgres,
  }).map((row): Record<string, SQLOutputValue> =>
    Object.fromEntries(
      Object.entries(row).map(([id, value]) => [
        id,
        typeof value === 'boolean'
          ? Number(value)
          : value instanceof Uint8Array
            ? Uint8Array.from(value)
            : value,
      ]),
    ),
  );
  if (!predicate?.sql) return rows;
  if (rows.length > 10000)
    throw new StorageError('外部参照の固定条件を検査できる行数（10000件）を超えました。', 422);
  const alias = quoteIdentifier(predicate.alias ?? 'xtea_base');
  const test = db.prepare(
    'SELECT 1 FROM (SELECT ' +
      (projection.map(({ id }) => '? AS ' + quoteIdentifier(id)).join(', ') || '1') +
      ') AS ' +
      alias +
      ' WHERE ' +
      predicate.sql,
  );
  return rows
    .filter((row) =>
      test.get(
        ...projection.map(({ id, type }) => {
          const value = row[id] ?? null;
          // pg keeps BIGINT text exact; SQLite's Derby compiler needs an integer carrier, not IEEE conversion.
          return type === 'BIGINT' && typeof value === 'string' ? BigInt(value) : value;
        }),
        ...predicate.params,
      ),
    )
    .slice(0, options.limit)
    .map((row) => Object.fromEntries(fields.map((id) => [id, row[id] ?? null])));
}

/** Read a table on its declared connection. Callers must route the entire read
 * path and independently preflight every write target before side effects. */
export function referenceTable(db: DatabaseSync, document: ModelDocument, table: ModelTable) {
  return table.attributes.DB
    ? resolveSubDbTable(db, document, table).from
    : quoteIdentifier(physicalTable(db, document.id, table.id));
}
