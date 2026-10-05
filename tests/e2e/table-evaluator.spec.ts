import { expect, test } from '@playwright/test';
import { executionFixture } from '../fixtures/execution';

test('definition-driven Evaluator runs from browser with range, preview, conflict and commit', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Evaluator browser' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const fixture = executionFixture('BrowserEval');
  fixture.root.scripts[0]!.text = `
    var rows=instance.createTableEvaluator('${fixture.table.id}');
    rows.setValueOf('${fixture.table.id}_ID',17);
    rows.setValueOf('${fixture.table.id}_COUNT',2);
    rows.setValueOf('${fixture.table.id}_NOTE','from browser');
    if(rows.insert(true)!==0 || rows.insert()!==1) throw new Error('insert failed');
    var duplicate=instance.createTableEvaluator('${fixture.table.id}');
    duplicate.setValueOf('${fixture.table.id}_ID',17);
    duplicate.setValueOf('${fixture.table.id}_COUNT',3);
    if(duplicate.insert(true)!==0 || !duplicate.getFieldOf('${fixture.table.id}_ID').isError())
      throw new Error('duplicate not rejected');
    var read=instance.createTableEvaluator('${fixture.table.id}');
    read.addKeyValue('ID>=',17);
    if(read.select()!==1 || !read.next() || read.getValueOf('${fixture.table.id}_COUNT')!==2)
      throw new Error('select failed');
    read.setValueOf('${fixture.table.id}_COUNT',9);
    if(read.update(true)!==0 || read.update()!==1) throw new Error('write failed');
    var fresh=instance.createTableEvaluator('${fixture.table.id}');
    fresh.addKeyValue('ID',17); fresh.next();
    if(fresh.delete(true)!==0) throw new Error('preview delete failed');
    instance.commit();
    instance.returnMap.put('RETURN_MESSAGE','Evaluator committed');
  `;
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
  await expect(page.getByRole('status')).toContainText('Evaluator committed');
  const response = await page.request.get(base + '/execute/BrowserEval_List/records');
  expect(response.ok(), await response.text()).toBe(true);
  const result = await response.json();
  expect(result.total).toBe(1);
  expect(result.records[0].values).toMatchObject({
    'BrowserEval_Rows.COUNT': '9',
    'BrowserEval_Rows.NOTE': 'from browser',
  });
  expect(errors).toEqual([]);
});
