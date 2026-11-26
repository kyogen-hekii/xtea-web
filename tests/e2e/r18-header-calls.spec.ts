import { recordSeedHeaders } from './support/record-seed';
import { expect, test } from './support/runtime-test';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { headerCallsFixture, importedHeaderCallsXml } from '../fixtures/r18-header-calls';
import { reloadSettled, settled } from './support/settle';

test('ordinary header launch uses retained execution, edited links on tab 20, child/reload and source-specific refresh', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const m = headerCallsFixture('BrowserCalls');
  m.header.attributes.HeaderFunction = m.projectEditId;
  for (const i of [0, 1]) {
    const detail = m.details[i]!;
    detail.columns.find((c) => c.source.endsWith('.LABEL'))!.options = '';
    m.document.tables
      .find((t) => t.id === detail.table)!
      .fields.find((f) => f.id === 'LABEL')!.attributes.TypeOptions = 'URL';
  }
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'R18 ordinary calls' } })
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
      await page.request.post(base + '/execute/' + m.projectEditId + '/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { TENANT: '2026', CODE: 'A', TITLE: 'ordinary parent' },
        },
      })
    ).ok(),
  ).toBe(true);
  for (const [i, label] of [
    [0, 'https://example.com/'],
    [1, 'file:///C:/local.txt'],
    [19, 'linked task'],
  ] as const) {
    expect(
      (
        await page.request.post(base + '/execute/' + m.editIds[i] + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values: { KEYA: 'A', KEYB: String(i + 1), LABEL: label } },
        })
      ).ok(),
    ).toBe(true);
  }
  // The existing shared options editor edits imported and web-created ScreenField definitions.
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: new RegExp(m.header.name + '.*' + m.headerId) }).click();
  const detailEditor = page.getByRole('region', { name: '明細定義 20', exact: true });
  const labelColumn = m.details[19]!.columns.find((c) => c.source.endsWith('.LABEL'))!;
  const options = labelColumn.options
    .replace('.KEYB)', '.KEYB;' + m.details[19]!.table + '.LABEL)')
    .replace(/LINKED_CALL_TO_PUT_TO\(([^)]*)\)/, 'LINKED_CALL_TO_PUT_TO($1;NOTE)');
  const optionInput = detailEditor.getByLabel(labelColumn.source + ' のオプション', {
    exact: true,
  });
  await optionInput.fill(options);
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await reloadSettled(page);
  await page.getByRole('button', { name: new RegExp(m.header.name + '.*' + m.headerId) }).click();
  await expect(optionInput).toHaveValue(options);
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await page.getByRole('button', { name: new RegExp(m.header.name + '.*' + m.headerId) }).click();
  // Ordinary key preview must not run a stateless header/detail engine after selection.
  const statelessReads: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/execute\/[^/]+\/(record|details\/)/.test(r.url()))
      statelessReads.push(r.url());
  });
  await page.getByRole('button', { name: /2026 \/ A \/ ordinary parent/ }).click();
  await settled(page);
  const header = page.getByRole('dialog', { name: m.header.name, exact: true });
  await expect(header.getByRole('tab')).toHaveCount(20);
  await expect(
    header.getByRole('link', { name: 'https://example.com/', exact: true }),
  ).toHaveAttribute('href', 'https://example.com/');
  await header.getByRole('tab').nth(1).click();
  await expect(
    header.getByText('file:///C:/local.txt（URL未対応）', { exact: true }),
  ).toBeVisible();
  await header.getByRole('tab').nth(19).click();
  const searched = page.waitForResponse(
    (response) =>
      response.url().endsWith('/reply') &&
      response.request().postDataJSON()?.action === 'headerQuery',
  );
  await header.getByRole('textbox', { name: '明細を検索', exact: true }).fill('linked');
  await searched;
  await expect(header.getByRole('button', { name: 'linked task', exact: true })).toBeVisible();
  await header.getByRole('button', { name: 'linked task', exact: true }).click();
  await settled(page);
  const child = page.getByRole('dialog', {
    name: m.document.functions.find((f) => f.id === m.editIds[19])!.name,
    exact: true,
  });
  await expect(child.getByLabel('内容', { exact: true })).toHaveValue('linked task');
  await reloadSettled(page);
  await expect(child).toBeVisible();
  await child.getByRole('button', { name: '編集する', exact: true }).click();
  await child.getByLabel('内容', { exact: true }).fill('linked saved');
  await child.getByRole('button', { name: '保存する', exact: true }).click();
  // LINKED code 20 does not refresh. Keep the original row offer and query even after reload.
  await expect(header.getByRole('button', { name: 'linked task', exact: true })).toBeVisible();
  await reloadSettled(page);
  await expect(header.getByRole('tab').nth(19)).toHaveAttribute('aria-selected', 'true');
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toHaveValue(
    'linked',
  );
  await expect(header.getByRole('button', { name: 'linked task', exact: true })).toBeVisible();
  await header.getByRole('button', { name: '明細を再検索', exact: true }).click();
  await expect(header.getByRole('button', { name: 'linked saved', exact: true })).toBeVisible();
  await header.getByRole('button', { name: '行の処理を開く', exact: true }).click();
  await child.getByRole('button', { name: '編集する', exact: true }).click();
  await child.getByLabel('内容', { exact: true }).fill('linked row refresh');
  await child.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(
    header.getByRole('button', { name: 'linked row refresh', exact: true }),
  ).toBeVisible();
  await header.getByRole('button', { name: '見出しを編集', exact: true }).click();
  const parentEdit = page.getByRole('dialog');
  await parentEdit.getByRole('button', { name: '編集する', exact: true }).click();
  await parentEdit.getByLabel('プロジェクト名', { exact: true }).fill('ordinary parent saved');
  await parentEdit.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(header.getByText('ordinary parent saved', { exact: true })).toBeVisible();
  await expect(header.getByRole('textbox', { name: '明細を検索', exact: true })).toHaveValue(
    'linked',
  );
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  await expect(header).toHaveCount(0);
  expect(statelessReads).toEqual([]);
  expect(errors).toEqual([]);
});

test('imported definitions round-trip through the same editor and ordinary retained link calls despite NONE row mode', async ({
  page,
}) => {
  const { bundle, sources } = importLegacyFiles({
    name: 'Native calls',
    files: [{ name: 'calls.xeaf', base64: Buffer.from(importedHeaderCallsXml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  );
  const doc = definition.documents[0]!;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'R18 native calls' } })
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
  for (const [fn, values] of [
    ['ROOT_EDIT', { PERIOD: '2026', ID: 'Q', TITLE: 'native parent' }],
    ['LINE_EDIT', { YEAR: '2026', OWNER: 'Q', SEQ: '3', TEXT: 'native link' }],
  ] as const) {
    expect(
      (
        await page.request.post(base + '/execute/' + fn + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  }
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByRole('button', { name: /Imported header.*VIEW/ }).click();
  const region = page.getByRole('region', { name: '明細定義 2', exact: true });
  const field = region.getByLabel('LINES.TEXT のオプション', { exact: true });
  const before = await field.inputValue();
  await field.fill(before + ',CAPTION(native caption)');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await reloadSettled(page);
  await page.getByRole('button', { name: /Imported header.*VIEW/ }).click();
  await expect(field).toHaveValue(before + ',CAPTION(native caption)');
  await page.getByRole('button', { name: '実行に適用', exact: true }).click();
  await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
  await page.getByRole('link', { name: 'アプリを実行', exact: true }).click();
  await page.getByRole('button', { name: /Imported header.*VIEW/ }).click();
  await page.getByRole('button', { name: /native parent/ }).click();
  const header = page.getByRole('dialog', { name: 'Imported header', exact: true });
  await header.getByRole('tab', { name: 'Linked', exact: true }).click();
  await expect(header.getByRole('button', { name: '行の処理を開く', exact: true })).toHaveCount(0);
  await header.getByRole('button', { name: 'native link', exact: true }).click();
  await settled(page);
  const child = page.getByRole('dialog', { name: 'Line edit', exact: true });
  await expect(child).toBeVisible();
  await child.getByRole('button', { name: '閉じる', exact: true }).first().click();
  await expect(header.getByRole('tab', { name: 'Linked', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await reloadSettled(page);
  await expect(header.getByRole('button', { name: 'native link', exact: true })).toBeVisible();
  await header.getByRole('button', { name: '終了する', exact: true }).click();
  await expect(header).toHaveCount(0);
});
