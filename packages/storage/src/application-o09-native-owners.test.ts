import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { ExecutionReply, ExecutionState } from '@xtea/model';
import reference from '../../../docs/inventory/driver-owners-1111a-reference.json';
import { nativeOwnersFixture, nativeOwnerTypes } from '../../../tests/fixtures/o09-native-owners';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';

function setup(
  imported: boolean,
  phases = false,
  found = true,
  configure?: (f: ReturnType<typeof nativeOwnersFixture>) => void,
) {
  const f = nativeOwnersFixture(imported, phases);
  configure?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-owner-oracle-')));
  const id = store.create({ name: 'Dedicated native owner comparison' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const path = join(store.root, id, 'data.sqlite3');
  const db = openDatabase(path);
  try {
    db.exec(
      'INSERT INTO ' +
        q(physicalTable(db, f.document.id, f.rows)) +
        " VALUES ('A       ',3,'initial',0)",
    );
    if (found)
      db.exec(
        'INSERT INTO ' +
          q(physicalTable(db, f.document.id, f.lookup)) +
          " VALUES ('A       ','reference'),('B       ','reference')",
      );
  } finally {
    db.close();
  }
  const snapshot = (table = f.rows) => {
    const observer = openDatabase(path);
    try {
      return observer
        .prepare(
          'SELECT * FROM ' + q(physicalTable(observer, f.document.id, table)) + ' ORDER BY ID',
        )
        .all();
    } finally {
      observer.close();
    }
  };
  const start = (fn = f.root, parameters: Record<string, unknown> = {}) =>
    store.startExecution(
      id,
      fn,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  return { ...f, store, id, path, snapshot, start, reply };
}
function trace(text: unknown) {
  return String(text ?? '')
    .split('|')
    .filter(Boolean);
}
async function closeOffered(f: ReturnType<typeof setup>, state: ExecutionState) {
  const dialog = state.pending!.dialog;
  if (dialog.kind === 'record') return f.reply(state, { cancel: true });
  if (dialog.kind === 'selection' || dialog.kind === 'header' || dialog.kind === 'batch') {
    const button = dialog.buttons?.find((item) => item.action === 'EXIT');
    if (!button) throw Error(dialog.kind + ' close offer is missing');
    expect(button.enabled).toBe(true);
    return f.reply(state, {
      action:
        dialog.kind === 'selection'
          ? 'selectionButton'
          : dialog.kind === 'header'
            ? 'headerButton'
            : 'batchButton',
      source: button.id,
    });
  }
  if (dialog.kind === 'aggregate') return f.reply(state, { cancel: true });
  throw Error('Unexpected close dialog: ' + dialog.kind);
}

for (const imported of [false, true]) {
  const route = imported ? 'imported' : 'Web';
  async function rollbackFlow() {
    const f = setup(imported, false, true, (model) => {
      model.document.functions.find((fn) => fn.id === model.root)!.scripts[0]!.text =
        `instance.callFunction(${JSON.stringify(model.functions.XF100)},{});`;
      model.document.functions.find((fn) => fn.id === model.functions.XF100)!.scripts = [
        {
          id: 'flow',
          name: 'flow',
          event: 'BR',
          phase: '',
          attributes: {},
          text: `${model.rows}_TRACE.setValue('entered|');try{instance.rollback();${model.rows}_TRACE.setValue(String(${model.rows}_TRACE.getValue())+'returned|');}catch(error){${model.rows}_TRACE.setValue(String(${model.rows}_TRACE.getValue())+'refused|'+String(error));}`,
        },
      ];
    });
    try {
      const state = await f.start();
      expect(state.status, state.error).toBe('waiting');
      const rows = f.store.queryExecution(
        f.id,
        state.id,
        state.pending!.stepId,
        {},
        'owner',
      ).records;
      expect(rows).toHaveLength(1);
      return String(rows[0]!.values[f.rows + '.TRACE']);
    } finally {
      await f.store.closeExecutions();
    }
  }
  test(`O09 ${route} rollback API probe reaches the BR body outside an inverted alarm`, async () => {
    expect((await rollbackFlow()).startsWith('entered|')).toBe(true);
  });
  test.fails(`O09-1111A-06 ${route} rollback BR rule reaches its next statement`, async () => {
    expect(await rollbackFlow()).toBe('entered|returned|');
  });
  for (const original of reference.binary.ownerCloses) {
    const compare = async (assertOriginal = true) => {
      const type = original.owner as (typeof nativeOwnerTypes)[number];
      const f = setup(imported, false, true, (model) => {
        const target = model.document.functions.find((fn) => fn.id === model.functions[type])!;
        if (['cancel', 'return99', 'error-close'].includes(original.case))
          target.scripts = [
            {
              id: 'terminal',
              name: 'terminal',
              event: 'BR',
              phase: '',
              attributes: {},
              text:
                original.case === 'cancel'
                  ? "instance.cancelWithMessage('');"
                  : (original.case === 'error-close' ? 'instance.rollback();' : '') +
                    "instance.returnMap.put('RETURN_CODE','99');",
            },
          ];
        model.document.functions.find((fn) => fn.id === model.root)!.scripts[0]!.text = `
          function put(id){var op=instance.createTableOperator('Insert','${model.pending}');op.setValueOf('ID',id);op.execute();}
          put(1);${original.case === 'commit' || original.case === 'rollback' ? `instance.${original.case}();put(2);` : ''}
          instance.parmMap.put('ID','A');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('${target.id}');
          var op=instance.createTableOperator('Select','${model.pending}');op.setOrderBy('ID');var inside=[];while(op.next())inside.push({ID:Number(op.getValueOf('ID'))});
          instance.returnMap.put('Inside',JSON.stringify(inside));instance.rollback();`;
      });
      try {
        let state = await f.start();
        if (state.status === 'waiting' && type === 'XF100') {
          try {
            await f.store.queryExecution(f.id, state.id, state.pending!.stepId, {}, 'owner');
          } catch (error) {
            if (!['cancel', 'error-close'].includes(original.case)) throw error;
          }
          // Synchronous query rejection only starts owner unwinding. Wait for its
          // published next state before testing outcomes or allowing cleanup.
          state = await f.store.awaitExecutionState(f.id, state.id, 'owner');
        }
        if (state.status === 'waiting') state = await closeOffered(f, state);
        const observed = { state, rows: f.snapshot(f.pending) };
        if (['cancel', 'error-close'].includes(original.case)) {
          mkdirSync('.scratch/o09-native/rv3-owner-outcomes', { recursive: true });
          writeFileSync(
            `.scratch/o09-native/rv3-owner-outcomes/${route}-${type}-${original.case}.json`,
            JSON.stringify(observed, null, 2),
          );
        }
        if (assertOriginal) {
          expect(state.status, state.error).toBe('completed');
          expect(state.result?.RETURN_CODE).toBe(original.returnCode);
          expect(JSON.parse(String(state.result?.Inside))).toEqual(original.insideAfterClose);
          expect(observed.rows).toEqual(original.afterCallerRollback);
        }
        return observed;
      } finally {
        await f.store.closeExecutions();
      }
    };
    if (
      (original.case === 'cancel' && ['XF100', 'XF300'].includes(original.owner)) ||
      (original.owner === 'XF100' && original.case === 'error-close')
    )
      test(`O09 terminal publication ${route} ${original.owner}/${original.case} is observed before cleanup`, async () => {
        const observed = await compare(false);
        expect(['completed', 'failed', 'cancelled']).toContain(observed.state.status);
        expect(observed.state.pending).toBeUndefined();
      });
    if (original.case === 'cancel' && ['XF100', 'XF300'].includes(original.owner))
      test.fails(`O09-1111A-05 ${route} ${original.owner}/${original.case} returns captured native rows and code`, async () => {
        await compare();
      });
    else if (original.owner === 'XF100' && original.case === 'error-close')
      test(`O09-1111A-06 ${route} ${original.owner}/${original.case} returns captured native rows and code`, async () => {
        await compare();
      });
    else
      test(`O09 owner ${route} ${original.owner}/${original.case} compares close rows and return code`, async () => {
        await compare();
      });
  }

  for (const original of reference.binary.xf300Summary)
    test(`O09 summary ${route} rows=${original.rows} reference=${original.referenceFound} matches native detail and AS order`, async () => {
      const f = setup(imported, false, original.referenceFound, (model) => {
        const fn = model.document.functions.find((item) => item.id === model.functions.XF300)!;
        const detail = model.document.tables.find((item) => item.id === fn.details[0]!.table)!;
        detail.references = [
          {
            id: 'LOOK',
            target: model.lookup,
            alias: 'LOOK',
            fields: ['OWNER'],
            targetFields: ['ID'],
            displayFields: ['LABEL'],
            enforce: false,
            attributes: { Optional: 'T' },
          },
        ];
        fn.details[0]!.columns.push({
          source: 'LOOK.LABEL',
          caption: 'Reference',
          options: '',
          visible: true,
        });
        const rule = (label: string, event: string, phase: string) => ({
          id: label,
          name: label,
          event,
          phase,
          attributes: {},
          text: `session.setAttribute('SummaryLog',String(session.getAttribute('SummaryLog')||'')+${JSON.stringify(label + '|')});`,
        });
        for (const [event, phase] of [
          ['BR', ''],
          ['AR', 'BR()'],
          ['AR', 'BR(LOOK)'],
          ['AR', 'AR(LOOK)'],
          ['AR', 'AR()'],
        ]) {
          const script = rule('D:' + event + '/' + phase, event!, phase!);
          detail.scripts.push(script, {
            ...script,
            id: script.id + '_held',
            attributes: { Hold: 'T' },
            text: "throw Error('held detail');",
          });
        }
        const header = model.document.tables.find((item) => item.id === model.rows)!;
        const script = rule('H:AR/AS()', 'AR', 'AS()');
        header.scripts.push(script, {
          ...script,
          id: 'heldAS',
          attributes: { Hold: 'T' },
          text: "throw Error('held AS');",
        });
      });
      try {
        const fn = f.document.functions.find((item) => item.id === f.functions.XF300)!;
        const db = openDatabase(f.path);
        try {
          const physical = q(physicalTable(db, f.document.id, fn.details[0]!.table));
          for (let row = 1; row <= original.rows; row++)
            db.prepare('INSERT INTO ' + physical + ' VALUES(?,?,0)').run('A'.padEnd(8), row);
        } finally {
          db.close();
        }
        f.store.activeApplication(f.id, 'owner');
        const page = f.store.applicationDetail(
          f.id,
          fn.id,
          fn.details[0]!.id,
          { ID: 'A' },
          {},
          'owner',
        );
        expect(page.records).toHaveLength(original.listed);
        expect(
          trace(f.store.activeApplication(f.id, 'owner').session.attributes.SummaryLog),
        ).toEqual(original.trace);
      } finally {
        await f.store.closeExecutions();
      }
    });

  for (const original of reference.binary.recordPhases)
    test(`O09 phases ${route} ${original.operation}/${original.referenceFound} compares native event and row projection`, async () => {
      const f = setup(imported, true, original.referenceFound);
      try {
        const operation = original.operation;
        const target = f.functions.XF200;
        let state = await f.start(
          target,
          operation === 'insert' || operation === 'BC'
            ? {}
            : operation === 'BD'
              ? { ID: 'A' }
              : { ID: 'A', INSTANCE_MODE: operation === 'read' ? 'INQ' : 'EDIT' },
        );
        expect(state.status, operation + ': ' + state.error).toBe('waiting');
        const initial = state.pending!.dialog;
        expect(initial.kind).toBe('record');
        const before = initial.kind === 'record' ? trace(initial.values[f.rows + '.TRACE']) : [];
        if (operation === 'read') {
          expect(before).toEqual(original.trace);
        } else {
          const action =
            operation === 'update' || operation === 'insert'
              ? 'save'
              : operation === 'BD'
                ? 'delete'
                : 'check';
          state = await f.reply(state, {
            action,
            values:
              operation === 'insert' || operation === 'BC'
                ? {
                    [f.rows + '.ID']: 'B',
                    [f.rows + '.QUANTITY']: '3',
                    [f.rows + '.LABEL']: 'created',
                  }
                : operation === 'update'
                  ? { [f.rows + '.LABEL']: 'saved' }
                  : {},
          });
          while (state.status === 'waiting' && state.pending?.dialog.kind === 'option')
            state = await f.reply(state, { choice: 0 });
          const text =
            state.pending?.dialog.kind === 'record'
              ? state.pending.dialog.values[f.rows + '.TRACE']
              : state.result?.TRACE;
          const actual = trace(text).slice(before.length);
          expect(
            operation === 'BD' ? actual.slice(0, original.trace.length) : actual,
            operation + '/' + original.referenceFound,
          ).toEqual(original.trace);
          if (operation === 'BD') expect(actual.slice(original.trace.length)).toEqual(['AD/']);
        }
        if (operation === 'read' || operation === 'BC' || operation === 'BU') {
          if (operation !== 'read') {
            expect(state.pending?.dialog.kind).toBe('record');
            if (state.pending?.dialog.kind === 'record') {
              expect(state.pending.dialog.message).toContain('まだ保存');
              expect(
                Object.values(state.pending.dialog.controls).some((control) => control.invalid),
              ).toBe(false);
            }
          }
          expect(f.snapshot()).toEqual(original.afterCallerRollback);
          if (state.status === 'waiting') await f.store.cancelExecution(f.id, state.id, 'owner');
        } else if (operation === 'BD') {
          // Native probe measures BD validation only; Web delete also has AD/persistence.
          // Only the BD prefix is an original comparison; AD/DELETE remains Web-only here.
          expect(state.status).toBe('completed');
        } else {
          expect(state.status, state.error).toBe('completed');
          expect(state.result?.RETURN_CODE).toBe(original.returnCode);
          expect(f.snapshot()).toEqual(original.afterCallerRollback);
        }
      } finally {
        await f.store.closeExecutions();
      }
    });
}
