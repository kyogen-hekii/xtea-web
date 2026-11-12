import { readFileSync } from 'node:fs';
import { applicationSchema } from '@xtea/model';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { getNextNumber } from '../../packages/storage/src/application-numbering';

const [path, definition, id] = process.argv.slice(2);
const document = applicationSchema.parse(JSON.parse(readFileSync(definition!, 'utf8')))
  .documents[0]!;
const db = openDatabase(path!);
// Test-owned process: readiness/release, never elapsed-time synchronization.
process.stdin.once('data', () => {
  try {
    process.stdout.write(JSON.stringify(getNextNumber(db, document, id!)) + '\n');
  } finally {
    db.close();
  }
});
process.stdout.write('READY\n');
