import { test, expect } from './support/runtime-test';
import { s03ReviewFixture, s03ClobReply, reviewContent } from '../fixtures/s03-review';
import type { ExecutionState } from '@xtea/model';
import { reloadSettled, settled, startAndSettle } from './support/settle';

for (const owner of ['XF110', 'XF310'] as const)
  for (const imported of [false, true])
    test(`RV-01/02 ${imported ? 'imported' : 'Web'} ${owner} explicit same/NULL/empty Clob survives CHECK and browser restoration`, async ({
      page,
    }) => {
      const f = s03ReviewFixture(owner, imported);
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: 'Clob detail review' } })
      ).json();
      const base = '/api/projects/' + project.id;
      const saved = await page.request.put(base + '/application', {
        data: { revision: 0, definition: f.definition },
      });
      expect(saved.ok(), await saved.text()).toBe(true);
      const applied = await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: f.document.id },
      });
      expect(applied.ok(), await applied.text()).toBe(true);
      const seed = await (
        await page.request.post(base + '/execute/Seed/start', {
          data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
        })
      ).json();
      expect(seed.status, seed.error).toBe('completed');
      await page.goto('/#/projects/' + project.id + '/run');
      const starting = page.waitForResponse((response) =>
        response.url().endsWith('/execute/Launch/start'),
      );
      await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
      const initial = (await (await starting).json()) as ExecutionState;
      if (owner === 'XF110') {
        const list = page.getByRole('dialog', { name: 'Review XF110', exact: true });
        await list.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
        await list.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
      }
      const editor =
        owner === 'XF110'
          ? page.getByRole('dialog', { name: 'Review XF110', exact: true })
          : page.locator('.aggregate-editor');
      const content = editor.getByLabel(owner === 'XF110' ? '1行 内容' : '内容', { exact: true });
      const mode = editor.getByLabel(owner === 'XF110' ? '1行 状態' : '状態', { exact: true });
      const check = async () => {
        await editor
          .getByRole('button', {
            name: owner === 'XF110' ? '更新検査（CHECK）' : '入力を確認',
            exact: true,
          })
          .click();
        await settled(page);
        await expect(
          editor
            .getByRole(owner === 'XF110' ? 'status' : 'alert')
            .filter({ hasText: owner === 'XF110' ? '全行' : 'まだ保存' }),
        ).toBeVisible();
      };
      await expect(content).toHaveValue(reviewContent);
      await content.fill('temporary');
      await content.fill(reviewContent);
      await mode.fill('same');
      await check();
      await reloadSettled(page);
      await expect(content).toHaveValue(reviewContent);
      await check();
      await content.fill('');
      await mode.fill('null');
      await check();
      await reloadSettled(page);
      await expect(content).toHaveValue('');
      await check();
      // The normal textarea maps blank to NULL. An explicit empty-string API input
      // exercises the distinct supported value, followed by the same browser recovery.
      const current = (await (
        await page.request.get(base + '/execute/runs/' + initial.id)
      ).json()) as ExecutionState;
      const reply = await page.request.post(base + '/execute/runs/' + initial.id + '/reply', {
        data: s03ClobReply(current, '', 'empty'),
      });
      expect(reply.ok(), await reply.text()).toBe(true);
      const result = (await reply.json()) as ExecutionState;
      expect(result.status, result.error).toBe('waiting');
      expect('message' in result.pending!.dialog ? result.pending!.dialog.message : '').toContain(
        owner === 'XF110' ? '全行' : 'まだ保存',
      );
      await reloadSettled(page);
      await expect(content).toHaveValue('');
      await expect(mode).toHaveValue('empty');
      await check();
      const cancel = await page.request.delete(base + '/execute/runs/' + initial.id, { data: {} });
      expect(cancel.ok(), await cancel.text()).toBe(true);
      await reloadSettled(page);
      const record = await page.request.post(base + '/execute/RowEdit/record', {
        data: { ID: 'A' },
      });
      expect(record.ok(), await record.text()).toBe(true);
      expect((await record.json()).values['Rows.CONTENT']).toBe(reviewContent);
    });
