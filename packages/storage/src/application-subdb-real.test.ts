import { expect, test } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { newDocument, newField, newFunction, newTable } from '@xtea/model';
import { ProjectStore } from './index';
import { subDbPath, subDbTableBindingName, validateAppliedSubDbSchemas } from './subdb';
import { executeTableOperator } from './application-table-operator';

for (const canonical of [false, true])
  test(`RV-03 sub-DB REAL 1.1 ${canonical ? 'binary32 display and EQ agree' : 'binary64 is refused unchanged'}`, () => {
    const root = mkdtempSync(join(tmpdir(), 'e18-real-'));
    const store = new ProjectStore(root);
    const id = store.create({ name: 'REAL representation' }).id;
    const document = newDocument('runtime', 'RealSnapshot', 'REAL snapshot');
    document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
    const table = newTable('MEASURE', 'Measurement');
    table.attributes = { DB: 'READ', UpdateCounter: '*NONE' };
    table.fields = [
      { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
      { ...newField('VALUE', 'Value'), type: 'REAL', size: 0 },
    ];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables = [table];
    const list = newFunction('Browse', table, 'XF100');
    list.filters = [{ source: 'MEASURE.VALUE', caption: 'Value', visible: true, options: 'EQ' }];
    document.functions = [list];
    store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
    const source = join(root, 'source.sqlite');
    const writer = new DatabaseSync(source);
    writer.exec('CREATE TABLE MEASURE(ID INTEGER PRIMARY KEY,VALUE REAL)');
    writer.prepare('INSERT INTO MEASURE VALUES(1,?)').run(canonical ? Math.fround(1.1) : 1.1);
    writer.close();
    const binding = store.bindSubDb(id, 'READ', source, document.id);
    const snapshot = join(root, id, subDbPath(binding));
    const before = readFileSync(snapshot);
    const db = new DatabaseSync(join(root, id, 'data.sqlite3'));
    try {
      const read = () =>
        executeTableOperator(
          db,
          document,
          {
            operation: 'select',
            table: table.id,
            keys: [],
            fields: '',
            order: 'ID',
            distinct: false,
          },
          '',
          { rawRows: true },
        );
      if (!canonical) {
        expect(read).toThrow('binary32');
        expect(() => store.applyApplication(id, 1, document.id)).toThrow('binary32');
        expect(store.application(id).activeRevision).toBeNull();
        // Simulate an active snapshot installed by the pre-fix E18 binary, whose
        // current-format marker otherwise skips the legacy read-through validator.
        db.prepare('INSERT INTO xtea_table_bindings VALUES(?,?,?,?)').run(
          document.id,
          table.id,
          subDbTableBindingName(document.id, table.id),
          JSON.stringify(table),
        );
        db.prepare('UPDATE xtea_application SET active=1,document=? WHERE id=1').run(document.id);
        expect(() => validateAppliedSubDbSchemas(db, join(root, id))).toThrow('binary32');
        expect(() => store.applicationList(id, list.id, {})).toThrow('binary32');
        expect(() => store.applicationList(id, list.id, { filters: '{"0":"1.1"}' })).toThrow(
          'binary32',
        );
      } else {
        expect(read()).toHaveLength(1);
        store.applyApplication(id, 1, document.id);
        const records = store.applicationList(id, list.id, {}).records;
        expect(records[0]!.values['MEASURE.VALUE']).toBe(String(Math.fround(1.1)));
        expect(store.applicationList(id, list.id, { filters: '{"0":"1.1"}' }).records).toHaveLength(
          1,
        );
        expect(
          store.applicationList(id, list.id, {
            filters: JSON.stringify({ 0: records[0]!.values['MEASURE.VALUE'] }),
          }).records,
        ).toHaveLength(1);
      }
      expect(readFileSync(snapshot)).toEqual(before);
    } finally {
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
