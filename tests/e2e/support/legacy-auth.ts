import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { legacyAuthFixture } from '../../fixtures/legacy-auth';
import type { legacyReferenceFixture } from '../../fixtures/legacy-auth-compat';
import type { legacyRuntimeReadFixture } from '../../fixtures/legacy-auth-runtime-reads';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../../packages/storage/src/application-store';
import { e2eDataRoot } from './data-root';

/** Browser-only source-data seed, never production authentication or identity. */
export function seedLegacyAuth(
  project: string,
  fixture: Pick<
    ReturnType<typeof legacyAuthFixture>,
    'document' | 'users' | 'categories' | 'variants'
  >,
) {
  const db = new DatabaseSync(join(e2eDataRoot(), project, 'data.sqlite3'));
  try {
    db.prepare(
      `INSERT INTO ${quote(physicalTable(db, fixture.document.id, fixture.users.id))}(IDUSER,TXPASSWORD,DTVALID,DTEXPIRE,TXNAME,NREMPLOYEE,TXEMAIL,TXMENUS) VALUES(?,?,?,?,?,?,?,?)`,
    ).run(
      'alice',
      '5f4dcc3b5aa765d61d8327deb882cf99',
      '2020-01-01',
      null,
      'Alice',
      '007',
      'alice@example.test',
      'MAIN',
    );
    db.prepare(
      `INSERT INTO ${quote(physicalTable(db, fixture.document.id, fixture.users.id))}(IDUSER,TXPASSWORD,DTVALID,DTEXPIRE,TXNAME,NREMPLOYEE,TXEMAIL,TXMENUS) VALUES(?,?,?,?,?,?,?,?)`,
    ).run('bobby', 'unknown-digest', '2020-01-01', null, 'Bobby', '', '', '');
    db.prepare(
      `INSERT INTO ${quote(physicalTable(db, fixture.document.id, fixture.categories.id))}(IDUSERKUBUN) VALUES(?)`,
    ).run('KBCALENDAR');
    db.prepare(
      `INSERT INTO ${quote(physicalTable(db, fixture.document.id, fixture.variants.id))}(IDVARIANT,TXVALUE) VALUES(?,?)`,
    ).run('LOGIN_PERMITTED', 'T');
  } finally {
    db.close();
  }
}

export function seedLegacyRuntimeReads(
  project: string,
  fixture: ReturnType<typeof legacyRuntimeReadFixture>,
) {
  seedLegacyAuth(project, fixture);
  const db = new DatabaseSync(join(e2eDataRoot(), project, 'data.sqlite3'));
  try {
    db.prepare(
      `INSERT INTO ${quote(physicalTable(db, fixture.document.id, fixture.groups.id))}(ID) VALUES(1)`,
    ).run();
    db.prepare(
      `INSERT INTO ${quote(physicalTable(db, fixture.document.id, fixture.table.id))}(GROUP_ID,ID,OWNER,NOTE) VALUES(1,1,'alice','before')`,
    ).run();
  } finally {
    db.close();
  }
}

export function seedLegacyReferenceWork(
  project: string,
  fixture: ReturnType<typeof legacyReferenceFixture>,
) {
  seedLegacyAuth(project, fixture);
  const db = new DatabaseSync(join(e2eDataRoot(), project, 'data.sqlite3'));
  try {
    db.prepare(
      `INSERT INTO ${quote(physicalTable(db, fixture.document.id, fixture.table.id))}(ID,OWNER) VALUES(?,?)`,
    ).run(1, 'alice');
  } finally {
    db.close();
  }
}
