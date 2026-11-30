import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { join, resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { executionReplySchema, newField, type ExecutionState } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from '@xtea/storage';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { headerRule, headerTabsManyFixture } from '../../../tests/fixtures/header-tabs';
import { RuleExecution } from '../../../packages/storage/src/application-rule-execution';
import { physicalTable, quoteIdentifier } from '../../../packages/storage/src/application-store';
import { createApp } from './app';
import { setupOwner } from './owner-credentials';
import { batchFixture } from '../../../tests/fixtures/batch-list';
import { reportFixture } from '../../../tests/fixtures/report-pdf';
import { checkListFixture } from '../../../tests/fixtures/check-list';
import { executionFixture } from '../../../tests/fixtures/execution';
import {
  runtimeExecutionPagePresentation,
  runtimeExecutionPresentation,
} from './runtime-execution-presentation';

function scratch() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-projection-real-'));
}
const wire = (value: unknown) => JSON.parse(JSON.stringify(value));

test('real XF300 header and XF310 aggregate snapshots retain their complete wire shapes', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  const definition = headerDetailFixture('Projection');
  const document = definition.documents[0]!;
  const id = store.create({ name: 'Projection' }).id;
  try {
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    store.writeApplicationRecord(id, 'Projection_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
    });
    store.writeApplicationRecord(id, 'Projection_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'row' },
    });
    for (const [fn, kind] of [
      ['Projection_INQUIRY', 'header'],
      ['Projection_BATCH', 'aggregate'],
    ] as const) {
      const state = await store.startExecution(
        id,
        fn,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: { TENANT: '2026', CODE: 'A' },
        },
        'owner',
      );
      expect(state.status, state.error).toBe('waiting');
      expect(state.pending!.dialog.kind).toBe(kind);
      expect(wire(runtimeExecutionPresentation(state, document))).toEqual(wire(state));
      await store.cancelExecution(id, state.id, 'owner');
    }
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test.each(['authored', 'imported'] as const)(
  'A04 XF300 %s chooser rejects invalid replies and resumes the same rule after approval and cancel',
  async (route) => {
    const root = scratch();
    const store = new ProjectStore(root);
    const prefix = route === 'authored' ? 'ChooserHeader' : 'ImportedInquiry';
    let definition = headerDetailFixture(prefix);
    const source = definition.documents[0]!;
    const header = source.functions.find(({ type }) => type === 'XF300')!;
    const table = source.tables[0]!.id;
    header.scripts.push(
      headerRule(
        `
        const before = instance.createTableOperator('Update','${table}');
        before.addKeyValue('TENANT',2026); before.addKeyValue('CODE','A');
        before.setValueOf('TITLE','pending');
        if(before.execute()!==1) throw Error('missing pending write');
        const chosen=session.showDialogToChooseFile('bin','<CURRENT>/in','payload');
        const option=session.getOptionDialog(); option.addOption('Continue');
        const choice=option.request('XF300 option');
        const checklist=session.getCheckListDialog(); checklist.clear();
        checklist.addRow('A','Alpha');
        const checked=checklist.request('XF300 checklist');
        const cancelled=session.showDialogToChooseFile('txt');
        const final=instance.createTableOperator('Update','${table}');
        final.addKeyValue('TENANT',2026); final.addKeyValue('CODE','A');
        final.setValueOf('TITLE','resumed');
        if(final.execute()!==1) throw Error('missing resumed write');
        instance.returnMap.put('CHOSEN',chosen); instance.returnMap.put('CANCELLED',cancelled);
        instance.returnMap.put('OPTION',choice); instance.returnMap.put('CHECK',checked);
        instance.returnMap.put('SELECTED',checklist.getListSelected());
        `,
        'AR',
        'AR()',
      ),
    );
    if (route === 'imported') {
      const { bundle, sources } = importLegacyFiles({
        name: prefix,
        files: [
          {
            name: 'inquiry.xeaf',
            base64: Buffer.from(exportRuntimeFunctionsXml(source)).toString('base64'),
          },
        ],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
      );
    }
    const id = store.create({ name: prefix }).id;
    const origin = 'http://localhost';
    try {
      await setupOwner(root, 'owner', 'owner password');
      const app = createApp(store, [origin]);
      expect(store.sessionWorkspaceRootsEnabled).toBe(true);
      const login = await app.request(origin + '/api/auth/login', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'owner', password: 'owner password' }),
      });
      expect(login.status).toBe(200);
      const tab = randomUUID();
      const headers = {
        origin,
        cookie: login.headers.get('set-cookie')!.split(';')[0]!,
        'content-type': 'application/json',
        'x-xtea-tab': tab,
      };
      const base = `${origin}/api/projects/${id}/execute`;
      const doc = definition.documents[0]!;
      store.saveApplication(id, 0, definition);
      store.applyApplication(id, 1, doc.id);
      const key = { TENANT: '2026', CODE: 'A' };
      store.writeApplicationRecord(id, `${prefix}_PROJECT_EDIT`, 'create', {
        definitionRevision: 1,
        values: { ...key, TITLE: 'seed' },
      });
      store.putWorkspaceFile(id, 0, 'in/payload.bin', 'AQI=');
      store.putWorkspaceFile(id, 1, 'readme.txt', 'dGV4dA==');
      using db = new DatabaseSync(join(root, id, 'data.sqlite3'), { readOnly: true });
      const physical = quoteIdentifier(physicalTable(db, doc.id, table));
      const image = () => ({
        rows: db.prepare(`SELECT TITLE FROM ${physical}`).all(),
        audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      });
      const before = image();
      const files = store.workspaceFiles(id);
      const boot = await app.request(base, { headers });
      expect(boot.status).toBe(200);
      headers.cookie += '; ' + boot.headers.get('set-cookie')!.split(';')[0]!;
      const post = (url: string, body: object, tabId = tab) =>
        app.request(url, {
          method: 'POST',
          headers: { ...headers, 'x-xtea-tab': tabId },
          body: JSON.stringify(body),
        });
      const readState = async (response: Response): Promise<ExecutionState> => {
        expect(response.status, await response.clone().text()).toBe(200);
        return response.json();
      };
      const first = await readState(
        await post(`${base}/${header.id}/start`, {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: key,
        }),
      );
      expect(first.status, first.error).toBe('waiting');
      expect(first.pending?.dialog).toMatchObject({
        kind: 'workspaceFile',
        directory: 'in',
        initial: 'in/payload',
        extensions: ['bin'],
      });
      const run = `${base}/runs/${first.id}`;
      const reply = (state: ExecutionState, input: object) =>
        post(run + '/reply', {
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          ...input,
        });
      const approve = { values: { path: 'in/payload' } };
      const cancelled = { cancel: true };
      expect((await reply(first, { values: { path: '../outside' } })).status).toBe(422);
      expect((await reply(first, { values: { path: 'readme.txt' } })).status).toBe(422);
      expect((await reply(first, { ...approve, stepId: randomUUID() })).status).toBe(409);
      expect(
        (await post(run + '/reply', { stepId: first.pending!.stepId, ...approve }, randomUUID()))
          .status,
      ).toBe(404);
      expect(await readState(await app.request(run, { headers }))).toEqual(first);
      expect(image()).toEqual(before);
      const option = await readState(await reply(first, approve));
      expect(option.pending?.dialog).toMatchObject({
        kind: 'option',
        title: 'XF300 option',
        options: ['Continue'],
      });
      expect(await readState(await reply(first, approve))).toEqual(option);
      expect((await reply(first, cancelled)).status).toBe(409);
      const checklist = await readState(await reply(option, { choice: 0 }));
      expect(checklist.pending?.dialog).toMatchObject({
        kind: 'checklist',
        title: 'XF300 checklist',
        rows: [{ key: 'A', label: 'Alpha', selected: false }],
      });
      const second = await readState(await reply(checklist, { checked: ['A'] }));
      expect(second.pending?.dialog).toMatchObject({ kind: 'workspaceFile', extensions: ['txt'] });
      const screen = await readState(await reply(second, cancelled));
      expect(screen).toMatchObject({
        status: 'waiting',
        commits: 0,
        pending: { dialog: { kind: 'header' } },
      });
      expect(image()).toEqual(before);
      const closed = await readState(await reply(screen, cancelled));
      expect(closed).toMatchObject({
        status: 'completed',
        commits: 1,
        result: {
          RETURN_CODE: '00',
          CHOSEN: 'xtea://project/in/payload.bin',
          CANCELLED: '',
          OPTION: 0,
          CHECK: 0,
          SELECTED: 'A',
        },
      });
      const after = image();
      expect(after.rows).toEqual([{ TITLE: 'resumed' }]);
      expect(after.audit).toHaveLength(before.audit.length + 2);
      expect(after.versions).not.toEqual(before.versions);
      expect(await readState(await reply(screen, cancelled))).toEqual(closed);
      expect(image()).toEqual(after);
      expect(store.workspaceFiles(id)).toEqual(files);
    } finally {
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
  },
  30000,
);

test('S12m a long XF300 row scan services a second login without releasing its Session borrow', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  const f = headerTabsManyFixture('Cooperative', 1);
  const detail = f.details[0]!;
  detail.attributes.InitialReadCount = '0';
  detail.scripts.push(
    {
      ...headerRule(
        "instance.returnMap.put('ROW_BR',Number(instance.returnMap.get('ROW_BR')||0)+1);",
        'BR',
      ),
      id: 'ordered-br',
      attributes: { ReadScope: 'ROW' },
    },
    headerRule(
      `if(Number(instance.returnMap.get('ROW_BR'))!==Number(${detail.table}_KEYB.value))throw Error('BR/AR order');`,
      'AR',
      'BR()',
    ),
  );
  const id = store.create({ name: 'Cooperative scan' }).id;
  const origin = 'http://localhost';
  try {
    await setupOwner(root, 'owner', 'owner password');
    const app = createApp(store, [origin]);
    const login = async () => {
      const response = await app.request(origin + '/api/auth/login', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'owner', password: 'owner password' }),
      });
      expect(response.status).toBe(200);
      return response.headers.get('set-cookie')!.split(';')[0]!;
    };
    const cookie = await login(),
      unrelated = await login();
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.writeApplicationRecord(id, f.projectEditId, 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'parent' },
    });
    using db = new DatabaseSync(join(root, id, 'data.sqlite3'));
    const physical = quoteIdentifier(physicalTable(db, f.document.id, detail.table));
    db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<200)
      INSERT INTO ${physical}(KEYA,KEYB,LABEL) SELECT 'A       ',i,'row' FROM n`);
    const start = `/api/projects/${id}/execute/${f.headerId}/start`;
    const headers = {
      origin,
      cookie,
      'content-type': 'application/json',
      'x-xtea-tab': randomUUID(),
    };
    const boot = await app.request(origin + `/api/projects/${id}/execute`, { headers });
    expect(boot.status).toBe(200);
    headers.cookie += '; ' + boot.headers.get('set-cookie')!.split(';')[0]!;
    const launch = () =>
      app.request(origin + start, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: { TENANT: '2026', CODE: 'A' },
        }),
      });
    let peer: Promise<{ scanStatus?: string; auth: number; competing: number }> | undefined;
    const starts = vi.spyOn(store, 'startExecution');
    const original = RuleExecution.prototype.evaluateAsync;
    const evaluate = vi
      .spyOn(RuleExecution.prototype, 'evaluateAsync')
      .mockImplementation(function (this: RuleExecution, ...args) {
        if (!peer && args[0].id === detail.table && args[3] === 'BR' && args[9] === 'ROW') {
          peer = setImmediate().then(async () => {
            const auth = await app.request(origin + '/api/auth/session', {
              headers: { origin, cookie: unrelated },
            });
            const competing = await launch();
            const client = starts.mock.calls[0]![3];
            return {
              scanStatus: store.activeApplication(id, client).execution?.status,
              auth: auth.status,
              competing: competing.status,
            };
          });
        }
        return original.apply(this, args);
      });
    let response: Response;
    try {
      response = await launch();
      expect(peer).toBeDefined();
      expect(await peer).toEqual({ scanStatus: 'running', auth: 200, competing: 409 });
    } finally {
      evaluate.mockRestore();
      starts.mockRestore();
    }
    const state = await response.json();
    expect(state.status, state.error).toBe('waiting');
    expect(state.commits).toBe(0);
    expect(state.pending.dialog.page).toMatchObject({ readCount: 50, total: 200, hasMore: true });
    expect(
      state.pending.dialog.page.records.map((row: { key: { KEYB: string } }) => row.key.KEYB),
    ).toEqual(Array.from({ length: 50 }, (_, i) => String(i + 1)));
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test.each(['DELETE', 'releaseBusy'])(
  'S12M-02 %s retires an XF300 Read All before the summary checkpoint',
  async (mode) => {
    const root = scratch();
    const store = new ProjectStore(root);
    const f = headerTabsManyFixture('CancelScan', 1);
    const detail = f.details[0]!;
    detail.attributes.InitialReadCount = '50';
    const title = (text: string) =>
      `instance.createTableOperator("UPDATE ${f.headerTableId} SET TITLE='${text}' WHERE CODE='A'").execute();`;
    detail.scripts.push({
      ...headerRule(
        `if (Number(${detail.table}_KEYB.value) === 1) { ${title('checkpoint')} instance.commit(); }
         if (Number(${detail.table}_KEYB.value) === 51) { ${title('pending scan')} }`,
        'AR',
        'BR()',
      ),
      id: 'scan-writes',
    });
    f.document.tables
      .find(({ id }) => id === f.headerTableId)!
      .scripts.push(headerRule(`${title('summary')} instance.commit();`, 'AR', 'AS()'));
    const id = store.create({ name: 'Cancellable scan' }).id;
    const origin = 'http://localhost';
    try {
      await setupOwner(root, 'owner', 'owner password');
      const app = createApp(store, [origin]);
      const login = await app.request(origin + '/api/auth/login', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'owner', password: 'owner password' }),
      });
      expect(login.status).toBe(200);
      const headers = {
        origin,
        cookie: login.headers.get('set-cookie')!.split(';')[0]!,
        'content-type': 'application/json',
        'x-xtea-tab': randomUUID(),
      };
      const auth = await app.request(origin + '/api/auth/session', { headers });
      const { ownerLogoutLifetime } = await auth.json();
      const logout = (body: object) =>
        app.request(origin + '/api/auth/logout', {
          method: 'POST',
          headers: { ...headers, 'x-xtea-owner-logout-lifetime': ownerLogoutLifetime },
          body: JSON.stringify(body),
        });
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      store.writeApplicationRecord(id, f.projectEditId, 'create', {
        definitionRevision: 1,
        values: { TENANT: '2026', CODE: 'A', TITLE: 'parent' },
      });
      using db = new DatabaseSync(join(root, id, 'data.sqlite3'));
      const physical = quoteIdentifier(physicalTable(db, f.document.id, detail.table));
      const parent = quoteIdentifier(physicalTable(db, f.document.id, f.headerTableId));
      db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<500)
        INSERT INTO ${physical}(KEYA,KEYB,LABEL) SELECT 'A       ',i,'row' FROM n`);
      const rows = () => db.prepare(`SELECT TITLE FROM ${parent}`).all();
      const receipts = () =>
        db.prepare('SELECT * FROM xtea_workspace_receipts ORDER BY rowid').all();
      const base = `/api/projects/${id}/execute`;
      const boot = await app.request(origin + base, { headers });
      expect(boot.status).toBe(200);
      const { session } = await boot.json();
      headers.cookie += '; ' + boot.headers.get('set-cookie')!.split(';')[0]!;
      const launch = () =>
        app.request(origin + `${base}/${f.headerId}/start`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: { TENANT: '2026', CODE: 'A' },
          }),
        });
      const startSpy = vi.spyOn(store, 'startExecution');
      const started = await launch();
      const client = startSpy.mock.calls[0]?.[3];
      startSpy.mockRestore();
      expect(started.status).toBe(200);
      expect(client).toBeDefined();
      const state = await started.json();
      expect(state).toMatchObject({
        status: 'waiting',
        commits: 1,
        pending: { dialog: { kind: 'headerRead' } },
      });
      const before = receipts();
      expect(before).toHaveLength(1);
      expect(rows()).toEqual([{ TITLE: 'checkpoint' }]);
      const run = origin + `${base}/runs/${state.id}`;
      let cancel: Promise<Response> | undefined;
      const original = RuleExecution.prototype.evaluateAsync;
      const evaluate = vi
        .spyOn(RuleExecution.prototype, 'evaluateAsync')
        .mockImplementation(function (this: RuleExecution, ...args) {
          if (!cancel && args[0].id === detail.table && args[3] === 'BR' && args[9] === 'ROW') {
            cancel = setImmediate().then(async () => {
              if (mode === 'releaseBusy') {
                const busy = await logout({});
                expect(busy.status).toBe(409);
                expect(await busy.json()).toMatchObject({
                  logout: { sessions: [{ status: 'busy' }] },
                });
              }
              expect(store.executionState(id, state.id, client).status).toBe('running');
              return mode === 'DELETE'
                ? app.request(run, { method: 'DELETE', headers, body: '{}' })
                : logout({ releaseBusy: true });
            });
          }
          return original.apply(this, args);
        });
      try {
        const read = await app.request(run + '/reply', {
          method: 'POST',
          headers,
          body: JSON.stringify({ stepId: state.pending.stepId, choice: 2, values: {} }),
        });
        expect(cancel).toBeDefined();
        const stopped = (await cancel)!;
        expect(stopped.status).toBe(mode === 'DELETE' ? 200 : 409);
        expect(await stopped.json()).toMatchObject(
          mode === 'DELETE' ? { status: 'cancelled', commits: 1 } : { released: 1 },
        );
        expect(read.status).toBe(200);
        const reply = await read.json();
        expect(reply).toMatchObject({ status: 'cancelled', commits: 1 });
        expect(reply.pending).toBeUndefined();
        expect(
          evaluate.mock.calls.some(([, , , event, phase]) => event === 'AR' && phase === 'AS()'),
        ).toBe(false);
      } finally {
        evaluate.mockRestore();
      }
      expect(receipts()).toEqual(before);
      expect(rows()).toEqual([{ TITLE: 'checkpoint' }]);
      expect(store.observedApplicationSession(id, client!)).toBe(session.id);
      const { coordinator } = store.sessionWorkspaces.lookup(session.id)!;
      const fresh = coordinator.borrow(randomUUID());
      expect(fresh.kind).toBe('owned');
      if (fresh.kind === 'owned') {
        expect(
          coordinator.manual(fresh.owner, (view) =>
            view.prepare(`SELECT TITLE FROM ${parent}`).all(),
          ),
        ).toEqual([{ TITLE: 'checkpoint' }]);
        expect(coordinator.retire(fresh.owner).kind).toBe('returned');
      }
      if (mode === 'DELETE') {
        const next = await launch();
        expect(next.status).toBe(200);
        expect(await next.json()).toMatchObject({ status: 'waiting' });
        expect(store.observedApplicationSession(id, client!)).toBe(session.id);
      } else {
        // W6 keeps new HTTP starts fenced until logout settles, even though
        // releaseBusy has already returned the borrow on the original Session.
        expect((await launch()).status).toBe(409);
      }
    } finally {
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
  },
  30000,
);

test.each(['checklist', 'workspaceFile', 'timerConsole'] as const)(
  'real %s waits preserve their complete projected wire shapes',
  async (kind) => {
    const root = scratch();
    const store = new ProjectStore(root);
    const f =
      kind === 'checklist'
        ? checkListFixture('ProjectedChecklist')
        : executionFixture('ProjectedWait');
    if (kind === 'workspaceFile')
      f.root.scripts[0]!.text = "session.showDialogToChooseFile('txt');";
    if (kind === 'timerConsole') {
      f.root.attributes.TimerOption = 'CONSOLE';
      f.root.attributes.TimerMessage = 'Notice';
      f.root.scripts[0]!.text = "instance.returnMap.put('RAN','yes');";
    }
    const id = store.create({ name: 'Projected wait' }).id;
    try {
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      const state = await store.startExecution(
        id,
        f.root.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        },
        'owner',
      );
      expect(state.status, state.error).toBe('waiting');
      expect(state.pending!.dialog.kind).toBe(kind);
      expect(wire(runtimeExecutionPresentation(state, f.document))).toEqual(wire(state));
      await store.cancelExecution(id, state.id, 'owner');
    } finally {
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
  },
  30000,
);

test.each(['alternate', 'primary'] as const)(
  'real XF100 %s __proto__ key survives the projected offer, JSON reply and script caller',
  async (kind) => {
    const path = scratch();
    const store = new ProjectStore(path);
    const f = executionFixture('SelectionKey');
    const list = f.document.functions.find((fn) => fn.type === 'XF100')!;
    const editor = f.document.functions.find((fn) => fn.type === 'XF200')!;
    f.table.fields.push({ ...newField('__proto__', 'Returned key'), nullable: false });
    editor.fields.push({
      source: `${f.table.id}.__proto__`,
      caption: 'Returned key',
      options: '',
      visible: true,
    });
    if (kind === 'primary') f.table.keys[0]!.fields = ['__proto__'];
    list.attributes.KeyFields = '__proto__';
    f.root.scripts[0]!.text = `
      instance.callFunction('${list.id}');
      if (!instance.returnMap.containsKey('__proto__') || instance.returnMap.get('__proto__') !== 'row value')
        throw Error('XF100 did not return the literal key');
    `;
    const id = store.create({ name: 'Selection key' }).id;
    try {
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      store.writeApplicationRecord(id, editor.id, 'create', {
        definitionRevision: 1,
        values: { ID: '1', COUNT: '2', ['__proto__']: 'row value' },
      });
      const state = await store.startExecution(
        id,
        f.root.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        },
        'owner',
      );
      expect(state.pending?.dialog.kind, state.error).toBe('selection');
      const step = state.pending!.stepId;
      const page = store.queryExecution(id, state.id, step, {}, 'owner');
      const offered = wire(
        runtimeExecutionPagePresentation(page, f.document, f.table.id, [], true),
      );
      const resumed = wire(
        runtimeExecutionPresentation(store.executionState(id, state.id, 'owner'), f.document),
      );
      expect(resumed.pending.dialog.page).toEqual(offered);
      const row = offered.records[0];
      expect(Object.hasOwn(row.selectionKeys, '__proto__')).toBe(true);
      expect(Object.hasOwn(row.key, '__proto__')).toBe(kind === 'primary');
      const reply = executionReplySchema.parse(
        wire({ stepId: step, selection: { key: row.key, revision: row.revision } }),
      );
      if (kind === 'primary') {
        const mismatched = {
          ...reply,
          selection: { ...reply.selection!, key: { ['__proto__']: 'not offered' } },
        };
        expect(() => store.replyExecution(id, state.id, mismatched, 'owner')).toThrow('選び直し');
        expect(
          executionReplySchema.safeParse({
            ...reply,
            selection: { ...reply.selection, key: { ['__proto__']: 42 } },
          }).success,
        ).toBe(false);
      }
      const done = await store.replyExecution(id, state.id, reply, 'owner');
      expect(done.status, done.error).toBe('completed');
      expect(wire(runtimeExecutionPresentation(done, f.document)).result).toEqual({
        RETURN_CODE: '00',
        ['__proto__']: 'row value',
      });
    } finally {
      await store.closeExecutions();
      rmSync(path, { recursive: true, force: true });
    }
  },
);

test.each([
  { name: 'untouched default', index: undefined, code: 'A' },
  { name: 'distinct candidate with the same wire value', index: 1, code: 'A ' },
])(
  'RV-u4-13: retained XF200 reply distinguishes $name',
  async ({ index, code }) => {
    const path = scratch();
    const store = new ProjectStore(path);
    const f = executionFixture('RecordChoices');
    const editor = f.document.functions.find((fn) => fn.type === 'XF200')!;
    const source = f.table.id + '.CODE';
    f.table.fields.push({
      ...newField('CODE', 'Code'),
      type: 'CHAR',
      size: 8,
      nullable: false,
      attributes: { TypeOptions: 'VALUES(A;A ;B)' },
    });
    editor.fields.push({ source, caption: 'Code', options: '', visible: true });
    editor.attributes.KeyFields = 'ID;CODE';
    // Leave only the ID to be entered by the user (the fixture has a COUNT field).
    f.table.fields.find(({ id }) => id === 'COUNT')!.nullable = true;
    const id = store.create({ name: 'Record choices' }).id;
    try {
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      const state = await store.startExecution(
        id,
        editor.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        },
        'owner',
      );
      expect(state.pending?.dialog.kind, state.error).toBe('record');
      const projected = wire(runtimeExecutionPresentation(state, f.document));
      const { stepId, dialog } = projected.pending;
      expect(dialog.choiceItems[source]).toBe(0);
      expect(dialog.values[source]).toBe('A');
      expect(dialog.choices[source].items.map(({ value }: { value: string }) => value)).toEqual([
        'A',
        'A',
        'B',
      ]);
      const values = { ...dialog.values, [f.table.id + '.ID']: '1' };
      const submit = (request: object) =>
        store.replyExecution(id, state.id, executionReplySchema.parse(wire(request)), 'owner');
      // Even with a valid index, the reply must match the retained offer's wire value.
      expect(() => submit({ stepId, values, recordChoiceItems: { [source]: 2 } })).toThrow(
        '提示したリスト候補',
      );
      if (index !== undefined) {
        const checked = await submit({
          stepId,
          action: 'check',
          values,
          recordChoiceItems: { [source]: index },
        });
        const resumed = wire(
          runtimeExecutionPresentation(store.executionState(id, state.id, 'owner'), f.document),
        );
        expect(resumed.pending.stepId).toBe(checked.pending?.stepId);
        expect(resumed.pending.dialog.values[source]).toBe('A');
        expect(resumed.pending.dialog.choiceItems[source]).toBe(index);
        // The next full echo is again passive: the consumed index is not resent.
        const done = await submit({
          stepId: resumed.pending.stepId,
          action: 'save',
          values: resumed.pending.dialog.values,
        });
        expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
        expect(done.result).toMatchObject({ RETURN_CODE: '10', CODE: code });
      } else {
        const done = await submit({ stepId, action: 'save', values });
        expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
        expect(done.result).toMatchObject({ RETURN_CODE: '10', CODE: code });
      }
    } finally {
      await store.closeExecutions();
      rmSync(path, { recursive: true, force: true });
    }
  },
  30000,
);

test.each(['read', 'edit'] as const)(
  'S12m XF110 %s yields without returning its borrow and observes host cancellation',
  async (mode) => {
    const root = scratch();
    const store = new ProjectStore(root);
    const f = batchFixture('SlicedBatch');
    f.seed.scripts[0]!.text = f.seed.scripts[0]!.text.replace('i<=3;', 'i<=48;');
    const id = store.create({ name: 'Sliced batch' }).id;
    const launch = (fn: string) =>
      store.startExecution(
        id,
        fn,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
    try {
      createApp(store, ['http://localhost']);
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      expect(await launch(f.seed.id)).toMatchObject({ status: 'completed' });
      let state = await launch(f.batch.id);
      const query = { offset: 0, readAll: true };
      const reply = (input: object) =>
        store.replyExecution(
          id,
          state.id,
          executionReplySchema.parse({ stepId: state.pending!.stepId, values: {}, ...input }),
          'owner',
        );
      const readAll = { action: 'batchQuery', query };
      let input: object = readAll;
      if (mode === 'edit') {
        state = await reply(readAll);
        const dialog = state.pending?.dialog;
        if (dialog?.kind !== 'batch') throw new Error(state.error ?? 'Missing batch offer');
        expect(dialog.page?.records).toHaveLength(48);
        input = {
          action: 'batchButton',
          source: dialog.buttons.find((button) => button.action === 'NEXT')!.id,
          selections: dialog.page!.records.map(({ key, revision }) => ({ key, revision })),
        };
      }
      const original = RuleExecution.prototype.evaluateAsync;
      let stop: Promise<unknown> | undefined;
      const evaluate = vi
        .spyOn(RuleExecution.prototype, 'evaluateAsync')
        .mockImplementation(function (this: RuleExecution, ...args) {
          if (!stop && args[1].id === f.batch.id && args[3] === (mode === 'edit' ? 'BU' : 'AR')) {
            stop = setImmediate().then(() => {
              expect(store.executionState(id, state.id, 'owner').status).toBe('running');
              expect(() => launch(f.batch.id)).toThrow('処理の実行・入力待ち');
              return store.cancelExecution(id, state.id, 'owner');
            });
          }
          return original.apply(this, args);
        });
      try {
        const stopped = await reply(input);
        expect(stop).toBeDefined();
        expect(await stop).toMatchObject({ status: 'cancelled', commits: 0 });
        expect(stopped).toMatchObject({ status: 'cancelled', commits: 0 });
        expect(stopped.pending).toBeUndefined();
      } finally {
        evaluate.mockRestore();
      }
      expect(await launch(f.batch.id)).toMatchObject({ status: 'waiting' });
    } finally {
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    }
  },
  30000,
);

test.each([
  ['inline', false],
  ['evaluator', false],
  ['record CALL', false],
  ['evaluator', true],
] as const)(
  'S12m DELETE during %s XF110 slice (returnBorrow fault: %s)',
  async (mode, returnFault) => {
    const root = scratch();
    const store = new ProjectStore(root);
    const f = batchFixture('InlineSlice');
    const child = structuredClone(f.batch);
    child.id += '_Child';
    child.filters = [];
    child.attributes.InitialListing = 'T';
    // The child returns normally with 99 instead of ever offering its list.
    child.scripts[0]!.text = "instance.returnMap.put('RETURN_CODE','99');";
    f.batch.attributes.InitialListing = 'F';
    const update = (id: number, value: number) => `{
    const op=instance.createTableOperator('Update','${f.table.id}');
    op.addKeyValue('TENANT','2026');op.addKeyValue('ID',${id});
    op.setValueOf('COUNT',${value});if(op.execute()!==1) throw Error('missing updated row');
  }`;
    const call = `try { instance.callFunction('${child.id}'); }
    catch(e) { instance.setStatusMessage('guest catch'); }
    finally { instance.setStatusMessage('guest finally'); }`;
    const report = reportFixture('InlineReport');
    let target = f.batch.id;
    let parameters = {};
    if (mode === 'inline') f.batch.scripts[0]!.text = `${update(2, 22)} ${call} instance.commit();`;
    if (mode === 'evaluator') {
      f.document.editorSystem = report.document.editorSystem;
      f.document.tables.push(...report.document.tables);
      f.document.functions.push(report.report);
      f.table.scripts = [headerRule(call, 'AC', '')];
      report.table.scripts = [
        headerRule(
          `
      const ev=instance.createTableEvaluator('${f.table.id}');
      ev.setValueOf('${f.table.id}_TENANT','2026');
      ev.setValueOf('${f.table.id}_ID',121);
      ev.setValueOf('${f.table.id}_GROUP','1');
      ev.setValueOf('${f.table.id}_COUNT',22);
      ev.insert();
    `,
          'AR',
          'AR()',
        ),
      ];
      target = f.root.id;
    } else if (mode === 'record CALL') {
      f.edit.buttons.push({ caption: 'Inline call', action: `CALL(${child.id})` });
      child.scripts[0]!.text = `if(!instance.getVariant('changed')) {instance.setVariant('changed',true); ${update(2, 22)}} ${child.scripts[0]!.text}`;
      target = f.edit.id;
      parameters = { TENANT: '2026', ID: '1' };
    }
    f.root.scripts[0]!.text = update(1, 11);
    if (mode === 'evaluator') {
      f.root.scripts[0]!.text += `if(instance.parmMap.get('CALL_REPORT')) {
      var d=session.getOptionDialog();d.addOption('Go');d.request('Start report');
      instance.parmMap.put('KEY','one');instance.callFunction('${report.report.id}');
    }`;
      parameters = { CALL_REPORT: true };
      f.seed.scripts[0]!.text += `var row=instance.createTableOperator('Insert','${report.table.id}');
      row.setValueOf('KEY','one');row.setValueOf('TITLE','Inline report');row.execute();instance.commit();`;
    }
    f.seed.scripts[0]!.text = f.seed.scripts[0]!.text.replace('i<=3;', 'i<=120;');
    f.document.functions.push(child);
    const id = store.create({ name: 'Inline cancellation' }).id;
    const origin = 'http://localhost';
    try {
      await setupOwner(root, 'owner', 'owner password');
      const app = createApp(store, [origin]);
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      const login = await app.request(origin + '/api/auth/login', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'owner', password: 'owner password' }),
      });
      expect(login.status).toBe(200);
      const headers = {
        origin,
        cookie: login.headers.get('set-cookie')!.split(';')[0]!,
        'content-type': 'application/json',
        'x-xtea-tab': randomUUID(),
      };
      const base = `${origin}/api/projects/${id}/execute`;
      const boot = await app.request(base, { headers });
      expect(boot.status).toBe(200);
      const { session } = await boot.json();
      headers.cookie += '; ' + boot.headers.get('set-cookie')!.split(';')[0]!;
      const start = async (fn: string, parameters = {}) => {
        const response = await app.request(`${base}/${fn}/start`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters }),
        });
        expect(response.status).toBe(200);
        return response.json();
      };
      expect(await start(f.seed.id)).toMatchObject({
        status: 'completed',
        commits: mode === 'evaluator' ? 2 : 1,
      });
      expect(await start(f.root.id)).toMatchObject({ status: 'completed', commits: 0 });
      using db = new DatabaseSync(join(root, id, 'data.sqlite3'));
      const table = quoteIdentifier(physicalTable(db, f.document.id, f.table.id));
      const rows = (view: DatabaseSync) =>
        view.prepare(`SELECT COUNT FROM ${table} WHERE ID IN (1,2,121) ORDER BY ID`).all();
      const receipts = () =>
        db.prepare('SELECT * FROM xtea_workspace_receipts ORDER BY rowid').all();
      const before = receipts();
      const liveRows = () => {
        const { coordinator } = store.sessionWorkspaces.lookup(session.id)!;
        const borrowed = coordinator.borrow(randomUUID());
        if (borrowed.kind !== 'owned')
          throw new Error('Missing same-Session borrow: ' + borrowed.kind);
        try {
          return coordinator.manual(borrowed.owner, rows);
        } finally {
          expect(coordinator.retire(borrowed.owner).kind).toBe('returned');
        }
      };
      expect(liveRows()).toEqual([{ COUNT: 11 }, { COUNT: 2 }]);
      const state = await start(target, parameters);
      expect(state).toMatchObject({
        status: 'waiting',
        pending: {
          dialog: {
            kind: mode === 'inline' ? 'batch' : mode === 'evaluator' ? 'option' : 'record',
          },
        },
      });
      const input =
        mode === 'inline'
          ? { action: 'batchQuery', query: { offset: 0 }, values: {} }
          : mode === 'evaluator'
            ? { choice: 0, values: {} }
            : {
                action: 'recordButton',
                source: state.pending.dialog.buttons.find(
                  (b: { caption: string }) => b.caption === 'Inline call',
                ).id,
                values: {},
              };
      const run = `${base}/runs/${state.id}`;
      const { port } = store.sessionWorkspaces.lookup(session.id)!;
      const injected = new Error('injected nested returnBorrow fault');
      const release = vi.spyOn(port, 'returnBorrow');
      let faultInjected = false;
      let cancel: Promise<Response> | undefined;
      const original = RuleExecution.prototype.evaluateAsync;
      const evaluate = vi
        .spyOn(RuleExecution.prototype, 'evaluateAsync')
        .mockImplementation(async function (this: RuleExecution, ...args) {
          const result = await original.apply(this, args);
          // In the record CALL lane the child writes in AR. Let its rule finish
          // before issuing DELETE; the following slice must still abandon it.
          if (!cancel && args[1].id === child.id && args[3] === 'AR' && args[4] === 'AR()') {
            if (returnFault)
              release.mockImplementationOnce(() => {
                faultInjected = true;
                return { kind: 'failed', cause: injected };
              });
            cancel = setImmediate().then(() =>
              app.request(run, { method: 'DELETE', headers, body: '{}' }),
            );
          }
          return result;
        });
      try {
        const response = await app.request(run + '/reply', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            stepId: state.pending.stepId,
            cancel: false,
            ...input,
          }),
        });
        expect(response.status).toBe(200);
        const reply = await response.json();
        expect(
          cancel,
          JSON.stringify({ status: reply.status, error: reply.error, logs: reply.logs }),
        ).toBeDefined();
        const stopped = (await cancel)!;
        expect(stopped.status).toBe(200);
        expect(reply).toMatchObject({ status: returnFault ? 'failed' : 'cancelled', commits: 0 });
        if (returnFault) {
          expect(faultInjected).toBe(true);
          expect(reply.error).toContain(injected.message);
        }
        expect(await stopped.json()).toEqual(reply);
        expect(reply.pending).toBeUndefined();
        expect(reply.result).toBeUndefined();
        expect(reply.logs.join('\n')).not.toMatch(/guest catch|guest finally/);
      } finally {
        evaluate.mockRestore();
        release.mockRestore();
      }
      expect(receipts()).toEqual(before);
      expect(rows(db)).toEqual([{ COUNT: 1 }, { COUNT: 2 }]);
      expect(liveRows()).toEqual([{ COUNT: returnFault ? 1 : 11 }, { COUNT: 2 }]);
    } finally {
      const closing = store.closeExecutions();
      if (returnFault) await expect(closing).rejects.toThrow('disposal failed');
      else await closing;
      rmSync(root, { recursive: true, force: true });
    }
  },
  30000,
);

test('real XF110 batch listing and edit snapshots retain their complete wire shapes', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  const f = batchFixture('ProjectionBatch');
  const id = store.create({ name: 'Projection batch' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const seeded = await store.startExecution(
      id,
      f.seed.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      'owner',
    );
    expect(seeded.status, seeded.error).toBe('completed');
    let state = await store.startExecution(
      id,
      f.batch.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      'owner',
    );
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending!.dialog.kind).toBe('batch');
    expect(wire(runtimeExecutionPresentation(state, f.document))).toEqual(wire(state));
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        action: 'batchQuery',
        query: { search: '', offset: 0, direction: 'asc', refresh: randomUUID(), filters: '{}' },
      },
      'owner',
    );
    const dialog = state.pending!.dialog;
    if (dialog.kind !== 'batch') throw new Error('fixture');
    expect(wire(runtimeExecutionPresentation(state, f.document))).toEqual(wire(state));
    const row = dialog.page!.records[0]!;
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        action: 'batchButton',
        source: dialog.buttons.find((button) => button.action === 'NEXT')!.id,
        selections: [{ key: row.key, revision: row.revision }],
      },
      'owner',
    );
    expect(state.pending!.dialog.kind).toBe('batch');
    if (state.pending!.dialog.kind !== 'batch') throw new Error('fixture');
    expect(state.pending!.dialog.stage).toBe('edit');
    expect(wire(runtimeExecutionPresentation(state, f.document))).toEqual(wire(state));
    await store.cancelExecution(id, state.id, 'owner');
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
