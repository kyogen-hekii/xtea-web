import type { DatabaseSync } from 'node:sqlite';
import { StorageError } from './errors';

const q = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const fold = (name: string) => name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/** Read only the SQLite trigger header, not SQL bodies by substring replacement.
 * SQLite silently accepts nonexistent UPDATE OF columns; preparing DML alone
 * cannot discover the resulting missing audit events. */
function header(sql: string) {
  const tokens = [
    ...sql.matchAll(
      /--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[A-Za-z_\u0080-\u{10ffff}][A-Za-z0-9_$\u0080-\u{10ffff}]*|[^\s]/gu,
    ),
  ]
    .map(([raw]) => {
      if (raw.startsWith('--') || raw.startsWith('/*')) return null;
      if (['"', "'", '`', '['].includes(raw[0]!)) {
        const quote = raw[0] === '[' ? ']' : raw[0]!;
        return { value: raw.slice(1, -1).replaceAll(quote + quote, quote), word: '' };
      }
      return { value: raw, word: raw.toUpperCase() };
    })
    .filter((token) => token !== null);
  let i = tokens.findIndex((token) => token.word === 'TRIGGER') + 1;
  if (tokens[i]?.word === 'IF') i += 3;
  i++; // Trigger name, optionally schema-qualified.
  if (tokens[i]?.value === '.') i += 2;
  if (['BEFORE', 'AFTER'].includes(tokens[i]?.word ?? '')) i++;
  else if (tokens[i]?.word === 'INSTEAD') i += 2;
  const event = tokens[i++]?.word;
  if (!['INSERT', 'UPDATE', 'DELETE'].includes(event ?? ''))
    throw new Error('トリガーのイベントを検証できません。');
  const of: string[] = [];
  if (event === 'UPDATE' && tokens[i]?.word === 'OF') {
    i++;
    while (i < tokens.length && tokens[i]!.word !== 'ON') {
      if (tokens[i]!.value !== ',') of.push(tokens[i]!.value);
      i++;
    }
  }
  return { event: event!, of };
}

/** Compile every affected database trigger without executing any DML or audit
 * effects. Includes triggers on other tables/views which refer to a changed table.
 * OLD/NEW columns, SELECT *, INSERT arity and SQL dependencies are SQLite's job.
 * Opaque functions or unsupported dependencies fail closed before publication. */
export function validateMigrationTriggers(
  db: DatabaseSync,
  onHeader?: (name: string, table: string, fields: string[]) => void,
) {
  const prepared = new Set<string>();
  for (const trigger of db
    .prepare("SELECT name,tbl_name,sql FROM sqlite_schema WHERE type='trigger'")
    .all()) {
    try {
      const table = String(trigger.tbl_name);
      const { event, of } = header(String(trigger.sql));
      const columns = db.prepare('PRAGMA table_xinfo(' + q(table) + ')').all();
      const info = db
        .prepare('PRAGMA table_list')
        .all()
        .find((item) => item.name === table && item.schema === 'main');
      const rowids = info?.type === 'table' && !info.wr ? ['rowid', 'oid', '_rowid_'] : [];
      const names = new Set([...columns.map((column) => fold(String(column.name))), ...rowids]);
      for (const field of of)
        if (!names.has(fold(field))) throw new Error('UPDATE OF の項目がありません: ' + field);
      onHeader?.(String(trigger.name), table, of);
      const key = table + '\0' + event;
      if (prepared.has(key)) continue;
      const writable = columns
        .filter((column) => !column.hidden)
        .map((column) => String(column.name));
      for (const alias of rowids)
        if (!writable.some((name) => fold(name) === alias)) writable.push(alias);
      const sql =
        event === 'INSERT'
          ? 'INSERT INTO ' + q(table) + ' DEFAULT VALUES'
          : event === 'DELETE'
            ? 'DELETE FROM ' + q(table)
            : 'UPDATE ' +
              q(table) +
              ' SET ' +
              writable.map((column) => q(column) + '=' + q(column)).join(',');
      db.prepare('EXPLAIN ' + sql);
      prepared.add(key);
    } catch (error) {
      throw new StorageError(
        'トリガー ' +
          trigger.name +
          ': 移行後の依存を検証できません: ' +
          (error instanceof Error ? error.message : String(error)),
        422,
      );
    }
  }
}
