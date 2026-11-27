import { expect, test } from './support/owner-test';
import { reloadSettled } from './support/settle';
import { recordSeedHeaders } from './support/record-seed';

test('an imported malformed native field size can be repaired in the shared model editor without changing its original', async ({
  page,
  browser,
  baseURL,
}) => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><System Name="Size repair" UserTable="Accounts" UserVariantsTable="Categories" VariantsTable="Settings">
    <Table ID="Accounts" Name="利用者">
      <Field ID="IDUSER" Name="利用者ID" Type="VARCHAR" Size="invalid" Future="keep"/>
      ${['TXPASSWORD', 'DTVALID', 'DTEXPIRE', 'TXNAME', 'NREMPLOYEE', 'TXEMAIL', 'TXMENUS'].map((id) => `<Field ID="${id}" Name="${id}" Type="VARCHAR" Size="40"/>`).join('')}
      <Key Type="PK" Fields="IDUSER"/>
    </Table>
    <Table ID="Categories" Name="区分"><Field ID="IDUSERKUBUN" Name="IDUSERKUBUN" Type="VARCHAR" Size="30"/><Key Type="PK" Fields="IDUSERKUBUN"/></Table>
    <Table ID="Settings" Name="設定"><Field ID="IDVARIANT" Name="IDVARIANT" Type="VARCHAR" Size="30"/><Field ID="TXVALUE" Name="TXVALUE" Type="VARCHAR" Size="30"/><Key Type="PK" Fields="IDVARIANT"/></Table>
    <Function ID="CAT" Name="区分編集" Type="XF200" PrimaryTable="Categories"><Field DataSource="Categories.IDUSERKUBUN"/></Function>
    <Function ID="SET" Name="設定編集" Type="XF200" PrimaryTable="Settings"><Field DataSource="Settings.IDVARIANT"/><Field DataSource="Settings.TXVALUE"/></Function>
  </System>`;
  const imported = await page.request.post('/api/imports', {
    data: {
      name: 'Size repair',
      files: [{ name: 'size-repair.xeaf', base64: Buffer.from(xml).toString('base64') }],
    },
  });
  expect(imported.status()).toBe(201);
  const id = (await imported.json()).project.id as string;
  const path = `/api/projects/${id}/application`;
  const before = await (await page.request.get(path)).json();
  const legacy = await (await page.request.get(`/api/projects/${id}/legacy`)).json();
  const originalPath = `/api/projects/${id}/legacy/${legacy.bundle.documents[0].id}/original`;
  expect(await (await page.request.get(originalPath)).body()).toEqual(Buffer.from(xml));
  const original = before.definition.documents[0].sourceTree;
  const beforeField = before.definition.documents[0].tables[0].fields[0];
  expect(beforeField.size).toBe(100);
  expect(beforeField.attributes).toMatchObject({ ID: 'IDUSER', Size: 'invalid', Future: 'keep' });
  expect(
    (
      await page.request.put(path, { data: { revision: 0, definition: before.definition } })
    ).status(),
  ).toBe(200);
  expect(
    (
      await page.request.post(path + '/apply', {
        data: { revision: 1, documentId: before.definition.documents[0].id },
      })
    ).status(),
  ).toBe(200);
  const base = `/api/projects/${id}`;
  for (const [fn, values] of [
    ['CAT', { IDUSERKUBUN: 'KBCALENDAR' }],
    ['SET', { IDVARIANT: 'LOGIN_PERMITTED', TXVALUE: 'T' }],
  ] as const)
    expect(
      (
        await page.request.post(base + `/execute/${fn}/records`, {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        })
      ).status(),
    ).toBe(201);
  expect(
    (
      await page.request.post(base + '/users', {
        data: {
          id: 'alice',
          name: 'Alice',
          employeeNumber: '007',
          email: 'alice@example.test',
          validFrom: '2020-01-01T00:00:00.000Z',
          validUntil: null,
          enabled: true,
          menuGrant: 'ALL',
          password: 'private password',
          confirmation: 'private password',
        },
      })
    ).status(),
  ).toBe(201);
  const anonymous = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { Origin: baseURL! },
  });
  try {
    const login = () =>
      anonymous.request.post('/api/auth/runtime/login', {
        data: { project: id, id: 'alice', password: 'private password' },
      });
    expect((await login()).status()).toBe(401);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#/projects/' + id);
    await page.locator('.table-selector button').filter({ hasText: '利用者' }).click();
    const field = page.locator('.table-editor .field-definition').filter({ hasText: '利用者ID' });
    await field.locator('summary').click();
    const warning = field.getByText(
      '元定義の長さが不正です。正しい長さを入力するか、現在値を確認して確定してください。',
    );
    await expect(warning).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await expect(field.getByLabel('IDUSER の長さ')).toHaveValue('100');
    // Explicit confirmation also works when the correct value equals the import fallback.
    await field.getByRole('button', { name: '現在の長さを確定' }).click();
    await expect(warning).toHaveCount(0);
    const save = async () => {
      const response = page.waitForResponse(
        (result) => result.url().endsWith(path) && result.request().method() === 'PUT',
      );
      await page.getByRole('button', { name: '設計を保存', exact: true }).click();
      expect((await response).status()).toBe(200);
      await expect(
        page.getByRole('status').filter({ hasText: '設計を保存しました' }),
      ).toBeVisible();
    };
    await save();
    const confirmed = await (await page.request.get(path)).json();
    expect(confirmed.definition.documents[0].tables[0].fields[0]).toMatchObject({
      size: 100,
      attributes: { Size: '100' },
    });
    expect((await login()).status()).toBe(401);
    await field.getByLabel('IDUSER の長さ').fill('5');
    await save();
    const saved = await (await page.request.get(path)).json();
    const document = saved.definition.documents[0];
    expect(document.sourceTree).toBe(original);
    expect(document.tables[0].fields[0]).toMatchObject({
      id: 'IDUSER',
      size: 5,
      attributes: { ID: 'IDUSER', Size: '5', Future: 'keep' },
    });
    await reloadSettled(page);
    await page.locator('.table-selector button').filter({ hasText: '利用者' }).click();
    await field.locator('summary').click();
    await expect(field.getByLabel('IDUSER の長さ')).toHaveValue('5');
    await expect(warning).toHaveCount(0);
    expect((await login()).status()).toBe(401); // Saving a draft alone does not change login policy.
    expect(
      (
        await page.request.post(path + '/apply', {
          data: { revision: saved.revision, documentId: document.id },
        })
      ).status(),
    ).toBe(200);
    expect((await login()).status()).toBe(200);
    expect(await (await page.request.get(originalPath)).body()).toEqual(Buffer.from(xml));
    expect((await anonymous.request.get(originalPath)).status()).toBe(403);
    expect((await anonymous.request.get(base + '/execute')).status()).toBe(403);
  } finally {
    await anonymous.close();
  }
});
