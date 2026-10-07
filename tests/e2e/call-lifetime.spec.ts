import { test, expect, type Page } from '@playwright/test';
import { callLifetimeFixture } from '../fixtures/call-lifetime';

async function setup(
  page: Page,
  prefix: string,
  configure?: (fixture: ReturnType<typeof callLifetimeFixture>) => void,
) {
  const f = callLifetimeFixture(prefix);
  configure?.(f);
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
  expect(
    (
      await page.request.post(base + '/execute/' + f.form.id + '/records', {
        data: { definitionRevision: 1, values: { ID: 'A', LABEL: '保存前' } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  const open = async () => {
    await page.getByRole('button', { name: '編集', exact: true }).click();
    await expect(
      page.getByRole('dialog', { name: f.form.name + 'を編集', exact: true }),
    ).toBeVisible();
  };
  const rows = async () => {
    const data = await (
      await page.request.get(base + '/execute/' + f.child.id + '/records')
    ).json();
    return data.records.map((row: { key: { ID: string } }) => row.key.ID).sort();
  };
  return { f, base, open, rows };
}

test('ordinary record button CALL suspends input and grandchild, reloads, and retains draft, mode and VM without replay', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { f, open, rows } = await setup(page, 'BrowserLifetime');
  const statelessWrites: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() !== 'GET' &&
      /\/execute\/[^/]+\/records$/.test(new URL(request.url()).pathname)
    )
      statelessWrites.push(request.url());
  });
  await open();
  const parent = page.getByRole('dialog', { name: new RegExp('^' + f.form.name + '(?:を編集)?$') });
  await parent.getByLabel('件名', { exact: true }).fill('unsaved draft');
  await parent.getByRole('button', { name: '呼出 normal', exact: true }).click();
  const input = page.getByRole('dialog', { name: '保持中の入力', exact: true });
  await expect(input.getByLabel('子の回答', { exact: true })).toHaveAttribute('maxlength', '40');
  await input.getByLabel('子の回答', { exact: true }).fill('browser answer');
  await expect(input.getByLabel('子の回答', { exact: true })).toHaveValue('browser answer');
  await input.getByRole('button', { name: '確定', exact: true }).click();
  const child = page.getByRole('dialog', { name: f.child.name, exact: true });
  await expect(child).toBeVisible();
  await page.reload();
  await expect(child.getByLabel('番号', { exact: true })).toBeEnabled();
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(parent.getByLabel('件名', { exact: true })).toHaveValue('unsaved draft');
  await expect(parent).toContainText('browser answer / retained');
  await parent.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(parent.getByLabel('呼出の状態', { exact: true })).toHaveValue('checks:2');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await parent.getByRole('button', { name: '閉じる', exact: true }).last().click();
  await expect(parent).toBeHidden();
  expect(await rows()).toEqual([]);
  expect(statelessWrites).toEqual([]);
  expect(errors).toEqual([]);
});

test('ordinary child save and explicit commit survive parent cancel; 99 and exceptions discard only uncommitted work', async ({
  page,
}) => {
  const { f, base, open, rows } = await setup(page, 'BrowserDurability');
  const parent = page.getByRole('dialog', { name: new RegExp('^' + f.form.name + '(?:を編集)?$') });
  await open();
  await parent.getByRole('button', { name: '呼出 normal', exact: true }).click();
  const input = page.getByRole('dialog', { name: '保持中の入力', exact: true });
  await input.getByLabel('子の回答', { exact: true }).fill('committed');
  await input.getByRole('button', { name: '確定', exact: true }).click();
  const child = page.getByRole('dialog', { name: f.child.name, exact: true });
  await child.getByLabel('番号', { exact: true }).fill('durable-child');
  await child.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(parent).toContainText('committed / retained');
  await parent.getByRole('button', { name: '閉じる', exact: true }).last().click();
  await expect(parent).toBeHidden();
  expect(await rows()).toEqual(['before-normal', 'durable-child']);
  for (const scenario of ['99', 'error', 'committed-error']) {
    await open();
    await parent.getByRole('button', { name: '呼出 ' + scenario, exact: true }).click();
    await expect(parent).toContainText(scenario === '99' ? '99' : 'child failure');
    await parent.getByRole('button', { name: '閉じる', exact: true }).last().click();
    await expect(parent).toBeHidden();
  }
  expect(await rows()).toEqual(['before-committed-error', 'before-normal', 'durable-child']);
  const records = await (
    await page.request.get(base + '/execute/' + f.form.id + '/records')
  ).json();
  expect(records.records[0].values[f.table.id + '.LABEL']).toBe('保存前');
});

for (const code of ['00', '20', '30']) {
  test(`RV-01: ordinary XF200 MENU/${code} preserves CALL code and finishes any routed reread first`, async ({
    page,
  }) => {
    const { f, open } = await setup(page, 'BrowserRoute' + code, (f) => {
      f.form.scripts.push(
        f.script(
          'AR',
          'BR()',
          `
        var count=(instance.getVariant('reads')||0)+1; instance.setVariant('reads',count);
        if(count===2) {
          if(instance.returnMap.get('RETURN_CODE')!=='${code}') throw new Error('reread before code copy');
          var input=session.getInputDialog(); input.request('MENU before returning');
        }
      `,
        ),
      );
      f.controller.scripts[0]!.text = `instance.returnMap.put('RETURN_TO','MENU'); instance.returnMap.put('RETURN_CODE','${code}');`;
    });
    await open();
    const reply = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        /\/runs\/[^/]+\/reply$/.test(new URL(response.url()).pathname),
    );
    await page
      .getByRole('dialog', { name: f.form.name + 'を編集', exact: true })
      .getByRole('button', { name: '呼出 normal', exact: true })
      .click();
    let result = await (await reply).json();
    if (code === '20') {
      expect(result.pending?.dialog.kind).toBe('input');
      const reread = page.getByRole('dialog', { name: 'MENU before returning', exact: true });
      const completed = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          /\/runs\/[^/]+\/reply$/.test(new URL(response.url()).pathname),
      );
      await reread.getByRole('button', { name: '確定', exact: true }).click();
      result = await (await completed).json();
    }
    expect(result.status, result.error).toBe('completed');
    expect(result.result).toMatchObject({ RETURN_TO: 'MENU', RETURN_CODE: code });
    await expect(page.getByRole('status')).toContainText(
      code === '00'
        ? '処理は正常に完了しました。'
        : code === '20'
          ? 'データは正常に更新されました。'
          : 'データは正常に削除されました。',
    );
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
}

test('ordinary XF100 read rules use the same retained stack, with input/child recovery and page recovery', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { f, rows } = await setup(page, 'BrowserListLifetime');
  await page.getByRole('button', { name: new RegExp(f.list.name) }).click();
  const input = page.getByRole('dialog', { name: '一覧の読取中', exact: true });
  await expect(input).toBeVisible();
  await page.reload();
  await expect(input.getByLabel('一覧の回答', { exact: true })).toBeEnabled();
  await input.getByRole('button', { name: '確定', exact: true }).click();
  const child = page.getByRole('dialog', { name: f.child.name, exact: true });
  await expect(child).toBeVisible();
  await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
  const list = page.getByRole('dialog', { name: f.list.name, exact: true });
  await expect(list).toContainText('resumed once');
  await page.reload();
  await expect(list).toContainText('resumed once');
  await list.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(list).toBeHidden();
  expect(await rows()).toEqual([]);
  expect(errors).toEqual([]);
});
