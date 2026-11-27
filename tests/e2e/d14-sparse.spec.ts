import { expect, test } from './support/runtime-test';
import { settled, startAndSettle } from './support/settle';
import { newField } from '@xtea/model';
import { capacityDefinition } from '../../tools/capacity-workload';
import { join } from 'node:path';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import { e2eDataRoot } from './support/data-root';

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
    // D14 measures evaluated reads, not guest write throughput. Arrange the exact
    // committed fixture before opening any Session workspace or read cursor.
    {
      using db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
      const table = (id: string) => quoteIdentifier(physicalTable(db, doc.id, id));
      db.exec('BEGIN');
      if (type === 'XF300') {
        db.prepare(
          `INSERT INTO ${table(items.id)} (ID,TITLE,AMOUNT) VALUES (1,'parent','1.00')`,
        ).run();
        const insert = db.prepare(
          `INSERT INTO ${table(lines.id)} (OWNER,SEQ,LABEL) VALUES (1,?,?)`,
        );
        for (let i = 1; i <= 1203; i++) insert.run(i, 'row ' + i);
      } else {
        const insert = db.prepare(
          `INSERT INTO ${table(items.id)} (ID,TITLE,AMOUNT) VALUES (?,?,'1.00')`,
        );
        for (let i = 1; i <= 1203; i++) insert.run(i, 'row ' + i);
      }
      db.exec('COMMIT');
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
    const checkPartial = async (previous = 0) => {
      await settled(page);
      const notice = dialog.getByText(/読込済み \d+件（走査 \d+行）/);
      await expect(notice).toBeVisible();
      const text = await notice.innerText();
      const match = text.match(/読込済み (\d+)件（走査 (\d+)行）/)!;
      const loaded = Number(match[1]),
        scanned = Number(match[2]);
      // The shared built-server bootstrap stops only the scan clock, so row
      // windows are exact even under load. Time boundaries have fake-clock units.
      expect(scanned - previous).toBe(500);
      expect(loaded).toBe(Math.floor(scanned / 100));
      await expect(dialog.getByRole('table')).toHaveAccessibleDescription(
        new RegExp(`読込済み ${loaded}件（走査 ${scanned}行）.*未読の行`),
      );
      for (let n = 100; n <= scanned; n += 100)
        await expect(dialog.getByRole('cell', { name: 'row ' + n, exact: true })).toBeVisible();
      await expect(
        dialog.getByRole('cell', { name: 'row ' + (loaded + 1) * 100, exact: true }),
      ).toHaveCount(0);
      return scanned;
    };
    // The notice and offered rows must agree with the deterministic row window.
    const firstRead = await checkPartial();
    if (type === 'XF300') await expect(dialog.getByText(/集計値は未完了/)).toBeVisible();
    await dialog.getByRole('button', { name: /続.*読む/ }).click();
    await checkPartial(firstRead);
    await dialog.getByRole('button', { name: '全件を読む', exact: true }).click();
    // A shorter timed window leaves more work for the explicitly unbounded read.
    await settled(page);
    await expect(dialog.getByRole('cell', { name: 'row 1200', exact: true })).toBeVisible();
    await expect(dialog.getByRole('table')).toHaveAccessibleDescription(
      /読込済み 12件（走査 1203行）.*完了/,
    );
    await expect(dialog.getByRole('button', { name: /続.*読む/ })).toHaveCount(0);
    await dialog.getByRole('button', { name: '閉じて戻る', exact: true }).click();
    await settled(page);
    await expect(dialog).toHaveCount(0);
  });
