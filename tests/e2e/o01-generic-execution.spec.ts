import { recordAttemptHeaders, recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { exportRuntimeFunctionsXml } from '@xtea/legacy-import';
import { inspectPdf } from '../fixtures/pdf-inspection';
import { readXlsx } from '../fixtures/read-xlsx';
import { resolve } from 'node:path';
import { newDocument, type ApplicationState } from '@xtea/model';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { businessSnapshot } from './support/business-snapshot';
import { readRecords } from './support/read-records';
import { test, expect, type Page } from './support/runtime-test';
import { authoredCalendar, importedLoans, journeyApplication } from './support/o01-applications';
import { chooseFiles, pressKey, reloadSettled, settled, startAndSettle } from './support/settle';

for (const imported of [false, true]) {
  test(`O01 ${imported ? 'imported composite loans' : 'authored single-key calendar'}: shared edit/validate/save/reload/apply/execute with rejection, cancel and conflicts`, async ({
    page,
  }) => {
    const response = imported
      ? await page.request.post('/api/imports', {
          data: {
            name: 'Native loan input',
            files: [{ name: 'loans.xeaf', base64: Buffer.from(importedLoans).toString('base64') }],
          },
        })
      : await page.request.post('/api/projects', { data: { name: 'Authored calendar input' } });
    expect(response.ok(), await response.text()).toBe(true);
    const { project } = await response.json();
    const base = '/api/projects/' + project.id;
    await page.goto('/#/projects/' + project.id + '/editor');
    if (!imported) {
      await chooseFiles(page.getByLabel('Web定義をインポート', { exact: true }), {
        name: 'authored.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(authoredCalendar())),
      });
    }
    const formId = imported ? 'LoanEdit' : 'AppointmentEdit';
    const tableId = imported ? 'LOANS' : 'Appointments';
    const textId = imported ? 'TITLE' : 'NOTE';
    const textLabel = imported ? '書名' : '記録';
    const selectForm = () =>
      page
        .locator('.function-browser')
        .getByRole('button', { name: new RegExp(formId) })
        .click();
    await selectForm();
    await page.getByLabel('機能名', { exact: true }).fill('O01 edited form');
    const idInput = page.getByLabel('機能属性 ID', { exact: true });
    await idInput.fill('ExternalProgram');
    await expect(
      page.locator('.definition-issues').filter({ hasText: '定義の確認事項' }),
    ).toContainText('重複');
    await idInput.fill(formId);
    await expect(
      page.locator('.definition-issues').filter({ hasText: '機能IDが重複' }),
    ).toHaveCount(0);
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
    const saved = await (await page.request.get(base + '/application')).json();
    const document = saved.definition.documents[0];
    expect(document.functions.find((fn: { id: string }) => fn.id === formId).name).toBe(
      'O01 edited form',
    );
    if (imported) {
      expect(document.sourceTree).toContain('retain-not-execute');
      expect(
        document.tables.find((table: { id: string }) => table.id === tableId).references[0],
      ).toMatchObject({
        alias: 'borrower',
        fields: ['LOANS.BORROWER'],
        targetFields: ['CODE'],
      });
    }
    await reloadSettled(page);
    await selectForm();
    await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('O01 edited form');
    expect(
      (
        await page.request.put(base + '/application', {
          data: {
            revision: saved.revision - 1,
            definition: saved.definition,
          },
        })
      ).status(),
    ).toBe(409);
    expect(await (await page.request.get(base + '/application')).json()).toEqual(saved);
    await page.getByRole('button', { name: '実行に適用', exact: true }).click();
    const apply = page.getByRole('dialog', { name: '実行への適用内容', exact: true });
    await expect(apply).toBeVisible();
    await apply.locator('button.button.secondary').click();
    expect(
      (await (await page.request.get(base + '/application')).json()).activeRevision,
    ).toBeNull();
    await page.getByRole('button', { name: '実行に適用', exact: true }).click();
    await apply.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
    await expect(apply).toBeHidden();
    await expect(page.getByTestId('launch-identity')).toBeVisible();
    const active = await (await page.request.get(base + '/application')).json();
    expect(active.activeRevision).toBe(saved.revision);
    const runtime = page.locator('.runner-layout');
    if (imported) {
      await runtime.getByRole('button', { name: /ReaderEdit/ }).click();
      await page.getByRole('button', { name: '新規登録', exact: true }).click();
      const reader = page.getByRole('dialog');
      await reader.getByLabel('読者番号', { exact: true }).fill('R-01');
      await reader.getByLabel('読者名', { exact: true }).fill('Aliased reader');
      await reader.getByRole('button', { name: '保存する', exact: true }).click();
      await expect(reader).toHaveCount(0);
    }
    await runtime.getByRole('button', { name: new RegExp(formId) }).click();
    const snapshot = () =>
      businessSnapshot(
        project.id,
        document.id,
        document.tables.map((t: { id: string }) => t.id),
      );
    const before = snapshot();
    const fillKey = async () => {
      const form = page.getByRole('dialog');
      if (imported) {
        await form.getByLabel('借主', { exact: true }).fill('R-01');
        await form.getByLabel('貸出番号', { exact: true }).fill('7');
      } else await form.getByLabel('日付', { exact: true }).fill('2028-02-29');
    };
    await page.getByRole('button', { name: '新規登録', exact: true }).click();
    await fillKey();
    await page.getByRole('dialog').getByLabel(textLabel, { exact: true }).fill('discarded');
    await page.getByRole('dialog').getByRole('button', { name: 'キャンセル', exact: true }).click();
    await settled(page);
    expect(snapshot()).toEqual(before);
    await page.getByRole('button', { name: '新規登録', exact: true }).click();
    await fillKey();
    const form = page.getByRole('dialog');
    await form.getByLabel(textLabel, { exact: true }).fill('reject');
    await form.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(form).toContainText('業務上の拒否: 記録を修正してください');
    expect(snapshot()).toEqual(before);
    await reloadSettled(page);
    await expect(form.getByLabel(textLabel, { exact: true })).toHaveValue('reject');
    await form.getByLabel(textLabel, { exact: true }).fill('日本語の保存 🫖');
    await form.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(form).toHaveCount(0);
    const records = async () =>
      (await readRecords(page, base + '/execute/' + formId + '/records', { settle: true })).records;
    const original = (await records())[0];
    expect(original.key).toEqual(imported ? { BORROWER: 'R-01', SEQ: '7' } : { DAY: '2028-02-29' });
    if (imported) {
      const read = await (
        await page.request.post(base + '/execute/' + formId + '/record', { data: original.key })
      ).json();
      expect(read.values['borrower.NAME']).toBe('Aliased reader');
    }
    // Recovery finishes in the retained launcher; reopen the ordinary form list.
    await reloadSettled(page);
    await runtime.getByRole('button', { name: new RegExp(formId) }).click();
    await page
      .getByRole('row')
      .filter({ hasText: '日本語の保存 🫖' })
      .getByRole('button', { name: '編集', exact: true })
      .click();
    await form.getByLabel(textLabel, { exact: true }).fill('Updated through UI');
    await form.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(form).toHaveCount(0);
    const committed = snapshot();
    expect(
      (
        await page.request.put(base + '/execute/' + formId + '/records', {
          headers: recordAttemptHeaders(),
          data: {
            definitionRevision: saved.revision,
            key: original.key,
            revision: original.revision,
            values: { [textId]: 'stale writer' },
          },
        })
      ).status(),
    ).toBe(409);
    expect(snapshot()).toEqual(committed);
    // S26 made executeProgram a default-deny host API: without an owner allowlist the
    // call is refused inside the run and returns '' as the original does on failure,
    // so the run completes, starts nothing and leaves data and the active definition.
    const refused = await (
      await page.request.post(base + '/execute/ExternalProgram/start', {
        data: {
          requestId: randomUUID(),
          definitionRevision: saved.revision,
          parameters: {},
        },
      })
    ).json();
    expect(refused.status).toBe('completed');
    expect(snapshot()).toEqual(committed);
    expect(await (await page.request.get(base + '/application')).json()).toEqual(active);
    await reloadSettled(page);
    await runtime.getByRole('button', { name: new RegExp(formId) }).click();
    expect((await records())[0].values[tableId + '.' + textId]).toBe('Updated through UI');
    if (imported)
      expect(
        (await (await page.request.get(base + '/application')).json()).definition.documents[0]
          .sourceTree,
      ).toBe(document.sourceTree);
  });
}

for (const imported of [false, true]) {
  test.describe(`O01 ${imported ? 'imported expedition' : 'authored workshop'}: numbered registration → batch/header-detail/call → PDF/Excel → whole restore`, () => {
    // Keep ordering, not serial mode's fail-and-skip semantics.
    test.describe.configure({ mode: 'default' });
    const f = journeyApplication(imported);
    const name = imported ? 'Expedition journey' : 'Workshop journey';
    const restoreFile = () => resolve(e2eDataRoot(), `o01-${f.prefix}-restore.bin`);
    // The initial header/detail rows are arrangement, not the registration
    // under test. Insert them in the existing test-only XF000 seed transaction.
    const seedScript = f.batch.seed.scripts[0]!;
    seedScript.text =
      `
      var header = instance.createTableOperator('Insert', '${f.prefix}_PROJECT');
      header.setValueOf('TENANT', '2026'); header.setValueOf('CODE', 'P9');
      header.setValueOf('TITLE', 'Initial journey'); header.execute();
      var detail = instance.createTableOperator('Insert', '${f.prefix}_TASK');
      detail.setValueOf('YEAR', '2026'); detail.setValueOf('OWNER', 'P9');
      detail.setValueOf('SEQ', '1'); detail.setValueOf('LABEL', 'Initial line');
      detail.setValueOf('COST', '1.25'); detail.execute();
    ` + seedScript.text;
    const projectBase = (id: string) => '/api/projects/' + id;
    const application = async (page: Page, id: string): Promise<ApplicationState> => {
      const response = await page.request.get(projectBase(id) + '/application');
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    const originalId = async (page: Page) => {
      const response = await page.request.get('/api/projects');
      expect(response.ok(), await response.text()).toBe(true);
      const { projects }: { projects: { id: string; name: string }[] } = await response.json();
      const matching = projects.filter((entry) => entry.name === name);
      expect(matching, `committed prerequisite: original ${name}`).toHaveLength(1);
      return matching[0]!.id;
    };
    const project = async (page: Page, knownId?: string) => {
      const id = knownId ?? (await originalId(page));
      const active = await application(page, id);
      expect(active.activeRevision).not.toBeNull();
      expect(active.activeRevision).toBe(active.revision);
      const doc = active.definition.documents[0]!;
      expect(doc.functions.find((fn) => fn.id === f.output.id)?.name).toBe('Journey outputs');
      const snapshot = (target = id) =>
        businessSnapshot(
          target,
          doc.id,
          doc.tables.map((table) => table.id),
        );
      return { id, active, snapshot, base: projectBase(id) };
    };
    const restoredState = async (page: Page) => {
      // Restore preserves the project name. Resolve both UUIDs and the exact
      // pre-backup baseline from the run-local handoff, not the catalog name.
      const { original, restored, archived, applicationAtBackup } = deserialize(
        readFileSync(restoreFile()),
      ) as {
        original: string;
        restored: string;
        archived: ReturnType<typeof businessSnapshot>;
        applicationAtBackup: ApplicationState;
      };
      const { active, snapshot } = await project(page, original);
      expect(restored).not.toBe(original);
      expect(active).toEqual(applicationAtBackup);
      expect(await application(page, restored)).toEqual(applicationAtBackup);
      expect(snapshot(restored)).toEqual(archived);
      expect(snapshot()).toEqual(archived);
      return { active, restored, snapshot, archived };
    };
    const runner = (page: Page) => page.locator('.runner-layout');
    const openRun = async (page: Page, id: string) => {
      await page.goto('/#/projects/' + id + '/run');
      await settled(page);
      await expect(page.getByTestId('launch-identity')).toBeVisible();
      return runner(page);
    };
    const read = async (
      page: Page,
      base: string,
      fn: string,
      key: object,
      headers?: Record<string, string>,
    ) => {
      const response = await page.request.post(base + '/execute/' + fn + '/record', {
        data: key,
        headers,
      });
      expect(response.ok(), await response.text()).toBe(true);
      return (await response.json()).values;
    };

    test('UI definition name edit, save, reload and apply', async ({ page }) => {
      const created = imported
        ? await page.request.post('/api/imports', {
            data: {
              name,
              files: [
                {
                  name: 'expedition.xeaf',
                  base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
                },
              ],
            },
          })
        : await page.request.post('/api/projects', { data: { name } });
      expect(created.ok(), await created.text()).toBe(true);
      const id: string = (await created.json()).project.id;
      await page.goto('/#/projects/' + id + '/editor');
      if (!imported)
        await chooseFiles(page.getByLabel('Web定義をインポート', { exact: true }), {
          name: 'workshop.json',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify(f.definition)),
        });
      await page
        .locator('.function-browser')
        .getByRole('button', { name: new RegExp(f.output.id) })
        .click();
      await page.getByLabel('機能名', { exact: true }).fill('Journey outputs');
      await page.getByRole('button', { name: '設計を保存', exact: true }).click();
      await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
      await reloadSettled(page);
      await page
        .locator('.function-browser')
        .getByRole('button', { name: new RegExp(f.output.id) })
        .click();
      await expect(page.getByLabel('機能名', { exact: true })).toHaveValue('Journey outputs');
      await page.getByRole('button', { name: '実行に適用', exact: true }).click();
      await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
      await settled(page);
      await expect(page.getByTestId('launch-identity')).toBeVisible();
      const active = await application(page, id);
      expect(active.activeRevision).toBe(active.revision);
    });

    test('UI numbered registration and API seed for update modules', async ({ page }) => {
      const { id, active, base } = await project(page);
      const revision = active.activeRevision;
      const control = await page.request.post(base + '/execute/' + f.control.id + '/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: revision,
          values: {
            IDNUMBER: 'PLAIN',
            NRCURRENT: '9',
            NRNUMDIGIT: '1',
            TXPREFIX: 'P',
            FGWITHCD: 'F',
          },
        },
      });
      expect(control.ok(), await control.text()).toBe(true);
      const runtime = await openRun(page, id);
      await runtime
        .getByRole('button', { name: new RegExp(f.numbers.document.id + '_Edit') })
        .click();
      await page.getByRole('button', { name: '新規登録', exact: true }).click();
      await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill('Journey ticket');
      await page.getByRole('dialog').getByRole('button', { name: '保存する', exact: true }).click();
      await expect(page.getByRole('cell', { name: 'P9', exact: true })).toBeVisible();
      const response = await page.request.post(base + '/execute/' + f.batch.seed.id + '/start', {
        data: { requestId: randomUUID(), definitionRevision: revision, parameters: {} },
      });
      expect(response.ok(), await response.text()).toBe(true);
      const seed = await response.json();
      expect(seed.status, seed.error).toBe('completed');
      const header = await read(page, base, f.prefix + '_PROJECT_EDIT', {
        TENANT: '2026',
        CODE: 'P9',
      });
      expect(header[f.prefix + '_PROJECT.TITLE']).toBe('Initial journey');
      const line = await read(page, base, f.prefix + '_TASK_EDIT', {
        YEAR: '2026',
        OWNER: 'P9',
        SEQ: '1',
      });
      expect(line).toMatchObject({
        [f.prefix + '_TASK.LABEL']: 'Initial line',
        [f.prefix + '_TASK.COST']: '1.25',
      });
    });

    test('XF110 rejection, selected-set conflict, CHECK, cancel/restart and commit', async ({
      page,
    }) => {
      const { id, base, snapshot } = await project(page);
      const runtime = await openRun(page, id);
      const batchBaseline = snapshot();
      const batch = page.getByRole('dialog', { name: f.batch.batch.name, exact: true });
      const enterBatch = async (restart = false) => {
        if (restart) await page.getByRole('button', { name: '処理を開始', exact: true }).click();
        else await runtime.getByRole('button', { name: new RegExp(f.batch.batch.id) }).click();
        await batch.getByRole('textbox', { name: '検索条件 分類名' }).fill('Alpha');
        await batch.getByRole('button', { name: '検索', exact: true }).click();
        await expect(batch.getByRole('checkbox', { name: /\d行を選択/ })).toHaveCount(2);
        await batch.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
        await batch.getByRole('button', { name: '選択した対象を編集' }).click();
      };
      await enterBatch();
      await batch.getByRole('textbox', { name: '1行 数量', exact: true }).fill('9');
      await batch.getByRole('textbox', { name: '2行 数量', exact: true }).fill('11');
      await batch.getByRole('button', { name: '更新', exact: true }).click();
      await settled(page);
      await expect(
        batch.getByRole('alert').filter({ hasText: 'O01 batch rejected' }),
      ).toBeVisible();
      expect(snapshot()).toEqual(batchBaseline);
      // An AU write races another member of the selected set after one row was written.
      await batch.getByRole('textbox', { name: '1行 数量', exact: true }).fill('5');
      await batch.getByRole('button', { name: '更新', exact: true }).click();
      await settled(page);
      // XF110_SubList.java:1398–1410,1449–1459 rolls back and closes on
      // a failed UPDATE, unlike a recoverable BU rejection on the same offer.
      await expect(
        page.getByRole('alert').filter({ hasText: '子の処理でレコードが変更されています' }),
      ).toBeVisible();
      await expect(batch).toHaveCount(0);
      expect(snapshot()).toEqual(batchBaseline);
      await enterBatch(true);
      await batch.getByRole('textbox', { name: '1行 数量', exact: true }).fill('12');
      await batch.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
      await settled(page);
      await expect(batch.getByRole('status')).toContainText('業務データは未保存');
      expect(snapshot()).toEqual(batchBaseline);
      await batch.getByRole('button', { name: '閉じて戻る', exact: true }).click();
      await expect(batch).toHaveCount(0);
      await settled(page);
      expect(snapshot()).toEqual(batchBaseline);
      await enterBatch(true);
      await batch.getByRole('textbox', { name: '1行 数量', exact: true }).fill('12');
      await batch.getByRole('textbox', { name: '2行 数量', exact: true }).fill('11');
      await batch.getByRole('button', { name: '更新', exact: true }).click();
      await expect(batch).toHaveCount(0);
      expect(
        (await read(page, base, f.batch.edit.id, { TENANT: '2026', ID: '1' }))[
          f.batch.table.id + '.COUNT'
        ],
      ).toBe('11');
      expect(
        (await read(page, base, f.batch.edit.id, { TENANT: '2026', ID: '3' }))[
          f.batch.table.id + '.COUNT'
        ],
      ).toBe('3');
    });

    test('XF310 discard, late rejection, CHECK, child conflict, commit and same-runner PDF/XLSX', async ({
      page,
    }) => {
      const { id, active, base, snapshot } = await project(page);
      const runtime = await openRun(page, id);
      const aggregateBaseline = snapshot();
      const enterAggregate = async () => {
        await runtime.getByRole('button', { name: new RegExp(f.prefix + '_BATCH') }).click();
        await page.getByRole('button', { name: /2026 \/ P9 \/ Initial journey/ }).click();
      };
      await enterAggregate();
      await page.getByLabel('プロジェクト名', { exact: true }).fill('Discarded aggregate header');
      const line = page.getByRole('region', { name: '明細行 1', exact: true });
      await line.getByLabel('作業名', { exact: true }).fill('Discarded aggregate line');
      page.once('dialog', (dialog) => dialog.accept());
      await runtime.getByRole('button', { name: new RegExp(f.list.id) }).click();
      await settled(page);
      expect(snapshot()).toEqual(aggregateBaseline);
      await enterAggregate();
      await page.getByLabel('プロジェクト名', { exact: true }).fill('late-reject');
      await line.getByLabel('作業名', { exact: true }).fill('Journey saved line');
      const rejectedSave = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          /\/runs\/[^/]+\/reply$/.test(response.url()) &&
          response.request().postDataJSON().action === 'save',
      );
      await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
      const rejected = await (await rejectedSave).json();
      expect(rejected).toMatchObject({
        status: 'completed',
        result: { RETURN_CODE: '99' },
        commits: 0,
      });
      expect(rejected.errorDiagnostics.join('\n')).toContain('O01 aggregate late rejection');
      expect(rejected.aggregateSaved).toBeUndefined();
      await expect(page.locator('.aggregate-editor')).toHaveCount(0);
      await settled(page);
      expect(snapshot()).toEqual(aggregateBaseline);
      await enterAggregate();
      await page.getByLabel('プロジェクト名', { exact: true }).fill('Journey saved header');
      await page.getByRole('button', { name: '入力を確認', exact: true }).click();
      await expect(page.getByRole('alert')).toContainText('まだ保存していません');
      await settled(page);
      expect(snapshot()).toEqual(aggregateBaseline);
      const concurrentTab = randomUUID();
      const task = await (
        await page.request.post(base + '/execute/' + f.prefix + '_TASK_EDIT/record', {
          headers: { 'X-Xtea-Tab': concurrentTab },
          data: { YEAR: '2026', OWNER: 'P9', SEQ: '1' },
        })
      ).json();
      const concurrent = await page.request.put(
        base + '/execute/' + f.prefix + '_TASK_EDIT/records',
        {
          headers: recordAttemptHeaders({ 'X-Xtea-Tab': concurrentTab }),
          data: {
            definitionRevision: active.activeRevision,
            key: task.key,
            revision: task.revision,
            values: { LABEL: 'Concurrent committed line' },
          },
        },
      );
      expect(concurrent.ok(), await concurrent.text()).toBe(true);
      // The concurrent commit is the baseline, not the pre-race rows/revisions/audit.
      const afterConcurrentCommit = snapshot();
      await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
      await expect(page.getByRole('alert')).toContainText('別の画面');
      await settled(page);
      expect(snapshot()).toEqual(afterConcurrentCommit);
      page.once('dialog', (dialog) => dialog.accept());
      await page.getByRole('button', { name: '最新版を読み込む', exact: true }).click();
      await expect(line.getByLabel('作業名', { exact: true })).toHaveValue(
        'Concurrent committed line',
      );
      await page.getByLabel('プロジェクト名', { exact: true }).fill('Journey saved header');
      await line.getByLabel('作業名', { exact: true }).fill('Journey saved line');
      await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
      await expect(
        page.getByRole('status').filter({ hasText: 'まとめて保存しました' }),
      ).toBeVisible();
      await settled(page);
      // SAVE reopens the aggregate in the original Session. Verify the durable
      // write from another Session without changing the runner used for output.
      const saved = await read(
        page,
        base,
        f.prefix + '_TASK_EDIT',
        { YEAR: '2026', OWNER: 'P9', SEQ: '1' },
        { 'X-Xtea-Tab': randomUUID() },
      );
      expect(saved[f.prefix + '_TASK.LABEL']).toBe('Journey saved line');
      // Start the next function on this very runner, from the saved screen.
      const committed = snapshot();
      await output(page);
      expect(snapshot()).toEqual(committed);
    });

    async function output(page: Page) {
      await runner(page)
        .getByRole('button', { name: new RegExp(f.output.id) })
        .click();
      await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
      const dialog = page.getByRole('dialog', { name: f.list.name, exact: true });
      await expect(dialog.getByText('Journey saved header', { exact: true })).toBeVisible();
      let pending = page.waitForEvent('download');
      await dialog.getByRole('button', { name: 'Excelへ出力', exact: true }).click();
      expect(
        readXlsx(readFileSync((await (await pending).path())!))['xl/worksheets/sheet1.xml'],
      ).toContain('Journey saved header');
      await settled(page);
      await pressKey(dialog, 'Escape');
      await expect(dialog).toHaveCount(0);
      // The caller publishes PDF outputs outside the child modal, after return.
      const pdf = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
      await expect(pdf).toBeVisible();
      pending = page.waitForEvent('download');
      await pdf.click();
      expect((await inspectPdf(readFileSync((await (await pending).path())!))).text).toContain(
        'Journey saved header',
      );
    }

    test('UI backup, validation, whole restore and reload equality', async ({ page }) => {
      const { id, active, base, snapshot } = await project(page);
      const header = await read(page, base, f.prefix + '_PROJECT_EDIT', {
        TENANT: '2026',
        CODE: 'P9',
      });
      expect(header[f.prefix + '_PROJECT.TITLE']).toBe('Journey saved header');
      const detail = await read(page, base, f.prefix + '_TASK_EDIT', {
        YEAR: '2026',
        OWNER: 'P9',
        SEQ: '1',
      });
      expect(detail[f.prefix + '_TASK.LABEL']).toBe('Journey saved line');
      await openRun(page, id);
      const archived = snapshot();
      const download = page.waitForEvent('download');
      await page
        .getByRole('button', { name: 'プロジェクト全体をバックアップ', exact: true })
        .click();
      const bytes = readFileSync((await (await download).path())!);
      await page.goto('/#/');
      await page.getByRole('button', { name: 'バックアップから復元', exact: true }).click();
      await chooseFiles(page.getByLabel('プロジェクトバックアップ', { exact: true }), {
        name: 'journey.json',
        mimeType: 'application/json',
        buffer: bytes,
      });
      await expect(page.getByRole('region', { name: '復元の検証結果' })).toBeVisible();
      await page.getByLabel('新しいプロジェクトに復元することを確認しました').check();
      await page.getByRole('button', { name: '新しいプロジェクトに復元', exact: true }).click();
      await expect(page).toHaveURL(/#\/projects\/[a-f\d-]+$/);
      const restored = page.url().split('/').at(-1)!;
      expect(restored).not.toBe(id);
      writeFileSync(
        restoreFile(),
        serialize({ original: id, restored, archived, applicationAtBackup: active }),
        { flag: 'wx' },
      );
      await reloadSettled(page);
      expect(await application(page, restored)).toEqual(active);
      expect(snapshot(restored)).toEqual(archived);
    });

    test('restored caller repeats real outputs without writes', async ({ page }) => {
      const { restored, snapshot, archived } = await restoredState(page);
      await page.goto('/#/projects/' + restored);
      await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
      await settled(page);
      await expect(page.getByTestId('launch-identity')).toBeVisible();
      await output(page);
      // Both projects are unchanged by restored read-only output.
      expect(snapshot(restored)).toEqual(archived);
      expect(snapshot()).toEqual(archived);
    });

    test('restored numbering advances independently of the original', async ({ page }) => {
      const { active, restored, snapshot, archived } = await restoredState(page);
      // The restored independent reservation journal must not allocate P9 again.
      const next = await (
        await page.request.post(
          '/api/projects/' + restored + '/execute/' + f.numbers.launch.id + '/start',
          {
            data: {
              requestId: randomUUID(),
              definitionRevision: active.activeRevision,
              parameters: {},
            },
          },
        )
      ).json();
      expect(next.status, next.error).toBe('completed');
      expect(next.result.Number).toBe('P1');
      expect(snapshot()).toEqual(archived);
    });
  });
}

test('O01 design-only: UI editing/save/reload retains a model without DB application', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'O01 design only' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: {
          revision: 0,
          definition: {
            formatVersion: 2,
            documents: [newDocument('design', 'UnappliedSketch', '設計だけ')],
            mappings: [],
          },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id);
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByLabel('テーブル名', { exact: true }).fill('設計専用テーブル');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
  await reloadSettled(page);
  await expect(
    page.locator('.model-table-name').getByText('設計専用テーブル', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: '実行に適用', exact: true })).toBeDisabled();
  const state = await (await page.request.get(base + '/application')).json();
  expect(state.activeRevision).toBeNull();
  const db = openDatabase(resolve(e2eDataRoot(), project.id, 'data.sqlite3'));
  try {
    expect(
      db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'app_%'").all(),
    ).toEqual([]);
  } finally {
    db.close();
  }
});
