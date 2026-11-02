import { expect, test } from './support/runtime-test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { executionFixture } from '../fixtures/execution';
import { startHostHttp } from '../fixtures/host-http-fixture';
import { e2eDataRoot } from './support/data-root';
import { reloadSettled, settled } from './support/settle';

for (const imported of [false, true]) {
  test(`S27 ${imported ? 'imported' : 'authored'} HTTP GET/form POST and visible failure for owner and admitted runtime`, async ({
    page,
    browser,
    baseURL,
  }) => {
    const directory = mkdtempSync(join(e2eDataRoot(), '.s27-http-'));
    const http = await startHostHttp(directory);
    const context = await browser.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] },
    });
    try {
      const f = executionFixture('HttpBrowser');
      f.root.name = 'HTTP service';
      const rootScript = `var get=session.requestWebService(${JSON.stringify(http.origin + '/xml?zn=1234567')});var req=session.createWebServiceRequest(${JSON.stringify(http.origin + '/echo')},'Shift_JIS');req.setParameter('q','日本');req.setParameter('q','one two');req.setHeader('X-Test','old');req.setHeader('x-test','new');var value=req.execute();if(get===null){if(!value.startsWith('ERROR:'))throw Error('POST failure return');instance.returnMap.put('RETURN_MESSAGE','HTTP denied safely');}else{var data=JSON.parse(value);if(data.method!=='POST'||data.body!=='q=%93%FA%96%7B&q=one+two'||data.headers['x-test']!=='new'||JSON.stringify(data.parameters)!==JSON.stringify([['q','日本'],['q','one two']])||data.headers.cookie||data.headers.authorization)throw Error('HTTP request mismatch');if(get.indexOf('<ZIP_result>')<0)throw Error('XML response');instance.returnMap.put('RETURN_MESSAGE','HTTP 日本 XML success');}`;
      f.root.scripts[0]!.text = rootScript;
      let id: string;
      if (imported) {
        const escape = (text: string) =>
          text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
        const xml = `<System Name="Imported HTTP"><Table ID="HttpBrowser_Rows" Name="Rows"><Field ID="ID" Name="ID" Type="INTEGER" Size="8" Nullable="F"/><Key Type="PK" Fields="ID"/></Table><Function ID="HttpBrowser_Start" Name="HTTP service" Type="XF000" Script="${escape(rootScript)}"/></System>`;
        const response = await page.request.post('/api/imports', {
          data: {
            name: 'Imported HTTP',
            files: [{ name: 'http.xeaf', base64: Buffer.from(xml).toString('base64') }],
          },
        });
        expect(response.ok(), await response.text()).toBe(true);
        id = (await response.json()).project.id;
        const state = await (await page.request.get(`/api/projects/${id}/application`)).json();
        const doc = state.definition.documents[0];
        doc.menus = [{ id: 'MAIN', name: 'Main', functions: ['HttpBrowser_Start'] }];
        expect(
          (
            await page.request.put(`/api/projects/${id}/application`, {
              data: { revision: state.revision, definition: state.definition },
            })
          ).ok(),
        ).toBe(true);
        expect(
          (
            await page.request.post(`/api/projects/${id}/application/apply`, {
              data: { revision: state.revision + 1, documentId: doc.id },
            })
          ).ok(),
        ).toBe(true);
      } else {
        id = (
          await (
            await page.request.post('/api/projects', { data: { name: 'Authored HTTP' } })
          ).json()
        ).project.id;
        expect(
          (
            await page.request.put(`/api/projects/${id}/application`, {
              data: { revision: 0, definition: f.definition },
            })
          ).ok(),
        ).toBe(true);
        expect(
          (
            await page.request.post(`/api/projects/${id}/application/apply`, {
              data: { revision: 1, documentId: f.document.id },
            })
          ).ok(),
        ).toBe(true);
      }
      const base = `/api/projects/${id}`;
      expect(
        (
          await page.request.post(base + '/users', {
            data: {
              id: 'alice',
              name: 'Alice',
              employeeNumber: '',
              email: '',
              validFrom: '2020-01-01T00:00:00.000Z',
              validUntil: null,
              enabled: true,
              menuGrant: 'ALL',
              password: 'runtime password',
              confirmation: 'runtime password',
            },
          })
        ).status(),
      ).toBe(201);
      await page.goto('/#/projects/' + id + '/run');
      await page.getByRole('button', { name: '処理を開始', exact: true }).click();
      await expect(
        page.getByRole('status').filter({ hasText: 'HTTP denied safely' }),
      ).toBeVisible();
      const feedback = page.getByRole('region', { name: '外部処理の通知とファイル' });
      await expect(feedback.getByRole('listitem')).toHaveCount(2);
      await expect(feedback).toContainText('HTTP destination is not allowlisted');
      const policy = page.locator('.host-access-panel');
      await policy.getByText('外部アクセス許可（所有者のみ）', { exact: true }).click();
      await policy
        .getByLabel('接続先（HTTP(S) origin / smtp://host:port・1行1件）')
        .fill(http.origin);
      await policy.getByRole('button', { name: '外部アクセス許可を保存', exact: true }).click();
      await expect(policy.getByRole('status')).toContainText('保存しました');
      await reloadSettled(page);
      await page.getByRole('button', { name: '処理を開始', exact: true }).click();
      await expect(
        page.getByRole('status').filter({ hasText: 'HTTP 日本 XML success' }),
      ).toBeVisible();
      await expect(feedback.getByRole('listitem')).toHaveCount(2);
      const user = await context.newPage();
      await user.goto('/');
      await user.getByRole('button', { name: '利用者としてログイン' }).click();
      await user.getByLabel('プロジェクトID').fill(id);
      await user.getByLabel('利用者ID').fill('alice');
      await user.getByLabel('パスワード', { exact: true }).fill('runtime password');
      await user.getByRole('button', { name: 'ログイン', exact: true }).click();
      await expect(user.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
      await user.getByRole('button', { name: /HTTP service/ }).click();
      await expect(
        user.getByRole('status').filter({ hasText: 'HTTP 日本 XML success' }),
      ).toBeVisible();
      expect((await context.request.get(base + '/host-access')).status()).toBe(403);
      expect(
        (
          await page.request.put(base + '/host-access', {
            data: { revision: 1, policy: { programs: [], destinations: [], folders: [] } },
          })
        ).ok(),
      ).toBe(true);
      await user.getByRole('button', { name: /HTTP service/ }).click();
      await expect(
        user.getByRole('status').filter({ hasText: 'HTTP denied safely' }),
      ).toBeVisible();
      await expect(
        user.getByRole('region', { name: '外部処理の通知とファイル' }).getByRole('listitem'),
      ).toHaveCount(2);
      await settled(user);
      expect(
        http
          .read()
          .every(
            (r) =>
              !r.headers.cookie &&
              !r.headers.authorization &&
              !r.headers['x-xtea-runtime-lifetime'],
          ),
      ).toBe(true);
      await user.getByRole('button', { name: 'ログアウト', exact: true }).click();
      await expect(user.getByRole('region', { name: '利用者ログイン', exact: true })).toBeVisible();
    } finally {
      await context.close();
      await http.stop();
      rmSync(directory, { recursive: true, force: true });
    }
  });
}
