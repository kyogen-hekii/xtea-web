import { expect, test } from '@playwright/test';
import { optionDialogFixture } from '../fixtures/option-dialog';

for (const [prefix, distinct] of [
  ['BrowserOptions', false],
  ['RenamedGraph', true],
] as const) {
  test(
    'ordered duplicate options, keyboard, width, reload, repeated request and cancel: ' + prefix,
    async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: prefix } })
      ).json();
      const base = '/api/projects/' + project.id;
      const fixture = optionDialogFixture(prefix, distinct);
      expect(
        (
          await page.request.put(base + '/application', {
            data: { revision: 0, definition: fixture.definition },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(base + '/application/apply', {
            data: { revision: 1, documentId: fixture.document.id },
          })
        ).ok(),
      ).toBe(true);
      await page.goto('/#/projects/' + project.id + '/run');
      await page.getByRole('button', { name: '処理を開始', exact: true }).click();
      let dialog = page.getByRole('dialog', { name: 'Ordered options', exact: true });
      let options = dialog.getByRole('group', { name: '選択肢' }).getByRole('button');
      await expect(options).toHaveText(['Same', 'Same', 'Tail']);
      await expect(options.nth(0)).toHaveAttribute('aria-pressed', 'true');
      await expect(options.nth(0)).toBeFocused();
      await options.nth(0).press('ArrowDown');
      await expect(options.nth(1)).toBeFocused();
      await expect(options.nth(1)).toHaveAttribute('aria-pressed', 'true');
      await options.nth(1).press('ArrowUp');
      await expect(options.nth(0)).toBeFocused();
      await options.nth(0).press('ArrowDown');
      // Reload restores the authoritative pending request, without replaying the script/write.
      await page.reload();
      await expect(options.nth(0)).toBeFocused();
      const active = await (await page.request.get(base + '/execute')).json();
      const run = active.execution;
      const replyURL = base + '/execute/runs/' + run.id + '/reply';
      for (const payload of [
        { choice: -1 },
        { choice: 0.5 },
        { choice: 99 },
        { action: 'save', choice: 0 },
        { values: { forged: 'value' }, choice: 0 },
        { stepId: '00000000-0000-4000-8000-000000000000', choice: 0 },
      ]) {
        const response = await page.request.post(replyURL, {
          data: { stepId: run.pending.stepId, cancel: false, values: {}, ...payload },
        });
        expect(response.ok()).toBe(false);
      }
      await options.nth(0).press('ArrowDown');
      await options.nth(1).press('Enter');
      await expect(options).toHaveCount(4);
      // Same object/options, new request and first selection; even the title is unchanged.
      await expect(options.nth(0)).toHaveAttribute('aria-pressed', 'true');
      await expect(options.nth(0)).toBeFocused();
      const repeated = await page.request.post(replyURL, {
        data: { stepId: run.pending.stepId, cancel: false, choice: 1, values: {} },
      });
      expect(repeated.ok()).toBe(true);
      const stale = await page.request.post(replyURL, {
        data: { stepId: run.pending.stepId, cancel: false, choice: 2, values: {} },
      });
      expect(stale.status()).toBe(409);
      const narrowWidth = await dialog.evaluate((el) => el.getBoundingClientRect().width);
      await options.nth(0).press('End');
      await expect(options.nth(3)).toBeFocused();
      await options.nth(3).press('Home');
      await expect(options.nth(0)).toBeFocused();
      await options.nth(0).press('End');
      await options.nth(3).press('Enter');
      dialog = page.getByRole('dialog', { name: 'Wide options', exact: true });
      options = dialog.getByRole('group', { name: '選択肢' }).getByRole('button');
      await expect(dialog).toBeVisible();
      const wideWidth = await dialog.evaluate((el) => el.getBoundingClientRect().width);
      expect(wideWidth).toBeGreaterThan(narrowWidth + 200);
      expect(wideWidth).toBeCloseTo(620, 0);
      await expect(options.nth(0)).toBeFocused();
      await page.setViewportSize({ width: 390, height: 844 });
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        .toBe(true);
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await dialog.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(
        358,
      );
      await page.reload();
      await expect(options.nth(0)).toBeFocused();
      // Window-close returns -1 to the waiting script, not execution cancellation.
      await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
      dialog = page.getByRole('dialog', { name: 'Empty options', exact: true });
      await expect(dialog.getByText('選択肢がありません。')).toBeVisible();
      await dialog.press('Escape');
      await expect(page.getByRole('status')).toContainText('Option flow completed');
      const finished = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
      expect(finished.result).toMatchObject({
        FIRST: 1,
        SECOND: 3,
        THIRD: -1,
        EMPTY: -1,
        COUNT: 4,
      });
      expect(finished.commits).toBe(1);
      const rows = await (
        await page.request.get(base + '/execute/' + prefix + '_List/records')
      ).json();
      expect(rows.total).toBe(1);
      expect(
        (await (await page.request.get(base + '/execute')).json()).session.attributes.OptionRuns,
      ).toBe('1');
      expect(errors).toEqual([]);
    },
  );
}

test('mouse choice and cancel button return numeric values; leaving the run discards provisional writes', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Mouse options' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const f = optionDialogFixture('MouseOptions');
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: f.definition },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: f.document.id },
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: 'Ordered options', exact: true });
  await dialog.getByRole('button', { name: 'Tail', exact: true }).click();
  await expect(dialog.getByRole('group', { name: '選択肢' }).getByRole('button')).toHaveCount(4);
  await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'Wide options', exact: true });
  await expect(dialog).toBeVisible();
  const active = await (await page.request.get(base + '/execute')).json();
  await dialog.getByRole('button', { name: 'Same', exact: true }).nth(0).click();
  dialog = page.getByRole('dialog', { name: 'Empty options', exact: true });
  await expect(dialog.getByRole('button', { name: 'キャンセル', exact: true })).toBeFocused();
  await dialog.getByRole('button', { name: 'キャンセル', exact: true }).press('Enter');
  await expect(page.getByRole('status')).toContainText('Option flow completed');
  const done = await (await page.request.get(base + '/execute/runs/' + active.execution.id)).json();
  expect(done.result).toMatchObject({ FIRST: 2, SECOND: -1, THIRD: 0, EMPTY: -1 });
  // A second run would duplicate the committed key, so use a separate empty project
  // to distinguish run cancellation from the script-visible dialog cancellation.
  const { project: other } = await (
    await page.request.post('/api/projects', { data: { name: 'Discard options' } })
  ).json();
  const otherBase = '/api/projects/' + other.id;
  await page.request.put(otherBase + '/application', {
    data: { revision: 0, definition: f.definition },
  });
  await page.request.post(otherBase + '/application/apply', {
    data: { revision: 1, documentId: f.document.id },
  });
  await page.goto('/#/projects/' + other.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Ordered options', exact: true })).toBeVisible();
  const waiting = await (await page.request.get(otherBase + '/execute')).json();
  await page.request.delete(otherBase + '/execute/runs/' + waiting.execution.id, { data: {} });
  const rows = await (
    await page.request.get(otherBase + '/execute/MouseOptions_List/records')
  ).json();
  expect(rows.total).toBe(0);
});
