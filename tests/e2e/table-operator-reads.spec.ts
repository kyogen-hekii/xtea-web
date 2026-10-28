import { test, expect } from './support/runtime-test';
import { multiRowFixture } from '../fixtures/multi-row';
import { newField } from '@xtea/model';
import { startAndSettle } from './support/settle';

test('definition-driven SQL TableOperator read gates browser workflow for differently named applications', async ({
  page,
}) => {
  for (const prefix of ['BrowseAlpha', 'BrowseBeta']) {
    const f = multiRowFixture(prefix, 4);
    f.table.fields.push(
      { ...newField('A', '左辺'), type: 'DECIMAL', size: 20, scale: 2 },
      { ...newField('B', '右辺'), type: 'DECIMAL', size: 20, scale: 2 },
    );
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "instance.parmMap.put('CONTEXT','keep');",
      `var q=instance.createTableOperator('SELECT ID,LABEL FROM ${f.table.id} WHERE ID >= 2 ORDER BY ID DESC');
       if(q.execute()!==3 || !q.next() || q.getValueOf('ID')!=='4') throw new Error('read count/order');
       q.setCursorAt(2); if(q.getValueOf('ID')!=='2' || !q.hasValueOf('${f.table.id}','LABEL')) throw new Error('cursor');
       var c=instance.createTableOperator('Count','${f.table.id}');c.addWhere('ID > 1');
       if(c.execute()!==3) throw new Error('count');
       var money=instance.createTableOperator('SELECT ID FROM ${f.table.id} WHERE AMOUNT > 1 ORDER BY AMOUNT DESC');
       if(money.execute()!==1 || !money.next() || money.getValueOf('ID')!=='1') throw new Error('decimal comparison/order');
       var sum=instance.createTableOperator('SELECT SUM(AMOUNT) AS N FROM ${f.table.id}');
       if(!sum.next() || sum.getValueOf('N')!=='999999999999999999.99') throw new Error('decimal aggregate');
       var nulls=instance.createTableOperator('SELECT ID FROM ${f.table.id} WHERE A IS B ORDER BY ID');
       if(nulls.execute()!==4 || !nulls.next() || nulls.getValueOf('ID')!=='1') throw new Error('decimal NULL-safe IS');
       var grouped=instance.createTableOperator('SELECT COUNT(ID) AS N FROM ${f.table.id} GROUP BY AMOUNT ORDER BY AMOUNT');
       if(grouped.execute()!==2 || !grouped.next() || grouped.getValueOf('N')!=='3' || !grouped.next() || grouped.getValueOf('N')!=='1') throw new Error('grouped COUNT cursor');
       var range=instance.createTableOperator('SELECT ID,SUM(ID) OVER(ORDER BY CAST(ID AS DECIMAL) RANGE BETWEEN 1 PRECEDING AND CURRENT ROW) AS N FROM ${f.table.id} ORDER BY ID');
       var totals=[];while(range.next()) totals.push(range.getValueOf('N'));
       if(JSON.stringify(totals)!=='["1","3","5","7"]') throw new Error('numeric RANGE distance');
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
      page.getByRole('dialog', { name: f.selection.name }).getByRole('cell', { name: 'row4' }),
    ).toBeVisible();
    await page
      .getByRole('dialog', { name: f.selection.name })
      .getByRole('button', { name: '閉じて戻る', exact: true })
      .click();
  }
});
