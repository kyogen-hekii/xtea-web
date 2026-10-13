import { expect, test, type Page, type Locator } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  importedReferenceEditorFixture,
  referenceEditorFixture,
} from '../fixtures/reference-editor';
import type { ApplicationDefinition } from '@xtea/model';

async function typeComposite(control: Locator, text: string) {
  const separator = text.indexOf(';');
  await control.fill('');
  await control.pressSequentially(text.slice(0, separator + 1));
  await expect(control).toHaveValue(text.slice(0, separator + 1)); // trailing delimiter survives
  await control.pressSequentially(text.slice(separator + 1));
  await expect(control).toHaveValue(text);
}

async function openReferenceEditor(page: Page) {
  await page.getByText('キー・参照を編集', { exact: true }).click();
  return page.getByRole('group', { name: 'キー・参照の編集', exact: true });
}

for (const imported of [false, true])
  test(`${imported ? 'imported' : 'Web'}: accessible composite reference/key editing, roundtrip, apply/run and conflict retention`, async ({
    page,
  }) => {
    const prefix = imported ? 'NativeRoutes' : 'Warehouse';
    const definition = imported
      ? importedReferenceEditorFixture(prefix)
      : referenceEditorFixture(prefix);
    const doc = definition.documents[0]!;
    const [entry, catalog, destination] = doc.tables;
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: prefix } })
    ).json();
    const base = '/api/projects/' + project.id;
    expect(
      (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/editor');
    let editor = await openReferenceEditor(page);
    if (!imported) {
      await editor.getByLabel('追加する参照先').selectOption(catalog!.id);
      await editor.getByRole('button', { name: '参照を追加', exact: true }).click();
    }
    let first = editor.getByRole('region', { name: '参照 1', exact: true });
    await first.getByLabel('参照先テーブル', { exact: true }).selectOption(catalog!.id);
    await first.getByLabel('参照別名').fill('catalog');
    // Explicit order is positional, not matching field names.
    await typeComposite(
      first.getByLabel('対応元キー'),
      entry!.id + '.CODE;' + entry!.id + '.TENANT',
    );
    await typeComposite(first.getByLabel('対応先キー'), 'TOKEN;SPACE');
    await typeComposite(first.getByLabel('取得項目'), 'NUMBER;REGION');
    await first.getByLabel('存在任意 Optional').check();
    await editor.getByLabel('追加する参照先').selectOption(destination!.id);
    await editor.getByRole('button', { name: '参照を追加', exact: true }).click();
    let second = editor.getByRole('region', { name: '参照 2', exact: true });
    await second.getByLabel('参照別名').fill('destination');
    await second.getByLabel('対応元キー').fill('catalog.NUMBER;catalog.REGION');
    await second.getByLabel('対応先キー').fill('NO;ZONE');
    await second.getByLabel('取得項目').fill('NAME');
    await second.getByLabel('存在任意 Optional').check();
    await second.getByLabel('参照の固定条件').fill("STATE = 'active'");
    await second.getByRole('button', { name: '参照を前へ', exact: true }).click();
    await expect(
      editor
        .getByText('参照元の別名は先行する参照にしてください: catalog', { exact: true })
        .first(),
    ).toBeVisible();
    await editor
      .getByRole('region', { name: '参照 1', exact: true })
      .getByRole('button', { name: '参照を後へ' })
      .click();
    // Add/remove a separate reference, without erasing the imported one's identity/extension.
    await editor.getByRole('button', { name: '参照を追加', exact: true }).click();
    await editor
      .getByRole('region', { name: '参照 3', exact: true })
      .getByRole('button', { name: '参照を削除' })
      .click();
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
    const saved = await (await page.request.get(base + '/application')).json();
    const savedTable = saved.definition.documents[0].tables[0];
    const identities = savedTable.references.map((ref: { id: string }) => ref.id);
    if (imported) {
      expect(savedTable.references[0].attributes.Future).toBe('reference');
      expect(saved.definition.documents[0].sourceTree).toBe(doc.sourceTree);
    }
    await page.reload();
    editor = await openReferenceEditor(page);
    first = editor.getByRole('region', { name: '参照 1', exact: true });
    second = editor.getByRole('region', { name: '参照 2', exact: true });
    await expect(first.getByLabel('対応元キー')).toHaveValue(
      entry!.id + '.CODE;' + entry!.id + '.TENANT',
    );
    await expect(second.getByLabel('対応先キー')).toHaveValue('NO;ZONE');
    // Invalid mappings are saved as a diagnosable draft, and inputs survive reload/correction.
    await second.getByLabel('対応先キー').fill('NO');
    await expect(
      second.getByText('複合参照キーの対応数が一致しません。', { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
    await page.reload();
    editor = await openReferenceEditor(page);
    await expect(
      editor.getByRole('region', { name: '参照 2', exact: true }).getByLabel('対応先キー'),
    ).toHaveValue('NO');
    await editor
      .getByRole('region', { name: '参照 2', exact: true })
      .getByLabel('対応先キー')
      .fill('NO;ZONE');
    await page.getByLabel('キー・参照のテーブル').selectOption(catalog!.id);
    editor = page.getByRole('group', { name: 'キー・参照の編集', exact: true });
    await typeComposite(editor.getByLabel('キー 1の項目'), 'TOKEN;SPACE');
    await editor.getByRole('button', { name: 'SKキーを追加' }).click();
    await editor.getByLabel('キー 2の項目').fill('NUMBER;REGION');
    await editor
      .getByRole('region', { name: 'キー 2', exact: true })
      .getByRole('button', { name: 'キーを削除' })
      .click();
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '定義をエクスポート', exact: true }).click();
    const exported: ApplicationDefinition = JSON.parse(
      readFileSync((await (await download).path())!, 'utf8'),
    );
    expect(exported.documents[0]!.tables[0]!.references.map((ref) => ref.id)).toEqual(identities);
    expect(exported.documents[0]!.tables[1]!.keys[0]!.fields).toEqual(['TOKEN', 'SPACE']);
    if (imported) expect(exported.documents[0]!.sourceTree).toBe(doc.sourceTree);
    await page.getByRole('button', { name: '実行に適用', exact: true }).click();
    await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
    const state = await (await page.request.get(base + '/application')).json();
    const create = async (fn: string, values: Record<string, string>) =>
      expect(
        (
          await page.request.post(base + '/execute/' + fn + '/records', {
            data: { definitionRevision: state.revision, values },
          })
        ).ok(),
      ).toBe(true);
    await create(catalog!.id + '_Edit', { SPACE: 'N', TOKEN: 'A', REGION: 'west', NUMBER: '9' });
    await create(destination!.id + '_Edit', {
      ZONE: 'west',
      NO: '9',
      NAME: 'arrived',
      STATE: 'active',
    });
    await create(entry!.id + '_Edit', { ID: 'one', TENANT: 'N', CODE: 'A' });
    await page.getByRole('button', { name: new RegExp(prefix + '_Browse.*XF100') }).click();
    await expect(page.getByRole('cell', { name: 'arrived', exact: true })).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: '閉じる', exact: true }).click();
    await page.getByRole('link', { name: '画面・ルールを設計', exact: true }).click();
    await page.reload();
    editor = await openReferenceEditor(page);
    await editor
      .getByRole('region', { name: '参照 2', exact: true })
      .getByLabel('参照別名')
      .fill('my-unsaved-alias');
    const concurrent = await (await page.request.get(base + '/application')).json();
    concurrent.definition.documents[0].attributes.Concurrent = 'keep';
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: concurrent.revision, definition: concurrent.definition },
        })
      ).ok(),
    ).toBe(true);
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(
      page.getByText('別の画面で設計が変更されています。', { exact: false }),
    ).toBeVisible();
    await expect(
      editor.getByRole('region', { name: '参照 2', exact: true }).getByLabel('参照別名'),
    ).toHaveValue('my-unsaved-alias');
  });

test('design-only reference editing saves without database apply', async ({ page }) => {
  const definition = referenceEditorFixture('DesignOnly');
  const doc = definition.documents[0]!;
  doc.kind = 'design';
  doc.functions = [];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Design refs' } })
  ).json();
  const base = '/api/projects/' + project.id;
  await page.request.put(base + '/application', { data: { revision: 0, definition } });
  await page.goto('/#/projects/' + project.id + '/modeler');
  await page.locator(`.react-flow__node[data-id="${doc.tables[0]!.id}"]`).click();
  const editor = page.getByRole('group', { name: 'キー・参照の編集', exact: true });
  await editor.getByLabel('追加する参照先').selectOption(doc.tables[1]!.id);
  await editor.getByRole('button', { name: '参照を追加', exact: true }).click();
  await editor.getByLabel('参照別名').fill('design-alias');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByText('設計を保存しました。', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: '実行に適用', exact: true })).toBeDisabled();
  await page.reload();
  await page.locator(`.react-flow__node[data-id="${doc.tables[0]!.id}"]`).click();
  await expect(page.getByLabel('参照別名')).toHaveValue('design-alias');
  expect((await (await page.request.get(base + '/application')).json()).activeRevision).toBeNull();
});
