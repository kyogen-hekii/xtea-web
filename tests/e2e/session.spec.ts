import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { sessionFixture } from '../fixtures/session';
import { reloadSettled, startAndSettle } from './support/settle';

test('session startup supplies the displayed date filter and ending a session restarts its attributes', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'セッションの予定帳' } })
  ).json();
  const base = '/api/projects/' + project.id;
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: sessionFixture() },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: 'AGENDA' },
  });
  for (const [ID, DAY, NOTE] of [
    ['1', '2028-02-28', '初期条件より前'],
    ['2', '2028-02-29', 'うるう日の予定'],
  ]) {
    const response = await page.request.post(base + '/execute/AGENDA_EDIT/records', {
      headers: recordSeedHeaders(),
      data: { definitionRevision: 1, values: { ID, DAY, NOTE } },
    });
    expect(response.ok()).toBe(true);
  }
  const first = (await (await page.request.get(base + '/execute')).json()).session;
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const filter = page.getByRole('textbox', { name: '検索条件 開始日' });
  await expect(filter).toHaveValue('2028-02-29');
  await page.getByRole('button', { name: '検索', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'うるう日の予定', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: '初期条件より前', exact: true })).toHaveCount(0);
  await filter.fill('2028-02-28');
  await expect(page.getByRole('cell', { name: '初期条件より前', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '初期条件に戻す' }).click();
  await expect(filter).toHaveValue('2028-02-29');
  await page.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'セッションを終了', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'セッションを終了しました' })).toBeVisible();
  await page.getByRole('button', { name: 'アプリを開く', exact: true }).click();
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  await expect(filter).toHaveValue('2028-02-29');
  const restarted = (await (await page.request.get(base + '/execute')).json()).session;
  expect(restarted.id).not.toBe(first.id);
  expect(restarted.attributes.Starts).toBe('1');
});

test('ending a session reports a closing script error and can still open a fresh session', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', {
      data: { name: 'Session ending report' },
    })
  ).json();
  const base = '/api/projects/' + project.id;
  const definition = sessionFixture('ENDING');
  definition.documents[0]!.scripts[0]!.text = `
    if (session.status === 'END') throw Error('private closing error');
    session.setAttribute('Starts','1');
  `;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: 'ENDING' },
      })
    ).ok(),
  ).toBe(true);
  const before = (await (await page.request.get(base + '/execute')).json()).session.id;
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: 'セッションを終了', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'セッションを終了しました' })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('終了スクリプトまたは後処理に失敗');
  await expect(page.getByText('private closing error')).toHaveCount(0);
  await page.getByRole('button', { name: 'アプリを開く', exact: true }).click();
  await expect(page.getByRole('button', { name: 'セッションを終了', exact: true })).toBeVisible();
  const after = (await (await page.request.get(base + '/execute')).json()).session;
  expect(after.id).not.toBe(before);
  expect(after.attributes.Starts).toBe('1');
});

test('reloading the Driver page preserves a tab Session while navigation sends a release notice', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Tab release' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: sessionFixture() },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: 'AGENDA' },
      })
    ).ok(),
  ).toBe(true);
  // Chromium may detach the old page before Playwright can see its keepalive
  // response. Record the actual outgoing notice across the document boundary.
  const releaseKey = 'observed-release-notice';
  await page.addInitScript(
    ({ path, key }) => {
      const fetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        if (input === path) {
          const headers = new Headers(init?.headers);
          sessionStorage.setItem(
            key,
            JSON.stringify({
              method: init?.method,
              keepalive: init?.keepalive,
              tab: headers.get('x-xtea-tab'),
              page: headers.get('x-xtea-tab-page'),
            }),
          );
        }
        return fetch(input, init);
      };
    },
    { path: base + '/execute/session/tab-release', key: releaseKey },
  );
  const readSession = () =>
    page.waitForResponse((r) => new URL(r.url()).pathname === base + '/execute' && r.ok());
  const first = readSession();
  await page.goto('/#/projects/' + project.id + '/run');
  const opened = await first;
  const initial = (await opened.json()).session.id;
  const headers = await opened.request().allHeaders();
  expect(headers['x-xtea-tab']).toBeTruthy();
  expect(headers['x-xtea-tab-page']).toBeTruthy();
  const reopened = readSession();
  await reloadSettled(page);
  expect(
    await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) ?? 'null'), releaseKey),
  ).toEqual({
    method: 'POST',
    keepalive: true,
    tab: headers['x-xtea-tab'],
    page: headers['x-xtea-tab-page'],
  });
  const recovered = await reopened;
  expect((await recovered.json()).session.id).toBe(initial);
  const recoveredHeaders = await recovered.request().allHeaders();
  expect(recoveredHeaders['x-xtea-tab']).toBe(headers['x-xtea-tab']);
  expect(recoveredHeaders['x-xtea-tab-page']).toBeTruthy();
  expect(recoveredHeaders['x-xtea-tab-page']).not.toBe(headers['x-xtea-tab-page']);
});
