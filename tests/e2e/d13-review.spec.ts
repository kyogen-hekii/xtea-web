import { test, expect } from './support/runtime-test';
import { settled } from './support/settle';
import { openReviewList } from './support/d13-review';

for (const all of [false, true])
  test(`RV-02 ${all ? 'read-all' : 'next pages'} retains initial membership after a persistent deletion`, async ({
    page,
  }) => {
    const { base, dialog } = await openReviewList(
      page,
      "instance.returnMap.put('TRACE',String(instance.returnMap.get('TRACE')||'')+ITEMS_ID.value+',');if(Number(ITEMS_ID.value)===75){var op=instance.createTableOperator('DELETE','ITEMS');op.addKeyValue('ID',1);op.execute();}",
    );
    await dialog.getByRole('button', { name: all ? '全件を読む' : '次へ', exact: true }).click();
    await settled(page);
    if (!all) {
      await expect(dialog.getByRole('cell', { name: 'row 51', exact: true })).toBeVisible();
      await dialog.getByRole('button', { name: '次へ', exact: true }).click();
    }
    await expect(dialog.getByText(/読込済み 123件（走査 123行）/)).toBeVisible();
    const response = page.waitForResponse(
      (r) => r.url().endsWith('/reply') && r.request().postDataJSON()?.cancel === true,
    );
    await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
    const done = await (await response).json();
    expect(String(done.result.TRACE).split(',').filter(Boolean).map(Number)).toEqual(
      Array.from({ length: 123 }, (_, i) => i + 1),
    );
    const after = await (await page.request.get(base + '/execute/EDIT/picker')).json();
    expect(after.total).toBe(122);
    expect(after.records[0].key.ID).toBe('2');
  });

for (const all of [false, true])
  test(`RV-02 undone delete/reinsert ${all ? 'all' : 'more'} shows a missing-key count and never repeats ID 51`, async ({
    page,
  }) => {
    const rule =
      "instance.returnMap.put('TRACE',String(instance.returnMap.get('TRACE')||'')+ITEMS_ID.value+',');if(Number(ITEMS_ID.value)===1){var d=instance.createTableOperator('DELETE','ITEMS');d.addKeyValue('ID',40);d.execute();}if(Number(ITEMS_ID.value)===50){var i=instance.createTableOperator('INSERT','ITEMS');i.addValue('ID',40);i.addValue('TITLE','reinserted');i.addValue('AMOUNT','40.00');i.execute();}";
    const { dialog } = await openReviewList(page, rule);
    await expect(dialog.getByText(/キーが見つからなかった1件/)).toBeVisible();
    await expect(dialog.getByText(/読込済み 50件（走査 51行）/)).toBeVisible();
    await expect(dialog.getByRole('table')).toHaveAccessibleDescription(
      /読込済み 50件（走査 51行）.*未読の行.*キーが見つからなかった1件/,
    );
    await dialog.getByRole('button', { name: all ? '全件を読む' : '次へ', exact: true }).click();
    await settled(page);
    if (!all) {
      await expect(dialog.getByRole('cell', { name: 'row 52', exact: true })).toBeVisible();
      await dialog.getByRole('button', { name: '次へ', exact: true }).click();
    }
    await expect(dialog.getByText(/読込済み 122件（走査 123行）/)).toBeVisible();
    await expect(dialog.getByText(/キーが見つからなかった1件/)).toBeVisible();
    const response = page.waitForResponse(
      (r) => r.url().endsWith('/reply') && r.request().postDataJSON()?.cancel === true,
    );
    await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
    const done = await (await response).json();
    expect(String(done.result.TRACE).split(',').filter(Boolean).map(Number)).toEqual(
      Array.from({ length: 123 }, (_, i) => i + 1).filter((id) => id !== 40),
    );
  });

for (const modify of [false, true])
  test(`RV-05 checked page-one row ${modify ? 'expires only when changed' : 'survives an unrelated AR log write'}`, async ({
    page,
  }) => {
    const rule =
      "if(Number(ITEMS_ID.value)===75){var log=instance.createTableOperator('INSERT','LINES');log.addValue('OWNER',75);log.addValue('SEQ',1);log.addValue('LABEL','read');log.execute();" +
      (modify
        ? "var op=instance.createTableOperator('UPDATE','ITEMS');op.addValue('TITLE','changed');op.addKeyValue('ID',1);op.execute();"
        : '') +
      '}';
    const { dialog } = await openReviewList(page, rule, true);
    const readState = dialog.locator('.runtime-list-read-state');
    await expect(readState).toBeVisible();
    await expect(readState).toHaveJSProperty('tagName', 'P');
    await expect(readState).not.toHaveAttribute('role', /status|alert/);
    await expect(readState).not.toHaveAttribute('aria-live', /.+/);
    await expect(dialog.getByRole('table')).toHaveAccessibleDescription(
      (await readState.innerText()).replace(/\s+/g, ' ').trim(),
    );
    await dialog.getByRole('checkbox', { name: '1行を選択', exact: true }).check();
    await settled(page);
    await expect(dialog.getByText(/^1件を選択/)).toBeVisible();
    await dialog.getByRole('button', { name: '次のページ', exact: true }).click();
    await expect(dialog.getByRole('cell', { name: 'row 51', exact: true })).toBeVisible();
    await expect(dialog.getByRole('table')).toHaveAccessibleDescription(
      /読込済み 100件（走査 100行）.*CHECK・更新は選択済みの行が対象.*未読の行/,
    );
    await expect(dialog.getByText(new RegExp('^' + (modify ? 0 : 1) + '件を選択'))).toBeVisible();
    await dialog.getByRole('button', { name: '前のページ', exact: true }).click();
    await expect(dialog.getByRole('cell', { name: 'row 1', exact: true })).toBeVisible();
    const check = dialog.getByRole('checkbox', { name: '1行を選択', exact: true });
    if (modify) await expect(check).not.toBeChecked();
    else await expect(check).toBeChecked();
  });
