import { test, expect } from './support/runtime-test';
import { e2eDataRoot } from './support/data-root';
import { startAndSettle } from './support/settle';
import { filterHistoryFixture } from '../fixtures/filter-history';
import { newField, newTable } from '@xtea/model';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

test('trusted runtime history reads a snapshot; explicit and automatic writes and numbering cannot fall back to MAIN', async ({
  page,
  browser,
  baseURL,
}) => {
  const temporary = mkdtempSync(join(tmpdir(), 'i04-history-browser-'));
  const f = filterHistoryFixture('RemoteHistory');
  f.document.editorSystem!.subDBs = [{ id: 'CONTROL', attributes: { ID: 'CONTROL' } }];
  f.history.attributes = { DB: 'CONTROL', ModuleID: 'preferences' };
  for (const field of f.history.fields) field.type = 'CHAR';
  const variants = newTable('RemoteVariants', 'Variants');
  variants.fields = ['IDVARIANT', 'TXTYPE', 'TXVALUE'].map((id) => ({
    ...newField(id, id),
    nullable: false,
  }));
  variants.keys = [{ type: 'PK', fields: ['IDVARIANT'] }];
  variants.attributes = { DB: 'CONTROL', ModuleID: 'variants' };
  f.document.tables.push(variants);
  f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.start.id, f.list.id] }];
  f.start.scripts[0]!.text = `var map=session.getFilterValueMap('${f.list.id}');
    if(map.get('${f.table.id}.NOTE')!=='remote preference')throw Error('wrong trusted history');
    var denied=false;try{session.setFilterValue('${f.list.id}','${f.table.id}.NOTE','unsafe');}catch(e){denied=String(e).includes('CONTROL');}
    if(!denied)throw Error('history write allowed');
    instance.returnMap.put('RETURN_MESSAGE','Snapshot history stayed read-only');`;
  const project = (
    await (
      await page.request.post('/api/projects', { data: { name: 'Remote history controls' } })
    ).json()
  ).project;
  const base = '/api/projects/' + project.id;
  let runtime: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    const saved = await page.request.put(base + '/application', {
      data: { revision: 0, definition: f.definition },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    const source = join(temporary, 'source.sqlite');
    const writer = new DatabaseSync(source);
    writer.exec(
      'CREATE TABLE preferences(IDUSER TEXT NOT NULL,IDFUNCTION TEXT NOT NULL,IDFILTER TEXT NOT NULL,TXVALUE TEXT NOT NULL,PRIMARY KEY(IDUSER,IDFUNCTION,IDFILTER)); CREATE TABLE variants(IDVARIANT TEXT NOT NULL PRIMARY KEY,TXTYPE TEXT NOT NULL,TXVALUE TEXT NOT NULL)',
    );
    writer
      .prepare('INSERT INTO preferences VALUES(?,?,?,?)')
      .run(
        'alice'.padEnd(100),
        f.list.id.padEnd(100),
        (f.table.id + '.NOTE').padEnd(100),
        'remote preference'.padEnd(100),
      );
    writer
      .prepare('INSERT INTO preferences VALUES(?,?,?,?)')
      .run(
        'bob'.padEnd(100),
        f.list.id.padEnd(100),
        (f.table.id + '.NOTE').padEnd(100),
        'private other user'.padEnd(100),
      );
    writer.prepare('INSERT INTO variants VALUES(?,?,?)').run('TOKEN', 'STRING', 'snapshot');
    writer.close();
    const bound = JSON.parse(
      execFileSync(
        process.execPath,
        [
          resolve('node_modules/tsx/dist/cli.mjs'),
          resolve('tools/subdb.ts'),
          'bind',
          project.id,
          'CONTROL',
          source,
          '--document',
          f.document.id,
        ],
        { env: { ...process.env, XTEA_DATA_DIR: e2eDataRoot() }, encoding: 'utf8' },
      ),
    );
    const snapshot = join(e2eDataRoot(), project.id, bound.file);
    const before = readFileSync(snapshot);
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
    const user = await page.request.post(base + '/users', {
      data: {
        id: 'alice',
        name: 'Alice',
        employeeNumber: '',
        email: '',
        enabled: true,
        validFrom: '2020-01-01T00:00:00.000Z',
        validUntil: null,
        menuGrant: 'MAIN',
        password: 'history test password',
        confirmation: 'history test password',
      },
    });
    expect(user.status(), await user.text()).toBe(201);
    runtime = await browser.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { Origin: baseURL! },
    });
    const login = await runtime.request.post('/api/auth/runtime/login', {
      data: { project: project.id, id: 'alice', password: 'history test password' },
    });
    expect(login.ok(), await login.text()).toBe(true);
    const userPage = await runtime.newPage();
    await userPage.goto('/');
    await userPage.getByRole('button', { name: new RegExp(f.start.id) }).click();
    await startAndSettle(userPage.getByRole('button', { name: '処理を開始', exact: true }));
    await expect(
      userPage.getByRole('status').filter({ hasText: 'Snapshot history stayed read-only' }),
    ).toBeVisible();
    await startAndSettle(userPage.getByRole('button', { name: new RegExp(f.list.id) }));
    const dialog = userPage.getByRole('dialog', { name: f.list.name });
    await expect(dialog.getByLabel('検索条件 メモ', { exact: true })).toHaveValue(
      'remote preference',
    );
    await dialog.getByLabel('検索条件 メモ', { exact: true }).fill('attempted write');
    await dialog.getByRole('button', { name: '検索', exact: true }).click();
    await expect(userPage.getByRole('alert')).toContainText(/UserFilterValueTable.*CONTROL/);
    await expect(dialog).toHaveCount(0);
    expect(readFileSync(snapshot)).toEqual(before);
    expect(existsSync(join(e2eDataRoot(), project.id, 'data.sqlite3.filters'))).toBe(false);
    // Numbering is an implicit write owner and is rejected even at apply,
    // before a journal/reservation or definition publication can happen.
    const numbering = structuredClone(variants);
    numbering.id = 'RemoteNumbers';
    f.document.tables.push(numbering);
    f.document.attributes.NumberingTable = numbering.id;
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: 1, definition: f.definition },
        })
      ).ok(),
    ).toBe(true);
    const numberPlan = await (
      await page.request.get(base + '/application/plan/' + f.document.id)
    ).json();
    const refused = await page.request.post(base + '/application/apply', {
      data: {
        revision: 2,
        documentId: f.document.id,
        planToken: numberPlan.planToken,
        confirmDestructive: true,
      },
    });
    expect(refused.status()).toBe(422);
    expect(await refused.text()).toMatch(/採番.*更新先/);
    expect(existsSync(join(e2eDataRoot(), project.id, 'data.sqlite3.numbers'))).toBe(false);
    expect(readFileSync(snapshot)).toEqual(before);
  } finally {
    await runtime?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
