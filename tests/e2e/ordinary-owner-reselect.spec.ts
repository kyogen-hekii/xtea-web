import { recordSeedHeaders } from './support/record-seed';
import { expect, test } from './support/owner-test';
import { headerDetailFixture } from '../fixtures/header-detail';
import { committedRows } from './support/business-snapshot';

test.describe('owner ordinary header reselection', () => {
  for (const type of ['XF300', 'XF310'] as const) {
    test(`${type} reselect remains available during a pending owner start`, async ({ page }) => {
      const prefix = 'OwnerReselect' + type;
      const definition = headerDetailFixture(prefix);
      const document = definition.documents[0]!;
      const fn = document.functions.find((item) => item.type === type)!;
      const header = document.tables[0]!;
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: prefix } })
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
          await page.request.post(base + '/execute/' + prefix + '_PROJECT_EDIT/records', {
            headers: recordSeedHeaders(),
            data: {
              definitionRevision: 1,
              values: { TENANT: '2026', CODE: 'A', TITLE: 'Original' },
            },
          })
        ).ok(),
      ).toBe(true);
      const before = committedRows(project.id, document.id, [header.id]);
      let starts = 0;
      let status = 0;
      let started!: () => void, release!: () => void;
      const serverStarted = new Promise<void>((resolve) => (started = resolve));
      const holdResponse = new Promise<void>((resolve) => (release = resolve));
      await page.route(`**/execute/${fn.id}/start`, async (route) => {
        starts++;
        if (starts > 1) return route.continue();
        const upstream = await route.fetch();
        status = upstream.status();
        started();
        await holdResponse;
        await route.fulfill({ response: upstream });
      });
      try {
        await page.goto('/#/projects/' + project.id + '/run');
        const menuFunction = page.getByRole('button', { name: new RegExp(fn.id) });
        await menuFunction.click();
        await page.getByLabel('見出しキー TENANT').fill('2026');
        await page.getByLabel('見出しキー CODE').fill('A');
        await page.getByRole('button', { name: '見出しを開く', exact: true }).click();
        await serverStarted;
        expect(status).toBe(200);
        await expect(menuFunction).toBeEnabled();
        await expect(
          page.getByRole('button', { name: 'セッションを終了', exact: true }),
        ).toBeEnabled();
        const cancellation = page.waitForResponse(
          (response) =>
            response.request().method() === 'DELETE' &&
            /\/execute\/runs\/[^/]+$/.test(new URL(response.url()).pathname),
        );
        await page.getByRole('button', { name: '見出しを選び直す', exact: true }).click();
        release();
        const cancelledResponse = await cancellation;
        expect(cancelledResponse.ok()).toBe(true);
        const cancelled = await cancelledResponse.json();
        expect(cancelled.status).toBe('cancelled');
        await expect(
          page.getByRole('button', { name: '保存状況を確認して新規実行を許可' }),
        ).toHaveCount(0);
        expect(starts).toBe(1);
        const restarted = page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname === base + '/execute/' + fn.id + '/start',
        );
        await page.getByRole('button', { name: '見出しを開く', exact: true }).click();
        const next = await restarted;
        expect(next.ok()).toBe(true);
        const fresh = await next.json();
        expect(fresh.id).not.toBe(cancelled.id);
        expect(fresh.status).toBe('waiting');
        if (type === 'XF300')
          await page
            .getByRole('dialog', { name: fn.name, exact: true })
            .getByRole('button', { name: '閉じる', exact: true })
            .click();
        else await page.getByRole('button', { name: '処理を中止', exact: true }).click();
        expect(committedRows(project.id, document.id, [header.id])).toEqual(before);
        expect(starts).toBe(2);
      } finally {
        release();
      }
    });
  }
});
