import { e2eDataRoot } from './support/data-root';
import { test, expect } from './support/runtime-test';
import { multiRowFixture } from '../fixtures/multi-row';
import { executionFixture } from '../fixtures/execution';
import { settled, startAndSettle } from './support/settle';
import {
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
  type ExecutionState,
} from '@xtea/model';
import { borrowedIds, borrowedXf000Fixture, updateBorrowed } from '../fixtures/owner-close-xf000';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const refusedQueryCases = [
  "ATTACH DATABASE ':memory:' AS other",
  'PRAGMA writable_schema=ON',
] as const;
const refusedOperatorProbe = `
  var rejectedOp, factoryCaught=false, factoryNull=false, derefCaught=false;
  try { rejectedOp=instance.createTableOperator(refusedQuery); factoryNull=rejectedOp===null; }
  catch(e) { factoryCaught=true; }
  if(!factoryCaught) try { rejectedOp.execute(); } catch(e) { derefCaught=true; }
  instance.parmMap.put('FACTORY_CAUGHT',factoryCaught);
  instance.parmMap.put('FACTORY_NULL',factoryNull);
  instance.parmMap.put('DEREF_CAUGHT',derefCaught);
`;

test('generated and raw script operators read a bound WAL snapshot and enforce isolation in a retained browser workflow', async ({
  page,
}) => {
  const temporary = mkdtempSync(join(tmpdir(), 'xtea-operator-subdb-'));
  const source = join(temporary, 'source.sqlite');
  const writer = new DatabaseSync(source);
  try {
    writer.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE records(id INTEGER PRIMARY KEY, name TEXT, secret TEXT); INSERT INTO records VALUES (7,'remote row','hidden'); CREATE TABLE details(id INTEGER PRIMARY KEY, label TEXT); INSERT INTO details VALUES (7,'detail row'); CREATE VIEW summary_rows AS SELECT id,label FROM details",
    );
    const f = multiRowFixture('AttachedScript', 4);
    f.document.editorSystem = {
      format: 1,
      subDBs: [{ id: 'REMOTE', attributes: { ID: 'REMOTE', Name: 'jdbc:postgresql://old' } }],
      printFonts: [],
    };
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Attached script' } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: 0, definition: f.definition },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 1, documentId: f.document.id },
        })
      ).ok(),
    ).toBe(true);
    execFileSync(
      process.execPath,
      [
        '--no-warnings',
        resolve('node_modules/tsx/dist/cli.mjs'),
        resolve('tools/subdb.ts'),
        'bind',
        project.id,
        'REMOTE',
        source,
        '--document',
        f.document.id,
      ],
      {
        env: { ...process.env, XTEA_DATA_DIR: e2eDataRoot() },
        encoding: 'utf8',
      },
    );
    // Construct a pre-I04 applied metadata shape without enabling the still-pending migration router.
    const db = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    try {
      const row = db
        .prepare('SELECT definition FROM xtea_definition_versions WHERE revision=1')
        .get()!;
      const definition = JSON.parse(String(row.definition)) as ApplicationDefinition;
      const doc = definition.documents.find((item) => item.id === f.document.id)!;
      const remote = newTable('RemoteRecords', 'Remote');
      remote.attributes = { DB: 'REMOTE', ModuleID: 'records' };
      remote.fields = [
        { ...newField('id', 'id'), type: 'INTEGER', size: 8, nullable: false },
        { ...newField('name', 'name'), size: 30 },
      ];
      remote.keys = [{ type: 'PK', fields: ['id'] }];
      const detail = newTable('RemoteMore', 'Remote detail');
      detail.attributes = { DB: 'REMOTE', ModuleID: 'details' };
      detail.fields = [
        { ...newField('id', 'id'), type: 'INTEGER', size: 8, nullable: false },
        { ...newField('label', 'label'), size: 30 },
      ];
      detail.keys = [{ type: 'PK', fields: ['id'] }];
      const view = structuredClone(detail);
      view.id = 'RemoteView';
      view.attributes = { DB: 'REMOTE', ModuleID: 'summary_rows' };
      doc.tables.push(remote, detail, view);
      const root = doc.functions.find((item) => item.id === f.root.id)!;
      // Terminal SQL refusals belong to their own execution; a successful
      // workflow must not proceed after catching an unresolved operand.
      for (const [suffix, sql] of [
        [
          'Projection',
          "instance.createTableOperator('SELECT secret FROM RemoteRecords').execute();",
        ],
        [
          'Predicate',
          "var op=instance.createTableOperator('Select','RemoteRecords');op.addWhere('secret IS NOT NULL');op.execute();",
        ],
      ] as const) {
        const rejected = structuredClone(root);
        rejected.id += suffix;
        rejected.name = 'Unresolved ' + suffix;
        rejected.scripts[0]!.text = `try { ${sql} } catch(e) {} try {instance.commit();} catch(e) {}`;
        doc.functions.push(rejected);
      }
      for (const [suffix, sql] of [
        [
          'WrongDbBeforeTyping',
          `const op=instance.createTableOperator('Select','RemoteRecords');
          op.setSqlText("UPDATE ${f.table.id} SET LABEL='one', LABEL='two' WHERE ID=7"); op.execute();`,
        ],
        [
          'DeniedColumnBeforeTyping',
          `instance.createTableOperator('SELECT secret AS HIDDEN, ROW_NUMBER() OVER (ORDER BY id) AS N FROM RemoteRecords').execute();`,
        ],
      ] as const) {
        const rejected = structuredClone(root);
        rejected.id += suffix;
        rejected.name = suffix;
        rejected.scripts[0]!.text = `try { ${sql} } catch(e) {} try {instance.commit();} catch(e) {}`;
        doc.functions.push(rejected);
      }
      root.scripts[0]!.text = root.scripts[0]!.text.replace(
        "instance.parmMap.put('CONTEXT','keep');",
        `var refusedQuery=instance.parmMap.get('REFUSED_QUERY');
         if(refusedQuery){
           ${refusedOperatorProbe}
           if(!factoryCaught && !derefCaught) throw Error('unsafe SQL allowed');
           instance.commit();
         }
         var remote=instance.createTableOperator('Select','RemoteRecords');
         if(remote.execute()!==1 || !remote.next() || remote.getValueOf('name')!=='remote row') throw Error('wrong database');
         var count=instance.createTableOperator('Count','RemoteRecords');count.addWhere("RemoteRecords.id IN (SELECT id FROM RemoteMore WHERE label='detail row')");if(count.execute()!==1) throw Error('wrong count');
         var view=instance.createTableOperator('Select','RemoteView');view.addWhere('id=7');if(!view.next() || view.getValueOf('label')!=='detail row')throw Error('wrong view');
         var raw=instance.createTableOperator('SELECT a.id AS rowid,b.label AS description FROM RemoteRecords a JOIN RemoteMore b ON a.id=b.id');
         if(!raw.next() || raw.getValueOf('description')!=='detail row') throw Error('wrong raw SQL');
         var literal=instance.createTableOperator("SELECT 'FROM ${f.table.id}' AS LABEL FROM RemoteRecords");
         if(literal.execute()!==1 || !literal.next() || literal.getValueOf('LABEL')!=='FROM ${f.table.id}') throw Error('literal selected the wrong DB');
         var cross=false;try {instance.createTableOperator('SELECT a.id FROM RemoteRecords a JOIN ${f.table.id} b ON a.id=b.ID').execute();} catch(e) {cross=String(e).includes('異なるDB');}
         if(!cross) throw Error('cross-DB SQL allowed');
         var denied=false;try {instance.createTableOperator('Update','RemoteRecords').execute();} catch(e) {denied=String(e).includes('REMOTE');}
         if(!denied) throw Error('sub-DB write allowed');
         instance.parmMap.put('CONTEXT','keep');`,
      );
      db.exec(
        "CREATE TABLE records(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO records VALUES(7,'main copy')",
      );
      db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
        JSON.stringify(definition),
      );
    } finally {
      db.close();
    }
    await page.goto(`/#/projects/${project.id}/run`);
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    await expect(
      page.getByRole('dialog', { name: f.selection.name }).getByRole('cell', { name: 'row4' }),
    ).toBeVisible();
    await page
      .getByRole('dialog', { name: f.selection.name })
      .getByRole('button', { name: '閉じて戻る', exact: true })
      .click();
    await expect(page.getByRole('status')).toContainText('行を返信せずに戻りました。');
    await settled(page);
    // Until stage 12 the shipped constructor still throws *before* dereference.
    // Both that branch and the native-null branch reach a later selection.
    const startRefused = async (sql: string) => {
      const response = await page.request.post(base + '/execute/' + f.root.id + '/start', {
        data: {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: { REFUSED_QUERY: sql },
        },
      });
      expect(response.ok()).toBe(true);
      const waiting = (await response.json()) as ExecutionState;
      expect(waiting).toMatchObject({
        status: 'waiting',
        pending: { dialog: { kind: 'selection' } },
      });
      return waiting;
    };
    for (const sql of refusedQueryCases) {
      const waiting = await startRefused(sql);
      const reply = await page.request.post(base + '/execute/runs/' + waiting.id + '/reply', {
        data: { stepId: waiting.pending!.stepId, cancel: true, values: {} },
      });
      expect(reply.ok(), await reply.text()).toBe(true);
      expect(await reply.json()).toMatchObject({
        status: 'completed',
        result: { FACTORY_CAUGHT: true, FACTORY_NULL: false, DEREF_CAUGHT: false },
      });
    }
    const selected = await startRefused(refusedQueryCases[0]);
    const url = base + '/execute/runs/' + selected.id;
    const searched = await page.request.post(url + '/reply', {
      data: { stepId: selected.pending!.stepId, action: 'selectionQuery', query: {}, values: {} },
    });
    expect(searched.ok(), await searched.text()).toBe(true);
    const offered = (await searched.json()) as ExecutionState;
    const dialog = offered.pending!.dialog;
    if (dialog.kind !== 'selection') throw Error('Expected a live selection');
    const { key, revision } = dialog.page!.records[0]!;
    const reply = await page.request.post(url + '/reply', {
      data: {
        stepId: offered.pending!.stepId,
        action: 'returnRows',
        selections: [{ key, revision }],
        values: {},
      },
    });
    expect(reply.ok(), await reply.text()).toBe(true);
    expect(await reply.json()).toMatchObject({
      status: 'completed',
      result: {
        RETURN_CODE: '10',
        FACTORY_CAUGHT: true,
        FACTORY_NULL: false,
        DEREF_CAUGHT: false,
        RETURN_MESSAGE: '選択した行: 1',
      },
    });
    for (const [suffix, reason] of [
      ['Projection', '列型を解決できません'],
      ['Predicate', '列型を解決できません'],
      ['WrongDbBeforeTyping', '構築時のDBと更新対象DBが一致しません'],
      ['DeniedColumnBeforeTyping', '定義外の物理項目'],
    ] as const) {
      const response = await page.request.post(base + '/execute/' + f.root.id + suffix + '/start', {
        data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      });
      expect(response.ok()).toBe(true);
      const refused = await response.json();
      expect(refused).toMatchObject({ status: 'failed', commits: 0 });
      expect(refused.error).toContain(reason);
      expect(refused.logs).toEqual([]);
      expect(refused.result).toBeUndefined();
    }
    const checked = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'), {
      readOnly: true,
      timeout: 5000,
    });
    try {
      expect(checked.prepare('SELECT name FROM records').get()!.name).toBe('main copy');
    } finally {
      checked.close();
    }
  } finally {
    writer.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('private owner-close oracle: native null, caught dereference, and sticky XF000 99 after selection return', async () => {
  const f = borrowedXf000Fixture(
    'authored',
    `
    const refusedQuery=instance.parmMap.get('REFUSED_QUERY');
    ${updateBorrowed(1, 'pending before null')}
    ${refusedOperatorProbe}
    instance.callFunction('${borrowedIds.child}');
    instance.returnMap.put('SELECTION_CODE',instance.returnMap.get('RETURN_CODE'));
    ${updateBorrowed(2, 'pending after selection')}
  `,
    `instance.returnMap.put('RETURN_CODE','10');instance.returnMap.put('RETURN_TO','${borrowedIds.root}');instance.returnMap.put('SELECTED','1');`,
    '',
    'XF100',
  );
  try {
    for (const sql of refusedQueryCases) {
      // The injected XF100 fixture is the successful child return boundary only.
      // The public case above still exercises the actual selection and reply UI route.
      const done = await f.run(undefined, borrowedIds.root, { REFUSED_QUERY: sql }).start();
      expect(done).toMatchObject({
        kind: 'returned',
        result: {
          returnMap: {
            RETURN_CODE: '99',
            FACTORY_CAUGHT: false,
            FACTORY_NULL: true,
            DEREF_CAUGHT: true,
            SELECTION_CODE: '10',
            SELECTED: '1',
          },
        },
      });
      expect(f.pending()).toEqual(f.seed);
      expect(f.committed()).toEqual(f.seed);
    }
    expect(f.workspace.calls).toEqual(['rewind', 'rewind', 'rewind', 'rewind']);
  } finally {
    await f.close();
  }
});

test('public TableOperator continues after raw and replay rejections across start and reply', async ({
  page,
}) => {
  const f = executionFixture('StatementReply');
  f.table.fields.push({ ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 12, scale: 2 });
  const other = newTable('OtherRows', 'Different constructor target');
  other.fields = structuredClone(f.table.fields);
  other.keys = structuredClone(f.table.keys);
  f.document.tables.push(other);
  f.root.scripts[0]!.text = `
    const t='${f.table.id}';
    const partial=session.createTableOperator('INSERT INTO '+t+' (ID,"COUNT") VALUES (2,20),(1,21)');
    const first=partial.execute();
    const dialog=session.getOptionDialog(); dialog.addOption('Commit'); dialog.request('Continue after rejection');
    const replay=instance.createTableOperator('Insert',t);
    replay.setValueOf('ID',1); replay.setValueOf('COUNT',99); replay.setSqlText(replay.getSqlText());
    const bad=instance.createTableOperator('SELECT ROW_NUMBER() OVER (ORDER BY ID) FROM '+t);
    instance.returnMap.put('RESULTS',[first, replay.execute(), bad.execute()]);
    const cast=instance.createTableOperator('SELECT CAST(AMOUNT AS REAL) AS R FROM '+t+' WHERE ID=1');
    const n=cast.execute();
    instance.returnMap.put('REAL',[n, cast.next(), Number(cast.getValueOf('R'))]);
    const withRead=session.createTableOperator('WITH Q(V) AS (SELECT ID FROM '+t+') SELECT V FROM Q WHERE V=1');
    instance.returnMap.put('WITH_COUNT',withRead.execute());
    const replacement=instance.createTableOperator('Update','${other.id}');
    replacement.addKeyValue('MISSING',99);
    replacement.setSqlText('DELETE FROM '+t+' WHERE ID=9');
    instance.returnMap.put('DELETED',replacement.execute());
    instance.commit();
  `;
  f.table.scripts.push({
    id: 'statementNotice',
    name: 'statementNotice',
    phase: '',
    event: 'BR',
    attributes: {},
    text: `const op=session.createTableOperator('SELECT ROW_NUMBER() OVER (ORDER BY ID) FROM ${f.table.id}');
      if(op.execute()!==-1) throw Error('expected standalone rejection');`,
  });
  f.child.scripts[0]!.text = `
    const t='${f.table.id}';
    const sql=instance.parmMap.get('D16')
      ? 'SELECT NOTE FROM '+t+' UNION DISTINCT SELECT NOTE FROM '+t
      : 'INSERT INTO '+t+' (ID,"COUNT") VALUES (40,40)';
    try { instance.createTableOperator(sql).execute(); } catch(e) {}
    try { instance.commit(); } catch(e) {}
  `;
  const seed = newFunction('StatementReply_Seed', f.table, 'XF000');
  seed.name = 'Seed committed statement row';
  seed.table = '';
  seed.fields = [];
  seed.columns = [];
  seed.filters = [];
  seed.scripts = [
    {
      id: 'seed',
      name: 'seed',
      phase: '',
      event: 'execute',
      attributes: {},
      text: `
        instance.createTableOperator('INSERT INTO ${f.table.id} (ID,"COUNT",AMOUNT) VALUES (1,10,16777217)').execute();
        instance.commit();
      `,
    },
  ];
  f.document.functions.push(seed);
  const sessionWriter = newFunction('StatementReply_SessionWrite', f.table, 'XF000');
  sessionWriter.name = 'Independent Session write';
  sessionWriter.table = '';
  sessionWriter.fields = [];
  sessionWriter.columns = [];
  sessionWriter.filters = [];
  const sessionWriterCommit = process.env.XTEA_S12_FORCE_HOST === '1' ? '' : 'instance.commit();';
  sessionWriter.scripts = [
    {
      id: 'session-write',
      name: 'session-write',
      phase: '',
      event: 'execute',
      attributes: {},
      text: `
        const result=session.createTableOperator('INSERT INTO ${f.table.id} (ID,"COUNT") VALUES (3,30)').execute();
        instance.returnMap.put('SESSION_RESULT',result);
        ${sessionWriterCommit}
      `,
    },
  ];
  f.document.functions.push(sessionWriter);
  const created = await page.request.post('/api/projects', { data: { name: f.document.id } });
  expect(created.ok()).toBe(true);
  const { project } = await created.json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: f.document.id },
      })
    ).ok(),
  ).toBe(true);
  const dbPath = join(e2eDataRoot(), project.id, 'data.sqlite3');
  const fixtureDb = new DatabaseSync(dbPath);
  const physical =
    '"' +
    String(
      fixtureDb
        .prepare('SELECT physical FROM xtea_table_bindings WHERE document=? AND table_id=?')
        .get(f.document.id, f.table.id)!.physical,
    ).replaceAll('"', '""') +
    '"';
  try {
    fixtureDb.exec(`INSERT INTO ${physical} (ID,"COUNT") VALUES (9,90)`);
  } finally {
    fixtureDb.close();
  }
  const start = async (fn: string, parameters = {}, tab?: string) => {
    const response = await page.request.post(base + '/execute/' + fn + '/start', {
      data: { requestId: randomUUID(), parameters, definitionRevision: 1 },
      ...(tab ? { headers: { 'X-Xtea-Tab': tab } } : {}),
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()) as ExecutionState;
  };
  const seeded = await start(seed.id);
  expect(seeded, JSON.stringify(seeded)).toMatchObject({ status: 'completed', commits: 1 });
  const waiting = await start(f.root.id);
  expect(waiting, JSON.stringify(waiting)).toMatchObject({ status: 'waiting', commits: 0 });
  expect(waiting.logs).toEqual([expect.stringContaining('primary-key')]);
  const data = { stepId: waiting.pending!.stepId, cancel: false, choice: 0, values: {} };
  const reply = async () => {
    const response = await page.request.post(base + '/execute/runs/' + waiting.id + '/reply', {
      data,
    });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const done = await reply();
  expect(done).toMatchObject({
    status: 'completed',
    commits: 1,
    result: { RESULTS: [-1, -1, -1], REAL: [1, true, 16777216], WITH_COUNT: 1, DELETED: 1 },
    logs: [
      waiting.logs[0],
      expect.stringContaining('primary-key'),
      expect.stringContaining('derby-window-form'),
    ],
  });
  expect(new Set(done.logs).size).toBe(3);
  expect(await reply()).toEqual(done);
  let receiptsBeforeSessionWrite: number | undefined;
  if (process.env.XTEA_S12_FORCE_HOST === '1') {
    const receiptsDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      receiptsBeforeSessionWrite = Number(
        receiptsDb.prepare('SELECT COUNT(*) AS n FROM xtea_workspace_receipts').get()!.n,
      );
    } finally {
      receiptsDb.close();
    }
  }
  const sessionWriteDone = await start(sessionWriter.id);
  expect(sessionWriteDone).toMatchObject({
    status: 'completed',
    result: { SESSION_RESULT: 1 },
  });
  if (receiptsBeforeSessionWrite !== undefined) {
    const receiptsDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const receipts = receiptsDb
        .prepare('SELECT body FROM xtea_workspace_receipts ORDER BY rowid')
        .all();
      expect(receipts).toHaveLength(receiptsBeforeSessionWrite + 1);
      expect(JSON.parse(String(receipts.at(-1)!.body))).toMatchObject({
        changedRows: 1,
        auditRows: 1,
      });
    } finally {
      receiptsDb.close();
    }
  }
  const d16 = await start(f.child.id, { D16: true });
  expect(d16).toMatchObject({
    status: 'failed',
    commits: 0,
    error: expect.stringContaining('文字列の集合演算'),
  });
  expect(d16.logs).toEqual([]);
  const workspaceEffects = () => {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      return {
        business: db.prepare(`SELECT * FROM ${physical} ORDER BY ID`).all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
      };
    } finally {
      db.close();
    }
  };
  const beforeHostFault = workspaceEffects();
  const auditDb = new DatabaseSync(dbPath);
  try {
    auditDb.exec(`CREATE TRIGGER broken_audit BEFORE INSERT ON xtea_app_history
      BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`);
  } finally {
    auditDb.close();
  }
  const hostFault = await start(f.child.id);
  expect(hostFault).toMatchObject({
    status: 'failed',
    commits: 0,
    error: expect.stringContaining('audit unavailable'),
  });
  expect(hostFault.logs).toEqual([]);
  expect(workspaceEffects()).toEqual(beforeHostFault);
  const url = base + '/execute';
  expect(await (await page.request.get(url + '/host-feedback')).json()).toEqual({ entries: [] });
  const record = await page.request.post(url + '/' + f.document.id + '_Edit/record', {
    data: { ID: '1' },
  });
  expect(record.ok(), await record.text()).toBe(true);
  expect(await record.json()).toMatchObject({ key: { ID: '1' } });
  expect(record.headers()['x-xtea-host-feedback']).toBe('1');
  expect(await (await page.request.get(url + '/host-feedback')).json()).toEqual({
    entries: [
      expect.objectContaining({
        kind: 'message',
        message: expect.stringContaining('derby-window-form'),
      }),
    ],
  });
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    expect(db.prepare(`SELECT ID,"COUNT" FROM ${physical} ORDER BY ID`).all()).toEqual([
      { ID: 1, COUNT: 10 },
      { ID: 3, COUNT: 30 },
    ]);
    expect(db.prepare('SELECT operation FROM xtea_app_history ORDER BY rowid').all()).toEqual([
      { operation: 'operator-insert' },
      { operation: 'operator-delete' },
      { operation: 'operator-insert' },
    ]);
    expect(
      db.prepare('SELECT record_key FROM xtea_app_versions ORDER BY record_key').all(),
    ).toEqual([{ record_key: '["1"]' }, { record_key: '["3"]' }, { record_key: '["9"]' }]);
  } finally {
    db.close();
  }
  if (process.env.XTEA_S12_FORCE_HOST === '1') {
    const triggerDb = new DatabaseSync(dbPath);
    try {
      triggerDb.exec('DROP TRIGGER broken_audit');
      triggerDb.exec(`CREATE TRIGGER trigger_originated_write AFTER INSERT ON xtea_app_history
        BEGIN UPDATE ${physical} SET "COUNT"=999 WHERE ID=1; END`);
    } finally {
      triggerDb.close();
    }
    const beforeTriggerWrite = workspaceEffects();
    const triggerWrite = await start(f.child.id, {}, randomUUID());
    expect(triggerWrite).toMatchObject({
      status: 'failed',
      commits: 0,
      error: expect.stringContaining('not authorized'),
    });
    expect(workspaceEffects()).toEqual(beforeTriggerWrite);

    const successDb = new DatabaseSync(dbPath);
    try {
      successDb.exec('DROP TRIGGER trigger_originated_write');
      successDb.exec(
        'CREATE TRIGGER successful_audit AFTER INSERT ON xtea_app_history BEGIN SELECT 1; END',
      );
    } finally {
      successDb.close();
    }
    const beforeSuccessfulAppend = workspaceEffects();
    const successfulAppend = await start(f.child.id, {}, randomUUID());
    const afterSuccessfulAppend = workspaceEffects();
    if (successfulAppend.status === 'completed') {
      expect(successfulAppend).toMatchObject({ status: 'completed', commits: 1 });
      expect(afterSuccessfulAppend.business).toContainEqual(
        expect.objectContaining({ ID: 40, COUNT: 40 }),
      );
      expect(afterSuccessfulAppend.versions.map(({ record_key }) => record_key)).toContain(
        '["40"]',
      );
      expect(afterSuccessfulAppend.history).toHaveLength(beforeSuccessfulAppend.history.length + 1);
      expect(afterSuccessfulAppend.history.at(-1)).toMatchObject({ operation: 'operator-insert' });
    } else {
      expect(successfulAppend).toMatchObject({
        status: 'failed',
        commits: 0,
        error: expect.stringContaining('Unsupported workspace merge schema'),
      });
      expect(afterSuccessfulAppend).toEqual(beforeSuccessfulAppend);
    }
  }
});

test('definition-driven SQL TableOperator read gates browser workflow for differently named applications', async ({
  page,
}) => {
  for (const prefix of ['BrowseAlpha', 'BrowseBeta']) {
    const f = multiRowFixture(prefix, 4);
    f.table.fields.push(
      { ...newField('A', '左辺'), type: 'DECIMAL', size: 20, scale: 2 },
      { ...newField('B', '右辺'), type: 'DECIMAL', size: 20, scale: 2 },
    );
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "instance.parmMap.put('CONTEXT','keep');",
      `var q=instance.createTableOperator('SELECT ID,LABEL FROM ${f.table.id} WHERE ID >= 2 ORDER BY ID DESC');
       if(q.execute()!==3 || !q.next() || q.getValueOf('ID')!=='4') throw new Error('read count/order');
       q.setCursorAt(2); if(q.getValueOf('ID')!=='2' || !q.hasValueOf('${f.table.id}','LABEL')) throw new Error('cursor');
       var c=instance.createTableOperator('Count','${f.table.id}');c.addWhere('ID > 1');
       if(c.execute()!==3) throw new Error('count');
       var money=instance.createTableOperator('SELECT ID FROM ${f.table.id} WHERE AMOUNT > 1 ORDER BY AMOUNT DESC');
       if(money.execute()!==1 || !money.next() || money.getValueOf('ID')!=='1') throw new Error('decimal comparison/order');
       var sum=instance.createTableOperator('SELECT SUM(AMOUNT) AS N FROM ${f.table.id}');
       if(!sum.next()) throw new Error('decimal aggregate row');
       var total=sum.getValueOf('N');
       if(typeof total!=='object' || String(total)!=='999999999999999999.99' || typeof JSON.parse(JSON.stringify(total))!=='number') throw new Error('decimal aggregate');
       var nulls=instance.createTableOperator('SELECT ID FROM ${f.table.id} WHERE A IS B ORDER BY ID');
       if(nulls.execute()!==4 || !nulls.next() || nulls.getValueOf('ID')!=='1') throw new Error('decimal NULL-safe IS');
       var grouped=instance.createTableOperator('SELECT COUNT(ID) AS N FROM ${f.table.id} GROUP BY AMOUNT ORDER BY AMOUNT');
       if(grouped.execute()!==2 || !grouped.next() || grouped.getValueOf('N')!=='3' || !grouped.next() || grouped.getValueOf('N')!=='1') throw new Error('grouped COUNT cursor');
       var numbered=instance.createTableOperator('SELECT ROW_NUMBER() OVER () AS N FROM ${f.table.id} ORDER BY N');
       var ranks=[];while(numbered.next()) ranks.push(numbered.getValueOf('N'));
       if(JSON.stringify(ranks)!=='["1","2","3","4"]') throw new Error('ROW_NUMBER empty window');
       var range=instance.createTableOperator('SELECT ID,SUM(ID) OVER(ORDER BY CAST(ID AS DECIMAL) RANGE BETWEEN 1 PRECEDING AND CURRENT ROW) AS N FROM ${f.table.id} ORDER BY ID');
       var totals=[];while(range.next()) totals.push(range.getValueOf('N'));
       if(JSON.stringify(totals)!=='["1","3","5","7"]') throw new Error('numeric RANGE distance');
       var unaliased=instance.createTableOperator('SELECT count ( DISTINCT ID ) FROM ${f.table.id}');
       if(!unaliased.next() || unaliased.getValueOf('count ( DISTINCT ID )')!=='4') throw Error('unaliased DISTINCT projection');
       instance.parmMap.put('CONTEXT','keep');`,
    );
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: prefix } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: 0, definition: f.definition },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 1, documentId: f.document.id },
        })
      ).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/run');
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    await expect(
      page.getByRole('dialog', { name: f.selection.name }).getByRole('cell', { name: 'row4' }),
    ).toBeVisible();
    await page
      .getByRole('dialog', { name: f.selection.name })
      .getByRole('button', { name: '閉じて戻る', exact: true })
      .click();
  }
});
