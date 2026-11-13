import { test, expect } from './support/runtime-test';
import { startAndSettle, settled } from './support/settle';
import { randomUUID } from 'node:crypto';
import { newFunction } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { capacityDefinition } from '../../tools/capacity-workload';

test('imported default-all filters fill accepted-row pages, next/back retain them and read-all completes the set', async ({
  page,
}) => {
  const authored = capacityDefinition(true, 'filtered');
  const doc = authored.documents[0]!,
    table = doc.tables[0]!;
  table.scripts[0]!.text += '\nITEMS_READ_SCORE.value=ITEMS_ID.value%3===0?0:ITEMS_ID.value;';
  const seed = newFunction('SEED', table, 'XF000');
  seed.table = '';
  seed.name = 'Seed';
  seed.scripts = [
    {
      id: 'seed',
      name: 'seed',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    var start=Number(instance.parmMap.get('FROM')||1);for(var i=start;i<start+173;i++){var row=instance.createTableOperator('Insert','ITEMS');row.setValueOf('ID',i);row.setValueOf('TITLE','row '+i);row.setValueOf('AMOUNT',String(i)+'.25');row.execute();}instance.commit();`,
    },
  ];
  doc.functions.push(seed);
  const { bundle, sources } = importLegacyFiles({
    name: 'Paged import',
    files: [
      {
        name: 'paged.xeaf',
        base64: Buffer.from(exportRuntimeFunctionsXml(doc)).toString('base64'),
      },
    ],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  const project = await (
    await page.request.post('/api/projects', { data: { name: 'D13 default-all' } })
  ).json();
  const base = '/api/projects/' + project.project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: definition.documents[0]!.id },
      })
    ).ok(),
  ).toBe(true);
  const seeded = await (
    await page.request.post(base + '/execute/SEED/start', {
      data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(seeded.status, seeded.error).toBe('completed');
  const secondSeed = await (
    await page.request.post(base + '/execute/SEED/start', {
      data: { requestId: randomUUID(), definitionRevision: 1, parameters: { FROM: '174' } },
    })
  ).json();
  expect(secondSeed.status, secondSeed.error).toBe('completed');
  // The old non-retained HTTP consumer now uses the same retained windows.
  const listUrl = base + '/execute/LIST/records';
  const httpRefresh = randomUUID();
  const httpPage = async (query: Record<string, string>) => {
    const response = await page.request.get(listUrl, {
      params: { refresh: httpRefresh, ...query },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  expect(await httpPage({})).toMatchObject({ loadedCount: 50, readCount: 74, hasMore: true });
  expect(await httpPage({ offset: '74', more: 'true' })).toMatchObject({
    loadedCount: 100,
    offset: 50,
    readCount: 149,
  });
  expect(await httpPage({ readAll: 'true' })).toMatchObject({
    loadedCount: 231,
    total: 231,
    readCount: 346,
    hasMore: false,
  });
  expect((await httpPage({ offset: '50' })).records[0].key.ID).toBe('76');
  await page.goto('/#/projects/' + project.project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = page.getByRole('dialog', { name: doc.functions[0]!.name });
  await expect(dialog.getByRole('cell', { name: 'row 1', exact: true })).toBeVisible();
  const readState = dialog.getByText(/読込済み 50件（走査 74行）/);
  await expect(readState).toBeVisible();
  await expect(readState).toHaveJSProperty('tagName', 'P');
  await expect(readState).not.toHaveAttribute('role', /status|alert/);
  await expect(readState).not.toHaveAttribute('aria-live', /.+/);
  await expect(dialog.getByRole('table')).toHaveAccessibleDescription(
    (await readState.innerText()).replace(/\s+/g, ' ').trim(),
  );
  await dialog.getByRole('button', { name: '次へ', exact: true }).click();
  await expect(dialog.getByRole('cell', { name: 'row 76', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '前へ', exact: true }).click();
  await expect(dialog.getByRole('cell', { name: 'row 1', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '全件を読む', exact: true }).click();
  await settled(page);
  await expect(dialog.getByText(/読込済み 231件（走査 346行）/)).toBeVisible();
  await expect(dialog.getByRole('table')).toHaveAccessibleDescription(
    /読込済み 231件（走査 346行）.*出力は読込済みの行が対象.*読取完了/,
  );
  await dialog.getByRole('button', { name: '次へ', exact: true }).click();
  await expect(dialog.getByRole('cell', { name: 'row 76', exact: true })).toBeVisible();
  await settled(page);
  await expect(dialog.getByRole('button', { name: '全件を読む', exact: true })).toHaveCount(0);
});
