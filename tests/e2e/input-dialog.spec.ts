import { recordSeedHeaders } from './support/record-seed';
import type { ExecutionReply, ExecutionState } from '@xtea/model';
import { e2eDataRoot } from './support/data-root';
import { expect, test, type Page } from './support/runtime-test';
import { prepareHeaderDetailInput } from './support/input390';
import { readRecords } from './support/read-records';
import { inputDialogFixture, inputDialogDecimalFallbackFixture } from '../fixtures/input-dialog';
import { inputPromptFixture } from '../fixtures/prompt-exchange';
import { inputDialogCallerFixture } from '../fixtures/input-dialog-callers';
import { inputDialogDeleteFixture } from '../fixtures/input-dialog-delete';
import { inputDialogReportFixture, inputReportPhases } from '../fixtures/input-dialog-report';
import { inspectPdf } from '../fixtures/pdf-inspection';
import {
  inputCancelReviewFixture,
  inputLongReviewFixture,
  inputObjectReviewFixture,
} from '../fixtures/input-dialog-review';
import { join } from 'node:path';
import { openDatabase } from '../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';
import { pressKey, reloadHeld, reloadSettled, settled, startAndSettle } from './support/settle';

async function prepare(
  page: Page,
  definition: ReturnType<typeof inputPromptFixture>,
  openRun = true,
) {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Input fields' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: definition.documents[0]!.id },
      })
    ).ok(),
  ).toBe(true);
  if (openRun) await page.goto('/#/projects/' + project.id + '/run');
  return { base, id: project.id };
}

test('RV-S03-09: Decimal 6/7/8/9 caller fallback and setter zero survive InputDialog reload', async ({
  page,
}) => {
  await prepare(page, inputDialogDecimalFallbackFixture('BrowserDecimalFallback').definition);
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: 'Decimal fallback', exact: true });
  for (const scale of [6, 7, 8, 9])
    await expect(dialog.getByLabel('Scale ' + scale, { exact: true })).toHaveValue(
      '0.' + '0'.repeat(scale),
    );
  await reloadSettled(page);
  for (const scale of [6, 7, 8, 9])
    await expect(dialog.getByLabel('Scale ' + scale, { exact: true })).toHaveValue(
      '0.' + '0'.repeat(scale),
    );
  const response = page.waitForResponse((res) => res.url().endsWith('/reply'));
  await dialog.getByRole('button', { name: '確定', exact: true }).click();
  expect(await (await response).json()).toMatchObject({
    status: 'completed',
    result: { RETURN_MESSAGE: 'Decimal fallback complete' },
  });
  await expect(page.getByRole('status')).toContainText('Decimal fallback complete');
});

for (const prefix of ['TypedBrowser', 'Other_Definitions_39']) {
  test(`typed fields, areas, responsive dimensions, errors, repeat request and cancellation (${prefix})`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await prepare(page, inputDialogFixture(prefix).definition);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    let dialog = page.getByRole('dialog', { name: 'Typed input', exact: true });
    await expect(dialog.getByLabel('Code', { exact: true })).toBeFocused();
    await expect(dialog.getByLabel('Code', { exact: true })).toHaveValue('abcd');
    await expect(dialog.getByLabel('Padded', { exact: true })).toHaveValue('12');
    await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('1.38');
    await expect(dialog.getByLabel('Date', { exact: true })).toHaveValue('2024-02-29');
    await expect(dialog.getByLabel('Candidate', { exact: true })).toHaveValue('0');
    await expect(dialog.getByLabel('Locked', { exact: true })).toBeDisabled();
    await expect(dialog.getByLabel('Flag', { exact: true })).toBeChecked();
    await expect(dialog.getByLabel('Password', { exact: true })).toHaveAttribute(
      'type',
      'password',
    );
    await expect(dialog.getByLabel('Hidden', { exact: true })).toHaveCount(0);
    expect(
      await dialog
        .locator('[data-input-area]')
        .evaluateAll((elements) =>
          elements.map((element) => element.getAttribute('data-input-area')),
        ),
    ).toEqual(['0', '1']);
    expect(
      await dialog.evaluate((element) => element.getBoundingClientRect().width),
    ).toBeGreaterThanOrEqual(920);
    expect(
      await dialog.locator('.input-dialog-message').evaluate((element) => element.clientHeight),
    ).toBe(90);
    await dialog.getByLabel('Code', { exact: true }).fill('abcdef');
    await expect(dialog.getByLabel('Code', { exact: true })).toHaveValue('abcd');
    await dialog.getByLabel('Amount', { exact: true }).fill('1.234');
    await dialog.getByRole('button', { name: '確定', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('Amount');
    await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('1.234');
    await expect(dialog.getByLabel('Amount', { exact: true })).toBeFocused();
    await expect(dialog.getByLabel('Amount', { exact: true })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await reloadSettled(page);
    dialog = page.getByRole('dialog', { name: 'Typed input', exact: true });
    await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('1.234');
    await expect(dialog.getByLabel('Amount', { exact: true })).toBeFocused();
    await expect(dialog.getByRole('alert')).toContainText('Amount');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    await dialog.getByLabel('Amount', { exact: true }).fill('');
    await dialog.getByLabel('Date', { exact: true }).fill('');
    await dialog.getByLabel('Candidate', { exact: true }).selectOption('2'); // typed null, not fallback value
    await dialog.getByLabel('Flag', { exact: true }).uncheck();
    await dialog.getByLabel('Code', { exact: true }).fill('edit');
    await dialog.getByLabel('Note', { exact: true }).fill('multiple\nlines');
    await dialog.getByRole('button', { name: '確定', exact: true }).click();
    await settled(page);
    const repeat = page.getByRole('dialog', { name: 'Repeat input', exact: true });
    await expect(repeat.getByLabel('Amount', { exact: true })).toHaveValue('0.00');
    await expect(repeat.getByLabel('Code', { exact: true })).toHaveValue('edit');
    await expect(repeat.getByLabel('Code', { exact: true })).toBeFocused();
    await reloadSettled(page);
    await expect(repeat.getByLabel('Candidate', { exact: true })).toHaveValue('2');
    await repeat.getByLabel('Candidate', { exact: true }).selectOption('3');
    await repeat.getByLabel('Code', { exact: true }).fill('exit');
    const final = page.waitForResponse((response) => response.url().endsWith('/reply'));
    await pressKey(repeat.getByLabel('Code', { exact: true }), 'Escape');
    expect(await (await final).json()).toMatchObject({
      status: 'completed',
      commits: 1,
      result: {
        REQUEST: 0,
        SECOND: -1,
        FIRST: { code: 'edit', amount: 0, date: null, candidate: null, flag: false },
        VALUES: {
          code: 'exit',
          padded: '0012',
          amount: 0,
          date: null,
          candidate: 7,
          candidateLabel: 'Second seven',
          flag: false,
          note: 'multiple\nlines',
          password: null,
          hidden: 'trusted',
          locked: 'fixed',
        },
      },
    });
    await expect(page.getByRole('status')).toContainText('Input complete');
    expect(errors).toEqual([]);
  });
}

test('keyboard Enter accepts a request, while Escape can close an unfinished numeric draft', async ({
  page,
}) => {
  const f = inputDialogFixture('Keyboard');
  f.root.scripts[0]!.text = `
    var d=session.getInputDialog();var f=d.addField('Keyboard field','ALPHA');
    if(d.request('Keyboard input')!==0)throw Error('Enter did not accept');
    d.clear();var n=d.addField('Number draft','NUMERIC');
    instance.returnMap.put('REQUEST',d.request('Cancel draft'));
    instance.returnMap.put('RETURN_MESSAGE','Keyboard complete');
  `;
  await prepare(page, f.definition);
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await pressKey(
    page.getByRole('dialog', { name: 'Keyboard input' }).getByLabel('Keyboard field'),
    'Enter',
  );
  const dialog = page.getByRole('dialog', { name: 'Cancel draft' });
  await dialog.getByLabel('Number draft').fill('-');
  const final = page.waitForResponse((response) => response.url().endsWith('/reply'));
  await pressKey(dialog.getByLabel('Number draft'), 'Escape');
  expect(await (await final).json()).toMatchObject({
    status: 'completed',
    result: { REQUEST: -1 },
  });
});

test('nested prompt cancellation/restoration uses retained parent fields and trusted typed GET under changed IDs', async ({
  page,
}) => {
  const f = await prepare(page, inputPromptFixture('AnotherPrompt'));
  const seed = await page.request.post(f.base + '/execute/AnotherPrompt_EDIT/records', {
    headers: recordSeedHeaders({ 'X-Xtea-Tab': crypto.randomUUID() }),
    data: { definitionRevision: 1, values: { ID: '1', TITLE: 'Chosen' } },
  });
  expect(seed.ok(), await seed.text()).toBe(true);
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const parent = page.getByRole('dialog', { name: 'Parent input', exact: true });
  await parent.getByLabel('Code', { exact: true }).fill('parent draft');
  await parent.getByRole('button', { name: 'Codeを検索して選択' }).click();
  const child = page.getByRole('dialog', { name: 'Child input', exact: true });
  await child.getByLabel('Child value', { exact: true }).fill('nested draft');
  await child.getByRole('button', { name: 'Child valueを検索して選択' }).click();
  const choices = page.getByRole('dialog', { name: 'Nested choices', exact: true });
  await reloadSettled(page);
  await choices.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(child.getByLabel('Child value', { exact: true })).toHaveValue('nested draft');
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(parent.getByLabel('Code', { exact: true })).toHaveValue('parent draft');
  await reloadSettled(page);
  await parent.getByRole('button', { name: 'Codeを検索して選択' }).click();
  await child.getByRole('button', { name: 'Child valueを検索して選択' }).click();
  await choices.getByRole('button', { name: 'この行を選択' }).click();
  await child.getByRole('button', { name: '確定', exact: true }).click();
  await expect(parent.getByLabel('Code', { exact: true })).toHaveValue('Chosen');
  await expect(parent.getByLabel('Number', { exact: true })).toHaveValue('0');
  await expect(parent.getByLabel('Empty', { exact: true })).toHaveValue('');
  await expect(parent.getByLabel('Flag', { exact: true })).not.toBeChecked();
  const final = page.waitForResponse((response) => response.url().endsWith('/reply'));
  await parent.getByRole('button', { name: '確定', exact: true }).click();
  expect(await (await final).json()).toMatchObject({
    status: 'completed',
    result: { VALUES: { code: 'Chosen', number: 0, empty: '', flag: false, request: 0 } },
  });
});

for (const kind of ['XF000', 'XF110', 'XF310'] as const)
  test(`${kind}: atomic InputDialog prompts before/after mutation, CHECK, nested cancellation and browser restore`, async ({
    page,
  }) => {
    const prefix = 'BrowserWait_' + kind;
    // XF110_SubList.java:1320–1360,1449–1452; XF310.java:1662–1668,1764–1769:
    // CHECK skips generated DML, but its non-closing tail commits authored BU writes.
    const commitsCheckEffect = kind !== 'XF000';
    const f = inputDialogCallerFixture(
      kind,
      prefix,
      kind !== 'XF000',
      'insert',
      commitsCheckEffect ? (kind === 'XF110' ? 11 : 'check') : undefined,
    );
    const { base, id } = await prepare(page, f.definition);
    if (kind === 'XF110') {
      const seeded = await (
        await page.request.post(base + '/execute/' + f.batch.seed.id + '/start', {
          data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
        })
      ).json();
      expect(seeded.status, seeded.error).toBe('completed');
    }
    if (kind === 'XF310') {
      for (const [functionId, values] of [
        [prefix + '_PROJECT_EDIT', { TENANT: '2026', CODE: 'A', TITLE: 'before' }],
        [prefix + '_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' }],
      ] as const)
        expect(
          (
            await page.request.post(base + '/execute/' + functionId + '/records', {
              headers: recordSeedHeaders({ 'X-Xtea-Tab': crypto.randomUUID() }),
              data: { definitionRevision: 1, values },
            })
          ).ok(),
        ).toBe(true);
    }
    const effects = async () =>
      (
        await readRecords(page, base + '/execute/' + f.effectsList.id + '/records', {
          settle: true,
        })
      ).records;
    const business = async () =>
      kind === 'XF110'
        ? (
            await (
              await page.request.post(base + '/execute/' + f.batch.edit.id + '/record', {
                data: { TENANT: '2026', ID: '1' },
              })
            ).json()
          ).values
        : kind === 'XF310'
          ? (
              await (
                await page.request.post(base + '/execute/' + prefix + '_PROJECT_EDIT/record', {
                  data: f.parameters,
                })
              ).json()
            ).values
          : {};
    // Ordinary API entrypoints deliberately return 409 while an execution owns this project.
    // A separate test-side SQLite connection observes committed data, without running rules.
    const snapshot = () => {
      const db = openDatabase(join(e2eDataRoot(), id, 'data.sqlite3'));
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
    let before = snapshot();
    await page.getByRole('button', { name: new RegExp(f.startId) }).click();
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const editor = page.getByRole('dialog', { name: f.caller.name, exact: true });
    if (kind === 'XF110') {
      await editor.getByRole('button', { name: '検索', exact: true }).click();
      await editor.getByRole('checkbox', { name: '3行を選択', exact: true }).check();
      await editor.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
      await editor
        .getByRole('textbox', { name: '1行 数量', exact: true })
        .fill(commitsCheckEffect ? '11' : '12');
    }
    if (kind === 'XF310') {
      await editor
        .getByLabel('プロジェクト名', { exact: true })
        .fill(commitsCheckEffect ? 'check' : 'after');
      await editor
        .getByRole('region', { name: '明細行 1', exact: true })
        .getByLabel('作業名', { exact: true })
        .fill('after');
    }
    const waits = async (check: boolean) => {
      for (const phase of ['Before', 'After']) {
        let dialog = page.getByRole('dialog', { name: phase + ' mutation input', exact: true });
        await expect(dialog.getByLabel('Rule code', { exact: true })).toBeFocused();
        expect(snapshot()).toEqual(before);
        await dialog.getByLabel('Rule code', { exact: true }).fill('parent draft');
        await dialog.getByRole('button', { name: 'Rule codeを検索して選択' }).click();
        await settled(page);
        const prompt = page.getByRole('dialog', { name: 'Atomic prompt', exact: true });
        await expect(prompt.getByLabel('Prompt value', { exact: true })).toHaveValue(
          'parent draft',
        );
        await reloadSettled(page);
        await prompt.getByRole('button', { name: 'キャンセル', exact: true }).click();
        await expect(dialog.getByLabel('Rule code', { exact: true })).toHaveValue('parent draft');
        await dialog.getByRole('button', { name: 'Rule codeを検索して選択' }).click();
        await prompt.getByLabel('Prompt value', { exact: true }).fill('nested draft');
        await prompt.getByRole('button', { name: 'Prompt valueを検索して選択' }).click();
        await settled(page);
        const nested = page.getByRole('dialog', { name: 'Nested retained input', exact: true });
        await expect(nested.getByLabel('Nested value')).toHaveValue('nested draft');
        await reloadSettled(page);
        await expect(nested.getByLabel('Nested value')).toBeEnabled();
        await pressKey(nested.getByLabel('Nested value'), 'Escape');
        await expect(prompt.getByLabel('Prompt value', { exact: true })).toHaveValue(
          'nested draft',
        );
        await prompt.getByRole('button', { name: 'Prompt valueを検索して選択' }).click();
        await nested.getByLabel('Nested value').fill('chosen');
        await nested.getByRole('button', { name: '確定', exact: true }).click();
        await prompt.getByRole('button', { name: '確定', exact: true }).click();
        await expect(dialog.getByLabel('Rule code', { exact: true })).toHaveValue('chosen');
        await expect(dialog.getByLabel('Rule amount', { exact: true })).toHaveValue('0.00');
        await expect(dialog.getByLabel('Rule empty', { exact: true })).toHaveValue('');
        await expect(dialog.getByLabel('Rule flag', { exact: true })).not.toBeChecked();
        await reloadSettled(page);
        dialog = page.getByRole('dialog', { name: phase + ' mutation input', exact: true });
        await expect(dialog.getByLabel('Rule date')).toHaveValue('2024-02-29');
        await expect(dialog.getByLabel('Rule choice')).toHaveValue('0');
        await page.setViewportSize({ width: 390, height: 844 });
        expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
          true,
        );
        expect(snapshot()).toEqual(before);
        await dialog.getByLabel('Rule amount').fill('2.25');
        if (phase === 'After' && !check) {
          const response = page.waitForResponse((response) => response.url().endsWith('/reply'));
          await dialog.getByRole('button', { name: '確定', exact: true }).click();
          const done = await (await response).json();
          expect(done.status, done.error).toBe('completed');
          expect(done.commits).toBeGreaterThanOrEqual(1);
          if (kind !== 'XF000') expect(done.result.OWNER).toBe('retained');
        } else await dialog.getByRole('button', { name: '確定', exact: true }).click();
      }
    };
    if (kind !== 'XF000') {
      await editor
        .getByRole('button', {
          name: kind === 'XF110' ? '更新検査（CHECK）' : '入力を確認',
          exact: true,
        })
        .click();
      await waits(true);
      await expect(editor).toBeVisible();
      if (commitsCheckEffect) {
        const checked = snapshot();
        const effectsIndex = f.document.tables.indexOf(f.effects);
        expect(checked.tables[effectsIndex]).toMatchObject([
          { ID: 2, VALUE: '2.25', TEXT: 'chosen' },
        ]);
        expect(checked.tables.filter((_, i) => i !== effectsIndex)).toEqual(
          before.tables.filter((_, i) => i !== effectsIndex),
        );
        expect(checked.history).toEqual([
          ...before.history,
          expect.objectContaining({
            function_id: f.caller.id,
            operation: 'operator-insert',
            after_json: expect.stringContaining(`"table":"${f.effects.id}"`),
          }),
        ]);
        expect(checked.versions).toEqual([
          ...before.versions,
          expect.objectContaining({ table_id: f.effects.id, record_key: '["2"]' }),
        ]);
        before = checked;
      } else expect(snapshot()).toEqual(before);
      await reloadSettled(page);
      if (commitsCheckEffect) {
        if (kind === 'XF110')
          await editor.getByRole('textbox', { name: '1行 数量', exact: true }).fill('12');
        else await editor.getByLabel('プロジェクト名', { exact: true }).fill('after');
      }
      await editor
        .getByRole('button', { name: kind === 'XF110' ? '更新' : 'まとめて保存', exact: true })
        .click();
    }
    await waits(false);
    const rows = await effects();
    const effect = (id: string) =>
      expect.objectContaining({
        values: expect.objectContaining({
          [f.effects.id + '.ID']: id,
          [f.effects.id + '.VALUE']: '2.25',
          [f.effects.id + '.TEXT']: 'chosen',
        }),
      });
    expect(rows).toHaveLength(commitsCheckEffect ? 2 : 1);
    expect(rows).toEqual(
      expect.arrayContaining(commitsCheckEffect ? [effect('1'), effect('2')] : [effect('1')]),
    );
    if (kind === 'XF110') expect((await business())[f.batch.table.id + '.COUNT']).toBe('12');
    if (kind === 'XF310') expect((await business())[prefix + '_PROJECT.TITLE']).toBe('after');
  });

async function prepareDeleteInput(page: Page, alternate = false) {
  const f = inputDialogDeleteFixture(alternate, true);
  const { base, id } = await prepare(page, f.definition);
  for (const key of [f.key, f.otherKey]) {
    for (const [functionId, values] of [
      ['HeaderEdit', { ...key, TITLE: 'original' }],
      ['LineEdit', { ...f.rowLinks(key), TEXT: 'original line' }],
    ] as const)
      expect(
        (
          await page.request.post(base + '/execute/' + functionId + '/records', {
            headers: recordSeedHeaders(),
            data: { definitionRevision: 1, values },
          })
        ).ok(),
      ).toBe(true);
  }
  const snapshot = () => {
    const db = openDatabase(join(e2eDataRoot(), id, 'data.sqlite3'));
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
  const before = snapshot();
  // Real API entry, then restore the same live server invocation in the browser.
  const start = async () => {
    const started = await (
      await page.request.post(base + '/execute/' + f.startId + '/start', {
        data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: f.key },
      })
    ).json();
    expect(started.pending?.dialog.kind, started.error).toBe('aggregate');
    await reloadSettled(page);
    const editor = page.getByRole('dialog', { name: f.aggregate.name, exact: true });
    await expect(editor).toBeVisible();
    await editor.getByRole('button', { name: '行を削除', exact: true }).click();
    const deleting = async () => {
      await editor.getByRole('button', { name: '見出しを削除（定義操作）', exact: true }).click();
      await page
        .getByRole('dialog', { name: '見出し削除の確認', exact: true })
        .getByRole('button', { name: '削除する', exact: true })
        .click();
    };
    return { ...f, base, id, before, snapshot, editor, deleting, runId: started.id as string };
  };
  return { ...(await start()), restart: start };
}

async function expectDeleteInputClosed(
  page: Page,
  h: Pick<Awaited<ReturnType<typeof prepareDeleteInput>>, 'base' | 'runId' | 'editor'>,
  phase: string,
  commits: number,
) {
  await expect(h.editor).toHaveCount(0);
  await settled(page);
  const done = await (await page.request.get(h.base + '/execute/runs/' + h.runId)).json();
  expect(done).toMatchObject({ status: 'completed', commits, result: { CHILD_CODE: '99' } });
  expect(done.pending).toBeUndefined();
  expect(done.logs.join('\n')).toContain('Delete input declined ' + phase);
}

for (const alternate of [false, true])
  test(`XF310 DELETE ${alternate ? 'date' : 'compound'} keys: BD/AD typed nested InputDialog, cancellation/error correction, reload and coherent persistence`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    let h = await prepareDeleteInput(page, alternate);
    await h.editor.getByRole('button', { name: '入力を確認', exact: true }).click();
    await expect(h.editor.getByRole('alert')).toContainText('まだ保存');
    const checked = await (await page.request.get(h.base + '/execute/runs/' + h.runId)).json();
    expect(checked.commits).toBe(1);
    expect(h.snapshot()).toEqual(h.before);
    await h.deleting();
    const bd = page.getByRole('dialog', { name: 'Delete BD input', exact: true });
    const ad = page.getByRole('dialog', { name: 'Delete AD input', exact: true });
    await bd.getByRole('button', { name: '確定', exact: true }).click();
    await expect(ad).toBeVisible();
    await reloadSettled(page);
    await ad.getByLabel('Delete code', { exact: true }).fill('declined draft');
    await ad.getByRole('button', { name: 'キャンセル', exact: true }).click();
    // XF310.java:1764–1769 commits CHECK; 1930–1954 rolls back the
    // failed DELETE. The CHECK receipt is still the only receipt.
    await expectDeleteInputClosed(page, h, 'AD', 1);
    expect(h.snapshot()).toEqual(h.before);
    h = { ...h, ...(await h.restart()) };
    await h.deleting();
    const prompt = page.getByRole('dialog', { name: 'Delete input prompt', exact: true });
    const nested = page.getByRole('dialog', { name: 'Delete nested input', exact: true });
    // A child exception resumes the accepted draft and rolls back child-only writes.
    await bd.getByLabel('Delete code', { exact: true }).fill('explode');
    await bd.getByRole('button', { name: 'Delete codeを検索して選択' }).click();
    await reloadSettled(page);
    await prompt.getByRole('button', { name: '確定', exact: true }).click();
    // XF000.java:349–357,579–627 returns99: no GET/error-message adoption.
    await settled(page);
    const prompt99 = await (await page.request.get(h.base + '/execute/runs/' + h.runId)).json();
    expect(prompt99.logs.join(' ')).toContain('delete prompt exploded');
    await expect(bd.getByLabel('Delete code', { exact: true })).toHaveValue('explode');
    expect(h.snapshot()).toEqual(h.before);
    // The native child99 rolls back shared work, not just a local prompt tail.
    // Declining the enclosing input throws in BD and closes this owner.
    await bd.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expectDeleteInputClosed(page, h, 'BD', 0);
    expect(h.snapshot()).toEqual(h.before);
    h = { ...h, ...(await h.restart()) };
    await h.deleting();
    for (const phase of ['BD', 'AD']) {
      const dialog = phase === 'BD' ? bd : ad;
      await expect(dialog.getByLabel('Delete code', { exact: true })).toBeFocused();
      expect(h.snapshot()).toEqual(h.before);
      await dialog.getByLabel('Delete code', { exact: true }).fill('draft');
      await dialog.getByLabel('Delete amount', { exact: true }).fill('1.234');
      await dialog.getByRole('button', { name: '確定', exact: true }).click();
      await expect(dialog.getByRole('alert')).toContainText('Delete amount');
      await dialog.getByLabel('Delete amount', { exact: true }).fill('2.25');
      await dialog.getByRole('button', { name: 'Delete codeを検索して選択' }).click();
      await expect(prompt.getByLabel('Prompt value', { exact: true })).toHaveValue('draft');
      await prompt.getByLabel('Prompt value', { exact: true }).fill('nested draft');
      await prompt.getByRole('button', { name: 'Prompt valueを検索して選択' }).click();
      await reloadSettled(page);
      await nested.getByRole('button', { name: 'キャンセル', exact: true }).click();
      await expect(prompt.getByLabel('Prompt value', { exact: true })).toHaveValue('nested draft');
      await prompt.getByRole('button', { name: 'Prompt valueを検索して選択' }).click();
      await nested.getByLabel('Nested value').fill('chosen');
      await nested.getByRole('button', { name: '確定', exact: true }).click();
      await prompt.getByRole('button', { name: '確定', exact: true }).click();
      await expect(dialog.getByLabel('Delete code', { exact: true })).toHaveValue('chosen');
      await expect(dialog.getByLabel('Delete amount')).toHaveValue('0.00');
      await expect(dialog.getByLabel('Delete flag')).not.toBeChecked();
      await expect(dialog.getByLabel('Delete empty')).toHaveValue('');
      await expect(dialog.getByLabel('Delete locked')).toHaveCount(0);
      await reloadSettled(page);
      await expect(dialog.getByLabel('Delete date')).toHaveValue('2024-02-29');
      await expect(dialog.getByLabel('Delete choice')).toHaveValue('0');
      await page.setViewportSize({ width: 390, height: 844 });
      expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      expect(h.snapshot()).toEqual(h.before);
      await dialog.getByLabel('Delete amount').fill('2.25');
      if (phase === 'BD') await dialog.getByRole('button', { name: '確定', exact: true }).click();
      else {
        const response = page.waitForResponse((r) => r.url().endsWith('/reply'));
        await dialog.getByRole('button', { name: '確定', exact: true }).click();
        expect(await (await response).json()).toMatchObject({
          status: 'completed',
          commits: 1,
          result: {
            CHILD_CODE: '30',
            OWNER: 'retained',
            BD: { code: 'chosen', amount: 2.25 },
            AD: { code: 'chosen', amount: 2.25 },
          },
        });
      }
    }
    const after = h.snapshot();
    expect(after.tables[0]).toEqual([h.before.tables[0]![1]]);
    expect(after.tables[1]).toEqual([h.before.tables[1]![1]]);
    expect(after.tables[2]).toMatchObject([
      { ID: 1, TEXT: 'BD' },
      { ID: 2, TEXT: 'AD' },
    ]);
    expect(after.history.length - h.before.history.length).toBe(4);
    expect(after.versions.length - h.before.versions.length).toBe(2);
    expect(errors).toEqual([]);
  });

for (const phase of ['BD', 'AD'])
  for (const operation of ['commit', 'rollback', 'normal99'])
    test(`XF310 DELETE ${phase} InputDialog prompt ${operation} shares the real checkpoint across reload and later cancellation`, async ({
      page,
    }) => {
      const h = await prepareDeleteInput(page);
      await h.deleting();
      if (phase === 'AD')
        await page
          .getByRole('dialog', { name: 'Delete BD input', exact: true })
          .getByRole('button', { name: '確定', exact: true })
          .click();
      const dialog = page.getByRole('dialog', { name: 'Delete ' + phase + ' input', exact: true });
      await dialog.getByLabel('Delete code', { exact: true }).fill(operation);
      await dialog.getByRole('button', { name: 'Delete codeを検索して選択' }).click();
      await settled(page);
      const prompt = page.getByRole('dialog', { name: 'Delete input prompt', exact: true });
      await expect(prompt.getByLabel('Prompt value', { exact: true })).toHaveValue(operation);
      await reloadSettled(page);
      expect(h.snapshot()).toEqual(h.before);
      await prompt.getByRole('button', { name: '確定', exact: true }).click();
      await expect(dialog.getByLabel('Delete code', { exact: true })).toHaveValue(operation);
      await expect(dialog.locator('.input-dialog-message')).not.toContainText('候補の呼出を終了');
      const checkpoint = h.snapshot();
      if (operation === 'commit') {
        expect(checkpoint.tables[0]).toHaveLength(phase === 'BD' ? 2 : 1);
        expect(checkpoint.tables[1]).toHaveLength(1);
        expect(checkpoint.tables[2]).toHaveLength(phase === 'BD' ? 2 : 3);
        expect(checkpoint.history.length - h.before.history.length).toBe(phase === 'BD' ? 3 : 5);
      } else expect(checkpoint).toEqual(h.before);
      await reloadSettled(page);
      await expect(dialog.getByLabel('Delete code', { exact: true })).toHaveValue(operation);
      await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
      await expectDeleteInputClosed(page, h, phase, operation === 'commit' ? 1 : 0);
      expect(h.snapshot()).toEqual(checkpoint);
      await reloadSettled(page);
      await expect(h.editor).toHaveCount(0);
      expect(h.snapshot()).toEqual(checkpoint);
    });

for (const owner of ['atomic', 'preview'] as const)
  for (const menu of [false, true])
    test(`RV-S23-01: ${owner} cancelled prompt returns a normal99 map${menu ? ' with MENU routing' : ' without an error diagnostic'} after reload`, async ({
      page,
    }) => {
      const f = inputCancelReviewFixture(owner, 'Browser99_' + owner + '_' + menu);
      const { base, id } = await prepare(page, f.definition);
      if (owner === 'preview') {
        const seeded = await (
          await page.request.post(base + '/execute/' + f.batch.seed.id + '/start', {
            data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
          })
        ).json();
        expect(seeded.status, seeded.error).toBe('completed');
      }
      const snapshot = () => {
        const db = openDatabase(join(e2eDataRoot(), id, 'data.sqlite3'));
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
      const before = snapshot();
      await page.getByRole('button', { name: new RegExp(f.startId) }).click();
      const editor = page.getByRole('dialog', { name: f.caller.name, exact: true });
      if (owner === 'atomic')
        await page.getByRole('button', { name: '処理を開始', exact: true }).click();
      else {
        await editor.getByRole('button', { name: '検索', exact: true }).click();
        await editor.getByRole('checkbox', { name: '3行を選択', exact: true }).check();
        await editor.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
        await editor.getByRole('textbox', { name: '1行 数量', exact: true }).fill('12');
        await editor.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
      }
      const parent = page.getByRole('dialog', {
        name: owner === 'atomic' ? 'Before mutation input' : 'Preview mutation input',
        exact: true,
      });
      const message = owner === 'atomic' ? 'Atomic Before mutation wait' : 'Preview parent message';
      await parent.getByLabel('Rule code', { exact: true }).fill(menu ? 'menu' : 'accepted draft');
      await parent.getByRole('button', { name: 'Rule codeを検索して選択' }).click();
      await settled(page);
      const child = page.getByRole('dialog', { name: 'Normal cancel child', exact: true });
      await expect(child.getByLabel('Cancel value')).toHaveValue(menu ? 'menu' : 'accepted draft');
      await reloadSettled(page);
      expect(snapshot()).toEqual(before);
      const response = page.waitForResponse((r) => r.url().endsWith('/reply'));
      await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
      const reply = await (await response).json();
      expect(reply.logs.some((log: string) => log.includes('候補の呼出を終了しました'))).toBe(
        false,
      );
      expect(snapshot()).toEqual(before);
      if (menu) {
        await expect(parent).toHaveCount(0);
        if (owner === 'atomic') {
          // XF000.java:349-357,579-627 (accepted G8 decision): an ordinary script exception in a direct XF000 root returns Map99 with the diagnostic logged.
          expect(reply.status).toBe('completed');
          expect(reply.result).toMatchObject({ RETURN_CODE: '99' });
          expect(reply.commits).toBe(0);
          expect(reply.logs.join('\n')).toContain('Input declined');
        }
      } else {
        await expect(parent.locator('.input-dialog-message')).toHaveText(message);
        await expect(parent.getByLabel('Rule code', { exact: true })).toHaveValue('accepted draft');
        await reloadSettled(page);
        await expect(parent.locator('.input-dialog-message')).toHaveText(message);
        await parent.getByRole('button', { name: '確定', exact: true }).click();
        await settled(page);
        if (owner === 'atomic') {
          const after = page.getByRole('dialog', { name: 'After mutation input', exact: true });
          // The preceding click can resolve before its reply. Observe the new offer first,
          // so the final-response listener cannot capture that prior waiting response.
          await expect(after.getByLabel('Rule code', { exact: true })).toHaveValue('After');
          const final = page.waitForResponse((r) => r.url().endsWith('/reply'));
          await after.getByRole('button', { name: '確定', exact: true }).click();
          expect(await (await final).json()).toMatchObject({ status: 'completed', commits: 1 });
          const saved = snapshot();
          expect(saved.tables.at(-1)).toMatchObject([{ ID: 1, TEXT: 'accepted draft' }]);
          expect(saved.history.length - before.history.length).toBe(1);
          expect(saved.versions.length - before.versions.length).toBe(1);
        }
      }
      if (owner === 'preview') {
        await expect(editor).toBeVisible();
        expect(snapshot()).toEqual(before);
        const final = page.waitForResponse((r) => r.url().endsWith('/reply'));
        await editor.getByRole('button', { name: '閉じて戻る', exact: true }).click();
        expect(await (await final).json()).toMatchObject({
          status: 'completed',
          result: { REQUEST: menu ? -1 : 0, CODE: menu ? 'menu' : 'accepted draft' },
        });
        expect(snapshot()).toEqual(before);
      }
    });

test('RV-S23-03: exact Long GET survives cancel, reload, re-PUT and original candidate identity', async ({
  page,
}) => {
  const f = inputLongReviewFixture('BrowserExactLongTransfer');
  await prepare(page, f.definition);
  // Supply boxed Longs through the real, validated start API (not Number literals or
  // a mocked reply). All following prompt/reload/reply traffic remains untouched.
  await page.route('**/execute/' + f.root.id + '/start', async (route) => {
    await route.continue({
      postData: JSON.stringify({ ...route.request().postDataJSON(), parameters: f.parameters }),
    });
  });
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const parent = page.getByRole('dialog', { name: 'Long parent', exact: true });
  await parent.getByRole('button', { name: 'Long triggerを検索して選択' }).click();
  await settled(page);
  const child = page.getByRole('dialog', { name: 'Long child', exact: true });
  await expect(child.getByLabel('Long child value')).toHaveValue('9007199254740993');
  await reloadSettled(page);
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(parent.getByLabel('Long choice', { exact: true })).toHaveValue('0');
  await expect(parent.getByLabel('Long text choice', { exact: true })).toHaveValue('0');
  await expect(parent.locator('.input-dialog-message')).toHaveText('');
  await reloadSettled(page);
  await parent.getByRole('button', { name: 'Long triggerを検索して選択' }).click();
  await child.getByRole('button', { name: '確定', exact: true }).click();
  await expect(parent.getByLabel('Long choice', { exact: true })).toHaveValue('1');
  await expect(parent.getByLabel('Long text choice', { exact: true })).toHaveValue('1');
  await reloadSettled(page);
  await expect(parent.getByLabel('Long choice', { exact: true })).toHaveValue('1');
  await parent.getByRole('button', { name: 'Long triggerを検索して選択' }).click();
  await settled(page);
  await expect(child.getByLabel('Long child value')).toHaveValue('9007199254740995');
  await reloadSettled(page);
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(parent.getByLabel('Long choice', { exact: true })).toHaveValue('1');
  await parent.getByRole('button', { name: '確定', exact: true }).click();
  await settled(page);
  const repeat = page.getByRole('dialog', { name: 'Long repeat', exact: true });
  await expect(repeat.getByLabel('Long choice', { exact: true })).toHaveValue('1');
  await reloadSettled(page);
  await expect(repeat.getByLabel('Long choice', { exact: true })).toHaveValue('1');
  const final = page.waitForResponse((r) => r.url().endsWith('/reply'));
  await repeat.getByRole('button', { name: 'キャンセル', exact: true }).click();
  expect(await (await final).json()).toMatchObject({
    status: 'completed',
    result: {
      LONG: { $xteaLong: '9007199254740995' },
      LABEL: 'Second Long',
      TEXT: '9007199254740995',
    },
  });
});

test('RV-S23-02: Object LISTBOX PUT/GET survives prompt cancel, browser restore and original candidate identity', async ({
  page,
}) => {
  const f = inputObjectReviewFixture('BrowserObjectTransfer');
  await prepare(page, f.definition);
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const parent = page.getByRole('dialog', { name: 'Object parent', exact: true });
  await parent.getByRole('button', { name: 'Object triggerを検索して選択' }).click();
  await settled(page);
  const child = page.getByRole('dialog', { name: 'Object child', exact: true });
  await expect(child.getByLabel('Object child code')).toHaveValue('7');
  await reloadSettled(page);
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(parent.getByLabel('Object choice')).toHaveValue('0');
  await expect(parent.locator('.input-dialog-message')).toHaveText('');
  await parent.getByRole('button', { name: 'Object triggerを検索して選択' }).click();
  await child.getByRole('button', { name: '確定', exact: true }).click();
  await expect(parent.getByLabel('Object choice')).toHaveValue('1');
  await reloadSettled(page);
  await expect(parent.getByLabel('Object choice')).toHaveValue('1');
  await parent.getByRole('button', { name: 'Object triggerを検索して選択' }).click();
  await settled(page);
  await expect(child.getByLabel('Object child code')).toHaveValue('8');
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(parent.getByLabel('Object choice')).toHaveValue('1');
  await parent.getByRole('button', { name: '確定', exact: true }).click();
  const repeat = page.getByRole('dialog', { name: 'Object repeat', exact: true });
  await reloadSettled(page);
  await expect(repeat.getByLabel('Object choice')).toHaveValue('1');
  const final = page.waitForResponse((r) => r.url().endsWith('/reply'));
  await repeat.getByRole('button', { name: 'キャンセル', exact: true }).click();
  expect(await (await final).json()).toMatchObject({
    status: 'completed',
    result: { OBJECT: { code: 8, parts: [false, 0, ''] }, LABEL: 'Second object' },
  });
});

async function prepareReportInput(page: Page, alternate = false, preview = false) {
  const f = inputDialogReportFixture(alternate, preview);
  const { base, id } = await prepare(page, f.definition, false);
  const seedTab = { 'X-Xtea-Tab': crypto.randomUUID() };
  for (const [functionId, values] of [
    [f.edit.id, { ...f.key, TITLE: 'Report input record', LOOKUP: 'P' }],
    [f.partyEdit, { CODE: 'P', LABEL: 'Reference party' }],
  ] as const)
    expect(
      (
        await page.request.post(base + '/execute/' + functionId + '/records', {
          headers: recordSeedHeaders(seedTab),
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  const snapshot = () => {
    const db = openDatabase(join(e2eDataRoot(), id, 'data.sqlite3'));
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
  const before = snapshot();
  await page.goto('/#/projects/' + id + '/run');
  const response = page.waitForResponse((res) => res.url().endsWith('/' + f.root.id + '/start'));
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const started = await (await response).json();
  expect(started.status, started.error).toBe('waiting');
  return { ...f, base, id, snapshot, before, runId: started.id as string };
}

async function inputRunReplies(page: Page, url: string) {
  let state: ExecutionState = await (await page.request.get(url)).json();
  return {
    get state() {
      return state;
    },
    field(caption: string) {
      const dialog = state.pending?.dialog;
      if (dialog?.kind !== 'input') throw Error('Expected a retained InputDialog');
      const field = dialog.fields.find((offered) => offered.caption === caption);
      if (!field) throw Error('Missing field: ' + caption);
      return field;
    },
    async reply(title: string, data: Omit<ExecutionReply, 'stepId' | 'cancel'>) {
      expect(state.pending?.dialog, state.error).toMatchObject({ kind: 'input', title });
      const response = await page.request.post(url + '/reply', {
        data: { stepId: state.pending!.stepId, cancel: false, ...data },
      });
      expect(response.ok()).toBe(true);
      state = await response.json();
    },
  };
}

for (const { design, afterRead } of (['Web', 'ImportedDate', 'Preview'] as const).flatMap(
  (design) => [false, true].map((afterRead) => ({ design, afterRead })),
))
  test(`XF290 InputDialog ${design}: ${afterRead ? 'after-read prompts and checkpoint' : 'read and reference prompts'}`, async ({
    page,
  }) => {
    const h = await prepareReportInput(page, design === 'ImportedDate', design === 'Preview');
    const boundary = inputReportPhases.indexOf('AR(party)');
    const firstPhase = afterRead ? boundary : 0;
    const endPhase = afterRead ? inputReportPhases.length : boundary;
    const runUrl = h.base + '/execute/runs/' + h.runId;
    const expectedInputs = Object.fromEntries(
      inputReportPhases.map((_, index) => [
        'INPUT' + index,
        { code: 'chosen', amount: 2.25, locked: 'returned' },
      ]),
    );
    // XF000.java:579–627: the first prompt's exception rolls back the
    // caller ID1, BR ID10 and prompt ID100. Only resumed report writes survive.
    const committedEffects = [
      ...inputReportPhases.slice(1).map((phase, index) => ({
        ID: 11 + index,
        TEXT: phase,
        UPDCOUNTER: 0,
      })),
      ...inputReportPhases.map((phase, index) => ({
        ID: 20 + index,
        TEXT: 'after ' + phase,
        UPDCOUNTER: 0,
      })),
    ];
    const assertReportCheckpoint = (state: ExecutionState) => {
      expect(state.commits).toBe(1);
      const checkpoint = h.snapshot();
      if (design === 'Preview') {
        expect(state.status, state.error).toBe('completed');
        expect(state.outputs ?? []).toEqual([]);
        expect(checkpoint).toEqual(h.before);
      } else {
        expect(state.pending?.dialog.title, state.error).toBe('Caller after input report');
        expect(checkpoint.tables[2]).toEqual(committedEffects);
        expect(checkpoint.history.length - h.before.history.length).toBe(committedEffects.length);
        expect(checkpoint.versions.length - h.before.versions.length).toBe(committedEffects.length);
      }
    };
    const assertParentCommit = (state: ExecutionState) => {
      expect(state, state.error).toMatchObject({
        status: 'completed',
        commits: 2,
        result: { OWNER: 'retained', CHILD_CODE: '00', ...expectedInputs },
      });
      const committed = h.snapshot();
      expect(committed.tables[2]).toEqual([
        { ID: 2, TEXT: 'tail', UPDCOUNTER: 0 },
        ...committedEffects,
      ]);
      expect(committed.tables.slice(0, 2)).toEqual(h.before.tables.slice(0, 2));
      expect(committed.history.length - h.before.history.length).toBe(committedEffects.length + 1);
      expect(committed.versions.length - h.before.versions.length).toBe(
        committedEffects.length + 1,
      );
    };
    // Phases outside this test's browser journey still execute the real prompt
    // PUT/GET, including the BR rollback. The sibling covers their browser path.
    const acceptOtherPhases = async (start: number, end: number) => {
      const run = await inputRunReplies(page, runUrl);
      const { field, reply } = run;
      for (const phase of inputReportPhases.slice(start, end)) {
        const title = 'Report ' + phase + ' input';
        const code = field('Report code').key;
        if (phase === 'BR') {
          await reply(title, {
            action: 'inputPrompt',
            source: code,
            values: { [code]: 'explode' },
          });
          await reply('Report input prompt', { values: {} });
          expect(run.state.logs.join(' ')).toContain('report input prompt exploded');
        }
        await reply(title, { action: 'inputPrompt', source: code, values: { [code]: 'draft' } });
        const prompt = field('Prompt value').key;
        await reply('Report input prompt', { values: { [prompt]: 'chosen' } });
        await reply(title, { values: { [field('Report amount').key]: '2.25' } });
      }
      return run;
    };
    if (afterRead) {
      await acceptOtherPhases(0, firstPhase);
      await reloadSettled(page);
    }
    const prompt = page.getByRole('dialog', { name: 'Report input prompt', exact: true });
    const nested = page.getByRole('dialog', { name: 'Report nested input', exact: true });
    for (const phase of inputReportPhases.slice(firstPhase, endPhase)) {
      const dialog = page.getByRole('dialog', {
        name: 'Report ' + phase + ' input',
        exact: true,
      });
      await expect(dialog.getByLabel('Report code', { exact: true })).toBeFocused();
      await expect(dialog.getByLabel('Report disabled')).toBeDisabled();
      await expect(dialog.getByLabel('Report locked')).toHaveCount(0);
      expect(h.snapshot()).toEqual(h.before);
      if (phase === 'BR') {
        const offered = await (await page.request.get(runUrl)).json();
        const forged = await page.request.post(runUrl + '/reply', {
          data: {
            stepId: offered.pending.stepId,
            cancel: true,
            values: { '6': 'forged hidden field' },
          },
        });
        expect(forged.ok()).toBe(false);
        expect(await (await page.request.get(runUrl)).json()).toEqual(offered);
        await dialog.getByLabel('Report code', { exact: true }).fill('explode');
        await dialog.getByRole('button', { name: 'Report codeを検索して選択' }).click();
        await reloadSettled(page);
        await prompt.getByRole('button', { name: '確定', exact: true }).click();
        // XF000.java:349–357,579–627: Map99 suppresses GET; diagnosis is logged.
        await settled(page);
        const prompt99 = await (await page.request.get(runUrl)).json();
        expect(prompt99.logs.join(' ')).toContain('report input prompt exploded');
        if (design !== 'Preview') {
          expect(prompt99.pending.dialog.messageSeverity).toBe('error');
          await expect(
            dialog.getByRole('alert').filter({ hasText: 'report input prompt exploded' }),
          ).toBeVisible();
        }
        await expect(dialog.getByLabel('Report code', { exact: true })).toHaveValue('explode');
      }
      await dialog.getByLabel('Report amount').fill('1.234');
      await dialog.getByRole('button', { name: '確定', exact: true }).click();
      // The retained exception and new local validation are both genuine alerts.
      await expect(dialog.getByRole('alert').filter({ hasText: 'Report amount' })).toBeVisible();
      await dialog.getByLabel('Report amount').fill('2.25');
      await dialog.getByLabel('Report code', { exact: true }).fill('draft');
      await dialog.getByRole('button', { name: 'Report codeを検索して選択' }).click();
      await expect(prompt.getByLabel('Prompt value', { exact: true })).toHaveValue('draft');
      await reloadSettled(page);
      await prompt.getByRole('button', { name: 'キャンセル', exact: true }).click();
      await expect(dialog.getByLabel('Report code', { exact: true })).toHaveValue('draft');
      await dialog.getByRole('button', { name: 'Report codeを検索して選択' }).click();
      await prompt.getByLabel('Prompt value', { exact: true }).fill('nested draft');
      await prompt.getByRole('button', { name: 'Prompt valueを検索して選択' }).click();
      await reloadSettled(page);
      await expect(nested.getByLabel('Nested value')).toBeEnabled();
      await pressKey(nested.getByLabel('Nested value'), 'Escape');
      await expect(prompt.getByLabel('Prompt value', { exact: true })).toHaveValue('nested draft');
      await prompt.getByRole('button', { name: 'Prompt valueを検索して選択' }).click();
      await nested.getByLabel('Nested value').fill('chosen');
      await nested.getByRole('button', { name: '確定', exact: true }).click();
      await prompt.getByRole('button', { name: '確定', exact: true }).click();
      await expect(dialog.getByLabel('Report code', { exact: true })).toHaveValue('chosen');
      await expect(dialog.getByLabel('Report amount')).toHaveValue('0.00');
      await expect(dialog.getByLabel('Report flag')).not.toBeChecked();
      await expect(dialog.getByLabel('Report empty')).toHaveValue('');
      await reloadSettled(page);
      await expect(dialog.getByLabel('Report date')).toHaveValue('2024-02-29');
      await expect(dialog.getByLabel('Report choice')).toHaveValue('0');
      await page.setViewportSize({ width: 390, height: 844 });
      expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
      expect(h.snapshot()).toEqual(h.before);
      await dialog.getByLabel('Report amount').fill('2.25');
      const response = page.waitForResponse((res) => res.url().endsWith('/reply'));
      await dialog.getByRole('button', { name: '確定', exact: true }).click();
      const replied = await response;
      const state = await replied.json();
      const payload = replied.request().postDataJSON();
      expect(await (await page.request.post(runUrl + '/reply', { data: payload })).json()).toEqual(
        state,
      );
      expect(
        (
          await page.request.post(runUrl + '/reply', {
            data: { ...payload, values: { unknown: 'changed replay' } },
          })
        ).ok(),
      ).toBe(false);
      if (phase === 'AR()') {
        assertReportCheckpoint(state);
        if (design !== 'Preview') {
          const caller = page
            .getByRole('dialog', { name: 'Caller after input report' })
            .getByLabel('Caller value');
          let releaseRestore: (() => void) | undefined;
          let restoreRequested: Promise<void> | undefined;
          if (design === 'ImportedDate') {
            // Reproduce the integration race deterministically: localStorage can show
            // this field while the authoritative restore GET still disables it.
            // locator.press does not wait for enabled actionability (unlike fill/click).
            const held = new Promise<void>((resolve) => {
              releaseRestore = resolve;
            });
            let markRequested!: () => void;
            restoreRequested = new Promise<void>((resolve) => {
              markRequested = resolve;
            });
            await page.route('**' + h.base + '/execute/runs/' + h.runId, async (route) => {
              markRequested();
              await held;
              await route.continue();
            });
          }
          try {
            if (restoreRequested) {
              await reloadHeld(page);
              await restoreRequested;
              await expect(caller).toBeDisabled();
              // Observe the exact trace state without sending a key to a disabled
              // control: press would hit the modal's focused Editor navigation button.
              // No reply or repeated rule/checkpoint effect may escape before restore.
              expect(
                await (await page.request.get(h.base + '/execute/runs/' + h.runId)).json(),
              ).toEqual(state);
              expect(h.snapshot().tables[2]).toEqual(committedEffects);
            } else await reloadSettled(page);
          } finally {
            releaseRestore?.();
          }
          await expect(caller).toBeEnabled();
          const final = page.waitForResponse((res) => res.url().endsWith('/reply'));
          await pressKey(caller, 'Enter');
          assertParentCommit(await (await final).json());
          const link = page.getByRole('link', { name: 'PDFをダウンロード', exact: true });
          const url = await link.getAttribute('href');
          const pdf = await page.request.get(url!);
          expect(pdf.ok()).toBe(true);
          expect((await inspectPdf(await pdf.body())).text).toContain(
            'Report input record / Reference party',
          );
        }
      } else expect(state.status, state.error).toBe('waiting');
    }
    if (!afterRead) {
      const next = page.getByRole('dialog', { name: 'Report AR(party) input', exact: true });
      await expect(next).toBeVisible();
      await expect(next.getByLabel('Report code', { exact: true })).toBeFocused();
      // Completing this same run exposes any extra uncommitted effects from
      // the browser replies or their replays, which mid-case snapshots cannot see.
      const run = await acceptOtherPhases(endPhase, inputReportPhases.length);
      assertReportCheckpoint(run.state);
      if (design !== 'Preview') {
        await run.reply('Caller after input report', { values: {} });
        assertParentCommit(run.state);
        // RV-FLAKE-1118-1111A-05: the same run's committed report output must survive
        // the browser restore and the identical/changed replays above.
        // Exactly one PDF: a replay that reserved a duplicate output must fail here,
        // as the old exact download-link name did.
        expect(run.state.outputs ?? [], 'report outputs of the same run').toHaveLength(1);
        const output = run.state.outputs![0]!;
        expect(output.name).toMatch(/\.pdf$/i);
        const pdf = await page.request.get(runUrl + '/outputs/' + output.id);
        expect(pdf.ok()).toBe(true);
        expect((await inspectPdf(await pdf.body())).text).toContain(
          'Report input record / Reference party',
        );
      }
    }
  });

for (const index of [0, 4])
  for (const operation of ['commit', 'rollback', 'normal99'] as const)
    test(`XF290 ${inputReportPhases[index]} InputDialog prompt ${operation}: shared boundary survives reload and later input decline`, async ({
      page,
    }) => {
      const h = await prepareReportInput(page);
      for (const phase of inputReportPhases.slice(0, index))
        await page
          .getByRole('dialog', { name: 'Report ' + phase + ' input', exact: true })
          .getByRole('button', { name: '確定', exact: true })
          .click();
      const dialog = page.getByRole('dialog', {
        name: 'Report ' + inputReportPhases[index] + ' input',
        exact: true,
      });
      await dialog.getByLabel('Report code', { exact: true }).fill(operation);
      await dialog.getByRole('button', { name: 'Report codeを検索して選択' }).click();
      await settled(page);
      const prompt = page.getByRole('dialog', { name: 'Report input prompt', exact: true });
      await expect(prompt.getByLabel('Prompt value', { exact: true })).toHaveValue(operation);
      await reloadSettled(page);
      expect(h.snapshot()).toEqual(h.before);
      await prompt.getByRole('button', { name: '確定', exact: true }).click();
      await expect(dialog.getByLabel('Report code', { exact: true })).toHaveValue(operation);
      await expect(dialog.locator('.input-dialog-message')).not.toContainText('候補の呼出を終了');
      const checkpoint = h.snapshot();
      if (operation === 'commit') {
        expect(checkpoint.tables[2]).toHaveLength(3 + 2 * index);
        expect(checkpoint.history.length - h.before.history.length).toBe(3 + 2 * index);
        expect(checkpoint.versions.length - h.before.versions.length).toBe(3 + 2 * index);
      } else expect(checkpoint).toEqual(h.before);
      await reloadSettled(page);
      await expect(dialog.getByLabel('Report code', { exact: true })).toHaveValue(operation);
      await expect(dialog.getByLabel('Report code', { exact: true })).toBeEnabled();
      const response = page.waitForResponse((res) => res.url().endsWith('/reply'));
      await pressKey(dialog.getByLabel('Report code', { exact: true }), 'Escape');
      const done = await (await response).json();
      expect(done.pending?.dialog.title, done.error).toBe('Caller after input report');
      expect(done.logs.join('\n')).toContain('Report input declined');
      expect(h.snapshot()).toEqual(checkpoint);
      expect(
        (await page.request.delete(h.base + '/execute/runs/' + h.runId, { data: {} })).ok(),
      ).toBe(true);
      expect(
        (await (await page.request.get(h.base + '/execute/runs/' + h.runId)).json()).status,
      ).toBe('cancelled');
      expect(done.outputs ?? []).toEqual([]);
      expect(h.snapshot()).toEqual(checkpoint);
    });

/** Traverse only the bindings outside this case's browser journey. The normal reply
 * API retains field defaults and executes the same rules/VM; no definition or run
 * state is fabricated. Every skipped browser stage is exercised in a sibling case. */
async function acceptInput390Stages(
  page: Page,
  h: Awaited<ReturnType<typeof prepareHeaderDetailInput>>,
  start: number,
  end: number,
) {
  const runUrl = h.base + '/execute/runs/' + h.runId;
  let state = await (await page.request.get(runUrl)).json();
  for (const stage of h.stages.slice(start, end)) {
    expect(state.pending?.dialog.title, state.error).toBe(stage);
    const response = await page.request.post(runUrl + '/reply', {
      data: { stepId: state.pending.stepId, values: {}, cancel: false },
    });
    expect(response.ok()).toBe(true);
    state = await response.json();
    expect(state.status, state.error).toBe('waiting');
  }
  return state;
}

for (const design of ['Web', 'Modern', 'Legacy'] as const)
  for (const [binding, firstStage, endStage] of (
    [
      ['header', 0, 5],
      ['first detail', 5, 15],
      ['second detail', 15, 25],
    ] as const
  ).filter(([, start]) => design !== 'Legacy' || start < 15))
    test(`S23 XF390 ${design} ${binding}: typed bindings, nested prompts, validation, reload/replay and real PDF with child checkpoint`, async ({
      page,
    }) => {
      const h = await prepareHeaderDetailInput(page, design);
      await acceptInput390Stages(page, h, 0, firstStage);
      if (firstStage > 0) await reloadSettled(page);
      const prompt = page.getByRole('dialog', { name: 'Report input prompt', exact: true });
      const nested = page.getByRole('dialog', { name: 'Report nested input', exact: true });
      for (let index = firstStage; index < endStage; index++) {
        const stage = h.stages[index]!;
        const dialog = page.getByRole('dialog', { name: stage, exact: true });
        await expect(dialog.getByLabel('Report code', { exact: true })).toBeFocused();
        await expect(dialog.getByLabel('Report disabled')).toBeDisabled();
        await expect(dialog.getByLabel('Report locked')).toHaveCount(0);
        await expect(dialog.getByLabel('Report padded')).toHaveValue('12');
        await expect(dialog.getByLabel('Report kanji')).toHaveValue('日本語');
        await expect(dialog.getByLabel('Report text')).toHaveValue('line 1\nline 2');
        expect(h.snapshot()).toEqual(h.before);
        let chosen = false;
        if (index === firstStage) {
          const runUrl = h.base + '/execute/runs/' + h.runId;
          const offered = await (await page.request.get(runUrl)).json();
          for (const values of [{ '6': 'forged' }, { '7': 'forged' }, { unknown: 'forged' }])
            expect(
              (
                await page.request.post(runUrl + '/reply', {
                  data: { stepId: offered.pending.stepId, values, cancel: true },
                })
              ).ok(),
            ).toBe(false);
          expect(await (await page.request.get(runUrl)).json()).toEqual(offered);
          await dialog.getByLabel('Report amount').fill('1.234');
          await dialog.getByRole('button', { name: '確定', exact: true }).click();
          await expect(dialog.getByRole('alert')).toContainText('Report amount');
          await dialog.getByLabel('Report amount').fill('2.25');
          await dialog.getByLabel('Report code', { exact: true }).fill('explode');
          await dialog.getByRole('button', { name: 'Report codeを検索して選択' }).click();
          await reloadSettled(page);
          await prompt.getByRole('button', { name: '確定', exact: true }).click();
          // XF000.java:349–357,579–627: Map99 suppresses GET; diagnosis is logged.
          await settled(page);
          const prompt99 = await (await page.request.get(runUrl)).json();
          expect(prompt99.logs.join(' ')).toContain('report input prompt exploded');
          await expect(dialog.getByLabel('Report code', { exact: true })).toHaveValue('explode');
          await dialog.getByLabel('Report code', { exact: true }).fill('draft');
          await dialog.getByRole('button', { name: 'Report codeを検索して選択' }).click();
          await reloadSettled(page);
          await prompt.getByRole('button', { name: 'キャンセル', exact: true }).click();
          await expect(dialog.getByLabel('Report code', { exact: true })).toHaveValue('draft');
          await dialog.getByRole('button', { name: 'Report codeを検索して選択' }).click();
          await prompt.getByLabel('Prompt value', { exact: true }).fill('nested draft');
          await prompt.getByRole('button', { name: 'Prompt valueを検索して選択' }).click();
          await reloadSettled(page);
          await expect(nested.getByLabel('Nested value')).toBeEnabled();
          await pressKey(nested.getByLabel('Nested value'), 'Escape');
          await expect(prompt.getByLabel('Prompt value', { exact: true })).toHaveValue(
            'nested draft',
          );
          await prompt.getByRole('button', { name: 'Prompt valueを検索して選択' }).click();
          await nested.getByLabel('Nested value').fill('chosen');
          await nested.getByRole('button', { name: '確定', exact: true }).click();
          await prompt.getByRole('button', { name: '確定', exact: true }).click();
          await expect(dialog.getByLabel('Report code', { exact: true })).toHaveValue('chosen');
          await expect(dialog.getByLabel('Report amount')).toHaveValue('0.00');
          await reloadSettled(page);
          await expect(dialog.getByLabel('Report date')).toHaveValue('2024-02-29');
          await expect(dialog.getByLabel('Report choice')).toHaveValue('0');
          await expect(dialog.getByLabel('Report flag')).not.toBeChecked();
          await expect(dialog.getByLabel('Report empty')).toHaveValue('');
          await page.setViewportSize({ width: 390, height: 844 });
          expect(
            await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth),
          ).toBe(true);
          chosen = true;
        }
        const response = page.waitForResponse((res) => res.url().endsWith('/reply'));
        await dialog.getByLabel('Report amount').fill('2.25');
        await dialog.getByRole('button', { name: '確定', exact: true }).click();
        const replied = await response;
        const state = await replied.json();
        const payload = replied.request().postDataJSON();
        const replyUrl = h.base + '/execute/runs/' + h.runId + '/reply';
        expect(await (await page.request.post(replyUrl, { data: payload })).json()).toEqual(state);
        expect(
          (
            await page.request.post(replyUrl, {
              data: { ...payload, values: { unknown: 'changed replay' } },
            })
          ).ok(),
        ).toBe(false);
        expect(state.pending?.dialog.title, state.error).toBe(
          h.stages[index + 1] ?? 'Caller after Input390',
        );
        if (chosen && index < h.stages.length - 1) expect(h.snapshot()).toEqual(h.before);
      }
      const nextStage = h.stages[endStage];
      if (nextStage) {
        // The preceding browser reply must render and focus the next block
        // without a reload or API advancement doing the recovery for it.
        const next = page.getByRole('dialog', { name: nextStage, exact: true });
        await expect(next).toBeVisible();
        await expect(next.getByLabel('Report code', { exact: true })).toBeFocused();
      }
      const state = await acceptInput390Stages(page, h, endStage, h.stages.length);
      expect(state.pending?.dialog.title, state.error).toBe('Caller after Input390');
      expect(state.commits).toBe(1);
      // The exploded XF000 prompt rolls back this journey's entire pending
      // prefix. Its after-write and every subsequent stage survive in order.
      const committedTexts = h.stages
        .slice(firstStage)
        .flatMap((stage, index) => (index === 0 ? ['after ' + stage] : [stage, 'after ' + stage]));
      // The effects table has an INTEGER PRIMARY KEY: header IDs (5100+)
      // sort after detail IDs (1100+/2100+) in the snapshot's rowid order.
      const headerEffects = firstStage === 0 ? 2 * inputReportPhases.length - 1 : 0;
      const committedTableTexts = [
        ...committedTexts.slice(headerEffects),
        ...committedTexts.slice(0, headerEffects),
      ];
      const effects = committedTexts.length;
      expect(h.snapshot().tables[2]!.map((row) => row.TEXT)).toEqual(committedTableTexts);
      expect(h.snapshot().history.length - h.before.history.length).toBe(effects);
      expect(h.snapshot().versions.length - h.before.versions.length).toBe(effects);
      await reloadSettled(page);
      const caller = page
        .getByRole('dialog', { name: 'Caller after Input390' })
        .getByLabel('Caller value');
      await expect(caller).toBeEnabled();
      const final = page.waitForResponse((res) => res.url().endsWith('/reply'));
      await pressKey(caller, 'Enter');
      const done = await (await final).json();
      expect(done.status, done.error).toBe('completed');
      expect(done.commits).toBe(2);
      for (let i = 0; i < h.stages.length; i++)
        expect(done.result.INPUTS[h.stages[i]!]).toMatchObject({
          code: i === firstStage ? 'chosen' : 'draft',
          amount: 2.25,
          date: '2024-02-29',
          flag: false,
          empty: '',
          locked: i === firstStage ? 'returned' : 'trusted',
          padded: '0012',
          kanji: '日本語',
          text: 'line 1\nline 2',
        });
      expect(h.snapshot().tables[2]!.map((row) => row.TEXT)).toEqual([
        'tail',
        ...committedTableTexts,
      ]);
      expect(h.snapshot().tables.filter((_, i) => i !== 2)).toEqual(
        h.before.tables.filter((_, i) => i !== 2),
      );
      const url = await page
        .getByRole('link', { name: 'PDFをダウンロード', exact: true })
        .getAttribute('href');
      const pdf = await page.request.get(url!);
      expect(pdf.ok()).toBe(true);
      const inspected = await inspectPdf(await pdf.body());
      expect(inspected.text).toContain('Input390 header / Reference party');
      expect(inspected.text).toContain('Entry 1');
      expect(inspected.text).toContain('Entry 2');
    });

for (const design of ['Web', 'Modern', 'Legacy'] as const)
  test(`S23 XF390 ${design}: one run retains earlier selections through repeated prompt rollbacks`, async ({
    page,
  }) => {
    const h = await prepareHeaderDetailInput(page, design);
    const run = await inputRunReplies(page, h.base + '/execute/runs/' + h.runId);
    const { field, reply } = run;
    const rollbackStages = [0, 5, 15].filter((index) => index < h.stages.length);
    const selections = new Map<number, string>();
    const diagnostics = () =>
      run.state.logs.filter((entry) => entry.includes('report input prompt exploded')).length;
    for (const [index, stage] of h.stages.entries()) {
      if (rollbackStages.includes(index)) {
        expect(run.state.pending?.dialog.title, run.state.error).toBe(stage);
        const code = field('Report code').key;
        await reply(stage, { action: 'inputPrompt', source: code, values: { [code]: 'explode' } });
        await reply('Report input prompt', { values: {} });
        expect(run.state.pending?.dialog.title, run.state.error).toBe(stage);
        expect(field('Report code').value).toBe('explode');
        expect(h.snapshot()).toEqual(h.before);

        // Distinct values expose a later rollback losing or replacing an earlier selection.
        const selection = `chosen at ${stage}`;
        selections.set(index, selection);
        await reply(stage, { action: 'inputPrompt', source: code, values: { [code]: 'draft' } });
        const prompt = field('Prompt value').key;
        await reply('Report input prompt', { action: 'inputPrompt', source: prompt, values: {} });
        await reply('Report nested input', { values: { [field('Nested value').key]: selection } });
        await reply('Report input prompt', { values: {} });
        expect(run.state.pending?.dialog.title, run.state.error).toBe(stage);
        expect(field('Report code').value).toBe(selection);
        expect(field('Report amount').value).toBe('0.00');
        await reply(stage, { values: { [field('Report amount').key]: '2.25' } });
      } else await reply(stage, { values: {} });
    }
    expect(diagnostics()).toBe(rollbackStages.length);
    expect(run.state.pending?.dialog.title, run.state.error).toBe('Caller after Input390');
    expect(run.state.commits).toBe(1);
    // SQL before the last failure is gone, even though its earlier selections survive.
    const committed = h.stages
      .slice(rollbackStages.at(-1)!)
      .flatMap((stage, index) => (index === 0 ? ['after ' + stage] : [stage, 'after ' + stage]));
    const atChildEnd = h.snapshot();
    expect(atChildEnd.tables[2]!.map((row) => row.TEXT)).toEqual(committed);
    expect(atChildEnd.history.length - h.before.history.length).toBe(committed.length);
    expect(atChildEnd.versions.length - h.before.versions.length).toBe(committed.length);
    await reply('Caller after Input390', { values: {} });
    expect(run.state.status, run.state.error).toBe('completed');
    expect(run.state.commits).toBe(2);
    expect(run.state.result).toMatchObject({
      INPUTS: Object.fromEntries(
        h.stages.map((stage, index) => [
          stage,
          {
            code: selections.get(index) ?? 'draft',
            amount: 2.25,
            date: '2024-02-29',
            flag: false,
            empty: '',
            locked: selections.has(index) ? 'returned' : 'trusted',
            padded: '0012',
            kanji: '日本語',
            text: 'line 1\nline 2',
          },
        ]),
      ),
    });
    const atParentEnd = h.snapshot();
    expect(atParentEnd.tables[2]!.map((row) => row.TEXT)).toEqual(['tail', ...committed]);
    expect(atParentEnd.history.length - atChildEnd.history.length).toBe(1);
    expect(atParentEnd.versions.length - atChildEnd.versions.length).toBe(1);
    expect(atParentEnd.tables.filter((_, i) => i !== 2)).toEqual(
      h.before.tables.filter((_, i) => i !== 2),
    );
  });

for (const index of [0, 5, 15])
  for (const operation of ['commit', 'rollback', 'normal99'] as const)
    test(`S23 XF390 stage ${index} prompt ${operation}: reload restores typed parent and shares checkpoint on decline`, async ({
      page,
    }) => {
      const h = await prepareHeaderDetailInput(page);
      for (const stage of h.stages.slice(0, index))
        await page
          .getByRole('dialog', { name: stage, exact: true })
          .getByRole('button', { name: '確定', exact: true })
          .click();
      const dialog = page.getByRole('dialog', { name: h.stages[index], exact: true });
      await dialog.getByLabel('Report code', { exact: true }).fill(operation);
      await dialog.getByRole('button', { name: 'Report codeを検索して選択' }).click();
      const prompt = page.getByRole('dialog', { name: 'Report input prompt', exact: true });
      await reloadSettled(page);
      await expect(prompt.getByLabel('Prompt value', { exact: true })).toHaveValue(operation);
      expect(h.snapshot()).toEqual(h.before);
      await prompt.getByRole('button', { name: '確定', exact: true }).click();
      await expect(dialog.getByLabel('Report code', { exact: true })).toHaveValue(operation);
      const checkpoint = h.snapshot();
      if (operation === 'commit') {
        expect(checkpoint.tables[2]).toHaveLength(3 + 2 * index);
        expect(checkpoint.history.length - h.before.history.length).toBe(3 + 2 * index);
        expect(checkpoint.versions.length - h.before.versions.length).toBe(3 + 2 * index);
      } else expect(checkpoint).toEqual(h.before);
      await reloadSettled(page);
      await expect(dialog.getByLabel('Report code', { exact: true })).toHaveValue(operation);
      await expect(dialog.getByLabel('Report code', { exact: true })).toBeEnabled();
      const response = page.waitForResponse((res) => res.url().endsWith('/reply'));
      await pressKey(dialog.getByLabel('Report code', { exact: true }), 'Escape');
      const done = await (await response).json();
      expect(done.pending?.dialog.title, done.error).toBe('Caller after Input390');
      expect(done.logs.join('\n')).toContain('Input390 declined');
      expect(h.snapshot()).toEqual(checkpoint);
      expect(
        (await page.request.delete(h.base + '/execute/runs/' + h.runId, { data: {} })).ok(),
      ).toBe(true);
      expect(
        (await (await page.request.get(h.base + '/execute/runs/' + h.runId)).json()).status,
      ).toBe('cancelled');
      expect(done.outputs ?? []).toEqual([]);
      expect(h.snapshot()).toEqual(checkpoint);
    });

test('S23 XF390 nested detail InputDialog cancellation after reload rolls back pending effects; stale nested reply cannot resume', async ({
  page,
}) => {
  const h = await prepareHeaderDetailInput(page, 'Modern');
  for (const stage of h.stages.slice(0, 15))
    await page
      .getByRole('dialog', { name: stage, exact: true })
      .getByRole('button', { name: '確定', exact: true })
      .click();
  await page
    .getByRole('dialog', { name: h.stages[15], exact: true })
    .getByRole('button', { name: 'Report codeを検索して選択' })
    .click();
  await page
    .getByRole('dialog', { name: 'Report input prompt', exact: true })
    .getByRole('button', { name: 'Prompt valueを検索して選択' })
    .click();
  await settled(page);
  await expect(
    page.getByRole('dialog', { name: 'Report nested input', exact: true }),
  ).toBeVisible();
  await reloadSettled(page);
  const runUrl = h.base + '/execute/runs/' + h.runId;
  const offered = await (await page.request.get(runUrl)).json();
  expect(h.snapshot()).toEqual(h.before);
  expect((await (await page.request.delete(runUrl, { data: {} })).json()).status).toBe('cancelled');
  expect(
    (
      await page.request.post(runUrl + '/reply', {
        data: { stepId: offered.pending.stepId, values: {}, cancel: false },
      })
    ).ok(),
  ).toBe(false);
  expect(h.snapshot()).toEqual(h.before);
  await reloadSettled(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'PDFをダウンロード', exact: true })).toHaveCount(0);
});

test('XF290 nested InputDialog execution cancellation after reload rolls back all pending effects', async ({
  page,
}) => {
  const h = await prepareReportInput(page, true);
  const dialog = page.getByRole('dialog', { name: 'Report BR input', exact: true });
  await dialog.getByRole('button', { name: 'Report codeを検索して選択' }).click();
  await page
    .getByRole('dialog', { name: 'Report input prompt', exact: true })
    .getByRole('button', { name: 'Prompt valueを検索して選択' })
    .click();
  await settled(page);
  await expect(
    page.getByRole('dialog', { name: 'Report nested input', exact: true }),
  ).toBeVisible();
  await reloadSettled(page);
  expect(h.snapshot()).toEqual(h.before);
  const cancelled = await page.request.delete(h.base + '/execute/runs/' + h.runId, { data: {} });
  expect((await cancelled.json()).status).toBe('cancelled');
  expect(h.snapshot()).toEqual(h.before);
  await reloadSettled(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'PDFをダウンロード', exact: true })).toHaveCount(0);
});
