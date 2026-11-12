import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { sqlitePath } from '../../../packages/storage/src/sqlite-path';
import {
  physicalTable,
  quoteIdentifier as q,
} from '../../../packages/storage/src/application-store';
import { e2eDataRoot } from './data-root';

/** Observation only: do not use openDatabase, whose initialization can repair
 * independent-numbering mirrors. In particular, pending journals stay pending.
 * One read transaction keeps business/audit/version comparisons coherent. */
export function observeBusiness(
  project: string,
  document: string,
  tables: string[],
  dataRoot = e2eDataRoot(),
) {
  const db = new DatabaseSync(sqlitePath(resolve(dataRoot, project, 'data.sqlite3')), {
    readOnly: true,
    timeout: 5000,
  });
  try {
    db.exec('BEGIN');
    const rows = (name: string) => db.prepare('SELECT * FROM ' + q(name) + ' ORDER BY rowid').all();
    return {
      tables: tables.map((table) => ({ table, rows: rows(physicalTable(db, document, table)) })),
      history: rows('xtea_app_history'),
      versions: rows('xtea_app_versions'),
    };
  } finally {
    db.close();
  }
}
