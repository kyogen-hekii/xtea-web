import { mkdtempSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { setupOwner, createStrongCredential } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { RuntimeSessions } from './runtime-auth';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { newFunction } from '@xtea/model';
import { physicalTable, quoteIdentifier } from '../../../packages/storage/src/application-store';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { ProjectStore } from '@xtea/storage';
import {
  ownedAggregateWriteResponseSchema,
  type AggregateWrite,
  type AppAggregate,
} from '@xtea/model';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import {
  loginServerOwner,
  ownerApp as createApp,
  testHttpClient,
} from '../../../tests/fixtures/owner-auth';
import { createApp as createHostApp } from './app';
import { createLegacyApp } from '../../../tests/fixtures/legacy-host';
import { syncAggregateFixture } from '../../../tests/fixtures/sync-aggregate-owner';

const removeWorkspaceRoot = runtimeRootRemover();

test.each([
  ['save', false],
  ['save', true],
  ['check', false],
  ['check', true],
  ['dry', false],
  ['dry', true],
  ['stale-epoch', false],
  ['stale-row', true],
  ['multi', false],
  ['multi', true],
  ['release', true],
  ['alias', true],
  ['alias-off', true],
  ['row', false],
  ['row', true],
  ['retained', false],
  ['retained', true],
  ['retained-stale', true],
  ['retained-epoch', false],
  ['retained-clean', false],
  ['header-read', false],
  ['header-read', true],
  ['row-independent', false],
  ['row-independent', true],
] as const)('W1c real aggregate %s (imported and runtime=%s)', async (action, runtime) => {
  const root = mkdtempSync(join(tmpdir(), 'w1c-real-aggregate-'));
  let approveRetry = false;
  const store = new ProjectStore(root);
  if (action !== 'alias-off') store.enableSessionWorkspaceRoots(() => approveRetry);
  const runtimeSessions = new RuntimeSessions(store);
  try {
    let definition = headerDetailFixture('W1C');
    const source = definition.documents[0]!;
    const fn = source.functions.find(({ type }) => type === 'XF310')!;
    if (action.startsWith('alias')) fn.id = 'runs';
    const multi = action === 'multi' || action === 'release';
    const [headerTable, detailTable, notes] = source.tables;
    const header = source.functions.find(({ type }) => type === 'XF300')!;
    fn.buttons.push(
      { action: 'CHECK', caption: 'Check' },
      { action: 'REMOVE_ROW', caption: 'Remove' },
    );
    const note = newFunction('W1C_PEER', notes!, 'XF000');
    note.table = '';
    note.fields = [];
    note.columns = [];
    note.scripts = [
      {
        id: 'commit',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `var op=instance.createTableOperator('UPDATE','${notes!.id}');op.addKeyValue('DAY','2026-11-02');op.setValueOf('TEXT','peer');if(op.execute()!==1)throw Error('peer update failed');instance.commit();`,
      },
    ];
    source.functions.push(note);
    const script = (event: string, phase: string, text: string) => ({
      id: event + phase,
      name: event + phase,
      event,
      phase,
      attributes: {},
      text,
    });
    const mark = (event: string) =>
      `session.setAttribute('${event}',String(Number(session.getAttribute('${event}')||0)+1));`;
    detailTable!.scripts.push(
      script(
        'BD',
        'BR()',
        mark('BD') +
          (action === 'check' || multi || action.startsWith('retained')
            ? `var op=instance.createTableOperator('UPDATE','${notes!.id}');op.addKeyValue('DAY','2026-11-01');op.setValueOf('TEXT',${multi ? "'pending '+W1C_TASK_SEQ.value" : "'pending'"});if(op.execute()!==1)throw Error('BD update failed');`
            : ''),
      ),
    );
    detailTable!.scripts.push(script('AD', '', mark('AD')));
    if (action === 'header-read') {
      const text = `
        var op=instance.createTableOperator('UPDATE','${notes!.id}');
        op.addKeyValue('DAY','2026-11-01');op.setValueOf('TEXT','header pending');
        if(op.execute()!==1)throw Error('header write did not execute');
        if (instance.parmMap.get('CODE')==='B') instance.setErrorAndCloseFunction();`;
      for (const owner of [header, fn]) owner.scripts.push(script('BR', '', text));
    }
    if (action === 'row-independent')
      detailTable!.scripts.push(
        script(
          'BC',
          '',
          `
      if (${detailTable!.id}_LABEL.value==='draft') {
        var op=session.createTableOperator('UPDATE','${notes!.id}');
        op.addKeyValue('DAY','2026-11-01');op.setValueOf('TEXT','should never commit');op.execute();
      }
    `,
        ),
      );
    if (action === 'row')
      detailTable!.scripts.push(
        script(
          'BC',
          '',
          `
      if (${detailTable!.id}_LABEL.value==='draft') {
        var op=instance.createTableOperator('UPDATE','${notes!.id}');
        op.addKeyValue('DAY','2026-11-01');op.setValueOf('TEXT','trial SQL');
        if(op.execute()!==1) throw Error('trial write did not execute');
        ${detailTable!.id}_LABEL.value='trial offered';
      }
    `,
        ),
      );
    headerTable!.scripts.push(script('BU', 'AS()', mark('BU')), script('AU', '', mark('AU')));
    if (runtime) {
      const imported = importLegacyFiles({
        name: 'real XF310',
        files: [
          {
            name: 'aggregate.xeaf',
            base64: Buffer.from(exportRuntimeFunctionsXml(source)).toString('base64'),
          },
        ],
      });
      definition = applicationFromLegacy(
        imported.bundle,
        Object.fromEntries(imported.sources.map(({ document, tree }) => [document.id, tree])),
      );
    }
    const doc = definition.documents[0]!;
    doc.menus = [
      {
        id: 'MAIN',
        name: 'Main',
        functions: [
          fn.id,
          note.id,
          ...(header ? [header.id] : []),
          'W1C_NOTE_EDIT',
          'W1C_TASK_EDIT',
        ],
      },
    ];
    const project = store.create({ name: 'W1c real aggregate' }).id;
    store.saveApplication(project, 0, definition);
    store.applyApplication(project, 1, doc.id);
    const key = { TENANT: '2026', CODE: 'A' };
    const seed = (functionId: string, values: Record<string, string>) =>
      store.writeApplicationRecord(project, functionId, 'create', {
        definitionRevision: 1,
        values,
      });
    seed('W1C_PROJECT_EDIT', { ...key, TITLE: 'seed' });
    seed('W1C_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'detail' });
    if (multi)
      seed('W1C_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '2', LABEL: 'second detail' });
    seed('W1C_NOTE_EDIT', { DAY: '2026-11-01', REF: 'A', TEXT: 'seed one' });
    seed('W1C_NOTE_EDIT', { DAY: '2026-11-02', REF: 'A', TEXT: 'seed two' });
    const origin = 'http://localhost';
    const password = 'fixture password';
    await setupOwner(root, 'owner', password);
    new ProjectUsers(root).create(
      project,
      {
        id: 'alice',
        name: 'Alice',
        employeeNumber: '',
        email: '',
        enabled: true,
        validFrom: '2020-01-01T00:00:00.000Z',
        validUntil: null,
        menuGrant: 'MAIN',
      },
      await createStrongCredential(password),
    );
    const app = (action === 'alias-off' ? createLegacyApp : createHostApp)(store, [origin], {
      runtimeSessions,
    });
    const baseHeaders = { origin, 'content-type': 'application/json' };
    const login = await app.request(origin + '/api/auth/' + (runtime ? 'runtime/login' : 'login'), {
      method: 'POST',
      headers: baseHeaders,
      body: JSON.stringify({
        ...(runtime && { project }),
        id: runtime ? 'alice' : 'owner',
        password,
      }),
    });
    expect(login.status, await login.clone().text()).toBe(200);
    const lifetime = (await login.json()).runtimeLifetime as string | undefined;
    const tab = randomUUID();
    const liveHeaders = {
      ...baseHeaders,
      cookie: login.headers.get('set-cookie')!.split(';')[0] + '; xtea-runtime=' + randomUUID(),
      'x-xtea-tab': tab,
      ...(lifetime && { 'x-xtea-runtime-lifetime': lifetime }),
    };
    const base = origin + '/api/projects/' + project + '/execute/';
    const endpoint = base + fn.id + '/aggregate';
    const send = (
      url: string,
      method: string,
      data: object,
      headers: Record<string, string> = liveHeaders,
    ) => app.request(url, { method, headers, body: JSON.stringify(data) });
    const opened = await send(endpoint, 'POST', key);
    expect(opened.status, await opened.clone().text()).toBe(200);
    const offer: AppAggregate = await opened.json();
    if (action === 'alias-off') {
      expect(offer.directWrite).not.toBe(true);
      expect((await send(endpoint + '/check/approval', 'POST', {})).status).toBe(404);
      expect((await send(endpoint + '/close', 'POST', {})).status).toBe(404);
      return;
    }
    expect(offer.directWrite).toBe(true);
    const attempt = randomUUID();
    const headers = {
      ...liveHeaders,
      'x-xtea-aggregate-owner': offer.frameId!,
      'x-xtea-aggregate-attempt': attempt,
    };
    const peer = { ...liveHeaders, 'x-xtea-tab': randomUUID() };
    let draft: AggregateWrite = {
      definitionRevision: 1,
      key,
      revision: offer.revision,
      offerRevision: offer.offerRevision,
      header: { TITLE: 'submitted' },
      rows: offer.rows.map((row) => ({
        key: row.key,
        revision: row.revision,
        values: {},
        operation: action === 'dry' ? 'update' : 'delete',
      })),
    };
    const write = (extra: Record<string, string> = {}) =>
      send(
        endpoint + (action === 'save' ? '' : '/check'),
        action === 'save' ? 'PUT' : 'POST',
        draft,
        { ...headers, ...extra },
      );
    using observer = new DatabaseSync(join(root, project, 'data.sqlite3'));
    const name = (table: string) => quoteIdentifier(physicalTable(observer, doc.id, table));
    const physical = name(notes!.id);
    const read = (db: DatabaseSync) => ({
      head: db.prepare(`SELECT TITLE FROM ${name(headerTable!.id)}`).all(),
      details: db.prepare(`SELECT SEQ,LABEL FROM ${name(detailTable!.id)}`).all(),
      notes: db.prepare(`SELECT DAY,TEXT,UPDCOUNTER FROM ${physical} ORDER BY DAY`).all(),
      audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all(),
      versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key').all(),
    });
    const receipts = () =>
      observer
        .prepare('SELECT body FROM xtea_workspace_receipts ORDER BY rowid')
        .all()
        .map(({ body }) => JSON.parse(String(body)));
    if (action.startsWith('retained')) {
      const committed = read(observer);
      const start = await send(base + fn.id + '/start', 'POST', {
        definitionRevision: 1,
        requestId: randomUUID(),
        parameters: key,
      });
      const state = await start.json();
      expect(state, JSON.stringify(state)).toMatchObject({
        status: 'waiting',
        pending: { dialog: { kind: 'aggregate' } },
      });
      const path = base + 'runs/' + state.id;
      const snap = state.pending.dialog.snapshot;
      const check = await send(path + '/reply', 'POST', {
        action: 'check',
        stepId: state.pending.stepId,
        values: {},
        aggregate: { ...draft, revision: snap.revision, offerRevision: snap.offerRevision },
      });
      const pending = await check.json();
      expect(pending, JSON.stringify(pending)).toMatchObject({
        status: 'waiting',
        pending: { dialog: { kind: 'aggregateRemovalApproval' } },
      });
      const approval = {
        stepId: pending.pending.stepId,
        approvalId: pending.pending.dialog.approvalId,
        revision: pending.pending.dialog.revision,
        approve: true,
      };
      expect((await send(path + '/reply', 'POST', approval, peer)).ok).toBe(false);
      const sessions = Reflect.get(store, 'sessions') as Map<
        string,
        { id: string; attributes: Record<string, string> }
      >;
      const live = [...sessions].find(([key]) => key.includes(tab))![1];
      const port = store.sessionWorkspaces.lookup(live.id)!.port;
      expect(receipts()).toEqual([]);
      const route = action === 'retained-stale' ? 'W1C_TASK_EDIT' : 'W1C_NOTE_EDIT';
      if (action === 'retained-epoch') {
        const registration = store.sessionWorkspaces.lookup(live.id)!;
        const loan = port.borrow({
          session: registration.coordinator.session,
          ownerId: randomUUID(),
        });
        if (loan.kind !== 'borrowed') throw new Error('Expected parked approval');
        const rewound = port.rewind(loan.borrow);
        if (rewound.kind !== 'borrowed') throw new Error('Expected new epoch');
        expect(port.returnBorrow(rewound.borrow).kind).toBe('returned');
      } else if (runtime) {
        const values = route === 'W1C_TASK_EDIT' ? { LABEL: 'peer detail' } : { TEXT: 'peer' };
        const key: Record<string, string> =
          route === 'W1C_TASK_EDIT'
            ? { YEAR: '2026', OWNER: 'A', SEQ: '1' }
            : { DAY: '2026-11-02' };
        const current = store.applicationRecord(project, route, key, 'fixture-read');
        const written = await send(
          base + route + '/records',
          'PUT',
          { definitionRevision: 1, key, revision: current.revision, values },
          { ...peer, 'x-xtea-record-attempt': randomUUID() },
        );
        expect(written.status, await written.clone().text()).toBe(200);
      } else if (action !== 'retained-clean') {
        const ran = await send(
          base + note.id + '/start',
          'POST',
          { definitionRevision: 1, requestId: randomUUID(), parameters: {} },
          peer,
        );
        expect(await ran.json()).toMatchObject({ status: 'completed', commits: 1 });
      }
      const durable = read(observer);
      expect(durable.head).toEqual(committed.head);
      expect(durable.notes[0]).toEqual(committed.notes[0]);
      const before = receipts();
      const reply = await send(path + '/reply', 'POST', approval);
      const resumed = await reply.json();
      if (action === 'retained-clean') {
        expect(reply.status, JSON.stringify(resumed)).toBe(200);
        expect(resumed).toMatchObject({
          status: 'waiting',
          pending: { dialog: { kind: 'aggregate' } },
        });
        const after = receipts();
        expect(await (await send(path + '/reply', 'POST', approval)).json()).toEqual(resumed);
        expect(receipts()).toEqual(after);
        return;
      }
      expect(reply.status, JSON.stringify(resumed)).toBe(409);
      expect(read(observer)).toEqual(durable);
      expect(receipts()).toEqual(before);
      if (action === 'retained') {
        expect(resumed).toMatchObject({
          status: 'waiting',
          commits: 0,
          checkpointConflict: { checkpointId: expect.any(String) },
        });
        expect(resumed.pending).toBeUndefined();
        expect(await (await send(path + '/reply', 'POST', approval)).json()).toEqual(resumed);
        const retry = {
          checkpointId: resumed.checkpointConflict.checkpointId,
          retryId: randomUUID(),
        };
        expect((await send(path + '/checkpoint/retry', 'POST', retry)).status).toBe(401);
        observer.exec('BEGIN IMMEDIATE');
        observer
          .prepare(`UPDATE ${physical} SET TEXT=?,UPDCOUNTER=? WHERE DAY=?`)
          .run(
            committed.notes[1]!.TEXT!,
            committed.notes[1]!.UPDCOUNTER!,
            committed.notes[1]!.DAY!,
          );
        for (const { id } of durable.audit.filter(
          ({ id }) => !committed.audit.some((row) => row.id === id),
        ))
          observer.prepare('DELETE FROM xtea_app_history WHERE id=?').run(id!);
        for (const row of committed.versions)
          observer
            .prepare(
              'UPDATE xtea_app_versions SET token=? WHERE document=? AND table_id=? AND record_key=?',
            )
            .run(row.token!, row.document!, row.table_id!, row.record_key!);
        observer.exec('COMMIT');
        expect(read(observer)).toEqual(committed);
        approveRetry = true;
        const recovered = await send(path + '/checkpoint/retry', 'POST', retry);
        const result = await recovered.json();
        expect(recovered.status, JSON.stringify(result)).toBe(200);
        expect(result).toMatchObject({
          status: 'waiting',
          commits: 1,
          pending: { dialog: { kind: 'aggregate' } },
        });
        expect(await (await send(path + '/checkpoint/retry', 'POST', retry)).json()).toEqual(
          result,
        );
        expect(receipts()).toMatchObject([
          ...before,
          { checkpointId: retry.checkpointId, changedRows: 1, auditRows: 1 },
        ]);
        expect(read(observer).notes[0]?.TEXT).toBe('pending');
      } else {
        expect(resumed.checkpointConflict).toBeUndefined();
      }
      return;
    }
    if (action === 'header-read') {
      const before = read(observer);
      for (const owner of [header, fn]) {
        const clientHeaders = { ...liveHeaders, 'x-xtea-tab': randomUUID() };
        const path = base + owner.id + '/record';
        const response = await send(path, 'POST', key, clientHeaders);
        expect(response.status, await response.clone().text()).toBe(200);
        expect(await response.json()).toMatchObject({
          key,
          values: { [headerTable!.id + '.TITLE']: 'seed' },
        });
        const session = [...(Reflect.get(store, 'sessions') as Map<string, { id: string }>)].find(
          ([identity]) => identity.includes(clientHeaders['x-xtea-tab']),
        )![1];
        const registration = store.sessionWorkspaces.lookup(session.id)!;
        const loan = registration.coordinator.borrow(randomUUID());
        if (loan.kind !== 'owned')
          throw new Error('Expected direct header read to return its borrow');
        expect(registration.coordinator.manual(loan.owner, read).notes[0]?.TEXT).toBe(
          'header pending',
        );
        expect(registration.coordinator.retire(loan.owner).kind).toBe('returned');
        expect(read(observer)).toEqual(before);
        const closed = await send(path, 'POST', { ...key, CODE: 'B' }, clientHeaders);
        expect(await closed.json()).toMatchObject({ kind: 'closed', returnCode: '99' });
      }
      expect(receipts()).toEqual([]);
      expect(read(observer)).toEqual(before);
      return;
    }
    if (action === 'row' || action === 'row-independent') {
      const before = read(observer);
      const row = {
        key,
        revision: offer.revision,
        offerRevision: offer.offerRevision,
        rowId: randomUUID(),
        version: 1,
        values: { LABEL: 'draft' },
      };
      const preview = () => send(endpoint + '/row', 'POST', row, headers);
      const response = await preview();
      if (action === 'row-independent') {
        expect(response.ok).toBe(false);
        expect(read(observer)).toEqual(before);
        expect(receipts()).toEqual([]);
        return;
      }
      expect(response.status, await response.clone().text()).toBe(200);
      const result = await response.json();
      expect(result.values[detailTable!.id + '.LABEL']).toBe('trial offered');
      expect(await (await preview()).json()).toEqual(result);
      expect((await send(endpoint + '/row', 'POST', row, { ...headers, ...peer })).status).toBe(
        404,
      );
      expect(
        (
          await send(
            endpoint + '/row',
            'POST',
            { ...row, version: 2, offerRevision: '0'.repeat(64) },
            headers,
          )
        ).status,
      ).toBe(409);
      expect(
        (
          await send(
            endpoint + '/row',
            'POST',
            { ...row, values: { LABEL: 'changed replay' } },
            headers,
          )
        ).status,
      ).toBe(409);
      expect(read(observer)).toEqual(before);
      expect(receipts()).toEqual([]);
      const sessions = Reflect.get(store, 'sessions') as Map<string, { id: string }>;
      const session = [...sessions].find(([identity]) => identity.includes(tab))?.[1];
      expect(session).toBeDefined();
      const registration = store.sessionWorkspaces.lookup(session!.id)!;
      const loan = registration.port.borrow({
        session: registration.coordinator.session,
        ownerId: randomUUID(),
      });
      if (loan.kind !== 'borrowed') throw new Error('preview did not return its borrow');
      try {
        expect(read(loan.borrow.view)).toEqual(before);
      } finally {
        expect(registration.port.returnBorrow(loan.borrow).kind).toBe('returned');
      }
      return;
    }
    if (action === 'save' || action === 'alias') {
      const checked = await send(endpoint + '/check', 'POST', draft, {
        ...headers,
        'x-xtea-aggregate-attempt': randomUUID(),
      });
      expect(checked.status, await checked.clone().text()).toBe(200);
      const { kind, rowNumber: _row, ...token } = await checked.json();
      expect(kind).toBe('removal-approval');
      if (action === 'alias') {
        expect(
          (
            await send(
              endpoint + '/check/approval',
              'POST',
              { ...token, approve: true },
              {
                ...headers,
                'x-xtea-aggregate-owner': randomUUID(),
              },
            )
          ).status,
        ).toBe(404);
        expect(
          (
            await send(
              endpoint + '/close',
              'POST',
              {},
              {
                ...headers,
                'x-xtea-aggregate-owner': randomUUID(),
              },
            )
          ).status,
        ).toBe(404);
      }
      const approved = await send(
        endpoint + '/check/approval',
        'POST',
        { ...token, approve: true },
        headers,
      );
      expect(approved.status, await approved.clone().text()).toBe(200);
      const outcome = await approved.json();
      expect(outcome.kind).toBe('removal-reviewed');
      draft = outcome.input;
      if (action === 'alias') {
        expect(await (await send(endpoint + '/close', 'POST', {}, headers)).json()).toEqual({
          closed: true,
        });
        return;
      }
    }
    let committed = read(observer);
    if (action === 'dry') {
      const reply = await write();
      expect(reply.status, await reply.clone().text()).toBe(200);
      expect(await reply.json()).toEqual({ kind: 'checked' });
      expect(receipts()).toEqual([]);
      expect(read(observer)).toEqual(committed);
      expect(() => store.applyApplication(project, 1, doc.id)).toThrow();
      const same = await send(base + note.id + '/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      expect(same.status, await same.clone().text()).toBe(200);
      expect(await same.json()).toMatchObject({ status: 'completed', commits: 1 });
      const afterRoot = read(observer);
      const afterReceipts = receipts();
      expect((await send(endpoint + '/close', 'POST', {}, headers)).status).toBe(404);
      const reopened = await send(endpoint, 'POST', key);
      expect(reopened.status, await reopened.clone().text()).toBe(200);
      const closed = await send(
        endpoint + '/close',
        'POST',
        {},
        {
          ...headers,
          'x-xtea-aggregate-owner': (await reopened.json()).frameId,
        },
      );
      expect(closed.status, await closed.clone().text()).toBe(200);
      expect(await closed.json()).toEqual({ closed: true });
      expect(receipts()).toEqual(afterReceipts);
      expect(read(observer)).toEqual(afterRoot);
      return;
    }
    const sessions = (
      store as unknown as {
        sessions: Map<string, { id: string; attributes: Record<string, string> }>;
      }
    ).sessions;
    const session = [...sessions].find(([k]) => k.includes(tab))![1];
    const registration = store.sessionWorkspaces.lookup(session.id)!;
    const commit = registration.port.commit.bind(registration.port);
    const images: ReturnType<typeof read>[] = [];
    vi.spyOn(registration.port, 'commit').mockImplementation((request) => {
      if (request.session.sessionId === session.id) images.push(read(registration.view));
      return commit(request);
    });
    const rewind = vi.spyOn(registration.port, 'rewind');
    let approval: object | undefined;
    if (action === 'check' || multi || action.startsWith('stale')) {
      const reply = await write();
      expect(reply.status, await reply.clone().text()).toBe(200);
      const { kind, rowNumber, ...token } = await reply.json();
      expect(kind).toBe('removal-approval');
      expect(rowNumber).toBe(1);
      approval = { ...token, approve: true };
      expect(
        (
          await send(endpoint + '/check/approval', 'POST', approval!, {
            ...peer,
            'x-xtea-aggregate-owner': offer.frameId!,
          })
        ).status,
      ).toBe(404);
      expect(read(observer)).toEqual(committed);
      expect(receipts()).toEqual([]);
      if (multi) {
        const first = await send(endpoint + '/check/approval', 'POST', approval!, headers);
        expect(first.status, await first.clone().text()).toBe(200);
        const { kind: next, rowNumber, ...second } = await first.json();
        expect({ next, rowNumber }).toEqual({ next: 'removal-approval', rowNumber: 2 });
        approval = { ...second, approve: true };
        expect(receipts()).toMatchObject([{ changedRows: 1, auditRows: 1 }]);
        committed = read(observer);
        expect(committed.notes[0]?.TEXT).toBe('pending 1');
        expect(committed.audit).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ after_json: expect.stringContaining('pending 1') }),
          ]),
        );
        images.length = 0; // Observe the second checkpoint independently.
      }
      if (action === 'release') {
        const start = await send(base + note.id + '/start', 'POST', {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        });
        expect(start.status).toBe(409); // Live approval, not the idle offer.
        const logout = (body: object) => send(origin + '/api/auth/logout', 'POST', body);
        const pending = () => {
          const loan = registration.port.borrow({
            session: registration.coordinator.session,
            ownerId: randomUUID(),
          });
          if (loan.kind !== 'borrowed') throw new Error('Unable to inspect parked SQL');
          try {
            return read(loan.borrow.view);
          } finally {
            expect(registration.port.returnBorrow(loan.borrow).kind).toBe('returned');
          }
        };
        const beforeRelease = pending();
        const existing = receipts();
        const initial = await logout({});
        expect(initial.status).toBe(409);
        expect(await initial.json()).toMatchObject({ logout: { sessions: [{ status: 'busy' }] } });
        const released = await logout({ releaseBusy: true });
        expect(released.status, await released.clone().text()).toBe(409);
        expect(await released.json()).toMatchObject({ released: 1 });
        const loan = registration.coordinator.borrow(randomUUID());
        if (loan.kind !== 'owned') throw new Error('Approval borrow was not returned');
        expect(registration.coordinator.manual(loan.owner, read)).toEqual(beforeRelease);
        expect(registration.coordinator.retire(loan.owner).kind).toBe('returned');
        expect(read(observer)).toEqual(committed);
        expect(receipts()).toEqual(existing);
        expect((await logout({ retryId: randomUUID() })).status).toBe(200);
        return;
      }
    }
    if (action.startsWith('stale')) {
      if (action === 'stale-epoch') {
        const loan = registration.port.borrow({
          session: registration.coordinator.session,
          ownerId: 'test epoch advance',
        });
        if (loan.kind !== 'borrowed') throw new Error('Expected a parked owner');
        const result = registration.port.rewind(loan.borrow);
        if (result.kind !== 'borrowed') throw new Error('Expected a newer epoch');
        registration.port.returnBorrow(result.borrow);
      } else {
        observer.prepare(`UPDATE ${name(detailTable!.id)} SET LABEL='peer change'`).run();
      }
      const before = read(observer);
      const refusal = await send(endpoint + '/check/approval', 'POST', approval!, headers);
      expect(refusal.status, await refusal.clone().text()).toBe(409);
      expect(read(observer)).toEqual(before);
      expect(receipts()).toEqual([]);
      expect(images).toEqual([]);
      return;
    }
    if (runtime && action === 'check') {
      const noteKey = { DAY: '2026-11-02' };
      const last = store.applicationRecord(project, 'W1C_NOTE_EDIT', noteKey, 'fixture observer');
      const response = await send(
        base + 'W1C_NOTE_EDIT/records',
        'PUT',
        {
          key: noteKey,
          revision: last.revision,
          definitionRevision: 1,
          values: { TEXT: 'peer' },
        },
        { ...peer, 'x-xtea-record-attempt': randomUUID() },
      );
      expect(response.status, await response.clone().text()).toBe(200);
    } else {
      const peerWrite = await send(
        base + note.id + '/start',
        'POST',
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        peer,
      );
      expect(peerWrite.status, await peerWrite.clone().text()).toBe(200);
      expect(await peerWrite.json()).toMatchObject({ status: 'completed', commits: 1 });
    }
    const outside = read(observer);
    expect(outside.notes[1]?.TEXT).toBe('peer');
    const peerReceipt = receipts();
    const dispatch = () =>
      approval ? send(endpoint + '/check/approval', 'POST', approval, headers) : write();
    const first = await dispatch();
    expect(first.status, await first.clone().text()).toBe(409);
    const conflict = await first.json();
    expect(conflict).toMatchObject({
      kind: 'checkpoint-conflict',
      checkpointId: expect.any(String),
    });
    expect(conflict).not.toHaveProperty('checked');
    expect(conflict).not.toHaveProperty('updated');
    expect(read(observer)).toEqual(outside);
    expect(receipts()).toEqual(peerReceipt);
    expect(images).toHaveLength(1);
    const pending = images[0]!;
    expect(pending.details).toEqual(action === 'save' ? [] : committed.details);
    if (action === 'save') {
      const added = pending.audit.filter(({ id }) => !committed.audit.some((row) => row.id === id));
      expect(added.map(({ operation }) => operation).sort()).toEqual(['delete', 'update']);
      expect(added.find(({ operation }) => operation === 'delete')).toMatchObject({
        before_json: expect.stringContaining('detail'),
        after_json: null,
      });
    } else expect(pending.notes[0]?.TEXT).toBe(action === 'multi' ? 'pending 2' : 'pending');
    expect(pending.versions).not.toEqual(committed.versions);
    expect(session.attributes.BD).toBe(action === 'multi' ? '2' : '1');
    expect(session.attributes.BU).toBe(action === 'save' || action === 'multi' ? '3' : '2');
    expect(session.attributes.AD).toBe(action === 'save' ? '1' : undefined);
    expect(session.attributes.AU).toBe(action === 'save' ? '1' : undefined);
    const markers = { ...session.attributes };
    expect(await (await dispatch()).json()).toEqual(conflict);
    const retryHeaders = {
      'x-xtea-aggregate-checkpoint': conflict.checkpointId,
      'x-xtea-aggregate-retry': randomUUID(),
    };
    expect((await write(retryHeaders)).status).toBe(401);
    expect((await write({ ...retryHeaders, 'x-xtea-tab': peer['x-xtea-tab'] })).status).toBe(404);
    expect(images).toHaveLength(1);
    observer.exec('BEGIN IMMEDIATE');
    observer
      .prepare(`UPDATE ${physical} SET TEXT=?,UPDCOUNTER=? WHERE DAY=?`)
      .run(committed.notes[1]!.TEXT!, committed.notes[1]!.UPDCOUNTER!, committed.notes[1]!.DAY!);
    const extra = outside.audit.filter(({ id }) => !committed.audit.some((row) => row.id === id));
    expect(extra).toHaveLength(1);
    observer.prepare('DELETE FROM xtea_app_history WHERE id=?').run(extra[0]!.id!);
    for (const row of committed.versions)
      observer
        .prepare(
          'UPDATE xtea_app_versions SET token=? WHERE document=? AND table_id=? AND record_key=?',
        )
        .run(row.token!, row.document!, row.table_id!, row.record_key!);
    observer.exec('COMMIT');
    expect(read(observer)).toEqual(committed);
    approveRetry = true;
    const done = await write(retryHeaders);
    expect(done.status, await done.clone().text()).toBe(200);
    const body = await done.json();
    expect(body.kind).toBe(action === 'save' ? 'updated' : 'removal-reviewed');
    expect(await (await write(retryHeaders)).json()).toEqual(body);
    expect(await (await dispatch()).json()).toEqual(conflict);
    expect(images).toEqual([pending, pending]);
    expect(session.attributes).toEqual(markers);
    expect(read(observer)).toEqual(pending);
    expect(receipts()).toMatchObject([
      ...peerReceipt,
      {
        checkpointId: conflict.checkpointId,
        changedRows: action === 'save' ? 2 : 1,
        auditRows: action === 'save' ? 2 : 1,
      },
    ]);
    expect(rewind).not.toHaveBeenCalled();
  } finally {
    await store.closeExecutions();
    runtimeSessions.closeRecovery();
    removeWorkspaceRoot(root, { recursive: true, force: true });
  }
});

test('public LoginScript, cached list and retained direct XF310 preview deliver SQL notices', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-statement-notice-'));
  const store = new ProjectStore(root);
  const app = createApp(store, ['http://localhost']);
  try {
    const id = store.create({ name: 'statement notice' }).id;
    const definition = headerDetailFixture('NOTICE');
    const doc = definition.documents[0]!;
    const header = doc.tables[0]!;
    const detail = doc.tables[1]!;
    const list = doc.functions.find((fn) => fn.id === 'NOTICE_LIST')!;
    const aggregate = doc.functions.find((fn) => fn.id === 'NOTICE_BATCH')!;
    const reject = (sql: string) =>
      `if(session.createTableOperator(${JSON.stringify(sql)}).execute()!==-1) throw Error('expected statement rejection');`;
    const rule = (id: string, event: string, phase: string, text: string) => ({
      id,
      name: id,
      event,
      phase,
      text,
      attributes: {},
    });
    doc.scripts.push(
      rule(
        'login',
        'LoginScript',
        '',
        reject(`SELECT ROW_NUMBER() OVER (ORDER BY TENANT) FROM ${header.id}`) +
          "session.setAttribute('continued','yes');",
      ),
    );
    list.scripts.push(
      rule(
        'list',
        'AR',
        'AR()',
        reject(`SELECT CAST(TENANT AS DECIMAL(8,0)) FROM ${header.id} ORDER BY 2`),
      ),
    );
    aggregate.details[0]!.scripts.push(
      rule(
        'preview',
        'BC',
        'BR()',
        reject(`SELECT ROW_NUMBER() OVER (ORDER BY SEQ) FROM ${detail.id}`) +
          `${detail.id}_LABEL.value='continued';`,
      ),
    );
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, doc.id);
    const db = new DatabaseSync(join(root, id, 'data.sqlite3'));
    try {
      const physical = String(
        db
          .prepare('SELECT physical FROM xtea_table_bindings WHERE document=? AND table_id=?')
          .get(doc.id, header.id)!.physical,
      );
      db.exec(
        `INSERT INTO "${physical.replaceAll('"', '""')}" (TENANT,CODE,TITLE) VALUES(2026,'A       ','before')`,
      );
    } finally {
      db.close();
    }
    const base = '/api/projects/' + id + '/execute';
    const initial = await app.request(base);
    expect(initial.status, await initial.clone().text()).toBe(200);
    expect(initial.headers.get('x-xtea-host-feedback')).toBe('1');
    expect((await initial.json()).session.attributes).toMatchObject({ continued: 'yes' });
    const cookie = initial.headers.get('set-cookie')!.split(';')[0]!;
    const notices = async () =>
      (await (await app.request(base + '/host-feedback', { headers: { cookie } })).json()).entries;
    const entry = (reason: string) =>
      expect.objectContaining({
        id: expect.any(String),
        kind: 'message',
        message: expect.stringContaining(reason),
      });
    const login = await notices();
    expect(login).toEqual([entry('derby-window-form')]);
    const listUrl = base + '/' + list.id + '/records';
    const listing = await app.request(listUrl, { headers: { cookie } });
    expect(listing.status, await listing.clone().text()).toBe(200);
    expect((await listing.json()).records).toHaveLength(1);
    const listed = await notices();
    expect(listed).toEqual([...login, entry('order-column-position')]);
    expect((await app.request(listUrl, { headers: { cookie } })).status).toBe(200);
    expect(await notices()).toEqual(listed);
    const key = { TENANT: '2026', CODE: 'A' };
    const aggUrl = base + '/' + aggregate.id + '/aggregate';
    const loaded = await app.request(aggUrl, json(key, cookie));
    expect(loaded.status, await loaded.clone().text()).toBe(200);
    const snapshot = (await loaded.json()) as AppAggregate & { frameId?: string };
    if (store.sessionWorkspaceRootsEnabled) expect(snapshot.frameId).toEqual(expect.any(String));
    expect(await notices()).toEqual(listed);
    const input = {
      key,
      revision: snapshot.revision,
      offerRevision: snapshot.offerRevision,
      rowId: randomUUID(),
      version: 1,
      values: { SEQ: '1', LABEL: 'draft' },
    };
    const sendPreview = () => {
      const request = json(input, cookie);
      return app.request(aggUrl + '/row', {
        ...request,
        headers: {
          ...request.headers,
          ...(snapshot.frameId ? { 'x-xtea-aggregate-owner': snapshot.frameId } : {}),
        },
      });
    };
    const preview = await sendPreview();
    expect(preview.status, await preview.clone().text()).toBe(200);
    expect((await preview.json()).values[detail.id + '.LABEL']).toBe('continued');
    const previewed = await notices();
    expect(previewed).toEqual([...listed, entry('derby-window-form')]);
    expect(new Set(previewed.map(({ id }: { id: string }) => id)).size).toBe(3);
    expect((await sendPreview()).status).toBe(200);
    expect(await notices()).toEqual(previewed);
  } finally {
    await store.closeExecutions();
    runtimeRootRemover()(root, { recursive: true, force: true });
  }
});

const json = (body: unknown, cookie: string, method = 'POST') => ({
  method,
  headers: { 'content-type': 'application/json', cookie },
  body: JSON.stringify(body),
});

test('XF310 HTTP CHECK is invariant, owns its offer, reports field errors, retries and invalidates on definition apply', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-aggregate-api-'));
  const store = new ProjectStore(root);
  try {
    const app = createApp(store, ['http://localhost']);
    const id = store.create({ name: 'aggregate API' }).id;
    const definition = headerDetailFixture('API');
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, 'API');
    store.writeApplicationRecord(id, 'API_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
    });
    store.writeApplicationRecord(id, 'API_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' },
    });
    const base = '/api/projects/' + id + '/execute';
    const initial = await app.request(base);
    const cookie = initial.headers.get('set-cookie')!.split(';')[0]!;
    const other = (await app.request(base)).headers.get('set-cookie')!.split(';')[0]!;
    const key = { TENANT: '2026', CODE: 'A' };
    const snapshot: AppAggregate = await (
      await app.request(base + '/API_BATCH/aggregate', json(key, cookie))
    ).json();
    const switched = store.sessionWorkspaceRootsEnabled;
    const select = (input: ReturnType<typeof json>, offer: AppAggregate = snapshot) => ({
      ...input,
      headers: switched
        ? {
            ...input.headers,
            'x-xtea-aggregate-owner': offer.frameId!,
            'x-xtea-aggregate-attempt': randomUUID(),
          }
        : input.headers,
    });
    const request: AggregateWrite = {
      key,
      definitionRevision: 1,
      revision: snapshot.revision,
      offerRevision: snapshot.offerRevision,
      header: { TITLE: 'after' },
      rows: snapshot.rows.map((row) => ({
        operation: 'update',
        key: row.key,
        revision: row.revision,
        values: { LABEL: 'after' },
      })),
    };
    expect(
      (await app.request(base + '/API_BATCH/aggregate/check', select(json(request, other)))).status,
    ).toBe(switched ? 404 : 409);
    const invalid = structuredClone(request);
    invalid.rows[0]!.values = { COST: 'not-a-number' };
    const rejected = await app.request(
      base + '/API_BATCH/aggregate/check',
      select(json(invalid, cookie)),
    );
    expect(rejected.status).toBe(422);
    expect((await rejected.json()).fields).toHaveProperty('COST');
    const reload = async (): Promise<AppAggregate> => {
      const response = await app.request(base + '/API_BATCH/aggregate', json(key, cookie));
      expect(response.status, await response.clone().text()).toBe(200);
      return response.json();
    };
    const rebind = (current: AppAggregate): AggregateWrite => ({
      ...request,
      revision: current.revision,
      offerRevision: current.offerRevision,
      rows: current.rows.map((row) => ({
        operation: 'update',
        key: row.key,
        revision: row.revision,
        values: { LABEL: 'after' },
      })),
    });
    const committed = () => {
      using db = new DatabaseSync(join(store.root, id, 'data.sqlite3'), { readOnly: true });
      const title = quoteIdentifier(physicalTable(db, 'API', 'API_PROJECT'));
      const detail = quoteIdentifier(physicalTable(db, 'API', 'API_TASK'));
      return {
        header: db.prepare(`SELECT TITLE, UPDCOUNTER FROM ${title}`).all(),
        detail: db.prepare(`SELECT LABEL, UPDCOUNTER FROM ${detail}`).all(),
        audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key').all(),
      };
    };
    const baseline = committed();
    expect(baseline.header).toMatchObject([{ TITLE: 'before' }]);
    expect(baseline.detail).toMatchObject([{ LABEL: 'before' }]);
    const retryOffer = switched ? await reload() : snapshot;
    const checked = await app.request(
      base + '/API_BATCH/aggregate/check',
      select(json(rebind(retryOffer), cookie), retryOffer),
    );
    expect(checked.status, await checked.clone().text()).toBe(200);
    expect(await checked.json()).toEqual(switched ? { kind: 'checked' } : { checked: true });
    const unchanged = await reload();
    if (!switched) {
      expect(unchanged.revision).toBe(snapshot.revision);
      expect(unchanged.header.values).toEqual(snapshot.header.values);
    }
    // A switched offer can retain edits in the pending form. CHECK must not
    // persist a business row, history or version change.
    expect(committed()).toEqual(baseline);
    const updated = await app.request(
      base + '/API_BATCH/aggregate',
      select(json(rebind(unchanged), cookie, 'PUT'), unchanged),
    );
    expect(updated.status, await updated.clone().text()).toBe(200);
    expect(await updated.json()).toEqual(
      switched ? { kind: 'updated', key } : { key, updated: true },
    );
    const saved: AppAggregate = await (
      await app.request(base + '/API_BATCH/aggregate', json(key, cookie))
    ).json();
    expect(saved.header.values['API_PROJECT.TITLE']).toBe('after');
    const deletion = {
      ...request,
      revision: saved.revision,
      offerRevision: saved.offerRevision,
      rows: saved.rows.map(({ key, revision }) => ({
        key,
        revision,
        operation: 'delete',
        values: {},
      })),
    };
    const publicCheck = await app.request(
      base + '/API_BATCH/aggregate/check',
      select(json(deletion, cookie), saved),
    );
    expect(publicCheck.status, await publicCheck.clone().text()).toBe(200);
    const checkedDelete = await publicCheck.json();
    const savedData = committed();
    if (switched) {
      expect(checkedDelete).toMatchObject({ kind: 'removal-approval', rowNumber: 1 });
      const approval = {
        stepId: checkedDelete.stepId,
        approvalId: checkedDelete.approvalId,
        revision: checkedDelete.revision,
        approve: false,
      };
      const reply = await app.request(
        base + '/API_BATCH/aggregate/check/approval',
        select(json(approval, cookie), saved),
      );
      expect(reply.status, await reply.clone().text()).toBe(200);
      expect(await reply.json()).toMatchObject({ kind: 'removal-reviewed' });
    } else {
      expect(checkedDelete).toEqual({ checked: true });
    }
    expect(committed()).toEqual(savedData);
    expect(
      (
        await app.request(
          base + '/API_BATCH/aggregate/check/approval',
          json(
            {
              stepId: randomUUID(),
              approvalId: randomUUID(),
              revision: '0'.repeat(64),
              approve: true,
            },
            cookie,
          ),
        )
      ).status,
    ).toBe(404);
    if (switched) {
      const closed = await app.request(
        base + '/API_BATCH/aggregate/close',
        select(json({}, cookie), saved),
      );
      expect(closed.status, await closed.clone().text()).toBe(200);
      expect(await closed.json()).toEqual({ closed: true });
    }
    store.saveApplication(id, 1, definition);
    store.applyApplication(id, 2, 'API');
    const stale = { ...request, revision: saved.revision };
    expect(
      (await app.request(base + '/API_BATCH/aggregate', select(json(stale, cookie, 'PUT'), saved)))
        .status,
    ).toBe(switched ? 404 : 409);

    const started = await app.request(
      base + '/API_BATCH/start',
      json({ requestId: randomUUID(), definitionRevision: 2, parameters: key }, cookie),
    );
    expect(started.status).toBe(200);
    const state = await started.json();
    expect(state.pending.dialog.kind).toBe('aggregate');
    expect(
      (await app.request(base + '/runs/' + state.id, { headers: { cookie: other } })).status,
    ).toBe(404);
    expect((await app.request(base + '/runs/' + state.id, json({}, cookie, 'DELETE'))).status).toBe(
      200,
    );
  } finally {
    await store.closeExecutions();
    removeWorkspaceRoot(root, { recursive: true, force: true });
  }
});

for (const imported of [false, true]) {
  test.each([
    ['check', 'map-only', 'checked', null, [1, 2, 3]],
    ['check', 'close', 'closed', '21', [1]],
    ['save', 'open', 'updated', null, [1, 2, 3, 4]],
    ['save', 'close', 'closed', '20', [1]],
    ['save', 'throw', 'closed', '99', [1]],
    ['save', 'count', 'closed', '99', [1]],
    ['save', 'counter', 'closed', '99', [1]],
    ['save', 'invalid', 'invalid', null, [1, 2, 3]],
  ] as const)(
    '10c %s %s native direct HTTP, imported=' + imported,
    async (action, title, kind, code, marks) => {
      const f = syncAggregateFixture(imported, title === 'counter' ? 'counter' : undefined);
      try {
        const P = f.durable();
        const A = f.pending();
        const owner = f.open();
        const input = f.draft(owner, title);
        if (title === 'count') f.rejectHeaderWrite();
        let client: string | undefined;
        const app = createLegacyApp(f.store, ['http://localhost'], {
          directAggregate: (project, requester, fn) => {
            if (project !== f.project || fn !== f.fn.id) return;
            client ??= requester;
            return requester === client ? { owner, document: f.document, fn: f.fn } : undefined;
          },
        });
        const request = (url: string, init: RequestInit) => Promise.resolve(app.request(url, init));
        const auth = await loginServerOwner(f.store.root, 'http://localhost', request);
        const cookie = auth.cookie + '; xtea-runtime=' + randomUUID();
        const other = await loginServerOwner(f.store.root, 'http://localhost', request);
        const base =
          'http://localhost/api/projects/' + f.project + '/execute/' + f.fn.id + '/aggregate';
        const post = (body: AggregateWrite, attempt: string, auth = cookie) => {
          const init = json(body, auth, action === 'check' ? 'POST' : 'PUT');
          return app.request(base + (action === 'check' ? '/check' : ''), {
            ...init,
            headers: {
              ...init.headers,
              origin: 'http://localhost',
              'x-xtea-aggregate-attempt': attempt,
            },
          });
        };
        const opened = await app.request(base, {
          ...json(f.key, cookie),
          headers: { cookie, origin: 'http://localhost', 'content-type': 'application/json' },
        });
        expect(opened.status, await opened.clone().text()).toBe(200);
        expect(await opened.json()).toMatchObject({ directWrite: true });
        const attempt = randomUUID();
        expect((await post(input, attempt, other.cookie)).status).toBe(409);
        expect((await post({ ...input, definitionRevision: 2 }, attempt)).status).toBe(409);
        expect((await post({ ...input, offerRevision: '0'.repeat(64) }, attempt)).status).toBe(409);
        expect(f.pending()).toEqual(A);
        expect(f.durable()).toEqual(P);
        const response = await post(input, attempt);
        const body = await response.json();
        expect(response.status, JSON.stringify(body)).toBe(kind === 'invalid' ? 422 : 200);
        if (kind === 'closed') {
          expect(body).toMatchObject({
            kind,
            result: {
              RETURN_CODE: code,
              BEFORE: 'ran',
              ...(action === 'save' && title !== 'count' && title !== 'counter'
                ? { AFTER: 'ran' }
                : {}),
            },
          });
          expect(body).not.toHaveProperty('checked');
          expect(body).not.toHaveProperty('updated');
          expect(body.result.AFTER).toBe(
            action === 'save' && title !== 'count' && title !== 'counter' ? 'ran' : undefined,
          );
          if (title === 'counter') {
            expect(body.diagnostics).toEqual(
              expect.arrayContaining([expect.stringContaining('更新カウンター')]),
            );
            expect(f.rewound()?.header[0]!.TITLE).toBe('counter');
            expect(f.rewound()?.detail.map(({ LABEL }) => LABEL)).toEqual(['edited', 'later']);
            expect(f.rewound()?.audit).not.toEqual(A.audit);
            expect(f.rewound()?.versions).not.toEqual(A.versions);
          }
        } else if (kind === 'invalid') expect(body.error).toBe('ordinary validation');
        else expect(body).toEqual(kind === 'checked' ? { kind } : { kind, key: f.key });
        const durable = f.durable();
        expect(durable.marks.map(({ ID }) => ID)).toEqual(marks);
        expect(f.pending()).toEqual(durable);
        if (kind === 'closed') expect(durable).toEqual(P);
        else {
          expect(durable.audit.slice(0, P.audit.length)).toEqual(P.audit);
          const versions = durable.versions.filter(({ table_id }) => table_id === 'ACTION_MARK');
          expect(versions).toEqual(
            marks.slice(2).map((id) => ({
              table_id: 'ACTION_MARK',
              record_key: `["${id}"]`,
              token: expect.any(String),
            })),
          );
          expect(durable.audit.slice(P.audit.length).map(({ operation }) => operation)).toEqual(
            kind === 'updated'
              ? ['operator-insert', 'update', 'update', 'operator-insert']
              : ['operator-insert'],
          );
          expect(durable.audit.at(-1)?.after_json).toContain(
            kind === 'updated' ? '"ID":"4"' : '"ID":"3"',
          );
          if (kind === 'updated') {
            expect(durable.header[0]!.TITLE).toBe(title);
            expect(durable.detail[0]!.LABEL).toBe('edited');
            expect(
              durable.versions.filter(({ table_id }) => table_id !== 'ACTION_MARK'),
            ).not.toEqual(P.versions);
          } else {
            expect(durable.header).toEqual(P.header);
            expect(durable.detail).toEqual(P.detail);
            expect(durable.versions.filter(({ table_id }) => table_id !== 'ACTION_MARK')).toEqual(
              P.versions,
            );
          }
        }
        expect(f.workspace.receipts).toHaveLength(kind === 'closed' ? 0 : 1);
        const calls = [...f.workspace.calls];
        const replay = await post(input, attempt);
        expect(replay.status).toBe(response.status);
        expect(await replay.json()).toEqual(body);
        expect(
          (await post({ ...input, header: { TITLE: 'changed replay' } }, attempt)).status,
        ).toBe(409);
        f.authority.allowed = false;
        expect((await post(input, attempt)).status).toBe(401);
        expect(f.workspace.calls).toEqual(calls);
        expect(f.durable()).toEqual(durable);
      } finally {
        await f.dispose();
      }
    },
  );
}

for (const imported of [false, true]) {
  // Native XML cannot represent a different detail-to-header mapping; the
  // alternate lookup uses the canonical authored definition.
  for (const mode of imported ? (['numeric'] as const) : (['alternate', 'numeric'] as const))
    test(`10c registered launch and primary keys (${mode}, imported=${imported})`, async () => {
      const f = syncAggregateFixture(imported, mode === 'alternate' ? mode : undefined);
      try {
        const entered = mode === 'alternate' ? f.launch : { ...f.key, TENANT: '02026' };
        const owner = f.open(entered);
        const app = createLegacyApp(f.store, ['http://localhost'], {
          directAggregate: () => ({ owner, document: f.document, fn: f.fn }),
        });
        const auth = await loginServerOwner(f.store.root, 'http://localhost', (url, init) =>
          Promise.resolve(app.request(url, init)),
        );
        const path = `/api/projects/${f.project}/execute/${f.fn.id}/aggregate`;
        const send = (suffix: string, body: unknown, method = 'POST', attempt?: string) =>
          app.request(path + suffix, {
            ...json(body, auth.cookie, method),
            headers: {
              ...json(body, auth.cookie).headers,
              origin: 'http://localhost',
              ...(attempt && { 'x-xtea-aggregate-attempt': attempt }),
            },
          });
        expect(await (await send('', f.launch)).json()).toMatchObject({
          directWrite: true,
          header: { key: f.key },
        });
        const check = f.draft(owner, 'before');
        expect(
          (await send('/check', { ...check, key: { ...f.key, CODE: 'B' } }, 'POST', randomUUID()))
            .status,
        ).toBe(409);
        expect(await (await send('/check', check, 'POST', randomUUID())).json()).toEqual({
          kind: 'checked',
        });
        expect(await (await send('', f.draft(owner, 'open'), 'PUT', randomUUID())).json()).toEqual({
          kind: 'updated',
          key: f.key,
        });
        expect(f.durable().header[0]).toMatchObject({ TITLE: 'open' });
      } finally {
        await f.dispose();
      }
    });

  test(`10c HTTP pending audit, conflict replay, row expiry and public boundary (imported=${imported})`, async () => {
    const f = syncAggregateFixture(imported, 'evidence');
    const http = testHttpClient();
    let enabled = true;
    const owner = f.open();
    let app: ReturnType<typeof createHostApp>;
    const server = serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request) => app.fetch(request),
    });
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('Missing test listener');
      const origin = `http://127.0.0.1:${address.port}`;
      app = createLegacyApp(f.store, [origin], {
        directAggregate: () => (enabled ? { owner, document: f.document, fn: f.fn } : undefined),
      });
      const auth = await loginServerOwner(f.store.root, origin, http.request);
      const cookie = auth.cookie + '; xtea-runtime=' + randomUUID();
      const path = origin + `/api/projects/${f.project}/execute/${f.fn.id}/aggregate`;
      const send = (suffix: string, body: unknown, extra: Record<string, string> = {}) =>
        http.request(path + suffix, {
          ...json(body, cookie),
          headers: { ...json(body, cookie).headers, origin, ...extra },
        });
      const original = f.durable();
      const pending = f.pending();
      expect(original.marks[1]).toMatchObject({ NOTE: 'before' });
      expect(pending.marks[1]).toMatchObject({ NOTE: 'pending' });
      expect(pending.audit.slice(original.audit.length)).toEqual([
        expect.objectContaining({
          operation: 'operator-update',
          before_json: expect.stringContaining('before'),
          after_json: expect.stringContaining('pending'),
        }),
      ]);
      expect(pending.versions).toContainEqual({
        table_id: 'ACTION_MARK',
        record_key: '["2"]',
        token: expect.any(String),
      });
      const input = f.draft(owner, 'open');
      const attempt = randomUUID();
      const headers = { 'x-xtea-aggregate-attempt': attempt };
      f.workspace.conflicts.remaining = 1;
      const conflict = await send('/check', input, headers);
      expect(conflict.status).toBe(409);
      const conflictBody = await conflict.json();
      expect(conflictBody).toMatchObject({ kind: 'checkpoint-conflict' });
      const stopped = f.pending();
      expect(stopped.marks[2]).toMatchObject({ NOTE: 'checked' });
      expect(stopped.audit).toHaveLength(pending.audit.length + 1);
      expect(f.durable()).toEqual(original);
      const replay = await send('/check', input, headers);
      expect(replay.status).toBe(409);
      expect(await replay.json()).toEqual(conflictBody);
      expect(f.workspace.commits).toHaveLength(1);
      expect(f.pending()).toEqual(stopped);
      owner.retry(attempt);
      expect(await (await send('/check', input, headers)).json()).toEqual({ kind: 'checked' });
      expect(f.durable()).toEqual(stopped);
      const stale = f.draft(owner, 'open');
      f.expireRow();
      const external = f.durable();
      expect(external.detail[0]).toMatchObject({ LABEL: 'changed independently' });
      expect(external.versions.filter(({ table_id }) => table_id === 'DIRECT_TASK')).not.toEqual(
        stopped.versions.filter(({ table_id }) => table_id === 'DIRECT_TASK'),
      );
      expect(
        (await send('/check', stale, { 'x-xtea-aggregate-attempt': randomUUID() })).status,
      ).toBe(409);
      expect(f.pending()).toEqual(external);
      expect(f.workspace.receipts).toHaveLength(1);
      const rowRequest = {
        key: f.key,
        revision: input.revision,
        rowId: randomUUID(),
        version: 1,
        values: {},
      };
      expect((await send('/row', rowRequest)).status).toBe(422);
      f.releaseForPublic();
      enabled = false;
      const publicOffer = (await (await send('', f.key)).json()) as AppAggregate;
      expect(publicOffer).not.toHaveProperty('directWrite');
      const sameDraft = {
        ...input,
        revision: publicOffer.revision,
        offerRevision: publicOffer.offerRevision,
        rows: input.rows.map((row, i) => ({ ...row, revision: publicOffer.rows[i]!.revision })),
      };
      expect((await send('/check', sameDraft, headers)).status).toBe(409);
      expect((await send('', f.key, { 'x-xtea-aggregate-owner': '1' })).status).toBe(409);
      expect((await send('/row', rowRequest, { 'x-xtea-aggregate-owner': '1' })).status).toBe(409);
      expect(f.durable()).toEqual(external);
      expect(await (await send('/check', sameDraft)).json()).toEqual({ checked: true });
    } finally {
      http.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await f.dispose();
    }
  });
}

test('10c a direct SAVE conflict replays only the settled checkpoint, never BU or AU', async () => {
  const f = syncAggregateFixture();
  try {
    const P = f.durable();
    const owner = f.open();
    const input = f.draft(owner, 'open');
    const id = randomUUID();
    f.workspace.conflicts.remaining = 1;
    const conflict = owner.run('save', id, input);
    expect(conflict.kind).toBe('checkpoint-conflict');
    expect(f.durable()).toEqual(P);
    expect(f.workspace.receipts).toHaveLength(0);
    const pending = f.pending();
    expect(pending.marks.map(({ ID }) => ID)).toEqual([1, 2, 3, 4]);
    expect(owner.run('save', id, input)).toBe(conflict);
    expect(() => owner.run('save', randomUUID(), input)).toThrow();
    f.authority.allowed = false;
    expect(() => owner.retry(id)).toThrow('authorization revoked');
    f.authority.allowed = true;
    const settled = owner.retry(id);
    expect(settled).toMatchObject({ kind: 'action', value: { kind: 'updated' } });
    expect(owner.run('save', id, input)).toBe(settled);
    expect(f.workspace.commits.map(({ checkpointId }) => checkpointId)).toEqual([
      f.workspace.commits[0]!.checkpointId,
      f.workspace.commits[0]!.checkpointId,
    ]);
    expect(f.workspace.receipts).toHaveLength(1);
    expect(f.durable()).toEqual(pending);
  } finally {
    await f.dispose();
  }
});

for (const imported of [false, true])
  test(`11c per-row conflict, approved-only re-CHECK and SAVE (imported=${imported})`, () => {
    const f = syncAggregateFixture(imported, 'removal-data');
    return (async () => {
      try {
        const owner = f.open();
        const P = f.durable();
        const input = f.draft(owner, 'open');
        input.rows.forEach((row) => {
          row.operation = 'delete';
        });
        const attempt = randomUUID();
        const approval = (result: ReturnType<typeof owner.run>) => {
          if (result.kind !== 'action' || result.value.kind !== 'removal-approval')
            throw Error('Expected approval: ' + JSON.stringify(result));
          const { stepId, approvalId, revision, rowNumber } = result.value;
          return { stepId, approvalId, revision, rowNumber };
        };
        const { rowNumber: first, ...token } = approval(owner.run('check', attempt, input));
        expect(first).toBe(1);
        const A = f.pending();
        expect(A.marks[0]).toMatchObject({ ID: 1, NOTE: 'BD update' });
        expect(A.marks[1]).toMatchObject({ ID: 2, NOTE: 'before' });
        expect(A.audit.slice(P.audit.length)).toEqual([
          expect.objectContaining({
            operation: 'operator-insert',
            after_json: expect.stringContaining('"ID":"11"'),
          }),
          expect.objectContaining({
            operation: 'operator-update',
            before_json: expect.stringContaining('before'),
            after_json: expect.stringContaining('BD update'),
          }),
        ]);
        expect(f.durable()).toEqual(P);
        f.workspace.conflicts.remaining = 1;
        const conflict = owner.resume({ ...token, approve: true });
        expect(conflict.kind).toBe('checkpoint-conflict');
        const B = f.pending();
        expect(B.marks.map(({ ID }) => ID)).toEqual([1, 11, 21]);
        expect(B.audit).toEqual([
          ...A.audit,
          expect.objectContaining({
            operation: 'operator-insert',
            after_json: expect.stringContaining('"ID":"21"'),
          }),
          expect.objectContaining({
            operation: 'operator-delete',
            before_json: expect.stringContaining('"ID":"2"'),
          }),
        ]);
        const markerTokens = (view: typeof P) =>
          view.versions.filter(({ table_id }) => table_id === 'ACTION_MARK');
        expect(markerTokens(B)).toEqual(
          ['1', '11', '2', '21'].map((id) => ({
            table_id: 'ACTION_MARK',
            record_key: `["${id}"]`,
            token: expect.any(String),
          })),
        );
        expect(markerTokens(B)).toEqual(expect.arrayContaining(markerTokens(A)));
        expect(B.detail).toEqual(P.detail);
        expect(f.durable()).toEqual(P);
        expect(f.workspace.receipts).toHaveLength(0);
        expect(owner.run('check', attempt, input)).toBe(conflict);
        expect(() => owner.resume({ ...token, approve: true })).toThrow();
        expect(f.pending()).toEqual(B);
        const { rowNumber: second, ...secondToken } = approval(owner.retry(attempt));
        expect(second).toBe(2);
        expect(f.workspace.commits.map(({ checkpointId }) => checkpointId)).toEqual([
          f.workspace.commits[0]!.checkpointId,
          f.workspace.commits[0]!.checkpointId,
        ]);
        expect(f.durable()).toEqual(B);
        const next = f.pending();
        expect(next.audit).toEqual([
          ...B.audit,
          expect.objectContaining({
            operation: 'operator-insert',
            after_json: expect.stringContaining('"ID":"12"'),
          }),
        ]);
        const reviewed = owner.resume({ ...secondToken, approve: false });
        if (reviewed.kind !== 'action' || reviewed.value.kind !== 'removal-reviewed')
          throw Error('Expected reviewed draft');
        expect(f.pending()).toEqual(next);
        expect(reviewed.value.input.rows.map(({ operation }) => operation)).toEqual([
          'delete',
          'update',
        ]);
        const revised = { ...reviewed.value.input, header: { TITLE: 'edited after approval' } };
        expect(owner.run('check', randomUUID(), revised)).toMatchObject({
          kind: 'action',
          value: { kind: 'checked' },
        });
        const newOffer = owner.offer().offerRevision;
        expect(newOffer).not.toBe(revised.offerRevision);
        const beforeSave = f.durable();
        expect(beforeSave.detail).toEqual(P.detail);
        expect(beforeSave.audit.slice(next.audit.length)).toEqual([
          expect.objectContaining({
            operation: 'operator-insert',
            after_json: expect.stringContaining('"ID":"22"'),
          }),
        ]);
        const save = owner.run('save', randomUUID(), { ...revised, offerRevision: newOffer });
        expect(save).toMatchObject({ kind: 'action', value: { kind: 'updated' } });
        const saved = f.durable();
        expect(saved.detail).toEqual([expect.objectContaining({ SEQ: 2, LABEL: 'edited' })]);
        expect(
          saved.audit.slice(beforeSave.audit.length).map(({ operation }) => operation),
        ).toEqual(['operator-insert', 'update', 'delete', 'update']);
        expect(
          saved.audit.findLast(({ operation }) => operation === 'delete')?.before_json,
        ).toContain('"SEQ":"1"');
        const keyTokens = (view: typeof P) =>
          view.versions.filter(({ table_id }) => table_id === 'DIRECT_TASK');
        expect(keyTokens(saved).map(({ record_key }) => record_key)).toEqual(
          keyTokens(P).map(({ record_key }) => record_key),
        );
        expect(
          keyTokens(saved).every(({ token }, index) => token !== keyTokens(P)[index]!.token),
        ).toBe(true);
        expect(f.pending()).toEqual(saved);
      } finally {
        await f.dispose();
      }
    })();
  });

for (const imported of [false, true])
  for (const approve of [true, false])
    test(`11c direct approval commits the first row and ${approve ? 'rewinds closing CHECK' : 'skips CHECK on No'} (imported=${imported})`, async () => {
      const f = syncAggregateFixture(imported, 'removal');
      const other = syncAggregateFixture(imported, 'removal', f.store);
      try {
        const owner = f.open();
        const otherOwner = other.open();
        const registrationKey = (...parts: string[]) => JSON.stringify(parts);
        const registrations = new Map<
          string,
          { owner: typeof owner; document: typeof f.document; fn: typeof f.fn }
        >();
        const app = createLegacyApp(f.store, ['http://localhost'], {
          directAggregate: (...parts) => registrations.get(registrationKey(...parts)),
        });
        const request = (url: string, init: RequestInit) => Promise.resolve(app.request(url, init));
        const auth = await loginServerOwner(f.store.root, 'http://localhost', request);
        const runtime = randomUUID();
        const foreign = await loginServerOwner(f.store.root, 'http://localhost', request);
        const client = (authCookie: string) =>
          `xtea-auth:${createHash('sha256').update(authCookie.split('=')[1]!, 'ascii').digest('hex')}:${runtime}`;
        registrations.set(registrationKey(f.project, client(auth.cookie), f.fn.id), {
          owner,
          document: f.document,
          fn: f.fn,
        });
        registrations.set(registrationKey(other.project, client(foreign.cookie), other.fn.id), {
          owner: otherOwner,
          document: other.document,
          fn: other.fn,
        });
        const post = (
          suffix: string,
          data: unknown,
          attempt?: string,
          target = f,
          authCookie = auth.cookie,
        ) => {
          const cookie = authCookie + '; xtea-runtime=' + runtime;
          const path = `/api/projects/${target.project}/execute/${target.fn.id}/aggregate`;
          return app.request(path + suffix, {
            ...json(data, cookie),
            headers: {
              ...json(data, cookie).headers,
              origin: 'http://localhost',
              ...(attempt && { 'x-xtea-aggregate-attempt': attempt }),
            },
          });
        };
        const draft = f.draft(owner, 'fatal');
        draft.rows.forEach((row) => {
          row.operation = 'delete';
        });
        const start = randomUUID();
        const P = f.durable();
        const response = await post('/check', draft, start);
        expect(response.status, await response.clone().text()).toBe(200);
        const first = ownedAggregateWriteResponseSchema.parse(await response.json());
        if (first.kind !== 'removal-approval') throw Error('Expected typed approval');
        expect(first.rowNumber).toBe(1);
        const choice = ({ stepId, approvalId, revision }: typeof first, approve: boolean) => ({
          stepId,
          approvalId,
          revision,
          approve,
        });
        const A = f.pending();
        expect(A.marks.map(({ ID }) => ID)).toEqual([1, 2, 11]);
        expect(f.durable()).toEqual(P);
        expect(f.workspace.receipts).toHaveLength(0);
        const pathReply = '/check/approval';
        expect(
          (await post(pathReply, choice(first, true), undefined, f, foreign.cookie)).status,
        ).toBe(404);
        const otherDraft = other.draft(otherOwner, 'open');
        otherDraft.rows[0]!.operation = 'delete';
        const otherResponse = await post('/check', otherDraft, randomUUID(), other, foreign.cookie);
        expect(otherResponse.status).toBe(200);
        const otherApproval = ownedAggregateWriteResponseSchema.parse(await otherResponse.json());
        if (otherApproval.kind !== 'removal-approval')
          throw Error('Expected foreign owner to be waiting');
        const otherPending = other.pending();
        const otherDurable = other.durable();
        expect(
          (await post(pathReply, choice(first, true), undefined, other, foreign.cookie)).status,
        ).toBe(409);
        expect((await post(pathReply, choice(otherApproval, true))).status).toBe(409);
        expect(other.pending()).toEqual(otherPending);
        expect(other.durable()).toEqual(otherDurable);
        other.workspace.expireWait();
        expect(
          (await post(pathReply, choice(otherApproval, true), undefined, other, foreign.cookie))
            .status,
        ).toBe(409);
        expect(other.pending()).toEqual(otherPending);
        expect(other.durable()).toEqual(otherDurable);
        expect(other.workspace.receipts).toHaveLength(0);
        f.authority.approval = false;
        expect((await post(pathReply, choice(first, true))).status).toBe(401);
        f.authority.approval = true;
        expect(
          (await post(pathReply, { ...choice(first, true), revision: '0'.repeat(64) })).status,
        ).toBe(409);
        expect((await post(pathReply, { ...choice(first, true), draft })).status).toBe(422);
        expect(() =>
          owner.run(
            'check',
            randomUUID(),
            new Proxy(draft, {
              get() {
                throw Error('input inspected');
              },
            }),
          ),
        ).toThrow('操作を続行できません');
        expect(f.pending()).toEqual(A);
        expect(await (await post('/check', draft, start)).json()).toEqual(first);
        const next = await post(pathReply, choice(first, true));
        expect(next.status, await next.clone().text()).toBe(200);
        const second = ownedAggregateWriteResponseSchema.parse(await next.json());
        if (second.kind !== 'removal-approval')
          throw Error('Expected a second approval: ' + JSON.stringify(second));
        expect(second.approvalId).not.toBe(first.approvalId);
        expect(second.rowNumber).toBe(2);
        const published = f.durable();
        const B = f.pending();
        expect(published.marks.map(({ ID }) => ID)).toEqual([1, 2, 11, 21]);
        expect(B.marks.map(({ ID }) => ID)).toEqual([1, 2, 11, 12, 21]);
        expect(published.detail).toEqual(P.detail);
        for (const [view, ids] of [
          [published, [11, 21]],
          [B, [11, 21, 12]],
        ] as const) {
          expect(view.audit).toEqual([
            ...P.audit,
            ...ids.map((id) =>
              expect.objectContaining({
                operation: 'operator-insert',
                after_json: expect.stringContaining(`"ID":"${id}"`),
              }),
            ),
          ]);
          expect(view.versions.filter(({ table_id }) => table_id !== 'ACTION_MARK')).toEqual(
            P.versions,
          );
          expect(view.versions.filter(({ table_id }) => table_id === 'ACTION_MARK')).toEqual(
            [...ids].sort().map((id) => ({
              table_id: 'ACTION_MARK',
              record_key: `["${id}"]`,
              token: expect.any(String),
            })),
          );
        }
        expect((await post(pathReply, choice(first, false))).status).toBe(409);
        expect((await post('/check', draft, randomUUID())).status).toBe(409);
        expect(f.pending()).toEqual(B);
        const completion = await post(pathReply, choice(second, approve));
        expect(completion.status, await completion.clone().text()).toBe(200);
        expect(await completion.json()).toMatchObject({
          kind: 'closed',
          result: { RETURN_CODE: '99', BD1: 'ran', BD2: 'ran', CHECKS: approve ? 2 : 1 },
        });
        expect(f.durable()).toEqual(published);
        expect(f.pending()).toEqual(approve ? published : B);
        if (approve) expect(f.rewound()?.marks.map(({ ID }) => ID)).toEqual([1, 2, 11, 12, 21, 22]);
        else expect(f.rewound()).toBeUndefined();
        expect(f.workspace.receipts.map(({ auditRows }) => auditRows)).toEqual([2]);
        expect((await post(pathReply, choice(second, approve))).status).toBe(409);
        expect((await post('/check', draft, randomUUID())).status).toBe(409);
      } finally {
        await other.dispose();
        await f.dispose();
      }
    });
