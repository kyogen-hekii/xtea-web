import { recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { expect, test } from './support/runtime-test';
import { optionDialogFixture } from '../fixtures/option-dialog';
import { readRecords } from './support/read-records';
import { optionOwnerFixture } from '../fixtures/option-owners';
import {
  optionHeaderReportFixture,
  optionHeaderReportStages,
  optionHeaderReportTitles,
  optionHeaderReportWidths,
  optionHeaderReportCounts,
  type OptionHeaderReportMode,
  type OptionHeaderReportStage,
} from '../fixtures/option-header-detail-report';
import {
  optionReportFixture,
  optionReportStages,
  optionReportTitles,
  type OptionReportMode,
  type OptionReportStage,
} from '../fixtures/option-report';
import {
  optionDeleteFixture,
  optionDeleteTitles,
  type OptionDeleteMode,
} from '../fixtures/option-delete';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';
import { pressKey, reloadSettled, settled, startAndSettle } from './support/settle';

for (const [prefix, distinct] of [
  ['BrowserOptions', false],
  ['RenamedGraph', true],
] as const) {
  test(
    'ordered duplicate options, keyboard, width, reload, repeated request and cancel: ' + prefix,
    async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: prefix } })
      ).json();
      const base = '/api/projects/' + project.id;
      const fixture = optionDialogFixture(prefix, distinct);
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
      let dialog = page.getByRole('dialog', { name: 'Ordered options', exact: true });
      let options = dialog.getByRole('group', { name: '選択肢' }).getByRole('button');
      await expect(options).toHaveText(['Same', 'Same', 'Tail']);
      await expect(options.nth(0)).toHaveAttribute('aria-pressed', 'true');
      await expect(options.nth(0)).toBeFocused();
      await pressKey(options.nth(0), 'ArrowDown');
      await expect(options.nth(1)).toBeFocused();
      await expect(options.nth(1)).toHaveAttribute('aria-pressed', 'true');
      await pressKey(options.nth(1), 'ArrowUp');
      await expect(options.nth(0)).toBeFocused();
      await pressKey(options.nth(0), 'ArrowDown');
      // Reload restores the authoritative pending request, without replaying the script/write.
      await reloadSettled(page);
      await expect(options.nth(0)).toBeFocused();
      const active = await (await page.request.get(base + '/execute')).json();
      const run = active.execution;
      const replyURL = base + '/execute/runs/' + run.id + '/reply';
      for (const payload of [
        { choice: -1 },
        { choice: 0.5 },
        { choice: 99 },
        { action: 'save', choice: 0 },
        { values: { forged: 'value' }, choice: 0 },
        { stepId: '00000000-0000-4000-8000-000000000000', choice: 0 },
      ]) {
        const response = await page.request.post(replyURL, {
          data: { stepId: run.pending.stepId, cancel: false, values: {}, ...payload },
        });
        expect(response.ok()).toBe(false);
      }
      await pressKey(options.nth(0), 'ArrowDown');
      await pressKey(options.nth(1), 'Enter');
      await expect(options).toHaveCount(4);
      // Same object/options, new request and first selection; even the title is unchanged.
      await expect(options.nth(0)).toHaveAttribute('aria-pressed', 'true');
      await expect(options.nth(0)).toBeFocused();
      const repeated = await page.request.post(replyURL, {
        data: { stepId: run.pending.stepId, cancel: false, choice: 1, values: {} },
      });
      expect(repeated.ok()).toBe(true);
      const stale = await page.request.post(replyURL, {
        data: { stepId: run.pending.stepId, cancel: false, choice: 2, values: {} },
      });
      expect(stale.status()).toBe(409);
      const narrowWidth = await dialog.evaluate((el) => el.getBoundingClientRect().width);
      await pressKey(options.nth(0), 'End');
      await expect(options.nth(3)).toBeFocused();
      await pressKey(options.nth(3), 'Home');
      await expect(options.nth(0)).toBeFocused();
      await pressKey(options.nth(0), 'End');
      await pressKey(options.nth(3), 'Enter');
      dialog = page.getByRole('dialog', { name: 'Wide options', exact: true });
      options = dialog.getByRole('group', { name: '選択肢' }).getByRole('button');
      await expect(dialog).toBeVisible();
      const wideWidth = await dialog.evaluate((el) => el.getBoundingClientRect().width);
      expect(wideWidth).toBeGreaterThan(narrowWidth + 200);
      expect(wideWidth).toBeCloseTo(620, 0);
      await expect(options.nth(0)).toBeFocused();
      await page.setViewportSize({ width: 390, height: 844 });
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        .toBe(true);
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await dialog.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(
        358,
      );
      await reloadSettled(page);
      await expect(options.nth(0)).toBeFocused();
      // Window-close returns -1 to the waiting script, not execution cancellation.
      await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
      await settled(page);
      dialog = page.getByRole('dialog', { name: 'Empty options', exact: true });
      await expect(dialog.getByText('選択肢がありません。')).toBeVisible();
      await pressKey(dialog, 'Escape');
      await expect(page.getByRole('status')).toContainText('Option flow completed');
      const finished = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
      expect(finished.result).toMatchObject({
        FIRST: 1,
        SECOND: 3,
        THIRD: -1,
        EMPTY: -1,
        COUNT: 4,
      });
      expect(finished.commits).toBe(1);
      const rows = await readRecords(page, base + '/execute/' + prefix + '_List/records', {
        settle: true,
      });
      expect(rows.total).toBe(1);
      expect(
        (await (await page.request.get(base + '/execute')).json()).session.attributes.OptionRuns,
      ).toBe('1');
      expect(errors).toEqual([]);
    },
  );
}

test('mouse choice and cancel button return numeric values; leaving the run discards provisional writes', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Mouse options' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const f = optionDialogFixture('MouseOptions');
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: f.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: f.document.id },
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: 'Ordered options', exact: true });
  await dialog.getByRole('button', { name: 'Tail', exact: true }).click();
  await expect(dialog.getByRole('group', { name: '選択肢' }).getByRole('button')).toHaveCount(4);
  await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await settled(page);
  dialog = page.getByRole('dialog', { name: 'Wide options', exact: true });
  await expect(dialog).toBeVisible();
  const active = await (await page.request.get(base + '/execute')).json();
  await dialog.getByRole('button', { name: 'Same', exact: true }).nth(0).click();
  await settled(page);
  dialog = page.getByRole('dialog', { name: 'Empty options', exact: true });
  await expect(dialog.getByRole('button', { name: 'キャンセル', exact: true })).toBeFocused();
  await pressKey(dialog.getByRole('button', { name: 'キャンセル', exact: true }), 'Enter');
  await expect(page.getByRole('status')).toContainText('Option flow completed');
  const done = await (await page.request.get(base + '/execute/runs/' + active.execution.id)).json();
  expect(done.result).toMatchObject({ FIRST: 2, SECOND: -1, THIRD: 0, EMPTY: -1 });
  // A second run would duplicate the committed key, so use a separate empty project
  // to distinguish run cancellation from the script-visible dialog cancellation.
  const { project: other } = await (
    await page.request.post('/api/projects', { data: { name: 'Discard options' } })
  ).json();
  const otherBase = '/api/projects/' + other.id;
  await page.request.put(otherBase + '/application', {
    data: { revision: 0, definition: f.definition },
  });
  await page.request.post(otherBase + '/application/apply', {
    data: { revision: 1, documentId: f.document.id },
  });
  await page.goto('/#/projects/' + other.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  await expect(page.getByRole('dialog', { name: 'Ordered options', exact: true })).toBeVisible();
  const waiting = await (await page.request.get(otherBase + '/execute')).json();
  await page.request.delete(otherBase + '/execute/runs/' + waiting.execution.id, { data: {} });
  const rows = await readRecords(page, otherBase + '/execute/MouseOptions_List/records', {
    settle: true,
  });
  expect(rows.total).toBe(0);
});

for (const type of ['XF110', 'XF310'] as const)
  for (const atomic of [false, true])
    for (const outcome of ['save', 'check', 'decline', 'failure', 'cancel'] as const)
      test(`resumed ${type} ${atomic ? 'atomic/common child' : 'ordinary'} options: ${outcome}`, async ({
        page,
      }) => {
        const f = optionOwnerFixture(type, atomic);
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        const { project } = await (
          await page.request.post('/api/projects', { data: { name: f.prefix } })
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
        if (type === 'XF110') {
          const seed = await (
            await page.request.post(base + '/execute/' + f.batch.seed.id + '/start', {
              data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
            })
          ).json();
          expect(seed.status, seed.error).toBe('completed');
        } else {
          for (const [fn, values] of [
            [f.prefix + '_PROJECT_EDIT', { TENANT: '2026', CODE: 'A', TITLE: 'before' }],
            [f.prefix + '_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' }],
          ] as const)
            expect(
              (
                await page.request.post(base + '/execute/' + fn + '/records', {
                  headers: recordSeedHeaders(),
                  data: { definitionRevision: 1, values },
                })
              ).ok(),
            ).toBe(true);
        }
        const started = await (
          await page.request.post(
            base + '/execute/' + (atomic ? f.root.id : f.owner.id) + '/start',
            {
              data: {
                requestId: crypto.randomUUID(),
                definitionRevision: 1,
                parameters: { ...f.parameters, FAIL: outcome === 'failure' },
              },
            },
          )
        ).json();
        expect(started.status, started.error).toBe('waiting');
        await page.goto('/#/projects/' + project.id + '/run');
        const editor =
          type === 'XF310' && !atomic
            ? page.locator('.script-launcher')
            : page.getByRole('dialog', { name: f.owner.name, exact: true });
        if (type === 'XF110') {
          await editor.getByRole('button', { name: '検索', exact: true }).click();
          // Descending ID order: select only ID 1 (the third displayed row).
          await editor.getByRole('checkbox', { name: '3行を選択', exact: true }).check();
          await editor.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
          await editor.getByRole('textbox', { name: '1行 数量', exact: true }).fill('12');
          await editor
            .getByRole('button', {
              name: outcome === 'check' ? '更新検査（CHECK）' : '更新',
              exact: true,
            })
            .click();
        } else {
          await editor.getByLabel('プロジェクト名', { exact: true }).fill('after');
          await editor
            .getByRole('region', { name: '明細行 1', exact: true })
            .getByLabel('作業名', { exact: true })
            .fill('after');
          await editor
            .getByRole('button', {
              name: outcome === 'check' ? '入力を確認' : 'まとめて保存',
              exact: true,
            })
            .click();
        }
        const active = async () =>
          (await (await page.request.get(base + '/execute')).json()).execution;
        const sideRows = async () =>
          (
            await readRecords(page, base + '/execute/' + f.effectsList.id + '/records', {
              settle: true,
            })
          ).total;
        const replyURL = base + '/execute/runs/' + started.id + '/reply';
        const continuedBU = type === 'XF110' && outcome === 'decline';
        const titles =
          outcome === 'check' ||
          (!continuedBU && outcome === 'decline' && type === 'XF110') ||
          outcome === 'cancel'
            ? ['Before write', 'After write']
            : ['Before write', 'After write', 'After owner write'];
        for (const title of titles) {
          const dialog = page.getByRole('dialog', { name: title, exact: true });
          await expect(dialog).toBeVisible();
          const pending = await active();
          // Direct-query routes cannot bypass this client's live owner; raw DB
          // invariance throughout each wait is asserted in the focused unit matrix.
          expect(
            (await page.request.get(base + '/execute/' + f.effectsList.id + '/records')).status(),
          ).toBe(409);
          await reloadSettled(page);
          const options = dialog.getByRole('group', { name: '選択肢' }).getByRole('button');
          await expect(options.nth(0)).toBeFocused();
          expect((await active()).pending.stepId).toBe(pending.pending.stepId);
          const forged = await page.request.post(replyURL, {
            data: { stepId: pending.pending.stepId, cancel: false, values: {}, choice: 99 },
          });
          expect(forged.ok()).toBe(false);
          if (title === 'After write' && outcome === 'cancel') {
            expect(
              (await page.request.delete(base + '/execute/runs/' + started.id, { data: {} })).ok(),
            ).toBe(true);
            await reloadSettled(page);
            break;
          }
          const responsePromise = page.waitForResponse(
            (r) => r.url().endsWith('/reply') && r.request().method() === 'POST',
          );
          if (title === 'After write' && outcome === 'decline')
            await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
          else {
            await pressKey(options.nth(0), 'ArrowDown');
            await pressKey(options.nth(1), 'Enter');
          }
          const response = await responsePromise;
          expect(response.ok()).toBe(true);
          const answer = response.request().postDataJSON();
          const next = await response.json();
          const replay = await page.request.post(replyURL, { data: answer });
          expect(replay.ok()).toBe(true);
          expect(await replay.json()).toEqual(next);
          const stale = await page.request.post(replyURL, {
            data: { ...answer, cancel: false, choice: 0 },
          });
          expect(stale.status()).toBe(409);
        }
        const done = await (await page.request.get(base + '/execute/runs/' + started.id)).json();
        if (outcome === 'save') {
          expect(done.status, done.error).toBe('completed');
          expect(done.commits).toBe(1);
        } else if (outcome === 'check') {
          await expect(editor).toBeVisible();
          expect(done.pending.dialog.kind).toBe(type === 'XF110' ? 'batch' : 'aggregate');
          await page.request.delete(base + '/execute/runs/' + started.id, { data: {} });
        } else if (continuedBU || (type === 'XF110' && outcome === 'failure')) {
          expect(done.status, done.error).toBe('completed');
          expect(done.commits).toBe(continuedBU ? 1 : 0);
          expect(done.result.RETURN_CODE).toBe(continuedBU ? '20' : '99');
          if (!continuedBU) expect(done.result).not.toHaveProperty('RETURN_MESSAGE');
          expect(done.errorDiagnostics).toEqual([
            expect.stringContaining(continuedBU ? 'option declined' : 'late owner failure'),
          ]);
        } else if (outcome !== 'cancel') {
          const diagnosis = outcome === 'failure' ? 'late owner failure' : 'option declined';
          if (type === 'XF310') {
            expect(done).toMatchObject({
              status: 'completed',
              commits: 0,
              result: { RETURN_CODE: outcome === 'failure' ? '99' : '20' },
            });
            expect(done.aggregateSaved).toBeUndefined();
            expect(done.pending).toBeUndefined();
            expect(done.logs.join('\n')).toContain(diagnosis);
          } else if (!atomic) {
            expect(done).toMatchObject({ status: 'completed', result: { RETURN_CODE: '99' } });
            expect(done.result).not.toHaveProperty('RETURN_MESSAGE');
            expect(done.logs.join('\n')).toContain(diagnosis);
          } else {
            expect(
              done.error ?? done.result?.RETURN_MESSAGE ?? done.pending?.dialog.message,
            ).toContain(diagnosis);
            if (done.status === 'waiting')
              await page.request.delete(base + '/execute/runs/' + started.id, { data: {} });
          }
        }
        // The ordinary XF310 launcher automatically opens the saved header again.
        const reopened = await active();
        if (reopened?.status === 'waiting')
          await page.request.delete(base + '/execute/runs/' + reopened.id, { data: {} });
        const checkCommitsScriptWrites =
          outcome === 'check' && process.env.XTEA_S12_FORCE_HOST === '1';
        expect(await sideRows()).toBe(
          outcome === 'save' || checkCommitsScriptWrites ? (atomic ? 2 : 1) : 0,
        );
        const record = await (
          await page.request.post(
            base +
              '/execute/' +
              (type === 'XF110' ? f.batch.edit.id : f.prefix + '_PROJECT_EDIT') +
              '/record',
            {
              data: type === 'XF110' ? { TENANT: '2026', ID: '1' } : f.parameters,
            },
          )
        ).json();
        expect(
          record.values[
            type === 'XF110' ? f.batch.table.id + '.COUNT' : f.prefix + '_PROJECT.TITLE'
          ],
        ).toBe(
          outcome === 'save' || continuedBU
            ? type === 'XF110'
              ? '12'
              : 'after'
            : type === 'XF110'
              ? '1'
              : 'before',
        );
        expect(errors).toEqual([]);
      });

const deleteCases: { mode: OptionDeleteMode; outcome: string; stop?: string }[] = [
  { mode: 'direct', outcome: 'finish' },
  { mode: 'child', outcome: 'decline', stop: 'Header BD after write' },
  { mode: 'child', outcome: 'failure', stop: 'Header AD' },
  { mode: 'child', outcome: 'cancel', stop: 'Header AD' },
  { mode: 'checkpoint', outcome: 'cancel', stop: 'Header AD' },
  { mode: 'atomicCheck', outcome: 'finish' },
  { mode: 'atomicWrite', outcome: 'finish' },
  { mode: 'atomicCheck', outcome: 'failure', stop: 'Header AD' },
  { mode: 'atomicWrite', outcome: 'cancel', stop: 'Header AD' },
  { mode: 'rollback', outcome: 'finish' },
];
for (const alternate of [false, true])
  for (const { mode, outcome, stop } of deleteCases)
    test(`native DELETE options ${alternate ? 'date schedule' : 'composite invoices'} ${mode} ${outcome}: restore and replay across BD/AD`, async ({
      page,
    }) => {
      const f = optionDeleteFixture(alternate, mode);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: f.document.name } })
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
        ['HeaderEdit', { ...f.key, TITLE: 'original' }],
        ['LineEdit', { ...f.rowLinks(f.key), TEXT: 'original line' }],
      ] as const)
        expect(
          (
            await page.request.post(base + '/execute/' + fn + '/records', {
              headers: recordSeedHeaders(),
              data: { definitionRevision: 1, values },
            })
          ).ok(),
        ).toBe(true);
      const snapshot = () => {
        const db = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'), {
          readOnly: true,
        });
        try {
          return {
            tables: f.document.tables.map((table) =>
              db
                .prepare(
                  'SELECT * FROM ' +
                    quote(physicalTable(db, f.document.id, table.id)) +
                    ' ORDER BY rowid',
                )
                .all(),
            ),
            history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
            versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
          };
        } finally {
          db.close();
        }
      };
      let baseline = snapshot();
      const started = await (
        await page.request.post(base + '/execute/' + f.startFunction.id + '/start', {
          data: {
            requestId: crypto.randomUUID(),
            definitionRevision: 1,
            parameters: { ...f.key, FAIL: outcome === 'failure' ? stop : '' },
          },
        })
      ).json();
      expect(started.status, started.error).toBe('waiting');
      const replyURL = base + '/execute/runs/' + started.id + '/reply';
      await page.goto('/#/projects/' + project.id + '/run');
      const editor = page.locator('.aggregate-editor');
      await editor
        .getByRole('region', { name: '明細行 1', exact: true })
        .getByRole('button', { name: '行を削除', exact: true })
        .click();
      await editor.getByRole('button', { name: '見出しを削除（定義操作）', exact: true }).click();
      await page
        .getByRole('dialog', { name: '見出し削除の確認', exact: true })
        .getByRole('button', { name: '削除する', exact: true })
        .click();
      await settled(page);
      for (const title of optionDeleteTitles) {
        const dialog = page.getByRole('dialog', { name: title, exact: true });
        await expect(dialog).toBeVisible();
        if (mode === 'checkpoint' && title === 'Header AD') {
          const committed = snapshot();
          expect(committed.tables).toMatchObject([
            [],
            [],
            [{ ID: 11 }, { ID: 12 }, { ID: 20 }, { ID: 21 }, { ID: 90 }],
          ]);
          expect(committed.history.length - baseline.history.length).toBe(7);
          expect(committed.versions.length - baseline.versions.length).toBe(5);
          baseline = committed;
        }
        expect(snapshot()).toEqual(baseline);
        const pending = (await (await page.request.get(base + '/execute')).json()).execution;
        await reloadSettled(page);
        const options = dialog.getByRole('group', { name: '選択肢' }).getByRole('button');
        await expect(options).toHaveText(['Continue', 'Continue']);
        await expect(options.nth(0)).toBeFocused();
        await expect(options.nth(0)).toHaveAttribute('aria-pressed', 'true');
        expect(
          (await (await page.request.get(base + '/execute')).json()).execution.pending.stepId,
        ).toBe(pending.pending.stepId);
        for (const patch of [
          { choice: 2 },
          { choice: 1, values: { invented: 'x' } },
          { choice: 1, stepId: crypto.randomUUID() },
        ]) {
          expect(
            (
              await page.request.post(replyURL, {
                data: { stepId: pending.pending.stepId, cancel: false, values: {}, ...patch },
              })
            ).ok(),
          ).toBe(false);
          expect(snapshot()).toEqual(baseline);
        }
        if (title === stop && outcome === 'cancel') {
          expect(
            (await page.request.delete(base + '/execute/runs/' + started.id, { data: {} })).ok(),
          ).toBe(true);
          expect(
            (
              await page.request.post(replyURL, {
                data: { stepId: pending.pending.stepId, cancel: false, values: {}, choice: 1 },
              })
            ).ok(),
          ).toBe(false);
          await reloadSettled(page);
          break;
        }
        const responsePromise = page.waitForResponse(
          (r) => r.url().endsWith('/reply') && r.request().method() === 'POST',
        );
        if (title === stop && outcome === 'decline')
          await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
        else {
          await pressKey(options.nth(0), 'ArrowDown');
          await pressKey(options.nth(1), 'Enter');
        }
        const response = await responsePromise;
        expect(response.ok()).toBe(true);
        const next = await response.json();
        const answer = response.request().postDataJSON();
        const replay = await page.request.post(replyURL, { data: answer });
        expect(replay.ok()).toBe(true);
        expect(await replay.json()).toEqual(next);
        expect(
          (
            await page.request.post(replyURL, { data: { ...answer, cancel: false, choice: 0 } })
          ).status(),
        ).toBe(409);
        if (title === stop) break;
      }
      const done = await (await page.request.get(base + '/execute/runs/' + started.id)).json();
      if (outcome === 'finish' && mode !== 'rollback') {
        expect(done.status, done.error).toBe('completed');
        expect(done.result).toMatchObject({
          DETAIL_BD: 1,
          DETAIL_AD: 1,
          HEADER_BD: 1,
          HEADER_AFTER: 1,
          HEADER_AD: 1,
        });
        expect(done.commits).toBe(1);
        if (mode === 'atomicCheck') expect(snapshot()).toEqual(baseline);
        else {
          const after = snapshot();
          expect(after.tables.slice(0, 2)).toEqual([[], []]);
          expect(after.tables[2]).toHaveLength(mode === 'direct' ? 4 : 5);
          expect(after.history.length - baseline.history.length).toBe(mode === 'direct' ? 6 : 7);
          expect(after.versions.length - baseline.versions.length).toBe(mode === 'direct' ? 4 : 5);
        }
      } else {
        if (outcome !== 'cancel') {
          expect(done.status, done.error).toBe('completed');
          expect(done.pending).toBeUndefined();
          expect(done.result.RETURN_CODE).toBe('99');
          // The outer check-only evaluator did not commit the failed DELETE;
          // its root still runs its own empty commit after the child returns.
          expect(done.commits).toBe(mode === 'atomicCheck' ? 1 : 0);
          expect(done.logs.join('\n')).toContain(
            mode === 'rollback'
              ? 'explicit option rollback'
              : outcome === 'decline'
                ? 'option declined: ' + stop
                : 'option failure: ' + stop,
          );
        }
        expect(snapshot()).toEqual(baseline);
      }
      const attributes = (await (await page.request.get(base + '/execute')).json()).session
        .attributes;
      // Session memory survives CHECK/failure/cancel independently of SQL rows.
      expect(attributes.OptionDelete).toBe('pending');
      expect(attributes.OptionDeleteLater).toBe(mode === 'checkpoint' ? 'discard' : undefined);
      expect(errors).toEqual([]);
    });

const reportCases: {
  mode: OptionReportMode;
  outcome: 'finish' | 'decline' | 'failure' | 'cancel';
  direct?: boolean;
  stop?: OptionReportStage;
}[] = [
  { mode: 'ordinary', outcome: 'finish', direct: true },
  { mode: 'ordinary', outcome: 'finish' },
  { mode: 'ordinary', outcome: 'decline', stop: 'second' },
  { mode: 'ordinary', outcome: 'failure', stop: 'third' },
  { mode: 'ordinary', outcome: 'cancel', stop: 'nested' },
  { mode: 'checkpoint', outcome: 'cancel', stop: 'third' },
  { mode: 'rollback', outcome: 'finish' },
  { mode: 'check', outcome: 'finish' },
];
for (const alternate of [false, true])
  for (const { mode, outcome, direct = false, stop } of reportCases)
    test(`XF290 options ${alternate ? 'imported compound' : 'Web single'} ${mode} ${direct ? 'direct' : 'common child'} ${outcome}: repeat, nested, widths, restore and shared checkpoints`, async ({
      page,
    }) => {
      const f = optionReportFixture(alternate, mode);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: f.prefix } })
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
          await page.request.post(base + '/execute/' + f.edit.id + '/records', {
            headers: recordSeedHeaders(),
            data: { definitionRevision: 1, values: { ...f.key, TITLE: 'Option report record' } },
          })
        ).ok(),
      ).toBe(true);
      const observe = () => {
        const db = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'), {
          readOnly: true,
        });
        try {
          return {
            tables: f.document.tables.map((t) =>
              db
                .prepare(
                  'SELECT * FROM ' +
                    quote(physicalTable(db, f.document.id, t.id)) +
                    ' ORDER BY rowid',
                )
                .all(),
            ),
            history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
            versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
          };
        } finally {
          db.close();
        }
      };
      const attributes = async () =>
        (await (await page.request.get(base + '/execute')).json()).session.attributes;
      const baseline = observe();
      let committed = baseline;
      const started = await (
        await page.request.post(
          base + '/execute/' + (direct ? f.report.id : f.root.id) + '/start',
          {
            data: {
              requestId: crypto.randomUUID(),
              definitionRevision: 1,
              parameters: { ...f.key, OUTCOME: outcome, STOP: stop ?? '' },
            },
          },
        )
      ).json();
      expect(started.status, started.error).toBe('waiting');
      const replyURL = base + '/execute/runs/' + started.id + '/reply';
      const state = async () =>
        await (await page.request.get(base + '/execute/runs/' + started.id)).json();
      await page.goto('/#/projects/' + project.id + '/run');
      for (let i = 0; i < optionReportStages.length; i++) {
        const stage = optionReportStages[i]!;
        const dialog = page.getByRole('dialog', { name: optionReportTitles[i], exact: true });
        await expect(dialog).toBeVisible();
        if (mode === 'checkpoint' && stage === 'third') {
          committed = observe();
          expect(committed.tables[1]!.map((r) => r.CODE)).toEqual([
            'PARENT',
            'REPORT_BEFORE',
            'REPORT_AFTER',
            'CHILD',
          ]);
          expect(committed.history.length - baseline.history.length).toBe(4);
          expect(committed.versions.length - baseline.versions.length).toBe(4);
          expect(await attributes()).toMatchObject({
            optionParent: 'pending',
            optionReport: 'pending',
            optionChild: 'pending',
          });
        }
        expect(observe()).toEqual(committed);
        const pending = await state();
        await reloadSettled(page);
        const options = dialog.getByRole('group', { name: '選択肢' }).getByRole('button');
        await expect(options).toHaveCount([3, 4, 2, 4][i]!);
        await expect(options.nth(0)).toHaveText('Same');
        await expect(options.nth(1)).toHaveText('Same');
        await expect(options.nth(0)).toBeFocused();
        await expect(options.nth(0)).toHaveAttribute('aria-pressed', 'true');
        expect((await state()).pending.stepId).toBe(pending.pending.stepId);
        expect((await state()).pending.dialog.width).toBe([62, 62, 360, 620][i]);
        const width = await dialog.evaluate((el) => el.getBoundingClientRect().width);
        expect(width).toBeCloseTo([220, 220, 360, 620][i]!, 0);
        if (stage === 'third') {
          await page.setViewportSize({ width: 390, height: 844 });
          await expect
            .poll(() => dialog.evaluate((el) => el.getBoundingClientRect().width))
            .toBeLessThanOrEqual(358);
          expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ).toBe(true);
        }
        for (const patch of [
          { choice: 99 },
          { choice: 1, values: { invented: 'x' } },
          { choice: 1, action: 'save' },
          { cancel: true, choice: 1 },
          { choice: 1, stepId: crypto.randomUUID() },
        ]) {
          expect(
            (
              await page.request.post(replyURL, {
                data: { stepId: pending.pending.stepId, cancel: false, values: {}, ...patch },
              })
            ).ok(),
          ).toBe(false);
          expect(await state()).toEqual(pending);
          expect(observe()).toEqual(committed);
        }
        if (stage === stop && outcome === 'cancel') {
          expect(
            (await page.request.delete(base + '/execute/runs/' + started.id, { data: {} })).ok(),
          ).toBe(true);
          expect(
            (
              await page.request.post(replyURL, {
                data: { stepId: pending.pending.stepId, cancel: false, values: {}, choice: 1 },
              })
            ).ok(),
          ).toBe(false);
          await reloadSettled(page);
          break;
        }
        const responded = page.waitForResponse(
          (r) => r.url().endsWith('/reply') && r.request().method() === 'POST',
        );
        if (stage === stop && outcome === 'decline')
          await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
        else if (stage === 'second' && outcome === 'finish') await pressKey(dialog, 'Escape'); // -1 resumes this same report, not run cancellation.
        else {
          await pressKey(options.nth(0), 'ArrowDown');
          if (stage === 'third') await pressKey(options.nth(1), 'ArrowDown');
          await pressKey(options.nth(stage === 'third' ? 2 : 1), 'Enter');
        }
        const response = await responded;
        expect(response.ok()).toBe(true);
        const next = await response.json();
        const answer = response.request().postDataJSON();
        const replay = await page.request.post(replyURL, { data: answer });
        expect(replay.ok()).toBe(true);
        expect(await replay.json()).toEqual(next);
        expect(
          (
            await page.request.post(replyURL, { data: { ...answer, cancel: false, choice: 0 } })
          ).status(),
        ).toBe(409);
        if (stage === stop) break;
      }
      let done = await state();
      if (outcome === 'finish') {
        if (mode === 'check') {
          expect(done.status, done.error).toBe('completed');
          expect(done.result).toMatchObject({ CHECK: 0 });
          expect(done.commits).toBe(1);
          expect(done.outputs ?? []).toEqual([]);
          expect(observe()).toEqual(baseline);
          expect((await attributes()).optionReport).toBe('pending');
        } else {
          const checkpoint = observe();
          const codes =
            mode === 'rollback'
              ? ['REPORT_TAIL']
              : [
                  ...(direct ? [] : ['PARENT']),
                  'REPORT_BEFORE',
                  'REPORT_AFTER',
                  'CHILD',
                  'REPORT_TAIL',
                ];
          expect(checkpoint.tables[1]!.map((r) => r.CODE)).toEqual(codes);
          expect(checkpoint.history.length - baseline.history.length).toBe(codes.length);
          expect(checkpoint.versions.length - baseline.versions.length).toBe(codes.length);
          expect(done.commits).toBe(1);
          if (!direct) {
            const caller = page.getByRole('dialog', { name: 'Caller after report', exact: true });
            await expect(caller).toBeVisible();
            await reloadSettled(page);
            expect(observe()).toEqual(checkpoint);
            expect((await attributes()).optionCallerAfter).toBeUndefined();
            await caller.getByRole('button', { name: 'Finish', exact: true }).click();
            await expect(caller).toHaveCount(0);
            done = await state();
            expect(done.commits).toBe(2);
            const after = observe();
            expect(after.tables[1]).toHaveLength(codes.length + 1);
            expect(after.history.length - checkpoint.history.length).toBe(1);
            expect(after.versions.length - checkpoint.versions.length).toBe(1);
          }
          expect(done.status, done.error).toBe('completed');
          expect(done.result).toMatchObject({
            FIRST: 1,
            SECOND: -1,
            NESTED: 1,
            THIRD: 2,
            COUNT: 4,
          });
          expect(done.outputs).toHaveLength(1);
          expect((await attributes()).optionReport).toBe('pending');
        }
      } else {
        if (!direct && outcome !== 'cancel') {
          expect(done.pending?.dialog.title, done.error).toBe('Caller after report');
          expect(done.logs.join('\n')).toContain(
            `option ${outcome === 'decline' ? 'declined' : 'failure'}: ${stop}`,
          );
          expect(observe()).toEqual(committed);
          await expect(
            page.getByRole('dialog', { name: 'Caller after report', exact: true }),
          ).toBeVisible();
          expect(
            (await page.request.delete(base + '/execute/runs/' + started.id, { data: {} })).ok(),
          ).toBe(true);
          done = await state();
          expect(done.status).toBe('cancelled');
        } else {
          expect(done.status, done.error).toBe(outcome === 'cancel' ? 'cancelled' : 'failed');
          if (outcome !== 'cancel')
            expect(done.error).toContain(
              `option ${outcome === 'decline' ? 'declined' : 'failure'}: ${stop}`,
            );
        }
        expect(done.commits).toBe(mode === 'checkpoint' ? 1 : 0);
        expect(done.outputs ?? []).toEqual([]);
        expect(observe()).toEqual(committed);
      }
      expect(errors).toEqual([]);
    });

const headerReportCases: {
  mode: OptionHeaderReportMode;
  outcome: 'finish' | 'decline' | 'failure' | 'cancel';
  direct?: boolean;
  stop?: OptionHeaderReportStage;
}[] = [
  { mode: 'ordinary', outcome: 'finish', direct: true },
  { mode: 'ordinary', outcome: 'finish' },
  { mode: 'ordinary', outcome: 'decline', stop: 'H:second' },
  { mode: 'ordinary', outcome: 'failure', stop: 'H:third' },
  { mode: 'ordinary', outcome: 'cancel', stop: 'H:nested' },
  { mode: 'ordinary', outcome: 'decline', stop: 'L:second' },
  { mode: 'ordinary', outcome: 'failure', stop: 'L:third' },
  { mode: 'ordinary', outcome: 'cancel', stop: 'L:nested' },
  { mode: 'ordinary', outcome: 'failure', stop: 'N:fresh' },
  { mode: 'checkpoint', outcome: 'cancel', stop: 'L:third' },
  { mode: 'rollback', outcome: 'finish' },
  { mode: 'check', outcome: 'finish' },
];
for (const alternate of [false, true])
  for (const { mode, outcome, direct = false, stop } of headerReportCases)
    test(`XF390 options ${alternate ? 'imported compound' : 'Web single'} ${mode} ${direct ? 'direct' : 'common child'} ${outcome} ${stop ?? ''}: header/detail repeats, child, widths, restore and shared transactions`, async ({
      page,
    }) => {
      const f = optionHeaderReportFixture(alternate, mode);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: f.prefix } })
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
      const launch = async (fn: string, parameters = {}) =>
        (
          await page.request.post(base + '/execute/' + fn + '/start', {
            data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters },
          })
        ).json();
      const seeded = await launch(f.seed.id);
      expect(seeded.status, seeded.error).toBe('completed');
      const observe = () => {
        const db = new DatabaseSync(join(e2eDataRoot(), project.id, 'data.sqlite3'), {
          readOnly: true,
        });
        try {
          return {
            tables: f.document.tables.map((t) => {
              const q = db.prepare(
                'SELECT * FROM ' +
                  quote(physicalTable(db, f.document.id, t.id)) +
                  ' ORDER BY rowid',
              );
              q.setReadBigInts(true);
              return q.all();
            }),
            history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
            versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
          };
        } finally {
          db.close();
        }
      };
      const attributes = async () =>
        (await (await page.request.get(base + '/execute')).json()).session.attributes;
      const baseline = observe();
      let committed = baseline;
      const started = await launch(direct ? f.report.id : f.root.id, {
        ...f.key,
        OUTCOME: outcome,
        STOP: stop ?? '',
      });
      expect(started.status, started.error).toBe('waiting');
      const replyURL = base + '/execute/runs/' + started.id + '/reply';
      const state = async () =>
        (await page.request.get(base + '/execute/runs/' + started.id)).json();
      await page.goto('/#/projects/' + project.id + '/run');
      for (let i = 0; i < optionHeaderReportStages.length; i++) {
        const stage = optionHeaderReportStages[i]!;
        const dialog = page.getByRole('dialog', { name: optionHeaderReportTitles[i], exact: true });
        await expect(dialog).toBeVisible();
        if (mode === 'checkpoint' && stage === 'L:third') {
          committed = observe();
          expect(
            committed.tables
              .at(-1)!
              .map((r) => String(r.CODE))
              .sort(),
          ).toEqual(
            [
              'PARENT',
              'H_BEFORE',
              'H_AFTER',
              'H_CHILD',
              'H_TAIL',
              'L_BEFORE',
              'L_AFTER',
              'L_CHILD',
            ].sort(),
          );
          expect(committed.history.length - baseline.history.length).toBe(8);
          expect(committed.versions.length - baseline.versions.length).toBe(8);
          expect(await attributes()).toMatchObject({
            optionParent: 'pending',
            optionH: 'pending',
            optionHTail: 'pending',
            optionL: 'pending',
            optionLChild: 'pending',
          });
        }
        expect(observe()).toEqual(committed);
        const pending = await state();
        expect(pending.outputs ?? []).toEqual([]);
        await reloadSettled(page);
        const options = dialog.getByRole('group', { name: '選択肢' }).getByRole('button');
        await expect(options).toHaveCount(optionHeaderReportCounts[i]!);
        await expect(options.nth(0)).toHaveText('Same');
        await expect(options.nth(1)).toHaveText('Same');
        await expect(options.nth(0)).toBeFocused();
        await expect(options.nth(0)).toHaveAttribute('aria-pressed', 'true');
        expect((await state()).pending.stepId).toBe(pending.pending.stepId);
        expect(pending.pending.dialog.width).toBe(optionHeaderReportWidths[i]);
        expect(await dialog.evaluate((el) => el.getBoundingClientRect().width)).toBeCloseTo(
          Math.max(220, optionHeaderReportWidths[i]!),
          0,
        );
        if (stage.endsWith(':third')) {
          await page.setViewportSize({ width: 390, height: 844 });
          await expect
            .poll(() => dialog.evaluate((el) => el.getBoundingClientRect().width))
            .toBeLessThanOrEqual(358);
          expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ).toBe(true);
          await page.setViewportSize({ width: 1280, height: 720 });
        }
        for (const patch of [
          { choice: 99 },
          { choice: 1, values: { invented: 'x' } },
          { choice: 1, action: 'save' },
          { cancel: true, choice: 1 },
          { choice: 1, stepId: crypto.randomUUID() },
        ]) {
          expect(
            (
              await page.request.post(replyURL, {
                data: { stepId: pending.pending.stepId, cancel: false, values: {}, ...patch },
              })
            ).ok(),
          ).toBe(false);
          expect(await state()).toEqual(pending);
          expect(observe()).toEqual(committed);
        }
        if (stage === stop && outcome === 'cancel') {
          expect(
            (await page.request.delete(base + '/execute/runs/' + started.id, { data: {} })).ok(),
          ).toBe(true);
          expect(
            (
              await page.request.post(replyURL, {
                data: { stepId: pending.pending.stepId, cancel: false, values: {}, choice: 1 },
              })
            ).ok(),
          ).toBe(false);
          await reloadSettled(page);
          break;
        }
        const responded = page.waitForResponse(
          (r) => r.url().endsWith('/reply') && r.request().method() === 'POST',
        );
        if (stage === stop && outcome === 'decline')
          await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
        else if (stage.endsWith(':second') && outcome === 'finish')
          await pressKey(dialog, 'Escape');
        else {
          await pressKey(options.nth(0), 'ArrowDown');
          if (stage.endsWith(':third')) await pressKey(options.nth(1), 'ArrowDown');
          await pressKey(options.nth(stage.endsWith(':third') ? 2 : 1), 'Enter');
        }
        const response = await responded;
        expect(response.ok()).toBe(true);
        const next = await response.json();
        const answer = response.request().postDataJSON();
        const replay = await page.request.post(replyURL, { data: answer });
        expect(replay.ok()).toBe(true);
        expect(await replay.json()).toEqual(next);
        expect(
          (
            await page.request.post(replyURL, { data: { ...answer, cancel: false, choice: 0 } })
          ).status(),
        ).toBe(409);
        if (stage === stop) break;
      }
      let done = await state();
      if (outcome === 'finish') {
        if (mode === 'check') {
          expect(done.status, done.error).toBe('completed');
          expect(done.result).toMatchObject({ CHECK: 0 });
          expect(done.commits).toBe(1);
          expect(done.outputs ?? []).toEqual([]);
          expect(observe()).toEqual(baseline);
          expect((await attributes()).optionH).toBe('pending');
          expect((await attributes()).optionL).toBe('pending');
        } else {
          const checkpoint = observe();
          const codes =
            mode === 'rollback'
              ? ['L_TAIL', 'N_BEFORE']
              : [
                  ...(direct ? [] : ['PARENT']),
                  'H_BEFORE',
                  'H_AFTER',
                  'H_CHILD',
                  'H_TAIL',
                  'L_BEFORE',
                  'L_AFTER',
                  'L_CHILD',
                  'L_TAIL',
                  'N_BEFORE',
                ];
          expect(
            checkpoint.tables
              .at(-1)!
              .map((r) => String(r.CODE))
              .sort(),
          ).toEqual([...codes].sort());
          expect(checkpoint.history.length - baseline.history.length).toBe(codes.length);
          expect(checkpoint.versions.length - baseline.versions.length).toBe(codes.length);
          expect(done.commits).toBe(1);
          if (!direct) {
            const caller = page.getByRole('dialog', {
              name: 'Caller after header report',
              exact: true,
            });
            await expect(caller).toBeVisible();
            await reloadSettled(page);
            expect(observe()).toEqual(checkpoint);
            expect((await attributes()).optionCallerAfter).toBeUndefined();
            await caller.getByRole('button', { name: 'Finish', exact: true }).click();
            await expect(caller).toHaveCount(0);
            done = await state();
            expect(done.commits).toBe(2);
            expect(observe().history.length - checkpoint.history.length).toBe(1);
            expect(observe().versions.length - checkpoint.versions.length).toBe(1);
          }
          expect(done.status, done.error).toBe('completed');
          expect(done.result).toMatchObject({
            H_FIRST: 1,
            H_SECOND: -1,
            H_NESTED: 1,
            H_THIRD: 2,
            H_COUNT: 4,
            L_FIRST: 1,
            L_SECOND: -1,
            L_NESTED: 1,
            L_THIRD: 2,
            L_COUNT: 4,
            N_FRESH: 1,
          });
          expect(done.outputs).toHaveLength(1);
          expect((await attributes()).optionH).toBe('pending');
        }
      } else {
        if (!direct && outcome !== 'cancel') {
          expect(done.pending?.dialog.title, done.error).toBe('Caller after header report');
          expect(done.logs.join('\n')).toContain(
            `option ${outcome === 'decline' ? 'declined' : 'failure'}: ${stop}`,
          );
          expect(observe()).toEqual(committed);
          await expect(
            page.getByRole('dialog', { name: 'Caller after header report', exact: true }),
          ).toBeVisible();
          expect(
            (await page.request.delete(base + '/execute/runs/' + started.id, { data: {} })).ok(),
          ).toBe(true);
          done = await state();
          expect(done.status).toBe('cancelled');
        } else {
          expect(done.status, done.error).toBe(outcome === 'cancel' ? 'cancelled' : 'failed');
          if (outcome !== 'cancel')
            expect(done.error).toContain(
              `option ${outcome === 'decline' ? 'declined' : 'failure'}: ${stop}`,
            );
        }
        expect(done.commits).toBe(mode === 'checkpoint' ? 1 : 0);
        expect(done.outputs ?? []).toEqual([]);
        expect(observe()).toEqual(committed);
        expect((await attributes()).optionLTail).toBe(
          ['L:third', 'N:fresh'].includes(stop ?? '') ? 'pending' : undefined,
        );
      }
      expect(errors).toEqual([]);
    });
