import { expect, test } from './support/runtime-test';
import { executionFixture } from '../fixtures/execution';
import { reloadSettled, startAndSettle } from './support/settle';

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

for (const outcome of ['preview', 'save', 'lateFailure'] as const)
  test(`Evaluator rule suspends into child VM after reload: ${outcome}`, async ({ page }) => {
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'Atomic evaluator ' + outcome } })
    ).json();
    const base = '/api/projects/' + project.id;
    const fixture = executionFixture('BrowserAtomic_' + outcome);
    const table = fixture.table.id;
    fixture.table.scripts = [
      {
        id: 'waitChild',
        name: 'waitChild',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `if(${table}_ID.value===1) {
          instance.callFunction('${fixture.child.id}');
          if(${table}_ID.value!==1) throw Error('lost evaluator field');
        }`,
      },
      {
        id: 'late',
        name: 'late',
        event: 'AC',
        phase: '',
        attributes: {},
        text:
          outcome === 'lateFailure'
            ? `if(${table}_ID.value===1) throw Error('atomic late failure');`
            : '',
      },
    ];
    fixture.child.scripts[0]!.text = `
      var child=instance.createTableEvaluator('${table}');
      child.setValueOf('${table}_ID',2);child.setValueOf('${table}_COUNT',20);
      if(child.insert()!==1) throw Error('child insert');
      var option=session.getOptionDialog();option.addOption('Continue atomic write');
      if(option.request('Atomic evaluator wait')!==0) throw Error('cancelled');`;
    fixture.root.scripts[0]!.text = `
      var ev=instance.createTableEvaluator('${table}');
      ev.setValueOf('${table}_ID',1);ev.setValueOf('${table}_COUNT',10);
      var count=-1;try { count=ev.insert(${outcome === 'preview'}); }
      catch(e) { if(e.message!=='atomic late failure') throw e; }
      if(count!==${outcome === 'save' ? 1 : outcome === 'preview' ? 0 : -1}) throw Error('unexpected count');
      ${outcome === 'save' ? 'instance.commit();' : ''}
      instance.returnMap.put('RETURN_MESSAGE','Atomic evaluator ${outcome} finished');`;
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
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    await expect(page.getByRole('dialog', { name: 'Atomic evaluator wait' })).toBeVisible();
    await reloadSettled(page);
    await page
      .getByRole('dialog', { name: 'Atomic evaluator wait' })
      .getByRole('button', { name: 'Continue atomic write', exact: true })
      .click();
    await expect(page.getByRole('status')).toContainText(`Atomic evaluator ${outcome} finished`);
    const result = await (
      await page.request.get(base + '/execute/' + fixture.document.id + '_List/records')
    ).json();
    expect(result.total).toBe(outcome === 'save' ? 2 : 0);
    if (outcome === 'save')
      expect(result.records.map((row: { key: { ID: string } }) => row.key.ID)).toEqual(['1', '2']);
  });
