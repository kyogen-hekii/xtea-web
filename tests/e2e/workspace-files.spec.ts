import { expect, test, type Page } from './support/runtime-test';
import { workspaceFilesFixture, workspaceBytes } from '../fixtures/workspace-files';
import { sessionExcelFixture } from '../fixtures/session-excel';
import { sessionXlsFixture } from '../fixtures/session-xls';
import { chooseFiles, reloadSettled, settled, startAndSettle } from './support/settle';
import { readRecords } from './support/read-records';
import { headerExecutionFixture, headerRule } from '../fixtures/header-execution';
import { recordSeedHeaders } from './support/record-seed';

async function prepare(page: Page, imported = false, script?: string) {
  const { project } = await (
    await page.request.post('/api/projects', {
      data: { name: imported ? 'Renamed imported workspace' : 'Web workspace' },
    })
  ).json();
  const base = '/api/projects/' + project.id,
    f = workspaceFilesFixture(imported ? 'RenamedFiles' : 'WebFiles', imported);
  if (script) f.root.scripts[0]!.text = script;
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
  expect(
    (
      await page.request.put(base + '/workspace', {
        data: { revision: 0, path: 'in/payload.bin', base64: workspaceBytes.toString('base64') },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.put(base + '/workspace', {
        data: { revision: 1, path: 'readme.txt', base64: Buffer.from('text').toString('base64') },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  return { base, f, id: project.id };
}
const chooser = (page: Page) =>
  page.getByRole('dialog', { name: '作業領域のファイルを選択', exact: true });
for (const imported of [false, true])
  test(`workspace chooser overloads, nested VM, reload, replay and byte effects (${imported ? 'renamed/imported' : 'Web-created'})`, async ({
    page,
  }) => {
    const { base, f } = await prepare(page, imported),
      errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
    const dialog = chooser(page);
    await expect(dialog.getByLabel('ファイルのパス')).toHaveValue('in/payload');
    await expect(
      dialog.getByRole('group', { name: '作業領域のファイル' }).getByRole('button'),
    ).toHaveText(['before.bin (11 bytes)', 'in/payload.bin (11 bytes)', 'readme.txt (4 bytes)']);
    await reloadSettled(page);
    await expect(dialog.getByLabel('ファイルのパス')).toHaveValue('in/payload');
    const run = (await (await page.request.get(base + '/execute')).json()).execution,
      url = base + '/execute/runs/' + run.id + '/reply';
    for (const payload of [
      { values: { path: '../outside' } },
      { values: { path: 'xtea://foreign/payload.bin' } },
      { values: { path: 'missing.bin' } },
      { values: { path: 'readme.txt', forged: true } },
      { choice: 0, values: { path: 'readme.txt' } },
      { stepId: '00000000-0000-4000-8000-000000000000', values: { path: 'readme.txt' } },
    ])
      expect(
        (
          await page.request.post(url, {
            data: { stepId: run.pending.stepId, cancel: false, ...payload },
          })
        ).ok(),
      ).toBe(false);
    const outsider = await page.context().browser()!.newContext();
    try {
      expect(
        (
          await outsider.request.post(url, {
            data: { stepId: run.pending.stepId, cancel: true, values: {} },
          })
        ).status(),
      ).toBe(404);
    } finally {
      await outsider.close();
    }
    const replyResponse = page.waitForResponse(
      (response) => response.url().endsWith('/reply') && response.request().method() === 'POST',
    );
    await dialog.getByRole('button', { name: '選択', exact: true }).click();
    const nested = await (await replyResponse).json();
    expect(nested.pending.stepId).not.toBe(run.pending.stepId);
    expect(nested.pending.dialog.extensions).toEqual(['txt']);
    await expect(
      dialog.getByRole('group', { name: '作業領域のファイル' }).getByRole('button'),
    ).toHaveText(['readme.txt (4 bytes)']);
    expect(
      (
        await page.request.post(url, {
          data: { stepId: run.pending.stepId, cancel: false, values: { path: 'in/payload' } },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(url, {
          data: { stepId: run.pending.stepId, cancel: false, values: { path: 'readme.txt' } },
        })
      ).status(),
    ).toBe(409);
    await reloadSettled(page);
    await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
    await expect(dialog.getByText('開始フォルダー:', { exact: false })).toContainText(
      'in / 拡張子: bin',
    );
    await reloadSettled(page);
    await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await expect(page.getByRole('status')).toContainText('Workspace flow completed');
    const finished = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
    expect(finished).toMatchObject({
      status: 'completed',
      result: { FIRST: 'xtea://project/in/payload.bin', NESTED: '', SECOND: '', EXISTS: true },
    });
    const bytes = await page.request.get(base + '/workspace/download?path=renamed.bin');
    expect(await bytes.body()).toEqual(workspaceBytes);
    expect(bytes.headers()['content-type']).toBe('application/octet-stream');
    expect(bytes.headers()['content-security-policy']).toContain('sandbox');
    const rows = await readRecords(
      page,
      base + '/execute/' + f.document.functions.find((fn) => fn.type === 'XF100')!.id + '/records',
      { settle: true },
    );
    expect(rows.total).toBe(0);
    expect(errors).toEqual([]);
  });
test('A04 XF300 chooser approval and cancel resume the header and return to its caller', async ({
  page,
}) => {
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Header chooser' } })
  ).json();
  const base = '/api/projects/' + project.id;
  const f = headerExecutionFixture('FileInquiry');
  f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.root.id] }];
  f.header.scripts.push(
    headerRule(
      `const chosen=session.showDialogToChooseFile('bin','<CURRENT>/in','payload');
      const cancelled=session.showDialogToChooseFile('txt');
      instance.returnMap.put('FILE',chosen); instance.returnMap.put('CANCELLED',cancelled);`,
      'AR',
      'AR()',
    ),
  );
  f.root.scripts[0]!.text +=
    "instance.returnMap.put('RETURN_MESSAGE','Returned from header chooser');";
  for (const response of [
    await page.request.put(base + '/application', {
      data: { revision: 0, definition: f.definition },
    }),
    await page.request.post(base + '/application/apply', {
      data: { revision: 1, documentId: f.document.id },
    }),
    await page.request.post(`${base}/execute/${f.edit.id}/records`, {
      headers: recordSeedHeaders(),
      data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'Header seed' } },
    }),
    await page.request.put(base + '/workspace', {
      data: { revision: 0, path: 'in/payload.bin', base64: 'AQI=' },
    }),
  ])
    expect(response.ok(), await response.text()).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = chooser(page);
  await expect(dialog.getByLabel('ファイルのパス')).toHaveValue('in/payload');
  await dialog.getByRole('button', { name: '選択', exact: true }).click();
  await expect(dialog.getByText('開始フォルダー:', { exact: false })).toContainText('txt');
  await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(page.getByRole('heading', { name: f.header.name, exact: true })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  const run = (await (await page.request.get(base + '/execute')).json()).execution;
  await page.getByRole('button', { name: '終了する', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Returned from header chooser');
  const finished = await page.request.get(base + '/execute/runs/' + run.id);
  expect(finished.ok()).toBe(true);
  expect(await finished.json()).toMatchObject({
    status: 'completed',
    result: { FILE: 'xtea://project/in/payload.bin', CANCELLED: '' },
  });
});

test('Driver saves a styled workbook edit without replacing formula and error cells', async ({
  page,
}) => {
  const { base } = await prepare(
    page,
    false,
    `
    const xls=session.createExcelFileOperator('legacy.xls');
    if(xls.getLastRowIndex(0)!==4 || xls.getValueAt(0,0,0)!=='日本') throw Error('legacy read');
    if(!xls.setValueAt(0,0,1,99.25) || !xls.commit()) throw Error('legacy save');
    const book=session.createExcelFileOperator('styled.xlsx');
    if(book.getValueAt(0,0,0)!=='' || book.getValueAt(0,0,1)!=='') throw Error('formula/error');
    if(!book.setValueAt(0,0,2,'WXYZ') || !book.commit()) throw Error('save');
    instance.returnMap.put('RETURN_MESSAGE','Saved '+book.getValueAt(0,0,2));
  `,
  );
  const upload = await page.request.put(base + '/workspace', {
    data: { revision: 2, path: 'styled.xlsx', base64: sessionExcelFixture().toString('base64') },
  });
  expect(upload.ok(), await upload.text()).toBe(true);
  const legacy = await page.request.put(base + '/workspace', {
    data: { revision: 3, path: 'legacy.xls', base64: sessionXlsFixture(true).toString('base64') },
  });
  expect(legacy.ok(), await legacy.text()).toBe(true);
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  await expect(page.getByText('Saved WXYZ', { exact: true }).first()).toBeVisible();
  const download = await page.request.get(base + '/workspace/download?path=styled.xlsx');
  expect(download.ok(), await download.text()).toBe(true);
  const bytes = await download.body();
  const xls = await page.request.get(base + '/workspace/download?path=legacy.xls');
  expect(xls.ok(), await xls.text()).toBe(true);
  const value = Buffer.alloc(8);
  value.writeDoubleLE(99.25);
  expect((await xls.body()).includes(value)).toBe(true);
  expect(bytes.includes('<f>SUM(A2,2)</f>')).toBe(true);
  expect(bytes.includes('<v>#DIV/0!</v>')).toBe(true);
  expect(bytes.includes('>WX</t>')).toBe(true);
});

test('chooser lists only matching basename extensions while typed bare and leading-dot names retain suffix lookup', async ({
  page,
}) => {
  const { base } = await prepare(
    page,
    false,
    `
    instance.returnMap.put('SELECTED',session.showDialogToChooseFile('bin'));
    instance.returnMap.put('BARE',session.showDialogToChooseFile('bin'));
    instance.returnMap.put('DOT',session.showDialogToChooseFile('bin'));
    instance.returnMap.put('RETURN_MESSAGE','Extension choices completed');
  `,
  );
  for (const path of [
    'bin',
    '.bin',
    'bin.bin',
    '.bin.bin',
    'folder.bin/bin',
    'folder.bin/.bin',
    'folder.bin/named.BIN',
  ]) {
    const revision = (await (await page.request.get(base + '/workspace')).json()).revision;
    expect(
      (
        await page.request.put(base + '/workspace', { data: { revision, path, base64: 'AQ==' } })
      ).ok(),
    ).toBe(true);
  }
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = chooser(page),
    input = dialog.getByLabel('ファイルのパス');
  const visible = [
    '.bin.bin (1 bytes)',
    'bin.bin (1 bytes)',
    'folder.bin/named.BIN (1 bytes)',
    'in/payload.bin (11 bytes)',
  ];
  await expect(
    dialog.getByRole('group', { name: '作業領域のファイル' }).getByRole('button'),
  ).toHaveText(visible);
  await dialog.getByRole('button', { name: 'bin.bin (1 bytes)', exact: true }).click();
  await expect(input).toHaveValue('xtea://project/bin.bin');
  async function select() {
    const response = page.waitForResponse(
      (res) => res.url().endsWith('/reply') && res.request().method() === 'POST',
    );
    await dialog.getByRole('button', { name: '選択', exact: true }).click();
    const reply = await response;
    expect(reply.ok()).toBe(true);
    return reply.json();
  }
  await select();
  await expect(input).toHaveValue('');
  await input.fill('bin');
  await select();
  await expect(input).toHaveValue('');
  await reloadSettled(page);
  await expect(
    dialog.getByRole('group', { name: '作業領域のファイル' }).getByRole('button'),
  ).toHaveText(visible);
  await input.fill('.bin');
  expect(await select()).toMatchObject({
    status: 'completed',
    result: {
      SELECTED: 'xtea://project/bin.bin',
      BARE: 'xtea://project/bin.bin',
      DOT: 'xtea://project/.bin.bin',
    },
  });
  await expect(page.getByRole('status')).toContainText('Extension choices completed');
});

test('stale chooser content rejects without consuming continuation; cancelling invocation preserves prior file effects', async ({
  page,
}) => {
  const { base } = await prepare(page);
  await startAndSettle(page.getByRole('button', { name: '処理を開始', exact: true }));
  const dialog = chooser(page);
  await expect(dialog).toBeVisible();
  const run = (await (await page.request.get(base + '/execute')).json()).execution;
  const inventory = await (await page.request.get(base + '/workspace')).json();
  expect(
    (
      await page.request.put(base + '/workspace', {
        data: { revision: inventory.revision, path: 'in/payload.bin', base64: 'AQ==' },
      })
    ).ok(),
  ).toBe(true);
  await dialog.getByRole('button', { name: '選択', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('ファイルが変更');
  const retained = await (await page.request.get(base + '/execute/runs/' + run.id)).json();
  expect(retained.pending.stepId).toBe(run.pending.stepId);
  expect((await page.request.delete(base + '/execute/runs/' + run.id, { data: {} })).ok()).toBe(
    true,
  );
  await reloadSettled(page);
  await expect(dialog).toHaveCount(0);
  expect(
    await (await page.request.get(base + '/workspace/download?path=before.bin')).body(),
  ).toEqual(workspaceBytes);
  expect(
    (
      await page.request.post(base + '/execute/runs/' + run.id + '/reply', {
        data: { stepId: run.pending.stepId, cancel: true, values: {} },
      })
    ).status(),
  ).toBe(409);
});
test('browser workspace upload, empty bytes, stale API revisions, project isolation and safe downloads survive reload', async ({
  page,
}) => {
  const { base } = await prepare(page);
  await page.getByText('作業領域のファイル（Session API）', { exact: true }).click();
  const panel = page
    .locator('details')
    .filter({ has: page.getByText('作業領域のファイル（Session API）', { exact: true }) });
  const bytes = Buffer.alloc(128 * 1024);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
  await panel.getByLabel('作業ファイル相対パス', { exact: true }).fill('nested/upload.bin');
  await chooseFiles(panel.getByLabel('作業ファイル', { exact: true }), {
    name: 'upload.bin',
    mimeType: 'application/octet-stream',
    buffer: bytes,
  });
  await panel.getByRole('button', { name: '作業ファイルを保存', exact: true }).click();
  await expect(panel.getByText('nested/upload.bin (131072 bytes)', { exact: false })).toBeVisible();
  await reloadSettled(page);
  expect(
    await (await page.request.get(base + '/workspace/download?path=nested%5Cupload.bin')).body(),
  ).toEqual(bytes);
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Foreign namespace' } })
  ).json();
  expect(
    (
      await page.request.get(
        '/api/projects/' + project.id + '/workspace/download?path=nested/upload.bin',
      )
    ).status(),
  ).toBe(404);
  let revision = (await (await page.request.get(base + '/workspace')).json()).revision;
  expect(
    (
      await page.request.put(base + '/workspace', {
        data: { revision, path: 'empty.bin', base64: '' },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.put(base + '/workspace', {
        data: { revision, path: 'stale.bin', base64: '' },
      })
    ).status(),
  ).toBe(409);
  expect(
    (
      await page.request.delete(base + '/workspace', { data: { revision, path: 'empty.bin' } })
    ).status(),
  ).toBe(409);
  expect(
    await (await page.request.get(base + '/workspace/download?path=empty.bin')).body(),
  ).toEqual(Buffer.alloc(0));
  revision++;
  for (const path of [
    '../outside',
    '/etc/passwd',
    'C:\\host',
    '\\\\host\\file',
    'xtea://foreign/file',
    '%2e%2e/file',
  ])
    expect(
      (
        await page.request.put(base + '/workspace', { data: { revision, path, base64: '' } })
      ).status(),
      path,
    ).toBe(422);
  await settled(page);
});
