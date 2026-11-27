import { recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { test, expect } from './support/runtime-test';
import { recordContinuationFixture } from '../fixtures/record-continuation';
import { recordDetailFixture } from '../fixtures/record-detail-numbering';
import { recordSuccessorFixture } from '../fixtures/record-successor';
import { inspectPdf } from '../fixtures/pdf-inspection';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase } from '../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';
import { reloadSettled, settled } from './support/settle';
import { readRecords } from './support/read-records';

test('Editor persists composite detail numbering and browser copy/repeat leaves the source intact', async ({
  page,
}) => {
  const f = recordDetailFixture('BrowserLines');
  delete f.table.attributes.DetailRowNumberAuto;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '明細行番号と複写' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
  await page.getByLabel('明細行番号を自動採番する', { exact: true }).check();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
    .toBe(2);
  await reloadSettled(page);
  await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
  await expect(page.getByLabel('明細行番号を自動採番する', { exact: true })).toBeChecked();
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: 'バックアップを作成して、保存した定義を実行に適用しました。' }),
  ).toBeVisible();
  // Definition activation can bootstrap the browser tab concurrently with setup.
  // Seed through a separate Session, then navigate only after that write settles.
  expect(
    (
      await page.request.post(base + '/execute/' + f.seed.id + '/records', {
        headers: recordSeedHeaders({ 'X-Xtea-Tab': crypto.randomUUID() }),
        data: { definitionRevision: 2, values: { ORG: 'O', GROUP: 'G', LABEL: '原本' } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
  await page
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: '原本', exact: true }) })
    .getByRole('button', { name: '複写', exact: true })
    .click();
  await settled(page);
  let dialog = page.getByRole('dialog', { name: f.form.name + 'を複写', exact: true });
  await expect(dialog.getByLabel('行番号', { exact: true })).toHaveValue('');
  await expect(dialog.getByLabel('行番号', { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel('名称', { exact: true })).toHaveValue('原本');
  await expect(dialog.getByLabel('初期値', { exact: true })).toHaveValue('1');
  await dialog.getByLabel('名称', { exact: true }).fill('複写した行');
  await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await settled(page);
  const choice = page.getByRole('dialog', { name: '続けて登録', exact: true });
  await expect(choice).toBeVisible();
  await reloadSettled(page);
  await choice.getByRole('button', { name: '続けて登録', exact: true }).click();
  await settled(page);
  dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
  await expect(dialog.getByLabel('行番号', { exact: true })).toHaveValue('');
  await expect(dialog.getByLabel('名称', { exact: true })).toHaveValue('複写した行');
  await dialog.getByLabel('名称', { exact: true }).fill('連続した行');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await choice.getByRole('button', { name: '終了する', exact: true }).click();
  const data = await readRecords(page, base + '/execute/' + f.form.id + '/records', {
    settle: true,
  });
  expect(
    data.records.map((row: { values: Record<string, string> }) => [
      row.values[f.table.id + '.LINE'],
      row.values[f.table.id + '.LABEL'],
    ]),
  ).toEqual([
    ['1', '原本'],
    ['2', '複写した行'],
    ['3', '連続した行'],
  ]);
});

for (const type of ['XF110', 'XF310'] as const)
  for (const outcome of ['save', 'cancel', 'error'])
    test(`${type} configured successor ${outcome}: committed insertion, retained child and parent result`, async ({
      page,
    }) => {
      const f = recordSuccessorFixture('BrowserAfter' + type + outcome, type);
      f.form.attributes = {};
      if (outcome === 'error')
        f.child.scripts.push(
          f.script('read-failure', 'AR', 'AR()', `throw Error('browser successor failed');`),
        );
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: type + ' successor' } })
      ).json();
      const base = '/api/projects/' + project.id;
      expect(
        (
          await page.request.put(base + '/application', {
            data: { revision: 0, definition: f.definition },
          })
        ).ok(),
      ).toBe(true);
      await page.goto('/#/projects/' + project.id + '/editor');
      await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
      await page.getByLabel('登録後に続けて入力する', { exact: true }).check();
      await page.getByLabel('登録後に開く機能', { exact: true }).selectOption(f.child.id);
      await page.getByRole('button', { name: '設計を保存', exact: true }).click();
      await expect
        .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
        .toBe(2);
      await reloadSettled(page);
      await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
      await expect(page.getByLabel('登録後に開く機能', { exact: true })).toHaveValue(f.child.id);
      await expect(page.getByLabel('登録後に続けて入力する', { exact: true })).toBeChecked();
      await page.getByRole('button', { name: '実行に適用', exact: true }).click();
      await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
      await expect(page.getByRole('button', { name: new RegExp(f.form.id) })).toBeVisible();
      await page.goto('/#/projects/' + project.id + '/run');
      await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
      await page.getByRole('button', { name: '新規登録', exact: true }).click();
      const form = page.getByRole('dialog', { name: f.form.name + 'を登録', exact: true });
      await form.getByLabel('年度', { exact: true }).fill('2026');
      await form.getByLabel('コード', { exact: true }).fill('NEW');
      await form.getByLabel('プロジェクト名', { exact: true }).fill('inserted header');
      await form.getByRole('button', { name: '保存する', exact: true }).click();
      await settled(page);
      // Common child waits deny competing HTTP runtime requests. Inspect durable rows
      // from a separate, read-only connection, not the running execution's connection.
      const read = () => {
        const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
        try {
          return db
            .prepare('SELECT TITLE FROM ' + quote(physicalTable(db, f.document.id, f.table.id)))
            .get()!.TITLE;
        } finally {
          db.close();
        }
      };
      await expect(page.getByRole('dialog', { name: '続けて登録', exact: true })).toHaveCount(0);
      let dialog = page.getByRole('dialog', {
        name: outcome === 'error' ? '登録後の処理' : f.child.name,
        exact: true,
      });
      await expect(dialog).toBeVisible();
      expect(read()).toBe('inserted header');
      let finalButton;
      if (outcome === 'error') {
        await expect(dialog).toContainText('登録は完了');
        await expect(dialog).toContainText('browser successor failed');
        finalButton = dialog.getByRole('button', { name: '閉じる', exact: true }).last();
      } else if (outcome === 'cancel') {
        finalButton = dialog.getByRole('button', { name: '閉じる', exact: true }).first();
      } else {
        if (type === 'XF110') {
          await dialog.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
          await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
          await dialog
            .getByRole('textbox', { name: '1行 プロジェクト名', exact: true })
            .fill('child update');
          await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
          finalButton = dialog.getByRole('button', { name: '更新', exact: true });
        } else {
          await expect(dialog.getByLabel('プロジェクト名', { exact: true })).toHaveValue(
            'inserted header',
          );
          await expect(dialog.getByLabel('作業名', { exact: true })).toHaveValue('inserted detail');
          await dialog.getByLabel('プロジェクト名', { exact: true }).fill('child update');
          await dialog.getByLabel('作業名', { exact: true }).fill('child detail');
          await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
          finalButton = dialog.getByRole('button', { name: 'まとめて保存', exact: true });
        }
        expect(read()).toBe('inserted header');
        await reloadSettled(page);
        dialog = page.getByRole('dialog', { name: f.child.name, exact: true });
        await expect(dialog).toBeVisible();
        await page.screenshot({
          path: '.scratch/record-successor-' + type + '.png',
          fullPage: true,
        });
      }
      const response = page.waitForResponse(
        (response) =>
          response.url().includes('/runs/') &&
          response.url().endsWith('/reply') &&
          response.request().method() === 'POST',
      );
      await finalButton.click();
      const result = await (await response).json();
      expect(result.status, result.error).toBe('completed');
      expect(result.result).toMatchObject({ RETURN_CODE: '10', TENANT: 2026, CODE: 'NEW' });
      expect(result.result).not.toHaveProperty('CHILD_ONLY');
      // XF310.java:1764–1769 commits the successful CHECK tail too, even
      // without generated DML. The legacy path does not count this receipt.
      expect(result.commits).toBe(outcome === 'save' ? 3 : 1);
      expect(read()).toBe(outcome === 'save' ? 'child update' : 'inserted header');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    });

for (const type of ['XF290', 'XF390'] as const)
  for (const outcome of [
    'success',
    'cancel',
    'headerCancel',
    '99',
    'error',
    'commitError',
    'renderError',
  ] as const)
    test(`${type} report successor ${outcome}: durable insertion, child output/checkpoint and parent 10 in browser`, async ({
      page,
    }) => {
      const f = recordSuccessorFixture('BrowserReport' + type + outcome, type);
      f.form.attributes = {};
      (type === 'XF390' && outcome !== 'headerCancel' ? f.detail : f.table).scripts.push(
        f.script(
          'report-outcome',
          'AR',
          'AR()',
          `
        ${type === 'XF390' && outcome !== 'headerCancel' ? `if(String(${f.detail.id}_YEAR.value)!=='2026' || String(${f.detail.id}_OWNER.value).trim()!=='NEW' || String(${f.detail.id}_LABEL.value)!=='inserted detail') throw Error('inserted detail missing');` : ''}
        var op=instance.createTableOperator('Insert','${f.log.id}');op.addValue('ID','REPORT');op.execute();
        ${outcome === 'commitError' ? "instance.commit();op=instance.createTableOperator('Insert','" + f.log.id + "');op.addValue('ID','PENDING');op.execute();" : ''}
        var dialog=session.getOptionDialog();dialog.addOption('Resume report');dialog.request('Report checkpoint');
        ${outcome === '99' ? "instance.returnMap.put('RETURN_CODE','99');" : ''}
        ${outcome === 'cancel' || outcome === 'headerCancel' ? "instance.cancelWithMessage('report cancelled');" : ''}
        ${outcome === 'error' || outcome === 'commitError' ? "throw Error('browser report failed');" : ''}
      `,
        ),
      );
      // Missing-font refusal follows report rollback/Map99, not host-terminal
      // cancellation (XF290315–354 / XF390493–532; reviewed I07 policy).
      if (outcome === 'renderError') f.child.phrases![0]!.attributes.FontID = 'missing-font';
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: 'Report successor ' + outcome } })
      ).json();
      const base = '/api/projects/' + project.id;
      expect(
        (
          await page.request.put(base + '/application', {
            data: { revision: 0, definition: f.definition },
          })
        ).ok(),
      ).toBe(true);
      await page.goto('/#/projects/' + project.id + '/editor');
      await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
      await page.getByLabel('登録後に続けて入力する', { exact: true }).check();
      await page.getByLabel('登録後に開く機能', { exact: true }).selectOption(f.child.id);
      await page.getByRole('button', { name: '設計を保存', exact: true }).click();
      await expect
        .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
        .toBe(2);
      await reloadSettled(page);
      await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
      await expect(page.getByLabel('登録後に開く機能', { exact: true })).toHaveValue(f.child.id);
      await page.getByRole('button', { name: '実行に適用', exact: true }).click();
      await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
      await expect(page.getByRole('button', { name: new RegExp(f.form.id) })).toBeVisible();
      await page.goto('/#/projects/' + project.id + '/run');
      await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
      await page.getByRole('button', { name: '新規登録', exact: true }).click();
      const form = page.getByRole('dialog', { name: f.form.name + 'を登録', exact: true });
      await form.getByLabel('年度', { exact: true }).fill('2026');
      await form.getByLabel('コード', { exact: true }).fill('NEW');
      await form.getByLabel('プロジェクト名', { exact: true }).fill('inserted header');
      await form.getByRole('button', { name: '保存する', exact: true }).click();
      await settled(page);
      const read = () => {
        const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
        try {
          const rows = (table: string) =>
            db.prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, table))).all();
          return { header: rows(f.table.id), detail: rows(f.detail.id), log: rows(f.log.id) };
        } finally {
          db.close();
        }
      };
      const checkpoint = page.getByRole('dialog', { name: 'Report checkpoint', exact: true });
      await expect(checkpoint).toBeVisible();
      expect(read().header).toMatchObject([{ TITLE: 'inserted header' }]);
      expect(read().detail).toMatchObject([{ LABEL: 'inserted detail' }]);
      expect(read().log.map((row) => row.ID)).toEqual(outcome === 'commitError' ? ['REPORT'] : []);
      await expect(page.getByRole('dialog', { name: '続けて登録', exact: true })).toHaveCount(0);
      await reloadSettled(page);
      await expect(checkpoint).toBeVisible();
      const replied = page.waitForResponse((response) =>
        /\/runs\/[^/]+\/reply$/.test(response.url()),
      );
      await checkpoint.getByRole('button', { name: 'Resume report', exact: true }).click();
      let result = await (await replied).json();
      await settled(page);
      if (['error', 'commitError', 'renderError'].includes(outcome)) {
        const notice = page.getByRole('dialog', { name: '登録後の処理', exact: true });
        await expect(notice).toContainText('登録は完了');
        await expect(notice).toContainText(
          outcome === 'renderError' ? 'フォント' : 'browser report failed',
        );
        const closed = page.waitForResponse((response) =>
          /\/runs\/[^/]+\/reply$/.test(response.url()),
        );
        await notice.getByRole('button', { name: '閉じる', exact: true }).last().click();
        result = await (await closed).json();
      }
      expect(result.status, result.error).toBe('completed');
      expect(result.result).toMatchObject({ RETURN_CODE: '10', TENANT: 2026, CODE: 'NEW' });
      expect(result.result).not.toHaveProperty('FILE_NAME');
      expect(result.result).not.toHaveProperty('CHILD_ONLY');
      const childCommitted = ['success', 'cancel', 'headerCancel', 'commitError'].includes(outcome);
      expect(result.commits).toBe(childCommitted ? 2 : 1);
      expect(read().log.map((row) => row.ID)).toEqual(childCommitted ? ['REPORT'] : []);
      expect(read().header).toMatchObject([{ TITLE: 'inserted header' }]);
      expect(read().detail).toMatchObject([{ LABEL: 'inserted detail' }]);
      // XF390.java:181–199,499–509: authored Map99 is not an exception and
      // does not skip an otherwise valid render; it only skips the close commit.
      const hasPdf =
        outcome === 'success' || outcome === '99' || (type === 'XF390' && outcome === 'cancel');
      expect(result.outputs ?? []).toHaveLength(hasPdf ? 1 : 0);
      const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
      if (hasPdf) {
        await expect(link).toBeVisible();
        const download = page.waitForEvent('download');
        await link.click();
        const file = await download;
        expect(file.suggestedFilename()).toBe(result.outputs[0].name);
        const bytes = readFileSync((await file.path())!);
        expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
        const pdf = await inspectPdf(bytes);
        expect(pdf.text).toContain('2,026 / NEW / inserted header');
        if (type === 'XF390') expect(pdf.text).toContain('inserted detail');
      } else await expect(link).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(0);
    });

for (const afterInsert of [false, true]) {
  test(
    afterInsert
      ? 'insertion opens the configured child after commit, then returns to the list'
      : 'continuous registration survives reload and preserves the saved row when the next input is cancelled',
    async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const f = recordContinuationFixture(afterInsert ? 'After' : 'Continue');
      f.form.attributes = {};
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: '連続登録の検証' } })
      ).json();
      const base = '/api/projects/' + project.id;
      expect(
        (
          await page.request.put(base + '/application', {
            data: { revision: 0, definition: f.definition },
          })
        ).ok(),
      ).toBe(true);
      await page.goto('/#/projects/' + project.id + '/editor');
      await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
      await page.getByLabel('登録後に続けて入力する', { exact: true }).check();
      await page
        .getByLabel('入力時の案内', { exact: true })
        .fill('登録する名称を入力してください。');
      if (afterInsert)
        await page.getByLabel('登録後に開く機能', { exact: true }).selectOption(f.child.id);
      await page.getByRole('button', { name: '設計を保存', exact: true }).click();
      await expect
        .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
        .toBe(2);
      await reloadSettled(page);
      await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
      await expect(page.getByLabel('登録後に続けて入力する', { exact: true })).toBeChecked();
      await expect(page.getByLabel('入力時の案内', { exact: true })).toHaveValue(
        '登録する名称を入力してください。',
      );
      await expect(page.getByLabel('登録後に開く機能', { exact: true })).toHaveValue(
        afterInsert ? f.child.id : '',
      );
      await page.getByRole('button', { name: '実行に適用', exact: true }).click();
      await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
      await expect(page.getByRole('button', { name: new RegExp(f.form.id) })).toBeVisible();
      expect(
        (
          await page.request.post(base + '/execute/' + f.seed.id + '/records', {
            headers: recordSeedHeaders({ 'X-Xtea-Tab': crypto.randomUUID() }),
            data: {
              definitionRevision: 2,
              values: {
                IDNUMBER: 'PLAIN',
                NRCURRENT: '9',
                NRNUMDIGIT: '1',
                TXPREFIX: 'N',
                FGWITHCD: 'F',
              },
            },
          })
        ).ok(),
      ).toBe(true);
      await page.goto('/#/projects/' + project.id + '/run');
      await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
      await page.getByRole('button', { name: '新規登録', exact: true }).click();
      let dialog = page.getByRole('dialog');
      await dialog.getByLabel('名称', { exact: true }).fill('保存する記録');
      await dialog.getByRole('button', { name: '保存する', exact: true }).click();
      await settled(page);
      if (afterInsert) {
        dialog = page.getByRole('dialog', { name: f.child.name, exact: true });
        await expect(dialog.getByLabel('名称', { exact: true })).toHaveValue('保存する記録');
        await dialog.getByText('閉じる', { exact: true }).click();
        await expect(
          page.getByRole('cell', { name: '保存する記録', exact: true }).first(),
        ).toBeVisible();
      } else {
        const choice = page.getByRole('dialog', { name: '続けて登録', exact: true });
        await expect(choice).toContainText('登録しました。');
        await reloadSettled(page);
        await choice.getByRole('button', { name: '続けて登録', exact: true }).click();
        await settled(page);
        dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
        await expect(dialog.getByLabel('名称', { exact: true })).toHaveValue('保存する記録');
        await expect(dialog.getByLabel('番号', { exact: true })).toHaveValue('');
        await expect(dialog.getByLabel('検査回数', { exact: true })).toHaveValue('2');
        await dialog.getByLabel('名称', { exact: true }).fill('reject');
        await dialog.getByRole('button', { name: '保存する', exact: true }).click();
        await expect(dialog).toContainText('この名称は登録できません');
        await page.setViewportSize({ width: 390, height: 844 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await page.screenshot({ path: '.scratch/record-continuation-mobile.png', fullPage: true });
        await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
        await expect(page.getByRole('status')).toContainText('登録処理は取り消されました。');
      }
      const data = await readRecords(page, base + '/execute/' + f.form.id + '/records', {
        settle: true,
      });
      expect(data.records).toHaveLength(1);
      expect(data.records[0].values[f.table.id + '.LABEL']).toBe('保存する記録');
      expect(errors).toEqual([]);
    },
  );
}
