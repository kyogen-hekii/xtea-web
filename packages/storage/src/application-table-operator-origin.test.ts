import { expect, test } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
    db.exec(`CREATE TABLE ${physical[table.id]!}(ID INTEGER PRIMARY KEY, NOTE TEXT, AMOUNT TEXT)`);
    bind.run(document.id, table.id, physical[table.id]!, JSON.stringify(table));
  }
  db.prepare(
    "INSERT INTO origin_upper(ID,NOTE,AMOUNT) VALUES (1,'first','1.00'),(2,'second','2.00')",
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
  const classify = (request: Omit<TableOperatorConstructionRequest, 'receiver'>) =>
    classifyTableOperatorConstruction(db, document, { receiver: 'owner', ...request });
  return { store, project, document, db, run, classify, upper, stored: document.scripts };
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
  return { store, id, document, db, classify, impTable, lowerTable };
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

test('FIX-1124b 1a: actual stored malformed definition text classifies by the same matrix', () => {
  const authored = authoredFixture();
  try {
    expect(
      authored.classify({
        form: { kind: 'sql', text: authored.stored.find((s) => s.id === 'stored-insert')!.text },
      }),
    ).toMatchObject({ outcome: 'constructor-failure', reason: 'extraction-bounds' });
    expect(
      authored.classify({
        form: { kind: 'sql', text: authored.stored.find((s) => s.id === 'stored-select')!.text },
      }),
    ).toMatchObject({ outcome: 'constructor-failure', reason: 'unrecognized-statement' });
  } finally {
    authored.db.close();
  }
  const imported = importedFixture();
  try {
    expect(
      imported.classify({ form: { kind: 'sql', text: imported.impTable.scripts[0]!.text } }),
    ).toMatchObject({ outcome: 'constructor-failure', reason: 'extraction-bounds' });
  } finally {
    imported.db.close();
  }
});

test('FIX-1124b 1a: a positive D16 CTE refuses before a plain public WITH resolves no table', () => {
  const f = authoredFixture();
  try {
    const d16 = `WITH D(V) AS (SELECT NOTE FROM UPPER_T) SELECT COUNT(DISTINCT V) AS N FROM D`;
    const refusal = f.classify({ form: { kind: 'sql', text: d16 } });
    expect(refusal).toMatchObject({ outcome: 'refusal', kind: 'd16' });
    expect(isTerminalHostError((refusal as { error: Error }).error)).toBe(true);
    expect((refusal as { error: Error }).error.message).toMatch(/重複比較/);
    // A plain WITH resolves no table in the original constructor.
    expect(
      f.classify({
        form: { kind: 'sql', text: 'WITH q(V) AS (SELECT NOTE FROM UPPER_T) SELECT V FROM q' },
      }),
    ).toMatchObject({ outcome: 'constructor-failure', reason: 'unrecognized-statement' });
    // The positively decided policy form also wins over an unknown table.
    expect(
      f.classify({
        form: {
          kind: 'sql',
          text: `WITH D(V) AS (SELECT NOTE FROM NOPE_T) SELECT COUNT(DISTINCT V) AS N FROM D`,
        },
      }),
    ).toMatchObject({ outcome: 'refusal', kind: 'd16' });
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
    // token does not resolve and the protected-helper policy inspection refuses.
    const copy = f.classify({ form: { kind: 'sql', text: diagnostic.text } });
    expect(copy).toMatchObject({ outcome: 'refusal', kind: 'd16' });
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
    expect(
      f.classify({
        form: { kind: 'sql', text: 'SELECT * FROM NOPE_T' },
        orderByLength: 100_001,
      }),
    ).toMatchObject({ outcome: 'refusal', kind: 'quota' });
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
  // No production module references the new classifier.
  const sourceFiles = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      return /\.(ts|tsx|mts|mjs)$/.test(entry.name) ? [path] : [];
    });
  const definition = fileURLToPath(new URL('./application-table-operator.ts', import.meta.url));
  const roots = [
    fileURLToPath(new URL('./', import.meta.url)),
    fileURLToPath(new URL('../../../apps/server/src/', import.meta.url)),
    fileURLToPath(new URL('../../../apps/web/src/', import.meta.url)),
  ];
  const offenders = roots
    .flatMap(sourceFiles)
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
