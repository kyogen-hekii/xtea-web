import { expect, test } from './support/runtime-test';
import { settled, startAndSettle } from './support/settle';
import { newField, newFunction } from '@xtea/model';
import { randomUUID } from 'node:crypto';
import { capacityDefinition } from '../../tools/capacity-workload';

for (const type of ['XF100', 'XF110', 'XF300'])
  test(`D14 ${type} sparse evaluated filter shows partial rows, scanned count and continuation`, async ({
    page,
  }) => {
    const definition = capacityDefinition(true, 'filtered');
    const doc = definition.documents[0]!,
      items = doc.tables[0]!,
      lines = doc.tables[1]!;
    items.scripts[0]!.text += '\nITEMS_READ_SCORE.value=ITEMS_ID.value%100===0?ITEMS_ID.value:0;';
    for (const fn of doc.functions.filter((f) => ['XF100', 'XF110'].includes(f.type)))
      fn.attributes.InitialListing = 'T';
    const fn = doc.functions.find((f) => f.type === type)!;
    if (type === 'XF300') {
      lines.fields.push({
        ...newField('SCORE', 'Score'),
        type: 'INTEGER',
        size: 10,
        virtual: true,
        attributes: { TypeOptions: 'VIRTUAL' },
      });
      const detail = fn.details[0]!;
      detail.attributes.InitialReadCount = '0';
      detail.filters = [
        { source: 'LINES.SCORE', caption: 'Score', visible: true, options: 'GE,VALUE(1)' },
      ];
      detail.scripts.push({
        id: 'sparse',
        name: 'sparse',
        event: 'AR',
        phase: 'BR()',
        attributes: {},
        text: 'LINES_SCORE.value=LINES_SEQ.value%100===0?LINES_SEQ.value:0;',
      });
      fn.scripts.push({
        id: 'summary',
        name: 'summary',
        event: 'AR',
        phase: 'AS()',
        attributes: {},
        text: "ITEMS_TITLE.value='summary complete';",
      });
    }
    // Seed 1,203 rows in chunks of at most 250 so no single guest step comes near the
    // 750 ms wall-clock script budget on a loaded machine; the rows are the same as one loop.
    const seedIds: string[] = [];
    for (let from = 1; from <= 1203; from += 250) {
      const to = Math.min(from + 249, 1203),
        id = 'SEED' + seedIds.length;
      const seed = newFunction(id, items, 'XF000');
      seed.table = '';
      const parent =
        type === 'XF300' && from === 1
          ? "var p=instance.createTableOperator('INSERT','ITEMS');p.addValue('ID',1);p.addValue('TITLE','parent');p.addValue('AMOUNT','1.00');p.execute();"
          : '';
      seed.scripts = [
        {
          id: 'seed',
          name: 'seed',
          event: 'execute',
          phase: '',
          attributes: {},
          text:
            parent +
            (type === 'XF300'
              ? `for(var i=${from};i<=${to};i++){var op=instance.createTableOperator('INSERT','LINES');op.addValue('OWNER',1);op.addValue('SEQ',i);op.addValue('LABEL','row '+i);op.execute();}instance.commit();`
              : `for(var i=${from};i<=${to};i++){var op=instance.createTableOperator('INSERT','ITEMS');op.addValue('ID',i);op.addValue('TITLE','row '+i);op.addValue('AMOUNT','1.00');op.execute();}instance.commit();`),
        },
      ];
      doc.functions.push(seed);
      seedIds.push(id);
    }
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: 'D14 sparse ' + type } })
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
    for (const id of seedIds) {
      const seeded = await (
        await page.request.post(base + '/execute/' + id + '/start', {
          data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        })
      ).json();
      expect(seeded.status, id + ': ' + seeded.error).toBe('completed');
    }
    await page.goto('/#/projects/' + project.id + '/run');
    if (type === 'XF100')
      await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    else
      await page.getByRole('button', { name: `${fn.name} ${fn.id} ${type}`, exact: true }).click();
    if (type === 'XF300') {
      await page.getByLabel('見出しキー ID', { exact: true }).fill('1');
      await page.getByRole('button', { name: '見出しを開く', exact: true }).click();
    }
    const dialog = page.getByRole('dialog', { name: fn.name, exact: true });
    await expect(dialog.getByRole('cell', { name: 'row 100', exact: true })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: 'row 500', exact: true })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: 'row 600', exact: true })).toHaveCount(0);
    await expect(dialog.getByRole('table')).toHaveAccessibleDescription(
      /読込済み 5件（走査 500行）.*未読の行/,
    );
    if (type === 'XF300') await expect(dialog.getByText(/集計値は未完了/)).toBeVisible();
    await dialog.getByRole('button', { name: /続.*読む/ }).click();
    await expect(dialog.getByRole('cell', { name: 'row 1000', exact: true })).toBeVisible();
    await expect(dialog.getByRole('table')).toHaveAccessibleDescription(
      /読込済み 10件（走査 1000行）.*未読の行/,
    );
    await dialog.getByRole('button', { name: '全件を読む', exact: true }).click();
    await expect(dialog.getByRole('cell', { name: 'row 1200', exact: true })).toBeVisible();
    await expect(dialog.getByRole('table')).toHaveAccessibleDescription(
      /読込済み 12件（走査 1203行）.*完了/,
    );
    await expect(dialog.getByRole('button', { name: /続.*読む/ })).toHaveCount(0);
    await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
    await settled(page);
    await expect(dialog).toHaveCount(0);
  });
