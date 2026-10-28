import { test, expect } from './support/runtime-test';
import { isRetainedQuery } from './retained-query';
import { newFunction } from '@xtea/model';
import { executionFixture } from '../fixtures/execution';
import { reloadSettled, settled } from './support/settle';

test('direct XF100 filtered block survives reload, interactive detail and return without rereading', async ({
  page,
}) => {
  const f = executionFixture('InteractiveRoot');
  f.root.scripts[0]!.text = `for(var id=1;id<=4;id++) {
    var op=instance.createTableOperator('Insert','${f.table.id}');
    op.setValueOf('ID',id);op.setValueOf('COUNT',id);op.setValueOf('NOTE','row'+id);op.execute();
  }instance.commit();`;
  const list = newFunction('InteractiveRoot_Choices', f.table, 'XF100');
  list.name = '選択候補';
  list.filters = [
    { source: f.table.id + '.NOTE', caption: '名称', options: 'SCAN', visible: true },
  ];
  list.attributes.InitialReadCount = '2';
  const child = newFunction('InteractiveRoot_Detail', f.table, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'input',
      name: 'input',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `var dialog=session.getInputDialog();
      var field=dialog.addField('メモ','KANJI',0,'MEMO');field.setValue(instance.parmMap.get('ID'));
      if(dialog.request('詳細入力')!==0)instance.cancelWithMessage('中止');
      instance.returnMap.put('RETURN_MESSAGE','詳細から戻りました: '+field.getValue());`,
    },
  ];
  list.attributes.DetailFunction = child.id;
  f.document.functions.push(list, child);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '対話的一覧' } })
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
  const seed = await (
    await page.request.post(base + '/execute/' + f.root.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(seed.status).toBe('completed');
  let reads = 0;
  page.on('request', (request) => {
    if (isRetainedQuery(request)) reads++;
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(list.id) }).click();
  let listing = page.getByRole('dialog', { name: list.name });
  await listing.getByRole('button', { name: '検索', exact: true }).click();
  await expect(listing.getByRole('button', { name: 'この行を選択' })).toHaveCount(2);
  page.once('dialog', (confirmation) => void confirmation.accept());
  await listing.getByRole('button', { name: '続きを読む' }).click();
  await expect(listing.getByRole('button', { name: 'この行を選択' })).toHaveCount(4);
  const beforeReload = reads;
  await reloadSettled(page);
  listing = page.getByRole('dialog', { name: list.name });
  await expect(listing.getByRole('button', { name: 'この行を選択' })).toHaveCount(4);
  expect(reads).toBe(beforeReload);
  await listing.getByLabel('検索条件 名称').fill('row3');
  await expect(listing.getByRole('button', { name: 'この行を選択' })).toHaveCount(1);
  await listing.getByRole('button', { name: 'この行を選択' }).click();
  await settled(page);
  const detail = page.getByRole('dialog', { name: '詳細入力' });
  await expect(detail.getByLabel('メモ', { exact: true })).toHaveValue('3');
  const afterFilter = reads;
  await reloadSettled(page);
  await expect(detail.getByLabel('メモ', { exact: true })).toHaveValue('3');
  expect(reads).toBe(afterFilter);
  await detail.getByRole('button', { name: '確定', exact: true }).click();
  await settled(page);
  listing = page.getByRole('dialog', { name: list.name });
  await expect(listing.getByText('詳細から戻りました: 3')).toBeVisible();
  await expect(listing.getByLabel('検索条件 名称')).toHaveValue('row3');
  await expect(listing.getByRole('button', { name: 'この行を選択' })).toHaveCount(1);
  expect(reads).toBe(afterFilter);
  await listing.getByRole('button', { name: '閉じて戻る' }).click();
  await expect(listing).toHaveCount(0);
});
