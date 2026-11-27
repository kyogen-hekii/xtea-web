import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { newDocument, newField, newFunction, newTable, type ModelScript } from '@xtea/model';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { BorrowedXf000Execution } from './application-execution';
import { ProjectStore } from './index';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import { classifyTableOperatorConstruction } from './application-table-operator';
import { bindSession, newRuntimeSession } from './application-session';
import { physicalTable, quoteIdentifier } from './application-store';
import { openDatabase } from './sqlite';
import { LIST_SNAPSHOT_MAX_BYTES, listSnapshotRetention } from './application-list-read-snapshot';

const root = 'SIX_Start',
  list = 'SIX_List',
  child = 'SIX_Child';
const rows = 'SIX_ROWS',
  data = 'SIX_DATA';
const add = (id: number, text: string, table = data) => `{
  const op=instance.createTableOperator('Insert','${table}');
  op.setValueOf('ID',${id});op.setValueOf('NOTE',${JSON.stringify(text)});
  if(op.execute()!==1) throw Error('insert count');
}`;
const update = (id: number, value: string, table = data) => `{
  const op=instance.createTableOperator('Update','${table}');
  op.addKeyValue('ID',${id});op.setValueOf('NOTE',${JSON.stringify(value)});
  if(op.execute()!==1) throw Error('update count');
}`;
const remove = (id: number) => `{
  const op=instance.createTableOperator('Delete','${data}');op.addKeyValue('ID',${id});
  if(op.execute()!==1) throw Error('delete count');
}`;
const read = `function note(id) {
  const op=instance.createTableOperator('Select','${data}');op.addKeyValue('ID',id);
  return op.next()?op.getValueOf('NOTE'):'missing';
}`;
const prefix = `${add(3, 'P')} instance.commit();`;
const pendingA = `${update(1, 'A')} ${remove(2)} session.setAttribute('A','live');`;
const trace = (value: string) =>
  `session.setAttribute('trace',(session.getAttribute('trace')||'')+${JSON.stringify(value)});`;
const hold = `const result=session.executeFunction('${list}',instance.parmMap);`;
const capture = `instance.returnMap.put('LIST',result); instance.returnMap.put('CONTINUED',true);`;
const xmlText = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('\n', '#EOL#');

type Selection = NonNullable<ConstructorParameters<typeof BorrowedXf000Execution>[0]['selection']>;
type Options = {
  rootScript?: string;
  br?: string;
  queryBr?: string;
  overflow?: boolean;
  ar?: string;
  refer?: string;
  childScript?: string;
  deferred?: boolean;
  count?: number;
  two?: boolean;
  autoSingle?: boolean;
  reference?: boolean;
  referenceWhere?: string;
  sessionNumbers?: ConstructorParameters<typeof BorrowedXf000Execution>[0]['sessionNumbers'];
};
function fixture(imported: boolean, kind: 'XF100' | 'XF110', options: Options) {
  const document = newDocument('runtime', 'SIX', 'Borrowed main list');
  const source = newTable(rows, rows);
  source.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('NOTE', 'NOTE'), size: 100 },
  ];
  source.keys = [{ type: 'PK', fields: ['ID'] }];
  const mutations = { ...structuredClone(source), id: data, name: data };
  document.tables = [source, mutations];
  if (options.reference) {
    source.fields.push({ ...newField('REF_ID', 'Reference ID'), type: 'INTEGER', size: 8 });
    source.references = [
      {
        id: 'D',
        alias: 'D',
        target: data,
        fields: [rows + '.REF_ID'],
        targetFields: ['ID'],
        displayFields: ['NOTE'],
        enforce: false,
        attributes: options.referenceWhere ? { FixedWhere: options.referenceWhere } : {},
      },
    ];
  }
  const make = (id: string, event: string, phase: string, text: string): ModelScript => ({
    id,
    name: id,
    event,
    phase,
    text,
    attributes: {},
  });
  const launcher = (id: string, text: string) => ({
    ...newFunction(id, source, 'XF000'),
    table: '',
    scripts: [make(id, 'execute', '', text)],
  });
  const main = newFunction(list, source, kind);
  main.attributes = {
    InitialReadCount: String(options.count ?? 0),
    ...(options.autoSingle ? { ProcessRowIfOnlyOne: 'T' } : {}),
  };
  if (options.reference)
    main.columns.push({ source: 'D.NOTE', caption: 'Refer', visible: true, options: '' });
  if (options.deferred)
    main.filters = [{ source: rows + '.NOTE', caption: 'Search', visible: true, options: 'SCAN' }];
  if (options.br) main.scripts.push(make('Before', 'BR', '', options.br));
  if (options.queryBr)
    main.scripts.push({
      ...make('Before Query', 'BR', '', options.queryBr),
      attributes: { ReadScope: 'QUERY' },
    });
  if (options.ar) main.scripts.push(make('After', 'AR', 'AR()', options.ar));
  if (options.refer) main.scripts.push(make('Refer', 'AR', 'AR(D)', options.refer));
  document.functions = [
    main,
    launcher(root, options.rootScript ?? hold + capture),
    launcher(child, options.childScript ?? "instance.returnMap.put('FROM_CHILD',true);"),
    newFunction('SIX_EditRows', source, 'XF200'),
    newFunction('SIX_EditData', mutations, 'XF200'),
  ];
  const definition = (() => {
    if (!imported) return { formatVersion: 2 as const, documents: [document], mappings: [] };
    const fields =
      '<Field ID="ID" Type="INTEGER" Size="8" Nullable="F"/><Field ID="NOTE" Type="VARCHAR" Size="100"/><Key Type="PK" Fields="ID"/>';
    const ref = options.reference
      ? `<Field ID="REF_ID" Type="INTEGER" Size="8"/><Refer ToTable="${data}" TableAlias="D" WithKeyFields="${rows}.REF_ID" ToKeyFields="ID" Fields="NOTE"${options.referenceWhere ? ` FixedWhere="${xmlText(options.referenceWhere)}"` : ''}/>`
      : '';
    const filter = options.deferred
      ? `<Filter DataSource="${rows}.NOTE" FieldOptions="SCAN"/>`
      : '';
    const xml = `<System ID="SIX" Name="Borrowed main list"><Table ID="${rows}">${fields}${ref}</Table><Table ID="${data}">${fields}</Table>
      <Function ID="${list}" Type="${kind}" PrimaryTable="${rows}" InitialReadCount="${options.count ?? 0}" ProcessRowIfOnlyOne="${options.autoSingle ? 'T' : 'F'}">
        <Column DataSource="${rows}.ID"/><Column DataSource="${rows}.NOTE"/>${options.reference ? '<Column DataSource="D.NOTE"/>' : ''}${filter}
        ${main.scripts.map((s) => `<Script Name="${s.name}" EventP="${s.event}" EventR="${s.phase}" ${s.attributes.ReadScope ? `ReadScope="${s.attributes.ReadScope}"` : ''} Text="${xmlText(s.text)}"/>`).join('')}
      </Function>
      ${document.functions
        .filter((f) => f.type === 'XF000')
        .map((f) => `<Function ID="${f.id}" Type="XF000" Script="${xmlText(f.scripts[0]!.text)}"/>`)
        .join('')}
      <Function ID="SIX_EditRows" Type="XF200" PrimaryTable="${rows}"><Field DataSource="${rows}.ID"/><Field DataSource="${rows}.NOTE"/>${options.reference ? `<Field DataSource="${rows}.REF_ID"/>` : ''}</Function>
      <Function ID="SIX_EditData" Type="XF200" PrimaryTable="${data}"><Field DataSource="${data}.ID"/><Field DataSource="${data}.NOTE"/></Function>
    </System>`;
    const { bundle, sources } = importLegacyFiles({
      name: 'SIX',
      files: [{ name: 'six.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    return applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((entry) => [entry.document.id, entry.tree])),
    );
  })();
  const applied = definition.documents[0]!;
  const dir = mkdtempSync(join(tmpdir(), 'xtea-borrowed-main-list-'));
  const store = new ProjectStore(dir);
  const id = store.create({ name: 'Main list' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, applied.id);
  for (const [functionId, count] of [
    ['SIX_EditData', 2],
    ['SIX_EditRows', options.two ? 2 : 1],
  ] as const)
    for (let n = 1; n <= count; n++)
      store.writeApplicationRecord(id, functionId, 'create', {
        definitionRevision: 1,
        values: {
          ID: String(n),
          NOTE: 'seed ' + n,
          ...(options.reference && functionId === 'SIX_EditRows' ? { REF_ID: '1' } : {}),
        },
      });
  const filename = join(dir, id, 'data.sqlite3');
  const db = openDatabase(filename);
  if (options.overflow) {
    const physicalRows = quoteIdentifier(physicalTable(db, applied.id, rows));
    db.exec(`ALTER TABLE ${physicalRows} ADD COLUMN HUGE TEXT;
      UPDATE ${physicalRows} SET HUGE=CAST(zeroblob(${LIST_SNAPSHOT_MAX_BYTES / 2}) AS TEXT);`);
  }
  const observer = new DatabaseSync(filename, { readOnly: true });
  const session = newRuntimeSession(db, applied, 1);
  bindSession(db, session, applied);
  const physical = quoteIdentifier(physicalTable(db, applied.id, data));
  const snapshot = (sql: DatabaseSync) => ({
    rows: Object.fromEntries(
      sql
        .prepare(`SELECT ID, NOTE FROM ${physical} ORDER BY ID`)
        .all()
        .map(({ ID, NOTE }) => [String(ID), NOTE]),
    ),
    audit: sql
      .prepare(
        'SELECT function_id, operation, before_json, after_json FROM xtea_app_history ORDER BY rowid',
      )
      .all(),
    versions: Object.fromEntries(
      sql
        .prepare(
          'SELECT record_key, token FROM xtea_app_versions WHERE table_id=? ORDER BY record_key',
        )
        .all(data)
        .map(({ record_key, token }) => [String(record_key), token]),
    ),
  });
  const pending = () => snapshot(db);
  const committed = () => snapshot(observer);
  const seed = committed();
  const identity = {
    sessionId: session.id,
    projectId: id,
    definitionId: applied.id,
    definitionRevision: 1,
  };
  let workspace: ReturnType<typeof testApplicationWorkspacePort> | undefined;
  let tx: ApplicationTransactionCoordinator<DatabaseSync> | undefined;
  const images: {
    kind: string;
    before: ReturnType<typeof snapshot>;
    after: ReturnType<typeof snapshot>;
    durable: ReturnType<typeof snapshot>;
  }[] = [];
  const constructs: string[] = [];
  const getCoordinator = () => {
    if (tx) return tx;
    workspace = testApplicationWorkspacePort(db, identity);
    const port = workspace.port;
    const image = <T>(kind: string, work: () => T): T => {
      const before = pending();
      const result = work();
      images.push({ kind, before, after: pending(), durable: committed() });
      return result;
    };
    return (tx = new ApplicationTransactionCoordinator(
      {
        ...port,
        rewind: (use) => image('rewind', () => port.rewind(use)),
        commit: (request) => image('commit', () => port.commit(request)),
        returnBorrow: (use) => image('return', () => port.returnBorrow(use)),
        forceDiscard: (session, discard) =>
          image('discard', () => port.forceDiscard(session, discard)),
      },
      identity,
    ));
  };
  const run = (
    selection: Selection,
    functionId = root,
    authorize: ConstructorParameters<typeof BorrowedXf000Execution>[0]['authorize'] = () => {},
  ) =>
    new BorrowedXf000Execution(
      {
        document: applied,
        coordinator: getCoordinator(),
        selection,
        authorize,
        classifyOperator: (view, doc, request) => {
          const form = request.form;
          if (form.kind === 'replay') throw Error('Unexpected replay constructor');
          constructs.push(form.kind === 'sql' ? form.text : form.operation + ':' + form.tableId);
          return classifyTableOperatorConstruction(view, doc, request);
        },
        sessionNumbers: options.sessionNumbers,
      },
      functionId,
    );
  return {
    store,
    id,
    seed,
    session,
    pending,
    committed,
    images,
    constructs,
    run,
    get coordinator() {
      return getCoordinator();
    },
    get workspace() {
      return workspace!;
    },
    async close() {
      db.close();
      observer.close();
      await store.closeExecutions();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
const returned = (outcome: Awaited<ReturnType<BorrowedXf000Execution['start']>>) => {
  if (outcome.kind !== 'returned')
    throw new Error(
      outcome.kind === 'failed' ? outcome.error.stack : `Unexpected: ${outcome.kind}`,
    );
  return outcome.result.returnMap;
};
const auditChange = (
  op: string,
  id: number,
  before: string | null,
  after: string | null,
  functionId = root,
) => {
  const image = (note: string | null) =>
    JSON.stringify({
      table: data,
      rows: note === null ? [] : [{ ID: String(id), NOTE: note, UPDCOUNTER: '0' }],
    });
  return {
    function_id: functionId,
    operation: 'operator-' + op,
    before_json: image(before),
    after_json: image(after),
  };
};
const assertDiscardedA = (f: ReturnType<typeof fixture>) => {
  const [committed] = f.images.filter(({ kind }) => kind === 'commit');
  const [fault] = f.images.filter(({ kind }) => kind === 'discard');
  const durable = committed!.durable;
  expect(durable.rows).toEqual({ 1: 'seed 1', 2: 'seed 2', 3: 'P' });
  expect(durable.audit.slice(f.seed.audit.length)).toEqual([auditChange('insert', 3, null, 'P')]);
  expect(fault!.before.rows).toEqual({ 1: 'A', 3: 'P' });
  expect(fault!.before.audit.slice(durable.audit.length)).toEqual([
    auditChange('update', 1, 'seed 1', 'A', list),
    auditChange('delete', 2, 'seed 2', null, list),
  ]);
  expect(fault!.before.versions).toEqual({
    ...durable.versions,
    '["1"]': expect.any(String),
    '["2"]': expect.any(String),
  });
  expect(fault!.before.versions['["1"]']).not.toBe(durable.versions['["1"]']);
  expect(fault!.before.versions['["2"]']).not.toBe(durable.versions['["2"]']);
  expect(fault!.after).toEqual(durable);
  expect(f.committed()).toEqual(durable);
  expect(f.pending()).toEqual(durable);
  expect(listSnapshotRetention()).toEqual({ keys: 0, bytes: 0 });
};
const routes = [false, true];

test('borrowed XF000 list rules can call Session numbering callbacks through guest scripts', async () => {
  const calls: unknown[][] = [];
  const f = fixture(false, 'XF100', {
    count: 1,
    br: "session.getNextNumber('PLAIN'); session.setNextNumber('PLAIN',42);",
    sessionNumbers: {
      getNextNumber: (id) => {
        calls.push(['get', id]);
        return 'N0001';
      },
      setNextNumber: (id, value) => {
        calls.push(['set', id, value]);
        return null;
      },
    },
  });
  try {
    const result = await f.run(async () => ({ action: 'close' })).start();
    expect(returned(result)).toMatchObject({ CONTINUED: true, LIST: { RETURN_CODE: '00' } });
    expect(calls).toEqual([
      ['get', 'PLAIN'],
      ['set', 'PLAIN', 42],
    ]);
  } finally {
    await f.close();
  }
});
for (const imported of routes) {
  for (const kind of ['XF100', 'XF110'] as const) {
    test.each([false, true])(
      `${kind}: live child00 and setter, deferred=%s imported=${imported}`,
      async (deferred) => {
        const f = fixture(imported, kind, {
          deferred,
          autoSingle: kind === 'XF100',
          count: 1,
          rootScript: `${prefix}${pendingA}${hold}${capture}
          ${read} instance.returnMap.put('TAIL',note(1)+'/'+note(2));`,
          br: `${read}${trace('BR;')}
          const old=instance.returnMap;
          const absent=instance.createTableOperator('Select','GONE');
          if(absent!==null || old.get('RETURN_CODE')!=='99') throw Error('constructor result/code');
          instance.parmMap.put('AT_NULL',note(1)+'/'+note(2));
          ${update(1, 'B')} instance.commit(); ${add(4, 'C')}
          instance.callFunction('${child}');
          if(instance.returnMap===old || instance.returnMap.get('RETURN_CODE')!=='00') throw Error('child map not adopted');
          instance.returnMap.put('AFTER_CHILD',true);`,
          childScript: `instance.returnMap.put('FROM_CHILD',true); instance.returnMap.put('RETURN_TO','${list}');`,
          ar: `${trace('AR;')} instance.returnMap.put('AFTER_READ',true);`,
        });
        try {
          let visits = 0;
          const run = f.run(async (turn) => {
            visits++;
            if (deferred) {
              expect(turn.page).toBeUndefined();
              expect(f.pending().rows).toEqual({ 1: 'A', 3: 'P' });
              expect(f.committed().rows).toEqual({ 1: 'seed 1', 2: 'seed 2', 3: 'P' });
              return { action: 'search', operationId: 'search', query: { offset: 0 } };
            }
            expect(kind).toBe('XF110');
            expect(turn.page?.records.map((r) => r.key.ID)).toEqual(['1']);
            expect(f.pending().rows).toEqual({ 1: 'B', 3: 'P', 4: 'C' });
            expect(f.committed().rows).toEqual({ 1: 'B', 3: 'P' });
            return { action: 'close' };
          });
          const result = await run.start();
          expect(returned(result)).toMatchObject({
            RETURN_CODE: '00',
            CONTINUED: true,
            TAIL: kind === 'XF100' ? 'B/seed 2' : 'B/missing',
            LIST: {
              RETURN_CODE: '00',
              RETURN_TO: list,
              AT_NULL: kind === 'XF100' ? 'seed 1/seed 2' : 'A/missing',
              FROM_CHILD: true,
              AFTER_CHILD: true,
              AFTER_READ: true,
            },
          });
          expect(visits).toBe(deferred || kind === 'XF110' ? 1 : 0);
          expect(f.session.attributes).toMatchObject({ A: 'live', trace: 'BR;AR;' });
          const durable = f.committed();
          expect(durable.rows).toEqual({
            1: 'B',
            3: 'P',
            ...(kind === 'XF100' ? { 2: 'seed 2' } : {}),
          });
          expect(f.pending().rows).toEqual({ ...durable.rows, 4: 'C' });
          const updates = f.images.filter(({ kind }) => kind === 'commit');
          expect(updates).toHaveLength(2);
          const durablePrefix = updates[0]!.durable;
          expect(durablePrefix.audit.slice(f.seed.audit.length)).toEqual([
            auditChange('insert', 3, null, 'P'),
          ]);
          const suffix = durable.audit.slice(durablePrefix.audit.length);
          expect(suffix).toEqual([
            ...(kind === 'XF110'
              ? [auditChange('update', 1, 'seed 1', 'A'), auditChange('delete', 2, 'seed 2', null)]
              : []),
            auditChange('update', 1, kind === 'XF100' ? 'seed 1' : 'A', 'B', list),
          ]);
          expect(f.pending().audit.slice(durable.audit.length)).toEqual([
            auditChange('insert', 4, null, 'C', list),
          ]);
          const tokens = durable.versions;
          expect(tokens['["1"]']).not.toBe(durablePrefix.versions['["1"]']);
          expect(tokens['["2"]']).toEqual(expect.any(String)); // Delete advances the token, not just the row.
          if (kind === 'XF100') expect(tokens['["2"]']).toBe(durablePrefix.versions['["2"]']);
          else expect(tokens['["2"]']).not.toBe(durablePrefix.versions['["2"]']);
          expect(tokens['["3"]']).toBe(durablePrefix.versions['["3"]']);
          expect(tokens['["4"]']).toBeUndefined();
          expect(f.pending().versions['["4"]']).toBeDefined();
          const rewinds = f.images.filter(({ kind }) => kind === 'rewind');
          expect(rewinds).toHaveLength(kind === 'XF100' ? 1 : 0);
          if (kind === 'XF100') {
            expect(rewinds[0]!.before.rows).toEqual({ 1: 'A', 3: 'P' });
            expect(rewinds[0]!.before.versions['["2"]']).toEqual(expect.any(String));
            expect(rewinds[0]!.before.versions['["2"]']).not.toBe(durablePrefix.versions['["2"]']);
            expect(rewinds[0]!.before.audit.slice(durablePrefix.audit.length)).toEqual([
              auditChange('update', 1, 'seed 1', 'A'),
              auditChange('delete', 2, 'seed 2', null),
            ]);
            expect(rewinds[0]!.after).toEqual(durablePrefix);
            expect(rewinds[0]!.durable).toEqual(durablePrefix);
          }
          const beforeReplay = f.pending();
          expect(await run.start()).toBe(result);
          expect(f.pending()).toEqual(beforeReplay);
          expect(listSnapshotRetention()).toEqual({ keys: 0, bytes: 0 });
        } finally {
          await f.close();
        }
      },
    );

    test.each(['guest', 'generated'] as const)(
      `RV-04 ${kind}: %s-first refer relation is the same instance and result imported=${imported}`,
      async (first) => {
        // Exact native getSelectSQL() text, not a lowered SQLite query.
        const sql = `select NOTE from ${data} where ID=1`;
        const lookup = `instance.getReferOperator(${JSON.stringify(sql)})`;
        const f = fixture(imported, kind, {
          reference: true,
          rootScript: `${prefix}${hold}${capture}`,
          br:
            first === 'guest'
              ? `const original=${lookup}; instance.setVariant('op',original);
          if(!original.next() || original.next()) throw Error('Expected exactly one refer row');
          ${update(1, 'A')}`
              : undefined,
          refer: `if(D_NOTE.value!=='seed 1') throw Error('The shared relation was reread');
          ${
            first === 'guest'
              ? `const original=instance.getVariant('op');
            if(original.getValueOf('NOTE')!=='seed 1') throw Error('Generated next did not reset and advance');`
              : update(1, 'A')
          }
          const cached=${lookup};
          ${first === 'guest' ? "if(cached!==original) throw Error('Lost operator identity');" : ''}
          if(!cached.next() || cached.getValueOf('NOTE')!=='seed 1') throw Error('Authored cache hit lost relation');
          const fresh=instance.createTableOperator(${JSON.stringify(sql)});
          if(fresh===cached || !fresh.next() || fresh.getValueOf('NOTE')!=='A') throw Error('Independent operator reused the cache');
          instance.returnMap.put('CACHED','seed 1');`,
          ar: trace('AR;'),
        });
        try {
          const outcome = await f
            .run(async ({ page }) => {
              expect(page?.records[0]?.values['D.NOTE']).toBe('seed 1');
              expect(f.pending().rows[1]).toBe('A');
              expect(f.committed().rows[1]).toBe('seed 1');
              return { action: 'close' };
            })
            .start();
          expect(returned(outcome)).toMatchObject({ LIST: { CACHED: 'seed 1' }, CONTINUED: true });
          expect(f.session.attributes.trace).toBe('AR;');
          expect(f.constructs.filter((entry) => entry === sql)).toEqual([sql, sql]);
          expect(f.pending().audit.slice(f.seed.audit.length)).toEqual([
            auditChange('insert', 3, null, 'P'),
            auditChange('update', 1, 'seed 1', 'A', list),
          ]);
          expect(f.workspace.commits).toHaveLength(kind === 'XF100' ? 2 : 1);
        } finally {
          await f.close();
        }
      },
    );

    test(`${kind}: null is cached, later generated reference scan is a native catch imported=${imported}`, async () => {
      const sql = `SELECT NOTE FROM ${data} WHERE ID=1`;
      const miss = 'SELECT ID FROM GONE';
      const f = fixture(imported, kind, {
        reference: true,
        rootScript: `${prefix}${hold}${capture}`,
        br: `${trace('BR;')}
          const first=instance.getReferOperator('${sql}');
          if(!first.next() || first.getValueOf('NOTE')!=='seed 1') throw Error('refer miss fetch');
          ${update(1, 'A')}
          const hit=instance.getReferOperator('${sql}');
          if(hit!==first || !hit.next() || hit.getValueOf('NOTE')!=='seed 1') throw Error('no cached reset');
          const absent=instance.getReferOperator('${miss}');
          if(absent!==null) throw Error('expected null');
          const r=instance.returnMap; r.put('NULL_RETURNED',true);
          ${update(1, 'B')}
          try { instance.getReferOperator('${sql}'); throw Error('did not throw'); }
          catch(e){ if(!String(e).includes('null cached operator')) throw e; }
          // The hit reset precedes the later null dereference in the same scan.
          if(!hit.next()) throw Error('not reset before null scan');
          ${trace('AFTER;')}`,
        ar: trace('UNREACHED;'),
      });
      try {
        const outcome = await f
          .run(async () => {
            throw Error('No page after refer failure');
          })
          .start();
        expect(returned(outcome)).toMatchObject({
          CONTINUED: true,
          LIST: { RETURN_CODE: '99', NULL_RETURNED: true },
        });
        expect(f.constructs.filter((text) => text === sql || text === miss)).toEqual([sql, miss]);
        expect(outcome.diagnostics).toHaveLength(2);
        expect(outcome.diagnostics[1]).toContain('null cached operator');
        expect(f.session.attributes.trace).toBe('BR;AFTER;');
        expect(f.pending()).toEqual(f.committed());
        expect(f.pending().rows).toEqual({ 1: 'seed 1', 2: 'seed 2', 3: 'P' });
        const rewinds = f.images.filter(({ kind }) => kind === 'rewind');
        expect(rewinds).toHaveLength(kind === 'XF100' ? 3 : 1);
        expect(rewinds.at(kind === 'XF100' ? 1 : 0)!.before.rows[1]).toBe('B');
        expect(
          rewinds.every(({ after, durable }) => JSON.stringify(after) === JSON.stringify(durable)),
        ).toBe(true);
      } finally {
        await f.close();
      }
    });
  }

  test(`RV-04 a different bound reference predicate cannot borrow a raw cache entry imported=${imported}`, async () => {
    const raw = `select NOTE from ${data} where ID=1`;
    const f = fixture(imported, 'XF110', {
      reference: true,
      referenceWhere: "NOTE = 'seed 1'",
      br: `const op=instance.getReferOperator(${JSON.stringify(raw)}); if(!op.next()) throw Error('Expected raw hit');
        ${update(1, 'A')}`,
      refer: `throw Error('A different bound query consumed a raw cache entry');`,
    });
    try {
      const result = await f
        .run(async ({ page }) => {
          expect(page?.records[0]?.values['D.NOTE']).toBeNull();
          return { action: 'close' };
        })
        .start();
      expect(returned(result)).toMatchObject({ LIST: { RETURN_CODE: '21' }, CONTINUED: true });
      expect(f.constructs).toEqual([raw, 'Update:' + data, 'Select:' + data]);
      expect(f.pending().audit.slice(f.seed.audit.length)).toEqual([
        auditChange('update', 1, 'seed 1', 'A', list),
      ]);
      expect(f.committed()).toEqual(f.seed);
    } finally {
      await f.close();
    }
  });

  test(`RV-01 XF110: read-more while hidden, child00 in block two permits first show imported=${imported}`, async () => {
    const f = fixture(imported, 'XF110', {
      two: true,
      count: 1,
      rootScript: `${prefix}${pendingA}${hold}${capture}`,
      ar: `if(String(${rows}_ID.value)==='1') {
        ${trace('hide;')} instance.setErrorAndCloseFunction();
        if(instance.returnMap.get('RETURN_CODE')!=='99') throw Error('Map99 not installed');
      } else {
        ${trace('child;')}
        if(instance.returnMap.get('RETURN_CODE')!=='99') throw Error('Map changed between blocks');
        instance.callFunction('${child}'); ${update(1, 'B')}
        instance.returnMap.put('TAIL',true);
      }`,
    });
    try {
      let visits = 0;
      const outcome = await f
        .run(async (turn) => {
          expect(turn.selectable).toEqual([]);
          if (++visits === 1) {
            expect(turn.phase).toBe('initial-read-more');
            expect(turn.page).toMatchObject({ hasMore: true, readCount: 1 });
            expect(f.session.attributes.trace).toBe('hide;');
            expect(f.pending().rows).toEqual({ 1: 'A', 3: 'P' });
            expect(f.committed()).toEqual(f.images[0]!.durable);
            return { action: 'search', operationId: 'next', query: { offset: 1, more: true } };
          }
          expect(turn.phase).toBe('main');
          expect(turn.page?.records.map((row) => row.key.ID)).toEqual(['1', '2']);
          expect(f.session.attributes.trace).toBe('hide;child;');
          return { action: 'close' };
        })
        .start();
      expect(visits).toBe(2);
      expect(returned(outcome)).toMatchObject({
        LIST: { RETURN_CODE: '00', FROM_CHILD: true, TAIL: true },
        CONTINUED: true,
      });
      const durable = f.images[0]!.durable;
      expect(f.committed()).toEqual(durable);
      expect(f.pending().rows).toEqual({ 1: 'B', 3: 'P' });
      expect(f.pending().audit.slice(durable.audit.length)).toEqual([
        auditChange('update', 1, 'seed 1', 'A'),
        auditChange('delete', 2, 'seed 2', null),
        auditChange('update', 1, 'A', 'B', list),
      ]);
      expect(f.pending().versions['["2"]']).not.toBe(durable.versions['["2"]']);
      expect(f.workspace.calls).not.toContain('rewind');
      expect(outcome.receipts).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  test.each(['presentation', 'authorization', 'expired'] as const)(
    `RV-02 XF100: %s fault discards only the live parked turn imported=${imported}`,
    async (failure) => {
      const f = fixture(imported, 'XF100', {
        rootScript: `${prefix}${hold}${capture}`,
        childScript: `${read} instance.returnMap.put('AFTER_FAULT',note(1)+'/'+note(2)); instance.commit();`,
        br: `${pendingA}${trace('before-wait;')}`,
      });
      try {
        let revoked = false;
        const run = f.run(
          async ({ page }) => {
            expect(page?.records).toHaveLength(1);
            expect(f.pending().rows).toEqual({ 1: 'A', 3: 'P' });
            expect(f.committed()).toEqual(f.images[0]!.durable);
            if (failure === 'expired')
              expect(f.coordinator.forceDiscard('expiry').kind).toBe('discarded');
            if (failure !== 'authorization') throw Error('Presentation failed');
            revoked = true;
            return { action: 'close' };
          },
          root,
          (phase, id) => {
            if (revoked && phase === 'dispatch' && id === list)
              throw Error('List permission revoked');
          },
        );
        const result = await run.start();
        expect(result.kind).toBe('failed');
        if (result.kind !== 'failed') throw Error('Expected failed wait');
        expect(result.error.message).toBe(
          failure === 'authorization' ? 'List permission revoked' : 'Presentation failed',
        );
        expect(result.receipts).toHaveLength(1);
        expect(f.workspace.calls).toEqual(
          failure === 'expired'
            ? ['commit', 'rebase', 'wait', 'discard']
            : ['commit', 'rebase', 'wait', 'resume', 'discard'],
        );
        expect(f.session.attributes).toMatchObject({ A: 'live', trace: 'before-wait;' });
        assertDiscardedA(f);
        if (failure !== 'expired') {
          const next = await f
            .run(async () => {
              throw Error('Unexpected new list');
            }, child)
            .start();
          expect(returned(next)).toHaveProperty('AFTER_FAULT', 'seed 1/seed 2');
          expect(next.receipts[0]?.auditRows).toBe(0);
          expect(f.committed()).toEqual(f.images[0]!.durable);
        }
      } finally {
        await f.close();
      }
    },
  );

  test.each([0, 1])(
    `RV-05 XF100: a full image or block limit is terminal (count=%s) imported=${imported}`,
    async (count) => {
      const f = fixture(imported, 'XF100', {
        deferred: true,
        count,
        overflow: true,
        rootScript: `${prefix}${hold}${capture}`,
        queryBr: `${pendingA}${trace('query;')}`,
      });
      try {
        let visits = 0;
        const run = f.run(async ({ page }) => {
          if (++visits === 1) {
            expect(page).toBeUndefined();
            return { action: 'search', operationId: 'overflow', query: { offset: 0 } };
          }
          return { action: 'close' }; // would publish A if the refusal were a correctable 422
        });
        const result = await run.start();
        expect(visits).toBe(1);
        expect(result.kind).toBe('failed');
        if (result.kind !== 'failed') throw Error('Expected terminal read image refusal');
        expect(result.error.message).toContain('一覧の読取行の保持上限');
        expect(result.receipts).toHaveLength(1);
        expect(f.session.attributes.trace).toBe('query;');
        assertDiscardedA(f);
        const calls = [...f.workspace.calls];
        expect(await run.start()).toBe(result);
        expect(f.workspace.calls).toEqual(calls);
        expect(calls).toEqual(['commit', 'rebase', 'wait', 'resume', 'discard']);
      } finally {
        await f.close();
      }
    },
  );

  test(`healthy idle/read-more and generated reference cache; stale block cannot be reused imported=${imported}`, async () => {
    const f = fixture(imported, 'XF110', {
      count: 1,
      two: true,
      reference: true,
      // Both source rows point to the same reference after BR().
      br: trace('BR;'),
      refer: `instance.returnMap.put('REF'+String(${rows}_ID.value),D_NOTE.value); ${update(1, 'A')} ${trace('REF;')}`,
    });
    try {
      const run = f.run(async ({ page, diagnostic, phase }) => {
        const index = f.workspace.turns.filter((turn) => turn === 'wait').length;
        if (index === 1) {
          expect(phase).toBe('initial-read-more');
          expect(page?.records[0]?.values['D.NOTE']).toBe('seed 1');
          expect(f.pending().rows[1]).toBe('A');
          expect(f.committed()).toEqual(f.seed);
          return { action: 'search', operationId: 'stale', query: { offset: 0, more: true } };
        }
        if (index === 2) {
          expect(diagnostic).toContain('再検索');
          expect(f.session.attributes.trace).toBe('BR;REF;');
          return { action: 'search', operationId: 'read-more', query: { offset: 1, more: true } };
        }
        if (index === 3) {
          expect(phase).toBe('main');
          expect(page?.records.map((r) => r.key.ID)).toEqual(['1', '2']);
          expect(page?.records.map((r) => r.values['D.NOTE'])).toEqual(['seed 1', 'seed 1']);
          expect(page?.hasMore).toBe(false);
          expect(f.session.attributes.trace).toBe('BR;REF;BR;REF;');
          return { action: 'search', operationId: 'read-more', query: { offset: 1, more: true } };
        }
        expect(index).toBe(4);
        expect(f.session.attributes.trace).toBe('BR;REF;BR;REF;');
        return { action: 'close' };
      });
      expect(returned(await run.start())).toMatchObject({ LIST: { RETURN_CODE: '21' } });
      expect(f.workspace.commits).toEqual([]);
      expect(f.pending().rows[1]).toBe('A');
      expect(f.pending().audit.slice(f.seed.audit.length)).toEqual([
        auditChange('update', 1, 'seed 1', 'A', list),
        auditChange('update', 1, 'A', 'A', list),
      ]);
      const native = `select NOTE from ${data} where ID=1`;
      expect(f.constructs.filter((item) => item === native)).toEqual([native]);
      expect(f.committed()).toEqual(f.seed);
    } finally {
      await f.close();
    }
  });

  test(`a direct setter finishes the frozen cursor, not a new query of the replacement epoch imported=${imported}`, async () => {
    const f = fixture(imported, 'XF100', {
      rootScript: `${prefix}${add(2, 'old cursor', rows)}${hold}${capture}`,
      ar: `const id=String(${rows}_ID.value);
        const ids=instance.returnMap.get('IDS') || '';
        instance.returnMap.put('IDS',ids+id);
        if(id==='1') {
          instance.setErrorAndCloseFunction();
          if(instance.returnMap.get('RETURN_CODE')!=='99') throw Error('setter did not update Map');
          const op=instance.createTableOperator('Select','${rows}');op.addKeyValue('ID',2);
          instance.returnMap.put('HAS_OLD_ROW',op.next());
          ${update(1, 'B')}
        } else instance.returnMap.put('OLD_CURSOR_VALUE',${rows}_NOTE.value);`,
    });
    try {
      const outcome = await f
        .run(async () => {
          throw Error('No page on native close');
        })
        .start();
      expect(returned(outcome)).toMatchObject({
        LIST: { RETURN_CODE: '99', IDS: '12', HAS_OLD_ROW: false, OLD_CURSOR_VALUE: 'old cursor' },
      });
      const [commit, rewind] = f.images;
      expect([commit?.kind, rewind?.kind]).toEqual(['commit', 'rewind']);
      expect(rewind?.before.audit.at(-1)?.after_json).toContain('old cursor');
      expect(rewind?.after).toEqual(commit?.durable);
      expect(f.committed()).toEqual(commit?.durable);
      expect(f.pending().audit.slice(f.committed().audit.length)).toEqual([
        auditChange('update', 1, 'seed 1', 'B', list),
      ]);
      expect(f.workspace.calls.filter((call) => call === 'commit' || call === 'rewind')).toEqual([
        'commit',
        'rewind',
      ]);
      expect(listSnapshotRetention()).toEqual({ keys: 0, bytes: 0 });
    } finally {
      await f.close();
    }
  });

  test(`explicit commit conflict stays inside the read rule until checkpoint-only retry imported=${imported}`, async () => {
    const f = fixture(imported, 'XF100', {
      autoSingle: true,
      br: `${update(1, 'A')} ${trace('before;')}
        try { instance.commit(); ${trace('after;')} }
        catch(e) { ${trace('caught;')} }
        finally { ${trace('finally;')} }
        instance.setErrorAndCloseFunction(); ${add(4, 'B')}`,
    });
    try {
      const run = f.run(async () => {
        throw Error('No selection while committing or after close');
      });
      f.workspace.conflicts.remaining = 1;
      const blocked = await run.start();
      expect(blocked.kind).toBe('merge-conflict');
      if (blocked.kind !== 'merge-conflict') throw Error('Expected checkpoint conflict');
      expect(blocked.receipts).toEqual([]);
      expect(f.session.attributes.trace).toBe('before;');
      expect(f.pending().audit.slice(f.seed.audit.length)).toEqual([
        auditChange('update', 1, 'seed 1', 'A', list),
      ]);
      expect(f.committed()).toEqual(f.seed);
      expect(await run.start()).toBe(blocked);
      expect(f.workspace.calls.filter((call) => call === 'commit' || call === 'rewind')).toEqual([
        'commit',
      ]);
      const resumed = await run.retryCheckpoint('retry', blocked.conflict);
      expect(returned(resumed)).toMatchObject({ CONTINUED: true, LIST: { RETURN_CODE: '99' } });
      expect(resumed.receipts).toHaveLength(1);
      expect(f.session.attributes.trace).toBe('before;after;finally;');
      expect(f.committed().audit.slice(f.seed.audit.length)).toEqual([
        auditChange('update', 1, 'seed 1', 'A', list),
      ]);
      expect(f.pending().audit.slice(f.committed().audit.length)).toEqual([
        auditChange('insert', 4, null, 'B', list),
      ]);
      expect(await run.retryCheckpoint('retry', blocked.conflict)).toBe(resumed);
      expect(f.workspace.calls.filter((call) => call === 'commit' || call === 'rewind')).toEqual([
        'commit',
        'commit',
        'rewind',
      ]);
    } finally {
      await f.close();
    }
  });

  test(`swallowed terminal constructor refusal cannot checkpoint or take a native helper imported=${imported}`, async () => {
    const f = fixture(imported, 'XF110', {
      rootScript: `${prefix}${pendingA}${hold}${capture}`,
      br: `try { instance.createTableOperator("SELECT X'01'||X'02' FROM ${data}"); } catch(e) {}
        try { instance.commit(); } catch(e) {}`,
    });
    try {
      const outcome = await f
        .run(async () => {
          throw Error('No presentation after terminal refusal');
        })
        .start();
      expect(outcome.kind).toBe('failed');
      if (outcome.kind !== 'failed') throw Error('Expected terminal refusal');
      expect(outcome.error.message).toContain('D16');
      expect(outcome.diagnostics).toEqual([]);
      expect(outcome.receipts).toHaveLength(1);
      expect(
        f.workspace.calls.filter(
          (call) => call === 'commit' || call === 'rewind' || call === 'discard',
        ),
      ).toEqual(['commit', 'discard']);
      expect(f.pending()).toEqual(f.committed());
      expect(f.pending().rows).toEqual({ 1: 'seed 1', 2: 'seed 2', 3: 'P' });
      expect(f.pending().audit.slice(f.seed.audit.length)).toEqual([
        auditChange('insert', 3, null, 'P'),
      ]);
    } finally {
      await f.close();
    }
  });

  test(`an in-flight one-row read is not auto-selected on close; matched public search stays unchanged imported=${imported}`, async () => {
    const f = fixture(imported, 'XF100', {
      autoSingle: true,
      deferred: true,
      br: `const op=instance.createTableOperator('Select','GONE');
        instance.returnMap.put('NULL',op===null);
        ${trace('BR;')}`,
    });
    try {
      // Same definition and search through the public, synchronous selection path.
      const state = await f.store.startExecution(
        f.id,
        list,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
      expect(state.pending?.dialog.kind).toBe('selection');
      const page = f.store.queryExecution(
        f.id,
        state.id,
        state.pending!.stepId,
        { offset: 0 },
        'owner',
      );
      expect(page.records.map((r) => r.key.ID)).toEqual(['1']);
      const legacy = await f.store.awaitExecutionState(f.id, state.id, 'owner');
      expect(legacy.result).toMatchObject({ RETURN_CODE: '00', NULL: false, ID: '1' });
      let visits = 0;
      const native = f.run(async () => {
        expect(++visits).toBe(1);
        return { action: 'search', operationId: 'search', query: { offset: 0 } };
      }, list);
      expect(returned(await native.start())).toMatchObject({ RETURN_CODE: '99', NULL: true });
      expect(visits).toBe(1); // in-flight one-row page never publishes or triggers the auto reply
      expect(f.workspace.commits).toEqual([]);
    } finally {
      await f.close();
    }
  });

  test(`RV-03 same-condition new search replaces the stale selection and may auto-select imported=${imported}`, async () => {
    const f = fixture(imported, 'XF100', {
      autoSingle: true,
      ar: `if(instance.getVariant('wrote')!=='yes') {
        ${update(1, 'changed', rows)} instance.setVariant('wrote','yes');
      } ${trace('AR;')}`,
    });
    try {
      let visits = 0;
      const native = f.run(async ({ selectable, page, diagnostic }) => {
        visits++;
        expect(page?.records).toHaveLength(1);
        expect(selectable).toEqual([]);
        if (visits === 1) {
          const row = page!.records[0]!;
          return { action: 'select', key: row.key, revision: row.revision };
        }
        expect(visits).toBe(2);
        expect(diagnostic).toContain('再検索');
        expect(f.session.attributes.trace).toBe('AR;');
        return { action: 'search', operationId: 'requery', query: { offset: 0 } };
      }, list);
      const outcome = await native.start();
      expect(returned(outcome)).toHaveProperty('ID', '1');
      expect(await native.start()).toBe(outcome);
      expect(visits).toBe(2);
      expect(f.workspace.commits).toHaveLength(1); // actual native XF100 row close
      expect(f.session.attributes.trace).toBe('AR;AR;');
    } finally {
      await f.close();
    }
  });
}
