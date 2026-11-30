import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { primaryKey, type ModelDocument, type ModelField, type ModelTable } from '@xtea/model';
import {
  externalFailure,
  externalQuery,
  externalTarget,
  pgColumn,
  pgIdentifier,
  type ExternalTarget,
} from './external-database';

function dataType(field: ModelField) {
  const simple: Record<string, string> = {
    SMALLINT: 'smallint',
    INTEGER: 'integer',
    BIGINT: 'bigint',
    REAL: 'real',
    DOUBLE: 'double precision',
    DATE: 'date',
    BYTEA: 'bytea',
    BINARY: 'bytea',
    BLOB: 'bytea',
    TEXT: 'text',
    CLOB: 'text',
  };
  if (Object.hasOwn(simple, field.type)) return simple[field.type];
  const size = field.size,
    scale = field.scale;
  if (
    field.type === 'DECIMAL' &&
    Number.isInteger(size) &&
    Number.isInteger(scale) &&
    size > 0 &&
    size <= 1000 &&
    scale >= 0 &&
    scale <= size
  )
    return `numeric(${size},${scale})`;
  if (
    ['CHAR', 'VARCHAR'].includes(field.type) &&
    Number.isInteger(size) &&
    size > 0 &&
    size <= 10485760
  )
    return (field.type === 'CHAR' ? 'character' : 'character varying') + `(${size})`;
  if (field.type === 'TIME') return 'time without time zone';
  if (field.type === 'TIMESTAMP') return 'timestamp without time zone';
  return undefined;
}

// Internal identity for the catalog snapshot that produced a preview row.
// This deliberately isn't part of the public migration DTO.
export const previewCatalogFingerprint = new WeakMap<object, string>();

export type ExternalSchemaPlan = {
  target: ExternalTarget;
  additions: string[];
  statements: string[];
  differences: string[];
  errors: string[];
  fingerprint: string;
  unmanagedColumns: boolean;
  existing: boolean;
  destructive: boolean;
  repairs: { field: string; size?: number; nullable?: boolean }[];
  catalog: { columns: ReturnType<typeof externalQuery>['rows']; primaryKey: unknown[] };
};

/** Catalog only: no table scan, DDL, data conversion, or session SQL. */
export function inspectExternalSchema(
  target: ExternalTarget,
  previous?: ModelTable,
): ExternalSchemaPlan {
  const { table, name, connection } = target;
  const fields = table.fields.filter((field) => !field.virtual);
  const physicalId = (field: ModelField) => field.attributes.PhysicalID || field.id;
  const schemaParams = [connection.schema, name];
  const relations = externalQuery(
    target,
    `SELECT c.relkind AS kind,
      NOT (c.relhastriggers OR c.relhasrules OR c.relrowsecurity OR c.relhassubclass OR c.relispartition)
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhrelid=c.oid) AS safe_alter
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=$1 AND c.relname=$2`,
    schemaParams,
  ).rows;
  const columns = relations.length
    ? externalQuery(
        target,
        `SELECT a.attname AS name,
    pg_catalog.format_type(a.atttypid,a.atttypmod) AS type, a.attnotnull AS required,
    a.attidentity AS identity, a.attgenerated AS generated, a.atthasdef AS has_default,
    EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.refclassid='pg_catalog.pg_class'::regclass AND d.refobjid=c.oid AND d.refobjsubid=a.attnum) AS dependent
    FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=$1 AND c.relname=$2 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`,
        schemaParams,
      ).rows
    : [];
  const keys = relations.length
    ? externalQuery(
        target,
        `SELECT a.attname AS name
    FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid=k.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    CROSS JOIN LATERAL pg_catalog.unnest(k.conkey) WITH ORDINALITY AS x(attnum, position)
    JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum=x.attnum
    WHERE n.nspname=$1 AND c.relname=$2 AND k.contype='p' ORDER BY x.position`,
        schemaParams,
      ).rows.map((key) => key.name)
    : [];
  const plan: ExternalSchemaPlan = {
    target,
    additions: [],
    statements: [],
    differences: ['PostgreSQL: ' + target.from],
    errors: [],
    existing: !!relations.length,
    destructive: false,
    repairs: [],
    catalog: { columns, primaryKey: keys },
    unmanagedColumns: columns.some(
      (column) => !fields.some((field) => physicalId(field) === column.name),
    ),
    fingerprint: createHash('sha256')
      .update(
        JSON.stringify([
          connection.host,
          connection.port,
          connection.database,
          connection.user,
          connection.tls,
          connection.schema,
          connection.writable,
          relations,
          columns,
          keys,
        ]),
      )
      .digest('hex'),
  };
  const pk = primaryKey(table);
  const types = fields.map(dataType);
  if (!pk.length || pk.some((id) => !fields.some((field) => field.id === id))) {
    plan.errors.push('主キーは物理項目で指定してください。');
    return plan;
  }
  if (table.attributes.WebRenameFrom || fields.some((field) => field.attributes.WebRenameFrom))
    plan.errors.push('PostgreSQLの改名は未対応です。');
  if (new Set(fields.map(physicalId)).size !== fields.length)
    plan.errors.push('物理項目名が重複しています。');
  if (table.keys.some((key) => !['PK', 'FK'].includes(key.type)))
    plan.errors.push('PostgreSQLの副キーDDLは未対応です。');
  for (const [index, field] of fields.entries()) {
    pgIdentifier(physicalId(field));
    pgIdentifier(field.id);
    if (!types[index]) plan.errors.push(field.id + ': PostgreSQL物理型への対応がありません。');
    if (field.attributes.WebDefault !== undefined || field.attributes.Default)
      plan.errors.push(field.id + ': PostgreSQLの既定式は未対応です。');
  }
  const declaration = (f: ModelField, index: number) =>
    pgIdentifier(physicalId(f)) +
    ' ' +
    types[index] +
    (!f.nullable || pk.includes(f.id) ? ' NOT NULL' : '');
  if (!relations.length) {
    plan.differences.push('物理テーブルがありません。');
    if (connection.writable && !plan.errors.length)
      plan.statements.push(
        `CREATE TABLE ${target.from} (${[...fields.map(declaration), 'PRIMARY KEY (' + pk.map((id) => pgColumn(table, id)).join(', ') + ')'].join(', ')})`,
      );
    else if (!connection.writable) plan.errors.push('読取専用の接続にはテーブルを作成できません。');
    return plan;
  }
  if (relations[0]!.kind !== 'r') plan.errors.push('通常のPostgreSQLテーブル以外は未対応です。');
  const physicalKeys = pk.map((id) => physicalId(fields.find((field) => field.id === id)!));
  if (JSON.stringify(keys) !== JSON.stringify(physicalKeys))
    plan.errors.push('物理主キーの項目または順序が定義と異なります。');
  const managed =
    previous &&
    previous.attributes.DB === table.attributes.DB &&
    (previous.attributes.ModuleID || previous.id) === name
      ? previous
      : undefined;
  const mayAlter =
    !!managed &&
    connection.writable &&
    table.attributes.WebExternalAlter === 'true' &&
    relations[0]!.safe_alter === true;
  for (const prior of managed?.fields.filter((field) => !field.virtual) ?? []) {
    const name = physicalId(prior);
    const column = columns.find((item) => item.name === name);
    if (!column || fields.some((field) => physicalId(field) === name)) continue;
    if (table.attributes.WebExternalAlter !== 'true') {
      plan.differences.push(prior.id + ': 定義から除外。PostgreSQLの物理列を保持します。');
      continue;
    }
    if (
      !mayAlter ||
      column.identity ||
      column.generated ||
      column.has_default ||
      column.dependent !== false ||
      keys.includes(name)
    )
      plan.errors.push(prior.id + ': 依存、制約または物理表の構成により物理列を削除できません。');
    else {
      plan.destructive = true;
      plan.statements.push(
        `ALTER TABLE ONLY ${target.from} DROP COLUMN ${pgIdentifier(name)} RESTRICT`,
      );
    }
  }
  for (const [index, field] of fields.entries()) {
    const column = columns.find((item) => item.name === physicalId(field));
    if (!column) {
      plan.additions.push(field.id);
      if (
        connection.writable &&
        relations[0]!.safe_alter === true &&
        field.nullable &&
        types[index] &&
        !pk.includes(field.id)
      )
        plan.statements.push(`ALTER TABLE ${target.from} ADD COLUMN ${declaration(field, index)}`);
      else
        plan.errors.push(
          field.id + ': 項目が不足しています（追加は書込可能な接続のNULL可項目のみ）。',
        );
      continue;
    }
    const required = !field.nullable || pk.includes(field.id);
    const type = types[index];
    if (column.type !== type || column.required !== required) {
      const varcharWidth = /^character varying\(([1-9]\d*)\)$/.exec(String(column.type))?.[1];
      const sameFamily = !!varcharWidth && field.type === 'VARCHAR';
      const adjustType = column.type !== type;
      const adjustRequired = column.required !== required;
      const previousColumn = managed?.fields.find(
        (item) => !item.virtual && physicalId(item) === physicalId(field),
      );
      if (
        mayAlter &&
        previousColumn &&
        !pk.includes(field.id) &&
        column.dependent === false &&
        !column.identity &&
        !column.generated &&
        !column.has_default &&
        (!adjustType || (sameFamily && field.size >= Number(varcharWidth) && type))
      ) {
        plan.destructive = true;
        const prefix = `ALTER TABLE ONLY ${target.from} ALTER COLUMN ${pgColumn(table, field.id)}`;
        if (adjustType) plan.statements.push(prefix + ' TYPE ' + type);
        if (adjustRequired)
          plan.statements.push(prefix + (required ? ' SET NOT NULL' : ' DROP NOT NULL'));
      } else {
        plan.errors.push(
          field.id +
            ': 型、桁数またはNULL制約が異なります（実体: ' +
            column.type +
            ' / 定義: ' +
            type +
            '）。',
        );
        if (
          !pk.includes(field.id) &&
          !field.domainId &&
          (column.type === type || sameFamily) &&
          typeof column.required === 'boolean'
        )
          plan.repairs.push({
            field: field.id,
            ...(adjustType && sameFamily && { size: Number(varcharWidth) }),
            ...(adjustRequired && { nullable: !column.required }),
          });
      }
    }
    if (column.identity || column.generated || column.has_default)
      plan.errors.push(field.id + ': 生成列および物理既定式は未対応です。');
  }
  return plan;
}

/** Bounded server-side logical backup under the participant's exclusive relation lock.
 * Row JSON remains PostgreSQL text to avoid rounding BIGINT/NUMERIC on the host. */
export function backupExternalTables(
  directory: string,
  document: string,
  plans: ExternalSchemaPlan[],
) {
  const existing = plans.filter((plan) => plan.existing && plan.statements.length);
  if (!existing.length) return;
  try {
    if (!lstatSync(directory).isDirectory()) throw new Error();
    for (const plan of existing) {
      const { target } = plan;
      const records = externalQuery(
        target,
        `SELECT pg_catalog.to_jsonb(r)::text AS row_json FROM ONLY ${target.from} AS r LIMIT 10001`,
      ).rows;
      if (records.length > 10000 || records.some((row) => typeof row.row_json !== 'string'))
        return externalFailure(
          target.table.id + ': リモートバックアップの上限を超えたため適用できません。',
        );
      const name = join(directory, 'external-before-apply-' + randomUUID() + '.jsonl');
      const temp = name + '.pending';
      try {
        const meta = JSON.stringify({
          format: 'xtea-postgresql-relation-v1',
          document,
          connection: target.id,
          schema: target.connection.schema,
          table: target.name,
          catalog: plan.catalog,
        });
        writeFileSync(temp, [meta, ...records.map((row) => row.row_json)].join('\n') + '\n', {
          mode: 0o600,
          flag: 'wx',
          flush: true,
        });
        renameSync(temp, name);
      } finally {
        rmSync(temp, { force: true });
      }
    }
    if (process.platform !== 'win32') {
      const fd = openSync(directory, 'r');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }
  } catch (error) {
    return externalFailure(
      'リモートバックアップに失敗したため適用できません。' +
        (error instanceof Error && error.message.startsWith('外部DB:') ? ' ' + error.message : ''),
    );
  }
}

export function previousExternalTable(db: DatabaseSync, document: string, table: string) {
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='xtea_table_bindings'")
      .get()
  )
    return;
  const row = db
    .prepare('SELECT definition FROM xtea_table_bindings WHERE document=? AND table_id=?')
    .get(document, table);
  return row ? (JSON.parse(String(row.definition)) as ModelTable) : undefined;
}

export function externalSchemaPlans(db: DatabaseSync, document: ModelDocument) {
  const plans: ExternalSchemaPlan[] = [];
  const names = new Set<string>();
  for (const table of document.tables) {
    const target = externalTarget(db, document, table);
    if (!target) continue;
    const key = JSON.stringify([
      target.connection.host,
      target.connection.port,
      target.connection.database,
      target.from,
    ]);
    if (names.has(key))
      externalFailure('同じPostgreSQLテーブルを複数の定義に割り当てられません: ' + table.id);
    names.add(key);
    plans.push(inspectExternalSchema(target, previousExternalTable(db, document.id, table.id)));
  }
  return plans;
}
