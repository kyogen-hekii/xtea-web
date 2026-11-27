import { randomUUID } from 'node:crypto';
import { constants as c, type DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { deserialize, serialize } from 'node:v8';
import { quoteIdentifier as q } from './application-store';
import { wire } from './application-record-values';
import { withSqlPolicy } from './connection-sql-policy';
import { StorageError } from './errors';

export const externalTriggerTableId = (name: string) => '@sqlite:' + name;
const operations = new Map<number, Operation>([
  [c.SQLITE_INSERT, 'INSERT'],
  [c.SQLITE_UPDATE, 'UPDATE'],
  [c.SQLITE_DELETE, 'DELETE'],
]);
type Operation = 'INSERT' | 'UPDATE' | 'DELETE';
type Image = SQLOutputValue[];
export type TriggerRelation = {
  name: string;
  columns: string[];
  rowid?: string;
  business?: { id: string; key: (row: Image) => string };
};
type Trigger = { name: string; tbl_name: string; sql: string };
type Effect = {
  relation: TriggerRelation;
  op: Operation;
  before: Image | null;
  after: Image | null;
};
const journal = 'xtea_workspace_trigger_effects';
const pack = 'xtea_workspace_pack_row';

function triggers(db: DatabaseSync) {
  return db
    .prepare("SELECT name,tbl_name,sql FROM main.sqlite_schema WHERE type='trigger' ORDER BY rowid")
    .all() as Trigger[];
}

// The order of programs on distinct tables is immaterial. Within one table SQLite
// uses the saved registration order (including order among programs for the same event).
const orderedPrograms = (programs: Trigger[]) =>
  programs.toSorted((a, b) => (a.tbl_name < b.tbl_name ? -1 : Number(a.tbl_name > b.tbl_name)));

function sqliteWords(sql: string) {
  return (
    sql.match(
      /--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[\p{L}_][\p{L}\p{N}_$]*|[^\s]/gu,
    ) ?? []
  )
    .filter((word) => !word.startsWith('--') && !word.startsWith('/*'))
    .map((word) => word.toUpperCase());
}

export function hasRollbackConflict(sql: string) {
  const words = sqliteWords(sql);
  return words.some(
    (word, i) => word === 'ON' && words[i + 1] === 'CONFLICT' && words[i + 2] === 'ROLLBACK',
  );
}

function unsupportedProgram(sql: string) {
  // RAISE(ROLLBACK) bypasses savepoints. A main-table rowid is not a model key,
  // and SQLite's INSERT authorizer does not report the assigned column names.
  return sqliteWords(sql).some(
    (word) =>
      word === 'ROLLBACK' ||
      ['ROWID', '_ROWID_', 'OID'].includes(word.replace(/^['"`\[]|['"`\]]$/g, '')),
  );
}

function rowids(db: DatabaseSync, { name, columns, rowid }: TriggerRelation) {
  const statement = db.prepare(
    `SELECT ${q(rowid!)},${columns.map(q)} FROM main.${q(name)} ORDER BY ${q(rowid!)}`,
  );
  statement.setReadBigInts(true);
  statement.setReturnArrays(true);
  return statement.all();
}

/** Trigger-authored SQL executes only on the private pager. A TEMP journal records actual row
 * operations in the same savepoint, including effects the session extension cannot see (rowid-only
 * tables and net-zero changes). No statement text from a trigger body is replayed at settlement. */
export class WorkspaceTriggerEffects {
  readonly #programs: Trigger[];
  readonly #sources: Set<string>;
  readonly #relations = new Map<string, TriggerRelation>();
  readonly #recorders = new Set<string>();

  constructor(
    readonly base: DatabaseSync,
    readonly local: DatabaseSync,
    relations: TriggerRelation[],
  ) {
    this.#programs = triggers(base);
    this.#sources = new Set();
    const safeOrder = isDeepStrictEqual(
      orderedPrograms(this.#programs),
      orderedPrograms(triggers(local)),
    );
    if (
      safeOrder &&
      !this.#programs.some(({ name }) => name.toLowerCase().startsWith('xtea_workspace_'))
    )
      for (const { name, tbl_name, sql } of this.#programs)
        if (relations.some((rel) => rel.name === tbl_name) && !unsupportedProgram(sql))
          this.#sources.add(name);
    local.exec(`CREATE TEMP TABLE ${journal}(t TEXT, op TEXT, before BLOB, after BLOB)`);
    local.function(pack, { varargs: true, useBigIntArguments: true }, (...args) => serialize(args));
    for (const rel of relations) {
      if (rel.rowid && !isDeepStrictEqual(rowids(base, rel), rowids(local, rel))) continue;
      this.#relations.set(rel.name, rel);
    }
  }

  #installRecorders() {
    let i = 0;
    for (const rel of this.#relations.values()) {
      i++;
      for (const op of operations.values()) {
        const trigger = `xtea_workspace_effect_${i}_${op}`;
        this.#recorders.add(trigger);
        const image = (prefix: string) =>
          `${pack}(${[...(rel.rowid ? [rel.rowid] : []), ...rel.columns]
            .map((column) => `${prefix}.${q(column)}`)
            .join(',')})`;
        this.local.exec(`CREATE TEMP TRIGGER ${trigger} AFTER ${op} ON main.${q(rel.name)} BEGIN
          INSERT INTO ${journal} VALUES ('${rel.name.replaceAll("'", "''")}','${op}',
            ${op === 'INSERT' ? 'NULL' : image('old')},${op === 'DELETE' ? 'NULL' : image('new')}); END`);
      }
    }
  }

  #capturing = false;

  #effects(mark = 0n): Effect[] {
    return this.local
      .prepare(`SELECT * FROM ${journal} WHERE rowid>? ORDER BY rowid`)
      .all(mark)
      .map((row) => ({
        relation: this.#relations.get(String(row.t))!,
        op: row.op as Operation,
        before: row.before === null ? null : (deserialize(row.before as Uint8Array) as Image),
        after: row.after === null ? null : (deserialize(row.after as Uint8Array) as Image),
      }));
  }

  run<T>(
    target: string,
    document: string,
    functionId: string,
    key: string,
    operation: Operation,
    run: (db: DatabaseSync) => T,
    isCounter: (source: string) => boolean,
  ): T {
    const refuse = (why: string): never => {
      throw new StorageError('Unsupported workspace trigger: ' + why, 422);
    };
    if (
      this.#capturing ||
      !this.#relations.get(target)?.business ||
      this.#programs.some(({ tbl_name, name }) => tbl_name === target && !this.#sources.has(name))
    )
      refuse(target);
    const mark = this.local.prepare(`SELECT coalesce(max(rowid),0) AS n FROM ${journal}`);
    mark.setReadBigInts(true);
    const since = mark.get()!.n as bigint;
    const functions = new Set(
      this.local
        .prepare('PRAGMA function_list')
        .all()
        .filter((row) => row.builtin === 0)
        .map((row) => row.name),
    );
    let refused: string | undefined;
    const deny = (reason: string) => {
      refused ??= reason;
      return c.SQLITE_DENY;
    };
    this.local.exec('SAVEPOINT xtea_trigger_statement');
    this.#capturing = true;
    try {
      this.#installRecorders();
      const result = withSqlPolicy(
        this.local,
        (code, a, b, schema, source) => {
          if (source && (this.#recorders.has(source) || isCounter(source))) return c.SQLITE_OK;
          if (source && !this.#sources.has(source)) return deny('untracked program ' + source);
          if (code === c.SQLITE_READ) {
            const read = a && schema === 'main' && this.#relations.get(a);
            if (!read) return deny('read from ' + a);
            if (
              source &&
              !read.rowid &&
              b?.toLowerCase() === 'rowid' &&
              !read.columns.some((column) => column.toLowerCase() === 'rowid')
            )
              return deny('rowid dependency on ' + a);
          } else if (operations.has(code)) {
            if (schema !== 'main' || !a || (source ? !this.#relations.has(a) : a !== target))
              return deny('write to ' + a);
          } else if (
            code === c.SQLITE_PRAGMA &&
            source === null &&
            schema === 'main' &&
            a === 'table_xinfo' &&
            b &&
            this.#relations.has(b)
          ) {
            // The session preupdate hook prepares this read while sqlite3_step is running.
            return c.SQLITE_OK;
          } else if (code === c.SQLITE_FUNCTION) {
            if (
              source &&
              (functions.has(b) ||
                ['load_extension', 'changes', 'total_changes', 'last_insert_rowid'].includes(
                  b ?? '',
                ))
            )
              return deny('function ' + b);
          } else if (code !== c.SQLITE_SELECT && code !== c.SQLITE_RECURSIVE) {
            return deny('unexpected SQL operation ' + code);
          }
          return c.SQLITE_OK;
        },
        () => run(this.local),
      );
      const effects = this.#effects(since);
      const version = this.local.prepare(
        'INSERT INTO xtea_app_versions VALUES (?,?,?,?) ON CONFLICT(document,table_id,record_key) DO UPDATE SET token=excluded.token',
      );
      const history = this.local.prepare('INSERT INTO xtea_app_history VALUES (?,?,?,?,?,?,?)');
      let direct = false;
      for (const { relation: rel, op, before, after } of effects) {
        const id = rel.business?.id ?? externalTriggerTableId(rel.name);
        const keyOf = rel.business?.key ?? ((row: Image) => JSON.stringify([String(row[0])]));
        const oldKey = before && keyOf(before);
        const newKey = after && keyOf(after);
        if (
          !direct &&
          rel.name === target &&
          op === operation &&
          (newKey ?? oldKey) === key &&
          (oldKey === null || newKey === null || oldKey === newKey)
        ) {
          direct = true;
          continue; // The generated writer enlists this row's normal version and audit.
        }
        for (const touched of new Set([oldKey, newKey]))
          if (touched !== null) version.run(document, id, touched, randomUUID());
        const audit = (row: Image | null) =>
          row === null
            ? null
            : JSON.stringify({
                table: id,
                key: JSON.parse(keyOf(row)) as unknown,
                values: Object.fromEntries(
                  rel.columns.map((column, i) => [column, wire(row[i + (rel.rowid ? 1 : 0)])]),
                ),
              });
        history.run(
          randomUUID(),
          document,
          functionId,
          'trigger-' + op.toLowerCase(),
          new Date().toISOString(),
          audit(before),
          audit(after),
        );
      }
      for (const recorder of this.#recorders) this.local.exec(`DROP TRIGGER temp.${q(recorder)}`);
      this.local.exec('RELEASE xtea_trigger_statement');
      return result;
    } catch (error) {
      if (this.local.isTransaction)
        this.local.exec('ROLLBACK TO xtea_trigger_statement; RELEASE xtea_trigger_statement');
      if (refused) refuse(refused);
      throw error;
    } finally {
      this.#recorders.clear();
      this.#capturing = false;
    }
  }

  validate(main: DatabaseSync) {
    if (!isDeepStrictEqual(orderedPrograms(this.#programs), orderedPrograms(triggers(main))))
      return 'trigger order';
    for (const rel of this.#relations.values()) {
      if (rel.rowid && !isDeepStrictEqual(rowids(this.base, rel), rowids(main, rel)))
        return rel.name;
    }
  }

  prepare() {
    const effects = this.#effects();
    const touched = new Set(effects.map(({ relation }) => relation.name));
    const programs = this.#programs.filter(({ tbl_name }) => touched.has(tbl_name));
    const external = effects.filter(({ relation }) => !!relation.rowid);
    return {
      external,
      externalTables: new Set(external.map(({ relation }) => relation.name)),
      apply: (main: DatabaseSync, applyChangesets: () => void) => {
        // Node 24 has no ENABLE_TRIGGER db-config binding. DDL is transactional; recreate the
        // programs in original registration order (within each table) before publishing a receipt.
        for (const { name } of programs) main.exec(`DROP TRIGGER main.${q(name)}`);
        applyChangesets();
        for (const {
          relation: { name, rowid, columns },
          op,
          before,
          after,
        } of external) {
          const fields = [rowid!, ...columns].map(q);
          const where = ` WHERE ${q(rowid!)}=?`;
          const table = `main.${q(name)}`;
          const result =
            op === 'INSERT'
              ? main
                  .prepare(
                    `INSERT OR ABORT INTO ${table} (${fields}) VALUES (${fields.map(() => '?')})`,
                  )
                  .run(...after!)
              : op === 'UPDATE'
                ? main
                    .prepare(
                      `UPDATE OR ABORT ${table} SET ${fields.map((field) => `${field}=?`)}${where}`,
                    )
                    .run(...after!, before![0]!)
                : main.prepare(`DELETE FROM ${table}${where}`).run(before![0]!);
          if (Number(result.changes) !== 1)
            throw new Error('Workspace trigger replay row count mismatch: ' + name);
        }
        for (const { sql } of programs) main.exec(sql);
      },
    };
  }
}
