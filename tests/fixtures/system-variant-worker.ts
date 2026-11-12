import { readFileSync } from 'node:fs';
import { applicationSchema } from '@xtea/model';
import { openDatabase, endTransaction } from '../../packages/storage/src/sqlite';
import { setSystemVariant } from '../../packages/storage/src/application-system-variants';

const [path, definition, value = '41', mode = 'hold'] = process.argv.slice(2);
const document = applicationSchema.parse(JSON.parse(readFileSync(definition!, 'utf8')))
  .documents[0]!;
const db = openDatabase(path!);
db.exec('BEGIN IMMEDIATE');
setSystemVariant(db, document, 'COUNT', value);
if (mode === 'finish') {
  endTransaction(db, false);
  db.close();
  process.stdout.write('durable\n');
} else {
  // The parent force-stops only after independent commit and uncommitted mirror.
  // No close/rollback hook can run.
  process.stdout.write('durable\n');
  setInterval(() => {}, 1000);
}
