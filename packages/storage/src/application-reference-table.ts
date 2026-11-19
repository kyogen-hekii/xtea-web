import type { DatabaseSync } from 'node:sqlite';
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

/** Read a table on its declared connection. Callers must route the entire read
 * path and independently preflight every write target before side effects. */
export function referenceTable(db: DatabaseSync, document: ModelDocument, table: ModelTable) {
  return table.attributes.DB
    ? resolveSubDbTable(db, document, table).from
    : quoteIdentifier(physicalTable(db, document.id, table.id));
}
