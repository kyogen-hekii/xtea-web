import { expect, test } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { newDocument, newField, newTable, type ModelTable } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { bindSession, newRuntimeSession } from './application-session';
import { evaluateLoginScript } from './application-rules';
import { subDbPath } from './subdb';
import { TableEvaluators } from './application-table-evaluator';
import { compileFixedWhere } from './application-fixed-where';
import { executeTableOperator } from './application-table-operator';
import { evaluatorDiagnostic } from './application-evaluator-diagnostic';
import { referenceTable } from './application-reference-table';

function setup(
  prefix = 'AttachedEval',
  options: {
    views?: boolean;
    lookupId?: string;
    timestamps?: boolean;
    booleans?: boolean;
    numbers?: boolean;
    texts?: boolean;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'i04-evaluator-'));
  const store = new ProjectStore(join(root, 'projects'));
  const id = store.create({ name: 'Evaluator connections' }).id;
  const document = newDocument('runtime', prefix, 'Evaluator connections');
  document.editorSystem!.subDBs = [
    { id: 'FIRST', attributes: { ID: 'FIRST' } },
    { id: 'SECOND', attributes: { ID: 'SECOND' } },
  ];
  const integer = (name: string, nullable = true) => ({
    ...newField(name, name),
    type: 'INTEGER',
    size: 8,
    nullable,
  });
  const table = (name: string, fields: ModelTable['fields']) => ({
    ...newTable(prefix + name, name),
    fields,
    keys: [{ type: 'PK', fields: ['ID'] }],
  });
  const lookup = table('Catalog', [
    integer('ID', false),
    newField('LABEL', 'Label'),
    integer('FLAG'),
  ]);
  if (options.lookupId) lookup.id = options.lookupId;
  if (options.timestamps)
    lookup.fields.push({ ...newField('STAMP', 'Timestamp'), type: 'TIMESTAMP', size: 29 });
  if (options.booleans)
    lookup.fields.push({ ...newField('ENABLED', 'Enabled'), type: 'BOOLEAN', size: 5 });
  if (options.numbers)
    lookup.fields.push(
      { ...newField('APPROX', 'Approximate'), type: 'DOUBLE', size: 15 },
      { ...newField('BIG', 'Big integer'), type: 'BIGINT', size: 19 },
      { ...newField('EXACT', 'Exact decimal'), type: 'DECIMAL', size: 31, scale: 3 },
    );
  const owner = table('Owner', [integer('ID', false), integer('REF'), newField('LABEL', 'Label')]);
  const rows = table('Orders', [
    integer('ID', false),
    integer('REF'),
    integer('OWNER'),
    newField('NAME', 'Name'),
    integer('STATE'),
  ]);
  owner.references = [
    {
      id: 'catalog',
      target: lookup.id,
      alias: 'catalog',
      fields: ['REF'],
      targetFields: ['ID'],
      displayFields: ['LABEL'],
      enforce: false,
      attributes: { Optional: 'T' },
    },
  ];
  rows.references = [
    {
      id: 'remote',
      target: lookup.id,
      alias: 'catalog',
      fields: ['REF'],
      targetFields: ['ID'],
      displayFields: ['LABEL'],
      enforce: false,
      attributes: { Optional: 'T', FixedWhere: 'FLAG=1' },
    },
    {
      id: 'local',
      target: owner.id,
      alias: 'owner',
      fields: ['OWNER'],
      targetFields: ['ID'],
      displayFields: ['LABEL'],
      enforce: false,
      attributes: { Optional: 'T' },
    },
  ];
  rows.scripts = [
    {
      id: 'beforeCreate',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: "session.setAttribute('unexpectedWriteRule','ran');",
    },
    ...['BR()', 'BR(catalog)', 'AR(catalog)', 'BR(owner)', 'AR(owner)', 'AR()'].map((phase) => ({
      id: phase,
      name: '',
      event: 'AR',
      phase,
      attributes: {},
      text: `trace.push('${phase}');`,
    })),
  ];
  document.tables = [rows, lookup, owner];
  const definition = { formatVersion: 2 as const, documents: [document], mappings: [] };
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const physical = (item: ModelTable) => quote(physicalTable(db, document.id, item.id));
  const localOrders = physical(rows),
    localLookup = physical(lookup),
    localOwner = physical(owner);
  db.exec(`INSERT INTO ${localOrders} (ID,REF,OWNER,NAME,STATE) VALUES (1,1,1,'main shadow',1);
    INSERT INTO ${localLookup} (ID,LABEL,FLAG) VALUES(1,'local catalog',1);
    INSERT INTO ${localOwner} (ID,REF,LABEL) VALUES(1,1,'main owner')`);
  const sourceA = join(root, 'orders.sqlite'),
    sourceB = join(root, 'catalog.sqlite');
  const a = new DatabaseSync(sourceA);
  a.exec(
    "CREATE TABLE source_orders(ID INTEGER PRIMARY KEY,REF INTEGER,OWNER INTEGER,NAME TEXT,STATE INTEGER,PRIVATE TEXT,UPDCOUNTER INTEGER); INSERT INTO source_orders VALUES(1,1,1,'snapshot row',1,'private',5),(2,2,1,'missing reference',1,'private',6),(3,NULL,1,'null reference',1,'private',7),(4,1,1,'inactive',0,'private',8)",
  );
  if (options.views)
    a.exec(
      'ALTER TABLE source_orders RENAME TO base_orders; CREATE VIEW source_orders AS SELECT ID,REF,OWNER,NAME,STATE,UPDCOUNTER FROM base_orders',
    );
  a.close();
  const b = new DatabaseSync(sourceB);
  b.exec(
    "CREATE TABLE source_catalog(ID INTEGER PRIMARY KEY,LABEL TEXT,FLAG INTEGER,PRIVATE TEXT); INSERT INTO source_catalog VALUES(1,'snapshot catalog',1,'private'),(2,'filtered',0,'private')",
  );
  if (options.timestamps)
    b.exec(
      "ALTER TABLE source_catalog ADD COLUMN STAMP TEXT; UPDATE source_catalog SET STAMP=CASE ID WHEN 1 THEN '2028-02-29 12:30:00.1' ELSE '2028-02-29 12:30:00' END; INSERT INTO source_catalog VALUES(3,'fraction peer',1,'private','2028-02-29 12:30:00.10'),(4,'zero peer',1,'private','2028-02-29 12:30:00.0'),(5,'NULL peer',1,'private',NULL)",
    );
  if (options.booleans)
    b.exec(
      "ALTER TABLE source_catalog ADD COLUMN ENABLED TEXT; UPDATE source_catalog SET ENABLED=CASE ID WHEN 1 THEN 'true' ELSE 'false' END",
    );
  if (options.numbers)
    b.exec(
      "ALTER TABLE source_catalog ADD COLUMN APPROX REAL; ALTER TABLE source_catalog ADD COLUMN BIG INTEGER; ALTER TABLE source_catalog ADD COLUMN EXACT TEXT; UPDATE source_catalog SET APPROX=9007199254740992.0,BIG=CASE ID WHEN 1 THEN 9007199254740992 ELSE 9007199254740993 END,EXACT=CASE ID WHEN 1 THEN '9007199254740992.000' ELSE '9007199254740992.001' END",
    );
  if (options.texts) {
    b.prepare('UPDATE source_catalog SET LABEL=? WHERE ID=1').run('😀');
    b.prepare('UPDATE source_catalog SET LABEL=? WHERE ID=2').run('a\t');
    const insert = b.prepare(
      "INSERT INTO source_catalog(ID,LABEL,FLAG,PRIVATE) VALUES(?,?,1,'private')",
    );
    insert.run(3, 'a');
    insert.run(4, null);
    insert.run(5, 'a  \u0001');
  }
  if (options.views)
    b.exec(
      'ALTER TABLE source_catalog RENAME TO base_catalog; CREATE VIEW source_catalog AS SELECT ID,LABEL,FLAG' +
        (options.timestamps ? ',STAMP' : '') +
        (options.booleans ? ',ENABLED' : '') +
        (options.numbers ? ',APPROX,BIG,EXACT' : '') +
        ' FROM base_catalog',
    );
  b.close();
  const first = store.bindSubDb(id, 'FIRST', sourceA, document.id);
  const second = store.bindSubDb(id, 'SECOND', sourceB, document.id);
  // Synthetic pre-I04 applied metadata is runtime evidence, not migration evidence.
  rows.attributes = {
    DB: 'FIRST',
    ModuleID: 'source_orders',
    ActiveWhere: 'STATE=1',
    RangeKey: ';',
    DetailRowNumberAuto: 'T',
  };
  lookup.attributes = {
    DB: 'SECOND',
    ModuleID: 'source_catalog',
    ActiveWhere: 'FLAG=0',
    RangeKey: ';',
  };
  if (options.views)
    for (const [item, physical] of [
      [rows, 'base_orders'],
      [lookup, 'base_catalog'],
    ] as const)
      document.tables.push({
        ...structuredClone(item),
        id: item.id + '_Backing',
        name: item.name + ' backing',
        references: [],
        scripts: [],
        attributes: { DB: item.attributes.DB!, ModuleID: physical },
      });
  transaction(db, () => {
    db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
      JSON.stringify(definition),
    );
    const binding = db.prepare(
      'UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?',
    );
    for (const item of [rows, lookup]) binding.run(JSON.stringify(item), document.id, item.id);
  });
  const session = newRuntimeSession(db, document, 1);
  bindSession(db, session, document);
  const run = (text: string) => {
    evaluateLoginScript(db, {
      ...document,
      scripts: [
        {
          id: 'probe',
          name: '',
          event: 'LoginScript',
          phase: '',
          attributes: {},
          text: `var trace=[]; ${text}`,
        },
      ],
    });
    return JSON.parse(session.attributes.Result ?? 'null');
  };
  return {
    root,
    store,
    id,
    db,
    document,
    rows,
    lookup,
    owner,
    session,
    run,
    localOrders,
    localLookup,
    localOwner,
    snapshots: [first, second].map((item) => join(store.root, id, subDbPath(item))),
  };
}

test.each(['XTEA_SQ_1', 'xTeA_sQ_1'])(
  'RV-S30-1106B-03/04 view reference execution and bounded diagnostic replay preserve correlation with %s',
  (lookupId) => {
    const f = setup('ViewCorrelation', { views: true, lookupId });
    try {
      const bytes = f.snapshots.map((path) => readFileSync(path));
      f.rows.references[0]!.attributes.FixedWhere = `EXISTS (SELECT 1 FROM ${f.lookup.id} r WHERE r.FLAG=${f.lookup.id}.ID)`;
      const result = f.run(`
      var accepted=instance.createTableEvaluator('${f.rows.id}');accepted.addKeyValue('ID',1);accepted.next();
      var a=accepted.request('reference',{index:0,values:{'${f.rows.id}.REF':'1'}});
      var ap=instance.createTableOperator(accepted.getReferTableList()[0].getSelectSQL());var ac=ap.execute();ap.next();
      var denied=instance.createTableEvaluator('${f.rows.id}');denied.addKeyValue('ID',2);denied.next();
      var d=denied.request('reference',{index:0,values:{'${f.rows.id}.REF':'2'}});
      var dp=instance.createTableOperator(denied.getReferTableList()[0].getSelectSQL());var dc=dp.execute();
      session.setAttribute('Result',JSON.stringify({a,d,ac,dc,label:ap.getValueOf('LABEL'),deniedLabel:denied.getValueOf('catalog_LABEL')}));
    `);
      expect(result).toEqual({
        a: { ID: '1', LABEL: 'snapshot catalog', FLAG: '1' },
        d: null,
        ac: 1,
        dc: 0,
        label: 'snapshot catalog',
        deniedLabel: '',
      });
      expect(f.db.prepare('SELECT NAME FROM ' + f.localOrders).all()).toEqual([
        { NAME: 'main shadow' },
      ]);
      expect(f.db.prepare('SELECT LABEL FROM ' + f.localLookup).all()).toEqual([
        { LABEL: 'local catalog' },
      ]);
      expect(f.snapshots.map((path) => readFileSync(path))).toEqual(bytes);
    } finally {
      f.db.close();
    }
  },
);

test.each(['TIMESTAMP', 'BOOLEAN'] as const)(
  'RV-S30-1106B-01 %s typed subqueries are identical in view reference execution and persistent/one-shot diagnostic children',
  (family) => {
    const f = setup('TypedChild', {
      views: true,
      timestamps: family === 'TIMESTAMP',
      booleans: family === 'BOOLEAN',
    });
    try {
      const bytes = f.snapshots.map((path) => readFileSync(path));
      f.rows.references[0]!.attributes.FixedWhere =
        family === 'TIMESTAMP'
          ? `STAMP = (SELECT STAMP FROM ${f.lookup.id} other WHERE other.ID=3) OR (ID=2 AND STAMP <> (SELECT STAMP FROM ${f.lookup.id} zero_peer WHERE zero_peer.ID=4))`
          : `ENABLED = (SELECT DISTINCT TRUE FROM ${f.lookup.id} inner_bool)`;
      const result = f.run(`
      var yes=instance.createTableEvaluator('${f.rows.id}');yes.addKeyValue('ID',1);yes.next();
      var y=instance.createTableOperator(yes.getReferTableList()[0].getSelectSQL());var yc=y.execute();y.next();
      var no=instance.createTableEvaluator('${f.rows.id}');no.addKeyValue('ID',2);no.next();
      var n=instance.createTableOperator(no.getReferTableList()[0].getSelectSQL());var nc=n.execute();
      session.setAttribute('Result',JSON.stringify({yc,nc,label:y.getValueOf('LABEL'),yes:yes.getValueOf('catalog_LABEL'),no:no.getValueOf('catalog_LABEL')}));
    `);
      expect(result).toEqual({
        yc: 1,
        nc: 0,
        label: 'snapshot catalog',
        yes: 'snapshot catalog',
        no: '',
      });
      // Standalone TableOperator uses the other (one-shot) child, outside the script-owned connection.
      for (const [ref, expected] of [
        ['1', [{ ID: '1', LABEL: 'snapshot catalog' }]],
        ['2', []],
        ['5', []],
      ] as const) {
        const sql = evaluatorDiagnostic(f.db, f.document, f.rows, {
          kind: 'reference',
          index: 0,
          values: { [f.rows.id + '.REF']: ref },
        });
        const rows = executeTableOperator(
          f.db,
          f.document,
          {
            operation: 'Select',
            table: '',
            keys: [],
            order: '',
            fields: '',
            distinct: false,
            sqlText: sql,
          },
          '',
          { rawRows: true },
        );
        expect(Array.isArray(rows)).toBe(true);
        if (Array.isArray(rows))
          expect(rows.map((row) => ({ ID: String(row.ID), LABEL: row.LABEL }))).toEqual(expected);
      }
      expect(f.snapshots.map((path) => readFileSync(path))).toEqual(bytes);
    } finally {
      f.db.close();
    }
  },
);

test('RV-S30-1106B-05 expression BETWEEN diagnostics replay with aligned binds in both bounded SQL children', () => {
  const f = setup('BetweenReplay');
  try {
    const bytes = f.snapshots.map((path) => readFileSync(path));
    const cases: [string, boolean][] = [
      ['ID + 1 BETWEEN 2 AND 4', true],
      ['ID + 1 NOT BETWEEN 2 AND 4', false],
      ['LENGTH(LABEL) BETWEEN 10 AND 20', true],
      ['LENGTH(LABEL) NOT BETWEEN 10 AND 20', false],
      ['ID + 1 BETWEEN ID * 2 AND ID + 2', true],
    ];
    for (const [where, accepted] of cases) {
      f.rows.references[0]!.attributes.FixedWhere = where;
      const sql = evaluatorDiagnostic(f.db, f.document, f.rows, {
        kind: 'reference',
        index: 0,
        values: { [f.rows.id + '.REF']: '1' },
      });
      const persistent = f.run(`
        var op=instance.createTableOperator(${JSON.stringify(sql)});var count=op.execute();
        var rows=[];while(op.next())rows.push({ID:String(op.getValueOf('ID')),LABEL:op.getValueOf('LABEL')});
        session.setAttribute('Result',JSON.stringify({count,rows}));
      `);
      const expected = accepted ? [{ ID: '1', LABEL: 'snapshot catalog' }] : [];
      expect(persistent, where).toEqual({ count: expected.length, rows: expected });
      const oneShot = executeTableOperator(
        f.db,
        f.document,
        {
          operation: 'Select',
          table: '',
          keys: [],
          order: '',
          fields: '',
          distinct: false,
          sqlText: sql,
        },
        '',
        { rawRows: true },
      );
      expect(Array.isArray(oneShot)).toBe(true);
      if (Array.isArray(oneShot))
        expect(
          oneShot.map((row) => ({ ID: String(row.ID), LABEL: row.LABEL })),
          where,
        ).toEqual(expected);
    }
    expect(f.db.prepare('SELECT LABEL FROM ' + f.localLookup).all()).toEqual([
      { LABEL: 'local catalog' },
    ]);
    expect(f.snapshots.map((path) => readFileSync(path))).toEqual(bytes);
  } finally {
    f.db.close();
  }
});

test.each(['BIG', 'EXACT'])(
  'RV-S30-1106B-06 %s DISTINCT cardinality precedes DOUBLE coercion in main and persistent/one-shot replay',
  (projection) => {
    const f = setup('DistinctReplay', { views: true, numbers: true });
    try {
      const bytes = f.snapshots.map((path) => readFileSync(path));
      for (const conflict of [false, true]) {
        const where = `APPROX = (SELECT DISTINCT ${projection} FROM ${f.lookup.id} p${conflict ? '' : ' WHERE p.ID=1'})`;
        f.rows.references[0]!.attributes.FixedWhere = where;
        const compiled = compileFixedWhere(f.db, f.lookup, where, 'r', undefined, f.document);
        const main = () =>
          f.db
            .prepare(
              'SELECT ID,LABEL FROM ' +
                referenceTable(f.db, f.document, f.lookup) +
                ' r WHERE ' +
                compiled.sql +
                ' ORDER BY ID',
            )
            .all(...compiled.params);
        const sql = evaluatorDiagnostic(f.db, f.document, f.rows, {
          kind: 'reference',
          index: 0,
          values: { [f.rows.id + '.REF']: '1' },
        });
        const persistent = () =>
          f.run(`
          var op=instance.createTableOperator(${JSON.stringify(sql)});var count=op.execute();
          var rows=[];while(op.next())rows.push({ID:String(op.getValueOf('ID')),LABEL:op.getValueOf('LABEL')});
          session.setAttribute('Result',JSON.stringify({count,rows}));
        `);
        const oneShot = () =>
          executeTableOperator(
            f.db,
            f.document,
            {
              operation: 'Select',
              table: '',
              keys: [],
              order: '',
              fields: '',
              distinct: false,
              sqlText: sql,
            },
            '',
            { rawRows: true },
          );
        if (conflict) {
          expect(main, where).toThrow('異なる値');
          expect(persistent, where).toThrow('異なる値');
          expect(oneShot, where).toThrow('異なる値');
        } else {
          expect(main()).toEqual([
            { ID: 1, LABEL: 'snapshot catalog' },
            { ID: 2, LABEL: 'filtered' },
          ]);
          expect(persistent()).toEqual({
            count: 1,
            rows: [{ ID: '1', LABEL: 'snapshot catalog' }],
          });
          const replay = oneShot();
          expect(Array.isArray(replay)).toBe(true);
          if (Array.isArray(replay))
            expect(replay.map((row) => ({ ID: String(row.ID), LABEL: row.LABEL }))).toEqual([
              { ID: '1', LABEL: 'snapshot catalog' },
            ]);
        }
      }
      expect(f.db.prepare('SELECT LABEL FROM ' + f.localLookup).all()).toEqual([
        { LABEL: 'local catalog' },
      ]);
      expect(f.snapshots.map((path) => readFileSync(path))).toEqual(bytes);
    } finally {
      f.db.close();
    }
  },
);

test('RV-S30-1106B-02 main and both bounded children share O02 LIKE/ESCAPE and padded UTF-16 comparison', () => {
  const f = setup('NativeTextReplay', { views: true, texts: true });
  try {
    const bytes = f.snapshots.map((path) => readFileSync(path));
    f.session.attributes.Escape = 'ab';
    const labels = ['😀', 'a\t', 'a', null, 'a  \u0001'];
    // Public TableOperator values use Driver's <=U+0020 prompt trim after SQL;
    // raw main/one-shot values below must still preserve every control unit.
    const publicLabels = ['😀', 'a', 'a', '', 'a'];
    const cases: [string, number, boolean | string][] = [
      ["LABEL LIKE '_'", 1, false],
      ["LABEL LIKE '__'", 1, true],
      ["LABEL LIKE '!a' ESCAPE '!'", 1, 'シーケンス'],
      ["LABEL LIKE 'z!q' ESCAPE '!'", 1, false],
      ["LABEL LIKE '%z!q' ESCAPE '!'", 1, false],
      ["LABEL LIKE '" + '%'.repeat(258) + "'", 1, true],
      ['LABEL LIKE NULL', 4, false],
      ['LABEL NOT LIKE NULL', 4, false],
      ['LABEL LIKE NULL ESCAPE NULL', 4, 'ESCAPEはNULL'],
      ['LABEL LIKE NULL ESCAPE SESSION_ATTRIBUTE:Escape', 4, 'UTF-16で1文字'],
      ["LABEL < 'a'", 2, true],
      ["LABEL > 'a'", 2, false],
      ["LABEL > 'a\t'", 3, true],
      ["LABEL = 'a '", 3, true],
      ["LABEL < 'a'", 5, true],
    ];
    for (const [where, id, accepted] of cases) {
      f.rows.references[0]!.attributes.FixedWhere = where;
      const compiled = compileFixedWhere(
        f.db,
        f.lookup,
        `ID=${id} AND (${where})`,
        'r',
        undefined,
        f.document,
      );
      const main = () =>
        f.db
          .prepare(
            'SELECT ID,LABEL FROM ' +
              referenceTable(f.db, f.document, f.lookup) +
              ' r WHERE ' +
              compiled.sql,
          )
          .all(...compiled.params);
      const sql = evaluatorDiagnostic(f.db, f.document, f.rows, {
        kind: 'reference',
        index: 0,
        values: { [f.rows.id + '.REF']: String(id) },
      });
      const persistent = () =>
        f.run(`
        var op=instance.createTableOperator(${JSON.stringify(sql)});var count=op.execute();
        var rows=[];while(op.next())rows.push({ID:String(op.getValueOf('ID')),LABEL:op.getValueOf('LABEL')});
        session.setAttribute('Result',JSON.stringify({count,rows}));
      `);
      const oneShot = () =>
        executeTableOperator(
          f.db,
          f.document,
          {
            operation: 'Select',
            table: '',
            keys: [],
            order: '',
            fields: '',
            distinct: false,
            sqlText: sql,
          },
          '',
          { rawRows: true },
        );
      if (typeof accepted === 'string') {
        expect(main, where).toThrow(accepted);
        expect(persistent, where).toThrow(accepted);
        expect(oneShot, where).toThrow(accepted);
      } else {
        const expected = accepted ? [{ ID: String(id), LABEL: labels[id - 1] }] : [];
        expect(
          main().map((row) => ({ ID: String(row.ID), LABEL: row.LABEL })),
          where,
        ).toEqual(expected);
        expect(persistent(), where).toEqual({
          count: expected.length,
          rows: accepted ? [{ ID: String(id), LABEL: publicLabels[id - 1] }] : [],
        });
        const replay = oneShot();
        expect(Array.isArray(replay)).toBe(true);
        if (Array.isArray(replay))
          expect(
            replay.map((row) => ({ ID: String(row.ID), LABEL: row.LABEL })),
            where,
          ).toEqual(expected);
      }
    }
    expect(f.db.prepare('SELECT LABEL FROM ' + f.localLookup).all()).toEqual([
      { LABEL: 'local catalog' },
    ]);
    expect(f.snapshots.map((path) => readFileSync(path))).toEqual(bytes);
  } finally {
    f.db.close();
  }
});

test('merged O02 binary DECIMAL width uses the single numeric executor in main and both bounded children', () => {
  const f = setup('NativeNumberReplay', { views: true, numbers: true });
  try {
    const bytes = f.snapshots.map((path) => readFileSync(path));
    for (const [where, failure] of [
      ['0.1234567890123456789012345678901 * 0.1 = 0.0123456789012345678901234567890', false],
      ['(0.1/3)*1000 > 0', true],
      ['EXACT * EXACT > 0', true],
    ] as const) {
      f.rows.references[0]!.attributes.FixedWhere = where;
      const compiled = compileFixedWhere(
        f.db,
        f.lookup,
        'ID=1 AND (' + where + ')',
        'r',
        undefined,
        f.document,
      );
      const main = () =>
        f.db
          .prepare(
            'SELECT ID,LABEL FROM ' +
              referenceTable(f.db, f.document, f.lookup) +
              ' r WHERE ' +
              compiled.sql,
          )
          .all(...compiled.params);
      const sql = evaluatorDiagnostic(f.db, f.document, f.rows, {
        kind: 'reference',
        index: 0,
        values: { [f.rows.id + '.REF']: '1' },
      });
      const persistent = () =>
        f.run(
          `var op=instance.createTableOperator(${JSON.stringify(sql)});var count=op.execute();op.next();session.setAttribute('Result',JSON.stringify({count,label:op.getValueOf('LABEL')}));`,
        );
      const oneShot = () =>
        executeTableOperator(
          f.db,
          f.document,
          {
            operation: 'Select',
            table: '',
            keys: [],
            order: '',
            fields: '',
            distinct: false,
            sqlText: sql,
          },
          '',
          { rawRows: true },
        );
      if (failure) {
        expect(main, where).toThrow('範囲外');
        expect(persistent, where).toThrow('範囲外');
        expect(oneShot, where).toThrow('範囲外');
      } else {
        expect(main()).toEqual([{ ID: 1, LABEL: 'snapshot catalog' }]);
        expect(persistent()).toEqual({ count: 1, label: 'snapshot catalog' });
        const replay = oneShot();
        expect(Array.isArray(replay)).toBe(true);
        if (Array.isArray(replay))
          expect(replay.map((row) => ({ ID: String(row.ID), LABEL: row.LABEL }))).toEqual([
            { ID: '1', LABEL: 'snapshot catalog' },
          ]);
      }
    }
    expect(f.snapshots.map((path) => readFileSync(path))).toEqual(bytes);
  } finally {
    f.db.close();
  }
});

test('S30 subqueries use the declared read-only snapshot and reference diagnostics replay in the bounded operator', () => {
  const f = setup('SubqueryDb');
  try {
    const bytes = f.snapshots.map((path) => readFileSync(path));
    const compiled = compileFixedWhere(
      f.db,
      f.rows,
      `ID IN (SELECT ID FROM ${f.rows.id} other WHERE other.STATE = 1)`,
      'r',
      undefined,
      f.document,
    );
    expect(
      f.db
        .prepare(
          'SELECT r.ID,r.NAME FROM ' +
            referenceTable(f.db, f.document, f.rows) +
            ' AS r WHERE ' +
            compiled.sql +
            ' ORDER BY r.ID',
        )
        .all(...compiled.params),
    ).toEqual([
      { ID: 1, NAME: 'snapshot row' },
      { ID: 2, NAME: 'missing reference' },
      { ID: 3, NAME: 'null reference' },
    ]);
    f.rows.references[0]!.attributes.FixedWhere = `LABEL <> 'filtered' AND EXISTS (SELECT ID FROM ${f.lookup.id} inner_lookup WHERE inner_lookup.ID = ${f.lookup.id}.ID) AND ABS(ID) = (SELECT DISTINCT ABS(ID) FROM ${f.lookup.id} unique_lookup WHERE unique_lookup.FLAG = 1) AND SQRT(ID) = 1 AND LENGTH(LABEL) > 0`;
    expect(
      f.run(`
      var ev=instance.createTableEvaluator('${f.rows.id}');ev.addKeyValue('ID',1);ev.next();
      var sql=ev.getReferTableList()[0].getSelectSQL();
      var op=instance.createTableOperator(sql);op.next();
      session.setAttribute('Result',JSON.stringify([ev.getValueOf('catalog_LABEL'),op.getValueOf('LABEL')]));
    `),
    ).toEqual(['snapshot catalog', 'snapshot catalog']);
    expect(f.snapshots.map((path) => readFileSync(path))).toEqual(bytes);
  } finally {
    f.db.close();
  }
});

test('Evaluator reads primary and referenced tables across connections with dormant metadata, FixedWhere, events and diagnostic SQL', () => {
  const f = setup();
  try {
    const bytes = f.snapshots.map((path) => readFileSync(path));
    const result = f.run(`
      var ev=instance.createTableEvaluator('${f.rows.id}');ev.addKeyValue('ID>=',1);ev.setOrderBy('ID');
      var count=ev.select(), sql=ev.getSQLToSelect(), selected=[];
      var op=instance.createTableOperator(sql), diagnosticCount=op.execute();
      op.next(); var implicitCounter=String(op.getValueOf('UPDCOUNTER'));
      while(ev.next()) selected.push([ev.getValueOf('${f.rows.id}_ID'),ev.getValueOf('${f.rows.id}_NAME'),ev.getValueOf('catalog_LABEL'),ev.getValueOf('owner_LABEL')]);
      var m=instance.createTableEvaluator('${f.owner.id}');m.next();
      var mainReference=m.getValueOf('catalog_LABEL');
      var r=instance.createTableEvaluator('${f.rows.id}');r.addKeyValue('ID',1);r.next();
      var refsql=r.getReferTableList()[0].getSelectSQL(), refop=instance.createTableOperator(refsql);refop.next();
      var unique=instance.createTableOperator(r.getSQLToCheckSKDuplication(['NAME'],false));unique.next();
      var detail=instance.createTableOperator(r.getSQLToGetLastDetailRowNumberValue());detail.next();
      var directly=r.request('reference',{index:0,values:{'${f.rows.id}.REF':'1'}});
      session.setAttribute('Result',JSON.stringify({count,diagnosticCount,sql,implicitCounter,selected,mainReference,refValue:refop.getValueOf('LABEL'),unique:unique.getValueOf('NAME'),detail:detail.getValueOf('ID'),directly,trace}));
    `) as {
      count: number;
      diagnosticCount: number;
      sql: string;
      implicitCounter: string;
      selected: unknown[];
      mainReference: unknown;
      refValue: unknown;
      unique: unknown;
      detail: unknown;
      directly: Record<string, unknown>;
      trace: string[];
    };
    expect(result.count).toBe(4);
    expect(result.diagnosticCount).toBe(4);
    expect(result.implicitCounter).toBe('5');
    expect(result.sql.split(quote('UPDCOUNTER'))).toHaveLength(2);
    expect(result.selected).toEqual([
      [1, 'snapshot row', 'snapshot catalog', 'main owner'],
      [2, 'missing reference', '', 'main owner'],
      [3, 'null reference', '', 'main owner'],
      [4, 'inactive', 'snapshot catalog', 'main owner'],
    ]);
    expect(result.mainReference).toBe('snapshot catalog');
    expect(result.refValue).toBe('snapshot catalog');
    expect(result.unique).toBe('snapshot row');
    expect(result.detail).toBe('4');
    expect(result.directly).not.toHaveProperty('PRIVATE');
    expect(result.trace).toContain('AR(catalog)');
    expect(result.trace).toContain('AR(owner)');
    expect(f.db.prepare('SELECT NAME FROM ' + f.localOrders).get()!.NAME).toBe('main shadow');
    expect(f.db.prepare('SELECT LABEL FROM ' + f.localLookup).get()!.LABEL).toBe('local catalog');
    expect(f.snapshots.map((path) => readFileSync(path))).toEqual(bytes);
  } finally {
    f.db.close();
  }
});

test.each([
  ['implicit default', '', 'UPDCOUNTER'],
  ['explicit default', 'UPDCOUNTER', 'UPDCOUNTER'],
  ['custom', 'REV', 'REV'],
])(
  'real-applied sub-DB Evaluator diagnostic SQL projects the declared %s counter only once',
  (_label, attribute, counter) => {
    const root = mkdtempSync(join(tmpdir(), 'i04-diagnostic-counter-'));
    const store = new ProjectStore(join(root, 'projects'));
    const id = store.create({ name: 'Diagnostic counter' }).id;
    const document = newDocument('runtime', 'CounterDocument', 'Counter document');
    document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
    const table = newTable('RemoteRows', 'Rows');
    table.attributes = {
      DB: 'READ',
      ModuleID: 'source_rows',
      ...(attribute ? { UpdateCounter: attribute } : {}),
    };
    table.fields = [
      { ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false },
      { ...newField('NAME', 'Name'), size: 60, nullable: false },
      { ...newField(counter, counter), type: 'INTEGER', size: 10, nullable: false },
    ];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables = [table];
    const source = join(root, 'remote.sqlite');
    const sourceDb = new DatabaseSync(source);
    sourceDb.exec(
      'CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,NAME TEXT NOT NULL,' +
        quote(counter) +
        " INTEGER NOT NULL); INSERT INTO source_rows VALUES(1,'snapshot row',7)",
    );
    sourceDb.close();
    store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
    const binding = store.bindSubDb(id, 'READ', source, document.id);
    const snapshot = join(store.root, id, subDbPath(binding));
    const before = readFileSync(snapshot);
    store.applyApplication(id, 1, document.id);
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const session = newRuntimeSession(db, document, 1);
      bindSession(db, session, document);
      evaluateLoginScript(db, {
        ...document,
        scripts: [
          {
            id: 'counter',
            name: '',
            event: 'LoginScript',
            phase: '',
            attributes: {},
            text: `var e=instance.createTableEvaluator('${table.id}');e.addKeyValue('ID',1);
        var selected=e.select();e.next();var evaluatorValue=String(e.getValueOf('${table.id}_${counter}'));
        var sql=e.getSQLToSelect(),op=instance.createTableOperator(sql),count=op.execute();
        var found=op.next(),operatorValue=String(op.getValueOf('${counter}'));
        session.setAttribute('Result',JSON.stringify({selected,evaluatorValue,sql,count,found,operatorValue}));`,
          },
        ],
      });
      const result = JSON.parse(session.attributes.Result!) as {
        selected: number;
        evaluatorValue: string;
        sql: string;
        count: number;
        found: boolean;
        operatorValue: string;
      };
      expect(result).toMatchObject({
        selected: 1,
        evaluatorValue: '7',
        count: 1,
        found: true,
        operatorValue: '7',
      });
      expect(result.sql.split(quote(counter))).toHaveLength(2);
      expect(readFileSync(snapshot)).toEqual(before);
    } finally {
      db.close();
    }
  },
);

test.each([false, true])(
  'main Evaluator writes validate correlated remote references (view=%s) and roll back while the snapshot stays unchanged',
  (views) => {
    const f = setup('RemoteWriteReference', { views });
    try {
      const before = f.snapshots.map((path) => readFileSync(path));
      f.owner.references[0]!.enforce = true;
      f.owner.references[0]!.attributes.Optional = 'F';
      f.owner.references[0]!.attributes.FixedWhere = `EXISTS (SELECT 1 FROM ${f.lookup.id} inner_ref WHERE inner_ref.ID=${f.lookup.id}.ID AND inner_ref.FLAG=1)`;
      f.db.exec('BEGIN IMMEDIATE');
      const result = f.run(`
      var valid=instance.createTableEvaluator('${f.owner.id}');
      valid.setValueOf('${f.owner.id}_ID',2);valid.setValueOf('${f.owner.id}_REF',1);valid.setValueOf('${f.owner.id}_LABEL','transactional');
      var preview=valid.insert(true),inserted=valid.insert();
      var missing=instance.createTableEvaluator('${f.owner.id}');
      missing.setValueOf('${f.owner.id}_ID',3);missing.setValueOf('${f.owner.id}_REF',2);missing.setValueOf('${f.owner.id}_LABEL','invalid');
      var rejected=missing.insert(),error=missing.getFieldOf('${f.owner.id}_REF').isError();
      var read=instance.createTableEvaluator('${f.owner.id}');read.addKeyValue('ID',2);read.next();
      session.setAttribute('Result',JSON.stringify({preview,inserted,rejected,error,label:read.getValueOf('catalog_LABEL')}));
    `);
      expect(result).toEqual({
        preview: 0,
        inserted: 1,
        rejected: 0,
        error: true,
        label: 'snapshot catalog',
      });
      expect(f.db.prepare('SELECT COUNT(*) AS n FROM ' + f.localOwner).get()!.n).toBe(2);
      // Incoming snapshot rows refer to owner 1; newly inserted owner 2 is unreferenced.
      f.rows.references[1]!.enforce = true;
      const deleted = f.run(`
      var blocked=instance.createTableEvaluator('${f.owner.id}');blocked.addKeyValue('ID',1);blocked.next();
      var n=blocked.delete(),error=blocked.getFieldOf('${f.owner.id}_ID').getError();
      var allowed=instance.createTableEvaluator('${f.owner.id}');allowed.addKeyValue('ID',2);allowed.next();
      session.setAttribute('Result',JSON.stringify({n,error,allowed:allowed.delete()}));`);
      expect(deleted).toEqual({ n: 0, error: expect.stringContaining('参照'), allowed: 1 });
      expect(f.db.prepare('SELECT ID FROM ' + f.localOwner).all()).toEqual([{ ID: 1 }]);
      f.db.exec('ROLLBACK');
      expect(f.db.prepare('SELECT COUNT(*) AS n FROM ' + f.localOwner).get()!.n).toBe(1);
      expect(f.snapshots.map((path) => readFileSync(path))).toEqual(before);
    } finally {
      if (f.db.isTransaction) f.db.exec('ROLLBACK');
      f.db.close();
    }
  },
);

test('Evaluator rejects all sub-DB write and check-only operations before events, savepoints, history or counters', () => {
  const f = setup();
  try {
    const before = {
      snapshots: f.snapshots.map((path) => readFileSync(path)),
      history: f.db.prepare('SELECT * FROM xtea_app_history').all(),
      versions: f.db.prepare('SELECT * FROM xtea_app_versions').all(),
    };
    f.db.exec('BEGIN IMMEDIATE');
    const result = f.run(`
      var e=instance.createTableEvaluator('${f.rows.id}');e.addKeyValue('ID',1);e.next();
      var errors=[];for (var action of ['insert','update','delete']) for (var preview of [true,false]) {
        try {e[action](preview);errors.push('allowed');} catch(error) {errors.push(String(error));}
      }
      session.setAttribute('Result',JSON.stringify(errors));
    `) as string[];
    expect(result).toHaveLength(6);
    expect(
      result.every((message) => message.includes('FIRST') && message.includes(f.rows.id)),
    ).toBe(true);
    expect(f.session.attributes.unexpectedWriteRule).toBeUndefined();
    expect(f.db.isTransaction).toBe(true);
    expect(f.db.prepare('SELECT * FROM xtea_app_history').all()).toEqual(before.history);
    expect(f.db.prepare('SELECT * FROM xtea_app_versions').all()).toEqual(before.versions);
    f.db.exec('ROLLBACK');
    expect(f.snapshots.map((path) => readFileSync(path))).toEqual(before.snapshots);
    expect(f.db.prepare('SELECT NAME FROM ' + f.localOrders).get()!.NAME).toBe('main shadow');
  } finally {
    if (f.db.isTransaction) f.db.exec('ROLLBACK');
    f.db.close();
  }
});

test('unbound Evaluator connections refuse before guest events and never use local copies', () => {
  const f = setup();
  try {
    const evaluations = new TableEvaluators(f.db, f.document, 'F');
    f.store.unbindSubDb(f.id, 'FIRST', f.document.id);
    expect(() => evaluations.request({ action: 'create', args: [f.rows.id] })).toThrow(/FIRST/);
    expect(f.session.attributes.unexpectedWriteRule).toBeUndefined();
    expect(f.db.prepare('SELECT NAME FROM ' + f.localOrders).get()!.NAME).toBe('main shadow');
    // Even a main evaluator with a remote reference must fail before read scripts.
    f.store.unbindSubDb(f.id, 'SECOND', f.document.id);
    expect(() => evaluations.request({ action: 'create', args: [f.owner.id] })).toThrow(/SECOND/);
    evaluations.close();
  } finally {
    f.db.close();
  }
});

test('Evaluator rejects unsupported physical mappings and a corrupted managed snapshot', () => {
  const f = setup();
  try {
    const evaluations = new TableEvaluators(f.db, f.document, 'F');
    f.rows.fields.find((field) => field.id === 'NAME')!.attributes.PhysicalID = 'renamed';
    expect(() => evaluations.request({ action: 'create', args: [f.rows.id] })).toThrow(
      /PhysicalID/,
    );
    delete f.rows.fields.find((field) => field.id === 'NAME')!.attributes.PhysicalID;
    const original = readFileSync(f.snapshots[0]!);
    original[original.length - 1] = original[original.length - 1]! ^ 1;
    writeFileSync(f.snapshots[0]!, original);
    expect(() => evaluations.request({ action: 'create', args: [f.rows.id] })).toThrow(/ハッシュ/);
    expect(f.db.prepare('SELECT NAME FROM ' + f.localOrders).get()!.NAME).toBe('main shadow');
    evaluations.close();
  } finally {
    f.db.close();
  }
});

test.each([true, false])(
  'Evaluator incoming graph preflight precedes guest BD for checkOnly=%s',
  (checkOnly) => {
    const f = setup('EarlyIncoming');
    try {
      f.rows.references[1]!.enforce = true;
      f.owner.scripts.push({
        id: 'probeBD',
        name: '',
        event: 'BD',
        phase: 'BR()',
        attributes: {},
        text: "session.setAttribute('bdRan','yes');throw Error('GUEST BD RAN');",
      });
      f.store.unbindSubDb(f.id, 'FIRST', f.document.id);
      const history = f.db.prepare('SELECT * FROM xtea_app_history').all();
      const versions = f.db.prepare('SELECT * FROM xtea_app_versions').all();
      f.db.exec('BEGIN IMMEDIATE');
      const result =
        f.run(`var e=instance.createTableEvaluator('${f.owner.id}');e.addKeyValue('ID',1);e.next();
      var error='';try{e.delete(${checkOnly});}catch(e){error=String(e);}session.setAttribute('Result',JSON.stringify(error));`);
      expect(result).toContain('FIRST');
      expect(result).not.toContain('GUEST BD RAN');
      expect(f.session.attributes.bdRan).toBeUndefined();
      expect(f.db.prepare('SELECT ID FROM ' + f.localOwner).all()).toEqual([{ ID: 1 }]);
      expect(f.db.prepare('SELECT * FROM xtea_app_history').all()).toEqual(history);
      expect(f.db.prepare('SELECT * FROM xtea_app_versions').all()).toEqual(versions);
      expect(TableEvaluators.inOperation(f.db)).toBe(false);
    } finally {
      if (f.db.isTransaction) f.db.exec('ROLLBACK');
      f.db.close();
    }
  },
);
