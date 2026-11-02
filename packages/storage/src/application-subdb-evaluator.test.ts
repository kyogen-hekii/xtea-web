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

function setup(prefix = 'AttachedEval') {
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
  a.close();
  const b = new DatabaseSync(sourceB);
  b.exec(
    "CREATE TABLE source_catalog(ID INTEGER PRIMARY KEY,LABEL TEXT,FLAG INTEGER,PRIVATE TEXT); INSERT INTO source_catalog VALUES(1,'snapshot catalog',1,'private'),(2,'filtered',0,'private')",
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

test('main Evaluator writes validate remote references and roll back while the snapshot stays unchanged', () => {
  const f = setup();
  try {
    const before = f.snapshots.map((path) => readFileSync(path));
    f.owner.references[0]!.enforce = true;
    f.owner.references[0]!.attributes.Optional = 'F';
    f.db.exec('BEGIN IMMEDIATE');
    const result = f.run(`
      var valid=instance.createTableEvaluator('${f.owner.id}');
      valid.setValueOf('${f.owner.id}_ID',2);valid.setValueOf('${f.owner.id}_REF',1);valid.setValueOf('${f.owner.id}_LABEL','transactional');
      var preview=valid.insert(true),inserted=valid.insert();
      var missing=instance.createTableEvaluator('${f.owner.id}');
      missing.setValueOf('${f.owner.id}_ID',3);missing.setValueOf('${f.owner.id}_REF',99);missing.setValueOf('${f.owner.id}_LABEL','invalid');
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
});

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
