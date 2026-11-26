import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/runtime-test';
import { newFunction, type ModelScript } from '@xtea/model';
import { ownerCollisionFixture } from '../fixtures/owner-collision';
import { reloadSettled } from './support/settle';

const script = (id: string, event: string, phase: string, text: string): ModelScript => ({
  id,
  name: id,
  event,
  phase,
  text,
  attributes: {},
});

test('G01-RV-01: same-alias header bindings and detail displays remain independent through CHECK, browser restore and save', async ({
  page,
}) => {
  const f = ownerCollisionFixture('references', 'BrowserOwnerCollision');
  f.fn.scripts = [
    script(
      'header',
      'AR,BU',
      'AR()',
      `
    if(instance.getVariant('header')==='') instance.setVariant('header',lookup_NUMBER);
    if(lookup_NUMBER!==instance.getVariant('header')) throw Error('header identity lost');
  `,
    ),
  ];
  f.fn.details[0]!.scripts = [
    script(
      'priority',
      'AR,BU',
      'AR()',
      `
    if(lookup_NUMBER!==instance.getVariant('header') || lookup_NUMBER.oldValue!==10) throw Error('detail read changed header identity/snapshot');
    if(${f.header.id}_TITLE.value==='mutate') { lookup_NUMBER.setValue(15);lookup_NUMBER.setColor('red');lookup_NUMBER.setWarning('header only'); }
    else if(lookup_NUMBER.value!==10 || lookup_NUMBER.valueChanged) throw Error('unedited header changed');
  `,
    ),
  ];
  const root = newFunction(f.prefix + '_ROOT', f.header, 'XF000');
  root.scripts = [
    script(
      'call',
      'execute',
      '',
      `instance.parmMap.put('TENANT','2026');instance.parmMap.put('CODE','A');instance.callFunction('${f.fn.id}');`,
    ),
  ];
  f.document.functions.push(root);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Owner collision' } })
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
  for (const [fn, values] of [
    [f.prefix + '_LOOKUP_EDIT', { CODE: 'A', NUMBER: '10' }],
    [f.prefix + '_LOOKUP_EDIT', { CODE: 'B', NUMBER: '20' }],
    [f.prefix + '_LOOKUP_EDIT', { CODE: 'C', NUMBER: '30' }],
    [f.prefix + '_PROJECT_EDIT', { TENANT: '2026', CODE: 'A', TITLE: 'before', REF: 'A' }],
    [f.prefix + '_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'row1', REF: 'B' }],
    [f.prefix + '_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '2', LABEL: 'row2', REF: 'C' }],
  ] as const)
    expect(
      (
        await page.request.post(base + '/execute/' + fn + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(root.id) }).click();
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const editor = page.getByRole('dialog', { name: f.fn.name, exact: true });
  const header = editor.getByLabel('Header number', { exact: true });
  const title = editor.getByLabel('プロジェクト名', { exact: true });
  const first = editor
    .getByRole('region', { name: '明細行 1', exact: true })
    .getByLabel('Row number', { exact: true });
  const second = editor
    .getByRole('region', { name: '明細行 2', exact: true })
    .getByLabel('Row number', { exact: true });
  await expect(header).toHaveValue('10.00');
  await expect(first).toHaveValue('20.00');
  await expect(second).toHaveValue('30.00');
  await title.fill('mutate');
  await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(editor.getByRole('alert').filter({ hasText: 'まだ保存していません' })).toBeVisible();
  await expect(header).toHaveValue('15');
  await expect(header).toHaveCSS('color', 'rgb(255, 0, 0)');
  await expect(editor.locator('.field-warning')).toHaveText('header only');
  await expect(first).toHaveValue('20.00');
  // A black disabled reference uses the theme's muted color, not the header's red.
  await expect(first).not.toHaveCSS('color', 'rgb(255, 0, 0)');
  await expect(second).toHaveValue('30.00');
  await reloadSettled(page);
  await expect(header).toHaveValue('15');
  await expect(first).toHaveValue('20.00');
  await expect(second).toHaveValue('30.00');
  await title.fill('saved');
  await editor.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(editor).toHaveCount(0);
  for (const [fn, key, source, expected] of [
    [f.prefix + '_PROJECT_EDIT', { TENANT: '2026', CODE: 'A' }, f.header.id + '.TITLE', 'saved'],
    [f.prefix + '_LOOKUP_EDIT', { CODE: 'A' }, f.lookup.id + '.NUMBER', '10.00'],
    [f.prefix + '_LOOKUP_EDIT', { CODE: 'B' }, f.lookup.id + '.NUMBER', '20.00'],
  ] as const) {
    const response = await page.request.post(base + '/execute/' + fn + '/record', { data: key });
    expect(response.ok()).toBe(true);
    expect((await response.json()).values[source]).toBe(expected);
  }
});
