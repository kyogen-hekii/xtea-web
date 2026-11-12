import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ProjectStore } from '../../../packages/storage/src/index';
import { openDatabase } from '../../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as q,
} from '../../../packages/storage/src/application-store';
import { getNextNumber } from '../../../packages/storage/src/application-numbering';
import { numberingFixture } from '../../fixtures/numbering';
import { observeBusiness } from './o01-observe';

// Browser-support unit: run explicitly with node --import tsx --test, outside
// Vitest's production/unit input graph (docs/gate.md browser input boundary).
test('O01 observation leaves a pending numbering journal, mirrored values, audit and versions unrepaired', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-o01-observer-'));
  const store = new ProjectStore(root);
  const project = store.create({ name: 'Read-only observer probe' }).id;
  const model = numberingFixture('ObserverNumbers');
  store.saveApplication(project, 0, model.definition);
  store.applyApplication(project, 1, model.document.id);
  const path = join(root, project, 'data.sqlite3');
  const tables = [model.numbers.id, model.rows.id];
  const observe = () => observeBusiness(project, model.document.id, tables, root);
  let db = openDatabase(path);
  try {
    const control = q(physicalTable(db, model.document.id, model.numbers.id));
    db.prepare(
      'INSERT INTO ' +
        control +
        ' (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,?,?,?,?)',
    ).run('PLAIN'.padEnd(16), 9, 1, 'P', 'F');
    const before = observe();
    db.exec('BEGIN IMMEDIATE');
    assert.equal(getNextNumber(db, model.document, 'PLAIN'), 'P9');
    // A process can roll back its main-DB mirror after the independent journal
    // committed. Do not use normal rollback cleanup, which deliberately recovers.
    db.exec('ROLLBACK');
    db.close();
    const mainBytes = readFileSync(path);
    const journalBytes = readFileSync(path + '.numbers');
    assert.deepEqual(observe(), before);
    assert.deepEqual(observe(), before); // repeated observations do not repair either
    assert.deepEqual(readFileSync(path), mainBytes);
    assert.deepEqual(readFileSync(path + '.numbers'), journalBytes);
    // Positive contrast: an intentional writable reopen really does replay the
    // reservation, so the preceding unchanged observation is not a vacuous test.
    db = openDatabase(path);
    const recovered = observe();
    assert.equal(recovered.tables[0]!.rows[0]!.NRCURRENT, 1);
    assert.equal(recovered.history.length, before.history.length + 1);
    assert.equal(recovered.versions.length, before.versions.length + 1);
    assert.notDeepEqual(recovered, before);
  } finally {
    if (db.isOpen) db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
