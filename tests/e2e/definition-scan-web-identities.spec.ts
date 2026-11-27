import { expect, test, type Page } from './support/owner-test';
import { newScanNodes, webDuplicateScanNodes } from '../fixtures/definition-scan-nodes';
import { chooseFiles, reloadSettled } from './support/settle';

const scanner = (page: Page) => page.getByRole('region', { name: '編集定義を走査・置換' });
const bookmarks = (page: Page) =>
  page.getByRole('region', { name: 'エディタの全ノードの一時しおり' });

for (const kind of ['unique', 'duplicate'] as const) {
  test(`RV-02: metadata-free ${kind} import bookmarks survive unedited save without dirty-on-view`, async ({
    page,
  }) => {
    const definition = kind === 'unique' ? newScanNodes() : webDuplicateScanNodes();
    const input = definition.documents[0]!.functions.find((fn) => fn.id === 'R')!.fields;
    expect(input.every((row) => !row.editorIdentity && !row.sourceNodeId)).toBe(true);
    await page.goto('/');
    await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
    await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('Unedited identity save');
    await page.getByRole('button', { name: '作成する' }).click();
    await page.getByRole('link', { name: '画面・ルールを設計' }).click();
    const route = `/api/projects/${new URL(page.url()).hash.split('/')[2]}/application`;
    const initial = await (await page.request.get(route)).json();
    // Start with an older saved document, not an import-pending (already dirty) draft.
    expect(
      (
        await page.request.put(route, {
          data: { revision: initial.revision, definition },
        })
      ).ok(),
    ).toBe(true);
    const stored = await (await page.request.get(route)).json();
    expect(
      stored.definition.documents[0].functions.find((fn: { id: string }) => fn.id === 'R').fields,
    ).toEqual(input);
    await reloadSettled(page);
    const save = page.getByRole('button', { name: '設計を保存', exact: true });
    const undo = page.getByRole('button', { name: '定義を元に戻す', exact: true });
    const options = bookmarks(page)
      .getByLabel('しおり対象ノード')
      .locator('option')
      .filter({ hasText: /^function:R\/fields:web:/ });
    await expect(options).toHaveCount(input.length);
    await expect(save).toBeDisabled();
    await expect(undo).toBeDisabled();
    await bookmarks(page)
      .getByLabel('しおり対象ノード')
      .selectOption((await options.allTextContents())[0]!);
    await bookmarks(page).getByRole('button', { name: '設定', exact: true }).nth(0).click();
    await bookmarks(page).getByRole('button', { name: 'ジャンプ' }).nth(0).click();
    await expect(save).toBeDisabled();
    await expect(undo).toBeDisabled();
    await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
    const untouched = await (await page.request.get(route)).json();
    expect(untouched).toEqual(stored);

    await chooseFiles(page.getByLabel('Web定義をインポート'), {
      name: 'metadata-free.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(definition)),
    });
    await expect(save).toBeEnabled();
    await expect(options).toHaveCount(input.length);
    const owners = await options.allTextContents();
    for (const [index, owner] of owners.entries()) {
      await bookmarks(page).getByLabel('しおり対象ノード').selectOption(owner);
      await bookmarks(page).getByRole('button', { name: '設定', exact: true }).nth(index).click();
    }
    // No definition text, name, options, or order edits before this ordinary save.
    await expect(undo).toBeDisabled();
    const request = page.waitForRequest(
      (request) => request.url().endsWith(route) && request.method() === 'PUT',
    );
    await save.click();
    await expect(save).toBeDisabled();
    await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
    for (const [index, owner] of owners.entries()) {
      const jump = bookmarks(page).getByRole('button', { name: 'ジャンプ' }).nth(index);
      await expect(jump).toBeEnabled();
      await jump.click();
      await expect(
        bookmarks(page).getByRole('region', { name: 'しおりの現在の定義ノード' }),
      ).toContainText(owner);
      await expect(scanner(page).getByLabel('走査結果の本文')).toHaveValue(input[index]!.caption!);
    }
    await expect(bookmarks(page).getByRole('status')).toHaveCount(0);
    const submitted = (await request).postDataJSON().definition;
    const saved = await (await page.request.get(route)).json();
    for (const persisted of [submitted, saved.definition]) {
      const doc = persisted.documents[0];
      const rows = doc.functions.find((fn: { id: string }) => fn.id === 'R').fields;
      expect(rows.map((row: { editorIdentity: string }) => row.editorIdentity)).toEqual(
        owners.map((owner) => owner.split(':web:')[1]),
      );
      expect(
        rows.map(({ editorIdentity: _identity, ...row }: { editorIdentity: string }) => row),
      ).toEqual(input);
      expect(doc.sourceTree).toBe(definition.documents[0]!.sourceTree);
      expect(doc.sourceHash).toBe(definition.documents[0]!.sourceHash);
    }
    await expect(undo).toBeDisabled();
    await reloadSettled(page);
    await expect(options).toHaveText(owners);
    await expect(save).toBeDisabled();
    // Session-local slots reset on reload, but their persisted targets do not change.
    for (const [index, owner] of owners.entries()) {
      await bookmarks(page).getByLabel('しおり対象ノード').selectOption(owner);
      await bookmarks(page).getByRole('button', { name: '設定', exact: true }).nth(index).click();
      await bookmarks(page).getByRole('button', { name: 'ジャンプ' }).nth(index).click();
      await expect(scanner(page).getByLabel('走査結果の本文')).toHaveValue(input[index]!.caption!);
    }
    await expect(save).toBeDisabled();
    await expect(undo).toBeDisabled();
  });
}

for (const kind of ['filter', 'tabfield'] as const) {
  test(`RV-01: Web duplicate ${kind} scan/selected replace/bookmarks survive rename/reorder/delete/save/reload`, async ({
    page,
  }) => {
    const definition = webDuplicateScanNodes();
    const doc = definition.documents[0]!;
    if (kind === 'filter') doc.functions.find((fn) => fn.id === 'L')!.filters = [];
    const fnId = kind === 'filter' ? 'L' : 'R';
    const collection = kind === 'filter' ? 'filters' : 'fields';
    const title = kind === 'filter' ? '検索項目' : '入力・詳細の項目';
    await page.goto('/');
    await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
    await page
      .getByRole('textbox', { name: 'プロジェクト名 必須' })
      .fill('Web duplicate screen fields');
    await page.getByRole('button', { name: '作成する' }).click();
    await page.getByRole('link', { name: '画面・ルールを設計' }).click();
    await chooseFiles(page.getByLabel('Web定義をインポート'), {
      name: 'duplicates.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(definition)),
    });
    await page
      .locator('.function-browser')
      .getByRole('button', { name: new RegExp(`\\b${fnId}\\b`) })
      .click();
    const fields = page
      .locator('#definition-function-editor .screen-fields')
      .filter({ has: page.getByRole('heading', { name: title, exact: true }) });
    if (kind === 'filter') {
      // This is an ordinary supported UI action, not a malformed JSON-only duplicate.
      await fields.getByLabel('検索項目を追加', { exact: true }).selectOption('T.V');
      await fields.getByLabel('検索項目を追加', { exact: true }).selectOption('T.V');
      await fields
        .getByLabel('T.V のオプション', { exact: true })
        .nth(0)
        .fill('CAPTION(Needle first)');
      await fields
        .getByLabel('T.V のオプション', { exact: true })
        .nth(1)
        .fill('CAPTION(Needle second)');
    }
    await scanner(page).getByLabel('定義走査の検索文字列').fill('Needle');
    const captions = scanner(page)
      .getByRole('list', { name: '定義走査の結果' })
      .getByRole('button')
      .filter({
        hasText: new RegExp(`^function:${fnId}/${collection}:.* · FieldOptions_CAPTION ·`),
      });
    await expect(captions).toHaveCount(2);
    const owners = (await captions.allTextContents()).map((text) => text.split(' · ')[0]!);
    expect(new Set(owners).size).toBe(2);
    for (const [index, owner] of owners.entries()) {
      expect(owner).toMatch(new RegExp(`^function:${fnId}/${collection}:web:`));
      await bookmarks(page).getByLabel('しおり対象ノード').selectOption(owner);
      await bookmarks(page).getByRole('button', { name: '設定', exact: true }).nth(index).click();
    }
    await scanner(page).getByLabel('定義走査の置換文字列').fill('Picked');
    await scanner(page).getByRole('button', { name: '置換をプレビュー', exact: true }).click();
    for (const choice of await scanner(page)
      .getByRole('list', { name: '定義置換のプレビュー' })
      .getByRole('checkbox')
      .all()) {
      if ((await choice.getAttribute('aria-label')) !== `${owners[1]} FieldOptions_CAPTION を置換`)
        await choice.uncheck();
    }
    await scanner(page).getByRole('button', { name: 'プレビューした置換を下書きに反映' }).click();
    await bookmarks(page).getByRole('button', { name: 'ジャンプ' }).nth(0).click();
    await expect(scanner(page).getByLabel('走査結果の本文')).toHaveValue('Needle first');
    await scanner(page).getByLabel('走査結果の本文').fill('Renamed first');
    await fields.getByRole('button', { name: 'T.V を上へ', exact: true }).nth(1).click();
    await expect(scanner(page).getByRole('status').filter({ hasText: '並べ替え' })).toBeVisible();
    await bookmarks(page).getByRole('button', { name: 'ジャンプ' }).nth(0).click();
    await expect(scanner(page).getByLabel('走査結果の本文')).toHaveValue('Renamed first');
    await bookmarks(page).getByRole('button', { name: 'ジャンプ' }).nth(1).click();
    await expect(scanner(page).getByLabel('走査結果の本文')).toHaveValue('Picked second');
    const route = `/api/projects/${new URL(page.url()).hash.split('/')[2]}/application`;
    await page.getByRole('button', { name: '設計を保存' }).click();
    await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
    const saved = await (await page.request.get(route)).json();
    const persisted = saved.definition.documents.find(
      (d: { kind: string }) => d.kind === 'runtime',
    );
    const rows = persisted.functions.find((fn: { id: string }) => fn.id === fnId)[collection];
    expect(rows.map((row: { caption: string }) => row.caption)).toEqual([
      'Picked second',
      'Renamed first',
    ]);
    expect(rows.map((row: { editorIdentity: string }) => row.editorIdentity)).toEqual([
      owners[1]!.split(':web:')[1],
      owners[0]!.split(':web:')[1],
    ]);
    expect(rows.every((row: { sourceNodeId?: string }) => row.sourceNodeId === undefined)).toBe(
      true,
    );
    expect(persisted.sourceTree).toBe('');
    if (kind === 'tabfield')
      expect(rows.map((row: { tab: string }) => row.tab)).toEqual(['two', 'one']);
    await reloadSettled(page);
    for (const [index, owner] of owners.entries()) {
      await bookmarks(page).getByLabel('しおり対象ノード').selectOption(owner);
      await bookmarks(page).getByRole('button', { name: '設定', exact: true }).nth(index).click();
    }
    await bookmarks(page).getByRole('button', { name: 'ジャンプ' }).nth(0).click();
    await expect(scanner(page).getByLabel('走査結果の本文')).toHaveValue('Renamed first');
    await fields.getByRole('button', { name: 'T.V を削除', exact: true }).nth(1).click();
    await expect(bookmarks(page).getByRole('button', { name: 'ジャンプ' }).nth(0)).toBeDisabled();
    await expect(bookmarks(page).getByRole('status')).toContainText('削除');
    await bookmarks(page).getByRole('button', { name: 'ジャンプ' }).nth(1).click();
    await expect(scanner(page).getByLabel('走査結果の本文')).toHaveValue('Picked second');
    await page.getByRole('button', { name: '設計を保存' }).click();
    await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
    await reloadSettled(page);
    await scanner(page).getByLabel('定義走査の検索文字列').fill('Picked');
    await expect(captions).toHaveCount(1);
    expect((await captions.allTextContents())[0]).toContain(owners[1]);
    await expect(
      bookmarks(page)
        .getByLabel('しおり対象ノード')
        .locator('option')
        .filter({ hasText: owners[0] }),
    ).toHaveCount(0);
  });
}
