import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { physicalTable, quoteIdentifier } from '../../../packages/storage/src/application-store';
import { expect, test, vi } from 'vitest';
import * as credentials from './owner-credentials';
import {
  aggregateAdditionSchema,
  type AggregateAdditionInput,
  type AggregateAdditionDraft,
} from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { AggregateRowAddition } from '../../../packages/storage/src/application-row-addition';
import { ScriptExecution } from '../../../packages/storage/src/application-execution';
import { runtimeRestoredPromptFixture } from '../../../tests/fixtures/runtime-restored-prompts';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { FunctionAuthority } from './function-authorization';
import { createStrongCredential, setupOwner, recoverOwner } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { RuntimeSessions } from './runtime-auth';
import { RuntimePresentationService } from './runtime-presentation-service';

const rmSync = runtimeRootRemover();
async function fixture(imported: boolean, references = false) {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-restored-prompts-'));
  await setupOwner(root, 'owner', 'owner password');
  const store = new ProjectStore(root);
  const f = runtimeRestoredPromptFixture(imported, references);
  const id = store.create({ name: 'Restored runtime prompts' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  for (const [functionId, values] of [
    [f.header.id + '_CRUD', { ...f.key, TITLE: 'before' }],
    [
      f.detail.id + '_CRUD',
      { ...f.key, SKU: 'A', EDITION: '1', LABEL: 'row before', COST: '2.00' },
    ],
    ['CheckpointEdit', { ID: '1', COUNT: '0' }],
  ] as const)
    store.writeApplicationRecord(
      id,
      functionId,
      'create',
      { definitionRevision: 1, values },
      'owner',
    );
  if (references)
    store.writeApplicationRecord(
      id,
      f.dictionary.id + '_CRUD',
      'create',
      { definitionRevision: 1, values: { STATE: 'A', DESCRIPTION: 'reference before' } },
      'owner',
    );
  const users = new ProjectUsers(root);
  for (const name of ['alice', 'bob'])
    users.create(
      id,
      {
        id: name,
        name,
        employeeNumber: '',
        email: '',
        enabled: true,
        validFrom: '2020-01-01T00:00:00.000Z',
        validUntil: null,
        menuGrant: 'MAIN',
      },
      await createStrongCredential('correct password'),
    );
  let clock = Date.now();
  const sessions = new RuntimeSessions(store, () => clock);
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
  const observeFrames = (
    context: Parameters<Parameters<ProjectStore['registerExecutionFrameObserver']>[0]>[0],
  ) => {
    const key = /^xtea-auth:([0-9a-f]{64}):/.exec(context.client)?.[1];
    const current = key ? sessions.authorizationBySessionKey(key)?.principal : undefined;
    return current
      ? authority.observeFrames(current, context.project, context.client, context.executionId)
      : undefined;
  };
  store.registerExecutionFrameObserver(observeFrames);
  const service = new RuntimePresentationService(store, authority);
  const snapshot = service.aggregate(principal, id, client, f.edit.id, f.key);
  const draft: AggregateAdditionDraft = {
    header: { ...f.key, TITLE: 'draft header' },
    rows: snapshot.rows.map((row) => ({
      operation: 'update',
      key: row.key,
      revision: row.revision,
      values: { LABEL: 'draft row' },
    })),
  };
  const send = (
    input: Omit<AggregateAdditionInput, 'key' | 'revision'> | Record<string, unknown>,
  ) =>
    service.aggregateAddition(
      principal,
      id,
      client,
      f.edit.id,
      aggregateAdditionSchema.parse({ ...input, key: f.key, revision: snapshot.revision }),
    );
  const count = () => {
    const db = new DatabaseSync(join(root, id, 'data.sqlite3'), { readOnly: true });
    try {
      return String(
        db
          .prepare(
            `SELECT COUNT FROM ${quoteIdentifier(physicalTable(db, f.document.id, f.counter.id))} WHERE ID=1`,
          )
          .get()!.COUNT,
      );
    } finally {
      db.close();
    }
  };
  const close = async () => {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  };
  return {
    root,
    store,
    f,
    id,
    users,
    sessions,
    token,
    principal,
    client,
    service,
    observeFrames,
    snapshot,
    draft,
    send,
    count,
    advance: () => {
      clock += 13 * 60 * 60_000;
    },
    close,
  };
}

for (const imported of [false, true]) {
  test.each(['header', 'detail', 'filter'] as const)(
    `C6 restored %s prompt maps through its real owning frame (${imported ? 'imported' : 'Web'})`,
    async (kind) => {
      const h = await fixture(imported);
      try {
        const { f, id, client, principal, service, snapshot, draft } = h;
        if (imported) expect(f.edit.sourceNodeId).toBeTruthy();
        // Establish the same terminal detached-child restore path as the browser.
        const first = (await h.send({ action: 'call', button: 0, draft })).child!;
        await service.reply(principal, id, client, first.id, {
          stepId: first.pending!.stepId,
          cancel: false,
          values: {},
        });
        await h.send({ action: 'finish', executionId: first.id });
        expect(service.view(principal, id, client).aggregateRestore).toEqual({
          functionId: f.edit.id,
          key: f.key,
        });
        const restored = service.aggregate(principal, id, client, f.edit.id, f.key, true);
        expect(restored.frameId).toBe(snapshot.frameId);
        expect(h.count()).toBe('0');
        const offered = kind === 'filter' ? await h.send({ action: 'list', draft }) : undefined;
        const input = {
          action: 'prompt',
          frameId: restored.frameId,
          draft,
          source:
            kind === 'header'
              ? f.header.id + '.TITLE'
              : kind === 'detail'
                ? f.detail.id + '.LABEL'
                : f.source.id + '.NAME',
          ...(kind === 'detail' ? { row: 0 } : {}),
          ...(kind === 'filter'
            ? { filter: { offerId: offered!.offerId, values: { '0': 'filter draft', '1': 'Y' } } }
            : {}),
        };
        await expect(h.send({ ...input, frameId: randomUUID() })).rejects.toThrow('読み直して');
        if (kind === 'filter') {
          await expect(
            h.send({ ...input, filter: { offerId: randomUUID(), values: {} } }),
          ).rejects.toThrow();
          await expect(
            h.send({
              ...input,
              filter: {
                offerId: offered!.offerId,
                values: { '0': 'draft', '1': 'forged locked value' },
              },
            }),
          ).rejects.toThrow();
        }
        await expect(
          service.start(principal, id, client, f.child.id, {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: {},
          }),
        ).rejects.toThrow();
        const invoked = await h.send(input);
        const child = invoked.child!;
        expect(child.status, child.error).toBe('waiting');
        expect(child.pending?.dialog.kind).toBe('input');
        expect(
          child.pending?.dialog.fields.find((field) => field.caption === 'Chosen')?.value,
        ).toBe(
          kind === 'header' ? 'draft header' : kind === 'detail' ? 'draft row' : 'filter draft',
        );
        if (kind === 'detail') expect(child.pending?.dialog.message).toBe('Header draft header');
        expect(h.count()).toBe('1');
        // Reload is read-only: the same real pending child/frame, no script replay.
        expect(service.view(principal, id, client).execution?.id).toBe(child.id);
        expect(
          service.aggregate(principal, id, client, f.edit.id, f.key, true).rowAddition?.child?.id,
        ).toBe(child.id);
        expect(h.count()).toBe('1');
        const reply = {
          stepId: child.pending!.stepId,
          cancel: false,
          values: { '0': 'selected result' },
        };
        const done = await service.reply(principal, id, client, child.id, reply);
        expect(done.status).toBe('completed');
        await service.reply(principal, id, client, child.id, reply); // idempotent reply, not another call
        const finished = await h.send({ action: 'finish', executionId: child.id });
        if (kind === 'header') expect(finished.draft?.header.TITLE).toBe('selected result');
        if (kind === 'detail') {
          expect(finished.draft?.rows[0]?.values.LABEL).toBe('selected result');
          expect(finished.draft?.rows[0]?.values.COST).toBe('0');
          expect(finished.draft?.rows[0]?.key).toEqual(snapshot.rows[0]!.key);
        }
        if (kind === 'filter')
          expect(finished.filterDraft).toEqual({ '0': 'selected result', '1': 'Y' });
        await expect(h.send({ action: 'finish', executionId: child.id })).rejects.toThrow();
        expect(h.count()).toBe('1');
        expect(
          h.store.applicationRecord(id, f.header.id + '_CRUD', f.key, 'owner').values[
            f.header.id + '.TITLE'
          ],
        ).toBe('before');
        const routed = (await h.send(input)).child!;
        await service.reply(principal, id, client, routed.id, {
          stepId: routed.pending!.stepId,
          cancel: false,
          values: { '0': 'MENU' },
        });
        expect((await h.send({ action: 'finish', executionId: routed.id })).returnTo).toBe('MENU');
        expect(service.view(principal, id, client).aggregateRestore).toBeUndefined();
        expect(h.count()).toBe('2'); // route before malformed GET; parent retired
      } finally {
        await h.close();
      }
    },
  );
}

test('C6 retained candidate-filter prompts keep their owning common stack and restore mapped filters', async () => {
  const h = await fixture(false);
  try {
    let state = await h.service.start(h.principal, h.id, h.client, h.f.edit.id, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: h.f.key,
    });
    const reply = async (operation: Record<string, unknown>) => {
      expect(state.pending?.dialog.kind).toBe('aggregate');
      const dialog = state.pending!.dialog;
      if (dialog.kind !== 'aggregate') throw Error('Expected aggregate');
      state = await h.service.reply(h.principal, h.id, h.client, state.id, {
        stepId: state.pending!.stepId,
        action: 'aggregateAddition',
        cancel: false,
        values: {},
        aggregateAddition: aggregateAdditionSchema.parse({
          ...operation,
          key: h.f.key,
          revision: dialog.snapshot.revision,
        }),
      });
    };
    await reply({ action: 'list', draft: h.draft });
    const dialog = state.pending!.dialog;
    if (dialog.kind !== 'aggregate') throw Error('Expected aggregate');
    await reply({
      action: 'prompt',
      source: h.f.source.id + '.NAME',
      draft: h.draft,
      filter: {
        offerId: dialog.snapshot.rowAddition!.offerId,
        values: { '0': 'retained filter draft', '1': 'Y' },
      },
    });
    expect(state.pending?.dialog.kind).toBe('input');
    expect(h.service.view(h.principal, h.id, h.client).functions).toContainEqual(
      expect.objectContaining({ id: h.f.child.id, access: 'child' }),
    );
    state = await h.service.reply(h.principal, h.id, h.client, state.id, {
      stepId: state.pending!.stepId,
      cancel: false,
      values: { '0': 'retained filter result' },
    });
    const restored = (await h.service.retained(h.principal, h.id, h.client, state.id)).execution
      .pending!.dialog;
    expect(restored.kind).toBe('aggregate');
    if (restored.kind === 'aggregate')
      expect(restored.snapshot.rowAddition!.filterDraft).toEqual({
        '0': 'retained filter result',
        '1': 'Y',
      });
    expect(h.count()).toBe('1');
  } finally {
    await h.close();
  }
});

for (const imported of [false, true])
  test.each(['header', 'detail', 'create', 'filter'] as const)(
    `RV-S12-1103A-02 %s reference GET and next PUT agree without reread (${imported ? 'imported' : 'Web'})`,
    async (kind) => {
      const h = await fixture(imported, true);
      try {
        const draft = structuredClone(h.draft);
        const rowId = randomUUID();
        if (kind === 'create') {
          const values = {
            ...h.f.key,
            SKU: 'NEW',
            EDITION: '2',
            LABEL: 'created draft',
            COST: '3',
          };
          h.service.aggregatePreview(h.principal, h.id, h.client, h.f.edit.id, {
            key: h.f.key,
            revision: h.snapshot.revision,
            rowId,
            version: 1,
            values,
            header: draft.header,
            offerRevision: h.snapshot.offerRevision,
            rows: draft.rows,
          });
          draft.rows.push({ operation: 'create', rowId, values });
        }
        const list = kind === 'filter' ? await h.send({ action: 'list', draft }) : undefined;
        const operation = {
          action: 'prompt',
          frameId: h.snapshot.frameId,
          draft,
          source:
            kind === 'header'
              ? h.f.header.id + '.TITLE'
              : kind === 'filter'
                ? h.f.source.id + '.NAME'
                : h.f.detail.id + '.LABEL',
          ...(kind === 'detail' || kind === 'create' ? { row: kind === 'create' ? 1 : 0 } : {}),
          ...(kind === 'filter'
            ? {
                filter: {
                  offerId: list!.offerId,
                  values: { '0': 'filter draft', '1': 'Y', '2': 'filter reference before' },
                },
              }
            : {}),
        };
        const child = (await h.send(operation)).child!;
        expect(child.status, child.error).toBe('waiting');
        expect(child.pending!.dialog.message).toContain(
          kind === 'filter' ? 'Ref filter reference before' : 'Ref reference before',
        );
        await h.service.reply(h.principal, h.id, h.client, child.id, {
          stepId: child.pending!.stepId,
          cancel: false,
          values: { '0': 'selected' },
        });
        // Model a human/child wait without elapsed sleeps. Binding must get a
        // fresh normal VM turn budget, not its deadline from before that wait.
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
        let result!: Awaited<ReturnType<typeof h.send>>;
        try {
          result = await h.send({ action: 'finish', executionId: child.id });
        } finally {
          clock.mockRestore();
        }
        if (kind === 'header')
          expect(result.headerOffer!.values['headref.DESCRIPTION']).toBe('selected reference');
        if (kind === 'detail')
          expect(result.detailOffers![0]!.values['rowref.DESCRIPTION']).toBe('selected reference');
        if (kind === 'create')
          expect(result.previews![rowId]!.values['rowref.DESCRIPTION']).toBe('selected reference');
        if (kind === 'filter') expect(result.filterDraft!['2']).toBe('selected reference');
        expect(JSON.stringify(result.draft)).not.toContain('rowref.DESCRIPTION'); // not a writable key
        const next = (
          await h.send({
            ...operation,
            draft: result.draft,
            ...(kind === 'filter'
              ? { filter: { offerId: list!.offerId, values: result.filterDraft } }
              : {}),
          })
        ).child!;
        expect(next.pending!.dialog.message).toContain('Ref selected reference');
        await h.service.reply(h.principal, h.id, h.client, next.id, {
          stepId: next.pending!.stepId,
          cancel: true,
          values: {},
        });
        const cancelled = await h.send({ action: 'finish', executionId: next.id });
        if (kind === 'detail')
          expect(cancelled.detailOffers![0]!.values['rowref.DESCRIPTION']).toBe(
            'selected reference',
          );
        if (kind === 'create')
          expect(cancelled.previews![rowId]!.values['rowref.DESCRIPTION']).toBe(
            'selected reference',
          );
      } finally {
        await h.close();
      }
    },
  );

test.each(['header', 'detail', 'filter'] as const)(
  'RV-S12-1103A-01 logout after real %s prompt preparation releases the reservation without dispatch',
  async (kind) => {
    const h = await fixture(false);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let observed!: () => void;
    const prepared = new Promise<void>((resolve) => {
      observed = resolve;
    });
    const original = AggregateRowAddition.prototype.preparePrompt;
    const prepare = vi
      .spyOn(AggregateRowAddition.prototype, 'preparePrompt')
      .mockImplementation(async function (this: AggregateRowAddition, input) {
        const call = await original.call(this, input);
        observed();
        await held;
        return call;
      });
    const start = vi.spyOn(ScriptExecution.prototype, 'start');
    let pending: Promise<unknown> | undefined;
    try {
      const offered =
        kind === 'filter' ? await h.send({ action: 'list', draft: h.draft }) : undefined;
      const operation = {
        action: 'prompt',
        frameId: h.snapshot.frameId,
        draft: h.draft,
        source:
          kind === 'header'
            ? h.f.header.id + '.TITLE'
            : kind === 'detail'
              ? h.f.detail.id + '.LABEL'
              : h.f.source.id + '.NAME',
        ...(kind === 'detail' ? { row: 0 } : {}),
        ...(kind === 'filter'
          ? { filter: { offerId: offered!.offerId, values: { '0': 'held filter', '1': 'Y' } } }
          : {}),
      };
      pending = h.send(operation);
      await prepared;
      h.sessions.logout(h.token);
      await h.sessions.waitForRevocations(); // real parent DB/frame disposal precedes release
      expect(h.count()).toBe('0');
      expect(start).not.toHaveBeenCalled();
      release();
      await expect(pending).rejects.toThrow();
      expect(start).not.toHaveBeenCalled();
      expect(h.count()).toBe('0');
      prepare.mockRestore();
      const principal = h.sessions.resolve(
        (await h.sessions.login(h.id, 'alice', 'correct password'))!,
      )!;
      const client = `xtea-auth:${principal.sessionKey}:xtea-tab:${randomUUID()}:${randomUUID()}`;
      const fresh = h.service.aggregate(principal, h.id, client, h.f.edit.id, h.f.key);
      const next = await h.service.aggregateAddition(
        principal,
        h.id,
        client,
        h.f.edit.id,
        aggregateAdditionSchema.parse({
          action: 'prompt',
          source: h.f.header.id + '.TITLE',
          frameId: fresh.frameId,
          draft: h.draft,
          key: h.f.key,
          revision: fresh.revision,
        }),
      );
      expect(next.child?.status, next.child?.error).toBe('waiting');
      expect(h.count()).toBe('1'); // a fresh principal can actually dispatch again
    } finally {
      release();
      await pending?.catch(() => undefined);
      prepare.mockRestore();
      start.mockRestore();
      await h.close();
    }
  },
);

test.each(['observer', 'start'] as const)(
  'RV-S12-1103A-01 %s setup failure releases the reservation and unstarted child',
  async (fault) => {
    const h = await fixture(false);
    const start = vi.spyOn(ScriptExecution.prototype, 'start');
    let removeFault: (() => unknown) | undefined;
    try {
      if (fault === 'observer')
        removeFault = h.store.registerExecutionFrameObserver(() => {
          throw Error('observer setup fault');
        });
      else
        start.mockImplementationOnce(() => {
          throw Error('execution start fault');
        });
      await expect(
        h.send({
          action: 'prompt',
          frameId: h.snapshot.frameId,
          draft: h.draft,
          source: h.f.header.id + '.TITLE',
        }),
      ).rejects.toThrow(/fault/);
      expect(h.count()).toBe('0');
      removeFault?.();
      const fresh = h.service.aggregate(h.principal, h.id, h.client, h.f.edit.id, h.f.key);
      const next = await h.send({
        action: 'prompt',
        frameId: fresh.frameId,
        draft: h.draft,
        source: h.f.header.id + '.TITLE',
      });
      expect(next.child?.status, next.child?.error).toBe('waiting');
      expect(h.count()).toBe('1');
    } finally {
      removeFault?.();
      start.mockRestore();
      await h.close();
    }
  },
);

test.each([false, true])(
  'FR2 runtime refused-write restoration preserves its prompt selector, without publishing owner frame IDs (imported=%s)',
  async (imported) => {
    const h = await fixture(imported);
    try {
      expect(h.snapshot.frameId).toBeTruthy();
      const ownerView = h.store.applicationAggregate(h.id, h.f.edit.id, h.f.key, 'owner');
      expect(ownerView).not.toHaveProperty('frameId');
      expect(() =>
        h.service.aggregateWrite(
          h.principal,
          h.id,
          h.client,
          h.f.edit.id,
          {
            definitionRevision: 1,
            revision: h.snapshot.revision,
            key: h.f.key,
            header: {},
            rows: [],
          },
          false,
        ),
      ).toThrow('不足');
      const retained = h.service.aggregate(h.principal, h.id, h.client, h.f.edit.id, h.f.key, true);
      expect(retained).toEqual(h.snapshot);
      expect(retained.frameId).toBe(h.snapshot.frameId);
      const child = (
        await h.send({
          action: 'prompt',
          source: h.f.header.id + '.TITLE',
          frameId: h.snapshot.frameId,
          draft: h.draft,
        })
      ).child!;
      expect(child.status, child.error).toBe('waiting');
      expect(h.count()).toBe('1');
    } finally {
      await h.close();
    }
  },
);

test('C6 foreign/stale/revoked frames cannot start prompt scripts', async () => {
  const h = await fixture(false);
  try {
    const { f, snapshot, draft, principal, client, service, id } = h;
    const input = aggregateAdditionSchema.parse({
      action: 'prompt',
      source: f.header.id + '.TITLE',
      frameId: snapshot.frameId,
      draft,
      key: f.key,
      revision: snapshot.revision,
    });
    const bob = h.sessions.resolve((await h.sessions.login(id, 'bob', 'correct password'))!)!;
    for (const [who, project, tab] of [
      [principal, id, `xtea-auth:${principal.sessionKey}:xtea-tab:${randomUUID()}:${randomUUID()}`],
      [bob, id, `xtea-auth:${bob.sessionKey}:xtea-tab:${randomUUID()}:${randomUUID()}`],
      [principal, randomUUID(), client],
    ] as const)
      await expect(
        service.aggregateAddition(who, project, tab, f.edit.id, input),
      ).rejects.toThrow();
    await expect(h.send({ ...input, frameId: undefined })).rejects.toThrow();
    await expect(h.send({ ...input, source: f.header.id + '.ACCOUNT' })).rejects.toThrow();
    service.aggregate(principal, id, client, f.edit.id, f.key); // same DB revision, different real frame
    await expect(h.send(input)).rejects.toThrow('読み直して');
    expect(h.count()).toBe('0');
    const current = service.aggregate(principal, id, client, f.edit.id, f.key, true);
    const alice = h.users.list(id).find((user) => user.id === 'alice')!;
    const { revision, ...profile } = alice;
    h.users.edit(id, { ...profile, menuGrant: '' }, revision);
    await expect(h.send({ ...input, frameId: current.frameId })).rejects.toThrow();
    expect(h.count()).toBe('0');
  } finally {
    await h.close();
  }
});

test('C6 owner recovery racing runtime password verification cannot publish a stale session', async () => {
  const h = await fixture(false);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const observed = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const original = credentials.verifyStrongCredential;
  const verifier = vi
    .spyOn(credentials, 'verifyStrongCredential')
    .mockImplementation(async (...args) => {
      const matched = await original(...args);
      entered();
      await held;
      return matched;
    });
  const pending = h.sessions.login(h.id, 'alice', 'correct password');
  try {
    await observed;
    await recoverOwner(h.root, 'recovered while verifying');
    release();
    expect(await pending).toBeUndefined();
    expect(h.sessions.resolve(h.token)).toBeUndefined();
    verifier.mockRestore();
    expect(await h.sessions.login(h.id, 'alice', 'correct password')).toBeTruthy();
  } finally {
    release();
    await pending;
    verifier.mockRestore();
    await h.close();
  }
});

test.each(['logout', 'password', 'recovery', 'expiry'] as const)(
  'C6 %s revokes a waiting prompt and its old parent frame',
  async (mode) => {
    const h = await fixture(false);
    try {
      const input = {
        action: 'prompt',
        source: h.f.header.id + '.TITLE',
        frameId: h.snapshot.frameId,
        draft: h.draft,
      };
      const child = (await h.send(input)).child!;
      expect(child.status, child.error).toBe('waiting');
      expect(h.count()).toBe('1');
      if (mode === 'logout') h.sessions.logout(h.token);
      else if (mode === 'password')
        await h.sessions.changePassword(h.token, 'correct password', 'replacement password');
      else if (mode === 'recovery') await recoverOwner(h.root, 'recovered owner password');
      else h.advance();
      await expect(
        h.service.reply(h.principal, h.id, h.client, child.id, {
          stepId: child.pending!.stepId,
          cancel: false,
          values: { '0': 'must not apply' },
        }),
      ).rejects.toThrow();
      await expect(h.send(input)).rejects.toThrow();
      expect(h.count()).toBe('1'); // the earlier explicit checkpoint remains, no tail/replay
    } finally {
      await h.close();
    }
  },
);

for (const imported of [false, true])
  test(`C6 server reconstruction refuses lost frames without replay (${imported ? 'imported' : 'Web'})`, async () => {
    const h = await fixture(imported);
    let restarted: ProjectStore | undefined;
    try {
      const input = {
        action: 'prompt',
        source: h.f.header.id + '.TITLE',
        frameId: h.snapshot.frameId,
        draft: h.draft,
      };
      const child = (await h.send(input)).child!;
      expect(child.status).toBe('waiting');
      expect(h.count()).toBe('1');
      await h.store.closeExecutions();
      h.sessions.closeRecovery(true);
      restarted = new ProjectStore(h.root);
      const sessions = new RuntimeSessions(restarted);
      restarted.registerAuthenticatedIdentity((key) => {
        const identity = sessions.identityBySessionKey(key);
        return identity && { role: 'runtime', ...identity };
      });
      const principal = sessions.resolve(
        (await sessions.login(h.id, 'alice', 'correct password'))!,
      )!;
      const store = restarted;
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
      const client = `xtea-auth:${principal.sessionKey}:xtea-tab:${randomUUID()}:${randomUUID()}`;
      const view = service.view(principal, h.id, client);
      expect(view.execution).toBeUndefined();
      expect(view.aggregateRestore).toBeUndefined();
      const send = (frameId: string) =>
        service.aggregateAddition(
          principal,
          h.id,
          client,
          h.f.edit.id,
          aggregateAdditionSchema.parse({
            ...input,
            frameId,
            key: h.f.key,
            revision: h.snapshot.revision,
          }),
        );
      await expect(send(h.snapshot.frameId!)).rejects.toThrow();
      expect(h.count()).toBe('1');
      const fresh = service.aggregate(principal, h.id, client, h.f.edit.id, h.f.key, true);
      expect(fresh.frameId).not.toBe(h.snapshot.frameId);
      await expect(send(h.snapshot.frameId!)).rejects.toThrow();
      const next = (await send(fresh.frameId!)).child!;
      expect(next.status, next.error).toBe('waiting');
      expect(h.count()).toBe('2'); // explicit new invocation only
      await service.reply(principal, h.id, client, next.id, {
        stepId: next.pending!.stepId,
        cancel: false,
        values: { '0': 'after restart' },
      });
      const mapped = await service.aggregateAddition(
        principal,
        h.id,
        client,
        h.f.edit.id,
        aggregateAdditionSchema.parse({
          action: 'finish',
          key: h.f.key,
          revision: fresh.revision,
          executionId: next.id,
        }),
      );
      expect(mapped.draft?.header.TITLE).toBe('after restart');
    } finally {
      await restarted?.closeExecutions();
      await h.close();
    }
  });
