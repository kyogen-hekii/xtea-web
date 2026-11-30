import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import {
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
  type ExecutionState,
} from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { expect, test } from 'vitest';
import { physicalTable, quoteIdentifier } from '../../../packages/storage/src/application-store';
import { admittedSessionRequest } from '../../../packages/storage/src/application-session';
import { isTerminalHostError, OwnerTurnInvariantError } from '../../../packages/storage/src/errors';
import { reportFixture, reportRule } from '../../../tests/fixtures/report-pdf';
import { headerExecutionFixture, headerRule } from '../../../tests/fixtures/header-execution';
import { executionFixture } from '../../../tests/fixtures/execution';
import { batchFixture } from '../../../tests/fixtures/batch-list';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { systemVariantsFixture } from '../../../tests/fixtures/system-variants';
import { createApp } from './app';
import { createStrongCredential, setupOwner } from './owner-credentials';
import { ProjectUsers } from './project-users';

const routes = ['authored', 'imported'] as const;
const key = { KEY: 'one' };
const headerKey = { TENANT: '2026', CODE: 'A' };
const rmSync = runtimeRootRemover();
const aggregateAttempt = (state: ExecutionState) => ({
  'x-xtea-aggregate-owner': state.id,
  'x-xtea-aggregate-step': state.pending!.stepId,
  'x-xtea-aggregate-attempt': randomUUID(),
});
const retainedDelivery = async (response: Response, status = 200): Promise<ExecutionState> => {
  expect(response.status, await response.clone().text()).toBe(status);
  const { kind, execution } = await response.json();
  expect(kind).toBe('retained');
  return execution;
};

async function withHost(
  route: (typeof routes)[number],
  source: ApplicationDefinition,
  exercise: (host: {
    store: ProjectStore;
    project: string;
    root: string;
    documentId: string;
    start: (functionId: string, parameters: object) => Promise<ExecutionState>;
    readState: (response: Response) => Promise<ExecutionState>;
    executePost: (path: string, input: object) => Promise<Response>;
    direct: (
      path: string,
      method: 'POST' | 'PUT',
      input: object,
      headers: Record<string, string>,
    ) => Promise<Response>;
    reply: (run: ExecutionState, input: object, tab?: string) => Promise<Response>;
    cancel: (run: ExecutionState) => Promise<ExecutionState>;
    state: (run: ExecutionState) => Promise<ExecutionState>;
    presentation: () => Promise<Response>;
  }) => Promise<void>,
  clock?: () => number,
  authorizeRetry?: () => boolean,
  runtime = false,
) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-close-ports-'));
  const store = new ProjectStore(root, undefined, {}, clock);
  try {
    const document = source.documents[0]!;
    const definition = (() => {
      if (route === 'authored') return source;
      const { bundle, sources } = importLegacyFiles({
        name: document.name,
        files: [
          {
            name: 'port.xeaf',
            base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
          },
        ],
      });
      return applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
      );
    })();
    const project = store.create({ name: document.name }).id;
    const applied = definition.documents[0]!;
    const documentId = applied.id;
    const origin = 'http://localhost';
    const password = 'fixture password';
    await setupOwner(root, 'owner', password);
    if (runtime) {
      applied.menus = [
        { id: 'MAIN', name: 'Main', functions: applied.functions.map(({ id }) => id) },
      ];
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
    }
    if (authorizeRetry) store.enableSessionWorkspaceRoots(authorizeRetry);
    const app = createApp(store, [origin]);
    expect(store.sessionWorkspaceRootsEnabled).toBe(true);
    store.saveApplication(project, 0, definition);
    store.applyApplication(project, 1, documentId);
    const login = await app.request(
      origin + (runtime ? '/api/auth/runtime/login' : '/api/auth/login'),
      {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(runtime && { project }),
          id: runtime ? 'alice' : 'owner',
          password,
        }),
      },
    );
    expect(login.status, await login.clone().text()).toBe(200);
    const headers = {
      origin,
      cookie: login.headers.get('set-cookie')!.split(';')[0]!,
      'content-type': 'application/json',
      'x-xtea-tab': randomUUID(),
      ...(runtime && { 'x-xtea-runtime-lifetime': (await login.json()).runtimeLifetime as string }),
    };
    const base = `${origin}/api/projects/${project}/execute`;
    if (runtime) headers.cookie += '; xtea-runtime=' + randomUUID();
    else {
      const boot = await app.request(base, { headers });
      expect(boot.status).toBe(200);
      headers.cookie += '; ' + boot.headers.get('set-cookie')!.split(';')[0]!;
    }
    const post = async (url: string, input: object, tab: string = headers['x-xtea-tab']) =>
      app.request(url, {
        method: 'POST',
        headers: { ...headers, 'x-xtea-tab': tab },
        body: JSON.stringify(input),
      });
    const readState = async (response: Response): Promise<ExecutionState> => {
      expect(response.status, await response.clone().text()).toBe(200);
      return response.json();
    };
    await exercise({
      store,
      project,
      root,
      documentId,
      readState,
      executePost: (path, input) => post(`${base}/${path}`, input),
      direct: async (path, method, input, extra) =>
        app.request(`${base}/${path}`, {
          method,
          headers: { ...headers, ...extra },
          body: JSON.stringify(input),
        }),
      start: async (functionId, parameters) =>
        readState(
          await post(`${base}/${functionId}/start`, {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters,
          }),
        ),
      reply: (run, input, tab) =>
        post(
          `${base}/runs/${run.id}/reply`,
          {
            stepId: run.pending!.stepId,
            cancel: false,
            values: {},
            ...input,
          },
          tab,
        ),
      cancel: async (run) =>
        readState(
          await app.request(`${base}/runs/${run.id}`, { method: 'DELETE', headers, body: '{}' }),
        ),
      state: async (run) => readState(await app.request(`${base}/runs/${run.id}`, { headers })),
      presentation: async () => app.request(`${base}/presentation`, { headers }),
    });
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}

test.each(routes)(
  'A05 %s pinned XF290 caller resumes its own rule after an XF000 console',
  async (route) => {
    const f = reportFixture(route === 'authored' ? 'PinnedReport' : 'NativeReport');
    const child = newFunction(f.root.id + '_Child', f.table, 'XF000');
    child.table = '';
    child.attributes.TimerOption = 'NOW';
    child.name = 'Pinned console child';
    child.scripts.push(
      reportRule(
        'console',
        'execute',
        '',
        `
      const op=instance.createTableOperator('Update','${f.table.id}');
      op.addKeyValue('KEY','one'); op.setValueOf('TITLE','child commit');
      if(op.execute()!==1) throw Error('no update');
      instance.commit(); instance.returnMap.put('CHILD_RAN','once');`,
      ),
    );
    f.document.functions.push(child);
    f.table.scripts.push(
      reportRule(
        'timer-child',
        'AR',
        'AR()',
        `
      const before=instance.getReturnMap(); before.put('PARENT_BEFORE','held');
      const child=session.executeFunction('${child.id}',null);
      if(instance.getReturnMap()!==before) throw Error('Session dispatch adopted child Map');
      const read=instance.createTableOperator('Select','${f.table.id}');
      read.addKeyValue('KEY','one');
      if(!read.next()) throw Error('report lost its bound view');
      before.put('PARENT_AFTER',read.getValueOf('TITLE')); before.put('CHILD',child.get('CHILD_RAN'));
    `,
      ),
    );
    await withHost(
      route,
      f.definition,
      async ({ store, project, root, documentId, start, reply, state, readState }) => {
        store.writeApplicationRecord(project, f.edit.id, 'create', {
          definitionRevision: 1,
          values: { ...key, TITLE: 'seed' },
        });
        using db = new DatabaseSync(join(root, project, 'data.sqlite3'), { readOnly: true });
        const table = quoteIdentifier(physicalTable(db, documentId, f.table.id));
        const rows = () => db.prepare(`SELECT TITLE FROM ${table}`).all();
        const audit = () => db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all();
        const initial = audit();
        const console = await start(f.report.id, key);
        expect(console.status, console.error).toBe('waiting');
        expect(console.pending?.dialog).toMatchObject({
          kind: 'timerConsole',
          title: 'Pinned console child',
        });
        expect((await reply(console, { choice: 0 }, randomUUID())).status).toBe(404);
        expect((await reply(console, { choice: 2 })).status).toBe(422);
        expect(await state(console)).toEqual(console);
        expect(rows()).toEqual([{ TITLE: 'seed' }]);
        expect(audit()).toEqual(initial);
        const ran = await readState(await reply(console, { choice: 0 }));
        expect(ran).toMatchObject({
          status: 'waiting',
          commits: 1,
          pending: { dialog: { kind: 'timerConsole', executed: true } },
        });
        expect(await readState(await reply(console, { choice: 0 }))).toEqual(ran);
        expect(rows()).toEqual([{ TITLE: 'child commit' }]);
        expect(audit()).toHaveLength(initial.length + 1);
        const closed = await readState(await reply(ran, { choice: 1 }));
        expect(closed).toMatchObject({
          status: 'completed',
          result: {
            RETURN_CODE: '00',
            PARENT_BEFORE: 'held',
            PARENT_AFTER: 'child commit',
            CHILD: 'once',
          },
          outputs: [{ mime: 'application/pdf' }],
        });
        expect(audit()).toHaveLength(initial.length + 1);
      },
    );
  },
  30000,
);

const consoleEvaluatorCases = routes.flatMap((route) =>
  (['NOW', 'CONSOLE', 'REPEAT(00:00,23:59,180)'] as const).map((mode) => [route, mode] as const),
);
test.each(consoleEvaluatorCases)(
  'A01 %s %s uses the Evaluator and owner SQL replay through console turns',
  async (route, mode) => {
    const f = executionFixture(route === 'authored' ? 'ConsoleEvaluator' : 'ImportedConsole');
    const scheduled = mode.startsWith('REPEAT');
    f.root.attributes.TimerOption = mode;
    f.root.scripts[0]!.text = `
      var e, sql;
      var n=Number(instance.getVariant('tick'))+1;
      instance.setVariant('tick',n);
      if(n===1) {
        e=instance.createTableEvaluator('${f.table.id}');
        e.setValueOf('${f.table.id}_ID',1);e.setValueOf('${f.table.id}_COUNT',7);
        if(e.insert()!==1)throw Error('Evaluator did not write');
        var op=instance.createTableOperator('Select','${f.table.id}'); op.addKeyValue('ID',1);
        sql=op.getSqlText();
      }
      e.clear();e.addKeyValue('ID',1);
      if(e.select()!==1||!e.next()||Number(e.getValueOf('${f.table.id}_COUNT'))!==7)
        throw Error('Evaluator could not see committed row');
      var replay=instance.createTableOperator('Select','${f.table.id}'); replay.setSqlText(sql);
      if(!replay.next()||Number(replay.getValueOf('COUNT'))!==7)throw Error('wrong replay result');
      if(n===2) {
        e.setValueOf('${f.table.id}_NOTE','reborrowed');
        if(e.update()!==1) throw Error('hidden Evaluator did not update');
      }
      instance.commit();
      instance.returnMap.put('TICK',n);
      if(${scheduled} && n===1) instance.setErrorAndCloseFunction();
    `;
    let now = new Date(2028, 6, 15, 12, 0, 10).getTime();
    await withHost(
      route,
      f.definition,
      async ({ project, root, documentId, start, reply, readState, state }) => {
        using db = new DatabaseSync(join(root, project, 'data.sqlite3'), { readOnly: true });
        const table = quoteIdentifier(physicalTable(db, documentId, f.table.id));
        const rows = () => db.prepare(`SELECT ID,COUNT,NOTE FROM ${table}`).all();
        const offer = await start(f.root.id, {});
        expect(offer.status, offer.error).toBe('waiting');
        expect(rows()).toEqual([]);
        if (!scheduled) {
          const ran = await readState(await reply(offer, { choice: 0 }));
          expect(ran.status, ran.error).toBe('waiting');
          expect(ran.commits).toBe(1);
          expect(await readState(await reply(ran, { choice: 1 }))).toMatchObject({
            status: 'completed',
            result: { RETURN_CODE: '00', TICK: 1 },
          });
          expect(rows()).toMatchObject([{ ID: 1, COUNT: 7 }]);
          return;
        }
        const armed = await readState(
          await reply(offer, { choice: 0, values: { repeat: true, runOnOffDays: true } }),
        );
        const first = armed.console!.schedule!;
        now = first.target! + 1;
        const modal = await readState(
          await reply(armed, {
            choice: 2,
            values: { generation: first.generation, target: first.target },
          }),
        );
        expect(modal.status, modal.error).toBe('completed');
        expect(modal.result).toMatchObject({ RETURN_CODE: '99', TICK: 1 });
        expect(rows()).toMatchObject([{ ID: 1, COUNT: 7 }]);
        now += 180_000;
        await expect
          .poll(
            async () => {
              const current = await state(modal);
              return { commits: current.commits, error: current.error, rows: rows() };
            },
            { timeout: 5000 },
          )
          .toMatchObject({
            commits: 2,
            error: undefined,
            rows: [{ ID: 1, COUNT: 7, NOTE: 'reborrowed' }],
          });
      },
      () => now,
    );
  },
  30000,
);

test.each(routes)(
  'A07 %s filter setters use the same user preference across owners without committing business work',
  async (route) => {
    const f = headerExecutionFixture(
      route === 'authored' ? 'PreferenceOwner' : 'ImportedPreference',
    );
    const history = newTable(f.table.id + '_History', 'Filter preferences');
    history.fields = ['IDUSER', 'IDFUNCTION', 'IDFILTER', 'TXVALUE'].map((name) => ({
      ...newField(name, name),
      size: 100,
      nullable: false,
    }));
    history.keys = [{ type: 'PK', fields: ['IDUSER', 'IDFUNCTION', 'IDFILTER'] }];
    f.document.tables.push(history);
    f.document.attributes.UserFilterValueTable = history.id;
    const source = f.table.id + '.TITLE';
    f.root.scripts[0]!.text = `
      const op=instance.createTableOperator('Update','${f.table.id}');
      op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.setValueOf('TITLE','pending');
      if(op.execute()!==1)throw Error('missing write');
      session.setFilterValue('${f.header.id}','${source}','from Session');
      instance.rollback();
    `;
    f.header.scripts.push(
      headerRule(
        `
      if(instance.getUserValueOf('${source}')!=='from Session') throw Error('missing saved preference');
      instance.setUserValueOf('${source}','0');
      instance.returnMap.put('PREFERENCE',session.getFilterValue('${f.header.id}','${source}'));
    `,
        'AR',
        'AR()',
      ),
    );
    f.child.scripts[0]!.text = `instance.returnMap.put('SAVED',session.getFilterValueMap('${f.header.id}').get('${source}'));`;
    await withHost(
      route,
      f.definition,
      async ({ store, project, root, documentId, start, readState, reply }) => {
        store.writeApplicationRecord(project, f.edit.id, 'create', {
          definitionRevision: 1,
          values: { ...headerKey, TITLE: 'seed' },
        });
        using db = new DatabaseSync(join(root, project, 'data.sqlite3'), { readOnly: true });
        const table = quoteIdentifier(physicalTable(db, documentId, f.table.id));
        const audit = () => db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all();
        const initial = audit();
        expect(await start(f.root.id, {})).toMatchObject({ status: 'completed', commits: 0 });
        const waiting = await start(f.header.id, headerKey);
        expect(waiting.status, waiting.error).toBe('waiting');
        expect(await readState(await reply(waiting, { cancel: true }))).toMatchObject({
          status: 'completed',
          result: { PREFERENCE: '0' },
        });
        expect(await start(f.child.id, {})).toMatchObject({
          status: 'completed',
          result: { SAVED: '0' },
        });
        expect(db.prepare(`SELECT TITLE FROM ${table}`).get()).toEqual({ TITLE: 'seed' });
        expect(audit()).toEqual(initial);
      },
    );
  },
  30000,
);

const hiddenTickCases = routes.flatMap((route) =>
  (['resume', 'discard'] as const).map((ending) => [route, ending] as const),
);
test.each(hiddenTickCases)(
  'A06 %s detached timer dialog and child %s on the public execution reply flow',
  async (route, ending) => {
    const f = executionFixture(route === 'authored' ? 'DetachedDialog' : 'ImportedDialog');
    const console = newFunction(f.root.id + '_Console', f.table, 'XF000');
    console.table = '';
    console.name = 'Detached timer child';
    console.attributes.TimerOption = 'NOW';
    console.scripts.push(
      reportRule('execute', 'execute', '', "instance.returnMap.put('CONSOLE','ran');"),
    );
    f.document.functions.push(console);
    f.root.attributes.TimerOption = 'REPEAT(00:00,23:59,180)';
    f.root.scripts[0]!.text = `
      const tick=Number(instance.getVariant('tick'))+1; instance.setVariant('tick',tick);
      if(tick===1){
        instance.returnMap.put('MODAL','preserved');
        instance.setErrorAndCloseFunction();
      }else{
        const pending=instance.createTableOperator('Insert','${f.table.id}');
        pending.setValueOf('ID',2); pending.setValueOf('COUNT',3);
        if(pending.execute()!==1)throw Error('no pending row');
        const file=session.showDialogToChooseFile('txt');
        const option=session.getOptionDialog(); option.addOption('Run child');
        if(option.request('Hidden option')!==0)throw Error('wrong option');
        const checklist=session.getCheckListDialog();checklist.clear();checklist.addRow('B','Beta');
        if(checklist.request('Hidden checklist')!==0||checklist.getListSelected()!=='B')throw Error('wrong check');
        const child=session.executeFunction('${f.child.id}',null);
        const console=session.executeFunction('${console.id}',null);
        if(console.get('CONSOLE')!=='ran')throw Error('child console did not run');
        const update=instance.createTableOperator('Update','${f.table.id}'); update.addKeyValue('ID',2);
        update.setValueOf('NOTE',String(file)+'|'+String(child.get('CHILD')));
        if(update.execute()!==1)throw Error('lost pending row');
        instance.commit();
      }
    `;
    f.child.scripts[0]!.text = "instance.returnMap.put('CHILD','ran');";
    let now = new Date(2028, 6, 15, 12, 0, 10).getTime();
    await withHost(
      route,
      f.definition,
      async ({ store, project, root, documentId, start, state, reply, readState, cancel }) => {
        store.putWorkspaceFile(project, 0, 'pick.txt', 'AQI=');
        using db = new DatabaseSync(join(root, project, 'data.sqlite3'), { readOnly: true });
        const table = quoteIdentifier(physicalTable(db, documentId, f.table.id));
        const rows = () => db.prepare(`SELECT ID,COUNT,NOTE FROM ${table}`).all();
        const offer = await start(f.root.id, {});
        const armed = await readState(
          await reply(offer, { choice: 0, values: { repeat: true, runOnOffDays: true } }),
        );
        const first = armed.console!.schedule!;
        now = first.target! + 1;
        const modal = await readState(
          await reply(armed, {
            choice: 2,
            values: { generation: first.generation, target: first.target },
          }),
        );
        expect(modal.status, modal.error).toBe('completed');
        expect(modal.result).toMatchObject({ RETURN_CODE: '99', MODAL: 'preserved' });
        now += 180_000;
        await expect
          .poll(
            async () => {
              const next = await state(modal);
              return { kind: next.pending?.dialog.kind, error: next.error };
            },
            { timeout: 5000 },
          )
          .toEqual({ kind: 'workspaceFile', error: undefined });
        const file = await state(modal);
        expect((await reply(file, { values: { path: 'missing.txt' } })).status).toBe(422);
        expect((await reply(file, { cancel: true }, randomUUID())).status).toBe(404);
        expect(await state(modal)).toEqual(file);
        expect(rows()).toEqual([]);
        if (ending === 'discard') {
          const stopped = await cancel(modal);
          expect(stopped.pending).toBeUndefined();
          expect(rows()).toEqual([]);
          expect((await reply(file, { cancel: true })).status).toBe(409);
          expect(await start(f.child.id, {})).toMatchObject({
            status: 'completed',
            result: { CHILD: 'ran' },
          });
          return;
        }
        const picked = { values: { path: 'pick.txt' } };
        const option = await readState(await reply(file, picked));
        expect(option.pending?.dialog).toMatchObject({ kind: 'option', title: 'Hidden option' });
        expect(await readState(await reply(file, picked))).toEqual(option);
        const checklist = await readState(await reply(option, { choice: 0 }));
        expect(checklist.pending?.dialog).toMatchObject({
          kind: 'checklist',
          title: 'Hidden checklist',
        });
        const child = await readState(await reply(checklist, { checked: ['B'] }));
        expect(child.pending?.dialog).toMatchObject({
          kind: 'timerConsole',
          title: 'Detached timer child',
        });
        const ran = await readState(await reply(child, { choice: 0 }));
        expect(ran.pending?.dialog).toMatchObject({ kind: 'timerConsole', executed: true });
        expect(rows()).toEqual([]);
        const done = await readState(await reply(ran, { choice: 1 }));
        expect(done).toMatchObject({ status: 'completed', commits: 1, result: modal.result });
        expect(done.pending).toBeUndefined();
        expect(rows()).toEqual([{ ID: 2, COUNT: 3, NOTE: 'xtea://project/pick.txt|ran' }]);
        expect(await readState(await reply(ran, { choice: 1 }))).toEqual(done);
      },
      () => now,
    );
  },
  30000,
);

test.each(routes)(
  'A07 %s autonomous variant updates in a console and fixed-view rule survive manual rollback',
  async (route) => {
    const f = headerExecutionFixture(route === 'authored' ? 'VariantRules' : 'ImportedVariant');
    const control = systemVariantsFixture(f.document.id + 'Variants');
    f.document.tables.push(control.table);
    f.document.attributes.VariantsTable = control.table.id;
    f.child.attributes.TimerOption = 'NOW';
    f.child.scripts[0]!.text = `
      session.setSystemVariant('TIMER_VALUE','first');
      if(session.getSystemVariantString('TIMER_VALUE')!=='first')throw Error('no mirrored variant');
      instance.rollback();
      instance.returnMap.put('VARIANT',session.getSystemVariantString('TIMER_VALUE'));
    `;
    f.header.scripts.push(
      headerRule(
        `
      const child=session.executeFunction('${f.child.id}',null);
      if(child.get('VARIANT')!=='first')throw Error('child lost its independent write');
      const op=instance.createTableOperator('Update','${f.table.id}');
      op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.setValueOf('TITLE','pending');
      if(op.execute()!==1)throw Error('missing business row');
      session.setSystemVariant('TIMER_VALUE','header');
      instance.rollback();
      instance.returnMap.put('VARIANT',session.getSystemVariantString('TIMER_VALUE'));
    `,
        'AR',
        'AR()',
      ),
    );
    await withHost(
      route,
      f.definition,
      async ({ store, project, root, documentId, start, reply, readState }) => {
        store.writeApplicationRecord(project, f.edit.id, 'create', {
          definitionRevision: 1,
          values: { ...headerKey, TITLE: 'seed' },
        });
        using db = new DatabaseSync(join(root, project, 'data.sqlite3'), { readOnly: true });
        const controlTable = quoteIdentifier(physicalTable(db, documentId, control.table.id));
        const main = quoteIdentifier(physicalTable(db, documentId, f.table.id));
        const variant = () =>
          db.prepare(`SELECT trim(TXVALUE) AS VALUE FROM ${controlTable}`).all();
        const console = await start(f.header.id, headerKey);
        expect(console.status, console.error).toBe('waiting');
        expect(console.pending?.dialog.kind).toBe('timerConsole');
        expect(variant()).toEqual([]);
        const ran = await readState(await reply(console, { choice: 0 }));
        expect(ran.status, ran.error).toBe('waiting');
        expect(ran.commits).toBe(0);
        expect(variant()).toEqual([{ VALUE: 'first' }]);
        const header = await readState(await reply(ran, { choice: 1 }));
        expect(header.status, header.error).toBe('waiting');
        expect(header.pending?.dialog.kind).toBe('header');
        expect(await readState(await reply(header, { cancel: true }))).toMatchObject({
          status: 'completed',
          result: { VARIANT: 'header' },
        });
        expect(variant()).toEqual([{ VALUE: 'header' }]);
        expect(db.prepare(`SELECT TITLE FROM ${main}`).get()).toEqual({ TITLE: 'seed' });
      },
    );
  },
  30000,
);

test.each(routes)(
  'A03 %s retained direct XF310 open resumes the same rule at checkpoint retry',
  async (route) => {
    const f = headerExecutionFixture(route === 'authored' ? 'RetainedDirect' : 'ImportedDirect');
    const batch = f.document.functions.find(({ type }) => type === 'XF310')!;
    batch.scripts.push(
      headerRule(
        `
        const n=Number(session.getAttribute('OPEN_RULES')||0)+1;
        session.setAttribute('OPEN_RULES',String(n));
        const op=instance.createTableOperator('Update','${f.table.id}');
        op.addKeyValue('TENANT',2026); op.addKeyValue('CODE','A'); op.setValueOf('TITLE','open write');
        if(op.execute()!==1)throw Error('missing row');
        const option=session.getOptionDialog(); option.addOption('Open');
        if(option.request('Suspend open')!==0)throw Error('wrong open reply');
        instance.commit();
        instance.returnMap.put('OPEN_VISITS',session.getAttribute('OPEN_RULES'));
      `,
        'AR',
        'AR()',
      ),
    );
    let retryAuthorized = false;
    await withHost(
      route,
      f.definition,
      async ({
        store,
        project,
        root,
        documentId,
        executePost,
        direct,
        state,
        reply,
        readState,
      }) => {
        store.writeApplicationRecord(project, f.edit.id, 'create', {
          definitionRevision: 1,
          values: { ...headerKey, TITLE: 'seed' },
        });
        using db = new DatabaseSync(join(root, project, 'data.sqlite3'));
        const table = quoteIdentifier(physicalTable(db, documentId, f.table.id));
        const rows = () => db.prepare(`SELECT TITLE FROM ${table}`).all();
        const audit = () => db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all();
        const baseline = audit();
        const path = `${batch.id}/aggregate/open`;
        const open = { requestId: randomUUID(), definitionRevision: 1, parameters: headerKey };
        expect((await executePost(`${f.edit.id}/aggregate/open`, open)).status).toBe(404);
        const flatPath = `${batch.id}/aggregate`;
        const retained = {
          'x-xtea-aggregate-open': open.requestId,
          'x-xtea-definition-revision': '1',
        };
        expect(
          (await direct(flatPath, 'POST', headerKey, { 'x-xtea-aggregate-restore': '1' })).status,
        ).toBe(404);
        expect((await direct(flatPath, 'POST', { TENANT: '2026' }, retained)).status).toBe(422);
        expect(
          (await direct(flatPath, 'POST', headerKey, { 'x-xtea-aggregate-open': open.requestId }))
            .status,
        ).toBe(422);
        const waiting = await readState(await direct(flatPath, 'POST', headerKey, retained));
        expect(waiting.status, waiting.error).toBe('waiting');
        expect(waiting.pending?.dialog).toMatchObject({ kind: 'option', title: 'Suspend open' });
        expect(await retainedDelivery(await executePost(flatPath, headerKey))).toEqual(waiting);
        expect((await executePost(flatPath, { ...headerKey, CODE: 'other' })).status).toBe(409);
        expect(await readState(await executePost(path, open))).toEqual(waiting);
        expect(
          (await executePost(path, { ...open, parameters: { ...headerKey, CODE: 'B' } })).status,
        ).toBe(409);
        expect((await executePost(`${batch.id}/start`, open)).status).toBe(409);
        expect((await reply(waiting, { choice: 0 }, randomUUID())).status).toBe(404);
        expect(await state(waiting)).toEqual(waiting);
        expect(rows()).toEqual([{ TITLE: 'seed' }]);
        expect(audit()).toEqual(baseline);
        db.prepare(`UPDATE ${table} SET TITLE=?`).run('peer');
        const replied = await reply(waiting, { choice: 0 });
        expect(replied.status, await replied.clone().text()).toBe(409);
        const conflict: ExecutionState = await replied.json();
        expect(conflict).toMatchObject({
          status: 'waiting',
          commits: 0,
          checkpointConflict: { checkpointId: expect.any(String) },
        });
        expect(conflict.pending).toBeUndefined();
        expect(await (await reply(waiting, { choice: 0 })).json()).toEqual(conflict);
        const retry = {
          checkpointId: conflict.checkpointConflict!.checkpointId,
          retryId: randomUUID(),
        };
        const retryPath = `runs/${waiting.id}/checkpoint/retry`;
        expect((await executePost(retryPath, retry)).status).toBe(401);
        expect(rows()).toEqual([{ TITLE: 'peer' }]);
        db.prepare(`UPDATE ${table} SET TITLE=?`).run('seed');
        retryAuthorized = true;
        const ready = await readState(await executePost(retryPath, retry));
        expect(ready).toMatchObject({
          status: 'waiting',
          commits: 1,
          pending: { dialog: { kind: 'aggregate' } },
        });
        expect(await readState(await executePost(retryPath, retry))).toEqual(ready);
        expect(await readState(await executePost(path, open))).toEqual(waiting);
        expect(rows()).toEqual([{ TITLE: 'open write' }]);
        expect(audit()).toHaveLength(baseline.length + 1);
        const close = { cancel: true };
        const finished = await readState(await reply(ready, close));
        expect(finished).toMatchObject({ status: 'completed', result: { OPEN_VISITS: '1' } });
        expect(await readState(await reply(ready, close))).toEqual(finished);
        expect(audit()).toHaveLength(baseline.length + 1);
      },
      undefined,
      () => retryAuthorized,
    );
  },
  30000,
);

test.each(routes)(
  'A03 %s XF310 cancellation acknowledges the notice before the live Map changes',
  async (route) => {
    const f = headerExecutionFixture('CancelNotice');
    const batch = f.document.functions.find(({ type }) => type === 'XF310')!;
    batch.scripts.push(
      headerRule(
        `
      instance.returnMap.put('RETURN_CODE','77');
      instance.cancelWithMessage('Stop before display');
      if (instance.returnMap.get('RETURN_CODE') !== '21') throw Error('wrong cancel code');
      instance.returnMap.put('CANCEL_RETURNED', true);
    `,
        'AR',
        'AR()',
      ),
    );
    await withHost(
      route,
      f.definition,
      async ({ store, project, start, reply, state, readState }) => {
        store.writeApplicationRecord(project, f.edit.id, 'create', {
          definitionRevision: 1,
          values: { ...headerKey, TITLE: 'seed' },
        });
        const waiting = await start(batch.id, headerKey);
        expect(waiting.pending?.dialog).toMatchObject({
          kind: 'option',
          message: 'Stop before display',
          options: ['OK'],
        });
        expect((await reply(waiting, { choice: 1 })).status).toBe(422);
        expect(await state(waiting)).toEqual(waiting);
        const done = await readState(await reply(waiting, { choice: 0 }));
        expect(done).toMatchObject({
          status: 'completed',
          commits: 0,
          result: { RETURN_CODE: '21', CANCEL_RETURNED: true },
        });
        expect(await readState(await reply(waiting, { choice: 0 }))).toEqual(done);
      },
    );
  },
  30000,
);

test.each(routes)(
  'C09 %s a failed XF100 first read does not consume a row command',
  async (route) => {
    const f = executionFixture('ListReadFailure');
    const list = f.document.functions.find(({ type }) => type === 'XF100')!;
    list.buttons = [
      { action: `CALL(${f.child.id})`, caption: 'Call child', number: '3', position: 0 },
      { action: 'EXIT', caption: 'Exit', number: '10', position: 6 },
    ];
    list.scripts = [headerRule("throw Error('Failed first read')", 'AR', 'AR()')];
    await withHost(
      route,
      f.definition,
      async ({ store, project, start, state, reply, readState }) => {
        store.writeApplicationRecord(project, 'ListReadFailure_Edit', 'create', {
          definitionRevision: 1,
          values: { ID: '1', COUNT: '2' },
        });
        const waiting = await start(list.id, {});
        const dialog = waiting.pending?.dialog;
        if (dialog?.kind !== 'selection') throw Error(JSON.stringify(waiting));
        expect(waiting.logs.join('\n')).toContain('Failed first read');
        const button = dialog.buttons!.find(({ action }) => action.startsWith('CALL('))!;
        expect(button.enabled).toBe(false);
        expect(
          (await reply(waiting, { action: 'selectionButton', source: button.id })).status,
        ).toBe(422);
        expect(await state(waiting)).toEqual(waiting);
        expect(await readState(await reply(waiting, { cancel: true }))).toMatchObject({
          status: 'completed',
          commits: 0,
          result: { RETURN_CODE: '99' },
        });
      },
    );
  },
  30000,
);

test.each(routes)(
  'C09 %s an unavailable XF110 prompt leaves the offered NEXT usable',
  async (route) => {
    const f = batchFixture('BatchAdmission');
    await withHost(route, f.definition, async ({ start, state, reply, readState }) => {
      expect((await start(f.seed.id, {})).status).toBe('completed');
      const opened = await start(f.batch.id, {});
      const waiting = await readState(
        await reply(opened, { action: 'batchQuery', query: { offset: 0 } }),
      );
      const dialog = waiting.pending?.dialog;
      if (dialog?.kind !== 'batch' || !dialog.page?.records.length)
        throw Error(JSON.stringify(waiting));
      expect(dialog.stage).toBe('main');
      expect(
        (await reply(waiting, { action: 'batchPrompt', source: f.batch.filters[0]!.source }))
          .status,
      ).toBe(422);
      expect(await state(waiting)).toEqual(waiting);
      const next = dialog.buttons.find(({ action }) => action === 'NEXT')!;
      const { key, revision } = dialog.page.records[0]!;
      const editing = await readState(
        await reply(waiting, {
          action: 'batchButton',
          source: next.id,
          selections: [{ key, revision }],
        }),
      );
      expect(editing).toMatchObject({
        id: waiting.id,
        status: 'waiting',
        commits: 0,
        pending: { dialog: { kind: 'batch', stage: 'edit' } },
      });
    });
  },
  30000,
);

test.each(routes)(
  'A03 %s runtime presentation recovers the retained aggregate and its removal approval',
  async (route) => {
    const f = headerExecutionFixture('AggregateRestore');
    const batch = f.document.functions.find(({ type }) => type === 'XF310')!;
    batch.buttons.push({ action: 'REMOVE_ROW', caption: 'Remove row', number: '4', position: 2 });
    await withHost(
      route,
      f.definition,
      async ({
        store,
        project,
        root,
        documentId,
        executePost,
        direct,
        presentation,
        readState,
        state,
      }) => {
        store.writeApplicationRecord(project, f.edit.id, 'create', {
          definitionRevision: 1,
          values: { ...headerKey, TITLE: 'seed' },
        });
        store.writeApplicationRecord(project, 'AggregateRestore_TASK_EDIT', 'create', {
          definitionRevision: 1,
          values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'detail' },
        });
        using db = new DatabaseSync(join(root, project, 'data.sqlite3'), { readOnly: true });
        const table = quoteIdentifier(physicalTable(db, documentId, f.table.id));
        const history = () => db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all();
        const baseline = history();
        const open = { requestId: randomUUID(), definitionRevision: 1, parameters: headerKey };
        const ready = await readState(await executePost(`${batch.id}/aggregate`, open));
        expect(await readState(await executePost(`${batch.id}/aggregate/open`, open))).toEqual(
          ready,
        );
        const restore = async (expected: ExecutionState) => {
          const response = await presentation();
          expect(response.status, await response.clone().text()).toBe(200);
          expect(await response.json()).toMatchObject({
            retainedAggregateOpen: true,
            execution: { id: expected.id, pending: expected.pending },
          });
          expect((await state(expected)).pending).toEqual(expected.pending);
        };
        const dialog = ready.pending?.dialog;
        if (dialog?.kind !== 'aggregate') throw Error(JSON.stringify(ready));
        expect(dialog).toMatchObject({ gridRemovalDraft: true, removalApproval: true });
        await restore(ready);
        const { snapshot } = dialog;
        const draft = {
          key: snapshot.header.key,
          revision: snapshot.revision,
          definitionRevision: snapshot.definitionRevision,
          offerRevision: snapshot.offerRevision,
          header: { TITLE: 'unsaved' },
          rows: snapshot.rows.map(({ key, revision }) => ({
            key,
            revision,
            values: {},
            operation: 'update',
          })),
        };
        const approval = await readState(
          await executePost(`runs/${ready.id}/reply`, {
            stepId: ready.pending!.stepId,
            action: 'aggregateRemove',
            aggregate: draft,
            rowIndex: 0,
          }),
        );
        const confirm = approval.pending?.dialog;
        if (confirm?.kind !== 'aggregateRemovalApproval') throw Error(JSON.stringify(approval));
        await restore(approval);
        const decision = {
          stepId: approval.pending!.stepId,
          approvalId: confirm.approvalId,
          revision: confirm.revision,
          approve: false,
        };
        expect(
          (await executePost(`runs/${approval.id}/reply`, { ...decision, stepId: randomUUID() }))
            .status,
        ).toBe(409);
        const ids = aggregateAttempt(approval);
        const decide = (body = decision, headers = ids) =>
          direct(`${batch.id}/aggregate/check/approval`, 'POST', body, headers);
        expect((await decide({ ...decision, stepId: randomUUID() })).status).toBe(409);
        expect((await decide({ ...decision, approvalId: randomUUID() })).status).toBe(409);
        expect(await state(approval)).toEqual(approval);
        const restored = await retainedDelivery(await decide());
        expect(await retainedDelivery(await decide())).toEqual(restored);
        expect((await decide({ ...decision, approve: true })).status).toBe(409);
        expect(restored).toMatchObject({
          id: ready.id,
          commits: 0,
          pending: { dialog: { kind: 'aggregate', input: { header: { TITLE: 'unsaved' } } } },
        });
        await restore(restored);
        expect(db.prepare(`SELECT TITLE FROM ${table}`).get()).toEqual({ TITLE: 'seed' });
        expect(history()).toEqual(baseline);
      },
      undefined,
      undefined,
      true,
    );
  },
  30000,
);

test.each(routes)(
  'A03 %s aggregate row addition recovers the waiting child on the original run',
  async (route) => {
    const f = rowAdditionFixture('RetainedAddition');
    const child = f.child.scripts[0]!;
    child.text = `
      const n=Number(session.getAttribute('ADDITION_VISITS')||0)+1;
      session.setAttribute('ADDITION_VISITS',String(n));
      if(n!==1 || instance.parmMap.get('OWNER')!=='A')throw Error('wrong call turn');
      const answer=session.getOptionDialog(); answer.addOption('Add');
      if(answer.request('Prepare mapped rows')!==0)throw Error('wrong child reply');
      ${child.text}
    `;
    await withHost(
      route,
      f.definition,
      async ({
        store,
        project,
        root,
        documentId,
        executePost,
        direct,
        presentation,
        readState,
        reply,
      }) => {
        store.writeApplicationRecord(project, f.header.id + '_CRUD', 'create', {
          definitionRevision: 1,
          values: { ...f.key, TITLE: 'seed' },
        });
        using db = new DatabaseSync(join(root, project, 'data.sqlite3'), { readOnly: true });
        const detail = quoteIdentifier(physicalTable(db, documentId, f.detail.id));
        const history = () => db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all();
        const baseline = history();
        const open = { requestId: randomUUID(), definitionRevision: 1, parameters: f.key };
        const ready = await readState(await executePost(`${f.edit.id}/aggregate`, open));
        const dialog = ready.pending?.dialog;
        if (dialog?.kind !== 'aggregate') throw Error(JSON.stringify(ready));
        const add = {
          action: 'call',
          button: Number(
            dialog.buttons!.find(({ action }) => action.startsWith('CALL_TO_ADD'))!.id,
          ),
          key: dialog.snapshot.header.key,
          revision: dialog.snapshot.revision,
          draft: { header: { TITLE: 'unsaved parent' }, rows: [] },
        };
        const ids = aggregateAttempt(ready);
        const send = (body: object = add, headers = ids) =>
          direct(`${f.edit.id}/aggregate/add`, 'POST', body, headers);
        expect(
          (
            await send({
              action: 'finish',
              key: add.key,
              revision: add.revision,
              executionId: randomUUID(),
            })
          ).status,
        ).toBe(422);
        // A rejected packet leaves the attempt and the aggregate offer available.
        const waiting = await retainedDelivery(await send());
        expect(waiting).toMatchObject({
          id: ready.id,
          functionId: f.edit.id,
          pending: { dialog: { kind: 'option', title: 'Prepare mapped rows' } },
        });
        expect((await executePost(`${f.edit.id}/aggregate`, open)).status).toBe(404);
        expect(await retainedDelivery(await send())).toEqual(waiting);
        expect(await retainedDelivery(await executePost(`${f.edit.id}/aggregate`, f.key))).toEqual(
          waiting,
        );
        expect((await send({ ...add, draft: { header: {}, rows: [] } })).status).toBe(409);
        const recovered = await presentation();
        expect(recovered.status, await recovered.clone().text()).toBe(200);
        expect((await recovered.json()).execution.pending).toEqual(waiting.pending);
        expect((await reply(waiting, { choice: 0 }, randomUUID())).status).toBe(404);
        const added = await readState(await reply(waiting, { choice: 0 }));
        expect(added).toMatchObject({
          id: ready.id,
          commits: 0,
          pending: {
            dialog: {
              kind: 'aggregate',
              input: {
                header: { TITLE: 'unsaved parent' },
                rows: [
                  { operation: 'create', values: { SKU: 'X', EDITION: '1' } },
                  { operation: 'create', values: { SKU: 'Y', EDITION: '2' } },
                ],
              },
            },
          },
        });
        expect(await readState(await reply(waiting, { choice: 0 }))).toEqual(added);
        expect(db.prepare(`SELECT SKU FROM ${detail}`).all()).toEqual([]);
        expect(history()).toEqual(baseline);
      },
      undefined,
      undefined,
      true,
    );
  },
  30000,
);

test.each(routes)(
  'A03 %s direct row, reload and close DTOs use one retained XF310 rule VM',
  async (route) => {
    const f = headerExecutionFixture('DirectRowReload');
    const batch = f.document.functions.find(({ type }) => type === 'XF310')!;
    batch.buttons.push({ action: 'ADD_ROW', caption: 'Add row', number: '1', position: 1 });
    batch.scripts.push(
      headerRule(
        `
      var visits=Number(instance.getVariant('VISITS')||0)+1;
      instance.setVariant('VISITS', visits);
      if(visits>1) {
        const d=session.getOptionDialog();d.addOption('Reload');
        if(d.request('Reload the aggregate')!==0) throw Error('wrong reload reply');
      }
      instance.returnMap.put('VISITS', visits);
    `,
        'AR',
        'AR()',
      ),
    );
    f.rows.scripts.push(
      headerRule(
        `
      const d=session.getOptionDialog();d.addOption('Preview');
      if(d.request('Preview the row')!==0) throw Error('wrong preview reply');
    `,
        'BC',
        '',
      ),
    );
    await withHost(
      route,
      f.definition,
      async ({ store, project, direct, executePost, readState, reply, state }) => {
        store.writeApplicationRecord(project, f.edit.id, 'create', {
          definitionRevision: 1,
          values: { ...headerKey, TITLE: 'seed' },
        });
        const path = `${batch.id}/aggregate`;
        const ready = await readState(
          await executePost(path + '/open', {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: headerKey,
          }),
        );
        const dialog = ready.pending?.dialog;
        if (dialog?.kind !== 'aggregate') throw Error(JSON.stringify(ready));
        const { snapshot } = dialog;
        const rowId = randomUUID();
        const row = {
          key: snapshot.header.key,
          revision: snapshot.revision,
          offerRevision: snapshot.offerRevision,
          rowId,
          version: 1,
          values: { SEQ: '1' },
        };
        const previewIds = aggregateAttempt(ready);
        const preview = (input = row, headers: Record<string, string> = previewIds) =>
          direct(path + '/row', 'POST', input, headers);
        expect((await preview({ ...row, offerRevision: '0'.repeat(64) })).status).toBe(409);
        expect((await preview(row, { ...previewIds, 'x-xtea-tab': randomUUID() })).status).toBe(
          404,
        );
        expect(
          (await preview(row, { ...previewIds, 'x-xtea-aggregate-recover': '1' })).status,
        ).toBe(409);
        expect(await state(ready)).toEqual(ready);
        const parked = await retainedDelivery(await preview());
        expect(parked.pending?.dialog).toMatchObject({ title: 'Preview the row' });
        const previewed = await readState(await reply(parked, { choice: 0 }));
        expect(previewed.pending?.dialog).toMatchObject({
          kind: 'aggregate',
          previews: { [rowId]: expect.any(Object) },
        });
        expect(
          await retainedDelivery(
            await preview(row, { ...previewIds, 'x-xtea-aggregate-recover': '1' }),
          ),
        ).toEqual(parked);
        const refreshing = await retainedDelivery(
          await direct(path, 'POST', headerKey, aggregateAttempt(previewed)),
        );
        expect(refreshing.pending?.dialog).toMatchObject({ title: 'Reload the aggregate' });
        const refreshed = await readState(await reply(refreshing, { choice: 0 }));
        const closeIds = aggregateAttempt(refreshed);
        const closed = await retainedDelivery(await direct(path + '/close', 'POST', {}, closeIds));
        expect(closed).toMatchObject({
          id: ready.id,
          status: 'completed',
          commits: 0,
          result: { VISITS: 2 },
        });
        expect(await retainedDelivery(await direct(path + '/close', 'POST', {}, closeIds))).toEqual(
          closed,
        );
      },
    );
  },
  30000,
);

test.each(routes)(
  'A03 %s legacy CHECK retry headers resume only the retained checkpoint that the attempt delivered',
  async (route) => {
    const f = headerExecutionFixture('DirectCheckRetry');
    const batch = f.document.functions.find(({ type }) => type === 'XF310')!;
    const extra = { ...structuredClone(f.table), id: 'RETRY_TARGET', scripts: [] };
    const writer = newFunction('RetrySeed', extra, 'XF200');
    f.document.tables.push(extra);
    f.document.functions.push(writer);
    batch.scripts.push(
      headerRule(
        `
      const n=Number(instance.getVariant('TURNS')||0)+1;
      instance.setVariant('TURNS',n);
      instance.returnMap.put('TURNS',n);
      if(n>1){
        const op=instance.createTableOperator('Update','${extra.id}');
        op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.setValueOf('TITLE','checked');
        if(op.execute()!==1)throw Error('unexpected CHECK update count');
      }
    `,
        'BU',
        'AS()',
      ),
    );
    let retryAllowed = false;
    await withHost(
      route,
      f.definition,
      async ({ store, project, root, documentId, direct, executePost, readState, reply }) => {
        for (const fn of [f.edit, writer])
          store.writeApplicationRecord(project, fn.id, 'create', {
            definitionRevision: 1,
            values: { ...headerKey, TITLE: 'seed' },
          });
        const run = await readState(
          await executePost(batch.id + '/aggregate/open', {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: headerKey,
          }),
        );
        const dialog = run.pending?.dialog;
        if (dialog?.kind !== 'aggregate') throw Error(JSON.stringify(run));
        const { snapshot } = dialog;
        const attempt = aggregateAttempt(run);
        const draft = {
          key: snapshot.header.key,
          revision: snapshot.revision,
          offerRevision: snapshot.offerRevision,
          definitionRevision: 1,
          header: {},
          rows: [],
        };
        const check = (headers: Record<string, string> = attempt, d: object = draft) =>
          direct(batch.id + '/aggregate/check', 'POST', d, headers);
        using db = new DatabaseSync(join(root, project, 'data.sqlite3'));
        const table = quoteIdentifier(physicalTable(db, documentId, extra.id));
        const history = () => db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all();
        const before = history();
        db.prepare(`UPDATE ${table} SET TITLE=?`).run('peer');
        const conflict = await retainedDelivery(await check(), 409);
        const checkpointId = conflict.checkpointConflict?.checkpointId;
        expect(checkpointId).toBeTruthy();
        const retry = {
          ...attempt,
          'x-xtea-aggregate-checkpoint': checkpointId!,
          'x-xtea-aggregate-retry': randomUUID(),
        };
        expect((await check(retry)).status).toBe(401);
        expect(history()).toEqual(before);
        db.prepare(`UPDATE ${table} SET TITLE=?`).run('seed');
        retryAllowed = true;
        expect(
          (await check(retry, { ...draft, header: { TITLE: 'different please' } })).status,
        ).toBe(409);
        const checked = await retainedDelivery(await check(retry));
        expect(checked).toMatchObject({
          id: run.id,
          commits: 1,
          pending: { dialog: { kind: 'aggregate' } },
        });
        expect(await retainedDelivery(await check(retry))).toEqual(checked);
        expect(await retainedDelivery(await check(), 409)).toEqual(conflict);
        expect(await readState(await reply(checked, { cancel: true }))).toMatchObject({
          result: { TURNS: 2 },
        });
        expect(db.prepare(`SELECT TITLE FROM ${table}`).get()).toEqual({ TITLE: 'checked' });
        expect(history()).toHaveLength(before.length + 1);
      },
      undefined,
      () => retryAllowed,
    );
  },
  30000,
);

test.each(routes)(
  'A03 %s the remaining headerless initial lane rejects unhandled suspension atomically',
  async (route) => {
    const f = headerExecutionFixture('LegacySyncFence');
    const batch = f.document.functions.find(({ type }) => type === 'XF310')!;
    batch.scripts.push(
      headerRule(
        `
      const op = instance.createTableOperator('Update','${f.table.id}');
      op.addKeyValue('TENANT',2026); op.addKeyValue('CODE','A'); op.setValueOf('TITLE','pending');
      if(op.execute()!==1) throw Error('seed missing');
      try {
        const d=session.getOptionDialog();d.addOption('OK');d.request('cannot park this frame');
      } catch (e) {
        instance.returnMap.put('AFTER_CATCH', true);
        instance.commit();
      }
    `,
        'AR',
        'AR()',
      ),
    );
    await withHost(
      route,
      f.definition,
      async ({ store, project, root, documentId, executePost }) => {
        store.writeApplicationRecord(project, f.edit.id, 'create', {
          definitionRevision: 1,
          values: { ...headerKey, TITLE: 'seed' },
        });
        using db = new DatabaseSync(join(root, project, 'data.sqlite3'), { readOnly: true });
        const table = quoteIdentifier(physicalTable(db, documentId, f.table.id));
        const durable = () => ({
          rows: db.prepare(`SELECT TITLE FROM ${table}`).all(),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: db
            .prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key')
            .all(),
        });
        const baseline = durable();
        const legacy = await executePost(`${batch.id}/aggregate`, headerKey);
        expect(legacy.ok).toBe(false);
        expect(await legacy.json()).not.toHaveProperty('frameId');
        expect(durable()).toEqual(baseline);
      },
    );
  },
  30000,
);

test.each(routes)(
  'A03 %s an idle legacy offer lends the Session with its pending SQL; a retained grid does not',
  async (route) => {
    const f = headerExecutionFixture('IdleAggregateHandoff');
    const batch = f.document.functions.find(({ type }) => type === 'XF310')!;
    batch.scripts.push(
      headerRule(
        `
      const op=instance.createTableOperator('Update','${f.table.id}');
      op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.setValueOf('TITLE','from aggregate');
      if(op.execute()!==1)throw Error('missing seeded row');
      session.setAttribute('FROM_AGGREGATE','1');
    `,
        'AR',
        'AR()',
      ),
    );
    f.root.scripts[0]!.text = `
      const op=instance.createTableOperator('Select','${f.table.id}');
      op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');
      if(!op.next())throw Error('missing seeded row');
      instance.returnMap.put('VISIBLE', op.getValueOf('TITLE'));
      instance.returnMap.put('ATTRIBUTE', session.getAttribute('FROM_AGGREGATE'));
      instance.commit();
    `;
    await withHost(
      route,
      f.definition,
      async ({
        store,
        project,
        root,
        documentId,
        executePost,
        direct,
        start,
        readState,
        state,
        cancel,
      }) => {
        store.writeApplicationRecord(project, f.edit.id, 'create', {
          definitionRevision: 1,
          values: { ...headerKey, TITLE: 'seed' },
        });
        using db = new DatabaseSync(join(root, project, 'data.sqlite3'), { readOnly: true });
        const table = quoteIdentifier(physicalTable(db, documentId, f.table.id));
        const durable = () => db.prepare(`SELECT TITLE FROM ${table}`).get();
        const history = () => db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all();
        const before = history();
        const path = batch.id + '/aggregate';
        const opened = await executePost(path, headerKey);
        expect(opened.status, await opened.clone().text()).toBe(200);
        const legacy = await opened.json();
        expect(legacy).toMatchObject({ directWrite: true, frameId: expect.any(String) });
        expect(durable()).toEqual({ TITLE: 'seed' });
        expect(history()).toEqual(before);
        const otherFunction = await start(f.root.id, {});
        expect(otherFunction).toMatchObject({
          status: 'completed',
          commits: 1,
          result: { VISIBLE: 'from aggregate', ATTRIBUTE: '1' },
        });
        expect(durable()).toEqual({ TITLE: 'from aggregate' });
        expect(history()).toHaveLength(before.length + 1);
        expect(
          (await direct(path, 'POST', headerKey, { 'X-Xtea-Aggregate-Owner': legacy.frameId }))
            .status,
        ).toBe(404);
        const afterLegacy = history();
        const retained = await readState(
          await executePost(path + '/open', {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: headerKey,
          }),
        );
        expect(retained.pending?.dialog.kind, retained.error).toBe('aggregate');
        const denied = await executePost(f.root.id + '/start', {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        });
        expect(denied.status).toBe(409);
        expect(await state(retained)).toEqual(retained);
        expect((await cancel(retained)).status).toBe('cancelled');
        expect(history()).toEqual(afterLegacy);
      },
    );
  },
  30000,
);

test.each(routes)(
  'A03 %s detached child restoration recovers only the frame that owns the child',
  async (route) => {
    const f = rowAdditionFixture('RestoreLegacyFrame');
    await withHost(
      route,
      f.definition,
      async ({ store, project, executePost, direct, presentation }) => {
        store.writeApplicationRecord(project, f.header.id + '_CRUD', 'create', {
          definitionRevision: 1,
          values: { ...f.key, TITLE: 'seed' },
        });
        const path = f.edit.id + '/aggregate';
        const initial = await executePost(path, f.key);
        expect(initial.status, await initial.clone().text()).toBe(200);
        const { frameId, revision } = await initial.json();
        const intentResponse = await executePost('session-recovery/intent', {
          requestId: randomUUID(),
          functionId: f.edit.id,
        });
        expect(intentResponse.status, await intentResponse.clone().text()).toBe(200);
        const intent = await intentResponse.json();
        const draft = { header: { TITLE: 'unsaved parent' }, rows: [] };
        const added = await direct(
          path + '/add',
          'POST',
          { action: 'call', key: f.key, revision, button: 0, draft },
          {
            'X-Xtea-Aggregate-Owner': frameId,
            'X-Xtea-Aggregate-Attempt': randomUUID(),
            'X-Xtea-Detached-Request': intent.attemptId,
          },
        );
        expect(added.status, await added.clone().text()).toBe(200);
        const { child } = await added.json();
        expect(child.status).toBe('completed');
        const confirmed = await executePost('session-recovery/confirm', {
          attemptId: intent.attemptId,
          runId: child.id,
        });
        expect(confirmed.status, await confirmed.clone().text()).toBe(200);
        const projected = await presentation();
        expect(projected.status, await projected.clone().text()).toBe(200);
        expect(await projected.json()).toMatchObject({
          aggregateRestore: { functionId: f.edit.id, key: f.key },
          aggregateRestoreRunId: child.id,
        });
        const restore = (childId: string) =>
          direct(path, 'POST', f.key, { 'X-Xtea-Aggregate-Restore': childId });
        expect((await restore(randomUUID())).status).toBe(404);
        const restored = await restore(child.id);
        expect(restored.status, await restored.clone().text()).toBe(200);
        expect(await restored.json()).toMatchObject({
          frameId,
          rowAddition: { child: { id: child.id }, draft },
        });
        const finishRequest = { action: 'finish', executionId: child.id, key: f.key, revision };
        const finishHeaders = {
          'X-Xtea-Aggregate-Owner': frameId,
          'X-Xtea-Aggregate-Attempt': randomUUID(),
        };
        const finish = await direct(path + '/add', 'POST', finishRequest, finishHeaders);
        expect(finish.status, await finish.clone().text()).toBe(200);
        const delivery = await finish.json();
        expect(delivery).toMatchObject({
          draft: {
            header: draft.header,
            rows: [
              { operation: 'create', values: { SKU: 'X' } },
              { operation: 'create', values: { SKU: 'Y' } },
            ],
          },
        });
        expect(delivery.child).toBeUndefined();
        const replay = await direct(path + '/add', 'POST', finishRequest, finishHeaders);
        expect(replay.status, await replay.clone().text()).toBe(200);
        expect(await replay.json()).toEqual(delivery);
        expect(
          (
            await direct(
              path + '/add',
              'POST',
              { ...finishRequest, executionId: randomUUID() },
              finishHeaders,
            )
          ).status,
        ).toBe(409);
        expect(
          (await direct(path + '/close', 'POST', {}, { 'X-Xtea-Aggregate-Owner': frameId })).status,
        ).toBe(200);
        expect((await restore(child.id)).status).toBe(404);
        expect(
          (await direct(path, 'POST', f.key, { 'X-Xtea-Aggregate-Owner': frameId })).status,
        ).toBe(404);
        const replacement = await executePost(path, f.key);
        expect(replacement.status, await replacement.clone().text()).toBe(200);
        expect((await replacement.json()).frameId).not.toBe(frameId);
        expect((await restore(child.id)).status).toBe(404);
      },
      undefined,
      undefined,
      true,
    );
  },
  30000,
);

test.each(routes)(
  'A03 %s retained direct CHECK/SAVE/DELETE keep attempts bound to their original step',
  async (route) => {
    const f = headerExecutionFixture(route === 'authored' ? 'DirectActions' : 'NativeActions');
    const batch = f.document.functions.find(({ type }) => type === 'XF310')!;
    batch.buttons.push({ action: 'DELETE', caption: 'Delete', number: '8', position: 3 });
    batch.scripts.push(
      headerRule(
        `
      const n=Number(instance.getVariant('BU')||0)+1;
      instance.setVariant('BU',n);
      // XF310 also runs BU/AS while constructing its first offer.
      if(n>1){
        const option=session.getOptionDialog(); option.addOption('Continue');
        if(option.request('Suspend write')!==0)throw Error('wrong write reply');
      }
      instance.returnMap.put('VISITS',n);
    `,
        'BU',
        'AS()',
      ),
    );
    await withHost(
      route,
      f.definition,
      async ({ store, project, root, documentId, executePost, direct, reply, readState }) => {
        store.writeApplicationRecord(project, f.edit.id, 'create', {
          definitionRevision: 1,
          values: { ...headerKey, TITLE: 'seed' },
        });
        using db = new DatabaseSync(join(root, project, 'data.sqlite3'), { readOnly: true });
        const sqlTable = quoteIdentifier(physicalTable(db, documentId, f.table.id));
        const rows = () => db.prepare(`SELECT TITLE FROM ${sqlTable}`).all();
        const open = () =>
          executePost(`${batch.id}/aggregate/open`, {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: headerKey,
          }).then(readState);
        const draft = (state: ExecutionState, title: string) => {
          const dialog = state.pending?.dialog;
          if (dialog?.kind !== 'aggregate') throw Error(state.error ?? 'Expected aggregate');
          const { snapshot } = dialog;
          return {
            key: snapshot.header.key,
            revision: snapshot.revision,
            offerRevision: snapshot.offerRevision,
            definitionRevision: snapshot.definitionRevision,
            header: { TITLE: title },
            rows: [],
          };
        };
        const auth = (state: ExecutionState) => ({
          'x-xtea-aggregate-owner': state.id,
          'x-xtea-aggregate-step': state.pending!.stepId,
          'x-xtea-aggregate-attempt': randomUUID(),
        });
        const action = async (
          path: string,
          method: 'POST' | 'PUT',
          d: object,
          ids: Record<string, string>,
        ) => {
          const response = await direct(`${batch.id}/aggregate${path}`, method, d, ids);
          expect(response.status, await response.clone().text()).toBe(200);
          const packet = await response.json();
          expect(packet.kind).toBe('retained');
          return packet.execution as ExecutionState;
        };
        const first = await open();
        const check = draft(first, 'inspect');
        const checkIds = auth(first);
        const checking = await action('/check', 'POST', check, checkIds);
        expect(checking.pending?.dialog).toMatchObject({ kind: 'option', title: 'Suspend write' });
        expect(rows()).toEqual([{ TITLE: 'seed' }]);
        expect(await action('/check', 'POST', check, checkIds)).toEqual(checking);
        expect(
          (
            await direct(
              `${batch.id}/aggregate/check`,
              'POST',
              { ...check, header: { TITLE: 'not the same' } },
              checkIds,
            )
          ).status,
        ).toBe(409);
        const checked = await readState(await reply(checking, { choice: 0 }));
        const savedDraft = draft(checked, 'saved');
        const saveIds = auth(checked);
        const saving = await action('', 'PUT', savedDraft, saveIds);
        expect(saving.pending?.dialog).toMatchObject({ kind: 'option', title: 'Suspend write' });
        expect(rows()).toEqual([{ TITLE: 'seed' }]);
        const saved = await readState(await reply(saving, { choice: 0 }));
        expect(saved).toMatchObject({
          status: 'completed',
          aggregateSaved: true,
          result: { VISITS: 3 },
        });
        expect(rows()).toEqual([{ TITLE: 'saved' }]);
        expect(await action('', 'PUT', savedDraft, saveIds)).toEqual(saving);
        const deleting = await open();
        const deleteIds = auth(deleting);
        const beforeDelete = draft(deleting, 'saved');
        const confirm = await action('/delete', 'POST', beforeDelete, deleteIds);
        expect(confirm.pending?.dialog.kind).toBe('option');
        expect(rows()).toEqual([{ TITLE: 'saved' }]);
        expect(await action('/delete', 'POST', beforeDelete, deleteIds)).toEqual(confirm);
        const deleted = await readState(await reply(confirm, { choice: 0 }));
        expect(deleted).toMatchObject({ status: 'completed', result: { RETURN_CODE: '30' } });
        expect(rows()).toEqual([]);
      },
    );
  },
  30000,
);

test.each(routes)(
  'A07 %s Session schema lookups and Base64 use native strings and byte arrays',
  async (route) => {
    const f = headerExecutionFixture(route === 'authored' ? 'SchemaMethods' : 'NativeSchema');
    const cost = f.rows.fields.find(({ id }) => id === 'COST')!;
    const script = `
      const bytes=session.decodeBase64StringToByteArray(' A P - A !');
      if(bytes.length!==3||bytes[0]!==0||bytes[1]!==-1||bytes[2]!==-128)
        throw Error('Expected signed native byte[]');
      if(session.encodeByteArrayToBase64String(bytes)!=='AP+A')throw Error('Wrong encoding');
      bytes[0]=127;
      instance.returnMap.put('ENCODED',session.encodeByteArrayToBase64String(bytes));
      instance.returnMap.put('NON_BYTES',session.encodeByteArrayToBase64String([1,2,3]));
      instance.returnMap.put('NON_STRING',session.decodeBase64StringToByteArray(17));
      instance.returnMap.put('SCHEMA',[
        session.getTableName('${f.rows.id}'), session.getFieldName('${f.rows.id}','${cost.id}'),
        session.getFieldType('${f.rows.id}','${cost.id}'), session.getFieldSize('${f.rows.id}','${cost.id}'),
        session.getFieldDecimal('${f.rows.id}','${cost.id}'), session.getTableName('No table'),
        session.getFieldName('${f.rows.id}','No field'), session.getFieldType('${f.rows.id}','No field'),
        session.getFieldSize('${f.rows.id}','No field'), session.getFieldDecimal('${f.rows.id}','No field'),
      ]);
    `;
    f.root.scripts[0]!.text = script;
    f.header.scripts.push(headerRule(script, 'AR', 'AR()'));
    await withHost(route, f.definition, async ({ store, project, start, reply, readState }) => {
      store.writeApplicationRecord(project, f.edit.id, 'create', {
        definitionRevision: 1,
        values: { ...headerKey, TITLE: 'seed' },
      });
      const observed = {
        ENCODED: 'f/+A',
        NON_BYTES: '',
        NON_STRING: null,
        SCHEMA: [f.rows.name, cost.name, 'DECIMAL', '20', '2', '', '', '', '', ''],
      };
      expect(await start(f.root.id, {})).toMatchObject({ status: 'completed', result: observed });
      const display = await start(f.header.id, headerKey);
      expect(display.pending?.dialog.kind, display.error).toBe('header');
      expect(await readState(await reply(display, { cancel: true }))).toMatchObject({
        status: 'completed',
        result: observed,
      });
    });
  },
  30000,
);

const helpSessionApi = (
  JSON.parse(
    readFileSync(new URL('../../../docs/inventory/details.json', import.meta.url), 'utf8'),
  ) as {
    documentedApis: { source: string; scope: string; signature: string }[];
  }
).documentedApis
  .filter(({ source, scope }) => source === 'driver/help/Session.HTML' && scope === 'session')
  .map(({ signature }) => /^session\.(\w+)(\()?/u.exec(signature)!)
  .map(([, name, call]) => [name, !!call]);

const verifySessionCatalog = `
  for (const [name, call] of ${JSON.stringify(helpSessionApi)}) {
    const member=Object.getOwnPropertyDescriptor(session,name);
    if (!member || typeof (call ? member.value : member.get)!=='function')
      throw Error('Missing Session catalog member: '+name);
  }
`;

test('A07 a foreign or malformed borrowed Session packet is a terminal protocol error', () => {
  const allowed = ['getAttribute'];
  expect(admittedSessionRequest({ name: 'getAttribute', args: ['x'] }, allowed)).toEqual({
    name: 'getAttribute',
    args: ['x'],
  });
  for (const packet of [
    null,
    { name: 'getAttribute', args: 'x' },
    { name: 'constructor', args: [] },
  ]) {
    try {
      admittedSessionRequest(packet, allowed);
      expect.unreachable('unexpected Session admission');
    } catch (error) {
      expect(error).toBeInstanceOf(OwnerTurnInvariantError);
      expect(error).toMatchObject({ reason: 'protocol' });
      expect(isTerminalHostError(error)).toBe(true);
    }
  }
});

test.each(routes)(
  'A07 %s XF000 registers the same documented Session catalog',
  async (route) => {
    const f = executionFixture('BootCatalog');
    f.root.scripts[0]!.text = verifySessionCatalog + "instance.returnMap.put('CATALOG',true);";
    await withHost(route, f.definition, async ({ start }) => {
      const done = await start(f.root.id, {});
      expect(done).toMatchObject({ status: 'completed', commits: 0, result: { CATALOG: true } });
    });
  },
  30000,
);

test.each(routes)(
  'A07 %s XF300 keeps text handles, metadata and maintenance on the retained turn',
  async (route) => {
    const f = headerExecutionFixture(route === 'authored' ? 'RetainedCopy' : 'NativeCopy');
    const target = { ...structuredClone(f.table), id: f.table.id + '_Archive' };
    f.document.tables.push(target);
    f.header.scripts.push(
      headerRule(
        `
      ${verifySessionCatalog}
      session.startProgress('Copying rows',2);
      if(session.fileFolder!=='xtea://project')throw Error('wrong workspace folder');
      const t=session.createTextFileOperator('Write','result.txt',',','UTF-8');
      t.addValue('archive'); t.addRow();
      const option=session.getOptionDialog(); option.addOption('Continue');
      if(option.request('Copy confirmation')!==0)throw Error('wrong reply');
      if(t.execute()!==1)throw Error('lost text handle');
      session.incrementProgress();
      const copied=session.copyTableRecords('${f.table.id}','${target.id}','ADD',0,true);
      session.endProgress();
      instance.returnMap.put('COPY',copied);
    `,
        'AR',
        'AR()',
      ),
    );
    await withHost(
      route,
      f.definition,
      async ({ store, project, root, documentId, start, reply, readState }) => {
        store.writeApplicationRecord(project, f.edit.id, 'create', {
          definitionRevision: 1,
          values: { ...headerKey, TITLE: 'seed' },
        });
        using db = new DatabaseSync(join(root, project, 'data.sqlite3'), { readOnly: true });
        const table = quoteIdentifier(physicalTable(db, documentId, target.id));
        const rows = () => db.prepare(`SELECT TITLE FROM ${table}`).all();
        const waiting = await start(f.header.id, headerKey);
        expect(waiting.status, waiting.error).toBe('waiting');
        expect(waiting.pending?.dialog).toMatchObject({
          kind: 'option',
          title: 'Copy confirmation',
        });
        expect(rows()).toEqual([]);
        expect(store.workspaceFiles(project).files).toHaveLength(0);
        const approved = await readState(await reply(waiting, { choice: 0 }));
        expect(approved.pending?.dialog.kind, approved.error).toBe('header');
        expect(approved.commits).toBe(1);
        expect(rows()).toEqual([{ TITLE: 'seed' }]);
        expect(Buffer.from(store.readWorkspaceFile(project, 'result.txt').bytes).toString()).toBe(
          'archive\n',
        );
        expect(await readState(await reply(waiting, { choice: 0 }))).toEqual(approved);
        expect(await readState(await reply(approved, { cancel: true }))).toMatchObject({
          status: 'completed',
          result: { COPY: 1 },
        });
        expect(rows()).toEqual([{ TITLE: 'seed' }]);
      },
    );
  },
  30000,
);

test.each(routes)(
  'C07 %s XF300 key input and unloaded NULL catch retain distinct offers',
  async (route) => {
    const f = headerExecutionFixture(route === 'authored' ? 'KeysOnly' : 'NativeKeys');
    await withHost(route, f.definition, async ({ store, project, start, reply, readState }) => {
      store.writeApplicationRecord(project, f.edit.id, 'create', {
        definitionRevision: 1,
        values: { ...headerKey, TITLE: 'seed' },
      });
      const keyOffer = await start(f.header.id, {});
      expect(keyOffer.pending?.dialog).toMatchObject({
        kind: 'input',
        fields: [{ key: 'TENANT' }, { key: 'CODE' }],
      });
      const loaded = await readState(await reply(keyOffer, { values: headerKey }));
      expect(loaded.pending?.dialog.kind, loaded.error).toBe('header');
      expect(await readState(await reply(loaded, { cancel: true }))).toMatchObject({
        status: 'completed',
      });
      const unloaded = await start(f.header.id, { ...headerKey, TENANT: null });
      expect(unloaded.pending?.dialog.kind, unloaded.error).toBe('unloaded-after-catch');
      expect(unloaded.pending?.dialog).not.toHaveProperty('header');
      expect(await readState(await reply(unloaded, { cancel: true }))).toMatchObject({
        status: 'completed',
        result: { RETURN_CODE: '99' },
      });
    });
  },
  30000,
);

const evaluatorCases = routes.flatMap((route) =>
  (['XF100', 'XF110', 'XF200', 'XF300', 'XF310'] as const).map((type) => [route, type] as const),
);
test.each(evaluatorCases)(
  'A02 %s %s rules use the admitted owner Evaluator',
  async (route, type) => {
    const f = headerExecutionFixture(route === 'authored' ? 'EvaluateOwner' : 'ImportedEvaluate');
    const list = type === 'XF100' || type === 'XF110';
    const fn =
      type === 'XF110'
        ? newFunction(f.table.id + '_Main', f.table, type)
        : f.document.functions.find((fn) => fn.type === type)!;
    if (type === 'XF110') {
      fn.buttons = fn.buttons.filter(({ action }) => action === 'EXIT');
      f.document.functions.push(fn);
    }
    if (list) fn.attributes.InitialListing = 'T';
    // Update only during a deliberate XF200 rule body; other consumers assert the
    // selected result is not the seed or a fallback from the owner rule.
    fn.scripts.push(
      headerRule(
        `
    const e=instance.createTableEvaluator('${f.table.id}');
    e.addKeyValue('TENANT',2026);e.addKeyValue('CODE','A');
    if(e.select()!==1 || !e.next() || String(e.getValueOf('${f.table.id}_TITLE'))!=='seed')
      throw Error('Evaluator could not see the owner row');
    ${
      type === 'XF200'
        ? `e.setValueOf('${f.table.id}_TITLE','evaluator write');
      if(e.update()!==1) throw Error('Evaluator did not update'); instance.commit();`
        : ''
    }
    ${f.table.id}_TITLE.setValue('evaluated');
  `,
        'AR',
        'AR()',
      ),
    );
    await withHost(
      route,
      f.definition,
      async ({ project, root, documentId, start, executePost, readState, reply }) => {
        using db = new DatabaseSync(join(root, project, 'data.sqlite3'));
        // Seed without invoking the XF200 rule being tested.
        const table = quoteIdentifier(physicalTable(db, documentId, f.table.id));
        db.prepare(`INSERT INTO ${table}(TENANT,CODE,TITLE) VALUES(2026,?,?)`).run(
          'A       ',
          'seed',
        );
        const source = f.table.id + '.TITLE';
        if (type === 'XF310') {
          const result = await executePost(`${fn.id}/aggregate`, headerKey);
          expect(result.status, await result.clone().text()).toBe(200);
          expect(await result.json()).toMatchObject({
            header: { values: { [source]: 'evaluated' } },
          });
        } else {
          const waiting = await start(fn.id, list ? {} : headerKey);
          expect(waiting.status, waiting.error).toBe('waiting');
          if (list) {
            expect(waiting.pending?.dialog).toMatchObject({
              kind: 'selection',
              page: { records: [{ values: { [source]: 'evaluated' } }] },
            });
          } else if (type === 'XF300') {
            expect(waiting.pending?.dialog).toMatchObject({
              kind: 'header',
              header: { values: { [source]: 'evaluated' } },
            });
          } else {
            expect(waiting).toMatchObject({
              commits: 1,
              pending: {
                dialog: { kind: 'record', values: { [source]: 'evaluated' } },
              },
            });
          }
          await readState(await reply(waiting, { cancel: true }));
        }
        expect(db.prepare(`SELECT TITLE FROM ${table}`).get()).toEqual({
          TITLE: type === 'XF200' ? 'evaluator write' : 'seed',
        });
      },
    );
  },
  30000,
);
