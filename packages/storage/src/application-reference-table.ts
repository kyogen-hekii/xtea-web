import type { DatabaseSync } from 'node:sqlite';
import type { ModelDocument, ModelTable } from '@xtea/model';
import { physicalTable, quoteIdentifier } from './application-store';
import { resolveSubDbTable } from './subdb';

/** Read a table on its declared connection. Callers must route the entire read
 * path and independently preflight every write target before side effects. */
export function referenceTable(db: DatabaseSync, document: ModelDocument, table: ModelTable) {
  return table.attributes.DB
    ? resolveSubDbTable(db, document, table).from
    : quoteIdentifier(physicalTable(db, document.id, table.id));
}
