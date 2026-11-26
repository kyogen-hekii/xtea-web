import { recordSeedHeaders } from './support/record-seed';
import { e2eDataRoot } from './support/data-root';
import { test, expect, type Page } from './support/runtime-test';
import { join } from 'node:path';
import { newField } from '@xtea/model';
import { recordExecutionFixture } from '../fixtures/record-execution';
import { headerDetailFixture } from '../fixtures/header-detail';
import { batchGroupingFixture } from '../fixtures/batch-grouping';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier } from '../../packages/storage/src/application-store';
import { chooseFiles, reloadSettled, settled } from './support/settle';

type GateWindow = Window & {
  __binaryGate: {
    started: string[];
    release: (name: string) => void;
    reject: (name: string) => void;
  };
};
async function delayFileReads(page: Page) {
  await page.addInitScript(() => {
    const original = File.prototype.arrayBuffer;
    const releases = new Map<string, { release: () => void; reject: () => void }>();
    const gate = {
      started: [] as string[],
      release: (name: string) => {
        const release = releases.get(name);
        if (!release) throw Error('no pending file ' + name);
        releases.delete(name);
        release.release();
      },
      reject: (name: string) => {
        const pending = releases.get(name);
        if (!pending) throw Error('no pending file ' + name);
        releases.delete(name);
        pending.reject();
      },
    };
    (window as unknown as GateWindow).__binaryGate = gate;
    File.prototype.arrayBuffer = function (this: File) {
      if (!this.name.startsWith('held-')) return original.call(this);
      gate.started.push(this.name);
      return new Promise<ArrayBuffer>((resolve, reject) => {
        releases.set(this.name, {
          release: () => {
            original.call(this).then(resolve, reject);
          },
          reject: () => reject(Error('test file read failure')),
        });
      });
    };
  });
}
async function held(page: Page, name: string) {
  await expect
    .poll(() =>
      page.evaluate(
        (name) => (window as unknown as GateWindow).__binaryGate.started.includes(name),
        name,
      ),
    )
    .toBe(true);
}
async function release(page: Page, name: string) {
  await page.evaluate((name) => (window as unknown as GateWindow).__binaryGate.release(name), name);
}

async function recordFixture(page: Page) {
  await delayFileReads(page);
  const f = recordExecutionFixture('BinaryAsyncRecord');
  f.table.fields.push(
    {
      ...newField('PAYLOAD', '添付'),
      type: 'BYTEA',
      size: 0,
      attributes: { ByteaTypeField: 'EXTENSION' },
    },
    { ...newField('EXTENSION', '拡張子'), type: 'VARCHAR', size: 20 },
  );
  f.form.fields.push({
    source: f.table.id + '.PAYLOAD',
    caption: '添付',
    visible: true,
    options: '',
  });
  f.table.scripts = [];
  f.root.scripts[0]!.text = `instance.parmMap.put('ID','A');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('${f.form.id}');`;
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Delayed binary record' } })
  ).json();
  const base = '/api/projects/' + project.id;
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
      await page.request.post(base + '/execute/' + f.form.id + '/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { ID: 'A', TITLE: 'before', LOCKED: '', STATE: '', EXACT: null },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: '処理を開始', exact: true }).click();
  return { f, project, base, dialog: page.getByRole('dialog', { name: f.form.name, exact: true }) };
}

test('RV-S03-1027-03 XF200 applies a delayed file to the latest draft, not the chooser-start snapshot', async ({
  page,
}) => {
  const { f, base, dialog } = await recordFixture(page);
  await chooseFiles(dialog.getByLabel('添付を選択', { exact: true }), {
    name: 'held-record.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([1, 2]),
  });
  await held(page, 'held-record.bin');
  await dialog.getByLabel('件名', { exact: true }).fill('changed while reading');
  await release(page, 'held-record.bin');
  await expect(dialog.getByLabel('添付の状態', { exact: true })).toHaveText('設定済み');
  await expect(dialog.getByLabel('件名', { exact: true })).toHaveValue('changed while reading');
  await dialog.getByRole('button', { name: '保存する', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const record = await (
    await page.request.post(base + '/execute/' + f.form.id + '/record', { data: { ID: 'A' } })
  ).json();
  expect(record.values[f.table.id + '.TITLE']).toBe('changed while reading');
  expect(record.values[f.table.id + '.PAYLOAD']).toBe(Buffer.from('AQI=').toString('base64'));
});

test('RV-S03-1027-03 XF200 blocks CHECK/save while reading and cancel discards a late completion', async ({
  page,
}) => {
  const { f, base, dialog } = await recordFixture(page);
  await chooseFiles(dialog.getByLabel('添付を選択', { exact: true }), {
    name: 'held-cancel.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([7]),
  });
  await held(page, 'held-cancel.bin');
  await expect(dialog.getByRole('button', { name: '保存する', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: '入力を確認', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await release(page, 'held-cancel.bin');
  const record = await (
    await page.request.post(base + '/execute/' + f.form.id + '/record', { data: { ID: 'A' } })
  ).json();
  expect(record.values[f.table.id + '.PAYLOAD']).toBeNull();
  expect(record.values[f.table.id + '.TITLE']).toBe('before');
});

test('RV-S03-1027-03 file read failure releases the gate without changing the record', async ({
  page,
}) => {
  const { f, base, dialog } = await recordFixture(page);
  await chooseFiles(dialog.getByLabel('添付を選択', { exact: true }), {
    name: 'held-error.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([9]),
  });
  await held(page, 'held-error.bin');
  await expect(dialog.getByRole('button', { name: '保存する', exact: true })).toBeDisabled();
  await page.evaluate(() =>
    (window as unknown as GateWindow).__binaryGate.reject('held-error.bin'),
  );
  await expect(dialog.getByText('ファイルを読み取れませんでした。')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '保存する', exact: true })).toBeEnabled();
  await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click();
  const record = await (
    await page.request.post(base + '/execute/' + f.form.id + '/record', { data: { ID: 'A' } })
  ).json();
  expect(record.values[f.table.id + '.PAYLOAD']).toBeNull();
});

test('RV-S03-1027-03 XF110 grouped and row reads preserve later edits and gate actions until all reads finish', async ({
  page,
}) => {
  await delayFileReads(page);
  const f = batchGroupingFixture('BinaryAsyncBatch');
  for (const table of [f.header, f.table])
    table.fields.push(
      {
        ...newField('PAYLOAD', '添付'),
        type: 'BYTEA',
        size: 0,
        attributes: { ByteaTypeField: 'EXTENSION' },
      },
      { ...newField('EXTENSION', '拡張子'), type: 'VARCHAR', size: 20 },
    );
  f.batch.batchFields!.push({
    source: f.header.id + '.PAYLOAD',
    caption: 'バッチ添付',
    visible: true,
    options: '',
  });
  f.batch.columns.push({
    source: f.table.id + '.PAYLOAD',
    caption: '行添付',
    visible: true,
    options: '',
  });
  f.batch.scripts = [];
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Delayed binary batch' } })
  ).json();
  const base = '/api/projects/' + project.id;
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
  const seed = await (
    await page.request.post(base + '/execute/' + f.seed.id + '/start', {
      data: { requestId: crypto.randomUUID(), definitionRevision: 1, parameters: {} },
    })
  ).json();
  expect(seed.status, seed.error).toBe('completed');
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: new RegExp(f.batch.id) }).click();
  const dialog = page.getByRole('dialog', { name: f.batch.name, exact: true });
  await dialog.getByRole('button', { name: '検索', exact: true }).click();
  await dialog.getByRole('checkbox', { name: '表示中の全行を選択' }).check();
  await dialog.getByRole('button', { name: '選択した対象を編集', exact: true }).click();
  await dialog.getByRole('checkbox', { name: '作成したバッチを確認する' }).uncheck();
  await chooseFiles(dialog.getByLabel('バッチ バッチ添付を選択', { exact: true }), {
    name: 'held-batch.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([5]),
  });
  await held(page, 'held-batch.bin');
  await chooseFiles(dialog.getByLabel('1行 行添付を選択', { exact: true }), {
    name: 'held-batch-row.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([6]),
  });
  await held(page, 'held-batch-row.bin');
  await dialog.getByLabel('バッチ バッチ説明', { exact: true }).fill('new batch text');
  await dialog.getByLabel('1行 説明', { exact: true }).fill('new row text');
  await expect(
    dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }),
  ).toBeDisabled();
  await expect(dialog.getByRole('button', { name: '更新', exact: true })).toBeDisabled();
  await release(page, 'held-batch.bin');
  await expect(dialog.getByLabel('バッチ バッチ添付の状態', { exact: true })).toHaveText(
    '設定済み',
  );
  await expect(
    dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }),
  ).toBeDisabled();
  await release(page, 'held-batch-row.bin');
  await expect(dialog.getByLabel('1行 行添付の状態', { exact: true })).toHaveText('設定済み');
  await expect(dialog.getByLabel('バッチ バッチ説明', { exact: true })).toHaveValue(
    'new batch text',
  );
  await expect(dialog.getByLabel('1行 説明', { exact: true })).toHaveValue('new row text');
  await dialog.getByRole('button', { name: '更新検査（CHECK）', exact: true }).click();
  await settled(page);
  await expect(dialog.getByRole('status').filter({ hasText: '全行' })).toBeVisible();
  await dialog.getByRole('button', { name: '更新', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
  try {
    const h = quoteIdentifier(physicalTable(db, f.document.id, f.header.id)),
      d = quoteIdentifier(physicalTable(db, f.document.id, f.table.id));
    expect(db.prepare('SELECT COMMENT,PAYLOAD FROM ' + h + ' ORDER BY ID').all()).toMatchObject([
      { COMMENT: 'new batch text', PAYLOAD: new Uint8Array(Buffer.from('BQ==')) },
      { COMMENT: 'new batch text', PAYLOAD: new Uint8Array(Buffer.from('BQ==')) },
    ]);
    expect(db.prepare('SELECT NOTE,PAYLOAD FROM ' + d + ' WHERE ID=3').get()).toMatchObject({
      NOTE: 'new row text',
      PAYLOAD: new Uint8Array(Buffer.from('Bg==')),
    });
  } finally {
    db.close();
  }
});

test('RV-S03-1027-03 XF310 header and detail file reads merge with concurrent edits and gate CHECK/save', async ({
  page,
}) => {
  await delayFileReads(page);
  const definition = headerDetailFixture('BinaryAsyncAggregate'),
    document = definition.documents[0]!,
    header = document.tables[0]!,
    detail = document.tables[1]!;
  const fn = document.functions.find((item) => item.type === 'XF310')!;
  for (const table of [header, detail])
    table.fields.push(
      {
        ...newField('PAYLOAD', '添付'),
        type: 'BYTEA',
        size: 0,
        attributes: { ByteaTypeField: 'EXTENSION' },
      },
      { ...newField('EXTENSION', '拡張子'), type: 'VARCHAR', size: 20 },
    );
  fn.fields.push({
    source: header.id + '.PAYLOAD',
    caption: '見出し添付',
    visible: true,
    options: '',
  });
  fn.details[0]!.columns.push({
    source: detail.id + '.PAYLOAD',
    caption: '行添付',
    visible: true,
    options: '',
  });
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'Delayed binary aggregate' } })
  ).json();
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision: 0, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: 1, documentId: document.id },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + header.id + '_EDIT/records', {
        headers: recordSeedHeaders(),
        data: { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'before' } },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/execute/' + detail.id + '_EDIT/records', {
        headers: recordSeedHeaders(),
        data: {
          definitionRevision: 1,
          values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before row' },
        },
      })
    ).ok(),
  ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page
    .getByRole('button', { name: /プロジェクトと作業を一括編集.*BinaryAsyncAggregate_BATCH/ })
    .click();
  await page.getByRole('button', { name: /2026 \/ A \/ before/ }).click();
  const editor = page.locator('.aggregate-editor'),
    row = editor.getByRole('region', { name: '明細行 1', exact: true });
  await chooseFiles(editor.getByLabel('見出し添付を選択', { exact: true }), {
    name: 'held-head.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([3]),
  });
  await held(page, 'held-head.bin');
  await chooseFiles(row.getByLabel('行添付を選択', { exact: true }), {
    name: 'held-row.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([4]),
  });
  await held(page, 'held-row.bin');
  await editor.getByLabel('プロジェクト名', { exact: true }).fill('changed header');
  await row.getByLabel('作業名', { exact: true }).fill('changed row');
  await release(page, 'held-head.bin');
  await expect(editor.getByLabel('見出し添付の状態', { exact: true })).toHaveText('設定済み');
  await expect(editor.getByLabel('プロジェクト名', { exact: true })).toHaveValue('changed header');
  await expect(editor.getByRole('button', { name: '入力を確認', exact: true })).toBeDisabled();
  await expect(editor.getByRole('button', { name: 'まとめて保存', exact: true })).toBeDisabled();
  await release(page, 'held-row.bin');
  await expect(row.getByLabel('行添付の状態', { exact: true })).toHaveText('設定済み');
  await expect(row.getByLabel('作業名', { exact: true })).toHaveValue('changed row');
  await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
  await expect(editor.getByRole('alert').filter({ hasText: 'まだ保存' })).toBeVisible();
  await reloadSettled(page);
  await editor.getByRole('button', { name: 'まとめて保存', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'まとめて保存しました' })).toBeVisible();
  const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
  try {
    const h = quoteIdentifier(physicalTable(db, document.id, header.id)),
      d = quoteIdentifier(physicalTable(db, document.id, detail.id));
    expect(db.prepare('SELECT TITLE,PAYLOAD FROM ' + h).get()).toMatchObject({
      TITLE: 'changed header',
      PAYLOAD: new Uint8Array(Buffer.from('Aw==')),
    });
    expect(db.prepare('SELECT LABEL,PAYLOAD FROM ' + d).get()).toMatchObject({
      LABEL: 'changed row',
      PAYLOAD: new Uint8Array(Buffer.from('BA==')),
    });
  } finally {
    db.close();
  }
  // Leaving this owner is allowed, but a late read cannot mutate or persist it.
  await chooseFiles(editor.getByLabel('見出し添付を選択', { exact: true }), {
    name: 'held-unmount.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([99]),
  });
  await held(page, 'held-unmount.bin');
  await expect(
    editor.getByRole('button', { name: '最新版を読み込む', exact: true }),
  ).toBeDisabled();
  await page.getByRole('button', { name: /プロジェクト一覧.*BinaryAsyncAggregate_LIST/ }).click();
  await expect(editor).toHaveCount(0);
  await release(page, 'held-unmount.bin');
  const after = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
  try {
    expect(
      after
        .prepare(
          'SELECT PAYLOAD FROM ' + quoteIdentifier(physicalTable(after, document.id, header.id)),
        )
        .get(),
    ).toMatchObject({ PAYLOAD: new Uint8Array(Buffer.from('Aw==')) });
  } finally {
    after.close();
  }
});
