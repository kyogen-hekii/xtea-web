import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { newFunction } from '@xtea/model';
import { capacityDefinition } from '../../../tools/capacity-workload';
import { startAndSettle } from './settle';

/** Browser-only arrangement; platform dispatch never depends on these fixture IDs. */
export async function openReviewList(page: Page, script: string, batch = false) {
  const definition = capacityDefinition(true, 'scripted'),
    doc = definition.documents[0]!,
    table = doc.tables[0]!;
  for (const fn of doc.functions.filter((fn) => ['XF100', 'XF110'].includes(fn.type)))
    fn.attributes.InitialListing = 'T';
  table.scripts[0]!.text += '\n' + script;
  const seed = newFunction('SEED', table, 'XF000');
  seed.table = '';
  seed.scripts = [
    {
      id: 'seed',
      name: 'seed',
      event: 'execute',
      phase: '',
      attributes: {},
      text: "for(var i=1;i<=123;i++){var op=instance.createTableOperator('INSERT','ITEMS');op.addValue('ID',i);op.addValue('TITLE','row '+i);op.addValue('AMOUNT',String(i)+'.00');op.execute();}instance.commit();",
    },
  ];
  doc.functions.push(seed);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Review list safety' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: doc.id },
      })
    ).ok(),
  ).toBe(true);
  const seeded = await (
    await page.request.post(base + '/execute/SEED/start', {
      data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(seeded.status, seeded.error).toBe('completed');
  await page.goto('/#/projects/' + project.id + '/run');
  if (batch) await page.getByRole('button', { name: '測定一括 BATCH XF110' }).click();
  else await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: batch ? '測定一括' : '測定一覧', exact: true });
  await expect(dialog.getByRole('cell', { name: 'row 1', exact: true })).toBeVisible();
  return { base, dialog };
}
