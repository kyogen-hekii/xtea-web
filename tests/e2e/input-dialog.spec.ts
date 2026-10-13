import { expect, test, type Page } from '@playwright/test';
import { inputDialogFixture } from '../fixtures/input-dialog';
import { inputPromptFixture } from '../fixtures/prompt-exchange';
import { inputDialogCallerFixture } from '../fixtures/input-dialog-callers';
import {
  inputCancelReviewFixture,
  inputLongReviewFixture,
  inputObjectReviewFixture,
} from '../fixtures/input-dialog-review';
import { join, resolve } from 'node:path';
import { openDatabase } from '../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';

async function prepare(page: Page, definition: ReturnType<typeof inputPromptFixture>) {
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
  await page.goto('/#/projects/' + project.id + '/run');
  return { base, id: project.id };
}

for (const prefix of ['TypedBrowser', 'Other_Definitions_39']) {
  test(`typed fields, areas, responsive dimensions, errors, repeat request and cancellation (${prefix})`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await prepare(page, inputDialogFixture(prefix).definition);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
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
    await page.reload();
    dialog = page.getByRole('dialog', { name: 'Typed input', exact: true });
    await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('1.38');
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
    const repeat = page.getByRole('dialog', { name: 'Repeat input', exact: true });
    await expect(repeat.getByLabel('Amount', { exact: true })).toHaveValue('0.00');
    await expect(repeat.getByLabel('Code', { exact: true })).toHaveValue('edit');
    await expect(repeat.getByLabel('Code', { exact: true })).toBeFocused();
    await page.reload();
    await expect(repeat.getByLabel('Candidate', { exact: true })).toHaveValue('2');
    await repeat.getByLabel('Candidate', { exact: true }).selectOption('3');
    await repeat.getByLabel('Code', { exact: true }).fill('exit');
    const final = page.waitForResponse((response) => response.url().endsWith('/reply'));
    await repeat.getByLabel('Code', { exact: true }).press('Escape');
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
  await page
    .getByRole('dialog', { name: 'Keyboard input' })
    .getByLabel('Keyboard field')
    .press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Cancel draft' });
  await dialog.getByLabel('Number draft').fill('-');
  const final = page.waitForResponse((response) => response.url().endsWith('/reply'));
  await dialog.getByLabel('Number draft').press('Escape');
  expect(await (await final).json()).toMatchObject({
    status: 'completed',
    result: { REQUEST: -1 },
  });
});

test('nested prompt cancellation/restoration uses retained parent fields and trusted typed GET under changed IDs', async ({
  page,
}) => {
  const f = await prepare(page, inputPromptFixture('AnotherPrompt'));
  await page.request.post(f.base + '/execute/AnotherPrompt_EDIT/records', {
    data: { definitionRevision: 1, values: { ID: '1', TITLE: 'Chosen' } },
  });
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const parent = page.getByRole('dialog', { name: 'Parent input', exact: true });
  await parent.getByLabel('Code', { exact: true }).fill('parent draft');
  await parent.getByRole('button', { name: 'Codeを検索して選択' }).click();
  const child = page.getByRole('dialog', { name: 'Child input', exact: true });
  await child.getByLabel('Child value', { exact: true }).fill('nested draft');
  await child.getByRole('button', { name: 'Child valueを検索して選択' }).click();
  const choices = page.getByRole('dialog', { name: 'Nested choices', exact: true });
  await page.reload();
  await choices.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(child.getByLabel('Child value', { exact: true })).toHaveValue('nested draft');
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(parent.getByLabel('Code', { exact: true })).toHaveValue('parent draft');
  await page.reload();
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
    const f = inputDialogCallerFixture(kind, prefix, kind !== 'XF000');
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
              data: { definitionRevision: 1, values },
            })
          ).ok(),
        ).toBe(true);
    }
    const effects = async () =>
      (await (await page.request.get(base + '/execute/' + f.effectsList.id + '/records')).json())
        .records;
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
      const db = openDatabase(join(resolve('.scratch/e2e-projects'), id, 'data.sqlite3'));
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
    await page.getByRole('button', { name: new RegExp(f.startId) }).click();
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const editor = page.getByRole('dialog', { name: f.caller.name, exact: true });
    if (kind === 'XF110') {
      await editor.getByRole('button', { name: '検索', exact: true }).click();
      await editor.getByRole('checkbox', { name: '3行を選択', exact: true }).check();
      await editor.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
      await editor.getByRole('textbox', { name: '1行 数量', exact: true }).fill('12');
    }
    if (kind === 'XF310') {
      await editor.getByLabel('プロジェクト名', { exact: true }).fill('after');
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
        const prompt = page.getByRole('dialog', { name: 'Atomic prompt', exact: true });
        await expect(prompt.getByLabel('Prompt value', { exact: true })).toHaveValue(
          'parent draft',
        );
        await page.reload();
        await prompt.getByRole('button', { name: 'キャンセル', exact: true }).click();
        await expect(dialog.getByLabel('Rule code', { exact: true })).toHaveValue('parent draft');
        await dialog.getByRole('button', { name: 'Rule codeを検索して選択' }).click();
        await prompt.getByLabel('Prompt value', { exact: true }).fill('nested draft');
        await prompt.getByRole('button', { name: 'Prompt valueを検索して選択' }).click();
        const nested = page.getByRole('dialog', { name: 'Nested retained input', exact: true });
        await expect(nested.getByLabel('Nested value')).toHaveValue('nested draft');
        await page.reload();
        await nested.getByLabel('Nested value').press('Escape');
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
        await page.reload();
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
      expect(snapshot()).toEqual(before);
      await page.reload();
      await editor
        .getByRole('button', { name: kind === 'XF110' ? '更新' : 'まとめて保存', exact: true })
        .click();
    }
    await waits(false);
    const rows = await effects();
    expect(rows).toHaveLength(1);
    expect(rows[0].values).toMatchObject({
      [f.effects.id + '.VALUE']: '2.25',
      [f.effects.id + '.TEXT']: 'chosen',
    });
    if (kind === 'XF110') expect((await business())[f.batch.table.id + '.COUNT']).toBe('12');
    if (kind === 'XF310') expect((await business())[prefix + '_PROJECT.TITLE']).toBe('after');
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
        const db = openDatabase(join(resolve('.scratch/e2e-projects'), id, 'data.sqlite3'));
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
      const child = page.getByRole('dialog', { name: 'Normal cancel child', exact: true });
      await expect(child.getByLabel('Cancel value')).toHaveValue(menu ? 'menu' : 'accepted draft');
      await page.reload();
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
          expect(reply.status).toBe('failed');
          expect(reply.error).toContain('Input declined');
        }
      } else {
        await expect(parent.locator('.input-dialog-message')).toHaveText(message);
        await expect(parent.getByLabel('Rule code', { exact: true })).toHaveValue('accepted draft');
        await page.reload();
        await expect(parent.locator('.input-dialog-message')).toHaveText(message);
        await parent.getByRole('button', { name: '確定', exact: true }).click();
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
  const child = page.getByRole('dialog', { name: 'Long child', exact: true });
  await expect(child.getByLabel('Long child value')).toHaveValue('9007199254740993');
  await page.reload();
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(parent.getByLabel('Long choice', { exact: true })).toHaveValue('0');
  await expect(parent.getByLabel('Long text choice', { exact: true })).toHaveValue('0');
  await expect(parent.locator('.input-dialog-message')).toHaveText('');
  await page.reload();
  await parent.getByRole('button', { name: 'Long triggerを検索して選択' }).click();
  await child.getByRole('button', { name: '確定', exact: true }).click();
  await expect(parent.getByLabel('Long choice', { exact: true })).toHaveValue('1');
  await expect(parent.getByLabel('Long text choice', { exact: true })).toHaveValue('1');
  await page.reload();
  await expect(parent.getByLabel('Long choice', { exact: true })).toHaveValue('1');
  await parent.getByRole('button', { name: 'Long triggerを検索して選択' }).click();
  await expect(child.getByLabel('Long child value')).toHaveValue('9007199254740995');
  await page.reload();
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(parent.getByLabel('Long choice', { exact: true })).toHaveValue('1');
  await parent.getByRole('button', { name: '確定', exact: true }).click();
  const repeat = page.getByRole('dialog', { name: 'Long repeat', exact: true });
  await expect(repeat.getByLabel('Long choice', { exact: true })).toHaveValue('1');
  await page.reload();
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
  const child = page.getByRole('dialog', { name: 'Object child', exact: true });
  await expect(child.getByLabel('Object child code')).toHaveValue('7');
  await page.reload();
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(parent.getByLabel('Object choice')).toHaveValue('0');
  await expect(parent.locator('.input-dialog-message')).toHaveText('');
  await parent.getByRole('button', { name: 'Object triggerを検索して選択' }).click();
  await child.getByRole('button', { name: '確定', exact: true }).click();
  await expect(parent.getByLabel('Object choice')).toHaveValue('1');
  await page.reload();
  await expect(parent.getByLabel('Object choice')).toHaveValue('1');
  await parent.getByRole('button', { name: 'Object triggerを検索して選択' }).click();
  await expect(child.getByLabel('Object child code')).toHaveValue('8');
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(parent.getByLabel('Object choice')).toHaveValue('1');
  await parent.getByRole('button', { name: '確定', exact: true }).click();
  const repeat = page.getByRole('dialog', { name: 'Object repeat', exact: true });
  await page.reload();
  await expect(repeat.getByLabel('Object choice')).toHaveValue('1');
  const final = page.waitForResponse((r) => r.url().endsWith('/reply'));
  await repeat.getByRole('button', { name: 'キャンセル', exact: true }).click();
  expect(await (await final).json()).toMatchObject({
    status: 'completed',
    result: { OBJECT: { code: 8, parts: [false, 0, ''] }, LABEL: 'Second object' },
  });
});
