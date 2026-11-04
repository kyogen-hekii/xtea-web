import { constants, type DatabaseSync } from 'node:sqlite';
import { sqlTokens } from '@xtea/model';
import { withSqlPolicy } from './connection-sql-policy';
import { validateMigrationTriggers } from './application-migration-triggers';
import { StorageError } from './errors';

const q = (name: string) => '"' + name.replaceAll('"', '""') + '"';
type SchemaObject = { type: string; name: string; tbl_name: string; sql: string };
export type MigrationObjects = {
  objects: SchemaObject[];
  dependencies: Map<string, Set<string>>;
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
export function migrationObjects(db: DatabaseSync): MigrationObjects {
  const objects = db
    .prepare(
      "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE type IN ('view','trigger') ORDER BY type,name",
    )
    .all() as SchemaObject[];
  const dependencies = new Map(objects.map((object) => [object.name, new Set<string>()]));
  if (dependencies.size !== objects.length) {
    const duplicate = objects.find((object, i) =>
      objects.slice(0, i).some((other) => other.name === object.name),
    )!;
    // SQLite's authorizer reports a source name, not its kind. Do not merge
    // dependencies of a view and a trigger which share that name.
    throw new StorageError(
      '管理外オブジェクト ' +
        duplicate.name +
        ': 同名のビューとトリガーの列依存を区別できないため、構造変更を拒否しました。',
      422,
    );
  }
  withSqlPolicy(
    db,
    (code, table, column, schema, source) => {
      if (code === constants.SQLITE_READ && source && dependencies.has(source))
        dependencies.get(source)!.add(JSON.stringify([schema, table, column]));
      return constants.SQLITE_OK;
    },
    () => {
      for (const object of objects.filter((object) => object.type === 'view')) {
        try {
          db.prepare('SELECT * FROM ' + q(object.name));
        } catch (error) {
          throw new StorageError(
            'ビュー ' +
              object.name +
              ': 依存を検証できません: ' +
              (error instanceof Error ? error.message : String(error)),
            422,
          );
        }
      }
      validateMigrationTriggers(db);
    },
  );
  return { objects, dependencies };
}

export function validateMigrationObjects(db: DatabaseSync, before: MigrationObjects) {
  const after = migrationObjects(db);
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
