import { recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { test, expect } from './support/runtime-test';
import { join, resolve } from 'node:path';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { inspectPdf } from '../fixtures/pdf-inspection';
import { readRecords } from './support/read-records';
import { openDatabase } from '../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';
import {
  recordControlsFixture,
  addRecordControlPromptOwner,
} from '../fixtures/r14-record-controls';
import { recordDetailFixture } from '../fixtures/record-detail-numbering';
import { recordControlReviewFixture } from '../fixtures/r14-control-review';
import { importLegacyFiles, applicationFromLegacy } from '@xtea/legacy-import';
import { newField, newFunction } from '@xtea/model';
import {
  recordImagesFixture,
  addImageReportPrompt,
  addImageNumbering,
} from '../fixtures/r14-record-images';
import { DatabaseSync } from 'node:sqlite';
import { assetImageFixture } from '../fixtures/project-assets';
import {
  recordReportControlsFixture,
  recordReportControlSeeds,
} from '../fixtures/r14-record-report';
import { chooseFiles, pressKey, reloadSettled, settled, startAndSettle } from './support/settle';

test('XF200 list choices cannot clear a hidden dependent key on a disabled tab', async ({
  page,
}) => {
  const f = recordControlsFixture('BrowserDisabledList');
  f.table.scripts = [];
  f.form.fields.find((item) => item.source.endsWith('.CODE'))!.tab = 'extra';
  f.root.scripts[0]!.text = `instance.parmMap.put('ID','A'); instance.parmMap.put('INSTANCE_MODE','EDIT');
    instance.parmMap.put('DISABLED_TAB_LIST','2'); instance.callFunction('${f.form.id}');`;
  const seed = newFunction(f.document.id + '_Seed', f.table, 'XF200');
  f.document.functions.push(seed);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Disabled list dependency' } })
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
  for (const [fn, values] of [
    [f.catalogEdit, { GROUP: 'A', CODE: '1', LABEL: 'Blocked choice' }],
    [f.catalogEdit, { GROUP: 'A', CODE: '2', LABEL: 'Locked choice' }],
    [seed, { ID: 'A', TITLE: 'before', GROUP: 'A', STATE: 'new', CODE: '2' }],
  ] as const)
    expect(
      (
        await page.request.post(base + '/execute/' + fn.id + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(f.root.id) }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
  await expect(dialog.getByRole('tab', { name: '連絡先', exact: true })).toBeDisabled();
  const list = dialog.getByLabel('参照候補', { exact: true });
  await expect(list.getByRole('option', { name: 'Blocked choice' })).toHaveCount(0);
  await expect(list).toHaveValue('1');
  await list.selectOption('0');
  await expect(list).toHaveValue('0');
  await reloadSettled(page);
  await expect(list).toHaveValue('0');
  await expect(list.getByRole('option', { name: 'Locked choice' })).toBeAttached();
  await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
  await expect(dialog).toBeHidden();
});

for (const legacy of [false, true])
  for (const caller of [false, true])
    test(`R14 XF390 ${legacy ? 'legacy imported' : 'modern Web'} ${caller ? 'caller and child' : 'prompt child'} preserves controls across 00/cancel01/99, nested child, retry and reload`, async ({
      page,
    }) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const f = recordReportControlsFixture('BrowserReport' + legacy + caller, legacy, caller);
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: 'R14 XF390 controls' } })
      ).json();
      const base = '/api/projects/' + project.id;
      expect(
        (
          await page.request.put(base + '/application', {
            data: { revision: 0, definition: f.definition },
          })
        ).ok(),
      ).toBe(true);
      const persisted = await (await page.request.get(base + '/application')).json();
      expect(persisted.definition.documents).toEqual(f.definition.documents);
      if (legacy)
        expect(
          persisted.definition.documents[0].functions.find(
            (fn: { id: string }) => fn.id === f.report.id,
          ).attributes.FutureLegacy,
        ).toBe('R14 retained');
      expect(
        (
          await page.request.post(base + '/application/apply', {
            data: { revision: 1, documentId: f.document.id },
          })
        ).ok(),
      ).toBe(true);
      for (const [fn, values] of recordReportControlSeeds(f)) {
        const seeded = await page.request.post(base + '/execute/' + fn + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        });
        expect(seeded.ok(), await seeded.text()).toBe(true);
      }
      await page.goto('/#/projects/' + project.id + '/run');
      const started = page.waitForResponse((r) => r.url().endsWith('/' + f.startId + '/start'));
      await page.getByRole('button', { name: '処理を開始', exact: true }).click();
      const initial = await (await started).json();
      const current = async () =>
        await (await page.request.get(base + '/execute/runs/' + initial.id)).json();
      const parent = page.getByRole('dialog', { name: f.form.name, exact: true });
      await parent.getByRole('tab', { name: '日付と数値', exact: true }).click();
      await parent.getByLabel('年月', { exact: true }).fill('2026-12');
      await parent.getByRole('tab', { name: '連絡先', exact: true }).click();
      await parent.getByLabel('件名', { exact: true }).fill('draft');
      await parent.getByLabel('複数行', { exact: true }).fill('draft survives null\nsecond line');
      await parent.getByRole('button', { name: '入力を確認', exact: true }).click();
      const trace = (await current()).pending.dialog.values[f.table.id + '.TRACE'];
      const report = page.getByRole('dialog', { name: 'R14 report exchange', exact: true });
      for (const outcome of ['cancel01', '99', '10', 'key', 'locked', 'disabled', '00', 'nested']) {
        await parent.getByLabel('検索入力', { exact: true }).fill(outcome);
        await parent.getByRole('button', { name: '検索入力を検索して選択', exact: true }).click();
        await expect(report.getByLabel('Report value', { exact: true })).toHaveValue(outcome);
        await reloadSettled(page);
        await expect(report.getByLabel('Report value', { exact: true })).toHaveValue(outcome);
        await report
          .getByRole('button', {
            name: outcome === 'cancel01' ? 'キャンセル' : '確定',
            exact: true,
          })
          .click();
        if (outcome === 'nested') {
          const child = page.getByRole('dialog', { name: f.child.name, exact: true });
          await child.getByRole('tab', { name: 'Child tab', exact: true }).click();
          await child.getByLabel('Child text', { exact: true }).fill('child draft');
          await child.getByRole('button', { name: '入力を確認', exact: true }).click();
          await reloadSettled(page);
          await expect(child.getByLabel('Child text', { exact: true })).toHaveValue('child draft');
          await child.getByRole('button', { name: '閉じる', exact: true }).click();
        }
        const success = ['00', 'nested'].includes(outcome);
        await expect(parent.getByLabel('検索入力', { exact: true })).toHaveValue(
          success ? 'returned XF390' : outcome,
        );
        await expect(parent.getByRole('tab', { name: '連絡先', exact: true })).toHaveAttribute(
          'aria-selected',
          'true',
        );
        await expect(parent.getByLabel('複数行', { exact: true })).toHaveValue(
          'draft survives null\nsecond line',
        );
        await expect(parent.getByLabel('電話', { exact: true })).toHaveValue(
          success ? '' : '0312345678',
        );
        await expect(parent.getByLabel('件名', { exact: true })).toHaveValue('draft');
        await expect(parent.getByLabel('リンク', { exact: true })).toBeDisabled();
        await expect(parent.getByLabel('未知の入力', { exact: true })).toHaveCount(0);
        const state = await current();
        expect(state.pending.dialog.values[f.table.id + '.TRACE']).toBe(trace);
        expect(state.pending.dialog.values[f.table.id + '.CODE']).toBe(success ? '2' : '1');
        if (['key', 'locked', 'disabled'].includes(outcome))
          await expect(parent.getByRole('alert').first()).toBeVisible();
        for (const field of ['CODE', 'LOCKED', 'LINK', 'UNKNOWN']) {
          const rejected = await page.request.post(
            base + '/execute/runs/' + initial.id + '/reply',
            {
              data: {
                stepId: state.pending.stepId,
                action: 'check',
                values: {
                  [f.table.id + '.SEARCH']: 'must not apply',
                  [f.table.id + '.' + field]: 'forged',
                },
              },
            },
          );
          expect(rejected.status()).toBe(422);
        }
        await parent.getByRole('tab', { name: '状態と候補', exact: true }).click();
        await expect(parent.getByText('保持された警告', { exact: true })).toBeVisible();
        await expect(parent.getByLabel('ルール管理値', { exact: true })).toBeDisabled();
        await expect(parent.getByLabel('状態', { exact: true })).toHaveCSS(
          'color',
          'rgb(0, 0, 255)',
        );
        await expect(parent.getByLabel('状態', { exact: true }).locator('option')).toHaveText([
          '選択してください',
          'new',
          'done',
        ]);
        await parent.getByRole('tab', { name: '連絡先', exact: true }).click();
      }
      await parent.getByLabel('件名', { exact: true }).fill('reject');
      await parent.getByRole('button', { name: '保存する', exact: true }).click();
      await expect(parent.getByRole('alert').first()).toContainText('登録できません');
      await reloadSettled(page);
      await expect(parent.getByLabel('件名', { exact: true })).toHaveValue('reject');
      await parent.getByLabel('件名', { exact: true }).fill('accepted');
      await parent.getByRole('button', { name: '入力を確認', exact: true }).click();
      await reloadSettled(page);
      await expect(parent.getByLabel('検索入力', { exact: true })).toHaveValue('returned XF390');
      await expect(parent.getByLabel('複数行', { exact: true })).toHaveValue(
        'draft survives null\nsecond line',
      );
      await parent.getByRole('button', { name: '保存する', exact: true }).click();
      await expect(parent).toHaveCount(0);
      await expect.poll(async () => (await current()).status).toBe('completed');
      expect((await current()).result).toMatchObject({
        SAVED_TITLE: 'accepted',
        SAVED_SEARCH: 'returned XF390',
        SAVED_PHONE: '',
        SAVED_NOTE: 'draft survives null\nsecond line',
        SAVED_YM: '202612',
        SAVED_CODE: '2',
      });
      const links = page.getByRole('link', { name: /PDFをダウンロード/ });
      await expect(links.first()).toBeVisible();
      const download = page.waitForEvent('download');
      await links.first().click();
      const pdf = await inspectPdf(readFileSync((await (await download).path())!));
      expect(pdf.text).toContain('R14 report bytes');
      expect(pdf.text).toContain('R14 detail bytes');
      const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
      try {
        expect(
          db
            .prepare(
              'SELECT SEARCH,NOTE,CODE FROM ' + quote(physicalTable(db, f.document.id, f.table.id)),
            )
            .get(),
        ).toMatchObject({
          SEARCH: 'returned XF390'.padEnd(30),
          NOTE: 'draft survives null\nsecond line',
          CODE: '2'.padEnd(4),
        });
        expect(
          db
            .prepare(
              'SELECT ID FROM ' +
                quote(physicalTable(db, f.document.id, f.log.id)) +
                " WHERE ID='READ'",
            )
            .all(),
        ).toHaveLength(1);
      } finally {
        db.close();
      }
      expect(errors).toEqual([]);
    });

test('I04 R14 real-applied record reference choices come from a sub-DB', async ({ page }) => {
  const temporary = mkdtempSync(join(tmpdir(), 'i04-r14-subdb-'));
  try {
    const f = recordControlsFixture('RemoteRecordChoices');
    f.document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
    f.catalog.attributes = { DB: 'READ' };
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Remote record choices' } })
    ).json();
    const base = '/api/projects/' + project.id;
    let response = await page.request.put(base + '/application', {
      data: { revision: 0, definition: f.definition },
    });
    expect(response.ok(), await response.text()).toBe(true);
    const source = join(temporary, 'source.sqlite');
    const db = new DatabaseSync(source);
    db.exec(
      `CREATE TABLE "${f.catalog.id}"("GROUP" TEXT NOT NULL,CODE TEXT NOT NULL,LABEL TEXT,PRIMARY KEY("GROUP",CODE))`,
    );
    const insert = db.prepare(`INSERT INTO "${f.catalog.id}" VALUES(?,?,?)`);
    insert.run('A'.padEnd(2), '1'.padEnd(4), 'Snapshot one'.padEnd(30));
    insert.run('A'.padEnd(2), '2'.padEnd(4), 'Snapshot two'.padEnd(30));
    insert.run('B'.padEnd(2), '3'.padEnd(4), 'Other group'.padEnd(30));
    db.close();
    const binding = JSON.parse(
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
      ),
    );
    const snapshot = join(e2eDataRoot(), project.id, binding.file);
    const before = readFileSync(snapshot);
    const plan = await (await page.request.get(base + '/application/plan/' + f.document.id)).json();
    response = await page.request.post(base + '/application/apply', {
      data: {
        revision: 1,
        documentId: f.document.id,
        planToken: plan.planToken,
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    response = await page.request.post(base + '/execute/' + f.form.id + '/records', {
      headers: recordSeedHeaders(),
      data: {
        definitionRevision: 1,
        values: { ID: 'A', TITLE: 'before', STATE: 'new', GROUP: 'A' },
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    await page.goto('/#/projects/' + project.id + '/run');
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    const dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
    const choices = dialog.getByLabel('参照候補', { exact: true });
    await expect(choices.locator('option')).toContainText(['Snapshot one', 'Snapshot two']);
    await expect(choices.getByRole('option', { name: 'Other group', exact: true })).toHaveCount(0);
    await choices.selectOption({ label: 'Snapshot two' });
    await expect(choices).toHaveValue('2');
    await dialog.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(readFileSync(snapshot)).toEqual(before);
    const inspect = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
    try {
      expect(
        String(
          inspect
            .prepare('SELECT CODE FROM ' + quote(physicalTable(inspect, f.document.id, f.table.id)))
            .get()!.CODE,
        ).trim(),
      ).toBe('2');
    } finally {
      inspect.close();
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('Web layout editing and retained tab/control flow includes dependent choices, scalar options, input and prompt waits, retry and reload', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const f = recordControlsFixture('BrowserControls');
  f.form.fields.find((item) =>
    item.options.includes('PROMPT_LIST'),
  )!.options += `,PROMPT_CALL(${f.root.id})`;
  f.root.scripts[0]!.text += `var inspect=instance.createTableOperator('Select','${f.table.id}');inspect.addKeyValue('ID','A');inspect.next();
    ['YM','FY','MS','ZERO','RATE','TIME','PHONE','ZIP','NOTE','SEARCH','EXACT','CODE','UNKNOWN'].forEach(function(id){instance.returnMap.put('SAVED_'+id,inspect.getValueOf(id));});`;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'タブと入力の検証' } })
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
  await page.getByRole('button', { name: 'タブを追加', exact: true }).click();
  await page.getByLabel('タブ 4 の名前', { exact: true }).fill('補足');
  await page.getByRole('button', { name: 'タブ 4 を上へ', exact: true }).click();
  await page
    .getByLabel(f.table.id + '.NOTE の配置先', { exact: true })
    .selectOption({ label: '補足' });
  await page
    .getByLabel(f.table.id + '.UNKNOWN の配置先', { exact: true })
    .selectOption({ label: '補足' });
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
    .toBe(2);
  await reloadSettled(page);
  await page.getByRole('button', { name: new RegExp(f.form.id) }).click();
  await expect(page.getByLabel('タブ 3 の名前', { exact: true })).toHaveValue('補足');
  await expect(
    page.getByLabel(f.table.id + '.NOTE の配置先', { exact: true }).locator('option:checked'),
  ).toHaveText('補足');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  // Setup writes have their own Session; they cannot contend with run bootstrap.
  const seedTab = { 'X-Xtea-Tab': crypto.randomUUID() };
  for (const [group, code, label] of [
    ['A', '1', '第一候補'],
    ['A', '2', '第二候補'],
    ['B', '3', '別分類'],
  ]) {
    const response = await page.request.post(base + '/execute/' + f.catalogEdit.id + '/records', {
      headers: recordSeedHeaders(seedTab),
      data: { definitionRevision: 2, values: { GROUP: group, CODE: code, LABEL: label } },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  expect(
    (
      await page.request.post(base + '/execute/' + f.form.id + '/records', {
        headers: recordSeedHeaders(seedTab),
        data: {
          definitionRevision: 2,
          values: {
            ID: 'A',
            TITLE: 'before',
            STATE: 'new',
            GROUP: 'A',
            EXACT: '999999999999999999.99',
          },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  const started = page.waitForResponse((response) =>
    response.url().endsWith('/' + f.root.id + '/start'),
  );
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const initial = await (await started).json();
  const dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
  await expect(dialog.getByRole('tab')).toHaveText(['状態と候補', '日付と数値', '補足', '連絡先']);
  await expect(dialog.getByLabel('ルール管理値', { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel('状態', { exact: true })).toHaveCSS('color', 'rgb(0, 0, 255)');
  await expect(dialog.getByLabel('候補コード', { exact: true })).toHaveCount(0);
  await expect(
    dialog.getByRole('button', { name: '参照候補を検索して選択', exact: true }),
  ).toHaveCount(0);
  await dialog.getByLabel('参照候補', { exact: true }).selectOption({ label: '第二候補' });
  await expect(dialog.getByLabel('参照候補', { exact: true })).toHaveValue('2');
  await dialog.getByRole('tab', { name: '日付と数値', exact: true }).click();
  await dialog.getByLabel('年月', { exact: true }).fill('2026-12');
  await dialog.getByLabel('年度', { exact: true }).selectOption({ label: '9999（未定）' });
  await dialog.getByLabel('月度', { exact: true }).selectOption({ label: '4月度' });
  await dialog.getByLabel('日付', { exact: true }).fill('2026-12-25');
  await dialog.getByLabel('ゼロ埋め', { exact: true }).fill('7');
  await dialog.getByLabel('率', { exact: true }).fill('-1234');
  await dialog.getByLabel('時分', { exact: true }).fill('09:30');
  await dialog.getByRole('tab', { name: '補足', exact: true }).click();
  await expect(dialog.getByText('未対応のオプション: FUTURE_INPUT', { exact: true })).toBeVisible();
  await dialog.getByLabel('複数行', { exact: true }).fill('1行目\n2行目');
  await dialog.getByLabel('未知の入力', { exact: true }).fill('keep hidden');
  await expect(dialog.getByLabel('複数行', { exact: true })).toHaveAttribute('rows', '4');
  await dialog.getByLabel('件名', { exact: true }).fill('wait');
  await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
  await settled(page);
  const input = page.getByRole('dialog', { name: '入力を確認', exact: true });
  await expect(input.getByLabel('確認入力', { exact: true })).toBeVisible();
  await reloadSettled(page);
  await input.getByRole('button', { name: '確定', exact: true }).click();
  await expect(dialog.getByRole('tab', { name: '補足', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(dialog.getByLabel('複数行', { exact: true })).toHaveValue('1行目\n2行目');
  await expect(dialog.getByLabel('未知の入力', { exact: true })).toHaveCount(0);
  await reloadSettled(page);
  await expect(dialog.getByRole('tab', { name: '補足', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await dialog.getByRole('tab', { name: '連絡先', exact: true }).click();
  await dialog.getByLabel('電話', { exact: true }).fill('(03) 1234-5678');
  await dialog.getByLabel('郵便番号', { exact: true }).fill('1234567');
  await dialog.getByLabel('リンク', { exact: true }).fill('https://example.org/');
  await dialog.getByRole('button', { name: '検索入力を検索して選択', exact: true }).click();
  await settled(page);
  const prompt = page.getByRole('dialog', { name: '候補を検索', exact: true });
  await expect(prompt.getByRole('button', { name: 'この行を選択' })).toHaveCount(3);
  await reloadSettled(page);
  await prompt
    .getByRole('row')
    .filter({ hasText: '第一候補' })
    .getByRole('button', { name: 'この行を選択' })
    .click();
  await expect(dialog.getByRole('tab', { name: '連絡先', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(dialog.getByLabel('検索入力', { exact: true })).toHaveValue('第一候補');
  await expect(dialog.getByLabel('電話', { exact: true })).toHaveValue('031234-5678');
  await expect(dialog.getByLabel('郵便番号', { exact: true })).toHaveValue('123-4567');
  const state = await (await page.request.get(base + '/execute/runs/' + initial.id)).json();
  const forged = await page.request.post(base + '/execute/runs/' + initial.id + '/reply', {
    data: {
      stepId: state.pending.stepId,
      action: 'check',
      values: { [f.table.id + '.LOCKED']: 'forged' },
    },
  });
  expect(forged.status()).toBe(422);
  const hidden = await page.request.post(base + '/execute/runs/' + initial.id + '/reply', {
    data: {
      stepId: state.pending.stepId,
      action: 'check',
      values: { [f.table.id + '.UNKNOWN']: 'forged hidden' },
    },
  });
  expect(hidden.status()).toBe(422);
  await dialog.getByLabel('件名', { exact: true }).fill('reject');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog.getByRole('alert').first()).toContainText('登録できません');
  await reloadSettled(page);
  await expect(dialog.getByLabel('件名', { exact: true })).toHaveValue('reject');
  await dialog.getByLabel('件名', { exact: true }).fill('accepted');
  const controlsTab = dialog.getByRole('tab', { name: '状態と候補', exact: true });
  // Retained tabs acknowledge changes through /reply. Existing field values do
  // not prove readiness; hold that turn to reproduce the integration timing.
  let releaseTab!: () => void;
  const heldTab = new Promise<void>((resolve) => {
    releaseTab = resolve;
  });
  const tabRequests: string[] = [];
  await page.route('**/reply', async (route) => {
    const reply = route.request().postDataJSON();
    if (reply?.action === 'recordTab') {
      tabRequests.push(reply.source);
      if (reply.source === 'controls') await heldTab;
    }
    await route.continue();
  });
  await controlsTab.click();
  await expect(dialog.getByLabel('正確な金額', { exact: true })).toHaveValue(
    '999999999999999999.99',
  );
  await expect(dialog.getByLabel('参照候補', { exact: true })).toHaveValue('2');
  try {
    await expect(controlsTab).toBeDisabled();
    // raw-keys: the held tab reply keeps the app pending; the early key must be ignored.
    await controlsTab.press('ArrowRight');
  } finally {
    releaseTab();
  }
  await settled(page);
  expect(tabRequests).toEqual(['controls']);
  await expect(controlsTab).toHaveAttribute('aria-selected', 'true');
  // Unlike click(), press() does not wait for enabled controls. Send the actual
  // navigation key only after the acknowledged tab/parent restoration settles.
  await pressKey(controlsTab, 'ArrowRight');
  await settled(page);
  expect(tabRequests).toEqual(['controls', 'calendar']);
  await page.unroute('**/reply');
  await expect(dialog.getByRole('tab', { name: '日付と数値', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(dialog.getByLabel('年月', { exact: true })).toHaveValue('2026-12');
  await expect(dialog.getByLabel('ゼロ埋め', { exact: true })).toHaveValue('0007');
  await expect(dialog.getByLabel('時分', { exact: true })).toHaveValue('09:30');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '単票から戻りました' })).toBeVisible();
  const saved = await (await page.request.get(base + '/execute/runs/' + initial.id)).json();
  expect(saved.result).toMatchObject({
    SAVED_YM: '202612',
    SAVED_FY: '9999',
    SAVED_MS: '4',
    SAVED_ZERO: '7',
    SAVED_RATE: '-1234',
    SAVED_TIME: '930',
    SAVED_PHONE: '031234-5678',
    SAVED_ZIP: '123-4567',
    SAVED_NOTE: '1行目\n2行目',
    SAVED_SEARCH: '第一候補',
    SAVED_EXACT: '999999999999999999.99',
    SAVED_CODE: '2',
    SAVED_UNKNOWN: 'keep hidden',
  });
  expect(errors).toEqual([]);
});

test('hidden-tab required validation reaches the server, reveals the error tab and retries without losing protected negatives or textarea text', async ({
  page,
}) => {
  const f = recordControlsFixture('ReviewFixes');
  const note = f.table.fields.find((field) => field.id === 'NOTE')!;
  note.nullable = false;
  note.attributes.TypeOptions = 'DIAL'; // VARCHAR dispatches to textarea, not a dial text field.
  f.table.fields.find((field) => field.id === 'EXACT')!.attributes = {
    TypeOptions: '',
    NoUpdate: 'T',
  };
  f.root.scripts[0]!.text += `var saved=instance.createTableOperator('Select','${f.table.id}');saved.addKeyValue('ID','A');saved.next();
    ['TITLE','NOTE','EXACT'].forEach(function(id){instance.returnMap.put('SAVED_'+id,saved.getValueOf(id));});`;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '必須タブと保護値の回帰' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  const applied = await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: f.document.id },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  const seeded = await page.request.post(base + '/execute/' + f.form.id + '/records', {
    headers: recordSeedHeaders(),
    data: {
      definitionRevision: 1,
      values: {
        ID: 'A',
        TITLE: 'before',
        STATE: 'new',
        NOTE: '初期メモ',
        EXACT: '-999999999999999999.99',
      },
    },
  });
  expect(seeded.ok(), await seeded.text()).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
  await expect(dialog.getByLabel('正確な金額', { exact: true })).toBeDisabled();
  await dialog.getByLabel('件名', { exact: true }).fill('accepted');
  await dialog.getByRole('tab', { name: '連絡先', exact: true }).click();
  await dialog.getByLabel('複数行', { exact: true }).fill('');
  await dialog.getByRole('tab', { name: '日付と数値', exact: true }).click();
  await expect(dialog.getByLabel('複数行', { exact: true })).toBeHidden();
  await expect(dialog.getByLabel('複数行', { exact: true })).toHaveAttribute('required', '');
  const saveResponse = () =>
    page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') &&
        response.request().method() === 'POST' &&
        response.request().postDataJSON()?.action === 'save',
    );
  const rejected = saveResponse();
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  const rejectedState = await (await rejected).json();
  expect(rejectedState.status).toBe('waiting');
  expect(rejectedState.pending.dialog.tab).toBe('extra');
  await expect(dialog.getByRole('alert').first()).toContainText('複数行');
  await expect(dialog.getByRole('tab', { name: '連絡先', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(dialog.getByLabel('複数行', { exact: true })).toBeVisible();
  await expect(dialog.getByLabel('件名', { exact: true })).toHaveValue('accepted');
  const raw = '修正したメモ\n電話 (03) 1234-5678';
  await dialog.getByLabel('複数行', { exact: true }).fill(raw);
  await dialog.getByRole('tab', { name: '状態と候補', exact: true }).click();
  await expect(dialog.getByLabel('正確な金額', { exact: true })).toHaveValue(
    '-999999999999999999.99',
  );
  await reloadSettled(page);
  await expect(dialog.getByRole('tab', { name: '状態と候補', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const accepted = saveResponse();
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  const saved = await (await accepted).json();
  expect(saved.status, saved.error).toBe('completed');
  expect(saved.result).toMatchObject({
    SAVED_TITLE: 'accepted',
    SAVED_NOTE: raw,
    SAVED_EXACT: '-999999999999999999.99',
  });
  await expect(dialog).toHaveCount(0);
});

test('FOR BIT DATA Base64 inputs remain editable and use shared validation before byte-exact save', async ({
  page,
}) => {
  const f = recordControlsFixture('ScalarBinary');
  f.table.scripts = [];
  const fields = [
    { id: 'FIXED_BIN', type: 'CHAR FOR BIT DATA', size: 2, value: 'AP8=', invalid: 'AA==' },
    { id: 'BIN', type: 'VARCHAR FOR BIT DATA', size: 4, value: '/wEC', invalid: 'bad base64' },
    {
      id: 'LONG_BIN',
      type: 'LONG VARCHAR FOR BIT DATA',
      size: 8,
      value: 'AAECAwQFBgc=',
      invalid: 'AAECAwQFBgcICQ==',
    },
  ];
  for (const field of fields) {
    f.table.fields.push({ ...newField(field.id, field.id), type: field.type, size: field.size });
    f.form.fields.push({
      source: f.table.id + '.' + field.id,
      caption: '',
      visible: true,
      options: '',
      tab: 'extra',
    });
  }
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Base64スカラーの回帰' } })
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
  expect(
    (
      await page.request.post(base + '/execute/' + f.form.id + '/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { ID: 'A', TITLE: 'before', STATE: 'new' } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
  await dialog.getByRole('tab', { name: '連絡先', exact: true }).click();
  for (const field of fields) {
    const input = dialog.getByLabel(field.id, { exact: true });
    await expect(input).toBeEnabled();
    await expect(input).toHaveAttribute('placeholder', 'Base64');
    await input.fill(field.invalid);
  }
  await expect(dialog.getByText('バイナリ入出力はファイルサービスへの接続待ちです。')).toHaveCount(
    0,
  );
  for (const field of fields) {
    await dialog.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(dialog.getByRole('alert').first()).toContainText(field.id);
    await expect(dialog.getByLabel(field.id, { exact: true })).toHaveValue(field.invalid);
    await dialog.getByLabel(field.id, { exact: true }).fill(field.value);
  }
  await chooseFiles(dialog.getByLabel('FIXED_BIN（バイト）を選択', { exact: true }), {
    name: 'raw.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([0, 255]),
  });
  await expect(dialog.getByLabel('FIXED_BIN', { exact: true })).toHaveValue('AP8=');
  await dialog.getByRole('tab', { name: '日付と数値', exact: true }).click();
  await reloadSettled(page);
  for (const field of fields)
    await expect(dialog.getByLabel(field.id, { exact: true })).toHaveValue(field.value);
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const saved = await readRecords(page, base + '/execute/' + f.form.id + '/records', {
    settle: true,
  });
  expect(saved.records[0].values).toMatchObject(
    Object.fromEntries(fields.map((field) => [f.table.id + '.' + field.id, field.value])),
  );
});

for (const type of ['XF110', 'XF310'] as const)
  test(`XF200 retained ${type} prompt: cancellation, 00 exchange, tabs/control/draft preservation and retry/reload`, async ({
    page,
  }) => {
    const f = recordControlsFixture('Browser' + type);
    const target = addRecordControlPromptOwner(f, type);
    const seed = newFunction(f.table.id + '_Seed', f.table, 'XF200');
    f.document.functions.push(seed);
    f.root.scripts[0]!.text += `var saved=instance.createTableOperator('Select','${f.table.id}');saved.addKeyValue('ID','A');saved.next();
      ['SEARCH','NOTE','PHONE','YM','TITLE','CODE'].forEach(function(id){instance.returnMap.put('SAVED_'+id,saved.getValueOf(id));});`;
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: type + ' tab prompt' } })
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
    expect(
      (
        await page.request.post(base + '/execute/' + f.catalogEdit.id + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { GROUP: 'A', CODE: '1', LABEL: 'candidate' } },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/execute/' + seed.id + '/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: {
              ID: 'A',
              TITLE: 'before',
              STATE: 'new',
              GROUP: 'A',
              CODE: '1',
              PHONE: 'keep',
              NOTE: 'initial note',
            },
          },
        })
      ).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/run');
    const started = page.waitForResponse((response) =>
      response.url().endsWith('/' + f.root.id + '/start'),
    );
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const initial = await (await started).json();
    const parent = page.getByRole('dialog', { name: f.form.name, exact: true });
    await parent.getByRole('tab', { name: '日付と数値', exact: true }).click();
    await parent.getByLabel('年月', { exact: true }).fill('2026-12');
    await parent.getByRole('tab', { name: '連絡先', exact: true }).click();
    await parent.getByLabel('複数行', { exact: true }).fill('draft survives null\nsecond line');
    await parent.getByLabel('件名', { exact: true }).fill('draft');
    await parent.getByRole('button', { name: '入力を確認', exact: true }).click();
    const child = page.getByRole('dialog', { name: target.name, exact: true });
    for (const outcome of ['default', '99', '10', '00']) {
      await parent.getByLabel('検索入力', { exact: true }).fill(outcome);
      await parent.getByRole('button', { name: '検索入力を検索して選択', exact: true }).click();
      await settled(page);
      // XF110.java:447–452 returns an initial Map99 without ever showing Main.
      // The parent draft and non-00 exchange checks below still apply.
      if (type === 'XF110' && outcome === '99') {
        await expect(child).toHaveCount(0);
      } else {
        await expect(child).toBeVisible();
        await reloadSettled(page);
        await expect(child).toBeVisible();
        await child.getByRole('button', { name: '閉じる', exact: true }).click();
      }
      await expect(parent.getByRole('tab', { name: '連絡先', exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await expect(parent.getByLabel('検索入力', { exact: true })).toHaveValue(
        outcome === '00' ? 'returned ' + type : outcome,
      );
      await expect(parent.getByLabel('複数行', { exact: true })).toHaveValue(
        'draft survives null\nsecond line',
      );
      await expect(parent.getByLabel('件名', { exact: true })).toHaveValue('draft');
      await expect(parent.getByLabel('リンク', { exact: true })).toBeDisabled();
      await expect(parent.getByLabel('未知の入力', { exact: true })).toHaveCount(0);
      await parent.getByRole('tab', { name: '状態と候補', exact: true }).click();
      await expect(parent.getByText('保持された警告', { exact: true })).toBeVisible();
      await expect(parent.getByLabel('ルール管理値', { exact: true })).toBeDisabled();
      await expect(parent.getByLabel('状態', { exact: true })).toHaveCSS('color', 'rgb(0, 0, 255)');
      await expect(parent.getByLabel('状態', { exact: true }).locator('option')).toHaveText([
        '選択してください',
        'new',
        'done',
      ]);
      await parent.getByRole('tab', { name: '連絡先', exact: true }).click();
    }
    await expect(parent.getByLabel('電話', { exact: true })).toHaveValue('');
    await reloadSettled(page);
    const state = await (await page.request.get(base + '/execute/runs/' + initial.id)).json();
    expect(state.pending.dialog.values[f.table.id + '.CODE']).toBe('1');
    expect(
      (
        await page.request.post(base + '/execute/runs/' + initial.id + '/reply', {
          data: {
            stepId: state.pending.stepId,
            action: 'check',
            values: { [f.table.id + '.CODE']: 'forged' },
          },
        })
      ).status(),
    ).toBe(422);
    await parent.getByLabel('件名', { exact: true }).fill('reject');
    await parent.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(parent.getByRole('alert').first()).toContainText('登録できません');
    await reloadSettled(page);
    await expect(parent.getByLabel('件名', { exact: true })).toHaveValue('reject');
    await parent.getByLabel('件名', { exact: true }).fill('accepted');
    await parent.getByRole('button', { name: '入力を確認', exact: true }).click();
    await parent.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(parent).toHaveCount(0);
    const saved = await (await page.request.get(base + '/execute/runs/' + initial.id)).json();
    expect(saved.status, saved.error).toBe('completed');
    expect(saved.result).toMatchObject({
      SAVED_SEARCH: 'returned ' + type,
      SAVED_PHONE: '',
      SAVED_NOTE: 'draft survives null\nsecond line',
      SAVED_YM: '202612',
      SAVED_TITLE: 'accepted',
      SAVED_CODE: '1',
    });
  });

test('R13 shared numbering: XF200 COPY and repeated ADD retain tab scalar drafts through protected edits, error-tab validation, check and reload', async ({
  page,
}) => {
  const f = recordDetailFixture('BrowserNumbers');
  f.table.fields.push({
    ...newField('YM', '年月'),
    type: 'CHAR',
    size: 6,
    attributes: { TypeOptions: 'YMONTH' },
  });
  f.form.fields = newFunction(f.form.id, f.table, 'XF200').fields;
  f.form.tabs = [
    { id: 'number', caption: '採番と日付', attributes: {} },
    { id: 'text', caption: 'メモ', attributes: {} },
  ];
  for (const field of f.form.fields) {
    if (field.source.endsWith('.LINE') || field.source.endsWith('.YM')) field.tab = 'number';
    if (field.source.endsWith('.LABEL')) field.tab = 'text';
  }
  const root = newFunction('NumberStart', f.table, 'XF000');
  root.scripts = [
    {
      id: 'start',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.parmMap.put('ORG','O');instance.parmMap.put('GROUP','G');instance.parmMap.put('LINE','1');instance.callFunction('${f.form.id}');`,
    },
  ];
  f.document.functions.unshift(root);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'タブと共有連番' } })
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
  for (const GROUP of ['G', 'H'])
    expect(
      (
        await page.request.post(base + '/execute/' + f.seed.id + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { ORG: 'O', GROUP, LABEL: 'source' } },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  const started = page.waitForResponse((response) =>
    response.url().endsWith('/' + root.id + '/start'),
  );
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const initial = await (await started).json();
  const parent = page.getByRole('dialog', { name: f.form.name, exact: true });
  await parent.getByRole('button', { name: '複写する', exact: true }).click();
  await expect(parent.getByLabel('行番号', { exact: true })).toBeDisabled();
  await expect(parent.getByLabel('行番号', { exact: true })).toHaveValue('');
  await parent.getByRole('tab', { name: 'メモ', exact: true }).click();
  await parent.getByLabel('名称', { exact: true }).fill('');
  await parent.getByRole('tab', { name: '採番と日付', exact: true }).click();
  await parent.getByLabel('年月', { exact: true }).fill('2027-02');
  await parent.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(parent.getByRole('tab', { name: 'メモ', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(parent.getByRole('alert').first()).toContainText('名称');
  await parent.getByLabel('名称', { exact: true }).fill('copied');
  await parent.getByRole('tab', { name: '採番と日付', exact: true }).click();
  await parent.getByRole('button', { name: '入力を確認', exact: true }).click();
  await reloadSettled(page);
  await expect(parent.getByLabel('行番号', { exact: true })).toHaveValue('');
  await expect(parent.getByLabel('年月', { exact: true })).toHaveValue('2027-02');
  const state = await (await page.request.get(base + '/execute/runs/' + initial.id)).json();
  expect(
    (
      await page.request.post(base + '/execute/runs/' + initial.id + '/reply', {
        data: {
          stepId: state.pending.stepId,
          action: 'save',
          values: { [f.table.id + '.LINE']: '99' },
        },
      })
    ).status(),
  ).toBe(422);
  await parent.getByRole('button', { name: '保存する', exact: true }).click();
  const repeat = page.getByRole('dialog', { name: '続けて登録', exact: true });
  await repeat.getByRole('button', { name: '続けて登録', exact: true }).click();
  await expect(parent.getByLabel('行番号', { exact: true })).toHaveValue('');
  await expect(parent.getByLabel('年月', { exact: true })).toHaveValue('2027-02');
  await parent.getByRole('tab', { name: 'メモ', exact: true }).click();
  await expect(parent.getByLabel('名称', { exact: true })).toHaveValue('copied');
  await parent.getByLabel('名称', { exact: true }).fill('repeated');
  await parent.getByRole('button', { name: '保存する', exact: true }).click();
  await repeat.getByRole('button', { name: '終了する', exact: true }).click();
  await expect(parent).toHaveCount(0);
  const saved = await (await page.request.get(base + '/execute/runs/' + initial.id)).json();
  expect(saved.result).toMatchObject({ RETURN_CODE: '10', ORG: 'O', GROUP: 'G', LINE: 3 });
  const rows = (
    await readRecords(page, base + '/execute/' + f.form.id + '/records', { settle: true })
  ).records;
  expect(
    rows.map((row: { values: Record<string, string> }) => [
      row.values[f.table.id + '.GROUP'],
      row.values[f.table.id + '.LINE'],
      row.values[f.table.id + '.LABEL'],
      row.values[f.table.id + '.YM'],
    ]),
  ).toEqual([
    ['G', '1', 'source', null],
    ['G', '2', 'copied', '202702'],
    ['G', '3', 'repeated', '202702'],
    ['H', '1', 'source', null],
  ]);
});

async function prepareReview(
  page: import('@playwright/test').Page,
  suffix: string,
  configure?: (f: ReturnType<typeof recordControlReviewFixture>) => void,
) {
  const f = recordControlReviewFixture('BrowserReview' + suffix);
  configure?.(f);
  const root = newFunction(f.table.id + '_Start', f.table, 'XF000');
  root.scripts = [
    {
      id: 'start',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.parmMap.put('ID','A');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('${f.form.id}');
      var saved=instance.createTableOperator('Select','${f.table.id}');saved.addKeyValue('ID','A');saved.next();
      ['CALL','LIST','CALC','KCODE','OTHER_CODE','PLAIN'].forEach(function(id){instance.returnMap.put('SAVED_'+id,saved.getValueOf(id));});`,
    },
  ];
  f.document.functions.unshift(root);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Review ' + suffix } })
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
  for (const [code, label, order] of [
    ['A', '受付', '1'],
    ['B', '完了', '2'],
  ]) {
    const response = await page.request.post(base + '/execute/' + f.codeEdit.id + '/records', {
      headers: recordSeedHeaders(),
      data: {
        definitionRevision: 1,
        values: { IDUSERKUBUN: 'STATUS', KBUSERKUBUN: code, TXUSERKUBUN: label, SQLIST: order },
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  const seeded = await page.request.post(base + '/execute/' + f.seed.id + '/records', {
    headers: recordSeedHeaders(),
    data: { definitionRevision: 1, values: f.seedValues },
  });
  expect(seeded.ok(), await seeded.text()).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  const started = page.waitForResponse((response) =>
    response.url().endsWith('/' + root.id + '/start'),
  );
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const state = await (await started).json();
  const parent = page.getByRole('dialog', { name: f.form.name, exact: true });
  const current = async () =>
    await (await page.request.get(base + '/execute/runs/' + state.id)).json();
  const forged = async (values: Record<string, string>) => {
    const latest = await current();
    return page.request.post(base + '/execute/runs/' + state.id + '/reply', {
      data: { stepId: latest.pending.stepId, action: 'check', values },
    });
  };
  return { ...f, base, projectId: project.id, parent, current, forged, s: f.table.id + '.' };
}

test('RV-04 browser/API: NoUpdate prompt and list remain available but normal/key/rule protected input cannot be forged', async ({
  page,
}) => {
  const f = await prepareReview(page, 'NoUpdate');
  await expect(f.parent.getByLabel('更新不可プロンプト', { exact: true })).toBeEnabled();
  await expect(f.parent.getByLabel('更新不可リスト', { exact: true })).toBeEnabled();
  for (const label of ['番号', '通常更新不可', 'ルール保護プロンプト', '無効プロンプト'])
    await expect(f.parent.getByLabel(label, { exact: true })).toBeDisabled();
  for (const label of ['番号', 'ルール保護プロンプト', '無効プロンプト'])
    await expect(
      f.parent.getByRole('button', { name: label + 'を検索して選択', exact: true }),
    ).toBeDisabled();
  for (const id of ['ID', 'PLAIN', 'RULELOCK', 'DISABLED'])
    expect(
      (await f.forged({ [f.s + 'CALL']: 'must not apply', [f.s + id]: 'forged' })).status(),
    ).toBe(422);
  expect((await f.current()).pending.dialog.values[f.s + 'CALL']).toBe('before');
  await f.parent.getByLabel('更新不可プロンプト', { exact: true }).fill('typed');
  await f.parent.getByLabel('更新不可リスト', { exact: true }).selectOption({ label: 'two' });
  await f.parent
    .getByRole('button', { name: '更新不可プロンプトを検索して選択', exact: true })
    .click();
  await settled(page);
  const child = page.getByRole('dialog', { name: '共有プロンプト', exact: true });
  await expect(child).toBeVisible();
  await reloadSettled(page);
  await child.getByLabel('返却値', { exact: true }).fill('trusted');
  await child.getByRole('button', { name: '確定', exact: true }).click();
  await expect(f.parent.getByLabel('更新不可プロンプト', { exact: true })).toHaveValue('trusted');
  await reloadSettled(page);
  await expect(
    f.parent.getByLabel('更新不可リスト', { exact: true }).locator('option:checked'),
  ).toHaveText('two');
  await f.parent.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(f.parent).toHaveCount(0);
  expect((await f.current()).result).toMatchObject({
    SAVED_CALL: 'trusted',
    SAVED_LIST: 'two',
    SAVED_PLAIN: 'protected',
  });
});

test('RV-05 browser/API: editable virtual helper survives tabs/prompt/check/retry/reload and computes only physical output', async ({
  page,
}) => {
  const f = await prepareReview(page, 'Virtual');
  await f.parent.getByRole('tab', { name: '計算補助', exact: true }).click();
  await expect(f.parent.getByLabel('入力補助', { exact: true })).toBeEnabled();
  await expect(f.parent.getByLabel('仮想保護値', { exact: true })).toBeDisabled();
  expect((await f.forged({ [f.s + 'VLOCK']: 'forged' })).status()).toBe(422);
  await f.parent.getByLabel('入力補助', { exact: true }).fill('draft helper');
  await f.parent.getByRole('tab', { name: '候補', exact: true }).click();
  await f.parent
    .getByRole('button', { name: '更新不可プロンプトを検索して選択', exact: true })
    .click();
  await settled(page);
  const child = page.getByRole('dialog', { name: '共有プロンプト', exact: true });
  await expect(child).toBeVisible();
  await reloadSettled(page);
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await f.parent.getByRole('tab', { name: '計算補助', exact: true }).click();
  await expect(f.parent.getByLabel('入力補助', { exact: true })).toHaveValue('draft helper');
  await f.parent.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(f.parent.getByLabel('計算結果', { exact: true })).toHaveValue('calc:draft helper');
  await f.parent.getByLabel('入力補助', { exact: true }).fill('reject');
  await f.parent.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(f.parent.getByRole('alert').first()).toContainText('入力補助を修正');
  await reloadSettled(page);
  await expect(f.parent.getByLabel('入力補助', { exact: true })).toHaveValue('reject');
  await f.parent.getByLabel('入力補助', { exact: true }).fill('accepted helper');
  await f.parent.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(f.parent).toHaveCount(0);
  expect((await f.current()).result).toMatchObject({ SAVED_CALC: 'calc:accepted helper' });
});

test('RV-07 browser/API: virtual required and CHAR-size failures retain drafts/error tabs on reload, then corrected check/save stays nonphysical', async ({
  page,
}) => {
  const f = await prepareReview(page, 'VirtualConstraints', (model) => {
    model.table.scripts = [];
    const helper = model.table.fields.find((field) => field.id === 'VINPUT')!;
    helper.nullable = false;
    helper.size = 4;
  });
  const snapshot = () => {
    // Runtime HTTP reads are denied while waiting; inspect committed data separately.
    const db = openDatabase(join(e2eDataRoot(), f.projectId, 'data.sqlite3'));
    const physical = quote(physicalTable(db, f.document.id, f.table.id));
    try {
      return {
        rows: db.prepare('SELECT * FROM ' + physical).all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
        audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all(),
        columns: db
          .prepare('PRAGMA table_info(' + physical + ')')
          .all()
          .map((column) => column.name),
      };
    } finally {
      db.close();
    }
  };
  const before = snapshot();
  const replyResponse = (action: string) =>
    page.waitForResponse(
      (response) =>
        response.url().endsWith('/reply') && response.request().postDataJSON()?.action === action,
    );
  await f.parent.getByRole('tab', { name: '計算補助', exact: true }).click();
  const helper = f.parent.getByLabel('入力補助', { exact: true });
  await expect(helper).toBeEnabled();
  await expect(helper).toHaveAttribute('required', '');
  await f.parent.getByLabel('計算結果', { exact: true }).fill('physical draft');
  for (const invalid of ['', 'ABCDE']) {
    await helper.fill(invalid);
    await f.parent.getByRole('tab', { name: '候補', exact: true }).click();
    const checked = replyResponse('check');
    await f.parent.getByRole('button', { name: '入力を確認', exact: true }).click();
    const rejected = await (await checked).json();
    expect(rejected.status).toBe('waiting');
    expect(rejected.pending.dialog.messageKind).toBe('error');
    expect(rejected.pending.dialog.message).toContain('入力補助');
    expect(rejected.pending.dialog.tab).toBe('controls');
    expect(snapshot()).toEqual(before);
    await reloadSettled(page);
    await expect(helper).toHaveValue(invalid);
    await expect(f.parent.getByLabel('計算結果', { exact: true })).toHaveValue('physical draft');
    const saved = replyResponse('save');
    await f.parent.getByRole('button', { name: '保存する', exact: true }).click();
    const retry = await (await saved).json();
    expect(retry.status).toBe('waiting');
    expect(retry.pending.dialog.tab).toBe('helper');
    await expect(f.parent.getByRole('alert').first()).toContainText('入力補助');
    await expect(helper).toBeVisible();
    expect(snapshot()).toEqual(before);
    await reloadSettled(page);
    await expect(helper).toHaveValue(invalid);
  }
  // Direct HTTP null must be rejected as a correctable validation error, not accepted by noValidate.
  const latest = await f.current();
  const api = await page.request.post(f.base + '/execute/runs/' + latest.id + '/reply', {
    data: { stepId: latest.pending.stepId, action: 'save', values: { [f.s + 'VINPUT']: null } },
  });
  expect(api.status()).toBe(200); // Retained screen validation returns another waiting offer.
  const rejected = await api.json();
  expect(rejected.status).toBe('waiting');
  expect(rejected.pending.dialog.messageKind).toBe('error');
  expect(rejected.pending.dialog.values[f.s + 'VINPUT']).toBeNull();
  expect(snapshot()).toEqual(before);
  await reloadSettled(page);
  await expect(helper).toHaveValue('');
  await helper.fill('AB');
  const checked = replyResponse('check');
  await f.parent.getByRole('button', { name: '入力を確認', exact: true }).click();
  expect((await (await checked).json()).pending.dialog.messageKind).toBe('success');
  expect(snapshot()).toEqual(before);
  await reloadSettled(page);
  await expect(helper).toHaveValue('AB');
  await f.parent.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(f.parent).toHaveCount(0);
  expect((await f.current()).result).toMatchObject({ SAVED_CALC: 'physical draft' });
  const after = snapshot();
  expect(after.versions).not.toEqual(before.versions);
  expect(after.audit).toHaveLength(before.audit.length + 1);
  expect(after.rows[0]).toMatchObject({ CALC: 'physical draft'.padEnd(40) });
  expect(after.rows[0]).not.toHaveProperty('VINPUT');
  expect(after.columns).not.toContain('VINPUT');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await f.parent.getByRole('tab', { name: '計算補助', exact: true }).click();
  await expect(helper).toHaveValue('');
  await expect(f.parent.getByLabel('計算結果', { exact: true })).toHaveValue('physical draft');
  await f.parent.getByRole('button', { name: '閉じる', exact: true }).click();
});

test('RV-06 browser/API: KUBUN prompt displays readonly descriptions and exchanges codes only through trusted child GET', async ({
  page,
}) => {
  const f = await prepareReview(page, 'Kubun');
  // Test the non-NoUpdate sibling independently so RV-04 cannot mask direct-code acceptance.
  expect((await f.forged({ [f.s + 'OTHER_CODE']: 'B' })).status()).toBe(422);
  await expect(f.parent.getByRole('combobox', { name: '区分プロンプト', exact: true })).toHaveCount(
    0,
  );
  await expect(f.parent.getByLabel('区分プロンプト', { exact: true })).toHaveValue('受付');
  await expect(f.parent.getByLabel('区分プロンプト', { exact: true })).toHaveAttribute(
    'readonly',
    '',
  );
  await expect(
    f.parent.getByRole('button', { name: '区分プロンプトを検索して選択', exact: true }),
  ).toBeEnabled();
  for (const id of ['KCODE', 'OTHER_CODE'])
    expect((await f.forged({ [f.s + 'CALL']: 'must not apply', [f.s + id]: 'B' })).status()).toBe(
      422,
    );
  expect((await f.current()).pending.dialog.values[f.s + 'CALL']).toBe('before');
  await f.parent.getByRole('button', { name: '区分プロンプトを検索して選択', exact: true }).click();
  await settled(page);
  const child = page.getByRole('dialog', { name: '共有プロンプト', exact: true });
  await expect(child.getByLabel('返却値', { exact: true })).toHaveValue('B'); // PUT is code A, not its description.
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(f.parent.getByLabel('区分プロンプト', { exact: true })).toHaveValue('受付');
  for (const caption of ['区分プロンプト', '別の区分プロンプト']) {
    await f.parent.getByRole('button', { name: caption + 'を検索して選択', exact: true }).click();
    await reloadSettled(page);
    await child.getByRole('button', { name: '確定', exact: true }).click();
    await expect(f.parent.getByLabel(caption, { exact: true })).toHaveValue('完了');
  }
  await reloadSettled(page);
  expect((await f.current()).pending.dialog.values[f.s + 'KCODE']).toBe('B');
  expect((await f.forged({ [f.s + 'KCODE']: '受付' })).status()).toBe(422);
  await f.parent.getByRole('button', { name: '入力を確認', exact: true }).click();
  await f.parent.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(f.parent).toHaveCount(0);
  expect((await f.current()).result).toMatchObject({ SAVED_KCODE: 'B', SAVED_OTHER_CODE: 'B' });
});

test('IMAGE shared assets preserve filename, protected previews, tabs and drafts across selection cancel, XF290 return, retry and reload', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const f = recordImagesFixture('BrowserImages');
  const report = addImageReportPrompt(f);
  const seed = newFunction('SeedImages', f.table, 'XF200');
  f.document.functions.push(seed);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'IMAGE controls' } })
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
  for (const [index, name] of ['first.png', 'second.png'].entries()) {
    expect(
      (
        await page.request.put(base + '/assets', {
          data: {
            revision: index,
            asset: {
              path: 'images/' + name,
              name,
              kind: 'image',
              mime: 'image/png',
              metadata: {},
              base64: assetImageFixture.toString('base64'),
            },
          },
        })
      ).ok(),
    ).toBe(true);
  }
  expect(
    (
      await page.request.post(base + '/execute/' + report.seed.id + '/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { KEY: 'one' } },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + seed.id + '/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: {
            ID: 'A',
            TITLE: 'before',
            SEARCH: 'one',
            PHOTO: 'first.png',
            FIXEDPHOTO: 'first.png',
            RULEPHOTO: 'first.png',
            DISABLEDPHOTO: 'first.png',
            HIDDENPHOTO: 'first.png',
          },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  const started = page.waitForResponse((response) =>
    response.url().endsWith('/' + f.root.id + '/start'),
  );
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const initial = await (await started).json();
  const dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
  await dialog.getByRole('tab', { name: '連絡先', exact: true }).click();
  const photo = dialog.getByRole('textbox', { name: 'PHOTO', exact: true });
  const preview = dialog.getByRole('img', { name: 'PHOTOのプレビュー', exact: true });
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
  for (const name of ['FIXEDPHOTO', 'RULEPHOTO', 'DISABLEDPHOTO']) {
    await expect(
      dialog.getByRole('img', { name: name + 'のプレビュー', exact: true }),
    ).toBeVisible();
    await expect(dialog.getByRole('textbox', { name, exact: true })).toBeDisabled();
    await expect(
      dialog.getByRole('button', { name: name + 'の画像を選択', exact: true }),
    ).toBeDisabled();
  }
  await expect(dialog.getByRole('textbox', { name: 'HIDDENPHOTO', exact: true })).toHaveCount(0);
  for (const name of ['FIXEDPHOTO', 'RULEPHOTO', 'DISABLEDPHOTO', 'HIDDENPHOTO']) {
    const state = await (await page.request.get(base + '/execute/runs/' + initial.id)).json();
    expect(
      (
        await page.request.post(base + '/execute/runs/' + initial.id + '/reply', {
          data: {
            stepId: state.pending.stepId,
            action: 'check',
            values: { [f.table.id + '.' + name]: 'forged.png' },
          },
        })
      ).status(),
    ).toBe(422);
  }
  await dialog.getByRole('button', { name: 'PHOTOの画像を選択', exact: true }).click();
  await dialog
    .getByRole('combobox', { name: 'PHOTOのプロジェクト画像', exact: true })
    .selectOption('second.png');
  await dialog.getByRole('button', { name: '画像選択を取消', exact: true }).click();
  await expect(photo).toHaveValue('first.png');
  await photo.fill('missing.png');
  await expect(
    dialog.getByRole('status').filter({ hasText: 'プロジェクトにファイルがありません' }),
  ).toBeVisible();
  await expect(photo).toHaveValue('missing.png');
  await dialog.getByRole('button', { name: 'PHOTOの画像を再読込', exact: true }).click();
  await dialog.getByRole('tab', { name: '状態と候補', exact: true }).click();
  await reloadSettled(page);
  await dialog.getByRole('tab', { name: '連絡先', exact: true }).click();
  await expect(photo).toHaveValue('missing.png');
  await dialog.getByRole('button', { name: 'PHOTOの画像を選択', exact: true }).click();
  await dialog
    .getByRole('combobox', { name: 'PHOTOのプロジェクト画像', exact: true })
    .selectOption('first.png');
  await dialog.getByRole('button', { name: '画像選択を確定', exact: true }).click();
  await expect(photo).toHaveValue('first.png');
  await dialog.getByLabel('複数行', { exact: true }).fill('retained image draft');
  await dialog.getByRole('button', { name: '検索入力を検索して選択', exact: true }).click();
  await settled(page);
  const wait = page.getByRole('dialog', { name: 'Report image confirmation', exact: true });
  await expect(wait).toBeVisible();
  await reloadSettled(page);
  await wait.getByRole('button', { name: 'Return image', exact: true }).click();
  await expect(photo).toHaveValue('second.png');
  await expect(dialog.getByRole('tab', { name: '連絡先', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(dialog.getByLabel('複数行', { exact: true })).toHaveValue('retained image draft');
  await expect(preview).toBeVisible();
  await dialog.getByLabel('件名', { exact: true }).fill('reject');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog.getByRole('alert').first()).toContainText('登録できません');
  await reloadSettled(page);
  await dialog.getByRole('tab', { name: '連絡先', exact: true }).click();
  await expect(photo).toHaveValue('second.png');
  await dialog.getByLabel('件名', { exact: true }).fill('accepted');
  await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
  await reloadSettled(page);
  await expect(photo).toHaveValue('second.png');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
  try {
    const saved = db
      .prepare(
        'SELECT PHOTO, NOTE, FIXEDPHOTO FROM ' +
          quote(physicalTable(db, f.document.id, f.table.id)),
      )
      .get()!;
    expect(String(saved.PHOTO).trimEnd()).toBe('second.png');
    expect(saved.NOTE).toBe('retained image draft');
    expect(String(saved.FIXEDPHOTO).trimEnd()).toBe('first.png');
  } finally {
    db.close();
  }
  expect(errors).toEqual([]);
});

test('RV-08/09 numbered IMAGE wait previews restored legacy-folder assets, selects/cancels and reloads without committing caller work', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const f = recordImagesFixture('BrowserNumberedImages');
  const numbers = addImageNumbering(f);
  f.document.attributes.ImageFileFolder = '<CURRENT>\\aux\\files';
  const seed = newFunction('SeedImages', f.table, 'XF200');
  f.document.functions.push(seed);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Numbered legacy-folder images' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  const assets = ['photo.png', 'other.png'].map((name) => ({
    path: 'aux/files/' + name,
    name,
    kind: 'image',
    mime: 'image/png',
    metadata: {},
    base64: assetImageFixture.toString('base64'),
  }));
  // Portable recovery may retain existing inert identities that new uploads cannot create.
  const restored = await page.request.put(base + '/assets/portable', {
    data: {
      revision: 0,
      definitionRevision: 1,
      bundle: { format: 'xtea-project-assets', version: 1, definition: f.definition, assets },
    },
  });
  expect(restored.ok(), await restored.text()).toBe(true);
  // Portable restore saved revision 2, but did not issue a new application plan.
  // The previous save-response plan must not be silently renewed at apply time.
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 2, documentId: f.document.id },
      })
    ).status(),
  ).toBe(409);
  const inspected = await (
    await page.request.get(base + '/application/plan/' + f.document.id)
  ).json();
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 2, documentId: f.document.id, planToken: inspected.planToken },
      })
    ).ok(),
  ).toBe(true);
  const path = join(e2eDataRoot(), project.id, 'data.sqlite3');
  const db = openDatabase(path);
  const control = quote(physicalTable(db, f.document.id, numbers.id));
  const rows = quote(physicalTable(db, f.document.id, f.table.id));
  const log = quote(physicalTable(db, f.document.id, f.log.id));
  db.prepare(
    'INSERT INTO ' +
      control +
      ' (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,?,?,?,?)',
  ).run('PLAIN'.padEnd(16), 9, 3, 'P', 'F');
  // The first real record turn snapshots the numbering control row too.
  // Install the control before that turn rather than altering an admitted image.
  expect(
    (
      await page.request.post(base + '/execute/' + seed.id + '/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 2, values: { ID: 'A', TITLE: 'before', PHOTO: 'photo.png' } },
      })
    ).ok(),
  ).toBe(true);
  const before = db.prepare('SELECT * FROM ' + rows).all();
  try {
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
    await dialog.getByRole('tab', { name: '連絡先', exact: true }).click();
    const preview = dialog.getByRole('img', { name: 'PHOTOのプレビュー', exact: true });
    const photo = dialog.getByRole('textbox', { name: 'PHOTO', exact: true });
    await expect(preview).toBeVisible();
    await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
    // Session.java:1980–2002 issues the reservation on the auto-commit
    // connection (XFTableOperator.java:669–675). Only the control advances.
    using observer = openDatabase(path, true);
    expect(observer.prepare('SELECT NRCURRENT FROM ' + control).get()!.NRCURRENT).toBe(10);
    const journal = new DatabaseSync(path + '.numbers', { readOnly: true });
    try {
      expect(journal.prepare('SELECT COUNT(*) AS n FROM events').get()!.n).toBe(1);
    } finally {
      journal.close();
    }
    for (const suffix of [
      '/assets',
      '/assets/resolve?reference=photo.png&folder=%3CCURRENT%3E%5Caux%5Cfiles',
      '/assets/download?path=aux%2Ffiles%2Fphoto.png',
    ])
      expect((await page.request.get(base + suffix)).ok()).toBe(true);
    expect(
      (
        await page.request.put(base + '/assets', {
          data: { revision: 1, asset: { ...assets[0], path: 'images/new.png' } },
        })
      ).status(),
    ).toBe(409);
    await dialog.getByRole('button', { name: 'PHOTOの画像を選択', exact: true }).click();
    const choice = dialog.getByRole('combobox', { name: 'PHOTOのプロジェクト画像', exact: true });
    await expect(choice.locator('option')).toHaveText([
      '選択してください',
      'other.png',
      'photo.png',
    ]);
    await choice.selectOption('other.png');
    await dialog.getByRole('button', { name: '画像選択を取消', exact: true }).click();
    await expect(photo).toHaveValue('photo.png');
    await dialog.getByRole('button', { name: 'PHOTOの画像を選択', exact: true }).click();
    await choice.selectOption('other.png');
    await dialog.getByRole('button', { name: '画像選択を確定', exact: true }).click();
    await expect(photo).toHaveValue('other.png');
    await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
    await reloadSettled(page);
    await expect(photo).toHaveValue('other.png');
    await expect(preview).toBeVisible();
    await dialog.getByRole('button', { name: 'PHOTOの画像を再読込', exact: true }).click();
    await expect(preview).toBeVisible();
    expect(db.prepare('SELECT * FROM ' + rows).all()).toEqual(before);
    expect(db.prepare('SELECT NRCURRENT FROM ' + control).get()!.NRCURRENT).toBe(10);
    expect(db.prepare('SELECT * FROM ' + log).all()).toEqual([]);
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(db.prepare('SELECT * FROM ' + rows).all()).toEqual(before);
    expect(db.prepare('SELECT NRCURRENT FROM ' + control).get()!.NRCURRENT).toBe(10);
    expect(db.prepare('SELECT * FROM ' + log).all()).toEqual([]);
  } finally {
    db.close();
  }
  expect(errors).toEqual([]);
});

test('native imported tab fields and unknown attributes survive editor changes, persistence and the same record UI', async ({
  page,
}) => {
  const xml = `<System Name="Imported" ImageFileFolder="&lt;CURRENT&gt;/images"><Table ID="Any" Name="Any"><Field ID="ID" Name="番号" Type="CHAR" Size="10" Nullable="F"/><Field ID="MONTH" Name="年月" Type="CHAR" Size="6" TypeOptions="YMONTH"/><Field ID="NOTE" Name="メモ" Type="VARCHAR" Size="500"/><Field ID="PHOTO" Name="取込画像" Type="CHAR" Size="200" TypeOptions="IMAGE"/><Key Type="PK" Fields="ID"/></Table><Function ID="FORM" Name="取込単票" Type="XF200" PrimaryTable="Any"><Field Order="010" DataSource="Any.ID" Future="main"/><Tab Order="020" Caption="メモ" Future="tab"><TabField Order="010" DataSource="Any.NOTE" FieldOptions="ROWS(4),COMMENT(元の案内)" Future="field"/><TabField Order="020" DataSource="Any.PHOTO" FieldOptions="WIDTH(400),ROWS(11)" Future="image"/></Tab><Tab Order="010" Caption="年月"><TabField Order="010" DataSource="Any.MONTH"/></Tab></Function><Menu ID="M" Name="Menu"><Option Index="0" FunctionID="FORM"/></Menu></System>`;
  const imported = importLegacyFiles({
    name: 'Imported',
    files: [{ name: 'controls.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    imported.bundle,
    Object.fromEntries(imported.sources.map((source) => [source.document.id, source.tree])),
  );
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '取込タブ' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByLabel('タブ 2 の名前', { exact: true }).fill('案内');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect
    .poll(async () => (await (await page.request.get(base + '/application')).json()).revision)
    .toBe(2);
  await reloadSettled(page);
  await expect(page.getByLabel('タブ 2 の名前', { exact: true })).toHaveValue('案内');
  const persisted = await (await page.request.get(base + '/application')).json();
  expect(persisted.definition.documents[0].attributes.ImageFileFolder).toBe('<CURRENT>/images');
  expect(
    persisted.definition.documents[0].tables[0].fields.find(
      (field: { id: string }) => field.id === 'PHOTO',
    ).attributes.TypeOptions,
  ).toBe('IMAGE');
  expect(persisted.definition.documents[0].functions[0].tabs[1].attributes).toMatchObject({
    Future: 'tab',
  });
  expect(persisted.definition.documents[0].functions[0].fields[2].attributes).toMatchObject({
    Future: 'field',
    FieldOptions: 'ROWS(4),COMMENT(元の案内)',
  });
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  expect(
    (
      await page.request.put(base + '/assets', {
        data: {
          revision: 0,
          asset: {
            path: 'images/native.png',
            name: 'native.png',
            kind: 'image',
            mime: 'image/png',
            metadata: {},
            base64: assetImageFixture.toString('base64'),
          },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '新規登録', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: /^取込単票(?:を登録)?$/ });
  await expect(dialog.getByRole('tab')).toHaveText(['年月', '案内']);
  await dialog.getByLabel('番号', { exact: true }).fill('native');
  await dialog.getByRole('textbox', { name: '年月', exact: true }).fill('2027-01');
  await dialog.getByRole('tab', { name: '案内', exact: true }).click();
  await dialog.getByRole('button', { name: '取込画像の画像を再読込', exact: true }).click();
  await dialog.getByRole('button', { name: '取込画像の画像を選択', exact: true }).click();
  await dialog
    .getByRole('combobox', { name: '取込画像のプロジェクト画像', exact: true })
    .selectOption('native.png');
  await dialog.getByRole('button', { name: '画像選択を確定', exact: true }).click();
  await expect(
    dialog.getByRole('img', { name: '取込画像のプレビュー', exact: true }),
  ).toBeVisible();
  await dialog.getByLabel('メモ', { exact: true }).fill('保存するメモ');
  await expect(dialog.getByText('元の案内', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
  await reloadSettled(page);
  await expect(dialog.getByRole('tab', { name: '案内', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(dialog.getByLabel('メモ', { exact: true })).toHaveValue('保存するメモ');
  await expect(dialog.getByRole('textbox', { name: '取込画像', exact: true })).toHaveValue(
    'native.png',
  );
  await expect(
    dialog.getByRole('img', { name: '取込画像のプレビュー', exact: true }),
  ).toBeVisible();
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const records = await readRecords(page, base + '/execute/FORM/records', { settle: true });
  expect(records.records[0].values).toMatchObject({
    'Any.MONTH': '202701',
    'Any.NOTE': '保存するメモ',
    'Any.PHOTO': 'native.png',
  });
});
