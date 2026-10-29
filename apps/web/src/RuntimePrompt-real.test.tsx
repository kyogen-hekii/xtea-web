// @vitest-environment node
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { newFunction } from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { retainedPromptFixture } from '../../../tests/fixtures/prompt-exchange';
import { FunctionAuthority } from '../../server/src/function-authorization';
import { createStrongCredential } from '../../server/src/owner-credentials';
import { ProjectUsers } from '../../server/src/project-users';
import { RuntimeSessions } from '../../server/src/runtime-auth';
import { RuntimePresentationService } from '../../server/src/runtime-presentation-service';
import { RuntimeApplicationRunner } from './RuntimeApplicationRunner';
import { runtimeFetch } from './runtime-fetch';

vi.mock('./runtime-fetch', () => ({
  runtimeFetch: vi.fn(),
  lostRuntime: vi.fn().mockResolvedValue(false),
}));
const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new (html: string, options: { url: string }) => { window: Window & typeof globalThis };
};
const fetcher = vi.mocked(runtimeFetch);
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test.each(['aggregate', 'filter'] as const)(
  'runtime retained %s prompt launches only through the real owning frame with a scoped refresh',
  async (kind) => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: 'http://localhost/',
    });
    for (const key of [
      'window',
      'document',
      'navigator',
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
