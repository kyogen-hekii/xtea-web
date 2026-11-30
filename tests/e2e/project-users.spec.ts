import { expect, test } from './support/owner-test';
import { executionFixture } from '../fixtures/execution';
import { reloadSettled } from './support/settle';

test('owner can suspend and resume project user login from the administration panel', async ({
  page,
}) => {
  const created = await page.request.post('/api/projects', { data: { name: 'Login policy' } });
  expect(created.ok()).toBe(true);
  const project = (await created.json()).project.id as string;
  await page.goto('/#/projects/' + project);
  const users = page.getByRole('region', { name: 'プロジェクト利用者' });
  await users.getByRole('button', { name: '利用者を管理' }).click();
  const policy = users.getByRole('region', { name: '利用者ログイン制御' });
  await policy.getByRole('button', { name: '利用者ログインを停止', exact: true }).click();
  await expect(policy).toContainText('状態: 停止中');
  await expect(
    policy.getByRole('button', { name: '利用者ログインの停止を解除', exact: true }),
  ).toBeFocused();
  await reloadSettled(page);
  await users.getByRole('button', { name: '利用者を管理' }).click();
  await expect(policy).toContainText('状態: 停止中');
  await policy.getByRole('button', { name: '利用者ログインの停止を解除', exact: true }).click();
  await expect(policy).toContainText('状態: 停止なし');
});

test('owner manages project users and disabled users cannot authenticate', async ({
  page,
  browser,
  baseURL,
}) => {
  const created = await page.request.post('/api/projects', {
    data: { name: 'User administration' },
  });
  expect(created.status()).toBe(201);
  const project = (await created.json()).project.id as string;
  await page.goto('/#/projects/' + project);
  const section = page.getByRole('region', { name: 'プロジェクト利用者' });
  await expect(section).toContainText('利用者は許可されたメニューを実行できます');
  await section.getByRole('button', { name: '利用者を管理' }).click();
  const form = section.getByRole('form', { name: '利用者の設定' });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    expect(await section.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    const checkbox = (await form.getByLabel('有効', { exact: true }).boundingBox())!;
    expect(checkbox.width).toBeLessThan(40);
  }
  await form.getByLabel('利用者ID').fill('alice');
  await form.getByLabel('氏名').fill('Alice');
  await form.getByLabel('社員番号').fill('E100');
  await form.getByLabel('メールアドレス').fill('alice@example.test');
  await form.getByLabel('有効開始（UTC）').fill('2020-01-01T00:00');
  await form.getByLabel('メニュー権限（ALL またはIDをカンマ区切り）').fill('MAIN, SECOND');
  await form.getByLabel('パスワード', { exact: true }).fill('private password');
  await form.getByLabel('パスワード（確認）').fill('private password');
  await form.getByRole('button', { name: '利用者を追加' }).click();
  await expect(section.getByRole('status')).toHaveText('利用者を保存しました。');
  const row = section.getByRole('listitem').filter({ hasText: 'alice — Alice' });
  await expect(row).toContainText('有効');
  await row.getByRole('button', { name: '編集' }).click();
  await form.getByLabel('氏名').fill('Updated');
  await form.getByLabel('有効', { exact: true }).uncheck();
  await form.getByRole('button', { name: '変更を保存' }).click();
  await expect(section.getByRole('status')).toHaveText('利用者を保存しました。');
  const updated = section.getByRole('listitem').filter({ hasText: 'alice — Updated' });
  await expect(updated).toContainText('無効');
  await updated.getByRole('button', { name: '編集' }).click();
  const reset = section.getByRole('form', { name: 'パスワード再設定' });
  await reset.getByLabel('新しいパスワード', { exact: true }).fill('1234');
  await reset.getByLabel('新しいパスワード（確認）').fill('1234');
  await reset.getByRole('button', { name: 'パスワードを再設定' }).click();
  await expect(section.getByRole('alert')).toContainText('入力内容を確認');
  expect(
    (await (await page.request.get(`/api/projects/${project}/users`)).json()).users[0].revision,
  ).toBe(2);
  await reset.getByLabel('新しいパスワード', { exact: true }).fill('replacement password');
  await reset.getByLabel('新しいパスワード（確認）').fill('replacement password');
  await reset.getByRole('button', { name: 'パスワードを再設定' }).click();
  await expect(section.getByRole('status')).toHaveText('パスワードを再設定しました。');
  await reloadSettled(page);
  await section.getByRole('button', { name: '利用者を管理' }).click();
  await expect(section.getByRole('listitem').filter({ hasText: 'alice — Updated' })).toContainText(
    '無効',
  );
  const response = await page.request.get(`/api/projects/${project}/users`);
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.users).toMatchObject([
    { id: 'alice', name: 'Updated', enabled: false, revision: 3, menuGrant: 'MAIN, SECOND' },
  ]);
  expect(JSON.stringify(body)).not.toMatch(
    /private password|replacement password|salt|verifier|algorithm/,
  );
  await section
    .getByRole('listitem')
    .filter({ hasText: 'alice — Updated' })
    .getByRole('button', { name: '編集' })
    .click();
  await form.getByLabel('氏名').fill('Unsaved');
  expect(
    (
      await page.request.put(`/api/projects/${project}/users`, {
        data: { ...body.users[0], name: 'Other tab' },
      })
    ).status(),
  ).toBe(200);
  await form.getByRole('button', { name: '変更を保存' }).click();
  await expect(section.getByRole('alert')).toContainText('別の画面で変更');
  await expect(form.getByLabel('氏名')).toHaveValue('Unsaved');
  await section.getByRole('button', { name: '一覧を更新' }).click();
  await expect(
    section.getByRole('listitem').filter({ hasText: 'alice — Other tab' }),
  ).toBeVisible();
  const anonymous = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    baseURL,
  });
  try {
    expect((await anonymous.request.get(`/api/projects/${project}/users`)).status()).toBe(401);
    expect(
      (
        await anonymous.request.post('/api/auth/runtime/login', {
          data: { id: 'alice', password: 'replacement password', project },
        })
      ).status(),
    ).toBe(401);
    expect((await anonymous.request.get(`/api/projects/${project}/execute`)).status()).toBe(401);
  } finally {
    await anonymous.close();
  }
});

test('RV-S12-CP2A-01 project switching discards another project’s selected user, draft, revision and passwords', async ({
  page,
  browser,
  baseURL,
}) => {
  const fixture = executionFixture('UserSwitch');
  const createProject = async (name: string) => {
    const response = await page.request.post('/api/projects', { data: { name } });
    expect(response.status()).toBe(201);
    const id = (await response.json()).project.id as string;
    expect(
      (
        await page.request.put(`/api/projects/${id}/application`, {
          data: { revision: 0, definition: fixture.definition },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await page.request.post(`/api/projects/${id}/application/apply`, {
          data: { revision: 1, documentId: fixture.document.id },
        })
      ).status(),
    ).toBe(200);
    return id;
  };
  const a = await createProject('Users project A');
  const b = await createProject('Users project B');
  const path = (id: string) => `/api/projects/${id}/users`;
  const profile = {
    id: 'shared',
    name: 'Alice A',
    employeeNumber: 'A-1',
    email: 'a@example.test',
    validFrom: '2020-01-01T00:00:00.000Z',
    validUntil: null,
    enabled: true,
    menuGrant: 'MAIN',
  };
  for (const [id, input, password] of [
    [a, profile, 'A original password'],
    [
      b,
      { ...profile, name: 'Bob B', employeeNumber: 'B-1', email: 'b@example.test' },
      'B original password',
    ],
  ] as const)
    expect(
      (
        await page.request.post(path(id), { data: { ...input, password, confirmation: password } })
      ).status(),
    ).toBe(201);
  for (let revision = 1; revision <= 2; revision++)
    expect((await page.request.put(path(a), { data: { ...profile, revision } })).status()).toBe(
      200,
    );
  const beforeA = await (await page.request.get(path(a))).json();
  expect(beforeA.users).toMatchObject([{ id: 'shared', name: 'Alice A', revision: 3 }]);
  const anonymous = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { Origin: baseURL! },
  });
  const login = (project: string, password: string) =>
    anonymous.request.post('/api/auth/runtime/login', {
      data: { project, id: 'shared', password },
    });
  try {
    expect((await login(a, 'A original password')).status()).toBe(200);
    await page.goto('/#/projects/' + a);
    const section = page.getByRole('region', { name: 'プロジェクト利用者' });
    await section.getByRole('button', { name: '利用者を管理' }).click();
    const form = section.getByRole('form', { name: '利用者の設定' });
    await section
      .getByRole('listitem')
      .filter({ hasText: 'shared — Alice A' })
      .getByRole('button', { name: '編集' })
      .click();
    await form.getByLabel('氏名').fill('Unsaved A draft');
    const reset = section.getByRole('form', { name: 'パスワード再設定' });
    await reset.getByLabel('新しいパスワード', { exact: true }).fill('A unsaved password');
    await reset.getByLabel('新しいパスワード（確認）').fill('A unsaved password');
    await page.evaluate(() => {
      (window as Window & { switchMarker?: string }).switchMarker = 'same-page';
    });
    await page.evaluate((project) => {
      location.hash = '/projects/' + project;
    }, b);
    await expect(page.getByRole('heading', { name: 'Users project B', exact: true })).toBeVisible();
    expect(
      await page.evaluate(() => (window as Window & { switchMarker?: string }).switchMarker),
    ).toBe('same-page');
    await expect(section.getByRole('button', { name: '利用者を管理' })).toBeVisible();
    await expect(section).not.toContainText('Alice A');
    await expect(section.getByRole('form', { name: 'パスワード再設定' })).toHaveCount(0);
    await section.getByRole('button', { name: '利用者を管理' }).click();
    await expect(section.getByRole('listitem')).toHaveCount(1);
    await expect(section.getByRole('listitem')).toContainText('shared — Bob B');
    await expect(section).not.toContainText('Alice A');
    await expect(section.getByRole('heading', { name: '新規利用者' })).toBeVisible();
    await expect(form.getByLabel('利用者ID')).toHaveValue('');
    await expect(form.getByLabel('利用者ID')).toBeEnabled();
    await expect(form.getByLabel('氏名')).toHaveValue('');
    await expect(form.getByLabel('パスワード', { exact: true })).toHaveValue('');
    await expect(form.getByLabel('パスワード（確認）')).toHaveValue('');
    await expect(section.getByRole('form', { name: 'パスワード再設定' })).toHaveCount(0);
    await section
      .getByRole('listitem')
      .filter({ hasText: 'shared — Bob B' })
      .getByRole('button', { name: '編集' })
      .click();
    await expect(form.getByLabel('氏名')).toHaveValue('Bob B');
    await expect(reset.getByLabel('新しいパスワード', { exact: true })).toHaveValue('');
    await expect(reset.getByLabel('新しいパスワード（確認）')).toHaveValue('');
    await form.getByLabel('氏名').fill('Edited B');
    const editRequest = page.waitForRequest(
      (request) => request.url().endsWith(path(b)) && request.method() === 'PUT',
    );
    await form.getByRole('button', { name: '変更を保存' }).click();
    expect((await editRequest).postDataJSON()).toMatchObject({
      id: 'shared',
      name: 'Edited B',
      revision: 1,
    });
    await expect(section.getByRole('status')).toHaveText('利用者を保存しました。');
    await section
      .getByRole('listitem')
      .filter({ hasText: 'shared — Edited B' })
      .getByRole('button', { name: '編集' })
      .click();
    await reset.getByLabel('新しいパスワード', { exact: true }).fill('B new password');
    await reset.getByLabel('新しいパスワード（確認）').fill('B new password');
    const resetRequest = page.waitForRequest(
      (request) => request.url().endsWith(path(b) + '/reset') && request.method() === 'POST',
    );
    await reset.getByRole('button', { name: 'パスワードを再設定' }).click();
    expect((await resetRequest).postDataJSON()).toMatchObject({
      id: 'shared',
      revision: 2,
      password: 'B new password',
    });
    await expect(section.getByRole('status')).toHaveText('パスワードを再設定しました。');
    expect(await (await page.request.get(path(a))).json()).toEqual(beforeA);
    expect((await login(a, 'A original password')).status()).toBe(200);
    expect((await login(a, 'A unsaved password')).status()).toBe(401);
    expect((await login(b, 'B original password')).status()).toBe(401);
    expect((await login(b, 'B new password')).status()).toBe(200);
  } finally {
    await anonymous.close();
  }
});
