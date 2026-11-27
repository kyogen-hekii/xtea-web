import { recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { expect, test } from './support/runtime-test';
import { executionFixture } from '../fixtures/execution';
import { numberingFixture } from '../fixtures/numbering';
import { reloadSettled, settled, startAndSettle } from './support/settle';
import { readRecords } from './support/read-records';
import { newField, newFunction, newTable, type ApplicationDefinition } from '@xtea/model';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test as workspaceTest } from '@playwright/test';
import { loginOwner } from './support/owner-auth';
import { timerOwner, timerServer } from './support/timer-server';

workspaceTest(
  'S12b U2 retains ACT and replays authorized owner and Session SQL through HTTP',
  async ({ page }) => {
    const host = await timerServer({ workspaceRoots: true });
    try {
      const owner = timerOwner(host.origin)!;
      await page.context().clearCookies();
      await page.context().setExtraHTTPHeaders({ Origin: host.origin, 'x-xtea-tab': randomUUID() });
      await loginOwner(page.request, host.origin, owner.id, owner.password);
      const f = executionFixture('S12bReplay');
      f.document.scripts = [
        {
          ...f.root.scripts[0]!,
          event: 'LoginScript',
          text: `
        if(session.getStatus()==='ACT') {
          var op=session.createTableOperator('Insert','${f.table.id}');
          op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.setValueOf('NOTE','startup');
          if(op.execute()!==1) throw Error('ACT insert');
          session.setAttribute('phase',session.getStatus());
        }`,
        },
      ];
      f.root.scripts[0]!.text = `
      var named=instance.createTableOperator('Select','${f.table.id}'); named.addKeyValue('ID',1);
      var verified=named.getSqlText(); named.setSqlText(verified);
      if(!named.next()) throw Error('missing named replay');
      var ev=instance.createTableEvaluator('${f.table.id}');ev.addKeyValue('ID',1);
      var diagnostic=ev.getSQLToSelect();
      var owner=instance.createTableOperator(diagnostic), independent=session.createTableOperator(verified);
      if(!owner.next() || !independent.next()) throw Error('owner or Session replay refused');
      instance.returnMap.put('ACT',session.getAttribute('phase'));
      instance.returnMap.put('NAMED',named.getValueOf('NOTE'));
      instance.returnMap.put('OWNER',owner.getValueOf('NOTE'));
      instance.returnMap.put('INDEPENDENT',independent.getValueOf('NOTE'));`;
      const request = page.request;
      const project = (
        await (
          await request.post(host.origin + '/api/projects', { data: { name: 'Authorized replay' } })
        ).json()
      ).project.id as string;
      const url = host.origin + '/api/projects/' + project;
      for (const response of [
        await request.put(url + '/application', {
          data: { revision: 0, definition: f.definition },
        }),
        await request.post(url + '/application/apply', {
          data: { revision: 1, documentId: f.document.id },
        }),
        await request.get(url + '/execute'),
        await request.get(url + '/execute'),
      ])
        expect(response.ok(), await response.text()).toBe(true);
      const result = await request.post(url + '/execute/' + f.root.id + '/start', {
        data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      });
      expect(result.status(), await result.text()).toBe(200);
      expect(await result.json()).toMatchObject({
        status: 'completed',
        commits: 0,
        result: { ACT: 'ACT', NAMED: 'startup', OWNER: 'startup', INDEPENDENT: 'startup' },
      });
      using db = new DatabaseSync(join(host.root, project, 'data.sqlite3'), { readOnly: true });
      expect(
        db
          .prepare('SELECT count(*) AS n FROM xtea_workspace_receipts WHERE statement IS NOT NULL')
          .get()?.n,
      ).toBe(1);
      expect(db.prepare('SELECT count(*) AS n FROM xtea_app_history').get()?.n).toBe(1);
    } finally {
      await host.close();
    }
  },
);

test('I04 Evaluator reads a remote primary across a retained wait and cancels only the main transaction', async ({
  page,
}) => {
  const temporary = mkdtempSync(join(tmpdir(), 'xtea-evaluator-subdb-'));
  try {
    const f = executionFixture('BrowserRemoteEval');
    f.document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
    const log = newTable(f.document.id + '_Journal', 'Journal');
    log.fields = [
      { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
      newField('NOTE', 'Note'),
    ];
    log.keys = [{ type: 'PK', fields: ['ID'] }];
    f.document.tables.push(log);
    const journalList = newFunction(f.document.id + '_JournalList', log, 'XF100');
    f.document.functions.push(journalList);
    f.root.scripts[0]!.text = `
      var log=instance.createTableOperator('Insert','${log.id}');log.setValueOf('ID',1);log.setValueOf('NOTE','pending main');log.execute();
      var e=instance.createTableEvaluator('${f.table.id}');e.addKeyValue('ID',7);
      if(e.select()!==1 || !e.next() || e.getValueOf('${f.table.id}_NOTE')!=='snapshot row') throw Error('wrong evaluator source');
      var sql=instance.createTableOperator(e.getSQLToSelect());if(!sql.next() || sql.getValueOf('NOTE')!=='snapshot row') throw Error('wrong diagnostic source');
      var denied=false;try {e.update(true);} catch(error) {denied=String(error).includes('READ');}if(!denied) throw Error('remote write allowed');
      var wait=session.getOptionDialog();wait.addOption('Resume remote run');wait.request('Remote evaluator wait');
      if(e.getValueOf('${f.table.id}_NOTE')!=='snapshot row') throw Error('lost remote row');
      var stop=session.getOptionDialog();stop.addOption('Not used');stop.request('Remote cancellation wait');`;
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Evaluator bound snapshot' } })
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
    const seeded = await page.request.post(base + '/execute/' + f.document.id + '_Edit/records', {
      // The test Session must start after the synthetic SubDB binding is installed.
      headers: recordSeedHeaders({ 'X-Xtea-Tab': randomUUID() }),
      data: { definitionRevision: 1, values: { ID: '7', COUNT: '1', NOTE: 'main shadow' } },
    });
    expect(seeded.ok(), await seeded.text()).toBe(true);
    const source = join(temporary, 'source.sqlite');
    const writer = new DatabaseSync(source);
    writer.exec(
      "CREATE TABLE remote_rows(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL,NOTE TEXT,PRIVATE TEXT); INSERT INTO remote_rows VALUES(7,20,'snapshot row','hidden')",
    );
    writer.close();
    execFileSync(
      process.execPath,
      [
        '--no-warnings',
        resolve('node_modules/tsx/dist/cli.mjs'),
        resolve('tools/subdb.ts'),
        'bind',
        project.id,
        'READ',
        source,
        '--document',
        f.document.id,
      ],
      {
        env: { ...process.env, XTEA_DATA_DIR: e2eDataRoot() },
        encoding: 'utf8',
      },
    );
    const path = join(e2eDataRoot(), project.id, 'data.sqlite3');
    const db = new DatabaseSync(path);
    let shadow = '',
      snapshot = '';
    try {
      const definition = JSON.parse(
        String(
          db.prepare('SELECT definition FROM xtea_definition_versions WHERE revision=1').get()!
            .definition,
        ),
      ) as ApplicationDefinition;
      const table = definition.documents[0]!.tables.find((item) => item.id === f.table.id)!;
      shadow = String(
        db
          .prepare('SELECT physical FROM xtea_table_bindings WHERE document=? AND table_id=?')
          .get(f.document.id, table.id)!.physical,
      );
      snapshot = join(
        e2eDataRoot(),
        project.id,
        'subdb',
        String(
          db
            .prepare('SELECT sha256 FROM xtea_subdb_bindings WHERE document=? AND id=?')
            .get(f.document.id, 'READ')!.sha256,
        ) + '.sqlite3',
      );
      table.attributes = { DB: 'READ', ModuleID: 'remote_rows' };
      // Synthetic pre-I04 active binding; this does not exercise migration/apply.
      db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
        JSON.stringify(definition),
      );
      db.prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?').run(
        JSON.stringify(table),
        f.document.id,
        table.id,
      );
    } finally {
      db.close();
    }
    const bytes = readFileSync(snapshot);
    await page.goto('/#/projects/' + project.id + '/run');
    const startResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname.endsWith('/execute/' + f.root.id + '/start'),
    );
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const run = await (await startResponse).json();
    const dialog = page.getByRole('dialog', { name: 'Remote evaluator wait' });
    await expect(dialog).toBeVisible();
    await reloadSettled(page);
    await dialog.getByRole('button', { name: 'Resume remote run', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Remote cancellation wait' })).toBeVisible();
    const cancelled = await page.request.delete(base + '/execute/runs/' + run.id, { data: {} });
    expect(cancelled.ok(), await cancelled.text()).toBe(true);
    expect((await cancelled.json()).status).toBe('cancelled');
    await reloadSettled(page);
    await settled(page);
    const result = await readRecords(page, base + '/execute/' + journalList.id + '/records', {
      settle: true,
    });
    expect(result.total).toBe(0);
    const inspect = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
    try {
      expect(
        inspect.prepare('SELECT NOTE FROM "' + shadow.replaceAll('"', '""') + '"').get()!.NOTE,
      ).toBe('main shadow');
    } finally {
      inspect.close();
    }
    expect(readFileSync(snapshot)).toEqual(bytes);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('definition-driven Evaluator runs from browser with range, preview, conflict and commit', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Evaluator browser' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const fixture = executionFixture('BrowserEval');
  fixture.root.scripts[0]!.text = `
    var rows=instance.createTableEvaluator('${fixture.table.id}');
    rows.setValueOf('${fixture.table.id}_ID',17);
    rows.setValueOf('${fixture.table.id}_COUNT',2);
    rows.setValueOf('${fixture.table.id}_NOTE','from browser');
    if(rows.insert(true)!==0 || rows.insert()!==1) throw new Error('insert failed');
    var duplicate=instance.createTableEvaluator('${fixture.table.id}');
    duplicate.setValueOf('${fixture.table.id}_ID',17);
    duplicate.setValueOf('${fixture.table.id}_COUNT',3);
    if(duplicate.insert(true)!==0 || !duplicate.getFieldOf('${fixture.table.id}_ID').isError())
      throw new Error('duplicate not rejected');
    var read=instance.createTableEvaluator('${fixture.table.id}');
    read.addKeyValue('ID>=',17);
    if(read.select()!==1 || !read.next() || read.getValueOf('${fixture.table.id}_COUNT')!==2)
      throw new Error('select failed');
    read.setValueOf('${fixture.table.id}_COUNT',9);
    if(read.update(true)!==0 || read.update()!==1) throw new Error('write failed');
    var fresh=instance.createTableEvaluator('${fixture.table.id}');
    fresh.addKeyValue('ID',17); fresh.next();
    if(fresh.delete(true)!==0) throw new Error('preview delete failed');
    instance.commit();
    instance.returnMap.put('RETURN_MESSAGE','Evaluator committed');
  `;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: fixture.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: fixture.document.id },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Evaluator committed');
  const response = await page.request.get(base + '/execute/BrowserEval_List/records');
  expect(response.ok(), await response.text()).toBe(true);
  const result = await response.json();
  expect(result.total).toBe(1);
  expect(result.records[0].values).toMatchObject({
    'BrowserEval_Rows.COUNT': '9',
    'BrowserEval_Rows.NOTE': 'from browser',
  });
  expect(errors).toEqual([]);
});

test('mapped Evaluator INSERT returns −1 without AC or rolling back before-rule work', async ({
  page,
}) => {
  const f = executionFixture('EvaluatorStatement');
  const t = f.table.id;
  f.table.scripts = [
    {
      id: 'before',
      name: 'before',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `instance.createTableOperator(${JSON.stringify(`INSERT INTO ${t} (ID,"COUNT",NOTE) VALUES (1,10,'before')`)}).execute();`,
    },
    {
      id: 'after',
      name: 'after',
      event: 'AC',
      phase: '',
      attributes: {},
      text: "throw Error('unexpected AC');",
    },
  ];
  f.root.scripts[0]!.text = `
    const e=instance.createTableEvaluator('${t}');
    e.setValueOf('${t}_ID',2); e.setValueOf('${t}_COUNT',20); e.setValueOf('${t}_NOTE','taken');
    instance.returnMap.put('COUNT',e.insert());
    const d=session.getOptionDialog(); d.addOption('Commit'); d.request('Commit surviving work');
    const b=session.createTableOperator('INSERT INTO ${t} (ID,"COUNT") VALUES (3,30)');
    instance.returnMap.put('B',b.execute()); instance.commit();
  `;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: f.document.id } })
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
  const db = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'));
  try {
    const physical =
      '"' +
      String(
        db
          .prepare('SELECT physical FROM xtea_table_bindings WHERE document=? AND table_id=?')
          .get(f.document.id, t)!.physical,
      ).replaceAll('"', '""') +
      '"';
    db.exec(
      `CREATE UNIQUE INDEX actual_note ON ${physical}(NOTE); INSERT INTO ${physical}(ID,"COUNT",NOTE) VALUES (9,90,'taken');`,
    );
    const start = await page.request.post(base + '/execute/' + f.root.id + '/start', {
      data: { requestId: randomUUID(), parameters: {}, definitionRevision: 1 },
    });
    expect(start.ok()).toBe(true);
    const waiting = await start.json();
    expect(waiting).toMatchObject({
      status: 'waiting',
      commits: 0,
      logs: [expect.stringContaining('unique')],
    });
    expect(db.prepare(`SELECT ID FROM ${physical} ORDER BY ID`).all()).toEqual([{ ID: 9 }]);
    const reply = await page.request.post(base + '/execute/runs/' + waiting.id + '/reply', {
      data: { stepId: waiting.pending.stepId, cancel: false, choice: 0, values: {} },
    });
    expect(reply.ok()).toBe(true);
    expect(await reply.json()).toMatchObject({
      status: 'completed',
      commits: 1,
      logs: waiting.logs,
      result: { COUNT: -1, B: 1 },
    });
    expect(db.prepare(`SELECT ID,NOTE FROM ${physical} ORDER BY ID`).all()).toEqual([
      { ID: 1, NOTE: 'before' },
      { ID: 3, NOTE: null },
      { ID: 9, NOTE: 'taken' },
    ]);
    expect(db.prepare('SELECT operation FROM xtea_app_history ORDER BY rowid').all()).toEqual([
      { operation: 'operator-insert' },
      { operation: 'operator-insert' },
    ]);
    expect(
      db.prepare('SELECT record_key FROM xtea_app_versions ORDER BY record_key').all(),
    ).toEqual([{ record_key: '["1"]' }, { record_key: '["3"]' }]);
  } finally {
    db.close();
  }
});

for (const reason of ['unique', 'foreign-key', 'varchar-length'] as const) {
  test(`public table rule keeps work around generated ${reason} rejection`, async ({ page }) => {
    const f = executionFixture('RuleStatement');
    const outer = f.table.id;
    const target = newTable('EvaluatedRows', 'Evaluated rows');
    target.fields = structuredClone(f.table.fields);
    target.fields[2]!.type = 'VARCHAR';
    target.fields[2]!.size = 12;
    target.keys = structuredClone(f.table.keys);
    f.document.tables.push(target);
    target.scripts = [
      {
        id: 'before',
        name: 'before',
        event: 'BU,BD',
        phase: 'BR()',
        attributes: {},
        text: `var a=instance.createTableOperator('INSERT INTO ${outer} (ID,"COUNT") VALUES (1,10)'); if(a.execute()!==1) throw Error('earlier write failed');`,
      },
      {
        id: 'after',
        name: 'after',
        event: 'AU,AD',
        phase: '',
        attributes: {},
        text: "throw Error('after-event must not run');",
      },
    ];
    f.table.scripts.push({
      id: 'probe',
      name: 'probe',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `const e=instance.createTableEvaluator('${target.id}'); e.addKeyValue('ID',7);
        if(!e.next()) throw Error('missing evaluator target');
        ${reason === 'foreign-key' ? '' : `e.setValueOf('${target.id}_NOTE','${reason === 'unique' ? 'taken' : 'too long for Derby'}');`}
        const count=e.${reason === 'foreign-key' ? 'delete' : 'update'}();
        if(count!==-1) throw Error('expected generated rejection, got '+count);
        var b=session.createTableOperator('INSERT INTO ${outer} (ID,"COUNT") VALUES (3,30)'); if(b.execute()!==1) throw Error('later write failed');`,
    });
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: reason } })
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
    const db = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    try {
      const physical = (table: string) =>
        '"' +
        String(
          db
            .prepare('SELECT physical FROM xtea_table_bindings WHERE document=? AND table_id=?')
            .get(f.document.id, table)!.physical,
        ).replaceAll('"', '""') +
        '"';
      const evaluated = physical(target.id);
      db.exec(`CREATE UNIQUE INDEX actual_note ON ${evaluated}(NOTE);
        INSERT INTO ${evaluated}(ID,"COUNT",NOTE) VALUES(7,70,'keep'),(9,90,'taken');
        CREATE TABLE actual_child(PARENT INTEGER NOT NULL REFERENCES ${evaluated}(ID));
        INSERT INTO actual_child VALUES (7);`);
      const response = await page.request.post(
        base + '/execute/' + f.document.id + '_Edit/records',
        {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { ID: '4', COUNT: '40' } },
        },
      );
      expect(response.status(), await response.text()).toBe(201);
      const feedback = await (await page.request.get(base + '/execute/host-feedback')).json();
      expect(feedback.entries).toEqual([
        expect.objectContaining({ kind: 'message', message: expect.stringContaining(reason) }),
      ]);
      expect(db.prepare(`SELECT ID,"COUNT",NOTE FROM ${evaluated} ORDER BY ID`).all()).toEqual([
        { ID: 7, COUNT: 70, NOTE: 'keep' },
        { ID: 9, COUNT: 90, NOTE: 'taken' },
      ]);
      expect(db.prepare(`SELECT ID FROM ${physical(outer)} ORDER BY ID`).all()).toEqual([
        { ID: 1 },
        { ID: 3 },
        { ID: 4 },
      ]);
      expect(
        db.prepare('SELECT table_id,record_key FROM xtea_app_versions ORDER BY record_key').all(),
      ).toEqual(
        ['1', '3', '4'].map((id) => ({ table_id: outer, record_key: JSON.stringify([id]) })),
      );
      expect(db.prepare('SELECT operation FROM xtea_app_history ORDER BY rowid').all()).toEqual([
        { operation: 'operator-insert' },
        { operation: 'operator-insert' },
        { operation: 'create' },
      ]);
    } finally {
      db.close();
    }
  });
}

test('direct XF200 Evaluator AUTO_NUMBER survives a business rollback without key reuse', async ({
  page,
}) => {
  const f = executionFixture('DirectEvaluatorNumber');
  const numbering = numberingFixture('DirectEvaluatorTarget');
  const { numbers, rows: target } = numbering;
  f.document.tables.push(numbers, target);
  f.document.attributes.NumberingTable = numbers.id;
  f.document.functions.push(
    newFunction('DirectEvaluatorNumberControl', numbers, 'XF200'),
    newFunction('DirectEvaluatorNumberTarget', target, 'XF200'),
  );
  f.table.scripts.push({
    id: 'direct-evaluator-number',
    name: 'direct-evaluator-number',
    event: 'BC',
    phase: 'BR()',
    attributes: {},
    text: `
      var controlRead=instance.createTableEvaluator('${numbers.id}');
      controlRead.addKeyValue('IDNUMBER','PLAIN');
      if(controlRead.select()!==1 || !controlRead.next()) throw Error('CONTROL read failed');
      var evaluator=instance.createTableEvaluator('${target.id}');
      evaluator.setValueOf('${target.id}_LABEL','saved by Evaluator');
      if(evaluator.insert()!==1) throw Error('AUTO_NUMBER Evaluator insert failed');
      if(String(${f.table.id}_ID.value)==='1') {
        instance.returnMap.put('RETURN_CODE','99');
        throw Error('rollback after generated Evaluator write');
      }`,
  });
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: f.document.id } })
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
  const control = await page.request.post(base + '/execute/DirectEvaluatorNumberControl/records', {
    headers: recordSeedHeaders(),
    data: {
      definitionRevision: 1,
      values: { IDNUMBER: 'PLAIN', NRCURRENT: '0', NRNUMDIGIT: '3', TXPREFIX: 'N', FGWITHCD: 'F' },
    },
  });
  expect(control.status(), await control.text()).toBe(201);
  const db = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'));
  try {
    const physical = (table: string) =>
      '"' +
      String(
        db
          .prepare('SELECT physical FROM xtea_table_bindings WHERE document=? AND table_id=?')
          .get(f.document.id, table)!.physical,
      ).replaceAll('"', '""') +
      '"';
    const controlTable = physical(numbers.id);
    const targetTable = physical(target.id);
    const rolledBack = await page.request.post(
      base + '/execute/' + f.document.id + '_Edit/records',
      {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { ID: '1', COUNT: '10', NOTE: 'rollback' } },
      },
    );
    const rollbackResult = await rolledBack.json();
    if (process.env.XTEA_S12_FORCE_HOST === '1') {
      expect(rolledBack.status(), JSON.stringify(rollbackResult)).toBe(409);
      expect(rollbackResult).toMatchObject({ kind: 'closed', returnCode: '99' });
    } else {
      expect(rolledBack.status(), JSON.stringify(rollbackResult)).toBe(422);
      expect(rollbackResult).toMatchObject({
        error: expect.stringContaining('rollback after generated Evaluator write'),
      });
    }
    expect(db.prepare(`SELECT ID,LABEL FROM ${targetTable}`).all()).toEqual([]);
    expect(
      db.prepare(`SELECT NRCURRENT FROM ${controlTable} WHERE rtrim(IDNUMBER)='PLAIN'`).get(),
    ).toEqual({
      NRCURRENT: 1,
    });
    const saved = await page.request.post(base + '/execute/' + f.document.id + '_Edit/records', {
      headers: recordSeedHeaders(),
      data: { definitionRevision: 1, values: { ID: '2', COUNT: '20', NOTE: 'saved' } },
    });
    expect(saved.status(), await saved.text()).toBe(201);
    expect(db.prepare(`SELECT rtrim(ID) AS ID,LABEL FROM ${targetTable}`).all()).toEqual([
      { ID: 'N001', LABEL: 'saved by Evaluator' },
    ]);
    expect(
      db.prepare(`SELECT NRCURRENT FROM ${controlTable} WHERE rtrim(IDNUMBER)='PLAIN'`).get(),
    ).toEqual({
      NRCURRENT: 2,
    });
  } finally {
    db.close();
  }
});

for (const outcome of ['preview', 'save', 'lateFailure'] as const)
  test(`Evaluator rule suspends into child VM after reload: ${outcome}`, async ({ page }) => {
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Atomic evaluator ' + outcome } })
    ).json();
    const base = '/api/projects/' + project.id;
    const fixture = executionFixture('BrowserAtomic_' + outcome);
    const table = fixture.table.id;
    fixture.table.scripts = [
      {
        id: 'waitChild',
        name: 'waitChild',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `if(${table}_ID.value===1) {
          instance.callFunction('${fixture.child.id}');
          if(${table}_ID.value!==1) throw Error('lost evaluator field');
        }`,
      },
      {
        id: 'late',
        name: 'late',
        event: 'AC',
        phase: '',
        attributes: {},
        text:
          outcome === 'lateFailure'
            ? `if(${table}_ID.value===1) throw Error('atomic late failure');`
            : '',
      },
    ];
    fixture.child.scripts[0]!.text = `
      var child=instance.createTableEvaluator('${table}');
      child.setValueOf('${table}_ID',2);child.setValueOf('${table}_COUNT',20);
      if(child.insert()!==1) throw Error('child insert');
      var option=session.getOptionDialog();option.addOption('Continue atomic write');
      if(option.request('Atomic evaluator wait')!==0) throw Error('cancelled');`;
    fixture.root.scripts[0]!.text = `
      var ev=instance.createTableEvaluator('${table}');
      ev.setValueOf('${table}_ID',1);ev.setValueOf('${table}_COUNT',10);
      var count=-1;try { count=ev.insert(${outcome === 'preview'}); }
      catch(e) { if(e.message!=='atomic late failure') throw e; }
      if(count!==${outcome === 'save' ? 1 : outcome === 'preview' ? 0 : -1}) throw Error('unexpected count');
      ${outcome === 'save' ? 'instance.commit();' : ''}
      instance.returnMap.put('RETURN_MESSAGE','Atomic evaluator ${outcome} finished');`;
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: 0, definition: fixture.definition },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 1, documentId: fixture.document.id },
        })
      ).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/run');
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    await expect(page.getByRole('dialog', { name: 'Atomic evaluator wait' })).toBeVisible();
    await reloadSettled(page);
    await page
      .getByRole('dialog', { name: 'Atomic evaluator wait' })
      .getByRole('button', { name: 'Continue atomic write', exact: true })
      .click();
    await expect(page.getByRole('status')).toContainText(`Atomic evaluator ${outcome} finished`);
    const result = await readRecords(
      page,
      base + '/execute/' + fixture.document.id + '_List/records',
      {
        settle: true,
      },
    );
    expect(result.total).toBe(outcome === 'save' ? 2 : 0);
    if (outcome === 'save')
      expect(result.records.map((row: { key: { ID: string } }) => row.key.ID)).toEqual(['1', '2']);
  });
