// @vitest-environment node
import { createRequire } from 'node:module';
import { act, cleanup, configure, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { aggregateAdditionSchema } from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { FunctionAuthority } from '../../server/src/function-authorization';
import { createStrongCredential } from '../../server/src/owner-credentials';
import { ProjectUsers } from '../../server/src/project-users';
import { RuntimeSessions } from '../../server/src/runtime-auth';
import { RuntimePresentationService } from '../../server/src/runtime-presentation-service';
import { RuntimeApplicationRunner } from './RuntimeApplicationRunner';
import { lostRuntime, runtimeFetch } from './runtime-fetch';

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
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test.each([
  { finishApplied: false, uncertain: false },
  { finishApplied: true, uncertain: false },
  { finishApplied: false, uncertain: true },
])(
  'real terminal-child projection reloads the parent draft without replay (%o)',
  async ({ finishApplied, uncertain }) => {
    mkdirSync(resolve('.scratch'), { recursive: true });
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
      'HTMLAnchorElement',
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
    const root = mkdtempSync(join(resolve('.scratch'), 's12-restore-ui-'));
    const store = new ProjectStore(root);
    const f = rowAdditionFixture('RestoreReal');
    f.document.menus = [{ id: 'MAIN', name: 'Granted', functions: [f.edit.id, f.child.id] }];
    f.edit.fields.find((field) => field.source === f.header.id + '.TITLE')!.options =
      `PROMPT_CALL(${f.child.id})`;
    f.child.scripts[0]!.text =
      "var d=session.getInputDialog();d.addField('Answer','KANJI');d.request('Child');instance.returnMap.put('RETURN_CODE','01');";
    try {
      const id = store.create({ name: 'Restore test' }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      store.writeApplicationRecord(
        id,
        f.header.id + '_CRUD',
        'create',
        { definitionRevision: 1, values: { ...f.key, TITLE: 'before' } },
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
      expect(token, 'runtime login').toBeTruthy();
      const principal = sessions.resolve(token)!;
      expect(principal, 'runtime session resolution').toBeTruthy();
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
      const draft = { header: { ...f.key, TITLE: 'draft retained after reload' }, rows: [] };
      const addition = await service.aggregateAddition(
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
      const child = addition.child!;
      expect(child.status).toBe('waiting');
      await service.reply(principal, id, client, child.id, {
        stepId: child.pending!.stepId,
        cancel: false,
        values: {},
      });
      if (finishApplied)
        await service.aggregateAddition(
          principal,
          id,
          client,
          f.edit.id,
          aggregateAdditionSchema.parse({
            action: 'finish',
            executionId: child.id,
            key: f.key,
            revision: snapshot.revision,
          }),
        );
      const projected = service.view(principal, id, client);
      expect(projected.execution).toBeUndefined();
      expect(projected.aggregateRestore).toEqual({ functionId: f.edit.id, key: f.key });
      expect(projected.functions).toContainEqual(
        expect.objectContaining({ id: f.child.id, access: 'direct' }),
      );
      let finishRequests = 0;
      let rawOwnerReads = 0;
      let restoredRequests = 0;
      fetcher.mockImplementation(async (input, init) => {
        const path = input instanceof Request ? input.url : String(input);
        const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
        if (path.endsWith('/execute/presentation'))
          return Response.json(service.view(principal, id, client));
        if (path.includes('/field-options'))
          return Response.json(service.fieldOptions(principal, id, client, f.edit.id, ''));
        if (path.endsWith('/aggregate') && method === 'POST') {
          const body = JSON.parse(String(init?.body));
          const restore = new Headers(init?.headers).get('x-xtea-restore') === '1';
          if (restore) restoredRequests++;
          return Response.json(service.aggregate(principal, id, client, f.edit.id, body, restore));
        }
        if (path.endsWith('/aggregate/add')) {
          finishRequests++;
          throw Error('unexpected finish');
        }
        if (path.endsWith('/execute')) {
          rawOwnerReads++;
          return Response.json({ error: 'owner only' }, { status: 403 });
        }
        throw Error('unexpected request ' + method + ' ' + path);
      });
      if (uncertain) vi.mocked(lostRuntime).mockResolvedValueOnce(true);
      const view = render(<RuntimeApplicationRunner id={id} />);
      if (uncertain) {
        const acknowledgement = await view.findByRole('button', {
          name: '保存状況を確認して新規実行を許可',
        });
        expect(lostRuntime).toHaveBeenCalledWith(id, false, runtimeFetch);
        expect(
          (view.getByRole('combobox', { name: '実行メニュー' }) as HTMLSelectElement).disabled,
        ).toBe(true);
        fireEvent.click(acknowledgement);
      }
      if (!finishApplied) await view.findByRole('button', { name: '子処理の結果を再確認' });
      await waitFor(() =>
        expect((view.getByLabelText('見出し名') as HTMLInputElement).value).toBe(
          'draft retained after reload',
        ),
      );
      expect(view.queryByRole('button', { name: '子処理の結果を反映' })).toBeNull();
      if (!finishApplied) {
        fireEvent.click(view.getByRole('button', { name: '子処理の結果を再確認' }));
        await view.findByRole('button', { name: '子処理の結果を反映' });
        expect(finishRequests).toBe(0);
      }
      const prompt = view.getByRole('button', {
        name: '見出し名を検索して選択',
      }) as HTMLButtonElement;
      // A consumed parent now has a frame-bound prompt path. An unconsumed
      // terminal child still disables the whole editor until explicit finish.
      expect(prompt.matches(':disabled')).toBe(!finishApplied);
      expect(prompt.title).not.toContain('復元した一括編集');
      expect(rawOwnerReads).toBe(0);
      expect(finishRequests).toBe(0);
      expect(restoredRequests).toBe(finishApplied ? 1 : 2);
      expect(
        service.aggregate(principal, id, client, f.edit.id, f.key, true).rowAddition?.child?.id,
      ).toBe(finishApplied ? undefined : child.id);
      view.unmount();
    } finally {
      await act(async () => {
        cleanup();
        // Runtime guard cleanup uses a deferred timer; drain that timer before
        // disposing this test's manually installed DOM.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
      dom.window.close();
    }
  },
  30000,
);
