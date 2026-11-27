import { randomUUID } from 'node:crypto';
import { expect, test } from './support/owner-test';
import { runtimeRestoredPromptFixture } from '../fixtures/runtime-restored-prompts';
import { committedRows } from './support/business-snapshot';
import { reloadSettled, settled } from './support/settle';
import { historyServer } from './support/history-server';
import { loginOwner } from './support/owner-auth';
import { recordSeedHeaders } from './support/record-seed';

for (const imported of [false, true]) {
  test(`C6 restored aggregate and search-condition prompts use scoped frames (${imported ? 'imported' : 'Web-created'})`, async ({
    page,
    browser,
    baseURL,
  }) => {
    const f = runtimeRestoredPromptFixture(imported, true);
    const created = await page.request.post(imported ? '/api/imports' : '/api/projects', {
      data: imported
        ? {
            name: 'Imported prompts',
            files: [{ name: 'prompts.xeaf', base64: Buffer.from(f.xml!).toString('base64') }],
          }
        : { name: 'Authored prompts' },
    });
    expect(created.status()).toBe(201);
    const id = (await created.json()).project.id as string;
    const base = '/api/projects/' + id;
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: 0, definition: f.definition },
        })
      ).status(),
    ).toBe(200);
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision: 1, documentId: f.document.id },
        })
      ).status(),
    ).toBe(200);
    for (const [fn, values] of [
      [f.header.id + '_CRUD', { ...f.key, TITLE: 'before' }],
      [
        f.detail.id + '_CRUD',
        { ...f.key, SKU: 'A', EDITION: '1', LABEL: 'row before', COST: '2.00' },
      ],
      ['CheckpointEdit', { ID: '1', COUNT: '0' }],
      [f.dictionary.id + '_CRUD', { STATE: 'A', DESCRIPTION: 'reference before' }],
    ] as const)
      expect(
        (
          await page.request.post(base + '/execute/' + fn + '/records', {
            headers: recordSeedHeaders(),
            data: { definitionRevision: 1, values },
          })
        ).status(),
      ).toBe(201);
    const password = 'runtime prompt password';
    expect(
      (
        await page.request.post(base + '/users', {
          data: {
            id: 'alice',
            name: 'Alice',
            employeeNumber: '',
            email: '',
            enabled: true,
            validFrom: '2020-01-01T00:00:00.000Z',
            validUntil: null,
            menuGrant: 'MAIN',
            password,
            confirmation: password,
          },
        })
      ).status(),
    ).toBe(201);
    const context = await browser.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { Origin: new URL(baseURL!).origin },
    });
    try {
      const login = await context.request.post('/api/auth/runtime/login', {
        data: { project: id, id: 'alice', password },
      });
      expect(login.status()).toBe(200);
      const headers = {
        'X-Xtea-Tab': randomUUID(),
        'X-Xtea-Runtime-Lifetime': (await login.json()).runtimeLifetime as string,
      };
      const aggregate = base + '/execute/' + f.edit.id + '/aggregate';
      const opened = await context.request.post(aggregate, { headers, data: f.key });
      expect(opened.status()).toBe(200);
      const snapshot = await opened.json();
      const draft = {
        header: { ...f.key, TITLE: 'draft header' },
        rows: snapshot.rows.map((row: { key: unknown; revision: string }) => ({
          operation: 'update',
          key: row.key,
          revision: row.revision,
          values: { LABEL: 'draft row' },
        })),
      };
      const intent = await context.request.post(base + '/execute/session-recovery/intent', {
        headers,
        data: { requestId: randomUUID(), functionId: f.edit.id },
      });
      expect(intent.status()).toBe(200);
      const attemptId = (await intent.json()).attemptId as string;
      const frame = snapshot.directWrite
        ? { 'X-Xtea-Aggregate-Owner': snapshot.frameId as string }
        : {};
      const started = await context.request.post(aggregate + '/add', {
        headers: {
          ...headers,
          ...frame,
          ...(snapshot.directWrite && { 'X-Xtea-Aggregate-Attempt': randomUUID() }),
          'X-Xtea-Detached-Request': attemptId,
        },
        data: { action: 'call', button: 0, draft, key: f.key, revision: snapshot.revision },
      });
      expect(started.status(), await started.text()).toBe(200);
      const first = (await started.json()).child;
      expect(
        (
          await context.request.post(base + '/execute/session-recovery/confirm', {
            headers,
            data: { attemptId, runId: first.id },
          })
        ).status(),
      ).toBe(200);
      expect(
        (
          await context.request.post(base + '/execute/runs/' + first.id + '/reply', {
            headers,
            data: { stepId: first.pending.stepId, cancel: false, values: {} },
          })
        ).status(),
      ).toBe(200);
      expect(
        (
          await context.request.post(aggregate + '/add', {
            headers: {
              ...headers,
              ...frame,
              ...(snapshot.directWrite && { 'X-Xtea-Aggregate-Attempt': randomUUID() }),
            },
            data: {
              action: 'finish',
              executionId: first.id,
              key: f.key,
              revision: snapshot.revision,
            },
          })
        ).status(),
      ).toBe(200);
      expect(
        (
          await context.request.post(base + '/execute/' + f.child.id + '/start', {
            headers,
            data: { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          })
        ).status(),
      ).toBe(403);
      const runtime = await context.newPage();
      await runtime.addInitScript(
        (tab) => sessionStorage.setItem('xtea-runtime-tab', tab),
        headers['X-Xtea-Tab'],
      );
      const forbidden: string[] = [];
      let prompts = 0;
      let retainedPrompts = 0;
      runtime.on('request', (request) => {
        const path = new URL(request.url()).pathname;
        if (/\/(execute|application|assets|data)$/.test(path)) forbidden.push(path);
        if (
          path.endsWith('/aggregate/add') &&
          request.method() === 'POST' &&
          request.postDataJSON().action === 'prompt'
        )
          prompts++;
        if (
          path.endsWith('/reply') &&
          request.method() === 'POST' &&
          request.postDataJSON().aggregateAddition?.action === 'prompt'
        )
          retainedPrompts++;
      });
      const count = () => committedRows(id, f.document.id, [f.counter.id]);
      await runtime.goto('/#/projects/' + id + '/run');
      await expect(runtime.getByLabel('見出し名', { exact: true })).toHaveValue('draft header');
      await reloadSettled(runtime);
      await runtime.getByRole('button', { name: '見出し名を検索して選択', exact: true }).click();
      let child = runtime.getByRole('dialog', { name: 'Scoped prompt child', exact: true });
      await expect(child.getByLabel('Chosen', { exact: true })).toHaveValue('draft header');
      const checkpoint = count();
      await reloadSettled(runtime); // live scoped child restores, never starts again
      expect(count()).toEqual(checkpoint);
      expect(prompts).toBe(1);
      child = runtime.getByRole('dialog', { name: 'Scoped prompt child', exact: true });
      await child.getByLabel('Chosen', { exact: true }).fill('header selected');
      await child.getByRole('button', { name: '確定', exact: true }).click();
      await expect(child).toHaveCount(0);
      await expect(runtime.getByLabel('見出し名', { exact: true })).toHaveValue('header selected');
      await expect(runtime.getByLabel('Header reference', { exact: true })).toHaveValue(
        'header selected reference',
      ); // immediate header reflection
      await reloadSettled(runtime);
      const row = runtime.getByRole('region', { name: '明細行 1', exact: true });
      await row.getByRole('button', { name: '内容を検索して選択', exact: true }).click();
      child = runtime.getByRole('dialog', { name: 'Scoped prompt child', exact: true });
      await expect(
        child.getByText('Header header selected / Ref reference before', { exact: true }),
      ).toBeVisible();
      await expect(child.getByLabel('Chosen', { exact: true })).toHaveValue('draft row');
      await child.getByLabel('Chosen', { exact: true }).fill('row selected');
      await child.getByRole('button', { name: '確定', exact: true }).click();
      await expect(row.getByLabel('内容', { exact: true })).toHaveValue('row selected');
      await expect(row.getByLabel('数量', { exact: true })).toHaveValue('0');
      await expect(row.getByLabel('Detail reference', { exact: true })).toHaveValue(
        'row selected reference',
      ); // no reload between GET and reflection
      await row.getByRole('button', { name: '内容を検索して選択', exact: true }).click();
      child = runtime.getByRole('dialog', { name: 'Scoped prompt child', exact: true });
      await expect(
        child.getByText('Header header selected / Ref row selected reference', { exact: true }),
      ).toBeVisible();
      await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
      await expect(child).toHaveCount(0);
      await runtime.getByRole('button', { name: '行を追加', exact: true }).click();
      const staged = runtime.getByRole('region', { name: '明細行 2', exact: true });
      await staged.getByLabel('商品コード', { exact: true }).fill('NEW');
      await staged.getByLabel('版', { exact: true }).fill('2');
      await staged.getByLabel('内容', { exact: true }).fill('created draft');
      await staged.getByRole('button', { name: '行の初期値・候補を確認', exact: true }).click();
      await staged.getByRole('button', { name: '内容を検索して選択', exact: true }).click();
      child = runtime.getByRole('dialog', { name: 'Scoped prompt child', exact: true });
      await child.getByLabel('Chosen', { exact: true }).fill('created selected');
      await child.getByRole('button', { name: '確定', exact: true }).click();
      await expect(staged.getByLabel('Detail reference', { exact: true })).toHaveValue(
        'created selected reference',
      );
      await staged.getByRole('button', { name: '内容を検索して選択', exact: true }).click();
      child = runtime.getByRole('dialog', { name: 'Scoped prompt child', exact: true });
      await expect(
        child.getByText('Header header selected / Ref created selected reference', { exact: true }),
      ).toBeVisible();
      await child.getByRole('button', { name: 'キャンセル', exact: true }).click();
      await expect(child).toHaveCount(0);
      await runtime.getByRole('button', { name: '候補から行を追加', exact: true }).click();
      let candidates = runtime.getByRole('dialog', { name: '行追加候補', exact: true });
      await candidates.getByLabel('検索条件 候補名条件', { exact: true }).fill('filter draft');
      await candidates
        .getByLabel('検索条件 Filter reference', { exact: true })
        .fill('filter reference before');
      await candidates
        .getByRole('button', { name: '候補名条件を検索して選択', exact: true })
        .click();
      child = runtime.getByRole('dialog', { name: 'Scoped prompt child', exact: true });
      await expect(child.getByLabel('Chosen', { exact: true })).toHaveValue('filter draft');
      await child.getByLabel('Chosen', { exact: true }).fill('filter selected');
      await child.getByRole('button', { name: '確定', exact: true }).click();
      await expect(child).toHaveCount(0);
      await expect(candidates.getByLabel('検索条件 候補名条件', { exact: true })).toHaveValue(
        'filter selected',
      );
      await expect(candidates.getByLabel('検索条件 Locked state', { exact: true })).toHaveValue(
        'Y',
      );
      await expect(candidates.getByLabel('検索条件 Filter reference', { exact: true })).toHaveValue(
        'filter selected reference',
      ); // immediate filter reflection
      const finalCount = count();
      await reloadSettled(runtime);
      candidates = runtime.getByRole('dialog', { name: '行追加候補', exact: true });
      await expect(candidates.getByLabel('検索条件 候補名条件', { exact: true })).toHaveValue(
        'filter selected',
      );
      expect(count()).toEqual(finalCount);
      expect(prompts).toBe(6);
      expect(forbidden).toEqual([]);
      await candidates.getByRole('button', { name: '追加を取り消す', exact: true }).click();
      await settled(runtime);
      expect(count()).toEqual(finalCount);
      // Existing ordinary roots are retained. Their candidate filters must use
      // the parent's reply/refresh path too, including a committing real child.
      runtime.once('dialog', (dialog) => void dialog.accept()); // explicitly discard the unsaved restored draft
      await runtime.getByRole('button', { name: new RegExp(f.edit.name) }).click();
      const keys = runtime.getByRole('dialog', { name: f.edit.name + '・見出しキー', exact: true });
      await keys.getByLabel('年度', { exact: true }).fill('2026');
      await keys.getByLabel('所属', { exact: true }).fill('A');
      await keys.getByRole('button', { name: '確定', exact: true }).click();
      await runtime.getByRole('button', { name: '候補から行を追加', exact: true }).click();
      candidates = runtime.getByRole('dialog', { name: '行追加候補', exact: true });
      await candidates.getByLabel('検索条件 候補名条件', { exact: true }).fill('retained draft');
      await candidates
        .getByRole('button', { name: '候補名条件を検索して選択', exact: true })
        .click();
      child = runtime.getByRole('dialog', { name: 'Scoped prompt child', exact: true });
      await child.getByLabel('Chosen', { exact: true }).fill('retained result');
      await child.getByRole('button', { name: '確定', exact: true }).click();
      await expect(child).toHaveCount(0);
      await reloadSettled(runtime);
      await expect(
        runtime
          .getByRole('dialog', { name: '行追加候補', exact: true })
          .getByLabel('検索条件 候補名条件', { exact: true }),
      ).toHaveValue('retained result');
      expect(retainedPrompts).toBe(1);
      expect(prompts).toBe(6);
      expect(forbidden).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test(`C6 real server restart never replays a restored prompt (${imported ? 'imported' : 'Web-created'})`, async ({
    browser,
  }) => {
    const host = await historyServer('prompt-owner', 'isolated owner password');
    const owner = await browser.newContext({
      baseURL: host.origin,
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { Origin: host.origin },
    });
    const runtime = await browser.newContext({
      baseURL: host.origin,
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { Origin: host.origin },
    });
    try {
      await host.ready(owner.request);
      await loginOwner(owner.request, host.origin, 'prompt-owner', 'isolated owner password');
      const f = runtimeRestoredPromptFixture(imported);
      const created = await owner.request.post('/api/projects', {
        data: { name: 'Restart prompt' },
      });
      expect(created.status()).toBe(201);
      const id = (await created.json()).project.id as string;
      const base = '/api/projects/' + id;
      expect(
        (
          await owner.request.put(base + '/application', {
            data: { revision: 0, definition: f.definition },
          })
        ).status(),
      ).toBe(200);
      expect(
        (
          await owner.request.post(base + '/application/apply', {
            data: { revision: 1, documentId: f.document.id },
          })
        ).status(),
      ).toBe(200);
      for (const [fn, values] of [
        [f.header.id + '_CRUD', { ...f.key, TITLE: 'before' }],
        ['CheckpointEdit', { ID: '1', COUNT: '0' }],
      ] as const)
        expect(
          (
            await owner.request.post(base + '/execute/' + fn + '/records', {
              headers: recordSeedHeaders(),
              data: { definitionRevision: 1, values },
            })
          ).status(),
        ).toBe(201);
      const password = 'restart user password';
      expect(
        (
          await owner.request.post(base + '/users', {
            data: {
              id: 'alice',
              name: 'Alice',
              employeeNumber: '',
              email: '',
              enabled: true,
              validFrom: '2020-01-01T00:00:00.000Z',
              validUntil: null,
              menuGrant: 'MAIN',
              password,
              confirmation: password,
            },
          })
        ).status(),
      ).toBe(201);
      const tab = randomUUID();
      const login = async () => {
        const response = await runtime.request.post('/api/auth/runtime/login', {
          data: { project: id, id: 'alice', password },
        });
        expect(response.status()).toBe(200);
        return {
          'X-Xtea-Tab': tab,
          'X-Xtea-Runtime-Lifetime': (await response.json()).runtimeLifetime as string,
        };
      };
      let headers = await login();
      const aggregate = base + '/execute/' + f.edit.id + '/aggregate';
      const open = async () => {
        const response = await runtime.request.post(aggregate, { headers, data: f.key });
        expect(response.status()).toBe(200);
        return response.json();
      };
      const snapshot = await open();
      const draft = { header: { ...f.key, TITLE: 'restart draft' }, rows: [] };
      const invoke = async (
        frameId: string,
        revision: string,
        extra: Record<string, unknown> = {},
      ) => {
        const intent = await runtime.request.post(base + '/execute/session-recovery/intent', {
          headers,
          data: { requestId: randomUUID(), functionId: f.edit.id },
        });
        expect(intent.status()).toBe(200);
        const attemptId = (await intent.json()).attemptId as string;
        const input = {
          action: 'prompt',
          frameId,
          revision,
          key: f.key,
          source: f.header.id + '.TITLE',
          draft,
          ...extra,
        };
        const options = {
          headers: {
            ...headers,
            ...(snapshot.directWrite && {
              'X-Xtea-Aggregate-Owner': frameId,
              'X-Xtea-Aggregate-Attempt': randomUUID(),
            }),
            'X-Xtea-Detached-Request': attemptId,
          },
          data: input,
        };
        const response = await runtime.request.post(aggregate + '/add', options);
        expect(response.status(), await response.text()).toBe(200);
        const child = (await response.json()).child;
        expect(child.status, child.error).toBe('waiting');
        expect((await runtime.request.post(aggregate + '/add', options)).status()).toBe(409);
        expect(
          (
            await runtime.request.post(base + '/execute/session-recovery/confirm', {
              headers,
              data: { attemptId, runId: child.id },
            })
          ).status(),
        ).toBe(200);
        return child;
      };
      const first = await invoke(snapshot.frameId, snapshot.revision);
      const user = await runtime.newPage();
      await user.addInitScript((tab) => sessionStorage.setItem('xtea-runtime-tab', tab), tab);
      await user.goto('/#/projects/' + id + '/run');
      await expect(
        user.getByRole('dialog', { name: 'Scoped prompt child', exact: true }),
      ).toBeVisible();
      await host.restart();
      await host.ready(owner.request);
      await loginOwner(owner.request, host.origin, 'prompt-owner', 'isolated owner password');
      const count = async () => {
        // A fresh observer reads the durable checkpoint, not the prior Session's image.
        const response = await owner.request.post(base + '/execute/CheckpointEdit/record', {
          headers: { 'X-Xtea-Tab': randomUUID() },
          data: { ID: '1' },
        });
        expect(response.status()).toBe(200);
        return (await response.json()).values['PromptCheckpoints.COUNT'];
      };
      expect(await count()).toBe('1');
      user.once('dialog', (dialog) => void dialog.accept());
      await reloadSettled(user);
      await expect(
        user.getByRole('heading', { name: '所有者ログイン', exact: true }),
      ).toBeVisible();
      headers = await login();
      const view = await runtime.request.get(base + '/execute/presentation', { headers });
      expect(view.status()).toBe(200);
      const recovered = await view.json();
      expect(recovered.execution).toBeUndefined();
      expect(recovered.aggregateRestore).toBeUndefined();
      expect(
        (await runtime.request.get(base + '/execute/runs/' + first.id, { headers })).status(),
      ).toBe(404);
      expect(await count()).toBe('1');
      const fresh = await open();
      expect(fresh.frameId).not.toBe(snapshot.frameId);
      const second = await invoke(fresh.frameId, fresh.revision);
      expect(
        (
          await runtime.request.post(base + '/execute/runs/' + second.id + '/reply', {
            headers,
            data: {
              stepId: second.pending.stepId,
              cancel: false,
              values: { '0': 'after restart' },
            },
          })
        ).status(),
      ).toBe(200);
      const additionHeaders = () =>
        fresh.directWrite
          ? {
              ...headers,
              'X-Xtea-Aggregate-Owner': fresh.frameId as string,
              'X-Xtea-Aggregate-Attempt': randomUUID(),
            }
          : headers;
      const finish = await runtime.request.post(aggregate + '/add', {
        headers: additionHeaders(),
        data: { action: 'finish', executionId: second.id, key: f.key, revision: fresh.revision },
      });
      expect(finish.status()).toBe(200);
      expect((await finish.json()).draft.header.TITLE).toBe('after restart');
      expect(await count()).toBe('2');
      const filterDraft = { header: { ...f.key, TITLE: 'after restart' }, rows: [] };
      const listed = await runtime.request.post(aggregate + '/add', {
        headers: additionHeaders(),
        data: { action: 'list', draft: filterDraft, key: f.key, revision: fresh.revision },
      });
      expect(listed.status()).toBe(200);
      const offerId = (await listed.json()).offerId;
      const filterChild = await invoke(fresh.frameId, fresh.revision, {
        source: f.source.id + '.NAME',
        draft: filterDraft,
        filter: { offerId, values: { '0': 'after restart filter', '1': 'Y' } },
      });
      expect(filterChild.pending.dialog.fields[0].value).toBe('after restart filter');
      expect(
        (
          await runtime.request.post(base + '/execute/runs/' + filterChild.id + '/reply', {
            headers,
            data: {
              stepId: filterChild.pending.stepId,
              cancel: false,
              values: { '0': 'filter restored result' },
            },
          })
        ).status(),
      ).toBe(200);
      const filterFinish = await runtime.request.post(aggregate + '/add', {
        headers: additionHeaders(),
        data: {
          action: 'finish',
          executionId: filterChild.id,
          key: f.key,
          revision: fresh.revision,
        },
      });
      expect(filterFinish.status()).toBe(200);
      expect((await filterFinish.json()).filterDraft).toEqual({
        '0': 'filter restored result',
        '1': 'Y',
      });
      expect(await count()).toBe('3');
    } finally {
      await runtime.close();
      await owner.close();
      await host.close();
    }
  });
}
