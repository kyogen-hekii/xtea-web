import { expect, test } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { moveReference, reportDefinition, reportReadTable } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { subDbPath } from './subdb';
import {
  referenceEditorFixture,
  importedReferenceEditorFixture,
} from '../../../tests/fixtures/reference-editor';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { reportRule } from '../../../tests/fixtures/report-pdf';

function setup(prefix: string, imported: boolean, subDbs = false) {
  const definition = imported
    ? importedReferenceEditorFixture(prefix, true)
    : referenceEditorFixture(prefix, true);
  const document = definition.documents[0]!;
  if (subDbs)
    document.editorSystem!.subDBs = [
      { id: 'FIRST', attributes: { ID: 'FIRST' } },
      { id: 'SECOND', attributes: { ID: 'SECOND' } },
    ];
  const [entry, catalog, destination] = document.tables;
  const first = entry!.references[0] ?? {
    id: 'first',
    target: catalog!.id,
    alias: 'catalog',
    fields: [],
    targetFields: [],
    displayFields: [],
    enforce: false,
    attributes: {},
  };
  entry!.references = [
    {
      ...first,
      fields: [entry!.id + '.CODE', entry!.id + '.TENANT'],
      targetFields: ['TOKEN', 'SPACE'],
      displayFields: ['NUMBER', 'REGION'],
      attributes: { ...first.attributes, Order: '100', Optional: 'T' },
    },
    {
      id: 'second',
      target: destination!.id,
      alias: 'destination',
      fields: ['catalog.NUMBER', 'catalog.REGION'],
      targetFields: ['NO', 'ZONE'],
      displayFields: ['NAME'],
      enforce: false,
      attributes: { Order: '20', Optional: 'T', FixedWhere: "STATE = 'active'" },
    },
  ];
  const report = document.functions.find((fn) => fn.type === 'XF290')!;
  const root = document.functions.find((fn) => fn.type === 'XF000')!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'e08-reference-report-')));
  const id = store.create({ name: prefix }).id;
  const saveApply = () => {
    const revision = store.application(id).revision;
    store.saveApplication(id, revision, definition);
    store.applyApplication(id, revision + 1, document.id);
    return revision + 1;
  };
  // Simulate an already-published pre-O02 definition for runtime guard regressions.
  // New publications must reject these definitions before they become active.
  const installLegacyActive = () => {
    const revision = store.application(id).activeRevision!;
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=?').run(
        JSON.stringify(definition),
        revision,
      );
    } finally {
      db.close();
    }
  };
  saveApply();
  const create = (fn: string, values: Record<string, string | null>) =>
    store.writeApplicationRecord(id, fn, 'create', { definitionRevision: 1, values });
  create(catalog!.id + '_Edit', { SPACE: 'N', TOKEN: 'A', REGION: 'west', NUMBER: '9' });
  create(destination!.id + '_Edit', { ZONE: 'west', NO: '9', NAME: 'arrived', STATE: 'active' });
  for (const [ID, TENANT, CODE] of [
    ['one', 'N', 'A'],
    ['missing', 'N', 'X'],
    ['null', null, 'A'],
    ['repair', 'N', 'stale'],
  ] as const)
    create(entry!.id + '_Edit', { ID, TENANT, CODE });
  const run = (ROW = 'one', REPAIR = 'F') =>
    store.startExecution(
      id,
      root.id,
      {
        requestId: randomUUID(),
        definitionRevision: store.application(id).activeRevision!,
        parameters: { ROW, REPAIR },
      },
      'owner',
    );
  const raw = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        tables: document.tables.map((table) =>
          db
            .prepare(
              'SELECT * FROM ' +
                quote(physicalTable(db, document.id, table.id)) +
                ' ORDER BY rowid',
            )
            .all(),
        ),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  return {
    store,
    id,
    definition,
    document,
    entry: entry!,
    catalog: catalog!,
    destination: destination!,
    report,
    run,
    raw,
    saveApply,
    installLegacyActive,
  };
}

test('I04 chained composite references resolve successive sub-DBs and preserve fixed conditions and main shadows', async () => {
  const f = setup('CrossConnections', false, true);
  const beforeMain = f.raw();
  const sourceA = join(f.store.root, 'reference-first.sqlite');
  const sourceB = join(f.store.root, 'reference-second.sqlite');
  const a = new DatabaseSync(sourceA);
  a.exec(
    "CREATE TABLE catalog_remote(SPACE TEXT NOT NULL,TOKEN TEXT NOT NULL,REGION TEXT,NUMBER TEXT,PRIMARY KEY(SPACE,TOKEN)); INSERT INTO catalog_remote VALUES('N','A','east','5')",
  );
  a.close();
  const b = new DatabaseSync(sourceB);
  b.exec(
    "CREATE TABLE dest_remote(ZONE TEXT NOT NULL,NO TEXT NOT NULL,NAME TEXT,STATE TEXT,PRIMARY KEY(ZONE,NO)); INSERT INTO dest_remote VALUES('east','5','remote','active'),('west','9','shadow','inactive')",
  );
  b.close();
  const first = f.store.bindSubDb(f.id, 'FIRST', sourceA, f.document.id);
  const second = f.store.bindSubDb(f.id, 'SECOND', sourceB, f.document.id);
  const firstPath = join(f.store.root, f.id, subDbPath(first));
  const secondPath = join(f.store.root, f.id, subDbPath(second));
  const beforeFirst = readFileSync(firstPath),
    beforeSecond = readFileSync(secondPath);
  f.catalog.attributes = { DB: 'FIRST', ModuleID: 'catalog_remote' };
  f.destination.attributes = { DB: 'SECOND', ModuleID: 'dest_remote' };
  f.installLegacyActive(); // Synthetic runtime metadata, not migration/apply evidence.
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  try {
    transaction(db, () => {
      for (const table of [f.catalog, f.destination])
        db.prepare(
          'UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?',
        ).run(JSON.stringify(table), f.document.id, table.id);
    });
    const state = await f.run();
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.REGION).toBe('east');
    expect(state.result?.NAME).toBe('remote');
    const pdf = await inspectPdf(
      f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner').bytes,
    );
    expect(pdf.text).toContain('Reference result:remote');
    expect(readFileSync(firstPath)).toEqual(beforeFirst);
    expect(readFileSync(secondPath)).toEqual(beforeSecond);
    expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(
      beforeMain.history.length,
    );
    f.store.unbindSubDb(f.id, 'SECOND', f.document.id);
    const missing = await f.run();
    expect(missing.status).toBe('failed');
    expect(missing.error).toContain('サブDB');
    expect(missing.outputs).toBeUndefined();
  } finally {
    db.close();
  }
});

for (const imported of [false, true])
  for (const prefix of ['Parcel', 'Access'])
    test(`E08 ${prefix}/${imported ? 'imported' : 'Web'}: save/reload/apply XF290 composite dependency chain, conditional/optional/null reads and BR(alias) repair`, async () => {
      const f = setup(prefix, imported);
      const source = f.document.sourceTree;
      const stored = f.store.application(f.id).definition!;
      expect(stored.documents[0]!.tables[0]!.references).toEqual(f.entry.references);
      expect(stored.documents[0]!.sourceTree).toBe(source);
      if (imported) expect(f.entry.references[0]!.attributes.Future).toBe('reference');
      // A report phrase using only the last alias must activate both composite references,
      // in canonical/native string order (100 before 20), not numeric order.
      const phraseOnly = structuredClone(f.report);
      phraseOnly.scripts = [];
      expect(
        reportReadTable(
          f.document,
          phraseOnly,
          reportDefinition(f.document, phraseOnly),
        ).references.map((ref) => ref.id),
      ).toEqual(f.entry.references.map((ref) => ref.id));
      const before = f.raw();
      for (const [row, repair, found, firstFound] of [
        ['one', 'F', true, true],
        ['missing', 'F', false, false],
        ['null', 'F', false, false],
        ['repair', 'T', true, true],
      ] as const) {
        const state = await f.run(row, repair);
        expect(state.status, state.error).toBe('completed');
        expect(state.result).toMatchObject({
          RETURN_CODE: '00',
          NAME: found ? 'arrived' : '',
          REGION: firstFound ? 'west' : '',
          EVENTS:
            'BR|BR()|BR(catalog)|' +
            (firstFound ? 'AR(catalog)|' : '') +
            'BR(destination)|' +
            (found ? 'AR(destination)|' : '') +
            'AR()|',
        });
        const output = f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner');
        expect((await inspectPdf(output.bytes)).text.replace(/\s+/g, ' ')).toContain(
          found ? 'Reference result:arrived' : 'Reference result:',
        );
        expect(f.raw()).toEqual(before); // no report writes or optimistic-token changes
      }
      // Draft condition edits remain isolated until apply, then filter an existing row.
      f.entry.references[1]!.attributes.FixedWhere = "STATE = 'inactive'";
      f.store.saveApplication(f.id, 1, f.definition);
      expect((await f.run()).result?.NAME).toBe('arrived');
      f.store.applyApplication(f.id, 2, f.document.id);
      const missing = await f.run();
      expect(missing.result).toMatchObject({
        NAME: '',
        REGION: 'west',
        EVENTS: 'BR|BR()|BR(catalog)|AR(catalog)|BR(destination)|AR()|',
      });
      // Optional controls write-time existence, not read-time report failure.
      f.entry.references[1]!.attributes.Optional = 'F';
      f.saveApply();
      expect((await f.run()).result?.NAME).toBe('');
      expect(f.raw()).toEqual(before);
      // Remove all script mentions: only the final phrase activates the hidden first
      // reference via its ordered key dependency (XF290:279–299).
      f.report.scripts = [];
      // RV-01: this canonical mapping is valid; shared readers/export complete the
      // prerequisite key fields even though the user did not explicitly fetch them.
      f.entry.references[0]!.displayFields = [];
      f.entry.references[1]!.attributes.FixedWhere = "STATE = 'active'";
      f.saveApply();
      const reloaded = f.store.application(f.id).definition!.documents[0]!;
      expect(reloaded.tables[0]!.references[0]!.displayFields).toEqual([]);
      expect(reloaded.sourceTree).toBe(source);
      const chainOnly = await f.run();
      expect(chainOnly.status, chainOnly.error).toBe('completed');
      const pdf = f.store.executionOutput(f.id, chainOnly.id, chainOnly.outputs![0]!.id, 'owner');
      expect((await inspectPdf(pdf.bytes)).text.replace(/\s+/g, ' ')).toContain(
        'Reference result:arrived',
      );
      expect(f.raw()).toEqual(before);
    });

for (const imported of [false, true])
  test(`non-enforced session-dependent references publish without a guessed identity or mutating ${imported ? 'imported' : 'Web'} data`, async () => {
    const f = setup('ReferenceScope', imported);
    f.entry.references[1]!.attributes.FixedWhere = "STATE = 'USER_ATTRIBUTE:Scope'";
    f.document.scripts.push({
      id: 'login-scope',
      name: '',
      event: 'LoginScript',
      phase: '',
      attributes: {},
      text: "session.setAttribute('Scope','active');",
    });
    const before = f.raw();
    f.store.saveApplication(f.id, 1, f.definition);
    // This alias has no enforced consumer. Publication parses the predicate but
    // neither evaluates it nor executes LoginScript to fabricate a principal.
    f.store.applyApplication(f.id, 2, f.document.id);
    expect(f.store.application(f.id).activeRevision).toBe(2);
    expect(f.raw()).toEqual(before);
    const visible = await f.run();
    expect(visible.status, visible.error).toBe('completed');
    expect(visible.result?.NAME).toBe('arrived');
  });

for (const imported of [false, true])
  for (const implicitKey of [false, true])
    test(`E08-RV-03 ${imported ? 'imported' : 'Web'}/PK fallback=${implicitKey}: target-key-only phrase dispatches no reference events or writes; declared Fields does`, async () => {
      const f = setup('KeyOnly', imported);
      const source = f.document.sourceTree;
      const ref = f.entry.references[0]!;
      f.entry.references = [ref]; // no downstream dependency may activate this reference
      // Keep unrelated list definitions valid after removing their displayed alias.
      for (const fn of f.document.functions)
        fn.columns = fn.columns.filter((column) => !column.source.startsWith('destination.'));
      if (implicitKey) {
        ref.targetFields = [];
        ref.fields = [f.entry.id + '.TENANT', f.entry.id + '.CODE'];
      }
      f.report.phrases![0]!.attributes.Value = '&Text(Target key:)&DataSource(catalog.TOKEN)';
      const log = (phase: string) =>
        `instance.setVariant('trace',instance.getVariant('trace')+'${phase}|');`;
      f.report.scripts = [
        reportRule('start', 'BR', '', "instance.setVariant('trace','BR|');"),
        ...['BR()', 'BR(catalog)', 'AR(catalog)', 'AR()'].map((phase) =>
          reportRule(phase, 'AR', phase, log(phase)),
        ),
      ];
      for (const [phase, key] of [
        ['BR(catalog)', 'before'],
        ['AR(catalog)', 'after'],
      ])
        f.report.scripts.find((rule) => rule.phase === phase)!.text +=
          `var effect=instance.createTableOperator('Insert','${f.destination.id}');effect.setValueOf('ZONE','effect');effect.setValueOf('NO','${key}');effect.execute();`;
      f.report.scripts.at(-1)!.text +=
        "instance.returnMap.put('EVENTS',instance.getVariant('trace'));";
      f.saveApply();
      const reloaded = f.store.application(f.id).definition!.documents[0]!;
      expect(reloaded.tables[0]!.references).toEqual([ref]);
      expect(reloaded.sourceTree).toBe(source);
      const before = f.raw();
      const dormant = await f.run();
      expect(dormant.status, dormant.error).toBe('completed');
      expect.soft(dormant.result?.EVENTS).toBe('BR|BR()|AR()|');
      const pdf = f.store.executionOutput(f.id, dormant.id, dormant.outputs![0]!.id, 'owner');
      const text = (await inspectPdf(pdf.bytes)).text.replace(/\s+/g, ' ');
      expect.soft(text).toContain('Target key:');
      expect.soft(text).not.toContain('Target key:A');
      expect(f.raw()).toEqual(before); // neither BR nor successful AR may write/audit/bump versions
      // Positive control: the same target exists and does load once explicitly declared in Fields.
      ref.displayFields.push('TOKEN');
      f.saveApply();
      const active = await f.run();
      expect(active.status, active.error).toBe('completed');
      expect(active.result?.EVENTS).toBe('BR|BR()|BR(catalog)|AR(catalog)|AR()|');
      const activePdf = f.store.executionOutput(f.id, active.id, active.outputs![0]!.id, 'owner');
      expect((await inspectPdf(activePdf.bytes)).text.replace(/\s+/g, ' ')).toContain(
        'Target key:A',
      );
      const after = f.raw();
      expect(after.tables[2]!.slice(-2)).toMatchObject([
        { ZONE: 'effect', NO: 'before' },
        { ZONE: 'effect', NO: 'after' },
      ]);
      expect(after.history.length - before.history.length).toBe(2);
      expect(f.store.application(f.id).definition!.documents[0]!.sourceTree).toBe(source);
    });

for (const imported of [false, true])
  test(`E08 ${imported ? 'imported' : 'Web'} report failures preserve rows/audit/tokens, source metadata and active definition; correction retries`, async () => {
    const f = setup('Failures', imported);
    const source = f.document.sourceTree;
    // Invalid reordered graph is a saveable draft, never a replacement active graph.
    f.document.tables[0] = moveReference(f.entry, 1, -1);
    f.store.saveApplication(f.id, 1, f.definition);
    expect(() => f.store.applyApplication(f.id, 2, f.document.id)).toThrow('先行');
    expect(f.store.application(f.id).activeRevision).toBe(1);
    expect((await f.run()).result?.NAME).toBe('arrived');
    f.document.tables[0] = f.entry;
    const before = f.raw();
    const phase = f.report.scripts.find((rule) => rule.phase === 'BR(destination)')!;
    const originalText = phase.text;
    phase.text += `var effect=instance.createTableOperator('Insert','${f.destination.id}');effect.setValueOf('ZONE','effect');effect.setValueOf('NO','effect');effect.execute();throw Error('reference failure');`;
    f.saveApply();
    const failed = await f.run();
    // XF290:148–161,315–329 returns caught-error99, not an invocation exception.
    expect(failed.status).toBe('completed');
    expect(failed.result?.RETURN_CODE).toBe('99');
    expect(failed.logs.join('\n')).toContain('reference failure');
    expect(failed.outputs ?? []).toEqual([]);
    expect(f.raw()).toEqual(before);
    phase.text = originalText;
    f.entry.references[1]!.attributes.FixedWhere = 'STATE = (SELECT 1)';
    const activeBefore = f.store.application(f.id).activeRevision;
    expect(() => f.saveApply()).toThrow('固定検索条件');
    expect(f.store.application(f.id).activeRevision).toBe(activeBefore);
    expect(f.raw()).toEqual(before);
    // Preserve the report-level guard for historical definitions too.
    f.installLegacyActive();
    const malformed = await f.run('null');
    expect(malformed.status).toBe('failed');
    expect(malformed.error).toContain('固定検索条件');
    expect(malformed.outputs).toBeUndefined();
    expect(f.raw()).toEqual(before);
    f.entry.references[1]!.attributes.FixedWhere = "STATE = 'active'";
    f.saveApply();
    expect((await f.run()).result?.NAME).toBe('arrived');
    expect(f.store.application(f.id).definition!.documents[0]!.sourceTree).toBe(source);
    expect(f.raw()).toEqual(before);
  });

for (const imported of [false, true])
  test(`malformed historical XF290 predicate remains a visible atomic refusal (${imported ? 'imported' : 'Web'})`, async () => {
    // Exercise this definition guard independently: the larger recovery test's
    // earlier ordinary-error expectation is a separate RTF reconciliation.
    const f = setup('MalformedHistorical', imported);
    const before = f.raw();
    f.entry.references[1]!.attributes.FixedWhere = 'STATE = (SELECT 1)';
    f.installLegacyActive();
    const state = await f.run('null');
    expect(state.status).toBe('failed');
    expect(state.error).toContain('固定検索条件');
    expect(state.outputs).toBeUndefined();
    expect(f.raw()).toEqual(before);
  });

test('E08 XF290 unbound sub-DB reference dependency is refused explicitly, not simulated locally', async () => {
  const f = setup('Blocked', false);
  const before = f.raw();
  const activeBefore = f.store.application(f.id).activeRevision;
  f.destination.attributes.RangeKey = ';';
  f.destination.attributes.DB = 'remote';
  expect(() => f.saveApply()).toThrow('サブDB');
  expect(f.store.application(f.id).activeRevision).toBe(activeBefore);
  expect(f.raw()).toEqual(before);
  f.installLegacyActive();
  const state = await f.run('null');
  expect(state.status).toBe('failed');
  expect(state.error).toContain('サブDB');
  expect(state.outputs).toBeUndefined();
  expect(f.raw()).toEqual(before);
});

test('S08 an already-active historical definition executes without reapply or data rewrite', async () => {
  const f = setup('HistoricalDormant', false);
  const plain = await f.run();
  const before = f.raw();
  const revision = f.store.application(f.id).activeRevision;
  f.destination.attributes.RangeKey = ';';
  f.destination.attributes.ActiveWhere = "STATE = 'excluded'";
  f.installLegacyActive();
  const active = f.store.application(f.id);
  expect(active.activeRevision).toBe(revision);
  expect(active.definition.documents[0]!.sourceTree).toBe(f.document.sourceTree);
  expect(
    active.definition.documents[0]!.tables.find((table) => table.id === f.destination.id)!
      .attributes,
  ).toMatchObject({ RangeKey: ';', ActiveWhere: "STATE = 'excluded'" });
  const annotated = await f.run();
  expect(annotated.status, annotated.error).toBe('completed');
  expect(annotated.result).toMatchObject({
    NAME: plain.result?.NAME,
    EVENTS: plain.result?.EVENTS,
  });
  expect(f.store.application(f.id).activeRevision).toBe(revision);
  expect(f.raw()).toEqual(before);
});

test('S08 XF290 RangeKey and ActiveWhere do not change reference reads or stored data', async () => {
  const f = setup('Dormant', false);
  const before = f.raw();
  const plain = await f.run();
  f.destination.attributes.RangeKey = 'NO';
  f.destination.attributes.ActiveWhere = "STATE = 'excluded'";
  f.saveApply();
  const annotated = await f.run();
  expect(annotated.status, annotated.error).toBe('completed');
  expect(annotated.result).toMatchObject({
    NAME: plain.result?.NAME,
    REGION: plain.result?.REGION,
    EVENTS: plain.result?.EVENTS,
    RETURN_CODE: plain.result?.RETURN_CODE,
  });
  expect(annotated.result?.NAME).toBe('arrived');
  expect(f.raw()).toEqual(before);
});
