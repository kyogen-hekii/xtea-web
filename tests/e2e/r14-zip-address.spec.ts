import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import type { ApplicationDefinition } from '@xtea/model';
import { zipAddressFixture } from '../fixtures/r14-zip-address';
import { recordSeedHeaders } from './support/record-seed';
import { pressKey, reloadSettled, settled, startAndSettle } from './support/settle';

for (const imported of [false, true]) {
  test(`R14 ${imported ? 'imported' : 'Web'} ZIPADRS action visibly refuses unapproved provider/proxy and retains tab/draft/protections`, async ({
    page,
  }) => {
    const f = zipAddressFixture(imported ? 'NativePostal' : 'WebPostal');
    let definition: ApplicationDefinition = f.definition;
    if (imported) {
      const { bundle, sources } = importLegacyFiles({
        name: 'Postal',
        files: [
          {
            name: 'postal.xeaf',
            base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
          },
        ],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
      );
    }
    const document = definition.documents[0]!;
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Postal controls' } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 1, documentId: document.id },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/execute/' + f.form.id + '/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: {
              ID: 'A',
              TITLE: 'before',
              ZIP: '123-4567',
              ADDRESS: 'before address',
              READONLY: 'locked',
              DISABLED: 'disabled',
            },
          },
        })
      ).ok(),
    ).toBe(true);
    // No destination is granted: the real server denies before any external I/O.
    await page.goto('/#/projects/' + project.id + '/run');
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    const dialog = page.getByRole('dialog', { name: f.form.name, exact: true });
    const lookup = dialog.getByRole('button', { name: '住所を郵便番号から検索', exact: true });
    await expect(lookup).toBeEnabled();
    await expect(
      dialog.getByRole('button', { name: 'READONLYを郵便番号から検索', exact: true }),
    ).toBeDisabled();
    await expect(
      dialog.getByRole('button', { name: 'DISABLEDを郵便番号から検索', exact: true }),
    ).toBeDisabled();
    await dialog.getByLabel('件名', { exact: true }).fill('draft');
    await pressKey(lookup, 'Shift+Enter');
    const feedback = page.getByRole('region', { name: '外部処理の通知とファイル' });
    await expect(feedback).toContainText('HTTP destination is not allowlisted');
    await expect(feedback).toContainText('Webでは設定を自動変更しません');
    await expect(dialog.getByLabel('住所', { exact: true })).toHaveValue('before address');
    await reloadSettled(page);
    await expect(dialog.getByLabel('件名', { exact: true })).toHaveValue('draft');
    await expect(dialog.getByRole('tab', { name: '住所タブ' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await dialog.getByLabel('郵便番号', { exact: true }).fill('');
    await lookup.click();
    await settled(page);
    await expect(feedback.getByRole('listitem')).toHaveCount(1); // empty predecessor makes no lookup
    await dialog.getByLabel('件名', { exact: true }).fill('reject');
    await dialog.getByRole('button', { name: '保存する', exact: true }).click();
    await expect(
      dialog.getByRole('alert').filter({ hasText: 'retry postal' }).first(),
    ).toBeVisible();
    await reloadSettled(page);
    await dialog.getByLabel('件名', { exact: true }).fill('accepted');
    await dialog.getByRole('button', { name: '入力を確認', exact: true }).click();
    await expect(dialog.getByRole('status').filter({ hasText: 'まだ保存' })).toBeVisible();
    await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    document.attributes.ProxyIP = '127.0.0.1';
    document.attributes.ProxyPort = '8080';
    expect(
      (await page.request.put(base + '/application', { data: { revision: 1, definition } })).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 2, documentId: document.id },
        })
      ).ok(),
    ).toBe(true);
    await reloadSettled(page);
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    await lookup.click();
    await expect(feedback).toContainText('設定されたProxyには未対応');
    await expect(feedback).toContainText('のWEBサービスを利用できません');
    await expect(dialog.getByLabel('住所', { exact: true })).toHaveValue('before address');
    await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  });
}
