import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { bindSession, newRuntimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';

test('legacy-imported runtime definition uses the same write path as Web definitions', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-import-write-')));
  const file = {
    name: 'other.xeaf',
    base64: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><System Name="Imported">
    <Table ID="RECORD_X" Name="Record"><Field ID="KEY_X" Name="Key" Type="INTEGER" Size="8" Nullable="F"/><Field ID="TEXT_X" Name="Text" Type="VARCHAR" Size="40"/><Key Type="PK" Fields="KEY_X"/></Table>
    <Function ID="SCREEN_X" Name="Screen" Type="XF200" PrimaryTable="RECORD_X"><Field DataSource="RECORD_X.KEY_X"/></Function>
  </System>`).toString('base64'),
  };
  const id = store.importLegacy({ name: 'Imported', files: [file] }).id;
  const initial = store.application(id);
  const document = initial.definition.documents[0]!;
  store.saveApplication(id, initial.revision, initial.definition);
  store.applyApplication(id, initial.revision + 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    bindSession(db, newRuntimeSession(db, document, initial.revision + 1), document);
    transaction(db, () =>
      evaluateLoginScript(db, {
        ...document,
        scripts: [
          {
            id: 'probe',
            name: 'probe',
            event: 'LoginScript',
            phase: '',
            attributes: {},
            text: `
      var a=instance.createTableOperator('Insert','RECORD_X');a.setValueOf('KEY_X',11);a.setValueOf('TEXT_X','imported');if(a.execute()!==1)throw new Error('insert');
      var b=instance.createTableOperator("UPDATE RECORD_X SET TEXT_X='new' WHERE KEY_X=11");if(b.execute()!==1)throw new Error('update');
    `,
          },
        ],
      }),
    );
    const row = db
      .prepare(
        `SELECT TEXT_X FROM ${quote(physicalTable(db, document.id, 'RECORD_X'))} WHERE KEY_X=11`,
      )
      .get();
    expect(row?.TEXT_X).toBe('new');
  } finally {
    db.close();
  }
});
