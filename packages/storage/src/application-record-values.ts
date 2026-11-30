import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import {
  primaryKey,
  unpadChar,
  nativeBinaryType,
  referenceFetchedFields,
  referenceKeyShapeProblems,
  fieldOptionDefinition,
  sourceField,
  optionTokens,
  recordScalarError,
  type ScreenField,
  type ModelReference,
  type ModelDocument,
  type ModelField,
  type ModelTable,
  type RecordValues,
} from '@xtea/model';
import { FIXED_WHERE_ALIAS } from './application-fixed-where';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import {
  externalReferenceRows,
  resolveReferenceSource,
  referenceTable,
  runtimeReadProjection,
} from './application-reference-table';
import { externalDialect, externalFailure, hasSQLiteSubDbBinding } from './external-database';
import { FieldValidationError, StorageError } from './errors';
import {
  applicationSqlValue,
  comparableSqlValue,
  nativeFieldWriteValue,
} from './application-physical-values';
import { virtualFloatingField, virtualFloatingValue } from './application-virtual-floating';
import {
  compileReferencePredicate,
  inspectReferencePredicate,
} from './application-reference-predicate';
import { withWorkspaceReadDependency } from './sqlite-workspace-view';

/** Shared value and referential checks for screen writes and script evaluators. */
export function fail(message: string, field?: string): never {
  throw new StorageError(message, 422, field);
}

export function wire(value: SQLOutputValue | undefined, trim = false): string | null {
  return value == null
    ? null
    : value instanceof Uint8Array
      ? Buffer.from(value).toString('base64')
      : trim
        ? unpadChar(String(value))
        : String(value);
}

/** Native field validation must retain the internal empty sentinel for events,
 * choices and nullable checks. Probe SQL type/width with zero, but never return
 * that transfer value to a component/prepared record. Generic inputs stay strict. */
export function normalizeNativeFieldValue(
  field: ModelField,
  input: string | null,
  isKey = false,
): string | null {
  const transfer = nativeFieldWriteValue(field, input);
  if (transfer !== input) {
    validateFieldInput(field, input, isKey);
    normalizeFieldValue(field, transfer, isKey);
    return input;
  }
  return normalizeFieldValue(field, input, isKey);
}

export function normalizedNativeFields(
  table: ModelTable,
  values: RecordValues,
  skip: string[] = [],
): RecordValues {
  const result: RecordValues = Object.create(null);
  for (const key of Object.keys(values))
    if (!table.fields.some((field) => field.id === key)) fail('定義にない項目です: ' + key);
  for (const field of table.fields.filter((field) => !field.virtual && !skip.includes(field.id)))
    result[field.id] = normalizeNativeFieldValue(
      field,
      values[field.id] ?? null,
      primaryKey(table).includes(field.id),
    );
  return result;
}

export function normalized(
  table: ModelTable,
  values: RecordValues,
  skip: string[] = [],
): RecordValues {
  const result: RecordValues = {};
  for (const key of Object.keys(values))
    if (!table.fields.some((field) => field.id === key)) fail('定義にない項目です: ' + key);
  for (const field of table.fields.filter((field) => !field.virtual && !skip.includes(field.id))) {
    result[field.id] = normalizeFieldValue(
      field,
      values[field.id] ?? null,
      primaryKey(table).includes(field.id),
    );
  }
  return result;
}

export function normalizeFieldValue(
  field: ModelField,
  input: string | null,
  isKey = false,
): string | null {
  let value = input;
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
    throw new FieldValidationError(field.name + ': 入力桁数を超えています。', field.id);
  validateFieldInput(field, value, isKey);
  if (virtualFloatingField(field)) {
    if (value !== null) virtualFloatingValue(field, value);
    // REFLECT still goes through the native guest setter; keep its transfer text
    // instead of changing exact decimal text or the existing setter semantics.
    return value;
  }
  try {
    const padded = value !== null && field.type === 'CHAR' ? value.padEnd(field.size) : value;
    applicationSqlValue(field, padded);
    return padded;
  } catch (error) {
    if (error instanceof FieldValidationError)
      throw new FieldValidationError(field.name + ': ' + error.message, field.id);
    if (error instanceof StorageError) fail(field.name + ': ' + error.message, field.id);
    throw error;
  }
}

/** XF200 screen constraints are independent of physical SQL projection/normalization.
 * In particular, native virtual scalar types must not require an SQL storage adapter. */
export function validateScreenFieldValue(field: ModelField, value: string | null) {
  validateFieldInput(field, value);
  if (field.type === 'CHAR' && value !== null && value.length > field.size)
    throw new FieldValidationError(field.name + ': 入力桁数を超えています。', field.id);
}

/** XF110_SubList:3466–3534 / 6219–6286. Called only for native-visible
 * primary batch fields or visible editable primary detail columns. SQL-required
 * NULL/text/byte validation remains in the shared normalizer; these component
 * predicates additionally count numeric zero and even nullable empty year text. */
export function validateBatchFieldConstraints(
  field: ModelField,
  item: ScreenField,
  value: string | null,
) {
  const problem = recordScalarError(field, item, value);
  if (problem) throw new FieldValidationError(problem, item.source);
  const numeric =
    /^(?:SMALLINT|INTEGER|INT|BIGINT|DECIMAL|NUMERIC|REAL|FLOAT|DOUBLE)(?:\b|\()/.test(field.type);
  if (numeric && !field.nullable && value !== null && Number(value) === 0)
    throw new FieldValidationError(field.name + 'を入力してください。', item.source);
  const types = optionTokens(field.attributes.TypeOptions ?? '');
  if (!numeric && field.type !== 'DATE' && !nativeBinaryType(field.type)) {
    const text = value ?? '';
    if (
      (types.includes('YMONTH') && text.length < 6) ||
      (types.includes('FYEAR') && text.length < 4)
    )
      throw new FieldValidationError(field.name + 'を入力してください。', item.source);
  }
}

/** Common required/valid-text checks; BOOLEAN false codes retain their empty-string semantics. */
function validateFieldInput(field: ModelField, value: string | null, isKey = false) {
  const option = fieldOptionDefinition(field);
  const booleanValue =
    option?.kind === 'boolean' &&
    value !== null &&
    option.values.some((item) =>
      field.type === 'CHAR' ? unpadChar(item) === unpadChar(value) : item === value,
    );
  if (
    (!field.nullable || isKey) &&
    (value === null || (!nativeBinaryType(field.type) && !value.trim() && !booleanValue))
  )
    throw new FieldValidationError(field.name + 'を入力してください。', field.id);
  if (value !== null && (Buffer.from(value).toString('utf8') !== value || value.includes('\0')))
    throw new FieldValidationError(field.name + ': 文字を確認してください。', field.id);
}

export function validateUniqueKeys(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  values: RecordValues,
  before?: RecordValues | null,
  skip: string[] = [],
  bind: typeof boundValue = boundValue,
) {
  const external =
    table.attributes.DB &&
    externalDialect(document, table.attributes.DB) === 'postgresql' &&
    !hasSQLiteSubDbBinding(db, document.id, table.attributes.DB);
  const from = external ? '' : quote(physicalTable(db, document.id, table.id));
  for (const key of table.keys.filter((key) => ['PK', 'SK'].includes(key.type))) {
    if (key.fields.some((id) => values[id] == null || skip.includes(id))) continue;
    const where = key.fields.map((id) => quote(id) + ' = ?').join(' AND ');
    const exclude = before
      ? keyCondition(
          table,
          Object.fromEntries(primaryKey(table).map((id) => [id, before[id] ?? null])),
        )
      : null;
    const params = [
      ...key.fields.map((id) => bind(table, id, values[id]!)),
      ...(exclude?.params ?? []),
    ];
    const predicate = ' WHERE ' + where + (exclude ? ' AND NOT (' + exclude.sql + ')' : '');
    const duplicate = external
      ? externalReferenceRows(db, document, table, {
          fields: [],
          keys: key.fields.map((id, i) => [id, params[i]!]),
          excludeKey: exclude
            ? primaryKey(table).map((id, i) => [id, exclude.params[i]!])
            : undefined,
          limit: 1,
        })?.[0]
      : withWorkspaceReadDependency(db, table, predicate, params, () =>
          db.prepare('SELECT 1 FROM ' + from + predicate).get(...params),
        );
    if (duplicate) throw new FieldValidationError('キーが重複しています。', key.fields[0]);
  }
}

export function boundValue(
  table: ModelTable,
  fieldId: string,
  value: string | null,
): SQLInputValue {
  const field = table.fields.find((field) => field.id === fieldId);
  if (!field || field.virtual) fail('物理項目がありません: ' + fieldId);
  return applicationSqlValue(
    field,
    value !== null && field.type === 'CHAR' ? value.padEnd(field.size) : value,
  );
}

/** Native SQL parameter transfer, never a value for domain/component state. */
export function boundNativeValue(
  table: ModelTable,
  fieldId: string,
  value: string | null,
): SQLInputValue {
  const field = table.fields.find((field) => field.id === fieldId);
  if (!field || field.virtual) fail('物理項目がありません: ' + fieldId);
  const transfer = nativeFieldWriteValue(field, value);
  return boundValue(
    table,
    fieldId,
    transfer === value ? value : normalizeFieldValue(field, transfer),
  );
}

export function validateNativeUniqueKeys(...args: Parameters<typeof validateUniqueKeys>) {
  args[6] = boundNativeValue;
  return validateUniqueKeys(...args);
}

export function validateNativeReferences(...args: Parameters<typeof validateReferences>) {
  args[6] = boundNativeValue;
  return validateReferences(...args);
}

export function keyCondition(table: ModelTable, key: RecordValues) {
  const keys = primaryKey(table);
  if (Object.keys(key).length !== keys.length || keys.some((id) => key[id] == null))
    fail('レコードのキーを確認してください。');
  return {
    sql: keys.map((id) => quote(id) + ' = ?').join(' AND '),
    params: keys.map((id) => boundValue(table, id, key[id]!)),
  };
}

/** Native binary transport uses the empty string for a zero-length BLOB, not
 * an absent key. Scalar/legacy empty-string reference semantics stay unchanged. */
export function missingReferenceValue(
  field: Pick<ModelField, 'type'>,
  value: string | null | undefined,
) {
  return value == null || (value === '' && !nativeBinaryType(field.type));
}

export function validateReferences(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  /** Final primary values plus fully qualified reference values from the row scope.
   * Unqualified primary values, when present, take precedence over their scope copy. */
  values: RecordValues,
  /** Optional final values for an atomic same-table write set (keys remain immutable). */
  projectedRows: RecordValues[] = [],
  /** A subset to check; retain the full table metadata for aliased source resolution. */
  references: ModelReference[] = table.references,
  bind: typeof boundValue = boundValue,
) {
  const sourceValue = (row: RecordValues, source: string) => {
    const local = source.startsWith(table.id + '.') ? source.slice(table.id.length + 1) : null;
    return (local !== null && Object.hasOwn(row, local) ? row[local] : row[source]) ?? null;
  };
  for (const reference of references) {
    const target = document.tables.find((item) => item.id === reference.target)!;
    const targetKeys = reference.targetFields.length ? reference.targetFields : primaryKey(target);
    const sources = reference.fields.map((id) => (id.includes('.') ? id : table.id + '.' + id));
    const fields = sources.map((source) => {
      const resolved = sourceField(document, table, source);
      if (!resolved) fail('参照元の項目がありません: ' + source, source);
      return resolved.field;
    });
    const referenceValues = sources.map((source) => sourceValue(values, source));
    const missing = referenceValues.map((value, index) =>
      missingReferenceValue(fields[index]!, value),
    );
    if (missing.every(Boolean) || (fields.some((field) => field.nullable) && missing.some(Boolean)))
      continue;
    const params = referenceValues.map((value, index) => {
      const field = fields[index]!;
      const normalized = normalizeFieldValue(field, value);
      return bind(
        target,
        targetKeys[index]!,
        field.type === 'CHAR' && normalized !== null ? unpadChar(normalized) : normalized,
      );
    });
    const local = fields.map((field) => field.id);
    if (reference.attributes.Acyclic === 'true' && target.id === table.id) {
      const remoteCycle =
        target.attributes.DB &&
        externalDialect(document, target.attributes.DB) === 'postgresql' &&
        !hasSQLiteSubDbBinding(db, document.id, target.attributes.DB);
      if (remoteCycle && sources.some((source) => !source.startsWith(table.id + '.')))
        externalFailure(target.id + ': PostgreSQLの循環検査には同じ表の親キーを指定してください。');
      const visited = new Set([
        JSON.stringify(targetKeys.map((id) => sourceValue(values, table.id + '.' + id))),
      ]);
      let next = referenceValues;
      while (next.every((value, index) => !missingReferenceValue(fields[index]!, value))) {
        const key = JSON.stringify(next);
        if (remoteCycle && visited.size > 1000)
          externalFailure(target.id + ': 外部参照の循環検査が1000行を超えました。');
        if (visited.has(key))
          throw new FieldValidationError('参照関係が循環しています。', reference.fields[0]);
        visited.add(key);
        // Batch CHECK must evaluate the final graph, including links changed in
        // other selected rows, without temporarily writing or replaying scripts.
        const projected = projectedRows.find((row) =>
          targetKeys.every(
            (id, index) =>
              comparableSqlValue(bind(table, id, sourceValue(row, table.id + '.' + id))) ===
              comparableSqlValue(bind(table, id, next[index]!)),
          ),
        );
        if (projected) {
          next = sources.map((source) => sourceValue(projected, source));
          continue;
        }
        const bound = next.map((value, index) => bind(table, targetKeys[index]!, value));
        const remote = remoteCycle
          ? externalReferenceRows(db, document, table, {
              fields: [...new Set(local)],
              keys: targetKeys.map((id, index) => [id, bound[index]!]),
              limit: 2,
            })
          : undefined;
        if (remote && remote.length > 1)
          externalFailure(target.id + ': 参照キーが一意ではありません。');
        const row = remote
          ? remote[0]
          : (() => {
              const statement = db.prepare(
                'SELECT ' +
                  local.map(quote).join(',') +
                  ' FROM ' +
                  referenceTable(db, document, table) +
                  ' WHERE ' +
                  targetKeys.map((id) => quote(id) + ' = ?').join(' AND '),
              );
              statement.setReadBigInts(true);
              return statement.get(...bound);
            })();
        if (!row) break;
        next = local.map((id) =>
          wire(row[id], table.fields.find((field) => field.id === id)?.type === 'CHAR'),
        );
      }
    }
    const predicate = compileReferencePredicate(db, target, reference, document);
    if (reference.attributes.Optional !== 'T') {
      const where = targetKeys.map((id) => quote(id) + ' = ?').join(' AND ');
      const read = () =>
        db
          .prepare(
            'SELECT 1 FROM ' +
              referenceTable(db, document, target) +
              ' AS ' +
              quote(FIXED_WHERE_ALIAS) +
              ' WHERE ' +
              where +
              (predicate.sql ? ' AND ' + predicate.sql : ''),
          )
          .get(...params, ...predicate.params);
      const remote = externalReferenceRows(db, document, target, {
        fields: [],
        predicate,
        keys: targetKeys.map((id, i) => [id, params[i]!]),
        limit: 2,
      });
      if (remote && remote.length > 1)
        externalFailure(target.id + ': 参照キーが一意ではありません。');
      const found = remote
        ? remote[0]
        : target.attributes.DB
          ? read()
          : withWorkspaceReadDependency(db, target, ' WHERE ' + where, params, read);
      if (!found)
        throw new FieldValidationError(
          '参照先の' + target.name + 'が見つかりません。',
          reference.fields[0],
        );
    }
  }
}

/** Schema inspection uses the same typed bindings, Optional/Acyclic predicates and
 * ordered alias fetches as writes, but never executes business scripts. Callers
 * may bind a complete staged graph inside a rollback-only savepoint. */
export function validateStoredReferenceGraph(
  db: DatabaseSync,
  document: ModelDocument,
  affected?: ReadonlySet<string>,
  publication = false,
) {
  for (const table of document.tables) {
    if (affected && !affected.has(table.id)) continue;
    const contextual = new Set<ModelReference>();
    for (const reference of table.references) {
      const target = document.tables.find((item) => item.id === reference.target);
      if (!target) fail('参照先がありません: ' + reference.target);
      // Even an empty/null-key dataset must not hide an unsupported predicate.
      try {
        if (publication) {
          if (inspectReferencePredicate(db, target, reference, document).dynamic)
            contextual.add(reference);
        } else compileReferencePredicate(db, target, reference, document);
      } catch (error) {
        fail(
          table.id +
            '/' +
            reference.id +
            ': ' +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }
    // Any alias fetched through a dynamic filter is context-dependent, including
    // indirect descendants. Compute a fixed point independently of declaration
    // order; no runtime identity, login script, or fabricated matching row exists.
    if (publication) {
      let changed = true;
      while (changed) {
        changed = false;
        for (const reference of table.references) {
          if (contextual.has(reference)) continue;
          if (
            reference.fields.some((source) =>
              [...contextual].some((parent) =>
                source.startsWith((parent.alias || parent.target) + '.'),
              ),
            )
          ) {
            contextual.add(reference);
            changed = true;
          }
        }
      }
      // D11(c): per-user membership is a runtime fact, never a publication
      // principal/row probe. Check the key shape of each enforced contextual
      // reference and every contextual parent supplying its alias keys.
      const requiredShape = new Set([...contextual].filter((reference) => reference.enforce));
      let added = true;
      while (added) {
        added = false;
        for (const reference of requiredShape)
          for (const source of reference.fields) {
            if (!source.includes('.')) continue;
            const parent = table.references.find(
              (item) => (item.alias || item.target) === source.slice(0, source.indexOf('.')),
            );
            if (parent && contextual.has(parent) && !requiredShape.has(parent)) {
              requiredShape.add(parent);
              added = true;
            }
          }
      }
      for (const reference of requiredShape)
        for (const problem of referenceKeyShapeProblems(document, table, reference))
          fail(table.id + '/' + reference.id + ': D11(c) 公開キー形: ' + problem.message);
    }
    if (
      !table.references.length &&
      table.attributes.DB &&
      externalDialect(document, table.attributes.DB) === 'postgresql' &&
      !hasSQLiteSubDbBinding(db, document.id, table.attributes.DB)
    )
      continue;
    const remote = externalReferenceRows(db, document, table, { limit: 10001 });
    if (remote && remote.length > 10000)
      externalFailure(table.id + ': 公開時の外部参照検査上限（10000件）を超えました。');
    const records =
      remote ??
      (() => {
        const statement = db.prepare(
          'SELECT ' +
            runtimeReadProjection(db, document, table) +
            ' FROM ' +
            referenceTable(db, document, table),
        );
        statement.setReadBigInts(true);
        return statement.iterate();
      })();
    for (const record of records) {
      const scope: RecordValues = Object.fromEntries(
        table.fields
          .filter((field) => !field.virtual)
          .map((field) => [
            table.id + '.' + field.id,
            wire(record[field.id], field.type === 'CHAR'),
          ]),
      );
      for (const reference of table.references) {
        // D11(c): this dynamic branch (including enforced descendants) has
        // syntax/key-shape checks, not one user's publish-time membership test.
        // Independent static branches still receive the ordinary stored-row check.
        if (contextual.has(reference)) continue;
        const target = document.tables.find((item) => item.id === reference.target);
        if (!target) fail('参照先がありません: ' + reference.target);
        if (reference.enforce) validateReferences(db, document, table, scope, [], [reference]);
        const keys = reference.targetFields.length ? reference.targetFields : primaryKey(target);
        const sources = reference.fields.map((field) =>
          field.includes('.') ? field : table.id + '.' + field,
        );
        const values = sources.map((source) => scope[source] ?? null);
        if (
          values.some((value, index) => {
            const field = sourceField(document, table, sources[index]!)?.field;
            if (!field) fail('参照元の項目がありません: ' + sources[index], sources[index]);
            return missingReferenceValue(field, value);
          })
        )
          continue;
        const predicate = compileReferencePredicate(db, target, reference, document);
        const params = values.map((value, i) => boundValue(target, keys[i]!, value));
        const external = externalReferenceRows(db, document, target, {
          requested: referenceFetchedFields(document, table, reference),
          predicate,
          keys: keys.map((id, i) => [id, params[i]!]),
          limit: 2,
        });
        if (external && external.length > 1)
          externalFailure(target.id + ': 参照キーが一意ではありません。');
        const row = external
          ? external[0]
          : (() => {
              const query = db.prepare(
                'SELECT ' +
                  runtimeReadProjection(
                    db,
                    document,
                    target,
                    referenceFetchedFields(document, table, reference),
                  ) +
                  ' FROM ' +
                  referenceTable(db, document, target) +
                  ' AS ' +
                  quote(FIXED_WHERE_ALIAS) +
                  ' WHERE ' +
                  keys.map((key) => quote(key) + '=?').join(' AND ') +
                  (predicate.sql ? ' AND ' + predicate.sql : ''),
              );
              query.setReadBigInts(true);
              return query.get(...params, ...predicate.params);
            })();
        if (!row) continue;
        for (const id of referenceFetchedFields(document, table, reference)) {
          const field = target.fields.find((field) => field.id === id);
          if (field && !field.virtual)
            scope[(reference.alias || reference.target) + '.' + id] = wire(
              row[id],
              field.type === 'CHAR',
            );
        }
      }
    }
  }
}

/** Resolve incoming reference sources and aliases before any delete BD/BU rules. */
export function preflightDeleteGraph(db: DatabaseSync, document: ModelDocument, table: ModelTable) {
  for (const source of document.tables) {
    if (!source.references.some((ref) => ref.enforce && ref.target === table.id)) continue;
    resolveReferenceSource(db, document, source);
    for (const ref of source.references) {
      const target = document.tables.find((item) => item.id === ref.target);
      if (!target) fail('参照先がありません: ' + ref.target);
      resolveReferenceSource(db, document, target);
      if (
        target.attributes.DB &&
        externalDialect(document, target.attributes.DB) === 'postgresql' &&
        !hasSQLiteSubDbBinding(db, document.id, target.attributes.DB)
      )
        compileReferencePredicate(db, target, ref, document);
    }
  }
}

export function guardDelete(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  values: RecordValues,
) {
  for (const from of document.tables) {
    if (!from.references.some((ref) => ref.enforce && ref.target === table.id)) continue;
    // Resolve the stored physical graph in reference order. A prior alias must never
    // be mistaken for a same-named primary column, nor replay business scripts.
    const primarySources = from.references.flatMap((reference) =>
      reference.fields.flatMap((source) =>
        source.startsWith(from.id + '.')
          ? [source.slice(from.id.length + 1)]
          : source.includes('.')
            ? []
            : [source],
      ),
    );
    // A single directly mapped incoming reference can use its bound key
    // instead of scanning the entire external table. Keep the ordered scan for
    // chains, cross-type mappings and any case that needs alias resolution.
    const direct =
      from.attributes.DB &&
      externalDialect(document, from.attributes.DB) === 'postgresql' &&
      !hasSQLiteSubDbBinding(db, document.id, from.attributes.DB) &&
      from.references.length === 1
        ? from.references[0]
        : undefined;
    const incomingKeys = direct?.targetFields.length ? direct.targetFields : primaryKey(table);
    const keys = direct?.fields.map((source, i) => {
      const id = source.startsWith(from.id + '.') ? source.slice(from.id.length + 1) : source;
      const field = from.fields.find((item) => item.id === id && !item.virtual);
      const target = table.fields.find((item) => item.id === incomingKeys[i] && !item.virtual);
      if (
        !field ||
        !target ||
        field.type !== target.type ||
        !['CHAR', 'VARCHAR', 'SMALLINT', 'INTEGER', 'BIGINT'].includes(field.type) ||
        (['CHAR', 'VARCHAR'].includes(field.type) && field.size !== target.size) ||
        values[target.id] == null
      )
        return null;
      return [id, boundValue(table, target.id, values[target.id]!)] as const;
    });
    const remote = externalReferenceRows(db, document, from, {
      requested: primarySources,
      keys:
        keys?.length === incomingKeys.length && keys.every((key) => key !== null)
          ? keys
          : undefined,
      limit: 10001,
    });
    if (remote && remote.length > 10000)
      externalFailure(from.id + ': 削除時の外部参照検査が10000行を超えました。');
    const records =
      remote ??
      (() => {
        const statement = db.prepare(
          'SELECT ' +
            runtimeReadProjection(db, document, from, primarySources) +
            ' FROM ' +
            referenceTable(db, document, from),
        );
        statement.setReadBigInts(true);
        return statement.all();
      })();
    for (const record of records) {
      const scope: RecordValues = Object.fromEntries(
        from.fields
          .filter((field) => !field.virtual)
          .map((field) => [
            from.id + '.' + field.id,
            wire(record[field.id], field.type === 'CHAR'),
          ]),
      );
      for (const ref of from.references) {
        const target = document.tables.find((item) => item.id === ref.target);
        if (!target) fail('参照先がありません: ' + ref.target);
        const keys = ref.targetFields.length ? ref.targetFields : primaryKey(target);
        const sources = ref.fields.map((source) =>
          source.includes('.') ? source : from.id + '.' + source,
        );
        const keyValues = sources.map((source) => scope[source] ?? null);
        if (
          keyValues.some((value, index) => {
            const field = sourceField(document, from, sources[index]!)?.field;
            if (!field) fail('参照元の項目がありません: ' + sources[index], sources[index]);
            return missingReferenceValue(field, value);
          })
        )
          continue;
        const predicate = compileReferencePredicate(db, target, ref, document);
        const params = keyValues.map((value, i) => boundValue(target, keys[i]!, value));
        const requested = referenceFetchedFields(document, from, ref);
        const external = externalReferenceRows(db, document, target, {
          requested,
          predicate,
          keys: keys.map((id, i) => [id, params[i]!]),
          limit: 2,
        });
        if (external && external.length > 1)
          externalFailure(target.id + ': 参照キーが一意ではありません。');
        const row = external
          ? external[0]
          : (() => {
              const select = db.prepare(
                'SELECT ' +
                  runtimeReadProjection(db, document, target, requested) +
                  ' FROM ' +
                  referenceTable(db, document, target) +
                  ' AS ' +
                  quote(FIXED_WHERE_ALIAS) +
                  ' WHERE ' +
                  keys.map((key) => quote(key) + ' = ?').join(' AND ') +
                  (predicate.sql ? ' AND ' + predicate.sql : ''),
              );
              select.setReadBigInts(true);
              return select.get(...params, ...predicate.params);
            })();
        if (!row) continue;
        if (
          ref.enforce &&
          ref.target === table.id &&
          keys.every(
            (key, i) =>
              comparableSqlValue(params[i]!) ===
              comparableSqlValue(boundValue(table, key, values[key] ?? null)),
          )
        )
          throw new StorageError(from.name + 'から参照されているため削除できません。', 409);
        const fetched = new Set(referenceFetchedFields(document, from, ref));
        for (const field of target.fields.filter(
          (field) => !field.virtual && fetched.has(field.id),
        ))
          scope[(ref.alias || ref.target) + '.' + field.id] = wire(
            row[field.id],
            field.type === 'CHAR',
          );
      }
    }
  }
}
