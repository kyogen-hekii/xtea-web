import { readFile } from 'node:fs/promises';
import { expect, test } from './support/owner-test';
import { reloadSettled, settled } from './support/settle';

for (const [kind, utf32] of [
  ['design', false],
  ['runtime', false],
  ['runtime', true],
] as const) {
  test(`${kind}${utf32 ? ' UTF-32' : ''}: saves edited native values, downloads the edited format and leaves original bytes immutable`, async ({
    page,
  }) => {
    const extension = kind === 'design' ? 'xead' : 'xeaf';
    const fieldId = kind === 'design' ? '3' : 'A';
    const tableId = kind === 'design' ? '2' : 'T';
    const system =
      kind === 'design'
        ? '<System Name="Design"><Subsystem ID="1"/><TableType ID="1" Name="Entity"/><DataType ID="1" Name="Text" BasicType="String" Length="20" Decimal="0"/><Table ID="2" Name="Table" SubsystemID="1" TableTypeID="1"><TableField ID="3" Name="Before" DataTypeID="1" SortKey="0010" Extra="keep"><Unknown/></TableField><TableKey ID="1" Type="PK"><TableKeyField FieldID="3" SortKey="0010"/></TableKey></Table><Future Flag="root"/></System>'
        : '<System Name="Runtime"><Subsystem ID="S"/><Table ID="T" Name="Table" SubsystemID="S"><Field ID="A" Name="Before" Type="BYTEA" Size="0" ByteaTypeField="EXT" Extra="keep"><Unknown/></Field><Field ID="EXT" Name="Extension" Type="CHAR" Size="8"/></Table><Future Flag="root"/></System>';
    const xml =
      '<?extension keep?>\n' +
      system.replace('<Unknown/>', '<Unknown><![CDATA[<x>&y]]></Unknown>') +
      '\n<!--outside-->';
    const originalBytes = utf32
      ? Buffer.concat(
          [...('\uFEFF' + xml)].map((c) => {
            const word = Buffer.alloc(4);
            word.writeUInt32LE(c.codePointAt(0)!);
            return word;
          }),
        )
      : Buffer.from(xml);
    const created = await page.request.post('/api/imports', {
      data: {
        name: 'Edited export',
        files: [{ name: `original.${extension}`, base64: originalBytes.toString('base64') }],
      },
    });
    expect(created.ok()).toBe(true);
    const { project } = await created.json();
    await page.goto(`/#/projects/${project.id}/modeler`);
    const picker = page.getByLabel('テーブル定義を選ぶ');
    await expect(picker).toBeVisible();
    const tableOption = await picker
      .locator('option')
      .filter({ hasText: `Table (${tableId})` })
      .getAttribute('value');
    await picker.selectOption(tableOption!);
    await page.locator('.table-editor .field-definition').first().locator('summary').click();
    const downloadButton = page.getByRole('button', {
      name: '保存版を旧形式でダウンロード',
      exact: true,
    });
    await page.getByLabel(`${fieldId} の項目名`, { exact: true }).fill('Edited 日本語');
    if (kind === 'runtime') {
      await page.getByLabel('A の型', { exact: true }).selectOption('BLOB');
      await page.getByLabel('A のBYTEA型項目', { exact: true }).fill('EXT');
    }
    await expect(downloadButton).toBeDisabled();
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('設計を保存しました');
    await reloadSettled(page);
    await expect(downloadButton).toBeEnabled();
    const downloaded = page.waitForEvent('download');
    await downloadButton.click();
    const file = await downloaded;
    expect(file.suggestedFilename()).toBe(`edited.${extension}`);
    const bytes = await readFile((await file.path())!);
    if (utf32) expect(bytes.subarray(0, 4)).toEqual(originalBytes.subarray(0, 4));
    const decoded = utf32
      ? Array.from({ length: bytes.length / 4 }, (_, i) =>
          String.fromCodePoint(bytes.readUInt32LE(i * 4)),
        ).join('')
      : bytes.toString('utf8');
    expect(decoded).toContain('Name="Edited 日本語"');
    expect(decoded).toContain('Extra="keep"');
    expect(decoded).toContain('<?extension keep?>');
    expect(decoded).toContain('<Unknown><![CDATA[<x>&y]]></Unknown>');
    expect(decoded).toContain('<!--outside-->');
    expect(decoded).toContain('<Future Flag="root"');
    const roundResponse = await page.request.post('/api/imports', {
      data: {
        name: 'Export round trip',
        files: [{ name: `round.${extension}`, base64: bytes.toString('base64') }],
      },
    });
    expect(roundResponse.ok()).toBe(true);
    const roundProject = (await roundResponse.json()).project;
    const round = await (
      await page.request.get(`/api/projects/${roundProject.id}/application`)
    ).json();
    expect(round.definition.documents[0].tables[0].fields[0]).toMatchObject({
      name: 'Edited 日本語',
      ...(kind === 'runtime' ? { type: 'BLOB', attributes: { ByteaTypeField: 'EXT' } } : {}),
    });
    const current = await (
      await page.request.get(`/api/projects/${project.id}/application`)
    ).json();
    const original = await page.request.get(
      `/api/projects/${project.id}/legacy/${current.definition.documents[0].id}/original`,
    );
    expect(await original.body()).toEqual(originalBytes);
    const jsonDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: '定義をエクスポート', exact: true }).click();
    expect((await jsonDownload).suggestedFilename()).toBe('xtea-definition.json');
    await settled(page);
  });
}

test('Web-created runtime definitions download and reimport without native provenance', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: '新規プロジェクト', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'プロジェクト名 必須', exact: true })
    .fill('Web native export');
  await page.getByRole('button', { name: '作成する', exact: true }).click();
  await page.getByRole('button', { name: 'テーブルを追加', exact: true }).click();
  await page.getByLabel('テーブル名', { exact: true }).fill('Created Table');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  await page.getByRole('button', { name: '保存版を旧形式でダウンロード', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Subsystem owner');
  const id = /#\/projects\/([^/]+)/.exec(page.url())![1]!;
  const saved = await (await page.request.get(`/api/projects/${id}/application`)).json();
  const runtime = saved.definition.documents.find(
    (document: { kind: string }) => document.kind === 'runtime',
  );
  runtime.groups.push({ id: 'WEB', name: 'Web application' });
  for (const owner of [...runtime.tables, ...runtime.functions]) owner.group = 'WEB';
  const assigned = await page.request.put(`/api/projects/${id}/application`, {
    data: { revision: saved.revision, definition: saved.definition },
  });
  expect(assigned.ok()).toBe(true);
  await reloadSettled(page);
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: '旧形式をUTF-8でダウンロード', exact: true }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe('edited.xeaf');
  const bytes = await readFile((await download.path())!);
  const imported = await page.request.post('/api/imports', {
    data: {
      name: 'Web round trip',
      files: [{ name: 'web.xeaf', base64: bytes.toString('base64') }],
    },
  });
  expect(imported.ok()).toBe(true);
  const { project } = await imported.json();
  const state = await (await page.request.get(`/api/projects/${project.id}/application`)).json();
  expect(state.definition.documents[0].tables[0]).toMatchObject({
    name: 'Created Table',
    fields: [expect.objectContaining({ id: 'ID' })],
  });
});

test('unrepresentable CP932 edits show an error without a download; explicit UTF-8 remains available', async ({
  page,
}) => {
  const xml =
    '<?xml version="1.0" encoding="Shift_JIS"?><System Name="Encoding"><Subsystem ID="S"/><Table ID="T" Name="Table" SubsystemID="S"><Field ID="A" Name="Before" Type="VARCHAR" Size="20"/></Table></System>';
  const created = await page.request.post('/api/imports', {
    data: {
      name: 'Encoding',
      files: [{ name: 'encoding.xeaf', base64: Buffer.from(xml).toString('base64') }],
    },
  });
  expect(created.ok()).toBe(true);
  const { project } = await created.json();
  await page.goto(`/#/projects/${project.id}/modeler`);
  const picker = page.getByLabel('テーブル定義を選ぶ');
  const value = await picker
    .locator('option')
    .filter({ hasText: 'Table (T)' })
    .getAttribute('value');
  await picker.selectOption(value!);
  await page.locator('.table-editor .field-definition').first().locator('summary').click();
  await page.getByLabel('A の項目名', { exact: true }).fill('😀');
  await page.getByRole('button', { name: '設計を保存', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('設計を保存しました');
  const downloads: string[] = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  await page.getByRole('button', { name: '保存版を旧形式でダウンロード', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('cannot be represented');
  await settled(page);
  expect(downloads).toEqual([]);
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: '旧形式をUTF-8でダウンロード', exact: true }).click();
  const bytes = await readFile((await (await pending).path())!);
  expect(bytes.toString('utf8')).toContain('encoding="UTF-8"');
  expect(bytes.toString('utf8')).toContain('Name="😀"');
});
