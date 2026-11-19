import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { exportRuntimeFunctionsXml } from '@xtea/legacy-import';
import { newField, type BatchDialog, type ExecutionReply, type ExecutionState } from '@xtea/model';
import {
  batchNumericKeysFixture,
  batchSetterKeysFixture,
} from '../../../tests/fixtures/batch-numeric-keys';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

type Fixture = ReturnType<typeof batchNumericKeysFixture>;
async function setup(route: 'authored' | 'imported', f: Fixture) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-numeric-batch-'));
  const store = new ProjectStore(root);
  const close = async () => {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  };
  try {
    const id =
      route === 'authored'
        ? store.create({ name: 'Numeric keys' }).id
        : store.importLegacy({
            name: 'Numeric keys',
            files: [
              {
                name: 'numeric.xeaf',
                base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
              },
            ],
          }).id;
    const definition = route === 'authored' ? f.definition : store.application(id).definition;
    const document = definition.documents[0]!;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    const seed = await store.startExecution(
      id,
      f.seed.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(seed.status, JSON.stringify(seed.result)).toBe('completed');
    expect(seed.result?.RETURN_CODE).not.toBe('99');
    let state = await store.startExecution(
      id,
      f.batch.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    const dialog = () => {
      expect(state.status, JSON.stringify(state.result)).toBe('waiting');
      expect(state.pending?.dialog.kind).toBe('batch');
      return state.pending!.dialog as BatchDialog;
    };
    const reply = async (input: Partial<ExecutionReply>) => {
      state = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      );
      return state;
    };
    const button = (action: string, input: Partial<ExecutionReply> = {}) =>
      reply({
        action: 'batchButton',
        source: dialog().buttons.find((button) => button.action === action)!.id,
        ...input,
      });
    const query = () =>
      reply({ action: 'batchQuery', query: { search: '', offset: 0, direction: 'asc' } });
    const next = () =>
      button('NEXT', {
        selections: dialog().page!.records.map(({ key, revision }) => ({ key, revision })),
      });
    const snapshot = () => {
      const db = openDatabase(join(root, id, 'data.sqlite3'));
      try {
        const table = (tableId: string) =>
          db
            .prepare(
              'SELECT * FROM ' + quote(physicalTable(db, document.id, tableId)) + ' ORDER BY ID',
            )
            .all();
        return {
          details: table(f.table.id),
          batches: table(f.header.id),
          sideEffects: db
            .prepare(
              'SELECT * FROM ' +
                quote(physicalTable(db, document.id, f.groups.id)) +
                ' ORDER BY TENANT,CODE',
            )
            .all(),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all(),
          versions: db
            .prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key')
            .all(),
          current: db
            .prepare('SELECT NRCURRENT FROM ' + quote(physicalTable(db, document.id, f.numbers.id)))
            .get()!.NRCURRENT,
          checkpoint: db
            .prepare("SELECT 1 FROM sqlite_schema WHERE name='xtea_numbering_checkpoint'")
            .get()
            ? db.prepare('SELECT * FROM xtea_numbering_checkpoint ORDER BY sequence').all()
            : null,
        };
      } finally {
        db.close();
      }
    };
    return {
      ...f,
      store,
      id,
      query,
      next,
      button,
      dialog,
      reply,
      snapshot,
      close,
      state: (): ExecutionState => state,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

for (const route of ['authored', 'imported'] as const) {
  for (const { assignment, readNull, late, bcMutates } of [
    { assignment: 'negative-zero', readNull: false, late: false, bcMutates: false },
    { assignment: 'empty', readNull: false, late: false, bcMutates: false },
    { assignment: 'null', readNull: false, late: false, bcMutates: false },
    { assignment: 'null', readNull: true, late: false, bcMutates: false },
    { assignment: 'null', readNull: true, late: true, bcMutates: false },
    { assignment: 'negative-zero', readNull: false, late: false, bcMutates: true },
  ] as const)
    test(`RV-ACC-1111A-01 ${route}: ${assignment} setter vs ${readNull ? 'SQL NULL' : 'zero'} (late=${late}, BC mutation=${bcMutates}) retains two groups/links/successor calls through NEXT/CHECK/UPDATE`, async () => {
      const content = batchSetterKeysFixture(assignment, readNull, late);
      if (bcMutates)
        content.header.scripts.push({
          id: 'batch-detail-mutation',
          name: 'batch-detail-mutation',
          event: 'BC',
          phase: 'AR()',
          attributes: {},
          text: `${content.table.id}_GROUP.setValue(0);`,
        });
      const f = await setup(route, content);
      try {
        await f.query();
        const before = f.snapshot();
        await f.next();
        expect(f.dialog().stage).toBe('edit');
        await f.reply({ action: 'batchCheck' });
        expect(f.dialog().message).toContain('全行');
        expect(f.snapshot()).toEqual(before);
        const done = await f.button('UPDATE');
        expect(done.result?.RETURN_CODE, JSON.stringify(done.result)).toBe('20');
        expect(done.result?.ORDER).toBe('1,2,'); // "-0.0"/"" precedes "0.0".
        const after = f.snapshot();
        expect(after.batches).toHaveLength(2);
        expect(after.details.map((row) => row.BATCH_ID)).toEqual([100, 101]);
        expect(after.sideEffects.map((row) => [row.CODE, row.NAME])).toEqual([
          ['100 ', 'successor'],
          ['101 ', 'successor'],
        ]);
        expect(after.current).toBe(102);
        expect(after.details[1]!.GROUP).toBe(before.details[1]!.GROUP);
        if (assignment === 'empty') {
          expect(after.details.map((row) => row.GROUP)).toEqual([
            '0.000000000000000',
            '0.000000000000000',
          ]);
          expect(after.batches.map((row) => row.GROUP)).toEqual([
            '0.000000000000000',
            '0.000000000000000',
          ]);
        }
      } finally {
        await f.close();
      }
    });

  for (const type of ['INTEGER', 'DECIMAL', 'DOUBLE'] as const)
    test(`O09-1111A-10 ${route} ${type}: NULL and zero are one real batch group; text order and original detail NULL persist`, async () => {
      // Both possible representative orders: NULL/zero and zero/NULL in the
      // descending-ID main list. Mapping must not depend on which is first.
      const f = await setup(
        route,
        batchNumericKeysFixture(['-1', null, '0', '10', '2', '0', null], type),
      );
      try {
        await f.query();
        const before = f.snapshot();
        await f.next();
        expect(f.dialog().stage).toBe('edit');
        await f.reply({ action: 'batchCheck' });
        expect(f.dialog().message).toContain('全行');
        expect(f.snapshot()).toEqual(before);
        const done = await f.button('UPDATE');
        expect(done.status).toBe('completed');
        expect(done.result?.RETURN_CODE, JSON.stringify(done.result)).toBe('20');
        expect(done.result?.ORDER).toBe('1,7,6,3,2,4,5,');
        const after = f.snapshot();
        expect(after.batches).toHaveLength(4);
        expect(after.batches.map((row) => Number(row.GROUP))).toEqual([-1, 0, 10, 2]);
        expect(after.details.map((row) => row.BATCH_ID)).toEqual([
          100, 101, 101, 102, 103, 101, 101,
        ]);
        expect(after.details.map((row) => row.GROUP)).toEqual(
          before.details.map((row) => row.GROUP),
        );
        expect(after.details[1]!.GROUP).toBeNull();
        expect(after.details[6]!.GROUP).toBeNull();
      } finally {
        await f.close();
      }
    });

  test(`RV-ACC-1111A-02 ${route}: BatchField BC numeric empty uses the same native SQL write adapter`, async () => {
    const content = batchNumericKeysFixture(['1', '2']);
    content.header.fields.push({
      ...newField('EXTRA', 'Extra'),
      type: 'DECIMAL',
      size: 20,
      scale: 2,
    });
    content.batch.batchFields!.push({
      source: content.header.id + '.EXTRA',
      caption: '',
      options: '',
      visible: true,
    });
    content.header.scripts.push(
      {
        id: 'empty-batch',
        name: 'empty-batch',
        event: 'BC',
        phase: 'AR()',
        attributes: {},
        text: `${content.header.id}_EXTRA.setValue('');`,
      },
      {
        id: 'after-empty-batch',
        name: 'after-empty-batch',
        event: 'AC',
        phase: '',
        attributes: {},
        text: `if(${content.header.id}_EXTRA.raw!=='')throw Error('batch SQL transfer leaked to AC');`,
      },
    );
    const f = await setup(route, content);
    try {
      await f.query();
      const before = f.snapshot();
      await f.next();
      await f.reply({ action: 'batchCheck' });
      expect(f.dialog().message).toContain('全行');
      expect(f.snapshot()).toEqual(before);
      const done = await f.button('UPDATE');
      expect(done.result?.RETURN_CODE, JSON.stringify(done.result)).toBe('20');
      expect(f.snapshot().batches.map((row) => row.EXTRA)).toEqual(['0.00', '0.00']);
    } finally {
      await f.close();
    }
  });

  test(`O09-1111A-10 ${route}: all NULL numeric keys initialize/map a deterministic zero batch key`, async () => {
    const f = await setup(route, batchNumericKeysFixture([null, null]));
    try {
      await f.query();
      await f.next();
      expect(Number(f.dialog().batch!.values[f.header.id + '.GROUP'])).toBe(0);
      const done = await f.button('UPDATE');
      expect(done.result?.RETURN_CODE, JSON.stringify(done.result)).toBe('20');
      const after = f.snapshot();
      expect(after.batches).toHaveLength(1);
      expect(Number(after.batches[0]!.GROUP)).toBe(0);
      expect(after.details.map((row) => row.GROUP)).toEqual([null, null]);
    } finally {
      await f.close();
    }
  });

  test(`O09-1111A-11 ${route}: NEXT refuses 16 significant digits at the exact key/row before BU/BC or any numbering/write effects; definition stays editable`, async () => {
    const f = await setup(
      route,
      batchNumericKeysFixture(['1', '9007199254740992.00', '9007199254740993.00']),
    );
    try {
      await f.query();
      const before = f.snapshot();
      const keys = f.dialog().page!.records.map((row) => row.values[f.table.id + '.GROUP']);
      expect(new Set(keys).size).toBe(3); // Refuse at grouping, never round the list/storage.
      const definition = f.store.application(f.id);
      await f.next();
      expect(f.dialog().stage).toBe('main');
      expect(f.dialog().message).toContain('有効桁数が15桁を超え');
      expect(f.dialog().message).toContain('D16(a)仕様差');
      expect(f.dialog().message).toContain(
        f.batch.id + ' BatchWithKeyFields[2] ' + f.table.id + '.GROUP',
      );
      expect(f.dialog().message).toContain('第1行');
      expect(f.dialog().message).toContain('"ID":"3"');
      expect(f.snapshot()).toEqual(before);
      expect(f.store.application(f.id)).toEqual(definition);
      const cancelled = await f.reply({ cancel: true });
      expect(cancelled.result?.BU_CALLS).toBeUndefined();
      expect(cancelled.result?.BC_CALLS).toBeUndefined();
      const edited = structuredClone(definition.definition);
      edited.documents[0]!.functions.find((fn) => fn.id === f.batch.id)!.name =
        'Editable refused grouping';
      f.store.saveApplication(f.id, definition.revision, edited);
      expect(f.store.application(f.id).revision).toBe(2);
      expect(f.snapshot()).toEqual(before);
    } finally {
      await f.close();
    }
  });

  test(`O09-1111A-11 ${route}: a later oversized key refuses the entire selection before the earlier ordinary group has effects`, async () => {
    const f = await setup(route, batchNumericKeysFixture(['9007199254740993.00', '1']));
    try {
      await f.query();
      const before = f.snapshot();
      await f.next();
      expect(f.dialog().stage).toBe('main');
      expect(f.dialog().message).toContain('第2行');
      expect(f.dialog().message).toContain('有効桁数が15桁を超え');
      expect(f.snapshot()).toEqual(before);
      const cancelled = await f.reply({ cancel: true });
      expect(cancelled.result?.BU_CALLS).toBeUndefined();
      expect(cancelled.result?.BC_CALLS).toBeUndefined();
    } finally {
      await f.close();
    }
  });

  test(`O09-1111A-11 ${route}: 15 significant digits and immaterial trailing scale zeroes keep ordinary grouping working`, async () => {
    const f = await setup(
      route,
      batchNumericKeysFixture(['999999999999999', '999999999999998', '1000000000000000.00']),
    );
    try {
      await f.query();
      await f.next();
      expect(f.dialog().stage).toBe('edit');
      const done = await f.button('UPDATE');
      expect(done.result?.RETURN_CODE, JSON.stringify(done.result)).toBe('20');
      expect(f.snapshot().batches).toHaveLength(3);
    } finally {
      await f.close();
    }
  });

  test(`O09-1111A-11 ${route}: a key first calculated by NEXT BU refuses before BC and rolls back earlier BU effects`, async () => {
    const content = batchNumericKeysFixture(['1']);
    content.table.scripts.push({
      id: 'entry-oversized-key',
      name: 'entry-oversized-key',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `var op=instance.createTableOperator('Insert','${content.groups.id}');op.setValueOf('TENANT','2026');op.setValueOf('CODE','SIDE');op.setValueOf('NAME','must roll back');op.execute();${content.table.id}_GROUP.value='9007199254740993.00';`,
    });
    const f = await setup(route, content);
    try {
      await f.query();
      const before = f.snapshot();
      const done = await f.next();
      expect(done.status).toBe('completed');
      expect(done.result?.RETURN_CODE).toBe('99');
      expect(done.result).not.toHaveProperty('RETURN_MESSAGE');
      expect(done.logs.join('\n')).toContain('有効桁数が15桁を超え');
      expect(done.logs.join('\n')).toContain(f.table.id + '.GROUP');
      expect(done.result?.BC_CALLS).toBeUndefined();
      expect(f.snapshot()).toEqual(before);
    } finally {
      await f.close();
    }
  });

  for (const checking of [true, false])
    test(`O09-1111A-11 ${route}: ${checking ? 'CHECK' : 'UPDATE'} refuses a BU-calculated oversized key and rolls back BU DB/audit effects`, async () => {
      const content = batchNumericKeysFixture(['1']);
      content.table.scripts.push({
        id: 'computed-key',
        name: 'computed-key',
        event: 'BU',
        phase: 'AR()',
        attributes: {},
        text: `if(instance.getVariant('entered')){var op=instance.createTableOperator('Insert','${content.groups.id}');op.setValueOf('TENANT','2026');op.setValueOf('CODE','SIDE');op.setValueOf('NAME','must roll back');op.execute();${content.table.id}_GROUP.value='9007199254740993.00';}instance.setVariant('entered',true);`,
      });
      const f = await setup(route, content);
      try {
        await f.query();
        await f.next();
        const before = f.snapshot();
        await (checking ? f.reply({ action: 'batchCheck' }) : f.button('UPDATE'));
        expect(f.dialog().stage).toBe('edit');
        expect(f.dialog().message).toContain('有効桁数が15桁を超え');
        expect(f.dialog().message).toContain(f.table.id + '.GROUP');
        expect(f.snapshot()).toEqual(before);
        await f.reply({ cancel: true });
      } finally {
        await f.close();
      }
    });
}
