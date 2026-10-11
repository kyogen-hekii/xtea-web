import { test, expect, type APIResponse, type Page } from '@playwright/test';
import { rowAdditionFixture } from '../fixtures/detail-row-add';

async function setup(
  page: Page,
  alternate = false,
  waiting = false,
  childScript?: string,
  configure?: (model: ReturnType<typeof rowAdditionFixture>) => void,
) {
  const model = rowAdditionFixture(alternate ? 'DELIVERY' : 'PURCHASE', alternate);
  configure?.(model);
  if (childScript) model.child.scripts[0]!.text = childScript;
  if (waiting)
    model.child.scripts[0]!.text = `const dialog=session.getOptionDialog(); dialog.addOption('行を受け取る'); if(dialog.request('外部追加の確認')!==0) { instance.returnMap.put('RETURN_CODE','01'); } else { ${model.child.scripts[0]!.text} }`;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: model.document.name } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: model.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: model.document.id },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + model.header.id + '_CRUD/records', {
        data: { definitionRevision: 1, values: { ...model.key, TITLE: '元の見出し' } },
      })
    ).ok(),
  ).toBe(true);
  await page.request.post(base + '/execute/' + model.dictionary.id + '_CRUD/records', {
    data: { definitionRevision: 1, values: { STATE: 'Y', DESCRIPTION: '使用可能' } },
  });
  for (const values of model.candidates)
    expect(
      (
        await page.request.post(base + '/execute/' + model.source.id + '_CRUD/records', {
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /元の見出し/ }).click();
  await expect(page.getByLabel('見出し名', { exact: true })).toBeVisible();
  return { model, project, base };
}

async function delayNextRowPreview(page: Page) {
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => (release = resolve));
  let received!: (response: APIResponse) => void;
  const response = new Promise<APIResponse>((resolve) => (received = resolve));
  await page.route(
    '**/aggregate/row',
    async (route) => {
      const reply = await route.fetch();
      received(reply);
      await delayed;
      await route.fulfill({ response: reply });
    },
    { times: 1 },
  );
  return { response, release };
}

for (const alternate of [false, true])
  test(`candidate selection ${alternate ? 'delivery DATE/CHAR' : 'purchase composite numeric'} supports cancellation, multiple rows and atomic final save`, async ({
    page,
  }) => {
    const { model, base } = await setup(page, alternate);
    await page.getByLabel('見出し名', { exact: true }).fill('保持する見出し');
    await page.getByRole('button', { name: '候補から行を追加' }).click();
    const dialog = page.getByRole('dialog', { name: '行追加候補' });
    await expect(dialog.getByRole('checkbox')).toHaveCount(3);
    await dialog.getByRole('checkbox').nth(0).check();
    await dialog.getByRole('checkbox').nth(0).uncheck();
    await expect(dialog.getByRole('button', { name: '選択した行を追加' })).toBeDisabled();
    await dialog.getByRole('button', { name: '追加を取り消す' }).click();
    await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('保持する見出し');
    await expect(page.getByRole('region', { name: '明細行 1', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '候補から行を追加' }).click();
    await dialog.getByRole('checkbox').nth(0).check();
    await dialog.getByRole('checkbox').nth(1).check();
    await dialog.getByRole('button', { name: '選択した行を追加' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page
        .getByRole('region', { name: '明細行 2', exact: true })
        .getByLabel('内容', { exact: true }),
    ).toHaveValue('');
    const pending = await (
      await page.request.get(base + '/execute/' + model.detail.id + '_CRUD/records')
    ).json();
    expect(pending.total).toBe(0);
    // A second candidate offer cannot stage a duplicate row or corrupt existing edits.
    await page.getByRole('button', { name: '候補から行を追加' }).click();
    await dialog.getByRole('checkbox').nth(0).check();
    await dialog.getByRole('button', { name: '選択した行を追加' }).click();
    await expect(dialog.getByRole('alert')).toContainText('重複');
    await dialog.getByRole('button', { name: '追加を取り消す' }).click();
    await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'まとめて保存しました' }),
    ).toBeVisible();
    const saved = await (
      await page.request.get(base + '/execute/' + model.detail.id + '_CRUD/records')
    ).json();
    expect(saved.total).toBe(2);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: '候補から行を追加' }).click();
    await expect(dialog).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await dialog.getByRole('button', { name: '追加を取り消す' }).click();
  });

test('external-add waits use common execution, reload the parent with edits, cancel safely and consume replies once', async ({
  page,
}) => {
  const { model, base } = await setup(page, false, true);
  await page.getByLabel('見出し名', { exact: true }).fill('子の待機中も保持');
  await page.getByRole('button', { name: '外部から行を追加', exact: true }).click();
  const child = page.getByRole('dialog', { name: '外部追加の確認' });
  await expect(child).toBeVisible();
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(child).toHaveCount(0);
  await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('子の待機中も保持');
  // A common-run cancellation can arrive before a stale modal reply (including timeout cancellation).
  await page.getByRole('button', { name: '外部から行を追加', exact: true }).click();
  await expect(child).toBeVisible();
  const cancelled = await (
    await page.request.post(base + '/execute/' + model.edit.id + '/aggregate', {
      data: model.key,
      headers: { 'x-xtea-restore': '1' },
    })
  ).json();
  expect(
    (
      await page.request.delete(base + '/execute/runs/' + cancelled.rowAddition.child.id, {
        data: {},
      })
    ).ok(),
  ).toBe(true);
  await child.getByRole('button', { name: '行を受け取る', exact: true }).click();
  await expect(child).toHaveCount(0);
  await expect(page.getByRole('region', { name: '明細行 1', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '外部から行を追加', exact: true }).click();
  await expect(child).toBeVisible();
  const held = await (
    await page.request.post(base + '/execute/' + model.edit.id + '/aggregate', {
      data: model.key,
      headers: { 'x-xtea-restore': '1' },
    })
  ).json();
  expect(held.rowAddition.draft.header.TITLE).toBe('子の待機中も保持');
  const run = held.rowAddition.child;
  expect(
    (
      await page.request.post(base + '/execute/' + model.edit.id + '/aggregate/add', {
        data: {
          key: model.key,
          revision: held.revision,
          action: 'finish',
          executionId: run.id,
          result: { RETURN_CODE: '00', ITEM: 'forged', VERSION: '1', LABEL: 'forged' },
        },
      })
    ).status(),
  ).toBe(422);
  expect(
    (
      await page.request.post(base + '/execute/' + model.edit.id + '/aggregate/add', {
        data: { key: model.key, revision: held.revision, action: 'finish', executionId: run.id },
      })
    ).status(),
  ).toBe(409);
  page.once('dialog', (dialog) => dialog.accept());
  await page.reload();
  await expect(child).toBeVisible();
  await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('子の待機中も保持');
  await child.getByRole('button', { name: '行を受け取る', exact: true }).click();
  await expect(child).toHaveCount(0);
  await expect(page.getByRole('region', { name: '明細行 2', exact: true })).toBeVisible();
  expect(
    (
      await page.request.post(base + '/execute/' + model.edit.id + '/aggregate/add', {
        data: { key: model.key, revision: held.revision, action: 'finish', executionId: run.id },
      })
    ).status(),
  ).toBe(409);
  await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'まとめて保存しました' })).toBeVisible();
  const saved = await (
    await page.request.get(base + '/execute/' + model.detail.id + '_CRUD/records')
  ).json();
  expect(saved.total).toBe(2);
});

test('RV-R21-03 multi-row BC updates the visible header, readonly constraint and next external PUT', async ({
  page,
}) => {
  const { model, base } = await setup(
    page,
    false,
    false,
    undefined,
    ({ header, detail, edit, child }) => {
      detail.scripts.push({
        id: 'header-BC',
        name: '',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `${header.id}_TITLE.value='計算後';${header.id}_TITLE.setEditable(false);`,
      });
      edit.buttons[0]!.action = edit.buttons[0]!.action.replace(
        `PUT_FROM(${header.id}.ACCOUNT) PUT_TO(OWNER)`,
        `PUT_FROM(${header.id}.ACCOUNT;${header.id}.TITLE) PUT_TO(OWNER;TEXT)`,
      );
      child.scripts[0]!.text = `if(instance.parmMap.get('TEXT')!=='計算後') throw Error('stale header'); instance.returnMap.put('RETURN_CODE','01');`;
    },
  );
  await page.getByRole('button', { name: '候補から行を追加' }).click();
  const dialog = page.getByRole('dialog', { name: '行追加候補' });
  await dialog.getByRole('checkbox').nth(0).check();
  await dialog.getByRole('checkbox').nth(1).check();
  await dialog.getByRole('button', { name: '選択した行を追加' }).click();
  await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('計算後');
  await expect(page.getByLabel('見出し名', { exact: true })).toBeDisabled();
  const called = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().endsWith('/aggregate/add') &&
      response.request().postDataJSON().action === 'call',
  );
  await page.getByRole('button', { name: '外部から行を追加', exact: true }).click();
  expect((await (await called).json()).child.status).toBe('completed');
  await expect(page.getByRole('region', { name: '明細行 2', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'まとめて保存しました' })).toBeVisible();
  expect(
    (await (await page.request.get(base + '/execute/' + model.detail.id + '_CRUD/records')).json())
      .total,
  ).toBe(2);
});

test('RV-R21-02 accepted row versions survive child-wait reload and preserve the first new edit', async ({
  page,
}) => {
  const { model, base } = await setup(page, false, true);
  await page.getByRole('button', { name: '候補から行を追加' }).click();
  const candidates = page.getByRole('dialog', { name: '行追加候補' });
  await candidates.getByRole('checkbox').nth(0).check();
  await candidates.getByRole('button', { name: '選択した行を追加' }).click();
  const label = page
    .getByRole('region', { name: '明細行 1', exact: true })
    .getByLabel('内容', { exact: true });
  const edited = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && response.url().endsWith('/aggregate/row'),
  );
  await label.fill('待機前の編集');
  await edited;
  await page.getByRole('button', { name: '外部から行を追加', exact: true }).click();
  const child = page.getByRole('dialog', { name: '外部追加の確認' });
  await expect(child).toBeVisible();
  const held = await (
    await page.request.post(base + '/execute/' + model.edit.id + '/aggregate', {
      data: model.key,
      headers: { 'x-xtea-restore': '1' },
    })
  ).json();
  expect(held.rowAddition.added[0].version).toBeGreaterThan(0);
  page.once('dialog', (dialog) => dialog.accept());
  await page.reload();
  await expect(child).toBeVisible();
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(child).toHaveCount(0);
  const preview = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && response.url().endsWith('/aggregate/row'),
  );
  await label.fill('復元後の最初の編集');
  const response = await preview;
  expect(response.request().postDataJSON().version).toBeGreaterThan(
    held.rowAddition.added[0].version,
  );
  await expect(label).toHaveValue('復元後の最初の編集');
  await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'まとめて保存しました' })).toBeVisible();
  const saved = await (
    await page.request.get(base + '/execute/' + model.detail.id + '_CRUD/records')
  ).json();
  expect(saved.records[0].values[model.detail.id + '.LABEL']).toBe('復元後の最初の編集');
});

for (const scenario of ['deleted row', 'deleted row error', 'newer header preview'] as const)
  test(`RV-R21-06 ${scenario} ignores a delayed reply and preserves final saved input`, async ({
    page,
  }) => {
    const { model, base } = await setup(page, false, false, undefined, ({ detail }) => {
      if (scenario !== 'deleted row error') return;
      detail.scripts.push({
        id: 'reject-late-preview',
        name: '',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `if(${detail.id}_LABEL.value==='遅延する行の編集') throw Error('遅延した行エラー');`,
      });
    });
    await page.getByRole('button', { name: '候補から行を追加' }).click();
    const candidates = page.getByRole('dialog', { name: '行追加候補' });
    await candidates.getByRole('checkbox').nth(0).check();
    await candidates.getByRole('button', { name: '選択した行を追加' }).click();
    const row = page.getByRole('region', { name: '明細行 1', exact: true });
    const delayed = await delayNextRowPreview(page);
    try {
      await row.getByLabel('内容', { exact: true }).fill('遅延する行の編集');
      const original = await delayed.response;
      if (scenario === 'deleted row error') {
        expect(original.ok()).toBe(false);
        expect((await original.json()).error).toContain('遅延した行エラー');
      } else {
        expect(original.ok()).toBe(true);
        expect((await original.json()).headerOffer.values[model.header.id + '.TITLE']).toBe(
          '元の見出し',
        );
      }
      if (scenario !== 'newer header preview') {
        await row.getByRole('button', { name: '行を削除', exact: true }).click();
        await expect(row).toHaveCount(0);
      }
      const newTitle = '遅延返信より新しい入力';
      const newer =
        scenario === 'newer header preview'
          ? page.waitForResponse(
              (response) =>
                response.url().endsWith('/aggregate/row') &&
                response.request().postDataJSON().header.TITLE === newTitle,
            )
          : undefined;
      await page.getByLabel('見出し名', { exact: true }).fill(newTitle);
      if (newer) {
        expect((await newer).ok()).toBe(true);
        await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue(newTitle);
      }
      const replied = page.waitForResponse(
        (response) =>
          response.url().endsWith('/aggregate/row') &&
          response.request().postDataJSON().header.TITLE === '元の見出し',
      );
      delayed.release();
      await replied;
      // Enabled save means all preview UI continuations have finished, not just HTTP arrival.
      await expect(page.getByRole('button', { name: 'まとめて保存', exact: true })).toBeEnabled();
      await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue(newTitle);
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(row).toHaveCount(scenario === 'newer header preview' ? 1 : 0);
      await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
      await expect(
        page.getByRole('status').filter({ hasText: 'まとめて保存しました' }),
      ).toBeVisible();
      const savedHeader = await (
        await page.request.get(base + '/execute/' + model.header.id + '_CRUD/records')
      ).json();
      expect(savedHeader.records[0].values[model.header.id + '.TITLE']).toBe(newTitle);
      const savedRows = await (
        await page.request.get(base + '/execute/' + model.detail.id + '_CRUD/records')
      ).json();
      expect(savedRows.total).toBe(scenario === 'newer header preview' ? 1 : 0);
      if (scenario === 'newer header preview')
        expect(savedRows.records[0].values[model.detail.id + '.LABEL']).toBe('遅延する行の編集');
    } finally {
      delayed.release();
    }
  });

test('external child failure and malformed mapped replies show useful errors without replacing edits', async ({
  page,
}) => {
  for (const failure of [true, false]) {
    const { base, model } = await setup(
      page,
      false,
      false,
      failure
        ? `throw Error('外部処理の失敗');`
        : `instance.returnMap.put('RETURN_CODE','00'); instance.returnMap.put('ITEM','X;Y'); instance.returnMap.put('VERSION','1;2;3'); instance.returnMap.put('LABEL','wrong');`,
    );
    await page.getByLabel('見出し名', { exact: true }).fill('失敗しても保持');
    await page.getByRole('button', { name: '外部から行を追加', exact: true }).click();
    if (failure) {
      const dialog = page.getByRole('dialog', { name: '外部候補' });
      await expect(dialog.getByRole('alert')).toContainText('外部処理の失敗');
      await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
      await expect(dialog).toHaveCount(0);
    } else await expect(page.getByRole('alert')).toContainText('返信行数');
    await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('失敗しても保持');
    await expect(page.getByLabel('見出し名', { exact: true })).toBeEnabled();
    await expect(page.getByRole('region', { name: '明細行 1', exact: true })).toHaveCount(0);
    expect(
      (
        await (
          await page.request.get(base + '/execute/' + model.detail.id + '_CRUD/records')
        ).json()
      ).total,
    ).toBe(0);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '最新版を読み込む', exact: true }).click();
    await expect(page.getByLabel('見出し名', { exact: true })).toHaveValue('元の見出し');
  }
});
