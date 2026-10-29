import { e2eDataRoot } from './data-root';
import { resolve } from 'node:path';
import { openDatabase } from '../../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as q,
} from '../../../packages/storage/src/application-store';

/** Committed business values, audit and record revisions; volatile VM logs are separate. */
export function businessSnapshot(id: string, document: string, tables: string[]) {
  const db = openDatabase(resolve(e2eDataRoot(), id, 'data.sqlite3'));
  try {
    return [
      ...tables.map((table) => physicalTable(db, document, table)),
      'xtea_app_history',
      'xtea_app_versions',
    ].map((table) => [table, db.prepare('SELECT * FROM ' + q(table) + ' ORDER BY rowid').all()]);
  } finally {
    db.close();
  }
}

/** Committed rows for just the named business tables, without audit or versions.
 * An independent-server test can supply its own isolated data root. */
export function committedRows(
  id: string,
  document: string,
  tables: string[],
  dataRoot = e2eDataRoot(),
) {
  const db = openDatabase(resolve(dataRoot, id, 'data.sqlite3'), true);
  try {
    return tables.map((table) => ({
      table,
      rows: db
        .prepare('SELECT * FROM ' + q(physicalTable(db, document, table)) + ' ORDER BY rowid')
        .all(),
    }));
  } finally {
    db.close();
  }
}
