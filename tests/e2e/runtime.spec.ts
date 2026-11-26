import { expect, test } from './support/runtime-test';
import { dataFixture, definitionInput, encodeData } from '../fixtures/legacy/data';
import { recordSeedHeaders } from './support/record-seed';
import { startAndSettle } from './support/settle';

for (const width of [1440, 390])
  test(`imported definitions use generic forms, reference selection, copying, conflict protection and deletion (${width}px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const { project } = await (
      await page.request.post('/api/imports', { data: definitionInput })
    ).json();
    const base = '/api/projects/' + project.id;
    await page.request.post(base + '/legacy-data', { data: encodeData(dataFixture()) });
    const state = await (await page.request.get(base + '/application')).json();
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: 0, definition: state.definition },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 1, documentId: state.definition.documents[0].id },
        })
      ).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/run');
    // The root XF100 is now a retained selection frame; edit through the defined XF200 menu entry.
    await page.getByRole('button', { name: /AF012/ }).click();
    await page.getByRole('button', { name: '新規登録', exact: true }).click();
    await page.getByLabel('部門コード', { exact: true }).fill('WEB');
    await page.getByLabel('部門名', { exact: true }).fill('Web管理部');
    await page.getByRole('button', { name: '選択', exact: true }).click();
    await page.getByLabel('参照先を検索', { exact: true }).fill('テスト');
    await page.getByRole('button', { name: /00001 \/ テスト担当/ }).click();
    await page.getByRole('button', { name: '保存する', exact: true }).click();
    await page.getByRole('button', { name: '再読み込み', exact: true }).click();
    await expect(page.getByRole('cell', { name: 'Web管理部', exact: true })).toBeVisible();
    await page
      .getByRole('row')
      .filter({ hasText: 'Web管理部' })
      .getByRole('button', { name: '複写', exact: true })
      .click();
    await page.getByLabel('部門コード', { exact: true }).fill('COPY');
    await page.getByLabel('部門名', { exact: true }).fill('複写した部門');
    await page.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(page.getByRole('cell', { name: '複写した部門', exact: true })).toBeVisible();
    await page
      .getByRole('row')
      .filter({ hasText: '複写した部門' })
      .getByRole('button', { name: '照会', exact: true })
      .click();
    await page.getByRole('button', { name: '削除', exact: true }).click();
    await page
      .getByRole('dialog', { name: '削除の確認' })
      .getByRole('button', { name: '削除する', exact: true })
      .click();
    await expect(page.getByRole('cell', { name: '複写した部門', exact: true })).toHaveCount(0);
    const before = await (
      await page.request.post(base + '/execute/AF012/record', { data: { CDBUMON: 'WEB' } })
    ).json();
    await page
      .getByRole('row')
      .filter({ hasText: 'Web管理部' })
      .getByRole('button', { name: '編集', exact: true })
      .click();
    await page.getByLabel('部門名', { exact: true }).fill('保持する入力');
    expect(
      (
        await page.request.put(base + '/execute/AF012/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            key: before.key,
            revision: before.revision,
            values: { TXTEKIYO: '別の画面の変更' },
          },
        })
      ).status(),
    ).toBe(409);
    await expect(page.getByLabel('部門名', { exact: true })).toHaveValue('保持する入力');
    await page.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(page.getByRole('cell', { name: '保持する入力', exact: true })).toBeVisible();
    await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
    await page.getByLabel('機能名', { exact: true }).fill('変更した一覧');
    await page
      .getByRole('region', { name: '一覧の表示項目', exact: true })
      .getByLabel('AT010.TXBUMON の見出し', { exact: true })
      .fill('組織名');
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
    // Driver now retains the selected form across editing; choose the active list explicitly.
    await startAndSettle(
      page
        .locator('.runner-layout .function-browser')
        .getByRole('button', { name: /AF010.*XF100/ }),
    );
    const oldList = page.getByRole('dialog', { name: '部門一覧', exact: true });
    await expect(oldList.getByRole('heading', { name: '部門一覧', exact: true })).toBeVisible();
    await oldList.getByRole('button', { name: '閉じて戻る', exact: true }).click();
    if (process.env.XTEA_S12_FORCE_HOST === '1') {
      const cancelled = page.waitForResponse(
        (response) =>
          response.request().method() === 'DELETE' &&
          new RegExp(`^/api/projects/${project.id}/execute/runs/[^/]+$`).test(
            new URL(response.url()).pathname,
          ),
      );
      await page.getByRole('button', { name: '処理を中止', exact: true }).click();
      const state = await cancelled.then((response) => response.json());
      expect(state).toMatchObject({ status: 'cancelled' });
    }
    await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
    await page.getByRole('button', { name: '実行に適用', exact: true }).click();
    await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
    await expect(page.getByRole('heading', { name: '変更した一覧', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    await page
      .getByRole('dialog', { name: '変更した一覧' })
      .getByRole('button', { name: '検索', exact: true })
      .click();
    await expect(page.getByRole('columnheader', { name: '組織名', exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });
