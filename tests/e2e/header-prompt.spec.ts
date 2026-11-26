import { recordSeedHeaders } from './support/record-seed';
import { expect, test } from './support/runtime-test';
import { newFunction } from '@xtea/model';
import { headerExecutionFixture } from '../fixtures/header-execution';
import { settled } from './support/settle';

test('unsearched XF300 filter drafts survive prompt cancel and child error without re-listing', async ({
  page,
}) => {
  const m = headerExecutionFixture('DraftPrompt');
  const lookup = newFunction('DraftPrompt_LOOKUP', m.table, 'XF100');
  lookup.name = 'ドラフト候補';
  lookup.attributes.ParmType = 'COLUMNS';
  lookup.attributes.DetailFunction = m.child.id;
  m.child.scripts[0]!.text += `instance.returnMap.put('RETURN_TO','${m.header.id}');
    instance.returnMap.put('${m.table.id}.CODE',{invalid:'type'});`;
  m.document.functions.push(lookup);
  m.header.details[0]!.filters = [
    {
      source: m.rows.id + '.LABEL',
      caption: '作業名',
      visible: true,
      options: `PROMPT_CALL(${lookup.id}),PROMPT_CALL_TO_GET(${m.table.id}.CODE),PROMPT_CALL_TO_GET_TO(${m.rows.id}.LABEL)`,
    },
  ];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Header draft' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: m.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: m.document.id },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + m.edit.id + '/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'parent' } },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/DraftPrompt_TASK_EDIT/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'offered row' },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await header.getByRole('button', { name: '明細を再検索' }).click();
  await expect(header.getByRole('cell', { name: 'offered row' })).toBeVisible();
  const input = header.getByLabel('検索条件 作業名');
  let queries = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/reply') && request.postDataJSON()?.action === 'headerQuery')
      queries++;
  });
  await page.clock.pauseAt(new Date('2026-10-06T00:00:00Z'));
  await input.fill('unsent before cancel');
  await header.getByRole('button', { name: '作業名を検索して選択' }).click();
  const prompt = page.getByRole('dialog', { name: lookup.name, exact: true });
  await expect(prompt).toBeVisible();
  // Settle the child's initial query while the parent's unsent debounce stays guarded.
  await page.clock.runFor(220);
  await prompt.getByRole('button', { name: '閉じて戻る' }).click();
  await expect(prompt).toHaveCount(0);
  await expect(input).toHaveValue('unsent before cancel');
  await page.clock.runFor(220);
  await expect(header.getByRole('cell', { name: 'offered row' })).toBeVisible();
  expect(queries).toBe(0);
  await input.fill('unsent before error');
  await header.getByRole('button', { name: '作業名を検索して選択' }).click();
  await page.clock.resume();
  await expect(prompt.getByRole('button', { name: 'この行を選択' })).toBeVisible();
  await prompt.getByRole('button', { name: 'この行を選択' }).click();
  await expect(prompt).toHaveCount(0);
  await expect(
    header.getByRole('status').filter({ hasText: '候補の呼出を終了しました' }),
  ).toBeVisible();
  await expect(input).toHaveValue('unsent before error');
  await expect(header.getByRole('cell', { name: 'offered row' })).toBeVisible();
  await settled(page); // Prove no debounced parent read was scheduled on failure.
  expect(queries).toBe(0);
});

test('retained XF300 filter prompt returns code 10 and NULL without losing header/tab or draft', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const m = headerExecutionFixture('HeaderPrompt');
  const lookup = newFunction('HeaderPrompt_LOOKUP', m.table, 'XF100');
  lookup.name = '見出し候補';
  lookup.attributes.ParmType = 'COLUMNS';
  lookup.filters = [
    { source: m.table.id + '.TENANT', caption: '年度', options: 'NON_EDITABLE', visible: true },
  ];
  lookup.buttons.push(
    { caption: '複数を返信', action: 'RETURN_ROWS' },
    { caption: '空値', action: 'NULL' },
  );
  m.document.functions.push(lookup);
  m.header.details[0]!.filters = [
    { source: m.rows.id + '.YEAR', caption: '年度', visible: false, options: 'HIDDEN,VALUE(2026)' },
    {
      source: m.rows.id + '.LABEL',
      caption: '作業名',
      visible: true,
      options: `PROMPT_CALL(${lookup.id}),PROMPT_CALL_TO_PUT(${m.rows.id}.YEAR),PROMPT_CALL_TO_PUT_TO(${m.table.id}.TENANT),PROMPT_CALL_TO_GET(${m.table.id}.CODE),PROMPT_CALL_TO_GET_TO(${m.rows.id}.LABEL)`,
    },
  ];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Header prompt' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition: m.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: m.document.id },
      })
    ).ok(),
  ).toBe(true);
  for (const code of ['A', 'B'])
    expect(
      (
        await page.request.post(base + '/execute/' + m.edit.id + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { TENANT: '2026', CODE: code, TITLE: code } },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  const input = header.getByLabel('検索条件 作業名');
  await header.getByRole('button', { name: '作業名を検索して選択' }).click();
  await settled(page);
  const prompt = page.getByRole('dialog', { name: lookup.name, exact: true });
  await expect(prompt.getByRole('checkbox', { name: /^行を選択/ })).toHaveCount(2);
  await prompt
    .getByRole('checkbox', { name: /^行を選択/ })
    .first()
    .check();
  await prompt
    .getByRole('checkbox', { name: /^行を選択/ })
    .last()
    .check();
  await prompt.getByRole('button', { name: '複数を返信' }).click();
  await expect(prompt).toHaveCount(0);
  await expect(input).toHaveValue('A<ListSeparator>B');
  await expect(header.getByRole('tab').first()).toHaveAttribute('aria-selected', 'true');
  await header.getByRole('button', { name: '作業名を検索して選択' }).click();
  await prompt.getByRole('button', { name: '空値' }).click();
  await expect(prompt).toHaveCount(0);
  await expect(input).toHaveValue('');
  await header.getByRole('button', { name: '作業名を検索して選択' }).click();
  await prompt.getByRole('button', { name: '閉じて戻る' }).click();
  await expect(prompt).toHaveCount(0);
  await expect(input).toHaveValue('');
  await header.getByRole('button', { name: '閉じて戻る' }).click();
  await expect(header).toHaveCount(0);
  expect(errors).toEqual([]);
});
