import { e2eDataRoot } from './support/data-root';
import { expect, test, type Page } from './support/runtime-test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { newDocument, type ProjectBackup } from '@xtea/model';
import { exportRuntimeFunctionsXml } from '@xtea/legacy-import';
import { portableReportAssetsFixture } from '../fixtures/portable-report-assets';
import { numberingFixture } from '../fixtures/numbering';
import { mutateBackupSqlite } from '../fixtures/project-backup-tamper';
import { inspectReportGraphics } from '../fixtures/report-graphics-inspection';
import { dataFixture, definitionInput, encodeData } from '../fixtures/legacy/data';
import { chooseFiles, reloadSettled } from './support/settle';

async function download(page: Page, id: string) {
  await page.goto('/#/projects/' + id);
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'プロジェクト全体をバックアップ', exact: true }).click();
  return readFileSync((await (await pending).path())!);
}
async function preview(page: Page, bytes: Buffer) {
  await page.goto('/#/');
  await page.getByRole('button', { name: 'バックアップから復元', exact: true }).click();
  await chooseFiles(page.getByLabel('プロジェクトバックアップ', { exact: true }), {
    name: 'whole.json',
    mimeType: 'application/json',
    buffer: bytes,
  });
  await expect(page.getByRole('region', { name: '復元の検証結果' })).toBeVisible();
}
async function rejectPreview(page: Page, invalid: Buffer, message: string) {
  await page.goto('/#/');
  await page.getByRole('button', { name: 'バックアップから復元', exact: true }).click();
  await chooseFiles(page.getByLabel('プロジェクトバックアップ', { exact: true }), {
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: invalid,
  });
  await expect(page.getByRole('button', { name: '復元を取り消す', exact: true })).toBeEnabled();
  await expect(page.getByRole('dialog')).toContainText(message);
  await expect(page.getByRole('region', { name: '復元の検証結果' })).toHaveCount(0);
  await page.getByRole('button', { name: '復元を取り消す', exact: true }).click();
}
async function confirm(page: Page) {
  const button = page.getByRole('button', { name: '新しいプロジェクトに復元', exact: true });
  await expect(button).toBeDisabled();
  await page.getByLabel('新しいプロジェクトに復元することを確認しました').check();
  await button.click();
  await expect(page).toHaveURL(/#\/projects\/[a-f\d-]+$/);
  return page.url().split('/').at(-1)!;
}

async function createProject(page: Page, name: string) {
  const response = await page.request.post('/api/projects', { data: { name } });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).project.id as string;
}

async function publishedCopies(page: Page, name: string) {
  const response = await page.request.get('/api/projects');
  expect(response.ok(), await response.text()).toBe(true);
  // ProjectRestores in packages/storage/src/project-backup.ts preserves the
  // archived name and allocates a fresh ID. Other workers share the catalog.
  return (await response.json()).projects
    .filter((project: { name: string }) => project.name === name)
    .map((project: { id: string }) => project.id)
    .sort();
}

test('whole authored project UI download → validation/cancel → new-project restore preserves full DB/revisions/assets; editing and real XF390 font/image consumption after reload', async ({
  page,
}) => {
  const f = portableReportAssetsFixture();
  const name = 'Whole UI source ' + randomUUID();
  const id = await createProject(page, name);
  const base = '/api/projects/' + id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  const plan = await (await page.request.get(base + '/application/plan/' + f.document.id)).json();
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: f.document.id, planToken: plan.planToken },
      })
    ).ok(),
  ).toBe(true);
  f.document.name = 'Unpublished draft';
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 1, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  for (const [revision, asset] of f.assets.entries())
    expect((await page.request.put(base + '/assets', { data: { revision, asset } })).ok()).toBe(
      true,
    );
  const db = new DatabaseSync(resolve(e2eDataRoot(), id, 'data.sqlite3'));
  db.exec(
    "CREATE TABLE backup_values(t TEXT,i INTEGER,r REAL,b BLOB,n TEXT); INSERT INTO backup_values(rowid,t,i,r,b,n) VALUES(10,' 日本語 ',9223372036854775806,1.25,X'00ff80',NULL),(20,'',-1,-0.25,X'01',''); CREATE TABLE backup_audit(owner INTEGER); INSERT INTO backup_audit(rowid,owner) VALUES(100,10),(200,20)",
  );
  db.close();
  await page.setViewportSize({ width: 390, height: 844 });
  const bytes = await download(page, id),
    bundle = JSON.parse(bytes.toString()) as ProjectBackup;
  const before = await (await page.request.get(base + '/application')).json();
  expect(await publishedCopies(page, name)).toEqual([id]);
  await preview(page, bytes);
  await expect(page.getByRole('region', { name: '復元の検証結果' })).toContainText(
    '2 定義版 / 3 資産',
  );
  // Reproduce the shared-catalog change without relying on a second worker's timing.
  await createProject(page, 'Unrelated to authored restore ' + randomUUID());
  expect(await publishedCopies(page, name)).toEqual([id]);
  await page.getByRole('button', { name: '復元を取り消す', exact: true }).click();
  expect(await publishedCopies(page, name)).toEqual([id]);
  await preview(page, bytes);
  const restored = await confirm(page);
  expect(restored).not.toBe(id);
  expect(await publishedCopies(page, name)).toEqual([id, restored].sort());
  await reloadSettled(page);
  const target = '/api/projects/' + restored;
  expect(await (await page.request.get(target + '/application')).json()).toEqual(before);
  const restoredBundle = JSON.parse((await download(page, restored)).toString()) as ProjectBackup;
  expect(restoredBundle.assets).toEqual(bundle.assets);
  expect(restoredBundle.files.filter((f) => f.path !== 'project.json')).toEqual(
    bundle.files.filter((f) => f.path !== 'project.json'),
  );
  for (const asset of f.assets)
    expect(
      await (
        await page.request.get(target + '/assets/download?path=' + encodeURIComponent(asset.path))
      ).body(),
    ).toEqual(Buffer.from(asset.base64, 'base64'));
  // Save through the actual editor on the restored project; the active definition remains independently revision 1.
  await page.goto('/#/projects/' + restored + '/editor');
  await page
    .locator('.function-browser')
    .getByRole('button', { name: new RegExp(f.root.id) })
    .click();
  await page.getByLabel('機能名', { exact: true }).fill('Restored UI editing');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await reloadSettled(page);
  expect(
    (
      await (await page.request.get(target + '/application')).json()
    ).definition.documents[0].functions.find((fn: { id: string }) => fn.id === f.root.id).name,
  ).toBe('Restored UI editing');
  await page.goto('/#/projects/' + restored + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
  await expect(link).toBeVisible();
  const pending = page.waitForEvent('download');
  await link.click();
  const pdf = await inspectReportGraphics(readFileSync((await (await pending).path())!));
  expect(pdf.unicodeText).toContain('日本語');
  expect(pdf.operators.join('\n').match(/\/Image-[\d]+ Do/g)).toHaveLength(5);
  expect(await (await page.request.get(base + '/application')).json()).toEqual(before);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const form of ['imported', 'design-only'])
  test(`${form} backups restore via the same validation UI without business DB application`, async ({
    page,
  }) => {
    const f = portableReportAssetsFixture();
    const response =
      form === 'imported'
        ? await page.request.post('/api/imports', {
            data: {
              name: 'Imported backup',
              files: [
                {
                  name: 'original.xeaf',
                  base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
                },
              ],
            },
          })
        : await page.request.post('/api/projects', { data: { name: 'Design-only backup' } });
    const id = (await response.json()).project.id;
    if (form === 'design-only')
      expect(
        (
          await page.request.put('/api/projects/' + id + '/application', {
            data: {
              revision: 0,
              definition: {
                formatVersion: 2,
                documents: [newDocument('design', 'Design', 'Only design')],
                mappings: [],
              },
            },
          })
        ).ok(),
      ).toBe(true);
    const state = await (await page.request.get('/api/projects/' + id + '/application')).json();
    const bytes = await download(page, id);
    await preview(page, bytes);
    const restored = await confirm(page);
    await reloadSettled(page);
    expect(
      await (await page.request.get('/api/projects/' + restored + '/application')).json(),
    ).toEqual(state);
    const bundle = JSON.parse(bytes.toString()) as ProjectBackup;
    const after = JSON.parse((await download(page, restored)).toString()) as ProjectBackup;
    expect(after.files.filter((f) => f.path !== 'project.json')).toEqual(
      bundle.files.filter((f) => f.path !== 'project.json'),
    );
    expect(
      (await (await page.request.get('/api/projects/' + restored + '/application')).json())
        .activeRevision,
    ).toBeNull();
  });

test('RV-O03-02 actual imported business data restores through UI with original/report intact; corrupt management JSON never previews', async ({
  page,
}) => {
  const name = definitionInput.name + ' ' + randomUUID();
  const imported = await page.request.post('/api/imports', { data: { ...definitionInput, name } });
  expect(imported.status()).toBe(201);
  const id = (await imported.json()).project.id,
    base = '/api/projects/' + id;
  const data = dataFixture();
  expect(
    (await page.request.post(base + '/legacy-data', { data: encodeData(data) })).status(),
  ).toBe(201);
  const before = await (await page.request.get(base + '/legacy-data')).json();
  const state = await (await page.request.get(base + '/application')).json();
  const bytes = await download(page, id),
    bundle = JSON.parse(bytes.toString()) as ProjectBackup;
  expect(await publishedCopies(page, name)).toEqual([id]);
  await createProject(page, 'Unrelated to imported restore ' + randomUUID());
  for (const sql of [
    "UPDATE legacy_data_import SET report='{'",
    "UPDATE legacy_data_import SET original=X'7b'",
  ]) {
    await rejectPreview(page, mutateBackupSqlite(bundle, 'data.sqlite3', sql), '管理用SQLite');
    expect(await publishedCopies(page, name)).toEqual([id]);
  }
  await preview(page, bytes);
  const restored = await confirm(page),
    target = '/api/projects/' + restored;
  expect(await publishedCopies(page, name)).toEqual([id, restored].sort());
  await reloadSettled(page);
  expect(await (await page.request.get(target + '/legacy-data')).json()).toEqual(before);
  expect(await (await page.request.get(target + '/application')).json()).toEqual(state);
  const after = JSON.parse((await download(page, restored)).toString()) as ProjectBackup;
  expect(after.files.filter((f) => f.path !== 'project.json')).toEqual(
    bundle.files.filter((f) => f.path !== 'project.json'),
  );
  expect(
    (
      await page.request.get(target + '/application/plan/' + state.definition.documents[0].id)
    ).status(),
  ).toBe(200);
  await page.goto('/#/projects/' + restored + '/migration');
  await page.getByRole('button', { name: '業務データ', exact: true }).click();
  const region = page.getByRole('region', { name: '部門のデータ一覧', exact: true });
  await expect(region.getByRole('cell', { name: '総務部', exact: true })).toBeVisible();
  await expect(region.getByRole('cell', { name: 'NULL', exact: true })).toBeVisible();
  await expect(region.getByRole('cell', { name: '空文字', exact: true })).toBeVisible();
  await page.getByText('移行結果・元のデータを確認', { exact: true }).click();
  const pending = page.waitForEvent('download');
  await page.getByRole('link', { name: '移行用JSONをダウンロード' }).click();
  expect(readFileSync((await (await pending).path())!)).toEqual(Buffer.from(JSON.stringify(data)));
  expect(await (await page.request.get(base + '/legacy-data')).json()).toEqual(before);
});

test('busy input-wait refuses backup, corrupt/staged failures publish nothing, and restored independent numbering never reuses the reserved number', async ({
  page,
}) => {
  const f = numberingFixture('BackupNumbers');
  const name = 'Numbered backup ' + randomUUID();
  const id = await createProject(page, name);
  const base = '/api/projects/' + id;
  f.launch.scripts[0]!.text =
    "instance.returnMap.put('Number',session.getNextNumber('PLAIN'));var d=session.getOptionDialog();d.addOption('Continue');d.request('Backup wait');";
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  const plan = await (await page.request.get(base + '/application/plan/' + f.document.id)).json();
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: f.document.id, planToken: plan.planToken },
      })
    ).ok(),
  ).toBe(true);
  const db = new DatabaseSync(resolve(e2eDataRoot(), id, 'data.sqlite3'));
  const physical = String(
    db.prepare('SELECT physical FROM xtea_table_bindings WHERE table_id=?').get(f.numbers.id)!
      .physical,
  );
  db.prepare(
    'INSERT INTO "' +
      physical +
      "\"(IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES(?,9,3,'P','F')",
  ).run('PLAIN'.padEnd(16));
  db.close();
  const waiting = await (
    await page.request.post(base + '/execute/' + f.launch.id + '/start', {
      data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(waiting.status).toBe('waiting');
  await page.goto('/#/projects/' + id);
  await page.getByRole('button', { name: 'プロジェクト全体をバックアップ', exact: true }).click();
  await expect(page.getByRole('region', { name: 'プロジェクト全体のバックアップ' })).toContainText(
    '入力待ち',
  );
  expect((await page.request.delete(base + '/execute/runs/' + waiting.id, { data: {} })).ok()).toBe(
    true,
  );
  const bytes = await download(page, id),
    original = JSON.parse(bytes.toString()) as ProjectBackup;
  expect(await publishedCopies(page, name)).toEqual([id]);
  for (const kind of [
    'hash',
    'staged assets',
    'journal trigger',
    'quoted PRIMARY KEY',
    'missing binding',
    'active DB mismatch',
    'binding DB mismatch',
  ]) {
    const bad = structuredClone(original);
    let invalid: Buffer;
    if (kind === 'journal trigger')
      invalid = mutateBackupSqlite(
        bad,
        'data.sqlite3.numbers',
        'CREATE TRIGGER ignore_reservation BEFORE INSERT ON events BEGIN SELECT RAISE(IGNORE); END',
      );
    else if (kind === 'quoted PRIMARY KEY')
      invalid = mutateBackupSqlite(
        bad,
        'data.sqlite3.numbers',
        `ALTER TABLE events RENAME TO saved;
        CREATE TABLE events (sequence INTEGER "PRIMARY" "KEY", id TEXT NOT NULL UNIQUE, target TEXT NOT NULL, before_state TEXT NOT NULL, after_state TEXT NOT NULL, occurred_at TEXT NOT NULL);
        INSERT INTO events SELECT * FROM saved; DROP TABLE saved;`,
      );
    else if (kind === 'missing binding')
      invalid = mutateBackupSqlite(bad, 'data.sqlite3', 'DROP TABLE xtea_table_bindings');
    else if (kind === 'active DB mismatch')
      invalid = mutateBackupSqlite(
        bad,
        'data.sqlite3',
        "UPDATE xtea_definition_versions SET definition=json_set(definition,'$.documents[0].tables[1].attributes.DB','REMOTE') WHERE revision=(SELECT active FROM xtea_application)",
      );
    else if (kind === 'binding DB mismatch')
      invalid = mutateBackupSqlite(
        bad,
        'data.sqlite3',
        `UPDATE xtea_table_bindings SET definition=json_set(definition,'$.attributes.DB','REMOTE') WHERE table_id='${f.rows.id}'`,
      );
    else {
      if (kind === 'hash') bad.files[0]!.sha256 = '0'.repeat(64);
      else bad.assets.push({ path: 'missing', size: 1, sha256: '0'.repeat(64) });
      invalid = Buffer.from(JSON.stringify(bad));
    }
    await rejectPreview(
      page,
      invalid,
      kind === 'hash' ? 'ハッシュ' : kind === 'staged assets' ? '欠損' : '管理用SQLite',
    );
    expect(await publishedCopies(page, name)).toEqual([id]);
  }
  await preview(page, bytes);
  const restored = await confirm(page);
  expect(await publishedCopies(page, name)).toEqual([id, restored].sort());
  const after = JSON.parse((await download(page, restored)).toString()) as ProjectBackup;
  expect(after.files.find((f) => f.path === 'data.sqlite3.numbers')).toEqual(
    original.files.find((f) => f.path === 'data.sqlite3.numbers'),
  );
  const next = await (
    await page.request.post('/api/projects/' + restored + '/execute/' + f.launch.id + '/start', {
      data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(next.status).toBe('waiting');
  await page.request.delete('/api/projects/' + restored + '/execute/runs/' + next.id, { data: {} });
  const journal = new DatabaseSync(resolve(e2eDataRoot(), restored, 'data.sqlite3.numbers'), {
    readOnly: true,
  });
  expect(
    JSON.parse(
      String(
        journal.prepare('SELECT before_state FROM events WHERE sequence=2').get()!.before_state,
      ),
    ).NRCURRENT,
  ).toBe('10');
  journal.close();
});
