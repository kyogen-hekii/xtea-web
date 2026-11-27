import { expect, test, type Page } from './support/owner-test';
import { definitionScanEntries } from '@xtea/model';
import { newScanNodes, scanNodesXml } from '../fixtures/definition-scan-nodes';
import { chooseFiles, reloadSettled } from './support/settle';

const scanner = (page: Page) => page.getByRole('region', { name: '編集定義を走査・置換' });
const bookmarks = (page: Page) =>
  page.getByRole('region', { name: 'エディタの全ノードの一時しおり' });

for (const kind of ['native', 'new'] as const) {
  test(`${kind}: E11 node navigation/edit/bookmark/replace, saved versus active, reload and narrow screen`, async ({
    page,
  }) => {
    await page.goto('/');
    if (kind === 'native') {
      await page.getByRole('button', { name: '旧X-TEAを取り込む', exact: true }).click();
      await chooseFiles(page.getByLabel('取り込む定義ファイル'), {
        name: 'nodes.xeaf',
        mimeType: 'application/xml',
        buffer: Buffer.from(scanNodesXml),
      });
      await page
        .getByRole('textbox', { name: 'プロジェクト名 必須', exact: true })
        .fill('Native scan nodes');
      await page.getByRole('button', { name: '取り込む', exact: true }).click();
    } else {
      await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
      await page.getByRole('textbox', { name: 'プロジェクト名 必須' }).fill('New scan nodes');
      await page.getByRole('button', { name: '作成する' }).click();
    }
    await page.getByRole('link', { name: '画面・ルールを設計' }).click();
    if (kind === 'new') {
      await chooseFiles(page.getByLabel('Web定義をインポート'), {
        name: 'new-nodes.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(newScanNodes())),
      });
      // Explicit import/save persists additive identities without a content-edit workaround.
      await page.getByRole('button', { name: '設計を保存' }).click();
      await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
    }
    const route = `/api/projects/${new URL(page.url()).hash.split('/')[2]}/application`;
    const before = await (await page.request.get(route)).json();
    const doc = before.definition.documents.find((d: { kind: string }) => d.kind === 'runtime');
    const entries = definitionScanEntries(doc);
    const targets = [
      entries.find(
        (row) =>
          row.owner.startsWith('function:B/batchFields:') &&
          row.attribute === 'FieldOptions_CAPTION',
      )!,
      entries.find((row) => row.owner.startsWith('function:R/tab:'))!,
      entries.find(
        (row) =>
          row.owner.startsWith('function:R/fields:') &&
          row.text.includes('東京 tabfield') &&
          row.attribute === 'FieldOptions_CAPTION',
      )!,
      entries.find((row) => row.owner.startsWith('function:P/phrase:'))!,
      entries.find((row) => row.owner.startsWith('function:H/phrase:'))!,
      entries.find(
        (row) => row.owner.startsWith('function:H/detail:') && row.attribute === 'Caption',
      )!,
      entries.find(
        (row) =>
          row.owner.startsWith('function:H/detail:') &&
          row.owner.includes('/columns:') &&
          row.attribute === 'FieldOptions_CAPTION',
      )!,
      entries.find(
        (row) =>
          row.owner.startsWith('function:A/addRowList/columns:') &&
          row.attribute === 'FieldOptions_CAPTION',
      )!,
      entries.find(
        (row) =>
          row.owner.startsWith('function:A/addRowList/button:') && row.attribute === 'caption',
      )!,
    ];
    await scanner(page).getByLabel('定義走査の検索文字列').fill('東京');
    for (const [index, entry] of targets.entries()) {
      expect(entry).toBeDefined();
      await scanner(page)
        .getByRole('list', { name: '定義走査の結果' })
        .getByRole('button')
        .filter({ hasText: `${entry.owner} · ${entry.attribute} ·` })
        .first()
        .click();
      await expect(scanner(page).getByLabel('走査結果の本文')).toHaveValue(entry.text);
      await bookmarks(page).getByLabel('しおり対象ノード').selectOption(entry.owner);
      await bookmarks(page).getByRole('button', { name: '設定', exact: true }).nth(index).click();
      await scanner(page).getByLabel('走査結果の本文').fill(entry.text.replaceAll('東京', '京都'));
      await bookmarks(page).getByRole('button', { name: 'ジャンプ' }).nth(index).click();
      if (index === 3) {
        await page.getByRole('button', { name: '句 2 を上へ', exact: true }).click();
        await expect(
          scanner(page).getByRole('status').filter({ hasText: '並べ替え' }),
        ).toBeVisible();
        await bookmarks(page).getByRole('button', { name: 'ジャンプ' }).nth(index).click();
        await expect(scanner(page).getByLabel('走査結果の本文')).toHaveValue('京都 phrase');
      }
      await expect(
        bookmarks(page).getByRole('region', { name: 'しおりの現在の定義ノード' }),
      ).toContainText('京都');
      // Every jump reselects the live canonical text, including repeat jumps to the same owner.
      await scanner(page).getByLabel('定義走査の検索文字列').fill('absent');
      await expect(scanner(page).getByLabel('走査結果の本文')).toHaveCount(0);
      await bookmarks(page).getByRole('button', { name: 'ジャンプ' }).nth(index).click();
      await expect(scanner(page).getByLabel('走査結果の本文')).toHaveValue(
        entry.text.replaceAll('東京', '京都'),
      );
      await scanner(page).getByLabel('定義走査の検索文字列').fill('東京');
    }
    await page.locator('.function-browser').getByRole('button', { name: /\bP\b/ }).click();
    await page.getByRole('button', { name: '句 2 を削除', exact: true }).click();
    await expect(bookmarks(page).getByRole('button', { name: 'ジャンプ' }).nth(3)).toBeDisabled();
    await expect(bookmarks(page).getByRole('status')).toContainText('削除');
    // Canonical Descriptions is available after E04; native Remarks remains a separate editable value.
    await scanner(page)
      .getByRole('list', { name: '定義走査の結果' })
      .getByRole('button')
      .filter({ hasText: 'group:G · Descriptions ·' })
      .click();
    await scanner(page).getByLabel('走査結果の本文').fill('京都 description');
    await scanner(page).getByLabel('定義走査の置換文字列').fill('大阪');
    await scanner(page).getByRole('button', { name: '置換をプレビュー' }).click();
    await scanner(page).getByRole('button', { name: 'プレビューした置換を下書きに反映' }).click();
    await expect(scanner(page).getByRole('status')).toContainText('0 箇所');
    const unsaved = await (await page.request.get(route)).json();
    expect(unsaved.definition).toEqual(before.definition);
    await page.setViewportSize({ width: 390, height: 844 });
    await scanner(page).scrollIntoViewIfNeeded();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true);
    await page.getByRole('button', { name: '設計を保存' }).click();
    await expect(page.getByText('未保存の変更あり')).toHaveCount(0);
    const saved = await (await page.request.get(route)).json();
    const after = saved.definition.documents.find((d: { kind: string }) => d.kind === 'runtime');
    expect(saved.activeRevision).toBe(before.activeRevision);
    expect(saved.revision).not.toBe(before.revision);
    expect(after.sourceTree).toBe(doc.sourceTree);
    expect(after.sourceHash).toBe(doc.sourceHash);
    expect(
      after.functions.find((fn: { id: string }) => fn.id === 'B').batchFields[0],
    ).toMatchObject({ caption: '京都 batch' });
    expect(after.groups[0].description).toBe('京都 description');
    expect(
      after.functions
        .find((fn: { id: string }) => fn.id === 'P')
        .phrases.map((p: { attributes: { Value: string } }) => p.attributes.Value),
    ).toEqual(['大阪 second']);
    if (kind === 'native')
      expect(after.groups[0].attributes).toMatchObject({
        Descriptions: '京都 description',
        Future: 'group',
      });
    await reloadSettled(page);
    await scanner(page).getByLabel('定義走査の検索文字列').fill('京都');
    await scanner(page)
      .getByRole('list', { name: '定義走査の結果' })
      .getByRole('button')
      .filter({ hasText: `${targets[0]!.owner} · FieldOptions ·` })
      .click();
    await expect(scanner(page).getByLabel('走査結果の本文')).toHaveValue(
      /CAPTION\(京都 batch\).*COMMENT\(大阪/,
    );
    await expect(bookmarks(page).getByRole('button', { name: 'ジャンプ' }).first()).toBeDisabled();
    await page.getByRole('button', { name: '実行に適用', exact: true }).click();
    await page.getByRole('button', { name: 'バックアップして適用', exact: true }).click();
    await expect
      .poll(async () => (await (await page.request.get(route)).json()).activeRevision)
      .toBe(saved.revision);
  });
}
