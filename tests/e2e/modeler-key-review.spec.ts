import { expect, test, type Page } from './support/owner-test';
import { newDocument, newTable, newField } from '@xtea/model';
import { reloadSettled } from './support/settle';

async function runtimeEditor(page: Page, idless: boolean) {
  const doc = newDocument('runtime', 'R', 'Runtime keys');
  const table = newTable('T', 'Independent table');
  table.fields = ['a', 'b', 'c'].map((id) => ({ ...newField(id, id), nullable: false }));
  table.keys = [
    { type: 'PK', fields: ['a'], ...(idless ? {} : { id: 'primary' }) },
    { type: 'SK', fields: ['b'], ...(idless ? {} : { id: 'secondary' }) },
    { type: 'XK', fields: ['c'], ...(idless ? {} : { id: 'index' }) },
  ];
  doc.tables = [table];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Key review regression' } })
  ).json();
  const api = '/api/projects/' + project.id + '/application';
  expect(
    (
      await page.request.put(api, {
        data: { revision: 0, definition: { formatVersion: 2, documents: [doc], mappings: [] } },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/editor');
  await page.getByText('キー・参照を編集', { exact: true }).click();
  return { api, editor: page.getByRole('group', { name: 'キー・参照の編集', exact: true }) };
}

async function save(page: Page) {
  const response = page.waitForResponse(
    (r) => r.request().method() === 'PUT' && r.url().endsWith('/application'),
  );
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  expect((await response).ok()).toBe(true);
  await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
}

test('RV-02: runtime Editor can delete an independent PK and recreate it with a new identity', async ({
  page,
}) => {
  const { api, editor } = await runtimeEditor(page, false);
  await editor
    .getByRole('region', { name: 'キー 1', exact: true })
    .getByRole('button', { name: 'キーを削除', exact: true })
    .click();
  await save(page); // A draft without a PK is allowed; runtime apply still requires one.
  await editor.getByRole('button', { name: 'PKキーを追加', exact: true }).click();
  await editor.getByLabel('キー 3の項目', { exact: true }).fill('a');
  await save(page);
  const saved = await (await page.request.get(api)).json();
  const primary = saved.definition.documents[0].tables[0].keys.find(
    (key: { type: string }) => key.type === 'PK',
  );
  expect(primary.fields).toEqual(['a']);
  expect(primary.id).toBeTruthy();
  expect(primary.id).not.toBe('primary');
  expect(saved.activeRevision).toBeNull();
  await reloadSettled(page);
  await page.getByText('キー・参照を編集', { exact: true }).click();
  await expect(editor.getByLabel('キー 3の項目', { exact: true })).toHaveValue('a');
});

test('RV-03: runtime Editor reorders ID-less legacy keys and then deletes/adds without assigning positional identities', async ({
  page,
}) => {
  const { api, editor } = await runtimeEditor(page, true);
  await editor
    .getByRole('region', { name: 'キー 3', exact: true })
    .getByRole('button', { name: 'キーを前へ', exact: true })
    .click();
  await save(page);
  const reordered = await (await page.request.get(api)).json();
  expect(reordered.definition.documents[0].tables[0].keys).toEqual([
    { type: 'PK', fields: ['a'] },
    { type: 'XK', fields: ['c'] },
    { type: 'SK', fields: ['b'] },
  ]);
  await reloadSettled(page);
  await page.getByText('キー・参照を編集', { exact: true }).click();
  await editor
    .getByRole('region', { name: 'キー 2', exact: true })
    .getByRole('button', { name: 'キーを削除', exact: true })
    .click();
  await editor.getByRole('button', { name: 'XKキーを追加', exact: true }).click();
  await editor.getByLabel('キー 3の項目', { exact: true }).fill('c');
  await save(page);
  const saved = await (await page.request.get(api)).json();
  expect(saved.definition.documents[0].tables[0].keys).toEqual([
    { type: 'PK', fields: ['a'] },
    { type: 'SK', fields: ['b'] },
    { type: 'XK', fields: ['c'], id: expect.any(String) },
  ]);
  expect(saved.definition.documents[0].sourceTree).toBe('');
});
