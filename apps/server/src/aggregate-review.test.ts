import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import {
  newFunction,
  retainedAggregateRemovalReplySchema,
  retainedAggregateRemovalRequestSchema,
  type RetainedAggregateRemovalReply,
} from '@xtea/model';
import { Hono } from 'hono';
import { StorageError } from '@xtea/storage';
import {
  borrowedRemovalFixture,
  borrowedRemovalState,
} from '../../../tests/fixtures/borrowed-aggregate-removal';
import {
  borrowedRemovalPresentation,
  runtimeExecutionPresentation,
} from './runtime-execution-presentation';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';

// Test-owned transport: only this harness can reach the registered borrowed
// owner. The shipped /reply continues to parse executionReplySchema.
for (const imported of [false, true])
  test.each([
    'summary-no',
    'summary-yes',
    'reference-no',
    'reference-yes',
    'check-throw',
    'current-count',
    'current-count-fault',
    'new-count',
  ] as const)('11a borrowed REMOVE_ROW %s, imported=' + imported, async (scenario) => {
    const f = borrowedRemovalFixture(scenario, imported);
    try {
      const state = await f.start();
      const view = borrowedRemovalPresentation(state, f.document);
      expect(view.pending?.dialog.kind).toBe('aggregate');
      expect(view.pending?.dialog).toHaveProperty('removalApproval', true);
      expect(runtimeExecutionPresentation(state, f.document).pending?.dialog).not.toHaveProperty(
        'removalApproval',
      );
      const initial = view.pending!.dialog;
      if (initial.kind !== 'aggregate') throw Error('Expected the editor');
      const { snapshot } = initial;
      const newRow = scenario === 'new-count';
      const draft = {
        key: f.key,
        revision: snapshot.revision,
        offerRevision: snapshot.offerRevision,
        definitionRevision: 1,
        header: { TITLE: 'submitted draft' },
        rows: [
          ...snapshot.rows.map(({ key, revision }) => ({
            operation: 'update' as const,
            key,
            revision,
            values: {},
          })),
          ...(newRow
            ? [{ operation: 'create' as const, values: { SEQ: '3', LABEL: 'new row' } }]
            : []),
        ],
      };
      const render = (outcome: Awaited<ReturnType<typeof f.run.start>>) =>
        borrowedRemovalPresentation(
          borrowedRemovalState(state.id, state.functionId, outcome),
          f.document,
        );
      const app = new Hono();
      app.onError((error, c) => {
        if (error instanceof StorageError) return c.json({ error: error.message }, error.status);
        throw error;
      });
      let final: Awaited<ReturnType<typeof f.run.start>> | undefined;
      app.post('/remove', async (c) => {
        const input = retainedAggregateRemovalRequestSchema.safeParse(await c.req.json());
        if (!input.success) return c.json({}, 422);
        const result = await f.remove(input.data);
        if (result.kind !== 'removal-approval') final = result;
        return c.json(render(result));
      });
      app.post('/approval', async (c) => {
        const input = retainedAggregateRemovalReplySchema.safeParse(await c.req.json());
        if (!input.success) return c.json({}, 422);
        final = await f.run.replyRemovalApproval(input.data);
        return c.json(render(final));
      });
      const post = (path: string, input: unknown) =>
        app.request(path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        });
      const prefix = f.prefix();
      const A = f.live();
      expect(prefix.headers).toEqual(f.initial.headers);
      expect(prefix.rows).toEqual(f.initial.rows);
      expect(prefix.marks.map(({ TEXT }) => TEXT)).toEqual([
        'checkpoint',
        'before',
        'before',
        'before',
      ]);
      expect(A.marks.map(({ TEXT }) => TEXT)).toEqual(['checkpoint', 'caller A', 'before']);
      const removal = {
        stepId: state.pending!.stepId,
        action: 'aggregateRemove',
        rowIndex: newRow ? 2 : 0,
        aggregate: draft,
      };
      expect((await post('/remove', { ...removal, stepId: randomUUID() })).status).toBe(409);
      expect(f.access.inputReads).toBe(0);
      const response = await post('/remove', removal);
      expect(response.status).toBe(200);
      const offered = await response.json();
      const ref = scenario.startsWith('reference');
      const expectedStart = ref
        ? ['detail BD', 'header BD AS']
        : ['detail BD', 'detail BD AR', 'header BD AS'];
      expect(f.beforeSummary()).toEqual(ref ? prefix : A);
      if (ref) expect(f.rewinds[0]).toEqual({ before: A, after: prefix });
      const blocked = scenario.startsWith('current-count');
      const no = scenario.endsWith('-no');
      const closed = scenario !== 'new-count' && scenario !== 'current-count';
      const B = f.live();
      if (blocked) {
        expect(offered).toMatchObject({
          status: 'completed',
          result: { CHILD: closed ? '99' : '21', CHECK: null },
        });
        expect(offered).not.toHaveProperty('pending');
        expect(f.rowResult()).toMatchObject({
          queued: 0,
          ...(closed ? {} : { diagnostic: 'count from BD' }),
        });
      } else {
        expect(offered).toMatchObject({
          status: 'waiting',
          commits: 1,
          pending: {
            dialog: {
              kind: 'aggregateRemovalApproval',
              rowKind: newRow ? 'new' : 'current',
              rowNumber: newRow ? 3 : 1,
            },
          },
        });
        expect(offered).not.toHaveProperty('result');
        expect(offered.pending.dialog).not.toHaveProperty('snapshot');
        expect(() => runtimeExecutionPresentation(offered, f.document)).toThrow('安全に表示');
        const {
          stepId,
          dialog: { approvalId, revision },
        } = offered.pending;
        const reply: RetainedAggregateRemovalReply = { stepId, approvalId, revision, approve: !no };
        expect(f.phases).toEqual(expectedStart);
        expect(f.rewinds).toHaveLength(ref ? 1 : 0);
        expect(f.read()).toEqual(prefix);
        expect(f.access.inputReads).toBe(1);
        expect((await post('/approval', { ...reply, revision: '0'.repeat(64) })).status).toBe(409);
        expect((await post('/approval', { ...reply, approvalId: randomUUID() })).status).toBe(409);
        expect((await post('/approval', { ...reply, aggregate: draft })).status).toBe(422);
        f.access.allowApproval = false;
        expect((await post('/approval', reply)).status).toBe(401);
        f.access.allowApproval = true;
        expect(f.phases).toEqual(expectedStart);
        expect(f.live()).toEqual(B);
        const answered = await post('/approval', reply);
        expect(answered.status).toBe(200);
        const answer = await answered.json();
        expect(answer).toMatchObject({
          status: 'completed',
          result: { CHILD: closed ? '99' : '21', BD: 'once', CHECK: no ? null : 'summary' },
        });
        expect((await post('/approval', reply)).status).toBe(409);
        expect(f.rowResult()!.queued).toBe(newRow || no ? 0 : 1);
        if (newRow) expect(f.rowResult()!.rows).toHaveLength(2);
      }
      expect(f.access.inputReads).toBe(1);
      expect(f.phases).toEqual([
        ...expectedStart,
        ...(no || blocked
          ? []
          : [
              'CHECK header',
              ...(newRow ? ['CHECK detail 1:row 1'] : []),
              `CHECK detail 2:${ref ? 'pending detail' : 'row 2'}`,
              'CHECK AS',
            ]),
      ]);
      const priorB = ref ? prefix : A;
      const editedDetail = scenario === 'summary-yes';
      expect(B.headers).toEqual(priorB.headers);
      expect(B.rows).toEqual(
        editedDetail ? [priorB.rows[0], { ...priorB.rows[1], LABEL: 'summary SQL' }] : priorB.rows,
      );
      expect(B.audit.slice(0, priorB.audit.length)).toEqual(priorB.audit);
      expect(B.audit.slice(priorB.audit.length)).toEqual([
        {
          operation: 'operator-update',
          before_json: '{"table":"U3_MARK","rows":[{"ID":"3","TEXT":"before","UPDCOUNTER":"0"}]}',
          after_json: '{"table":"U3_MARK","rows":[{"ID":"3","TEXT":"summary B","UPDCOUNTER":"0"}]}',
        },
        ...(editedDetail
          ? [
              {
                operation: 'operator-update',
                before_json: expect.stringContaining('"LABEL":"row 2"'),
                after_json: expect.stringContaining('"LABEL":"summary SQL"'),
              },
            ]
          : []),
      ]);
      const bToken = { table_id: 'U3_MARK', record_key: '["3"]', token: expect.any(String) };
      expect(B.versions).toHaveLength(priorB.versions.length + 1);
      const row2 = (row: (typeof B.versions)[number]) =>
        row.table_id === 'U3_TASK' && row.record_key === '["2026","A","2"]';
      expect(B.versions).toEqual(
        expect.arrayContaining([
          ...(editedDetail ? priorB.versions.filter((row) => !row2(row)) : priorB.versions),
          bToken,
        ]),
      );
      if (editedDetail) {
        expect(B.versions.find(row2)?.token).toEqual(expect.any(String));
        expect(B.versions.find(row2)?.token).not.toBe(priorB.versions.find(row2)?.token);
      }
      expect(B.marks).toEqual(
        priorB.marks.map((row) => (row.ID === 3 ? { ...row, TEXT: 'summary B' } : row)),
      );
      expect(final?.kind).toBe('returned');
      expect(final!.receipts.map(({ reason, auditRows }) => [reason, auditRows])).toEqual([
        ['explicit', 1],
        ...(no ? [['explicit', ref ? 1 : 3]] : newRow ? [['native-automatic', 3]] : []),
      ]);
      expect(f.read()).toEqual(no || newRow ? B : prefix);
      expect(f.beforeReturn()).toEqual(no || newRow || blocked ? B : prefix);
      expect(f.rewinds).toHaveLength((ref ? 1 : 0) + (closed && !no && !blocked ? 1 : 0));
      if (closed && !no && !blocked && scenario !== 'check-throw')
        expect(f.rewinds.at(-1)).toEqual({ before: B, after: prefix });
      if (scenario === 'check-throw') {
        // The outer CHECK catch, not the earlier close mark, settles B and C.
        const { before, after } = f.rewinds[0]!;
        expect(before.marks.slice(0, -1)).toEqual(B.marks);
        expect(before.marks.at(-1)).toMatchObject({ ID: 5, TEXT: 'check C' });
        expect(before.audit.slice(0, -1)).toEqual(B.audit);
        expect(before.audit.at(-1)).toMatchObject({
          operation: 'operator-insert',
          after_json: expect.stringContaining('check C'),
        });
        expect(before.versions).toEqual(
          expect.arrayContaining([
            ...B.versions,
            { table_id: 'U3_MARK', record_key: '["5"]', token: expect.any(String) },
          ]),
        );
        expect(after).toEqual(prefix);
        expect(final!.diagnostics).toEqual(
          expect.arrayContaining([expect.stringContaining('later CHECK summary fault')]),
        );
      }
    } finally {
      await f.dispose();
    }
  });

async function startRemoval(f: ReturnType<typeof borrowedRemovalFixture>) {
  const state = await f.start();
  const { stepId, dialog } = state.pending!;
  if (dialog.kind !== 'aggregate') throw Error('Expected the private editor');
  const { snapshot } = dialog;
  return f.remove({
    stepId,
    action: 'aggregateRemove',
    rowIndex: 0,
    aggregate: {
      key: snapshot.header.key,
      definitionRevision: snapshot.definitionRevision,
      revision: snapshot.revision,
      offerRevision: snapshot.offerRevision,
      header: {},
      rows: snapshot.rows.map(({ key, revision }) => ({
        key,
        revision,
        operation: 'update',
        values: {},
      })),
    },
  });
}

function approval(outcome: Awaited<ReturnType<typeof startRemoval>>) {
  if (outcome.kind === 'failed') throw outcome.error;
  if (outcome.kind !== 'removal-approval')
    throw Error('Expected CURRENT approval: ' + outcome.kind);
  const {
    stepId,
    dialog: { approvalId, revision },
  } = outcome.pending;
  return { stepId, approvalId, revision, approve: true };
}

const bd = ['detail BD', 'detail BD AR', 'header BD AS'];
const check = ['CHECK header', 'CHECK detail 2:row 2', 'CHECK AS'];

for (const imported of [false, true]) {
  test.each(['detail-sets-header', 'header-sets-detail'] as const)(
    '11a RV-01 CURRENT counts only its own BD groups: %s imported=' + imported,
    async (scenario) => {
      const f = borrowedRemovalFixture(scenario, imported);
      try {
        const reply = approval(await startRemoval(f));
        expect(f.phases).toEqual(bd);
        const end = await f.run.replyRemovalApproval({ ...reply, approve: false });
        expect(end).toMatchObject({
          kind: 'returned',
          result: { returnMap: { CHILD: '21', CHECK: null } },
        });
        expect(f.rowResult()!.queued).toBe(0);
        expect(f.phases).toEqual(bd);
        expect(f.read()).toEqual(f.prefix());
      } finally {
        await f.dispose();
      }
    },
  );

  test(
    '11a RV-02 changed key on removed row cannot block closing CHECK, imported=' + imported,
    async () => {
      const f = borrowedRemovalFixture('closing-removed-key', imported);
      try {
        const reply = approval(await startRemoval(f));
        const B = f.live();
        const prefix = f.prefix();
        expect(B.audit.length).toBeGreaterThan(prefix.audit.length);
        expect(B.versions).not.toEqual(prefix.versions);
        const end = await f.run.replyRemovalApproval(reply);
        expect(end).toMatchObject({
          kind: 'returned',
          result: { returnMap: { CHILD: '99', CHECK: 'summary' } },
        });
        expect(f.phases).toEqual([...bd, ...check]);
        expect(end.diagnostics).toEqual([expect.stringContaining('header BD summary fault')]);
        expect(f.rewinds).toEqual([{ before: B, after: prefix }]);
        expect(f.read()).toEqual(prefix);
        expect(f.live()).toEqual(prefix);
        expect(end.receipts.map(({ reason }) => reason)).toEqual(['explicit']);
      } finally {
        await f.dispose();
      }
    },
  );

  test(
    '11a RV-03 BD and CHECK pending detail SQL commit from Yes, imported=' + imported,
    async () => {
      const f = borrowedRemovalFixture('own-detail-sql', imported);
      try {
        const reply = approval(await startRemoval(f));
        const B = f.live();
        const prefix = f.prefix();
        expect(B.rows[1]!.LABEL).toBe('summary SQL');
        expect(f.read()).toEqual(prefix);
        const end = await f.run.replyRemovalApproval(reply);
        expect(end).toMatchObject({
          kind: 'returned',
          result: { returnMap: { CHILD: '21', CHECK: 'summary' } },
        });
        expect(f.phases).toEqual([...bd, ...check]);
        expect(f.rowResult()).toMatchObject({ queued: 1 });
        expect(f.rowResult()).not.toHaveProperty('diagnostic', expect.any(String));
        const durable = f.read();
        expect(durable.headers).toEqual(prefix.headers);
        expect(durable.rows).toEqual([prefix.rows[0], { ...prefix.rows[1], LABEL: 'check SQL' }]);
        expect(durable.audit).toEqual([
          ...B.audit,
          {
            operation: 'operator-update',
            before_json: expect.stringContaining('summary SQL'),
            after_json: expect.stringContaining('check SQL'),
          },
        ]);
        const isSecond = ({ table_id, record_key }: (typeof B.versions)[number]) =>
          table_id === 'U3_TASK' && record_key === '["2026","A","2"]';
        expect(durable.versions.filter((v) => !isSecond(v))).toEqual(
          B.versions.filter((v) => !isSecond(v)),
        );
        expect(durable.versions.find(isSecond)?.token).toEqual(expect.any(String));
        expect(durable.versions.find(isSecond)?.token).not.toBe(B.versions.find(isSecond)?.token);
        expect(end.receipts.map(({ reason, auditRows }) => [reason, auditRows])).toEqual([
          ['explicit', 1],
          ['native-automatic', 5],
        ]);
        expect(f.live()).toEqual(durable);
        expect(f.rewinds).toHaveLength(0);
      } finally {
        await f.dispose();
      }
    },
  );

  test(
    '11a RV-04 NoUpdate blocks REMOVE_ROW and SAVE with a delete draft, imported=' + imported,
    async () => {
      const f = borrowedRemovalFixture('read-only', imported);
      try {
        const end = await startRemoval(f);
        if (end.kind === 'failed') throw end.error;
        expect(end.kind).toBe('returned');
        expect(f.rowResult()).toEqual({ queued: 0, diagnostic: 'このテーブルは更新禁止です。' });
        expect(f.saveError()).toBe('このテーブルは更新禁止です。');
        expect(f.phases).toEqual([]);
        const prefix = f.prefix();
        expect(prefix.rows).toHaveLength(1);
        expect(prefix.versions).toContainEqual(expect.objectContaining({ token: 'seed-token' }));
        expect(f.read()).toEqual(prefix);
        expect(f.live()).toEqual(f.beforeReturn());
        expect(end.receipts.map(({ reason }) => reason)).toEqual(['explicit']);
      } finally {
        await f.dispose();
      }
    },
  );
}

test('11a RV-03 an external detail write during approval still refuses Yes', async () => {
  const f = borrowedRemovalFixture('external-detail-sql');
  try {
    const reply = approval(await startRemoval(f));
    expect(f.live()).toEqual(f.prefix());
    f.externalChange();
    const changed = f.read();
    expect(changed.rows[1]!.LABEL).toBe('external SQL');
    expect(changed.versions).toContainEqual(expect.objectContaining({ token: 'external-token' }));
    const end = await f.run.replyRemovalApproval(reply);
    if (end.kind === 'failed') throw end.error;
    expect(end.kind).toBe('returned');
    expect(f.rowResult()).toMatchObject({
      queued: 0,
      diagnostic: expect.stringContaining('別の処理'),
    });
    expect(f.phases).toEqual(bd);
    expect(f.read()).toEqual(changed);
    expect(f.live()).toEqual(changed);
    expect(end.receipts.map(({ reason }) => reason)).toEqual(['explicit']);
  } finally {
    await f.dispose();
  }
});

test.each(['step', 'epoch'])(
  '11a RV-06 rejects stale approval %s before guest or SQL',
  async (stale) => {
    const f = borrowedRemovalFixture('summary-no');
    try {
      const reply = approval(await startRemoval(f));
      const pending = f.live();
      const committed = f.read();
      const calls = [...f.workspace.calls];
      expect(f.phases).toEqual(bd);
      if (stale === 'epoch') f.workspace.expireWait();
      expect(() =>
        f.run.replyRemovalApproval(stale === 'step' ? { ...reply, stepId: randomUUID() } : reply),
      ).toThrow(expect.objectContaining({ status: 409 }));
      expect(f.workspace.calls).toEqual(calls);
      expect(f.phases).toEqual(bd);
      expect(f.rowResult()).toBeUndefined();
      expect(f.live()).toEqual(pending);
      expect(f.read()).toEqual(committed);
      expect(f.workspace.receipts).toHaveLength(1);
      if (stale === 'step') {
        const end = await f.run.replyRemovalApproval({ ...reply, approve: false });
        expect(end.kind).toBe('returned');
      }
    } finally {
      await f.dispose();
    }
  },
);

for (const child of [false, true]) {
  test(`RV-03 HTTP ${child ? 'common child' : 'ordinary'}: disabled numbered UPDATE rejects direct save with 422 and keeps the same pending offer`, async () => {
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-disabled-aggregate-')));
    const id = store.create({ name: 'Disabled update' }).id;
    const definition = headerDetailFixture('HTTP');
    const document = definition.documents[0]!;
    const fn = document.functions.find((fn) => fn.type === 'XF310')!;
    fn.buttons[0]!.number = '7';
    fn.buttons[0]!.position = 0;
    const root = newFunction('HTTP_ROOT', document.tables[0]!, 'XF000');
    root.scripts = [
      {
        id: 'call',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.callFunction('${fn.id}');`,
      },
    ];
    document.functions.push(root);
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, 'HTTP');
    const key = { TENANT: '2026', CODE: 'A' };
    store.writeApplicationRecord(id, 'HTTP_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { ...key, TITLE: 'before' },
    });
    const app = createApp(store, ['http://localhost'], 'legacy');
    const base = '/api/projects/' + id + '/execute';
    const cookie = (await app.request(base)).headers.get('set-cookie')!.split(';')[0]!;
    const post = (path: string, data: unknown) =>
      app.request(base + path, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify(data),
      });
    const started = await post('/' + (child ? root.id : fn.id) + '/start', {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: { ...key, DISABLED_BUTTON_LIST: '7' },
    });
    expect(started.status).toBe(200);
    const state = await started.json();
    const offer = state.pending.dialog;
    expect(offer.kind).toBe('aggregate');
    expect(offer.operations.save).toBe(false);
    const aggregate = {
      key,
      revision: offer.snapshot.revision,
      definitionRevision: 1,
      header: { TITLE: 'forged save' },
      rows: [],
    };
    const path = '/runs/' + state.id;
    expect(offer).not.toHaveProperty('removalApproval');
    expect(
      (
        await post(path + '/reply', {
          stepId: state.pending.stepId,
          action: 'aggregateRemove',
          rowIndex: 0,
          aggregate,
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await post(path + '/reply', {
          stepId: state.pending.stepId,
          approvalId: randomUUID(),
          revision: '0'.repeat(64),
          approve: true,
        })
      ).status,
    ).toBe(422);
    const rejected = await post(path + '/reply', {
      stepId: state.pending.stepId,
      action: 'save',
      aggregate,
      values: {},
    });
    expect(rejected.status).toBe(422);
    expect((await rejected.json()).error).toContain('UPDATE');
    const resumed = await (await app.request(base + path, { headers: { cookie } })).json();
    expect(resumed.pending).toEqual(state.pending);
    const checked = await post(path + '/reply', {
      stepId: state.pending.stepId,
      action: 'check',
      aggregate,
      values: {},
    });
    expect(checked.status).toBe(200);
    const checkState = await checked.json();
    expect(checkState.pending.dialog.message).toContain('まだ保存していません');
    expect(checkState.pending.dialog.operations.save).toBe(false);
    expect(
      (await post(path + '/reply', { stepId: checkState.pending.stepId, cancel: true, values: {} }))
        .status,
    ).toBe(200);
    const baseline = await (await post('/HTTP_BATCH/aggregate', key)).json();
    expect(baseline.header.values['HTTP_PROJECT.TITLE']).toBe('before');
    expect(baseline.revision).toBe(offer.snapshot.revision);
  });
}
