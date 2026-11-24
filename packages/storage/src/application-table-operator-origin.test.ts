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
  type TableOperatorConstructionRequest,
} from './application-table-operator';
import { evaluatorDiagnostic } from './application-evaluator-diagnostic';
import {
  isOperatorResourceLimit,
  operatorParser,
  operatorRefusalKind,
} from './application-operator-input';
import { compileOperatorRead } from './application-operator-sql';
import { compileOperatorWrite } from './application-operator-write-sql';
import type { OperatorTypeDeferral } from './application-operator-typed-sql';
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
  const classify = (
    request: Omit<TableOperatorConstructionRequest, 'receiver'>,
    doc = document,
    onDeferred?: (deferral: OperatorTypeDeferral) => void,
  ) => classifyTableOperatorConstruction(db, doc, { receiver: 'owner', ...request }, onDeferred);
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

test('FIX-1124b 1a: classification does not read data, resolve physical names or attach', () => {
  const f = authoredFixture();
  const connection = f.db.prepare('PRAGMA database_list');
  const functions = f.db.prepare('PRAGMA function_list');
  const before = connection.all();
  const beforeFunctions = functions.all();
  const prepare = vi.spyOn(f.db, 'prepare');
  const exec = vi.spyOn(f.db, 'exec');
  try {
    // SUB is declared and really bound. Only already-registered function
    // metadata may be consulted; neither binding metadata nor data is read.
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
    expect(connection.all()).toEqual(before);
    expect(functions.all()).toEqual(beforeFunctions);
    expect(prepare.mock.calls.every(([text]) => text === 'PRAGMA function_list')).toBe(true);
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
type DeferredCheck = readonly [OperatorTypeDeferral['origin'], RegExp];
function deferrals() {
  const events: OperatorTypeDeferral[] = [];
  return {
    events,
    record: (event: OperatorTypeDeferral) => events.push(event),
    expect: ([origin, detail]: DeferredCheck, label: string) => {
      const matched = events.filter((event) => detail.test(event.detail));
      expect(matched, label + ' did not defer ' + detail).not.toHaveLength(0);
      expect(new Set(matched.map((event) => event.origin)), label).toEqual(new Set([origin]));
    },
  };
}
function assertRefusal(
  f: ReturnType<typeof authoredFixture>,
  text: string,
  kind: RefusalKind,
  label: string,
  message?: RegExp,
  deferred?: DeferredCheck,
) {
  const trace = deferrals();
  const result = f.classify(sqlForm(text), undefined, deferred && trace.record);
  if (deferred) trace.expect(deferred, label);
  expect(result, label).toMatchObject({ outcome: 'refusal', kind });
  if (result.outcome !== 'refusal') throw new Error(label);
  expect(isTerminalHostError(result.error), label).toBe(true);
  expect(operatorRefusalKind(result.error), label).toBe(kind);
  if (message) expect(result.error.message, label).toMatch(message);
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
const orderGap = '1 IN (SELECT * FROM (SELECT LABEL AS L FROM UPPER_T) AS Q ORDER BY 1)';
// Java uppercases ß to SS, so the index of " FROM " in the uppercased text
// points beyond the end of the original text. PEG sees a valid SQL literal.
const expandingLiteral = `'${'ß'.repeat(24)}'`;

test('FIX-1124b 1a r3: every read guard × every native read outcome, with unguarded controls', () => {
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
      ['binary-concat', 'd16', composed],
      ['d16-subquery', 'd16', longType],
      [
        'd16-cte',
        'd16',
        '1 IN (WITH Q(N) AS (SELECT COUNT(DISTINCT NOTE) FROM UPPER_T) SELECT N FROM Q)',
      ],
      ['order-gap', 'rewrite-gap', orderGap],
    ];
    for (const [cause, make, native] of cases) {
      // Keep the same-length SQL tail for the UTF-16 bounds controls: the
      // 24-unit expansion must overrun even with a harmless WHERE clause.
      const text = (p: string) =>
        cause === 'extraction-bounds'
          ? `SELECT ${expandingLiteral}, ${p} AS V FROM UPPER_T`
          : make(p);
      expect(f.classify(sqlForm(text('1=1'))), cause).toMatchObject(native);
      for (const [guard, kind, predicate] of guards)
        assertRefusal(f, text(predicate), kind, `${guard} × ${cause}`);
      expect(
        f.classify({ ...sqlForm(text('1=1')), orderByLength: 100_001 }),
        `order-cap × ${cause}`,
      ).toMatchObject({ outcome: 'refusal', kind: 'quota' });
    }
    // Resolved D16 in the outer projection, with a real (not WITH/prefix)
    // Java substring boundary. Removing just the D16 keeps the bounds failure.
    assertRefusal(
      f,
      `SELECT ${expandingLiteral}, COUNT(DISTINCT NOTE) AS N FROM GONE_T`,
      'd16',
      'd16-main × extraction-bounds',
      /重複比較/,
    );
    expect(
      f.classify(sqlForm(`SELECT ${expandingLiteral}, COUNT(NOTE) AS N FROM GONE_T`)),
    ).toMatchObject(nativeFailure('extraction-bounds'));
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a r3: every write guard × every native write outcome, with unguarded controls', () => {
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
      ['binary-concat', 'd16', composed, /computed binary/],
      ['d16-subquery', 'd16', longType],
      [
        'd16-cte',
        'd16',
        '1 IN (WITH Q(N) AS (SELECT COUNT(DISTINCT NOTE) FROM UPPER_T) SELECT N FROM Q)',
      ],
      ['order-gap', 'rewrite-gap', orderGap],
    ];
    for (const [cause, make, native] of cases) {
      expect(f.classify(sqlForm(make('1=1'))), cause).toMatchObject(native);
      for (const [guard, kind, predicate, diagnostic] of guards)
        assertRefusal(f, make(predicate), kind, `${guard} × ${cause}`, diagnostic);
      expect(
        f.classify({ ...sqlForm(make('1=1')), orderByLength: 100_001 }),
        `order-cap × ${cause}`,
      ).toMatchObject({ outcome: 'refusal', kind: 'quota' });
    }
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a r3: first refusals retain order; each competing guard holds by itself', () => {
  const f = authoredFixture();
  try {
    const read = (p: string) => `SELECT ID FROM GONE_T WHERE ${p}`;
    for (const [later, kind] of [
      [protectedRoot, 'authorization'],
      [longType, 'd16'],
      [orderGap, 'rewrite-gap'],
    ] as const) {
      assertRefusal(f, read(`${later} AND ${deep}`), 'quota', `quota > ${kind}`, /入れ子/);
      assertRefusal(f, read(deep), 'quota', 'quota alone', /入れ子/);
      assertRefusal(f, read(later), kind, `${kind} alone`);
    }
    for (const [later, kind] of [
      [longType, 'd16'],
      [orderGap, 'rewrite-gap'],
    ] as const) {
      assertRefusal(
        f,
        read(`${later} AND ${protectedRoot}`),
        'authorization',
        `authorization > ${kind}`,
      );
      assertRefusal(f, read(protectedRoot), 'authorization', 'authorization alone');
      assertRefusal(f, read(later), kind, `${kind} alone`);
    }
    const update = (p: string) => `UPDATE GONE_T SET NOTE='x' WHERE ${p}`;
    for (const [later, kind] of [
      ['xtea_upper(1) IS NULL', 'authorization'],
      [composed, 'd16'],
    ] as const) {
      assertRefusal(
        f,
        update(`${later} AND ${wide}`),
        'quota',
        `write nodes > ${kind}`,
        /式がリソース制限/,
      );
      assertRefusal(f, update(wide), 'quota', 'write nodes alone');
      assertRefusal(f, update(later), kind, `${kind} alone`);
    }
    const write = (p: string) => `UPDATE UPPER_T SET NOTE='x' WHERE ${p}`;
    // The existing public path still throws its original *first* refusal.
    const publicError = (go: () => unknown, terminal: boolean, message: RegExp) => {
      const error = thrownError(go);
      expect(error.message).toMatch(message);
      expect(isTerminalHostError(error)).toBe(terminal);
    };
    publicError(
      () =>
        compileOperatorWrite(
          f.db,
          f.document,
          write(`xtea_upper(1) IS NULL AND ${wide}`),
          'update',
        ),
      true,
      /内部関数 xtea_upper/,
    );
    publicError(
      () => compileOperatorWrite(f.db, f.document, write(`${composed} AND ${wide}`), 'update'),
      true,
      /式がリソース制限/,
    );
    publicError(
      () =>
        compileOperatorRead(
          f.db,
          f.document,
          `SELECT CAST(AMOUNT AS REAL), X'01'||X'20' FROM UPPER_T`,
        ),
      true,
      /computed binary/,
    );
    publicError(
      () =>
        compileOperatorRead(
          f.db,
          f.document,
          'SELECT CAST(AMOUNT AS REAL), COUNT(DISTINCT NOTE) FROM UPPER_T',
        ),
      false,
      /DECIMALを浮動小数点/,
    );
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a r3: positive, unresolved and deferred sites keep their own origin', () => {
  const f = authoredFixture();
  try {
    const d = 'WITH D(V) AS (SELECT NOTE FROM NOPE_T) ';
    const cases: [string, string, RefusalKind, RegExp, DeferredCheck?][] = [
      ['binary-unary', "SELECT - X'01' FROM NOPE_T", 'd16', /computed binary/],
      ['binary-concat', "SELECT X'01'||X'20' AS B FROM NOPE_T", 'd16', /computed binary.*位置 8/],
      ['binary-cast', 'SELECT CAST(NOTE AS BLOB) FROM NOPE_T', 'd16', /computed binary/],
      ['binary-case', "SELECT CASE WHEN 1=1 THEN X'01' END FROM NOPE_T", 'd16', /computed binary/],
      ['binary-function', "SELECT UPPER(X'01') FROM NOPE_T", 'd16', /computed binary/],
      ['binary-order', "SELECT ID FROM GONE_T ORDER BY X'01'", 'd16', /binary.*D16/],
      [
        'typed-compare',
        'SELECT ID FROM GONE_T WHERE LABEL IN (MISSING, NOTE)',
        'd16',
        /重複比較/,
        ['unresolved', /^IN$/],
      ],
      [
        'unknown-scalar',
        d + 'SELECT (SELECT DISTINCT V FROM D) AS V, COUNT(DISTINCT NOTE) AS N FROM UPPER_T',
        'd16',
        /COUNT DISTINCT/,
        ['unresolved', /^DISTINCTスカラー副問合せ$/],
      ],
      [
        'mixed-unresolved',
        d +
          "SELECT X'01'=MISSING AS R, LABEL=(SELECT V FROM D) AS S, COUNT(DISTINCT NOTE) AS N FROM UPPER_T",
        'd16',
        /COUNT DISTINCT/,
        ['unresolved', /文字列比較の列型を解決できません/],
      ],
      [
        'scalar-concat',
        "SELECT (SELECT (LABEL || 'x') FROM UPPER_T) AS V FROM GONE_T",
        'd16',
        /括弧付き連結/,
      ],
      [
        'scalar-gap',
        'WITH Q AS (SELECT ID AS V FROM UPPER_T) SELECT AMOUNT + (SELECT * FROM Q) FROM UPPER_T',
        'rewrite-gap',
        /DECIMALスカラー/,
      ],
      ['character-aggregate', 'SELECT SUM(DISTINCT LABEL) FROM GONE_T', 'd16', /SUM DISTINCT/],
      [
        'cast-next',
        'SELECT CAST(AMOUNT AS REAL), COUNT(DISTINCT NOTE) FROM GONE_T',
        'd16',
        /COUNT DISTINCT/,
        ['undecided', /DECIMALを浮動小数点\/整数へCAST/],
      ],
      [
        'expression-next',
        'SELECT AMOUNT & 1, COUNT(DISTINCT NOTE) FROM GONE_T',
        'd16',
        /COUNT DISTINCT/,
        ['undecided', /DECIMAL演算子の精度を保証できません/],
      ],
      [
        'window-next',
        'SELECT DENSE_RANK() OVER (ORDER BY ID), COUNT(DISTINCT NOTE) FROM GONE_T',
        'd16',
        /COUNT DISTINCT/,
        ['undecided', /この窓関数は対応していません/],
      ],
      [
        'window-next within OVER',
        'SELECT COUNT(DISTINCT LABEL) OVER (PARTITION BY NOTE) FROM GONE_T',
        'd16',
        /PARTITION BY/,
        ['undecided', /窓関数のDISTINCT/],
      ],
      [
        'using-known-right',
        'SELECT A.ID FROM NOPE_T A JOIN UPPER_T B USING (NOTE)',
        'd16',
        /JOIN USING/,
      ],
      [
        'using-known-left',
        'SELECT A.ID FROM UPPER_T A JOIN NOPE_T B USING (NOTE)',
        'd16',
        /JOIN USING/,
      ],
      [
        'using-other-column',
        'SELECT A.ID FROM GONE_T A JOIN UPPER_T B USING (MISSING, NOTE)',
        'd16',
        /JOIN USING/,
      ],
      [
        'using-missing',
        'SELECT COUNT(DISTINCT B.NOTE) FROM NOPE_T A JOIN UPPER_T B USING (LABEL)',
        'd16',
        /COUNT DISTINCT/,
        ['unresolved', /^JOIN USING$/],
      ],
      [
        'using-merged-gap',
        'SELECT 1 FROM GONE_T A JOIN UPPER_T B USING (LABEL) JOIN SUB_T C USING (LABEL)',
        'rewrite-gap',
        /JOIN USING/,
      ],
      [
        'using-merged-d16',
        'WITH C AS (SELECT NOTE AS LABEL FROM UPPER_T) SELECT 1 FROM GONE_T A JOIN UPPER_T B USING (LABEL) JOIN C USING (LABEL)',
        'd16',
        /JOIN USING/,
      ],
      [
        'wildcard-next',
        'SELECT DISTINCT *, COUNT(DISTINCT T.NOTE) FROM NOPE_T, UPPER_T T',
        'd16',
        /COUNT DISTINCT/,
        ['unresolved', /型付きの重複比較に必要な/],
      ],
      [
        'group-gap',
        'WITH D AS (SELECT LABEL AS V, LABEL AS V FROM UPPER_T) SELECT * FROM D GROUP BY 2',
        'rewrite-gap',
        /GROUP BY/,
      ],
      [
        'order-gap',
        'WITH Q AS (SELECT NOTE, LABEL FROM UPPER_T) SELECT * FROM Q ORDER BY 2',
        'rewrite-gap',
        /ORDER BY/,
      ],
      [
        'parsed-set',
        'SELECT LABEL FROM GONE_T UNION DISTINCT SELECT LABEL FROM UPPER_T',
        'd16',
        /集合演算.*空白補完/,
      ],
      [
        'compound-mismatch',
        'WITH Q(V) AS (SELECT LABEL FROM UPPER_T UNION ALL SELECT ID FROM UPPER_T) SELECT COUNT(DISTINCT NOTE) FROM GONE_T',
        'd16',
        /COUNT DISTINCT/,
        ['undecided', /互換性のない文字列型/],
      ],
      [
        'decimal-next',
        'WITH Q AS (SELECT AMOUNT + 1 FROM UPPER_T) SELECT COUNT(DISTINCT NOTE) FROM GONE_T',
        'd16',
        /COUNT DISTINCT/,
        ['undecided', /DECIMAL計算列にはAS別名/],
      ],
      [
        'union-gap',
        'WITH Q(V) AS (SELECT NULL AS V) SELECT LABEL FROM UPPER_T UNION SELECT * FROM Q',
        'rewrite-gap',
        /UNION/,
      ],
      [
        'compound-order-gap',
        'SELECT LABEL, LABEL FROM GONE_T UNION ALL SELECT LABEL, LABEL FROM UPPER_T ORDER BY 1',
        'rewrite-gap',
        /一意のAS/,
      ],
      [
        'compound-order-unnamed',
        'SELECT CAST(ID AS VARCHAR(8)) FROM GONE_T UNION ALL SELECT LABEL FROM UPPER_T ORDER BY 1',
        'rewrite-gap',
        /一意のAS/,
      ],
      [
        'set-nodes',
        `UPDATE GONE_T SET NOTE=CASE WHEN ${wide} THEN 'a' END`,
        'quota',
        /式がリソース制限/,
      ],
      [
        'values-nodes',
        `INSERT INTO GONE_T (ID) VALUES (CASE WHEN ${wide} THEN 1 END)`,
        'quota',
        /式がリソース制限/,
      ],
      ['binary-set', "UPDATE GONE_T SET NOTE=X'01'||X'20'", 'd16', /computed binary/],
      [
        'binary-values',
        "INSERT INTO GONE_T (NOTE) VALUES (UPPER(X'01'))",
        'd16',
        /computed binary/,
      ],
      ['typed-write', "UPDATE GONE_T SET NOTE='x' WHERE NOTE='y'", 'd16', /重複比較/],
      ['insert-concat', "INSERT INTO GONE_T (NOTE) VALUES ('a'||'b'||'c'||'d')", 'quota', /連結式/],
      [
        'case-depth',
        'SELECT ' + 'CASE WHEN ID=1 THEN '.repeat(257) + '1' + ' END'.repeat(257) + ' FROM NOPE_T',
        'quota',
        /入れ子/,
      ],
    ];
    for (const [id, text, kind, diagnostic, deferred] of cases)
      assertRefusal(f, text, kind, id, diagnostic, deferred);
    const controls: [string, string, string, DeferredCheck?][] = [
      [
        'unknown-only',
        d + 'SELECT COUNT(DISTINCT V) FROM D',
        'unrecognized-statement',
        ['unresolved', /^COUNT DISTINCT$/],
      ],
      [
        'unknown-scalar-only',
        d + 'SELECT AMOUNT + (SELECT * FROM D) AS A FROM UPPER_T',
        'unrecognized-statement',
      ],
      [
        'unknown-distinct-scalar-only',
        d + 'SELECT (SELECT DISTINCT V FROM D) AS V FROM UPPER_T',
        'unrecognized-statement',
      ],
      [
        'unknown-concat-scalar-only',
        d + "SELECT (SELECT (V || 'a') FROM D) AS V FROM UPPER_T",
        'unrecognized-statement',
      ],
      ['unknown-quoted-operand', 'SELECT SUM(DISTINCT "NOTE") FROM NOPE_T', 'unknown-table'],
      ['mixed-unresolved-only', "SELECT X'01'=NOTE FROM NOPE_T", 'unknown-table'],
      [
        'using-missing-only',
        'SELECT A.ID FROM NOPE_T A JOIN UPPER_T B USING (LABEL)',
        'unknown-table',
      ],
      [
        'using-unresolved-chain',
        'SELECT 1 FROM NOPE_T N JOIN UPPER_T A USING (LABEL) JOIN GONE_T B USING (LABEL)',
        'unknown-table',
      ],
      [
        'unparsed-set',
        'SELECT LABEL FROM GONE_T INTERSECT SELECT LABEL FROM UPPER_T',
        'missing-db',
      ],
      [
        'parsed-set-unresolved',
        'SELECT LABEL FROM GONE_T UNION DISTINCT SELECT LABEL FROM NOPE_T',
        'missing-db',
      ],
      [
        'compound-mismatch-only',
        'SELECT LABEL FROM GONE_T UNION ALL SELECT ID FROM UPPER_T',
        'missing-db',
        ['undecided', /互換性のない文字列型/],
      ],
      [
        'compound-width',
        'SELECT LABEL FROM GONE_T UNION SELECT NOTE, ID FROM UPPER_T ORDER BY 1',
        'missing-db',
        ['undecided', /^UNION: projection width$/],
      ],
      [
        'compound-unknown',
        'SELECT LABEL FROM GONE_T UNION SELECT * FROM NOPE_T ORDER BY 1',
        'missing-db',
        ['unresolved', /^UNION: projection width$/],
      ],
      [
        'compound-unknown-type',
        'WITH Q AS (SELECT mystery() AS V) SELECT LABEL FROM GONE_T UNION SELECT * FROM Q ORDER BY 1',
        'unrecognized-statement',
        ['unresolved', /^UNION: projection type$/],
      ],
      [
        'compound-bad-order',
        'SELECT LABEL FROM GONE_T UNION ALL SELECT LABEL FROM UPPER_T ORDER BY 9',
        'missing-db',
        ['undecided', /^ORDER BY: compound position$/],
      ],
      ['normalization-syntax', 'SELECT ID FROM NOPE_T WHERE MIN(DISTINCT ID', 'unknown-table'],
      ['syntax', 'SELECT ID FROM NOPE_T WHERE', 'unknown-table'],
      ['lexical', 'SELECT ID FROM NOPE_T WHERE ID=?', 'unknown-table'],
    ];
    for (const [id, text, reason, deferred] of controls) {
      const trace = deferrals();
      expect(f.classify(sqlForm(text), undefined, trace.record), id).toMatchObject(
        nativeFailure(reason),
      );
      if (deferred) trace.expect(deferred, id);
      else if (['syntax', 'lexical', 'normalization-syntax', 'unparsed-set'].includes(id))
        expect(trace.events, id).toEqual([]); // No admitted tree, hence no typed deferral.
    }
    const ambiguous = structuredClone(f.document);
    ambiguous.tables.push({ ...f.upper, id: 'upper_t' });
    // An ambiguous relation remains unresolved; independent definitions still type.
    expect(
      f.classify(sqlForm('SELECT COUNT(DISTINCT NOTE) FROM UPPER_T'), ambiguous),
    ).toMatchObject(constructed);
    const trace = deferrals();
    expect(
      f.classify(
        sqlForm('SELECT 1 FROM UPPER_T WHERE 1 IN (SELECT COUNT(DISTINCT NOTE) FROM GONE_T)'),
        ambiguous,
        trace.record,
      ),
    ).toMatchObject({ outcome: 'refusal', kind: 'd16' });
    trace.expect(['unresolved', /^UPPER_T$/], 'ambiguous-source');
  } finally {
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

test('FIX-1124b 1a r3: one bounded parse, no generated parse or lowering; mapping errors are local', () => {
  const f = authoredFixture();
  const real = operatorParser.astify.bind(operatorParser);
  const parse = vi.spyOn(operatorParser, 'astify');
  const emit = vi.spyOn(operatorParser, 'sqlify');
  try {
    for (const text of [
      'SELECT ID FROM UPPER_T WHERE ID=(SELECT ID FROM UPPER_T)',
      'SELECT SUM(AMOUNT) OVER (ORDER BY AMOUNT RANGE BETWEEN 1 PRECEDING AND CURRENT ROW) FROM UPPER_T',
      'SELECT LABEL FROM UPPER_T UNION ALL SELECT LABEL FROM UPPER_T ORDER BY 1',
      "UPDATE UPPER_T SET NOTE='x' WHERE ID IN (SELECT ID FROM UPPER_T)",
      'UPDATE UPPER_T SET AMOUNT=1+2 WHERE ID=3',
    ]) {
      parse.mockClear();
      expect(f.classify(sqlForm(text)), text).toMatchObject(constructed);
      expect(parse, text).toHaveBeenCalledTimes(1);
    }
    expect(emit).not.toHaveBeenCalled();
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
    parse.mockImplementationOnce((text, options) => {
      const ast = real(text, options) as { columns: unknown[] };
      ast.columns.push({ expr: { type: 'number', value: 0 }, as: 'EXTRA' });
      return ast as ReturnType<typeof real>;
    });
    assertRefusal(
      f,
      'SELECT COUNT(DISTINCT NOTE) FROM GONE_T',
      'd16',
      'projection-map',
      /COUNT DISTINCT/,
      ['unresolved', /取得式の範囲を特定できません/],
    );
    parse.mockImplementationOnce((text, options) => {
      const ast = real(text, options);
      const { from } = ast as unknown as { from: { using: { value: string }[] }[] };
      from[1]!.using[0]!.value = 'MISSING';
      return ast;
    });
    assertRefusal(
      f,
      'SELECT COUNT(DISTINCT A.NOTE) FROM GONE_T A JOIN UPPER_T B USING (LABEL)',
      'd16',
      'using-position',
      /COUNT DISTINCT/,
      ['unresolved', /JOIN USING: 列の位置を解決できません/],
    );
  } finally {
    parse.mockRestore();
    emit.mockRestore();
    f.db.close();
  }
});

test('FIX-1124b 1a r4: deferred expression and shape sites do not hide the next typed check', () => {
  const f = authoredFixture();
  try {
    const next = (expr: string) => `SELECT ${expr}, COUNT(DISTINCT NOTE) FROM GONE_T`;
    const cases: [string, string, DeferredCheck][] = [
      ['bare-column', next('NO_SUCH_FIELD'), ['unresolved', /^SQL式$/]],
      ['binary-pair', next("X'01'=ID"), ['undecided', /^=$/]],
      [
        'in-width',
        next('AMOUNT IN (SELECT ID, AMOUNT FROM UPPER_T)'),
        ['undecided', /^集合副問合せ: projection width$/],
      ],
      [
        'in-unknown-width',
        next('AMOUNT IN (SELECT * FROM NOPE_T)'),
        ['unresolved', /^集合副問合せ: projection width$/],
      ],
      ['decimal-unary', next('~AMOUNT'), ['undecided', /DECIMAL単項演算/]],
      [
        'exact-function',
        next('AMOUNT + LENGTH(LABEL)'),
        ['undecided', /DECIMALの式に含まれる関数/],
      ],
      ['decimal-function', next('mystery(AMOUNT)'), ['undecided', /DECIMAL関数の精度/]],
      [
        'decimal-range',
        next('SUM(AMOUNT) OVER (ORDER BY AMOUNT RANGE BETWEEN 1 PRECEDING AND CURRENT ROW)'),
        ['undecided', /^DECIMAL RANGE bounds$/],
      ],
      [
        'cte-width',
        'WITH Q(V,W) AS (SELECT ID FROM UPPER_T) SELECT COUNT(DISTINCT NOTE) FROM GONE_T',
        ['undecided', /^CTE: projection width$/],
      ],
      [
        'using-mismatch',
        'WITH Q(LABEL) AS (SELECT ID FROM UPPER_T) SELECT COUNT(DISTINCT A.NOTE) FROM GONE_T A JOIN Q USING (LABEL)',
        ['undecided', /^JOIN USING: LABEL$/],
      ],
      [
        'ordinal-wildcard',
        'SELECT * FROM GONE_T GROUP BY 1 HAVING COUNT(DISTINCT NOTE)>0',
        ['undecided', /DECIMALを含む\*/],
      ],
    ];
    for (const [id, text, deferred] of cases)
      assertRefusal(f, text, 'd16', id, /COUNT DISTINCT/, deferred);
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a r4: CASE visits all results and keeps exact comparisons local', () => {
  const f = authoredFixture();
  try {
    const query = (result: string) =>
      `SELECT CASE AMOUNT WHEN CAST(AMOUNT AS REAL) THEN ${result} ELSE 0 END FROM GONE_T`;
    const cast: DeferredCheck = ['undecided', /DECIMALを浮動小数点\/整数へCAST/];
    const trace = deferrals();
    expect(f.classify(sqlForm(query('1')), undefined, trace.record)).toMatchObject(
      nativeFailure('missing-db'),
    );
    trace.expect(cast, 'case-cast-only');
    const withProof = query('(SELECT COUNT(DISTINCT NOTE) FROM UPPER_T)');
    assertRefusal(f, withProof, 'd16', 'case-result-next', /COUNT DISTINCT/, cast);
    assertRefusal(
      f,
      'SELECT CASE AMOUNT WHEN CAST(ID AS REAL) THEN 1 WHEN (SELECT * FROM (SELECT ID FROM UPPER_T) AS Q) THEN 2 ELSE 0 END FROM GONE_T',
      'rewrite-gap',
      'case-comparison-next',
      /DECIMALスカラー/,
      ['undecided', /DECIMALの式に含まれるCAST/],
    );
    assertRefusal(
      f,
      'SELECT CASE WHEN ID=1 THEN AMOUNT ELSE CAST(ID AS REAL) END AS K FROM GONE_T ORDER BY COUNT(DISTINCT NOTE), K',
      'd16',
      'order-key-next',
      /COUNT DISTINCT/,
      ['undecided', /DECIMALの式に含まれるCAST/],
    );
    const error = thrownError(() => compileOperatorRead(f.db, f.document, withProof));
    expect(error.message).toBe(
      'TableOperator SQL: DECIMALを浮動小数点/整数へCASTすると精度を失います。',
    );
    expect(isTerminalHostError(error)).toBe(false);
  } finally {
    f.db.close();
  }
});

test('FIX-1124b 1a r4: compound comparisons fold left with per-position proof', () => {
  const f = authoredFixture();
  try {
    const early = 'SELECT LABEL FROM GONE_T UNION DISTINCT SELECT LABEL FROM UPPER_T';
    for (const tail of ['SELECT MISSING FROM UPPER_T', 'SELECT ID, LABEL FROM UPPER_T'])
      assertRefusal(
        f,
        `${early} UNION ALL ${tail}`,
        'd16',
        'first-set-comparison',
        /集合演算.*空白補完/,
      );
    const unknown =
      'SELECT MISSING FROM GONE_T UNION ALL SELECT LABEL FROM UPPER_T UNION DISTINCT SELECT LABEL FROM UPPER_T';
    const trace = deferrals();
    expect(f.classify(sqlForm(unknown), undefined, trace.record)).toMatchObject(
      nativeFailure('missing-db'),
    );
    trace.expect(
      ['unresolved', /^UNION DISTINCT: projection type$/],
      'unresolved-accumulated-left',
    );
    assertRefusal(
      f,
      unknown + ` WHERE ${longType}`,
      'd16',
      'unresolved-set-later-arm',
      /COUNT DISTINCT/,
      ['unresolved', /^UNION ALL: projection type$/],
    );
    assertRefusal(
      f,
      `WITH D(V) AS (SELECT NOTE FROM NOPE_T), Q AS (SELECT AMOUNT FROM UPPER_T UNION ALL SELECT AMOUNT, ID FROM UPPER_T) SELECT COUNT(DISTINCT V), COUNT(DISTINCT NOTE) FROM D, GONE_T`,
      'd16',
      'compound-width-next',
      /COUNT DISTINCT.*比較/,
      ['undecided', /^UNION ALL: projection width$/],
    );
    assertRefusal(
      f,
      'WITH D(V) AS (SELECT NOTE FROM NOPE_T) SELECT COUNT(DISTINCT V), COUNT(DISTINCT U.NOTE) FROM D, UPPER_T U',
      'd16',
      'unknown-only-next',
      /COUNT DISTINCT.*比較/,
      ['unresolved', /^COUNT DISTINCT$/],
    );
    const known =
      'SELECT AMOUNT FROM GONE_T UNION ALL SELECT * FROM (SELECT AMOUNT FROM UPPER_T) Q';
    for (const text of [
      known,
      known + ' UNION ALL SELECT MISSING FROM UPPER_T',
      'SELECT AMOUNT, ID FROM GONE_T UNION ALL SELECT * FROM (SELECT AMOUNT, MISSING FROM UPPER_T) Q',
    ])
      assertRefusal(f, text, 'rewrite-gap', 'decimal-set-gap', /DECIMALの集合演算/);
    for (const [right, deferred] of [
      ['SELECT * FROM NOPE_T', ['unresolved', /^UNION ALL: projection width$/]],
      [
        'SELECT * FROM (SELECT MISSING FROM UPPER_T) Q',
        ['unresolved', /^UNION ALL: projection type$/],
      ],
      ['SELECT AMOUNT, ID FROM UPPER_T', ['undecided', /^UNION ALL: projection width$/]],
    ] as const) {
      const trace = deferrals();
      expect(
        f.classify(
          sqlForm('SELECT AMOUNT FROM GONE_T UNION ALL ' + right),
          undefined,
          trace.record,
        ),
      ).toMatchObject(nativeFailure('missing-db'));
      trace.expect(deferred, 'decimal-set-deferral');
    }
    const publicGap = thrownError(() => compileOperatorRead(f.db, f.document, known));
    expect(publicGap.message).toBe(
      'TableOperator SQL: DECIMALの集合演算は同じ数の明示的な列を指定してください。',
    );
    expect(isTerminalHostError(publicGap)).toBe(false);
    const publicTail = early + ' UNION ALL SELECT MISSING FROM UPPER_T';
    const error = thrownError(() => compileOperatorRead(f.db, f.document, publicTail));
    expect(error.message).toBe(
      `TableOperator SQL: D16(3) UNION DISTINCT: 列型を解決できません（位置 ${publicTail.indexOf('MISSING') + 1}）。`,
    );
    expect(isTerminalHostError(error)).toBe(true);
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
    const trace = deferrals();
    expect(f.classify(sqlForm(sql), undefined, trace.record)).toMatchObject(
      nativeFailure('unrecognized-statement'),
    );
    trace.expect(['unresolved', /^COUNT DISTINCT$/], 'duplicate-cte');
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
