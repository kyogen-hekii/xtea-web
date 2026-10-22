import { test, expect } from './support/runtime-test';
import { batchFixture } from '../fixtures/batch-list';
import { focusOn, pressKey, reloadSettled, settled } from './support/settle';

for (const prefix of ['BatchUpdateBrowser', 'DifferentUpdateBrowser'])
  test(`${prefix}: all-row errors, CHECK/retry/restore, UPDATE and exact selected set`, async ({
    page,
  }) => {
    const f = batchFixture(prefix);
    f.batch.scripts = [
      {
        id: 'constraint',
        name: 'constraint',
        event: 'BU',
        phase: 'AR()',
        attributes: {},
        text: `if(${f.table.id}_COUNT.value===9) ${f.table.id}_COUNT.setError('数量9は更新できません');`,
      },
    ];
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: prefix } })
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
    await page.request.post(base + '/execute/' + f.seed.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    });
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
    let dialog = page.getByRole('dialog', { name: f.batch.name });
    await dialog.getByRole('textbox', { name: '検索条件 分類名' }).fill('Alpha');
    await dialog.getByRole('button', { name: '検索', exact: true }).click();
    await expect(dialog.getByRole('checkbox', { name: /\d行を選択/ })).toHaveCount(2);
    await dialog.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
    await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
    await expect(dialog.getByRole('textbox', { name: '2行 数量', exact: true })).toBeVisible();
    await dialog.getByRole('textbox', { name: '1行 数量', exact: true }).fill('9');
    await dialog.getByRole('textbox', { name: '2行 数量', exact: true }).fill('1000');
    await dialog.getByRole('button', { name: '更新', exact: true }).click();
    await expect(dialog.getByRole('textbox', { name: '1行 数量', exact: true })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(dialog.getByRole('textbox', { name: '2行 数量', exact: true })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(dialog.getByRole('alert').filter({ hasText: '数量9' })).toBeVisible();
    await expect(dialog.getByRole('alert').filter({ hasText: '桁数' })).toBeVisible();
    await dialog.getByRole('textbox', { name: '1行 数量', exact: true }).fill('12');
    await dialog.getByRole('textbox', { name: '2行 数量', exact: true }).fill('11');
    // Hold CHECK so the retained validation result and accessible busy status
    // coexist deterministically, as they did in the parallel integration failure.
    let releaseCheck!: () => void;
    const heldCheck = new Promise<void>((resolve) => {
      releaseCheck = resolve;
    });
    await page.route('**/reply', async (route) => {
      if (route.request().postDataJSON()?.action === 'batchCheck') await heldCheck;
      await route.continue();
    });
    // Native Enter invokes CHECK without writing. The explicit button is also accessible.
    await settled(page);
    await pressKey(dialog.getByRole('textbox', { name: '2行 数量', exact: true }), 'Enter');
    try {
      await expect(dialog).toHaveAttribute('aria-busy', 'true');
      await expect(dialog.getByRole('status')).toHaveCount(2);
      await expect(dialog.getByRole('status').filter({ hasText: '処理しています' })).toBeVisible();
      await expect(dialog.getByRole('status').filter({ hasText: '数量9' })).toBeVisible();
    } finally {
      releaseCheck();
    }
    // Result assertions require the completed reply, not the still-visible old result.
    await settled(page);
    await page.unroute('**/reply');
    await expect(dialog.getByRole('status')).toContainText('全行の更新検査');
    await expect(dialog.getByRole('textbox', { name: '1行 数量', exact: true })).toHaveAttribute(
      'aria-invalid',
      'false',
    );
    await reloadSettled(page);
    dialog = page.getByRole('dialog', { name: f.batch.name });
    await expect(dialog.getByRole('textbox', { name: '2行 数量', exact: true })).toHaveValue('11');
    await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
    await settled(page);
    await expect(dialog.getByRole('status')).toContainText('業務データは未保存');
    await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const record = async (key: string) =>
      (
        await (
          await page.request.post(base + '/execute/' + f.edit.id + '/record', {
            data: { TENANT: '2026', ID: key },
          })
        ).json()
      ).values;
    expect((await record('1'))[f.table.id + '.COUNT']).toBe('1');
    expect((await record('2'))[f.table.id + '.COUNT']).toBe('2');
    // A new ordinary invocation updates both selected rows and no unselected row.
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    dialog = page.getByRole('dialog', { name: f.batch.name });
    await dialog.getByRole('textbox', { name: '検索条件 分類名' }).fill('Alpha');
    await dialog.getByRole('button', { name: '検索', exact: true }).click();
    await dialog.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
    await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
    await dialog.getByRole('textbox', { name: '1行 数量', exact: true }).fill('12');
    await dialog.getByRole('textbox', { name: '2行 数量', exact: true }).fill('11');
    await dialog.getByRole('button', { name: '更新', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect((await record('1'))[f.table.id + '.COUNT']).toBe('11');
    expect((await record('2'))[f.table.id + '.COUNT']).toBe('12');
    expect((await record('3'))[f.table.id + '.COUNT']).toBe('3');
  });

for (const child of [false, true])
  for (const stage of ['main', 'edit'])
    for (const escape of [false, true])
      test(`R10-RV03: ${child ? 'child' : 'ordinary'} ${stage} heading ${escape ? 'Escape returns MENU' : 'click closes normally'}`, async ({
        page,
      }) => {
        const f = batchFixture('HeadingRoute');
        const { project } = await (
          await page.request.post('/api/projects', { data: { name: 'Heading route' } })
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
        const seed = await (
          await page.request.post(base + '/execute/' + f.seed.id + '/start', {
            data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
          })
        ).json();
        expect(seed.status).toBe('completed');
        await page.goto('/#/projects/' + project.id + '/run');
        await page
          .getByRole('button', { name: new RegExp(child ? f.root.id : f.batch.id) })
          .click();
        if (child) await page.getByRole('button', { name: '処理を開始', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: f.batch.name });
        await expect(dialog.getByRole('textbox', { name: '検索条件 分類名' })).toBeVisible();
        if (stage === 'edit') {
          await dialog.getByRole('textbox', { name: '検索条件 分類名' }).fill('Alpha');
          await dialog.getByRole('button', { name: '検索', exact: true }).click();
          await dialog.getByRole('checkbox', { name: '1行を選択', exact: true }).check();
          await dialog.getByRole('button', { name: '選択した対象を編集' }).click();
          await expect(
            dialog.getByRole('heading', { name: '選択した対象の確認・編集' }),
          ).toBeVisible();
        }
        const headingClose = dialog.getByRole('button', { name: '閉じる', exact: true });
        await focusOn(headingClose);
        await expect(headingClose).toBeFocused();
        const reply = page.waitForResponse(
          (response) =>
            response.url().includes('/runs/') &&
            response.url().endsWith('/reply') &&
            response.request().method() === 'POST',
        );
        if (escape) await pressKey(headingClose, 'Escape');
        else await headingClose.click();
        const response = await reply;
        expect(response.ok()).toBe(true);
        const input = response.request().postDataJSON();
        expect(input.cancel).toBe(true);
        if (escape) expect(input.source).toBe('MENU');
        else expect(input.source).toBeUndefined();
        const done = await response.json();
        expect(done.status, done.error).toBe('completed');
        expect(done.result.RETURN_CODE).toBe('21');
        if (escape) expect(done.result.RETURN_TO).toBe('MENU');
        else expect(done.result.RETURN_TO).toBeUndefined();
        if (child) expect(done.result.OWNER).toBe('retained'); // Calling script resumes with its original transaction contract.
        await expect(dialog).toHaveCount(0);
        const saved = await (
          await page.request.post(base + '/execute/' + f.edit.id + '/record', {
            data: { TENANT: '2026', ID: '1' },
          })
        ).json();
        expect(saved.values[f.table.id + '.COUNT']).toBe(child ? '8' : '1');
      });
