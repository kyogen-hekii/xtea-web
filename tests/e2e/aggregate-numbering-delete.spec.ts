import { e2eDataRoot } from './support/data-root';
import { test, expect } from './support/owner-test';
import {
  newField,
  newFunction,
  retainedAggregateCheckRequestSchema,
  retainedAggregateRemovalReplySchema,
} from '@xtea/model';
import {
  borrowedRemovalFixture,
  borrowedRemovalState,
} from '../fixtures/borrowed-aggregate-removal';
import {
  borrowedRemovalPresentation,
  ownedAggregateWritePresentation,
} from '../../apps/server/src/runtime-execution-presentation';
import { syncAggregateFixture } from '../fixtures/sync-aggregate-owner';
import { aggregateWriteSchema, ownedAggregateApprovalReplySchema } from '@xtea/model';
import { aggregateCandidateDeleteFixture } from '../fixtures/aggregate-candidate-delete';
import { join } from 'node:path';
import { openDatabase } from '../../packages/storage/src/sqlite';
import {
  physicalTable,
  quoteIdentifier as quote,
} from '../../packages/storage/src/application-store';
import {
  aggregateNumberingDeleteFixture,
  aggregateNumberingDeleteXml,
} from '../fixtures/aggregate-numbering-delete';
import { chooseFiles, reloadSettled, settled } from './support/settle';
import { readRecords } from './support/read-records';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { headerDetailFixture } from '../fixtures/header-detail';
import { timerOwner, timerServer } from './support/timer-server';
import { loginOwner } from './support/owner-auth';
import { loginWorkspaceRuntime } from './support/workspace-record';
import { recordSeedHeaders } from './support/record-seed';
import { browserJson, openBrowserJsonOrigin } from './support/browser-json';
import { rowAdditionFixture } from '../fixtures/detail-row-add';

for (const operation of ['select', 'approval'] as const)
  test(`S12d standalone ${operation}: recover an accepted response on the same frame`, async ({
    page,
  }) => {
    const host = await timerServer({ workspaceRoots: true });
    try {
      const owner = timerOwner(host.origin)!;
      await page.context().clearCookies();
      await page.context().setExtraHTTPHeaders({ Origin: host.origin });
      await loginOwner(page.request, host.origin, owner.id, owner.password);
      const f = rowAdditionFixture('DeliveryRecovery');
      f.edit.buttons.push(
        { action: 'CHECK', caption: '確認' },
        { action: 'REMOVE_ROW', caption: '削除' },
      );
      const create = await page.request.post(`${host.origin}/api/projects`, {
        data: { name: 'Aggregate delivery' },
      });
      expect(create.status()).toBe(201);
      const id = (await create.json()).project.id as string;
      const base = `${host.origin}/api/projects/${id}`;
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
      const seed = async (table: string, values: Record<string, string>) => {
        const response = await page.request.post(`${base}/execute/${table}_CRUD/records`, {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        });
        expect(response.status(), await response.text()).toBe(201);
      };
      await seed(f.header.id, { ...f.key, TITLE: 'parent' });
      if (operation === 'select')
        await seed(f.source.id, {
          ...f.key,
          CODE: 'A',
          VER: '1',
          NAME: 'only candidate',
          STATE: 'Y',
          QTY: '1',
        });
      else
        await seed(f.detail.id, {
          ...f.key,
          SKU: 'A',
          EDITION: '1',
          LABEL: 'only detail',
          COST: '1',
        });
      // Select the standalone editor in the owner shell. The aggregate offer,
      // writes, and retries themselves use real HTTP with the actual browser tab.
      await page.route(base + '/execute', async (route) => {
        const response = await route.fetch();
        await route.fulfill({
          response,
          json: {
            ...(await response.json()),
            execution: { aggregateOwner: { functionId: f.edit.id, key: f.key } },
          },
        });
      });
      const deliveries: { body: unknown; frame: string; attempt?: string }[] = [];
      const endpoint = `${base}/execute/${f.edit.id}/aggregate/${operation === 'select' ? 'add' : 'check/approval'}`;
      await page.route(endpoint, async (route) => {
        const req = route.request(),
          body = req.postDataJSON(),
          headers = req.headers();
        if (operation === 'select' && body.action !== 'select') return route.continue();
        deliveries.push({
          body,
          frame: headers['x-xtea-aggregate-owner']!,
          attempt: headers['x-xtea-aggregate-attempt'],
        });
        const response = await route.fetch();
        expect(response.status(), await response.text()).toBe(200);
        if (deliveries.length === 1) await route.abort('failed');
        else await route.fulfill({ response });
      });
      await page.goto(`${host.origin}/#/projects/${id}/run`);
      const editor = page.locator('.aggregate-editor');
      if (operation === 'select') {
        await editor.getByRole('button', { name: '候補から行を追加' }).click();
        const candidates = page.getByRole('dialog', { name: '行追加候補' });
        await candidates.getByRole('checkbox').check();
        await candidates.getByRole('button', { name: '選択した行を追加' }).click();
        await candidates.getByRole('button', { name: '行追加の結果を再確認' }).click();
        await expect(editor.getByRole('region', { name: /明細行/ })).toHaveCount(1);
        await expect(editor.getByLabel('内容', { exact: true })).toHaveValue('only candidate');
        expect(deliveries[0]?.attempt).toBeTruthy();
      } else {
        await editor.getByRole('button', { name: '行を削除', exact: true }).click();
        await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: '明細行削除の確認' });
        await dialog.getByRole('button', { name: '行を削除する', exact: true }).click();
        const retry = dialog.getByRole('button', { name: '明細削除の回答を再送' });
        await expect(retry).toBeVisible();
        await expect(dialog.getByRole('button', { name: '削除しない', exact: true })).toHaveCount(
          0,
        );
        await retry.click();
        await expect(dialog).toHaveCount(0);
        await expect(editor.getByRole('region', { name: /明細行/ })).toHaveCount(0);
      }
      expect(deliveries).toHaveLength(2);
      expect(deliveries[0]?.frame).toBeTruthy();
      expect(deliveries[1]).toEqual(deliveries[0]);
      using db = new DatabaseSync(join(host.root, id, 'data.sqlite3'), { readOnly: true });
      const detail = quote(physicalTable(db, f.document.id, f.detail.id));
      expect(db.prepare(`SELECT count(*) AS n FROM ${detail}`).get()!.n).toBe(
        operation === 'select' ? 0 : 1,
      );
    } finally {
      await page.context().close();
      await host.close();
    }
  });

for (const transport of ['direct', 'retained'] as const)
  test(`W1h granted runtime ${transport} CHECK approves one real removal without replay`, async ({
    page,
  }) => {
    const server = await timerServer({ workspaceRoots: true });
    try {
      const owner = timerOwner(server.origin)!;
      await page.context().clearCookies();
      await loginOwner(page.request, server.origin, owner.id, owner.password);
      const admin = { Origin: server.origin, 'x-xtea-tab': randomUUID() };
      const definition = headerDetailFixture('W1Check');
      const doc = definition.documents[0]!;
      const fn = doc.functions.find(({ type }) => type === 'XF310')!;
      doc.menus = [{ id: 'MAIN', name: 'Main', functions: [fn.id] }];
      fn.buttons.push(
        { action: 'CHECK', caption: 'Check' },
        { action: 'REMOVE_ROW', caption: 'Remove' },
      );
      const notes = doc.tables.find(({ id }) => id === 'W1Check_NOTE')!;
      doc.tables.find(({ id }) => id === 'W1Check_TASK')!.scripts = [
        {
          id: 'bd',
          name: 'BD',
          event: 'BD',
          phase: 'BR()',
          attributes: {},
          text: `
          const op=instance.createTableOperator('Update','${notes.id}');op.addKeyValue('DAY','2026-11-02');
          op.setValueOf('TEXT','BD pending');if(op.execute()!==1)throw Error('BD update failed');`,
        },
      ];
      const created = await page.request.post(server.origin + '/api/projects', {
        headers: admin,
        data: { name: 'Workspace removal CHECK' },
      });
      expect(created.ok(), await created.text()).toBe(true);
      const project = (await created.json()).project.id as string;
      const base = server.origin + '/api/projects/' + project;
      const save = await page.request.put(base + '/application', {
        headers: admin,
        data: { revision: 0, definition },
      });
      expect(save.ok(), await save.text()).toBe(true);
      const applied = await page.request.post(base + '/application/apply', {
        headers: admin,
        data: { revision: 1, documentId: doc.id },
      });
      expect(applied.ok(), await applied.text()).toBe(true);
      const key = { TENANT: '2026', CODE: 'A' };
      for (const [id, values] of [
        ['W1Check_PROJECT_EDIT', { ...key, TITLE: 'before' }],
        ['W1Check_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'detail' }],
        ['W1Check_NOTE_EDIT', { DAY: '2026-11-02', REF: 'A', TEXT: 'before' }],
      ] as const) {
        const row = await page.request.post(base + '/execute/' + id + '/records', {
          headers: { ...admin, 'x-xtea-record-attempt': randomUUID() },
          data: { definitionRevision: 1, values },
        });
        expect(row.status(), await row.text()).toBe(201);
      }
      const headers = await loginWorkspaceRuntime(page, server.origin, project);
      const send = (path: string, data: object, extra = {}) =>
        page.request.post(base + '/execute/' + path, { headers: { ...headers, ...extra }, data });
      const endpoint = fn.id + '/aggregate';
      const opened = await (transport === 'direct'
        ? send(endpoint, key)
        : send(fn.id + '/start', {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: key,
          }));
      expect(opened.ok(), await opened.text()).toBe(true);
      const state = await opened.json();
      const offer = transport === 'direct' ? state : state.pending.dialog.snapshot;
      const owned = {
        'x-xtea-aggregate-owner': offer.frameId,
        'x-xtea-aggregate-attempt': randomUUID(),
      };
      const draft = {
        key,
        definitionRevision: 1,
        revision: offer.revision,
        offerRevision: offer.offerRevision,
        header: {},
        rows: [
          {
            key: offer.rows[0].key,
            revision: offer.rows[0].revision,
            operation: 'delete',
            values: {},
          },
        ],
      };
      const reply = 'runs/' + state.id + '/reply';
      if (transport === 'direct') await openBrowserJsonOrigin(page, server.origin);
      const checked = await (transport === 'direct'
        ? browserJson(
            page,
            base + '/execute/' + endpoint + '/check',
            'POST',
            { ...headers, ...owned },
            draft,
          )
        : send(reply, {
            action: 'check',
            stepId: state.pending.stepId,
            values: {},
            aggregate: draft,
          }));
      expect(checked.ok(), await checked.text()).toBe(true);
      if ('request' in checked) {
        const wire = await checked.request().allHeaders();
        expect(offer.frameId).toMatch(/^[\da-f-]{36}$/i);
        expect(wire['x-xtea-aggregate-owner']).toBe(offer.frameId);
        expect(wire['x-xtea-aggregate-attempt']).toBe(owned['x-xtea-aggregate-attempt']);
        expect(wire['x-xtea-aggregate-attempt']).toMatch(/^[\da-f-]{36}$/i);
        expect(wire['x-xtea-aggregate-retry']).toBeUndefined();
      }
      const pending = await checked.json();
      if (transport === 'direct')
        expect(pending).toMatchObject({ kind: 'removal-approval', rowNumber: 1 });
      else
        expect(pending).toMatchObject({
          status: 'waiting',
          pending: { dialog: { kind: 'aggregateRemovalApproval' } },
        });
      const source =
        transport === 'direct'
          ? pending
          : { ...pending.pending.dialog, stepId: pending.pending.stepId };
      const { stepId, approvalId, revision } = source;
      const approve = (extra = {}) =>
        send(
          transport === 'direct' ? endpoint + '/check/approval' : reply,
          { stepId, approvalId, revision, approve: true },
          { ...(transport === 'direct' ? owned : {}), ...extra },
        );
      using db = new DatabaseSync(join(server.root, project, 'data.sqlite3'), { readOnly: true });
      const receipts = () =>
        db.prepare('SELECT body FROM xtea_workspace_receipts ORDER BY rowid').all();
      const note = () =>
        db.prepare(`SELECT TEXT FROM ${quote(physicalTable(db, doc.id, notes.id))}`).get()?.TEXT;
      const before = receipts();
      expect(note()).toBe('before');
      expect((await approve({ 'x-xtea-tab': randomUUID() })).ok()).toBe(false);
      expect(receipts()).toEqual(before);
      const approved = await approve();
      expect(approved.ok(), await approved.text()).toBe(true);
      const done = await approved.json();
      if (transport === 'direct') expect(done.kind).toBe('removal-reviewed');
      else
        expect(done).toMatchObject({
          status: 'waiting',
          pending: { dialog: { kind: 'aggregate' } },
        });
      expect(note()).toBe('BD pending');
      const after = receipts();
      expect(after).toHaveLength(before.length + 1);
      const replay = await approve();
      if (replay.ok()) expect(await replay.json()).toEqual(done);
      else expect(replay.status()).toBe(409);
      expect(receipts()).toEqual(after);
      expect(
        db.prepare(`SELECT LABEL FROM ${quote(physicalTable(db, doc.id, 'W1Check_TASK'))}`).all(),
      ).toEqual([{ LABEL: 'detail' }]);
    } finally {
      await page.context().close();
      await server.close();
    }
  });

test('W1c real direct SAVE with approved detail DELETE parks and retries only its checkpoint', async ({
  page,
}) => {
  const server = await timerServer({ workspaceRoots: true, authorizeRetry: () => true });
  try {
    const owner = timerOwner(server.origin)!;
    await page.context().clearCookies();
    await page.context().setExtraHTTPHeaders({ Origin: server.origin });
    await loginOwner(page.request, server.origin, owner.id, owner.password);
    const headers = { Origin: server.origin, 'x-xtea-tab': randomUUID() };
    const def = headerDetailFixture('WSAVE');
    const doc = def.documents[0]!;
    const fn = doc.functions.find(({ type }) => type === 'XF310')!;
    fn.buttons.push(
      { action: 'CHECK', caption: 'Check' },
      { action: 'REMOVE_ROW', caption: 'Remove' },
    );
    const project = (
      await (
        await page.request.post(server.origin + '/api/projects', {
          headers,
          data: { name: 'Workspace SAVE' },
        })
      ).json()
    ).project.id as string;
    const base = server.origin + '/api/projects/' + project;
    const save = await page.request.put(base + '/application', {
      headers,
      data: { revision: 0, definition: def },
    });
    expect(save.ok(), await save.text()).toBe(true);
    const applied = await page.request.post(base + '/application/apply', {
      headers,
      data: { revision: 1, documentId: doc.id },
    });
    expect(applied.ok(), await applied.text()).toBe(true);
    const key = { TENANT: '2026', CODE: 'A' };
    for (const [id, values] of [
      ['WSAVE_PROJECT_EDIT', { ...key, TITLE: 'seed' }],
      ['WSAVE_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'detail' }],
      ['WSAVE_NOTE_EDIT', { DAY: '2026-11-02', REF: 'A', TEXT: 'seed' }],
    ] as const) {
      const created = await page.request.post(base + '/execute/' + id + '/records', {
        headers: { ...headers, 'x-xtea-record-attempt': randomUUID() },
        data: { definitionRevision: 1, values },
      });
      expect(created.status(), await created.text()).toBe(201);
    }
    const endpoint = base + '/execute/' + fn.id + '/aggregate';
    const loaded = await page.request.post(endpoint, { headers, data: key });
    expect(loaded.ok(), await loaded.text()).toBe(true);
    const offer = await loaded.json();
    const owned = { ...headers, 'x-xtea-aggregate-owner': offer.frameId };
    const draft = {
      key,
      definitionRevision: 1,
      revision: offer.revision,
      offerRevision: offer.offerRevision,
      header: { TITLE: 'updated' },
      rows: [
        {
          key: offer.rows[0].key,
          revision: offer.rows[0].revision,
          operation: 'delete',
          values: {},
        },
      ],
    };
    const checked = await page.request.post(endpoint + '/check', {
      headers: { ...owned, 'x-xtea-aggregate-attempt': randomUUID() },
      data: draft,
    });
    expect(checked.ok(), await checked.text()).toBe(true);
    const { kind, rowNumber, ...step } = await checked.json();
    expect({ kind, rowNumber }).toEqual({ kind: 'removal-approval', rowNumber: 1 });
    const approved = await page.request.post(endpoint + '/check/approval', {
      headers: owned,
      data: { ...step, approve: true },
    });
    expect(approved.ok(), await approved.text()).toBe(true);
    const reviewed = await approved.json();
    expect(reviewed.kind).toBe('removal-reviewed');
    using observer = new DatabaseSync(join(server.root, project, 'data.sqlite3'));
    const notes = quote(physicalTable(observer, doc.id, 'WSAVE_NOTE'));
    const detail = quote(physicalTable(observer, doc.id, 'WSAVE_TASK'));
    const receipts = () =>
      observer.prepare('SELECT id FROM xtea_workspace_receipts ORDER BY rowid').all();
    const prefix = receipts();
    observer.prepare(`UPDATE ${notes} SET TEXT=?`).run('external conflict');
    const write = { ...owned, 'x-xtea-aggregate-attempt': randomUUID() };
    const send = (extra = {}) =>
      page.request.put(endpoint, { headers: { ...write, ...extra }, data: reviewed.input });
    const first = await send();
    expect(first.status(), await first.text()).toBe(409);
    const conflict = await first.json();
    expect(conflict).toMatchObject({
      kind: 'checkpoint-conflict',
      checkpointId: expect.any(String),
    });
    expect(await (await send()).json()).toEqual(conflict);
    expect(receipts()).toEqual(prefix);
    expect(observer.prepare(`SELECT LABEL FROM ${detail}`).all()).toEqual([{ LABEL: 'detail' }]);
    observer.prepare(`UPDATE ${notes} SET TEXT=?`).run('seed');
    const retry = {
      'x-xtea-aggregate-checkpoint': conflict.checkpointId,
      'x-xtea-aggregate-retry': randomUUID(),
    };
    const settled = await send(retry);
    expect(settled.ok(), await settled.text()).toBe(true);
    expect(await settled.json()).toEqual({ kind: 'updated', key });
    expect(await (await send(retry)).json()).toEqual({ kind: 'updated', key });
    expect(observer.prepare(`SELECT LABEL FROM ${detail}`).all()).toEqual([]);
    expect(receipts()).toHaveLength(prefix.length + 1);
  } finally {
    await page.context().close();
    await server.close();
  }
});

for (const alternate of [false, true])
  for (const nonempty of [false, true])
    test(`RV05 browser ${alternate ? 'date/char routes' : 'composite/integer orders'}: candidate cancellation retains ${nonempty ? 'grid' : 'empty'} DELETE context`, async ({
      page,
    }) => {
      const f = aggregateCandidateDeleteFixture(alternate);
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: f.document.name } })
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
      const create = async (table: string, values: object) => {
        expect(
          (
            await page.request.post(base + '/execute/' + table + '_CRUD/records', {
              headers: recordSeedHeaders(),
              data: { definitionRevision: 1, values },
            })
          ).ok(),
        ).toBe(true);
      };
      await create(f.header.id, { ...f.key, TITLE: 'original header' });
      await create(f.dictionary.id, { STATE: 'Y', DESCRIPTION: 'grid alias' });
      for (const row of f.candidates) await create(f.source.id, row);
      if (nonempty) for (const row of f.lines) await create(f.detail.id, row);
      const raw = () => {
        const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
        try {
          return {
            rows: f.document.tables.map((table) =>
              db
                .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, table.id)))
                .all(),
            ),
            history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
            versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
          };
        } finally {
          db.close();
        }
      };
      await page.goto('/#/projects/' + project.id + '/run');
      await page.getByRole('button', { name: /original header/ }).click();
      const editor = page.locator('.aggregate-editor');
      await expect(editor.getByRole('region')).toHaveCount(nonempty ? 2 : 0);
      const before = raw();
      await editor.getByRole('button', { name: '候補から行を追加', exact: true }).click();
      await settled(page);
      const candidates = page.getByRole('dialog', { name: '行追加候補', exact: true });
      await expect(candidates.getByRole('checkbox')).toHaveCount(3);
      await candidates.getByRole('button', { name: '追加を取り消す', exact: true }).click();
      await expect(candidates).toHaveCount(0);
      expect(raw()).toEqual(before);
      await editor.getByRole('button', { name: '見出しを削除（定義操作）', exact: true }).click();
      const confirmation = page.getByRole('dialog', { name: '見出し削除の確認', exact: true });
      await confirmation.getByRole('button', { name: '削除しない', exact: true }).click();
      await expect(editor.getByRole('alert')).toContainText('取り消し');
      expect(raw()).toEqual(before);
      await editor.getByRole('button', { name: '見出しを削除（定義操作）', exact: true }).click();
      const reply = (choice?: number) =>
        page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            /\/runs\/[^/]+\/reply$/.test(response.url()) &&
            (choice === undefined || response.request().postDataJSON().choice === choice),
        );
      const deletionReply = reply(0);
      await confirmation.getByRole('button', { name: '削除する', exact: true }).click();
      let execution = await (await deletionReply).json();
      if (nonempty) {
        await expect(editor.getByRole('alert')).toContainText('参照され');
        expect(raw()).toEqual(before);
        const closed = reply();
        await editor.getByRole('button', { name: '画面を閉じる', exact: true }).click();
        execution = await (await closed).json();
      }
      await expect(editor).toHaveCount(0);
      expect(execution.result.GRID_BD).toBe(true); // identity/value/oldValue/alias checks ran in header BD.
      expect(execution.result.QUERY_RAN).toBe(true);
      expect(execution.result.RETURN_CODE).toBe(nonempty ? '21' : '30');
      const after = raw();
      if (nonempty) expect(after).toEqual(before);
      else {
        expect(after.rows).toEqual(before.rows.map((rows, index) => (index === 0 ? [] : rows)));
        expect(after.history.slice(0, -1)).toEqual(before.history);
        expect(after.history.at(-1)).toMatchObject({ function_id: f.edit.id, operation: 'delete' });
        expect(after.versions.filter((row) => row.table_id !== f.header.id)).toEqual(
          before.versions.filter((row) => row.table_id !== f.header.id),
        );
        expect(after.versions).toHaveLength(before.versions.length);
        expect(after.versions.filter((row) => row.table_id === f.header.id)).not.toEqual(
          before.versions.filter((row) => row.table_id === f.header.id),
        );
      }
    });

test('11b private retained CHECK replies approve two ordered rows without replay', async ({
  page,
}) => {
  const f = borrowedRemovalFixture('batch-fatal');
  try {
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: '11b retained approval' } })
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
    const present = (state: Parameters<typeof borrowedRemovalPresentation>[0]) =>
      borrowedRemovalPresentation(state, f.document);
    await page.route(`**${base}/execute/${f.root.id}/start`, async (route) => {
      const state = await f.start();
      const dialog = state.pending!.dialog;
      if (dialog.kind !== 'aggregate') throw Error('Expected private retained editor');
      // Restore an editor draft containing the embedded intents, as opposed to
      // sending the separate selected REMOVE_ROW gesture for each row.
      const { snapshot } = dialog;
      dialog.input = {
        definitionRevision: snapshot.definitionRevision,
        key: snapshot.header.key,
        revision: snapshot.revision,
        offerRevision: snapshot.offerRevision,
        header: {},
        rows: snapshot.rows.map(({ key, revision }) => ({
          key,
          revision,
          operation: 'delete',
          values: {},
        })),
      };
      await route.fulfill({ json: present(state) });
    });
    const replies: string[] = [];
    await page.route(`**${base}/execute/runs/${f.launchId}/reply`, async (route) => {
      const body: unknown = route.request().postDataJSON();
      const check = retainedAggregateCheckRequestSchema.safeParse(body);
      const outcome = check.success
        ? await f.remove(check.data)
        : await (async () => {
            const choice = retainedAggregateRemovalReplySchema.parse(body);
            expect(replies).not.toContain(choice.approvalId);
            expect(choice.approve).toBe(true);
            replies.push(choice.approvalId);
            return f.run.replyRemovalApproval(choice);
          })();
      await route.fulfill({ json: present(borrowedRemovalState(f.launchId, f.root.id, outcome)) });
    });
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: /U3 private host.*U3_ROOT/ }).click();
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'プロジェクトと作業を一括編集', exact: true });
    await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
    const approval = page.getByRole('dialog', { name: '明細行削除の確認', exact: true });
    const yes = approval.getByRole('button', { name: '行を削除する', exact: true });
    await expect(yes).toBeEnabled();
    expect(f.read()).toEqual(f.prefix());
    const first = f.live();
    const nextApproval = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/runs/${f.launchId}/reply`) &&
        response.request().postDataJSON().approve === true,
    );
    await yes.click();
    const next = await (await nextApproval).json();
    expect(next.pending.dialog).toMatchObject({
      kind: 'aggregateRemovalApproval',
      rowKind: 'current',
    });
    await expect(yes).toBeEnabled();
    expect(f.read()).toEqual(first);
    expect(f.live().marks).toContainEqual(expect.objectContaining({ ID: 5, TEXT: 'later B' }));
    await yes.click();
    await expect(approval).toHaveCount(0);
    await expect(editor).toHaveCount(0);
    expect(replies).toHaveLength(2);
    expect(f.phases.filter((phase) => phase === 'header BD AS')).toHaveLength(2);
    expect(f.rewinds).toHaveLength(1);
    expect(f.read()).toEqual(first);
  } finally {
    await f.dispose();
  }
});

for (const scenario of [
  'check',
  'save',
  'lost CHECK',
  'conflict',
  'removal Yes',
  'removal No',
] as const)
  test(`10c standalone ${scenario}: private outcome and replay`, async ({ page }) => {
    const action = scenario === 'save' ? 'save' : 'check';
    const loss = scenario === 'lost CHECK';
    const conflict = scenario === 'conflict';
    const removal = scenario.startsWith('removal');
    const f = syncAggregateFixture(false, removal ? 'removal' : undefined);
    try {
      const { project } = await (
        await page.request.post('/api/projects', { data: { name: '10c standalone action' } })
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
      const owned = f.open({ ...f.key, TENANT: '02026' });
      if (conflict) f.workspace.conflicts.remaining = 1;
      const durable = f.durable();
      const originalOffer = owned.offer().offerRevision;
      // Mount the actual legacy standalone consumer, without activating a
      // workspace adapter in the browser's public server.
      await page.route('**' + base + '/execute', async (route) => {
        const response = await route.fetch();
        const value = await response.json();
        await route.fulfill({
          response,
          json: {
            ...value,
            execution: {
              aggregateOwner: { functionId: f.fn.id, key: { ...f.key, TENANT: '02026' } },
            },
          },
        });
      });
      let reads = 0;
      const outcomes: unknown[] = [];
      const attempts: { id: string; body: string | null }[] = [];
      let rowRequests = 0;
      const choices: boolean[] = [];
      await page.route('**' + base + '/execute/' + f.fn.id + '/aggregate**', async (route) => {
        const request = route.request();
        if (request.url().endsWith('/aggregate') && request.method() === 'POST') {
          reads++;
          await route.fulfill({ json: owned.offer(request.postDataJSON()) });
        } else if (request.url().endsWith('/aggregate/check/approval')) {
          const reply = ownedAggregateApprovalReplySchema.parse(request.postDataJSON());
          choices.push(reply.approve);
          const result = ownedAggregateWritePresentation(owned.resume(reply), f.document, f.fn);
          if (scenario === 'removal Yes' && choices.length === 1) await route.abort('failed');
          else await route.fulfill({ json: result });
        } else if (request.url().endsWith('/aggregate/check') || request.method() === 'PUT') {
          const id = request.headers()['x-xtea-aggregate-attempt'];
          expect(id).toMatch(/^[a-f0-9-]{36}$/);
          const operation = request.method() === 'PUT' ? 'save' : 'check';
          expect(operation).toBe(action);
          attempts.push({ id: id!, body: request.postData() });
          const draft = aggregateWriteSchema.parse(request.postDataJSON());
          expect(draft.key).toEqual(f.key);
          const result = ownedAggregateWritePresentation(
            owned.run(operation, id!, draft, request.headers()['x-xtea-aggregate-recover'] === '1'),
            f.document,
            f.fn,
          );
          outcomes.push(result);
          if (loss && attempts.length === 1) await route.abort('failed');
          else
            await route.fulfill({
              json: result,
              status: result.kind === 'checkpoint-conflict' ? 409 : 200,
            });
        } else {
          rowRequests++;
          await route.continue();
        }
      });
      await page.goto('/#/projects/' + project.id + '/run');
      const editor = page.locator('.aggregate-editor');
      const title = editor.getByLabel('プロジェクト名', { exact: true });
      await title.fill(
        removal
          ? scenario === 'removal Yes'
            ? 'fatal'
            : 'open'
          : loss
            ? 'replay'
            : conflict
              ? 'open'
              : 'close',
      );
      await expect(
        editor.getByText(
          'この同期編集では行追加・プロンプト操作は未対応です。行の削除は入力確認で承認します。',
        ),
      ).toBeVisible();
      await expect(editor.getByRole('button', { name: '行を追加', exact: true })).toBeDisabled();
      if (removal) {
        await editor
          .getByRole('region', { name: '明細行 1', exact: true })
          .getByRole('button', { name: '行を削除', exact: true })
          .click();
        if (scenario === 'removal Yes')
          await editor
            .getByRole('region', { name: '明細行 2', exact: true })
            .getByRole('button', { name: '行を削除', exact: true })
            .click();
      }
      await editor
        .getByRole('button', {
          name: action === 'check' ? '入力を確認' : 'まとめて保存',
          exact: true,
        })
        .click();
      if (removal) {
        const approval = page.getByRole('dialog', { name: '明細行削除の確認' });
        await expect(approval).toBeVisible();
        expect(f.durable()).toEqual(durable);
        expect(f.pending().marks.map(({ ID }) => ID)).toEqual([1, 2, 11]);
        if (scenario === 'removal No') {
          await approval.getByRole('button', { name: '削除しない' }).click();
          await expect(approval).toHaveCount(0);
          await expect(editor.getByText('明細行の削除を取り消しました。')).toBeVisible();
          await expect(
            editor.getByRole('region', { name: '明細行 1', exact: true }).getByLabel('作業名'),
          ).toHaveValue('before');
          expect(f.durable()).toEqual(durable);
          expect(f.workspace.receipts).toHaveLength(0);
          expect(choices).toEqual([false]);
        } else {
          await expect(approval).toContainText('明細行 1 を');
          await approval.getByRole('button', { name: '行を削除する' }).click();
          const recover = editor.getByRole('button', { name: '同じ操作の結果を確認' });
          await expect(recover).toBeEnabled();
          await expect(title).toHaveValue('fatal');
          await expect(title).toBeDisabled();
          const prefix = f.durable();
          const pending = f.pending();
          expect(prefix.marks.map(({ ID }) => ID)).toEqual([1, 2, 11, 21]);
          await recover.click();
          await expect(approval).toContainText('明細行 2 を');
          expect(choices).toEqual([true]);
          expect(attempts).toEqual([attempts[0], attempts[0]]);
          expect(f.workspace.receipts).toHaveLength(1);
          expect(f.durable()).toEqual(prefix);
          expect(f.pending()).toEqual(pending);
          await approval.getByRole('button', { name: '行を削除する' }).click();
          await expect(
            page.getByRole('alert').filter({ hasText: '一括編集を終了しました（99）' }),
          ).toBeVisible();
          expect(choices).toEqual([true, true]);
          expect(f.durable()).toEqual(prefix);
          expect(f.pending()).toEqual(prefix);
          expect(f.workspace.receipts).toHaveLength(1);
        }
        expect(attempts).toHaveLength(scenario === 'removal Yes' ? 2 : 1);
        expect(rowRequests).toBe(0);
        return;
      }
      if (loss) {
        const recover = editor.getByRole('button', { name: '同じ操作の結果を確認' });
        await expect(recover).toBeEnabled();
        await expect(title).toBeDisabled();
        expect(reads).toBe(1);
        const published = f.durable();
        expect(published.marks).toContainEqual({ ID: 3 });
        expect(owned.offer().offerRevision).not.toBe(originalOffer);
        await expect(title).toHaveValue('replay');
        await recover.click();
        await expect(
          editor.getByText('入力内容を確認しました。まだ保存していません。', { exact: true }),
        ).toBeVisible();
        await expect(title).toHaveValue('calculated by CHECK');
        expect(attempts).toEqual([attempts[0], attempts[0]]);
        expect(reads).toBe(2);
        expect(f.workspace.receipts).toHaveLength(1);
        expect(f.durable()).toEqual(published);
        expect(rowRequests).toBe(0);
        return;
      }
      if (conflict) {
        await expect(
          page.getByRole('alert').filter({ hasText: '未確定の変更は保持されています' }),
        ).toBeVisible();
        await expect(editor).toHaveCount(0);
        expect(reads).toBe(1);
        expect(f.workspace.receipts).toHaveLength(0);
        expect(f.durable()).toEqual(durable);
        return;
      }
      const code = action === 'check' ? '21' : '20';
      await expect(
        page.getByRole('alert').filter({ hasText: '一括編集を終了しました（' + code + '）' }),
      ).toBeVisible();
      await expect(editor).toHaveCount(0);
      await expect(
        page.getByText('入力内容を確認しました。まだ保存していません。', { exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByText('見出しと明細をまとめて保存しました。', { exact: true }),
      ).toHaveCount(0);
      expect(outcomes).toEqual([
        expect.objectContaining({
          kind: 'closed',
          result: expect.objectContaining({ RETURN_CODE: code }),
        }),
      ]);
      expect(reads).toBe(1);
      expect(f.durable()).toEqual(durable);
      expect(f.pending()).toEqual(durable);
    } finally {
      await f.dispose();
    }
  });

test('11b recovers the latest draft after a later row refusal and retries CHECK', async ({
  page,
}) => {
  const f = borrowedRemovalFixture('batch-correct');
  try {
    const { project } = await (
      await page.request.post('/api/projects', { data: { name: '11b recover draft' } })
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
    const present = (state: Parameters<typeof borrowedRemovalPresentation>[0]) =>
      borrowedRemovalPresentation(state, f.document);
    let revision: string | undefined;
    let recoveredRevision: string | undefined;
    let recovered = false;
    await page.route(`**${base}/execute/${f.root.id}/start`, async (route) => {
      const state = await f.start();
      const dialog = state.pending!.dialog;
      if (dialog.kind !== 'aggregate') throw Error('Expected private editor');
      const { snapshot } = dialog;
      revision = snapshot.offerRevision;
      dialog.input = {
        key: snapshot.header.key,
        definitionRevision: snapshot.definitionRevision,
        revision: snapshot.revision,
        offerRevision: revision,
        header: {},
        rows: [
          { operation: 'create', rowId: f.newRowId, values: { SEQ: '3', LABEL: 'new draft' } },
          ...snapshot.rows.map(({ key, revision }) => ({
            key,
            revision,
            operation: 'update' as const,
            values: {},
          })),
        ],
      };
      await route.fulfill({ json: present(state) });
    });
    await page.route(`**${base}/execute/runs/${f.launchId}/reply`, async (route) => {
      const body: unknown = route.request().postDataJSON();
      const check = retainedAggregateCheckRequestSchema.safeParse(body);
      const finish = (outcome: Awaited<ReturnType<typeof f.remove>>) =>
        present(borrowedRemovalState(f.launchId, f.root.id, outcome));
      if (check.success && !recovered) {
        // The relay supplies the embedded gestures; the actual editor sends
        // the binary control input and later submits the recovered draft.
        expect(check.data.aggregate.rows[2]!.binaryInputs).toEqual(['PAYLOAD']);
        check.data.aggregate.rows[2]!.operation = 'delete';
        await route.fulfill({
          json: finish(await f.remove({ ...check.data, removeNewRows: [0] })),
        });
      } else if (check.success) {
        expect(check.data.aggregate.offerRevision).toBe(recoveredRevision);
        expect(check.data.aggregate.rows).toHaveLength(2);
        expect(check.data.aggregate.rows[1]).toMatchObject({
          operation: 'update',
          values: { LABEL: 'corrected B' },
        });
        expect(check.data.aggregate.rows[1]).not.toHaveProperty('binaryInputs');
        f.retry(check.data);
        await route.fulfill({ json: finish(await answered!) });
      } else {
        answered = f.run.replyRemovalApproval(retainedAggregateRemovalReplySchema.parse(body));
        const state = await Promise.race([f.editor, answered.then(finish)]);
        const dialog = state.pending?.dialog;
        if (dialog?.kind !== 'aggregate') throw Error('Expected a correctable editor');
        recovered = true;
        recoveredRevision = dialog.input?.offerRevision;
        expect(recoveredRevision).toBe(dialog.snapshot.offerRevision);
        expect(recoveredRevision).not.toBe(revision);
        expect(dialog.snapshot.previews?.[f.newRowId]).toBeUndefined();
        expect(dialog.input?.rows).toHaveLength(2);
        await route.fulfill({ json: present(state) });
      }
    });
    let answered: ReturnType<typeof f.run.replyRemovalApproval> | undefined;
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByRole('button', { name: /U3 private host.*U3_ROOT/ }).click();
    await page.getByRole('button', { name: '処理を開始', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'プロジェクトと作業を一括編集', exact: true });
    const row = (n: number) => editor.getByRole('region', { name: `明細行 ${n}`, exact: true });
    await chooseFiles(row(3).getByLabel('Attachmentを選択'), {
      name: 'payload.bin',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from([1, 2, 3]),
    });
    const check = editor.getByRole('button', { name: '入力を確認', exact: true });
    await check.click();
    const approval = page.getByRole('dialog', { name: '明細行削除の確認', exact: true });
    await approval.getByRole('button', { name: '行を削除する', exact: true }).click();
    await expect(approval).toHaveCount(0);
    await expect(editor.getByText('変更できないバイナリ項目です: U3_TASK.PAYLOAD')).toBeVisible();
    await expect(row(3)).toHaveCount(0);
    await expect(row(2).getByLabel('Attachmentを選択')).toBeDisabled();
    expect(f.workspace.receipts).toHaveLength(2);
    const settled = f.read();
    await row(2).getByLabel('作業名', { exact: true }).fill('corrected B');
    await check.click();
    await expect(editor).toHaveCount(0);
    expect(f.workspace.receipts).toHaveLength(3);
    expect(f.phases.filter((phase) => phase === 'header BD AS')).toHaveLength(1);
    expect(f.read()).toEqual(settled);
  } finally {
    await f.dispose();
  }
});

test('RV-03 DELETE veto visibly refuses DELETE retry before confirmation', async ({ page }) => {
  const f = aggregateNumberingDeleteFixture();
  f.aggregate.details[0]!.scripts.push({
    id: 'close-on-ad',
    name: '',
    event: 'AD',
    phase: '',
    attributes: {},
    text: "Documents_TITLE.setError('marked by detail AD');instance.cancelWithMessage('');",
  });
  f.aggregate.scripts.push({
    id: 'active-bd',
    name: '',
    event: 'BD',
    phase: '',
    attributes: {},
    text: "instance.setProcessLog('header BD');",
  });
  const { project } = await (
    await page.request.post('/api/projects', { data: { name: 'DELETE veto' } })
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
  for (const [fn, values] of [
    ['HeaderEdit', { ...f.key, TITLE: 'original' }],
    ['LineEdit', { ...f.rowLinks(f.key), TEXT: 'original detail' }],
  ] as const)
    expect(
      (
        await page.request.post(base + '/execute/' + fn + '/records', {
          headers: recordSeedHeaders(),
          data: { definitionRevision: 1, values },
        })
      ).ok(),
    ).toBe(true);
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByRole('button', { name: /採番と見出し削除.*Aggregate/ }).click();
  await page.getByRole('button', { name: 'north / A / original', exact: true }).click();
  const editor = page.locator('.aggregate-editor');
  await editor.getByRole('button', { name: '行を削除', exact: true }).click();
  const remove = editor.getByRole('button', { name: '見出しを削除（定義操作）', exact: true });
  const confirm = page.getByRole('dialog', { name: '見出し削除の確認', exact: true });
  await remove.click();
  await confirm.getByRole('button', { name: '削除する', exact: true }).click();
  const notice = editor.locator('.notice[role="alert"]');
  await expect(notice).toContainText('marked by detail AD');
  await expect(confirm).toHaveCount(0);
  const refused = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/runs\/[^/]+\/reply$/.test(response.url()) &&
      response.request().postDataJSON().action === 'delete',
  );
  await remove.click();
  const ended = await (await refused).json();
  expect(ended.status).toBe('failed');
  expect(ended.error).toContain('DELETE');
  await expect(confirm).toHaveCount(0);
  expect(ended.pending).toBeUndefined();
  await expect(editor).toHaveCount(0);
  await expect(page.getByText(ended.error, { exact: true }).first()).toBeVisible();
});

for (const imported of [false, true]) {
  test(`R22 ${imported ? 'native date-key schedule' : 'Web composite-key invoices'}: author/save/reload numbering, CHECK, save and header confirmation/cancel/delete`, async ({
    page,
  }) => {
    const f = aggregateNumberingDeleteFixture(imported);
    const create = imported
      ? await page.request.post('/api/imports', {
          data: {
            name: 'Imported R22',
            files: [
              {
                name: 'Calendar.xeaf',
                base64: Buffer.from(aggregateNumberingDeleteXml()).toString('base64'),
              },
            ],
          },
        })
      : await page.request.post('/api/projects', { data: { name: 'Web R22' } });
    expect(create.ok()).toBe(true);
    const { project } = await create.json();
    const base = '/api/projects/' + project.id;
    let application = await (await page.request.get(base + '/application')).json();
    const definition = imported ? application.definition : f.definition;
    const document = definition.documents[0];
    const line = document.tables.find((item: { id: string }) => item.id === f.line.id);
    line.attributes.DetailRowNumberAuto = 'F';
    line.references[0].enforce = true;
    const fn = document.functions.find((item: { id: string }) => item.id === 'Aggregate');
    // O01 extends the existing R22 cases: actual AS numeric totals over the live
    // kept/new/deleted set, not independent AUTO_NUMBER as a summary proxy.
    document.tables
      .find((table: { id: string }) => table.id === f.header.id)
      .fields.push({
        ...newField('TOTAL', 'AS合計'),
        type: 'INTEGER',
        size: 12,
      });
    fn.fields.push({
      source: f.header.id + '.TOTAL',
      caption: 'AS合計',
      visible: true,
      options: '',
    });
    fn.scripts.push({
      id: 'o01-summary-reset',
      name: '',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `${f.header.id}_TOTAL.value=0;`,
    });
    fn.details[0].scripts.push({
      id: 'o01-summary-add',
      name: '',
      event: 'BU;BC',
      phase: 'AS()',
      attributes: {},
      text: `${f.header.id}_TOTAL.value=Number(${f.header.id}_TOTAL.value)+Number(${f.line.id}_${f.number}.value);`,
    });
    fn.details[0].scripts.push({
      id: 'number-visible',
      name: 'number-visible',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `if(${f.line.id}_TEXT.value==='') ${f.line.id}_TEXT.value='番号'+${f.line.id}_${f.number}.value;`,
    });
    fn.details[0].scripts.push({
      id: 'protect-edited',
      name: '',
      event: 'BD',
      phase: 'BR()',
      attributes: {},
      text: `if(${f.line.id}_TEXT.value==='protected') ${f.line.id}_TEXT.setError('edited row protected');`,
    });
    fn.scripts.push({
      id: 'clear-after-detail',
      name: '',
      event: 'BD',
      phase: 'AS()',
      attributes: {},
      text: `${f.line.id}_TEXT.setError(false);`,
    });
    const child = newFunction('ReturnNumber', f.header, 'XF000');
    child.scripts = [
      {
        id: 'return',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: "instance.returnMap.put('NATIVE','10');instance.returnMap.put('TEXT','external');instance.returnMap.put('RETURN_CODE','10');",
      },
    ];
    document.functions.push(child);
    fn.buttons.push({
      caption: '番号を外部追加',
      position: 3,
      action: `CALL_TO_ADD(ReturnNumber) GET_FROM(NATIVE;TEXT) GET_TO(${f.line.id}.${f.number};${f.line.id}.TEXT)`,
    });
    fn.details[0].scripts.push({
      id: 'mapped-number',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `if(${f.line.id}_TEXT.value==='external') { if(String(${f.line.id}_${f.number}.value)!=='10') throw Error('mapped number overwritten'); ${f.line.id}_TEXT.value='番号10'; }`,
    });
    const raw = () => {
      const db = openDatabase(join(e2eDataRoot(), project.id, 'data.sqlite3'));
      try {
        return {
          header: db
            .prepare('SELECT * FROM ' + quote(physicalTable(db, document.id, f.header.id)))
            .all(),
          rows: db
            .prepare('SELECT * FROM ' + quote(physicalTable(db, document.id, f.line.id)))
            .all(),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        };
      } finally {
        db.close();
      }
    };
    expect(
      (
        await page.request.put(base + '/application', {
          data: { revision: application.revision, definition },
        })
      ).ok(),
    ).toBe(true);
    await page.goto('/#/projects/' + project.id + '/editor');
    await page.getByRole('button', { name: /Aggregate/ }).click();
    await page.getByRole('checkbox', { name: '明細行番号を自動採番する', exact: true }).check();
    await page.getByRole('button', { name: '設計を保存', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '設計を保存しました' })).toBeVisible();
    await reloadSettled(page);
    await page.getByRole('button', { name: /Aggregate/ }).click();
    await expect(
      page.getByRole('checkbox', { name: '明細行番号を自動採番する', exact: true }),
    ).toBeChecked();
    application = await (await page.request.get(base + '/application')).json();
    const savedLine = application.definition.documents[0].tables.find(
      (item: { id: string }) => item.id === f.line.id,
    );
    expect(savedLine.attributes).toMatchObject({
      DetailRowNumberAuto: 'T',
      RetainedUnknown: 'opaque',
    });
    const revision = application.revision;
    expect(
      (
        await page.request.post(base + '/application/apply', {
          data: { revision, documentId: document.id },
        })
      ).ok(),
    ).toBe(true);
    for (const key of [f.key, f.otherKey]) {
      expect(
        (
          await page.request.post(base + '/execute/HeaderEdit/records', {
            headers: recordSeedHeaders(),
            data: { definitionRevision: revision, values: { ...key, TITLE: 'original' } },
          })
        ).ok(),
      ).toBe(true);
      expect(
        (
          await page.request.post(base + '/execute/LineEdit/records', {
            headers: recordSeedHeaders(),
            data: {
              definitionRevision: revision,
              values: { ...f.rowLinks(key), TEXT: 'original line' },
            },
          })
        ).ok(),
      ).toBe(true);
    }
    await page.goto('/#/projects/' + project.id + '/run');
    await reloadSettled(page); // API apply happened after this SPA's editor load.
    await page.getByRole('button', { name: /採番と見出し削除.*Aggregate/ }).click();
    const keyLabel = imported ? '2026-10-01 / original' : 'north / A / original';
    await page.getByRole('button', { name: keyLabel, exact: true }).click();
    const editor = page.locator('.aggregate-editor');
    await editor.getByRole('button', { name: '行を追加', exact: true }).click();
    const added = editor.getByRole('region', { name: '明細行 2', exact: true });
    await expect(added.getByLabel('明細名', { exact: true })).toHaveValue('番号2');
    await editor
      .locator('.aggregate-header')
      .getByLabel('見出し名', { exact: true })
      .fill('saved header');
    await added.getByLabel('明細名', { exact: true }).fill('saved line');
    const beforeCheck = raw();
    await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
    await expect(editor.getByRole('alert')).toContainText('まだ保存');
    await expect(editor.getByLabel('AS合計', { exact: true })).toHaveValue('3');
    await settled(page);
    expect(raw()).toEqual(beforeCheck);
    await reloadSettled(page);
    await expect(added.getByLabel('明細名', { exact: true })).toHaveValue('saved line');
    await editor.getByRole('button', { name: 'まとめて保存', exact: true }).click();
    await expect(
      editor.locator('.aggregate-header').getByLabel('見出し名', { exact: true }),
    ).toHaveValue('saved header');
    await expect(editor.getByRole('region')).toHaveCount(2);
    await settled(page);
    expect(raw().header.find((row) => row.TITLE === 'saved header')?.TOTAL).toBe(3);
    await editor.getByRole('button', { name: '番号を外部追加', exact: true }).click();
    const external = editor.getByRole('region', { name: '明細行 3', exact: true });
    await expect(external.getByLabel('明細名', { exact: true })).toHaveValue('番号10');
    await editor.getByRole('button', { name: 'まとめて保存', exact: true }).click();
    await expect(external.getByLabel('明細名', { exact: true })).toHaveValue('番号10');
    await expect.poll(() => raw().rows.some((row) => String(row[f.number]) === '10')).toBe(true);
    await settled(page);
    expect(raw().header.find((row) => row.TITLE === 'saved header')?.TOTAL).toBe(13);
    const afterSaved = raw();
    await external.getByRole('button', { name: '行を削除', exact: true }).click();
    await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
    await expect(editor.getByLabel('AS合計', { exact: true })).toHaveValue('3');
    await settled(page);
    expect(raw()).toEqual(afterSaved);
    await external.getByRole('button', { name: '削除を取り消す', exact: true }).click();
    const first = editor.getByRole('region', { name: '明細行 1', exact: true });
    await first.getByLabel('明細名', { exact: true }).fill('protected');
    for (const region of await editor.getByRole('region').all())
      await region.getByRole('button', { name: '行を削除', exact: true }).click();
    // BD protection blocks this CHECK until corrected; no leaked partial total.
    await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
    await expect(editor.getByRole('alert')).toContainText('edited row protected');
    await settled(page);
    expect(raw()).toEqual(afterSaved);
    await first.getByRole('button', { name: '削除を取り消す', exact: true }).click();
    await first.getByLabel('明細名', { exact: true }).fill('allowed');
    await first.getByRole('button', { name: '行を削除', exact: true }).click();
    await editor.getByRole('button', { name: '入力を確認', exact: true }).click();
    await expect(editor.getByRole('alert')).toContainText('まだ保存');
    await expect(editor.getByLabel('AS合計', { exact: true })).toHaveValue('0');
    await settled(page);
    expect(raw()).toEqual(afterSaved);
    await first.getByRole('button', { name: '削除を取り消す', exact: true }).click();
    await first.getByLabel('明細名', { exact: true }).fill('protected');
    await first.getByRole('button', { name: '行を削除', exact: true }).click();
    await editor.getByRole('button', { name: '見出しを削除（定義操作）', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: '見出し削除の確認', exact: true });
    await confirmation.getByRole('button', { name: '削除しない', exact: true }).click();
    await expect(editor.getByRole('alert')).toContainText('取り消し');
    await expect(editor.getByRole('region')).toHaveCount(3);
    await settled(page);
    expect(raw()).toEqual(afterSaved);
    const beforeRefusal = raw();
    await editor.getByRole('button', { name: '見出しを削除（定義操作）', exact: true }).click();
    await confirmation.getByRole('button', { name: '削除する', exact: true }).click();
    await expect(editor.getByRole('alert')).toContainText('edited row protected');
    expect(raw()).toEqual(beforeRefusal);
    await first.getByRole('button', { name: '削除を取り消す', exact: true }).click();
    await expect(first.getByLabel('明細名', { exact: true })).toHaveValue('protected');
    await first.getByLabel('明細名', { exact: true }).fill('allowed');
    await first.getByRole('button', { name: '行を削除', exact: true }).click();
    await editor.getByRole('button', { name: '見出しを削除（定義操作）', exact: true }).click();
    await confirmation.getByRole('button', { name: '削除する', exact: true }).click();
    await expect(editor).toHaveCount(0);
    const remaining = await readRecords(page, base + '/execute/HeaderEdit/records', {
      settle: true,
    });
    expect(remaining.total).toBe(1);
    expect(remaining.records[0].key).toEqual(f.otherKey);
    const remainingLines = await readRecords(page, base + '/execute/LineEdit/records', {
      settle: true,
    });
    expect(remainingLines.total).toBe(1);
    expect(remainingLines.records[0].key).toEqual({ ...f.rowLinks(f.otherKey), [f.number]: '1' });
  });
}
