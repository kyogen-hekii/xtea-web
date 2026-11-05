import { constants, type DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { sqlTokens, sqlTokenSpans } from '@xtea/model';
import { withSqlPolicy } from './connection-sql-policy';
import { validateMigrationTriggers } from './application-migration-triggers';
import { StorageError } from './errors';

const q = (name: string) => '"' + name.replaceAll('"', '""') + '"';
type SchemaObject = { type: string; name: string; tbl_name: string; sql: string };
export type MigrationObjects = {
  objects: SchemaObject[];
  dependencies: Map<string, Set<string>>;
  ignoredIndexes: Set<string>;
};

/** One schema-wide FK inventory per plan, not a scan of every table for every
 * logical table. Include unmanaged/incoming tables outside the definition. */
export function unmanagedForeignKeys(db: DatabaseSync): Map<string, string[]> {
  const result = new Map<string, string[]>();
  const add = (name: string, text: string) => {
    const key = name.toLowerCase();
    result.set(key, [...(result.get(key) ?? []), text]);
  };
  for (const table of db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all())
    for (const foreign of db
      .prepare('PRAGMA foreign_key_list(' + q(String(table.name)) + ')')
      .all()) {
      const detail =
        table.name +
        '#' +
        foreign.id +
        ' (' +
        foreign.from +
        ' → ' +
        foreign.table +
        '.' +
        foreign.to +
        ')';
      add(String(table.name), '外部キー ' + detail);
      add(String(foreign.table), '被参照外部キー ' + detail);
    }
  return result;
}

/** SQLite owns column/FK/index identity. Lexical tokens are used only to find
 * table clauses SQLite does not expose, NEVER to guess expression references.
 * Such clauses are deliberately refused on rebuild, not rewritten or dropped. */
export function unmanagedTableClauses(
  db: DatabaseSync,
  physical: string,
  foreignKeys = unmanagedForeignKeys(db),
): string[] {
  const objects = [...(foreignKeys.get(physical.toLowerCase()) ?? [])];
  const kind = db
    .prepare('PRAGMA table_list(' + q(physical) + ')')
    .all()
    .find((table) => table.schema === 'main' && table.name === physical)?.type;
  if (kind && kind !== 'table')
    objects.push('通常テーブルではない物理オブジェクト ' + physical + ' / ' + kind);
  for (const column of db.prepare('PRAGMA table_xinfo(' + q(physical) + ')').all())
    if (column.hidden)
      objects.push(
        ([2, 3].includes(Number(column.hidden)) ? '生成列 ' : '隠し列 ') +
          physical +
          '.' +
          column.name,
      );
  for (const index of db.prepare('PRAGMA index_list(' + q(physical) + ')').all())
    if (index.origin === 'u') objects.push('UNIQUE制約 ' + index.name + ' / ' + physical);
  const sql = String(
    db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?").get(physical)?.sql ??
      '',
  );
  try {
    const tokens = sqlTokens(sql);
    let check = 0;
    for (const [at, token] of tokens.entries()) {
      const word = token.toUpperCase();
      if (word === 'CHECK') {
        const name =
          tokens[at - 2]?.toUpperCase() === 'CONSTRAINT' ? tokens[at - 1] : '#' + ++check;
        objects.push('管理外の物理CHECK ' + physical + ' / ' + name);
      }
      if (word === 'COLLATE') objects.push('照合順序 ' + physical + ' / ' + tokens[at + 1]);
      if (['AUTOINCREMENT', 'CONFLICT', 'DESC'].includes(word))
        objects.push('物理句 ' + physical + ' / ' + word);
    }
  } catch (error) {
    objects.push(
      '解析できないテーブルDDL ' +
        physical +
        ': ' +
        (error instanceof Error ? error.message : String(error)),
    );
  }
  return [...new Set(objects)];
}

/** Capture SQLite's own resolved dependencies, not substring matches. Preparation
 * invokes the real SQLite parser/compiler but does not execute a view, trigger,
 * function, DML statement, or business rule. The observer composes with and
 * restores any credential/read boundary already installed on this connection. */
export function migrationObjects(
  db: DatabaseSync,
  ignoredIndexes = new Set<string>(),
): MigrationObjects {
  const objects = (
    db
      .prepare(
        "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE type IN ('index','view','trigger') AND sql IS NOT NULL ORDER BY type,name",
      )
      .all() as SchemaObject[]
  ).filter((object) => object.type !== 'index' || !ignoredIndexes.has(object.name));
  const dependencies = new Map(objects.map((object) => [object.name, new Set<string>()]));
  const tableColumns = new Map<string, string[]>(
    db
      .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
      .all()
      .map((row) => [
        String(row.name),
        db
          .prepare('PRAGMA table_xinfo(' + q(String(row.name)) + ')')
          .all()
          .map((column) => String(column.name)),
      ]),
  );
  let indexSource: string | undefined;
  if (dependencies.size !== objects.length) {
    const duplicate = objects.find((object, i) =>
      objects.slice(0, i).some((other) => other.name === object.name),
    )!;
    // SQLite's authorizer reports a source name, not its kind. Do not merge
    // dependencies of an index/view and a trigger which share that name.
    throw new StorageError(
      '管理外オブジェクト ' +
        duplicate.name +
        ': 同名の管理外オブジェクトの列依存を区別できないため、構造変更を拒否しました。',
      422,
    );
  }
  withSqlPolicy(
    db,
    (code, table, column, schema, source) => {
      const owner = indexSource ?? source;
      if (owner && dependencies.has(owner)) {
        if (code === constants.SQLITE_READ || code === constants.SQLITE_UPDATE)
          dependencies.get(owner)!.add(JSON.stringify([schema, table, column]));
        // INSERT depends on every target value, including omitted-column defaults.
        // The authorizer reports the target table, not individual insert columns.
        if (code === constants.SQLITE_INSERT)
          for (const name of tableColumns.get(table ?? '') ?? [])
            dependencies.get(owner)!.add(JSON.stringify([schema, table, name]));
      }
      return constants.SQLITE_OK;
    },
    () => {
      for (const object of objects.filter((object) => object.type !== 'trigger')) {
        try {
          if (object.type === 'index') {
            // Reuse the shared DDL lexer for the structural header only. SQLite
            // compiles the original key expressions/WHERE; nothing is evaluated
            // or created. A fresh name avoids the existing-index short circuit.
            const spans = sqlTokenSpans(object.sql);
            const tokens = spans.map((token) => token.text);
            let at = 0;
            const need = (word: string) => {
              if (tokens[at++]?.toUpperCase() !== word) throw new Error(word + ' が必要です。');
            };
            need('CREATE');
            if (tokens[at]?.toUpperCase() === 'UNIQUE') at++;
            need('INDEX');
            if (tokens[at]?.toUpperCase() === 'IF') {
              need('IF');
              need('NOT');
              need('EXISTS');
            }
            if (!tokens[at] || tokens[at + 1]?.toUpperCase() !== 'ON')
              throw new Error('索引ヘッダーを確定できません。');
            const name = spans[at]!;
            const renamed =
              object.sql.slice(0, name.start) +
              q('xtea_inspect_' + randomUUID().replaceAll('-', '')) +
              object.sql.slice(name.end);
            indexSource = object.name;
            try {
              db.prepare(renamed);
            } finally {
              indexSource = undefined;
            }
          } else {
            const view = db.prepare('SELECT * FROM ' + q(object.name));
            tableColumns.set(
              object.name,
              view.columns().map((column) => column.name),
            );
          }
        } catch (error) {
          throw new StorageError(
            (object.type === 'view' ? 'ビュー ' : 'index ') +
              object.name +
              ': 依存を検証できません: ' +
              (error instanceof Error ? error.message : String(error)),
            422,
          );
        }
      }
      validateMigrationTriggers(db, (name, table, fields) => {
        for (const field of fields)
          dependencies.get(name)?.add(JSON.stringify(['main', table, field]));
      });
    },
  );
  return { objects, dependencies, ignoredIndexes };
}

export function validateMigrationObjects(db: DatabaseSync, before: MigrationObjects) {
  const after = migrationObjects(db, before.ignoredIndexes);
  for (const object of before.objects) {
    const current = after.objects.find(
      (item) => item.type === object.type && item.name === object.name,
    );
    if (!current || current.sql !== object.sql)
      throw new StorageError(
        object.type + ' ' + object.name + ': 管理外オブジェクトのSQLを保持できません。',
        422,
      );
    for (const dependency of before.dependencies.get(object.name) ?? [])
      if (!after.dependencies.get(object.name)?.has(dependency))
        throw new StorageError(
          object.type +
            ' ' +
            object.name +
            ': 列依存を保持できません（引用識別子の文字列化も許可しません）: ' +
            dependency,
          422,
        );
  }
}

/** A temporary missing table must not make SQLite rewrite external view/trigger
 * text while the staged table takes its original name. Do not change FK policy;
 * any incoming/outgoing physical FK already refused this rebuild at inspection. */
export function renameStagedTable(db: DatabaseSync, temporary: string, physical: string) {
  const previous = Number(db.prepare('PRAGMA legacy_alter_table').get()!.legacy_alter_table);
  db.exec('PRAGMA legacy_alter_table=ON');
  try {
    db.exec('ALTER TABLE ' + q(temporary) + ' RENAME TO ' + q(physical));
  } finally {
    db.exec('PRAGMA legacy_alter_table=' + previous);
  }
}
