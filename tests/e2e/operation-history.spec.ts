import { expect, test } from './support/runtime-test';
import { executionFixture } from '../fixtures/execution';
import { reportFixture } from '../fixtures/report-pdf';
import { newField } from '@xtea/model';
import { pressKey, settled, reloadSettled } from './support/settle';

test('restores progress and lets the owner inspect the settled log and change retention', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: '処理履歴の確認' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const f = executionFixture('ProgressHistory');
  f.root.scripts[0]!.text = `// xtea:cooperative
    session.startProgress('取込進捗', 3); session.incrementProgress();
    for (var i=0; i<40000; i++) { if(i%1000===0) continue; }
    instance.setStatusMessage('置換前'); instance.setStatusMessage('置換後', true);
    var d=session.getOptionDialog(); d.addOption('続ける'); d.request('履歴の入力待ち');
    session.endProgress(); instance.setProcessLog('処理を記録しました');
  `;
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
  await page.goto('/#/projects/' + project.id + '/run');
  // Hold start delivery; polling the live run must not consume its parked offer.
  let releaseStart!: () => void;
  const startHeld = new Promise<void>((resolve) => (releaseStart = resolve));
  await page.route(`**${base}/execute/${f.root.id}/start`, async (route) => {
    const response = await route.fetch();
    await startHeld;
    await route.fulfill({ response });
  });
  // Observe the placeholder before allowing the first real progress response.
  let releasePoll!: () => void;
  const pollHeld = new Promise<void>((resolve) => (releasePoll = resolve));
  await page.route(
    `**${base}/execute/progress/request/*`,
    async (route) => {
      await pollHeld;
      await route.continue();
    },
    { times: 1 },
  );
  const progress = page.getByRole('progressbar', { name: '取込進捗', exact: true });
  try {
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    await expect(page.getByRole('progressbar', { name: '処理の応答待ち' })).toBeVisible();
    releasePoll();
    // The first snapshot may show 0/3 if the increment hasn't run yet.
    await expect(progress).toHaveAttribute('max', '3');
    await expect(progress).toHaveAttribute('value', '1');
  } finally {
    releasePoll();
    releaseStart();
  }
  await expect(page.getByRole('dialog', { name: '履歴の入力待ち' })).toBeVisible();
  await reloadSettled(page);
  await expect(progress).toHaveAttribute('value', '1');
  await page
    .getByRole('dialog', { name: '履歴の入力待ち' })
    .getByRole('button', { name: '続ける', exact: true })
    .click();
  await settled(page);
  await expect(page.locator('progress')).toHaveCount(0);
  const panel = page.getByRole('region', { name: '実行履歴と保持設定' });
  const loadHistory = panel.getByRole('button', { name: '実行履歴を表示', exact: true });
  await loadHistory.click();
  await expect(panel.getByText(/最新の実行履歴: \d+ 件を表示/)).toBeVisible();
  await expect(
    panel.getByRole('button', { name: '最新の実行履歴を表示', exact: true }),
  ).toBeFocused();
  const frame = panel.locator('details').filter({ hasText: '処理を記録しました' });
  await pressKey(frame.locator('summary'), 'Enter');
  await expect(frame.getByText('状態: 置換後', { exact: true })).toBeVisible();
  await expect(frame.getByText('置換前')).toHaveCount(0);
  await frame.getByRole('button', { name: 'この実行の定義版を確認' }).click();
  const archive = panel.getByRole('region', { name: '履歴の定義' });
  await expect(archive).toContainText('定義版 1');
  await expect(archive.getByLabel('履歴版の機能')).toBeVisible();
  const archiveTable = archive.getByLabel('履歴版のテーブル');
  const tableId = await archiveTable
    .locator('option:not([value=""])')
    .first()
    .getAttribute('value');
  await archiveTable.selectOption(tableId!);
  await expect(archive.getByRole('list', { name: '履歴版の項目' })).toContainText('(ID)');
  await panel.getByRole('button', { name: '移行済み履歴を表示' }).click();
  await expect(panel.getByText('移行済み履歴はありません。')).toBeVisible();
  await panel.getByRole('button', { name: '旧制御表の履歴を表示', exact: true }).click();
  await expect(panel.getByText('適用済み定義に旧制御表の設定はありません。')).toBeVisible();
  await panel.getByLabel('履歴の保持日数').fill('14');
  await panel.getByRole('button', { name: '保持設定を保存', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('保持設定を保存しました。');
});

test('managed legacy history opens the verified capture definition, not the current revision', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'History migration' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const f = executionFixture('HistoryCapture');
  f.document.attributes.SessionTable = f.table.id;
  f.table.fields.push(newField('NRSESSION', 'Legacy session key'));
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
  await page.goto('/#/projects/' + project.id + '/run');
  const panel = page.getByRole('region', { name: '実行履歴と保持設定' });
  await panel.getByRole('button', { name: '旧履歴を管理領域へ移行' }).click();
  await expect(panel.getByText(/移行済み履歴（定義版 1）/)).toBeVisible();
  const exported = page.waitForEvent('download');
  await panel.getByRole('link', { name: '移行済み履歴を JSON で保存' }).click();
  expect((await exported).suggestedFilename()).toBe('xtea-control-history.json');
  f.document.name = 'A later definition';
  expect(
    (
      await page.request.put(base + '/application', {
        data: { revision: 1, definition: f.definition },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 2, documentId: f.document.id },
      })
    ).ok(),
  ).toBe(true);
  await panel.getByRole('button', { name: '移行時の定義版を確認' }).click();
  const archive = panel.getByRole('region', { name: '履歴の定義' });
  await expect(archive).toContainText('定義版 1');
  await expect(archive).not.toContainText('A later definition');
});

test('owner can download a settled PDF from operational history', async ({ page }) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Retained PDF' } })
  ).json();
  const base = `/api/projects/${project.id}`;
  const f = reportFixture('RetainedUI');
  f.document.attributes.OutputFolder = 'xtea://project/browser-output';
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
  const run = await page.request.post(`${base}/execute/${f.root.id}/start`, {
    data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
  });
  const result = await run.json();
  expect(result.status).toBe('completed');
  const first = result.outputs[0];
  const history = await (await page.request.get(`${base}/operation-history`)).json();
  const artifact = history.downloads.find((item: { output: string }) => item.output === first.id);
  const automatic = encodeURIComponent(`browser-output/${result.id}/${first.id}/${artifact.name}`);
  expect((await page.request.get(`${base}/workspace/download?path=${automatic}`)).ok()).toBe(true);
  await page.goto(`/#/projects/${project.id}/run`);
  const panel = page.getByRole('region', { name: '実行履歴と保持設定' });
  await panel.getByRole('button', { name: '実行履歴を表示', exact: true }).click();
  const download = page.waitForEvent('download');
  await panel
    .getByRole('list', { name: '保持済み出力' })
    .getByRole('button', { name: /^report-.*\.pdf$/ })
    .click();
  expect((await download).suggestedFilename()).toMatch(/^report-.*\.pdf$/);
  await panel.getByRole('button', { name: /^report-.*\.pdf をプロジェクトに保存$/ }).click();
  await panel.getByLabel('出力先の相対パス').fill('exports/kept.pdf');
  await panel.getByRole('button', { name: '出力の保存を確定' }).click();
  await expect(panel.getByText('プロジェクト内に保存しました: exports/kept.pdf')).toBeVisible();
  const asset = await page.request.get(`${base}/assets/download?path=exports%2Fkept.pdf`);
  expect(asset.ok()).toBe(true);
  const bytes = await asset.body();
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  await panel.getByRole('button', { name: /^report-.*\.pdf をプロジェクトに保存$/ }).click();
  await panel.getByLabel('保存領域').selectOption('workspace');
  await panel.getByLabel('出力先の相対パス').fill('scripts/kept.pdf');
  await panel.getByRole('button', { name: '出力の保存を確定' }).click();
  await expect(panel.getByText('プロジェクト内に保存しました: scripts/kept.pdf')).toBeVisible();
  const work = await page.request.get(`${base}/workspace/download?path=scripts%2Fkept.pdf`);
  expect(work.ok()).toBe(true);
  expect(await work.body()).toEqual(bytes);
});
