import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { newFunction, type ExecutionState, type BatchDialog } from '@xtea/model';
import { filterGroupsFixture } from '../../../tests/fixtures/filter-groups';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { RuleExecution } from './application-rule-execution';
import { bindSession, newRuntimeSession } from './application-session';

function setup(prefix: string, configure: (f: ReturnType<typeof filterGroupsFixture>) => void) {
  const f = filterGroupsFixture(prefix);
  configure(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-filter-review-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  const reloaded = store.application(id);
  expect(reloaded.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
  expect(
    reloaded.definition.documents[0]!.functions.find((fn) => fn.id === f.list.id)!.filters,
  ).toEqual(f.list.filters);
  store.applyApplication(id, 1, prefix);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const rows = quote(physicalTable(db, prefix, f.table.id));
  const parents = quote(physicalTable(db, prefix, f.header.id));
  for (const owner of ['A', 'B']) {
    db.prepare('INSERT INTO ' + parents + ' (TENANT,CODE,TITLE) VALUES (?,?,?)').run(
      2026,
      owner.padEnd(8),
      owner === 'A' ? 'Alpha Plan' : 'Other Plan',
    );
    const insert = db.prepare(
      'INSERT INTO ' + rows + ' (YEAR,OWNER,SEQ,LABEL,COST,DAY,STAMP) VALUES (?,?,?,?,?,?,?)',
    );
    for (let seq = 0; seq <= 65; seq++)
      insert.run(
        2026,
        owner.padEnd(8),
        seq,
        'row' + seq,
        seq % 2 ? '-1.00' : '0.00',
        '2028-02-29',
        '2028-02-29 12:30:00',
      );
  }
  const ordinary = (offset = 0) => store.applicationList(id, f.list.id, { offset });
  const start = (parameters: Record<string, string> = {}) =>
    store.startExecution(
      id,
      f.list.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const refresh = randomUUID();
  const retained = async (state: ExecutionState, offset = 0) => {
    const query = { search: '', direction: 'asc' as const, offset, refresh };
    if (f.list.type === 'XF110') {
      const next = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, action: 'batchQuery', query },
        'owner',
      );
      expect(next.status, next.error).toBe('waiting');
      return { state: next, page: (next.pending!.dialog as BatchDialog).page! };
    }
    return {
      state,
      page: store.queryExecution(id, state.id, state.pending!.stepId, query, 'owner'),
    };
  };
  return { ...f, store, id, db, rows, ordinary, start, retained };
}

for (const mode of ['COLUMNS', 'RETURN_ROWS'])
  test.each([
    { label: 'plain', type: 'VARCHAR' as const, input: 'held' },
    { label: 'whitespace', type: 'VARCHAR' as const, input: '  held  ' },
    { label: 'CHAR', type: 'CHAR' as const, input: '  held  ' },
  ])(
    'RV-01 final REFLECT $label synchronizes display/guest/reply and cached-page actual ' +
      mode +
      ' reply',
    async ({ label, type, input }) => {
      const f = setup('Reply' + mode + label, (f) => {
        f.table.fields.find((field) => field.id === 'INPUT')!.type = type;
        f.list.columns = [f.filter('INPUT', 'input')];
        f.list.filters = [f.filter('INPUT', 'reflect', `REFLECT,VALUE(${input})`)];
        f.list.attributes.ParmType = 'COLUMNS';
        if (mode === 'RETURN_ROWS')
          f.list.buttons = [{ caption: 'return', action: 'RETURN_ROWS', number: '4' }];
      });
      try {
        const ordinary = f.ordinary(50);
        expect(ordinary.total).toBe(130);
        expect(ordinary.records.every((row) => row.values[f.table.id + '.INPUT'] === 'held')).toBe(
          true,
        );
        expect(
          ordinary.records.every((row) => row.replyValues?.[f.table.id + '.INPUT'] === 'held'),
        ).toBe(true);
        let state = await f.start(mode === 'RETURN_ROWS' ? { RETURN_TO: 'MENU' } : {});
        await f.retained(state);
        await f.retained(state, 100);
        const cached = await f.retained(state, 50);
        const row = cached.page.records[0]!;
        expect(row.values[f.table.id + '.INPUT']).toBe('held');
        expect(row.replyValues?.[f.table.id + '.INPUT']).toBe('held');
        // These are live guest getters in AR(project) and AR(), not a display overlay.
        expect(row.values[f.table.id + '.TRACE']).toBe(
          'primary:blank|refer:held|terminal:held:rule',
        );
        const selection = { key: row.key, revision: row.revision };
        state = await f.store.replyExecution(
          f.id,
          state.id,
          {
            stepId: state.pending!.stepId,
            cancel: false,
            values: {},
            ...(mode === 'COLUMNS'
              ? { selection }
              : { action: 'selectionButton' as const, source: '0', selections: [selection] }),
          },
          'owner',
        );
        expect(state.status, state.error).toBe('completed');
        expect(state.result?.[f.table.id + '.INPUT']).toBe('held');
      } finally {
        f.db.close();
      }
    },
  );

for (const type of ['XF100', 'XF110'] as const)
  for (const reverse of [false, true])
    test(`RV-02 ${type} ordered comparison/reflection reverse=${reverse} ordinary and retained totals/pages`, async () => {
      const f = setup('Ordered' + type + reverse, (f) => {
        f.list.type = type;
        f.list.buttons = newFunction(f.list.id, f.table, type).buttons;
        const comparison = f.filter('project.TITLE', 'compare', 'EQ,VALUE(Alpha Plan)');
        const reflection = f.filter('project.TITLE', 'reflect', 'REFLECT,VALUE(Injected)');
        f.list.filters = reverse ? [reflection, comparison] : [comparison, reflection];
        f.table.scripts.find((script) => script.id === 'terminal')!.text +=
          " project_TITLE.value = 'Alpha Plan';";
      });
      try {
        const first = f.ordinary();
        const tail = f.ordinary(50);
        expect([first.total, tail.total]).toEqual(reverse ? [0, 0] : [65, 65]);
        expect([first.records.length, tail.records.length]).toEqual(reverse ? [0, 0] : [50, 15]);
        expect(
          [...first.records, ...tail.records].every(
            (row) =>
              row.values['project.TITLE'] === 'Injected' &&
              row.key.OWNER === 'A' &&
              row.key.SEQ !== '0',
          ),
        ).toBe(true);
        expect(new Set([...first.records, ...tail.records].map((row) => row.key.SEQ)).size).toBe(
          reverse ? 0 : 65,
        );
        let state = await f.start();
        const heldFirst = await f.retained(state);
        state = heldFirst.state;
        const heldTail = await f.retained(state, 50);
        state = heldTail.state;
        expect(heldFirst.page.records.map((row) => row.key)).toEqual(
          first.records.map((row) => row.key),
        );
        expect(heldTail.page.records.map((row) => row.key)).toEqual(
          tail.records.map((row) => row.key),
        );
        expect([heldFirst.page.total, heldTail.page.total]).toEqual(reverse ? [0, 0] : [65, 65]);
        const restored = await f.retained(state);
        expect(restored.page.records.map((row) => row.values['project.TITLE'])).toEqual(
          first.records.map(() => 'Injected'),
        );
        await f.store.cancelExecution(f.id, state.id, 'owner');
      } finally {
        f.db.close();
      }
    });

test.each([
  { reverse: false, target: 'project.TITLE', comparison: 'Alpha Plan' },
  { reverse: true, target: 'project.TITLE', comparison: 'Alpha Plan' },
  { reverse: false, target: 'INPUT', comparison: 'terminal rule' },
  { reverse: true, target: 'INPUT', comparison: 'terminal rule' },
])(
  'RV-02 XF300 ordinary/retained $target filter ordering reverse=$reverse preserves parent and pages',
  async ({ reverse, target, comparison: expected }) => {
    const f = setup('OrderedTab' + reverse + target.replace('.', ''), (f) => {
      const comparison = f.filter(target, 'compare', `EQ,VALUE(${expected})`);
      const reflection = f.filter(target, 'reflect', 'REFLECT,VALUE(Injected)');
      f.detail.filters = reverse ? [reflection, comparison] : [comparison, reflection];
      f.table.scripts.find((script) => script.id === 'terminal')!.text +=
        " project_TITLE.value = 'Alpha Plan';";
    });
    try {
      const reflectedSource = target.includes('.') ? target : f.table.id + '.' + target;
      const key = { TENANT: '2026', CODE: 'A' };
      const first = f.store.applicationDetail(f.id, f.inquiry.id, f.detail.id, key, {});
      const tail = f.store.applicationDetail(f.id, f.inquiry.id, f.detail.id, key, { offset: 50 });
      expect([first.total, tail.total, first.records.length, tail.records.length]).toEqual(
        reverse ? [0, 0, 0, 0] : [65, 65, 50, 15],
      );
      expect(
        [...first.records, ...tail.records].every(
          (row) =>
            row.values[reflectedSource] === 'Injected' &&
            row.key.OWNER === 'A' &&
            row.key.SEQ !== '0',
        ),
      ).toBe(true);
      let state = await f.store.startExecution(
        f.id,
        f.inquiry.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: key },
        'owner',
      );
      expect(state.status, state.error).toBe('waiting');
      expect(state.pending?.dialog.kind).toBe('header');
      for (const [offset, ordinary] of [
        [0, first],
        [50, tail],
        [0, first],
      ] as const) {
        state = await f.store.replyExecution(
          f.id,
          state.id,
          {
            stepId: state.pending!.stepId,
            cancel: false,
            values: {},
            action: 'headerQuery',
            query: { search: '', direction: 'asc', offset },
          },
          'owner',
        );
        expect(state.status, state.error).toBe('waiting');
        if (state.pending?.dialog.kind !== 'header') throw Error('header expected');
        expect(state.pending.dialog.page!.total).toBe(ordinary.total);
        expect(
          state.pending.dialog.page!.records.map((row) => [row.key, row.values[reflectedSource]]),
        ).toEqual(ordinary.records.map((row) => [row.key, row.values[reflectedSource]]));
      }
      await f.store.cancelExecution(f.id, state.id, 'owner');
    } finally {
      f.db.close();
    }
  },
);

for (const type of ['XF100', 'XF110'] as const)
  for (const reverse of [false, true])
    test(`RV-02 ${type} REFLECT never readies a terminal virtual at reference stages reverse=${reverse}, ordinary/retained pages`, async () => {
      const f = setup('VirtualStage' + type + reverse, (f) => {
        f.list.type = type;
        f.list.buttons = newFunction(f.list.id, f.table, type).buttons;
        const comparison = f.filter('INPUT', 'terminal comparison', 'EQ,VALUE(terminal rule)');
        const reflection = f.filter('INPUT', 'reflect', 'REFLECT,VALUE(held)');
        f.list.filters = reverse ? [reflection, comparison] : [comparison, reflection];
        // Visit a second reference too: REFLECT on the first stage must not
        // make an unread primary virtual ready at either reference boundary.
        f.table.references.push({
          ...structuredClone(f.table.references[0]!),
          id: 'peer',
          alias: 'peer',
        });
        f.table.scripts.push({
          id: 'peer-trace',
          name: '',
          event: 'AR',
          phase: 'AR(peer)',
          attributes: {},
          text: `${f.table.id}_TRACE.value += '|peer:' + ${f.table.id}_INPUT.value;`,
        });
      });
      try {
        const first = f.ordinary();
        const tail = f.ordinary(50);
        expect([first.total, tail.total, first.records.length, tail.records.length]).toEqual(
          reverse ? [0, 0, 0, 0] : [130, 130, 50, 50],
        );
        const pages = new Map([0, 50, 100].map((offset) => [offset, f.ordinary(offset)]));
        expect([...pages.values()].map((page) => page.records.length)).toEqual(
          reverse ? [0, 0, 0] : [50, 50, 30],
        );
        expect(
          new Set(
            [...pages.values()].flatMap((page) =>
              page.records.map((row) => JSON.stringify(row.key)),
            ),
          ).size,
        ).toBe(reverse ? 0 : 130);
        let state = await f.start();
        for (const offset of [0, 100, 50, 0]) {
          const ordinary = pages.get(offset)!;
          const held = await f.retained(state, offset);
          state = held.state;
          expect(held.page.total).toBe(reverse ? 0 : 130);
          expect(held.page.records.map((row) => row.key)).toEqual(
            ordinary.records.map((row) => row.key),
          );
          for (const row of held.page.records) {
            expect(row.values[f.table.id + '.INPUT']).toBe('held');
            expect(row.replyValues?.[f.table.id + '.INPUT']).toBe('held');
            expect(row.values[f.table.id + '.TRACE']).toBe(
              'primary:blank|refer:held|peer:held|terminal:held:rule',
            );
          }
        }
        await f.store.cancelExecution(f.id, state.id, 'owner');
      } finally {
        f.db.close();
      }
    });

test.each([
  { type: 'VARCHAR' as const, input: '\t  held  \r\n', expected: 'held' },
  { type: 'CHAR' as const, input: '  held'.padEnd(100), expected: 'held' },
  { type: 'VARCHAR' as const, input: ' \u00a0held\u00a0 ', expected: '\u00a0held\u00a0' },
  { type: 'BIGINT' as const, input: '9007199254740993', expected: '9007199254740993' },
  { type: 'DECIMAL' as const, input: '10000000000000000.25', expected: '10000000000000000.25' },
])(
  'RV-01/RV-02 $type guest setter transfer preserves controls and separates REFLECT from rule readiness',
  ({ type, input, expected }) => {
    const f = setup('GuestReflection' + type, (f) => {
      const field = f.table.fields.find((field) => field.id === 'INPUT')!;
      field.type = type;
      if (type === 'BIGINT' || type === 'DECIMAL') {
        field.size = 20;
        field.scale = type === 'DECIMAL' ? 2 : 0;
      }
    });
    f.table.scripts = [];
    f.list.scripts = [
      {
        id: 'controls',
        name: '',
        event: 'AR',
        phase: 'BR()',
        attributes: {},
        text: `${f.table.id}_INPUT.setColor('blue'); ${f.table.id}_INPUT.setEnabled(false);`,
      },
      {
        id: 'assignment',
        name: '',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `${f.table.id}_INPUT.setValue(${JSON.stringify(expected)});`,
      },
    ];
    bindSession(f.db, newRuntimeSession(f.db, f.document, 1), f.document);
    const rules = new RuleExecution(f.db, f.document, f.list.id);
    const source = f.table.id + '.INPUT';
    const scope = { [source]: null as string | null };
    try {
      rules.initialize(f.table, {}, scope);
      rules.evaluate(f.table, f.list, {}, 'AR', 'BR()', undefined, scope);
      const before = rules.states(scope)[source.replace('.', '_')]!;
      rules.applyFilterReflection(scope, { [source]: input });
      expect(scope[source]).toBe(expected);
      expect(rules.states(scope)[source.replace('.', '_')]).toMatchObject({
        value: expected,
        replyValue: expected,
        columnOrigin: 'set',
        oldValue: expected,
        color: 'blue',
        enabled: false,
      });
      expect(rules.assignedSources(scope)).not.toContain(source.replace('.', '_'));
      expect(rules.columnReplyValues(scope)[source]).toBe(expected);
      expect(rules.states(scope)[source.replace('.', '_')]!.editable).toBe(before.editable);
      // A real script setter remains distinct, even after another reflection.
      rules.evaluate(f.table, f.list, { INPUT: expected }, 'AR', 'AR()', undefined, scope);
      expect(rules.assignedSources(scope)).toContain(source.replace('.', '_'));
      rules.applyFilterReflection(scope, { [source]: input });
      expect(rules.assignedSources(scope)).toContain(source.replace('.', '_'));
    } finally {
      rules.close();
      f.db.close();
    }
  },
);

test('RV-03 XF110 qualified/unqualified numeric OR survives save/reload, ordinary and retained paging', async () => {
  const f = setup('ResolvedGroup', (f) => {
    f.list.type = 'XF110';
    f.list.buttons = newFunction(f.list.id, f.table, 'XF110').buttons;
    f.list.filters = [
      { ...f.filter('COST', 'short', 'EQ,VALUE(-1)'), source: 'COST' },
      f.filter('COST', 'qualified', 'EQ,VALUE(0)'),
      f.filter('project.TITLE', 'refer AND', 'EQ,VALUE(Alpha Plan)'),
    ];
  });
  try {
    const first = f.ordinary();
    const tail = f.ordinary(50);
    expect([first.total, tail.total, first.records.length, tail.records.length]).toEqual([
      65, 65, 50, 15,
    ]);
    expect(new Set([...first.records, ...tail.records].map((row) => row.key.SEQ)).size).toBe(65);
    expect(
      [...first.records, ...tail.records].every(
        (row) => row.key.OWNER === 'A' && row.key.SEQ !== '0',
      ),
    ).toBe(true);
    let state = await f.start();
    const heldFirst = await f.retained(state);
    state = heldFirst.state;
    const heldTail = await f.retained(state, 50);
    expect([heldFirst.page.total, heldTail.page.total]).toEqual([65, 65]);
    expect(heldFirst.page.records.map((row) => row.key)).toEqual(
      first.records.map((row) => row.key),
    );
    expect(heldTail.page.records.map((row) => row.key)).toEqual(tail.records.map((row) => row.key));
    await f.store.cancelExecution(f.id, state.id, 'owner');
  } finally {
    f.db.close();
  }
});
