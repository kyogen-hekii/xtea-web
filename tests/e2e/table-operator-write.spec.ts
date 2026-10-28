import { test, expect } from './support/runtime-test';
import { multiRowFixture } from '../fixtures/multi-row';
import { startAndSettle } from './support/settle';

test('write adapters execute through browser scripts with two renamed definitions', async ({
  page,
}) => {
  for (const prefix of ['WriteNorth', 'WriteSouth']) {
    const f = multiRowFixture(prefix, 4);
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "instance.parmMap.put('CONTEXT','keep');",
      `var inserted=instance.createTableOperator('Insert','${f.table.id}');
       inserted.setValueOf('ID',5);inserted.addValue('LABEL','temporary');inserted.addValue('AMOUNT','0.00');
       if(inserted.execute()!==1) throw new Error('insert');
       var update=instance.createTableOperator('Update','${f.table.id}');
       update.addValue('LABEL','written');update.addWhere('ID=4');
       if(update.execute()!==1) throw new Error('update');
       var remove=instance.createTableOperator('DELETE FROM ${f.table.id} WHERE ID=5');
       if(remove.execute()!==1) throw new Error('delete');
       var check=instance.createTableOperator('Select','${f.table.id}');check.addKeyValue('ID',4);
       if(!check.next()||check.getValueOf('LABEL')!=='written') throw new Error('transaction view');
       instance.parmMap.put('CONTEXT','keep');`,
    );
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: prefix } })
    ).json();
    const base = '/api/projects/' + project.id;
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
    await page.goto('/#/projects/' + project.id + '/run');
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    await expect(
      page.getByRole('dialog', { name: f.selection.name }).getByRole('cell', { name: 'written' }),
    ).toBeVisible();
    await page
      .getByRole('dialog', { name: f.selection.name })
      .getByRole('button', { name: '閉じて戻る', exact: true })
      .click();
  }
});
