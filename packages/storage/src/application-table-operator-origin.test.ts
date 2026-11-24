import { expect, test } from 'vitest';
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
  type TableOperatorConstructionRequest,
} from './application-table-operator';
import { evaluatorDiagnostic } from './application-evaluator-diagnostic';
import { isOperatorResourceLimit } from './application-operator-input';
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

test('FIX-1124b 1a: a certain D16 of a resolved type refuses; unresolved types stay native', () => {
  const f = authoredFixture();
  try {
    const d16 = `WITH D(V) AS (SELECT NOTE FROM UPPER_T) SELECT COUNT(DISTINCT V) AS N FROM D`;
    const refusal = f.classify({ form: { kind: 'sql', text: d16 } });
    expect(refusal).toMatchObject({ outcome: 'refusal', kind: 'd16' });
    expect(isTerminalHostError((refusal as { error: Error }).error)).toBe(true);
    expect((refusal as { error: Error }).error.message).toMatch(/重複比較/);
    // The shared normalization runs before the parse, so an aggregate DISTINCT
    // that raw PEG cannot parse is still a certain D16 of a resolved type.
    expect(
      f.classify({
        form: {
          kind: 'sql',
          text: `WITH D(V) AS (SELECT NOTE FROM UPPER_T) SELECT MIN(DISTINCT V) AS M FROM D`,
        },
      }),
    ).toMatchObject({ outcome: 'refusal', kind: 'd16' });
    // A D16 decidable from the definition wins over the undeclared sub-DB (a).
    expect(
      f.classify({ form: { kind: 'sql', text: 'SELECT COUNT(DISTINCT NOTE) AS N FROM GONE_T' } }),
    ).toMatchObject({ outcome: 'refusal', kind: 'd16' });
    // A plain WITH resolves no table in the original constructor.
    expect(
      f.classify({
        form: { kind: 'sql', text: 'WITH q(V) AS (SELECT NOTE FROM UPPER_T) SELECT V FROM q' },
      }),
    ).toMatchObject({ outcome: 'constructor-failure', reason: 'unrecognized-statement' });
    // RV-OC1A-01: an unresolved type or reference alone is (a), never (c): the
    // unknown table leaves V unprovable, so the terminal marker is not certain.
    expect(
      f.classify({
        form: {
          kind: 'sql',
          text: `WITH D(V) AS (SELECT NOTE FROM NOPE_T) SELECT COUNT(DISTINCT V) AS N FROM D`,
        },
      }),
    ).toMatchObject({ outcome: 'constructor-failure', reason: 'unrecognized-statement' });
  } finally {
    f.db.close();
  }
  const imported = importedFixture();
  try {
    expect(
      imported.classify({
        form: {
          kind: 'sql',
          text: `WITH D(V) AS (SELECT NOTE_I FROM ${imported.impTable.id}) SELECT COUNT(DISTINCT V) AS N FROM D`,
        },
      }),
    ).toMatchObject({ outcome: 'refusal', kind: 'd16' });
    expect(
      imported.classify({
        form: {
          kind: 'sql',
          text: `WITH q(V) AS (SELECT KEY_I FROM ${imported.impTable.id}) SELECT V FROM q`,
        },
      }),
    ).toMatchObject({ outcome: 'constructor-failure', reason: 'unrecognized-statement' });
    expect(
      imported.classify({
        form: {
          kind: 'sql',
          text: `WITH D(V) AS (SELECT NOTE_I FROM NOPE) SELECT COUNT(DISTINCT V) AS N FROM D`,
        },
      }),
    ).toMatchObject({ outcome: 'constructor-failure', reason: 'unrecognized-statement' });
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
    const oversized = 'SELECT ID FROM UPPER_T WHERE NOTE=' + "'" + 'x'.repeat(1_000_000 - 36) + "'";
    expect(oversized.length).toBe(1_000_000);
    expect(f.classify({ form: { kind: 'sql', text: oversized } })).toMatchObject({
      outcome: 'constructed',
    });
    const refused = f.classify({ form: { kind: 'sql', text: oversized + ' ' } });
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

test('FIX-1124b 1a: classification never resolves or attaches a sub-DB (connection state unchanged)', () => {
  const f = authoredFixture();
  try {
    // SUB is declared and really bound; every classification below must decide
    // from the definition alone, leaving the connection untouched.
    const connection = () => f.db.prepare('PRAGMA database_list').all();
    const before = connection();
    expect(before.some((row: { name?: string }) => /^xtea_sub_/i.test(String(row.name)))).toBe(
      false,
    );
    expect(
      f.classify({
        form: { kind: 'sql', text: 'WITH q(V) AS (SELECT ID FROM SUB_T) SELECT V FROM q' },
      }),
    ).toMatchObject({ outcome: 'constructor-failure', reason: 'unrecognized-statement' });
    expect(f.classify({ form: { kind: 'sql', text: 'SELECT ID FROM SUB_T' } })).toMatchObject({
      outcome: 'constructed',
      database: { kind: 'sub', id: 'SUB' },
    });
    expect(
      f.classify({ form: { kind: 'sql', text: 'SELECT COUNT(DISTINCT NOTE) AS N FROM GONE_T' } }),
    ).toMatchObject({ outcome: 'refusal', kind: 'd16' });
    expect(f.classify({ form: { kind: 'sql', text: 'SELECT ID FROM GONE_T' } })).toMatchObject({
      outcome: 'constructor-failure',
      reason: 'missing-db',
    });
    expect(connection()).toEqual(before);
    expect(
      connection().some((row: { name?: string }) => /^xtea_sub_/i.test(String(row.name))),
    ).toBe(false);
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a review r2: ordered guard combination matrix over the shared parse', () => {
  const f = authoredFixture();
  try {
    // Each certain refusal × each native (a) cause, plus the order-sensitive
    // pairings and the negative controls. The certain refusal always wins,
    // with its own origin (quota → authorization → D16 → rewrite gap).
    const nesting = ' AND ID IN (' + '('.repeat(300);
    const concat = "SET NOTE='a'||'b'||'c'||'d'";
    const matrix: {
      refusal: string;
      cause: string;
      text: string;
      expected: Record<string, unknown>;
    }[] = [
      // quota (read pre-guards) × (a) causes
      {
        refusal: 'quota-read',
        cause: 'undefined-cte',
        text: `WITH D(V) AS (SELECT NOTE FROM NOPE_T) SELECT V FROM D${nesting}`,
        expected: { outcome: 'refusal', kind: 'quota' },
      },
      {
        refusal: 'quota-read',
        cause: 'undefined-main',
        text: `SELECT ID FROM NOPE_T${nesting}`,
        expected: { outcome: 'refusal', kind: 'quota' },
      },
      {
        refusal: 'quota-read',
        cause: 'missing-db',
        text: `SELECT ID FROM GONE_T${nesting}`,
        expected: { outcome: 'refusal', kind: 'quota' },
      },
      {
        refusal: 'quota-read',
        cause: 'undeclared-db-write',
        text: `UPDATE GONE_T SET NOTE='a'${nesting}`,
        expected: { outcome: 'refusal', kind: 'quota' },
      },
      {
        refusal: 'quota-read',
        cause: 'malformed-with',
        text: `WITH q(V) AS (SELECT NOTE FROM UPPER_T) SELECT V FROM q${nesting}`,
        expected: { outcome: 'refusal', kind: 'quota' },
      },
      // quota (write preflight, concatenation budget) × (a) causes
      {
        refusal: 'quota-write',
        cause: 'missing-db',
        text: `UPDATE GONE_T ${concat}`,
        expected: { outcome: 'refusal', kind: 'quota' },
      },
      {
        refusal: 'quota-write',
        cause: 'undefined-main',
        text: `UPDATE NOPE_T ${concat}`,
        expected: { outcome: 'refusal', kind: 'quota' },
      },
      {
        refusal: 'quota-write',
        cause: 'missing-db-insert',
        text: `INSERT INTO GONE_T (ID) VALUES ('a'||'b'||'c'||'d')`,
        expected: { outcome: 'refusal', kind: 'quota' },
      },
      // authorization (protected root, quoted) × (a) causes
      {
        refusal: 'authorization-quoted',
        cause: 'undefined-main',
        text: 'SELECT * FROM "sqlite_schema"',
        expected: { outcome: 'refusal', kind: 'authorization' },
      },
      {
        refusal: 'authorization-quoted',
        cause: 'malformed-with-cte-body',
        text: 'WITH Q AS (SELECT name FROM "sqlite_schema") SELECT name FROM Q',
        expected: { outcome: 'refusal', kind: 'authorization' },
      },
      {
        refusal: 'authorization-quoted',
        cause: 'undefined-main-subquery',
        text: 'SELECT ID FROM NOPE_T WHERE ID IN (SELECT ID FROM "sqlite_schema")',
        expected: { outcome: 'refusal', kind: 'authorization' },
      },
      {
        refusal: 'authorization-quoted',
        cause: 'missing-db-subquery',
        text: 'SELECT ID FROM GONE_T WHERE ID IN (SELECT ID FROM "xtea_app_versions")',
        expected: { outcome: 'refusal', kind: 'authorization' },
      },
      // authorization (protected root, unquoted) × (a) causes
      {
        refusal: 'authorization-unquoted',
        cause: 'undefined-main',
        text: 'SELECT * FROM sqlite_schema',
        expected: { outcome: 'refusal', kind: 'authorization' },
      },
      {
        refusal: 'authorization-unquoted',
        cause: 'malformed-with-cte-body',
        text: 'WITH Q AS (SELECT name FROM sqlite_schema) SELECT name FROM Q',
        expected: { outcome: 'refusal', kind: 'authorization' },
      },
      {
        refusal: 'authorization-unquoted',
        cause: 'undefined-main-subquery',
        text: 'SELECT ID FROM NOPE_T WHERE ID IN (SELECT ID FROM xtea_app_versions)',
        expected: { outcome: 'refusal', kind: 'authorization' },
      },
      {
        refusal: 'authorization-unquoted',
        cause: 'undefined-write-main',
        text: "UPDATE xtea_app_versions SET NOTE='a'",
        expected: { outcome: 'refusal', kind: 'authorization' },
      },
      {
        refusal: 'authorization-unquoted',
        cause: 'missing-db-subquery',
        text: 'SELECT ID FROM GONE_T WHERE ID IN (SELECT ID FROM sqlite_schema)',
        expected: { outcome: 'refusal', kind: 'authorization' },
      },
      // positive D16 in the main query × (a) causes elsewhere
      {
        refusal: 'd16-main',
        cause: 'undefined-cte-wrapper',
        text: 'WITH q AS (SELECT ID FROM NOPE_T) SELECT COUNT(DISTINCT NOTE) AS N FROM UPPER_T',
        expected: { outcome: 'refusal', kind: 'd16' },
      },
      {
        refusal: 'd16-main',
        cause: 'missing-db',
        text: 'SELECT COUNT(DISTINCT NOTE) AS N FROM GONE_T',
        expected: { outcome: 'refusal', kind: 'd16' },
      },
      {
        refusal: 'd16-main',
        cause: 'malformed-with',
        text: 'WITH q(V) AS (SELECT NOTE FROM UPPER_T) SELECT COUNT(DISTINCT V) AS N FROM q',
        expected: { outcome: 'refusal', kind: 'd16' },
      },
      {
        refusal: 'd16-main',
        cause: 'undefined-cte',
        text: 'WITH D AS (SELECT COUNT(DISTINCT NOTE) AS N FROM NOPE_T) SELECT COUNT(DISTINCT NOTE) AS N FROM UPPER_T',
        expected: { outcome: 'refusal', kind: 'd16' },
      },
      // positive D16 in a CTE × (a) causes elsewhere
      {
        refusal: 'd16-cte',
        cause: 'undefined-main',
        text: 'WITH D AS (SELECT COUNT(DISTINCT NOTE) AS N FROM UPPER_T) SELECT V FROM NOPE_T',
        expected: { outcome: 'refusal', kind: 'd16' },
      },
      {
        refusal: 'd16-cte',
        cause: 'missing-db',
        text: 'WITH D AS (SELECT COUNT(DISTINCT NOTE) AS N FROM UPPER_T) SELECT ID FROM GONE_T',
        expected: { outcome: 'refusal', kind: 'd16' },
      },
      // positive D16 in a subquery × (a) causes elsewhere
      {
        refusal: 'd16-subquery',
        cause: 'undefined-main',
        text: 'SELECT ID FROM NOPE_T WHERE ID IN (SELECT COUNT(DISTINCT NOTE) AS N FROM UPPER_T)',
        expected: { outcome: 'refusal', kind: 'd16' },
      },
      {
        refusal: 'd16-subquery',
        cause: 'missing-db',
        text: 'SELECT ID FROM GONE_T WHERE ID IN (SELECT COUNT(DISTINCT NOTE) AS N FROM UPPER_T)',
        expected: { outcome: 'refusal', kind: 'd16' },
      },
      // order-sensitive pairings: quota > authorization > D16
      {
        refusal: 'quota-over-authorization',
        cause: 'protected-and-nesting',
        text: `SELECT * FROM sqlite_schema${nesting}`,
        expected: { outcome: 'refusal', kind: 'quota' },
      },
      {
        refusal: 'authorization-over-d16',
        cause: 'd16-and-protected',
        text: 'WITH q(V) AS (SELECT NOTE FROM UPPER_T) SELECT COUNT(DISTINCT V) AS N FROM q WHERE V IN (SELECT ID FROM xtea_app_versions)',
        expected: { outcome: 'refusal', kind: 'authorization' },
      },
      {
        refusal: 'quota-over-d16',
        cause: 'd16-and-nesting',
        text: `SELECT COUNT(DISTINCT NOTE) AS N FROM GONE_T${nesting}`,
        expected: { outcome: 'refusal', kind: 'quota' },
      },
      // negative controls
      {
        refusal: 'none-literal-only',
        cause: 'protected-in-string-literal',
        text: "SELECT * FROM NOPE_T WHERE NOTE = ' FROM xtea_app_versions '",
        expected: { outcome: 'constructor-failure', reason: 'unknown-table' },
      },
      {
        refusal: 'none-unresolved-only',
        cause: 'unresolved-cte',
        text: 'WITH D(V) AS (SELECT NOTE FROM NOPE_T) SELECT COUNT(DISTINCT V) AS N FROM D',
        expected: { outcome: 'constructor-failure', reason: 'unrecognized-statement' },
      },
      {
        refusal: 'none-unmarked-terminal',
        cause: 'unresolved-scalar-subquery',
        text: 'WITH D(V) AS (SELECT NOTE FROM NOPE_T) SELECT AMOUNT + (SELECT * FROM D) AS A FROM UPPER_T',
        expected: { outcome: 'constructor-failure', reason: 'unrecognized-statement' },
      },
      {
        refusal: 'rewrite-gap',
        cause: 'malformed-with',
        text: 'WITH q AS (SELECT NOTE, LABEL FROM UPPER_T) SELECT * FROM q ORDER BY 2',
        expected: { outcome: 'refusal', kind: 'rewrite-gap' },
      },
    ];
    for (const row of matrix) {
      const outcome = f.classify({ form: { kind: 'sql', text: row.text } });
      expect(
        { refusal: row.refusal, cause: row.cause, ...outcome, error: undefined },
        `${row.refusal} × ${row.cause}`,
      ).toMatchObject(row.expected);
      if (outcome.outcome === 'refusal') {
        expect(isTerminalHostError(outcome.error), `${row.refusal} × ${row.cause}`).toBe(true);
        expect(
          isOperatorResourceLimit(outcome.error) === (outcome.kind === 'quota'),
          `${row.refusal} × ${row.cause}`,
        ).toBe(true);
      }
    }
    expect(matrix).toHaveLength(32);
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a: the classifier is private and the old public host entries are unchanged', () => {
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
  // No production module references the new classifier. The roots are named by
  // explicit checkout-relative literals (not URL-derived './' roots, which the
  // gate's lexical reader detection cannot match), so any changed production
  // source selects this scan; extensions follow the gate's source-module set.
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
  const offenders = productionRoots
    .flatMap((root) => sourceFiles(join(repo, root)))
    .filter(
      (path) =>
        !/\.(test|spec)\.[cm]?[jt]sx?$/.test(path) &&
        path !== definition &&
        readFileSync(path, 'utf8').includes('classifyTableOperatorConstruction'),
    );
  expect(offenders).toEqual([]);
  // The definition module itself only declares the classifier (no call), and
  // the old host entry is still exported and used by every bridge consumer.
  const self = readFileSync(definition, 'utf8');
  expect(self.match(/classifyTableOperatorConstruction/g)).toEqual([
    'classifyTableOperatorConstruction',
  ]);
  expect(self).toContain('export function executeTableOperator');
  for (const bridge of [
    'application-execution.ts',
    'application-rule-execution.ts',
    'application-sql-replay.ts',
    'application-table-evaluator.ts',
  ])
    expect(
      readFileSync(fileURLToPath(new URL('./' + bridge, import.meta.url)), 'utf8'),
      bridge,
    ).toContain('executeTableOperator');
});
