import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
} from '@xtea/model';
import { ProjectStore } from './index';
import { validateStoredReferenceGraph } from './application-record-values';
import { bindSession, newRuntimeSession } from './application-session';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { openDatabase } from './sqlite';
import {
  completeReferenceFixture,
  importedReferenceEditorFixture,
} from '../../../tests/fixtures/reference-editor';

const attributePrefixes = ['USER_ATTRIBUTE', 'SESSION_ATTRIBUTE'];
test.each(attributePrefixes)('D11(c) %s per-user publication/use', (prefix) => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-reference-context-'));
  try {
    // Trusted host identity adapter; authentication itself belongs to S12.
    const store = new ProjectStore(root, (_project, client) => ({ ID: client }));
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
    const edit = newFunction('EDIT', parent, 'XF200');
    document.functions = [edit];
    document.scripts = [
      {
        id: 'scope-login',
        name: '',
        event: 'LoginScript',
        phase: '',
        attributes: {},
        text: "session.setAttribute('Scope',session.getUserID()==='alice'?'A':'B');",
      },
    ];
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
          attributes: { Optional: 'F', FixedWhere: "STATE = '" + prefix + ":Scope'" },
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
    expect(plan.changes.flatMap((change) => change.errors)).toEqual([]);
    store.applyApplication(id, 2, document.id);
    expect(store.application(id).activeRevision).toBe(2);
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
      const alice = newRuntimeSession(reopened, document, 2);
      alice.user = { ID: 'alice', Name: 'Alice' };
      alice.principalRole = 'runtime';
      alice.attributes.Scope = 'A';
      const bob = newRuntimeSession(reopened, document, 2);
      bob.user = { ID: 'bob', Name: 'Bob' };
      bob.principalRole = 'runtime';
      bob.attributes.Scope = 'B';
      for (const session of [alice, bob, alice]) {
        bindSession(reopened, session, document);
        if (session === bob)
          expect(() => validateStoredReferenceGraph(reopened, document)).toThrow('参照先');
        else expect(() => validateStoredReferenceGraph(reopened, document)).not.toThrow();
      }
      bob.attributes.Scope = 'A';
      bindSession(reopened, bob, document);
      expect(() => validateStoredReferenceGraph(reopened, document)).not.toThrow();
      expect({
        parents: reopened
          .prepare(`SELECT * FROM ${quote(physicalTable(reopened, document.id, parent.id))}`)
          .all(),
        targets: reopened
          .prepare(`SELECT * FROM ${quote(physicalTable(reopened, document.id, target.id))}`)
          .all(),
      }).toEqual(before);
      // Exercise the real screen-write boundary with independent client
      // sessions/identities and LoginScript values, not just the graph helper.
      store.writeApplicationRecord(
        id,
        edit.id,
        'create',
        { definitionRevision: 2, values: { ID: 'alice-new', TARGET: 'T' } },
        'alice',
      );
      const written = reopened
        .prepare(
          `SELECT * FROM ${quote(physicalTable(reopened, document.id, parent.id))} ORDER BY ID`,
        )
        .all();
      expect(written).toHaveLength(2);
      expect(() =>
        store.writeApplicationRecord(
          id,
          edit.id,
          'create',
          { definitionRevision: 2, values: { ID: 'bob-new', TARGET: 'T' } },
          'bob',
        ),
      ).toThrow('参照先');
      expect(
        reopened
          .prepare(
            `SELECT * FROM ${quote(physicalTable(reopened, document.id, parent.id))} ORDER BY ID`,
          )
          .all(),
      ).toEqual(written);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function graph(imported: boolean, empty = false) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-safe-reference-'));
  const definition = imported
    ? importedReferenceEditorFixture('Scopes')
    : completeReferenceFixture('Scopes');
  const document = definition.documents[0]!;
  const [entry, catalog, destination] = document.tables;
  entry!.references = completeReferenceFixture('Scopes').documents[0]!.tables[0]!.references;
  const store = new ProjectStore(root);
  const id = store.create({ name: 'Safe dynamic publication' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  const raw = () => ({
    tables: document.tables.map((table) =>
      db.prepare('SELECT * FROM ' + quote(physicalTable(db, document.id, table.id))).all(),
    ),
    history: db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all(),
  });
  if (!empty) {
    db.prepare(
      'INSERT INTO ' +
        quote(physicalTable(db, document.id, entry!.id)) +
        '(ID,TENANT,CODE) VALUES(?,?,?)',
    ).run('one', 'N', 'A');
    db.prepare(
      'INSERT INTO ' +
        quote(physicalTable(db, document.id, catalog!.id)) +
        '(SPACE,TOKEN,REGION,NUMBER) VALUES(?,?,?,?)',
    ).run('N', 'A', 'west', '9');
    db.prepare(
      'INSERT INTO ' +
        quote(physicalTable(db, document.id, destination!.id)) +
        '(ZONE,NO,NAME,STATE) VALUES(?,?,?,?)',
    ).run('west', '9', 'arrived', 'active');
  }
  const save = () => store.saveApplication(id, 1, definition);
  const apply = () => {
    const plan = store.planApplication(id, document.id);
    store.applyApplication(id, 2, document.id, { planToken: plan.planToken });
  };
  const close = () => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  };
  return {
    root,
    store,
    id,
    definition,
    document,
    entry: entry!,
    catalog: catalog!,
    destination: destination!,
    db,
    raw,
    save,
    apply,
    close,
  };
}

for (const imported of [false, true]) {
  for (const condition of [
    "STATE = 'USER_ATTRIBUTE:Scope'",
    'STATE IN (SESSION_ATTRIBUTE:Scope, NULL)',
    "NOT (STATE = 'SESSION_ATTRIBUTE:Scope') OR STATE IS NULL",
    "STATE LIKE 'SESSION_ATTRIBUTE:Pattern' ESCAPE 'USER_ATTRIBUTE:Escape'",
  ])
    test(`O02 ${imported ? 'imported' : 'Web'} syntax-only non-enforced dynamic predicate: ${condition}`, () => {
      const f = graph(imported);
      try {
        f.entry.references[1]!.attributes.FixedWhere = condition;
        // A throwing LoginScript proves inspection/publication never runs one.
        f.document.scripts.push({
          id: 'never-stage',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: "throw Error('must not execute during publication')",
        });
        const source = f.document.sourceTree;
        f.save();
        const before = f.raw();
        const plan = f.store.planApplication(f.id, f.document.id);
        expect(plan.changes.flatMap((change) => change.errors)).toEqual([]);
        expect(plan.changes.flatMap((change) => change.differences).join()).toContain(
          '構文のみ検査',
        );
        expect(f.raw()).toEqual(before);
        f.apply();
        expect(f.store.application(f.id).activeRevision).toBe(2);
        expect(f.raw()).toEqual(before);
        expect(f.store.application(f.id).definition.documents[0]!.sourceTree).toBe(source);
      } finally {
        f.close();
      }
    });

  for (const empty of [false, true])
    for (const enforced of ['none', 'direct', 'child', 'grandchild'])
      test(`O02 ${imported ? 'imported' : 'Web'} dynamic alias graph/${enforced}/empty=${empty}`, () => {
        const f = graph(imported, empty);
        try {
          f.entry.references[0]!.attributes.FixedWhere = "REGION = 'SESSION_ATTRIBUTE:Region'";
          f.document.scripts.push({
            id: 'never-stage-enforced',
            name: '',
            event: 'LoginScript',
            phase: '',
            attributes: {},
            text: "throw Error('enforced publication ran a LoginScript');",
          });
          f.entry.references[0]!.enforce = enforced === 'direct';
          f.entry.references[1]!.enforce = enforced === 'child';
          f.entry.references.push({
            id: 'last',
            alias: 'last',
            target: f.destination.id,
            fields: ['destination.ZONE', 'destination.NO'],
            targetFields: ['ZONE', 'NO'],
            displayFields: ['NAME'],
            attributes: { Order: '0030', Optional: 'F' },
            enforce: enforced === 'grandchild',
          });
          f.save();
          const before = f.raw();
          const plan = f.store.planApplication(f.id, f.document.id);
          expect(plan.changes.flatMap((change) => change.errors)).toEqual([]);
          f.apply();
          expect(f.store.application(f.id).activeRevision).toBe(2);
          expect(f.raw()).toEqual(before);
        } finally {
          f.close();
        }
      });

  for (const empty of [false, true])
    for (const enforcement of ['direct', 'descendant'] as const)
      test(`D11(c) ${imported ? 'imported' : 'Web'} ${enforcement} width mismatch is atomic even empty=${empty}`, () => {
        const f = graph(imported, empty);
        try {
          f.entry.references[0]!.attributes.FixedWhere = "REGION = 'SESSION_ATTRIBUTE:Region'";
          f.entry.references[0]!.enforce = enforcement === 'direct';
          f.entry.references[1]!.enforce = enforcement === 'descendant';
          // A descendant must not hide its dynamic parent's incompatible key.
          f.entry.fields.find((field) => field.id === 'CODE')!.size = 9;
          f.save();
          const snapshot = () => ({
            data: f.raw(),
            schema: f.db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all(),
            bindings: f.db
              .prepare('SELECT * FROM xtea_table_bindings ORDER BY document,table_id')
              .all(),
            definition: f.store.application(f.id),
            backups: readdirSync(join(f.root, f.id, 'backups')).sort(),
          });
          const before = snapshot();
          expect(
            f.store
              .planApplication(f.id, f.document.id)
              .changes.flatMap((change) => change.errors)
              .join(),
          ).toMatch(/D11\(c\).*桁数/s);
          expect(() => f.apply()).toThrow(/D11\(c\).*桁数/s);
          expect(snapshot()).toEqual(before);
          expect(f.store.application(f.id).activeRevision).toBe(1);
        } finally {
          f.close();
        }
      });

  test(`D11(c) ${imported ? 'imported' : 'Web'} does not promote ordinary static/non-enforced key-width warnings`, () => {
    for (const dynamic of [false, true]) {
      const f = graph(imported);
      try {
        f.entry.fields.find((field) => field.id === 'CODE')!.size = 9;
        f.entry.references[0]!.enforce = !dynamic;
        if (dynamic)
          f.entry.references[0]!.attributes.FixedWhere = "REGION = 'USER_ATTRIBUTE:Region'";
        f.save();
        const before = f.raw();
        expect(
          f.store.planApplication(f.id, f.document.id).changes.flatMap((change) => change.errors),
        ).toEqual([]);
        f.apply();
        expect(f.raw()).toEqual(before);
      } finally {
        f.close();
      }
    }
  });

  for (const predicate of [
    'STATE = SESSION_ATTRIBUTE:Scope OR',
    "UNKNOWN = 'USER_ATTRIBUTE:Scope'",
    "STATE = 'USER_ATTRIBUTE:'",
    'STATE = USER_ATTRIBUTE:Scope; DELETE FROM target',
    // Shared Derby LIKE treats NULL ESCAPE as a runtime value error. A
    // constant multi-unit escape is the binder/syntax refusal, even on no rows.
    "STATE LIKE 'USER_ATTRIBUTE:Pattern' ESCAPE 'ab'",
  ])
    test(`O02 ${imported ? 'imported' : 'Web'} empty dynamic syntax fails closed: ${predicate}`, () => {
      const f = graph(imported, true);
      try {
        f.entry.references[1]!.attributes.FixedWhere = predicate;
        f.save();
        const before = f.raw();
        const plan = f.store.planApplication(f.id, f.document.id);
        // S30 C2: syntax is a definition blocker, before schema staging/graph reads.
        expect(plan.changes).toEqual([]);
        expect(plan.planToken).toBe('');
        expect(
          plan.blockingIssues
            .filter((issue) => issue.code === 'sql-predicate')
            .map((issue) => issue.message)
            .join(),
        ).toContain(f.entry.id + '/');
        expect(() => f.apply()).toThrow();
        expect(f.store.application(f.id).activeRevision).toBe(1);
        expect(f.raw()).toEqual(before);
      } finally {
        f.close();
      }
    });
}

test.each([
  [
    'missing table',
    (f: ReturnType<typeof graph>) => {
      f.entry.references[0]!.target = 'absent';
    },
    '参照先テーブル',
  ],
  [
    'missing source',
    (f: ReturnType<typeof graph>) => {
      f.entry.references[0]!.fields[0] = 'absent';
    },
    '参照元項目',
  ],
  [
    'missing key',
    (f: ReturnType<typeof graph>) => {
      f.entry.references[0]!.targetFields[0] = 'absent';
    },
    '参照先キー項目',
  ],
  [
    'cardinality',
    (f: ReturnType<typeof graph>) => {
      f.entry.references[0]!.targetFields = ['SPACE'];
    },
    '対応数',
  ],
  [
    'type',
    (f: ReturnType<typeof graph>) => {
      f.catalog.fields.find((field) => field.id === 'TOKEN')!.type = 'INTEGER';
    },
    '参照キーの型',
  ],
  [
    'scale',
    (f: ReturnType<typeof graph>) => {
      f.entry.fields.find((field) => field.id === 'CODE')!.scale = 1;
    },
    '小数桁',
  ],
] as const)(
  'D11(c) retains empty-data structural publication checks: %s',
  (_name, mutate, reason) => {
    const f = graph(false, true);
    try {
      f.entry.references[0]!.enforce = true;
      f.entry.references[0]!.attributes.FixedWhere = "REGION = 'SESSION_ATTRIBUTE:Region'";
      mutate(f);
      f.save();
      const before = {
        data: f.raw(),
        state: f.store.application(f.id),
        schema: f.db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all(),
      };
      const plan = f.store.planApplication(f.id, f.document.id);
      expect(
        [
          ...plan.blockingIssues.map((issue) => issue.message),
          ...plan.changes.flatMap((change) => change.errors),
        ].join(),
      ).toContain(reason);
      // Missing target is already rejected by the shared SQL definition check;
      // the complete plan also retains the reference-key diagnostic above.
      expect(() => f.apply()).toThrow(_name === 'missing table' ? '一次テーブル' : reason);
      expect({
        data: f.raw(),
        state: f.store.application(f.id),
        schema: f.db.prepare('SELECT * FROM sqlite_schema ORDER BY type,name').all(),
      }).toEqual(before);
    } finally {
      f.close();
    }
  },
);

test('O02 safe dynamic branch never exempts an independent enforced static branch from stored-row validation', () => {
  const f = graph(false);
  try {
    f.entry.references[0]!.attributes.FixedWhere = "REGION = 'USER_ATTRIBUTE:Scope'";
    f.entry.references.push({
      id: 'independent',
      alias: 'independent',
      target: f.destination.id,
      fields: ['TENANT', 'CODE'],
      targetFields: ['ZONE', 'NO'],
      displayFields: [],
      enforce: true,
      attributes: { Order: '0030', Optional: 'F' },
    });
    f.save();
    const before = f.raw();
    expect(() => f.apply()).toThrow(/参照先/);
    expect(f.store.application(f.id).activeRevision).toBe(1);
    expect(f.raw()).toEqual(before);
  } finally {
    f.close();
  }
});
