import { readFileSync } from 'node:fs';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { getNextNumber, setNextNumber } from '../../packages/storage/src/application-numbering';
import { applicationSchema } from '@xtea/model';

const [path, definition, mode] = process.argv.slice(2);
const document = applicationSchema.parse(JSON.parse(readFileSync(definition!, 'utf8')))
  .documents[0]!;
const db = openDatabase(path!);
if (mode === 'set-rollback') {
  db.exec('BEGIN IMMEDIATE');
  setNextNumber(db, document, 'PLAIN', 42);
  db.exec('ROLLBACK');
  db.close();
  process.exit(0);
}
if (mode === 'crash') {
  db.exec('BEGIN IMMEDIATE');
  const number = getNextNumber(db, document, 'PLAIN');
  process.stdout.write(JSON.stringify([number]));
  // Exit without COMMIT, ROLLBACK or close: the next process must recover the reservation.
  process.exit(17);
}
try {
  const numbers = Array.from({ length: 8 }, () => getNextNumber(db, document, 'PLAIN'));
  process.stdout.write(JSON.stringify(numbers));
} finally {
  db.close();
}
