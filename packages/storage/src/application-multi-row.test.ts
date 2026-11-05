import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { javaDoubleString, type ExecutionState, type ExecutionReply } from '@xtea/model';
import { multiRowFixture } from '../../../tests/fixtures/multi-row';
import { ProjectStore } from './index';

function setup(
  prefix = 'Multi',
  count = 3,
  target: 'caller' | 'none' | 'self' = 'caller',
  configure?: (f: ReturnType<typeof multiRowFixture>) => void,
) {
  const f = multiRowFixture(prefix, count, target);
  configure?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-multi-'))),
    id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (parameters: Record<string, unknown> = {}) =>
    store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const query = (state: ExecutionState, q = {}) =>
    store.queryExecution(id, state.id, state.pending!.stepId, q, 'owner');
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  return { f, store, id, start, query, reply };
}
const select = (records: { key: Record<string, string | null>; revision: string }[]) =>
  records.map(({ key, revision }) => ({ key, revision }));

test.each(['Multi', 'Different'])(
  'RETURN_ROWS boxes float columns at the reply boundary without changing stored decimals (%s)',
  async (prefix) => {
    const f = setup(prefix);
    let state = await f.start();
    const page = f.query(state);
    expect(page.total).toBe(3);
    const input = {
      action: 'returnRows' as const,
      selections: select([page.records[2]!, page.records[0]!]),
      values: { [f.f.table.id + '.LABEL']: 'forged' },
    };
    const previous = state;
    state = await f.reply(state, input);
    expect(state.status, state.error).toBe('completed');
    expect(state.commits).toBe(1);
    expect(state.result).toMatchObject({
      RETURN_CODE: '10',
      CONTEXT: 'keep',
      [f.f.table.id + '.ID']: '1<ListSeparator>3',
      [f.f.table.id + '.LABEL']: 'row1<ListSeparator>row3',
      [f.f.table.id + '.AMOUNT']: '1.0E18<ListSeparator>0.0',
    });
    expect(state.result).not.toHaveProperty('RETURN_TO');
    const raw = f.store.applicationList(f.id, f.f.selection.id, {}, 'owner').records[0]!;
    expect(raw.replyValues?.[f.f.table.id + '.AMOUNT']).toBe('999999999999999999.99');
    expect(await f.reply(previous, input)).toEqual(state);
    expect(f.store.applicationList(f.id, f.f.selection.id, {}, 'owner').total).toBe(3);
  },
);

test.each(['two', 'empty-values', 'self', 'repeat'])(
  'multiple return/retained window matches original action probe: %s',
  async (scenario) => {
    const original = JSON.parse(
      readFileSync(
        new URL('../../../docs/inventory/driver-multi-row-reference.json', import.meta.url),
        'utf8',
      ),
    );
    expect(original.binary.xf100MultiRows).toEqual(original.pinned.xf100MultiRows);
    const expected = original.binary.xf100MultiRows.find(
      (item: { case: string }) => item.case === scenario,
    );
    const f = setup('Probe', 3, scenario === 'self' ? 'self' : 'none');
    let state = await f.start({ EMPTY: scenario === 'empty-values' });
    const page = f.query(state);
    state = await f.reply(state, {
      action: 'returnRows',
      selections: select([page.records[2]!, page.records[0]!]),
    });
    expect(state.status, state.error).toBe('waiting');
    expect(state.commits).toBe(0);
    expect(state.pending?.dialog.kind).toBe('selection');
    if (state.pending?.dialog.kind === 'selection')
      expect(state.pending.dialog.selected).toHaveLength(2);
    if (scenario === 'repeat')
      state = await f.reply(state, {
        action: 'returnRows',
        selections: select([page.records[1]!]),
      });
    state = await f.reply(state, { cancel: true });
    expect(state.status, state.error).toBe('completed');
    expect(state.commits).toBe(1);
    const actual = Object.fromEntries(
      Object.entries(state.result!)
        .filter(
          ([key]) => key.startsWith(f.f.table.id + '.') || ['RETURN_CODE', 'CONTEXT'].includes(key),
        )
        .map(([key, value]) => [key.replace(f.f.table.id + '.', 'ROWS.'), value]),
    );
    // The native probe injected a String columnMap rather than running XF100_Column's
    // SQL read. With a real column, the original boxes Double before RETURN_ROWS.
    const originalAmount = String(expected.afterExit['ROWS.AMOUNT']);
    expect(actual).toEqual({
      ...expected.afterExit,
      'ROWS.AMOUNT': originalAmount
        .split('<ListSeparator>')
        .map((part) => javaDoubleString(Number(part)))
        .join('<ListSeparator>'),
    });
  },
);

test('multiple selection crosses pages, validates server offers and clears them when filters change', async () => {
  const f = setup('Pages', 65);
  const state = await f.start();
  const first = f.query(state, { readAll: true });
  const second = f.query(state, { offset: '50' });
  expect(second.records).toHaveLength(15);
  for (const selections of [
    [],
    select([first.records[0]!, first.records[0]!]),
    [{ key: { ID: '999' }, revision: first.records[0]!.revision }],
    [{ key: first.records[0]!.key, revision: 'stale' }],
  ])
    expect(() => f.reply(state, { action: 'returnRows', selections })).toThrow();
  const done = await f.reply(state, {
    action: 'returnRows',
    selections: select([second.records[1]!, first.records[0]!]),
  });
  expect(done.status, done.error).toBe('completed');
  expect(done.result?.[f.f.table.id + '.ID']).toBe('1<ListSeparator>52');
  const another = await f.start();
  const page = f.query(another);
  f.query(another, { search: 'row2' });
  expect(() =>
    f.reply(another, { action: 'returnRows', selections: select([page.records[0]!]) }),
  ).toThrow('選び直して');
  await f.store.cancelExecution(f.id, another.id, 'owner');
});

test('closing before a return keeps code 00; whole-run cancellation rolls back provisional rows', async () => {
  for (const close of [true, false]) {
    const f = setup('Close');
    const state = await f.start();
    f.query(state);
    const done = close
      ? await f.reply(state, { cancel: true })
      : await f.store.cancelExecution(f.id, state.id, 'owner');
    expect(done.status, done.error).toBe(close ? 'completed' : 'cancelled');
    if (close) expect(done.result?.RETURN_CODE).toBe('00');
    expect(f.store.applicationList(f.id, f.f.selection.id, {}, 'owner').total).toBe(close ? 3 : 0);
  }
});

test('MENU return preserves its target and commits the selected list before the parent resumes', async () => {
  const f = setup('Target', 3, 'none');
  const state = await f.start({ RETURN_TO: 'MENU' });
  const page = f.query(state);
  const done = await f.reply(state, {
    action: 'returnRows',
    selections: select([page.records[0]!]),
  });
  expect(done.status, done.error).toBe('completed');
  expect(done.result?.RETURN_TO).toBe('MENU');
  expect(f.store.applicationList(f.id, f.f.selection.id, {}, 'owner').total).toBe(3);
});

test('read-rule writes in a later read block invalidate earlier cached selections', async () => {
  const f = setup('Writes', 65, 'caller', (m) => {
    m.selection.attributes.InitialReadCount = '50';
    m.selection.scripts = [
      {
        id: 'change',
        name: 'change',
        event: 'AR',
        phase: 'BR()',
        attributes: {},
        text: `
      if(Number(${m.table.id}_ID.value)===51) {
        var op=instance.createTableOperator('Update','${m.table.id}');op.addKeyValue('ID',1);op.setValueOf('LABEL','changed');op.execute();
      }
    `,
      },
    ];
  });
  const state = await f.start();
  const first = f.query(state);
  f.query(state, { offset: 50, more: true });
  expect(() =>
    f.reply(state, { action: 'returnRows', selections: select([first.records[0]!]) }),
  ).toThrow('選び直して');
  await f.store.cancelExecution(f.id, state.id, 'owner');
  expect(f.store.applicationList(f.id, f.f.selection.id, {}, 'owner').total).toBe(0);
});

test('DB NULL decimals return the original read sentinel without changing the stored NULL', async () => {
  const f = setup('Nulls', 3, 'caller', (m) => {
    m.root.scripts[0]!.text = m.root.scripts[0]!.text.replace(
      "id===1?'999999999999999999.99':'0'",
      'null',
    );
  });
  const state = await f.start(),
    page = f.query(state);
  expect(page.records[0]!.values[f.f.table.id + '.AMOUNT']).toBeNull();
  const done = await f.reply(state, {
    action: 'returnRows',
    selections: select([page.records[0]!, page.records[1]!]),
  });
  expect(done.status, done.error).toBe('completed');
  expect(done.result?.[f.f.table.id + '.AMOUNT']).toBe('0.0<ListSeparator>0.0');
  expect(
    f.store.applicationList(f.id, f.f.selection.id, {}, 'owner').records[0]!.values[
      f.f.table.id + '.AMOUNT'
    ],
  ).toBeNull();
});

test('explicit script NULL on a text column fails without consuming the pending selection', async () => {
  const f = setup('ScriptNull', 3, 'caller', (m) => {
    m.selection.scripts = [
      {
        id: 'null',
        name: 'null',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `${m.table.id}_LABEL.value=null;`,
      },
    ];
  });
  const state = await f.start(),
    page = f.query(state);
  expect(() =>
    f.reply(state, { action: 'returnRows', selections: select([page.records[0]!]) }),
  ).toThrow('ルールがNULL');
  expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
  await f.store.cancelExecution(f.id, state.id, 'owner');
});
