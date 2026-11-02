import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from './support/runtime-test';
import { inputChooserFixture } from '../fixtures/input-chooser';
import { e2eDataRoot } from './support/data-root';
import { pressKey, reloadSettled, settled, startAndSettle } from './support/settle';

for (const imported of [false, true])
  for (const role of ['owner', 'runtime'] as const) {
    test(`S23 host chooser canonical paths, cancellation, nested restore and changed files (${role}, imported=${imported})`, async ({
      page,
      browser,
      baseURL,
    }) => {
      const folder = join(e2eDataRoot(), '.s23-host-' + randomUUID());
      mkdirSync(folder);
      const nested = join(folder, 'nested');
      mkdirSync(nested);
      const file = join(folder, '資料.txt');
      const second = join(folder, 'second.csv');
      writeFileSync(file, 'host file');
      writeFileSync(second, 'csv');
      const pdf = join(folder, 'report.pdf');
      writeFileSync(pdf, 'PDF fixture');
      const childFile = join(nested, 'child.txt');
      writeFileSync(childFile, 'child');
      writeFileSync(join(folder, 'filtered.exe'), 'not executable');
      const f = inputChooserFixture(
        folder,
        imported ? 'ImportedBrowserChooser' : 'AuthoredBrowserChooser',
      );
      const created = imported
        ? await page.request.post('/api/imports', {
            data: {
              name: 'Imported chooser',
              files: [{ name: 'chooser.xeaf', base64: Buffer.from(f.xml).toString('base64') }],
            },
          })
        : await page.request.post('/api/projects', { data: { name: 'Authored chooser' } });
      expect(created.ok()).toBe(true);
      const { project } = await created.json();
      const base = '/api/projects/' + project.id;
      if (imported) {
        const state = await (await page.request.get(base + '/application')).json();
        state.definition.documents[0].menus = [
          { id: 'MAIN', name: 'Main', functions: [f.root.id] },
        ];
        expect(
          (
            await page.request.put(base + '/application', {
              data: { revision: state.revision, definition: state.definition },
            })
          ).ok(),
        ).toBe(true);
        expect(
          (
            await page.request.post(base + '/application/apply', {
              data: { revision: state.revision + 1, documentId: state.definition.documents[0].id },
            })
          ).ok(),
        ).toBe(true);
      } else {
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
      }
      const context =
        role === 'runtime'
          ? await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } })
          : undefined;
      try {
        const user: Page = context ? await context.newPage() : page;
        if (context) {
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
          await user.goto('/');
          await user.getByRole('button', { name: '利用者としてログイン' }).click();
          await user.getByLabel('プロジェクトID').fill(project.id);
          await user.getByLabel('利用者ID').fill('alice');
          await user.getByLabel('パスワード', { exact: true }).fill('runtime password');
          await user.getByRole('button', { name: 'ログイン', exact: true }).click();
          await expect(user.getByRole('heading', { name: '利用者: alice' })).toBeVisible();
          await user.getByRole('button', { name: f.root.name }).click();
        } else {
          await user.goto('/#/projects/' + project.id + '/run');
          await startAndSettle(user.getByRole('button', { name: '処理を開始', exact: true }));
        }
        let dialog = user.getByRole('dialog', { name: 'Host input', exact: true });
        const open = () =>
          dialog.getByRole('button', { name: 'Fileのホストパスを選択', exact: true }).click();
        await expect(
          dialog.getByRole('button', { name: 'Lockedのホストパスを選択' }),
        ).toBeDisabled();
        await expect(dialog.getByRole('button', { name: 'Hiddenのホストパスを選択' })).toHaveCount(
          0,
        );
        await open();
        let chooser = dialog.getByRole('region', { name: 'Choose file', exact: true });
        await expect(chooser.getByRole('alert')).toContainText('not allowed');
        await chooser.getByRole('button', { name: '許可フォルダ', exact: true }).click();
        await expect(chooser.getByRole('listitem')).toHaveCount(0);
        await chooser.getByRole('button', { name: '選択をキャンセル', exact: true }).click();
        await expect(dialog.getByLabel('File', { exact: true })).toHaveValue('unchanged');
        expect(
          (
            await page.request.put(base + '/host-access', {
              data: { revision: 0, policy: { programs: [], destinations: [], folders: [folder] } },
            })
          ).status(),
        ).toBe(200);
        await open();
        chooser = dialog.getByRole('region', { name: 'Choose file', exact: true });
        await chooser
          .getByRole('button', { name: '📁 ' + realpathSync.native(folder), exact: true })
          .click();
        await expect(chooser.getByLabel('ファイルの種類')).toHaveValue('1');
        await expect(
          chooser.getByRole('button', { name: 'second.csv', exact: true }),
        ).toBeVisible();
        await expect(chooser.getByRole('button', { name: '資料.txt', exact: true })).toHaveCount(0);
        await chooser.getByLabel('ファイルの種類').selectOption('0');
        await expect(chooser.getByRole('button', { name: '資料.txt', exact: true })).toBeVisible();
        await expect(chooser.getByRole('button', { name: 'second.csv', exact: true })).toHaveCount(
          0,
        );
        await chooser.getByLabel('ファイルの種類').selectOption('-1');
        await chooser.getByRole('button', { name: 'report.pdf', exact: true }).click();
        await expect(dialog.getByLabel('File', { exact: true })).toHaveValue(
          realpathSync.native(pdf),
        );
        await dialog.getByLabel('File', { exact: true }).fill('unchanged');
        await open();
        await expect(chooser.getByLabel('ファイルの種類')).toHaveValue('-1');
        await chooser.getByLabel('ファイルの種類').selectOption('0');
        await expect(chooser.getByRole('button', { name: '資料.txt', exact: true })).toBeVisible();
        await expect(
          chooser.getByRole('button', { name: 'filtered.exe', exact: true }),
        ).toHaveCount(0);
        rmSync(file);
        await chooser.getByRole('button', { name: '資料.txt', exact: true }).click();
        await expect(chooser.getByRole('alert')).toContainText('missing, or changed');
        writeFileSync(file, 'host file restored');
        await pressKey(
          chooser.getByRole('button', { name: '選択をキャンセル', exact: true }),
          'Escape',
        );
        await expect(chooser).toHaveCount(0);
        await expect(dialog.getByLabel('File', { exact: true })).toHaveValue('unchanged');
        await expect(
          dialog.getByRole('button', { name: 'Fileのホストパスを選択', exact: true }),
        ).toBeFocused();
        await open();
        chooser = dialog.getByRole('region', { name: 'Choose file', exact: true });
        await chooser.getByRole('button', { name: '資料.txt', exact: true }).click();
        await expect(dialog.getByLabel('File', { exact: true })).toHaveValue(
          realpathSync.native(file),
        );
        // RV04: navigation survives chooser cancel, approval and browser restore,
        // without cancel assigning anything to the ALPHA draft.
        await open();
        await chooser.getByRole('button', { name: '📁 nested', exact: true }).click();
        await expect(chooser.getByRole('button', { name: 'child.txt', exact: true })).toBeVisible();
        await chooser.getByRole('button', { name: '選択をキャンセル', exact: true }).click();
        await expect(dialog.getByLabel('File', { exact: true })).toHaveValue(
          realpathSync.native(file),
        );
        await reloadSettled(user);
        await open();
        await chooser.getByRole('button', { name: 'child.txt', exact: true }).click();
        await expect(dialog.getByLabel('File', { exact: true })).toHaveValue(
          realpathSync.native(childFile),
        );
        await open();
        await expect(chooser.getByRole('button', { name: 'child.txt', exact: true })).toBeVisible();
        await chooser.getByRole('button', { name: '上のフォルダ', exact: true }).click();
        await chooser.getByRole('button', { name: '資料.txt', exact: true }).click();
        await reloadSettled(user);
        await expect(dialog.getByLabel('File', { exact: true })).toHaveValue(
          realpathSync.native(file),
        );
        await dialog.getByRole('button', { name: 'Folderのホストパスを選択', exact: true }).click();
        const dirs = dialog.getByRole('region', { name: 'Choose folder', exact: true });
        await dirs
          .getByRole('button', { name: '📁 ' + realpathSync.native(folder), exact: true })
          .click();
        await expect(dirs.getByRole('button', { name: '資料.txt', exact: true })).toHaveCount(0);
        await dirs.getByRole('button', { name: '📁 nested', exact: true }).click();
        await dirs.getByRole('button', { name: 'このフォルダを選択', exact: true }).click();
        await expect(dialog.getByLabel('Folder', { exact: true })).toHaveValue(
          realpathSync.native(nested),
        );
        await dialog.getByRole('button', { name: 'Fileを検索して選択', exact: true }).click();
        let child = user.getByRole('dialog', { name: 'Nested host input', exact: true });
        await expect(child.getByLabel('Nested file', { exact: true })).toHaveValue(
          realpathSync.native(file),
        );
        await child
          .getByRole('button', { name: 'Nested fileのホストパスを選択', exact: true })
          .click();
        await child
          .getByRole('region', { name: 'Nested chooser', exact: true })
          .getByRole('button', { name: '選択をキャンセル', exact: true })
          .click();
        await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
        await expect(dialog.getByLabel('File', { exact: true })).toHaveValue(
          realpathSync.native(file),
        );
        await dialog.getByRole('button', { name: 'Fileを検索して選択', exact: true }).click();
        child = user.getByRole('dialog', { name: 'Nested host input', exact: true });
        await child
          .getByRole('button', { name: 'Nested fileのホストパスを選択', exact: true })
          .click();
        await child
          .getByRole('region', { name: 'Nested chooser', exact: true })
          .getByRole('button', { name: 'second.csv', exact: true })
          .click();
        await reloadSettled(user);
        await expect(child.getByLabel('Nested file', { exact: true })).toHaveValue(
          realpathSync.native(second),
        );
        await child.getByRole('button', { name: '確定', exact: true }).click();
        await expect(dialog.getByLabel('File', { exact: true })).toHaveValue(
          realpathSync.native(second),
        );
        await reloadSettled(user);
        await user.setViewportSize({ width: 390, height: 844 });
        await settled(user);
        expect(await user.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await dialog.getByRole('button', { name: '確定', exact: true }).click();
        dialog = user.getByRole('dialog', { name: 'Host input again', exact: true });
        await expect(dialog.getByLabel('File', { exact: true })).toHaveValue(
          realpathSync.native(second),
        );
        const response = user.waitForResponse((res) => res.url().endsWith('/reply'));
        await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
        expect(await (await response).json()).toMatchObject({
          status: 'completed',
          result: {
            FILE: realpathSync.native(second),
            FOLDER: realpathSync.native(nested),
            FIRST: 0,
            SECOND: -1,
          },
        });
      } finally {
        if (context) {
          const headers = { Origin: new URL(baseURL!).origin };
          const auth = await (await context.request.get('/api/auth/session', { headers })).json();
          if (auth.authenticated)
            expect(
              (
                await context.request.post('/api/auth/logout', {
                  headers: { ...headers, 'X-Xtea-Runtime-Lifetime': auth.runtimeLifetime },
                  data: {},
                })
              ).ok(),
            ).toBe(true);
          await context.close();
        }
        rmSync(folder, { recursive: true, force: true });
      }
    });
  }
