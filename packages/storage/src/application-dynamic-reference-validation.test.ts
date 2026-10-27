import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { newDocument, newField, newTable, type ApplicationDefinition } from '@xtea/model';
import { ProjectStore } from './index';
import { validateStoredReferenceGraph } from './application-record-values';
import { bindSession, newRuntimeSession } from './application-session';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { openDatabase } from './sqlite';

test('the same stored enforced reference is valid or invalid depending on the runtime attribute, with no staged principal', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-reference-context-'));
  try {
    const store = new ProjectStore(root);
    const id = store.create({ name: 'Dynamic reference' }).id;
    const document = newDocument('runtime', 'REFERENCE', 'Reference');
    const parent = newTable('PARENT', 'Parent');
    parent.fields = [
      { ...newField('ID', 'ID'), nullable: false },
      { ...newField('TARGET', 'Target'), nullable: false },
    ];
    parent.keys = [{ type: 'PK', fields: ['ID'] }];
    const target = newTable('TARGET', 'Target');
    target.fields = [
      { ...newField('ID', 'ID'), nullable: false },
      { ...newField('STATE', 'State'), nullable: false },
    ];
    target.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables = [parent, target];
    const definition: ApplicationDefinition = {
      formatVersion: 2,
      documents: [document],
      mappings: [],
    };
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    const db = openDatabase(join(root, id, 'data.sqlite3'));
    let before: unknown;
    try {
      const parentName = quote(physicalTable(db, document.id, parent.id));
      const targetName = quote(physicalTable(db, document.id, target.id));
      db.prepare(`INSERT INTO ${parentName} (ID,TARGET) VALUES (?,?)`).run('P', 'T');
      db.prepare(`INSERT INTO ${targetName} (ID,STATE) VALUES (?,?)`).run('T', 'A');
      parent.references = [
        {
          id: 'filtered',
          target: target.id,
          alias: 'linked',
          fields: ['TARGET'],
          targetFields: ['ID'],
          displayFields: ['STATE'],
          enforce: true,
          attributes: { Optional: 'F', FixedWhere: "STATE = 'SESSION_ATTRIBUTE:Scope'" },
        },
      ];
      const session = newRuntimeSession(db, document, 1);
      bindSession(db, session, document);
      session.attributes.Scope = 'A';
      expect(() => validateStoredReferenceGraph(db, document)).not.toThrow();
      session.attributes.Scope = 'B';
      expect(() => validateStoredReferenceGraph(db, document)).toThrow('参照先');
      before = {
        parents: db.prepare(`SELECT * FROM ${parentName}`).all(),
        targets: db.prepare(`SELECT * FROM ${targetName}`).all(),
      };
    } finally {
      db.close();
    }
    store.saveApplication(id, 1, definition);
    const plan = store.planApplication(id, document.id);
    expect(plan.changes.flatMap((change) => change.errors).join('\n')).toContain(
      '実行セッションが開始されていません',
    );
    expect(() => store.applyApplication(id, 2, document.id)).toThrow(
      '実行セッションが開始されていません',
    );
    expect(store.application(id).activeRevision).toBe(1);
    const reopened = openDatabase(join(root, id, 'data.sqlite3'));
    try {
      expect({
        parents: reopened
          .prepare(`SELECT * FROM ${quote(physicalTable(reopened, document.id, parent.id))}`)
          .all(),
        targets: reopened
          .prepare(`SELECT * FROM ${quote(physicalTable(reopened, document.id, target.id))}`)
          .all(),
      }).toEqual(before);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
