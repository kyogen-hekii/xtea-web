// @vitest-environment node
import { useState } from 'react';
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
import { aggregateAdditionSchema, newFunction, startExecutionSchema } from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { FunctionAuthority } from '../../server/src/function-authorization';
import { createStrongCredential } from '../../server/src/owner-credentials';
import { ProjectUsers } from '../../server/src/project-users';
import { RuntimeSessions } from '../../server/src/runtime-auth';
import { RuntimePresentationService } from '../../server/src/runtime-presentation-service';
import { ExecutionStartGuardContext, useExecutionStartGuard } from './ExecutionReturnContext';
import { RuntimeApplicationRunner } from './RuntimeApplicationRunner';
import { lostRuntime, RuntimeRetirementBarrier, runtimeFetch } from './runtime-fetch';

// Real runtime work (QuickJS, SQLite) can exceed testing-library's 1 s wait under suite load.
configure({ asyncUtilTimeout: 15_000 });

vi.mock('./runtime-fetch', async (original) => ({
  ...(await original<typeof import('./runtime-fetch')>()),
  runtimeFetch: vi.fn(),
  lostRuntime: vi.fn().mockResolvedValue(false),
}));
const rmSync = runtimeRootRemover();
const fetcher = vi.mocked(runtimeFetch);
const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new (html: string, options: { url: string }) => { window: Window & typeof globalThis };
};
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.mocked(lostRuntime).mockReset().mockResolvedValue(false);
  vi.unstubAllGlobals();
});

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
  for (const name of [
    'window',
    'document',
    'navigator',
    'sessionStorage',
    'location',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLButtonElement',
    'HTMLAnchorElement',
    'HTMLSelectElement',
    'HTMLTextAreaElement',
    'HTMLDialogElement',
    'Element',
    'Node',
    'MouseEvent',
    'Event',
  ])
    vi.stubGlobal(
      name,
      name === 'window'
        ? dom.window
        : name === 'document'
          ? dom.window.document
          : dom.window[name as keyof typeof dom.window],
    );
  // These tests intentionally leave the restored dirty draft when selecting a
  // successor; model the user accepting the normal navigation confirmation.
  dom.window.confirm = () => true;
  dom.window.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  dom.window.HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  return dom;
}

async function fixture() {
  const dom = installDom();
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-detached-guard-'));
  const store = new ProjectStore(root);
  const f = rowAdditionFixture('DetachedGuard');
  f.child.scripts[0]!.text =
    "var input=session.getInputDialog();input.request('Detached child');instance.returnMap.put('RETURN_CODE','01');";
  const other = newFunction('DetachedGuard_Other', f.header, 'XF000');
  other.table = '';
  other.name = 'Other function';
  other.scripts = [
    {
      id: 'run',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: "var input=session.getInputDialog();input.request('Other wait');",
    },
  ];
  f.document.functions.push(other);
  f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.edit.id, other.id] }];
  const id = store.create({ name: 'Detached guard' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(
    id,
    f.header.id + '_CRUD',
    'create',
    {
      definitionRevision: 1,
      values: { ...f.key, TITLE: 'before' },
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
  const snapshot = service.aggregate(principal, id, client, f.edit.id, f.key);
  const draft = { header: { ...f.key, TITLE: 'staged' }, rows: [] };
  const first = await service.aggregateAddition(
    principal,
    id,
    client,
    f.edit.id,
    aggregateAdditionSchema.parse({
      action: 'call',
      button: 0,
      draft,
      key: f.key,
      revision: snapshot.revision,
    }),
  );
  await service.reply(principal, id, client, first.child!.id, {
    stepId: first.child!.pending!.stepId,
    cancel: false,
    values: {},
  });
  await service.aggregateAddition(
    principal,
    id,
    client,
    f.edit.id,
    aggregateAdditionSchema.parse({
      action: 'finish',
      executionId: first.child!.id,
      key: f.key,
      revision: snapshot.revision,
    }),
  );
  expect(service.view(principal, id, client).aggregateRestore).toEqual({
    functionId: f.edit.id,
    key: f.key,
  });
  return { dom, root, store, f, other, id, client, principal, service };
}

function Persistent({
  id,
  show = true,
  version = 1,
  timeout,
}: {
  id: string;
  show?: boolean;
  version?: number;
  timeout?: number;
}) {
  const guard = useExecutionStartGuard(true);
  const [barrier] = useState(() => (timeout ? new RuntimeRetirementBarrier(timeout) : undefined));
  return (
    <ExecutionStartGuardContext.Provider
      value={{ ...guard, retirement: barrier ?? guard.retirement }}
    >
      <output data-testid="phase">
        {guard.phase}
        {guard.detached ? ':detached' : ''}
      </output>
      {show && <RuntimeApplicationRunner key={version} id={id} />}
    </ExecutionStartGuardContext.Provider>
  );
}

test('a new detached child start immediately clears the empty-registry notice', async () => {
  const h = await fixture();
  let release!: (response: Response) => void;
  let seen!: () => void;
  const observed = new Promise<void>((resolve) => (seen = resolve));
  let calls = 0;
  sessionStorage.setItem(`xtea-detached-start:${h.id}:alice`, 'old marker');
  const scoped = Object.assign(
    vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (path.endsWith('/session-recovery/marker'))
        return Response.json({ marker: null, acknowledged: false });
      if (path.endsWith('/execute/presentation'))
        return Response.json(h.service.view(h.principal, h.id, h.client));
      if (path.includes('/field-options'))
        return Response.json(h.service.fieldOptions(h.principal, h.id, h.client, h.f.edit.id, ''));
      if (path.endsWith('/aggregate'))
        return Response.json(
          h.service.aggregate(
            h.principal,
            h.id,
            h.client,
            h.f.edit.id,
            body,
            new Headers(init?.headers).get('x-xtea-restore') === '1',
          ),
        );
      if (path.endsWith('/session-recovery/intent')) {
        seen();
        return new Promise<Response>((resolve) => (release = resolve));
      }
      if (path.endsWith('/aggregate/add')) calls++;
      throw Error('unexpected ' + path);
    }),
    { runtimeIdentity: { id: 'alice', project: h.id } },
  );
  function ScopedRunner() {
    const guard = useExecutionStartGuard(true);
    return (
      <ExecutionStartGuardContext.Provider value={{ ...guard, fetch: scoped }}>
        <RuntimeApplicationRunner id={h.id} />
      </ExecutionStartGuardContext.Provider>
    );
  }
  try {
    const view = render(<ScopedRunner />);
    const warning = '前の子処理の結果は不明です。保存済みデータを確認してから実行してください。';
    await view.findByText(warning);
    const call = (await view.findByRole('button', {
      name: '外部から行を追加',
    })) as HTMLButtonElement;
    await waitFor(() => expect(call.disabled).toBe(false));
    fireEvent.click(call);
    await observed; // The intent response has not arrived and no child was dispatched.
    expect(view.queryByText(warning)).toBeNull();
    expect(calls).toBe(0);
    await act(async () => release(Response.json({}, { status: 503 })));
    await view.findByText(/管理者がサーバーを再起動/);
    expect(view.queryByText(warning)).toBeNull();
    expect(calls).toBe(0);
    view.unmount();
  } finally {
    await act(async () => {
      cleanup();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
    h.dom.window.close();
  }
}, 30000);

test.each(['intent refusal', 'intent departure'] as const)(
  'detached %s cannot dispatch a child or create an unknown marker',
  async (mode) => {
    const h = await fixture();
    let release!: (response: Response) => void;
    let seen!: () => void;
    const observed = new Promise<void>((resolve) => (seen = resolve));
    let calls = 0;
    fetcher.mockImplementation(async (input, init) => {
      const path = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (path.endsWith('/execute/presentation'))
        return Response.json(h.service.view(h.principal, h.id, h.client));
      if (path.includes('/field-options'))
        return Response.json(h.service.fieldOptions(h.principal, h.id, h.client, h.f.edit.id, ''));
      if (path.endsWith('/aggregate'))
        return Response.json(
          h.service.aggregate(
            h.principal,
            h.id,
            h.client,
            h.f.edit.id,
            body,
            new Headers(init?.headers).get('x-xtea-restore') === '1',
          ),
        );
      if (path.endsWith('/session-recovery/intent')) {
        seen();
        if (mode === 'intent refusal')
          return Response.json({ error: 'unavailable' }, { status: 503 });
        return new Promise<Response>((resolve) => (release = resolve));
      }
      if (path.endsWith('/aggregate/add')) calls++;
      throw Error('unexpected ' + path);
    });
    try {
      const view = render(<Persistent id={h.id} timeout={40} />);
      const call = (await view.findByRole('button', {
        name: '外部から行を追加',
      })) as HTMLButtonElement;
      await waitFor(() => expect(call.disabled).toBe(false));
      fireEvent.click(call);
      await observed;
      if (mode === 'intent departure')
        view.rerender(<Persistent id={h.id} show={false} timeout={40} />);
      await waitFor(() => expect(view.getByTestId('phase').textContent).toBe('idle'));
      if (mode === 'intent departure')
        await act(async () =>
          release(
            Response.json({
              lifetime: 'A'.repeat(22),
              requestId: crypto.randomUUID(),
              functionId: h.f.edit.id,
              instance: crypto.randomUUID(),
              processId: 1,
              startedAt: Date.now(),
              attemptId: crypto.randomUUID(),
            }),
          ),
        );
      expect(calls).toBe(0);
      expect(sessionStorage.getItem('xtea-live-run:' + h.id)).toBeNull();
      expect(sessionStorage.getItem('xtea-detached-start:' + h.id)).toBeNull();
      view.unmount();
    } finally {
      await act(async () => {
        cleanup();
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
      await h.store.closeExecutions();
      rmSync(h.root, { recursive: true, force: true });
      h.dom.window.close();
    }
  },
  30000,
);

test.each(['switch', 'lost', 'malformed function', 'late departure', 'timeout departure'] as const)(
  'restored detached CALL_TO_ADD reserves the real runner through %s',
  async (mode) => {
    const h = await fixture();
    let release!: () => void;
    let observed!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (observed = resolve));
    const order: string[] = [];
    let calls = 0;
    let deletes = 0;
    let successors = 0;
    fetcher.mockImplementation(async (input, init) => {
      const path = String(input);
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (path.endsWith('/session-recovery/intent'))
        return Response.json({
          lifetime: 'A'.repeat(22),
          requestId: body.requestId,
          functionId: body.functionId,
          instance: crypto.randomUUID(),
          processId: 1,
          startedAt: Date.now(),
          attemptId: crypto.randomUUID(),
        });
      if (path.endsWith('/session-recovery/acknowledge'))
        return Response.json({ acknowledged: true, attemptId: body.attemptId });
      if (path.endsWith('/session-recovery/confirm'))
        return Response.json({
          confirmed: true,
          attemptId: body.attemptId,
          runId: body.runId,
        });
      if (path.endsWith('/execute/presentation'))
        return Response.json(h.service.view(h.principal, h.id, h.client));
      if (path.includes('/field-options'))
        return Response.json(h.service.fieldOptions(h.principal, h.id, h.client, h.f.edit.id, ''));
      if (path.endsWith('/aggregate') && method === 'POST')
        return Response.json(
          h.service.aggregate(
            h.principal,
            h.id,
            h.client,
            h.f.edit.id,
            body,
            new Headers(init?.headers).get('x-xtea-restore') === '1',
          ),
        );
      if (path.endsWith('/aggregate/add') && method === 'POST') {
        const parsed = aggregateAdditionSchema.parse(body);
        if (parsed.action === 'call') {
          calls++;
          order.push('call');
          const result = await h.service.aggregateAddition(
            h.principal,
            h.id,
            h.client,
            h.f.edit.id,
            parsed,
          );
          observed();
          await held;
          if (mode === 'lost') throw Error('lost child response');
          if (mode === 'malformed function')
            return Response.json({ ...result, child: { ...result.child, functionId: undefined } });
          return Response.json(result);
        }
        return Response.json(
          await h.service.aggregateAddition(h.principal, h.id, h.client, h.f.edit.id, parsed),
        );
      }
      const run = /\/runs\/([^/]+)$/.exec(path);
      if (run && method === 'GET')
        return Response.json(
          (await h.service.retained(h.principal, h.id, h.client, run[1]!)).execution,
        );
      if (run && method === 'DELETE') {
        deletes++;
        order.push('dispose');
        return Response.json(await h.service.cancel(h.principal, h.id, h.client, run[1]!));
      }
      if (path.endsWith('/' + h.other.id + '/start')) {
        successors++;
        order.push('successor');
        return Response.json(
          await h.service.start(
            h.principal,
            h.id,
            h.client,
            h.other.id,
            startExecutionSchema.parse(body),
          ),
        );
      }
      throw Error('unexpected ' + method + ' ' + path);
    });
    try {
      const timeout = mode === 'timeout departure' ? 40 : undefined;
      const view = render(<Persistent id={h.id} timeout={timeout} />);
      const call = (await view.findByRole('button', {
        name: '外部から行を追加',
      })) as HTMLButtonElement;
      await waitFor(() => expect(call.disabled).toBe(false));
      fireEvent.click(call);
      await waitFor(() => expect(calls).toBe(1));
      await started;
      const menu = view.getByRole('combobox', { name: '実行メニュー' }) as HTMLSelectElement;
      const session = view.getByRole('button', { name: 'セッションを終了' }) as HTMLButtonElement;
      const other = view.getByRole('button', { name: /Other function/ }) as HTMLButtonElement;
      expect(menu.disabled).toBe(true);
      expect(session.disabled).toBe(true);
      expect(other.disabled).toBe(true);
      expect(successors).toBe(0);
      if (mode === 'late departure' || mode === 'timeout departure')
        view.rerender(<Persistent id={h.id} show={false} timeout={timeout} />);
      if (mode === 'timeout departure') {
        await waitFor(() =>
          expect(view.getByTestId('phase').textContent).toBe('uncertain:detached'),
        );
        await act(async () => release());
        view.rerender(<Persistent id={h.id} version={2} timeout={timeout} />);
        await view.findByRole('button', { name: '保存状況を確認して新規実行を許可' });
        expect(deletes).toBe(0);
        expect(successors).toBe(0);
      } else await act(async () => release());
      if (mode === 'timeout departure') {
        expect(calls).toBe(1);
      } else if (mode === 'lost' || mode === 'malformed function') {
        const acknowledgement = await view.findByRole('button', {
          name: '保存状況を確認して新規実行を許可',
        });
        expect(sessionStorage.getItem('xtea-live-run:' + h.id)).toMatch(/^pending:/);
        expect(other.disabled).toBe(true);
        fireEvent.click(acknowledgement);
        await waitFor(() => expect(other.disabled).toBe(false));
        fireEvent.click(other);
        await view.findByText(
          '前の子処理の起動結果を確認できません。画面を再読み込みし「前のセッションを確認」を押してください。',
        );
        expect(calls).toBe(1);
        expect(successors).toBe(0);
      } else if (mode === 'late departure') {
        await waitFor(() => expect(deletes).toBe(1));
        expect(successors).toBe(0);
        view.rerender(<Persistent id={h.id} version={2} />);
        fireEvent.click(await view.findByRole('button', { name: /Other function/ }));
        await waitFor(() => expect(successors).toBe(1));
        expect(order).toEqual(['call', 'dispose', 'successor']);
      } else {
        const child = await view.findByRole('dialog', { name: 'Detached child' });
        fireEvent.click(within(child).getByRole('button', { name: '処理を終了して機能を選択' }));
        fireEvent.click(view.getByRole('button', { name: /Other function/ }));
        await waitFor(() => expect(successors).toBe(1));
        expect(deletes).toBe(1);
        expect(order).toEqual(['call', 'dispose', 'successor']);
      }
      expect(calls).toBe(1);
      view.unmount();
    } finally {
      release();
      await act(async () => {
        cleanup();
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
      await h.store.closeExecutions();
      rmSync(h.root, { recursive: true, force: true });
      h.dom.window.close();
    }
  },
  30000,
);
