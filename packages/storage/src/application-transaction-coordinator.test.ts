import { afterEach, expect, test, vi } from 'vitest';
import {
  ApplicationTransactionCoordinator,
  type TransactionOwner,
} from './application-transaction-coordinator';
import {
  TestSessionWorkspacePort,
  type TestWorkspaceSnapshot,
  type TestWorkspaceView,
} from '../../../tests/fixtures/application-workspace-test-port';
import type {
  SessionWorkspacePort,
  WorkspaceCommitReceipt,
  WorkspaceEpoch,
  WorkspaceSession,
} from './application-workspace-port';

const explicit = { kind: 'explicit', permitted: true } as const;
const automatic = (decision: 'commit' | 'rewind' | 'skip') =>
  ({ kind: 'native-automatic', decision }) as const;
const explicitEnd = { kind: 'explicit-end' } as const;
const put = (id: string, value = id) => ({ op: 'put', id, value }) as const;
const del = (id: string) => ({ op: 'delete', id }) as const;
const read = { op: 'read' } as const;

function kind<T extends { kind: string }, K extends T['kind']>(
  outcome: T,
  expected: K,
): Extract<T, { kind: K }> {
  expect(outcome.kind).toBe(expected);
  return outcome as Extract<T, { kind: K }>;
}

const ports: TestSessionWorkspacePort[] = [];
afterEach(() => {
  for (const port of ports.splice(0)) port.close();
});

function session(sessionId: string): WorkspaceSession {
  return { sessionId, projectId: 'project', definitionId: 'definition', definitionRevision: 1 };
}
function fixture(hooks?: ConstructorParameters<typeof ApplicationTransactionCoordinator>[2]) {
  const port = new TestSessionWorkspacePort();
  ports.push(port);
  const identity = session('primary');
  port.create(identity);
  return { port, tx: new ApplicationTransactionCoordinator(port, identity, hooks), identity };
}
type Coordinator = ReturnType<typeof fixture>['tx'];
const manual = (tx: Coordinator, owner: TransactionOwner) =>
  tx.manual(owner, (view) => view.snapshot());

function data(
  rows: [id: string, value: string, token: number][],
  audit: (readonly [token: number, id: string, before: string | null, after: string | null])[],
  deletedKeys: [id: string, token: number][] = [],
): TestWorkspaceSnapshot {
  return {
    rows: rows.map(([id, value]) => ({ id, value })),
    versions: [
      ...rows.map(([id, , token]) => ({ id, token })),
      ...deletedKeys.map(([id, token]) => ({ id, token })),
    ].sort((a, b) => a.id.localeCompare(b.id)),
    audit: audit.map(([token, id, before, after]) => ({ token, id, before, after })),
  };
}
const p = data([['P', 'P', 1]], [[1, 'P', null, 'P']]);
const pa = data(
  [
    ['A', 'A', 2],
    ['P', 'P', 1],
  ],
  [
    [1, 'P', null, 'P'],
    [2, 'A', null, 'A'],
  ],
);
function seed(tx: Coordinator) {
  const { owner } = kind(tx.borrow('root'), 'owned');
  tx.manual(owner, (view) => view.run(put('P')));
  kind(tx.checkpoint(owner, 'prefix', explicit), 'committed');
  return owner;
}
function receipt(
  identity: WorkspaceSession,
  epoch: WorkspaceEpoch,
  id: number,
  checkpointId: string,
  ownerId: string,
  count: number,
  revision: string,
  outputIds: string[] = [],
  reason: WorkspaceCommitReceipt['reason'] = 'explicit',
): WorkspaceCommitReceipt {
  return {
    id: `receipt-${id}`,
    session: identity,
    epoch,
    checkpointId,
    ownerId,
    reason,
    changedRows: count,
    auditRows: count,
    revision,
    outputIds,
  };
}

function bindings(label: string, trace: string[]) {
  return (_view: TestWorkspaceView, _epoch: WorkspaceEpoch) => {
    trace.push('bind ' + label);
    return {
      activate: (view: TestWorkspaceView) => {
        trace.push('activate ' + label);
        view.scope(`SAVEPOINT ${label}`);
      },
      quiesce: () => {
        trace.push('quiesce ' + label);
      },
      finish: (view: TestWorkspaceView) => {
        trace.push('finish ' + label);
        view.scope(`RELEASE ${label}`);
      },
      abort: (view: TestWorkspaceView) => {
        trace.push('abort ' + label);
        view.scope(`ROLLBACK TO ${label}; RELEASE ${label}`);
      },
    };
  };
}

test('a borrowed child cannot publish a discard-only ancestor scope', () => {
  const { tx } = fixture();
  const { owner: root } = kind(tx.borrow('XF110'), 'owned');
  tx.manual(root, (view) => view.run(put('BU')));
  const bind = bindings('evaluator_trial', []);
  const { scope } = kind(
    tx.openScope(root, (view, epoch) => ({
      ...bind(view, epoch),
      checkpointProhibited: true,
    })),
    'opened',
  );
  tx.manual(root, (view) => view.run(put('trial')));
  const { owner: child } = kind(tx.borrow('XF300', root), 'owned');
  for (const authority of [explicit, { kind: 'native-automatic', decision: 'commit' }] as const)
    expect(tx.checkpoint(child, 'early', authority)).toEqual({
      kind: 'refused',
      reason: 'unauthorized',
    });
  kind(tx.retire(child), 'returned');
  kind(tx.abortScope(root, scope), 'closed');
  expect(
    kind(tx.checkpoint(root, 'tail', { kind: 'native-automatic', decision: 'commit' }), 'committed')
      .receipt,
  ).toMatchObject({ changedRows: 1, auditRows: 1 });
});

// No definitions are dispatched in 2a. These are private host/adapter oracles;
// the authored/imported owner paths and the real production adapter are later stages.
test('two rewinds rebase nested logical scopes LIFO; only explicit prefixes survive, and attributes stay live', () => {
  const published: WorkspaceCommitReceipt[] = [];
  const { port, tx, identity } = fixture({
    publish: (value) => {
      published.push(value);
    },
  });
  const trace: string[] = [];
  const attrs = new Map([['counter', 'start']]);
  const { owner: root, epoch: prefixEpoch } = kind(tx.borrow('root'), 'owned');
  for (const cmd of [put('P'), put('U', 'old'), put('D', 'old')])
    tx.manual(root, (view) => view.run(cmd));
  tx.stage(root, { outputId: 'P-output', discard: () => trace.push('discard committed P') });
  const prefix = tx.checkpoint(root, 'P', explicit);
  expect(prefix).toEqual({
    kind: 'committed',
    receipt: receipt(identity, prefixEpoch, 1, 'P', 'root', 3, '3', ['P-output']),
  });
  const prefixData = data(
    [
      ['D', 'old', 3],
      ['P', 'P', 1],
      ['U', 'old', 2],
    ],
    [
      [1, 'P', null, 'P'],
      [2, 'U', null, 'old'],
      [3, 'D', null, 'old'],
    ],
  );
  expect(port.committed()).toEqual(prefixData);
  const { scope: outer } = kind(tx.openScope(root, bindings('outer', trace)), 'opened');
  for (const cmd of [put('U', 'A'), del('D'), put('A')]) tx.manual(root, (view) => view.run(cmd));
  attrs.set('counter', 'after A');
  tx.stage(root, { discard: () => trace.push('restore A journal') });
  tx.stage(root, { outputId: 'A-output', discard: () => trace.push('discard A bytes') });

  const { owner: child, epoch: aEpoch } = kind(tx.borrow('child', root), 'owned');
  expect(aEpoch).not.toBe(prefixEpoch);
  const { scope: inner } = kind(tx.openScope(child, bindings('inner', trace)), 'opened');
  const { scope: expired } = kind(tx.openScope(child, bindings('short', trace)), 'opened');
  kind(tx.finishScope(child, expired), 'closed');
  expect(tx.finishScope(child, outer)).toEqual({ kind: 'refused', reason: 'foreign' });
  const generated = tx.manual(child, (view) => view.run(put('X')));
  expect(generated).toEqual({ count: 1 });
  expect(manual(tx, child)).toEqual(
    data(
      [
        ['A', 'A', 6],
        ['P', 'P', 1],
        ['U', 'A', 4],
        ['X', 'X', 7],
      ],
      [
        ...prefixData.audit.map(
          ({ token, id, before, after }) => [token, id, before, after] as const,
        ),
        [4, 'U', 'old', 'A'],
        [5, 'D', 'old', null],
        [6, 'A', null, 'A'],
        [7, 'X', null, 'X'],
      ],
      [['D', 5]],
    ),
  );
  expect(port.committed()).toEqual(prefixData);

  trace.length = 0;
  const first = kind(tx.rewind(child), 'rewound');
  expect(first.epoch).not.toBe(aEpoch);
  expect(manual(tx, child)).toEqual(prefixData);
  expect(attrs.get('counter')).toBe('after A');
  expect(trace).toEqual([
    'quiesce inner',
    'quiesce outer',
    'discard A bytes',
    'restore A journal',
    'bind inner',
    'bind outer',
    'activate outer',
    'activate inner',
  ]);
  trace.length = 0;
  expect(tx.abortScope(child, expired)).toEqual({ kind: 'ignored' });
  expect(trace).toEqual([]);
  tx.manual(child, (view) => view.run(put('E')));
  attrs.set('counter', 'after E');
  const second = kind(tx.rewind(child), 'rewound');
  expect(second.epoch).not.toBe(first.epoch);
  expect(manual(tx, child)).toEqual(prefixData);
  expect(attrs.get('counter')).toBe('after E');
  expect(trace).toEqual([
    'quiesce inner',
    'quiesce outer',
    'bind inner',
    'bind outer',
    'activate outer',
    'activate inner',
  ]);
  expect(tx.abortScope(child, expired)).toEqual({ kind: 'ignored' });

  for (const cmd of [put('U', 'B'), del('D'), put('B')]) tx.manual(child, (view) => view.run(cmd));
  tx.stage(child, { outputId: 'B-output', discard: () => trace.push('discard committed B') });
  expect(port.committed()).toEqual(prefixData);
  const afterData = data(
    [
      ['B', 'B', 11],
      ['P', 'P', 1],
      ['U', 'B', 9],
    ],
    [
      [1, 'P', null, 'P'],
      [2, 'U', null, 'old'],
      [3, 'D', null, 'old'],
      [9, 'U', 'old', 'B'],
      [10, 'D', 'old', null],
      [11, 'B', null, 'B'],
    ],
    [['D', 10]],
  );
  expect(manual(tx, child)).toEqual(afterData);
  const final = tx.checkpoint(child, 'B', explicit);
  expect(final).toEqual({
    kind: 'committed',
    receipt: receipt(identity, second.epoch, 2, 'B', 'child', 3, '6', ['B-output']),
  });
  expect(port.committed()).toEqual(afterData);
  trace.length = 0;
  kind(tx.finishScope(child, inner), 'closed');
  expect(generated).toEqual({ count: 1 });
  expect(manual(tx, child)).toEqual(afterData); // X was not recreated to finish its logical operation
  expect(tx.abortScope(child, inner)).toEqual({ kind: 'ignored' });
  kind(tx.retire(child), 'returned');
  tx.manual(root, (view) => view.run(put('C')));
  tx.stage(root, { outputId: 'C-output', discard: () => trace.push('discard C bytes') });
  kind(tx.abortScope(root, outer), 'closed');
  expect(trace).toEqual(['finish inner', 'quiesce outer', 'abort outer', 'discard C bytes']);
  expect(manual(tx, root)).toEqual(afterData);
  kind(tx.retire(root), 'returned');
  const calls = [...port.calls];
  expect(tx.checkpoint(root, 'P', explicit)).toBe(prefix);
  expect(tx.checkpoint(child, 'B', explicit)).toBe(final);
  expect(tx.abortScope(root, outer)).toEqual({ kind: 'ignored' });
  expect(port.calls).toEqual(calls);
  expect(port.committed()).toEqual(afterData);
  expect(published).toEqual(port.receipts);
});

test('automatic checkpoints follow the active native owner decision, not explicit permission or a prior child rewind', () => {
  const { port, tx, identity } = fixture();
  const root = seed(tx);
  tx.manual(root, (view) => view.run(put('A')));
  const { owner: child } = kind(tx.borrow('child', root), 'owned');
  const { epoch } = kind(tx.rewind(child), 'rewound');
  kind(tx.retire(child), 'returned');
  tx.manual(root, (view) => view.run(put('B')));
  tx.stage(root, { outputId: 'automatic-B', discard: vi.fn() });
  expect(tx.checkpoint(child, 'child-tail', automatic('commit'))).toEqual({
    kind: 'refused',
    reason: 'stale',
  });
  expect(tx.checkpoint(root, 'serializer', { kind: 'explicit', permitted: false })).toEqual({
    kind: 'refused',
    reason: 'unauthorized',
  });
  expect(tx.checkpoint(root, 'skip-close', automatic('skip'))).toEqual({ kind: 'skipped' });
  expect(port.committed()).toEqual(p);
  const committed = kind(tx.checkpoint(root, 'parent-bu', automatic('commit')), 'committed');
  expect(committed.receipt).toEqual(
    receipt(identity, epoch, 2, 'parent-bu', 'root', 1, '2', ['automatic-B'], 'native-automatic'),
  );
  expect(committed.receipt.epoch).toBe(epoch);
  const pb = data(
    [
      ['B', 'B', 3],
      ['P', 'P', 1],
    ],
    [
      [1, 'P', null, 'P'],
      [3, 'B', null, 'B'],
    ],
  );
  expect(port.committed()).toEqual(pb);
  tx.manual(root, (view) => view.run(put('C')));
  kind(tx.checkpoint(root, 'closing-parent', automatic('rewind')), 'rewound');
  expect(manual(tx, root)).toEqual(pb);
  expect(port.committed()).toEqual(pb);
  expect(port.receipts).toHaveLength(2);
});

test('trial probes see real pending rows but never enter the real epoch or publish', () => {
  const publish = vi.fn();
  const { tx, port, identity } = fixture({ publish });
  const owner = seed(tx);
  const { epoch } = kind(tx.wait(owner, { stepId: 'validation' }), 'waiting').retained;
  kind(tx.resume(owner, { stepId: 'validation', epoch }), 'resumed');
  tx.manual(owner, (view) => view.run(put('A')));
  expect(
    kind(
      tx.trial(owner, (scratch) => {
        expect(scratch.snapshot()).toEqual(pa);
        expect(tx.checkpoint(owner, 'trial-commit', explicit)).toEqual({
          kind: 'refused',
          reason: 'stale',
        });
        expect(tx.independent(owner, 'trial-statement', put('S'))).toEqual({
          kind: 'refused',
          reason: 'stale',
        });
        scratch.run(del('P'));
        scratch.run(put('A', 'trial-value'));
        scratch.run(put('TRIAL'));
        return scratch.snapshot();
      }),
      'probed',
    ).result,
  ).toEqual(
    data(
      [
        ['A', 'trial-value', 4],
        ['TRIAL', 'TRIAL', 5],
      ],
      [
        [1, 'P', null, 'P'],
        [2, 'A', null, 'A'],
        [3, 'P', 'P', null],
        [4, 'A', 'A', 'trial-value'],
        [5, 'TRIAL', null, 'TRIAL'],
      ],
      [['P', 3]],
    ),
  );
  expect(manual(tx, owner)).toEqual(pa);
  expect(port.committed()).toEqual(p);
  expect(publish).toHaveBeenCalledTimes(1);
  tx.manual(owner, (view) => view.run(put('A', 'real-value')));
  tx.stage(owner, { outputId: 'real-output', discard: vi.fn() });
  expect(kind(tx.checkpoint(owner, 'save', automatic('commit')), 'committed').receipt).toEqual(
    receipt(identity, epoch, 2, 'save', 'root', 2, '3', ['real-output'], 'native-automatic'),
  );
  expect(port.committed()).toEqual(
    data(
      [
        ['A', 'real-value', 3],
        ['P', 'P', 1],
      ],
      [
        [1, 'P', null, 'P'],
        [2, 'A', null, 'A'],
        [3, 'A', 'A', 'real-value'],
      ],
    ),
  );
  expect(publish).toHaveBeenCalledTimes(2);
});

test.each([explicit, automatic('commit')])(
  '$kind conflict retains exact pending effects and resumes only from a separate retry',
  (authority) => {
    const prepare = vi.fn();
    const publish = vi.fn();
    const { tx, port, identity } = fixture({ prepare, publish });
    const owner = seed(tx);
    tx.manual(owner, (view) => view.run(put('A')));
    const prepareOutput = vi.fn();
    const discard = vi.fn();
    tx.stage(owner, { outputId: 'a', prepare: prepareOutput, discard });
    port.forcedConflicts = 2;
    const first = kind(tx.checkpoint(owner, 'save', authority), 'merge-conflict');
    const { epoch } = first;
    expect(first).toEqual({
      kind: 'merge-conflict',
      checkpoint: {
        session: identity,
        checkpointId: 'save',
        ownerId: 'root',
        reason: authority.kind,
      },
      epoch,
      reason: 'fixture dependency conflict',
    });
    expect(port.committed()).toEqual(p);
    expect(port.pending(identity)).toEqual(pa);
    expect(port.receipts).toHaveLength(1);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(port.calls.slice(-2)).toEqual(['commit', 'wait']);
    const calls = [...port.calls];
    expect(tx.checkpoint(owner, 'save', authority)).toBe(first);
    expect(tx.retryCheckpoint(owner, 'save', first)).toEqual({ kind: 'refused', reason: 'stale' });
    expect(tx.retryCheckpoint(owner, 'retry-1', { ...first })).toEqual({
      kind: 'refused',
      reason: 'stale',
    });
    expect(tx.resume(owner, { stepId: 'save', epoch })).toEqual({
      kind: 'refused',
      reason: 'stale',
    });
    expect(tx.rewind(owner)).toEqual({ kind: 'refused', reason: 'stale' });
    expect(tx.borrow('another action')).toEqual({ kind: 'refused', reason: 'busy' });
    expect(port.calls).toEqual(calls);
    const second = kind(tx.retryCheckpoint(owner, 'retry-1', first), 'merge-conflict');
    expect(second).toEqual(first);
    expect(second.epoch).toBe(first.epoch);
    expect(port.calls.slice(-3)).toEqual(['resume', 'commit', 'wait']);
    expect(tx.retryCheckpoint(owner, 'retry-1', first)).toBe(second);
    expect(port.pending(identity)).toEqual(pa);
    expect(port.committed()).toEqual(p);
    expect(discard).not.toHaveBeenCalled();
    const success = tx.retryCheckpoint(owner, 'retry-2', second);
    expect(success).toEqual({
      kind: 'committed',
      receipt: receipt(identity, epoch, 2, 'save', 'root', 1, '2', ['a'], authority.kind),
    });
    const resolvedCalls = [...port.calls];
    expect(port.calls.slice(-3)).toEqual(['resume', 'commit', 'rebase']);
    expect(tx.retryCheckpoint(owner, 'retry-2', second)).toBe(success);
    expect(tx.checkpoint(owner, 'save', authority)).toBe(first);
    expect(port.calls).toEqual(resolvedCalls);
    expect(port.commits.slice(1).map(({ use }) => use.epoch)).toEqual([epoch, epoch, epoch]);
    expect(new Set(port.commits.slice(1).map(({ use }) => use.right)).size).toBe(3);
    expect(port.committed()).toEqual(pa);
    expect(manual(tx, owner)).toEqual(pa);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(prepare).toHaveBeenCalledTimes(2); // P and first arrival at save
    expect(prepareOutput).toHaveBeenCalledTimes(1);
    expect(discard).not.toHaveBeenCalled();
  },
);

test('actual SQLite COMMIT failure has no receipt, no durable partial effects and no rebase', () => {
  const publish = vi.fn();
  const { tx, port, identity } = fixture({ publish });
  const owner = seed(tx);
  tx.manual(owner, (view) => view.run(put('A')));
  expect(port.pending(identity)).toEqual(pa);
  const discard = vi.fn();
  tx.stage(owner, { outputId: 'a', discard });
  port.failCommit = true;
  const failure = kind(tx.checkpoint(owner, 'failed', explicit), 'terminal');
  expect(Object.keys(failure)).toEqual(['kind', 'fault']);
  expect(kind(failure.fault, 'failed').cause).toMatchObject({
    message: 'FOREIGN KEY constraint failed',
  });
  expect(port.calls.slice(-2)).toEqual(['commit', 'discard-fault']);
  expect(port.receipts).toHaveLength(1);
  expect(port.committed()).toEqual(p);
  expect(port.pending(identity)).toBeUndefined();
  expect(publish).toHaveBeenCalledTimes(1);
  expect(discard).toHaveBeenCalledTimes(1);
  const calls = [...port.calls];
  expect(tx.checkpoint(owner, 'failed', explicit)).toBe(failure);
  expect(tx.checkpoint(owner, 'new', explicit)).toEqual({ kind: 'refused', reason: 'stale' });
  expect(port.calls).toEqual(calls);
  expect(manual(tx, kind(tx.borrow('root'), 'owned').owner)).toEqual(p);
});

test.each(['port rebase', 'scope rebase', 'publication'] as const)(
  'commit receipt survives later %s failure',
  (phase) => {
    const failure = new Error(phase);
    const publish = vi.fn((saved: WorkspaceCommitReceipt) => {
      if (saved.checkpointId === 'save') {
        expect(port.committed()).toEqual(pa);
        expect(port.pending(identity)).toEqual(pa);
        expect(saved).toBe(port.receipts.at(-1));
        throw failure;
      }
    });
    const { tx, port, identity } = fixture({ publish });
    const owner = seed(tx);
    tx.manual(owner, (view) => view.run(put('A')));
    const discard = vi.fn();
    tx.stage(owner, { outputId: 'a', discard });
    const bind = vi.fn((view: TestWorkspaceView, epoch: WorkspaceEpoch) => {
      if (bind.mock.calls.length > 1 && phase === 'scope rebase') {
        const saved = port.receipts.at(-1)!;
        expect('epoch' in saved && saved.epoch).not.toBe(epoch);
        expect(port.committed()).toEqual(pa);
        view.run(put('NEW'));
        expect(port.pending(identity)?.rows.map(({ id }) => id)).toEqual(['A', 'NEW', 'P']);
        throw failure;
      }
      return { finish: vi.fn(), abort: vi.fn() };
    });
    const { scope } = kind(tx.openScope(owner, bind), 'opened');
    const epoch = bind.mock.calls[0]![1];
    port.failRebase = phase === 'port rebase';
    const terminal = kind(tx.checkpoint(owner, 'save', explicit), 'terminal');
    expect(terminal).toEqual({
      kind: 'terminal',
      fault: {
        kind: 'failed',
        cause: phase === 'port rebase' ? new Error('injected rebase failure') : failure,
      },
      receipt: receipt(identity, epoch, 2, 'save', 'root', 1, '2', ['a']),
    });
    expect(terminal.receipt).toBe(port.receipts[1]);
    expect(port.calls.slice(-3)).toEqual(['commit', 'rebase', 'discard-fault']);
    expect(port.committed()).toEqual(pa);
    expect(port.pending(identity)).toBeUndefined();
    expect(discard).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledTimes(phase === 'publication' ? 2 : 1);
    const calls = [...port.calls];
    expect(tx.checkpoint(owner, 'save', explicit)).toBe(terminal);
    expect(tx.abortScope(owner, scope)).toEqual({ kind: 'ignored' });
    expect(port.calls).toEqual(calls);
    expect(manual(tx, kind(tx.borrow('next'), 'owned').owner)).toEqual(pa);
  },
);

test('waiting yields the right; foreign or obsolete approval cannot consume it, and other Session writes do not advance it', () => {
  const { port, tx, identity } = fixture();
  const owner = seed(tx);
  tx.manual(owner, (view) => view.run(put('A')));
  const step = { stepId: 'step', approvalId: 'approval', revision: 'offer revision' };
  const { retained } = kind(tx.wait(owner, step), 'waiting');
  expect(() => manual(tx, owner)).toThrow('No active manual transaction use-right');
  const other = session('other');
  port.create(other);
  const txB = new ApplicationTransactionCoordinator(port, other);
  const b = kind(txB.borrow('other-owner'), 'owned').owner;
  expect(manual(txB, b)).toEqual(p);
  txB.manual(b, (view) => view.run(put('S')));
  kind(txB.checkpoint(b, 'other-commit', explicit), 'committed');
  expect(port.pending(identity)).toEqual(pa);
  const ps = data(
    [
      ['P', 'P', 1],
      ['S', 'S', 3],
    ],
    [
      [1, 'P', null, 'P'],
      [3, 'S', null, 'S'],
    ],
  );
  expect(port.committed()).toEqual(ps);
  expect(port.resume({ ...retained, ...step, session: other, ownerId: 'root' })).toEqual({
    kind: 'refused',
    reason: 'foreign',
  });
  expect(port.resume({ ...retained, ...step, session: identity, ownerId: 'wrong' })).toEqual({
    kind: 'refused',
    reason: 'foreign',
  });
  expect(tx.resume(owner, { ...step, epoch: retained.epoch, approvalId: 'wrong' })).toEqual({
    kind: 'refused',
    reason: 'stale',
  });
  expect(tx.resume(owner, { ...step, epoch: retained.epoch, revision: 'wrong' })).toEqual({
    kind: 'refused',
    reason: 'stale',
  });
  expect(kind(tx.resume(owner, { ...step, epoch: retained.epoch }), 'resumed').epoch).toBe(
    retained.epoch,
  );
  expect(tx.resume(owner, { ...step, epoch: retained.epoch })).toEqual({
    kind: 'refused',
    reason: 'stale',
  });
  expect(manual(tx, owner)).toEqual(pa);

  const parked = kind(tx.wait(owner, step), 'waiting');
  const next = kind(tx.borrow('same Session turn'), 'owned');
  expect(manual(tx, next.owner)).toEqual(pa);
  kind(tx.rewind(next.owner), 'rewound');
  kind(tx.retire(next.owner), 'returned');
  expect(tx.resume(owner, { ...step, epoch: parked.retained.epoch })).toEqual({
    kind: 'refused',
    reason: 'stale',
  });
  expect(tx.retire(owner)).toEqual({ kind: 'refused', reason: 'stale' });
  expect(port.pending(identity)).toEqual(ps);
  expect(port.committed()).toEqual(ps);
});

test('failed resume discards pending SQL and output before a new use-right and preserves the receipt', () => {
  const publish = vi.fn();
  const { port, tx, identity } = fixture({ publish });
  const { owner, epoch } = kind(tx.borrow('root'), 'owned');
  tx.manual(owner, (view) => view.run(put('P')));
  const discardPrefix = vi.fn();
  tx.stage(owner, { outputId: 'prefix-bytes', discard: discardPrefix });
  const prefix = tx.checkpoint(owner, 'prefix', explicit);
  const saved = receipt(identity, epoch, 1, 'prefix', 'root', 1, '1', ['prefix-bytes']);
  expect(prefix).toEqual({ kind: 'committed', receipt: saved });

  tx.manual(owner, (view) => view.run(put('A')));
  const pendingOutput = new Map([['pending-A', 'bytes for A']]);
  const discard = vi.fn(() => {
    pendingOutput.delete('pending-A');
  });
  tx.stage(owner, { outputId: 'pending-A', discard });
  const step = { stepId: 'step', approvalId: 'approval', revision: 'row revision' };
  const { retained } = kind(tx.wait(owner, step), 'waiting');
  expect(port.pending(identity)).toEqual(pa);
  expect(port.committed()).toEqual(p);
  port.failResume = true;
  expect(tx.resume(owner, { ...step, epoch: retained.epoch, revision: 'incorrect' })).toEqual({
    kind: 'refused',
    reason: 'stale',
  });
  expect(port.pending(identity)).toEqual(pa);
  expect(pendingOutput.get('pending-A')).toBe('bytes for A');

  const calls = port.calls.length;
  expect(tx.resume(owner, { ...step, epoch: retained.epoch })).toEqual({
    kind: 'terminal',
    fault: { kind: 'failed', cause: new Error('injected resume failure') },
  });
  expect(port.pending(identity)).toBeUndefined();
  expect(port.committed()).toEqual(p);
  expect(pendingOutput.size).toBe(0);
  expect(discard).toHaveBeenCalledTimes(1);
  expect(discardPrefix).not.toHaveBeenCalled();
  expect(port.receipts).toEqual([saved]);
  expect(publish.mock.calls).toEqual([[saved]]);
  expect(tx.checkpoint(owner, 'prefix', explicit)).toBe(prefix);
  expect(tx.resume(owner, { ...step, epoch: retained.epoch })).toEqual({
    kind: 'refused',
    reason: 'stale',
  });
  expect(port.calls.slice(calls)).toEqual(['resume']);
  const next = kind(tx.borrow('next'), 'owned');
  expect(next.epoch).not.toBe(retained.epoch);
  expect(manual(tx, next.owner)).toEqual(p);
  expect(kind(tx.checkpoint(next.owner, 'empty', explicit), 'committed').receipt).toEqual(
    receipt(identity, next.epoch, 2, 'empty', 'next', 0, '1'),
  );
});

test.each(['fault discard', 'commit'] as const)(
  '%s expires older waits without fencing the current Session',
  (invalidate) => {
    const { port, tx, identity } = fixture();
    const a = seed(tx);
    tx.manual(a, (view) => view.run(put('A')));
    const step = { stepId: 'A reply' };
    const { retained } = kind(tx.wait(a, step), 'waiting');
    const b = kind(tx.borrow('B'), 'owned');
    expect(b.epoch).toBe(retained.epoch);
    expect(manual(tx, b.owner)).toEqual(pa);
    if (invalidate === 'fault discard') {
      tx.manual(b.owner, (view) => view.run(put('B')));
      const fault = { kind: 'failed', cause: new Error('B failed') } as const;
      expect(tx.failOwner(b.owner, fault)).toEqual({ kind: 'terminal', fault });
      expect(port.pending(identity)).toBeUndefined();
      expect(port.committed()).toEqual(p);
    } else {
      kind(tx.checkpoint(b.owner, 'commit', explicit), 'committed');
      kind(tx.retire(b.owner), 'returned');
      expect(port.committed()).toEqual(pa);
    }

    const calls = [...port.calls];
    expect(tx.retire(a)).toEqual({ kind: 'refused', reason: 'stale' });
    expect(tx.resume(a, { ...step, epoch: retained.epoch })).toEqual({
      kind: 'refused',
      reason: 'stale',
    });
    expect(port.calls).toEqual(calls); // coordinator must not call the port for expired waits
    const next = kind(tx.borrow('next'), 'owned');
    expect(next.epoch).not.toBe(retained.epoch);
    const current = invalidate === 'fault discard' ? p : pa;
    expect(manual(tx, next.owner)).toEqual(current);
    // Even a late cleanup at the port is harmless after invalidation. It must not
    // implicitly return the successor's active use or report ownership loss.
    expect(port.returnBorrow(retained)).toEqual({ kind: 'returned' });
    expect(manual(tx, next.owner)).toEqual(current);
    expect(
      kind(tx.checkpoint(next.owner, 'next-empty', explicit), 'committed').receipt.changedRows,
    ).toBe(0);
    expect(port.committed()).toEqual(current);
  },
);

test.each(['resume child', 'retire parked stack'] as const)(
  'nested wait can %s without using stale physical handles or settling pending work',
  (action) => {
    const { port, tx, identity } = fixture();
    const root = seed(tx);
    const trace: string[] = [];
    const { scope: outer } = kind(tx.openScope(root, bindings('outer', trace)), 'opened');
    const { owner: child } = kind(tx.borrow('child', root), 'owned');
    const { scope: inner } = kind(tx.openScope(child, bindings('inner', trace)), 'opened');
    tx.manual(child, (view) => view.run(put('A')));
    const step = { stepId: 'child reply' };
    const {
      retained: { epoch },
    } = kind(tx.wait(child, step), 'waiting');
    expect(tx.borrow('other root')).toEqual({ kind: 'refused', reason: 'busy' });
    expect(tx.finishScope(child, inner)).toEqual({ kind: 'refused', reason: 'stale' });
    expect(tx.abortScope(root, outer)).toEqual({ kind: 'ignored' });
    expect(port.committed()).toEqual(p);
    expect(port.pending(identity)).toEqual(pa);
    trace.length = 0;
    if (action === 'resume child') {
      kind(tx.resume(child, { ...step, epoch }), 'resumed');
      kind(tx.finishScope(child, inner), 'closed');
      kind(tx.retire(child), 'returned');
      expect(manual(tx, root)).toEqual(pa);
      kind(tx.retire(root), 'returned');
      expect(trace).toEqual(['finish inner', 'quiesce outer', 'quiesce outer', 'finish outer']);
    } else {
      kind(tx.retire(child), 'returned');
      expect(trace).toEqual(['quiesce inner', 'quiesce outer', 'finish inner', 'finish outer']);
    }
    expect(port.committed()).toEqual(p);
    expect(port.pending(identity)).toEqual(pa);
    expect(port.receipts).toHaveLength(1);
    expect(tx.resume(child, { ...step, epoch })).toEqual({ kind: 'refused', reason: 'stale' });
    expect(tx.abortScope(root, outer)).toEqual({ kind: 'ignored' });
    expect(manual(tx, kind(tx.borrow('next'), 'owned').owner)).toEqual(pa);
  },
);

test('S12d cancel aborts an exact parked savepoint but preserves the prior pending epoch', () => {
  const { port, tx, identity } = fixture();
  const root = seed(tx);
  tx.manual(root, (view) => view.run(put('A')));
  const trace: string[] = [];
  const { owner: child } = kind(tx.borrow('child', root), 'owned');
  const bind = bindings('child', trace);
  kind(
    tx.openScope(child, (view, epoch) => ({ ...bind(view, epoch), abortOnRetire: true })),
    'opened',
  );
  tx.manual(child, (view) => view.run(put('P', 'abandoned')));
  const wait = { stepId: 'dialog' };
  const { retained } = kind(tx.wait(child, wait), 'waiting');
  kind(tx.retire(child, true), 'returned');
  expect(trace).toContain('abort child');
  expect(port.pending(identity)).toEqual(pa);
  expect(port.committed()).toEqual(p);
  expect(port.receipts).toHaveLength(1);
  expect(tx.resume(child, { ...wait, epoch: retained.epoch })).toEqual({
    kind: 'refused',
    reason: 'stale',
  });
  expect(manual(tx, kind(tx.borrow('successor'), 'owned').owner)).toEqual(pa);
});

test('retiring a nested wait returns the attached execution to its live parent scope', () => {
  const { port, tx, identity } = fixture();
  const parent = seed(tx);
  const trace: string[] = [];
  const { scope: outer } = kind(tx.openScope(parent, bindings('parent', trace)), 'opened');
  tx.manual(parent, (view) => view.run(put('A')));
  const { owner: child } = kind(tx.borrow('child', parent, true), 'owned');
  const bind = bindings('child', trace);
  kind(
    tx.openScope(child, (view, epoch) => ({ ...bind(view, epoch), abortOnRetire: true })),
    'opened',
  );
  const { owner: leaf } = kind(tx.borrow('nested call', child), 'owned');
  kind(tx.openScope(leaf, bindings('nested_call', trace)), 'opened');
  tx.manual(leaf, (view) => view.run(put('P', 'abandoned')));
  const step = { stepId: 'nested dialog' };
  const { retained } = kind(tx.wait(leaf, step), 'waiting');

  kind(tx.retire(leaf, true), 'returned');
  expect(trace).toContain('abort child');
  expect(trace).not.toContain('finish parent');
  expect(tx.scopeState(parent, outer)).toBe('active');
  expect(tx.resume(leaf, { ...step, epoch: retained.epoch })).toEqual({
    kind: 'refused',
    reason: 'stale',
  });
  expect(tx.retire(child, true)).toEqual({ kind: 'refused', reason: 'stale' });
  expect(manual(tx, parent)).toEqual(pa);
  expect(port.pending(identity)).toEqual(pa);
  expect(port.committed()).toEqual(p);
  expect(port.receipts).toHaveLength(1);
  kind(tx.retire(parent), 'returned');
});

test.each(['active', 'parked'] as const)(
  'abandoning an %s execution unwinds nested scopes inner-first without touching its lender',
  (mode) => {
    const { tx, port, identity } = fixture();
    const parent = seed(tx);
    tx.manual(parent, (view) => view.run(put('A')));
    const trace: string[] = [];
    const { owner: child } = kind(tx.borrow('attached', parent, true), 'owned');
    const { scope: projection } = kind(
      tx.openScope(child, bindings('projection', trace)),
      'opened',
    );
    const evaluator = bindings('evaluator', trace);
    const { scope: evaluation } = kind(
      tx.openScope(child, (view, epoch) => ({
        ...evaluator(view, epoch),
        abortOnRetire: true,
      })),
      'opened',
    );
    tx.manual(child, (view) => view.run(put('P', 'abandoned')));
    const { owner: leaf } = kind(tx.borrow('inline', child), 'owned');
    const inline = bindings('inline', trace);
    kind(
      tx.openScope(leaf, (view, epoch) => ({ ...inline(view, epoch), abortOnRetire: true })),
      'opened',
    );
    if (mode === 'parked') {
      const wait = { stepId: 'dialog' };
      const { retained } = kind(tx.wait(leaf, wait), 'waiting');
      expect(tx.abandonPresentation('wrong-step')).toEqual({ kind: 'refused', reason: 'stale' });
      kind(tx.abandonPresentation(wait.stepId), 'returned');
      expect(tx.resume(leaf, { ...wait, epoch: retained.epoch })).toEqual({
        kind: 'refused',
        reason: 'stale',
      });
    } else kind(tx.abandonExecution(leaf), 'returned');
    expect(trace.filter((entry) => /^(abort|finish) /.test(entry))).toEqual([
      'abort inline',
      'abort evaluator',
      'finish projection',
    ]);
    expect(tx.scopeState(child, projection)).toBe('ended');
    expect(tx.scopeState(child, evaluation)).toBe('ended');
    expect(tx.abandonExecution(child)).toEqual({ kind: 'refused', reason: 'stale' });
    expect(manual(tx, parent)).toEqual(pa);
    expect(port.pending(identity)).toEqual(pa);
    expect(port.committed()).toEqual(p);
    expect(port.receipts).toHaveLength(1);
    kind(tx.retire(parent), 'returned');
  },
);

test('abandonment surfaces a real scope abort fault and fences the work image', () => {
  const { tx, port, identity } = fixture();
  const owner = seed(tx);
  tx.manual(owner, (view) => view.run(put('A')));
  const cause = new Error('physical savepoint cleanup failed');
  kind(
    tx.openScope(owner, () => ({
      finish() {},
      abort() {
        throw cause;
      },
      abortOnRetire: true,
    })),
    'opened',
  );
  expect(tx.abandonExecution(owner)).toEqual({
    kind: 'terminal',
    fault: { kind: 'failed', cause },
  });
  expect(tx.activeEpoch(owner)).toBeUndefined();
  expect(port.pending(identity)).toBeUndefined();
  expect(port.committed()).toEqual(p);
  expect(port.receipts).toHaveLength(1);
});

test.each(['intermediate', 'lender', 'final'] as const)(
  'classifies a %s borrow return failure by whether scope work finished',
  (stage) => {
    const { tx, port } = fixture();
    const root = seed(tx);
    const trace: string[] = [];
    kind(tx.openScope(root, bindings('root', trace)), 'opened');
    const { owner: child } = kind(
      tx.borrow('inline', root, stage === 'lender' ? true : undefined),
      'owned',
    );
    kind(tx.openScope(child, bindings('inline', trace)), 'opened');
    const cause = new Error('borrow return failed');
    const release = port.returnBorrow.bind(port);
    const workspacePort: Pick<SessionWorkspacePort<TestWorkspaceView>, 'returnBorrow'> = port;
    const returns = vi.spyOn(workspacePort, 'returnBorrow');
    if (stage === 'final') returns.mockImplementationOnce(release);
    returns.mockReturnValueOnce({ kind: 'failed', cause });

    expect(tx.abandonExecution(child)).toEqual({
      kind: 'terminal',
      fault: { kind: 'failed', cause },
      ...(stage === 'final' && { retirementScopesCompleted: true }),
    });
    expect(trace.filter((entry) => entry.startsWith('finish '))).toEqual(
      stage === 'final' ? ['finish inline', 'finish root'] : ['finish inline'],
    );
    expect(port.committed()).toEqual(p);
    expect(port.receipts).toHaveLength(1);
  },
);

test('independent operators read committed data, return one DML receipt and participate in write-target conflict checks', () => {
  const { tx, port, identity } = fixture();
  const owner = seed(tx);
  tx.manual(owner, (view) => view.run(put('P', 'manual')));
  const local = data(
    [['P', 'manual', 2]],
    [
      [1, 'P', null, 'P'],
      [2, 'P', 'P', 'manual'],
    ],
  );
  expect(manual(tx, owner)).toEqual(local);
  expect(tx.independent(owner, 'session-read', read)).toEqual({ kind: 'executed', result: p });
  const statement = tx.independent(owner, 'session-write', put('P', 'independent'));
  expect(statement).toEqual({
    kind: 'executed',
    result: { count: 1 },
    receipt: {
      id: 'receipt-2',
      session: identity,
      statementId: 'session-write',
      changedRows: 1,
      auditRows: 1,
      revision: '2',
      outputIds: [],
    },
  });
  expect(tx.independent(owner, 'session-write', put('P', 'independent'))).toBe(statement);
  const durable = data(
    [['P', 'independent', 3]],
    [
      [1, 'P', null, 'P'],
      [3, 'P', 'P', 'independent'],
    ],
  );
  expect(port.committed()).toEqual(durable);
  kind(tx.checkpoint(owner, 'depends-on-P', explicit), 'merge-conflict');
  expect(port.pending(identity)).toEqual(local);
  kind(tx.retire(owner), 'returned'); // does not settle the conflicted epoch
  const next = kind(tx.borrow('next'), 'owned').owner;
  expect(manual(tx, next)).toEqual(local);
  kind(tx.rewind(next), 'rewound');
  expect(manual(tx, next)).toEqual(durable);
  expect(port.committed()).toEqual(durable);
  expect(port.receipts).toHaveLength(2);
});

test('non-interactive checkpoint discards a conflicting tail instead of parking for retry', () => {
  const { tx, port, identity } = fixture();
  const root = seed(tx);
  tx.manual(root, (view) => view.run(put('P', 'pending')));
  const { owner: child } = kind(tx.borrow('child', root), 'owned');
  tx.manual(child, (view) => view.run(put('child-row')));
  kind(tx.independent(child, 'competitor', put('P', 'durable')), 'executed');
  const conflict = kind(tx.checkpoint(child, 'external', explicit, true), 'terminal');
  expect(conflict.fault).toMatchObject({
    kind: 'failed',
    cause: expect.objectContaining({ message: expect.stringContaining('競合') }),
  });
  expect(conflict.receipt).toBeUndefined();
  expect(tx.checkpoint(child, 'external', explicit, true)).toBe(conflict);
  const next = kind(tx.borrow('next', undefined), 'owned').owner;
  const durable = data(
    [['P', 'durable', 4]],
    [
      [1, 'P', null, 'P'],
      [4, 'P', 'P', 'durable'],
    ],
  );
  expect(manual(tx, next)).toEqual(durable);
  expect(port.committed()).toEqual(durable);
  expect(port.pending(identity)).toEqual(durable);
  expect(port.receipts).toHaveLength(2);
});

test('independent zero-row DML gets a receipt; reads and refusals do not', () => {
  const { port, tx, identity } = fixture();
  const owner = seed(tx);
  expect(tx.independent('startup', 'busy', del('P'))).toEqual({ kind: 'refused', reason: 'busy' });
  expect(tx.independent(owner, 'read', read)).toEqual({ kind: 'executed', result: p });
  expect(port.receipts).toHaveLength(1);
  const noChange = tx.independent(owner, 'zero', del('missing'));
  expect(noChange).toEqual({
    kind: 'executed',
    result: { count: 0 },
    receipt: {
      id: 'receipt-2',
      session: identity,
      statementId: 'zero',
      changedRows: 0,
      auditRows: 0,
      revision: '1',
      outputIds: [],
    },
  });
  expect(tx.independent(owner, 'zero', del('missing'))).toBe(noChange);
  expect(port.receipts).toHaveLength(2);
  expect(manual(tx, owner)).toEqual(p);
  expect(port.committed()).toEqual(p);
});

test('explicit end stops at conflict, then receipts precede closing work; forced discard runs no settlement', () => {
  const { tx, port, identity } = fixture();
  const owner = seed(tx);
  tx.manual(owner, (view) => view.run(put('A')));
  expect(tx.beginEnd('end')).toEqual({ kind: 'refused', reason: 'busy' });
  kind(tx.retire(owner), 'returned');
  const ending = kind(tx.beginEnd('end'), 'owned');
  expect(tx.finishEnd(ending.owner)).toEqual({ kind: 'refused', reason: 'stale' });
  port.forcedConflicts = 1;
  const conflict = kind(tx.checkpoint(ending.owner, 'end', explicitEnd), 'merge-conflict');
  expect(port.committed()).toEqual(p);
  expect(port.pending(identity)).toEqual(pa);
  expect(tx.borrow('ordinary')).toEqual({ kind: 'refused', reason: 'busy' });
  const committed = kind(tx.retryCheckpoint(ending.owner, 'end-retry', conflict), 'committed');
  expect(committed.receipt).toEqual(
    receipt(identity, ending.epoch, 2, 'end', 'end', 1, '2', [], 'explicit-end'),
  );
  // Only a host-side ordering probe. Retained S11 bindings/ERR and routes belong to W5/W6.
  expect(tx.independent(ending.owner, 'close-read', read)).toEqual({
    kind: 'executed',
    result: pa,
  });
  kind(tx.independent(ending.owner, 'close-write', put('S')), 'executed');
  tx.manual(ending.owner, (view) => view.run(put('ignored closing tail')));
  expect(tx.finishEnd(ending.owner)).toEqual({ kind: 'ended', receipt: committed.receipt });
  expect(tx.retryCheckpoint(ending.owner, 'end-retry', conflict)).toBe(committed);
  expect(tx.finishEnd(ending.owner)).toEqual({ kind: 'refused', reason: 'stale' });
  expect(
    new ApplicationTransactionCoordinator(port, identity).beginEnd('not reinitialized'),
  ).toEqual({ kind: 'refused', reason: 'missing' });

  const forciblyEnded = session('forced');
  port.create(forciblyEnded);
  const forced = new ApplicationTransactionCoordinator(port, forciblyEnded);
  const f = kind(forced.borrow('owner'), 'owned').owner;
  forced.manual(f, (view) => view.run(put('lost tail')));
  const parked = kind(forced.wait(f, { stepId: 'step' }), 'waiting');
  expect(forced.forceDiscard('recovery')).toEqual({ kind: 'discarded' });
  expect(forced.resume(f, { stepId: 'step', epoch: parked.retained.epoch })).toEqual({
    kind: 'refused',
    reason: 'stale',
  });
  expect(port.pending(forciblyEnded)).toBeUndefined();
  expect(port.commits).toHaveLength(3); // P, conflict, end retry
  expect(port.receipts).toHaveLength(3); // P, end, independent S
  expect(port.committed()).toEqual(
    data(
      [
        ['A', 'A', 2],
        ['P', 'P', 1],
        ['S', 'S', 3],
      ],
      [
        [1, 'P', null, 'P'],
        [2, 'A', null, 'A'],
        [3, 'S', null, 'S'],
      ],
    ),
  );
});

test('a preflight refusal or an explicitly classified terminal statement fault cannot be caught into a commit', () => {
  const failure = new Error('terminal host policy');
  const { tx, port, identity } = fixture({
    prepare: (checkpoint) => {
      if (checkpoint.checkpointId === 'preflight') throw failure;
    },
  });
  const owner = seed(tx);
  tx.manual(owner, (view) => view.run(put('A')));
  const fault = { kind: 'failed', cause: failure } as const;
  expect(tx.checkpoint(owner, 'preflight', explicit)).toEqual({ kind: 'terminal', fault });
  expect(port.commits).toHaveLength(1);
  expect(port.pending(identity)).toBeUndefined();
  expect(port.committed()).toEqual(p);
  const next = kind(tx.borrow('next'), 'owned').owner;
  tx.manual(next, (view) => view.run(put('still pending')));
  expect(tx.failOwner(next, fault)).toEqual({ kind: 'terminal', fault });
  expect(tx.checkpoint(next, 'catch commit', explicit)).toEqual({
    kind: 'refused',
    reason: 'stale',
  });
  expect(port.pending(identity)).toBeUndefined();
  expect(port.committed()).toEqual(p);
  expect(port.receipts).toHaveLength(1);
});

test('failed rewind and lost ownership fail closed; a stale right cannot settle or discard another turn', () => {
  const { tx, port, identity } = fixture();
  const owner = seed(tx);
  tx.manual(owner, (view) => view.run(put('A')));
  const discard = vi.fn();
  tx.stage(owner, { discard });
  port.failRewind = true;
  expect(tx.rewind(owner)).toEqual({
    kind: 'terminal',
    fault: { kind: 'failed', cause: new Error('injected rewind failure') },
  });
  expect(discard).toHaveBeenCalledTimes(1);
  expect(port.calls.slice(-2)).toEqual(['rewind', 'discard-fault']);
  expect(port.committed()).toEqual(p);
  expect(port.pending(identity)).toBeUndefined();

  const successor = kind(tx.borrow('next'), 'owned').owner;
  const oldUse = port.commits[0]!.use;
  expect(port.forceDiscard(identity, { kind: 'fault', use: oldUse })).toEqual({
    kind: 'ownership-lost',
  });
  expect(manual(tx, successor)).toEqual(p);
  port.forceDiscard(identity, { kind: 'lifecycle', reason: 'revocation' });
  expect(tx.rewind(successor)).toEqual({ kind: 'terminal', fault: { kind: 'ownership-lost' } });
  expect(port.calls.slice(-2)).toEqual(['discard-lifecycle', 'rewind']); // no stale cleanup action
  expect(port.committed()).toEqual(p);
  expect(port.receipts).toHaveLength(1);
});
