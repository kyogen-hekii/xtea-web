import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ExecutionState, ExecutionReply, ScriptDialogField } from '@xtea/model';
import { ProjectStore } from './index';
import { provenanceErrors } from '../../../tools/o09-comparison';
import reference from '../../../docs/inventory/driver-interactive-1113a-reference.json';
import { o09Input, o09Option, nativeInputGetters } from '../../../tests/fixtures/o09-interactive';

function setup(f: ReturnType<typeof o09Input>) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'o09-interactive-'))),
    id = store.create({ name: 'Dialog methods' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = () =>
    store.startExecution(
      id,
      f.root,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  const rows = () =>
    store
      .applicationList(id, f.document.functions.find((fn) => fn.type === 'XF100')!.id, {}, 'owner')
      .records.map((row) => ({
        ID: row.values[f.document.tables[0]!.id + '.ID'],
        COUNT: row.values[f.document.tables[0]!.id + '.COUNT'],
      }));
  return { store, id, start, reply, rows };
}
test('W14 interactive provenance and reached modal boundaries remain explicit', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.binary.optionRequests).toEqual(reference.pinned.optionRequests);
  expect(reference.binary.optionIndexCalls).toEqual(reference.pinned.optionIndexCalls);
  expect(reference.binary.inputFlows).toEqual(reference.pinned.inputFlows);
  for (const side of [reference.binary, reference.pinned]) {
    expect(side.inputSetterBoundaries[0]!.result).toMatchObject({
      returned: false,
      error: 'java.awt.HeadlessException',
    });
    expect(side.inputSetterBoundaries[0]!.errorStack).toContain(
      'javax.swing.JOptionPane.showMessageDialog',
    );
    expect(side.inputSetterBoundaries[0]!.errorStack).toContain(
      'xeadDriver.XFInputDialogField$LimitedDocument.insertString',
    );
    expect(side.dialogBoundaries.optionFactoryConstructor).toBe('java.awt.HeadlessException');
    expect(side.inputFlows[0]).toMatchObject({
      sameDialog: true,
      sameLiveListCleared: true,
      sameField: true,
      sameFieldAfter: true,
      liveCountAfterClear: 0,
      emptyDate: { returned: true, value: null },
    });
  }
});

for (const item of reference.binary.optionIndexCalls) {
  test.each([false, true])(
    `W14 option index control ${item.argument} imported=%s`,
    async (imported) => {
      const f = setup(o09Option(imported, item.argument));
      try {
        const done = await f.start();
        expect(done.status, done.error).toBe('completed');
        expect(done.result).toMatchObject({ VALUE: item.result.value, COUNT: 3 });
        expect(f.rows()).toEqual([]);
        expect(item.result.returned).toBe(true);
        expect(done.result!.VALUE).toBe(item.result.value);
      } finally {
        await f.store.closeExecutions();
      }
    },
  );
}
for (const item of reference.binary.optionIndexCalls.filter((c) =>
  ['0.5', "'length'"].includes(c.argument),
))
  test.each([false, true])(
    `O09-1113A-22 option getter native coercion ${item.argument} imported=%s`,
    async (imported) => {
      const f = setup(o09Option(imported, item.argument));
      try {
        const done = await f.start();
        expect(done.result!.VALUE).toBe(item.result.value);
      } finally {
        await f.store.closeExecutions();
      }
    },
  );

test.each([false, true])(
  'W14 original Option request models and selected return indexes imported=%s',
  async (imported) => {
    const f = setup(o09Option(imported));
    try {
      let state = await f.start();
      const widths: number[] = [];
      for (let index = 0; index < reference.binary.optionRequests.length; index++) {
        const native = reference.binary.optionRequests[index]!;
        expect(state.status, state.error).toBe('waiting');
        const dialog = state.pending!.dialog;
        if (dialog.kind !== 'option') throw Error('Option not entered');
        expect({ title: dialog.title, options: dialog.options }).toEqual({
          title: native.presented.title,
          options: native.presented.options,
        });
        widths.push(dialog.width!);
        if (index >= 2) expect(dialog.width).toBe(native.presented.effectiveWidth);
        const previous = state;
        const input = index < 2 ? { choice: native.reply } : { cancel: true };
        state = await f.reply(state, input);
        expect(await f.reply(previous, input)).toEqual(state);
      }
      expect(widths[1]).toBe(widths[0]);
      expect(reference.binary.optionRequests[1]!.presented.effectiveWidth).toBe(
        reference.binary.optionRequests[0]!.presented.effectiveWidth,
      );
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({
        FIRST: reference.binary.optionRequests[0]!.reply,
        SECOND: reference.binary.optionRequests[1]!.reply,
        THIRD: reference.binary.optionRequests[2]!.reply,
        EMPTY: reference.binary.optionRequests[3]!.reply,
        COUNT: 4,
      });
      expect(state.commits).toBe(1);
      expect(f.rows()).toMatchObject([{ ID: '1', COUNT: '7' }]);
      // Current Web has no programmatic default-index getter. A real rendered
      // initial keyboard selection is not inferred from the native JList default.
    } finally {
      await f.store.closeExecutions();
    }
  },
);

type Getters = ReturnType<typeof nativeInputGetters>;
type Presented = ScriptDialogField[];
type InputObservation = {
  initial: Getters;
  afterAccept: Getters;
  afterCancel: Getters;
  result: Record<string, unknown>;
  presented: Presented[];
};
const inputs = new Map<boolean, Promise<InputObservation>>();
function inputObservation(imported: boolean): Promise<InputObservation> {
  if (!inputs.has(imported))
    inputs.set(
      imported,
      (async () => {
        const f = setup(o09Input(imported));
        try {
          let state = await f.start();
          expect(state.status, state.error).toBe('waiting');
          const initial = state.pending!.dialog;
          if (initial.kind !== 'input') throw Error('Input not entered');
          const firstFields = structuredClone(initial.fields);
          expect(initial).toMatchObject({
            width: 920,
            messageHeight: 90,
            message: 'A message below both input areas.',
          });
          state = await f.reply(state, {
            values: { '1': '', '3': '', '4': '', '5': null, '6': false, '7': 'edited\nnote' },
          });
          expect(state.status, state.error).toBe('waiting');
          const repeat = state.pending!.dialog;
          if (repeat.kind !== 'input') throw Error('Repeat not entered');
          const secondFields = structuredClone(repeat.fields);
          state = await f.reply(state, { cancel: true, values: { '1': 'last', '3': '2.25' } });
          expect(state.status, state.error).toBe('completed');
          expect(state.commits).toBe(1);
          expect(f.rows()).toEqual([]);
          return {
            initial: state.result!.INITIAL as Getters,
            afterAccept: state.result!.GETTERS_FIRST as Getters,
            afterCancel: state.result!.GETTERS_LAST as Getters,
            result: state.result!,
            presented: [firstFields, secondFields],
          };
        } finally {
          await f.store.closeExecutions();
        }
      })(),
    );
  return inputs.get(imported)!;
}
for (const phase of ['initial', 'afterAccept', 'afterCancel'] as const) {
  test.each([false, true])(
    `W14 Input method getters and retained ordinary controls ${phase} imported=%s`,
    async (imported) => {
      const observed = await inputObservation(imported),
        native = nativeInputGetters(phase),
        actual = observed[phase];
      expect(actual).toHaveLength(13);
      expect(actual.filter((f) => f.parmID !== 'padded')).toEqual(
        native.filter((f) => f.parmID !== 'padded'),
      );
      expect(actual.find((f) => f.parmID === 'padded')!.getter).toEqual({
        returned: true,
        value: '0012',
      });
      expect(actual.find((f) => f.parmID === 'emptyList')!.getter).toEqual({
        returned: false,
        value: null,
      });
      expect(observed.result).toMatchObject({
        REQUEST: reference.binary.inputFlows[0]!.reply,
        SECOND: reference.binary.inputFlows[0]!.cancelReply,
      });
      for (let i = 0; i < 2; i++)
        expect(
          observed.presented[i]!.map((f) => ({
            parmID: f.parmID ?? '',
            type: f.type,
            area: f.area,
            size: f.size,
            decimal: f.decimal ?? 0,
            editable: f.editable,
          })),
        ).toEqual(
          reference.binary.inputFlows[0]!.presented[i]!.fields.map((f) => ({
            parmID: f.parmID,
            type: f.type,
            area: f.area,
            size: f.size,
            decimal: f.decimal,
            editable: f.editable,
          })),
        );
    },
  );
  test.each([false, true])(
    `O09-1113A-24 Input native getter emptyList ${phase} imported=%s`,
    async (imported) => {
      const observed = await inputObservation(imported);
      expect(observed[phase].find((f) => f.parmID === 'emptyList')!.getter).toEqual(
        nativeInputGetters(phase).find((f) => f.parmID === 'emptyList')!.getter,
      );
    },
  );
  for (const [id, field] of [['23', 'padded']] as const)
    test.each([false, true])(
      `O09-1113A-${id} Input ADR0009 Web getter ${field} ${phase} imported=%s`,
      async (imported) => {
        const observed = await inputObservation(imported);
        expect(nativeInputGetters(phase).find((f) => f.parmID === field)!.getter).toEqual({
          returned: true,
          value: '0000',
        });
        expect(observed[phase].find((f) => f.parmID === field)!.getter).toEqual({
          returned: true,
          value: '0012',
        });
      },
    );
}
