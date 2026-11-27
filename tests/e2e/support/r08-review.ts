import { expect, type Page } from '@playwright/test';
import { newFunction } from '@xtea/model';
import { headerDetailFixture } from '../../fixtures/header-detail';
import { recordSeedHeaders } from './record-seed';

/** Synthetic definitions only: duplicate positions/numbers and checkbox-mode child calls. */
export async function r08ReviewFixture(page: Page, keys: 'none' | 'position' | 'number' = 'none') {
  const definition = headerDetailFixture('Checked' + keys);
  const document = definition.documents[0]!,
    table = document.tables[0]!,
    list = document.functions[0]!,
    edit = document.functions[2]!;
  list.name = '保持するチェック';
  list.attributes = { InitialListing: 'T' };
  const child = newFunction('CheckedCall', table, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'child',
      name: 'child',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    var dialog=session.getInputDialog();var field=dialog.addField('結果コード','KANJI',0,'CODE');field.setValue(instance.parmMap.get('CODE'));
    var answer=dialog.request('チェック子CALL');
    if(answer===0 && field.getValue()==='fail') throw Error('call failure');
    instance.returnMap.put('RETURN_CODE',answer===0?field.getValue():'01');`,
    },
  ];
  const linked = newFunction('CheckedLink', table, 'XF000');
  linked.table = '';
  linked.scripts = [
    {
      id: 'linked',
      name: 'linked',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    var dialog=session.getInputDialog();var field=dialog.addField('リンク結果','KANJI',0,'RESULT');field.setValue('ok');
    dialog.request('チェック子LINKED');if(field.getValue()==='fail') throw Error('linked failure');
    instance.returnMap.put('RETURN_CODE','20');`,
    },
  ];
  list.columns.find((column) =>
    column.source.endsWith('.TITLE'),
  )!.options = `LINKED_CALL(${linked.id})`;
  list.buttons = [
    ...(keys === 'none'
      ? []
      : [{ caption: '上書きされるADD', action: 'ADD', position: 0, number: '6' }]),
    {
      caption: 'チェックを保持CALL',
      action: `CALL(${child.id},CODE:00)`,
      position: 0,
      number: keys === 'none' ? '6' : '8',
    },
    ...(keys === 'number'
      ? [{ caption: '最後のF8', action: `CALL(${child.id},CODE:20)`, position: 2, number: '8' }]
      : []),
    { caption: 'Excel出力', action: 'OUTPUT', position: 3, number: '5' },
    { caption: 'チェックを返信', action: 'RETURN_ROWS', position: 4, number: '4' },
    { caption: '空値を返信', action: 'NULL', position: 5, number: '3' },
    { caption: '設定終了', action: 'EXIT', position: 6, number: '2' },
  ];
  document.functions.push(child, linked);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'R08 review ' + keys } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: document.id },
      })
    ).ok(),
  ).toBe(true);
  for (const code of ['A', 'B'])
    expect(
      (
        await page.request.post(base + '/execute/' + edit.id + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { TENANT: '2026', CODE: code, TITLE: code } },
        })
      ).ok(),
    ).toBe(true);
  const run = await (
    await page.request.post(base + '/execute/' + list.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  await page.goto('/#/projects/' + project.id + '/run');
  await expect(
    page.getByRole('dialog', { name: list.name }).getByRole('checkbox', { name: /行を選択/ }),
  ).toHaveCount(2);
  return { list, table, base, run };
}
