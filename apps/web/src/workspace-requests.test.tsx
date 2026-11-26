// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { AppAggregate, ExecutionState } from '@xtea/model';
import { runtimeRestoredPromptFixture } from '../../../tests/fixtures/runtime-restored-prompts';
import { AggregateEditor } from './AggregateEditor';
import { ScriptLauncher } from './ScriptLauncher';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';
import { CheckpointConflictError, ListClosedError, readResponse } from './api';
import { useWorkspaceReadRecovery } from './WorkspaceReadRecovery';
import { workspaceAttemptHeaders, type CheckpointRetry } from './workspace-requests';

afterEach(cleanup);
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

test('retained conflict: only an explicit request uses the run checkpoint endpoint', async () => {
  const f = runtimeRestoredPromptFixture();
  const runId = crypto.randomUUID();
  const checkpointId = crypto.randomUUID();
  const held: ExecutionState = {
    id: runId,
    functionId: f.edit.id,
    status: 'waiting',
    commits: 0,
    logs: [],
    checkpointConflict: { checkpointId, message: 'Retained peer changed' },
  };
  const settled: ExecutionState = {
    ...held,
    status: 'completed',
    commits: 1,
    checkpointConflict: undefined,
  };
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/runs/' + runId) && init?.method === 'GET') return Response.json(held);
    if (url.endsWith('/runs/' + runId + '/checkpoint/retry') && init?.method === 'POST') {
      return fetcher.mock.calls.length === 2
        ? Response.json(held, { status: 409 })
        : Response.json(settled);
    }
    throw Error('Unexpected request ' + url);
  });
  const finished = vi.fn();
  const view = render(
    <RuntimeRenderScopeContext.Provider
      value={{ role: 'runtime', fetch: fetcher, refresh: async () => {} }}
    >
      <ScriptLauncher
        id="project"
        document={f.document}
        fn={f.edit}
        definitionRevision={1}
        initialState={held}
        onFinished={finished}
      />
    </RuntimeRenderScopeContext.Provider>,
  );
  const retry = await view.findByRole('button', { name: '保存の再試行を要求' });
  await waitFor(() => expect(retry.matches(':disabled')).toBe(false));
  expect(fetcher).toHaveBeenCalledTimes(1);
  fireEvent.click(retry);
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(retry.matches(':disabled')).toBe(false));
  expect(view.getByText('Retained peer changed')).toBeTruthy();
  expect(finished).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() => expect(finished).toHaveBeenCalledOnce());
  const retries = fetcher.mock.calls.slice(1).map(([, init]) => JSON.parse(String(init?.body)));
  expect(retries).toEqual([
    { checkpointId, retryId: expect.stringMatching(uuid) },
    { checkpointId, retryId: expect.stringMatching(uuid) },
  ]);
  expect(retries[0].retryId).not.toBe(retries[1].retryId);
});

test('switched aggregate: uses the real frame, holds the immutable attempt and visibly closes', async () => {
  const f = runtimeRestoredPromptFixture();
  const frameId = crypto.randomUUID();
  const checkpointId = crypto.randomUUID();
  const snapshot: AppAggregate = {
    header: { key: f.key, revision: 'a'.repeat(64), values: {} },
    detailId: f.edit.details[0]!.id,
    rows: [],
    revision: 'a'.repeat(64),
    definitionRevision: 1,
    frameId,
    directWrite: true,
  };
  const calls: { headers: Headers; body: BodyInit | null | undefined }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/field-options'))
      return Response.json({ revision: 1, header: {}, details: {} });
    if (url.endsWith('/aggregate')) return Response.json(snapshot);
    if (url.endsWith('/aggregate/check')) {
      calls.push({ headers: new Headers(init?.headers), body: init?.body });
      if (calls.length === 1)
        return Response.json(
          { kind: 'checkpoint-conflict', message: 'Peer changed', checkpointId },
          { status: 409 },
        );
      return Response.json({
        kind: 'closed',
        result: { RETURN_CODE: '99' },
        diagnostics: ['Native close'],
      });
    }
    throw Error('Unexpected request ' + url);
  };
  const view = render(
    <RuntimeRenderScopeContext.Provider
      value={{ role: 'runtime', fetch: fetcher, refresh: async () => {} }}
    >
      <AggregateEditor id="project" document={f.document} fn={f.edit} headerKey={f.key} />
    </RuntimeRenderScopeContext.Provider>,
  );
  const check = await view.findByRole('button', { name: '入力を確認' });
  await waitFor(() => expect(check.matches(':disabled')).toBe(false));
  fireEvent.click(check);
  await view.findByText('Peer changed');
  expect(check.matches(':disabled')).toBe(true);
  expect(calls).toHaveLength(1);
  const original = calls[0]!;
  expect(original.headers.get('x-xtea-aggregate-owner')).toBe(frameId);
  const attempt = original.headers.get('x-xtea-aggregate-attempt');
  expect(attempt).toMatch(uuid);
  expect(original.headers.has('x-xtea-aggregate-retry')).toBe(false);
  fireEvent.click(view.getByRole('button', { name: '保存の再試行を要求' }));
  await view.findByText(/Native close/);
  expect(calls).toHaveLength(2);
  const retry = calls[1]!;
  expect(retry.body).toBe(original.body);
  expect(retry.headers.get('x-xtea-aggregate-owner')).toBe(frameId);
  expect(retry.headers.get('x-xtea-aggregate-attempt')).toBe(attempt);
  expect(retry.headers.get('x-xtea-aggregate-checkpoint')).toBe(checkpointId);
  expect(retry.headers.get('x-xtea-aggregate-retry')).toMatch(uuid);
  expect(retry.headers.get('x-xtea-aggregate-retry')).not.toBe(attempt);
});

test.each(['Record', 'List'] as const)(
  '%s: displays conflict, resends only on request and reuses lost retry identity',
  async (kind) => {
    const attempt = crypto.randomUUID();
    const checkpointId = crypto.randomUUID();
    const send = vi.fn(async (retry?: CheckpointRetry) => {
      if (!retry)
        return readResponse(
          Response.json(
            { kind: 'checkpoint-conflict', error: 'Peer changed', checkpointId },
            { status: 409 },
          ),
        );
      if (send.mock.calls.length === 2) throw Error('Lost reply');
      return readResponse(
        Response.json({ kind: 'closed', error: 'Native close' }, { status: 409 }),
      );
    });
    const finish = vi.fn();
    const refuse = vi.fn();
    function Control() {
      const recovery = useWorkspaceReadRecovery();
      return (
        <>
          <button onClick={() => void recovery.run(send, finish, refuse, () => true)}>Read</button>
          {recovery.button}
        </>
      );
    }
    const view = render(<Control />);
    fireEvent.click(view.getByRole('button', { name: 'Read' }));
    const button = await view.findByRole('button', { name: '読取の再試行を要求' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(refuse.mock.lastCall?.[0]).toBeInstanceOf(CheckpointConflictError);
    fireEvent.click(button);
    await waitFor(() => expect(refuse.mock.lastCall?.[0]).toEqual(Error('Lost reply')));
    fireEvent.click(button);
    await waitFor(() =>
      expect(view.queryByRole('button', { name: '読取の再試行を要求' })).toBeNull(),
    );
    expect(finish).not.toHaveBeenCalled();
    expect(refuse.mock.lastCall?.[0]).toBeInstanceOf(ListClosedError);
    const first = workspaceAttemptHeaders(kind, attempt);
    const second = workspaceAttemptHeaders(kind, attempt, send.mock.calls[1]![0]);
    expect(second).toEqual(workspaceAttemptHeaders(kind, attempt, send.mock.calls[2]![0]));
    expect(first).toEqual({
      [`X-Xtea-${kind}-${kind === 'List' ? 'Operation' : 'Attempt'}`]: attempt,
    });
    expect(second).toMatchObject({
      ...first,
      [`X-Xtea-${kind}-Checkpoint`]: checkpointId,
      [`X-Xtea-${kind}-Retry`]: expect.stringMatching(uuid),
    });
  },
);
