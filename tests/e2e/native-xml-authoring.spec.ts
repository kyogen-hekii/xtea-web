import { readFile } from 'node:fs/promises';
import { expect, test } from './support/owner-test';
import { reloadSettled } from './support/settle';

test('runtime function Remarks are edited in the shared draft and survive native download and reimport', async ({
  page,
}) => {
  const original = Buffer.from(
    '<System Name="Authoring"><Subsystem ID="S"/><Function ID="RUN" Name="Run" Type="XF000" SubsystemID="S" Script="// body" Remarks="First#EOL#Second"><Future Vendor="kept"/></Function></System>',
  );
  const created = await page.request.post('/api/imports', {
    data: {
      name: 'Runtime authoring',
      files: [{ name: 'runtime.xeaf', base64: original.toString('base64') }],
    },
  });
  expect(created.ok()).toBe(true);
  const { project } = await created.json();
  const base = `/api/projects/${project.id}`;
  await page.goto(`/#/projects/${project.id}/editor`);
  const open = () =>
    page
      .locator('.function-browser')
      .getByRole('button', { name: /Run.*RUN/ })
      .click();
  const remarks = page.getByRole('textbox', { name: '機能の備考（Remarks）', exact: true });
  await open();
  await expect(remarks).toHaveValue('First\nSecond');
  await remarks.fill('Edited\n日本語');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
  await reloadSettled(page);
  await open();
  await expect(remarks).toHaveValue('Edited\n日本語');
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '保存版を旧形式でダウンロード', exact: true }).click();
  const edited = await readFile((await (await downloaded).path())!);
  expect(edited.toString()).toContain('Remarks="Edited#EOL#日本語"');
  expect(edited.toString()).toContain('<Future Vendor="kept"');
  const reimported = await page.request.post('/api/imports', {
    data: {
      name: 'Reimported authoring',
      files: [{ name: 'round.xeaf', base64: edited.toString('base64') }],
    },
  });
  expect(reimported.ok()).toBe(true);
  const revision = await (await page.request.get(`${base}/application`)).json();
  const source = await page.request.get(
    `${base}/legacy/${revision.definition.documents[0].id}/original`,
  );
  expect(await source.body()).toEqual(original);
  const appearance = (await reimported.json()).project;
  await page.goto(`/#/projects/${appearance.id}/editor`);
  await open();
  await expect(remarks).toHaveValue('Edited\n日本語');
});

test('Modeler can author a diagram description on a new native subsystem without JSON', async ({
  page,
}) => {
  const created = await page.request.post('/api/imports', {
    data: {
      name: 'Subsystem authoring',
      files: [
        {
          name: 'blank.xead',
          base64: Buffer.from('<System Name="Empty model"/>').toString('base64'),
        },
      ],
    },
  });
  expect(created.ok()).toBe(true);
  const { project } = await created.json();
  await page.goto(`/#/projects/${project.id}/modeler`);
  const panel = page.getByRole('region', { name: 'アプリケーション構成', exact: true });
  const openPanel = () =>
    page.getByRole('button', { name: 'アプリケーション構成', exact: true }).click();
  await openPanel();
  await panel.getByRole('button', { name: 'サブシステムを追加', exact: true }).click();
  await page.getByLabel('サブシステムID', { exact: true }).fill('1');
  await page.getByLabel('サブシステム名', { exact: true }).fill('Inventory');
  const description = page.getByRole('textbox', { name: 'データモデルの説明', exact: true });
  await description.fill('Invalid #EOL# literal');
  await page.getByRole('button', { name: 'サブシステムを確定', exact: true }).click();
  await expect(panel.getByRole('alert')).toContainText('#EOL#');
  await expect(description).toHaveValue('Invalid #EOL# literal');
  await description.fill('Purpose\n図の説明');
  await page.getByRole('button', { name: 'サブシステムを確定', exact: true }).click();
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
  await reloadSettled(page);
  await openPanel();
  await panel.getByRole('button', { name: '1', exact: true }).click();
  await expect(description).toHaveValue('Purpose\n図の説明');
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: '保存版を旧形式でダウンロード', exact: true }).click();
  expect(await readFile((await (await downloaded).path())!, 'utf8')).toContain(
    'DatamodelDescriptions="Purpose#EOL#図の説明"',
  );
});
