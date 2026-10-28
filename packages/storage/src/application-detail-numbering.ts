import type { DatabaseSync } from 'node:sqlite';
import {
  primaryKey,
  recordAutoDetailField,
  type ModelDocument,
  type ModelTable,
  type RecordValues,
} from '@xtea/model';
import { assertMainWrite, physicalTable, quoteIdentifier as quote } from './application-store';
import { boundValue, fail } from './application-record-values';

/** XF200: the final integer compound-PK field is scoped by every preceding PK field.
 * Call only at persistence, under the same writer transaction as the INSERT. Unlike
 * AUTO_NUMBER, this sequence is part of the business transaction and rolls back.
 */
export function automaticDetailNumber(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  values: RecordValues,
): RecordValues {
  assertMainWrite(db, document.id, table, '明細内連番');
  const field = recordAutoDetailField(table);
  if (!field) {
    if (table.attributes.DetailRowNumberAuto === 'T')
      fail('明細内連番には複合主キーの末尾に整数項目が必要です。');
    return {};
  }
  if (!db.isTransaction) throw new Error('Detail numbering requires a writer transaction.');
  const prefix = primaryKey(table).slice(0, -1);
  const statement = db.prepare(
    'SELECT MAX(' +
      quote(field) +
      ') AS last FROM ' +
      quote(physicalTable(db, document.id, table.id)) +
      ' WHERE ' +
      prefix.map((id) => quote(id) + ' = ?').join(' AND '),
  );
  statement.setReadBigInts(true);
  const last = statement.get(
    ...prefix.map((id) => boundValue(table, id, values[id] ?? null)),
  )?.last;
  return { [field]: String(BigInt(last == null ? 0 : String(last)) + 1n) };
}
