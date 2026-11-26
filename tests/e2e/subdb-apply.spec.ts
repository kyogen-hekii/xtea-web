import { e2eDataRoot } from './support/data-root';
import { expect, test } from './support/runtime-test';
import { recordSeedHeaders } from './support/record-seed';
import { executionFixture } from '../fixtures/execution';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { settled, startAndSettle } from './support/settle';
import { readRecords } from './support/read-records';
import { newField, newFunction, newTable } from '@xtea/model';

test('I04 real-applied calendar and system-variant controls read snapshots but cannot write them', async ({
  page,
}) => {
  const temporary = mkdtempSync(join(tmpdir(), 'xtea-control-subdb-'));
  try {
    const f = executionFixture('WebRemoteControls');
    f.document.editorSystem!.subDBs = [{ id: 'CONTROL', attributes: { ID: 'CONTROL' } }];
    const calendar = newTable(f.document.id + '_Calendar', 'Calendar');
    calendar.attributes = { DB: 'CONTROL', ModuleID: 'offdays' };
    calendar.fields = [
      { ...newField('KBCALENDAR', 'Calendar'), type: 'CHAR', size: 2, nullable: false },
      { ...newField('DTOFF', 'Date'), type: 'DATE', size: 10, nullable: false },
    ];
    calendar.keys = [{ type: 'PK', fields: ['KBCALENDAR', 'DTOFF'] }];
    const variants = newTable(f.document.id + '_Variants', 'Variants');
    variants.attributes = { DB: 'CONTROL', ModuleID: 'settings' };
    variants.fields = ['IDVARIANT', 'TXTYPE', 'TXVALUE'].map((id) => ({
      ...newField(id, id),
      type: 'CHAR',
      size: 16,
      nullable: false,
    }));
    variants.keys = [{ type: 'PK', fields: ['IDVARIANT'] }];
    f.document.tables.push(calendar, variants);
    f.document.attributes.CalendarTable = calendar.id;
    f.document.attributes.VariantsTable = variants.id;
    f.root.scripts[0]!.text = `if(!session.isOffDate('2028-01-02','00'))throw Error('wrong calendar');
      if(session.getSystemVariantString('TOKEN')!=='snapshot')throw Error('wrong variant');
      var denied=false;try{session.setSystemVariant('TOKEN','unsafe');}catch(error){denied=String(error).includes('CONTROL');}
      if(!denied)throw Error('control write allowed');instance.returnMap.put('RETURN_MESSAGE','Remote controls read-only');`;
    const project = (
      await (await page.request.post('/api/projects', { data: { name: 'Remote controls' } })).json()
    ).project;
    const base = '/api/projects/' + project.id;
    const saved = await page.request.put(base + '/application', {
      data: { revision: 0, definition: f.definition },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    const source = join(temporary, 'source.sqlite');
    const db = new DatabaseSync(source);
    db.exec(
      'CREATE TABLE offdays(KBCALENDAR TEXT NOT NULL,DTOFF TEXT NOT NULL,PRIMARY KEY(KBCALENDAR,DTOFF)); CREATE TABLE settings(IDVARIANT TEXT NOT NULL PRIMARY KEY,TXTYPE TEXT NOT NULL,TXVALUE TEXT NOT NULL)',
    );
    db.prepare('INSERT INTO offdays VALUES(?,?)').run('00', '2028-01-02');
    db.prepare('INSERT INTO settings VALUES(?,?,?)').run(
      'TOKEN'.padEnd(16),
      'STRING'.padEnd(16),
      'snapshot'.padEnd(16),
    );
    db.close();
    const bound = JSON.parse(
      execFileSync(
        process.execPath,
        [
          '--no-warnings',
          resolve('node_modules/tsx/dist/cli.mjs'),
          resolve('tools/subdb.ts'),
          'bind',
          project.id,
          'CONTROL',
          source,
          '--document',
          f.document.id,
        ],
        {
          env: { ...process.env, XTEA_DATA_DIR: e2eDataRoot() },
          encoding: 'utf8',
        },
      ),
    );
    const snapshot = join(e2eDataRoot(), project.id, bound.file);
    const bytes = readFileSync(snapshot);
    const plan = await (await page.request.get(base + '/application/plan/' + f.document.id)).json();
    const applied = await page.request.post(base + '/application/apply', {
      data: {
        revision: 1,
        documentId: f.document.id,
        planToken: plan.planToken,
        confirmDestructive: true,
      },
    });
    expect(applied.ok(), await applied.text()).toBe(true);
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: new RegExp(f.root.id) }).click();
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    await expect(page.getByRole('status')).toContainText('Remote controls read-only');
    expect(readFileSync(snapshot)).toEqual(bytes);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('I04 applies a real sub-DB definition, rejects incompatible schema and rebinding, and restores a working backup', async ({
  page,
}) => {
  const temporary = mkdtempSync(join(tmpdir(), 'xtea-subdb-apply-'));
  try {
    const f = executionFixture('AppliedRemote');
    f.document.editorSystem!.subDBs = [
      { id: 'READ', attributes: { ID: 'READ', Name: 'jdbc:provenance' } },
    ];
    f.table.attributes = { DB: 'READ', ModuleID: 'source_rows' };
    f.root.scripts[0]!.text = `var e=instance.createTableEvaluator('${f.table.id}');e.addKeyValue('ID',1);if(!e.next()) throw Error('missing snapshot');
      var raw=instance.createTableOperator('SELECT NOTE FROM ${f.table.id} WHERE ID=1');if(!raw.next() || raw.getValueOf('NOTE')!=='snapshot row')throw Error('wrong raw snapshot');
      instance.returnMap.put('RETURN_MESSAGE','Applied remote: '+e.getValueOf('${f.table.id}_NOTE'));`;
    // FIX-1118b's accepted terminal typed-SQL refusal (ADR 0008/D16(a)): an unresolved column type refuses visibly and atomically, and stays terminal across a guest catch.
    const probe = {
      ...newFunction(f.document.id + '_Probe', f.table, 'XF000'),
      table: '',
      fields: [],
      columns: [],
      filters: [],
      scripts: [
        {
          id: 'probe',
          name: 'probe',
          event: 'execute',
          phase: '',
          attributes: {},
          text: `try { instance.createTableOperator('SELECT SECRET FROM ${f.table.id}').execute(); } catch (error) {}
      instance.returnMap.put('RETURN_MESSAGE','undeclared column allowed');`,
        },
      ],
    };
    f.document.functions.push(probe);
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Real sub-DB apply' } })
    ).json();
    const base = '/api/projects/' + project.id;
    const saved = await page.request.put(base + '/application', {
      data: { revision: 0, definition: f.definition },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    const bind = (path: string) =>
      execFileSync(
        process.execPath,
        [
          '--no-warnings',
          resolve('node_modules/tsx/dist/cli.mjs'),
          resolve('tools/subdb.ts'),
          'bind',
          project.id,
          'READ',
          path,
          '--document',
          f.document.id,
        ],
        {
          env: { ...process.env, XTEA_DATA_DIR: e2eDataRoot() },
          encoding: 'utf8',
          stdio: 'pipe',
        },
      );
    const bad = join(temporary, 'bad.sqlite');
    const invalid = new DatabaseSync(bad);
    invalid.exec(
      "CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT TEXT NOT NULL,NOTE TEXT); INSERT INTO source_rows VALUES(1,'wrong','bad')",
    );
    invalid.close();
    bind(bad); // Before publication a valid SQLite source can be bound for inspection.
    let plan = await (await page.request.get(base + '/application/plan/' + f.document.id)).json();
    expect(plan.changes.flatMap((change: { errors: string[] }) => change.errors).join()).toContain(
      '物理型',
    );
    const refused = await page.request.post(base + '/application/apply', {
      data: {
        revision: 1,
        documentId: f.document.id,
        planToken: plan.planToken,
        confirmDestructive: true,
      },
    });
    expect(refused.status()).toBe(422);
    expect(
      (await (await page.request.get(base + '/application')).json()).activeRevision,
    ).toBeNull();
    const source = join(temporary, 'source.sqlite');
    const writer = new DatabaseSync(source);
    writer.exec(
      "CREATE TABLE source_rows(ID INTEGER PRIMARY KEY,COUNT INTEGER NOT NULL,NOTE TEXT,SECRET TEXT); INSERT INTO source_rows VALUES(1,7,'snapshot row','hidden')",
    );
    writer.close();
    bind(source);
    plan = await (await page.request.get(base + '/application/plan/' + f.document.id)).json();
    expect(plan.changes.flatMap((change: { errors: string[] }) => change.errors)).toEqual([]);
    const applied = await page.request.post(base + '/application/apply', {
      data: {
        revision: 1,
        documentId: f.document.id,
        planToken: plan.planToken,
        confirmDestructive: true,
      },
    });
    expect(applied.ok(), await applied.text()).toBe(true);
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Applied remote: snapshot row');
    await settled(page);
    const rows = await readRecords(page, base + '/execute/' + f.document.id + '_List/records', {
      settle: true,
    });
    expect(rows.records[0].values[f.table.id + '.NOTE']).toBe('snapshot row');
    const probeState = await (
      await page.request.post(base + '/execute/' + probe.id + '/start', {
        data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
      })
    ).json();
    expect(probeState.status, probeState.error).toBe('failed');
    expect(probeState.error).toContain('列型を解決できません');
    expect(probeState.commits).toBe(0);
    expect(probeState.result).toBeUndefined();
    const afterProbe = await readRecords(
      page,
      base + '/execute/' + f.document.id + '_List/records',
      {
        settle: true,
      },
    );
    expect(afterProbe.records).toHaveLength(rows.records.length);
    expect(afterProbe.records[0].values[f.table.id + '.NOTE']).toBe('snapshot row');
    const denied = await page.request.post(base + '/execute/' + f.document.id + '_Edit/records', {
      // Valid operation selector so the read-only oracle reaches its target.
      headers: recordSeedHeaders(),
      data: { definitionRevision: 1, values: { ID: '2', COUNT: '4', NOTE: 'denied' } },
    });
    expect(denied.status()).toBe(422);
    expect(await denied.text()).toContain('READ');
    const dbPath = join(e2eDataRoot(), project.id, 'data.sqlite3');
    const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 });
    let snapshot = '';
    try {
      const row = db
        .prepare('SELECT physical FROM xtea_table_bindings WHERE document=? AND table_id=?')
        .get(f.document.id, f.table.id)!;
      expect(String(row.physical)).toMatch(/^xtea_remote_v1_/);
      expect(
        db.prepare('SELECT 1 FROM sqlite_schema WHERE name=?').get(row.physical!),
      ).toBeUndefined();
      const hash = db
        .prepare('SELECT sha256 FROM xtea_subdb_bindings WHERE document=? AND id=?')
        .get(f.document.id, 'READ')!.sha256;
      snapshot = join(e2eDataRoot(), project.id, 'subdb', String(hash) + '.sqlite3');
    } finally {
      db.close();
    }
    const before = readFileSync(snapshot);
    expect(() => bind(bad)).toThrow();
    expect(readFileSync(snapshot)).toEqual(before);
    const still = await readRecords(page, base + '/execute/' + f.document.id + '_List/records', {
      settle: true,
    });
    expect(still.records[0].values[f.table.id + '.NOTE']).toBe('snapshot row');
    const archive = await (await page.request.get(base + '/backup')).body();
    const upload = await (
      await page.request.post('/api/restores/uploads', { data: { size: archive.length } })
    ).json();
    expect(archive.length).toBeLessThanOrEqual(upload.chunkBytes);
    expect(
      (
        await page.request.put('/api/restores/uploads/' + upload.id, {
          data: { offset: 0, base64: archive.toString('base64') },
        })
      ).ok(),
    ).toBe(true);
    const previewResponse = await page.request.post(
      '/api/restores/uploads/' + upload.id + '/preview',
      { data: {} },
    );
    expect(previewResponse.ok(), await previewResponse.text()).toBe(true);
    const preview = await previewResponse.json();
    const restoredResponse = await page.request.post('/api/restores/' + preview.id + '/confirm', {
      data: {},
    });
    expect(restoredResponse.ok(), await restoredResponse.text()).toBe(true);
    const restored = (await restoredResponse.json()).project;
    const restoredRows = await readRecords(
      page,
      '/api/projects/' + restored.id + '/execute/' + f.document.id + '_List/records',
      { settle: true },
    );
    expect(restoredRows.records[0].values[f.table.id + '.NOTE']).toBe('snapshot row');
    expect(readFileSync(snapshot)).toEqual(before);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
