import { expect, test, vi } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { newDocument, newField, newTable, type ModelTable } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { bindSession, newRuntimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';
import {
  classifyTableOperatorConstruction,
  evaluatorReadReplay,
  executeTableOperator,
  type TableOperatorConstructionRequest,
} from './application-table-operator';
import { evaluatorDiagnostic } from './application-evaluator-diagnostic';
import {
  isOperatorResourceLimit,
  operatorParser,
  operatorRefusalKind,
  operatorStatementRefusal,
} from './application-operator-input';
import { compileOperatorRead } from './application-operator-sql';
import { compileOperatorWrite } from './application-operator-write-sql';
import { registerQueryFunctions } from './application-sql';
import { isTerminalHostError } from './errors';

/** FIX-1124b stage 1a matrix. The classifier is private: these tests are its
 * only caller, and the old public guest/host entries keep their own suites. */

const receivers = ['owner', 'session'] as const;

function authoredFixture() {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-origin-')));
  const project = store.create({ name: 'Private origin matrix' }).id;
  const document = newDocument('runtime', 'ORIGIN', '非公開分類');
  document.editorSystem = {
    format: 1,
    subDBs: [{ id: 'SUB', attributes: { ID: 'SUB', Name: 'jdbc:origin:sub' } }],
    printFonts: [],
  };
  const make = (id: string, attributes: ModelTable['attributes']): ModelTable => ({
    ...newTable(id, id),
    fields: [
      { ...newField('ID', '番号'), type: 'INTEGER', size: 8, nullable: false },
      { ...newField('NOTE', '記録'), size: 100, type: 'LONG VARCHAR' },
      { ...newField('AMOUNT', '金額'), type: 'DECIMAL', size: 20, scale: 2 },
      { ...newField('LABEL', '分類'), size: 40 },
    ],
    keys: [{ type: 'PK', fields: ['ID'] }],
    attributes,
  });
  const upper = make('UPPER_T', {});
  const lower = make('lower_t', {});
  const modded = make('MOD_T', { ModuleID: 'PHYS_MOD' });
  const sub = make('SUB_T', { DB: 'SUB', ModuleID: 'ledger' });
  const gone = make('GONE_T', { DB: 'GHOST' });
  document.tables = [upper, lower, modded, sub, gone];
  // Stored (never executed) malformed SQL text: actual definition content.
  document.scripts = [
    {
      id: 'stored-insert',
      name: 'stored-insert',
      event: 'LoginScript',
      phase: '',
      attributes: { Hold: 'T' },
      text: 'INSERT ',
    },
    {
      id: 'stored-select',
      name: 'stored-select',
      event: 'LoginScript',
      phase: '',
      attributes: { Hold: 'T' },
      text: 'SELECT',
    },
  ];
  store.saveApplication(project, 0, { formatVersion: 2, documents: [document], mappings: [] });
  // A real, bound sub-DB snapshot: classification must still never attach it.
  const source = join(mkdtempSync(join(tmpdir(), 'xtea-origin-src-')), 'source.sqlite');
  const writer = new DatabaseSync(source);
  writer.exec('CREATE TABLE ledger(ID INTEGER PRIMARY KEY, NOTE TEXT, AMOUNT TEXT)');
  writer.close();
  store.bindSubDb(project, 'SUB', source);
  // No apply here: the DB-attributed tables stay in the stored definition, so
  // install the local physical bindings the same way the sub-DB SQL fixture does.
  const db = openDatabase(join(store.root, project, 'data.sqlite3'));
  db.exec(
    `CREATE TABLE IF NOT EXISTS xtea_table_bindings(document TEXT NOT NULL, table_id TEXT NOT NULL, physical TEXT NOT NULL UNIQUE, definition TEXT NOT NULL, PRIMARY KEY(document,table_id)) STRICT`,
  );
  const physical: Record<string, string> = {
    [upper.id]: 'origin_upper',
    [lower.id]: 'origin_lower',
    [modded.id]: 'origin_mod',
  };
  const bind = db.prepare('INSERT INTO xtea_table_bindings VALUES (?,?,?,?)');
  for (const table of [upper, lower, modded]) {
    db.exec(
      `CREATE TABLE ${physical[table.id]!}(ID INTEGER PRIMARY KEY, NOTE TEXT, AMOUNT TEXT, LABEL TEXT)`,
    );
    bind.run(document.id, table.id, physical[table.id]!, JSON.stringify(table));
  }
  db.prepare(
    "INSERT INTO origin_upper(ID,NOTE,AMOUNT,LABEL) VALUES (1,'first','1.00','A'),(2,'second','2.00','B')",
  ).run();
  const state = newRuntimeSession(db, document, 0);
  bindSession(db, state, document);
  const run = (code: string) => {
    evaluateLoginScript(db, {
      ...document,
      scripts: [
        { id: 'probe', name: 'probe', event: 'LoginScript', phase: '', attributes: {}, text: code },
      ],
    });
    return JSON.parse(state.attributes.Result ?? 'null') as unknown;
  };
  const classify = (request: Omit<TableOperatorConstructionRequest, 'receiver'>, doc = document) =>
    classifyTableOperatorConstruction(db, doc, { receiver: 'owner', ...request });
  const reload = () => store.application(project).definition.documents[0]!;
  return { store, project, document, db, run, classify, reload, upper, stored: document.scripts };
}

function importedFixture() {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-origin-imp-')));
  const file = {
    name: 'other.xeaf',
    base64: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><System Name="Imported">
    <SubDB ID="Sdb1" Name="jdbc:import:sub"/>
    <Table ID="IMP_T" ModuleID="PHYS_IMP" Name="Record"><Field ID="KEY_I" Name="Key" Type="INTEGER" Size="8" Nullable="F"/><Field ID="NOTE_I" Name="Note" Type="LONG VARCHAR" Size="100"/><Key Type="PK" Fields="KEY_I"/><Script Name="stored" Text="INSERT "/></Table>
    <Table ID="imp_lower" Name="Lower"><Field ID="KEY_I" Name="Key" Type="INTEGER" Size="8" Nullable="F"/><Key Type="PK" Fields="KEY_I"/></Table>
    <Table ID="IMPSUB_X" DB="Sdb1" Name="Sub"><Field ID="KEY_I" Name="Key" Type="INTEGER" Size="8" Nullable="F"/><Key Type="PK" Fields="KEY_I"/></Table>
  </System>`).toString('base64'),
  };
  const id = store.importLegacy({ name: 'Imported origin', files: [file] }).id;
  const initial = store.application(id);
  const document = initial.definition.documents[0]!;
  store.saveApplication(id, initial.revision, initial.definition);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  db.exec(
    `CREATE TABLE IF NOT EXISTS xtea_table_bindings(document TEXT NOT NULL, table_id TEXT NOT NULL, physical TEXT NOT NULL UNIQUE, definition TEXT NOT NULL, PRIMARY KEY(document,table_id)) STRICT`,
  );
  const impTable = document.tables.find((table) => table.attributes.ModuleID === 'PHYS_IMP')!;
  const lowerTable = document.tables.find((table) => table.id === 'imp_lower')!;
  db.exec('CREATE TABLE imp_origin(KEY_I INTEGER PRIMARY KEY, NOTE_I TEXT)');
  const bind = db.prepare('INSERT INTO xtea_table_bindings VALUES (?,?,?,?)');
  bind.run(document.id, impTable.id, 'imp_origin', JSON.stringify(impTable));
  bind.run(document.id, lowerTable.id, 'imp_lower', JSON.stringify(lowerTable));
  const classify = (request: Omit<TableOperatorConstructionRequest, 'receiver'>, doc = document) =>
    classifyTableOperatorConstruction(db, doc, { receiver: 'owner', ...request });
  const reload = () => store.application(id).definition.documents[0]!;
  return { store, id, document, db, classify, reload, impTable, lowerTable };
}

test('FIX-1124b 1a: owner and Session receivers classify both overloads identically', () => {
  const f = authoredFixture();
  try {
    const cases: Omit<TableOperatorConstructionRequest, 'receiver'>[] = [
      { form: { kind: 'named', operation: 'Select', tableId: 'UPPER_T' } },
      { form: { kind: 'sql', text: 'SELECT * FROM UPPER_T' } },
      { form: { kind: 'sql', text: 'WITH q(V) AS (SELECT NOTE FROM UPPER_T) SELECT V FROM q' } },
      { form: { kind: 'named', operation: 'Select', tableId: 'NOPE_T' } },
    ];
    for (const request of cases)
      for (const receiver of receivers) {
        const own = classifyTableOperatorConstruction(f.db, f.document, {
          receiver,
          ...request,
        });
        const other = classifyTableOperatorConstruction(f.db, f.document, {
          receiver: receiver === 'owner' ? 'session' : 'owner',
          ...request,
        });
        // Construction is receiver-independent; only the recorded receiver (and
        // the later owner transition it will drive) differs.
        expect({ ...own, receiver: null }, `${JSON.stringify(request)} / ${receiver}`).toEqual({
          ...other,
          receiver: null,
        });
        expect(own.receiver).toBe(receiver);
      }
    expect(f.classify(cases[0]!)).toMatchObject({
      outcome: 'constructed',
      operation: 'Select',
      tableId: 'UPPER_T',
      database: { kind: 'local' },
    });
    expect(f.classify(cases[1]!)).toMatchObject({
      outcome: 'constructed',
      operation: 'SELECT',
      tableId: 'UPPER_T',
    });
    expect(f.classify(cases[2]!)).toMatchObject({
      outcome: 'constructor-failure',
      reason: 'unrecognized-statement',
    });
    expect(f.classify(cases[3]!)).toMatchObject({
      outcome: 'constructor-failure',
      reason: 'unknown-table',
    });
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a: named overload resolves exact ID, ModuleID fallback and DB bindings', () => {
  const f = authoredFixture();
  try {
    expect(f.classify({ form: { kind: 'named', operation: 'Select', tableId: 'MOD_T' } })).toEqual({
      outcome: 'constructed',
      receiver: 'owner',
      operation: 'Select',
      tableId: 'MOD_T',
      moduleId: 'PHYS_MOD',
      database: { kind: 'local' },
    });
    // A physical ModuleID is not an ID: unknown for both overloads.
    expect(
      f.classify({ form: { kind: 'named', operation: 'Select', tableId: 'PHYS_MOD' } }),
    ).toMatchObject({ outcome: 'constructor-failure', reason: 'unknown-table' });
    expect(f.classify({ form: { kind: 'sql', text: 'SELECT * FROM PHYS_MOD' } })).toMatchObject({
      outcome: 'constructor-failure',
      reason: 'unknown-table',
    });
    expect(f.classify({ form: { kind: 'named', operation: 'Select', tableId: 'SUB_T' } })).toEqual({
      outcome: 'constructed',
      receiver: 'owner',
      operation: 'Select',
      tableId: 'SUB_T',
      moduleId: 'ledger',
      database: { kind: 'sub', id: 'SUB' },
    });
    // Implicit local database when the DB attribute is absent.
    expect(
      f.classify({ form: { kind: 'named', operation: 'Select', tableId: 'UPPER_T' } }),
    ).toMatchObject({ database: { kind: 'local' } });
    // A declared DB that is missing from the sub-DB list throws in the original
    // (Session.getSubDBName), so the factory catch returns null.
    expect(f.classify({ form: { kind: 'named', operation: 'Select', tableId: 'GONE_T' } })).toEqual(
      {
        outcome: 'constructor-failure',
        receiver: 'owner',
        reason: 'missing-db',
        diagnostic: expect.stringContaining('GHOST'),
      },
    );
    // The constructor stores the operation verbatim; it is not validated there.
    expect(
      f.classify({ form: { kind: 'named', operation: 'Frobnicate', tableId: 'UPPER_T' } }),
    ).toMatchObject({ outcome: 'constructed', operation: 'Frobnicate' });
    expect(
      f.classify({ form: { kind: 'named', operation: '', tableId: 'UPPER_T' } }),
    ).toMatchObject({ outcome: 'constructed', operation: '' });
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a: imported definitions use the same named-overload matrix', () => {
  const f = importedFixture();
  try {
    expect(
      f.classify({ form: { kind: 'named', operation: 'Select', tableId: f.impTable.id } }),
    ).toMatchObject({ outcome: 'constructed', database: { kind: 'local' } });
    expect(
      f.classify({ form: { kind: 'sql', text: `SELECT KEY_I FROM ${f.impTable.id}` } }),
    ).toMatchObject({ outcome: 'constructed', operation: 'SELECT', tableId: f.impTable.id });
    for (const request of [
      { form: { kind: 'named' as const, operation: 'Select', tableId: 'PHYS_IMP' } },
      { form: { kind: 'sql' as const, text: 'SELECT * FROM PHYS_IMP' } },
    ])
      expect(f.classify(request), JSON.stringify(request)).toMatchObject({
        outcome: 'constructor-failure',
        reason: 'unknown-table',
      });
    const subTable = f.document.tables.find((table) => table.attributes.DB === 'Sdb1')!;
    expect(
      f.classify({ form: { kind: 'named', operation: 'Select', tableId: subTable.id } }),
    ).toEqual({
      outcome: 'constructed',
      receiver: 'owner',
      operation: 'Select',
      tableId: subTable.id,
      moduleId: subTable.id,
      database: { kind: 'sub', id: 'Sdb1' },
    });
    // A DB id missing from the imported sub-DB list is a native failure too.
    const edited = structuredClone(f.document);
    edited.tables.find((table) => table.id === subTable.id)!.attributes.DB = 'Missing';
    expect(
      f.classify({ form: { kind: 'named', operation: 'Select', tableId: subTable.id } }, edited),
    ).toMatchObject({ outcome: 'constructor-failure', reason: 'missing-db' });
    // RV-OC1A-09: save that missing-DB edit as a stored draft revision, reload
    // it from the store, and classify the SQL overload against the reloaded
    // imported definition.
    const state = f.store.application(f.id);
    f.store.saveApplication(f.id, state.revision, {
      ...state.definition,
      documents: [edited],
    });
    const reloaded = f.reload();
    expect(reloaded.tables.find((table) => table.id === subTable.id)!.attributes.DB).toBe(
      'Missing',
    );
    expect(
      f.classify({ form: { kind: 'sql', text: `SELECT KEY_I FROM ${subTable.id}` } }, reloaded),
    ).toMatchObject({ outcome: 'constructor-failure', reason: 'missing-db' });
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a: SQL-text overload follows the original textual extraction', () => {
  const f = authoredFixture();
  try {
    const classify = f.classify;
    expect(classify({ form: { kind: 'sql', text: 'SELECT * FROM UPPER_T WHERE ID=1' } })).toEqual(
      expect.objectContaining({ outcome: 'constructed', operation: 'SELECT', tableId: 'UPPER_T' }),
    );
    // Keyword case/spacing is matched on the uppercased text.
    expect(classify({ form: { kind: 'sql', text: 'sElEcT * fRoM UPPER_T' } })).toMatchObject({
      outcome: 'constructed',
      operation: 'SELECT',
    });
    // COUNT is the exact uppercased prefix; spacing inside breaks it.
    expect(classify({ form: { kind: 'sql', text: 'SELECT COUNT(*) AS N FROM UPPER_T' } })).toEqual(
      expect.objectContaining({ outcome: 'constructed', operation: 'COUNT', tableId: 'UPPER_T' }),
    );
    expect(
      classify({ form: { kind: 'sql', text: 'SELECT COUNT( * ) AS N FROM UPPER_T' } }),
    ).toMatchObject({ outcome: 'constructed', operation: 'SELECT' });
    expect(classify({ form: { kind: 'sql', text: 'select count(*) from UPPER_T' } })).toMatchObject(
      { outcome: 'constructed', operation: 'COUNT' },
    );
    // The extracted token is uppercased, so case-sensitive IDs can miss.
    expect(classify({ form: { kind: 'sql', text: 'SELECT * FROM lower_t' } })).toMatchObject({
      outcome: 'constructor-failure',
      reason: 'unknown-table',
    });
    // The nested FROM ( fallback reads the original text without uppercasing,
    // and the token keeps trailing characters up to the next space.
    expect(
      classify({ form: { kind: 'sql', text: 'SELECT * FROM (SELECT ID FROM lower_t ) X' } }),
    ).toEqual(expect.objectContaining({ outcome: 'constructed', tableId: 'lower_t' }));
    expect(
      classify({ form: { kind: 'sql', text: 'SELECT * FROM (SELECT ID FROM UPPER_T) X' } }),
    ).toMatchObject({ outcome: 'constructor-failure', reason: 'unknown-table' });
    // Quoted identifiers keep their quotes in the textual token.
    expect(classify({ form: { kind: 'sql', text: 'SELECT * FROM "UPPER_T"' } })).toMatchObject({
      outcome: 'constructor-failure',
      reason: 'unknown-table',
    });
    for (const [text, operation] of [
      ['INSERT INTO UPPER_T (ID) VALUES (1)', 'INSERT'],
      ['UPDATE UPPER_T SET NOTE=NULL WHERE ID=1', 'UPDATE'],
      ['DELETE FROM UPPER_T WHERE ID=1', 'DELETE'],
    ] as const)
      expect(classify({ form: { kind: 'sql', text } }), text).toEqual(
        expect.objectContaining({ outcome: 'constructed', operation }),
      );
    // No trim in the original: the prefix must start at position zero.
    expect(classify({ form: { kind: 'sql', text: '  SELECT * FROM UPPER_T' } })).toMatchObject({
      outcome: 'constructor-failure',
      reason: 'unrecognized-statement',
    });
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a: inverted extraction ranges reproduce the native bounds failure', () => {
  const f = authoredFixture();
  try {
    // "INSERT " (pos1=11) and "DELETE X" (pos1=11) invert Java's substring range.
    for (const text of ['INSERT ', 'DELETE X'])
      expect(f.classify({ form: { kind: 'sql', text } }), JSON.stringify(text)).toMatchObject({
        outcome: 'constructor-failure',
        reason: 'extraction-bounds',
      });
    // Without the trailing keyword space no prefix matches at all.
    for (const text of ['SELECT', 'UPDATE'])
      expect(f.classify({ form: { kind: 'sql', text } }), JSON.stringify(text)).toMatchObject({
        outcome: 'constructor-failure',
        reason: 'unrecognized-statement',
      });
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a: actual stored malformed text classifies the same after a reload', () => {
  const authored = authoredFixture();
  try {
    // Reload the stored draft: the classifier must see the persisted text, not
    // the in-memory fixture object.
    const reloaded = authored.reload();
    expect(reloaded.scripts.map((script) => script.id)).toEqual(['stored-insert', 'stored-select']);
    expect(
      authored.classify(
        {
          form: { kind: 'sql', text: reloaded.scripts.find((s) => s.id === 'stored-insert')!.text },
        },
        reloaded,
      ),
    ).toMatchObject({ outcome: 'constructor-failure', reason: 'extraction-bounds' });
    expect(
      authored.classify(
        {
          form: { kind: 'sql', text: reloaded.scripts.find((s) => s.id === 'stored-select')!.text },
        },
        reloaded,
      ),
    ).toMatchObject({ outcome: 'constructor-failure', reason: 'unrecognized-statement' });
    // Malformed SQL whose known table can still be extracted stays (b): the
    // original constructor stores the table and never parses the tail.
    expect(authored.classify({ form: { kind: 'sql', text: 'UPDATE UPPER_T SET' } })).toMatchObject({
      outcome: 'constructed',
      operation: 'UPDATE',
      tableId: 'UPPER_T',
    });
  } finally {
    authored.db.close();
  }
  const imported = importedFixture();
  try {
    const reloaded = imported.reload();
    const stored = reloaded.tables.find((table) => table.attributes.ModuleID === 'PHYS_IMP')!
      .scripts[0]!.text;
    expect(imported.classify({ form: { kind: 'sql', text: stored } }, reloaded)).toMatchObject({
      outcome: 'constructor-failure',
      reason: 'extraction-bounds',
    });
    expect(
      imported.classify(
        {
          form: {
            kind: 'sql',
            text: `DELETE FROM ${reloaded.tables.find((t) => t.attributes.ModuleID === 'PHYS_IMP')!.id} WHERE`,
          },
        },
        reloaded,
      ),
    ).toMatchObject({ outcome: 'constructed', operation: 'DELETE' });
  } finally {
    imported.db.close();
  }
});

test('FIX-1124b 1a: verified replay keeps provenance while a string copy re-enters the public matrix', () => {
  const f = authoredFixture();
  try {
    const diagnostic = evaluatorDiagnostic(f.db, f.document, f.upper, {
      kind: 'select',
      keys: [{ prefix: '', field: 'AMOUNT >', value: '0.1', postfix: '' }],
    });
    expect(diagnostic.text).toContain('xtea_number_key');
    const replay = evaluatorReadReplay({ query: diagnostic.query });
    expect(replay.table).toBe('UPPER_T');
    // The replay carrier keeps its verified plan provenance.
    expect(
      f.classify({ form: { kind: 'replay', operation: replay.operation, table: replay.table } }),
    ).toEqual({
      outcome: 'constructed',
      receiver: 'owner',
      operation: 'select',
      tableId: 'UPPER_T',
      moduleId: 'UPPER_T',
      database: { kind: 'local' },
    });
    // A string copy of the same text is a plain public string: its physical FROM
    // token does not resolve and the protected-helper authorization refuses.
    const copy = f.classify({ form: { kind: 'sql', text: diagnostic.text } });
    expect(copy).toMatchObject({ outcome: 'refusal', kind: 'authorization' });
    expect((copy as { error: Error }).error.message).toMatch(/xtea_number_key|内部関数/);
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a: quotas and the neutral setOrderBy length cap precede definition probing', () => {
  const f = authoredFixture();
  try {
    const read = { form: { kind: 'named' as const, operation: 'Select', tableId: 'UPPER_T' } };
    // 100,000 UTF-16 units pass; 100,001 is terminal for reads, writes and
    // unresolved direct requests alike.
    expect(f.classify({ ...read, orderByLength: 100_000 })).toMatchObject({
      outcome: 'constructed',
    });
    const capped = f.classify({ ...read, orderByLength: 100_001 });
    expect(capped).toMatchObject({ outcome: 'refusal', kind: 'quota' });
    expect((capped as { error: Error }).error.message).toMatch(/setOrderBy（位置 100001）/);
    expect(isTerminalHostError((capped as { error: Error }).error)).toBe(true);
    expect(
      f.classify({
        form: { kind: 'named', operation: 'Update', tableId: 'UPPER_T' },
        orderByLength: 100_001,
      }),
    ).toMatchObject({ outcome: 'refusal', kind: 'quota' });
    // The accepted 100,000 side stays non-quota for writes and unresolved
    // direct requests alike: classification continues on to (b)/(a).
    expect(
      f.classify({
        form: { kind: 'named', operation: 'Update', tableId: 'UPPER_T' },
        orderByLength: 100_000,
      }),
    ).toMatchObject({ outcome: 'constructed' });
    expect(
      f.classify({
        form: { kind: 'sql', text: 'SELECT * FROM NOPE_T' },
        orderByLength: 100_000,
      }),
    ).toMatchObject({ outcome: 'constructor-failure', reason: 'unknown-table' });
    expect(
      f.classify({
        form: { kind: 'sql', text: 'SELECT * FROM NOPE_T' },
        orderByLength: 100_001,
      }),
    ).toMatchObject({ outcome: 'refusal', kind: 'quota' });
    // The shared pre-guards' nesting limit is a resource refusal that fires
    // before any parse error (RV-OC1A-02), with its quota origin kept.
    const nested = 'SELECT ' + '('.repeat(300) + 'ID' + ')'.repeat(300) + ' FROM NOPE_T';
    const resource = f.classify({ form: { kind: 'sql', text: nested } });
    expect(resource).toMatchObject({ outcome: 'refusal', kind: 'quota' });
    expect((resource as { error: Error }).error.message).toMatch(/リソース制限/);
    expect(isOperatorResourceLimit((resource as { error: Error }).error)).toBe(true);
    // The SQL-text admission limit keeps its existing provenance and position.
    const atLimit = 'SELECT ID FROM UPPER_T '.padEnd(1_000_000);
    expect(atLimit.length).toBe(1_000_000);
    expect(f.classify({ form: { kind: 'sql', text: atLimit } })).toMatchObject({
      outcome: 'constructed',
    });
    const refused = f.classify({ form: { kind: 'sql', text: atLimit + ' ' } });
    expect(refused).toMatchObject({ outcome: 'refusal', kind: 'quota' });
    expect((refused as { error: Error }).error.message).toMatch(/SQL（位置 1000001）/);
  } finally {
    f.db.close();
  }
  const imported = importedFixture();
  try {
    expect(
      imported.classify({
        form: { kind: 'named', operation: 'Select', tableId: imported.impTable.id },
        orderByLength: 100_001,
      }),
    ).toMatchObject({ outcome: 'refusal', kind: 'quota' });
  } finally {
    imported.db.close();
  }
});

test('FIX-1124b 1a: the SQL overload carries declared and missing DBs like the named overload', () => {
  const f = authoredFixture();
  try {
    expect(f.classify({ form: { kind: 'sql', text: 'SELECT ID FROM SUB_T' } })).toMatchObject({
      outcome: 'constructed',
      operation: 'SELECT',
      tableId: 'SUB_T',
      database: { kind: 'sub', id: 'SUB' },
    });
    // An undeclared DB is a native (a) with no certain refusal in this text.
    expect(f.classify({ form: { kind: 'sql', text: 'SELECT ID FROM GONE_T' } })).toMatchObject({
      outcome: 'constructor-failure',
      reason: 'missing-db',
    });
    // Malformed SQL with an extractable known table is (b) even for sub-DBs.
    expect(f.classify({ form: { kind: 'sql', text: 'SELECT ID FROM SUB_T WHERE' } })).toMatchObject(
      { outcome: 'constructed', operation: 'SELECT', tableId: 'SUB_T' },
    );
  } finally {
    f.db.close();
  }
  const imported = importedFixture();
  try {
    const subTable = imported.document.tables.find((table) => table.attributes.DB === 'Sdb1')!;
    expect(
      imported.classify({ form: { kind: 'sql', text: `SELECT KEY_I FROM ${subTable.id}` } }),
    ).toMatchObject({
      outcome: 'constructed',
      operation: 'SELECT',
      tableId: subTable.id,
      database: { kind: 'sub', id: 'Sdb1' },
    });
  } finally {
    imported.db.close();
  }
});

test('FIX-1124b 1a: protected host roots are an authorization refusal, distinct from D16', () => {
  const f = authoredFixture();
  try {
    for (const [text, relation] of [
      ['SELECT * FROM sqlite_schema', 'SQLITE_SCHEMA'],
      ['SELECT ID FROM xtea_app_versions', 'XTEA_APP_VERSIONS'],
    ] as const) {
      const refusal = f.classify({ form: { kind: 'sql', text } });
      expect(refusal, text).toMatchObject({ outcome: 'refusal', kind: 'authorization' });
      const error = (refusal as { error: Error }).error;
      expect(isTerminalHostError(error)).toBe(true);
      expect(isOperatorResourceLimit(error)).toBe(false);
      expect(error.message).toContain(relation);
    }
    // The named overload names the root directly, with no SQL text to inspect.
    const named = f.classify({
      form: { kind: 'named', operation: 'Select', tableId: 'sqlite_master' },
    });
    expect(named).toMatchObject({ outcome: 'refusal', kind: 'authorization' });
    // An ordinary unknown table stays (a): authorization is not a catch-all.
    expect(f.classify({ form: { kind: 'sql', text: 'SELECT * FROM NOPE_T' } })).toMatchObject({
      outcome: 'constructor-failure',
      reason: 'unknown-table',
    });
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a: classification only consults metadata and never resolves physical tables or attaches', () => {
  const f = authoredFixture();
  const connection = f.db.prepare('PRAGMA database_list');
  const functions = f.db.prepare('PRAGMA function_list');
  const before = connection.all();
  const beforeFunctions = functions.all();
  const prepare = vi.spyOn(f.db, 'prepare');
  const exec = vi.spyOn(f.db, 'exec');
  try {
    // SUB is declared and really bound. After native success, the read
    // compiler can consult its alias catalog, but not resolve or attach SUB.
    expect(before.some((row: { name?: string }) => /^xtea_sub_/i.test(String(row.name)))).toBe(
      false,
    );
    expect(
      f.classify({
        form: { kind: 'sql', text: 'WITH q(V) AS (SELECT ID FROM SUB_T) SELECT V FROM q' },
      }),
    ).toMatchObject({ outcome: 'constructor-failure', reason: 'unrecognized-statement' });
    expect(prepare).not.toHaveBeenCalled(); // No binding probe for native WITH null.
    expect(f.classify({ form: { kind: 'sql', text: 'SELECT ID FROM SUB_T' } })).toMatchObject({
      outcome: 'constructed',
      database: { kind: 'sub', id: 'SUB' },
    });
    expect(
      f.classify({ form: { kind: 'sql', text: 'SELECT COUNT(DISTINCT NOTE) AS N FROM GONE_T' } }),
    ).toMatchObject(nativeFailure('missing-db'));
    expect(f.classify(sqlForm("UPDATE UPPER_T SET NOTE='x' WHERE NOTE='y'"))).toMatchObject({
      outcome: 'refusal',
      kind: 'd16',
    });
    expect(f.classify({ form: { kind: 'sql', text: 'SELECT ID FROM GONE_T' } })).toMatchObject({
      outcome: 'constructor-failure',
      reason: 'missing-db',
    });
    expect(connection.all()).toEqual(before);
    expect(functions.all()).toEqual(beforeFunctions);
    expect(prepare.mock.calls.map(([text]) => text)).toEqual([
      'SELECT table_id, physical FROM xtea_table_bindings WHERE document = ?',
      'PRAGMA function_list',
    ]);
    expect(exec).not.toHaveBeenCalled();
  } finally {
    prepare.mockRestore();
    exec.mockRestore();
    f.db.close();
  }
});

const nativeFailure = (reason: string) => ({ outcome: 'constructor-failure', reason });
const constructed = { outcome: 'constructed' };
const sqlForm = (text: string) => ({ form: { kind: 'sql' as const, text } });
type RefusalKind = NonNullable<ReturnType<typeof operatorRefusalKind>>;
function assertRefusal(
  f: ReturnType<typeof authoredFixture>,
  text: string,
  kind: RefusalKind,
  label: string,
  message?: RegExp,
) {
  const result = f.classify(sqlForm(text));
  expect(result, label).toMatchObject({ outcome: 'refusal', kind });
  if (result.outcome !== 'refusal') throw new Error(label);
  expect(isTerminalHostError(result.error), label).toBe(true);
  expect(operatorRefusalKind(result.error), label).toBe(kind);
  if (message) expect(result.error.message, label).toMatch(message);
  return result.error;
}
function thrownError(go: () => unknown): Error {
  try {
    go();
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}
const deep = '('.repeat(257) + '1=1' + ')'.repeat(257);
const wide = '1 IN (' + '1,'.repeat(259) + '2)';
const composed = "(X'01'||X'20') IS NULL";
const longType = '1 IN (SELECT COUNT(DISTINCT NOTE) FROM UPPER_T)';
const protectedRoot = 'EXISTS (SELECT 1 FROM sqlite_schema)';
// Java uppercases ß to SS, so the index of " FROM " in the uppercased text
// points beyond the end of the original text. PEG sees a valid SQL literal.
const expandingLiteral = `'${'ß'.repeat(128)}'`;

test('FIX-1124b 1a r5: read guard matrix retains native results before D16', () => {
  const f = authoredFixture();
  try {
    const read = (table: string, condition: string) => `SELECT ID FROM ${table} WHERE ${condition}`;
    const cases: [string, (condition: string) => string, object][] = [
      ['unknown-main', (p) => read('NOPE_T', p), nativeFailure('unknown-table')],
      [
        'undefined-cte',
        (p) => `WITH Q AS (SELECT ID FROM NOPE_T) ${read('Q', p)}`,
        nativeFailure('unrecognized-statement'),
      ],
      ['missing-db', (p) => read('GONE_T', p), nativeFailure('missing-db')],
      [
        'plain-with',
        (p) => `WITH Q AS (SELECT ID FROM UPPER_T) ${read('Q', p)}`,
        nativeFailure('unrecognized-statement'),
      ],
      ['prefix', (p) => ' ' + read('UPPER_T', p), nativeFailure('unrecognized-statement')],
      [
        'extraction-bounds',
        (p) => `SELECT ${expandingLiteral} AS L FROM UPPER_T WHERE ${p}`,
        nativeFailure('extraction-bounds'),
      ],
      ['known', (p) => read('UPPER_T', p), constructed],
    ];
    const guards: [string, RefusalKind, string][] = [
      ['depth', 'quota', deep],
      ['auth-root', 'authorization', protectedRoot],
      [
        'auth-quoted-cte',
        'authorization',
        'EXISTS (WITH Q AS (SELECT 1 AS I FROM "Xtea_App_Versions") SELECT I FROM Q)',
      ],
      ['qualified', 'authorization', 'EXISTS (SELECT 1 FROM SUB.SUB_T)'],
      ['helper', 'authorization', 'xtea_upper(1) IS NULL'],
    ];
    for (const [cause, make, native] of cases) {
      // The case expansion overruns even when an injected predicate contains
      // an earlier FROM in a subquery.
      const text = (p: string) =>
        cause === 'extraction-bounds'
          ? `SELECT ${expandingLiteral}, ${p} AS V FROM UPPER_T`
          : make(p);
      expect(f.classify(sqlForm(text('1=1'))), cause).toMatchObject(native);
      for (const [guard, kind, predicate] of guards)
        assertRefusal(f, text(predicate), kind, `${guard} × ${cause}`);
      for (const d16 of [composed, longType]) {
        if (cause === 'known') assertRefusal(f, text(d16), 'd16', 'known read');
        else expect(f.classify(sqlForm(text(d16))), cause).toMatchObject(native);
      }
      expect(
        f.classify({ ...sqlForm(text('1=1')), orderByLength: 100_001 }),
        `order-cap × ${cause}`,
      ).toMatchObject({ outcome: 'refusal', kind: 'quota' });
    }
    // Exact same statement hits the public positive marker and a real Java
    // substring boundary. It must stop before the binary/type passes at construction.
    const bounds = `SELECT ${expandingLiteral}, COUNT(DISTINCT NOTE) AS N FROM UPPER_T`;
    expect(
      operatorRefusalKind(thrownError(() => compileOperatorRead(f.db, f.document, bounds))),
    ).toBe('d16');
    expect(f.classify(sqlForm(bounds))).toMatchObject(nativeFailure('extraction-bounds'));
    expect(f.classify(sqlForm(bounds.replace('DISTINCT ', '')))).toMatchObject(
      nativeFailure('extraction-bounds'),
    );
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a r5: write guard matrix retains native results before D16', () => {
  const f = authoredFixture();
  try {
    const update = (target: string, p: string, space = ' ') =>
      `UPDATE${space}${target} SET NOTE='x' WHERE ${p}`;
    const cases: [string, (condition: string) => string, object][] = [
      ['unknown-main', (p) => update('NOPE_T', p), nativeFailure('unknown-table')],
      ['missing-db', (p) => update('GONE_T', p), nativeFailure('missing-db')],
      ['tab-write', (p) => update('UPPER_T', p, '\t'), nativeFailure('unrecognized-statement')],
      [
        'extraction-bounds',
        (p) => `DELETE  FROM UPPER_T WHERE (${p}) AND '${'ß'.repeat(24)} DELETE FROM ' = 'x'`,
        nativeFailure('extraction-bounds'),
      ],
      ['known', (p) => update('UPPER_T', p), constructed],
    ];
    const guards: [string, RefusalKind, string, RegExp?][] = [
      ['depth', 'quota', deep, /入れ子/],
      ['write-concat', 'quota', "'a'||'b'||'c'||'d'='abcd'", /連結式/],
      ['write-nodes', 'quota', wide, /式がリソース制限/],
      ['auth-root', 'authorization', protectedRoot],
      [
        'auth-quoted-cte',
        'authorization',
        'EXISTS (WITH Q AS (SELECT 1 AS I FROM "Xtea_App_Versions") SELECT I FROM Q)',
      ],
      ['qualified', 'authorization', 'EXISTS (SELECT 1 FROM main.UPPER_T)'],
      ['helper', 'authorization', 'xtea_upper(1) IS NULL'],
    ];
    for (const [cause, make, native] of cases) {
      expect(f.classify(sqlForm(make('1=1'))), cause).toMatchObject(native);
      for (const [guard, kind, predicate, diagnostic] of guards)
        assertRefusal(f, make(predicate), kind, `${guard} × ${cause}`, diagnostic);
      if (cause === 'known') assertRefusal(f, make(composed), 'd16', 'known write');
      else expect(f.classify(sqlForm(make(composed))), cause).toMatchObject(native);
      // The public write grammar does not type a subquery just to find D16.
      expect(f.classify(sqlForm(make(longType))), cause).toMatchObject(native);
      expect(
        f.classify({ ...sqlForm(make('1=1')), orderByLength: 100_001 }),
        `order-cap × ${cause}`,
      ).toMatchObject({ outcome: 'refusal', kind: 'quota' });
    }
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a r5: quota > authorization > native failure > D16', () => {
  const f = authoredFixture();
  try {
    const read = (table: string, predicate: string) => `SELECT ID FROM ${table} WHERE ${predicate}`;
    assertRefusal(
      f,
      read('GONE_T', `${longType} AND ${protectedRoot} AND ${deep}`),
      'quota',
      'all guards',
      /入れ子/,
    );
    assertRefusal(f, read('GONE_T', deep), 'quota', 'quota alone', /入れ子/);
    assertRefusal(
      f,
      read('GONE_T', `${longType} AND ${protectedRoot}`),
      'authorization',
      'auth over native and d16',
    );
    assertRefusal(f, read('GONE_T', protectedRoot), 'authorization', 'auth alone');
    expect(f.classify(sqlForm(read('GONE_T', longType)))).toMatchObject(
      nativeFailure('missing-db'),
    );
    assertRefusal(f, read('UPPER_T', longType), 'd16', 'same D16 with successful constructor');
    const write = (table: string, predicate: string) =>
      `UPDATE ${table} SET NOTE='x' WHERE ${predicate}`;
    const helper = 'xtea_upper(1) IS NULL';
    assertRefusal(
      f,
      write('GONE_T', `${helper} AND ${composed} AND ${wide}`),
      'quota',
      'write node quota beats auth',
      /式がリソース制限/,
    );
    assertRefusal(f, write('GONE_T', wide), 'quota', 'write node quota alone');
    assertRefusal(
      f,
      write('GONE_T', `${helper} AND ${composed}`),
      'authorization',
      'write auth beats native',
    );
    assertRefusal(f, write('GONE_T', helper), 'authorization', 'write auth alone');
    expect(f.classify(sqlForm(write('GONE_T', composed)))).toMatchObject(
      nativeFailure('missing-db'),
    );
    assertRefusal(
      f,
      write('UPPER_T', composed),
      'd16',
      'same binary operation with successful constructor',
    );
    // On the legacy public path the helper still comes before the write node budget.
    const error = thrownError(() =>
      compileOperatorWrite(f.db, f.document, write('UPPER_T', `${helper} AND ${wide}`), 'update'),
    );
    expect(error.message).toMatch(/内部関数 xtea_upper/);
    expect(isTerminalHostError(error)).toBe(true);
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a r5: native null does not look for a later refusal or a deferral origin', () => {
  const f = authoredFixture();
  try {
    for (const [text, reason] of [
      ["SELECT X'01'||X'20' AS B FROM NOPE_T", 'unknown-table'],
      ['SELECT COUNT(DISTINCT NOTE) FROM GONE_T', 'missing-db'],
      [
        'SELECT CASE AMOUNT WHEN COALESCE(CAST(AMOUNT AS REAL), (SELECT * FROM\t(SELECT ID FROM\tUPPER_T) AS Q)) THEN (SELECT COUNT(DISTINCT NOTE) FROM\tUPPER_T) ELSE 0 END FROM GONE_T',
        'missing-db',
      ],
      [
        'WITH D(V) AS (SELECT NOTE FROM NOPE_T) SELECT (SELECT DISTINCT V FROM D) AS V, COUNT(DISTINCT NOTE) FROM UPPER_T',
        'unrecognized-statement',
      ],
      [
        'SELECT LABEL FROM GONE_T UNION DISTINCT SELECT LABEL FROM UPPER_T UNION ALL SELECT MISSING FROM UPPER_T',
        'missing-db',
      ],
      [
        'SELECT AMOUNT FROM GONE_T UNION ALL SELECT * FROM (SELECT AMOUNT FROM UPPER_T) Q',
        'missing-db',
      ],
      ['SELECT LABEL FROM GONE_T UNION SELECT NOTE, ID FROM UPPER_T ORDER BY 1', 'missing-db'],
      ['SELECT LABEL FROM GONE_T UNION SELECT * FROM NOPE_T ORDER BY 1', 'missing-db'],
      ['SELECT COUNT(DISTINCT B.NOTE) FROM NOPE_T A JOIN UPPER_T B USING (LABEL)', 'unknown-table'],
      ['SELECT AMOUNT IN (SELECT * FROM\tNOPE_T), COUNT(DISTINCT NOTE) FROM GONE_T', 'missing-db'],
    ] as const)
      expect(f.classify(sqlForm(text)), text).toMatchObject(nativeFailure(reason));
  } finally {
    f.db.close();
  }
  const imported = importedFixture();
  try {
    const doc = imported.reload();
    const table = doc.tables.find((item) => item.attributes.ModuleID === 'PHYS_IMP')!;
    const read = `SELECT COUNT(DISTINCT NOTE_I) AS N FROM ${table.id}`;
    expect(imported.classify(sqlForm(read), doc)).toMatchObject({
      outcome: 'refusal',
      kind: 'd16',
    });
    expect(imported.classify(sqlForm(`WITH Q AS (${read}) SELECT N FROM Q`), doc)).toMatchObject(
      nativeFailure('unrecognized-statement'),
    );
  } finally {
    imported.db.close();
  }
});

test('FIX-1124b 1a r5: only the public compiler’s first positive D16 becomes a construction refusal', () => {
  const f = authoredFixture();
  const execute = (text: string, operation = 'select') =>
    executeTableOperator(f.db, f.document, {
      operation,
      table: 'UPPER_T',
      keys: [],
      fields: '',
      order: '',
      distinct: false,
      sqlText: text,
    });
  try {
    for (const [text, operation, message] of [
      ['SELECT COUNT(DISTINCT NOTE) FROM UPPER_T', 'select', /COUNT DISTINCT.*重複比較/],
      ['SELECT MIN(DISTINCT NOTE) FROM UPPER_T', 'select', /MIN DISTINCT.*重複比較/],
      [
        'SELECT LABEL FROM UPPER_T UNION DISTINCT SELECT LABEL FROM UPPER_T',
        'select',
        /集合演算.*空白補完/,
      ],
      ["SELECT CAST(AMOUNT AS REAL), X'01'||X'20' FROM UPPER_T", 'select', /computed binary/],
      ["SELECT ID FROM UPPER_T ORDER BY X'01'", 'select', /binary.*D16/],
      ["UPDATE UPPER_T SET NOTE=X'01'||X'20'", 'update', /computed binary/],
      ["UPDATE UPPER_T SET NOTE='x' WHERE NOTE='y'", 'update', /重複比較/],
    ] as const) {
      const publicError = thrownError(() => execute(text, operation));
      const constructorError = assertRefusal(f, text, 'd16', text, message);
      expect(publicError.message, text).toBe(constructorError.message);
      expect(isTerminalHostError(publicError), text).toBe(true);
      expect(operatorRefusalKind(publicError), text).toBe('d16');
    }
    for (const [text, operation, terminal, message] of [
      [
        'SELECT COUNT(DISTINCT MISSING), COUNT(DISTINCT NOTE) FROM UPPER_T',
        'select',
        true,
        /列型を解決できません/,
      ],
      [
        'SELECT CAST(AMOUNT AS REAL), COUNT(DISTINCT NOTE) FROM UPPER_T',
        'select',
        false,
        /DECIMALを浮動小数点/,
      ],
      [
        'SELECT AMOUNT FROM UPPER_T UNION ALL SELECT * FROM (SELECT AMOUNT FROM UPPER_T) Q',
        'select',
        false,
        /明示的な列/,
      ],
      [
        'SELECT LABEL, LABEL FROM UPPER_T UNION ALL SELECT LABEL, LABEL FROM UPPER_T ORDER BY 1',
        'select',
        true,
        /一意のAS別名/,
      ],
      [
        "UPDATE UPPER_T SET NOTE='x' WHERE MISSING=1 AND NOTE='y'",
        'update',
        false,
        /定義外\/仮想項目/,
      ],
    ] as const) {
      const first = thrownError(() => execute(text, operation));
      expect(first.message, text).toMatch(message);
      expect(isTerminalHostError(first), text).toBe(terminal);
      expect(operatorRefusalKind(first), text).toBeUndefined();
      expect(f.classify(sqlForm(text)), text).toMatchObject(constructed);
    }
    const wildcard = 'SELECT * FROM UPPER_T UNION ALL SELECT * FROM UPPER_T';
    expect(execute(wildcard)).toHaveLength(4);
    expect(f.classify(sqlForm(wildcard))).toMatchObject(constructed);
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a r6: construction uses the public first refusal with installed alias bindings', () => {
  const f = authoredFixture();
  const execute = (sqlText: string) =>
    executeTableOperator(f.db, f.document, {
      operation: 'select',
      table: 'UPPER_T',
      keys: [],
      fields: '',
      order: '',
      distinct: false,
      sqlText,
    });
  try {
    // The pinned SQLite PEG rejects explicit CROSS JOIN after AS U. Preserve
    // that public refusal; JOIN ... ON 1=1 reaches the same binding case.
    const cross = 'SELECT COUNT(DISTINCT NOTE) FROM UPPER_T AS U CROSS JOIN origin_upper AS P';
    const syntax = thrownError(() => execute(cross));
    expect(syntax.message).toContain('SQL式を解析できません（位置 47）');
    expect(isTerminalHostError(syntax)).toBe(true);
    expect(operatorRefusalKind(syntax)).toBeUndefined();
    expect(f.classify(sqlForm(cross))).toMatchObject(constructed);
    const from = 'FROM UPPER_T AS U JOIN origin_upper AS P ON 1=1';
    const ambiguous = `SELECT COUNT(DISTINCT NOTE) ${from}`;
    const publicError = thrownError(() => execute(ambiguous));
    expect(publicError.message).toBe(
      'TableOperator SQL: D16(3) COUNT DISTINCT: 列型を解決できません（位置 23）。',
    );
    expect(operatorRefusalKind(publicError)).toBeUndefined();
    expect(isTerminalHostError(publicError)).toBe(true);
    expect(operatorStatementRefusal(publicError)).toEqual({
      kind: 'undecided',
      reason: 'unresolved-binding',
      source: 'raw-sql',
      offset: ambiguous.indexOf('NOTE'),
    });
    expect(f.classify(sqlForm(ambiguous))).toMatchObject(constructed);
    // The constructor D16 bit and the execute origin are independent.
    const qualified = `SELECT COUNT(DISTINCT P.NOTE) ${from}`;
    const admittedError = assertRefusal(f, qualified, 'd16', 'resolved alias');
    const executeError = thrownError(() => execute(qualified));
    expect(admittedError.message).toBe(executeError.message);
    expect(operatorStatementRefusal(admittedError)).toMatchObject({
      kind: 'source-illegal',
      reason: 'noncomparable-type',
    });
    expect(operatorStatementRefusal(admittedError)).toEqual(operatorStatementRefusal(executeError));
    const withoutCatalog = new DatabaseSync(':memory:');
    try {
      const sql = 'SELECT COUNT(DISTINCT NOTE) FROM UPPER_T';
      expect(
        classifyTableOperatorConstruction(withoutCatalog, f.document, {
          receiver: 'owner',
          ...sqlForm(sql),
        }),
      ).toMatchObject(constructed);
    } finally {
      withoutCatalog.close();
    }
  } finally {
    f.db.close();
  }
});

test.each(['cold', 'warm'] as const)(
  'FIX-1124b 1a r7: the public lexical refusal precedes typing without registering on a %s connection',
  (temperature) => {
    const f = authoredFixture();
    if (temperature === 'warm') registerQueryFunctions(f.db);
    f.db.function('registered_scope', () => {
      throw new Error('must not evaluate the registered function');
    });
    const registry = f.db.prepare('PRAGMA function_list');
    const before = registry.all();
    expect(before.some((row) => row.name === 'xtea_number_key')).toBe(temperature === 'warm');
    const scalar = vi.spyOn(f.db, 'function');
    const aggregate = vi.spyOn(f.db, 'aggregate');
    const prepare = vi.spyOn(f.db, 'prepare');
    const exec = vi.spyOn(f.db, 'exec');
    try {
      const text =
        'SELECT COUNT(DISTINCT NOTE) FROM UPPER_T WHERE EXISTS (WITH xtea_scope(ID) AS (SELECT ID FROM UPPER_T) SELECT ID FROM xtea_scope)';
      const registered = text.replaceAll('xtea_scope', 'registered_scope');
      expect(f.classify(sqlForm(text))).toMatchObject(constructed);
      expect(f.classify(sqlForm(registered))).toMatchObject(constructed);
      expect(
        f.classify(sqlForm(text.replace('FROM UPPER_T WHERE', 'FROM GONE_T WHERE'))),
      ).toMatchObject(nativeFailure('missing-db'));
      const ordinary = text.replaceAll('xtea_scope', 'scope_t');
      const d16 = assertRefusal(f, ordinary, 'd16', 'no earlier lexical refusal');
      expect(registry.all()).toEqual(before);
      expect(scalar).not.toHaveBeenCalled();
      expect(aggregate).not.toHaveBeenCalled();
      expect(exec).not.toHaveBeenCalled();
      expect(prepare.mock.calls.map(([sql]) => sql)).toEqual([
        'PRAGMA function_list',
        'SELECT table_id, physical FROM xtea_table_bindings WHERE document = ?',
        'PRAGMA function_list',
        'SELECT table_id, physical FROM xtea_table_bindings WHERE document = ?',
        'PRAGMA function_list',
        'PRAGMA function_list',
        'SELECT table_id, physical FROM xtea_table_bindings WHERE document = ?',
      ]);
      for (const [sql, name] of [
        [text, 'xtea_scope'],
        [registered, 'registered_scope'],
      ] as const) {
        const publicError = thrownError(() => compileOperatorRead(f.db, f.document, sql));
        expect(publicError.message).toBe(
          `TableOperator SQL: 内部関数 ${name} は指定できません（位置 ${sql.indexOf(name) + 1}）。`,
        );
        expect(isTerminalHostError(publicError)).toBe(true);
        expect(operatorRefusalKind(publicError)).toBeUndefined();
        expect(operatorStatementRefusal(publicError)).toBeUndefined();
      }
      expect(thrownError(() => compileOperatorRead(f.db, f.document, ordinary)).message).toBe(
        d16.message,
      );
      // Snapshot parity relies on any newly installed helper already being
      // covered by the reserved namespace. Keep this explicit on a cold DB.
      const oldNames = new Set(before.filter((row) => row.builtin === 0).map((row) => row.name));
      expect(
        registry
          .all()
          .filter(
            (row) =>
              row.builtin === 0 && !oldNames.has(row.name) && !/^xtea_/i.test(String(row.name)),
          ),
      ).toEqual([]);
    } finally {
      exec.mockRestore();
      prepare.mockRestore();
      aggregate.mockRestore();
      scalar.mockRestore();
      f.db.close();
    }
  },
);

test('FIX-1124b 1a r5: one bounded guest parse and no public typing before native success', () => {
  const f = authoredFixture();
  const parse = vi.spyOn(operatorParser, 'astify');
  const emit = vi.spyOn(operatorParser, 'sqlify');
  try {
    for (const [text, reason] of [
      ['SELECT ID FROM GONE_T WHERE ID=(SELECT ID FROM UPPER_T)', 'missing-db'],
      [
        'WITH D AS (SELECT NOTE FROM UPPER_T) SELECT COUNT(DISTINCT NOTE) FROM D',
        'unrecognized-statement',
      ],
      ["UPDATE NOPE_T SET NOTE=X'01'||X'20'", 'unknown-table'],
    ] as const) {
      parse.mockClear();
      expect(f.classify(sqlForm(text))).toMatchObject(nativeFailure(reason));
      expect(parse, text).toHaveBeenCalledTimes(1);
      expect(emit, text).not.toHaveBeenCalled();
    }
    parse.mockClear();
    expect(f.classify(sqlForm('SELECT ID FROM UPPER_T'))).toMatchObject(constructed);
    expect(parse).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledTimes(1);
    parse.mockClear();
    assertRefusal(f, `SELECT ID FROM UPPER_T WHERE ${deep}`, 'quota', 'preflight before PEG');
    expect(parse).not.toHaveBeenCalled();
    parse.mockImplementationOnce(() => {
      throw new RangeError('Maximum call stack size exceeded');
    });
    assertRefusal(f, 'SELECT ID FROM NOPE_T WHERE (ID=1)', 'quota', 'stack', /入れ子.*位置 29/);
    const fault = new Error('parser adapter fault');
    parse.mockImplementationOnce(() => {
      throw fault;
    });
    expect(() => f.classify(sqlForm('SELECT ID FROM NOPE_T'))).toThrow(fault);
    expect(f.classify(sqlForm('SELECT ID FROM NOPE_T WHERE'))).toMatchObject(
      nativeFailure('unknown-table'),
    );
    expect(f.classify(sqlForm('SELECT ID FROM UPPER_T WHERE'))).toMatchObject(constructed);
  } finally {
    parse.mockRestore();
    emit.mockRestore();
    f.db.close();
  }
});

test('FIX-1124b 1a r3: authorize parsed relations, never aliases, literals or CTE declarations', () => {
  const f = authoredFixture();
  try {
    for (const text of [
      'SELECT * FROM main.sqlite_schema',
      'SELECT * FROM "temp"."xtea_app_versions"',
      'SELECT ID FROM SUB.SUB_T',
      'SELECT * FROM (SELECT ID FROM UPPER_T) AS q, sqlite_schema',
      'SELECT * FROM UPPER_T AS q, sqlite_schema',
      'SELECT DENSE_RANK() OVER (ORDER BY ID) FROM GONE_T, sqlite_schema',
      'WITH Q AS (SELECT ID FROM UPPER_T AS xtea_app_versions) SELECT * FROM xtea_app_versions',
      'SELECT 1 FROM UPPER_T WHERE EXISTS (WITH sqlite_schema(ID) AS (SELECT ID FROM UPPER_T) SELECT ID FROM sqlite_schema) AND EXISTS (SELECT 1 FROM sqlite_schema)',
      'WITH sqlite_schema(ID) AS (SELECT ID FROM UPPER_T) SELECT 1 FROM main.sqlite_schema',
      "UPDATE xtea_app_versions SET NOTE='a'",
      'INSERT INTO main.UPPER_T (ID) VALUES (1)',
      'DELETE FROM temp.UPPER_T',
      'INSERT INTO GONE_T (ID) SELECT ID FROM sqlite_schema',
      'DELETE FROM GONE_T WHERE EXISTS (SELECT 1 FROM xtea_app_versions)',
    ])
      assertRefusal(f, text, 'authorization', text);
    for (const [text, reason] of [
      [
        'WITH q AS (SELECT ID FROM UPPER_T), "Xtea_App_Versions" AS (SELECT ID FROM q) SELECT ID FROM xtea_app_versions',
        'unrecognized-statement',
      ],
      [
        'WITH Q AS (SELECT ID FROM xtea_app_versions), "Xtea_App_Versions"(ID) AS (SELECT ID FROM UPPER_T) SELECT ID FROM Q',
        'unrecognized-statement',
      ],
      [
        'SELECT LABEL AS xtea_app_versions, ID FROM GONE_T ORDER BY ID, xtea_app_versions',
        'missing-db',
      ],
      ["SELECT ' FROM xtea_app_versions ' AS L FROM UPPER_T", 'unknown-table'],
    ])
      expect(f.classify(sqlForm(text!)), text).toMatchObject(nativeFailure(reason!));
    f.db.function('registered_probe', () => {
      throw new Error('must not evaluate');
    });
    assertRefusal(
      f,
      'SELECT registered_probe() FROM NOPE_T',
      'authorization',
      'registered helper',
      /registered_probe.*位置 8/,
    );
    const helperAndCte =
      'WITH xtea_upper(V) AS (SELECT ID FROM UPPER_T) SELECT xtea_upper(V) FROM xtea_upper';
    assertRefusal(
      f,
      helperAndCte,
      'authorization',
      'helper vs CTE spelling',
      new RegExp(`位置 ${helperAndCte.lastIndexOf('xtea_upper(V)') + 1}`),
    );
  } finally {
    f.db.close();
  }
});

test.each(['cold', 'warm'] as const)(
  'FIX-1124b 1a r4: masked authored helpers refuse on a %s connection without registration',
  (temperature) => {
    const db = new DatabaseSync(':memory:');
    const document = newDocument('runtime', 'AUTH', 'Helper authorization');
    const table = newTable('GONE_T', 'GONE_T');
    table.attributes.DB = 'UNDECLARED';
    table.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER' }];
    document.tables = [table];
    db.exec('CREATE TABLE xtea_table_bindings(document TEXT, table_id TEXT, physical TEXT)');
    if (temperature === 'warm') registerQueryFunctions(db);
    const registry = db.prepare('PRAGMA function_list');
    const before = registry.all();
    expect(before.some((row) => row.name === 'xtea_number_key' && row.builtin === 0)).toBe(
      temperature === 'warm',
    );
    const scalar = vi.spyOn(db, 'function');
    const aggregate = vi.spyOn(db, 'aggregate');
    const parse = vi.spyOn(operatorParser, 'astify');
    const request = (text: string) => ({ receiver: 'owner' as const, ...sqlForm(text) });
    try {
      const bound = 'SELECT ID FROM GONE_T LIMIT xtea_query_bound(0,1,0,1,1)';
      for (const [sql, helper] of [
        [bound, 'xtea_query_bound'],
        [
          '  SELECT MIN(DISTINCT ID) FROM GONE_T LIMIT 2 OFFSET Xtea_Query_Bound(0,1,0,1,1)',
          'Xtea_Query_Bound',
        ],
        [
          'SELECT SUM(ID) OVER (ORDER BY ID RANGE BETWEEN xtea_upper(1) PRECEDING AND CURRENT ROW) FROM GONE_T',
          'xtea_upper',
        ],
        ['SELECT COUNT(DISTINCT xtea_marker_sum(ID)) FROM GONE_T', 'xtea_marker_sum'],
        ['SELECT COUNT(DISTINCT xtea_marker_sum()) FROM GONE_T', 'xtea_marker_sum'],
        ['SELECT MIN(DISTINCT xtea_marker_min(ID)) FROM GONE_T', 'xtea_marker_min'],
        ['SELECT COUNT(DISTINCT "xtea_marker_sum"(ID)) FROM GONE_T', 'xtea_marker_sum'],
      ] as const) {
        parse.mockClear();
        const position = sql.indexOf(helper) + (sql.includes(`"${helper}"`) ? 0 : 1);
        const result = classifyTableOperatorConstruction(db, document, request(sql));
        expect(result, sql).toMatchObject({ outcome: 'refusal', kind: 'authorization' });
        if (result.outcome !== 'refusal') throw new Error(sql);
        expect(result.error.message).toBe(
          `TableOperator SQL: 内部関数 ${helper} は指定できません（位置 ${position}）。`,
        );
        expect(isTerminalHostError(result.error)).toBe(true);
        expect(parse, sql).toHaveBeenCalledTimes(1);
        if (helper.toUpperCase() === 'XTEA_QUERY_BOUND')
          expect(parse.mock.calls[0]![0]).not.toContain(helper);
      }
      for (const text of [
        'SELECT MIN(DISTINCT ID) FROM GONE_T LIMIT 1',
        "SELECT 'LIMIT xtea_query_bound(0,1,0,1,1)' AS L FROM GONE_T",
      ])
        expect(classifyTableOperatorConstruction(db, document, request(text))).toMatchObject(
          nativeFailure('missing-db'),
        );
      expect(registry.all()).toEqual(before);
      expect(scalar).not.toHaveBeenCalled();
      expect(aggregate).not.toHaveBeenCalled();
      // The old public authorizer still refuses at the original position and
      // retains its pre-refusal lazy registration on a cold connection.
      const error = thrownError(() => compileOperatorRead(db, document, bound));
      expect(error.message).toBe(
        `TableOperator SQL: 内部関数 xtea_query_bound は指定できません（位置 ${bound.indexOf('xtea_query_bound') + 1}）。`,
      );
      expect(isTerminalHostError(error)).toBe(true);
      expect(
        registry.all().some((row) => row.name === 'xtea_number_key' && row.builtin === 0),
      ).toBe(true);
      if (temperature === 'warm') {
        expect(scalar).not.toHaveBeenCalled();
        expect(aggregate).not.toHaveBeenCalled();
        expect(registry.all()).toEqual(before);
      } else {
        expect(scalar).toHaveBeenCalled();
        expect(aggregate).toHaveBeenCalled();
      }
    } finally {
      parse.mockRestore();
      scalar.mockRestore();
      aggregate.mockRestore();
      db.close();
    }
  },
);

test('FIX-1124b 1a r5: ROW_NUMBER and renamed DISTINCT calls retain authored authorization evidence', () => {
  const f = authoredFixture();
  const rowNumber = 'SELECT row_Number() OVER () AS RN FROM UPPER_T';
  const framed =
    'SELECT SUM(ID) OVER (ORDER BY ID RANGE BETWEEN (mIn(DISTINCT ID)) PRECEDING AND CURRENT ROW) FROM GONE_T';
  const parse = vi.spyOn(operatorParser, 'astify');
  try {
    expect(f.classify(sqlForm(rowNumber))).toMatchObject(constructed);
    expect(f.classify(sqlForm(framed))).toMatchObject(nativeFailure('missing-db'));
    for (const [helper, text] of [
      ['row_Number', rowNumber],
      ['mIn', framed],
    ] as const) {
      f.db.function(helper.toLowerCase(), () => {
        throw new Error('must not evaluate the helper');
      });
      parse.mockClear();
      const error = assertRefusal(f, text, 'authorization', text);
      expect(parse).toHaveBeenCalledTimes(1);
      expect(parse.mock.calls[0]![0]).not.toContain(helper);
      expect(error.message).toBe(
        `TableOperator SQL: 内部関数 ${helper} は指定できません（位置 ${text.indexOf(helper) + 1}）。`,
      );
      const publicError = thrownError(() => compileOperatorRead(f.db, f.document, text));
      expect(publicError.message).toBe(error.message);
      expect(isTerminalHostError(publicError)).toBe(true);
    }
  } finally {
    parse.mockRestore();
    f.db.close();
  }
});

test('FIX-1124b 1a r6: erased frame queries retain authored references and their CTE scope', () => {
  const f = authoredFixture();
  try {
    const blocked =
      'SELECT SUM(ID) OVER (ORDER BY ID ROWS (SELECT 1 FROM main.sqlite_schema) PRECEDING) FROM GONE_T';
    expect(assertRefusal(f, blocked, 'authorization', 'removed physical schema').message).toContain(
      `位置 ${blocked.indexOf('main.sqlite_schema') + 1}）`,
    );
    expect(
      f.classify(sqlForm(blocked.replace('FROM main.sqlite_schema', 'FROM\tUPPER_T'))),
    ).toMatchObject(nativeFailure('missing-db'));
    // Scope is inherited into erased operands, and never leaked to a sibling.
    const scoped =
      'WITH "Xtea_App_Versions" AS (SELECT 1 AS B FROM UPPER_T) SELECT SUM(ID) OVER (ORDER BY ID ROWS (SELECT B FROM xtea_app_versions) PRECEDING) FROM GONE_T';
    expect(f.classify(sqlForm(scoped))).toMatchObject(nativeFailure('unrecognized-statement'));
    const local =
      '(WITH q AS (SELECT 1 AS B FROM UPPER_T), "Xtea_App_Versions" AS (SELECT B FROM q) SELECT B FROM xtea_app_versions)';
    const two = `WITH q AS (SELECT 1 FROM UPPER_T) SELECT SUM(ID) OVER (ORDER BY ID RANGE BETWEEN ${local} PRECEDING AND (SELECT 1 FROM xtea_app_versions) FOLLOWING) FROM GONE_T`;
    expect(assertRefusal(f, two, 'authorization', 'CTE name does not leak').message).toContain(
      `位置 ${two.lastIndexOf('xtea_app_versions') + 1}）`,
    );
    expect(
      f.classify(
        sqlForm(
          two.replace('(SELECT 1 FROM xtea_app_versions) FOLLOWING', '(SELECT 1 FROM q) FOLLOWING'),
        ),
      ),
    ).toMatchObject(nativeFailure('unrecognized-statement'));
    const unbound = 'SELECT 1 FROM "xtea_app_versions"';
    const scopedEarlier =
      'WITH xtea_app_versions AS (SELECT 1 FROM UPPER_T) SELECT 1 FROM xtea_app_versions';
    const sameName = `SELECT SUM(ID) OVER (ROWS (SELECT EXISTS (${scopedEarlier}) AND EXISTS (${unbound})) PRECEDING) FROM GONE_T`;
    expect(
      assertRefusal(f, sameName, 'authorization', 'offset of actual unbound reference').message,
    ).toContain(`位置 ${sameName.lastIndexOf('"xtea_app_versions"') + 1}）`);
    const nested =
      'SELECT SUM(ID) OVER (ORDER BY ID ROWS (SELECT SUM(ID) OVER (ORDER BY ID ROWS (SELECT 1 FROM main.sqlite_schema) PRECEDING) FROM UPPER_T) PRECEDING) FROM GONE_T';
    expect(assertRefusal(f, nested, 'authorization', 'nested frame').message).toContain(
      `位置 ${nested.indexOf('main.sqlite_schema') + 1}）`,
    );
    const fn =
      '  SELECT SUM(ID) OVER (ORDER BY ID GROUPS (SELECT MIN(DISTINCT ID) FROM UPPER_T LIMIT Xtea_Query_Bound(0,1,0,1,1)) PRECEDING) FROM GONE_T';
    expect(
      assertRefusal(f, fn, 'authorization', 'helper removed inside erased query').message,
    ).toBe(
      `TableOperator SQL: 内部関数 Xtea_Query_Bound は指定できません（位置 ${fn.indexOf('Xtea_Query_Bound') + 1}）。`,
    );
    const quoted =
      "SELECT SUM(ID) OVER (ORDER BY ID ROWS (SELECT 'Xtea_Upper'(1)) PRECEDING) FROM GONE_T";
    expect(assertRefusal(f, quoted, 'authorization', 'quoted call in erased query').message).toBe(
      `TableOperator SQL: 内部関数 Xtea_Upper は指定できません（位置 ${quoted.indexOf("'Xtea_Upper'") + 1}）。`,
    );
    expect(
      f.classify(
        sqlForm(
          "SELECT SUM(ID) OVER (ORDER BY ID ROWS ('SELECT 1 FROM main.sqlite_schema') PRECEDING) FROM GONE_T",
        ),
      ),
    ).toMatchObject(nativeFailure('unknown-table'));
    // The DISTINCT restoration itself discards arguments after the first one.
    assertRefusal(
      f,
      'SELECT MIN(DISTINCT ID, (SELECT 1 FROM main.sqlite_schema)) FROM GONE_T',
      'authorization',
      'discarded DISTINCT argument',
    );
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a r7: malformed frame spans do not invent authorization or hide other evidence', () => {
  const f = authoredFixture();
  try {
    const malformed = 'SELECT SUM(ID) OVER (ORDER BY ID ROWS (SELECT) PRECEDING) FROM GONE_T';
    expect(f.classify(sqlForm(malformed))).toMatchObject(nativeFailure('missing-db'));
    expect(f.classify(sqlForm(malformed.replace('GONE_T', 'UPPER_T')))).toMatchObject(constructed);
    const sibling =
      'SELECT SUM(ID) OVER (ORDER BY ID ROWS BETWEEN (SELECT) PRECEDING AND (SELECT 1 FROM main.sqlite_schema) FOLLOWING) FROM GONE_T';
    expect(
      assertRefusal(f, sibling, 'authorization', 'parseable protected sibling').message,
    ).toContain(`位置 ${sibling.indexOf('main.sqlite_schema') + 1}）`);
    const outer = malformed + ' WHERE xtea_upper(ID) = 1';
    assertRefusal(
      f,
      outer,
      'authorization',
      'positive outer call after frame syntax',
      /xtea_upper/,
    );
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a r8: a failed frame helper does not mask the first public D16', () => {
  const f = authoredFixture();
  try {
    const text =
      "SELECT X'01'||X'20' AS B, SUM(ID) OVER (ORDER BY ID ROWS (WITH) PRECEDING) FROM UPPER_T";
    const offset = text.indexOf("X'01'");
    const publicError = thrownError(() => compileOperatorRead(f.db, f.document, text));
    expect(operatorRefusalKind(publicError)).toBe('d16');
    expect(isTerminalHostError(publicError)).toBe(true);
    expect(publicError.message).toContain(
      `computed binary の生成は許可されません（位置 ${offset + 1}）。`,
    );
    expect(operatorStatementRefusal(publicError)).toEqual({
      kind: 'd16',
      reason: 'computed-binary',
      source: 'raw-sql',
      offset,
    });
    const privateError = assertRefusal(f, text, 'd16', 'computed binary before frame typing');
    expect(privateError.message).toBe(publicError.message);
    expect(operatorStatementRefusal(privateError)).toEqual(operatorStatementRefusal(publicError));
    expect(f.classify(sqlForm(text.replace('UPPER_T', 'GONE_T')))).toMatchObject(
      nativeFailure('missing-db'),
    );
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a r4: duplicate CTE declarations keep the public unresolved diagnostic', () => {
  const f = authoredFixture();
  try {
    const sql =
      'WITH Q(V) AS (SELECT NOTE FROM UPPER_T), Q(N) AS (SELECT COUNT(DISTINCT V) FROM Q) SELECT N FROM Q';
    const error = thrownError(() => compileOperatorRead(f.db, f.document, sql));
    expect(error.message).toBe(
      'TableOperator SQL: D16(3) COUNT DISTINCT: 列型を解決できません（位置 8）。',
    );
    expect(isTerminalHostError(error)).toBe(true);
    expect(operatorRefusalKind(error)).toBeUndefined();
    expect(f.classify(sqlForm(sql))).toMatchObject(nativeFailure('unrecognized-statement'));
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a: construction classification and statement binding stay in admitted host lanes', () => {
  const f = authoredFixture();
  try {
    // Old guest entry: the public WITH still constructs and executes through
    // the unchanged guest constructor and __table host bridge, on both factories.
    expect(
      f.run(`const w=instance.createTableOperator('WITH q(V) AS (SELECT NOTE FROM UPPER_T) SELECT V FROM q');
        const rows=w.execute(); const notes=[]; while(w.next()) notes.push(w.getValueOf('V'));
        session.setAttribute('Result',JSON.stringify([rows,notes]));`),
    ).toEqual([2, ['first', 'second']]);
    expect(
      f.run(`const s=session.createTableOperator('Select','UPPER_T');
        session.setAttribute('Result',JSON.stringify(s.execute()));`),
    ).toBe(2);
  } finally {
    f.db.close();
  }
  // Stage 12 (design row 12 and §5 leakage checks) ships the registered
  // workspace graph; it does not move classification into the legacy bridge.
  // Audit lexical regions too: the legacy ListInvocation and RuleExecution
  // bridges share these files and must not become consumers. Keep explicit
  // checkout-relative roots so a changed production module selects this scan.
  const sourceFiles = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      return /\.[cm]?[jt]sx?$/.test(entry.name) ? [path] : [];
    });
  const definition = fileURLToPath(new URL('./application-table-operator.ts', import.meta.url));
  const repo = fileURLToPath(new URL('../../../', import.meta.url));
  const productionRoots = [
    'packages/storage/src',
    'packages/model/src',
    'packages/legacy-import/src',
    'apps/server/src',
    'apps/web/src',
  ];
  const classifier = /\bclassifyTableOperatorConstruction\b/g;
  const references = (source: string) => source.match(classifier)?.length ?? 0;
  const privateAdapters = new Map([
    [
      join(repo, 'packages/storage/src/application-independent-operators.ts'),
      [['export function createIndependentOperators', 'type Admission', 1]] as const,
    ],
    [
      join(repo, 'packages/storage/src/index.ts'),
      // W1: host-switched borrowed roots and their detached XF310 addition children.
      [
        [
          '    if (this.#workspaceEnabled) {\n      const fn = active.document.functions.find',
          '    let publishedBaseline',
          1,
        ],
        ['      const startChild: WorkspaceAdditionChild', '      const expiry = setTimeout', 1],
      ] as const,
    ],
    [
      join(repo, 'packages/storage/src/application-list-invocation.ts'),
      [['export class OwnedListInvocation', undefined, 2]] as const,
    ],
    [
      join(repo, 'packages/storage/src/application-rule-execution.ts'),
      [
        // docs/tasks/FIX-1124b-7d.md; Session.java:801–807,3759–3774.
        [
          "if (this.#ownerlessLogin)\n      bridge(\n        '__constructLoginOperator',",
          "bridge('__table'",
          1,
        ],
        // docs/tasks/FIX-1124b-5b.md: the private direct XF200 adapter reuses 7c's operator lane.
        ['export function directRecordRules', 'export type SyncReadOwner', 1],
        ['export function withOwnedReadRules', 'export function withRules', 1],
      ] as const,
    ],
  ]);
  const uses = productionRoots
    .flatMap((root) => sourceFiles(join(repo, root)))
    .filter(
      (path) =>
        !/\.(test|spec)\.[cm]?[jt]sx?$/.test(path) &&
        path !== definition &&
        references(readFileSync(path, 'utf8')) > 0,
    );
  expect(uses.sort()).toEqual([...privateAdapters.keys()].sort());
  for (const [path, regions] of privateAdapters) {
    let outside = readFileSync(path, 'utf8');
    for (const [start, end, count] of regions) {
      const first = outside.indexOf(start);
      const last = end === undefined ? outside.length : outside.indexOf(end, first);
      expect(first, path).toBeGreaterThanOrEqual(0);
      expect(last, path).toBeGreaterThan(first);
      expect(references(outside.slice(first, last)), path).toBe(count);
      outside = outside.slice(0, first) + outside.slice(last);
    }
    expect(references(outside), path).toBe(1);
    expect(outside, path).toMatch(
      /import\s*\{[^}]*\bclassifyTableOperatorConstruction\b[^}]*\}\s*from '\.\/application-table-operator';/,
    );
  }
  // FIX-1124c selects the execution contract at the host connection, not
  // the construction classifier or an owner policy at a guest entry point.
  const self = readFileSync(definition, 'utf8');
  expect(self.match(/classifyTableOperatorConstruction/g)).toEqual([
    'classifyTableOperatorConstruction',
  ]);
  expect(self).toContain('export function bindRuntimeOperatorStatements');
  expect(self).toContain(
    'const result = executeTableOperator(db, document, input, functionId, { replay });',
  );
  expect(self).toContain('export function executeTableOperator');
  for (const [bridge, entry] of [
    ['application-execution.ts', 'dispatchTableOperator('],
    ['application-rule-execution.ts', 'dispatchTableOperator('],
    ['application-sql-replay.ts', 'dispatchTableOperator('],
    ['application-table-evaluator.ts', 'executeTableOperator('],
  ] as const) {
    const source = readFileSync(fileURLToPath(new URL('./' + bridge, import.meta.url)), 'utf8');
    expect(source, bridge).toContain(entry);
    if (bridge === 'application-table-evaluator.ts') {
      // Stage 12's direct XF200 Evaluator inherits the admitted owner's
      // statement turn only under a coordinator use-right. Its legacy branch
      // returns before binding and a mismatched existing policy is terminal.
      const first = source.indexOf('  #withView<T>(');
      const last = source.indexOf('    } catch (error) {\n      // The 1b', first);
      expect(first).toBeGreaterThanOrEqual(0);
      expect(last).toBeGreaterThan(first);
      const coordinated = source.slice(first, last);
      expect(coordinated).toMatch(
        /if \(!binding\) return run\(\);[\s\S]*coordinator\.manual\(owner, \(db\) =>/,
      );
      expect(coordinated).toContain(
        'if (this.bindStatementTurn && activeTurn && activeTurn !== this.statementTurn)',
      );
      expect(coordinated).toMatch(
        /this\.bindStatementTurn && !activeTurn\s*\? bindOperatorStatementTurn\(db, this\.statementTurn!\)/,
      );
      expect(coordinated).toContain('unbind?.()');
      expect(source.replace(coordinated, '')).not.toMatch(/\bbindOperatorStatementTurn\s*\(/);
      expect(source.match(/\bbindOperatorStatementTurn\s*\(/g)).toHaveLength(1);
    } else if (bridge === 'application-rule-execution.ts') {
      // Both registered fixed-view adapters bind the statement contract;
      // the ordinary RuleExecution and withRules paths still cannot bind it.
      const binding = /\bbindOperatorStatementTurn\s*\(/g;
      let outside = source;
      for (const [start, end] of [
        ['export function directRecordRules', 'export type SyncReadOwner'],
        ['export function withOwnedReadRules', 'export function withRules'],
      ] as const) {
        const first = outside.indexOf(start);
        const last = outside.indexOf(end, first);
        expect(first, bridge).toBeGreaterThanOrEqual(0);
        expect(last, bridge).toBeGreaterThan(first);
        expect(outside.slice(first, last).match(binding), bridge).toHaveLength(1);
        outside = outside.slice(0, first) + outside.slice(last);
      }
      expect(outside, bridge).not.toMatch(binding);
    } else expect(source, bridge).not.toContain('bindOperatorStatementTurn');
  }
});
