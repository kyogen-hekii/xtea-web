import { recordSeedHeaders } from './support/record-seed';
import { expect, test, type Page } from './support/runtime-test';
import { headerReadCountFixture, headerReadCountNativeXml } from '../fixtures/header-read-count';
import { applicationFromLegacy, importLegacyFiles } from '../../packages/legacy-import/src/index';
import { headerRule } from '../fixtures/header-execution';
import { newFunction } from '@xtea/model';
import { reloadSettled, settled } from './support/settle';
import { recordSeedHeaders } from './support/record-seed';

async function seed(
  page: Page,
  prefix: string,
  native = false,
  rows = 3,
  change?: (m: ReturnType<typeof headerReadCountFixture>) => void,
) {
  const m = headerReadCountFixture(prefix);
  m.document.menus = [{ id: 'read-menu', name: '読取メニュー', functions: [m.root.id] }];
  m.header.details[0]!.attributes.UNKNOWN_READ_SETTING = 'keep-visible';
  change?.(m);
  // Paging/RETURN_ROWS are browser journeys, not 106 independent record-create
  // journeys. Seed their larger data set through one normal retained execution.
  const bulkSeed = rows > 3 ? newFunction(prefix + '_SEED', m.table, 'XF000') : undefined;
  if (bulkSeed) {
    bulkSeed.scripts = [
      headerRule(
        `
        var inserted = 0;
        for (var code of ['A', 'B']) {
          var parent = instance.createTableOperator('INSERT', '${m.table.id}');
          parent.setValueOf('TENANT', 2026);parent.setValueOf('CODE', code);
          parent.setValueOf('TITLE', code + ' parent');parent.execute();inserted++;
          for (var seq = 1; seq <= ${rows}; seq++) {
            var row = instance.createTableOperator('INSERT', '${m.rows.id}');
            row.setValueOf('YEAR', 2026);row.setValueOf('OWNER', code);
            row.setValueOf('SEQ', seq);row.setValueOf('LABEL', code + ' row ' + seq);
            row.setValueOf('COST', seq);row.execute();inserted++;
          }
        }
        instance.commit();instance.returnMap.put('INSERTED', inserted);
      `,
        'execute',
      ),
    ];
    m.document.functions.push(bulkSeed);
  }
  if (native) {
    const xml = headerReadCountNativeXml(m);
    const { bundle, sources } = importLegacyFiles({
      name: prefix,
      files: [{ name: 'header.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    m.definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
    m.document = m.definition.documents[0]!;
    m.header = m.document.functions.find((fn) => fn.type === 'XF300')!;
  }
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: prefix } })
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
  if (bulkSeed) {
    const response = await page.request.post(base + '/execute/' + bulkSeed.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    });
    expect(response.ok()).toBe(true);
    const seeded = await response.json();
    expect(seeded.status, seeded.error).toBe('completed');
    expect(seeded.result.INSERTED).toBe(2 * (rows + 1));
    return { ...m, base, project };
  }
  for (const code of ['A', 'B']) {
    expect(
      (
        await page.request.post(base + '/execute/' + m.edit.id + '/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: { TENANT: '2026', CODE: code, TITLE: code + ' parent' },
          },
        })
      ).ok(),
    ).toBe(true);
    for (let seq = 1; seq <= rows; seq++)
      expect(
        (
          await page.request.post(base + '/execute/' + prefix + '_TASK_EDIT/records', {
            headers: recordSeedHeaders(),
            data: {
              definitionRevision: 1,
              values: {
                YEAR: '2026',
                OWNER: code,
                SEQ: String(seq),
                LABEL: code + ' row ' + seq,
                COST: String(seq),
              },
            },
          })
        ).ok(),
      ).toBe(true);
  }
  return { ...m, base, project };
}

test('native count dialog resumes once after reload; stop/all/restart preserve parent and per-tab reads', async ({
  page,
}) => {
  const m = await seed(page, 'ReadBrowser');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/#/projects/' + m.project.id + '/run');
  await page.getByLabel('実行メニュー', { exact: true }).selectOption('read-menu');
  await page.locator('.function-browser button').filter({ hasText: m.root.id }).click();
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const read = page.getByRole('dialog', { name: '明細の追加読取', exact: true });
  await settled(page);
  await expect(read.getByRole('status')).toHaveText('1行読取・1件選択');
  await reloadSettled(page);
  await expect(read.getByRole('status')).toHaveText('1行読取・1件選択');
  await read.getByRole('button', { name: '追加読取', exact: true }).click();
  await settled(page);
  await expect(read.getByRole('status')).toHaveText('2行読取・2件選択');
  await read.getByRole('checkbox', { name: '指定行から読み直す' }).check();
  await read.getByLabel('次の読取行', { exact: true }).fill('1');
  await read.getByRole('button', { name: '追加読取', exact: true }).click();
  await settled(page);
  await expect(read.getByRole('status')).toHaveText('1行読取・1件選択');
  await read.getByRole('button', { name: '残りをすべて読む', exact: true }).click();
  await settled(page);
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await expect(header.getByRole('cell', { name: 'A row 1', exact: true })).toBeVisible();
  await expect(header.getByRole('cell', { name: 'A row 3', exact: true })).toBeVisible();
  await expect(header.getByText('B row 1', { exact: true })).toHaveCount(0);
  await header.getByRole('tab', { name: 'メモ', exact: true }).click();
  await expect(header.getByText('この見出しに対応する明細はありません。')).toBeVisible();
  await header.getByRole('tab', { name: '作業', exact: true }).click();
  await expect(header.getByRole('cell', { name: 'A row 1', exact: true })).toBeVisible();
  await header.getByRole('button', { name: '明細を再検索', exact: true }).click();
  await settled(page);
  await expect(read.getByRole('status')).toHaveText('1行読取・1件選択');
  await read.getByRole('button', { name: '読取を終了', exact: true }).click();
  await expect(header.getByRole('cell', { name: 'A row 1', exact: true })).toBeVisible();
  await expect(header.getByRole('cell', { name: 'A row 2', exact: true })).toHaveCount(0);
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  expect(errors).toEqual([]);
});

test('list launch supplies composite keys to the same read lifecycle and child 20 requery', async ({
  page,
}) => {
  const m = await seed(page, 'ReadListBrowser');
  await page.goto('/#/projects/' + m.project.id + '/run');
  await page
    .locator('.function-browser button')
    .filter({ hasText: 'ReadListBrowser_LIST' })
    .click();
  const list = page.getByRole('dialog', { name: 'プロジェクト一覧', exact: true });
  await list
    .getByRole('row')
    .filter({ hasText: 'A parent' })
    .getByRole('button', { name: 'この行を選択', exact: true })
    .click();
  const read = page.getByRole('dialog', { name: '明細の追加読取', exact: true });
  await read.getByRole('button', { name: '読取を終了', exact: true }).click();
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await header.getByRole('button', { name: '見出しを編集', exact: true }).click();
  const record = page.getByRole('dialog', { name: 'プロジェクト編集', exact: true });
  await record.getByRole('button', { name: '編集する', exact: true }).click();
  await record.getByLabel('プロジェクト名', { exact: true }).fill('edited parent');
  await record.getByRole('button', { name: '保存する', exact: true }).click();
  await settled(page);
  await expect(read.getByRole('status')).toHaveText('1行読取・1件選択');
  await read.getByRole('button', { name: '残りをすべて読む', exact: true }).click();
  await expect(header.getByText('edited parent', { exact: true }).first()).toBeVisible();
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  await expect(list).toBeVisible();
});

test('ordinary XF300 key selection enters the retained read lifecycle and reload restores supplied keys', async ({
  page,
}) => {
  const m = await seed(page, 'ReadOrdinary');
  await page.goto('/#/projects/' + m.project.id + '/run');
  await page.locator('.function-browser button').filter({ hasText: m.header.id }).click();
  await page.getByLabel('見出しキー TENANT', { exact: true }).fill('2026');
  await page.getByLabel('見出しキー CODE', { exact: true }).fill('A');
  await page.getByRole('button', { name: '見出しを開く', exact: true }).click();
  const read = page.getByRole('dialog', { name: '明細の追加読取', exact: true });
  await settled(page);
  await expect(read.getByRole('status')).toHaveText('1行読取・1件選択');
  await reloadSettled(page);
  await expect(read.getByRole('status')).toHaveText('1行読取・1件選択');
  await read.getByRole('button', { name: '読取を終了', exact: true }).click();
  await settled(page);
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await expect(header.getByRole('cell', { name: 'A row 1', exact: true })).toBeVisible();
  await header.getByRole('button', { name: '終了する', exact: true }).click();
});

test('RV-06 tied column resort retains definition tie-breakers in display and checked-row reply order', async ({
  page,
}) => {
  const m = await seed(page, 'ReadResortBrowser', false, 3, (m) => {
    const detail = m.header.details[0]!;
    detail.attributes.OrderBy = m.rows.id + '.COST(D)';
    detail.attributes.DetailFunction = '';
    detail.scripts.push(headerRule(`${m.rows.id}_LABEL.setValue('tied');`, 'AR', 'AR()'));
    detail.buttons.push({
      action: 'RETURN_ROWS',
      caption: '全選択行を返信',
      number: '6',
      position: 5,
    });
    m.root.scripts[0]!.text =
      "instance.parmMap.put('RETURN_TO','MENU');\n" + m.root.scripts[0]!.text;
  });
  await page.goto('/#/projects/' + m.project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const read = page.getByRole('dialog', { name: '明細の追加読取', exact: true });
  await read.getByRole('button', { name: '残りをすべて読む', exact: true }).click();
  await settled(page);
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  const rows = header
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: 'tied', exact: true }) });
  for (let index = 0; index < 3; index++) {
    const check = rows.nth(index).getByRole('checkbox');
    await check.click();
    await expect(check).toBeChecked();
  }
  const resort = header.getByRole('columnheader').filter({ hasText: '作業名' }).getByRole('button');
  for (let click = 0; click < 2; click++) {
    const response = page.waitForResponse(
      (r) => r.url().endsWith('/reply') && r.request().postDataJSON()?.action === 'headerQuery',
    );
    await resort.click();
    const sorted = await (await response).json();
    expect(
      sorted.pending.dialog.page.records.map((row: { key: { SEQ: string } }) => row.key.SEQ),
    ).toEqual(['3', '2', '1']);
    await expect(rows.nth(0).getByRole('cell', { name: '3', exact: true })).toBeVisible();
    await expect(rows.nth(2).getByRole('cell', { name: '1', exact: true })).toBeVisible();
    await expect(header.getByRole('checkbox', { checked: true })).toHaveCount(3);
    await expect(read).toHaveCount(0);
  }
  await reloadSettled(page);
  await expect(rows.nth(0).getByRole('cell', { name: '3', exact: true })).toBeVisible();
  const response = page.waitForResponse(
    (r) => r.url().endsWith('/reply') && r.request().postDataJSON()?.action === 'headerRows',
  );
  await header.getByRole('button', { name: '全選択行を返信', exact: true }).click();
  const done = await (await response).json();
  expect(done.result).toMatchObject({
    [m.rows.id + '.SEQ']: '3<ListSeparator>2<ListSeparator>1',
    READS: 3,
    SUMMARIES: 1,
  });
});

test('RV-07 delayed HTTP read replay returns the original serialized snapshot without rewinding the current wait', async ({
  page,
}) => {
  const m = await seed(page, 'ReadReplayBrowser');
  await page.goto('/#/projects/' + m.project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const read = page.getByRole('dialog', { name: '明細の追加読取', exact: true });
  const response = page.waitForResponse((r) => r.url().endsWith('/reply'));
  await read.getByRole('button', { name: '追加読取', exact: true }).click();
  const firstReply = await response;
  const savedInput = firstReply.request().postDataJSON();
  const savedState = await firstReply.json();
  expect(savedState.pending.dialog.page.records).toHaveLength(2);
  await settled(page);
  await expect(read.getByRole('status')).toHaveText('2行読取・2件選択');
  await read.getByRole('button', { name: '追加読取', exact: true }).click();
  await settled(page);
  await expect(read.getByRole('status')).toHaveText('3行読取・3件選択');
  const replay = await page.request.post(firstReply.url(), { data: savedInput });
  expect(replay.ok()).toBe(true);
  expect(await replay.json()).toEqual(savedState);
  await reloadSettled(page);
  await expect(read.getByRole('status')).toHaveText('3行読取・3件選択');
  await read.getByRole('button', { name: '読取を終了', exact: true }).click();
  await settled(page);
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await expect(header.getByRole('cell', { name: 'A row 3', exact: true })).toBeVisible();
  const replayAfterListing = await page.request.post(firstReply.url(), { data: savedInput });
  expect(replayAfterListing.ok()).toBe(true);
  expect(await replayAfterListing.json()).toEqual(savedState);
  const finalResponse = page.waitForResponse((r) => r.url().endsWith('/reply'));
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  expect((await (await finalResponse).json()).result).toMatchObject({ READS: 3, SUMMARIES: 1 });
});

test('RV-02 browser paging and reload use retained rows without more read dialogs or duplicated DB effects', async ({
  page,
}) => {
  const m = await seed(page, 'ReadPagingBrowser', false, 52, (m) => {
    m.header.details[0]!.scripts.push(
      headerRule(
        `
      var before=instance.createTableOperator('SELECT','${m.table.id}');
      before.addKeyValue('TENANT',2026);before.addKeyValue('CODE','A');before.next();
      var n=(Number(before.getValueOf('TITLE')) || 0) + 1;
      var write=instance.createTableOperator('UPDATE','${m.table.id}');
      write.addValue('TITLE',String(n));write.addKeyValue('TENANT',2026);write.addKeyValue('CODE','A');write.execute();
    `,
        'AR',
        'AR()',
      ),
    );
  });
  await page.goto('/#/projects/' + m.project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const read = page.getByRole('dialog', { name: '明細の追加読取', exact: true });
  await read.getByRole('button', { name: '残りをすべて読む', exact: true }).click();
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  const pager = header.locator('.pagination');
  await pager.getByRole('button', { name: '次へ', exact: true }).click();
  await expect(header.getByRole('cell', { name: 'A row 51', exact: true })).toBeVisible();
  await expect(read).toHaveCount(0);
  await reloadSettled(page);
  await expect(header.getByRole('cell', { name: 'A row 52', exact: true })).toBeVisible();
  await pager.getByRole('button', { name: '前へ', exact: true }).click();
  await expect(header.getByRole('cell', { name: 'A row 1', exact: true })).toBeVisible();
  await expect(read).toHaveCount(0);
  const response = page.waitForResponse(
    (r) => r.url().endsWith('/reply') && r.request().postDataJSON()?.action === 'headerButton',
  );
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  const done = await (await response).json();
  expect(done.result).toMatchObject({ READS: 52, SUMMARIES: 1 });
  const stored = await (
    await page.request.post(m.base + '/execute/' + m.edit.id + '/record', {
      data: { TENANT: '2026', CODE: 'A' },
    })
  ).json();
  expect(stored.values[m.table.id + '.TITLE']).toBe('52');
});

for (const both of [false, true])
  test(`RV-05 RETURN_ROWS replies server checks across pages (both=${both})`, async ({ page }) => {
    const m = await seed(page, 'ReadChecksBrowser', false, 52, (m) => {
      m.header.details[0]!.attributes.InitialReadCount = '0';
      m.header.details[0]!.attributes.DetailFunction = '';
      m.header.details[0]!.buttons.push({
        action: 'RETURN_ROWS',
        caption: '全選択行を返信',
        number: '6',
        position: 5,
      });
      m.root.scripts[0]!.text =
        "instance.parmMap.put('RETURN_TO','MENU');\n" + m.root.scripts[0]!.text;
    });
    await page.goto('/#/projects/' + m.project.id + '/run');
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const header = page.getByRole('dialog', { name: m.header.name, exact: true });
    const readState = header.locator('.runtime-list-read-state');
    await expect(readState).toBeVisible();
    await expect(readState).toContainText('見出し集計（AS）は全件読取完了後');
    await expect(readState).toHaveJSProperty('tagName', 'P');
    await expect(readState).not.toHaveAttribute('role', /status|alert/);
    await expect(readState).not.toHaveAttribute('aria-live', /.+/);
    await expect(header.getByRole('table')).toHaveAccessibleDescription(
      (await readState.innerText()).replace(/\s+/g, ' ').trim(),
    );
    const firstCheck = header
      .getByRole('row')
      .filter({ has: page.getByRole('cell', { name: 'A row 1', exact: true }) })
      .getByRole('checkbox');
    // This controlled checkbox is acknowledged by the server, not synchronously
    // by React's input event. Assert the authoritative state after the click.
    await firstCheck.click();
    await expect(firstCheck).toBeChecked();
    await header.locator('.pagination').getByRole('button', { name: '次へ', exact: true }).click();
    await expect(header.getByRole('table')).toHaveAccessibleDescription(
      /読込済み 52件（走査 52行）.*選択・出力は読込済みの行が対象.*読取・見出し集計完了/,
    );
    const last = header
      .getByRole('row')
      .filter({ has: page.getByRole('cell', { name: 'A row 52', exact: true }) });
    if (both) {
      await last.getByRole('checkbox').click();
      await expect(last.getByRole('checkbox')).toBeChecked();
      await reloadSettled(page);
      await expect(last.getByRole('checkbox')).toBeChecked();
      await header
        .locator('.pagination')
        .getByRole('button', { name: '前へ', exact: true })
        .click();
      await header
        .getByRole('columnheader')
        .filter({ hasText: '作業番号' })
        .getByRole('button')
        .click();
      await header
        .getByRole('columnheader')
        .filter({ hasText: '作業番号' })
        .getByRole('button')
        .click();
      await header
        .locator('.pagination')
        .getByRole('button', { name: '次へ', exact: true })
        .click();
    } else {
      // Only page one has a check. Native RETURN_ROWS still replies it from page two.
      await expect(header.getByRole('checkbox', { checked: true })).toHaveCount(0);
    }
    const response = page.waitForResponse(
      (r) => r.url().endsWith('/reply') && r.request().postDataJSON()?.action === 'headerRows',
    );
    await header.getByRole('button', { name: '全選択行を返信', exact: true }).click();
    const done = await (await response).json();
    expect(done.result[m.rows.id + '.SEQ']).toBe(both ? '52<ListSeparator>1' : '1');
    expect(done.result[m.rows.id + '.LABEL']).toBe(
      both ? 'A row 52<ListSeparator>A row 1' : 'A row 1',
    );
  });

for (const native of [false, true])
  test(`read controls author/save/reload/apply use one definition path (${native ? 'imported' : 'web'})`, async ({
    page,
  }) => {
    const prefix = native ? 'ReadNative' : 'ReadWeb';
    const m = await seed(page, prefix, native);
    await page.goto('/#/projects/' + m.project.id + '/editor');
    await page.locator('.function-browser button').filter({ hasText: m.header.id }).click();
    const detail = page.getByRole('region', { name: '明細定義 1', exact: true });
    await detail.getByLabel('明細の初期読取件数', { exact: true }).fill('2');
    await detail.getByLabel('明細を初期一覧する', { exact: true }).check();
    await detail.getByText('保持している明細の設定', { exact: true }).click();
    await expect(detail.getByText(/keep-visible/)).toBeVisible();
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await settled(page);
    await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
    await reloadSettled(page);
    await page.locator('.function-browser button').filter({ hasText: m.header.id }).click();
    await expect(detail.getByLabel('明細の初期読取件数', { exact: true })).toHaveValue('2');
    await expect(detail.getByLabel('明細を初期一覧する', { exact: true })).toBeChecked();
    const saved = await (await page.request.get(m.base + '/application')).json();
    const fn = saved.definition.documents[0].functions.find(
      (fn: { id: string }) => fn.id === m.header.id,
    );
    expect(fn.details[0].attributes.UNKNOWN_READ_SETTING).toBe('keep-visible');
    expect(
      (
        await page.request.post(m.base + '/application/apply', {
          data: { revision: saved.revision, documentId: m.document.id },
        })
      ).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + m.project.id + '/run');
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const read = page.getByRole('dialog', { name: '明細の追加読取', exact: true });
    await settled(page);
    await expect(read.getByRole('status')).toHaveText('2行読取・2件選択');
    await read.getByRole('button', { name: '読取を終了', exact: true }).click();
    await page
      .getByRole('dialog', { name: m.header.name, exact: true })
      .getByRole('button', { name: '終了する', exact: true })
      .click();
  });
