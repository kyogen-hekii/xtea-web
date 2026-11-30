import { expect, test } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { completeReferenceFixture } from '../../../tests/fixtures/reference-editor';
import { executeTableOperator } from './application-table-operator';
import { bindSession, newRuntimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';
import { ProjectStore } from './index';
import { subDbPath } from './subdb';

for (const useView of [false, true]) {
  test(`ordered composite references through secondary physical names (${useView ? 'view' : 'table'})`, () => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-mapped-refs-'));
    try {
      const definition = completeReferenceFixture('Mapped');
      const doc = definition.documents[0]!;
      const [entry, catalog, destination] = doc.tables;
      doc.editorSystem!.subDBs = [
        { id: 'LOOKUP', attributes: { ID: 'LOOKUP', Name: 'jdbc:original' } },
      ];
      destination!.attributes = {
        DB: 'LOOKUP',
        ModuleID: useView ? 'DELIVERY_VIEW' : 'DELIVERY_SOURCE',
        ActiveWhere: 'invalid and inert',
        RangeKey: 'also retained',
      };
      destination!.fields.find((field) => field.id === 'NAME')!.size = 30;
      const physical = ['ZONE_PHYS', 'dispatch no', 'TITLE_PHYS', 'Status'];
      destination!.fields.forEach((field, index) => {
        field.attributes.PhysicalID = physical[index]!;
      });
      destination!.keys.push({ type: 'SK', fields: ['NAME'] });
      if (useView) {
        const base = structuredClone(destination!);
        base.id += '_Physical';
        base.attributes.ModuleID = 'DELIVERY_SOURCE';
        doc.tables.push(base);
      }
      const store = new ProjectStore(join(root, 'projects'));
      const id = store.create({ name: 'Mapped composite reference' }).id;
      const path = join(root, 'delivery.sqlite');
      {
        using source = new DatabaseSync(path);
        source.exec(`CREATE TABLE delivery_source(zone_phys TEXT NOT NULL, "dispatch no" TEXT NOT NULL, title_phys TEXT UNIQUE, status TEXT, hidden TEXT, PRIMARY KEY(zone_phys,"dispatch no"));
          INSERT INTO delivery_source VALUES ('A','2','match','active','redact'), ('A','3','inactive match','inactive','redact'), ('B','2','other zone','active','redact');`);
        if (useView)
          source.exec(
            'CREATE VIEW delivery_view AS SELECT zone_phys,"dispatch no",title_phys,status FROM delivery_source',
          );
      }
      store.saveApplication(id, 0, definition);
      const binding = store.bindSubDb(id, 'LOOKUP', path, doc.id);
      const snapshot = join(store.root, id, subDbPath(binding));
      const before = readFileSync(snapshot);
      const plan = store.planApplication(id, doc.id);
      expect(plan.changes.flatMap((item) => item.errors)).toEqual([]);
      store.applyApplication(id, 1, doc.id, { planToken: plan.planToken });
      for (const [TOKEN, NUMBER] of [
        ['K', '2'],
        ['L', '3'],
      ])
        store.writeApplicationRecord(id, catalog!.id + '_Edit', 'create', {
          definitionRevision: 1,
          values: { SPACE: 'S', TOKEN: TOKEN!, REGION: 'A', NUMBER: NUMBER! },
        });
      for (const [ID, CODE] of [
        ['one', 'K'],
        ['two', 'L'],
      ])
        store.writeApplicationRecord(id, entry!.id + '_Edit', 'create', {
          definitionRevision: 1,
          values: { ID: ID!, TENANT: 'S', CODE: CODE! },
        });
      const rows = store.applicationList(id, doc.id + '_Browse', {}).records;
      expect(rows.map((record) => record.values['destination.NAME'])).toEqual(['match', null]);
      const operator = {
        operation: 'select',
        table: destination!.id,
        keys: [{ field: 'ZONE', value: 'A', prefix: '', postfix: '' }],
        order: 'NO',
        fields: 'ZONE,NO,NAME',
        distinct: false,
      };
      using db = new DatabaseSync(join(store.root, id, 'data.sqlite3'));
      expect(executeTableOperator(db, doc, operator)).toEqual([
        { ZONE: 'A', NO: '2', NAME: 'match' },
        { ZONE: 'A', NO: '3', NAME: 'inactive match' },
      ]);
      expect(executeTableOperator(db, doc, { ...operator, operation: 'count' })).toBe(2);
      expect(
        executeTableOperator(db, doc, {
          ...operator,
          keys: [],
          sqlText: `SELECT R.NAME FROM ${destination!.id} R WHERE R.NO='2' ORDER BY R.NAME`,
        }),
      ).toEqual([{ NAME: 'match' }, { NAME: 'other zone' }]);
      if (!useView) {
        const session = newRuntimeSession(db, doc, 1);
        bindSession(db, session, doc);
        evaluateLoginScript(db, {
          ...doc,
          scripts: [
            {
              id: 'probe',
              name: '',
              event: 'LoginScript',
              phase: '',
              attributes: {},
              text: `
            var op=instance.createTableOperator(${JSON.stringify(`SELECT NAME FROM ${destination!.id} WHERE ZONE='A' AND NO='2'`)});
            if (!op.next()) throw Error('mapped script query did not find the composite key');
            session.setAttribute('status', op.getValueOf('NAME'));
          `,
            },
          ],
        });
        expect(session.attributes.status).toBe('match');
      }
      expect(() =>
        executeTableOperator(db, doc, {
          ...operator,
          sqlText: `SELECT hidden FROM ${destination!.id}`,
        }),
      ).toThrow();
      expect(() => executeTableOperator(db, doc, { ...operator, operation: 'delete' })).toThrow(
        /LOOKUP/,
      );
      destination!.fields[0]!.attributes.PhysicalID =
        destination!.fields[1]!.attributes.PhysicalID!;
      store.saveApplication(id, 1, definition);
      expect(
        store
          .planApplication(id, doc.id)
          .changes.flatMap((item) => item.errors)
          .join(),
      ).toMatch(/PhysicalID.*重複/);
      expect(() => store.applyApplication(id, 2, doc.id)).toThrow(/PhysicalID/);
      expect(store.application(id).activeRevision).toBe(1);
      expect(readFileSync(snapshot)).toEqual(before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
