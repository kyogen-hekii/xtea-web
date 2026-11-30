import type { DatabaseSync } from 'node:sqlite';
import {
  driverPromptTrim,
  javaDoubleString,
  primaryKey,
  type ModelDocument,
  type ModelField,
} from '@xtea/model';
import { exactDecimalCanonical } from './application-decimal';
import { assertRuntimeReadFields } from './application-reference-table';
import { bindQueryValue } from './application-sql';
import { physicalTable } from './application-store';
import { executeTableOperator, type OperatorRequest } from './application-table-operator';
import { isTerminalHostError, terminalHostError, webLimitRefusal } from './errors';
import { executeWorkspaceOperator } from './sqlite-workspace-image';

const strings = new Set(['CHAR', 'VARCHAR', 'TEXT', 'LONG VARCHAR']);
const integers = new Set(['SMALLINT', 'INTEGER', 'BIGINT']);
const reals = new Set(['REAL', 'FLOAT', 'DOUBLE', 'DOUBLE PRECISION']);
const decimals = new Set(['DECIMAL', 'NUMERIC']);
const temporals = new Set(['DATE', 'TIME', 'TIMESTAMP']);
const unsupported = () =>
  terminalHostError(new Error('copyTableRecords: この複写定義・値には対応していません。'));
const request = (table: string, operation: string): OperatorRequest => ({
  table,
  operation,
  keys: [],
  order: '',
  fields: '',
  distinct: false,
});

type CopyLane = {
  view: <T>(work: (db: DatabaseSync) => T) => T;
  commit: () => void | Promise<void>;
  rollback: () => void;
  wrote: (count: number) => void;
};

/** Source snapshot and compatibility admission complete before REPLACE's first
 * delete/commit. Only the owning execution may commit or rewind a Session. */
export async function copySessionTable(
  lane: CopyLane,
  document: ModelDocument,
  functionId: string,
  args: unknown[],
) {
  const [from, into, mode, count = 0, each = true] = args;
  if (args.length < 3 || args.length > 5) throw unsupported();
  if (mode !== 'REPLACE' && mode !== 'ADD' && mode !== 'MERGE') return -1;
  if (
    typeof count !== 'number' ||
    !Number.isInteger(count) ||
    count < -2147483648 ||
    count > 2147483647 ||
    typeof each !== 'boolean'
  )
    throw unsupported();
  const source = document.tables.find((table) => table.id === from);
  const target = document.tables.find((table) => table.id === into);
  if (!source || !target) {
    lane.rollback();
    return -1;
  }
  if (target.attributes.DB) return -1;
  if (source === target) throw unsupported();
  const sourceFields = source.fields.filter((field) => !field.virtual);
  const targetFields = target.fields.filter((field) => !field.virtual);
  const common: ModelField[] = [];
  for (const dest of targetFields) {
    const src = sourceFields.find((field) => field.id === dest.id);
    if (!src) {
      if (!dest.nullable) return -1;
      continue;
    }
    if (src.type !== dest.type || (['CHAR', 'TEXT'].includes(src.type) && src.size > dest.size))
      return -1;
    common.push(dest);
  }
  const pk = primaryKey(target);
  if (
    !common.length ||
    (mode === 'MERGE' && (!pk.length || pk.some((key) => !common.some((f) => f.id === key))))
  )
    throw unsupported();
  if (
    common.some(
      ({ id, type, attributes }) =>
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(id) ||
        attributes.PhysicalID ||
        sourceFields.find((field) => field.id === id)?.attributes.PhysicalID ||
        ![strings, integers, reals, decimals, temporals].some((set) => set.has(type)),
    )
  )
    throw unsupported();
  function execute(db: DatabaseSync, input: OperatorRequest, rawRows?: true) {
    const options = { literalValues: true as const, rawRows };
    return (
      executeWorkspaceOperator(db, { input, functionId, ...options }) ??
      executeTableOperator(db, document, input, functionId, options)
    );
  }
  const ids = common.map(({ id }) => id);
  const snapshot = lane.view((db) => {
    // Never let a mapped/local alias turn REPLACE into a destructive self-copy.
    // A declared sub-DB read goes through the independent read-only projection.
    const destination = physicalTable(db, document.id, target.id);
    if (
      !source.attributes.DB &&
      physicalTable(db, document.id, source.id).toLowerCase() === destination.toLowerCase()
    )
      throw unsupported();
    assertRuntimeReadFields(db, document, source, ids);
    assertRuntimeReadFields(
      db,
      document,
      target,
      targetFields.map((f) => f.id),
    );
    return execute(db, { ...request(source.id, 'SELECT'), fields: ids.join(',') }, true);
  });
  if (!Array.isArray(snapshot)) throw unsupported();
  // The original SELECT has no ORDER BY. A truncated prefix would invent
  // which rows survive on an engine with a different scan plan (D16(a)).
  if (count > 0 && count < snapshot.length)
    throw terminalHostError(
      new Error('copyTableRecords: 順序未指定の表複写では一部の行を選択できません。'),
    );
  if (snapshot.length > (each ? 100 : 1000))
    throw webLimitRefusal('copyTableRecords: 複写件数が上限を超えています。');
  const rows = snapshot.map((row) =>
    Object.fromEntries(
      common.map(({ id, type }) => {
        const raw: unknown = row[id];
        if (raw !== null && typeof raw !== 'string') throw unsupported();
        const value = driverPromptTrim(raw ?? '');
        // Legacy TableOperator interprets already-quoted input and repeated
        // apostrophes as SQL literals. Refuse such data rather than reinterpret it.
        if (
          strings.has(type) &&
          (value.includes("''") || (value.startsWith("'") && value.endsWith("'")))
        )
          throw unsupported();
        if (integers.has(type)) {
          if (value && !/^[+-]?\d+$/.test(value)) throw unsupported();
          return [id, value || '0'];
        }
        if (decimals.has(type)) {
          // XFUtility.getTableOperationValue parses DECIMAL as a Java Double.
          // Only accept values we can prove are unchanged through that path;
          // do not silently round or implement a different exact-value copy.
          const original = exactDecimalCanonical(value || '0')!;
          const approximate = Number(original);
          if (
            !Number.isFinite(approximate) ||
            original.replace(/[-.]/g, '').replace(/^0+|0+$/g, '').length > 15 ||
            exactDecimalCanonical(javaDoubleString(approximate)) !== original
          )
            throw terminalHostError(
              new Error('copyTableRecords: DECIMAL/NUMERICの精度を維持できません。'),
            );
          return [id, original];
        }
        if (reals.has(type)) {
          if (value && !Number.isFinite(Number(value))) throw unsupported();
          return [id, value || '0'];
        }
        if (temporals.has(type) && value === 'CURRENT_TIMESTAMP') throw unsupported();
        return [id, value];
      }),
    ),
  );
  const mergeKeys = new Set<string>();
  for (const row of rows) {
    // Compile value admission for the entire set before the first checkpoint.
    const bound = new Map(
      common.map((field) => {
        const value = row[field.id]!;
        return [
          field.id,
          temporals.has(field.type) && !value ? null : bindQueryValue(field, value),
        ];
      }),
    );
    if (mode === 'MERGE') {
      if (pk.some((key) => !row[key])) throw unsupported();
      const key = JSON.stringify(pk.map((id) => String(bound.get(id))));
      if (mergeKeys.has(key)) throw unsupported(); // arbitrary last row would win
      mergeKeys.add(key);
    }
  }

  function write(db: DatabaseSync, input: OperatorRequest) {
    let n;
    try {
      n = execute(db, input);
    } catch (error) {
      if (
        !isTerminalHostError(error) &&
        error instanceof Error &&
        'errcode' in error &&
        typeof error.errcode === 'number' &&
        (error.errcode & 0xff) === 19
      )
        return -1;
      throw error;
    }
    if (typeof n !== 'number') throw unsupported();
    lane.wrote(n);
    return n;
  }
  if (mode === 'REPLACE') {
    if (lane.view((db) => write(db, request(target.id, 'DELETE'))) < 0) {
      lane.rollback();
      return -1;
    }
    if (each) await lane.commit();
  }
  for (const values of rows) {
    const n = lane.view((db) => {
      if (mode === 'MERGE') {
        const keys = pk.map((field, i) => ({
          field,
          value: values[field]!,
          prefix: i ? 'AND' : '',
          postfix: '',
        }));
        const found = execute(db, { ...request(target.id, 'COUNT'), keys });
        if (found === 1) return write(db, { ...request(target.id, 'UPDATE'), keys, values });
        if (found !== 0) throw unsupported();
      }
      return write(db, { ...request(target.id, 'INSERT'), values });
    });
    if (n !== 1) {
      lane.rollback();
      return -1;
    }
    if (each) await lane.commit();
  }
  return rows.length;
}
