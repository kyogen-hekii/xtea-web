// @vitest-environment node
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  executeQuerySchema,
  executionReplySchema,
  newFunction,
  startExecutionSchema,
} from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { retainedPromptFixture } from '../../../tests/fixtures/prompt-exchange';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { FunctionAuthority } from '../../server/src/function-authorization';
import { createStrongCredential } from '../../server/src/owner-credentials';
import { ProjectUsers } from '../../server/src/project-users';
import { RuntimeSessions } from '../../server/src/runtime-auth';
import { RuntimePresentationService } from '../../server/src/runtime-presentation-service';
import { RuntimeApplicationRunner } from './RuntimeApplicationRunner';
import { runtimeFetch } from './runtime-fetch';

// Real runtime work (QuickJS, SQLite) can exceed testing-library's 1 s wait under suite load.
configure({ asyncUtilTimeout: 15_000 });

vi.mock('./runtime-fetch', async (original) => ({
  ...(await original<typeof import('./runtime-fetch')>()),
  runtimeFetch: vi.fn(),
  lostRuntime: vi.fn().mockResolvedValue(false),
}));
const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new (html: string, options: { url: string }) => { window: Window & typeof globalThis };
};
const rmSync = runtimeRootRemover();
const fetcher = vi.mocked(runtimeFetch);
function installDom() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/',
  });
  for (const key of [
    'window',
    'document',
    'navigator',
    'sessionStorage',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLButtonElement',
    'HTMLSelectElement',
    'HTMLTextAreaElement',
    'HTMLDialogElement',
    'Element',
    'Node',
    'MouseEvent',
    'Event',
  ])
    vi.stubGlobal(
      key,
      key === 'window'
        ? dom.window
        : key === 'document'
          ? dom.window.document
          : dom.window[key as keyof typeof dom.window],
    );
  dom.window.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  dom.window.HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  return dom;
}
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test.each(['aggregate', 'filter'] as const)(
  'runtime retained %s prompt launches only through the real owning frame with a scoped refresh',
  async (kind) => {
    const dom = installDom();
    mkdirSync(resolve('.scratch'), { recursive: true });
    const root = mkdtempSync(join(resolve('.scratch'), 's12-prompt-ui-'));
    const store = new ProjectStore(root);
    const f = retainedPromptFixture('RuntimePrompt');
    f.picker.scripts[0]!.text =
      "var dialog=session.getInputDialog();dialog.request('Retained child');instance.returnMap.put('RETURN_CODE','00');instance.returnMap.put('VALUE','scoped-result');instance.returnMap.put('ZERO',0);instance.returnMap.put('NULL',null);";
    const launcher = newFunction('RuntimePrompt_ROOT', f.header, 'XF000');
    launcher.table = '';
    launcher.scripts = [
      {
        id: 'run',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.parmMap.put('TENANT','2026');instance.parmMap.put('CODE','A');instance.callFunction('${kind === 'filter' ? f.batch.id : f.aggregate.id}');`,
      },
    ];
    f.doc.functions.unshift(launcher);
    f.doc.menus = [{ id: 'MAIN', name: 'Granted', functions: [launcher.id] }];
    try {
      const id = store.create({ name: 'Prompt runtime test' }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.doc.id);
      store.writeApplicationRecord(
        id,
        'RuntimePrompt_PROJECT_EDIT',
        'create',
        { definitionRevision: 1, values: { TENANT: '2026', CODE: 'A', TITLE: 'draft' } },
        'owner',
      );
      store.writeApplicationRecord(
        id,
        'RuntimePrompt_TASK_EDIT',
        'create',
        {
          definitionRevision: 1,
          values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'row', COST: '1.25' },
        },
        'owner',
      );
      const users = new ProjectUsers(root);
      users.create(
        id,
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
        await createStrongCredential('correct password'),
      );
      const sessions = new RuntimeSessions(store);
      store.registerAuthenticatedIdentity((key) => {
        const identity = sessions.identityBySessionKey(key);
        return identity && { role: 'runtime', ...identity };
      });
      const token = await sessions.login(id, 'alice', 'correct password');
      expect(token).toBeTruthy();
      const principal = sessions.resolve(token)!;
      const client = `xtea-auth:${principal.sessionKey}:xtea-tab:${randomUUID()}:${randomUUID()}`;
      const authority = new FunctionAuthority({
        identity: (key) => sessions.authorizationBySessionKey(key),
        applied: (project) => store.authorizationDefinition(project),
        prepare: (project, user, grant) => store.authorizationPreparation(project, user, grant),
        run: (project, run, tab) => store.authorizationRun(project, run, tab),
      });
      store.registerExecutionFrameObserver((context) =>
        authority.observeFrames(principal, context.project, context.client, context.executionId),
      );
      const service = new RuntimePresentationService(store, authority);
      const initial = service.view(principal, id, client);
      expect(initial.functions.map((fn) => fn.id)).toEqual([launcher.id]);
      await expect(
        service.start(principal, id, client, f.picker.id, {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        }),
      ).rejects.toThrow();
      const requests: { path: string; method: string; body?: Record<string, unknown> }[] = [];
      fetcher.mockImplementation(async (input, init) => {
        const path = input instanceof Request ? input.url : String(input);
        const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
        const body = init?.body
          ? (JSON.parse(String(init.body)) as Record<string, unknown>)
          : undefined;
        requests.push({ path, method, body });
        if (path.endsWith('/execute/presentation'))
          return Response.json(service.view(principal, id, client));
        if (path.endsWith('/' + launcher.id + '/start') && method === 'POST')
          return Response.json(
            await service.start(principal, id, client, launcher.id, body as never),
          );
        const reply = /\/runs\/([^/]+)\/reply$/.exec(path);
        if (reply && method === 'POST')
          return Response.json(
            await service.reply(principal, id, client, reply[1]!, body as never),
          );
        const retained = /\/runs\/([^/]+)$/.exec(path);
        if (retained && method === 'GET')
          return Response.json(
            (await service.retained(principal, id, client, retained[1]!)).execution,
          );
        if (retained && method === 'DELETE')
          return Response.json(await service.cancel(principal, id, client, retained[1]!));
        throw Error('unexpected request ' + method + ' ' + path);
      });
      const view = render(<RuntimeApplicationRunner id={id} />);
      fireEvent.click(await view.findByRole('button', { name: new RegExp(launcher.name) }));
      const caption = kind === 'filter' ? 'Prompt filter' : 'プロジェクト名';
      const prompt = (await view.findByRole('button', {
        name: caption + 'を検索して選択',
      })) as HTMLButtonElement;
      expect(prompt.disabled).toBe(false);
      expect(
        service.view(principal, id, client).functions.some((fn) => fn.id === f.picker.id),
      ).toBe(false);
      fireEvent.click(prompt);
      const childDialog = await view.findByRole('dialog', { name: 'Retained child' });
      await waitFor(() =>
        expect(service.view(principal, id, client).functions).toContainEqual(
          expect.objectContaining({ id: f.picker.id, access: 'child' }),
        ),
      );
      expect(
        requests.some(
          (request) =>
            request.path.endsWith('/reply') &&
            request.body?.action === (kind === 'filter' ? 'batchPrompt' : 'prompt'),
        ),
      ).toBe(true);
      expect(requests.some((request) => request.path.endsWith('/' + f.picker.id + '/start'))).toBe(
        false,
      );
      expect(requests.some((request) => request.path.endsWith('/execute'))).toBe(false);
      fireEvent.click(within(childDialog).getByRole('button', { name: '確定' }));
      const parentLabel = kind === 'filter' ? '検索条件 Prompt filter' : 'プロジェクト名';
      await waitFor(() =>
        expect((view.getByLabelText(parentLabel) as HTMLInputElement).value).toBe('scoped-result'),
      );
      expect(
        service.view(principal, id, client).functions.some((fn) => fn.id === f.picker.id),
      ).toBe(false);
      view.unmount();
    } finally {
      await act(async () => {
        cleanup();
        await new Promise<void>((resolve) => setImmediate(resolve));
      });
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
      dom.window.close();
    }
  },
  30000,
);

test('a non-direct aggregate CALL_TO_ADD stays on its real retained runtime stack and restores the draft', async () => {
  const dom = installDom();
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-nested-aggregate-ui-'));
  const store = new ProjectStore(root);
  try {
    const f = rowAdditionFixture('RuntimeNestedAdd');
    const launcher = newFunction('RuntimeNestedAdd_LAUNCH', f.header, 'XF000');
    launcher.table = '';
    launcher.scripts = [
      {
        id: 'launch',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.parmMap.put('YEAR','2026');instance.parmMap.put('ACCOUNT','A');instance.callFunction('${f.edit.id}');`,
      },
    ];
    f.child.scripts[0]!.text =
      "var input=session.getInputDialog();input.addField('Answer','KANJI');input.request('Nested addition');" +
      f.child.scripts[0]!.text;
    f.document.functions.unshift(launcher);
    f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [launcher.id] }];
    const id = store.create({ name: 'Runtime nested aggregate' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.writeApplicationRecord(id, f.header.id + '_CRUD', 'create', {
      definitionRevision: 1,
      values: { ...f.key, TITLE: 'before' },
    });
    new ProjectUsers(root).create(
      id,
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
      await createStrongCredential('correct password'),
    );
    const sessions = new RuntimeSessions(store);
    store.registerAuthenticatedIdentity((key) => {
      const identity = sessions.identityBySessionKey(key);
      return identity && { role: 'runtime', ...identity };
    });
    const principal = sessions.resolve((await sessions.login(id, 'alice', 'correct password'))!)!;
    const client = `xtea-auth:${principal.sessionKey}:xtea-tab:${randomUUID()}:${randomUUID()}`;
    const authority = new FunctionAuthority({
      identity: (key) => sessions.authorizationBySessionKey(key),
      applied: (project) => store.authorizationDefinition(project),
      prepare: (project, user, grant) => store.authorizationPreparation(project, user, grant),
      run: (project, run, tab) => store.authorizationRun(project, run, tab),
    });
    store.registerExecutionFrameObserver((context) =>
      authority.observeFrames(principal, context.project, context.client, context.executionId),
    );
    const service = new RuntimePresentationService(store, authority);
    const requests: { path: string; method: string; body?: Record<string, unknown> }[] = [];
    fetcher.mockImplementation(async (input, init) => {
      const path = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      const body = init?.body
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : undefined;
      requests.push({ path, method, body });
      if (path.endsWith('/execute/presentation'))
        return Response.json(service.view(principal, id, client));
      if (path.endsWith('/' + launcher.id + '/start') && method === 'POST')
        return Response.json(
          await service.start(principal, id, client, launcher.id, startExecutionSchema.parse(body)),
        );
      const reply = /\/runs\/([^/]+)\/reply$/.exec(path);
      if (reply && method === 'POST')
        return Response.json(
          await service.reply(principal, id, client, reply[1]!, executionReplySchema.parse(body)),
        );
      const retained = /\/runs\/([^/]+)$/.exec(path);
      if (retained && method === 'GET')
        return Response.json(
          (await service.retained(principal, id, client, retained[1]!)).execution,
        );
      if (retained && method === 'DELETE')
        return Response.json(await service.cancel(principal, id, client, retained[1]!));
      throw Error('unexpected request ' + method + ' ' + path);
    });
    const view = render(<RuntimeApplicationRunner id={id} />);
    fireEvent.click(await view.findByRole('button', { name: new RegExp(launcher.name) }));
    const title = await view.findByLabelText('見出し名', { exact: true });
    await waitFor(() =>
      expect((title as HTMLInputElement).closest('fieldset')?.disabled).toBe(false),
    );
    expect((title as HTMLInputElement).value).toBe('before');
    fireEvent.click(view.getByRole('button', { name: '外部から行を追加' }));
    const child = await view.findByRole('dialog', { name: 'Nested addition' });
    await waitFor(() =>
      expect(service.view(principal, id, client).functions).toContainEqual(
        expect.objectContaining({ id: f.child.id, access: 'child' }),
      ),
    );
    expect(authority.authorize(principal, id, f.edit.id, client)).toBe(false);
    expect(authority.authorize(principal, id, f.child.id, client)).toBe(false);
    const call = requests.find((request) => request.body?.action === 'aggregateAddition');
    expect(call?.body?.aggregateAddition).toMatchObject({
      draft: { header: { TITLE: 'before' } },
    });
    expect(requests.some((request) => request.path.endsWith('/' + f.edit.id + '/start'))).toBe(
      false,
    );
    expect(requests.some((request) => request.path.endsWith('/' + f.child.id + '/start'))).toBe(
      false,
    );
    fireEvent.click(within(child).getByRole('button', { name: '確定' }));
    await waitFor(() =>
      expect((view.getByLabelText('見出し名', { exact: true }) as HTMLInputElement).value).toBe(
        'before',
      ),
    );
    await waitFor(() => expect(view.getAllByDisplayValue('外部候補')).toHaveLength(2));
    expect(service.view(principal, id, client).functions.some((fn) => fn.id === f.child.id)).toBe(
      false,
    );
    expect(requests.some((request) => request.path.endsWith('/execute'))).toBe(false);
    expect(
      requests.some(
        (request) => request.path.includes('/application') || request.path.includes('/assets'),
      ),
    ).toBe(false);
    view.unmount();
  } finally {
    await act(async () => {
      cleanup();
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
    dom.window.close();
  }
}, 30000);

test('ordinary list row and header button use the retained runtime stack, not a supplied parent or direct child start', async () => {
  const dom = installDom();
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-navigation-ui-'));
  const store = new ProjectStore(root);
  try {
    const definition = headerDetailFixture('RuntimeNavigation');
    const document = definition.documents[0]!;
    const list = document.functions[0]!,
      header = document.functions[1]!,
      edit = document.functions[2]!;
    list.attributes.InitialListing = 'T';
    document.menus = [{ id: 'MAIN', name: 'Granted', functions: [list.id] }];
    const id = store.create({ name: 'Runtime navigation' }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    store.writeApplicationRecord(id, edit.id, 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'visible row' },
    });
    new ProjectUsers(root).create(
      id,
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
      await createStrongCredential('correct password'),
    );
    const sessions = new RuntimeSessions(store);
    store.registerAuthenticatedIdentity((key) => {
      const identity = sessions.identityBySessionKey(key);
      return identity && { role: 'runtime', ...identity };
    });
    const token = (await sessions.login(id, 'alice', 'correct password'))!;
    const principal = sessions.resolve(token)!;
    const client = `xtea-auth:${principal.sessionKey}:xtea-tab:${randomUUID()}:${randomUUID()}`;
    const authority = new FunctionAuthority({
      identity: (key) => sessions.authorizationBySessionKey(key),
      applied: (project) => store.authorizationDefinition(project),
      prepare: (project, user, grant) => store.authorizationPreparation(project, user, grant),
      run: (project, run, tab) => store.authorizationRun(project, run, tab),
    });
    store.registerExecutionFrameObserver((context) =>
      authority.observeFrames(principal, context.project, context.client, context.executionId),
    );
    const service = new RuntimePresentationService(store, authority);
    const requests: { path: string; method: string; body?: Record<string, unknown> }[] = [];
    fetcher.mockImplementation(async (input, init) => {
      const path = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      const body = init?.body
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : undefined;
      requests.push({ path, method, body });
      if (path.endsWith('/execute/presentation'))
        return Response.json(service.view(principal, id, client));
      if (path.endsWith('/' + list.id + '/start') && method === 'POST')
        return Response.json(
          await service.start(principal, id, client, list.id, startExecutionSchema.parse(body)),
        );
      const reply = /\/runs\/([^/]+)\/reply$/.exec(path);
      if (reply && method === 'POST')
        return Response.json(
          await service.reply(principal, id, client, reply[1]!, executionReplySchema.parse(body)),
        );
      const run = /\/runs\/([^/]+)$/.exec(path);
      if (run && method === 'GET')
        return Response.json((await service.retained(principal, id, client, run[1]!)).execution);
      if (run && method === 'DELETE')
        return Response.json(await service.cancel(principal, id, client, run[1]!));
      throw Error('unexpected request ' + method + ' ' + path);
    });
    const view = render(<RuntimeApplicationRunner id={id} />);
    expect(service.view(principal, id, client).functions.map((fn) => fn.id)).toEqual([list.id]);
    fireEvent.click(await view.findByRole('button', { name: new RegExp(list.name) }));
    const row = await view.findByRole('button', { name: 'この行を選択' });
    expect(view.queryByRole('button', { name: new RegExp(header.name) })).toBeNull();
    fireEvent.click(row);
    const headerDialog = await view.findByRole('dialog', { name: header.name });
    expect(authority.authorize(principal, id, header.id, client)).toBe(false);
    await waitFor(() =>
      expect(service.view(principal, id, client).functions).toContainEqual(
        expect.objectContaining({ id: header.id, access: 'child' }),
      ),
    );
    fireEvent.click(within(headerDialog).getByRole('button', { name: '見出しを編集' }));
    const editor = await view.findByRole('dialog', { name: edit.name });
    expect(authority.authorize(principal, id, edit.id, client)).toBe(false);
    await waitFor(() =>
      expect(service.view(principal, id, client).functions).toContainEqual(
        expect.objectContaining({ id: edit.id, access: 'child' }),
      ),
    );
    fireEvent.click(within(editor).getByRole('button', { name: '編集する' }));
    const cancel = await view.findByRole('button', { name: 'キャンセル' });
    fireEvent.click(cancel);
    await view.findByRole('dialog', { name: header.name });
    await waitFor(() =>
      expect(service.view(principal, id, client).functions.some((fn) => fn.id === edit.id)).toBe(
        false,
      ),
    );
    fireEvent.click(
      within(view.getByRole('dialog', { name: header.name })).getByRole('button', {
        name: '閉じて戻る',
      }),
    );
    await view.findByRole('button', { name: 'この行を選択' });
    await waitFor(() =>
      expect(service.view(principal, id, client).functions.map((fn) => fn.id)).toEqual([list.id]),
    );
    expect(
      requests.some(
        ({ path }) =>
          path.endsWith('/' + header.id + '/start') || path.endsWith('/' + edit.id + '/start'),
      ),
    ).toBe(false);
    expect(
      requests.some(
        ({ path }) =>
          path.endsWith('/execute') || path.includes('/application') || path.includes('/assets'),
      ),
    ).toBe(false);
    expect(
      requests.some(({ path, body }) => /\/runs\/[^/]+\/reply$/.test(path) && body?.selection),
    ).toBe(true);
    expect(
      requests.some(
        ({ path, body }) => /\/runs\/[^/]+\/reply$/.test(path) && body?.action === 'headerButton',
      ),
    ).toBe(true);
    view.unmount();
  } finally {
    await act(async () => {
      cleanup();
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
    dom.window.close();
  }
}, 30000);

test('a directly granted XF200 picks existing records or explicitly adds through scoped runtime routes', async () => {
  const dom = installDom();
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-record-picker-ui-'));
  const store = new ProjectStore(root);
  try {
    const definition = headerDetailFixture('RuntimeRecordPicker');
    const document = definition.documents[0]!;
    const edit = document.functions[2]!;
    document.menus = [{ id: 'MAIN', name: 'Granted', functions: [edit.id] }];
    const id = store.create({ name: 'Runtime record' }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    store.writeApplicationRecord(id, edit.id, 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'visible row' },
    });
    new ProjectUsers(root).create(
      id,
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
      await createStrongCredential('correct password'),
    );
    const sessions = new RuntimeSessions(store);
    store.registerAuthenticatedIdentity((key) => {
      const identity = sessions.identityBySessionKey(key);
      return identity && { role: 'runtime', ...identity };
    });
    const token = (await sessions.login(id, 'alice', 'correct password'))!;
    const principal = sessions.resolve(token)!;
    const client = `xtea-auth:${principal.sessionKey}:xtea-tab:${randomUUID()}:${randomUUID()}`;
    const authority = new FunctionAuthority({
      identity: (key) => sessions.authorizationBySessionKey(key),
      applied: (project) => store.authorizationDefinition(project),
      prepare: (project, user, grant) => store.authorizationPreparation(project, user, grant),
      run: (project, run, tab) => store.authorizationRun(project, run, tab),
    });
    store.registerExecutionFrameObserver((context) =>
      authority.observeFrames(principal, context.project, context.client, context.executionId),
    );
    const service = new RuntimePresentationService(store, authority);
    const requests: { path: string; method: string; body?: Record<string, unknown> }[] = [];
    fetcher.mockImplementation(async (input, init) => {
      const path = input instanceof Request ? input.url : String(input);
      const url = new URL(path, 'http://localhost/');
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      const body = init?.body
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : undefined;
      requests.push({ path: url.pathname, method, body });
      if (url.pathname.endsWith('/execute/presentation'))
        return Response.json(service.view(principal, id, client));
      if (url.pathname.endsWith('/' + edit.id + '/picker') && method === 'GET')
        return Response.json(
          service.picker(
            principal,
            id,
            client,
            edit.id,
            executeQuerySchema.parse(Object.fromEntries(url.searchParams)),
          ),
        );
      if (url.pathname.endsWith('/' + edit.id + '/start') && method === 'POST')
        return Response.json(
          await service.start(principal, id, client, edit.id, startExecutionSchema.parse(body)),
        );
      const reply = /\/runs\/([^/]+)\/reply$/.exec(url.pathname);
      if (reply && method === 'POST')
        return Response.json(
          await service.reply(principal, id, client, reply[1]!, executionReplySchema.parse(body)),
        );
      const run = /\/runs\/([^/]+)$/.exec(url.pathname);
      if (run && method === 'GET')
        return Response.json((await service.retained(principal, id, client, run[1]!)).execution);
      if (run && method === 'DELETE')
        return Response.json(await service.cancel(principal, id, client, run[1]!));
      throw Error('unexpected request ' + method + ' ' + path);
    });
    const listRead = vi.spyOn(store, 'applicationList');
    const pickerRead = vi.spyOn(store, 'applicationPicker');
    const view = render(<RuntimeApplicationRunner id={id} />);
    fireEvent.click(await view.findByRole('button', { name: new RegExp(edit.name) }));
    const offer = await view.findByRole('button', { name: /2026.*A.*visible row/ });
    expect(pickerRead).toHaveBeenCalled();
    expect(listRead).not.toHaveBeenCalled();
    expect(requests.some((request) => request.path.endsWith('/start'))).toBe(false);
    fireEvent.click(offer);
    let dialog = await view.findByRole('dialog', { name: edit.name });
    expect((within(dialog).getByLabelText('プロジェクト名') as HTMLInputElement).value).toBe(
      'visible row',
    );
    expect(
      (view.getByRole('combobox', { name: '実行メニュー' }) as HTMLSelectElement).disabled,
    ).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: '編集する' }));
    fireEvent.click(await view.findByRole('button', { name: 'キャンセル' }));
    await view.findByRole('button', { name: /2026.*A.*visible row/ });
    fireEvent.click(view.getByRole('button', { name: '新規登録' }));
    dialog = await view.findByRole('dialog', { name: edit.name });
    expect((within(dialog).getByLabelText('コード') as HTMLInputElement).value).toBe('');
    fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }));
    await view.findByRole('button', { name: /2026.*A.*visible row/ });
    const starts = requests.filter((request) => request.path.endsWith('/start'));
    expect(starts).toHaveLength(2);
    expect(starts[0]!.body?.parameters).toMatchObject({ TENANT: '2026', CODE: 'A' });
    expect(starts[1]!.body?.parameters).toEqual({});
    expect(
      requests.some(
        (request) =>
          request.path.endsWith('/execute') ||
          request.path.includes('/application') ||
          request.path.includes('/assets'),
      ),
    ).toBe(false);
    view.unmount();
    const live = await service.start(principal, id, client, edit.id, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: { TENANT: '2026', CODE: 'A' },
    });
    expect(live.status, live.error).toBe('waiting');
    const before = requests.filter((request) => request.path.endsWith('/start')).length;
    const recovered = render(<RuntimeApplicationRunner id={id} />);
    await recovered.findByRole('dialog', { name: edit.name });
    expect(requests.filter((request) => request.path.endsWith('/start'))).toHaveLength(before);
    const close = within(recovered.getByRole('dialog', { name: edit.name }))
      .getAllByRole('button', { name: '閉じる' })
      .at(-1)!;
    fireEvent.click(close);
    await recovered.findByRole('button', { name: /2026.*A.*visible row/ });
    recovered.unmount();
  } finally {
    await act(async () => {
      cleanup();
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
    dom.window.close();
  }
}, 30000);

test('a directly granted XF300 picks its key through the runtime endpoint and recovers only its retained run', async () => {
  const dom = installDom();
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-header-picker-ui-'));
  const store = new ProjectStore(root);
  try {
    const definition = headerDetailFixture('RuntimeHeaderPicker');
    const document = definition.documents[0]!;
    const header = document.functions[1]!,
      edit = document.functions[2]!;
    document.menus = [{ id: 'MAIN', name: 'Granted', functions: [header.id] }];
    const id = store.create({ name: 'Runtime header' }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    store.writeApplicationRecord(id, edit.id, 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'visible row' },
    });
    new ProjectUsers(root).create(
      id,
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
      await createStrongCredential('correct password'),
    );
    const sessions = new RuntimeSessions(store);
    store.registerAuthenticatedIdentity((key) => {
      const identity = sessions.identityBySessionKey(key);
      return identity && { role: 'runtime', ...identity };
    });
    const token = (await sessions.login(id, 'alice', 'correct password'))!;
    const principal = sessions.resolve(token)!;
    const client = `xtea-auth:${principal.sessionKey}:xtea-tab:${randomUUID()}:${randomUUID()}`;
    const authority = new FunctionAuthority({
      identity: (key) => sessions.authorizationBySessionKey(key),
      applied: (project) => store.authorizationDefinition(project),
      prepare: (project, user, grant) => store.authorizationPreparation(project, user, grant),
      run: (project, run, tab) => store.authorizationRun(project, run, tab),
    });
    store.registerExecutionFrameObserver((context) =>
      authority.observeFrames(principal, context.project, context.client, context.executionId),
    );
    const service = new RuntimePresentationService(store, authority);
    const requests: {
      path: string;
      method: string;
      body?: Record<string, unknown>;
    }[] = [];
    fetcher.mockImplementation(async (input, init) => {
      const path = input instanceof Request ? input.url : String(input);
      const url = new URL(path, 'http://localhost/');
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      const body = init?.body
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : undefined;
      requests.push({ path: url.pathname, method, body });
      if (url.pathname.endsWith('/execute/presentation'))
        return Response.json(service.view(principal, id, client));
      if (url.pathname.endsWith('/' + header.id + '/picker') && method === 'GET')
        return Response.json(
          service.picker(
            principal,
            id,
            client,
            header.id,
            executeQuerySchema.parse(Object.fromEntries(url.searchParams)),
          ),
        );
      if (url.pathname.endsWith('/' + header.id + '/start') && method === 'POST')
        return Response.json(
          await service.start(principal, id, client, header.id, startExecutionSchema.parse(body)),
        );
      const reply = /\/runs\/([^/]+)\/reply$/.exec(url.pathname);
      if (reply && method === 'POST')
        return Response.json(
          await service.reply(principal, id, client, reply[1]!, executionReplySchema.parse(body)),
        );
      const run = /\/runs\/([^/]+)$/.exec(url.pathname);
      if (run && method === 'GET')
        return Response.json((await service.retained(principal, id, client, run[1]!)).execution);
      if (run && method === 'DELETE')
        return Response.json(await service.cancel(principal, id, client, run[1]!));
      throw Error('unexpected request ' + method + ' ' + path);
    });
    const listRead = vi.spyOn(store, 'applicationList');
    const pickerRead = vi.spyOn(store, 'applicationPicker');
    const view = render(<RuntimeApplicationRunner id={id} />);
    fireEvent.click(await view.findByRole('button', { name: new RegExp(header.name) }));
    const offer = await view.findByRole('button', { name: /2026.*A.*visible row/ });
    expect(pickerRead).toHaveBeenCalled();
    expect(listRead).not.toHaveBeenCalled();
    expect(requests.some((request) => request.path.endsWith('/start'))).toBe(false);
    expect(
      (view.getByRole('combobox', { name: '実行メニュー' }) as HTMLSelectElement).disabled,
    ).toBe(false);
    fireEvent.click(offer);
    const dialog = await view.findByRole('dialog', { name: header.name });
    const start = requests.find((request) => request.path.endsWith('/start'))!;
    expect(start.body?.parameters).toMatchObject({ TENANT: '2026', CODE: 'A' });
    expect(
      (view.getByRole('button', { name: 'セッションを終了' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: '閉じて戻る' }));
    await view.findByRole('button', { name: /2026.*A.*visible row/ });
    await waitFor(() =>
      expect(
        (view.getByRole('combobox', { name: '実行メニュー' }) as HTMLSelectElement).disabled,
      ).toBe(false),
    );
    expect(
      requests.some(
        (request) =>
          request.path.endsWith('/execute') ||
          request.path.includes('/application') ||
          request.path.includes('/assets'),
      ),
    ).toBe(false);
    view.unmount();
    const live = await service.start(principal, id, client, header.id, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: { TENANT: '2026', CODE: 'A' },
    });
    expect(live.status, live.error).toBe('waiting');
    const before = requests.filter((request) => request.path.endsWith('/start')).length;
    const recovered = render(<RuntimeApplicationRunner id={id} />);
    await recovered.findByRole('dialog', { name: header.name });
    expect(requests.filter((request) => request.path.endsWith('/start'))).toHaveLength(before);
    expect(
      requests.some(
        (request) => request.path.endsWith('/runs/' + live.id) && request.method === 'GET',
      ),
    ).toBe(true);
    fireEvent.click(
      within(recovered.getByRole('dialog', { name: header.name })).getByRole('button', {
        name: '閉じて戻る',
      }),
    );
    await recovered.findByRole('button', { name: /2026.*A.*visible row/ });
    recovered.unmount();
  } finally {
    await act(async () => {
      cleanup();
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
    dom.window.close();
  }
}, 30000);
