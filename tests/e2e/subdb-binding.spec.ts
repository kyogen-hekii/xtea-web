import { e2eDataRoot } from './support/data-root';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from './support/owner-test';
import { newDocument } from '@xtea/model';
import { chooseFiles, pressKey, reloadSettled } from './support/settle';
import { standaloneSubDbCli } from './support/subdb-cli';

test('local WAL snapshot binding is read-only in the browser and survives whole-project restore', async ({
  page,
  playwright,
  baseURL,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-subdb-browser-'));
  const source = join(root, 'source.sqlite');
  const writer = new DatabaseSync(source);
  try {
    writer.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE records(id INTEGER PRIMARY KEY, value TEXT); INSERT INTO records VALUES(9,'committed WAL')",
    );
    const project = (
      await (await page.request.post('/api/projects', { data: { name: 'SubDB status' } })).json()
    ).project;
    const base = '/api/projects/' + project.id;
    const state = await (await page.request.get(base + '/application')).json();
    const doc = state.definition.documents.find(
      (item: { kind: string }) => item.kind === 'runtime',
    );
    doc.editorSystem.subDBs.push({
      id: 'LOOKUP',
      attributes: {
        ID: 'LOOKUP',
        Name: 'jdbc:postgresql://old/secret',
        User: 'reader',
        Password: 'private',
      },
    });
    const other = newDocument('runtime', 'OtherSystem', 'Other');
    other.editorSystem!.subDBs.push({ id: 'LOOKUP', attributes: { ID: 'LOOKUP' } });
    state.definition.documents.push(other);
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: 0, definition: state.definition },
        })
      ).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + project.id);
    await page.getByText('サブDB接続状態', { exact: true }).click();
    const list = page.getByLabel('サブDB状態一覧');
    await expect(list).toContainText('LOOKUP: PostgreSQL サーバー未割当または設定不正');
    const command = (args: string[]) =>
      execFileSync(
        process.execPath,
        [
          '--no-warnings',
          resolve('node_modules/tsx/dist/cli.mjs'),
          resolve('tools/subdb.ts'),
          ...args,
        ],
        {
          env: { ...process.env, XTEA_DATA_DIR: e2eDataRoot() },
          encoding: 'utf8',
        },
      );
    const bound = JSON.parse(command(['bind', project.id, 'LOOKUP', source, '--document', doc.id]));
    expect(bound.document).toBe(doc.id);
    expect(bound.file).toMatch(/^subdb\/[a-f0-9]{64}\.sqlite3$/);
    expect(bound.size).toBeGreaterThan(0);
    expect(JSON.parse(command(['list', project.id]))[0]).toMatchObject({
      id: 'LOOKUP',
      status: 'bound',
      file: bound.file,
    });
    if (!baseURL) throw Error('An allocated authenticated server URL is required.');
    const anonymous = await playwright.request.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { Origin: new URL(baseURL).origin },
    });
    try {
      expect((await anonymous.get(base + '/subdb')).status()).toBe(401);
      expect(
        (await anonymous.post(base + '/subdb', { data: { id: 'LOOKUP', source } })).status(),
      ).toBe(401);
    } finally {
      await anonymous.dispose();
    }
    const refresh = page.getByRole('button', { name: 'サブDB状態を再読込', exact: true });
    await pressKey(refresh, 'Enter');
    await expect(list).toContainText('LOOKUP: 割当済み');
    await expect(page.getByText(/サブDBの状態: \d+ 件を表示しています/)).toBeVisible();
    await expect(refresh).toBeFocused();
    await expect(list).toContainText(bound.file);
    const response = await (await page.request.get(base + '/subdb')).text();
    expect(response).not.toContain(source);
    expect(response).not.toContain('private');
    expect(
      (await page.request.post(base + '/subdb', { data: { id: 'LOOKUP', source } })).status(),
    ).toBe(404);
    const file = new DatabaseSync(join(e2eDataRoot(), project.id, bound.file), {
      readOnly: true,
    });
    try {
      expect(file.prepare('SELECT value FROM records').get()).toEqual({ value: 'committed WAL' });
    } finally {
      file.close();
    }
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'プロジェクト全体をバックアップ', exact: true }).click();
    const bytes = readFileSync((await (await download).path())!);
    expect(
      JSON.parse(bytes.toString()).files.some(
        (entry: { path: string }) => entry.path === bound.file,
      ),
    ).toBe(true);
    await page.goto('/#/');
    await page.getByRole('button', { name: 'バックアップから復元', exact: true }).click();
    await chooseFiles(page.getByLabel('プロジェクトバックアップ', { exact: true }), {
      name: 'backup.json',
      mimeType: 'application/json',
      buffer: bytes,
    });
    await expect(page.getByRole('region', { name: '復元の検証結果' })).toBeVisible();
    await page.getByLabel('新しいプロジェクトに復元することを確認しました').check();
    await page.getByRole('button', { name: '新しいプロジェクトに復元', exact: true }).click();
    await expect(page).toHaveURL(/#\/projects\/[a-f\d-]+$/);
    const restored = page.url().split('/').at(-1)!;
    expect(restored).not.toBe(project.id);
    await reloadSettled(page);
    await page.getByText('サブDB接続状態', { exact: true }).click();
    await expect(page.getByLabel('サブDB状態一覧')).toContainText('LOOKUP: 割当済み');
    // Only one of the two declared IDs is bound; omission must still be ambiguous.
    expect(() => command(['unbind', project.id, 'LOOKUP'])).toThrow(/--document/);
    expect(JSON.parse(command(['list', project.id]))[0].status).toBe('bound');
    expect(
      JSON.parse(command(['unbind', project.id, 'LOOKUP', '--document', doc.id])).removed,
    ).toBe(true);
    expect(JSON.parse(command(['list', project.id]))).toContainEqual(
      expect.objectContaining({
        document: doc.id,
        id: 'LOOKUP',
        status: 'postgresql-unconfigured',
      }),
    );
    expect(JSON.parse(command(['list', restored]))).toContainEqual(
      expect.objectContaining({ document: doc.id, id: 'LOOKUP', status: 'bound' }),
    );
  } finally {
    writer.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('packaged and checkout local CLI agree outside the checkout without source or tsx prerequisites', async ({
  page,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'i04-packaged-cli-'));
  try {
    const packaged = standaloneSubDbCli(join(root, 'package'));
    const project = (
      await (await page.request.post('/api/projects', { data: { name: 'CLI parity' } })).json()
    ).project;
    const base = '/api/projects/' + project.id;
    const state = await (await page.request.get(base + '/application')).json();
    const document = state.definition.documents.find(
      (doc: { kind: string }) => doc.kind === 'runtime',
    );
    document.editorSystem.subDBs = [{ id: 'READ', attributes: { ID: 'READ', Name: 'jdbc:inert' } }];
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: state.revision, definition: state.definition },
        })
      ).ok(),
    ).toBe(true);
    const source = join(root, 'source.sqlite');
    const db = new DatabaseSync(source);
    db.exec(
      "CREATE TABLE rows(ID INTEGER PRIMARY KEY,VALUE TEXT);INSERT INTO rows VALUES(1,'CLI snapshot')",
    );
    db.close();
    const checkout = [resolve('node_modules/tsx/dist/cli.mjs'), resolve('tools/subdb.ts')];
    const run = (entry: string[], ...args: string[]) =>
      JSON.parse(
        execFileSync(process.execPath, [...entry, ...args], {
          cwd: root,
          env: { ...process.env, XTEA_DATA_DIR: e2eDataRoot() },
          encoding: 'utf8',
        }),
      );
    const bound = run([packaged], 'bind', project.id, 'READ', source, '--document', document.id);
    expect(run(checkout, 'list', project.id)).toEqual(run([packaged], 'list', project.id));
    expect(run(checkout, 'bind', project.id, 'READ', source, '--document', document.id)).toEqual(
      bound,
    );
    expect(() =>
      run(
        [packaged],
        'bind',
        project.id,
        'READ',
        join(root, 'missing.sqlite'),
        '--document',
        document.id,
      ),
    ).toThrow();
    expect(run([packaged], 'list', project.id)).toEqual(run(checkout, 'list', project.id));
    expect(run([packaged], 'unbind', project.id, 'READ', '--document', document.id)).toEqual({
      id: 'READ',
      removed: true,
    });
    expect(run(checkout, 'unbind', project.id, 'READ', '--document', document.id)).toEqual({
      id: 'READ',
      removed: false,
    });
    expect(run([packaged], 'list', project.id)[0].status).toBe('unsupported');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
