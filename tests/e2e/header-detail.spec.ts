import { recordSeedHeaders } from './support/record-seed';
import { test, expect } from './support/owner-test';
import { headerDetailFixture } from '../fixtures/header-detail';
import { newFunction } from '@xtea/model';
import { reloadSettled, settled } from './support/settle';
import { businessSnapshot } from './support/business-snapshot';

test('batch editor saves header/detail changes atomically and retains every input on a concurrent child edit', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '一括編集' } })
  ).json();
  const base = '/api/projects/' + project.id;
  await page.request.put(base + '/application', {
    data: { revision: 0, definition: headerDetailFixture('WORK') },
  });
  await page.request.post(base + '/application/apply', {
    data: { revision: 1, documentId: 'WORK' },
  });
  await page.request.post(base + '/execute/WORK_PROJECT_EDIT/records', {
    headers: recordSeedHeaders(),
    data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: '元の名前' } },
  });
  await page.request.post(base + '/execute/WORK_TASK_EDIT/records', {
    headers: recordSeedHeaders(),
    data: {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: '元の作業' },
    },
  });
  const snapshot = () =>
    businessSnapshot(project.id, 'WORK', ['WORK_PROJECT', 'WORK_TASK', 'WORK_NOTE']);
  const beforeCheck = snapshot();
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /プロジェクトと作業を一括編集.*WORK_BATCH/ }).click();
  await page.getByRole('button', { name: /2026 \/ A \/ 元の名前/ }).click();
  await page.getByLabel('プロジェクト名', { exact: true }).fill('一括編集の名前');
  await page
    .getByRole('region', { name: '明細行 1', exact: true })
    .getByLabel('作業名', { exact: true })
    .fill('一括編集の作業');
  await page.getByRole('button', { name: '行を追加', exact: true }).click();
  const added = page.getByRole('region', { name: '明細行 2', exact: true });
  await expect(added.getByLabel('所属コード', { exact: true })).toHaveValue('A');
  await expect(added.getByLabel('所属コード', { exact: true })).toBeDisabled();
  await added.getByLabel('作業番号', { exact: true }).fill('2');
  await added.getByLabel('作業名', { exact: true }).fill('追加の作業');
  await added.getByLabel('費用', { exact: true }).fill('999999999999999999.12');
  await page.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('まだ保存していません');
  await settled(page);
  expect(snapshot()).toEqual(beforeCheck);
  const checked = await (
    await page.request.post(base + '/execute/WORK_BATCH/aggregate', {
      data: { TENANT: '2026', CODE: 'A' },
    })
  ).json();
  expect(checked.header.values['WORK_PROJECT.TITLE']).toBe('元の名前');
  expect(checked.rows).toHaveLength(1);
  await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'まとめて保存しました' })).toBeVisible();
  await expect(page.getByLabel('プロジェクト名', { exact: true })).toHaveValue('一括編集の名前');
  await expect(added.getByLabel('費用', { exact: true })).toHaveValue('999999999999999999.12');
  const aggregate = await (
    await page.request.post(base + '/execute/WORK_BATCH/aggregate', {
      data: { TENANT: '2026', CODE: 'A' },
    })
  ).json();
  await page.getByLabel('プロジェクト名', { exact: true }).fill('競合しても残る見出し');
  await added.getByLabel('作業名', { exact: true }).fill('競合しても残る明細');
  const peerHeaders = { 'x-xtea-tab': crypto.randomUUID() };
  const peerRead = await page.request.post(base + '/execute/WORK_TASK_EDIT/record', {
    headers: peerHeaders,
    data: aggregate.rows[0].key,
  });
  expect(peerRead.ok(), await peerRead.text()).toBe(true);
  const peerRecord = await peerRead.json();
  expect(peerRecord.key).toEqual(aggregate.rows[0].key);
  const concurrent = await page.request.put(base + '/execute/WORK_TASK_EDIT/records', {
    headers: { ...recordSeedHeaders(), ...peerHeaders },
    data: {
      definitionRevision: 1,
      key: peerRecord.key,
      revision: peerRecord.revision,
      values: { LABEL: '他画面の変更' },
    },
  });
  expect(concurrent.ok(), await concurrent.text()).toBe(true);
  const afterConcurrentCommit = snapshot();
  await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('別の画面');
  await settled(page);
  expect(snapshot()).toEqual(afterConcurrentCommit);
  await expect(page.getByLabel('プロジェクト名', { exact: true })).toHaveValue(
    '競合しても残る見出し',
  );
  await expect(added.getByLabel('作業名', { exact: true })).toHaveValue('競合しても残る明細');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: /プロジェクト一覧.*WORK_LIST/ }).click();
  await expect(added.getByLabel('作業名', { exact: true })).toHaveValue('競合しても残る明細');
  await settled(page);
  expect(snapshot()).toEqual(afterConcurrentCommit);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '最新版を読み込む', exact: true }).click();
  await expect(
    page
      .getByRole('region', { name: '明細行 1', exact: true })
      .getByLabel('作業名', { exact: true }),
  ).toHaveValue('他画面の変更');
  await added.getByRole('button', { name: '行を削除', exact: true }).click();
  await expect(added).toContainText('削除予定');
  await page.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(page.getByRole('region', { name: '明細行 2', exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: '.scratch/aggregate-mobile.png', fullPage: true });
});

test('native definitions open header tabs from a list, edit a child and retain parent context @gate-preflight', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const definition = headerDetailFixture();
  const inquiry = definition.documents[0]!.functions[1]!;
  inquiry.details[0]!.filters = [
    { source: 'PLAN_TASK.LABEL', caption: '作業名', options: 'SCAN', visible: true },
  ];
  // This scenario needs automatic listing on tab selection and after child writes.
  for (const detail of inquiry.details) detail.attributes.InitialListing = 'T';
  // Native ADD forwards the header parmMap, not guessed header/detail field aliases.
  // The definition itself initializes its differently named child foreign keys.
  definition.documents[0]!.functions.find((fn) => fn.id === 'PLAN_TASK_EDIT')!.scripts = [
    {
      id: 'parent-defaults',
      name: 'parent-defaults',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `if(instance.parmMap.get('TENANT')!=null) PLAN_TASK_YEAR.value=instance.parmMap.get('TENANT');
      if(instance.parmMap.get('CODE')!=null) PLAN_TASK_OWNER.value=instance.parmMap.get('CODE');`,
    },
  ];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '見出し明細の検証' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 0, definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: 'PLAN' },
      })
    ).ok(),
  ).toBe(true);
  for (const code of ['A', 'B']) {
    expect(
      (
        await page.request.post(base + '/execute/PLAN_PROJECT_EDIT/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: { TENANT: '2026', CODE: code, TITLE: code + 'のプロジェクト' },
          },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(base + '/execute/PLAN_TASK_EDIT/records', {
          headers: recordSeedHeaders(),
          data: {
            definitionRevision: 1,
            values: {
              YEAR: '2026',
              OWNER: code,
              SEQ: '1',
              LABEL: code + 'の作業',
              COST: '12.34',
            },
          },
        })
      ).ok(),
    ).toBe(true);
  }
  expect(
    (
      await page.request.post(base + '/execute/PLAN_NOTE_EDIT/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { DAY: '2026-09-19', REF: 'A', TEXT: '別の構造のメモ' },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const list = page.getByRole('dialog', { name: 'プロジェクト一覧', exact: true });
  await page
    .getByRole('row')
    .filter({ hasText: 'Aのプロジェクト' })
    .getByRole('button', { name: 'この行を選択', exact: true })
    .click();
  await expect(
    page.getByRole('heading', { name: 'プロジェクトの詳細', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Aの作業', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Bの作業', exact: true })).toHaveCount(0);
  await page.getByRole('tab', { name: 'メモ', exact: true }).click();
  await expect(page.getByRole('cell', { name: '別の構造のメモ', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: '作業', exact: true }).click();
  await page
    .getByRole('tabpanel', { name: '作業', exact: true })
    .getByRole('button', { name: '行の処理を開く', exact: true })
    .click();
  await page.getByRole('dialog').getByRole('button', { name: '編集する', exact: true }).click();
  await page.getByRole('dialog').getByLabel('作業名', { exact: true }).fill('明細画面から更新');
  await page.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('cell', { name: '明細画面から更新', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '作業を追加', exact: true }).click();
  await settled(page);
  await expect(page.getByRole('dialog').getByLabel('所属コード', { exact: true })).toHaveValue('A');
  await page.getByRole('dialog').getByLabel('作業番号', { exact: true }).fill('2');
  await page.getByRole('dialog').getByLabel('作業名', { exact: true }).fill('新しい作業');
  await page.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(page.getByRole('cell', { name: '新しい作業', exact: true })).toBeVisible();
  await page.getByLabel('検索条件 作業名', { exact: true }).fill('新しい');
  await expect(page.getByRole('cell', { name: '明細画面から更新', exact: true })).toHaveCount(0);
  await expect(page.getByRole('cell', { name: '新しい作業', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '初期条件に戻す', exact: true }).click();
  await expect(page.getByRole('cell', { name: '明細画面から更新', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: '.scratch/header-detail-desktop.png', fullPage: true });
  await page.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(list).toBeVisible();
  await expect(list.getByRole('cell', { name: 'Aのプロジェクト', exact: true })).toBeVisible();
  await list.getByRole('button', { name: '閉じて戻る', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const editorLink = page.getByRole('link', { name: '画面・ルールを設計', exact: true });
  await editorLink.click();
  // Both retained panes have this function button. Wait for the route render so
  // the locator cannot acquire the Runner button just before its pane is hidden.
  await expect(editorLink).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: /プロジェクトの詳細.*PLAN_INQUIRY/ }).click();
  await expect(
    page
      .getByRole('region', { name: '明細定義 1', exact: true })
      .getByLabel('明細キー', { exact: true }),
  ).toHaveValue('YEAR;OWNER;SEQ');
  await page
    .getByRole('region', { name: '明細定義 2', exact: true })
    .getByLabel('明細名', { exact: true })
    .fill('記録');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await reloadSettled(page);
  await page.getByRole('button', { name: /プロジェクトの詳細.*PLAN_INQUIRY/ }).click();
  await expect(
    page
      .getByRole('region', { name: '明細定義 2', exact: true })
      .getByLabel('明細名', { exact: true }),
  ).toHaveValue('記録');
  expect(errors).toEqual([]);
});

test('common child XF310 shows later-rule failure, retains drafts across browser restoration, CHECKs and retries an atomic removal/update', async ({
  page,
}) => {
  const definition = headerDetailFixture('CHILD');
  const document = definition.documents[0]!;
  const fn = document.functions.find((fn) => fn.type === 'XF310')!;
  fn.details[0]!.scripts.push({
    id: 'preview-failure',
    name: '',
    event: 'BC',
    phase: 'AR()',
    attributes: {},
    text: `if(!instance.getVariant('previewRejected')) { instance.setVariant('previewRejected',true); CHILD_TASK_LABEL.setError('New preview rejected'); }`,
  });
  fn.details[0]!.scripts.push({
    id: 'later',
    name: '',
    event: 'BU',
    phase: 'AS()',
    attributes: {},
    text: `if(CHILD_TASK_LABEL.value==='fail') CHILD_TASK_LABEL.setError('Later row rejected');`,
  });
  const root = newFunction('COMMON_ROOT', document.tables[0]!, 'XF000');
  root.name = '共通の一括編集';
  root.scripts = [
    {
      id: 'call',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.parmMap.put('TENANT','2026'); instance.parmMap.put('CODE','A'); instance.callFunction('${fn.id}');`,
    },
  ];
  document.functions.push(root);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '共通の一括更新' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: 'CHILD' },
      })
    ).ok(),
  ).toBe(true);
  await page.request.post(base + '/execute/CHILD_PROJECT_EDIT/records', {
    headers: recordSeedHeaders(),
    data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'before' } },
  });
  for (const seq of ['1', '2'])
    await page.request.post(base + '/execute/CHILD_TASK_EDIT/records', {
      headers: recordSeedHeaders(),
      data: {
        definitionRevision: 1,
        values: { YEAR: '2026', OWNER: 'A', SEQ: seq, LABEL: 'before ' + seq },
      },
    });
  const snapshot = () =>
    businessSnapshot(
      project.id,
      'CHILD',
      document.tables.map((table) => table.id),
    );
  const beforeFailure = snapshot();
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /共通の一括編集.*COMMON_ROOT/ }).click();
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'プロジェクトと作業を一括編集', exact: true });
  await editor.getByLabel('プロジェクト名', { exact: true }).fill('retained header');
  await editor
    .getByRole('region', { name: '明細行 1', exact: true })
    .getByRole('button', { name: '行を削除', exact: true })
    .click();
  await editor
    .getByRole('region', { name: '明細行 2', exact: true })
    .getByLabel('作業名', { exact: true })
    .fill('fail');
  await editor.getByRole('button', { name: '行を追加', exact: true }).click();
  await expect(editor.getByRole('alert')).toContainText('New preview rejected');
  await settled(page);
  expect(snapshot()).toEqual(beforeFailure);
  const third = editor.getByRole('region', { name: '明細行 3', exact: true });
  await third.getByLabel('作業番号', { exact: true }).fill('3');
  await third.getByLabel('作業名', { exact: true }).fill('new');
  await editor.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(
    editor.getByRole('region', { name: '明細行 2', exact: true }).getByRole('alert'),
  ).toHaveText('Later row rejected');
  await settled(page);
  expect(snapshot()).toEqual(beforeFailure);
  await reloadSettled(page);
  expect(snapshot()).toEqual(beforeFailure);
  await expect(editor.getByLabel('プロジェクト名', { exact: true })).toHaveValue('retained header');
  await expect(editor.getByRole('region', { name: '明細行 1', exact: true })).toContainText(
    '削除予定',
  );
  const second = editor.getByRole('region', { name: '明細行 2', exact: true });
  await expect(second.getByLabel('作業名', { exact: true })).toHaveValue('fail');
  await second.getByLabel('作業名', { exact: true }).fill('corrected');
  await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(
    editor.getByText('入力内容を確認しました。まだ保存していません。', { exact: true }),
  ).toBeVisible();
  await settled(page);
  expect(snapshot()).toEqual(beforeFailure);
  await editor.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const runtimeTab = await page.evaluate(() => sessionStorage.getItem('xtea-runtime-tab'));
  if (!runtimeTab) throw new Error('Runtime tab identity is missing.');
  const saved = await (
    await page.request.post(base + '/execute/CHILD_BATCH/aggregate', {
      headers: { 'X-Xtea-Tab': runtimeTab },
      data: { TENANT: '2026', CODE: 'A' },
    })
  ).json();
  expect(saved.header.values['CHILD_PROJECT.TITLE']).toBe('retained header');
  expect(
    saved.rows.map((row: { values: Record<string, unknown> }) => row.values['CHILD_TASK.LABEL']),
  ).toEqual(['corrected', 'new']);
});
