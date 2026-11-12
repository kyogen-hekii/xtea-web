import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import reference from '../../../docs/inventory/driver-owners-1111a-reference.json';
import { nativeOwnersFixture } from '../../../tests/fixtures/o09-native-owners';
import { ProjectStore } from './index';
import { openDatabase, endTransaction } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { getNextNumber, setNextNumber } from './application-numbering';

type Control = {
  IDNUMBER: string;
  NRCURRENT: number;
  NRNUMDIGIT: number;
  TXPREFIX: string;
  FGWITHCD: string;
  UPDCOUNTER: number;
};
function setup(imported: boolean, controls: Control[]) {
  const model = nativeOwnersFixture(imported);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-native-number-')));
  const id = store.create({ name: 'Native numbering comparison' }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const path = join(store.root, id, 'data.sqlite3');
  const definition = join(store.root, 'worker-definition.json');
  writeFileSync(definition, JSON.stringify(model.definition));
  const db = openDatabase(path);
  const table = q(physicalTable(db, model.document.id, model.numbers));
  for (const row of controls)
    db.prepare(
      'INSERT INTO ' +
        table +
        ' (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD,UPDCOUNTER) VALUES(?,?,?,?,?,?)',
    ).run(row.IDNUMBER, row.NRCURRENT, row.NRNUMDIGIT, row.TXPREFIX, row.FGWITHCD, row.UPDCOUNTER);
  const rows = () =>
    db
      .prepare('SELECT * FROM ' + table + ' ORDER BY IDNUMBER')
      .all()
      .map((row) => ({ ...row }));
  return { ...model, store, id, path, definitionPath: definition, db, table, rows };
}
function worker(path: string, definition: string, id: string) {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', resolve('tests/fixtures/o09-numbering-worker.ts'), path, definition, id],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  let output = '',
    error = '';
  let readyResolve!: () => void, readyReject!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  child.stdout.on('data', (chunk) => {
    output += chunk.toString();
    if (output.startsWith('READY\n')) readyResolve();
  });
  child.stderr.on('data', (chunk) => {
    error += chunk.toString();
  });
  const done = new Promise<string>((resolve, reject) => {
    child.on('error', (error) => {
      readyReject(error);
      reject(error);
    });
    child.on('close', (code) => {
      if (code === 0 && output.startsWith('READY\n'))
        resolve(JSON.parse(output.slice('READY\n'.length)));
      else {
        const failure = Error('Numbering worker exited ' + code + ': ' + error + output);
        readyReject(failure);
        reject(failure);
      }
    });
  });
  // Rejections stay observed even if another child's readiness fails first.
  void ready.catch(() => {});
  void done.catch(() => {});
  return { ready, done, release: () => child.stdin.end('go\n'), stop: () => child.kill() };
}
const serial = reference.binary.numberConcurrency[0]!;
const overlap = reference.binary.numberConcurrency[1]!;
const reset = reference.binary.numberConcurrency[2]!;
const missing = reference.binary.numberConcurrency[3]!;

for (const imported of [false, true]) {
  const route = imported ? 'imported' : 'Web';
  test(`O09 numbering ${route} serial original returns and control counters match`, async () => {
    const f = setup(imported, serial.before!);
    try {
      expect([
        getNextNumber(f.db, f.document, 'RACE'),
        getNextNumber(f.db, f.document, 'RACE'),
      ]).toEqual(serial.values);
      expect(f.rows()).toEqual(serial.after);
    } finally {
      f.db.close();
      await f.store.closeExecutions();
    }
  });
  test(`O09 numbering ${route} records native overlap duplicates versus ADR0004 atomic reservations`, async () => {
    const f = setup(imported, overlap.before!);
    f.db.close();
    const children = [
      worker(f.path, f.definitionPath, 'RACE'),
      worker(f.path, f.definitionPath, 'RACE'),
    ];
    try {
      await Promise.all(children.map((child) => child.ready));
      children.forEach((child) => child.release());
      const values = (await Promise.all(children.map((child) => child.done))).sort();
      expect(overlap.values).toEqual(['T007', 'T007']);
      expect(values).toEqual(serial.values);
      const observer = openDatabase(f.path);
      try {
        const actual = observer
          .prepare('SELECT * FROM ' + q(physicalTable(observer, f.document.id, f.numbers)))
          .all()
          .map((row) => ({ ...row }));
        expect(actual).toEqual(serial.after);
        expect(overlap.after?.[0]).toMatchObject({ NRCURRENT: 8, UPDCOUNTER: 1 });
      } finally {
        observer.close();
      }
    } finally {
      children.forEach((child) => child.stop());
      await Promise.allSettled(children.map((child) => child.done));
      await f.store.closeExecutions();
    }
  }, 30000);
  test(`O09 numbering ${route} reset and caller cancellation retain independently committed control values`, async () => {
    const f = setup(imported, [{ ...reset.afterReset![0]!, NRCURRENT: 9, UPDCOUNTER: 0 }]);
    try {
      const pending = q(physicalTable(f.db, f.document.id, f.pending));
      f.db.exec('BEGIN IMMEDIATE; INSERT INTO ' + pending + ' VALUES(1)');
      setNextNumber(f.db, f.document, 'PLAIN', 41);
      expect(f.rows()).toEqual(reset.afterReset);
      endTransaction(f.db, false);
      expect(getNextNumber(f.db, f.document, 'PLAIN')).toBe(reset.value);
      expect(f.rows()).toEqual(reset.after);
      expect(f.db.prepare('SELECT * FROM ' + pending).all()).toEqual(reset.businessRows);
    } finally {
      if (f.db.isTransaction) endTransaction(f.db, false);
      f.db.close();
      await f.store.closeExecutions();
    }
  });
  test.fails(`O09-1111A-04 ${route} missing numbering ID returns the captured native empty string`, async () => {
    const f = setup(imported, missing.controlRows!);
    try {
      expect(missing.value).toBe('');
      expect(getNextNumber(f.db, f.document, 'ABSENT')).toBe(missing.value);
      expect(f.rows()).toEqual(missing.controlRows);
    } finally {
      f.db.close();
      await f.store.closeExecutions();
    }
  });
}
